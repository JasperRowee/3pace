import crypto from "node:crypto";
import fs from "node:fs";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
import type { LiveTaskCardPayload } from "@3pace/shared";
import {
  ASSISTANT_HEARTBEAT_FILENAME,
  isWithinQuietHours,
  loadAssistantHeartbeatConfig,
} from "./assistant-heartbeat.ts";

export interface ApnsDirectConfig {
  keyId: string;
  teamId: string;
  bundleId: string;
  keyPath: string;
}

export interface ApnsDirectConfigStatus {
  ok: true;
  configured: boolean;
  keyId: string | null;
  teamId: string | null;
  bundleId: string | null;
  keyExists: boolean;
}

export interface MobilePushDevice {
  deviceId: string;
  deviceName: string;
  pushToken: string;
  gatewayUrl: string;
  platform?: string;
  bundleId?: string;
  sandbox?: boolean;
  registeredAt: number;
  lastPushedAt?: number;
}

export interface RegisterMobilePushPayload {
  deviceId: string;
  deviceName?: string;
  pushToken: string;
  gatewayUrl?: string;
  platform?: string;
  bundleId?: string;
  sandbox?: boolean;
}

export interface MobilePushEvent {
  kind: "message" | "mention" | "approval" | "inbox" | "test";
  threadId?: string;
  /** Optional message ID for 10-minute in-memory deduplication so the same message is never pushed twice. */
  messageId?: string;
  /** Optional local metadata (never sent over the zero-plaintext mobile push wire payload) */
  title?: string;
  body?: string;
  /** Optional bot & localNodeId context used to suppress remote peer bot approval pushes */
  bot?: { isRemoteFriendBot?: boolean; isRemote?: boolean; ownerNodeId?: string | null } | null;
  localNodeId?: string | null;
}

/**
 * Returns true if the given bot belongs to a remote P2P peer rather than the local owner.
 * Used to ensure remote peer bots' approval cards / notifications never leak into the local
 * owner's inbox reminders or mobile push notifications.
 */
export function isRemotePeerBot(
  bot: { isRemoteFriendBot?: boolean; isRemote?: boolean; ownerNodeId?: string | null } | null | undefined,
  localNodeId?: string | null,
): boolean {
  if (!bot) return false;
  if (bot.isRemoteFriendBot === true || bot.isRemote === true) return true;
  const botOwner = (bot.ownerNodeId ?? "").trim().toLowerCase();
  const meNode = (localNodeId ?? "").trim().toLowerCase();
  if (botOwner && meNode && botOwner !== meNode) return true;
  return false;
}

export function mentionsLocalUser(text: string | undefined, myName: string | undefined): boolean {
  const raw = (text ?? "").trim();
  if (!raw) return false;
  if (/(?:^|[\s,，:：([【])@me(?=$|[\s,，.。!！?？:：)\]】])/i.test(raw)) {
    return true;
  }
  const cleanName = (myName ?? "").trim();
  if (!cleanName) return false;
  const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nameRe = new RegExp(`(?:^|[\\s,，:：(\\[【])@${escaped}(?=$|[\\s,，.。!！?？:：)\\]】])`, "i");
  return nameRe.test(raw);
}

export function classifyMessagePushKind(
  text: string | undefined,
  myName: string | undefined,
): "mention" | "message" {
  return mentionsLocalUser(text, myName) ? "mention" : "message";
}

/**
 * Returns true if push/desktop notification should be suppressed because the target thread
 * belongs to a muted group (unless it explicitly @mentions the local user).
 */
export function shouldSkipMutedGroupNotification(
  snap: { groups?: Array<{ threadId?: string; muted?: boolean }>; me?: { name?: string } },
  threadId: string | undefined,
  text: string | undefined,
  kind?: MobilePushEvent["kind"],
): boolean {
  if (!threadId) return false;
  const group = (snap.groups ?? []).find((g) => g.threadId === threadId);
  if (!group?.muted) return false;
  if (kind === "mention" || mentionsLocalUser(text, snap.me?.name)) {
    return false;
  }
  return true;
}

export function stripLeadingBotMentions(text: string | undefined): string {
  return (text ?? "").replace(/^(?:@[^\s@]+\s+)+/, "").trim();
}

export function formatTaskCardPreview(msg: {
  kind?: string;
  text?: string;
  liveTaskCard?: LiveTaskCardPayload | null;
}): string | null {
  if (msg.kind !== "task_card" && !msg.liveTaskCard) return null;
  const phase = msg.liveTaskCard?.phase as string | undefined;
  const cleanTitle = stripLeadingBotMentions(msg.liveTaskCard?.title || msg.text).slice(0, 60);
  switch (phase) {
    case "awaiting_approval":
      return cleanTitle ? `提交了执行计划，待你审批：${cleanTitle}` : "提交了执行计划，待你审批";
    case "completed":
    case "done":
      return cleanTitle ? `已完成任务：${cleanTitle}` : "已完成任务";
    case "failed":
      return cleanTitle ? `任务执行失败：${cleanTitle}` : "任务执行失败";
    case "cancelled":
      return "任务已取消";
    case "running":
    case "planning":
    case "dispatching":
    case "summarizing":
      return cleanTitle ? `正在推进任务：${cleanTitle}` : "正在推进任务";
    default:
      return cleanTitle || "任务卡片更新";
  }
}

