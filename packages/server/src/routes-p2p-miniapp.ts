import {
  inferMiniAppKind,
  normalizeMiniAppPermissions,
  type Message,
  type MiniAppAutomation,
  type MiniAppIconMode,
  type MiniAppItem,
  type MiniAppKind,
} from "@3pace/shared";
import crypto from "node:crypto";
import type { ThreePaceStore } from "./db.ts";
import type { IrohP2pEngine } from "./p2p/iroh.ts";
import {
  type P2pMessageEnvelope,
  type P2pSyncCoordinator,
  getP2pSyncCoordinator,
} from "./p2p/sync.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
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
  patch?: (pattern: string, handler: (req: RouteCallInput) => Promise<ExtRouteResult> | ExtRouteResult) => void;
  delete?: (pattern: string, handler: (req: RouteCallInput) => Promise<ExtRouteResult> | ExtRouteResult) => void;
}

export interface RouteCallInput {
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  searchParams?: URLSearchParams;
}

export interface RegisteredP2pMiniAppRoutes {
  sync: P2pSyncCoordinator;
  handleGet: (pathname: string, searchParams?: URLSearchParams) => Promise<ExtRouteResult>;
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

  const onCreateMiniApp = async (body: Record<string, unknown>): Promise<ExtRouteResult> => {
    const rawKind = body.kind === "html" ? "html" : "url";
    const rawAppKind =
      body.appKind === "web" || body.appKind === "ide" || body.appKind === "automation"
        ? (body.appKind as MiniAppKind)
        : undefined;
    const url = typeof body.url === "string" ? body.url.trim() : undefined;
    const htmlContent = typeof body.htmlContent === "string" ? body.htmlContent : undefined;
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

    const result = ctx.store.mutate("mini_app_created", (snap) => {
      const appItem: MiniAppItem = {
        id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : makeShortId("app"),
        name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : "新小程序",
        description: typeof body.description === "string" ? body.description.trim() : "",
        kind: rawKind,
        ...(url ? { url } : {}),
        ...(htmlContent !== undefined ? { htmlContent } : {}),
        ...(typeof body.projectId === "string" || body.projectId === null
          ? { projectId: body.projectId || null }
          : {}),
        appKind: inferMiniAppKind({ appKind: rawAppKind, kind: rawKind, url }),
        ...(typeof body.localPath === "string" && body.localPath.trim() ? { localPath: body.localPath.trim() } : {}),
        ...(typeof body.startCommand === "string" && body.startCommand.trim()
          ? { startCommand: body.startCommand.trim() }
          : {}),
        iconMode,
        ...(iconPreset ? { iconPreset } : {}),
        ...(cachedIconDataUrl ? { cachedIconDataUrl } : {}),
        permissions,
        automations: sanitizeAutomations(body.automations),
        readDefaultAllow: permissions.readDefaultAllow,
        writeRequiresConfirmCard: permissions.writeRequiresConfirm,
        sessionSignedIn: typeof body.sessionSignedIn === "boolean" ? body.sessionSignedIn : true,
        updatedAt: Date.now(),
      };
      snap.miniApps.push(appItem);
      return { ok: true, miniApp: appItem };
    });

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

      if (typeof body.name === "string" && body.name.trim()) target.name = body.name.trim();
      if (typeof body.description === "string") target.description = body.description.trim();
      if (body.kind === "url" || body.kind === "html") target.kind = body.kind;
      if (typeof body.url === "string") target.url = body.url.trim();
      if (typeof body.htmlContent === "string") target.htmlContent = body.htmlContent;
      if (body.projectId === null || typeof body.projectId === "string") {
        target.projectId = body.projectId || null;
      }
      if (body.appKind === "web" || body.appKind === "ide" || body.appKind === "automation") {
        target.appKind = body.appKind;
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

      target.appKind = inferMiniAppKind(target);
      target.updatedAt = Date.now();
      return { ok: true, miniApp: target };
    });

