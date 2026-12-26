import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
    <title>Overlay Fixture</title>
    <style>
      body { margin: 0; padding: 24px; background: #fff; color: #111; font-family: system-ui, sans-serif; }
      #hero { margin-top: 180px; padding: 28px; border: 1px solid #ddd; border-radius: 12px; }
      #hero h1 { margin: 0 0 8px; font-size: 26px; }
      #hero p { margin: 0; color: #555; }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script>
      // Render late to mimic client-side frameworks mounting after load.
      setTimeout(function () {
        document.getElementById('app').innerHTML =
          '<section id="hero" class="hero compact"><h1>Toko Demo</h1><p>Bangun toko online lebih cepat</p></section>';
      }, 150);
    </script>
  </body>
</html>`;

const cleanupFns: Array<() => Promise<void>> = [];

function makeProfileDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'inspector-overlay-e2e-'));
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

  // Project is detected automatically from the page URL/port; there is no folder field to fill.
  const project = dialog.locator('.settings-section').nth(1);
  await expect(project).not.toContainText('Folder project lokal');
  await expect(project.locator('.project-result')).toContainText('toko-demo', { timeout: 15_000 });
  await expect(page.locator('.project-bar .project-name')).toHaveText('toko-demo');
  await dialog.locator('.settings-foot').getByRole('button', { name: 'Tutup' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.empty-state.conversation-empty')).toBeVisible();
}

interface OverlayProbe {
  hosts: number;
  boxes: number;
  hasBox: boolean;
  label: string | null;
  boxRect: { left: number; top: number; width: number; height: number } | null;
}

async function readOverlay(page: Page): Promise<OverlayProbe> {
  return page.evaluate(() => {
    const host = document.getElementById('__opencode_inspector_process_overlay__');
    const shadow = host?.shadowRoot ?? null;
    const box = shadow?.querySelector('.box') as HTMLElement | null;
    const label = shadow?.querySelector('.tag .label')?.textContent ?? null;
    const tag = shadow?.querySelector('.tag') as HTMLElement | null;
    const visible = Boolean(box && tag && box.style.display !== 'none' && tag.style.display !== 'none');
    const rect = box?.getBoundingClientRect();
    return {
      hosts: host ? 1 : 0,
      boxes: shadow?.querySelectorAll('.box').length ?? 0,
      hasBox: visible,
      label,
      boxRect:
        visible && rect
          ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
          : null,
    };
  });
}

test.afterEach(async () => {
  for (const fn of cleanupFns.splice(0).reverse()) {
    await fn().catch(() => undefined);
  }
});

test('element highlight stays on the page while processing and survives a reload', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const fixture = await startFixtureServer();
  const { context, sw, extensionId } = await launch();
  const page = await openPanel(context, extensionId);
  await configureViaSettings(page, bridge);

  const sitePage = await context.newPage();
  await sitePage.goto(fixture.url);
  await expect(sitePage.locator('#hero')).toBeVisible();

  const tabId = await sw.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const match = tabs.find((tab) => tab.url === url);
    return match?.id ?? null;
  }, fixture.url);
  expect(typeof tabId).toBe('number');

  // Simulate the picker selection coming from the fixture tab.
  await sw.evaluate(
    (selection) => chrome.runtime.sendMessage({ type: 'inspector:selection', selection }),
    {
      tag: 'section',
      id: 'hero',
      classes: ['hero', 'compact'],
      selector: '#hero',
      textPreview: 'Bangun toko online lebih cepat',
      attributes: {},
      rect: { x: 24, y: 204, width: 384, height: 120 },
      viewport: { width: VIEWPORT.width, height: VIEWPORT.height, dpr: 1 },
      pageUrl: fixture.url,
      pageTitle: 'Overlay Fixture',
      screenshot: null,
      component: null,
      capturedAt: Date.now(),
      tabId,
    },
  );

  await expect(page.locator('.element-panel')).toHaveClass(/expanded/);
  await expect(page.locator('.element-selector-inline')).toHaveText('#hero');

  const promptP = bridge.waitForRpc('session.prompt');
  const promptBox = page.getByLabel('Instruksi untuk OpenCode');
  await promptBox.fill('Rapikan spacing hero ini.');
  await promptBox.press('Enter');
  const promptCall = await promptP;
  const SID = promptCall.params.sessionId as string;

  // Highlight appears as soon as the run starts.
  await expect.poll(async () => (await readOverlay(sitePage)).hasBox, { timeout: 10_000 }).toBe(true);
  const first = await readOverlay(sitePage);
  expect(first.hosts).toBe(1);
  expect(first.label).toBe('Sedang mengerjakan perubahan');
  await expect(page.locator('.element-live')).toContainText('Diproses');
  await expect(page.locator('.composer-chips .chip-live')).toContainText('Disorot');

  // Highlight covers the target element.
  const targetBox = await sitePage.locator('#hero').boundingBox();
  expect(targetBox).not.toBeNull();
  expect(first.boxRect).not.toBeNull();
  expect(Math.abs(first.boxRect!.left - (targetBox!.x - 2))).toBeLessThan(2);
  expect(Math.abs(first.boxRect!.top - (targetBox!.y - 2))).toBeLessThan(2);
  expect(Math.abs(first.boxRect!.width - (targetBox!.width + 4))).toBeLessThan(2);

  // Phase changes are mirrored in the page label.
  const t0 = Date.now();
  bridge.emitOpencode('session.execution.started', { sessionID: SID }, t0);
  bridge.emitOpencode(
    'session.step.started',
    { sessionID: SID, assistantMessageID: 'msg_a_1', agent: 'build', model: { providerID: 'acme', id: 'beta-vision' }, started: t0 },
    t0 + 5,
  );
  bridge.emitOpencode('session.tool.input.started', { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', name: 'edit' }, t0 + 10);
  bridge.emitOpencode(
    'session.tool.input.ended',
    { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', text: '{"filePath":"src/Hero.jsx","oldString":"p-6","newString":"p-3"}' },
    t0 + 20,
  );
  bridge.emitOpencode(
    'session.tool.called',
    { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', input: { filePath: 'src/Hero.jsx', oldString: 'p-6', newString: 'p-3' }, executed: true },
    t0 + 30,
  );
  await expect(page.locator('.assistant-status.streaming')).toContainText('Menerapkan perubahan');
  await expect.poll(async () => (await readOverlay(sitePage)).label, { timeout: 10_000 }).toBe('Menerapkan perubahan');
  await sitePage.screenshot({ path: path.join(SCREENS_DIR, '15-processing-overlay.png') });

  // Reloading the page mid-run must bring the same highlight back on the same element.
  await sitePage.reload();
  await expect(sitePage.locator('#hero')).toBeVisible();
  await expect.poll(async () => (await readOverlay(sitePage)).hasBox, { timeout: 10_000 }).toBe(true);
  const afterReload = await readOverlay(sitePage);
  expect(afterReload.hosts).toBe(1);
  expect(afterReload.label).toBe('Menerapkan perubahan');
  const reloadedTarget = await sitePage.locator('#hero').boundingBox();
  expect(reloadedTarget).not.toBeNull();
  expect(Math.abs(afterReload.boxRect!.left - (reloadedTarget!.x - 2))).toBeLessThan(2);
  expect(Math.abs(afterReload.boxRect!.top - (reloadedTarget!.y - 2))).toBeLessThan(2);
  expect(Math.abs(afterReload.boxRect!.width - (reloadedTarget!.width + 4))).toBeLessThan(2);

  // Finishing the run removes the highlight from the page.
  bridge.emitOpencode(
    'session.tool.success',
    { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', content: [{ type: 'text', text: 'Edit applied' }], executed: true },
    t0 + 40,
  );
  bridge.emitOpencode('session.text.started', { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 1 }, t0 + 50);
  bridge.emitOpencode('session.text.delta', { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 1, delta: 'Spacing hero sudah dirapikan.' }, t0 + 60);
  bridge.emitOpencode('session.text.ended', { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 1, text: 'Spacing hero sudah dirapikan.' }, t0 + 70);
  bridge.emitOpencode(
    'session.step.ended',
    {
      sessionID: SID,
      assistantMessageID: 'msg_a_1',
      finish: 'stop',
      files: ['src/Hero.jsx'],
      cost: 0.001,
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    t0 + 80,
  );
  bridge.emitOpencode('session.execution.succeeded', { sessionID: SID }, t0 + 90);

  await expect(page.locator('.assistant-status.done')).toBeVisible();
  await expect.poll(async () => (await readOverlay(sitePage)).hosts, { timeout: 10_000 }).toBe(0);
  await expect(page.locator('.element-live')).toHaveCount(0);
  await expect(page.locator('.composer-chips .chip-live')).toHaveCount(0);

  // Choosing another element and prompting again must move the one highlight,
  // never leave the old element highlighted or resurrect a stale overlay.
  await sitePage.evaluate(() => {
    const second = document.createElement('section');
    second.id = 'hero-2';
    second.style.cssText = 'margin: 40px 24px; padding: 18px; border: 1px solid #999;';
    second.textContent = 'Element kedua';
    document.body.appendChild(second);
  });

  await page.evaluate(
    ({ tabId, url }) =>
      chrome.runtime.sendMessage({
        type: 'inspector:overlay-show',
        entry: {
          sessionId: 'stale-old-session',
          tabId,
          pageUrl: url,
          selector: '#hero',
          label: 'Sesi lama',
          startedAt: Date.now(),
        },
      }),
    { tabId, url: fixture.url },
  );
  await expect.poll(async () => (await readOverlay(sitePage)).hasBox, { timeout: 10_000 }).toBe(true);

  await sw.evaluate(
    (selection) => chrome.runtime.sendMessage({ type: 'inspector:selection', selection }),
    {
      tag: 'section',
      id: 'hero-2',
      classes: [],
      selector: '#hero-2',
      textPreview: 'Element kedua',
      attributes: {},
      rect: { x: 24, y: 500, width: 300, height: 80 },
      viewport: { width: VIEWPORT.width, height: VIEWPORT.height, dpr: 1 },
      pageUrl: fixture.url,
      pageTitle: 'Overlay Fixture',
      screenshot: null,
      component: null,
      capturedAt: Date.now(),
      tabId,
    },
  );
  await expect(page.locator('.element-selector-inline')).toHaveText('#hero-2');

  const promptP2 = bridge.waitForRpc('session.prompt');
  await promptBox.fill('Perbaiki elemen kedua.');
  await promptBox.press('Enter');
  await promptP2;

  await expect.poll(async () => (await readOverlay(sitePage)).hasBox, { timeout: 10_000 }).toBe(true);
  const moved = await readOverlay(sitePage);
  expect(moved.hosts).toBe(1);
  expect(moved.boxes).toBe(1);
  const secondBox = await sitePage.locator('#hero-2').boundingBox();
  expect(secondBox).not.toBeNull();
  expect(Math.abs(moved.boxRect!.left - (secondBox!.x - 2))).toBeLessThan(2);
  expect(Math.abs(moved.boxRect!.top - (secondBox!.y - 2))).toBeLessThan(2);

  bridge.emitOpencode('session.execution.succeeded', { sessionID: SID }, Date.now() + 20);
  await expect.poll(async () => (await readOverlay(sitePage)).hosts, { timeout: 10_000 }).toBe(0);
});
