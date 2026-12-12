import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import type { postThreadMessage } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import {
  attachmentRefFor,
  authorizeAttachmentRead,
  inertFileHeaders,
  requireTrustedActor,
  requireTrustedReader,
  resolveAttachmentFileOnDisk,
} from "../file-center-guards.ts";
import { assertNotProtectedAppBundle } from "../fs-ops.ts";
import { isLegacyWorkbenchPath, legacyBlockedPayload } from "../legacy-paths.ts";
import type { P2pSyncCoordinator } from "../p2p/sync.ts";
import { resolveDocAttachmentFilePath } from "../runtime/archive-viewer.ts";
import { convertOfficeFileToHtml } from "../runtime/office-preview.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { extractSheetDataFromDoc } from "../runtime/xlsx-codec.ts";
import { isSensitivePathSegment } from "../sensitive-paths.ts";
import {
  projectSheetWriteGate,
  requestBotWriteApproval,
  resolveRequestActor,
  type VaultActor,
} from "../vault/doc-access.ts";
import { sendJson } from "./http.ts";

/**
 * Sender of an HTTP-posted message, derived ONLY from the authenticated request: the local / paired owner is
 * `me`; an untrusted caller is attributed to its untrusted id. Body `senderUserId` / `senderName` are ignored
 * (P2P messages are attributed by the transport-verified peer in the P2P path, not here).
 */
export function messageSenderForRequest(
  snap: { me: { id: string; name?: string } },
  actor: Pick<VaultActor, "id" | "isLocal" | "untrusted">,
): { senderUserId: string; senderName: string } {
  if (!actor.untrusted && actor.isLocal) return { senderUserId: snap.me.id, senderName: snap.me.name ?? "" };
  return { senderUserId: actor.id, senderName: actor.untrusted ? "未配对设备" : actor.id };
}

/** Capsule read authority of an HTTP-posted message: the authenticated sender only (never a body claim). */
export function capsuleReadersForRequest(
  snap: { me: { id: string; name?: string } },
  actor: Pick<VaultActor, "id" | "isLocal" | "untrusted">,
  _body?: Record<string, unknown>,
): string[] {
  return [messageSenderForRequest(snap, actor).senderUserId];
}

/** Message body + exec options for the HTTP route: sender and capsule readers come from the request identity. */
export function authenticatedMessagePost(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remoteAccess: RemoteAccessConfig,
  body: Record<string, unknown>,
): { body: Parameters<typeof postThreadMessage>[2]; readers: string[] } {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remoteAccess);
  const sender = messageSenderForRequest(snap, actor);
  return { body: { ...normalizeMessagePostBody(body), ...sender }, readers: [sender.senderUserId] };
}

export function normalizeMessagePostBody(body: Record<string, unknown>): Parameters<typeof postThreadMessage>[2] {
  const rawReplyToId = body.replyToId ?? body.replyToMessageId;
  const replyToId =
    typeof rawReplyToId === "string" && rawReplyToId.trim().length > 0
      ? rawReplyToId.trim()
      : null;
  const clientMsgId =
    typeof body.clientMsgId === "string" && body.clientMsgId.trim()
      ? body.clientMsgId.trim()
      : undefined;
  const permissionMode =
    body.permissionMode === "discuss" ||
    body.permissionMode === "review_each" ||
    body.permissionMode === "default" ||
    body.permissionMode === "approval" ||
    body.permissionMode === "full_auto"
      ? body.permissionMode
      : undefined;
  const reuseMessageId =
    typeof body.reuseMessageId === "string" && body.reuseMessageId.trim()
      ? body.reuseMessageId.trim()
      : undefined;
  const resumeMode =
    body.resumeMode === "foreground" || body.resumeMode === "background"
      ? body.resumeMode
      : undefined;
  return {
    ...(body as unknown as Parameters<typeof postThreadMessage>[2]),
    replyToId,
    clientMsgId,
    permissionMode,
    ...(reuseMessageId ? { reuseMessageId } : {}),
    ...(resumeMode ? { resumeMode } : {}),
  };
}

