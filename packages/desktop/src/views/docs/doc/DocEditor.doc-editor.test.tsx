// @vitest-environment happy-dom
import type { FileContextCapsule } from "@3pace/shared";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { diffLines, type DocItem, type ReviewDiffItem } from "@3pace/shared";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

/**
 * Track 1 · rich doc editor (TipTap / ProseMirror) mounted the way DocsWorkspaceView mounts it.
 * Covers the kernel (no textarea, no per-keystroke print re-render, debounced markdown save that only touches
 * edited blocks, undo via the shell, external updates outside the undo stack), the UI (slash menu, bubble bar,
 * outline, reading width), AI (selection capsule, inline AI prompts) and the inline diff decorations.
 */
const state: Record<string, unknown> = {};
const fns = {
  updateDocOptimistic: vi.fn(async (_id: string, _patch: { content: string }) => undefined),
  setDocsSelectionLabel: vi.fn(),
  sendMessage: vi.fn(async () => undefined),
  setDocsAiPanelOpen: vi.fn(),
  setCapsuleDetached: vi.fn(),
};
vi.mock("../../../state/AppStateContext.tsx", () => {
  const proxy = new Proxy(state, {
    get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)),
  });
  return { useAppState: () => proxy };
});
const decideHunk = vi.fn(async (..._args: unknown[]) => ({ ok: true, review: {} }) as unknown);
vi.mock("../../../lib/docVaultApi", () => ({
  docVaultApi: {
    listVersions: vi.fn(async () => ({ ok: true, versions: [{ id: "ver_head" }] })),
    decideHunk: (...args: unknown[]) => decideHunk(...args),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { DocEditor } = await import("../DocEditor");
const { useEditorShellHistoryHost } = await import("../shell/editorShellBridge");
const md = await import("@3pace/ui/doc");
const { blockIdsForMarkdown } = await import("@3pace/ui/doc");

const CONTENT = "# 标题\n\n第一段  原文\n\n## 小节\n\n第二段\n\n- [ ] 任务\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n$$\nx^2\n$$\n\n```ts\nconst a = 1;\n```\n";

function makeDoc(over: Partial<DocItem> = {}): DocItem {
  return {
    id: "doc_1",
    title: "测试文档",
    kind: "doc",
    ownerId: "u_me",
    ownerName: "我",
    visibility: "private",
    grants: [],
    content: CONTENT,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  } as DocItem;
}

let host: HTMLDivElement;
let root: Root;
let history: ReturnType<typeof useEditorShellHistoryHost>["history"];

function Harness({ children }: { children: ReactNode }) {
  const h = useEditorShellHistoryHost();
  history = h.history;
  return <h.Provider>{children}</h.Provider>;
}

const tick = (ms = 0) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

async function mount(doc: DocItem = makeDoc(), readOnly = false) {
  act(() => root.render(<Harness><DocEditor doc={doc} readOnly={readOnly} /></Harness>));
  await tick(10);
  const pm = host.querySelector<HTMLElement & { editor?: Editor }>(".ProseMirror");
  expect(pm, "ProseMirror surface").toBeTruthy();
  return pm!.editor!;
}

async function rerender(doc: DocItem, readOnly = false) {
  act(() => root.render(<Harness><DocEditor doc={doc} readOnly={readOnly} /></Harness>));
  await tick(10);
}

beforeEach(() => {
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, { snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [] }, theme: "light", docsAiThreadId: "th_ai", ...fns });
  Object.values(fns).forEach((f) => f.mockClear());
  decideHunk.mockReset();
  decideHunk.mockResolvedValue({ ok: true, review: {} });
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function endOfBlock(editor: Editor, index: number): number {
  let pos = 0;
  for (let i = 0; i <= index; i++) pos += editor.state.doc.child(i).nodeSize;
  return pos - 1;
}

function selectBlockText(editor: Editor, index: number) {
  let start = 0;
  for (let i = 0; i < index; i++) start += editor.state.doc.child(i).nodeSize;
  const node = editor.state.doc.child(index);
  act(() => {
    editor.commands.setTextSelection({ from: start + 1, to: start + node.nodeSize - 1 });
  });
}

describe("kernel", () => {
  it("renders structured rich text — no textarea, no hidden print area", async () => {
    await mount();
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector(".tp-doc-print-area")).toBeNull();
    const pm = host.querySelector(".ProseMirror")!;
    expect(pm.getAttribute("contenteditable")).toBe("true");
    expect(pm.querySelector("h1")?.textContent).toBe("标题");
    expect(pm.querySelector("table")).toBeTruthy();
    expect(pm.querySelector('ul[data-type="taskList"]')).toBeTruthy();
    expect(pm.querySelector("[data-tp-math-block]")).toBeTruthy();
    expect(pm.querySelector("pre code")?.textContent).toContain("const a = 1;");
  });

  it("does not save on mount; an edit saves once after the debounce, touching only the edited block", async () => {
    const editor = await mount();
    await tick(320);
    expect(fns.updateDocOptimistic).not.toHaveBeenCalled();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent("追加").run();
    });
    expect(fns.updateDocOptimistic).not.toHaveBeenCalled();
    await tick(320);
    expect(fns.updateDocOptimistic).toHaveBeenCalledTimes(1);
    const saved = fns.updateDocOptimistic.mock.calls[0]![1].content;
    expect(saved).toBe(CONTENT.replace("第二段\n", "第二段追加\n"));
    expect(diffLines(CONTENT, saved, "r")).toHaveLength(1);
  });

  it("publishes undo / redo to the shell; undo restores the stored markdown", async () => {
    const editor = await mount();
    expect(history.canUndo).toBe(false);
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 1)).insertContent("X").run();
    });
    await tick(320);
    expect(history.canUndo).toBe(true);
    act(() => history.onUndo());
    await tick(320);
    expect(fns.updateDocOptimistic.mock.calls.at(-1)![1].content).toBe(CONTENT);
    expect(history.canRedo).toBe(true);
  });

  it("IME-style rapid insertions are one undo step", async () => {
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent("中").run();
      editor.commands.insertContent("文");
      editor.commands.insertContent("输入");
    });
    expect(editor.state.doc.child(3).textContent).toBe("第二段中文输入");
    act(() => {
      editor.commands.undo();
    });
    expect(editor.state.doc.child(3).textContent).toBe("第二段");
  });

  it("applies external (bot / remote) updates block-wise, outside the undo stack", async () => {
    const editor = await mount();
    const firstBlock = editor.state.doc.child(0);
    const next = CONTENT.replace("第二段", "机器人改写");
    await rerender(makeDoc({ content: next }));
    expect(editor.state.doc.child(3).textContent).toBe("机器人改写");
    // untouched block keeps its node identity (no full re-render / reflow)
    expect(editor.state.doc.child(0)).toBe(firstBlock);
    expect(history.canUndo).toBe(false);
    await tick(320);
    expect(fns.updateDocOptimistic).not.toHaveBeenCalled();
  });

  it("a bot update arriving while a local edit is still unsaved is merged (disjoint blocks), not dropped", async () => {
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 1)).insertContent("（我）").run();
    });
    await rerender(makeDoc({ content: CONTENT.replace("第二段", "机器人改写") }));
    expect(editor.state.doc.child(1).textContent).toBe("第一段  原文（我）");
    expect(editor.state.doc.child(3).textContent).toBe("机器人改写");
    await tick(320);
    const saved = fns.updateDocOptimistic.mock.calls.at(-1)![1].content;
    expect(saved).toBe(CONTENT.replace("第一段  原文", "第一段  原文（我）").replace("第二段", "机器人改写"));
  });

  it("an update arriving while a save is in flight is applied once the save settles", async () => {
    let release!: () => void;
    fns.updateDocOptimistic.mockImplementationOnce(() => new Promise<undefined>((r) => (release = () => r(undefined))));
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 1)).insertContent("（我）").run();
    });
    await tick(320);
    expect(fns.updateDocOptimistic).toHaveBeenCalledTimes(1);
    const mine = fns.updateDocOptimistic.mock.calls[0]![1].content;
    await rerender(makeDoc({ content: mine.replace("第二段", "机器人改写") }));
    expect(editor.state.doc.child(3).textContent).toBe("第二段");
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(editor.state.doc.child(3).textContent).toBe("机器人改写");
    expect(editor.state.doc.child(1).textContent).toBe("第一段  原文（我）");
    await tick(320);
    expect(fns.updateDocOptimistic).toHaveBeenCalledTimes(1);
  });

  it("interleaved edits merge: local edits blocks 1 + 3, remote edits block 2 in between — saved result keeps all three", async () => {
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 1)).insertContent("（我1）").run();
      editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent("（我3）").run();
    });
    const remote = CONTENT.replace("## 小节", "## 小节（远端）");
    await rerender(makeDoc({ content: remote }));
    expect(editor.state.doc.child(1).textContent).toBe("第一段  原文（我1）");
    expect(editor.state.doc.child(2).textContent).toBe("小节（远端）");
    expect(editor.state.doc.child(3).textContent).toBe("第二段（我3）");
    expect(host.querySelector("[data-doc-external-conflict]")).toBeNull();
    await tick(320);
    expect(fns.updateDocOptimistic.mock.calls.at(-1)![1].content).toBe(
      remote.replace("第一段  原文", "第一段  原文（我1）").replace("第二段", "第二段（我3）"),
    );
  });

  it("interleaved remote edit arriving during an in-flight save merges after it settles (nothing overwritten)", async () => {
    let release!: () => void;
    fns.updateDocOptimistic.mockImplementationOnce(() => new Promise<undefined>((r) => (release = () => r(undefined))));
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 1)).insertContent("（我1）").run();
    });
    await tick(320);
    const saved1 = fns.updateDocOptimistic.mock.calls[0]![1].content;
    // more local typing (block 3) while the save is in flight, remote edits block 2 based on the saved text
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent("（我3）").run();
    });
    await rerender(makeDoc({ content: saved1.replace("## 小节", "## 小节（远端）") }));
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 10));
    });
    await tick(320);
    const last = fns.updateDocOptimistic.mock.calls.at(-1)![1].content;
    expect(last).toContain("第一段  原文（我1）");
    expect(last).toContain("## 小节（远端）");
    expect(last).toContain("第二段（我3）");
  });

  it("a real conflict pauses autosave, keeps both versions and lets the user choose; non-conflicting remote hunks still apply", async () => {
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent("（我）").run();
    });
    const remote = CONTENT.replace("第二段", "机器人改写").replace("# 标题", "# 标题（远端）");
    await rerender(makeDoc({ content: remote }));
    expect(editor.state.doc.child(3).textContent).toBe("第二段（我）");
    expect(editor.state.doc.child(0).textContent).toBe("标题（远端）");
    const banner = host.querySelector<HTMLElement>("[data-doc-external-conflict]")!;
    expect(banner.textContent).toContain("1 处");
    expect(banner.textContent).toContain("已暂停自动保存");
    expect(banner.textContent).toContain("机器人改写");
    // paused: neither the debounce nor further typing overwrites the remote version
    await tick(320);
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 1)).insertContent("再改").run();
    });
    await tick(320);
    expect(fns.updateDocOptimistic).not.toHaveBeenCalled();
    act(() => banner.querySelector<HTMLButtonElement>('[data-conflict-choice="both"]')!.click());
    await tick(320);
    const saved = fns.updateDocOptimistic.mock.calls.at(-1)![1].content;
    expect(saved).toBe(
      remote.replace("第一段  原文", "第一段  原文再改").replace("机器人改写", "第二段（我）\n\n机器人改写"),
    );
    expect(host.querySelector("[data-doc-external-conflict]")).toBeNull();
  });

  it("conflict choices: 采用对方 takes the remote block, 保留我的 keeps the local block", async () => {
    for (const [choice, expected] of [
      ["theirs", "机器人改写"],
      ["mine", "第二段（我）"],
    ] as const) {
      fns.updateDocOptimistic.mockClear();
      const editor = await mount(makeDoc({ id: `doc_${choice}`, content: CONTENT }));
      act(() => {
        editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent("（我）").run();
      });
      await rerender(makeDoc({ id: `doc_${choice}`, content: CONTENT.replace("第二段", "机器人改写") }));
      act(() => host.querySelector<HTMLButtonElement>(`[data-conflict-choice="${choice}"]`)!.click());
      await tick(320);
      expect(editor.state.doc.child(3).textContent).toBe(expected);
      if (choice === "mine") expect(fns.updateDocOptimistic.mock.calls.at(-1)![1].content).toContain("第二段（我）");
      else expect(fns.updateDocOptimistic.mock.calls.every((c) => !String(c[1].content).includes("（我）"))).toBe(true);
      act(() => root.render(<div />));
    }
  });

  it("leaving the doc while a conflict is pending saves BOTH versions (nothing lost, nothing silently overwritten)", async () => {
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent("（我）").run();
    });
    await rerender(makeDoc({ content: CONTENT.replace("第二段", "机器人改写") }));
    act(() => root.render(<div />));
    await tick(10);
    const saved = fns.updateDocOptimistic.mock.calls.at(-1)![1].content;
    expect(saved).toContain("第二段（我）\n\n机器人改写");
  });

  it("read-only docs are not editable", async () => {
    await mount(makeDoc(), true);
    expect(host.querySelector(".ProseMirror")!.getAttribute("contenteditable")).toBe("false");
  });

  it("typing never re-parses the whole markdown document", async () => {
    const editor = await mount();
    const parse = vi.spyOn(md.docMarkdownIt(), "parse");
    act(() => {
      for (let i = 0; i < 20; i++) editor.chain().setTextSelection(endOfBlock(editor, 1)).insertContent("字").run();
    });
    await tick(320);
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });

  it("long document: keystrokes stay transactional (no re-parse) and save incrementally — functional only", async () => {
    // Timing is NOT asserted here: happy-dom under a loaded full-suite run is not a perf environment. The real
    // budget (keystroke p95 < 16 ms in Chrome) is enforced by viewport/doc-editor-viewport.mjs (see next test).
    const big = Array.from({ length: 3000 }, (_, i) => (i % 10 === 0 ? `## 第 ${i} 节` : `段落 ${i} ${"内容".repeat(20)}`)).join("\n\n");
    const editor = await mount(makeDoc({ content: big }));
    expect(editor.state.doc.childCount).toBe(3000);
    const parse = vi.spyOn(md.docMarkdownIt(), "parse");
    for (let i = 0; i < 30; i++) {
      act(() => {
        editor.chain().setTextSelection(endOfBlock(editor, 1500)).insertContent("x").run();
      });
    }
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
    await tick(320);
    expect(fns.updateDocOptimistic).toHaveBeenCalledTimes(1);
    const saved = fns.updateDocOptimistic.mock.calls.at(-1)![1].content;
    expect(saved.length).toBe(big.length + 30);
    expect(saved.split("\n\n")[1500]).toMatch(/x{30}$/);
  });

  it("the real-browser perf budget lives in the viewport runner (keystroke p95 < 16 ms)", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const runner = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "viewport/doc-editor-viewport.mjs"), "utf8");
    expect(runner).toMatch(/perf\.p95 < 16/);
  });
});

