/**
 * Service worker: opens the side panel from the toolbar icon, relays element
 * selections from the page picker to the side panel, and keeps the in-page
 * "processing" highlight alive while OpenCode is working on an element — even
 * when the page reloads mid-run.
 */

import { processOverlayMain, type ProcessOverlayPayload } from '../content/processOverlay';

const PENDING_SELECTION_KEY = 'inspector.pendingSelection';
const OVERLAYS_KEY = 'inspector.processingOverlays';

async function configurePanelBehavior(): Promise<void> {
  try {
    // `openPanelOnActionClick` — NOT `openPanelOnActionIconClick` (that name does not exist).
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn('[OpenCode Inspector] Gagal mengatur perilaku side panel:', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void configurePanelBehavior();
  void chrome.storage.session.remove(OVERLAYS_KEY).catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  void configurePanelBehavior();
});

void configurePanelBehavior();

/* ------------------------------ Selection ------------------------------ */

interface SelectionMessage {
  type: 'inspector:selection';
  selection: Record<string, unknown> & { rect?: { width: number; height: number } };
}

interface PickerLifecycleMessage {
  type: 'inspector:picker-cancelled' | 'inspector:picker-started';
}

/* --------------------------- Processing overlay ------------------------ */

interface StoredOverlay {
  sessionId: string;
  tabId: number;
  selector: string;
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
    selector: string;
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
    const stored = await chrome.storage.session.get(OVERLAYS_KEY);
    const value = stored[OVERLAYS_KEY];
    return value && typeof value === 'object' ? (value as Record<string, StoredOverlay>) : {};
  } catch {
    return {};
  }
}

async function writeOverlays(overlays: Record<string, StoredOverlay>): Promise<void> {
  try {
    await chrome.storage.session.set({ [OVERLAYS_KEY]: overlays });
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
      const tab = await chrome.tabs.get(tabId);
      if (tab) return tabId;
    } catch {
      /* tab is gone; fall back to a URL match */
    }
  }
  if (!pageUrl) return null;
  try {
    const wanted = normalizeUrl(pageUrl);
    const tabs = await chrome.tabs.query({});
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
  return { selector: entry.selector, label: entry.label };
}

async function injectOverlay(tabId: number, payload: ProcessOverlayPayload): Promise<boolean> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: processOverlayMain, args: [payload] });
    return true;
  } catch {
    // No host permission for this tab (for example after the user revoked it).
    return false;
  }
}

async function pushOverlayToTab(tabId: number, payload: ProcessOverlayPayload | null): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'inspector:process-overlay', payload });
  } catch {
    // The tab has no listener (never injected or reloaded): inject the current state directly.
    if (payload) await injectOverlay(tabId, payload);
  }
}

async function handleOverlayMessage(message: OverlayMessage): Promise<unknown> {
  if (message.type === 'inspector:overlay-show') {
    const incoming = message.entry;
    if (!incoming || typeof incoming.sessionId !== 'string' || !incoming.selector) return { ok: false };
    return enqueueOverlay(async () => {
      const tabId = await resolveTargetTab(incoming.tabId, incoming.pageUrl ?? '');
      if (tabId === null) return { ok: false };
      const overlays = await readOverlays();
      const previous = overlays[incoming.sessionId];
      const now = Date.now();
      overlays[incoming.sessionId] = {
        sessionId: incoming.sessionId,
        tabId,
        selector: incoming.selector,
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
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || !tab.url || !/^https?:\/\//i.test(tab.url)) return;
    chrome.runtime.sendMessage({ type: 'inspector:active-tab', url: tab.url, tabId }).catch(() => undefined);
  } catch {
    /* tab closed */
  }
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void broadcastActiveTab(tabId);
});

/* ----------------------------- Message router -------------------------- */

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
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
    void chrome.storage.session.set({ [PENDING_SELECTION_KEY]: pending }).catch(() => undefined);
    // Broadcast to open side panels. Their listener ignores direct tab messages (sender.tab set),
    // so this rebroadcast is the single path they handle.
    chrome.runtime.sendMessage({ type: 'inspector:selection', selection: pending }).catch(() => undefined);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'inspector:picker-cancelled') {
    chrome.runtime.sendMessage({ type: 'inspector:picker-cancelled' }).catch(() => undefined);
    sendResponse({ ok: true });
  }
});

/* ------------------------------- Tab events ---------------------------- */

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    try {
      const stored = await chrome.storage.session.get(PENDING_SELECTION_KEY);
      const pending = stored[PENDING_SELECTION_KEY] as { tabId?: number | null } | undefined;
      if (pending && pending.tabId === tabId) {
        await chrome.storage.session.remove(PENDING_SELECTION_KEY);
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

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    void (async () => {
      try {
        const stored = await chrome.storage.session.get(PENDING_SELECTION_KEY);
        const pending = stored[PENDING_SELECTION_KEY] as { tabId?: number | null } | undefined;
        // A page navigation invalidates the selection from that tab.
        if (pending && pending.tabId === tabId) {
          await chrome.storage.session.remove(PENDING_SELECTION_KEY);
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

  // Let the side panel follow the active page so project detection stays current.
  if (changeInfo.status === 'complete' || changeInfo.url) {
    void broadcastActiveTab(tabId);
  }
});
