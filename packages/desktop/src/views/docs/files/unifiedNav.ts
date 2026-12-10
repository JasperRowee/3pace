/**
 * Track 9 unified navigation: hosted folders, mounted folders (any depth) and archive entries (zip / tar) are all
 * browsed in the same file list with one breadcrumb trail. Pure helpers; DocsCardWall owns the fetched data.
 */
import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { classifyPreviewKind, fileExtension } from "./previewKind";
import { buildBreadcrumbs, localNodeToRow, type FileRow } from "./vfs";

export type ArchiveKind = "zip" | "tar";

export type FileLocation =
  | { kind: "docs"; folderId: string | null }
  | { kind: "mounted"; folderId: string; path: string }
  | { kind: "archive"; docId: string; archive: ArchiveKind; path: string };

export interface ArchiveEntryLike {
  path: string;
  isDir: boolean;
  size: number;
}

const ROOT_LABEL = "全部文件";

function cleanPath(p: string): string {
  return p.replace(/^\/+|\/+$/g, "");
}

function findNode(nodes: readonly LocalFileNode[], relativePath: string): LocalFileNode | null {
  for (const n of nodes) {
    if (n.relativePath === relativePath) return n;
    if (n.kind === "dir" && n.children && relativePath.startsWith(`${n.relativePath}/`)) {
      const hit = findNode(n.children, relativePath);
      if (hit) return hit;
    }
  }
  return null;
}

/** Direct children of `relativePath` ("" = mount root) inside a mounted folder tree. */
export function mountedChildRows(folderId: string, tree: readonly LocalFileNode[], relativePath: string): FileRow[] {
  const rel = cleanPath(relativePath);
  const nodes = rel ? (findNode(tree, rel)?.children ?? []) : tree;
  return nodes.map((n) => localNodeToRow(folderId, n));
}

/** Direct children of `dirPath` ("" = archive root); directories are synthesized from entry paths. */
export function archiveChildRows(docId: string, entries: readonly ArchiveEntryLike[], dirPath: string): FileRow[] {
  const dir = cleanPath(dirPath);
  const prefix = dir ? `${dir}/` : "";
  const out: FileRow[] = [];
  const seenDirs = new Set<string>();
  for (const e of entries) {
    const p = cleanPath(e.path);
    if (!p || p.startsWith("__MACOSX/") || !p.startsWith(prefix) || p === dir) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash >= 0 || e.isDir) {
      const name = slash >= 0 ? rest.slice(0, slash) : rest;
      if (!name || seenDirs.has(name)) continue;
      seenDirs.add(name);
      out.push({
        id: `archive:${docId}:${prefix}${name}`, source: "archive", name, isFolder: true, previewKind: "folder", ext: "",
        updatedAt: null, sizeBytes: null, docId, path: `${prefix}${name}`,
      });
      continue;
    }
    out.push({
      id: `archive:${docId}:${p}`, source: "archive", name: rest, isFolder: false, previewKind: classifyPreviewKind(rest),
      ext: fileExtension(rest), updatedAt: null, sizeBytes: e.size, docId, path: p,
    });
  }
  return out;
}

/** "zip" / "tar" for a hosted archive file row, else null. */
export function archiveKindOf(row: FileRow): ArchiveKind | null {
  if (row.source !== "doc" || row.isFolder || !row.docId) return null;
  if (row.previewKind === "zip") return "zip";
  if (row.previewKind === "tar") return "tar";
  return null;
}

/** Location a row navigates into, or null when the row opens as a file. */
export function locationForRow(row: FileRow, parentArchive: ArchiveKind = "zip"): FileLocation | null {
  if (row.source === "doc") {
    if (row.isFolder && row.docId) return { kind: "docs", folderId: row.docId };
    const archive = archiveKindOf(row);
    return archive ? { kind: "archive", docId: row.docId!, archive, path: "" } : null;
  }
  if (row.source === "mounted" && row.mountedFolderId) return { kind: "mounted", folderId: row.mountedFolderId, path: "" };
  if (row.source === "local" && row.isFolder && row.mountedFolderId) {
    const prefix = `local:${row.mountedFolderId}:`;
    return { kind: "mounted", folderId: row.mountedFolderId, path: row.id.startsWith(prefix) ? row.id.slice(prefix.length) : "" };
  }
  if (row.source === "archive" && row.isFolder && row.docId) {
    return { kind: "archive", docId: row.docId, archive: parentArchive, path: row.path ?? "" };
  }
  return null;
}

export interface Crumb {
  label: string;
  loc: FileLocation;
}

function pathCrumbs(path: string, make: (sub: string) => FileLocation): Crumb[] {
  const parts = cleanPath(path).split("/").filter(Boolean);
  return parts.map((label, i) => ({ label, loc: make(parts.slice(0, i + 1).join("/")) }));
}

export function locationCrumbs(
  loc: FileLocation,
  ctx: { docs: readonly DocItem[]; mountedFolders: readonly MountedFolder[] },
): Crumb[] {
  const root: Crumb = { label: ROOT_LABEL, loc: { kind: "docs", folderId: null } };
  const docTrail = (folderId: string | null): Crumb[] =>
    buildBreadcrumbs(ctx.docs, folderId).map((b) => ({ label: b.title, loc: { kind: "docs", folderId: b.id } }));
  if (loc.kind === "docs") return [root, ...docTrail(loc.folderId)];
  if (loc.kind === "mounted") {
    const mf = ctx.mountedFolders.find((f) => f.id === loc.folderId);
    const base: Crumb = { label: mf?.name ?? "本地文件夹", loc: { kind: "mounted", folderId: loc.folderId, path: "" } };
    return [root, base, ...pathCrumbs(loc.path, (sub) => ({ kind: "mounted", folderId: loc.folderId, path: sub }))];
  }
  const doc = ctx.docs.find((d) => d.id === loc.docId);
  const parent = doc?.parentId && ctx.docs.some((d) => d.id === doc.parentId && (d.kind as string) === "folder") ? doc.parentId : null;
  const base: Crumb = { label: doc?.title ?? "压缩包", loc: { kind: "archive", docId: loc.docId, archive: loc.archive, path: "" } };
  return [
    root,
    ...docTrail(parent),
    base,
    ...pathCrumbs(loc.path, (sub) => ({ kind: "archive", docId: loc.docId, archive: loc.archive, path: sub })),
  ];
}
