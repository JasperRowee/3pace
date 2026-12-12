import { type ChildProcess, execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  BrowserProfileInfo,
  LiveBrowserActionPayload as SharedLiveBrowserActionPayload,
  LiveBrowserAiAction,
  LiveBrowserScreenshotResponse,
  LiveBrowserStatusResponse,
  LiveBrowserTabInfo,
} from "@3pace/shared";
import { browserHandoffManager, HandoffError } from "./browser-handoff.ts";

export type LiveBrowserTab = LiveBrowserTabInfo;
export type LiveBrowserStatus = LiveBrowserStatusResponse & { code?: string };
export type LiveBrowserScreenshotResult = LiveBrowserScreenshotResponse;
export type LiveBrowserActionPayload = SharedLiveBrowserActionPayload;

export interface LiveBrowserLaunchOptions {
  url?: string;
  headless?: boolean;
  profileDir?: string;
  profileId?: string;
  roomId?: string;
  botName?: string;
}

export interface BrowserProfilesResponse {
  ok: boolean;
  roomId: string;
  profileId: string;
  profiles: BrowserProfileInfo[];
  roomProfiles?: Record<string, string>;
  profile?: BrowserProfileInfo;
  backend: "electron" | "chrome_cdp";
  error?: string;
}

interface BrowserProfilesRegistry {
  profiles: BrowserProfileInfo[];
  roomProfiles: Record<string, string>;
}

interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface PendingCdpRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface LiveBrowserState {
  child: ChildProcess | null;
  port: number | null;
  profileDir: string;
  profileId: string;
  headless: boolean;
  ws: WebSocket | null;
  activeTargetId: string | null;
  nextMsgId: number;
  pending: Map<number, PendingCdpRequest>;
  loadListeners: Set<() => void>;
}

const DEFAULT_PROFILE: BrowserProfileInfo = {
  id: "default",
  name: "默认",
  builtIn: true,
};

const state: LiveBrowserState = {
  child: null,
  port: null,
  profileDir: "",
  profileId: "default",
  headless: Boolean(process.env.VITEST || process.env.THREE_PACE_TEST_MODE === "1"),
  ws: null,
  activeTargetId: null,
  nextMsgId: 1,
  pending: new Map(),
  loadListeners: new Set(),
};

const roomActiveTargetId = new Map<string, string>();
const roomBotName = new Map<string, string | null>();
const roomDetached = new Map<string, boolean>();
type LiveBrowserAiActionWithReveal = LiveBrowserAiAction & { reveal?: boolean };
const roomLastAiAction = new Map<string, LiveBrowserAiActionWithReveal>();
const roomLastUrl = new Map<string, string>();
const roomViewportSize = new Map<string, { width: number; height: number }>();
const tabBotNames = new Map<string, string>();

export function getLiveBrowserRoomUrl(roomId?: string | null): string {
  return roomLastUrl.get(normalizeRoomId(roomId)) ?? "";
}

export function setLiveBrowserRoomUrl(roomId: string | null | undefined, url: string): void {
  const norm = normalizeRoomId(roomId);
  const trimmed = typeof url === "string" ? url.trim() : "";
  if (trimmed) {
    roomLastUrl.set(norm, trimmed);
  } else {
    roomLastUrl.delete(norm);
  }
}

let launchInFlight: Promise<LiveBrowserStatus> | null = null;

function normalizeRoomId(roomId?: string | null): string {
  const trimmed = typeof roomId === "string" ? roomId.trim() : "";
  return trimmed || "default";
}

const HUMAN_DRIVING_BROWSER_CODE = "HUMAN_DRIVING_BROWSER";
const HUMAN_DRIVING_BROWSER_ERROR =
  "当前由人工接管浏览器，请等待用户点击「交还给 AI」后再继续操作";

function checkHumanTakeoverBlock(
  normRoom: string,
  sessionId?: string,
  dataDir?: string,
): LiveBrowserStatus | null {
  const candidateSessionIds: string[] = [];
  const explicitSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
  if (explicitSessionId) {
    candidateSessionIds.push(explicitSessionId);
  }
  for (const s of browserHandoffManager.listStatuses(normRoom)) {
    if (s.driver === "human" && !candidateSessionIds.includes(s.sessionId)) {
      candidateSessionIds.push(s.sessionId);
    }
  }
  for (const sid of candidateSessionIds) {
    try {
      browserHandoffManager.assertAiMayDrive(sid);
    } catch (err) {
      if (err instanceof HandoffError && err.code === "wrong_driver") {
        const reg = loadBrowserProfilesRegistry();
        const profileId = getRoomProfileId(normRoom);
        return {
          ok: false,
          code: HUMAN_DRIVING_BROWSER_CODE,
          error: HUMAN_DRIVING_BROWSER_ERROR,
          running: isProcessAlive(),
          url: roomLastUrl.get(normRoom) ?? "",
          title: "",
          tabs: [],
          roomId: normRoom,
          profileId,
          profiles: reg.profiles,
          detached: Boolean(roomDetached.get(normRoom)),
          activeBotName: roomBotName.get(normRoom) ?? null,
          backend: getElectronBrowserBridgeConfig() ? "electron" : "chrome_cdp",
          profileDir: state.profileDir || (dataDir ? profileDirForId(dataDir, profileId) : ""),
          port: state.port,
          chromeAvailable: Boolean(resolveChromeExecutablePath()),
        };
      }
      throw err;
    }
  }
  return null;
}

function formatAiActionLabel(
  action: string,
  opts?: {
    url?: string;
    x?: number;
    y?: number;
    key?: string;
    deltaY?: number;
  },
): string {
  switch (action) {
    case "navigate": {
      const raw = (opts?.url ?? "").trim();
      const shortUrl = raw.length > 44 ? `${raw.slice(0, 44)}…` : raw;
      return shortUrl ? `Open ${shortUrl}` : "Open page";
    }
    case "click": {
      if (typeof opts?.x === "number" && typeof opts?.y === "number") {
        return `Click (${Math.round(opts.x)}, ${Math.round(opts.y)})`;
      }
      return "Click";
    }
    case "type": {
      return "输入文本";
    }
    case "wheel": {
      if (typeof opts?.deltaY === "number" && opts.deltaY !== 0) {
        return opts.deltaY > 0 ? "Scroll ↓" : "Scroll ↑";
      }
      return "Scroll";
    }
    case "key": {
      const k = String(opts?.key ?? "").trim();
      return k ? `Press ${k}` : "Press key";
    }
    case "eval":
      return "Eval";
    case "console":
      return "Console";
    case "back":
      return "Back";
    case "forward":
      return "Forward";
    case "reload":
      return "Reload";
    case "new_tab":
      return "New tab";
    case "select_tab":
      return "Switch tab";
    case "close_tab":
      return "Close tab";
    default:
      return action;
  }
}

function recordRoomAiAction(
  roomId: string,
  input: {
    botName: string;
    action: string;
    label: string;
    x?: number;
    y?: number;
    viewportWidth?: number;
    viewportHeight?: number;
    reveal?: boolean;
  },
): LiveBrowserAiActionWithReveal {
  const normRoom = normalizeRoomId(roomId);
  const vp = roomViewportSize.get(normRoom) ?? { width: 1280, height: 840 };
  const entry: LiveBrowserAiActionWithReveal = {
    botName: input.botName,
    action: input.action,
    label: input.label,
    ...(typeof input.x === "number" && Number.isFinite(input.x) ? { x: Math.round(input.x) } : {}),
    ...(typeof input.y === "number" && Number.isFinite(input.y) ? { y: Math.round(input.y) } : {}),
    viewportWidth: input.viewportWidth ?? vp.width,
    viewportHeight: input.viewportHeight ?? vp.height,
    reveal: input.reveal === true,
    at: Date.now(),
  };
  roomLastAiAction.set(normRoom, entry);
  return entry;
}

function sanitizeProfileId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  return cleaned || "default";
}

// ── Electron Bridge Proxy Helpers ─────────────────────────────────────────────

