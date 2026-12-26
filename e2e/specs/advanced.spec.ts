import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeBridge } from '../fakeBridge';

const EXT_PATH = path.resolve(__dirname, '../../extension/dist');
const SCREENS_DIR = path.resolve(__dirname, '../screens');
mkdirSync(SCREENS_DIR, { recursive: true });
const VIEWPORT = { width: 432, height: 920 };

const FIXTURE_HTML = `<!doctype html>
<html lang="id">
  <head>
    <meta charset="utf-8" />
    <title>Advanced Fixture</title>
    <style>
      body { margin: 0; padding: 24px; background: #fff; color: #111; font-family: system-ui, sans-serif; }
      button { padding: 10px 16px; font-size: 14px; }
      dialog { border: 1px solid #ccc; border-radius: 12px; padding: 20px; width: 320px; }
      dialog::backdrop { background: rgba(0, 0, 0, 0.55); }
      #shadow-host { margin-top: 24px; }
      #fake-modal { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; background: rgba(0, 0, 0, 0.25); }
      #fake-modal.hidden { visibility: hidden; opacity: 0; pointer-events: none; }
      #fake-modal-card { padding: 24px; border-radius: 12px; background: #fff; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25); }
    </style>
  </head>
  <body>
    <button id="alpha">Alpha</button>
    <button id="beta">Beta</button>
    <button id="open-modal">Open modal</button>
    <div id="shadow-host"></div>
    <dialog id="modal">
      <div id="modal-inner">
        <h2 id="modal-title">Judul Modal</h2>
        <button id="modal-action" class="modal-btn">Simpan</button>
      </div>
    </dialog>
    <div id="fake-modal" class="hidden">
      <div id="fake-modal-card"><button id="fake-modal-btn">Aksi Modal</button></div>
    </div>
    <script>
      document.getElementById('open-modal').addEventListener('click', function () {
        document.getElementById('modal').showModal();
      });
      var host = document.getElementById('shadow-host');
      var root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<style>button{padding:12px 18px;font-size:14px;}</style><button id="shadow-btn" class="shadow-btn">Shadow Action</button>';
    </script>
  </body>
</html>`;

const cleanupFns: Array<() => Promise<void>> = [];

function makeProfileDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'inspector-advanced-e2e-'));
  cleanupFns.push(async () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows may keep locks briefly */
    }
  });
  return dir;
}