export function isThreadRemovedByPeer(store: ThreePaceStore, threadId: string): boolean {
  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return false;
  if (thread.kind === "friend_dm") {
    const friend = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === threadId);
    return friend?.removedByPeer === true;
  }
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
    return group?.removedByPeer === true;
  }
  return false;
}

export function pathDirname(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx <= 0 ? "/" : p.slice(0, idx);
}

export const FILE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".rs": "text/plain; charset=utf-8",
  ".go": "text/plain; charset=utf-8",
  ".java": "text/plain; charset=utf-8",
  ".c": "text/plain; charset=utf-8",
  ".cpp": "text/plain; charset=utf-8",
  ".h": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".env": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function inferContentTypeFromName(filename: string, fallbackMime?: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext && FILE_MIME_BY_EXT[ext]) return FILE_MIME_BY_EXT[ext]!;
  if (fallbackMime && fallbackMime.trim() && fallbackMime !== "application/octet-stream") {
    return fallbackMime.trim();
  }
  return "application/octet-stream";
}

export function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function getUserCommonFileRoots(): string[] {
  const home = os.homedir();
  const roots = new Set<string>();
  for (const folder of ["Downloads", "Desktop", "Documents"]) {
    const resolved = path.resolve(path.join(home, folder));
    roots.add(resolved);
    if (fs.existsSync(resolved)) {
      try {
        roots.add(fs.realpathSync(resolved));
      } catch {
        // ignore
      }
    }
  }
  return Array.from(roots);
}

export function getAllowedFileRoots(store: ThreePaceStore, options?: { includeUserCommonDirs?: boolean }): string[] {
  const roots = new Set<string>();
  const addRoot = (raw: string | undefined) => {
    if (!raw || !raw.trim()) return;
    const resolved = path.resolve(raw);
    roots.add(resolved);
    if (fs.existsSync(resolved)) {
      try {
        roots.add(fs.realpathSync(resolved));
      } catch {
        // ignore
      }
    }
  };
  addRoot(store.dataDir);
  // Track 0 G1/G2: ~/.harness3/workbench is sealed — never an allowed root, even via an old mounted folder.
  const snap = store.getSnapshot();
  for (const folder of snap.mountedFolders) {
    if (isLegacyWorkbenchPath(folder.rootPath)) continue;
    addRoot(folder.rootPath);
  }
  if (options?.includeUserCommonDirs) {
    for (const commonRoot of getUserCommonFileRoots()) {
      roots.add(commonRoot);
    }
  }
  return Array.from(roots);
}

export function findMatchingRoot(targetPath: string, allowedRoots: string[]): string | null {
  const normalized = path.resolve(targetPath);
  let best: string | null = null;
  for (const root of allowedRoots) {
    if (normalized === root || normalized.startsWith(root + path.sep)) {
      if (!best || root.length > best.length) {
        best = root;
      }
    }
  }
  return best;
}

export function isPathInsideAnyRoot(targetPath: string, allowedRoots: string[]): boolean {
  return findMatchingRoot(targetPath, allowedRoots) !== null;
}

export function isBlockedSensitiveFilePath(
  targetPath: string,
  matchedRoot: string,
  isUserCommonRoot: boolean,
): boolean {
  const rel = path.relative(matchedRoot, path.resolve(targetPath));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return true;
  const segments = rel.split(path.sep).filter(Boolean);
  for (const seg of segments) {
    if (isSensitivePathSegment(seg)) {
      return true;
    }
    if (isUserCommonRoot && seg.startsWith(".")) {
      return true;
    }
  }
  return false;
}

export function lookupAttachmentInStore(
  store: ThreePaceStore,
  attachmentId: string,
): { localPath: string; name: string; mimeType?: string } | null {
  const snap = store.getSnapshot();
  for (const messages of Object.values(snap.messagesByThread)) {
    for (const m of messages) {
      for (const att of m.attachments ?? []) {
        if (att.id === attachmentId && att.localPath) {
          return { localPath: att.localPath, name: att.name, mimeType: att.mimeType };
        }
      }
    }
  }
  const safeId = attachmentId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return null;
  const attDir = path.resolve(store.dataDir, "attachments");
  if (!fs.existsSync(attDir)) return null;
  const prefix = `${safeId}-`;
  const match = fs.readdirSync(attDir).find((f) => f.startsWith(prefix));
  if (!match) return null;
  return {
    localPath: path.resolve(attDir, match),
    name: match.slice(prefix.length) || match,
  };
}

