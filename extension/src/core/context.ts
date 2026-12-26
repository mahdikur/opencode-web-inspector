import type { PromptFileAttachment } from '@inspector/protocol';
import type { ComposerAttachment, SelectedElement, SidebarSession, UserItemMeta } from './types';

export function elementFingerprint(el: SelectedElement | null | undefined): string | null {
  if (!el) return null;
  return [
    el.selector,
    el.shadowPath?.join('>>>') ?? '',
    el.pageUrl,
    el.component?.name ?? '',
    el.component?.sourceFile ?? '',
  ].join('|');
}

export function elementsFingerprint(elements: readonly SelectedElement[]): string | null {
  if (!elements.length) return null;
  return elements.map((el) => elementFingerprint(el) ?? '').join('||');
}

/** Stable identity for deduplicating picks across single/shadow DOM. */
export function elementIdentity(el: SelectedElement): string {
  return `${el.pageUrl}|${el.shadowPath?.join('>>>') ?? el.selector}`;
}

function elementContextLines(el: SelectedElement, includeTargetHint: boolean): string[] {
  const lines: string[] = [];
  if (includeTargetHint) {
    lines.push('Elemen yang dipilih developer di browser (gunakan ini sebagai target utama):');
  }
  lines.push(`- Halaman: ${el.pageUrl}${el.pageTitle ? ` — ${el.pageTitle}` : ''}`);
  lines.push(`- Selector CSS: \`${el.selector}\``);
  if (el.shadowPath && el.shadowPath.length > 1) {
    lines.push(`- Jalur Shadow DOM: ${el.shadowPath.map((part) => `\`${part}\``).join(' → ')}`);
  }
  const classList = el.classes.length ? `.${el.classes.slice(0, 6).join('.')}` : '';
  lines.push(`- Tag: \`<${el.tag}${el.id ? `#${el.id}` : ''}${classList}>\``);
  if (el.textPreview) lines.push(`- Teks terlihat: "${el.textPreview.slice(0, 160)}"`);
  if (el.component) {
    const where = el.component.sourceFile
      ? `${el.component.sourceFile}${el.component.line ? `:${el.component.line}` : ''}`
      : null;
    lines.push(`- Component: ${el.component.name}${where ? ` (${where})` : ''}`);
  }
  return lines;
}

export function buildElementContext(el: SelectedElement): string {
  return ['<element_context>', ...elementContextLines(el, true), '</element_context>'].join('\n');
}

export function buildElementsContext(elements: readonly SelectedElement[]): string {
  if (elements.length === 1) return buildElementContext(elements[0]!);
  const lines: string[] = ['<element_context>', 'Elemen-elemen yang dipilih developer di browser (gunakan semuanya sebagai target utama):'];
  elements.forEach((el, index) => {
    lines.push(`## Elemen ${index + 1}`);
    lines.push(...elementContextLines(el, false));
  });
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
  session: Pick<SidebarSession, 'selectedElements' | 'lastSentElementFingerprint' | 'handoffSummary'>;
  attachScreenshot?: boolean;
  /** Images pasted/dropped/selected in the composer as data URLs. */
  attachments?: readonly ComposerAttachment[];
  extraContext?: string;
}

/**
 * Builds the text sent to OpenCode for one developer instruction.
 * Context is delta-based: the selected element block is only re-sent when the
 * selected element set changed since the last delivered prompt. The previous
 * instructions, element context and source hints already live in the OpenCode
 * session history.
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

  const elements = session.selectedElements;
  const fingerprint = elementsFingerprint(elements);
  let contextIncluded = false;
  if (elements.length && fingerprint && fingerprint !== session.lastSentElementFingerprint) {
    parts.push(buildElementsContext(elements));
    contextIncluded = true;
    meta.elementSelector = elements[0]!.selector;
    if (elements.length > 1) {
      meta.elementSelectors = elements.map((el) => el.selector);
    }
  }

  const extra = input.extraContext?.trim();
  if (extra) {
    parts.push(['<additional_context>', extra, '</additional_context>'].join('\n'));
    meta.extraContext = true;
  }

  const instruction = userText.trim();
  if (instruction) parts.push(instruction);

  const files: PromptFileAttachment[] = [];
  if (input.attachScreenshot) {
    const withShots = elements.filter((el) => Boolean(el.screenshot));
    withShots.forEach((element, index) => {
      const single = elements.length === 1;
      const name = single
        ? `selected-element-${element.tag}.jpg`
        : `selected-element-${index + 1}-${element.tag}.jpg`;
      files.push({
        uri: element.screenshot!,
        name,
        description: `Screenshot elemen ${element.selector} di ${element.pageUrl}`,
      });
    });
    if (files.length) meta.screenshotAttached = true;
  }

  const attachments = input.attachments ?? [];
  if (attachments.length) {
    for (const attachment of attachments) {
      files.push({
        uri: attachment.dataUrl,
        name: attachment.name,
        description: `Lampiran gambar ${attachment.name}`,
      });
    }
    meta.attachmentCount = attachments.length;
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
