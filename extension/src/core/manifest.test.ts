import { describe, expect, it } from 'vitest';
import { chromeManifest, firefoxManifest } from '../../manifest.config';

type ManifestShape = Record<string, any>;

describe('browser manifests', () => {
  it('Chrome build uses the Side Panel API and a module service worker', () => {
    const manifest = chromeManifest as unknown as ManifestShape;
    expect(manifest.side_panel?.default_path).toBe('src/sidepanel/index.html');
    expect(manifest.sidebar_action).toBeUndefined();
    expect(manifest.background?.service_worker).toBe('src/background/index.ts');
    expect(manifest.permissions).toContain('sidePanel');
    expect(manifest.minimum_chrome_version).toBe('116');
  });

  it('Firefox build uses sidebar_action, an event page and a stable Gecko id', () => {
    const manifest = firefoxManifest as unknown as ManifestShape;
    expect(manifest.sidebar_action?.default_panel).toBe('src/sidepanel/index.html');
    expect(manifest.background?.scripts).toEqual(['src/background/index.ts']);
    expect(manifest.background?.service_worker).toBeUndefined();
    expect(manifest.permissions).not.toContain('sidePanel');
    expect(manifest.permissions).toEqual(expect.arrayContaining(['storage', 'tabs', 'scripting']));
    expect(manifest.minimum_chrome_version).toBeUndefined();
    expect(manifest.browser_specific_settings?.gecko?.id).toMatch(/^\{[0-9a-f-]+\}$/i);
    expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe('140.0');
    expect(manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required).toEqual(['none']);
    expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
  });
});