export type SafeFileResolution =
  | {
      ok: true;
      realPath: string;
      displayName: string;
      mimeHint?: string;
      attachmentId?: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

export function resolveSafeFileTarget(
  store: ThreePaceStore,
  input: { reqPath?: string; attachmentId?: string; includeUserCommonDirs?: boolean },
): SafeFileResolution {
  const allowedRoots = getAllowedFileRoots(store, { includeUserCommonDirs: input.includeUserCommonDirs });
  const userCommonRootSet = input.includeUserCommonDirs ? new Set(getUserCommonFileRoots()) : null;
  const attachmentId = (input.attachmentId ?? "").trim();
  const reqPath = (input.reqPath ?? "").trim();

  if (!attachmentId && !reqPath) {
    return { ok: false, status: 400, error: "Missing path or attachmentId" };
  }

  let candidatePath = "";
  let displayName = "";
  let mimeHint: string | undefined;

  if (attachmentId) {
    const found = lookupAttachmentInStore(store, attachmentId);
    // not referenced by a stored message (e.g. a legacy `<attId>/<filename>` upload): same on-disk layouts as the
    // path-based lookup, so id / absolute / relative forms resolve to the same file and the same authorization
    const onDisk = found ? null : resolveAttachmentFileOnDisk(store.dataDir, attachmentId);
    if (!found && !onDisk) {
      return { ok: false, status: 404, error: "Attachment not found" };
    }
    candidatePath = found ? found.localPath : onDisk!.realPath;
    displayName = found ? found.name : onDisk!.name;
    mimeHint = found?.mimeType;
  } else if (path.isAbsolute(reqPath)) {
    candidatePath = path.resolve(reqPath);
    displayName = path.basename(candidatePath);
  } else {
    // Relative path: try store.dataDir first, then mounted folders
    const searchBases = [
      path.resolve(store.dataDir),
      ...store.getSnapshot().mountedFolders.map((f) => path.resolve(f.rootPath)),
    ];
    let insideCandidate = "";
    let existingCandidate = "";
    for (const base of searchBases) {
      const resolved = path.resolve(base, reqPath);
      if (resolved === base || resolved.startsWith(base + path.sep)) {
        if (!insideCandidate) insideCandidate = resolved;
        if (fs.existsSync(resolved)) {
          existingCandidate = resolved;
          break;
        }
      }
    }
    if (!existingCandidate && !insideCandidate) {
      return { ok: false, status: 403, error: "Forbidden: path escapes allowed roots" };
    }
    candidatePath = existingCandidate || insideCandidate;
    displayName = path.basename(candidatePath);
  }

  if (isLegacyWorkbenchPath(candidatePath)) {
    return { ok: false, status: 410, error: `LEGACY_WORKBENCH_BLOCKED: ${legacyBlockedPayload().message}` };
  }

  if (!fs.existsSync(candidatePath)) {
    const matchedCandidateRoot = findMatchingRoot(candidatePath, allowedRoots);
    if (!matchedCandidateRoot) {
      return { ok: false, status: 403, error: "Forbidden: path is outside allowed roots" };
    }
    if (
      isBlockedSensitiveFilePath(
        candidatePath,
        matchedCandidateRoot,
        Boolean(userCommonRootSet?.has(matchedCandidateRoot)),
      )
    ) {
      return { ok: false, status: 403, error: "Forbidden: access to sensitive path is blocked" };
    }
    return { ok: false, status: 404, error: "File not found" };
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(candidatePath);
  } catch {
    return { ok: false, status: 404, error: "File not found" };
  }

  const matchedRealRoot = findMatchingRoot(realPath, allowedRoots);
  if (!matchedRealRoot) {
    return { ok: false, status: 403, error: "Forbidden: path is outside allowed roots" };
  }

  const isUserCommonRoot = Boolean(userCommonRootSet?.has(matchedRealRoot));
  if (isBlockedSensitiveFilePath(realPath, matchedRealRoot, isUserCommonRoot)) {
    return { ok: false, status: 403, error: "Forbidden: access to sensitive path is blocked" };
  }

  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    return { ok: false, status: 400, error: "Target is not a regular file" };
  }

  return {
    ok: true,
    realPath,
    displayName: displayName || path.basename(realPath),
    mimeHint,
    attachmentId: attachmentId || undefined,
  };
}