function getElectronBrowserBridgeConfig(): { url: string; token: string } | null {
  const url = process.env.THREE_PACE_ELECTRON_BRIDGE_URL?.trim();
  const token = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

async function callElectronBrowserBridge<T extends object>(
  method: "GET" | "POST",
  bridgePath: string,
  body?: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<T | null> {
  const bridge = getElectronBrowserBridgeConfig();
  if (!bridge) return null;
  try {
    const headers: Record<string, string> = {
      "X-ThreePace-Bridge-Token": bridge.token,
      Authorization: `Bearer ${bridge.token}`,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(`${bridge.url}${bridgePath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) {
      // Older Electron bridge without /browser/* routes -> allow fallback to Chrome CDP
      return null;
    }
    const text = await res.text();
    if (!text) {
      return { ok: res.ok, backend: "electron" } as unknown as T;
    }
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (parsed && typeof parsed === "object") {
      if (!("backend" in parsed)) {
        parsed.backend = "electron";
      }
      return parsed as T;
    }
    return null;
  } catch {
    // Bridge unreachable -> gracefully fall back to Chrome CDP mode
    return null;
  }
}

// ── Global Shared Profile Registry (~/.3pace/browser-profiles.json) ───────────

export function resolveBrowserProfilesFilePath(): string {
  const override = process.env.THREE_PACE_BROWSER_PROFILES_PATH?.trim();
  if (override) return override;
  return path.join(os.homedir(), ".3pace", "browser-profiles.json");
}

function ensureBuiltInProfile(profiles: BrowserProfileInfo[]): BrowserProfileInfo[] {
  const out: BrowserProfileInfo[] = [];
  const seen = new Set<string>();
  const existingDefault = profiles.find((p) => p && p.id === "default");
  out.push({
    id: "default",
    name: existingDefault?.name?.trim() || DEFAULT_PROFILE.name,
    builtIn: true,
    ...(typeof existingDefault?.createdAt === "number" ? { createdAt: existingDefault.createdAt } : {}),
  });
  seen.add("default");

  for (const p of profiles) {
    if (!p || typeof p !== "object") continue;
    const id = typeof p.id === "string" ? p.id.trim() : "";
    const name = typeof p.name === "string" ? p.name.trim() : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      builtIn: Boolean(p.builtIn),
      ...(typeof p.createdAt === "number" ? { createdAt: p.createdAt } : {}),
    });
  }
  return out;
}

export function loadBrowserProfilesRegistry(): BrowserProfilesRegistry {
  const filePath = resolveBrowserProfilesFilePath();
  try {
    if (fs.existsSync(filePath)) {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<BrowserProfilesRegistry>;
      const profiles = ensureBuiltInProfile(Array.isArray(raw.profiles) ? raw.profiles : []);
      const validIds = new Set(profiles.map((p) => p.id));
      const roomProfiles: Record<string, string> = {};
      if (raw.roomProfiles && typeof raw.roomProfiles === "object") {
        for (const [k, v] of Object.entries(raw.roomProfiles)) {
          if (typeof v === "string" && validIds.has(v)) {
            roomProfiles[k] = v;
          }
        }
      }
      return { profiles, roomProfiles };
    }
  } catch {
    // fallback to default registry on malformed/unreadable file
  }
  return {
    profiles: [{ ...DEFAULT_PROFILE }],
    roomProfiles: {},
  };
}

function saveBrowserProfilesRegistry(reg: BrowserProfilesRegistry): void {
  const filePath = resolveBrowserProfilesFilePath();
  const normalized: BrowserProfilesRegistry = {
    profiles: ensureBuiltInProfile(reg.profiles),
    roomProfiles: { ...reg.roomProfiles },
  };
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    // ignore disk write errors in read-only test sandboxes
  }
}

export function getRoomProfileId(roomId?: string | null): string {
  const reg = loadBrowserProfilesRegistry();
  const key = normalizeRoomId(roomId);
  const mapped = reg.roomProfiles[key];
  if (mapped && reg.profiles.some((p) => p.id === mapped)) {
    return mapped;
  }
  return "default";
}

export async function listBrowserProfiles(roomId?: string): Promise<BrowserProfilesResponse> {
  const normRoom = normalizeRoomId(roomId);
  const qs = `?roomId=${encodeURIComponent(normRoom)}`;
  const bridged = await callElectronBrowserBridge<BrowserProfilesResponse>("GET", `/browser/profiles${qs}`);
  if (bridged) {
    return {
      ...bridged,
      roomId: bridged.roomId ?? normRoom,
      profileId: bridged.profileId ?? "default",
      profiles: Array.isArray(bridged.profiles) ? bridged.profiles : [{ ...DEFAULT_PROFILE }],
      backend: "electron",
    };
  }
  const reg = loadBrowserProfilesRegistry();
  const profileId = reg.roomProfiles[normRoom] && reg.profiles.some((p) => p.id === reg.roomProfiles[normRoom])
    ? reg.roomProfiles[normRoom]!
    : "default";
  return {
    ok: true,
    roomId: normRoom,
    profileId,
    profiles: reg.profiles,
    roomProfiles: reg.roomProfiles,
    backend: "chrome_cdp",
  };
}

export async function createBrowserProfile(input: {
  name: string;
  roomId?: string;
  activate?: boolean;
}): Promise<BrowserProfilesResponse> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const normRoom = normalizeRoomId(input.roomId);
  if (!name) {
    const reg = loadBrowserProfilesRegistry();
    return {
      ok: false,
      roomId: normRoom,
      profileId: getRoomProfileId(normRoom),
      profiles: reg.profiles,
      backend: "chrome_cdp",
      error: "Profile 名称不能为空",
    };
  }

  const bridged = await callElectronBrowserBridge<BrowserProfilesResponse>("POST", "/browser/profiles", {
    name,
    roomId: normRoom,
    ...(typeof input.activate === "boolean" ? { activate: input.activate } : {}),
  });
  if (bridged) {
    return { ...bridged, backend: "electron" };
  }

  const reg = loadBrowserProfilesRegistry();
  const profile: BrowserProfileInfo = {
    id: `prof_${crypto.randomBytes(4).toString("hex")}`,
    name: name.slice(0, 48),
    builtIn: false,
    createdAt: Date.now(),
  };
  reg.profiles.push(profile);
  if (input.activate && input.roomId) {
    reg.roomProfiles[normRoom] = profile.id;
  }
  saveBrowserProfilesRegistry(reg);

  return {
    ok: true,
    roomId: normRoom,
    profileId: reg.roomProfiles[normRoom] ?? "default",
    profile,
    profiles: reg.profiles,
    roomProfiles: reg.roomProfiles,
    backend: "chrome_cdp",
  };
}

// ── Chrome Executable & URL Validation ────────────────────────────────────────

/**
 * Keychain flags for a Chrome launch. Headless: always `--use-mock-keychain --password-store=basic` (no keychain
 * prompt, ever). Headed on macOS: with an isolated HOME (tests, sandboxes) there is no login keychain and Chrome
 * blocks its first http(s) navigation on "Chrome Safe Storage" — then the mock keychain is used too; a real HOME keeps
 * the real keychain so the visible login browser's encrypted cookies stay readable.
 */
export function chromeKeychainArgs(env: { home?: string; platform?: NodeJS.Platform; headless?: boolean } = {}): string[] {
  // headless runs never need the user's keychain: always mocked, so no run can raise a keychain prompt
  if (env.headless) return ["--use-mock-keychain", "--password-store=basic"];
  const platform = env.platform ?? process.platform;
  if (platform !== "darwin") return [];
  const home = env.home ?? os.homedir();
  const keychains = path.join(home, "Library", "Keychains");
  const hasLogin = ["login.keychain-db", "login.keychain"].some((f) => fs.existsSync(path.join(keychains, f)));
  return hasLogin ? [] : ["--use-mock-keychain", "--password-store=basic"];
}


/** Live Browser launch flags. Headless launches ALWAYS carry the keychain guard (never a keychain prompt). */
export function liveBrowserChromeArgs(opts: { profileDir: string; port: number; headless: boolean; url: string }): string[] {
  // CRITICAL: NEVER pass --enable-automation and ALWAYS disable AutomationControlled so Google/OAuth login is NOT blocked!
  const args = [
    `--user-data-dir=${opts.profileDir}`,
    `--remote-debugging-port=${opts.port}`,
    "--remote-debugging-address=127.0.0.1",
    "--window-size=1280,840",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-blink-features=AutomationControlled",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    ...chromeKeychainArgs({ headless: opts.headless }),
  ];
  if (opts.headless) args.push("--headless=new", "--disable-gpu");
  args.push(opts.url);
  return args;
}

const STRICT_OAUTH_LOGIN_HOSTS = new Set([
  "accounts.google.com",
  "login.microsoftonline.com",
  "appleid.apple.com",
]);

const HEADED_LOGIN_TIP =
  "检测到严格 OAuth 登录页（Google / Microsoft / Apple），无头浏览器可能被安全策略拦截。请点击「真实 Chrome 登录」在真实 Chrome 窗口中完成登录，登录态会自动保存并共享。";

export function isStrictOAuthLoginUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return STRICT_OAUTH_LOGIN_HOSTS.has(host);
  } catch {
    return false;
  }
}

function withHeadedLoginHintIfNeeded(
  status: LiveBrowserStatus,
  fallbackUrl?: string,
  isHeadlessOverride?: boolean,
): LiveBrowserStatus {
  const isHeadless = isHeadlessOverride ?? state.headless;
  if (!isHeadless) return status;
  const targetUrl = status.url || fallbackUrl || "";
  if (!isStrictOAuthLoginUrl(targetUrl)) return status;
  return {
    ...status,
    requiresHeadedLogin: true,
    headedLoginTip: HEADED_LOGIN_TIP,
  };
}

export function resolveChromeExecutablePath(): string | null {
  const envPath = process.env.CHROME_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function validateBrowserUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "URL 不能为空" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `无效的 URL: ${trimmed}` };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return { ok: false, error: `不允许的协议 ${protocol}，仅允许 http:// 或 https://` };
  }
  return { ok: true, url: parsed.toString() };
}

async function allocateFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("无法分配空闲端口")));
        return;
      }
      const port = addr.port;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function rejectAllPending(reason: string): void {
  for (const [, req] of state.pending) {
    clearTimeout(req.timer);
    req.reject(new Error(reason));
  }
  state.pending.clear();
  state.loadListeners.clear();
}

function closeWebSocket(): void {
  const ws = state.ws;
  state.ws = null;
  rejectAllPending("CDP WebSocket closed");
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore close errors
    }
  }
}

