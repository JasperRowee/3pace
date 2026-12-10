/**
 * Track 1 · mobile host cache of full doc bodies (slim snapshots carry `content: ""`). Every entry is tagged with
 * the server `updatedAt` it belongs to, so it can never mask a newer server body (the viewer picks the newest
 * version; an older cache entry is ignored and a refetch is triggered).
 */
import { useCallback, useState } from "react";

export interface CachedDocBody {
  content: string;
  updatedAt: number;
}

export function useDocContentCache() {
  const [entries, setEntries] = useState<Record<string, CachedDocBody>>({});
  const cacheFor = useCallback((docId: string): CachedDocBody | undefined => entries[docId], [entries]);
  const remember = useCallback((docId: string, content: string, updatedAt?: number) => {
    if (typeof updatedAt !== "number") return; // a body without a server version is not cacheable
    setEntries((prev) => {
      const cur = prev[docId];
      if (cur && cur.updatedAt > updatedAt) return prev; // never regress to an older version
      if (cur && cur.updatedAt === updatedAt && cur.content === content) return prev;
      return { ...prev, [docId]: { content, updatedAt } };
    });
  }, []);
  return { cacheFor, remember };
}
