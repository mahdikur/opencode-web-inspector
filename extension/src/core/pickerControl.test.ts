import { afterEach, describe, expect, it } from 'vitest';
import { normalizeSelection, originPatternForUrl, startPicker, toSessionElement } from './pickerControl';

const RAW = {
  tag: 'section',
  id: 'hero',
  classes: ['hero', 'compact'],
  selector: '#hero',
  textPreview: 'Toko Demo',
  attributes: { role: 'banner' },
  rect: { x: 10, y: 20, width: 300, height: 120 },
  viewport: { width: 1280, height: 800, dpr: 1 },
  pageUrl: 'http://localhost:5199/',
  pageTitle: 'Toko Demo',
  screenshot: null,
  component: null,
  capturedAt: 1700000000000,
  tabId: 42,
  receivedAt: 1700000000500,
};

describe('selection tab persistence', () => {
  it('keeps the originating tabId when normalizing a selection', () => {
    const normalized = normalizeSelection(RAW);
    expect(normalized?.tabId).toBe(42);
  });

  it('keeps tabId on the session element so the processing highlight can find the tab later', () => {
    const normalized = normalizeSelection(RAW)!;
    const element = toSessionElement(normalized);
    expect(element.tabId).toBe(42);
    expect(element.selector).toBe('#hero');
  });

  it('preserves shadow DOM selector paths when normalizing a selection', () => {
    const normalized = normalizeSelection({ ...RAW, shadowPath: ['#host', 'button.cta'] });
    expect(normalized?.shadowPath).toEqual(['#host', 'button.cta']);
    expect(toSessionElement(normalized!).shadowPath).toEqual(['#host', 'button.cta']);
  });

  it('drops only the transient receivedAt field', () => {
    const normalized = normalizeSelection(RAW)!;
    const element = toSessionElement(normalized);
    expect(Object.prototype.hasOwnProperty.call(element, 'receivedAt')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(element, 'tabId')).toBe(true);
  });

  it('leaves tabId unset when the selection did not come from a tab', () => {
    const { tabId: _tabId, ...withoutTab } = RAW;
    const normalized = normalizeSelection(withoutTab);
    expect(normalized?.tabId).toBeUndefined();
    expect(toSessionElement(normalized!).tabId).toBeUndefined();
  });
});

describe('origin patterns for site permission requests', () => {
  it('drops port and path so Firefox/Chrome match patterns stay portable', () => {
    expect(originPatternForUrl('http://localhost:5199/checkout?x=1')).toBe('http://localhost/*');
    expect(originPatternForUrl('https://example.com:8443/a/b')).toBe('https://example.com/*');
  });

  it('rejects non-http(s) and malformed URLs', () => {
    expect(originPatternForUrl('chrome://extensions')).toBeNull();
    expect(originPatternForUrl('about:debugging')).toBeNull();
    expect(originPatternForUrl('not a url')).toBeNull();
  });
});

describe('startPicker cross-browser flow', () => {
  const scope = globalThis as unknown as { browser?: unknown; chrome?: unknown };

  afterEach(() => {
    delete scope.browser;
    delete scope.chrome;
  });

  function installFakeBrowser() {
    const calls: string[] = [];
    const requestedOrigins: string[][] = [];
    const fake = {
      permissions: {
        request: async ({ origins }: { origins: string[] }) => {
          calls.push('permissions.request');
          requestedOrigins.push(origins);
          return true;
        },
      },
      scripting: {
        executeScript: async () => {
          calls.push('scripting.executeScript');
          return [];
        },
      },
      tabs: {
        query: async () => {
          calls.push('tabs.query');
          return [{ id: 7, url: 'http://localhost:5199/' }];
        },
      },
    };
    scope.browser = fake;
    return { calls, requestedOrigins };
  }

  it('uses a cached target without calling tabs.query before permissions.request', async () => {
    const { calls, requestedOrigins } = installFakeBrowser();
    const result = await startPicker({ tabId: 12, url: 'http://localhost:5199/demo' });
    expect(result).toEqual({ ok: true, tabId: 12 });
    expect(calls).toEqual(['permissions.request', 'scripting.executeScript']);
    expect(requestedOrigins).toEqual([['http://localhost/*']]);
  });

  it('falls back to querying the active tab when no target is cached', async () => {
    const { calls } = installFakeBrowser();
    const result = await startPicker();
    expect(result).toEqual({ ok: true, tabId: 7 });
    expect(calls).toEqual(['tabs.query', 'permissions.request', 'scripting.executeScript']);
  });

  it('rejects browser-internal URLs before asking for permissions', async () => {
    const { calls } = installFakeBrowser();
    const result = await startPicker({ tabId: 3, url: 'about:debugging' });
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
