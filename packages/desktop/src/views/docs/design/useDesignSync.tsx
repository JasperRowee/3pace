/**
 * React glue for `DesignSync` (shared by the design editor and the image editor): debounced autosave with the
 * editing base, external bodies (AI writes, other devices) merged into the open draft, and a conflict bar that keeps
 * the draft until the user picks "keep mine" or "take latest".
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { saveDesignContent } from "./designApi.ts";
import type { DesignSession } from "./designSession.ts";
import { DesignSync, type DesignSyncConflict } from "./designSync.ts";

export const AUTOSAVE_MS = 600;

export function useDesignSync(opts: {
  docId: string;
  session: DesignSession;
  /** the doc body as the app currently knows it (server state) */
  serverContent: string | null | undefined;
  /** the server revision (`doc.docRev`) for `serverContent`: orders echoes (a restored old body is still a new state) */
  serverStamp?: number;
  readOnly: boolean;
  /** the scene object was replaced (merge / remote body / conflict resolution): re-render the canvas */
  onSceneReplaced: () => void;
  flash: (text: string) => void;
  /** extra gate, read at save time (e.g. image docs whose body holds foreign text, or layers already burned in) */
  canWrite?: () => boolean;
}) {
  const { docId, session, serverContent, serverStamp, readOnly } = opts;
  const initial = useRef({ content: serverContent ?? "", stamp: serverStamp });
  const sync = useMemo(
    () => new DesignSync(session, initial.current.content, { save: (c, f) => saveDesignContent(docId, c, f) }, initial.current.stamp),
    [docId, session],
  );
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<DesignSyncConflict | null>(null);
  const timer = useRef<number | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const suspended = useRef(false);
  const stampRef = useRef(serverStamp);
  stampRef.current = serverStamp;
  const cb = useRef(opts);
  cb.current = opts;

  const persist = useCallback(async (): Promise<void> => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (readOnly || suspended.current || (cb.current.canWrite && !cb.current.canWrite())) return;
    if (inflight.current) {
      await inflight.current;
      if (!session.dirty()) return;
    }
    const run = (async () => {
      const before = session.scene;
      setSaving(true);
      try {
        const outcome = await sync.flush();
        if (outcome === "conflict") setConflict(sync.conflict);
        if (outcome === "error" && sync.lastError) cb.current.flash(`保存失败：${sync.lastError}`);
      } finally {
        setSaving(false);
      }
      if (session.scene !== before) cb.current.onSceneReplaced();
    })();
    inflight.current = run;
    try {
      await run;
    } finally {
      if (inflight.current === run) inflight.current = null;
    }
  }, [readOnly, session, sync]);
  const persistRef = useRef(persist);
  persistRef.current = persist;

  const schedule = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void persistRef.current(), AUTOSAVE_MS);
  }, []);

  // bodies written elsewhere (AI design_apply_ops, version restore, another device) — even inside the debounce window
  useEffect(() => {
    if (typeof serverContent !== "string") return;
    // only a changed BODY is an event; metadata-only updates (e.g. an optimistic rename stamped with the client
    // clock) must not advance the server ordering
    const outcome = sync.receive(serverContent, stampRef.current);
    if (outcome === "conflict") setConflict(sync.conflict);
    if (outcome === "replaced" || outcome === "merged") cb.current.onSceneReplaced();
    if (outcome === "merged") schedule();
  }, [serverContent, sync, schedule]);

  // flush on unmount / doc switch
  useEffect(() => () => void persistRef.current(), []);

  const resolve = useCallback(
    (choice: "mine" | "theirs") => {
      sync.resolve(choice);
      setConflict(null);
      cb.current.onSceneReplaced();
      // whatever of mine survived the merge (my side of the conflict, or independent edits kept under "take latest")
      // is saved right away; a draft equal to the server body is clean and saves nothing
      if (session.dirty()) void persistRef.current();
    },
    [sync, session],
  );

  /** Pauses autosave (pending debounce dropped) and waits for a save already in flight; `resume` re-enables it. */
  const suspend = useCallback(async () => {
    suspended.current = true;
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    await inflight.current;
  }, []);
  const resume = useCallback(() => {
    suspended.current = false;
  }, []);

  return { saving, conflict, schedule, persist, resolve, suspend, resume };
}

/** Inline conflict bar (Swiss monochrome; no blue). */
export function SyncConflictBar({ conflict, onResolve }: { conflict: DesignSyncConflict | null; onResolve: (choice: "mine" | "theirs") => void }) {
  if (!conflict) return null;
  const btn = "tp-press h-7 rounded-[999px] px-3 text-[12px]";
  return (
    <div role="alert" className="absolute left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-2 rounded-[12px] px-3 py-2 text-[12px]" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}>
      <span>
        这份稿件已被 AI 或其他端修改，与你未保存的修改冲突（<span className="tp-tabular">{conflict.keys.length}</span> 处）。你的修改尚未保存。
      </span>
      <button type="button" className={btn} style={{ background: "var(--accent)", color: "var(--bg-canvas)" }} onClick={() => onResolve("mine")}>
        保留我的修改
      </button>
      <button type="button" className={btn} style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-strong)" }} onClick={() => onResolve("theirs")}>
        采用最新版本
      </button>
    </div>
  );
}
