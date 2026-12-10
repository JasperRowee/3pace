// @vitest-environment happy-dom
import type { DocItem } from "@3pace/shared";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, mount, type Mounted } from "./harness";

const doc = (over: Partial<DocItem> & { id: string }): DocItem =>
  ({ title: over.id, kind: "doc", content: "", createdBy: "me", createdAt: 1, updatedAt: 1, visibility: "private", grants: [], ...over }) as DocItem;

const state = vi.hoisted(() => ({
  snapshot: {
    docs: [] as DocItem[],
    mountedFolders: [{ id: "m1", name: "repo", rootPath: "/Users/x/repo", addedAt: 1 }],
    projects: [],
    friends: [],
    me: { id: "me", name: "我", irohNodeId: "node_me" },
  },
  refreshSnapshot: vi.fn(async () => {}),
}));

vi.mock("../../../../state/AppStateContext.tsx", () => ({ useAppState: () => state }));
vi.mock("../../../messages/ForwardMessageModal.tsx", () => ({ ForwardMessageModal: () => null }));
vi.mock("../../../../lib/api.ts", () => ({
  desktopApi: new Proxy(
    {},
    {
      get: (_t, k) =>
        k === "fetchFolderLevel"
          ? vi.fn(async (_id: string, rel: string) =>
              rel === "src"
                ? [{ name: "a.ts", relativePath: "src/a.ts", absolutePath: "/Users/x/repo/src/a.ts", kind: "file" }]
                : [
                    { name: "src", relativePath: "src", absolutePath: "/Users/x/repo/src", kind: "dir" },
                    { name: "README.md", relativePath: "README.md", absolutePath: "/Users/x/repo/README.md", kind: "file" },
                  ],
            )
          : vi.fn(async () => true),
    },
  ),
  copyItemsToSystemClipboard: vi.fn(async () => ({ ok: true })),
  getDocExportUrl: () => "#",
  normalizeNodeId: (v?: string | null) => (v ?? "").trim().toLowerCase(),
}));

const { DocsCardWall } = await import("../../DocsCardWall");

let m: Mounted | null = null;
beforeEach(() => {
  localStorage.clear();
  state.snapshot.docs = [
    doc({ id: "folder1", kind: "folder" as DocItem["kind"], title: "合同归档", updatedAt: 5 }),
    doc({ id: "d1", title: "报价单", updatedAt: 3 }),
    doc({ id: "d2", title: "周报", updatedAt: 2 }),
    doc({ id: "d3", title: "会议纪要", updatedAt: 1, content: "无关" }),
  ];
});
afterEach(() => {
  m?.unmount();
  m = null;
  vi.unstubAllGlobals();
});

const rowIds = () => Array.from(document.querySelectorAll("[data-file-row]")).map((r) => r.getAttribute("data-file-row"));

