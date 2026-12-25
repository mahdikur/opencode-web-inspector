import { defineManifest } from '@crxjs/vite-plugin';
import pkg from './package.json';

const ICONS = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
  128: 'icons/icon-128.png',
};

const ACTION_ICONS = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
};

const SHARED = {
  manifest_version: 3,
  name: 'OpenCode Inspector',
  short_name: 'Inspector',
  version: pkg.version,
  description:
    'Sidebar workspace for OpenCode: persistent AI sessions, model selection, and visual element context from your local dev pages.',
  icons: ICONS,
  action: {
    default_title: 'Buka OpenCode Inspector',
    default_icon: ACTION_ICONS,
  },
  permissions: ['storage', 'tabs', 'scripting'],
  host_permissions: ['http://localhost/*', 'http://127.0.0.1/*'],
  optional_host_permissions: ['http://*/*', 'https://*/*'],
};

export const chromeManifest = defineManifest({
  ...SHARED,
  minimum_chrome_version: '116',
  side_panel: {
    default_path: 'src/sidepanel/index.html',
  },
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  permissions: ['sidePanel', ...SHARED.permissions],
});

// Firefox loads the same React workspace through `sidebar_action`. The
// background is a non-persistent event page (`background.scripts`) because
// Firefox does not run Manifest V3 `background.service_worker` scripts.
//
// CRXJS only discovers HTML entry points listed in `side_panel`, so the source
// manifest keeps `side_panel` to bundle the panel HTML. `vite.config.ts`
// removes it from the final Firefox manifest.
const firefoxManifestSource = {
  ...SHARED,
  sidebar_action: {
    default_panel: 'src/sidepanel/index.html',
    default_title: 'OpenCode Inspector',
    default_icon: ACTION_ICONS,
    open_at_install: false,
  },
  side_panel: {
    default_path: 'src/sidepanel/index.html',
  },
  background: {
    scripts: ['src/background/index.ts'],
  },
  browser_specific_settings: {
    gecko: {
      id: '{a3f0f4b2-7a8e-4c6d-9b2f-5c1e8d3a9f01}',
      strict_min_version: '140.0',
      data_collection_permissions: {
        required: ['none'],
      },
    },
  },
};

export const firefoxManifest = defineManifest(
  firefoxManifestSource as unknown as Parameters<typeof defineManifest>[0],
);

export default chromeManifest;
