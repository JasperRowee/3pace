import {
  canFileAccessManage,
  canFileAccessWrite,
  inferMiniAppKind,
  normalizeFileAccessLevel,
  normalizeMiniAppPermissions,
  type ChatAttachment,
  type DocItem,
  type FileAccessLevel,
  type Friend,
  type Message,
  type MiniAppAutomation,
  type MiniAppIconMode,
  type MiniAppItem,
  type MiniAppKind,
  type ServerEvent,
  type SkillItem,
  type SkillModelRule,
  type SkillSharePayload,
} from "@3pace/shared";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import QRCode from "qrcode";
import { saveUploadedAttachment } from "./attachments.ts";
import { postThreadMessage } from "./chat-engine.ts";
import type { ThreePaceStore } from "./db.ts";
import {
  type IrohP2pEngine,
  buildFriendQrUri,
  normalizeFriendInput,
  parsePeerCard,
} from "./p2p/iroh.ts";
import {
  type P2pMessageEnvelope,
  type P2pSyncCoordinator,
  getP2pSyncCoordinator,
  resolveAuthorizedMiniAppFriendIds,
} from "./p2p/sync.ts";
import { resolveTeamMemberRole } from "./permissions.ts";
import { type ExtRouteResult, buildFilePreviewMeta } from "./routes-ext.ts";
import {
  type PlanPriority,
  type PlanRepeatRule,
  type PlanStatus,
  createPlan,
  deletePlan,
  getPlan,
  listPlans,
  updatePlan,
} from "./runtime/plans.ts";
import { controlRealProcess, execRealProcessCommand } from "./runtime/process-runner.ts";
import { MINI_APP_PROXY_COOKIE_NAME, type RemoteAccessConfig } from "./runtime/remote-access.ts";
import { resolveRequestActor } from "./vault/doc-access.ts";
import {
  type MobileCredentialVaultUpdateInput,
  mergeMobileCredentialVaultUpdate,
  readMobileCredentialVault,
} from "./runtime/mobile-vault-sync.ts";

const MINI_APP_STATIC_ASSET_RE = /\.(?:js|mjs|css|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|otf|webmanifest)$/i;
const MINI_APP_STATIC_CACHE_TTL_MS = 5 * 60_000;
const MINI_APP_STATIC_CACHE_MAX_ENTRIES = 256;
const MINI_APP_STATIC_CACHE_MAX_BYTES = 2 * 1024 * 1024;

interface MiniAppStaticCacheEntry {
  status: number;
  headers: Record<string, string | string[]>;
  body: Buffer;
  expiresAt: number;
}

const miniAppP2pStaticCache = new Map<string, MiniAppStaticCacheEntry>();

function isCacheableMiniAppStaticAsset(pathname: string, query: string): boolean {
  if (!MINI_APP_STATIC_ASSET_RE.test(pathname)) return false;
  return Boolean(
    /[?&](?:b|v|ver|hash)=/i.test(`?${query}`) ||
      pathname.includes("/assets/") ||
      /\.(?:svg|png|jpe?g|gif|webp|ico|woff2?|ttf|otf)$/i.test(pathname),
  );
}

function getCachedMiniAppStaticAsset(key: string): MiniAppStaticCacheEntry | null {
  const entry = miniAppP2pStaticCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    miniAppP2pStaticCache.delete(key);
    return null;
  }
  return entry;
}

function setCachedMiniAppStaticAsset(key: string, entry: MiniAppStaticCacheEntry): void {
  if (entry.body.byteLength > MINI_APP_STATIC_CACHE_MAX_BYTES) return;
  if (miniAppP2pStaticCache.size >= MINI_APP_STATIC_CACHE_MAX_ENTRIES) {
    const oldestKey = miniAppP2pStaticCache.keys().next().value;
    if (oldestKey) miniAppP2pStaticCache.delete(oldestKey);
  }
  miniAppP2pStaticCache.set(key, entry);
}
import {
  type MiniAppDomAction,
  invokeMiniAppDomToolAsync,
  resolveMiniAppDomResult,
} from "./tool-miniapp-ops.ts";

export interface P2pMiniAppRouteContext {
  store: ThreePaceStore;
  p2p?: IrohP2pEngine;
  sync?: P2pSyncCoordinator;
}

export interface RouteRegistrarLike {
  get?: (pattern: string, handler: (req: RouteCallInput) => Promise<ExtRouteResult> | ExtRouteResult) => void;
  post?: (pattern: string, handler: (req: RouteCallInput) => Promise<ExtRouteResult> | ExtRouteResult) => void;
  put?: (pattern: string, handler: (req: RouteCallInput) => Promise<ExtRouteResult> | ExtRouteResult) => void;
  patch?: (pattern: string, handler: (req: RouteCallInput) => Promise<ExtRouteResult> | ExtRouteResult) => void;
  delete?: (pattern: string, handler: (req: RouteCallInput) => Promise<ExtRouteResult> | ExtRouteResult) => void;
}

export interface RouteRequestContext {
  req: IncomingMessage;
  url: URL;
  remoteAccessCfg: RemoteAccessConfig;
}

export interface RouteCallInput {
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  searchParams?: URLSearchParams;
  reqContext?: RouteRequestContext;
}

export interface RegisteredP2pMiniAppRoutes {
  sync: P2pSyncCoordinator;
  handleGet: (
    pathname: string,
    searchParams?: URLSearchParams,
    reqContext?: RouteRequestContext,
  ) => Promise<ExtRouteResult>;
  handleMutation: (
    method: string,
    pathname: string,
    body: Record<string, unknown>,
    matchPathFn?: (p: string, pat: string) => Record<string, string> | null,
  ) => Promise<ExtRouteResult>;
  handleRequest: (
    method: string,
    pathname: string,
    body?: Record<string, unknown>,
    searchParams?: URLSearchParams,
  ) => Promise<ExtRouteResult>;
}

function defaultMatchPath(pathname: string, pattern: string): Record<string, string> | null {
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

const VALID_DOM_ACTIONS = new Set<MiniAppDomAction>(["read_page", "click", "type", "navigate", "eval"]);
const FAVICON_TIMEOUT_MS = 3500;
const FAVICON_MAX_BYTES = 200 * 1024;
const FAVICON_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

interface ExtendedSkillSharePayload extends SkillSharePayload {
  category?: string | null;
  contentMd?: string;
  modelRules?: SkillModelRule[];
  authorName?: string;
}

function sanitizeSkillModelRules(raw: unknown): SkillModelRule[] {
  if (!Array.isArray(raw)) return [];
  const out: SkillModelRule[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const targetType = item.targetType === "model" ? "model" : "family";
    const targetValue = typeof item.targetValue === "string" ? item.targetValue.trim() : "";
    const action =
      item.action === "replace" || item.action === "omit" || item.action === "append"
        ? item.action
        : "append";
    if (!targetValue) continue;
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeShortId("smr"),
      targetType,
      targetValue,
      action,
      ...(typeof item.anchorText === "string" ? { anchorText: item.anchorText } : {}),
      ...(typeof item.replacementMd === "string" ? { replacementMd: item.replacementMd } : {}),
    });
  }
  return out;
}

function serializeDocForForward(doc: DocItem): { filename: string; content: string; mimeType: string } {
  const safeBase = (doc.title || doc.id || "document").replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_").slice(0, 72) || "document";
  if (doc.kind === "sheet" && Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    const csvLines: string[] = [];
    for (const tab of doc.sheets) {
      if (doc.sheets.length > 1) csvLines.push(`# ${tab.title}`);
      for (const row of tab.rows ?? []) {
        csvLines.push(
          row
            .map((cell) => {
              const v = String(cell?.raw ?? "");
              return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
            })
            .join(","),
        );
      }
    }
    const filename = safeBase.toLowerCase().endsWith(".csv") ? safeBase : `${safeBase}.csv`;
    return { filename, content: csvLines.join("\n"), mimeType: "text/csv; charset=utf-8" };
  }
  if (doc.kind === "slide" && Array.isArray(doc.slides) && doc.slides.length > 0) {
    const md = doc.slides
      .map((s, idx) => {
        const bullets = (s.bullets ?? []).map((b) => `- ${b}`).join("\n");
        return `## Slide ${idx + 1}: ${s.title}${s.subtitle ? `\n_${s.subtitle}_` : ""}\n\n${bullets}${s.notes ? `\n\n> ${s.notes}` : ""}`;
      })
      .join("\n\n---\n\n");
    const filename = safeBase.toLowerCase().endsWith(".md") ? safeBase : `${safeBase}.md`;
    return { filename, content: md, mimeType: "text/markdown; charset=utf-8" };
  }
  if (doc.kind === "board" && Array.isArray(doc.boardNodes) && doc.boardNodes.length > 0) {
    const filename = safeBase.toLowerCase().endsWith(".json") ? safeBase : `${safeBase}.json`;
    return {
      filename,
      content: JSON.stringify({ title: doc.title, nodes: doc.boardNodes }, null, 2),
      mimeType: "application/json; charset=utf-8",
    };
  }
  const hasExt = /\.[a-z0-9]{1,8}$/i.test(safeBase);
  const filename = hasExt ? safeBase : `${safeBase}.md`;
  return {
    filename,
    content: doc.content || `# ${doc.title}\n`,
    mimeType: filename.endsWith(".md") ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
  };
}

function isThreadRemovedByPeerCheck(store: ThreePaceStore, threadId: string): boolean {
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

function normalizeDomAction(raw: unknown): MiniAppDomAction {
  const str = String(raw ?? "read_page").replace(/^mini_app\./, "") as MiniAppDomAction;
  return VALID_DOM_ACTIONS.has(str) ? str : "read_page";
}

function makeShortId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString("hex")}`;
}

function sanitizeAutomations(raw: unknown): MiniAppAutomation[] {
  if (!Array.isArray(raw)) return [];
  const out: MiniAppAutomation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : makeShortId("auto");
    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "未命名自动化";
    const trigger = obj.trigger === "schedule" ? "schedule" : "manual";
    const schedule = typeof obj.schedule === "string" && obj.schedule.trim() ? obj.schedule.trim() : undefined;
    const prompt = typeof obj.prompt === "string" ? obj.prompt : "";
    const enabled = typeof obj.enabled === "boolean" ? obj.enabled : true;
    const targetThreadId =
      typeof obj.targetThreadId === "string" && obj.targetThreadId.trim() ? obj.targetThreadId.trim() : undefined;
    const lastRunAt = typeof obj.lastRunAt === "number" ? obj.lastRunAt : undefined;
    const lastStatus =
      obj.lastStatus === "ok" || obj.lastStatus === "error" || obj.lastStatus === "running"
        ? obj.lastStatus
        : undefined;
    const lastSummary = typeof obj.lastSummary === "string" ? obj.lastSummary : undefined;

    out.push({
      id,
      name,
      trigger,
      ...(schedule ? { schedule } : {}),
      prompt,
      enabled,
      ...(targetThreadId ? { targetThreadId } : {}),
      ...(lastRunAt !== undefined ? { lastRunAt } : {}),
      ...(lastStatus ? { lastStatus } : {}),
      ...(lastSummary !== undefined ? { lastSummary } : {}),
    });
  }
  return out;
}

function detectImageMime(bytes: Uint8Array, contentTypeHeader: string, urlPath: string): string | null {
  if (bytes.length === 0 || bytes.length > FAVICON_MAX_BYTES) return null;

  const ct = (contentTypeHeader || "").split(";")[0]?.trim().toLowerCase() || "";
  if (ct.includes("text/html") || ct.includes("application/json") || ct.includes("text/plain")) {
    return null;
  }

  // Reject HTML pages even when served with wrong content-type
  const headText = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 256)).trimStart().toLowerCase();
  if (headText.startsWith("<!doctype") || headText.startsWith("<html") || headText.startsWith("<head")) {
    return null;
  }

  // Check binary magic bytes
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
    return "image/x-icon";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (headText.includes("<svg")) {
    return "image/svg+xml";
  }

  // Trust explicit image/* content-type if not HTML
  if (ct.startsWith("image/") || ct === "application/x-icon") {
    return ct === "application/x-icon" ? "image/x-icon" : ct;
  }

  // Extension fallback for valid non-HTML payloads
  const lowerPath = urlPath.toLowerCase();
  if (lowerPath.endsWith(".ico")) return "image/x-icon";
  if (lowerPath.endsWith(".png")) return "image/png";
  if (lowerPath.endsWith(".svg")) return "image/svg+xml";
  return null;
}

function extractHtmlIconCandidates(html: string, baseUrl: string): string[] {
  const candidates: Array<{ href: string; priority: number }> = [];
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];

  for (const tag of linkTags) {
    const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? "").trim().toLowerCase();
    const rawHref = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();
    if (!rel || !rawHref) continue;

    const isIconRel =
      rel.includes("apple-touch-icon") ||
      rel === "icon" ||
      rel === "shortcut icon" ||
      rel.split(/\s+/).includes("icon");
    if (!isIconRel) continue;

    try {
      const resolved = new URL(rawHref, baseUrl).toString();
      if (!/^https?:\/\//i.test(resolved)) continue;
      let priority = 5;
      if (rel.includes("apple-touch-icon")) priority = 1;
      else if (resolved.toLowerCase().includes(".svg")) priority = 2;
      else if (resolved.toLowerCase().includes(".png")) priority = 3;
      else if (rel === "icon") priority = 4;
      candidates.push({ href: resolved, priority });
    } catch {
      // ignore invalid URL
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const item of candidates) {
    if (!seen.has(item.href)) {
      seen.add(item.href);
      deduped.push(item.href);
    }
  }
  return deduped;
}

async function tryFetchIconAsDataUrl(iconUrl: string): Promise<string | null> {
  try {
    const res = await fetch(iconUrl, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(FAVICON_TIMEOUT_MS),
      headers: {
        "User-Agent": FAVICON_USER_AGENT,
        Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      },
    });
    if (!res.ok) return null;

    const lenHeader = Number(res.headers.get("content-length") ?? 0);
    if (lenHeader > FAVICON_MAX_BYTES) return null;

    const buf = new Uint8Array(await res.arrayBuffer());
    const mime = detectImageMime(buf, res.headers.get("content-type") ?? "", res.url || iconUrl);
    if (!mime) return null;

    const base64 = Buffer.from(buf).toString("base64");
    return `data:${mime};base64,${base64}`;
  } catch {
    return null;
  }
}

async function fetchRealFaviconDataUrl(rawUrl: string): Promise<{ ok: boolean; dataUrl?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false };
  }

  const candidateUrls: string[] = [];
  let finalOrigin = parsed.origin;

  // 1. Try parsing <link rel="icon"> / <link rel="apple-touch-icon"> from page HTML
  try {
    const pageRes = await fetch(parsed.toString(), {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(FAVICON_TIMEOUT_MS),
      headers: {
        "User-Agent": FAVICON_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      },
    });
    if (pageRes.ok) {
      const ct = (pageRes.headers.get("content-type") ?? "").toLowerCase();
      if (pageRes.url) {
        try {
          finalOrigin = new URL(pageRes.url).origin;
        } catch {
          // keep parsed.origin
        }
      }
      if (ct.includes("text/html") || ct.includes("xhtml") || !ct) {
        const html = (await pageRes.text()).slice(0, 64_000);
        const extracted = extractHtmlIconCandidates(html, pageRes.url || parsed.toString());
        candidateUrls.push(...extracted.slice(0, 4));
      }
    }
  } catch {
    // Ignore HTML fetch error and fall back to /favicon.ico
  }

  // 2. Fallback to <origin>/favicon.ico
  const fallbackIco = `${finalOrigin}/favicon.ico`;
  if (!candidateUrls.includes(fallbackIco)) {
    candidateUrls.push(fallbackIco);
  }
  if (finalOrigin !== parsed.origin) {
    const origIco = `${parsed.origin}/favicon.ico`;
    if (!candidateUrls.includes(origIco)) {
      candidateUrls.push(origIco);
    }
  }

  for (const iconUrl of candidateUrls) {
    const dataUrl = await tryFetchIconAsDataUrl(iconUrl);
    if (dataUrl) {
      return { ok: true, dataUrl };
    }
  }

  return { ok: false };
}

export function buildMiniAppSdkJs(): string {
  return `(function (global) {
  "use strict";

  function resolveAppId(explicitAppId) {
    var id = explicitAppId || global.__THREEPACE_APP_ID__;
    if (!id || typeof id !== "string") {
      throw new Error("ThreePace SDK: missing appId (window.__THREEPACE_APP_ID__ is not set)");
    }
    return id;
  }

  function getAuthToken() {
    var token = global.__THREEPACE_TOKEN__;
    return typeof token === "string" && token.trim() ? token.trim() : null;
  }

  function requestJson(url, options) {
    var opts = Object.assign({ credentials: "same-origin" }, options || {});
    opts.headers = Object.assign({ Accept: "application/json" }, opts.headers || {});
    var token = getAuthToken();
    if (token && !opts.headers.Authorization && !opts.headers.authorization) {
      opts.headers.Authorization = "Bearer " + token;
    }
    if (opts.body !== undefined && typeof opts.body !== "string") {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    return fetch(url, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error((data && (data.error || data.message)) || ("HTTP " + res.status));
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  var ThreePace = {
    getContext: function (appId) {
      var id = resolveAppId(appId);
      return requestJson("/api/mini-apps/" + encodeURIComponent(id) + "/context", { method: "GET" });
    },
    state: {
      get: function (key, appId) {
        var id = resolveAppId(appId);
        return requestJson("/api/mini-apps/" + encodeURIComponent(id) + "/state", { method: "GET" }).then(function (res) {
          var stateData = (res && res.stateData) || {};
          return key === undefined ? stateData : stateData[key];
        });
      },
      set: function (key, value, appId) {
        var id = resolveAppId(appId);
        var patch = {};
        patch[key] = value;
        return requestJson("/api/mini-apps/" + encodeURIComponent(id) + "/state", {
          method: "PATCH",
          body: { patch: patch },
        });
      },
      patch: function (partial, appId) {
        var id = resolveAppId(appId);
        return requestJson("/api/mini-apps/" + encodeURIComponent(id) + "/state", {
          method: "PATCH",
          body: { patch: partial || {} },
        });
      },
      delete: function (key, appId) {
        var id = resolveAppId(appId);
        return requestJson("/api/mini-apps/" + encodeURIComponent(id) + "/state", {
          method: "PATCH",
          body: { deleteKeys: Array.isArray(key) ? key : [key] },
        });
      },
      subscribe: function (cb, appId) {
        var id = resolveAppId(appId);
        var token = getAuthToken();
        var eventsUrl = token ? "/api/events?token=" + encodeURIComponent(token) : "/api/events";
        var es = new EventSource(eventsUrl);
        es.onmessage = function (evt) {
          try {
            var data = JSON.parse(evt.data);
            if (data && data.type === "miniapp_state_updated" && data.appId === id) {
              cb(data.stateData || {}, data);
            }
          } catch (_err) {
            // ignore non-JSON or unrelated SSE frames
          }
        };
        return function unsubscribe() {
          try {
            es.close();
          } catch (_err) {
            // ignore close error
          }
        };
      },
    },
    chat: {
      send: function (threadId, text, extra) {
        var payload = Object.assign({ threadId: threadId, text: text }, extra || {});
        return requestJson("/api/messages", { method: "POST", body: payload });
      },
    },
    docs: {
      list: function () {
        return requestJson("/api/bootstrap", { method: "GET" }).then(function (snap) {
          return (snap && Array.isArray(snap.docs)) ? snap.docs : [];
        });
      },
      get: function (docId) {
        return requestJson("/api/bootstrap", { method: "GET" }).then(function (snap) {
          var docs = (snap && Array.isArray(snap.docs)) ? snap.docs : [];
          for (var i = 0; i < docs.length; i += 1) {
            if (docs[i] && docs[i].id === docId) return docs[i];
          }
          return null;
        });
      },
      create: function (payload) {
        return requestJson("/api/docs", { method: "POST", body: payload || {} });
      },
      update: function (docId, payload) {
        return requestJson("/api/docs/" + encodeURIComponent(docId), { method: "PATCH", body: payload || {} });
      },
    },
  };

  global.ThreePace = ThreePace;
})(typeof window !== "undefined" ? window : globalThis);
`;
}

function escapeHtmlText(value: string): string {
  return value.replace(/[<>&"']/g, (ch) =>
    ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === "&" ? "&amp;" : ch === '"' ? "&quot;" : "&#39;",
  );
}

export function renderMiniAppHtml(
  store: ThreePaceStore,
  appId: string,
  options?: { token?: string | null },
): { found: boolean; status: number; html: string } {
  const app = store.getSnapshot().miniApps.find((a) => a.id === appId);
  if (!app || typeof app.htmlContent !== "string") {
    const safeId = escapeHtmlText(appId);
    return {
      found: false,
      status: 404,
      html: `<!doctype html><html><head><meta charset="utf-8"><title>MiniApp Not Found</title></head><body><h1>404 MiniApp Not Found</h1><p>MiniApp <code>${safeId}</code> was not found or has no HTML content.</p></body></html>`,
    };
  }
  const safeAppIdJson = JSON.stringify(app.id).replace(/<\//g, "<\\/");
  const token = typeof options?.token === "string" && options.token.trim() ? options.token.trim() : null;
  const tokenScript = token
    ? `window.__THREEPACE_TOKEN__=${JSON.stringify(token).replace(/<\//g, "<\\/")};`
    : "";
  const sdkSrc = token ? `/api/mini-apps/sdk.js?token=${encodeURIComponent(token)}` : "/api/mini-apps/sdk.js";
  const scrollLockStyle = `<style data-3pace-scroll-lock>html,body{overscroll-behavior:none!important;}</style>`;
  const sdkSnippet = `${scrollLockStyle}<script>window.__THREEPACE_APP_ID__=${safeAppIdJson};${tokenScript}</script><script src="${sdkSrc}"></script>`;
  const rawHtml = app.htmlContent;
  const html = /<\/head>/i.test(rawHtml)
    ? rawHtml.replace(/<\/head>/i, `${sdkSnippet}</head>`)
    : `${sdkSnippet}${rawHtml}`;
  return { found: true, status: 200, html };
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

export function matchMiniAppProxyPath(pathname: string): { id: string; subPath: string } | null {
  const match = pathname.match(/^\/api\/mini-apps\/([^/]+)\/proxy(\/.*)?$/);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]!);
    if (!id) return null;
    return { id, subPath: match[2] ?? "" };
  } catch {
    return null;
  }
}

function stripFrameAncestorsFromCsp(csp: string): string {
  const directives = csp
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors\b/i.test(part));
  return directives.join("; ");
}

function stripCookieByName(cookieHeader: string, name: string): string {
  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const eqIdx = part.indexOf("=");
      if (eqIdx <= 0) return true;
      return part.slice(0, eqIdx).trim() !== name;
    })
    .join("; ");
}

