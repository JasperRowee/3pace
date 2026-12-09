import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip as gzipCallback, gzipSync } from "node:zlib";

const gzipAsync = promisify(gzipCallback);
import type {
  ActionCardPayload,
  DocItem,
  InboxItem,
  LiveTaskCardPayload,
  LiveTaskCardPhase,
  Message,
  MiniAppItem,
  ModuleRoutingRule,
  RemoteDebugApprovalRule,
  RemoteDebugPolicy,
} from "@3pace/shared";
import { saveModelDomainPrefs, syncArtificialAnalysisScoreboard } from "./ai/aa-sync.ts";
import { detectLocalModels, ensureOpenCodeHarnessOnDemand, saveAaApiKey } from "./ai/engines.ts";
import {
  type ModelLabArenaInput,
  clearBotCliSessions,
  getLocalBotRuntimeDebug,
  listActiveLocalBotProcesses,
  runModelLabArena,
  runSinglePrompt,
  sanitizeDebugLine,
  stopLocalBotTurn,
} from "./ai/runner.ts";
import { saveUploadedAttachment, serveAttachmentFile, serveDirectAttachmentFile } from "./attachments.ts";
import {
  clearOrCompactThread,
  deleteThreadMessage,
  dispatchBotToThread,
  executeGreenlightedPlanForBot,
  pickMessageForBot,
  postThreadMessage,
  pushMessageToP2pIfRegistered,
  registerP2pBotStatusPusher,
  registerP2pMessagePusher,
  registerP2pWakeupPusher,
  resolveActionCard,
  resolveReviewDiff,
  retryOrEditThreadMessage,
  stopThreadAndClearQueues,
  unlockThreadOneShotGreenlight,
} from "./chat-engine.ts";
import { renderBotAvatarSvg } from "./avatar-svg.ts";
import { handleEntityMutations } from "./crud-handlers.ts";
import { makeId } from "./permissions.ts";
import type { ThreePaceStore } from "./db.ts";
import { handleVaultRoute } from "./routes-vault.ts";
import { isLegacyWorkbenchPath, legacyBlockedPayload } from "./legacy-paths.ts";
import { isSensitivePathSegment } from "./sensitive-paths.ts";
import {
  type ExportSelectionOptions,
  assertNotProtectedAppBundle,
  buildSelectiveRedactedExport,
  getFileGitDiff,
  resolveSafeMountedFile,
  scanMountedFolderTree,
} from "./fs-ops.ts";
import { getPublicCloudSyncConfig } from "./p2p/cloud-sync.ts";
import { type IrohP2pEngine, normalizeFriendInput } from "./p2p/iroh.ts";
import { type P2pSyncCoordinator, resolveAuthorizedDocFriendIds } from "./p2p/sync.ts";
import { handleComposioGetRoute, handleComposioMutationRoute } from "./routes-composio.ts";
import { handleExtendedGetRoute, handleExtendedMutationRoute } from "./routes-ext.ts";
import {
  buildMiniAppSdkJs,
  handleMiniAppProxyRequest,
  matchMiniAppProxyPath,
  registerP2pAndMiniAppRoutes,
  renderMiniAppHtml,
} from "./routes-p2p-miniapp.ts";
import { handlePluginsI18nGetRoute, handlePluginsI18nMutationRoute } from "./routes-plugins-i18n.ts";
import { handleSettingsGetRoute, handleSettingsMutationRoute } from "./routes-settings.ts";
import { handleVoiceAndUpdaterGetRoute, handleVoiceAndUpdaterMutationRoute } from "./routes-voice-updater.ts";
import { loadAssistantHeartbeatConfig, normalizeInboxItemBucket } from "./runtime/assistant-heartbeat.ts";
import { convertOfficeFileToHtml } from "./runtime/office-preview.ts";
import {
  ArchiveViewerError,
  inferMimeTypeFromPath,
  listZipEntries,
  readZipEntryBuffer,
  resolveDocAttachmentFilePath,
} from "./runtime/archive-viewer.ts";
import { getI18nState } from "./runtime/i18n-packs.ts";
import { listImPlugins } from "./runtime/im-plugins.ts";
import { exportDocToPdf, renderDocToPrintHtml, renderHtmlToPdfBuffer } from "./runtime/pdf-export.ts";
import { getOrGenerateDocPdfThumbnail } from "./runtime/pdf-thumbnail.ts";
import { controlRealProcess, execRealProcessCommand } from "./runtime/process-runner.ts";
import {
  buildSheetTabFromParsed,
  encodeXlsx,
  extractSheetDataFromDoc,
  parseXlsxOrCsvPayload,
} from "./runtime/xlsx-codec.ts";
import {
  listMobilePushDevices,
  notifyPairedMobiles,
  recordDesktopActivity,
  redactPushToken,
  registerMobilePushDevice,
  removeMobilePushDevice,
  unregisterMobilePushDevice,
} from "./runtime/push-notify.ts";
import {
  RemoteAccessManager,
  checkApiBearerAuth,
  extractValidRequestToken,
  isValidRemoteToken,
} from "./runtime/remote-access.ts";
import { resolveToolInvokeCaller } from "./runtime/mcp-session.ts";
import { RemoteControlManager } from "./runtime/remote-control.ts";
import { executeRoutineNow } from "./runtime/scheduler.ts";
import { controlThreadLoop } from "./runtime/loop-engine.ts";
import {
  handleWebhookEventTrigger,
  listEventTriggers,
  listScriptRoutines,
} from "./runtime/script-routines.ts";
import { cancelWakeup, createWakeup, fireWakeupNow, listWakeups } from "./runtime/wakeups.ts";
import { listWorkflowNetRuns, listWorkflowNets, resolveWorkflowNetGate } from "./runtime/workflow-net.ts";
import { getSystemPermissionsStatusAsync, requestMacPermission } from "./system-permissions.ts";
import {
  TOOL_DESCRIPTORS,
  type ToolInvokeInput,
  invokeBrowserToolAsync,
  invokeRegisteredTool,
  invokeRenderPdfTemplateAsync,
} from "./tool-registry.ts";

const ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:15300",
  "http://localhost:15300",
  "threepace-app://local",
  "capacitor://localhost",
  "ionic://localhost",
]);

export function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  customDomain?: string | null,
): void {
  const origin = req.headers.origin;
  let customOrigin: string | null = null;
  if (customDomain && customDomain.trim()) {
    try {
      const normalized = /^https?:\/\//i.test(customDomain.trim())
        ? customDomain.trim()
        : `https://${customDomain.trim()}`;
      customOrigin = new URL(normalized).origin;
    } catch {
      customOrigin = null;
    }
  }
  if (
    origin &&
    (ALLOWED_ORIGINS.has(origin) ||
      (customOrigin && origin === customOrigin) ||
      /^threepace(?:-app)?:\/\//.test(origin) ||
      /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) ||
      /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)(:\d+)?$/.test(
        origin,
      ) ||
      /^https?:\/\/[a-z0-9.-]+\.ts\.net(:\d+)?$/i.test(origin))
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:15300");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, If-None-Match");
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  res.setHeader("Access-Control-Allow-Credentials", "true");
}

const GZIP_MIN_BYTES = 4096;
const resAcceptsGzipMap = new WeakMap<ServerResponse, boolean>();

function appendVaryHeader(res: ServerResponse, token: string): void {
  const existing = res.getHeader("Vary");
  if (!existing) {
    res.setHeader("Vary", token);
    return;
  }
  const existingStr = Array.isArray(existing) ? existing.join(", ") : String(existing);
  const parts = existingStr
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
    parts.push(token);
    res.setHeader("Vary", parts.join(", "));
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  req?: IncomingMessage,
  forceGzip?: boolean,
): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!res.getHeader("Cache-Control")) {
    res.setHeader("Cache-Control", "no-store");
  }
  const json = JSON.stringify(payload);
  const acceptEncoding = req?.headers["accept-encoding"];
  const acceptsGzip =
    (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
    resAcceptsGzipMap.get(res) === true;
  const buf = Buffer.from(json, "utf8");
  if (acceptsGzip && (forceGzip || buf.byteLength > GZIP_MIN_BYTES)) {
    const compressed = gzipSync(buf, { level: 6 });
    res.setHeader("Content-Encoding", "gzip");
    appendVaryHeader(res, "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.byteLength));
    res.end(compressed);
    return;
  }
  res.end(buf);
}

async function sendJsonAsync(
  res: ServerResponse,
  status: number,
  payload: unknown,
  req?: IncomingMessage,
  forceGzip?: boolean,
  gzipLevel = 6,
): Promise<void> {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!res.getHeader("Cache-Control")) {
    res.setHeader("Cache-Control", "no-store");
  }
  const json = JSON.stringify(payload);
  const acceptEncoding = req?.headers["accept-encoding"];
  const acceptsGzip =
    (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
    resAcceptsGzipMap.get(res) === true;
  const buf = Buffer.from(json, "utf8");
  if (acceptsGzip && (forceGzip || buf.byteLength > GZIP_MIN_BYTES)) {
    const compressed = await gzipAsync(buf, { level: gzipLevel });
    res.setHeader("Content-Encoding", "gzip");
    appendVaryHeader(res, "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.byteLength));
    res.end(compressed);
    return;
  }
  res.setHeader("Content-Length", String(buf.byteLength));
  res.end(buf);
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

const ROUTES_DIRNAME = path.dirname(fileURLToPath(import.meta.url));

function resolveBuiltinMiniAppsDir(): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, "builtin-miniapps") : null,
    path.join(process.cwd(), "packages/server/builtin-miniapps"),
    path.resolve(ROUTES_DIRNAME, "../builtin-miniapps"),
    path.resolve(ROUTES_DIRNAME, "../../builtin-miniapps"),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // ignore stat errors
    }
  }
  return path.join(process.cwd(), "packages/server/builtin-miniapps");
}

function sanitizeMiniAppSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("..") || !/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function readMiniAppStorageFile(dataDir: string, safeSlug: string): Record<string, unknown> {
  const filePath = path.join(dataDir, "miniapp-storage", `${safeSlug}.json`);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeMiniAppStorageFile(dataDir: string, safeSlug: string, data: Record<string, unknown>): void {
  const dir = path.join(dataDir, "miniapp-storage");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${safeSlug}.json`);
  const tmpPath = path.join(dir, `.${safeSlug}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function buildThreePaceAppOsSdkScript(slug: string): string {
  const safeSlugJson = JSON.stringify(slug);
  return `<script>(function(){
if(window.threePaceApp)return;
var SLUG=${safeSlugJson};
var qsToken=(function(){try{return new URLSearchParams(window.location.search).get("token")||"";}catch(_){return "";}})();
function req(method,path,body){
  var headers={};
  if(body!==undefined)headers["Content-Type"]="application/json";
  if(qsToken)headers["Authorization"]="Bearer "+qsToken;
  return fetch(path,{method:method,headers:headers,body:body!==undefined?JSON.stringify(body):undefined}).then(function(r){
    return r.text().then(function(t){
      var d={};
      try{d=t?JSON.parse(t):{};}catch(_){d={ok:r.ok,raw:t};}
      if(!r.ok)throw new Error((d&&(d.error||d.message))||("HTTP "+r.status));
      return d;
    });
  });
}
window.threePaceApp={
  slug:SLUG,
  ai:{
    run:function(opts){return req("POST","/api/miniapp-sdk/ai-run",Object.assign({hidden:true},opts||{}));}
  },
  bots:{
    list:function(){return req("GET","/api/bootstrap?slim=1").then(function(d){return (d&&d.bots)||[];});},
    ask:function(botId,prompt){return req("POST","/api/miniapp-sdk/bots/ask",{botId:botId,prompt:prompt});}
  },
  storage:{
    get:function(key){
      return req("GET","/api/miniapp-sdk/storage/"+encodeURIComponent(SLUG)).then(function(d){
        var data=(d&&d.data)||{};
        return key===undefined?data:data[key];
      });
    },
    set:function(keyOrObj,val){
      var patch={};
      if(typeof keyOrObj==="string"){patch[keyOrObj]=val;}
      else if(keyOrObj&&typeof keyOrObj==="object"&&!Array.isArray(keyOrObj)){patch=keyOrObj;}
      return req("POST","/api/miniapp-sdk/storage/"+encodeURIComponent(SLUG),{patch:patch}).then(function(d){return (d&&d.data)||{};});
    }
  },
  inbox:{
    push:function(payload){return req("POST","/api/inbox/push",Object.assign({appSlug:SLUG},payload||{}));}
  },
  docs:{
    list:function(){return req("GET","/api/bootstrap?slim=1").then(function(d){return (d&&d.docs)||[];});},
    read:function(docId){return req("GET","/api/bootstrap?slim=1").then(function(d){var docs=(d&&d.docs)||[];return docs.find(function(x){return x.id===docId;})||null;});},
    create:function(payload){return req("POST","/api/docs",payload||{});},
    uploadLocal:function(payload){return req("POST","/api/docs/upload-local",payload||{});}
  },
  notify:function(payload){
    var p=typeof payload==="string"?{title:SLUG,summary:payload}:(payload||{});
    return req("POST","/api/inbox/push",Object.assign({appSlug:SLUG},p));
  },
  routines:{
    register:function(payload){return req("POST","/api/script-routines",payload||{});}
  },
  clipboard:{
    copyText:function(text){
      var s=String(text==null?"":text);
      if(navigator.clipboard&&typeof navigator.clipboard.writeText==="function"){
        return navigator.clipboard.writeText(s).then(function(){return true;});
      }
      try{
        var ta=document.createElement("textarea");
        ta.value=s;
        ta.style.position="fixed";
        ta.style.opacity="0";
        document.body.appendChild(ta);
        ta.select();
        var ok=document.execCommand("copy");
        document.body.removeChild(ta);
        return Promise.resolve(Boolean(ok));
      }catch(_){return Promise.resolve(false);}
    }
  }
};
})();</script>`;
}

export function createRequestHandler(
  store: ThreePaceStore,
  getPort: () => number,
  p2pEngine?: IrohP2pEngine,
  remoteAccess?: RemoteAccessManager,
) {
  const crud = handleEntityMutations(store);
  const p2pMiniApp = registerP2pAndMiniAppRoutes(null, { store, p2p: p2pEngine });
  const remoteAccessMgr = remoteAccess ?? new RemoteAccessManager(store.dataDir, getPort, { autoStart: false });
  const remoteControlMgr = new RemoteControlManager();
  p2pMiniApp.sync.setRemoteControlManager(remoteControlMgr);
  remoteAccessMgr.onStop(() => remoteControlMgr.stop());
  p2pMiniApp.sync.startBackgroundPullSync();
  registerP2pMessagePusher(store, (threadId, message) => p2pMiniApp.sync.pushMessageToPeers(threadId, message));
  registerP2pBotStatusPusher(store, (payload) => p2pMiniApp.sync.pushBotTurnStatus(payload));
  registerP2pWakeupPusher(store, (payload) => p2pMiniApp.sync.pushSilentWakeup(payload));

  interface SlimBootstrapCacheEntry {
    revision: number;
    expiresAt: number;
    jsonBuf: Buffer;
    gzipBuf: Buffer;
  }
  const SLIM_BOOTSTRAP_CACHE_TTL_MS = 1000;
  let storeRevision = 0;
  let slimBootstrapCache: SlimBootstrapCacheEntry | null = null;
  let slimBootstrapInflight: Promise<SlimBootstrapCacheEntry> | null = null;
  store.subscribe(() => {
    storeRevision += 1;
    slimBootstrapCache = null;
  });

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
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

      if (method === "GET" && (pathname === "/api/bootstrap" || pathname === "/api/snapshot")) {
        const isSlim = url.searchParams.get("slim") === "1" || url.searchParams.get("slim") === "true";

        if (isSlim) {
          const nowMs = Date.now();
          let entry: SlimBootstrapCacheEntry;
          if (
            slimBootstrapCache &&
            slimBootstrapCache.revision === storeRevision &&
            nowMs < slimBootstrapCache.expiresAt
          ) {
            entry = slimBootstrapCache;
          } else {
            if (!slimBootstrapInflight) {
              const revAtStart = storeRevision;
              const buildPromise = (async (): Promise<SlimBootstrapCacheEntry> => {
                const i18nState = getI18nState(store.dataDir);
                const rawSnap = store.getSnapshot();
                const allWorkflowNetRuns = listWorkflowNetRuns(store);
                const topThreadIds = new Set(
                  [...rawSnap.threads]
                    .sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0))
                    .slice(0, 10)
                    .map((t) => t.id),
                );
                const isStreamingMsg = (m: unknown): boolean =>
                  Boolean(m && typeof m === "object" && (m as { streaming?: boolean }).streaming === true);
                const SLIM_MAX_MESSAGES_PER_THREAD = 15;
                const slimMessagesByThread: typeof rawSnap.messagesByThread = {};
                for (const [threadId, msgs] of Object.entries(rawSnap.messagesByThread)) {
                  if (topThreadIds.has(threadId)) {
                    const recent = msgs.slice(-SLIM_MAX_MESSAGES_PER_THREAD);
                    const recentIds = new Set(recent.map((m) => m.id));
                    const extraStreaming = msgs.filter((m) => isStreamingMsg(m) && !recentIds.has(m.id));
                    slimMessagesByThread[threadId] = extraStreaming.length > 0 ? [...extraStreaming, ...recent] : recent;
                  } else {
                    slimMessagesByThread[threadId] = msgs.filter((m) => isStreamingMsg(m));
                  }
                }
                const slimSkills = (rawSnap.skills ?? []).map((sk) => ({
                  id: sk.id,
                  name: sk.name,
                  slug: sk.slug,
                  description: sk.description,
                  version: sk.version,
                  author: sk.author,
                  category: sk.category ?? null,
                  installed: sk.installed,
                  ...(sk.isSuperpowerPreset !== undefined ? { isSuperpowerPreset: sk.isSuperpowerPreset } : {}),
                  updatedAt: sk.updatedAt,
                  contentMd: "",
                }));
                const slimBots = (rawSnap.bots ?? []).map((b) => ({
                  ...b,
                  systemPrompt: "",
                  memoryGeneral: "",
                  memoryOwnerPrivate: "",
                }));
                const slimTaskLines = [...(rawSnap.taskLines ?? [])]
                  .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
                  .slice(0, 20);
                const slimMiniApps = (rawSnap.miniApps ?? []).map((app) => ({
                  ...app,
                  stateData: undefined,
                  htmlContent: app.htmlContent ? "<!--slim-->" : undefined,
                }));
                const slimProjects = (rawSnap.projects ?? []).map((proj) => ({
                  ...proj,
                  sharedMarkdown: "",
                }));
const toSlimDoc = (doc: DocItem): DocItem => {
  const ext = doc as DocItem & {
    mimeType?: string;
    sizeBytes?: number;
    sharedWith?: unknown;
    mountedPath?: string;
    previewUrl?: string;
  };
  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    ownerId: doc.ownerId,
    ownerName: doc.ownerName,
    ...(doc.ownerNodeId !== undefined ? { ownerNodeId: doc.ownerNodeId } : {}),
    ...(doc.isRemoteShared !== undefined ? { isRemoteShared: doc.isRemoteShared } : {}),
    ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
    ...(doc.groupId !== undefined ? { groupId: doc.groupId } : {}),
    ...(doc.category !== undefined ? { category: doc.category } : {}),
    ...(doc.parentId !== undefined ? { parentId: doc.parentId } : {}),
    visibility: doc.visibility,
    grants: doc.grants,
    content: "",
    ...(doc.pdfUrl !== undefined ? { pdfUrl: doc.pdfUrl } : {}),
    ...(doc.pdfAttachmentId !== undefined ? { pdfAttachmentId: doc.pdfAttachmentId } : {}),
    ...(doc.pdfFileName !== undefined ? { pdfFileName: doc.pdfFileName } : {}),
    ...(doc.pdfSizeBytes !== undefined ? { pdfSizeBytes: doc.pdfSizeBytes } : {}),
    ...(doc.fileUrl !== undefined ? { fileUrl: doc.fileUrl } : {}),
    ...(doc.fileAttachmentId !== undefined ? { fileAttachmentId: doc.fileAttachmentId } : {}),
    ...(doc.fileName !== undefined ? { fileName: doc.fileName } : {}),
    ...(doc.fileSizeBytes !== undefined ? { fileSizeBytes: doc.fileSizeBytes } : {}),
    ...(doc.fileMime !== undefined ? { fileMime: doc.fileMime } : {}),
    ...(ext.mimeType !== undefined ? { mimeType: ext.mimeType } : {}),
    ...(ext.sizeBytes !== undefined ? { sizeBytes: ext.sizeBytes } : {}),
    ...(ext.sharedWith !== undefined ? { sharedWith: ext.sharedWith } : {}),
    ...(ext.mountedPath !== undefined ? { mountedPath: ext.mountedPath } : {}),
    ...(ext.previewUrl !== undefined ? { previewUrl: ext.previewUrl } : {}),
    createdBy: doc.createdBy,
    ...(doc.createdByBotId !== undefined ? { createdByBotId: doc.createdByBotId } : {}),
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
  } as DocItem;
};

const slimDocs = (rawSnap.docs ?? []).map(toSlimDoc);
                const workflowNetRunsPayload = [...allWorkflowNetRuns]
                  .sort((a, b) => (b.updatedAt ?? b.startedAt ?? 0) - (a.updatedAt ?? a.startedAt ?? 0))
                  .slice(0, 10)
                  .map((run) => {
                    const r = run as typeof run & Record<string, unknown>;
                    const compactNodeStates: Record<
                      string,
                      { status: string; error?: string; startedAt?: number; finishedAt?: number }
                    > = {};
                    if (run.nodeStates && typeof run.nodeStates === "object") {
                      for (const [nodeId, st] of Object.entries(run.nodeStates)) {
                        if (!st) continue;
                        compactNodeStates[nodeId] = {
                          status: st.status,
                          ...(st.error ? { error: String(st.error).slice(0, 300) } : {}),
                          ...(st.startedAt !== undefined ? { startedAt: st.startedAt } : {}),
                          ...(st.finishedAt !== undefined ? { finishedAt: st.finishedAt } : {}),
                        };
                      }
                    }
                    return {
                      id: run.id,
                      netId: run.netId,
                      netName: run.netName,
                      threadId: run.threadId,
                      kind: run.kind,
                      status: run.status,
                      ...(run.currentNodeId !== undefined ? { currentNodeId: run.currentNodeId } : {}),
                      ...(r.currentNodeIds !== undefined ? { currentNodeIds: r.currentNodeIds } : {}),
                      ...(run.pendingGateCardId !== undefined ? { pendingGateCardId: run.pendingGateCardId } : {}),
                      ...(r.error !== undefined ? { error: r.error } : {}),
                      nodeStates: compactNodeStates,
                      startedAt: run.startedAt,
                      ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
                      updatedAt: run.updatedAt,
                    };
                  });
                const payload = {
                  ...rawSnap,
                  messagesByThread: slimMessagesByThread,
                  skills: slimSkills,
                  bots: slimBots,
                  taskLines: slimTaskLines,
                  miniApps: slimMiniApps,
                  projects: slimProjects,
                  docs: slimDocs,
                  locale: i18nState.locale,
                  languagePacks: i18nState.packs,
                  assistantHeartbeat: loadAssistantHeartbeatConfig(store.dataDir),
                  imPlugins: listImPlugins(store.dataDir),
                  scriptRoutines: listScriptRoutines(store),
                  eventTriggers: listEventTriggers(store),
                  cloudSync: getPublicCloudSyncConfig(store),
                  workflowNets: listWorkflowNets(store),
                  workflowNetRuns: workflowNetRunsPayload,
                };
                const jsonBuf = Buffer.from(JSON.stringify(payload), "utf8");
                const gzipBuf = await gzipAsync(jsonBuf, { level: 1 });
                const built: SlimBootstrapCacheEntry = {
                  revision: revAtStart,
                  expiresAt: Date.now() + SLIM_BOOTSTRAP_CACHE_TTL_MS,
                  jsonBuf,
                  gzipBuf,
                };
                if (storeRevision === revAtStart) {
                  slimBootstrapCache = built;
                }
                return built;
              })();
              slimBootstrapInflight = buildPromise;
              try {
                entry = await buildPromise;
              } finally {
                if (slimBootstrapInflight === buildPromise) {
                  slimBootstrapInflight = null;
                }
              }
            } else {
              entry = await slimBootstrapInflight;
            }
          }

          const etag = `W/"slim-${entry.revision}"`;
          const ifNoneMatch = req.headers["if-none-match"];
          if (
            typeof ifNoneMatch === "string" &&
            ifNoneMatch.split(",").some((token) => token.trim() === etag)
          ) {
            res.statusCode = 304;
            res.setHeader("ETag", etag);
            res.setHeader("Cache-Control", "no-cache");
            res.end();
            return;
          }

          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("ETag", etag);
          if (!res.getHeader("Cache-Control")) {
            res.setHeader("Cache-Control", "no-cache");
          }
          const acceptEncoding = req.headers["accept-encoding"];
          const acceptsGzip =
            (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
            resAcceptsGzipMap.get(res) === true;
          if (acceptsGzip) {
            res.setHeader("Content-Encoding", "gzip");
            appendVaryHeader(res, "Accept-Encoding");
            res.setHeader("Content-Length", String(entry.gzipBuf.byteLength));
            res.end(entry.gzipBuf);
          } else {
            res.setHeader("Content-Length", String(entry.jsonBuf.byteLength));
            res.end(entry.jsonBuf);
          }
          return;
        }

        const i18nState = getI18nState(store.dataDir);
        const rawSnap = store.getSnapshot();
        const allWorkflowNetRuns = listWorkflowNetRuns(store);
        await sendJsonAsync(
          res,
          200,
          {
            ...rawSnap,
            locale: i18nState.locale,
            languagePacks: i18nState.packs,
            assistantHeartbeat: loadAssistantHeartbeatConfig(store.dataDir),
            imPlugins: listImPlugins(store.dataDir),
            scriptRoutines: listScriptRoutines(store),
            eventTriggers: listEventTriggers(store),
            cloudSync: getPublicCloudSyncConfig(store),
            workflowNets: listWorkflowNets(store),
            workflowNetRuns: allWorkflowNetRuns,
          },
          req,
          true,
        );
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
          const formatParam = url.searchParams.get("format");
          const display = displayParam !== null ? Number(displayParam) : undefined;
          const scale = scaleParam !== null ? Number(scaleParam) : undefined;
          const maxWidth = widthParam !== null ? Number(widthParam) : undefined;
          try {
            const shot = await remoteControlMgr.captureScreen({
              display: Number.isFinite(display) ? display : undefined,
              scale: Number.isFinite(scale) ? scale : undefined,
              maxWidth: Number.isFinite(maxWidth) ? maxWidth : undefined,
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

      if (method === "GET") {
        if (pathname === "/api/mini-apps/sdk.js") {
          const js = buildMiniAppSdkJs();
          res.writeHead(200, {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(js);
          return;
        }
        const miniAppRenderParams = matchPath(pathname, "/api/mini-apps/:id/render");
        if (miniAppRenderParams?.id) {
          const rawQueryToken = url.searchParams.get("token")?.trim() || null;
          const validQueryToken =
            rawQueryToken && isValidRemoteToken(rawQueryToken, remoteAccessCfg) ? rawQueryToken : null;
          const rendered = renderMiniAppHtml(store, miniAppRenderParams.id, { token: validQueryToken });
          res.writeHead(rendered.status, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(rendered.html);
          return;
        }
        if (pathname === "/api/store/catalog") {
          const appsDir = resolveBuiltinMiniAppsDir();
          const snap = store.getSnapshot();
          const installedApps = snap.miniApps ?? [];
          const catalog: Array<Record<string, unknown>> = [];
          try {
            if (fs.existsSync(appsDir) && fs.statSync(appsDir).isDirectory()) {
              for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                const slug = sanitizeMiniAppSlug(entry.name);
                if (!slug) continue;
                const manifestPath = path.join(appsDir, slug, "manifest.json");
                if (!fs.existsSync(manifestPath)) continue;
                try {
                  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
                  const installedApp = installedApps.find(
                    (a) =>
                      a.storeSlug === slug ||
                      a.url === `/api/store/apps/${slug}/index.html` ||
                      a.url === `/api/store/apps/${slug}`,
                  );
                  catalog.push({
                    ...manifest,
                    slug: typeof manifest.slug === "string" && manifest.slug.trim() ? manifest.slug.trim() : slug,
                    installed: Boolean(installedApp),
                    ...(installedApp ? { installedAppId: installedApp.id } : {}),
                  });
                } catch {
                  // skip malformed manifest
                }
              }
            }
          } catch {
            // ignore scan error
          }
          catalog.sort((a, b) => {
            const catCmp = String(a.category ?? "").localeCompare(String(b.category ?? ""));
            if (catCmp !== 0) return catCmp;
            return String(a.name ?? a.slug ?? "").localeCompare(String(b.name ?? b.slug ?? ""));
          });
          sendJson(res, 200, { ok: true, apps: catalog }, req);
          return;
        }
        if (pathname.startsWith("/api/store/apps/")) {
          const rest = pathname.slice("/api/store/apps/".length);
          const slashIdx = rest.indexOf("/");
          const rawSlug = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
          const rawSubpath = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);
          const slug = sanitizeMiniAppSlug(decodeURIComponent(rawSlug));
          if (!slug) {
            sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
            return;
          }
          const appsDir = resolveBuiltinMiniAppsDir();
          const appRoot = path.resolve(appsDir, slug);
          const relFile = rawSubpath ? decodeURIComponent(rawSubpath) : "index.html";
          const safeRel = relFile.replace(/^\/+/, "") || "index.html";
          const targetPath = path.resolve(appRoot, safeRel);
          if (targetPath !== appRoot && !targetPath.startsWith(appRoot + path.sep)) {
            sendJson(res, 403, { ok: false, error: "Forbidden path" });
            return;
          }
          let finalPath = targetPath;
          try {
            if (fs.existsSync(finalPath) && fs.statSync(finalPath).isDirectory()) {
              finalPath = path.join(finalPath, "index.html");
            }
          } catch {
            // ignore
          }
          if (!fs.existsSync(finalPath) || !fs.statSync(finalPath).isFile()) {
            sendJson(res, 404, { ok: false, error: `Store app asset not found: ${slug}/${safeRel}` });
            return;
          }
          const ext = path.extname(finalPath).toLowerCase();
          if (ext === ".html" || ext === ".htm") {
            let html = fs.readFileSync(finalPath, "utf8");
            const sdkScript = buildThreePaceAppOsSdkScript(slug);
            if (/<\/head>/i.test(html)) {
              html = html.replace(/<\/head>/i, `${sdkScript}\n</head>`);
            } else {
              html = `${sdkScript}\n${html}`;
            }
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            });
            res.end(html);
            return;
          }
          const mime = inferMimeTypeFromPath(finalPath);
          const buf = fs.readFileSync(finalPath);
          res.writeHead(200, {
            "Content-Type": mime,
            "Content-Length": String(buf.byteLength),
            "Cache-Control": "no-store",
          });
          res.end(buf);
          return;
        }
        const storageGetParams = matchPath(pathname, "/api/miniapp-sdk/storage/:slug");
        if (storageGetParams?.slug) {
          const safeSlug = sanitizeMiniAppSlug(storageGetParams.slug);
          if (!safeSlug) {
            sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
            return;
          }
          const data = readMiniAppStorageFile(store.dataDir, safeSlug);
          sendJson(res, 200, { ok: true, slug: safeSlug, data });
          return;
        }
        const extGet = await handleExtendedGetRoute(store, p2pEngine, pathname, url.searchParams);
        if (extGet.handled) return sendJson(res, extGet.status ?? 200, extGet.payload);
        const voiceUpdGet = await handleVoiceAndUpdaterGetRoute(pathname, {
          store,
          updaterBaseDir: store.dataDir,
          searchParams: url.searchParams,
        });
        if (voiceUpdGet.handled) return sendJson(res, voiceUpdGet.status ?? 200, voiceUpdGet.payload);
        const settingsGet = await handleSettingsGetRoute(store, getPort, pathname);
        if (settingsGet.handled) return sendJson(res, settingsGet.status ?? 200, settingsGet.payload);
        const composioGet = await handleComposioGetRoute(store, pathname);
        if (composioGet.handled) return sendJson(res, composioGet.status ?? 200, composioGet.payload);
        const pluginsI18nGet = await handlePluginsI18nGetRoute(store, pathname, url.searchParams, matchPath);
        if (pluginsI18nGet.handled) return sendJson(res, pluginsI18nGet.status ?? 200, pluginsI18nGet.payload);
        const p2pGet = await p2pMiniApp.handleGet(pathname, url.searchParams);
        if (p2pGet.handled) return sendJson(res, p2pGet.status ?? 200, p2pGet.payload);
      }

      let params: Record<string, string> | null = null;

      if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-debug"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.fetchRemoteBotRuntime(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const runtime = getLocalBotRuntimeDebug(store, botId);
        if (!runtime) {
          sendJson(res, 404, { ok: false, error: `Bot runtime unavailable: ${botId}` });
          return;
        }
        sendJson(res, 200, { ok: true, runtime });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-processes"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.fetchRemoteBotProcesses(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        sendJson(res, 200, {
          ok: true,
          processes: listActiveLocalBotProcesses(store),
          serverPid: process.pid,
          uptimeSec: Math.round(process.uptime()),
        });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-logs"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.fetchRemoteServerLogs(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const syncStatus = p2pMiniApp.sync.getP2pSyncStatus();
        const botLogs = store
          .getSnapshot()
          .bots.filter((b) => !b.isRemoteFriendBot)
          .slice(0, 10)
          .map((b) => ({
            botId: b.id,
            botName: b.name,
            lines: (getLocalBotRuntimeDebug(store, b.id)?.recentTerminalLines ?? []).slice(-30),
          }));
        sendJson(res, 200, {
          ok: true,
          serverPid: process.pid,
          uptimeSec: Math.round(process.uptime()),
          outboxCount: syncStatus.outboxCount ?? 0,
          receivedCount: syncStatus.receivedCount,
          botLogs,
        });
        return;
      }

      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:attId/:filename"))) {
        const served = serveAttachmentFile(store, params.attId!, params.filename!, req, res);
        if (!served) sendJson(res, 404, { ok: false, error: "Attachment not found" });
        return;
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:filename"))) {
        const served = serveDirectAttachmentFile(store, params.filename!, req, res);
        if (!served) sendJson(res, 404, { ok: false, error: "Attachment not found" });
        return;
      }
      if (method === "GET" && pathname === "/api/docs") {
        const isSlim = url.searchParams.get("slim") === "1" || url.searchParams.get("slim") === "true";
        const projectIdFilter = url.searchParams.get("projectId")?.trim() || null;
        const categoryFilter = url.searchParams.get("category")?.trim() || null;
        const parentIdParam = url.searchParams.get("parentId");
        const kindFilter = url.searchParams.get("kind")?.trim() || null;
        if (isSlim) {
          const docsEtag = `W/"docs-slim-${storeRevision}"`;
          const ifNoneMatch = req.headers["if-none-match"];
          if (
            typeof ifNoneMatch === "string" &&
            ifNoneMatch.split(",").some((token) => token.trim() === docsEtag)
          ) {
            res.statusCode = 304;
            res.setHeader("ETag", docsEtag);
            res.setHeader("Cache-Control", "no-cache");
            res.end();
            return;
          }
          res.setHeader("ETag", docsEtag);
          res.setHeader("Cache-Control", "no-cache");
        }
        const rawDocs = store.getSnapshot().docs ?? [];
        const filtered = rawDocs.filter((doc) => {
          if (projectIdFilter && doc.projectId !== projectIdFilter) return false;
          if (categoryFilter && doc.category !== categoryFilter) return false;
          if (parentIdParam !== null) {
            const wantParent = parentIdParam.trim() || null;
            if ((doc.parentId ?? null) !== wantParent) return false;
          }
          if (kindFilter && doc.kind !== kindFilter) return false;
          return true;
        });
        const docs = isSlim
          ? filtered.map((doc) => {
              const ext = doc as DocItem & {
                mimeType?: string;
                sizeBytes?: number;
                sharedWith?: unknown;
                mountedPath?: string;
                previewUrl?: string;
              };
              return {
                id: doc.id,
                title: doc.title,
                kind: doc.kind,
                ownerId: doc.ownerId,
                ownerName: doc.ownerName,
                ...(doc.ownerNodeId !== undefined ? { ownerNodeId: doc.ownerNodeId } : {}),
                ...(doc.isRemoteShared !== undefined ? { isRemoteShared: doc.isRemoteShared } : {}),
                ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
                ...(doc.groupId !== undefined ? { groupId: doc.groupId } : {}),
                ...(doc.category !== undefined ? { category: doc.category } : {}),
                ...(doc.parentId !== undefined ? { parentId: doc.parentId } : {}),
                visibility: doc.visibility,
                grants: doc.grants,
                content: "",
                ...(doc.pdfUrl !== undefined ? { pdfUrl: doc.pdfUrl } : {}),
                ...(doc.pdfAttachmentId !== undefined ? { pdfAttachmentId: doc.pdfAttachmentId } : {}),
                ...(doc.pdfFileName !== undefined ? { pdfFileName: doc.pdfFileName } : {}),
                ...(doc.pdfSizeBytes !== undefined ? { pdfSizeBytes: doc.pdfSizeBytes } : {}),
                ...(doc.fileUrl !== undefined ? { fileUrl: doc.fileUrl } : {}),
                ...(doc.fileAttachmentId !== undefined ? { fileAttachmentId: doc.fileAttachmentId } : {}),
                ...(doc.fileName !== undefined ? { fileName: doc.fileName } : {}),
                ...(doc.fileSizeBytes !== undefined ? { fileSizeBytes: doc.fileSizeBytes } : {}),
                ...(doc.fileMime !== undefined ? { fileMime: doc.fileMime } : {}),
                ...(ext.mimeType !== undefined ? { mimeType: ext.mimeType } : {}),
                ...(ext.sizeBytes !== undefined ? { sizeBytes: ext.sizeBytes } : {}),
                ...(ext.sharedWith !== undefined ? { sharedWith: ext.sharedWith } : {}),
                ...(ext.mountedPath !== undefined ? { mountedPath: ext.mountedPath } : {}),
                ...(ext.previewUrl !== undefined ? { previewUrl: ext.previewUrl } : {}),
                createdBy: doc.createdBy,
                ...(doc.createdByBotId !== undefined ? { createdByBotId: doc.createdByBotId } : {}),
                updatedAt: doc.updatedAt,
                createdAt: doc.createdAt,
              };
            })
          : filtered;
        await sendJsonAsync(res, 200, { ok: true, slim: isSlim, docs }, req, false, 1);
        return;
      }
      if (
        (pathname.startsWith("/api/docs/") ||
          pathname.startsWith("/api/trash") ||
          pathname.startsWith("/api/reviews/") ||
          pathname === "/api/legacy/workbench/archive") &&
        (await handleVaultRoute({
          method,
          pathname,
          url,
          req,
          res,
          store,
          remoteAccess: remoteAccessCfg,
          readBody: () => readJsonBody(req),
          sendJson,
          matchPath,
          onDocsRestored: (docs) => {
            for (const d of docs) {
              // Restored docs are alive again locally; peers accept the upsert because restore bumps updatedAt
              // past the delete time recorded in their tombstones.
              p2pMiniApp.sync.clearDocTombstone(d.id);
              void p2pMiniApp.sync.pushDocUpdate(d).catch(() => {});
            }
          },
        }))
      ) {
        return;
      }
      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId"))) {
        const docId = params.docId!;
        const doc = (store.getSnapshot().docs ?? []).find((d) => d.id === docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
          return;
        }
        sendJson(res, 200, { ok: true, doc });
        return;
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/docs/:id/thumbnail"))) {
        const docId = params.id!;
        const doc = store.getSnapshot().docs.find((d) => d.id === docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          return;
        }
        const thumbPath = await getOrGenerateDocPdfThumbnail(store.dataDir, doc);
        if (!thumbPath) {
          sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          return;
        }
        let stat: fs.Stats;
        try {
          stat = await fs.promises.stat(thumbPath);
          if (!stat.isFile() || stat.size <= 0) {
            sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
            return;
          }
        } catch {
          sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          return;
        }
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(stat.size),
          "Cache-Control": "public, max-age=86400",
        });
        if (method === "HEAD") {
          res.end();
        } else {
          const stream = fs.createReadStream(thumbPath);
          stream.on("error", () => {
            if (!res.headersSent) {
              sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
            } else {
              res.end();
            }
          });
          stream.pipe(res);
        }
        return;
      }
      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:id/archive"))) {
        const docId = params.id!;
        const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
          return;
        }
        const zipPath = resolveDocAttachmentFilePath(store.dataDir, doc);
        if (!zipPath) {
          sendJson(res, 404, { ok: false, error: "Archive file not found" });
          return;
        }
        try {
          const entries = await listZipEntries(zipPath);
          let totalFiles = 0;
          let totalBytes = 0;
          for (const entry of entries) {
            if (!entry.isDir) {
              totalFiles += 1;
              totalBytes += entry.size;
            }
          }
          const fileName = doc.fileName || doc.pdfFileName || path.basename(zipPath);
          sendJson(res, 200, {
            ok: true,
            fileName,
            totalFiles,
            totalBytes,
            entries,
          });
        } catch (err) {
          const status = err instanceof ArchiveViewerError ? err.status : 400;
          sendJson(res, status, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:id/archive/entry"))) {
        const docId = params.id!;
        const entryPath = url.searchParams.get("path") ?? "";
        const isDownload = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
        const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
          return;
        }
        const zipPath = resolveDocAttachmentFilePath(store.dataDir, doc);
        if (!zipPath) {
          sendJson(res, 404, { ok: false, error: "Archive file not found" });
          return;
        }
        try {
          const result = await readZipEntryBuffer(zipPath, entryPath);
          const asciiFallback = result.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "entry";
          const disposition = isDownload ? "attachment" : "inline";
          const contentType =
            result.mime.startsWith("text/") || result.mime === "application/json"
              ? `${result.mime}; charset=utf-8`
              : result.mime;
          res.writeHead(200, {
            "Content-Type": contentType,
            "Content-Length": String(result.buffer.length),
            "Content-Disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
            "X-Content-Type-Options": "nosniff",
          });
          res.end(result.buffer);
        } catch (err) {
          const status = err instanceof ArchiveViewerError ? err.status : 400;
          sendJson(res, status, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId/export"))) {
        const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` });
          return;
        }
        const format = (url.searchParams.get("format") || "pdf").trim().toLowerCase();
        const rawStem = path
          .basename((doc.title || doc.id || "document").trim())
          .replace(/\.[^.]+$/, "")
          .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 72);
        const stem = rawStem || "document";
        const buildDisposition = (filename: string) => {
          const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "export";
          return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
        };

        if (format === "pdf") {
          const landscape =
            url.searchParams.get("landscape") === "1" ||
            (doc.kind === "sheet" && url.searchParams.get("landscape") !== "0");
          const html = renderDocToPrintHtml(doc, { landscape });
          const rendered = await renderHtmlToPdfBuffer(html);
          if (rendered.engine === "chrome_pdf" && rendered.buffer) {
            const filename = `${stem}.pdf`;
            res.writeHead(200, {
              "Content-Type": "application/pdf",
              "Content-Length": String(rendered.buffer.length),
              "Content-Disposition": buildDisposition(filename),
            });
            res.end(rendered.buffer);
          } else {
            const htmlBuf = Buffer.from(html, "utf8");
            const filename = `${stem}.html`;
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Length": String(htmlBuf.length),
              "Content-Disposition": buildDisposition(filename),
              "X-Export-Fallback": "html",
            });
            res.end(htmlBuf);
          }
          return;
        }

        if (format === "html") {
          const landscape =
            url.searchParams.get("landscape") === "1" ||
            (doc.kind === "sheet" && url.searchParams.get("landscape") !== "0");
          const html = renderDocToPrintHtml(doc, { landscape });
          const htmlBuf = Buffer.from(html, "utf8");
          const filename = `${stem}.html`;
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": String(htmlBuf.length),
            "Content-Disposition": buildDisposition(filename),
          });
          res.end(htmlBuf);
          return;
        }

        if (format === "md" || format === "markdown") {
          const mdText = docToMarkdownForExport(doc);
          const mdBuf = Buffer.from(mdText, "utf8");
          const filename = `${stem}.md`;
          res.writeHead(200, {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Length": String(mdBuf.length),
            "Content-Disposition": buildDisposition(filename),
          });
          res.end(mdBuf);
          return;
        }

        if (format === "csv") {
          const sheetIdxRaw = Number(url.searchParams.get("sheetIndex") ?? 0);
          const sheetIdx = Number.isFinite(sheetIdxRaw) && sheetIdxRaw >= 0 ? Math.floor(sheetIdxRaw) : 0;
          const csvText = docToCsvForExport(doc, sheetIdx);
          const csvBuf = Buffer.from(csvText, "utf8");
          const filename = `${stem}.csv`;
          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Length": String(csvBuf.length),
            "Content-Disposition": buildDisposition(filename),
          });
          res.end(csvBuf);
          return;
        }

        sendJson(res, 400, { ok: false, error: `Unsupported export format: ${format}` });
        return;
      }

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
        await handleGetRawFile(store, url, req, res, p2pMiniApp.sync);
        return;
      }

      if (method === "GET" && pathname === "/api/files/preview-html") {
        await handleGetPreviewHtml(store, url, res);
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
        if (!fs.existsSync(resolved.absolutePath)) {
          return sendJson(res, 404, { ok: false, error: "File not found" });
        }
        const stat = fs.statSync(resolved.absolutePath);
        if (stat.isDirectory()) {
          return sendJson(res, 400, { ok: false, error: "Target path is a directory" });
        }
        const content = fs.readFileSync(resolved.absolutePath, "utf8");
        const gitDiff = getFileGitDiff(folder, resolved.relativePath);
        sendJson(res, 200, { ok: true, ...resolved, content, gitDiff });
        return;
      }

      if (method === "GET" && pathname === "/api/wakeups") {
        const threadId = url.searchParams.get("threadId") || undefined;
        sendJson(res, 200, { ok: true, wakeups: listWakeups(store, threadId) });
        return;
      }

      if (
        method === "GET" &&
        ((params = matchPath(pathname, "/api/internal/skills/:skillId")) ||
          (params = matchPath(pathname, "/api/skills/:skillId")))
      ) {
        const key = (params.skillId ?? "").trim();
        const skills = store.getSnapshot().skills ?? [];
        const skill =
          skills.find((s) => s.id === key) ??
          skills.find((s) => s.slug.toLowerCase() === key.toLowerCase());
        if (!skill) {
          sendJson(res, 404, { ok: false, error: `Skill not found: ${key}` });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          id: skill.id,
          name: skill.name,
          slug: skill.slug,
          description: skill.description ?? "",
          contentMd: skill.contentMd ?? "",
        });
        return;
      }

      const body = await readJsonBody(req);

      if (method === "POST" && pathname === "/api/wakeups") {
        const created = createWakeup(store, {
          threadId: typeof body.threadId === "string" ? body.threadId : "",
          subscriberBotId: typeof body.subscriberBotId === "string" ? body.subscriberBotId : "",
          triggerKind: body.triggerKind as Parameters<typeof createWakeup>[1]["triggerKind"],
          targetBotId: typeof body.targetBotId === "string" ? body.targetBotId : null,
          targetProcessId: typeof body.targetProcessId === "string" ? body.targetProcessId : null,
          targetFilePath: typeof body.targetFilePath === "string" ? body.targetFilePath : null,
          triggerAt: typeof body.triggerAt === "number" ? body.triggerAt : null,
          delaySeconds: typeof body.delaySeconds === "number" ? body.delaySeconds : null,
          instruction: typeof body.instruction === "string" ? body.instruction : "",
          createdBy: body.createdBy === "bot" ? "bot" : "user",
          cardMessageId: typeof body.cardMessageId === "string" ? body.cardMessageId : null,
        });
        sendJson(res, created.ok ? 200 : 400, created);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/wakeups/:wakeupId/fire"))) {
        const fired = fireWakeupNow(
          store,
          params.wakeupId!,
          typeof body.triggerSummary === "string" ? body.triggerSummary : undefined,
        );
        sendJson(res, fired.ok ? 200 : 404, fired);
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/wakeups/:wakeupId"))) {
        const cancelled = cancelWakeup(store, params.wakeupId!);
        sendJson(res, cancelled.ok ? 200 : 404, cancelled);
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/loop/control"))) {
        const action = String(body.action ?? "").trim();
        if (action !== "pause" && action !== "resume" && action !== "stop") {
          sendJson(res, 400, { ok: false, error: "action 必须是 pause / resume / stop" });
          return;
        }
        const controlled = controlThreadLoop(store, params.threadId!, action);
        sendJson(res, controlled.ok ? 200 : 404, controlled);
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/stop"))) {
        const threadId = params.threadId!;
        const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
        const snapBeforeStop = store.getSnapshot();
        const threadMsgs = snapBeforeStop.messagesByThread[threadId] ?? [];
        const activeRemoteBotIdsInThread = new Set<string>();
        for (const msg of threadMsgs) {
          const isActiveStreaming = (msg as typeof msg & { streaming?: boolean }).streaming === true;
          const isRunningTaskCard =
            Boolean(msg.liveTaskCard) &&
            msg.liveTaskCard!.phase !== "completed" &&
            msg.liveTaskCard!.phase !== "cancelled";
          if (isActiveStreaming || isRunningTaskCard) {
            if (msg.senderBotId) activeRemoteBotIdsInThread.add(msg.senderBotId);
            if (msg.liveTaskCard?.leadBotId) activeRemoteBotIdsInThread.add(msg.liveTaskCard.leadBotId);
          }
        }
        const targetRemoteBots = snapBeforeStop.bots.filter((b) => {
          if (b.isRemoteFriendBot !== true) return false;
          if (botId) return b.id === botId;
          const isBusyInThread =
            (b.busy === true || (b.turnPhase !== undefined && b.turnPhase !== "idle")) &&
            b.activeThreadId === threadId;
          return isBusyInThread || activeRemoteBotIdsInThread.has(b.id);
        });

        const localResult = stopThreadAndClearQueues(store, threadId, botId);

        const remoteStoppedBotIds: string[] = [];
        if (targetRemoteBots.length > 0) {
          const REMOTE_STOP_TIMEOUT_MS = 4_000;
          const settled = await Promise.allSettled(
            targetRemoteBots.map(async (remoteBot) => {
              let timer: ReturnType<typeof setTimeout> | undefined;
              try {
                const stopRes = await Promise.race([
                  p2pMiniApp.sync.stopRemoteBotTurn(remoteBot.id),
                  new Promise<{ ok: false; status: number; error: string }>((resolve) => {
                    timer = setTimeout(
                      () => resolve({ ok: false, status: 504, error: "remote stop timed out" }),
                      REMOTE_STOP_TIMEOUT_MS,
                    );
                    timer.unref?.();
                  }),
                ]);
                return { botId: remoteBot.id, ok: Boolean(stopRes?.ok) };
              } finally {
                if (timer) clearTimeout(timer);
              }
            }),
          );
          for (const item of settled) {
            if (item.status === "fulfilled" && item.value.ok) {
              remoteStoppedBotIds.push(item.value.botId);
            }
          }
        }

        sendJson(res, 200, {
          ...localResult,
          stopped: localResult.stopped || remoteStoppedBotIds.length > 0,
          remoteStoppedBotIds,
        });
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/greenlight"))) {
        const threadId = params.threadId!;
        if (isThreadRemovedByPeer(store, threadId)) {
          sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法执行开工操作" });
          return;
        }
        const autoTrigger = body.autoTrigger === true;
        const customPrompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim() : null;
        const promptField = autoTrigger || customPrompt ? { prompt: customPrompt || "按已确认的方案开工执行吧" } : {};

        const snapNow = store.getSnapshot();
        const thread = snapNow.threads.find((t) => t.id === threadId);
        const group =
          thread?.kind === "group"
            ? snapNow.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
            : undefined;
        const threadMsgs = snapNow.messagesByThread[threadId] ?? [];
        const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
        const requestedMsgId = typeof body.messageId === "string" ? body.messageId.trim() : "";

        const targetMsg =
          (requestedMsgId ? threadMsgs.find((m) => m.id === requestedMsgId) : undefined) ??
          [...threadMsgs].reverse().find((m) => m.role !== "system") ??
          threadMsgs[threadMsgs.length - 1];

        let targetBot = requestedBotId
          ? snapNow.bots.find((b) => b.id === requestedBotId)
          : undefined;
        if (!targetBot && requestedMsgId && targetMsg?.role === "bot" && targetMsg.senderBotId) {
          targetBot = snapNow.bots.find((b) => b.id === targetMsg.senderBotId);
        }
        if (!targetBot && thread?.kind === "bot_dm") {
          targetBot = snapNow.bots.find((b) => b.id === thread.targetId);
        }
        if (!targetBot && group) {
          const lastBotSpeaker = [...threadMsgs].reverse().find((m) => m.role === "bot" && m.senderBotId);
          if (lastBotSpeaker?.senderBotId) {
            targetBot = snapNow.bots.find((b) => b.id === lastBotSpeaker.senderBotId);
          }
          if (!targetBot && group.memberBotIds.length > 0) {
            targetBot = snapNow.bots.find((b) => b.id === group.memberBotIds[0]);
          }
        }

        // Composer-only unlock (no explicit botId/messageId) keeps unlock thread-wide
        // so the caller's immediate follow-up postThreadMessage consumes it.
        const isComposerOnlyUnlock = !requestedBotId && !requestedMsgId;
        const scopedBotIdForUnlock = isComposerOnlyUnlock
          ? undefined
          : (requestedBotId || (requestedMsgId ? targetBot?.id : undefined));
        const unlocked = unlockThreadOneShotGreenlight(store, threadId, scopedBotIdForUnlock);
        if (!unlocked.ok) {
          sendJson(res, 404, unlocked);
          return;
        }

        if (!isComposerOnlyUnlock && body.wake !== false && targetBot?.isRemoteFriendBot === true) {
          void p2pMiniApp.sync
            .pushSilentWakeup({
              threadId,
              groupId: group?.id ?? null,
              messageId: targetMsg?.id ?? "",
              botId: targetBot.id,
              botName: targetBot.name,
              requestedBy: snapNow.me.id,
              requestedByName: snapNow.me.name,
              greenlight: true,
              targetOwnerNodeId: targetBot.ownerNodeId ?? null,
            })
            .catch(() => {});
          sendJson(res, 200, {
            ok: true,
            threadId,
            botId: targetBot.id,
            messageId: targetMsg?.id ?? null,
            discussionState: unlocked.discussionState,
            ...promptField,
            silentRemoteWakeup: true,
            woken: true,
          });
          return;
        }

        if (!isComposerOnlyUnlock && body.wake !== false && targetBot && targetMsg) {
          const executionResult = executeGreenlightedPlanForBot(
            store,
            threadId,
            targetMsg.id,
            targetBot.id,
            { customPrompt },
          );
          sendJson(res, 200, {
            ok: true,
            threadId,
            botId: targetBot.id,
            messageId: targetMsg.id,
            discussionState: unlocked.discussionState,
            ...promptField,
            woken: true,
            executionResult,
            pickResult: executionResult,
          });
          return;
        }

        sendJson(res, 200, {
          ok: true,
          threadId,
          botId: targetBot?.id ?? null,
          messageId: targetMsg?.id ?? null,
          discussionState: unlocked.discussionState,
          ...promptField,
          woken: false,
        });
        return;
      }

      const extMut = await handleExtendedMutationRoute(store, p2pEngine, method, pathname, body, matchPath, p2pMiniApp.sync);
      if (extMut.handled) {
        if (
          (extMut.status ?? 200) < 400 &&
          typeof body.apiKey === "string" &&
          body.apiKey.trim().length > 0 &&
          (pathname === "/api/engines/config" ||
            pathname === "/api/engines/accounts" ||
            pathname.startsWith("/api/engines/accounts/") ||
            pathname.startsWith("/api/ai/accounts/"))
        ) {
          void ensureOpenCodeHarnessOnDemand();
        }
        return sendJson(res, extMut.status ?? 200, extMut.payload);
      }
      const voiceUpdMut = await handleVoiceAndUpdaterMutationRoute(method, pathname, body, { store, updaterBaseDir: store.dataDir });
      if (voiceUpdMut.handled) return sendJson(res, voiceUpdMut.status ?? 200, voiceUpdMut.payload);
      const settingsMut = await handleSettingsMutationRoute(store, method, pathname, body, matchPath);
      if (settingsMut.handled) return sendJson(res, settingsMut.status ?? 200, settingsMut.payload);
      const composioMut = await handleComposioMutationRoute(store, method, pathname, body, matchPath);
      if (composioMut.handled) return sendJson(res, composioMut.status ?? 200, composioMut.payload);
      const pluginsI18nMut = await handlePluginsI18nMutationRoute(store, method, pathname, body, matchPath);
      if (pluginsI18nMut.handled) return sendJson(res, pluginsI18nMut.status ?? 200, pluginsI18nMut.payload);
      const p2pMut = await p2pMiniApp.handleMutation(method, pathname, body, matchPath);
      if (p2pMut.handled) return sendJson(res, p2pMut.status ?? 200, p2pMut.payload);

      if (method === "POST" && pathname === "/api/connect/mobile/config") {
        remoteAccessMgr.updateConfig({
          tunnelEnabled: typeof body.tunnelEnabled === "boolean" ? body.tunnelEnabled : undefined,
          customDomain: typeof body.customDomain === "string" ? body.customDomain : undefined,
          rotateToken: body.rotateToken === true,
          requireLanAuth: typeof body.requireLanAuth === "boolean" ? body.requireLanAuth : undefined,
          remoteControlEnabled:
            typeof body.remoteControlEnabled === "boolean" ? body.remoteControlEnabled : undefined,
        });
        if (!remoteAccessMgr.isRemoteControlEnabled()) {
          remoteControlMgr.stopCaffeinate();
        }
        const snap = store.getSnapshot();
        const status = await remoteAccessMgr.getMobileConnectStatus(snap.me.deviceName || os.hostname());
        sendJson(res, 200, status);
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/push/register") {
        try {
          const device = registerMobilePushDevice(
            {
              deviceId: String(body.deviceId ?? ""),
              deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
              pushToken: String(body.pushToken ?? ""),
              gatewayUrl: String(body.gatewayUrl ?? ""),
              platform: typeof body.platform === "string" ? body.platform : undefined,
              bundleId: typeof body.bundleId === "string" ? body.bundleId : undefined,
              sandbox: typeof body.sandbox === "boolean" ? body.sandbox : undefined,
            },
            store.dataDir,
          );
          sendJson(res, 200, {
            ok: true,
            device: { ...device, pushToken: redactPushToken(device.pushToken) },
          });
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      if (
        (method === "DELETE" && pathname === "/api/mobile/push/register") ||
        (method === "POST" && pathname === "/api/mobile/push/unregister")
      ) {
        const deviceId =
          typeof body.deviceId === "string" && body.deviceId.trim()
            ? body.deviceId.trim()
            : (url.searchParams.get("deviceId") ?? "").trim() || undefined;
        const pushToken =
          typeof body.pushToken === "string" && body.pushToken.trim()
            ? body.pushToken.trim()
            : (url.searchParams.get("pushToken") ?? "").trim() || undefined;
        if (!deviceId && !pushToken) {
          sendJson(res, 400, { ok: false, error: "Missing deviceId or pushToken" });
          return;
        }
        const out = unregisterMobilePushDevice({ deviceId, pushToken }, store.dataDir);
        sendJson(res, 200, { ok: true, removed: out.removed, removedCount: out.removedCount });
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
      if (method === "POST" && pathname === "/api/desktop/presence") {
        recordDesktopActivity();
        sendJson(res, 200, { ok: true, at: Date.now() });
        return;
      }

      if (method === "POST" && pathname === "/api/p2p/profile") {
        sendJson(res, 200, p2pMiniApp.sync.getLocalProfilePayload());
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/profile/lookup") {
        const rawInput = String(
          body.uri ??
            body.friendQrUri ??
            body.card ??
            body.nodeCard ??
            body.irohNodeId ??
            body.nodeId ??
            body.shareCard ??
            "",
        ).trim();
        const normalized = normalizeFriendInput(rawInput);
        const nodeCard = normalized.nodeCard || rawInput;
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
      if (method === "POST" && pathname === "/api/p2p/sync/miniapp-state") {
        const out = p2pMiniApp.sync.handleIncomingMiniAppStateSync(body);
        const status = out.ok
          ? 200
          : out.error?.includes("Rejected")
            ? 403
            : out.error?.includes("not found")
              ? 404
              : 400;
        sendJson(res, status, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/read-receipt") {
        const out = p2pMiniApp.sync.handleIncomingReadReceipt(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/wakeup") {
        const out = p2pMiniApp.sync.handleIncomingWakeup(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/task-card-action") {
        const out = p2pMiniApp.sync.handleIncomingTaskCardAction(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/miniapp-proxy") {
        const out = await p2pMiniApp.sync.handleIncomingMiniAppProxy(body);
        const status = out.ok
          ? 200
          : out.error?.includes("Forbidden") || out.error?.includes("Unauthorized")
            ? 403
            : out.error?.includes("not found")
              ? 404
              : 400;
        sendJson(res, status, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/peer-file") {
        const out = p2pMiniApp.sync.handleIncomingPeerFileRequest(body);
        const status = out.ok
          ? 200
          : out.error?.includes("Forbidden") || out.error?.includes("Unauthorized")
            ? 403
            : out.error?.includes("not found")
              ? 404
              : 400;
        sendJson(res, status, out);
        return;
      }
      if (method === "POST" && (pathname === "/api/internal/notify" || pathname === "/api/notifiers/send")) {
        const rawText = typeof body.text === "string" ? body.text : "";
        if (!rawText.trim()) {
          sendJson(res, 400, { ok: false, error: "text is required" });
          return;
        }
        const rawThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        const rawGroupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
        const rawGroupName = typeof body.groupName === "string" ? body.groupName.trim() : "";
        const rawTarget = typeof body.target === "string" ? body.target.trim() : "";
        const senderName =
          typeof body.senderName === "string" && body.senderName.trim() ? body.senderName.trim() : "通知器";
        const notifierBadge =
          typeof body.badge === "string" && body.badge.trim() ? body.badge.trim() : "通知器";
        const notifierColor =
          typeof body.color === "string" && body.color.trim() ? body.color.trim() : null;
        const senderAvatarUrl =
          typeof body.avatarUrl === "string" && body.avatarUrl.trim() ? body.avatarUrl.trim() : null;

        const notifyOutcome = store.mutate("notifier_message", (snap, helpers) => {
          const resolveTargetThread = () => {
            if (rawThreadId) {
              const byId = snap.threads.find((t) => t.id === rawThreadId);
              if (byId) return byId;
            }
            if (rawGroupId) {
              const group = snap.groups.find((g) => g.id === rawGroupId);
              if (group) {
                const byGroupThread = snap.threads.find((t) => t.id === group.threadId || t.targetId === group.id);
                if (byGroupThread) return byGroupThread;
              }
              const directByGroup = snap.threads.find((t) => t.kind === "group" && t.targetId === rawGroupId);
              if (directByGroup) return directByGroup;
            }
            const nameCandidate = rawGroupName || rawTarget;
            if (nameCandidate) {
              // Exact threadId / groupId match when passed via `target`
              const exactThread = snap.threads.find((t) => t.id === nameCandidate);
              if (exactThread) return exactThread;
              const exactGroup = snap.groups.find((g) => g.id === nameCandidate);
              if (exactGroup) {
                const byGroupThread = snap.threads.find((t) => t.id === exactGroup.threadId || t.targetId === exactGroup.id);
                if (byGroupThread) return byGroupThread;
              }
              const lower = nameCandidate.toLowerCase();
              const groupByName =
                snap.groups.find((g) => g.name.trim().toLowerCase() === lower) ??
                snap.groups.find((g) => g.name.trim().toLowerCase().includes(lower));
              if (groupByName) {
                const byGroupThread = snap.threads.find((t) => t.id === groupByName.threadId || t.targetId === groupByName.id);
                if (byGroupThread) return byGroupThread;
              }
              const threadByTitle =
                snap.threads.find((t) => t.title.trim().toLowerCase() === lower) ??
                snap.threads.find((t) => t.title.trim().toLowerCase().includes(lower));
              if (threadByTitle) return threadByTitle;
            }
            return null;
          };

          const targetThread = resolveTargetThread();
          if (!targetThread) {
            return { ok: false as const, error: "Target thread or group not found" };
          }

          const now = Date.now();
          const msg: Message = {
            id: `msg_notify_${crypto.randomBytes(6).toString("hex")}`,
            threadId: targetThread.id,
            role: "bot",
            kind: "text",
            isNotifier: true,
            senderName,
            notifierBadge,
            notifierColor,
            senderAvatarUrl,
            text: rawText,
            createdAt: now,
          };
          const list = (snap.messagesByThread[targetThread.id] ??= []);
          list.push(msg);
          targetThread.hidden = false;
          targetThread.lastMessagePreview = rawText.trim().slice(0, 120);
          targetThread.lastMessageAt = Math.max(targetThread.lastMessageAt || 0, now);
          helpers.emitMessage(msg);
          return { ok: true as const, threadId: targetThread.id, message: msg };
        });

        if (!notifyOutcome.ok) {
          sendJson(res, 404, notifyOutcome);
          return;
        }
        // Sync to P2P peers if this thread belongs to a shared group/DM
        pushMessageToP2pIfRegistered(store, notifyOutcome.threadId, notifyOutcome.message);
        // NOTE: By default (triggerMentionWakeup !== true), NEVER wakes any AI bot (0 AI, 0 token cost).
        sendJson(res, 200, notifyOutcome);
        return;
      }

      if (method === "POST" && (pathname === "/api/internal/workflow-progress" || pathname === "/api/workflow-progress")) {
        const op = typeof body.op === "string" ? body.op.trim().toLowerCase() : "";
        const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        if (!threadId) {
          sendJson(res, 400, { ok: false, error: "threadId is required" });
          return;
        }
        if (op !== "start" && op !== "step" && op !== "gate" && op !== "finish") {
          sendJson(res, 400, { ok: false, error: `Unsupported workflow-progress op: ${op || "(empty)"}` });
          return;
        }
        const now = Date.now();
        const normalizeStepStatus = (raw: unknown): "pending" | "running" | "done" | "blocked" => {
          const s = String(raw ?? "").trim().toLowerCase();
          if (s === "running" || s === "in_progress") return "running";
          if (s === "done" || s === "completed" || s === "success") return "done";
          if (s === "blocked" || s === "failed" || s === "error") return "blocked";
          return "pending";
        };

        const outcome = store.mutate("workflow_progress_update", (snap, helpers) => {
          const msgs = (snap.messagesByThread[threadId] ??= []);
          const requestedTaskLineId =
            typeof body.taskLineId === "string" && body.taskLineId.trim() ? body.taskLineId.trim() : "";
          const requestedBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : "";
          const bot =
            (requestedBotId ? snap.bots.find((b) => b.id === requestedBotId) : null) ??
            snap.bots.find((b) => b.dmThreadId === threadId) ??
            snap.bots.find((b) => !b.isRemoteFriendBot) ??
            null;
          const leadBotId = requestedBotId || bot?.id || "bot_system";
          const senderName = bot?.name || "Workflow";

          const findExistingMsg = (tlId: string): Message | undefined => {
            if (!tlId) return undefined;
            for (let i = msgs.length - 1; i >= 0; i -= 1) {
              const m = msgs[i];
              if (m?.liveTaskCard?.taskLineId === tlId) return m;
            }
            return undefined;
          };

          if (op === "start") {
            const taskLineId = requestedTaskLineId || `wf_prog_${now}_${Math.random().toString(36).slice(2, 7)}`;
            const title =
              typeof body.title === "string" && body.title.trim() ? body.title.trim() : "自动化工作流执行中";
            const rawSteps = Array.isArray(body.steps) ? body.steps : [];
            const steps: NonNullable<LiveTaskCardPayload["steps"]> = rawSteps.map((st, idx) => {
              const rec = st && typeof st === "object" ? (st as Record<string, unknown>) : {};
              const stepStatus = normalizeStepStatus(rec.status);
              return {
                id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `step_${idx + 1}`,
                title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : `步骤 ${idx + 1}`,
                status: stepStatus,
                ...(typeof rec.assigneeName === "string" && rec.assigneeName.trim()
                  ? { prompt: rec.assigneeName.trim() }
                  : {}),
                ...(stepStatus === "running" ? { startedAt: now } : {}),
                ...(stepStatus === "done" ? { completedAt: now } : {}),
              };
            });

            const existing = findExistingMsg(taskLineId);
            if (existing && existing.liveTaskCard) {
              existing.text = title;
              existing.liveTaskCard = {
                ...existing.liveTaskCard,
                title,
                phase: "running",
                steps: steps.length > 0 ? steps : existing.liveTaskCard.steps,
                updatedAt: now,
              };
              const thread = snap.threads.find((t) => t.id === threadId);
              if (thread) {
                thread.lastMessagePreview = title.slice(0, 120);
                thread.lastMessageAt = now;
              }
              return { ok: true as const, created: false, taskLineId, message: structuredClone(existing) };
            }

            const card: LiveTaskCardPayload = {
              taskLineId,
              mode: "solo",
              specEnabled: false,
              approvalRequired: false,
              phase: "running",
              leadBotId,
              title,
              startedAt: now,
              updatedAt: now,
              steps,
            };
            const msg: Message = {
              id: `msg_wf_${now}_${Math.random().toString(36).slice(2, 7)}`,
              threadId,
              role: "bot",
              senderBotId: leadBotId,
              senderName,
              kind: "task_card",
              text: title,
              liveTaskCard: card,
              createdAt: now,
            };
            msgs.push(msg);
            const thread = snap.threads.find((t) => t.id === threadId);
            if (thread) {
              thread.lastMessagePreview = title.slice(0, 120);
              thread.lastMessageAt = now;
            }
            helpers.emitMessage(msg);
            return { ok: true as const, created: true, taskLineId, message: structuredClone(msg) };
          }

          if (!requestedTaskLineId) {
            return { ok: false as const, status: 400, error: "taskLineId is required for step/gate/finish" };
          }
          const existing = findExistingMsg(requestedTaskLineId);
          if (!existing || !existing.liveTaskCard) {
            return {
              ok: false as const,
              status: 404,
              error: `Live task card not found for taskLineId=${requestedTaskLineId}`,
            };
          }

          if (op === "step") {
            const stepId = typeof body.stepId === "string" ? body.stepId.trim() : "";
            if (!stepId) {
              return { ok: false as const, status: 400, error: "stepId is required for op=step" };
            }
            const nextStatus = normalizeStepStatus(body.status);
            const steps = [...(existing.liveTaskCard.steps ?? [])];
            const idx = steps.findIndex((s) => s.id === stepId);
            const detail = typeof body.detail === "string" && body.detail.trim() ? body.detail.trim() : undefined;
            const stepTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
            const assigneeName =
              typeof body.assigneeName === "string" && body.assigneeName.trim() ? body.assigneeName.trim() : undefined;
            if (idx >= 0) {
              const prev = steps[idx]!;
              steps[idx] = {
                ...prev,
                ...(stepTitle ? { title: stepTitle } : {}),
                ...(detail || assigneeName ? { prompt: detail ?? assigneeName } : {}),
                status: nextStatus,
                ...(nextStatus === "running" && !prev.startedAt ? { startedAt: now } : {}),
                ...(nextStatus === "done" || nextStatus === "blocked" ? { completedAt: now } : {}),
              };
            } else {
              steps.push({
                id: stepId,
                title: stepTitle ?? stepId,
                ...(detail || assigneeName ? { prompt: detail ?? assigneeName } : {}),
                status: nextStatus,
                ...(nextStatus === "running" ? { startedAt: now } : {}),
                ...(nextStatus === "done" || nextStatus === "blocked" ? { completedAt: now } : {}),
              });
            }
            existing.liveTaskCard = {
              ...existing.liveTaskCard,
              phase: existing.liveTaskCard.phase === "awaiting_approval" ? "running" : existing.liveTaskCard.phase,
              steps,
              updatedAt: now,
            };
          } else if (op === "gate") {
            const gateTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
            const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : undefined;
            existing.liveTaskCard = {
              ...existing.liveTaskCard,
              ...(gateTitle ? { title: gateTitle } : {}),
              phase: "awaiting_approval",
              approvalRequired: true,
              updatedAt: now,
            };
            if (summary) {
              existing.text = summary;
            }
          } else if (op === "finish") {
            const rawStatus = typeof body.status === "string" ? body.status.trim().toLowerCase() : "completed";
            const finalPhase = (rawStatus === "failed" ? "failed" : "completed") as LiveTaskCardPhase;
            const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : undefined;
            const docRefs = Array.isArray(body.docRefs)
              ? body.docRefs
                  .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
                  .map((d) => ({
                    id: typeof d.id === "string" ? d.id : "",
                    title: typeof d.title === "string" ? d.title : typeof d.id === "string" ? d.id : "文档",
                  }))
                  .filter((d) => d.id || d.title)
              : [];
            existing.liveTaskCard = {
              ...existing.liveTaskCard,
              phase: finalPhase,
              updatedAt: now,
              ...(docRefs.length > 0 ? ({ docRefs } as Record<string, unknown>) : {}),
            };
            if (summary) {
              existing.text =
                docRefs.length > 0
                  ? `${summary}\n\n相关文档：${docRefs.map((d) => d.title).join("、")}`
                  : summary;
            } else if (docRefs.length > 0) {
              existing.text = `${existing.liveTaskCard.title}\n\n相关文档：${docRefs.map((d) => d.title).join("、")}`;
            }
          }

          const thread = snap.threads.find((t) => t.id === threadId);
          if (thread) {
            thread.lastMessagePreview = existing.text.slice(0, 120);
            thread.lastMessageAt = now;
          }
          return { ok: true as const, created: false, taskLineId: requestedTaskLineId, message: structuredClone(existing) };
        });

        if (!outcome.ok) {
          sendJson(res, outcome.status ?? 400, { ok: false, error: outcome.error });
          return;
        }
        if (!outcome.created) {
          store.broadcast({
            type: "message_updated",
            threadId,
            message: outcome.message,
            at: now,
          } as unknown as Parameters<typeof store.broadcast>[0]);
        }
        pushMessageToP2pIfRegistered(store, threadId, outcome.message);
        sendJson(res, 200, {
          ok: true,
          taskLineId: outcome.taskLineId,
          messageId: outcome.message.id,
          liveTaskCard: outcome.message.liveTaskCard,
        });
        return;
      }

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

      if (method === "PATCH" && pathname === "/api/files/rename") {
        handleRenameFile(store, body, res);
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
        if (
          result.ok &&
          result.message &&
          !("deduplicated" in result && result.deduplicated) &&
          (thread?.kind === "friend_dm" || thread?.kind === "group")
        ) {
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
        if (
          result.ok &&
          result.message &&
          !("deduplicated" in result && result.deduplicated) &&
          (thread?.kind === "friend_dm" || thread?.kind === "group")
        ) {
          void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
        }
        sendJson(res, 200, result);
        return;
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
          return;
        }
        const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
        if (result.message && (thread?.kind === "friend_dm" || thread?.kind === "group")) {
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
        const deleted = deleteThreadMessage(store, params.threadId!, params.messageId!);
        p2pMiniApp.sync.recordDeletedMessageId(params.messageId!);
        sendJson(res, 200, deleted);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId/retry"))) {
        const text = typeof body.text === "string" ? body.text : undefined;
        sendJson(res, 200, retryOrEditThreadMessage(store, params.threadId!, params.messageId!, text));
        return;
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
        return;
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
            return;
          }
          if (body.pinned === undefined) {
            sendJson(res, 200, { ok: true, message: edited });
            return;
          }
        }
        sendJson(res, 200, crud.pinMessage(params.messageId!, body as { pinned?: boolean }));
        return;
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
            return;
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
          return;
        }
        sendJson(res, 200, resolveActionCard(store, params.cardId!, resolution, actor));
        return;
      }

      if (method === "POST" && pathname === "/api/projects") {
        const created = crud.createProject(body);
        if (created.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(created.project).catch(() => {});
        }
        return sendJson(res, 200, created);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/projects/:projectId/permissions"))) {
        const added = crud.addProjectCustomPermission(params.projectId!, body);
        if (added.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(added.project).catch(() => {});
        }
        return sendJson(res, 200, added);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/projects/:projectId/permissions/:permId"))) {
        const removed = crud.deleteProjectCustomPermission(params.projectId!, params.permId!);
        if (removed.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(removed.project).catch(() => {});
        }
        return sendJson(res, 200, removed);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId/permissions"))) {
        const updated = crud.patchProjectPermissions(params.projectId!, body);
        if (updated.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
        }
        return sendJson(res, 200, updated);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId/roles"))) {
        const updated = crud.patchProjectRoles(params.projectId!, body);
        if (updated.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
        }
        return sendJson(res, 200, updated);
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
        return sendJson(res, 200, updated);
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
        return sendJson(res, 200, deleted);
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
          p2pMiniApp.sync.forgetPeer(deleted.irohNodeId, { keepFriendRemoveOutbox: true });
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
      if (method === "POST" && (params = matchPath(pathname, "/api/groups/:groupId/leave"))) {
        const left = crud.leaveGroup(params.groupId!);
        if (left.memberFriendIds.length > 0) {
          void p2pMiniApp.sync
            .sendGroupRemove(params.groupId!, left.memberFriendIds, { selfLeave: true })
            .catch(() => {});
        }
        return sendJson(res, 200, left);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/groups/:groupId/shared-screen"))) {
        return sendJson(res, 200, crud.patchGroupSharedScreen(params.groupId!, body));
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
        return sendJson(res, 200, updated);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/groups/:groupId"))) {
        const deleted = crud.deleteGroup(params.groupId!);
        if (deleted.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupRemove(params.groupId!, deleted.memberFriendIds).catch(() => {});
        }
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/onboarding") {
        const out = crud.completeOnboarding(body);
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      if (method === "POST" && pathname === "/api/bots") return sendJson(res, 200, crud.createBot(body));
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
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-stop"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.stopRemoteBotTurn(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const stopped = stopLocalBotTurn(store, botId);
        sendJson(res, 200, { ok: true, stopped, botId: bot.id, botName: bot.name });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-exec"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        const command = typeof body.command === "string" ? body.command.trim() : "";
        const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;
        if (!command) {
          sendJson(res, 400, { ok: false, error: "command is required" });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.execRemoteBotCommand(botId, { command, cwd });
          sendJson(res, remoteRes.status, remoteRes);
          return;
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
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-kill-process"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        const pid = typeof body.pid === "number" && Number.isInteger(body.pid) ? body.pid : 0;
        if (pid <= 0) {
          sendJson(res, 400, { ok: false, error: "Valid pid is required" });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.killRemoteBotProcess(botId, pid);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const matched = listActiveLocalBotProcesses(store).find((p) => p.pid === pid);
        if (!matched) {
          sendJson(res, 404, { ok: false, error: `Active 3pace bot process not found for pid=${pid}` });
          return;
        }
        let killed = false;
        try {
          process.kill(pid, "SIGTERM");
          killed = true;
        } catch {
          killed = false;
        }
        sendJson(res, 200, { ok: true, killed, pid });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-reset"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.resetRemoteBotSession(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const clearedSessions = clearBotCliSessions(store, botId);
        sendJson(res, 200, { ok: true, botId: bot.id, botName: bot.name, clearedSessions });
        return;
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/bots/:botId"))) return sendJson(res, 200, crud.patchBot(params.botId!, body));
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
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/docs") {
        let createPayload: Record<string, unknown> = { ...body };
        if (body.kind === "pdf") {
          const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
          const rawTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "未命名PDF";
          const rawFileName =
            typeof body.fileName === "string" && body.fileName.trim()
              ? body.fileName.trim()
              : typeof body.pdfFileName === "string" && body.pdfFileName.trim()
                ? body.pdfFileName.trim()
                : `${rawTitle.replace(/\.pdf$/i, "")}.pdf`;
          if (dataBase64) {
            const uploaded = saveUploadedAttachment(store, {
              name: rawFileName.toLowerCase().endsWith(".pdf") ? rawFileName : `${rawFileName}.pdf`,
              mimeType: "application/pdf",
              dataBase64,
            });
            createPayload = {
              ...body,
              title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : rawFileName.replace(/\.pdf$/i, ""),
              kind: "pdf",
              pdfUrl: uploaded.attachment.url,
              pdfAttachmentId: uploaded.attachment.id,
              pdfFileName: uploaded.attachment.name,
              pdfSizeBytes: uploaded.attachment.sizeBytes,
            };
          }
          delete createPayload.dataBase64;
          delete createPayload.fileName;
        } else if (body.kind === "file") {
          const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
          const rawTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "未命名文件";
          const rawFileName =
            typeof body.fileName === "string" && body.fileName.trim() ? body.fileName.trim() : rawTitle;
          if (dataBase64) {
            const inferredMime =
              typeof body.fileMime === "string" && body.fileMime.trim()
                ? body.fileMime.trim()
                : inferMimeTypeFromPath(rawFileName);
            const uploaded = saveUploadedAttachment(store, {
              name: rawFileName,
              mimeType: inferredMime,
              dataBase64,
            });
            const ext = path.extname(rawFileName);
            const stemTitle = ext ? rawFileName.slice(0, rawFileName.length - ext.length).trim() || rawFileName : rawFileName;
            createPayload = {
              ...body,
              title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : stemTitle,
              kind: "file",
              fileUrl: uploaded.attachment.url,
              fileAttachmentId: uploaded.attachment.id,
              fileName: uploaded.attachment.name,
              fileSizeBytes: uploaded.attachment.sizeBytes,
              fileMime: uploaded.attachment.mimeType,
            };
          }
          delete createPayload.dataBase64;
        }
        const created = crud.createDoc(createPayload);
        if (created.ok && created.doc) {
          void p2pMiniApp.sync.pushDocUpdate(created.doc).catch(() => {});
        }
        return sendJson(res, 200, created);
      }
      if (method === "POST" && pathname === "/api/docs/resolve-clipboard-files") {
        const snap = store.getSnapshot();
        const docIds = Array.isArray(body.docIds)
          ? body.docIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : [];
        const attachmentIds = Array.isArray(body.attachmentIds)
          ? body.attachmentIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : [];
        const fileUrls = Array.isArray(body.fileUrls)
          ? body.fileUrls.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : [];

        const resolvedSet = new Set<string>();
        const filePaths: string[] = [];
        const addPath = (p: string | null | undefined) => {
          if (!p) return;
          try {
            if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return;
          } catch {
            return;
          }
          if (!resolvedSet.has(p)) {
            resolvedSet.add(p);
            filePaths.push(p);
          }
        };

        let clipboardTmpDir: string | null = null;
        const ensureClipboardTmpDir = (): string => {
          if (!clipboardTmpDir) {
            clipboardTmpDir = path.join(os.tmpdir(), "3pace-clipboard");
            fs.mkdirSync(clipboardTmpDir, { recursive: true });
          }
          return clipboardTmpDir;
        };

        for (const docId of docIds) {
          const doc = snap.docs.find((d) => d.id === docId.trim());
          if (!doc) continue;
          const existingDiskPath = resolveDocAttachmentFilePath(store.dataDir, doc);
          if (existingDiskPath) {
            addPath(existingDiskPath);
            continue;
          }
          const rawTitle = (doc.title || doc.id || "document").trim();
          const safeStem =
            path
              .basename(rawTitle)
              .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
              .replace(/^_+|_+$/g, "")
              .slice(0, 72) || doc.id;
          const dir = ensureClipboardTmpDir();
          if (doc.kind === "sheet") {
            const filename = safeStem.toLowerCase().endsWith(".csv") ? safeStem : `${safeStem.replace(/\.[^.]+$/, "") || safeStem}.csv`;
            const targetPath = path.join(dir, filename);
            fs.writeFileSync(targetPath, docToCsvForExport(doc, 0), "utf8");
            addPath(targetPath);
          } else {
            const hasExt = doc.kind === "code" && /\.[a-z0-9]{1,8}$/i.test(safeStem);
            const filename = hasExt
              ? safeStem
              : safeStem.toLowerCase().endsWith(".md")
                ? safeStem
                : `${safeStem.replace(/\.[^.]+$/, "") || safeStem}.md`;
            const targetPath = path.join(dir, filename);
            fs.writeFileSync(targetPath, docToMarkdownForExport(doc), "utf8");
            addPath(targetPath);
          }
        }

        for (const attId of attachmentIds) {
          const p = resolveDocAttachmentFilePath(store.dataDir, { fileAttachmentId: attId.trim() });
          addPath(p);
        }

        for (const fUrl of fileUrls) {
          const p = resolveDocAttachmentFilePath(store.dataDir, { fileUrl: fUrl.trim() });
          addPath(p);
        }

        return sendJson(res, 200, { ok: true, filePaths });
      }
      if (method === "POST" && pathname === "/api/docs/batch") {
        const action =
          body.action === "move_category" || body.action === "move_folder" || body.action === "delete"
            ? body.action
            : null;
        if (!action) {
          return sendJson(res, 400, { ok: false, error: 'action must be "move_category", "move_folder", or "delete"' });
        }
        const ids = Array.isArray(body.ids)
          ? body.ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          : [];
        if (ids.length === 0) {
          return sendJson(res, 400, { ok: false, error: "ids (non-empty array) is required" });
        }
        const result = crud.batchDocs({
          ids,
          action,
          category: typeof body.category === "string" ? body.category : body.category === null ? null : undefined,
          parentId: typeof body.parentId === "string" ? body.parentId : body.parentId === null ? null : undefined,
          deleteChildren: body.deleteChildren === true,
          actorUserId: typeof body.actorUserId === "string" ? body.actorUserId : undefined,
        });
        if (action === "move_category" && "updatedDocs" in result) {
          for (const doc of result.updatedDocs) {
            void p2pMiniApp.sync.pushDocUpdate(doc).catch(() => {});
          }
          return sendJson(res, 200, {
            ok: true,
            updatedIds: result.updatedIds,
            categories: "categories" in result ? result.categories : [],
          });
        }
        if (action === "move_folder" && "updatedDocs" in result) {
          for (const doc of result.updatedDocs) {
            void p2pMiniApp.sync.pushDocUpdate(doc).catch(() => {});
          }
          return sendJson(res, 200, {
            ok: true,
            updatedIds: result.updatedIds,
          });
        }
        if (action === "delete" && "deletedDocs" in result) {
          const deletedAt = Date.now();
          for (const doc of result.deletedDocs) {
            p2pMiniApp.sync.recordDocTombstone(doc.id, deletedAt);
            void p2pMiniApp.sync.pushDocDelete(doc.id, doc.projectId ?? null, deletedAt, doc).catch(() => {});
          }
          if ("reparentedDocs" in result && Array.isArray(result.reparentedDocs)) {
            for (const doc of result.reparentedDocs) {
              void p2pMiniApp.sync.pushDocUpdate(doc).catch(() => {});
            }
          }
          return sendJson(res, 200, {
            ok: true,
            deletedIds: result.deletedIds,
          });
        }
        return sendJson(res, 200, result);
      }
      if (method === "POST" && pathname === "/api/docs/import-xlsx") {
        const base64 = typeof body.base64 === "string" ? body.base64 : "";
        if (!base64.trim()) {
          return sendJson(res, 400, { ok: false, error: "base64 payload is required" });
        }
        try {
          const filename = typeof body.filename === "string" ? body.filename.trim() : undefined;
          const parsed = parseXlsxOrCsvPayload({ base64, filename });
          const sheetTab = buildSheetTabFromParsed(parsed.sheetName, parsed.columns, parsed.rows);
          const inferredTitle =
            (typeof body.title === "string" && body.title.trim()) ||
            (filename ? filename.replace(/\.(xlsx|csv)$/i, "").trim() : "") ||
            parsed.sheetName ||
            "导入表格";
          const created = crud.createDoc({
            title: inferredTitle,
            kind: "sheet",
            projectId: typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null,
            groupId: typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null,
            visibility: "private",
            sheets: [sheetTab],
          });
          return sendJson(res, 200, {
            ok: true,
            doc: created.doc,
            format: parsed.format,
            sheetName: parsed.sheetName,
            columnCount: parsed.columns.length,
            rowCount: parsed.rows.length,
          });
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-pdf"))) {
        const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
        if (!doc) {
          return sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` });
        }
        const exported = await exportDocToPdf(store.dataDir, doc, {
          html: typeof body.html === "string" ? body.html : undefined,
          landscape: typeof body.landscape === "boolean" ? body.landscape : undefined,
          filename: typeof body.filename === "string" ? body.filename : undefined,
        });
        if (url.searchParams.get("download") === "1") {
          const asciiFallback = exported.filename.replace(/[^\x20-\x7e]/g, "_") || "export.pdf";
          if (exported.pdfBuffer) {
            res.writeHead(200, {
              "Content-Type": "application/pdf",
              "Content-Length": String(exported.pdfBuffer.length),
              "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
            });
            res.end(exported.pdfBuffer);
          } else {
            const htmlBuf = Buffer.from(exported.html, "utf8");
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Length": String(htmlBuf.length),
            });
            res.end(htmlBuf);
          }
          return;
        }
        return sendJson(res, 200, {
          ok: true,
          filename: exported.filename,
          url: exported.url,
          ...(exported.htmlFallback ? { htmlFallback: exported.htmlFallback } : {}),
          engine: exported.engine,
        });
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-xlsx"))) {
        const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
        if (!doc) {
          return sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` });
        }
        const sheetIdx =
          typeof body.sheetIndex === "number" && Number.isFinite(body.sheetIndex) ? Math.floor(body.sheetIndex) : 0;
        const extracted = extractSheetDataFromDoc(doc, sheetIdx);
        const xlsxBuffer = encodeXlsx(extracted.sheetName, extracted.columns, extracted.rows);

        const rawName =
          typeof body.filename === "string" && body.filename.trim()
            ? body.filename.trim()
            : `${doc.title || doc.id}-${crypto.randomBytes(3).toString("hex")}`;
        const cleanedStem =
          path
            .basename(rawName.replace(/\.xlsx$/i, ""))
            .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
            .replace(/^_+|_+$/g, "")
            .slice(0, 72) || "sheet";
        const filename = `${cleanedStem}.xlsx`;

        const attDir = path.join(store.dataDir, "attachments");
        fs.mkdirSync(attDir, { recursive: true });
        fs.writeFileSync(path.join(attDir, filename), xlsxBuffer);

        if (url.searchParams.get("download") === "1") {
          const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_") || "sheet.xlsx";
          res.writeHead(200, {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Length": String(xlsxBuffer.length),
            "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
          });
          res.end(xlsxBuffer);
          return;
        }
        return sendJson(res, 200, {
          ok: true,
          filename,
          url: `/api/attachments/${encodeURIComponent(filename)}`,
        });
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/transfer-owner"))) {
        const transferred = crud.transferDocOwner(params.docId!, {
          newOwnerFriendId: typeof body.newOwnerFriendId === "string" ? body.newOwnerFriendId : undefined,
        });
        if (transferred.ok && transferred.doc) {
          void p2pMiniApp.sync.pushDocUpdate(transferred.doc).catch(() => {});
        }
        return sendJson(res, 200, transferred);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/share"))) {
        const preSnap = store.getSnapshot();
        const prevDoc = preSnap.docs.find((d) => d.id === params!.docId);
        const prevAuthorizedFriendIds = prevDoc ? resolveAuthorizedDocFriendIds(preSnap, prevDoc) : [];
        const shared = crud.shareDoc(params.docId!, body);
        if (shared.ok && shared.doc) {
          const postSnap = store.getSnapshot();
          const nextAuthorizedSet = new Set(resolveAuthorizedDocFriendIds(postSnap, shared.doc));
          const revokedFriendIds = prevAuthorizedFriendIds.filter((fid) => !nextAuthorizedSet.has(fid));
          void p2pMiniApp.sync.pushDocUpdate(shared.doc).catch(() => {});
          if (revokedFriendIds.length > 0) {
            void p2pMiniApp.sync
              .pushDocRevoke(shared.doc.id, revokedFriendIds, shared.doc.projectId ?? null)
              .catch(() => {});
          }
        }
        return sendJson(res, 200, shared);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/append"))) {
        const appended = crud.appendDocSection(params.docId!, {
          heading: String(body.heading ?? ""),
          content: String(body.content ?? ""),
          dedupeKey: typeof body.dedupeKey === "string" ? body.dedupeKey : undefined,
        });
        if (appended.ok && appended.doc && appended.appended) {
          void p2pMiniApp.sync.pushDocUpdate(appended.doc).catch(() => {});
        }
        return sendJson(res, 200, appended);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/docs/:docId"))) {
        const patched = crud.patchDoc(params.docId!, body);
        if (patched.ok && "doc" in patched && patched.doc) {
          void p2pMiniApp.sync.pushDocUpdate(patched.doc).catch(() => {});
        }
        return sendJson(res, 200, patched);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/docs/:docId"))) {
        const docId = params.docId!;
        const deleteChildren =
          body.deleteChildren === true ||
          url.searchParams.get("deleteChildren") === "true" ||
          url.searchParams.get("deleteChildren") === "1";
        const deleted = crud.deleteDoc(docId, { deleteChildren });
        if (deleted.ok) {
          const deletedAt = Date.now();
          for (const d of deleted.deletedDocs ?? (deleted.deletedDoc ? [deleted.deletedDoc] : [])) {
            p2pMiniApp.sync.recordDocTombstone(d.id, deletedAt);
            void p2pMiniApp.sync.pushDocDelete(d.id, d.projectId ?? null, deletedAt, d).catch(() => {});
          }
          for (const d of deleted.reparentedDocs ?? []) {
            void p2pMiniApp.sync.pushDocUpdate(d).catch(() => {});
          }
        }
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/fs/open-path") {
        const rawPath = typeof body.path === "string" ? body.path.trim() : "";
        if (!rawPath) {
          return sendJson(res, 400, { ok: false, error: "path is required" });
        }
        const expanded = rawPath.replace(/^~(?=\/|$)/, os.homedir());
        const resolved = path.resolve(expanded);
        assertNotProtectedAppBundle(resolved);
        if (!fs.existsSync(resolved)) {
          return sendJson(res, 404, { ok: false, error: `Path not found: ${resolved}` });
        }
        const openCmd =
          process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
        await new Promise<void>((resolve, reject) => {
          execFile(openCmd, [resolved], { timeout: 10_000 }, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        return sendJson(res, 200, { ok: true, path: resolved });
      }
      if (method === "POST" && pathname === "/api/folders") {
        const rootPath = typeof body.rootPath === "string" ? body.rootPath : "";
        if (rootPath && isLegacyWorkbenchPath(rootPath)) return sendJson(res, 422, legacyBlockedPayload(rootPath));
        return sendJson(res, 200, crud.createFolder(body));
      }
      if (method === "PUT" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = String(body.path ?? url.searchParams.get("path") ?? "");
        assertNotProtectedAppBundle(reqPath);
        const resolved = resolveSafeMountedFile(folder, reqPath, { write: true });
        assertNotProtectedAppBundle(resolved.absolutePath);
        fs.mkdirSync(fs.existsSync(resolved.absolutePath) ? fs.realpathSync(pathDirname(resolved.absolutePath)) : pathDirname(resolved.absolutePath), { recursive: true });
        fs.writeFileSync(resolved.absolutePath, String(body.content ?? ""), "utf8");
        store.mutate("folder_file_written", () => null);
        sendJson(res, 200, { ok: true, ...resolved });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/folders/:folderId/rename"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const rawFrom = String(body.fromPath ?? body.oldPath ?? body.path ?? "").trim();
        assertNotProtectedAppBundle(rawFrom);
        const fromResolved = resolveSafeMountedFile(folder, rawFrom, { write: true });
        if (!fs.existsSync(fromResolved.absolutePath)) {
          return sendJson(res, 404, { ok: false, error: "Source file not found" });
        }
        const rawTo = String(body.toPath ?? body.newPath ?? "").trim();
        let targetRel = rawTo;
        if (!targetRel && typeof body.newName === "string" && body.newName.trim()) {
          const newName = body.newName.trim();
          if (newName === "." || newName === ".." || newName.includes("/") || newName.includes("\\") || newName.includes("\0")) {
            return sendJson(res, 400, { ok: false, error: "Invalid file name" });
          }
          const parentRel = path.posix.dirname(fromResolved.relativePath);
          targetRel = parentRel === "." ? newName : `${parentRel}/${newName}`;
        }
        assertNotProtectedAppBundle(targetRel);
        const toResolved = resolveSafeMountedFile(folder, targetRel, { write: true });
        if (toResolved.absolutePath !== fromResolved.absolutePath && fs.existsSync(toResolved.absolutePath)) {
          return sendJson(res, 409, { ok: false, error: "Target path already exists" });
        }
        fs.mkdirSync(path.dirname(toResolved.absolutePath), { recursive: true });
        if (toResolved.absolutePath !== fromResolved.absolutePath) {
          fs.renameSync(fromResolved.absolutePath, toResolved.absolutePath);
        }
        store.mutate("folder_file_renamed", () => null);
        sendJson(res, 200, {
          ok: true,
          from: fromResolved.relativePath,
          to: toResolved.relativePath,
          ...toResolved,
        });
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = String(body.path ?? url.searchParams.get("path") ?? "");
        assertNotProtectedAppBundle(reqPath);
        const resolved = resolveSafeMountedFile(folder, reqPath, { write: true });
        assertNotProtectedAppBundle(resolved.absolutePath);
        if (!fs.existsSync(resolved.absolutePath)) {
          return sendJson(res, 404, { ok: false, error: "File not found" });
        }
        const stat = fs.statSync(resolved.absolutePath);
        if (stat.isDirectory()) {
          fs.rmSync(resolved.absolutePath, { recursive: true, force: true });
        } else {
          fs.unlinkSync(resolved.absolutePath);
        }
        store.mutate("folder_file_deleted", () => null);
        sendJson(res, 200, { ok: true, deletedPath: resolved.relativePath, ...resolved });
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/folders/:folderId"))) {
        return sendJson(res, 200, crud.deleteFolder(params.folderId!));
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

      if (method === "POST" && pathname === "/api/store/install") {
        const rawSlug = typeof body.slug === "string" ? body.slug : "";
        const slug = sanitizeMiniAppSlug(rawSlug);
        if (!slug) {
          sendJson(res, 400, { ok: false, error: "Invalid or missing store app slug" });
          return;
        }
        const appsDir = resolveBuiltinMiniAppsDir();
        const manifestPath = path.join(appsDir, slug, "manifest.json");
        if (!fs.existsSync(manifestPath)) {
          sendJson(res, 404, { ok: false, error: `Store app not found: ${slug}` });
          return;
        }
        let manifest: Record<string, unknown> = {};
        try {
          manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
        } catch {
          sendJson(res, 500, { ok: false, error: `Invalid manifest.json for store app: ${slug}` });
          return;
        }
        const now = Date.now();
        const appUrl = `/api/store/apps/${slug}/index.html`;
        const installResult = store.mutate("store_app_installed", (snap) => {
          const existing = (snap.miniApps ?? []).find(
            (a) => a.storeSlug === slug || a.url === appUrl || a.url === `/api/store/apps/${slug}`,
          );
          if (existing) {
            if (body.pinToNav !== undefined) {
              existing.pinnedToNav = Boolean(body.pinToNav);
              existing.updatedAt = now;
            }
            if (!existing.storeSlug) existing.storeSlug = slug;
            return { ok: true, miniApp: existing, alreadyInstalled: true };
          }
          const created: MiniAppItem = {
            id: makeId("app"),
            name: typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : slug,
            description: typeof manifest.description === "string" ? manifest.description : "",
            kind: "url",
            url: appUrl,
            storeSlug: slug,
            pinnedToNav: Boolean(body.pinToNav),
            navIcon:
              typeof manifest.navIcon === "string"
                ? manifest.navIcon
                : typeof manifest.icon === "string"
                  ? manifest.icon
                  : null,
            readDefaultAllow: true,
            writeRequiresConfirmCard: false,
            sessionSignedIn: true,
            updatedAt: now,
          };
          (snap.miniApps ??= []).push(created);
          return { ok: true, miniApp: created, alreadyInstalled: false };
        });
        sendJson(res, 200, installResult);
        return;
      }

      if (method === "POST" && pathname === "/api/miniapp-sdk/ai-run") {
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (!prompt) {
          sendJson(res, 400, { ok: false, error: "prompt is required" });
          return;
        }
        const snap = store.getSnapshot();
        const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
        const localBots = (snap.bots ?? []).filter((b) => b.isRemoteFriendBot !== true);
        const baseBot = requestedBotId
          ? localBots.find(
              (b) =>
                b.id === requestedBotId ||
                b.name.trim().toLowerCase() === requestedBotId.toLowerCase(),
            )
          : localBots.find((b) => b.id === snap.me.assistantBotId) ?? localBots[0];
        if (!baseBot) {
          sendJson(res, 404, { ok: false, error: "No local bot available for ai-run" });
          return;
        }
        const overrideModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : baseBot.model;
        const effectiveBot = overrideModel !== baseBot.model ? { ...baseBot, model: overrideModel } : baseBot;
        const sysParts: string[] = [];
        if (typeof body.system === "string" && body.system.trim()) {
          sysParts.push(body.system.trim());
        }
        if (body.useMemory === true) {
          if (effectiveBot.systemPrompt?.trim()) sysParts.push(`[Persona]\n${effectiveBot.systemPrompt.trim()}`);
          if (effectiveBot.memoryGeneral?.trim()) sysParts.push(`[Memory]\n${effectiveBot.memoryGeneral.trim()}`);
          if (effectiveBot.memoryOwnerPrivate?.trim()) {
            sysParts.push(`[Owner Memory]\n${effectiveBot.memoryOwnerPrivate.trim()}`);
          }
        }
        try {
          const text = await runSinglePrompt(store, {
            bot: effectiveBot,
            systemContext: sysParts.join("\n\n"),
            userPrompt: prompt,
            disableCollabMcp: true,
            readOnly: true,
          });
          sendJson(res, 200, { ok: true, text, model: effectiveBot.model, botId: effectiveBot.id });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/miniapp-sdk/bots/ask") {
        const botId = typeof body.botId === "string" ? body.botId.trim() : "";
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (!botId || !prompt) {
          sendJson(res, 400, { ok: false, error: "botId and prompt are required" });
          return;
        }
        const snap = store.getSnapshot();
        const bot = (snap.bots ?? []).find(
          (b) =>
            b.isRemoteFriendBot !== true &&
            (b.id === botId || b.name.trim().toLowerCase() === botId.toLowerCase()),
        );
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Local bot not found: ${botId}` });
          return;
        }
        const sysParts: string[] = [
          `You are ${bot.name}${bot.title ? ` (${bot.title})` : ""}. Answer concisely and directly.`,
        ];
        if (bot.systemPrompt?.trim()) sysParts.push(`[Persona]\n${bot.systemPrompt.trim()}`);
        if (bot.memoryGeneral?.trim()) sysParts.push(`[Memory]\n${bot.memoryGeneral.trim()}`);
        if (bot.memoryOwnerPrivate?.trim()) sysParts.push(`[Owner Memory]\n${bot.memoryOwnerPrivate.trim()}`);
        try {
          const text = await runSinglePrompt(store, {
            bot,
            systemContext: sysParts.join("\n\n"),
            userPrompt: prompt,
            disableCollabMcp: true,
            readOnly: true,
          });
          sendJson(res, 200, { ok: true, text, botId: bot.id, botName: bot.name, model: bot.model });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/miniapp-sdk/storage/:slug"))) {
        const safeSlug = sanitizeMiniAppSlug(params.slug!);
        if (!safeSlug) {
          sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
          return;
        }
        const existing = readMiniAppStorageFile(store.dataDir, safeSlug);
        const patchSource =
          body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)
            ? (body.patch as Record<string, unknown>)
            : body.data && typeof body.data === "object" && !Array.isArray(body.data)
              ? (body.data as Record<string, unknown>)
              : typeof body.key === "string"
                ? { [body.key]: body.value }
                : body;
        const merged: Record<string, unknown> = { ...existing };
        for (const [k, v] of Object.entries(patchSource)) {
          if (v === undefined) {
            delete merged[k];
          } else {
            merged[k] = v;
          }
        }
        writeMiniAppStorageFile(store.dataDir, safeSlug, merged);
        sendJson(res, 200, { ok: true, slug: safeSlug, data: merged });
        return;
      }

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
          if (snap.inbox.length > 200) {
            snap.inbox.length = 200;
          }
          return structuredClone(nextItem);
        });
        sendJson(res, 200, { ok: true, item });
        return;
      }

      if (method === "POST" && pathname === "/api/docs/upload-local") {
        const rawFilePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
        if (!rawFilePath) {
          sendJson(res, 400, { ok: false, error: "filePath is required" });
          return;
        }
        const expandedPath = rawFilePath.startsWith("~/")
          ? path.join(os.homedir(), rawFilePath.slice(2))
          : rawFilePath;
        const resolvedPath = path.resolve(expandedPath);
        if (isLegacyWorkbenchPath(resolvedPath)) {
          sendJson(res, 422, legacyBlockedPayload(resolvedPath));
          return;
        }
        if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
          sendJson(res, 404, { ok: false, error: `Local file not found: ${resolvedPath}` });
          return;
        }
        const baseName = path.basename(resolvedPath);
        const ext = path.extname(baseName).toLowerCase();
        const uploaded = saveUploadedAttachment(store, {
          name: baseName,
          sourcePath: resolvedPath,
        });
        const att = uploaded.attachment;
        const customTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : baseName;
        const category = typeof body.category === "string" && body.category.trim() ? body.category.trim() : undefined;
        const parentId = typeof body.parentId === "string" && body.parentId.trim() ? body.parentId.trim() : null;
        const isPdf = ext === ".pdf" || att.mimeType === "application/pdf";
        const now = Date.now();
        const doc = store.mutate("doc_uploaded_local", (snap) => {
          const nextDoc: DocItem = {
            id: makeId("doc"),
            title: customTitle,
            kind: isPdf ? "pdf" : "file",
            ownerId: snap.me.id,
            ownerName: snap.me.name,
            ownerNodeId: snap.me.irohNodeId || null,
            projectId: null,
            groupId: null,
            ...(category ? { category } : {}),
            parentId,
            visibility: "private",
            grants: [],
            content: att.textPreview ?? "",
            ...(isPdf
              ? {
                  pdfUrl: att.url,
                  pdfAttachmentId: att.id,
                  pdfFileName: att.name,
                  pdfSizeBytes: att.sizeBytes,
                }
              : {
                  fileUrl: att.url,
                  fileAttachmentId: att.id,
                  fileName: att.name,
                  fileSizeBytes: att.sizeBytes,
                  fileMime: att.mimeType,
                }),
            createdBy: "bot",
            createdAt: now,
            updatedAt: now,
          };
          snap.docs.unshift(nextDoc);
          return structuredClone(nextDoc);
        });
        sendJson(res, 200, { ok: true, doc, attachment: att });
        return;
      }

      if (method === "POST" && pathname === "/api/routines") return sendJson(res, 200, crud.createRoutine(body));
      if (method === "POST" && (params = matchPath(pathname, "/api/routines/:routineId/run"))) return sendJson(res, 200, await executeRoutineNow(store, params.routineId!));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/routines/:routineId"))) return sendJson(res, 200, crud.patchRoutine(params.routineId!, body));
      if (method === "POST" && pathname === "/api/mcp-servers") return sendJson(res, 200, crud.createMcpServer(body));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/mcp-servers/:serverId"))) return sendJson(res, 200, crud.patchMcpServer(params.serverId!, body));
      if (method === "DELETE" && (params = matchPath(pathname, "/api/mcp-servers/:serverId"))) return sendJson(res, 200, crud.deleteMcpServer(params.serverId!));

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
        const callerRes = resolveToolInvokeCaller(req.headers, (body ?? {}) as unknown as ToolInvokeInput);
        if (!callerRes.ok) {
          sendJson(res, callerRes.status, { ok: false, code: callerRes.code, error: callerRes.error });
          return;
        }
        const toolInput = callerRes.input;
        if (typeof toolInput?.tool === "string" && toolInput.tool.startsWith("browser_")) {
          const out = await invokeBrowserToolAsync(store, toolInput);
          sendJson(res, 200, out);
          return;
        }
        if (toolInput?.tool === "render_pdf_template") {
          const out = await invokeRenderPdfTemplateAsync(store, toolInput);
          sendJson(res, 200, out);
          return;
        }
        if (toolInput?.tool === "import_local_files_to_docs") {
          const out = invokeRegisteredTool(store, toolInput);
          if (out.ok && out.data && Array.isArray((out.data as { docs?: unknown }).docs)) {
            const importedDocs = (out.data as { docs: Array<{ id: string }> }).docs;
            const snap = store.getSnapshotReadOnly();
            for (const item of importedDocs) {
              const fullDoc = snap.docs.find((d) => d.id === item.id);
              if (fullDoc) {
                void p2pMiniApp.sync.pushDocUpdate(fullDoc).catch(() => {});
              }
            }
          }
          sendJson(res, 200, { ...out, ...(out.data ?? {}) });
          return;
        }
        if (
          toolInput?.tool === "list_docs" ||
          toolInput?.tool === "read_doc" ||
          toolInput?.tool === "create_doc" ||
          toolInput?.tool === "update_doc"
        ) {
          const out = invokeRegisteredTool(store, toolInput);
          if (
            out.ok &&
            (toolInput.tool === "create_doc" || toolInput.tool === "update_doc") &&
            out.data &&
            typeof (out.data as { doc?: { id?: unknown } }).doc?.id === "string"
          ) {
            const targetId = (out.data as { doc: { id: string } }).doc.id;
            const fullDoc = store.getSnapshotReadOnly().docs.find((d) => d.id === targetId);
            if (fullDoc) {
              void p2pMiniApp.sync.pushDocUpdate(fullDoc).catch(() => {});
            }
          }
          sendJson(res, 200, { ...out, ...(out.data ?? {}) });
          return;
        }
        sendJson(res, 200, invokeRegisteredTool(store, toolInput));
        return;
      }

      if (method === "POST" && pathname === "/api/export") {
        sendJson(res, 200, buildSelectiveRedactedExport(store.getSnapshot(), body as ExportSelectionOptions));
        return;
      }

      sendJson(res, 404, { ok: false, error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const explicitStatus =
        typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : null;
      const status = explicitStatus ?? (message.includes("not found") ? 404 : 400);
      sendJson(res, status, { ok: false, error: message });
    }
  };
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
  return {
    ...(body as unknown as Parameters<typeof postThreadMessage>[2]),
    replyToId,
    clientMsgId,
    permissionMode,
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

const FILE_MIME_BY_EXT: Record<string, string> = {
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

function inferContentTypeFromName(filename: string, fallbackMime?: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext && FILE_MIME_BY_EXT[ext]) return FILE_MIME_BY_EXT[ext]!;
  if (fallbackMime && fallbackMime.trim() && fallbackMime !== "application/octet-stream") {
    return fallbackMime.trim();
  }
  return "application/octet-stream";
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function getUserCommonFileRoots(): string[] {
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

function getAllowedFileRoots(store: ThreePaceStore, options?: { includeUserCommonDirs?: boolean }): string[] {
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

function findMatchingRoot(targetPath: string, allowedRoots: string[]): string | null {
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

function isPathInsideAnyRoot(targetPath: string, allowedRoots: string[]): boolean {
  return findMatchingRoot(targetPath, allowedRoots) !== null;
}

function isBlockedSensitiveFilePath(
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

function lookupAttachmentInStore(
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

type SafeFileResolution =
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

function resolveSafeFileTarget(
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
    if (!found) {
      return { ok: false, status: 404, error: "Attachment not found" };
    }
    candidatePath = found.localPath;
    displayName = found.name;
    mimeHint = found.mimeType;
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

async function handleGetPreviewHtml(
  store: ThreePaceStore,
  url: URL,
  res: ServerResponse,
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

async function handleGetRawFile(
  store: ThreePaceStore,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
  p2pSync?: P2pSyncCoordinator,
): Promise<void> {
  const reqPath = url.searchParams.get("path") ?? undefined;
  const attachmentId = url.searchParams.get("attachmentId") ?? undefined;
  const peerNodeId = url.searchParams.get("peerNodeId")?.trim() || undefined;
  const messageId = url.searchParams.get("messageId")?.trim() || undefined;
  const download = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";

  // Cross-peer P2P file proxy (with local peer-cache support for offline viewing)
  if (peerNodeId && reqPath && messageId && p2pSync) {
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
      "Content-Disposition": contentDisposition,
      "Content-Length": String(fetched.buffer.byteLength),
      "Cache-Control": "private, max-age=300",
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

  const { realPath, displayName, mimeHint } = resolved;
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
        "Content-Disposition": contentDisposition,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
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
    "Content-Disposition": contentDisposition,
    "Content-Length": String(stat.size),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  });
  if ((req.method || "GET").toUpperCase() === "HEAD") {
    res.end();
  } else {
    fs.createReadStream(realPath).pipe(res);
  }
}

function handleRenameFile(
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

function docToCsvForExport(doc: DocItem, sheetIdx = 0): string {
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

function docToMarkdownForExport(doc: DocItem): string {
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
