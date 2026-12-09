import type { LanguagePackPayload } from "@3pace/shared";
import { ensureOpenCodeHarnessOnDemand, getOpenCodeHarnessStatus } from "./ai/engines.ts";
import type { ThreePaceStore } from "./db.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
import {
  deleteLanguagePack,
  getI18nState,
  importLanguagePack,
  installStarterLanguagePack,
  setActiveLocale,
} from "./runtime/i18n-packs.ts";
import {
  disconnectImPlugin,
  installImPlugin,
  isImPluginId,
  listImPlugins,
  queryImPluginMessages,
  startImPluginLogin,
  toggleImPlugin,
  updateImPluginAuth,
} from "./runtime/im-plugins.ts";

export async function handlePluginsI18nGetRoute(
  store: ThreePaceStore,
  pathname: string,
  searchParams: URLSearchParams,
  matchPath: (pathname: string, pattern: string) => Record<string, string> | null,
): Promise<ExtRouteResult> {
  if (pathname === "/api/im-plugins") {
    return {
      handled: true,
      status: 200,
      payload: { ok: true, plugins: listImPlugins(store.dataDir) },
    };
  }

  let params: Record<string, string> | null = null;
  if ((params = matchPath(pathname, "/api/im-plugins/:id/messages"))) {
    const pluginId = params.id!;
    if (!isImPluginId(pluginId)) {
      return { handled: true, status: 404, payload: { ok: false, error: `IM plugin not found: ${pluginId}` } };
    }
    const query = searchParams.get("query") ?? searchParams.get("q") ?? "";
    const limitRaw = searchParams.get("limit");
    const limit = limitRaw !== null ? Number(limitRaw) : undefined;
    const result = await queryImPluginMessages(store.dataDir, pluginId, {
      query,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    return { handled: true, status: 200, payload: result };
  }

  if (pathname === "/api/i18n/state") {
    const state = getI18nState(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, ...state } };
  }

  if (pathname === "/api/engines/harness/status") {
    return {
      handled: true,
      status: 200,
      payload: { ok: true, ...getOpenCodeHarnessStatus() },
    };
  }

  return { handled: false };
}

export async function handlePluginsI18nMutationRoute(
  store: ThreePaceStore,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  matchPath: (pathname: string, pattern: string) => Record<string, string> | null,
): Promise<ExtRouteResult> {
  let params: Record<string, string> | null = null;

  if (method === "POST" && (params = matchPath(pathname, "/api/im-plugins/:id/install"))) {
    const pluginId = params.id!;
    if (!isImPluginId(pluginId)) {
      return { handled: true, status: 404, payload: { ok: false, error: `IM plugin not found: ${pluginId}` } };
    }
    const res = await installImPlugin(store.dataDir, pluginId);
    store.mutate("im_plugin_installed", () => null);
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: { ...res, plugins: listImPlugins(store.dataDir) },
    };
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/im-plugins/:id/toggle"))) {
    const pluginId = params.id!;
    if (!isImPluginId(pluginId)) {
      return { handled: true, status: 404, payload: { ok: false, error: `IM plugin not found: ${pluginId}` } };
    }
    const enabled = Boolean(body.enabled);
    const plugin = toggleImPlugin(store.dataDir, pluginId, enabled);
    store.mutate("im_plugin_toggled", () => null);
    return {
      handled: true,
      status: 200,
      payload: { ok: true, plugin, plugins: listImPlugins(store.dataDir) },
    };
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/im-plugins/:id/login"))) {
    const pluginId = params.id!;
    if (!isImPluginId(pluginId)) {
      return { handled: true, status: 404, payload: { ok: false, error: `IM plugin not found: ${pluginId}` } };
    }
    const appId = typeof body.appId === "string" ? body.appId : undefined;
    const appSecret = typeof body.appSecret === "string" ? body.appSecret : undefined;
    const token = typeof body.token === "string" ? body.token : undefined;
    const botToken = typeof body.botToken === "string" ? body.botToken : undefined;
    const apiId = typeof body.apiId === "string" ? body.apiId : undefined;
    const apiHash = typeof body.apiHash === "string" ? body.apiHash : undefined;
    const phone = typeof body.phone === "string" ? body.phone : undefined;
    const accountLabel = typeof body.accountLabel === "string" ? body.accountLabel : undefined;
    const credential = typeof body.credential === "string" ? body.credential : undefined;
    const res = await startImPluginLogin(store.dataDir, pluginId, {
      appId,
      appSecret,
      token,
      botToken,
      apiId,
      apiHash,
      phone,
      accountLabel,
      credential,
    });
    store.mutate("im_plugin_login_started", () => null);
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: {
        ok: res.ok,
        ...(res.needsConfig ? { needsConfig: true } : {}),
        ...(res.loginUrl ? { loginUrl: res.loginUrl } : {}),
        message: res.message,
        ...(res.error ? { error: res.error } : {}),
        plugin: res.plugin,
        plugins: listImPlugins(store.dataDir),
      },
    };
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/im-plugins/:id/auth"))) {
    const pluginId = params.id!;
    if (!isImPluginId(pluginId)) {
      return { handled: true, status: 404, payload: { ok: false, error: `IM plugin not found: ${pluginId}` } };
    }
    const accountLabel =
      body.accountLabel === null
        ? null
        : typeof body.accountLabel === "string"
          ? body.accountLabel
          : undefined;
    const connected = typeof body.connected === "boolean" ? body.connected : undefined;
    const plugin =
      connected === false
        ? await disconnectImPlugin(store.dataDir, pluginId)
        : updateImPluginAuth(store.dataDir, pluginId, { accountLabel, connected });
    store.mutate("im_plugin_auth_updated", () => null);
    return {
      handled: true,
      status: 200,
      payload: { ok: true, plugin, plugins: listImPlugins(store.dataDir) },
    };
  }

  if (method === "PATCH" && pathname === "/api/i18n/locale") {
    try {
      const locale = String(body.locale ?? "").trim();
      const state = setActiveLocale(store.dataDir, locale);
      store.mutate("i18n_locale_updated", () => null);
      return { handled: true, status: 200, payload: { ok: true, ...state } };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  if (method === "POST" && pathname === "/api/i18n/packs/install") {
    try {
      const locale = String(body.locale ?? "").trim();
      const state = installStarterLanguagePack(store.dataDir, locale);
      store.mutate("i18n_pack_installed", () => null);
      return { handled: true, status: 200, payload: { ok: true, ...state } };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  if (method === "POST" && pathname === "/api/i18n/packs/import") {
    try {
      const rawPayload =
        body.pack && typeof body.pack === "object" && !Array.isArray(body.pack)
          ? (body.pack as LanguagePackPayload)
          : (body as unknown as LanguagePackPayload);
      const activate = Boolean(
        body.activate === true ||
          (body.pack &&
            typeof body.pack === "object" &&
            !Array.isArray(body.pack) &&
            (body.pack as Record<string, unknown>).activate === true),
      );
      const state = importLanguagePack(store.dataDir, rawPayload, { activate });
      store.mutate("i18n_pack_imported", () => null);
      return { handled: true, status: 200, payload: { ok: true, ...state } };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  if (method === "DELETE" && (params = matchPath(pathname, "/api/i18n/packs/:locale"))) {
    try {
      const state = deleteLanguagePack(store.dataDir, params.locale!);
      store.mutate("i18n_pack_deleted", () => null);
      return { handled: true, status: 200, payload: { ok: true, ...state } };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: message } };
    }
  }

  if (method === "POST" && pathname === "/api/engines/harness/install") {
    const force = body.force !== false;
    if (body.async === true || body.background === true) {
      void ensureOpenCodeHarnessOnDemand({ force });
      return {
        handled: true,
        status: 200,
        payload: { ok: true, ...getOpenCodeHarnessStatus() },
      };
    }
    const status = await ensureOpenCodeHarnessOnDemand({ force });
    return {
      handled: true,
      status: status.installed ? 200 : 400,
      payload: { ok: status.installed, ...status },
    };
  }

  return { handled: false };
}
