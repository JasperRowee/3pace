/**
 * Read-only, idempotent archive of ~/.harness3/workbench into the 3pace vault (folder 「归档 · harness3」).
 * Never deletes, moves or modifies source files. Dry-run by default; a real run needs `confirm: true`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, DocItem, DocVaultErrorCode } from "@3pace/shared";
import { saveUploadedAttachment } from "../attachments.ts";
import type { ThreePaceStore } from "../db.ts";
import { parseCsvToSheetTab } from "../migrate.ts";
import { makeId } from "../permissions.ts";
import { isSensitivePathSegment } from "../sensitive-paths.ts";

export const LEGACY_ARCHIVE_FOLDER_TITLE = "归档 · harness3";
export const LEGACY_ARCHIVE_SOURCE_KIND = "harness3";
export const LEGACY_ARCHIVE_MAX_FILE_BYTES = 16 * 1024 * 1024;
export const LEGACY_ARCHIVE_MAX_FILES = 2000;

const IGNORED_SEGMENTS = new Set([".git", ".ds_store", "node_modules", ".chorus-file.json"]);
const TEXT_EXTS = new Set([".md", ".markdown", ".txt"]);

export type ArchiveFileKind = "doc" | "sheet" | "file";
export type ArchiveSkipReason = "sensitive" | "ignored" | "symlink_outside" | "too_large" | "limit" | "already_imported" | "unreadable";

export interface ArchiveManifestEntry {
  /** Path relative to ~/.harness3/workbench */
  path: string;
  size: number;
  kind: ArchiveFileKind;
  sha: string;
  action: "import" | "skip";
  reason?: ArchiveSkipReason;
}

export type ArchiveResult =
  | { ok: true; dryRun: boolean; sourceRoot: string; files: ArchiveManifestEntry[]; imported: number; skipped: number; rootFolderId: string | null }
  | { ok: false; code: DocVaultErrorCode | "VAULT_UNAVAILABLE"; message: string; status: number };

function kindForExt(ext: string): ArchiveFileKind {
  if (TEXT_EXTS.has(ext)) return "doc";
  if (ext === ".csv") return "sheet";
  return "file";
}

function isSensitive(rel: string): boolean {
  return rel.split(path.sep).some(isSensitivePathSegment);
}

function isIgnored(rel: string): boolean {
  return rel.split(path.sep).some((seg) => IGNORED_SEGMENTS.has(seg.toLowerCase()));
}

interface ScannedFile {
  entry: ArchiveManifestEntry;
  absPath: string;
  bytes: Buffer | null;
}

function scanWorkbench(root: string, isImported: (rel: string, sha: string) => boolean): ScannedFile[] {
  const out: ScannedFile[] = [];
  const realRoot = fs.realpathSync(root);
  let importable = 0;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const rel = path.relative(root, abs);
      const ext = path.extname(ent.name).toLowerCase();
      const skip = (reason: ArchiveSkipReason, size = 0) =>
        out.push({ entry: { path: rel, size, kind: kindForExt(ext), sha: "", action: "skip", reason }, absPath: abs, bytes: null });
      if (isSensitive(rel)) {
        skip("sensitive");
        continue;
      }
      if (isIgnored(rel)) continue;
      let target = abs;
      if (ent.isSymbolicLink()) {
        try {
          const real = fs.realpathSync(abs);
          if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
            skip("symlink_outside");
            continue;
          }
          target = real;
        } catch {
          skip("unreadable");
          continue;
        }
      }
      let st: fs.Stats;
      try {
        st = fs.statSync(target);
      } catch {
        skip("unreadable");
        continue;
      }
      if (st.isDirectory()) {
        if (ent.isSymbolicLink()) continue; // avoid cycles; the real directory is walked on its own
        walk(abs);
        continue;
      }
      if (!st.isFile()) continue;
      if (st.size > LEGACY_ARCHIVE_MAX_FILE_BYTES) {
        skip("too_large", st.size);
        continue;
      }
      if (importable >= LEGACY_ARCHIVE_MAX_FILES) {
        skip("limit", st.size);
        continue;
      }
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(target);
      } catch {
        skip("unreadable", st.size);
        continue;
      }
      const sha = crypto.createHash("sha256").update(bytes).digest("hex");
      if (isImported(rel, sha)) {
        out.push({ entry: { path: rel, size: st.size, kind: kindForExt(ext), sha, action: "skip", reason: "already_imported" }, absPath: abs, bytes: null });
        continue;
      }
      importable += 1;
      out.push({ entry: { path: rel, size: st.size, kind: kindForExt(ext), sha, action: "import" }, absPath: abs, bytes });
    }
  };
  walk(root);
  return out;
}

