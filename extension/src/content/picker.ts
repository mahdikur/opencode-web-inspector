/**
 * Minimal built-in element picker. This function is injected into the page via
 * the scripting API's executeScript({ func: pickerMain }), so it MUST stay
 * fully self-contained (no imports or references to outer scope).
 *
 * Supports:
 *  - elements inside shadow DOM (selector paths across shadow roots),
 *  - top-layer overlays such as modal <dialog> and popover API surfaces,
 *  - single pick or continuous multi-pick (multi toggle / Shift+click).
 */
export function pickerMain(options?: { multi?: boolean }): void {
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

  const initialMulti = options?.multi === true;
  let multiActive = initialMulti;
  const pickedKeys = new Set<string>();
  let hovered: Element | null = null;
  let hoveredLabel = '';
  let raf = 0;
  let active = true;

  const host = document.createElement('div');
  host.id = OVERLAY_ID;
  const canPopover = typeof (host as HTMLElement & { showPopover?: () => void }).showPopover === 'function';
  if (canPopover) host.setAttribute('popover', 'manual');
  host.style.cssText = [
    'position:fixed',
    'inset:0',
    'width:100vw',
    'height:100vh',
    'max-width:none',
    'max-height:none',
    'margin:0',
    'padding:0',
    'border:0',
    'background:transparent',
    'overflow:visible',
    'pointer-events:none',
    'z-index:2147483647',
  ].join(';');

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = [
    '.box{position:fixed;display:none;box-sizing:border-box;border:1.5px solid #f0956a;background:rgba(240,149,106,.10);border-radius:5px;box-shadow:0 0 0 1px rgba(0,0,0,.35),0 8px 26px rgba(0,0,0,.25);}',
    '.box::after{content:"";position:absolute;right:-4px;bottom:-4px;width:7px;height:7px;border-radius:50%;background:#f0956a;border:1.5px solid #1b1715;}',
    '.label{position:fixed;display:none;max-width:340px;padding:4px 8px;border-radius:6px;background:#1b1715;color:#f4ede6;font:600 11px/1.35 "Geist Mono Variable",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid rgba(240,149,106,.4);box-shadow:0 4px 16px rgba(0,0,0,.35);}',
    '.hint{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);max-width:calc(100vw - 24px);padding:7px 14px;border-radius:999px;background:rgba(27,23,21,.95);color:#f4ede6;font:500 12px/1.35 "Geist Variable",system-ui,-apple-system,"Segoe UI",sans-serif;border:1px solid rgba(240,149,106,.4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 10px 30px rgba(0,0,0,.35);}',
    '.hint b{color:#f0a074;font-weight:600;}',
  ].join('\n');

  const box = document.createElement('div');
  box.className = 'box';
  const label = document.createElement('div');
  label.className = 'label';
  const hint = document.createElement('div');
  hint.className = 'hint';

  shadow.appendChild(style);
  shadow.appendChild(box);
  shadow.appendChild(label);
  shadow.appendChild(hint);
  document.documentElement.appendChild(host);
  if (canPopover) {
    try {
      (host as HTMLElement & { showPopover: () => void }).showPopover();
    } catch {
      host.removeAttribute('popover');
    }
  }

  function updateHint(): void {
    if (multiActive) {
      const count = pickedKeys.size ? ` · <b>${pickedKeys.size}</b> dipilih` : '';
      hint.innerHTML = `Klik elemen untuk menambah · <b>Esc</b> selesai${count}`;
    } else {
      hint.innerHTML = 'Klik elemen di halaman · Shift+klik untuk banyak · <b>Esc</b> batal';
    }
  }
  updateHint();

  function escapeIdent(value: string): string {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
  }

  type QueryRoot = Document | ShadowRoot;

  function isUnique(root: QueryRoot, selector: string): boolean {
    try {
      return root.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }

  function selectorWithin(root: QueryRoot, el: Element): string {
    const doc = root instanceof Document ? root : null;
    if (doc && el === doc.documentElement) return 'html';
    if (doc && el === doc.body) return 'body';
    if (el.id && isUnique(root, `#${escapeIdent(el.id)}`)) return `#${escapeIdent(el.id)}`;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.nodeType === 1) {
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
      const siblings = parent
        ? Array.from(parent.children)
        : Array.from(root.childNodes).filter((child): child is Element => child.nodeType === 1);
      const sameTag = siblings.filter((child) => child.tagName === node!.tagName);
      if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      parts.unshift(part);
      const candidate = parts.join(' > ');
      if (isUnique(root, candidate)) return candidate;
      node = parent;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function selectorInfoFor(el: Element): { selector: string; shadowPath?: string[] } {
    const segments: string[] = [];
    let node: Element | null = el;
    while (node) {
      const root = node.getRootNode();
      if (root instanceof ShadowRoot) {
        segments.unshift(selectorWithin(root, node));
        node = root.host;
      } else {
        const doc = root instanceof Document ? root : document;
        segments.unshift(selectorWithin(doc, node));
        node = null;
      }
    }
    const selector = segments[segments.length - 1] ?? el.tagName.toLowerCase();
    return segments.length > 1 ? { selector, shadowPath: segments } : { selector };
  }

  function isElementVisible(el: Element): boolean {
    if (!el.isConnected) return false;
    const checkable = el as Element & {
      checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
    };
    if (typeof checkable.checkVisibility === 'function') {
      try {
        if (!checkable.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch {
        /* older implementation without option support */
      }
    }
    let node: Element | null = el;
    const seen = new Set<Element>();
    while (node && !seen.has(node)) {
      if (node instanceof HTMLDialogElement && !node.open) return false;
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (style.opacity !== '' && Number(style.opacity) === 0) return false;
      if (style.contentVisibility === 'hidden') return false;
      if (node.hasAttribute('inert')) return false;
      seen.add(node);
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return true;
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
    if (!hovered || !hovered.isConnected || !isElementVisible(hovered)) {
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
    if (el === hovered) return;
    hovered = el;
    hoveredLabel = el ? labelFor(el) : '';
    schedule();
  }

  function isPickerNode(node: Node): boolean {
    if (node === host) return true;
    try {
      return node.getRootNode() === shadow;
    } catch {
      return false;
    }
  }

  function targetFromEvent(event: Event): Element | null {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (!(node instanceof Element)) continue;
      if (isPickerNode(node)) continue;
      return node;
    }
    const target = event.target;
    return target instanceof Element && !isPickerNode(target) ? target : null;
  }

  function eventFromPicker(event: Event): boolean {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.some((node) => node instanceof Node && isPickerNode(node))) return true;
    if (event.target instanceof Node && isPickerNode(event.target)) return true;
    return false;
  }

  function buildPayload(el: Element, info: { selector: string; shadowPath?: string[] }): Record<string, unknown> {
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
      selector: info.selector,
      ...(info.shadowPath ? { shadowPath: info.shadowPath } : {}),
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
    try {
      if (host.matches(':popover-open')) (host as HTMLElement & { hidePopover: () => void }).hidePopover();
    } catch {
      /* not shown as popover */
    }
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
    if (eventFromPicker(event)) return;
    const target = targetFromEvent(event);
    setHovered(target);
  }

  function identityFor(info: { selector: string; shadowPath?: string[] }): string {
    return `${location.href}|${info.shadowPath ? info.shadowPath.join('>>>') : info.selector}`;
  }

  function onClick(event: MouseEvent): void {
    if (eventFromPicker(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const target = targetFromEvent(event) ?? hovered;
    if (!target) return;
    const info = selectorInfoFor(target);
    const selection = buildPayload(target, info);
    const append = multiActive || event.shiftKey;
    if (append) {
      multiActive = true;
      const key = identityFor(info);
      if (!pickedKeys.has(key)) {
        pickedKeys.add(key);
        sendMessageSafely({ type: 'inspector:selection', selection, append: true });
      }
      updateHint();
      schedule();
      return;
    }
    finish();
    sendMessageSafely({ type: 'inspector:selection', selection });
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const wasMulti = multiActive;
    finish();
    sendMessageSafely({ type: wasMulti ? 'inspector:picker-finished' : 'inspector:picker-cancelled' });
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

/** Remove the injected picker without emitting a cancelled/finished event. */
export function pickerStopMain(): void {
  const w = window as unknown as { __opencodeInspectorCleanup?: () => void };
  if (typeof w.__opencodeInspectorCleanup === 'function') {
    try {
      w.__opencodeInspectorCleanup();
    } catch {
      /* ignore */
    }
  }
}
