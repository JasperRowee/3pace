import type { AppBootstrapSnapshot, Bot, DocItem, Message, ThreadSummary } from "@3pace/shared";

const DB_NAME = "3pace_mobile_postbox_v1";
const DB_VERSION = 1;

const STORE_META = "meta";
const STORE_THREADS = "threads";
const STORE_MESSAGES = "messages";
const STORE_BOTS = "bots";
const STORE_DOCS = "docs";

const META_KEY = "snapshot_meta";
const CACHED_SNAPSHOT_KEY = "3pace-mobile-cached-snapshot-v1";
const LEGACY_CACHED_SNAPSHOT_KEY = "3pace_cached_snapshot_v1";

const FULL_PERSIST_DEBOUNCE_MS = 250;

type SnapshotMetaFields = Omit<
  AppBootstrapSnapshot,
  "threads" | "messagesByThread" | "bots" | "docs"
>;

interface MetaRecord {
  key: string;
  meta: SnapshotMetaFields;
  lastSyncTs: number;
  updatedAt: number;
}

interface ThreadMessagesRecord {
  threadId: string;
  messages: Message[];
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let idbUnavailable = false;

function openLocalDb(): Promise<IDBDatabase | null> {
  if (idbUnavailable || typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_THREADS)) {
          db.createObjectStore(STORE_THREADS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_MESSAGES)) {
          db.createObjectStore(STORE_MESSAGES, { keyPath: "threadId" });
        }
        if (!db.objectStoreNames.contains(STORE_BOTS)) {
          db.createObjectStore(STORE_BOTS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_DOCS)) {
          db.createObjectStore(STORE_DOCS, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        idbUnavailable = true;
        resolve(null);
      };
      request.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      idbUnavailable = true;
      resolve(null);
    }
  });

  return dbPromise;
}

function deriveSyncTsFromSnapshot(snap: AppBootstrapSnapshot): number {
  let maxAt = 0;
  if (Array.isArray(snap.threads)) {
    for (const t of snap.threads) {
      if (typeof t.lastMessageAt === "number" && t.lastMessageAt > maxAt) {
        maxAt = t.lastMessageAt;
      }
    }
  }
  return maxAt > 0 ? maxAt : Date.now();
}

function stripSnapshotForLocalStorageFallback(data: AppBootstrapSnapshot): AppBootstrapSnapshot {
  return {
    ...data,
    docs: [],
    skills: [],
    models: [],
    workflowNets: [],
    workflowNetRuns: [],
  };
}

function loadFallbackLocalStorage(): { snapshot: AppBootstrapSnapshot; lastSyncTs: number } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw =
      window.localStorage.getItem(CACHED_SNAPSHOT_KEY) ??
      window.localStorage.getItem(LEGACY_CACHED_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AppBootstrapSnapshot;
    if (parsed && typeof parsed === "object" && parsed.me && Array.isArray(parsed.threads)) {
      return {
        snapshot: parsed,
        lastSyncTs: deriveSyncTsFromSnapshot(parsed),
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function saveFallbackLocalStorage(snap: AppBootstrapSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      CACHED_SNAPSHOT_KEY,
      JSON.stringify(stripSnapshotForLocalStorageFallback(snap)),
    );
  } catch {
    // ignore quota errors
  }
}

function extractMetaRecord(snap: AppBootstrapSnapshot, syncTs: number): MetaRecord {
  const { threads: _t, messagesByThread: _m, bots: _b, docs: _d, ...metaRest } = snap;
  return {
    key: META_KEY,
    meta: metaRest,
    lastSyncTs: syncTs,
    updatedAt: Date.now(),
  };
}

/**
 * Fast parallel `getAll()` read across all Postbox object stores for ~5ms cold-boot hydration.
 * Falls back gracefully to legacy localStorage snapshot if IndexedDB is empty or unavailable.
 */
export async function hydrateSnapshotFromLocalDb(): Promise<{
  snapshot: AppBootstrapSnapshot;
  lastSyncTs: number;
} | null> {
  const db = await openLocalDb();
  if (!db) {
    return loadFallbackLocalStorage();
  }

  try {
    const result = await new Promise<{ snapshot: AppBootstrapSnapshot; lastSyncTs: number } | null>(
      (resolve) => {
        try {
          const tx = db.transaction(
            [STORE_META, STORE_THREADS, STORE_MESSAGES, STORE_BOTS, STORE_DOCS],
            "readonly",
          );
          const metaReq = tx.objectStore(STORE_META).get(META_KEY);
          const threadsReq = tx.objectStore(STORE_THREADS).getAll();
          const messagesReq = tx.objectStore(STORE_MESSAGES).getAll();
          const botsReq = tx.objectStore(STORE_BOTS).getAll();
          const docsReq = tx.objectStore(STORE_DOCS).getAll();

          tx.oncomplete = () => {
            const metaRec = metaReq.result as MetaRecord | undefined;
            if (!metaRec || !metaRec.meta || !metaRec.meta.me) {
              resolve(null);
              return;
            }
            const threads = Array.isArray(threadsReq.result)
              ? (threadsReq.result as ThreadSummary[])
              : [];
            const messageRows = Array.isArray(messagesReq.result)
              ? (messagesReq.result as ThreadMessagesRecord[])
              : [];
            const bots = Array.isArray(botsReq.result) ? (botsReq.result as Bot[]) : [];
            const docs = Array.isArray(docsReq.result) ? (docsReq.result as DocItem[]) : [];

            const messagesByThread: Record<string, Message[]> = {};
            for (const row of messageRows) {
              if (row && typeof row.threadId === "string" && Array.isArray(row.messages)) {
                messagesByThread[row.threadId] = row.messages;
              }
            }

            const snapshot: AppBootstrapSnapshot = {
              ...metaRec.meta,
              threads,
              messagesByThread,
              bots,
              docs,
            };

            const lastSyncTs =
              typeof metaRec.lastSyncTs === "number" && metaRec.lastSyncTs > 0
                ? metaRec.lastSyncTs
                : deriveSyncTsFromSnapshot(snapshot);

            resolve({ snapshot, lastSyncTs });
          };
          tx.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      },
    );

    if (result) return result;
    return loadFallbackLocalStorage();
  } catch {
    return loadFallbackLocalStorage();
  }
}

async function writeFullSnapshotNow(snap: AppBootstrapSnapshot, syncTs: number): Promise<void> {
  const db = await openLocalDb();
  if (!db) {
    saveFallbackLocalStorage(snap);
    return;
  }

  const now = Date.now();
  const metaRecord = extractMetaRecord(snap, syncTs);

  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(
        [STORE_META, STORE_THREADS, STORE_MESSAGES, STORE_BOTS, STORE_DOCS],
        "readwrite",
      );
      const metaStore = tx.objectStore(STORE_META);
      const threadsStore = tx.objectStore(STORE_THREADS);
      const messagesStore = tx.objectStore(STORE_MESSAGES);
      const botsStore = tx.objectStore(STORE_BOTS);
      const docsStore = tx.objectStore(STORE_DOCS);

      metaStore.put(metaRecord);

      threadsStore.clear();
      for (const thread of snap.threads ?? []) {
        if (thread && thread.id) threadsStore.put(thread);
      }

      messagesStore.clear();
      const entries = Object.entries(snap.messagesByThread ?? {});
      for (const [threadId, messages] of entries) {
        if (!threadId || !Array.isArray(messages)) continue;
        const rec: ThreadMessagesRecord = {
          threadId,
          messages,
          updatedAt: now,
        };
        messagesStore.put(rec);
      }

      botsStore.clear();
      for (const bot of snap.bots ?? []) {
        if (bot && bot.id) botsStore.put(bot);
      }

      docsStore.clear();
      for (const doc of snap.docs ?? []) {
        if (doc && doc.id) docsStore.put(doc);
      }

      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });

  if (!ok) {
    saveFallbackLocalStorage(snap);
  }
}

let fullPersistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingFullSnapshot: { snap: AppBootstrapSnapshot; syncTs: number } | null = null;
let pendingFullResolvers: Array<() => void> = [];

/**
 * Debounced non-blocking full snapshot persistence across per-table IndexedDB stores.
 * Pass `immediate = true` when flushing synchronously on app backgrounding.
 */
export function persistFullSnapshotToLocalDb(
  snap: AppBootstrapSnapshot,
  syncTs: number,
  immediate = false,
): Promise<void> {
  if (immediate) {
    if (fullPersistTimer !== null) {
      clearTimeout(fullPersistTimer);
      fullPersistTimer = null;
    }
    pendingFullSnapshot = null;
    const resolvers = pendingFullResolvers;
    pendingFullResolvers = [];
    return writeFullSnapshotNow(snap, syncTs).finally(() => {
      for (const r of resolvers) r();
    });
  }

  pendingFullSnapshot = { snap, syncTs };
  return new Promise<void>((resolve) => {
    pendingFullResolvers.push(resolve);
    if (fullPersistTimer !== null) return;
    fullPersistTimer = setTimeout(() => {
      fullPersistTimer = null;
      const payload = pendingFullSnapshot;
      const resolvers = pendingFullResolvers;
      pendingFullSnapshot = null;
      pendingFullResolvers = [];
      if (!payload) {
        for (const r of resolvers) r();
        return;
      }
      void writeFullSnapshotNow(payload.snap, payload.syncTs).finally(() => {
        for (const r of resolvers) r();
      });
    }, FULL_PERSIST_DEBOUNCE_MS);
  });
}

/**
 * O(1) incremental persistence: writes ONLY the changed threads' message arrays plus
 * updated `meta`, `threads`, and `bots` without touching unchanged threads or `docs`.
 */
export async function persistDeltaToLocalDb(
  changedThreadIds: string[],
  snap: AppBootstrapSnapshot,
  syncTs: number,
): Promise<void> {
  const db = await openLocalDb();
  if (!db) {
    saveFallbackLocalStorage(snap);
    return;
  }

  const now = Date.now();
  const metaRecord = extractMetaRecord(snap, syncTs);
  const uniqueThreadIds = Array.from(new Set(changedThreadIds.filter(Boolean)));

  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(
        [STORE_META, STORE_THREADS, STORE_MESSAGES, STORE_BOTS],
        "readwrite",
      );
      const metaStore = tx.objectStore(STORE_META);
      const threadsStore = tx.objectStore(STORE_THREADS);
      const messagesStore = tx.objectStore(STORE_MESSAGES);
      const botsStore = tx.objectStore(STORE_BOTS);

      metaStore.put(metaRecord);

      for (const thread of snap.threads ?? []) {
        if (thread && thread.id) threadsStore.put(thread);
      }

      for (const bot of snap.bots ?? []) {
        if (bot && bot.id) botsStore.put(bot);
      }

      for (const threadId of uniqueThreadIds) {
        const msgs = snap.messagesByThread?.[threadId];
        if (Array.isArray(msgs)) {
          const rec: ThreadMessagesRecord = {
            threadId,
            messages: msgs,
            updatedAt: now,
          };
          messagesStore.put(rec);
        } else {
          messagesStore.delete(threadId);
        }
      }

      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });

  if (!ok) {
    saveFallbackLocalStorage(snap);
  }
}
