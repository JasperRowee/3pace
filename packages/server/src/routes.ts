import { execFile } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Message, RemoteDebugPolicy } from "@3pace/shared";
import { resolveRequestActor } from "./vault/doc-access.ts";
import { detectLocalModels } from "./ai/engines.ts";
import { resolveAttachmentById, serveAttachmentFile, serveDirectAttachmentFile } from "./attachments.ts";
import { registerP2pBotStatusPusher, registerP2pMessagePusher, registerP2pWakeupPusher } from "./chat-engine.ts";
import { renderBotAvatarSvg } from "./avatar-svg.ts";
import { handleEntityMutations } from "./crud-handlers.ts";
import { makeId } from "./permissions.ts";
import { MediaCheckpointUnavailableError, SlideCheckpointUnavailableError, SlideMigrationLossyError, type ThreePaceStore } from "./db.ts";
import { authorizeAttachmentRead, authorizeDocRead, checkMountedFileRead, resolveMountedDirForListing, requireTrustedActor, requireTrustedReader, type GuardContext } from "./file-center-guards.ts";
import { getFileGitDiff, readFileWithinBudget, resolveSafeMountedFile, scanMountedFolderTree } from "./fs-ops.ts";
import { type IrohP2pEngine } from "./p2p/iroh.ts";
import { handleTerminalStreamRequest } from "./runtime/pty-stream.ts";
import { handleMiniAppProxyRequest, matchMiniAppProxyPath, registerP2pAndMiniAppRoutes } from "./routes-p2p-miniapp.ts";
import { handleVoiceStreamUpgrade } from "./routes/voice.ts";
import { createKernelBridge } from "./kernel-bridge.ts";
import { normalizeInboxItemBucket } from "./runtime/assistant-heartbeat.ts";
import { authorizeArtifactDownload } from "./runtime/pdf-export-access.ts";
import { listMobilePushDevices, redactPushToken } from "./runtime/push-notify.ts";
import { RemoteAccessManager, checkApiBearerAuth, extractValidRequestToken, isValidRemoteToken } from "./runtime/remote-access.ts";
import { RemoteControlManager } from "./runtime/remote-control.ts";
import { RemoteControlWsHub } from "./runtime/remote-control-ws.ts";
import { handleWebhookEventTrigger } from "./runtime/script-routines.ts";
import { getSystemPermissionsStatusAsync } from "./system-permissions.ts";
import { TOOL_DESCRIPTORS } from "./tool-registry.ts";
import { applyCorsHeaders, matchPath, readJsonBody, resAcceptsGzipMap, sendJson, sendJsonAsync } from "./routes/http.ts";
import { redactBoardsInPayload, redactDesignsInPayload, unreadableBoardIds, unreadableDesignIds, unreadableSlideIds } from "./routes/redaction.ts";
import { authorizeResolvedFile, byteReadDenialStatus, capsuleReadersForRequest, handleGetPreviewHtml, handleGetRawFile, messageSenderForRequest, normalizeMessagePostBody } from "./routes/files.ts";
import { DESIGN_BATCH_LIMIT, IMAGE_REVISION_LIMITS, imageDimensions, listSystemFontFamilies, systemFontRoots, verifyLosslessWebp, verifyPngComplete, type FontRoot, type FontScanHooks } from "./routes/assets-gates.ts";
import { createSlimBootstrapCache, handleSnapshotRoute } from "./routes/snapshot.ts";
import { slimLiteHeavyFields } from "./routes/snapshot-slim.ts";
import { handleThreadsMessagesRoute } from "./routes/threads-messages.ts";
import { mediaReadScope, redactMediaForCaller } from "./routes/media.ts";
import { handleDocsCatalogRoutes, handleDocsMutationRoutes, handleDocsUploadRoutes } from "./routes/docs-canvas.ts";
import { handleEnginesConnectRoutes, handleFsMiniAppSdkRoutes, handleStoreRemoteDebugRoutes } from "./routes/studio-settings.ts";
import { handleInternalNotifyWorkflowRoutes, handleStudioCrudRoutes, handleWakeupLoopRoutes, handleWakeupSkillGetRoutes } from "./routes/workflows.ts";
import { handleBrowserHandoffRoutes } from "./routes/browser-handoff.ts";
import { handleRemoteWebRtcRoutes } from "./routes/remote-webrtc.ts";
import { handleLocalPreviewProxyRoutes } from "./routes/local-preview-proxy.ts";

const execFileAsync = promisify(execFile);
const attachmentThumbInflight = new Map<string, Promise<string | null>>();

