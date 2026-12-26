import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

export interface FakeModel {
  id: string;
  modelID: string;
  providerID: string;
  name: string;
  type: string;
  family?: string;
  capabilities: { tools: boolean; input: string[]; output: string[] };
  limit: { context: number; output: number };
  variants: string[];
  defaultVariant?: string;
  status?: string;
  enabled: boolean;
  reasoning: boolean;
}

export interface FakeSession {
  id: string;
  title?: string;
  model?: { providerID: string; id: string; variant?: string };
  agent?: string;
  directory?: string;
}

export interface RpcCall {
  index: number;
  method: string;
  params: any;
  at: number;
}

interface Waiter {
  method: string;
  predicate: (params: any) => boolean;
  resolve: (call: RpcCall) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MODELS: FakeModel[] = [
  {
    id: 'alpha-1',
    modelID: 'alpha-1',
    providerID: 'acme',
    name: 'Acme Alpha',
    type: 'chat',
    family: 'alpha',
    capabilities: { tools: true, input: ['text', 'image'], output: ['text'] },
    limit: { context: 128000, output: 16000 },
    variants: ['low', 'high'],
    status: 'active',
    enabled: true,
    reasoning: true,
  },
  {
    id: 'beta-vision',
    modelID: 'beta-vision',
    providerID: 'acme',
    name: 'Acme Beta Vision',
    type: 'chat',
    family: 'beta',
    capabilities: { tools: true, input: ['text', 'image'], output: ['text'] },
    limit: { context: 200000, output: 32000 },
    variants: [],
    status: 'active',
    enabled: true,
    reasoning: false,
  },
  {
    id: 'gamma-text',
    modelID: 'gamma-text',
    providerID: 'other',
    name: 'Other Gamma Text',
    type: 'chat',
    capabilities: { tools: true, input: ['text'], output: ['text'] },
    limit: { context: 64000, output: 8000 },
    variants: [],
    status: 'active',
    enabled: true,
    reasoning: false,
  },
  {
    id: 'delta-off',
    modelID: 'delta-off',
    providerID: 'other',
    name: 'Other Delta (off)',
    type: 'chat',
    capabilities: { tools: false, input: ['text'], output: ['text'] },
    limit: { context: 32000, output: 4000 },
    variants: [],
    status: 'deprecated',
    enabled: false,
    reasoning: false,
  },
];

/**
 * In-process fake of the Local Bridge wire protocol for deterministic E2E tests.
 * It speaks the same frames as bridge/src/wsServer.ts without touching OpenCode.
 */
export class FakeBridge {
  port = 0;
  token = 'e2e-token-0123456789abcdef';
  calls: RpcCall[] = [];
  sessions = new Map<string, FakeSession>();
  messagesBySession = new Map<string, any[]>();
  formsBySession = new Map<string, any[]>();
  missingSessions = new Set<string>();
  project = {
    id: 'proj_demo',
    name: 'toko-demo',
    directory: 'C:/demo/toko',
    framework: 'vite-react',
    frameworkLabel: 'Vite + React',
    devUrl: 'http://localhost:5199',
    devServer: 'online',
    detectedAt: 1,
  };
  models: FakeModel[] = MODELS;
  providers = [
    { id: 'acme', name: 'Acme Labs', activation: 'enabled' },
    { id: 'other', name: 'Other Provider', activation: 'enabled' },
  ];
  defaultModelId = 'beta-vision';
  agents = [
    { id: 'build', name: 'Build', description: 'Terapkan perubahan file', mode: 'primary' },
    { id: 'plan', name: 'Plan', description: 'Susun rencana tanpa mengubah file', mode: 'primary' },
  ];
  diffFiles: Array<{ file: string; patch: string; additions: number; deletions: number; status: string }> = [];
  forkShouldFail = false;
  autoRespondSwitchModel = true;

  private sessionSeq = 0;
  private messageSeq = 0;
  private httpServer: Server | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private httpClients = new Map<string, { res: import('node:http').ServerResponse; authed: boolean }>();
  private waiters: Waiter[] = [];
  private listenPort = 0;

