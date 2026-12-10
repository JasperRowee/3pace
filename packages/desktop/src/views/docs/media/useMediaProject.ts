/**
 * Single source of truth for the cut workspace: the parsed project + inverse-op history, saved as canonical v2
 * content after a 600ms debounce. Server-side changes (asset import, transcripts, AI reviews) are adopted when
 * no local save is pending. Server routes are always called after `await flush()`: it resolves only once every
 * pending save has been CONFIRMED by the server (`ok: false` when one failed — callers must then abort).
 */
import { parseMediaContent, serializeMediaProject, type DocItem, type MediaOp, type MediaProjectV2 } from "@3pace/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { docSaves } from "../../../state/docSaves.ts";
import { useEditorShellHistory } from "../shell/editorShellBridge.tsx";
import { createMediaHistory, pushEdit, redoEdit, undoEdit, type HistoryResult, type MediaHistory } from "./mediaHistory.ts";

export const MEDIA_SAVE_DEBOUNCE_MS = 600;

/** Outcome of a confirmed save: the content the server now holds, or why it is not there. */
export type MediaSaveResult = { ok: true; content: string } | { ok: false; error: string };
export const MEDIA_SAVE_FAILED = "保存失败：本地修改还没写到服务端（草稿已保留），请稍后重试后再继续";

export function useMediaProject(doc: DocItem, readOnly: boolean) {
  const { updateDocOptimistic } = useAppState();
  const [history, setHistory] = useState<MediaHistory>(() => createMediaHistory(parseMediaContent(doc.content, doc.title).project));
  const historyRef = useRef(history);
  historyRef.current = history;
  const lastContentRef = useRef(doc.content);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<MediaProjectV2 | null>(null);
  const [saving, setSaving] = useState(false);
  const docIdRef = useRef(doc.id);
  docIdRef.current = doc.id;

  // saves run strictly in order; `chainRef` resolves when the last one started has been confirmed
  const chainRef = useRef<Promise<MediaSaveResult>>(Promise.resolve({ ok: true, content: doc.content }));
  const writeNow = useCallback((): Promise<MediaSaveResult> => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    const p = pendingRef.current;
    pendingRef.current = null;
    setSaving(false);
    if (!p) return chainRef.current;
    const content = serializeMediaProject(p);
    lastContentRef.current = content;
    const id = docIdRef.current;
    const run = chainRef.current.then(async (): Promise<MediaSaveResult> => {
      try {
        await updateDocOptimistic(id, { content });
      } catch (err) {
        return { ok: false, error: `${MEDIA_SAVE_FAILED}（${err instanceof Error ? err.message : String(err)}）` };
      }
      // the shared save queue keeps a failed draft instead of throwing
      if (docSaves.get(id)?.status === "failed") return { ok: false, error: MEDIA_SAVE_FAILED };
      return { ok: true, content };
    });
    chainRef.current = run;
    return run;
  }, [updateDocOptimistic]);

  const schedule = useCallback(
    (p: MediaProjectV2) => {
      pendingRef.current = p;
      setSaving(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(writeNow, MEDIA_SAVE_DEBOUNCE_MS);
    },
    [writeNow],
  );

  // adopt external content (SSE / server routes) when nothing local is pending
  useEffect(() => {
    if (doc.content === lastContentRef.current || pendingRef.current) return;
    lastContentRef.current = doc.content;
    const next = parseMediaContent(doc.content, doc.title).project;
    setHistory((h) => ({ ...h, project: next }));
  }, [doc.content, doc.title]);

  useEffect(
    () => () => {
      void writeNow();
    },
    [writeNow],
  );

  const commit = useCallback(
    (r: HistoryResult, save = true): HistoryResult => {
      if (!r.ok) return r;
      historyRef.current = r.history;
      setHistory(r.history);
      if (save) schedule(r.history.project);
      return r;
    },
    [schedule],
  );

  const edit = useCallback(
    (ops: MediaOp[]): HistoryResult => (readOnly ? { ok: false, reason: "只读模式" } : commit(pushEdit(historyRef.current, ops))),
    [commit, readOnly],
  );
  const undo = useCallback(() => (readOnly ? undefined : commit(undoEdit(historyRef.current))), [commit, readOnly]);
  const redo = useCallback(() => (readOnly ? undefined : commit(redoEdit(historyRef.current))), [commit, readOnly]);

  /** Server returned the new canonical project (after flush): adopt it as the saved state. */
  const adopt = useCallback((p: MediaProjectV2) => {
    lastContentRef.current = serializeMediaProject(p);
    setHistory((h) => {
      const next = { ...h, project: p };
      historyRef.current = next;
      return next;
    });
  }, []);

  useEditorShellHistory({ canUndo: !readOnly && history.past.length > 0, canRedo: !readOnly && history.future.length > 0, onUndo: () => undo(), onRedo: () => redo(), saving });

  return { project: history.project, edit, undo, redo, adopt, flush: writeNow, saving, canUndo: history.past.length > 0, canRedo: history.future.length > 0 };
}
