import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { mergeBoardReplicas, mergeIncomingBoard, type CloudSyncConfig, type CloudSyncShareGrant, type DocItem, type Message } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";

export const CLOUD_SYNC_CONFIG_KV_KEY = "cloud_sync_config";
export const CLOUD_SYNC_E2EE_KEY_KV_KEY = "cloud_sync_e2ee_key";
export const CLOUD_SYNC_CURSORS_KV_KEY = "cloud_sync_cursors";
export const CLOUD_SYNC_PUSH_CURSOR_KV_KEY = "cloud_sync_push_cursor";
export const CLOUD_SYNC_SHARE_META_KV_KEY = "cloud_sync_share_meta";
export const CLOUD_SYNC_INTERVAL_MS = 45_000;

export type PublicCloudSyncConfig = CloudSyncConfig & {
  hasAdminSecret: boolean;
};

export interface EncryptedCloudPayload {
  ciphertext: string;
  iv: string;
  tag: string;
  encrypted: true;
}

export interface CloudSyncEnvelopePayload {
  version: 1;
  namespace: string;
  senderId: string;
  syncedAt: number;
  messages: Array<{
    id: string;
    threadId: string;
    role: string;
    senderName?: string;
    text: string;
    createdAt: number;
  }>;
  docs: Array<{
    id: string;
    title: string;
    kind?: DocItem["kind"];
    projectId?: string | null;
    groupId?: string | null;
    visibility?: DocItem["visibility"];
    grants?: DocItem["grants"];
    summary: string;
    content?: string;
    sheets?: DocItem["sheets"];
    boardNodes?: DocItem["boardNodes"];
    /** Track 4 · board delete records (element id → version at deletion) */
    boardTombstones?: DocItem["boardTombstones"];
    slides?: DocItem["slides"];
    updatedAt: number;
  }>;
  attachments?: Array<{
    name?: string;
    filename?: string;
    blobHash?: string;
    hash?: string;
    sizeBytes?: number;
    encrypted?: boolean;
  }>;
}

export interface CloudSyncServerStats {
  usedBytes: number;
  maxTotalStorageBytes: number;
  maxBlobBytes: number;
  rateLimitPerMinute?: number;
  blobTtlDays?: number;
  activeTokens: number;
  envelopeCount: number;
  blobCount: number;
}

export interface CloudSyncTestResponse {
  ok: boolean;
  reachable: boolean;
  latencyMs?: number;
  health?: Record<string, unknown>;
  stats?: CloudSyncServerStats;
  error?: string;
}

export interface CloudSyncSyncNowResponse {
  ok: boolean;
  pushedCount: number;
  pulledCount: number;
  uploadedBlobsCount?: number;
  mergedCount?: number;
  lastSyncedAt: number | null;
  namespacesSynced?: string[];
  error?: string;
}

interface ShareMetaRecord {
  tokenId?: string;
  remoteIssued: boolean;
}

interface NamespaceCursorState {
  lastPulledSeq: number;
  lastPushedSeq?: number;
  lastSyncedAt: number;
}

interface NamespacePushCursorState {
  lastMessageCreatedAt: number;
  pushedMessageIds: string[];
  docUpdatedAtById: Record<string, number>;
  uploadedAttachments: Record<string, { blobHash: string; sizeBytes: number; encrypted: boolean }>;
}

const VALID_TARGET_KINDS = new Set<CloudSyncShareGrant["targetKind"]>(["friend", "group", "project"]);

export function createDefaultCloudSyncConfig(): CloudSyncConfig {
  return {
    enabled: false,
    cloudUrl: "",
    syncMyAll: true,
    syncAttachments: false,
    maxAttachmentMb: 20,
    e2eeEnabled: true,
    shares: [],
    lastSyncedAt: null,
    lastError: null,
  };
}

export function maskCloudAdminSecret(secret?: string | null): string {
  const s = (secret ?? "").trim();
  if (!s) return "";
  if (s.length <= 6) return "••••••";
  return `${s.slice(0, 2)}••••${s.slice(-2)}`;
}

function isMaskedPlaceholder(value: string): boolean {
  return value.includes("••••");
}

function normalizeCloudUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function getRawCloudSyncConfig(store: ThreePaceStore): CloudSyncConfig {
  const defaults = createDefaultCloudSyncConfig();
  const stored = store.getKv<Partial<CloudSyncConfig>>(CLOUD_SYNC_CONFIG_KV_KEY);
  if (!stored || typeof stored !== "object") {
    return defaults;
  }
  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : defaults.enabled,
    cloudUrl: typeof stored.cloudUrl === "string" ? normalizeCloudUrl(stored.cloudUrl) : defaults.cloudUrl,
    ...(typeof stored.adminSecret === "string" && stored.adminSecret.trim()
      ? { adminSecret: stored.adminSecret.trim() }
      : {}),
    syncMyAll: typeof stored.syncMyAll === "boolean" ? stored.syncMyAll : defaults.syncMyAll,
    syncAttachments: typeof stored.syncAttachments === "boolean" ? stored.syncAttachments : defaults.syncAttachments,
    maxAttachmentMb:
      typeof stored.maxAttachmentMb === "number" && Number.isFinite(stored.maxAttachmentMb) && stored.maxAttachmentMb > 0
        ? Math.min(500, Math.max(1, Math.round(stored.maxAttachmentMb)))
        : defaults.maxAttachmentMb,
    e2eeEnabled: typeof stored.e2eeEnabled === "boolean" ? stored.e2eeEnabled : defaults.e2eeEnabled,
    shares: Array.isArray(stored.shares) ? stored.shares : [],
    lastSyncedAt: typeof stored.lastSyncedAt === "number" ? stored.lastSyncedAt : null,
    lastError: typeof stored.lastError === "string" ? stored.lastError : null,
  };
}

export function sanitizeCloudSyncConfig(raw: CloudSyncConfig): PublicCloudSyncConfig {
  const hasAdminSecret = Boolean(raw.adminSecret && raw.adminSecret.trim().length > 0);
  return {
    enabled: raw.enabled,
    cloudUrl: raw.cloudUrl,
    adminSecret: hasAdminSecret ? maskCloudAdminSecret(raw.adminSecret) : "",
    hasAdminSecret,
    syncMyAll: raw.syncMyAll,
    syncAttachments: raw.syncAttachments,
    maxAttachmentMb: raw.maxAttachmentMb,
    e2eeEnabled: raw.e2eeEnabled,
    shares: raw.shares.map((s) => ({ ...s })),
    lastSyncedAt: raw.lastSyncedAt ?? null,
    lastError: raw.lastError ?? null,
  };
}

