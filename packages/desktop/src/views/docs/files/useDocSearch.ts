/** Track 9 live FTS5 search: 150ms debounce, aborts superseded requests, idle below 2 characters. */
import { useEffect, useState } from "react";
import type { DocSearchHit } from "@3pace/shared";
import { searchDocs, type SearchResult } from "./fileCenterApi";

export interface DocSearchState {
  status: "idle" | "loading" | "ready" | "error";
  hits: DocSearchHit[];
  engine: "fts5" | "scan" | null;
  error: string | null;
}

const IDLE: DocSearchState = { status: "idle", hits: [], engine: null, error: null };

export function useDocSearch(
  query: string,
  opts: {
    debounceMs?: number;
    minChars?: number;
    limit?: number;
    search?: (q: string, o: { signal?: AbortSignal; limit?: number }) => Promise<SearchResult>;
  } = {},
): DocSearchState {
  const debounceMs = opts.debounceMs ?? 150;
  const minChars = opts.minChars ?? 2;
  const limit = opts.limit ?? 100;
  const search = opts.search ?? searchDocs;
  const [state, setState] = useState<DocSearchState>(IDLE);
  const q = query.trim();

  useEffect(() => {
    if (q.length < minChars) {
      setState(IDLE);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setState((s) => ({ ...s, status: "loading", error: null }));
      void search(q, { signal: ctrl.signal, limit }).then((res) => {
        if (ctrl.signal.aborted) return;
        if (res.ok) setState({ status: "ready", hits: res.hits, engine: res.engine, error: null });
        else if (res.code !== "ABORTED") setState({ status: "error", hits: [], engine: null, error: res.error });
      });
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, minChars, debounceMs, limit, search]);

  return state;
}