async function launch(): Promise<{ context: BrowserContext; sw: Worker; extensionId: string }> {
  const context = await chromium.launchPersistentContext(makeProfileDir(), {
    channel: 'chromium',
    headless: true,
    viewport: VIEWPORT,
    args: [
      `--disable-extensions-except=${EXT_PATH}`,
      `--load-extension=${EXT_PATH}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  cleanupFns.push(async () => {
    await context.close().catch(() => undefined);
  });
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 20_000 });
  const extensionId = new URL(sw.url()).host;
  return { context, sw, extensionId };
}

async function openPanel(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (err) => console.log('[panel pageerror]', err.message));
  await page.goto(`chrome-extension://${extensionId}/src/sidepanel/index.html`);
  await expect(page.locator('.app')).toBeVisible();
  return page;
}

async function startBridge(): Promise<FakeBridge> {
  const bridge = new FakeBridge();
  await bridge.start();
  cleanupFns.push(async () => {
    await bridge.stop().catch(() => undefined);
  });
  return bridge;
}

async function startFixtureServer(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  cleanupFns.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function configureViaSettings(page: Page, bridge: FakeBridge): Promise<void> {
  await page.locator('.empty-state.onboarding .btn.primary').click();
  const dialog = page.locator('.dialog.settings');
  await expect(dialog).toBeVisible();
  const connection = dialog.locator('.settings-section').nth(0);
  await connection.locator('input').nth(0).fill(bridge.wsUrl());
  await connection.locator('input').nth(1).fill(bridge.token);
  await connection.getByRole('button', { name: 'Simpan & sambung ulang' }).click();
  await expect(page.locator('.header .status-pill.link-connected')).toHaveCount(2, { timeout: 15_000 });
  const project = dialog.locator('.settings-section').nth(1);
  await expect(project.locator('.project-result')).toContainText('toko-demo', { timeout: 15_000 });
  await dialog.locator('.settings-foot').getByRole('button', { name: 'Tutup' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.empty-state.conversation-empty')).toBeVisible();
}

async function waitForPicker(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => Boolean(document.getElementById('__opencode_inspector_overlay__'))), {
      timeout: 10_000,
    })
    .toBe(true);
}

async function clickInPage(page: Page, selector: string, options: { shift?: boolean } = {}): Promise<void> {
  const box = await page.locator(selector).boundingBox();
  expect(box).not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  if (options.shift) await page.keyboard.down('Shift');
  try {
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  } finally {
    if (options.shift) await page.keyboard.up('Shift');
  }
}

test.afterEach(async () => {
  for (const fn of cleanupFns.splice(0).reverse()) {
    await fn().catch(() => undefined);
  }
});

test('picker inspects top-layer modal, shadow DOM, multi-select and Shift+click', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const fixture = await startFixtureServer();
  const { context, extensionId } = await launch();
  const panel = await openPanel(context, extensionId);
  await configureViaSettings(panel, bridge);

  const site = await context.newPage();
  await site.goto(fixture.url);
  await expect(site.locator('#alpha')).toBeVisible();
  await site.evaluate(() => {
    (document.getElementById('modal') as HTMLDialogElement).showModal();
  });
  await expect(site.locator('#modal-action')).toBeVisible();

  // Native modal dialog lives in the browser top layer: the picker highlight
  // must still render above it and pick the button inside.
  await panel.locator('.element-panel .pick-btn').click();
  await waitForPicker(site);
  const pickerState = await site.evaluate(() => {
    const host = document.getElementById('__opencode_inspector_overlay__') as
      | (HTMLElement & { matches: (selector: string) => boolean; shadowRoot: ShadowRoot | null })
      | null;
    const box = host?.shadowRoot?.querySelector('.box') as HTMLElement | null;
    return {
      popoverOpen: Boolean(host?.matches(':popover-open')),
      boxVisible: Boolean(box && box.style.display !== 'none'),
    };
  });
  expect(pickerState.popoverOpen).toBe(true);

  const modalButton = await site.locator('#modal-action').boundingBox();
  expect(modalButton).not.toBeNull();
  await site.mouse.move(modalButton!.x + modalButton!.width / 2, modalButton!.y + modalButton!.height / 2);
  const highlight = await site.evaluate(() => {
    const host = document.getElementById('__opencode_inspector_overlay__');
    const box = host?.shadowRoot?.querySelector('.box') as HTMLElement | null;
    if (!box) return null;
    return {
      visible: box.style.display !== 'none',
      left: parseFloat(box.style.left),
      top: parseFloat(box.style.top),
      width: parseFloat(box.style.width),
      height: parseFloat(box.style.height),
    };
  });
  expect(highlight?.visible).toBe(true);
  expect(Math.abs(highlight!.left - modalButton!.x)).toBeLessThan(2);
  expect(Math.abs(highlight!.top - modalButton!.y)).toBeLessThan(2);

  await clickInPage(site, '#modal-action');
  await expect(panel.locator('.element-selector-inline')).toHaveText('#modal-action');
  expect(await site.evaluate(() => (document.getElementById('modal') as HTMLDialogElement).open)).toBe(true);
  await site.evaluate(() => (document.getElementById('modal') as HTMLDialogElement).close());

  // Shadow DOM target: selector path is resolved across the shadow boundary.
  await panel.locator('.element-panel .pick-btn').click();
  await waitForPicker(site);
  await clickInPage(site, '#shadow-host #shadow-btn');
  await expect(panel.locator('.element-selector-inline')).toHaveText('#shadow-btn');
  await expect(panel.locator('.element-body')).toContainText('Shadow');
  await expect(panel.locator('.element-body')).toContainText('#shadow-host → #shadow-btn');
  await expect
    .poll(() => site.evaluate(() => Boolean(document.getElementById('__opencode_inspector_overlay__'))))
    .toBe(false);

  // Multi mode via the panel toggle: both clicks accumulate before one prompt.
  await panel.getByLabel('Hapus pilihan elemen').click();
  const multiBtn = panel.getByLabel('Pilih banyak elemen');
  await multiBtn.click();
  await expect(multiBtn).toHaveAttribute('aria-pressed', 'true');
  await panel.locator('.element-panel .pick-btn').click();
  await waitForPicker(site);
  await clickInPage(site, '#alpha');
  await expect(panel.locator('.element-picking-text')).toContainText('1 dipilih');
  await expect(panel.locator('.element-body')).toContainText('#alpha');
  await clickInPage(site, '#beta');
  await expect(panel.locator('.element-item')).toHaveCount(2);
  await expect(panel.locator('.element-picking-text')).toContainText('2 dipilih');
  await site.keyboard.press('Escape');
  await expect.poll(() => site.evaluate(() => Boolean(document.getElementById('__opencode_inspector_overlay__')))).toBe(false);
  await expect(panel.locator('.element-selector-inline')).toHaveText('#alpha +1');
  await expect(panel.locator('.element-item')).toHaveCount(2);

  const promptP = bridge.waitForRpc('session.prompt');
  const promptBox = panel.getByLabel('Instruksi untuk OpenCode');
  await promptBox.fill('Samakan gaya kedua tombol.');
  await promptBox.press('Enter');
  const promptCall = await promptP;
  expect(promptCall.params.text).toContain('## Elemen 1');
  expect(promptCall.params.text).toContain('## Elemen 2');
  expect(promptCall.params.text).toContain('`#alpha`');
  expect(promptCall.params.text).toContain('`#beta`');
  expect(promptCall.params.metadata).toEqual({
    inspector: { elementSelector: '#alpha', elementSelectors: ['#alpha', '#beta'] },
  });
  await panel.waitForTimeout(50);
  await expect(panel.locator('.msg-user .ctx-chip').last()).toContainText('2 elemen');

  // Shift+click adds even when the multi toggle is off, and keeps picking.
  await panel.getByLabel('Hapus pilihan elemen').click();
  await multiBtn.click();
  await expect(multiBtn).toHaveAttribute('aria-pressed', 'false');
  await panel.locator('.element-panel .pick-btn').click();
  await waitForPicker(site);
  await clickInPage(site, '#alpha', { shift: true });
  await expect(panel.locator('.element-body')).toContainText('#alpha');
  await expect.poll(() => site.evaluate(() => Boolean(document.getElementById('__opencode_inspector_overlay__')))).toBe(true);
  await clickInPage(site, '#beta');
  await expect(panel.locator('.element-item')).toHaveCount(2);
  await site.keyboard.press('Escape');
  await expect.poll(() => site.evaluate(() => Boolean(document.getElementById('__opencode_inspector_overlay__')))).toBe(false);
  await expect(panel.locator('.element-selector-inline')).toHaveText('#alpha +1');
});

test('composer attaches images via file picker, clipboard paste, and drag & drop', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const { context, extensionId } = await launch();
  const panel = await openPanel(context, extensionId);
  await configureViaSettings(panel, bridge);

  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const pngBuffer = Buffer.from(pngBase64, 'base64');

  await panel.locator('input[type=file]').setInputFiles({ name: 'clip.png', mimeType: 'image/png', buffer: pngBuffer });
  await expect(panel.locator('.attachment-chip')).toHaveCount(1);
  await expect(panel.locator('.attachment-thumb')).toHaveAttribute('src', /^data:image\/png;base64,/);

  await panel.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const file = new File([bytes], 'pasted.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const textarea = document.querySelector('textarea.prompt-input') as HTMLTextAreaElement;
    textarea.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, pngBase64);
  await expect(panel.locator('.attachment-chip')).toHaveCount(2);

  await panel.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const file = new File([bytes], 'dropped.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }
  }, pngBase64);
  await expect(panel.locator('.attachment-chip')).toHaveCount(3);
  await expect(panel.locator('.attachment-chip').last()).toContainText('dropped.png');

  await panel.getByLabel('Hapus dropped.png').click();
  await expect(panel.locator('.attachment-chip')).toHaveCount(2);

  const promptP = bridge.waitForRpc('session.prompt');
  const promptBox = panel.getByLabel('Instruksi untuk OpenCode');
  await promptBox.fill('Analisis gambar ini.');
  await promptBox.press('Enter');
  const promptCall = await promptP;
  expect(promptCall.params.files).toHaveLength(2);
  expect(promptCall.params.files.map((file: { name: string }) => file.name)).toEqual(['clip.png', 'pasted.png']);
  expect(promptCall.params.files[0].uri).toMatch(/^data:image\/png;base64,/);
  expect(promptCall.params.metadata).toEqual({ inspector: { attachmentCount: 2 } });
  await expect(panel.locator('.attachment-chip')).toHaveCount(0);
  await expect(panel.locator('.msg-user .ctx-chip').last()).toContainText('2 gambar');
});

test('processing highlight disappears when its modal closes', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const fixture = await startFixtureServer();
  const { context, extensionId } = await launch();
  const panel = await openPanel(context, extensionId);
  await configureViaSettings(panel, bridge);

  const site = await context.newPage();
  await site.goto(fixture.url);
  await expect(site.locator('#fake-modal-btn')).toHaveCount(1);
  const overlayVisible = () =>
    site.evaluate(() => {
      const host = document.getElementById('__opencode_inspector_process_overlay__');
      const boxes = host?.shadowRoot?.querySelectorAll('.box') ?? [];
      return Array.from(boxes).some((box) => (box as HTMLElement).style.display !== 'none');
    });

  // CSS-hidden modal (visibility/opacity) still occupies layout: highlight must
  // disappear as soon as the modal is hidden, even without DOM removal.
  await site.evaluate(() => document.getElementById('fake-modal')?.classList.remove('hidden'));
  await panel.locator('.element-panel .pick-btn').click();
  await waitForPicker(site);
  await clickInPage(site, '#fake-modal-btn');
  await expect(panel.locator('.element-selector-inline')).toHaveText('#fake-modal-btn');

  const promptBox = panel.getByLabel('Instruksi untuk OpenCode');
  const firstPrompt = bridge.waitForRpc('session.prompt');
  await promptBox.fill('Perbaiki tombol modal.');
  await promptBox.press('Enter');
  const firstCall = await firstPrompt;
  const SID = firstCall.params.sessionId as string;
  await expect.poll(overlayVisible, { timeout: 10_000 }).toBe(true);

  await site.evaluate(() => document.getElementById('fake-modal')?.classList.add('hidden'));
  await expect.poll(overlayVisible, { timeout: 10_000 }).toBe(false);
  await site.evaluate(() => document.getElementById('fake-modal')?.classList.remove('hidden'));
  await expect.poll(overlayVisible, { timeout: 10_000 }).toBe(true);
  await site.evaluate(() => document.getElementById('fake-modal')?.classList.add('hidden'));
  await expect.poll(overlayVisible, { timeout: 10_000 }).toBe(false);

  bridge.emitOpencode('session.execution.succeeded', { sessionID: SID }, Date.now() + 10);
  await expect(panel.locator('.stop-btn')).toHaveCount(0, { timeout: 10_000 });

  // Native <dialog>: closing it while processing must also drop the highlight.
  await site.evaluate(() => (document.getElementById('modal') as HTMLDialogElement).showModal());
  await panel.locator('.element-panel .pick-btn').click();
  await waitForPicker(site);
  await clickInPage(site, '#modal-action');
  await expect(panel.locator('.element-selector-inline')).toHaveText('#modal-action');

  const secondPrompt = bridge.waitForRpc('session.prompt');
  await promptBox.fill('Perbaiki modal.');
  await promptBox.press('Enter');
  await secondPrompt;
  await expect.poll(overlayVisible, { timeout: 10_000 }).toBe(true);
  await site.evaluate(() => (document.getElementById('modal') as HTMLDialogElement).close());
  await expect.poll(overlayVisible, { timeout: 10_000 }).toBe(false);

  bridge.emitOpencode('session.execution.succeeded', { sessionID: SID }, Date.now() + 20);
  await expect(panel.locator('.stop-btn')).toHaveCount(0, { timeout: 10_000 });
});

