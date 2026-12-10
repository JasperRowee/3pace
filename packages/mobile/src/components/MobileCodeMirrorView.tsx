/**
 * Mobile CodeMirror 6 viewer for reading and light edits on the phone.
 * Read-only by default (no accidental keyboard pop-up while scrolling); 「轻改」 switches to editing with a
 * 44pt toggle; soft wrapping instead of horizontal scroll; monochrome highlight from mobile tokens only.
 * No merge view / terminal here — those stay desktop-only.
 */
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { useEffect, useRef, useState } from "react";

export interface MobileCodeMirrorViewProps {
  value: string;
  /** File extension or language id: ts, tsx, js, jsx, py, json, md … */
  language: string;
  /** Force read-only (hides the 「轻改」 toggle) */
  readOnly?: boolean;
  onChange?: (value: string) => void;
  onSave?: (value: string) => void;
  maxHeight?: number | string;
}

const mobileHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword], color: "var(--m-ink)", fontWeight: "600" },
  { tag: [t.typeName, t.className], color: "var(--m-ink)", fontStyle: "italic" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--m-ink-2)" },
  { tag: [t.number, t.bool, t.null], color: "var(--m-ink-2)", fontWeight: "500" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--m-ink-muted)", fontStyle: "italic" },
  { tag: [t.propertyName, t.attributeName], color: "var(--m-ink-2)" },
  { tag: [t.punctuation, t.bracket, t.operator], color: "var(--m-ink-3)" },
  { tag: [t.heading], color: "var(--m-ink)", fontWeight: "600" },
]);

const mobileTheme = EditorView.theme({
  "&": { color: "var(--m-ink)", backgroundColor: "var(--m-surface)", fontSize: "13px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6", WebkitOverflowScrolling: "touch" },
  ".cm-content": { caretColor: "var(--m-ink)", padding: "10px 0" },
  ".cm-gutters": { backgroundColor: "var(--m-surface)", color: "var(--m-ink-muted)", borderRight: "0.5px solid var(--m-hairline)" },
  ".cm-lineNumbers .cm-gutterElement": { fontVariantNumeric: "tabular-nums", padding: "0 8px 0 10px" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--m-subtle)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "var(--m-subtle-hover)" },
});

async function loadLanguage(lang: string): Promise<Extension | null> {
  switch (lang.toLowerCase()) {
    case "ts":
    case "mts":
    case "typescript":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
    case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true });
    case "js":
    case "mjs":
    case "cjs":
    case "javascript":
      return (await import("@codemirror/lang-javascript")).javascript();
    case "jsx":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
    case "py":
    case "python":
      return (await import("@codemirror/lang-python")).python();
    case "json":
      return (await import("@codemirror/lang-json")).json();
    case "md":
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown();
    default:
      return null;
  }
}

const pill: React.CSSProperties = {
  minHeight: 44,
  minWidth: 44,
  padding: "0 14px",
  borderRadius: 999,
  border: "0.5px solid var(--m-border-strong)",
  background: "var(--m-surface)",
  color: "var(--m-ink)",
  fontSize: 13,
  fontWeight: 600,
};

export function MobileCodeMirrorView({ value, language, readOnly = false, onChange, onSave, maxHeight = "70vh" }: MobileCodeMirrorViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  const langSlot = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [editing, setEditing] = useState(false);
  const canEdit = !readOnly && Boolean(onChange || onSave);

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          history(),
          highlightActiveLine(),
          EditorView.lineWrapping,
          mobileTheme,
          syntaxHighlighting(mobileHighlight),
          langSlot.current.of([]),
          editable.current.of([EditorState.readOnly.of(true), EditorView.editable.of(false)]),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.contentAttributes.of({ autocapitalize: "off", autocorrect: "off", spellcheck: "false" }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current?.(u.state.doc.toString());
          }),
        ],
      }),
      parent: hostRef.current,
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadLanguage(language).then((ext) => {
      if (!cancelled && ext && viewRef.current) viewRef.current.dispatch({ effects: langSlot.current.reconfigure(ext) });
    });
    return () => {
      cancelled = true;
    };
  }, [language]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === value) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  }, [value]);

  useEffect(() => {
    const on = editing && canEdit;
    viewRef.current?.dispatch({
      effects: editable.current.reconfigure([EditorState.readOnly.of(!on), EditorView.editable.of(on)]),
    });
  }, [editing, canEdit]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {canEdit ? (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          {editing && onSave ? (
            <button
              type="button"
              data-testid="mobile-code-save"
              style={{ ...pill, background: "var(--m-capsule-bg)", color: "var(--m-capsule-ink)", border: "none" }}
              onClick={() => onSave(viewRef.current?.state.doc.toString() ?? value)}
            >
              保存
            </button>
          ) : null}
          <button
            type="button"
            data-testid="mobile-code-edit-toggle"
            aria-pressed={editing}
            style={pill}
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? "完成" : "轻改"}
          </button>
        </div>
      ) : null}
      <div
        ref={hostRef}
        style={{
          maxHeight,
          overflow: "auto",
          borderRadius: 12,
          border: "0.5px solid var(--m-hairline)",
          background: "var(--m-surface)",
          touchAction: "pan-y",
        }}
      />
    </div>
  );
}
