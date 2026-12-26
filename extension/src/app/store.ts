import { create } from 'zustand';
import {
  modelRefEquals,
  normalizeQuestionForm,
  type AgentInfo,
  type BridgeEvent,
  type FileDiffInfo,
  type FormAnswer,
  type LinkState,
  type ModelInfo,
  type ModelRef,
  type OpenCodeEventEnvelope,
  type OpenCodeStatus,
  type PermissionDecision,
  type PermissionRequest,
  type ProjectContext,
  type ProviderInfo,
  type QuestionForm,
} from '@inspector/protocol';
import { BridgeClient, BridgeRpcError } from '../core/bridgeClient';
import { ext } from '../core/browserApi';
import { buildPrompt, elementIdentity, type BuiltPrompt } from '../core/context';
import { deriveTitle, formatPhase } from '../core/format';
import { buildHandoffSummary } from '../core/handoff';
import { newId } from '../core/ids';
import { derivePhase } from '../core/progress';
import {
  captureSelectionThumbnail,
  normalizeSelection,
  startPicker,
  stopPicker,
  toSessionElement,
} from '../core/pickerControl';
import {
  appendExecution,
  createSession,
  duplicateSession,
  loadSessions,
  renameSession as renameSessionRecord,
  saveSessions,
  searchSessions as searchSessionList,
  sortSessions,
} from '../core/sessionRepository';
import {
  applyTheme,
  createChromeStore,
  DEFAULT_BRIDGE_URL,
  loadPreferences,
  loadProjectCache,
  loadSettings,
  savePreferences,
  saveSettings,
  STORAGE_KEYS,
  type KeyValueStore,
} from '../core/settings';
import {
  applyEvent,
  convertMessages,
  formatModelRefShort,
  isTimelineRunning,
  mergeTimeline,
  parseModelRef,
  previewFromTimeline,
} from '../core/timeline';
import { createIndexedDbTimelineStore, type TimelineStore } from '../core/timelineStore';
import {
  DEFAULT_SESSION_TITLE,
  diffFileToSummary,
  type AppSettings,
  type ComposerAttachment,
  type ModelPreferences,
  type PendingSelection,
  type SelectedElement,
  type SessionRunStatus,
  type SidebarSession,
  type SystemItem,
  type ThemeSetting,
  type TimelineItem,
  type UserItem,
} from '../core/types';

