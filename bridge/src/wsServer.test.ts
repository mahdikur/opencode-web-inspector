import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { BridgeEvent, BridgeStatus, RpcMethod, RpcResult } from '@inspector/protocol';
import { startBridgeServer, type BridgeBackend, type RunningBridgeServer } from './wsServer.js';

const TOKEN = 'unit-test-token-0123456789';

interface Harness {
  server: RunningBridgeServer;
  emit: (event: BridgeEvent) => void;
}

interface Client {
  ws: WebSocket;
  reader: SocketReader;
}

const cleanups: Array<() => Promise<void>> = [];

function makeStatus(): BridgeStatus {
  return {
    bridgeVersion: 'test',
    bridgeTime: 1,
    opencode: { state: 'connected', version: '2.6.7', updatedAt: 1 },
  };
}

function startFakeBridge(overrides: Partial<BridgeBackend> = {}): Promise<Harness> {
  let listener: ((event: BridgeEvent) => void) | null = null;
  const backend: BridgeBackend = {
    handle: async <M extends RpcMethod>(method: M, params: unknown): Promise<RpcResult<M>> => {
      if (method === 'status.get') return makeStatus() as RpcResult<M>;
      if (method === 'session.create') {
        const p = params as { directory: string; title?: string };
        return { id: 'ses_new', title: p.title, createdAt: 10 } as RpcResult<M>;
      }
      if (method === 'project.detect') {
        return { id: 'p1', name: 'demo', directory: 'C:/demo' } as unknown as RpcResult<M>;
      }
      throw new Error('unexpected method');
    },
    getStatus: makeStatus,
    subscribe: (fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    ...overrides,
  };
  return startBridgeServer({ backend, token: TOKEN, port: 0, version: 'test' }).then((server) => {
    cleanups.push(() => server.close());
    return { server, emit: (event) => listener?.(event) };
  });
}

function connect(url: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const reader = new SocketReader(ws);
    ws.once('open', () => resolve({ ws, reader }));
    ws.once('error', reject);
  });
}

/** Buffers incoming frames so fast bursts (ready + events) are never missed. */
class SocketReader {
  private queue: Record<string, unknown>[] = [];
  private waiters: Array<(value: Record<string, unknown>) => void> = [];

  constructor(ws: WebSocket) {
    ws.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>;
      const waiter = this.waiters.shift();
      if (waiter) waiter(frame);
      else this.queue.push(frame);
    });
  }

  next(timeoutMs = 3000): Promise<Record<string, unknown>> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for frame')), timeoutMs);
      this.waiters.push((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }
}

async function authedClient(url: string, token = TOKEN): Promise<Client> {
  const client = await connect(url);
  client.ws.send(JSON.stringify({ kind: 'auth', token }));
  expect(await client.reader.next()).toMatchObject({ kind: 'ready' });
  // bridge.ready + opencode.status events follow
  expect((await client.reader.next()).kind).toBe('event');
  expect((await client.reader.next()).kind).toBe('event');
  return client;
}

interface HttpClient {
  clientId: string;
  next(timeoutMs?: number): Promise<Record<string, unknown>>;
  send(frame: Record<string, unknown>): Promise<Response>;
  close(): void;
}

/** Long-lived NDJSON client for the Firefox-friendly HTTP transport. */
async function connectHttp(server: RunningBridgeServer, origin?: string): Promise<HttpClient> {
  const controller = new AbortController();
  cleanups.push(async () => {
    controller.abort();
  });
  const res = await fetch(`${server.httpUrl}/http/stream`, {
    signal: controller.signal,
    headers: origin ? { origin } : undefined,
  });
  if (!res.ok || !res.body) throw new Error(`HTTP stream failed: ${res.status}`);
  const clientId = res.headers.get('x-inspector-client-id');
  if (!clientId) throw new Error('missing x-inspector-client-id');

  const queue: Record<string, unknown>[] = [];
  const waiters: Array<(value: Record<string, unknown>) => void> = [];
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = res.body.getReader();

  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line) {
            const frame = JSON.parse(line) as Record<string, unknown>;
            const waiter = waiters.shift();
            if (waiter) waiter(frame);
            else queue.push(frame);
          }
          index = buffer.indexOf('\n');
        }
      }
    } catch {
      /* stream aborted */
    }
  })();

  return {
    clientId,
    next(timeoutMs = 3000) {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for HTTP frame')), timeoutMs);
        waiters.push((value) => {
          clearTimeout(timer);
          resolve(value);
        });
      });
    },
    send(frame) {
      return fetch(`${server.httpUrl}/http/send?clientId=${encodeURIComponent(clientId)}`, {
        method: 'POST',
        headers: {
          'content-type': 'text/plain;charset=UTF-8',
          ...(origin ? { origin } : {}),
        },
        body: JSON.stringify(frame),
      });
    },
    close() {
      controller.abort();
    },
  };
}

