import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, normalize, resolve } from 'node:path';
import type { ProjectContext, ProjectLocateResult } from '@inspector/protocol';
import { BridgeError } from './errors.js';

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface ComposerJson {
  name?: string;
  require?: Record<string, string>;
  'require-dev'?: Record<string, string>;
}

interface FrameworkRule {
  id: string;
  label: string;
  defaultPort: number | null;
  match: (deps: Set<string>, files: Set<string>) => boolean;
}

const FRAMEWORK_RULES: FrameworkRule[] = [
  {
    id: 'next',
    label: 'Next.js',
    defaultPort: 3000,
    match: (deps) => deps.has('next'),
  },
  {
    id: 'nuxt',
    label: 'Nuxt',
    defaultPort: 3000,
    match: (deps) => deps.has('nuxt') || deps.has('nuxt3'),
  },
  {
    id: 'remix',
    label: 'Remix',
    defaultPort: 5173,
    match: (deps) => deps.has('@remix-run/react') || deps.has('@remix-run/node'),
  },
  {
    id: 'astro',
    label: 'Astro',
    defaultPort: 4321,
    match: (deps) => deps.has('astro'),
  },
  {
    id: 'sveltekit',
    label: 'SvelteKit',
    defaultPort: 5173,
    match: (deps) => deps.has('@sveltejs/kit'),
  },
  {
    id: 'angular',
    label: 'Angular',
    defaultPort: 4200,
    match: (deps) => deps.has('@angular/core'),
  },
  {
    id: 'gatsby',
    label: 'Gatsby',
    defaultPort: 8000,
    match: (deps) => deps.has('gatsby'),
  },
  {
    id: 'expo',
    label: 'Expo',
    defaultPort: 8081,
    match: (deps) => deps.has('expo'),
  },
  {
    id: 'nestjs',
    label: 'NestJS',
    defaultPort: 3000,
    match: (deps) => deps.has('@nestjs/core'),
  },
  {
    id: 'vite-react',
    label: 'Vite + React',
    defaultPort: 5173,
    match: (deps) => deps.has('vite') && (deps.has('react') || deps.has('react-dom')),
  },
  {
    id: 'vite-vue',
    label: 'Vite + Vue',
    defaultPort: 5173,
    match: (deps) => deps.has('vite') && deps.has('vue'),
  },
  {
    id: 'vite-svelte',
    label: 'Vite + Svelte',
    defaultPort: 5173,
    match: (deps) => deps.has('vite') && deps.has('svelte'),
  },
  {
    id: 'vite',
    label: 'Vite',
    defaultPort: 5173,
    match: (deps) => deps.has('vite'),
  },
  {
    id: 'cra',
    label: 'Create React App',
    defaultPort: 3000,
    match: (deps) => deps.has('react-scripts'),
  },
  {
    id: 'laravel',
    label: 'Laravel',
    defaultPort: 8000,
    match: (deps, files) => files.has('artisan') || deps.has('laravel/framework'),
  },
  {
    id: 'symfony',
    label: 'Symfony',
    defaultPort: 8000,
    match: (_deps, files) => files.has('bin/console') && files.has('symfony.lock'),
  },
  {
    id: 'wordpress',
    label: 'WordPress',
    defaultPort: null,
    match: (_deps, files) => files.has('wp-config.php'),
  },
  {
    id: 'php',
    label: 'PHP',
    defaultPort: null,
    match: (_deps, files) => files.has('index.php'),
  },
  {
    id: 'static',
    label: 'Static HTML',
    defaultPort: null,
    match: (_deps, files) => files.has('index.html'),
  },
];

function safeReadJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

function parsePortHint(script: string | undefined): number | null {
  if (!script) return null;
  const long = /--port[\s=]+(\d{2,5})/.exec(script);
  if (long?.[1]) return Number(long[1]);
  const short = /(?:^|\s)-p\s+(\d{2,5})/.exec(script);
  if (short?.[1]) return Number(short[1]);
  return null;
}

function buildDevUrl(port: number | null): string | null {
  return port ? `http://localhost:${port}` : null;
}

