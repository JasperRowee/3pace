/**
 * ProseMirror plugins of the doc editor:
 *  - key bridge: lets the React slash menu own ↑ ↓ Enter Esc while it is open;
 *  - inline diff: Track 0 InlineDiffHunk → in-place decorations (green insert / grey delete + per-block actions);
 *  - find: query highlights.
 */
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { splitLines, type InlineDiffHunk, type ReviewDiffItem } from "@3pace/shared";
import { serializeWithSpans, type BlockSpan, type MdFrame } from "@3pace/ui/doc";

/* ------------------------------------------------------------------ */
/* key bridge                                                          */
/* ------------------------------------------------------------------ */

export interface KeyBridge {
  current: ((event: KeyboardEvent) => boolean) | null;
}

export function createKeyBridgeExtension(bridge: KeyBridge) {
  return Extension.create({
    name: "tpKeyBridge",
    priority: 1000,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("tpKeyBridge"),
          props: { handleKeyDown: (_view, event) => bridge.current?.(event) ?? false },
        }),
      ];
    },
  });
}

/* ------------------------------------------------------------------ */
/* slash trigger                                                       */
/* ------------------------------------------------------------------ */

export interface SlashMatch {
  /** position of "/" */
  slashPos: number;
  /** start of the text to delete when a command runs (includes the space before "/") */
  deleteFrom: number;
  to: number;
  query: string;
}

/** "/" at a block start or after whitespace, followed by a short query, caret right after it. */
export function findSlashMatch(state: EditorState): SlashMatch | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  const parent = $from.parent;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  const textBefore = parent.textBetween(0, $from.parentOffset, undefined, "￼");
  const m = /(^|\s)\/([^\s/￼]{0,24})$/.exec(textBefore);
  if (!m) return null;
  const to = $from.pos;
  const slashPos = to - m[2]!.length - 1;
  return { slashPos, deleteFrom: slashPos - m[1]!.length, to, query: m[2]! };
}

/* ------------------------------------------------------------------ */
/* inline diff                                                         */
/* ------------------------------------------------------------------ */

export interface InlineDiffSource {
  reviews: ReviewDiffItem[];
  frame: MdFrame;
  onDecide: (reviewId: string, hunkId: string, decision: "accept" | "reject") => void;
  /** review id → bot name (for the widget label) */
}

export const inlineDiffKey = new PluginKey<DecorationSet>("tpInlineDiff");

export interface PlacedHunk {
  review: ReviewDiffItem;
  hunk: InlineDiffHunk;
  spans: BlockSpan[];
  /** where the deletion / action widget goes */
  widgetPos: number;
}

/** Pending hunk that cannot be located in the current text (content changed since the review was recorded). */
export interface UnplacedHunk {
  review: ReviewDiffItem;
  hunk: InlineDiffHunk;
}

/** 0-based line index where `after` (a run of lines) occurs, nearest to `hint`; -1 when absent. */
function relocate(lines: string[], after: string, count: number, hint: number): number {
  if (!after.trim()) return -1; // blank-only hunks carry no stable content to anchor on
  const firstLine = after.split("\n", 1)[0]!;
  let best = -1;
  for (let k = 0; k + count <= lines.length; k++) {
    if (lines[k] !== firstLine) continue;
    if (lines.slice(k, k + count).join("\n") !== after) continue;
    if (best < 0 || Math.abs(k - hint) < Math.abs(best - hint)) best = k;
  }
  return best;
}

/**
 * Places pending text hunks. A hunk is anchored on its own content: when its recorded line range no longer holds
 * its text (the user edited above it), the nearest occurrence of that text is used instead. Hunks whose text is
 * gone entirely are returned as `unplaced` so they keep a visible decision entry.
 */