async function fetchCdpTargets(port: number): Promise<CdpTargetInfo[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter((t): t is CdpTargetInfo => Boolean(t && typeof t === "object" && (t as CdpTargetInfo).type === "page"));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function connectToTarget(target: CdpTargetInfo, roomId?: string): Promise<void> {
  if (!target.webSocketDebuggerUrl) {
    throw new Error(`目标页面缺少 webSocketDebuggerUrl (${target.id})`);
  }
  const normRoom = normalizeRoomId(roomId);
  if (
    state.ws &&
    state.ws.readyState === WebSocket.OPEN &&
    state.activeTargetId === target.id
  ) {
    roomActiveTargetId.set(normRoom, target.id);
    return;
  }
  closeWebSocket();

  const wsUrl = target.webSocketDebuggerUrl;
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const openTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error("连接 Chrome CDP WebSocket 超时"));
      }
    }, 6000);

    ws.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      state.ws = ws;
      state.activeTargetId = target.id;
      roomActiveTargetId.set(normRoom, target.id);
      resolve();
    });

    ws.addEventListener("error", () => {
      if (!settled) {
        settled = true;
        clearTimeout(openTimer);
        reject(new Error("连接 Chrome CDP WebSocket 失败"));
      }
    });

    ws.addEventListener("close", () => {
      if (state.ws === ws) {
        state.ws = null;
        rejectAllPending("CDP WebSocket disconnected");
      }
    });

    ws.addEventListener("message", (event) => {
      try {
        const raw = typeof event.data === "string" ? event.data : String(event.data ?? "");
        const parsed = JSON.parse(raw) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string };
          method?: string;
        };
        if (typeof parsed.id === "number") {
          const entry = state.pending.get(parsed.id);
          if (entry) {
            state.pending.delete(parsed.id);
            clearTimeout(entry.timer);
            if (parsed.error) {
              entry.reject(new Error(parsed.error.message || "CDP command failed"));
            } else {
              entry.resolve(parsed.result ?? {});
            }
          }
        } else if (parsed.method === "Page.loadEventFired" || parsed.method === "Page.frameStoppedLoading") {
          for (const listener of [...state.loadListeners]) {
            listener();
          }
        }
      } catch {
        // ignore malformed frames
      }
    });
  });

  await sendCdp("Page.enable").catch(() => {});
  await sendCdp("Runtime.enable").catch(() => {});
}

async function ensureConnectedPage(roomId?: string): Promise<CdpTargetInfo | null> {
  if (!state.port) return null;
  const targets = await fetchCdpTargets(state.port);
  if (targets.length === 0) return null;

  const normRoom = normalizeRoomId(roomId);
  const preferredId = roomActiveTargetId.get(normRoom) ?? state.activeTargetId;
  let chosen = targets.find((t) => t.id === preferredId && t.webSocketDebuggerUrl);
  if (!chosen) {
    chosen = targets.find((t) => Boolean(t.webSocketDebuggerUrl)) ?? targets[0]!;
  }
  if (
    !state.ws ||
    state.ws.readyState !== WebSocket.OPEN ||
    state.activeTargetId !== chosen.id
  ) {
    await connectToTarget(chosen, normRoom);
  }
  return chosen;
}

async function sendCdp(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 10000,
): Promise<Record<string, unknown>> {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    await ensureConnectedPage();
  }
  const ws = state.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    throw new Error("Live browser CDP 连接未就绪");
  }
  const id = state.nextMsgId++;
  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error(`CDP ${method} 超时`));
    }, timeoutMs);
    state.pending.set(id, { resolve, reject, timer });
    try {
      ws.send(JSON.stringify({ id, method, params }));
    } catch (err) {
      state.pending.delete(id);
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

async function waitForPageLoad(timeoutMs = 3000): Promise<void> {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      state.loadListeners.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    state.loadListeners.add(finish);
  });
  await new Promise((r) => setTimeout(r, 120));
}

function profileDirForId(dataDir: string, profileId: string): string {
  if (!profileId || profileId === "default") {
    return path.join(dataDir, "chrome-profile");
  }
  return path.join(dataDir, "chrome-profiles", sanitizeProfileId(profileId));
}

function isProcessAlive(): boolean {
  return Boolean(state.child && state.child.exitCode === null && !state.child.killed && state.port);
}

async function buildStatus(dataDir: string, roomId?: string): Promise<LiveBrowserStatus> {
  const normRoom = normalizeRoomId(roomId);
  const reg = loadBrowserProfilesRegistry();
  const profileId =
    reg.roomProfiles[normRoom] && reg.profiles.some((p) => p.id === reg.roomProfiles[normRoom])
      ? reg.roomProfiles[normRoom]!
      : "default";
  const chromeAvailable = Boolean(resolveChromeExecutablePath());
  const profileDir = state.profileDir || profileDirForId(dataDir, profileId);
  const detached = Boolean(roomDetached.get(normRoom));
  const activeBotName = roomBotName.get(normRoom) ?? null;
  const lastAiAction = roomLastAiAction.get(normRoom) ?? null;

  if (!isProcessAlive() || !state.port) {
    return {
      ok: true,
      running: false,
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId,
      profiles: reg.profiles,
      detached,
      activeBotName,
      lastAiAction,
      backend: "chrome_cdp",
      profileDir,
      port: null,
      chromeAvailable,
    };
  }

  const targets = await fetchCdpTargets(state.port);
  if (targets.length === 0) {
    return {
      ok: true,
      running: false,
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId,
      profiles: reg.profiles,
      detached,
      activeBotName,
      lastAiAction,
      backend: "chrome_cdp",
      profileDir,
      port: null,
      chromeAvailable,
    };
  }

  const preferredId = roomActiveTargetId.get(normRoom) ?? state.activeTargetId;
  const active = targets.find((t) => t.id === preferredId) ?? targets[0]!;
  state.activeTargetId = active.id;
  roomActiveTargetId.set(normRoom, active.id);

  const tabs: LiveBrowserTab[] = targets.map((t) => ({
    id: t.id,
    title: t.title || t.url || "New Tab",
    url: t.url || "about:blank",
    active: t.id === active.id,
    botName: tabBotNames.get(t.id) ?? null,
  }));

  return withHeadedLoginHintIfNeeded(
    {
      ok: true,
      running: true,
      url: active.url || "about:blank",
      title: active.title || active.url || "",
      tabs,
      roomId: normRoom,
      profileId,
      profiles: reg.profiles,
      detached,
      activeBotName,
      lastAiAction,
      backend: "chrome_cdp",
      profileDir,
      port: state.port,
      chromeAvailable,
    },
    active.url,
    state.headless,
  );
}

export async function getLiveBrowserStatus(
  dataDir: string,
  opts?: { roomId?: string },
): Promise<LiveBrowserStatus> {
  const normRoom = normalizeRoomId(opts?.roomId);
  const qs = `?roomId=${encodeURIComponent(normRoom)}`;
  // 1. Prefer the user's live visible <webview> if attached in Electron
  const liveWebview = await callElectronBrowserBridge<LiveBrowserStatus & { attached?: boolean }>(
    "GET",
    `/browser-webview/status${qs}`,
  );
  if (liveWebview && liveWebview.attached !== false && liveWebview.ok && liveWebview.running) {
    if (liveWebview.url && /^https?:\/\//i.test(liveWebview.url)) {
      setLiveBrowserRoomUrl(normRoom, liveWebview.url);
    }
    const reg = loadBrowserProfilesRegistry();
    return {
      ...liveWebview,
      roomId: liveWebview.roomId ?? normRoom,
      profileId: liveWebview.profileId ?? getRoomProfileId(normRoom),
      profiles: liveWebview.profiles ?? reg.profiles,
      activeBotName: liveWebview.activeBotName ?? roomBotName.get(normRoom) ?? null,
      lastAiAction: liveWebview.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
      backend: "electron",
    };
  }

  // 2. Fallback to Electron BrowserHost / Chrome CDP
  const bridged = await callElectronBrowserBridge<LiveBrowserStatus>("GET", `/browser/status${qs}`);
  if (bridged) {
    if (bridged.url && /^https?:\/\//i.test(bridged.url)) {
      setLiveBrowserRoomUrl(normRoom, bridged.url);
    }
    return {
      ...bridged,
      roomId: bridged.roomId ?? normRoom,
      lastAiAction: bridged.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
      backend: "electron",
    };
  }
  return await buildStatus(dataDir, normRoom);
}

