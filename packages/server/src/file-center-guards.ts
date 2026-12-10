/**
 * Track 9 · file-center server guards (single place for the merge preconditions):
 *  - file bytes (attachments, zip listings / entries, mounted files, raw files) are served only to trusted
 *    callers — loopback, the paired phone, or a signed bot session; unpaired LAN callers get PAIRING_REQUIRED;
 *  - doc-bound bytes additionally pass the doc read rule (`evaluateDocAccess`);
 *  - mounted-file JSON reads are bounded and never expose credential paths, judged by real path;
 *  - upload-local copies only from allowed roots and, for a bot, only with its doc-write right; otherwise one
 *    ActionCard approval, spent inside the doc transaction;
 *  - batch delete authorizes every doc it changes (deleted, descendants, re-parented survivors) — all or nothing.
 * Identity always comes from the request context (`resolveRequestActor`); ids in query / body are ignored.
 */
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import type { AppBootstrapSnapshot, DocItem, EditorSelectionCapsule, FileContextCapsule } from "@3pace/shared";
import type { ThreePaceStore } from "./db.ts";
import type { RemoteAccessConfig } from "./runtime/remote-access.ts";
import { isLegacyWorkbenchPath } from "./legacy-paths.ts";
import { isSensitivePathSegment } from "./sensitive-paths.ts";
import {
  evaluateArchiveImportAccess,
  evaluateDocAccess,
  lookupBotOperationApproval,
  requestBotWriteApproval,
  requestDocApproval,
  resolveRequestActor,
  resolveVaultActor,
  type VaultActor,
} from "./vault/doc-access.ts";

/** JSON (utf8) reads of mounted files; larger files go through `/api/files/raw` with HTTP Range. */
export const MOUNTED_FILE_MAX_BYTES = 2 * 1024 * 1024;

export type GuardResult<T = { actor: VaultActor }> =
  | ({ ok: true } & T)
  | { ok: false; status: number; payload: Record<string, unknown> };

export interface GuardContext {
  store: ThreePaceStore;
  req: IncomingMessage;
  url: URL;
  remoteAccess: RemoteAccessConfig;
}

function deny(status: number, code: string, message: string, extra: Record<string, unknown> = {}): GuardResult<never> {
  return { ok: false, status, payload: { ok: false, code, message, error: message, ...extra } };
}

const PAIRING_MESSAGE = "需要手机配对令牌才能读取或修改本机文件";

/** Trusted caller (loopback / paired / signed bot session) or PAIRING_REQUIRED. */
export function requireTrustedActor(ctx: GuardContext): GuardResult {
  const actor = resolveRequestActor(ctx.store.getSnapshotReadOnly(), ctx.req, ctx.url, ctx.remoteAccess);
  if (actor.untrusted) return deny(401, "PAIRING_REQUIRED", PAIRING_MESSAGE);
  return { ok: true, actor };
}

/**
 * Trusted caller who may READ file bytes: a signed bot session additionally needs its call policy to allow reading
 * (unknown bots fail closed). Applies to every raw / attachment / mounted read, with or without a doc behind it.
 * A refused bot gets an approval card (never a silent 403); nothing is opened.
 */
export function requireTrustedReader(ctx: GuardContext, targetName: string): GuardResult {
  const trusted = requireTrustedActor(ctx);
  if (!trusted.ok || !trusted.actor.botId) return trusted;
  const snap = ctx.store.getSnapshotReadOnly();
  const bot = snap.bots.find((b) => b.id === trusted.actor.botId);
  if (bot && bot.callPolicy?.allowChatAndRead !== false) return trusted;
  const reason = `${bot?.name ?? trusted.actor.botId} 未被授权读取文件，读取「${targetName}」需要你确认。`;
  const approval = requestBotWriteApproval(ctx.store, trusted.actor as VaultActor & { botId: string }, targetName, reason, "file_read");
  return { ok: false, status: 200, payload: { ...approval } };
}