export function placeHunks(
  doc: PMNode,
  src: Pick<InlineDiffSource, "reviews" | "frame">,
): { placed: PlacedHunk[]; unplaced: UnplacedHunk[] } {
  const pending = src.reviews.filter((r) => r.kind === "doc" && (r.status === "pending" || r.status === "partial"));
  if (pending.length === 0) return { placed: [], unplaced: [] };
  const { text, spans } = serializeWithSpans(doc, src.frame);
  const lines = splitLines(text);
  const placed: PlacedHunk[] = [];
  const unplaced: UnplacedHunk[] = [];
  for (const review of pending) {
    for (const hunk of review.hunks ?? []) {
      if (hunk.status !== "pending" || hunk.anchor.kind !== "text") continue;
      let start = hunk.newStart;
      if (hunk.newLines > 0) {
        if (lines.slice(start - 1, start - 1 + hunk.newLines).join("\n") !== hunk.after) {
          const k = relocate(lines, hunk.after, hunk.newLines, start - 1);
          if (k < 0) {
            unplaced.push({ review, hunk });
            continue;
          }
          start = k + 1;
        }
      } else if (start - 1 > lines.length) {
        unplaced.push({ review, hunk });
        continue;
      }
      const end = start + hunk.newLines - 1;
      const covered = hunk.newLines > 0 ? spans.filter((s) => s.startLine <= end && s.endLine >= start) : [];
      let widgetPos: number;
      if (covered.length > 0) widgetPos = covered[0]!.pos;
      else {
        const nextSpan = spans.find((s) => s.startLine >= start);
        widgetPos = nextSpan ? nextSpan.pos : doc.content.size;
        if (hunk.newLines > 0) continue; // inserted lines that are pure blank lines: nothing to highlight
      }
      placed.push({ review, hunk, spans: covered, widgetPos });
    }
  }
  return { placed, unplaced };
}

function decisionButtons(doc: Document, bar: HTMLElement, reviewId: string, hunkId: string, onDecide: InlineDiffSource["onDecide"]) {
  for (const [decision, text] of [
    ["accept", "接受"],
    ["reject", "拒绝"],
  ] as const) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = decision === "accept" ? "tp-diff-btn tp-diff-btn-primary" : "tp-diff-btn";
    b.textContent = text;
    b.setAttribute("aria-label", text);
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      e.preventDefault();
      onDecide(reviewId, hunkId, decision);
    });
    bar.appendChild(b);
  }
}

/** Visible entry for hunks that can no longer be located: before / after text plus accept / reject. */
function conflictsWidget(items: UnplacedHunk[], onDecide: InlineDiffSource["onDecide"]) {
  return (view: EditorView) => {
    const doc = view.dom.ownerDocument;
    const root = doc.createElement("div");
    root.className = "tp-diff-conflicts";
    root.contentEditable = "false";
    root.setAttribute("data-diff-conflicts", String(items.length));
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", "无法定位的 AI 修改");
    const head = doc.createElement("div");
    head.className = "tp-diff-conflicts-head";
    head.textContent = `${items.length} 处 AI 修改无法在当前正文中定位（正文已被改动），请逐项确认：`;
    root.appendChild(head);
    for (const { review, hunk } of items) {
      const item = doc.createElement("div");
      item.className = "tp-diff-conflict";
      item.setAttribute("data-diff-conflict", hunk.id);
      const bar = doc.createElement("div");
      bar.className = "tp-diff-actions";
      const label = doc.createElement("span");
      label.className = "tp-diff-label";
      label.textContent = `${review.botName || "AI"} 修改 · L${hunk.newStart}`;
      bar.appendChild(label);
      decisionButtons(doc, bar, review.id, hunk.id, onDecide);
      item.appendChild(bar);
      if (hunk.before) {
        const del = doc.createElement("div");
        del.className = "tp-diff-del";
        del.textContent = hunk.before;
        item.appendChild(del);
      }
      if (hunk.after) {
        const add = doc.createElement("div");
        add.className = "tp-diff-ins";
        add.textContent = hunk.after;
        item.appendChild(add);
      }
      root.appendChild(item);
    }
    return root;
  };
}

function hunkWidget(p: PlacedHunk, onDecide: InlineDiffSource["onDecide"]) {
  return (view: EditorView) => {
    const doc = view.dom.ownerDocument;
    const root = doc.createElement("div");
    root.className = "tp-diff-hunk";
    root.contentEditable = "false";
    const bar = doc.createElement("div");
    bar.className = "tp-diff-actions";
    bar.setAttribute("data-diff-actions", p.hunk.id);
    const label = doc.createElement("span");
    label.className = "tp-diff-label";
    label.textContent = `${p.review.botName || "AI"} 修改`;
    bar.appendChild(label);
    decisionButtons(doc, bar, p.review.id, p.hunk.id, onDecide);
    root.appendChild(bar);
    if (p.hunk.before) {
      const del = doc.createElement("div");
      del.className = "tp-diff-del";
      del.textContent = p.hunk.before;
      root.appendChild(del);
    }
    return root;
  };
}

