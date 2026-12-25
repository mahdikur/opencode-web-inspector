import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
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
const HTTP_STREAM_PATH = '/http/stream';
const HTTP_SEND_PATH = '/http/send';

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

interface ClientSession {
  authed: boolean;
  authTimer: ReturnType<typeof setTimeout> | null;
  sendText: (payload: string) => void;
  closeTransport: (code: number, reason?: string) => void;
}

interface HttpStream {
  res: ServerResponse;
  session: ClientSession;
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > MAX_PAYLOAD) {
        fail(new BridgeError('internal', 'Payload terlalu besar.'));
        req.resume();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

export async function startBridgeServer(options: BridgeServerOptions): Promise<RunningBridgeServer> {
  const hostname = options.hostname ?? '127.0.0.1';
  const version = options.version ?? '0.1.0';
  const log = options.log ?? (() => {});
  const { backend, token } = options;

  /** Authenticated sessions (both WebSocket and HTTP streaming). */
  const clients = new Set<ClientSession>();
  /** Every live session, including ones that have not authenticated yet. */
  const allSessions = new Set<ClientSession>();
  const httpStreams = new Map<string, HttpStream>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });

  const broadcast = (event: BridgeEvent): void => {
    if (clients.size === 0) return;
    const payload = encodeServerFrame({ kind: 'event', event });
    for (const client of clients) client.sendText(payload);
  };

  const unsubscribe = backend.subscribe((event) => broadcast(event));

  const sendFrame = (session: ClientSession, frame: ServerFrame): void => {
    if (!allSessions.has(session)) return;
    try {
      session.sendText(encodeServerFrame(frame));
    } catch {
      /* transport already closed */
    }
  };

  const disposeSession = (session: ClientSession): void => {
    if (session.authTimer) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }
    clients.delete(session);
    allSessions.delete(session);
  };

  const closeSession = (session: ClientSession, code: number, reason?: string): void => {
    if (!allSessions.has(session)) return;
    disposeSession(session);
    try {
      session.closeTransport(code, reason);
    } catch {
      /* ignore */
    }
  };

  const createSession = (sendText: (payload: string) => void, closeTransport: (code: number, reason?: string) => void): ClientSession => {
    const session: ClientSession = {
      authed: false,
      authTimer: null,
      sendText,
      closeTransport,
    };
    allSessions.add(session);
    session.authTimer = setTimeout(() => {
      if (session.authed) return;
      sendFrame(session, { kind: 'auth_error', reason: 'auth_timeout' });
      closeSession(session, 4008, 'Authentication timeout');
    }, AUTH_TIMEOUT_MS);
    return session;
  };

  const errorShape = (err: unknown): BridgeErrorShape => toBridgeError(err).toShape();

  const handleSessionText = (session: ClientSession, text: string): void => {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      if (!session.authed) closeSession(session, 4000, 'Invalid JSON');
      return;
    }
    const frame = clientFrameSchema.safeParse(raw);
    if (!frame.success) {
      if (!session.authed) {
        sendFrame(session, { kind: 'auth_error', reason: 'bad_frame' });
        closeSession(session, 4000, 'Bad frame');
      }
      return;
    }
    const parsed = frame.data;

    if (!session.authed) {
      if (parsed.kind !== 'auth') {
        sendFrame(session, { kind: 'auth_error', reason: 'auth_required' });
        closeSession(session, 4001, 'Authentication required');
        return;
      }
      if (!tokenMatches(token, parsed.token)) {
        sendFrame(session, { kind: 'auth_error', reason: 'invalid_token' });
        closeSession(session, 4001, 'Invalid token');
        return;
      }
      session.authed = true;
      if (session.authTimer) {
        clearTimeout(session.authTimer);
        session.authTimer = null;
      }
      clients.add(session);
      sendFrame(session, { kind: 'ready', bridgeVersion: version, protocolVersion: PROTOCOL_VERSION, serverTime: Date.now() });
      sendFrame(session, { kind: 'event', event: { type: 'bridge.ready', data: { version } } });
      sendFrame(session, { kind: 'event', event: { type: 'opencode.status', data: backend.getStatus().opencode } });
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
        sendFrame(session, { kind: 'res', id, ok: true, result });
      } catch (err) {
        sendFrame(session, { kind: 'res', id, ok: false, error: errorShape(err) });
      }
    })();
  };

  // Application-level heartbeat so side panels can detect dead connections even
  // when no RPC/event traffic is flowing (browser JS cannot observe WS pings).
  const heartbeat = setInterval(() => {
    const frame: ServerFrame = { kind: 'ping', t: Date.now() };
    for (const client of clients) sendFrame(client, frame);
  }, 20_000);

  wss.on('connection', (socket: WebSocket) => {
    let alive = true;

    const session = createSession(
      (payload) => {
        if (socket.readyState === socket.OPEN) socket.send(payload);
      },
      (code, reason) => {
        try {
          socket.close(code, reason);
        } catch {
          socket.terminate();
        }
      },
    );

    socket.on('pong', () => {
      alive = true;
    });

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        closeSession(session, 4003, 'Binary frames are not supported');
        return;
      }
      handleSessionText(session, data.toString());
    });

    const cleanup = (): void => {
      disposeSession(session);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);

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

  const applyCors = (req: IncomingMessage, res: ServerResponse): void => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
      res.setHeader('access-control-expose-headers', 'x-inspector-client-id');
    }
  };

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
    });
    res.end(payload);
  };

  /**
   * HTTP streaming transport used by Firefox: `moz-extension://` is a secure
   * context, and Firefox upgrades ws:// from secure contexts to wss:// (which
   * breaks connections to a local plain-WebSocket bridge). fetch() to
   * loopback is allowed, so the same frame protocol is sent over a long-lived
   * NDJSON response (`/http/stream`) plus POST requests (`/http/send`).
   */
  const handleHttpStream = (req: IncomingMessage, res: ServerResponse): void => {
    if (!isAllowedOrigin(req.headers.origin)) {
      json(res, 403, { error: 'forbidden_origin' });
      return;
    }
    applyCors(req, res);
    const clientId = randomUUID();
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
      'x-inspector-client-id': clientId,
      connection: 'keep-alive',
    });
    // Flush headers plus one harmless line: Firefox resolves fetch() only
    // once the first body bytes arrive (Chrome resolves on headers alone).
    res.write('\n');

    const session = createSession(
      (payload) => {
        if (res.writableEnded || res.destroyed) return;
        res.write(`${payload}\n`);
      },
      () => {
        if (!res.writableEnded) {
          try {
            res.end();
          } catch {
            res.destroy();
          }
        }
      },
    );
    httpStreams.set(clientId, { res, session });

    const cleanup = (): void => {
      if (httpStreams.get(clientId)?.session === session) httpStreams.delete(clientId);
      disposeSession(session);
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
  };

  const handleHttpSend = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (!isAllowedOrigin(req.headers.origin)) {
      json(res, 403, { error: 'forbidden_origin' });
      return;
    }
    applyCors(req, res);
    const clientId = url.searchParams.get('clientId') ?? '';
    const stream = httpStreams.get(clientId);
    if (!stream) {
      json(res, 404, { error: 'unknown_client' });
      return;
    }
    let body: string;
    try {
      body = await readRequestBody(req);
    } catch (err) {
      json(res, 413, { error: err instanceof Error ? err.message : 'payload_too_large' });
      return;
    }
    handleSessionText(stream.session, body);
    res.writeHead(204, { 'cache-control': 'no-store' });
    res.end();
  };

  const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

    if (req.method === 'OPTIONS' && (url.pathname === HTTP_SEND_PATH || url.pathname === HTTP_STREAM_PATH)) {
      if (!isAllowedOrigin(req.headers.origin)) {
        json(res, 403, { error: 'forbidden_origin' });
        return;
      }
      applyCors(req, res);
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'content-type');
      res.setHeader('access-control-max-age', '600');
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      const status = backend.getStatus();
      json(res, 200, {
        ok: status.opencode.state === 'connected',
        service: 'opencode-inspector-bridge',
        version,
        opencode: status.opencode,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === HTTP_STREAM_PATH) {
      handleHttpStream(req, res);
      return;
    }

    if (req.method === 'POST' && url.pathname === HTTP_SEND_PATH) {
      void handleHttpSend(req, res, url).catch(() => {
        if (!res.headersSent) json(res, 500, { error: 'internal' });
        else if (!res.writableEnded) res.end();
      });
      return;
    }

    json(res, 404, { error: 'not_found' });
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
      for (const session of [...allSessions]) closeSession(session, 1001, 'Server shutting down');
      for (const stream of httpStreams.values()) {
        if (!stream.res.writableEnded) stream.res.end();
      }
      httpStreams.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeIdleConnections?.();
        // Any upgraded/streaming sockets still around after sessions ended.
        httpServer.closeAllConnections?.();
      });
    },
  };
}

export { RPC_METHODS };