function appendToken(rawUrl: string, token: string | null): string {
  if (!token) return rawUrl;
  const hashIdx = rawUrl.indexOf("#");
  const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  if (/[?&]token=/.test(base)) return rawUrl;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}token=${encodeURIComponent(token)}${hash}`;
}

function rewriteProxyLocationHeader(
  rawLocation: string,
  targetOrigin: string,
  proxyBasePath: string,
): string {
  const trimmed = rawLocation.trim();
  if (!trimmed) return rawLocation;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    if (trimmed === proxyBasePath || trimmed.startsWith(`${proxyBasePath}/`) || trimmed.startsWith(`${proxyBasePath}?`)) {
      return trimmed;
    }
    return `${proxyBasePath}${trimmed}`;
  }
  if (trimmed === targetOrigin) {
    return `${proxyBasePath}/`;
  }
  if (trimmed.startsWith(`${targetOrigin}/`) || trimmed.startsWith(`${targetOrigin}?`)) {
    return `${proxyBasePath}${trimmed.slice(targetOrigin.length)}`;
  }
  return rawLocation;
}

function buildMiniAppProxyOfflineHtml(
  app: MiniAppItem,
  authToken: string | null,
  reason: string,
): string {
  const safeName = escapeHtmlText(app.name || app.id);
  const safeUrl = escapeHtmlText(app.url || "");
  const safeReason = escapeHtmlText(reason);
  const canLaunch = Boolean(app.startCommand?.trim() && app.localPath?.trim());
  const safeAppIdJson = JSON.stringify(app.id).replace(/<\//g, "<\\/");
  const safeTokenJson = JSON.stringify(authToken ?? "").replace(/<\//g, "<\\/");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${safeName} - 本地服务未运行</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      background: #0f1115;
      color: #f3f4f6;
    }
    @media (prefers-color-scheme: light) {
      body { background: #f5f6f8; color: #111827; }
      .card { background: #ffffff; border-color: #e5e7eb; }
      .muted { color: #4b5563; }
      .url { background: #f3f4f6; color: #1f2937; }
      .btn-secondary { background: #e5e7eb; color: #111827; }
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: #181b22;
      border: 1px solid #2a2f3a;
      border-radius: 16px;
      padding: 24px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.2);
    }
    h1 { margin: 0 0 8px; font-size: 18px; line-height: 1.35; }
    .muted { margin: 0 0 14px; font-size: 14px; line-height: 1.5; color: #9ca3af; }
    .url {
      display: block;
      margin: 0 0 18px;
      padding: 10px 12px;
      border-radius: 10px;
      background: #111318;
      color: #d1d5db;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      word-break: break-all;
    }
    .actions { display: flex; flex-direction: column; gap: 10px; }
    button {
      width: 100%;
      border: 0;
      border-radius: 10px;
      padding: 12px 16px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: #2563eb; color: #ffffff; }
    .btn-primary:disabled { opacity: 0.6; cursor: default; }
    .btn-secondary { background: #272c36; color: #f3f4f6; }
    .status { margin-top: 12px; font-size: 13px; min-height: 18px; color: #93c5fd; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Mac 本地服务尚未启动</h1>
    <p class="muted">MiniApp「${safeName}」对应的本地服务当前无法连接（${safeReason}）。</p>
    <code class="url">${safeUrl}</code>
    <div class="actions">
      ${
        canLaunch
          ? `<button id="launch-btn" class="btn-primary" type="button">一键启动 Mac 本地服务</button>`
          : ""
      }
      <button id="reload-btn" class="btn-secondary" type="button">刷新重试</button>
    </div>
    <div id="status" class="status" role="status"></div>
  </main>
  <script>
    (function () {
      var reloadBtn = document.getElementById("reload-btn");
      if (reloadBtn) {
        reloadBtn.addEventListener("click", function () { location.reload(); });
      }
      var launchBtn = document.getElementById("launch-btn");
      var statusEl = document.getElementById("status");
      if (launchBtn) {
        var appId = ${safeAppIdJson};
        var token = ${safeTokenJson};
        launchBtn.addEventListener("click", function () {
          launchBtn.disabled = true;
          if (statusEl) statusEl.textContent = "正在启动 Mac 本地服务…";
          var headers = { "Content-Type": "application/json", Accept: "application/json" };
          if (token) headers.Authorization = "Bearer " + token;
          fetch("/api/mini-apps/" + encodeURIComponent(appId) + "/launch", {
            method: "POST",
            headers: headers,
            body: "{}"
          })
            .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; }); })
            .then(function (res) {
              if (!res.ok || res.data.ok === false) {
                throw new Error((res.data && (res.data.error || res.data.message)) || "启动失败");
              }
              if (statusEl) statusEl.textContent = "服务已启动，正在重新加载…";
              setTimeout(function () { location.reload(); }, 1200);
            })
            .catch(function (err) {
              launchBtn.disabled = false;
              if (statusEl) statusEl.textContent = "启动失败：" + (err && err.message ? err.message : String(err));
            });
        });
      }
    })();
  </script>
</body>
</html>`;
}

function sanitizeProxyUpstreamHeaders(
  upstreamHeaders: Record<string, string | string[] | undefined>,
  targetOrigin: string,
  proxyBasePath: string,
  setCookieHeader: string | null,
): Record<string, string | string[]> {
  const outHeaders: Record<string, string | string[]> = {};
  for (const [rawKey, value] of Object.entries(upstreamHeaders)) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(key) || key === "x-frame-options") continue;
    if (key === "content-security-policy") {
      const rawCsp = Array.isArray(value) ? value.join(", ") : value;
      const cleaned = stripFrameAncestorsFromCsp(rawCsp);
      if (cleaned) outHeaders["content-security-policy"] = cleaned;
      continue;
    }
    if (key === "location") {
      const rawLoc = Array.isArray(value) ? value[0] ?? "" : value;
      outHeaders.location = rewriteProxyLocationHeader(rawLoc, targetOrigin, proxyBasePath);
      continue;
    }
    if (key === "set-cookie") {
      outHeaders["set-cookie"] = Array.isArray(value) ? [...value] : [value];
      continue;
    }
    outHeaders[key] = value;
  }

  if (setCookieHeader) {
    const existing = outHeaders["set-cookie"];
    if (Array.isArray(existing)) {
      existing.push(setCookieHeader);
    } else if (typeof existing === "string") {
      outHeaders["set-cookie"] = [existing, setCookieHeader];
    } else {
      outHeaders["set-cookie"] = [setCookieHeader];
    }
  }
  return outHeaders;
}

