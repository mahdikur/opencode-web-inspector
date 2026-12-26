import { OpenCode } from '@opencode/client';
import type { OpenCodeClient } from '@opencode/client';
import { Service } from '@opencode/client/service';
import type { Endpoint } from '@opencode/client/service';
import { normalizeQuestionForm } from '@inspector/protocol';
import {
  FORWARDED_OPENCODE_EVENTS,
  type AgentInfo,
  type AgentsResult,
  type BridgeErrorShape,
  type BridgeEvent,
  type BridgeStatus,
  type BridgeErrorCode,
  type CreatedSession,
  type FileDiffInfo,
  type FormAnswer,
  type MessagesResult,
  type ModelInfo,
  type ModelRef,
  type ModelsResult,
  type OpenCodeMessage,
  type OpenCodeStatus,
  type PermissionDecision,
  type PermissionRequest,
  type ProjectContext,
  type PromptFileAttachment,
  type ProviderInfo,
  type QuestionForm,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type SessionContextUsage,
  type SessionLookup,
} from '@inspector/protocol';
import { z } from 'zod';
import { BridgeError, toBridgeError } from './errors.js';
import { resolveOpenCodeServiceCommand } from './opencodeCli.js';
import { detectProject, locateProject } from './projects.js';

const BRIDGE_VERSION = '0.1.0';

/* --------------------------- param schemas -------------------------- */

const directorySchema = z.string().trim().min(1, 'Folder project wajib diisi.');
const modelRefSchema = z.object({
  providerID: z.string().min(1),
  id: z.string().min(1),
  variant: z.string().optional(),
});
const fileAttachmentSchema = z.object({
  uri: z.string().min(1),
  name: z.string().optional(),
  description: z.string().optional(),
});

const paramSchemas = {
  'status.get': z.undefined(),
  'project.detect': z.object({ directory: directorySchema }),
  'project.locate': z.object({
    url: z.string().max(2048).optional(),
    port: z.number().int().min(1).max(65535).optional(),
  }),
  'models.list': z.object({ directory: directorySchema, refresh: z.boolean().optional() }),
  'agent.list': z.object({ directory: directorySchema }),
  'agent.switch': z.object({
    sessionId: z.string().min(1),
    agent: z.string().trim().min(1).max(120),
  }),
  'session.create': z.object({
    directory: directorySchema,
    title: z.string().max(200).optional(),
    model: modelRefSchema.nullish(),
    agent: z.string().optional(),
  }),
  'session.get': z.object({ sessionId: z.string().min(1) }),
  'session.context': z.object({ sessionId: z.string().min(1) }),
  'session.messages': z.object({
    sessionId: z.string().min(1),
    limit: z.number().int().min(1).max(500).optional(),
    order: z.enum(['asc', 'desc']).optional(),
  }),
  'session.prompt': z.object({
    sessionId: z.string().min(1),
    text: z.string().min(1),
    files: z.array(fileAttachmentSchema).max(10).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    delivery: z.enum(['steer', 'queue']).optional(),
    resume: z.boolean().optional(),
    id: z.string().optional(),
  }),
  'session.interrupt': z.object({ sessionId: z.string().min(1) }),
  'session.switchModel': z.object({ sessionId: z.string().min(1), model: modelRefSchema }),
  'session.rename': z.object({ sessionId: z.string().min(1), title: z.string().trim().min(1).max(200) }),
  'session.fork': z.object({ sessionId: z.string().min(1) }),
  'session.diff': z.object({ sessionId: z.string().min(1) }),
  'permission.list': z.object({ sessionId: z.string().min(1) }),
  'permission.reply': z.object({
    sessionId: z.string().min(1),
    requestId: z.string().min(1),
    decision: z.enum(['once', 'always', 'reject']),
    message: z.string().max(2000).optional(),
  }),
  'form.list': z.object({ sessionId: z.string().min(1) }),
  'form.reply': z.object({
    sessionId: z.string().min(1),
    formId: z.string().min(1),
    answer: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])),
  }),
  'form.cancel': z.object({
    sessionId: z.string().min(1),
    formId: z.string().min(1),
    message: z.string().max(2000).optional(),
  }),
} satisfies Record<RpcMethod, z.ZodTypeAny>;

/* ------------------------- raw OpenCode shapes ----------------------- */

