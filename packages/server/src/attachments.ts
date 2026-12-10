import crypto from "node:crypto";
import fs from "node:fs";
import { inertFileHeaders, realFileInside } from "./file-center-guards.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { ChatAttachment } from "@3pace/shared";
import type { ThreePaceStore } from "./db.ts";

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".json",
  ".csv",
  ".yaml",
  ".yml",
  ".toml",
  ".html",
  ".css",
  ".sql",
  ".sh",
  ".log",
  ".xml",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const INLINE_AVATAR_PREFIX_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;
const INLINE_AVATAR_MIN_LEN = 2048;

export function externalizeInlineAvatar(dataDir: string, rawUrl: string): string;
export function externalizeInlineAvatar(dataDir: string, rawUrl: string | null): string | null;
export function externalizeInlineAvatar(dataDir: string, rawUrl: string | undefined): string | undefined;
export function externalizeInlineAvatar(
  dataDir: string,
  rawUrl: string | null | undefined,
): string | null | undefined;
export function externalizeInlineAvatar(
  dataDir: string,
  rawUrl: string | null | undefined,
): string | null | undefined {
  if (typeof rawUrl !== "string" || rawUrl.length <= INLINE_AVATAR_MIN_LEN) {
    return rawUrl;
  }
  const match = INLINE_AVATAR_PREFIX_RE.exec(rawUrl);
  if (!match) {
    return rawUrl;
  }
  const rawExt = match[1]!.toLowerCase();
  const ext = rawExt === "jpeg" ? "jpg" : rawExt;
  const b64 = rawUrl.slice(match[0].length);
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0) {
    return rawUrl;
  }

  const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
  const filename = `avatar-${hash}.${ext}`;
  const dir = path.join(dataDir, "attachments");
  const targetPath = path.join(dir, filename);

  if (!fs.existsSync(targetPath)) {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(dir, `${filename}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
    try {
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      if (!fs.existsSync(targetPath)) {
        throw err;
      }
    }
  }

  return `/api/attachments/${filename}`;
}

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || "attachment").replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_");
  return base.slice(0, 96) || "attachment";
}

export function saveUploadedAttachment(
  store: ThreePaceStore,
  body: Record<string, unknown>,
  opts?: {
    /** Called with the destination path BEFORE any byte is written, so callers can undo partial writes. */
    onTargetPath?: (localPath: string) => void;
  },
): { ok: true; attachment: ChatAttachment } {
  const rawName = String(body.name ?? "attachment");
  const safeName = sanitizeFilename(rawName);
  const ext = path.extname(safeName).toLowerCase();
  const mimeType =
    typeof body.mimeType === "string" && body.mimeType.trim()
      ? body.mimeType.trim()
      : MIME_BY_EXT[ext] ?? "application/octet-stream";

  const id = `att_${crypto.randomBytes(6).toString("hex")}`;
  const dir = path.join(store.dataDir, "attachments");
  fs.mkdirSync(dir, { recursive: true });
  const storedFile = `${id}-${safeName}`;
  const localPath = path.join(dir, storedFile);

  const sourcePath = typeof body.sourcePath === "string" ? body.sourcePath.trim() : "";
  const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
  opts?.onTargetPath?.(localPath);

  if (sourcePath && fs.existsSync(sourcePath) && fs.statSync(sourcePath).isFile()) {
    fs.copyFileSync(sourcePath, localPath);
  } else if (dataBase64) {
    const cleanB64 = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
    fs.writeFileSync(localPath, Buffer.from(cleanB64, "base64"));
  } else {
    throw new Error("Missing attachment file content (sourcePath or dataBase64)");
  }

  const stat = fs.statSync(localPath);
  const isImage = mimeType.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(safeName);
  const kind: "image" | "file" = isImage ? "image" : "file";

  let textPreview: string | undefined;
  if (kind === "file" && (TEXT_EXTENSIONS.has(ext) || mimeType.startsWith("text/")) && stat.size <= 2 * 1024 * 1024) {
    try {
      textPreview = fs.readFileSync(localPath, "utf8").slice(0, 8000);
    } catch {
      // ignore binary decode failure
    }
  }

  const attachment: ChatAttachment = {
    id,
    name: rawName,
    mimeType,
    sizeBytes: stat.size,
    kind,
    url: `/api/attachments/${encodeURIComponent(id)}/${encodeURIComponent(safeName)}`,
    localPath,
    ...(textPreview ? { textPreview } : {}),
  };

  return { ok: true, attachment };
}

function buildAttachmentDisposition(rawName: string): string {
  const cleanName = path.basename(rawName || "download").replace(/[\r\n\0]+/g, " ").trim() || "download";
  const asciiFallback = cleanName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "download";
  const encodedName = encodeURIComponent(cleanName);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;
}

function streamAttachmentFile(
  fullPath: string,
  contentType: string,
  stat: fs.Stats,
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { download?: boolean; downloadName?: string },
): void {
  const fallbackName = path.basename(fullPath).replace(/^att_[A-Za-z0-9_-]+?-/, "");
  const displayName = (opts?.downloadName && path.basename(opts.downloadName).trim()) || fallbackName;
  const disposition = opts?.download ? buildAttachmentDisposition(displayName) : undefined;
  const inert = inertFileHeaders(contentType, displayName, disposition);
  const isHead = (req.method || "GET").toUpperCase() === "HEAD";
  const rangeHeader = typeof req.headers.range === "string" ? req.headers.range.trim() : "";

  if (rangeHeader && stat.size > 0) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
    if (match) {
      const startStr = match[1] ?? "";
      const endStr = match[2] ?? "";
      let start = startStr ? Number.parseInt(startStr, 10) : 0;
      let end = endStr ? Number.parseInt(endStr, 10) : stat.size - 1;

      if (!startStr && endStr) {
        // Suffix byte range: bytes=-N
        const suffixLen = Number.parseInt(endStr, 10);
        start = Math.max(0, stat.size - suffixLen);
        end = stat.size - 1;
      }

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end < start ||
        start >= stat.size
      ) {
        res.writeHead(416, {
          "Content-Range": `bytes */${stat.size}`,
          "Accept-Ranges": "bytes",
          ...inert,
        });
        res.end();
        return;
      }

      end = Math.min(end, stat.size - 1);
      const chunkLength = end - start + 1;
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": String(chunkLength),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
        ...inert,
      });
      if (isHead) {
        res.end();
      } else {
        fs.createReadStream(fullPath, { start, end }).pipe(res);
      }
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(stat.size),
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=86400",
    ...inert,
  });
  if (isHead) {
    res.end();
  } else {
    fs.createReadStream(fullPath).pipe(res);
  }
}

/**
 * THE attachment-id resolution (download authorization and the file read both use it): only a canonical id
 * (`[A-Za-z0-9_-]+`, never "cleaned") maps to `<attachments>/<id>-<name>`, inside the attachments dir.
 */
export function resolveAttachmentById(dataDir: string, id: string): { storedName: string; fullPath: string } | null {
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const dir = path.resolve(dataDir, "attachments");
  let match: string | undefined;
  try {
    match = fs.readdirSync(dir).find((f) => f.startsWith(`${id}-`));
  } catch {
    return null;
  }
  if (!match) return null;
  const fullPath = path.resolve(dir, match);
  if (!fullPath.startsWith(dir + path.sep) || !fs.existsSync(fullPath)) return null;
  return { storedName: match, fullPath };
}

/**
 * Stored file name (`<attId>-<name>`) the `/api/attachments/:attId/:filename` route serves, or null. Delegates to
 * THE canonical resolution (`resolveAttachmentById`): a non-canonical id is never "cleaned" into another id.
 */
export function resolveStoredAttachmentName(store: ThreePaceStore, id: string): string | null {
  return resolveAttachmentById(store.dataDir, id)?.storedName ?? null;
}

export function serveAttachmentFile(
  store: ThreePaceStore,
  id: string,
  filename: string,
  req: IncomingMessage,
  res: ServerResponse,
  /** the route's already-authorized resolution of `id` (must come from `resolveAttachmentById`) */
  resolved?: { storedName: string; fullPath: string } | null,
  opts?: { download?: boolean },
): boolean {
  const hit = resolved === undefined ? resolveAttachmentById(store.dataDir, id) : resolved;
  if (!hit) return false;
  const match = hit.storedName;
  // real-path containment: a symlink planted in the attachments directory never serves bytes from elsewhere
  const fullPath = realFileInside(path.resolve(store.dataDir, "attachments"), hit.fullPath);
  if (!fullPath) return false;

  const ext = path.extname(match).toLowerCase() || path.extname(filename).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const stat = fs.statSync(fullPath);

  streamAttachmentFile(fullPath, contentType, stat, req, res, { download: opts?.download, downloadName: filename });
  return true;
}

export function serveDirectAttachmentFile(
  store: ThreePaceStore,
  filename: string,
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { download?: boolean },
): boolean {
  const cleaned = path.basename(filename || "");
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned !== filename || cleaned.includes("\0")) {
    return false;
  }
  const dir = path.resolve(store.dataDir, "attachments");
  if (!fs.existsSync(dir)) return false;

  const fullPath = path.resolve(dir, cleaned);
  if (!fullPath.startsWith(dir + path.sep) || !fs.existsSync(fullPath)) return false;

  let realDir: string;
  let realFullPath: string;
  try {
    realDir = fs.realpathSync(dir);
    realFullPath = fs.realpathSync(fullPath);
  } catch {
    return false;
  }
  if (!realFullPath.startsWith(realDir + path.sep)) return false;

  const stat = fs.statSync(realFullPath);
  if (!stat.isFile()) return false;

  const ext = path.extname(cleaned).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";

  streamAttachmentFile(realFullPath, contentType, stat, req, res, { download: opts?.download, downloadName: cleaned });
  return true;
}