export function rewriteMiniAppProxyHtml(
  rawHtml: string,
  proxyBasePath: string,
  authToken: string | null,
  explicitAppId?: string,
): string {
  const normalizedBase = proxyBasePath.replace(/\/+$/, "");
  const derivedAppId =
    explicitAppId ??
    (() => {
      const m = normalizedBase.match(/^\/api\/mini-apps\/([^/]+)\/proxy$/);
      if (!m?.[1]) return "";
      try {
        return decodeURIComponent(m[1]);
      } catch {
        return m[1];
      }
    })();
  // Rewrite root-relative "/..." and relative "./..." src/href/action/poster attributes
  // (skip protocol-relative "//...", http://, https://, data:, blob:, mailto:, javascript:, #)
  let rewritten = rawHtml.replace(
    /\b(src|href|action|poster)=("|')([^"']*)\2/gi,
    (full, attr: string, quote: string, val: string) => {
      const trimmed = val.trim();
      if (
        !trimmed ||
        /^(?:\/\/|https?:|data:|blob:|mailto:|javascript:|#)/i.test(trimmed)
      ) {
        return full;
      }
      let nextVal: string | null = null;
      if (trimmed.startsWith("/")) {
        if (
          trimmed === normalizedBase ||
          trimmed.startsWith(`${normalizedBase}/`) ||
          trimmed.startsWith(`${normalizedBase}?`)
        ) {
          nextVal = appendToken(trimmed, authToken);
        } else if (!trimmed.startsWith("/api/mini-apps/")) {
          nextVal = appendToken(`${normalizedBase}${trimmed}`, authToken);
        }
      } else if (trimmed.startsWith("./")) {
        nextVal = appendToken(`${normalizedBase}${trimmed.slice(1)}`, authToken);
      }
      return nextVal !== null ? `${attr}=${quote}${nextVal}${quote}` : full;
    },
  );
  const safeBaseJson = JSON.stringify(normalizedBase).replace(/<\//g, "<\\/");
  const safeTokenJson = JSON.stringify(authToken || "").replace(/<\//g, "<\\/");
  const safeAppIdJson = JSON.stringify(derivedAppId).replace(/<\//g, "<\\/");
  const sdkShim =
    `var A=${safeAppIdJson};var EA=encodeURIComponent(A);` +
    `function sdkFetch(path,init){if(!origFetch)return Promise.reject(new Error("fetch unavailable"));var opts=init?Object.assign({},init):{};opts.credentials="same-origin";return origFetch.call(window,addTok(path),opts).then(function(res){return res.json().catch(function(){return {};}).then(function(data){if(!res.ok){var err=new Error((data&&(data.error||data.message))||("HTTP "+res.status));err.status=res.status;err.data=data;throw err;}return data;});});}` +
    `var _uCache=null,_uCacheAt=0;` +
    `var _duoLayout={isDuo:false,isSplitWide:false,railEdge:null,railWidth:0,viewport:{width:(typeof window!=="undefined"&&window.innerWidth)||0,height:(typeof window!=="undefined"&&window.innerHeight)||0}};` +
    `var _duoLayoutCbs=[];var _duoSelectCbs=[];` +
    `function _cloneDuoLayout(l){return {isDuo:Boolean(l.isDuo),isSplitWide:Boolean(l.isSplitWide),railEdge:l.railEdge!=null?l.railEdge:null,railWidth:typeof l.railWidth==="number"?l.railWidth:0,viewport:{width:l.viewport&&typeof l.viewport.width==="number"?l.viewport.width:0,height:l.viewport&&typeof l.viewport.height==="number"?l.viewport.height:0}};}` +
    `function _postToParent(payload){try{if(typeof window!=="undefined"&&window.parent&&window.parent!==window){window.parent.postMessage(payload,"*");}}catch(_){}}` +
    `if(typeof window!=="undefined"&&typeof window.addEventListener==="function"){window.addEventListener("message",function(ev){var msg=ev&&ev.data;if(!msg||typeof msg!=="object")return;if(msg.type==="3pace:duo:layout"&&msg.layout&&typeof msg.layout==="object"){var layout=msg.layout;_duoLayout={isDuo:Boolean(layout.isDuo),isSplitWide:Boolean(layout.isSplitWide),railEdge:layout.railEdge==="right"||layout.railEdge==="left"?layout.railEdge:null,railWidth:typeof layout.railWidth==="number"&&isFinite(layout.railWidth)?layout.railWidth:0,viewport:{width:layout.viewport&&typeof layout.viewport.width==="number"?layout.viewport.width:(window.innerWidth||0),height:layout.viewport&&typeof layout.viewport.height==="number"?layout.viewport.height:(window.innerHeight||0)}};try{if(typeof document!=="undefined"&&document.documentElement){document.documentElement.style.setProperty("--tp-duo-rail-width",(_duoLayout.railWidth||0)+"px");document.documentElement.setAttribute("data-3pace-duo",_duoLayout.isDuo?"1":"0");}}catch(_){}var snap=_cloneDuoLayout(_duoLayout);for(var i=0;i<_duoLayoutCbs.length;i++){try{_duoLayoutCbs[i](snap);}catch(_){}}}else if(msg.type==="3pace:duo:railSelect"&&typeof msg.itemId==="string"){for(var j=0;j<_duoSelectCbs.length;j++){try{_duoSelectCbs[j](msg.itemId);}catch(_){}}}});}` +
    `_postToParent({type:"3pace:duo:ready",appId:A});` +
    `window.threePaceApp={` +
    `version:"1.0",appId:A,` +
    `getUser:function(){var now=Date.now();if(_uCache&&now-_uCacheAt<5000)return Promise.resolve(_uCache);return sdkFetch("/api/mini-apps/"+EA+"/sdk-context",{method:"GET"}).then(function(d){var u=(d&&d.user)||{};var appInfo=(d&&d.app)||{};var out={nodeId:u.nodeId||"",name:u.name||"",avatarUrl:u.avatarUrl!=null?u.avatarUrl:null,isOwner:Boolean(u.isOwner),role:u.role||"viewer",appId:appInfo.id||A,projectId:appInfo.projectId!=null?appInfo.projectId:null};_uCache=out;_uCacheAt=Date.now();return out;});},` +
    `shared:{` +
    `get:function(key){return sdkFetch("/api/mini-apps/"+EA+"/state",{method:"GET"}).then(function(d){var st=(d&&d.stateData)||{};return key===undefined?st:st[key];});},` +
    `set:function(keyOrObj,val){var patch={};if(typeof keyOrObj==="string"){patch[keyOrObj]=val;}else if(keyOrObj&&typeof keyOrObj==="object"&&!Array.isArray(keyOrObj)){patch=keyOrObj;}return sdkFetch("/api/mini-apps/"+EA+"/state",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({patch:patch})}).then(function(d){return (d&&d.stateData)||{};});},` +
    `subscribe:function(cb){if(typeof cb!=="function")return function(){};var stopped=false,lastSig=null,lastTs=-1;var poll=function(){if(stopped)return;if(typeof document!=="undefined"&&document.visibilityState==="hidden")return;sdkFetch("/api/mini-apps/"+EA+"/state",{method:"GET"}).then(function(d){if(stopped||!d)return;var st=d.stateData||{};var ts=typeof d.stateUpdatedAt==="number"?d.stateUpdatedAt:0;var sig=JSON.stringify(st);if(ts!==lastTs||sig!==lastSig){lastTs=ts;lastSig=sig;try{cb(st);}catch(_){}}}).catch(function(){});};poll();var timer=setInterval(poll,3000);return function(){stopped=true;clearInterval(timer);};}` +
    `},` +
    `settings:{` +
    `get:function(){return sdkFetch("/api/mini-apps/"+EA+"/user-settings",{method:"GET"}).then(function(d){return (d&&d.settings)||{};});},` +
    `set:function(patch){return sdkFetch("/api/mini-apps/"+EA+"/user-settings",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(patch&&typeof patch==="object"&&!Array.isArray(patch)?patch:{})}).then(function(d){return (d&&d.settings)||{};});}` +
    `},` +
    `duo:{` +
    `getLayout:function(){return _cloneDuoLayout(_duoLayout);},` +
    `onLayoutChange:function(cb){if(typeof cb!=="function")return function(){};_duoLayoutCbs.push(cb);try{cb(_cloneDuoLayout(_duoLayout));}catch(_){}return function(){var idx=_duoLayoutCbs.indexOf(cb);if(idx>=0)_duoLayoutCbs.splice(idx,1);};},` +
    `setRailItems:function(items,opts){_postToParent({type:"3pace:duo:setRailItems",appId:A,items:Array.isArray(items)?items.slice(0,6):[],activeId:opts&&opts.activeId!=null?opts.activeId:undefined});},` +
    `clearRailItems:function(){_postToParent({type:"3pace:duo:clearRailItems",appId:A});},` +
    `onRailSelect:function(cb){if(typeof cb!=="function")return function(){};_duoSelectCbs.push(cb);return function(){var idx=_duoSelectCbs.indexOf(cb);if(idx>=0)_duoSelectCbs.splice(idx,1);};}` +
    `}` +
    `};`;
  const runtimeShim =
    `<base href="${normalizedBase}/">` +
    `<style data-3pace-scroll-lock>html,body{overscroll-behavior:none!important;}</style>` +
    `<script>(function(){var P=${safeBaseJson};var T=${safeTokenJson};if(typeof navigator!=="undefined"&&navigator.serviceWorker){try{if(typeof navigator.serviceWorker.getRegistrations==="function"){navigator.serviceWorker.getRegistrations().then(function(rs){rs.forEach(function(r){if(r&&r.scope&&r.scope.indexOf(P)!==-1){r.unregister();}});}).catch(function(){});}navigator.serviceWorker.register=function(){return Promise.resolve({scope:P+"/",active:null,installing:null,waiting:null,unregister:function(){return Promise.resolve(true);},update:function(){return Promise.resolve();},addEventListener:function(){},removeEventListener:function(){}});};}catch(_){}}function addTok(u){if(!T||typeof u!=="string")return u;var hi=u.indexOf("#");var b=hi>=0?u.slice(0,hi):u;var h=hi>=0?u.slice(hi):"";if(/[?&]token=/.test(b))return u;return b+(b.indexOf("?")>=0?"&":"?")+"token="+encodeURIComponent(T)+h;}function rw(u){if(typeof u!=="string"||!u)return u;var O=window.location&&window.location.origin;if(!O)return u;var B=(typeof document!=="undefined"&&document.baseURI)||(O+P+"/");var r;try{r=new URL(u,B);}catch(_){return u;}if((r.protocol!=="http:"&&r.protocol!=="https:")||r.origin!==O)return u;var p=r.pathname;if(!(p===P||p.indexOf(P+"/")===0)){if(p.indexOf("/api/mini-apps/")===0)return u;p=P+p;}return addTok(O+p+r.search+r.hash);}var origFetch=window.fetch;if(origFetch){window.fetch=function(input,init){if(typeof input==="string"){return origFetch.call(this,rw(input),init);}if((typeof URL!=="undefined"&&input instanceof URL)||(input&&typeof input==="object"&&typeof input.href==="string")){try{var parsedU=new URL(input.href,window.location.origin);if(parsedU.origin===window.location.origin&&parsedU.pathname.indexOf("/")===0){var nextU=rw(parsedU.pathname+parsedU.search+parsedU.hash);if(nextU!==parsedU.pathname+parsedU.search+parsedU.hash){return origFetch.call(this,new URL(nextU,window.location.origin),init);}}}catch(_){}}if(input&&typeof input==="object"&&typeof input.url==="string"){try{var parsed=new URL(input.url,window.location.origin);if(parsed.origin===window.location.origin&&parsed.pathname.indexOf("/")===0){var pPath=parsed.pathname;var nextPath=(pPath===P||pPath.indexOf(P+"/")===0)?pPath:(P+pPath);var nextRel=nextPath+parsed.search+parsed.hash;var nextUrl=addTok(nextRel);if(nextUrl!==parsed.pathname+parsed.search+parsed.hash){return origFetch.call(this,new Request(window.location.origin+nextUrl,input),init);}}}catch(_){}}return origFetch.call(this,input,init);};}var origOpen=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var args=Array.prototype.slice.call(arguments);if(typeof u==="string")args[1]=rw(u);return origOpen.apply(this,args);};if(window.EventSource){var OrigES=window.EventSource;window.EventSource=function(u,cfg){return new OrigES(rw(u),cfg);};window.EventSource.prototype=OrigES.prototype;}${sdkShim}})();</script>`;
  if (/<head(\s[^>]*)?>/i.test(rewritten)) {
    rewritten = rewritten.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${runtimeShim}`);
  } else {
    rewritten = `${runtimeShim}${rewritten}`;
  }
  return rewritten;
}

interface MiniAppCookieEntry {
  value: string;
  expiresAt?: number;
}

const miniAppProxyCookieJar = new Map<string, Map<string, MiniAppCookieEntry>>();

function parseCookieHeaderPairs(header: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const seg of header.split(";")) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (k) out.push([k, v]);
  }
  return out;
}

function mergeCookieHeaders(primary?: string, secondary?: string): string | undefined {
  const map = new Map<string, string>();
  if (secondary) {
    for (const [k, v] of parseCookieHeaderPairs(secondary)) {
      map.set(k, v);
    }
  }
  if (primary) {
    for (const [k, v] of parseCookieHeaderPairs(primary)) {
      map.set(k, v);
    }
  }
  if (map.size === 0) return undefined;
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function getJarCookiesForApp(appId: string): string {
  const jar = miniAppProxyCookieJar.get(appId);
  if (!jar || jar.size === 0) return "";
  const now = Date.now();
  const pairs: string[] = [];
  for (const [name, entry] of jar.entries()) {
    if (entry.expiresAt !== undefined && entry.expiresAt <= now) {
      jar.delete(name);
      continue;
    }
    pairs.push(`${name}=${entry.value}`);
  }
  return pairs.join("; ");
}

function recordJarCookiesForApp(appId: string, setCookieHeaders: string | string[] | undefined): void {
  if (!setCookieHeaders) return;
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  if (list.length === 0) return;
  let jar = miniAppProxyCookieJar.get(appId);
  if (!jar) {
    jar = new Map<string, MiniAppCookieEntry>();
    miniAppProxyCookieJar.set(appId, jar);
  }
  for (const raw of list) {
    const parts = String(raw || "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) continue;
    const eqIdx = parts[0]!.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = parts[0]!.slice(0, eqIdx).trim();
    const value = parts[0]!.slice(eqIdx + 1).trim();
    if (!name) continue;
    let expiresAt: number | undefined;
    let shouldDelete = false;
    for (let i = 1; i < parts.length; i += 1) {
      const attr = parts[i]!;
      const aEq = attr.indexOf("=");
      const k = (aEq > 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
      const v = aEq > 0 ? attr.slice(aEq + 1).trim() : "";
      if (k === "max-age" && v) {
        const secs = Number(v);
        if (Number.isFinite(secs)) {
          if (secs <= 0) shouldDelete = true;
          else expiresAt = Date.now() + secs * 1000;
        }
      } else if (k === "expires" && v) {
        const ts = Date.parse(v);
        if (Number.isFinite(ts)) {
          if (ts <= Date.now()) shouldDelete = true;
          else expiresAt = ts;
        }
      }
    }
    if (shouldDelete) {
      jar.delete(name);
    } else {
      jar.set(name, { value, ...(expiresAt !== undefined ? { expiresAt } : {}) });
    }
  }
}

export async function getMiniAppPartitionCookies(appId: string, upstreamUrl: string): Promise<string> {
  let bridgeCookies = "";
  const bridgeBase = (process.env.THREEPACE_ELECTRON_BRIDGE_URL || "").trim().replace(/\/+$/, "");
  if (bridgeBase) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      timer.unref?.();
      try {
        const resp = await fetch(`${bridgeBase}/miniapp-cookies/get`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ appId, url: upstreamUrl }),
          signal: controller.signal,
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            cookieHeader?: string;
            cookies?: Array<{ name?: string; value?: string }>;
          };
          if (typeof data.cookieHeader === "string" && data.cookieHeader.trim()) {
            bridgeCookies = data.cookieHeader.trim();
          } else if (Array.isArray(data.cookies)) {
            bridgeCookies = data.cookies
              .filter((c) => typeof c?.name === "string" && c.name.trim())
              .map((c) => `${c.name!.trim()}=${c.value ?? ""}`)
              .join("; ");
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Graceful no-op when Electron bridge is unavailable
    }
  }
  const jarCookies = getJarCookiesForApp(appId);
  return mergeCookieHeaders(jarCookies, bridgeCookies) ?? "";
}

export async function setMiniAppPartitionCookies(
  appId: string,
  upstreamUrl: string,
  setCookieHeaders: string | string[] | undefined,
): Promise<void> {
  if (!setCookieHeaders) return;
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  if (list.length === 0) return;
  recordJarCookiesForApp(appId, list);

  const bridgeBase = (process.env.THREEPACE_ELECTRON_BRIDGE_URL || "").trim().replace(/\/+$/, "");
  if (!bridgeBase) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    timer.unref?.();
    try {
      await fetch(`${bridgeBase}/miniapp-cookies/set`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId, url: upstreamUrl, setCookies: list }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Graceful no-op when Electron bridge is unavailable
  }
}

export async function handleMiniAppProxyRequest(
  store: ThreePaceStore,
  appId: string,
  subPath: string,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  options: {
    validQueryToken: string | null;
    validAuthToken: string | null;
    p2pSync?: P2pSyncCoordinator;
  },
): Promise<void> {
  const snap = store.getSnapshot();
  const app = snap.miniApps.find((a) => a.id === appId);
  if (!app) {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: `MiniApp not found: ${appId}` }));
    return;
  }

  const accessPolicy = app.accessPolicy ?? app.permissions?.accessPolicy ?? "normal";
  const reqMethod = (req.method || "GET").toUpperCase();
  const isReadOnlyMethod = reqMethod === "GET" || reqMethod === "HEAD" || reqMethod === "OPTIONS";
  const hasAutomationHeader = String(req.headers["x-3pace-automation"] ?? "").trim() === "1";

  if (accessPolicy === "readonly_locked" && !isReadOnlyMethod) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "MiniApp is locked to read-only mode" }));
    return;
  }

  if (accessPolicy === "automation_only" && (!isReadOnlyMethod || !hasAutomationHeader)) {
    const acceptHeader = String(req.headers.accept ?? "").toLowerCase();
    const wantsHtml = acceptHeader.includes("text/html") && !acceptHeader.includes("application/json");
    const errMsg = !isReadOnlyMethod
      ? "MiniApp is locked to automation-only mode (write requests are blocked)"
      : "MiniApp is locked to automation-only mode (interactive browser access requires x-3pace-automation: 1)";
    if (wantsHtml) {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>403 Access Locked</title></head>` +
          `<body style="font-family:system-ui,sans-serif;padding:32px;background:#0f172a;color:#e2e8f0">` +
          `<h2>403 · MiniApp 已锁定为仅自动化访问</h2><p>${escapeHtmlText(errMsg)}</p></body></html>`,
      );
    } else {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: errMsg, accessPolicy: "automation_only" }));
    }
    return;
  }

  let targetBaseUrl: URL;
  try {
    targetBaseUrl = new URL((app.url || "").trim());
  } catch {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "MiniApp does not have a valid http/https url" }));
    return;
  }
  if (targetBaseUrl.protocol !== "http:" && targetBaseUrl.protocol !== "https:") {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "MiniApp url must use http or https protocol" }));
    return;
  }

  const targetOrigin = targetBaseUrl.origin;
  const proxyBasePath = `/api/mini-apps/${encodeURIComponent(appId)}/proxy`;

  const effectivePath = !subPath || subPath === "/" ? (targetBaseUrl.pathname || "/") : subPath;
  const filteredParams = new URLSearchParams(url.searchParams);
  filteredParams.delete("token");
  if ((!subPath || subPath === "/") && targetBaseUrl.search) {
    for (const [k, v] of targetBaseUrl.searchParams.entries()) {
      if (!filteredParams.has(k)) {
        filteredParams.append(k, v);
      }
    }
  }
  const filteredQuery = filteredParams.toString();
  const upstreamPathAndQuery = `${effectivePath}${filteredQuery ? `?${filteredQuery}` : ""}`;

  // SSRF safety: ensure resolved URL remains strictly on the registered app.url origin
  let resolvedTarget: URL;
  try {
    resolvedTarget = new URL(upstreamPathAndQuery, targetOrigin);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Invalid proxy target path" }));
    return;
  }
  if (resolvedTarget.origin !== targetOrigin) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Proxy target origin mismatch" }));
    return;
  }

  let setCookieHeader: string | null = null;
  if (options.validQueryToken) {
    const forwardedProto = req.headers["x-forwarded-proto"];
    const isHttps =
      (typeof forwardedProto === "string" && forwardedProto.split(",")[0]?.trim().toLowerCase() === "https") ||
      Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    const cookieAttrs = [
      `${MINI_APP_PROXY_COOKIE_NAME}=${encodeURIComponent(options.validQueryToken)}`,
      "HttpOnly",
      "SameSite=Lax",
      `Path=${proxyBasePath}`,
    ];
    if (isHttps) cookieAttrs.push("Secure");
    setCookieHeader = cookieAttrs.join("; ");
  }

  const forwardHeaders: Record<string, string | string[]> = {};
  for (const [rawKey, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(key) || key === "host") continue;
    if (key === "cookie") {
      const rawCookie = Array.isArray(value) ? value.join("; ") : value;
      const cleanedCookie = stripCookieByName(rawCookie, MINI_APP_PROXY_COOKIE_NAME);
      if (cleanedCookie) forwardHeaders.cookie = cleanedCookie;
      continue;
    }
    if (key === "authorization" && options.validAuthToken) {
      const rawAuth = Array.isArray(value) ? value[0] ?? "" : value;
      const m = rawAuth.trim().match(/^Bearer\s+(.+)$/i);
      if (m?.[1]?.trim() === options.validAuthToken) {
        continue;
      }
    }
    forwardHeaders[key] = value;
  }
  forwardHeaders.host = targetBaseUrl.host;
  // Request uncompressed upstream payloads so HTML root-relative asset/API rewriting works cleanly
  forwardHeaders["accept-encoding"] = "identity";

  // Inject shared Mac Electron partition cookies + in-memory per-app cookie jar for web MiniApps
  const sharedPartitionCookies = await getMiniAppPartitionCookies(appId, resolvedTarget.toString());
  if (sharedPartitionCookies) {
    const existingCookie =
      typeof forwardHeaders.cookie === "string"
        ? forwardHeaders.cookie
        : Array.isArray(forwardHeaders.cookie)
          ? forwardHeaders.cookie.join("; ")
          : "";
    const mergedCookie = mergeCookieHeaders(existingCookie, sharedPartitionCookies);
    if (mergedCookie) {
      forwardHeaders.cookie = mergedCookie;
    }
  }

  const method = (req.method || "GET").toUpperCase();
  const transport = resolvedTarget.protocol === "https:" ? https : http;

  // Buffer request body for non-GET/HEAD requests so it can be replayed via P2P tunnel if local upstream refuses connection
  let bufferedReqBody: Buffer | null = null;
  if (method !== "GET" && method !== "HEAD") {
    const reqChunks: Buffer[] = [];
    let reqBytes = 0;
    const maxReqBytes = 15 * 1024 * 1024;
    await new Promise<void>((resolve) => {
      req.on("data", (chunk: Buffer | string) => {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        reqBytes += buf.byteLength;
        if (reqBytes <= maxReqBytes) reqChunks.push(buf);
      });
      req.on("end", () => resolve());
      req.on("error", () => resolve());
    });
    bufferedReqBody = Buffer.concat(reqChunks);
    forwardHeaders["content-length"] = String(bufferedReqBody.byteLength);
  }

  const acceptEncodingHeader = req.headers["accept-encoding"];
  const clientAcceptsGzip =
    typeof acceptEncodingHeader === "string" && /\bgzip\b/i.test(acceptEncodingHeader);
  const shouldCompressResponse = (status: number, contentType: string): boolean =>
    clientAcceptsGzip &&
    method !== "HEAD" &&
    status >= 200 &&
    status < 300 &&
    /\b(?:application\/json|application\/javascript|text\/|javascript)\b/i.test(contentType);

  const isCacheableStaticReq =
    (method === "GET" || method === "HEAD") && isCacheableMiniAppStaticAsset(effectivePath, filteredQuery);
  const staticCacheKey = `${appId}::${upstreamPathAndQuery}`;

  const sendP2pPayload = (
    status: number,
    outHeaders: Record<string, string | string[]>,
    rawBody: Buffer,
  ): void => {
    const rawContentType = String(outHeaders["content-type"] ?? "");
    const isHtmlResponse =
      status >= 200 &&
      status < 300 &&
      /\btext\/html\b/i.test(rawContentType) &&
      method !== "HEAD";

    if (isHtmlResponse) {
      const rewritten = rewriteMiniAppProxyHtml(
        rawBody.toString("utf8"),
        proxyBasePath,
        options.validAuthToken,
        appId,
      );
      const rawOutBuf = Buffer.from(rewritten, "utf8");
      delete outHeaders["content-encoding"];
      delete outHeaders["etag"];
      if (shouldCompressResponse(status, rawContentType) && rawOutBuf.byteLength >= 1024) {
        const gzBuf = zlib.gzipSync(rawOutBuf, { level: 4 });
        outHeaders["content-encoding"] = "gzip";
        outHeaders.vary = outHeaders.vary ? `${outHeaders.vary}, Accept-Encoding` : "Accept-Encoding";
        outHeaders["content-length"] = String(gzBuf.byteLength);
        res.writeHead(status, outHeaders);
        res.end(gzBuf);
      } else {
        outHeaders["content-length"] = String(rawOutBuf.byteLength);
        res.writeHead(status, outHeaders);
        res.end(rawOutBuf);
      }
      return;
    }

    if (isCacheableStaticReq && status >= 200 && status < 300) {
      outHeaders["cache-control"] = "public, max-age=300";
    }
    delete outHeaders["content-encoding"];
    if (shouldCompressResponse(status, rawContentType) && rawBody.byteLength >= 1024) {
      const gzBuf = zlib.gzipSync(rawBody, { level: 4 });
      delete outHeaders["etag"];
      outHeaders["content-encoding"] = "gzip";
      outHeaders.vary = outHeaders.vary ? `${outHeaders.vary}, Accept-Encoding` : "Accept-Encoding";
      outHeaders["content-length"] = String(gzBuf.byteLength);
      res.writeHead(status, outHeaders);
      res.end(gzBuf);
    } else {
      outHeaders["content-length"] = String(rawBody.byteLength);
      res.writeHead(status, outHeaders);
      res.end(method === "HEAD" ? undefined : rawBody);
    }
  };

  const tryServeViaP2pTunnel = async (): Promise<boolean> => {
    if (!options.p2pSync) return false;
    if (isCacheableStaticReq) {
      const cached = getCachedMiniAppStaticAsset(staticCacheKey);
      if (cached) {
        const cachedHeaders: Record<string, string | string[]> = { ...cached.headers };
        if (setCookieHeader) {
          cachedHeaders["set-cookie"] = setCookieHeader;
        }
        sendP2pPayload(cached.status, cachedHeaders, cached.body);
        return true;
      }
    }
    const flatHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(forwardHeaders)) {
      flatHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
    }
    try {
      const tunnelRes = await options.p2pSync.relayMiniAppProxyRequest(app, {
        method,
        subPath,
        query: filteredQuery,
        headers: flatHeaders,
        ...(bufferedReqBody && bufferedReqBody.length > 0
          ? { bodyBase64: bufferedReqBody.toString("base64") }
          : {}),
      });
      if (res.headersSent) return true;
      if (!tunnelRes.ok || typeof tunnelRes.bodyBase64 !== "string") {
        return false;
      }
      const status = tunnelRes.status ?? 200;
      const outHeaders = sanitizeProxyUpstreamHeaders(
        tunnelRes.headers ?? {},
        targetOrigin,
        proxyBasePath,
        setCookieHeader,
      );
      const rawBody = Buffer.from(tunnelRes.bodyBase64, "base64");
      if (isCacheableStaticReq && status >= 200 && status < 300) {
        const cacheableHeaders: Record<string, string | string[]> = { ...outHeaders };
        delete cacheableHeaders["set-cookie"];
        setCachedMiniAppStaticAsset(staticCacheKey, {
          status,
          headers: cacheableHeaders,
          body: rawBody,
          expiresAt: Date.now() + MINI_APP_STATIC_CACHE_TTL_MS,
        });
      }
      sendP2pPayload(status, outHeaders, rawBody);
      return true;
    } catch {
      return false;
    }
  };

  // For remote-owned loopback URL MiniApps (e.g. a teammate's http://127.0.0.1:18766/),
  // prefer the P2P tunnel to the app owner FIRST so we never accidentally hit an unrelated
  // or stale local service occupying the same port on the viewer's machine.
  const hostLower = resolvedTarget.hostname.toLowerCase();
  const isLoopbackTarget =
    hostLower === "127.0.0.1" || hostLower === "localhost" || hostLower === "::1" || hostLower === "[::1]";
  const appMeta = app as MiniAppItem & { ownerNodeId?: string | null; ownerFriendId?: string | null };
  const myRawNode =
    parsePeerCard(snap.me.irohNodeId || "").rawNodeId ||
    (snap.me.irohNodeId || "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
  const ownerRawNode =
    parsePeerCard(appMeta.ownerNodeId || "").rawNodeId ||
    (appMeta.ownerNodeId || "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
  const isRemoteOwnedMiniApp = Boolean(
    appMeta.ownerFriendId || (ownerRawNode && myRawNode && ownerRawNode !== myRawNode),
  );
  const isLargeStaticDataPath = effectivePath.startsWith("/data/") || subPath.startsWith("/data/");
  if (isLoopbackTarget && isRemoteOwnedMiniApp && options.p2pSync && !isLargeStaticDataPath) {
    const servedViaTunnel = await tryServeViaP2pTunnel();
    if (servedViaTunnel) {
      return;
    }
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    const proxyReq = transport.request(
      {
        protocol: resolvedTarget.protocol,
        hostname: resolvedTarget.hostname,
        port: resolvedTarget.port || (resolvedTarget.protocol === "https:" ? 443 : 80),
        method,
        path: `${resolvedTarget.pathname}${resolvedTarget.search}`,
        headers: forwardHeaders,
      },
      (proxyRes) => {
        const upstreamHeaders: IncomingHttpHeaders = proxyRes.headers;
        if (upstreamHeaders["set-cookie"]) {
          void setMiniAppPartitionCookies(appId, resolvedTarget.toString(), upstreamHeaders["set-cookie"]).catch(() => {});
        }
        const outHeaders = sanitizeProxyUpstreamHeaders(
          upstreamHeaders,
          targetOrigin,
          proxyBasePath,
          setCookieHeader,
        );

        const rawContentType = String(outHeaders["content-type"] ?? "");
        const isHtmlResponse =
          (proxyRes.statusCode ?? 200) >= 200 &&
          (proxyRes.statusCode ?? 200) < 300 &&
          /\btext\/html\b/i.test(rawContentType) &&
          method !== "HEAD";

        if (isHtmlResponse) {
          const chunks: Buffer[] = [];
          proxyRes.on("data", (chunk: Buffer | string) => {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
          });
          proxyRes.on("end", () => {
            try {
              const rawHtml = Buffer.concat(chunks).toString("utf8");
              const rewritten = rewriteMiniAppProxyHtml(rawHtml, proxyBasePath, options.validAuthToken, appId);
              const buf = Buffer.from(rewritten, "utf8");
              delete outHeaders["content-encoding"];
              delete outHeaders["etag"];
              outHeaders["content-length"] = String(buf.byteLength);
              res.writeHead(proxyRes.statusCode ?? 200, outHeaders);
              res.end(buf);
            } catch {
              if (!res.headersSent) {
                res.writeHead(proxyRes.statusCode ?? 200, outHeaders);
              }
              if (!res.writableEnded) res.end(Buffer.concat(chunks));
            }
            finish();
          });
          proxyRes.on("error", () => {
            if (!res.writableEnded) res.end();
            finish();
          });
          return;
        }

        const statusCode = proxyRes.statusCode ?? 200;
        if (shouldCompressResponse(statusCode, rawContentType) && !outHeaders["content-encoding"]) {
          delete outHeaders["content-length"];
          delete outHeaders["etag"];
          outHeaders["content-encoding"] = "gzip";
          outHeaders.vary = outHeaders.vary ? `${outHeaders.vary}, Accept-Encoding` : "Accept-Encoding";
          res.writeHead(statusCode, outHeaders);
          const gzip = zlib.createGzip({ level: 4 });
          proxyRes.pipe(gzip).pipe(res);
          res.on("finish", finish);
          gzip.on("error", () => {
            if (!res.writableEnded) res.end();
            finish();
          });
          proxyRes.on("error", () => {
            gzip.destroy();
            if (!res.writableEnded) res.end();
            finish();
          });
          return;
        }

        res.writeHead(statusCode, outHeaders);
        proxyRes.pipe(res);
        proxyRes.on("end", finish);
        proxyRes.on("error", () => {
          if (!res.writableEnded) res.end();
          finish();
        });
      },
    );

    proxyReq.on("error", (err: NodeJS.ErrnoException) => {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        finish();
        return;
      }

      const sendOfflineFallback = () => {
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          finish();
          return;
        }
        const code = err.code || "UPSTREAM_ERROR";
        const reason =
          code === "ECONNREFUSED"
            ? "ECONNREFUSED — 本地端口未监听"
            : `${code}: ${err.message}`;
        const html = buildMiniAppProxyOfflineHtml(app, options.validAuthToken, reason);
        const headers: Record<string, string | string[]> = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        };
        if (setCookieHeader) {
          headers["Set-Cookie"] = setCookieHeader;
        }
        res.writeHead(502, headers);
        res.end(html);
        finish();
      };

      if (
        err.code === "ECONNREFUSED" &&
        options.p2pSync &&
        (!(isLoopbackTarget && isRemoteOwnedMiniApp) || isLargeStaticDataPath)
      ) {
        void tryServeViaP2pTunnel()
          .then((served) => {
            if (!served) {
              sendOfflineFallback();
            } else {
              finish();
            }
          })
          .catch(() => {
            sendOfflineFallback();
          });
        return;
      }

      sendOfflineFallback();
    });

    res.on("close", () => {
      if (!res.writableEnded && !proxyReq.destroyed) {
        proxyReq.destroy();
      }
      finish();
    });

    if (method === "GET" || method === "HEAD") {
      proxyReq.end();
    } else if (bufferedReqBody && bufferedReqBody.length > 0) {
      proxyReq.write(bufferedReqBody);
      proxyReq.end();
    } else {
      proxyReq.end();
    }
  });
}

