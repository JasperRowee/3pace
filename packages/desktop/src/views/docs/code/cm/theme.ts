/**
 * 3pace Swiss monochrome code theme: hierarchy comes from ink tokens, weight and style only — no hue.
 * Every color is a `packages/ui/src/tokens.css` variable so light/dark follow the app theme automatically.
 */
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t, type Tag } from "@lezer/highlight";

type InkToken = "var(--ink-primary)" | "var(--ink-secondary)" | "var(--ink-tertiary)" | "var(--ink-muted)";

export interface SwissHighlightSpec {
  role: string;
  tag: Tag | readonly Tag[];
  color?: InkToken;
  fontWeight?: "500" | "600";
  fontStyle?: "italic";
  textDecoration?: "underline";
}

export const SWISS_HIGHLIGHT_SPECS: readonly SwissHighlightSpec[] = [
  { role: "keyword", tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword], color: "var(--ink-primary)", fontWeight: "600" },
  { role: "definition", tag: [t.definition(t.variableName), t.function(t.definition(t.variableName)), t.definition(t.propertyName)], color: "var(--ink-primary)", fontWeight: "500" },
  { role: "type", tag: [t.typeName, t.className, t.namespace], color: "var(--ink-primary)", fontStyle: "italic" },
  { role: "string", tag: [t.string, t.special(t.string), t.regexp], color: "var(--ink-secondary)" },
  { role: "number", tag: [t.number, t.bool, t.null, t.atom], color: "var(--ink-secondary)", fontWeight: "500" },
  { role: "comment", tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--ink-muted)", fontStyle: "italic" },
  { role: "property", tag: [t.propertyName, t.attributeName], color: "var(--ink-secondary)" },
  { role: "punctuation", tag: [t.punctuation, t.bracket, t.operator, t.separator], color: "var(--ink-tertiary)" },
  { role: "meta", tag: [t.meta, t.processingInstruction, t.annotation], color: "var(--ink-tertiary)" },
  { role: "heading", tag: [t.heading], color: "var(--ink-primary)", fontWeight: "600" },
  { role: "link", tag: [t.link, t.url], color: "var(--ink-secondary)", textDecoration: "underline" },
  { role: "invalid", tag: [t.invalid], color: "var(--ink-primary)", textDecoration: "underline" },
];

export const swissHighlightStyle = HighlightStyle.define(
  SWISS_HIGHLIGHT_SPECS.map(({ role: _role, ...spec }) => ({ ...spec, tag: spec.tag as Tag | Tag[] })),
);

export const swissCodeTheme: Extension = EditorView.theme({
  "&": {
    color: "var(--ink-primary)",
    backgroundColor: "var(--bg-canvas)",
    fontSize: "12.5px",
    height: "100%",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "20px" },
  ".cm-content": { caretColor: "var(--ink-primary)", padding: "8px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ink-primary)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--selection-bg)" },
  ".cm-activeLine": { backgroundColor: "var(--bg-hover)" },
  ".cm-gutters": {
    backgroundColor: "var(--bg-panel)",
    color: "var(--ink-muted)",
    borderRight: "0.5px solid var(--edge-hairline)",
  },
  ".cm-lineNumbers .cm-gutterElement": { fontVariantNumeric: "tabular-nums", padding: "0 10px 0 12px" },
  ".cm-activeLineGutter": { backgroundColor: "var(--bg-hover)", color: "var(--ink-primary)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-tertiary)" },
  ".cm-matchingBracket, .cm-nonmatchingBracket": { backgroundColor: "var(--bg-raised)", outline: "0.5px solid var(--edge-strong)" },
  ".cm-searchMatch": { backgroundColor: "var(--bg-raised)", outline: "0.5px solid var(--edge-strong)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--selection-bg)" },
  ".cm-panels": { backgroundColor: "var(--bg-panel)", color: "var(--ink-primary)" },
  ".cm-panels.cm-panels-top": { borderBottom: "0.5px solid var(--edge-hairline)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "0.5px solid var(--edge-hairline)" },
  ".cm-textfield": {
    backgroundColor: "var(--bg-elevated)",
    border: "0.5px solid var(--edge-strong)",
    borderRadius: "7px",
    color: "var(--ink-primary)",
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--bg-subtle)",
    border: "0.5px solid var(--edge-hairline)",
    borderRadius: "7px",
    color: "var(--ink-secondary)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--bg-elevated)",
    border: "0.5px solid var(--edge-strong)",
    borderRadius: "9px",
    boxShadow: "var(--shadow-popover)",
    color: "var(--ink-primary)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--bg-raised)", color: "var(--ink-primary)" },
  ".cm-diagnostic-error": { borderLeft: "2px solid var(--status-danger)" },
  ".cm-diagnostic-warning": { borderLeft: "2px solid var(--status-warning)" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--status-danger)" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--status-warning)" },
  /* AI review / diff marks (Track 0 diff tokens) */
  ".cm-tp-hunk-add, .cm-tp-diff-add, .cm-changedLine": { backgroundColor: "var(--diff-add-bg)" },
  ".cm-tp-diff-del, .cm-deletedChunk": { backgroundColor: "var(--diff-del-bg)" },
  ".cm-tp-hunk-del": {
    backgroundColor: "var(--diff-del-bg)",
    color: "var(--ink-tertiary)",
    textDecoration: "line-through",
    whiteSpace: "pre",
    padding: "0 6px",
    fontFamily: "var(--font-mono)",
  },
  ".cm-tp-hunk-actions": {
    display: "flex",
    justifyContent: "flex-end",
    gap: "4px",
    padding: "2px 8px",
    fontFamily: "var(--font-sans)",
  },
  ".cm-tp-hunk-actions button": {
    height: "20px",
    padding: "0 8px",
    borderRadius: "999px",
    fontSize: "11px",
    cursor: "pointer",
    border: "0.5px solid var(--edge-strong)",
    backgroundColor: "var(--bg-elevated)",
    color: "var(--ink-secondary)",
  },
  ".cm-tp-hunk-actions button[data-decision='accept']": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-ink)",
    borderColor: "transparent",
  },
  ".cm-tp-ghost": { color: "var(--ink-muted)", fontStyle: "italic", pointerEvents: "none" },
});

export function swissCodeAppearance(highlight: boolean): Extension {
  return highlight ? [swissCodeTheme, syntaxHighlighting(swissHighlightStyle)] : [swissCodeTheme];
}