async function authedHttpClient(server: RunningBridgeServer, token = TOKEN, origin?: string): Promise<HttpClient> {
  const client = await connectHttp(server, origin);
  const authRes = await client.send({ kind: 'auth', token });
  expect(authRes.status).toBe(204);
  expect(await client.next()).toMatchObject({ kind: 'ready' });
  expect((await client.next()).kind).toBe('event');
  expect((await client.next()).kind).toBe('event');
  return client;
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('bridge WebSocket server', () => {
  it('rejects an invalid token and closes the socket', async () => {
    const { server } = await startFakeBridge();
    const client = await connect(server.wsUrl);
    client.ws.send(JSON.stringify({ kind: 'auth', token: 'wrong-token-0123456789' }));
    expect(await client.reader.next()).toEqual({ kind: 'auth_error', reason: 'invalid_token' });
    const code = await new Promise<number>((resolve) => client.ws.once('close', (c) => resolve(c)));
    expect(code).toBe(4001);
  });

  it('serves health endpoint', async () => {
    const { server } = await startFakeBridge();
    const res = await fetch(`${server.httpUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('opencode-inspector-bridge');
  });

  it('handles RPC calls and errors after auth', async () => {
    const { server } = await startFakeBridge();
    const { ws, reader } = await authedClient(server.wsUrl);

    ws.send(JSON.stringify({ kind: 'req', id: 'r1', method: 'status.get' }));
    const statusFrame = await reader.next();
    expect(statusFrame.kind).toBe('res');
    expect(statusFrame.ok).toBe(true);
    expect((statusFrame.result as BridgeStatus).opencode.version).toBe('2.6.7');

    ws.send(
      JSON.stringify({
        kind: 'req',
        id: 'r2',
        method: 'session.create',
        params: { directory: 'C:/demo', title: 'Landing' },
      }),
    );
    const createFrame = await reader.next();
    expect(createFrame).toMatchObject({ kind: 'res', id: 'r2', ok: true, result: { id: 'ses_new' } });

    ws.send(JSON.stringify({ kind: 'req', id: 'r3', method: 'session.explode' }));
    const unknownFrame = await reader.next();
    expect(unknownFrame).toMatchObject({ kind: 'res', id: 'r3', ok: false });
    expect((unknownFrame.error as { code: string }).code).toBe('not_supported');

    ws.close();
  });

  it('broadcasts backend events only to authenticated clients', async () => {
    const { server, emit } = await startFakeBridge();
    const { ws, reader } = await authedClient(server.wsUrl);
    emit({ type: 'opencode.event', data: { type: 'session.text.delta', data: { delta: 'Hi' } } });
    const frame = await reader.next();
    expect(frame.kind).toBe('event');
    expect(frame.event).toEqual({ type: 'opencode.event', data: { type: 'session.text.delta', data: { delta: 'Hi' } } });
    ws.close();
  });

  it('requires auth before accepting requests', async () => {
    const { server } = await startFakeBridge();
    const client = await connect(server.wsUrl);
    client.ws.send(JSON.stringify({ kind: 'req', id: 'x', method: 'status.get' }));
    expect(await client.reader.next()).toEqual({ kind: 'auth_error', reason: 'auth_required' });
    client.ws.close();
  });
});

describe('bridge HTTP streaming transport (Firefox)', () => {
  it('authenticates, handles RPCs and broadcasts events over the NDJSON stream', async () => {
    const { server, emit } = await startFakeBridge();
    const client = await authedHttpClient(server, TOKEN, 'moz-extension://11111111-2222-4333-8444-555555555555');

    const reqRes = await client.send({ kind: 'req', id: 'h1', method: 'status.get' });
    expect(reqRes.status).toBe(204);
    const statusFrame = await client.next();
    expect(statusFrame).toMatchObject({ kind: 'res', id: 'h1', ok: true });
    expect((statusFrame.result as BridgeStatus).opencode.version).toBe('2.6.7');

    emit({ type: 'opencode.event', data: { type: 'session.text.delta', data: { delta: 'Halo' } } });
    const eventFrame = await client.next();
    expect(eventFrame).toMatchObject({ kind: 'event', event: { type: 'opencode.event' } });

    // pong keeps the connection alive and produces no response frame
    const pongRes = await client.send({ kind: 'pong' });
    expect(pongRes.status).toBe(204);
    client.close();
  });

  it('rejects an invalid token and ends the stream', async () => {
    const { server } = await startFakeBridge();
    const client = await connectHttp(server);
    await client.send({ kind: 'auth', token: 'wrong-token-0123456789' });
    expect(await client.next()).toEqual({ kind: 'auth_error', reason: 'invalid_token' });
    await expect(client.next(1500)).rejects.toThrow(/Timed out/);
    client.close();
  });

  it('enforces the origin allowlist and known client ids', async () => {
    const { server } = await startFakeBridge();
    const blocked = await fetch(`${server.httpUrl}/http/stream`, { headers: { origin: 'https://evil.example' } });
    expect(blocked.status).toBe(403);
    const blockedSend = await fetch(`${server.httpUrl}/http/send?clientId=abc`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'text/plain' },
      body: JSON.stringify({ kind: 'pong' }),
    });
    expect(blockedSend.status).toBe(403);

    const valid = await connectHttp(server, 'moz-extension://abc');
    const unknown = await fetch(`${server.httpUrl}/http/send?clientId=does-not-exist`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ kind: 'pong' }),
    });
    expect(unknown.status).toBe(404);
    valid.close();
  });

  it('broadcasts the same event to WebSocket and HTTP clients', async () => {
    const { server, emit } = await startFakeBridge();
    const wsClient = await authedClient(server.wsUrl);
    const httpClient = await authedHttpClient(server);
    emit({ type: 'opencode.event', data: { type: 'session.text.delta', data: { delta: 'dua klien' } } });
    const wsFrame = await wsClient.reader.next();
    const httpFrame = await httpClient.next();
    expect(wsFrame.kind).toBe('event');
    expect(httpFrame.kind).toBe('event');
    expect(httpFrame.event).toEqual(wsFrame.event);
    wsClient.ws.close();
    httpClient.close();
  });
});