interface RawModel {
  id?: string;
  modelID?: string;
  providerID?: string;
  name?: string;
  type?: string;
  family?: string;
  status?: string;
  enabled?: boolean;
  capabilities?: {
    tools?: boolean;
    input?: string[];
    output?: string[];
    temperature?: boolean;
    freeform?: string[];
  };
  variants?: Array<{ id?: string; settings?: Record<string, unknown> }>;
  experimental?: { defaultVariant?: string };
  compatibility?: { reasoningField?: string };
  limit?: { context?: number; input?: number; output?: number };
}

interface RawSession {
  id: string;
  title?: string;
  model?: ModelRef;
  agent?: string;
  time?: { created?: number; updated?: number };
}

interface RawAgent {
  id?: string;
  name?: string;
  description?: string;
  mode?: string;
  hidden?: boolean;
  color?: string;
}

function normalizeAgent(raw: RawAgent): AgentInfo | null {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
    ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
    mode: typeof raw.mode === 'string' ? raw.mode : 'all',
    ...(raw.hidden === true ? { hidden: true } : {}),
    ...(typeof raw.color === 'string' && raw.color ? { color: raw.color } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause instanceof Error && err.cause.message ? ` (${err.cause.message})` : '';
    return `${err.message}${cause}`.slice(0, 300);
  }
  try {
    return JSON.stringify(err).slice(0, 300);
  } catch {
    return 'Unknown error';
  }
}

function isTransportError(err: unknown): boolean {
  if (err instanceof BridgeError) return err.code === 'opencode_unavailable';
  const msg = describeError(err).toLowerCase();
  return /fetch failed|econnrefused|econnreset|connection refused|socket|network|terminated|other side closed|unable to connect/.test(
    msg,
  );
}