export async function launchLiveBrowser(
  dataDir: string,
  opts?: LiveBrowserLaunchOptions,
): Promise<LiveBrowserStatus> {
  const normRoom = normalizeRoomId(opts?.roomId);
  if (opts?.botName?.trim()) {
    roomBotName.set(normRoom, opts.botName.trim());
  }

  const bridged = await callElectronBrowserBridge<LiveBrowserStatus>("POST", "/browser/launch", {
    roomId: normRoom,
    ...(opts?.url ? { url: opts.url } : {}),
    ...(typeof opts?.headless === "boolean" ? { headless: opts.headless } : {}),
    ...(opts?.profileDir ? { profileDir: opts.profileDir } : {}),
    ...(opts?.profileId ? { profileId: opts.profileId } : {}),
    ...(opts?.botName ? { botName: opts.botName } : {}),
  });
  if (bridged) {
    return { ...bridged, roomId: bridged.roomId ?? normRoom, backend: "electron" };
  }

  if (launchInFlight) {
    const existing = await launchInFlight;
    if (existing.ok && existing.running && opts?.url) {
      return await navigateLiveBrowser(opts.url, dataDir, { roomId: normRoom, botName: opts.botName });
    }
    return existing;
  }

  const runLaunch = async (): Promise<LiveBrowserStatus> => {
    const chromePath = resolveChromeExecutablePath();
    const reg = loadBrowserProfilesRegistry();
    const requestedProfileId = opts?.profileId?.trim();
    if (requestedProfileId && reg.profiles.some((p) => p.id === requestedProfileId)) {
      reg.roomProfiles[normRoom] = requestedProfileId;
      saveBrowserProfilesRegistry(reg);
    }
    const effectiveProfileId =
      reg.roomProfiles[normRoom] && reg.profiles.some((p) => p.id === reg.roomProfiles[normRoom])
        ? reg.roomProfiles[normRoom]!
        : "default";
    const targetProfileDir = opts?.profileDir?.trim() || profileDirForId(dataDir, effectiveProfileId);
    // Default headed (headless: false) in interactive desktop runtime so OAuth/CAPTCHA/login works cleanly;
    // stay headless in automated tests (VITEST / THREE_PACE_TEST_MODE=1) or when caller explicitly requests headless: true.
    const headless =
      typeof opts?.headless === "boolean"
        ? opts.headless
        : Boolean(process.env.VITEST || process.env.THREE_PACE_TEST_MODE === "1");

    if (!chromePath) {
      return {
        ok: false,
        running: false,
        url: "",
        title: "",
        tabs: [],
        roomId: normRoom,
        profileId: effectiveProfileId,
        profiles: reg.profiles,
        detached: Boolean(roomDetached.get(normRoom)),
        activeBotName: roomBotName.get(normRoom) ?? null,
        backend: "chrome_cdp",
        profileDir: targetProfileDir,
        port: null,
        chromeAvailable: false,
        error: "未检测到本机 Google Chrome，请安装 Google Chrome 或设置 CHROME_PATH 环境变量",
      };
    }

    let validatedUrl: string | undefined;
    if (opts?.url?.trim()) {
      const check = validateBrowserUrl(opts.url);
      if (!check.ok) {
        return {
          ok: false,
          running: isProcessAlive(),
          url: "",
          title: "",
          tabs: [],
          roomId: normRoom,
          profileId: effectiveProfileId,
          profiles: reg.profiles,
          detached: Boolean(roomDetached.get(normRoom)),
          activeBotName: roomBotName.get(normRoom) ?? null,
          backend: "chrome_cdp",
          profileDir: targetProfileDir,
          port: state.port,
          chromeAvailable: true,
          error: check.error,
        };
      }
      validatedUrl = check.url;
    }

    // Reuse running instance if alive and compatible
    if (isProcessAlive() && state.port) {
      const targets = await fetchCdpTargets(state.port);
      if (targets.length > 0) {
        const sameProfile = path.resolve(state.profileDir) === path.resolve(targetProfileDir);
        const sameHeadless = opts?.headless === undefined || opts.headless === state.headless;
        if (sameProfile && sameHeadless) {
          await ensureConnectedPage(normRoom);
          if (validatedUrl) {
            return await navigateLiveBrowser(validatedUrl, dataDir, {
              roomId: normRoom,
              botName: opts?.botName,
            });
          }
          return await buildStatus(dataDir, normRoom);
        }
        await stopLiveBrowserInternal();
      } else {
        await stopLiveBrowserInternal();
      }
    }

    fs.mkdirSync(targetProfileDir, { recursive: true });
    const port = await allocateFreeLoopbackPort();

    const args = liveBrowserChromeArgs({ profileDir: targetProfileDir, port, headless, url: validatedUrl ?? "about:blank" });

    const child = spawn(chromePath, args, {
      stdio: "ignore",
      detached: false,
    });

    state.child = child;
    state.port = port;
    state.profileDir = targetProfileDir;
    state.profileId = effectiveProfileId;
    state.headless = headless;
    state.activeTargetId = null;

    child.once("exit", () => {
      if (state.child === child) {
        closeWebSocket();
        state.child = null;
        state.port = null;
        state.activeTargetId = null;
      }
    });

    const deadline = Date.now() + 12_000;
    let readyTarget: CdpTargetInfo | null = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.killed) {
        break;
      }
      const targets = await fetchCdpTargets(port);
      const page = targets.find((t) => Boolean(t.webSocketDebuggerUrl));
      if (page) {
        readyTarget = page;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!readyTarget) {
      await stopLiveBrowserInternal();
      return {
        ok: false,
        running: false,
        url: "",
        title: "",
        tabs: [],
        roomId: normRoom,
        profileId: effectiveProfileId,
        profiles: reg.profiles,
        detached: Boolean(roomDetached.get(normRoom)),
        activeBotName: roomBotName.get(normRoom) ?? null,
        backend: "chrome_cdp",
        profileDir: targetProfileDir,
        port: null,
        chromeAvailable: true,
        error: "启动 Google Chrome CDP 调试端口超时",
      };
    }

    if (opts?.botName?.trim()) {
      tabBotNames.set(readyTarget.id, opts.botName.trim());
    }
    await connectToTarget(readyTarget, normRoom);
    if (validatedUrl) {
      await waitForPageLoad(2500);
    }
    return await buildStatus(dataDir, normRoom);
  };

  launchInFlight = runLaunch().finally(() => {
    launchInFlight = null;
  });
  return await launchInFlight;
}