test('many selected elements stay scrollable and the panel can be minimized', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const { context, extensionId } = await launch();
  const panel = await openPanel(context, extensionId);
  await configureViaSettings(panel, bridge);

  const now = Date.now();
  for (let i = 0; i < 12; i++) {
    await swSendSelection(panel, {
      tag: 'div',
      id: `item-${i}`,
      classes: ['list-item'],
      selector: `#item-${i}`,
      textPreview: `Item ${i}`,
      attributes: {},
      rect: { x: 0, y: i * 20, width: 100, height: 24 },
      pageUrl: 'http://localhost:5199/',
      pageTitle: 'Toko Demo',
      screenshot: null,
      component: null,
      capturedAt: now + i,
      append: true,
    });
  }

  const list = panel.locator('.element-list');
  await expect(panel.locator('.element-item')).toHaveCount(12);
  await expect(panel.locator('.element-selector-inline')).toHaveText('#item-0 +11');
  const metrics = await list.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  expect(metrics.clientHeight).toBeLessThanOrEqual(340);

  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const scrolled = await list.evaluate((el) => el.scrollTop);
  expect(scrolled).toBeGreaterThan(0);

  await panel.getByLabel('Detail elemen #item-2').click();
  await expect(panel.locator('.element-item.expanded')).toHaveCount(1);
  await expect(panel.locator('.element-item.expanded .element-body')).toContainText('#item-2');

  await panel.getByLabel('Ciutkan daftar elemen').click();
  await expect(panel.locator('.element-panel')).not.toHaveClass(/expanded/);
  await expect(panel.locator('.element-list')).toHaveCount(0);
  await expect(panel.locator('.element-selector-inline')).toHaveText('#item-0 +11');
  await expect(panel.getByLabel('Buka daftar elemen')).toHaveAttribute('aria-expanded', 'false');

  await panel.getByLabel('Buka daftar elemen').click();
  await expect(panel.locator('.element-panel')).toHaveClass(/expanded/);
  await expect(panel.locator('.element-item')).toHaveCount(12);
});

