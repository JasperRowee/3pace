import type { AiEngineId } from "@3pace/shared";
import {
  type AddEngineAccountInput,
  type SaveEngineConfigInput,
  addEngineAccount,
  deleteEngineAccount,
  getEngineStatuses,
  launchEngineAccountLogin,
  refreshLiveEngineQuotas,
  saveEngineConfig,
  setActiveEngineAccount,
} from "./ai/engines.ts";
import { stopThreadAiRun } from "./ai/runner.ts";
import type { ThreePaceStore } from "./db.ts";
import { type WorkspaceImportOptions, importWorkspaceBackupReadOnly } from "./migrate.ts";
import type { IrohP2pEngine } from "./p2p/iroh.ts";

export interface ExtRouteResult {
  handled: boolean;
  status?: number;
  payload?: unknown;
}

export async function handleExtendedGetRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  pathname: string,
): Promise<ExtRouteResult> {
  if (pathname === "/api/engines/status") {
    await refreshLiveEngineQuotas(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, engines: getEngineStatuses(store.dataDir, store) } };
  }
  if (pathname === "/api/p2p/status") {
    const status = p2p?.getStatus() ?? {
      online: false,
      nodeId: store.getSnapshot().me.irohNodeId,
      relayUrl: null,
      directAddrs: [],
      peerCount: 0,
    };
    return { handled: true, status: 200, payload: { ok: true, ...status } };
  }
  return { handled: false };
}

export function handleExtendedMutationRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  matchPath: (p: string, pat: string) => Record<string, string> | null,
): ExtRouteResult {
  if (method === "POST" && pathname === "/api/engines/config") {
    const engines = saveEngineConfig(store.dataDir, body as SaveEngineConfigInput);
    return { handled: true, status: 200, payload: { ok: true, engines } };
  }

  if (method === "POST" && pathname === "/api/engines/accounts") {
    const created = addEngineAccount(store.dataDir, {
      engine: String(body.engine ?? "") as AiEngineId,
      label: String(body.label ?? ""),
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
      defaultModel: typeof body.defaultModel === "string" ? body.defaultModel : undefined,
      setDefault: Boolean(body.setDefault),
    } satisfies AddEngineAccountInput);
    return { handled: true, status: 200, payload: created };
  }

  if (method === "POST" && pathname === "/api/engines/accounts/active") {
    const res = setActiveEngineAccount(
      store.dataDir,
      String(body.engine ?? "") as AiEngineId,
      String(body.accountId ?? ""),
    );
    return { handled: true, status: 200, payload: res };
  }

  const loginAccParams = method === "POST" ? matchPath(pathname, "/api/engines/accounts/:accountId/login") : null;
  if (loginAccParams?.accountId) {
    const res = launchEngineAccountLogin(store.dataDir, loginAccParams.accountId);
    return { handled: true, status: 200, payload: res };
  }

  const delAccParams = method === "DELETE" ? matchPath(pathname, "/api/engines/accounts/:accountId") : null;
  if (delAccParams?.accountId) {
    const res = deleteEngineAccount(store.dataDir, delAccParams.accountId);
    store.mutate("engine_account_deleted", (snap) => {
      for (const bot of snap.bots) {
        if (bot.accountProfileId === delAccParams.accountId) {
          bot.accountProfileId = null;
        }
      }
    });
    return { handled: true, status: 200, payload: res };
  }

  const stopParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/stop") : null;
  if (stopParams?.threadId) {
    return { handled: true, status: 200, payload: stopThreadAiRun(store, stopParams.threadId) };
  }

  if (method === "POST" && pathname === "/api/p2p/ping") {
    const payload = p2p
      ? p2p.dispatchP2pJson("/api/p2p/ping", body)
      : { ok: true, pong: true, nodeId: store.getSnapshot().me.irohNodeId, name: store.getSnapshot().me.name, at: Date.now() };
    return { handled: true, status: 200, payload };
  }

  if (method === "POST" && pathname === "/api/p2p/message") {
    if (!p2p) return { handled: true, status: 503, payload: { ok: false, error: "P2P engine not initialized" } };
    return { handled: true, status: 200, payload: p2p.dispatchP2pJson("/api/p2p/message", body) };
  }

  if (method === "POST" && pathname === "/api/migrate/import") {
    const res = importWorkspaceBackupReadOnly(store, body as WorkspaceImportOptions);
    return { handled: true, status: 200, payload: res };
  }

  return { handled: false };
}
