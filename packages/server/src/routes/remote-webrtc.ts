import type { IncomingMessage, ServerResponse } from "node:http";
import type { ThreePaceStore } from "../db.ts";
import { requireTrustedActor } from "../file-center-guards.ts";
import type { P2pSyncCoordinator } from "../p2p/sync.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import {
  remoteWebRtcSignaling,
  type PostWebRtcSignalInput,
  type RemoteWebRtcSignalingStore,
  type WebRtcSignalKind,
  type WebRtcSignalRole,
} from "../runtime/remote-webrtc-signaling.ts";
import { readJsonBody, sendJson } from "./http.ts";

export interface RemoteWebRtcRouteCtx {
  store: ThreePaceStore;
  p2pSync?: Pick<
    P2pSyncCoordinator,
    "sendPeerRemoteControlRtcSignal" | "pollPeerRemoteControlRtcSignal"
  >;
  remoteAccess?: RemoteAccessConfig;
  signaling?: RemoteWebRtcSignalingStore;
}

const DEFAULT_REMOTE_ACCESS: RemoteAccessConfig = {
  tunnelEnabled: false,
  customDomain: "",
  pairToken: "",
  requireLanAuth: true,
  remoteControlEnabled: false,
};

function guardTrustedLocalActor(
  ctx: RemoteWebRtcRouteCtx,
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
      error: "Remote actors are not authorized to access local WebRTC signaling",
    });
    return false;
  }
  return true;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

export async function handleRemoteWebRtcRoutes(
  ctx: RemoteWebRtcRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  preParsedBody?: Record<string, unknown>,
): Promise<boolean> {
  if (pathname !== "/api/remote-control/rtc-signal" && pathname !== "/api/remote-control/rtc-pending") {
    return false;
  }

  if (!guardTrustedLocalActor(ctx, req, res, url)) {
    return true;
  }

  const signaling = ctx.signaling ?? remoteWebRtcSignaling;

  if (method === "GET" && pathname === "/api/remote-control/rtc-pending") {
    sendJson(res, 200, {
      ok: true,
      offers: signaling.listPendingOffers(),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/remote-control/rtc-signal") {
    let body: Record<string, unknown>;
    if (preParsedBody) {
      body = preParsedBody;
    } else {
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "invalid_json" });
        return true;
      }
    }

    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const role = body.role as WebRtcSignalRole;
    const kind = body.kind as WebRtcSignalKind;
    const target = body.target === "peer" ? "peer" : "local";
    const friendId = typeof body.friendId === "string" ? body.friendId.trim() : "";

    if (!sessionId) {
      sendJson(res, 400, { ok: false, error: "missing_session_id" });
      return true;
    }
    if (role !== "viewer" && role !== "host") {
      sendJson(res, 400, { ok: false, error: "invalid_role" });
      return true;
    }
    if (kind !== "offer" && kind !== "answer" && kind !== "ice" && kind !== "bye") {
      sendJson(res, 400, { ok: false, error: "invalid_signal_kind" });
      return true;
    }

    const signalPayload: PostWebRtcSignalInput = {
      role,
      kind,
      ...(typeof body.sdp === "string" ? { sdp: body.sdp } : {}),
      ...(isPlainRecord(body.candidate) ? { candidate: body.candidate } : {}),
      ...(typeof body.display === "number" && Number.isInteger(body.display) ? { display: body.display } : {}),
    };

    if (target === "peer") {
      if (!friendId) {
        sendJson(res, 400, { ok: false, error: "missing_friend_id" });
        return true;
      }
      if (!ctx.p2pSync) {
        sendJson(res, 503, { ok: false, error: "p2p_sync_unavailable" });
        return true;
      }
      const peerRes = await ctx.p2pSync.sendPeerRemoteControlRtcSignal(friendId, {
        sessionId,
        ...signalPayload,
      });
      const status =
        typeof peerRes.statusCode === "number" && Number.isFinite(peerRes.statusCode)
          ? peerRes.statusCode
          : peerRes.ok === true
            ? 200
            : 400;
      sendJson(res, status, peerRes);
      return true;
    }

    const result = signaling.postSignal(sessionId, signalPayload);
    sendJson(res, result.statusCode ?? (result.ok ? 200 : 400), result);
    return true;
  }

  if (method === "GET" && pathname === "/api/remote-control/rtc-signal") {
    const sessionId = (url.searchParams.get("sessionId") ?? "").trim();
    const rawRole = (url.searchParams.get("role") ?? "").trim();
    const role: WebRtcSignalRole = rawRole === "host" ? "host" : "viewer";
    if (!sessionId) {
      sendJson(res, 400, { ok: false, error: "missing_session_id" });
      return true;
    }
    if (rawRole !== "host" && rawRole !== "viewer") {
      sendJson(res, 400, { ok: false, error: "invalid_role" });
      return true;
    }

    const rawSince = url.searchParams.get("since") ?? url.searchParams.get("sinceSeq");
    const sinceSeq = rawSince !== null && /^\d+$/.test(rawSince) ? Number(rawSince) : 0;
    const rawWait = url.searchParams.get("waitMs");
    const waitMs = rawWait !== null && Number.isFinite(Number(rawWait)) ? Number(rawWait) : 0;
    const haveSdp = url.searchParams.get("haveSdp") === "1" || url.searchParams.get("haveSdp") === "true";
    const target = url.searchParams.get("target") === "peer" ? "peer" : "local";
    const friendId = (url.searchParams.get("friendId") ?? "").trim();

    if (target === "peer") {
      if (!friendId) {
        sendJson(res, 400, { ok: false, error: "missing_friend_id" });
        return true;
      }
      if (!ctx.p2pSync) {
        sendJson(res, 503, { ok: false, error: "p2p_sync_unavailable" });
        return true;
      }
      const peerRes = await ctx.p2pSync.pollPeerRemoteControlRtcSignal(friendId, {
        sessionId,
        role,
        sinceSeq,
        waitMs,
        haveSdp,
      });
      const status =
        typeof peerRes.statusCode === "number" && Number.isFinite(peerRes.statusCode)
          ? peerRes.statusCode
          : peerRes.ok === true
            ? 200
            : 400;
      sendJson(res, status, peerRes);
      return true;
    }

    const result = await signaling.pollSignals(sessionId, {
      role,
      sinceSeq,
      waitMs,
      haveSdp,
    });
    sendJson(res, 200, result);
    return true;
  }

  sendJson(res, 405, { ok: false, error: `Method not allowed: ${method} ${pathname}` });
  return true;
}
