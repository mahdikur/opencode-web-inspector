#!/usr/bin/env node
/**
 * Packages the built extensions into clean ZIPs for the Chrome Web Store and
 * Firefox Add-ons (AMO). Only files inside each dist folder are shipped (no
 * source, tests, docs or configs).
 *
 * The ZIP writer is implemented with Node's built-in zlib so packaging is
 * identical on Windows, macOS and Linux (no dependency on `zip` or
 * PowerShell's Compress-Archive, which emits backslash entry names).
 *
 * Usage:
 *   node scripts/package-extension.mjs                 # package Chrome + Firefox
 *   node scripts/package-extension.mjs --chrome        # Chrome only
 *   node scripts/package-extension.mjs --firefox       # Firefox only
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = join(root, 'release');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const args = new Set(process.argv.slice(2));
const onlyChrome = args.has('--chrome');
const onlyFirefox = args.has('--firefox');
const packageChrome = !onlyFirefox || onlyChrome;
const packageFirefox = !onlyChrome || onlyFirefox;

/* ----------------------------- ZIP writer ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date.getFullYear() < 1980 ? new Date(1980, 0, 1) : date;
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f);
  const day = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, day };
}

function collectFiles(dir, base = dir, files = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, base, files);
    else if (entry.isFile()) files.push({ full, name: relative(base, full).split(sep).join('/') });
  }
  return files;
}

/** Build a standard ZIP (deflate/store, UTF-8 names, forward-slash paths). */
function createZipBuffer(sourceDir) {
  const files = collectFiles(sourceDir).sort((a, b) => a.name.localeCompare(b.name));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8');
    const data = readFileSync(file.full);
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const { time, day } = dosDateTime(statSync(file.full).mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 file names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, nameBytes, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8 file names
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + body.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

/* ------------------------------- Targets -------------------------------- */

const targets = [];
if (packageChrome) {
  targets.push({
    browser: 'Chrome',
    dist: join(root, 'extension', 'dist'),
    out: join(releaseDir, `opencode-inspector-v${pkg.version}.zip`),
    validate(manifest) {
      if (!manifest.side_panel) throw new Error('manifest Chrome tidak memiliki side_panel.');
      if (!manifest.background?.service_worker) throw new Error('manifest Chrome tidak memiliki background.service_worker.');
    },
  });
}
if (packageFirefox) {
  targets.push({
    browser: 'Firefox',
    dist: join(root, 'extension', 'dist-firefox'),
    out: join(releaseDir, `opencode-inspector-firefox-v${pkg.version}.zip`),
    validate(manifest) {
      if (!manifest.sidebar_action?.default_panel) throw new Error('manifest Firefox tidak memiliki sidebar_action.default_panel.');
      if (!manifest.background?.scripts?.length) throw new Error('manifest Firefox tidak memiliki background.scripts.');
      if (manifest.side_panel) throw new Error('manifest Firefox masih memuat side_panel (khusus Chrome).');
      if (!manifest.browser_specific_settings?.gecko?.id) {
        throw new Error('manifest Firefox tidak memiliki browser_specific_settings.gecko.id.');
      }
    },
  });
}

for (const target of targets) {
  const manifestPath = join(target.dist, 'manifest.json');
  if (!existsSync(manifestPath)) {
    console.error(`${target.browser}: ${manifestPath} tidak ditemukan. Jalankan \`npm run ext:build\` terlebih dahulu.`);
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  try {
    target.validate(manifest);
  } catch (err) {
    console.error(`${target.browser}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

mkdirSync(releaseDir, { recursive: true });

for (const target of targets) {
  rmSync(target.out, { force: true });
  const zip = createZipBuffer(target.dist);
  writeFileSync(target.out, zip);
  const sizeKb = (zip.length / 1024).toFixed(1);
  console.log(`Packaged ${target.browser}: ${target.out} (${sizeKb} KB)`);
}
