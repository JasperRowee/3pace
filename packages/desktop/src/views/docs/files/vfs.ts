/**
 * Track 9 file center: unified virtual file model. Hosted docs (vault), mounted local folders, local tree nodes
 * and archive entries all become one FileRow so list/grid/search/AI share a single shape.
 */
import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { classifyPreviewKind, fileExtension, type PreviewKind } from "./previewKind";

export type FileRowSource = "doc" | "mounted" | "local" | "archive";

export interface FileRow {
  /** Globally unique row id: `doc:<id>`, `mount:<id>`, `local:<folderId>:<path>`, `archive:<path>` */
  id: string;
  source: FileRowSource;
  name: string;
  isFolder: boolean;
  previewKind: PreviewKind | "folder";
  ext: string;
  updatedAt: number | null;
  sizeBytes: number | null;
  docId?: string;
  docKind?: DocItem["kind"];
  mountedFolderId?: string;
  /** Absolute path (mounted/local) or archive entry path */
  path?: string;
  gitStatus?: "M" | "A" | "U" | null;
  mime?: string | null;
}

type DocFileFields = DocItem & {
  fileName?: string | null;
  fileSizeBytes?: number | null;
  fileMime?: string | null;
};

const DOC_KIND_PREVIEW: Partial<Record<string, PreviewKind>> = {
  doc: "text",
  sheet: "spreadsheet",
  pdf: "pdf",
  pdf_template: "pdf",
  media: "video",
  code: "text",
};

