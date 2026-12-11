import { type ChildProcess, execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";

export interface PairedMobileDeviceRecord {
  id: string;
  name: string;
  platform: "ios" | "android" | "mac" | "web";
  token: string;
  createdAt: number;
  lastSeenAt: number;
  lastIp?: string;
  channel?: "lan" | "tailscale" | "remote";
  revokedAt?: number | null;
}

export interface PairedMobileDeviceSummary {
  id: string;
  name: string;
  platform: "ios" | "android" | "mac" | "web";
  createdAt: number;
  lastSeenAt: number;
  online: boolean;
  channel?: "lan" | "tailscale" | "remote";
  tokenPreview: string;
  credentialType: "device" | "shared";
}

export interface RemoteAccessConfig {
  tunnelEnabled: boolean;
  customDomain: string;
  pairToken: string;
  requireLanAuth: boolean;
  remoteControlEnabled: boolean;
  pairTokenCreatedAt?: number;
  pairTokenRotatedAt?: number | null;
  pairedDevices?: PairedMobileDeviceRecord[];
  revokedDeviceIds?: string[];
}

export type TailscaleState = "running" | "stopped" | "needs_login" | "missing";

export type TunnelStatus =
  | "disabled"
  | "starting"
  | "connected"
  | "custom_domain"
  | "tailscale_missing"
  | "tailscale_stopped"
  | "needs_login"
  | "error";

export interface TailscaleStatusInfo {
  tailscaleInstalled: boolean;
  tailscaleState: TailscaleState;
  tailscaleIp: string | null;
  tailscaleDnsName: string | null;
  tailscaleAuthUrl: string | null;
}

export interface MobileConnectStatus {
  ok: true;
  devCockpit: boolean;
  lanUrl: string;
  tunnelEnabled: boolean;
  tunnelStatus: TunnelStatus;
  tunnelUrl: string | null;
  customDomain: string;
  pairToken: string;
  pairTokenCreatedAt: number;
  pairTokenRotatedAt: number | null;
  pairUri: string;
  pairQrSvg: string;
  requireLanAuth: boolean;
  remoteControlEnabled: boolean;
  tailscaleInstalled: boolean;
  tailscaleConnected: boolean;
  tailscaleState: TailscaleState;
  tailscaleIp: string | null;
  tailscaleDnsName: string | null;
  tailscaleMagicDns: string | null;
  tailscaleUrl: string | null;
  tailscaleAuthUrl: string | null;
  forwardedPorts?: number[];
  tailscaleInheritedFromProd?: boolean;
  tailscaleDevForwardReady?: boolean;
  prodTailscaleIp?: string | null;
  prodTailscaleDnsName?: string | null;
  pairedDevices: PairedMobileDeviceSummary[];
  deviceName: string;
  installHint?: string;
  lastError?: string | null;
}

export interface RemoteAccessConfigPatch {
  tunnelEnabled?: boolean;
  customDomain?: string;
  rotateToken?: boolean;
  revokeDevices?: boolean;
  requireLanAuth?: boolean;
  remoteControlEnabled?: boolean;
}

export interface ApiAuthCheckResult {
  allowed: boolean;
  status?: number;
  error?: string;
  message?: string;
}

const DEFAULT_BASE_DIR = path.join(os.homedir(), ".3pace");
const CONFIG_FILENAME = "remote-access.json";
const TAILSCALE_INSTALL_HINT = "brew install --cask tailscale";
const TAILSCALE_STOPPED_HINT = "请先在系统菜单栏打开并连接 Tailscale";
const TAILSCALE_STATUS_TIMEOUT_MS = 2_000;
const TAILSCALE_SERVE_TIMEOUT_MS = 2_500;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function getConfigPath(baseDir = DEFAULT_BASE_DIR): string {
  return path.join(baseDir, CONFIG_FILENAME);
}

function isAutomatedTestMode(): boolean {
  return process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST);
}

export function generatePairToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function normalizeCustomDomain(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const withoutScheme = trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (!withoutScheme) return "";
  return `https://${withoutScheme}`;
}

function normalizePairedPlatform(raw?: string): "ios" | "android" | "mac" | "web" {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower === "ios" || lower === "iphone" || lower === "ipad") return "ios";
  if (lower === "android") return "android";
  if (lower === "mac" || lower === "macos" || lower === "desktop") return "mac";
  return "web";
}

function normalizePairedChannel(raw?: string): "lan" | "tailscale" | "remote" | undefined {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower === "lan" || lower === "tailscale" || lower === "remote") return lower;
  return undefined;
}

function normalizePairedDevices(raw: unknown): PairedMobileDeviceRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: PairedMobileDeviceRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Partial<PairedMobileDeviceRecord>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const token = typeof rec.token === "string" ? rec.token.trim() : "";
    if (!id || token.length < 16) continue;
    const now = Date.now();
    out.push({
      id,
      name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim().slice(0, 64) : "Mobile Device",
      platform: normalizePairedPlatform(rec.platform),
      token,
      createdAt: typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : now,
      lastSeenAt: typeof rec.lastSeenAt === "number" && Number.isFinite(rec.lastSeenAt) ? rec.lastSeenAt : now,
      ...(typeof rec.lastIp === "string" && rec.lastIp.trim() ? { lastIp: rec.lastIp.trim() } : {}),
      ...(normalizePairedChannel(rec.channel) ? { channel: normalizePairedChannel(rec.channel) } : {}),
      revokedAt: typeof rec.revokedAt === "number" && Number.isFinite(rec.revokedAt) ? rec.revokedAt : null,
    });
  }
  return out;
}

function normalizeRevokedDeviceIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim()),
    ),
  ).slice(-64);
}

export function loadRemoteAccessConfig(baseDir = DEFAULT_BASE_DIR): RemoteAccessConfig {
  const filePath = getConfigPath(baseDir);
  const now = Date.now();
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<RemoteAccessConfig>;
      const pairToken =
        typeof raw.pairToken === "string" && raw.pairToken.trim().length >= 16
          ? raw.pairToken.trim()
          : generatePairToken();
      const pairTokenCreatedAt =
        typeof raw.pairTokenCreatedAt === "number" && Number.isFinite(raw.pairTokenCreatedAt)
          ? raw.pairTokenCreatedAt
          : now;
      const cfg: RemoteAccessConfig = {
        tunnelEnabled: Boolean(raw.tunnelEnabled),
        customDomain: typeof raw.customDomain === "string" ? raw.customDomain.trim() : "",
        pairToken,
        requireLanAuth: Boolean(raw.requireLanAuth),
        remoteControlEnabled: Boolean(raw.remoteControlEnabled),
        pairTokenCreatedAt,
        pairTokenRotatedAt:
          typeof raw.pairTokenRotatedAt === "number" && Number.isFinite(raw.pairTokenRotatedAt)
            ? raw.pairTokenRotatedAt
            : null,
        pairedDevices: normalizePairedDevices(raw.pairedDevices),
        revokedDeviceIds: normalizeRevokedDeviceIds(raw.revokedDeviceIds),
      };
      if (pairToken !== raw.pairToken) {
        saveRemoteAccessConfig(cfg, baseDir);
      }
      return cfg;
    } catch {
      // fall through and recreate valid config
    }
  }

  const initial: RemoteAccessConfig = {
    tunnelEnabled: false,
    customDomain: "",
    pairToken: generatePairToken(),
    requireLanAuth: false,
    remoteControlEnabled: false,
    pairTokenCreatedAt: now,
    pairTokenRotatedAt: null,
    pairedDevices: [],
    revokedDeviceIds: [],
  };
  saveRemoteAccessConfig(initial, baseDir);
  return initial;
}