describe("UI", () => {
  it("/ opens the block menu; filtering + Enter inserts the block and removes the query", async () => {
    const editor = await mount(makeDoc({ content: "开头\n\n" }));
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 0)).splitBlock().insertContent("/").run();
    });
    await tick(10);
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="块命令"]');
    expect(menu).toBeTruthy();
    expect(menu!.textContent).toContain("表格");
    expect(menu!.textContent).toContain("AI 续写");
    act(() => {
      editor.commands.insertContent("表格");
    });
    await tick(10);
    const items = document.querySelectorAll('[role="listbox"][aria-label="块命令"] [role="option"]');
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.textContent).toContain("表格");
    act(() => {
      editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await tick(10);
    expect(document.querySelector('[role="listbox"][aria-label="块命令"]')).toBeNull();
    const types: string[] = [];
    editor.state.doc.forEach((n) => types.push(n.type.name));
    expect(types).toContain("table");
    expect(editor.state.doc.textContent).not.toContain("/表格");
  });

  it("Escape closes the slash menu without changing the text", async () => {
    const editor = await mount(makeDoc({ content: "a" }));
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 0)).insertContent(" /").run();
    });
    await tick(10);
    expect(document.querySelector('[aria-label="块命令"]')).toBeTruthy();
    act(() => {
      editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await tick(10);
    expect(document.querySelector('[aria-label="块命令"]')).toBeNull();
    expect(editor.state.doc.textContent).toBe("a /");
  });

  it("selecting text shows the monochrome bubble bar; B toggles bold", async () => {
    const editor = await mount();
    selectBlockText(editor, 3);
    await tick(10);
    const bar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="文字格式"]');
    expect(bar).toBeTruthy();
    act(() => bar!.querySelector<HTMLButtonElement>('[aria-label="加粗"]')!.click());
    expect(editor.state.doc.child(3).firstChild!.marks.map((m) => m.type.name)).toEqual(["bold"]);
    expect(bar!.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it("outline lists headings and jumps to them", async () => {
    const editor = await mount();
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="目录大纲"]')!.click());
    await tick(10);
    const outline = host.querySelector<HTMLElement>('nav[aria-label="文档大纲"]')!;
    expect([...outline.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["标题", "小节"]);
    act(() => outline.querySelectorAll("button")[1]!.click());
    expect(editor.state.selection.$from.parent.textContent).toBe("小节");
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="目录大纲"]')!.click());
    expect(host.querySelector('nav[aria-label="文档大纲"]')).toBeNull();
  });

  it("720px focus column ⇄ wide layout toggles and persists", async () => {
    await mount();
    const col = host.querySelector<HTMLElement>("[data-doc-column]")!;
    expect(col.dataset.docColumn).toBe("focus");
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="切换宽幅"]')!.click());
    expect(host.querySelector<HTMLElement>("[data-doc-column]")!.dataset.docColumn).toBe("wide");
    expect(localStorage.getItem("3pace-doc-width")).toBe("wide");
  });
});

