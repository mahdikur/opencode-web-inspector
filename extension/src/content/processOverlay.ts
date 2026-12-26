/**
 * Persistent processing highlight. This function is injected into the page via
 * the scripting API's executeScript({ func: processOverlayMain, args: [payload] }),
 * so it MUST stay fully self-contained (no imports or outer-scope references).
 *
 * The background worker re-injects it after a page reload while the run is still
 * active. While installed it keeps a single overlay host in a shadow root and
 * follows all selected target elements until `update(null)` removes it.
 */
export interface ProcessOverlayTarget {
  selector: string;
  shadowPath?: string[];
}

export interface ProcessOverlayPayload {
  targets: ProcessOverlayTarget[];
  label: string;
}

export function processOverlayMain(initial: ProcessOverlayPayload | null): void {
  const w = window as unknown as {
    __opencodeInspectorProcessOverlay?: { update: (payload: ProcessOverlayPayload | null) => void };
  };
  if (w.__opencodeInspectorProcessOverlay) {
    w.__opencodeInspectorProcessOverlay.update(initial);
    return;
  }

  const HOST_ID = '__opencode_inspector_process_overlay__';
  if (!initial || !Array.isArray(initial.targets) || initial.targets.length === 0) return;
  for (const stale of Array.from(document.querySelectorAll(`#${HOST_ID}`))) stale.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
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
    'z-index:2147483646',
  ].join(';');
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = [
    ':host{all:initial}',
    '.box{position:fixed;left:0;top:0;display:none;box-sizing:border-box;pointer-events:none;border-radius:6px;',
    'border:1.5px solid #f0956a;background:rgba(240,149,106,.10);overflow:hidden;will-change:transform,width,height;',
    'box-shadow:0 0 0 1px rgba(0,0,0,.38),0 0 0 5px rgba(240,149,106,.14),0 12px 32px rgba(0,0,0,.22);}',
    '.box::before{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent 28%,rgba(255,200,165,.24) 50%,transparent 72%);',
    'background-size:220% 100%;animation:op-overlay-sweep 2.4s linear infinite;}',
    '.box::after{content:"";position:absolute;left:0;bottom:0;width:45%;height:2px;background:linear-gradient(90deg,transparent,#f0956a,transparent);',
    'animation:op-overlay-slide 1.7s ease-in-out infinite;}',
    '.tag{position:fixed;left:0;top:0;display:none;align-items:center;gap:7px;box-sizing:border-box;max-width:min(330px,calc(100vw - 16px));',
    'padding:5px 10px 5px 8px;border-radius:8px;background:#1b1715;color:#f4ede6;border:1px solid rgba(240,149,106,.45);',
    'box-shadow:0 8px 24px rgba(0,0,0,.38);font:500 11.5px/1.35 "Geist Variable","Segoe UI",system-ui,-apple-system,sans-serif;',
    'white-space:nowrap;pointer-events:none;will-change:transform;}',
    '.spinner{width:10px;height:10px;flex:0 0 auto;box-sizing:border-box;border-radius:50%;border:1.5px solid rgba(240,149,106,.28);',
    'border-top-color:#f0956a;animation:op-overlay-spin .8s linear infinite;}',
    '.brand{font-weight:650;color:#f0a074;flex:0 0 auto;letter-spacing:.01em;}',
    '.label{overflow:hidden;text-overflow:ellipsis;}',
    '@keyframes op-overlay-spin{to{transform:rotate(360deg)}}',
    '@keyframes op-overlay-sweep{from{background-position:200% 0}to{background-position:-200% 0}}',
    '@keyframes op-overlay-slide{0%{transform:translateX(-110%)}100%{transform:translateX(240%)}}',
    '@media (prefers-reduced-motion: reduce){.box::before,.box::after,.spinner{animation:none}}',
  ].join('');

  const tag = document.createElement('div');
  tag.className = 'tag';
  tag.setAttribute('role', 'status');
  const spinner = document.createElement('span');
  spinner.className = 'spinner';
  const brand = document.createElement('span');
  brand.className = 'brand';
  brand.textContent = 'OpenCode';
  const labelEl = document.createElement('span');
  labelEl.className = 'label';
  tag.append(spinner, brand, labelEl);
  shadow.append(style, tag);
  document.documentElement.appendChild(host);
  if (canPopover) {
    try {
      (host as HTMLElement & { showPopover: () => void }).showPopover();
    } catch {
      host.removeAttribute('popover');
    }
  }

  interface TargetState {
    selector: string;
    shadowPath?: string[];
    target: Element | null;
    lastLookup: number;
    box: HTMLDivElement;
  }

  let payload: ProcessOverlayPayload | null = null;
  let active = true;
  let states: TargetState[] = [];
  let raf = 0;
  let tagWidth = 0;
  let tagHeight = 22;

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

  function findTarget(selector: string, shadowPath?: string[]): Element | null {
    try {
      if (shadowPath && shadowPath.length > 1) {
        let root: Document | ShadowRoot = document;
        let found: Element | null = null;
        for (let i = 0; i < shadowPath.length; i++) {
          found = root.querySelector(shadowPath[i]!);
          if (!found) return null;
          if (i < shadowPath.length - 1) {
            const inner: ShadowRoot | null = found.shadowRoot;
            if (!inner) return null;
            root = inner;
          }
        }
        return found;
      }
      return document.querySelector(selector);
    } catch {
      /* invalid selector: keep waiting */
      return null;
    }
  }

  function measureTag(): void {
    const previousDisplay = tag.style.display;
    const previousTransform = tag.style.transform;
    tag.style.display = 'flex';
    tag.style.transform = 'translate3d(-9999px,-9999px,0)';
    tagWidth = tag.offsetWidth;
    tagHeight = tag.offsetHeight;
    tag.style.display = previousDisplay;
    tag.style.transform = previousTransform;
  }

  function hide(): void {
    for (const state of states) {
      if (state.box.style.display !== 'none') state.box.style.display = 'none';
    }
    if (tag.style.display !== 'none') tag.style.display = 'none';
  }

  function syncTargets(targets: ProcessOverlayTarget[]): void {
    for (const state of states) state.box.remove();
    states = targets.map((target) => {
      const box = document.createElement('div');
      box.className = 'box';
      shadow.insertBefore(box, tag);
      return {
        selector: target.selector,
        ...(target.shadowPath ? { shadowPath: [...target.shadowPath] } : {}),
        target: null,
        lastLookup: -1000,
        box,
      };
    });
  }

  function resolveTarget(state: TargetState, now: number): Element | null {
    if (state.target && state.target.isConnected) return state.target;
    state.target = null;
    if (now - state.lastLookup < 200) return null;
    state.lastLookup = now;
    const found = findTarget(state.selector, state.shadowPath);
    if (found && found !== host) state.target = found;
    return state.target;
  }

  function paint(now: number): void {
    if (!active) return;
    raf = window.requestAnimationFrame(paint);
    if (!payload) {
      hide();
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let anchor: DOMRect | null = null;
    for (const state of states) {
      const el = resolveTarget(state, now);
      if (!el || !isElementVisible(el)) {
        state.box.style.display = 'none';
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        state.box.style.display = 'none';
        continue;
      }
      if (rect.bottom < -8 || rect.right < -8 || rect.top > vh + 8 || rect.left > vw + 8) {
        state.box.style.display = 'none';
        continue;
      }
      const pad = 2;
      const x = rect.left - pad;
      const y = rect.top - pad;
      const bw = rect.width + pad * 2;
      const bh = rect.height + pad * 2;
      // Write geometry before making the box visible so a visible box always has a valid rect.
      state.box.style.transform = `translate3d(${x}px,${y}px,0)`;
      state.box.style.width = `${bw}px`;
      state.box.style.height = `${bh}px`;
      state.box.style.display = 'block';
      if (!anchor) anchor = rect;
    }
    if (!anchor) {
      if (tag.style.display !== 'none') tag.style.display = 'none';
      return;
    }
    const pad = 2;
    const x = anchor.left - pad;
    const y = anchor.top - pad;
    const bw = anchor.width + pad * 2;
    const bh = anchor.height + pad * 2;
    let tx = Math.round(x);
    let ty = Math.round(y - tagHeight - 8);
    if (ty < 6) ty = Math.round(y + bh + 8);
    ty = Math.max(6, Math.min(ty, vh - tagHeight - 6));
    tx = Math.max(6, Math.min(tx, Math.max(6, vw - tagWidth - 6)));
    tag.style.transform = `translate3d(${tx}px,${ty}px,0)`;
    tag.style.display = 'flex';
  }

  function targetsEqual(next: ProcessOverlayTarget[]): boolean {
    if (next.length !== states.length) return false;
    return next.every((target, index) => {
      const state = states[index]!;
      if (state.selector !== target.selector) return false;
      const a = state.shadowPath ?? [];
      const b = target.shadowPath ?? [];
      return a.length === b.length && a.every((part, i) => part === b[i]);
    });
  }

  function update(next: ProcessOverlayPayload | null): void {
    if (!active) return;
    if (!next || !Array.isArray(next.targets) || next.targets.length === 0) {
      cleanup();
      return;
    }
    const cleanLabel = next.label || 'Sedang mengerjakan perubahan';
    const cleanTargets = next.targets
      .filter((target) => target && typeof target.selector === 'string' && target.selector)
      .map((target) => ({
        selector: target.selector,
        ...(Array.isArray(target.shadowPath) && target.shadowPath.length > 1
          ? { shadowPath: target.shadowPath.filter((part): part is string => typeof part === 'string') }
          : {}),
      }));
    if (!cleanTargets.length) {
      cleanup();
      return;
    }
    const labelChanged = !payload || payload.label !== cleanLabel;
    const targetsChanged = !payload || !targetsEqual(cleanTargets);
    payload = { targets: cleanTargets, label: cleanLabel };
    if (labelChanged) {
      labelEl.textContent = cleanLabel;
      measureTag();
    }
    if (targetsChanged) {
      hide();
      syncTargets(cleanTargets);
    }
  }

  function onMessage(message: unknown, _sender: unknown, sendResponse?: (response: unknown) => void): void {
    if (!message || typeof message !== 'object') return;
    const msg = message as { type?: string; payload?: ProcessOverlayPayload | null };
    if (msg.type !== 'inspector:process-overlay') return;
    update(msg.payload ?? null);
    if (typeof sendResponse === 'function') sendResponse({ ok: true });
  }

  function onResize(): void {
    measureTag();
  }

  function runtimeApi(): typeof chrome.runtime | undefined {
    const scope = globalThis as unknown as { browser?: typeof chrome; chrome?: typeof chrome };
    return (scope.browser ?? scope.chrome)?.runtime;
  }

  function cleanup(): void {
    if (!active) return;
    active = false;
    payload = null;
    states = [];
    if (raf) window.cancelAnimationFrame(raf);
    window.removeEventListener('resize', onResize);
    try {
      runtimeApi()?.onMessage.removeListener(onMessage);
    } catch {
      /* extension context invalidated */
    }
    try {
      if (host.matches(':popover-open')) (host as HTMLElement & { hidePopover: () => void }).hidePopover();
    } catch {
      /* not shown as popover */
    }
    host.remove();
    if (w.__opencodeInspectorProcessOverlay) delete w.__opencodeInspectorProcessOverlay;
  }

  window.addEventListener('resize', onResize);
  try {
    runtimeApi()?.onMessage.addListener(onMessage);
  } catch {
    /* extension context invalidated */
  }
  w.__opencodeInspectorProcessOverlay = { update };

  update(initial);
  if (!active) return;
  raf = window.requestAnimationFrame(paint);
}
