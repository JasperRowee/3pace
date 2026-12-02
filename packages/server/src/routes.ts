import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ActionCardPayload, ModuleRoutingRule } from "@3pace/shared";
import { saveModelDomainPrefs, syncArtificialAnalysisScoreboard } from "./ai/aa-sync.ts";
import { saveAaApiKey } from "./ai/engines.ts";
import { type ModelLabArenaInput, runModelLabArena } from "./ai/runner.ts";
import { saveUploadedAttachment, serveAttachmentFile } from "./attachments.ts";
import {
  clearOrCompactThread,
  deleteThreadMessage,
  pickMessageForBot,
  postThreadMessage,
  resolveActionCard,
  resolveReviewDiff,
  retryOrEditThreadMessage,
  stopThreadAndClearQueues,
} from "./chat-engine.ts";
import { renderBotAvatarSvg } from "./avatar-svg.ts";
import { handleEntityMutations } from "./crud-handlers.ts";
import type { ThreePaceStore } from "./db.ts";
import {
  type ExportSelectionOptions,
  buildSelectiveRedactedExport,
  getFileGitDiff,
  resolveSafeMountedFile,
  scanMountedFolderTree,
} from "./fs-ops.ts";
import type { IrohP2pEngine } from "./p2p/iroh.ts";
import { handleComposioGetRoute, handleComposioMutationRoute } from "./routes-composio.ts";
import { handleExtendedGetRoute, handleExtendedMutationRoute } from "./routes-ext.ts";
import { registerP2pAndMiniAppRoutes } from "./routes-p2p-miniapp.ts";
import { handleSettingsGetRoute, handleSettingsMutationRoute } from "./routes-settings.ts";
import { handleVoiceAndUpdaterGetRoute, handleVoiceAndUpdaterMutationRoute } from "./routes-voice-updater.ts";
import { controlRealProcess, execRealProcessCommand } from "./runtime/process-runner.ts";
import {
  listMobilePushDevices,
  notifyPairedMobiles,
  redactPushToken,
  registerMobilePushDevice,
  removeMobilePushDevice,
} from "./runtime/push-notify.ts";
import { executeRoutineNow } from "./runtime/scheduler.ts";
import { getSystemPermissionsStatus, requestMacPermission } from "./system-permissions.ts";
import { TOOL_DESCRIPTORS, type ToolInvokeInput, invokeRegisteredTool } from "./tool-registry.ts";

const ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:15300",
  "http://localhost:15300",
]);

export function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.has(origin) || /^http:\/\/(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+):(15300|19300)$/.test(origin))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:15300");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept");
  res.setHeader("Access-Control-Allow-Credentials", "true");
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function matchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i++) {
    const pat = patParts[i]!;
    const seg = pathParts[i]!;
    if (pat.startsWith(":")) {
      params[pat.slice(1)] = decodeURIComponent(seg);
    } else if (pat !== seg) {
      return null;
    }
  }
  return params;
}

