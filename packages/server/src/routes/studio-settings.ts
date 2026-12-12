import { execFile } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Bot, MiniAppItem, ThreadSummary } from "@3pace/shared";
import { authorizeSheetReviewDecision, resolveRequestActor } from "../vault/doc-access.ts";
import { decideBoardReviewChecked, isBoardReview, parseGenericBoardDecision } from "../vault/board-decision.ts";
import { ensureOpenCodeHarnessOnDemand } from "../ai/engines.ts";
import { getLocalBotRuntimeDebug, listActiveLocalBotProcesses, resolveThreadExecutionWorkspace, runSinglePrompt } from "../ai/runner.ts";
import { resolveActivePermissionProfile } from "../chat/turn-policy.ts";
import { LocalReviewConflictError, ReviewDecisionError, resolveLocalCodeReview, resolveReviewDiff } from "../chat-engine.ts";
import { handleEntityMutations } from "../crud-handlers.ts";
import { makeId } from "../permissions.ts";
import { type ThreePaceStore } from "../db.ts";
import { isLegacyWorkbenchPath, legacyBlockedPayload } from "../legacy-paths.ts";
import { requireTrustedReader, type GuardContext } from "../file-center-guards.ts";
import { assertNotProtectedAppBundle, resolveSafeMountedFile } from "../fs-ops.ts";
import { type IrohP2pEngine, normalizeFriendInput } from "../p2p/iroh.ts";
import { handleComposioGetRoute, handleComposioMutationRoute } from "../routes-composio.ts";
import { handleExtendedGetRoute, handleExtendedMutationRoute } from "../routes-ext.ts";
import { pickCompletionBot, runInlineCompletion } from "../runtime/inline-complete.ts";
import { buildMiniAppSdkJs, registerP2pAndMiniAppRoutes, renderMiniAppHtml } from "../routes-p2p-miniapp.ts";
import { handlePluginsI18nGetRoute, handlePluginsI18nMutationRoute } from "../routes-plugins-i18n.ts";
import { handleSettingsGetRoute, handleSettingsMutationRoute } from "../routes-settings.ts";
import { handleVoiceAndUpdaterGetRoute, handleVoiceAndUpdaterMutationRoute } from "../routes-voice-updater.ts";
import { handleVoiceStreamRoute } from "./voice.ts";
import { handleCliUpdateRoute } from "./cli-update.ts";
import { inferMimeTypeFromPath } from "../runtime/archive-viewer.ts";
import { controlRealProcess, execRealProcessCommand } from "../runtime/process-runner.ts";
import { notifyPairedMobiles, recordDesktopActivity, redactPushToken, registerMobilePushDevice, removeMobilePushDevice, unregisterMobilePushDevice } from "../runtime/push-notify.ts";
import { RemoteAccessManager, isValidRemoteToken, type RemoteAccessConfig } from "../runtime/remote-access.ts";
import { RemoteControlManager } from "../runtime/remote-control.ts";
import { matchPath, sendJson } from "./http.ts";
import { pathDirname } from "./files.ts";
import { cachedSystemFontFamilies, decidePendingDesignRoute, decidePendingSlideRoute, designReviewGate } from "./assets-gates.ts";

export interface StudioSettingsRouteCtx {
  store: ThreePaceStore;
  crud: ReturnType<typeof handleEntityMutations>;
  p2pMiniApp: ReturnType<typeof registerP2pAndMiniAppRoutes>;
  remoteAccessCfg: RemoteAccessConfig;
  remoteAccessMgr: RemoteAccessManager;
  remoteControlMgr: RemoteControlManager;
  fcGuard: GuardContext;
  getPort: () => number;
  p2pEngine?: IrohP2pEngine;
}

const ROUTES_DIRNAME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