export function saveRemoteAccessConfig(
  config: RemoteAccessConfig,
  baseDir = DEFAULT_BASE_DIR,
): RemoteAccessConfig {
  fs.mkdirSync(baseDir, { recursive: true });
  const now = Date.now();
  const normalized: RemoteAccessConfig = {
    tunnelEnabled: Boolean(config.tunnelEnabled),
    customDomain: (config.customDomain || "").trim(),
    pairToken:
      typeof config.pairToken === "string" && config.pairToken.trim().length >= 16
        ? config.pairToken.trim()
        : generatePairToken(),
    requireLanAuth: Boolean(config.requireLanAuth),
    remoteControlEnabled: Boolean(config.remoteControlEnabled),
    pairTokenCreatedAt:
      typeof config.pairTokenCreatedAt === "number" && Number.isFinite(config.pairTokenCreatedAt)
        ? config.pairTokenCreatedAt
        : now,
    pairTokenRotatedAt:
      typeof config.pairTokenRotatedAt === "number" && Number.isFinite(config.pairTokenRotatedAt)
        ? config.pairTokenRotatedAt
        : null,
    pairedDevices: normalizePairedDevices(config.pairedDevices),
    revokedDeviceIds: normalizeRevokedDeviceIds(config.revokedDeviceIds),
  };
  fs.writeFileSync(getConfigPath(baseDir), `${JSON.stringify(normalized, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return normalized;
}

export function detectLanIp(): string {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ name: string; address: string; priority: number }> = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      let priority = 3;
      if (name === "en0" || name === "en1") priority = 0;
      else if (info.address.startsWith("192.168.")) priority = 1;
      else if (info.address.startsWith("10.")) priority = 2;
      candidates.push({ name, address: info.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? "127.0.0.1";
}

export interface EmbeddedTailnetEvent {
  event: "starting" | "needs_login" | "connected" | "error";
  authUrl?: string;
  tailscaleIp?: string;
  dnsName?: string;
  url?: string;
  message?: string;
  forwardedPorts?: number[];
}

export function parseEmbeddedTailnetEvent(line: string): EmbeddedTailnetEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const ev = parsed.event;
    if (ev !== "starting" && ev !== "needs_login" && ev !== "connected" && ev !== "error") {
      return null;
    }
    const rawPorts = Array.isArray(parsed.forwardedPorts)
      ? parsed.forwardedPorts.filter(
          (p): p is number => typeof p === "number" && Number.isInteger(p) && p > 0 && p <= 65535,
        )
      : undefined;
    return {
      event: ev,
      ...(typeof parsed.authUrl === "string" ? { authUrl: parsed.authUrl.trim() } : {}),
      ...(typeof parsed.tailscaleIp === "string" ? { tailscaleIp: parsed.tailscaleIp.trim() } : {}),
      ...(typeof parsed.dnsName === "string"
        ? { dnsName: parsed.dnsName.trim().replace(/\.+$/, "") }
        : {}),
      ...(typeof parsed.url === "string" ? { url: parsed.url.trim() } : {}),
      ...(typeof parsed.message === "string" ? { message: parsed.message.trim() } : {}),
      ...(rawPorts && rawPorts.length > 0 ? { forwardedPorts: rawPorts } : {}),
    };
  } catch {
    return null;
  }
}

export function findEmbeddedTailnetBinary(): string | null {
  const candidates: string[] = [];
  const envBin = process.env.THREEPACE_TAILNET_BIN?.trim();
  if (envBin) {
    candidates.push(envBin);
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, "bin/3pace-tailnet"));
  }

  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    // Bundled Electron layout: Contents/Resources/app/packages/server/dist/server-bundle.mjs -> Contents/Resources/bin/3pace-tailnet
    candidates.push(path.resolve(currentDir, "../../../../bin/3pace-tailnet"));
    // Dev layout: packages/server/src/runtime/remote-access.ts -> packages/tailnet/bin/3pace-tailnet
    candidates.push(path.resolve(currentDir, "../../../tailnet/bin/3pace-tailnet"));
    // Dist layout: packages/server/dist/runtime/remote-access.js -> packages/tailnet/bin/3pace-tailnet
    candidates.push(path.resolve(currentDir, "../../../../packages/tailnet/bin/3pace-tailnet"));
  } catch {
    // ignore import.meta.url resolution issues
  }

  candidates.push(path.resolve(process.cwd(), "packages/tailnet/bin/3pace-tailnet"));

  const seen = new Set<string>();
  for (const bin of candidates) {
    if (!bin || seen.has(bin)) continue;
    seen.add(bin);
    try {
      const stat = fs.statSync(bin);
      if (!stat.isFile()) continue;
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch {
      // continue
    }
  }
  return null;
}

export function findTailscaleBinary(): string | null {
  const candidates: string[] = [];
  const envPath = process.env.PATH ?? "";
  for (const dir of envPath.split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, "tailscale"));
  }
  candidates.push(
    "/usr/local/bin/tailscale",
    "/opt/homebrew/bin/tailscale",
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  );

  const seen = new Set<string>();
  for (const bin of candidates) {
    if (seen.has(bin)) continue;
    seen.add(bin);
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch {
      // continue
    }
  }
  return null;
}

function execFileSafe(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        bin,
        args,
        { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: typeof stdout === "string" ? stdout : String(stdout ?? ""),
            stderr: typeof stderr === "string" ? stderr : String(stderr ?? ""),
          });
        },
      );
    } catch {
      resolve({ ok: false, stdout: "", stderr: "" });
    }
  });
}

interface RawTailscaleStatusJson {
  BackendState?: unknown;
  AuthURL?: unknown;
  Self?: {
    TailscaleIPs?: unknown;
    DNSName?: unknown;
  } | null;
}

export function parseTailscaleStatusJson(rawJson: string): TailscaleStatusInfo | null {
  try {
    const parsed = JSON.parse(rawJson) as RawTailscaleStatusJson;
    if (!parsed || typeof parsed !== "object") return null;

    const backendState = typeof parsed.BackendState === "string" ? parsed.BackendState : "";
    let tailscaleState: TailscaleState = "stopped";
    if (backendState === "Running") {
      tailscaleState = "running";
    } else if (backendState === "NeedsLogin" || backendState === "NeedsMachineAuth") {
      tailscaleState = "needs_login";
    } else {
      tailscaleState = "stopped";
    }

    let tailscaleIp: string | null = null;
    const rawIps = parsed.Self?.TailscaleIPs;
    if (Array.isArray(rawIps)) {
      for (const entry of rawIps) {
        if (typeof entry === "string" && IPV4_RE.test(entry.trim())) {
          tailscaleIp = entry.trim();
          break;
        }
      }
    }

    let tailscaleDnsName: string | null = null;
    const rawDns = parsed.Self?.DNSName;
    if (typeof rawDns === "string") {
      const cleaned = rawDns.trim().replace(/\.+$/, "");
      if (cleaned) tailscaleDnsName = cleaned;
    }

    let tailscaleAuthUrl: string | null = null;
    if (tailscaleState === "needs_login" && typeof parsed.AuthURL === "string") {
      const cleaned = parsed.AuthURL.trim();
      if (cleaned) tailscaleAuthUrl = cleaned;
    }

    return {
      tailscaleInstalled: true,
      tailscaleState,
      tailscaleIp,
      tailscaleDnsName,
      tailscaleAuthUrl,
    };
  } catch {
    return null;
  }
}

export async function queryTailscaleStatus(bin?: string | null): Promise<TailscaleStatusInfo> {
  const resolvedBin = bin !== undefined ? bin : findTailscaleBinary();
  if (!resolvedBin) {
    return {
      tailscaleInstalled: false,
      tailscaleState: "missing",
      tailscaleIp: null,
      tailscaleDnsName: null,
      tailscaleAuthUrl: null,
    };
  }

  const res = await execFileSafe(resolvedBin, ["status", "--json"], TAILSCALE_STATUS_TIMEOUT_MS);
  const parsed = res.stdout.trim() ? parseTailscaleStatusJson(res.stdout) : null;
  if (parsed) {
    return parsed;
  }

  return {
    tailscaleInstalled: true,
    tailscaleState: "stopped",
    tailscaleIp: null,
    tailscaleDnsName: null,
    tailscaleAuthUrl: null,
  };
}

export function buildPairUri(params: {
  lanUrl: string;
  tailscaleUrl?: string | null;
  magicDnsUrl?: string | null;
  remoteUrl?: string | null;
  pairToken: string;
  deviceName: string;
  scheme?: string;
}): string {
  const scheme = (params.scheme || "threepace").trim().replace(/:\/\/$/, "") || "threepace";
  const parts = [`lan=${encodeURIComponent(params.lanUrl)}`];
  if (params.tailscaleUrl && params.tailscaleUrl.trim()) {
    parts.push(`tailscale=${encodeURIComponent(params.tailscaleUrl.trim())}`);
  }
  if (params.magicDnsUrl && params.magicDnsUrl.trim()) {
    parts.push(`magicdns=${encodeURIComponent(params.magicDnsUrl.trim())}`);
  }
  if (
    params.remoteUrl &&
    params.remoteUrl.trim() &&
    params.remoteUrl.trim() !== params.tailscaleUrl?.trim()
  ) {
    parts.push(`remote=${encodeURIComponent(params.remoteUrl.trim())}`);
  }
  parts.push(`token=${encodeURIComponent(params.pairToken)}`);
  parts.push(`name=${encodeURIComponent(params.deviceName || "3pace")}`);
  return `${scheme}://pair?${parts.join("&")}`;
}

export function isLoopbackIp(rawIp: string): boolean {
  const ip = (rawIp || "").trim();
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

export function isPrivateLanIp(rawIp: string): boolean {
  const ip = (rawIp || "").trim();
  if (!ip) return false;
  if (isLoopbackIp(ip)) return true;

  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const parts = v4.split(".").map((n) => Number(n));
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts as [number, number, number, number];
    // Tailscale CGNAT (100.64.0.0/10) is intentionally excluded so it is treated as external/remote
    // and always requires a valid Bearer pairToken.
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }

  const lower = ip.toLowerCase();
  // Tailscale IPv6 ULA prefix (fd7a:115c:a1e0::/48) is also treated as external/remote.
  if (lower.startsWith("fd7a:115c:a1e0:")) {
    return false;
  }
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) {
    return true;
  }
  return false;
}

