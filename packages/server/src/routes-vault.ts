/**
 * Track 0 HTTP surface: versions, trash, full-text search, per-hunk AI review, legacy archive.
 * Mounted from routes.ts before the generic `/api/docs/:docId` matcher.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DocActorRef, DocItem } from "@3pace/shared";
import type { ThreePaceStore } from "./db.ts";
import type { RemoteAccessConfig } from "./runtime/remote-access.ts";
import {
  listDocVersions,
  listTrash,
  purgeTrashGroup,
  readDocVersion,
  restoreDocVersion,
  restoreFromTrash,
  searchDocs,
  updateDocVersionFlags,
  type VaultFailure,
} from "./vault/doc-vault-ops.ts";
import { decideReviewHunk } from "./vault/review-hunks.ts";
import { archiveLegacyWorkbench } from "./vault/legacy-workbench-archive.ts";
import {
  evaluateDocAccess,
  requestDocApproval,
  resolveRequestActor,
  type VaultAccessLevel,
  type VaultActor,
} from "./vault/doc-access.ts";

export interface VaultRouteContext {
  method: string;
  pathname: string;
  url: URL;
  req: IncomingMessage;
  res: ServerResponse;
  store: ThreePaceStore;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, payload: unknown, req?: IncomingMessage) => void;
  matchPath: (pathname: string, pattern: string) => Record<string, string> | null;
  /** Outer remote-access config; used to tell loopback / paired callers from unpaired LAN ones. */
  remoteAccess: RemoteAccessConfig;
  /** Pushes a (restored) doc to P2P peers; optional */
  onDocsRestored?: (docs: DocItem[]) => void;
}

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const idempotencyCache = new Map<string, { at: number; status: number; payload: unknown }>();

function rememberIdempotent(key: string | null, status: number, payload: unknown): void {
  if (!key) return;
  const now = Date.now();
  for (const [k, v] of idempotencyCache) if (now - v.at > IDEMPOTENCY_TTL_MS) idempotencyCache.delete(k);
  idempotencyCache.set(key, { at: now, status, payload });
}

function actorRef(store: ThreePaceStore, actor: VaultActor): DocActorRef {
  const me = store.getSnapshotReadOnly().me;
  if (actor.botId) {
    const bot = store.getSnapshotReadOnly().bots.find((b) => b.id === actor.botId);
    return { kind: "bot", id: actor.botId, name: bot?.name ?? null };
  }
  if (actor.isLocal) return { kind: "person", id: me?.id ?? "u_me", name: me?.name ?? null };
  return { kind: "person", id: actor.id, name: null };
}

/** Live doc, else its trash copy (versions of trashed docs stay addressable for their owner). */
function findDocForAccess(store: ThreePaceStore, docId: string): DocItem | null {
  const live = store.getSnapshotReadOnly().docs.find((d) => d.id === docId) as DocItem | undefined;
  if (live) return live;
  const trashed = store.vault?.getTrashGroup(docId).find((e) => e.doc.id === docId)?.doc;
  return trashed ?? null;
}

/**
 * Authorizes `actor` for `level` on the doc. Returns true when allowed; otherwise it has already responded
 * (404 for unknown docs seen by remote callers, ActionCard + needsYou for denials).
 */
function authorize(ctx: VaultRouteContext, actor: VaultActor, docId: string, level: VaultAccessLevel): boolean {
  if (actor.untrusted) {
    sendPairingRequired(ctx);
    return false;
  }
  const doc = findDocForAccess(ctx.store, docId);
  if (!doc) {
    if (actor.isLocal && level !== "owner") return true; // let the op report its own DOC_NOT_FOUND / VERSION_NOT_FOUND
    failure(ctx, { ok: false, code: "DOC_NOT_FOUND", message: `Doc not found: ${docId}`, status: 404 });
    return false;
  }
  const decision = evaluateDocAccess(ctx.store.getSnapshotReadOnly(), doc, actor, level);
  if (decision.allowed) return true;
  ctx.sendJson(ctx.res, 200, requestDocApproval(ctx.store, doc, actor, level, decision.reason), ctx.req);
  return false;
}

/**
 * Trash restore / purge act on the whole group the URL doc belongs to (folder + descendants), so every
 * member is authorized. One approval card names the docs that blocked the operation; nothing is changed.
 */