export interface ToastMessage {
  id: number;
  kind: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

export interface SendPromptOptions {
  attachScreenshot?: boolean;
  attachments?: ComposerAttachment[];
  extraContext?: string;
}

export interface InspectorState {
  initialized: boolean;
  bridgeLink: LinkState;
  bridgeError?: string;
  opencode: OpenCodeStatus;
  settings: AppSettings;
  preferences: ModelPreferences;
  settingsOpen: boolean;
  project: ProjectContext | null;
  projectStale: boolean;
  projectLoading: boolean;
  projectError?: string;
  sessions: Record<string, SidebarSession>;
  activeSessionId: string | null;
  timeline: TimelineItem[];
  timelineLoadedFor: string | null;
  timelineLoading: boolean;
  syncing: boolean;
  providers: ProviderInfo[];
  models: ModelInfo[];
  defaultModel: ModelInfo | null;
  modelsFetchedAt: number | null;
  modelsLoading: boolean;
  modelsError?: string;
  agents: AgentInfo[];
  agentsLoading: boolean;
  modelSelectorOpen: boolean;
  pendingPermissions: PermissionRequest[];
  pendingForms: QuestionForm[];
  picking: boolean;
  pickMulti: boolean;
  composerDraft: string;
  composerAttachments: ComposerAttachment[];
  toasts: ToastMessage[];
}

export interface InspectorActions {
  initialize: () => Promise<void>;
  setSettingsOpen: (open: boolean) => void;
  saveConnectionSettings: (bridgeUrl: string, token: string) => void;
  setTheme: (theme: ThemeSetting) => void;
  detectProject: (options?: { silent?: boolean; url?: string; force?: boolean }) => Promise<void>;
  refreshModels: (refresh?: boolean, silent?: boolean) => Promise<void>;
  refreshAgents: (directory?: string, force?: boolean) => Promise<void>;
  switchAgent: (agent: string) => Promise<void>;
  setModelSelectorOpen: (open: boolean) => void;
  newSession: () => Promise<void>;
  selectSession: (id: string) => Promise<void>;
  renameSession: (id: string, title: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  duplicateSession: (id: string) => Promise<void>;
  clearSelection: () => void;
  removeSelectedElement: (identity: string) => void;
  setPickMulti: (multi: boolean) => void;
  startPicking: () => Promise<void>;
  finishPicking: () => void;
  sendPrompt: (text: string, options?: SendPromptOptions) => Promise<boolean>;
  retryUserItem: (itemId: string) => Promise<void>;
  stopGeneration: () => Promise<void>;
  selectModel: (ref: ModelRef) => Promise<void>;
  setProjectDefaultModel: (ref: ModelRef | null) => void;
  replyPermission: (requestId: string, decision: PermissionDecision) => Promise<void>;
  replyForm: (formId: string, answer: FormAnswer) => Promise<void>;
  cancelForm: (formId: string, message?: string) => Promise<void>;
  acceptHandoff: () => Promise<void>;
  resyncActiveSession: (reason?: string) => Promise<void>;
  reconnectBridge: () => void;
  setComposerDraft: (text: string) => void;
  addComposerAttachments: (items: ComposerAttachment[]) => void;
  removeComposerAttachment: (id: string) => void;
  clearComposerAttachments: () => void;
  dismissToast: (id: number) => void;
  pushToast: (kind: ToastMessage['kind'], message: string) => void;
}

export type InspectorStore = InspectorState & InspectorActions;

export interface EffectiveModel {
  ref: ModelRef | null;
  info: ModelInfo | undefined;
  isDefault: boolean;
}

export function selectActiveSession(state: InspectorState): SidebarSession | null {
  return state.activeSessionId ? (state.sessions[state.activeSessionId] ?? null) : null;
}

export function selectSortedSessions(state: InspectorState): SidebarSession[] {
  return sortSessions(Object.values(state.sessions));
}

export function selectSearchSessions(state: InspectorState, query: string): SidebarSession[] {
  return searchSessionList(Object.values(state.sessions), query);
}

/** Pure derivation of the effective model for a session (safe inside useMemo). */
export function effectiveModelFrom(
  session: Pick<SidebarSession, 'model'> | null,
  models: ModelInfo[],
  defaultModel: ModelInfo | null,
): EffectiveModel {
  if (session?.model) {
    const ref = session.model;
    const info = models.find((m) => m.providerID === ref.providerID && m.modelID === ref.id);
    return { ref, info, isDefault: false };
  }
  const fallback = defaultModel ?? undefined;
  return {
    ref: fallback ? { providerID: fallback.providerID, id: fallback.modelID } : null,
    info: fallback,
    isDefault: true,
  };
}

export function selectEffectiveModel(state: InspectorState, session: SidebarSession | null): EffectiveModel {
  return effectiveModelFrom(session, state.models, state.defaultModel);
}

const INITIAL_STATE: InspectorState = {
  initialized: false,
  bridgeLink: 'disconnected',
  bridgeError: undefined,
  opencode: { state: 'disconnected', updatedAt: 0 },
  settings: { bridgeUrl: DEFAULT_BRIDGE_URL, token: '', theme: 'dark' },
  preferences: { lastUsedModel: null, projectDefaults: {} },
  settingsOpen: false,
  project: null,
  projectStale: false,
  projectLoading: false,
  projectError: undefined,
  sessions: {},
  activeSessionId: null,
  timeline: [],
  timelineLoadedFor: null,
  timelineLoading: false,
  syncing: false,
  providers: [],
  models: [],
  defaultModel: null,
  modelsFetchedAt: null,
  modelsLoading: false,
  modelsError: undefined,
  agents: [],
  agentsLoading: false,
  modelSelectorOpen: false,
  pendingPermissions: [],
  pendingForms: [],
  picking: false,
  pickMulti: false,
  composerDraft: '',
  composerAttachments: [],
  toasts: [],
};

let initStarted = false;

export const useInspector = create<InspectorStore>()((set, get) => {
  /* ------------------------- runtime singletons ------------------------ */
  let localStore: KeyValueStore | null = null;
  let sessionStore: KeyValueStore | null = null;
  let timelineStore: TimelineStore | null = null;
  let bridge: BridgeClient | null = null;
  let pendingSelections: Array<{ selection: PendingSelection; append: boolean }> = [];
  let timelineSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let pickTimeout: ReturnType<typeof setTimeout> | null = null;
  let resyncTicket = 0;
  let toastSeq = 0;
  let lastLocateKey = '';
  let lastAgentsDir = '';
  let activeTabTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingActiveTabUrl: string | undefined;
  let activeTabTarget: { tabId: number; url: string } | null = null;
  let contextUsageTimer: ReturnType<typeof setTimeout> | null = null;
  let contextUsageTicket = 0;
  const creatingSessions = new Map<string, Promise<string>>();

  const active = (): SidebarSession | null => selectActiveSession(get());

  /* --------------------------- context usage -------------------------- */
  // Fetches how much of the model's context window the OpenCode session currently occupies.
  function scheduleContextUsage(sessionId: string, delayMs = 0): void {
    const session = get().sessions[sessionId];
    if (!session?.opencodeSessionId || session.opencodeMissing) return;
    if (!bridge || bridge.getLinkState() !== 'connected') return;
    if (contextUsageTimer) {
      clearTimeout(contextUsageTimer);
      contextUsageTimer = null;
    }
    const run = async (): Promise<void> => {
      const current = get().sessions[sessionId];
      const opencodeId = current?.opencodeSessionId;
      if (!opencodeId || !bridge || bridge.getLinkState() !== 'connected') return;
      const ticket = ++contextUsageTicket;
      try {
        const res = await bridge.rpc('session.context', { sessionId: opencodeId }, { timeoutMs: 15_000 });
        if (ticket !== contextUsageTicket) return;
        const latest = get().sessions[sessionId];
        if (!latest || latest.opencodeSessionId !== opencodeId) return;
        patchSession(
          sessionId,
          (s) => ({
            ...s,
            contextUsage: {
              used: res.used,
              limit: res.limit,
              ...(res.measured !== undefined ? { measured: res.measured } : {}),
              ...(res.compacted ? { compacted: true } : {}),
              fetchedAt: Date.now(),
            },
          }),
          { persist: true },
        );
      } catch {
        /* context indicator is best-effort */
      }
    };
    if (delayMs > 0) {
      contextUsageTimer = setTimeout(() => {
        contextUsageTimer = null;
        void run();
      }, delayMs);
    } else {
      void run();
    }
  }

  /* ------------------------ processing highlight ----------------------- */
  // Mirrors the running state onto the inspected page: one highlight per running
  // session, kept alive by the service worker across page reloads.
  const overlaySignatures = new Map<string, string>();

  function sendOverlayMessage(message: unknown): void {
    try {
      const result = ext.runtime.sendMessage(message) as unknown as Promise<unknown> | undefined;
      if (result && typeof result.catch === 'function') result.catch(() => undefined);
    } catch {
      /* extension context invalidated */
    }
  }

  function overlayLabelFor(sessionId: string): string {
    const state = get();
    if (state.activeSessionId === sessionId) {
      for (let i = state.timeline.length - 1; i >= 0; i -= 1) {
        const item = state.timeline[i]!;
        if (item.kind !== 'assistant') continue;
        if (item.status === 'streaming') return formatPhase(derivePhase(item));
        break;
      }
    }
    return 'Sedang mengerjakan perubahan';
  }

  function hideProcessingOverlay(sessionId: string): void {
    overlaySignatures.delete(sessionId);
    sendOverlayMessage({ type: 'inspector:overlay-hide', sessionId });
  }

  function syncProcessingOverlay(sessionId: string): void {
    const state = get();
    const session = state.sessions[sessionId];
    const elements = session?.selectedElements ?? [];
    if (!session || session.status !== 'running' || elements.length === 0) {
      // Always tell the page to clear this session's highlight — a missed hide
      // from an earlier run must never stay behind and overlap the next pick.
      hideProcessingOverlay(sessionId);
      return;
    }
    const label = overlayLabelFor(sessionId);
    const targets = elements.map((element) => ({
      selector: element.selector,
      ...(element.shadowPath && element.shadowPath.length > 1 ? { shadowPath: element.shadowPath } : {}),
    }));
    const primary = elements[0]!;
    const signature = [
      primary.tabId ?? '',
      primary.pageUrl,
      targets.map((target) => `${target.selector}${target.shadowPath ? `@${target.shadowPath.join('>>>')}` : ''}`).join(','),
      label,
    ].join('|');
    if (overlaySignatures.get(sessionId) === signature) return;
    overlaySignatures.set(sessionId, signature);
    sendOverlayMessage({
      type: 'inspector:overlay-show',
      entry: {
        sessionId,
        tabId: primary.tabId ?? null,
        pageUrl: primary.pageUrl,
        targets,
        label,
        startedAt: session.updatedAt || Date.now(),
      },
    });
  }

  /* ----------------------------- persistence --------------------------- */
  async function persistSessions(): Promise<void> {
    if (!localStore) return;
    const s = get();
    try {
      await saveSessions(localStore, Object.values(s.sessions));
      await localStore.set(STORAGE_KEYS.activeSessionId, s.activeSessionId);
    } catch (err) {
      console.warn('[OpenCode Inspector] Gagal menyimpan session:', err);
    }
  }

  function patchSession(id: string, updater: (session: SidebarSession) => SidebarSession, options: { persist?: boolean } = {}): void {
    const current = get().sessions[id];
    if (!current) return;
    const next = updater(current);
    if (next === current) return;
    set((s) => ({ sessions: { ...s.sessions, [id]: next } }));
    if (options.persist !== false) void persistSessions();
  }

  async function persistSettings(settings: AppSettings): Promise<void> {
    if (localStore) await saveSettings(localStore, settings).catch(() => undefined);
  }

  async function persistPreferences(preferences: ModelPreferences): Promise<void> {
    if (localStore) await savePreferences(localStore, preferences).catch(() => undefined);
  }

  async function persistActiveTimelineNow(): Promise<void> {
    const s = get();
    if (!s.activeSessionId || !timelineStore) return;
    await timelineStore.save(s.activeSessionId, s.timeline).catch(() => undefined);
  }

  function scheduleTimelinePersist(): void {
    if (timelineSaveTimer) clearTimeout(timelineSaveTimer);
    timelineSaveTimer = setTimeout(() => {
      timelineSaveTimer = null;
      void persistActiveTimelineNow();
    }, 380);
  }

  async function flushTimeline(): Promise<void> {
    if (timelineSaveTimer) {
      clearTimeout(timelineSaveTimer);
      timelineSaveTimer = null;
    }
    await persistActiveTimelineNow();
  }

  /* ------------------------------- toasts ------------------------------ */
  function pushToast(kind: ToastMessage['kind'], message: string): void {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts.slice(-1), { id, kind, message }] }));
    const timeout = kind === 'error' ? 7000 : kind === 'warning' ? 5500 : 3800;
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, timeout);
  }

  /* ------------------------------ timeline ----------------------------- */
  function appendSystemItem(text: string, tone: SystemItem['tone'], local: boolean): void {
    const item: SystemItem = { kind: 'system', id: newId('sys'), local, text, tone, createdAt: Date.now() };
    set((s) => ({ timeline: [...s.timeline, item] }));
    scheduleTimelinePersist();
  }

  function requireBridge(): BridgeClient {
    if (!bridge || bridge.getLinkState() !== 'connected') {
      throw new BridgeRpcError({ code: 'bridge_disconnected', message: 'Local Bridge belum tersambung. Jalankan `npm run bridge` lalu coba lagi.' });
    }
    return bridge;
  }

  function initialModelFor(projectId: string): ModelRef | null {
    const prefs = get().preferences;
    return prefs.projectDefaults[projectId] ?? prefs.lastUsedModel ?? null;
  }

  /* ---------------------------- project/session ------------------------ */

  function sameDirectory(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return normalize(a) === normalize(b);
  }

  function inspectableUrl(url: string | undefined | null): string | undefined {
    return url && /^https?:\/\//i.test(url) ? url : undefined;
  }

  function locateKeyFor(url: string | undefined): string {
    if (!url) return '';
    try {
      const parsed = new URL(url);
      const first = parsed.pathname.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
      return `${parsed.origin.toLowerCase()}${first ? `/${first}` : ''}`;
    } catch {
      return '';
    }
  }

  async function activeTabUrl(): Promise<string | undefined> {
    try {
      const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
      if (tab?.id !== undefined && typeof tab.url === 'string' && /^https?:\/\//i.test(tab.url)) {
        activeTabTarget = { tabId: tab.id, url: tab.url };
      } else {
        activeTabTarget = null;
      }
      return tab?.url;
    } catch {
      return undefined;
    }
  }

  function isPristineSession(session: SidebarSession): boolean {
    return !session.opencodeSessionId && session.lastMessagePreview === '' && session.selectedElements.length === 0;
  }

  function applyDetectedProject(project: ProjectContext): void {
    const previous = get().project;
    const directoryChanged = !previous || !sameDirectory(previous.directory, project.directory);
    set({ project, projectStale: false, projectLoading: false, projectError: undefined });
    if (localStore) {
      void localStore.set(STORAGE_KEYS.projectCache, { project, cachedAt: Date.now() }).catch(() => undefined);
    }
    void get().refreshAgents(project.directory, directoryChanged);
    if (!directoryChanged) {
      const state = get();
      if (!state.activeSessionId && Object.keys(state.sessions).length === 0) {
        createLocalSession(project);
      } else {
        tryApplyPendingSelection();
      }
      return;
    }
    const state = get();
    const current = state.activeSessionId ? state.sessions[state.activeSessionId] : null;
    if (current && sameDirectory(current.directory, project.directory)) return;
    // Reuse an empty placeholder session instead of piling up "Sesi baru" entries.
    if (current && isPristineSession(current) && get().timeline.length === 0) {
      patchSession(
        current.id,
        (s) => ({
          ...s,
          projectId: project.id,
          projectName: project.name,
          directory: project.directory,
          updatedAt: Date.now(),
        }),
        { persist: true },
      );
      tryApplyPendingSelection();
      return;
    }
    const existing = sortSessions(Object.values(state.sessions)).find((session) =>
      sameDirectory(session.directory, project.directory),
    );
    if (existing) {
      void get()
        .selectSession(existing.id)
        .then(() => tryApplyPendingSelection());
      return;
    }
    createLocalSession(project);
    tryApplyPendingSelection();
  }

  async function refreshProjectForDirectory(directory: string): Promise<void> {
    if (!bridge || bridge.getLinkState() !== 'connected') return;
    if (sameDirectory(get().project?.directory, directory)) return;
    set({ projectLoading: true, projectError: undefined });
    try {
      const project = await bridge.rpc('project.detect', { directory }, { timeoutMs: 20_000 });
      applyDetectedProject(project);
      void get().refreshModels(false, true);
      void get().refreshAgents(directory, true);
    } catch {
      set({ projectLoading: false });
    }
  }

  function createLocalSession(project: ProjectContext): SidebarSession {
    const session = createSession({
      projectId: project.id,
      projectName: project.name,
      directory: project.directory,
      model: initialModelFor(project.id),
      agent: 'build',
    });
    set((s) => ({
      sessions: { ...s.sessions, [session.id]: session },
      activeSessionId: session.id,
      timeline: [],
      timelineLoadedFor: session.id,
      timelineLoading: false,
      pendingPermissions: [],
      pendingForms: [],
      syncing: false,
    }));
    void timelineStore?.save(session.id, []).catch(() => undefined);
    void persistSessions();
    return session;
  }

  /* ------------------------------ selection ---------------------------- */
  async function applySelection(selection: PendingSelection, append = false): Promise<void> {
    if (selection.pageUrl) {
      await get().detectProject({ silent: true, url: selection.pageUrl, force: !append });
    }
    const state = get();
    let targetId = state.activeSessionId;
    if (!targetId || !state.sessions[targetId]) {
      if (state.project) {
        targetId = createLocalSession(state.project).id;
      } else {
        pendingSelections.push({ selection, append });
        return;
      }
    }
    let enriched: PendingSelection = selection;
    if (!selection.screenshot) {
      const shot = await captureSelectionThumbnail(selection);
      if (shot) enriched = { ...selection, screenshot: shot };
    }
    const session = get().sessions[targetId];
    if (!session) return;
    const element: SelectedElement = toSessionElement(enriched);
    if (!append) {
      const first = session.selectedElements[0];
      if (first && first.capturedAt > selection.capturedAt) return;
    }
    patchSession(
      targetId,
      (s) => {
        let selectedElements: SelectedElement[];
        if (append) {
          const identity = elementIdentity(element);
          const existingIndex = s.selectedElements.findIndex((item) => elementIdentity(item) === identity);
          selectedElements =
            existingIndex >= 0
              ? s.selectedElements.map((item, index) => (index === existingIndex ? element : item))
              : [...s.selectedElements, element];
        } else {
          selectedElements = [element];
        }
        return { ...s, selectedElements, updatedAt: Date.now() };
      },
      { persist: true },
    );
    syncProcessingOverlay(targetId);
    if (sessionStore) void sessionStore.set(STORAGE_KEYS.pendingSelection, enriched).catch(() => undefined);
  }

  async function capturePendingSelection(selection: PendingSelection, append = false): Promise<void> {
    if (!append) {
      set({ picking: false });
      if (pickTimeout) {
        clearTimeout(pickTimeout);
        pickTimeout = null;
      }
    }
    await applySelection(selection, append);
  }

  /* --------------------------- OpenCode session ------------------------ */
  async function ensureOpenCodeSession(sessionId: string): Promise<string> {
    const session = get().sessions[sessionId];
    if (!session) throw new BridgeRpcError({ code: 'session_not_found', message: 'Sesi tidak ditemukan.' });
    if (session.opencodeSessionId) return session.opencodeSessionId;
    const inflight = creatingSessions.get(sessionId);
    if (inflight) return inflight;

    const task = (async () => {
      const client = requireBridge();
      const current = get().sessions[sessionId];
      if (!current) throw new BridgeRpcError({ code: 'session_not_found', message: 'Sesi tidak ditemukan.' });
      const created = await client.rpc('session.create', {
        directory: current.directory,
        title: current.title,
        model: current.model,
        agent: current.agent,
      });
      patchSession(
        sessionId,
        (s) => ({
          ...s,
          opencodeSessionId: created.id,
          opencodeMissing: false,
          needsResync: false,
          // A new OpenCode session has no element context yet: include it again.
          lastSentElementFingerprint: null,
          ...(created.model ? { model: created.model } : {}),
          ...(created.agent ? { agent: created.agent } : {}),
          ...(created.title && created.title.trim() && s.title === DEFAULT_SESSION_TITLE ? { title: created.title.trim() } : {}),
        }),
        { persist: true },
      );
      return created.id;
    })();

    creatingSessions.set(sessionId, task);
    try {
      return await task;
    } finally {
      creatingSessions.delete(sessionId);
    }
  }

  async function deliverPrompt(sessionId: string, userItemId: string, built: BuiltPrompt, syncTitle: boolean): Promise<boolean> {
    try {
      const client = requireBridge();
      const ocId = await ensureOpenCodeSession(sessionId);
      const session = get().sessions[sessionId];
      if (!session) throw new BridgeRpcError({ code: 'session_not_found', message: 'Sesi tidak ditemukan.' });

      if (syncTitle && session.title && session.title !== DEFAULT_SESSION_TITLE) {
        void client.rpc('session.rename', { sessionId: ocId, title: session.title }).catch(() => undefined);
      }

      const hasMeta = Object.keys(built.meta).length > 0;
      const res = await client.rpc(
        'session.prompt',
        {
          sessionId: ocId,
          text: built.text,
          ...(built.files.length ? { files: built.files } : {}),
          ...(hasMeta ? { metadata: { inspector: built.meta } } : {}),
          resume: true,
        },
        { timeoutMs: 25_000 },
      );

      set((s) => ({
        timeline: s.timeline.map((item) =>
          item.kind === 'user' && item.id === userItemId
            ? { ...item, opencodeMessageId: res.messageId, state: 'delivered' as const, error: undefined }
            : item,
        ),
      }));
      patchSession(
        sessionId,
        (s) => ({
          ...s,
          ...(built.fingerprintToStore ? { lastSentElementFingerprint: built.fingerprintToStore } : {}),
          ...(built.usedHandoff ? { handoffSummary: null } : {}),
          updatedAt: Date.now(),
        }),
        { persist: true },
      );
      scheduleTimelinePersist();
      void persistActiveTimelineNow();
      return true;
    } catch (err) {
      const rpcErr =
        err instanceof BridgeRpcError
          ? err
          : new BridgeRpcError({ code: 'internal', message: err instanceof Error ? err.message : String(err) });

      set((s) => ({
        timeline: s.timeline.map((item) =>
          item.kind === 'user' && item.id === userItemId ? { ...item, state: 'failed' as const, error: rpcErr.message } : item,
        ),
      }));
      if (rpcErr.code === 'session_not_found') {
        patchSession(sessionId, (s) => ({ ...s, status: 'idle', opencodeMissing: true, needsResync: false }), { persist: true });
        pushToast('warning', 'Sesi OpenCode sudah tidak tersedia. Klik "Lanjutkan dengan ringkasan" untuk membuka sesi baru.');
      } else if (rpcErr.code === 'bridge_disconnected') {
        patchSession(sessionId, (s) => ({ ...s, status: 'idle' }), { persist: true });
        pushToast('error', 'Local Bridge terputus. Instruksi gagal terkirim; kirim ulang setelah koneksi kembali.');
      } else {
        patchSession(sessionId, (s) => ({ ...s, status: s.status === 'running' ? 'error' : s.status }), { persist: true });
        pushToast('error', `Gagal mengirim instruksi: ${rpcErr.message}`);
      }
      syncProcessingOverlay(sessionId);
      scheduleTimelinePersist();
      return false;
    }
  }

  /* ---------------------------- event handling ------------------------- */
  async function refreshDiff(sessionId: string): Promise<void> {
    const session = get().sessions[sessionId];
    if (!session?.opencodeSessionId || !bridge || bridge.getLinkState() !== 'connected') return;
    try {
      const res = await bridge.rpc('session.diff', { sessionId: session.opencodeSessionId });
      const files = res.files.map(diffFileToSummary);
      patchSession(
        sessionId,
        (s) => ({ ...s, diffFiles: files, modifiedFiles: res.files.map((f) => f.file) }),
        { persist: true },
      );
    } catch {
      /* diff is best-effort */
    }
  }

  function finishRunForActive(sessionId: string, outcome: 'succeeded' | 'failed' | 'interrupted', errorText?: string): void {
    const before = get().timeline;
    const next = applyEvent(before, { type: `session.execution.${outcome}`, data: { sessionID: get().sessions[sessionId]?.opencodeSessionId ?? '', ...(errorText ? { error: { message: errorText } } : {}) } }, { sessionId: get().sessions[sessionId]?.opencodeSessionId ?? null });
    if (next !== before) set({ timeline: next });
    const updatedTimeline = get().timeline;
    const files = getLastAssistantFiles(updatedTimeline);
    patchSession(
      sessionId,
      (s) =>
        appendExecution(
          {
            ...s,
            status: outcome === 'succeeded' ? 'idle' : outcome === 'failed' ? 'error' : 'interrupted',
            lastMessagePreview: previewFromTimeline(updatedTimeline) || s.lastMessagePreview,
            needsResync: false,
          },
          { id: newId('exec'), at: Date.now(), outcome, ...(files.length ? { files } : {}), ...(errorText ? { error: errorText } : {}) },
        ),
      { persist: true },
    );
    syncProcessingOverlay(sessionId);
    scheduleContextUsage(sessionId, 150);
    scheduleTimelinePersist();
    // Completion is a checkpoint worth flushing immediately (browser/tab may close right after).
    void persistActiveTimelineNow();
    void refreshDiff(sessionId);
  }

  function getLastAssistantFiles(items: TimelineItem[]): string[] {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.kind === 'assistant') return item.files ?? [];
    }
    return [];
  }

  function findSessionByOpencodeId(opencodeId: string): SidebarSession | null {
    for (const session of Object.values(get().sessions)) {
      if (session.opencodeSessionId === opencodeId) return session;
    }
    return null;
  }

  function handleOpencodeEvent(envelope: OpenCodeEventEnvelope): void {
    const type = envelope.type;
    const data = envelope.data ?? {};
    if (type === 'server.connected') {
      void get().resyncActiveSession('server-connected');
      return;
    }
    const formPayload =
      type === 'form.created' && data.form && typeof data.form === 'object' && !Array.isArray(data.form)
        ? (data.form as Record<string, unknown>)
        : null;
    const opencodeId =
      typeof data.sessionID === 'string'
        ? data.sessionID
        : formPayload && typeof formPayload.sessionID === 'string'
          ? formPayload.sessionID
          : undefined;
    if (!opencodeId) return;
    const session = findSessionByOpencodeId(opencodeId);
    if (!session) return;
    const isActive = get().activeSessionId === session.id;

    switch (type) {
      case 'permission.asked': {
        if (!isActive) break;
        const id = typeof data.id === 'string' ? data.id : undefined;
        if (!id) break;
        const request: PermissionRequest = {
          id,
          sessionID: opencodeId,
          action: typeof data.action === 'string' ? data.action : 'action',
          resources: Array.isArray(data.resources) ? data.resources.filter((r): r is string => typeof r === 'string') : [],
          message: typeof data.message === 'string' ? data.message : undefined,
        };
        set((s) => ({ pendingPermissions: [...s.pendingPermissions.filter((p) => p.id !== id), request] }));
        break;
      }
      case 'permission.replied': {
        const requestId = typeof data.requestID === 'string' ? data.requestID : undefined;
        if (requestId) set((s) => ({ pendingPermissions: s.pendingPermissions.filter((p) => p.id !== requestId) }));
        break;
      }
      case 'form.created': {
        const form = normalizeQuestionForm(data.form);
        if (!form) break;
        if (!isActive) {
          if (session.status !== 'running') {
            patchSession(session.id, (s) => ({ ...s, status: 'running', needsResync: true }), { persist: true });
          }
          break;
        }
        set((s) => ({ pendingForms: [...s.pendingForms.filter((f) => f.id !== form.id), form] }));
        break;
      }
      case 'form.replied':
      case 'form.cancelled': {
        const formId =
          typeof data.id === 'string' ? data.id : typeof data.formID === 'string' ? data.formID : undefined;
        if (formId && isActive) {
          set((s) => ({ pendingForms: s.pendingForms.filter((f) => f.id !== formId) }));
        }
        break;
      }
      case 'session.model.selected': {
        const model = parseModelRef(data.model);
        if (!model) break;
        const previous = session.model;
        patchSession(session.id, (s) => ({ ...s, model }), { persist: true });
        if (isActive) {
          scheduleContextUsage(session.id);
          if (!modelRefEquals(previous, model)) {
            appendSystemItem(`Model aktif di OpenCode: ${formatModelRefShort(model)}`, 'info', false);
          }
          const prefs = get().preferences;
          if (!modelRefEquals(prefs.lastUsedModel, model)) {
            const next = { ...prefs, lastUsedModel: model };
            set({ preferences: next });
            void persistPreferences(next);
          }
        }
        break;
      }
      case 'session.agent.selected': {
        const agent = typeof data.agent === 'string' && data.agent.trim() ? data.agent.trim() : '';
        if (!agent) break;
        patchSession(session.id, (s) => (s.agent === agent ? s : { ...s, agent }), { persist: true });
        break;
      }
      case 'session.renamed': {
        const title = typeof data.title === 'string' ? data.title.trim() : '';
        if (title && title !== session.title) {
          patchSession(session.id, (s) => ({ ...s, title: title.slice(0, 120) }), { persist: true });
        }
        break;
      }
      case 'session.deleted': {
        patchSession(
          session.id,
          (s) => ({
            ...s,
            opencodeMissing: true,
            opencodeSessionId: null,
            needsResync: false,
            status: 'idle',
            contextUsage: undefined,
          }),
          { persist: true },
        );
        syncProcessingOverlay(session.id);
        if (isActive) {
          set({ pendingForms: [] });
          pushToast('warning', 'Sesi OpenCode dihapus. Klik "Lanjutkan dengan ringkasan" untuk melanjutkan.');
        }
        break;
      }
      case 'session.execution.started': {
        patchSession(session.id, (s) => ({ ...s, status: 'running', needsResync: false }), { persist: isActive ? false : true });
        syncProcessingOverlay(session.id);
        if (isActive) set({ pendingPermissions: get().pendingPermissions });
        break;
      }
      case 'session.execution.succeeded': {
        if (isActive) finishRunForActive(session.id, 'succeeded');
        else {
          patchSession(session.id, (s) => ({ ...s, status: 'idle', needsResync: true }), { persist: true });
          syncProcessingOverlay(session.id);
        }
        break;
      }
      case 'session.execution.failed': {
        const err = data.error;
        const msg = typeof err === 'string' ? err : err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : 'Eksekusi gagal.';
        if (isActive) finishRunForActive(session.id, 'failed', msg);
        else {
          patchSession(session.id, (s) => ({ ...s, status: 'error', needsResync: true }), { persist: true });
          syncProcessingOverlay(session.id);
        }
        break;
      }
      case 'session.execution.interrupted': {
        if (isActive) finishRunForActive(session.id, 'interrupted');
        else {
          patchSession(session.id, (s) => ({ ...s, status: 'interrupted', needsResync: true }), { persist: true });
          syncProcessingOverlay(session.id);
        }
        break;
      }
      case 'session.idle': {
        if (session.status === 'running') {
          patchSession(session.id, (s) => ({ ...s, status: s.status === 'running' ? 'idle' : s.status }), { persist: true });
          syncProcessingOverlay(session.id);
        }
        break;
      }
      default: {
        if (!isActive) {
          if (type.startsWith('session.') && session.status !== 'running' && session.needsResync !== true) {
            patchSession(session.id, (s) => ({ ...s, status: 'running', needsResync: true }), { persist: true });
          }
          break;
        }
        const sid = session.opencodeSessionId;
        if (!sid) break;
        const before = get().timeline;
        const after = applyEvent(before, envelope, { sessionId: sid });
        if (after !== before) {
          set({ timeline: after });
          scheduleTimelinePersist();
          syncProcessingOverlay(session.id);
        }
        if (type === 'session.step.ended') {
          scheduleContextUsage(session.id, 350);
        }
        if (type === 'session.retry.scheduled' || type === 'session.step.failed') {
          // timeline reducer already added the retry notice or error state
        }
        break;
      }
    }
  }

  function handleBridgeEvent(event: BridgeEvent): void {
    if (event.type === 'opencode.status') {
      const status = event.data;
      const wasConnected = get().opencode.state === 'connected';
      set({ opencode: status });
      if (status.state === 'connected' && !wasConnected) {
        if (get().activeSessionId) void get().resyncActiveSession('opencode-connected');
        if (get().project) {
          void get().refreshModels(false, true);
          void get().refreshAgents(get().project?.directory, false);
        }
      }
      return;
    }
    if (event.type === 'opencode.event') {
      handleOpencodeEvent(event.data);
    }
  }

  /* ------------------------------ resync ------------------------------- */
  async function resyncActiveSessionNow(reason: string): Promise<void> {
    const state = get();
    const sessionId = state.activeSessionId;
    if (!sessionId) return;
    const session = state.sessions[sessionId];
    if (!session) return;
    if (!bridge || bridge.getLinkState() !== 'connected') return;
    if (!session.opencodeSessionId) {
      if (session.status === 'running') {
        patchSession(sessionId, (s) => ({ ...s, status: 'idle' }), { persist: true });
      }
      syncProcessingOverlay(sessionId);
      return;
    }
    const ticket = ++resyncTicket;
    set({ syncing: true, timelineLoading: state.timeline.length === 0 && state.timelineLoadedFor !== sessionId ? true : state.timelineLoading });

    try {
      const opencodeId = session.opencodeSessionId;
      const lookup = await bridge.rpc('session.get', { sessionId: opencodeId });
      if (ticket !== resyncTicket) return;
      if (!lookup.exists) {
        patchSession(
          sessionId,
          (s) => ({ ...s, opencodeMissing: true, status: 'idle', needsResync: false, contextUsage: undefined }),
          { persist: true },
        );
        set({ syncing: false, timelineLoading: false, pendingForms: [] });
        syncProcessingOverlay(sessionId);
        return;
      }

      const [messagesRes, diffRes, permRes, formRes] = await Promise.all([
        bridge.rpc('session.messages', { sessionId: opencodeId, limit: 200, order: 'desc' }, { timeoutMs: 45_000 }),
        bridge.rpc('session.diff', { sessionId: opencodeId }).catch(() => ({ files: [] as FileDiffInfo[] })),
        bridge.rpc('permission.list', { sessionId: opencodeId }).catch(() => ({ requests: [] as PermissionRequest[] })),
        bridge.rpc('form.list', { sessionId: opencodeId }).catch(() => ({ forms: [] as QuestionForm[] })),
      ]);
      if (ticket !== resyncTicket) return;

      const latestSession = get().sessions[sessionId];
      if (!latestSession) return;
      const chronological = [...messagesRes.messages].reverse();
      const serverItems = convertMessages(chronological);
      const localItems = get().activeSessionId === sessionId ? get().timeline : ((await timelineStore?.load(sessionId)) ?? []);
      const merged = mergeTimeline(serverItems, localItems);
      const running = isTimelineRunning(merged);
      const titlePatch =
        lookup.title && (!latestSession.title || latestSession.title === DEFAULT_SESSION_TITLE) ? { title: lookup.title } : {};
      const status: SessionRunStatus = running
        ? 'running'
        : latestSession.status === 'running'
          ? 'idle'
          : latestSession.status;
      const files = diffRes.files;

      patchSession(
        sessionId,
        (s) => ({
          ...s,
          ...titlePatch,
          ...(lookup.model ? { model: lookup.model } : {}),
          ...(lookup.agent ? { agent: lookup.agent } : {}),
          status,
          needsResync: false,
          opencodeMissing: false,
          diffFiles: files.map(diffFileToSummary),
          modifiedFiles: files.map((f) => f.file),
          lastMessagePreview: previewFromTimeline(merged) || s.lastMessagePreview,
        }),
        { persist: true },
      );

      if (get().activeSessionId === sessionId) {
        set((s) => ({
          timeline: merged,
          timelineLoadedFor: sessionId,
          pendingPermissions: permRes.requests,
          pendingForms: formRes.forms,
          timelineLoading: false,
          syncing: false,
          // clear pending selection applied via selection message if any
        }));
        scheduleTimelinePersist();
      }
      syncProcessingOverlay(sessionId);
      scheduleContextUsage(sessionId);
      void reason;
    } catch (err) {
      if (ticket !== resyncTicket) return;
      set({ syncing: false, timelineLoading: false });
      if (err instanceof BridgeRpcError) {
        if (err.code === 'session_not_found') {
          patchSession(sessionId, (s) => ({ ...s, opencodeMissing: true, status: 'idle', needsResync: false }), { persist: true });
          if (get().activeSessionId === sessionId) set({ pendingForms: [] });
          syncProcessingOverlay(sessionId);
          return;
        }
        if (err.code === 'bridge_disconnected') return;
        pushToast('error', `Gagal memuat sesi: ${err.message}`);
      } else {
        pushToast('error', `Gagal memuat sesi: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /* --------------------------- bridge callbacks ------------------------ */
  function handleRuntimeMessage(message: unknown, sender: chrome.runtime.MessageSender): void {
    if (sender.tab) return; // only background broadcasts (avoid duplicates from content scripts)
    if (!message || typeof message !== 'object') return;
    const msg = message as { type?: string; selection?: unknown; append?: boolean; url?: string; tabId?: unknown };
    if (msg.type === 'inspector:selection') {
      const selection = normalizeSelection(msg.selection);
      if (selection) void capturePendingSelection(selection, msg.append === true);
    } else if (msg.type === 'inspector:active-tab') {
      // Follow the page the developer is looking at; the bridge decides if it maps to a project.
      if (typeof msg.url !== 'string' || !/^https?:\/\//i.test(msg.url)) return;
      pendingActiveTabUrl = msg.url;
      if (typeof msg.tabId === 'number') {
        activeTabTarget = { tabId: msg.tabId, url: msg.url };
      }
      if (activeTabTimer) clearTimeout(activeTabTimer);
      activeTabTimer = setTimeout(() => {
        activeTabTimer = null;
        const next = pendingActiveTabUrl;
        pendingActiveTabUrl = undefined;
        if (next) void get().detectProject({ silent: true, url: next });
      }, 300);
    } else if (msg.type === 'inspector:picker-cancelled' || msg.type === 'inspector:picker-finished') {
      set({ picking: false });
      if (pickTimeout) {
        clearTimeout(pickTimeout);
        pickTimeout = null;
      }
    }
  }

  function onLink(link: LinkState, error?: string): void {
    if (link !== 'connected') {
      // OpenCode is reached through the bridge: when the bridge link is down, the
      // OpenCode status is unknown until a fresh status event arrives after reconnect.
      set({
        bridgeLink: link,
        bridgeError: error,
        syncing: false,
        opencode: { state: 'disconnected', updatedAt: Date.now(), error: 'Menunggu Local Bridge tersambung kembali.' },
      });
      return;
    }
    set({ bridgeLink: link, bridgeError: error });
  }

  function onReady(): void {
    set({ bridgeLink: 'connected', bridgeError: undefined });
    const state = get();
    if (state.activeSessionId) {
      void get().resyncActiveSession('bridge-ready');
    }
    void (async () => {
      await get().detectProject({ silent: true, force: true });
      void get().refreshModels(true, true);
      void get().refreshAgents(undefined, false);
      if (pendingSelections.length && get().activeSessionId) {
        const queue = pendingSelections.splice(0);
        void (async () => {
          for (const item of queue) await applySelection(item.selection, item.append);
        })();
      }
    })();
  }

  /* ----------------------- selection pending replay -------------------- */
  function tryApplyPendingSelection(): void {
    if (!pendingSelections.length) return;
    if (!get().activeSessionId) return;
    const queue = pendingSelections.splice(0);
    void (async () => {
      for (const item of queue) await applySelection(item.selection, item.append);
    })();
  }

  /* ------------------------------ actions ------------------------------ */
  const actions: InspectorActions = {
    async initialize() {
      if (get().initialized || initStarted) return;
      initStarted = true;
      try {
        localStore = createChromeStore('local');
        sessionStore = createChromeStore('session');
        timelineStore = createIndexedDbTimelineStore();

        const [settings, preferences, projectCache, storedSessions, storedActiveId, storedPending] = await Promise.all([
          loadSettings(localStore),
          loadPreferences(localStore),
          loadProjectCache(localStore),
          loadSessions(localStore),
          localStore.get<string>(STORAGE_KEYS.activeSessionId),
          sessionStore.get<unknown>(STORAGE_KEYS.pendingSelection).catch(() => undefined),
          // Prime the active-tab cache so the first picker click uses the
          // Firefox user-gesture path without awaiting tabs.query().
          activeTabUrl().catch(() => undefined),
        ]);

        applyTheme(settings.theme);
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
          const media = window.matchMedia('(prefers-color-scheme: dark)');
          const onChange = () => applyTheme(get().settings.theme);
          if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
        }

        // Stale highlights from a previous panel session are dropped unless the run may still be live.
        for (const session of storedSessions) {
          if (session.status !== 'running') hideProcessingOverlay(session.id);
        }

        const sessionsMap: Record<string, SidebarSession> = {};
        for (const session of storedSessions) {
          sessionsMap[session.id] = session.status === 'running' ? { ...session, status: 'idle', needsResync: true } : session;
        }
        const activeSessionId =
          storedActiveId && sessionsMap[storedActiveId] ? storedActiveId : (sortSessions(storedSessions)[0]?.id ?? null);
        const cachedProject = projectCache ? projectCache.project : null;

        if (storedPending) {
          const normalized = normalizeSelection(storedPending);
          if (normalized && Date.now() - (normalized.receivedAt ?? normalized.capturedAt) < 24 * 60 * 60_000) {
            pendingSelections = [{ selection: normalized, append: false }];
          }
        }

        set({
          initialized: true,
          settings,
          preferences,
          sessions: sessionsMap,
          activeSessionId,
          project: cachedProject,
          projectStale: cachedProject ? true : false,
          timelineLoading: Boolean(activeSessionId),
        });

        if (activeSessionId) {
          const items = (await timelineStore.load(activeSessionId)) ?? [];
          if (get().activeSessionId === activeSessionId) {
            set({ timeline: items, timelineLoadedFor: activeSessionId, timelineLoading: false });
          }
        }
        if (storedPending) {
          // Selection may arrive before a session exists; keep for when one does.
          tryApplyPendingSelection();
        }

        bridge = new BridgeClient({
          onLink,
          onReady,
          onEvent: handleBridgeEvent,
        });

        ext.runtime.onMessage.addListener(handleRuntimeMessage);
        bridge.configure(settings.bridgeUrl, settings.token);
      } catch (err) {
        console.error('[OpenCode Inspector] Inisialisasi gagal:', err);
        set({ initialized: true });
        pushToast('error', `Gagal memuat data ekstensi: ${err instanceof Error ? err.message : String(err)}`);
      }
    },

    setSettingsOpen(open) {
      set({ settingsOpen: open });
    },

    saveConnectionSettings(bridgeUrl, token) {
      const cleanUrl = bridgeUrl.trim() || DEFAULT_BRIDGE_URL;
      const cleanToken = token.trim();
      const wasConnected = get().bridgeLink === 'connected';
      const previous = get().settings;
      const settings: AppSettings = { ...previous, bridgeUrl: cleanUrl, token: cleanToken };
      set({ settings });
      void persistSettings(settings);
      if (!bridge) return;
      if (cleanUrl !== previous.bridgeUrl || cleanToken !== previous.token) {
        bridge.configure(cleanUrl, cleanToken);
        pushToast('info', 'Menyambung ke Local Bridge…');
      } else if (!wasConnected) {
        bridge.configure(cleanUrl, cleanToken);
      } else {
        pushToast('info', 'Pengaturan koneksi tidak berubah.');
      }
    },

    setTheme(theme) {
      const settings = { ...get().settings, theme };
      set({ settings });
      applyTheme(theme);
      void persistSettings(settings);
    },

    async detectProject(options = {}) {
      const { silent = false, force = false } = options;
      if (!bridge || bridge.getLinkState() !== 'connected') {
        if (!silent) set({ projectError: 'Local Bridge belum tersambung. Jalankan bridge lalu coba lagi.' });
        return;
      }
      const targetUrl = options.url !== undefined ? options.url : await activeTabUrl();
      const url = inspectableUrl(targetUrl);
      const key = locateKeyFor(url);
      if (!force && key && key === lastLocateKey) return;

      set({ projectLoading: true, projectError: undefined });
      try {
        const res = await bridge.rpc('project.locate', { url: url ?? undefined }, { timeoutMs: 20_000 });
        if (!res.project) {
          // Keep failures retryable: the folder/config may appear later, or the
          // bridge may be restarted with an updated detector.
          lastLocateKey = '';
          const message = res.message ?? 'Project belum terdeteksi dari halaman ini.';
          set({ projectLoading: false, projectError: message });
          if (!silent) pushToast('warning', message);
          return;
        }
        lastLocateKey = key;
        applyDetectedProject(res.project);
        // A (possibly new) location may expose a different model catalogue.
        void get().refreshModels(false, true);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        set({ projectLoading: false, projectError: message });
        if (!silent) pushToast('error', `Gagal mendeteksi project: ${message}`);
      }
    },

    async refreshModels(refresh = false, silent = false) {
      const state = get();
      const directory = (state.project?.directory ?? selectActiveSession(state)?.directory ?? '').trim();
      if (!directory) return;
      if (!bridge || bridge.getLinkState() !== 'connected') {
        if (!silent) set({ modelsError: 'Local Bridge belum tersambung.' });
        return;
      }
      if (!silent) set({ modelsLoading: true, modelsError: undefined });
      try {
        const res = await bridge.rpc('models.list', { directory, refresh }, { timeoutMs: 75_000 });
        // Ignore stale results if the project directory changed mid-flight.
        const currentDir = (get().project?.directory ?? selectActiveSession(get())?.directory ?? '').trim();
        if (currentDir !== directory) return;
        set({
          providers: res.providers,
          models: res.models,
          defaultModel: res.defaultModel,
          modelsFetchedAt: res.fetchedAt,
          modelsLoading: false,
          modelsError: undefined,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        set({ modelsLoading: false, modelsError: message });
        if (!silent) pushToast('error', `Gagal memuat daftar model: ${message}`);
      }
    },

    async refreshAgents(directory, force = false) {
      const state = get();
      const dir = (directory ?? state.project?.directory ?? selectActiveSession(state)?.directory ?? '').trim();
      if (!dir) return;
      if (!bridge || bridge.getLinkState() !== 'connected') return;
      if (!force && dir === lastAgentsDir && state.agents.length > 0) return;
      set({ agentsLoading: true });
      try {
        const res = await bridge.rpc('agent.list', { directory: dir }, { timeoutMs: 30_000 });
        const currentDir = (get().project?.directory ?? selectActiveSession(get())?.directory ?? '').trim();
        if (currentDir !== dir) return;
        lastAgentsDir = dir;
        set({ agents: res.agents, agentsLoading: false });
      } catch {
        set({ agentsLoading: false });
      }
    },

    async switchAgent(agent) {
      const nextAgent = agent.trim();
      const session = active();
      if (!session || !nextAgent || session.agent === nextAgent) return;
      if (get().picking) get().finishPicking();
      if (session.status === 'running') {
        pushToast('warning', 'Tunggu proses selesai sebelum mengganti mode.');
        return;
      }
      try {
        let applied = nextAgent;
        if (session.opencodeSessionId && !session.opencodeMissing && bridge?.getLinkState() === 'connected') {
          try {
            const res = await bridge.rpc(
              'agent.switch',
              { sessionId: session.opencodeSessionId, agent: nextAgent },
              { timeoutMs: 20_000 },
            );
            applied = res.agent || nextAgent;
          } catch (err) {
            if (err instanceof BridgeRpcError && err.code === 'session_not_found') {
              patchSession(session.id, (s) => ({ ...s, opencodeMissing: true }), { persist: true });
              pushToast(
                'warning',
                'Sesi OpenCode tidak ditemukan. Mode disimpan lokal dan dipakai setelah melanjutkan dengan ringkasan.',
              );
            } else {
              throw err;
            }
          }
        }
        patchSession(session.id, (s) => ({ ...s, agent: applied, updatedAt: Date.now() }), { persist: true });
        const label = applied === 'plan' ? 'Plan' : applied === 'build' ? 'Build' : applied;
        if (applied !== nextAgent) {
          pushToast('warning', `OpenCode memakai mode ${label}, bukan ${nextAgent}.`);
        }
        if (get().activeSessionId === session.id && get().timeline.length > 0) {
          appendSystemItem(`Mode diubah ke ${label}`, 'info', false);
        } else {
          pushToast('success', `Mode ${label} aktif.`);
        }
      } catch (err) {
        if (err instanceof BridgeRpcError && err.code === 'bridge_disconnected') {
          pushToast('error', 'Local Bridge terputus; mode belum diubah.');
        } else {
          pushToast('error', `Gagal mengganti mode: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },

    setModelSelectorOpen(open) {
      set({ modelSelectorOpen: open });
      if (open && get().models.length === 0 && !get().modelsLoading) {
        void get().refreshModels(false, false);
      }
    },

    async newSession() {
      const state = get();
      if (!state.project) {
        await get().detectProject({ silent: true, force: true });
        if (!get().project) {
          pushToast('info', 'Buka halaman project lokal di tab aktif, lalu coba lagi.');
        }
        // A successful lookup already creates or switches to a session for that project.
        return;
      }
      await flushTimeline();
      resyncTicket += 1;
      createLocalSession(state.project);
    },

    async selectSession(id) {
      if (!get().sessions[id] || id === get().activeSessionId) return;
      await flushTimeline();
      resyncTicket += 1;
      const previousId = get().activeSessionId;
      const target = get().sessions[id];
      if (!target) return;
      set({
        activeSessionId: id,
        timeline: [],
        timelineLoadedFor: null,
        timelineLoading: true,
        pendingPermissions: [],
        pendingForms: [],
        syncing: false,
        modelSelectorOpen: false,
      });
      if (previousId) syncProcessingOverlay(previousId);
      if (localStore) void localStore.set(STORAGE_KEYS.activeSessionId, id).catch(() => undefined);
      const items = (await timelineStore?.load(id)) ?? [];
      if (get().activeSessionId !== id) return;
      set({ timeline: items, timelineLoadedFor: id, timelineLoading: false });
      syncProcessingOverlay(id);
      scheduleContextUsage(id);

      if (!sameDirectory(get().project?.directory, target.directory)) {
        await refreshProjectForDirectory(target.directory);
      }
      void get().resyncActiveSession('session-selected');
    },

    async renameSession(id, title) {
      const clean = title.trim().slice(0, 120);
      const session = get().sessions[id];
      if (!session || !clean || clean === session.title) return;
      patchSession(id, (s) => renameSessionRecord(s, clean), { persist: true });
      if (session.opencodeSessionId && !session.opencodeMissing && bridge?.getLinkState() === 'connected') {
        try {
          await bridge.rpc('session.rename', { sessionId: session.opencodeSessionId, title: clean });
        } catch (err) {
          if (err instanceof BridgeRpcError && err.code === 'session_not_found') {
            patchSession(id, (s) => ({ ...s, opencodeMissing: true }), { persist: true });
          } else {
            pushToast('warning', 'Judul disimpan lokal, tetapi gagal disinkronkan ke OpenCode.');
          }
        }
      }
    },

    async deleteSession(id) {
      const session = get().sessions[id];
      if (!session) return;
      // Local-only delete: the OpenCode session is intentionally left untouched.
      const wasActive = get().activeSessionId === id;
      if (wasActive) await flushTimeline();
      resyncTicket += 1;
      await timelineStore?.remove(id).catch(() => undefined);
      const remaining = { ...get().sessions };
      delete remaining[id];
      hideProcessingOverlay(id);
      const nextActiveId = wasActive ? (sortSessions(Object.values(remaining))[0]?.id ?? null) : get().activeSessionId;
      set({ sessions: remaining, activeSessionId: nextActiveId });

      if (wasActive) {
        if (nextActiveId) {
          set({ timeline: [], timelineLoadedFor: null, timelineLoading: true, pendingPermissions: [], pendingForms: [], syncing: false, modelSelectorOpen: false });
          const items = (await timelineStore?.load(nextActiveId)) ?? [];
          if (get().activeSessionId === nextActiveId) {
            set({ timeline: items, timelineLoadedFor: nextActiveId, timelineLoading: false });
            scheduleContextUsage(nextActiveId);
          }
          const next = get().sessions[nextActiveId];
          if (next) {
            if (!sameDirectory(get().project?.directory, next.directory)) {
              void refreshProjectForDirectory(next.directory);
            }
            void get().resyncActiveSession('session-selected');
          }
        } else {
          set({ timeline: [], timelineLoadedFor: null, pendingPermissions: [], pendingForms: [], syncing: false, timelineLoading: false });
        }
        if (sessionStore) void sessionStore.remove(STORAGE_KEYS.pendingSelection).catch(() => undefined);
      }
      await persistSessions();
    },

    async duplicateSession(id) {
      const source = get().sessions[id];
      if (!source) return;
      if (id === get().activeSessionId) await flushTimeline();
      const sourceTimeline = id === get().activeSessionId ? get().timeline : ((await timelineStore?.load(id)) ?? []);
      let forkedId: string | null = null;
      let localOnlyNote = false;
      if (source.opencodeSessionId && !source.opencodeMissing && bridge?.getLinkState() === 'connected') {
        try {
          const forked = await bridge.rpc('session.fork', { sessionId: source.opencodeSessionId });
          forkedId = forked.id;
        } catch (err) {
          localOnlyNote = true;
          if (err instanceof BridgeRpcError && err.code === 'session_not_found') {
            patchSession(id, (s) => ({ ...s, opencodeMissing: true }), { persist: true });
          }
        }
      }
      const now = Date.now();
      const copy = duplicateSession(source, { opencodeSessionId: forkedId, now });
      copy.status = 'idle';
      copy.needsResync = forkedId !== null;
      copy.updatedAt = now;
      set((s) => ({ sessions: { ...s.sessions, [copy.id]: copy } }));
      // Copy the cached conversation; a resync (when forked) replaces it with OpenCode's truth.
      await timelineStore?.save(copy.id, sourceTimeline).catch(() => undefined);
      await persistSessions();

      // Switch to the duplicate.
      set({
        activeSessionId: copy.id,
        timeline: sourceTimeline,
        timelineLoadedFor: copy.id,
        pendingPermissions: [],
        pendingForms: [],
        syncing: false,
        modelSelectorOpen: false,
      });
      if (localStore) void localStore.set(STORAGE_KEYS.activeSessionId, copy.id).catch(() => undefined);
      if (forkedId) {
        pushToast('success', 'Sesi diduplikat (fork OpenCode).');
        void get().resyncActiveSession('session-duplicated');
      } else {
        pushToast(
          localOnlyNote ? 'warning' : 'info',
          localOnlyNote
            ? 'Fork OpenCode gagal; sesi disalin lokal tanpa sesi OpenCode.'
            : 'Sesi disalin lokal. Sesi OpenCode baru dibuat saat instruksi pertama dikirim.',
        );
      }
    },

    clearSelection() {
      const session = active();
      if (!session) return;
      patchSession(session.id, (s) => ({ ...s, selectedElements: [], updatedAt: Date.now() }), { persist: true });
      syncProcessingOverlay(session.id);
      pendingSelections = [];
      if (sessionStore) void sessionStore.remove(STORAGE_KEYS.pendingSelection).catch(() => undefined);
    },

    removeSelectedElement(identity) {
      const session = active();
      if (!session) return;
      patchSession(
        session.id,
        (s) => ({
          ...s,
          selectedElements: s.selectedElements.filter((item) => elementIdentity(item) !== identity),
          updatedAt: Date.now(),
        }),
        { persist: true },
      );
      syncProcessingOverlay(session.id);
    },

    setPickMulti(multi) {
      set({ pickMulti: multi });
    },

    async startPicking() {
      if (get().picking) return;
      set({ picking: true });
      if (pickTimeout) clearTimeout(pickTimeout);
      pickTimeout = setTimeout(() => {
        pickTimeout = null;
        if (get().picking) {
          set({ picking: false });
          pushToast('info', 'Mode pilih elemen berakhir. Klik "Pilih elemen" kalau mau mencoba lagi.');
        }
      }, 120_000);
      try {
        // Pass the cached active tab so startPicker() reaches
        // permissions.request() synchronously inside this click handler
        // (Firefox drops the user gesture after an awaited API call).
        const res = await startPicker(activeTabTarget, { multi: get().pickMulti });
        if (!res.ok) {
          set({ picking: false });
          if (pickTimeout) {
            clearTimeout(pickTimeout);
            pickTimeout = null;
          }
          pushToast('warning', res.reason);
        }
      } catch (err) {
        set({ picking: false });
        pushToast('error', `Gagal memulai pemilih elemen: ${err instanceof Error ? err.message : String(err)}`);
      }
    },

    finishPicking() {
      if (!get().picking) return;
      set({ picking: false });
      if (pickTimeout) {
        clearTimeout(pickTimeout);
        pickTimeout = null;
      }
      void stopPicker(activeTabTarget);
    },

    async sendPrompt(text, options = {}) {
      const raw = text.trim();
      if (!raw) return false;
      if (get().bridgeLink !== 'connected') {
        pushToast('error', 'Local Bridge belum tersambung. Jalankan `npm run bridge` lalu coba lagi.');
        return false;
      }
      let session = selectActiveSession(get());
      if (!session) {
        if (!get().project) await get().detectProject({ silent: true, force: true });
        session = active();
        if (!session && get().project) {
          await get().newSession();
          session = active();
        }
        if (!session) {
          pushToast('info', 'Buka halaman project lokal di tab aktif, lalu pilih elemen dulu.');
          return false;
        }
      }

      const attachScreenshot =
        options.attachScreenshot === true && session.selectedElements.some((item) => Boolean(item.screenshot));
      const attachments = (options.attachments ?? get().composerAttachments).filter(
        (item) => typeof item?.dataUrl === 'string' && item.dataUrl.startsWith('data:image/'),
      );
      if (attachScreenshot || attachments.length > 0) {
        const effective = selectEffectiveModel(get(), session);
        if (effective.info && !effective.info.capabilities.input.includes('image')) {
          pushToast(
            'warning',
            `Model ${effective.info.name} tidak mendukung input gambar. Nonaktifkan lampiran screenshot/gambar atau pilih model lain.`,
          );
          return false;
        }
      }

      const built = buildPrompt({
        userText: raw,
        session,
        attachScreenshot,
        attachments,
        extraContext: options.extraContext,
      });
      const userItem: UserItem = {
        kind: 'user',
        id: newId('usr'),
        text: raw,
        createdAt: Date.now(),
        state: 'sending',
        ...(Object.keys(built.meta).length ? { meta: built.meta } : {}),
      };
      const wasAutoTitle = session.title === DEFAULT_SESSION_TITLE;
      const nextTitle = wasAutoTitle ? deriveTitle(raw) : session.title;

      set((s) => ({ timeline: [...s.timeline, userItem] }));
      patchSession(
        session.id,
        (s) => ({
          ...s,
          title: nextTitle,
          status: 'running',
          lastMessagePreview: raw.slice(0, 140),
          updatedAt: Date.now(),
        }),
        { persist: true },
      );
      syncProcessingOverlay(session.id);
      scheduleTimelinePersist();

      return deliverPrompt(session.id, userItem.id, built, wasAutoTitle);
    },

    async retryUserItem(itemId) {
      const session = active();
      if (!session) return;
      const item = get().timeline.find((i): i is UserItem => i.kind === 'user' && i.id === itemId);
      if (!item || item.state !== 'failed') return;
      if (session.opencodeMissing) {
        pushToast('info', 'Klik "Lanjutkan dengan ringkasan" untuk membuka sesi OpenCode baru.');
        return;
      }
      if (get().bridgeLink !== 'connected') {
        pushToast('error', 'Local Bridge belum tersambung.');
        return;
      }
      // Move the retried prompt to the end of the timeline as "sending".
      const retried: UserItem = { ...item, state: 'sending', error: undefined, createdAt: Date.now() };
      set((s) => ({ timeline: [...s.timeline.filter((i) => i.id !== itemId), retried] }));
      patchSession(session.id, (s) => ({ ...s, status: 'running', updatedAt: Date.now() }), { persist: true });
      syncProcessingOverlay(session.id);
      scheduleTimelinePersist();
      const built = buildPrompt({
        userText: item.text,
        session,
        attachScreenshot:
          item.meta?.screenshotAttached === true && session.selectedElements.some((item) => Boolean(item.screenshot)),
      });
      await deliverPrompt(session.id, retried.id, built, false);
    },

    async stopGeneration() {
      const session = active();
      if (!session) return;
      if (!session.opencodeSessionId) {
        patchSession(session.id, (s) => ({ ...s, status: 'idle' }), { persist: true });
        syncProcessingOverlay(session.id);
        return;
      }
      try {
        const res = await requireBridge().rpc('session.interrupt', { sessionId: session.opencodeSessionId }, { timeoutMs: 15_000 });
        if (!res.ok) pushToast('info', 'Tidak ada eksekusi yang bisa dihentikan.');
      } catch (err) {
        if (err instanceof BridgeRpcError && err.code === 'session_not_found') {
          patchSession(session.id, (s) => ({ ...s, status: 'idle', opencodeMissing: true }), { persist: true });
        } else {
          pushToast('error', `Gagal menghentikan eksekusi: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },

    async selectModel(ref) {
      const session = active();
      if (!session) return;
      const info = get().models.find((m) => m.providerID === ref.providerID && m.modelID === ref.id);
      if (info && (!info.enabled || info.status === 'deprecated')) {
        pushToast('warning', `${info.name} sedang tidak tersedia di OpenCode.`);
        return;
      }
      if (modelRefEquals(session.model, ref)) {
        set({ modelSelectorOpen: false });
        return;
      }
      const applied = normalizeRef(ref);
      try {
        let verified: ModelRef = applied;
        if (session.opencodeSessionId && bridge?.getLinkState() === 'connected') {
          const res = await bridge.rpc('session.switchModel', { sessionId: session.opencodeSessionId, model: applied }, { timeoutMs: 30_000 });
          verified = normalizeRef(res.model ?? applied);
          if (!modelRefEquals(verified, applied)) {
            pushToast('warning', `OpenCode menerapkan model ${formatModelRefShort(verified)}, bukan ${formatModelRefShort(applied)}.`);
          }
        }
        patchSession(session.id, (s) => ({ ...s, model: verified, updatedAt: Date.now() }), { persist: true });
        scheduleContextUsage(session.id);
        const prefs = get().preferences;
        if (!modelRefEquals(prefs.lastUsedModel, verified)) {
          const next = { ...prefs, lastUsedModel: verified };
          set({ preferences: next });
          void persistPreferences(next);
        }
        if (get().timeline.length > 0) {
          appendSystemItem(`Model diganti ke ${formatModelRefShort(verified)}`, 'info', false);
        }
        set({ modelSelectorOpen: false });
        if (info && !info.capabilities.tools) {
          pushToast('warning', `${info.name} tidak mendukung tool calling; agent mungkin tidak bisa mengubah file.`);
        } else {
          pushToast('success', `Model aktif: ${formatModelRefShort(verified)}`);
        }
      } catch (err) {
        if (err instanceof BridgeRpcError && err.code === 'session_not_found') {
          patchSession(session.id, (s) => ({ ...s, opencodeMissing: true }), { persist: true });
          pushToast('warning', 'Sesi OpenCode tidak ditemukan. Model bisa diganti setelah melanjutkan dengan ringkasan.');
        } else if (err instanceof BridgeRpcError && err.code === 'model_unavailable') {
          pushToast('warning', 'Model tersebut tidak tersedia di OpenCode.');
        } else {
          pushToast('error', `Gagal mengganti model: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },

    setProjectDefaultModel(ref) {
      const project = get().project;
      if (!project) return;
      const prefs = get().preferences;
      const defaults = { ...prefs.projectDefaults };
      if (ref) defaults[project.id] = normalizeRef(ref);
      else delete defaults[project.id];
      const next: ModelPreferences = { ...prefs, projectDefaults: defaults };
      set({ preferences: next });
      void persistPreferences(next);
      pushToast('success', ref ? `Model default project: ${formatModelRefShort(ref)}` : 'Default model project dihapus.');
    },

    async replyPermission(requestId, decision) {
      const session = active();
      if (!session?.opencodeSessionId) return;
      try {
        await requireBridge().rpc('permission.reply', {
          sessionId: session.opencodeSessionId,
          requestId,
          decision,
        });
        set((s) => ({ pendingPermissions: s.pendingPermissions.filter((p) => p.id !== requestId) }));
        pushToast('success', decision === 'reject' ? 'Permintaan izin ditolak.' : 'Izin diberikan ke OpenCode.');
      } catch (err) {
        pushToast('error', `Gagal membalas permintaan izin: ${err instanceof Error ? err.message : String(err)}`);
      }
    },

    async replyForm(formId, answer) {
      const session = active();
      if (!session?.opencodeSessionId) return;
      const opencodeId = session.opencodeSessionId;
      try {
        await requireBridge().rpc('form.reply', { sessionId: opencodeId, formId, answer }, { timeoutMs: 20_000 });
        set((s) => ({ pendingForms: s.pendingForms.filter((form) => form.id !== formId) }));
      } catch (err) {
        if (err instanceof BridgeRpcError && err.code === 'session_not_found') {
          patchSession(session.id, (s) => ({ ...s, opencodeMissing: true }), { persist: true });
          set({ pendingForms: [] });
          pushToast('warning', 'Sesi OpenCode tidak ditemukan. Jawaban tidak terkirim.');
          return;
        }
        pushToast('error', `Gagal mengirim jawaban: ${err instanceof Error ? err.message : String(err)}`);
      }
    },

    async cancelForm(formId, message) {
      const session = active();
      if (!session?.opencodeSessionId) return;
      const opencodeId = session.opencodeSessionId;
      try {
        await requireBridge().rpc(
          'form.cancel',
          {
            sessionId: opencodeId,
            formId,
            ...(message ? { message } : {}),
          },
          { timeoutMs: 20_000 },
        );
        set((s) => ({ pendingForms: s.pendingForms.filter((form) => form.id !== formId) }));
      } catch (err) {
        pushToast('error', `Gagal melewati pertanyaan: ${err instanceof Error ? err.message : String(err)}`);
      }
    },

    async acceptHandoff() {
      const session = active();
      if (!session || !session.opencodeMissing) return;
      const summary = buildHandoffSummary(session, get().timeline);
      const note = 'Sesi OpenCode sebelumnya tidak tersedia. Percakapan berikutnya akan dibuka di sesi OpenCode baru dengan ringkasan konteks ini.';
      patchSession(
        session.id,
        (s) => ({
          ...s,
          opencodeSessionId: null,
          opencodeMissing: false,
          handoffSummary: summary,
          // The new OpenCode session has no history: send element context again.
          lastSentElementFingerprint: null,
          needsResync: false,
          status: 'idle',
          contextUsage: undefined,
          updatedAt: Date.now(),
        }),
        { persist: true },
      );
      syncProcessingOverlay(session.id);
      appendSystemItem(note, 'info', true);
      void persistActiveTimelineNow();
      pushToast('success', 'Ringkasan konteks disimpan. Instruksi berikutnya membuka sesi OpenCode baru.');
    },

    async resyncActiveSession(reason = 'manual') {
      await resyncActiveSessionNow(reason);
    },

    reconnectBridge() {
      if (!bridge) return;
      const { bridgeUrl, token } = get().settings;
      if (!bridgeUrl.trim() || !token.trim()) {
        set({ settingsOpen: true });
        return;
      }
      bridge.configure(bridgeUrl, token);
      bridge.reconnectNow();
    },

    setComposerDraft(text) {
      set({ composerDraft: text });
    },

    addComposerAttachments(items) {
      const clean = items.filter(
        (item): item is ComposerAttachment =>
          Boolean(item) && typeof item.id === 'string' && typeof item.dataUrl === 'string' && item.dataUrl.startsWith('data:image/'),
      );
      if (!clean.length) return;
      set((s) => {
        const seen = new Set(s.composerAttachments.map((item) => item.id));
        return {
          composerAttachments: [...s.composerAttachments, ...clean.filter((item) => !seen.has(item.id))],
        };
      });
    },

    removeComposerAttachment(id) {
      set((s) => ({ composerAttachments: s.composerAttachments.filter((item) => item.id !== id) }));
    },

    clearComposerAttachments() {
      set({ composerAttachments: [] });
    },

    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    pushToast,
  };

  return { ...INITIAL_STATE, ...actions };
});

function normalizeRef(ref: ModelRef): ModelRef {
  return ref.variant
    ? { providerID: ref.providerID, id: ref.id, variant: ref.variant }
    : { providerID: ref.providerID, id: ref.id };
}
