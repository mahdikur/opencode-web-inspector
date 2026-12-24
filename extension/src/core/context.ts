import type { PromptFileAttachment } from '@inspector/protocol';
import type { SelectedElement, SidebarSession, UserItemMeta } from './types';

export function elementFingerprint(el: SelectedElement | null | undefined): string | null {
  if (!el) return null;
  return [el.selector, el.pageUrl, el.component?.name ?? '', el.component?.sourceFile ?? ''].join('|');
}

export function buildElementContext(el: SelectedElement): string {
  const lines: string[] = ['<element_context>', 'Elemen yang dipilih developer di browser (gunakan ini sebagai target utama):'];
  lines.push(`- Halaman: ${el.pageUrl}${el.pageTitle ? ` — ${el.pageTitle}` : ''}`);
  lines.push(`- Selector CSS: \`${el.selector}\``);
  const classList = el.classes.length ? `.${el.classes.slice(0, 6).join('.')}` : '';
  lines.push(`- Tag: \`<${el.tag}${el.id ? `#${el.id}` : ''}${classList}>\``);
  if (el.textPreview) lines.push(`- Teks terlihat: "${el.textPreview.slice(0, 160)}"`);
  if (el.component) {
    const where = el.component.sourceFile
      ? `${el.component.sourceFile}${el.component.line ? `:${el.component.line}` : ''}`
      : null;
    lines.push(`- Component: ${el.component.name}${where ? ` (${where})` : ''}`);
  }
  lines.push('</element_context>');
  return lines.join('\n');
}

export interface BuiltPrompt {
  text: string;
  files: PromptFileAttachment[];
  meta: UserItemMeta;
  contextIncluded: boolean;
  fingerprintToStore: string | null;
  usedHandoff: boolean;
}

export interface BuildPromptInput {
  userText: string;
  session: Pick<SidebarSession, 'selectedElement' | 'lastSentElementFingerprint' | 'handoffSummary'>;
  attachScreenshot?: boolean;
  extraContext?: string;
}

/**
 * Builds the text sent to OpenCode for one developer instruction.
 * Context is delta-based: the selected element block is only re-sent when the
 * element changed since the last delivered prompt. The previous instructions,
 * element context and source hints already live in the OpenCode session history.
 */
export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
  const { userText, session } = input;
  const parts: string[] = [];
  const meta: UserItemMeta = {};

  let usedHandoff = false;
  const handoff = session.handoffSummary?.trim();
  if (handoff) {
    parts.push(
      [
        '<session_handoff>',
        'Sesi OpenCode sebelumnya sudah tidak tersedia. Berikut ringkasan konteks pekerjaan sebelumnya; lanjutkan tanpa meminta developer mengulang informasi ini:',
        handoff,
        '</session_handoff>',
      ].join('\n'),
    );
    usedHandoff = true;
    meta.handoff = true;
  }

  const element = session.selectedElement;
  const fingerprint = elementFingerprint(element);
  let contextIncluded = false;
  if (element && fingerprint && fingerprint !== session.lastSentElementFingerprint) {
    parts.push(buildElementContext(element));
    contextIncluded = true;
    meta.elementSelector = element.selector;
  }

  const extra = input.extraContext?.trim();
  if (extra) {
    parts.push(['<additional_context>', extra, '</additional_context>'].join('\n'));
    meta.extraContext = true;
  }

  const instruction = userText.trim();
  if (instruction) parts.push(instruction);

  const files: PromptFileAttachment[] = [];
  if (input.attachScreenshot && element?.screenshot) {
    files.push({
      uri: element.screenshot,
      name: `selected-element-${element.tag}.jpg`,
      description: `Screenshot elemen ${element.selector} di ${element.pageUrl}`,
    });
    meta.screenshotAttached = true;
  }

  return {
    text: parts.join('\n\n'),
    files,
    meta: Object.keys(meta).length ? meta : {},
    contextIncluded,
    fingerprintToStore: contextIncluded ? fingerprint : null,
    usedHandoff,
  };
}
