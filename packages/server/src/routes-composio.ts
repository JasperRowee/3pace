import fs from "node:fs";
import path from "node:path";
import type { ThreePaceStore } from "./db.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
import {
  authorizeComposioApp,
  connectComposioApp,
  deleteComposioAccountSlot,
  disconnectComposioApp,
  getComposioStatus,
  relayComposioMcp,
  saveComposioConfig,
  updateComposioAccountSlotLabel,
  type ComposioStatusPayload,
} from "./runtime/composio.ts";

const COMPOSIO_SWR_TTL_MS = 20_000;
const composioStatusCache = new Map<string, { payload: ComposioStatusPayload; fetchedAt: number }>();
const composioRefreshInFlight = new Map<string, Promise<ComposioStatusPayload>>();

function composioCacheFile(dataDir: string): string {
  return path.join(dataDir, "composio-status-cache.json");
}

function readDiskComposioCache(dataDir: string): { payload: ComposioStatusPayload; fetchedAt: number } | null {
  try {
    const raw = fs.readFileSync(composioCacheFile(dataDir), "utf8");
    const parsed = JSON.parse(raw) as { payload?: ComposioStatusPayload; fetchedAt?: number };
    if (parsed && parsed.payload && typeof parsed.fetchedAt === "number") {
      return { payload: parsed.payload, fetchedAt: parsed.fetchedAt };
    }
  } catch {
    // ignore missing or corrupt cache
  }
  return null;
}

function writeDiskComposioCache(dataDir: string, entry: { payload: ComposioStatusPayload; fetchedAt: number }): void {
  try {
    fs.writeFileSync(composioCacheFile(dataDir), JSON.stringify(entry), "utf8");
  } catch {
    // ignore disk cache write failure
  }
}

function invalidateComposioStatusCache(dataDir: string): void {
  composioStatusCache.delete(dataDir);
  try {
    if (fs.existsSync(composioCacheFile(dataDir))) {
      fs.unlinkSync(composioCacheFile(dataDir));
    }
  } catch {
    // ignore
  }
}

function refreshComposioStatusInBackground(store: ThreePaceStore): Promise<ComposioStatusPayload> {
  const existing = composioRefreshInFlight.get(store.dataDir);
  if (existing) return existing;
  const task = getComposioStatus(store)
    .then((payload) => {
      const entry = { payload, fetchedAt: Date.now() };
      composioStatusCache.set(store.dataDir, entry);
      writeDiskComposioCache(store.dataDir, entry);
      return payload;
    })
    .finally(() => {
      composioRefreshInFlight.delete(store.dataDir);
    });
  composioRefreshInFlight.set(store.dataDir, task);
  return task;
}

export async function handleComposioGetRoute(
  store: ThreePaceStore,
  pathname: string,
): Promise<ExtRouteResult> {
  if (pathname === "/api/composio/status") {
    let cached = composioStatusCache.get(store.dataDir) ?? null;
    if (!cached) {
      cached = readDiskComposioCache(store.dataDir);
      if (cached) {
        composioStatusCache.set(store.dataDir, cached);
      }
    }
    if (cached) {
      if (Date.now() - cached.fetchedAt > COMPOSIO_SWR_TTL_MS) {
        void refreshComposioStatusInBackground(store).catch(() => {});
      }
      return { handled: true, status: 200, payload: cached.payload };
    }
    const payload = await refreshComposioStatusInBackground(store);
    return { handled: true, status: 200, payload };
  }
  return { handled: false };
}

export async function handleComposioMutationRoute(
  store: ThreePaceStore,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  matchPath: (pathname: string, pattern: string) => Record<string, string> | null,
): Promise<ExtRouteResult> {
  if (method === "POST" && pathname === "/api/composio/config") {
    const res = await saveComposioConfig(store, {
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      clear: Boolean(body.clear),
    });
    invalidateComposioStatusCache(store.dataDir);
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  if (method === "POST" && pathname === "/api/composio/connect") {
    try {
      const appSlug = String(body.appSlug ?? body.slug ?? "").trim();
      const label =
        typeof body.label === "string"
          ? body.label
          : typeof body.alias === "string"
            ? body.alias
            : undefined;
      const createNewAccount =
        typeof body.createNewAccount === "boolean" ? body.createNewAccount : undefined;
      const res = await connectComposioApp(store, { appSlug, label, createNewAccount });
      invalidateComposioStatusCache(store.dataDir);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  if (method === "POST" && pathname === "/api/composio/authorize") {
    try {
      const slug = String(body.slug ?? body.appSlug ?? "").trim();
      const alias =
        typeof body.alias === "string"
          ? body.alias
          : typeof body.label === "string"
            ? body.label
            : undefined;
      const createNewAccount =
        typeof body.createNewAccount === "boolean" ? body.createNewAccount : undefined;
      const res = await authorizeComposioApp(store, slug, alias, { createNewAccount });
      invalidateComposioStatusCache(store.dataDir);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  let params: Record<string, string> | null = null;
  if (method === "PATCH" && (params = matchPath(pathname, "/api/composio/accounts/:slotId"))) {
    try {
      const label = typeof body.label === "string" ? body.label : "";
      const appSlug = typeof body.appSlug === "string" ? body.appSlug : undefined;
      const res = await updateComposioAccountSlotLabel(store, params.slotId!, label, appSlug);
      invalidateComposioStatusCache(store.dataDir);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : 400;
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status, payload: { ok: false, error: message } };
    }
  }

  if (method === "DELETE" && (params = matchPath(pathname, "/api/composio/accounts/:slotId"))) {
    try {
      const res = await deleteComposioAccountSlot(store, params.slotId!);
      invalidateComposioStatusCache(store.dataDir);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : 400;
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status, payload: { ok: false, error: message } };
    }
  }

  if (method === "DELETE" && (params = matchPath(pathname, "/api/composio/connections/:slug"))) {
    try {
      const accountId = typeof body.accountId === "string" ? body.accountId : undefined;
      const res = await disconnectComposioApp(store, params.slug!, accountId);
      invalidateComposioStatusCache(store.dataDir);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  if (method === "POST" && pathname === "/api/composio/disconnect") {
    try {
      const slug = String(body.slug ?? "").trim();
      const accountId = typeof body.accountId === "string" ? body.accountId : undefined;
      const res = await disconnectComposioApp(store, slug, accountId);
      invalidateComposioStatusCache(store.dataDir);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  if (method === "POST" && pathname === "/api/composio/mcp") {
    try {
      const rpcResult = await relayComposioMcp(store, body);
      return { handled: true, status: 200, payload: rpcResult };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 502, payload: { ok: false, error: message } };
    }
  }

  return { handled: false };
}