export async function handleGetPreviewHtml(
  store: ThreePaceStore,
  url: URL,
  res: ServerResponse,
  authorize?: ResolvedFileGate,
): Promise<void> {
  const attachmentId = url.searchParams.get("attachmentId")?.trim() || undefined;
  const docId = url.searchParams.get("docId")?.trim() || undefined;
  const reqPath = url.searchParams.get("path")?.trim() || undefined;

  if (!attachmentId && !docId && !reqPath) {
    sendJson(res, 400, { ok: false, error: "attachmentId or docId is required" });
    return;
  }

  let resolvedPath = "";
  let displayName = "";

  if (docId) {
    const snap = store.getSnapshotReadOnly();
    const doc = snap.docs.find((d) => d.id === docId);
    if (!doc) {
      sendJson(res, 404, { ok: false, error: `Document not found: ${docId}` });
      return;
    }

    const docAttId = (doc.fileAttachmentId || doc.pdfAttachmentId || "").trim() || undefined;
    const diskPathFromDoc = resolveDocAttachmentFilePath(store.dataDir, doc);
    const artifactForDoc = !diskPathFromDoc
      ? snap.artifacts.find((a) => a.docId === docId && a.localFilePath)
      : undefined;

    const candidatePath = diskPathFromDoc || artifactForDoc?.localFilePath || undefined;
    if (!docAttId && !candidatePath) {
      sendJson(res, 404, { ok: false, error: "Document has no previewable file on disk" });
      return;
    }

    const safe = resolveSafeFileTarget(store, {
      attachmentId: candidatePath ? undefined : docAttId,
      reqPath: candidatePath,
      includeUserCommonDirs: false,
    });
    if (!safe.ok) {
      sendJson(res, safe.status, { ok: false, error: safe.error });
      return;
    }
    resolvedPath = safe.realPath;
    displayName = doc.fileName || doc.pdfFileName || doc.title || safe.displayName;
  } else {
    const safe = resolveSafeFileTarget(store, {
      attachmentId,
      reqPath,
      includeUserCommonDirs: false,
    });
    if (!safe.ok) {
      sendJson(res, safe.status, { ok: false, error: safe.error });
      return;
    }
    if (authorize) {
      const gate = authorize(safe);
      if (!gate.ok) {
        sendJson(res, gate.status, gate.payload);
        return;
      }
    }
    resolvedPath = safe.realPath;
    displayName = safe.displayName;
  }

  const converted = await convertOfficeFileToHtml(resolvedPath, displayName);
  if (!converted.ok) {
    sendJson(res, converted.status, { ok: false, error: converted.error });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    html: converted.html,
    title: converted.title,
    ext: converted.ext,
  });
}

/** ACL for a file target AFTER it was resolved to its real path (the same path that will be streamed). */
export type ResolvedFileGate = (target: { realPath: string; attachmentId?: string; peerProxy?: boolean }) => { ok: true } | { ok: false; status: number; payload: unknown };

/**
 * Byte-serving routes (attachments, /api/files/raw): an approval-card denial (status 200, card + needsYou in the body —
 * never a silent refusal) is sent as 403 so a browser / <img> / pdf.js never treats the JSON as the file.
 */
export function byteReadDenialStatus(status: number): number {
  return status === 200 ? 403 : status;
}

/**
 * Attachment / doc ACL on a resolved real path: an attachment named by id, or any path whose REAL location is inside
 * the attachments directory (absolute, relative, `..`, symlinked), is checked against the docs it backs.
 */
