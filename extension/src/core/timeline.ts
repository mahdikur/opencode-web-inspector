import type { ModelRef, OpenCodeMessage } from '@inspector/protocol';
import { newId } from './ids';
import type {
  AssistantBlock,
  AssistantItem,
  OpenCodeEventEnvelope,
  SidebarSession,
  SystemItem,
  SystemTone,
  TimelineItem,
  UserItem,
  UserItemMeta,
} from './types';

type ToolBlock = Extract<AssistantBlock, { kind: 'tool' }>;
type TextBlock = Extract<AssistantBlock, { kind: 'text' }>;
type ReasoningBlock = Extract<AssistantBlock, { kind: 'reasoning' }>;

/* ----------------------------- primitives ---------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function parseError(value: unknown, fallback = 'Terjadi kesalahan.'): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') return value.slice(0, 800) || fallback;
  if (isRecord(value)) {
    for (const key of ['message', 'text', 'error', 'detail']) {
      const inner = value[key];
      if (typeof inner === 'string' && inner.trim()) return inner.trim().slice(0, 800);
    }
    const data = value.data;
    if (isRecord(data)) {
      const inner = parseError(data, '');
      if (inner) return inner;
    }
    if (typeof value._tag === 'string') return value._tag;
    try {
      return JSON.stringify(value).slice(0, 600);
    } catch {
      return fallback;
    }
  }
  return String(value).slice(0, 600) || fallback;
}

export function parseModelRef(value: unknown): ModelRef | undefined {
  if (!isRecord(value)) return undefined;
  const providerID = strOf(value.providerID);
  const id = strOf(value.id);
  if (!providerID || !id) return undefined;
  const variant = strOf(value.variant);
  return variant ? { providerID, id, variant } : { providerID, id };
}

/**
 * Recognizes provider connectivity failures coming from OpenCode (the model
 * endpoint itself could not be reached) and returns an actionable hint.
 */
export function providerErrorHint(errorText: string | undefined | null, model?: ModelRef | null): string | null {
  if (!errorText) return null;
  if (!/ECONNREFUSED|Unable to connect|connection refused|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|socket hang up|ECONNRESET/i.test(errorText)) {
    return null;
  }
  const target = model
    ? `Provider "${model.providerID}" (model "${model.id}"${model.variant ? ` · ${model.variant}` : ''})`
    : 'Endpoint provider model';
  return `${target} tidak dapat dihubungi. Pastikan layanan provider/gateway lokalnya berjalan, atau pilih model dari provider lain.`;
}

export function formatModelRefShort(ref: ModelRef | null | undefined): string {
  if (!ref) return 'Default OpenCode';
  return `${ref.providerID}/${ref.id}${ref.variant ? ` · ${ref.variant}` : ''}`;
}

function extractToolOutput(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const part of content) {
    if (!isRecord(part)) continue;
    if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
    else if (part.type === 'file') {
      const name = strOf(part.name) ?? strOf(part.filename) ?? strOf(part.path) ?? 'file';
      parts.push(`[file: ${name}]`);
    }
  }
  const joined = parts.join('\n').trim();
  if (!joined) return undefined;
  return joined.length > 4000 ? `${joined.slice(0, 4000)}\n… (dipotong)` : joined;
}

function parseInspectorMeta(metadata: unknown): UserItemMeta | undefined {
  if (!isRecord(metadata)) return undefined;
  const insp = metadata.inspector;
  if (!isRecord(insp)) return undefined;
  const meta: UserItemMeta = {};
  if (typeof insp.elementSelector === 'string') meta.elementSelector = insp.elementSelector;
  if (Array.isArray(insp.elementSelectors)) {
    const selectors = insp.elementSelectors.filter((item): item is string => typeof item === 'string');
    if (selectors.length > 1) meta.elementSelectors = selectors;
  }
  if (typeof insp.attachmentCount === 'number' && insp.attachmentCount > 0) {
    meta.attachmentCount = Math.floor(insp.attachmentCount);
  }
  if (insp.screenshotAttached === true) meta.screenshotAttached = true;
  if (insp.extraContext === true) meta.extraContext = true;
  if (insp.handoff === true) meta.handoff = true;
  return Object.keys(meta).length ? meta : undefined;
}

/* ------------------------ OpenCode → timeline ------------------------ */