function authorizeTrashGroup(ctx: VaultRouteContext, actor: VaultActor, docId: string, level: VaultAccessLevel): boolean {
  if (actor.untrusted) {
    sendPairingRequired(ctx);
    return false;
  }
  const group = ctx.store.vault?.getTrashGroup(docId) ?? [];
  if (group.length === 0) return authorize(ctx, actor, docId, level);
  const snap = ctx.store.getSnapshotReadOnly();
  const denied = group
    .map((entry) => ({ doc: entry.doc, decision: evaluateDocAccess(snap, entry.doc, actor, level) }))
    .filter((d) => !d.decision.allowed);
  if (denied.length === 0) return true;
  const names = denied.map((d) => `《${d.doc.title}》`).join("、");
  const verb = level === "owner" ? "彻底删除" : "恢复";
  const reason =
    denied.length === 1
      ? denied[0]!.decision.reason
      : `${verb}这组回收站内容需要对 ${names} 的${level === "owner" ? "所有者" : "编辑"}权限。`;
  const message = reason.includes(denied[0]!.doc.title) && denied.length === 1 ? reason : `${reason}（涉及 ${names}）`;
  ctx.sendJson(ctx.res, 200, requestDocApproval(ctx.store, denied[0]!.doc, actor, level, message), ctx.req);
  return false;
}

function sendPairingRequired(ctx: VaultRouteContext): void {
  const message = "需要手机配对令牌才能访问文档版本库与回收站";
  ctx.sendJson(ctx.res, 401, { ok: false, code: "PAIRING_REQUIRED", message, error: message }, ctx.req);
}

function failure(ctx: VaultRouteContext, f: VaultFailure): true {
  ctx.sendJson(ctx.res, f.status, { ok: false, code: f.code, message: f.message, error: f.message }, ctx.req);
  return true;
}

