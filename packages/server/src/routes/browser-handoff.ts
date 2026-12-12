import type { IncomingMessage, ServerResponse } from "node:http";
import type { ThreePaceStore } from "../db.ts";
import { requireTrustedActor } from "../file-center-guards.ts";
import {
  browserHandoffManager,
  HandoffError,
  redactHandoffStatus,
  type BrowserDriver,
  type BrowserHandoffManager,
  type CurrentPageState,
  type HandoffNextAction,
  type HandoffReason,
  type HandoffStatus,
  type HandoffSuccessCriteria,
  type PublicHandoffStatus,
} from "../runtime/browser-handoff.ts";
import {
  captureLiveBrowserScreenshot,
  getLiveBrowserStatus,
  type LiveBrowserScreenshotResult,
} from "../runtime/live-browser.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { sendJson } from "./http.ts";

export interface LiveInputActionRequest {
  roomId: string;
  sessionId: string;
  tabId?: string;
  action: "click" | "type" | "wheel" | "key";
  x?: number;
  y?: number;
  button?: "left" | "right" | "middle";
  text?: string;
  deltaX?: number;
  deltaY?: number;
  key?: string;
}

export interface LiveInputActionResponse {
  ok: boolean;
  url?: string;
  title?: string;
  focusedEditable?: boolean;
  error?: string;
}

export interface BrowserHandoffRouteCtx {
  store: ThreePaceStore;
  manager?: BrowserHandoffManager;
  remoteAccess?: RemoteAccessConfig;
  captureFrame?: (opts: {
    roomId: string;
    format: "jpeg" | "png";
    quality: number;
  }) => Promise<LiveBrowserScreenshotResult>;
  dispatchHumanInput?: (req: LiveInputActionRequest) => Promise<LiveInputActionResponse>;
}

const DEFAULT_REMOTE_ACCESS: RemoteAccessConfig = {
  tunnelEnabled: false,
  customDomain: "",
  pairToken: "",
  requireLanAuth: true,
  remoteControlEnabled: false,
};

const VALID_HANDOFF_REASONS = new Set<HandoffReason>([
  "login_required",
  "captcha_required",
  "otp_manual",
  "user_takeover",
  "sensitive_confirm",
]);

const LIVE_FRAME_COALESCE_MS = 250;
const LIVE_FRAME_CACHE_TTL_MS = 5_000;
const LIVE_FRAME_CACHE_MAX_ENTRIES = 32;
const DEFAULT_VIEWPORT_WIDTH = 1280;
const DEFAULT_VIEWPORT_HEIGHT = 800;

interface CachedLiveFrame {
  at: number;
  shot: LiveBrowserScreenshotResult;
}

const liveFrameCache = new Map<string, CachedLiveFrame>();
const liveFrameInFlight = new Map<string, Promise<LiveBrowserScreenshotResult>>();
const liveViewportByRoom = new Map<string, { width: number; height: number }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeRoomKey(raw?: string | null): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed || "default";
}

function guardTrustedActor(
  ctx: BrowserHandoffRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): boolean {
  const gate = requireTrustedActor({
    store: ctx.store,
    req,
    url,
    remoteAccess: ctx.remoteAccess ?? DEFAULT_REMOTE_ACCESS,
  });
  if (!gate.ok) {
    sendJson(res, 403, {
      ok: false,
      code: "FORBIDDEN",
      error: "Untrusted callers are not authorized to access browser handoff",
    });
    return false;
  }
  return true;
}

interface ResolvedRoomHandoff {
  handoff: HandoffStatus | null;
  roomMismatch: boolean;
}

function resolveRoomHandoff(
  manager: BrowserHandoffManager,
  roomId: string,
  sessionId?: string,
  hasExplicitRoomId = true,
): ResolvedRoomHandoff {
  const trimmedSession = typeof sessionId === "string" ? sessionId.trim() : "";
  if (trimmedSession) {
    const found = manager.getStatus(trimmedSession);
    if (!found) return { handoff: null, roomMismatch: false };
    if (hasExplicitRoomId && found.roomId !== roomId) {
      return { handoff: null, roomMismatch: true };
    }
    return { handoff: found, roomMismatch: false };
  }
  const statuses = manager.listStatuses(roomId);
  return {
    handoff: statuses.find((s) => s.driver === "human") ?? statuses[0] ?? null,
    roomMismatch: false,
  };
}

