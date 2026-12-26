import { truncate } from './format';
import type { SidebarSession, TimelineItem } from './types';

const MAX_SUMMARY_CHARS = 4000;

/**
 * Summarizes the work context when an OpenCode session is no longer available,
 * so a fresh OpenCode session can continue without the developer repeating
 * information. Stored on the sidebar session and sent once as a handoff block.
 */
export function buildHandoffSummary(session: SidebarSession, timeline: TimelineItem[]): string {
  const lines: string[] = [];
  lines.push(`Judul pekerjaan: ${session.title}`);
  lines.push(`Project: ${session.projectName} (${session.directory})`);

  const elements = session.selectedElements;
  for (const element of elements) {
    const component = element.component
      ? ` · component ${element.component.name}${element.component.sourceFile ? ` (${element.component.sourceFile}${element.component.line ? `:${element.component.line}` : ''})` : ''}`
      : '';
    lines.push(`Elemen terpilih: \`${element.selector}\` di ${element.pageUrl}${component}`);
  }

  const files = session.diffFiles.length
    ? session.diffFiles.map((f) => `${f.file} (${f.status}, +${f.additions}/-${f.deletions})`)
    : session.modifiedFiles;
  if (files.length) {
    lines.push(`File yang sudah dimodifikasi: ${files.slice(0, 20).join(', ')}`);
  }

  const recent = timeline.slice(-10);
  if (recent.length) {
    lines.push('Riwayat percakapan terakhir:');
    for (const item of recent) {
      if (item.kind === 'user') {
        lines.push(`- Developer: ${truncate(item.text, 260)}`);
      } else if (item.kind === 'assistant') {
        const text = item.blocks
          .filter((b): b is Extract<typeof b, { kind: 'text' }> => b.kind === 'text')
          .map((b) => b.text)
          .join(' ');
        const tools = item.blocks
          .filter((b): b is Extract<typeof b, { kind: 'tool' }> => b.kind === 'tool')
          .map((b) => b.name);
        const toolNote = tools.length ? ` [tools: ${[...new Set(tools)].join(', ')}]` : '';
        const summary = text ? truncate(text, 360) : '(tanpa teks balasan)';
        lines.push(`- Asisten: ${summary}${toolNote}`);
      } else if (item.kind === 'system' && (item.tone === 'warning' || item.tone === 'error')) {
        lines.push(`- Catatan sistem: ${truncate(item.text, 180)}`);
      }
    }
  }

  lines.push('Lanjutkan pekerjaan dari konteks di atas tanpa meminta developer mengulanginya.');
  const joined = lines.join('\n');
  return joined.length > MAX_SUMMARY_CHARS ? `${joined.slice(0, MAX_SUMMARY_CHARS - 1)}…` : joined;
}
