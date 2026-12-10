/**
 * Track 7 #3 — who may have a context capsule read into a bot turn.
 *
 * A capsule (PDF page selection, template fill-in, doc chip, local file) is read only when ALL of these hold:
 *  - the server stamped `authorizedReaders` at intake (authenticated sender, plus any claimed sender, or the
 *    transport-verified peer) and every reader may read the target;
 *  - the executing bot's call policy allows reading and its owner may read the target;
 *  - for a local file: every reader is the local owner, the path is absolute, its canonical (symlink-resolved) form
 *    is inside a mounted folder, it is not a sensitive / legacy path, and it is a regular, bounded file.
 * Fails closed. Same contract as Track 1's `authorizeCapsuleRead` (wave2-doc) so the two merge onto one helper.
 */
import fs from "node:fs";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot, DocItem, FileContextCapsule } from "@3pace/shared";
import { checkFileAccess, getUserProjectIds } from "../permissions.ts";
import { isLegacyWorkbenchPath } from "../legacy-paths.ts";
import { isSensitivePathSegment } from "../sensitive-paths.ts";
import { isPathInsideAnyRoot, resolveCanonicalPathForBoundary } from "../tool-doc-ops.ts";

export const CAPSULE_LOCAL_FILE_MAX_BYTES = 2 * 1024 * 1024;

export type CapsuleReadDecision =
  | { ok: true; kind: "doc"; doc: DocItem }
  | { ok: true; kind: "local_file"; path: string }
  | { ok: false; code: string; reason: string };

const deny = (code: string, reason: string): CapsuleReadDecision => ({ ok: false, code, reason });

export function authorizeCapsuleRead(
  snap: AppBootstrapSnapshot,
  capsule: FileContextCapsule | null | undefined,
  ctx: { readers: readonly (string | null | undefined)[]; bot: Bot },
): CapsuleReadDecision {
  if (!capsule || typeof capsule.targetId !== "string" || !capsule.targetId) return deny("NOT_FOUND", "空的上下文胶囊");
  const readers = [...new Set(ctx.readers.map((r) => (typeof r === "string" ? r.trim() : "")))];
  if (readers.length === 0 || readers.includes("")) return deny("SENDER_NO_ACCESS", "无法确认发件人");
  const policy = ctx.bot.callPolicy as { allowChatAndRead?: boolean } | undefined;
  if (policy && policy.allowChatAndRead === false) return deny("BOT_NO_READ", `${ctx.bot.name} 的调用策略不允许读取文件`);

  if (capsule.targetKind === "local_file") {
    if (readers.some((r) => r !== snap.me.id)) return deny("SENDER_NO_ACCESS", "只有本机所有者可以引用本机文件");
    if (ctx.bot.isRemoteFriendBot || (ctx.bot.ownerId && ctx.bot.ownerId !== snap.me.id)) {
      return deny("BOT_OWNER_NO_ACCESS", "只有本机 Bot 可以读取本机文件");
    }
    const raw = capsule.targetId;
    if (!path.isAbsolute(raw)) return deny("OUTSIDE_MOUNT", "本机文件必须是绝对路径");
    const resolved = path.resolve(raw);
    const canonical = resolveCanonicalPathForBoundary(resolved);
    const segments = [...canonical.split(path.sep), ...resolved.split(path.sep)].filter(Boolean);
    if (segments.some(isSensitivePathSegment)) return deny("SENSITIVE_PATH", "路径包含敏感目录或凭据文件");
    const roots = (snap.mountedFolders ?? []).map((f) => f.rootPath).filter((r): r is string => typeof r === "string" && r.length > 0);
    if (isLegacyWorkbenchPath(canonical) || !isPathInsideAnyRoot(canonical, roots)) return deny("OUTSIDE_MOUNT", "文件不在已挂载的文件夹内");
    let stat: fs.Stats;
    try {
      stat = fs.statSync(canonical);
    } catch {
      return deny("NOT_FOUND", "文件不存在");
    }
    if (!stat.isFile()) return deny("NOT_A_FILE", "不是普通文件");
    if (stat.size > CAPSULE_LOCAL_FILE_MAX_BYTES) return deny("TOO_LARGE", "文件过大");
    return { ok: true, kind: "local_file", path: canonical };
  }

  const doc = snap.docs.find((d) => d.id === capsule.targetId);
  if (!doc) return deny("NOT_FOUND", "文档不存在");
  const can = (userId: string) =>
    checkFileAccess({ doc, userId, userProjectIds: getUserProjectIds(snap, userId), requiredAccess: "read" }).allowed;
  if (!readers.every(can)) return deny("SENDER_NO_ACCESS", "发件人无权读取该文档");
  const botOwner = ctx.bot.ownerId || snap.me.id;
  if (!readers.includes(botOwner) && !can(botOwner)) return deny("BOT_OWNER_NO_ACCESS", "执行 Bot 的所有者无权读取该文档");
  return { ok: true, kind: "doc", doc };
}

/** Replace whatever stamp the client / peer sent with the server-derived readers. */
export function stampCapsuleReaders<T extends FileContextCapsule | null | undefined>(capsule: T, readers: readonly string[]): T {
  if (!capsule || typeof capsule !== "object") return capsule;
  const { authorizedReaders: _forged, ...rest } = capsule as FileContextCapsule;
  void _forged;
  const clean = [...new Set(readers.map((r) => (typeof r === "string" ? r.trim() : "")).filter(Boolean))];
  return { ...rest, authorizedReaders: clean } as T;
}
