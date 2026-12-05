import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EngineAccountStatus } from "@3pace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CloudSyncServerInstance, createCloudSyncServer } from "../../../cloud-sync/src/server.mjs";
import { resolveModelForTier, resolveTopModelsForTier, saveModelTierRouting } from "../ai/aa-sync.ts";
import { resolveBestAvailableAccountForModel } from "../ai/engines.ts";
import { getModelScopedLeftPct, parseClaudeOauthUsage } from "../ai/quota-live.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  type CloudSyncEnvelopePayload,
  type CloudSyncSyncNowResponse,
  downloadCloudBlob,
  encryptCloudPayload,
  getCloudSyncNamespaceKey,
  runCloudSyncNow,
  updateCloudSyncConfig,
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

async function waitForTerminalText(
  baseUrl: string,
  sessionId: string,
  needle: string,
  sinceSeq = 0,
  timeoutMs = 8000,
): Promise<{ combined: string; latestSeq: number }> {
  const deadline = Date.now() + timeoutMs;
  let seq = sinceSeq;
  let combined = "";
  while (Date.now() < deadline) {
    const res = await api<{
      ok: boolean;
      alive: boolean;
      chunks: Array<{ seq: number; data: string }>;
      latestSeq: number;
    }>(baseUrl, `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/output?sinceSeq=${seq}`);
    if (res.body.ok && Array.isArray(res.body.chunks)) {
      for (const c of res.body.chunks) {
        combined += c.data;
        if (c.seq > seq) seq = c.seq;
      }
      if (typeof res.body.latestSeq === "number" && res.body.latestSeq > seq) {
        seq = res.body.latestSeq;
      }
      if (combined.includes(needle)) {
        return { combined, latestSeq: seq };
      }
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  return { combined, latestSeq: seq };
}

describe("3pace v0.3.1 Wave A — Claude Fable Quota, Real PTY Sessions & Cloud Sync 2.0", () => {
  let serverDataDir: string;
  let cloudDataDir: string;
  let srv: RunningThreePaceServer;
  let cloud: CloudSyncServerInstance;
  let cloudBaseUrl: string;

  const ADMIN_SECRET = "v031-cloud-sync-secret-key";
  const prevTestMode = process.env.THREE_PACE_TEST_MODE;
  const prevDisableAutoResume = process.env.THREE_PACE_DISABLE_AUTO_RESUME;

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";

    serverDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v031-srv-"));
    cloudDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v031-cloud-"));

    cloud = createCloudSyncServer({
      dataDir: cloudDataDir,
      adminSecret: ADMIN_SECRET,
      maxBlobBytes: 1024 * 1024,
      maxTotalStorageBytes: 10 * 1024 * 1024,
      rateLimitPerMinute: 120,
      blobTtlDays: 30,
    });
    const bound = await cloud.start(0, "127.0.0.1");
    cloudBaseUrl = bound.baseUrl;

    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: serverDataDir });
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

  it("1. parseClaudeOauthUsage parses Anthropic limits[] (weekly_scoped Fable, deduped Sonnet, weekly_all fallback)", () => {
    const fableResetIso = "2026-12-12T00:00:00.000Z";
    const payload = {
      five_hour: { utilization: 12, resets_at: "2026-12-06T08:00:00.000Z" },
      seven_day: null,
      seven_day_sonnet: { utilization: 35, resets_at: "2026-12-12T00:00:00.000Z" },
      limits: [
        {
          kind: "weekly_all",
          group: "seven_day",
          percent: 2,
          percent_precise: 2.2,
          resets_at: "2026-12-13T00:00:00.000Z",
        },
        {
          kind: "weekly_scoped",
          group: "seven_day",
          percent: 100,
          percent_precise: 100,
          resets_at: fableResetIso,
          scope: {
            model: {
              id: "claude-fable-5-2",
              display_name: "Fable",
            },
          },
        },
        {
          kind: "weekly_scoped",
          group: "seven_day",
          percent: 34,
          percent_precise: 34.4,
          resets_at: fableResetIso,
          scope: {
            model: {
              id: "claude-sonnet-5-5",
              display_name: "Sonnet",
            },
          },
        },
      ],
    };

    const parsed = parseClaudeOauthUsage(payload);
    expect(parsed).not.toBeNull();
    // Fallback to weekly_all when top-level seven_day is null
    expect(parsed!.sevenDayAvailable).toBe(true);
    expect(parsed!.sevenDayLeftPct).toBe(98);
    expect(parsed!.fiveHourLeftPct).toBe(88);

    const fableEntry = parsed!.modelQuotas?.find((m) => m.name === "Claude Fable (7天)");
    expect(fableEntry).toBeDefined();
    expect(fableEntry!.leftPct).toBe(0);
    expect(fableEntry!.resetsAt).toBe(fableResetIso);

    // Deduplication: Sonnet should appear once (from limits[] overriding legacy seven_day_sonnet)
    const sonnetEntries = parsed!.modelQuotas?.filter((m) => m.name.toLowerCase().includes("sonnet")) ?? [];
    expect(sonnetEntries.length).toBe(1);
    expect(sonnetEntries[0]!.leftPct).toBe(66);

    // Helper lookup matches claude-fable-5-2 -> Fable (0%)
    const scoped = getModelScopedLeftPct(parsed, "claude-fable-5-2");
    expect(scoped).not.toBeNull();
    expect(scoped!.matchedName).toBe("Claude Fable (7天)");
    expect(scoped!.leftPct).toBe(0);
  });

  it("2. Model-scoped routing skips exhausted Fable slot & resolveBestAvailableAccountForModel fails over from Account A to Account B", () => {
    saveModelTierRouting(srv.store, {
      version: 1,
      defaultThresholds: { fiveHourMinPct: 10, sevenDayMinPct: 10 },
      domains: {
        default: {
          flagship: [
            {
              id: "slot-fable-acc-a",
              engine: "claude",
              model: "claude-fable-5-2",
              label: "Claude Fable 5.2 (Acc A)",
              accountProfileId: "acc_claude_a",
            },
            {
              id: "slot-fable-acc-b",
              engine: "claude",
              model: "claude-fable-5-2",
              label: "Claude Fable 5.2 (Acc B)",
              accountProfileId: "acc_claude_b",
            },
            {
              id: "slot-codex-astra",
              engine: "codex",
              model: "gpt-6.2-astra",
              label: "GPT-6.2 Astra",
            },
          ],
        },
      },
    });

    const mockStatuses: EngineAccountStatus[] = [
      {
        engine: "claude",
        label: "Claude",
        cliInstalled: true,
        apiKeyConfigured: false,
        defaultModel: "claude-fable-5-2",
        models: [{ id: "claude-fable-5-2", label: "Claude Fable 5.2" }],
        activeAccountId: "acc_claude_a",
        available: true,
        quota: {
          fiveHourAvailable: true,
          fiveHourUsedPct: 5,
          fiveHourLeftPct: 95,
          sevenDayAvailable: true,
          weeklyUsedPct: 2,
          sevenDayLeftPct: 98,
          modelQuotas: [{ name: "Claude Fable (7天)", leftPct: 0, resetsAt: "2026-12-12T00:00:00.000Z" }],
          tokensToday: 0,
          turnsToday: 0,
          estimatedCostUsd: 0,
          status: "healthy",
          resetLabel: "7天剩余 98%",
        },
        accounts: [
          {
            id: "acc_claude_a",
            engine: "claude",
            label: "Claude Account A",
            profileDir: "/tmp/claude-a",
            apiKeyConfigured: false,
            isDefault: true,
            authenticated: true,
            active: true,
            createdAt: 1,
            quota: {
              fiveHourAvailable: true,
              fiveHourUsedPct: 5,
              fiveHourLeftPct: 95,
              sevenDayAvailable: true,
              weeklyUsedPct: 2,
              sevenDayLeftPct: 98,
              modelQuotas: [{ name: "Claude Fable (7天)", leftPct: 0, resetsAt: "2026-12-12T00:00:00.000Z" }],
              tokensToday: 0,
              turnsToday: 0,
              estimatedCostUsd: 0,
              status: "healthy",
              resetLabel: "7天剩余 98%",
            },
          },
          {
            id: "acc_claude_b",
            engine: "claude",
            label: "Claude Account B",
            profileDir: "/tmp/claude-b",
            apiKeyConfigured: false,
            isDefault: false,
            authenticated: true,
            active: false,
            createdAt: 2,
            quota: {
              fiveHourAvailable: true,
              fiveHourUsedPct: 10,
              fiveHourLeftPct: 90,
              sevenDayAvailable: true,
              weeklyUsedPct: 15,
              sevenDayLeftPct: 85,
              modelQuotas: [{ name: "Claude Fable (7天)", leftPct: 72, resetsAt: "2026-12-12T00:00:00.000Z" }],
              tokensToday: 0,
              turnsToday: 0,
              estimatedCostUsd: 0,
              status: "healthy",
              resetLabel: "7天剩余 85%",
            },
          },
        ],
      },
    ];

    // resolveModelForTier skips Acc A (Fable 0% even though overall 7d is 98%) and picks Acc B!
    const tierRes = resolveModelForTier(srv.store, "default", "flagship", { engineStatuses: mockStatuses });
    expect(tierRes.slot?.id).toBe("slot-fable-acc-b");
    expect(tierRes.fallbackReason).toContain("Claude Fable (7天)配额不足");

    // resolveTopModelsForTier also ranks healthy slots ahead of exhausted Fable slot
    const topSlots = resolveTopModelsForTier(srv.store, "default", "flagship", 2, { engineStatuses: mockStatuses });
    expect(topSlots.some((s) => s.id === "slot-fable-acc-b")).toBe(true);

    // resolveBestAvailableAccountForModel fails over from exhausted Fable Account A -> healthy Account B
    const failover = resolveBestAvailableAccountForModel(
      srv.store.dataDir,
      srv.store,
      "claude",
      "acc_claude_a",
      "claude-fable-5-2",
      { engineStatuses: mockStatuses },
    );
    expect(failover.accountId).toBe("acc_claude_b");
    expect(failover.switchedFrom).toBe("acc_claude_a");
    expect(failover.reason).toContain("Claude Fable (7天)");
  });

  it("3. Real stateful PTY terminal session preserves cwd across commands and enforces /Applications/3pace.app guard", async () => {
    // Guard check: /Applications/3pace.app must be blocked with 403
    const blocked = await api<{ ok: boolean; error?: string }>(srv.baseUrl, "/api/ide/terminal/sessions", {
      method: "POST",
      body: JSON.stringify({ cwd: "/Applications/3pace.app/Contents" }),
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.ok).toBe(false);

    // Create a real PTY session starting in serverDataDir
    const created = await api<{ ok: boolean; id: string; cwd: string; alive: boolean }>(
      srv.baseUrl,
      "/api/ide/terminal/sessions",
      {
        method: "POST",
        body: JSON.stringify({ cwd: serverDataDir, cols: 100, rows: 30 }),
      },
    );
    expect(created.status).toBe(200);
    expect(created.body.ok).toBe(true);
    expect(created.body.alive).toBe(true);
    const sessionId = created.body.id;

    // Verify session shows up in GET /api/ide/terminal/sessions
    const listRes = await api<{ ok: boolean; sessions: Array<{ id: string; alive: boolean }> }>(
      srv.baseUrl,
      "/api/ide/terminal/sessions",
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.sessions.some((s) => s.id === sessionId && s.alive)).toBe(true);

    const targetDir = fs.realpathSync(os.tmpdir());

    // Command 1: cd to tmpdir and print marker (use printf so PTY input echo doesn't match the output sentinel)
    const write1 = await api<{ ok: boolean }>(
      srv.baseUrl,
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/write`,
      {
        method: "POST",
        body: JSON.stringify({ data: `cd ${JSON.stringify(targetDir)} && printf "STEP1_%s\\n" "OK"\n` }),
      },
    );
    expect(write1.status).toBe(200);
    expect(write1.body.ok).toBe(true);

    const out1 = await waitForTerminalText(srv.baseUrl, sessionId, "STEP1_OK", 0);
    expect(out1.combined).toContain("STEP1_OK");

    // Command 2: run `pwd` in a separate write call — must STILL be in targetDir!
    const write2 = await api<{ ok: boolean }>(
      srv.baseUrl,
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/write`,
      {
        method: "POST",
        body: JSON.stringify({ data: `pwd && printf "STEP2_%s\\n" "DONE"\n` }),
      },
    );
    expect(write2.status).toBe(200);

    const out2 = await waitForTerminalText(srv.baseUrl, sessionId, "STEP2_DONE", out1.latestSeq);
    expect(out2.combined).toContain(targetDir);
    expect(out2.combined).toContain("STEP2_DONE");

    // Signal SIGINT cleanly (should not crash the session)
    const sigRes = await api<{ ok: boolean; signal?: string }>(
      srv.baseUrl,
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/signal`,
      {
        method: "POST",
        body: JSON.stringify({ signal: "SIGINT" }),
      },
    );
    expect(sigRes.status).toBe(200);
    expect(sigRes.body.ok).toBe(true);

    // Close cleanly via DELETE
    const delRes = await api<{ ok: boolean; closed?: boolean }>(
      srv.baseUrl,
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.ok).toBe(true);
    expect(delRes.body.closed).toBe(true);
  });

  it("4. Cloud Sync 2.0 incremental push cursor (0 dupes on 2nd sync), encrypted attachment blob roundtrip & safe remote merge", async () => {
    updateCloudSyncConfig(srv.store, {
      enabled: true,
      cloudUrl: cloudBaseUrl,
      adminSecret: ADMIN_SECRET,
      syncMyAll: true,
      syncAttachments: true,
      maxAttachmentMb: 5,
      e2eeEnabled: true,
    });

    // Seed a local message, a local doc, and a real local attachment file
    const now = Date.now();
    const localThreadId = "thr_v031_sync_test";
    srv.store.mutate("v031_seed_local_sync", (snap) => {
      snap.messagesByThread[localThreadId] = [
        {
          id: "msg_v031_local_1",
          threadId: localThreadId,
          role: "user",
          senderName: "LocalUser",
          kind: "text",
          text: "First incremental sync message",
          createdAt: now,
        },
      ];
      snap.docs.push({
        id: "doc_v031_local_newer",
        title: "Local Newer Doc",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        visibility: "private",
        grants: [],
        content: "Local newer edit must never be overwritten",
        createdBy: "person",
        createdAt: now,
        updatedAt: now + 5000,
      });
    });

    const attDir = path.join(srv.store.dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    const attachmentPlaintext = Buffer.from("3PACE_ENCRYPTED_ATTACHMENT_PAYLOAD_V031_BYTES", "utf8");
    fs.writeFileSync(path.join(attDir, "design-spec.txt"), attachmentPlaintext);

    // Sync #1: pushes local delta + encrypted attachment blob
    const sync1: CloudSyncSyncNowResponse = await runCloudSyncNow(srv.store);
    expect(sync1.ok).toBe(true);
    expect(sync1.pushedCount).toBe(1);
    expect(sync1.uploadedBlobsCount).toBe(1);

    // Verify encrypted attachment blob roundtrip via downloadCloudBlob
    const pushCursors = srv.store.getKv<
      Record<string, { uploadedAttachments: Record<string, { blobHash: string; encrypted: boolean }> }>
    >("cloud_sync_push_cursor");
    const uploadedMeta = Object.values(pushCursors?.["owner:self"]?.uploadedAttachments ?? {})[0];
    expect(uploadedMeta).toBeDefined();
    expect(uploadedMeta!.encrypted).toBe(true);

    // Raw blob on cloud server must NOT contain plaintext
    const rawBlobPath = path.join(cloudDataDir, "blobs", uploadedMeta!.blobHash);
    expect(fs.existsSync(rawBlobPath)).toBe(true);
    expect(fs.readFileSync(rawBlobPath).toString("utf8")).not.toContain("3PACE_ENCRYPTED_ATTACHMENT_PAYLOAD");

    const nsKey = getCloudSyncNamespaceKey(srv.store, "owner:self");
    const downloadedPlain = await downloadCloudBlob(
      cloudBaseUrl,
      ADMIN_SECRET,
      "owner:self",
      uploadedMeta!.blobHash,
      nsKey,
    );
    expect(downloadedPlain.equals(attachmentPlaintext)).toBe(true);

    // Sync #2 with NO new local changes: pushedCount MUST be 0 (zero duplicate envelopes!)
    const sync2 = await runCloudSyncNow(srv.store);
    expect(sync2.ok).toBe(true);
    expect(sync2.pushedCount).toBe(0);
    expect(sync2.uploadedBlobsCount).toBe(0);

    // Push a remote encrypted envelope from another device containing:
    //  - 1 unseen remote doc (`doc_v031_remote_1`)
    //  - 1 older version of `doc_v031_local_newer` (must NOT overwrite local newer edit!)
    //  - 1 unseen remote message (`msg_v031_remote_1`)
    const remotePayload: CloudSyncEnvelopePayload = {
      version: 1,
      namespace: "owner:self",
      senderId: "remote-device-b",
      syncedAt: now + 1000,
      messages: [
        {
          id: "msg_v031_remote_1",
          threadId: localThreadId,
          role: "user",
          senderName: "RemotePeer",
          text: "Hello from another synced device!",
          createdAt: now + 1000,
        },
      ],
      docs: [
        {
          id: "doc_v031_remote_1",
          title: "Remote Synced Architecture Doc",
          summary: "Full remote markdown content",
          content: "# Remote Synced Architecture Doc\nSynced safely via Cloud Sync 2.0.",
          updatedAt: now + 1000,
        },
        {
          id: "doc_v031_local_newer",
          title: "Stale Remote Title",
          summary: "Stale content",
          content: "STALE_SHOULD_NOT_OVERWRITE",
          updatedAt: now + 100, // older than local updatedAt (now + 5000)
        },
      ],
    };
    const encRemote = encryptCloudPayload(remotePayload, nsKey);
    const pushRemoteRes = await fetch(`${cloudBaseUrl}/v1/envelopes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ADMIN_SECRET}`,
      },
      body: JSON.stringify({
        namespace: "owner:self",
        senderId: "remote-device-b",
        kind: "sync_snapshot",
        ciphertext: encRemote.ciphertext,
        iv: encRemote.iv,
        tag: encRemote.tag,
        encrypted: true,
      }),
    });
    expect(pushRemoteRes.status).toBe(200);

    // Sync #3 pulls and merges the remote envelope safely into local SQLite
    const sync3 = await runCloudSyncNow(srv.store);
    expect(sync3.ok).toBe(true);
    expect(sync3.pushedCount).toBe(0);
    expect(sync3.pulledCount).toBeGreaterThanOrEqual(1);
    expect(sync3.mergedCount).toBe(2); // 1 new remote doc + 1 new remote message

    const snapAfter = srv.store.getSnapshot();
    const mergedDoc = snapAfter.docs.find((d) => d.id === "doc_v031_remote_1");
    expect(mergedDoc).toBeDefined();
    expect(mergedDoc!.title).toBe("Remote Synced Architecture Doc");
    expect(mergedDoc!.content).toContain("Synced safely via Cloud Sync 2.0.");

    // Local newer doc must remain untouched
    const localDocAfter = snapAfter.docs.find((d) => d.id === "doc_v031_local_newer");
    expect(localDocAfter?.title).toBe("Local Newer Doc");
    expect(localDocAfter?.content).toBe("Local newer edit must never be overwritten");

    // Remote message must be merged into thread
    const mergedMsg = (snapAfter.messagesByThread[localThreadId] ?? []).find((m) => m.id === "msg_v031_remote_1");
    expect(mergedMsg).toBeDefined();
    expect(mergedMsg!.text).toBe("Hello from another synced device!");

    // Sync #4 immediately after merge must NOT re-push merged remote items
    const sync4 = await runCloudSyncNow(srv.store);
    expect(sync4.ok).toBe(true);
    expect(sync4.pushedCount).toBe(0);
  });
});
