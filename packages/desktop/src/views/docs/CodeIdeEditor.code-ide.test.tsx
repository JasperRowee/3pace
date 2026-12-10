// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EditorView } from "@codemirror/view";
import { applyHunkDecisions, diffLines } from "@3pace/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FILE_TEXT = "a\nb\nc\nd\ne\n";
const AI_TEXT = "a\nB\nc\nd\nE\n";

const api = vi.hoisted(() => ({
  fetchFolderTree: vi.fn(),
  fetchFolderFile: vi.fn(),
  saveFolderFile: vi.fn(),
  createIdeTerminalSession: vi.fn(),
  pollIdeTerminalOutput: vi.fn(),
  writeIdeTerminal: vi.fn(),
  signalIdeTerminal: vi.fn(),
  closeIdeTerminalSession: vi.fn(),
  listWorktrees: vi.fn(),
  getWorktreeDiff: vi.fn(),
}));
const appState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../lib/api.ts", () => ({ desktopApi: api }));
vi.mock("../../state/AppStateContext.tsx", () => ({ useAppState: () => appState.current }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    open() {}
    loadAddon() {}
    write() {}
    onData() {
      return { dispose() {} };
    }
    getSelection() {
      return "";
    }
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

const { CodeIdeEditor } = await import("./CodeIdeEditor.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NODE = { name: "x.ts", relativePath: "src/x.ts", absolutePath: "/repo/src/x.ts", kind: "file" as const, gitStatus: "M" as const };
const FOLDER = { id: "f1", name: "repo", rootPath: "/repo", addedAt: 0 };

let host: HTMLDivElement;
let root: Root;
let diskText = FILE_TEXT;

function baseState(over: Record<string, unknown> = {}) {
  return {
    snapshot: { mountedFolders: [FOLDER], reviewDiffs: [], groups: [], bots: [], threads: [] },
    theme: "light",
    setDocsSelectionLabel: vi.fn(),
    openLocalFileInWorkspace: vi.fn(),
    setDocsAiPanelOpen: vi.fn(),
    setCapsuleDetached: vi.fn(),
    docsAiThreadId: "th1",
    sendMessage: vi.fn(async () => {}),
    refreshSnapshot: vi.fn(async () => {}),
    resolveReview: vi.fn(async () => {}),
    resolveLocalReview: vi.fn(fakeResolveLocal),
    ...over,
  };
}

/** Fake of POST /api/reviews/:id/resolve-local: compare disk with afterText, merge, write — atomically. */
async function fakeResolveLocal(id: string, rejectIds: string[]) {
  if (rejectIds.length === 0) return { ok: true as const, decision: "accepted" as const, text: AI_TEXT };
  if (diskText !== AI_TEXT) return { ok: false as const, code: "DIFF_STALE" };
  const hunks = diffLines(FILE_TEXT, AI_TEXT, id); // same ids the editor derives for a review without stored hunks
  const all = hunks.every((h) => rejectIds.includes(h.id));
  const text = all ? FILE_TEXT : applyHunkDecisions(AI_TEXT, hunks, rejectIds);
  diskText = text;
  return { ok: true as const, decision: all ? ("reverted" as const) : ("accepted" as const), text };
}

beforeEach(() => {
  diskText = FILE_TEXT;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  appState.current = baseState();
  api.fetchFolderTree.mockResolvedValue([{ name: "src", relativePath: "src", absolutePath: "/repo/src", kind: "dir", children: [NODE] }]);
  api.fetchFolderFile.mockImplementation(async () => diskText);
  api.saveFolderFile.mockImplementation(async (_f: string, _p: string, content: string) => {
    diskText = content;
    return true;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ content: diskText, gitDiff: "" }), { status: 200 })),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function editorView(): EditorView {
  const dom = host.querySelector(".cm-editor") as HTMLElement | null;
  expect(dom).toBeTruthy();
  const view = EditorView.findFromDOM(dom!);
  if (view) return view;
  throw new Error("no view");
}

async function mountIde() {
  act(() => root.render(<CodeIdeEditor selected={{ folderId: "f1", folderName: "repo", node: NODE }} folder={FOLDER} />));
  await settle();
}

describe("code-ide CodeIdeEditor integration", () => {
  it("opens files in CodeMirror (no textarea editor) with the git badge in the tree", async () => {
    await mountIde();
    expect(host.querySelector(".cm-editor")).toBeTruthy();
    expect(host.querySelector(".cm-content")?.textContent).toContain("a");
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector('[data-git-status="M"]')).toBeTruthy();
  });

  it("⌘S saves the CodeMirror buffer through saveFolderFile", async () => {
    await mountIde();
    const view = editorView();
    act(() => view.dispatch({ changes: { from: 0, insert: "// hi\n" }, userEvent: "input.type" }));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(api.saveFolderFile).toHaveBeenCalledWith("f1", "src/x.ts", `// hi\n${FILE_TEXT}`);
  });

  it("source no longer contains the 350ms polling terminal, the O(m·n) LCS diff or the textarea overlay", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, "CodeIdeEditor.tsx"), "utf8");
    expect(src).not.toMatch(/setInterval\(/);
    expect(src).not.toMatch(/buildLocalLineDiff|dp\[i\]/);
    expect(src).not.toMatch(/<textarea/);
    expect(src).not.toMatch(/execCommand/);
  });

  it("a pending AI review on this file renders per-hunk controls; mixed decisions write the merged text and resolve", async () => {
    diskText = AI_TEXT;
    const review = {
      id: "rv1",
      threadId: "t",
      localFilePath: "/repo/src/x.ts",
      targetTitle: "x.ts",
      kind: "code",
      botId: "b",
      botName: "Bot",
      summary: "改两处",
      additions: 2,
      deletions: 2,
      beforeText: FILE_TEXT,
      afterText: AI_TEXT,
      status: "pending",
      createdAt: 1,
    };
    appState.current = baseState({ snapshot: { mountedFolders: [FOLDER], reviewDiffs: [review], groups: [], bots: [], threads: [] } });
    await mountIde();
    await settle();
    const actions = host.querySelectorAll(".cm-tp-hunk-actions");
    expect(actions).toHaveLength(2);
    const reject = actions[1]!.querySelector<HTMLElement>('[data-decision="reject"]')!;
    act(() => reject.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    const accept = host.querySelector<HTMLElement>('.cm-tp-hunk-actions [data-decision="accept"]')!;
    act(() => accept.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await settle(40);
    // one atomic server call; the client never writes the file itself
    expect(api.saveFolderFile).not.toHaveBeenCalled();
    const call = (appState.current.resolveLocalReview as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(call[0]).toBe("rv1");
    expect(call[1]).toHaveLength(1);
    expect(call[2]).toMatch(/^[a-f0-9]{64}$/); // hash of the disk text the tab opened
    expect(diskText).toBe("a\nB\nc\nd\ne\n");
  });

  it("binary files never reach saveFolderFile: save button disabled and ⌘S refused", async () => {
    diskText = "PNG\u0000\u0001\u0002raw";
    await mountIde();
    expect(host.querySelector(".cm-editor")).toBeNull();
    const btn = host.querySelector<HTMLButtonElement>('button[title^="保存"]')!;
    expect(btn.disabled).toBe(true);
    await act(async () => {
      btn.click();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(api.saveFolderFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain("二进制");
  });

  it("while a local AI review is open, ⌘S cannot bypass it (disk drifted → no write, no resolve)", async () => {
    diskText = AI_TEXT;
    const review = {
      id: "rv2", threadId: "t", localFilePath: "/repo/src/x.ts", targetTitle: "x.ts", kind: "code", botId: "b", botName: "Bot",
      summary: "", additions: 2, deletions: 2, beforeText: FILE_TEXT, afterText: AI_TEXT, status: "pending", createdAt: 1,
    };
    appState.current = baseState({ snapshot: { mountedFolders: [FOLDER], reviewDiffs: [review], groups: [], bots: [], threads: [] } });
    await mountIde();
    await settle();
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(2);
    diskText = "someone else wrote this\n";
    const view = editorView();
    act(() => view.dispatch({ changes: { from: 0, insert: "// mine\n" }, userEvent: "input.type" }));
    const btn = host.querySelector<HTMLButtonElement>('button[title^="保存"]')!;
    expect(btn.disabled).toBe(true);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
      btn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(api.saveFolderFile).not.toHaveBeenCalled();
    expect(appState.current.resolveReview as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(diskText).toBe("someone else wrote this\n");
    expect(host.textContent).toContain("AI 改动");
  });

  it("stale local review: 全部回滚 is disabled and a click never writes the file nor resolves the review", async () => {
    // disk already carries a later edit on top of the AI text → review is stale on open
    diskText = "a\nB\nc\nd\nE\n// later edit\n";
    const review = {
      id: "rv3", threadId: "t", localFilePath: "/repo/src/x.ts", targetTitle: "x.ts", kind: "code", botId: "b", botName: "Bot",
      summary: "", additions: 2, deletions: 2, beforeText: FILE_TEXT, afterText: AI_TEXT, status: "pending", createdAt: 1,
    };
    appState.current = baseState({ snapshot: { mountedFolders: [FOLDER], reviewDiffs: [review], groups: [], bots: [], threads: [] } });
    await mountIde();
    await settle();
    const revert = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "全部回滚")!;
    expect(revert).toBeTruthy();
    expect(revert.disabled).toBe(true);
    await act(async () => {
      revert.disabled = false; // even a forced click must be refused by the gate
      revert.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(api.saveFolderFile).not.toHaveBeenCalled();
    expect(appState.current.resolveReview as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(diskText).toBe("a\nB\nc\nd\nE\n// later edit\n");
  });

  it("全部接受 with unsaved manual edits only settles the review: the buffer keeps the edits, stays dirty and is written only on ⌘S", async () => {
    diskText = AI_TEXT;
    const review = {
      id: "rv5", threadId: "t", localFilePath: "/repo/src/x.ts", targetTitle: "x.ts", kind: "code", botId: "b", botName: "Bot",
      summary: "", additions: 2, deletions: 2, beforeText: FILE_TEXT, afterText: AI_TEXT, status: "pending", createdAt: 1,
    };
    appState.current = baseState({ snapshot: { mountedFolders: [FOLDER], reviewDiffs: [review], groups: [], bots: [], threads: [] } });
    await mountIde();
    await settle();
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(2);
    const view = editorView();
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: "// mine\n" }, userEvent: "input.type" }));
    const acceptAll = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "全部接受")!;
    await act(async () => {
      acceptAll.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(appState.current.resolveLocalReview as ReturnType<typeof vi.fn>).toHaveBeenCalledWith("rv5", [], expect.any(String));
    expect(api.saveFolderFile).not.toHaveBeenCalled();
    expect(diskText).toBe(AI_TEXT);
    expect(editorView().state.doc.toString()).toBe(`${AI_TEXT}// mine\n`);
    expect(host.querySelector('[title="有未保存修改"]')).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(api.saveFolderFile).toHaveBeenCalledWith("f1", "src/x.ts", `${AI_TEXT}// mine\n`);
  });

  it("inline review: if the disk drifts after opening, 全部回滚 re-checks the disk and refuses", async () => {
    diskText = AI_TEXT;
    const review = {
      id: "rv4", threadId: "t", localFilePath: "/repo/src/x.ts", targetTitle: "x.ts", kind: "code", botId: "b", botName: "Bot",
      summary: "", additions: 2, deletions: 2, beforeText: FILE_TEXT, afterText: AI_TEXT, status: "pending", createdAt: 1,
    };
    appState.current = baseState({ snapshot: { mountedFolders: [FOLDER], reviewDiffs: [review], groups: [], bots: [], threads: [] } });
    await mountIde();
    await settle();
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(2);
    diskText = "someone else wrote this\n";
    const revert = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "全部回滚")!;
    await act(async () => {
      revert.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(appState.current.resolveReview as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(api.saveFolderFile).not.toHaveBeenCalled();
    expect(diskText).toBe("someone else wrote this\n");
    expect(host.textContent).toContain("已过期");
  });

  it("inline review with a clean disk: 全部回滚 resolves as reverted", async () => {
    diskText = AI_TEXT;
    const review = {
      id: "rv5", threadId: "t", localFilePath: "/repo/src/x.ts", targetTitle: "x.ts", kind: "code", botId: "b", botName: "Bot",
      summary: "", additions: 2, deletions: 2, beforeText: FILE_TEXT, afterText: AI_TEXT, status: "pending", createdAt: 1,
    };
    appState.current = baseState({ snapshot: { mountedFolders: [FOLDER], reviewDiffs: [review], groups: [], bots: [], threads: [] } });
    await mountIde();
    await settle();
    const revert = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "全部回滚")!;
    expect(revert.disabled).toBe(false);
    await act(async () => {
      revert.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(appState.current.resolveLocalReview as ReturnType<typeof vi.fn>).toHaveBeenCalledWith("rv5", expect.any(Array), expect.any(String));
    expect(diskText).toBe(FILE_TEXT);
  });

  it("switching tabs while a review resolve is in flight: the result lands on the review's tab, never on the now-active one", async () => {
    diskText = AI_TEXT;
    const NODE_Y = { name: "y.ts", relativePath: "src/y.ts", absolutePath: "/repo/src/y.ts", kind: "file" as const, gitStatus: "M" as const };
    const Y_TEXT = "y1\ny2\n";
    api.fetchFolderTree.mockResolvedValue([{ name: "src", relativePath: "src", absolutePath: "/repo/src", kind: "dir", children: [NODE, NODE_Y] }]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => new Response(JSON.stringify({ content: String(url).includes("y.ts") ? Y_TEXT : diskText, gitDiff: "" }), { status: 200 })),
    );
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const review = {
      id: "rv9", threadId: "t", localFilePath: "/repo/src/x.ts", targetTitle: "x.ts", kind: "code", botId: "b", botName: "Bot",
      summary: "", additions: 2, deletions: 2, beforeText: FILE_TEXT, afterText: AI_TEXT, status: "pending", createdAt: 1,
    };
    appState.current = baseState({
      snapshot: { mountedFolders: [FOLDER], reviewDiffs: [review], groups: [], bots: [], threads: [] },
      resolveLocalReview: vi.fn(async (id: string, reject: string[]) => {
        await gate;
        return fakeResolveLocal(id, reject);
      }),
    });
    await mountIde();
    await settle();
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(2);
    const revert = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "全部回滚")!;
    act(() => revert.click());
    // user opens y.ts while the server call is pending
    act(() => root.render(<CodeIdeEditor selected={{ folderId: "f1", folderName: "repo", node: NODE_Y }} folder={FOLDER} />));
    await settle();
    expect(editorView().state.doc.toString()).toBe(Y_TEXT);
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 40));
    });
    // the active tab (y.ts) is untouched: same buffer, not dirty, no review decorations
    expect(editorView().state.doc.toString()).toBe(Y_TEXT);
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(0);
    expect(host.querySelector('[title="有未保存修改"]')).toBeNull();
    // x.ts got the reverted disk text
    expect(diskText).toBe(FILE_TEXT);
    act(() => root.render(<CodeIdeEditor selected={{ folderId: "f1", folderName: "repo", node: NODE }} folder={FOLDER} />));
    await settle();
    expect(editorView().state.doc.toString()).toBe(FILE_TEXT);
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(0);
  });

  describe("Tab ghost completion (real IDE entry)", () => {
    type Pending = { body: Record<string, unknown>; signal: AbortSignal | undefined; resolve: (text: string) => void };
    function routeFetch(pending: Pending[]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          if (String(url).includes("/api/code/inline-complete")) {
            return new Promise<Response>((resolve, reject) => {
              const signal = init?.signal ?? undefined;
              signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
              pending.push({
                body: JSON.parse(String(init?.body ?? "{}")),
                signal,
                resolve: (text) => resolve(new Response(JSON.stringify({ ok: true, text }), { status: 200 })),
              });
            });
          }
          return new Response(JSON.stringify({ content: diskText, gitDiff: "" }), { status: 200 });
        }),
      );
    }
    const typeAt = (view: EditorView, pos: number, text: string) =>
      act(() => view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent: "input.type" }));

    it("typing requests a completion with the file context, shows it as ghost text and Tab accepts it", async () => {
      const pending: Pending[] = [];
      routeFetch(pending);
      await mountIde();
      const view = editorView();
      typeAt(view, 1, "x");
      await settle(450);
      expect(pending).toHaveLength(1);
      expect(pending[0]!.body).toMatchObject({ prefix: "ax", path: "src/x.ts" });
      expect(String(pending[0]!.body.suffix)).toBe(FILE_TEXT.slice(1));
      await act(async () => {
        pending[0]!.resolve(" = 42;");
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(host.querySelector(".cm-tp-ghost")?.textContent).toBe(" = 42;");
      act(() => {
        view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
      });
      expect(view.state.doc.toString().startsWith("ax = 42;")).toBe(true);
      expect(host.querySelector(".cm-tp-ghost")).toBeNull();
    });

    it("a newer keystroke aborts the in-flight request and its late response is discarded", async () => {
      const pending: Pending[] = [];
      routeFetch(pending);
      await mountIde();
      const view = editorView();
      typeAt(view, 1, "x");
      await settle(450);
      expect(pending).toHaveLength(1);
      typeAt(view, 2, "y");
      expect(pending[0]!.signal?.aborted).toBe(true);
      await act(async () => {
        pending[0]!.resolve("STALE");
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(host.querySelector(".cm-tp-ghost")).toBeNull();
      await settle(450);
      expect(pending).toHaveLength(2);
      await act(async () => {
        pending[1]!.resolve("FRESH");
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(host.querySelector(".cm-tp-ghost")?.textContent).toBe("FRESH");
    });
  });

  it("⌘K sends the selection as a capsule-backed prompt", async () => {
    await mountIde();
    const view = editorView();
    act(() => view.dispatch({ selection: { anchor: 2, head: 5 } }));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    });
    const input = host.querySelector<HTMLInputElement>('[data-testid="ide-ai-input"]')!;
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "重构");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    const send = appState.current.sendMessage as ReturnType<typeof vi.fn>;
    expect(send).toHaveBeenCalledTimes(1);
    const [threadId, prompt, opts] = send.mock.calls[0]!;
    expect(threadId).toBe("th1");
    expect(prompt).toContain("重构");
    expect(prompt).toContain("```ts\nb\nc\n```");
    expect(opts.contextCapsule).toEqual({ targetKind: "local_file", targetId: "/repo/src/x.ts", title: "x.ts", selectionLabel: "L2-3", editor: expect.objectContaining({ targetId: "/repo/src/x.ts" }) });
  });
});
