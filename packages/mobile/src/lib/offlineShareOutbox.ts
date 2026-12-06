import type { IncomingSharePayload } from "../screens/MobileIncomingShareSheet.tsx";

export interface PendingOfflineShare {
  id: string;
  threadId: string;
  threadTitle: string;
  payload: IncomingSharePayload;
  note: string;
  createdAt: number;
}

const DB_NAME = "3pace-mobile-offline-share-outbox";
const DB_VERSION = 1;
const STORE_NAME = "shares";

function openOutboxDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function generateShareId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `share_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function listPendingOfflineShares(): Promise<PendingOfflineShare[]> {
  const db = await openOutboxDB();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as PendingOfflineShare[]) : [];
        rows.sort((a, b) => a.createdAt - b.createdAt);
        resolve(rows);
      };
      req.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
      tx.onabort = () => db.close();
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function enqueuePendingOfflineShare(
  input: Omit<PendingOfflineShare, "id" | "createdAt"> & { id?: string; createdAt?: number },
): Promise<PendingOfflineShare> {
  const record: PendingOfflineShare = {
    id: input.id ?? generateShareId(),
    threadId: input.threadId,
    threadTitle: input.threadTitle,
    payload: input.payload,
    note: input.note,
    createdAt: input.createdAt ?? Date.now(),
  };
  const db = await openOutboxDB();
  if (!db) {
    throw new Error("IndexedDB unavailable");
  }
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onerror = () => reject(req.error ?? new Error("Failed to save offline share"));
      tx.oncomplete = () => {
        db.close();
        resolve(record);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error("Failed to commit offline share"));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error("Aborted saving offline share"));
      };
    } catch (err) {
      db.close();
      reject(err);
    }
  });
}

export async function removePendingOfflineShare(id: string): Promise<void> {
  const db = await openOutboxDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearPendingOfflineShares(): Promise<void> {
  const db = await openOutboxDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
