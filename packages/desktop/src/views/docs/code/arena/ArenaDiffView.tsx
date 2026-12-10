/**
 * Read-only unified-diff viewer (CodeMirror 6) for the Worktree Arena: viewport rendering keeps huge
 * multi-file diffs smooth; added / removed lines use the Track 0 diff tokens, hunk headers the ink scale.
 */
import { EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, lineNumbers, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { swissCodeAppearance } from "../cm/theme.ts";

const add = Decoration.line({ class: "cm-tp-diff-add" });
const del = Decoration.line({ class: "cm-tp-diff-del" });
const hunk = Decoration.line({ class: "cm-tp-diff-hunk" });
const meta = Decoration.line({ class: "cm-tp-diff-meta" });

export function classifyDiffLine(text: string): "add" | "del" | "hunk" | "meta" | "ctx" {
  if (text.startsWith("@@")) return "hunk";
  if (text.startsWith("diff --git") || text.startsWith("index ") || text.startsWith("--- ") || text.startsWith("+++ ")) return "meta";
  if (text.startsWith("+")) return "add";
  if (text.startsWith("-")) return "del";
  return "ctx";
}

function decorate(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      const kind = classifyDiffLine(line.text);
      if (kind === "add") b.add(line.from, line.from, add);
      else if (kind === "del") b.add(line.from, line.from, del);
      else if (kind === "hunk") b.add(line.from, line.from, hunk);
      else if (kind === "meta") b.add(line.from, line.from, meta);
      pos = line.to + 1;
    }
  }
  return b.finish();
}

export const diffLineMarks: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorate(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = decorate(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  ),
  EditorView.theme({
    ".cm-tp-diff-hunk": { backgroundColor: "var(--bg-raised)", color: "var(--ink-primary)", fontWeight: "600" },
    ".cm-tp-diff-meta": { color: "var(--ink-muted)" },
  }),
];

export function ArenaDiffView({ diff, className }: { diff: string; className?: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: diff,
        extensions: [
          lineNumbers(),
          swissCodeAppearance(false),
          diffLineMarks,
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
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
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === diff) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: diff } });
  }, [diff]);

  return <div ref={hostRef} className={className ?? "min-h-0 flex-1 overflow-hidden"} data-testid="arena-diff-view" />;
}
