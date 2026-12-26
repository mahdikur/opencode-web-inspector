import { describe, expect, it } from 'vitest';
import type { OpenCodeMessage } from '@inspector/protocol';
import {
  applyEvent,
  convertMessages,
  isTimelineRunning,
  mergeTimeline,
  previewFromTimeline,
  providerErrorHint,
  type ApplyEventOptions,
} from './timeline';
import type { AssistantItem, OpenCodeEventEnvelope, TimelineItem, UserItem } from './types';

const SID = 'ses_1';
const OPTS: ApplyEventOptions = { sessionId: SID };

function ev(type: string, data: Record<string, unknown> = {}, created = 1000): OpenCodeEventEnvelope {
  return { type, data: { sessionID: SID, ...data }, created };
}

function assistantOf(items: TimelineItem[]): AssistantItem {
  const item = items.find((i): i is AssistantItem => i.kind === 'assistant');
  if (!item) throw new Error('assistant item missing');
  return item;
}

describe('applyEvent — text streaming', () => {
  it('builds an assistant message from text events', () => {
    let items: TimelineItem[] = [];
    items = applyEvent(items, ev('session.step.started', { assistantMessageID: 'msg_a1', model: { providerID: 'p', id: 'm' } }, 100), OPTS);
    items = applyEvent(items, ev('session.text.started', { assistantMessageID: 'msg_a1', ordinal: 0 }, 110), OPTS);
    items = applyEvent(items, ev('session.text.delta', { assistantMessageID: 'msg_a1', ordinal: 0, delta: 'Halo ' }, 120), OPTS);
    items = applyEvent(items, ev('session.text.delta', { assistantMessageID: 'msg_a1', ordinal: 0, delta: 'dunia' }, 130), OPTS);
    items = applyEvent(items, ev('session.text.ended', { assistantMessageID: 'msg_a1', ordinal: 0, text: 'Halo dunia!' }, 140), OPTS);
    items = applyEvent(items, ev('session.execution.succeeded', {}, 150), OPTS);

    expect(items).toHaveLength(1);
    const assistant = assistantOf(items);
    expect(assistant.opencodeMessageId).toBe('msg_a1');
    expect(assistant.model).toEqual({ providerID: 'p', id: 'm' });
    expect(assistant.status).toBe('completed');
    expect(assistant.completedAt).toBe(150);
    expect(assistant.blocks).toHaveLength(1);
    expect(assistant.blocks[0]).toMatchObject({ kind: 'text', text: 'Halo dunia!', done: true });
  });

  it('keeps multiple text blocks separate by ordinal', () => {
    let items: TimelineItem[] = [];
    items = applyEvent(items, ev('session.text.delta', { assistantMessageID: 'm', ordinal: 0, delta: 'first' }), OPTS);
    items = applyEvent(items, ev('session.text.delta', { assistantMessageID: 'm', ordinal: 1, delta: 'second' }), OPTS);
    const blocks = assistantOf(items).blocks;
    expect(blocks.map((b) => (b.kind === 'text' ? b.text : ''))).toEqual(['first', 'second']);
  });

  it('ignores events from other sessions', () => {
    const before: TimelineItem[] = [];
    const after = applyEvent(before, { type: 'session.text.delta', data: { sessionID: 'other', assistantMessageID: 'm', ordinal: 0, delta: 'x' } }, OPTS);
    expect(after).toBe(before);
  });
});

