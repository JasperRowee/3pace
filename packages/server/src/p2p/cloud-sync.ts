import crypto from "node:crypto";
import type { CloudSyncConfig, CloudSyncShareGrant } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";

export const CLOUD_SYNC_CONFIG_KV_KEY = "cloud_sync_config";
export const CLOUD_SYNC_E2EE_KEY_KV_KEY = "cloud_sync_e2ee_key";
export const CLOUD_SYNC_CURSORS_KV_KEY = "cloud_sync_cursors";
export const CLOUD_SYNC_SHARE_META_KV_KEY = "cloud_sync_share_meta";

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
    projectId?: string | null;
    groupId?: string | null;
    summary: string;
    updatedAt: number;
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

function buildPayloadForNamespace(
  store: ThreePaceStore,
  namespace: string,
  now: number,
): CloudSyncEnvelopePayload {
  const snap = store.getSnapshot();
  const senderId = snap.me.irohNodeId || snap.me.id || "local";

  const [scope, scopeId] = namespace.split(":", 2);
  let allowedThreadIds: Set<string> | null = null;
  let allowedDocFilter: ((doc: { projectId?: string | null; groupId?: string | null }) => boolean) | null = null;

  if (scope === "group" && scopeId) {
    const group = snap.groups.find((g) => g.id === scopeId);
    allowedThreadIds = new Set(group?.threadId ? [group.threadId] : []);
    allowedDocFilter = (d) => d.groupId === scopeId;
  } else if (scope === "friend" && scopeId) {
    const friend = snap.friends.find((f) => f.id === scopeId);
    allowedThreadIds = new Set(friend?.dmThreadId ? [friend.dmThreadId] : []);
    allowedDocFilter = () => false;
  } else if (scope === "project" && scopeId) {
    const projectThreadIds = snap.groups.filter((g) => g.projectId === scopeId).map((g) => g.threadId);
    allowedThreadIds = new Set(projectThreadIds);
    allowedDocFilter = (d) => d.projectId === scopeId;
  }

  const allMessages: CloudSyncEnvelopePayload["messages"] = [];
  for (const [threadId, msgs] of Object.entries(snap.messagesByThread ?? {})) {
    if (allowedThreadIds && !allowedThreadIds.has(threadId)) continue;
    for (const msg of msgs) {
      allMessages.push({
        id: msg.id,
        threadId: msg.threadId,
        role: msg.role,
        senderName: msg.senderName,
        text: msg.text,
        createdAt: msg.createdAt,
      });
    }
  }
  allMessages.sort((a, b) => b.createdAt - a.createdAt);
  const recentMessages = allMessages.slice(0, 50).reverse();

  const docs = (snap.docs ?? [])
    .filter((d) => (allowedDocFilter ? allowedDocFilter(d) : true))
    .slice(0, 30)
    .map((d) => ({
      id: d.id,
      title: d.title,
      projectId: d.projectId ?? null,
      groupId: d.groupId ?? null,
      summary: (d.content ?? "").slice(0, 500),
      updatedAt: d.updatedAt,
    }));

  return {
    version: 1,
    namespace,
    senderId,
    syncedAt: now,
    messages: recentMessages,
    docs,
  };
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
  let pushedCount = 0;
  let pulledCount = 0;

  try {
    for (const namespace of namespaces) {
      const payload = buildPayloadForNamespace(store, namespace, now);
      let envelopeBody: Record<string, unknown>;

      if (config.e2eeEnabled !== false) {
        const nsKey = getCloudSyncNamespaceKey(store, namespace);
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

      const prevCursor = cursors[namespace] ?? { lastPulledSeq: 0, lastSyncedAt: 0 };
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
      const nsKey = getCloudSyncNamespaceKey(store, namespace);
      let maxSeq = prevCursor.lastPulledSeq;

      for (const env of pulled) {
        if (typeof env.seq === "number" && env.seq > maxSeq) {
          maxSeq = env.seq;
        }
        try {
          decryptCloudPayload(env, nsKey);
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
        lastPushedSeq: typeof pushData.seq === "number" ? pushData.seq : prevCursor.lastPushedSeq,
        lastSyncedAt: now,
      };
    }

    store.setKv(CLOUD_SYNC_CURSORS_KV_KEY, cursors);
    config.lastSyncedAt = now;
    config.lastError = null;
    store.setKv(CLOUD_SYNC_CONFIG_KV_KEY, config);
    store.broadcast({ type: "snapshot_updated", reason: "cloud_sync_completed", at: now });

    return {
      ok: true,
      pushedCount,
      pulledCount,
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
      lastSyncedAt: config.lastSyncedAt ?? null,
      error: message,
    };
  }
}