export function getPublicCloudSyncConfig(store: ThreePaceStore): PublicCloudSyncConfig {
  return sanitizeCloudSyncConfig(getRawCloudSyncConfig(store));
}

export function updateCloudSyncConfig(
  store: ThreePaceStore,
  patch: Omit<Partial<CloudSyncConfig>, "adminSecret"> & { adminSecret?: string | null },
): PublicCloudSyncConfig {
  const current = getRawCloudSyncConfig(store);
  const next: CloudSyncConfig = {
    ...current,
    ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
    ...(typeof patch.cloudUrl === "string" ? { cloudUrl: normalizeCloudUrl(patch.cloudUrl) } : {}),
    ...(typeof patch.syncMyAll === "boolean" ? { syncMyAll: patch.syncMyAll } : {}),
    ...(typeof patch.syncAttachments === "boolean" ? { syncAttachments: patch.syncAttachments } : {}),
    ...(typeof patch.maxAttachmentMb === "number" && Number.isFinite(patch.maxAttachmentMb) && patch.maxAttachmentMb > 0
      ? { maxAttachmentMb: Math.min(500, Math.max(1, Math.round(patch.maxAttachmentMb))) }
      : {}),
    ...(typeof patch.e2eeEnabled === "boolean" ? { e2eeEnabled: patch.e2eeEnabled } : {}),
  };

  if ("adminSecret" in patch) {
    if (patch.adminSecret === null || patch.adminSecret === "") {
      delete next.adminSecret;
    } else if (typeof patch.adminSecret === "string") {
      const trimmed = patch.adminSecret.trim();
      if (!trimmed) {
        delete next.adminSecret;
      } else if (!isMaskedPlaceholder(trimmed)) {
        next.adminSecret = trimmed;
      }
      // If masked placeholder was echoed back from UI, preserve existing secret
    }
  }

  store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, next);
  store.broadcast({ type: "snapshot_updated", reason: "cloud_sync_config_updated", at: Date.now() });
  return sanitizeCloudSyncConfig(next);
}

/**
 * Persistent 32-byte master key stored locally in SQLite kv_state.
 * Never transmitted to the cloud relay.
 */
export function getOrCreateCloudSyncMasterKey(store: ThreePaceStore): Buffer {
  const existing = store.getKv<string>(CLOUD_SYNC_E2EE_KEY_KV_KEY);
  if (typeof existing === "string" && existing.trim()) {
    const buf = Buffer.from(existing.trim(), "base64");
    if (buf.length === 32) {
      return buf;
    }
  }
  const created = crypto.randomBytes(32);
  store.setKv(CLOUD_SYNC_E2EE_KEY_KV_KEY, created.toString("base64"));
  return created;
}

/**
 * Derive a deterministic 32-byte AES-256-GCM key for a specific sync namespace using HKDF-SHA256.
 */
export function getCloudSyncNamespaceKey(store: ThreePaceStore, namespace = "owner:self"): Buffer {
  const master = getOrCreateCloudSyncMasterKey(store);
  const derived = crypto.hkdfSync(
    "sha256",
    master,
    Buffer.from("3pace-cloud-sync-v1", "utf8"),
    Buffer.from(namespace, "utf8"),
    32,
  );
  return Buffer.from(derived);
}

/**
 * Encrypt any JSON-serializable payload (or string) with real AES-256-GCM.
 */
export function encryptCloudPayload(payload: unknown, key: Buffer): EncryptedCloudPayload {
  if (key.length !== 32) {
    throw new Error(`AES-256-GCM requires a 32-byte key (received ${key.length} bytes)`);
  }
  const plaintext = typeof payload === "string" ? payload : JSON.stringify(payload);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    encrypted: true,
  };
}

/**
 * Decrypt an AES-256-GCM cloud envelope payload back to its original object or string.
 */
export function decryptCloudPayload<T = unknown>(
  envelope: { ciphertext: string; iv?: string; tag?: string; encrypted?: boolean },
  key: Buffer,
): T {
  if (envelope.encrypted === false) {
    try {
      return JSON.parse(envelope.ciphertext) as T;
    } catch {
      return envelope.ciphertext as unknown as T;
    }
  }
  if (key.length !== 32) {
    throw new Error(`AES-256-GCM requires a 32-byte key (received ${key.length} bytes)`);
  }
  const iv = Buffer.from(envelope.iv ?? "", "base64");
  const tag = Buffer.from(envelope.tag ?? "", "base64");
  const ciphertext = Buffer.from(envelope.ciphertext, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  try {
    return JSON.parse(decrypted) as T;
  } catch {
    return decrypted as unknown as T;
  }
}

/**
 * Encrypt raw binary attachment bytes with AES-256-GCM.
 * Wire format: [12-byte IV][16-byte Auth Tag][Ciphertext].
 */
export function encryptCloudBlob(plain: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) {
    throw new Error(`AES-256-GCM requires a 32-byte key (received ${key.length} bytes)`);
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

/**
 * Decrypt a binary attachment blob produced by `encryptCloudBlob`.
 */
export function decryptCloudBlob(wire: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) {
    throw new Error(`AES-256-GCM requires a 32-byte key (received ${key.length} bytes)`);
  }
  if (wire.length < 28) {
    throw new Error("Invalid encrypted cloud blob: payload too short");
  }
  const iv = wire.subarray(0, 12);
  const tag = wire.subarray(12, 28);
  const ciphertext = wire.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export async function uploadCloudBlob(
  cloudUrl: string,
  authToken: string,
  namespace: string,
  plainBytes: Buffer,
  key: Buffer | null,
): Promise<{ hash: string; sizeBytes: number; encrypted: boolean }> {
  const encrypted = key !== null;
  const wireBytes = key ? encryptCloudBlob(plainBytes, key) : plainBytes;
  const hash = crypto.createHash("sha256").update(wireBytes).digest("hex");
  const res = await fetch(`${normalizeCloudUrl(cloudUrl)}/v1/blobs/${hash}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${authToken}`,
      "X-Namespace": namespace,
      "Content-Type": "application/octet-stream",
    },
    body: new Uint8Array(wireBytes),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error ? `附件上传失败: ${data.error}` : `附件上传失败 HTTP ${res.status}`);
  }
  return { hash, sizeBytes: wireBytes.length, encrypted };
}