export function formatTaskCardPushNotification(
  msg: {
    kind?: string;
    senderName?: string;
    text?: string;
    liveTaskCard?: LiveTaskCardPayload | null;
  },
  opts?: {
    isGroup?: boolean;
    threadTitle?: string | null;
    bot?: { isRemoteFriendBot?: boolean; isRemote?: boolean; ownerNodeId?: string | null } | null;
    localNodeId?: string | null;
  },
): { kind: "approval" | "message"; title: string; body: string } | null {
  if (msg.kind !== "task_card" && !msg.liveTaskCard) return null;
  const phase = msg.liveTaskCard?.phase as string | undefined;
  let kind: "approval" | "message";
  let statusText: string;
  if (phase === "awaiting_approval") {
    // Never send approval push notifications to the local owner for a remote peer's bot
    if (isRemotePeerBot(opts?.bot, opts?.localNodeId)) {
      return null;
    }
    kind = "approval";
    statusText = "提交了执行计划，待你审批";
  } else if (phase === "completed" || phase === "done") {
    kind = "message";
    statusText = "已完成任务";
  } else if (phase === "failed") {
    kind = "message";
    statusText = "任务执行失败";
  } else {
    // Skip noisy push for transient running/planning/dispatching/summarizing/cancelled phases
    return null;
  }
  const sender = msg.senderName?.trim() || opts?.threadTitle || "3pace";
  const title = opts?.isGroup && opts?.threadTitle ? opts.threadTitle : sender;
  const body = opts?.isGroup ? `${sender}：${statusText}` : statusText;
  return { kind, title, body };
}

export interface NotifyPairedMobilesResult {
  ok: boolean;
  attempted: number;
  delivered: number;
  removedStale: number;
  skipped?: boolean;
  skippedReason?: string;
  errors?: Array<{ deviceId: string; status: number; reason: string }>;
}

const DEFAULT_BASE_DIR = path.join(os.homedir(), ".3pace");
const STORE_FILENAME = "mobile-push.json";
const PUSH_TIMEOUT_MS = 4_000;
const APNS_JWT_TTL_MS = 45 * 60 * 1000;
const DIRECT_APNS_GATEWAY = "direct://apns";
const COALESCE_WINDOW_MS = 8_000;
const COALESCE_PRUNE_AGE_MS = 60_000;
const COALESCE_MAX_ENTRIES = 512;
const MESSAGE_DEDUPE_TTL_MS = 10 * 60 * 1000;
const MESSAGE_DEDUPE_MAX_ENTRIES = 2048;

const apnsJwtCache = new Map<string, { token: string; expiresAt: number }>();
const lastPushedByThread = new Map<string, number>();
const seenPushedMessageIds = new Map<string, number>();
let lastDesktopActivityAt = 0;

function pruneSeenPushedMessageIds(nowMs: number): void {
  for (const [key, ts] of seenPushedMessageIds.entries()) {
    if (nowMs - ts > MESSAGE_DEDUPE_TTL_MS) {
      seenPushedMessageIds.delete(key);
    }
  }
  while (seenPushedMessageIds.size > MESSAGE_DEDUPE_MAX_ENTRIES) {
    const oldest = seenPushedMessageIds.keys().next().value;
    if (!oldest) break;
    seenPushedMessageIds.delete(oldest);
  }
}