function convertAssistantMessage(m: OpenCodeMessage): AssistantItem {
  const time = isRecord(m.time) ? m.time : {};
  const createdAt = numOf(time.created) ?? Date.now();
  const completedAt = numOf(time.completed);
  const content = Array.isArray(m.content) ? m.content : [];
  const blocks: AssistantBlock[] = [];
  const snapshot = isRecord(m.snapshot) ? m.snapshot : undefined;

  content.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const type = raw.type;
    if (type === 'text') {
      blocks.push({
        kind: 'text',
        key: `srv:${index}`,
        text: strOf(raw.text) ?? '',
        done: completedAt !== undefined,
      });
      return;
    }
    if (type === 'reasoning') {
      blocks.push({
        kind: 'reasoning',
        key: `srv:${index}`,
        text: strOf(raw.text) ?? '',
        done: completedAt !== undefined,
      });
      return;
    }
    if (type === 'tool') {
      const state = isRecord(raw.state) ? raw.state : {};
      const statusRaw = strOf(state.status) ?? 'completed';
      const status: ToolBlock['status'] =
        statusRaw === 'error'
          ? 'error'
          : statusRaw === 'completed'
            ? 'completed'
            : statusRaw === 'running'
              ? 'running'
              : 'streaming';
      const inputText = typeof state.input === 'string' ? state.input : undefined;
      const input = isRecord(state.input) ? state.input : undefined;
      const toolId = strOf(raw.id) ?? `idx-${index}`;
      blocks.push({
        kind: 'tool',
        key: `tool:${toolId}`,
        toolId,
        name: strOf(raw.name) ?? 'tool',
        status,
        ...(input ? { input } : {}),
        ...(inputText !== undefined ? { inputText } : {}),
        ...(state.content !== undefined ? { output: extractToolOutput(state.content) } : {}),
        ...(state.error !== undefined && state.error !== null ? { error: parseError(state.error) } : {}),
      });
    }
  });

  const errorText = m.error !== undefined && m.error !== null ? parseError(m.error) : undefined;
  const status: AssistantItem['status'] = errorText
    ? 'failed'
    : completedAt !== undefined
      ? 'completed'
      : 'streaming';
  const files =
    snapshot && Array.isArray(snapshot.files)
      ? snapshot.files.filter((f): f is string => typeof f === 'string')
      : undefined;
  const model = parseModelRef(m.model);

  return {
    kind: 'assistant',
    id: `oc:${m.id}`,
    opencodeMessageId: m.id,
    createdAt,
    ...(completedAt !== undefined ? { completedAt } : {}),
    status,
    ...(model ? { model } : {}),
    blocks,
    ...(errorText ? { error: errorText } : {}),
    ...(files && files.length ? { files } : {}),
    ...(numOf(m.cost) !== undefined ? { cost: numOf(m.cost) } : {}),
  };
}

/** Convert messages returned by OpenCode (`message.list`, chronological) into sidebar timeline items. */
export function convertMessages(messages: OpenCodeMessage[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.type !== 'string') continue;
    const time = isRecord(m.time) ? m.time : {};
    const createdAt = numOf(time.created) ?? Date.now();

    if (m.type === 'user') {
      const item: UserItem = {
        kind: 'user',
        id: `oc:${m.id}`,
        opencodeMessageId: m.id,
        text: strOf(m.text) ?? '',
        createdAt,
        state: 'delivered',
      };
      const meta = parseInspectorMeta(m.metadata);
      if (meta) item.meta = meta;
      items.push(item);
      continue;
    }
    if (m.type === 'assistant') {
      items.push(convertAssistantMessage(m));
      continue;
    }
    if (m.type === 'model-switched') {
      items.push({
        kind: 'system',
        id: `oc:${m.id}`,
        local: false,
        tone: 'info',
        text: `Model diganti ke ${formatModelRefShort(parseModelRef(m.model))}`,
        createdAt,
      });
      continue;
    }
    if (m.type === 'system' || m.type === 'synthetic') {
      const text = strOf(m.text)?.trim();
      if (text) {
        items.push({ kind: 'system', id: `oc:${m.id}`, local: false, tone: 'info', text, createdAt });
      }
    }
  }
  return items;
}

/* ------------------------------ merging ------------------------------ */

const KIND_ORDER: Record<TimelineItem['kind'], number> = { system: 0, user: 1, assistant: 2 };

