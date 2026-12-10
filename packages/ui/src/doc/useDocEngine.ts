/**
 * TipTap engine for a markdown DocItem.
 *
 *  load      parse once → editor JSON; untouched nodes adopt their original source bytes
 *  edit      ProseMirror transactions only (no markdown parsing per keystroke); IME composition and undo grouping
 *            are handled by ProseMirror's view + history (500 ms group delay)
 *  save      240 ms debounce → incremental serialize (cached per untouched block) → updateDocOptimistic;
 *            no write when the markdown did not change
 *  external  bot / remote content → block-level three-way merge with unsaved local edits (base = last committed,
 *            mine = editor, theirs = incoming) → replace only the changed top-level range, outside the undo stack.
 *            While a save is in flight the incoming text is reconciled as soon as the save settles; overlapping
 *            edits keep the local text and report a conflict (the remote version stays in version history).
 */
import { useEditor, type Editor } from "@tiptap/react";
import type { AnyExtension } from "@tiptap/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DocItem } from "@3pace/shared";
import { createDocExtensions } from "./extensions";
import { adoptSources, diffTopLevel, parseMarkdown, serializeMarkdown, type MdFrame } from "./markdown/markdownIO";
import { mergeMarkdownBlocks, type MergeConflict } from "./markdown/merge";
import { docNodeViews } from "./nodeviews";

export const SAVE_DEBOUNCE_MS = 240;
export const EXTERNAL_META = "tpExternal";

export interface DocEngine {
  editor: Editor | null;
  frame: { current: MdFrame };
  saving: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** current markdown (serialized on demand; cached per untouched block) */
  getMarkdown: () => string;
  flush: () => void;
  /** pending conflict with an external update: autosave is paused until the user resolves it */
  conflict: { conflicts: MergeConflict[] } | null;
  resolveConflict: (choice: ConflictChoice) => void;
  /**
   * Explicit save (manual-save hosts, e.g. mobile 保存): goes through the same conflict gate as autosave — refused
   * while a conflict with a remote update is pending.
   */
  saveNow: () => Promise<{ ok: true } | { ok: false; reason: "conflict" | "readonly" | "failed" }>;
}

/** mine = keep the local block(s), theirs = take the remote block(s), both = keep both (local first). */
export type ConflictChoice = "mine" | "theirs" | "both";

