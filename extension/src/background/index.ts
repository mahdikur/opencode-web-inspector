/**
 * Background entry point (Chrome service worker / Firefox event page).
 *
 * - Chrome: opens the Side Panel from the toolbar icon.
 * - Firefox: toggles the `sidebar_action` panel from the toolbar icon.
 * - Relays element selections from the page picker to the sidebar.
 * - Keeps the in-page "processing" highlight alive while OpenCode is working
 *   on an element — even when the page reloads mid-run.
 */

import { processOverlayMain, type ProcessOverlayPayload, type ProcessOverlayTarget } from '../content/processOverlay';
import { ext } from '../core/browserApi';

const PENDING_SELECTION_KEY = 'inspector.pendingSelection';
const OVERLAYS_KEY = 'inspector.processingOverlays';

async function configurePanelBehavior(): Promise<void> {
  // Chrome only: Firefox does not expose `sidePanel`, and `sidebarAction`
  // panels are toggled from the action click handler below.
  const sidePanel = ext.sidePanel;
  if (!sidePanel?.setPanelBehavior) return;
  try {
    // `openPanelOnActionClick` — NOT `openPanelOnActionIconClick` (that name does not exist).
    await sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn('[OpenCode Inspector] Gagal mengatur perilaku side panel:', err);
  }
}

const sidebarAction = ext.sidebarAction;
if (sidebarAction) {
  // Firefox requires sidebarAction calls from a user input handler; the
  // toolbar action's onClicked event is one. toggle() opens and closes it.
  ext.action.onClicked.addListener(() => {
    void sidebarAction.toggle().catch((err) => {
      console.warn('[OpenCode Inspector] Gagal membuka sidebar:', err);
    });
  });
}

ext.runtime.onInstalled.addListener(() => {
  void configurePanelBehavior();
  void ext.storage.session.remove(OVERLAYS_KEY).catch(() => undefined);
});

ext.runtime.onStartup.addListener(() => {
  void configurePanelBehavior();
});

void configurePanelBehavior();

/* ------------------------------ Selection ------------------------------ */

interface SelectionMessage {
  type: 'inspector:selection';
  selection: Record<string, unknown> & { rect?: { width: number; height: number } };
  /** True when the pick was added to an existing multi-selection. */
  append?: boolean;
}

interface PickerLifecycleMessage {
  type: 'inspector:picker-cancelled' | 'inspector:picker-started' | 'inspector:picker-finished';
}

/* --------------------------- Processing overlay ------------------------ */

interface StoredOverlay {
  sessionId: string;
  tabId: number;
  targets: ProcessOverlayTarget[];
  label: string;
  pageUrl: string;
  startedAt: number;
  updatedAt: number;
}

interface OverlayShowMessage {
  type: 'inspector:overlay-show';
  entry: {
    sessionId: string;
    tabId?: number | null;
    pageUrl?: string;
    targets?: ProcessOverlayTarget[];
    /** Legacy single-target payload. */
    selector?: string;
    shadowPath?: string[];
    label: string;
    startedAt: number;
  };
}

interface OverlayHideMessage {
  type: 'inspector:overlay-hide';
  sessionId: string;
}

type OverlayMessage = OverlayShowMessage | OverlayHideMessage;

function isOverlayMessage(message: unknown): message is OverlayMessage {
  if (!message || typeof message !== 'object') return false;
  const type = (message as { type?: unknown }).type;
  return type === 'inspector:overlay-show' || type === 'inspector:overlay-hide';
}

async function readOverlays(): Promise<Record<string, StoredOverlay>> {
  try {
    const stored = await ext.storage.session.get(OVERLAYS_KEY);
    const value = stored[OVERLAYS_KEY];
    return value && typeof value === 'object' ? (value as Record<string, StoredOverlay>) : {};
  } catch {
    return {};
  }
}

async function writeOverlays(overlays: Record<string, StoredOverlay>): Promise<void> {
  try {
    await ext.storage.session.set({ [OVERLAYS_KEY]: overlays });
  } catch {
    /* storage.session unavailable: overlay still works for this run */
  }
}

