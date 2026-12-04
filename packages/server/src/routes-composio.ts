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
} from "./runtime/composio.ts";

export async function handleComposioGetRoute(
  store: ThreePaceStore,
  pathname: string,
): Promise<ExtRouteResult> {
  if (pathname === "/api/composio/status") {
    const payload = await getComposioStatus(store);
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