describe("AI", () => {
  it("a selection publishes an EditorSelectionCapsule (line label; block ids structured)", async () => {
    const editor = await mount();
    selectBlockText(editor, 3);
    await tick(10);
    const label = fns.setDocsSelectionLabel.mock.calls.at(-1)![0] as string;
    const ids = blockIdsForMarkdown(CONTENT);
    expect(label).toBe("L7");
    // the same capsule (block ids + base version) is published for the docs AI side panel
    const { getDocSelection } = await import("./selectionStore");
    const published = getDocSelection("doc_1");
    expect(published).toMatchObject({ v: 1, editorKind: "doc", label: "L7", blockIds: [ids[3]] });
    expect(published).toHaveProperty("baseVersionId");
  });

  it("buildSelectionCapsule anchors to markdown offsets of the covered blocks", async () => {
    const { buildSelectionCapsule } = await import("./aiCapsule");
    const editor = await mount();
    selectBlockText(editor, 3);
    const cap = buildSelectionCapsule(editor, { doc: makeDoc(), baseVersionId: "ver_head", frame: { leading: "", trailing: "\n" } })!;
    expect(cap).toMatchObject({ v: 1, editorKind: "doc", targetId: "doc_1", source: "doc", baseVersionId: "ver_head", excerpt: "第二段" });
    expect(cap.anchor).toEqual({ kind: "text", from: CONTENT.indexOf("第二段"), to: CONTENT.indexOf("第二段") + 3, lineStart: 7, lineEnd: 7 });
    expect(cap.excerpt.length).toBeLessThanOrEqual(4000);
  });

  it("bubble bar AI 改写 sends a doc_apply_ops-oriented prompt with the capsule to the doc AI thread", async () => {
    const editor = await mount();
    selectBlockText(editor, 3);
    await tick(10);
    act(() => document.querySelector<HTMLButtonElement>('[role="toolbar"][aria-label="文字格式"] [aria-label="AI 改写"]')!.click());
    await tick(10);
    expect(fns.sendMessage).toHaveBeenCalledTimes(1);
    const [threadId, text, opts] = fns.sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: { targetId: string; selectionLabel: string } }];
    expect(threadId).toBe("th_ai");
    expect(text).toContain("改写");
    // block anchor + base version travel in the structured capsule, not in the prompt text
    expect(text).not.toContain(blockIdsForMarkdown(CONTENT)[3]!);
    expect(text).not.toContain("baseVersionId");
    // the selected text itself is NOT in the visible message: the server reads it only after authorising the readers
    expect(text).not.toContain("第二段");
    expect(text).not.toContain("```");
    const capsule = (opts as unknown as { contextCapsule: FileContextCapsule }).contextCapsule;
    expect(capsule).toMatchObject({ targetKind: "doc", targetId: "doc_1" });
    expect(capsule.editor).toMatchObject({ v: 1, editorKind: "doc", targetId: "doc_1", blockIds: [blockIdsForMarkdown(CONTENT)[3]!], excerpt: "第二段" });
    expect(capsule.editor).toHaveProperty("baseVersionId");
    expect(fns.setDocsAiPanelOpen).toHaveBeenCalledWith(true);
  });

  it("inline AI never picks a conversation on its own: without a chosen AI thread nothing is sent", async () => {
    Object.assign(state, {
      docsAiThreadId: "",
      snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [], groups: [{ id: "g1", threadId: "th_group", name: "群", memberBotIds: [] }], bots: [{ id: "b1", dmThreadId: "th_dm_b1" }] },
    });
    const editor = await mount();
    selectBlockText(editor, 3);
    await tick(10);
    act(() => document.querySelector<HTMLButtonElement>('[role="toolbar"][aria-label="文字格式"] [aria-label="AI 改写"]')!.click());
    await tick(10);
    expect(fns.sendMessage).not.toHaveBeenCalled();
    expect(fns.setDocsAiPanelOpen).toHaveBeenCalledWith(true);
    expect(document.body.textContent).toContain("请先在 AI 面板选择");
  });

  it("slash AI 转表格 sends the current block", async () => {
    const editor = await mount();
    act(() => {
      editor.chain().setTextSelection(endOfBlock(editor, 3)).insertContent(" /转表格").run();
    });
    await tick(10);
    act(() => {
      editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await tick(10);
    expect(fns.sendMessage).toHaveBeenCalledTimes(1);
    expect((fns.sendMessage.mock.calls[0] as unknown as [string, string])[1]).toContain("表格");
    expect(editor.state.doc.child(3).textContent).toBe("第二段");
  });

  it("pending review hunks render in place: green insertions, grey deletions, per-block accept / reject", async () => {
    const before = CONTENT;
    const after = CONTENT.replace("第二段", "第二段（AI 改写）");
    const hunks = diffLines(before, after, "rev_1");
    const review = {
      id: "rev_1",
      threadId: "t",
      docId: "doc_1",
      kind: "doc",
      botId: "b",
      botName: "Lumi",
      summary: "s",
      additions: 1,
      deletions: 1,
      beforeText: before,
      afterText: after,
      status: "pending",
      hunks,
      createdAt: 1,
    } as ReviewDiffItem;
    (state.snapshot as { reviewDiffs: ReviewDiffItem[] }).reviewDiffs = [review];
    await mount(makeDoc({ content: after }));
    const added = host.querySelectorAll(".ProseMirror .tp-diff-add");
    expect(added.length).toBe(1);
    expect(added[0]!.textContent).toBe("第二段（AI 改写）");
    const del = host.querySelector(".ProseMirror .tp-diff-del")!;
    expect(del.textContent).toContain("第二段");
    const actions = host.querySelector<HTMLElement>(".ProseMirror [data-diff-actions]")!;
    act(() => actions.querySelector<HTMLButtonElement>('[aria-label="接受"]')!.click());
    await tick(10);
    expect(decideHunk).toHaveBeenCalledWith("rev_1", hunks[0]!.id, "accept");

    decideHunk.mockResolvedValueOnce({ ok: false, code: "DIFF_STALE", error: "stale", status: 409 });
    act(() => actions.querySelector<HTMLButtonElement>('[aria-label="拒绝"]')!.click());
    await tick(10);
    expect(decideHunk).toHaveBeenLastCalledWith("rev_1", hunks[0]!.id, "reject");
    expect(host.textContent).toContain("无法逐段驳回");
  });

  it("hunks that no longer match the document are not decorated in place but stay reachable as conflicts", async () => {
    const after = CONTENT.replace("第二段", "第二段 AI");
    const hunks = diffLines(CONTENT, after, "rev_2");
    const review = {
      id: "rev_2",
      docId: "doc_1",
      kind: "doc",
      botName: "Lumi",
      status: "pending",
      hunks,
      beforeText: CONTENT,
      afterText: after,
    } as unknown as ReviewDiffItem;
    (state.snapshot as { reviewDiffs: ReviewDiffItem[] }).reviewDiffs = [review];
    await mount(makeDoc({ content: CONTENT.replace("第二段", "用户又改了") }));
    expect(host.querySelector(".ProseMirror .tp-diff-add")).toBeNull();
    // the unlocatable hunk keeps a visible entry with its before / after and both decisions
    const conflict = host.querySelector<HTMLElement>(`[data-diff-conflict="${hunks[0]!.id}"]`)!;
    expect(conflict, "conflict entry").toBeTruthy();
    expect(host.querySelector("[data-diff-conflicts]")!.textContent).toContain("1 处 AI 修改无法在当前正文中定位");
    expect(conflict.textContent).toContain("第二段 AI");
    act(() => conflict.querySelector<HTMLButtonElement>('[aria-label="拒绝"]')!.click());
    await tick(10);
    expect(decideHunk).toHaveBeenLastCalledWith("rev_2", hunks[0]!.id, "reject");
    act(() => conflict.querySelector<HTMLButtonElement>('[aria-label="接受"]')!.click());
    await tick(10);
    expect(decideHunk).toHaveBeenLastCalledWith("rev_2", hunks[0]!.id, "accept");
  });

  it("hunks shifted by later edits are re-located by their content (stable anchor) and stay in place", async () => {
    const after = CONTENT.replace("第二段", "第二段（AI 改写）");
    const hunks = diffLines(CONTENT, after, "rev_3");
    const review = {
      id: "rev_3", docId: "doc_1", kind: "doc", botName: "Lumi", status: "pending", hunks, beforeText: CONTENT, afterText: after,
    } as unknown as ReviewDiffItem;
    (state.snapshot as { reviewDiffs: ReviewDiffItem[] }).reviewDiffs = [review];
    // the user inserted two blocks above the AI change after the review was recorded → line numbers moved by 4
    await mount(makeDoc({ content: after.replace("## 小节", "新增一\n\n新增二\n\n## 小节") }));
    const added = host.querySelectorAll(".ProseMirror .tp-diff-add");
    expect(added.length).toBe(1);
    expect(added[0]!.textContent).toBe("第二段（AI 改写）");
    expect(host.querySelector(`[data-diff-conflict]`)).toBeNull();
  });

  it("no legacy whole-review banner remains", async () => {
    await mount();
    expect(host.textContent).not.toContain("接受改动");
  });
});