function normalizeFrameQuality(rawQuality: number): number {
  return Number.isFinite(rawQuality) ? Math.max(15, Math.min(95, Math.round(rawQuality))) : 68;
}

function pruneLiveFrameCache(now: number): void {
  for (const [key, entry] of liveFrameCache) {
    if (now - entry.at > LIVE_FRAME_CACHE_TTL_MS) {
      liveFrameCache.delete(key);
    }
  }
  while (liveFrameCache.size > LIVE_FRAME_CACHE_MAX_ENTRIES) {
    const oldestKey = liveFrameCache.keys().next().value;
    if (oldestKey === undefined) break;
    liveFrameCache.delete(oldestKey);
  }
}

function resolveEffectiveDriver(
  handoff: HandoffStatus | null,
  shot: LiveBrowserScreenshotResult,
): BrowserDriver {
  if (handoff) return handoff.driver;
  if (shot.ok && (shot.activeBotName || shot.lastAiAction)) return "ai";
  return "idle";
}

async function captureCoalescedFrame(
  ctx: BrowserHandoffRouteCtx,
  roomId: string,
  format: "jpeg" | "png",
  quality: number,
): Promise<{ shot: LiveBrowserScreenshotResult; updatedAt: number }> {
  const normalizedQuality = normalizeFrameQuality(quality);
  const key = `${roomId}:${format}:${normalizedQuality}`;
  const now = Date.now();
  pruneLiveFrameCache(now);
  const cached = liveFrameCache.get(key);
  if (cached && now - cached.at < LIVE_FRAME_COALESCE_MS) {
    // Refresh LRU recency
    liveFrameCache.delete(key);
    liveFrameCache.set(key, cached);
    return { shot: cached.shot, updatedAt: cached.at };
  }

  let inFlight = liveFrameInFlight.get(key);
  if (!inFlight) {
    const captureFn = ctx.captureFrame ?? captureLiveBrowserScreenshot;
    inFlight = captureFn({ roomId, format, quality: normalizedQuality }).finally(() => {
      if (liveFrameInFlight.get(key) === inFlight) {
        liveFrameInFlight.delete(key);
      }
    });
    liveFrameInFlight.set(key, inFlight);
  }

  const shot = await inFlight;
  const capturedAt = Date.now();
  if (shot.ok && shot.dataUrl) {
    liveFrameCache.delete(key);
    liveFrameCache.set(key, { at: capturedAt, shot });
    pruneLiveFrameCache(capturedAt);
    if (
      typeof shot.width === "number" &&
      shot.width > 0 &&
      typeof shot.height === "number" &&
      shot.height > 0
    ) {
      liveViewportByRoom.set(roomId, { width: shot.width, height: shot.height });
    }
  }
  return { shot, updatedAt: capturedAt };
}

function invalidateRoomFrameCache(roomId: string): void {
  const prefix = `${roomId}:`;
  for (const key of liveFrameCache.keys()) {
    if (key.startsWith(prefix)) {
      liveFrameCache.delete(key);
    }
  }
}

