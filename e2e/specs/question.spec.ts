import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeBridge } from '../fakeBridge';

const EXT_PATH = path.resolve(__dirname, '../../extension/dist');
const SCREENS_DIR = path.resolve(__dirname, '../screens');
mkdirSync(SCREENS_DIR, { recursive: true });
const VIEWPORT = { width: 432, height: 920 };

const cleanupFns: Array<() => Promise<void>> = [];

function makeProfileDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'inspector-question-e2e-'));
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
  await expect(project).not.toContainText('Folder project lokal');
  await expect(project.locator('.project-result')).toContainText('toko-demo', { timeout: 15_000 });
  await expect(page.locator('.project-bar .project-name')).toHaveText('toko-demo');
  await dialog.locator('.settings-foot').getByRole('button', { name: 'Tutup' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.model-button')).toContainText('Acme Beta Vision', { timeout: 15_000 });
  await expect(page.locator('.empty-state.conversation-empty')).toBeVisible();
}

function makeQuestionForm(sessionID: string, id: string) {
  return {
    id,
    sessionID,
    title: 'Questions',
    metadata: { kind: 'question', tool: { messageID: 'msg_q', id: 'call_q' } },
    fields: [
      {
        key: 'q0',
        title: 'Halaman target',
        description:
          'Halaman mana yang ingin di-redesign mengikuti panduan 48-panduan-halaman-list-tabel-filter.md?',
        type: 'string',
        options: [
          {
            value: 'Permintaan Ambulans (Recommended)',
            label: 'Permintaan Ambulans (Recommended)',
            description: '/ambulance-requests — tab SIMRS yang baru dibuka; masih memakai card-in-card',
          },
          { value: 'Data Pasien', label: 'Data Pasien', description: '/patients — halaman daftar pasien' },
          { value: 'Sebutkan halaman lain', label: 'Sebutkan halaman lain', description: 'Saya akan menyesuaikan' },
        ],
        custom: true,
      },
    ],
  };
}

test.afterEach(async () => {
  for (const fn of cleanupFns.splice(0).reverse()) {
    await fn().catch(() => undefined);
  }
});

test('question tool form can be answered, skipped, and restored after reload', async () => {
  test.setTimeout(180_000);
  const bridge = await startBridge();
  const { context, extensionId } = await launch();
  const page = await openPanel(context, extensionId);
  await configureViaSettings(page, bridge);
  // Let the "Menyambung ke Local Bridge…" toast expire so the documentation screenshot stays clean.
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 });

  const promptP = bridge.waitForRpc('session.prompt');
  const promptBox = page.getByLabel('Instruksi untuk OpenCode');
  await promptBox.fill('Redesign halaman daftar pasien mengikuti panduan.');
  await promptBox.press('Enter');
  const prompt = await promptP;
  const SID = prompt.params.sessionId as string;

  // 1. OpenCode's `question` tool arrives as a form.created event.
  bridge.emitOpencode('form.created', { form: makeQuestionForm(SID, 'frm_q1') });
  const card = page.locator('.question-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.question-eyebrow')).toHaveText('OpenCode bertanya');
  await expect(card.locator('.question-title')).toHaveText('Halaman target');
  await expect(card.locator('.question-desc')).toContainText('Halaman mana yang ingin di-redesign');
  await expect(card.locator('.question-option')).toHaveCount(3);
  await expect(card.locator('.question-input')).toBeVisible();
  await expect(page.locator('.run-badge')).toContainText('Menunggu jawaban');
  await expect(page.locator('.assistant-pending')).toHaveCount(0);
  const submit = card.getByRole('button', { name: 'Kirim jawaban' });
  await expect(submit).toBeDisabled();
  await expect(card.locator('.question-submit')).toHaveAttribute('title', /Halaman target/);
  await page.screenshot({ path: path.join(SCREENS_DIR, '16-question-form.png') });

  await card.locator('.question-option').filter({ hasText: 'Data Pasien' }).click();
  await expect(card.locator('.question-option.selected')).toContainText('Data Pasien');
  await expect(submit).toBeEnabled();

  const replyP = bridge.waitForRpc('form.reply');
  await submit.click();
  const reply = await replyP;
  expect(reply.params).toEqual({ sessionId: SID, formId: 'frm_q1', answer: { q0: 'Data Pasien' } });
  await expect(card).toHaveCount(0);
  bridge.emitOpencode('form.replied', {
    sessionID: SID,
    id: 'frm_q1',
    answer: { q0: 'Data Pasien' },
  });

  // 2. Free-form custom answer.
  bridge.emitOpencode('form.created', { form: makeQuestionForm(SID, 'frm_q2') });
  await expect(card).toBeVisible();
  await card.locator('.question-input').fill('Halaman IGD (custom)');
  await expect(card.locator('.question-option.selected')).toHaveCount(0);
  const reply2P = bridge.waitForRpc('form.reply');
  await card.getByRole('button', { name: 'Kirim jawaban' }).click();
  const reply2 = await reply2P;
  expect(reply2.params).toEqual({ sessionId: SID, formId: 'frm_q2', answer: { q0: 'Halaman IGD (custom)' } });
  await expect(card).toHaveCount(0);
  bridge.emitOpencode('form.replied', {
    sessionID: SID,
    id: 'frm_q2',
    answer: { q0: 'Halaman IGD (custom)' },
  });

  // 3. A pending form is restored from session.form.list after the panel reloads.
  bridge.formsBySession.set(SID, [makeQuestionForm(SID, 'frm_q3')]);
  const resyncP = bridge.waitForRpc('form.list', (params) => params.sessionId === SID);
  await page.reload();
  await expect(page.locator('.app')).toBeVisible();
  await resyncP;
  await expect(card).toBeVisible();
  await expect(card.locator('.question-title')).toHaveText('Halaman target');

  // 4. Skipping cancels the form on OpenCode.
  const cancelP = bridge.waitForRpc('form.cancel');
  await card.getByRole('button', { name: 'Lewati' }).click();
  const cancel = await cancelP;
  expect(cancel.params).toMatchObject({ sessionId: SID, formId: 'frm_q3' });
  await expect(card).toHaveCount(0);
  await expect(page.locator('.question-stack')).toHaveCount(0);
});