export async function navigateLiveBrowser(
  url: string,
  dataDir?: string,
  opts?: { roomId?: string; tabId?: string; botName?: string; revealScreen?: boolean; sessionId?: string },
): Promise<LiveBrowserStatus> {
  const normRoom = normalizeRoomId(opts?.roomId);
  const humanBlocked = checkHumanTakeoverBlock(normRoom, opts?.sessionId, dataDir);
  if (humanBlocked) {
    return humanBlocked;
  }
  const revealScreen = opts?.revealScreen === true;
  const check = validateBrowserUrl(url);

  if (!check.ok) {
    const reg = loadBrowserProfilesRegistry();
    const profileId = getRoomProfileId(normRoom);
    return {
      ok: false,
      running: isProcessAlive(),
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId,
      profiles: reg.profiles,
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      backend: getElectronBrowserBridgeConfig() ? "electron" : "chrome_cdp",
      profileDir: state.profileDir || (dataDir ? profileDirForId(dataDir, profileId) : ""),
      port: state.port,
      chromeAvailable: Boolean(resolveChromeExecutablePath()),
      error: check.error,
    };
  }

  roomLastUrl.set(normRoom, check.url);

  if (opts?.botName?.trim()) {
    const actingBot = opts.botName.trim();
    roomBotName.set(normRoom, actingBot);
    recordRoomAiAction(normRoom, {
      botName: actingBot,
      action: "navigate",
      label: formatAiActionLabel("navigate", { url: check.url }),
      reveal: revealScreen,
    });
  }

  // 1. Try the user's live visible <webview> first (only auto-opens BrowserSplitPane when revealScreen === true)
  const liveWebviewNav = await callElectronBrowserBridge<LiveBrowserStatus & { attached?: boolean }>(
    "POST",
    "/browser-webview/navigate",
    {
      roomId: normRoom,
      url: check.url,
      revealScreen,
      ...(opts?.tabId?.trim() ? { tabId: opts.tabId.trim() } : {}),
      ...(opts?.botName ? { botName: opts.botName } : {}),
    },
  );
  if (liveWebviewNav && liveWebviewNav.attached === true && liveWebviewNav.ok) {
    const reg = loadBrowserProfilesRegistry();
    const liveStatus: LiveBrowserStatus = {
      ...liveWebviewNav,
      roomId: liveWebviewNav.roomId ?? normRoom,
      profileId: liveWebviewNav.profileId ?? getRoomProfileId(normRoom),
      profiles: liveWebviewNav.profiles ?? reg.profiles,
      activeBotName: liveWebviewNav.activeBotName ?? roomBotName.get(normRoom) ?? null,
      lastAiAction: liveWebviewNav.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
      backend: "electron",
    };
    return withHeadedLoginHintIfNeeded(liveStatus, check.url, false);
  }

  // 2. Fallback to Electron BrowserHost / Chrome CDP
  const bridged = await callElectronBrowserBridge<LiveBrowserStatus>("POST", "/browser/navigate", {
    roomId: normRoom,
    url: check.url,
    revealScreen,
    ...(opts?.tabId?.trim() ? { tabId: opts.tabId.trim() } : {}),
    ...(opts?.botName ? { botName: opts.botName } : {}),
  });
  if (bridged) {
    const bridgedStatus: LiveBrowserStatus = {
      ...bridged,
      roomId: bridged.roomId ?? normRoom,
      lastAiAction: bridged.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
      backend: "electron",
    };
    return withHeadedLoginHintIfNeeded(bridgedStatus, check.url, !bridged.detached);
  }

  const effectiveDataDir = dataDir || path.dirname(state.profileDir || ".");
  const profileId = getRoomProfileId(normRoom);
  const profileDir = state.profileDir || profileDirForId(effectiveDataDir, profileId);
  const chromeAvailable = Boolean(resolveChromeExecutablePath());

  if (!isProcessAlive() || !state.port) {
    if (dataDir) {
      const launched = await launchLiveBrowser(dataDir, {
        url: check.url,
        roomId: normRoom,
        botName: opts?.botName,
      });
      return withHeadedLoginHintIfNeeded(launched, check.url, state.headless);
    }
    return {
      ok: false,
      running: false,
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId,
      profiles: loadBrowserProfilesRegistry().profiles,
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      backend: "chrome_cdp",
      profileDir,
      port: null,
      chromeAvailable,
      error: "Live browser 尚未启动，请先调用 launchLiveBrowser",
    };
  }

  try {
    const target = await ensureConnectedPage(normRoom);
    if (target && opts?.botName?.trim()) {
      tabBotNames.set(target.id, opts.botName.trim());
    }
    const loadWait = waitForPageLoad(3000);
    await sendCdp("Page.navigate", { url: check.url });
    await loadWait;
    const status = await buildStatus(effectiveDataDir, normRoom);
    return withHeadedLoginHintIfNeeded(status, check.url, state.headless);
  } catch (err) {
    return {
      ok: false,
      running: isProcessAlive(),
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId,
      profiles: loadBrowserProfilesRegistry().profiles,
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      backend: "chrome_cdp",
      profileDir,
      port: state.port,
      chromeAvailable,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function captureLiveBrowserScreenshot(opts?: {
  format?: "jpeg" | "png";
  quality?: number;
  roomId?: string;
  botName?: string;
  revealScreen?: boolean;
}): Promise<LiveBrowserScreenshotResult> {
  const normRoom = normalizeRoomId(opts?.roomId);
  const revealScreen = opts?.revealScreen === true;
  const format = opts?.format === "png" ? "png" : "jpeg";
  const quality =
    typeof opts?.quality === "number" && Number.isFinite(opts.quality)
      ? Math.max(10, Math.min(100, Math.round(opts.quality)))
      : 78;

  if (opts?.botName?.trim()) {
    const actingBot = opts.botName.trim();
    roomBotName.set(normRoom, actingBot);
    recordRoomAiAction(normRoom, {
      botName: actingBot,
      action: "screenshot",
      label: "Screenshot",
      reveal: revealScreen,
    });
  }

  const qs = new URLSearchParams();
  qs.set("format", format);
  qs.set("quality", String(quality));
  qs.set("roomId", normRoom);
  if (revealScreen) qs.set("revealScreen", "true");

  // 1. Prefer capturing the user's live visible <webview> when attached
  const liveShot = await callElectronBrowserBridge<LiveBrowserScreenshotResult & { attached?: boolean }>(
    "GET",
    `/browser-webview/screenshot?${qs.toString()}`,
  );
  if (liveShot && liveShot.attached === true && liveShot.ok && liveShot.dataUrl) {
    if (typeof liveShot.width === "number" && liveShot.width > 0 && typeof liveShot.height === "number" && liveShot.height > 0) {
      roomViewportSize.set(normRoom, { width: liveShot.width, height: liveShot.height });
    }
    return {
      ...liveShot,
      roomId: liveShot.roomId ?? normRoom,
      profileId: liveShot.profileId ?? getRoomProfileId(normRoom),
      activeBotName: liveShot.activeBotName ?? roomBotName.get(normRoom) ?? null,
      lastAiAction: liveShot.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
    };
  }

  // 2. Fallback to Electron BrowserHost / Chrome CDP
  const bridged = await callElectronBrowserBridge<LiveBrowserScreenshotResult>(
    "GET",
    `/browser/screenshot?${qs.toString()}`,
  );
  if (bridged) {
    if (typeof bridged.width === "number" && bridged.width > 0 && typeof bridged.height === "number" && bridged.height > 0) {
      roomViewportSize.set(normRoom, { width: bridged.width, height: bridged.height });
    }
    return {
      ...bridged,
      roomId: bridged.roomId ?? normRoom,
      lastAiAction: bridged.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
    };
  }

  if (!isProcessAlive() || !state.port) {
    return {
      ok: false,
      roomId: normRoom,
      profileId: getRoomProfileId(normRoom),
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      error: "Live browser 尚未启动",
    };
  }

  try {
    const target = await ensureConnectedPage(normRoom);
    const shotParams: Record<string, unknown> = { format };
    if (format === "jpeg") {
      shotParams.quality = quality;
    }
    const shot = await sendCdp("Page.captureScreenshot", shotParams, 10000);
    const data = typeof shot.data === "string" ? shot.data : "";
    if (!data) {
      return { ok: false, roomId: normRoom, error: "未能获取页面截图数据" };
    }

    let width = 1280;
    let height = 840;
    let url = target?.url ?? "";
    let title = target?.title ?? "";

    try {
      const meta = await sendCdp(
        "Runtime.evaluate",
        {
          expression:
            "JSON.stringify({ w: window.innerWidth || 1280, h: window.innerHeight || 840, url: location.href, title: document.title })",
          returnByValue: true,
        },
        3000,
      );
      const val = (meta.result as { value?: string } | undefined)?.value;
      if (typeof val === "string") {
        const parsed = JSON.parse(val) as { w?: number; h?: number; url?: string; title?: string };
        if (typeof parsed.w === "number" && parsed.w > 0) width = parsed.w;
        if (typeof parsed.h === "number" && parsed.h > 0) height = parsed.h;
        if (typeof parsed.url === "string") url = parsed.url;
        if (typeof parsed.title === "string") title = parsed.title;
      }
    } catch {
      // keep target metadata fallback
    }

    roomViewportSize.set(normRoom, { width, height });

    return {
      ok: true,
      dataUrl: `data:image/${format};base64,${data}`,
      width,
      height,
      url,
      title,
      roomId: normRoom,
      profileId: getRoomProfileId(normRoom),
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      lastAiAction: roomLastAiAction.get(normRoom) ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      roomId: normRoom,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const KEY_DEFINITIONS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
};

export interface LiveBrowserConsoleLogEntry {
  level: string;
  message: string;
  line?: number;
  sourceId?: string;
  at: number;
}

export type ExtendedLiveBrowserActionPayload = Omit<LiveBrowserActionPayload, "action"> & {
  action: LiveBrowserActionPayload["action"] | "eval" | "console" | "read_dom" | "scroll" | "press";
  button?: "left" | "right" | "middle";
  selector?: string;
  script?: string;
  expression?: string;
  revealScreen?: boolean;
  expectedOrigin?: string;
  sessionId?: string;
};

export type LiveBrowserActionResult = LiveBrowserStatus & {
  focusedEditable?: boolean;
  evalResult?: unknown;
  consoleLogs?: LiveBrowserConsoleLogEntry[];
};

export async function dispatchLiveBrowserAction(
  payload: ExtendedLiveBrowserActionPayload,
  dataDir?: string,
): Promise<LiveBrowserActionResult> {
  const normRoom = normalizeRoomId(payload.roomId);
  const humanBlocked = checkHumanTakeoverBlock(normRoom, payload.sessionId, dataDir);
  if (humanBlocked) {
    return humanBlocked;
  }
  const revealScreen = payload.revealScreen === true;
  // Normalize popout -> detach alias before sending to bridge or handling locally
  const normalizedAction = payload.action === "popout" ? "detach" : payload.action;

  if (payload.botName?.trim()) {
    const actingBot = payload.botName.trim();
    roomBotName.set(normRoom, actingBot);
    const numX = typeof payload.x === "number" && Number.isFinite(payload.x) ? payload.x : undefined;
    const numY = typeof payload.y === "number" && Number.isFinite(payload.y) ? payload.y : undefined;
    const numDeltaY =
      typeof payload.deltaY === "number" && Number.isFinite(payload.deltaY) ? payload.deltaY : undefined;
    recordRoomAiAction(normRoom, {
      botName: actingBot,
      action: normalizedAction,
      label: formatAiActionLabel(normalizedAction, {
        url: payload.url,
        x: numX,
        y: numY,
        key: payload.key,
        deltaY: numDeltaY,
      }),
      reveal: revealScreen,
      ...(normalizedAction === "click" || normalizedAction === "wheel" ? { x: numX, y: numY } : {}),
    });
  }

  // 1. Prefer executing directly on the user's live visible <webview> when attached
  const liveAction = await callElectronBrowserBridge<LiveBrowserActionResult & { attached?: boolean }>(
    "POST",
    "/browser-webview/action",
    {
      ...payload,
      roomId: normRoom,
      action: normalizedAction,
    },
  );
  if (liveAction && liveAction.attached === true) {
    if (typeof liveAction.url === "string" && liveAction.url.trim()) {
      roomLastUrl.set(normRoom, liveAction.url.trim());
    }
    const reg = loadBrowserProfilesRegistry();
    return {
      ...liveAction,
      roomId: liveAction.roomId ?? normRoom,
      profileId: liveAction.profileId ?? getRoomProfileId(normRoom),
      profiles: liveAction.profiles ?? reg.profiles,
      activeBotName: liveAction.activeBotName ?? roomBotName.get(normRoom) ?? null,
      lastAiAction: liveAction.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
      backend: "electron",
      ...(typeof liveAction.focusedEditable === "boolean" ? { focusedEditable: liveAction.focusedEditable } : {}),
      ...("evalResult" in liveAction ? { evalResult: liveAction.evalResult } : {}),
      ...(Array.isArray(liveAction.consoleLogs) ? { consoleLogs: liveAction.consoleLogs } : {}),
    };
  }

  // 2. Fallback to Electron BrowserHost / Chrome CDP
  const bridged = await callElectronBrowserBridge<LiveBrowserActionResult>("POST", "/browser/action", {
    ...payload,
    roomId: normRoom,
    action: normalizedAction,
  });
  if (bridged) {
    return {
      ...bridged,
      roomId: bridged.roomId ?? normRoom,
      lastAiAction: bridged.lastAiAction ?? roomLastAiAction.get(normRoom) ?? null,
      backend: "electron",
      ...(typeof bridged.focusedEditable === "boolean" ? { focusedEditable: bridged.focusedEditable } : {}),
      ...("evalResult" in bridged ? { evalResult: bridged.evalResult } : {}),
      ...(Array.isArray(bridged.consoleLogs) ? { consoleLogs: bridged.consoleLogs } : {}),
    };
  }

  const effectiveDataDir = dataDir || path.dirname(state.profileDir || ".");
  const chromeAvailable = Boolean(resolveChromeExecutablePath());

  // Profile & window-state actions that work even before Chrome is launched
  if (normalizedAction === "set_profile") {
    const targetProfileId = String(payload.profileId ?? "").trim();
    const reg = loadBrowserProfilesRegistry();
    if (!targetProfileId || !reg.profiles.some((p) => p.id === targetProfileId)) {
      const currentStatus = await buildStatus(effectiveDataDir, normRoom);
      return {
        ...currentStatus,
        ok: false,
        error: `未找到浏览器 Profile: ${targetProfileId || "(空)"}`,
      };
    }
    reg.roomProfiles[normRoom] = targetProfileId;
    saveBrowserProfilesRegistry(reg);

    if (isProcessAlive() && state.profileId !== targetProfileId) {
      const prevStatus = await buildStatus(effectiveDataDir, normRoom);
      const prevUrl = prevStatus.url && /^https?:\/\//i.test(prevStatus.url) ? prevStatus.url : undefined;
      await stopLiveBrowserInternal();
      return await launchLiveBrowser(effectiveDataDir, {
        roomId: normRoom,
        profileId: targetProfileId,
        headless: state.headless,
        ...(prevUrl ? { url: prevUrl } : {}),
      });
    }
    return await buildStatus(effectiveDataDir, normRoom);
  }

  if (normalizedAction === "create_profile") {
    const profileName = String(payload.profileName ?? payload.text ?? "").trim();
    const created = await createBrowserProfile({
      name: profileName,
      roomId: payload.roomId ? normRoom : undefined,
      activate: Boolean(payload.roomId),
    });
    const status = await buildStatus(effectiveDataDir, normRoom);
    if (!created.ok) {
      return { ...status, ok: false, error: created.error };
    }
    return { ...status, ok: true, profiles: created.profiles, profileId: created.profileId };
  }

  if (normalizedAction === "detach") {
    roomDetached.set(normRoom, true);
    if (isProcessAlive() && state.headless && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
      const prevStatus = await buildStatus(effectiveDataDir, normRoom);
      const prevUrl = prevStatus.url && /^https?:\/\//i.test(prevStatus.url) ? prevStatus.url : undefined;
      await stopLiveBrowserInternal();
      return await launchLiveBrowser(effectiveDataDir, {
        roomId: normRoom,
        headless: false,
        profileDir: state.profileDir || undefined,
        ...(prevUrl ? { url: prevUrl } : {}),
      });
    }
    if (
      process.platform === "darwin" &&
      isProcessAlive() &&
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !process.env.VITEST
    ) {
      await new Promise<void>((resolve) => {
        execFile("open", ["-a", "Google Chrome"], () => resolve());
      });
    }
    return await buildStatus(effectiveDataDir, normRoom);
  }

  if (normalizedAction === "dock_background") {
    roomDetached.set(normRoom, false);
    if (isProcessAlive() && !state.headless && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
      const prevStatus = await buildStatus(effectiveDataDir, normRoom);
      const prevUrl = prevStatus.url && /^https?:\/\//i.test(prevStatus.url) ? prevStatus.url : undefined;
      await stopLiveBrowserInternal();
      return await launchLiveBrowser(effectiveDataDir, {
        roomId: normRoom,
        headless: true,
        profileDir: state.profileDir || undefined,
        ...(prevUrl ? { url: prevUrl } : {}),
      });
    }
    return await buildStatus(effectiveDataDir, normRoom);
  }

  if (normalizedAction === "open_system_chrome") {
    const current = await buildStatus(effectiveDataDir, normRoom);
    const rawUrl = (payload.url?.trim() || current.url || "").trim();
    if (rawUrl) {
      const check = validateBrowserUrl(rawUrl);
      if (!check.ok) {
        return { ...current, ok: false, error: check.error };
      }
      if (process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
        await new Promise<void>((resolve) => {
          execFile("open", ["-a", "Google Chrome", check.url], () => resolve());
        });
      }
    } else if (
      process.platform === "darwin" &&
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !process.env.VITEST
    ) {
      await new Promise<void>((resolve) => {
        execFile("open", ["-a", "Google Chrome"], () => resolve());
      });
    }
    return { ...current, ok: true };
  }

  const profileId = getRoomProfileId(normRoom);
  const profileDir = state.profileDir || profileDirForId(effectiveDataDir, profileId);

  if (!isProcessAlive() || !state.port) {
    return {
      ok: false,
      running: false,
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId,
      profiles: loadBrowserProfilesRegistry().profiles,
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      backend: "chrome_cdp",
      profileDir,
      port: null,
      chromeAvailable,
      error: "Live browser 尚未启动",
    };
  }

  try {
    const target = await ensureConnectedPage(normRoom);
    if (target && payload.botName?.trim()) {
      tabBotNames.set(target.id, payload.botName.trim());
    }

    let clickFocusedEditable: boolean | undefined;
    let evalResultValue: unknown;
    let hasEvalResult = false;
    let consoleLogsResult: LiveBrowserConsoleLogEntry[] | undefined;

    switch (normalizedAction) {
      case "click": {
        const x = Number(payload.x ?? 0);
        const y = Number(payload.y ?? 0);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error("click 操作需要有效的 x, y 坐标");
        }
        const btn =
          payload.button === "right"
            ? "right"
            : payload.button === "middle"
              ? "middle"
              : "left";
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x,
          y,
          button: "none",
        });
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: btn,
          clickCount: 1,
        });
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button: btn,
          clickCount: 1,
        });
        await new Promise((r) => setTimeout(r, 60));
        try {
          const evalRes = await sendCdp("Runtime.evaluate", {
            expression:
              '(() => { const el = document.activeElement; if (!el) return false; if (el.isContentEditable) return true; const tag = (el.tagName || "").toUpperCase(); if (tag === "TEXTAREA") return !el.disabled && !el.readOnly; if (tag === "INPUT") { const t = (el.type || "text").toLowerCase(); return !el.disabled && !el.readOnly && !["button","submit","reset","checkbox","radio","file","image","range","color"].includes(t); } return false; })()',
            returnByValue: true,
          });
          const val = (evalRes as { result?: { value?: unknown } })?.result?.value;
          clickFocusedEditable = Boolean(val);
        } catch {
          clickFocusedEditable = false;
        }
        break;
      }

      case "wheel": {
        const x = Number.isFinite(Number(payload.x)) ? Number(payload.x) : 640;
        const y = Number.isFinite(Number(payload.y)) ? Number(payload.y) : 420;
        const deltaY = Number.isFinite(Number(payload.deltaY)) ? Number(payload.deltaY) : 240;
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x,
          y,
          deltaX: 0,
          deltaY,
        });
        await new Promise((r) => setTimeout(r, 60));
        break;
      }

      case "type": {
        const text = String(payload.text ?? "");
        if (!text) {
          throw new Error("type 操作需要非空 text");
        }
        await sendCdp("Input.insertText", { text });
        await new Promise((r) => setTimeout(r, 60));
        break;
      }

      case "key": {
        const rawKey = String(payload.key ?? "");
        if (!rawKey) {
          throw new Error("key 操作需要指定按键名称");
        }
        const def = KEY_DEFINITIONS[rawKey] ?? {
          key: rawKey,
          code: rawKey.length === 1 ? `Key${rawKey.toUpperCase()}` : rawKey,
          keyCode: rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : 0,
          ...(rawKey.length === 1 ? { text: rawKey } : {}),
        };
        await sendCdp("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: def.key,
          code: def.code,
          windowsVirtualKeyCode: def.keyCode,
          nativeVirtualKeyCode: def.keyCode,
          ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}),
        });
        await sendCdp("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: def.key,
          code: def.code,
          windowsVirtualKeyCode: def.keyCode,
          nativeVirtualKeyCode: def.keyCode,
        });
        await new Promise((r) => setTimeout(r, 80));
        break;
      }

      case "back":
      case "forward": {
        const hist = await sendCdp("Page.getNavigationHistory");
        const currentIndex = Number(hist.currentIndex ?? -1);
        const entries = Array.isArray(hist.entries)
          ? (hist.entries as Array<{ id: number }>)
          : [];
        const nextIndex = normalizedAction === "back" ? currentIndex - 1 : currentIndex + 1;
        const targetEntry = entries[nextIndex];
        if (targetEntry) {
          const loadWait = waitForPageLoad(2500);
          await sendCdp("Page.navigateToHistoryEntry", { entryId: targetEntry.id });
          await loadWait;
        }
        break;
      }

      case "reload": {
        const loadWait = waitForPageLoad(2500);
        await sendCdp("Page.reload", {});
        await loadWait;
        break;
      }

      case "select_tab": {
        const tabId = String(payload.tabId ?? "").trim();
        if (!tabId) throw new Error("select_tab 需要 tabId");
        const targets = await fetchCdpTargets(state.port);
        const found = targets.find((t) => t.id === tabId);
        if (!found) throw new Error(`未找到标签页: ${tabId}`);
        await sendCdp("Target.activateTarget", { targetId: tabId }).catch(() => {});
        await connectToTarget(found, normRoom);
        break;
      }

      case "new_tab": {
        let targetUrl = "about:blank";
        if (payload.url?.trim()) {
          const check = validateBrowserUrl(payload.url);
          if (!check.ok) throw new Error(check.error);
          targetUrl = check.url;
        }
        const created = await sendCdp("Target.createTarget", { url: targetUrl });
        const newTargetId = typeof created.targetId === "string" ? created.targetId : "";
        await new Promise((r) => setTimeout(r, 150));
        const targets = await fetchCdpTargets(state.port);
        const newTarget = targets.find((t) => t.id === newTargetId) ?? targets[targets.length - 1];
        if (newTarget) {
          if (payload.botName?.trim()) {
            tabBotNames.set(newTarget.id, payload.botName.trim());
          }
          await connectToTarget(newTarget, normRoom);
          if (targetUrl !== "about:blank") {
            await waitForPageLoad(2500);
          }
        }
        break;
      }

      case "close_tab": {
        const targetsBefore = await fetchCdpTargets(state.port);
        const tabId = String(payload.tabId ?? roomActiveTargetId.get(normRoom) ?? state.activeTargetId ?? "").trim();
        if (!tabId) throw new Error("close_tab 需要 tabId");
        if (targetsBefore.length <= 1) {
          // Reset single remaining tab to blank instead of killing Chrome process
          tabBotNames.delete(tabId);
          roomBotName.delete(normRoom);
          await sendCdp("Page.navigate", { url: "about:blank" }).catch(() => {});
          await new Promise((r) => setTimeout(r, 100));
          break;
        }
        const closingIdx = targetsBefore.findIndex((t) => t.id === tabId);
        const remaining = targetsBefore.filter((t) => t.id !== tabId);
        const nextPreferred =
          remaining[Math.min(Math.max(closingIdx, 0), remaining.length - 1)] ?? remaining[0];

        // Use HTTP /json/close/<targetId> first so closing the active target never fails with WS disconnect
        let closedViaHttp = false;
        try {
          const closeRes = await fetch(`http://127.0.0.1:${state.port}/json/close/${encodeURIComponent(tabId)}`, {
            signal: AbortSignal.timeout(2500),
          });
          closedViaHttp = closeRes.ok;
        } catch {
          closedViaHttp = false;
        }
        if (!closedViaHttp) {
          await sendCdp("Target.closeTarget", { targetId: tabId }).catch(() => {});
        }
        tabBotNames.delete(tabId);
        if (state.activeTargetId === tabId) {
          closeWebSocket();
          state.activeTargetId = null;
        }
        if (roomActiveTargetId.get(normRoom) === tabId) {
          if (nextPreferred) {
            roomActiveTargetId.set(normRoom, nextPreferred.id);
          } else {
            roomActiveTargetId.delete(normRoom);
          }
        }
        await new Promise((r) => setTimeout(r, 150));
        await ensureConnectedPage(normRoom).catch(() => {});
        break;
      }

      case "eval": {
        const expr = String(payload.script ?? payload.expression ?? payload.text ?? "").trim();
        if (!expr) throw new Error("eval 操作需要非空 script/expression/text");
        const evalRes = await sendCdp("Runtime.evaluate", {
          expression: expr,
          returnByValue: true,
          awaitPromise: true,
        });
        const exception = (evalRes as { exceptionDetails?: { text?: string; exception?: { description?: string } } })
          ?.exceptionDetails;
        if (exception) {
          throw new Error(exception.exception?.description || exception.text || "JavaScript evaluation error");
        }
        evalResultValue = (evalRes as { result?: { value?: unknown } })?.result?.value ?? null;
        hasEvalResult = true;
        consoleLogsResult = [];
        break;
      }

      case "console": {
        consoleLogsResult = [];
        break;
      }

      default:
        throw new Error(`不支持的浏览器操作: ${String(normalizedAction)}`);
    }

    const status = await buildStatus(effectiveDataDir, normRoom);
    return {
      ...status,
      ...(typeof clickFocusedEditable === "boolean" ? { focusedEditable: clickFocusedEditable } : {}),
      ...(hasEvalResult ? { evalResult: evalResultValue } : {}),
      ...(consoleLogsResult !== undefined ? { consoleLogs: consoleLogsResult } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      running: isProcessAlive(),
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId,
      profiles: loadBrowserProfilesRegistry().profiles,
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      backend: "chrome_cdp",
      profileDir,
      port: state.port,
      chromeAvailable,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function stopLiveBrowserInternal(): Promise<{ ok: true; stopped: boolean }> {
  const child = state.child;
  closeWebSocket();
  state.child = null;
  state.port = null;
  state.activeTargetId = null;

  if (!child || child.exitCode !== null) {
    return { ok: true, stopped: false };
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve();
    };
    child.once("exit", finish);
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
      return;
    }
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null) {
          child.kill("SIGKILL");
        }
      } catch {
        // ignore
      }
      finish();
    }, 2500);
  });

  return { ok: true, stopped: true };
}

