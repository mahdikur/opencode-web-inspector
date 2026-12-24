import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeBridge } from '../fakeBridge';

const EXT_PATH = path.resolve(__dirname, '../../extension/dist');
const SCREENS_DIR = path.resolve(__dirname, '../screens');
mkdirSync(SCREENS_DIR, { recursive: true });

const VIEWPORT = { width: 432, height: 920 };

const TINY_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

interface Launched {
  context: BrowserContext;
  sw: Worker;
  extensionId: string;
  profileDir: string;
}

const cleanupFns: Array<() => Promise<void>> = [];

function makeProfileDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'inspector-e2e-'));
  cleanupFns.push(async () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows may keep locks briefly */
    }
  });
  return dir;
}

async function launch(profileDir: string = makeProfileDir()): Promise<Launched> {
  const context = await chromium.launchPersistentContext(profileDir, {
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
  return { context, sw, extensionId, profileDir };
}

async function openPanel(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (err) => console.log('[pageerror]', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('[page console error]', msg.text().slice(0, 400));
  });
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

/** Configure via the real Settings UI (onboarding → bridge → project). */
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
  await expect(page.locator('.project-bar .framework-badge')).toHaveText('Vite + React');
  await expect(page.locator('.project-bar .dev-pill.online')).toBeVisible();

  await dialog.locator('.settings-foot').getByRole('button', { name: 'Tutup' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.session-title')).toHaveText('Sesi baru');
  await expect(page.locator('.model-button')).toContainText('Acme Beta Vision', { timeout: 15_000 });
  await expect(page.locator('.empty-state.conversation-empty')).toBeVisible();
}

const promptBox = (page: Page) => page.getByLabel('Instruksi untuk OpenCode');

const SAMPLE_SELECTION = {
  tag: 'section',
  id: 'hero',
  classes: ['hero', 'compact', 'dark'],
  selector: '#hero',
  textPreview: 'Bangun toko online lebih cepat',
  attributes: {},
  rect: { x: 10, y: 20, width: 300, height: 180 },
  viewport: { width: 1280, height: 800, dpr: 1 },
  pageUrl: 'http://localhost:5199/',
  pageTitle: 'Toko Demo',
  screenshot: TINY_JPEG,
  component: { name: 'HeroSection', sourceFile: 'src/components/HeroSection.jsx', line: 12 },
  capturedAt: Date.now(),
};

async function injectSelection(sw: Worker, selection: Record<string, unknown>): Promise<void> {
  await sw.evaluate((sel) => chrome.runtime.sendMessage({ type: 'inspector:selection', selection: sel }), selection);
}

function emitSimpleExchange(
  bridge: FakeBridge,
  sessionID: string,
  assistantMessageID: string,
  deltas: string[],
  base = Date.now(),
  model = { providerID: 'acme', id: 'beta-vision' },
): void {
  bridge.emitOpencode('session.execution.started', { sessionID }, base);
  bridge.emitOpencode(
    'session.step.started',
    { sessionID, assistantMessageID, agent: 'build', model, started: base },
    base + 5,
  );
  bridge.emitOpencode('session.text.started', { sessionID, assistantMessageID, ordinal: 0 }, base + 10);
  deltas.forEach((delta, index) => {
    bridge.emitOpencode('session.text.delta', { sessionID, assistantMessageID, ordinal: 0, delta }, base + 20 + index);
  });
  bridge.emitOpencode(
    'session.text.ended',
    { sessionID, assistantMessageID, ordinal: 0, text: deltas.join('') },
    base + 80,
  );
  bridge.emitOpencode(
    'session.step.ended',
    {
      sessionID,
      assistantMessageID,
      finish: 'stop',
      cost: 0.001,
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    base + 90,
  );
  bridge.emitOpencode('session.execution.succeeded', { sessionID }, base + 100);
}

const tick = (page: Page, ms = 80) => page.waitForTimeout(ms);

test.afterEach(async () => {
  for (const fn of cleanupFns.splice(0).reverse()) {
    await fn().catch(() => undefined);
  }
});

test('sidebar workspace: stream, model switch, element context, sessions', async () => {
  test.setTimeout(240_000);
  const bridge = await startBridge();
  const { context, sw, extensionId } = await launch();
  const page = await openPanel(context, extensionId);

  // ---------------------------------------------------------------- setup
  await expect(page.locator('.empty-state.onboarding h1')).toHaveText('Siapkan OpenCode di sidebar');
  await page.screenshot({ path: path.join(SCREENS_DIR, '01-onboarding.png') });
  await configureViaSettings(page, bridge);
  expect(bridge.countCalls('project.locate')).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: path.join(SCREENS_DIR, '02-ready-empty.png') });

  // ----------------------------------------------------- first prompt + stream
  const createCall = bridge.waitForRpc('session.create');
  const promptCall = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Ubah spacing card ini menjadi lebih compact');
  await promptBox(page).press('Enter');
  const created = await createCall;
  expect(created.params).toMatchObject({ directory: 'C:/demo/toko', title: 'Ubah spacing card ini menjadi lebih compact' });
  const firstPrompt = await promptCall;
  const SID = 'ses_fake_1';
  expect(firstPrompt.params.sessionId).toBe(SID);
  expect(firstPrompt.params.text).toBe('Ubah spacing card ini menjadi lebih compact');
  expect(firstPrompt.params.metadata).toBeUndefined();
  expect(firstPrompt.params.files).toBeUndefined();

  await expect(page.locator('.msg-user .msg-user-text')).toHaveText('Ubah spacing card ini menjadi lebih compact');
  await expect(page.locator('.assistant-pending')).toBeVisible();
  expect(await promptBox(page).inputValue()).toBe('');

  await tick(page);
  const t0 = Date.now();
  bridge.emitOpencode('session.execution.started', { sessionID: SID }, t0);
  bridge.emitOpencode(
    'session.step.started',
    { sessionID: SID, assistantMessageID: 'msg_a_1', agent: 'build', model: { providerID: 'acme', id: 'beta-vision' }, started: t0 },
    t0 + 5,
  );
  bridge.emitOpencode('session.reasoning.started', { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 0 }, t0 + 10);
  bridge.emitOpencode(
    'session.reasoning.delta',
    { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 0, delta: 'Saya cek struktur card dulu.' },
    t0 + 20,
  );
  bridge.emitOpencode(
    'session.reasoning.ended',
    { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 0, text: 'Saya cek struktur card dulu.' },
    t0 + 30,
  );
  bridge.emitOpencode('session.tool.input.started', { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', name: 'edit' }, t0 + 40);
  bridge.emitOpencode(
    'session.tool.input.delta',
    { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', delta: '{"filePath":"src/Card.jsx","oldString":"p-6","newString":"p-3"}' },
    t0 + 50,
  );
  bridge.emitOpencode(
    'session.tool.input.ended',
    { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', text: '{"filePath":"src/Card.jsx","oldString":"p-6","newString":"p-3"}' },
    t0 + 60,
  );
  bridge.emitOpencode(
    'session.tool.called',
    { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', input: { filePath: 'src/Card.jsx', oldString: 'p-6', newString: 'p-3' }, executed: true },
    t0 + 70,
  );

  await expect(page.locator('.msg-assistant')).toBeVisible();
  await expect(page.locator('.tool-card .tool-head')).toContainText('edit');
  await expect(page.locator('.tool-card .tool-summary')).toContainText('src/Card.jsx');
  await expect(page.locator('.assistant-status.streaming')).toContainText('Menerapkan perubahan');
  await expect(page.locator('.stop-btn')).toBeVisible();
  await expect(page.locator('.run-badge')).toContainText('Berjalan');
  await page.screenshot({ path: path.join(SCREENS_DIR, '03-streaming-tool.png') });

  // expand tool row → input visible
  await page.locator('.tool-head').click();
  await expect(page.locator('.tool-pre').first()).toContainText('src/Card.jsx');
  // reasoning is hidden entirely; only the reply text and compact tool rows are rendered
  await expect(page.locator('.reasoning')).toHaveCount(0);
  await expect(page.locator('.msg-assistant')).not.toContainText('Saya cek struktur card dulu.');
  await expect(page.locator('.msg-assistant')).not.toContainText('Proses berpikir');

  await tick(page);
  bridge.emitOpencode(
    'session.tool.success',
    { sessionID: SID, assistantMessageID: 'msg_a_1', id: 'call_1', content: [{ type: 'text', text: 'Edit applied' }], executed: true },
    t0 + 80,
  );
  bridge.emitOpencode('session.text.started', { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 1 }, t0 + 90);
  bridge.emitOpencode('session.text.delta', { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 1, delta: 'Spacing card ' }, t0 + 100);
  bridge.emitOpencode('session.text.delta', { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 1, delta: 'sudah **dikurangi**.' }, t0 + 110);
  await expect(page.locator('.assistant-text .md').last()).toContainText('Spacing card sudah dikurangi.');
  await expect(page.locator('.assistant-text.streaming')).toBeVisible();
  await tick(page);
  bridge.diffFiles = [{ file: 'src/Card.jsx', patch: '--- a/src/Card.jsx\n+++ b/src/Card.jsx', additions: 4, deletions: 2, status: 'modified' }];
  bridge.emitOpencode(
    'session.text.ended',
    { sessionID: SID, assistantMessageID: 'msg_a_1', ordinal: 1, text: 'Spacing card sudah **dikurangi**.' },
    t0 + 120,
  );
  bridge.emitOpencode(
    'session.step.ended',
    { sessionID: SID, assistantMessageID: 'msg_a_1', finish: 'stop', files: ['src/Card.jsx'], cost: 0.003, tokens: { input: 120, output: 30, reasoning: 10, cache: { read: 0, write: 0 } } },
    t0 + 130,
  );
  bridge.emitOpencode('session.execution.succeeded', { sessionID: SID }, t0 + 140);

  await expect(page.locator('.assistant-status.done')).toContainText('Selesai');
  await expect(page.locator('.stop-btn')).toHaveCount(0);
  await expect(page.locator('.session-bar .ctx-usage')).toContainText('12K / 200K');
  await expect(page.locator('.file-chip')).toContainText('src/Card.jsx');
  const diffBar = page.locator('.diff-bar');
  await expect(diffBar.locator('.diff-head')).toContainText('Perubahan file');
  await expect(diffBar.locator('.diff-head')).toContainText('1 file');
  await expect(diffBar.locator('.diff-head')).toContainText('+4');
  await expect(diffBar.locator('.diff-head')).toContainText('−2');
  await diffBar.locator('.diff-head').click();
  await expect(diffBar.locator('.diff-row')).toContainText('src/Card.jsx');
  await expect(diffBar.locator('.diff-status')).toHaveText('modified');
  await expect(page.locator('.msg-assistant .md strong')).toContainText('dikurangi');
  await expect(page.locator('.tool-status .tool-ok')).toBeVisible();
  await page.screenshot({ path: path.join(SCREENS_DIR, '04-completed.png') });

  // -------------------------------------------------- second prompt + stop
  const prompt2 = bridge.waitForRpc('session.prompt');
  const interruptP = bridge.waitForRpc('session.interrupt');
  await promptBox(page).fill('Bagus, sekarang sesuaikan juga untuk tampilan mobile.');
  await promptBox(page).press('Enter');
  const second = await prompt2;
  expect(second.params.sessionId).toBe(SID);
  expect(second.params.text).toBe('Bagus, sekarang sesuaikan juga untuk tampilan mobile.');
  expect(bridge.countCalls('session.create')).toBe(1);
  await expect(page.locator('.stop-btn')).toBeVisible();
  await tick(page);
  bridge.emitOpencode('session.execution.started', { sessionID: SID }, Date.now());
  bridge.emitOpencode('session.step.started', { sessionID: SID, assistantMessageID: 'msg_a_2', model: { providerID: 'acme', id: 'beta-vision' } });
  bridge.emitOpencode('session.text.delta', { sessionID: SID, assistantMessageID: 'msg_a_2', ordinal: 0, delta: 'Sedang menyesuaikan…' });
  await expect(page.locator('.msg-assistant')).toHaveCount(2);
  await page.locator('.stop-btn').click();
  const interruptCall = await interruptP;
  expect(interruptCall.params.sessionId).toBe(SID);
  bridge.emitOpencode('session.execution.interrupted', { sessionID: SID, reason: 'user' });
  await expect(page.locator('.assistant-status.interrupted')).toContainText('Dihentikan');
  await expect(page.locator('.stop-btn')).toHaveCount(0);

  // ------------------------------------------------------------ model switch
  await page.locator('.model-button').click();
  const popover = page.locator('.model-popover');
  await expect(popover).toBeVisible();
  expect(await popover.locator('.provider-select').inputValue()).toBe('acme');
  await expect(popover.locator('.model-item')).toHaveCount(2);
  await expect(popover.locator('.model-item').first()).toContainText('Acme Beta Vision');
  await expect(popover.locator('.cap-badge').first()).toBeVisible();
  await page.screenshot({ path: path.join(SCREENS_DIR, '05-model-selector.png') });

  const switchP = bridge.waitForRpc('session.switchModel');
  await popover.locator('.model-item').filter({ hasText: 'Acme Alpha' }).click();
  const switchCall = await switchP;
  expect(switchCall.params).toEqual({ sessionId: SID, model: { providerID: 'acme', id: 'alpha-1' } });
  await expect(popover).toBeHidden();
  await expect(page.locator('.model-button')).toContainText('Acme Alpha');
  await expect(page.locator('.model-button')).toHaveAttribute('title', /reasoning/);
  await expect(page.locator('.model-button')).toHaveAttribute('title', /konteks 128K/);
  await expect(page.locator('.session-bar .ctx-usage')).toContainText('/ 128K');
  await expect(page.locator('.msg-system').last()).toContainText('Model diganti ke acme/alpha-1');
  expect(bridge.countCalls('session.create')).toBe(1);

  // variant selection on the active model
  await page.locator('.model-button').click();
  await expect(popover).toBeVisible();
  const currentRow = popover.locator('.model-row-wrap').filter({ has: page.locator('.model-item.current') });
  await expect(currentRow.locator('.variant-chip')).toHaveText(['default', 'low', 'high']);
  await expect(currentRow.locator('.variant-chip.active')).toHaveText('default');
  const switchVariant = bridge.waitForRpc('session.switchModel');
  await currentRow.locator('.variant-chip', { hasText: 'high' }).click();
  const variantCall = await switchVariant;
  expect(variantCall.params).toEqual({ sessionId: SID, model: { providerID: 'acme', id: 'alpha-1', variant: 'high' } });
  await expect(popover).toBeHidden();
  await expect(page.locator('.msg-system').last()).toContainText('acme/alpha-1 · high');
  await page.locator('.model-button').click();
  await expect(popover).toBeVisible();
  await expect(
    popover.locator('.model-row-wrap').filter({ has: page.locator('.model-item.current') }).locator('.variant-chip.active'),
  ).toHaveText('high');
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();

  // ---------------------------------------------------- selected element
  await injectSelection(sw, SAMPLE_SELECTION);
  const elementPanel = page.locator('.element-panel');
  await expect(elementPanel).toHaveClass(/expanded/);
  await expect(elementPanel.locator('.element-selector-inline')).toHaveText('#hero');
  await expect(elementPanel.locator('.tag-chip')).toContainText(['<section>', '#hero', '.hero', '.compact']);
  await expect(elementPanel.locator('.element-body')).toContainText('HeroSection');
  await expect(elementPanel.locator('.element-body')).toContainText('src/components/HeroSection.jsx:12');
  await expect(elementPanel.locator('img.element-thumb')).toHaveAttribute('src', /^data:image\/jpeg/);
  await expect(elementPanel.locator('.element-page')).toContainText('http://localhost:5199/');
  await page.screenshot({ path: path.join(SCREENS_DIR, '06-element-selected.png') });

  // prompt with element context (first time)
  const prompt3 = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Ubah spacing card ini menjadi lebih compact, tetapi jangan mengubah ukuran font.');
  await promptBox(page).press('Enter');
  const third = await prompt3;
  expect(third.params.sessionId).toBe(SID);
  expect(third.params.text).toContain('<element_context>');
  expect(third.params.text).toContain('Selector CSS: `#hero`');
  expect(third.params.text).toContain('HeroSection (src/components/HeroSection.jsx:12)');
  expect(third.params.text.endsWith('Ubah spacing card ini menjadi lebih compact, tetapi jangan mengubah ukuran font.')).toBe(true);
  expect(third.params.metadata).toEqual({ inspector: { elementSelector: '#hero' } });
  expect(third.params.files).toBeUndefined();
  await expect(page.locator('.msg-user').last().locator('.ctx-chip')).toContainText('Elemen · #hero');
  await tick(page);
  emitSimpleExchange(bridge, SID, 'msg_a_3', ['Baik, spacing dirapikan.'], Date.now(), { providerID: 'acme', id: 'alpha-1', variant: 'high' });
  await expect(page.locator('.msg-assistant')).toHaveCount(3);
  await expect(page.locator('.assistant-status.done')).toHaveCount(2);

  // next prompt: same element is not re-sent
  const prompt4 = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Sekarang versi mobile-nya.');
  await promptBox(page).press('Enter');
  const fourth = await prompt4;
  expect(fourth.params.text).toBe('Sekarang versi mobile-nya.');
  expect(fourth.params.text).not.toContain('<element_context>');
  expect(fourth.params.metadata).toBeUndefined();
  await tick(page);
  emitSimpleExchange(bridge, SID, 'msg_a_4', ['Versi mobile selesai.'], Date.now(), { providerID: 'acme', id: 'alpha-1', variant: 'high' });
  await expect(page.locator('.msg-assistant')).toHaveCount(4);

  // screenshot attachment
  const screenshotChip = page.locator('.composer-chips .chip', { hasText: 'Screenshot' });
  await expect(screenshotChip).toBeEnabled();
  await screenshotChip.click();
  await expect(screenshotChip).toHaveClass(/active/);
  const prompt5 = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Perbesar hero-nya.');
  await promptBox(page).press('Enter');
  const fifth = await prompt5;
  expect(fifth.params.files).toHaveLength(1);
  expect(fifth.params.files[0].uri).toBe(TINY_JPEG);
  expect(fifth.params.files[0].name).toBe('selected-element-section.jpg');
  // element context was already delivered earlier, so only the screenshot flag is new
  expect(fifth.params.text).not.toContain('<element_context>');
  expect(fifth.params.metadata).toEqual({ inspector: { screenshotAttached: true } });
  await tick(page);
  emitSimpleExchange(bridge, SID, 'msg_a_5', ['Hero diperbesar.'], Date.now(), { providerID: 'acme', id: 'alpha-1', variant: 'high' });
  await expect(page.locator('.msg-assistant')).toHaveCount(5);

  // switch to a text-only model → screenshot attach must be blocked with a warning
  await page.locator('.model-button').click();
  await expect(popover).toBeVisible();
  await popover.locator('.provider-select').selectOption('other');
  await expect(popover.locator('.model-item')).toHaveCount(2);
  await expect(popover.locator('.model-item').filter({ hasText: 'Other Delta (off)' })).toBeDisabled();
  const switchGamma = bridge.waitForRpc('session.switchModel');
  await popover.locator('.model-item').filter({ hasText: 'Other Gamma Text' }).click();
  await switchGamma;
  await expect(popover).toBeHidden();
  await expect(page.locator('.model-button')).toContainText('Other Gamma Text');
  await expect(page.locator('.model-button')).not.toContainText('vision');
  await expect(page.locator('.session-bar .ctx-usage')).toContainText('/ 64K');

  await screenshotChip.click();
  await expect(screenshotChip).toHaveClass(/active/);
  const promptsBefore = bridge.countCalls('session.prompt');
  await promptBox(page).fill('Coba dengan screenshot.');
  await promptBox(page).press('Enter');
  await expect(page.locator('.toast.warning')).toContainText('tidak mendukung input gambar');
  expect(bridge.countCalls('session.prompt')).toBe(promptsBefore);
  await expect(promptBox(page)).toHaveValue('Coba dengan screenshot.');
  await screenshotChip.click(); // detach screenshot
  await promptBox(page).fill('');
  await page.screenshot({ path: path.join(SCREENS_DIR, '07-vision-warning.png') });

  // --------------------------------------------------------- session mgmt
  // server truth for the first OpenCode session (complete conversation, used by resync / fork)
  bridge.messagesBySession.set(SID, [
    { id: 'msg_user_1', type: 'user', text: 'Ubah spacing card ini menjadi lebih compact', time: { created: t0 - 100 } },
    {
      id: 'msg_a_1',
      type: 'assistant',
      time: { created: t0, completed: t0 + 140 },
      model: { providerID: 'acme', id: 'beta-vision' },
      content: [{ type: 'text', text: 'Spacing card sudah dikurangi.' }],
      snapshot: { files: ['src/Card.jsx'] },
    },
    {
      id: 'msg_user_2',
      type: 'user',
      text: 'Bagus, sekarang sesuaikan juga untuk tampilan mobile.',
      time: { created: t0 + 200 },
    },
    {
      id: 'msg_user_3',
      type: 'user',
      text: 'Ubah spacing card ini menjadi lebih compact, tetapi jangan mengubah ukuran font.',
      time: { created: t0 + 300 },
      metadata: { inspector: { elementSelector: '#hero' } },
    },
    {
      id: 'msg_a_3',
      type: 'assistant',
      time: { created: t0 + 320, completed: t0 + 420 },
      model: { providerID: 'acme', id: 'alpha-1', variant: 'high' },
      content: [{ type: 'text', text: 'Baik, spacing dirapikan.' }],
    },
    { id: 'msg_user_4', type: 'user', text: 'Sekarang versi mobile-nya.', time: { created: t0 + 500 } },
    {
      id: 'msg_a_4',
      type: 'assistant',
      time: { created: t0 + 520, completed: t0 + 620 },
      model: { providerID: 'acme', id: 'alpha-1', variant: 'high' },
      content: [{ type: 'text', text: 'Versi mobile selesai.' }],
    },
    {
      id: 'msg_user_5',
      type: 'user',
      text: 'Perbesar hero-nya.',
      time: { created: t0 + 700 },
      metadata: { inspector: { elementSelector: '#hero', screenshotAttached: true } },
    },
    {
      id: 'msg_a_5',
      type: 'assistant',
      time: { created: t0 + 720, completed: t0 + 820 },
      model: { providerID: 'acme', id: 'alpha-1', variant: 'high' },
      content: [{ type: 'text', text: 'Hero diperbesar.' }],
    },
  ]);

  // new session (header +)
  await page.locator('.header-actions .icon-btn.primary').click();
  await expect(page.locator('.session-title')).toHaveText('Sesi baru');
  await expect(page.locator('.empty-state.conversation-empty')).toBeVisible();
  await expect(page.locator('.model-button')).toContainText('Other Gamma Text');

  // rename the new session
  await page.locator('.session-trigger').click();
  await expect(page.locator('.session-popover')).toBeVisible();
  await expect(page.locator('.session-item')).toHaveCount(2);
  const activeItem = page.locator('.session-item.active');
  await activeItem.hover();
  await activeItem.locator('button[title="Ganti nama"]').click();
  const renameDialog = page.locator('.dialog.small');
  await expect(renameDialog).toBeVisible();
  await renameDialog.locator('input').fill('Fix Mobile Nav');
  await renameDialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.locator('.session-title')).toHaveText('Fix Mobile Nav');

  // duplicate the first session → fork on OpenCode + copy local
  await page.locator('.session-trigger').click();
  await expect(page.locator('.session-popover')).toBeVisible();
  const firstItem = page.locator('.session-item').filter({
    has: page.locator('.session-item-title', { hasText: /^Ubah spacing card ini menjadi lebih compact$/ }),
  });
  await expect(firstItem).toHaveCount(1);
  const forkP = bridge.waitForRpc('session.fork');
  const resyncForkP = bridge.waitForRpc('session.messages', (p) => p.sessionId === 'ses_fake_2');
  await firstItem.locator('button[title="Duplikat sesi"]').click();
  const forkCall = await forkP;
  expect(forkCall.params.sessionId).toBe(SID);
  await resyncForkP;
  await expect(page.locator('.session-title')).toHaveText('Ubah spacing card ini menjadi lebih compact (salinan)');
  await expect(page.locator('.msg-user .msg-user-text')).toHaveCount(5);
  await expect(page.locator('.msg-user .msg-user-text').first()).toHaveText('Ubah spacing card ini menjadi lebih compact');
  await expect(page.locator('.msg-assistant .md').last()).toContainText('Hero diperbesar.');
  await expect(page.locator('.msg-assistant')).toHaveCount(4);
  await expect(page.locator('.run-badge')).toHaveCount(0);
  await expect(page.locator('.stop-btn')).toHaveCount(0);
  // the duplicate inherits the model that was active on the source session at fork time
  await expect(page.locator('.model-button')).toContainText('Other Gamma Text');
  await page.locator('.session-trigger').click();
  await expect(page.locator('.session-popover')).toBeVisible();
  await expect(page.locator('.session-item')).toHaveCount(3);
  await expect(page.locator('.session-item.active .session-item-title')).toHaveText(
    'Ubah spacing card ini menjadi lebih compact (salinan)',
  );
  await page.screenshot({ path: path.join(SCREENS_DIR, '08-session-switcher.png') });

  // switch back to the original session → resync merges server messages
  const resyncOriginalP = bridge.waitForRpc('session.messages', (p) => p.sessionId === SID);
  await page
    .locator('.session-item')
    .filter({ has: page.locator('.session-item-title', { hasText: /^Ubah spacing card ini menjadi lebih compact$/ }) })
    .click();
  await resyncOriginalP;
  await expect(page.locator('.session-title')).toHaveText('Ubah spacing card ini menjadi lebih compact');
  await expect(page.locator('.msg-user .msg-user-text').first()).toContainText('Ubah spacing card ini menjadi lebih compact');
  await expect(page.locator('.msg-user .msg-user-text')).toHaveCount(5);
  await expect(page.locator('.msg-assistant .md').last()).toContainText('Hero diperbesar.');
  await expect(page.locator('.msg-assistant')).toHaveCount(4);
  await expect(page.locator('.msg-assistant').first()).toContainText('Spacing card sudah dikurangi.');
  await expect(page.locator('.model-button')).toContainText('Other Gamma Text');

  // delete the duplicate (local copy only; OpenCode sessions untouched)
  await page.locator('.session-trigger').click();
  const duplicateItem = page.locator('.session-item').filter({
    has: page.locator('.session-item-title', { hasText: /\(salinan\)$/ }),
  });
  await duplicateItem.locator('button[title="Hapus salinan lokal"]').click();
  const deleteDialog = page.locator('.dialog.small');
  await expect(deleteDialog).toContainText('Sesi OpenCode di komputer tidak ikut terhapus');
  await deleteDialog.getByRole('button', { name: 'Hapus salinan lokal' }).click();
  await expect(deleteDialog).toBeHidden();
  await page.locator('.session-trigger').click();
  await expect(page.locator('.session-item')).toHaveCount(2);
  expect(bridge.sessions.has('ses_fake_2')).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('.session-popover')).toBeHidden();

  // clear selected element
  await page.locator('.element-summary-actions button[aria-label="Hapus pilihan elemen"]').click();
  await expect(page.locator('.element-empty-text')).toHaveText('Belum ada elemen dipilih');
  await page.screenshot({ path: path.join(SCREENS_DIR, '09-final-state.png') });
});

test('persistence: sessions, timeline and model survive browser restart', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const first = await launch();
  const page = await openPanel(first.context, first.extensionId);
  await configureViaSettings(page, bridge);

  const SID = 'ses_fake_1';
  const createP = bridge.waitForRpc('session.create');
  const promptP = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Redesign homepage');
  await promptBox(page).press('Enter');
  await createP;
  await promptP;
  await tick(page);
  const t = Date.now();
  bridge.messagesBySession.set(SID, [
    { id: 'msg_user_1', type: 'user', text: 'Redesign homepage', time: { created: t - 50 } },
    {
      id: 'msg_a',
      type: 'assistant',
      time: { created: t, completed: t + 100 },
      model: { providerID: 'acme', id: 'beta-vision' },
      content: [{ type: 'text', text: 'Homepage baru siap ditinjau.' }],
    },
  ]);
  emitSimpleExchange(bridge, SID, 'msg_a', ['Homepage baru siap ditinjau.'], t);
  await expect(page.locator('.assistant-status.done')).toBeVisible();
  await expect(page.locator('.msg-assistant .md')).toContainText('Homepage baru siap ditinjau.');

  // switch model so the preference must persist too
  await page.locator('.model-button').click();
  const switchP = bridge.waitForRpc('session.switchModel');
  await page.locator('.model-item').filter({ hasText: 'Acme Alpha' }).click();
  await switchP;
  await expect(page.locator('.model-button')).toContainText('Acme Alpha');
  await page.waitForTimeout(600); // let debounced timeline/session writes flush

  // close the whole browser, relaunch with the same profile
  await first.context.close();
  await tick(page, 300).catch(() => undefined);

  const getP = bridge.waitForRpc('session.get', (p) => p.sessionId === SID);
  const messagesP = bridge.waitForRpc('session.messages', (p) => p.sessionId === SID);
  const second = await launch(first.profileDir);
  const page2 = await openPanel(second.context, second.extensionId);

  await expect(page2.locator('.header .status-pill.link-connected')).toHaveCount(2, { timeout: 15_000 });
  await getP;
  await messagesP;
  await expect(page2.locator('.session-title')).toHaveText('Redesign homepage');
  await expect(page2.locator('.msg-user .msg-user-text')).toHaveText('Redesign homepage');
  await expect(page2.locator('.msg-assistant .md')).toContainText('Homepage baru siap ditinjau.');
  await expect(page2.locator('.assistant-status.done')).toBeVisible();
  await expect(page2.locator('.model-button')).toContainText('Acme Alpha');
  await expect(page2.locator('.project-bar .project-name')).toHaveText('toko-demo');
  await page2.screenshot({ path: path.join(SCREENS_DIR, '10-restored-after-restart.png') });
});

test('missing OpenCode session → continue with handoff summary', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const { context, extensionId } = await launch();
  const page = await openPanel(context, extensionId);
  await configureViaSettings(page, bridge);

  const SID = 'ses_fake_1';
  const createP = bridge.waitForRpc('session.create');
  const promptP = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Perbaiki navbar responsive');
  await promptBox(page).press('Enter');
  await createP;
  await promptP;
  await tick(page);
  const t = Date.now();
  bridge.messagesBySession.set(SID, [
    { id: 'msg_user_1', type: 'user', text: 'Perbaiki navbar responsive', time: { created: t - 50 } },
    {
      id: 'msg_a',
      type: 'assistant',
      time: { created: t, completed: t + 100 },
      model: { providerID: 'acme', id: 'beta-vision' },
      content: [{ type: 'text', text: 'Navbar sudah diperbaiki di Navbar.jsx.' }],
      snapshot: { files: ['src/Navbar.jsx'] },
    },
  ]);
  bridge.diffFiles = [{ file: 'src/Navbar.jsx', patch: '', additions: 8, deletions: 3, status: 'modified' }];
  emitSimpleExchange(bridge, SID, 'msg_a', ['Navbar sudah diperbaiki di Navbar.jsx.'], t);
  await expect(page.locator('.assistant-status.done')).toBeVisible();

  await page.waitForTimeout(200); // let the completion checkpoint reach IndexedDB
  // OpenCode forgets the session; reloading the sidebar triggers resync → missing
  bridge.missingSessions.add(SID);
  const lookupP = bridge.waitForRpc('session.get', (p) => p.sessionId === SID);
  await page.reload();
  await expect(page.locator('.app')).toBeVisible();
  await lookupP;
  const banner = page.locator('.notice-banner.warning');
  await expect(banner).toContainText('Sesi OpenCode tidak ditemukan');
  await expect(page.locator('.run-badge.warn')).toContainText('Perlu lanjut');
  await expect(page.locator('.msg-assistant .md')).toContainText('Navbar sudah diperbaiki'); // cached history still visible
  await page.screenshot({ path: path.join(SCREENS_DIR, '11-missing-session.png') });

  await banner.getByRole('button', { name: 'Lanjutkan dengan ringkasan' }).click();
  await expect(banner).toBeHidden();
  await expect(page.locator('.msg-system').last()).toContainText('sesi OpenCode baru dengan ringkasan konteks');
  await expect(page.locator('.composer-note')).toContainText('Ringkasan konteks sesi sebelumnya');

  const newCreateP = bridge.waitForRpc('session.create');
  const newPromptP = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Lanjutkan ke halaman produk');
  await promptBox(page).press('Enter');
  const newCreate = await newCreateP;
  expect(newCreate.params).toMatchObject({ directory: 'C:/demo/toko', title: 'Perbaiki navbar responsive' });
  const newPrompt = await newPromptP;
  expect(newPrompt.params.sessionId).toBe('ses_fake_2');
  expect(newPrompt.params.text).toContain('<session_handoff>');
  expect(newPrompt.params.text).toContain('Perbaiki navbar responsive');
  expect(newPrompt.params.text).toContain('src/Navbar.jsx');
  expect(newPrompt.params.text).toContain('Navbar sudah diperbaiki di Navbar.jsx.');
  expect(newPrompt.params.text.endsWith('Lanjutkan ke halaman produk')).toBe(true);
  expect(newPrompt.params.metadata).toMatchObject({ inspector: { handoff: true } });
  await expect(page.locator('.composer-note')).toHaveCount(0);
  await expect(page.locator('.msg-user').last().locator('.ctx-chip')).toContainText('Ringkasan sesi sebelumnya');

  await tick(page);
  emitSimpleExchange(bridge, 'ses_fake_2', 'msg_a_handoff', ['Melanjutkan di sesi baru.'], Date.now());
  await expect(page.locator('.msg-assistant .md').last()).toContainText('Melanjutkan di sesi baru.');
  await page.screenshot({ path: path.join(SCREENS_DIR, '12-handoff-continued.png') });
});

test('reconnect: bridge restart resyncs active session; bad token is reported', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const { context, extensionId } = await launch();
  const page = await openPanel(context, extensionId);
  await configureViaSettings(page, bridge);

  const SID = 'ses_fake_1';
  const createP = bridge.waitForRpc('session.create');
  const promptP = bridge.waitForRpc('session.prompt');
  await promptBox(page).fill('Cek halaman about');
  await promptBox(page).press('Enter');
  await createP;
  await promptP;
  await tick(page);
  const t = Date.now();
  bridge.messagesBySession.set(SID, [
    { id: 'msg_user_1', type: 'user', text: 'Cek halaman about', time: { created: t - 50 } },
    {
      id: 'msg_a',
      type: 'assistant',
      time: { created: t, completed: t + 100 },
      model: { providerID: 'acme', id: 'beta-vision' },
      content: [{ type: 'text', text: 'Halaman about aman.' }],
    },
  ]);
  emitSimpleExchange(bridge, SID, 'msg_a', ['Halaman about aman.'], t);
  await expect(page.locator('.assistant-status.done')).toBeVisible();

  // ---- bridge goes away
  await bridge.stop();
  await expect(page.locator('.header .status-pill.link-disconnected')).toHaveCount(2, { timeout: 10_000 }).catch(async () => {
    await expect(page.locator('.header .status-pill.link-disconnected').first()).toBeVisible({ timeout: 10_000 });
  });
  await expect(page.locator('.composer-warning')).toContainText('Local Bridge');
  await page.screenshot({ path: path.join(SCREENS_DIR, '13-bridge-disconnected.png') });

  // ---- bridge comes back on the same port → client reconnects and resyncs
  await bridge.restart();
  const resyncP = bridge.waitForRpc('session.messages', (p) => p.sessionId === SID, 20_000);
  await expect(page.locator('.header .status-pill.link-connected')).toHaveCount(2, { timeout: 20_000 });
  await resyncP;
  await expect(page.locator('.composer-warning')).toHaveCount(0);
  await expect(page.locator('.msg-assistant .md')).toContainText('Halaman about aman.');

  // ---- wrong token → explicit auth error, no endless spinner
  await page.locator('.header-actions button[title="Pengaturan"]').click();
  const dialog = page.locator('.dialog.settings');
  await expect(dialog).toBeVisible();
  const connection = dialog.locator('.settings-section').nth(0);
  await connection.locator('input').nth(1).fill('wrong-token-xxxxxxxxxxxxxxxx');
  await connection.getByRole('button', { name: 'Simpan & sambung ulang' }).click();
  await expect(connection.locator('.field-error')).toContainText('Token ditolak Local Bridge', { timeout: 10_000 });
  await expect(page.locator('.header .status-pill.link-connected')).toHaveCount(0);
  await page.screenshot({ path: path.join(SCREENS_DIR, '14-bad-token.png') });

  // ---- fix token → reconnects again
  const resyncP2 = bridge.waitForRpc('session.messages', (p) => p.sessionId === SID, 20_000);
  await connection.locator('input').nth(1).fill(bridge.token);
  await connection.getByRole('button', { name: 'Simpan & sambung ulang' }).click();
  await expect(page.locator('.header .status-pill.link-connected')).toHaveCount(2, { timeout: 15_000 });
  await resyncP2;
  await dialog.locator('.settings-foot').getByRole('button', { name: 'Tutup' }).click();
  await expect(dialog).toBeHidden();
});
