/**
 * Cursor-style inline AI review inside CodeMirror 6, driven by Track 0 `InlineDiffHunk`s.
 *
 * The editor holds the AI ("after") text. Each pending hunk shows its added lines with the diff-add token,
 * the removed original lines as a struck-through block above, and Accept / Reject controls.
 *  - Reject = one undoable CM transaction restoring the hunk's original lines (same semantics as
 *    `applyHunkDecisions`), plus a decision effect that history inverts on undo.
 *  - Accept = decision only (the AI text stays).
 *  - Hunk ranges are mapped through every later edit, so typing above a hunk never mis-targets it.
 */
import { invertedEffects } from "@codemirror/commands";
import { Facet, StateEffect, StateField, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { InlineDiffHunk } from "@3pace/shared";

export type HunkDecision = "accepted" | "rejected";

interface TrackedHunk {
  id: string;
  /** start of the first added line, or the insertion point for pure deletions */
  from: number;
  before: string;
  newLines: number;
  /** pure deletion past the last line of the document */
  atEnd: boolean;
}

interface ReviewState {
  hunks: TrackedHunk[];
  decisions: Record<string, HunkDecision>;
}

export const setReviewHunks = StateEffect.define<InlineDiffHunk[] | null>();
const decide = StateEffect.define<{ id: string; decision: HunkDecision }>();
const undecide = StateEffect.define<{ id: string; decision: HunkDecision }>();

interface ReviewConfig {
  onDecision?: (hunkId: string, decision: HunkDecision) => void;
}
const reviewConfig = Facet.define<ReviewConfig, ReviewConfig>({ combine: (v) => v[0] ?? {} });

function track(doc: Text, h: InlineDiffHunk): TrackedHunk | null {
  if (h.anchor.kind !== "text") return null;
  if (h.newLines > 0) {
    if (h.newStart < 1 || h.newStart + h.newLines - 1 > doc.lines) return null;
    return {
      id: h.id,
      from: doc.line(h.newStart).from,
      before: h.before,
      newLines: h.newLines,
      atEnd: false,
    };
  }
  const atEnd = h.newStart > doc.lines;
  const pos = atEnd ? doc.length : doc.line(Math.max(1, h.newStart)).from;
  return { id: h.id, from: pos, before: h.before, newLines: 0, atEnd };
}

const reviewField = StateField.define<ReviewState>({
  create: () => ({ hunks: [], decisions: {} }),
  update(value, tr) {
    let next = value;
    if (tr.docChanged && next.hunks.length) {
      next = {
        ...next,
        // Anchor = start of the hunk's first line (assoc -1: a reject, or its undo, replaces exactly that range
        // and keeps the anchor in place); the end is always derived from the line count.
        hunks: next.hunks.map((h) => ({ ...h, from: tr.changes.mapPos(h.from, -1) })),
      };
    }
    for (const e of tr.effects) {
      if (e.is(setReviewHunks)) {
        const hunks = (e.value ?? []).map((h) => track(tr.state.doc, h)).filter((h): h is TrackedHunk => h !== null);
        next = { hunks, decisions: {} };
      } else if (e.is(decide)) {
        next = { ...next, decisions: { ...next.decisions, [e.value.id]: e.value.decision } };
      } else if (e.is(undecide)) {
        const decisions = { ...next.decisions };
        delete decisions[e.value.id];
        next = { ...next, decisions };
      }
    }
    return next;
  },
});

class HunkHeaderWidget extends WidgetType {
  constructor(readonly hunkId: string, readonly removed: string) {
    super();
  }
  eq(other: HunkHeaderWidget) {
    return other.hunkId === this.hunkId && other.removed === this.removed;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-tp-hunk";
    if (this.removed) {
      for (const line of this.removed.split("\n")) {
        const del = document.createElement("div");
        del.className = "cm-tp-hunk-del";
        del.textContent = line || " ";
        wrap.appendChild(del);
      }
    }
    const actions = document.createElement("div");
    actions.className = "cm-tp-hunk-actions";
    for (const [decision, label] of [
      ["accept", "接受"],
      ["reject", "驳回"],
    ] as const) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.decision = decision;
      btn.textContent = label;
      btn.setAttribute("aria-label", `${label} AI 改动`);
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        if (decision === "accept") acceptHunk(view, this.hunkId);
        else rejectHunk(view, this.hunkId);
      });
      actions.appendChild(btn);
    }
    wrap.appendChild(actions);
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