function pruneLastPushedByThread(nowMs: number): void {
  for (const [key, ts] of lastPushedByThread.entries()) {
    if (nowMs - ts > COALESCE_PRUNE_AGE_MS) {
      lastPushedByThread.delete(key);
    }
  }
  if (lastPushedByThread.size > COALESCE_MAX_ENTRIES) {
    const excess = lastPushedByThread.size - COALESCE_MAX_ENTRIES;
    let removed = 0;
    for (const key of lastPushedByThread.keys()) {
      lastPushedByThread.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

interface MobilePushPreferences {
  respectQuietHours: boolean;
  pushWhenDesktopActive?: boolean;
}

function readBooleanFieldFromSources(
  sources: Array<Record<string, unknown> | null>,
  key: string,
): boolean | undefined {
  for (const src of sources) {
    if (!src) continue;
    if (typeof src[key] === "boolean") return src[key] as boolean;
    for (const nestedKey of ["mobilePush", "push", "notifications", "appearance"]) {
      const nested = src[nestedKey];
      if (nested && typeof nested === "object" && !Array.isArray(nested)) {
        const val = (nested as Record<string, unknown>)[key];
        if (typeof val === "boolean") return val;
      }
    }
  }
  return undefined;
}

function readJsonObjectSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function loadMobilePushPreferences(baseDir: string): MobilePushPreferences {
  const dir = path.resolve(baseDir);
  const settingsObj = readJsonObjectSafe(path.join(dir, "settings.json"));
  const heartbeatObj = readJsonObjectSafe(path.join(dir, ASSISTANT_HEARTBEAT_FILENAME));
  const sources = [settingsObj, heartbeatObj];
  const respectQuietHours = readBooleanFieldFromSources(sources, "respectQuietHours") ?? true;
  const pushWhenDesktopActive = readBooleanFieldFromSources(sources, "pushWhenDesktopActive");
  return { respectQuietHours, pushWhenDesktopActive };
}

export function recordDesktopActivity(at = Date.now()): void {
  if (!Number.isFinite(at) || at <= 0) {
    lastDesktopActivityAt = 0;
    return;
  }
  lastDesktopActivityAt = at;
}

export function isDesktopRecentlyActive(windowMs = 60_000): boolean {
  if (lastDesktopActivityAt <= 0 || windowMs <= 0) return false;
  const elapsed = Date.now() - lastDesktopActivityAt;
  return elapsed >= 0 && elapsed < windowMs;
}

function getStorePath(baseDir = DEFAULT_BASE_DIR): string {
  return path.join(baseDir, STORE_FILENAME);
}

export function getApnsConfigPath(baseDir = DEFAULT_BASE_DIR): string {
  return path.join(baseDir, "apns", "config.json");
}

export function loadApnsDirectConfig(baseDir = DEFAULT_BASE_DIR): ApnsDirectConfig | null {
  const filePath = getApnsConfigPath(baseDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ApnsDirectConfig>;
    const keyId = typeof raw.keyId === "string" ? raw.keyId.trim() : "";
    const teamId = typeof raw.teamId === "string" ? raw.teamId.trim() : "";
    const bundleId = typeof raw.bundleId === "string" ? raw.bundleId.trim() : "";
    const keyPath = typeof raw.keyPath === "string" ? raw.keyPath.trim() : "";
    if (!keyId || !teamId || !bundleId || !keyPath) return null;
    return { keyId, teamId, bundleId, keyPath };
  } catch {
    return null;
  }
}

export function getApnsConfigStatus(baseDir = DEFAULT_BASE_DIR): ApnsDirectConfigStatus {
  const cfg = loadApnsDirectConfig(baseDir);
  const keyExists = Boolean(cfg?.keyPath && fs.existsSync(cfg.keyPath));
  return {
    ok: true,
    configured: Boolean(cfg && keyExists),
    keyId: cfg?.keyId ?? null,
    teamId: cfg?.teamId ?? null,
    bundleId: cfg?.bundleId ?? null,
    keyExists,
  };
}

export function saveApnsDirectConfig(
  input: {
    keyId?: string;
    teamId?: string;
    bundleId?: string;
    keyPath?: string;
    keyPem?: string;
  },
  baseDir = DEFAULT_BASE_DIR,
): ApnsDirectConfigStatus {
  const existing = loadApnsDirectConfig(baseDir);
  const keyId = typeof input.keyId === "string" && input.keyId.trim() ? input.keyId.trim() : (existing?.keyId ?? "");
  const teamId = typeof input.teamId === "string" && input.teamId.trim() ? input.teamId.trim() : (existing?.teamId ?? "");
  const bundleId =
    typeof input.bundleId === "string" && input.bundleId.trim()
      ? input.bundleId.trim()
      : (existing?.bundleId ?? "io.3pace.mobile");
  if (!keyId) throw new Error("Invalid APNs config: keyId is required");
  if (!teamId) throw new Error("Invalid APNs config: teamId is required");
  if (!bundleId) throw new Error("Invalid APNs config: bundleId is required");

  const apnsDir = path.join(baseDir, "apns");
  fs.mkdirSync(apnsDir, { recursive: true, mode: 0o700 });

  let keyPath =
    typeof input.keyPath === "string" && input.keyPath.trim()
      ? input.keyPath.trim()
      : (existing?.keyPath ?? path.join(apnsDir, `AuthKey_${keyId}.p8`));

  if (typeof input.keyPem === "string" && input.keyPem.trim()) {
    keyPath = path.join(apnsDir, `AuthKey_${keyId}.p8`);
    fs.writeFileSync(keyPath, input.keyPem.trim() + "\n", { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      // ignore on non-posix
    }
  }

  const nextConfig: ApnsDirectConfig = { keyId, teamId, bundleId, keyPath };
  const cfgPath = getApnsConfigPath(baseDir);
  fs.writeFileSync(cfgPath, JSON.stringify(nextConfig, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(cfgPath, 0o600);
  } catch {
    // ignore on non-posix
  }

  // Clear cached JWTs when config updates
  apnsJwtCache.clear();
  return getApnsConfigStatus(baseDir);
}

export function generateApnsJwt(config: ApnsDirectConfig, nowMs = Date.now()): string {
  const cacheKey = `${config.keyId}:${config.teamId}:${config.keyPath}`;
  const cached = apnsJwtCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    return cached.token;
  }

  const pem = fs.readFileSync(config.keyPath, "utf8");
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: "ES256", kid: config.keyId }),
    "utf8",
  ).toString("base64url");
  const claimsB64 = Buffer.from(
    JSON.stringify({ iss: config.teamId, iat: Math.floor(nowMs / 1000) }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${headerB64}.${claimsB64}`;

  const signer = crypto.createSign("SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign({ key: pem, dsaEncoding: "ieee-p1363" });
  const token = `${signingInput}.${signature.toString("base64url")}`;

  apnsJwtCache.set(cacheKey, { token, expiresAt: nowMs + APNS_JWT_TTL_MS });
  return token;
}

function buildApnsNotificationPayload(event: MobilePushEvent): Record<string, unknown> {
  const defaultAlert: Record<MobilePushEvent["kind"], { title: string; body: string }> = {
    approval: { title: "任务待审批", body: "有新的执行方案等待你审批" },
    mention: { title: "有人提到了你", body: "在 3pace 中收到了新的 @提醒" },
    inbox: { title: "收件箱待处理", body: "有新的待处理事项" },
    test: { title: "3pace 推送测试", body: "Mac 直连 Apple APNs 推送已就绪" },
    message: { title: "3pace 新消息", body: "收到一条新回复" },
  };
  const fallback = defaultAlert[event.kind] ?? defaultAlert.message;
  const title = event.title?.trim() || fallback.title;
  const body = event.body?.trim() || fallback.body;
  return {
    aps: {
      alert: { title, body },
      sound: "default",
      badge: 1,
    },
    kind: event.kind,
    threadId: event.threadId ?? "",
  };
}

interface DirectApnsAttemptResult {
  ok: boolean;
  status: number;
  reason?: string;
}

interface DirectApnsResult extends DirectApnsAttemptResult {
  stale?: boolean;
  correctedSandbox?: boolean;
}

function parseApnsErrorReason(responseBody: string, statusCode: number): string {
  const trimmed = responseBody.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { reason?: unknown; message?: unknown };
      if (typeof parsed.reason === "string" && parsed.reason.trim()) {
        return parsed.reason.trim();
      }
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      return trimmed.slice(0, 160);
    }
  }
  return statusCode > 0 ? `HTTP ${statusCode}` : "Unknown APNs error";
}

function isApnsEnvMismatchOrBadToken(status: number, reason?: string): boolean {
  if (status !== 400) return false;
  const r = (reason ?? "").trim();
  return r === "BadDeviceToken" || r === "EnvironmentMismatch" || r.includes("BadDeviceToken") || r.includes("EnvironmentMismatch");
}

function sendDirectApnsPushAttempt(
  device: MobilePushDevice,
  event: MobilePushEvent,
  config: ApnsDirectConfig,
  useSandbox: boolean,
): Promise<DirectApnsAttemptResult> {
  const jwt = generateApnsJwt(config);
  const authority = useSandbox
    ? "https://api.sandbox.push.apple.com"
    : "https://api.push.apple.com";
  const bodyStr = JSON.stringify(buildApnsNotificationPayload(event));

  return new Promise<DirectApnsAttemptResult>((resolve) => {
    let settled = false;
    let client: http2.ClientHttp2Session | null = null;
    const finish = (result: DirectApnsAttemptResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client?.close();
      } catch {
        // ignore close errors
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      console.warn(
        `[push-notify] APNs push timed out for device ${device.deviceId} (${useSandbox ? "sandbox" : "production"})`,
      );
      finish({ ok: false, status: 0, reason: "Timeout" });
    }, PUSH_TIMEOUT_MS);
    timer.unref?.();

    try {
      client = http2.connect(authority);
      client.on("error", (err) => {
        const reason = err instanceof Error ? err.message : String(err);
        console.warn(
          `[push-notify] APNs HTTP/2 connection error for device ${device.deviceId} (${useSandbox ? "sandbox" : "production"}): ${reason}`,
        );
        finish({ ok: false, status: 0, reason });
      });

      const req = client.request({
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(device.pushToken)}`,
        authorization: `bearer ${jwt}`,
        "apns-topic": device.bundleId || config.bundleId,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "content-type": "application/json",
      });

      let statusCode = 0;
      let responseBody = "";
      req.on("response", (headers) => {
        const rawStatus = headers[":status"];
        statusCode = typeof rawStatus === "number" ? rawStatus : Number(rawStatus ?? 0);
      });
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        responseBody += chunk;
      });
      req.on("end", () => {
        const ok = statusCode >= 200 && statusCode < 300;
        if (ok) {
          finish({ ok: true, status: statusCode });
          return;
        }
        const reason = parseApnsErrorReason(responseBody, statusCode);
        console.warn(
          `[push-notify] APNs rejected push for device ${device.deviceId} (${useSandbox ? "sandbox" : "production"}): HTTP ${statusCode} ${reason}`,
        );
        finish({ ok: false, status: statusCode, reason });
      });
      req.on("error", (err) => {
        const reason = err instanceof Error ? err.message : String(err);
        console.warn(
          `[push-notify] APNs request error for device ${device.deviceId} (${useSandbox ? "sandbox" : "production"}): ${reason}`,
        );
        finish({ ok: false, status: statusCode, reason });
      });
      req.end(bodyStr);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(
        `[push-notify] APNs push threw synchronously for device ${device.deviceId} (${useSandbox ? "sandbox" : "production"}): ${reason}`,
      );
      finish({ ok: false, status: 0, reason });
    }
  });
}

