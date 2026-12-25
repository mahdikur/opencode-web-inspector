import type { AppSettings, ModelPreferences, StoredProjectCache, ThemeSetting } from './types';
import { ext } from './browserApi';
import { DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT } from '@inspector/protocol';

export const STORAGE_KEYS = {
  settings: 'inspector.settings',
  sessions: 'inspector.sessions',
  activeSessionId: 'inspector.activeSessionId',
  preferences: 'inspector.preferences',
  projectCache: 'inspector.projectCache',
  pendingSelection: 'inspector.pendingSelection',
} as const;

export const DEFAULT_BRIDGE_URL = `ws://${DEFAULT_BRIDGE_HOST}:${DEFAULT_BRIDGE_PORT}/ws`;

export const DEFAULT_SETTINGS: AppSettings = {
  bridgeUrl: DEFAULT_BRIDGE_URL,
  token: '',
  theme: 'dark',
};

export const DEFAULT_PREFERENCES: ModelPreferences = {
  lastUsedModel: null,
  projectDefaults: {},
};

export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

/** WebExtension storage.local / storage.session adapter (Chrome & Firefox). */
export function createChromeStore(area: 'local' | 'session'): KeyValueStore {
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const result = await ext.storage[area].get(key);
      return result[key] as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      await ext.storage[area].set({ [key]: value });
    },
    async remove(key: string): Promise<void> {
      await ext.storage[area].remove(key);
    },
  };
}

/** In-memory store used by tests (and as a safe fallback). */
export function createMemoryStore(initial: Record<string, unknown> = {}): KeyValueStore {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    async get<T>(key: string): Promise<T | undefined> {
      return data.get(key) as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      data.set(key, value);
    },
    async remove(key: string): Promise<void> {
      data.delete(key);
    },
  };
}

function sanitizeTheme(value: unknown): ThemeSetting {
  return value === 'light' || value === 'system' || value === 'dark' ? value : 'dark';
}

export function normalizeSettings(raw: Partial<AppSettings> | undefined | null): AppSettings {
  return {
    bridgeUrl: typeof raw?.bridgeUrl === 'string' && raw.bridgeUrl.trim() ? raw.bridgeUrl.trim() : DEFAULT_SETTINGS.bridgeUrl,
    token: typeof raw?.token === 'string' ? raw.token : '',
    theme: sanitizeTheme(raw?.theme),
  };
}

export async function loadSettings(store: KeyValueStore): Promise<AppSettings> {
  const raw = await store.get<Partial<AppSettings>>(STORAGE_KEYS.settings);
  return normalizeSettings(raw);
}

export async function saveSettings(store: KeyValueStore, settings: AppSettings): Promise<void> {
  await store.set(STORAGE_KEYS.settings, normalizeSettings(settings));
}

export function normalizePreferences(raw: Partial<ModelPreferences> | undefined | null): ModelPreferences {
  const defaults: Record<string, { providerID: string; id: string; variant?: string }> = {};
  if (raw?.projectDefaults && typeof raw.projectDefaults === 'object') {
    for (const [key, value] of Object.entries(raw.projectDefaults)) {
      if (value && typeof value.providerID === 'string' && typeof value.id === 'string') {
        defaults[key] =
          typeof value.variant === 'string' && value.variant
            ? { providerID: value.providerID, id: value.id, variant: value.variant }
            : { providerID: value.providerID, id: value.id };
      }
    }
  }
  const last = raw?.lastUsedModel;
  const lastUsedModel =
    last && typeof last.providerID === 'string' && typeof last.id === 'string'
      ? last.variant
        ? { providerID: last.providerID, id: last.id, variant: last.variant }
        : { providerID: last.providerID, id: last.id }
      : null;
  return { lastUsedModel, projectDefaults: defaults };
}

export async function loadPreferences(store: KeyValueStore): Promise<ModelPreferences> {
  return normalizePreferences(await store.get<Partial<ModelPreferences>>(STORAGE_KEYS.preferences));
}

export async function savePreferences(store: KeyValueStore, preferences: ModelPreferences): Promise<void> {
  await store.set(STORAGE_KEYS.preferences, preferences);
}

export async function loadProjectCache(store: KeyValueStore): Promise<StoredProjectCache | null> {
  const raw = await store.get<StoredProjectCache>(STORAGE_KEYS.projectCache);
  if (!raw || typeof raw !== 'object' || !raw.project || typeof raw.project.directory !== 'string') return null;
  return raw;
}

export function resolveEffectiveTheme(theme: ThemeSetting, systemPrefersDark: boolean): 'dark' | 'light' {
  if (theme === 'system') return systemPrefersDark ? 'dark' : 'light';
  return theme;
}

export function applyTheme(theme: ThemeSetting): void {
  if (typeof document === 'undefined') return;
  const prefersDark =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true;
  document.documentElement.dataset.theme = resolveEffectiveTheme(theme, prefersDark);
}
