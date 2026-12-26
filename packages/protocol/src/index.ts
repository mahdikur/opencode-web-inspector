import { z } from 'zod';

/* ------------------------------------------------------------------ *
 * Shared domain types (safe to send to the browser extension).
 * NOTE: never put provider settings / API keys / headers in here.
 * ------------------------------------------------------------------ */

export interface ModelRef {
  providerID: string;
  /** Model identifier as used by OpenCode's Model.Ref.id. */
  id: string;
  variant?: string;
}

export interface ModelLimit {
  context: number;
  input?: number;
  output: number;
}

export interface ModelCapabilities {
  tools: boolean;
  input: string[];
  output: string[];
  temperature?: boolean;
  freeform?: string[];
}

export interface ModelInfo {
  /** Provider model id (same as modelID in OpenCode V2). */
  id: string;
  modelID: string;
  providerID: string;
  name: string;
  type?: string;
  family?: string;
  capabilities: ModelCapabilities;
  limit: ModelLimit;
  variants: string[];
  defaultVariant?: string;
  status?: string;
  enabled: boolean;
  /** Derived from OpenCode metadata (compatibility.reasoningField or reasoning variants). */
  reasoning: boolean;
}

export interface ProviderInfo {
  id: string;
  name: string;
  activation?: string;
}

/** Sanitized OpenCode agent metadata (no system prompt, request config, or permissions). */
export interface AgentInfo {
  id: string;
  name: string;
  description?: string;
  mode: 'primary' | 'subagent' | 'all' | string;
  hidden?: boolean;
  color?: string;
}

export interface AgentsResult {
  agents: AgentInfo[];
}

export interface ModelsResult {
  providers: ProviderInfo[];
  models: ModelInfo[];
  defaultModel: ModelInfo | null;
  fetchedAt: number;
}

export interface ProjectContext {
  id: string;
  name: string;
  directory: string;
  framework: string;
  frameworkLabel: string;
  devUrl: string | null;
  devServer: 'online' | 'offline' | 'unknown';
  detectedAt: number;
  error?: string;
}

export interface ProjectLocateResult {
  project: ProjectContext | null;
  /** How the directory was found: url-path, hostname, port-process, port-scan, cache. */
  source: string | null;
  message?: string;
}

export interface FileDiffInfo {
  file: string;
  patch: string;
  additions: number;
  deletions: number;
  status: 'added' | 'deleted' | 'modified' | string;
  more?: boolean;
}

export interface PromptFileAttachment {
  uri: string;
  name?: string;
  description?: string;
}

export interface PromptAgentAttachment {
  name: string;
}

export interface CreatedSession {
  id: string;
  title?: string;
  model?: ModelRef;
  agent?: string;
  createdAt?: number;
}

export interface SessionLookup {
  exists: boolean;
  sessionId: string;
  title?: string;
  model?: ModelRef;
  agent?: string;
}

export interface SessionContextUsage {
  /** Estimated tokens currently occupying the session context window. */
  used: number;
  /** Model context window limit in tokens (null when unknown). */
  limit: number | null;
  /** Measured prompt tokens from the last step, when reported. */
  measured?: number;
  compacted: boolean;
}

/* ------------------------------ Forms ------------------------------- */

export interface QuestionOption {
  value: string;
  label: string;
  description?: string;
}

export type QuestionFieldType = 'string' | 'number' | 'integer' | 'boolean' | 'multiselect';

export interface QuestionField {
  key: string;
  type: QuestionFieldType;
  title?: string;
  description?: string;
  required?: boolean;
  options?: QuestionOption[];
  /** Free-form alternative answer is allowed alongside the options. */
  custom?: boolean;
  placeholder?: string;
  default?: string | number | boolean | string[];
  min?: number;
  max?: number;
  minItems?: number;
  maxItems?: number;
}

export type FormAnswerValue = string | number | boolean | string[];
export type FormAnswer = Record<string, FormAnswerValue>;

/**
 * A pending OpenCode V2 form. The built-in `question` tool is delivered as a
 * form with metadata.kind === "question"; other forms (e.g. provider setup) use
 * the same shape.
 */
export interface QuestionForm {
  id: string;
  sessionID: string;
  title: string;
  kind?: string;
  toolMessageId?: string;
  fields: QuestionField[];
}

export interface OpenCodeMessage {
  id: string;
  type: string;
  [key: string]: unknown;
}

export interface MessagesResult {
  messages: OpenCodeMessage[];
  nextCursor?: string | null;
}

export interface PromptParams {
  sessionId: string;
  text: string;
  files?: PromptFileAttachment[];
  metadata?: Record<string, unknown>;
  delivery?: 'steer' | 'queue';
  resume?: boolean;
  id?: string;
}

export type PermissionDecision = 'once' | 'always' | 'reject';

export interface PermissionRequest {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  message?: string;
}

/* ----------------------------- Status ----------------------------- */

export type LinkState = 'connected' | 'connecting' | 'disconnected';