export function authorizeResolvedFile(
  ctx: Parameters<typeof requireTrustedActor>[0],
  dataDir: string,
  target: { realPath: string; attachmentId?: string; peerProxy?: boolean },
): { ok: true } | { ok: false; status: number; payload: unknown } {
  if (target.peerProxy) {
    // a peer's file (cache hit or remote fetch) is read on behalf of the caller: same trusted reader + bot policy
    const gate = requireTrustedReader(ctx, path.basename(target.realPath) || "文件");
    return gate.ok ? { ok: true } : { ok: false, status: gate.status, payload: gate.payload };
  }
  const byPath = attachmentRefFor(dataDir, { path: target.realPath });
  const ref = byPath ?? (target.attachmentId ? { attId: target.attachmentId } : null);
  // doc-bound attachments: doc ACL (which includes the bot policy); everything else: trusted reader + bot policy
  const gate = ref ? authorizeAttachmentRead(ctx, ref) : requireTrustedReader(ctx, path.basename(target.realPath));
  if (!gate.ok) return { ok: false, status: gate.status, payload: gate.payload };
  if (byPath && target.attachmentId) {
    const second = authorizeAttachmentRead(ctx, { attId: target.attachmentId });
    if (!second.ok) return { ok: false, status: second.status, payload: second.payload };
  }
  return { ok: true };
}

