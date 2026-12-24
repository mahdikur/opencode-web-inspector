#!/usr/bin/env node
/**
 * Packages extension/dist into a clean ZIP for the Chrome Web Store.
 * Only files inside extension/dist are shipped (no source, tests, docs or configs).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'extension', 'dist');
const releaseDir = join(root, 'release');

if (!existsSync(join(dist, 'manifest.json'))) {
  console.error('extension/dist/manifest.json tidak ditemukan. Jalankan `npm run ext:build` terlebih dahulu.');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const out = join(releaseDir, `opencode-inspector-v${pkg.version}.zip`);
mkdirSync(releaseDir, { recursive: true });
rmSync(out, { force: true });

if (process.platform === 'win32') {
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `Compress-Archive -Path '${dist}\\*' -DestinationPath '${out}' -Force`],
    { stdio: 'inherit' },
  );
} else {
  execFileSync('zip', ['-r', out, '.'], { cwd: dist, stdio: 'inherit' });
}

const sizeKb = (statSync(out).size / 1024).toFixed(1);
console.log(`\nPackaged: ${out} (${sizeKb} KB)`);
