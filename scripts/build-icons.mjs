#!/usr/bin/env node
/**
 * Builds the Chrome extension icons from the mascot source artwork
 * (design/icon-source.webp, generated with opencode/muse-image-2.0: OpenCode mark + inspector brackets).
 *
 * Steps: trim white margin -> square master -> rounded transparent corners ->
 * downscale to 16/32/48/128 PNGs with high-quality resampling.
 */
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'design', 'icon-source.webp');
const outDir = join(root, 'extension', 'icons');
const masterPath = join(root, 'design', 'icon-master.png');
mkdirSync(outDir, { recursive: true });

const MASTER = 512;
const INSET = 2; // trims the faint white fringe left by the generated background
const RADIUS = 112;

const roundedMask = Buffer.from(
  `<svg width="${MASTER}" height="${MASTER}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect x="${INSET}" y="${INSET}" width="${MASTER - INSET * 2}" height="${MASTER - INSET * 2}" rx="${RADIUS}" ry="${RADIUS}" fill="#ffffff"/>` +
    `</svg>`,
);

// Trim the white canvas around the dark tile, then square it.
const trimmed = await sharp(source).trim({ background: '#ffffff', threshold: 24 }).png().toBuffer();
const meta = await sharp(trimmed).metadata();
const side = Math.max(meta.width ?? MASTER, meta.height ?? MASTER);

const master = await sharp(trimmed)
  .resize(side, side, { fit: 'contain', background: '#211f1d' })
  .resize(MASTER, MASTER, { fit: 'fill', kernel: 'lanczos3' })
  .composite([{ input: roundedMask, blend: 'dest-in' }])
  .png()
  .toBuffer();

writeFileSync(masterPath, master);
console.log(`master  ${masterPath} (${MASTER}x${MASTER})`);

for (const size of [128, 48, 32, 16]) {
  const png = await sharp(master)
    .resize(size, size, { fit: 'fill', kernel: 'lanczos3' })
    .sharpen({ sigma: size <= 32 ? 0.6 : 0.4 })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const file = join(outDir, `icon-${size}.png`);
  writeFileSync(file, png);
  console.log(`wrote   ${file} (${size}x${size}, ${png.length} bytes)`);
}