const addLine = Decoration.line({ class: "cm-tp-hunk-add" });

/** End offset of the hunk's last added line (== from for pure deletions). */
function hunkTo(doc: Text, h: TrackedHunk): number {
  if (h.newLines <= 0) return h.from;
  const first = doc.lineAt(Math.min(h.from, doc.length)).number;
  return doc.line(Math.min(doc.lines, first + h.newLines - 1)).to;
}

function buildDecorations(state: EditorState): DecorationSet {
  const s = state.field(reviewField);
  const doc = state.doc;
  const ranges = [];
  for (const h of s.hunks) {
    if (s.decisions[h.id]) continue;
    ranges.push(Decoration.widget({ widget: new HunkHeaderWidget(h.id, h.before), block: true, side: -1 }).range(h.from));
    if (h.newLines <= 0) continue;
    const first = doc.lineAt(Math.min(h.from, doc.length)).number;
    const last = Math.min(doc.lines, first + h.newLines - 1);
    for (let n = first; n <= last; n += 1) ranges.push(addLine.range(doc.line(n).from));
  }
  return Decoration.set(ranges, true);
}

const reviewDecorations = EditorView.decorations.compute([reviewField, "doc"], buildDecorations);

const historyInversion = invertedEffects.of((tr) => {
  const out: StateEffect<unknown>[] = [];
  for (const e of tr.effects) {
    if (e.is(decide)) out.push(undecide.of(e.value));
    else if (e.is(undecide)) out.push(decide.of(e.value));
  }
  return out;
});

export function inlineReview(config: ReviewConfig = {}): Extension {
  return [reviewConfig.of(config), reviewField, reviewDecorations, historyInversion];
}

export function pendingReviewHunks(state: EditorState): Array<{ id: string; from: number; to: number }> {
  const s = state.field(reviewField, false);
  if (!s) return [];
  return s.hunks.filter((h) => !s.decisions[h.id]).map((h) => ({ id: h.id, from: h.from, to: hunkTo(state.doc, h) }));
}

export function reviewDecisions(state: EditorState): Record<string, HunkDecision> {
  return { ...(state.field(reviewField, false)?.decisions ?? {}) };
}

function pendingHunk(state: EditorState, id: string): TrackedHunk | null {
  const s = state.field(reviewField, false);
  if (!s || s.decisions[id]) return null;
  return s.hunks.find((h) => h.id === id) ?? null;
}

export function acceptHunk(view: EditorView, id: string): boolean {
  if (!pendingHunk(view.state, id)) return false;
  view.dispatch({ effects: decide.of({ id, decision: "accepted" }), userEvent: "review.accept" });
  view.state.facet(reviewConfig).onDecision?.(id, "accepted");
  return true;
}

export function rejectHunk(view: EditorView, id: string): boolean {
  const h = pendingHunk(view.state, id);
  if (!h) return false;
  const doc = view.state.doc;
  const to = hunkTo(doc, h);
  let changes: { from: number; to?: number; insert?: string };
  if (h.newLines > 0) {
    if (h.before) changes = { from: h.from, to, insert: h.before };
    else if (to < doc.length) changes = { from: h.from, to: to + 1 };
    else changes = { from: Math.max(0, h.from - 1), to };
  } else if (h.atEnd) {
    changes = { from: doc.length, insert: `\n${h.before}` };
  } else {
    changes = { from: h.from, insert: `${h.before}\n` };
  }
  view.dispatch({ changes, effects: decide.of({ id, decision: "rejected" }), userEvent: "review.reject" });
  view.state.facet(reviewConfig).onDecision?.(id, "rejected");
  return true;
}