async function probeDevServer(url: string | null): Promise<'online' | 'offline' | 'unknown'> {
  if (!url) return 'unknown';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal, redirect: 'manual' });
    // Any HTTP response means something is listening on that port.
    void res.body?.cancel?.();
    return 'online';
  } catch {
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

function readViteConfigPort(directory: string): number | null {
  for (const name of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts', 'vite.config.cjs']) {
    const file = join(directory, name);
    if (!existsSync(file)) continue;
    try {
      const text = readFileSync(file, 'utf8');
      const block = /server\s*:\s*\{[\s\S]{0,500}?\bport\s*:\s*(\d{2,5})/.exec(text);
      const loose = /\bport\s*:\s*(\d{2,5})/.exec(text);
      const value = block?.[1] ?? loose?.[1];
      if (value) return Number(value);
    } catch {
      /* unreadable config: ignore */
    }
  }
  return null;
}

function readEnvPort(directory: string): number | null {
  const file = join(directory, '.env');
  if (!existsSync(file)) return null;
  try {
    const text = readFileSync(file, 'utf8');
    const match = /^\s*(?:PORT|DEV_PORT|VITE_PORT)\s*=\s*["']?(\d{2,5})/im.exec(text);
    return match?.[1] ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

function explicitPortHint(directory: string, pkg: PackageJson | null, _composer: ComposerJson | null): number | null {
  for (const script of [pkg?.scripts?.dev, pkg?.scripts?.start, pkg?.scripts?.serve]) {
    const hint = parsePortHint(script);
    if (hint) return hint;
  }
  return readViteConfigPort(directory) ?? readEnvPort(directory);
}

function projectIdFor(directory: string): string {
  return createHash('sha1').update(normalize(directory).toLowerCase()).digest('hex').slice(0, 12);
}

export async function detectProject(inputDirectory: string): Promise<ProjectContext> {
  const trimmed = inputDirectory?.trim();
  if (!trimmed) {
    throw new BridgeError('bad_request', 'Folder project wajib diisi.');
  }
  const directory = resolve(trimmed);
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    throw new BridgeError('bad_request', `Folder project tidak ditemukan: ${directory}`);
  }

  const pkg = safeReadJson<PackageJson>(join(directory, 'package.json'));
  const composer = safeReadJson<ComposerJson>(join(directory, 'composer.json'));

  const deps = new Set<string>([
    ...Object.keys(pkg?.dependencies ?? {}),
    ...Object.keys(pkg?.devDependencies ?? {}),
    ...Object.keys(pkg?.peerDependencies ?? {}),
    ...Object.keys(composer?.require ?? {}),
    ...Object.keys(composer?.['require-dev'] ?? {}),
  ]);

  const files = new Set<string>();
  for (const marker of ['artisan', 'index.html', 'index.php', 'wp-config.php', 'bin/console', 'symfony.lock']) {
    if (existsSync(join(directory, marker))) files.add(marker);
  }

  const rule = FRAMEWORK_RULES.find((r) => r.match(deps, files));
  const framework = rule?.id ?? 'unknown';
  const frameworkLabel = rule?.label ?? 'Unknown';

  const portHint = explicitPortHint(directory, pkg, composer);
  const devUrl = buildDevUrl(portHint ?? rule?.defaultPort ?? null);
  const devServer = await probeDevServer(devUrl);

  const name = pkg?.name || composer?.name || basename(directory) || directory;

  return {
    id: projectIdFor(directory),
    name,
    directory,
    framework,
    frameworkLabel,
    devUrl,
    devServer,
    detectedAt: Date.now(),
  };
}

/* -------------------------- Automatic location ------------------------- */

interface TargetInfo {
  url: URL;
  hostname: string;
  port: number | null;
  segments: string[];
  anchorKey: string;
  hostKey: string | null;
}

interface ProjectCacheFile {
  byAnchor?: Record<string, string>;
  byPort?: Record<string, string>;
  byHost?: Record<string, string>;
}

interface ScanCandidate {
  dir: string;
  mtime: number;
}

const KNOWN_HOST_SUFFIXES = [
  '.localhost',
  '.test',
  '.local',
  '.internal',
  '.lan',
  '.home.arpa',
  '.localdomain',
];

function samePath(a: string, b: string): boolean {
  const left = normalize(resolve(a));
  const right = normalize(resolve(b));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function isIpHost(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':');
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]') return true;
  if (KNOWN_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // Single-label hostnames are local dev vhosts in common local stacks (e.g. Laragon's `laminagroup_app`).
  if (!host.includes('.') && !host.includes(':')) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

function isPrivateAddress(address: string): boolean {
  const addr = address.toLowerCase();
  if (addr === '::1' || addr === '0:0:0:0:0:0:0:1') return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(addr)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) return true;
  if (/^::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(addr)) return true;
  if (/^f[c-d][0-9a-f]{2}:/.test(addr) || /^fe[89ab][0-9a-f]:/.test(addr)) return true;
  return false;
}

/**
 * Extra safety net for custom local domains (e.g. `my-project.dev` in the
 * system hosts file): treat hostnames resolving only to loopback/private
 * addresses as local. Bounded so public URLs never hang project detection.
 */
async function resolvesToLocalHost(hostname: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('dns timeout')), 700);
      }),
    ]);
    return result.length > 0 && result.every((entry) => isPrivateAddress(entry.address));
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function hostKeyFor(hostname: string): string | null {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || isIpHost(host)) return null;
  let clean = host.replace(/^www\./, '');
  for (const suffix of KNOWN_HOST_SUFFIXES) {
    if (clean.endsWith(suffix)) {
      clean = clean.slice(0, -suffix.length);
      break;
    }
  }
  return clean || null;
}