describe("DocsCardWall → Track 9 file center", () => {
  it("defaults to the dense list view (folders first) and persists the grid toggle", () => {
    m = mount(<DocsCardWall onOpenDoc={() => {}} onOpenFolder={() => {}} />);
    expect(document.querySelector('[role=grid][aria-label="文件列表"]')).not.toBeNull();
    expect(rowIds()).toEqual(["doc:folder1", "mount:m1", "doc:d1", "doc:d2", "doc:d3"]);
    click(document.querySelector('[data-view-mode="grid"]')!);
    expect(document.querySelector('[role=grid][aria-label="文件列表"]')).toBeNull();
    expect(localStorage.getItem("3pace.files.viewMode")).toBe("grid");
    m.unmount();
    m = mount(<DocsCardWall onOpenDoc={() => {}} onOpenFolder={() => {}} />);
    expect(document.querySelector('[role=grid][aria-label="文件列表"]')).toBeNull();
  });

  it("opens docs on Enter/double-click and enters hosted folders", () => {
    const onOpenDoc = vi.fn();
    m = mount(<DocsCardWall onOpenDoc={onOpenDoc} onOpenFolder={() => {}} />);
    act(() => {
      document.querySelector('[data-file-row="doc:d2"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onOpenDoc).toHaveBeenCalledWith(expect.objectContaining({ id: "d2" }));
    act(() => {
      document.querySelector('[data-file-row="doc:folder1"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(rowIds()).toEqual([]);
  });

  it("browses a mounted folder and its sub folders inside the same list, and returns via the breadcrumb", async () => {
    const onOpenFolder = vi.fn();
    m = mount(<DocsCardWall onOpenDoc={() => {}} onOpenFolder={onOpenFolder} />);
    act(() => {
      document.querySelector('[data-file-row="mount:m1"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flush(4);
    expect(onOpenFolder).not.toHaveBeenCalled();
    expect(document.querySelector("[data-unified-browser=mounted]")).not.toBeNull();
    expect(rowIds()).toEqual(["local:m1:src", "local:m1:README.md"]);
    act(() => {
      document.querySelector('[data-file-row="local:m1:src"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flush(2);
    expect(rowIds()).toEqual(["local:m1:src/a.ts"]);
    click(document.querySelector("[data-crumb]")!);
    expect(document.querySelector("[data-unified-browser]")).toBeNull();
    expect(rowIds()).toContain("doc:d1");
  });

  it("the trash is a standalone page of the wall (no modal)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, items: [] }))));
    m = mount(<DocsCardWall navFilter={{ kind: "trash" }} onOpenDoc={() => {}} onOpenFolder={() => {}} />);
    await flush(3);
    expect(document.querySelector("[data-trash-page]")).not.toBeNull();
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(rowIds()).toEqual([]);
    expect(document.body.textContent).toContain("回收站");
  });

  it("merges live FTS5 hits (full-text matches the local title filter misses) with snippets", async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      new Response(JSON.stringify({ ok: true, engine: "fts5", hits: [{ docId: "d3", title: "会议纪要", kind: "doc", snippet: "…违约<mark>条款</mark>…", score: 1 }] })));
    vi.stubGlobal("fetch", fetchMock);
    m = mount(<DocsCardWall onOpenDoc={() => {}} onOpenFolder={() => {}} />);
    const input = document.querySelector<HTMLInputElement>('input[placeholder^="搜索"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "违约条款");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 220))));
    await flush();
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/api/docs/search?q=");
    expect(rowIds()).toEqual(["doc:d3"]);
    expect(document.querySelector('[data-file-row="doc:d3"] [data-search-snippet]')!.textContent).toBe("…违约条款…");
  });

  it("shows batch AI entries (context, cross audit, tidy rename, batch share) for a multi-selection", () => {
    m = mount(<DocsCardWall onOpenDoc={() => {}} onOpenFolder={() => {}} />);
    click(document.querySelector('[data-file-row="doc:d1"]')!);
    click(document.querySelector('[data-file-row="doc:d2"]')!, { metaKey: true });
    expect(document.body.textContent).toContain("已选 2 项");
    expect(document.querySelector("[data-ai-action=context]")).not.toBeNull();
    expect(document.querySelector("[data-ai-action=audit]")).not.toBeNull();
    click(document.querySelector("[data-action=open-rename]")!);
    expect(document.body.textContent).toContain("所选文件命名已经很整洁");
    expect(document.querySelector("[data-action=open-batch-share]")).not.toBeNull();
  });

  it("single-click selection does not pop the batch bar; ⌘⌫ on one row still asks for confirmation", () => {
    m = mount(<DocsCardWall onOpenDoc={() => {}} onOpenFolder={() => {}} />);
    click(document.querySelector('[data-file-row="doc:d1"]')!);
    expect(document.body.textContent).not.toContain("已选 1 项");
    const grid = document.querySelector<HTMLElement>("[role=grid]")!;
    act(() => {
      grid.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", metaKey: true, bubbles: true }));
    });
    expect(document.body.textContent).toContain("已选 1 项");
  });

  it("Escape inside a dialog closes the dialog but never navigates the wall up a folder", () => {
    const versionsFetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ ok: true, versions: [] })));
    vi.stubGlobal("fetch", versionsFetch);
    state.snapshot.docs = [...state.snapshot.docs, doc({ id: "in1", title: "子文件", parentId: "folder1" })];
    m = mount(<DocsCardWall initialFolderId="folder1" onOpenDoc={() => {}} onOpenFolder={() => {}} />);
    click(document.querySelector('[data-file-row="doc:in1"]')!);
    act(() => {
      document.querySelector<HTMLElement>('[data-file-row="doc:in1"] [aria-label$="的版本历史"]')!.click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(rowIds()).toEqual(["doc:in1"]);
    expect(String(versionsFetch.mock.calls[0]![0])).toContain("/api/docs/in1/versions");
  });
});
