import { describe, expect, it } from 'vitest';
import { derivePhase, describeTool, toolIconKind, toolInputText } from './progress';
import type { AssistantBlock, AssistantItem } from './types';

function assistant(blocks: AssistantBlock[], status: AssistantItem['status'] = 'streaming'): AssistantItem {
  return {
    kind: 'assistant',
    id: 'a',
    opencodeMessageId: 'a',
    createdAt: 1,
    status,
    blocks,
  };
}

const text = (body: string, done = false): AssistantBlock => ({ kind: 'text', key: 't', text: body, done });
const reasoning = (body: string, done = false): AssistantBlock => ({ kind: 'reasoning', key: 'r', text: body, done });
const tool = (name: string, input: unknown, status: AssistantItem['blocks'][number]['kind'] extends 'tool' ? never : 'running' | 'streaming' | 'completed' | 'error' = 'running'): AssistantBlock => ({
  kind: 'tool',
  key: `tool:${name}`,
  toolId: name,
  name,
  status,
  input,
});

describe('derivePhase', () => {
  it('maps terminal statuses', () => {
    expect(derivePhase(assistant([], 'completed'))).toBe('done');
    expect(derivePhase(assistant([], 'failed'))).toBe('failed');
    expect(derivePhase(assistant([], 'interrupted'))).toBe('interrupted');
  });

  it('maps active tools to phases', () => {
    expect(derivePhase(assistant([tool('bash', { command: 'npm test' })]))).toBe('testing');
    expect(derivePhase(assistant([tool('edit', { filePath: 'src/App.jsx' })]))).toBe('applying');
    expect(derivePhase(assistant([tool('write', { filePath: 'src/App.jsx' })]))).toBe('applying');
    expect(derivePhase(assistant([tool('grep', { pattern: 'card' })]))).toBe('searching');
    expect(derivePhase(assistant([tool('glob', { pattern: '**/*.tsx' })]))).toBe('searching');
    expect(derivePhase(assistant([tool('read', { filePath: 'src/App.jsx' })]))).toBe('reading');
  });

  it('maps streaming text and reasoning', () => {
    expect(derivePhase(assistant([reasoning('menganalisis')]))).toBe('analyzing');
    expect(derivePhase(assistant([text('menulis jawaban')]))).toBe('generating');
    expect(derivePhase(assistant([reasoning('selesai', true), text('jawaban')]))).toBe('generating');
    expect(derivePhase(assistant([]))).toBe('analyzing');
  });

  it('uses the last completed tool when nothing is active', () => {
    expect(derivePhase(assistant([tool('edit', { filePath: 'src/App.jsx' }, 'completed')]))).toBe('applying');
    expect(derivePhase(assistant([tool('bash', { command: 'npm run test' }, 'completed')]))).toBe('testing');
  });
});

describe('tool helpers', () => {
  it('describes command summaries', () => {
    const block = tool('bash', { command: 'npm run build -- --mode production' });
    if (block.kind !== 'tool') throw new Error('expected tool');
    expect(toolInputText(block)).toBe('npm run build -- --mode production');
    expect(describeTool(block)).toBe('npm run build -- --mode production');
    expect(describeTool({ ...block, input: undefined, inputText: '{"filePath":"a"}', status: 'streaming' })).toBe(
      '{"filePath":"a"}',
    );
    expect(describeTool({ ...block, input: undefined, inputText: undefined, status: 'streaming' })).toBe(
      'menyusun input…',
    );
  });

  it('classifies icon kinds', () => {
    expect(toolIconKind('bash')).toBe('terminal');
    expect(toolIconKind('edit')).toBe('edit');
    expect(toolIconKind('grep')).toBe('search');
    expect(toolIconKind('read')).toBe('file');
    expect(toolIconKind('webfetch')).toBe('globe');
    expect(toolIconKind('custom_thing')).toBe('tool');
  });
});
