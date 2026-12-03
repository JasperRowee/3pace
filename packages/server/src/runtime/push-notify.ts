import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
  gatewayUrl: string;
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

function getStorePath(baseDir = DEFAULT_BASE_DIR): string {
  return path.join(baseDir, STORE_FILENAME);
}

function writeDevices(devices: MobilePushDevice[], baseDir = DEFAULT_BASE_DIR): void {
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(getStorePath(baseDir), JSON.stringify(devices, null, 2), "utf8");
}

function validateGatewayUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Invalid gatewayUrl: must be a non-empty URL");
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
    throw new Error("Invalid gatewayUrl: must use https:// or http://127.0.0.1");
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
  const gatewayUrl = validateGatewayUrl(typeof payload.gatewayUrl === "string" ? payload.gatewayUrl : "");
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
  const devices = listMobilePushDevices(baseDir);
  if (devices.length === 0) {
    return { ok: true, attempted: 0, delivered: 0, removedStale: 0 };
  }

  let attempted = 0;
  let delivered = 0;
  let removedStale = 0;
  const staleDeviceIds = new Set<string>();
  const pushedAtByDevice = new Map<string, number>();

  await Promise.all(
    devices.map(async (device) => {
      attempted += 1;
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