describe('applyEvent — reasoning and tools', () => {
  it('streams reasoning and tool lifecycle, then completes on execution.succeeded', () => {
    let items: TimelineItem[] = [];
    items = applyEvent(items, ev('session.reasoning.started', { assistantMessageID: 'a1', ordinal: 0 }, 10), OPTS);
    items = applyEvent(items, ev('session.reasoning.delta', { assistantMessageID: 'a1', ordinal: 0, delta: 'Melihat ' }, 11), OPTS);
    items = applyEvent(items, ev('session.reasoning.delta', { assistantMessageID: 'a1', ordinal: 0, delta: 'struktur.' }, 12), OPTS);
    items = applyEvent(items, ev('session.reasoning.ended', { assistantMessageID: 'a1', ordinal: 0, text: 'Melihat struktur.' }, 13), OPTS);

    items = applyEvent(items, ev('session.tool.input.started', { assistantMessageID: 'a1', id: 'call_1', name: 'bash' }, 20), OPTS);
    items = applyEvent(items, ev('session.tool.input.delta', { assistantMessageID: 'a1', id: 'call_1', delta: '{"command":"npm ' }, 21), OPTS);
    items = applyEvent(items, ev('session.tool.input.ended', { assistantMessageID: 'a1', id: 'call_1', text: '{"command":"npm test"}' }, 22), OPTS);
    items = applyEvent(items, ev('session.tool.called', { assistantMessageID: 'a1', id: 'call_1', input: { command: 'npm test' }, executed: true }, 23), OPTS);

    let assistant = assistantOf(items);
    expect(assistant.status).toBe('streaming');
    expect(assistant.blocks.map((b) => b.kind)).toEqual(['reasoning', 'tool']);
    const toolRunning = assistant.blocks[1]!;
    expect(toolRunning).toMatchObject({ kind: 'tool', name: 'bash', status: 'running', input: { command: 'npm test' } });
    expect(assistant.blocks[0]).toMatchObject({ kind: 'reasoning', text: 'Melihat struktur.', done: true });

    items = applyEvent(
      items,
      ev('session.tool.success', { assistantMessageID: 'a1', id: 'call_1', content: [{ type: 'text', text: '8 passed' }] }, 30),
      OPTS,
    );
    items = applyEvent(items, ev('session.step.ended', { assistantMessageID: 'a1', files: ['src/Card.jsx'], cost: 0.02 }, 31), OPTS);
    items = applyEvent(items, ev('session.execution.succeeded', {}, 32), OPTS);

    assistant = assistantOf(items);
    expect(assistant.status).toBe('completed');
    expect(assistant.files).toEqual(['src/Card.jsx']);
    expect(assistant.cost).toBe(0.02);
    expect(assistant.blocks[1]).toMatchObject({ kind: 'tool', status: 'completed', output: '8 passed' });
  });

  it('marks tool errors and execution failures', () => {
    let items: TimelineItem[] = [];
    items = applyEvent(items, ev('session.tool.called', { assistantMessageID: 'a1', id: 'c1', input: { command: 'ls' } }), OPTS);
    items = applyEvent(items, ev('session.tool.failed', { assistantMessageID: 'a1', id: 'c1', error: { message: 'exit 1' } }), OPTS);
    items = applyEvent(items, ev('session.execution.failed', { error: { message: 'Model error' } }, 500), OPTS);
    const assistant = assistantOf(items);
    expect(assistant.status).toBe('failed');
    expect(assistant.error).toBe('Model error');
    expect(assistant.blocks[0]).toMatchObject({ kind: 'tool', status: 'error', error: 'exit 1' });
  });

  it('adds a system error when execution fails before any assistant messages exist', () => {
    const items = applyEvent([], ev('session.execution.failed', { error: { message: 'Provider down' } }, 99), OPTS);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'system', tone: 'error', local: false, text: 'Provider down' });
  });

  it('handles interruption', () => {
    let items: TimelineItem[] = [];
    items = applyEvent(items, ev('session.text.delta', { assistantMessageID: 'a1', ordinal: 0, delta: 'partial' }), OPTS);
    items = applyEvent(items, ev('session.execution.interrupted', { reason: 'user' }, 200), OPTS);
    expect(assistantOf(items).status).toBe('interrupted');
  });

  it('schedules a retry as a warning and resumes streaming', () => {
    let items: TimelineItem[] = [];
    items = applyEvent(items, ev('session.step.failed', { assistantMessageID: 'a1', error: { message: 'rate limit' } }, 10), OPTS);
    expect(assistantOf(items).status).toBe('failed');
    items = applyEvent(items, ev('session.retry.scheduled', { assistantMessageID: 'a1', attempt: 2, error: { message: 'rate limit' } }, 20), OPTS);
    expect(assistantOf(items).status).toBe('streaming');
    expect(items.some((i) => i.kind === 'system' && i.tone === 'warning' && i.text.includes('percobaan 2'))).toBe(true);
  });

  it('recognizes unreachable provider endpoints and explains them', () => {
    expect(providerErrorHint('ECONNREFUSED: Unable to connect. Is the computer able to access the url?')).toContain(
      'Endpoint provider model tidak dapat dihubungi',
    );
    expect(providerErrorHint('fetch failed')).toContain('provider');
    expect(providerErrorHint('rate limit exceeded')).toBeNull();
    expect(providerErrorHint(undefined)).toBeNull();
    const named = providerErrorHint('ECONNREFUSED', { providerID: '9router', id: 'oc/deepseek-v4.1-flash-free', variant: 'default' });
    expect(named).toContain('Provider "9router"');
    expect(named).toContain('oc/deepseek-v4.1-flash-free');
  });

  it('names the failing provider/model in retry notices when the step model is known', () => {
    let items = applyEvent(
      [],
      ev('session.step.started', { assistantMessageID: 'a1', model: { providerID: '9router', id: 'oc/ds-free', variant: 'default' } }),
      OPTS,
    );
    items = applyEvent(
      items,
      ev('session.retry.scheduled', {
        assistantMessageID: 'a1',
        attempt: 2,
        error: { message: 'ECONNREFUSED: Unable to connect.' },
      }),
      OPTS,
    );
    const notice = items.find((i) => i.kind === 'system');
    expect(notice?.kind === 'system' ? notice.text : '').toContain('Provider "9router" (model "oc/ds-free" · default) tidak dapat dihubungi');
  });

  it('adds the provider hint to scheduled retry notices', () => {
    const items = applyEvent(
      [],
      ev('session.retry.scheduled', {
        assistantMessageID: 'a1',
        attempt: 2,
        error: { message: 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?' },
      }),
      OPTS,
    );
    const notice = items.find((i) => i.kind === 'system');
    expect(notice?.kind === 'system' ? notice.text : '').toContain('Mencoba lagi (percobaan 2)');
    expect(notice?.kind === 'system' ? notice.text : '').toContain('Endpoint provider model tidak dapat dihubungi');
  });

  it('adopts an unfinished snapshot block when deltas continue after a resync', () => {
    const snapshot: OpenCodeMessage[] = [
      {
        id: 'msg_live',
        type: 'assistant',
        time: { created: 100 },
        model: { providerID: 'p', id: 'm' },
        content: [{ type: 'text', text: 'Halo ' }],
      },
    ];
    let items = convertMessages(snapshot);
    expect(assistantOf(items).status).toBe('streaming');
    items = applyEvent(items, ev('session.text.delta', { assistantMessageID: 'msg_live', ordinal: 0, delta: 'dunia' }, 120), OPTS);
    const assistant = assistantOf(items);
    expect(assistant.blocks).toHaveLength(1);
    expect(assistant.blocks[0]).toMatchObject({ kind: 'text', text: 'Halo dunia' });
    expect(items.filter((i) => i.kind === 'assistant')).toHaveLength(1);
  });
});

