import { afterEach, describe, expect, it } from 'vitest';
import { BridgeClient, createBridgeSocket } from './bridgeClient';
import { createHttpBridgeSocket, httpBridgeEndpointsFor } from './httpBridgeSocket';

const encoder = new TextEncoder();

function flush(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface MockStreamBridge {
  fetchImpl: typeof fetch;
  sends: Array<{ url: string; body: string }>;
  streamUrl: string;
  push(chunk: string): void;
  end(): void;
  pushAndWait(chunk: string): Promise<void>;
}

function createMockStreamBridge(connectionId = 'conn-1'): MockStreamBridge {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const sends: Array<{ url: string; body: string }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/http/stream')) {
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson', 'x-inspector-client-id': connectionId },
      });
    }
    if (url.includes('/http/send')) {
      sends.push({ url, body: String(init?.body ?? '') });
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return {
    fetchImpl,
    sends,
    streamUrl: 'http://127.0.0.1:47831/http/stream',
    push(chunk: string) {
      controller.enqueue(encoder.encode(chunk));
    },
    end() {
      controller.close();
    },
    async pushAndWait(chunk: string) {
      controller.enqueue(encoder.encode(chunk));
      await flush();
    },
  };
}

const scope = globalThis as unknown as { browser?: unknown; chrome?: unknown; WebSocket?: unknown };

afterEach(() => {
  delete scope.browser;
  delete scope.chrome;
  delete scope.WebSocket;
});