// Serialize read-modify-write cycles so concurrent show/hide messages cannot drop entries.
let overlayQueue: Promise<unknown> = Promise.resolve();
function enqueueOverlay<T>(task: () => Promise<T>): Promise<T> {
  const run = overlayQueue.then(task, task);
  overlayQueue = run.catch(() => undefined);
  return run;
}

function normalizeUrl(url: string): string {
  return url.split('#')[0] ?? url;
}

async function resolveTargetTab(tabId: number | null | undefined, pageUrl: string): Promise<number | null> {
  if (typeof tabId === 'number') {
    try {
      const tab = await ext.tabs.get(tabId);
      if (tab) return tabId;
    } catch {
      /* tab is gone; fall back to a URL match */
    }
  }
  if (!pageUrl) return null;
  try {
    const wanted = normalizeUrl(pageUrl);
    const tabs = await ext.tabs.query({});
    const match = tabs.find((tab) => tab.url && normalizeUrl(tab.url) === wanted);
    return match?.id ?? null;
  } catch {
    return null;
  }
}

function latestForTab(overlays: Record<string, StoredOverlay>, tabId: number): StoredOverlay | null {
  let latest: StoredOverlay | null = null;
  for (const entry of Object.values(overlays)) {
    if (entry.tabId !== tabId) continue;
    if (!latest || entry.updatedAt >= latest.updatedAt) latest = entry;
  }
  return latest;
}

function toPayload(entry: StoredOverlay): ProcessOverlayPayload {
  return { targets: entry.targets, label: entry.label };
}

async function injectOverlay(tabId: number, payload: ProcessOverlayPayload): Promise<boolean> {
  try {
    await ext.scripting.executeScript({ target: { tabId }, func: processOverlayMain, args: [payload] });
    return true;
  } catch {
    // No host permission for this tab (for example after the user revoked it).
    return false;
  }
}

async function pushOverlayToTab(tabId: number, payload: ProcessOverlayPayload | null): Promise<void> {
  try {
    await ext.tabs.sendMessage(tabId, { type: 'inspector:process-overlay', payload });
  } catch {
    // The tab has no listener (never injected or reloaded): inject the current state directly.
    if (payload) await injectOverlay(tabId, payload);
  }
}

async function handleOverlayMessage(message: OverlayMessage): Promise<unknown> {
  if (message.type === 'inspector:overlay-show') {
    const incoming = message.entry;
    if (!incoming || typeof incoming.sessionId !== 'string') return { ok: false };
    const targets: ProcessOverlayTarget[] = Array.isArray(incoming.targets)
      ? incoming.targets
          .filter((target) => target && typeof target.selector === 'string' && target.selector)
          .map((target) => ({
            selector: target.selector,
            ...(Array.isArray(target.shadowPath) && target.shadowPath.length > 1
              ? { shadowPath: target.shadowPath.filter((part): part is string => typeof part === 'string') }
              : {}),
          }))
      : typeof incoming.selector === 'string' && incoming.selector
        ? [
            {
              selector: incoming.selector,
              ...(Array.isArray(incoming.shadowPath) && incoming.shadowPath.length > 1
                ? { shadowPath: incoming.shadowPath.filter((part): part is string => typeof part === 'string') }
                : {}),
            },
          ]
        : [];
    if (!targets.length) return { ok: false };
    return enqueueOverlay(async () => {
      const tabId = await resolveTargetTab(incoming.tabId, incoming.pageUrl ?? '');
      if (tabId === null) return { ok: false };
      const overlays = await readOverlays();
      const previous = overlays[incoming.sessionId];
      const now = Date.now();
      // Only one active processing highlight per tab: a newer prompt/element
      // replaces any stale highlight left by an earlier run or session.
      for (const [id, entry] of Object.entries(overlays)) {
        if (id !== incoming.sessionId && entry.tabId === tabId) delete overlays[id];
      }
      overlays[incoming.sessionId] = {
        sessionId: incoming.sessionId,
        tabId,
        targets,
        label: incoming.label || 'Sedang mengerjakan perubahan',
        pageUrl: incoming.pageUrl ?? '',
        startedAt: previous?.startedAt ?? incoming.startedAt ?? now,
        updatedAt: now,
      };
      await writeOverlays(overlays);
      const latest = latestForTab(overlays, tabId);
      if (latest) await injectOverlay(tabId, toPayload(latest));
      return { ok: true, tabId };
    });
  }

  return enqueueOverlay(async () => {
    const overlays = await readOverlays();
    const removed = overlays[message.sessionId];
    if (!removed) return { ok: true };
    delete overlays[message.sessionId];
    await writeOverlays(overlays);
    const next = latestForTab(overlays, removed.tabId);
    await pushOverlayToTab(removed.tabId, next ? toPayload(next) : null);
    return { ok: true };
  });
}

