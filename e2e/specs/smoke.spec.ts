import { test, chromium } from '@playwright/test';
import path from 'node:path';

test('smoke: extension loads and side panel page renders', async () => {
  const ext = path.resolve(__dirname, '../../extension/dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-first-run'],
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 20000 });
    const id = new URL(sw.url()).host;
    console.log('extension id:', id);
    const page = await context.newPage();
    page.on('console', (msg) => console.log('[page]', msg.type(), msg.text().slice(0, 300)));
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.goto(`chrome-extension://${id}/src/sidepanel/index.html`);
    await page.waitForTimeout(2000);
    console.log('title:', await page.title());
    console.log('body:', (await page.locator('body').innerText()).slice(0, 500).replace(/\n/g, ' | '));
    await page.screenshot({ path: path.join(__dirname, '..', 'test-results', 'smoke.png') });
  } finally {
    await context.close();
  }
});