export function registerP2pAndMiniAppRoutes(
  app: RouteRegistrarLike | null | undefined,
  ctx: P2pMiniAppRouteContext,
): RegisteredP2pMiniAppRoutes {
  const sync = ctx.sync ?? getP2pSyncCoordinator(ctx.store, ctx.p2p);

  const onSyncStatus = async (): Promise<ExtRouteResult> => ({
    handled: true,
    status: 200,
    payload: { ok: true, ...sync.getP2pSyncStatus() },
  });

  const onMyCard = async (): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const p2pStatus = ctx.p2p?.getStatus();
    const rawNodeId = p2pStatus?.nodeId || snap.me.irohNodeId || "";
    const nodeId = rawNodeId
      ? rawNodeId.startsWith("iroh://")
        ? rawNodeId
        : `iroh://${rawNodeId}`
      : "iroh://local";
    const name = (snap.me.name || "").trim();
    const shareCard = p2pStatus?.shareCard || (name ? `${nodeId}?name=${encodeURIComponent(name)}` : nodeId);
    const friendQrUri = buildFriendQrUri({
      nodeId,
      name,
      shareCard,
    });
    const friendQrSvg = await QRCode.toString(friendQrUri, {
      type: "svg",
      margin: 1,
      width: 184,
      color: { dark: "#111111", light: "#ffffff" },
    });
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        online: Boolean(p2pStatus?.online),
        nodeId,
        shareCard,
        name,
        bio: snap.me.bio ?? "",
        avatarUrl: snap.me.avatarUrl ?? null,
        presence: snap.me.presence ?? "online",
        friendQrUri,
        friendQrSvg,
      },
    };
  };

  const onFriendsLookup = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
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
    if (!normalized.rawNodeId) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "Invalid friend card or QR URI" },
      };
    }
    const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
    const timeoutMs = typeof body.timeoutMs === "number" ? body.timeoutMs : undefined;
    const lookedUp = await sync.lookupPeerProfile(normalized.nodeCard, { peerUrl, timeoutMs });
    return {
      handled: true,
      status: 200,
      payload: {
        ...lookedUp,
        parsed: {
          isFriendQrUri: normalized.isFriendQrUri,
          nodeId: normalized.nodeId,
          shareCard: normalized.nodeCard,
          name: normalized.name,
          relayUrl: normalized.relayUrl,
          directAddrs: normalized.directAddrs,
        },
      },
    };
  };

  const onFriendsRequest = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const rawInput = String(
      body.uri ?? body.friendQrUri ?? body.card ?? body.nodeCard ?? body.irohNodeId ?? body.nodeId ?? body.shareCard ?? "",
    ).trim();
    const normalized = normalizeFriendInput(rawInput);
    if (!normalized.rawNodeId) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "Invalid friend card or QR URI" },
      };
    }

    const requestedName =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : normalized.name || `节点 ${normalized.rawNodeId.slice(0, 8)}`;
    const greeting =
      typeof body.greeting === "string" && body.greeting.trim()
        ? body.greeting.trim()
        : typeof body.note === "string" && body.note.trim()
          ? body.note.trim()
          : undefined;
    const avatarUrl =
      typeof body.avatarUrl === "string" && body.avatarUrl.trim() ? body.avatarUrl.trim() : null;
    const bio = typeof body.bio === "string" ? body.bio.trim() : undefined;

    const created = ctx.store.mutate("friend_created", (snap) => {
      const now = Date.now();
      const existing = snap.friends.find(
        (f) => parsePeerCard(f.irohNodeId).rawNodeId === normalized.rawNodeId,
      );
      if (existing) {
        const wasRemoved = existing.removedByPeer === true;
        existing.removedByPeer = false;
        existing.removedAt = undefined;
        if (wasRemoved || existing.status === "offline") {
          existing.status = "pending_out";
        }
        if (normalized.nodeCard.length > existing.irohNodeId.length) {
          existing.irohNodeId = normalized.nodeCard;
        }
        if (requestedName && (!existing.name || existing.name === "新联系人" || existing.name === "P2P 好友")) {
          existing.name = requestedName;
        }
        if (greeting) existing.note = greeting;
        if (avatarUrl) existing.avatarUrl = avatarUrl;
        if (bio) existing.bio = bio;
        let dm = snap.threads.find((t) => t.id === existing.dmThreadId);
        if (!dm) {
          dm = {
            id: existing.dmThreadId,
            kind: "friend_dm",
            targetId: existing.id,
            title: existing.name,
            subtitle: existing.note,
            pinned: false,
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "已重新发送好友申请",
            lastMessageAt: now,
          };
          snap.threads.push(dm);
        } else {
          dm.hidden = false;
          dm.title = existing.name;
        }
        snap.messagesByThread[existing.dmThreadId] ??= [];
        return { friend: existing, alreadyExists: true };
      }

      const id = makeShortId("fr");
      const dmThreadId = `thr_dm_${id}`;
      const friend: Friend = {
        id,
        name: requestedName,
        note: greeting ?? "",
        avatarUrl,
        ...(bio ? { bio } : {}),
        irohNodeId: normalized.nodeCard,
        status: "pending_out",
        dmThreadId,
        addedAt: now,
      };
      snap.friends.push(friend);
      snap.threads.push({
        id: dmThreadId,
        kind: "friend_dm",
        targetId: id,
        title: friend.name,
        subtitle: friend.note,
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "已发送好友申请",
        lastMessageAt: now,
      });
      snap.messagesByThread[dmThreadId] = [];
      return { friend, alreadyExists: false };
    });

    const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
    const p2pDelivery = await sync
      .sendFriendRequest(created.friend, { timeoutMs: 3_500, greeting, peerUrl })
      .catch((e) => ({ ok: false, error: String(e) }));

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        friend: created.friend,
        alreadyExists: created.alreadyExists,
        parsed: {
          isFriendQrUri: normalized.isFriendQrUri,
          nodeId: normalized.nodeId,
          shareCard: normalized.nodeCard,
          name: normalized.name,
        },
        p2pDelivery,
      },
    };
  };

  const onAvatarGet = async (botId: string, searchParams?: URLSearchParams): Promise<ExtRouteResult> => {
    const size = Number(searchParams?.get("size") ?? 96) || 96;
    const payload = sync.getBotAvatarPayload(botId, size);
    if (!payload) {
      return { handled: true, status: 404, payload: { ok: false, error: `Bot not found: ${botId}` } };
    }
    return { handled: true, status: 200, payload };
  };

  const onSyncPull = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const sinceTs = typeof body.sinceTs === "number" ? body.sinceTs : Number(body.sinceTs ?? 0) || 0;
    const threadIds = Array.isArray(body.threadIds) ? body.threadIds.map(String) : undefined;

    // Inbound NAT pull-sync request from a remote peer asking for our missed messages + bot profiles
    if (body.mode === "serve" || (typeof body.fromNodeId === "string" && !body.peerNodeId)) {
      const exported = sync.exportMissedSince(sinceTs, {
        fromNodeId: typeof body.fromNodeId === "string" ? body.fromNodeId : undefined,
        threadIds,
      });
      return { handled: true, status: 200, payload: exported };
    }

    // Local trigger to pull missed messages from a specific peer
    if (typeof body.peerNodeId === "string" && body.peerNodeId.trim()) {
      const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
      const pulled = await sync.pullMissedMessages(body.peerNodeId.trim(), body.sinceTs !== undefined ? sinceTs : undefined, {
        peerUrl,
        threadIds,
      });
      return { handled: true, status: 200, payload: pulled };
    }

    // Pull from all known peers
    const results = await sync.pullAllKnownPeers();
    return { handled: true, status: 200, payload: { ok: true, results } };
  };

  const onSyncEnvelope = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const envelope = (body.envelope ?? body) as Partial<P2pMessageEnvelope>;
    const result = sync.handleIncomingEnvelope(envelope);
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  };

  const onSyncReadReceipt = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingReadReceipt(body);
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  };

  const onSyncBotStatus = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingBotTurnStatus(body);
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  };

  const onP2pDebugBotRuntime = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteDebugRuntime(body);
    return { handled: true, status: result.status ?? (result.ok ? 200 : 400), payload: result };
  };

  const onP2pDebugBotStop = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteDebugStop(body);
    return { handled: true, status: result.status ?? (result.ok ? 200 : 400), payload: result };
  };

  const onP2pDebugExec = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = await sync.handleIncomingRemoteDebugExec(body);
    return { handled: true, status: result.status ?? (result.ok ? 200 : 400), payload: result };
  };

  const onP2pDebugProcesses = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteDebugProcesses(body);
    return { handled: true, status: result.status ?? (result.ok ? 200 : 400), payload: result };
  };

  const onP2pDebugServerLogs = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteDebugServerLogs(body);
    return { handled: true, status: result.status ?? (result.ok ? 200 : 400), payload: result };
  };

  const onP2pDebugBotReset = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteDebugBotReset(body);
    return { handled: true, status: result.status ?? (result.ok ? 200 : 400), payload: result };
  };

  const onSyncReconcile = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    // Inbound reconcile request from a remote peer
    if (body.mode === "serve" || (typeof body.fromNodeId === "string" && !body.peerNodeId)) {
      const bundle = sync.handleIncomingReconcile(body);
      return { handled: true, status: 200, payload: bundle };
    }

    // Local trigger to reconcile with a specific peer
    if (typeof body.peerNodeId === "string" && body.peerNodeId.trim()) {
      const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
      const sinceTs = typeof body.sinceTs === "number" ? body.sinceTs : undefined;
      const result = await sync.reconcileWithPeer(body.peerNodeId.trim(), {
        peerUrl,
        sinceTs,
      });
      return { handled: true, status: 200, payload: result };
    }

    // Local trigger to flush outbox & reconcile with all known peers
    const results = await sync.reconcileAllPeers();
    return { handled: true, status: 200, payload: { ok: true, results } };
  };

  const onCreateMiniApp = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const rawKind = body.kind === "html" ? "html" : "url";
    const rawAppKind =
      body.appKind === "web" || body.appKind === "ide" || body.appKind === "automation"
        ? (body.appKind as MiniAppKind)
        : undefined;
    const url = typeof body.url === "string" ? body.url.trim() : undefined;
    const htmlContent =
      typeof body.htmlContent === "string"
        ? body.htmlContent
        : typeof body.html === "string"
          ? body.html
          : undefined;
    const iconMode: MiniAppIconMode = body.iconMode === "preset" ? "preset" : "auto";
    const iconPreset = typeof body.iconPreset === "string" && body.iconPreset.trim() ? body.iconPreset.trim() : undefined;
    const cachedIconDataUrl =
      typeof body.cachedIconDataUrl === "string" && body.cachedIconDataUrl.startsWith("data:image/")
        ? body.cachedIconDataUrl
        : undefined;

    const permissions = normalizeMiniAppPermissions({
      permissions: body.permissions as MiniAppItem["permissions"],
      readDefaultAllow: typeof body.readDefaultAllow === "boolean" ? body.readDefaultAllow : undefined,
      writeRequiresConfirmCard:
        typeof body.writeRequiresConfirmCard === "boolean" ? body.writeRequiresConfirmCard : undefined,
    });

    const validAccessPolicy = (v: unknown): "normal" | "automation_only" | "readonly_locked" | undefined =>
      v === "normal" || v === "automation_only" || v === "readonly_locked" ? v : undefined;
    const resolvedAccessPolicy =
      validAccessPolicy(body.accessPolicy) ??
      validAccessPolicy((body.permissions as MiniAppItem["permissions"] | undefined)?.accessPolicy);
    if (resolvedAccessPolicy) {
      permissions.accessPolicy = resolvedAccessPolicy;
    }

    const threadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : undefined;
    const result = ctx.store.mutate("mini_app_created", (snap) => {
      let resolvedProjectId: string | null | undefined =
        typeof body.projectId === "string" || body.projectId === null
          ? body.projectId || null
          : undefined;
      if (!resolvedProjectId && threadId) {
        const linkedGroup = snap.groups.find((g) => g.threadId === threadId);
        if (linkedGroup?.projectId) {
          resolvedProjectId = linkedGroup.projectId;
        }
      }
      const sanitizeAccess = (raw: unknown): FileAccessLevel =>
        raw === "viewer" || raw === "maintainer" || raw === "admin" || raw === "read" || raw === "write"
          ? raw
          : normalizeFileAccessLevel(undefined);
      const rawAccessGrants = Array.isArray(body.accessGrants)
        ? body.accessGrants
            .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
            .map((g) => ({
              id: typeof g.id === "string" && g.id.trim() ? g.id.trim() : makeShortId("grant"),
              targetKind: (g.targetKind === "project" ? "project" : "friend") as "friend" | "project",
              targetId: String(g.targetId ?? "").trim(),
              targetName: String(g.targetName ?? g.targetId ?? "").trim(),
              access: sanitizeAccess(g.access),
            }))
            .filter((g) => g.targetId.length > 0)
        : [];
      const hasWorkspaceGrant = rawAccessGrants.some(
        (g) => g.targetKind === "project" || (g.targetKind as string) === "group",
      );
      const resolvedVisibility: "private" | "shared" =
        body.visibility === "shared"
          ? "shared"
          : body.visibility === "private"
            ? "private"
            : hasWorkspaceGrant
              ? "shared"
              : "private";
      const appItem: MiniAppItem = {
        id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : makeShortId("app"),
        name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : "新小程序",
        description: typeof body.description === "string" ? body.description.trim() : "",
        kind: rawKind,
        ...(url ? { url } : {}),
        ...(htmlContent !== undefined ? { htmlContent } : {}),
        ...(resolvedProjectId !== undefined ? { projectId: resolvedProjectId } : {}),
        appKind: inferMiniAppKind({ appKind: rawAppKind, kind: rawKind, url }),
        ...(typeof body.localPath === "string" && body.localPath.trim() ? { localPath: body.localPath.trim() } : {}),
        ...(typeof body.startCommand === "string" && body.startCommand.trim()
          ? { startCommand: body.startCommand.trim() }
          : {}),
        iconMode,
        ...(iconPreset ? { iconPreset } : {}),
        ...(cachedIconDataUrl ? { cachedIconDataUrl } : {}),
        permissions,
        ...(resolvedAccessPolicy ? { accessPolicy: resolvedAccessPolicy } : {}),
        automations: sanitizeAutomations(body.automations),
        readDefaultAllow: permissions.readDefaultAllow,
        writeRequiresConfirmCard: permissions.writeRequiresConfirm,
        sessionSignedIn: typeof body.sessionSignedIn === "boolean" ? body.sessionSignedIn : true,
        visibility: resolvedVisibility,
        accessGrants: rawAccessGrants,
        ownerName:
          typeof body.ownerName === "string" && body.ownerName.trim()
            ? body.ownerName.trim()
            : snap.me.name,
        ...(typeof body.sharedByName === "string" ? { sharedByName: body.sharedByName } : {}),
        ...(typeof body.sharedByFriendId === "string" ? { sharedByFriendId: body.sharedByFriendId } : {}),
        updatedAt: Date.now(),
      };
      (appItem as MiniAppItem & { ownerId?: string; ownerNodeId?: string | null }).ownerId = snap.me.id;
      (appItem as MiniAppItem & { ownerId?: string; ownerNodeId?: string | null }).ownerNodeId = snap.me.irohNodeId ?? null;
      snap.miniApps.push(appItem);
      return { ok: true, miniApp: appItem };
    });

    void sync.pushMiniAppUpdate(result.miniApp, { threadId }).catch(() => {});

    return { handled: true, status: 200, payload: result };
  };

  const onPatchMiniApp = async (appId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const existing = ctx.store.getSnapshot().miniApps.find((a) => a.id === appId);
    if (!existing) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }

    const result = ctx.store.mutate("mini_app_patched", (snap) => {
      const target = snap.miniApps.find((a) => a.id === appId);
      if (!target) return { ok: false, error: `MiniApp not found: ${appId}` };

      const prevUrl = target.url ?? "";
      const prevKind = target.kind;

      if (typeof body.name === "string" && body.name.trim()) target.name = body.name.trim();
      if (typeof body.description === "string") target.description = body.description.trim();
      if (body.kind === "url" || body.kind === "html") target.kind = body.kind;
      if (typeof body.url === "string") target.url = body.url.trim();
      if (typeof body.htmlContent === "string") {
        target.htmlContent = body.htmlContent;
      } else if (typeof body.html === "string") {
        target.htmlContent = body.html;
      }
      if (body.projectId === null || typeof body.projectId === "string") {
        target.projectId = body.projectId || null;
      }
      const explicitAppKind =
        body.appKind === "web" || body.appKind === "ide" || body.appKind === "automation"
          ? (body.appKind as MiniAppKind)
          : undefined;
      if (explicitAppKind) {
        target.appKind = explicitAppKind;
      }
      if (typeof body.localPath === "string") {
        target.localPath = body.localPath.trim() || undefined;
      }
      if (typeof body.startCommand === "string") {
        target.startCommand = body.startCommand.trim() || undefined;
      }
      if (body.iconMode === "auto" || body.iconMode === "preset") {
        target.iconMode = body.iconMode;
      }
      if (typeof body.iconPreset === "string") {
        target.iconPreset = body.iconPreset.trim() || undefined;
      }
      if (body.cachedIconDataUrl === null || body.cachedIconDataUrl === "") {
        delete target.cachedIconDataUrl;
      } else if (typeof body.cachedIconDataUrl === "string" && body.cachedIconDataUrl.startsWith("data:image/")) {
        target.cachedIconDataUrl = body.cachedIconDataUrl;
      } else if (typeof body.url === "string" && body.url.trim() !== prevUrl) {
        delete target.cachedIconDataUrl;
      }

      if (body.automations !== undefined) {
        target.automations = sanitizeAutomations(body.automations);
      }

      if (typeof body.sessionSignedIn === "boolean") {
        target.sessionSignedIn = body.sessionSignedIn;
      }
      if (body.visibility === "private" || body.visibility === "shared") {
        target.visibility = body.visibility;
      }
      const rawPolicyPatch =
        body.accessPolicy !== undefined
          ? body.accessPolicy
          : (body.permissions as MiniAppItem["permissions"] | undefined)?.accessPolicy;
      if (rawPolicyPatch === "normal" || rawPolicyPatch === "automation_only" || rawPolicyPatch === "readonly_locked") {
        target.accessPolicy = rawPolicyPatch;
        if (target.permissions) {
          target.permissions = { ...target.permissions, accessPolicy: rawPolicyPatch };
        }
      }
      if (Array.isArray(body.accessGrants)) {
        const sanitizeAccess = (raw: unknown): FileAccessLevel =>
          raw === "viewer" || raw === "maintainer" || raw === "admin" || raw === "read" || raw === "write"
            ? raw
            : normalizeFileAccessLevel(undefined);
        target.accessGrants = body.accessGrants
          .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
          .map((g) => ({
            id: typeof g.id === "string" && g.id.trim() ? g.id.trim() : makeShortId("grant"),
            targetKind: (g.targetKind === "project" ? "project" : "friend") as "friend" | "project",
            targetId: String(g.targetId ?? "").trim(),
            targetName: String(g.targetName ?? g.targetId ?? "").trim(),
            access: sanitizeAccess(g.access),
          }))
          .filter((g) => g.targetId.length > 0);
      }

      // Keep nested permissions and top-level legacy booleans in sync
      const incomingPerms =
        body.permissions && typeof body.permissions === "object"
          ? (body.permissions as Partial<NonNullable<MiniAppItem["permissions"]>>)
          : undefined;
      const mergedPerms = normalizeMiniAppPermissions({
        permissions: {
          ...normalizeMiniAppPermissions(target),
          ...(incomingPerms ?? {}),
          ...(typeof body.readDefaultAllow === "boolean" ? { readDefaultAllow: body.readDefaultAllow } : {}),
          ...(typeof body.writeRequiresConfirmCard === "boolean"
            ? { writeRequiresConfirm: body.writeRequiresConfirmCard }
            : {}),
        },
      });
      target.permissions = mergedPerms;
      target.readDefaultAllow = mergedPerms.readDefaultAllow;
      target.writeRequiresConfirmCard = mergedPerms.writeRequiresConfirm;

      if (!explicitAppKind && target.kind !== prevKind) {
        // Re-infer appKind cleanly when switching between URL and HTML modes without losing state
        target.appKind = inferMiniAppKind({ kind: target.kind, url: target.url });
      } else {
        target.appKind = inferMiniAppKind(target);
      }
      target.updatedAt = Date.now();
      return { ok: true, miniApp: target };
    });

    if (result.ok && result.miniApp) {
      const threadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : undefined;
      void sync.pushMiniAppUpdate(result.miniApp, { threadId }).catch(() => {});
    }

    return { handled: true, status: result.ok ? 200 : 404, payload: result };
  };

  const onShareMiniApp = async (appId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const preSnap = ctx.store.getSnapshot();
    const existing = preSnap.miniApps.find((a) => a.id === appId);
    if (!existing) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const prevAuthorizedFriendIds = resolveAuthorizedMiniAppFriendIds(preSnap, existing);
    const result = ctx.store.mutate("mini_app_shared", (snap) => {
      const target = snap.miniApps.find((a) => a.id === appId) as
        | (MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null })
        | undefined;
      if (!target) return { ok: false as const, status: 404, error: `MiniApp not found: ${appId}` };

      const normMyNode = (snap.me.irohNodeId ?? "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
      const normOwnerNode = (target.ownerNodeId ?? "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
      const isOwner =
        (!target.ownerFriendId || target.ownerFriendId === snap.me.id) &&
        (!target.ownerId || target.ownerId === snap.me.id || target.ownerId === "me") &&
        (!normOwnerNode || !normMyNode || normOwnerNode === normMyNode);
      if (!isOwner) {
        const hasAdminGrant = (target.accessGrants ?? []).some(
          (g) =>
            g.targetKind === "friend" &&
            canFileAccessManage(g.access) &&
            (g.targetId === snap.me.id ||
              g.targetId === "me" ||
              (Boolean(normMyNode) && g.targetId.replace(/^iroh:\/\//i, "").trim().toLowerCase() === normMyNode)),
        );
        if (!hasAdminGrant) {
          return { ok: false as const, status: 403, error: "仅小程序所有者或管理员 (admin) 可修改共享权限" };
        }
      }

      if (Array.isArray(body.accessGrants)) {
        const sanitizeAccess = (raw: unknown): FileAccessLevel =>
          raw === "viewer" || raw === "maintainer" || raw === "admin" || raw === "read" || raw === "write"
            ? raw
            : normalizeFileAccessLevel(undefined);
        target.accessGrants = body.accessGrants
          .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
          .map((g) => ({
            id: typeof g.id === "string" && g.id.trim() ? g.id.trim() : makeShortId("grant"),
            targetKind: (g.targetKind === "project" ? "project" : "friend") as "friend" | "project",
            targetId: String(g.targetId ?? "").trim(),
            targetName: String(g.targetName ?? g.targetId ?? "").trim(),
            access: sanitizeAccess(g.access),
          }))
          .filter((g) => g.targetId.length > 0);
      }
      if (body.visibility === "private" || body.visibility === "shared") {
        target.visibility = body.visibility;
      }
      const rawPolicyPatch =
        body.accessPolicy !== undefined
          ? body.accessPolicy
          : (body.permissions as MiniAppItem["permissions"] | undefined)?.accessPolicy;
      if (rawPolicyPatch === "normal" || rawPolicyPatch === "automation_only" || rawPolicyPatch === "readonly_locked") {
        target.accessPolicy = rawPolicyPatch;
        if (target.permissions) {
          target.permissions = { ...target.permissions, accessPolicy: rawPolicyPatch };
        }
      } else if (Array.isArray(body.accessGrants)) {
        const hasWorkspaceGrant = (target.accessGrants ?? []).some(
          (g) => g.targetKind === "project" || (g.targetKind as string) === "group",
        );
        if (hasWorkspaceGrant) {
          target.visibility = "shared";
        } else if ((target.accessGrants?.length ?? 0) === 0) {
          target.visibility = "private";
        }
      }
      if (!target.ownerName) target.ownerName = snap.me.name;
      target.updatedAt = Date.now();
      return { ok: true as const, status: 200, miniApp: structuredClone(target) };
    });
    if (result.ok && result.miniApp) {
      const postSnap = ctx.store.getSnapshot();
      const nextAuthorizedSet = new Set(resolveAuthorizedMiniAppFriendIds(postSnap, result.miniApp));
      const revokedFriendIds = prevAuthorizedFriendIds.filter((fid) => !nextAuthorizedSet.has(fid));
      const threadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : undefined;
      void sync.pushMiniAppUpdate(result.miniApp, { threadId }).catch(() => {});
      if (revokedFriendIds.length > 0) {
        void sync.pushMiniAppRevoke(result.miniApp.id, revokedFriendIds, result.miniApp.projectId ?? null).catch(() => {});
      }
    }
    return { handled: true, status: result.status ?? (result.ok ? 200 : 404), payload: result };
  };

  const onTransferMiniAppOwner = async (
    appId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const newOwnerFriendId =
      typeof body.newOwnerFriendId === "string" ? body.newOwnerFriendId.trim() : "";
    if (!newOwnerFriendId) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "newOwnerFriendId is required" },
      };
    }

    const result = ctx.store.mutate("mini_app_owner_transferred", (snap) => {
      const target = snap.miniApps.find((a) => a.id === appId) as
        | (MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null })
        | undefined;
      if (!target) {
        return { ok: false as const, status: 404, error: `MiniApp not found: ${appId}` };
      }

      const normMyNode = (snap.me.irohNodeId ?? "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
      const normOwnerNode = (target.ownerNodeId ?? "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
      const isCurrentOwner =
        (!target.ownerFriendId || target.ownerFriendId === snap.me.id) &&
        (!target.ownerId || target.ownerId === snap.me.id || target.ownerId === "me") &&
        (!normOwnerNode || !normMyNode || normOwnerNode === normMyNode);
      if (!isCurrentOwner) {
        return { ok: false as const, status: 403, error: "仅当前小程序所有者可转让所有权" };
      }

      const targetFriend = snap.friends.find((f) => f.id === newOwnerFriendId);
      if (!targetFriend) {
        return { ok: false as const, status: 404, error: `Target friend not found: ${newOwnerFriendId}` };
      }

      const targetNormNode = (targetFriend.irohNodeId ?? "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
      const prevGrants = Array.isArray(target.accessGrants) ? target.accessGrants : [];
      target.accessGrants = prevGrants.filter((g) => {
        if (g.targetKind !== "friend") return true;
        if (g.targetId === targetFriend.id) return false;
        const gNorm = g.targetId.replace(/^iroh:\/\//i, "").trim().toLowerCase();
        if (targetNormNode && gNorm === targetNormNode) return false;
        if (g.targetId === snap.me.id || g.targetId === "me") return false;
        if (normMyNode && gNorm === normMyNode) return false;
        return true;
      });
      target.accessGrants.push({
        id: makeShortId("grant"),
        targetKind: "friend",
        targetId: snap.me.id,
        targetName: snap.me.name || "我",
        access: "maintainer",
      });

      target.ownerId = targetFriend.id;
      target.ownerFriendId = targetFriend.id;
      target.ownerName = targetFriend.name;
      target.ownerNodeId = targetFriend.irohNodeId || null;
      target.sharedByName = targetFriend.name;
      target.sharedByFriendId = targetFriend.id;
      target.updatedAt = Date.now();
      return { ok: true as const, status: 200, miniApp: structuredClone(target) };
    });

    if (result.ok && result.miniApp) {
      void sync.pushMiniAppUpdate(result.miniApp).catch(() => {});
    }
    return { handled: true, status: result.status, payload: result };
  };

  const onDeleteMiniApp = async (appId: string): Promise<ExtRouteResult> => {
    const existing = ctx.store.getSnapshot().miniApps.find((a) => a.id === appId);
    if (!existing) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    ctx.store.mutate("mini_app_deleted", (snap) => {
      snap.miniApps = snap.miniApps.filter((a) => a.id !== appId);
    });
    return { handled: true, status: 200, payload: { ok: true, id: appId } };
  };

  const extractUrlFromLogs = (text: string): string | null => {
    const match = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[a-z0-9.-]+)(?::\d+)?(?:\/[^\s"']*)?/i);
    return match ? match[0] : null;
  };

  const onLaunchMiniApp = async (appId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const appItem = snap.miniApps.find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const localPath = typeof appItem.localPath === "string" ? appItem.localPath.trim() : "";
    const startCommand = typeof appItem.startCommand === "string" ? appItem.startCommand.trim() : "";
    if (!localPath || !startCommand) {
      return {
        handled: true,
        status: 403,
        payload: { ok: false, error: "仅本机拥有的本地 IDE 小程序（含 localPath 与 startCommand）支持启动" },
      };
    }
    const resolvedCwd = path.resolve(localPath);
    if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: `本地路径不存在或不是目录: ${localPath}` },
      };
    }

    const procId = `proc_miniapp_${appItem.id}`;
    const existingProc = snap.processes.find((p) => p.id === procId);
    if (existingProc && existingProc.status === "running" && body.restart !== true) {
      const detectedUrl = appItem.url || extractUrlFromLogs(existingProc.logs.join("\n"));
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          appId: appItem.id,
          processId: existingProc.id,
          status: existingProc.status,
          pid: existingProc.pid ?? null,
          url: detectedUrl ?? null,
          alreadyRunning: true,
          process: existingProc,
        },
      };
    }

    try {
      const execRes = await execRealProcessCommand(ctx.store, {
        processId: procId,
        command: startCommand,
        cwd: resolvedCwd,
        title: `MiniApp: ${appItem.name}`,
      });
      const detectedUrl =
        appItem.url ||
        extractUrlFromLogs(execRes.output || "") ||
        extractUrlFromLogs((execRes.process.logs ?? []).join("\n"));
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          appId: appItem.id,
          processId: execRes.process.id,
          status: execRes.process.status,
          pid: execRes.process.pid ?? null,
          url: detectedUrl ?? null,
          output: execRes.output,
          process: execRes.process,
        },
      };
    } catch (err) {
      return {
        handled: true,
        status: 500,
        payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
      };
    }
  };

  const onStopMiniApp = async (appId: string): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const appItem = snap.miniApps.find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const localPath = typeof appItem.localPath === "string" ? appItem.localPath.trim() : "";
    const startCommand = typeof appItem.startCommand === "string" ? appItem.startCommand.trim() : "";
    const procId = `proc_miniapp_${appItem.id}`;
    const existingProc = snap.processes.find((p) => p.id === procId);
    if (!localPath && !startCommand && !existingProc) {
      return {
        handled: true,
        status: 403,
        payload: { ok: false, error: "仅本机拥有的本地 IDE 小程序支持停止进程" },
      };
    }
    if (!existingProc) {
      return {
        handled: true,
        status: 200,
        payload: { ok: true, appId: appItem.id, processId: procId, status: "stopped", alreadyStopped: true },
      };
    }
    const stopped = await controlRealProcess(ctx.store, procId, "stop");
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        appId: appItem.id,
        processId: procId,
        status: stopped.process.status,
        process: stopped.process,
      },
    };
  };

  const onGetMiniAppFavicon = async (appId: string, searchParams?: URLSearchParams): Promise<ExtRouteResult> => {
    const appItem = ctx.store.getSnapshot().miniApps.find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const forceRefresh = searchParams?.get("refresh") === "1" || searchParams?.get("refresh") === "true";
    if (!forceRefresh && appItem.cachedIconDataUrl) {
      return { handled: true, status: 200, payload: { ok: true, dataUrl: appItem.cachedIconDataUrl, cached: true } };
    }
    if (!appItem.url) {
      return { handled: true, status: 200, payload: { ok: false } };
    }

    const fetched = await fetchRealFaviconDataUrl(appItem.url);
    if (fetched.ok && fetched.dataUrl) {
      ctx.store.mutate("mini_app_favicon_cached", (snap) => {
        const target = snap.miniApps.find((a) => a.id === appId);
        if (target) {
          target.cachedIconDataUrl = fetched.dataUrl;
          target.updatedAt = Date.now();
        }
      });
      return { handled: true, status: 200, payload: { ok: true, dataUrl: fetched.dataUrl, cached: false } };
    }
    return { handled: true, status: 200, payload: { ok: false } };
  };

  const onResolveMiniAppFavicon = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    const miniAppId = typeof body.miniAppId === "string" ? body.miniAppId.trim() : "";
    if (!rawUrl) {
      return { handled: true, status: 200, payload: { ok: false } };
    }

    const fetched = await fetchRealFaviconDataUrl(rawUrl);
    if (fetched.ok && fetched.dataUrl && miniAppId) {
      ctx.store.mutate("mini_app_favicon_cached", (snap) => {
        const target = snap.miniApps.find((a) => a.id === miniAppId);
        if (target) {
          target.cachedIconDataUrl = fetched.dataUrl;
          target.updatedAt = Date.now();
        }
      });
    }
    return { handled: true, status: 200, payload: fetched };
  };

  const onRunMiniAppAutomation = async (appId: string, autoId: string): Promise<ExtRouteResult> => {
    const snapBefore = ctx.store.getSnapshot();
    const foundApp = snapBefore.miniApps.find((a) => a.id === appId);
    if (!foundApp) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const foundAuto = (foundApp.automations ?? []).find((a) => a.id === autoId);
    if (!foundAuto) {
      return { handled: true, status: 404, payload: { ok: false, error: `Automation not found: ${autoId}` } };
    }

    const now = Date.now();
    const promptPreview = foundAuto.prompt.trim().slice(0, 80);
    const timeLabel = new Date(now).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const summary = promptPreview
      ? `${timeLabel} 已触发执行：${promptPreview}${foundAuto.prompt.trim().length > 80 ? "…" : ""}`
      : `${timeLabel} 已完成「${foundAuto.name}」执行检查。`;

    const result = ctx.store.mutate("mini_app_automation_ran", (snap, helpers) => {
      const appTarget = snap.miniApps.find((a) => a.id === appId);
      const autoTarget = appTarget?.automations?.find((a) => a.id === autoId);
      if (!appTarget || !autoTarget) {
        return { ok: false, error: "MiniApp or automation disappeared" };
      }

      autoTarget.lastRunAt = now;
      autoTarget.lastStatus = "ok";
      autoTarget.lastSummary = summary;
      appTarget.updatedAt = now;

      let postedMessage: Message | undefined;
      if (autoTarget.targetThreadId) {
        const thread = snap.threads.find((t) => t.id === autoTarget.targetThreadId);
        if (thread) {
          const leadBot =
            snap.bots.find((b) => b.id === snap.me.assistantBotId) ?? snap.bots[0];
          const msg: Message = {
            id: makeShortId("msg"),
            threadId: thread.id,
            role: leadBot ? "bot" : "system",
            ...(leadBot ? { senderBotId: leadBot.id, senderName: leadBot.name } : {}),
            kind: "text",
            text: `小程序自动化 · **${appTarget.name} / ${autoTarget.name}**\n${summary}`,
            createdAt: now,
          };
          (snap.messagesByThread[thread.id] ??= []).push(msg);
          thread.hidden = false;
          thread.lastMessagePreview = `小程序自动化 · ${appTarget.name} / ${autoTarget.name}`;
          thread.lastMessageAt = now;
          helpers.emitMessage(msg);
          postedMessage = msg;
        }
      }

      return {
        ok: true,
        miniApp: appTarget,
        automation: autoTarget,
        summary,
        ...(postedMessage ? { message: postedMessage } : {}),
      };
    });

    return { handled: true, status: result.ok ? 200 : 404, payload: result };
  };

  const onMiniAppDomCommand = async (miniAppId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const action = normalizeDomAction(body.action ?? body.tool);
    const result = await invokeMiniAppDomToolAsync(ctx.store, {
      miniAppId,
      appName: typeof body.appName === "string" ? body.appName : undefined,
      action,
      selector: typeof body.selector === "string" ? body.selector : undefined,
      text: typeof body.text === "string" ? body.text : undefined,
      url: typeof body.url === "string" ? body.url : undefined,
      script: typeof body.script === "string" ? body.script : undefined,
      label: typeof body.label === "string" ? body.label : undefined,
      botId: typeof body.botId === "string" ? body.botId : undefined,
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      approvedCardId: typeof body.approvedCardId === "string" ? body.approvedCardId : undefined,
      timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
    });
    // CRITICAL POLICY: Never return 403 for read-only DOM inspection or ActionCard-gated mutations
    const status = result.code === "MINI_APP_NOT_FOUND" ? 404 : 200;
    return { handled: true, status, payload: result };
  };

  const onMiniAppDomResult = async (miniAppId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const requestId = String(body.requestId ?? "").trim();
    if (!requestId) {
      return { handled: true, status: 400, payload: { ok: false, error: "Missing requestId" } };
    }
    const res = resolveMiniAppDomResult(miniAppId, {
      requestId,
      ok: body.ok !== false,
      result: body.result,
      error: typeof body.error === "string" ? body.error : undefined,
    });
    return { handled: true, status: 200, payload: res };
  };

  const onListPlans = async (): Promise<ExtRouteResult> => {
    const plans = listPlans(ctx.store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, plans } };
  };

  const onCreatePlan = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) {
      return { handled: true, status: 400, payload: { ok: false, error: "Plan title is required" } };
    }
    const plan = createPlan(ctx.store.dataDir, {
      title,
      note: typeof body.note === "string" ? body.note : undefined,
      dueAt:
        body.dueAt === null || body.dueAt === undefined
          ? null
          : typeof body.dueAt === "number"
            ? body.dueAt
            : Number(body.dueAt),
      remindBeforeMin:
        body.remindBeforeMin === null || body.remindBeforeMin === undefined || body.remindBeforeMin === ""
          ? null
          : typeof body.remindBeforeMin === "number"
            ? body.remindBeforeMin
            : Number(body.remindBeforeMin),
      repeatRule: typeof body.repeatRule === "string" ? (body.repeatRule as PlanRepeatRule) : undefined,
      priority: typeof body.priority === "string" ? (body.priority as PlanPriority) : undefined,
      status: typeof body.status === "string" ? (body.status as PlanStatus) : undefined,
      linkedBotId:
        typeof body.linkedBotId === "string" ? body.linkedBotId : body.linkedBotId === null ? null : undefined,
      linkedThreadId:
        typeof body.linkedThreadId === "string"
          ? body.linkedThreadId
          : body.linkedThreadId === null
            ? null
            : undefined,
    });
    return { handled: true, status: 200, payload: { ok: true, plan } };
  };

  const onPatchPlan = async (planId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const patch: Parameters<typeof updatePlan>[2] = {};
    if (typeof body.title === "string") patch.title = body.title;
    if (body.note === null || typeof body.note === "string") patch.note = body.note;
    if (body.dueAt === null || typeof body.dueAt === "number" || typeof body.dueAt === "string") {
      patch.dueAt = body.dueAt === null || body.dueAt === "" ? null : Number(body.dueAt);
    }
    if (body.remindBeforeMin === null || typeof body.remindBeforeMin === "number" || typeof body.remindBeforeMin === "string") {
      patch.remindBeforeMin =
        body.remindBeforeMin === null || body.remindBeforeMin === "" ? null : Number(body.remindBeforeMin);
    }
    if (body.lastRemindedAt === null || typeof body.lastRemindedAt === "number") {
      patch.lastRemindedAt = body.lastRemindedAt;
    }
    if (typeof body.repeatRule === "string") patch.repeatRule = body.repeatRule as PlanRepeatRule;
    if (typeof body.priority === "string") patch.priority = body.priority as PlanPriority;
    if (typeof body.status === "string") patch.status = body.status as PlanStatus;
    if (body.linkedBotId === null || typeof body.linkedBotId === "string") {
      patch.linkedBotId = body.linkedBotId;
    }
    if (body.linkedThreadId === null || typeof body.linkedThreadId === "string") {
      patch.linkedThreadId = body.linkedThreadId;
    }
    if (body.completedAt === null || typeof body.completedAt === "number") {
      patch.completedAt = body.completedAt;
    }

    const plan = updatePlan(ctx.store.dataDir, planId, patch);
    if (!plan) {
      return { handled: true, status: 404, payload: { ok: false, error: `Plan not found: ${planId}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, plan } };
  };

  const onDeletePlan = async (planId: string): Promise<ExtRouteResult> => {
    const deleted = deletePlan(ctx.store.dataDir, planId);
    if (!deleted) {
      return { handled: true, status: 404, payload: { ok: false, error: `Plan not found: ${planId}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, deletedId: planId } };
  };

  const onDispatchPlan = async (planId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const plan = getPlan(ctx.store.dataDir, planId);
    if (!plan) {
      return { handled: true, status: 404, payload: { ok: false, error: `Plan not found: ${planId}` } };
    }

    const snap = ctx.store.getSnapshot();
    const explicitBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : null;
    const requestedBotId = explicitBotId ?? plan.linkedBotId ?? snap.me.assistantBotId ?? null;
    const targetBot =
      (requestedBotId ? snap.bots.find((b) => b.id === requestedBotId) : undefined) ??
      (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : undefined) ??
      snap.bots.find((b) => !b.isRemoteFriendBot) ??
      snap.bots[0];

    const explicitThreadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
    const canReuseLinkedThread =
      Boolean(plan.linkedThreadId) &&
      (!explicitBotId || explicitBotId === plan.linkedBotId) &&
      snap.threads.some((t) => t.id === plan.linkedThreadId);

    const resolvedThread =
      (explicitThreadId ? snap.threads.find((t) => t.id === explicitThreadId) : undefined) ??
      (canReuseLinkedThread ? snap.threads.find((t) => t.id === plan.linkedThreadId) : undefined) ??
      (targetBot?.dmThreadId ? snap.threads.find((t) => t.id === targetBot.dmThreadId) : undefined) ??
      (targetBot ? snap.threads.find((t) => t.kind === "bot_dm" && t.targetId === targetBot.id) : undefined);

    if (!resolvedThread) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: "No target bot thread available for plan dispatch" },
      };
    }

    const priorityLabel = plan.priority === "high" ? "高" : plan.priority === "low" ? "低" : "普通";
    const lines: string[] = [`请帮我执行这项计划：「${plan.title}」`];
    if (plan.note) lines.push(`备注：${plan.note}`);
    if (plan.dueAt) {
      const dueStr = new Date(plan.dueAt).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      lines.push(`截止时间：${dueStr}`);
    }
    lines.push(`优先级：${priorityLabel}`);

    const posted = postThreadMessage(ctx.store, resolvedThread.id, {
      text: lines.join("\n"),
      ...(targetBot ? { targetBotId: targetBot.id } : {}),
    });

    const updatedPlan = updatePlan(ctx.store.dataDir, plan.id, {
      linkedBotId: targetBot?.id ?? plan.linkedBotId ?? null,
      linkedThreadId: resolvedThread.id,
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        threadId: resolvedThread.id,
        messageId: posted.message.id,
        botId: targetBot?.id ?? null,
        plan: updatedPlan ?? plan,
      },
    };
  };

  const onDeleteRoutine = async (routineId: string): Promise<ExtRouteResult> => {
    const existing = ctx.store.getSnapshot().routines.find((r) => r.id === routineId);
    if (!existing) {
      return { handled: true, status: 404, payload: { ok: false, error: `Routine not found: ${routineId}` } };
    }
    ctx.store.mutate("routine_deleted", (snap) => {
      snap.routines = snap.routines.filter((r) => r.id !== routineId);
    });
    return { handled: true, status: 200, payload: { ok: true, deletedId: routineId } };
  };

  const onAttachmentBlobGet = async (searchParams?: URLSearchParams): Promise<ExtRouteResult> => {
    const attachmentId = searchParams?.get("attachmentId")?.trim() ?? "";
    const fromNodeId = searchParams?.get("fromNodeId")?.trim() ?? "";
    const out = sync.handleIncomingAttachmentBlobRequest({ attachmentId, fromNodeId });
    const status = out.ok ? 200 : out.error?.toLowerCase().includes("unauthorized") ? 403 : out.error?.includes("not found") ? 404 : 400;
    return { handled: true, status, payload: out };
  };

  const onAttachmentBlobPost = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const out = sync.handleIncomingAttachmentBlobRequest(body);
    const status = out.ok ? 200 : out.error?.toLowerCase().includes("unauthorized") ? 403 : out.error?.includes("not found") ? 404 : 400;
    return { handled: true, status, payload: out };
  };

  const onAttachmentSync = async (attId: string, body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const peerNodeId = typeof body.peerNodeId === "string" && body.peerNodeId.trim() ? body.peerNodeId.trim() : undefined;
    const peerUrl = typeof body.peerUrl === "string" && body.peerUrl.trim() ? body.peerUrl.trim() : undefined;
    const timeoutMs = typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? body.timeoutMs : undefined;
    const out = await sync.syncAttachmentById(attId, { peerNodeId, peerUrl, timeoutMs });
    return { handled: true, status: out.ok ? 200 : 404, payload: out };
  };

  const onSyncMiniApp = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const out = sync.handleIncomingMiniAppSync(body);
    const status = out.ok ? 200 : out.error?.includes("Rejected") ? 403 : 400;
    return { handled: true, status, payload: out };
  };

  const onSyncMiniAppState = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const out = sync.handleIncomingMiniAppStateSync(body);
    const status = out.ok
      ? 200
      : out.error?.includes("Rejected")
        ? 403
        : out.error?.includes("not found")
          ? 404
          : 400;
    return { handled: true, status, payload: out };
  };

  const onGetMiniAppContext = async (appId: string): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const appItem = snap.miniApps.find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const project = appItem.projectId
      ? snap.projects.find((p) => p.id === appItem.projectId) ?? null
      : null;
    const role = resolveTeamMemberRole(project, "me", snap.me.irohNodeId, snap.friends);
    const canWrite =
      !project ||
      role === "owner" ||
      role === "admin" ||
      project.contentPolicy?.allowMemberMiniAppWrite !== false;

    const members: Array<{
      id: string;
      name: string;
      irohNodeId: string;
      role: ReturnType<typeof resolveTeamMemberRole>;
      isMe?: boolean;
    }> = [
      {
        id: snap.me.id,
        name: snap.me.name,
        irohNodeId: snap.me.irohNodeId,
        role,
        isMe: true,
      },
    ];
    if (project) {
      const seenFriendIds = new Set<string>();
      for (const fid of project.memberFriendIds) {
        if (seenFriendIds.has(fid)) continue;
        seenFriendIds.add(fid);
        const friend = snap.friends.find((f) => f.id === fid);
        if (!friend || friend.removedByPeer) continue;
        members.push({
          id: friend.id,
          name: friend.name,
          irohNodeId: friend.irohNodeId,
          role: resolveTeamMemberRole(project, friend.id, snap.me.irohNodeId, snap.friends),
        });
      }
    }

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        app: {
          id: appItem.id,
          name: appItem.name,
          description: appItem.description,
          projectId: appItem.projectId ?? null,
          permissions: appItem.permissions ?? normalizeMiniAppPermissions(appItem),
        },
        me: {
          id: snap.me.id,
          name: snap.me.name,
          irohNodeId: snap.me.irohNodeId,
        },
        role,
        canWrite,
        project: project
          ? {
              id: project.id,
              name: project.name,
              description: project.description,
              ownerNodeId: project.ownerNodeId ?? null,
              contentPolicy: project.contentPolicy ?? null,
            }
          : null,
        members,
      },
    };
  };

  const MINIAPP_USER_SETTINGS_KV_KEY = "miniapp_user_settings";

  const resolveMyRawNodeIdForSettings = (snap: ReturnType<ThreePaceStore["getSnapshot"]>): string => {
    const parsed = parsePeerCard(snap.me.irohNodeId || "");
    if (parsed.rawNodeId) return parsed.rawNodeId;
    const cleaned = (snap.me.irohNodeId || "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
    return cleaned || snap.me.id;
  };

  const onGetMiniAppSdkContext = async (appId: string): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const appItem = snap.miniApps.find((a) => a.id === appId) as
      | (MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null })
      | undefined;
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const myRawNodeId = resolveMyRawNodeIdForSettings(snap);
    const ownerRawNodeId =
      parsePeerCard(appItem.ownerNodeId || "").rawNodeId ||
      (appItem.ownerNodeId || "").replace(/^iroh:\/\//i, "").trim().toLowerCase();
    const isOwner =
      (!appItem.ownerFriendId || appItem.ownerFriendId === snap.me.id) &&
      (!appItem.ownerId || appItem.ownerId === snap.me.id || appItem.ownerId === "me") &&
      (!ownerRawNodeId || !myRawNodeId || ownerRawNodeId === myRawNodeId);

    let accessRole: "owner" | "maintainer" | "viewer" = isOwner ? "owner" : "viewer";
    if (!isOwner) {
      const grants = appItem.accessGrants ?? [];
      const matchingGrant = grants.find((g) => {
        if (g.targetKind !== "friend") return false;
        if (g.targetId === snap.me.id || g.targetId === "me") return true;
        const grantRaw =
          parsePeerCard(g.targetId).rawNodeId || g.targetId.replace(/^iroh:\/\//i, "").trim().toLowerCase();
        return Boolean(myRawNodeId && grantRaw === myRawNodeId);
      });
      if (matchingGrant) {
        accessRole = canFileAccessWrite(matchingGrant.access) ? "maintainer" : "viewer";
      } else if (appItem.projectId) {
        const project = snap.projects.find((p) => p.id === appItem.projectId) ?? null;
        if (project) {
          const teamRole = resolveTeamMemberRole(project, "me", snap.me.irohNodeId, snap.friends);
          if (teamRole === "owner" || teamRole === "admin" || project.contentPolicy?.allowMemberMiniAppWrite !== false) {
            accessRole = "maintainer";
          }
        }
      }
    }

    const allSettings =
      ctx.store.getKv<Record<string, Record<string, unknown>>>(MINIAPP_USER_SETTINGS_KV_KEY) ?? {};
    const settingsKey = `${appId}::${myRawNodeId}`;
    const userSettings =
      allSettings[settingsKey] && typeof allSettings[settingsKey] === "object" && !Array.isArray(allSettings[settingsKey])
        ? structuredClone(allSettings[settingsKey]!)
        : {};

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        user: {
          nodeId: snap.me.irohNodeId,
          name: snap.me.name,
          avatarUrl: snap.me.avatarUrl ?? null,
          isOwner,
          role: accessRole,
        },
        app: {
          id: appItem.id,
          name: appItem.name,
          projectId: appItem.projectId ?? null,
        },
        sharedState: structuredClone(appItem.stateData ?? {}),
        userSettings,
      },
    };
  };

  const onGetMiniAppUserSettings = async (appId: string): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const appItem = snap.miniApps.find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const myRawNodeId = resolveMyRawNodeIdForSettings(snap);
    const allSettings =
      ctx.store.getKv<Record<string, Record<string, unknown>>>(MINIAPP_USER_SETTINGS_KV_KEY) ?? {};
    const settingsKey = `${appId}::${myRawNodeId}`;
    const settings =
      allSettings[settingsKey] && typeof allSettings[settingsKey] === "object" && !Array.isArray(allSettings[settingsKey])
        ? structuredClone(allSettings[settingsKey]!)
        : {};
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        settings,
      },
    };
  };

  const onPatchMiniAppUserSettings = async (
    appId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const appItem = snap.miniApps.find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { handled: true, status: 400, payload: { ok: false, error: "Invalid user settings patch payload" } };
    }
    const myRawNodeId = resolveMyRawNodeIdForSettings(snap);
    const settingsKey = `${appId}::${myRawNodeId}`;
    const allSettings =
      ctx.store.getKv<Record<string, Record<string, unknown>>>(MINIAPP_USER_SETTINGS_KV_KEY) ?? {};
    const prev =
      allSettings[settingsKey] && typeof allSettings[settingsKey] === "object" && !Array.isArray(allSettings[settingsKey])
        ? structuredClone(allSettings[settingsKey]!)
        : {};
    const next: Record<string, unknown> = { ...prev };
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined) {
        delete next[k];
      } else {
        next[k] = structuredClone(v);
      }
    }
    ctx.store.setKv(MINIAPP_USER_SETTINGS_KV_KEY, {
      ...allSettings,
      [settingsKey]: next,
    });
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        settings: structuredClone(next),
      },
    };
  };

  const onGetMiniApp = async (
    appId: string,
    reqContext?: RouteRequestContext,
  ): Promise<ExtRouteResult> => {
    if (!appId || appId === "sdk.js") {
      return { handled: false };
    }
    const snap = ctx.store.getSnapshotReadOnly();
    if (reqContext) {
      const actor = resolveRequestActor(snap, reqContext.req, reqContext.url, reqContext.remoteAccessCfg);
      if (actor.untrusted) {
        return {
          handled: true,
          status: 403,
          payload: { ok: false, error: "Forbidden" },
        };
      }
    }
    const appItem = (snap.miniApps ?? []).find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    return {
      handled: true,
      status: 200,
      payload: { ok: true, app: structuredClone(appItem) },
    };
  };

  const onGetMiniAppState = async (appId: string): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const appItem = snap.miniApps.find((a) => a.id === appId);
    if (!appItem) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        appId: appItem.id,
        stateData: appItem.stateData ?? {},
        stateUpdatedAt: appItem.stateUpdatedAt ?? 0,
      },
    };
  };

  const onPatchMiniAppState = async (
    appId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const existing = snap.miniApps.find((a) => a.id === appId);
    if (!existing) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }
    const project = existing.projectId
      ? snap.projects.find((p) => p.id === existing.projectId) ?? null
      : null;
    const role = resolveTeamMemberRole(project, "me", snap.me.irohNodeId, snap.friends);
    const canWrite =
      !project ||
      role === "owner" ||
      role === "admin" ||
      project.contentPolicy?.allowMemberMiniAppWrite !== false;
    if (!canWrite) {
      return {
        handled: true,
        status: 403,
        payload: { ok: false, error: "Forbidden: MiniApp state write is disallowed by project content policy" },
      };
    }

    const updated = ctx.store.mutate("miniapp_state_updated", (draft) => {
      const target = draft.miniApps.find((a) => a.id === appId);
      if (!target) return null;
      let nextState: Record<string, unknown>;
      if (body.replace && typeof body.replace === "object" && !Array.isArray(body.replace)) {
        nextState = structuredClone(body.replace as Record<string, unknown>);
      } else {
        nextState = structuredClone(target.stateData ?? {});
      }
      if (body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)) {
        for (const [k, v] of Object.entries(body.patch as Record<string, unknown>)) {
          if (v === undefined) {
            delete nextState[k];
          } else {
            nextState[k] = structuredClone(v);
          }
        }
      }
      if (Array.isArray(body.deleteKeys)) {
        for (const rawKey of body.deleteKeys) {
          if (typeof rawKey === "string") {
            delete nextState[rawKey];
          }
        }
      }
      const now = Date.now();
      target.stateData = nextState;
      target.stateUpdatedAt = now;
      return {
        appId: target.id,
        stateData: structuredClone(nextState),
        stateUpdatedAt: now,
      };
    });

    if (!updated) {
      return { handled: true, status: 404, payload: { ok: false, error: `MiniApp not found: ${appId}` } };
    }

    ctx.store.broadcast({
      type: "miniapp_state_updated",
      appId: updated.appId,
      stateData: updated.stateData,
      stateUpdatedAt: updated.stateUpdatedAt,
      at: updated.stateUpdatedAt,
    } as unknown as ServerEvent);

    void sync.pushMiniAppStateUpdate(updated.appId, updated.stateData, updated.stateUpdatedAt).catch(() => {});

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        appId: updated.appId,
        stateData: updated.stateData,
        stateUpdatedAt: updated.stateUpdatedAt,
      },
    };
  };

  const onShareSkillToThread = async (
    skillId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    const skill = snap.skills.find((s) => s.id === skillId || s.slug === skillId);
    if (!skill) {
      return { handled: true, status: 404, payload: { ok: false, error: `Skill not found: ${skillId}` } };
    }

    const requestedThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const targetThread = requestedThreadId
      ? snap.threads.find((t) => t.id === requestedThreadId)
      : snap.threads[0];
    if (!targetThread) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `Thread not found: ${requestedThreadId || "(default)"}` },
      };
    }

    if (isThreadRemovedByPeerCheck(ctx.store, targetThread.id)) {
      return {
        handled: true,
        status: 403,
        payload: { ok: false, error: "你已被移出该会话，无法继续分享技能" },
      };
    }

    const senderUserId =
      typeof body.senderUserId === "string" && body.senderUserId.trim()
        ? body.senderUserId.trim()
        : snap.me.id;
    const authorName = skill.author?.trim() || snap.me.name || "3Pace User";
    const note = typeof body.note === "string" ? body.note.trim() : "";

    const skillShare: ExtendedSkillSharePayload = {
      skillId: skill.id,
      name: skill.name,
      slug: skill.slug || skill.id,
      description: skill.description ?? "",
      version: skill.version || "1.0.0",
      author: authorName,
      authorName,
      category: skill.category ?? null,
      contentMd: skill.contentMd ?? "",
      ...(Array.isArray(skill.modelRules) && skill.modelRules.length > 0
        ? { modelRules: structuredClone(skill.modelRules) }
        : {}),
    };

    const created = ctx.store.mutate("skill_shared_to_thread", (draft, helpers) => {
      const now = Date.now();
      const threadObj = draft.threads.find((t) => t.id === targetThread.id);
      const text = note ? `分享技能：${skill.name}\n${note}` : `分享技能：${skill.name}`;
      const msg: Message = {
        id: makeShortId("msg"),
        threadId: targetThread.id,
        role: "user",
        senderUserId,
        senderName: senderUserId === draft.me.id ? draft.me.name : senderUserId,
        kind: "skill_share",
        text,
        skillShare,
        createdAt: now,
      };
      (draft.messagesByThread[targetThread.id] ??= []).push(msg);
      if (threadObj) {
        threadObj.hidden = false;
        threadObj.lastMessagePreview = `分享技能：${skill.name}`;
        threadObj.lastMessageAt = now;
      }
      helpers.emitMessage(msg);
      return msg;
    });

    let p2pDelivery: Awaited<ReturnType<typeof sync.pushMessageToPeers>> | undefined;
    if (targetThread.kind === "friend_dm" || targetThread.kind === "group") {
      p2pDelivery = await sync
        .pushMessageToPeers(targetThread.id, created, { timeoutMs: 3_000 })
        .catch((err) => ({
          ok: false,
          envelopeId: "",
          attempted: 0,
          delivered: 0,
          results: [{ peerNodeId: "", transport: "none" as const, ok: false, error: String(err) }],
        }));
    }

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        message: created,
        skill,
        ...(p2pDelivery ? { p2pDelivery } : {}),
      },
    };
  };

  const onImportSharedSkill = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const snap = ctx.store.getSnapshot();
    let rawShare: Record<string, unknown> | null =
      body.skillShare && typeof body.skillShare === "object"
        ? (body.skillShare as Record<string, unknown>)
        : null;

    if (!rawShare && typeof body.messageId === "string" && body.messageId.trim()) {
      const targetMsgId = body.messageId.trim();
      const targetThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
      const searchLists = targetThreadId
        ? [snap.messagesByThread[targetThreadId] ?? []]
        : Object.values(snap.messagesByThread);
      for (const list of searchLists) {
        const found = list.find((m) => m.id === targetMsgId);
        if (found?.skillShare && typeof found.skillShare === "object") {
          rawShare = found.skillShare as unknown as Record<string, unknown>;
          break;
        }
      }
    }

    if (!rawShare) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "Missing skillShare payload or messageId with skillShare" },
      };
    }

    const incomingId =
      typeof rawShare.skillId === "string" && rawShare.skillId.trim()
        ? rawShare.skillId.trim()
        : typeof rawShare.id === "string" && rawShare.id.trim()
          ? rawShare.id.trim()
          : "";
    const incomingName = typeof rawShare.name === "string" ? rawShare.name.trim() : "";
    if (!incomingName && !incomingId) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "Invalid skillShare: missing name or skillId" },
      };
    }

    const resolvedName = incomingName || incomingId;
    const rawSlug = typeof rawShare.slug === "string" && rawShare.slug.trim() ? rawShare.slug.trim() : "";
    const resolvedSlug =
      rawSlug ||
      resolvedName
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
        .replace(/^-|-$/g, "") ||
      incomingId ||
      makeShortId("sk");
    const resolvedAuthor =
      typeof rawShare.authorName === "string" && rawShare.authorName.trim()
        ? rawShare.authorName.trim()
        : typeof rawShare.author === "string" && rawShare.author.trim()
          ? rawShare.author.trim()
          : "P2P 好友";
    const resolvedDesc = typeof rawShare.description === "string" ? rawShare.description : "";
    const resolvedVersion =
      typeof rawShare.version === "string" && rawShare.version.trim() ? rawShare.version.trim() : "1.0.0";
    const resolvedContentMd = typeof rawShare.contentMd === "string" ? rawShare.contentMd : "";
    const hasCategory = "category" in rawShare;
    const resolvedCategory =
      typeof rawShare.category === "string" && rawShare.category.trim() ? rawShare.category.trim() : null;
    const hasModelRules = Array.isArray(rawShare.modelRules);
    const resolvedModelRules = hasModelRules ? sanitizeSkillModelRules(rawShare.modelRules) : undefined;

    const imported = ctx.store.mutate("skill_shared_imported", (draft) => {
      const now = Date.now();
      const existing = draft.skills.find(
        (s) => (incomingId && s.id === incomingId) || (resolvedSlug && s.slug === resolvedSlug),
      );
      if (existing) {
        existing.name = resolvedName;
        existing.description = resolvedDesc || existing.description;
        existing.version = resolvedVersion;
        existing.author = resolvedAuthor;
        existing.installed = true;
        if (resolvedContentMd || !existing.contentMd) {
          existing.contentMd = resolvedContentMd;
        }
        if (hasCategory) {
          existing.category = resolvedCategory;
        }
        if (resolvedModelRules !== undefined) {
          existing.modelRules = resolvedModelRules;
        }
        existing.updatedAt = now;
        return { skill: structuredClone(existing), updated: true };
      }

      const createdSkill: SkillItem = {
        id: incomingId || makeShortId("sk"),
        name: resolvedName,
        slug: resolvedSlug,
        description: resolvedDesc,
        version: resolvedVersion,
        author: resolvedAuthor,
        installed: true,
        contentMd: resolvedContentMd,
        ...(hasCategory ? { category: resolvedCategory } : {}),
        ...(resolvedModelRules && resolvedModelRules.length > 0 ? { modelRules: resolvedModelRules } : {}),
        updatedAt: now,
      };
      draft.skills.push(createdSkill);
      return { skill: structuredClone(createdSkill), updated: false };
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        skill: imported.skill,
        updated: imported.updated,
      },
    };
  };

  const onForwardMessage = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const targetThreadId = typeof body.targetThreadId === "string" ? body.targetThreadId.trim() : "";
    if (!targetThreadId) {
      return { handled: true, status: 400, payload: { ok: false, error: "targetThreadId is required" } };
    }

    const snap = ctx.store.getSnapshot();
    const targetThread = snap.threads.find((t) => t.id === targetThreadId);
    if (!targetThread) {
      return { handled: true, status: 404, payload: { ok: false, error: `Target thread not found: ${targetThreadId}` } };
    }

    if (isThreadRemovedByPeerCheck(ctx.store, targetThreadId)) {
      return {
        handled: true,
        status: 403,
        payload: { ok: false, error: "你已被移出该会话，无法转发消息" },
      };
    }

    const sourceMessageId = typeof body.messageId === "string" ? body.messageId.trim() : "";
    const rawMessageIds = Array.isArray(body.messageIds)
      ? Array.from(
          new Set(
            body.messageIds
              .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
              .map((id) => id.trim()),
          ),
        )
      : [];
    const forwardMode: "separate" | "merged" = body.mode === "merged" ? "merged" : "separate";
    const sourceThreadId = typeof body.sourceThreadId === "string" ? body.sourceThreadId.trim() : "";
    const artifactId = typeof body.artifactId === "string" ? body.artifactId.trim() : "";
    const customText = typeof body.text === "string" ? body.text.trim() : "";

    // Batch multi-select forward (separate | merged) when messageIds[] is provided
    if (rawMessageIds.length > 0) {
      const lists = sourceThreadId
        ? [snap.messagesByThread[sourceThreadId] ?? []]
        : Object.values(snap.messagesByThread);
      const idSet = new Set(rawMessageIds);
      const matchedMsgs: Message[] = [];
      const seenMatched = new Set<string>();
      for (const list of lists) {
        for (const m of list) {
          if (idSet.has(m.id) && !seenMatched.has(m.id)) {
            seenMatched.add(m.id);
            matchedMsgs.push(m);
          }
        }
      }
      if (matchedMsgs.length === 0) {
        return {
          handled: true,
          status: 404,
          payload: { ok: false, error: "No source messages found for messageIds" },
        };
      }
      matchedMsgs.sort((a, b) => a.createdAt - b.createdAt);

      if (forwardMode === "merged") {
        const formatHHmm = (ts: number): string => {
          const d = new Date(ts);
          return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        };
        const mergedAttachments: ChatAttachment[] = [];
        const seenAttIds = new Set<string>();
        const digestLines: string[] = [];
        for (const m of matchedMsgs) {
          if (m.attachments?.length) {
            for (const att of m.attachments) {
              if (att && att.id && !seenAttIds.has(att.id)) {
                seenAttIds.add(att.id);
                mergedAttachments.push(structuredClone(att));
              }
            }
          }
          const sender =
            m.senderName?.trim() ||
            (m.role === "user" ? snap.me.name : m.role === "bot" ? "助手" : "系统");
          const rawContent = m.text?.trim() || "";
          const attNote =
            !rawContent && m.attachments?.length
              ? `[附件: ${m.attachments.map((a) => a.name).join("、")}]`
              : !rawContent && m.skillShare
                ? `[技能分享: ${m.skillShare.name}]`
                : rawContent;
          digestLines.push(`${sender} (${formatHHmm(m.createdAt)}): ${attNote || "(空消息)"}`);
        }
        const header = `[合并转发 · ${matchedMsgs.length} 条消息]`;
        const digestText = customText
          ? `${customText}\n\n${header}\n${digestLines.join("\n")}`
          : `${header}\n${digestLines.join("\n")}`;

        const mergedMsg = ctx.store.mutate("message_forwarded", (draft, helpers) => {
          const now = Date.now();
          const threadObj = draft.threads.find((t) => t.id === targetThreadId);
          const msg: Message = {
            id: makeShortId("msg"),
            threadId: targetThreadId,
            role: "user",
            senderUserId: draft.me.id,
            senderName: draft.me.name,
            kind: "text",
            text: digestText,
            ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
            createdAt: now,
          };
          (draft.messagesByThread[targetThreadId] ??= []).push(msg);
          if (threadObj) {
            threadObj.hidden = false;
            threadObj.lastMessagePreview = digestText.slice(0, 120);
            threadObj.lastMessageAt = now;
          }
          helpers.emitMessage(msg);
          return msg;
        });

        let p2pDelivery: Awaited<ReturnType<typeof sync.pushMessageToPeers>> | undefined;
        if (targetThread.kind === "friend_dm" || targetThread.kind === "group") {
          p2pDelivery = await sync
            .pushMessageToPeers(targetThreadId, mergedMsg, { timeoutMs: 3_000 })
            .catch((err) => ({
              ok: false,
              envelopeId: "",
              attempted: 0,
              delivered: 0,
              results: [{ peerNodeId: "", transport: "none" as const, ok: false, error: String(err) }],
            }));
        }

        return {
          handled: true,
          status: 200,
          payload: {
            ok: true,
            mode: "merged",
            count: matchedMsgs.length,
            message: mergedMsg,
            messages: [mergedMsg],
            ...(p2pDelivery ? { p2pDelivery } : {}),
          },
        };
      }

      // mode === "separate": forward each selected message in chronological order
      const createdMsgs = ctx.store.mutate("message_forwarded", (draft, helpers) => {
        const baseNow = Date.now();
        const threadObj = draft.threads.find((t) => t.id === targetThreadId);
        const list = (draft.messagesByThread[targetThreadId] ??= []);
        const out: Message[] = [];
        matchedMsgs.forEach((src, idx) => {
          const ts = baseNow + idx;
          const atts = src.attachments?.length ? src.attachments.map((a) => structuredClone(a)) : [];
          const skillShare = src.kind === "skill_share" && src.skillShare ? structuredClone(src.skillShare) : null;
          let text = src.text || "";
          if (!text && atts.length > 0) {
            text = `转发附件：${atts.map((a) => a.name).join("、")}`;
          }
          if (customText && idx === 0 && matchedMsgs.length === 1 && customText !== text.trim()) {
            text = text ? `${customText}\n\n${text}` : customText;
          }
          const msg: Message = {
            id: makeShortId("msg"),
            threadId: targetThreadId,
            role: "user",
            senderUserId: draft.me.id,
            senderName: draft.me.name,
            kind: skillShare ? "skill_share" : "text",
            text,
            ...(atts.length > 0 ? { attachments: atts } : {}),
            ...(skillShare ? { skillShare } : {}),
            createdAt: ts,
          };
          list.push(msg);
          helpers.emitMessage(msg);
          out.push(msg);
        });
        const lastMsg = out[out.length - 1];
        if (threadObj && lastMsg) {
          threadObj.hidden = false;
          threadObj.lastMessagePreview =
            lastMsg.text.slice(0, 120) ||
            (lastMsg.attachments?.[0] ? `[附件] ${lastMsg.attachments[0].name}` : threadObj.lastMessagePreview);
          threadObj.lastMessageAt = lastMsg.createdAt;
        }
        return out;
      });

      const p2pDeliveries: Array<Awaited<ReturnType<typeof sync.pushMessageToPeers>>> = [];
      if (targetThread.kind === "friend_dm" || targetThread.kind === "group") {
        for (const msg of createdMsgs) {
          const delivery = await sync
            .pushMessageToPeers(targetThreadId, msg, { timeoutMs: 3_000 })
            .catch((err) => ({
              ok: false,
              envelopeId: "",
              attempted: 0,
              delivered: 0,
              results: [{ peerNodeId: "", transport: "none" as const, ok: false, error: String(err) }],
            }));
          p2pDeliveries.push(delivery);
        }
      }

      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          mode: "separate",
          count: createdMsgs.length,
          message: createdMsgs[createdMsgs.length - 1],
          messages: createdMsgs,
          ...(p2pDeliveries.length > 0
            ? { p2pDelivery: p2pDeliveries[p2pDeliveries.length - 1], p2pDeliveries }
            : {}),
        },
      };
    }

    let sourceMsg: Message | undefined;
    if (sourceMessageId) {
      const lists = sourceThreadId
        ? [snap.messagesByThread[sourceThreadId] ?? []]
        : Object.values(snap.messagesByThread);
      for (const list of lists) {
        const hit = list.find((m) => m.id === sourceMessageId);
        if (hit) {
          sourceMsg = hit;
          break;
        }
      }
      if (!sourceMsg && !artifactId && !customText && !Array.isArray(body.attachments)) {
        return {
          handled: true,
          status: 404,
          payload: { ok: false, error: `Source message not found: ${sourceMessageId}` },
        };
      }
    }

    const forwardedAttachments: ChatAttachment[] = [];
    const seenAttIds = new Set<string>();
    const addAttachment = (att: ChatAttachment) => {
      if (!att || !att.id || seenAttIds.has(att.id)) return;
      seenAttIds.add(att.id);
      forwardedAttachments.push(structuredClone(att));
    };

    // 1. Copy attachments from source message
    if (sourceMsg?.attachments?.length) {
      for (const att of sourceMsg.attachments) {
        addAttachment(att);
      }
    }

    // 2. Materialize artifact into a real ChatAttachment in <dataDir>/attachments/ so it's previewable, downloadable & P2P-synced
    let artifactTitle: string | undefined;
    if (artifactId) {
      const artifact = snap.artifacts.find((a) => a.id === artifactId);
      if (!artifact) {
        return { handled: true, status: 404, payload: { ok: false, error: `Artifact not found: ${artifactId}` } };
      }
      artifactTitle = artifact.title;

      let savedAttachment: ChatAttachment | null = null;
      if (artifact.localFilePath && fs.existsSync(artifact.localFilePath) && fs.statSync(artifact.localFilePath).isFile()) {
        const uploaded = saveUploadedAttachment(ctx.store, {
          name: path.basename(artifact.localFilePath) || artifact.title || "artifact",
          sourcePath: artifact.localFilePath,
        });
        savedAttachment = uploaded.attachment;
      } else if (artifact.docId) {
        const doc = snap.docs.find((d) => d.id === artifact.docId);
        if (doc) {
          const serialized = serializeDocForForward(doc);
          const uploaded = saveUploadedAttachment(ctx.store, {
            name: serialized.filename,
            mimeType: serialized.mimeType,
            dataBase64: Buffer.from(serialized.content, "utf8").toString("base64"),
          });
          savedAttachment = uploaded.attachment;
        }
      }

      if (!savedAttachment) {
        const fallbackMd = `# ${artifact.title}\n\n- Type: ${artifact.kind}\n- Created by: ${artifact.createdByName}\n`;
        const safeName = `${(artifact.title || artifact.id).replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_").slice(0, 64)}.md`;
        const uploaded = saveUploadedAttachment(ctx.store, {
          name: safeName,
          mimeType: "text/markdown; charset=utf-8",
          dataBase64: Buffer.from(fallbackMd, "utf8").toString("base64"),
        });
        savedAttachment = uploaded.attachment;
      }
      addAttachment(savedAttachment);
    }

    // 3. Copy explicit attachments passed in request body (materialize synthetic local-* files into real attachments)
    if (Array.isArray(body.attachments)) {
      for (const raw of body.attachments) {
        if (!raw || typeof raw !== "object") continue;
        const att = raw as Partial<ChatAttachment>;
        const rawLocalPath = typeof att.localPath === "string" ? att.localPath.trim() : "";
        if (
          rawLocalPath &&
          (!att.id || att.id.startsWith("local-")) &&
          fs.existsSync(rawLocalPath) &&
          fs.statSync(rawLocalPath).isFile()
        ) {
          const uploaded = saveUploadedAttachment(ctx.store, {
            name: (typeof att.name === "string" && att.name.trim()) || path.basename(rawLocalPath),
            mimeType: typeof att.mimeType === "string" ? att.mimeType : undefined,
            sourcePath: rawLocalPath,
          });
          addAttachment(uploaded.attachment);
          continue;
        }
        if (typeof att.id === "string" && att.id.trim() && typeof att.name === "string") {
          addAttachment({
            id: att.id.trim(),
            name: att.name,
            mimeType: typeof att.mimeType === "string" ? att.mimeType : "application/octet-stream",
            sizeBytes: typeof att.sizeBytes === "number" ? att.sizeBytes : 0,
            kind: att.kind === "image" ? "image" : "file",
            url:
              typeof att.url === "string" && att.url.trim()
                ? att.url.trim()
                : `/api/attachments/${encodeURIComponent(att.id.trim())}/${encodeURIComponent(att.name)}`,
            ...(rawLocalPath ? { localPath: rawLocalPath } : {}),
            ...(typeof att.textPreview === "string" ? { textPreview: att.textPreview } : {}),
          });
        }
      }
    }

    // 4. Materialize explicit localPath passed in request body (e.g. forwarding from FilePreviewModal for a local file)
    const explicitLocalPath = typeof body.localPath === "string" ? body.localPath.trim() : "";
    if (
      explicitLocalPath &&
      forwardedAttachments.length === 0 &&
      fs.existsSync(explicitLocalPath) &&
      fs.statSync(explicitLocalPath).isFile()
    ) {
      const uploaded = saveUploadedAttachment(ctx.store, {
        name: path.basename(explicitLocalPath),
        sourcePath: explicitLocalPath,
      });
      addAttachment(uploaded.attachment);
    }

    const forwardedSkillShare = sourceMsg?.kind === "skill_share" && sourceMsg.skillShare ? structuredClone(sourceMsg.skillShare) : null;

    let finalText = "";
    if (customText && sourceMsg?.text && customText !== sourceMsg.text.trim()) {
      finalText = `${customText}\n\n${sourceMsg.text}`;
    } else if (customText) {
      finalText = customText;
    } else if (sourceMsg?.text) {
      finalText = sourceMsg.text;
    } else if (artifactTitle) {
      finalText = `转发文件：${artifactTitle}`;
    } else if (forwardedAttachments.length > 0) {
      finalText = `转发附件：${forwardedAttachments.map((a) => a.name).join("、")}`;
    }

    if (!finalText && forwardedAttachments.length === 0 && !forwardedSkillShare) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "Nothing to forward (provide messageId, artifactId, text, or attachments)" },
      };
    }

    const forwardedMsg = ctx.store.mutate("message_forwarded", (draft, helpers) => {
      const now = Date.now();
      const threadObj = draft.threads.find((t) => t.id === targetThreadId);
      const msg: Message = {
        id: makeShortId("msg"),
        threadId: targetThreadId,
        role: "user",
        senderUserId: draft.me.id,
        senderName: draft.me.name,
        kind: forwardedSkillShare ? "skill_share" : "text",
        text: finalText,
        ...(forwardedAttachments.length > 0 ? { attachments: forwardedAttachments } : {}),
        ...(forwardedSkillShare ? { skillShare: forwardedSkillShare } : {}),
        createdAt: now,
      };
      (draft.messagesByThread[targetThreadId] ??= []).push(msg);
      if (threadObj) {
        threadObj.hidden = false;
        threadObj.lastMessagePreview =
          finalText.slice(0, 120) ||
          (forwardedAttachments[0] ? `[附件] ${forwardedAttachments[0].name}` : threadObj.lastMessagePreview);
        threadObj.lastMessageAt = now;
      }
      helpers.emitMessage(msg);
      return msg;
    });

    let p2pDelivery: Awaited<ReturnType<typeof sync.pushMessageToPeers>> | undefined;
    if (targetThread.kind === "friend_dm" || targetThread.kind === "group") {
      p2pDelivery = await sync
        .pushMessageToPeers(targetThreadId, forwardedMsg, { timeoutMs: 3_000 })
        .catch((err) => ({
          ok: false,
          envelopeId: "",
          attempted: 0,
          delivered: 0,
          results: [{ peerNodeId: "", transport: "none" as const, ok: false, error: String(err) }],
        }));
    }

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        message: forwardedMsg,
        ...(p2pDelivery ? { p2pDelivery } : {}),
      },
    };
  };

  const onFilePreviewMeta = async (searchParams?: URLSearchParams): Promise<ExtRouteResult> => {
    const id = searchParams?.get("id")?.trim() || undefined;
    const artifactId = searchParams?.get("artifactId")?.trim() || undefined;
    const attachmentId = searchParams?.get("attachmentId")?.trim() || undefined;
    const reqPath = searchParams?.get("path")?.trim() || undefined;
    if (!id && !artifactId && !attachmentId && !reqPath) {
      return { handled: true, status: 400, payload: { ok: false, error: "Missing id, artifactId, attachmentId, or path" } };
    }
    return buildFilePreviewMeta(ctx.store, { id, artifactId, attachmentId, reqPath });
  };

  // ==================== Friend P2P Remote Screen Control Routes ====================

  const onPatchFriendRemoteControlPolicy = async (
    friendId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const policy = body.policy;
    if (policy !== "off" && policy !== "ask" && policy !== "direct") {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: 'Invalid policy: must be "off", "ask", or "direct"' },
      };
    }

    const existing = ctx.store.getSnapshot().friends.find((f) => f.id === friendId);
    if (!existing) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `Friend not found: ${friendId}` },
      };
    }

    const updatedFriend = ctx.store.mutate("friend_remote_control_policy_updated", (draft) => {
      const target = draft.friends.find((f) => f.id === friendId);
      if (!target) return null;
      target.remoteControlPolicy = policy;
      return structuredClone(target);
    });

    const prevPerms = ctx.store.getKv<Record<string, { allowIncomingControl: boolean; updatedAt: number }>>("friend_rc_perms") ?? {};
    ctx.store.setKv("friend_rc_perms", {
      ...prevPerms,
      [friendId]: { allowIncomingControl: policy !== "off", updatedAt: Date.now() },
    });

    if (policy === "off") {
      sync.endIncomingRemoteControlSessionsForFriend(friendId);
    }

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        friend: updatedFriend,
        policy,
      },
    };
  };

  const onGetFriendRemoteControlPermission = async (friendId: string): Promise<ExtRouteResult> => {
    const friend = ctx.store.getSnapshot().friends.find((f) => f.id === friendId);
    if (!friend) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `Friend not found: ${friendId}` },
      };
    }
    const perms = ctx.store.getKv<Record<string, { allowIncomingControl?: boolean; updatedAt?: number }>>("friend_rc_perms") ?? {};
    const stored = perms[friendId];
    const allowIncomingControl =
      typeof stored?.allowIncomingControl === "boolean"
        ? stored.allowIncomingControl
        : (friend.remoteControlPolicy ?? "off") !== "off";
    const peerOnline = friend.status === "online";
    const peerAllowsMyControl: boolean | null = null;
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        friendId,
        allowIncomingControl,
        peerAllowsMyControl,
        peerAllowsOutgoingControl: peerAllowsMyControl,
        peerOnline,
      },
    };
  };

  const onPatchFriendRemoteControlPermission = async (
    friendId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    if (typeof body.allowIncomingControl !== "boolean") {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "allowIncomingControl must be a boolean" },
      };
    }
    const allowIncomingControl = body.allowIncomingControl;
    const existing = ctx.store.getSnapshot().friends.find((f) => f.id === friendId);
    if (!existing) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `Friend not found: ${friendId}` },
      };
    }

    const prevPerms = ctx.store.getKv<Record<string, { allowIncomingControl: boolean; updatedAt: number }>>("friend_rc_perms") ?? {};
    ctx.store.setKv("friend_rc_perms", {
      ...prevPerms,
      [friendId]: { allowIncomingControl, updatedAt: Date.now() },
    });

    ctx.store.mutate("friend_remote_control_permission_updated", (draft) => {
      const target = draft.friends.find((f) => f.id === friendId);
      if (!target) return;
      if (!allowIncomingControl) {
        target.remoteControlPolicy = "off";
      } else if (!target.remoteControlPolicy || target.remoteControlPolicy === "off") {
        target.remoteControlPolicy = "ask";
      }
    });

    if (!allowIncomingControl) {
      sync.endIncomingRemoteControlSessionsForFriend(friendId);
    }

    const peerAllowsMyControl: boolean | null = null;
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        friendId,
        allowIncomingControl,
        peerAllowsMyControl,
        peerAllowsOutgoingControl: peerAllowsMyControl,
        peerOnline: existing.status === "online",
      },
    };
  };

  const resolveRcHttpStatus = (res: Record<string, unknown>, fallbackErr = 400): number => {
    if (typeof res.status === "number" && Number.isFinite(res.status)) return res.status;
    if (typeof res.statusCode === "number" && Number.isFinite(res.statusCode)) return res.statusCode;
    if (res.ok === false) return fallbackErr;
    return 200;
  };

  const onP2pRemoteControlRequest = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteControlRequest(body);
    return {
      handled: true,
      status: resolveRcHttpStatus(result as unknown as Record<string, unknown>, 403),
      payload: result,
    };
  };

  const onP2pRemoteControlSessionStatusGet = async (searchParams?: URLSearchParams): Promise<ExtRouteResult> => {
    const sessionId = searchParams?.get("sessionId")?.trim() || "";
    const fromNodeId = searchParams?.get("fromNodeId")?.trim() || undefined;
    const result = sync.handleIncomingRemoteControlStatus({
      sessionId,
      ...(fromNodeId ? { fromNodeId } : {}),
    });
    return {
      handled: true,
      status: resolveRcHttpStatus(result as unknown as Record<string, unknown>, 403),
      payload: result,
    };
  };

  const onP2pRemoteControlSessionStatusPost = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteControlStatus(body);
    return {
      handled: true,
      status: resolveRcHttpStatus(result as unknown as Record<string, unknown>, 403),
      payload: result,
    };
  };

  const onP2pRemoteControlScreen = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = await sync.handleIncomingRemoteControlScreen(body);
    return { handled: true, status: resolveRcHttpStatus(result, 500), payload: result };
  };

  const onP2pRemoteControlAction = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = await sync.handleIncomingRemoteControlAction(body);
    return { handled: true, status: resolveRcHttpStatus(result, 400), payload: result };
  };

  const onP2pRemoteControlEnd = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = sync.handleIncomingRemoteControlEnd(body);
    return {
      handled: true,
      status: resolveRcHttpStatus(result as unknown as Record<string, unknown>, 403),
      payload: result,
    };
  };

  const onP2pRemoteControlRtcSignal = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const result = await sync.handleIncomingRemoteControlRtcSignal(body);
    return {
      handled: true,
      status: resolveRcHttpStatus(result, 403),
      payload: result,
    };
  };

  const onRemoteControlIncomingList = async (): Promise<ExtRouteResult> => ({
    handled: true,
    status: 200,
    payload: {
      ok: true,
      sessions: sync.listIncomingRemoteControlSessions(),
    },
  });

  const onRemoteControlIncomingRespond = async (
    sessionId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const action = body.action;
    if (action !== "approve" && action !== "deny" && action !== "disconnect") {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: 'Invalid action: must be "approve", "deny", or "disconnect"' },
      };
    }
    const result = sync.respondIncomingRemoteControlSession(sessionId, action);
    return {
      handled: true,
      status: result.statusCode ?? (result.ok ? 200 : 400),
      payload: result,
    };
  };

  const onRemoteControlPeerRequest = async (friendId: string): Promise<ExtRouteResult> => {
    const result = await sync.requestPeerRemoteControl(friendId);
    return { handled: true, status: resolveRcHttpStatus(result, 403), payload: result };
  };

  const onRemoteControlPeerStatus = async (
    friendId: string,
    searchParams?: URLSearchParams,
  ): Promise<ExtRouteResult> => {
    const sessionId = searchParams?.get("sessionId")?.trim() || "";
    if (!sessionId) {
      return { handled: true, status: 400, payload: { ok: false, error: "Missing sessionId" } };
    }
    const result = await sync.getPeerRemoteControlStatus(friendId, sessionId);
    return { handled: true, status: resolveRcHttpStatus(result, 403), payload: result };
  };

  const onRemoteControlPeerScreen = async (
    friendId: string,
    searchParams?: URLSearchParams,
  ): Promise<ExtRouteResult> => {
    const sessionId = searchParams?.get("sessionId")?.trim() || "";
    if (!sessionId) {
      return { handled: true, status: 400, payload: { ok: false, error: "Missing sessionId" } };
    }
    const widthParam = searchParams?.get("width");
    const scaleParam = searchParams?.get("scale");
    const displayParam = searchParams?.get("display");
    const qualityParam = searchParams?.get("quality");
    const formatParam = searchParams?.get("format")?.trim().toLowerCase();
    const width = widthParam !== null ? Number(widthParam) : 960;
    const scale = scaleParam !== null ? Number(scaleParam) : undefined;
    const display = displayParam !== null ? Number(displayParam) : undefined;
    const quality = qualityParam !== null ? Number(qualityParam) : undefined;
    const opts = {
      sessionId,
      width: Number.isFinite(width) && width > 0 ? width : 960,
      scale: typeof scale === "number" && Number.isFinite(scale) ? scale : undefined,
      display: typeof display === "number" && Number.isInteger(display) ? display : undefined,
      quality: typeof quality === "number" && Number.isFinite(quality) ? quality : undefined,
    };

    if (formatParam === "binary") {
      const binRes = await sync.getPeerRemoteControlScreenBuffer(friendId, opts);
      if (!binRes.ok) {
        return {
          handled: true,
          status: binRes.statusCode ?? 500,
          payload: { ok: false, error: binRes.error, ...(binRes.message ? { message: binRes.message } : {}) },
        };
      }
      return {
        handled: true,
        status: 200,
        binaryBuffer: binRes.buffer,
        contentType: binRes.mime,
        headers: {
          "X-Image-Width": String(binRes.width),
          "X-Image-Height": String(binRes.height),
          ...(binRes.displayWidth !== undefined ? { "X-Display-Width": String(binRes.displayWidth) } : {}),
          ...(binRes.displayHeight !== undefined ? { "X-Display-Height": String(binRes.displayHeight) } : {}),
          "X-Captured-At": String(binRes.capturedAt),
        },
      };
    }

    const result = await sync.getPeerRemoteControlScreen(friendId, opts);
    return { handled: true, status: resolveRcHttpStatus(result, 500), payload: result };
  };

  const onRemoteControlPeerAction = async (
    friendId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return { handled: true, status: 400, payload: { ok: false, error: "Missing sessionId" } };
    }
    const result = await sync.sendPeerRemoteControlAction(friendId, body);
    return { handled: true, status: resolveRcHttpStatus(result, 400), payload: result };
  };

  const onRemoteControlPeerEnd = async (
    friendId: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => {
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return { handled: true, status: 400, payload: { ok: false, error: "Missing sessionId" } };
    }
    const result = await sync.endPeerRemoteControl(friendId, sessionId);
    return { handled: true, status: resolveRcHttpStatus(result, 400), payload: result };
  };

  const onGetMobileCredentialVault = (): ExtRouteResult => {
    try {
      const payload = readMobileCredentialVault(ctx.store.dataDir);
      return { handled: true, status: 200, payload };
    } catch (err) {
      return {
        handled: true,
        status: 500,
        payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
      };
    }
  };

  const onPutMobileCredentialVault = (body: Record<string, unknown>): ExtRouteResult => {
    try {
      const result = mergeMobileCredentialVaultUpdate(
        ctx.store.dataDir,
        body as unknown as MobileCredentialVaultUpdateInput,
      );
      return { handled: true, status: 200, payload: result };
    } catch (err) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
      };
    }
  };

  // Optional router registration when mounted onto a registrar-style app object
  if (app?.get) {
    app.get("/api/mobile/credential-vault", () => onGetMobileCredentialVault());
    app.get("/api/p2p/sync/status", () => onSyncStatus());
    app.get("/api/p2p/my-card", () => onMyCard());
    app.get("/api/p2p/card", () => onMyCard());
    app.get("/api/p2p/attachment-blob", (req) => onAttachmentBlobGet(req.searchParams));
    app.get("/api/files/preview-meta", (req) => onFilePreviewMeta(req.searchParams));
    app.get("/api/p2p/avatar/:botId", (req) => onAvatarGet(req.params?.botId ?? "", req.searchParams));
    app.get("/api/p2p/remote-control/session-status", (req) => onP2pRemoteControlSessionStatusGet(req.searchParams));
    app.get("/api/remote-control/incoming", () => onRemoteControlIncomingList());
    app.get("/api/friends/:friendId/remote-control-permission", (req) =>
      onGetFriendRemoteControlPermission(req.params?.friendId ?? ""),
    );
    app.get("/api/remote-control/peers/:friendId/status", (req) =>
      onRemoteControlPeerStatus(req.params?.friendId ?? "", req.searchParams),
    );
    app.get("/api/remote-control/peers/:friendId/screen", (req) =>
      onRemoteControlPeerScreen(req.params?.friendId ?? "", req.searchParams),
    );
    app.get("/api/mini-apps/:id/favicon", (req) => onGetMiniAppFavicon(req.params?.id ?? "", req.searchParams));
    app.get("/api/mini-apps/:id/context", (req) => onGetMiniAppContext(req.params?.id ?? ""));
    app.get("/api/mini-apps/:id/sdk-context", (req) => onGetMiniAppSdkContext(req.params?.id ?? ""));
    app.get("/api/mini-apps/:id/user-settings", (req) => onGetMiniAppUserSettings(req.params?.id ?? ""));
    app.get("/api/mini-apps/:id/state", (req) => onGetMiniAppState(req.params?.id ?? ""));
    app.get("/api/mini-apps/:id", (req) => onGetMiniApp(req.params?.id ?? "", req.reqContext));
    app.get("/api/plans", () => onListPlans());
  }
  if (app?.post) {
    app.post("/api/p2p/sync/pull", (req) => onSyncPull(req.body ?? {}));
    app.post("/api/p2p/sync/envelope", (req) => onSyncEnvelope(req.body ?? {}));
    app.post("/api/p2p/sync/read-receipt", (req) => onSyncReadReceipt(req.body ?? {}));
    app.post("/api/p2p/sync/bot-status", (req) => onSyncBotStatus(req.body ?? {}));
    app.post("/api/p2p/sync/reconcile", (req) => onSyncReconcile(req.body ?? {}));
    app.post("/api/p2p/sync/miniapp", (req) => onSyncMiniApp(req.body ?? {}));
    app.post("/api/p2p/sync/miniapp-state", (req) => onSyncMiniAppState(req.body ?? {}));
    app.post("/api/p2p/attachment-blob", (req) => onAttachmentBlobPost(req.body ?? {}));
    app.post("/api/p2p/attachments/:attId/sync", (req) => onAttachmentSync(req.params?.attId ?? "", req.body ?? {}));
    app.post("/api/p2p/friends/lookup", (req) => onFriendsLookup(req.body ?? {}));
    app.post("/api/p2p/friends/request", (req) => onFriendsRequest(req.body ?? {}));
    app.post("/api/p2p/remote-control/request", (req) => onP2pRemoteControlRequest(req.body ?? {}));
    app.post("/api/p2p/remote-control/session-status", (req) => onP2pRemoteControlSessionStatusPost(req.body ?? {}));
    app.post("/api/p2p/remote-control/screen", (req) => onP2pRemoteControlScreen(req.body ?? {}));
    app.post("/api/p2p/remote-control/action", (req) => onP2pRemoteControlAction(req.body ?? {}));
    app.post("/api/p2p/remote-control/end", (req) => onP2pRemoteControlEnd(req.body ?? {}));
    app.post("/api/p2p/remote-control/rtc-signal", (req) => onP2pRemoteControlRtcSignal(req.body ?? {}));
    app.post("/api/p2p/debug/bot-runtime", (req) => onP2pDebugBotRuntime(req.body ?? {}));
    app.post("/api/p2p/debug/bot-stop", (req) => onP2pDebugBotStop(req.body ?? {}));
    app.post("/api/p2p/debug/exec", (req) => onP2pDebugExec(req.body ?? {}));
    app.post("/api/p2p/debug/processes", (req) => onP2pDebugProcesses(req.body ?? {}));
    app.post("/api/p2p/debug/server-logs", (req) => onP2pDebugServerLogs(req.body ?? {}));
    app.post("/api/p2p/debug/bot-reset", (req) => onP2pDebugBotReset(req.body ?? {}));
    app.post("/api/remote-control/incoming/:sessionId/respond", (req) =>
      onRemoteControlIncomingRespond(req.params?.sessionId ?? "", req.body ?? {}),
    );
    app.post("/api/remote-control/peers/:friendId/request", (req) =>
      onRemoteControlPeerRequest(req.params?.friendId ?? ""),
    );
    app.post("/api/remote-control/peers/:friendId/action", (req) =>
      onRemoteControlPeerAction(req.params?.friendId ?? "", req.body ?? {}),
    );
    app.post("/api/remote-control/peers/:friendId/end", (req) =>
      onRemoteControlPeerEnd(req.params?.friendId ?? "", req.body ?? {}),
    );
    app.post("/api/skills/import-shared", (req) => onImportSharedSkill(req.body ?? {}));
    app.post("/api/skills/:skillId/share-to-thread", (req) => onShareSkillToThread(req.params?.skillId ?? "", req.body ?? {}));
    app.post("/api/skills/:skillId/send", (req) => onShareSkillToThread(req.params?.skillId ?? "", req.body ?? {}));
    app.post("/api/skills/:skillId/share", (req) => onShareSkillToThread(req.params?.skillId ?? "", req.body ?? {}));
    app.post("/api/messages/forward", (req) => onForwardMessage(req.body ?? {}));
    app.post("/api/mini-apps", (req) => onCreateMiniApp(req.body ?? {}));
    app.post("/api/mini-apps/resolve-favicon", (req) => onResolveMiniAppFavicon(req.body ?? {}));
    app.post("/api/mini-apps/:id/automations/:autoId/run", (req) =>
      onRunMiniAppAutomation(req.params?.id ?? "", req.params?.autoId ?? ""),
    );
    app.post("/api/mini-apps/:id/dom-command", (req) => onMiniAppDomCommand(req.params?.id ?? "", req.body ?? {}));
    app.post("/api/mini-apps/:id/dom-result", (req) => onMiniAppDomResult(req.params?.id ?? "", req.body ?? {}));
    app.post("/api/mini-apps/:id/launch", (req) => onLaunchMiniApp(req.params?.id ?? "", req.body ?? {}));
    app.post("/api/mini-apps/:id/stop", (req) => onStopMiniApp(req.params?.id ?? ""));
    app.post("/api/mini-apps/:id/share", (req) => onShareMiniApp(req.params?.id ?? "", req.body ?? {}));
    app.post("/api/mini-apps/:id/transfer-owner", (req) => onTransferMiniAppOwner(req.params?.id ?? "", req.body ?? {}));
    app.post("/api/plans", (req) => onCreatePlan(req.body ?? {}));
    app.post("/api/plans/:id/dispatch", (req) => onDispatchPlan(req.params?.id ?? "", req.body ?? {}));
  }
  if (app?.put) {
    app.put("/api/mobile/credential-vault", (req) => onPutMobileCredentialVault(req.body ?? {}));
  }
  if (app?.patch) {
    app.patch("/api/friends/:friendId/remote-control-policy", (req) =>
      onPatchFriendRemoteControlPolicy(req.params?.friendId ?? "", req.body ?? {}),
    );
    app.patch("/api/friends/:friendId/remote-control-permission", (req) =>
      onPatchFriendRemoteControlPermission(req.params?.friendId ?? "", req.body ?? {}),
    );
    app.patch("/api/mini-apps/:id/state", (req) => onPatchMiniAppState(req.params?.id ?? "", req.body ?? {}));
    app.patch("/api/mini-apps/:id/user-settings", (req) =>
      onPatchMiniAppUserSettings(req.params?.id ?? "", req.body ?? {}),
    );
    app.patch("/api/mini-apps/:id", (req) => onPatchMiniApp(req.params?.id ?? "", req.body ?? {}));
    app.patch("/api/plans/:id", (req) => onPatchPlan(req.params?.id ?? "", req.body ?? {}));
  }
  if (app?.delete) {
    app.delete("/api/mini-apps/:id", (req) => onDeleteMiniApp(req.params?.id ?? ""));
    app.delete("/api/plans/:id", (req) => onDeletePlan(req.params?.id ?? ""));
    app.delete("/api/routines/:id", (req) => onDeleteRoutine(req.params?.id ?? ""));
  }

  const handleGet = async (
    pathname: string,
    searchParams?: URLSearchParams,
    reqContext?: RouteRequestContext,
  ): Promise<ExtRouteResult> => {
    if (pathname === "/api/p2p/sync/status") return onSyncStatus();
    if (pathname === "/api/p2p/my-card" || pathname === "/api/p2p/card") return onMyCard();
    if (pathname === "/api/p2p/attachment-blob") return onAttachmentBlobGet(searchParams);
    if (pathname === "/api/p2p/remote-control/session-status") {
      return onP2pRemoteControlSessionStatusGet(searchParams);
    }
    if (pathname === "/api/remote-control/incoming") return onRemoteControlIncomingList();
    if (pathname === "/api/files/preview-meta") return onFilePreviewMeta(searchParams);
    if (pathname === "/api/plans") return onListPlans();
    if (pathname === "/api/mobile/credential-vault") return onGetMobileCredentialVault();
    const avatarParams = defaultMatchPath(pathname, "/api/p2p/avatar/:botId");
    if (avatarParams?.botId) return onAvatarGet(avatarParams.botId, searchParams);
    const friendRcPermParams = defaultMatchPath(pathname, "/api/friends/:friendId/remote-control-permission");
    if (friendRcPermParams?.friendId) return onGetFriendRemoteControlPermission(friendRcPermParams.friendId);
    const peerStatusParams = defaultMatchPath(pathname, "/api/remote-control/peers/:friendId/status");
    if (peerStatusParams?.friendId) return onRemoteControlPeerStatus(peerStatusParams.friendId, searchParams);
    const peerScreenParams = defaultMatchPath(pathname, "/api/remote-control/peers/:friendId/screen");
    if (peerScreenParams?.friendId) return onRemoteControlPeerScreen(peerScreenParams.friendId, searchParams);
    const faviconParams = defaultMatchPath(pathname, "/api/mini-apps/:id/favicon");
    if (faviconParams?.id) return onGetMiniAppFavicon(faviconParams.id, searchParams);
    const contextParams = defaultMatchPath(pathname, "/api/mini-apps/:id/context");
    if (contextParams?.id) return onGetMiniAppContext(contextParams.id);
    const sdkContextParams = defaultMatchPath(pathname, "/api/mini-apps/:id/sdk-context");
    if (sdkContextParams?.id) return onGetMiniAppSdkContext(sdkContextParams.id);
    const userSettingsParams = defaultMatchPath(pathname, "/api/mini-apps/:id/user-settings");
    if (userSettingsParams?.id) return onGetMiniAppUserSettings(userSettingsParams.id);
    const stateParams = defaultMatchPath(pathname, "/api/mini-apps/:id/state");
    if (stateParams?.id) return onGetMiniAppState(stateParams.id);
    const appParams = defaultMatchPath(pathname, "/api/mini-apps/:id");
    if (appParams?.id && appParams.id !== "sdk.js") return onGetMiniApp(appParams.id, reqContext);
    return { handled: false };
  };

  const handleMutation = async (
    method: string,
    pathname: string,
    body: Record<string, unknown>,
    matchPathFn: (p: string, pat: string) => Record<string, string> | null = defaultMatchPath,
  ): Promise<ExtRouteResult> => {
    const upper = method.toUpperCase();

    if (upper === "PATCH") {
      const patchBotParams = matchPathFn(pathname, "/api/bots/:botId");
      if (patchBotParams?.botId) {
        const targetBot = ctx.store.getSnapshot().bots.find((b) => b.id === patchBotParams.botId);
        if (targetBot?.isRemoteFriendBot === true) {
          const REMOTE_MODEL_OVERRIDE_KEYS = new Set(["engine", "model", "effortLevel"]);
          const providedKeys = Object.keys(body).filter((k) => body[k] !== undefined);
          const onlyModelOverride =
            providedKeys.length > 0 && providedKeys.every((k) => REMOTE_MODEL_OVERRIDE_KEYS.has(k));
          if (!onlyModelOverride) {
            return {
              handled: true,
              status: 403,
              payload: { ok: false, error: "这是好友的机器人，仅可调整模型/思考深度与协作，无法修改其他设置或删除" },
            };
          }
          return { handled: false };
        }
        return { handled: false };
      }
      const patchFriendRcParams = matchPathFn(pathname, "/api/friends/:friendId/remote-control-policy");
      if (patchFriendRcParams?.friendId) {
        return onPatchFriendRemoteControlPolicy(patchFriendRcParams.friendId, body);
      }
      const patchFriendRcPermParams = matchPathFn(pathname, "/api/friends/:friendId/remote-control-permission");
      if (patchFriendRcPermParams?.friendId) {
        return onPatchFriendRemoteControlPermission(patchFriendRcPermParams.friendId, body);
      }
      const patchAppStateParams = matchPathFn(pathname, "/api/mini-apps/:id/state");
      if (patchAppStateParams?.id) return onPatchMiniAppState(patchAppStateParams.id, body);
      const patchAppUserSettingsParams = matchPathFn(pathname, "/api/mini-apps/:id/user-settings");
      if (patchAppUserSettingsParams?.id) return onPatchMiniAppUserSettings(patchAppUserSettingsParams.id, body);
      const patchAppParams = matchPathFn(pathname, "/api/mini-apps/:id");
      if (patchAppParams?.id) return onPatchMiniApp(patchAppParams.id, body);
      const patchPlanParams = matchPathFn(pathname, "/api/plans/:id");
      if (patchPlanParams?.id) return onPatchPlan(patchPlanParams.id, body);
      return { handled: false };
    }

    if (upper === "DELETE") {
      const delBotParams = matchPathFn(pathname, "/api/bots/:botId");
      if (delBotParams?.botId) {
        const targetBot = ctx.store.getSnapshot().bots.find((b) => b.id === delBotParams.botId);
        if (targetBot?.isRemoteFriendBot === true) {
          return {
            handled: true,
            status: 403,
            payload: { ok: false, error: "这是好友的机器人，仅可查看与协作，无法修改或删除" },
          };
        }
        return { handled: false };
      }
      const delAppParams = matchPathFn(pathname, "/api/mini-apps/:id");
      if (delAppParams?.id) return onDeleteMiniApp(delAppParams.id);
      const delPlanParams = matchPathFn(pathname, "/api/plans/:id");
      if (delPlanParams?.id) return onDeletePlan(delPlanParams.id);
      const delRoutineParams = matchPathFn(pathname, "/api/routines/:id");
      if (delRoutineParams?.id) return onDeleteRoutine(delRoutineParams.id);
      return { handled: false };
    }

    if (upper === "PUT") {
      if (pathname === "/api/mobile/credential-vault") {
        return onPutMobileCredentialVault(body);
      }
      return { handled: false };
    }

    if (upper !== "POST") return { handled: false };

    if (pathname === "/api/p2p/sync/pull") return onSyncPull(body);
    if (pathname === "/api/p2p/sync/envelope") return onSyncEnvelope(body);
    if (pathname === "/api/p2p/sync/read-receipt") return onSyncReadReceipt(body);
    if (pathname === "/api/p2p/sync/bot-status") return onSyncBotStatus(body);
    if (pathname === "/api/p2p/sync/reconcile") return onSyncReconcile(body);
    if (pathname === "/api/p2p/sync/miniapp") return onSyncMiniApp(body);
    if (pathname === "/api/p2p/sync/miniapp-state") return onSyncMiniAppState(body);
    if (pathname === "/api/p2p/attachment-blob") return onAttachmentBlobPost(body);
    if (pathname === "/api/p2p/friends/lookup") return onFriendsLookup(body);
    if (pathname === "/api/p2p/friends/request") return onFriendsRequest(body);
    if (pathname === "/api/p2p/remote-control/request") return onP2pRemoteControlRequest(body);
    if (pathname === "/api/p2p/remote-control/session-status") return onP2pRemoteControlSessionStatusPost(body);
    if (pathname === "/api/p2p/remote-control/screen") return onP2pRemoteControlScreen(body);
    if (pathname === "/api/p2p/remote-control/action") return onP2pRemoteControlAction(body);
    if (pathname === "/api/p2p/remote-control/end") return onP2pRemoteControlEnd(body);
    if (pathname === "/api/p2p/remote-control/rtc-signal") return onP2pRemoteControlRtcSignal(body);
    if (pathname === "/api/p2p/debug/bot-runtime") return onP2pDebugBotRuntime(body);
    if (pathname === "/api/p2p/debug/bot-stop") return onP2pDebugBotStop(body);
    if (pathname === "/api/p2p/debug/exec") return onP2pDebugExec(body);
    if (pathname === "/api/p2p/debug/processes") return onP2pDebugProcesses(body);
    if (pathname === "/api/p2p/debug/server-logs") return onP2pDebugServerLogs(body);
    if (pathname === "/api/p2p/debug/bot-reset") return onP2pDebugBotReset(body);
    if (pathname === "/api/skills/import-shared") return onImportSharedSkill(body);
    if (pathname === "/api/messages/forward") return onForwardMessage(body);
    if (pathname === "/api/mini-apps") return onCreateMiniApp(body);
    if (pathname === "/api/mini-apps/resolve-favicon") return onResolveMiniAppFavicon(body);
    if (pathname === "/api/plans") return onCreatePlan(body);

    const attSyncParams = matchPathFn(pathname, "/api/p2p/attachments/:attId/sync");
    if (attSyncParams?.attId) return onAttachmentSync(attSyncParams.attId, body);

    const shareSkillParams =
      matchPathFn(pathname, "/api/skills/:skillId/share-to-thread") ??
      matchPathFn(pathname, "/api/skills/:skillId/send") ??
      matchPathFn(pathname, "/api/skills/:skillId/share");
    if (shareSkillParams?.skillId) return onShareSkillToThread(shareSkillParams.skillId, body);

    const dispatchPlanParams = matchPathFn(pathname, "/api/plans/:id/dispatch");
    if (dispatchPlanParams?.id) return onDispatchPlan(dispatchPlanParams.id, body);

    const runAutoParams = matchPathFn(pathname, "/api/mini-apps/:id/automations/:autoId/run");
    if (runAutoParams?.id && runAutoParams?.autoId) {
      return onRunMiniAppAutomation(runAutoParams.id, runAutoParams.autoId);
    }

    const domCmdParams = matchPathFn(pathname, "/api/mini-apps/:id/dom-command");
    if (domCmdParams?.id) return onMiniAppDomCommand(domCmdParams.id, body);

    const domResParams = matchPathFn(pathname, "/api/mini-apps/:id/dom-result");
    if (domResParams?.id) return onMiniAppDomResult(domResParams.id, body);

    const launchAppParams = matchPathFn(pathname, "/api/mini-apps/:id/launch");
    if (launchAppParams?.id) return onLaunchMiniApp(launchAppParams.id, body);

    const stopAppParams = matchPathFn(pathname, "/api/mini-apps/:id/stop");
    if (stopAppParams?.id) return onStopMiniApp(stopAppParams.id);

    const shareAppParams = matchPathFn(pathname, "/api/mini-apps/:id/share");
    if (shareAppParams?.id) return onShareMiniApp(shareAppParams.id, body);

    const transferAppOwnerParams = matchPathFn(pathname, "/api/mini-apps/:id/transfer-owner");
    if (transferAppOwnerParams?.id) return onTransferMiniAppOwner(transferAppOwnerParams.id, body);

    const rcRespondParams = matchPathFn(pathname, "/api/remote-control/incoming/:sessionId/respond");
    if (rcRespondParams?.sessionId) return onRemoteControlIncomingRespond(rcRespondParams.sessionId, body);

    const rcPeerReqParams = matchPathFn(pathname, "/api/remote-control/peers/:friendId/request");
    if (rcPeerReqParams?.friendId) return onRemoteControlPeerRequest(rcPeerReqParams.friendId);

    const rcPeerActParams = matchPathFn(pathname, "/api/remote-control/peers/:friendId/action");
    if (rcPeerActParams?.friendId) return onRemoteControlPeerAction(rcPeerActParams.friendId, body);

    const rcPeerEndParams = matchPathFn(pathname, "/api/remote-control/peers/:friendId/end");
    if (rcPeerEndParams?.friendId) return onRemoteControlPeerEnd(rcPeerEndParams.friendId, body);

    return { handled: false };
  };

  const handleRequest = async (
    method: string,
    pathname: string,
    body: Record<string, unknown> = {},
    searchParams?: URLSearchParams,
  ): Promise<ExtRouteResult> => {
    const upper = method.toUpperCase();
    if (upper === "GET") return handleGet(pathname, searchParams);
    return handleMutation(upper, pathname, body);
  };

  return { sync, handleGet, handleMutation, handleRequest };
}

export function handleP2pAndMiniAppGetRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  pathname: string,
  searchParams?: URLSearchParams,
): Promise<ExtRouteResult> {
  return registerP2pAndMiniAppRoutes(null, { store, p2p }).handleGet(pathname, searchParams);
}

export function handleP2pAndMiniAppMutationRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  matchPath?: (p: string, pat: string) => Record<string, string> | null,
): Promise<ExtRouteResult> {
  return registerP2pAndMiniAppRoutes(null, { store, p2p }).handleMutation(method, pathname, body, matchPath);
}
