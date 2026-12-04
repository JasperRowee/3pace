import crypto from "node:crypto";
import fs from "node:fs";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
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
  /** Optional local metadata (never sent over the zero-plaintext mobile push wire payload) */
  title?: string;
  body?: string;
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

export interface NotifyPairedMobilesResult {
  ok: boolean;
  attempted: number;
  delivered: number;
  removedStale: number;
  skipped?: boolean;
}

const DEFAULT_BASE_DIR = path.join(os.homedir(), ".3pace");
const STORE_FILENAME = "mobile-push.json";
const PUSH_TIMEOUT_MS = 4_000;
const APNS_JWT_TTL_MS = 45 * 60 * 1000;
const DIRECT_APNS_GATEWAY = "direct://apns";
const COALESCE_WINDOW_MS = 15_000;

const apnsJwtCache = new Map<string, { token: string; expiresAt: number }>();
const lastPushedByThread = new Map<string, number>();
let lastDesktopActivityAt = 0;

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

async function sendDirectApnsPush(
  device: MobilePushDevice,
  event: MobilePushEvent,
  config: ApnsDirectConfig,
): Promise<{ ok: boolean; status: number; stale?: boolean }> {
  const jwt = generateApnsJwt(config);
  const authority =
    device.sandbox === false
      ? "https://api.push.apple.com"
      : "https://api.sandbox.push.apple.com";
  const bodyStr = JSON.stringify(buildApnsNotificationPayload(event));

  return new Promise<{ ok: boolean; status: number; stale?: boolean }>((resolve) => {
    let settled = false;
    let client: http2.ClientHttp2Session | null = null;
    const finish = (result: { ok: boolean; status: number; stale?: boolean }) => {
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
      finish({ ok: false, status: 0 });
    }, PUSH_TIMEOUT_MS);
    timer.unref?.();

    try {
      client = http2.connect(authority);
      client.on("error", () => finish({ ok: false, status: 0 }));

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
        const isStale =
          statusCode === 410 ||
          (statusCode === 400 && responseBody.includes("BadDeviceToken"));
        finish({ ok: statusCode >= 200 && statusCode < 300, status: statusCode, stale: isStale });
      });
      req.on("error", () => finish({ ok: false, status: statusCode }));
      req.end(bodyStr);
    } catch {
      finish({ ok: false, status: 0 });
    }
  });
}

function writeDevices(devices: MobilePushDevice[], baseDir = DEFAULT_BASE_DIR): void {
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(getStorePath(baseDir), JSON.stringify(devices, null, 2), "utf8");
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
  const isTestMode =
    process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST);
  if (isTestMode && !opts?.fetchImpl) {
    return {
      ok: true,
      attempted: 0,
      delivered: 0,
      removedStale: 0,
      skipped: true,
    };
  }

  const baseDir = opts?.baseDir ?? DEFAULT_BASE_DIR;
  const fetchFn = opts?.fetchImpl ?? fetch;

  // Quiet-hours check: skip non-urgent "message" / "inbox" during quiet hours;
  // "approval" and "test" break through.
  if (event.kind === "message" || event.kind === "inbox") {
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
        };
      }
    }
  }

  // Suppress plain "message" pushes while user is actively using desktop
  if (event.kind === "message" && isDesktopRecentlyActive(60_000)) {
    return {
      ok: true,
      attempted: 0,
      delivered: 0,
      removedStale: 0,
      skipped: true,
    };
  }

  // Per-thread 15s coalescing throttle for "message" / "mention" (never throttle "approval" or "test")
  const nowMs = Date.now();
  const threadKey = typeof event.threadId === "string" ? event.threadId.trim() : "";
  if ((event.kind === "message" || event.kind === "mention") && threadKey) {
    const prevPushedAt = lastPushedByThread.get(threadKey);
    if (prevPushedAt !== undefined && nowMs - prevPushedAt < COALESCE_WINDOW_MS) {
      return {
        ok: true,
        attempted: 0,
        delivered: 0,
        removedStale: 0,
        skipped: true,
      };
    }
  }

  const devices = listMobilePushDevices(baseDir);
  if (devices.length === 0) {
    return { ok: true, attempted: 0, delivered: 0, removedStale: 0 };
  }

  if ((event.kind === "message" || event.kind === "mention") && threadKey) {
    lastPushedByThread.set(threadKey, nowMs);
  }

  const apnsConfig = loadApnsDirectConfig(baseDir);
  const apnsDirectReady = Boolean(apnsConfig && fs.existsSync(apnsConfig.keyPath));

  let attempted = 0;
  let delivered = 0;
  let removedStale = 0;
  const staleDeviceIds = new Set<string>();
  const pushedAtByDevice = new Map<string, number>();

  await Promise.all(
    devices.map(async (device) => {
      attempted += 1;
      const isLocalLoopback = device.gatewayUrl.startsWith("http://127.0.0.1");
      const isDirectApns = device.gatewayUrl.toLowerCase() === DIRECT_APNS_GATEWAY;

      if (!opts?.fetchImpl && !isLocalLoopback && isDirectApns) {
        if (!apnsDirectReady || !apnsConfig) return;
        try {
          const directRes = await sendDirectApnsPush(device, event, apnsConfig);
          if (directRes.stale) {
            staleDeviceIds.add(device.deviceId);
            removedStale += 1;
          } else if (directRes.ok) {
            delivered += 1;
            pushedAtByDevice.set(device.deviceId, Date.now());
          }
        } catch {
          // Ignore individual APNs failures / timeouts
        }
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
      timer.unref?.();

      const endpoint = `${device.gatewayUrl.replace(/\/+$/, "")}/v1/push`;
      // Strict zero-plaintext privacy contract: ONLY pushToken, kind, and optional threadId
      const wirePayload: {
        pushToken: string;
        kind: MobilePushEvent["kind"];
        threadId?: string;
      } = {
        pushToken: device.pushToken,
        kind: event.kind,
        ...(event.threadId !== undefined ? { threadId: event.threadId } : {}),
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
        } else if (res.ok) {
          delivered += 1;
          pushedAtByDevice.set(device.deviceId, Date.now());
        }
      } catch {
        // Ignore individual gateway failures / timeouts
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  if (staleDeviceIds.size > 0 || pushedAtByDevice.size > 0) {
    const latest = listMobilePushDevices(baseDir);
    const updated: MobilePushDevice[] = [];
    for (const d of latest) {
      if (staleDeviceIds.has(d.deviceId)) continue;
      const pushedAt = pushedAtByDevice.get(d.deviceId);
      updated.push(pushedAt !== undefined ? { ...d, lastPushedAt: pushedAt } : d);
    }
    writeDevices(updated, baseDir);
  }

  return { ok: true, attempted, delivered, removedStale };
}