describe('convertMessages', () => {
  const messages: OpenCodeMessage[] = [
    {
      id: 'u1',
      type: 'user',
      text: 'Perbaiki card',
      time: { created: 10 },
      metadata: { inspector: { elementSelector: '.card', attachmentCount: 2, screenshotAttached: true, extraContext: true } },
    },
    {
      id: 'a1',
      type: 'assistant',
      time: { created: 20, completed: 50 },
      model: { providerID: 'acme', id: 'alpha' },
      content: [
        { type: 'reasoning', text: 'Berpikir' },
        { type: 'tool', id: 't1', name: 'edit', state: { status: 'completed', input: { filePath: 'src/Card.jsx' }, content: [{ type: 'text', text: 'ok' }] } },
        { type: 'text', text: 'Selesai.' },
      ],
      snapshot: { files: ['src/Card.jsx'] },
      cost: 0.01,
    },
    { id: 'idle1', type: 'idle', time: { created: 60 }, outcome: 'succeeded' },
    { id: 'm1', type: 'model-switched', time: { created: 70 }, model: { providerID: 'acme', id: 'beta', variant: 'high' } },
    { id: 'sys1', type: 'system', time: { created: 80 }, text: 'Catatan sistem' },
  ];

  it('maps user, assistant, model switch and system messages', () => {
    const items = convertMessages(messages);
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'system', 'system']);
    const user = items[0] as UserItem;
    expect(user).toMatchObject({ id: 'oc:u1', opencodeMessageId: 'u1', text: 'Perbaiki card', state: 'delivered' });
    expect(user.meta).toEqual({ elementSelector: '.card', attachmentCount: 2, screenshotAttached: true, extraContext: true });

    const assistant = items[1] as AssistantItem;
    expect(assistant).toMatchObject({ opencodeMessageId: 'a1', status: 'completed', completedAt: 50, files: ['src/Card.jsx'], cost: 0.01 });
    expect(assistant.model).toEqual({ providerID: 'acme', id: 'alpha' });
    expect(assistant.blocks).toHaveLength(3);
    expect(assistant.blocks[1]).toMatchObject({ kind: 'tool', toolId: 't1', name: 'edit', status: 'completed', output: 'ok' });

    expect(items[2]).toMatchObject({ kind: 'system', text: 'Model diganti ke acme/beta · high', local: false });
    expect(items[3]).toMatchObject({ kind: 'system', text: 'Catatan sistem', local: false });
  });

  it('maps failed assistant messages', () => {
    const items = convertMessages([
      { id: 'a2', type: 'assistant', time: { created: 1 }, content: [], error: { message: 'No credentials' } },
    ]);
    expect((items[0] as AssistantItem).status).toBe('failed');
    expect((items[0] as AssistantItem).error).toBe('No credentials');
  });
});

