import { openDB, type IDBPDatabase } from 'idb';
import type { TimelineItem } from './types';

export interface TimelineStore {
  load(sessionId: string): Promise<TimelineItem[]>;
  save(sessionId: string, items: TimelineItem[]): Promise<void>;
  remove(sessionId: string): Promise<void>;
}

interface TimelineRecord {
  items: TimelineItem[];
  updatedAt: number;
}

const DB_NAME = 'opencode-inspector';
const STORE_NAME = 'timelines';

export function createIndexedDbTimelineStore(): TimelineStore {
  let dbPromise: Promise<IDBPDatabase> | null = null;
  const db = (): Promise<IDBPDatabase> => {
    if (!dbPromise) {
      dbPromise = openDB(DB_NAME, 1, {
        upgrade(database) {
          if (!database.objectStoreNames.contains(STORE_NAME)) {
            database.createObjectStore(STORE_NAME);
          }
        },
      });
    }
    return dbPromise;
  };

  return {
    async load(sessionId: string): Promise<TimelineItem[]> {
      try {
        const record = (await (await db()).get(STORE_NAME, sessionId)) as TimelineRecord | undefined;
        return Array.isArray(record?.items) ? record.items : [];
      } catch {
        return [];
      }
    },
    async save(sessionId: string, items: TimelineItem[]): Promise<void> {
      try {
        const record: TimelineRecord = { items, updatedAt: Date.now() };
        await (await db()).put(STORE_NAME, record, sessionId);
      } catch {
        /* cache writes are best-effort */
      }
    },
    async remove(sessionId: string): Promise<void> {
      try {
        await (await db()).delete(STORE_NAME, sessionId);
      } catch {
        /* ignore */
      }
    },
  };
}

/** In-memory timeline store (tests, and fallback when IndexedDB is unavailable). */
export function createMemoryTimelineStore(): TimelineStore & { has(sessionId: string): boolean; raw(): Map<string, TimelineItem[]> } {
  const data = new Map<string, TimelineItem[]>();
  return {
    async load(sessionId) {
      return structuredClone(data.get(sessionId) ?? []);
    },
    async save(sessionId, items) {
      data.set(sessionId, structuredClone(items));
    },
    async remove(sessionId) {
      data.delete(sessionId);
    },
    has(sessionId) {
      return data.has(sessionId);
    },
    raw() {
      return data;
    },
  };
}
