import type { AssistantItem, ProcessPhase } from './types';

const TEST_RE = /\b(vitest|jest|playwright|cypress|pytest|phpunit|mocha|ava|tap|test|tests)\b/i;
const EDIT_TOOLS = /^(edit|write|patch|apply_patch|multi_?edit|create_file|str_replace|multi_?edit|notebook_edit|delete_file|move_file)/i;
const SEARCH_TOOLS = /^(grep|glob|search|find|list|ls|ripgrep|codebase_search|file_search)/i;
const READ_TOOLS = /^(read|view|cat|open|read_file|fetch)/i;
const SHELL_TOOLS = /^(bash|shell|terminal|exec|run_command|shell_command)/i;
const WEB_TOOLS = /^(webfetch|web_fetch|websearch|web_search|fetch)/i;

export type ToolIconKind = 'terminal' | 'file' | 'edit' | 'search' | 'globe' | 'tool';

export function toolIconKind(name: string): ToolIconKind {
  if (SHELL_TOOLS.test(name)) return 'terminal';
  if (EDIT_TOOLS.test(name)) return 'edit';
  if (SEARCH_TOOLS.test(name)) return 'search';
  if (WEB_TOOLS.test(name)) return 'globe';
  if (READ_TOOLS.test(name)) return 'file';
  return 'tool';
}

/** Best-effort textual command/path input for a tool block (for labels and test detection). */
export function toolInputText(block: Extract<AssistantItem['blocks'][number], { kind: 'tool' }>): string {
  const input = block.input;
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const key of ['command', 'cmd', 'filePath', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  if (typeof block.inputText === 'string' && block.inputText.trim()) {
    return block.inputText;
  }
  return '';
}

export function isTestCommand(block: Extract<AssistantItem['blocks'][number], { kind: 'tool' }>): boolean {
  if (!SHELL_TOOLS.test(block.name)) return false;
  const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : null;
  const command = input && typeof input.command === 'string' ? input.command : (block.inputText ?? '');
  return TEST_RE.test(command);
}

/**
 * Map OpenCode tool activity to a human progress phase. This is a heuristic on
 * purpose: OpenCode reports tool calls, not UI phases.
 */
export function derivePhase(item: AssistantItem): ProcessPhase {
  if (item.status === 'failed') return 'failed';
  if (item.status === 'interrupted') return 'interrupted';
  if (item.status === 'completed') return 'done';

  const tools = item.blocks.filter(
    (b): b is Extract<AssistantItem['blocks'][number], { kind: 'tool' }> => b.kind === 'tool',
  );
  const activeTools = tools.filter((t) => t.status === 'running' || t.status === 'streaming');

  if (activeTools.some((t) => isTestCommand(t))) return 'testing';
  if (activeTools.some((t) => EDIT_TOOLS.test(t.name) || SHELL_TOOLS.test(t.name))) return 'applying';
  if (activeTools.some((t) => SEARCH_TOOLS.test(t.name))) return 'searching';
  if (activeTools.some((t) => READ_TOOLS.test(t.name) || WEB_TOOLS.test(t.name))) return 'reading';

  const last = item.blocks[item.blocks.length - 1];
  if (last) {
    if (last.kind === 'text') return last.done ? 'generating' : 'generating';
    if (last.kind === 'reasoning') return last.done ? 'generating' : 'analyzing';
    if (last.kind === 'tool') {
      if (isTestCommand(last)) return 'testing';
      if (EDIT_TOOLS.test(last.name) || SHELL_TOOLS.test(last.name)) return 'applying';
      if (SEARCH_TOOLS.test(last.name)) return 'searching';
      if (READ_TOOLS.test(last.name) || WEB_TOOLS.test(last.name)) return 'reading';
    }
  }
  const hasText = item.blocks.some((b) => b.kind === 'text' && b.text.length > 0);
  if (hasText) return 'generating';
  if (tools.length > 0) return 'generating';
  return 'analyzing';
}

/** Compact label describing a tool invocation for the tool card header. */
export function describeTool(block: Extract<AssistantItem['blocks'][number], { kind: 'tool' }>): string {
  const raw = toolInputText(block).replace(/\s+/g, ' ').trim();
  if (!raw) {
    if (block.status === 'streaming') return 'menyusun input…';
    return '';
  }
  return raw.length > 76 ? `${raw.slice(0, 75)}…` : raw;
}