function folderNamesForHost(hostname: string): string[] {
  const clean = hostKeyFor(hostname);
  if (!clean) return [];
  const labels = clean.split('.').filter(Boolean);
  const names = new Set<string>();
  const addVariants = (raw: string): void => {
    const base = raw.replace(/[^a-z0-9_-]/g, '');
    if (!base) return;
    names.add(base);
    names.add(base.replace(/-/g, '_'));
    names.add(base.replace(/_/g, '-'));
    names.add(base.replace(/[-_]/g, ''));
  };
  for (const label of labels) addVariants(label);
  if (labels.length > 1) {
    addVariants(labels.join('-'));
    addVariants(labels.join('_'));
    addVariants(labels.join(''));
  }
  return [...names];
}

function parseTarget(rawUrl: string | undefined, explicitPort: number | undefined): TargetInfo | null {
  let url: URL | null = null;
  const trimmed = rawUrl?.trim();
  if (trimmed) {
    try {
      url = new URL(trimmed);
    } catch {
      try {
        url = new URL(`http://${trimmed}`);
      } catch {
        url = null;
      }
    }
  } else if (explicitPort) {
    try {
      url = new URL(`http://localhost:${explicitPort}`);
    } catch {
      url = null;
    }
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;

  const hostname = url.hostname.toLowerCase();
  const port = explicitPort ?? (url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80);

  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    /* keep raw path */
  }
  const segments: string[] = [];
  for (const part of decodedPath.split('/')) {
    if (!part || part === '.' || part === '..') continue;
    if (part.includes('\\') || part.includes('/') || part.includes('\0')) continue;
    if (part.length > 64) break;
    if (part.includes('.')) break;
    segments.push(part);
    if (segments.length >= 4) break;
  }

  const firstSegment = segments[0]?.toLowerCase();
  const anchorKey = firstSegment ? `${url.origin.toLowerCase()}/${firstSegment}` : url.origin.toLowerCase();
  return { url, hostname, port, segments, anchorKey, hostKey: hostKeyFor(hostname) };
}