export async function handleStoreRemoteDebugRoutes(
  ctx: StudioSettingsRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  const { store, p2pMiniApp, remoteAccessCfg, remoteAccessMgr, fcGuard, getPort, p2pEngine } = ctx;
  let params: Record<string, string> | null = null;

  if (method === "GET") {
    if (pathname === "/api/mini-apps/sdk.js") {
      const js = buildMiniAppSdkJs();
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(js);
      return true;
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
      return true;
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
      return true;
    }
    if (pathname.startsWith("/api/store/apps/")) {
      const rest = pathname.slice("/api/store/apps/".length);
      const slashIdx = rest.indexOf("/");
      const rawSlug = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
      const rawSubpath = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);
      const slug = sanitizeMiniAppSlug(decodeURIComponent(rawSlug));
      if (!slug) {
        sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
        return true;
      }
      const appsDir = resolveBuiltinMiniAppsDir();
      const appRoot = path.resolve(appsDir, slug);
      const relFile = rawSubpath ? decodeURIComponent(rawSubpath) : "index.html";
      const safeRel = relFile.replace(/^\/+/, "") || "index.html";
      const targetPath = path.resolve(appRoot, safeRel);
      if (targetPath !== appRoot && !targetPath.startsWith(appRoot + path.sep)) {
        sendJson(res, 403, { ok: false, error: "Forbidden path" });
        return true;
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
        return true;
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
        return true;
      }
      const mime = inferMimeTypeFromPath(finalPath);
      const buf = fs.readFileSync(finalPath);
      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": String(buf.byteLength),
        "Cache-Control": "no-store",
      });
      res.end(buf);
      return true;
    }
    const storageGetParams = matchPath(pathname, "/api/miniapp-sdk/storage/:slug");
    if (storageGetParams?.slug) {
      const safeSlug = sanitizeMiniAppSlug(storageGetParams.slug);
      if (!safeSlug) {
        sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
        return true;
      }
      const data = readMiniAppStorageFile(store.dataDir, safeSlug);
      sendJson(res, 200, { ok: true, slug: safeSlug, data });
      return true;
    }
    const extGet = await handleExtendedGetRoute(store, p2pEngine, pathname, url.searchParams);
    if (extGet.handled) { sendJson(res, extGet.status ?? 200, extGet.payload); return true; }
    const voiceUpdGet = await handleVoiceAndUpdaterGetRoute(pathname, {
      store,
      updaterBaseDir: store.dataDir,
      searchParams: url.searchParams,
    });
    if (voiceUpdGet.handled) { sendJson(res, voiceUpdGet.status ?? 200, voiceUpdGet.payload); return true; }
    const voiceStreamGet = await handleVoiceStreamRoute(method, pathname, null, {
      store,
      searchParams: url.searchParams,
      req,
    });
    if (voiceStreamGet?.handled) { sendJson(res, voiceStreamGet.status ?? 200, voiceStreamGet.payload); return true; }
    const cliUpdGet = await handleCliUpdateRoute(method, pathname, null, {
      store,
      searchParams: url.searchParams,
      req,
    });
    if (cliUpdGet?.handled) { sendJson(res, cliUpdGet.status ?? 200, cliUpdGet.payload); return true; }
    const settingsGet = await handleSettingsGetRoute(store, getPort, pathname, {
      pairedDevices: remoteAccessMgr.listPairedDevices(),
    });
    if (settingsGet.handled) { sendJson(res, settingsGet.status ?? 200, settingsGet.payload); return true; }
    const composioGet = await handleComposioGetRoute(store, pathname);
    if (composioGet.handled) { sendJson(res, composioGet.status ?? 200, composioGet.payload); return true; }
    const pluginsI18nGet = await handlePluginsI18nGetRoute(store, pathname, url.searchParams, matchPath);
    if (pluginsI18nGet.handled) { sendJson(res, pluginsI18nGet.status ?? 200, pluginsI18nGet.payload); return true; }
    const p2pGet = await p2pMiniApp.handleGet(pathname, url.searchParams, {
      req,
      url,
      remoteAccessCfg,
    });
    if (p2pGet.handled) {
      if (p2pGet.binaryBuffer) {
        res.statusCode = p2pGet.status ?? 200;
        res.setHeader("Content-Type", p2pGet.contentType ?? "application/octet-stream");
        res.setHeader("Content-Length", String(p2pGet.binaryBuffer.length));
        res.setHeader("Cache-Control", "no-store");
        if (p2pGet.headers) {
          for (const [k, v] of Object.entries(p2pGet.headers)) {
            res.setHeader(k, v);
          }
        }
        res.end(p2pGet.binaryBuffer);
        return true;
      }
      { sendJson(res, p2pGet.status ?? 200, p2pGet.payload); return true; }
    }
  }

  if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-debug"))) {
    const botId = params.botId!;
    const bot = store.getSnapshot().bots.find((b) => b.id === botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
      return true;
    }
    if (bot.isRemoteFriendBot) {
      const remoteRes = await p2pMiniApp.sync.fetchRemoteBotRuntime(botId);
      sendJson(res, remoteRes.status, remoteRes);
      return true;
    }
    const runtime = getLocalBotRuntimeDebug(store, botId);
    if (!runtime) {
      sendJson(res, 404, { ok: false, error: `Bot runtime unavailable: ${botId}` });
      return true;
    }
    sendJson(res, 200, { ok: true, runtime });
    return true;
  }

  if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-processes"))) {
    const botId = params.botId!;
    const bot = store.getSnapshot().bots.find((b) => b.id === botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
      return true;
    }
    if (bot.isRemoteFriendBot) {
      const remoteRes = await p2pMiniApp.sync.fetchRemoteBotProcesses(botId);
      sendJson(res, remoteRes.status, remoteRes);
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      processes: listActiveLocalBotProcesses(store),
      serverPid: process.pid,
      uptimeSec: Math.round(process.uptime()),
    });
    return true;
  }

  if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-logs"))) {
    const botId = params.botId!;
    const bot = store.getSnapshot().bots.find((b) => b.id === botId);
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
      return true;
    }
    if (bot.isRemoteFriendBot) {
      const remoteRes = await p2pMiniApp.sync.fetchRemoteServerLogs(botId);
      sendJson(res, remoteRes.status, remoteRes);
      return true;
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
    return true;
  }

  if (method === "GET" && pathname === "/api/system/fonts") {
    // Track 5: macOS font families for the design editor — trusted readers only (a bot without read permission
    // gets an approval card); fixed roots, no symlinks, bounded scan, names only (never a path)
    const gate = requireTrustedReader(fcGuard, "系统字体列表");
    if (!gate.ok) { sendJson(res, gate.status, gate.payload); return true; }
    const fonts = await cachedSystemFontFamilies();
    { sendJson(res, 200, { ok: true, families: fonts.families, truncated: fonts.truncated, cachedAt: fonts.at }); return true; }
  }

  return false;
}