export {
  applyCorsHeaders,
} from "./routes/http.ts";
export {
  redactBoardsInPayload,
  redactDesignsInPayload,
  unreadableBoardIds,
  unreadableDesignIds,
  unreadableSlideIds,
} from "./routes/redaction.ts";
export {
  capsuleReadersForRequest,
  messageSenderForRequest,
  normalizeMessagePostBody,
} from "./routes/files.ts";
export {
  DESIGN_BATCH_LIMIT,
  IMAGE_REVISION_LIMITS,
  imageDimensions,
  listSystemFontFamilies,
  systemFontRoots,
  verifyLosslessWebp,
  verifyPngComplete,
  type FontRoot,
  type FontScanHooks,
} from "./routes/assets-gates.ts";

export type ThreePaceRequestHandler = ((req: IncomingMessage, res: ServerResponse) => Promise<void>) & {
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  closeWs: () => void;
};

export function createRequestHandler(
  store: ThreePaceStore,
  getPort: () => number,
  p2pEngine?: IrohP2pEngine,
  remoteAccess?: RemoteAccessManager,
): ThreePaceRequestHandler {
  const crud = handleEntityMutations(store);
  const p2pMiniApp = registerP2pAndMiniAppRoutes(null, { store, p2p: p2pEngine });
  const remoteAccessMgr = remoteAccess ?? new RemoteAccessManager(store.dataDir, getPort, { autoStart: false });
  const remoteControlMgr = new RemoteControlManager();
  p2pMiniApp.sync.setRemoteControlManager(remoteControlMgr);
  const remoteControlWsHub = new RemoteControlWsHub({
    dataDir: store.dataDir,
    remoteAccessMgr,
    remoteControlMgr,
    p2pSync: p2pMiniApp.sync,
  });
  remoteAccessMgr.onStop(() => {
    remoteControlWsHub.closeAll();
    remoteControlMgr.stop();
  });
  p2pMiniApp.sync.startBackgroundPullSync();
  registerP2pMessagePusher(store, (threadId, message) => p2pMiniApp.sync.pushMessageToPeers(threadId, message));
  registerP2pBotStatusPusher(store, (payload) => p2pMiniApp.sync.pushBotTurnStatus(payload));
  registerP2pWakeupPusher(store, (payload) => p2pMiniApp.sync.pushSilentWakeup(payload));
  const kernelBridge = createKernelBridge(store, {
    slimLite: (payload) => slimLiteHeavyFields(payload),
    redactSnapshot: (payload, req, url) => {
      const snap = store.getSnapshotReadOnly();
      const cfg = remoteAccessMgr.getConfig();
      const actor = resolveRequestActor(snap, req, url, cfg);
      const afterBoards = redactBoardsInPayload(payload as never, unreadableBoardIds(snap, actor));
      const afterDesigns = redactDesignsInPayload(afterBoards, unreadableDesignIds(snap, actor));
      return redactMediaForCaller(
        afterDesigns as never,
        mediaReadScope(store, req, url, cfg),
      ) as typeof payload;
    },
  });

  const slimBootstrapCache = createSlimBootstrapCache(store);

  const requestHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const reqAcceptEncoding = req.headers["accept-encoding"];
    if (typeof reqAcceptEncoding === "string" && /\bgzip\b/i.test(reqAcceptEncoding)) {
      resAcceptsGzipMap.set(res, true);
    }
    const remoteAccessCfg = remoteAccessMgr.getConfig();
    applyCorsHeaders(req, res, remoteAccessCfg.customDomain);
    const method = (req.method || "GET").toUpperCase();
    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const { pathname } = url;
    const fcGuard: GuardContext = { store, req, url, remoteAccess: remoteAccessCfg };
    // Public/token-matched Webhook Event Trigger receiver (authenticated via EventTriggerRule.matchFilter)
    if (method === "POST") {
      const webhookParams = matchPath(pathname, "/api/triggers/webhook/:id");
      if (webhookParams?.id) {
        try {
          const webhookBody = await readJsonBody(req);
          const headerToken =
            (typeof req.headers["x-webhook-token"] === "string" ? req.headers["x-webhook-token"] : "") ||
            (typeof req.headers["x-trigger-token"] === "string" ? req.headers["x-trigger-token"] : "") ||
            (typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer ")
              ? req.headers.authorization.slice(7)
              : "");
          const providedToken = url.searchParams.get("token") || headerToken || null;
          const out = handleWebhookEventTrigger(store, webhookParams.id, {
            providedToken,
            payload: webhookBody,
          });
          sendJson(res, out.status ?? (out.ok ? 200 : 400), out);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 500, { ok: false, error: message });
        }
        return;
      }
    }

    const authCheck = checkApiBearerAuth(req, url, remoteAccessCfg);
    if (!authCheck.allowed) {
      sendJson(res, authCheck.status ?? 401, {
        error: authCheck.error ?? "unauthorized",
        message: authCheck.message ?? "需要手机配对令牌",
      });
      return;
    }
    remoteAccessMgr.touchAuthenticatedDevice(req, url);

    try {
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "@3pace/server",
          port: getPort(),
          dataDir: store.dataDir,
          journalMode: store.getJournalMode(),
          devCockpit: (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev",
          at: Date.now(),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/avatar.svg") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.end(renderBotAvatarSvg(url.searchParams));
        return;
      }

      if (
        await handleSnapshotRoute(
          { store, remoteAccessCfg, slimCache: slimBootstrapCache },
          req,
          res,
          method,
          pathname,
          url,
        )
      ) {
        return;
      }

      if (method === "GET" && pathname === "/api/sync/delta") {
        const snap = store.getSnapshot();
        const serverAt = Date.now();
        const rawSince = url.searchParams.get("since");
        const parsedSince = rawSince !== null ? Number(rawSince) : NaN;
        const since =
          Number.isFinite(parsedSince) && parsedSince > 0
            ? parsedSince
            : serverAt - 24 * 3600_000;

        const DELTA_MAX_MESSAGES_PER_THREAD = 30;
        const messagesByThread: Record<string, Message[]> = {};
        for (const [tid, list] of Object.entries(snap.messagesByThread ?? {})) {
          if (!Array.isArray(list) || list.length === 0) continue;
          const deltaMsgs = list.filter((m) => {
            const mAny = m as Message & { streaming?: boolean; editedAt?: number };
            return (
              (typeof m.createdAt === "number" && m.createdAt > since) ||
              (typeof mAny.editedAt === "number" && mAny.editedAt > since) ||
              mAny.streaming === true ||
              m.liveTaskCard?.phase === "running"
            );
          });
          if (deltaMsgs.length > 0) {
            messagesByThread[tid] = deltaMsgs.slice(-DELTA_MAX_MESSAGES_PER_THREAD);
          }
        }

        const bots = (snap.bots ?? []).map((b) => ({
          id: b.id,
          busy: Boolean(b.busy),
          turnPhase: b.turnPhase ?? null,
          activeThreadId: b.activeThreadId ?? null,
          currentActivity: b.currentActivity ?? null,
        }));

        const threads = (snap.threads ?? []).map((t) => ({
          id: t.id,
          lastMessageAt: t.lastMessageAt,
          lastMessagePreview: t.lastMessagePreview,
          unreadCount: t.unreadCount,
          hidden: t.hidden,
          pinned: t.pinned,
        }));

        await sendJsonAsync(
          res,
          200,
          {
            ok: true,
            serverAt,
            messagesByThread,
            bots,
            threads,
            needsYou: snap.needsYou ?? [],
          },
          req,
        );
        return;
      }

      if (await kernelBridge.handleKernelRoute(req, res, url)) return;

      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        req.socket?.setNoDelay?.(true);
        req.socket?.setKeepAlive?.(true, 10_000);
        const nowReady = Date.now();
        res.write(`data: ${JSON.stringify({ type: "ready", at: nowReady })}\n\n`);
        // Prompt reconnecting mobile/remote clients to backfill any messages missed during a brief cellular/Tailnet drop
        res.write(`data: ${JSON.stringify({ type: "snapshot_updated", reason: "sse_connected", at: nowReady })}\n\n`);
        let cleaned = false;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let unsubscribe: (() => void) | null = null;
        let detachKernel: (() => void) | null = null;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
          }
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          detachKernel?.();
          detachKernel = null;
          try {
            if (!res.writableEnded) res.end();
          } catch {}
        };
        unsubscribe = store.subscribe((evt) => {
          if (cleaned || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          try {
            res.write(`data: ${JSON.stringify(evt)}\n\n`);
          } catch {
            cleanup();
          }
        });
        detachKernel = kernelBridge.attachSse(req, res, cleanup);
        heartbeat = setInterval(() => {
          if (cleaned || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          try {
            res.write(`event: ping\ndata: ${JSON.stringify({ type: "ping", at: Date.now() })}\n\n`);
          } catch {
            cleanup();
          }
        }, 8_000);
        heartbeat.unref?.();
        req.on("close", cleanup);
        res.on("close", cleanup);
        res.on("error", cleanup);
        return;
      }

      // PTY terminal output stream (SSE, resumable by seq) — GET /api/ide/terminal/sessions/:id/stream?after=
      if (handleTerminalStreamRequest(req, res, method, pathname, url.searchParams)) return;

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
        sendJson(res, 200, await getSystemPermissionsStatusAsync());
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
        sendJson(res, 200, {
          ok: true,
          count: devices.length,
          registeredCount: devices.length,
          devices,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/connect/mobile") {
        const snap = store.getSnapshot();
        const status = await remoteAccessMgr.getMobileConnectStatus(snap.me.deviceName || os.hostname());
        sendJson(res, 200, status);
        return;
      }

      if (
        await handleRemoteWebRtcRoutes(
          { store, p2pSync: p2pMiniApp.sync, remoteAccess: remoteAccessCfg },
          req,
          res,
          method,
          pathname,
          url,
        )
      ) {
        return;
      }

      if (
        pathname === "/api/remote-control" ||
        pathname === "/api/remote-control/status" ||
        pathname === "/api/remote-control/screen" ||
        pathname === "/api/remote-control/action"
      ) {
        if (!remoteAccessMgr.isRemoteControlEnabled()) {
          sendJson(res, 403, {
            error: "remote_control_disabled",
            message: "请先在电脑端「设置 → 连接手机 App」开启远程控制开关",
          });
          return;
        }

        if (method === "GET" && pathname === "/api/remote-control/status") {
          const status = await remoteControlMgr.getStatus(remoteAccessMgr.isRemoteControlEnabled());
          sendJson(res, 200, status);
          return;
        }

        if (method === "GET" && pathname === "/api/remote-control/screen") {
          const displayParam = url.searchParams.get("display");
          const scaleParam = url.searchParams.get("scale");
          const widthParam = url.searchParams.get("width");
          const qualityParam = url.searchParams.get("quality");
          const formatParam = url.searchParams.get("format");
          const display = displayParam !== null ? Number(displayParam) : undefined;
          const scale = scaleParam !== null ? Number(scaleParam) : undefined;
          const maxWidth = widthParam !== null ? Number(widthParam) : undefined;
          const quality = qualityParam !== null ? Number(qualityParam) : undefined;
          try {
            const shot = await remoteControlMgr.captureScreen({
              display: Number.isFinite(display) ? display : undefined,
              scale: Number.isFinite(scale) ? scale : undefined,
              maxWidth: Number.isFinite(maxWidth) ? maxWidth : undefined,
              quality: Number.isFinite(quality) ? quality : undefined,
            });
            if (formatParam === "json") {
              sendJson(res, 200, {
                ok: true,
                mime: shot.mime,
                dataUrl: `data:${shot.mime};base64,${shot.buffer.toString("base64")}`,
                width: shot.width,
                height: shot.height,
                capturedAt: shot.capturedAt,
              });
            } else {
              res.statusCode = 200;
              res.setHeader("Content-Type", shot.mime);
              res.setHeader("Content-Length", String(shot.buffer.length));
              res.setHeader("Cache-Control", "no-store");
              res.end(shot.buffer);
            }
          } catch (err) {
            sendJson(res, 500, {
              ok: false,
              error: "screen_capture_failed",
              message: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }

        if (method === "POST" && pathname === "/api/remote-control/action") {
          let actionBody: Record<string, unknown>;
          try {
            actionBody = await readJsonBody(req);
          } catch {
            sendJson(res, 400, { ok: false, error: "invalid_json", message: "请求体不是有效的 JSON" });
            return;
          }
          const result = await remoteControlMgr.executeAction(actionBody);
          sendJson(res, result.status ?? (result.ok ? 200 : 400), result);
          return;
        }

        sendJson(res, 404, { ok: false, error: `Unknown remote-control route: ${method} ${pathname}` });
        return;
      }

      if (await handleLocalPreviewProxyRoutes({ fcGuard, getPort, remoteAccess: remoteAccessCfg }, req, res, method, pathname, url)) return;

      const miniAppProxyMatch = matchMiniAppProxyPath(pathname);
      if (
        miniAppProxyMatch &&
        (method === "GET" ||
          method === "POST" ||
          method === "PUT" ||
          method === "PATCH" ||
          method === "DELETE" ||
          method === "HEAD" ||
          method === "OPTIONS")
      ) {
        const rawQueryToken = url.searchParams.get("token")?.trim() || null;
        const validQueryToken =
          rawQueryToken && isValidRemoteToken(rawQueryToken, remoteAccessCfg) ? rawQueryToken : null;
        const validAuthToken = extractValidRequestToken(req, url, remoteAccessCfg);
        await handleMiniAppProxyRequest(
          store,
          miniAppProxyMatch.id,
          miniAppProxyMatch.subPath,
          req,
          res,
          url,
          { validQueryToken, validAuthToken, p2pSync: p2pMiniApp.sync },
        );
        return;
      }

      const studioSettingsCtx = { store, crud, p2pMiniApp, remoteAccessCfg, remoteAccessMgr, remoteControlMgr, fcGuard, getPort, p2pEngine };
      const docsCanvasCtx = { store, crud, p2pMiniApp, remoteAccessCfg, fcGuard, slimBootstrapCache };
      const workflowsCtx = { store, crud, p2pMiniApp, remoteAccessCfg };
      let params: Record<string, string> | null = null;
      if (await handleStoreRemoteDebugRoutes(studioSettingsCtx, req, res, method, pathname, url)) return;
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:attId/thumb"))) {
        const attId = params.attId!;
        const gate = authorizeAttachmentRead(fcGuard, { attId });
        if (!gate.ok) return sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        const target = resolveAttachmentById(store.dataDir, attId);
        if (!target) return sendJson(res, 404, { ok: false, error: "Attachment not found" });
        const dl = authorizeArtifactDownload(store, target.storedName, resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
        if (!dl.ok) return sendJson(res, dl.status, dl.body);

        const srcFilePath = target.fullPath;
        let srcStat: fs.Stats;
        try {
          srcStat = fs.statSync(srcFilePath);
        } catch {
          return sendJson(res, 404, { ok: false, error: "Attachment not found" });
        }

        const safeId = attId.replace(/[^A-Za-z0-9_-]/g, "_");
        const thumbsDir = path.join(store.dataDir, "thumbs");
        const cachedThumbPath = path.join(thumbsDir, `${safeId}.png`);

        let readyThumbPath: string | null = null;
        try {
          if (fs.existsSync(cachedThumbPath)) {
            const thumbStat = fs.statSync(cachedThumbPath);
            if (thumbStat.isFile() && thumbStat.size > 0 && thumbStat.mtimeMs >= srcStat.mtimeMs) {
              readyThumbPath = cachedThumbPath;
            }
          }
        } catch {
          readyThumbPath = null;
        }

        if (!readyThumbPath) {
          if (process.platform !== "darwin") {
            return sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          }
          const inflightKey = `${store.dataDir}:${safeId}`;
          let job = attachmentThumbInflight.get(inflightKey);
          if (!job) {
            job = (async (): Promise<string | null> => {
              try {
                fs.mkdirSync(thumbsDir, { recursive: true });
                await execFileAsync("qlmanage", ["-t", "-s", "480", "-o", thumbsDir, srcFilePath], {
                  timeout: 10_000,
                });
                const generatedPath = path.join(thumbsDir, `${path.basename(srcFilePath)}.png`);
                if (fs.existsSync(generatedPath)) {
                  fs.renameSync(generatedPath, cachedThumbPath);
                }
                if (fs.existsSync(cachedThumbPath) && fs.statSync(cachedThumbPath).size > 0) {
                  return cachedThumbPath;
                }
                return null;
              } catch {
                return null;
              }
            })();
            attachmentThumbInflight.set(inflightKey, job);
            void job.finally(() => {
              if (attachmentThumbInflight.get(inflightKey) === job) {
                attachmentThumbInflight.delete(inflightKey);
              }
            });
          }
          readyThumbPath = await job;
        }

        if (!readyThumbPath || !fs.existsSync(readyThumbPath)) {
          return sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
        }

        const thumbStat = fs.statSync(readyThumbPath);
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(thumbStat.size),
          "Cache-Control": "public, max-age=86400",
        });
        if (method === "HEAD") {
          res.end();
        } else {
          fs.createReadStream(readyThumbPath).pipe(res);
        }
        return;
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:attId/:filename"))) {
        // identity / attachment ACL first (Track 9), then ONE resolution decides the file: it is authorized as an
        // export artifact (Track 1 / 7 source re-check) and exactly that file is read
        const gate = authorizeAttachmentRead(fcGuard, { attId: params.attId! });
        if (!gate.ok) return sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        // ONE resolution decides the file: it is authorized (artifact source) and then exactly that file is read
        const target = resolveAttachmentById(store.dataDir, params.attId!);
        if (!target) return sendJson(res, 404, { ok: false, error: "Attachment not found" });
        const dl = authorizeArtifactDownload(store, target.storedName, resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
        if (!dl.ok) return sendJson(res, dl.status, dl.body);
        const forceDownload = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
        const served = serveAttachmentFile(store, params.attId!, params.filename!, req, res, target, { download: forceDownload });
        if (!served) sendJson(res, 404, { ok: false, error: "Attachment not found" });
        return;
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:filename"))) {
        const gate = authorizeAttachmentRead(fcGuard, { filename: params.filename! });
        if (!gate.ok) return sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        const dl = authorizeArtifactDownload(store, path.basename(params.filename!), resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
        if (!dl.ok) return sendJson(res, dl.status, dl.body);
        const forceDownload = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
        const served = serveDirectAttachmentFile(store, params.filename!, req, res, { download: forceDownload });
        if (!served) sendJson(res, 404, { ok: false, error: "Attachment not found" });
        return;
      }
      if (await handleDocsCatalogRoutes(docsCanvasCtx, req, res, method, pathname, url)) return;
      if (method === "GET" && pathname === "/api/ai/local-models") {
        const force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";
        const detected = await detectLocalModels({ force });
        sendJson(res, 200, { ok: true, ...detected });
        return;
      }

      if (method === "GET" && pathname === "/api/mcp/public-config") {
        const hereDir = path.dirname(fileURLToPath(import.meta.url));
        const mcpCandidates = [
          path.resolve(hereDir, "mcp", "public-mcp-server.mjs"),
          path.resolve(hereDir, "..", "dist", "mcp", "public-mcp-server.mjs"),
          path.resolve(hereDir, "..", "src", "mcp", "public-mcp-server.mjs"),
        ];
        const scriptPath = mcpCandidates.find((p) => fs.existsSync(p)) ?? mcpCandidates[0]!;
        const apiUrl = `http://127.0.0.1:${getPort()}`;
        const env: Record<string, string> = {
          THREE_PACE_API_URL: apiUrl,
        };
        const serverConfig = {
          command: "node",
          args: [scriptPath],
          env,
        };
        const mcpServersObj = {
          mcpServers: {
            "3pace": serverConfig,
          },
        };
        const mcpJson = JSON.stringify(mcpServersObj, null, 2);
        const snippets = {
          cursor: {
            path: "~/.cursor/mcp.json",
            config: mcpServersObj,
            json: mcpJson,
          },
          claudeDesktop: {
            path: "~/Library/Application Support/Claude/claude_desktop_config.json",
            config: mcpServersObj,
            json: mcpJson,
          },
          antigravity: {
            path: "~/.gemini/antigravity/mcp_config.json",
            config: mcpServersObj,
            json: mcpJson,
          },
        };
        sendJson(res, 200, {
          ok: true,
          apiUrl,
          scriptPath,
          command: "node",
          args: [scriptPath],
          env,
          cursorJson: snippets.cursor.json,
          claudeDesktopJson: snippets.claudeDesktop.json,
          antigravityJson: snippets.antigravity.json,
          snippets,
        });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/threads/:threadId/messages"))) {
        const snap = store.getSnapshot();
        const threadId = params.threadId!;
        const hasThread =
          snap.threads.some((t) => t.id === threadId) || Object.prototype.hasOwnProperty.call(snap.messagesByThread, threadId);
        if (!hasThread) {
          sendJson(res, 404, { ok: false, error: `Thread not found: ${threadId}` });
          return;
        }
        const allMessages = snap.messagesByThread[threadId] ?? [];
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw !== null ? Number(limitRaw) : Number.NaN;
        const messages =
          Number.isFinite(limit) && limit > 0 ? allMessages.slice(-Math.min(500, Math.round(limit))) : allMessages;
        sendJson(res, 200, { ok: true, threadId, count: messages.length, messages });
        return;
      }

      if ((method === "GET" || method === "HEAD") && pathname === "/api/files/raw") {
        // identity first; the target is then resolved ONCE and the attachment / doc ACL (Track 9) and the export
        // artifact source re-check (Track 1 / 7) both run on that same real path before the file is opened
        const trusted = requireTrustedActor(fcGuard);
        if (!trusted.ok) return sendJson(res, trusted.status, trusted.payload);
        await handleGetRawFile(
          store,
          url,
          req,
          res,
          p2pMiniApp.sync,
          (target) => authorizeResolvedFile(fcGuard, store.dataDir, target),
          (realPath) => {
            const attRoot = path.resolve(store.dataDir, "attachments");
            let realAtt = attRoot;
            try {
              realAtt = fs.realpathSync(attRoot);
            } catch {
              // no attachments dir: nothing to authorize
            }
            const rel = path.relative(realAtt, realPath);
            if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { ok: true };
            return authorizeArtifactDownload(store, path.basename(realPath), resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
          },
        );
        return;
      }

      if (method === "GET" && pathname === "/api/files/preview-html") {
        const previewDocId = url.searchParams.get("docId")?.trim();
        const gate = previewDocId
          ? authorizeDocRead(fcGuard, store.getSnapshotReadOnly().docs.find((d) => d.id === previewDocId))
          : requireTrustedActor(fcGuard);
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        await handleGetPreviewHtml(store, url, res, (target) => authorizeResolvedFile(fcGuard, store.dataDir, target));
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/folders/:folderId/tree"))) {
        const gate = requireTrustedActor(fcGuard);
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        // `?path=` lists ONE level (any depth, fetched on demand); without it the bounded 4-level overview is kept.
        if (url.searchParams.has("path")) {
          const dir = resolveMountedDirForListing(folder.rootPath, url.searchParams.get("path") ?? "");
          if (!dir.ok) return sendJson(res, dir.status, dir.payload);
          // list through the in-mount path so relativePath stays relative to the mount root
          const rootReal = fs.realpathSync(path.resolve(folder.rootPath));
          const startAbs = path.join(path.resolve(folder.rootPath), path.relative(rootReal, dir.realPath));
          const level = scanMountedFolderTree(folder, 1, startAbs);
          sendJson(res, 200, { ok: true, folder, path: url.searchParams.get("path") ?? "", tree: level, nodes: level });
          return;
        }
        const tree = scanMountedFolderTree(folder, 4);
        sendJson(res, 200, { ok: true, folder, tree, nodes: tree });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        // file content: trusted caller + the bot's own read policy (checked before anything is opened)
        const gate = requireTrustedReader(fcGuard, url.searchParams.get("path") || "文件");
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = url.searchParams.get("path") || "";
        const resolved = resolveSafeMountedFile(folder, reqPath);
        const checked = checkMountedFileRead(folder.rootPath, resolved.absolutePath);
        if (!checked.ok) return sendJson(res, checked.status, checked.payload);
        // ⇧⌘F search budget: with `maxBytes` the server refuses over-budget (413) / binary (415) files before
        // reading or sending their body, and skips the git diff (search only needs text).
        const maxBytesRaw = url.searchParams.get("maxBytes");
        if (maxBytesRaw !== null) {
          const maxBytes = /^\d+$/.test(maxBytesRaw) ? Number(maxBytesRaw) : Number.NaN;
          if (!Number.isSafeInteger(maxBytes)) return sendJson(res, 400, { ok: false, error: "Invalid maxBytes" });
          const read = readFileWithinBudget(checked.realPath, maxBytes);
          if (read.kind === "tooLarge") return sendJson(res, 413, { ok: false, skipped: "tooLarge", size: read.size });
          if (read.kind === "binary") return sendJson(res, 415, { ok: false, skipped: "binary", size: read.size });
          return sendJson(res, 200, { ok: true, ...resolved, content: read.content, size: read.size });
        }
        const content = fs.readFileSync(checked.realPath, "utf8");
        const gitDiff = getFileGitDiff(folder, resolved.relativePath);
        sendJson(res, 200, { ok: true, ...resolved, content, gitDiff });
        return;
      }

      if (await handleWakeupSkillGetRoutes(workflowsCtx, req, res, method, pathname, url)) return;

      const body = await readJsonBody(req);

      if (await handleWakeupLoopRoutes(workflowsCtx, req, res, method, pathname, url, body)) return;
      if (await handleEnginesConnectRoutes(studioSettingsCtx, req, res, method, pathname, url, body)) return;
      if (await handleInternalNotifyWorkflowRoutes(workflowsCtx, req, res, method, pathname, url, body)) return;
      if (await handleBrowserHandoffRoutes({ store, remoteAccess: remoteAccessCfg }, req, res, method, pathname, url, body)) return;

      if (method === "PATCH" && pathname === "/api/p2p/remote-debug-grants") {
        const VALID_POLICIES = new Set<RemoteDebugPolicy>(["off", "readonly", "write_approve", "rw_approve", "full"]);
        const result = store.mutate("p2p_remote_debug_grants_update", (snap) => {
          const currentAllowed = new Set(
            Array.isArray(snap.me.remoteDebugAllowedFriendIds)
              ? snap.me.remoteDebugAllowedFriendIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
              : [],
          );
          const policies: Record<string, RemoteDebugPolicy> = {
            ...(snap.me.remoteDebugPolicies ?? {}),
          };

          if (Array.isArray(body.allowedFriendIds)) {
            const next = Array.from(
              new Set(
                body.allowedFriendIds
                  .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
                  .map((id) => id.trim()),
              ),
            );
            const nextSet = new Set(next);
            for (const fid of Object.keys(policies)) {
              if (!nextSet.has(fid)) policies[fid] = "off";
            }
            for (const fid of next) {
              if (!policies[fid] || policies[fid] === "off") policies[fid] = "full";
            }
            snap.me.remoteDebugAllowedFriendIds = next;
            snap.me.remoteDebugPolicies = policies;
            return { allowedFriendIds: next, remoteDebugPolicies: policies };
          }

          if (typeof body.friendId === "string" && body.friendId.trim()) {
            const fid = body.friendId.trim();
            let nextPolicy: RemoteDebugPolicy | null = null;
            if (typeof body.policy === "string" && VALID_POLICIES.has(body.policy as RemoteDebugPolicy)) {
              nextPolicy = body.policy as RemoteDebugPolicy;
            } else if (typeof body.allowed === "boolean") {
              nextPolicy = body.allowed ? "full" : "off";
            }
            if (nextPolicy !== null) {
              policies[fid] = nextPolicy;
              if (nextPolicy !== "off") {
                currentAllowed.add(fid);
              } else {
                currentAllowed.delete(fid);
              }
            }
            const next = Array.from(currentAllowed);
            snap.me.remoteDebugAllowedFriendIds = next;
            snap.me.remoteDebugPolicies = policies;
            return { allowedFriendIds: next, remoteDebugPolicies: policies };
          }

          const next = Array.from(currentAllowed);
          snap.me.remoteDebugAllowedFriendIds = next;
          snap.me.remoteDebugPolicies = policies;
          return { allowedFriendIds: next, remoteDebugPolicies: policies };
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (
        await handleThreadsMessagesRoute(
          { store, crud, p2pMiniApp, remoteAccessCfg, fcGuard },
          req,
          res,
          method,
          pathname,
          url,
          body,
        )
      ) {
        return;
      }

      if (await handleDocsMutationRoutes(docsCanvasCtx, req, res, method, pathname, url, body)) return;
      if (await handleFsMiniAppSdkRoutes(studioSettingsCtx, req, res, method, pathname, url, body)) return;

      if (method === "POST" && pathname === "/api/inbox/push") {
        const title = typeof body.title === "string" ? body.title.trim() : "";
        const summary = typeof body.summary === "string" ? body.summary.trim() : "";
        if (!title && !summary) {
          sendJson(res, 400, { ok: false, error: "title or summary is required" });
          return;
        }
        const severity = typeof body.severity === "string" && body.severity.trim() ? body.severity.trim() : "info";
        const appSlug = typeof body.appSlug === "string" && body.appSlug.trim() ? body.appSlug.trim() : null;
        const threadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
        const attachmentPath =
          typeof body.attachmentPath === "string" && body.attachmentPath.trim() ? body.attachmentPath.trim() : null;
        const now = Date.now();
        const item = store.mutate("inbox_item_pushed", (snap) => {
          const matchedApp = appSlug
            ? (snap.miniApps ?? []).find((a) => a.storeSlug === appSlug || a.id === appSlug)
            : undefined;
          const nextItem = normalizeInboxItemBucket({
            id: makeId("inb"),
            kind: "script_routine_alert",
            title: title || summary.slice(0, 80),
            body: summary || title,
            summary: summary || title,
            fromNodeId: appSlug ? `miniapp:${appSlug}` : "local_inbox_push",
            fromName: matchedApp?.name || appSlug || "3pace",
            miniAppId: matchedApp?.id ?? null,
            status: "info",
            read: false,
            bucket: "reminders",
            sourceChannel: "internal",
            createdAt: now,
            metadata: {
              severity,
              appSlug,
              threadId,
              attachmentPath,
            },
          });
          (snap.inbox ??= []).unshift(nextItem);
          if (snap.inbox.length > 5000) {
            snap.inbox.length = 5000;
          }
          return structuredClone(nextItem);
        });
        sendJson(res, 200, { ok: true, item });
        return;
      }

      if (await handleDocsUploadRoutes(docsCanvasCtx, req, res, method, pathname, url, body)) return;
      if (await handleStudioCrudRoutes(workflowsCtx, req, res, method, pathname, url, body)) return;

      sendJson(res, 404, { ok: false, error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const explicitStatus =
        typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : null;
      const status = explicitStatus ?? (message.includes("not found") ? 404 : 400);
      const code =
        err instanceof MediaCheckpointUnavailableError || err instanceof SlideCheckpointUnavailableError
          ? { code: err.code, message }
          : err instanceof SlideMigrationLossyError
            ? { code: err.code, message, losses: err.losses }
            : {};
      sendJson(res, status, { ok: false, error: message, ...code });
    }
  };

  return Object.assign(requestHandler, {
    handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer): boolean =>
      handleVoiceStreamUpgrade(req, socket, head) || remoteControlWsHub.handleUpgrade(req, socket, head),
    closeWs: (): void => remoteControlWsHub.closeAll(),
  });
}