function sortTimeline(items: TimelineItem[]): TimelineItem[] {
  return items.sort((a, b) => a.createdAt - b.createdAt || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/**
 * Merge a server snapshot with local items. Server data wins for delivered
 * messages; local-only items (pending/failed user prompts, local notes, and
 * still-streaming assistant messages not yet visible to the server) survive.
 */
export function mergeTimeline(serverItems: TimelineItem[], localItems: TimelineItem[], now = Date.now()): TimelineItem[] {
  const serverUserIds = new Set<string>();
  const serverAssistantIds = new Set<string>();
  for (const item of serverItems) {
    if (item.kind === 'user' && item.opencodeMessageId) serverUserIds.add(item.opencodeMessageId);
    if (item.kind === 'assistant') serverAssistantIds.add(item.opencodeMessageId);
  }

  const keptLocal = localItems.filter((item) => {
    if (item.kind === 'system') return item.local === true;
    if (item.kind === 'user') {
      if (item.state === 'sending' || item.state === 'failed') return true;
      return !item.opencodeMessageId || !serverUserIds.has(item.opencodeMessageId);
    }
    if (item.kind === 'assistant') {
      if (serverAssistantIds.has(item.opencodeMessageId)) return false;
      // Preserve an in-flight response that the snapshot did not include yet.
      return item.status === 'streaming' && now - item.createdAt < 5 * 60_000;
    }
    return false;
  });

  return sortTimeline([...serverItems, ...keptLocal]);
}

/** Heuristic: is a session still working, based on the latest timeline items? */
export function isTimelineRunning(items: TimelineItem[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === 'system' && item.local) continue;
    if (item.kind === 'assistant') return item.status === 'streaming';
    if (item.kind === 'user') return item.state === 'sending' || item.state === 'delivered';
    return false;
  }
  return false;
}

/* --------------------------- event application ----------------------- */

export interface ApplyEventOptions {
  /** OpenCode session id of the active sidebar session. */
  sessionId: string | null;
  now?: number;
}

function updateAssistant(
  timeline: TimelineItem[],
  messageId: string,
  createdAt: number,
  updater: (item: AssistantItem) => AssistantItem,
): TimelineItem[] {
  const idx = timeline.findIndex((i) => i.kind === 'assistant' && i.opencodeMessageId === messageId);
  if (idx === -1) {
    const base: AssistantItem = {
      kind: 'assistant',
      id: `live:${messageId}`,
      opencodeMessageId: messageId,
      createdAt,
      status: 'streaming',
      blocks: [],
    };
    return [...timeline, updater(base)];
  }
  const current = timeline[idx] as AssistantItem;
  const next = updater(current);
  if (next === current) return timeline;
  const copy = timeline.slice();
  copy[idx] = next;
  return copy;
}

/**
 * Find the live block for (kind, ordinal). If none is mapped yet, adopt the
 * last unfinished snapshot block of the same kind (continuation after resync)
 * or create a new block.
 */
function adoptOrCreate(
  blocks: AssistantBlock[],
  kind: 'text' | 'reasoning',
  ordinal: number,
): { blocks: AssistantBlock[]; index: number } {
  const existing = blocks.findIndex((b) => b.kind === kind && b.ordinal === ordinal);
  if (existing >= 0) return { blocks, index: existing };

  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    if (b.kind !== kind) continue;
    if (!b.done && b.ordinal === undefined) {
      const next = blocks.slice();
      next[i] = { ...b, ordinal };
      return { blocks: next, index: i };
    }
    break;
  }

  const key = `live:${kind}:${ordinal}`;
  const created: AssistantBlock =
    kind === 'text'
      ? ({ kind: 'text', key, text: '', done: false, ordinal } satisfies TextBlock)
      : ({ kind: 'reasoning', key, text: '', done: false, ordinal } satisfies ReasoningBlock);
  const next = [...blocks, created];
  return { blocks: next, index: next.length - 1 };
}

function upsertTool(blocks: AssistantBlock[], toolId: string, name: string | undefined, updater: (block: ToolBlock) => ToolBlock): AssistantBlock[] {
  const idx = blocks.findIndex((b) => b.kind === 'tool' && b.toolId === toolId);
  if (idx >= 0) {
    const current = blocks[idx] as ToolBlock;
    const next = updater(current);
    if (next === current) return blocks;
    const copy = blocks.slice();
    copy[idx] = next;
    return copy;
  }
  const base: ToolBlock = {
    kind: 'tool',
    key: `tool:${toolId}`,
    toolId,
    name: name && name.trim() ? name : 'tool',
    status: 'running',
  };
  return [...blocks, updater(base)];
}

