import type { ModelRef } from '@inspector/protocol';
import { newId } from './ids';
import { STORAGE_KEYS, type KeyValueStore } from './settings';
import { DEFAULT_SESSION_TITLE, type ExecutionRecord, type SidebarSession } from './types';

export interface CreateSessionInput {
  title?: string;
  projectId: string;
  projectName: string;
  directory: string;
  model?: ModelRef | null;
  agent?: string;
  now?: number;
}

export function createSession(input: CreateSessionInput): SidebarSession {
  const now = input.now ?? Date.now();
  return {
    id: newId('ses'),
    title: input.title?.trim() || DEFAULT_SESSION_TITLE,
    projectId: input.projectId,
    projectName: input.projectName,
    directory: input.directory,
    opencodeSessionId: null,
    opencodeMissing: false,
    selectedElements: [],
    lastSentElementFingerprint: null,
    handoffSummary: null,
    agent: input.agent ?? 'build',
    model: input.model ?? null,
    modifiedFiles: [],
    diffFiles: [],
    executionHistory: [],
    lastMessagePreview: '',
    status: 'idle',
    needsResync: false,
    createdAt: now,
    updatedAt: now,
  };
}

function isSessionLike(value: unknown): value is SidebarSession {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<SidebarSession>;
  return typeof s.id === 'string' && typeof s.title === 'string' && typeof s.directory === 'string' && typeof s.projectId === 'string';
}

/** Fill in fields that older/partial records may not have. */
function hydrateSession(raw: SidebarSession): SidebarSession {
  const { selectedElement: legacySelectedElement, ...rest } = raw as SidebarSession & { selectedElement?: unknown };
  void legacySelectedElement;
  const storedElements = Array.isArray(raw.selectedElements)
    ? raw.selectedElements
    : legacySelectedElement && typeof legacySelectedElement === 'object'
      ? [legacySelectedElement]
      : [];
  const selectedElements = storedElements.filter(
    (item): item is SidebarSession['selectedElements'][number] =>
      Boolean(item) && typeof item === 'object' && typeof (item as { selector?: unknown }).selector === 'string',
  );
  return {
    ...createSession({
      projectId: raw.projectId,
      projectName: raw.projectName || 'Project',
      directory: raw.directory,
      model: raw.model ?? null,
      agent: typeof raw.agent === 'string' && raw.agent ? raw.agent : 'build',
      now: raw.createdAt || Date.now(),
    }),
    ...rest,
    opencodeSessionId: raw.opencodeSessionId ?? null,
    opencodeMissing: raw.opencodeMissing === true,
    selectedElements,
    lastSentElementFingerprint: raw.lastSentElementFingerprint ?? null,
    handoffSummary: raw.handoffSummary ?? null,
    agent: typeof raw.agent === 'string' && raw.agent ? raw.agent : 'build',
    model: raw.model ?? null,
    modifiedFiles: Array.isArray(raw.modifiedFiles) ? raw.modifiedFiles : [],
    diffFiles: Array.isArray(raw.diffFiles) ? raw.diffFiles : [],
    executionHistory: Array.isArray(raw.executionHistory) ? raw.executionHistory : [],
    lastMessagePreview: raw.lastMessagePreview ?? '',
    ...(raw.contextUsage &&
    typeof raw.contextUsage === 'object' &&
    typeof raw.contextUsage.used === 'number' &&
    typeof raw.contextUsage.fetchedAt === 'number'
      ? { contextUsage: raw.contextUsage }
      : {}),
    status: raw.status === 'running' || raw.status === 'error' || raw.status === 'interrupted' ? raw.status : 'idle',
    needsResync: raw.needsResync === true,
  };
}

export async function loadSessions(store: KeyValueStore): Promise<SidebarSession[]> {
  const raw = await store.get<unknown>(STORAGE_KEYS.sessions);
  if (!Array.isArray(raw)) return [];
  return raw.filter(isSessionLike).map(hydrateSession);
}

export async function saveSessions(store: KeyValueStore, sessions: SidebarSession[]): Promise<void> {
  await store.set(STORAGE_KEYS.sessions, sessions);
}

export function sortSessions(sessions: SidebarSession[]): SidebarSession[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Case-insensitive search across title, project and the last-message preview. */
export function searchSessions(sessions: SidebarSession[], query: string): SidebarSession[] {
  const q = query.trim().toLowerCase();
  const sorted = sortSessions(sessions);
  if (!q) return sorted;
  const terms = q.split(/\s+/).filter(Boolean);
  return sorted.filter((session) => {
    const haystack = `${session.title} ${session.projectName} ${session.lastMessagePreview} ${session.opencodeSessionId ?? ''}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export function renameSession(session: SidebarSession, title: string, now = Date.now()): SidebarSession {
  const clean = title.trim().slice(0, 120);
  if (!clean || clean === session.title) return session;
  return { ...session, title: clean, updatedAt: now };
}

export function touchSession(session: SidebarSession, patch: Partial<SidebarSession>, now = Date.now()): SidebarSession {
  return { ...session, ...patch, updatedAt: now };
}

export function appendExecution(session: SidebarSession, record: ExecutionRecord, limit = 50): SidebarSession {
  const history = [...session.executionHistory, record].slice(-limit);
  return { ...session, executionHistory: history };
}

/**
 * Local-only duplicate. The caller forks the OpenCode session separately (when
 * one exists) and passes the new OpenCode session id in `opencodeSessionId`.
 */
export function duplicateSession(
  source: SidebarSession,
  options: { opencodeSessionId: string | null; now?: number },
): SidebarSession {
  const now = options.now ?? Date.now();
  return {
    ...source,
    id: newId('ses'),
    title: `${source.title} (salinan)`.slice(0, 120),
    opencodeSessionId: options.opencodeSessionId,
    opencodeMissing: false,
    selectedElements: source.selectedElements.map((element) => ({
      ...element,
      classes: [...element.classes],
      attributes: { ...element.attributes },
      rect: { ...element.rect },
      ...(element.shadowPath ? { shadowPath: [...element.shadowPath] } : {}),
      ...(element.component ? { component: { ...element.component } } : {}),
    })),
    executionHistory: [...source.executionHistory],
    modifiedFiles: [...source.modifiedFiles],
    diffFiles: source.diffFiles.map((f) => ({ ...f })),
    status: 'idle',
    needsResync: options.opencodeSessionId !== null,
    createdAt: now,
    updatedAt: now,
  };
}
