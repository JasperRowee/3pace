import { describe, expect, it } from "vitest";
import { CommandStack } from "./command-stack.ts";

const entry = (label: string, mergeKey?: string) => ({ ops: [{ op: "delete_node" as const, id: `nd_${label}` }], inverse: [{ op: "delete_node" as const, id: `nd_inv_${label}` }], label, mergeKey });

describe("CommandStack", () => {
  it("undo / redo in order; a new push clears redo", () => {
    const st = new CommandStack();
    st.push(entry("a"));
    st.push(entry("b"));
    expect(st.canUndo).toBe(true);
    expect(st.undo()!.label).toBe("b");
    expect(st.canRedo).toBe(true);
    expect(st.redo()!.label).toBe("b");
    st.undo();
    st.push(entry("c"));
    expect(st.canRedo).toBe(false);
    expect(st.undo()!.label).toBe("c");
    expect(st.undo()!.label).toBe("a");
    expect(st.undo()).toBeNull();
  });

  it("one gesture (same mergeKey) is ONE undo step: ops append, inverse prepends", () => {
    const st = new CommandStack();
    st.push(entry("drag1", "drag:nd_x"));
    st.push(entry("drag2", "drag:nd_x"));
    st.push(entry("drag3", "drag:nd_x"));
    expect(st.size).toBe(1);
    const e = st.undo()!;
    expect(e.ops.map((o) => (o as { id: string }).id)).toEqual(["nd_drag1", "nd_drag2", "nd_drag3"]);
    expect(e.inverse.map((o) => (o as { id: string }).id)).toEqual(["nd_inv_drag3", "nd_inv_drag2", "nd_inv_drag1"]);
    st.redo();
    st.push(entry("other"));
    st.push(entry("drag4", "drag:nd_x"));
    expect(st.size).toBe(3);
    st.sealGesture();
    st.push(entry("drag5", "drag:nd_x"));
    expect(st.size).toBe(4);
  });

  it("is bounded", () => {
    const st = new CommandStack(200);
    for (let i = 0; i < 250; i++) st.push(entry(String(i)));
    expect(st.size).toBe(200);
    expect(st.undo()!.label).toBe("249");
  });

  it("clear empties both stacks", () => {
    const st = new CommandStack();
    st.push(entry("a"));
    st.undo();
    st.clear();
    expect(st.canUndo || st.canRedo).toBe(false);
  });
});
