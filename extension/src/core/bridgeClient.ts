import {
  PROTOCOL_VERSION,
  type BridgeErrorCode,
  type BridgeErrorShape,
  type BridgeEvent,
  type LinkState,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type ServerFrame,
} from '@inspector/protocol';
import { isFirefox } from './browserApi';
import { createHttpBridgeSocket } from './httpBridgeSocket';
import { newId } from './ids';

export class BridgeRpcError extends Error {
  readonly code: BridgeErrorCode;

  constructor(shape: BridgeErrorShape) {
    super(shape.message);
    this.name = 'BridgeRpcError';
    this.code = shape.code;
  }
}

export interface BridgeClientCallbacks {
  onEvent?: (event: BridgeEvent) => void;
  onLink?: (link: LinkState, error?: string) => void;
  onReady?: () => void;
}

export interface RpcOptions {
  timeoutMs?: number;
}

interface PendingCall {
  method: string;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type SocketLike = Pick<WebSocket, 'send' | 'close' | 'readyState'> & {
  onopen: ((ev: Event) => unknown) | null;
  onclose: ((ev: CloseEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
};

/**
 * Default transport per browser:
 * - Chrome/Chromium: native WebSocket (ws://127.0.0.1 works from extension pages)
 * - Firefox: HTTP streaming transport (Firefox upgrades ws:// from secure
 *   moz-extension:// contexts to wss://, which cannot reach the local bridge)
 */
export function createBridgeSocket(url: string): SocketLike {
  return isFirefox()
    ? createHttpBridgeSocket(url)
    : (new WebSocket(url) as unknown as SocketLike);
}

export interface BridgeClientOptions extends BridgeClientCallbacks {
  createSocket?: (url: string) => SocketLike;
  log?: (...args: unknown[]) => void;
}

const READY_TIMEOUT_MS = 8_000;
const HEARTBEAT_STALE_MS = 55_000;
const MAX_BACKOFF_MS = 8_000;

function authErrorMessage(reason: string): string {
  switch (reason) {
    case 'invalid_token':
      return 'Token ditolak Local Bridge. Periksa kembali token di Settings.';
    case 'auth_timeout':
      return 'Local Bridge tidak merespons autentikasi.';
    default:
      return 'Autentikasi ke Local Bridge gagal.';
  }
}

/**
 * WebSocket client for the Local Bridge with token auth, idempotent RPC calls,
 * heartbeat-based liveness detection and exponential-backoff reconnect.
 */
export class BridgeClient {
  private url = '';
  private token = '';
  private socket: SocketLike | null = null;
  private link: LinkState = 'disconnected';
  private linkError: string | undefined;
  private manuallyClosed = false;
  private authFailed = false;
  private ready = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private pending = new Map<string, PendingCall>();
  private callbacks: BridgeClientCallbacks;
  private createSocket: (url: string) => SocketLike;
  private log: (...args: unknown[]) => void;

  constructor(options: BridgeClientOptions = {}) {
    this.callbacks = options;
    this.createSocket = options.createSocket ?? createBridgeSocket;
    this.log = options.log ?? (() => undefined);
  }

  getLinkState(): LinkState {
    return this.link;
  }

  getLinkError(): string | undefined {
    return this.linkError;
  }

  /** Update endpoint credentials. Reconnects only when the endpoint/token changed. */
  configure(url: string, token: string): void {
    const cleanUrl = url.trim();
    const cleanToken = token.trim();
    if (cleanUrl === this.url && cleanToken === this.token && (this.socket || this.reconnectTimer)) return;
    this.url = cleanUrl;
    this.token = cleanToken;
    this.reconnectAttempt = 0;
    this.authFailed = false;
    this.closeSocket();
    this.clearReconnectTimer();
    if (!this.url || !this.token) {
      this.setLink('disconnected', this.token ? 'URL Local Bridge belum diisi.' : 'Token Local Bridge belum diisi.');
      return;
    }
    this.connect();
  }

  /** Force an immediate reconnect (retry button / saved settings). */
  reconnectNow(): void {
    if (!this.url || !this.token) return;
    this.authFailed = false;
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    this.closeSocket();
    this.connect();
  }

  disconnect(): void {
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    this.closeSocket();
    this.setLink('disconnected', undefined);
  }

  private setLink(link: LinkState, error?: string): void {
    const changed = link !== this.link || error !== this.linkError;
    this.link = link;
    this.linkError = error;
    if (changed) this.callbacks.onLink?.(link, error);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
  }

  private rejectPending(error: BridgeErrorShape): void {
    for (const [, call] of this.pending) {
      clearTimeout(call.timer);
      call.reject(new BridgeRpcError(error));
    }
    this.pending.clear();
  }

  private closeSocket(): void {
    this.stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    if (socket) {
      socket.onopen = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      try {
        socket.close();
      } catch {
        /* already closed */
      }
    }
    this.rejectPending({ code: 'bridge_disconnected', message: 'Koneksi ke Local Bridge terputus.' });
  }

  private connect(): void {
    if (!this.url || !this.token || this.socket) return;
    this.manuallyClosed = false;
    this.setLink('connecting', undefined);
    let socket: SocketLike;
    try {
      socket = this.createSocket(this.url);
    } catch (err) {
      this.setLink('disconnected', `URL Local Bridge tidak valid: ${err instanceof Error ? err.message : String(err)}`);
      this.authFailed = true;
      return;
    }
    this.socket = socket;
    let opened = false;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      opened = true;
      this.lastMessageAt = Date.now();
      try {
        socket.send(
          JSON.stringify({
            kind: 'auth',
            token: this.token,
            protocolVersion: PROTOCOL_VERSION,
            client: { name: 'opencode-inspector-sidebar', version: '0.1.0' },
          }),
        );
      } catch (err) {
        this.log('Gagal mengirim autentikasi', err);
      }
      this.readyTimer = setTimeout(() => {
        if (this.socket === socket && !this.ready) {
          this.log('Timeout menunggu ready dari bridge');
          try {
            socket.close();
          } catch {
            /* ignore */
          }
        }
      }, READY_TIMEOUT_MS);
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.socket !== socket) return;
      this.lastMessageAt = Date.now();
      let frame: ServerFrame;
      try {
        frame = JSON.parse(String(event.data)) as ServerFrame;
      } catch {
        return;
      }
      this.handleFrame(frame, socket);
    };

    socket.onerror = () => {
      // onclose always follows; state is handled there.
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.socket = null;
      this.ready = false;
      this.rejectPending({ code: 'bridge_disconnected', message: 'Koneksi ke Local Bridge terputus.' });
      if (this.manuallyClosed) return;
      if (this.authFailed) {
        // Stay disconnected until credentials change or the user retries.
        return;
      }
      if (!opened && this.link !== 'disconnected') {
        this.setLink('disconnected', 'Tidak dapat tersambung ke Local Bridge. Apakah `npm run bridge` sudah berjalan?');
      } else if (this.link !== 'disconnected') {
        this.setLink('disconnected', 'Koneksi ke Local Bridge terputus. Menyambung ulang…');
      }
      this.scheduleReconnect();
    };
  }

  private handleFrame(frame: ServerFrame, socket: SocketLike): void {
    switch (frame.kind) {
      case 'ready': {
        if (this.readyTimer) {
          clearTimeout(this.readyTimer);
          this.readyTimer = null;
        }
        this.ready = true;
        this.authFailed = false;
        this.reconnectAttempt = 0;
        this.setLink('connected', undefined);
        this.startHeartbeat(socket);
        this.callbacks.onReady?.();
        return;
      }
      case 'auth_error': {
        this.authFailed = true;
        this.manuallyClosed = false;
        this.setLink('disconnected', authErrorMessage(frame.reason));
        // Closing triggers onclose, which sees authFailed and does not reschedule.
        try {
          socket.close();
        } catch {
          /* ignore */
        }
        return;
      }
      case 'ping': {
        try {
          socket.send(JSON.stringify({ kind: 'pong' }));
        } catch {
          /* ignore */
        }
        return;
      }
      case 'res': {
        const call = this.pending.get(frame.id);
        if (!call) return;
        this.pending.delete(frame.id);
        clearTimeout(call.timer);
        if (frame.ok) call.resolve(frame.result);
        else call.reject(new BridgeRpcError(frame.error));
        return;
      }
      case 'event': {
        this.callbacks.onEvent?.(frame.event);
        return;
      }
      default:
        return;
    }
  }

  private startHeartbeat(socket: SocketLike): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.socket !== socket) return;
      if (Date.now() - this.lastMessageAt > HEARTBEAT_STALE_MS) {
        this.log('Heartbeat bridge basi, menyambung ulang');
        // Detach handlers so onclose does not run stale logic, then schedule.
        socket.onclose = null;
        this.socket = null;
        this.ready = false;
        this.stopHeartbeat();
        try {
          socket.close();
        } catch {
          /* ignore */
        }
        this.rejectPending({ code: 'bridge_disconnected', message: 'Koneksi ke Local Bridge tidak merespons.' });
        this.setLink('disconnected', 'Local Bridge tidak merespons. Menyambung ulang…');
        this.scheduleReconnect();
      }
    }, 10_000);
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed || this.authFailed || this.reconnectTimer) return;
    const base = Math.min(MAX_BACKOFF_MS, 600 * 2 ** Math.min(this.reconnectAttempt, 5));
    const delay = base + Math.floor(Math.random() * 300);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  rpc<M extends RpcMethod>(method: M, params?: RpcParams<M>, options: RpcOptions = {}): Promise<RpcResult<M>> {
    return new Promise<RpcResult<M>>((resolve, reject) => {
      const socket = this.socket;
      if (!socket || !this.ready || socket.readyState !== 1) {
        reject(
          new BridgeRpcError({
            code: 'bridge_disconnected',
            message: this.linkError ?? 'Belum tersambung ke Local Bridge.',
          }),
        );
        return;
      }
      const id = newId('rpc');
      const timeoutMs = options.timeoutMs ?? 30_000;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeRpcError({ code: 'timeout', message: `Permintaan "${method}" ke Local Bridge timeout.` }));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (value) => resolve(value as RpcResult<M>),
        reject,
        timer,
      });
      try {
        socket.send(JSON.stringify({ kind: 'req', id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new BridgeRpcError({ code: 'bridge_disconnected', message: 'Gagal mengirim permintaan ke Local Bridge.' }));
      }
    });
  }
}