export async function downloadCloudBlob(
  cloudUrl: string,
  authToken: string,
  namespace: string,
  hash: string,
  key: Buffer | null,
): Promise<Buffer> {
  const url = `${normalizeCloudUrl(cloudUrl)}/v1/blobs/${encodeURIComponent(hash)}?namespace=${encodeURIComponent(namespace)}`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${authToken}`,
      "X-Namespace": namespace,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`附件下载失败 HTTP ${res.status}`);
  }
  const wireBytes = Buffer.from(await res.arrayBuffer());
  const actualHash = crypto.createHash("sha256").update(wireBytes).digest("hex");
  if (actualHash !== hash.toLowerCase()) {
    throw new Error("附件校验失败: SHA-256 不匹配");
  }
  return key ? decryptCloudBlob(wireBytes, key) : wireBytes;
}

export async function testCloudSyncConnection(
  store: ThreePaceStore,
  override?: { cloudUrl?: string; adminSecret?: string },
): Promise<CloudSyncTestResponse> {
  const saved = getRawCloudSyncConfig(store);
  const cloudUrl = normalizeCloudUrl(override?.cloudUrl?.trim() ? override.cloudUrl : saved.cloudUrl);
  const rawOverrideSecret = override?.adminSecret?.trim() ?? "";
  const adminSecret =
    rawOverrideSecret && !isMaskedPlaceholder(rawOverrideSecret)
      ? rawOverrideSecret
      : (saved.adminSecret ?? "");

  if (!cloudUrl || !isValidHttpUrl(cloudUrl)) {
    return { ok: false, reachable: false, error: "请先填写有效的云端同步 URL (http:// 或 https://)" };
  }

  const startedAt = Date.now();
  try {
    const healthRes = await fetch(`${cloudUrl}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(5000),
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const healthJson = (await healthRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!healthRes.ok || !healthJson?.ok) {
      return {
        ok: false,
        reachable: false,
        latencyMs,
        error: `健康检查失败 (HTTP ${healthRes.status})`,
      };
    }

    if (!adminSecret) {
      return {
        ok: true,
        reachable: true,
        latencyMs,
        health: healthJson,
      };
    }

    const statsRes = await fetch(`${cloudUrl}/v1/stats`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${adminSecret}`,
      },
      signal: AbortSignal.timeout(5000),
    });
    const statsJson = (await statsRes.json().catch(() => null)) as (CloudSyncServerStats & { ok?: boolean; error?: string }) | null;
    if (!statsRes.ok || !statsJson?.ok) {
      return {
        ok: false,
        reachable: true,
        latencyMs,
        health: healthJson,
        error: statsJson?.error ? `鉴权或统计接口失败: ${statsJson.error}` : `统计接口返回 HTTP ${statsRes.status}`,
      };
    }

    return {
      ok: true,
      reachable: true,
      latencyMs,
      health: healthJson,
      stats: {
        usedBytes: statsJson.usedBytes ?? 0,
        maxTotalStorageBytes: statsJson.maxTotalStorageBytes ?? 0,
        maxBlobBytes: statsJson.maxBlobBytes ?? 0,
        rateLimitPerMinute: statsJson.rateLimitPerMinute,
        blobTtlDays: statsJson.blobTtlDays,
        activeTokens: statsJson.activeTokens ?? 0,
        envelopeCount: statsJson.envelopeCount ?? 0,
        blobCount: statsJson.blobCount ?? 0,
      },
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    return {
      ok: false,
      reachable: false,
      latencyMs,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function createCloudSyncShare(
  store: ThreePaceStore,
  input: {
    targetKind: CloudSyncShareGrant["targetKind"];
    targetId: string;
    targetName?: string;
  },
): Promise<{
  ok: boolean;
  status?: number;
  grant?: CloudSyncShareGrant;
  remoteIssued?: boolean;
  config?: PublicCloudSyncConfig;
  error?: string;
}> {
  const targetKind = input.targetKind;
  const targetId = String(input.targetId ?? "").trim();
  const targetName = String(input.targetName ?? "").trim() || targetId;

  if (!VALID_TARGET_KINDS.has(targetKind) || !targetId) {
    return { ok: false, status: 400, error: "targetKind (friend|group|project) 和 targetId 必填" };
  }

  const config = getRawCloudSyncConfig(store);
  let issuedToken = "";
  let tokenId: string | undefined;
  let remoteIssued = false;

  if (config.cloudUrl && isValidHttpUrl(config.cloudUrl) && config.adminSecret) {
    try {
      const res = await fetch(`${config.cloudUrl}/v1/tokens/issue`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.adminSecret}`,
        },
        body: JSON.stringify({
          scope: targetKind,
          scopeId: targetId,
          label: targetName,
        }),
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; token?: string; tokenId?: string; error?: string }
        | null;
      if (res.ok && data?.ok && typeof data.token === "string" && data.token.trim()) {
        issuedToken = data.token.trim();
        tokenId = typeof data.tokenId === "string" ? data.tokenId : undefined;
        remoteIssued = true;
      }
    } catch {
      // Offline fallback below
    }
  }

  if (!issuedToken) {
    issuedToken = `tpsync_pending_${crypto.randomBytes(18).toString("base64url")}`;
  }

  const grant: CloudSyncShareGrant = {
    id: `csg_${crypto.randomBytes(6).toString("hex")}`,
    targetKind,
    targetId,
    targetName,
    issuedToken,
    revoked: false,
    createdAt: Date.now(),
  };

  config.shares = [grant, ...config.shares];
  store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, config);

  const shareMeta = store.getKv<Record<string, ShareMetaRecord>>(CLOUD_SYNC_SHARE_META_KV_KEY) ?? {};
  shareMeta[grant.id] = { tokenId, remoteIssued };
  store.setKv(CLOUD_SYNC_SHARE_META_KV_KEY, shareMeta);

  store.broadcast({ type: "snapshot_updated", reason: "cloud_sync_share_created", at: Date.now() });

  return {
    ok: true,
    grant,
    remoteIssued,
    config: sanitizeCloudSyncConfig(config),
  };
}

