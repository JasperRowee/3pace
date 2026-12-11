import type { ThreePaceStore } from "./db.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
import { loadComposioConfig, writeComposioConfig } from "./runtime/composio.ts";
import {
  cleanupSandboxSession,
  createSandboxSession,
  execInSandbox,
  getLinuxSandboxStatus,
  runOneShotInSandbox,
  type SandboxMode,
} from "./runtime/linux-sandbox.ts";
import {
  getApnsConfigStatus,
  saveApnsDirectConfig,
} from "./runtime/push-notify.ts";
import {
  deleteVaultKey,
  getPairingInfo,
  getStorageAndUsageStats,
  importThreePaceBackup,
  listVaultKeys,
  loadUserSettings,
  resetLocalWorkspace,
  saveUserSettings,
  upsertVaultKey,
} from "./runtime/settings-store.ts";

export async function handleSettingsGetRoute(
  store: ThreePaceStore,
  getPort: () => number,
  pathname: string,
  opts?: {
    pairedDevices?: Array<{
      id: string;
      name: string;
      platform: string;
      online: boolean;
      lastSeenAt: number;
    }>;
  },
): Promise<ExtRouteResult> {
  if (pathname === "/api/settings") {
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        settings: loadUserSettings(store),
        vault: listVaultKeys(store.dataDir),
        dataDir: store.dataDir,
        stats: getStorageAndUsageStats(store),
      },
    };
  }
  if (pathname === "/api/pairing/info") {
    const info = await getPairingInfo(store, getPort());
    if (opts?.pairedDevices && opts.pairedDevices.length > 0) {
      const seen = new Set(opts.pairedDevices.map((d) => d.id));
      const merged = [
        ...opts.pairedDevices,
        ...(info.pairedDevices ?? []).filter((d) => !seen.has(d.id)),
      ];
      return { handled: true, status: 200, payload: { ...info, pairedDevices: merged } };
    }
    return { handled: true, status: 200, payload: info };
  }
  if (pathname === "/api/vault/keys") {
    return { handled: true, status: 200, payload: { ok: true, keys: listVaultKeys(store.dataDir) } };
  }
  if (pathname === "/api/sandbox/status") {
    return { handled: true, status: 200, payload: getLinuxSandboxStatus() };
  }
  if (pathname === "/api/mobile/push/apns-config") {
    return { handled: true, status: 200, payload: getApnsConfigStatus(store.dataDir) };
  }
  return { handled: false };
}

export async function handleSettingsMutationRoute(
  store: ThreePaceStore,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  matchPath: (pathname: string, pattern: string) => Record<string, string> | null,
): Promise<ExtRouteResult> {
  if ((method === "PUT" || method === "PATCH" || method === "POST") && pathname === "/api/settings") {
    const next = saveUserSettings(store, body as Parameters<typeof saveUserSettings>[1]);
    return { handled: true, status: 200, payload: { ok: true, settings: next } };
  }
  if (method === "POST" && pathname === "/api/vault/keys") {
    const keyName = String(body.name ?? "");
    const keyValue = String(body.value ?? "");
    const keys = upsertVaultKey(store.dataDir, {
      name: keyName,
      value: keyValue,
    });
    if (keyName.trim().toUpperCase() === "COMPOSIO_API_KEY" && keyValue.trim()) {
      const cfg = loadComposioConfig(store);
      writeComposioConfig(store.dataDir, { ...cfg, apiKey: keyValue.trim() });
    }
    return { handled: true, status: 200, payload: { ok: true, keys } };
  }
  let params: Record<string, string> | null = null;
  if (method === "DELETE" && (params = matchPath(pathname, "/api/vault/keys/:keyId"))) {
    const keys = deleteVaultKey(store.dataDir, params.keyId!);
    return { handled: true, status: 200, payload: { ok: true, keys } };
  }
  if (method === "POST" && pathname === "/api/sandbox/sessions") {
    const rawMode = typeof body.mode === "string" ? body.mode.trim() : undefined;
    const mode =
      rawMode === "worktree_ephemeral" || rawMode === "isolated_container"
        ? (rawMode as SandboxMode)
        : rawMode
          ? (rawMode as SandboxMode)
          : undefined;
    const repoDir = typeof body.repoDir === "string" ? body.repoDir : undefined;
    const image = typeof body.image === "string" ? body.image : undefined;
    try {
      const session = await createSandboxSession({
        mode,
        repoDir,
        image,
        dataDir: store.dataDir,
      });
      return { handled: true, status: 200, payload: { ok: true, session } };
    } catch (err) {
      return {
        handled: true,
        status: 400,
        payload: {
          ok: false,
          error: "sandbox_create_failed",
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }
  if (method === "POST" && pathname === "/api/sandbox/exec") {
    const command = typeof body.command === "string" ? body.command : "";
    if (!command.trim()) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "missing_command", message: "缺少 command 参数" },
      };
    }
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const allowNetwork = body.allowNetwork === true;
    const timeoutMs =
      typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? body.timeoutMs : undefined;
    try {
      if (sessionId) {
        const result = await execInSandbox(sessionId, command, { allowNetwork, timeoutMs });
        return { handled: true, status: 200, payload: result };
      }
      const rawMode = typeof body.mode === "string" ? body.mode.trim() : undefined;
      const mode =
        rawMode === "worktree_ephemeral" || rawMode === "isolated_container"
          ? (rawMode as SandboxMode)
          : rawMode
            ? (rawMode as SandboxMode)
            : undefined;
      const repoDir = typeof body.repoDir === "string" ? body.repoDir : undefined;
      const image = typeof body.image === "string" ? body.image : undefined;
      const result = await runOneShotInSandbox({
        mode,
        repoDir,
        image,
        command,
        allowNetwork,
        timeoutMs,
        dataDir: store.dataDir,
      });
      return { handled: true, status: 200, payload: result };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isNotFound = msg.includes("不存在或已清理");
      return {
        handled: true,
        status: isNotFound ? 404 : 400,
        payload: {
          ok: false,
          error: isNotFound ? "sandbox_session_not_found" : "sandbox_exec_error",
          message: msg,
        },
      };
    }
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/sandbox/sessions/:id"))) {
    const res = await cleanupSandboxSession(params.id!);
    return {
      handled: true,
      status: res.removed ? 200 : 404,
      payload: res.removed
        ? res
        : { ok: false, error: "sandbox_session_not_found", sessionId: params.id!, removed: false },
    };
  }
  if (method === "POST" && pathname === "/api/mobile/push/apns-config") {
    try {
      const status = saveApnsDirectConfig(
        {
          keyId: typeof body.keyId === "string" ? body.keyId : undefined,
          teamId: typeof body.teamId === "string" ? body.teamId : undefined,
          bundleId: typeof body.bundleId === "string" ? body.bundleId : undefined,
          keyPath: typeof body.keyPath === "string" ? body.keyPath : undefined,
          keyPem: typeof body.keyPem === "string" ? body.keyPem : undefined,
        },
        store.dataDir,
      );
      return { handled: true, status: 200, payload: status };
    } catch (err) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
      };
    }
  }
  if (method === "POST" && pathname === "/api/data/import-backup") {
    return { handled: true, status: 200, payload: importThreePaceBackup(store, body) };
  }
  if (method === "POST" && pathname === "/api/data/reset") {
    return { handled: true, status: 200, payload: resetLocalWorkspace(store) };
  }
  return { handled: false };
}
