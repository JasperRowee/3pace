import { describe, expect, it } from "vitest";
import { TRASH_RETENTION_MS, cellRangeLabel, toLegacyCapsule, type EditorSelectionCapsule } from "./contracts.ts";

const base: Omit<EditorSelectionCapsule, "anchor" | "label"> = {
  v: 1,
  editorKind: "doc",
  targetId: "doc_1",
  source: "doc",
  title: "Spec",
  baseVersionId: null,
  excerpt: "hello",
};

describe("toLegacyCapsule", () => {
  it("maps text anchors to L{a}-{b}", () => {
    const legacy = toLegacyCapsule({ ...base, label: "", anchor: { kind: "text", from: 0, to: 5, lineStart: 3, lineEnd: 7 } });
    const { editor, ...rest } = legacy;
    expect(rest).toEqual({ targetKind: "doc", targetId: "doc_1", title: "Spec", selectionLabel: "L3-7" });
    // the structured capsule rides along (sanitised) so the server chain keeps baseVersionId / anchor
    expect(editor).toMatchObject({ v: 1, editorKind: "doc", targetId: "doc_1", baseVersionId: null, anchor: { kind: "text", lineStart: 3, lineEnd: 7 } });
  });

  it("maps single-line text anchors to L{a}", () => {
    const legacy = toLegacyCapsule({ ...base, label: "", anchor: { kind: "text", from: 0, to: 5, lineStart: 4, lineEnd: 4 } });
    expect(legacy.selectionLabel).toBe("L4");
  });

  it("maps cell anchors to the range and sheet kind", () => {
    const legacy = toLegacyCapsule({ ...base, editorKind: "sheet", label: "", anchor: { kind: "cells", sheetId: "s", range: "C2:G10" } });
    expect(legacy).toMatchObject({ targetKind: "sheet", selectionLabel: "C2:G10" });
  });

  it("maps local sources to local_file", () => {
    const legacy = toLegacyCapsule({
      ...base,
      editorKind: "code",
      source: "local",
      targetId: "/tmp/a.ts",
      label: "",
      anchor: { kind: "file", relativePath: "a.ts", lineStart: 340, lineEnd: 370 },
    });
    const { editor, ...rest } = legacy;
    expect(rest).toEqual({ targetKind: "local_file", targetId: "/tmp/a.ts", title: "Spec", selectionLabel: "L340-370" });
    expect(editor).toMatchObject({ source: "local", editorKind: "code", anchor: { kind: "file", relativePath: "a.ts" } });
  });

  it("prefers an explicit label", () => {
    const legacy = toLegacyCapsule({ ...base, label: "第 2 段", anchor: { kind: "nodes", nodeIds: ["n1"] } });
    expect(legacy.selectionLabel).toBe("第 2 段");
  });
});

describe("constants and helpers", () => {
  it("trash retention is 30 days", () => {
    expect(TRASH_RETENTION_MS).toBe(2592000000);
  });

  it("cellRangeLabel converts zero-based coordinates to A1 notation", () => {
    expect(cellRangeLabel(0, 0)).toBe("A1");
    expect(cellRangeLabel(2, 1)).toBe("B3");
    expect(cellRangeLabel(0, 26)).toBe("AA1");
  });
});