export async function revokeCloudSyncShare(
  store: ThreePaceStore,
  grantId: string,
): Promise<{
  ok: boolean;
  status?: number;
  revokedRemote?: boolean;
  config?: PublicCloudSyncConfig;
  error?: string;
}> {
  const id = grantId.trim();
  const config = getRawCloudSyncConfig(store);
  const target = config.shares.find((s) => s.id === id);
  if (!target) {
    return { ok: false, status: 404, error: "share_not_found" };
  }

  const shareMeta = store.getKv<Record<string, ShareMetaRecord>>(CLOUD_SYNC_SHARE_META_KV_KEY) ?? {};
  const meta = shareMeta[id];
  let revokedRemote = false;

  if (config.cloudUrl && isValidHttpUrl(config.cloudUrl) && config.adminSecret) {
    try {
      const res = await fetch(`${config.cloudUrl}/v1/tokens/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.adminSecret}`,
        },
        body: JSON.stringify({
          ...(meta?.tokenId ? { tokenId: meta.tokenId } : {}),
          token: target.issuedToken,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        revokedRemote = true;
      }
    } catch {
      // Proceed with local revocation even if cloud relay is temporarily unreachable
    }
  }

  target.revoked = true;
  store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, config);
  store.broadcast({ type: "snapshot_updated", reason: "cloud_sync_share_revoked", at: Date.now() });

  return {
    ok: true,
    revokedRemote,
    config: sanitizeCloudSyncConfig(config),
  };
}

function getEmptyPushCursor(): NamespacePushCursorState {
  return {
    lastMessageCreatedAt: 0,
    pushedMessageIds: [],
    docUpdatedAtById: {},
    uploadedAttachments: {},
  };
}