function hasProxyForwardHeaders(req: IncomingMessage): boolean {
  const cf = req.headers["cf-connecting-ip"];
  const xff = req.headers["x-forwarded-for"];
  const xri = req.headers["x-real-ip"];
  const tsUser = req.headers["tailscale-user-login"];
  const nonEmpty = (v: string | string[] | undefined): boolean =>
    Array.isArray(v) ? v.some((s) => s.trim().length > 0) : typeof v === "string" && v.trim().length > 0;
  return nonEmpty(cf) || nonEmpty(xff) || nonEmpty(xri) || nonEmpty(tsUser);
}

export const MINI_APP_PROXY_COOKIE_NAME = "3pace_ma_token";
const MINI_APP_PROXY_PATH_RE = /^\/api\/mini-apps\/[^/]+\/proxy(?:\/|$)/;

function parseCookieValue(cookieHeader: string | string[] | undefined, name: string): string | null {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join("; ") : cookieHeader;
  if (!raw) return null;
  const parts = raw.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key !== name) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawVal) return null;
    try {
      const decoded = decodeURIComponent(rawVal).trim();
      return decoded || null;
    } catch {
      return rawVal;
    }
  }
  return null;
}

function tokensEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractDeviceIdHeader(req: IncomingMessage): string | null {
  const raw = req.headers["x-threepace-device-id"];
  const val = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof val === "string" ? val.trim() : "";
  return trimmed || null;
}

function findMatchingDeviceByToken(
  token: string,
  config: RemoteAccessConfig,
): PairedMobileDeviceRecord | null {
  const list = config.pairedDevices ?? [];
  for (const dev of list) {
    if (dev.token && tokensEqual(token, dev.token)) {
      return dev;
    }
  }
  return null;
}

function isRevokedDeviceId(deviceId: string | null, config: RemoteAccessConfig): boolean {
  if (!deviceId) return false;
  if ((config.revokedDeviceIds ?? []).includes(deviceId)) return true;
  const matched = (config.pairedDevices ?? []).find((d) => d.id === deviceId);
  return Boolean(matched?.revokedAt);
}

export function isValidRemoteToken(
  token: string | null | undefined,
  config: RemoteAccessConfig,
): boolean {
  if (!token || typeof token !== "string") return false;
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (tokensEqual(trimmed, config.pairToken)) return true;
  const matchedDevice = findMatchingDeviceByToken(trimmed, config);
  return Boolean(matchedDevice && !matchedDevice.revokedAt);
}