function webRoots(): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string | null | undefined): void => {
    if (!dir) return;
    const abs = resolve(dir);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) return;
    try {
      if (!existsSync(abs) || !statSync(abs).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(key);
    roots.push(abs);
  };

  const envRoots = (process.env.INSPECTOR_WEB_ROOTS ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (envRoots.length) {
    envRoots.forEach(add);
    return roots;
  }

  const home = homedir();
  if (process.platform === 'win32') {
    for (const drive of ['C:', 'D:', 'E:']) {
      for (const rel of ['laragon\\www', 'xampp\\htdocs', 'wamp64\\www', 'wamp\\www', 'inetpub\\wwwroot', 'www']) {
        add(`${drive}\\${rel}`);
      }
    }
  } else {
    for (const dir of ['/var/www/html', '/var/www', '/usr/local/var/www', '/opt/homebrew/var/www', '/srv/www']) add(dir);
  }
  // Common project/dev roots across all platforms (Laragon portable, ~/Projects, etc.).
  for (const rel of [
    'Sites',
    'htdocs',
    'www',
    'projects',
    'Projects',
    'Development',
    'development',
    'code',
    'Code',
    'workspace',
    'Workspace',
    join('laragon', 'www'),
  ]) {
    add(join(home, rel));
  }

  // Walking up from the bridge working directory covers launchers that start inside a web root.
  let current = resolve(process.cwd());
  for (let i = 0; i < 4; i += 1) {
    const parent = dirname(current);
    if (parent === current || dirname(parent) === parent) break;
    add(parent);
    current = parent;
  }
  return roots;
}

function projectScore(directory: string): number {
  try {
    if (!existsSync(directory) || !statSync(directory).isDirectory()) return -1;
  } catch {
    return -1;
  }
  let score = 0;
  for (const [marker, weight] of [
    ['package.json', 4],
    ['composer.json', 4],
    ['artisan', 3],
    ['wp-config.php', 3],
    ['index.html', 1],
    ['index.php', 1],
    ['next.config.js', 1],
    ['next.config.mjs', 1],
    ['astro.config.mjs', 1],
    ['vite.config.ts', 1],
    ['vite.config.js', 1],
  ] as const) {
    if (existsSync(join(directory, marker))) score += weight;
  }
  return score;
}

function findProjectRoot(startDirectory: string): string | null {
  let current = resolve(startDirectory);
  for (let depth = 0; depth < 6; depth += 1) {
    if (projectScore(current) > 0) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function normalizeLooseName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function hostMatchTokens(hostname: string): Set<string> {
  const tokens = new Set<string>();
  for (const name of folderNamesForHost(hostname)) {
    const clean = normalizeLooseName(name);
    if (clean) tokens.add(clean);
  }
  const hostKey = hostKeyFor(hostname);
  if (hostKey) {
    for (const label of hostKey.split('.')) {
      const clean = normalizeLooseName(label);
      if (clean) tokens.add(clean);
    }
  }
  return tokens;
}

function projectMetadataTokens(directory: string): string[] {
  const tokens: string[] = [];
  const pkg = safeReadJson<PackageJson>(join(directory, 'package.json'));
  if (pkg?.name) {
    const name = pkg.name.replace(/^@[^/]+\//, '');
    tokens.push(name, name.split('/').pop() ?? name);
  }
  const composer = safeReadJson<ComposerJson>(join(directory, 'composer.json'));
  if (composer?.name) {
    tokens.push(composer.name, composer.name.split('/').pop() ?? composer.name);
  }
  return tokens.map(normalizeLooseName).filter(Boolean);
}

function directoryMatchesTokens(directory: string, tokens: Set<string>): boolean {
  if (!tokens.size) return false;
  const base = normalizeLooseName(basename(directory));
  if (base && tokens.has(base)) return true;
  for (const token of projectMetadataTokens(directory)) {
    if (tokens.has(token)) return true;
  }
  return false;
}

function findChildDirectory(parent: string, segment: string): string | null {
  const exact = join(parent, segment);
  try {
    if (existsSync(exact) && statSync(exact).isDirectory()) return exact;
  } catch {
    /* ignore */
  }
  const wanted = normalizeLooseName(segment);
  if (!wanted) return null;
  try {
    const entries = readdirSync(parent, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (normalizeLooseName(String(entry.name)) === wanted) return join(parent, String(entry.name));
    }
  } catch {
    /* unreadable directory */
  }
  return null;
}

function directoryByPathSegments(roots: string[], segments: string[]): string | null {
  if (!segments.length) return null;
  let best: { dir: string; score: number; depth: number } | null = null;
  for (const root of roots) {
    let current = root;
    for (let depth = 0; depth < segments.length; depth += 1) {
      const next = findChildDirectory(current, segments[depth]!);
      if (!next) break;
      current = next;
      const score = projectScore(current);
      if (score <= 0) continue;
      if (!best || score > best.score || (score === best.score && depth + 1 > best.depth)) {
        best = { dir: current, score, depth: depth + 1 };
      }
    }
  }
  return best?.dir ?? null;
}

interface HostScanCandidate {
  dir: string;
  score: number;
  depth: number;
}

function scanProjectDirectories(roots: string[], maxDepth = 2, limit = 320): HostScanCandidate[] {
  const found: HostScanCandidate[] = [];
  let inspected = 0;
  const visit = (directory: string, depth: number): void => {
    if (inspected >= limit) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (inspected >= limit) break;
      if (!entry.isDirectory()) continue;
      const name = String(entry.name);
      if (name.startsWith('.') || name === 'node_modules' || name === 'vendor' || name === 'dist' || name === 'build') continue;
      const dir = join(directory, name);
      inspected += 1;
      const score = projectScore(dir);
      if (score > 0) found.push({ dir, score, depth });
      if (depth < maxDepth && score <= 0) visit(dir, depth + 1);
    }
  };
  for (const root of roots) visit(root, 1);
  return found;
}

function directoryByHostname(roots: string[], hostname: string): string | null {
  const names = folderNamesForHost(hostname);
  if (!names.length) return null;
  const tokens = hostMatchTokens(hostname);

  // Fast path: exact folder-name variants directly under each web root.
  const direct: Array<{ dir: string; score: number }> = [];
  for (const root of roots) {
    // Only treat the web root itself as the project when its name matches the host.
    if (tokens.size && directoryMatchesTokens(root, tokens)) {
      const score = projectScore(root);
      if (score > 0) direct.push({ dir: root, score });
    }
    for (const name of names) {
      const dir = join(root, name);
      const score = projectScore(dir);
      if (score > 0) direct.push({ dir, score });
    }
  }
  if (direct.length) return direct.sort((a, b) => b.score - a.score)[0]!.dir;

  // Fallback: case/separator-insensitive folder match + project metadata name
  // (e.g. `laminagroup_app.test` -> `Laminagroup-App` or package name `laminagroup-app`).
  if (!tokens.size) return null;
  const scanned: Array<{ dir: string; score: number }> = [];
  for (const candidate of scanProjectDirectories(roots)) {
    if (!directoryMatchesTokens(candidate.dir, tokens)) continue;
    scanned.push({ dir: candidate.dir, score: candidate.score + Math.max(0, 3 - candidate.depth) });
  }
  if (!scanned.length) return null;
  return scanned.sort((a, b) => b.score - a.score)[0]!.dir;
}

function inferProjectPort(directory: string): number | null {
  const pkg = safeReadJson<PackageJson>(join(directory, 'package.json'));
  const composer = safeReadJson<ComposerJson>(join(directory, 'composer.json'));
  const explicit = explicitPortHint(directory, pkg, composer);
  if (explicit) return explicit;

  const deps = new Set<string>([
    ...Object.keys(pkg?.dependencies ?? {}),
    ...Object.keys(pkg?.devDependencies ?? {}),
    ...Object.keys(pkg?.peerDependencies ?? {}),
    ...Object.keys(composer?.require ?? {}),
    ...Object.keys(composer?.['require-dev'] ?? {}),
  ]);
  const files = new Set<string>();
  for (const marker of ['artisan', 'index.html', 'index.php', 'wp-config.php', 'bin/console', 'symfony.lock']) {
    if (existsSync(join(directory, marker))) files.add(marker);
  }
  const rule = FRAMEWORK_RULES.find((r) => r.match(deps, files));
  return rule?.defaultPort ?? null;
}

function scanRootsForPort(roots: string[], port: number): ScanCandidate[] {
  const found = new Map<string, ScanCandidate>();
  for (const root of roots) {
    let entries: Dirent[];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    let inspected = 0;
    for (const entry of entries) {
      if (inspected >= 120) break;
      if (!entry.isDirectory()) continue;
      const name = String(entry.name);
      if (name.startsWith('.') || name === 'node_modules') continue;
      const dir = join(root, name);
      if (projectScore(dir) <= 0) continue;
      inspected += 1;
      if (inferProjectPort(dir) !== port) continue;
      const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
      if (found.has(key)) continue;
      let mtime = 0;
      for (const marker of ['package.json', 'composer.json', 'index.php', 'index.html']) {
        try {
          const stat = statSync(join(dir, marker));
          if (stat.mtimeMs > mtime) mtime = stat.mtimeMs;
        } catch {
          /* missing marker */
        }
      }
      found.set(key, { dir, mtime });
    }
  }
  return [...found.values()].sort((a, b) => b.mtime - a.mtime);
}

function cacheFile(): string {
  const override = process.env.INSPECTOR_PROJECT_CACHE?.trim();
  return override || join(homedir(), '.opencode-inspector', 'projects.json');
}

function readProjectCache(): ProjectCacheFile {
  try {
    const raw = JSON.parse(readFileSync(cacheFile(), 'utf8')) as unknown;
    return raw && typeof raw === 'object' ? (raw as ProjectCacheFile) : {};
  } catch {
    return {};
  }
}

function writeCacheEntry(kind: 'byAnchor' | 'byPort' | 'byHost', key: string | null | undefined, directory: string): void {
  if (!key) return;
  try {
    const cache = readProjectCache();
    const bucket = { ...(cache[kind] ?? {}), [key]: directory };
    const keys = Object.keys(bucket);
    if (keys.length > 60) {
      for (const stale of keys.slice(0, keys.length - 60)) delete bucket[stale];
    }
    cache[kind] = bucket;
    const file = cacheFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(cache, null, 2), 'utf8');
  } catch {
    /* cache is best-effort */
  }
}

function runCommand(file: string, args: string[], timeoutMs = 2000): Promise<string | null> {
  return new Promise((resolvePromise) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error) resolvePromise(null);
        else resolvePromise(typeof stdout === 'string' ? stdout : String(stdout ?? ''));
      },
    );
  });
}