export interface OpenCodeStatus {
  state: LinkState;
  version?: string;
  error?: string;
  updatedAt: number;
}

export interface BridgeStatus {
  bridgeVersion: string;
  opencode: OpenCodeStatus;
  bridgeTime: number;
}

/* ----------------------------- Events ----------------------------- */

export interface OpenCodeEventEnvelope {
  type: string;
  data: Record<string, unknown>;
  id?: string;
  created?: number;
}

export type BridgeEvent =
  | { type: 'opencode.status'; data: OpenCodeStatus }
  | { type: 'opencode.event'; data: OpenCodeEventEnvelope }
  | { type: 'bridge.ready'; data: { version: string } };

/** OpenCode V2 event types the bridge forwards to the sidebar. */
export const FORWARDED_OPENCODE_EVENTS = [
  'session.created',
  'session.renamed',
  'session.deleted',
  'session.model.selected',
  'session.agent.selected',
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.step.started',
  'session.step.first-token',
  'session.step.ended',
  'session.step.failed',
  'session.text.started',
  'session.text.delta',
  'session.text.ended',
  'session.reasoning.started',
  'session.reasoning.delta',
  'session.reasoning.ended',
  'session.tool.input.started',
  'session.tool.input.delta',
  'session.tool.input.ended',
  'session.tool.called',
  'session.tool.progress',
  'session.tool.success',
  'session.tool.failed',
  'session.retry.scheduled',
  'session.idle',
  'permission.asked',
  'permission.replied',
  'form.created',
  'form.replied',
  'form.cancelled',
  'session.inbox.delivered',
  'session.inbox.enqueued',
  'session.inbox.cancelled',
] as const;

/* ------------------------------ RPC ------------------------------- */

export interface RpcMap {
  'status.get': { params: undefined; result: BridgeStatus };
  'project.detect': { params: { directory: string }; result: ProjectContext };
  'project.locate': { params: { url?: string; port?: number }; result: ProjectLocateResult };
  'models.list': { params: { directory: string; refresh?: boolean }; result: ModelsResult };
  'agent.list': { params: { directory: string }; result: AgentsResult };
  'agent.switch': { params: { sessionId: string; agent: string }; result: { ok: boolean; agent: string } };
  'session.create': {
    params: { directory: string; title?: string; model?: ModelRef | null; agent?: string };
    result: CreatedSession;
  };
  'session.get': { params: { sessionId: string }; result: SessionLookup };
  'session.context': { params: { sessionId: string }; result: SessionContextUsage };
  'session.messages': {
    params: { sessionId: string; limit?: number; order?: 'asc' | 'desc' };
    result: MessagesResult;
  };
  'session.prompt': { params: PromptParams; result: { messageId: string } };
  'session.interrupt': { params: { sessionId: string }; result: { ok: boolean } };
  'session.switchModel': { params: { sessionId: string; model: ModelRef }; result: { model: ModelRef } };
  'session.rename': { params: { sessionId: string; title: string }; result: { ok: boolean } };
  'session.fork': { params: { sessionId: string }; result: CreatedSession };
  'session.diff': { params: { sessionId: string }; result: { files: FileDiffInfo[] } };
  'permission.list': { params: { sessionId: string }; result: { requests: PermissionRequest[] } };
  'permission.reply': {
    params: { sessionId: string; requestId: string; decision: PermissionDecision; message?: string };
    result: { ok: boolean };
  };
  'form.list': { params: { sessionId: string }; result: { forms: QuestionForm[] } };
  'form.reply': { params: { sessionId: string; formId: string; answer: FormAnswer }; result: { ok: boolean } };
  'form.cancel': { params: { sessionId: string; formId: string; message?: string }; result: { ok: boolean } };
}

export type RpcMethod = keyof RpcMap;
export type RpcParams<M extends RpcMethod> = RpcMap[M]['params'];
export type RpcResult<M extends RpcMethod> = RpcMap[M]['result'];

export const RPC_METHODS = [
  'status.get',
  'project.detect',
  'project.locate',
  'models.list',
  'agent.list',
  'agent.switch',
  'session.create',
  'session.get',
  'session.context',
  'session.messages',
  'session.prompt',
  'session.interrupt',
  'session.switchModel',
  'session.rename',
  'session.fork',
  'session.diff',
  'permission.list',
  'permission.reply',
  'form.list',
  'form.reply',
  'form.cancel',
] as const satisfies readonly RpcMethod[];

export type BridgeErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'opencode_unavailable'
  | 'opencode_auth_required'
  | 'session_not_found'
  | 'model_unavailable'
  | 'not_supported'
  | 'timeout'
  | 'bridge_disconnected'
  | 'internal';

export interface BridgeErrorShape {
  code: BridgeErrorCode;
  message: string;
}

/* --------------------------- Wire frames -------------------------- */

export const DEFAULT_BRIDGE_PORT = 47831;
export const DEFAULT_BRIDGE_HOST = '127.0.0.1';
export const PROTOCOL_VERSION = 1;

