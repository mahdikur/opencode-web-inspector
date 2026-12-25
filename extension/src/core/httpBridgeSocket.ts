/**
 * Firefox-friendly bridge transport.
 *
 * Firefox treats `moz-extension://` as a secure context and upgrades `ws://`
 * connections from secure contexts to `wss://` (mixed-content protection).
 * A local bridge listens on plain `ws://127.0.0.1`, so the connection fails
 * before reaching the server. `fetch()` to loopback is allowed, so this module
 * exposes the exact same frame protocol over:
 *
 *   GET  /http/stream  -> long-lived NDJSON stream (server → client)
 *   POST /http/send    -> one JSON frame per request (client → server)
 *
 * The returned object implements the small `SocketLike` surface BridgeClient
 * needs, including WebSocket-like readyState values and event handlers.
 */
import type { SocketLike } from './bridgeClient';

export interface HttpBridgeSocketOptions {
  fetchImpl?: typeof fetch;
}

export interface HttpBridgeEndpoints {
  streamUrl: string;
  sendUrl: string;
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/** Derive HTTP streaming endpoints from a ws:// or wss:// bridge URL. */
export function httpBridgeEndpointsFor(wsUrl: string): HttpBridgeEndpoints {
  let parsed: URL;
  try {
    parsed = new URL(wsUrl);
  } catch {
    throw new Error('URL Local Bridge tidak valid.');
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error('URL Local Bridge harus memakai ws:// atau wss://.');
  }
  const protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
  const origin = `${protocol}//${parsed.host}`;
  return {
    streamUrl: `${origin}/http/stream`,
    sendUrl: `${origin}/http/send`,
  };
}

export function createHttpBridgeSocket(wsUrl: string, options: HttpBridgeSocketOptions = {}): SocketLike {
  const endpoints = httpBridgeEndpointsFor(wsUrl);
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  let readyState = CONNECTING;
  let closedByClient = false;
  let cleaned = false;
  let connectionId: string | null = null;
  let controller: AbortController | null = null;

  const abortStream = (): void => {
    try {
      controller?.abort();
    } catch {
      /* already aborted */
    }
  };

  const finish = (clean: boolean): void => {
    if (cleaned) return;
    cleaned = true;
    readyState = CLOSED;
    abortStream();
    try {
      socket.onclose?.({
        type: 'close',
        code: clean ? 1000 : 1006,
        reason: '',
        wasClean: clean,
      } as CloseEvent);
    } catch {
      /* listener errors must not break cleanup */
    }
  };

  const fail = (): void => {
    if (cleaned || closedByClient) return;
    try {
      socket.onerror?.({ type: 'error' } as Event);
    } catch {
      /* ignore */
    }
    finish(false);
  };

  const socket: SocketLike = {
    get readyState() {
      return readyState;
    },
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,

    send(data: string): void {
      if (readyState !== OPEN || !connectionId) {
        throw new Error('Koneksi HTTP Local Bridge belum terbuka.');
      }
      const clientId = connectionId;
      void fetchImpl(`${endpoints.sendUrl}?clientId=${encodeURIComponent(clientId)}`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=UTF-8' },
        body: data,
        cache: 'no-store',
        credentials: 'omit',
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
        })
        .catch(() => {
          fail();
        });
    },

    close(): void {
      if (closedByClient) return;
      closedByClient = true;
      if (readyState === CONNECTING || readyState === OPEN) readyState = CLOSING;
      abortStream();
      finish(true);
    },
  };

  void (async () => {
    try {
      controller = new AbortController();
      const res = await fetchImpl(endpoints.streamUrl, {
        method: 'GET',
        headers: { accept: 'application/x-ndjson' },
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const id = res.headers.get('x-inspector-client-id');
      if (!id) throw new Error('Local Bridge tidak mengirim x-inspector-client-id.');
      connectionId = id;
      if (closedByClient) return;

      readyState = OPEN;
      try {
        socket.onopen?.({ type: 'open' } as Event);
      } catch {
        /* listener errors surface through close */
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (closedByClient || cleaned) return;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) {
            socket.onmessage?.({ data: line } as MessageEvent);
            if (closedByClient || cleaned) return;
          }
          newline = buffer.indexOf('\n');
        }
      }
      const tail = buffer.trim();
      if (tail && !closedByClient && !cleaned) {
        socket.onmessage?.({ data: tail } as MessageEvent);
      }
      if (closedByClient) finish(true);
      else finish(false);
    } catch {
      if (closedByClient) {
        finish(true);
      } else {
        fail();
      }
    }
  })();

  return socket;
}
