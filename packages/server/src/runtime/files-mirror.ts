import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { resolveAttachmentById } from "../attachments.ts";
import type { ThreePaceStore } from "../db.ts";
import { realFileInside } from "../file-center-guards.ts";

const DEFAULT_CATEGORY_DIR = "未分类";
const MAX_SEGMENT_LEN = 100;

type ExtendedDocItem = DocItem & {
  deletedAt?: number | null;
};

export interface MaterializeDocPathResult {
  ok: true;
  filePath: string;
  fileName: string;
  cached: boolean;
}

export interface MaterializeDocPathError {
  ok: false;
  error: string;
}

export interface SyncFilesMirrorResult {
  ok: true;
  mirrorDir: string;
  syncedCount: number;
  categoryCount: number;
}

export function getDefaultMirrorDir(): string {
  return path.join(os.homedir(), "3pace Files");
}

function sanitizeSegment(raw: string | null | undefined, fallback: string): string {
  const cleaned = String(raw ?? "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, MAX_SEGMENT_LEN)
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned;
}

function stripExtension(name: string): string {
  const ext = path.extname(name);
  if (!ext || ext.length === name.length) return name;
  return name.slice(0, -ext.length);
}

function resolveAttachmentFromUrl(dataDir: string, rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return null;
    }
  }
  pathname = pathname.split("?")[0]?.split("#")[0] ?? "";
  if (!pathname.startsWith("/api/attachments/")) return null;

  const rest = pathname.slice("/api/attachments/".length);
  const parts = rest.split("/").filter(Boolean);
  if (parts.length === 0) return null;

  const attachmentsDir = path.resolve(dataDir, "attachments");

  // Format 1: /api/attachments/:attId/:filename
  if (parts.length >= 2) {
    let attId = parts[0]!;
    try {
      attId = decodeURIComponent(attId);
    } catch {
      // keep raw
    }
    const hit = resolveAttachmentById(dataDir, attId);
    if (hit) {
      const safe = realFileInside(attachmentsDir, hit.fullPath);
      if (safe) return safe;
    }
  }

  // Format 2: /api/attachments/:filename
  let directName = parts[parts.length - 1]!;
  try {
    directName = decodeURIComponent(directName);
  } catch {
    // keep raw
  }
  const baseName = path.basename(directName);
  if (baseName && baseName !== "." && baseName !== ".." && !baseName.includes("\0")) {
    const candidate = path.resolve(attachmentsDir, baseName);
    const safe = realFileInside(attachmentsDir, candidate);
    if (safe) return safe;
  }

  return null;
}

export function resolveDocBackingFilePath(dataDir: string, doc: DocItem): string | null {
  const attachmentsDir = path.resolve(dataDir, "attachments");

  const idCandidates = [doc.pdfAttachmentId, doc.fileAttachmentId];
  for (const id of idCandidates) {
    if (typeof id === "string" && id.trim()) {
      const hit = resolveAttachmentById(dataDir, id.trim());
      if (hit) {
        const safe = realFileInside(attachmentsDir, hit.fullPath);
        if (safe) return safe;
      }
    }
  }

  const urlCandidates = [doc.pdfUrl, doc.fileUrl];
  for (const url of urlCandidates) {
    const resolved = resolveAttachmentFromUrl(dataDir, url);
    if (resolved) return resolved;
  }

  return null;
}

function unwrapSheetCellValue(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "object") {
    const obj = cell as { v?: unknown; value?: unknown; text?: unknown; raw?: unknown };
    const val = obj.v ?? obj.value ?? obj.text ?? obj.raw ?? "";
    return val === null || val === undefined ? "" : String(val);
  }
  return String(cell);
}

