// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listWorktrees: vi.fn(),
  getWorktreeDiff: vi.fn(),
  allocateWorktree: vi.fn(),
  mergeWorktree: vi.fn(),
  removeWorktree: vi.fn(),
}));
vi.mock("../../lib/api.ts", () => ({ desktopApi: api }));

const { WorktreeArenaPanel } = await import("./WorktreeArenaPanel.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WTS = [
  { id: "w1", repoPath: "/repo", worktreePath: "/wt/1", branchName: "arena/claude", taskId: "t1", label: "Claude" },
  { id: "w2", repoPath: "/repo", worktreePath: "/wt/2", branchName: "arena/codex", taskId: "t2", label: "Codex" },
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  api.listWorktrees.mockResolvedValue({ ok: true, worktrees: WTS });
  api.getWorktreeDiff.mockImplementation(async (id: string) => ({
    ok: true,
    status: "",
    diff: `diff --git a/x.ts b/x.ts\n@@ -1 +1 @@\n-old\n+new ${id}`,
  }));
  api.mergeWorktree.mockResolvedValue({ ok: true, merged: true });
  api.removeWorktree.mockResolvedValue({ ok: true });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe("code-ide WorktreeArenaPanel", () => {
  it("renders the selected branch diff in a read-only CodeMirror view with add/del line marks", async () => {
    act(() => root.render(<WorktreeArenaPanel repoPath="/repo" isDark={false} />));
    await settle();
    const cm = host.querySelector(".cm-editor");
    expect(cm).toBeTruthy();
    expect(host.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
    expect(host.querySelectorAll(".cm-tp-diff-add").length).toBeGreaterThan(0);
    expect(host.querySelectorAll(".cm-tp-diff-del").length).toBeGreaterThan(0);
  });

  it("side-by-side compare shows one diff column per bot branch", async () => {
    act(() => root.render(<WorktreeArenaPanel repoPath="/repo" isDark={false} />));
    await settle();
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="arena-compare-toggle"]')!;
    act(() => toggle.click());
    await settle();
    const cols = host.querySelectorAll('[data-testid="arena-compare-column"]');
    expect(cols).toHaveLength(2);
    expect(cols[0]!.textContent).toContain("arena/claude");
    expect(cols[1]!.textContent).toContain("new w2");
    expect(api.getWorktreeDiff).toHaveBeenCalledWith("w1");
    expect(api.getWorktreeDiff).toHaveBeenCalledWith("w2");
  });

  it("merge and remove still go through the original worktree endpoints", async () => {
    const onMerged = vi.fn();
    act(() => root.render(<WorktreeArenaPanel repoPath="/repo" isDark={false} onMerged={onMerged} />));
    await settle();
    const mergeBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("一键合并胜出分支"))!;
    act(() => mergeBtn.click());
    const confirm = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "确认合并")!;
    act(() => confirm.click());
    await settle();
    expect(api.mergeWorktree).toHaveBeenCalledWith("w1", expect.stringContaining("arena/claude"));
    expect(onMerged).toHaveBeenCalled();
    const removeBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("清理"))!;
    act(() => removeBtn.click());
    const confirmRm = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "确认清理")!;
    act(() => confirmRm.click());
    await settle();
    expect(api.removeWorktree).toHaveBeenCalledWith("w1");
  });
});
