// @vitest-environment happy-dom
import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeArchiveEntryFocus } from "../archiveFocus";
import { UnifiedBrowser, type BrowseLocation } from "../UnifiedBrowser";
import type { FileLocation } from "../unifiedNav";
import { click, flush, mount, type Mounted } from "./harness";

const mf: MountedFolder = { id: "mf1", name: "仓库", rootPath: "/r", addedAt: 1 };
const n = (relativePath: string, kind: "file" | "dir", children?: LocalFileNode[]): LocalFileNode => ({
  name: relativePath.split("/").pop()!, relativePath, absolutePath: `/r/${relativePath}`, kind, ...(children ? { children } : {}),
});
const tree = [n("src", "dir", [n("src/a.ts", "file")]), n("README.md", "file")];
/** Level loader over a fixture tree: direct children of `rel`, sub directories unexpanded (like the server). */
function levelOf(nodes: LocalFileNode[], rel: string): LocalFileNode[] {
  const find = (list: LocalFileNode[]): LocalFileNode[] | null => {
    for (const x of list) {
      if (x.relativePath === rel) return x.children ?? [];
      const hit = x.children ? find(x.children) : null;
      if (hit) return hit;
    }
    return null;
  };
  const level = rel ? (find(nodes) ?? []) : nodes;
  return level.map(({ children: _c, ...rest }) => rest);
}
const zipDoc = { id: "doc_zip", title: "素材.zip", kind: "file", fileName: "素材.zip", fileUrl: "/api/attachments/att_z/素材.zip" } as unknown as DocItem;

function loaders() {
  return {
    fetchLevel: vi.fn(async (_folderId: string, rel: string) => levelOf(tree, rel)),
    listArchive: vi.fn(async () => ({ ok: true as const, entries: [{ path: "img/a.png", isDir: false, size: 3 }, { path: "x.txt", isDir: false, size: 1 }] })),
  };
}

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
});

const names = () => Array.from(document.querySelectorAll("[data-file-row]")).map((e) => e.getAttribute("data-file-row"));
const dbl = (el: Element) => el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

function setup(loc: BrowseLocation, l = loaders()) {
  const nav: FileLocation[] = [];
  const opened: unknown[] = [];
  const props = {
    docs: [zipDoc],
    mountedFolders: [mf],
    loaders: l,
    onNavigate: (next: FileLocation) => nav.push(next),
    onOpenLocalFile: (folderId: string, node: LocalFileNode) => opened.push(["local", folderId, node.relativePath]),
    onOpenDoc: (docId: string) => opened.push(["doc", docId]),
    onOpenInIde: (folderId: string) => opened.push(["ide", folderId]),
  };
  m = mount(<UnifiedBrowser loc={loc} {...props} />);
  return { nav, opened, l, rerender: (next: BrowseLocation) => m!.render(<UnifiedBrowser loc={next} {...props} />) };
}

describe("UnifiedBrowser · mounted folders and archives inside the file list", () => {
  it("lists a mounted folder, enters sub folders and opens files in place", async () => {
    const { nav, opened, rerender } = setup({ kind: "mounted", folderId: "mf1", path: "" });
    await flush(4);
    expect(names()).toEqual(["local:mf1:src", "local:mf1:README.md"]);
    expect(Array.from(document.querySelectorAll("[data-crumb]")).map((e) => e.textContent)).toEqual(["全部文件", "仓库"]);
    act(() => dbl(document.querySelector('[data-file-row="local:mf1:src"]')!));
    expect(nav.at(-1)).toEqual({ kind: "mounted", folderId: "mf1", path: "src" });
    rerender({ kind: "mounted", folderId: "mf1", path: "src" });
    await flush(2);
    expect(names()).toEqual(["local:mf1:src/a.ts"]);
    act(() => dbl(document.querySelector('[data-file-row="local:mf1:src/a.ts"]')!));
    expect(opened.at(-1)).toEqual(["local", "mf1", "src/a.ts"]);
    click(document.querySelector("[data-action=open-in-ide]")!);
    expect(opened.at(-1)).toEqual(["ide", "mf1"]);
  });

  it("lists archive entries level by level; opening an entry focuses it in the archive viewer", async () => {
    const { nav, opened } = setup({ kind: "archive", docId: "doc_zip", archive: "zip", path: "" });
    await flush(4);
    expect(names()).toEqual(["archive:doc_zip:img", "archive:doc_zip:x.txt"]);
    act(() => dbl(document.querySelector('[data-file-row="archive:doc_zip:img"]')!));
    expect(nav.at(-1)).toEqual({ kind: "archive", docId: "doc_zip", archive: "zip", path: "img" });
    act(() => dbl(document.querySelector('[data-file-row="archive:doc_zip:x.txt"]')!));
    expect(opened.at(-1)).toEqual(["doc", "doc_zip"]);
    expect(consumeArchiveEntryFocus("doc_zip")).toBe("x.txt");
    expect(consumeArchiveEntryFocus("doc_zip")).toBeNull();
  });

  it("breadcrumbs navigate back (including to hosted folders) and load errors are shown", async () => {
    const l = loaders();
    l.listArchive.mockResolvedValue({ ok: false, error: "压缩包损坏" } as never);
    const { nav } = setup({ kind: "archive", docId: "doc_zip", archive: "zip", path: "img" }, l);
    await flush(4);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("压缩包损坏");
    click(Array.from(document.querySelectorAll("[data-crumb]"))[0]!);
    expect(nav.at(-1)).toEqual({ kind: "docs", folderId: null });
  });
});

import { act } from "react";

describe("UnifiedBrowser · mounted folders deeper than the old 4-level scan", () => {
  it("fetches the level of the current path on demand, down to depth 7", async () => {
    const segs = ["l1", "l2", "l3", "l4", "l5", "l6"];
    let deep: LocalFileNode[] = [n(`${segs.join("/")}/deep.txt`, "file")];
    for (let i = segs.length; i >= 1; i -= 1) deep = [n(segs.slice(0, i).join("/"), "dir", deep)];
    const l = loaders();
    l.fetchLevel.mockImplementation(async (_f: string, rel: string) => levelOf(deep, rel));
    const { rerender, opened } = setup({ kind: "mounted", folderId: "mf1", path: "" }, l);
    await flush(4);
    for (let i = 1; i <= segs.length; i += 1) {
      const p = segs.slice(0, i).join("/");
      rerender({ kind: "mounted", folderId: "mf1", path: p });
      await flush(4);
    }
    expect(l.fetchLevel.mock.calls.map((c) => c[1])).toEqual(["", ...segs.map((_, i) => segs.slice(0, i + 1).join("/"))]);
    expect(names()).toEqual([`local:mf1:${segs.join("/")}/deep.txt`]);
    act(() => dbl(document.querySelector("[data-file-row]")!));
    expect(opened.at(-1)).toEqual(["local", "mf1", `${segs.join("/")}/deep.txt`]);
    // going back up reuses the cached level (no refetch)
    rerender({ kind: "mounted", folderId: "mf1", path: "l1" });
    await flush(2);
    expect(l.fetchLevel).toHaveBeenCalledTimes(segs.length + 1);
    expect(names()).toEqual(["local:mf1:l1/l2"]);
  });

  it("shows the level error from the server", async () => {
    const l = loaders();
    l.fetchLevel.mockRejectedValue(new Error("该目录可能包含凭据"));
    setup({ kind: "mounted", folderId: "mf1", path: ".ssh" }, l);
    await flush(4);
    expect(document.body.textContent).toContain("该目录可能包含凭据");
  });
});
