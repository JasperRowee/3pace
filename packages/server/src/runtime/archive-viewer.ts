import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_MAX_ARCHIVE_ENTRY_BYTES = 25 * 1024 * 1024;
const PYTHON_TIMEOUT_MS = 15_000;

export interface ZipArchiveEntry {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  compressedSize: number;
  modifiedAt: string;
}

export interface ZipEntryBufferResult {
  buffer: Buffer;
  mime: string;
  size: number;
  fileName: string;
  entryPath: string;
}

export interface DocArchivePathInput {
  id?: string;
  kind?: string;
  fileAttachmentId?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  fileMime?: string | null;
  pdfAttachmentId?: string | null;
  pdfUrl?: string | null;
  pdfFileName?: string | null;
}

export class ArchiveViewerError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "ARCHIVE_ERROR") {
    super(message);
    this.name = "ArchiveViewerError";
    this.status = status;
    this.code = code;
  }
}

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".htm": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".jsx": "text/javascript",
  ".py": "text/x-python",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".css": "text/css",
  ".sql": "text/plain",
  ".sh": "text/plain",
  ".toml": "text/plain",
  ".ini": "text/plain",
  ".log": "text/plain",
  ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const TEXT_PREVIEW_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".json",
  ".csv",
  ".html",
  ".htm",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".xml",
  ".yaml",
  ".yml",
  ".css",
  ".sql",
  ".sh",
  ".toml",
  ".ini",
  ".log",
  ".svg",
]);

