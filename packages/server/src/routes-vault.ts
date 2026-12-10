/**
 * Track 0 HTTP surface: versions, trash, full-text search, per-hunk AI review, legacy archive.
 * Mounted from routes.ts before the generic `/api/docs/:docId` matcher.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { decideBoardReviewChecked, isBoardReview } from "./vault/board-decision.ts";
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
import { addDocsToProjectContext } from "./vault/project-context.ts";
import { decideFileOpHunk, evaluateFileOpWrite, fileOpDocId, proposeFileOpsReview } from "./vault/file-ops-review.ts";
import { archiveLegacyWorkbench, LEGACY_ARCHIVE_FOLDER_TITLE } from "./vault/legacy-workbench-archive.ts";
import {
  authorizeSheetReviewDecision,
  evaluateDocAccess,
  requestDocApproval,
  resolveRequestActor,
  ApprovalNoLongerValidError,
  spendBotOperationApproval,
  evaluateArchiveImportAccess,
  LEGACY_ARCHIVE_OPERATION,
  lookupBotOperationApproval,
  requestBotWriteApproval,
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
  /** Home directory holding `.harness3/workbench` (tests inject a temp dir; defaults to os.homedir()). */
  legacyHomeDir?: string;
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

  // Track 9: "加入项目上下文" — pin hosted docs into a project's knowledge base (authorized, all-or-nothing).
  if (method === "POST" && pathname === "/api/docs/project-context") {
    if (rejectUntrusted()) return true;
    const input = await body();
    const out = addDocsToProjectContext(store, { projectId: input.projectId, docIds: input.docIds, actor: requestActor() });
    if (!out.ok && out.code === "FORBIDDEN_NEEDS_APPROVAL") {
      sendJson(res, 200, requestDocApproval(store, out.doc, requestActor(), "write", out.message), req);
      return true;
    }
    if (!out.ok) {
      sendJson(res, out.status, { ok: false, code: out.code, message: out.message, error: out.message }, req);
      return true;
    }
    if (out.added.length) {
      const set = new Set(out.added);
      ctx.onDocsRestored?.(store.getSnapshot().docs.filter((d) => set.has(d.id)));
    }
    sendJson(res, 200, out, req);
    return true;
  }

  // Track 9: batch rename / move proposal (desktop tidy plan). Bots use the `propose_file_ops` tool.
  if (method === "POST" && pathname === "/api/reviews/file-ops") {
    if (rejectUntrusted()) return true;
    const input = await body();
    const out = proposeFileOpsReview(store, {
      ops: input.ops,
      threadId: typeof input.threadId === "string" ? input.threadId : null,
      botId: actor.botId ?? null,
      summary: typeof input.summary === "string" ? input.summary : undefined,
      actor: requestActor(),
    });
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
    const opDocId = fileOpDocId(snapNow(), params.reviewId!, params.hunkId!);
    if (opDocId) {
      // Every applied op is a write to its own doc: authorize that doc with the request actor (approval card for
      // a bot without doc-write). Rejecting writes nothing but still requires a trusted caller.
      // Accept = write on the source doc, write on the target folder and the project content policy of both;
      // the same check runs again inside the commit (a race cannot slip a write through).
      const opActor = requestActor();
      if (decision === "accept") {
        if (!authorize(ctx, opActor, opDocId, "write")) return true;
        const op = snapNow().reviewDiffs.find((r) => r.id === params!.reviewId)?.fileOps?.find((o) => o.hunkId === params!.hunkId);
        const denied = op ? evaluateFileOpWrite(snapNow(), op, opActor) : null;
        if (denied) {
          sendJson(res, 200, requestDocApproval(store, denied.doc, opActor, "write", denied.reason), req);
          return true;
        }
      }
      const out = decideFileOpHunk(store, params.reviewId!, params.hunkId!, decision, decision === "accept" ? opActor : undefined);
      if (!out.ok && out.code === "FORBIDDEN_NEEDS_APPROVAL") {
        const doc = findDocForAccess(store, opDocId);
        if (doc) {
          sendJson(res, 200, requestDocApproval(store, doc, opActor, "write", out.message), req);
          return true;
        }
      }
      if (!out.ok) {
        sendJson(res, out.status, { ...out, error: out.message }, req);
        return true;
      }
      if (out.doc) ctx.onDocsRestored?.([out.doc]);
      sendJson(res, 200, { ok: true, review: out.review }, req);
      return true;
    }
    // board proposals: the one checked decision path (identity, ACL, project policy, explicit scope, base versions)
    if (isBoardReview(store, params.reviewId!)) {
      const decided = decideBoardReviewChecked(store, requestActor(), { reviewId: params.reviewId!, decision, scope: [params.hunkId!] });
      if (decided.doc) ctx.onDocsRestored?.([decided.doc]);
      sendJson(res, decided.status, decided.payload, req);
      return true;
    }
    const reviewNow = snapNow().reviewDiffs.find((r) => r.id === params!.reviewId);
    const reviewDocId = reviewNow?.docId ?? null;
    if (reviewNow?.kind === "sheet" && reviewDocId) {
      // sheet cells: same gate as the batch and whole-review decisions (ACL + project sheet_write policy)
      const sheetDoc = snapNow().docs.find((d) => d.id === reviewDocId);
      const refused = sheetDoc ? authorizeSheetReviewDecision(store, requestActor(), sheetDoc) : null;
      if (refused) {
        sendJson(res, refused.status, refused.body, req);
        return true;
      }
    }
    if (reviewDocId && !authorize(ctx, requestActor(), reviewDocId, "write")) return true;
    const out = decideReviewHunk(store, params.reviewId!, params.hunkId!, decision, requestActor().id);
    if (!out.ok) {
      sendJson(res, out.status, { ...out, error: out.message }, req);
      return true;
    }
    const docId = out.review.docId;
    const doc = docId ? store.getSnapshot().docs.find((d) => d.id === docId) : undefined;
    // a board decision changes the board on accept too (the ghost lands)
    if (doc && (decision === "reject" || out.review.kind === "board")) ctx.onDocsRestored?.([doc]);
    sendJson(res, 200, out, req);
    return true;
  }

  if (method === "POST" && pathname === "/api/legacy/workbench/archive") {
    if (rejectUntrusted()) return true;
    const input = await body();
    const dryRun = input.dryRun !== false;
    const confirm = input.confirm === true;
    // A real import copies attachments and creates docs: authorize it (same doc-write rule as the vault write
    // routes) BEFORE scanning or writing. Dry-run previews stay read-only and need no approval.
    let approvedCardId: string | null = null;
    if (!dryRun && confirm) {
      const decision = evaluateArchiveImportAccess(snapNow(), actor);
      if (!decision.allowed) {
        if (!actor.botId) {
          sendJson(res, 403, { ok: false, code: "ARCHIVE_FORBIDDEN", message: decision.reason, error: decision.reason }, req);
          return true;
        }
        const presented = typeof input.approvedCardId === "string" ? input.approvedCardId.trim() : "";
        const lookup = presented ? lookupBotOperationApproval(snapNow(), actor.botId, presented, LEGACY_ARCHIVE_OPERATION) : "unusable";
        if (lookup === "denied") {
          const message = "你已拒绝该 Bot 导入旧工作台，未写入任何文档或附件。";
          sendJson(res, 409, { ok: false, code: "APPROVAL_DENIED", message, error: message, actionCardId: presented }, req);
          return true;
        }
        if (lookup === "pending") {
          const message = "导入旧工作台仍在等待你的确认。";
          sendJson(res, 200, { ok: false, status: "confirmation_required", code: "APPROVAL_PENDING", message, error: message, actionCardId: presented }, req);
          return true;
        }
        if (lookup !== "approved") {
          const botActor = { ...actor, botId: actor.botId };
          sendJson(res, 200, requestBotWriteApproval(store, botActor, LEGACY_ARCHIVE_FOLDER_TITLE, decision.reason, LEGACY_ARCHIVE_OPERATION), req);
          return true;
        }
        approvedCardId = presented;
      }
    }
    // The one-time approval is re-checked and spent INSIDE the import transaction: docs, provenance, the run
    // marker and the spent card commit together, and a failed import leaves the card usable for a retry.
    const spend = approvedCardId && actor.botId ? { botId: actor.botId, cardId: approvedCardId } : null;
    let out: ReturnType<typeof archiveLegacyWorkbench>;
    try {
      out = archiveLegacyWorkbench(store, {
        dryRun,
        confirm,
        ...(ctx.legacyHomeDir ? { homeDir: ctx.legacyHomeDir } : {}),
        ...(spend ? { onCommit: (snap) => spendBotOperationApproval(snap, spend.botId, spend.cardId, LEGACY_ARCHIVE_OPERATION) } : {}),
      });
    } catch (err) {
      if (err instanceof ApprovalNoLongerValidError) {
        sendJson(res, 409, { ok: false, code: err.code, message: err.message, error: err.message, actionCardId: approvedCardId }, req);
        return true;
      }
      throw err;
    }
    if (!out.ok) {
      sendJson(res, out.status, { ...out, error: out.message }, req);
      return true;
    }
    sendJson(res, 200, out, req);
    return true;
  }

  return false;
}
