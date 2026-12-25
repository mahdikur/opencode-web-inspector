import { afterEach, describe, expect, it } from 'vitest';
import { ext, extensionApi, isFirefox, type ExtensionApi } from './browserApi';

const scope = globalThis as unknown as { browser?: unknown; chrome?: unknown };

afterEach(() => {
  delete scope.browser;
  delete scope.chrome;
});

describe('cross-browser WebExtension API', () => {
  it('prefers the promise-based browser namespace when both exist (Firefox)', () => {
    const browserApi = { marker: 'browser' };
    const chromeApi = { marker: 'chrome' };
    scope.browser = browserApi;
    scope.chrome = chromeApi;
    expect(extensionApi()).toBe(browserApi);
    expect((ext as unknown as { marker: string }).marker).toBe('browser');
    expect(isFirefox()).toBe(true);
  });

  it('falls back to chrome when browser is absent (Chrome/Chromium)', () => {
    const chromeApi = { marker: 'chrome' };
    scope.chrome = chromeApi;
    expect(extensionApi()).toBe(chromeApi);
    expect((ext as unknown as { marker: string }).marker).toBe('chrome');
    expect(isFirefox()).toBe(false);
  });

  it('binds top-level functions to the resolved namespace', () => {
    const browserApi = {
      marker: 'browser',
      getURL: function (this: { marker: string }, path: string) {
        return `${this.marker}:${path}`;
      },
    };
    scope.browser = browserApi;
    expect((ext as unknown as { getURL: (path: string) => string }).getURL('/x')).toBe('browser:/x');
  });

  it('throws a descriptive error outside a WebExtension runtime', () => {
    expect(() => extensionApi()).toThrow(/WebExtension API tidak tersedia/);
  });

  it('exposes Firefox sidebarAction through the shared type', () => {
    const browserApi = {
      sidebarAction: { open: async () => undefined, close: async () => undefined, toggle: async () => undefined },
    } as unknown as ExtensionApi;
    scope.browser = browserApi;
    expect(typeof ext.sidebarAction?.toggle).toBe('function');
  });
});
