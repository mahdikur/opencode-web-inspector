import type { ComposerAttachment } from './types';

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

const DEFAULT_MAX_DIMENSION = 1600;
const FORCE_RECOMPRESS_ABOVE = 2_000_000;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function mimeFromFileName(name: string): string | null {
  return MIME_BY_EXT[extensionOf(name)] ?? null;
}

export function isImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return mimeFromFileName(file.name) !== null;
}

function normalizeMime(file: File): string {
  if (file.type === 'image/jpg') return 'image/jpeg';
  if (file.type && file.type.startsWith('image/')) return file.type;
  return mimeFromFileName(file.name) ?? 'image/png';
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(blob);
  });
}

function withNameExtension(name: string, extension: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'image';
  return `${base}.${extension}`;
}

/**
 * Reads an image File into a data URL ready for session.prompt files.
 * Very large images are downscaled/re-encoded as JPEG so prompts stay lightweight.
 */
export async function imageFileToAttachment(
  file: File,
  id: string,
  maxDimension = DEFAULT_MAX_DIMENSION,
): Promise<ComposerAttachment | null> {
  if (!isImageFile(file)) return null;
  const mime = normalizeMime(file);
  const typed = file.type === mime ? file : file.slice(0, file.size, mime);
  let dataUrl: string;
  try {
    dataUrl = await readAsDataUrl(typed);
  } catch {
    return null;
  }
  if (!dataUrl.startsWith('data:image/')) {
    // Some platforms give image files an empty/octet-stream MIME type.
    const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1);
    dataUrl = `data:${mime};base64,${encoded}`;
  }

  let outputMime = mime;
  let outputName = file.name?.trim() || `gambar-${Date.now()}.${extensionOf(`x.${mime.split('/')[1] ?? 'png'}`)}`;
  if (!outputName.includes('.')) {
    const ext = mime === 'image/jpeg' ? 'jpg' : (mime.split('/')[1] ?? 'png').replace('+xml', '');
    outputName = `${outputName}.${ext}`;
  }

  if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(typed);
      const maxSide = Math.max(bitmap.width, bitmap.height);
      if (maxSide > maxDimension || dataUrl.length > FORCE_RECOMPRESS_ABOVE) {
        const scale = maxSide > maxDimension ? maxDimension / maxSide : 1;
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(bitmap, 0, 0, width, height);
          const jpeg = canvas.toDataURL('image/jpeg', 0.86);
          if (jpeg && (maxSide > maxDimension || jpeg.length < dataUrl.length || dataUrl.length > FORCE_RECOMPRESS_ABOVE)) {
            dataUrl = jpeg;
            outputMime = 'image/jpeg';
            outputName = withNameExtension(outputName, 'jpg');
          }
        }
      }
    } catch {
      /* unsupported format (e.g. SVG): keep the original data URL */
    } finally {
      bitmap?.close();
    }
  }

  return {
    id,
    name: outputName.slice(0, 120),
    mime: outputMime,
    dataUrl,
    size: dataUrl.length,
  };
}
