/**
 * Authorization for `/api/docs/:id/export-pdf` (Track 7). Export reads the whole doc and writes a new attachment,
 * so the caller needs, before anything is read or written:
 *   1. a trusted request identity (loopback / paired / signed MCP session) — unpaired LAN gets PAIRING_REQUIRED;
 *   2. read access to the doc (same rules as the vault routes, `evaluateDocAccess`);
 *   3. the project's export policy: `contentPolicy.allowMemberExport === false` limits export to the doc owner.
 * A verified bot additionally needs its call policy to allow reading (`allowChatAndRead`).
 * Denials 2 / 3 become an ActionCard + needsYou item (never a silent 403).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot, DocItem } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { checkFileAccess, getUserProjectIds } from "../permissions.ts";
import { evaluateDocAccess, isDocOwner, requestDocApproval, type VaultActor } from "../vault/doc-access.ts";

export type DocExportAuth = { ok: true } | { ok: false; status: number; body: Record<string, unknown> };

export function authorizeDocExport(store: ThreePaceStore, doc: DocItem, actor: VaultActor): DocExportAuth {
  if (actor.untrusted) {
    const message = "需要手机配对令牌才能导出文档";
    return { ok: false, status: 401, body: { ok: false, code: "PAIRING_REQUIRED", message, error: message } };
  }
  const snap = store.getSnapshotReadOnly();
  if (actor.botId) {
    // a verified bot keeps its own call-policy limits on EVERY export path (HTTP export, tool render, download)
    const bot = snap.bots.find((b) => b.id === actor.botId);
    if (!bot || bot.callPolicy?.allowChatAndRead === false) {
      const reason = `${bot?.name ?? actor.botId} 的调用策略不允许读取文件，导出《${doc.title}》需要你确认。`;
      return { ok: false, status: 200, body: { ...requestDocApproval(store, doc, actor, "read", reason) } };
    }
  }
  const read = evaluateDocAccess(snap, doc, actor, "read");
  if (!read.allowed) {
    return { ok: false, status: 200, body: { ...requestDocApproval(store, doc, actor, "read", read.reason) } };
  }
  const project = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : undefined;
  if (project?.contentPolicy?.allowMemberExport === false && !isDocOwner(snap, doc, actor)) {
    const reason = `项目「${project.name}」不允许成员导出内容，导出《${doc.title}》需要所有者授权。`;
    return { ok: false, status: 200, body: { ...requestDocApproval(store, doc, actor, "read", reason) } };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Bot render (`render_pdf_template`), attachment inlining and artifact downloads share the same rules.           */
/* ------------------------------------------------------------------------------------------------------------ */

/**
 * Identity a bot renders with. botId / threadId come from the verified MCP session (never the request body); a
 * local bot acts for the local owner but keeps its own call-policy limits.
 */
export function botRenderActor(snap: AppBootstrapSnapshot, bot: Bot): VaultActor {
  const owner = bot.ownerId || snap.me.id;
  return { id: owner, isLocal: owner === snap.me.id && !bot.isRemoteFriendBot, botId: bot.id };
}

/** Human principals (other than the local owner) that will see a message posted in `threadId`. */
export function threadAudience(snap: AppBootstrapSnapshot, threadId: string | null | undefined): string[] {
  if (!threadId) return [];
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return [];
  if (thread.kind === "friend_dm") return thread.targetId ? [thread.targetId] : [];
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || (g as { threadId?: string }).threadId === thread.id);
    return [...new Set(group?.memberFriendIds ?? [])];
  }
  return [];
}

/**
 * `render_pdf_template` for a doc: the bot may read it (call policy + doc access), the project export policy allows
 * it, and everyone who will receive the artifact in the target thread may read the doc. Denials create an approval
 * card (never a silent refusal) and happen before the template is parsed or any attachment is read.
 */
export function authorizeBotTemplateRender(
  store: ThreePaceStore,
  doc: DocItem,
  bot: Bot,
  targetThreadId: string | null,
): DocExportAuth {
  const snap = store.getSnapshotReadOnly();
  const actor = botRenderActor(snap, bot);
  const deny = (reason: string): DocExportAuth => ({
    ok: false,
    status: 200,
    body: { ...requestDocApproval(store, doc, actor, "read", reason) },
  });
  if (bot.callPolicy?.allowChatAndRead === false) return deny(`${bot.name} 的调用策略不允许读取文件，渲染《${doc.title}》需要你确认。`);
  const base = authorizeDocExport(store, doc, actor);
  if (!base.ok) return base;
  for (const member of threadAudience(snap, targetThreadId)) {
    const fa = checkFileAccess({ doc, userId: member, userProjectIds: getUserProjectIds(snap, member), requiredAccess: "read" });
    if (!fa.allowed) return deny(`会话中的成员无权查看《${doc.title}》，把导出成品发到该会话需要你确认。`);
  }
  return { ok: true };
}