function buildDiffDecorations(doc: PMNode, src: InlineDiffSource): DecorationSet {
  const { placed, unplaced } = placeHunks(doc, src);
  if (placed.length === 0 && unplaced.length === 0) return DecorationSet.empty;
  const decos: Decoration[] = [];
  if (unplaced.length > 0) {
    decos.push(
      Decoration.widget(0, conflictsWidget(unplaced, src.onDecide), {
        side: -1,
        key: `conflicts:${unplaced.map((u) => u.hunk.id).join(",")}`,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
  }
  for (const p of placed) {
    decos.push(
      Decoration.widget(p.widgetPos, hunkWidget(p, src.onDecide), {
        side: -1,
        key: `${p.hunk.id}:${p.hunk.before.length}`,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
    for (const s of p.spans) decos.push(Decoration.node(s.pos, s.pos + s.node.nodeSize, { class: "tp-diff-add" }));
  }
  return DecorationSet.create(doc, decos);
}

export function createInlineDiffExtension(source: { current: InlineDiffSource }) {
  return Extension.create({
    name: "tpInlineDiff",
    addProseMirrorPlugins() {
      return [
        new Plugin<DecorationSet>({
          key: inlineDiffKey,
          state: {
            // first build happens on the editor's ready refresh (after source adoption)
            init: () => DecorationSet.empty,
            apply: (tr, old, _o, state) =>
              tr.getMeta(inlineDiffKey) === "refresh" || (tr.docChanged && (old !== DecorationSet.empty || source.current.reviews.length > 0))
                ? buildDiffDecorations(state.doc, source.current)
                : old.map(tr.mapping, tr.doc),
          },
          props: { decorations: (state) => inlineDiffKey.getState(state) },
        }),
      ];
    },
  });
}

export function refreshInlineDiff(editor: Editor) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(inlineDiffKey, "refresh").setMeta("addToHistory", false).setMeta("tpExternal", true));
}

/* ------------------------------------------------------------------ */
/* find                                                                */
/* ------------------------------------------------------------------ */

export interface FindState {
  query: string;
  caseSensitive: boolean;
  active: number;
}
export const findKey = new PluginKey<{ find: FindState; matches: Array<{ from: number; to: number }>; decos: DecorationSet }>("tpFind");

export function findMatches(doc: PMNode, f: FindState): Array<{ from: number; to: number }> {
  if (!f.query) return [];
  const needle = f.caseSensitive ? f.query : f.query.toLowerCase();
  const out: Array<{ from: number; to: number }> = [];
  doc.descendants((node, pos) => {
    if (out.length >= 5000) return false;
    if (!node.isText) return true;
    const hay = f.caseSensitive ? node.text! : node.text!.toLowerCase();
    let i = hay.indexOf(needle);
    while (i !== -1 && out.length < 5000) {
      out.push({ from: pos + i, to: pos + i + needle.length });
      i = hay.indexOf(needle, i + Math.max(1, needle.length));
    }
    return false;
  });
  return out;
}

function findDecos(doc: PMNode, f: FindState) {
  const matches = findMatches(doc, f);
  const decos = matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === f.active ? "tp-find-hit tp-find-active" : "tp-find-hit" }));
  return { find: f, matches, decos: DecorationSet.create(doc, decos) };
}

export const FindExtension = Extension.create({
  name: "tpFind",
  addProseMirrorPlugins() {
    const empty: FindState = { query: "", caseSensitive: false, active: 0 };
    return [
      new Plugin({
        key: findKey,
        state: {
          init: (_c, state) => findDecos(state.doc, empty),
          apply: (tr, old) => {
            const next = tr.getMeta(findKey) as FindState | undefined;
            if (next) return findDecos(tr.doc, next);
            if (!old.find.query) return old;
            return tr.docChanged ? findDecos(tr.doc, old.find) : old;
          },
        },
        props: { decorations: (state) => findKey.getState(state)?.decos },
      }),
    ];
  },
});
