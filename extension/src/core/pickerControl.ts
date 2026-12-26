import { pickerMain, pickerStopMain } from '../content/picker';
import { ext } from './browserApi';
import type { PendingSelection, SelectedElement } from './types';

export type StartPickerResult = { ok: true; tabId: number } | { ok: false; reason: string };

/** Cached active-tab info passed in from the UI click handler (keeps the Firefox user gesture). */
export interface PickerTabTarget {
  tabId?: number | null;
  url?: string | null;
}

export interface StartPickerOptions {
  /** Keep the picker active after a pick so several elements can be added. */
  multi?: boolean;
}

function isInspectableUrl(url: string | undefined | null): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url);
}

/**
 * Match pattern for a page URL. Ports are intentionally dropped: WebExtension
 * match patterns ignore ports, and Firefox rejects them in some permission
 * APIs. E.g. `http://localhost:5173/app` -> `http://localhost/*`.
 */
export function originPatternForUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return null;
  }
}

export async function startPicker(
  target?: PickerTabTarget | null,
  options: StartPickerOptions = {},
): Promise<StartPickerResult> {
  let tabId: number | null = typeof target?.tabId === 'number' ? target.tabId : null;
  let tabUrl: string | null = typeof target?.url === 'string' ? target.url : null;

  // Only query the active tab when the caller has no cached target. Doing this
  // before permissions.request() would consume Firefox's user-gesture context.
  if (tabId === null || !tabUrl) {
    try {
      const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id ?? null;
      tabUrl = tab?.url ?? null;
    } catch {
      return { ok: false, reason: 'Tidak dapat membaca tab aktif.' };
    }
  }
  if (tabId === null) return { ok: false, reason: 'Tidak ada tab aktif.' };
  if (!isInspectableUrl(tabUrl)) {
    return {
      ok: false,
      reason: 'Halaman browser internal (chrome://, about:, ekstensi, dsb.) tidak bisa diinspeksi.',
    };
  }

  const originPattern = originPatternForUrl(tabUrl);
  if (!originPattern) {
    return { ok: false, reason: 'URL tab tidak valid.' };
  }

  // Must stay the first awaited call for a cached target: Firefox only allows
  // permissions.request() directly inside a user input handler.
  try {
    const granted = await ext.permissions.request({ origins: [originPattern] });
    if (!granted) {
      return { ok: false, reason: 'Izin akses ke situs ini diperlukan untuk memilih elemen.' };
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Tidak bisa meminta izin akses situs ini: ${detail}` };
  }

  try {
    await ext.scripting.executeScript({
      target: { tabId },
      func: pickerMain,
      args: [{ multi: options.multi === true }],
    });
    return { ok: true, tabId };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Halaman ini tidak dapat diinspeksi: ${detail}` };
  }
}

/** Remove the in-page picker UI without adding a selection (e.g. pressing "Selesai" in the panel). */
export async function stopPicker(target?: PickerTabTarget | null): Promise<void> {
  try {
    let tabId = typeof target?.tabId === 'number' ? target.tabId : null;
    if (tabId === null) {
      const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id ?? null;
    }
    if (tabId === null) return;
    await ext.scripting.executeScript({ target: { tabId }, func: pickerStopMain });
  } catch {
    /* tab closed or no permission: picker cleans itself on navigation */
  }
}

/**
 * Crop the captured tab screenshot down to the selected element so the sidebar
 * gets a small thumbnail. Returns null when capture is not permitted (e.g. the
 * extension only has access to localhost pages) — the UI shows a placeholder.
 */
