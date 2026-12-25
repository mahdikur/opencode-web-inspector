/**
 * Cross-browser WebExtension API accessor.
 *
 * Chrome/Chromium exposes `chrome.*` with promise support in Manifest V3.
 * Firefox exposes both namespaces, but only `browser.*` returns promises from
 * every API (the compatibility `chrome.*` namespace is callback-based).
 *
 * `ext` resolves lazily so unit tests can run in Node without a WebExtension
 * runtime, and so tests can inject a fake `globalThis.browser`/`chrome`.
 */

export interface SidebarActionApi {
  open(): Promise<void>;
  close(): Promise<void>;
  toggle(): Promise<void>;
  isOpen?(): Promise<boolean>;
}

export type ExtensionApi = typeof chrome & {
  /** Firefox-only sidebar API (Manifest key: `sidebar_action`). */
  sidebarAction?: SidebarActionApi;
};

export function extensionApi(): ExtensionApi {
  const scope = globalThis as unknown as { browser?: ExtensionApi; chrome?: ExtensionApi };
  const api = scope.browser ?? scope.chrome;
  if (!api) throw new Error('WebExtension API tidak tersedia di lingkungan ini.');
  return api;
}

export const ext: ExtensionApi = new Proxy({} as ExtensionApi, {
  get(_target, prop) {
    const api = extensionApi() as unknown as Record<PropertyKey, unknown>;
    const value = api[prop];
    return typeof value === 'function' ? value.bind(api) : value;
  },
});

/** True when running inside Firefox (or another Gecko-based browser). */
export function isFirefox(): boolean {
  const scope = globalThis as unknown as { browser?: ExtensionApi; chrome?: ExtensionApi };
  return typeof scope.browser !== 'undefined' && typeof scope.chrome !== 'undefined';
}