function loadDeletedDocTombstones(dataDir: string): Record<string, number> {
  const filePath = path.join(dataDir, "deleted-docs.json");
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [docId, ts] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof docId === "string" && docId.trim() && typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
        out[docId.trim()] = ts;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function buildIncrementalPayloadForNamespace(
  store: ThreePaceStore,
  namespace: string,
  now: number,
  pushCursor: NamespacePushCursorState,
): {
  payload: CloudSyncEnvelopePayload;
  nextMessagesCursor: { lastMessageCreatedAt: number; pushedMessageIds: string[] };
  nextDocUpdatedAt: Record<string, number>;
} {
  const snap = store.getSnapshotReadOnly();
  const senderId = snap.me.irohNodeId || snap.me.id || "local";

  const [scope, scopeId] = namespace.split(":", 2);
  let allowedThreadIds: Set<string> | null = null;
  let allowedDocFilter: ((doc: DocItem) => boolean) | null = null;

  if (scope === "group" && scopeId) {
    const group = snap.groups.find((g) => g.id === scopeId);
    allowedThreadIds = new Set(group?.threadId ? [group.threadId] : []);
    allowedDocFilter = (d) =>
      (d.visibility !== "private" && d.groupId === scopeId) ||
      (Array.isArray(d.grants) &&
        d.grants.some((g) => (g.targetKind as string) === "group" && g.targetId === scopeId));
  } else if (scope === "friend" && scopeId) {
    const friend = snap.friends.find((f) => f.id === scopeId);
    allowedThreadIds = new Set(friend?.dmThreadId ? [friend.dmThreadId] : []);
    const friendNodeRaw = (friend?.irohNodeId ?? "").replace(/^iroh:\/\//i, "").split(/[?#]/)[0]?.trim() ?? "";
    allowedDocFilter = (d) =>
      Array.isArray(d.grants) &&
      d.grants.some((g) => {
        if (g.targetKind !== "friend" || !g.targetId) return false;
        if (g.targetId === scopeId) return true;
        if (friendNodeRaw) {
          const grantRaw = g.targetId.replace(/^iroh:\/\//i, "").split(/[?#]/)[0]?.trim() ?? "";
          if (grantRaw && grantRaw === friendNodeRaw) return true;
        }
        return false;
      });
  } else if (scope === "project" && scopeId) {
    const projectThreadIds = snap.groups.filter((g) => g.projectId === scopeId).map((g) => g.threadId);
    allowedThreadIds = new Set(projectThreadIds);
    allowedDocFilter = (d) =>
      (d.visibility !== "private" && d.projectId === scopeId && !d.groupId) ||
      (Array.isArray(d.grants) &&
        d.grants.some((g) => g.targetKind === "project" && g.targetId === scopeId));
  }

  const alreadyPushedIds = new Set(pushCursor.pushedMessageIds ?? []);
  const allNewMessages: CloudSyncEnvelopePayload["messages"] = [];
  for (const [threadId, msgs] of Object.entries(snap.messagesByThread ?? {})) {
    if (allowedThreadIds && !allowedThreadIds.has(threadId)) continue;
    for (const msg of msgs) {
      if (alreadyPushedIds.has(msg.id)) continue;
      if (pushCursor.lastMessageCreatedAt > 0 && msg.createdAt < pushCursor.lastMessageCreatedAt) continue;
      allNewMessages.push({
        id: msg.id,
        threadId: msg.threadId,
        role: msg.role,
        senderName: msg.senderName,
        text: msg.text,
        createdAt: msg.createdAt,
      });
    }
  }
  allNewMessages.sort((a, b) => a.createdAt - b.createdAt);
  const incrementalMessages = allNewMessages.slice(-100);

  let nextLastMsgAt = pushCursor.lastMessageCreatedAt;
  const nextPushedIds = [...(pushCursor.pushedMessageIds ?? [])];
  for (const msg of incrementalMessages) {
    if (msg.createdAt > nextLastMsgAt) {
      nextLastMsgAt = msg.createdAt;
    }
    if (!alreadyPushedIds.has(msg.id)) {
      alreadyPushedIds.add(msg.id);
      nextPushedIds.push(msg.id);
    }
  }
  const cappedPushedIds = nextPushedIds.slice(-500);

  const nextDocUpdatedAt: Record<string, number> = { ...(pushCursor.docUpdatedAtById ?? {}) };
  const incrementalDocs: CloudSyncEnvelopePayload["docs"] = [];
  for (const d of snap.docs ?? []) {
    if (allowedDocFilter && !allowedDocFilter(d)) continue;
    const prevUpdatedAt = nextDocUpdatedAt[d.id] ?? -1;
    if (d.updatedAt <= prevUpdatedAt) continue;
    incrementalDocs.push({
      id: d.id,
      title: d.title,
      kind: d.kind,
      projectId: d.projectId ?? null,
      groupId: d.groupId ?? null,
      visibility: d.visibility,
      grants: Array.isArray(d.grants) ? structuredClone(d.grants) : [],
      summary: (d.content ?? "").slice(0, 500),
      content: d.content ?? "",
      ...(Array.isArray(d.sheets) ? { sheets: structuredClone(d.sheets) } : {}),
      ...(Array.isArray(d.boardNodes) ? { boardNodes: structuredClone(d.boardNodes) } : {}),
      ...(d.kind === "board" ? { boardTombstones: structuredClone(d.boardTombstones ?? {}) } : {}),
      ...(Array.isArray(d.slides) ? { slides: structuredClone(d.slides) } : {}),
      updatedAt: d.updatedAt,
    });
    nextDocUpdatedAt[d.id] = d.updatedAt;
    if (incrementalDocs.length >= 50) break;
  }

  return {
    payload: {
      version: 1,
      namespace,
      senderId,
      syncedAt: now,
      messages: incrementalMessages,
      docs: incrementalDocs,
    },
    nextMessagesCursor: {
      lastMessageCreatedAt: nextLastMsgAt,
      pushedMessageIds: cappedPushedIds,
    },
    nextDocUpdatedAt,
  };
}

export function mergeRemoteEnvelopesIntoStore(
  store: ThreePaceStore,
  decodedEnvelopes: CloudSyncEnvelopePayload[],
  pushCursors: Record<string, NamespacePushCursorState>,
): number {
  if (decodedEnvelopes.length === 0) return 0;

  const tombstones = loadDeletedDocTombstones(store.dataDir);
  const currentSnap = store.getSnapshotReadOnly();
  const existingDocsById = new Map<string, DocItem>();
  for (const d of currentSnap.docs ?? []) {
    existingDocsById.set(d.id, d);
  }
  const existingMsgIdsByThread = new Map<string, Set<string>>();
  for (const [tid, list] of Object.entries(currentSnap.messagesByThread ?? {})) {
    existingMsgIdsByThread.set(tid, new Set(list.map((m) => m.id)));
  }

  const docsToUpsert = new Map<
    string,
    {
      id: string;
      title: string;
      kind?: DocItem["kind"];
      projectId: string | null;
      groupId: string | null;
      visibility?: DocItem["visibility"];
      grants?: DocItem["grants"];
      content: string;
      sheets?: DocItem["sheets"];
      boardNodes?: DocItem["boardNodes"];
      slides?: DocItem["slides"];
      updatedAt: number;
      senderId: string;
      namespace: string;
    }
  >();
  const messagesToInsert: Array<{
    id: string;
    threadId: string;
    role: "user" | "bot" | "system";
    senderName?: string;
    text: string;
    createdAt: number;
    namespace: string;
  }> = [];
  const pendingMsgIds = new Set<string>();
  // Track 4 · tombstone-aware board snapshots: merged per element whatever their doc-level updatedAt
  const boardsIn = new Map<string, { boardNodes: NonNullable<DocItem["boardNodes"]>; boardTombstones: NonNullable<DocItem["boardTombstones"]>; updatedAt: number }>();

  for (const env of decodedEnvelopes) {
    if (!env || typeof env !== "object" || env.version !== 1) continue;
    const ns = typeof env.namespace === "string" ? env.namespace : "owner:self";

    if (Array.isArray(env.docs)) {
      for (const rd of env.docs) {
        if (!rd || typeof rd.id !== "string" || !rd.id.trim()) continue;
        const remoteUpdatedAt = typeof rd.updatedAt === "number" && Number.isFinite(rd.updatedAt) ? rd.updatedAt : 0;
        const tombstoneAt = tombstones[rd.id];
        if (typeof tombstoneAt === "number" && Number.isFinite(tombstoneAt) && remoteUpdatedAt <= tombstoneAt) {
          continue;
        }
        const existing = existingDocsById.get(rd.id);
        const boardAware =
          (rd.kind ?? existing?.kind) === "board" &&
          Array.isArray(rd.boardNodes) &&
          Boolean(rd.boardTombstones) &&
          typeof rd.boardTombstones === "object" &&
          !Array.isArray(rd.boardTombstones);
        if (boardAware) {
          const prev = boardsIn.get(rd.id);
          const incoming = { boardNodes: rd.boardNodes!, boardTombstones: rd.boardTombstones! };
          const merged = prev ? mergeBoardReplicas(prev, incoming) : mergeBoardReplicas({}, incoming);
          boardsIn.set(rd.id, { ...merged, updatedAt: Math.max(prev?.updatedAt ?? 0, remoteUpdatedAt) });
        }
        if (existing && existing.updatedAt >= remoteUpdatedAt) continue;
        const staged = docsToUpsert.get(rd.id);
        if (staged && staged.updatedAt >= remoteUpdatedAt) continue;
        const validKind: DocItem["kind"] | undefined =
          rd.kind === "doc" ||
          rd.kind === "sheet" ||
          rd.kind === "board" ||
          rd.kind === "slide" ||
          rd.kind === "code" ||
          rd.kind === "pdf_template" ||
          rd.kind === "design" ||
          rd.kind === "media"
            ? rd.kind
            : undefined;
        const validVisibility: DocItem["visibility"] | undefined =
          rd.visibility === "private" || rd.visibility === "shared" ? rd.visibility : undefined;
        docsToUpsert.set(rd.id, {
          id: rd.id,
          title: typeof rd.title === "string" && rd.title.trim() ? rd.title : existing?.title ?? "Untitled",
          kind: validKind ?? existing?.kind,
          projectId: rd.projectId !== undefined ? rd.projectId : (existing?.projectId ?? null),
          groupId: rd.groupId !== undefined ? rd.groupId : (existing?.groupId ?? null),
          visibility: validVisibility ?? existing?.visibility,
          grants: Array.isArray(rd.grants) ? structuredClone(rd.grants) : existing?.grants,
          content: typeof rd.content === "string" ? rd.content : typeof rd.summary === "string" ? rd.summary : "",
          sheets: Array.isArray(rd.sheets) ? structuredClone(rd.sheets) : existing?.sheets,
          boardNodes: Array.isArray(rd.boardNodes) ? structuredClone(rd.boardNodes) : existing?.boardNodes,
          slides: Array.isArray(rd.slides) ? structuredClone(rd.slides) : existing?.slides,
          updatedAt: remoteUpdatedAt || Date.now(),
          senderId: env.senderId || "cloud-sync",
          namespace: ns,
        });
      }
    }

    if (Array.isArray(env.messages)) {
      for (const rm of env.messages) {
        if (!rm || typeof rm.id !== "string" || !rm.id.trim() || typeof rm.threadId !== "string" || !rm.threadId.trim()) {
          continue;
        }
        const existingSet = existingMsgIdsByThread.get(rm.threadId);
        if (existingSet?.has(rm.id) || pendingMsgIds.has(rm.id)) continue;
        pendingMsgIds.add(rm.id);
        const role: "user" | "bot" | "system" =
          rm.role === "bot" || rm.role === "system" ? rm.role : "user";
        messagesToInsert.push({
          id: rm.id,
          threadId: rm.threadId,
          role,
          senderName: typeof rm.senderName === "string" ? rm.senderName : "Cloud Sync",
          text: typeof rm.text === "string" ? rm.text : "",
          createdAt: typeof rm.createdAt === "number" && Number.isFinite(rm.createdAt) ? rm.createdAt : Date.now(),
          namespace: ns,
        });
      }
    }
  }

  const totalToMerge = docsToUpsert.size + messagesToInsert.length + boardsIn.size;
  if (totalToMerge === 0) return 0;

  store.mutate("cloud_sync_remote_merge", (snap) => {
    for (const item of docsToUpsert.values()) {
      const idx = snap.docs.findIndex((d) => d.id === item.id);
      if (idx >= 0) {
        const existing = snap.docs[idx]!;
        if (item.updatedAt > existing.updatedAt) {
          snap.docs[idx] = {
            ...existing,
            title: item.title,
            ...(item.kind ? { kind: item.kind } : {}),
            content: item.content,
            projectId: item.projectId,
            groupId: item.groupId,
            ...(item.visibility ? { visibility: item.visibility } : {}),
            ...(Array.isArray(item.grants) ? { grants: structuredClone(item.grants) } : {}),
            ...(Array.isArray(item.sheets) ? { sheets: structuredClone(item.sheets) } : {}),
            ...(Array.isArray(item.boardNodes) && existing.kind !== "board" ? { boardNodes: structuredClone(item.boardNodes) } : {}),
            // Track 4 · legacy (no delete records) board senders: element merge by snapshot time
            ...(existing.kind === "board" && !boardsIn.has(item.id) ? (mergeIncomingBoard(existing, item) ?? {}) : {}),
            ...(Array.isArray(item.slides) ? { slides: structuredClone(item.slides) } : {}),
            updatedAt: item.updatedAt,
          };
        }
      } else {
        const newDoc: DocItem = {
          id: item.id,
          title: item.title,
          kind: item.kind ?? "doc",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          projectId: item.projectId,
          groupId: item.groupId,
          visibility: item.visibility ?? "private",
          grants: Array.isArray(item.grants) ? structuredClone(item.grants) : [],
          content: item.content,
          ...(Array.isArray(item.sheets) ? { sheets: structuredClone(item.sheets) } : {}),
          ...(Array.isArray(item.boardNodes) ? { boardNodes: structuredClone(item.boardNodes) } : {}),
          ...(Array.isArray(item.slides) ? { slides: structuredClone(item.slides) } : {}),
          createdBy: "person",
          createdAt: item.updatedAt,
          updatedAt: item.updatedAt,
        };
        snap.docs.push(newDoc);
      }

      const nsCursor = pushCursors[item.namespace] ?? getEmptyPushCursor();
      nsCursor.docUpdatedAtById[item.id] = Math.max(nsCursor.docUpdatedAtById[item.id] ?? 0, item.updatedAt);
      pushCursors[item.namespace] = nsCursor;
    }

    // Track 4 · board element merge with delete records (order-independent; never gated by the doc clock)
    for (const [docId, inc] of boardsIn) {
      const idx = snap.docs.findIndex((d) => d.id === docId);
      const doc = idx >= 0 ? snap.docs[idx]! : null;
      if (!doc || doc.kind !== "board") continue;
      const merged = mergeIncomingBoard(doc, inc);
      if (!merged) continue;
      snap.docs[idx] = { ...doc, boardNodes: merged.boardNodes, boardTombstones: merged.boardTombstones, updatedAt: Math.max(doc.updatedAt, inc.updatedAt) };
    }

    const touchedThreads = new Set<string>();
    for (const msg of messagesToInsert) {
      const list = snap.messagesByThread[msg.threadId] ?? [];
      if (!list.some((m) => m.id === msg.id)) {
        const newMsg: Message = {
          id: msg.id,
          threadId: msg.threadId,
          role: msg.role,
          senderName: msg.senderName,
          kind: "text",
          text: msg.text,
          createdAt: msg.createdAt,
        };
        list.push(newMsg);
        snap.messagesByThread[msg.threadId] = list;
        touchedThreads.add(msg.threadId);
      }

      const nsCursor = pushCursors[msg.namespace] ?? getEmptyPushCursor();
      if (!nsCursor.pushedMessageIds.includes(msg.id)) {
        nsCursor.pushedMessageIds = [...nsCursor.pushedMessageIds, msg.id].slice(-500);
      }
      if (msg.createdAt > nsCursor.lastMessageCreatedAt) {
        nsCursor.lastMessageCreatedAt = msg.createdAt;
      }
      pushCursors[msg.namespace] = nsCursor;
    }

    for (const tid of touchedThreads) {
      snap.messagesByThread[tid]?.sort((a, b) => a.createdAt - b.createdAt);
    }
  });

  return totalToMerge;
}

export async function runCloudSyncNow(store: ThreePaceStore): Promise<CloudSyncSyncNowResponse> {
  const config = getRawCloudSyncConfig(store);
  const now = Date.now();

  if (!config.cloudUrl || !isValidHttpUrl(config.cloudUrl)) {
    const error = "未配置有效的云端同步地址";
    config.lastError = error;
    store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, config);
    return { ok: false, pushedCount: 0, pulledCount: 0, lastSyncedAt: config.lastSyncedAt ?? null, error };
  }
  if (!config.adminSecret) {
    const error = "未配置管理员密钥 (Admin Secret)";
    config.lastError = error;
    store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, config);
    return { ok: false, pushedCount: 0, pulledCount: 0, lastSyncedAt: config.lastSyncedAt ?? null, error };
  }

  const namespaces: string[] = [];
  if (config.syncMyAll !== false) {
    namespaces.push("owner:self");
  }
  for (const share of config.shares) {
    if (share.revoked) continue;
    const ns = `${share.targetKind}:${share.targetId}`;
    if (!namespaces.includes(ns)) {
      namespaces.push(ns);
    }
  }
  if (namespaces.length === 0) {
    namespaces.push("owner:self");
  }

  const cursors = store.getKv<Record<string, NamespaceCursorState>>(CLOUD_SYNC_CURSORS_KV_KEY) ?? {};
  const pushCursors = store.getKv<Record<string, NamespacePushCursorState>>(CLOUD_SYNC_PUSH_CURSOR_KV_KEY) ?? {};
  let pushedCount = 0;
  let pulledCount = 0;
  let uploadedBlobsCount = 0;
  let mergedCount = 0;

  try {
    const decodedRemoteEnvelopes: CloudSyncEnvelopePayload[] = [];

    for (const namespace of namespaces) {
      const nsPushCursor = pushCursors[namespace] ?? getEmptyPushCursor();
      const { payload, nextMessagesCursor, nextDocUpdatedAt } = buildIncrementalPayloadForNamespace(
        store,
        namespace,
        now,
        nsPushCursor,
      );

      const nsKey = getCloudSyncNamespaceKey(store, namespace);
      const uploadedAttachments: NonNullable<CloudSyncEnvelopePayload["attachments"]> = [];
      const nextUploadedAttachments = { ...(nsPushCursor.uploadedAttachments ?? {}) };

      // Optional attachment blob sync (strictly bounded by maxAttachmentMb)
      if (config.syncAttachments === true && namespace === "owner:self") {
        const attDir = path.join(store.dataDir, "attachments");
        const maxBytes = Math.max(1, config.maxAttachmentMb || 20) * 1024 * 1024;
        if (fs.existsSync(attDir)) {
          const entries = fs.readdirSync(attDir);
          for (const filename of entries) {
            const fullPath = path.join(attDir, filename);
            let stat: fs.Stats;
            try {
              stat = fs.statSync(fullPath);
            } catch {
              continue;
            }
            if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) continue;
            const fileSig = `${filename}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
            if (nextUploadedAttachments[fileSig]) continue;

            const plainBuf = fs.readFileSync(fullPath);
            const blobKey = config.e2eeEnabled !== false ? nsKey : null;
            const uploaded = await uploadCloudBlob(config.cloudUrl, config.adminSecret, namespace, plainBuf, blobKey);
            nextUploadedAttachments[fileSig] = {
              blobHash: uploaded.hash,
              sizeBytes: uploaded.sizeBytes,
              encrypted: uploaded.encrypted,
            };
            uploadedAttachments.push({
              name: filename,
              blobHash: uploaded.hash,
              sizeBytes: uploaded.sizeBytes,
              encrypted: uploaded.encrypted,
            });
            uploadedBlobsCount += 1;
          }
        }
      }

      if (uploadedAttachments.length > 0) {
        payload.attachments = uploadedAttachments;
      }

      const prevCursor = cursors[namespace] ?? { lastPulledSeq: 0, lastSyncedAt: 0 };
      let nextPushedSeq = prevCursor.lastPushedSeq;

      const hasDeltaToPush =
        payload.messages.length > 0 || payload.docs.length > 0 || uploadedAttachments.length > 0;

      if (hasDeltaToPush) {
        let envelopeBody: Record<string, unknown>;
        if (config.e2eeEnabled !== false) {
          const enc = encryptCloudPayload(payload, nsKey);
          envelopeBody = {
            namespace,
            senderId: payload.senderId,
            kind: "sync_snapshot",
            ciphertext: enc.ciphertext,
            iv: enc.iv,
            tag: enc.tag,
            encrypted: true,
          };
        } else {
          envelopeBody = {
            namespace,
            senderId: payload.senderId,
            kind: "sync_snapshot",
            ciphertext: JSON.stringify(payload),
            iv: "",
            tag: "",
            encrypted: false,
          };
        }

        const pushRes = await fetch(`${config.cloudUrl}/v1/envelopes`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.adminSecret}`,
          },
          body: JSON.stringify(envelopeBody),
          signal: AbortSignal.timeout(10_000),
        });
        const pushData = (await pushRes.json().catch(() => null)) as { ok?: boolean; seq?: number; error?: string } | null;
        if (!pushRes.ok || !pushData?.ok) {
          throw new Error(pushData?.error ? `推送失败 (${namespace}): ${pushData.error}` : `推送失败 HTTP ${pushRes.status}`);
        }
        pushedCount += 1;
        if (typeof pushData.seq === "number") {
          nextPushedSeq = pushData.seq;
        }

        // Advance push cursor only after push succeeded
        pushCursors[namespace] = {
          lastMessageCreatedAt: nextMessagesCursor.lastMessageCreatedAt,
          pushedMessageIds: nextMessagesCursor.pushedMessageIds,
          docUpdatedAtById: nextDocUpdatedAt,
          uploadedAttachments: nextUploadedAttachments,
        };
      }

      const pullUrl = `${config.cloudUrl}/v1/envelopes?namespace=${encodeURIComponent(namespace)}&sinceSeq=${prevCursor.lastPulledSeq}&limit=200`;
      const pullRes = await fetch(pullUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${config.adminSecret}`,
        },
        signal: AbortSignal.timeout(10_000),
      });
      const pullData = (await pullRes.json().catch(() => null)) as {
        ok?: boolean;
        latestSeq?: number;
        envelopes?: Array<{ seq: number; ciphertext: string; iv?: string; tag?: string; encrypted?: boolean }>;
        error?: string;
      } | null;

      if (!pullRes.ok || !pullData?.ok) {
        throw new Error(pullData?.error ? `拉取失败 (${namespace}): ${pullData.error}` : `拉取失败 HTTP ${pullRes.status}`);
      }

      const pulled = Array.isArray(pullData.envelopes) ? pullData.envelopes : [];
      let maxSeq = prevCursor.lastPulledSeq;

      for (const env of pulled) {
        if (typeof env.seq === "number" && env.seq > maxSeq) {
          maxSeq = env.seq;
        }
        try {
          const decoded = decryptCloudPayload<CloudSyncEnvelopePayload>(env, nsKey);
          if (decoded && typeof decoded === "object" && decoded.version === 1) {
            decodedRemoteEnvelopes.push(decoded);
          }
        } catch {
          // Envelope may have been encrypted by another device key
        }
        pulledCount += 1;
      }

      if (typeof pullData.latestSeq === "number" && pullData.latestSeq > maxSeq) {
        maxSeq = pullData.latestSeq;
      }

      cursors[namespace] = {
        lastPulledSeq: maxSeq,
        lastPushedSeq: nextPushedSeq,
        lastSyncedAt: now,
      };
    }

    if (decodedRemoteEnvelopes.length > 0) {
      mergedCount = mergeRemoteEnvelopesIntoStore(store, decodedRemoteEnvelopes, pushCursors);

      // Complete 2-way attachment sync: pull missing blobs referenced by remote envelopes
      if (config.syncAttachments === true) {
        const attDir = path.join(store.dataDir, "attachments");
        const maxBytes = Math.max(1, config.maxAttachmentMb || 20) * 1024 * 1024;
        for (const env of decodedRemoteEnvelopes) {
          if (!Array.isArray(env.attachments) || env.attachments.length === 0) continue;
          const envNs = typeof env.namespace === "string" && env.namespace.trim() ? env.namespace.trim() : "owner:self";
          const envNsKey = getCloudSyncNamespaceKey(store, envNs);
          for (const att of env.attachments) {
            if (!att || typeof att !== "object") continue;
            const rawName = typeof att.filename === "string" && att.filename.trim()
              ? att.filename.trim()
              : typeof att.name === "string"
                ? att.name.trim()
                : "";
            const blobHash = typeof att.hash === "string" && att.hash.trim()
              ? att.hash.trim()
              : typeof att.blobHash === "string"
                ? att.blobHash.trim()
                : "";
            if (!rawName || !blobHash) continue;
            const safeFilename = path.basename(rawName);
            if (!safeFilename || safeFilename === "." || safeFilename === ".." || safeFilename.includes("\0")) {
              continue;
            }
            if (typeof att.sizeBytes === "number" && att.sizeBytes > maxBytes) continue;
            const targetPath = path.join(attDir, safeFilename);
            if (fs.existsSync(targetPath)) continue;
            try {
              const blobKey = att.encrypted !== false && config.e2eeEnabled !== false ? envNsKey : null;
              const plainBuf = await downloadCloudBlob(
                config.cloudUrl,
                config.adminSecret,
                envNs,
                blobHash,
                blobKey,
              );
              if (plainBuf.length > maxBytes) continue;
              fs.mkdirSync(attDir, { recursive: true });
              fs.writeFileSync(targetPath, plainBuf);
              const stat = fs.statSync(targetPath);
              const fileSig = `${safeFilename}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
              const nsCursor = pushCursors[envNs] ?? getEmptyPushCursor();
              nsCursor.uploadedAttachments[fileSig] = {
                blobHash,
                sizeBytes: plainBuf.length,
                encrypted: Boolean(blobKey),
              };
              pushCursors[envNs] = nsCursor;
            } catch {
              // Best-effort restore; missing/expired blob does not fail the entire sync pass
            }
          }
        }
      }
    }

    store.setKv(CLOUD_SYNC_CURSORS_KV_KEY, cursors);
    store.setKv(CLOUD_SYNC_PUSH_CURSOR_KV_KEY, pushCursors);
    config.lastSyncedAt = now;
    config.lastError = null;
    store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, config);
    if (mergedCount > 0 || pushedCount > 0 || pulledCount > 0) {
      store.broadcast({ type: "snapshot_updated", reason: "cloud_sync_completed", at: now });
    }

    return {
      ok: true,
      pushedCount,
      pulledCount,
      uploadedBlobsCount,
      mergedCount,
      lastSyncedAt: now,
      namespacesSynced: namespaces,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    config.lastError = message;
    store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, config);
    store.broadcast({ type: "snapshot_updated", reason: "cloud_sync_failed", at: Date.now() });
    return {
      ok: false,
      pushedCount,
      pulledCount,
      uploadedBlobsCount,
      mergedCount,
      lastSyncedAt: config.lastSyncedAt ?? null,
      error: message,
    };
  }
}