function closeOpenBlocks(blocks: AssistantBlock[], final: 'done' | 'error-completed' | 'error-aborted'): AssistantBlock[] {
  let changed = false;
  const next = blocks.map((block) => {
    if ((block.kind === 'text' || block.kind === 'reasoning') && !block.done) {
      changed = true;
      return { ...block, done: true };
    }
    if (block.kind === 'tool' && (block.status === 'running' || block.status === 'streaming')) {
      changed = true;
      if (final === 'done') return { ...block, status: 'completed' as const };
      if (final === 'error-aborted') return { ...block, status: 'error' as const, error: 'Dihentikan sebelum selesai.' };
      return { ...block, status: 'error' as const, error: block.error ?? 'Tidak selesai.' };
    }
    return block;
  });
  return changed ? next : blocks;
}

function finishStreaming(
  timeline: TimelineItem[],
  outcome: 'succeeded' | 'failed' | 'interrupted',
  createdAt: number,
  errorText?: string,
): TimelineItem[] {
  let touched = false;
  const next = timeline.map((item) => {
    if (item.kind !== 'assistant' || item.status !== 'streaming') return item;
    touched = true;
    if (outcome === 'succeeded') {
      const updated: AssistantItem = {
        ...item,
        status: 'completed',
        completedAt: item.completedAt ?? createdAt,
        blocks: closeOpenBlocks(item.blocks, 'done'),
      };
      delete updated.error;
      return updated;
    }
    if (outcome === 'interrupted') {
      return {
        ...item,
        status: 'interrupted',
        completedAt: item.completedAt ?? createdAt,
        blocks: closeOpenBlocks(item.blocks, 'error-aborted'),
        error: item.error ?? 'Dihentikan oleh developer.',
      } satisfies AssistantItem;
    }
    return {
      ...item,
      status: 'failed',
      completedAt: item.completedAt ?? createdAt,
      blocks: closeOpenBlocks(item.blocks, 'error-completed'),
      error: errorText ?? item.error ?? 'Eksekusi gagal.',
    } satisfies AssistantItem;
  });
  if (!touched) return timeline;
  return next;
}

function appendSystem(timeline: TimelineItem[], text: string, tone: SystemTone, createdAt: number, local: boolean): TimelineItem[] {
  const item: SystemItem = { kind: 'system', id: newId('sys'), local, text, tone, createdAt };
  return [...timeline, item];
}

function dataOf(event: OpenCodeEventEnvelope): Record<string, unknown> {
  return isRecord(event.data) ? event.data : {};
}

/**
 * Pure reducer for OpenCode live events on the active session timeline.
 * Events from other sessions (or without sessionID) are ignored.
 */