export function createRequestHandler(store: ThreePaceStore, getPort: () => number, p2pEngine?: IrohP2pEngine) {
  const crud = handleEntityMutations(store);
  const p2pMiniApp = registerP2pAndMiniAppRoutes(null, { store, p2p: p2pEngine });
  p2pMiniApp.sync.startBackgroundPullSync();

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    applyCorsHeaders(req, res);
    const method = (req.method || "GET").toUpperCase();
    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const { pathname } = url;

    try {
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, { ok: true, service: "@3pace/server", port: getPort(), dataDir: store.dataDir, journalMode: store.getJournalMode(), at: Date.now() });
        return;
      }

      if (method === "GET" && pathname === "/api/avatar.svg") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.end(renderBotAvatarSvg(url.searchParams));
        return;
      }

      if (method === "GET" && pathname === "/api/bootstrap") {
        sendJson(res, 200, store.getSnapshot());
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify({ type: "ready", at: Date.now() })}\n\n`);
        const unsubscribe = store.subscribe((evt) => {
          res.write(`data: ${JSON.stringify(evt)}\n\n`);
        });
        const heartbeat = setInterval(() => {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        }, 15_000);
        heartbeat.unref?.();
        req.on("close", () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
        return;
      }

      if (method === "GET" && pathname === "/api/tools") {
        sendJson(res, 200, { ok: true, tools: TOOL_DESCRIPTORS });
        return;
      }

      if (method === "GET" && pathname === "/api/core-workflows") {
        sendJson(res, 200, { ok: true, coreWorkflows: store.getSnapshot().coreWorkflows ?? [] });
        return;
      }

      if (method === "GET" && pathname === "/api/model-lab/domain-prefs") {
        sendJson(res, 200, { ok: true, modelDomainPrefs: store.getSnapshot().modelDomainPrefs });
        return;
      }

      if (method === "GET" && pathname === "/api/system/permissions") {
        sendJson(res, 200, getSystemPermissionsStatus());
        return;
      }

      if (method === "GET" && pathname === "/api/p2p/profile") {
        sendJson(res, 200, p2pMiniApp.sync.getLocalProfilePayload());
        return;
      }

      if (method === "GET" && pathname === "/api/mobile/push/status") {
        const devices = listMobilePushDevices(store.dataDir).map((d) => ({
          ...d,
          pushToken: redactPushToken(d.pushToken),
        }));
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (method === "GET") {
        const extGet = await handleExtendedGetRoute(store, p2pEngine, pathname);
        if (extGet.handled) return sendJson(res, extGet.status ?? 200, extGet.payload);
        const voiceUpdGet = handleVoiceAndUpdaterGetRoute(pathname, { store, updaterBaseDir: store.dataDir });
        if (voiceUpdGet.handled) return sendJson(res, voiceUpdGet.status ?? 200, voiceUpdGet.payload);
        const settingsGet = await handleSettingsGetRoute(store, getPort, pathname);
        if (settingsGet.handled) return sendJson(res, settingsGet.status ?? 200, settingsGet.payload);
        const composioGet = await handleComposioGetRoute(store, pathname);
        if (composioGet.handled) return sendJson(res, composioGet.status ?? 200, composioGet.payload);
        const p2pGet = await p2pMiniApp.handleGet(pathname, url.searchParams);
        if (p2pGet.handled) return sendJson(res, p2pGet.status ?? 200, p2pGet.payload);
      }

      let params: Record<string, string> | null = null;

      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:attId/:filename"))) {
        const served = serveAttachmentFile(store, params.attId!, params.filename!, req, res);
        if (!served) sendJson(res, 404, { ok: false, error: "Attachment not found" });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/folders/:folderId/tree"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const tree = scanMountedFolderTree(folder, 4);
        sendJson(res, 200, { ok: true, folder, tree, nodes: tree });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = url.searchParams.get("path") || "";
        const resolved = resolveSafeMountedFile(folder, reqPath);
        const content = fs.readFileSync(resolved.absolutePath, "utf8");
        const gitDiff = getFileGitDiff(folder, resolved.relativePath);
        sendJson(res, 200, { ok: true, ...resolved, content, gitDiff });
        return;
      }

      const body = method === "DELETE" ? {} : await readJsonBody(req);

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/stop"))) {
        const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
        sendJson(res, 200, stopThreadAndClearQueues(store, params.threadId!, botId));
        return;
      }

      const extMut = handleExtendedMutationRoute(store, p2pEngine, method, pathname, body, matchPath);
      if (extMut.handled) return sendJson(res, extMut.status ?? 200, extMut.payload);
      const voiceUpdMut = await handleVoiceAndUpdaterMutationRoute(method, pathname, body, { store, updaterBaseDir: store.dataDir });
      if (voiceUpdMut.handled) return sendJson(res, voiceUpdMut.status ?? 200, voiceUpdMut.payload);
      const settingsMut = await handleSettingsMutationRoute(store, method, pathname, body, matchPath);
      if (settingsMut.handled) return sendJson(res, settingsMut.status ?? 200, settingsMut.payload);
      const composioMut = await handleComposioMutationRoute(store, method, pathname, body, matchPath);
      if (composioMut.handled) return sendJson(res, composioMut.status ?? 200, composioMut.payload);
      const p2pMut = await p2pMiniApp.handleMutation(method, pathname, body, matchPath);
      if (p2pMut.handled) return sendJson(res, p2pMut.status ?? 200, p2pMut.payload);

      if (method === "POST" && pathname === "/api/mobile/push/register") {
        const device = registerMobilePushDevice(
          {
            deviceId: String(body.deviceId ?? ""),
            deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
            pushToken: String(body.pushToken ?? ""),
            gatewayUrl: String(body.gatewayUrl ?? ""),
          },
          store.dataDir,
        );
        sendJson(res, 200, {
          ok: true,
          device: { ...device, pushToken: redactPushToken(device.pushToken) },
        });
        return;
      }
      if (method === "POST" && pathname === "/api/mobile/push/test") {
        const pushRes = await notifyPairedMobiles({ kind: "test" }, { baseDir: store.dataDir });
        sendJson(res, 200, pushRes);
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/mobile/push/:deviceId"))) {
        const removed = removeMobilePushDevice(params.deviceId!, store.dataDir);
        sendJson(res, 200, { ok: true, removed });
        return;
      }

      if (method === "POST" && pathname === "/api/p2p/profile") {
        sendJson(res, 200, p2pMiniApp.sync.getLocalProfilePayload());
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/profile/lookup") {
        const nodeCard = String(body.nodeCard ?? body.nodeId ?? body.shareCard ?? "").trim();
        const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
        const timeoutMs = typeof body.timeoutMs === "number" ? body.timeoutMs : undefined;
        const lookedUp = await p2pMiniApp.sync.lookupPeerProfile(nodeCard, { peerUrl, timeoutMs });
        sendJson(res, 200, lookedUp);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/friend-request") {
        const out = p2pMiniApp.sync.handleIncomingFriendRequest(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/friend-accept") {
        const out = p2pMiniApp.sync.handleIncomingFriendAccept(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/friend-remove") {
        const out = p2pMiniApp.sync.handleIncomingFriendRemove(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/group-invite") {
        const out = p2pMiniApp.sync.handleIncomingGroupInvite(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/group-remove") {
        const out = p2pMiniApp.sync.handleIncomingGroupRemove(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/project-invite") {
        const out = p2pMiniApp.sync.handleIncomingProjectInvite(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/project-remove") {
        const out = p2pMiniApp.sync.handleIncomingProjectRemove(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/profile-update") {
        const out = p2pMiniApp.sync.handleIncomingProfileUpdate(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/doc") {
        const out = p2pMiniApp.sync.handleIncomingDocSync(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      if (method === "POST" && pathname === "/api/inbox/mark-all-read") {
        sendJson(res, 200, p2pMiniApp.sync.markAllInboxRead());
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/inbox/:id/respond"))) {
        const rawAction = String(body.action ?? "read").trim();
        const action: "accept" | "ignore" | "read" =
          rawAction === "accept" || rawAction === "ignore" ? rawAction : "read";
        const out = await p2pMiniApp.sync.respondInboxItem(params.id!, action);
        sendJson(res, out.ok ? 200 : 404, out);
        return;
      }

      if (method === "PATCH" && pathname === "/api/me") {
        const updated = crud.patchMe(body);
        void p2pMiniApp.sync.broadcastProfileUpdate().catch(() => {});
        sendJson(res, 200, updated);
        return;
      }

      if (method === "POST" && pathname === "/api/attachments") {
        sendJson(res, 200, saveUploadedAttachment(store, body));
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages"))) {
        const threadId = params.threadId!;
        if (isThreadRemovedByPeer(store, threadId)) {
          sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法继续发送消息" });
          return;
        }
        const result = postThreadMessage(store, threadId, normalizeMessagePostBody(body));
        const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
        if (result.ok && result.message && (thread?.kind === "friend_dm" || thread?.kind === "group")) {
          void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
        }
        sendJson(res, 200, result);
        return;
      }
      if (method === "POST" && pathname === "/api/messages" && typeof body.threadId === "string" && body.threadId.trim()) {
        const threadId = body.threadId.trim();
        if (isThreadRemovedByPeer(store, threadId)) {
          sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法继续发送消息" });
          return;
        }
        const result = postThreadMessage(store, threadId, normalizeMessagePostBody(body));
        const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
        if (result.ok && result.message && (thread?.kind === "friend_dm" || thread?.kind === "group")) {
          void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
        }
        sendJson(res, 200, result);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId/pick"))) {
        const botId = String(body.botId ?? "").trim();
        if (!botId) {
          sendJson(res, 400, { ok: false, error: "Missing botId" });
          return;
        }
        sendJson(res, 200, pickMessageForBot(store, params.threadId!, params.messageId!, botId));
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId"))) {
        sendJson(res, 200, deleteThreadMessage(store, params.threadId!, params.messageId!));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId/retry"))) {
        const text = typeof body.text === "string" ? body.text : undefined;
        sendJson(res, 200, retryOrEditThreadMessage(store, params.threadId!, params.messageId!, text));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/clear"))) {
        sendJson(res, 200, clearOrCompactThread(store, params.threadId!, "clear"));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/compact"))) {
        sendJson(res, 200, clearOrCompactThread(store, params.threadId!, "compact"));
        return;
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/threads/:threadId"))) {
        sendJson(res, 200, crud.patchThread(params.threadId!, body as { pinned?: boolean; hidden?: boolean; markRead?: boolean; unreadCount?: number }));
        return;
      }
      if (
        (method === "POST" && (params = matchPath(pathname, "/api/messages/:messageId/pin"))) ||
        (method === "PATCH" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId")))
      ) {
        if (typeof body.text === "string" && params.threadId) {
          store.mutate("message_edited", (snap) => {
            const m = (snap.messagesByThread[params!.threadId!] ?? []).find((x) => x.id === params!.messageId);
            if (m) {
              m.text = String(body.text);
              m.editedAt = Date.now();
            }
          });
        }
        sendJson(res, 200, crud.pinMessage(params.messageId!, body as { pinned?: boolean }));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/action-cards/:cardId/resolve"))) {
        const resolution = String(body.resolution ?? body.decision ?? body.status ?? "approved_once") as Exclude<ActionCardPayload["status"], "pending">;
        sendJson(res, 200, resolveActionCard(store, params.cardId!, resolution));
        return;
      }

      if (method === "POST" && pathname === "/api/projects") {
        const created = crud.createProject(body);
        if (created.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(created.project).catch(() => {});
        }
        return sendJson(res, 200, created);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId"))) {
        const prevProject = store.getSnapshot().projects.find((p) => p.id === params!.projectId);
        const prevMemberFriendIds = prevProject ? [...prevProject.memberFriendIds] : [];
        const updated = crud.patchProject(params.projectId!, body);
        const prevSet = new Set(prevMemberFriendIds);
        const nextSet = new Set(updated.project.memberFriendIds);
        const addedFriendIds = updated.project.memberFriendIds.filter((id) => !prevSet.has(id));
        const removedFriendIds = prevMemberFriendIds.filter((id) => !nextSet.has(id));
        if (addedFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(updated.project, addedFriendIds).catch(() => {});
        }
        if (removedFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectRemove(updated.project, removedFriendIds).catch(() => {});
        }
        return sendJson(res, 200, updated);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/projects/:projectId"))) return sendJson(res, 200, crud.deleteProject(params.projectId!));

      if (method === "POST" && pathname === "/api/friends") {
        const created = crud.createFriend(body);
        const greeting = typeof body.greeting === "string" ? body.greeting : undefined;
        const p2pDelivery = await p2pMiniApp.sync
          .sendFriendRequest(created.friend, { timeoutMs: 3_500, greeting })
          .catch((e) => ({ ok: false, error: String(e) }));
        return sendJson(res, 200, { ...created, p2pDelivery });
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/friends/:friendId"))) return sendJson(res, 200, crud.patchFriend(params.friendId!, body));
      if (method === "DELETE" && (params = matchPath(pathname, "/api/friends/:friendId"))) {
        const existingFriend = store.getSnapshot().friends.find((f) => f.id === params!.friendId);
        if (existingFriend) {
          await p2pMiniApp.sync.sendFriendRemove(existingFriend, { timeoutMs: 3_000 }).catch(() => {});
        }
        const deleted = crud.deleteFriend(params.friendId!);
        if (deleted.irohNodeId) {
          p2pMiniApp.sync.forgetPeer(deleted.irohNodeId);
        }
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/groups") {
        const created = crud.createGroup(body);
        if (created.group.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupInvite(created.group).catch(() => {});
        }
        return sendJson(res, 200, created);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/groups/:groupId"))) {
        const prevGroup = store.getSnapshot().groups.find((g) => g.id === params!.groupId);
        const prevMemberFriendIds = prevGroup ? [...prevGroup.memberFriendIds] : [];
        const updated = crud.patchGroup(params.groupId!, body);
        const prevSet = new Set(prevMemberFriendIds);
        const nextSet = new Set(updated.group.memberFriendIds);
        const addedFriendIds = updated.group.memberFriendIds.filter((id) => !prevSet.has(id));
        const removedFriendIds = prevMemberFriendIds.filter((id) => !nextSet.has(id));
        if (addedFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupInvite(updated.group, addedFriendIds).catch(() => {});
        }
        if (removedFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupRemove(updated.group.id, removedFriendIds).catch(() => {});
        }
        return sendJson(res, 200, updated);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/groups/:groupId"))) return sendJson(res, 200, crud.deleteGroup(params.groupId!));

      if (method === "POST" && pathname === "/api/onboarding") {
        const out = crud.completeOnboarding(body);
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      if (method === "POST" && pathname === "/api/bots") return sendJson(res, 200, crud.createBot(body));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/bots/:botId"))) return sendJson(res, 200, crud.patchBot(params.botId!, body));
      if (method === "DELETE" && (params = matchPath(pathname, "/api/bots/:botId"))) return sendJson(res, 200, crud.deleteBot(params.botId!));

      if (method === "POST" && pathname === "/api/docs") return sendJson(res, 200, crud.createDoc(body));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/docs/:docId"))) {
        const patched = crud.patchDoc(params.docId!, body);
        if (patched.ok && "doc" in patched && patched.doc) {
          void p2pMiniApp.sync.pushDocUpdate(patched.doc).catch(() => {});
        }
        return sendJson(res, 200, patched);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/docs/:docId"))) return sendJson(res, 200, crud.deleteDoc(params.docId!));

      if (method === "POST" && pathname === "/api/folders") return sendJson(res, 200, crud.createFolder(body));
      if (method === "PUT" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = String(body.path ?? url.searchParams.get("path") ?? "");
        const resolved = resolveSafeMountedFile(folder, reqPath);
        fs.mkdirSync(fs.existsSync(resolved.absolutePath) ? fs.realpathSync(pathDirname(resolved.absolutePath)) : pathDirname(resolved.absolutePath), { recursive: true });
        fs.writeFileSync(resolved.absolutePath, String(body.content ?? ""), "utf8");
        store.mutate("folder_file_written", () => null);
        sendJson(res, 200, { ok: true, ...resolved });
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/reviews/:reviewId/resolve"))) {
        const isRevert = body.action === "revert" || body.decision === "reverted" || body.status === "reverted";
        sendJson(res, 200, resolveReviewDiff(store, params.reviewId!, isRevert ? "revert" : "accept"));
        return;
      }

      if (method === "POST" && pathname === "/api/processes/exec") {
        const procRes = await execRealProcessCommand(store, {
          command: String(body.command ?? ""),
          processId: typeof body.processId === "string" ? body.processId : undefined,
          cwd: typeof body.cwd === "string" ? body.cwd : undefined,
          title: typeof body.title === "string" ? body.title : undefined,
        });
        sendJson(res, 200, procRes);
        return;
      }
      if (
        (method === "POST" && (params = matchPath(pathname, "/api/processes/:processId/:subAction"))) ||
        (method === "PATCH" && (params = matchPath(pathname, "/api/processes/:processId")))
      ) {
        const sub = params.subAction && params.subAction !== "action" ? params.subAction : String(body.action ?? (body.status === "stopped" ? "stop" : "restart"));
        const action = (sub === "stop" ? "stop" : "restart") as "stop" | "restart";
        sendJson(res, 200, await controlRealProcess(store, params.processId!, action));
        return;
      }

      if (method === "POST" && pathname === "/api/mini-apps") return sendJson(res, 200, crud.createMiniApp(body));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/mini-apps/:appId"))) return sendJson(res, 200, crud.patchMiniApp(params.appId!, body));

      if (method === "POST" && pathname === "/api/routines") return sendJson(res, 200, crud.createRoutine(body));
      if (method === "POST" && (params = matchPath(pathname, "/api/routines/:routineId/run"))) return sendJson(res, 200, await executeRoutineNow(store, params.routineId!));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/routines/:routineId"))) return sendJson(res, 200, crud.patchRoutine(params.routineId!, body));
      if (method === "POST" && pathname === "/api/mcp-servers") return sendJson(res, 200, crud.createMcpServer(body));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/mcp-servers/:serverId"))) return sendJson(res, 200, crud.patchMcpServer(params.serverId!, body));

      if (method === "POST" && pathname === "/api/skills") {
        sendJson(res, 200, crud.createSkill(body));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/skills/:skillId/install"))) {
        sendJson(res, 200, crud.installSkill(params.skillId!, typeof body.installed === "boolean" ? body.installed : undefined));
        return;
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/skills/:skillId"))) {
        sendJson(res, 200, crud.patchSkill(params.skillId!, body));
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/skills/:skillId"))) {
        sendJson(res, 200, crud.deleteSkill(params.skillId!));
        return;
      }
      if (method === "POST" && pathname === "/api/thinking-presets") {
        sendJson(
          res,
          200,
          crud.saveThinkingPresets(body as Parameters<typeof crud.saveThinkingPresets>[0]),
        );
        return;
      }
      if (method === "POST" && pathname === "/api/workflows") {
        sendJson(
          res,
          200,
          crud.saveWorkflows(body as Parameters<typeof crud.saveWorkflows>[0]),
        );
        return;
      }
      if (method === "POST" && pathname === "/api/core-workflows") {
        sendJson(
          res,
          200,
          crud.saveCoreWorkflows(body as Parameters<typeof crud.saveCoreWorkflows>[0]),
        );
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/arena") {
        const arenaRes = await runModelLabArena(store, body as unknown as ModelLabArenaInput);
        sendJson(res, arenaRes.ok ? 200 : 400, arenaRes);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/aa-key") {
        const keyResult = saveAaApiKey(
          store.dataDir,
          typeof body.aaApiKey === "string" ? body.aaApiKey : null,
        );
        sendJson(res, 200, keyResult);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/sync-aa") {
        const explicitKey = typeof body.aaApiKey === "string" ? body.aaApiKey : undefined;
        const force = typeof body.force === "boolean" ? body.force : true;
        const synced = await syncArtificialAnalysisScoreboard(store, explicitKey, { force });
        sendJson(res, 200, synced);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/domain-prefs") {
        sendJson(res, 200, saveModelDomainPrefs(store, body));
        return;
      }
      if (method === "POST" && pathname === "/api/system/permissions/request") {
        const permRes = await requestMacPermission(body.permissionId);
        sendJson(res, permRes.ok ? 200 : 400, permRes);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/routing") {
        const rules = Array.isArray(body.moduleRouting) ? (body.moduleRouting as ModuleRoutingRule[]) : [];
        store.mutate("module_routing_saved", (snap) => {
          snap.moduleRouting = rules;
        });
        sendJson(res, 200, { ok: true, moduleRouting: rules });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/skills/:skillId/share"))) {
        const resShare = invokeRegisteredTool(store, {
          tool: "skill_share",
          threadId: typeof body.threadId === "string" ? body.threadId : undefined,
          callerUserId: typeof body.senderUserId === "string" ? body.senderUserId : undefined,
          args: { skillId: params.skillId! },
        });
        sendJson(res, 200, { ok: resShare.ok, ...(resShare.data ?? {}) });
        return;
      }

      if (method === "POST" && pathname === "/api/tools/invoke") {
        sendJson(res, 200, invokeRegisteredTool(store, body as unknown as ToolInvokeInput));
        return;
      }

      if (method === "POST" && pathname === "/api/export") {
        sendJson(res, 200, buildSelectiveRedactedExport(store.getSnapshot(), body as ExportSelectionOptions));
        return;
      }

      sendJson(res, 404, { ok: false, error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes("not found") ? 404 : 400;
      sendJson(res, status, { ok: false, error: message });
    }
  };
}

function normalizeMessagePostBody(body: Record<string, unknown>): Parameters<typeof postThreadMessage>[2] {
  const rawReplyToId = body.replyToId ?? body.replyToMessageId;
  const replyToId =
    typeof rawReplyToId === "string" && rawReplyToId.trim().length > 0
      ? rawReplyToId.trim()
      : null;
  return {
    ...(body as unknown as Parameters<typeof postThreadMessage>[2]),
    replyToId,
  };
}

function isThreadRemovedByPeer(store: ThreePaceStore, threadId: string): boolean {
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

function pathDirname(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx <= 0 ? "/" : p.slice(0, idx);
}
