import { pickerMain } from '../content/picker';
import type { PendingSelection, SelectedElement } from './types';

export type StartPickerResult = { ok: true; tabId: number } | { ok: false; reason: string };

function isInspectableUrl(url: string | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url) || /^http:\/\/localhost/i.test(url);
}

export async function startPicker(): Promise<StartPickerResult> {
  let tab: chrome.tabs.Tab | undefined;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    return { ok: false, reason: 'Tidak dapat membaca tab aktif.' };
  }
  if (!tab?.id) return { ok: false, reason: 'Tidak ada tab aktif.' };
  if (!isInspectableUrl(tab.url)) {
    return { ok: false, reason: 'Halaman browser internal (chrome://, ekstensi, dsb.) tidak bisa diinspeksi.' };
  }

  let originPattern: string;
  try {
    const url = new URL(tab.url);
    originPattern = `${url.protocol}//${url.host}/*`;
  } catch {
    return { ok: false, reason: 'URL tab tidak valid.' };
  }

  try {
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) {
      return { ok: false, reason: 'Izin akses ke situs ini diperlukan untuk memilih elemen.' };
    }
  } catch {
    return { ok: false, reason: 'Tidak bisa meminta izin akses situs ini.' };
  }

  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pickerMain });
    return { ok: true, tabId: tab.id };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Halaman ini tidak dapat diinspeksi: ${detail}` };
  }
}

/**
 * Crop the captured tab screenshot down to the selected element so the sidebar
 * gets a small thumbnail. Returns null when capture is not permitted (e.g. the
 * extension only has access to localhost pages) — the UI shows a placeholder.
 */
export async function captureSelectionThumbnail(selection: PendingSelection): Promise<string | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.windowId) return null;
    const full = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 72 });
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
