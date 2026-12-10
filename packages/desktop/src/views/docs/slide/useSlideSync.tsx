/**
 * React glue for `SlideSync`: debounced autosave (PATCH {content, baseFingerprint}), external bodies (AI accept,
 * version restore, other devices) merged into the open draft, conflict bar that keeps the draft until the user picks.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { saveSlideContent } from "./slideApi.ts";
import type { SlideSession } from "./slideSession.ts";
import { SlideSync, type SlideSyncConflict } from "./slideSync.ts";

export const SLIDE_AUTOSAVE_MS = 600;

export function useSlideSync(opts: {
  docId: string;
  session: SlideSession;
  serverContent: string | null | undefined;
  serverStamp?: number;
  readOnly: boolean;
  onDeckReplaced: () => void;
  flash: (text: string) => void;
}) {
  const { docId, session, serverContent, serverStamp, readOnly } = opts;
  const initial = useRef({ content: serverContent ?? "", stamp: serverStamp });
  const sync = useMemo(() => new SlideSync(session, initial.current.content, { save: (c, f) => saveSlideContent(docId, c, f) }, initial.current.stamp), [docId, session]);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<SlideSyncConflict | null>(null);
  const timer = useRef<number | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const stampRef = useRef(serverStamp);
  stampRef.current = serverStamp;
  const cb = useRef(opts);
  cb.current = opts;

  const persist = useCallback(async (): Promise<void> => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (readOnly) return;
    if (inflight.current) {
      await inflight.current;
      if (!session.dirty()) return;
    }
    const run = (async () => {
      const before = session.deck;
      setSaving(true);
      try {
        const outcome = await sync.flush();
        if (outcome === "conflict") setConflict(sync.conflict);
        if (outcome === "error" && sync.lastError) cb.current.flash(`保存失败：${sync.lastError}`);
      } finally {
        setSaving(false);
      }
      if (session.deck !== before) cb.current.onDeckReplaced();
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
    timer.current = window.setTimeout(() => void persistRef.current(), SLIDE_AUTOSAVE_MS);
  }, []);

  useEffect(() => {
    if (typeof serverContent !== "string") return;
    const outcome = sync.receive(serverContent, stampRef.current);
    if (outcome === "conflict") setConflict(sync.conflict);
    if (outcome === "replaced" || outcome === "merged") cb.current.onDeckReplaced();
    if (outcome === "merged") schedule();
  }, [serverContent, sync, schedule]);

  useEffect(() => () => void persistRef.current(), []);

  const resolve = useCallback(
    (choice: "mine" | "theirs") => {
      sync.resolve(choice);
      setConflict(null);
      cb.current.onDeckReplaced();
      if (session.dirty()) void persistRef.current();
    },
    [sync, session],
  );

  return { saving, conflict, schedule, persist, resolve };
}
