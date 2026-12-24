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

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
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
