import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  PROTOCOL_VERSION,
  RPC_METHODS,
  clientFrameSchema,
  encodeServerFrame,
  isRpcMethod,
  type BridgeErrorShape,
  type BridgeEvent,
  type BridgeStatus,
  type RpcMethod,
  type RpcResult,
  type ServerFrame,
} from '@inspector/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import { BridgeError, toBridgeError } from './errors.js';

export interface BridgeBackend {
  handle<M extends RpcMethod>(method: M, params: unknown): Promise<RpcResult<M>>;
  getStatus(): BridgeStatus;
  subscribe(listener: (event: BridgeEvent) => void): () => void;
}

export interface BridgeServerOptions {
  backend: BridgeBackend;
  token: string;
  hostname?: string;
  port?: number;
  version?: string;
  log?: (message: string) => void;
}

export interface RunningBridgeServer {
  port: number;
  httpUrl: string;
  wsUrl: string;
  close(): Promise<void>;
}

const MAX_PAYLOAD = 32 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 5_000;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function tokenMatches(expected: string, received: string): boolean {
  return timingSafeEqual(sha256(expected), sha256(received));
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // non-browser clients / tests
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) return true;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

export async function startBridgeServer(options: BridgeServerOptions): Promise<RunningBridgeServer> {
  const hostname = options.hostname ?? '127.0.0.1';
  const version = options.version ?? '0.1.0';
  const log = options.log ?? (() => {});
  const { backend, token } = options;

  const clients = new Set<WebSocket>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });

  const broadcast = (event: BridgeEvent): void => {
    if (clients.size === 0) return;
    const payload = encodeServerFrame({ kind: 'event', event });
    for (const client of clients) {
      if (client.readyState === client.OPEN) client.send(payload);
    }
  };

  const unsubscribe = backend.subscribe((event) => broadcast(event));

  // Application-level heartbeat so side panels can detect dead connections even
  // when no RPC/event traffic is flowing (browser JS cannot observe WS pings).
  const heartbeat = setInterval(() => {
    const payload = encodeServerFrame({ kind: 'ping', t: Date.now() });
    for (const client of clients) {
      if (client.readyState === client.OPEN) client.send(payload);
    }
  }, 20_000);

  const send = (socket: WebSocket, frame: ServerFrame): void => {
    if (socket.readyState === socket.OPEN) socket.send(encodeServerFrame(frame));
  };

  const errorShape = (err: unknown): BridgeErrorShape => toBridgeError(err).toShape();

  wss.on('connection', (socket: WebSocket) => {
    let authed = false;
    let alive = true;

    const authTimer = setTimeout(() => {
      if (!authed) {
        send(socket, { kind: 'auth_error', reason: 'auth_timeout' });
        socket.close(4008, 'Authentication timeout');
      }
    }, AUTH_TIMEOUT_MS);

    socket.on('pong', () => {
      alive = true;
    });

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        socket.close(4003, 'Binary frames are not supported');
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString());
      } catch {
        if (!authed) socket.close(4000, 'Invalid JSON');
        return;
      }
      const frame = clientFrameSchema.safeParse(raw);
      if (!frame.success) {
        if (!authed) {
          send(socket, { kind: 'auth_error', reason: 'bad_frame' });
          socket.close(4000, 'Bad frame');
        }
        return;
      }
      const parsed = frame.data;

      if (!authed) {
        if (parsed.kind !== 'auth') {
          send(socket, { kind: 'auth_error', reason: 'auth_required' });
          socket.close(4001, 'Authentication required');
          return;
        }
        if (!tokenMatches(token, parsed.token)) {
          send(socket, { kind: 'auth_error', reason: 'invalid_token' });
          socket.close(4001, 'Invalid token');
          return;
        }
        authed = true;
        clearTimeout(authTimer);
        clients.add(socket);
        send(socket, { kind: 'ready', bridgeVersion: version, protocolVersion: PROTOCOL_VERSION, serverTime: Date.now() });
        send(socket, { kind: 'event', event: { type: 'bridge.ready', data: { version } } });
        send(socket, { kind: 'event', event: { type: 'opencode.status', data: backend.getStatus().opencode } });
        log(`Client authenticated (${clients.size} active)`);
        return;
      }

      if (parsed.kind !== 'req') return; // pongs are liveness only
      void (async () => {
        const { id, method } = parsed;
        try {
          if (!isRpcMethod(method)) {
            throw new BridgeError('not_supported', `Method tidak dikenal: ${method}`);
          }
          const result = await backend.handle(method, parsed.params);
          send(socket, { kind: 'res', id, ok: true, result });
        } catch (err) {
          send(socket, { kind: 'res', id, ok: false, error: errorShape(err) });
        }
      })();
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      clients.delete(socket);
    });
    socket.on('error', () => {
      clearTimeout(authTimer);
      clients.delete(socket);
    });

    // Keepalive: terminate dead peers.
    const pingInterval = setInterval(() => {
      if (!alive) {
        socket.terminate();
        return;
      }
      alive = false;
      try {
        socket.ping();
      } catch {
        /* ignore */
      }
    }, 25_000);
    socket.on('close', () => clearInterval(pingInterval));
  });

  const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const json = (status: number, body: unknown): void => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(payload),
      });
      res.end(payload);
    };
    if (req.method === 'GET' && url.pathname === '/health') {
      const status = backend.getStatus();
      json(200, {
        ok: status.opencode.state === 'connected',
        service: 'opencode-inspector-bridge',
        version,
        opencode: status.opencode,
      });
      return;
    }
    json(404, { error: 'not_found' });
  });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!isAllowedOrigin(req.headers.origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port ?? 0, hostname, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  const address = httpServer.address() as AddressInfo;
  const port = address.port;
  const httpUrl = `http://${hostname}:${port}`;
  const wsUrl = `ws://${hostname}:${port}/ws`;

  return {
    port,
    httpUrl,
    wsUrl,
    async close() {
      clearInterval(heartbeat);
      unsubscribe();
      for (const client of clients) client.close(1001, 'Server shutting down');
      clients.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    },
  };
}

export { RPC_METHODS };