export function applyEvent(
  timeline: TimelineItem[],
  event: OpenCodeEventEnvelope,
  options: ApplyEventOptions,
): TimelineItem[] {
  const data = dataOf(event);
  const sessionId = strOf(data.sessionID);
  if (!options.sessionId || !sessionId || sessionId !== options.sessionId) return timeline;
  const createdAt = event.created ?? options.now ?? Date.now();

  switch (event.type) {
    case 'session.text.started': {
      const messageId = strOf(data.assistantMessageID);
      if (!messageId) return timeline;
      const ordinal = numOf(data.ordinal) ?? 0;
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const { blocks } = adoptOrCreate(item.blocks, 'text', ordinal);
        return blocks === item.blocks ? item : { ...item, blocks };
      });
    }

    case 'session.text.delta': {
      const messageId = strOf(data.assistantMessageID);
      const delta = strOf(data.delta);
      if (!messageId || !delta) return timeline;
      const ordinal = numOf(data.ordinal) ?? 0;
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const { blocks, index } = adoptOrCreate(item.blocks, 'text', ordinal);
        const current = blocks[index] as TextBlock;
        const next = blocks.slice();
        next[index] = { ...current, text: current.text + delta };
        return { ...item, blocks: next };
      });
    }

    case 'session.text.ended': {
      const messageId = strOf(data.assistantMessageID);
      if (!messageId) return timeline;
      const ordinal = numOf(data.ordinal) ?? 0;
      const finalText = strOf(data.text);
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const { blocks, index } = adoptOrCreate(item.blocks, 'text', ordinal);
        const current = blocks[index] as TextBlock;
        const next = blocks.slice();
        next[index] = { ...current, text: finalText ?? current.text, done: true };
        return { ...item, blocks: next };
      });
    }

    case 'session.reasoning.started': {
      const messageId = strOf(data.assistantMessageID);
      if (!messageId) return timeline;
      const ordinal = numOf(data.ordinal) ?? 0;
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const { blocks } = adoptOrCreate(item.blocks, 'reasoning', ordinal);
        return blocks === item.blocks ? item : { ...item, blocks };
      });
    }

    case 'session.reasoning.delta': {
      const messageId = strOf(data.assistantMessageID);
      const delta = strOf(data.delta);
      if (!messageId || !delta) return timeline;
      const ordinal = numOf(data.ordinal) ?? 0;
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const { blocks, index } = adoptOrCreate(item.blocks, 'reasoning', ordinal);
        const current = blocks[index] as ReasoningBlock;
        const next = blocks.slice();
        next[index] = { ...current, text: current.text + delta };
        return { ...item, blocks: next };
      });
    }

    case 'session.reasoning.ended': {
      const messageId = strOf(data.assistantMessageID);
      if (!messageId) return timeline;
      const ordinal = numOf(data.ordinal) ?? 0;
      const finalText = strOf(data.text);
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const { blocks, index } = adoptOrCreate(item.blocks, 'reasoning', ordinal);
        const current = blocks[index] as ReasoningBlock;
        const next = blocks.slice();
        next[index] = { ...current, text: finalText ?? current.text, done: true };
        return { ...item, blocks: next };
      });
    }

    case 'session.tool.input.started': {
      const messageId = strOf(data.assistantMessageID);
      const toolId = strOf(data.id);
      if (!messageId || !toolId) return timeline;
      const name = strOf(data.name);
      return updateAssistant(timeline, messageId, createdAt, (item) => ({
        ...item,
        blocks: upsertTool(item.blocks, toolId, name, (block) => ({
          ...block,
          name: name ?? block.name,
          status: 'streaming',
          inputText: block.inputText ?? '',
        })),
      }));
    }

    case 'session.tool.input.delta': {
      const messageId = strOf(data.assistantMessageID);
      const toolId = strOf(data.id);
      const delta = strOf(data.delta);
      if (!messageId || !toolId || !delta) return timeline;
      return updateAssistant(timeline, messageId, createdAt, (item) => ({
        ...item,
        blocks: upsertTool(item.blocks, toolId, undefined, (block) => ({
          ...block,
          inputText: (block.inputText ?? '') + delta,
        })),
      }));
    }

    case 'session.tool.input.ended': {
      const messageId = strOf(data.assistantMessageID);
      const toolId = strOf(data.id);
      if (!messageId || !toolId) return timeline;
      const text = strOf(data.text) ?? '';
      return updateAssistant(timeline, messageId, createdAt, (item) => ({
        ...item,
        blocks: upsertTool(item.blocks, toolId, undefined, (block) => ({ ...block, inputText: text })),
      }));
    }

    case 'session.tool.called': {
      const messageId = strOf(data.assistantMessageID);
      const toolId = strOf(data.id);
      if (!messageId || !toolId) return timeline;
      const name = strOf(data.name);
      const input = isRecord(data.input) ? data.input : undefined;
      return updateAssistant(timeline, messageId, createdAt, (item) => ({
        ...item,
        blocks: upsertTool(item.blocks, toolId, name, (block) => ({
          ...block,
          name: name ?? block.name,
          status: 'running',
          ...(input ? { input } : {}),
          inputText: undefined,
        })),
      }));
    }

    case 'session.tool.success': {
      const messageId = strOf(data.assistantMessageID);
      const toolId = strOf(data.id);
      if (!messageId || !toolId) return timeline;
      const name = strOf(data.name);
      const output = extractToolOutput(data.content);
      return updateAssistant(timeline, messageId, createdAt, (item) => ({
        ...item,
        blocks: upsertTool(item.blocks, toolId, name, (block) => {
          const { error: _error, ...rest } = block;
          return {
            ...rest,
            status: 'completed',
            ...(output !== undefined ? { output } : {}),
          };
        }),
      }));
    }

    case 'session.tool.failed': {
      const messageId = strOf(data.assistantMessageID);
      const toolId = strOf(data.id);
      if (!messageId || !toolId) return timeline;
      const name = strOf(data.name);
      const errorText = parseError(data.error);
      const output = extractToolOutput(data.content);
      return updateAssistant(timeline, messageId, createdAt, (item) => ({
        ...item,
        blocks: upsertTool(item.blocks, toolId, name, (block) => ({
          ...block,
          status: 'error',
          error: errorText,
          ...(output !== undefined ? { output } : {}),
        })),
      }));
    }

    case 'session.step.started': {
      const messageId = strOf(data.assistantMessageID);
      if (!messageId) return timeline;
      const model = parseModelRef(data.model);
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const next: AssistantItem = {
          ...item,
          status: item.status === 'completed' ? 'completed' : 'streaming',
          ...(model ? { model } : {}),
        };
        if (next.status === 'streaming') delete next.error;
        return next;
      });
    }

    case 'session.step.ended': {
      const messageId = strOf(data.assistantMessageID);
      if (!messageId) return timeline;
      const files = Array.isArray(data.files) ? data.files.filter((f): f is string => typeof f === 'string') : [];
      const cost = numOf(data.cost);
      return updateAssistant(timeline, messageId, createdAt, (item) => {
        const mergedFiles = files.length ? Array.from(new Set([...(item.files ?? []), ...files])) : item.files;
        const blocks = item.blocks.map((b) =>
          (b.kind === 'text' || b.kind === 'reasoning') && !b.done ? { ...b, done: true } : b,
        );
        return {
          ...item,
          blocks,
          ...(mergedFiles && mergedFiles.length ? { files: mergedFiles } : {}),
          ...(cost !== undefined ? { cost } : {}),
        };
      });
    }

    case 'session.step.failed': {
      const messageId = strOf(data.assistantMessageID);
      if (!messageId) return timeline;
      const errorText = parseError(data.error);
      return updateAssistant(timeline, messageId, createdAt, (item) => ({
        ...item,
        status: 'failed',
        error: errorText,
        blocks: item.blocks.map((b) =>
          b.kind === 'tool' && (b.status === 'running' || b.status === 'streaming')
            ? { ...b, status: 'error', error: b.error ?? errorText }
            : b,
        ),
      }));
    }

    case 'session.retry.scheduled': {
      const messageId = strOf(data.assistantMessageID);
      const attempt = numOf(data.attempt) ?? 1;
      const errorText = parseError(data.error, 'kesalahan tidak diketahui');
      let next = timeline;
      if (messageId) {
        next = updateAssistant(next, messageId, createdAt, (item) => {
          const updated: AssistantItem = { ...item, status: 'streaming' };
          delete updated.error;
          return updated;
        });
      }
      const assistantInUse = next.find((i): i is AssistantItem => i.kind === 'assistant' && i.opencodeMessageId === messageId);
      const hint = providerErrorHint(errorText, assistantInUse?.model);
      return appendSystem(
        next,
        `Mencoba lagi (percobaan ${attempt}): ${errorText}${hint ? `: ${hint}` : ''}`,
        'warning',
        createdAt,
        true,
      );
    }

    case 'session.execution.succeeded': {
      return finishStreaming(timeline, 'succeeded', createdAt);
    }

    case 'session.execution.failed': {
      const errorText = parseError(data.error, 'Eksekusi gagal.');
      const next = finishStreaming(timeline, 'failed', createdAt, errorText);
      if (next === timeline) {
        const hint = providerErrorHint(errorText);
        return appendSystem(next, `${errorText}${hint ? `: ${hint}` : ''}`, 'error', createdAt, false);
      }
      return next;
    }

    case 'session.execution.interrupted': {
      return finishStreaming(timeline, 'interrupted', createdAt);
    }

    default:
      return timeline;
  }
}

/* --------------------------- session helpers ------------------------- */

export function lastAssistantText(items: TimelineItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === 'assistant') {
      const text = item.blocks
        .filter((b): b is TextBlock => b.kind === 'text')
        .map((b) => b.text)
        .join(' ')
        .trim();
      if (text) return text;
    }
  }
  return '';
}

export function lastUserText(items: TimelineItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === 'user') return item.text;
  }
  return '';
}

export function previewFromTimeline(items: TimelineItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === 'user' && item.text.trim()) return item.text.trim().slice(0, 140);
    if (item.kind === 'assistant') {
      const text = item.blocks
        .filter((b): b is TextBlock => b.kind === 'text')
        .map((b) => b.text)
        .join(' ')
        .trim();
      if (text) return text.slice(0, 140);
    }
  }
  return '';
}

export function sessionLooksActive(session: Pick<SidebarSession, 'status'>): boolean {
  return session.status === 'running';
}