describe('mergeTimeline', () => {
  const serverItems: TimelineItem[] = [
    { kind: 'user', id: 'oc:u1', opencodeMessageId: 'u1', text: 'first', createdAt: 10, state: 'delivered' },
    { kind: 'assistant', id: 'oc:a1', opencodeMessageId: 'a1', createdAt: 20, status: 'completed', blocks: [] },
    { kind: 'system', id: 'oc:m1', local: false, tone: 'info', text: 'Model diganti ke x', createdAt: 30 },
  ];

  it('keeps local-only items and replaces delivered server messages', () => {
    const local: TimelineItem[] = [
      { kind: 'user', id: 'local-u1', opencodeMessageId: 'u1', text: 'first', createdAt: 10, state: 'delivered' },
      { kind: 'user', id: 'local-failed', text: 'belum terkirim', createdAt: 40, state: 'failed', error: 'x' },
      { kind: 'system', id: 'local-note', local: true, tone: 'info', text: 'catatan lokal', createdAt: 35 },
      { kind: 'system', id: 'ephemeral', local: false, tone: 'info', text: 'Model diganti', createdAt: 20 },
      { kind: 'assistant', id: 'local-a1', opencodeMessageId: 'a1', createdAt: 20, status: 'streaming', blocks: [] },
    ];
    const merged = mergeTimeline(serverItems, local, 100);
    expect(merged.map((i) => i.id)).toEqual(['oc:u1', 'oc:a1', 'oc:m1', 'local-note', 'local-failed']);

    const userItems = merged.filter((i): i is UserItem => i.kind === 'user');
    expect(userItems).toHaveLength(2);
    expect(userItems[0]!.id).toBe('oc:u1');
  });

  it('preserves a recent streaming assistant missing from the snapshot', () => {
    const local: TimelineItem[] = [
      { kind: 'assistant', id: 'live:m9', opencodeMessageId: 'm9', createdAt: 90, status: 'streaming', blocks: [] },
    ];
    const merged = mergeTimeline([], local, 100);
    expect(mergeTimeline([], local, 100).length).toBe(1);
    // stale streams (>5 min) are dropped
    expect(mergeTimeline([], local, 90 + 5 * 60_000 + 1).length).toBe(0);
  });
});

describe('isTimelineRunning and preview', () => {
  it('detects running from last meaningful item', () => {
    const streaming: TimelineItem[] = [
      { kind: 'user', id: 'u', text: 'hi', createdAt: 1, state: 'delivered' },
      { kind: 'assistant', id: 'a', opencodeMessageId: 'a', createdAt: 2, status: 'streaming', blocks: [] },
      { kind: 'system', id: 's', local: true, tone: 'info', text: 'note', createdAt: 3 },
    ];
    expect(isTimelineRunning(streaming)).toBe(true);
    const done: TimelineItem[] = [
      { kind: 'user', id: 'u', text: 'hi', createdAt: 1, state: 'delivered' },
      { kind: 'assistant', id: 'a', opencodeMessageId: 'a', createdAt: 2, status: 'completed', blocks: [] },
    ];
    expect(isTimelineRunning(done)).toBe(false);
    expect(isTimelineRunning([{ kind: 'user', id: 'u', text: 'hi', createdAt: 1, state: 'sending' }])).toBe(true);
  });

  it('builds a preview from the latest content', () => {
    const items: TimelineItem[] = [
      { kind: 'user', id: 'u', text: 'instruksi terakhir', createdAt: 1, state: 'delivered' },
      {
        kind: 'assistant',
        id: 'a',
        opencodeMessageId: 'a',
        createdAt: 2,
        status: 'completed',
        blocks: [{ kind: 'text', key: 't', text: 'Balasan asisten', done: true }],
      },
    ];
    expect(previewFromTimeline(items)).toBe('Balasan asisten');
  });
});
