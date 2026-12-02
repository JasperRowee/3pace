import type { ThreePaceStore } from "./db.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
import {
  authorizeComposioApp,
  disconnectComposioApp,
  getComposioStatus,
  relayComposioMcp,
  saveComposioConfig,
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

  if (method === "POST" && pathname === "/api/composio/authorize") {
    try {
      const slug = String(body.slug ?? "").trim();
      const alias = typeof body.alias === "string" ? body.alias : undefined;
      const res = await authorizeComposioApp(store, slug, alias);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  let params: Record<string, string> | null = null;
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