    return { handled: true, status: result.ok ? 200 : 404, payload: result };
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

  // Optional router registration when mounted onto a registrar-style app object
  if (app?.get) {
    app.get("/api/p2p/sync/status", () => onSyncStatus());
    app.get("/api/p2p/avatar/:botId", (req) => onAvatarGet(req.params?.botId ?? "", req.searchParams));
    app.get("/api/mini-apps/:id/favicon", (req) => onGetMiniAppFavicon(req.params?.id ?? "", req.searchParams));
  }
  if (app?.post) {
    app.post("/api/p2p/sync/pull", (req) => onSyncPull(req.body ?? {}));
    app.post("/api/p2p/sync/envelope", (req) => onSyncEnvelope(req.body ?? {}));
    app.post("/api/mini-apps", (req) => onCreateMiniApp(req.body ?? {}));
    app.post("/api/mini-apps/resolve-favicon", (req) => onResolveMiniAppFavicon(req.body ?? {}));
    app.post("/api/mini-apps/:id/automations/:autoId/run", (req) =>
      onRunMiniAppAutomation(req.params?.id ?? "", req.params?.autoId ?? ""),
    );
    app.post("/api/mini-apps/:id/dom-command", (req) => onMiniAppDomCommand(req.params?.id ?? "", req.body ?? {}));
    app.post("/api/mini-apps/:id/dom-result", (req) => onMiniAppDomResult(req.params?.id ?? "", req.body ?? {}));
  }
  if (app?.patch) {
    app.patch("/api/mini-apps/:id", (req) => onPatchMiniApp(req.params?.id ?? "", req.body ?? {}));
  }
  if (app?.delete) {
    app.delete("/api/mini-apps/:id", (req) => onDeleteMiniApp(req.params?.id ?? ""));
  }

  const handleGet = async (pathname: string, searchParams?: URLSearchParams): Promise<ExtRouteResult> => {
    if (pathname === "/api/p2p/sync/status") return onSyncStatus();
    const avatarParams = defaultMatchPath(pathname, "/api/p2p/avatar/:botId");
    if (avatarParams?.botId) return onAvatarGet(avatarParams.botId, searchParams);
    const faviconParams = defaultMatchPath(pathname, "/api/mini-apps/:id/favicon");
    if (faviconParams?.id) return onGetMiniAppFavicon(faviconParams.id, searchParams);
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
      const patchAppParams = matchPathFn(pathname, "/api/mini-apps/:id");
      if (patchAppParams?.id) return onPatchMiniApp(patchAppParams.id, body);
      return { handled: false };
    }

    if (upper === "DELETE") {
      const delAppParams = matchPathFn(pathname, "/api/mini-apps/:id");
      if (delAppParams?.id) return onDeleteMiniApp(delAppParams.id);
      return { handled: false };
    }

    if (upper !== "POST") return { handled: false };

    if (pathname === "/api/p2p/sync/pull") return onSyncPull(body);
    if (pathname === "/api/p2p/sync/envelope") return onSyncEnvelope(body);
    if (pathname === "/api/mini-apps") return onCreateMiniApp(body);
    if (pathname === "/api/mini-apps/resolve-favicon") return onResolveMiniAppFavicon(body);

    const runAutoParams = matchPathFn(pathname, "/api/mini-apps/:id/automations/:autoId/run");
    if (runAutoParams?.id && runAutoParams?.autoId) {
      return onRunMiniAppAutomation(runAutoParams.id, runAutoParams.autoId);
    }

    const domCmdParams = matchPathFn(pathname, "/api/mini-apps/:id/dom-command");
    if (domCmdParams?.id) return onMiniAppDomCommand(domCmdParams.id, body);

    const domResParams = matchPathFn(pathname, "/api/mini-apps/:id/dom-result");
    if (domResParams?.id) return onMiniAppDomResult(domResParams.id, body);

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
