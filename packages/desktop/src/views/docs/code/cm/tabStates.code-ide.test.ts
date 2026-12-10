import { history, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorState, type Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { TabStateStore } from "./tabStates.ts";

function edit(state: EditorState, insert: string): EditorState {
  return state.update({ changes: { from: state.doc.length, insert }, userEvent: "input.type" }).state;
}

function runUndo(state: EditorState): EditorState {
  let next = state;
  undo({ state, dispatch: (tr: Transaction) => (next = tr.state) });
  return next;
}

describe("code-ide per-tab editor states", () => {
  it("keeps an independent undo stack per tab", () => {
    const store = new TabStateStore();
    let a = EditorState.create({ doc: "A", extensions: [history()] });
    let b = EditorState.create({ doc: "B", extensions: [history()] });
    store.set("a", a, "A");
    store.set("b", b, "B");
    a = edit(a, "1");
    store.set("a", a);
    b = edit(b, "2");
    store.set("b", b);

    const undone = runUndo(store.get("a")!);
    store.set("a", undone);
    expect(store.get("a")!.doc.toString()).toBe("A");
    expect(redoDepth(store.get("a")!)).toBe(1);
    expect(store.get("b")!.doc.toString()).toBe("B2");
    expect(undoDepth(store.get("b")!)).toBe(1);
  });

  it("tracks dirty against the last saved text", () => {
    const store = new TabStateStore();
    let s = EditorState.create({ doc: "x", extensions: [history()] });
    store.set("t", s, "x");
    expect(store.isDirty("t")).toBe(false);
    s = edit(s, "y");
    store.set("t", s);
    expect(store.isDirty("t")).toBe(true);
    store.markSaved("t", "xy");
    expect(store.isDirty("t")).toBe(false);
  });

  it("evicts least-recently-used clean tabs only, never dirty ones", () => {
    const store = new TabStateStore({ max: 2 });
    const dirty = edit(EditorState.create({ doc: "d" }), "!");
    store.set("dirty", dirty, "d");
    store.set("c1", EditorState.create({ doc: "1" }), "1");
    store.set("c2", EditorState.create({ doc: "2" }), "2");
    store.set("c3", EditorState.create({ doc: "3" }), "3");
    expect(store.has("dirty")).toBe(true);
    expect(store.has("c1")).toBe(false);
    expect(store.has("c3")).toBe(true);
    store.delete("dirty");
    expect(store.has("dirty")).toBe(false);
  });
});