export async function openLiveBrowserHeaded(
  roomId?: string,
  url?: string,
  profileId?: string,
  dataDir?: string,
): Promise<LiveBrowserStatus> {
  const normRoom = normalizeRoomId(roomId);
  const inferredDataDir =
    dataDir?.trim() ||
    (state.profileDir
      ? path.basename(path.dirname(state.profileDir)) === "chrome-profiles"
        ? path.dirname(path.dirname(state.profileDir))
        : path.dirname(state.profileDir)
      : path.join(os.homedir(), ".3pace"));

  const chromePath = resolveChromeExecutablePath();
  const reg = loadBrowserProfilesRegistry();
  const requestedProfileId = profileId?.trim();
  if (requestedProfileId && reg.profiles.some((p) => p.id === requestedProfileId)) {
    reg.roomProfiles[normRoom] = requestedProfileId;
    saveBrowserProfilesRegistry(reg);
  }
  const effectiveProfileId =
    reg.roomProfiles[normRoom] && reg.profiles.some((p) => p.id === reg.roomProfiles[normRoom])
      ? reg.roomProfiles[normRoom]!
      : "default";
  const targetProfileDir = profileDirForId(inferredDataDir, effectiveProfileId);

  if (!chromePath) {
    return {
      ok: false,
      running: false,
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId: effectiveProfileId,
      profiles: reg.profiles,
      detached: Boolean(roomDetached.get(normRoom)),
      activeBotName: roomBotName.get(normRoom) ?? null,
      backend: "chrome_cdp",
      profileDir: targetProfileDir,
      port: null,
      chromeAvailable: false,
      error: "未检测到本机 Google Chrome，请安装 Google Chrome 或设置 CHROME_PATH 环境变量",
    };
  }

  // Resolve target URL (prefer explicit url -> current active page url -> https://www.google.com)
  let targetUrl = "https://www.google.com";
  if (url?.trim()) {
    const check = validateBrowserUrl(url);
    if (!check.ok) {
      return {
        ok: false,
        running: isProcessAlive(),
        url: "",
        title: "",
        tabs: [],
        roomId: normRoom,
        profileId: effectiveProfileId,
        profiles: reg.profiles,
        detached: Boolean(roomDetached.get(normRoom)),
        activeBotName: roomBotName.get(normRoom) ?? null,
        backend: "chrome_cdp",
        profileDir: targetProfileDir,
        port: state.port,
        chromeAvailable: true,
        error: check.error,
      };
    }
    targetUrl = check.url;
  } else if (isProcessAlive()) {
    const prevStatus = await buildStatus(inferredDataDir, normRoom);
    if (prevStatus.url && /^https?:\/\//i.test(prevStatus.url)) {
      targetUrl = prevStatus.url;
    }
  }

  // If already running headed on the exact same profileDir, reuse & navigate + bring to front
  if (
    isProcessAlive() &&
    state.port &&
    !state.headless &&
    path.resolve(state.profileDir) === path.resolve(targetProfileDir)
  ) {
    const targets = await fetchCdpTargets(state.port);
    if (targets.length > 0) {
      await ensureConnectedPage(normRoom);
      if (url?.trim()) {
        const loadWait = waitForPageLoad(3000);
        await sendCdp("Page.navigate", { url: targetUrl }).catch(() => {});
        await loadWait;
      }
      if (process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
        await new Promise<void>((resolve) => {
          execFile("open", ["-a", "Google Chrome"], () => resolve());
        });
      }
      return await buildStatus(inferredDataDir, normRoom);
    }
  }

  // Cleanly stop any headless (or stale) Chrome holding the lock on targetProfileDir
  if (isProcessAlive()) {
    await stopLiveBrowserInternal();
  }

  fs.mkdirSync(targetProfileDir, { recursive: true });
  const port = await allocateFreeLoopbackPort();
  // Launch REAL headed Chrome (headless: false, NO --headless=new, NO --enable-automation, WITH --disable-blink-features=AutomationControlled)
  const args = liveBrowserChromeArgs({
    profileDir: targetProfileDir,
    port,
    headless: false,
    url: targetUrl,
  });

  const child = spawn(chromePath, args, {
    stdio: "ignore",
    detached: false,
  });

  state.child = child;
  state.port = port;
  state.profileDir = targetProfileDir;
  state.profileId = effectiveProfileId;
  state.headless = false;
  state.activeTargetId = null;
  roomDetached.set(normRoom, true);

  child.once("exit", () => {
    if (state.child === child) {
      closeWebSocket();
      state.child = null;
      state.port = null;
      state.activeTargetId = null;
      roomDetached.set(normRoom, false);
    }
  });

  const deadline = Date.now() + 12_000;
  let readyTarget: CdpTargetInfo | null = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.killed) {
      break;
    }
    const targets = await fetchCdpTargets(port);
    const page = targets.find((t) => Boolean(t.webSocketDebuggerUrl));
    if (page) {
      readyTarget = page;
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  if (!readyTarget) {
    await stopLiveBrowserInternal();
    return {
      ok: false,
      running: false,
      url: "",
      title: "",
      tabs: [],
      roomId: normRoom,
      profileId: effectiveProfileId,
      profiles: reg.profiles,
      detached: false,
      activeBotName: roomBotName.get(normRoom) ?? null,
      backend: "chrome_cdp",
      profileDir: targetProfileDir,
      port: null,
      chromeAvailable: true,
      error: "启动真实 Chrome 登录窗口超时",
    };
  }

  await connectToTarget(readyTarget, normRoom);
  await waitForPageLoad(2500);

  if (process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
    await new Promise<void>((resolve) => {
      execFile("open", ["-a", "Google Chrome"], () => resolve());
    });
  }

  return await buildStatus(inferredDataDir, normRoom);
}

