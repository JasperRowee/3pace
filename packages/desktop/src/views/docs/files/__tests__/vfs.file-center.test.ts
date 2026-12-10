import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import {
  buildBreadcrumbs,
  docToRow,
  formatBytes,
  listFolderRows,
  localNodeToRow,
  mountedFolderToRow,
  readViewMode,
  sortRows,
  utf8ByteLength,
  writeViewMode,
  type FileRow,
} from "../vfs";

function doc(over: Partial<DocItem> & { id: string }): DocItem {
  return {
    title: over.id,
    kind: "doc",
    content: "",
    createdBy: "me",
    createdAt: 1,
    updatedAt: 1,
    visibility: "private",
    grants: [],
    ...over,
  } as DocItem;
}

describe("vfs rows", () => {
  it("maps docs to rows with size, extension and folder flags", () => {
    const pdf = docToRow(doc({ id: "p", kind: "pdf", title: "合同", pdfFileName: "合同.pdf", pdfSizeBytes: 2048 }));
    expect(pdf).toMatchObject({ id: "doc:p", source: "doc", isFolder: false, sizeBytes: 2048, previewKind: "pdf", ext: "pdf" });
    const f = docToRow(doc({ id: "f", kind: "file", fileName: "src.tar.gz", fileSizeBytes: 10 }));
    expect(f.previewKind).toBe("tar");
    const folder = docToRow(doc({ id: "d", kind: "folder", title: "资料" }));
    expect(folder.isFolder).toBe(true);
    expect(folder.previewKind).toBe("folder");
  });

  it("lists children of a folder; orphans whose parent is missing or not a folder fall back to root", () => {
    const docs = [
      doc({ id: "folder", kind: "folder" }),
      doc({ id: "inside", parentId: "folder" }),
      doc({ id: "orphan", parentId: "ghost" }),
      doc({ id: "notfolder-child", parentId: "inside" }),
      doc({ id: "self", parentId: "self" }),
    ];
    expect(listFolderRows(docs, null).map((r) => r.docId).sort()).toEqual(["folder", "notfolder-child", "orphan", "self"]);
    expect(listFolderRows(docs, "folder").map((r) => r.docId)).toEqual(["inside"]);
  });

  it("breadcrumbs follow parents and stop on cycles", () => {
    const docs = [
      doc({ id: "a", kind: "folder", title: "A" }),
      doc({ id: "b", kind: "folder", title: "B", parentId: "a" }),
      doc({ id: "c", kind: "folder", title: "C", parentId: "b" }),
      doc({ id: "x", kind: "folder", title: "X", parentId: "y" }),
      doc({ id: "y", kind: "folder", title: "Y", parentId: "x" }),
    ];
    expect(buildBreadcrumbs(docs, "c").map((c) => c.title)).toEqual(["A", "B", "C"]);
    const cyc = buildBreadcrumbs(docs, "x");
    expect(cyc.length).toBeLessThanOrEqual(2);
    expect(buildBreadcrumbs(docs, null)).toEqual([]);
  });

  it("maps mounted folders and local nodes including git status", () => {
    const m: MountedFolder = { id: "m1", name: "repo", rootPath: "/Users/x/repo", addedAt: 5 };
    expect(mountedFolderToRow(m)).toMatchObject({ id: "mount:m1", source: "mounted", isFolder: true, path: "/Users/x/repo" });
    const node: LocalFileNode = { name: "a.ts", relativePath: "src/a.ts", absolutePath: "/Users/x/repo/src/a.ts", kind: "file", gitStatus: "M" };
    expect(localNodeToRow("m1", node)).toMatchObject({ id: "local:m1:src/a.ts", source: "local", gitStatus: "M", previewKind: "text" });
  });
});

describe("sortRows", () => {
  const rows: FileRow[] = [
    { id: "1", name: "文件10", isFolder: false, updatedAt: 3, sizeBytes: 5 },
    { id: "2", name: "文件2", isFolder: false, updatedAt: 1, sizeBytes: 50 },
    { id: "3", name: "目录", isFolder: true, updatedAt: 0, sizeBytes: null },
    { id: "4", name: "文件1", isFolder: false, updatedAt: 3, sizeBytes: null },
  ].map((r) => ({ source: "doc", previewKind: "text", ext: "", ...r }) as FileRow);

  it("keeps folders first and sorts names naturally", () => {
    expect(sortRows(rows, { key: "name", dir: "asc" }).map((r) => r.name)).toEqual(["目录", "文件1", "文件2", "文件10"]);
  });
  it("sorts by updatedAt desc with stable name tie-break", () => {
    expect(sortRows(rows, { key: "updatedAt", dir: "desc" }).map((r) => r.id)).toEqual(["3", "4", "1", "2"]);
  });
  it("sorts by size with unknown sizes last", () => {
    expect(sortRows(rows, { key: "size", dir: "desc" }).map((r) => r.id)).toEqual(["3", "2", "1", "4"]);
    expect(sortRows(rows, { key: "size", dir: "asc" }).map((r) => r.id)).toEqual(["3", "1", "2", "4"]);
  });
  it("does not mutate input", () => {
    const copy = rows.map((r) => r.id);
    sortRows(rows, { key: "name", dir: "desc" });
    expect(rows.map((r) => r.id)).toEqual(copy);
  });
});

describe("formatBytes / view mode", () => {
  it("formats sizes with fixed units", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
  it("defaults to list view and persists the choice", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readViewMode(storage)).toBe("list");
    writeViewMode(storage, "grid");
    expect(readViewMode(storage)).toBe("grid");
    store.set("3pace.files.viewMode", "garbage");
    expect(readViewMode(storage)).toBe("list");
    expect(readViewMode(null)).toBe("list");
  });
});

describe("utf8ByteLength / row cache", () => {
  it("matches TextEncoder for ASCII, CJK, emoji and lone surrogates", () => {
    for (const t of ["", "abc", "中文字符", "emoji 🙂👍🏽", "é ß ø", "\ud800x", "\ud800中", "\udc00a", "a\ud800"]) {
      expect(utf8ByteLength(t)).toBe(new TextEncoder().encode(t).length);
    }
  });
  it("returns the same row object for an unchanged doc and a fresh one after a snapshot replace", () => {
    const d = { id: "c1", title: "t", kind: "doc", content: "x", createdBy: "me", createdAt: 1, updatedAt: 1, visibility: "private", grants: [] } as unknown as DocItem;
    expect(docToRow(d)).toBe(docToRow(d));
    const replaced = { ...d, title: "t2" } as DocItem;
    expect(docToRow(replaced).name).toBe("t2");
  });
});