function extractRequestToken(req: IncomingMessage, url: URL): string | null {
  const rawAuth = req.headers.authorization;
  const auth = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (typeof auth === "string") {
    const match = auth.trim().match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  const queryToken = url.searchParams.get("token");
  if (queryToken && queryToken.trim()) {
    return queryToken.trim();
  }
  if (MINI_APP_PROXY_PATH_RE.test(url.pathname)) {
    const cookieToken = parseCookieValue(req.headers.cookie, MINI_APP_PROXY_COOKIE_NAME);
    if (cookieToken) {
      return cookieToken;
    }
  }
  return null;
}

export function extractValidRequestToken(
  req: IncomingMessage,
  url: URL,
  config: RemoteAccessConfig,
): string | null {
  const deviceId = extractDeviceIdHeader(req);
  if (isRevokedDeviceId(deviceId, config)) return null;
  const token = extractRequestToken(req, url);
  if (token && isValidRemoteToken(token, config)) {
    return token;
  }
  return null;
}

export type RequestOrigin = "loopback" | "paired" | "lan_unpaired" | "external";

/**
 * Who is really on the other end of an HTTP request, independent of `requireLanAuth`:
 *  - loopback: direct 127.0.0.1 / ::1 without proxy headers (desktop app, local tools)
 *  - paired:   any address presenting a valid master or device pair token (mobile)
 *  - lan_unpaired: private LAN without a valid token (passes the outer gate when requireLanAuth=false)
 *  - external: proxied / tunnelled / public without a valid token
 */
export function classifyRequestOrigin(req: IncomingMessage, url: URL, config: RemoteAccessConfig): RequestOrigin {
  const remoteIp = req.socket?.remoteAddress ?? "";
  const viaProxy = hasProxyForwardHeaders(req);
  if (isLoopbackIp(remoteIp) && !viaProxy) return "loopback";
  const deviceId = extractDeviceIdHeader(req);
  if (isRevokedDeviceId(deviceId, config)) return "external";
  const token = extractRequestToken(req, url);
  if (token && isValidRemoteToken(token, config)) return "paired";
  return !viaProxy && isPrivateLanIp(remoteIp) ? "lan_unpaired" : "external";
}

export function checkApiBearerAuth(
  req: IncomingMessage,
  url: URL,
  config: RemoteAccessConfig,
): ApiAuthCheckResult {
  const pathname = url.pathname;
  if (!pathname.startsWith("/api/") || pathname === "/api/health") {
    return { allowed: true };
  }

  const remoteIp = req.socket?.remoteAddress ?? "";
  const viaProxy = hasProxyForwardHeaders(req);

  // 1. Direct localhost without proxy headers is always allowed (desktop Electron app & local tools)
  if (isLoopbackIp(remoteIp) && !viaProxy) {
    return { allowed: true };
  }

  const token = extractRequestToken(req, url);
  const deviceId = extractDeviceIdHeader(req);
  const isRePairEndpoint = req.method === "POST" && pathname === "/api/connect/mobile/pair";

  // 1b. Explicitly revoked devices are blocked immediately across both LAN and external links,
  // unless they are presenting the current master pairToken to re-pair on /api/connect/mobile/pair.
  const canRePairWithMaster = Boolean(isRePairEndpoint && token && tokensEqual(token, config.pairToken));
  if (!canRePairWithMaster && isRevokedDeviceId(deviceId, config)) {
    return {
      allowed: false,
      status: 401,
      error: "device_revoked",
      message: "该设备访问已被撤销，请重新扫码配对",
    };
  }
  if (token) {
    const matchedDev = findMatchingDeviceByToken(token, config);
    if (matchedDev?.revokedAt) {
      return {
        allowed: false,
        status: 401,
        error: "device_revoked",
        message: "该设备配对凭据已被撤销，请重新扫码配对",
      };
    }
  }

  const isExternal = viaProxy || !isPrivateLanIp(remoteIp);

  // 2. Private LAN without proxy headers when requireLanAuth is false -> allowed (backwards compatible)
  if (!isExternal && !config.requireLanAuth) {
    return { allowed: true };
  }

  // 3. External/Tailscale/proxied requests OR LAN when requireLanAuth is true -> must present valid master or device token
  if (token && isValidRemoteToken(token, config)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    status: 401,
    error: "unauthorized",
    message: "需要手机配对令牌",
  };
}

export interface ProductionTailscaleProbeResult {
  tailscaleConnected: boolean;
  tailscaleIp: string | null;
  tailscaleDnsName: string | null;
  forwardedPorts: number[];
}

export class RemoteAccessManager {
  private readonly baseDir: string;
  private readonly getPort: () => number;
  private readonly probeProdFn?: () => Promise<ProductionTailscaleProbeResult | null>;
  private config: RemoteAccessConfig;
  private activeTunnelUrl: string | null = null;
  private tunnelStatus: TunnelStatus = "disabled";
  private lastError: string | null = null;
  private embeddedTailnetBin: string | null = null;
  private sidecarProc: ChildProcess | null = null;
  private sidecarPort: number | null = null;
  private sidecarForwardedPorts: number[] = [];
  private sidecarStdoutBuf = "";
  private sidecarStderrBuf = "";
  private sidecarRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private sidecarRestartAttempt = 0;
  private readonly lastDeviceTouchAt = new Map<string, number>();
  private tailscaleBin: string | null = null;
  private tailscaleInfo: TailscaleStatusInfo = {
    tailscaleInstalled: false,
    tailscaleState: "missing",
    tailscaleIp: null,
    tailscaleDnsName: null,
    tailscaleAuthUrl: null,
  };
  private serveEnabledByUs = false;
  private serveConfiguredPort: number | null = null;
  private serveAttemptedPort: number | null = null;
  private serveUrl: string | null = null;
  private readonly stopHooks: Array<() => void> = [];

  constructor(
    baseDir = DEFAULT_BASE_DIR,
    getPort: () => number = () => 19300,
    opts?: {
      autoStart?: boolean;
      probeProdFn?: () => Promise<ProductionTailscaleProbeResult | null>;
    },
  ) {
    this.baseDir = baseDir;
    this.getPort = getPort;
    this.probeProdFn = opts?.probeProdFn;
    this.config = loadRemoteAccessConfig(this.baseDir);
    this.embeddedTailnetBin = findEmbeddedTailnetBinary();
    this.tailscaleBin = findTailscaleBinary();
    const hasAnyTailscale = Boolean(this.embeddedTailnetBin || this.tailscaleBin);
    this.tailscaleInfo = {
      tailscaleInstalled: hasAnyTailscale,
      tailscaleState: hasAnyTailscale ? "stopped" : "missing",
      tailscaleIp: null,
      tailscaleDnsName: null,
      tailscaleAuthUrl: null,
    };
    if (opts?.autoStart !== false) {
      this.syncRuntimeState();
    }
  }

  public getConfig(): RemoteAccessConfig {
    return { ...this.config };
  }

  public isRemoteControlEnabled(): boolean {
    return Boolean(this.config.remoteControlEnabled);
  }

  public onStop(hook: () => void): void {
    this.stopHooks.push(hook);
  }

  public getActiveTunnelUrl(): string | null {
    if (!this.config.tunnelEnabled) return null;
    const normalizedCustom = normalizeCustomDomain(this.config.customDomain);
    if (normalizedCustom) return normalizedCustom;
    return this.activeTunnelUrl;
  }

  private disableTailscaleServeNonBlocking(): void {
    if (!this.serveEnabledByUs) return;
    const bin = this.tailscaleBin ?? findTailscaleBinary();
    this.serveEnabledByUs = false;
    this.serveConfiguredPort = null;
    this.serveUrl = null;
    if (!bin || isAutomatedTestMode()) return;
    void execFileSafe(bin, ["serve", "--https=443", "off"], TAILSCALE_SERVE_TIMEOUT_MS);
  }

  private clearSidecarRestartTimer(): void {
    if (this.sidecarRestartTimer) {
      clearTimeout(this.sidecarRestartTimer);
      this.sidecarRestartTimer = null;
    }
  }

  private scheduleEmbeddedSidecarRestart(embeddedBin: string): void {
    this.clearSidecarRestartTimer();
    if (!this.config.tunnelEnabled || normalizeCustomDomain(this.config.customDomain)) {
      return;
    }
    const BACKOFF_MS = [3000, 6000, 12000, 30000];
    const delay = BACKOFF_MS[Math.min(this.sidecarRestartAttempt, BACKOFF_MS.length - 1)] ?? 30000;
    this.sidecarRestartAttempt = Math.min(this.sidecarRestartAttempt + 1, BACKOFF_MS.length - 1);
    this.sidecarRestartTimer = setTimeout(() => {
      this.sidecarRestartTimer = null;
      if (!this.config.tunnelEnabled || normalizeCustomDomain(this.config.customDomain)) {
        return;
      }
      if (!this.sidecarProc) {
        this.ensureEmbeddedSidecarStarted(embeddedBin);
      }
    }, delay);
    if (typeof this.sidecarRestartTimer.unref === "function") {
      this.sidecarRestartTimer.unref();
    }
  }

  private stopEmbeddedSidecar(): void {
    this.clearSidecarRestartTimer();
    this.sidecarRestartAttempt = 0;
    const proc = this.sidecarProc;
    this.sidecarProc = null;
    this.sidecarPort = null;
    this.sidecarForwardedPorts = [];
    this.sidecarStdoutBuf = "";
    this.sidecarStderrBuf = "";
    if (!proc) return;
    try {
      if (!proc.killed) {
        proc.kill("SIGTERM");
      }
    } catch {
      // ignore termination errors
    }
  }

  private handleEmbeddedSidecarEvent(ev: EmbeddedTailnetEvent, port: number): void {
    if (ev.event === "starting") {
      this.tailscaleInfo = {
        tailscaleInstalled: true,
        tailscaleState: "stopped",
        tailscaleIp: null,
        tailscaleDnsName: null,
        tailscaleAuthUrl: null,
      };
      this.activeTunnelUrl = null;
      this.tunnelStatus = "starting";
      this.lastError = null;
      return;
    }

    if (ev.event === "needs_login") {
      this.tailscaleInfo = {
        tailscaleInstalled: true,
        tailscaleState: "needs_login",
        tailscaleIp: null,
        tailscaleDnsName: null,
        tailscaleAuthUrl: ev.authUrl || null,
      };
      this.activeTunnelUrl = null;
      this.tunnelStatus = "needs_login";
      this.lastError = null;
      return;
    }

    if (ev.event === "connected") {
      this.sidecarRestartAttempt = 0;
      const ip = ev.tailscaleIp || null;
      const dnsName = ev.dnsName || null;
      const resolvedUrl =
        ev.url || (ip ? `http://${ip}:${port}` : dnsName ? `http://${dnsName}:${port}` : null);
      this.sidecarForwardedPorts =
        Array.isArray(ev.forwardedPorts) && ev.forwardedPorts.length > 0
          ? Array.from(new Set(ev.forwardedPorts))
          : [port];
      this.tailscaleInfo = {
        tailscaleInstalled: true,
        tailscaleState: "running",
        tailscaleIp: ip,
        tailscaleDnsName: dnsName,
        tailscaleAuthUrl: null,
      };
      this.activeTunnelUrl = resolvedUrl;
      this.tunnelStatus = resolvedUrl ? "connected" : "error";
      this.lastError = resolvedUrl ? null : "内置 Tailscale 已连接，但未获取到 Tailnet 地址";
      return;
    }

    if (ev.event === "error") {
      this.activeTunnelUrl = null;
      this.tunnelStatus = "error";
      this.lastError = ev.message || "内置 Tailscale 启动失败";
    }
  }

  private ensureEmbeddedSidecarStarted(embeddedBin: string): void {
    const port = this.getPort();
    if (this.sidecarProc && !this.sidecarProc.killed && this.sidecarPort === port) {
      return;
    }

    this.stopEmbeddedSidecar();
    this.disableTailscaleServeNonBlocking();

    const stateDir = path.join(this.baseDir, "tailnet");
    this.tailscaleInfo = {
      tailscaleInstalled: true,
      tailscaleState: "stopped",
      tailscaleIp: null,
      tailscaleDnsName: null,
      tailscaleAuthUrl: null,
    };
    this.activeTunnelUrl = null;
    this.tunnelStatus = "starting";
    this.lastError = null;

    const isDevCockpit = (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev";
    const sidecarArgs = [
      "--state-dir",
      stateDir,
      "--hostname",
      isDevCockpit ? "3pace-dev" : "3pace",
      "--target",
      `http://127.0.0.1:${port}`,
      "--port",
      String(port),
    ];
    // Expose sibling 3pace Dev Cockpit (:19310) on the same Tailscale node so Dev mobile reuses production Tailscale
    if (port === 19300 && !isDevCockpit) {
      sidecarArgs.push("--extra-forward", "19310=http://127.0.0.1:19310");
    }

    const child = spawn(embeddedBin, sidecarArgs, { stdio: ["ignore", "pipe", "pipe"] });

    this.sidecarProc = child;
    this.sidecarPort = port;
    this.sidecarStdoutBuf = "";
    this.sidecarStderrBuf = "";

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (this.sidecarProc !== child) return;
      this.sidecarStdoutBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let idx = this.sidecarStdoutBuf.indexOf("\n");
      while (idx !== -1) {
        const line = this.sidecarStdoutBuf.slice(0, idx);
        this.sidecarStdoutBuf = this.sidecarStdoutBuf.slice(idx + 1);
        const ev = parseEmbeddedTailnetEvent(line);
        if (ev) {
          this.handleEmbeddedSidecarEvent(ev, port);
        }
        idx = this.sidecarStdoutBuf.indexOf("\n");
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (this.sidecarProc !== child) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.sidecarStderrBuf = (this.sidecarStderrBuf + text).slice(-1024);
    });

    child.on("error", (err) => {
      if (this.sidecarProc !== child) return;
      this.sidecarProc = null;
      this.sidecarPort = null;
      this.activeTunnelUrl = null;
      this.tailscaleInfo = {
        ...this.tailscaleInfo,
        tailscaleInstalled: true,
        tailscaleState: "stopped",
      };
      this.tunnelStatus = "error";
      this.lastError = `内置 Tailscale 启动失败: ${err.message}`;
    });

    child.on("exit", (code, signal) => {
      if (this.sidecarProc !== child) return;
      this.sidecarProc = null;
      this.sidecarPort = null;
      if (!this.config.tunnelEnabled || normalizeCustomDomain(this.config.customDomain)) {
        return;
      }
      this.activeTunnelUrl = null;
      this.tailscaleInfo = {
        ...this.tailscaleInfo,
        tailscaleInstalled: true,
        tailscaleState: "stopped",
      };
      if (this.tunnelStatus !== "error") {
        const stderrMsg = this.sidecarStderrBuf.trim();
        this.tunnelStatus = "error";
        this.lastError =
          stderrMsg ||
          `内置 Tailscale 进程意外退出 (${signal ? `signal ${signal}` : `code ${code ?? "unknown"}`})`;
      }
      this.scheduleEmbeddedSidecarRestart(embeddedBin);
    });
  }

  public syncRuntimeState(): void {
    this.embeddedTailnetBin = findEmbeddedTailnetBinary();
    this.tailscaleBin = findTailscaleBinary();

    if (!this.config.tunnelEnabled) {
      this.stopEmbeddedSidecar();
      this.disableTailscaleServeNonBlocking();
      this.serveAttemptedPort = null;
      this.activeTunnelUrl = null;
      this.tunnelStatus = "disabled";
      this.lastError = null;
      if (this.embeddedTailnetBin) {
        this.tailscaleInfo = {
          tailscaleInstalled: true,
          tailscaleState: "stopped",
          tailscaleIp: null,
          tailscaleDnsName: null,
          tailscaleAuthUrl: null,
        };
      }
      return;
    }

    const normalizedCustom = normalizeCustomDomain(this.config.customDomain);
    if (normalizedCustom) {
      this.stopEmbeddedSidecar();
      this.disableTailscaleServeNonBlocking();
      this.serveAttemptedPort = null;
      this.activeTunnelUrl = normalizedCustom;
      this.tunnelStatus = "custom_domain";
      this.lastError = null;
      return;
    }

    // Prefer embedded 3pace-tailnet sidecar when available
    if (this.embeddedTailnetBin) {
      this.ensureEmbeddedSidecarStarted(this.embeddedTailnetBin);
      return;
    }

    if (!this.tailscaleBin) {
      this.activeTunnelUrl = null;
      this.tunnelStatus = "tailscale_missing";
      this.lastError = "未检测到 Tailscale";
      return;
    }

    void this.refreshTailscaleRuntimeState();
  }

  public async refreshTailscaleRuntimeState(): Promise<void> {
    this.embeddedTailnetBin = findEmbeddedTailnetBinary();
    this.tailscaleBin = findTailscaleBinary();

    if (!this.config.tunnelEnabled) {
      this.stopEmbeddedSidecar();
      this.disableTailscaleServeNonBlocking();
      this.serveAttemptedPort = null;
      this.activeTunnelUrl = null;
      this.tunnelStatus = "disabled";
      this.lastError = null;
      if (this.embeddedTailnetBin) {
        this.tailscaleInfo = {
          tailscaleInstalled: true,
          tailscaleState: "stopped",
          tailscaleIp: null,
          tailscaleDnsName: null,
          tailscaleAuthUrl: null,
        };
      } else {
        this.tailscaleInfo = await queryTailscaleStatus(this.tailscaleBin);
      }
      return;
    }

    const normalizedCustom = normalizeCustomDomain(this.config.customDomain);
    if (normalizedCustom) {
      this.stopEmbeddedSidecar();
      this.disableTailscaleServeNonBlocking();
      this.serveAttemptedPort = null;
      this.activeTunnelUrl = normalizedCustom;
      this.tunnelStatus = "custom_domain";
      this.lastError = null;
      if (this.embeddedTailnetBin) {
        this.tailscaleInfo = {
          tailscaleInstalled: true,
          tailscaleState: "stopped",
          tailscaleIp: null,
          tailscaleDnsName: null,
          tailscaleAuthUrl: null,
        };
      } else {
        this.tailscaleInfo = await queryTailscaleStatus(this.tailscaleBin);
      }
      return;
    }

    // Embedded sidecar mode: live state is driven by stdout JSON events
    if (this.embeddedTailnetBin) {
      if (!this.sidecarProc && this.tunnelStatus !== "error") {
        this.ensureEmbeddedSidecarStarted(this.embeddedTailnetBin);
      }
      return;
    }

    // Fallback to system tailscale CLI only when embedded binary is absent
    const tsInfo = await queryTailscaleStatus(this.tailscaleBin);
    this.tailscaleInfo = tsInfo;

    if (!tsInfo.tailscaleInstalled || !this.tailscaleBin) {
      this.activeTunnelUrl = null;
      this.tunnelStatus = "tailscale_missing";
      this.lastError = "未检测到 Tailscale";
      return;
    }

    if (tsInfo.tailscaleState === "needs_login") {
      this.activeTunnelUrl = null;
      this.tunnelStatus = "needs_login";
      this.lastError = null;
      return;
    }

    if (tsInfo.tailscaleState === "stopped") {
      this.activeTunnelUrl = null;
      this.tunnelStatus = "tailscale_stopped";
      this.lastError = TAILSCALE_STOPPED_HINT;
      return;
    }

    // tailscaleState === "running"
    const port = this.getPort();
    const fallbackUrl = tsInfo.tailscaleIp
      ? `http://${tsInfo.tailscaleIp}:${port}`
      : tsInfo.tailscaleDnsName
        ? `http://${tsInfo.tailscaleDnsName}:${port}`
        : null;

    if (!fallbackUrl) {
      this.activeTunnelUrl = null;
      this.tunnelStatus = "error";
      this.lastError = "Tailscale 已运行，但未获取到 Tailnet IP";
      return;
    }

    // Best-effort `tailscale serve --bg http://127.0.0.1:${port}` when MagicDNS name is available
    let resolvedUrl = fallbackUrl;
    if (tsInfo.tailscaleDnsName && !isAutomatedTestMode()) {
      if (this.serveEnabledByUs && this.serveConfiguredPort === port && this.serveUrl) {
        resolvedUrl = this.serveUrl;
      } else if (this.serveAttemptedPort !== port) {
        this.serveAttemptedPort = port;
        const serveRes = await execFileSafe(
          this.tailscaleBin,
          ["serve", "--bg", `http://127.0.0.1:${port}`],
          TAILSCALE_SERVE_TIMEOUT_MS,
        );
        if (serveRes.ok) {
          this.serveEnabledByUs = true;
          this.serveConfiguredPort = port;
          this.serveUrl = `https://${tsInfo.tailscaleDnsName}`;
          resolvedUrl = this.serveUrl;
        }
      }
    }

    this.activeTunnelUrl = resolvedUrl;
    this.tunnelStatus = "connected";
    this.lastError = null;
  }

  private summarizePairedDevice(dev: PairedMobileDeviceRecord): PairedMobileDeviceSummary {
    const tokenPreview =
      dev.token.length >= 12 ? `${dev.token.slice(0, 6)}····${dev.token.slice(-4)}` : "••••••";
    return {
      id: dev.id,
      name: dev.name,
      platform: dev.platform,
      createdAt: dev.createdAt,
      lastSeenAt: dev.lastSeenAt,
      online: Date.now() - dev.lastSeenAt < 5 * 60_000,
      ...(dev.channel ? { channel: dev.channel } : {}),
      tokenPreview,
      credentialType: "device",
    };
  }

  public listPairedDevices(): PairedMobileDeviceSummary[] {
    return (this.config.pairedDevices ?? [])
      .filter((d) => !d.revokedAt)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map((d) => this.summarizePairedDevice(d));
  }

  public pairDevice(input: {
    deviceId?: string;
    deviceName?: string;
    platform?: string;
    channel?: string;
    lastIp?: string;
  }): { device: PairedMobileDeviceSummary; deviceToken: string } {
    const now = Date.now();
    const rawId = (input.deviceId ?? "").trim().replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 80);
    const id = rawId || `dev_${crypto.randomBytes(8).toString("hex")}`;
    const name = (input.deviceName ?? "").trim().slice(0, 64) || "iPhone";
    const platform = normalizePairedPlatform(input.platform);
    const channel = normalizePairedChannel(input.channel);
    const deviceToken = generatePairToken();

    const existing = (this.config.pairedDevices ?? []).filter((d) => d.id !== id);
    const record: PairedMobileDeviceRecord = {
      id,
      name,
      platform,
      token: deviceToken,
      createdAt: now,
      lastSeenAt: now,
      ...(input.lastIp ? { lastIp: input.lastIp } : {}),
      ...(channel ? { channel } : {}),
      revokedAt: null,
    };

    const nextDevices = [record, ...existing].slice(0, 48);
    const nextRevokedIds = (this.config.revokedDeviceIds ?? []).filter((rid) => rid !== id);
    this.config = saveRemoteAccessConfig(
      {
        ...this.config,
        pairedDevices: nextDevices,
        revokedDeviceIds: nextRevokedIds,
      },
      this.baseDir,
    );
    this.lastDeviceTouchAt.set(id, now);
    return {
      device: this.summarizePairedDevice(record),
      deviceToken,
    };
  }

  public revokeDevice(deviceId: string): { revoked: boolean; remainingCount: number } {
    const cleanId = deviceId.trim();
    if (!cleanId) {
      return { revoked: false, remainingCount: this.listPairedDevices().length };
    }
    const now = Date.now();
    let matched = false;
    const nextDevices = (this.config.pairedDevices ?? []).map((d) => {
      if (d.id !== cleanId) return d;
      matched = true;
      return { ...d, revokedAt: d.revokedAt ?? now };
    });
    const nextRevokedIds = Array.from(new Set([...(this.config.revokedDeviceIds ?? []), cleanId])).slice(-64);
    this.config = saveRemoteAccessConfig(
      {
        ...this.config,
        pairedDevices: nextDevices,
        revokedDeviceIds: nextRevokedIds,
      },
      this.baseDir,
    );
    this.lastDeviceTouchAt.delete(cleanId);
    return {
      revoked: matched || nextRevokedIds.includes(cleanId),
      remainingCount: this.listPairedDevices().length,
    };
  }

  public touchAuthenticatedDevice(req: IncomingMessage, url: URL): void {
    const token = extractRequestToken(req, url);
    const deviceId = extractDeviceIdHeader(req);
    let target: PairedMobileDeviceRecord | undefined;
    if (token) {
      const matched = findMatchingDeviceByToken(token, this.config);
      if (matched && !matched.revokedAt) target = matched;
    }
    if (!target && deviceId) {
      const matched = (this.config.pairedDevices ?? []).find((d) => d.id === deviceId && !d.revokedAt);
      if (matched) target = matched;
    }
    if (!target) return;

    const now = Date.now();
    const prevTouch = this.lastDeviceTouchAt.get(target.id) ?? 0;
    if (now - prevTouch < 30_000) return;
    this.lastDeviceTouchAt.set(target.id, now);

    const remoteIp = req.socket?.remoteAddress ?? "";
    const viaProxy = hasProxyForwardHeaders(req);
    const channel: "lan" | "tailscale" | "remote" = viaProxy
      ? req.headers["tailscale-user-login"]
        ? "tailscale"
        : "remote"
      : isPrivateLanIp(remoteIp)
        ? "lan"
        : "tailscale";

    const nextDevices = (this.config.pairedDevices ?? []).map((d) =>
      d.id === target!.id
        ? { ...d, lastSeenAt: now, lastIp: remoteIp || d.lastIp, channel }
        : d,
    );
    this.config = saveRemoteAccessConfig(
      {
        ...this.config,
        pairedDevices: nextDevices,
      },
      this.baseDir,
    );
  }

  public updateConfig(patch: RemoteAccessConfigPatch): RemoteAccessConfig {
    const now = Date.now();
    const nextPairedDevices =
      patch.revokeDevices === true
        ? (this.config.pairedDevices ?? []).map((d) => (d.revokedAt ? d : { ...d, revokedAt: now }))
        : (this.config.pairedDevices ?? []);
    const nextRevokedIds =
      patch.revokeDevices === true
        ? Array.from(
            new Set([
              ...(this.config.revokedDeviceIds ?? []),
              ...(this.config.pairedDevices ?? []).map((d) => d.id),
            ]),
          ).slice(-64)
        : (this.config.revokedDeviceIds ?? []);

    const next: RemoteAccessConfig = {
      tunnelEnabled:
        typeof patch.tunnelEnabled === "boolean" ? patch.tunnelEnabled : this.config.tunnelEnabled,
      customDomain:
        typeof patch.customDomain === "string" ? patch.customDomain.trim() : this.config.customDomain,
      pairToken: patch.rotateToken ? generatePairToken() : this.config.pairToken,
      requireLanAuth:
        typeof patch.requireLanAuth === "boolean" ? patch.requireLanAuth : this.config.requireLanAuth,
      remoteControlEnabled:
        typeof patch.remoteControlEnabled === "boolean"
          ? patch.remoteControlEnabled
          : this.config.remoteControlEnabled,
      pairTokenCreatedAt: this.config.pairTokenCreatedAt ?? now,
      pairTokenRotatedAt: patch.rotateToken ? now : (this.config.pairTokenRotatedAt ?? null),
      pairedDevices: nextPairedDevices,
      revokedDeviceIds: nextRevokedIds,
    };

    const domainChanged = next.customDomain !== this.config.customDomain;
    const enabledChanged = next.tunnelEnabled !== this.config.tunnelEnabled;
    const retryRequested = patch.tunnelEnabled === true && !this.sidecarProc && this.tunnelStatus === "error";

    this.config = saveRemoteAccessConfig(next, this.baseDir);

    if (domainChanged || enabledChanged || retryRequested) {
      this.serveAttemptedPort = null;
      this.syncRuntimeState();
    }
    return this.getConfig();
  }

  private async probeProductionTailscaleInfo(): Promise<ProductionTailscaleProbeResult | null> {
    if (this.probeProdFn) {
      return this.probeProdFn();
    }
    if (isAutomatedTestMode()) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    try {
      const res = await fetch("http://127.0.0.1:19300/api/connect/mobile", {
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        tailscaleConnected?: boolean;
        tailscaleIp?: string | null;
        tailscaleDnsName?: string | null;
        tailscaleMagicDns?: string | null;
        forwardedPorts?: unknown;
      };
      if (!data.tailscaleConnected) return null;
      const ip = typeof data.tailscaleIp === "string" && data.tailscaleIp.trim() ? data.tailscaleIp.trim() : null;
      const dns =
        typeof data.tailscaleDnsName === "string" && data.tailscaleDnsName.trim()
          ? data.tailscaleDnsName.trim()
          : typeof data.tailscaleMagicDns === "string" && data.tailscaleMagicDns.trim()
            ? data.tailscaleMagicDns.trim()
            : null;
      if (!ip && !dns) return null;
      const forwardedPorts = Array.isArray(data.forwardedPorts)
        ? data.forwardedPorts.filter(
            (p): p is number => typeof p === "number" && Number.isInteger(p) && p > 0 && p <= 65535,
          )
        : [];
      return { tailscaleConnected: true, tailscaleIp: ip, tailscaleDnsName: dns, forwardedPorts };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  public async getMobileConnectStatus(deviceName: string): Promise<MobileConnectStatus> {
    await this.refreshTailscaleRuntimeState();
    const port = this.getPort();
    const isDevCockpit = (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev";
    const lanIp = detectLanIp();
    const lanUrl = `http://${lanIp}:${port}`;
    let tunnelUrl = this.getActiveTunnelUrl();
    let tailscaleConnected = this.tailscaleInfo.tailscaleState === "running";
    let tailscaleState: TailscaleState = this.tailscaleInfo.tailscaleState;
    let tailscaleIp = this.tailscaleInfo.tailscaleIp;
    let tailscaleDnsName = this.tailscaleInfo.tailscaleDnsName;
    let tunnelStatus: TunnelStatus = this.tunnelStatus;
    let tunnelEnabled = this.config.tunnelEnabled;
    let tailscaleInheritedFromProd = false;
    let tailscaleDevForwardReady: boolean | undefined;
    let prodTailscaleIp: string | null = null;
    let prodTailscaleDnsName: string | null = null;
    const ownForwardedPorts =
      this.sidecarForwardedPorts.length > 0
        ? [...this.sidecarForwardedPorts]
        : tailscaleConnected
          ? [port]
          : [];

    // In 3pace Dev Cockpit mode, reuse production 3pace's live Tailscale node ONLY when :port is actively forwarded.
    if (isDevCockpit && !tailscaleConnected && port !== 19300) {
      const prod = await this.probeProductionTailscaleInfo();
      if (prod?.tailscaleConnected) {
        prodTailscaleIp = prod.tailscaleIp;
        prodTailscaleDnsName = prod.tailscaleDnsName;
        if (prod.forwardedPorts.includes(port)) {
          tailscaleConnected = true;
          tailscaleState = "running";
          tailscaleIp = prod.tailscaleIp;
          tailscaleDnsName = prod.tailscaleDnsName;
          tunnelEnabled = true;
          tunnelStatus = "connected";
          tailscaleInheritedFromProd = true;
          tailscaleDevForwardReady = true;
          tunnelUrl = prod.tailscaleIp
            ? `http://${prod.tailscaleIp}:${port}`
            : prod.tailscaleDnsName
              ? `http://${prod.tailscaleDnsName}:${port}`
              : tunnelUrl;
        } else {
          tailscaleDevForwardReady = false;
        }
      }
    } else if (isDevCockpit && tailscaleConnected) {
      tailscaleDevForwardReady = true;
    }

    const tailscaleIpUrl =
      tailscaleConnected && tailscaleIp
        ? `http://${tailscaleIp}:${port}`
        : null;
    const tailscaleMagicDns = tailscaleDnsName;
    const magicDnsUrl =
      tailscaleConnected && tailscaleMagicDns
        ? this.serveEnabledByUs && this.serveUrl
          ? this.serveUrl
          : `http://${tailscaleMagicDns}:${port}`
        : null;
    const tailscaleUrl =
      this.serveEnabledByUs && this.serveUrl
        ? this.serveUrl
        : tailscaleIpUrl ?? magicDnsUrl;
    const pairUri = buildPairUri({
      lanUrl,
      tailscaleUrl,
      magicDnsUrl,
      remoteUrl: tunnelUrl,
      pairToken: this.config.pairToken,
      deviceName: isDevCockpit ? "3pace Dev" : deviceName,
      scheme: isDevCockpit ? "threepacedev" : "threepace",
    });
    const pairQrSvg = await QRCode.toString(pairUri, {
      type: "svg",
      margin: 1,
      width: 184,
      color: { dark: "#111111", light: "#ffffff" },
    });

    return {
      ok: true,
      devCockpit: isDevCockpit,
      lanUrl,
      tunnelEnabled,
      tunnelStatus,
      tunnelUrl,
      customDomain: this.config.customDomain,
      pairToken: this.config.pairToken,
      pairTokenCreatedAt: this.config.pairTokenCreatedAt ?? Date.now(),
      pairTokenRotatedAt: this.config.pairTokenRotatedAt ?? null,
      pairUri,
      pairQrSvg,
      requireLanAuth: this.config.requireLanAuth,
      remoteControlEnabled: Boolean(this.config.remoteControlEnabled),
      tailscaleInstalled: this.tailscaleInfo.tailscaleInstalled || tailscaleConnected,
      tailscaleConnected,
      tailscaleState,
      tailscaleIp,
      tailscaleDnsName,
      tailscaleMagicDns,
      tailscaleUrl,
      tailscaleAuthUrl: this.tailscaleInfo.tailscaleAuthUrl,
      forwardedPorts: ownForwardedPorts,
      ...(isDevCockpit ? { tailscaleInheritedFromProd } : {}),
      ...(tailscaleDevForwardReady !== undefined ? { tailscaleDevForwardReady } : {}),
      ...(prodTailscaleIp ? { prodTailscaleIp } : {}),
      ...(prodTailscaleDnsName ? { prodTailscaleDnsName } : {}),
      pairedDevices: this.listPairedDevices(),
      deviceName: isDevCockpit ? "3pace Dev" : deviceName,
      ...(tunnelStatus === "tailscale_missing" || (!this.tailscaleInfo.tailscaleInstalled && !tailscaleConnected)
        ? { installHint: TAILSCALE_INSTALL_HINT }
        : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  public stop(): void {
    this.stopEmbeddedSidecar();
    this.disableTailscaleServeNonBlocking();
    for (const hook of this.stopHooks) {
      try {
        hook();
      } catch {
        // ignore cleanup errors
      }
    }
  }
}
