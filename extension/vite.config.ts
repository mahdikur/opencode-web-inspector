import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import { chromeManifest, firefoxManifest } from './manifest.config';

/**
 * CRXJS bundles panel HTML only for `side_panel.default_path`, which the
 * Firefox source manifest keeps as a build-time hint. Firefox itself must only
 * receive `sidebar_action`, so drop the Chrome-only key from the written
 * manifest (CRXJS emits the manifest at the very end of the bundle phase).
 */
function firefoxManifestCleanup(): Plugin {
  return {
    name: 'inspector:firefox-manifest-cleanup',
    apply: 'build',
    writeBundle(options) {
      const outDir = options.dir ?? resolve('dist-firefox');
      const file = resolve(outDir, 'manifest.json');
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      delete manifest.side_panel;
      delete manifest.minimum_chrome_version;
      writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const firefox = mode === 'firefox';
  return {
    plugins: [
      react(),
      crx({
        manifest: firefox ? firefoxManifest : chromeManifest,
        browser: firefox ? 'firefox' : 'chrome',
      }),
      ...(firefox ? [firefoxManifestCleanup()] : []),
    ],
    build: {
      outDir: firefox ? 'dist-firefox' : 'dist',
      emptyOutDir: true,
      target: firefox ? 'firefox140' : 'chrome116',
    },
    server: {
      port: firefox ? 5175 : 5174,
      strictPort: true,
    },
  };
});