export async function captureSelectionThumbnail(selection: PendingSelection): Promise<string | null> {
  try {
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab?.windowId) return null;
    const full = await ext.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 72 });
    if (!full) return null;

    const bitmap = await createImageBitmap(await (await fetch(full)).blob());
    try {
      const viewport = selection.viewport;
      const viewportWidth = viewport?.width || bitmap.width;
      const scale = bitmap.width / Math.max(1, viewportWidth);
      const rect = selection.rect;
      const pad = 4 * scale;
      const sx = Math.max(0, Math.round(rect.x * scale - pad));
      const sy = Math.max(0, Math.round(rect.y * scale - pad));
      const sw = Math.min(bitmap.width - sx, Math.max(8, Math.round(rect.width * scale + pad * 2)));
      const sh = Math.min(bitmap.height - sy, Math.max(8, Math.round(rect.height * scale + pad * 2)));
      if (sw <= 0 || sh <= 0) return null;

      const targetMax = 260;
      const ratio = Math.min(1, targetMax / Math.max(sw, sh));
      const cw = Math.max(1, Math.round(sw * ratio));
      const ch = Math.max(1, Math.round(sh * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, cw, ch);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
      return dataUrl.length > 400_000 ? canvas.toDataURL('image/jpeg', 0.55) : dataUrl;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/** Parse a pending selection from storage / runtime messages defensively. */
export function normalizeSelection(input: unknown): PendingSelection | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.selector !== 'string' || typeof raw.tag !== 'string') return null;
  const rectRaw = (raw.rect ?? {}) as Record<string, unknown>;
  const rect = {
    x: Number(rectRaw.x) || 0,
    y: Number(rectRaw.y) || 0,
    width: Math.max(0, Number(rectRaw.width) || 0),
    height: Math.max(0, Number(rectRaw.height) || 0),
  };
  const viewportRaw = raw.viewport as Record<string, unknown> | undefined;
  const viewport = viewportRaw
    ? {
        width: Math.max(0, Number(viewportRaw.width) || 0),
        height: Math.max(0, Number(viewportRaw.height) || 0),
        dpr: Math.max(0.1, Number(viewportRaw.dpr) || 1),
      }
    : undefined;

  const selection: PendingSelection = {
    tag: raw.tag,
    id: typeof raw.id === 'string' && raw.id ? raw.id : null,
    classes: Array.isArray(raw.classes) ? raw.classes.filter((c): c is string => typeof c === 'string') : [],
    selector: raw.selector,
    ...(Array.isArray(raw.shadowPath)
      ? (() => {
          const parts = raw.shadowPath.filter((part): part is string => typeof part === 'string' && part.length > 0);
          return parts.length > 1 ? { shadowPath: parts } : {};
        })()
      : {}),
    textPreview: typeof raw.textPreview === 'string' ? raw.textPreview : '',
    attributes:
      raw.attributes && typeof raw.attributes === 'object'
        ? Object.fromEntries(
            Object.entries(raw.attributes as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          )
        : {},
    rect,
    viewport,
    pageUrl: typeof raw.pageUrl === 'string' ? raw.pageUrl : '',
    pageTitle: typeof raw.pageTitle === 'string' ? raw.pageTitle : '',
    screenshot: typeof raw.screenshot === 'string' && raw.screenshot.startsWith('data:image/') ? raw.screenshot : null,
    component:
      raw.component && typeof raw.component === 'object'
        ? (() => {
            const comp = raw.component as Record<string, unknown>;
            if (typeof comp.name !== 'string') return null;
            return {
              name: comp.name,
              sourceFile: typeof comp.sourceFile === 'string' ? comp.sourceFile : undefined,
              line: typeof comp.line === 'number' ? comp.line : undefined,
            };
          })()
        : null,
    capturedAt: typeof raw.capturedAt === 'number' ? raw.capturedAt : Date.now(),
  };
  if (typeof raw.tabId === 'number') selection.tabId = raw.tabId;
  else if (raw.tabId === null) selection.tabId = null;
  if (typeof raw.receivedAt === 'number') selection.receivedAt = raw.receivedAt;
  return selection;
}

/** Strip transient fields before storing the selection on a session. */
export function toSessionElement(selection: PendingSelection): SelectedElement {
  const { receivedAt: _receivedAt, ...rest } = selection;
  return rest;
}
