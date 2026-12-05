import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot, CloudSyncConfig, CloudSyncShareGrant, Group } from "@3pace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CloudSyncServerInstance, createCloudSyncServer } from "../../../cloud-sync/src/server.mjs";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  type CloudSyncEnvelopePayload,
  type CloudSyncSyncNowResponse,
  type CloudSyncTestResponse,
  type PublicCloudSyncConfig,
  decryptCloudPayload,
  encryptCloudPayload,
  getCloudSyncNamespaceKey,
} from "../p2p/cloud-sync.ts";

async function api<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

describe("3pace v0.3.0 Wave 3A — Optional Self-Hosted Cloud Sync & E2EE", () => {
  let serverDataDir: string;
  let cloudDataDir: string;
  let srv: RunningThreePaceServer;
  let cloud: CloudSyncServerInstance;
  let cloudBaseUrl: string;
  let groupId: string;
  let threadId: string;

  const ADMIN_SECRET = "wave3-super-secret-admin-key-2026";
  const prevTestMode = process.env.THREE_PACE_TEST_MODE;
  const prevDisableAutoResume = process.env.THREE_PACE_DISABLE_AUTO_RESUME;

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";

    serverDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wave3-srv-"));
    cloudDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wave3-cloud-"));

    // Spin up real standalone zero-dependency cloud-sync server with strict test guardrails
    cloud = createCloudSyncServer({
      dataDir: cloudDataDir,
      adminSecret: ADMIN_SECRET,
      maxBlobBytes: 1024,
      maxTotalStorageBytes: 2500,
      rateLimitPerMinute: 60,
      blobTtlDays: 30,
    });
    const bound = await cloud.start(0, "127.0.0.1");
    cloudBaseUrl = bound.baseUrl;

    // Spin up real 3pace local server
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: serverDataDir });

    const botRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "SyncBot", title: "云端同步助手", engine: "claude", model: "claude-opus-4-6" }),
    });
    const grpRes = await api<{ ok: boolean; group: Group }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({
        name: "Cloud Sync Lab",
        memberBotIds: [botRes.body.bot.id],
      }),
    });
    groupId = grpRes.body.group.id;
    threadId = grpRes.body.group.threadId;
  });

  afterAll(async () => {
    await srv.close();
    await cloud.close();
    fs.rmSync(serverDataDir, { recursive: true, force: true });
    fs.rmSync(cloudDataDir, { recursive: true, force: true });
    if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    if (prevDisableAutoResume === undefined) delete process.env.THREE_PACE_DISABLE_AUTO_RESUME;
    else process.env.THREE_PACE_DISABLE_AUTO_RESUME = prevDisableAutoResume;
  });

  it("1. Health check, config persistence with secret masking, bootstrap snapshot, and live /api/cloud-sync/test stats", async () => {
    // Direct cloud server /health
    const health = await api<{ ok: boolean; service: string; version: string; uptimeSec: number }>(
      cloudBaseUrl,
      "/health",
    );
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.service).toBe("3pace-cloud-sync");
    expect(health.body.version).toBe("0.3.0");
    expect(typeof health.body.uptimeSec).toBe("number");

    // Default config when unset
    const initialCfg = await api<{ ok: boolean; config: PublicCloudSyncConfig }>(
      srv.baseUrl,
      "/api/cloud-sync/config",
    );
    expect(initialCfg.status).toBe(200);
    expect(initialCfg.body.config.enabled).toBe(false);
    expect(initialCfg.body.config.e2eeEnabled).toBe(true);
    expect(initialCfg.body.config.hasAdminSecret).toBe(false);

    // Save config pointing to the live cloud-sync server
    const saved = await api<{ ok: boolean; config: PublicCloudSyncConfig }>(
      srv.baseUrl,
      "/api/cloud-sync/config",
      {
        method: "POST",
        body: JSON.stringify({
          enabled: true,
          cloudUrl: `${cloudBaseUrl}/`,
          adminSecret: ADMIN_SECRET,
          syncMyAll: true,
          syncAttachments: false,
          maxAttachmentMb: 12,
          e2eeEnabled: true,
        } satisfies Partial<CloudSyncConfig>),
      },
    );
    expect(saved.status).toBe(200);
    expect(saved.body.ok).toBe(true);
    expect(saved.body.config.cloudUrl).toBe(cloudBaseUrl);
    expect(saved.body.config.hasAdminSecret).toBe(true);
    // Raw secret must never leak back in API responses
    expect(saved.body.config.adminSecret).not.toBe(ADMIN_SECRET);
    expect(saved.body.config.adminSecret).toContain("••••");

    // Updating another field while omitting adminSecret preserves stored secret
    const patched = await api<{ ok: boolean; config: PublicCloudSyncConfig }>(
      srv.baseUrl,
      "/api/cloud-sync/config",
      {
        method: "POST",
        body: JSON.stringify({ maxAttachmentMb: 15 }),
      },
    );
    expect(patched.body.config.maxAttachmentMb).toBe(15);
    expect(patched.body.config.hasAdminSecret).toBe(true);

    // Bootstrap snapshot exposes masked cloudSync config
    const boot = await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap");
    expect(boot.status).toBe(200);
    expect(boot.body.cloudSync?.enabled).toBe(true);
    expect(boot.body.cloudSync?.cloudUrl).toBe(cloudBaseUrl);
    expect(boot.body.cloudSync?.adminSecret).not.toBe(ADMIN_SECRET);

    // Live connection test returns latency & real server guardrail stats
    const testRes = await api<CloudSyncTestResponse>(srv.baseUrl, "/api/cloud-sync/test", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(testRes.status).toBe(200);
    expect(testRes.body.ok).toBe(true);
    expect(testRes.body.reachable).toBe(true);
    expect(typeof testRes.body.latencyMs).toBe("number");
    expect(testRes.body.stats?.maxBlobBytes).toBe(1024);
    expect(testRes.body.stats?.maxTotalStorageBytes).toBe(2500);
    expect(testRes.body.stats?.activeTokens).toBe(0);
  });

  it("2. Real AES-256-GCM E2EE sync pushes opaque ciphertext and decrypts back to exact original payload", async () => {
    const SECRET_PLAINTEXT = "TOP_SECRET_ALPHA_WIRE_TRANSFER_998123";

    // Seed a real message into the group thread
    srv.store.mutate("wave3_seed_secret_msg", (snap) => {
      const list = snap.messagesByThread[threadId] ?? [];
      list.push({
        id: "msg_wave3_secret_1",
        threadId,
        role: "user",
        senderName: "Sen",
        kind: "text",
        text: SECRET_PLAINTEXT,
        createdAt: Date.now(),
      });
      snap.messagesByThread[threadId] = list;
    });

    // Trigger real cloud sync
    const syncRes = await api<CloudSyncSyncNowResponse>(srv.baseUrl, "/api/cloud-sync/sync-now", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.ok).toBe(true);
    expect(syncRes.body.pushedCount).toBeGreaterThanOrEqual(1);
    expect(syncRes.body.pulledCount).toBeGreaterThanOrEqual(1);
    expect(typeof syncRes.body.lastSyncedAt).toBe("number");

    // Fetch raw envelopes directly from cloud server
    const rawEnvRes = await fetch(`${cloudBaseUrl}/v1/envelopes?namespace=owner:self&sinceSeq=0`, {
      headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
    });
    expect(rawEnvRes.status).toBe(200);
    const rawEnvData = (await rawEnvRes.json()) as {
      ok: boolean;
      envelopes: Array<{ seq: number; id: string; ciphertext: string; iv: string; tag: string; encrypted: boolean }>;
      latestSeq: number;
    };
    expect(rawEnvData.ok).toBe(true);
    expect(rawEnvData.envelopes.length).toBeGreaterThanOrEqual(1);

    const latestEnvelope = rawEnvData.envelopes[rawEnvData.envelopes.length - 1]!;
    expect(latestEnvelope.encrypted).toBe(true);
    expect(latestEnvelope.iv.length).toBeGreaterThan(8);
    expect(latestEnvelope.tag.length).toBeGreaterThan(8);

    // Confirm neither the HTTP response nor the raw file stored on disk contains the plaintext
    const serializedHttp = JSON.stringify(rawEnvData);
    expect(serializedHttp).not.toContain(SECRET_PLAINTEXT);

    const diskEnvelopeFiles = fs.readdirSync(path.join(cloudDataDir, "envelopes"));
    expect(diskEnvelopeFiles.length).toBeGreaterThan(0);
    for (const file of diskEnvelopeFiles) {
      const diskRaw = fs.readFileSync(path.join(cloudDataDir, "envelopes", file), "utf8");
      expect(diskRaw).not.toContain(SECRET_PLAINTEXT);
    }

    // Decrypt using the local derived AES-256-GCM key and confirm exact match
    const nsKey = getCloudSyncNamespaceKey(srv.store, "owner:self");
    const decrypted = decryptCloudPayload<CloudSyncEnvelopePayload>(latestEnvelope, nsKey);
    expect(decrypted.namespace).toBe("owner:self");
    expect(decrypted.messages.some((m) => m.id === "msg_wave3_secret_1" && m.text === SECRET_PLAINTEXT)).toBe(true);

    // Direct helper roundtrip check & wrong-key rejection
    const testKey = crypto.randomBytes(32);
    const wrongKey = crypto.randomBytes(32);
    const enc = encryptCloudPayload({ secret: "hello-gcm", n: 42 }, testKey);
    expect(enc.ciphertext).not.toContain("hello-gcm");
    expect(decryptCloudPayload<{ secret: string; n: number }>(enc, testKey)).toEqual({ secret: "hello-gcm", n: 42 });
    expect(() => decryptCloudPayload(enc, wrongKey)).toThrow();
  });

  it("3. Scoped share issuance isolates namespace (403 on others) and DELETE revokes immediately (401 token_revoked)", async () => {
    const shareRes = await api<{
      ok: boolean;
      grant: CloudSyncShareGrant;
      remoteIssued: boolean;
      config: PublicCloudSyncConfig;
    }>(srv.baseUrl, "/api/cloud-sync/share", {
      method: "POST",
      body: JSON.stringify({
        targetKind: "group",
        targetId: groupId,
        targetName: "Cloud Sync Lab",
      }),
    });
    expect(shareRes.status).toBe(200);
    expect(shareRes.body.ok).toBe(true);
    expect(shareRes.body.remoteIssued).toBe(true);
    expect(shareRes.body.grant.issuedToken.startsWith("tpsync_")).toBe(true);

    const scopedToken = shareRes.body.grant.issuedToken;
    const allowedNs = `group:${groupId}`;

    // Authorized namespace write + read succeeds
    const pushAllowed = await fetch(`${cloudBaseUrl}/v1/envelopes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${scopedToken}`,
      },
      body: JSON.stringify({
        namespace: allowedNs,
        senderId: "peer_a",
        kind: "chat_msg",
        ciphertext: "opaque-group-ciphertext",
        iv: "aXY=",
        tag: "dGFn",
        encrypted: true,
      }),
    });
    expect(pushAllowed.status).toBe(200);

    const readAllowed = await fetch(`${cloudBaseUrl}/v1/envelopes?namespace=${encodeURIComponent(allowedNs)}&sinceSeq=0`, {
      headers: { Authorization: `Bearer ${scopedToken}` },
    });
    expect(readAllowed.status).toBe(200);
    const readAllowedJson = (await readAllowed.json()) as { ok: boolean; envelopes: unknown[] };
    expect(readAllowedJson.envelopes.length).toBe(1);

    // Unauthorized namespaces must return HTTP 403
    for (const forbiddenNs of ["owner:self", "group:grp_other_secret", "project:proj_999"]) {
      const forbiddenGet = await fetch(
        `${cloudBaseUrl}/v1/envelopes?namespace=${encodeURIComponent(forbiddenNs)}`,
        { headers: { Authorization: `Bearer ${scopedToken}` } },
      );
      expect(forbiddenGet.status).toBe(403);

      const forbiddenPost = await fetch(`${cloudBaseUrl}/v1/envelopes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${scopedToken}`,
        },
        body: JSON.stringify({
          namespace: forbiddenNs,
          senderId: "peer_a",
          kind: "chat_msg",
          ciphertext: "should-not-write",
          iv: "",
          tag: "",
          encrypted: true,
        }),
      });
      expect(forbiddenPost.status).toBe(403);
    }

    // Scoped token cannot access admin stats (HTTP 403)
    const adminForbidden = await fetch(`${cloudBaseUrl}/v1/stats`, {
      headers: { Authorization: `Bearer ${scopedToken}` },
    });
    expect(adminForbidden.status).toBe(403);

    // Revoke share via local server DELETE endpoint
    const revokeRes = await api<{ ok: boolean; revokedRemote: boolean; config: PublicCloudSyncConfig }>(
      srv.baseUrl,
      `/api/cloud-sync/share/${encodeURIComponent(shareRes.body.grant.id)}`,
      { method: "DELETE" },
    );
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.ok).toBe(true);
    expect(revokeRes.body.revokedRemote).toBe(true);
    const revokedGrant = revokeRes.body.config.shares.find((s) => s.id === shareRes.body.grant.id);
    expect(revokedGrant?.revoked).toBe(true);

    // Subsequent request with the revoked token IMMEDIATELY fails with HTTP 401 token_revoked
    const afterRevoke = await fetch(
      `${cloudBaseUrl}/v1/envelopes?namespace=${encodeURIComponent(allowedNs)}&sinceSeq=0`,
      { headers: { Authorization: `Bearer ${scopedToken}` } },
    );
    expect(afterRevoke.status).toBe(401);
    const afterRevokeBody = (await afterRevoke.json()) as { error: string };
    expect(afterRevokeBody.error).toBe("token_revoked");
  });

  it("4. Hard cost-protection guardrails enforce MAX_BLOB_BYTES (413), MAX_TOTAL_STORAGE_BYTES (507), and RATE_LIMIT_PER_MINUTE (429)", async () => {
    // 4a. Uploading > 1024-byte blob returns HTTP 413 blob_too_large
    const oversizedPayload = crypto.randomBytes(1200);
    const oversizedHash = crypto.createHash("sha256").update(oversizedPayload).digest("hex");
    const putTooLarge = await fetch(`${cloudBaseUrl}/v1/blobs/${oversizedHash}?namespace=owner:self`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/octet-stream",
      },
      body: oversizedPayload,
    });
    expect(putTooLarge.status).toBe(413);
    const tooLargeBody = (await putTooLarge.json()) as { error: string; maxBytes: number };
    expect(tooLargeBody.error).toBe("blob_too_large");
    expect(tooLargeBody.maxBytes).toBe(1024);

    // 4b. Valid <= 1024-byte blob uploads and downloads cleanly
    const chunk1 = crypto.randomBytes(800);
    const hash1 = crypto.createHash("sha256").update(chunk1).digest("hex");
    const putOk = await fetch(`${cloudBaseUrl}/v1/blobs/${hash1}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/octet-stream",
        "X-Namespace": "owner:self",
      },
      body: chunk1,
    });
    expect(putOk.status).toBe(200);

    const getOk = await fetch(`${cloudBaseUrl}/v1/blobs/${hash1}?namespace=owner:self`, {
      headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
    });
    expect(getOk.status).toBe(200);
    const downloaded = Buffer.from(await getOk.arrayBuffer());
    expect(downloaded.equals(chunk1)).toBe(true);

    // 4c. Uploading blobs past 2500-byte total quota returns HTTP 507 storage_quota_exceeded
    let hitQuota507 = false;
    let lastBody: { error?: string; usedBytes?: number; maxBytes?: number } = {};
    for (let i = 0; i < 5; i++) {
      const buf = crypto.randomBytes(900);
      const hash = crypto.createHash("sha256").update(buf).digest("hex");
      const res = await fetch(`${cloudBaseUrl}/v1/blobs/${hash}?namespace=owner:self`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/octet-stream",
        },
        body: buf,
      });
      if (res.status === 507) {
        hitQuota507 = true;
        lastBody = (await res.json()) as { error?: string; usedBytes?: number; maxBytes?: number };
        break;
      }
      expect(res.status).toBe(200);
    }
    expect(hitQuota507).toBe(true);
    expect(lastBody.error).toBe("storage_quota_exceeded");
    expect(lastBody.maxBytes).toBe(2500);
    expect(typeof lastBody.usedBytes).toBe("number");

    // 4d. Rate limit guardrail (429 rate_limit_exceeded) on a dedicated tiny-limit instance
    const rlDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wave3-rl-"));
    const rlCloud = createCloudSyncServer({
      dataDir: rlDir,
      adminSecret: "rl-secret",
      rateLimitPerMinute: 3,
      blobTtlDays: 1,
    });
    try {
      const { baseUrl: rlUrl } = await rlCloud.start(0, "127.0.0.1");
      for (let i = 0; i < 3; i++) {
        const okRes = await fetch(`${rlUrl}/v1/stats`, {
          headers: { Authorization: "Bearer rl-secret" },
        });
        expect(okRes.status).toBe(200);
      }
      const blocked = await fetch(`${rlUrl}/v1/stats`, {
        headers: { Authorization: "Bearer rl-secret" },
      });
      expect(blocked.status).toBe(429);
      const blockedJson = (await blocked.json()) as { error: string };
      expect(blockedJson.error).toBe("rate_limit_exceeded");

      // Also verify on-demand TTL sweep removes expired blobs
      const sweepResult = rlCloud.sweepExpired(Date.now() + 2 * 24 * 60 * 60 * 1000);
      expect(typeof sweepResult.removedBlobs).toBe("number");
    } finally {
      await rlCloud.close();
      fs.rmSync(rlDir, { recursive: true, force: true });
    }
  });

  it("5. Blob security hardening: SHA-256 hash verification (400), no overwrite, fail-closed GET (403), invalid_encoding (400)", async () => {
    const secDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wave3-sec-"));
    const secCloud = createCloudSyncServer({
      dataDir: secDir,
      adminSecret: "sec-admin-secret",
      maxBlobBytes: 4096,
      maxTotalStorageBytes: 64 * 1024,
      rateLimitPerMinute: 120,
      blobTtlDays: 30,
    });
    try {
      const { baseUrl: secUrl } = await secCloud.start(0, "127.0.0.1");

      // 5a. Invalid percent-encoding on blob hash returns 400 invalid_encoding
      const badEnc = await fetch(`${secUrl}/v1/blobs/%E0%A4%A`, {
        headers: { Authorization: "Bearer sec-admin-secret" },
      });
      expect(badEnc.status).toBe(400);
      const badEncJson = (await badEnc.json()) as { error: string };
      expect(badEncJson.error).toBe("invalid_encoding");

      // 5b. PUT with mismatched SHA-256 hash returns 400 hash_mismatch
      const realBytes = Buffer.from("authentic-encrypted-blob-payload", "utf8");
      const realHash = crypto.createHash("sha256").update(realBytes).digest("hex");
      const tamperedBytes = Buffer.from("tampered-malicious-blob-payload!", "utf8");

      const mismatchPut = await fetch(`${secUrl}/v1/blobs/${realHash}?namespace=owner:self`, {
        method: "PUT",
        headers: {
          Authorization: "Bearer sec-admin-secret",
          "Content-Type": "application/octet-stream",
        },
        body: tamperedBytes,
      });
      expect(mismatchPut.status).toBe(400);
      const mismatchJson = (await mismatchPut.json()) as { error: string };
      expect(mismatchJson.error).toBe("hash_mismatch");
      expect(fs.existsSync(path.join(secDir, "blobs", realHash))).toBe(false);

      // 5c. Valid PUT stores blob cleanly, and a mismatched PUT afterwards cannot overwrite it
      const validPut = await fetch(`${secUrl}/v1/blobs/${realHash}?namespace=owner:self`, {
        method: "PUT",
        headers: {
          Authorization: "Bearer sec-admin-secret",
          "Content-Type": "application/octet-stream",
        },
        body: realBytes,
      });
      expect(validPut.status).toBe(200);

      const overwriteAttempt = await fetch(`${secUrl}/v1/blobs/${realHash}?namespace=owner:self`, {
        method: "PUT",
        headers: {
          Authorization: "Bearer sec-admin-secret",
          "Content-Type": "application/octet-stream",
        },
        body: tamperedBytes,
      });
      expect(overwriteAttempt.status).toBe(400);
      expect(fs.readFileSync(path.join(secDir, "blobs", realHash)).equals(realBytes)).toBe(true);

      // 5d. Fail-closed GET: scoped token cannot read an owner blob OR an orphan blob without metadata
      const issueRes = await fetch(`${secUrl}/v1/tokens/issue`, {
        method: "POST",
        headers: {
          Authorization: "Bearer sec-admin-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ scope: "group", scopeId: "grp_isolated_1" }),
      });
      expect(issueRes.status).toBe(200);
      const { token: scopedToken } = (await issueRes.json()) as { token: string };

      // Scoped token trying to read owner:self blob under its own namespace -> 403
      const crossNsGet = await fetch(`${secUrl}/v1/blobs/${realHash}?namespace=group:grp_isolated_1`, {
        headers: { Authorization: `Bearer ${scopedToken}` },
      });
      expect(crossNsGet.status).toBe(403);

      // Orphan blob on disk with NO entry in blobsMeta -> must fail CLOSED (403), NOT fail open!
      const orphanBytes = Buffer.from("orphan-blob-without-meta", "utf8");
      const orphanHash = crypto.createHash("sha256").update(orphanBytes).digest("hex");
      fs.writeFileSync(path.join(secDir, "blobs", orphanHash), orphanBytes);

      const orphanGet = await fetch(`${secUrl}/v1/blobs/${orphanHash}?namespace=group:grp_isolated_1`, {
        headers: { Authorization: `Bearer ${scopedToken}` },
      });
      expect(orphanGet.status).toBe(403);
      const orphanJson = (await orphanGet.json()) as { error: string };
      expect(orphanJson.error).toBe("namespace_forbidden");

      // Scoped token proving possession of exact bytes authorizes its namespace without overwriting disk file
      const provePut = await fetch(`${secUrl}/v1/blobs/${realHash}?namespace=group:grp_isolated_1`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${scopedToken}`,
          "Content-Type": "application/octet-stream",
        },
        body: realBytes,
      });
      expect(provePut.status).toBe(200);
      const afterProveGet = await fetch(`${secUrl}/v1/blobs/${realHash}?namespace=group:grp_isolated_1`, {
        headers: { Authorization: `Bearer ${scopedToken}` },
      });
      expect(afterProveGet.status).toBe(200);
      expect(Buffer.from(await afterProveGet.arrayBuffer()).equals(realBytes)).toBe(true);
    } finally {
      await secCloud.close();
      fs.rmSync(secDir, { recursive: true, force: true });
    }
  });
});