async function sendDirectApnsPush(
  device: MobilePushDevice,
  event: MobilePushEvent,
  config: ApnsDirectConfig,
): Promise<DirectApnsResult> {
  const initialSandbox = device.sandbox !== false;
  const first = await sendDirectApnsPushAttempt(device, event, config, initialSandbox);
  if (first.ok) {
    return first;
  }

  if (first.status === 410) {
    return { ...first, stale: true };
  }

  // Automatic Sandbox <-> Production fallback before treating BadDeviceToken / EnvironmentMismatch as stale
  if (isApnsEnvMismatchOrBadToken(first.status, first.reason)) {
    const altSandbox = !initialSandbox;
    console.warn(
      `[push-notify] Retrying device ${device.deviceId} on alternate APNs environment (${altSandbox ? "sandbox" : "production"}) after HTTP ${first.status} ${first.reason ?? ""}`,
    );
    const retry = await sendDirectApnsPushAttempt(device, event, config, altSandbox);
    if (retry.ok) {
      return {
        ok: true,
        status: retry.status,
        correctedSandbox: altSandbox,
      };
    }
    const bothRejectedToken =
      retry.status === 410 || isApnsEnvMismatchOrBadToken(retry.status, retry.reason);
    return {
      ok: false,
      status: retry.status,
      reason: retry.reason ?? first.reason,
      stale: bothRejectedToken,
    };
  }

  return { ...first, stale: false };
}

