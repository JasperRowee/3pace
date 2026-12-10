// @vitest-environment happy-dom
import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostedFolderTree, MountedFolderTree } from "../FolderTree";
import { buildFolderForest, summarizeGitStatus } from "../vfs";
import { click, flush, mount, type Mounted } from "./harness";

const folder = (id: string, title: string, parentId?: string): DocItem =>
  ({ id, title, kind: "folder", parentId, content: "", createdBy: "me", createdAt: 1, updatedAt: 1, visibility: "private", grants: [] }) as unknown as DocItem;

const docs = [folder("a", "项目10"), folder("b", "项目2"), folder("a1", "子目录", "a"), folder("x", "X", "y"), folder("y", "Y", "x"),
  { ...folder("notfolder", "文件", "a"), kind: "doc" } as DocItem];

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
});

describe("folder forest", () => {
  it("nests hosted folders by parentId, natural-sorted, cycle-safe, docs excluded", () => {
    const forest = buildFolderForest(docs);
    expect(forest.map((n) => n.title)).toEqual(["项目2", "项目10", "X", "Y"].filter((t) => forest.some((n) => n.title === t)));
    const a = forest.find((n) => n.id === "a")!;
    expect(a.children.map((c) => c.id)).toEqual(["a1"]);
    const flat = JSON.stringify(forest);
    expect(flat.match(/"id":"x"/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });

  it("summarizes git status across a local tree", () => {
    const nodes: LocalFileNode[] = [
      { name: "src", relativePath: "src", absolutePath: "/r/src", kind: "dir", children: [
        { name: "a.ts", relativePath: "src/a.ts", absolutePath: "/r/src/a.ts", kind: "file", gitStatus: "M" },
        { name: "b.ts", relativePath: "src/b.ts", absolutePath: "/r/src/b.ts", kind: "file", gitStatus: "U" },
      ] },
      { name: "c.ts", relativePath: "c.ts", absolutePath: "/r/c.ts", kind: "file", gitStatus: "M" },
    ];
    expect(summarizeGitStatus(nodes)).toEqual({ M: 2, A: 0, U: 1 });
  });
});

describe("HostedFolderTree", () => {
  it("renders an ARIA tree, expands lazily and opens folders", () => {
    const onOpen = vi.fn();
    m = mount(<HostedFolderTree docs={docs} activeFolderId="a1" onOpen={onOpen} />);
    const items = () => Array.from(document.querySelectorAll("[role=treeitem]")).map((e) => e.getAttribute("data-folder-id"));
    expect(document.querySelector("[role=tree]")).not.toBeNull();
    // the active folder's ancestors start expanded
    expect(items()).toContain("a1");
    click(document.querySelector('[data-folder-id="a"] [data-action=toggle]')!);
    expect(items()).not.toContain("a1");
    click(document.querySelector('[data-folder-id="b"] [data-action=open]')!);
    expect(onOpen).toHaveBeenCalledWith("b");
    expect(document.querySelector('[data-folder-id="a"]')!.getAttribute("aria-level")).toBe("1");
  });
});

describe("MountedFolderTree", () => {
  it("loads the local tree once on expand and shows git badges", async () => {
    const mf: MountedFolder = { id: "m1", name: "repo", rootPath: "/r", addedAt: 1 };
    const fetchTree = vi.fn(async () => [
      { name: "a.ts", relativePath: "a.ts", absolutePath: "/r/a.ts", kind: "file" as const, gitStatus: "M" as const },
      { name: "docs", relativePath: "docs", absolutePath: "/r/docs", kind: "dir" as const, children: [] },
    ]);
    const onOpenFile = vi.fn();
    m = mount(<MountedFolderTree folder={mf} fetchTree={fetchTree} onOpenFile={onOpenFile} />);
    expect(fetchTree).not.toHaveBeenCalled();
    click(document.querySelector("[data-action=toggle]")!);
    await flush();
    expect(fetchTree).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-local-path="a.ts"]')!.textContent).toContain("M");
    expect(document.querySelector("[data-git-summary]")!.textContent).toBe("M1");
    click(document.querySelector("[data-action=toggle]")!);
    click(document.querySelector("[data-action=toggle]")!);
    await flush();
    expect(fetchTree).toHaveBeenCalledTimes(1);
    click(document.querySelector('[data-local-path="a.ts"]')!);
    expect(onOpenFile).toHaveBeenCalledWith(mf, expect.objectContaining({ relativePath: "a.ts" }));
  });

  it("expands directories past the overview depth cap by fetching that level on demand", async () => {
    const mf: MountedFolder = { id: "m1", name: "repo", rootPath: "/r", addedAt: 1 };
    // the overview left "deep" unexpanded (children undefined = not loaded, not empty)
    const fetchTree = vi.fn(async () => [{ name: "deep", relativePath: "deep", absolutePath: "/r/deep", kind: "dir" as const }]);
    const fetchLevel = vi.fn(async (_id: string, rel: string) =>
      rel === "deep" ? [{ name: "l5.txt", relativePath: "deep/l5.txt", absolutePath: "/r/deep/l5.txt", kind: "file" as const }] : [],
    );
    m = mount(<MountedFolderTree folder={mf} fetchTree={fetchTree} fetchLevel={fetchLevel} onOpenFile={vi.fn()} />);
    click(document.querySelector("[data-action=toggle]")!);
    await flush();
    click(document.querySelector('[data-local-path="deep"]')!);
    await flush(4);
    expect(fetchLevel).toHaveBeenCalledWith("m1", "deep");
    expect(document.querySelector('[data-local-path="deep/l5.txt"]')).not.toBeNull();
    // collapsing and re-opening reuses the loaded level
    click(document.querySelector('[data-local-path="deep"]')!);
    click(document.querySelector('[data-local-path="deep"]')!);
    await flush();
    expect(fetchLevel).toHaveBeenCalledTimes(1);
  });
});