// ─── Cloud Sync 2.0 Background Automatic Incremental Sync Loop ────────────────

interface CloudSyncLoopController {
  timer: ReturnType<typeof setInterval>;
  inFlight: boolean;
}

const activeSyncLoops = new Map<ThreePaceStore, CloudSyncLoopController>();

export function startCloudSyncLoop(store: ThreePaceStore, intervalMs = CLOUD_SYNC_INTERVAL_MS): boolean {
  if (process.env.THREE_PACE_DISABLE_AUTO_RESUME === "1") {
    return false;
  }
  if (activeSyncLoops.has(store)) {
    return true;
  }

  const controller: CloudSyncLoopController = {
    inFlight: false,
    timer: setInterval(() => {
      if (controller.inFlight) return;
      const cfg = getRawCloudSyncConfig(store);
      if (!cfg.enabled || !cfg.cloudUrl || !isValidHttpUrl(cfg.cloudUrl) || !cfg.adminSecret) {
        return;
      }
      controller.inFlight = true;
      void runCloudSyncNow(store)
        .catch(() => {
          // Errors are already persisted to config.lastError by runCloudSyncNow
        })
        .finally(() => {
          controller.inFlight = false;
        });
    }, Math.max(1_000, intervalMs)),
  };
  controller.timer.unref?.();
  activeSyncLoops.set(store, controller);
  return true;
}

export function stopCloudSyncLoop(store?: ThreePaceStore): void {
  if (store) {
    const controller = activeSyncLoops.get(store);
    if (controller) {
      clearInterval(controller.timer);
      activeSyncLoops.delete(store);
    }
    return;
  }
  for (const [s, controller] of activeSyncLoops.entries()) {
    clearInterval(controller.timer);
    activeSyncLoops.delete(s);
  }
}