function writeDevices(devices: MobilePushDevice[], baseDir = DEFAULT_BASE_DIR): void {
  fs.mkdirSync(baseDir, { recursive: true });
  const targetPath = getStorePath(baseDir);
  const nonce = crypto.randomBytes(4).toString("hex");
  const tmpPath = path.join(baseDir, `.${STORE_FILENAME}.${process.pid}.${Date.now()}.${nonce}.tmp`);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(devices, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function validateGatewayUrl(rawUrl: string, baseDir = DEFAULT_BASE_DIR): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    if (loadApnsDirectConfig(baseDir)) {
      return DIRECT_APNS_GATEWAY;
    }
    throw new Error("Invalid gatewayUrl: must be a non-empty URL");
  }
  if (trimmed.toLowerCase() === DIRECT_APNS_GATEWAY) {
    return DIRECT_APNS_GATEWAY;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid gatewayUrl: malformed URL");
  }
  const isHttps = parsed.protocol === "https:";
  const isLocalLoopbackHttp =
    parsed.protocol === "http:" && parsed.hostname === "127.0.0.1";
  if (!isHttps && !isLocalLoopbackHttp) {
    throw new Error("Invalid gatewayUrl: must use https://, http://127.0.0.1, or direct://apns");
  }
  return trimmed.replace(/\/+$/, "");
}

export function redactPushToken(pushToken: string): string {
  const trimmed = (pushToken || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 6) return `...${trimmed}`;
  return `...${trimmed.slice(-6)}`;
}