  wsUrl(): string {
    return `ws://127.0.0.1:${this.port}/ws`;
  }

  async start(port = 0): Promise<void> {
    this.httpServer = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.wss = new WebSocketServer({ noServer: true });
    this.httpServer.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/ws')) {
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.wss!.emit('connection', ws));
    });
    this.wss.on('connection', (ws) => this.onConnection(ws));
    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once('error', reject);
      this.httpServer!.listen(port, '127.0.0.1', () => {
        this.httpServer!.off('error', reject);
        resolve();
      });
    });
    const address = this.httpServer.address() as AddressInfo;
    this.port = address.port;
    this.listenPort = address.port;
  }

  async stop(): Promise<void> {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('bridge stopped'));
    }
    for (const client of this.clients) client.terminate();
    this.clients.clear();
    for (const client of this.httpClients.values()) {
      if (!client.res.writableEnded) client.res.end();
    }
    this.httpClients.clear();
    const wss = this.wss;
    const httpServer = this.httpServer;
    this.wss = null;
    this.httpServer = null;
    if (wss) await new Promise<void>((resolve) => wss.close(() => resolve()));
    if (httpServer) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeIdleConnections?.();
        httpServer.closeAllConnections?.();
      });
    }
  }

  /** Stop listening and start again on the same port, keeping all state. */
  async restart(): Promise<void> {
    const port = this.listenPort;
    await this.stop();
    await this.start(port);
  }

  send(ws: WebSocket, frame: unknown): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
  }

  private sendHttp(client: { res: import('node:http').ServerResponse }, frame: unknown): void {
    if (client.res.writableEnded || client.res.destroyed) return;
    client.res.write(`${JSON.stringify(frame)}\n`);
  }

  broadcast(frame: unknown): void {
    const payload = JSON.stringify(frame);
    for (const ws of this.clients) if (ws.readyState === ws.OPEN) ws.send(payload);
    for (const client of this.httpClients.values()) {
      if (client.authed) this.sendHttp(client, frame);
    }
  }

  emitOpencode(type: string, data: Record<string, unknown>, created = Date.now()): void {
    this.broadcast({ kind: 'event', event: { type: 'opencode.event', data: { type, data, created } } });
  }

  emitStatus(state: 'connected' | 'connecting' | 'disconnected', error?: string): void {
    this.broadcast({
      kind: 'event',
      event: { type: 'opencode.status', data: { state, version: state === 'connected' ? '2.6.7' : undefined, error, updatedAt: Date.now() } },
    });
  }

  private statusPayload() {
    return { state: 'connected', version: '2.6.7', updatedAt: Date.now() };
  }

  /** Firefox-friendly HTTP transport mirroring bridge `/http/stream` + `/http/send`. */
  private async handleHttp(req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const origin = req.headers.origin;
    if (origin && origin.startsWith('moz-extension://')) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-expose-headers', 'x-inspector-client-id');
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'fake-bridge' }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/http/stream') {
      const clientId = randomUUID();
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'x-inspector-client-id': clientId,
      });
      // Firefox only resolves fetch() after the first body chunk arrives.
      res.write('\n');
      const client = { res, authed: false };
      this.httpClients.set(clientId, client);
      res.on('close', () => this.httpClients.delete(clientId));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/http/send') {
      const clientId = url.searchParams.get('clientId') ?? '';
      const client = this.httpClients.get(clientId);
      if (!client) {
        res.writeHead(404);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8');
      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        res.writeHead(204);
        res.end();
        return;
      }
      const send = (frame: unknown) => this.sendHttp(client, frame);
      if (!client.authed) {
        if (msg.kind === 'auth' && msg.token === this.token) {
          client.authed = true;
          send({ kind: 'ready', bridgeVersion: '0.1.0-e2e', protocolVersion: 1, serverTime: Date.now() });
          send({ kind: 'event', event: { type: 'bridge.ready', data: { version: '0.1.0-e2e' } } });
          send({ kind: 'event', event: { type: 'opencode.status', data: this.statusPayload() } });
          send({ kind: 'event', event: { type: 'opencode.event', data: { type: 'server.connected', data: {} } } });
          res.writeHead(204);
          res.end();
        } else {
          send({ kind: 'auth_error', reason: 'invalid_token' });
          res.writeHead(204);
          res.end();
          setTimeout(() => {
            if (!client.res.writableEnded) client.res.end();
          }, 20);
        }
        return;
      }
      if (msg.kind === 'req') {
        void this.handleRpc(send, msg.id, msg.method, msg.params);
      }
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  }

  private onConnection(ws: WebSocket): void {
    let authed = false;
    ws.on('message', (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!authed) {
        if (msg.kind === 'auth' && msg.token === this.token) {
          authed = true;
          this.clients.add(ws);
          this.send(ws, { kind: 'ready', bridgeVersion: '0.1.0-e2e', protocolVersion: 1, serverTime: Date.now() });
          this.send(ws, { kind: 'event', event: { type: 'bridge.ready', data: { version: '0.1.0-e2e' } } });
          this.send(ws, { kind: 'event', event: { type: 'opencode.status', data: this.statusPayload() } });
          this.send(ws, { kind: 'event', event: { type: 'opencode.event', data: { type: 'server.connected', data: {} } } });
        } else {
          this.send(ws, { kind: 'auth_error', reason: 'invalid_token' });
          ws.close(4001);
        }
        return;
      }
      if (msg.kind === 'req') {
        void this.handleRpc((frame) => this.send(ws, frame), msg.id, msg.method, msg.params);
      }
    });
    ws.on('close', () => this.clients.delete(ws));
    ws.on('error', () => this.clients.delete(ws));
  }

  /** Resolves with the next RPC call (registered before the triggering action). */
  waitForRpc(method: string, predicate: (params: any) => boolean = () => true, timeoutMs = 15_000): Promise<RpcCall> {
    return new Promise<RpcCall>((resolve, reject) => {
      const waiter: Waiter = {
        method,
        predicate,
        resolve: (call) => {
          resolve(call);
        },
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error(`Timed out waiting for RPC "${method}"`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  countCalls(method: string, predicate: (params: any) => boolean = () => true): number {
    return this.calls.filter((c) => c.method === method && predicate(c.params)).length;
  }

  private async handleRpc(send: (frame: unknown) => void, id: string, method: string, params: any): Promise<void> {
    const call: RpcCall = { index: this.calls.length, method, params, at: Date.now() };
    this.calls.push(call);
    for (const waiter of [...this.waiters]) {
      if (waiter.method !== method || !waiter.predicate(params)) continue;
      this.waiters = this.waiters.filter((w) => w !== waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(call);
      break;
    }
    try {
      const result = await this.dispatch(method, params);
      send({ kind: 'res', id, ok: true, result });
    } catch (err: any) {
      send({
        kind: 'res',
        id,
        ok: false,
        error: { code: err?.code ?? 'internal', message: err?.message ?? 'fake bridge error' },
      });
    }
  }

  private error(code: string, message: string): Error & { code: string } {
    return Object.assign(new Error(message), { code });
  }

  private async dispatch(method: string, params: any): Promise<unknown> {
    switch (method) {
      case 'status.get':
        return { bridgeVersion: '0.1.0-e2e', opencode: this.statusPayload(), bridgeTime: Date.now() };
      case 'project.detect':
        return { ...this.project, directory: params?.directory ?? this.project.directory, detectedAt: Date.now() };
      case 'project.locate':
        return {
          project: { ...this.project, detectedAt: Date.now() },
          source: 'url-path',
        };
      case 'models.list': {
        const defaultModel = this.models.find((m) => m.modelID === this.defaultModelId) ?? null;
        return { providers: this.providers, models: this.models, defaultModel, fetchedAt: Date.now() };
      }
      case 'agent.list':
        return { agents: this.agents.map((agent) => ({ ...agent })) };
      case 'agent.switch': {
        const session = this.sessions.get(params.sessionId);
        if (!session) throw this.error('session_not_found', 'Session not found');
        const next = String(params.agent ?? '');
        if (!this.agents.some((agent) => agent.id === next)) {
          throw this.error('bad_request', `Agent ${next} not found`);
        }
        const previous = session.agent;
        session.agent = next;
        this.emitOpencode('session.agent.selected', { sessionID: params.sessionId, agent: next, previous });
        return { ok: true, agent: next };
      }
      case 'session.create': {
        const id = `ses_fake_${++this.sessionSeq}`;
        const agent = typeof params?.agent === 'string' && params.agent ? params.agent : 'build';
        const session: FakeSession = {
          id,
          title: params?.title,
          model: params?.model ?? undefined,
          agent,
          directory: params?.directory,
        };
        this.sessions.set(id, session);
        return { id, title: session.title, model: session.model, agent: session.agent, createdAt: Date.now() };
      }
      case 'session.get': {
        const session = this.sessions.get(params?.sessionId);
        if (!session || this.missingSessions.has(params.sessionId)) {
          return { exists: false, sessionId: params.sessionId };
        }
        return {
          exists: true,
          sessionId: session.id,
          title: session.title,
          model: session.model,
          agent: session.agent,
        };
      }
      case 'session.context': {
        const session = this.sessions.get(params?.sessionId);
        if (!session || this.missingSessions.has(params.sessionId)) throw this.error('session_not_found', 'Session not found');
        const ref = session.model ?? { providerID: 'acme', id: this.defaultModelId };
        const model =
          this.models.find((m) => m.providerID === ref.providerID && m.modelID === ref.id) ??
          this.models.find((m) => m.modelID === this.defaultModelId);
        const limit = model?.limit.context ?? 200_000;
        const used = Math.min(limit, 12_480);
        return { used, limit, measured: used, compacted: false };
      }
      case 'session.messages':
        return { messages: this.messagesBySession.get(params.sessionId) ?? [], nextCursor: null };
      case 'session.prompt':
        return { messageId: `msg_user_${++this.messageSeq}` };
      case 'session.interrupt':
        return { ok: true };
      case 'session.switchModel': {
        const session = this.sessions.get(params.sessionId);
        if (!session) throw this.error('session_not_found', 'Session not found');
        const model = { ...params.model };
        if (!this.autoRespondSwitchModel) {
          return { model: session.model ?? model };
        }
        session.model = model.variant ? { providerID: model.providerID, id: model.id, variant: model.variant } : { providerID: model.providerID, id: model.id };
        return { model: session.model };
      }
      case 'session.rename': {
        const session = this.sessions.get(params.sessionId);
        if (session) session.title = params.title;
        return { ok: true };
      }
      case 'session.fork': {
        if (this.forkShouldFail) throw this.error('internal', 'fork gagal');
        const source = this.sessions.get(params.sessionId);
        if (!source) throw this.error('session_not_found', 'Session not found');
        const id = `ses_fake_${++this.sessionSeq}`;
        const copy: FakeSession = {
          id,
          title: `${source.title ?? 'Sesi'} (fork)`,
          model: source.model ? { ...source.model } : undefined,
          agent: source.agent,
          directory: source.directory,
        };
        this.sessions.set(id, copy);
        const messages = this.messagesBySession.get(source.id);
        if (messages) this.messagesBySession.set(id, structuredClone(messages));
        return { id, title: copy.title, model: copy.model, agent: copy.agent, createdAt: Date.now() };
      }
      case 'session.diff':
        return { files: this.diffFiles };
      case 'permission.list':
        return { requests: [] };
      case 'permission.reply':
        return { ok: true };
      case 'form.list':
        return { forms: this.formsBySession.get(params.sessionId) ?? [] };
      case 'form.reply': {
        const forms = this.formsBySession.get(params.sessionId);
        if (forms) this.formsBySession.set(params.sessionId, forms.filter((form) => form.id !== params.formId));
        return { ok: true };
      }
      case 'form.cancel': {
        const forms = this.formsBySession.get(params.sessionId);
        if (forms) this.formsBySession.set(params.sessionId, forms.filter((form) => form.id !== params.formId));
        return { ok: true };
      }
      default:
        throw this.error('not_supported', `Unknown method ${method}`);
    }
  }
}
