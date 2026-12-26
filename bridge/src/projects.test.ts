import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectProject, locateProject } from './projects.js';

const dirs: string[] = [];
const envBackup = {
  roots: process.env.INSPECTOR_WEB_ROOTS,
  cache: process.env.INSPECTOR_PROJECT_CACHE,
};

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'inspector-project-'));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return dir;
}

/** Temporary web root with one folder per project, plus an isolated locate cache. */
function webRoot(projects: Record<string, Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'inspector-webroot-'));
  dirs.push(root);
  for (const [folder, files] of Object.entries(projects)) {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(root, folder, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
  }
  process.env.INSPECTOR_WEB_ROOTS = root;
  const cache = join(root, '..', `inspector-locate-cache-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  process.env.INSPECTOR_PROJECT_CACHE = cache;
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (envBackup.roots === undefined) delete process.env.INSPECTOR_WEB_ROOTS;
  else process.env.INSPECTOR_WEB_ROOTS = envBackup.roots;
  if (envBackup.cache === undefined) delete process.env.INSPECTOR_PROJECT_CACHE;
  else process.env.INSPECTOR_PROJECT_CACHE = envBackup.cache;
});

describe('detectProject', () => {
  it('detects Vite + React and renders a dev URL', async () => {
    const dir = fixture({
      'package.json': JSON.stringify({
        name: 'my-shop',
        scripts: { dev: 'vite --port 5199' },
        dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: { vite: '^7.0.0' },
      }),
    });
    const project = await detectProject(dir);
    expect(project.name).toBe('my-shop');
    expect(project.framework).toBe('vite-react');
    expect(project.frameworkLabel).toBe('Vite + React');
    expect(project.devUrl).toBe('http://localhost:5199');
    expect(project.devServer).toBe('offline');
    expect(project.directory).toBe(dir);
    expect(project.id).toMatch(/^[a-f0-9]{12}$/);
  });

  it('detects Next.js on the default port 3000', async () => {
    const dir = fixture({
      'package.json': JSON.stringify({ dependencies: { next: '^15.0.0', react: '^19.0.0' } }),
    });
    const project = await detectProject(dir);
    expect(project.framework).toBe('next');
    expect(project.frameworkLabel).toBe('Next.js');
    expect(project.devUrl).toBe('http://localhost:3000');
    expect(project.name).toBeTruthy();
  });

  it('detects Laravel from composer + artisan', async () => {
    const dir = fixture({
      'artisan': '#!/usr/bin/env php',
      'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0' } }),
    });
    const project = await detectProject(dir);
    expect(project.framework).toBe('laravel');
    expect(project.frameworkLabel).toBe('Laravel');
    expect(project.devUrl).toBe('http://localhost:8000');
    expect(project.name).toMatch(/inspector-project-/);
  });

  it('falls back to unknown when nothing matches', async () => {
    const dir = fixture({ 'README.md': '# hello' });
    const project = await detectProject(dir);
    expect(project.framework).toBe('unknown');
    expect(project.devUrl).toBeNull();
    expect(project.devServer).toBe('unknown');
  });

  it('rejects missing directories with a clear error', async () => {
    await expect(detectProject(join(tmpdir(), 'definitely-not-here-12345'))).rejects.toThrow(/tidak ditemukan/i);
  });
});

describe('locateProject', () => {
  const viteApp = JSON.stringify({
    name: 'toko-app',
    scripts: { dev: 'vite --port 5199' },
    dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
    devDependencies: { vite: '^7.0.0' },
  });

  it('finds the project folder named like the first URL path segment', async () => {
    const root = webRoot({ 'toko-app': { 'package.json': viteApp, 'index.html': '<div id="root"></div>' } });
    const result = await locateProject({ url: 'http://localhost/toko-app/dashboard?tab=1' });
    expect(result.source).toBe('url-path');
    expect(result.project?.directory).toBe(join(root, 'toko-app'));
    expect(result.project?.name).toBe('toko-app');
    expect(result.project?.framework).toBe('vite-react');
    expect(result.project?.devUrl).toBe('http://localhost:5199');
  });

  it('prefers the deepest project folder under a Laravel-style path', async () => {
    const root = webRoot({
      'iaminagroup_app': {
        'artisan': '#!/usr/bin/env php',
        'composer.json': JSON.stringify({ name: 'iaminagroup/app', require: { 'laravel/framework': '^11.0' } }),
        'sbm_bigdata/index.php': '<?php echo "ok";',
      },
    });
    const result = await locateProject({ url: 'http://localhost/iaminagroup_app/sbm_bigdata?ui=v2' });
    expect(result.project?.directory).toBe(join(root, 'iaminagroup_app'));
    expect(result.project?.framework).toBe('laravel');
  });

  it('matches a .test hostname to a folder with the same name', async () => {
    const root = webRoot({
      'my-shop': {
        'composer.json': JSON.stringify({ name: 'acme/my-shop', require: { 'laravel/framework': '^11.0' } }),
        'artisan': '#!/usr/bin/env php',
      },
    });
    const result = await locateProject({ url: 'http://my-shop.test/products' });
    expect(result.source).toBe('hostname');
    expect(result.project?.directory).toBe(join(root, 'my-shop'));
  });

  it('matches a single-label local hostname such as laminagroup_app', async () => {
    const root = webRoot({
      'laminagroup_app': {
        'composer.json': JSON.stringify({ name: 'acme/laminagroup-app', require: { 'laravel/framework': '^11.0' } }),
        'artisan': '#!/usr/bin/env php',
      },
    });
    const result = await locateProject({ url: 'https://laminagroup_app/' });
    expect(result.source).toBe('hostname');
    expect(result.project?.directory).toBe(join(root, 'laminagroup_app'));
    expect(result.project?.framework).toBe('laravel');
  });

  it('matches .test hostnames with underscores against case/separator variants', async () => {
    const root = webRoot({
      'Laminagroup-App': {
        'package.json': JSON.stringify({ name: 'laminagroup-app', dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^7.0.0' } }),
      },
    });
    const result = await locateProject({ url: 'http://laminagroup_app.test/dashboard' });
    expect(result.source).toBe('hostname');
    expect(result.project?.directory).toBe(join(root, 'Laminagroup-App'));
  });

  it('matches a local hostname against package/composer name when the folder differs', async () => {
    const root = webRoot({
      frontend: {
        'package.json': JSON.stringify({
          name: 'laminagroup-app',
          scripts: { dev: 'vite --port 5199' },
          dependencies: { react: '^19.0.0' },
          devDependencies: { vite: '^7.0.0' },
        }),
      },
    });
    const result = await locateProject({ url: 'http://laminagroup_app.test/' });
    expect(result.source).toBe('hostname');
    expect(result.project?.directory).toBe(join(root, 'frontend'));
    expect(result.project?.framework).toBe('vite-react');
  });

  it('finds projects nested one level under a web root and matches path case-insensitively', async () => {
    const nested = webRoot({
      'clients/laminagroup_app': {
        'composer.json': JSON.stringify({ name: 'acme/laminagroup-app', require: { 'laravel/framework': '^11.0' } }),
        'artisan': '#!/usr/bin/env php',
      },
    });
    const byHost = await locateProject({ url: 'http://laminagroup_app.test/' });
    expect(byHost.project?.directory).toBe(join(nested, 'clients', 'laminagroup_app'));

    const pathRoot = webRoot({
      'Toko-App': {
        'package.json': JSON.stringify({ name: 'toko-app', devDependencies: { vite: '^7.0.0' } }),
      },
    });
    const byPath = await locateProject({ url: 'http://localhost/toko-app/orders' });
    expect(byPath.source).toBe('url-path');
    expect(byPath.project?.directory).toBe(join(pathRoot, 'Toko-App'));
  });

  it('matches a dev server port to the only project using it', async () => {
    const root = webRoot({
      'port-app': {
        'package.json': JSON.stringify({
          name: 'port-app',
          scripts: { dev: 'vite --port 45123' },
          devDependencies: { vite: '^7.0.0', react: '^19.0.0' },
        }),
        'index.html': '<div id="root"></div>',
      },
      'other-app': {
        'package.json': JSON.stringify({ name: 'other-app', scripts: { dev: 'vite --port 45124' }, devDependencies: { vite: '^7.0.0' } }),
      },
    });
    const result = await locateProject({ url: 'http://localhost:45123/' });
    expect(result.project?.directory).toBe(join(root, 'port-app'));
    expect(result.project?.framework).toBe('vite-react');
  });

  it('remembers the URL through the cache on the next lookup', async () => {
    webRoot({ 'toko-app': { 'package.json': viteApp } });
    const first = await locateProject({ url: 'http://localhost/toko-app/' });
    expect(first.source).toBe('url-path');
    const second = await locateProject({ url: 'http://localhost/toko-app/orders' });
    expect(second.source).toBe('cache');
    expect(second.project?.directory).toBe(first.project?.directory);
  });

  it('returns a plain message for non-local and unmatched URLs', async () => {
    webRoot({});
    const remote = await locateProject({ url: 'https://example.com/toko-app' });
    expect(remote.project).toBeNull();
    expect(remote.message).toMatch(/bukan halaman lokal/i);
    const missing = await locateProject({ url: 'http://localhost/tidak-ada-project/' });
    expect(missing.project).toBeNull();
    expect(missing.message).toMatch(/tidak ditemukan/i);
    const garbage = await locateProject({ url: 'not a url at all' });
    expect(garbage.project).toBeNull();
  });
});