describe('HTTP bridge endpoints', () => {
  it('maps ws/wss bridge URLs to loopback HTTP endpoints', () => {
    expect(httpBridgeEndpointsFor('ws://127.0.0.1:47831/ws')).toEqual({
      streamUrl: 'http://127.0.0.1:47831/http/stream',
      sendUrl: 'http://127.0.0.1:47831/http/send',
    });
    expect(httpBridgeEndpointsFor('wss://localhost:47831/ws?x=1')).toEqual({
      streamUrl: 'https://localhost:47831/http/stream',
      sendUrl: 'https://localhost:47831/http/send',
    });
  });

  it('rejects non-WebSocket bridge URLs', () => {
    expect(() => httpBridgeEndpointsFor('http://127.0.0.1:47831/ws')).toThrow(/ws:\/\//);
    expect(() => httpBridgeEndpointsFor('not-a-url')).toThrow(/tidak valid/);
  });
});

describe('HTTP streaming bridge socket (Firefox transport)', () => {
  it('opens a stream, posts frames and parses newline-delimited server frames', async () => {
    const mock = createMockStreamBridge();
    const socket = createHttpBridgeSocket('ws://127.0.0.1:47831/ws', { fetchImpl: mock.fetchImpl });
    const messages: string[] = [];
    const closes: Array<{ clean: boolean }> = [];
    socket.onmessage = (event) => messages.push(String(event.data));
    socket.onclose = (event) => closes.push({ clean: event.wasClean });

    expect(socket.readyState).toBe(0);
    await flush();
    expect(socket.readyState).toBe(1);

    socket.send(JSON.stringify({ kind: 'auth', token: 'rahasia' }));
    await flush();
    expect(mock.sends).toHaveLength(1);
    expect(mock.sends[0]!.url).toBe('http://127.0.0.1:47831/http/send?clientId=conn-1');
    expect(JSON.parse(mock.sends[0]!.body)).toEqual({ kind: 'auth', token: 'rahasia' });

    // Two frames in one chunk, then a third split across chunks.
    mock.push('{"kind":"ready"}\n{"kind":"event"}\n{"kind":"re');
    await flush();
    expect(messages).toEqual(['{"kind":"ready"}', '{"kind":"event"}']);
    mock.push('s","id":"r1","ok":true}\n');
    await flush();
    expect(messages).toEqual(['{"kind":"ready"}', '{"kind":"event"}', '{"kind":"res","id":"r1","ok":true}']);

    socket.close();
    expect(socket.readyState).toBe(3);
    expect(closes).toEqual([{ clean: true }]);
  });

  it('fires onclose with clean=false when the stream ends unexpectedly', async () => {
    const mock = createMockStreamBridge();
    const socket = createHttpBridgeSocket('ws://127.0.0.1:47831/ws', { fetchImpl: mock.fetchImpl });
    let errors = 0;
    const closes: Array<{ clean: boolean }> = [];
    socket.onerror = () => {
      errors += 1;
    };
    socket.onclose = (event) => closes.push({ clean: event.wasClean });
    await flush();
    mock.end();
    await flush(10);
    expect(errors).toBe(0);
    expect(closes).toEqual([{ clean: false }]);
    expect(socket.readyState).toBe(3);
  });

  it('rejects send before the stream is open', () => {
    const mock = createMockStreamBridge();
    const socket = createHttpBridgeSocket('ws://127.0.0.1:47831/ws', { fetchImpl: mock.fetchImpl });
    expect(() => socket.send('{}')).toThrow(/belum terbuka/);
    socket.close();
  });

  it('uses the HTTP transport on Firefox and native WebSocket elsewhere', () => {
    const mock = createMockStreamBridge();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock.fetchImpl;
    try {
      class FakeWebSocket {
        marker = 'websocket';
      }
      scope.WebSocket = FakeWebSocket;
      scope.chrome = { runtime: { id: 'chrome' } };
      scope.browser = { runtime: { id: 'firefox' } }; // Firefox exposes both namespaces
      const firefoxSocket = createBridgeSocket('ws://127.0.0.1:47831/ws');
      expect('marker' in (firefoxSocket as unknown as object)).toBe(false);
      expect(typeof firefoxSocket.send).toBe('function');
      firefoxSocket.close();

      delete scope.browser;
      const chromeSocket = createBridgeSocket('ws://127.0.0.1:47831/ws');
      expect((chromeSocket as unknown as { marker: string }).marker).toBe('websocket');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('BridgeClient over HTTP transport', () => {
  it('authenticates, resolves RPCs, receives events and disconnects cleanly', async () => {
    const mock = createMockStreamBridge();
    const links: string[] = [];
    const events: unknown[] = [];
    let readyCount = 0;
    const client = new BridgeClient({
      onLink: (link) => links.push(link),
      onReady: () => {
        readyCount += 1;
      },
      onEvent: (event) => events.push(event),
      createSocket: (url) => createHttpBridgeSocket(url, { fetchImpl: mock.fetchImpl }),
    });
    client.configure('ws://127.0.0.1:47831/ws', 'token-uji');
    await flush(10);
    expect(mock.sends).toHaveLength(1);
    expect(JSON.parse(mock.sends[0]!.body).kind).toBe('auth');

    await mock.pushAndWait(
      [
        '{"kind":"ready","bridgeVersion":"test","protocolVersion":1,"serverTime":1}',
        '{"kind":"event","event":{"type":"bridge.ready","data":{"version":"test"}}}',
        '{"kind":"event","event":{"type":"opencode.status","data":{"state":"connected","updatedAt":1}}}',
        '',
      ].join('\n'),
    );
    expect(readyCount).toBe(1);
    expect(client.getLinkState()).toBe('connected');
    expect(events).toHaveLength(2);

    const rpcPromise = client.rpc('status.get');
    await flush(10);
    expect(mock.sends).toHaveLength(2);
    const req = JSON.parse(mock.sends[1]!.body) as { kind: string; id: string; method: string };
    expect(req).toMatchObject({ kind: 'req', method: 'status.get' });
    await mock.pushAndWait(
      `${JSON.stringify({
        kind: 'res',
        id: req.id,
        ok: true,
        result: { bridgeVersion: 'test', bridgeTime: 2, opencode: { state: 'connected', updatedAt: 1 } },
      })}\n`,
    );
    await expect(rpcPromise).resolves.toMatchObject({ bridgeVersion: 'test' });
    expect(links).toEqual(['connecting', 'connected']);

    client.disconnect();
    expect(client.getLinkState()).toBe('disconnected');
  });
});