export function inferMimeTypeFromPath(entryPath: string): string {
  const ext = path.extname(entryPath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function isTextLikeArchiveEntry(entryPath: string, mime?: string): boolean {
  const ext = path.extname(entryPath).toLowerCase();
  if (TEXT_PREVIEW_EXTENSIONS.has(ext)) return true;
  const normalizedMime = (mime ?? "").toLowerCase();
  if (
    normalizedMime.startsWith("text/") ||
    normalizedMime === "application/json" ||
    normalizedMime === "application/xml" ||
    normalizedMime === "application/yaml" ||
    normalizedMime === "image/svg+xml"
  ) {
    return true;
  }
  return false;
}

export function isZipArchiveDoc(doc: DocArchivePathInput): boolean {
  const mime = (doc.fileMime ?? "").toLowerCase();
  if (mime === "application/zip" || mime === "application/x-zip-compressed") return true;
  const candidates = [doc.fileName, doc.fileUrl, doc.pdfFileName, doc.pdfUrl];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      const clean = candidate.trim().split(/[?#]/, 1)[0] ?? "";
      if (clean.toLowerCase().endsWith(".zip")) return true;
    }
  }
  return false;
}

export function validateZipEntryPath(entryPath: string): string {
  if (typeof entryPath !== "string" || entryPath.length === 0) {
    throw new ArchiveViewerError("Archive entry path is required", 400, "INVALID_ENTRY_PATH");
  }
  if (entryPath.includes("\0")) {
    throw new ArchiveViewerError("Archive entry path contains NUL byte", 400, "INVALID_ENTRY_PATH");
  }
  if (entryPath.startsWith("/") || entryPath.startsWith("\\") || /^[a-zA-Z]:/.test(entryPath)) {
    throw new ArchiveViewerError("Archive entry path must be relative", 400, "INVALID_ENTRY_PATH");
  }
  const segments = entryPath.split(/[/\\]/);
  if (segments.some((seg) => seg === "..")) {
    throw new ArchiveViewerError("Archive entry path must not contain '..'", 400, "INVALID_ENTRY_PATH");
  }
  return entryPath;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function validateAttachmentCandidate(candidatePath: string, realAttDir: string): string | null {
  try {
    const realCandidate = fs.realpathSync(candidatePath);
    if (!realCandidate.startsWith(realAttDir + path.sep)) {
      return null;
    }
    const stat = fs.statSync(realCandidate);
    if (!stat.isFile() || stat.size <= 0) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}

export function resolveDocAttachmentFilePath(dataDir: string, doc: DocArchivePathInput): string | null {
  const attDir = path.resolve(dataDir, "attachments");
  let realAttDir: string;
  try {
    realAttDir = fs.realpathSync(attDir);
  } catch {
    return null;
  }

  let attEntries: string[] | null = null;
  const getAttEntries = (): string[] => {
    if (attEntries === null) {
      try {
        attEntries = fs.readdirSync(realAttDir);
      } catch {
        attEntries = [];
      }
    }
    return attEntries;
  };

  const findByAttachmentId = (rawAttId: string, preferredFileName?: string | null): string | null => {
    const safeId = rawAttId.trim().replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return null;

    // 1. <attId>/<filename> or <attId>/* inside subdirectory
    const subDirPath = path.join(realAttDir, safeId);
    try {
      const subStat = fs.statSync(subDirPath);
      if (subStat.isDirectory()) {
        if (preferredFileName) {
          const base = path.basename(preferredFileName);
          if (base && base !== "." && base !== "..") {
            const found = validateAttachmentCandidate(path.join(subDirPath, base), realAttDir);
            if (found) return found;
          }
        }
        const subFiles = fs.readdirSync(subDirPath);
        if (subFiles[0]) {
          const found = validateAttachmentCandidate(path.join(subDirPath, subFiles[0]), realAttDir);
          if (found) return found;
        }
      } else if (subStat.isFile()) {
        // 2. Exact <attId> file
        const found = validateAttachmentCandidate(subDirPath, realAttDir);
        if (found) return found;
      }
    } catch {
      // ignore missing direct path
    }

    // 3. <attId>-* prefix in attachments/
    const prefix = `${safeId}-`;
    const entries = getAttEntries();
    if (preferredFileName) {
      const base = path.basename(preferredFileName);
      const exactMatch = entries.find((f) => f === `${prefix}${base}`);
      if (exactMatch) {
        const found = validateAttachmentCandidate(path.join(realAttDir, exactMatch), realAttDir);
        if (found) return found;
      }
    }
    const anyMatch = entries.find((f) => f.startsWith(prefix));
    if (anyMatch) {
      const found = validateAttachmentCandidate(path.join(realAttDir, anyMatch), realAttDir);
      if (found) return found;
    }

    return null;
  };

  const findByAttachmentUrl = (rawUrl: string, preferredFileName?: string | null): string | null => {
    let urlPath = rawUrl.trim();
    if (!urlPath) return null;
    try {
      if (/^https?:\/\//i.test(urlPath)) {
        urlPath = new URL(urlPath).pathname;
      } else {
        urlPath = urlPath.split(/[?#]/, 1)[0] ?? urlPath;
      }
    } catch {
      urlPath = urlPath.split(/[?#]/, 1)[0] ?? urlPath;
    }

    const twoSegMatch = /^\/api\/attachments\/([^/]+)\/([^/]+)$/.exec(urlPath);
    if (twoSegMatch) {
      const attId = safeDecodeURIComponent(twoSegMatch[1]!);
      const fileName = safeDecodeURIComponent(twoSegMatch[2]!);
      const byId = findByAttachmentId(attId, fileName);
      if (byId) return byId;
      const base = path.basename(fileName);
      if (base && base !== "." && base !== "..") {
        const direct = validateAttachmentCandidate(path.join(realAttDir, base), realAttDir);
        if (direct) return direct;
      }
    }

    const oneSegMatch = /^\/api\/attachments\/([^/]+)$/.exec(urlPath);
    if (oneSegMatch) {
      const segment = safeDecodeURIComponent(oneSegMatch[1]!);
      const base = path.basename(segment);
      if (base && base !== "." && base !== "..") {
        const direct = validateAttachmentCandidate(path.join(realAttDir, base), realAttDir);
        if (direct) return direct;
      }
      const byId = findByAttachmentId(segment, preferredFileName);
      if (byId) return byId;
    }

    return null;
  };

  // (a) Generic file fields first
  if (typeof doc.fileAttachmentId === "string" && doc.fileAttachmentId.trim()) {
    const found = findByAttachmentId(doc.fileAttachmentId, doc.fileName);
    if (found) return found;
  }
  if (typeof doc.fileUrl === "string" && doc.fileUrl.trim()) {
    const found = findByAttachmentUrl(doc.fileUrl, doc.fileName);
    if (found) return found;
  }

  // (b) PDF attachment fields
  if (typeof doc.pdfAttachmentId === "string" && doc.pdfAttachmentId.trim()) {
    const found = findByAttachmentId(doc.pdfAttachmentId, doc.pdfFileName);
    if (found) return found;
  }
  if (typeof doc.pdfUrl === "string" && doc.pdfUrl.trim()) {
    const found = findByAttachmentUrl(doc.pdfUrl, doc.pdfFileName);
    if (found) return found;
  }

  // (c) Direct filename fallback inside attachments/
  for (const rawName of [doc.fileName, doc.pdfFileName]) {
    if (typeof rawName === "string" && rawName.trim()) {
      const base = path.basename(rawName.trim());
      if (base && base !== "." && base !== "..") {
        const direct = validateAttachmentCandidate(path.join(realAttDir, base), realAttDir);
        if (direct) return direct;
      }
    }
  }

  return null;
}

const PYTHON_LIST_ZIP_SCRIPT = `
import json, sys, zipfile
zip_path = sys.argv[1]
with zipfile.ZipFile(zip_path, "r") as zf:
    out = []
    for info in zf.infolist():
        p = info.filename
        if not p:
            continue
        parts = [seg for seg in p.replace("\\\\", "/").split("/") if seg]
        if not parts:
            continue
        if "__MACOSX" in parts or parts[-1] == ".DS_Store":
            continue
        is_dir = info.is_dir() or p.endswith("/")
        name = parts[-1]
        y, m, d, hh, mm, ss = info.date_time
        modified = f"{y:04d}-{m:02d}-{d:02d}T{hh:02d}:{mm:02d}:{ss:02d}Z"
        out.append({
            "path": p,
            "name": name,
            "isDir": bool(is_dir),
            "size": int(info.file_size),
            "compressedSize": int(info.compress_size),
            "modifiedAt": modified,
        })
    sys.stdout.write(json.dumps(out, ensure_ascii=False))
`.trim();

const PYTHON_READ_ZIP_ENTRY_SCRIPT = `
import sys, zipfile
zip_path = sys.argv[1]
entry_path = sys.argv[2]
max_bytes = int(sys.argv[3])
with zipfile.ZipFile(zip_path, "r") as zf:
    try:
        info = zf.getinfo(entry_path)
    except KeyError:
        sys.stderr.write("ENTRY_NOT_FOUND")
        sys.exit(2)
    if info.is_dir() or info.filename.endswith("/"):
        sys.stderr.write("ENTRY_IS_DIR")
        sys.exit(3)
    if info.file_size > max_bytes:
        sys.stderr.write("ENTRY_TOO_LARGE")
        sys.exit(4)
    with zf.open(info, "r") as fh:
        data = fh.read(max_bytes + 1)
    if len(data) > max_bytes:
        sys.stderr.write("ENTRY_TOO_LARGE")
        sys.exit(4)
    sys.stdout.buffer.write(data)
`.trim();

function mapPythonReadError(err: unknown, entryPath: string, maxBytes: number): never {
  const errObj = err as { code?: number | string; stderr?: Buffer | string; message?: string };
  const stderr =
    typeof errObj?.stderr === "string"
      ? errObj.stderr.trim()
      : Buffer.isBuffer(errObj?.stderr)
        ? errObj.stderr.toString("utf8").trim()
        : "";
  if (stderr.includes("ENTRY_NOT_FOUND") || errObj?.code === 2) {
    throw new ArchiveViewerError(`Archive entry not found: ${entryPath}`, 404, "ENTRY_NOT_FOUND");
  }
  if (stderr.includes("ENTRY_IS_DIR") || errObj?.code === 3) {
    throw new ArchiveViewerError(`Archive entry is a directory: ${entryPath}`, 400, "ENTRY_IS_DIR");
  }
  if (stderr.includes("ENTRY_TOO_LARGE") || errObj?.code === 4) {
    throw new ArchiveViewerError(
      `Archive entry exceeds max size (${maxBytes} bytes): ${entryPath}`,
      413,
      "ENTRY_TOO_LARGE",
    );
  }
  throw new ArchiveViewerError(
    `Failed to read zip entry "${entryPath}": ${stderr || errObj?.message || String(err)}`,
    400,
    "ARCHIVE_READ_FAILED",
  );
}

function parseListZipOutput(raw: string): ZipArchiveEntry[] {
  const parsed = JSON.parse(raw) as ZipArchiveEntry[];
  if (!Array.isArray(parsed)) {
    throw new ArchiveViewerError("Invalid archive listing payload", 500, "ARCHIVE_LIST_FAILED");
  }
  return parsed;
}

export async function listZipEntries(zipPath: string): Promise<ZipArchiveEntry[]> {
  try {
    const { stdout } = await execFileAsync("python3", ["-c", PYTHON_LIST_ZIP_SCRIPT, zipPath], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: PYTHON_TIMEOUT_MS,
    });
    return parseListZipOutput(stdout);
  } catch (err) {
    if (err instanceof ArchiveViewerError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ArchiveViewerError(`Failed to inspect zip archive: ${msg}`, 400, "ARCHIVE_LIST_FAILED");
  }
}

export function listZipEntriesSync(zipPath: string): ZipArchiveEntry[] {
  try {
    const stdout = execFileSync("python3", ["-c", PYTHON_LIST_ZIP_SCRIPT, zipPath], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: PYTHON_TIMEOUT_MS,
    });
    return parseListZipOutput(stdout);
  } catch (err) {
    if (err instanceof ArchiveViewerError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ArchiveViewerError(`Failed to inspect zip archive: ${msg}`, 400, "ARCHIVE_LIST_FAILED");
  }
}

export async function readZipEntryBuffer(
  zipPath: string,
  entryPath: string,
  maxBytes = DEFAULT_MAX_ARCHIVE_ENTRY_BYTES,
): Promise<ZipEntryBufferResult> {
  const validatedPath = validateZipEntryPath(entryPath);
  const boundedMax = Math.max(1, Math.floor(maxBytes));
  try {
    const { stdout } = await execFileAsync(
      "python3",
      ["-c", PYTHON_READ_ZIP_ENTRY_SCRIPT, zipPath, validatedPath, String(boundedMax)],
      {
        encoding: "buffer",
        maxBuffer: boundedMax + 1024 * 1024,
        timeout: PYTHON_TIMEOUT_MS,
      },
    );
    const buffer = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
    const fileName = path.basename(validatedPath);
    return {
      buffer,
      mime: inferMimeTypeFromPath(validatedPath),
      size: buffer.length,
      fileName,
      entryPath: validatedPath,
    };
  } catch (err) {
    if (err instanceof ArchiveViewerError) throw err;
    mapPythonReadError(err, validatedPath, boundedMax);
  }
}

export function readZipEntryBufferSync(
  zipPath: string,
  entryPath: string,
  maxBytes = DEFAULT_MAX_ARCHIVE_ENTRY_BYTES,
): ZipEntryBufferResult {
  const validatedPath = validateZipEntryPath(entryPath);
  const boundedMax = Math.max(1, Math.floor(maxBytes));
  try {
    const stdout = execFileSync(
      "python3",
      ["-c", PYTHON_READ_ZIP_ENTRY_SCRIPT, zipPath, validatedPath, String(boundedMax)],
      {
        maxBuffer: boundedMax + 1024 * 1024,
        timeout: PYTHON_TIMEOUT_MS,
      },
    );
    const buffer = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
    const fileName = path.basename(validatedPath);
    return {
      buffer,
      mime: inferMimeTypeFromPath(validatedPath),
      size: buffer.length,
      fileName,
      entryPath: validatedPath,
    };
  } catch (err) {
    if (err instanceof ArchiveViewerError) throw err;
    mapPythonReadError(err, validatedPath, boundedMax);
  }
}