function normalizeModel(raw: RawModel): ModelInfo {
  const variants = Array.isArray(raw.variants) ? raw.variants : [];
  const variantIds = variants.map((v) => v.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
  const hasReasoningVariant = variants.some(
    (v) => isRecord(v.settings) && Object.keys(v.settings).some((k) => /reason|thinking/i.test(k)),
  );
  const caps = isRecord(raw.capabilities) ? raw.capabilities : {};
  const limit = isRecord(raw.limit) ? raw.limit : {};
  const modelID = typeof raw.modelID === 'string' ? raw.modelID : (raw.id ?? '');
  return {
    id: modelID,
    modelID,
    providerID: typeof raw.providerID === 'string' ? raw.providerID : 'unknown',
    name: typeof raw.name === 'string' && raw.name ? raw.name : modelID,
    type: typeof raw.type === 'string' ? raw.type : undefined,
    family: typeof raw.family === 'string' ? raw.family : undefined,
    capabilities: {
      tools: caps.tools !== false,
      input: Array.isArray(caps.input) ? caps.input.filter((x): x is string => typeof x === 'string') : ['text'],
      output: Array.isArray(caps.output) ? caps.output.filter((x): x is string => typeof x === 'string') : ['text'],
      temperature: typeof caps.temperature === 'boolean' ? caps.temperature : undefined,
      freeform: Array.isArray(caps.freeform) ? caps.freeform.filter((x): x is string => typeof x === 'string') : undefined,
    },
    limit: {
      context: typeof limit.context === 'number' ? limit.context : 0,
      input: typeof limit.input === 'number' ? limit.input : undefined,
      output: typeof limit.output === 'number' ? limit.output : 0,
    },
    variants: variantIds,
    defaultVariant:
      isRecord(raw.experimental) && typeof raw.experimental.defaultVariant === 'string'
        ? raw.experimental.defaultVariant
        : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    enabled: raw.enabled !== false,
    reasoning: Boolean(raw.compatibility?.reasoningField) || hasReasoningVariant,
  };
}

function sessionToCreated(raw: RawSession): CreatedSession {
  return {
    id: raw.id,
    title: raw.title,
    model: raw.model,
    ...(raw.agent ? { agent: raw.agent } : {}),
    createdAt: raw.time?.created,
  };
}

function toJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/* --------------------------- OpenCode host --------------------------- */

export class OpenCodeHost {
  private client: OpenCodeClient | null = null;
  private connecting: Promise<OpenCodeClient> | null = null;
  private stopped = false;
  private listeners = new Set<(event: BridgeEvent) => void>();
  private status: OpenCodeStatus = { state: 'disconnected', updatedAt: Date.now() };
  private modelCache = new Map<string, { result: ModelsResult; at: number }>();
  private log: (message: string) => void;

  constructor(options: { log?: (message: string) => void } = {}) {
    this.log = options.log ?? ((message) => console.log(`[opencode] ${message}`));
  }

  subscribe(listener: (event: BridgeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStatus(): BridgeStatus {
    return { bridgeVersion: BRIDGE_VERSION, opencode: { ...this.status }, bridgeTime: Date.now() };
  }

  start(): void {
    void this.subscribeLoop();
  }

  stop(): void {
    this.stopped = true;
    this.client = null;
  }

  private emit(event: BridgeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A broken subscriber must never take down the host.
      }
    }
  }

  private setStatus(state: OpenCodeStatus['state'], error?: string, version?: string): void {
    const next: OpenCodeStatus = {
      state,
      error,
      version: version ?? this.status.version,
      updatedAt: Date.now(),
    };
    const changed = next.state !== this.status.state || next.error !== this.status.error || next.version !== this.status.version;
    this.status = next;
    if (changed) this.emit({ type: 'opencode.status', data: { ...next } });
  }

  private resetClient(): void {
    this.client = null;
  }

  private async ensureClient(): Promise<OpenCodeClient> {
    if (this.client) return this.client;
    if (!this.connecting) {
      this.connecting = (async () => {
        if (this.status.state !== 'connecting') this.setStatus('connecting');
        // Resolve the CLI ourselves: on Windows `opencode` is an npm .cmd shim and
        // Service.ensure()'s default spawn("opencode") fails with ENOENT unless the
        // desktop app already registered a running service.
        const cli = resolveOpenCodeServiceCommand();
        let endpoint: Endpoint;
        if (cli) {
          endpoint = await Service.ensure({
            command: cli.command,
            onStart: (reason) =>
              this.log(
                `Menjalankan layanan OpenCode (${reason === 'missing' ? 'belum berjalan' : 'versi berbeda'}) lewat ${cli.source}`,
              ),
          });
        } else {
          const existing = await Service.discover();
          if (!existing) {
            throw new Error(
              'Perintah `opencode` tidak ditemukan di PATH. Install OpenCode CLI atau set INSPECTOR_OPENCODE_BIN ke lokasi opencode.exe.',
            );
          }
          endpoint = existing;
        }
        const client = OpenCode.make({
          baseUrl: endpoint.url,
          headers: Service.headers(endpoint),
        });
        const info = await client.server.info();
        this.client = client;
        this.lastEndpoint = endpoint.url;
        this.lastVersion = info.version;
        return client;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  private lastEndpoint: string | undefined;
  private lastVersion: string | undefined;

  /** Subscribe loop: live-only events, so reconnects are surfaced to clients for resync. */
  private async subscribeLoop(): Promise<void> {
    let backoff = 500;
    while (!this.stopped) {
      try {
        const client = await this.ensureClient();
        const stream = client.event.subscribe({
          types: [...FORWARDED_OPENCODE_EVENTS] as never,
        });
        for await (const raw of stream) {
          if (this.stopped) break;
          const event = raw as unknown as { type?: string; id?: string; created?: number; data?: unknown };
          const type = typeof event.type === 'string' ? event.type : '';
          if (!type) continue;
          backoff = 500;
          this.setStatus('connected', undefined, this.lastVersion);
          if (type === 'server.connected') {
            this.emit({ type: 'opencode.event', data: { type: 'server.connected', data: {} } });
            continue;
          }
          if (type === 'session.model.selected' || type === 'permission.asked' || type === 'permission.replied') {
            // Keep the client-side cache informed through the normal event stream.
          }
          this.emit({
            type: 'opencode.event',
            data: {
              type,
              data: isRecord(event.data) ? event.data : {},
              id: typeof event.id === 'string' ? event.id : undefined,
              created: typeof event.created === 'number' ? event.created : undefined,
            },
          });
        }
        if (this.stopped) break;
        this.resetClient();
        this.setStatus('disconnected', 'Stream event OpenCode berakhir, menyambung ulang…');
      } catch (err) {
        if (this.stopped) break;
        this.resetClient();
        this.setStatus('disconnected', `OpenCode belum dapat dihubungi: ${describeError(err)}`);
      }
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 8000);
    }
  }

  private async run<T>(fn: (client: OpenCodeClient) => Promise<T>, timeoutMs = 30_000): Promise<T> {
    const client = await this.ensureClient().catch((err: unknown) => {
      this.resetClient();
      this.setStatus('disconnected', `Gagal menyiapkan layanan OpenCode: ${describeError(err)}`);
      throw new BridgeError('opencode_unavailable', `Layanan OpenCode tidak tersedia: ${describeError(err)}`);
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        fn(client),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new BridgeError('timeout', 'Permintaan ke OpenCode terlalu lama.')), timeoutMs);
        }),
      ]);
      return result;
    } catch (err) {
      const bridgeErr = toBridgeError(err);
      if (isTransportError(err)) {
        this.resetClient();
        this.setStatus('disconnected', `Koneksi ke OpenCode terputus: ${bridgeErr.message}`);
      }
      throw bridgeErr;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Run with one retry after re-discovering the service (handles OpenCode restarts). */
  private async call<T>(fn: (client: OpenCodeClient) => Promise<T>, timeoutMs = 30_000): Promise<T> {
    try {
      return await this.run(fn, timeoutMs);
    } catch (err) {
      if (err instanceof BridgeError && err.code === 'opencode_unavailable') {
        this.resetClient();
        return await this.run(fn, timeoutMs);
      }
      throw err;
    }
  }

  handle = async <M extends RpcMethod>(method: M, rawParams: unknown): Promise<RpcResult<M>> => {
    const schema = paramSchemas[method];
    const parsed = schema.safeParse(rawParams ?? undefined);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new BridgeError('bad_request', `Parameter tidak valid untuk ${method}: ${issue?.message ?? 'unknown'}`);
    }
    const params = (parsed.data ?? {}) as RpcParams<M>;
    return (await this.dispatch(method, params as never)) as RpcResult<M>;
  };

  private async dispatch(method: RpcMethod, params: never): Promise<unknown> {
    switch (method) {
      case 'status.get':
        return this.getStatus();
      case 'project.detect':
        return this.detectProjectRpc(params as RpcParams<'project.detect'>);
      case 'project.locate':
        return locateProject(params as RpcParams<'project.locate'>);
      case 'models.list':
        return this.listModels(params as RpcParams<'models.list'>);
      case 'agent.list':
        return this.listAgents(params as RpcParams<'agent.list'>);
      case 'agent.switch':
        return this.switchAgent(params as RpcParams<'agent.switch'>);
      case 'session.create':
        return this.createSession(params as RpcParams<'session.create'>);
      case 'session.get':
        return this.getSession(params as RpcParams<'session.get'>);
      case 'session.context':
        return this.sessionContextUsage(params as RpcParams<'session.context'>);
      case 'session.messages':
        return this.listMessages(params as RpcParams<'session.messages'>);
      case 'session.prompt':
        return this.prompt(params as RpcParams<'session.prompt'>);
      case 'session.interrupt':
        return this.interrupt(params as RpcParams<'session.interrupt'>);
      case 'session.switchModel':
        return this.switchModel(params as RpcParams<'session.switchModel'>);
      case 'session.rename':
        return this.renameSession(params as RpcParams<'session.rename'>);
      case 'session.fork':
        return this.forkSession(params as RpcParams<'session.fork'>);
      case 'session.diff':
        return this.sessionDiff(params as RpcParams<'session.diff'>);
      case 'permission.list':
        return this.listPermissions(params as RpcParams<'permission.list'>);
      case 'permission.reply':
        return this.replyPermission(params as RpcParams<'permission.reply'>);
      case 'form.list':
        return this.listForms(params as RpcParams<'form.list'>);
      case 'form.reply':
        return this.replyForm(params as RpcParams<'form.reply'>);
      case 'form.cancel':
        return this.cancelForm(params as RpcParams<'form.cancel'>);
      default: {
        const exhaustive: never = method;
        throw new BridgeError('not_supported', `Method tidak dikenal: ${String(exhaustive)}`);
      }
    }
  }

  /* ------------------------------ handlers ------------------------------ */

  private async detectProjectRpc(params: RpcParams<'project.detect'>): Promise<ProjectContext> {
    return detectProject(params.directory);
  }

  private async listModels(params: RpcParams<'models.list'>): Promise<ModelsResult> {
    return this.call(async (client) => {
      const directory = params.directory;
      const cacheKey = directory.toLowerCase();
      const cached = this.modelCache.get(cacheKey);
      if (!params.refresh && cached && Date.now() - cached.at < 30_000) {
        return cached.result;
      }
      const location = { directory };
      const defaultRes = await client.model.default({ location }).catch(() => null);
      let providerRes = await client.provider.list({ location });
      let modelRes = await client.model.list({ location });
      // A brand-new location can briefly answer with an empty catalogue while it warms up.
      for (let attempt = 0; attempt < 4 && (modelRes.data ?? []).length === 0; attempt++) {
        await sleep(350);
        [providerRes, modelRes] = await Promise.all([
          client.provider.list({ location }),
          client.model.list({ location }),
        ]);
      }

      const providers: ProviderInfo[] = (providerRes.data ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        activation: typeof p.activation === 'string' ? p.activation : undefined,
      }));
      const models: ModelInfo[] = (modelRes.data ?? []).map((m) => normalizeModel(m as RawModel));
      const defaultModel = defaultRes?.data ? normalizeModel(defaultRes.data as RawModel) : null;

      const result: ModelsResult = { providers, models, defaultModel, fetchedAt: Date.now() };
      this.modelCache.set(cacheKey, { result, at: result.fetchedAt });
      return result;
    }, 60_000);
  }

  private async listAgents(params: RpcParams<'agent.list'>): Promise<AgentsResult> {
    return this.call(async (client) => {
      const res = await client.agent.list({ location: { directory: params.directory } });
      const rawList = Array.isArray(res?.data) ? res.data : [];
      const agents: AgentInfo[] = [];
      for (const raw of rawList as RawAgent[]) {
        if (!raw || raw.hidden) continue;
        const agent = normalizeAgent(raw);
        if (agent) agents.push(agent);
      }
      return { agents };
    }, 30_000);
  }

  private async switchAgent(params: RpcParams<'agent.switch'>): Promise<{ ok: boolean; agent: string }> {
    return this.call(async (client) => {
      await client.session.switchAgent({ sessionID: params.sessionId, agent: params.agent });
      const session = (await client.session.get({ sessionID: params.sessionId })) as RawSession;
      return { ok: true, agent: typeof session.agent === 'string' && session.agent ? session.agent : params.agent };
    });
  }

  private async createSession(params: RpcParams<'session.create'>): Promise<CreatedSession> {
    return this.call(async (client) => {
      const created = await client.session.create({
        title: params.title ?? null,
        model: params.model ?? null,
        agent: params.agent ?? null,
        location: { directory: params.directory },
      });
      return sessionToCreated(created as RawSession);
    });
  }

  private async getSession(params: RpcParams<'session.get'>): Promise<SessionLookup> {
    try {
      const session = await this.call(async (client) => client.session.get({ sessionID: params.sessionId }));
      const raw = session as RawSession;
      return {
        exists: true,
        sessionId: raw.id,
        title: raw.title,
        model: raw.model,
        ...(typeof raw.agent === 'string' && raw.agent ? { agent: raw.agent } : {}),
      };
    } catch (err) {
      if (err instanceof BridgeError && err.code === 'session_not_found') {
        return { exists: false, sessionId: params.sessionId };
      }
      throw err;
    }
  }

  private async sessionContextUsage(params: RpcParams<'session.context'>): Promise<SessionContextUsage> {
    return this.call(async (client) => {
      const usage = await client.experimental.session.contextUsage({ sessionID: params.sessionId });
      const raw = usage as unknown as {
        estimatedTotal?: number;
        window?: { limit?: number; measured?: number };
        compacted?: boolean;
      };
      const rawUsed = raw.estimatedTotal;
      const used = typeof rawUsed === 'number' && Number.isFinite(rawUsed) ? Math.max(0, Math.round(rawUsed)) : 0;
      const rawLimit = raw.window?.limit;
      const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0 ? Math.round(rawLimit) : null;
      const rawMeasured = raw.window?.measured;
      return {
        used,
        limit,
        ...(typeof rawMeasured === 'number' && Number.isFinite(rawMeasured) && rawMeasured > 0
          ? { measured: Math.round(rawMeasured) }
          : {}),
        compacted: raw.compacted === true,
      };
    });
  }

  private async listMessages(params: RpcParams<'session.messages'>): Promise<MessagesResult> {
    return this.call(async (client) => {
      const res = await client.message.list({
        sessionID: params.sessionId,
        limit: params.limit ?? 100,
        order: params.order ?? 'asc',
      });
      return {
        messages: (res.data ?? []) as unknown as OpenCodeMessage[],
        nextCursor: res.cursor?.next ?? null,
      };
    });
  }

  private async prompt(params: RpcParams<'session.prompt'>): Promise<{ messageId: string }> {
    return this.call(async (client) => {
      const files = params.files as PromptFileAttachment[] | undefined;
      const inbox = await client.session.prompt({
        sessionID: params.sessionId,
        id: params.id ?? null,
        text: params.text,
        files: files as never,
        metadata: params.metadata ? (toJsonValue(params.metadata) as never) : undefined,
        delivery: params.delivery ?? undefined,
        resume: params.resume ?? undefined,
      });
      return { messageId: inbox.id };
    }, 20_000);
  }

  private async interrupt(params: RpcParams<'session.interrupt'>): Promise<{ ok: boolean }> {
    return this.call(async (client) => {
      const res = await client.session.interrupt({ sessionID: params.sessionId });
      return { ok: res.interrupted !== false };
    });
  }

  private async switchModel(params: RpcParams<'session.switchModel'>): Promise<{ model: ModelRef }> {
    return this.call(async (client) => {
      const model: ModelRef = {
        providerID: params.model.providerID,
        id: params.model.id,
        ...(params.model.variant ? { variant: params.model.variant } : {}),
      };
      await client.session.switchModel({ sessionID: params.sessionId, model });
      // Verify against OpenCode so the UI never claims a model that was not applied.
      const session = (await client.session.get({ sessionID: params.sessionId })) as RawSession;
      return { model: session.model ?? model };
    });
  }

  private async renameSession(params: RpcParams<'session.rename'>): Promise<{ ok: boolean }> {
    return this.call(async (client) => {
      await client.session.update({ sessionID: params.sessionId, title: params.title });
      return { ok: true };
    });
  }

  private async forkSession(params: RpcParams<'session.fork'>): Promise<CreatedSession> {
    return this.call(async (client) => {
      const forked = await client.session.fork({ sessionID: params.sessionId });
      return sessionToCreated(forked as RawSession);
    });
  }

  private async sessionDiff(params: RpcParams<'session.diff'>): Promise<{ files: FileDiffInfo[] }> {
    return this.call(async (client) => {
      const diffs = await client.session.diff({ sessionID: params.sessionId });
      const files = (diffs ?? []).map((d) => ({
        file: d.file,
        patch: d.patch,
        additions: d.additions,
        deletions: d.deletions,
        status: d.status,
        more: d.more,
      }));
      return { files };
    });
  }

  private async listPermissions(params: RpcParams<'permission.list'>): Promise<{ requests: PermissionRequest[] }> {
    return this.call(async (client) => {
      const list = await client.permission.list({ sessionID: params.sessionId });
      return {
        requests: (list ?? []).map((p) => ({
          id: p.id,
          sessionID: p.sessionID,
          action: p.action,
          resources: p.resources ?? [],
          message: p.message,
        })),
      };
    });
  }

  private async listForms(params: RpcParams<'form.list'>): Promise<{ forms: QuestionForm[] }> {
    return this.call(async (client) => {
      const list = await client.session.form.list({ sessionID: params.sessionId });
      const raw = Array.isArray(list) ? list : [];
      const forms = raw
        .map((entry) => normalizeQuestionForm(entry))
        .filter((entry): entry is QuestionForm => entry !== null);
      return { forms };
    });
  }

  private async replyForm(params: RpcParams<'form.reply'>): Promise<{ ok: boolean }> {
    return this.call(async (client) => {
      await client.session.form.reply({
        sessionID: params.sessionId,
        formID: params.formId,
        answer: params.answer as FormAnswer,
      });
      return { ok: true };
    });
  }

  private async cancelForm(params: RpcParams<'form.cancel'>): Promise<{ ok: boolean }> {
    return this.call(async (client) => {
      await client.session.form.cancel({
        sessionID: params.sessionId,
        formID: params.formId,
        ...(params.message ? { message: params.message } : {}),
      });
      return { ok: true };
    });
  }

  private async replyPermission(params: RpcParams<'permission.reply'>): Promise<{ ok: boolean }> {
    return this.call(async (client) => {
      await client.permission.reply({
        sessionID: params.sessionId,
        requestID: params.requestId,
        decision: params.decision as PermissionDecision,
        message: params.message,
      });
      return { ok: true };
    });
  }
}

export { BRIDGE_VERSION };
export function createErrorShape(err: unknown): BridgeErrorShape {
  return toBridgeError(err).toShape();
}
export type { BridgeErrorCode };
