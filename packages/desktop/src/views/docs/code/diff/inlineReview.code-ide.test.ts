// @vitest-environment happy-dom
import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { diffLines } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptHunk, inlineReview, pendingReviewHunks, rejectHunk, reviewDecisions, setReviewHunks } from "./inlineReview.ts";

const BEFORE = "a\nb\nc\n";
const AFTER = "a\nB\nc\nd\n";

let parent: HTMLDivElement;
let view: EditorView;
const onDecision = vi.fn();

beforeEach(() => {
  parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({
    state: EditorState.create({ doc: AFTER, extensions: [history(), inlineReview({ onDecision })] }),
    parent,
  });
  view.dispatch({ effects: setReviewHunks.of(diffLines(BEFORE, AFTER, "r")) });
  onDecision.mockClear();
});
afterEach(() => {
  view.destroy();
  parent.remove();
});

describe("code-ide inline per-hunk AI review (CM6)", () => {
  it("renders one accept/reject control and one decoration per pending hunk", () => {
    expect(pendingReviewHunks(view.state).map((h) => h.id)).toEqual(["r:0", "r:1"]);
    expect(parent.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(2);
    expect(parent.querySelectorAll(".cm-tp-hunk-add").length).toBeGreaterThanOrEqual(2);
    // deleted original line shown as struck-through widget
    expect(parent.querySelector(".cm-tp-hunk-del")?.textContent).toContain("b");
  });

  it("reject restores the original lines as one undoable edit", () => {
    expect(rejectHunk(view, "r:0")).toBe(true);
    expect(view.state.doc.toString()).toBe("a\nb\nc\nd\n");
    expect(reviewDecisions(view.state)).toEqual({ "r:0": "rejected" });
    expect(onDecision).toHaveBeenCalledWith("r:0", "rejected");
    expect(pendingReviewHunks(view.state).map((h) => h.id)).toEqual(["r:1"]);
    undo(view);
    expect(view.state.doc.toString()).toBe(AFTER);
    expect(pendingReviewHunks(view.state).map((h) => h.id)).toEqual(["r:0", "r:1"]);
    expect(reviewDecisions(view.state)).toEqual({});
  });

  it("rejecting a pure insertion removes the added line entirely", () => {
    rejectHunk(view, "r:1");
    expect(view.state.doc.toString()).toBe("a\nB\nc\n");
  });

  it("accept keeps the AI text and only clears the hunk", () => {
    expect(acceptHunk(view, "r:1")).toBe(true);
    expect(view.state.doc.toString()).toBe(AFTER);
    expect(reviewDecisions(view.state)).toEqual({ "r:1": "accepted" });
    expect(parent.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(1);
  });

  it("hunk positions follow edits made above them", () => {
    view.dispatch({ changes: { from: 0, insert: "zz\nyy\n" } });
    rejectHunk(view, "r:0");
    expect(view.state.doc.toString()).toBe("zz\nyy\na\nb\nc\nd\n");
  });

  it("clicking the widget buttons decides the hunk", () => {
    const btn = parent.querySelector<HTMLButtonElement>('.cm-tp-hunk-actions [data-decision="reject"]');
    btn?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(view.state.doc.toString()).toBe("a\nb\nc\nd\n");
  });
});
