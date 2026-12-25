/**
 * Minimal built-in element picker. This function is injected into the page via
 * the scripting API's executeScript({ func: pickerMain }), so it MUST stay
 * fully self-contained (no imports or references to outer scope).
 *
 * It is a stand-in for the full visual inspector: it only picks an element and
 * reports tag/id/classes/selector/rect. A richer inspector can later replace it
 * behind the same `inspector:selection` runtime message contract.
 */
export function pickerMain(): void {
  const w = window as unknown as { __opencodeInspectorCleanup?: () => void };
  if (typeof w.__opencodeInspectorCleanup === 'function') {
    try {
      w.__opencodeInspectorCleanup();
    } catch {
      /* ignore */
    }
  }

  const OVERLAY_ID = '__opencode_inspector_overlay__';
  const existing = document.getElementById(OVERLAY_ID);
  if (existing) existing.remove();

  let hovered: Element | null = null;
  let hoveredLabel = '';
  let raf = 0;
  let active = true;

  const host = document.createElement('div');
  host.id = OVERLAY_ID;
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = [
    '.box{position:fixed;display:none;box-sizing:border-box;border:1.5px solid #f0956a;background:rgba(240,149,106,.10);border-radius:5px;box-shadow:0 0 0 1px rgba(0,0,0,.35),0 8px 26px rgba(0,0,0,.25);}',
    '.box::after{content:"";position:absolute;right:-4px;bottom:-4px;width:7px;height:7px;border-radius:50%;background:#f0956a;border:1.5px solid #1b1715;}',
    '.label{position:fixed;display:none;max-width:340px;padding:4px 8px;border-radius:6px;background:#1b1715;color:#f4ede6;font:600 11px/1.35 "Geist Mono Variable",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid rgba(240,149,106,.4);box-shadow:0 4px 16px rgba(0,0,0,.35);}',
    '.hint{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);padding:7px 14px;border-radius:999px;background:rgba(27,23,21,.95);color:#f4ede6;font:500 12px/1.35 "Geist Variable",system-ui,-apple-system,"Segoe UI",sans-serif;border:1px solid rgba(240,149,106,.4);white-space:nowrap;box-shadow:0 10px 30px rgba(0,0,0,.35);}',
    '.hint b{color:#f0a074;font-weight:600;}',
  ].join('\n');

  const box = document.createElement('div');
  box.className = 'box';
  const label = document.createElement('div');
  label.className = 'label';
  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.innerHTML = 'Klik elemen di halaman · <b>Esc</b> untuk batal';

  shadow.appendChild(style);
  shadow.appendChild(box);
  shadow.appendChild(label);
  shadow.appendChild(hint);
  document.documentElement.appendChild(host);

  function escapeIdent(value: string): string {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
  }

  function isUnique(selector: string): boolean {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }

  function selectorFor(el: Element): string {
    if (el.id && isUnique(`#${escapeIdent(el.id)}`)) return `#${escapeIdent(el.id)}`;
    if (el === document.documentElement) return 'html';
    if (el === document.body) return 'body';
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase();
      const classes = Array.from(node.classList)
        .filter(
          (c) =>
            c.length <= 32 &&
            /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(c) &&
            !/^(ng-|v-|css-|sc-|jsx-|svelte-|astro-)/.test(c),
        )
        .slice(0, 2);
      if (classes.length) part += `.${classes.map(escapeIdent).join('.')}`;
      const parent: Element | null = node.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((child) => child.tagName === node!.tagName);
        if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      const candidate = parts.join(' > ');
      if (isUnique(candidate)) return candidate;
      node = parent;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function labelFor(el: Element): string {
    let text = el.tagName.toLowerCase();
    if (el.id) text += `#${el.id}`;
    const classes = Array.from(el.classList).slice(0, 3);
    if (classes.length) text += `.${classes.join('.')}`;
    return text.length > 70 ? `${text.slice(0, 69)}…` : text;
  }

  function paint(): void {
    raf = 0;
    if (!active) return;
    if (!hovered || !hovered.isConnected) {
      box.style.display = 'none';
      label.style.display = 'none';
      return;
    }
    const rect = hovered.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = `${Math.max(0, rect.left)}px`;
    box.style.top = `${Math.max(0, rect.top)}px`;
    box.style.width = `${Math.max(2, rect.width)}px`;
    box.style.height = `${Math.max(2, rect.height)}px`;
    label.textContent = hoveredLabel;
    label.style.display = 'block';
    const labelTop = rect.top > 32 ? rect.top - 26 : Math.min(rect.bottom + 6, window.innerHeight - 26);
    label.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 180))}px`;
    label.style.top = `${Math.max(2, labelTop)}px`;
  }

  function schedule(): void {
    if (!raf) raf = window.requestAnimationFrame(paint);
  }

  function setHovered(el: Element | null): void {
    if (!el || el === hovered) return;
    hovered = el;
    hoveredLabel = labelFor(el);
    schedule();
  }

  function buildPayload(el: Element): Record<string, unknown> {
    const rect = el.getBoundingClientRect();
    const attrs: Record<string, string> = {};
    for (const name of [
      'role',
      'aria-label',
      'name',
      'type',
      'href',
      'src',
      'alt',
      'placeholder',
      'data-testid',
      'for',
      'title',
    ]) {
      const value = el.getAttribute(name);
      if (value) attrs[name] = value.length > 200 ? value.slice(0, 200) : value;
    }
    const rawText = el instanceof HTMLElement ? el.innerText || el.textContent || '' : el.textContent || '';
    const textPreview = rawText.replace(/\s+/g, ' ').trim().slice(0, 200);
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      classes: Array.from(el.classList).slice(0, 16),
      selector: selectorFor(el),
      textPreview,
      attributes: attrs,
      rect: {
        x: Math.round(rect.left * 100) / 100,
        y: Math.round(rect.top * 100) / 100,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
      },
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
      },
      pageUrl: location.href,
      pageTitle: document.title,
      screenshot: null,
      component: null,
      capturedAt: Date.now(),
    };
  }

  function sendMessageSafely(payload: unknown): void {
    try {
      // Injected into the content-script sandbox: prefer `browser` (promise
      // based in Firefox) and fall back to `chrome` in Chromium browsers.
      const api = (globalThis as unknown as { browser?: typeof chrome }).browser ?? chrome;
      const result = api.runtime.sendMessage(payload) as unknown as Promise<unknown> | undefined;
      if (result && typeof result.catch === 'function') result.catch(() => undefined);
    } catch {
      /* extension context invalidated */
    }
  }

  function finish(): void {
    if (!active) return;
    active = false;
    if (raf) window.cancelAnimationFrame(raf);
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('pointerdown', swallow, true);
    window.removeEventListener('mousedown', swallow, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('scroll', schedule, true);
    window.removeEventListener('resize', schedule, true);
    host.remove();
    if (w.__opencodeInspectorCleanup === cleanup) delete w.__opencodeInspectorCleanup;
  }

  const cleanup = (): void => {
    finish();
  };

  function swallow(event: Event): void {
    const mouse = event as MouseEvent;
    if (typeof mouse.button === 'number' && mouse.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function onMove(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target === host) return;
    setHovered(target);
  }

  function onClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const target = (event.target instanceof Element ? event.target : hovered) ?? hovered;
    if (!target) return;
    const selection = buildPayload(target);
    finish();
    sendMessageSafely({ type: 'inspector:selection', selection });
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    finish();
    sendMessageSafely({ type: 'inspector:picker-cancelled' });
  }

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('pointerdown', swallow, true);
  window.addEventListener('mousedown', swallow, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule, true);

  w.__opencodeInspectorCleanup = cleanup;
  sendMessageSafely({ type: 'inspector:picker-started' });
}