export async function handleGetRawFile(
  store: ThreePaceStore,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
  p2pSync?: P2pSyncCoordinator,
  /** Track 9: attachment / doc ACL on the resolved target (also the P2P proxy branch) */
  authorize?: ResolvedFileGate,
  /** Track 1 / 7: export-artifact source re-check on the final real path BEFORE the file is opened (GET / HEAD / Range) */
  authorizeTarget?: (realPath: string) => { ok: true } | { ok: false; status: number; body: Record<string, unknown> },
): Promise<void> {
  const reqPath = url.searchParams.get("path") ?? undefined;
  const attachmentId = url.searchParams.get("attachmentId") ?? undefined;
  const peerNodeId = url.searchParams.get("peerNodeId")?.trim() || undefined;
  const messageId = url.searchParams.get("messageId")?.trim() || undefined;
  const download = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";

  // Cross-peer P2P file proxy (with local peer-cache support for offline viewing)
  if (peerNodeId && reqPath && messageId && p2pSync) {
    // authorize BEFORE the peer cache is opened or a remote request is made
    if (authorize) {
      const gate = authorize({ realPath: reqPath, peerProxy: true });
      if (!gate.ok) {
        sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        return;
      }
    }
    const fetched = await p2pSync.fetchPeerMessageFile(peerNodeId, {
      filePath: reqPath,
      messageId,
    });
    if (!fetched.ok || !fetched.buffer) {
      const status = fetched.error?.includes("Forbidden") || fetched.error?.includes("Unauthorized") ? 403 : 404;
      sendJson(res, status, { ok: false, error: fetched.error ?? "Peer file not found" });
      return;
    }
    const displayName = fetched.fileName || path.basename(reqPath) || "file";
    const contentType = fetched.mimeType || inferContentTypeFromName(displayName);
    const disposition = download ? "attachment" : "inline";
    const asciiFallback = displayName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    const encodedName = encodeURIComponent(displayName).replace(
      /['()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const contentDisposition = `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(fetched.buffer.byteLength),
      "Cache-Control": "private, max-age=300",
      ...inertFileHeaders(contentType, displayName, contentDisposition),
    });
    if ((req.method || "GET").toUpperCase() === "HEAD") {
      res.end();
    } else {
      res.end(fetched.buffer);
    }
    return;
  }

  const resolved = resolveSafeFileTarget(store, { reqPath, attachmentId, includeUserCommonDirs: true });
  if (!resolved.ok) {
    sendJson(res, resolved.status, { ok: false, error: resolved.error });
    return;
  }
  if (authorize) {
    const gate = authorize(resolved);
    if (!gate.ok) {
      sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
      return;
    }
  }

  const { realPath, displayName, mimeHint } = resolved;
  if (authorizeTarget) {
    const gate = authorizeTarget(realPath);
    if (!gate.ok) {
      sendJson(res, gate.status, gate.body);
      return;
    }
  }
  const stat = fs.statSync(realPath);
  const contentType = inferContentTypeFromName(displayName, mimeHint);
  const disposition = download ? "attachment" : "inline";
  const asciiFallback = displayName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encodedName = encodeURIComponent(displayName).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const contentDisposition = `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;

  const rangeHeader = req.headers.range;
  if (rangeHeader && typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
    const [startStr, endStr] = rangeHeader.slice(6).split("-");
    const start = startStr ? Number.parseInt(startStr, 10) : 0;
    const end = endStr ? Math.min(Number.parseInt(endStr, 10), stat.size - 1) : stat.size - 1;
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < stat.size) {
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
        ...inertFileHeaders(contentType, displayName, contentDisposition),
      });
      if ((req.method || "GET").toUpperCase() === "HEAD") {
        res.end();
      } else {
        fs.createReadStream(realPath, { start, end }).pipe(res);
      }
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(stat.size),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
    ...inertFileHeaders(contentType, displayName, contentDisposition),
  });
  if ((req.method || "GET").toUpperCase() === "HEAD") {
    res.end();
  } else {
    fs.createReadStream(realPath).pipe(res);
  }
}

export function handleRenameFile(
  store: ThreePaceStore,
  body: Record<string, unknown>,
  res: ServerResponse,
): void {
  const rawNewName = typeof body.newName === "string" ? body.newName.trim() : "";
  if (
    !rawNewName ||
    rawNewName === "." ||
    rawNewName === ".." ||
    rawNewName.includes("..") ||
    rawNewName.includes("/") ||
    rawNewName.includes("\\") ||
    rawNewName.includes("\0") ||
    rawNewName.length > 200
  ) {
    sendJson(res, 400, { ok: false, error: "Invalid file name" });
    return;
  }

  const reqPath = typeof body.path === "string" ? body.path : undefined;
  if (reqPath) assertNotProtectedAppBundle(reqPath);
  const attachmentId = typeof body.attachmentId === "string" ? body.attachmentId : undefined;
  const resolved = resolveSafeFileTarget(store, { reqPath, attachmentId });
  if (!resolved.ok) {
    sendJson(res, resolved.status, { ok: false, error: resolved.error });
    return;
  }

  const oldPath = resolved.realPath;
  assertNotProtectedAppBundle(oldPath);
  const dir = path.dirname(oldPath);
  const attDirReal = safeRealpath(path.join(store.dataDir, "attachments"));
  const oldBase = path.basename(oldPath);
  const attPrefixMatch = oldBase.match(/^(att_[a-zA-Z0-9_-]+)-/);
  const isAttachmentFile =
    (dir === attDirReal || dir.startsWith(attDirReal + path.sep)) &&
    Boolean(resolved.attachmentId || attPrefixMatch);

  let diskNewName = rawNewName;
  let displayNewName = rawNewName;
  let matchedAttId = resolved.attachmentId || (attPrefixMatch ? attPrefixMatch[1] : undefined);

  if (isAttachmentFile && matchedAttId) {
    const prefix = `${matchedAttId}-`;
    if (rawNewName.startsWith(prefix)) {
      diskNewName = rawNewName;
      displayNewName = rawNewName.slice(prefix.length) || rawNewName;
    } else {
      diskNewName = `${prefix}${rawNewName}`;
      displayNewName = rawNewName;
    }
  }

  const newPath = path.resolve(dir, diskNewName);
  assertNotProtectedAppBundle(newPath);
  const allowedRoots = getAllowedFileRoots(store);
  if (!isPathInsideAnyRoot(newPath, allowedRoots)) {
    sendJson(res, 403, { ok: false, error: "Forbidden: target path is outside allowed roots" });
    return;
  }

  if (newPath !== oldPath && fs.existsSync(newPath)) {
    sendJson(res, 409, { ok: false, error: "Target file already exists" });
    return;
  }

  if (newPath !== oldPath) {
    fs.renameSync(oldPath, newPath);
  }

  const newMime = inferContentTypeFromName(displayNewName);
  let snapshotUpdated = false;
  store.mutate("attachment_renamed", (snap) => {
    for (const messages of Object.values(snap.messagesByThread)) {
      for (const m of messages) {
        if (!m.attachments || m.attachments.length === 0) continue;
        for (const att of m.attachments) {
          const attReal = att.localPath ? safeRealpath(att.localPath) : "";
          const isMatch =
            (matchedAttId && att.id === matchedAttId) ||
            (att.localPath && (att.localPath === oldPath || attReal === oldPath));
          if (isMatch) {
            att.name = displayNewName;
            att.localPath = newPath;
            if (att.url && att.url.startsWith("/api/attachments/")) {
              att.url = `/api/attachments/${encodeURIComponent(att.id)}/${encodeURIComponent(displayNewName)}`;
            }
            if (newMime !== "application/octet-stream") {
              att.mimeType = newMime.split(";")[0]!.trim();
            }
            snapshotUpdated = true;
          }
        }
      }
    }
  });

  sendJson(res, 200, {
    ok: true,
    oldPath,
    newPath,
    name: displayNewName,
    snapshotUpdated,
  });
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function docToCsvForExport(doc: DocItem, sheetIdx = 0): string {
  const extracted = extractSheetDataFromDoc(doc, sheetIdx);
  const lines: string[] = [];
  if (extracted.columns.length > 0) {
    lines.push(extracted.columns.map(escapeCsvCell).join(","));
  }
  for (const row of extracted.rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}`;
}

