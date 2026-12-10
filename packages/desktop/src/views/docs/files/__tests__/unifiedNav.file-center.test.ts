import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import {
  archiveChildRows,
  archiveKindOf,
  locationCrumbs,
  locationForRow,
  mountedChildRows,
  type FileLocation,
} from "../unifiedNav";
import { docToRow, mountedFolderToRow } from "../vfs";

const mf: MountedFolder = { id: "mf1", name: "仓库", rootPath: "/Users/me/repo", addedAt: 1 };
const node = (relativePath: string, kind: "file" | "dir", children?: LocalFileNode[]): LocalFileNode => ({
  name: relativePath.split("/").pop()!, relativePath, absolutePath: `/Users/me/repo/${relativePath}`, kind, ...(children ? { children } : {}),
});
const tree: LocalFileNode[] = [
  node("src", "dir", [node("src/a.ts", "file"), node("src/lib", "dir", [node("src/lib/b.ts", "file")])]),
  node("README.md", "file"),
];
const zipDoc = { id: "doc_zip", title: "素材.zip", kind: "file", fileName: "素材.zip", parentId: "fld_1" } as unknown as DocItem;
const tarDoc = { id: "doc_tar", title: "备份.tar.gz", kind: "file", fileName: "备份.tar.gz" } as unknown as DocItem;
const folderDoc = { id: "fld_1", title: "资料", kind: "folder" } as unknown as DocItem;

describe("unified navigation · mounted folders, sub folders and archive entries in one list", () => {
  it("lists the direct children of a mounted folder at any depth as file rows", () => {
    expect(mountedChildRows("mf1", tree, "").map((r) => [r.name, r.isFolder, r.source])).toEqual([
      ["src", true, "local"],
      ["README.md", false, "local"],
    ]);
    expect(mountedChildRows("mf1", tree, "src/lib").map((r) => [r.name, r.path])).toEqual([["b.ts", "/Users/me/repo/src/lib/b.ts"]]);
    expect(mountedChildRows("mf1", tree, "nope")).toEqual([]);
  });

  it("lists archive entries level by level, synthesizing directories and hiding __MACOSX", () => {
    const entries = [
      { path: "img/a.png", isDir: false, size: 10 },
      { path: "img/sub/b.png", isDir: false, size: 20 },
      { path: "readme.txt", isDir: false, size: 5 },
      { path: "__MACOSX/._x", isDir: false, size: 1 },
      { path: "empty/", isDir: true, size: 0 },
    ];
    const root = archiveChildRows("doc_zip", entries, "");
    expect(root.map((r) => [r.name, r.isFolder, r.sizeBytes])).toEqual([
      ["img", true, null],
      ["readme.txt", false, 5],
      ["empty", true, null],
    ]);
    expect(root[0]!.id).toBe("archive:doc_zip:img");
    expect(root.every((r) => r.source === "archive" && r.docId === "doc_zip")).toBe(true);
    expect(archiveChildRows("doc_zip", entries, "img").map((r) => r.name)).toEqual(["a.png", "sub"]);
    expect(archiveChildRows("doc_zip", entries, "img/sub").map((r) => r.path)).toEqual(["img/sub/b.png"]);
  });

  it("knows which docs are enterable archives", () => {
    expect(archiveKindOf(docToRow(zipDoc))).toBe("zip");
    expect(archiveKindOf(docToRow(tarDoc))).toBe("tar");
    expect(archiveKindOf(docToRow(folderDoc))).toBeNull();
  });

  it("maps a row to the location it opens (folders, mounted dirs, archives, archive dirs)", () => {
    expect(locationForRow(docToRow(folderDoc))).toEqual({ kind: "docs", folderId: "fld_1" });
    expect(locationForRow(mountedFolderToRow(mf))).toEqual({ kind: "mounted", folderId: "mf1", path: "" });
    expect(locationForRow(mountedChildRows("mf1", tree, "")[0]!)).toEqual({ kind: "mounted", folderId: "mf1", path: "src" });
    expect(locationForRow(mountedChildRows("mf1", tree, "")[1]!)).toBeNull();
    expect(locationForRow(docToRow(zipDoc))).toEqual({ kind: "archive", docId: "doc_zip", archive: "zip", path: "" });
    const dir = archiveChildRows("doc_zip", [{ path: "img/a.png", isDir: false, size: 1 }], "")[0]!;
    expect(locationForRow(dir, "zip")).toEqual({ kind: "archive", docId: "doc_zip", archive: "zip", path: "img" });
  });

  it("builds one breadcrumb trail across docs folders, mounted folders and archives", () => {
    const docs = [folderDoc, zipDoc];
    const crumbs = (loc: FileLocation) => locationCrumbs(loc, { docs, mountedFolders: [mf] }).map((c) => c.label);
    expect(crumbs({ kind: "docs", folderId: "fld_1" })).toEqual(["全部文件", "资料"]);
    expect(crumbs({ kind: "mounted", folderId: "mf1", path: "src/lib" })).toEqual(["全部文件", "仓库", "src", "lib"]);
    expect(crumbs({ kind: "archive", docId: "doc_zip", archive: "zip", path: "img/sub" })).toEqual(["全部文件", "资料", "素材.zip", "img", "sub"]);
    const last = locationCrumbs({ kind: "mounted", folderId: "mf1", path: "src/lib" }, { docs, mountedFolders: [mf] });
    expect(last[2]!.loc).toEqual({ kind: "mounted", folderId: "mf1", path: "src" });
    expect(last[0]!.loc).toEqual({ kind: "docs", folderId: null });
  });
});