async function forwardHumanInputToElectronBridge(
  req: LiveInputActionRequest,
): Promise<LiveInputActionResponse> {
  const bridgeUrl = process.env.THREE_PACE_ELECTRON_BRIDGE_URL?.trim()?.replace(/\/+$/, "");
  const bridgeToken = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN?.trim();
  if (!bridgeUrl || !bridgeToken) {
    return {
      ok: false,
      error: "Mac 桌面端浏览器桥接未连接，请在桌面端打开 3pace.app 后重试",
    };
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-ThreePace-Bridge-Token": bridgeToken,
    Authorization: `Bearer ${bridgeToken}`,
  };
  const payload: Record<string, unknown> = {
    roomId: req.roomId,
    action: req.action,
    ...(req.tabId ? { tabId: req.tabId } : {}),
    ...(typeof req.x === "number" ? { x: req.x } : {}),
    ...(typeof req.y === "number" ? { y: req.y } : {}),
    ...(req.button ? { button: req.button } : {}),
    ...(typeof req.text === "string" ? { text: req.text } : {}),
    ...(typeof req.deltaX === "number" ? { deltaX: req.deltaX } : {}),
    ...(typeof req.deltaY === "number" ? { deltaY: req.deltaY } : {}),
    ...(typeof req.key === "string" ? { key: req.key } : {}),
  };

  try {
    const webviewRes = await fetch(`${bridgeUrl}/browser-webview/action`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (webviewRes.ok) {
      const json = (await webviewRes.json().catch(() => null)) as
        | (LiveInputActionResponse & { attached?: boolean })
        | null;
      if (json && json.attached === true) {
        return json;
      }
    }
  } catch {
    // Fall through to /browser/action
  }

  try {
    const hostRes = await fetch(`${bridgeUrl}/browser/action`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await hostRes.json().catch(() => null)) as LiveInputActionResponse | null;
    if (json && typeof json.ok === "boolean") {
      return json;
    }
    return {
      ok: hostRes.ok,
      ...(hostRes.ok ? {} : { error: `Electron bridge HTTP ${hostRes.status}` }),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function handleBrowserHandoffRoutes(
  ctx: BrowserHandoffRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const manager = ctx.manager ?? browserHandoffManager;

  if (method === "GET" && pathname === "/api/browser/handoff/status") {
    if (!guardTrustedActor(ctx, req, res, url)) return true;

    const sessionId = (url.searchParams.get("sessionId") ?? "").trim();
    const roomId = (url.searchParams.get("roomId") ?? "").trim();
    if (sessionId) {
      const raw = manager.getStatus(sessionId);
      const status = raw ? redactHandoffStatus(raw) : null;
      sendJson(res, 200, { ok: true, status });
      return true;
    }
    const statuses = manager.listStatuses(roomId || undefined).map(redactHandoffStatus);
    const status = statuses.find((s) => s.driver === "human") ?? statuses[0] ?? null;
    sendJson(res, 200, { ok: true, status, statuses });
    return true;
  }

  if (method === "GET" && pathname === "/api/browser/live-frame") {
    if (!guardTrustedActor(ctx, req, res, url)) return true;

    const rawRoomId = (url.searchParams.get("roomId") ?? "").trim();
    const roomId = normalizeRoomKey(rawRoomId);
    const sessionIdParam = (url.searchParams.get("sessionId") ?? "").trim();
    const { handoff, roomMismatch } = resolveRoomHandoff(
      manager,
      roomId,
      sessionIdParam || undefined,
      Boolean(rawRoomId),
    );
    if (roomMismatch) {
      sendJson(res, 409, {
        ok: false,
        code: "ROOM_SESSION_MISMATCH",
        error: `Session ${sessionIdParam} does not belong to room ${roomId}`,
      });
      return true;
    }
    const targetRoomId = handoff?.roomId ?? roomId;
    const rawFormat = url.searchParams.get("format");
    const format: "jpeg" | "png" = rawFormat === "png" ? "png" : "jpeg";
    const rawQuality = Number(url.searchParams.get("quality") ?? "68");
    const quality = normalizeFrameQuality(rawQuality);
    const wantsRawImage =
      url.searchParams.get("raw") === "1" ||
      url.searchParams.get("raw") === "true" ||
      (typeof req.headers.accept === "string" &&
        req.headers.accept.includes("image/jpeg") &&
        !req.headers.accept.includes("application/json"));

    const { shot, updatedAt } = await captureCoalescedFrame(ctx, targetRoomId, format, quality);
    const driver = resolveEffectiveDriver(handoff, shot);
    const publicHandoff: PublicHandoffStatus | null = handoff ? redactHandoffStatus(handoff) : null;

    if (wantsRawImage && shot.ok && shot.dataUrl) {
      const commaIdx = shot.dataUrl.indexOf(",");
      if (commaIdx > 0) {
        const mimeMatch = /^data:(image\/[a-zA-Z0-9.+-]+);base64$/i.exec(shot.dataUrl.slice(0, commaIdx));
        const mime = mimeMatch?.[1] ?? (format === "png" ? "image/png" : "image/jpeg");
        const buf = Buffer.from(shot.dataUrl.slice(commaIdx + 1), "base64");
        res.writeHead(200, {
          "Content-Type": mime,
          "Content-Length": String(buf.length),
          "Cache-Control": "no-store",
          "X-Browser-Driver": driver,
          "X-Browser-Updated-At": String(updatedAt),
        });
        res.end(buf);
        return true;
      }
    }

    sendJson(res, 200, {
      ok: Boolean(shot.ok && shot.dataUrl),
      running: Boolean(shot.ok && shot.dataUrl),
      dataUrl: shot.dataUrl ?? null,
      url: shot.url ?? "",
      title: shot.title ?? "",
      width: shot.width ?? liveViewportByRoom.get(targetRoomId)?.width ?? DEFAULT_VIEWPORT_WIDTH,
      height: shot.height ?? liveViewportByRoom.get(targetRoomId)?.height ?? DEFAULT_VIEWPORT_HEIGHT,
      driver,
      sessionId: handoff?.sessionId ?? null,
      activeBotName: shot.activeBotName ?? null,
      handoff: publicHandoff,
      updatedAt,
      ...(shot.ok ? {} : { error: shot.error ?? "Live browser frame unavailable" }),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/browser/live-input") {
    if (!guardTrustedActor(ctx, req, res, url)) return true;

    const rawRoomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
    const roomId = normalizeRoomKey(rawRoomId);
    const sessionIdParam = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const { handoff, roomMismatch } = resolveRoomHandoff(
      manager,
      roomId,
      sessionIdParam || undefined,
      Boolean(rawRoomId),
    );

    if (roomMismatch) {
      sendJson(res, 409, {
        ok: false,
        code: "ROOM_SESSION_MISMATCH",
        error: `Session ${sessionIdParam} does not belong to room ${roomId}`,
      });
      return true;
    }

    if (!handoff || handoff.driver !== "human") {
      sendJson(res, 409, {
        ok: false,
        code: "wrong_driver",
        error: "Live input is only allowed while driver is 'human'",
      });
      return true;
    }

    const dispatchRoomId = handoff.roomId;

    const rawKind =
      typeof body.kind === "string"
        ? body.kind.trim().toLowerCase()
        : typeof body.action === "string"
          ? body.action.trim().toLowerCase()
          : "";
    const tabId = typeof body.tabId === "string" && body.tabId.trim() ? body.tabId.trim() : undefined;

    const cachedVp = liveViewportByRoom.get(dispatchRoomId);
    const vpWidth =
      typeof body.viewportWidth === "number" && Number.isFinite(body.viewportWidth) && body.viewportWidth > 0
        ? body.viewportWidth
        : cachedVp?.width ?? DEFAULT_VIEWPORT_WIDTH;
    const vpHeight =
      typeof body.viewportHeight === "number" && Number.isFinite(body.viewportHeight) && body.viewportHeight > 0
        ? body.viewportHeight
        : cachedVp?.height ?? DEFAULT_VIEWPORT_HEIGHT;

    let actionReq: LiveInputActionRequest | null = null;

    if (rawKind === "tap" || rawKind === "click") {
      let x: number | null = null;
      let y: number | null = null;
      if (
        typeof body.nx === "number" &&
        Number.isFinite(body.nx) &&
        typeof body.ny === "number" &&
        Number.isFinite(body.ny)
      ) {
        const nx = Math.max(0, Math.min(1, body.nx));
        const ny = Math.max(0, Math.min(1, body.ny));
        x = Math.round(nx * vpWidth);
        y = Math.round(ny * vpHeight);
      } else if (
        typeof body.x === "number" &&
        Number.isFinite(body.x) &&
        typeof body.y === "number" &&
        Number.isFinite(body.y)
      ) {
        x = Math.round(body.x);
        y = Math.round(body.y);
      }
      if (x === null || y === null) {
        sendJson(res, 400, { ok: false, error: "tap requires normalized (nx, ny) or pixel (x, y)" });
        return true;
      }
      const rawButton = typeof body.button === "string" ? body.button.trim() : "left";
      const button: "left" | "right" | "middle" =
        rawButton === "right" || rawButton === "middle" ? rawButton : "left";
      actionReq = {
        roomId: dispatchRoomId,
        sessionId: handoff.sessionId,
        ...(tabId ? { tabId } : {}),
        action: "click",
        x,
        y,
        button,
      };
    } else if (rawKind === "type_text" || rawKind === "type") {
      const text = typeof body.text === "string" ? body.text : "";
      if (!text) {
        sendJson(res, 400, { ok: false, error: "type_text requires non-empty text" });
        return true;
      }
      actionReq = {
        roomId: dispatchRoomId,
        sessionId: handoff.sessionId,
        ...(tabId ? { tabId } : {}),
        action: "type",
        text: text.slice(0, 4096),
      };
    } else if (rawKind === "scroll" || rawKind === "wheel") {
      const deltaY = typeof body.deltaY === "number" && Number.isFinite(body.deltaY) ? Math.round(body.deltaY) : 0;
      const deltaX = typeof body.deltaX === "number" && Number.isFinite(body.deltaX) ? Math.round(body.deltaX) : 0;
      if (deltaY === 0 && deltaX === 0) {
        sendJson(res, 400, { ok: false, error: "scroll requires non-zero deltaY or deltaX" });
        return true;
      }
      actionReq = {
        roomId: dispatchRoomId,
        sessionId: handoff.sessionId,
        ...(tabId ? { tabId } : {}),
        action: "wheel",
        deltaX,
        deltaY,
      };
    } else if (rawKind === "key" || rawKind === "press") {
      const key = typeof body.key === "string" ? body.key.trim() : "";
      if (!key) {
        sendJson(res, 400, { ok: false, error: "key requires non-empty key name" });
        return true;
      }
      actionReq = {
        roomId: dispatchRoomId,
        sessionId: handoff.sessionId,
        ...(tabId ? { tabId } : {}),
        action: "key",
        key: key.slice(0, 64),
      };
    } else {
      sendJson(res, 400, {
        ok: false,
        error: "Unsupported live-input kind; expected tap, type_text, scroll, or key",
      });
      return true;
    }

    const executor = ctx.dispatchHumanInput ?? forwardHumanInputToElectronBridge;
    const result = await executor(actionReq);
    invalidateRoomFrameCache(dispatchRoomId);
    sendJson(res, result.ok ? 200 : 502, {
      ...result,
      driver: handoff.driver,
      sessionId: handoff.sessionId,
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/browser/handoff/takeover") {
    if (!guardTrustedActor(ctx, req, res, url)) return true;

    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
    const rawNextAction = body.nextAction;
    const rawCriteria = body.successCriteria;

    if (
      !sessionId ||
      !roomId ||
      !isRecord(rawNextAction) ||
      typeof rawNextAction.summary !== "string" ||
      !rawNextAction.summary.trim() ||
      !isRecord(rawCriteria)
    ) {
      sendJson(res, 400, {
        ok: false,
        error: "sessionId, roomId, nextAction.summary, and successCriteria are required",
      });
      return true;
    }

    const nextAction: HandoffNextAction = {
      tool: typeof rawNextAction.tool === "string" ? rawNextAction.tool.trim() : "browser_action",
      ...(isRecord(rawNextAction.args) ? { args: rawNextAction.args } : {}),
      summary: rawNextAction.summary.trim(),
    };

    const successCriteria: HandoffSuccessCriteria = {
      ...(typeof rawCriteria.urlPattern === "string" && rawCriteria.urlPattern.trim()
        ? { urlPattern: rawCriteria.urlPattern.trim() }
        : {}),
      ...(Array.isArray(rawCriteria.selectorPresent)
        ? {
            selectorPresent: rawCriteria.selectorPresent.filter(
              (s): s is string => typeof s === "string" && s.trim().length > 0,
            ),
          }
        : {}),
      ...(Array.isArray(rawCriteria.selectorAbsent)
        ? {
            selectorAbsent: rawCriteria.selectorAbsent.filter(
              (s): s is string => typeof s === "string" && s.trim().length > 0,
            ),
          }
        : {}),
      ...(typeof rawCriteria.titleIncludes === "string" && rawCriteria.titleIncludes.trim()
        ? { titleIncludes: rawCriteria.titleIncludes.trim() }
        : {}),
    };

    const rawReason = typeof body.reason === "string" ? (body.reason.trim() as HandoffReason) : "user_takeover";
    const reason: HandoffReason = VALID_HANDOFF_REASONS.has(rawReason) ? rawReason : "user_takeover";
    const stepIndex =
      typeof body.stepIndex === "number" && Number.isFinite(body.stepIndex) ? Math.max(0, Math.floor(body.stepIndex)) : 0;

    try {
      const status = manager.takeover({
        sessionId,
        roomId,
        stepIndex,
        nextAction,
        ...(typeof body.expectedUrlPattern === "string" && body.expectedUrlPattern.trim()
          ? { expectedUrlPattern: body.expectedUrlPattern.trim() }
          : {}),
        ...(typeof body.expectedSelector === "string" && body.expectedSelector.trim()
          ? { expectedSelector: body.expectedSelector.trim() }
          : {}),
        successCriteria,
        reason,
      });
      sendJson(res, 200, { ok: true, status });
    } catch (err) {
      if (err instanceof HandoffError && err.code === "wrong_driver") {
        sendJson(res, 409, { ok: false, code: err.code, error: err.message });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 400, { ok: false, error: message });
      }
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/browser/handoff/handback") {
    if (!guardTrustedActor(ctx, req, res, url)) return true;

    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    let rawPageState = body.currentPageState;

    if (sessionId && (!isRecord(rawPageState) || typeof rawPageState.url !== "string" || !rawPageState.url.trim())) {
      const existing = manager.getStatus(sessionId);
      if (existing) {
        const liveStatus = await getLiveBrowserStatus(ctx.store.dataDir, { roomId: existing.roomId }).catch(() => null);
        if (liveStatus?.url) {
          rawPageState = {
            ...(isRecord(rawPageState) ? rawPageState : {}),
            url: liveStatus.url,
            ...(liveStatus.title ? { title: liveStatus.title } : {}),
          };
        }
      }
    }

    if (!sessionId || !isRecord(rawPageState) || typeof rawPageState.url !== "string") {
      sendJson(res, 400, {
        ok: false,
        error: "sessionId and currentPageState.url are required",
      });
      return true;
    }

    const currentPageState: CurrentPageState = {
      url: rawPageState.url,
      ...(typeof rawPageState.title === "string" ? { title: rawPageState.title } : {}),
      ...(typeof rawPageState.httpStatus === "number" && Number.isFinite(rawPageState.httpStatus)
        ? { httpStatus: rawPageState.httpStatus }
        : {}),
      ...(typeof rawPageState.navigationError === "string"
        ? { navigationError: rawPageState.navigationError }
        : {}),
      ...(Array.isArray(rawPageState.presentSelectors)
        ? {
            presentSelectors: rawPageState.presentSelectors.filter(
              (s): s is string => typeof s === "string",
            ),
          }
        : {}),
      ...(typeof rawPageState.inspectionFailed === "boolean"
        ? { inspectionFailed: rawPageState.inspectionFailed }
        : {}),
      ...(typeof rawPageState.bodyTextSample === "string"
        ? { bodyTextSample: rawPageState.bodyTextSample.slice(0, 2048) }
        : {}),
    };

    try {
      const result = manager.handBackToAi(sessionId, currentPageState);
      sendJson(res, 200, { ok: true, result });
    } catch (err) {
      if (err instanceof HandoffError) {
        const statusCode = err.code === "not_found" ? 404 : err.code === "wrong_driver" ? 409 : 400;
        sendJson(res, statusCode, { ok: false, code: err.code, error: err.message });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 400, { ok: false, error: message });
      }
    }
    return true;
  }

  return false;
}