/** UTF-8 byte length without allocating an encoded copy (docs can hold hundreds of KB of content). */
export function utf8ByteLength(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

/** Snapshot docs are replaced (not mutated) on change, so rows can be cached per doc object. */
const rowCache = new WeakMap<DocItem, FileRow>();

export function docToRow(doc: DocItem): FileRow {
  const cached = rowCache.get(doc);
  if (cached) return cached;
  const row = buildDocRow(doc);
  rowCache.set(doc, row);
  return row;
}

function buildDocRow(doc: DocItem): FileRow {
  const d = doc as DocFileFields;
  const kind = doc.kind as string;
  if (kind === "folder") {
    return {
      id: `doc:${doc.id}`, source: "doc", name: doc.title || "未命名文件夹", isFolder: true, previewKind: "folder",
      ext: "", updatedAt: doc.updatedAt ?? null, sizeBytes: null, docId: doc.id, docKind: doc.kind,
    };
  }
  let fileName = doc.title || "未命名";
  let sizeBytes: number | null = null;
  let mime: string | null = null;
  let previewKind: PreviewKind = DOC_KIND_PREVIEW[kind] ?? "text";
  if (kind === "pdf") {
    fileName = d.pdfFileName || fileName;
    sizeBytes = typeof d.pdfSizeBytes === "number" ? d.pdfSizeBytes : null;
    previewKind = "pdf";
  } else if (kind === "file") {
    fileName = d.fileName || fileName;
    sizeBytes = typeof d.fileSizeBytes === "number" ? d.fileSizeBytes : null;
    mime = d.fileMime ?? null;
    previewKind = classifyPreviewKind(fileName, mime);
  } else if (typeof doc.content === "string") {
    sizeBytes = utf8ByteLength(doc.content);
  }
  return {
    id: `doc:${doc.id}`, source: "doc", name: doc.title || fileName, isFolder: false, previewKind,
    ext: kind === "file" || kind === "pdf" ? fileExtension(fileName) : "", updatedAt: doc.updatedAt ?? null,
    sizeBytes, docId: doc.id, docKind: doc.kind, mime,
  };
}

export function mountedFolderToRow(folder: MountedFolder): FileRow {
  return {
    id: `mount:${folder.id}`, source: "mounted", name: folder.name, isFolder: true, previewKind: "folder", ext: "",
    updatedAt: folder.addedAt ?? null, sizeBytes: null, mountedFolderId: folder.id, path: folder.rootPath,
  };
}

export function localNodeToRow(folderId: string, node: LocalFileNode): FileRow {
  const isFolder = node.kind === "dir";
  return {
    id: `local:${folderId}:${node.relativePath}`, source: "local", name: node.name, isFolder,
    previewKind: isFolder ? "folder" : classifyPreviewKind(node.name), ext: isFolder ? "" : fileExtension(node.name),
    updatedAt: null, sizeBytes: null, mountedFolderId: folderId, path: node.absolutePath, gitStatus: node.gitStatus ?? null,
  };
}

/** Parent id of a doc, or null when the parent is missing, itself, or not a folder. */
export function effectiveParentId(doc: DocItem, byId: ReadonlyMap<string, DocItem>): string | null {
  const pid = doc.parentId?.trim();
  if (!pid || pid === doc.id) return null;
  const parent = byId.get(pid);
  if (!parent || (parent.kind as string) !== "folder") return null;
  return pid;
}

export function listFolderRows(docs: readonly DocItem[], folderId: string | null): FileRow[] {
  const byId = new Map(docs.map((d) => [d.id, d]));
  return docs.filter((d) => effectiveParentId(d, byId) === folderId).map(docToRow);
}

export function buildBreadcrumbs(docs: readonly DocItem[], folderId: string | null): Array<{ id: string; title: string }> {
  if (!folderId) return [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  const chain: Array<{ id: string; title: string }> = [];
  const seen = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const f = byId.get(cursor);
    if (!f || (f.kind as string) !== "folder") break;
    chain.unshift({ id: f.id, title: f.title || "未命名文件夹" });
    cursor = effectiveParentId(f, byId);
  }
  return chain;
}

export type SortKey = "name" | "updatedAt" | "size" | "kind";
export interface SortSpec {
  key: SortKey;
  dir: "asc" | "desc";
}

const collator = new Intl.Collator(["zh-Hans-CN", "en"], { numeric: true, sensitivity: "base" });

/** Folders always first; unknown sizes/times always last; ties broken by natural name order. Pure. */
export function sortRows(rows: readonly FileRow[], spec: SortSpec): FileRow[] {
  const sign = spec.dir === "asc" ? 1 : -1;
  const byName = (a: FileRow, b: FileRow) => collator.compare(a.name, b.name);
  const nullable = (a: number | null, b: number | null): number | null => {
    if (a === null && b === null) return 0;
    if (a === null) return null; // a last
    if (b === null) return Number.NaN; // b last
    return (a - b) * sign;
  };
  return [...rows].sort((a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
    let c = 0;
    if (spec.key === "name") c = byName(a, b) * sign;
    else if (spec.key === "kind") c = collator.compare(a.ext || a.previewKind, b.ext || b.previewKind) * sign;
    else {
      const r = nullable(spec.key === "size" ? a.sizeBytes : a.updatedAt, spec.key === "size" ? b.sizeBytes : b.updatedAt);
      if (r === null) return 1;
      if (Number.isNaN(r)) return -1;
      c = r;
    }
    return c !== 0 ? c : byName(a, b);
  });
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export type ViewMode = "list" | "grid";
export const VIEW_MODE_STORAGE_KEY = "3pace.files.viewMode";
type KvStorage = Pick<Storage, "getItem" | "setItem">;

export function readViewMode(storage: KvStorage | null | undefined): ViewMode {
  try {
    return storage?.getItem(VIEW_MODE_STORAGE_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

export function writeViewMode(storage: KvStorage | null | undefined, mode: ViewMode): void {
  try {
    storage?.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    /* private mode / quota: preference is best-effort */
  }
}

export interface FolderNode {
  id: string;
  title: string;
  children: FolderNode[];
}

/**
 * Hosted folder forest by parentId. Folders whose ancestor chain loops (corrupt/P2P-merged data) are promoted to
 * roots so they stay reachable; every folder appears exactly once.
 */
export function buildFolderForest(docs: readonly DocItem[]): FolderNode[] {
  const folders = docs.filter((d) => (d.kind as string) === "folder");
  const byId = new Map(docs.map((d) => [d.id, d]));
  const parentOf = new Map<string, string | null>();
  for (const f of folders) {
    let p = effectiveParentId(f, byId);
    const seen = new Set<string>([f.id]);
    let cursor = p;
    while (cursor) {
      if (seen.has(cursor)) {
        p = null; // f sits on or under a cycle → root
        break;
      }
      seen.add(cursor);
      cursor = effectiveParentId(byId.get(cursor)!, byId);
    }
    parentOf.set(f.id, p);
  }
  const nodes = new Map<string, FolderNode>(folders.map((f) => [f.id, { id: f.id, title: f.title || "未命名文件夹", children: [] }]));
  const roots: FolderNode[] = [];
  for (const f of folders) {
    const node = nodes.get(f.id)!;
    const p = parentOf.get(f.id);
    if (p && nodes.has(p) && parentOf.get(p) !== undefined) nodes.get(p)!.children.push(node);
    else roots.push(node);
  }
  const sortRec = (list: FolderNode[]) => {
    list.sort((a, b) => collator.compare(a.title, b.title));
    for (const n of list) sortRec(n.children);
  };
  sortRec(roots);
  return roots;
}

export function summarizeGitStatus(nodes: readonly LocalFileNode[]): { M: number; A: number; U: number } {
  const out = { M: 0, A: 0, U: 0 };
  const walk = (list: readonly LocalFileNode[]) => {
    for (const n of list) {
      if (n.gitStatus === "M" || n.gitStatus === "A" || n.gitStatus === "U") out[n.gitStatus] += 1;
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}