export function docToMarkdownForExport(doc: DocItem): string {
  if (doc.kind === "sheet" && Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    return doc.sheets
      .map((tab) => {
        const rows = tab.rows ?? [];
        if (rows.length === 0) return `## ${tab.title}\n`;
        const header = rows[0]!.map((c) => String(c?.raw ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "));
        const sep = header.map(() => "---");
        const body = rows.slice(1).map((r) =>
          header.map((_, idx) => String(r[idx]?.raw ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ")),
        );
        return [
          `## ${tab.title}`,
          `| ${header.join(" | ")} |`,
          `| ${sep.join(" | ")} |`,
          ...body.map((r) => `| ${r.join(" | ")} |`),
        ].join("\n");
      })
      .join("\n\n");
  }
  return doc.content ?? "";
}

/**
 * XLSX import = creating a sheet doc: the route-derived actor must be allowed to write sheets (a bot by its call
 * policy) and, inside a project, by that project's content policy (applies to everyone, like doc edits). The target
 * project / group must exist. Returns null when allowed, else the response (approval card, never a silent 403).
 */
export function authorizeSheetImport(
  store: ThreePaceStore,
  actor: VaultActor,
  projectId: string | null,
  groupId: string | null,
): { status: number; body: Record<string, unknown> } | null {
  const snap = store.getSnapshotReadOnly();
  const project = projectId ? snap.projects.find((p) => p.id === projectId) : undefined;
  if (projectId && !project) return { status: 404, body: { ok: false, code: "PROJECT_NOT_FOUND", error: `项目不存在：${projectId}` } };
  if (groupId && !snap.groups.some((g) => g.id === groupId && !g.removedByPeer)) {
    return { status: 404, body: { ok: false, code: "GROUP_NOT_FOUND", error: `群聊不存在：${groupId}` } };
  }
  const bot = actor.botId ? snap.bots.find((b) => b.id === actor.botId) : undefined;
  if (actor.botId && (!bot || bot.callPolicy?.allowDocAndSheetWrite === false)) {
    const reason = `${bot?.name ?? actor.botId} 未被授权写入表格，导入 XLSX 新建表格需要你确认。`;
    const approval = requestBotWriteApproval(store, actor as VaultActor & { botId: string }, "导入表格", reason, "sheet_import_xlsx");
    return { status: 200, body: { ...approval } };
  }
  if (project) {
    const refused = projectSheetWriteGate(store, actor, project);
    if (refused) return refused;
  }
  return null;
}
