import type { IncomingMessage, ServerResponse } from "node:http";
import type { ThreePaceStore } from "../db.ts";
import { requireTrustedActor } from "../file-center-guards.ts";
import {
  browserHandoffManager,
  HandoffError,
  redactHandoffStatus,
  type BrowserHandoffManager,
  type CurrentPageState,
  type HandoffNextAction,
  type HandoffReason,
  type HandoffSuccessCriteria,
} from "../runtime/browser-handoff.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { sendJson } from "./http.ts";

export interface BrowserHandoffRouteCtx {
  store: ThreePaceStore;
  manager?: BrowserHandoffManager;
  remoteAccess?: RemoteAccessConfig;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function guardTrustedLocalActor(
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
  if (!gate.ok || !gate.actor.isLocal) {
    sendJson(res, 403, {
      ok: false,
      code: "FORBIDDEN",
      error: "Remote peers are not authorized to access browser handoff",
    });
    return false;
  }
  return true;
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
    if (!guardTrustedLocalActor(ctx, req, res, url)) return true;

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

  if (method === "POST" && pathname === "/api/browser/handoff/takeover") {
    if (!guardTrustedLocalActor(ctx, req, res, url)) return true;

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
    if (!guardTrustedLocalActor(ctx, req, res, url)) return true;

    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const rawPageState = body.currentPageState;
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
