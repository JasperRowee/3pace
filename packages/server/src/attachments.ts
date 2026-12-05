import crypto from "node:crypto";
import fs from "node:fs";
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

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || "attachment").replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_");
  return base.slice(0, 96) || "attachment";
}

export function saveUploadedAttachment(
  store: ThreePaceStore,
  body: Record<string, unknown>,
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

function streamAttachmentFile(
  fullPath: string,
  contentType: string,
  stat: fs.Stats,
  req: IncomingMessage,
  res: ServerResponse,
): void {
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
  });
  if (isHead) {
    res.end();
  } else {
    fs.createReadStream(fullPath).pipe(res);
  }
}

export function serveAttachmentFile(
  store: ThreePaceStore,
  id: string,
  filename: string,
  req: IncomingMessage,
  res: ServerResponse,
): boolean {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return false;
  const dir = path.resolve(store.dataDir, "attachments");
  if (!fs.existsSync(dir)) return false;

  const prefix = `${safeId}-`;
  const match = fs.readdirSync(dir).find((f) => f.startsWith(prefix));
  if (!match) return false;

  const fullPath = path.resolve(dir, match);
  if (!fullPath.startsWith(dir) || !fs.existsSync(fullPath)) return false;

  const ext = path.extname(filename || match).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const stat = fs.statSync(fullPath);

  streamAttachmentFile(fullPath, contentType, stat, req, res);
  return true;
}

export function serveDirectAttachmentFile(
  store: ThreePaceStore,
  filename: string,
  req: IncomingMessage,
  res: ServerResponse,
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

  streamAttachmentFile(realFullPath, contentType, stat, req, res);
  return true;
}
