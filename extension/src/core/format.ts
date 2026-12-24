import type { ModelInfo, ModelRef } from '@inspector/protocol';
import type { ProcessPhase } from './types';

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function deriveTitle(text: string): string {
  const firstLine = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return 'Sesi baru';
  return truncate(firstLine.replace(/^[#>*\-\s]+/, ''), 52) || 'Sesi baru';
}

export function formatClock(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function formatDateTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function formatRelative(timestamp: number, now = Date.now()): string {
  const diff = Math.max(0, now - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'baru saja';
  if (minutes < 60) return `${minutes} mnt lalu`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} hr lalu`;
  return formatDateTime(timestamp);
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} dtk`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}dtk`;
}

export function formatContextWindow(tokens: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    const value = tokens / 1000;
    return `${Number.isInteger(value) ? value : value.toFixed(0)}K`;
  }
  return String(tokens);
}

export function modelRefKey(ref: ModelRef | null | undefined): string {
  if (!ref) return '';
  return `${ref.providerID}/${ref.id}${ref.variant ? `#${ref.variant}` : ''}`;
}

export function modelInfoRef(model: ModelInfo, variant?: string): ModelRef {
  return variant ? { providerID: model.providerID, id: model.modelID, variant } : { providerID: model.providerID, id: model.modelID };
}

export function formatModelLabel(ref: ModelRef | null | undefined, models?: ModelInfo[]): string {
  if (!ref) return 'Default OpenCode';
  const info = models?.find((m) => m.providerID === ref.providerID && m.modelID === ref.id);
  const name = info?.name ?? ref.id;
  return ref.variant ? `${name} · ${ref.variant}` : name;
}

export function formatModelRefShort(ref: ModelRef | null | undefined): string {
  if (!ref) return 'Default OpenCode';
  return `${ref.providerID}/${ref.id}${ref.variant ? ` · ${ref.variant}` : ''}`;
}

export function providerName(providerID: string, providers?: { id: string; name: string }[]): string {
  return providers?.find((p) => p.id === providerID)?.name ?? providerID;
}

export const PHASE_LABELS: Record<ProcessPhase, string> = {
  analyzing: 'Menganalisis elemen',
  searching: 'Mencari source code',
  reading: 'Membaca file',
  generating: 'Menyusun perubahan',
  applying: 'Menerapkan perubahan',
  testing: 'Menjalankan tes',
  done: 'Selesai',
  failed: 'Gagal',
  interrupted: 'Dihentikan',
};

export function formatPhase(phase: ProcessPhase): string {
  return PHASE_LABELS[phase] ?? phase;
}

export function stripDataUrl(dataUrl: string): { mime: string; base64: string } | null {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) return null;
  return { mime: match[1] ?? '', base64: match[2] ?? '' };
}
