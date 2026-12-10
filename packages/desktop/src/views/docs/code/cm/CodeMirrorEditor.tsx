/**
 * React host for one CodeMirror 6 EditorView shared by all tabs.
 * Switching tabs swaps `EditorState`s through `TabStateStore` (view.setState), so every tab keeps its own
 * undo stack, selection and scroll-independent doc. External value changes (reload from disk, AI revert)
 * are applied as a transaction, never by recreating the view. Undo/Redo is published to the EditorShell.
 */
import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { unifiedMergeView } from "@codemirror/merge";
import { Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useEditorShellHistory } from "../../shell/editorShellBridge.tsx";
import { classifyFileText, type FileTextProfile } from "../files/fileGuards.ts";
import { detectCodeLanguage, loadLanguageSupport } from "./languages.ts";
import { codeExtensions } from "./setup.ts";
import type { TabStateStore } from "./tabStates.ts";

export interface CodeSelectionInfo {
  from: number;
  to: number;
  line: number;
  col: number;
  selChars: number;
  selLines: number;
}

export interface CodeMirrorHandle {
  readonly view: EditorView | null;
  focus(): void;
  getText(): string;
  getSelection(): { from: number; to: number };
}

export interface CodeMirrorEditorProps {
  tabKey: string;
  value: string;
  fileName: string;
  store: TabStateStore;
  readOnly?: boolean;
  publishHistory?: boolean;
  /** Editor-local save debounce in flight (shown by the shell's save indicator) */
  saving?: boolean;
  lineWrapping?: boolean;
  /** When set, shows a unified diff (@codemirror/merge) of the buffer against this original text */
  diffOriginal?: string | null;
  /** External value replacements (templates) join the undo history; disk reloads do not (default) */
  externalChangesUndoable?: boolean;
  /** Extra extensions (AI review, ghost text, keymaps); stable identity expected */
  extensions?: Extension[];
  /** `meta.origin === "review"` when every change came from an AI-review decision (accept / reject / restore) */
  onChange?: (text: string, meta: CodeChangeMeta) => void;
  onSelectionChange?: (info: CodeSelectionInfo) => void;
  className?: string;
}

export interface CodeChangeMeta {
  origin: "review" | "edit";
}

const historyFlags = (state: EditorState | undefined) => ({
  canUndo: state ? undoDepth(state) > 0 : false,
  canRedo: state ? redoDepth(state) > 0 : false,
});