export function useDocEngine(opts: {
  doc: DocItem;
  readOnly: boolean;
  /**
   * Persists `content`. `base` is the server text it was derived from (send it so the server can refuse a stale
   * base). A rejected promise means NOT saved: the merge base is rolled back so the draft stays dirty and retryable.
   */
  save: (docId: string, content: string, base: string) => Promise<unknown>;
  extensions: AnyExtension[];
  placeholder?: string;
  onTransaction?: (editor: Editor) => void;
  /** after the initial document is loaded and its sources adopted */
  onReady?: (editor: Editor) => void;
  /** where the markdown frame (text before the first / after the last block) is kept */
  frameRef?: { current: MdFrame };
  /**
   * false = never save on its own (debounce / unmount / conflict resolution); the host calls `saveNow()`. `doc.content`
   * must then be the latest SERVER text, never the host's local draft.
   */
  autoSave?: boolean;
  /** editor text at mount when it differs from the server text (an unsaved local draft); read once */
  initialContent?: string;
  /** server text `initialContent` was edited from (three-way merge base at mount); read once */
  initialBase?: string;
  /** see DocExtensionOptions.resolveImageSrc (read once at mount) */
  resolveImageSrc?: (src: string) => string | null;
}): DocEngine {
  const { doc, readOnly } = opts;
  const saveRef = useRef(opts.save);
  saveRef.current = opts.save;
  const onTxRef = useRef(opts.onTransaction);
  onTxRef.current = opts.onTransaction;

  // Parsed once per mount (DocsWorkspaceView keys the editor by doc id).
  const initialContent = useRef(opts.initialContent ?? doc.content);
  const autoSave = useRef(opts.autoSave !== false);
  const onReadyRef = useRef(opts.onReady);
  onReadyRef.current = opts.onReady;
  /**
   * Pending conflict: `base` is the common ancestor, `theirs` the latest external text. While set, nothing is
   * saved automatically (the remote version must not be overwritten); resolution re-merges against the CURRENT
   * editor text so typing after the conflict is kept.
   */
  const pending = useRef<{ base: string; theirs: string } | null>(null);
  const [conflict, setConflict] = useState<{ conflicts: MergeConflict[] } | null>(null);
  /** latest content from props (bot / remote / own optimistic echo) */
  const incoming = useRef(doc.content);
  incoming.current = doc.content;
  const reconcileRef = useRef<() => void>(() => {});
  /** an incoming update arrived while a save was in flight */
  const deferredIncoming = useRef(false);
  const ownFrame = useRef<MdFrame>({ leading: "", trailing: "" });
  const frame = opts.frameRef ?? ownFrame;
  /** last text the server CONFIRMED (the merge base for local edits) — never advanced optimistically */
  const lastCommitted = useRef(opts.initialBase ?? doc.content);
  /** the save request currently waiting on the server; repeated saves join or queue behind it */
  const inFlightSave = useRef<{ text: string; result: Promise<boolean> } | null>(null);
  const saveTimer = useRef<number | null>(null);
  const inFlight = useRef(0);
  const docIdRef = useRef(doc.id);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const [saving, setSaving] = useState(false);
  const [hist, setHist] = useState({ canUndo: false, canRedo: false });
  const parsedRef = useRef<ReturnType<typeof parseMarkdown> | null>(null);

  const editor = useEditor(
    {
      extensions: [
        ...createDocExtensions({ views: docNodeViews, placeholder: opts.placeholder, resolveImageSrc: opts.resolveImageSrc }),
        ...opts.extensions,
      ],
      editable: !readOnly,
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: { class: "tp-doc-prose", spellcheck: "false", "aria-label": "文档正文" },
      },
      onBeforeCreate: ({ editor: ed }) => {
        const parsed = parseMarkdown(ed.schema, initialContent.current);
        parsedRef.current = parsed;
        frame.current = { leading: parsed.leading, trailing: parsed.trailing };
        ed.options.content = parsed.doc.toJSON();
      },
      onCreate: ({ editor: ed }) => {
        if (parsedRef.current) {
          adoptSources(ed.state.doc, parsedRef.current.doc);
          parsedRef.current = null;
        }
        onReadyRef.current?.(ed);
      },
      onTransaction: ({ editor: ed, transaction }) => {
        const next = { canUndo: ed.can().undo(), canRedo: ed.can().redo() };
        setHist((cur) => (cur.canUndo === next.canUndo && cur.canRedo === next.canRedo ? cur : next));
        if (transaction.docChanged && !transaction.getMeta(EXTERNAL_META) && !readOnlyRef.current) scheduleSave(ed);
        onTxRef.current?.(ed);
      },
    },
    [],
  );

  const getMarkdown = useCallback(() => {
    if (!editor) return lastCommitted.current;
    if (parsedRef.current) {
      adoptSources(editor.state.doc, parsedRef.current.doc);
      parsedRef.current = null;
    }
    return serializeMarkdown(editor.state.doc, frame.current);
  }, [editor]);
  const getMarkdownRef = useRef(getMarkdown);
  getMarkdownRef.current = getMarkdown;

  /** resolves true when saved (or nothing to save), false when the save was refused / failed */
  const commit = useCallback((docId: string, override?: string): Promise<boolean> => {
    if (pending.current && override === undefined) {
      setSaving(false);
      return Promise.resolve(false); // paused until the conflict is resolved
    }
    const text = override ?? getMarkdownRef.current();
    const running = inFlightSave.current;
    if (running) {
      // a save is still waiting on the server: the same text shares ITS outcome (a refusal is a refusal for every
      // click); a newer text is sent only after it settles, against the base the server actually confirmed
      if (running.text === text) return running.result;
      return running.result.then(() => commit(docId, override));
    }
    if (text === lastCommitted.current) {
      if (inFlight.current === 0) setSaving(false);
      return Promise.resolve(true);
    }
    const base = lastCommitted.current;
    inFlight.current += 1;
    let attempt: Promise<unknown>;
    try {
      attempt = Promise.resolve(saveRef.current(docId, text, base));
    } catch (err) {
      attempt = Promise.reject(err);
    }
    const result = attempt
      .then(
        () => {
          lastCommitted.current = text; // confirmed by the server
          return true;
        },
        () => false, // not saved: the server still holds `base` (or something newer that will arrive as an update)
      )
      .finally(() => {
        if (inFlightSave.current?.result === result) inFlightSave.current = null;
        inFlight.current = Math.max(0, inFlight.current - 1);
        if (inFlight.current === 0 && saveTimer.current === null) setSaving(false);
        // an update that arrived while this save was in flight is reconciled now
        if (inFlight.current === 0 && deferredIncoming.current) {
          deferredIncoming.current = false;
          reconcileRef.current();
        }
      });
    inFlightSave.current = { text, result };
    return result;
  }, []);

  function scheduleSave(_ed?: Editor) {
    if (!autoSave.current) return; // manual-save host: saved only through saveNow()
    setSaving(true);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    const docId = docIdRef.current;
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void commit(docId);
    }, SAVE_DEBOUNCE_MS);
  }

  const flush = useCallback(() => {
    if (!autoSave.current) return;
    const p = pending.current;
    if (p && !readOnlyRef.current) {
      // leaving with an unresolved conflict: persist BOTH versions rather than dropping or overwriting either
      const r = mergeMarkdownBlocks(p.base, getMarkdownRef.current(), p.theirs);
      pending.current = null;
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      void commit(docIdRef.current, r.ok ? r.text : r.bothText);
      return;
    }
    if (saveTimer.current === null) return;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    if (!readOnlyRef.current) void commit(docIdRef.current);
  }, [commit]);

  // flush on unmount (doc switch remounts the editor)
  useEffect(() => () => flush(), [flush]);

  useEffect(() => {
    editor?.setEditable(!readOnly, false);
    if (readOnly) flush();
  }, [editor, readOnly, flush]);

  /** replaces the editor content with `text` as one external (non-undoable) transaction */
  const applyText = useCallback(
    (text: string) => {
      if (!editor || editor.isDestroyed || text === getMarkdownRef.current()) return;
      const parsed = parseMarkdown(editor.schema, text);
      frame.current = { leading: parsed.leading, trailing: parsed.trailing };
      const change = diffTopLevel(editor.state.doc, parsed.doc);
      const tr = editor.state.tr.setMeta("addToHistory", false).setMeta(EXTERNAL_META, true);
      if (change) tr.replaceWith(change.from, change.to, change.nodes);
      editor.view.dispatch(tr);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor],
  );

  // External content (bot write, remote peer, version restore): diff3-merged with unsaved local edits block-wise.
  const reconcile = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    const theirs = incoming.current;
    const base = lastCommitted.current;
    if (theirs === base) return;
    if (inFlight.current > 0) {
      deferredIncoming.current = true; // retried from the save's settle handler
      return;
    }
    const mine = getMarkdownRef.current();
    lastCommitted.current = theirs;
    const p = pending.current;
    if (p) {
      // another external update while a conflict is pending: it descends from the old `theirs`
      p.theirs = theirs;
      const r = mergeMarkdownBlocks(p.base, mine, theirs);
      if (r.ok) {
        pending.current = null;
        setConflict(null);
        applyText(r.text);
        if (r.text !== theirs && !readOnlyRef.current) scheduleSave();
      } else {
        setConflict({ conflicts: r.conflicts });
      }
      return;
    }
    if (mine === theirs) return;
    const merged = mergeMarkdownBlocks(base, mine, theirs);
    if (!merged.ok) {
      // overlapping changes: show mine + every non-conflicting remote hunk, keep the remote side of each conflict
      // in the pending state, and pause autosave until the user decides
      pending.current = { base, theirs };
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      setSaving(false);
      applyText(merged.mineText);
      setConflict({ conflicts: merged.conflicts });
      return;
    }
    applyText(merged.text);
    // local edits that are not part of `theirs` still need saving
    if (merged.text !== theirs && !readOnlyRef.current) scheduleSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, applyText]);

  const resolveConflict = useCallback(
    (choice: ConflictChoice) => {
      const p = pending.current;
      if (!p) return;
      const r = mergeMarkdownBlocks(p.base, getMarkdownRef.current(), p.theirs);
      const text = r.ok ? r.text : choice === "mine" ? r.mineText : choice === "theirs" ? r.theirsText : r.bothText;
      pending.current = null;
      setConflict(null);
      applyText(text);
      if (autoSave.current && !readOnlyRef.current && text !== lastCommitted.current) {
        setSaving(true);
        void commit(docIdRef.current, text);
      }
    },
    [applyText, commit],
  );

  const saveNow = useCallback(async () => {
    if (readOnlyRef.current) return { ok: false as const, reason: "readonly" as const };
    if (pending.current) return { ok: false as const, reason: "conflict" as const };
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const saved = await commit(docIdRef.current);
    return saved ? { ok: true as const } : { ok: false as const, reason: "failed" as const };
  }, [commit]);
  reconcileRef.current = reconcile;

  useEffect(() => {
    reconcile();
  }, [reconcile, doc.content]);

  return { editor, frame, saving, canUndo: hist.canUndo, canRedo: hist.canRedo, getMarkdown, flush, conflict, resolveConflict, saveNow };
}