function escapeCsvCell(raw: unknown): string {
  const text = unwrapSheetCellValue(raw);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function serializeDocExport(doc: DocItem): { ext: string; content: string } {
  if (doc.kind === "sheet") {
    if (Array.isArray(doc.sheets) && doc.sheets.length > 0) {
      const first = doc.sheets[0];
      const rows = Array.isArray(first?.rows) ? first.rows : [];
      const lines = rows.map((row) =>
        Array.isArray(row) ? row.map((cell) => escapeCsvCell(cell)).join(",") : "",
      );
      return { ext: ".csv", content: `\uFEFF${lines.join("\n")}\n` };
    }
    const raw = (doc.content ?? "").trim();
    if (raw.startsWith("{") || raw.startsWith("[")) {
      return { ext: ".json", content: doc.content ?? "" };
    }
    return { ext: ".csv", content: `\uFEFF${doc.content ?? ""}` };
  }

  if (doc.kind === "board" || doc.kind === "design" || doc.kind === "slide" || doc.kind === "media") {
    if (doc.content && doc.content.trim()) {
      return { ext: ".json", content: doc.content };
    }
    const structured =
      doc.kind === "board" && doc.boardNodes
        ? { title: doc.title, boardNodes: doc.boardNodes }
        : doc.kind === "slide" && doc.slides
          ? { title: doc.title, slides: doc.slides }
          : { title: doc.title, kind: doc.kind, content: doc.content ?? "" };
    return { ext: ".json", content: JSON.stringify(structured, null, 2) };
  }

  if (doc.kind === "code") {
    const namedExt = path.extname(doc.fileName || doc.title || "").toLowerCase();
    const safeExt = /^\.[a-z0-9]{1,8}$/i.test(namedExt) ? namedExt : ".txt";
    return { ext: safeExt, content: doc.content ?? "" };
  }

  if (Array.isArray(doc.unifiedPages) && doc.unifiedPages.length > 0) {
    const sections = doc.unifiedPages
      .map((page, idx) => {
        const heading = page.title?.trim() || `第 ${idx + 1} 页`;
        const body = (page.content ?? "").trim();
        return `## ${heading}\n\n${body}`;
      })
      .join("\n\n---\n\n");
    return { ext: ".md", content: `# ${doc.title || "未命名文档"}\n\n${sections}\n` };
  }

  const rawText = doc.content ?? "";
  return {
    ext: ".md",
    content: rawText.trim().length > 0 ? rawText : `# ${doc.title || "未命名文档"}\n`,
  };
}

function buildSafeDocFileName(doc: DocItem, backingPath: string | null, exportExt: string): string {
  const sourceName = doc.pdfFileName || doc.fileName || (backingPath ? path.basename(backingPath) : "");
  const rawExt = backingPath ? path.extname(sourceName) || path.extname(backingPath) : exportExt;
  const normalizedExt = /^\.[a-z0-9]{1,10}$/i.test(rawExt) ? rawExt.toLowerCase() : exportExt;

  const titleCandidate = (doc.title || "").trim() || stripExtension(sourceName) || "未命名文件";
  const baseWithoutDupExt =
    normalizedExt && titleCandidate.toLowerCase().endsWith(normalizedExt)
      ? titleCandidate.slice(0, -normalizedExt.length)
      : titleCandidate;

  const safeBase = sanitizeSegment(baseWithoutDupExt, "未命名文件");
  return `${safeBase}${normalizedExt}`;
}

function makeUniqueFileName(usedNamesLower: Set<string>, desiredName: string, docId: string): string {
  const lower = desiredName.toLowerCase();
  if (!usedNamesLower.has(lower)) {
    usedNamesLower.add(lower);
    return desiredName;
  }

  const ext = path.extname(desiredName);
  const base = stripExtension(desiredName);
  const shortId = sanitizeSegment(docId.slice(-6), "copy");
  let candidate = `${base}-${shortId}${ext}`;
  let idx = 2;
  while (usedNamesLower.has(candidate.toLowerCase())) {
    candidate = `${base}-${shortId}-${idx}${ext}`;
    idx += 1;
  }
  usedNamesLower.add(candidate.toLowerCase());
  return candidate;
}

export function materializeDocFilePath(
  store: ThreePaceStore,
  docId: string,
): MaterializeDocPathResult | MaterializeDocPathError {
  const snap = store.getSnapshot();
  const doc = (snap.docs as ExtendedDocItem[] | undefined)?.find((d) => d.id === docId && !d.deletedAt);
  if (!doc) {
    return { ok: false, error: "文件不存在" };
  }
  if (doc.kind === "folder") {
    return { ok: false, error: "暂不支持直接复制文件夹" };
  }

  const backingPath = resolveDocBackingFilePath(store.dataDir, doc);
  if (backingPath && fs.existsSync(backingPath)) {
    return {
      ok: true,
      filePath: backingPath,
      fileName: path.basename(backingPath),
      cached: false,
    };
  }

  const exported = serializeDocExport(doc);
  const safeDocId = sanitizeSegment(doc.id, "doc");
  const safeFileName = buildSafeDocFileName(doc, null, exported.ext);
  const cacheDir = path.join(store.dataDir, "mirror-cache", safeDocId);
  fs.mkdirSync(cacheDir, { recursive: true });
  const targetPath = path.join(cacheDir, safeFileName);
  const contentBuf = Buffer.from(exported.content, "utf8");

  let needsWrite = true;
  try {
    const st = fs.statSync(targetPath);
    if (st.isFile() && st.size === contentBuf.length && st.mtimeMs >= (doc.updatedAt ?? 0)) {
      needsWrite = false;
    }
  } catch {
    needsWrite = true;
  }

  if (needsWrite) {
    fs.writeFileSync(targetPath, contentBuf);
  }

  return {
    ok: true,
    filePath: targetPath,
    fileName: safeFileName,
    cached: true,
  };
}

function linkOrCopyFile(srcPath: string, destPath: string): void {
  const srcStat = fs.statSync(srcPath);
  try {
    const destStat = fs.lstatSync(destPath);
    if (destStat.isFile() && destStat.dev === srcStat.dev && destStat.ino === srcStat.ino) {
      return;
    }
    fs.unlinkSync(destPath);
  } catch {
    // dest does not exist yet
  }

  try {
    fs.linkSync(srcPath, destPath);
  } catch {
    fs.copyFileSync(srcPath, destPath);
  }
}

function writeTextIfChanged(destPath: string, content: string, updatedAt: number): void {
  const buf = Buffer.from(content, "utf8");
  try {
    const st = fs.lstatSync(destPath);
    if (st.isFile() && st.size === buf.length && st.mtimeMs >= updatedAt) {
      return;
    }
    if (!st.isFile()) {
      fs.unlinkSync(destPath);
    }
  } catch {
    // dest does not exist yet
  }
  fs.writeFileSync(destPath, buf);
}

export function syncFilesMirror(
  store: ThreePaceStore,
  options?: { mirrorDir?: string },
): SyncFilesMirrorResult {
  const mirrorDir = path.resolve(options?.mirrorDir ?? getDefaultMirrorDir());
  const homeDir = path.resolve(os.homedir());
  if (mirrorDir === path.sep || mirrorDir === homeDir) {
    throw new Error(`Refusing to use unsafe mirror directory: ${mirrorDir}`);
  }

  fs.mkdirSync(mirrorDir, { recursive: true });
  const mirrorPrefix = mirrorDir + path.sep;

  const snap = store.getSnapshot();
  const activeDocs = ((snap.docs ?? []) as ExtendedDocItem[]).filter(
    (d) => !d.deletedAt && d.kind !== "folder",
  );

  const expectedFiles = new Set<string>();
  const expectedDirs = new Set<string>();
  const usedNamesByCategory = new Map<string, Set<string>>();
  let syncedCount = 0;

  for (const doc of activeDocs) {
    const safeCat = sanitizeSegment(doc.category, DEFAULT_CATEGORY_DIR);
    const catDir = path.resolve(mirrorDir, safeCat);
    if (!catDir.startsWith(mirrorPrefix)) continue;

    fs.mkdirSync(catDir, { recursive: true });
    expectedDirs.add(catDir);

    let usedSet = usedNamesByCategory.get(catDir);
    if (!usedSet) {
      usedSet = new Set<string>();
      usedNamesByCategory.set(catDir, usedSet);
    }

    const backingPath = resolveDocBackingFilePath(store.dataDir, doc);
    try {
      if (backingPath && fs.existsSync(backingPath)) {
        const desiredName = buildSafeDocFileName(doc, backingPath, "");
        const uniqueName = makeUniqueFileName(usedSet, desiredName, doc.id);
        const destPath = path.resolve(catDir, uniqueName);
        if (!destPath.startsWith(mirrorPrefix)) continue;
        linkOrCopyFile(backingPath, destPath);
        expectedFiles.add(destPath);
        syncedCount += 1;
      } else {
        const exported = serializeDocExport(doc);
        const desiredName = buildSafeDocFileName(doc, null, exported.ext);
        const uniqueName = makeUniqueFileName(usedSet, desiredName, doc.id);
        const destPath = path.resolve(catDir, uniqueName);
        if (!destPath.startsWith(mirrorPrefix)) continue;
        writeTextIfChanged(destPath, exported.content, doc.updatedAt ?? 0);
        expectedFiles.add(destPath);
        syncedCount += 1;
      }
    } catch {
      // Skip individual file sync failures so one bad file doesn't abort the mirror
    }
  }

  // Safely clean up stale files and empty folders strictly inside mirrorDir only
  try {
    const topEntries = fs.readdirSync(mirrorDir);
    for (const entryName of topEntries) {
      const entryPath = path.resolve(mirrorDir, entryName);
      if (!entryPath.startsWith(mirrorPrefix)) continue;
      let st: fs.Stats;
      try {
        st = fs.lstatSync(entryPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || st.isFile()) {
        if (!expectedFiles.has(entryPath)) {
          try {
            fs.unlinkSync(entryPath);
          } catch {
            // ignore
          }
        }
        continue;
      }
      if (st.isDirectory()) {
        try {
          const children = fs.readdirSync(entryPath);
          for (const childName of children) {
            const childPath = path.resolve(entryPath, childName);
            if (!childPath.startsWith(mirrorPrefix)) continue;
            let childStat: fs.Stats;
            try {
              childStat = fs.lstatSync(childPath);
            } catch {
              continue;
            }
            if ((childStat.isFile() || childStat.isSymbolicLink()) && !expectedFiles.has(childPath)) {
              try {
                fs.unlinkSync(childPath);
              } catch {
                // ignore
              }
            }
          }
          const remaining = fs.readdirSync(entryPath);
          if (remaining.length === 0 && !expectedDirs.has(entryPath)) {
            fs.rmdirSync(entryPath);
          } else if (remaining.length === 0) {
            fs.rmdirSync(entryPath);
            expectedDirs.delete(entryPath);
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore cleanup errors
  }

  return {
    ok: true,
    mirrorDir,
    syncedCount,
    categoryCount: expectedDirs.size,
  };
}

const pendingMirrorTimers = new WeakMap<ThreePaceStore, ReturnType<typeof setTimeout>>();

export function isMirrorSyncDisabledForTests(): boolean {
  return Boolean(process.env.VITEST || process.env.THREE_PACE_TEST_MODE || process.env.NODE_ENV === "test");
}

export function scheduleFilesMirrorSync(store: ThreePaceStore, delayMs = 1500): void {
  if (isMirrorSyncDisabledForTests()) return;
  const existing = pendingMirrorTimers.get(store);
  if (existing) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    pendingMirrorTimers.delete(store);
    try {
      syncFilesMirror(store);
    } catch (err) {
      console.warn(
        "[3pace] files-mirror background sync failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }, Math.max(100, delayMs));
  timer.unref?.();
  pendingMirrorTimers.set(store, timer);
}