const ATTACHMENT_REF_RE = /\/api\/attachments\/([A-Za-z0-9_-]+)\/([^"'()\s?#<>\\]+)/g;

/** `${attId}-${name}` keys of every attachment url referenced in `text`. */
export function attachmentRefsIn(text: string | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  for (const m of text.matchAll(ATTACHMENT_REF_RE)) {
    let name = m[2]!;
    try {
      name = decodeURIComponent(name);
    } catch {
      continue;
    }
    out.add(`${m[1]}-${name}`);
  }
  return out;
}

export type AttachmentReadCheck = (attId: string, name: string) => boolean;

/** The doc can only have been edited by its local owner (no write grants, not a project / group / remote doc). */
function ownerOnlyWritable(snap: AppBootstrapSnapshot, doc: DocItem): boolean {
  if (doc.isRemoteShared || doc.projectId || doc.groupId) return false;
  if (doc.ownerId !== snap.me.id) return false;
  return !(doc.grants ?? []).some((g) => g.access !== "read");
}

/**
 * Which attachment images a render may inline — decided by each attachment's OWN provenance and the principal's
 * current permission, evaluated BEFORE the file is opened:
 *  - the trusted local owner acting directly: any local attachment;
 *  - already shared in the target thread (its audience has it);
 *  - recorded provenance (upload for a doc, or an export artifact): the principal AND the target thread's
 *    audience must currently be able to read the source doc;
 *  - legacy unrecorded uploads: only when named by a template that nobody but its local owner can edit.
 * A template body naming an attachment is never by itself a read grant; an unreadable provenance registry fails
 * closed.
 */
export function attachmentReadPolicy(
  snap: AppBootstrapSnapshot,
  ctx: { actor: VaultActor; doc?: DocItem | null; threadId?: string | null; dataDir?: string },
): AttachmentReadCheck {
  if (ctx.actor.untrusted) return () => false;
  if (ctx.actor.isLocal && !ctx.actor.botId) return () => true;
  const inThread = new Set<string>();
  if (ctx.threadId) {
    for (const m of snap.messagesByThread[ctx.threadId] ?? []) {
      for (const a of m.attachments ?? []) {
        if (a.id && a.name) inThread.add(`${a.id}-${a.name}`);
        for (const k of attachmentRefsIn(a.url)) inThread.add(k);
      }
    }
  }
  const sources = ctx.dataDir ? readJsonRegistry<AttachmentSource>(attachmentSourcesPath(ctx.dataDir)) : { entries: {}, corrupt: false };
  const artifacts = ctx.dataDir ? readJsonRegistry<ExportArtifactSource>(registryPath(ctx.dataDir)) : { entries: {}, corrupt: false };
  const legacy = ctx.doc && ownerOnlyWritable(snap, ctx.doc) ? attachmentRefsIn(ctx.doc.content) : new Set<string>();
  const audience = threadAudience(snap, ctx.threadId);
  const sourceDocReadable = (docId: string | null): boolean => {
    if (!docId) return false;
    const src = snap.docs.find((d) => d.id === docId);
    if (!src || !evaluateDocAccess(snap, src, ctx.actor, "read").allowed) return false;
    return audience.every((m) => checkFileAccess({ doc: src, userId: m, userProjectIds: getUserProjectIds(snap, m), requiredAccess: "read" }).allowed);
  };
  return (attId, name) => {
    const key = `${attId}-${name}`;
    if (inThread.has(key)) return true;
    const src = sources.entries[key] ?? artifacts.entries[key];
    if (src) return sourceDocReadable(src.docId) || Boolean(src.threadId && src.threadId === ctx.threadId);
    if (sources.corrupt || artifacts.corrupt) return false;
    return legacy.has(key);
  };
}

/* Provenance registries (persisted outside the served attachments dir). */

export interface ExportArtifactSource {
  docId: string | null;
  threadId: string | null;
  createdAt: number;
}
export type AttachmentSource = ExportArtifactSource;

const registryPath = (dataDir: string) => path.join(dataDir, "export-artifacts.json");
const attachmentSourcesPath = (dataDir: string) => path.join(dataDir, "attachment-sources.json");

function readJsonRegistry<T>(file: string): { entries: Record<string, T>; corrupt: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    // absent = empty; present but unreadable (e.g. not a file) = corrupt
    return { entries: {}, corrupt: (err as NodeJS.ErrnoException)?.code !== "ENOENT" };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { entries: {}, corrupt: true };
    return { entries: parsed as Record<string, T>, corrupt: false };
  } catch {
    return { entries: {}, corrupt: true };
  }
}

/** Atomic, durable registry update; throws (and changes nothing) when it cannot be written or is corrupt. */
function updateJsonRegistry<T>(file: string, mutate: (entries: Record<string, T>) => void): void {
  const cur = readJsonRegistry<T>(file);
  if (cur.corrupt) throw new Error(`provenance registry is unreadable: ${path.basename(file)}`);
  mutate(cur.entries);
  const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(cur.entries), "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Records which resource an exported file (stored name inside attachments/) was produced from. Called BEFORE the
 * file is published: if it throws, the caller must not publish (an artifact never exists without its record).
 */
export function recordExportArtifact(dataDir: string, storedName: string, source: { docId?: string | null; threadId?: string | null }): void {
  updateJsonRegistry<ExportArtifactSource>(registryPath(dataDir), (reg) => {
    reg[storedName] = { docId: source.docId ?? null, threadId: source.threadId ?? null, createdAt: Date.now() };
  });
}

/** Rolls back a record whose artifact was not published (best effort). */
export function removeExportArtifact(dataDir: string, storedName: string): void {
  try {
    updateJsonRegistry<ExportArtifactSource>(registryPath(dataDir), (reg) => {
      delete reg[storedName];
    });
  } catch {
    // a dangling record only ever makes a missing file stricter to fetch
  }
}

/** Records the provenance of an uploaded attachment (e.g. an image uploaded into a template doc). */
export function recordAttachmentSource(dataDir: string, storedName: string, source: { docId?: string | null; threadId?: string | null }): void {
  updateJsonRegistry<AttachmentSource>(attachmentSourcesPath(dataDir), (reg) => {
    reg[storedName] = { docId: source.docId ?? null, threadId: source.threadId ?? null, createdAt: Date.now() };
  });
}

export function exportArtifactSource(dataDir: string, storedName: string): ExportArtifactSource | null {
  return readJsonRegistry<ExportArtifactSource>(registryPath(dataDir)).entries[storedName] ?? null;
}

/**
 * GET / HEAD of an exported file: same identity + source authorization as the export itself. Files that are not
 * export artifacts are not affected. An artifact whose source doc is gone — or any file while the registry is
 * unreadable (we cannot tell artifacts apart) — is only served to the local owner.
 */
export function authorizeArtifactDownload(store: ThreePaceStore, storedName: string, actor: VaultActor): DocExportAuth {
  const reg = readJsonRegistry<ExportArtifactSource>(registryPath(store.dataDir));
  const source = reg.entries[storedName] ?? null;
  if (!source && !reg.corrupt) return { ok: true };
  if (actor.untrusted) {
    const message = "需要手机配对令牌才能下载导出文件";
    return { ok: false, status: 401, body: { ok: false, code: "PAIRING_REQUIRED", message, error: message } };
  }
  if (!source) {
    if (actor.isLocal && !actor.botId) return { ok: true };
    const message = "导出登记不可读，只有本机所有者可以下载";
    return { ok: false, status: 403, body: { ok: false, code: "FILE_ACCESS_REQUIRED", message, error: message } };
  }
  const snap = store.getSnapshotReadOnly();
  const doc = source.docId ? snap.docs.find((d) => d.id === source.docId) : undefined;
  if (!doc) {
    if (actor.isLocal && !actor.botId) return { ok: true };
    const message = "导出文件的来源已不可用，只有本机所有者可以下载";
    return { ok: false, status: 403, body: { ok: false, code: "FILE_ACCESS_REQUIRED", message, error: message } };
  }
  const auth = authorizeDocExport(store, doc, actor);
  if (auth.ok) return auth;
  // a download is a read: refuse with the approval card attached (status 403 so browsers never render it as a file)
  return { ok: false, status: auth.status === 401 ? 401 : 403, body: { code: "FILE_ACCESS_REQUIRED", ...auth.body } };
}
