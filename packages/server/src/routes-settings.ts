import type { ThreePaceStore } from "./db.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
import { loadComposioConfig, writeComposioConfig } from "./runtime/composio.ts";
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
    return { handled: true, status: 200, payload: info };
  }
  if (pathname === "/api/vault/keys") {
    return { handled: true, status: 200, payload: { ok: true, keys: listVaultKeys(store.dataDir) } };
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
  if (method === "POST" && pathname === "/api/data/import-backup") {
    return { handled: true, status: 200, payload: importThreePaceBackup(store, body) };
  }
  if (method === "POST" && pathname === "/api/data/reset") {
    return { handled: true, status: 200, payload: resetLocalWorkspace(store) };
  }
  return { handled: false };
}