export async function handleEnginesConnectRoutes(
  ctx: StudioSettingsRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, p2pMiniApp, remoteAccessMgr, remoteControlMgr, getPort, p2pEngine } = ctx;
  let params: Record<string, string> | null = null;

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
    { sendJson(res, extMut.status ?? 200, extMut.payload); return true; }
  }
  const voiceUpdMut = await handleVoiceAndUpdaterMutationRoute(method, pathname, body, { store, updaterBaseDir: store.dataDir });
  if (voiceUpdMut.handled) { sendJson(res, voiceUpdMut.status ?? 200, voiceUpdMut.payload); return true; }
  const voiceStreamMut = await handleVoiceStreamRoute(method, pathname, body, {
    store,
    searchParams: url.searchParams,
    req,
  });
  if (voiceStreamMut?.handled) { sendJson(res, voiceStreamMut.status ?? 200, voiceStreamMut.payload); return true; }
  const cliUpdMut = await handleCliUpdateRoute(method, pathname, body, {
    store,
    searchParams: url.searchParams,
    req,
  });
  if (cliUpdMut?.handled) { sendJson(res, cliUpdMut.status ?? 200, cliUpdMut.payload); return true; }
  const settingsMut = await handleSettingsMutationRoute(store, method, pathname, body, matchPath);
  if (settingsMut.handled) { sendJson(res, settingsMut.status ?? 200, settingsMut.payload); return true; }
  const composioMut = await handleComposioMutationRoute(store, method, pathname, body, matchPath);
  if (composioMut.handled) { sendJson(res, composioMut.status ?? 200, composioMut.payload); return true; }
  const pluginsI18nMut = await handlePluginsI18nMutationRoute(store, method, pathname, body, matchPath);
  if (pluginsI18nMut.handled) { sendJson(res, pluginsI18nMut.status ?? 200, pluginsI18nMut.payload); return true; }
  const p2pMut = await p2pMiniApp.handleMutation(method, pathname, body, matchPath);
  if (p2pMut.handled) { sendJson(res, p2pMut.status ?? 200, p2pMut.payload); return true; }

  if (method === "POST" && pathname === "/api/connect/mobile/config") {
    remoteAccessMgr.updateConfig({
      tunnelEnabled: typeof body.tunnelEnabled === "boolean" ? body.tunnelEnabled : undefined,
      customDomain: typeof body.customDomain === "string" ? body.customDomain : undefined,
      rotateToken: body.rotateToken === true,
      revokeDevices: body.revokeDevices === true,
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
    return true;
  }

  if (method === "POST" && pathname === "/api/connect/mobile/pair") {
    const headerDevId = Array.isArray(req.headers["x-threepace-device-id"])
      ? req.headers["x-threepace-device-id"][0]
      : req.headers["x-threepace-device-id"];
    const paired = remoteAccessMgr.pairDevice({
      deviceId:
        typeof body.deviceId === "string" && body.deviceId.trim()
          ? body.deviceId.trim()
          : typeof headerDevId === "string" && headerDevId.trim()
            ? headerDevId.trim()
            : undefined,
      deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
      platform: typeof body.platform === "string" ? body.platform : "ios",
      channel: typeof body.channel === "string" ? body.channel : undefined,
      lastIp: req.socket?.remoteAddress ?? undefined,
    });
    sendJson(res, 200, {
      ok: true,
      deviceId: paired.device.id,
      deviceToken: paired.deviceToken,
      device: paired.device,
      devCockpit: (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev",
    });
    return true;
  }

  if (method === "DELETE" && (params = matchPath(pathname, "/api/connect/mobile/devices/:deviceId"))) {
    const targetDeviceId = decodeURIComponent(params.deviceId ?? "").trim();
    if (!targetDeviceId) {
      sendJson(res, 400, { ok: false, error: "missing_device_id", message: "缺少设备 ID" });
      return true;
    }
    const revoked = remoteAccessMgr.revokeDevice(targetDeviceId);
    removeMobilePushDevice(targetDeviceId, store.dataDir);
    const snap = store.getSnapshot();
    const status = await remoteAccessMgr.getMobileConnectStatus(snap.me.deviceName || os.hostname());
    sendJson(res, 200, {
      ok: true,
      revoked: revoked.revoked,
      remainingCount: revoked.remainingCount,
      status,
    });
    return true;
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
    return true;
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
      return true;
    }
    const out = unregisterMobilePushDevice({ deviceId, pushToken }, store.dataDir);
    sendJson(res, 200, { ok: true, removed: out.removed, removedCount: out.removedCount });
    return true;
  }
  if (method === "POST" && pathname === "/api/mobile/push/test") {
    const pushRes = await notifyPairedMobiles({ kind: "test" }, { baseDir: store.dataDir });
    sendJson(res, 200, pushRes);
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/mobile/push/:deviceId"))) {
    const removed = removeMobilePushDevice(params.deviceId!, store.dataDir);
    sendJson(res, 200, { ok: true, removed });
    return true;
  }
  if (method === "POST" && pathname === "/api/desktop/presence") {
    recordDesktopActivity();
    sendJson(res, 200, { ok: true, at: Date.now() });
    return true;
  }

  if (method === "POST" && pathname === "/api/p2p/profile") {
    sendJson(res, 200, p2pMiniApp.sync.getLocalProfilePayload());
    return true;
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
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/friend-request") {
    const out = p2pMiniApp.sync.handleIncomingFriendRequest(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/friend-accept") {
    const out = p2pMiniApp.sync.handleIncomingFriendAccept(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/friend-remove") {
    const out = p2pMiniApp.sync.handleIncomingFriendRemove(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/group-invite") {
    const out = p2pMiniApp.sync.handleIncomingGroupInvite(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/group-remove") {
    const out = p2pMiniApp.sync.handleIncomingGroupRemove(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/project-invite") {
    const out = p2pMiniApp.sync.handleIncomingProjectInvite(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/project-remove") {
    const out = p2pMiniApp.sync.handleIncomingProjectRemove(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/profile-update") {
    const out = p2pMiniApp.sync.handleIncomingProfileUpdate(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/bot-profile-update") {
    const out = p2pMiniApp.sync.handleIncomingBotProfileUpdate(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/sync/doc") {
    const out = p2pMiniApp.sync.handleIncomingDocSync(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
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
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/sync/read-receipt") {
    const out = p2pMiniApp.sync.handleIncomingReadReceipt(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/sync/typing") {
    const out = p2pMiniApp.sync.handleIncomingTypingSignal(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/sync/wakeup") {
    const out = p2pMiniApp.sync.handleIncomingWakeup(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }
  if (method === "POST" && pathname === "/api/p2p/task-card-action") {
    const out = p2pMiniApp.sync.handleIncomingTaskCardAction(body);
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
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
    return true;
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
    return true;
  }

  return false;
}

const NATIVE_RAW_ENGINES = new Set<"claude" | "codex" | "antigravity-acp">([
  "claude",
  "codex",
  "antigravity-acp",
]);

function parseNativeEngine(raw: unknown): "claude" | "codex" | "antigravity-acp" | null {
  if (typeof raw === "string" && NATIVE_RAW_ENGINES.has(raw as "claude" | "codex" | "antigravity-acp")) {
    return raw as "claude" | "codex" | "antigravity-acp";
  }
  return null;
}

function defaultModelForNativeEngine(engine: "claude" | "codex" | "antigravity-acp"): string {
  if (engine === "codex") return "gpt-5.4";
  if (engine === "antigravity-acp") return "gemini-3.1-pro-high";
  return "claude-sonnet-4-6";
}

function labelForNativeEngine(engine: "claude" | "codex" | "antigravity-acp"): string {
  if (engine === "codex") return "Codex";
  if (engine === "antigravity-acp") return "Antigravity";
  return "Claude";
}

export async function handleFsMiniAppSdkRoutes(
  ctx: StudioSettingsRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, crud, p2pMiniApp, remoteAccessCfg, fcGuard } = ctx;
  let params: Record<string, string> | null = null;

  if (method === "POST" && pathname === "/api/fs/open-path") {
    const rawPath = typeof body.path === "string" ? body.path.trim() : "";
    if (!rawPath) {
      { sendJson(res, 400, { ok: false, error: "path is required" }); return true; }
    }
    const expanded = rawPath.replace(/^~(?=\/|$)/, os.homedir());
    const resolved = path.resolve(expanded);
    assertNotProtectedAppBundle(resolved);
    if (!fs.existsSync(resolved)) {
      { sendJson(res, 404, { ok: false, error: `Path not found: ${resolved}` }); return true; }
    }
    const openCmd =
      process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
    await new Promise<void>((resolve, reject) => {
      execFile(openCmd, [resolved], { timeout: 10_000 }, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    { sendJson(res, 200, { ok: true, path: resolved }); return true; }
  }
  if (method === "POST" && pathname === "/api/folders") {
    const rootPath = typeof body.rootPath === "string" ? body.rootPath : "";
    if (rootPath && isLegacyWorkbenchPath(rootPath)) { sendJson(res, 422, legacyBlockedPayload(rootPath)); return true; }
    { sendJson(res, 200, crud.createFolder(body)); return true; }
  }
  if (method === "PUT" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
    const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
    if (!folder) { sendJson(res, 404, { ok: false, error: "Folder not found" }); return true; }
    const reqPath = String(body.path ?? url.searchParams.get("path") ?? "");
    assertNotProtectedAppBundle(reqPath);
    const resolved = resolveSafeMountedFile(folder, reqPath, { write: true });
    assertNotProtectedAppBundle(resolved.absolutePath);
    fs.mkdirSync(fs.existsSync(resolved.absolutePath) ? fs.realpathSync(pathDirname(resolved.absolutePath)) : pathDirname(resolved.absolutePath), { recursive: true });
    fs.writeFileSync(resolved.absolutePath, String(body.content ?? ""), "utf8");
    store.mutate("folder_file_written", () => null);
    sendJson(res, 200, { ok: true, ...resolved });
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/folders/:folderId/rename"))) {
    const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
    if (!folder) { sendJson(res, 404, { ok: false, error: "Folder not found" }); return true; }
    const rawFrom = String(body.fromPath ?? body.oldPath ?? body.path ?? "").trim();
    assertNotProtectedAppBundle(rawFrom);
    const fromResolved = resolveSafeMountedFile(folder, rawFrom, { write: true });
    if (!fs.existsSync(fromResolved.absolutePath)) {
      { sendJson(res, 404, { ok: false, error: "Source file not found" }); return true; }
    }
    const rawTo = String(body.toPath ?? body.newPath ?? "").trim();
    let targetRel = rawTo;
    if (!targetRel && typeof body.newName === "string" && body.newName.trim()) {
      const newName = body.newName.trim();
      if (newName === "." || newName === ".." || newName.includes("/") || newName.includes("\\") || newName.includes("\0")) {
        { sendJson(res, 400, { ok: false, error: "Invalid file name" }); return true; }
      }
      const parentRel = path.posix.dirname(fromResolved.relativePath);
      targetRel = parentRel === "." ? newName : `${parentRel}/${newName}`;
    }
    assertNotProtectedAppBundle(targetRel);
    const toResolved = resolveSafeMountedFile(folder, targetRel, { write: true });
    if (toResolved.absolutePath !== fromResolved.absolutePath && fs.existsSync(toResolved.absolutePath)) {
      { sendJson(res, 409, { ok: false, error: "Target path already exists" }); return true; }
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
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
    const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
    if (!folder) { sendJson(res, 404, { ok: false, error: "Folder not found" }); return true; }
    const reqPath = String(body.path ?? url.searchParams.get("path") ?? "");
    assertNotProtectedAppBundle(reqPath);
    const resolved = resolveSafeMountedFile(folder, reqPath, { write: true });
    assertNotProtectedAppBundle(resolved.absolutePath);
    if (!fs.existsSync(resolved.absolutePath)) {
      { sendJson(res, 404, { ok: false, error: "File not found" }); return true; }
    }
    const stat = fs.statSync(resolved.absolutePath);
    if (stat.isDirectory()) {
      fs.rmSync(resolved.absolutePath, { recursive: true, force: true });
    } else {
      fs.unlinkSync(resolved.absolutePath);
    }
    store.mutate("folder_file_deleted", () => null);
    sendJson(res, 200, { ok: true, deletedPath: resolved.relativePath, ...resolved });
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/folders/:folderId"))) {
    { sendJson(res, 200, crud.deleteFolder(params.folderId!)); return true; }
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/reviews/:reviewId/resolve-local"))) {
    const rejectHunkIds = Array.isArray(body.rejectHunkIds) ? body.rejectHunkIds.filter((x: unknown): x is string => typeof x === "string").slice(0, 5000) : [];
    const expectedSha256 = typeof body.expectedSha256 === "string" && /^[a-f0-9]{64}$/.test(body.expectedSha256) ? body.expectedSha256 : undefined;
    const out = resolveLocalCodeReview(store, params.reviewId!, { rejectHunkIds, expectedSha256 });
    const status = out.ok ? 200 : out.code === "NOT_FOUND" ? 404 : out.code === "DIFF_STALE" || out.code === "NOT_PENDING" ? 409 : out.code === "FORBIDDEN_PATH" ? 403 : 400;
    { sendJson(res, status, out); return true; }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/reviews/:reviewId/resolve"))) {
    const isRevert = body.action === "revert" || body.decision === "reverted" || body.status === "reverted";
    // a whole-review decision on a sheet goes through the same gate as the single-cell and batch decisions
    const wholeSnap = store.getSnapshotReadOnly();
    const wholeReview = wholeSnap.reviewDiffs.find((r) => r.id === params!.reviewId);
    const wholeDoc = wholeReview?.docId ? wholeSnap.docs.find((d) => d.id === wholeReview.docId) : undefined;
    if (wholeReview?.kind === "sheet" && wholeDoc) {
      const refused = authorizeSheetReviewDecision(store, resolveRequestActor(wholeSnap, req, url, remoteAccessCfg), wholeDoc);
      if (refused) { sendJson(res, refused.status, refused.body, req); return true; }
    }
    // board proposals: the same checked decision path as the board route; the body must carry an explicit,
    // consistent decision (and optional hunk scope) — `{}` / unknown / contradictory → 400, nothing changes
    if (isBoardReview(store, params.reviewId!)) {
      const parsed = parseGenericBoardDecision(body);
      if (!parsed.ok) { sendJson(res, 400, { ok: false, code: "INVALID_DECISION", error: parsed.error }); return true; }
      const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
      const decided = decideBoardReviewChecked(store, actor, { reviewId: params.reviewId!, decision: parsed.decision, scope: parsed.scope });
      if (decided.doc) void p2pMiniApp.sync.pushDocUpdate(decided.doc).catch(() => {});
      { sendJson(res, decided.status, decided.payload); return true; }
    }
    const pendingDesign = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === params!.reviewId);
    const pendingSlideDoc = pendingDesign?.pendingApply && pendingDesign.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === pendingDesign.docId) : undefined;
    if (pendingDesign?.pendingApply && pendingSlideDoc?.kind === "slide") {
      const out = decidePendingSlideRoute(store, fcGuard, pendingDesign.id, "all", isRevert ? "reject" : "accept");
      if (out.doc && out.changed) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
      { sendJson(res, out.status, out.payload, req); return true; }
    }
    if (pendingDesign?.pendingApply) {
      const out = decidePendingDesignRoute(store, fcGuard, pendingDesign.id, "all", isRevert ? "reject" : "accept");
      if (out.doc && !isRevert) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
      { sendJson(res, out.status, out.payload, req); return true; }
    }
    const gated = designReviewGate(store, fcGuard, params.reviewId!);
    if (gated) { sendJson(res, gated.status, gated.payload, req); return true; }
    try {
      sendJson(res, 200, resolveReviewDiff(store, params.reviewId!, isRevert ? "revert" : "accept"));
    } catch (err) {
      // a local file that moved on after the AI edit is never overwritten: review stays pending
      if (err instanceof LocalReviewConflictError) { sendJson(res, 409, { ok: false, code: "DIFF_STALE", error: err.message }); return true; }
      if (err instanceof ReviewDecisionError) {
        { sendJson(res, err.status, { ok: false, code: err.code, error: err.message, message: err.message, headVersionId: err.headVersionId }); return true; }
      }
      throw err;
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/processes/exec") {
    const snapNow = store.getSnapshotReadOnly();
    const procThreadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
    const procBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : null;
    const procThread = procThreadId ? snapNow.threads.find((t) => t.id === procThreadId) : undefined;
    const procGroup =
      procThread?.kind === "group"
        ? snapNow.groups.find((g) => g.id === procThread.targetId || g.threadId === procThread.id)
        : undefined;
    const ws = resolveThreadExecutionWorkspace(snapNow, procThreadId ?? undefined);
    const workspaceRoot = ws.cwd || snapNow.mountedFolders[0]?.rootPath || store.dataDir;
    const profile = resolveActivePermissionProfile({
      threadId: procThreadId,
      botId: procBotId,
      roomDefaultMode: procGroup?.approvalPolicy === "auto_internal" ? "auto_internal" : null,
    });
    const procRes = await execRealProcessCommand(store, {
      command: String(body.command ?? ""),
      processId: typeof body.processId === "string" ? body.processId : undefined,
      cwd: typeof body.cwd === "string" ? body.cwd : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      threadId: procThreadId,
      sandbox: { mode: profile.sandbox, workspaceRoot },
    });
    sendJson(res, 200, procRes);
    return true;
  }
  if (
    (method === "POST" && (params = matchPath(pathname, "/api/processes/:processId/:subAction"))) ||
    (method === "PATCH" && (params = matchPath(pathname, "/api/processes/:processId")))
  ) {
    const sub = params.subAction && params.subAction !== "action" ? params.subAction : String(body.action ?? (body.status === "stopped" ? "stop" : "restart"));
    const action = (sub === "stop" ? "stop" : "restart") as "stop" | "restart";
    sendJson(res, 200, await controlRealProcess(store, params.processId!, action));
    return true;
  }

  if (method === "POST" && pathname === "/api/mini-apps") { sendJson(res, 200, crud.createMiniApp(body)); return true; }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/mini-apps/:appId"))) { sendJson(res, 200, crud.patchMiniApp(params.appId!, body)); return true; }

  if (method === "POST" && pathname === "/api/store/install") {
    const rawSlug = typeof body.slug === "string" ? body.slug : "";
    const slug = sanitizeMiniAppSlug(rawSlug);
    if (!slug) {
      sendJson(res, 400, { ok: false, error: "Invalid or missing store app slug" });
      return true;
    }
    const appsDir = resolveBuiltinMiniAppsDir();
    const manifestPath = path.join(appsDir, slug, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      sendJson(res, 404, { ok: false, error: `Store app not found: ${slug}` });
      return true;
    }
    let manifest: Record<string, unknown> = {};
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    } catch {
      sendJson(res, 500, { ok: false, error: `Invalid manifest.json for store app: ${slug}` });
      return true;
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
    return true;
  }

  if (method === "POST" && pathname === "/api/miniapp-sdk/ai-run") {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) {
      sendJson(res, 400, { ok: false, error: "prompt is required" });
      return true;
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
      return true;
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
    return true;
  }

  // Track 3 · Tab ghost completion: single-shot, read-only, cancelled when the client goes away
  if (method === "POST" && pathname === "/api/code/inline-complete") {
    const prefix = typeof body.prefix === "string" ? body.prefix : null;
    const suffix = typeof body.suffix === "string" ? body.suffix : "";
    if (prefix === null) { sendJson(res, 400, { ok: false, error: "prefix is required" }); return true; }
    const bot = pickCompletionBot(store.getSnapshot(), typeof body.botId === "string" ? body.botId : null);
    if (!bot) { sendJson(res, 404, { ok: false, error: "no local bot available for completion" }); return true; }
    const clientGone = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) clientGone.abort();
    });
    const out = await runInlineCompletion({
      bot,
      prefix,
      suffix,
      path: typeof body.path === "string" ? body.path : undefined,
      language: typeof body.language === "string" ? body.language : undefined,
      signal: clientGone.signal,
      runPrompt: (opts) => runSinglePrompt(store, opts),
    });
    if (clientGone.signal.aborted) return true; // nobody is listening any more
    { sendJson(res, out.ok ? 200 : 502, out); return true; }
  }

  if (method === "POST" && pathname === "/api/miniapp-sdk/bots/ask") {
    const botId = typeof body.botId === "string" ? body.botId.trim() : "";
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!botId || !prompt) {
      sendJson(res, 400, { ok: false, error: "botId and prompt are required" });
      return true;
    }
    const snap = store.getSnapshot();
    const bot = (snap.bots ?? []).find(
      (b) =>
        b.isRemoteFriendBot !== true &&
        (b.id === botId || b.name.trim().toLowerCase() === botId.toLowerCase()),
    );
    if (!bot) {
      sendJson(res, 404, { ok: false, error: `Local bot not found: ${botId}` });
      return true;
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
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/miniapp-sdk/storage/:slug"))) {
    const safeSlug = sanitizeMiniAppSlug(params.slug!);
    if (!safeSlug) {
      sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
      return true;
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
    return true;
  }

  if (method === "POST" && pathname === "/api/threads/native") {
    const nativeEngine = parseNativeEngine(body.engine ?? body.nativeEngine) ?? "claude";
    const nativeAttachMcp = body.attachMcp !== false && body.nativeAttachMcp !== false;
    const nativeEphemeral = Boolean(body.ephemeral ?? body.nativeEphemeral);
    const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
    const model = requestedModel || defaultModelForNativeEngine(nativeEngine);
    const requestedTitle = typeof body.title === "string" ? body.title.trim() : "";
    const title = requestedTitle || "新对话";
    const now = Date.now();
    const botId = makeId("bot_native");
    const threadId = makeId("thread_native");

    const created = store.mutate("native_raw_session_create", (snap) => {
      const bot: Bot = {
        id: botId,
        name: title,
        title: "Native Raw CLI",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        avatarShape: "hex",
        avatarColor: "black",
        engine: nativeEngine,
        model,
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
        callPolicy: {
          allowedCallers: ["me"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: true,
          allowOsControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        turnPhase: "idle",
        nativeRawSession: true,
        nativeAttachMcp,
        nativeEphemeral,
        nativeEngine,
        dmThreadId: threadId,
        createdAt: now,
      };
      const thread: ThreadSummary = {
        id: threadId,
        kind: "bot_dm",
        targetId: botId,
        title,
        subtitle: "",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
        nativeRawSession: true,
        nativeAttachMcp,
        nativeEphemeral,
        nativeEngine,
      };
      snap.bots.push(bot);
      snap.threads.unshift(thread);
      snap.messagesByThread[threadId] = [];
      return { thread: structuredClone(thread), bot: structuredClone(bot) };
    });

    sendJson(res, 200, {
      ok: true,
      threadId,
      botId,
      thread: created.thread,
      bot: created.bot,
    });
    return true;
  }

  if (method === "PATCH" && (params = matchPath(pathname, "/api/threads/:threadId/native"))) {
    const threadId = params.threadId!;
    const rawEngine = body.nativeEngine ?? body.engine;
    const parsedEngine = rawEngine !== undefined ? parseNativeEngine(rawEngine) : null;
    if (rawEngine !== undefined && !parsedEngine) {
      sendJson(res, 400, {
        ok: false,
        error: "Invalid nativeEngine (expected claude | codex | antigravity-acp)",
      });
      return true;
    }
    const nextEphemeral =
      typeof body.nativeEphemeral === "boolean"
        ? body.nativeEphemeral
        : typeof body.ephemeral === "boolean"
          ? body.ephemeral
          : undefined;
    const nextAttachMcp =
      typeof body.nativeAttachMcp === "boolean"
        ? body.nativeAttachMcp
        : typeof body.attachMcp === "boolean"
          ? body.attachMcp
          : undefined;
    const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
    const requestedTitle = typeof body.title === "string" ? body.title.trim() : "";

    const snapBefore = store.getSnapshotReadOnly();
    const existingThread = snapBefore.threads.find((t) => t.id === threadId);
    if (!existingThread) {
      sendJson(res, 404, { ok: false, error: "Thread not found" });
      return true;
    }
    const existingBot =
      snapBefore.bots.find((b) => b.id === existingThread.targetId) ??
      snapBefore.bots.find((b) => b.dmThreadId === existingThread.id);
    if (existingThread.nativeRawSession !== true || !existingBot || existingBot.nativeRawSession !== true) {
      sendJson(res, 409, {
        ok: false,
        code: "NOT_NATIVE_RAW_SESSION",
        error: "Target thread or associated bot is not a native raw session",
      });
      return true;
    }

    const updated = store.mutate("native_raw_session_patch", (snap) => {
      const thread = snap.threads.find((t) => t.id === threadId);
      if (!thread) return { status: 404 as const };
      const bot =
        snap.bots.find((b) => b.id === thread.targetId) ??
        snap.bots.find((b) => b.dmThreadId === thread.id);
      if (thread.nativeRawSession !== true || !bot || bot.nativeRawSession !== true) {
        return { status: 409 as const };
      }

      if (nextEphemeral !== undefined) {
        thread.nativeEphemeral = nextEphemeral;
        bot.nativeEphemeral = nextEphemeral;
      }
      if (nextAttachMcp !== undefined) {
        thread.nativeAttachMcp = nextAttachMcp;
        bot.nativeAttachMcp = nextAttachMcp;
      }
      if (parsedEngine) {
        thread.nativeEngine = parsedEngine;
        bot.nativeEngine = parsedEngine;
        bot.engine = parsedEngine;
        bot.model = requestedModel || defaultModelForNativeEngine(parsedEngine);
      } else if (requestedModel) {
        bot.model = requestedModel;
      }
      if (requestedTitle) {
        thread.title = requestedTitle;
        bot.name = requestedTitle;
      }

      return {
        status: 200 as const,
        thread: structuredClone(thread),
        bot: structuredClone(bot),
      };
    });

    if (updated.status === 404) {
      sendJson(res, 404, { ok: false, error: "Thread not found" });
      return true;
    }
    if (updated.status === 409) {
      sendJson(res, 409, {
        ok: false,
        code: "NOT_NATIVE_RAW_SESSION",
        error: "Target thread or associated bot is not a native raw session",
      });
      return true;
    }

    sendJson(res, 200, {
      ok: true,
      threadId,
      thread: updated.thread,
      bot: updated.bot,
    });
    return true;
  }

  return false;
}
