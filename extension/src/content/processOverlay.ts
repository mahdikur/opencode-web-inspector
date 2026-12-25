/**
 * Persistent processing highlight. This function is injected into the page via
 * the scripting API's executeScript({ func: processOverlayMain, args: [payload] }),
 * so it MUST stay fully self-contained (no imports or outer-scope references).
 *
 * The background worker re-injects it after a page reload while the run is still
 * active. While installed it keeps a single overlay host in a shadow root and
 * follows the target element until `update(null)` removes it.
 */
export interface ProcessOverlayPayload {
  selector: string;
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
  if (!initial || !initial.selector) return;

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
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

  const box = document.createElement('div');
  box.className = 'box';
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
  shadow.append(style, box, tag);
  document.documentElement.appendChild(host);

  let payload: ProcessOverlayPayload | null = null;
  let active = true;
  let target: Element | null = null;
  let lastLookup = -1000;
  let raf = 0;
  let tagWidth = 0;
  let tagHeight = 22;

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
    if (box.style.display !== 'none') box.style.display = 'none';
    if (tag.style.display !== 'none') tag.style.display = 'none';
  }

  function resolveTarget(now: number): Element | null {
    if (!payload) return null;
    if (target && target.isConnected) return target;
    target = null;
    if (now - lastLookup < 200) return null;
    lastLookup = now;
    try {
      const found = document.querySelector(payload.selector);
      if (found && found !== host) target = found;
    } catch {
      /* invalid selector: keep waiting */
    }
    return target;
  }

  function paint(now: number): void {
    if (!active) return;
    raf = window.requestAnimationFrame(paint);
    const el = resolveTarget(now);
    if (!el) {
      hide();
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) {
      hide();
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.bottom < -8 || rect.right < -8 || rect.top > vh + 8 || rect.left > vw + 8) {
      hide();
      return;
    }
    const pad = 2;
    const x = rect.left - pad;
    const y = rect.top - pad;
    const bw = rect.width + pad * 2;
    const bh = rect.height + pad * 2;
    // Write geometry before making the box visible so a visible overlay always has a valid rect.
    box.style.transform = `translate3d(${x}px,${y}px,0)`;
    box.style.width = `${bw}px`;
    box.style.height = `${bh}px`;
    box.style.display = 'block';

    let tx = Math.round(x);
    let ty = Math.round(y - tagHeight - 8);
    if (ty < 6) ty = Math.round(y + bh + 8);
    ty = Math.max(6, Math.min(ty, vh - tagHeight - 6));
    tx = Math.max(6, Math.min(tx, Math.max(6, vw - tagWidth - 6)));
    tag.style.transform = `translate3d(${tx}px,${ty}px,0)`;
    tag.style.display = 'flex';
  }

  function update(next: ProcessOverlayPayload | null): void {
    if (!active) return;
    if (!next || !next.selector) {
      cleanup();
      return;
    }
    const cleanLabel = next.label || 'Sedang mengerjakan perubahan';
    const selectorChanged = !payload || payload.selector !== next.selector;
    const labelChanged = !payload || payload.label !== cleanLabel;
    payload = { selector: next.selector, label: cleanLabel };
    if (labelChanged) {
      labelEl.textContent = cleanLabel;
      measureTag();
    }
    if (selectorChanged) {
      target = null;
      lastLookup = -1000;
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
    target = null;
    if (raf) window.cancelAnimationFrame(raf);
    window.removeEventListener('resize', onResize);
    try {
      runtimeApi()?.onMessage.removeListener(onMessage);
    } catch {
      /* extension context invalidated */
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