function directoryFromCommandLine(commandLine: string): string | null {
  const candidates: string[] = [];
  const pushPath = (raw: string): void => {
    const clean = raw.trim().replace(/^["']|["']$/g, '');
    if (!clean) return;
    try {
      const stat = statSync(clean);
      candidates.push(stat.isDirectory() ? clean : dirname(clean));
    } catch {
      /* path no longer exists */
    }
  };

  const quotedNodeModules = /"([A-Za-z]:\\[^"]+?)\\node_modules/gi;
  for (let match = quotedNodeModules.exec(commandLine); match; match = quotedNodeModules.exec(commandLine)) {
    pushPath(match[1] ?? '');
  }
  const bareNodeModules = /(?:^|\s)([A-Za-z]:\\[^\s"']+?)\\node_modules/gi;
  for (let match = bareNodeModules.exec(commandLine); match; match = bareNodeModules.exec(commandLine)) {
    pushPath(match[1] ?? '');
  }
  const quotedPath = /"([A-Za-z]:\\[^"]+)"/g;
  for (let match = quotedPath.exec(commandLine); match; match = quotedPath.exec(commandLine)) {
    pushPath(match[1] ?? '');
  }

  for (const candidate of candidates) {
    const root = findProjectRoot(candidate);
    if (root) return root;
  }
  return null;
}