/** Trusted caller + doc read rule. Unknown docs are left to the route (404) only for trusted callers. */
export function authorizeDocRead(ctx: GuardContext, doc: DocItem | null | undefined): GuardResult {
  const trusted = requireTrustedActor(ctx);
  if (!trusted.ok || !doc) return trusted;
  const decision = evaluateDocAccess(ctx.store.getSnapshotReadOnly(), doc, trusted.actor, "read");
  if (decision.allowed) return trusted;
  return { ok: false, status: 200, payload: { ...requestDocApproval(ctx.store, doc, trusted.actor, "read", decision.reason) } };
}

/** Docs whose stored file / pdf / preview points at the attachment (by id or by direct file name). */
export function findDocsForAttachment(snap: AppBootstrapSnapshot, ref: { attId?: string; filename?: string }): DocItem[] {
  const attId = ref.attId?.trim() ?? "";
  const filename = ref.filename?.trim() ?? "";
  const urlHit = (u: unknown): boolean => {
    if (typeof u !== "string" || !u.startsWith("/api/attachments/")) return false;
    const rest = u.slice("/api/attachments/".length).split("?")[0]!;
    const first = decodeURIComponent(rest.split("/")[0] ?? "");
    return (attId !== "" && first === attId) || (filename !== "" && first === filename);
  };
  return (snap.docs ?? []).filter((d) => {
    const x = d as DocItem & Record<string, unknown>;
    if (attId && (x.fileAttachmentId === attId || x.pdfAttachmentId === attId)) return true;
    return urlHit(x.fileUrl) || urlHit(x.pdfUrl) || urlHit(x.previewUrl);
  });
}

/**
 * Attachment bytes: trusted caller; when the attachment backs docs, the caller must be able to read one of them
 * (chat / avatar attachments without a doc only need the trusted caller).
 */
export function authorizeAttachmentRead(ctx: GuardContext, ref: { attId?: string; filename?: string }): GuardResult {
  const trusted = requireTrustedActor(ctx);
  if (!trusted.ok) return trusted;
  const snap = ctx.store.getSnapshotReadOnly();
  const docs = findDocsForAttachment(snap, ref);
  // no doc behind it (chat / avatar attachment): the caller's own read policy still applies
  if (docs.length === 0) return requireTrustedReader(ctx, ref.filename || ref.attId || "附件");
  if (docs.some((d) => evaluateDocAccess(snap, d, trusted.actor, "read").allowed)) return trusted;
  return authorizeDocRead(ctx, docs[0]);
}

function realOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isInside(target: string, root: string): boolean {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function hasSensitiveSegment(rel: string): boolean {
  return rel.split(/[\\/]+/).filter(Boolean).some(isSensitivePathSegment);
}

/**
 * Bounded mounted-file read. Both the requested path and its real path (symlinks resolved) must stay inside the
 * folder's real root and must not touch credential segments.
 */
export function checkMountedFileRead(
  rootPath: string,
  absolutePath: string,
): GuardResult<{ realPath: string; size: number }> {
  const rootReal = realOrSelf(rootPath);
  const rootAbs = path.resolve(rootPath);
  const requestedRel = path.relative(rootAbs, path.resolve(absolutePath));
  if (hasSensitiveSegment(requestedRel)) return deny(403, "SENSITIVE_PATH_BLOCKED", "该路径可能包含凭据，3pace 不读取此类文件。");
  if (!fs.existsSync(absolutePath)) return deny(404, "FILE_NOT_FOUND", "File not found");
  const realPath = realOrSelf(absolutePath);
  if (!isInside(realPath, rootReal)) return deny(403, "PATH_OUTSIDE_ROOT", "文件实际位置不在挂载目录内（符号链接越界）。");
  if (hasSensitiveSegment(path.relative(rootReal, realPath))) {
    return deny(403, "SENSITIVE_PATH_BLOCKED", "该路径可能包含凭据，3pace 不读取此类文件。");
  }
  const stat = fs.statSync(realPath);
  if (stat.isDirectory()) return deny(400, "IS_DIRECTORY", "Target path is a directory");
  if (stat.size > MOUNTED_FILE_MAX_BYTES) {
    return deny(413, "FILE_TOO_LARGE", `文件超过 ${MOUNTED_FILE_MAX_BYTES / 1024 / 1024}MB，请分段读取。`, {
      maxBytes: MOUNTED_FILE_MAX_BYTES,
      sizeBytes: stat.size,
      rawUrl: `/api/files/raw?path=${encodeURIComponent(realPath)}`,
    });
  }
  return { ok: true, realPath, size: stat.size };
}

export const UPLOAD_LOCAL_OPERATION_PREFIX = "upload_local:";

export interface UploadLocalSpend {
  botId: string;
  cardId: string;
  operation: string;
}

/**
 * upload-local source check. `allowedRoots` are the data dir, mounted folders and the user's common dirs.
 * Credential paths are always refused. Two independent requirements, both decided BEFORE any byte is copied:
 *  - outside the roots: a person is told to mount the folder; a bot needs approval;
 *  - the import creates an attachment + a doc, so a bot also needs its doc-write right (same rule as the vault
 *    write routes and the legacy archive import), even inside the roots.
 * A bot that misses either gets ONE ActionCard bound to the exact real path. The approval is only checked here;
 * the caller spends it inside the doc transaction (`spendBotOperationApproval`), so a failed copy / commit keeps
 * the card usable.
 */
export function authorizeUploadLocal(
  ctx: GuardContext,
  resolvedPath: string,
  allowedRoots: string[],
  approvedCardId: string | null,
): GuardResult<{ actor: VaultActor; realPath: string; spend: UploadLocalSpend | null }> {
  const trusted = requireTrustedActor(ctx);
  if (!trusted.ok) return trusted;
  const realPath = realOrSelf(resolvedPath);
  if (hasSensitiveSegment(resolvedPath) || hasSensitiveSegment(realPath)) {
    return deny(403, "SENSITIVE_PATH_BLOCKED", "该路径可能包含凭据，3pace 不导入此类文件。");
  }
  const roots = allowedRoots.map(realOrSelf);
  const insideRoots = roots.some((r) => isInside(realPath, r));
  const actor = trusted.actor;
  if (!actor.botId) {
    if (insideRoots) return { ok: true, actor, realPath, spend: null };
    return deny(403, "UPLOAD_LOCAL_OUTSIDE_ROOTS", "只能导入数据目录、已挂载目录或 下载/桌面/文稿 中的文件；请先挂载所在目录。", {
      realPath,
    });
  }

  const snap = ctx.store.getSnapshotReadOnly();
  const write = evaluateArchiveImportAccess(snap, actor);
  if (insideRoots && write.allowed) return { ok: true, actor, realPath, spend: null };

  const name = path.basename(realPath);
  const reasons = [
    ...(insideRoots ? [] : [`导入根目录之外的本机文件「${name}」（${path.dirname(realPath)}）`]),
    ...(write.allowed ? [] : [`该 Bot 未被授权写入文档，导入「${name}」会复制附件并新建文档`]),
  ];
  const reason = `${reasons.join("；")}，需要你确认。`;
  const operation = `${UPLOAD_LOCAL_OPERATION_PREFIX}${realPath}`;
  const lookup = approvedCardId ? lookupBotOperationApproval(snap, actor.botId, approvedCardId, operation) : "unusable";
  if (lookup === "approved") {
    return { ok: true, actor, realPath, spend: { botId: actor.botId, cardId: approvedCardId!, operation } };
  }
  if (lookup === "denied") return deny(409, "APPROVAL_DENIED", "你已拒绝该 Bot 导入此文件，未写入任何附件或文档。", { actionCardId: approvedCardId });
  if (lookup === "pending") {
    return {
      ok: false,
      status: 200,
      payload: { ok: false, status: "confirmation_required", code: "APPROVAL_PENDING", message: "导入仍在等待你的确认。", actionCardId: approvedCardId },
    };
  }
  const card = requestBotWriteApproval(ctx.store, { ...actor, botId: actor.botId }, name, reason, operation);
  return { ok: false, status: 200, payload: { ...card } };
}

function collectWithDescendants(docs: DocItem[], ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of docs) {
      if (d.parentId && out.has(d.parentId) && !out.has(d.id)) {
        out.add(d.id);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * The exact change set of a batch delete, computed the same way `crud.batchDocs` applies it: the deleted docs
 * (with descendants when `deleteChildren`) and — when children are kept — the surviving docs whose `parentId`
 * gets rewritten because their parent goes away.
 */
export function planBatchDelete(
  docs: Array<Pick<DocItem, "id" | "parentId">>,
  ids: Iterable<string>,
  deleteChildren: boolean,
): { deleteIds: Set<string>; reparentIds: Set<string> } {
  const known = new Set(docs.map((d) => d.id));
  const requested = [...ids].filter((id) => known.has(id));
  const deleteIds = deleteChildren ? collectWithDescendants(docs as DocItem[], requested) : new Set(requested);
  const reparentIds = new Set<string>();
  if (!deleteChildren) {
    for (const d of docs) if (!deleteIds.has(d.id) && d.parentId && deleteIds.has(d.parentId)) reparentIds.add(d.id);
  }
  return { deleteIds, reparentIds };
}

/**
 * Batch delete: every doc the batch changes needs write access for the trusted actor — the deleted ones (incl.
 * descendants when `deleteChildren`) and the survivors that get re-parented. One denial → one ActionCard naming
 * the blocked docs; the caller must not change anything.
 */
export function authorizeBatchDelete(ctx: GuardContext, ids: string[], deleteChildren: boolean): GuardResult {
  const trusted = requireTrustedActor(ctx);
  if (!trusted.ok) return trusted;
  const snap = ctx.store.getSnapshotReadOnly();
  const plan = planBatchDelete(snap.docs, ids, deleteChildren);
  const denied = snap.docs
    .filter((d) => plan.deleteIds.has(d.id) || plan.reparentIds.has(d.id))
    .map((doc) => ({ doc, decision: evaluateDocAccess(snap, doc, trusted.actor, "write"), moved: plan.reparentIds.has(doc.id) }))
    .filter((x) => !x.decision.allowed);
  if (denied.length === 0) return trusted;
  const names = denied.map((d) => `《${d.doc.title}》${d.moved ? "（将被移出被删文件夹）" : ""}`).join("、");
  const reason =
    denied.length === 1 && !denied[0]!.moved
      ? `删除需要确认：${denied[0]!.decision.reason}`
      : `批量删除需要对 ${names} 的编辑权限，需要你确认。`;
  const message = reason.includes(denied[0]!.doc.title) ? reason : `${reason}（涉及 ${names}）`;
  return { ok: false, status: 200, payload: { ...requestDocApproval(ctx.store, denied[0]!.doc, trusted.actor, "write", message) } };
}

/* ------------------------------------------------------------------ */
/* inert file responses                                                */
/* ------------------------------------------------------------------ */

const ACTIVE_TYPE = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript|application\/ecmascript)\b/i;
const ACTIVE_EXT = /\.(?:html?|xhtml|svgz?|xml|xsl|js|mjs)$/i;

/** HTML / SVG / XML / script bytes could run in the API origin if rendered: they are only ever downloaded. */
export function isActiveContent(contentType: string, fileName = ""): boolean {
  return ACTIVE_TYPE.test(contentType.trim()) || ACTIVE_EXT.test(fileName);
}

/**
 * Headers every file-byte response carries: no MIME sniffing, a sandboxing CSP (even a direct navigation cannot run
 * script or reach the API origin), and `Content-Disposition: attachment` for active content.
 */
export function inertFileHeaders(contentType: string, fileName: string, disposition?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; media-src 'self'",
  };
  if (isActiveContent(contentType, fileName)) {
    const base = (disposition ?? "").replace(/^\s*(?:inline|attachment)\s*/i, "");
    const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
    headers["Content-Disposition"] = `attachment${base || `; filename="${ascii}"`}`;
  } else if (disposition) {
    headers["Content-Disposition"] = disposition;
  }
  return headers;
}

/**
 * Real-path containment for a file chosen by name inside `dir` (symlinks resolved): null when it escapes.
 */
export function realFileInside(dir: string, candidate: string): string | null {
  try {
    const realDir = fs.realpathSync(dir);
    const real = fs.realpathSync(candidate);
    if (!real.startsWith(realDir + path.sep)) return null;
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

/**
 * Attachment reference for an ALREADY RESOLVED target (routes resolve the request once and pass the real path):
 * by id, or by a path whose real location is inside the attachments directory. Relative paths are resolved against
 * the data dir (never the process cwd).
 */
export function attachmentRefFor(dataDir: string, q: { attachmentId?: string | null; path?: string | null }): { attId?: string; filename?: string } | null {
  if (q.attachmentId?.trim()) return { attId: q.attachmentId.trim() };
  if (!q.path?.trim()) return null;
  const attDir = realOrSelf(path.join(dataDir, "attachments"));
  const real = realOrSelf(path.isAbsolute(q.path) ? q.path : path.resolve(dataDir, q.path));
  if (!isInside(real, attDir) || real === attDir) return null;
  const filename = path.basename(real);
  // same layouts as the attachment-id resolver (runtime/archive-viewer.ts): `<attId>-<name>`, an exact `<attId>`
  // file, and the legacy `<attId>/<filename>` directory
  const parts = path.relative(attDir, real).split(path.sep).filter(Boolean);
  const legacyDirId = parts.length >= 2 && /^[A-Za-z0-9_-]+$/.test(parts[0]!) && parts[0] !== "peer-cache" ? parts[0] : undefined;
  const attId =
    legacyDirId ?? /^(att_[A-Za-z0-9_-]+?)-/.exec(filename)?.[1] ?? (/^att_[A-Za-z0-9_]+$/.test(filename) ? filename : undefined);
  return { filename, ...(attId ? { attId } : {}) };
}

/**
 * On-disk attachment by id with the same layouts `attachmentRefFor` understands (`<attId>-<name>`, `<attId>`,
 * legacy `<attId>/<filename>`). The result is a real path inside the attachments dir, or null.
 */
export function resolveAttachmentFileOnDisk(dataDir: string, rawAttId: string): { realPath: string; name: string } | null {
  const attId = rawAttId.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(attId) || attId === "peer-cache") return null;
  const attDir = realOrSelf(path.join(dataDir, "attachments"));
  const inside = (p: string): string | null => {
    try {
      const real = fs.realpathSync(p);
      return isInside(real, attDir) && real !== attDir && fs.statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  };
  let entries: string[];
  try {
    entries = fs.readdirSync(attDir);
  } catch {
    return null;
  }
  const prefixed = entries.find((f) => f.startsWith(`${attId}-`));
  if (prefixed) {
    const real = inside(path.join(attDir, prefixed));
    if (real) return { realPath: real, name: prefixed.slice(attId.length + 1) || prefixed };
  }
  const exact = path.join(attDir, attId);
  try {
    if (fs.statSync(exact).isDirectory()) {
      const first = fs.readdirSync(exact).sort()[0];
      const real = first ? inside(path.join(exact, first)) : null;
      return real && first ? { realPath: real, name: first } : null;
    }
  } catch {
    return null;
  }
  const real = inside(exact);
  return real ? { realPath: real, name: attId } : null;
}

// ── Execution-time capsule resolution (Astra round 3 · #3) ─────────────────────────────────────────────────────

export type ResolvedCapsuleStatus = "ok" | "stale" | "missing" | "denied";

export interface ResolvedCapsule {
  capsule: EditorSelectionCapsule;
  status: ResolvedCapsuleStatus;
  /** Current vault head of a hosted doc at execution time (null when unknown / not hosted). */
  headVersionId: string | null;
  /** Real path of an authorized local target. */
  realPath?: string;
  reason: string;
}

export interface CapsuleExecutionActor {
  /** Verified sender of the chat message (never a request-body field). */
  senderUserId: string;
  /** Bot that will execute the turn; its read policy applies. */
  botId: string | null;
}

function executionActor(snap: AppBootstrapSnapshot, who: CapsuleExecutionActor): VaultActor {
  const base = resolveVaultActor(snap, who.senderUserId);
  return who.botId && base.isLocal ? { ...base, botId: who.botId } : base;
}

function resolveLocalTarget(snap: AppBootstrapSnapshot, target: string): { realPath: string } | { reason: string } {
  if (!path.isAbsolute(target) || isLegacyWorkbenchPath(target)) return { reason: "不在挂载目录内" };
  for (const folder of snap.mountedFolders) {
    if (isLegacyWorkbenchPath(folder.rootPath)) continue;
    const rel = path.relative(path.resolve(folder.rootPath), path.resolve(target));
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const check = checkMountedFileRead(folder.rootPath, target);
    if (check.ok) return { realPath: check.realPath };
    const code = (check.payload as { code?: string }).code;
    // Size / directory limits only bound JSON reads; the bot still gets the (authorized) path for its own tools.
    if (code === "FILE_TOO_LARGE" || code === "IS_DIRECTORY") return { realPath: realOrSelf(target) };
    return { reason: code === "FILE_NOT_FOUND" ? "文件不存在" : "无权访问" };
  }
  return { reason: "不在挂载目录内" };
}

/**
 * Authorizes and resolves every structured capsule of a message for the turn that executes it: hosted docs pass
 * the sender's doc read rule (and the bot's read policy) and are pinned to the current head version (a differing
 * `baseVersionId` is flagged stale); local paths are only honoured for the local user, inside a mounted folder,
 * by real path, never credential-like. Denied / missing capsules are kept only as a status for the caller.
 */
export function resolveExecutionCapsules(
  store: ThreePaceStore,
  who: CapsuleExecutionActor,
  capsules: readonly EditorSelectionCapsule[],
  /** Pass the mutate draft when called inside a transaction. */
  snapIn?: AppBootstrapSnapshot,
): ResolvedCapsule[] {
  const snap = snapIn ?? store.getSnapshotReadOnly();
  const actor = executionActor(snap, who);
  const bot = who.botId ? snap.bots.find((b) => b.id === who.botId) : undefined;
  const botMayRead = !bot || bot.callPolicy?.allowChatAndRead !== false;
  return capsules.map((capsule): ResolvedCapsule => {
    if (!botMayRead) return { capsule, status: "denied", headVersionId: null, reason: `${bot?.name ?? "Bot"} 未被授权读取文件` };
    if (capsule.source === "local") {
      if (!actor.isLocal) return { capsule, status: "denied", headVersionId: null, reason: "无权访问" };
      const local = resolveLocalTarget(snap, capsule.targetId);
      if ("reason" in local) {
        return { capsule, status: local.reason === "文件不存在" ? "missing" : "denied", headVersionId: null, reason: local.reason };
      }
      return { capsule, status: "ok", headVersionId: null, realPath: local.realPath, reason: "本地文件" };
    }
    const doc = snap.docs.find((d) => d.id === capsule.targetId);
    if (!doc) return { capsule, status: "missing", headVersionId: null, reason: "不存在" };
    const decision = evaluateDocAccess(snap, doc, actor, "read");
    if (!decision.allowed) return { capsule, status: "denied", headVersionId: null, reason: "无权访问" };
    const head = store.vault?.getHead(doc.id)?.versionId ?? null;
    const stale = Boolean(capsule.baseVersionId && head && capsule.baseVersionId !== head);
    return { capsule, status: stale ? "stale" : "ok", headVersionId: head, reason: stale ? "基线已过期" : "最新" };
  });
}

/** Prompt block for the executing bot: only authorized targets are addressable; excluded ones are counted. */
export function renderResolvedCapsules(resolved: readonly ResolvedCapsule[]): string {
  if (resolved.length === 0) return "";
  const lines = ["[附带文件 · 执行时解析]"];
  for (const r of resolved) {
    if (r.status === "missing" || r.status === "denied") continue;
    const title = r.capsule.title.replace(/\s+/g, " ").slice(0, 120);
    if (r.capsule.source === "local") {
      lines.push(`- 《${title}》 path=${r.realPath} 状态=本地文件`);
      continue;
    }
    const head = r.headVersionId ?? "未知";
    lines.push(
      r.status === "stale"
        ? `- 《${title}》 docId=${r.capsule.targetId} 状态=基线已过期 基线=${r.capsule.baseVersionId} 当前版本=${head}（写回前须重新读取）`
        : `- 《${title}》 docId=${r.capsule.targetId} 状态=最新 当前版本=${head}`,
    );
  }
  const excluded = resolved.filter((r) => r.status === "missing" || r.status === "denied");
  if (excluded.length > 0) {
    // Count only: an excluded target's title / id / path is never echoed to the executing bot.
    lines.push(`已排除 ${excluded.length} 个附带文件（不存在或无权访问）。`);
  }
  lines.push("用 read_doc / 本地文件工具按上面的 docId / path 读取；不要访问未列出的目标。");
  return lines.join("\n");
}

/** Legacy single capsule gate: an unauthorized target never reaches the runner's dynamic context. */
export function gateLegacyCapsule(
  store: ThreePaceStore,
  who: CapsuleExecutionActor,
  legacy: FileContextCapsule | null | undefined,
  snapIn?: AppBootstrapSnapshot,
): FileContextCapsule | null {
  if (!legacy) return null;
  const capsule: EditorSelectionCapsule = {
    v: 1, editorKind: "file", targetId: legacy.targetId, source: legacy.targetKind === "local_file" ? "local" : "doc",
    title: legacy.title, baseVersionId: null, anchor: { kind: "file", relativePath: legacy.title }, excerpt: "", label: legacy.title,
  };
  const [r] = resolveExecutionCapsules(store, who, [capsule], snapIn);
  if (!r || r.status === "denied") return null;
  // A missing doc keeps the legacy behaviour (runner simply finds nothing); a missing local file is dropped.
  if (r.status === "missing" && capsule.source === "local") return null;
  return capsule.source === "local" && r.realPath ? { ...legacy, targetId: r.realPath } : legacy;
}

/**
 * Removes file references from a chat message body: ```3pace-capsules``` blocks, and every line that names a
 * capsule target (doc id / local path) of the structured capsules. Capsules are the only reference channel; what
 * the bot may see of them is decided per execution by `resolveExecutionCapsules`.
 */
export function stripCapsuleReferencesFromText(text: string, capsules: unknown, legacy?: unknown): string {
  let out = text.replace(/```3pace-capsules[\s\S]*?(```|$)/g, "");
  const targets = new Set<string>();
  const collect = (c: unknown) => {
    const id = c && typeof c === "object" ? (c as { targetId?: unknown }).targetId : undefined;
    if (typeof id === "string" && id.trim().length >= 3) targets.add(id.trim());
  };
  if (Array.isArray(capsules)) capsules.forEach(collect);
  collect(legacy);
  if (targets.size > 0) {
    out = out
      .split("\n")
      .filter((line) => ![...targets].some((t) => line.includes(t)))
      .join("\n");
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Directory of a mounted folder for a level listing (`GET /api/folders/:id/tree?path=`): "" is the root; anything
 * else must stay inside the mount by path AND by real path, must not touch credential segments and must be a dir.
 */
export function resolveMountedDirForListing(rootPath: string, rel: string): GuardResult<{ realPath: string }> {
  const rootAbs = path.resolve(rootPath);
  const rootReal = realOrSelf(rootPath);
  const trimmed = String(rel ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return { ok: true, realPath: rootReal };
  if (trimmed.includes("\0") || path.isAbsolute(String(rel).trim())) return deny(400, "BAD_PATH", "路径必须是挂载目录内的相对路径");
  const abs = path.resolve(rootAbs, trimmed);
  if (!isInside(abs, rootAbs) || abs === rootAbs) return deny(403, "PATH_OUTSIDE_ROOT", "路径超出挂载目录");
  if (hasSensitiveSegment(path.relative(rootAbs, abs))) return deny(403, "SENSITIVE_PATH_BLOCKED", "该目录可能包含凭据，3pace 不列出其内容。");
  if (!fs.existsSync(abs)) return deny(404, "FILE_NOT_FOUND", "目录不存在");
  const realPath = realOrSelf(abs);
  if (!isInside(realPath, rootReal)) return deny(403, "PATH_OUTSIDE_ROOT", "目录实际位置不在挂载目录内（符号链接越界）。");
  if (hasSensitiveSegment(path.relative(rootReal, realPath))) return deny(403, "SENSITIVE_PATH_BLOCKED", "该目录可能包含凭据，3pace 不列出其内容。");
  if (!fs.statSync(realPath).isDirectory()) return deny(400, "NOT_A_DIRECTORY", "目标不是目录");
  return { ok: true, realPath };
}