/* --------------------------- Active tab context ------------------------ */

async function broadcastActiveTab(tabId: number): Promise<void> {
  try {
    const tab = await ext.tabs.get(tabId);
    if (!tab.active || !tab.url || !/^https?:\/\//i.test(tab.url)) return;
    void ext.runtime
      .sendMessage({ type: 'inspector:active-tab', url: tab.url, tabId, windowId: tab.windowId })
      .catch(() => undefined);
  } catch {
    /* tab closed */
  }
}

ext.tabs.onActivated.addListener(({ tabId }) => {
  void broadcastActiveTab(tabId);
});

/* ----------------------------- Message router -------------------------- */

ext.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (isOverlayMessage(message)) {
    void handleOverlayMessage(message)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  const msg = message as SelectionMessage | PickerLifecycleMessage;

  if (msg.type === 'inspector:selection') {
    const providedTabId = typeof msg.selection.tabId === 'number' ? msg.selection.tabId : null;
    const tabId = sender.tab?.id ?? providedTabId;
    const pending = {
      ...msg.selection,
      tabId,
      receivedAt: Date.now(),
    };
    void ext.storage.session.set({ [PENDING_SELECTION_KEY]: pending }).catch(() => undefined);
    // Broadcast to open side panels/sidebars. Their listener ignores direct tab messages
    // (sender.tab set), so this rebroadcast is the single path they handle.
    void ext.runtime
      .sendMessage({ type: 'inspector:selection', selection: pending, ...(msg.append === true ? { append: true } : {}) })
      .catch(() => undefined);
    sendResponse({ ok: true });
    return;
  }

  if (
    msg.type === 'inspector:picker-cancelled' ||
    msg.type === 'inspector:picker-started' ||
    msg.type === 'inspector:picker-finished'
  ) {
    void ext.runtime.sendMessage({ type: msg.type }).catch(() => undefined);
    sendResponse({ ok: true });
    return;
  }
});

/* ------------------------------- Tab events ---------------------------- */

ext.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    try {
      const stored = await ext.storage.session.get(PENDING_SELECTION_KEY);
      const pending = stored[PENDING_SELECTION_KEY] as { tabId?: number | null } | undefined;
      if (pending && pending.tabId === tabId) {
        await ext.storage.session.remove(PENDING_SELECTION_KEY);
      }
    } catch {
      /* storage.session may be unavailable in rare cases; ignore */
    }
  })();

  void enqueueOverlay(async () => {
    const overlays = await readOverlays();
    let changed = false;
    for (const [sessionId, entry] of Object.entries(overlays)) {
      if (entry.tabId === tabId) {
        delete overlays[sessionId];
        changed = true;
      }
    }
    if (changed) await writeOverlays(overlays);
  });
});

ext.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    void (async () => {
      try {
        const stored = await ext.storage.session.get(PENDING_SELECTION_KEY);
        const pending = stored[PENDING_SELECTION_KEY] as { tabId?: number | null } | undefined;
        // A page navigation invalidates the selection from that tab.
        if (pending && pending.tabId === tabId) {
          await ext.storage.session.remove(PENDING_SELECTION_KEY);
        }
      } catch {
        /* ignore */
      }
    })();
  }

  // Re-attach the processing highlight after a reload or navigation completes.
  if (changeInfo.status === 'complete') {
    void enqueueOverlay(async () => {
      const overlays = await readOverlays();
      const entry = latestForTab(overlays, tabId);
      if (entry) await injectOverlay(tabId, toPayload(entry));
    });
  }

  // Let the sidebar follow the active page so project detection stays current.
  if (changeInfo.status === 'complete' || changeInfo.url) {
    void broadcastActiveTab(tabId);
  }
});
