import { execFile } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { isDesignContent } from "@3pace/canvas-core";
import type { ActionCardPayload, DocItem, InboxItem, RemoteDebugApprovalRule } from "@3pace/shared";
import {
  clearBotCliSessions,
  listActiveLocalBotProcesses,
  sanitizeDebugLine,
  stopLocalBotTurn,
} from "../ai/runner.ts";
import { saveUploadedAttachment } from "../attachments.ts";
import {
  clearOrCompactThread,
  deleteThreadMessage,
  dispatchBotToThread,
  pickMessageForBot,
  postThreadMessage,
  resolveActionCard,
  retryOrEditThreadMessage,
} from "../chat-engine.ts";
import type { handleEntityMutations } from "../crud-handlers.ts";
import type { ThreePaceStore } from "../db.ts";
import { requireTrustedActor, type GuardContext } from "../file-center-guards.ts";
import { normalizeFriendInput } from "../p2p/iroh.ts";
import type { registerP2pAndMiniAppRoutes } from "../routes-p2p-miniapp.ts";
import { recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { listWorkflowNetRuns, resolveWorkflowNetGate } from "../runtime/workflow-net.ts";
import { evaluateDocAccess, requestDocApproval, resolveRequestActor } from "../vault/doc-access.ts";
import { checkImageRevisionBody, imageRevisionPolicyCard } from "./assets-gates.ts";
import {
  authenticatedMessagePost,
  handleRenameFile,
  isThreadRemovedByPeer,
  messageSenderForRequest,
} from "./files.ts";
import { matchPath, sendJson } from "./http.ts";

export interface ThreadsMessagesRouteCtx {
  store: ThreePaceStore;
  crud: ReturnType<typeof handleEntityMutations>;
  p2pMiniApp: ReturnType<typeof registerP2pAndMiniAppRoutes>;
  remoteAccessCfg: RemoteAccessConfig;
  fcGuard: GuardContext;
}

export async function handleThreadsMessagesRoute(
  ctx: ThreadsMessagesRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, crud, p2pMiniApp, remoteAccessCfg, fcGuard } = ctx;
  let params: Record<string, string> | null = null;

  if (method === "POST" && pathname === "/api/inbox/bodies") {
    const rawIds = Array.isArray(body.ids) ? body.ids : [];
    const idSet = new Set(
      rawIds
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .slice(0, 60),
    );
    const bodies: Record<string, string> = {};
    if (idSet.size > 0) {
      const inboxList = store.getSnapshot().inbox ?? [];
      for (const item of inboxList) {
        if (!idSet.has(item.id)) continue;
        const rec = item as InboxItem & { body?: string };
        if (typeof rec.body === "string") {
          bodies[item.id] = rec.body;
        }
      }
    }
    sendJson(res, 200, { ok: true, bodies });
    return true;
  }
  if (method === "POST" && pathname === "/api/inbox/mark-all-read") {
    sendJson(res, 200, p2pMiniApp.sync.markAllInboxRead());
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/inbox/:id/respond"))) {
    const rawAction = String(body.action ?? "read").trim();
    const action: "accept" | "ignore" | "read" =
      rawAction === "accept" || rawAction === "ignore" ? rawAction : "read";
    const out = await p2pMiniApp.sync.respondInboxItem(params.id!, action);
    sendJson(res, out.ok ? 200 : 404, out);
    return true;
  }

  if (method === "PATCH" && pathname === "/api/me") {
    const updated = crud.patchMe(body);
    void p2pMiniApp.sync.broadcastProfileUpdate().catch(() => {});
    sendJson(res, 200, updated);
    return true;
  }

  if (method === "POST" && pathname === "/api/attachments") {
    // Optional provenance: an upload FOR a doc (e.g. a template image) is recorded against that doc when the
    // uploader may write it; bot renders later inline it by this provenance, never by template references.
    const forDocId = typeof body.docId === "string" ? body.docId.trim() : "";
    const forDoc = forDocId ? store.getSnapshotReadOnly().docs.find((d) => d.id === forDocId) : undefined;
    const uploader = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    const saved = saveUploadedAttachment(store, body);
    if (forDoc && evaluateDocAccess(store.getSnapshotReadOnly(), forDoc, uploader, "write").allowed) {
      try {
        if (saved.attachment.localPath) recordAttachmentSource(store.dataDir, path.basename(saved.attachment.localPath), { docId: forDoc.id });
      } catch {
        // without a record the image is simply not inlined for bots (fails closed)
      }
    }
    sendJson(res, 200, saved);
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/image-revision"))) {
    // Track 5 image editor: a lossless PNG / WebP (VP8L) revision of an image file doc (edit layers burned in). Order: write ACL
    // and the project content policy (approval cards, never a silent refusal) → the editing session's base version
    // is REQUIRED and must equal the head → the PNG is fully decoded (chunk CRCs, IHDR, exact inflated size, row
    // filters, IEND, no trailing bytes). Only then is a NEW attachment written and the doc repointed after a
    // checkpoint; any failure leaves the current attachment and version untouched.
    const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId);
    if (!doc) {
      sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: `Doc not found: ${params.docId}` });
      return true;
    }
    const trusted = requireTrustedActor(fcGuard);
    if (!trusted.ok) {
      sendJson(res, trusted.status, trusted.payload);
      return true;
    }
    const decision = evaluateDocAccess(store.getSnapshotReadOnly(), doc, trusted.actor, "write");
    if (!decision.allowed) {
      sendJson(res, 200, { ...requestDocApproval(store, doc, trusted.actor, "write", decision.reason) });
      return true;
    }
    const policyCard = imageRevisionPolicyCard(store, doc, trusted.actor);
    if (policyCard) {
      sendJson(res, 200, policyCard);
      return true;
    }
    if (!("baseVersionId" in body) || (body.baseVersionId !== null && typeof body.baseVersionId !== "string")) {
      sendJson(res, 400, { ok: false, code: "BASE_REQUIRED", error: "保存图片修订必须提供编辑会话的 baseVersionId（打开时的版本，尚无版本时为 null）。" });
      return true;
    }
    const checked = checkImageRevisionBody(doc, body);
    if (!checked.ok) {
      sendJson(res, 400, { ok: false, code: checked.code, error: checked.error });
      return true;
    }
    const head = store.vault?.getHead(doc.id)?.versionId ?? null;
    if (body.baseVersionId !== head) {
      sendJson(res, 409, { ok: false, code: "DIFF_STALE", error: "图片已在你打开后被修改，请重新打开后再保存。", headVersionId: head });
      return true;
    }
    const ext = checked.mime === "image/webp" ? ".webp" : ".png";
    const baseName = (doc.fileName || doc.title || "image").replace(/\.(png|jpe?g|webp|gif|bmp|avif|tiff?|heic)$/i, "");
    const saved = saveUploadedAttachment(store, { name: `${baseName}${ext}`, mimeType: checked.mime, dataBase64: checked.base64 });
    const storedName = path.basename(saved.attachment.localPath ?? "");
    let updated: DocItem | null = null;
    try {
      recordAttachmentSource(store.dataDir, storedName, { docId: doc.id });
      updated = store.mutate("image_revision", (snap, helpers) => {
        const d = snap.docs.find((x) => x.id === doc.id);
        if (!d) return null;
        helpers.checkpointDoc(d.id, "pre_image_revision");
        // the revision is always its own restorable version (never coalesced into a previous edit)
        helpers.allocateVersionId(d.id, {
          actorKind: trusted.actor.botId ? "bot" : "person",
          actorId: trusted.actor.botId ?? trusted.actor.id ?? null,
          reason: "image_revision",
          label: "图片编辑",
        });
        d.fileAttachmentId = saved.attachment.id;
        d.fileUrl = saved.attachment.url;
        d.fileMime = checked.mime;
        d.fileName = `${baseName}${ext}`;
        d.fileSizeBytes = saved.attachment.sizeBytes;
        // the edit layers are burned into the new bitmap; a layer scene over the old attachment is obsolete
        if (isDesignContent(d.content)) d.content = "";
        d.updatedAt = Date.now();
        return structuredClone(d);
      });
    } catch (err) {
      if (saved.attachment.localPath) fs.rmSync(saved.attachment.localPath, { force: true });
      throw err;
    }
    if (!updated) {
      if (saved.attachment.localPath) fs.rmSync(saved.attachment.localPath, { force: true });
      sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: `Doc not found: ${params.docId}` });
      return true;
    }
    void p2pMiniApp.sync.pushDocUpdate(updated).catch(() => {});
    sendJson(res, 200, { ok: true, doc: updated, attachmentId: saved.attachment.id, url: saved.attachment.url, width: checked.w, height: checked.h });
    return true;
  }

  if (method === "PATCH" && pathname === "/api/files/rename") {
    handleRenameFile(store, body, res);
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages"))) {
    const threadId = params.threadId!;
    if (isThreadRemovedByPeer(store, threadId)) {
      sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法继续发送消息" });
      return true;
    }
    const authed = authenticatedMessagePost(store, req, url, remoteAccessCfg, body);
    const result = postThreadMessage(store, threadId, authed.body, { capsuleReaders: authed.readers });
    const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
    if (
      result.ok &&
      result.message &&
      !("deduplicated" in result && result.deduplicated) &&
      (thread?.kind === "friend_dm" || thread?.kind === "group")
    ) {
      void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
    }
    sendJson(res, 200, result);
    return true;
  }
  if (method === "POST" && pathname === "/api/messages" && typeof body.threadId === "string" && body.threadId.trim()) {
    const threadId = body.threadId.trim();
    if (isThreadRemovedByPeer(store, threadId)) {
      sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法继续发送消息" });
      return true;
    }
    const authed = authenticatedMessagePost(store, req, url, remoteAccessCfg, body);
    const result = postThreadMessage(store, threadId, authed.body, { capsuleReaders: authed.readers });
    const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
    if (
      result.ok &&
      result.message &&
      !("deduplicated" in result && result.deduplicated) &&
      (thread?.kind === "friend_dm" || thread?.kind === "group")
    ) {
      void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
    }
    sendJson(res, 200, result);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:msgId/reactions"))) {
    const threadId = params.threadId!;
    const msgId = params.msgId!;
    const result = crud.toggleMessageReaction(
      threadId,
      msgId,
      body as { emoji?: string; userId?: string; userName?: string; avatar?: string | null },
    );
    if (!result.ok) {
      const status = typeof result.error === "string" && result.error.includes("not found") ? 404 : 400;
      sendJson(res, status, result);
      return true;
    }
    const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
    if (result.message && (thread?.kind === "friend_dm" || thread?.kind === "group")) {
      void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
    }
    sendJson(res, 200, result);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId/pick"))) {
    const botId = String(body.botId ?? "").trim();
    if (!botId) {
      sendJson(res, 400, { ok: false, error: "Missing botId" });
      return true;
    }
    sendJson(res, 200, pickMessageForBot(store, params.threadId!, params.messageId!, botId));
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId"))) {
    const deleted = deleteThreadMessage(store, params.threadId!, params.messageId!);
    p2pMiniApp.sync.recordDeletedMessageId(params.messageId!);
    sendJson(res, 200, deleted);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId/retry"))) {
    const text = typeof body.text === "string" ? body.text : undefined;
    const retryActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    if (retryActor.untrusted) {
      sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要手机配对令牌才能重试消息" });
      return true;
    }
    const retrier = messageSenderForRequest(store.getSnapshotReadOnly(), retryActor).senderUserId;
    sendJson(res, 200, retryOrEditThreadMessage(store, params.threadId!, params.messageId!, text, { retrierUserId: retrier }));
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/read"))) {
    const out = crud.markThreadRead(params.threadId!, {
      lastReadMessageId:
        typeof body.lastReadMessageId === "string"
          ? body.lastReadMessageId
          : body.lastReadMessageId === null
            ? null
            : undefined,
      lastReadAt: typeof body.lastReadAt === "number" ? body.lastReadAt : undefined,
    });
    if (out.thread.kind === "friend_dm" || out.thread.kind === "group") {
      void p2pMiniApp.sync.pushReadReceipt(out.thread, out.receipt).catch(() => {});
    }
    sendJson(res, 200, out);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/typing"))) {
    const snap = store.getSnapshotReadOnly();
    const typingActor = resolveRequestActor(snap, req, url, remoteAccessCfg);
    if (typingActor.untrusted) {
      sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌" });
      return true;
    }
    const threadId = params.threadId!;
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) {
      sendJson(res, 404, { ok: false, error: "Thread not found" });
      return true;
    }
    const sender = messageSenderForRequest(snap, typingActor);
    const userId = sender.senderUserId || snap.me.id;
    const userName =
      (typeof body.userName === "string" && body.userName.trim()) ||
      sender.senderName ||
      snap.me.name ||
      "我";
    const expiresAt = Date.now() + 3500;
    store.broadcast({
      type: "peer_typing",
      threadId,
      userId,
      userName,
      expiresAt,
      at: Date.now(),
    } as unknown as Parameters<typeof store.broadcast>[0]);
    if (thread.kind === "friend_dm" || thread.kind === "group") {
      void p2pMiniApp.sync.sendTypingSignal?.(threadId, userName).catch(() => {});
    }
    sendJson(res, 200, { ok: true, threadId, expiresAt });
    return true;
  }
  if (method === "POST" && pathname === "/api/threads/ephemeral") {
    sendJson(res, 200, crud.createEphemeralThread(body as { botId?: string }));
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/threads/ephemeral/:threadId"))) {
    sendJson(res, 200, crud.deleteEphemeralThread(params.threadId!));
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/clear"))) {
    sendJson(res, 200, clearOrCompactThread(store, params.threadId!, "clear"));
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/compact"))) {
    sendJson(res, 200, clearOrCompactThread(store, params.threadId!, "compact"));
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/threads/:threadId"))) {
    sendJson(
      res,
      200,
      crud.patchThread(
        params.threadId!,
        body as {
          pinned?: boolean;
          hidden?: boolean;
          markRead?: boolean;
          unreadCount?: number;
          loopEnabled?: boolean;
          loopMaxRounds?: number | null;
        },
      ),
    );
    return true;
  }
  if (
    (method === "POST" && (params = matchPath(pathname, "/api/messages/:messageId/pin"))) ||
    (method === "PATCH" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId")))
  ) {
    if (typeof body.text === "string" && params.threadId) {
      const edited = store.mutate("message_edited", (snap) => {
        const m = (snap.messagesByThread[params!.threadId!] ?? []).find((x) => x.id === params!.messageId);
        if (!m) return null;
        m.text = String(body.text);
        m.editedAt = Date.now();
        return m;
      });
      if (!edited) {
        sendJson(res, 404, { ok: false, error: `Message not found: ${params.messageId}` });
        return true;
      }
      if (body.pinned === undefined) {
        sendJson(res, 200, { ok: true, message: edited });
        return true;
      }
    }
    sendJson(res, 200, crud.pinMessage(params.messageId!, body as { pinned?: boolean }));
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/action-cards/:cardId/resolve"))) {
    const resolution = String(body.resolution ?? body.decision ?? body.status ?? "approved_once") as Exclude<ActionCardPayload["status"], "pending">;
    const actor =
      typeof body.actorId === "string" || typeof body.actorName === "string"
        ? {
            actorId: typeof body.actorId === "string" ? body.actorId : undefined,
            actorName: typeof body.actorName === "string" ? body.actorName : undefined,
          }
        : undefined;
    const cardId = params.cardId!;
    // Anti-Self-Approval Lock for remote_debug_approval cards while under active incoming Remote Screen Control
    const snapForCard = store.getSnapshot();
    type RemoteDebugActionCard = Omit<ActionCardPayload, "kind"> & {
      kind: string;
      remoteDebugRequest?: {
        friendId: string;
        opKind?: "read" | "write";
        scope?: RemoteDebugApprovalRule["scope"];
        pattern?: string;
      };
    };
    let targetActionCard: RemoteDebugActionCard | null = null;
    for (const msgs of Object.values(snapForCard.messagesByThread)) {
      const found = msgs.find((m) => m.actionCard?.id === cardId);
      if (found?.actionCard) {
        targetActionCard = found.actionCard as unknown as RemoteDebugActionCard;
        break;
      }
    }
    if (targetActionCard && targetActionCard.kind === "remote_debug_approval") {
      const hasActiveIncomingRc = p2pMiniApp.sync
        .listIncomingRemoteControlSessions()
        .some((s) => s.status === "active");
      const rawAuth = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
      const bearerMatch = rawAuth.match(/^Bearer\s+(.+)$/i);
      const hasPairedMobileToken = Boolean(
        bearerMatch?.[1] && remoteAccessCfg.pairToken && bearerMatch[1].trim() === remoteAccessCfg.pairToken,
      );
      const remoteIp = (req.socket?.remoteAddress ?? "").trim();
      const hasProxyHdr = Boolean(req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
      const isLoopbackDirect =
        !hasProxyHdr &&
        (!remoteIp ||
          remoteIp === "127.0.0.1" ||
          remoteIp === "::1" ||
          remoteIp === "::ffff:127.0.0.1");
      const isDesktopOrigin = isLoopbackDirect && !hasPairedMobileToken;
      if (hasActiveIncomingRc && isDesktopOrigin) {
        sendJson(res, 403, {
          ok: false,
          code: "REMOTE_CONTROL_ACTIVE_APPROVAL_LOCKED",
          error: "当前正在被远程控制屏幕，禁止在桌面端确认高危审批，请在手机 3pace 上确认",
        });
        return true;
      }
      if (resolution === "approved_always" && targetActionCard.remoteDebugRequest?.friendId) {
        const reqMeta = targetActionCard.remoteDebugRequest;
        store.mutate("remote_debug_permanent_rule_add", (snap) => {
          const rules = (snap.me.remoteDebugPermanentRules ??= []);
          const newRule: RemoteDebugApprovalRule = {
            id: `rdr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            friendId: reqMeta.friendId,
            scope: reqMeta.scope ?? (reqMeta.opKind === "read" ? "read" : "write"),
            ...(reqMeta.pattern ? { pattern: reqMeta.pattern } : {}),
            createdAt: Date.now(),
          };
          rules.push(newRule);
        });
      }
    }
    // If this ActionCard belongs to a paused WorkflowNetRun gate, resume/reject the DAG directly
    // without triggering resolveActionCard's execution_plan silentResume bot turn.
    const pendingWfRun = listWorkflowNetRuns(store).find(
      (r) => r.status === "waiting_gate" && r.pendingGateCardId === cardId,
    );
    if (pendingWfRun) {
      const gateDecision = resolution === "denied" ? "reject" : "approve";
      const gateRes = await resolveWorkflowNetGate(store, pendingWfRun.id, {
        decision: gateDecision,
        comment: typeof body.comment === "string" ? body.comment : undefined,
      });
      sendJson(res, gateRes.status ?? (gateRes.ok ? 200 : 400), {
        ok: gateRes.ok,
        workflowNetRun: gateRes.run,
        ...(gateRes.error ? { error: gateRes.error } : {}),
      });
      return true;
    }
    sendJson(res, 200, resolveActionCard(store, params.cardId!, resolution, actor));
    return true;
  }

  if (method === "POST" && pathname === "/api/projects") {
    const created = crud.createProject(body);
    if (created.project.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendProjectInvite(created.project).catch(() => {});
    }
    sendJson(res, 200, created);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/projects/:projectId/permissions"))) {
    const added = crud.addProjectCustomPermission(params.projectId!, body);
    if (added.project.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendProjectInvite(added.project).catch(() => {});
    }
    sendJson(res, 200, added);
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/projects/:projectId/permissions/:permId"))) {
    const removed = crud.deleteProjectCustomPermission(params.projectId!, params.permId!);
    if (removed.project.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendProjectInvite(removed.project).catch(() => {});
    }
    sendJson(res, 200, removed);
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId/permissions"))) {
    const updated = crud.patchProjectPermissions(params.projectId!, body);
    if (updated.project.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
    }
    sendJson(res, 200, updated);
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId/roles"))) {
    const updated = crud.patchProjectRoles(params.projectId!, body);
    if (updated.project.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
    }
    sendJson(res, 200, updated);
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId"))) {
    const prevProject = store.getSnapshot().projects.find((p) => p.id === params!.projectId);
    const prevMemberFriendIds = prevProject ? [...prevProject.memberFriendIds] : [];
    const updated = crud.patchProject(params.projectId!, body);
    const nextSet = new Set(updated.project.memberFriendIds);
    const removedFriendIds = prevMemberFriendIds.filter((id) => !nextSet.has(id));
    const shouldBroadcastProjectSync =
      "normDocs" in body ||
      "sharedMarkdown" in body ||
      "name" in body ||
      "description" in body ||
      "botIds" in body ||
      "memberBotIds" in body ||
      "contentPolicy" in body ||
      "permissions" in body ||
      "customPermissions" in body ||
      "memberFriendIds" in body;
    if (shouldBroadcastProjectSync && updated.project.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
    }
    if (removedFriendIds.length > 0) {
      const projectGroupIds = store
        .getSnapshot()
        .groups.filter((g) => g.projectId === updated.project.id)
        .map((g) => g.id);
      void p2pMiniApp.sync
        .sendProjectRemove(updated.project, removedFriendIds, { groupIds: projectGroupIds })
        .catch(() => {});
      for (const item of updated.cascadedGroupRemovals ?? []) {
        if (item.removedFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupRemove(item.groupId, item.removedFriendIds).catch(() => {});
        }
      }
    }
    sendJson(res, 200, updated);
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/projects/:projectId"))) {
    const deleted = crud.deleteProject(params.projectId!);
    if (deleted.memberFriendIds.length > 0) {
      void p2pMiniApp.sync
        .sendProjectRemove(
          { id: params.projectId!, name: deleted.projectName },
          deleted.memberFriendIds,
          { groupIds: deleted.groupIds },
        )
        .catch(() => {});
    }
    sendJson(res, 200, deleted);
    return true;
  }

  if (method === "POST" && pathname === "/api/friends") {
    const rawFriendInput = String(
      body.irohNodeId ?? body.uri ?? body.friendQrUri ?? body.card ?? body.nodeCard ?? body.nodeId ?? "",
    ).trim();
    const normalizedFriend = normalizeFriendInput(rawFriendInput);
    const friendBody = {
      ...body,
      ...(normalizedFriend.nodeCard ? { irohNodeId: normalizedFriend.nodeCard } : {}),
      ...(!(typeof body.name === "string" && body.name.trim()) && normalizedFriend.name
        ? { name: normalizedFriend.name }
        : {}),
    };
    const created = crud.createFriend(friendBody);
    const greeting = typeof body.greeting === "string" ? body.greeting : undefined;
    const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
    const p2pDelivery = await p2pMiniApp.sync
      .sendFriendRequest(created.friend, { timeoutMs: 3_500, greeting, peerUrl })
      .catch((e) => ({ ok: false, error: String(e) }));
    sendJson(res, 200, { ...created, p2pDelivery });
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/friends/:friendId"))) {
    sendJson(res, 200, crud.patchFriend(params.friendId!, body));
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/friends/:friendId"))) {
    const existingFriend = store.getSnapshot().friends.find((f) => f.id === params!.friendId);
    if (existingFriend) {
      await p2pMiniApp.sync.sendFriendRemove(existingFriend, { timeoutMs: 3_000 }).catch(() => {});
    }
    const deleted = crud.deleteFriend(params.friendId!);
    if (deleted.irohNodeId) {
      p2pMiniApp.sync.forgetPeer(deleted.irohNodeId, { keepFriendRemoveOutbox: true });
    }
    sendJson(res, 200, deleted);
    return true;
  }

  if (method === "POST" && pathname === "/api/groups") {
    const created = crud.createGroup(body);
    if (created.group.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendGroupInvite(created.group).catch(() => {});
    }
    sendJson(res, 200, created);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/groups/:groupId/leave"))) {
    const left = crud.leaveGroup(params.groupId!);
    if (left.memberFriendIds.length > 0) {
      void p2pMiniApp.sync
        .sendGroupRemove(params.groupId!, left.memberFriendIds, { selfLeave: true })
        .catch(() => {});
    }
    sendJson(res, 200, left);
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/groups/:groupId/shared-screen"))) {
    sendJson(res, 200, crud.patchGroupSharedScreen(params.groupId!, body));
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/groups/:groupId"))) {
    const prevGroup = store.getSnapshot().groups.find((g) => g.id === params!.groupId);
    const prevMemberFriendIds = prevGroup ? [...prevGroup.memberFriendIds] : [];
    const updated = crud.patchGroup(params.groupId!, body);
    const nextSet = new Set(updated.group.memberFriendIds);
    const removedFriendIds = prevMemberFriendIds.filter((id) => !nextSet.has(id));
    const shouldBroadcastGroupSync =
      "memberBotIds" in body ||
      "memberFriendIds" in body ||
      "name" in body ||
      "normDocs" in body ||
      "projectId" in body;
    if (shouldBroadcastGroupSync && updated.group.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendGroupInvite(updated.group).catch(() => {});
    }
    if (removedFriendIds.length > 0) {
      void p2pMiniApp.sync.sendGroupRemove(updated.group.id, removedFriendIds).catch(() => {});
    }
    sendJson(res, 200, updated);
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/groups/:groupId"))) {
    const deleted = crud.deleteGroup(params.groupId!);
    if (deleted.memberFriendIds.length > 0) {
      void p2pMiniApp.sync.sendGroupRemove(params.groupId!, deleted.memberFriendIds).catch(() => {});
    }
    sendJson(res, 200, deleted);
    return true;
  }

  if (method === "POST" && pathname === "/api/onboarding") {
    const out = crud.completeOnboarding(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/bots") {
    sendJson(res, 200, crud.createBot(body));
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/dispatch"))) {
    const out = dispatchBotToThread(store, {
      fromBotId: params.botId!,
      targetThreadId: typeof body.targetThreadId === "string" ? body.targetThreadId : undefined,
      targetGroupId: typeof body.targetGroupId === "string" ? body.targetGroupId : undefined,
      targetGroupName: typeof body.targetGroupName === "string" ? body.targetGroupName : undefined,
      text: String(body.text ?? ""),
      workMode: body.workMode === "dispatch" ? "dispatch" : body.workMode === "chat" ? "chat" : undefined,
      dispatchStrategy: typeof body.dispatchStrategy === "string" ? body.dispatchStrategy : undefined,
      handoffWorkflowMode:
        body.handoffWorkflowMode === "discuss" || body.handoffWorkflowMode === "execute"
          ? body.handoffWorkflowMode
          : undefined,
      reportBackThreadId: typeof body.reportBackThreadId === "string" ? body.reportBackThreadId : undefined,
      hopDepth: typeof body.hopDepth === "number" ? body.hopDepth : undefined,
    });
    const status = out.ok
      ? 200
      : out.error?.includes("无权")
        ? 403
        : out.error?.includes("not found") || out.error?.includes("未找到")
          ? 404
          : 400;
    sendJson(res, status, out);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-stop"))) {
    const botId = params.botId!;
    const bot = store.getSnapshot().bots.find((b) => b.id === botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
      return true;
    }
    if (bot.isRemoteFriendBot) {
      const remoteRes = await p2pMiniApp.sync.stopRemoteBotTurn(botId);
      sendJson(res, remoteRes.status, remoteRes);
      return true;
    }
    const stopped = stopLocalBotTurn(store, botId);
    sendJson(res, 200, { ok: true, stopped, botId: bot.id, botName: bot.name });
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-exec"))) {
    const botId = params.botId!;
    const bot = store.getSnapshot().bots.find((b) => b.id === botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
      return true;
    }
    const command = typeof body.command === "string" ? body.command.trim() : "";
    const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;
    if (!command) {
      sendJson(res, 400, { ok: false, error: "command is required" });
      return true;
    }
    if (bot.isRemoteFriendBot) {
      const remoteRes = await p2pMiniApp.sync.execRemoteBotCommand(botId, { command, cwd });
      sendJson(res, remoteRes.status, remoteRes);
      return true;
    }
    const shellBin = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const shellArgs = process.platform === "win32" ? ["/c", command] : ["-c", command];
    const execOutcome = await new Promise<{ ok: boolean; exitCode: number; stdout: string; stderr: string }>((resolve) => {
      execFile(
        shellBin,
        shellArgs,
        { ...(cwd && fs.existsSync(cwd) ? { cwd } : {}), timeout: 15_000, maxBuffer: 512 * 1024 },
        (err, stdout, stderr) => {
          const sanitizeBlock = (raw: string): string =>
            String(raw || "")
              .split(/\r?\n/)
              .map((line) => sanitizeDebugLine(line))
              .join("\n")
              .slice(0, 16_000);
          const exitCode =
            err && typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === "number"
              ? ((err as unknown as { code: number }).code)
              : err
                ? 1
                : 0;
          resolve({
            ok: !err,
            exitCode,
            stdout: sanitizeBlock(stdout),
            stderr: sanitizeBlock(stderr || (err && !stderr ? err.message : "")),
          });
        },
      );
    });
    sendJson(res, 200, execOutcome);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-kill-process"))) {
    const botId = params.botId!;
    const bot = store.getSnapshot().bots.find((b) => b.id === botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
      return true;
    }
    const pid = typeof body.pid === "number" && Number.isInteger(body.pid) ? body.pid : 0;
    if (pid <= 0) {
      sendJson(res, 400, { ok: false, error: "Valid pid is required" });
      return true;
    }
    if (bot.isRemoteFriendBot) {
      const remoteRes = await p2pMiniApp.sync.killRemoteBotProcess(botId, pid);
      sendJson(res, remoteRes.status, remoteRes);
      return true;
    }
    const matched = listActiveLocalBotProcesses(store).find((p) => p.pid === pid);
    if (!matched) {
      sendJson(res, 404, { ok: false, error: `Active 3pace bot process not found for pid=${pid}` });
      return true;
    }
    let killed = false;
    try {
      process.kill(pid, "SIGTERM");
      killed = true;
    } catch {
      killed = false;
    }
    sendJson(res, 200, { ok: true, killed, pid });
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-reset"))) {
    const botId = params.botId!;
    const bot = store.getSnapshot().bots.find((b) => b.id === botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
      return true;
    }
    if (bot.isRemoteFriendBot) {
      const remoteRes = await p2pMiniApp.sync.resetRemoteBotSession(botId);
      sendJson(res, remoteRes.status, remoteRes);
      return true;
    }
    const clearedSessions = clearBotCliSessions(store, botId);
    sendJson(res, 200, { ok: true, botId: bot.id, botName: bot.name, clearedSessions });
    return true;
  }
  if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId"))) {
    const snap = store.getSnapshotReadOnly();
    const actor = resolveRequestActor(snap, req, url, remoteAccessCfg);
    if (actor.untrusted) {
      sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能读取助手详情" });
      return true;
    }
    const bot = snap.bots.find((b) => b.id === params!.botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${params.botId}` });
      return true;
    }
    const isOwner = actor.isLocal && !actor.botId;
    const outBot = isOwner ? bot : { ...bot, memoryOwnerPrivate: "" };
    sendJson(res, 200, { ok: true, bot: outBot });
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/bots/:botId"))) {
    const patched = crud.patchBot(params.botId!, body);
    if (patched.ok && patched.bot && !patched.bot.isRemoteFriendBot) {
      const P2P_BOT_PROFILE_FIELDS = [
        "avatarShape",
        "avatarColor",
        "avatarUrl",
        "name",
        "title",
        "model",
        "engine",
        "mascotExpression",
      ];
      const hasVisibleProfileChange = P2P_BOT_PROFILE_FIELDS.some(
        (key) => (body as Record<string, unknown>)[key] !== undefined,
      );
      if (hasVisibleProfileChange) {
        void p2pMiniApp.sync.syncBotProfileToPeers(patched.bot.id).catch(() => {});
      }
    }
    sendJson(res, 200, patched);
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/bots/:botId"))) {
    const deleted = crud.deleteBot(params.botId!);
    if (deleted.ok && Array.isArray(deleted.affectedGroupIds) && deleted.affectedGroupIds.length > 0) {
      const snapAfter = store.getSnapshot();
      for (const gid of deleted.affectedGroupIds) {
        const grp = snapAfter.groups.find((g) => g.id === gid);
        if (grp && grp.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupInvite(grp).catch(() => {});
        }
      }
    }
    sendJson(res, 200, deleted);
    return true;
  }

  return false;
}