export function listMobilePushDevices(baseDir = DEFAULT_BASE_DIR): MobilePushDevice[] {
  const filePath = getStorePath(baseDir);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    const out: MobilePushDevice[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<MobilePushDevice>;
      if (
        typeof obj.deviceId === "string" &&
        obj.deviceId.trim() &&
        typeof obj.pushToken === "string" &&
        obj.pushToken.trim() &&
        typeof obj.gatewayUrl === "string" &&
        obj.gatewayUrl.trim()
      ) {
        out.push({
          deviceId: obj.deviceId.trim(),
          deviceName:
            typeof obj.deviceName === "string" && obj.deviceName.trim()
              ? obj.deviceName.trim()
              : obj.deviceId.trim(),
          pushToken: obj.pushToken.trim(),
          gatewayUrl: obj.gatewayUrl.trim().replace(/\/+$/, ""),
          ...(typeof obj.platform === "string" && obj.platform.trim()
            ? { platform: obj.platform.trim() }
            : {}),
          ...(typeof obj.bundleId === "string" && obj.bundleId.trim()
            ? { bundleId: obj.bundleId.trim() }
            : {}),
          ...(typeof obj.sandbox === "boolean" ? { sandbox: obj.sandbox } : {}),
          registeredAt:
            typeof obj.registeredAt === "number" && Number.isFinite(obj.registeredAt)
              ? obj.registeredAt
              : Date.now(),
          ...(typeof obj.lastPushedAt === "number" && Number.isFinite(obj.lastPushedAt)
            ? { lastPushedAt: obj.lastPushedAt }
            : {}),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function registerMobilePushDevice(
  payload: RegisterMobilePushPayload,
  baseDir = DEFAULT_BASE_DIR,
): MobilePushDevice {
  const deviceId = typeof payload.deviceId === "string" ? payload.deviceId.trim() : "";
  if (!deviceId) {
    throw new Error("Invalid deviceId: must be non-empty");
  }
  const pushToken = typeof payload.pushToken === "string" ? payload.pushToken.trim() : "";
  if (!pushToken) {
    throw new Error("Invalid pushToken: must be non-empty");
  }
  const gatewayUrl = validateGatewayUrl(
    typeof payload.gatewayUrl === "string" ? payload.gatewayUrl : "",
    baseDir,
  );
  const deviceName =
    typeof payload.deviceName === "string" && payload.deviceName.trim()
      ? payload.deviceName.trim()
      : deviceId;

  const platform =
    typeof payload.platform === "string" && payload.platform.trim()
      ? payload.platform.trim()
      : undefined;
  const bundleId =
    typeof payload.bundleId === "string" && payload.bundleId.trim()
      ? payload.bundleId.trim()
      : undefined;
  const sandbox = typeof payload.sandbox === "boolean" ? payload.sandbox : undefined;

  const devices = listMobilePushDevices(baseDir);
  const now = Date.now();
  const idx = devices.findIndex((d) => d.deviceId === deviceId);
  const existing = idx >= 0 ? devices[idx] : undefined;
  const entry: MobilePushDevice = {
    deviceId,
    deviceName,
    pushToken,
    gatewayUrl,
    ...(platform !== undefined
      ? { platform }
      : existing?.platform !== undefined
        ? { platform: existing.platform }
        : {}),
    ...(bundleId !== undefined
      ? { bundleId }
      : existing?.bundleId !== undefined
        ? { bundleId: existing.bundleId }
        : {}),
    ...(sandbox !== undefined
      ? { sandbox }
      : existing?.sandbox !== undefined
        ? { sandbox: existing.sandbox }
        : {}),
    registeredAt: now,
    ...(existing?.lastPushedAt !== undefined ? { lastPushedAt: existing.lastPushedAt } : {}),
  };

  if (idx >= 0) {
    devices[idx] = entry;
  } else {
    devices.push(entry);
  }
  writeDevices(devices, baseDir);
  return entry;
}

export function unregisterMobilePushDevice(
  target: { deviceId?: string; pushToken?: string },
  baseDir = DEFAULT_BASE_DIR,
): { removed: boolean; removedCount: number } {
  const targetDeviceId = typeof target.deviceId === "string" ? target.deviceId.trim() : "";
  const targetPushToken = typeof target.pushToken === "string" ? target.pushToken.trim() : "";
  if (!targetDeviceId && !targetPushToken) {
    return { removed: false, removedCount: 0 };
  }
  const devices = listMobilePushDevices(baseDir);
  const next = devices.filter((d) => {
    if (targetDeviceId && d.deviceId === targetDeviceId) return false;
    if (targetPushToken && d.pushToken === targetPushToken) return false;
    return true;
  });
  const removedCount = devices.length - next.length;
  if (removedCount === 0) {
    return { removed: false, removedCount: 0 };
  }
  writeDevices(next, baseDir);
  return { removed: true, removedCount };
}

export function removeMobilePushDevice(
  deviceId: string,
  baseDir = DEFAULT_BASE_DIR,
): boolean {
  return unregisterMobilePushDevice({ deviceId }, baseDir).removed;
}

export async function notifyPairedMobiles(
  event: MobilePushEvent,
  opts?: { baseDir?: string; fetchImpl?: typeof fetch },
): Promise<NotifyPairedMobilesResult> {
  // Never push approval notifications belonging to a remote peer's bot to the local owner
  if (event.kind === "approval" && isRemotePeerBot(event.bot, event.localNodeId)) {
    return {
      ok: true,
      attempted: 0,
      delivered: 0,
      removedStale: 0,
      skipped: true,
      skippedReason: "remote_bot_approval",
    };
  }

  const isTestMode =
    process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST);
  if (isTestMode && !opts?.fetchImpl) {
    return {
      ok: true,
      attempted: 0,
      delivered: 0,
      removedStale: 0,
      skipped: true,
      skippedReason: "test_mode",
    };
  }

  const baseDir = opts?.baseDir ?? DEFAULT_BASE_DIR;
  const fetchFn = opts?.fetchImpl ?? fetch;
  const prefs = loadMobilePushPreferences(baseDir);

  // Quiet-hours check: ONLY applies to background "inbox" digests/patrols when respectQuietHours is enabled;
  // NEVER silently swallows live chat "message", "mention", "approval", or "test".
  if (event.kind === "inbox" && prefs.respectQuietHours) {
    const hasCustomHeartbeatConfig = fs.existsSync(
      path.join(path.resolve(baseDir), ASSISTANT_HEARTBEAT_FILENAME),
    );
    if (!isTestMode || hasCustomHeartbeatConfig) {
      const hbConfig = loadAssistantHeartbeatConfig(baseDir);
      if (isWithinQuietHours(hbConfig)) {
        return {
          ok: true,
          attempted: 0,
          delivered: 0,
          removedStale: 0,
          skipped: true,
          skippedReason: "quiet_hours",
        };
      }
    }
  }

  // Desktop-active suppression:
  // - Default to pushing to mobile even while desktop is running (users often step away from Mac
  //   or have other threads focused), unless user explicitly opted out via pushWhenDesktopActive=false.
  if (event.kind !== "test" && isDesktopRecentlyActive(60_000)) {
    const allowWhenDesktopActive =
      event.kind === "mention" || event.kind === "approval"
        ? true
        : event.kind === "message"
          ? prefs.pushWhenDesktopActive !== false
          : true;
    if (!allowWhenDesktopActive) {
      return {
        ok: true,
        attempted: 0,
        delivered: 0,
        removedStale: 0,
        skipped: true,
        skippedReason: "desktop_active",
      };
    }
  }

  // Message-level 10-minute deduplication: never push the same messageId twice
  const nowMs = Date.now();
  pruneSeenPushedMessageIds(nowMs);
  const msgIdKey = typeof event.messageId === "string" ? event.messageId.trim() : "";
  if (msgIdKey) {
    const prevSeenAt = seenPushedMessageIds.get(msgIdKey);
    if (prevSeenAt !== undefined && nowMs - prevSeenAt < MESSAGE_DEDUPE_TTL_MS) {
      return {
        ok: true,
        attempted: 0,
        delivered: 0,
        removedStale: 0,
        skipped: true,
        skippedReason: "duplicate_message",
      };
    }
  }

  // Per-thread 8s coalescing throttle for non-approval/non-failure "message" bursts
  // (NEVER throttle "mention", "approval", "test", or task-failure alerts)
  pruneLastPushedByThread(nowMs);
  const threadKey = typeof event.threadId === "string" ? event.threadId.trim() : "";
  const isFailurePush =
    event.kind === "message" &&
    ((event.title?.includes("失败") ?? false) ||
      (event.body?.includes("失败") ?? false) ||
      /\bfail(?:ed|ure)?\b/i.test(`${event.title ?? ""} ${event.body ?? ""}`));
  const shouldThrottleThread = event.kind === "message" && !isFailurePush && Boolean(threadKey);
  if (shouldThrottleThread) {
    const prevPushedAt = lastPushedByThread.get(threadKey);
    if (prevPushedAt !== undefined && nowMs - prevPushedAt < COALESCE_WINDOW_MS) {
      return {
        ok: true,
        attempted: 0,
        delivered: 0,
        removedStale: 0,
        skipped: true,
        skippedReason: "coalesced",
      };
    }
  }

  const devices = listMobilePushDevices(baseDir);
  if (devices.length === 0) {
    return {
      ok: event.kind !== "test",
      attempted: 0,
      delivered: 0,
      removedStale: 0,
      skipped: true,
      skippedReason: "no_registered_devices",
    };
  }

  // Optimistically reserve dedupe/coalesce slots before async network I/O so concurrent bursts
  // from the same task (e.g. bot_done + task_card:completed + message_created) coalesce cleanly.
  const prevMsgSeenAt = msgIdKey ? seenPushedMessageIds.get(msgIdKey) : undefined;
  const prevThreadPushedAt = threadKey ? lastPushedByThread.get(threadKey) : undefined;
  if (msgIdKey) {
    seenPushedMessageIds.set(msgIdKey, nowMs);
  }
  if (shouldThrottleThread) {
    lastPushedByThread.set(threadKey, nowMs);
  }

  const apnsConfig = loadApnsDirectConfig(baseDir);
  const apnsDirectReady = Boolean(apnsConfig && fs.existsSync(apnsConfig.keyPath));

  let attempted = 0;
  let delivered = 0;
  let removedStale = 0;
  const staleDeviceIds = new Set<string>();
  const pushedAtByDevice = new Map<string, number>();
  const correctedSandboxByDevice = new Map<string, boolean>();
  const errors: Array<{ deviceId: string; status: number; reason: string }> = [];

  await Promise.all(
    devices.map(async (device) => {
      attempted += 1;
      const isLocalLoopback = device.gatewayUrl.startsWith("http://127.0.0.1");
      const isDirectApns = device.gatewayUrl.toLowerCase() === DIRECT_APNS_GATEWAY;
      const effectiveGatewayUrl =
        isDirectApns && (!apnsDirectReady || !apnsConfig) && !opts?.fetchImpl
          ? "https://3pace-apns-relay.apns-relay.workers.dev"
          : device.gatewayUrl;

      if (!opts?.fetchImpl && !isLocalLoopback && isDirectApns && apnsDirectReady && apnsConfig) {
        try {
          const directRes = await sendDirectApnsPush(device, event, apnsConfig);
          if (directRes.ok) {
            delivered += 1;
            pushedAtByDevice.set(device.deviceId, Date.now());
            if (typeof directRes.correctedSandbox === "boolean") {
              correctedSandboxByDevice.set(device.deviceId, directRes.correctedSandbox);
            }
          } else {
            errors.push({
              deviceId: device.deviceId,
              status: directRes.status,
              reason: directRes.reason || `HTTP ${directRes.status}`,
            });
            if (directRes.stale) {
              staleDeviceIds.add(device.deviceId);
              removedStale += 1;
            }
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          console.warn(`[push-notify] Direct APNs push threw for device ${device.deviceId}: ${reason}`);
          errors.push({ deviceId: device.deviceId, status: 0, reason });
        }
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
      timer.unref?.();

      const endpoint = `${effectiveGatewayUrl.replace(/\/+$/, "")}/v1/push`;
      // Strict zero-plaintext privacy contract: ONLY pushToken, kind, optional threadId & sandbox flag
      const wirePayload: {
        pushToken: string;
        kind: MobilePushEvent["kind"];
        threadId?: string;
        sandbox?: boolean;
        title?: string;
        body?: string;
      } = {
        pushToken: device.pushToken,
        kind: event.kind,
        ...(event.threadId !== undefined ? { threadId: event.threadId } : {}),
        ...(isDirectApns ? { sandbox: device.sandbox !== false } : {}),
        ...(isDirectApns && event.title ? { title: event.title } : {}),
        ...(isDirectApns && event.body ? { body: event.body } : {}),
      };

      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(wirePayload),
          signal: controller.signal,
        });
        if (res.status === 410) {
          staleDeviceIds.add(device.deviceId);
          removedStale += 1;
          errors.push({ deviceId: device.deviceId, status: 410, reason: "Unregistered" });
        } else if (res.ok) {
          delivered += 1;
          pushedAtByDevice.set(device.deviceId, Date.now());
        } else {
          let errText = "";
          try {
            errText = await res.text();
          } catch {
            // ignore
          }
          const reason = parseApnsErrorReason(errText, res.status);
          console.warn(`[push-notify] Gateway push failed for device ${device.deviceId}: HTTP ${res.status} ${reason}`);
          errors.push({ deviceId: device.deviceId, status: res.status, reason });
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.warn(`[push-notify] Gateway push error for device ${device.deviceId}: ${reason}`);
        errors.push({ deviceId: device.deviceId, status: 0, reason });
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  // Record messageId dedupe and coalescing timestamp AFTER at least one push actually succeeded;
  // roll back optimistic reservations if no device received the push.
  if (delivered > 0) {
    const deliveredAt = Date.now();
    if (msgIdKey) {
      seenPushedMessageIds.set(msgIdKey, deliveredAt);
      pruneSeenPushedMessageIds(deliveredAt);
    }
    if (threadKey && event.kind !== "test") {
      lastPushedByThread.set(threadKey, deliveredAt);
      pruneLastPushedByThread(deliveredAt);
    }
  } else {
    if (msgIdKey && seenPushedMessageIds.get(msgIdKey) === nowMs) {
      if (prevMsgSeenAt !== undefined) seenPushedMessageIds.set(msgIdKey, prevMsgSeenAt);
      else seenPushedMessageIds.delete(msgIdKey);
    }
    if (shouldThrottleThread && lastPushedByThread.get(threadKey) === nowMs) {
      if (prevThreadPushedAt !== undefined) lastPushedByThread.set(threadKey, prevThreadPushedAt);
      else lastPushedByThread.delete(threadKey);
    }
  }

  if (staleDeviceIds.size > 0 || pushedAtByDevice.size > 0 || correctedSandboxByDevice.size > 0) {
    const latest = listMobilePushDevices(baseDir);
    const updated: MobilePushDevice[] = [];
    for (const d of latest) {
      if (staleDeviceIds.has(d.deviceId)) continue;
      const pushedAt = pushedAtByDevice.get(d.deviceId);
      const correctedSandbox = correctedSandboxByDevice.get(d.deviceId);
      if (pushedAt !== undefined || correctedSandbox !== undefined) {
        updated.push({
          ...d,
          ...(pushedAt !== undefined ? { lastPushedAt: pushedAt } : {}),
          ...(correctedSandbox !== undefined ? { sandbox: correctedSandbox } : {}),
        });
      } else {
        updated.push(d);
      }
    }
    writeDevices(updated, baseDir);
  }

  return {
    ok: event.kind === "test" ? delivered > 0 : true,
    attempted,
    delivered,
    removedStale,
    ...(errors.length > 0 ? { errors } : {}),
  };
}
