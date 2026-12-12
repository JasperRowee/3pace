import type { IncomingMessage } from "node:http";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import {
  ensureCliAutoUpdaterStarted,
  type ManagedCliId,
} from "../ai/cli-updater.ts";
import type { ThreePaceStore } from "../db.ts";
import { loadRemoteAccessConfig, type RemoteAccessConfig } from "../runtime/remote-access.ts";
import { resolveRequestActor } from "../vault/doc-access.ts";

export interface CliUpdateRouteResult {
  handled: boolean;
  status?: number;
  payload?: unknown;
}

export interface CliUpdateRouteCtx {
  store: ThreePaceStore;
  searchParams?: URLSearchParams;
  req?: IncomingMessage;
  remoteAccess?: RemoteAccessConfig;
}

const CLI_UPDATE_PATH = "/api/engines/cli-update";

function isManagedCliId(value: unknown): value is ManagedCliId {
  return value === "codex" || value === "claude";
}

function isTrustedLocalOwner(ctx: CliUpdateRouteCtx, pathname: string): boolean {
  if (!ctx.req) return false;
  const req = ctx.req.headers ? ctx.req : ({ ...ctx.req, headers: {} } as IncomingMessage);
  const url = new URL(req.url || pathname, "http://127.0.0.1");
  if (ctx.searchParams && !url.search) {
    const qs = ctx.searchParams.toString();
    if (qs) url.search = `?${qs}`;
  }
  const remoteAccessCfg =
    ctx.remoteAccess ?? (ctx.store?.dataDir ? loadRemoteAccessConfig(ctx.store.dataDir) : null);
  if (!remoteAccessCfg) return false;
  const snap =
    typeof ctx.store?.getSnapshotReadOnly === "function"
      ? ctx.store.getSnapshotReadOnly()
      : ({ me: { id: "u_me", irohNodeId: "" } } as AppBootstrapSnapshot);
  const actor = resolveRequestActor(snap, req, url, remoteAccessCfg);
  return !actor.untrusted && actor.isLocal && !actor.botId;
}

export async function handleCliUpdateRoute(
  method: string,
  pathname: string,
  body: unknown,
  ctx: CliUpdateRouteCtx,
): Promise<CliUpdateRouteResult | null> {
  // Lazily ensure the background idle auto-updater is started once per store dataDir.
  const updater = ctx.store?.dataDir ? ensureCliAutoUpdaterStarted(ctx.store) : null;

  if (pathname !== CLI_UPDATE_PATH) {
    return null;
  }

  if (method !== "GET" && method !== "POST") {
    return null;
  }

  if (!isTrustedLocalOwner(ctx, pathname)) {
    return {
      handled: true,
      status: 403,
      payload: { ok: false, error: "Forbidden" },
    };
  }

  if (!updater) {
    return {
      handled: true,
      status: 500,
      payload: { ok: false, error: "CLI updater store unavailable" },
    };
  }

  if (method === "GET") {
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        ...updater.getStatus(),
      },
    };
  }

  if (method === "POST") {
    const payload = (body && typeof body === "object" ? body : {}) as {
      action?: unknown;
      enabled?: unknown;
      cli?: unknown;
    };
    const action = typeof payload.action === "string" ? payload.action : "";

    if (action === "setEnabled") {
      if (typeof payload.enabled !== "boolean") {
        return {
          handled: true,
          status: 400,
          payload: { ok: false, error: "enabled (boolean) is required for setEnabled" },
        };
      }
      const status = updater.setEnabled(payload.enabled);
      return {
        handled: true,
        status: 200,
        payload: { ok: true, ...status },
      };
    }

    if (action === "check") {
      const status = await updater.checkUpdates();
      return {
        handled: true,
        status: 200,
        payload: { ok: true, ...status },
      };
    }

    if (action === "upgrade") {
      const cli = isManagedCliId(payload.cli) ? payload.cli : undefined;
      const summary = await updater.upgrade({ cli, trigger: "manual" });
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          deferred: summary.deferred,
          reason: summary.reason,
          activeRuns: summary.activeRuns,
          upgraded: summary.upgraded,
          errors: summary.errors,
          ...summary.status,
        },
      };
    }

    return {
      handled: true,
      status: 400,
      payload: {
        ok: false,
        error: "Invalid action. Expected 'check', 'upgrade', or 'setEnabled'.",
      },
    };
  }

  return null;
}