export interface LiveBrowserCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "no_restriction" | "lax" | "strict" | "unspecified";
  expirationDate?: number;
  url?: string;
}

export interface LiveBrowserCookiesResponse {
  ok: boolean;
  cookies: LiveBrowserCookie[];
  count: number;
  roomId: string;
  profileId: string;
  source?: "chrome_cdp" | "electron";
  error?: string;
}

function mapCdpSameSite(raw?: unknown): LiveBrowserCookie["sameSite"] {
  const s = typeof raw === "string" ? raw.toLowerCase() : "";
  if (s === "none" || s === "no_restriction") return "no_restriction";
  if (s === "lax") return "lax";
  if (s === "strict") return "strict";
  return "unspecified";
}

export async function getLiveBrowserCookies(opts?: {
  roomId?: string;
  profileId?: string;
}): Promise<LiveBrowserCookiesResponse> {
  const normRoom = normalizeRoomId(opts?.roomId);
  const profileId = opts?.profileId?.trim() || state.profileId || getRoomProfileId(normRoom);

  // Primary: active Chrome CDP instance (including real headed Chrome launched for OAuth login)
  if (isProcessAlive() && state.port) {
    try {
      await ensureConnectedPage(normRoom);
      let rawCookies: Array<Record<string, unknown>> = [];
      try {
        const res = await sendCdp("Network.getAllCookies", {}, 6000);
        if (Array.isArray(res.cookies)) {
          rawCookies = res.cookies as Array<Record<string, unknown>>;
        }
      } catch {
        const fallbackRes = await sendCdp("Storage.getCookies", {}, 6000);
        if (Array.isArray(fallbackRes.cookies)) {
          rawCookies = fallbackRes.cookies as Array<Record<string, unknown>>;
        }
      }

      const cookies: LiveBrowserCookie[] = [];
      for (const c of rawCookies) {
        const name = typeof c.name === "string" ? c.name : "";
        const value = typeof c.value === "string" ? c.value : "";
        const domain = typeof c.domain === "string" ? c.domain.trim() : "";
        const cookiePath = typeof c.path === "string" && c.path.trim() ? c.path.trim() : "/";
        if (!name || !domain) continue;
        const secure = Boolean(c.secure);
        const host = domain.replace(/^\./, "");
        const url = `${secure ? "https" : "http"}://${host}${cookiePath}`;
        const expires = typeof c.expires === "number" && Number.isFinite(c.expires) && c.expires > 0 ? c.expires : undefined;
        cookies.push({
          name,
          value,
          domain,
          path: cookiePath,
          secure,
          httpOnly: Boolean(c.httpOnly),
          sameSite: mapCdpSameSite(c.sameSite),
          ...(expires !== undefined ? { expirationDate: expires } : {}),
          url,
        });
      }

      return {
        ok: true,
        cookies,
        count: cookies.length,
        roomId: normRoom,
        profileId,
        source: "chrome_cdp",
      };
    } catch (err) {
      return {
        ok: false,
        cookies: [],
        count: 0,
        roomId: normRoom,
        profileId,
        source: "chrome_cdp",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: false,
    cookies: [],
    count: 0,
    roomId: normRoom,
    profileId,
    error: "当前没有运行中的真实 Chrome 登录窗口，请先点击「真实 Chrome 登录」完成登录",
  };
}

export async function stopLiveBrowser(opts?: { roomId?: string }): Promise<{ ok: true; stopped: boolean }> {
  const normRoom = normalizeRoomId(opts?.roomId);
  roomLastAiAction.delete(normRoom);
  const bridged = await callElectronBrowserBridge<{ ok: true; stopped: boolean }>("POST", "/browser/stop", {
    roomId: normRoom,
  });
  if (bridged && typeof bridged.stopped === "boolean") {
    return { ok: true, stopped: bridged.stopped };
  }
  return await stopLiveBrowserInternal();
}