/** Returns true when the request was handled. */
export async function handleVaultRoute(ctx: VaultRouteContext): Promise<boolean> {
  const { method, pathname, url, store, res, req, sendJson, matchPath } = ctx;
  if (
    !pathname.startsWith("/api/docs/") &&
    !pathname.startsWith("/api/trash") &&
    !pathname.startsWith("/api/reviews/") &&
    pathname !== "/api/legacy/workbench/archive"
  ) {
    return false;
  }
  let params: Record<string, string> | null;
  let bodyCache: Record<string, unknown> | null = null;
  const body = async () => (bodyCache ??= await ctx.readBody());
  const snapNow = () => store.getSnapshotReadOnly();
  // Identity comes from the trusted request context only; `actorUserId` in query / body is ignored.
  const actor = resolveRequestActor(snapNow(), req, url, ctx.remoteAccess);
  const requestActor = () => actor;
  /** Unpaired LAN / proxied callers pass the outer gate when requireLanAuth=false, but never reach vault data. */
  const rejectUntrusted = (): boolean => (actor.untrusted ? (sendPairingRequired(ctx), true) : false);

  if (method === "GET" && pathname === "/api/docs/search") {
    if (rejectUntrusted()) return true;
    const q = url.searchParams.get("q") ?? "";
    const kind = url.searchParams.get("kind")?.trim() || null;
    const limit = Number(url.searchParams.get("limit") ?? "20");
    const actor = requestActor();
    const snap = snapNow();
    const result = searchDocs(store, q, {
      kind,
      limit: Number.isFinite(limit) ? limit : 20,
      canRead: (doc) => evaluateDocAccess(snap, doc, actor, "read").allowed,
    });
    sendJson(res, 200, { ok: true, ...result }, req);
    return true;
  }

  if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId/versions"))) {
    if (!authorize(ctx, requestActor(), params.docId!, "read")) return true;
    const before = url.searchParams.get("before");
    const limit = url.searchParams.get("limit");
    const out = listDocVersions(store, params.docId!, {
      before: before !== null && before !== "" ? Number(before) : undefined,
      limit: limit !== null && limit !== "" ? Number(limit) : undefined,
    });
    if (!out.ok) return failure(ctx, out);
    sendJson(res, 200, out, req);
    return true;
  }

  if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId/versions/:versionId"))) {
    if (!authorize(ctx, requestActor(), params.docId!, "read")) return true;
    const out = readDocVersion(store, params.docId!, params.versionId!);
    if (!out.ok) return failure(ctx, out);
    sendJson(res, 200, out, req);
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/versions/:versionId/restore"))) {
    const actor = requestActor();
    if (!authorize(ctx, actor, params.docId!, "write")) return true;
    const rawKey = req.headers["idempotency-key"];
    const key = typeof rawKey === "string" && rawKey.trim() ? `restore:${params.docId}:${params.versionId}:${rawKey.trim()}` : null;
    const cached = key ? idempotencyCache.get(key) : undefined;
    if (cached && Date.now() - cached.at <= IDEMPOTENCY_TTL_MS) {
      sendJson(res, cached.status, cached.payload, req);
      return true;
    }
    const out = restoreDocVersion(store, params.docId!, params.versionId!, actorRef(store, actor));
    if (!out.ok) return failure(ctx, out);
    const payload = { ok: true, headVersionId: out.headVersionId, doc: out.doc };
    rememberIdempotent(key, 200, payload);
    ctx.onDocsRestored?.([out.doc]);
    sendJson(res, 200, payload, req);
    return true;
  }

  if (method === "PATCH" && (params = matchPath(pathname, "/api/docs/:docId/versions/:versionId"))) {
    if (!authorize(ctx, requestActor(), params.docId!, "write")) return true;
    const flags = await body();
    const patch: { pinned?: boolean; label?: string | null } = {};
    if (typeof flags.pinned === "boolean") patch.pinned = flags.pinned;
    if (typeof flags.label === "string" || flags.label === null) patch.label = flags.label as string | null;
    const out = updateDocVersionFlags(store, params.docId!, params.versionId!, patch);
    if (!out.ok) return failure(ctx, out);
    sendJson(res, 200, out, req);
    return true;
  }

  if (method === "GET" && pathname === "/api/trash") {
    if (rejectUntrusted()) return true;
    const out = listTrash(store);
    if (!out.ok) return failure(ctx, out);
    const actor = requestActor();
    const snap = snapNow();
    const items = actor.isLocal
      ? out.items
      : out.items.filter((item) => {
          const root = store.vault?.getTrashGroup(item.rootDocId).find((e) => e.doc.id === item.rootDocId)?.doc;
          return Boolean(root && evaluateDocAccess(snap, root, actor, "read").allowed);
        });
    sendJson(res, 200, { ok: true, items }, req);
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/trash/:docId/restore"))) {
    if (!authorizeTrashGroup(ctx, requestActor(), params.docId!, "write")) return true;
    const out = restoreFromTrash(store, params.docId!);
    if (!out.ok) return failure(ctx, out);
    if (out.restoredIds.length) {
      const restoredSet = new Set(out.restoredIds);
      ctx.onDocsRestored?.(store.getSnapshot().docs.filter((d) => restoredSet.has(d.id)));
    }
    sendJson(res, 200, out, req);
    return true;
  }

  if (method === "DELETE" && (params = matchPath(pathname, "/api/trash/:docId"))) {
    if (!authorizeTrashGroup(ctx, requestActor(), params.docId!, "owner")) return true;
    const out = purgeTrashGroup(store, params.docId!);
    if (!out.ok) return failure(ctx, out);
    sendJson(res, 200, out, req);
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/reviews/:reviewId/hunks/:hunkId"))) {
    if (rejectUntrusted()) return true;
    const input = await body();
    const decision = input.decision === "accept" || input.decision === "reject" ? input.decision : null;
    if (!decision) {
      ctx.sendJson(res, 400, { ok: false, code: "BAD_REQUEST", message: "decision must be 'accept' or 'reject'" }, req);
      return true;
    }
    const reviewDocId = snapNow().reviewDiffs.find((r) => r.id === params!.reviewId)?.docId ?? null;
    if (reviewDocId && !authorize(ctx, requestActor(), reviewDocId, "write")) return true;
    const out = decideReviewHunk(store, params.reviewId!, params.hunkId!, decision);
    if (!out.ok) {
      sendJson(res, out.status, { ...out, error: out.message }, req);
      return true;
    }
    const docId = out.review.docId;
    const doc = docId ? store.getSnapshot().docs.find((d) => d.id === docId) : undefined;
    if (doc && decision === "reject") ctx.onDocsRestored?.([doc]);
    sendJson(res, 200, out, req);
    return true;
  }

  if (method === "POST" && pathname === "/api/legacy/workbench/archive") {
    if (rejectUntrusted()) return true;
    const input = await body();
    const out = archiveLegacyWorkbench(store, { dryRun: input.dryRun !== false, confirm: input.confirm === true });
    if (!out.ok) {
      sendJson(res, out.status, { ...out, error: out.message }, req);
      return true;
    }
    sendJson(res, 200, out, req);
    return true;
  }

  return false;
}