async function processDirectoryForPort(port: number): Promise<string | null> {
  try {
    if (process.platform === 'win32') {
      const netstat = await runCommand('netstat', ['-ano', '-p', 'tcp']);
      if (!netstat) return null;
      let pid: string | null = null;
      for (const line of netstat.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5 || parts[0] !== 'TCP') continue;
        const local = parts[1] ?? '';
        const foreign = parts[2] ?? '';
        const candidatePid = parts[4] ?? '';
        if (!local.toLowerCase().endsWith(`:${port}`)) continue;
        if (!foreign.includes(':0')) continue;
        if (!/^\d+$/.test(candidatePid) || candidatePid === '0' || candidatePid === '4') continue;
        pid = candidatePid;
        break;
      }
      if (!pid) return null;
      const commandLine = await runCommand(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object -ExpandProperty CommandLine`,
        ],
        3000,
      );
      if (!commandLine) return null;
      return directoryFromCommandLine(commandLine);
    }

    const lsofPid = await runCommand('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
    const pid = lsofPid?.trim().split(/\s+/)[0];
    if (pid) {
      if (process.platform === 'linux') {
        const cwd = await runCommand('readlink', [`/proc/${pid}/cwd`]);
        if (cwd?.trim()) return cwd.trim();
      }
      const lsofCwd = await runCommand('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']);
      const line = lsofCwd?.split(/\r?\n/).find((entry) => entry.startsWith('n'));
      if (line) return line.slice(1).trim();
    }
    const ss = await runCommand('ss', ['-ltnp']);
    if (ss) {
      const line = ss.split(/\r?\n/).find((entry) => new RegExp(`:${port}\\s`).test(entry));
      const pidMatch = line ? /pid=(\d+)/.exec(line) : null;
      if (pidMatch?.[1]) {
        const cwd = await runCommand('readlink', [`/proc/${pidMatch[1]}/cwd`]);
        if (cwd?.trim()) return cwd.trim();
      }
    }
  } catch {
    /* port lookup is best-effort */
  }
  return null;
}

export async function locateProject(input: { url?: string; port?: number } = {}): Promise<ProjectLocateResult> {
  const target = parseTarget(input.url, input.port);
  if (!target) {
    return { project: null, source: null, message: 'URL halaman tidak bisa dibaca untuk mendeteksi project.' };
  }
  if (!isLocalHost(target.hostname) && !(await resolvesToLocalHost(target.hostname))) {
    return {
      project: null,
      source: null,
      message: 'Halaman ini bukan halaman lokal, jadi project tidak dideteksi otomatis.',
    };
  }

  const roots = webRoots();
  const cache = readProjectCache();

  const tryDirectory = async (
    directory: string,
    source: string,
    remember: { anchor?: boolean; host?: boolean; port?: boolean } = {},
  ): Promise<ProjectLocateResult | null> => {
    try {
      if (!existsSync(directory) || !statSync(directory).isDirectory()) return null;
      const project = await detectProject(directory);
      if (remember.anchor !== false) writeCacheEntry('byAnchor', target.anchorKey, project.directory);
      if (remember.host && target.hostKey) writeCacheEntry('byHost', target.hostKey, project.directory);
      if (remember.port && target.port && target.port !== 80 && target.port !== 443) {
        writeCacheEntry('byPort', String(target.port), project.directory);
      }
      return { project, source };
    } catch {
      return null;
    }
  };

  const cachedAnchor = cache.byAnchor?.[target.anchorKey];
  if (cachedAnchor) {
    const hit = await tryDirectory(cachedAnchor, 'cache');
    if (hit) return hit;
  }

  const byPath = directoryByPathSegments(roots, target.segments);
  if (byPath) {
    const hit = await tryDirectory(byPath, 'url-path', { host: true, port: true });
    if (hit) return hit;
  }

  if (target.hostKey) {
    const cachedHost = cache.byHost?.[target.hostKey];
    if (cachedHost) {
      const hit = await tryDirectory(cachedHost, 'cache', { port: true });
      if (hit) return hit;
    }
    const byHostname = directoryByHostname(roots, target.hostname);
    if (byHostname) {
      const hit = await tryDirectory(byHostname, 'hostname', { port: true });
      if (hit) return hit;
    }
  }

  if (target.port && target.port !== 80 && target.port !== 443) {
    const cwd = await processDirectoryForPort(target.port);
    if (cwd) {
      const hit = await tryDirectory(cwd, 'port-process', { port: true });
      if (hit) return hit;
    }

    const scanned = scanRootsForPort(roots, target.port);
    if (scanned.length > 0) {
      const cachedPort = cache.byPort?.[String(target.port)];
      const preferred = cachedPort ? scanned.find((candidate) => samePath(candidate.dir, cachedPort)) : undefined;
      const chosen = preferred ?? scanned[0]!;
      const hit = await tryDirectory(chosen.dir, 'port-scan', { port: true });
      if (hit) return hit;
    }

    const cachedPort = cache.byPort?.[String(target.port)];
    if (cachedPort) {
      const hit = await tryDirectory(cachedPort, 'cache', { anchor: true });
      if (hit) return hit;
    }
  }

  return {
    project: null,
    source: null,
    message:
      'Project tidak ditemukan dari halaman ini. Pastikan halamannya berasal dari folder di web root (mis. laragon/www, htdocs, /var/www) atau dev server sedang berjalan.',
  };
}
