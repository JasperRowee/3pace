import type { ThreePaceStore } from "./db.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
import {
  applyUpdate,
  checkForUpdates,
  getDownloadState,
  getUpdaterStatus,
  installAndRestartFromDownloadedDmg,
  openDownloadedInstaller,
  saveUpdaterConfig,
  startInstallerDownload,
} from "./runtime/updater.ts";
import { getVoiceStatus, transcribeAudio } from "./runtime/voice.ts";

export interface VoiceUpdaterRouteContext {
  store?: ThreePaceStore;
  updaterBaseDir?: string;
}

export interface RouteRegistrarLike {
  get?: (path: string, handler: (req: unknown, res: unknown) => unknown) => void;
  post?: (path: string, handler: (req: unknown, res: unknown) => unknown) => void;
  addGetHandler?: (fn: (pathname: string) => ExtRouteResult | Promise<ExtRouteResult>) => void;
  addMutationHandler?: (
    fn: (method: string, pathname: string, body: Record<string, unknown>) => ExtRouteResult | Promise<ExtRouteResult>,
  ) => void;
}

export interface RegisteredVoiceUpdaterHandlers {
  handleGet: (pathname: string) => ExtRouteResult;
  handleMutation: (method: string, pathname: string, body: Record<string, unknown>) => Promise<ExtRouteResult>;
  handleRoute: (method: string, pathname: string, body?: Record<string, unknown>) => Promise<ExtRouteResult>;
}

export function handleVoiceAndUpdaterGetRoute(
  pathname: string,
  ctx?: VoiceUpdaterRouteContext,
): ExtRouteResult {
  if (pathname === "/api/voice/status") {
    return { handled: true, status: 200, payload: { ok: true, ...getVoiceStatus() } };
  }
  if (pathname === "/api/updater/status") {
    return { handled: true, status: 200, payload: getUpdaterStatus(ctx?.updaterBaseDir) };
  }
  if (pathname === "/api/updater/download-status") {
    return { handled: true, status: 200, payload: { ok: true, ...getDownloadState() } };
  }
  return { handled: false };
}

export async function handleVoiceAndUpdaterMutationRoute(
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  ctx?: VoiceUpdaterRouteContext,
): Promise<ExtRouteResult> {
  if (method === "POST" && pathname === "/api/voice/transcribe") {
    const result = await transcribeAudio({
      audioBase64: typeof body.audioBase64 === "string" ? body.audioBase64 : undefined,
      mimeType: typeof body.mimeType === "string" ? body.mimeType : undefined,
      language: typeof body.language === "string" ? body.language : undefined,
    });
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  if (method === "POST" && pathname === "/api/updater/check") {
    const result = await checkForUpdates(ctx?.updaterBaseDir);
    return { handled: true, status: 200, payload: result };
  }

  if (method === "PATCH" && pathname === "/api/updater/config") {
    const config = saveUpdaterConfig(
      {
        githubRepo: typeof body.githubRepo === "string" ? body.githubRepo : undefined,
        updateUrl: typeof body.updateUrl === "string" ? body.updateUrl : undefined,
        channel: typeof body.channel === "string" ? body.channel : undefined,
        autoCheck: typeof body.autoCheck === "boolean" ? body.autoCheck : undefined,
      },
      ctx?.updaterBaseDir,
    );
    return {
      handled: true,
      status: 200,
      payload: { ok: true, config, status: getUpdaterStatus(ctx?.updaterBaseDir) },
    };
  }

  if (method === "POST" && pathname === "/api/updater/download") {
    const autoOpen = typeof body.autoOpen === "boolean" ? body.autoOpen : false;
    const state = await startInstallerDownload({
      autoOpen,
      baseDir: ctx?.updaterBaseDir,
    });
    return {
      handled: true,
      status: state.phase === "error" ? 400 : 200,
      payload: { ok: state.phase !== "error", ...state },
    };
  }

  if (method === "POST" && pathname === "/api/updater/install-restart") {
    const result = installAndRestartFromDownloadedDmg();
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  if (method === "POST" && pathname === "/api/updater/open-installer") {
    const reveal = Boolean(body.reveal);
    const result = openDownloadedInstaller(reveal);
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  if (method === "POST" && pathname === "/api/updater/apply") {
    const version = typeof body.version === "string" ? body.version : undefined;
    const result = await applyUpdate(version, ctx?.updaterBaseDir);
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  return { handled: false };
}

/**
 * Registers Voice & Updater routes cleanly without modifying routes.ts directly.
 * Works both with registrar hooks (addGetHandler / addMutationHandler) and by returning
 * `{ handleGet, handleMutation, handleRoute }` matching routes-ext.ts's ExtRouteResult pattern.
 */
export function registerVoiceAndUpdaterRoutes(
  app?: RouteRegistrarLike | null,
  ctx?: VoiceUpdaterRouteContext,
): RegisteredVoiceUpdaterHandlers {
  const handleGet = (pathname: string): ExtRouteResult => handleVoiceAndUpdaterGetRoute(pathname, ctx);
  const handleMutation = (
    method: string,
    pathname: string,
    body: Record<string, unknown>,
  ): Promise<ExtRouteResult> => handleVoiceAndUpdaterMutationRoute(method, pathname, body, ctx);

  const handleRoute = async (
    method: string,
    pathname: string,
    body: Record<string, unknown> = {},
  ): Promise<ExtRouteResult> => {
    if (method === "GET") return handleGet(pathname);
    return handleMutation(method, pathname, body);
  };

  if (app?.addGetHandler) app.addGetHandler(handleGet);
  if (app?.addMutationHandler) app.addMutationHandler(handleMutation);

  return { handleGet, handleMutation, handleRoute };
}
