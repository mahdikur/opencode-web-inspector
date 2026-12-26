import { describe, expect, it } from 'vitest';
import { createMemoryStore, STORAGE_KEYS } from './settings';
import {
  appendExecution,
  createSession,
  duplicateSession,
  loadSessions,
  renameSession,
  saveSessions,
  searchSessions,
  sortSessions,
  touchSession,
} from './sessionRepository';
import type { SidebarSession } from './types';

function make(overrides: Partial<SidebarSession> = {}): SidebarSession {
  return {
    ...createSession({
      projectId: 'proj_1',
      projectName: 'Toko Demo',
      directory: 'C:/projects/toko',
      now: 1000,
    }),
    ...overrides,
  };
}

describe('session repository', () => {
  it('creates sessions with safe defaults', () => {
    const s = createSession({ projectId: 'p', projectName: 'Demo', directory: 'C:/demo', model: null, now: 42 });
    expect(s.id).toMatch(/^ses_/);
    expect(s.title).toBe('Sesi baru');
    expect(s.opencodeSessionId).toBeNull();
    expect(s.selectedElements).toEqual([]);
    expect(s.status).toBe('idle');
    expect(s.diffFiles).toEqual([]);
    expect(s.createdAt).toBe(42);
    expect(s.updatedAt).toBe(42);
  });

  it('hydrates legacy single selectedElement into selectedElements', async () => {
    const store = createMemoryStore();
    await store.set(STORAGE_KEYS.sessions, [
      {
        id: 'ses_legacy',
        title: 'Lama',
        directory: 'C:/old',
        projectId: 'p_old',
        projectName: 'Old',
        selectedElement: {
          tag: 'section',
          id: 'hero',
          classes: [],
          selector: '#hero',
          textPreview: '',
          attributes: {},
          rect: { x: 0, y: 0, width: 10, height: 10 },
          pageUrl: 'http://localhost/',
          pageTitle: '',
          screenshot: null,
          component: null,
          capturedAt: 1,
        },
      },
    ]);
    const hydrated = await loadSessions(store);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]!.selectedElements).toHaveLength(1);
    expect(hydrated[0]!.selectedElements[0]!.selector).toBe('#hero');
    expect(hydrated[0]!.agent).toBe('build');
  });

  it('round-trips through storage and hydrates partial records', async () => {
    const store = createMemoryStore();
    const a = make({ title: 'Redesign Homepage', updatedAt: 5000 });
    const b = make({ title: 'Fix Header', updatedAt: 6000 });
    await saveSessions(store, [a, b]);
    const loaded = await loadSessions(store);
    expect(loaded.map((s) => s.title)).toEqual(['Redesign Homepage', 'Fix Header']);

    // legacy/minimal records survive loading
    await store.set(STORAGE_KEYS.sessions, [
      { id: 'ses_old', title: 'Lama', directory: 'C:/old', projectId: 'p_old', projectName: 'Old' },
      { bad: true },
    ]);
    const hydrated = await loadSessions(store);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]).toMatchObject({
      id: 'ses_old',
      opencodeSessionId: null,
      selectedElements: [],
      diffFiles: [],
      status: 'idle',
      model: null,
    });
  });

  it('sorts by updatedAt and searches multiple terms', () => {
    const sessions = [
      make({ title: 'Redesign Homepage', updatedAt: 3000, lastMessagePreview: 'ubah hero section' }),
      make({ title: 'Fix Mobile Navigation', updatedAt: 5000, projectName: 'Toko Demo' }),
      make({ title: 'Improve Product Card', updatedAt: 4000, lastMessagePreview: 'spacing card lebih compact' }),
    ];
    expect(sortSessions(sessions).map((s) => s.title)).toEqual([
      'Fix Mobile Navigation',
      'Improve Product Card',
      'Redesign Homepage',
    ]);
    expect(searchSessions(sessions, 'CARD').map((s) => s.title)).toEqual(['Improve Product Card']);
    expect(searchSessions(sessions, 'mobile toko').map((s) => s.title)).toEqual(['Fix Mobile Navigation']);
    expect(searchSessions(sessions, '').map((s) => s.title)[0]).toBe('Fix Mobile Navigation');
    expect(searchSessions(sessions, 'tidak-ada')).toEqual([]);
  });

  it('renames with trimming and no-op on empty', () => {
    const s = make({ title: 'Sesi baru' });
    const renamed = renameSession(s, '  Landing page revamp  ', 2000);
    expect(renamed.title).toBe('Landing page revamp');
    expect(renamed.updatedAt).toBe(2000);
    expect(renameSession(s, '   ')).toBe(s);
    expect(renameSession(s, 'Sesi baru')).toBe(s);
  });

  it('duplicates locally with independent arrays and suffix title', () => {
    const source = make({
      title: 'Redesign Homepage',
      opencodeSessionId: 'ses_oc_1',
      modifiedFiles: ['src/Hero.jsx'],
      diffFiles: [{ file: 'src/Hero.jsx', additions: 3, deletions: 1, status: 'modified' }],
      selectedElements: [],
      lastSentElementFingerprint: 'fp',
    });
    const copy = duplicateSession(source, { opencodeSessionId: 'ses_oc_fork', now: 9000 });
    expect(copy.id).not.toBe(source.id);
    expect(copy.title).toBe('Redesign Homepage (salinan)');
    expect(copy.opencodeSessionId).toBe('ses_oc_fork');
    expect(copy.needsResync).toBe(true);
    expect(copy.createdAt).toBe(9000);
    expect(copy.modifiedFiles).not.toBe(source.modifiedFiles);
    copy.diffFiles[0]!.additions = 99;
    expect(source.diffFiles[0]!.additions).toBe(3);

    const localOnly = duplicateSession(source, { opencodeSessionId: null });
    expect(localOnly.opencodeSessionId).toBeNull();
    expect(localOnly.needsResync).toBe(false);
  });

  it('records execution history with a cap', () => {
    let s = make();
    for (let i = 0; i < 55; i++) {
      s = appendExecution(s, { id: `e${i}`, at: i, outcome: 'succeeded' }, 50);
    }
    expect(s.executionHistory).toHaveLength(50);
    expect(s.executionHistory[0]!.id).toBe('e5');
    expect(s.executionHistory[49]!.id).toBe('e54');
  });

  it('touchSession merges patches and bumps updatedAt', () => {
    const s = make({ updatedAt: 1000 });
    const next = touchSession(s, { status: 'running' }, 2500);
    expect(next.status).toBe('running');
    expect(next.updatedAt).toBe(2500);
    expect(next.title).toBe(s.title);
  });
});