async function swSendSelection(panel: Page, selection: Record<string, unknown>): Promise<void> {
  const { append, ...rest } = selection;
  await panel.evaluate(
    ({ sel, add }) =>
      chrome.runtime.sendMessage({
        type: 'inspector:selection',
        selection: sel,
        ...(add === true ? { append: true } : {}),
      }),
    { sel: rest, add: append === true },
  );
}

test('Plan and Build modes use OpenCode agents and keep context in one session', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const { context, extensionId } = await launch();
  const panel = await openPanel(context, extensionId);
  await configureViaSettings(panel, bridge);

  const planBtn = panel.getByLabel('Mode Plan');
  const buildBtn = panel.getByLabel('Mode Build');
  await expect(planBtn).toBeEnabled({ timeout: 10_000 });
  await expect(buildBtn).toHaveAttribute('aria-pressed', 'true');

  // Local-only session: Plan is stored and sent on the first session.create.
  await planBtn.click();
  await expect(planBtn).toHaveAttribute('aria-pressed', 'true');
  expect(bridge.countCalls('agent.switch')).toBe(0);

  const createP = bridge.waitForRpc('session.create');
  const promptP = bridge.waitForRpc('session.prompt');
  const promptBox = panel.getByLabel('Instruksi untuk OpenCode');
  await promptBox.fill('Buat rencana perbaikan halaman ini.');
  await promptBox.press('Enter');
  const createCall = await createP;
  expect(createCall.params.agent).toBe('plan');
  const promptCall = await promptP;
  const SID = promptCall.params.sessionId as string;

  // Switching is disabled while running.
  await expect(buildBtn).toBeDisabled();
  bridge.emitOpencode('session.execution.succeeded', { sessionID: SID }, Date.now() + 10);
  await expect(buildBtn).toBeEnabled({ timeout: 10_000 });

  const switchP = bridge.waitForRpc('agent.switch');
  await buildBtn.click();
  const switchCall = await switchP;
  expect(switchCall.params).toEqual({ sessionId: SID, agent: 'build' });
  await expect(buildBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.msg-system').last()).toContainText('Mode diubah ke Build');
  expect(bridge.sessions.get(SID)?.agent).toBe('build');
});