export const CodeMirrorEditor = forwardRef<CodeMirrorHandle, CodeMirrorEditorProps>(function CodeMirrorEditor(props, ref) {
  const { tabKey, value, fileName, store, readOnly = false, publishHistory = false, lineWrapping = false, extensions } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const tabRef = useRef(tabKey);
  const languageSlot = useRef(new Compartment());
  const mergeSlot = useRef(new Compartment());
  const propsRef = useRef(props);
  propsRef.current = props;
  const [flags, setFlags] = useState(() => historyFlags(undefined));
  const profile: FileTextProfile = classifyFileText(value);
  const binary = profile.kind === "binary";

  const makeState = (key: string, text: string): EditorState => {
    const p = classifyFileText(text);
    return EditorState.create({
      doc: text,
      extensions: [
        languageSlot.current.of([]),
        mergeSlot.current.of([]),
        codeExtensions({ profile: p, readOnly, language: null, lineWrapping, extra: extensions }),
        EditorView.updateListener.of((u: ViewUpdate) => {
          if (tabRef.current !== key) return;
          if (u.docChanged) {
            const review = u.transactions.every((tr) => !tr.docChanged || tr.isUserEvent("review"));
            propsRef.current.onChange?.(u.state.doc.toString(), { origin: review ? "review" : "edit" });
          }
          if (u.docChanged || u.transactions.length) setFlags(historyFlags(u.state));
          if (u.selectionSet || u.docChanged) {
            const sel = u.state.selection.main;
            const line = u.state.doc.lineAt(sel.head);
            const startLine = u.state.doc.lineAt(sel.from).number;
            const endLine = u.state.doc.lineAt(sel.to).number;
            propsRef.current.onSelectionChange?.({
              from: sel.from,
              to: sel.to,
              line: line.number,
              col: sel.head - line.from + 1,
              selChars: sel.to - sel.from,
              selLines: sel.empty ? 0 : endLine - startLine + 1,
            });
          }
        }),
      ],
    });
  };

  // Lazy grammar per tab (dynamic import, own chunk)
  const loadLanguage = (key: string, name: string, text: string) => {
    if (!classifyFileText(text).highlight) return;
    void loadLanguageSupport(detectCodeLanguage(name)).then((lang) => {
      const view = viewRef.current;
      if (!lang || !view || tabRef.current !== key) return;
      view.dispatch({ effects: languageSlot.current.reconfigure(lang) });
      store.set(key, view.state);
    });
  };

  // Mount once
  useEffect(() => {
    if (binary || !hostRef.current) return;
    const state = store.get(tabKey) ?? makeState(tabKey, value);
    if (!store.has(tabKey)) store.set(tabKey, state, value);
    tabRef.current = tabKey;
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setFlags(historyFlags(view.state));
    loadLanguage(tabKey, fileName, value);
    return () => {
      store.set(tabRef.current, view.state);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [binary]);

  // Tab switch: park the outgoing state, restore (or create) the incoming one
  useEffect(() => {
    const view = viewRef.current;
    if (!view || tabRef.current === tabKey) return;
    store.set(tabRef.current, view.state);
    const existing = store.get(tabKey);
    const next = existing ?? makeState(tabKey, value);
    if (!existing) store.set(tabKey, next, value);
    tabRef.current = tabKey;
    view.setState(next);
    setFlags(historyFlags(next));
    loadLanguage(tabKey, fileName, value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabKey]);

  // External value (disk reload / server revert): replace doc as one transaction, keep history
  useEffect(() => {
    const view = viewRef.current;
    if (!view || tabRef.current !== tabKey) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      userEvent: "external.reload",
      annotations: propsRef.current.externalChangesUndoable ? [] : [Transaction.addToHistory.of(false)],
    });
    store.set(tabKey, view.state);
  }, [value, tabKey, store]);

  // Unified diff (@codemirror/merge) against the saved text. The merge field keeps its first `original`,
  // so a changed baseline is applied by removing and re-adding the extension.
  const diffOriginal = props.diffOriginal ?? null;
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: mergeSlot.current.reconfigure([]) });
    if (diffOriginal !== null) {
      view.dispatch({
        effects: mergeSlot.current.reconfigure(
          unifiedMergeView({ original: diffOriginal, mergeControls: false, highlightChanges: true, gutter: true }),
        ),
      });
    }
  }, [diffOriginal, tabKey]);

  useImperativeHandle(
    ref,
    () => ({
      get view() {
        return viewRef.current;
      },
      focus: () => viewRef.current?.focus(),
      getText: () => viewRef.current?.state.doc.toString() ?? value,
      getSelection: () => {
        const sel = viewRef.current?.state.selection.main;
        return sel ? { from: sel.from, to: sel.to } : { from: 0, to: 0 };
      },
    }),
    [value],
  );

  useEditorShellHistory(
    publishHistory
      ? {
          canUndo: !readOnly && flags.canUndo,
          canRedo: !readOnly && flags.canRedo,
          onUndo: () => {
            const v = viewRef.current;
            if (v) undo(v);
          },
          onRedo: () => {
            const v = viewRef.current;
            if (v) redo(v);
          },
          saving: props.saving ?? false,
        }
      : { canUndo: false, canRedo: false, onUndo: () => {}, onRedo: () => {} },
  );

  if (binary) {
    return (
      <div
        className="flex flex-1 items-center justify-center p-8 text-[12.5px]"
        style={{ color: "var(--ink-tertiary)", background: "var(--bg-canvas)" }}
      >
        二进制文件，无法在代码编辑器中打开
      </div>
    );
  }
  return (
    <div
      ref={hostRef}
      className={props.className ?? "min-h-0 min-w-0 flex-1 overflow-hidden"}
      data-file-profile={profile.kind}
    />
  );
});