export const clientFrameSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('auth'),
    token: z.string().min(1),
    protocolVersion: z.number().int().optional(),
    client: z.object({ name: z.string(), version: z.string() }).optional(),
  }),
  z.object({
    kind: z.literal('req'),
    id: z.string().min(1),
    method: z.string().min(1),
    params: z.unknown().optional(),
  }),
  z.object({ kind: z.literal('pong') }),
]);

export type ClientFrame = z.infer<typeof clientFrameSchema>;

export type ServerFrame =
  | { kind: 'ready'; bridgeVersion: string; protocolVersion: number; serverTime: number }
  | { kind: 'auth_error'; reason: string }
  | { kind: 'res'; id: string; ok: true; result: unknown }
  | { kind: 'res'; id: string; ok: false; error: BridgeErrorShape }
  | { kind: 'event'; event: BridgeEvent }
  | { kind: 'ping'; t: number };

export function encodeServerFrame(frame: ServerFrame): string {
  return JSON.stringify(frame);
}

export function isRpcMethod(value: string): value is RpcMethod {
  return (RPC_METHODS as readonly string[]).includes(value);
}

export function modelRefEquals(a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean {
  if (!a || !b) return false;
  return a.providerID === b.providerID && a.id === b.id && (a.variant ?? '') === (b.variant ?? '');
}

/* --------------------------- Form validation ----------------------- */

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeFieldType(value: unknown): QuestionFieldType {
  return value === 'number' || value === 'integer' || value === 'boolean' || value === 'multiselect'
    ? value
    : 'string';
}

/**
 * Normalizes a raw OpenCode V2 form (from `session.form.list` or a
 * `form.created` event) into the wire shape used by the side panel.
 * Hidden and `external` fields are dropped; unsupported kinds fall back to text.
 */
export function normalizeQuestionForm(raw: unknown): QuestionForm | null {
  const obj = recordOf(raw);
  if (!obj) return null;
  const id = typeof obj.id === 'string' ? obj.id : '';
  const sessionID = typeof obj.sessionID === 'string' ? obj.sessionID : '';
  if (!id || !sessionID) return null;

  const metadata = recordOf(obj.metadata);
  const kind = metadata && typeof metadata.kind === 'string' ? metadata.kind : undefined;
  const tool = metadata ? recordOf(metadata.tool) : null;
  const toolMessageId = tool && typeof tool.messageID === 'string' ? tool.messageID : undefined;
  const isQuestion = kind === 'question';

  const rawFields = Array.isArray(obj.fields) ? obj.fields : [];
  const fields: QuestionField[] = [];
  for (const rawField of rawFields) {
    const field = recordOf(rawField);
    if (!field) continue;
    const key = typeof field.key === 'string' ? field.key : '';
    if (!key || field.hidden === true) continue;
    if (field.type === 'external') continue;

    const normalized: QuestionField = { key, type: normalizeFieldType(field.type) };
    if (typeof field.title === 'string' && field.title.trim()) normalized.title = field.title.trim();
    if (typeof field.description === 'string' && field.description.trim()) normalized.description = field.description.trim();
    if (field.required === true || (isQuestion && field.required !== false)) normalized.required = true;
    if (field.custom === true) normalized.custom = true;
    if (typeof field.placeholder === 'string' && field.placeholder) normalized.placeholder = field.placeholder;

    if (Array.isArray(field.options)) {
      const options: QuestionOption[] = [];
      for (const rawOption of field.options) {
        const option = recordOf(rawOption);
        if (!option) continue;
        const label = typeof option.label === 'string' ? option.label : '';
        const value = typeof option.value === 'string' ? option.value : label;
        if (!value) continue;
        options.push({
          value,
          label: label || value,
          ...(typeof option.description === 'string' && option.description ? { description: option.description } : {}),
        });
      }
      if (options.length) normalized.options = options;
    }

    if (
      typeof field.default === 'string' ||
      typeof field.default === 'number' ||
      typeof field.default === 'boolean'
    ) {
      normalized.default = field.default;
    } else if (Array.isArray(field.default)) {
      normalized.default = field.default.filter((entry): entry is string => typeof entry === 'string');
    }
    if (typeof field.minimum === 'number' && Number.isFinite(field.minimum)) normalized.min = field.minimum;
    if (typeof field.maximum === 'number' && Number.isFinite(field.maximum)) normalized.max = field.maximum;
    if (typeof field.minItems === 'number' && Number.isFinite(field.minItems)) normalized.minItems = field.minItems;
    if (typeof field.maxItems === 'number' && Number.isFinite(field.maxItems)) normalized.maxItems = field.maxItems;
    fields.push(normalized);
  }
  if (!fields.length) return null;

  return {
    id,
    sessionID,
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'OpenCode',
    ...(kind ? { kind } : {}),
    ...(toolMessageId ? { toolMessageId } : {}),
    fields,
  };
}