export function archiveLegacyWorkbench(
  store: ThreePaceStore,
  opts: {
    homeDir?: string;
    dryRun?: boolean;
    confirm?: boolean;
    /**
     * Runs inside the import transaction (after the docs are staged). Throwing rolls back docs, provenance,
     * the run marker and everything the hook changed — e.g. spending a one-time approval.
     */
    onCommit?: (snap: AppBootstrapSnapshot) => void;
  } = {},
): ArchiveResult {
  const vault = store.vault;
  if (!vault) return { ok: false, code: "VAULT_UNAVAILABLE", message: "文档版本库不可用", status: 503 };
  const dryRun = opts.dryRun !== false;
  if (!dryRun && opts.confirm !== true) {
    return { ok: false, code: "BAD_REQUEST", message: "Real archive runs require confirm: true", status: 400 };
  }
  const homeDir = opts.homeDir ?? os.homedir();
  const sourceRoot = path.join(homeDir, ".harness3", "workbench");
  let rootExists = false;
  try {
    rootExists = fs.statSync(sourceRoot).isDirectory();
  } catch {
    rootExists = false;
  }
  if (!rootExists) return { ok: true, dryRun, sourceRoot, files: [], imported: 0, skipped: 0, rootFolderId: null };

  const scanned = scanWorkbench(sourceRoot, (rel, sha) => vault.hasProvenance(LEGACY_ARCHIVE_SOURCE_KIND, rel, sha));
  const files = scanned.map((s) => s.entry);
  const toImport = scanned.filter((s) => s.entry.action === "import" && s.bytes);
  const skipped = files.length - toImport.length;
  if (dryRun) return { ok: true, dryRun, sourceRoot, files, imported: 0, skipped, rootFolderId: null };

  // Attachments are copied from the bytes we already hashed (never re-read / never touch the source).
  // Copy phase + store transaction form one unit: if ANY step fails (2nd copy, commit, onCommit…) exactly the
  // files THIS run created are removed — each destination is recorded before its first byte is written, so a
  // half-written copy is covered too. attachments/ is never listed: pre-existing files can't be mistaken for
  // ours (e.g. after a failed directory read).
  const createdPaths: string[] = [];
  const attachmentByRel = new Map<string, { id: string; url: string; name: string; mime: string; size: number }>();
  let rootFolderId: string;
  try {
    for (const s of toImport) {
      if (s.entry.kind !== "file") continue;
      const att = saveUploadedAttachment(
        store,
        { name: path.basename(s.entry.path), dataBase64: s.bytes!.toString("base64") },
        { onTargetPath: (p) => createdPaths.push(p) },
      ).attachment;
      attachmentByRel.set(s.entry.path, {
        id: att.id,
        url: att.url ?? `/api/attachments/${att.id}`,
        name: att.name,
        mime: att.mimeType ?? "application/octet-stream",
        size: s.entry.size,
      });
    }
    rootFolderId = commitArchive(store, toImport, attachmentByRel, {
      marker: { at: Date.now(), imported: toImport.length, skipped },
      onCommit: opts.onCommit,
    });
  } catch (err) {
    for (const p of createdPaths) fs.rmSync(p, { force: true });
    throw err;
  }
  return { ok: true, dryRun, sourceRoot, files, imported: toImport.length, skipped, rootFolderId };
}

/**
 * One store transaction: archive folders, imported docs, their provenance rows, the run marker and the
 * caller's `onCommit` changes (all or nothing).
 */
function commitArchive(
  store: ThreePaceStore,
  toImport: ScannedFile[],
  attachmentByRel: Map<string, { id: string; url: string; name: string; mime: string; size: number }>,
  extra: { marker: { at: number; imported: number; skipped: number }; onCommit?: (snap: AppBootstrapSnapshot) => void },
): string {
  return store.mutate("legacy_workbench_archive", (snap, helpers) => {
    helpers.setVersionMeta({ actorKind: "system", reason: "legacy_workbench_archive" });
    const now = Date.now();
    const base = (title: string, kind: DocItem["kind"], parentId: string | null): DocItem => ({
      id: makeId("doc"),
      title,
      kind,
      ownerId: snap.me.id,
      ownerName: snap.me.name,
      ownerNodeId: snap.me.irohNodeId ?? null,
      projectId: null,
      groupId: null,
      parentId,
      visibility: "private",
      grants: [],
      content: "",
      createdBy: "person",
      createdByBotId: null,
      createdAt: now,
      updatedAt: now,
    });
    const findFolder = (title: string, parentId: string | null) =>
      snap.docs.find((d) => d.kind === "folder" && d.title === title && (d.parentId ?? null) === parentId);
    let root = findFolder(LEGACY_ARCHIVE_FOLDER_TITLE, null);
    if (!root) {
      root = base(LEGACY_ARCHIVE_FOLDER_TITLE, "folder", null);
      snap.docs.unshift(root);
    }
    const rootId = root.id;
    const ensureChain = (segments: string[]): string => {
      let parent = rootId;
      for (const seg of segments) {
        let folder = findFolder(seg, parent);
        if (!folder) {
          folder = base(seg, "folder", parent);
          snap.docs.unshift(folder);
        }
        parent = folder.id;
      }
      return parent;
    };
    for (const s of toImport) {
      const rel = s.entry.path;
      const parentId = ensureChain(path.dirname(rel) === "." ? [] : path.dirname(rel).split(path.sep));
      const title = path.basename(rel);
      const doc = base(title, s.entry.kind, parentId);
      if (s.entry.kind === "doc") {
        doc.content = s.bytes!.toString("utf8");
      } else if (s.entry.kind === "sheet") {
        const tab = parseCsvToSheetTab(s.bytes!.toString("utf8"), path.basename(rel, path.extname(rel)));
        doc.sheets = [tab];
      } else {
        const att = attachmentByRel.get(rel)!;
        doc.fileAttachmentId = att.id;
        doc.fileUrl = att.url;
        doc.fileName = att.name;
        doc.fileMime = att.mime;
        doc.fileSizeBytes = att.size;
      }
      snap.docs.unshift(doc);
      helpers.recordProvenance([{ docId: doc.id, sourceKind: LEGACY_ARCHIVE_SOURCE_KIND, sourcePath: rel, sourceSha: s.entry.sha }]);
    }
    helpers.setKv("legacy_workbench_archive_v1", extra.marker);
    extra.onCommit?.(snap);
    return rootId;
  });
}
