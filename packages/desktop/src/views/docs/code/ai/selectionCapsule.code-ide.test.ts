import { EDITOR_CAPSULE_EXCERPT_MAX, toLegacyCapsule } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { buildCodeCapsule, capsulePrompt, stripAnsi } from "./selectionCapsule.ts";

const TEXT = "line1\nline2\nline3\nline4\n";

describe("code-ide EditorSelectionCapsule builder", () => {
  it("local file selection → file anchor with 1-based inclusive lines", () => {
    const from = TEXT.indexOf("line2");
    const to = TEXT.indexOf("line3") + 5;
    const c = buildCodeCapsule({
      source: "local_file",
      absolutePath: "/repo/src/a.ts",
      relativePath: "src/a.ts",
      title: "a.ts",
      text: TEXT,
      from,
      to,
    });
    expect(c).toMatchObject({
      v: 1,
      editorKind: "code",
      source: "local",
      targetId: "/repo/src/a.ts",
      baseVersionId: null,
      anchor: { kind: "file", relativePath: "src/a.ts", lineStart: 2, lineEnd: 3 },
      excerpt: "line2\nline3",
      label: "L2-3",
    });
    expect(toLegacyCapsule(c)).toEqual({ targetKind: "local_file", targetId: "/repo/src/a.ts", title: "a.ts", selectionLabel: "L2-3", editor: expect.objectContaining({ targetId: "/repo/src/a.ts" }) });
  });

  it("code doc selection → text anchor bound to the head version", () => {
    const c = buildCodeCapsule({ source: "code_doc", docId: "doc_1", title: "Demo", text: TEXT, from: 0, to: 5, baseVersionId: "v9" });
    expect(c).toMatchObject({
      source: "doc",
      targetId: "doc_1",
      baseVersionId: "v9",
      anchor: { kind: "text", from: 0, to: 5, lineStart: 1, lineEnd: 1 },
      label: "L1",
    });
  });

  it("an empty selection captures the cursor line", () => {
    const c = buildCodeCapsule({ source: "code_doc", docId: "d", title: "t", text: TEXT, from: 7, to: 7, baseVersionId: null });
    expect(c.excerpt).toBe("line2");
    expect(c.anchor).toMatchObject({ lineStart: 2, lineEnd: 2 });
  });

  it("symbol selection carries the symbol name in the label", () => {
    const text = "export function hello() {}\n";
    const c = buildCodeCapsule({
      source: "symbol",
      absolutePath: "/r/x.ts",
      relativePath: "x.ts",
      title: "x.ts",
      text,
      from: 16,
      to: 21,
      symbol: "hello",
    });
    expect(c.label).toBe("hello · L1");
    expect(c.excerpt).toBe("export function hello() {}");
  });

  it("terminal error strips ANSI and anchors to the cwd", () => {
    const raw = "\u001b[31mError: boom\u001b[0m\n  at main (\u001b]8;;file:///x\u0007x.ts\u001b]8;;\u0007:3)";
    const c = buildCodeCapsule({ source: "terminal", cwd: "/repo/app", text: raw });
    expect(c.source).toBe("local");
    expect(c.targetId).toBe("/repo/app");
    expect(c.title).toBe("终端 · app");
    expect(c.excerpt).toBe("Error: boom\n  at main (x.ts:3)");
    expect(c.anchor).toEqual({ kind: "text", from: 0, to: c.excerpt.length, lineStart: 1, lineEnd: 2 });
    expect(stripAnsi("\u001b[1;32mok\u001b[0m")).toBe("ok");
  });

  it("caps the excerpt at EDITOR_CAPSULE_EXCERPT_MAX", () => {
    const big = "x".repeat(EDITOR_CAPSULE_EXCERPT_MAX + 500);
    const c = buildCodeCapsule({ source: "code_doc", docId: "d", title: "t", text: big, from: 0, to: big.length, baseVersionId: null });
    expect(c.excerpt.length).toBe(EDITOR_CAPSULE_EXCERPT_MAX);
  });

  it("formats an AI prompt with a fenced excerpt", () => {
    const c = buildCodeCapsule({ source: "local_file", absolutePath: "/r/a.py", relativePath: "a.py", title: "a.py", text: "print(1)", from: 0, to: 8 });
    expect(capsulePrompt(c, "解释", "py")).toBe("解释\n\n目标：`a.py` (L1)\n```py\nprint(1)\n```");
  });
});
