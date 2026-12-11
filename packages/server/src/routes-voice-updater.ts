import type { ThreePaceStore } from "./db.ts";
import type { ExtRouteResult } from "./routes-ext.ts";
import { DEFAULT_CHINESE_TTS_VOICE, synthesizeEdgeTts, TTS_VOICES } from "./runtime/tts-edge.ts";
import {
  applyUpdate,
  checkForUpdates,
  getDownloadState,
  getUpdaterStatus,
  installAndRestartFromDownloadedDmg,
  openDownloadedInstaller,
  saveUpdaterConfig,
  startBackgroundAutoUpdater,
  startInstallerDownload,
} from "./runtime/updater.ts";
import { computeUsageHeatmap } from "./runtime/usage-heatmap.ts";
import { getVoiceStatus, polishVoiceTranscript, transcribeAudio } from "./runtime/voice.ts";

export interface VoiceUpdaterRouteContext {
  store?: ThreePaceStore;
  updaterBaseDir?: string;
  port?: number;
  getPort?: () => number;
  searchParams?: URLSearchParams;
}

function resolveUpdaterBaseDir(ctx?: VoiceUpdaterRouteContext): string | undefined {
  return ctx?.updaterBaseDir ?? ctx?.store?.dataDir;
}

function resolveRunningPort(ctx?: VoiceUpdaterRouteContext): number | undefined {
  const fromGetter = typeof ctx?.getPort === "function" ? ctx.getPort() : undefined;
  if (typeof fromGetter === "number" && Number.isFinite(fromGetter) && fromGetter > 0) {
    return Math.round(fromGetter);
  }
  if (typeof ctx?.port === "number" && Number.isFinite(ctx.port) && ctx.port > 0) {
    return Math.round(ctx.port);
  }
  const fromEnv = Number(process.env.PORT);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? Math.round(fromEnv) : undefined;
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
  handleGet: (pathname: string) => Promise<ExtRouteResult>;
  handleMutation: (method: string, pathname: string, body: Record<string, unknown>) => Promise<ExtRouteResult>;
  handleRoute: (method: string, pathname: string, body?: Record<string, unknown>) => Promise<ExtRouteResult>;
}

export async function handleVoiceAndUpdaterGetRoute(
  pathname: string,
  ctx?: VoiceUpdaterRouteContext,
): Promise<ExtRouteResult> {
  if (pathname === "/api/voice/status") {
    return { handled: true, status: 200, payload: { ok: true, ...getVoiceStatus() } };
  }
  if (pathname === "/api/voice/tts/voices") {
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        voices: TTS_VOICES,
        defaultVoice: DEFAULT_CHINESE_TTS_VOICE,
      },
    };
  }
  if (pathname === "/api/usage/heatmap") {
    const scopeParam = ctx?.searchParams?.get("scope");
    const scope: "all" | "3pace" = scopeParam === "3pace" ? "3pace" : "all";
    const daysParam = ctx?.searchParams?.get("days");
    const parsedDays = daysParam ? Number(daysParam) : 182;
    const days = Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 182;
    const provider = ctx?.searchParams?.get("provider") || undefined;
    const botId = ctx?.searchParams?.get("botId")?.trim() || undefined;
    const payload = await computeUsageHeatmap(ctx?.store, { scope, days, provider, botId });
    return { handled: true, status: 200, payload };
  }
  if (pathname === "/api/updater/status") {
    const baseDir = resolveUpdaterBaseDir(ctx);
    if (baseDir && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
      startBackgroundAutoUpdater(baseDir);
    }
    return { handled: true, status: 200, payload: getUpdaterStatus(baseDir) };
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

  if (method === "POST" && pathname === "/api/voice/polish") {
    const text = typeof body.text === "string" ? body.text : "";
    const model = typeof body.model === "string" ? body.model : undefined;
    const result = await polishVoiceTranscript(text, {
      store: ctx?.store,
      preferredModel: model,
    });
    return { handled: true, status: 200, payload: result };
  }

  if (method === "POST" && pathname === "/api/voice/tts") {
    const text = typeof body.text === "string" ? body.text : "";
    const voice = typeof body.voice === "string" ? body.voice : undefined;
    const rate = typeof body.rate === "number" && Number.isFinite(body.rate) ? body.rate : undefined;
    if (!text.trim()) {
      return { handled: true, status: 400, payload: { ok: false, error: "朗读文本不能为空" } };
    }
    try {
      const result = await synthesizeEdgeTts(text, { voice, rate });
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          mimeType: result.mimeType,
          audioBase64: result.audioBuffer.toString("base64"),
          voice: result.voice,
          provider: result.provider,
        },
      };
    } catch (err) {
      return {
        handled: true,
        status: 500,
        payload: {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  if (method === "POST" && pathname === "/api/updater/check") {
    const result = await checkForUpdates(resolveUpdaterBaseDir(ctx));
    return { handled: true, status: 200, payload: result };
  }

  if (method === "PATCH" && pathname === "/api/updater/config") {
    const baseDir = resolveUpdaterBaseDir(ctx);
    const config = saveUpdaterConfig(
      {
        githubRepo: typeof body.githubRepo === "string" ? body.githubRepo : undefined,
        updateUrl: typeof body.updateUrl === "string" ? body.updateUrl : undefined,
        channel: typeof body.channel === "string" ? body.channel : undefined,
        autoCheck: typeof body.autoCheck === "boolean" ? body.autoCheck : undefined,
      },
      baseDir,
    );
    return {
      handled: true,
      status: 200,
      payload: { ok: true, config, status: getUpdaterStatus(baseDir) },
    };
  }

  if (method === "POST" && pathname === "/api/updater/download") {
    const autoOpen = typeof body.autoOpen === "boolean" ? body.autoOpen : false;
    const state = await startInstallerDownload({
      autoOpen,
      baseDir: resolveUpdaterBaseDir(ctx),
    });
    return {
      handled: true,
      status: state.phase === "error" ? 400 : 200,
      payload: { ok: state.phase !== "error", ...state },
    };
  }

  if (method === "POST" && pathname === "/api/updater/install-restart") {
    const result = installAndRestartFromDownloadedDmg({
      baseDir: resolveUpdaterBaseDir(ctx),
      port: resolveRunningPort(ctx),
    });
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  if (method === "POST" && pathname === "/api/updater/open-installer") {
    const reveal = Boolean(body.reveal);
    const result = openDownloadedInstaller(reveal);
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  if (method === "POST" && pathname === "/api/updater/apply") {
    const version = typeof body.version === "string" ? body.version : undefined;
    const result = await applyUpdate(version, resolveUpdaterBaseDir(ctx));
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
  startBackgroundAutoUpdater(resolveUpdaterBaseDir(ctx));

  const handleGet = (pathname: string): Promise<ExtRouteResult> => handleVoiceAndUpdaterGetRoute(pathname, ctx);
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

// Automatically start background silent update check/download once on boot in non-test mode
if (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
  startBackgroundAutoUpdater();
}
