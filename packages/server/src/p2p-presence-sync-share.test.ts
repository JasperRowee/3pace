import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, ArtifactItem, Friend, Message, MiniAppItem, SkillItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveUploadedAttachment } from "./attachments.ts";
import { ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { P2pSyncCoordinator, getP2pSyncCoordinator } from "./p2p/sync.ts";
import { registerP2pAndMiniAppRoutes } from "./routes-p2p-miniapp.ts";

async function jsonApi<T = Record<string, unknown>>(
  baseUrl: string,
  pathname: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:15300",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

describe("P2P offline presence detection & sync status", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let sync: P2pSyncCoordinator;

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-presence-"));
    store = new ThreePaceStore(tmpDir);
    sync = new P2pSyncCoordinator(store);

    const now = Date.now();
    store.mutate("seed_presence_friends", (snap) => {
      snap.me.irohNodeId = "iroh://owner-presence-0001";
      snap.friends.push(
        {
          id: "fr_yaki",
          name: "Yaki",
          note: "",
          avatarUrl: null,
          irohNodeId: "iroh://yaki-laptop-offline-9999",
          status: "online",
          lastSeenAt: now - 3_600_000, // stale from 1 hour ago
          dmThreadId: "thr_dm_fr_yaki",
          addedAt: now - 86_400_000,
        },
        {
          id: "fr_fresh",
          name: "FreshPeer",
          note: "",
          avatarUrl: null,
          irohNodeId: "iroh://fresh-peer-node-8888",
          status: "online",
          lastSeenAt: now,
          dmThreadId: "thr_dm_fr_fresh",
          addedAt: now - 10_000,
        },
        {
          id: "fr_pending_out",
          name: "PendingFriend",
          note: "",
          avatarUrl: null,
          irohNodeId: "iroh://pending-friend-7777",
          status: "pending_out",
          dmThreadId: "thr_dm_fr_pending_out",
          addedAt: now,
        },
      );
      snap.threads.push(
        {
          id: "thr_dm_fr_yaki",
          kind: "friend_dm",
          targetId: "fr_yaki",
          title: "Yaki",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        },
        {
          id: "thr_dm_fr_fresh",
          kind: "friend_dm",
          targetId: "fr_fresh",
          title: "FreshPeer",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        },
      );
      snap.messagesByThread.thr_dm_fr_yaki = [];
      snap.messagesByThread.thr_dm_fr_fresh = [];
    });
  });

  afterEach(() => {
    sync.stopBackgroundPullSync();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("flips stale powered-off peers to offline on startup reconcile, skips pending peers, and flips back online on contact", async () => {
    const events: string[] = [];
    const unsub = store.subscribe((evt) => {
      if (evt.type === "snapshot_updated") events.push(evt.reason);
    });

    // Startup reconcile probes accepted friends (skips pending_out) and immediately flips unreachable peers offline
    const startupResults = await sync.reconcileAllPeers({ isStartup: true });
    expect(startupResults.map((r) => r.peerNodeId)).not.toContain("iroh://pending-friend-7777");

    let snap = store.getSnapshot();
    expect(snap.friends.find((f) => f.id === "fr_yaki")?.status).toBe("offline");
    expect(snap.friends.find((f) => f.id === "fr_fresh")?.status).toBe("offline");
    expect(snap.friends.find((f) => f.id === "fr_pending_out")?.status).toBe("pending_out");
    expect(events).toContain("p2p_peer_offline");

    // Verify sync status exposes per-peer online/offline, lastSeenAt, consecutiveFailures & outboxCount
    const status = sync.getP2pSyncStatus();
    expect(typeof status.outboxCount).toBe("number");
    const yakiStatus = status.peers.find((p) => p.friendId === "fr_yaki");
    expect(yakiStatus).toBeDefined();
    expect(yakiStatus?.status).toBe("offline");
    expect(yakiStatus?.online).toBe(false);
    expect(yakiStatus?.consecutiveFailures).toBeGreaterThanOrEqual(1);
    expect(typeof yakiStatus?.outboxCount).toBe("number");

    // When Yaki sends an incoming message, status flips immediately back to online & resets consecutiveFailures
    const envRes = sync.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_yaki_back",
      fromNodeId: "iroh://yaki-laptop-offline-9999",
      fromName: "Yaki",
      threadId: "thr_dm_fr_yaki",
      threadKind: "friend_dm",
      message: {
        id: "msg_yaki_back_1",
        threadId: "thr_dm_fr_yaki",
        role: "user",
        senderUserId: "remote_yaki",
        senderName: "Yaki",
        kind: "text",
        text: "I powered my laptop back on!",
        createdAt: Date.now(),
      },
      sentAt: Date.now(),
      signature: "sig",
    });
    expect(envRes.ok).toBe(true);

    snap = store.getSnapshot();
    const yakiAfter = snap.friends.find((f) => f.id === "fr_yaki")!;
    expect(yakiAfter.status).toBe("online");
    expect(typeof yakiAfter.lastSeenAt).toBe("number");
    expect(sync.getPeerHealth("iroh://yaki-laptop-offline-9999").consecutiveFailures).toBe(0);

    // A freshly-seen online peer tolerates 1 transient probe failure, then flips offline on the 2nd consecutive failure
    await sync.reconcileWithPeer("iroh://yaki-laptop-offline-9999");
    expect(store.getSnapshot().friends.find((f) => f.id === "fr_yaki")?.status).toBe("online");
    expect(sync.getPeerHealth("iroh://yaki-laptop-offline-9999").consecutiveFailures).toBe(1);

    await sync.reconcileWithPeer("iroh://yaki-laptop-offline-9999");
    expect(store.getSnapshot().friends.find((f) => f.id === "fr_yaki")?.status).toBe("offline");
    expect(sync.getPeerHealth("iroh://yaki-laptop-offline-9999").consecutiveFailures).toBe(2);

    unsub();
  });
});

describe("Two-peer P2P binary attachment sync, MiniApp sync, skill share loop, forward & artifact preview", () => {
  let tmpDirA: string;
  let tmpDirB: string;
  let srvA: RunningThreePaceServer;
  let srvB: RunningThreePaceServer;

  const nodeA = "iroh://peer-alpha-node-aaaa";
  const nodeB = "iroh://peer-beta-node-bbbb";

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-peer-a-"));
    tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-peer-b-"));

    srvA = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDirA });
    srvB = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDirB });

    const now = Date.now();
    // Wire Peer A <-> Peer B as accepted friends with HTTP fallback URLs in note
    srvA.store.mutate("link_peer_b", (snap) => {
      snap.me.irohNodeId = nodeA;
      snap.me.name = "Alice";
      snap.friends.push({
        id: "fr_beta",
        name: "Bob",
        note: srvB.baseUrl,
        avatarUrl: null,
        irohNodeId: nodeB,
        status: "online",
        lastSeenAt: now,
        dmThreadId: "thr_dm_fr_beta",
        addedAt: now,
      });
      snap.threads.push({
        id: "thr_dm_fr_beta",
        kind: "friend_dm",
        targetId: "fr_beta",
        title: "Bob",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread.thr_dm_fr_beta = [];
    });

    srvB.store.mutate("link_peer_a", (snap) => {
      snap.me.irohNodeId = nodeB;
      snap.me.name = "Bob";
      snap.friends.push({
        id: "fr_alpha",
        name: "Alice",
        note: srvA.baseUrl,
        avatarUrl: null,
        irohNodeId: nodeA,
        status: "online",
        lastSeenAt: now,
        dmThreadId: "thr_dm_fr_alpha",
        addedAt: now,
      });
      snap.threads.push({
        id: "thr_dm_fr_alpha",
        kind: "friend_dm",
        targetId: "fr_alpha",
        title: "Alice",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread.thr_dm_fr_alpha = [];
    });
  });

  afterEach(async () => {
    await srvA.close();
    await srvB.close();
    fs.rmSync(tmpDirA, { recursive: true, force: true });
    fs.rmSync(tmpDirB, { recursive: true, force: true });
  });

  it("syncs missing binary attachments over /api/p2p/attachment-blob, rejects unauthorized peers, and supports on-demand retry", async () => {
    const binaryPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);
    const uploaded = saveUploadedAttachment(srvA.store, {
      name: "diagram.png",
      mimeType: "image/png",
      dataBase64: binaryPayload.toString("base64"),
    });

    // Attach to a shared DM message on Peer A
    const now = Date.now();
    srvA.store.mutate("add_att_msg", (snap) => {
      snap.messagesByThread.thr_dm_fr_beta!.push({
        id: "msg_att_share_1",
        threadId: "thr_dm_fr_beta",
        role: "user",
        senderUserId: snap.me.id,
        senderName: "Alice",
        kind: "text",
        text: "See attached diagram",
        attachments: [uploaded.attachment],
        createdAt: now,
      });
    });

    // Stranger cannot fetch attachment blob
    const strangerRes = await jsonApi<{ ok: boolean; error?: string }>(srvA.baseUrl, "/api/p2p/attachment-blob", {
      method: "POST",
      body: JSON.stringify({
        fromNodeId: "iroh://evil-stranger-0000",
        attachmentId: uploaded.attachment.id,
      }),
    });
    expect(strangerRes.status).toBe(403);
    expect(strangerRes.body.ok).toBe(false);

    // Peer B receives envelope with attachment metadata ONLY (no inlineDataUrl, no localPath)
    const strippedAtt = {
      id: uploaded.attachment.id,
      name: uploaded.attachment.name,
      mimeType: uploaded.attachment.mimeType,
      sizeBytes: uploaded.attachment.sizeBytes,
      kind: uploaded.attachment.kind,
      url: uploaded.attachment.url,
    };

    const envRes = await jsonApi<{ ok: boolean; message?: Message }>(srvB.baseUrl, "/api/p2p/sync/envelope", {
      method: "POST",
      body: JSON.stringify({
        version: 1,
        envelopeId: "env_att_1",
        fromNodeId: nodeA,
        fromName: "Alice",
        threadId: "thr_dm_fr_beta",
        threadKind: "friend_dm",
        message: {
          id: "msg_att_share_1",
          threadId: "thr_dm_fr_beta",
          role: "user",
          senderUserId: "u_alice",
          senderName: "Alice",
          kind: "text",
          text: "See attached diagram",
          attachments: [strippedAtt],
          createdAt: now,
        },
        sentAt: now,
        signature: "sig",
      }),
    });
    expect(envRes.status).toBe(200);
    expect(envRes.body.ok).toBe(true);

    // Wait briefly for automatic background fetch to complete, or trigger on-demand sync
    let syncedLocalPath: string | undefined;
    for (let i = 0; i < 20; i++) {
      const msgsB = srvB.store.getSnapshot().messagesByThread.thr_dm_fr_alpha ?? [];
      const found = msgsB.find((m) => m.id === "msg_att_share_1");
      const lp = found?.attachments?.[0]?.localPath;
      if (lp && fs.existsSync(lp)) {
        syncedLocalPath = lp;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(syncedLocalPath).toBeDefined();
    expect(fs.readFileSync(syncedLocalPath!).equals(binaryPayload)).toBe(true);

    // Receiver can download binary seamlessly via /api/attachments/:attId/:filename
    const dlRes = await fetch(`${srvB.baseUrl}${uploaded.attachment.url}`);
    expect(dlRes.status).toBe(200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    expect(dlBuf.equals(binaryPayload)).toBe(true);

    // Delete file locally on Peer B and test on-demand POST /api/p2p/attachments/:attId/sync retry
    fs.unlinkSync(syncedLocalPath!);
    const retryRes = await jsonApi<{ ok: boolean; localPath?: string; sizeBytes?: number }>(
      srvB.baseUrl,
      `/api/p2p/attachments/${encodeURIComponent(uploaded.attachment.id)}/sync`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.ok).toBe(true);
    expect(retryRes.body.localPath && fs.existsSync(retryRes.body.localPath)).toBe(true);
    expect(retryRes.body.sizeBytes).toBe(binaryPayload.length);
  });

  it("syncs MiniApps incrementally via /api/p2p/sync/miniapp with LWW and catches up offline edits on reconcile", async () => {
    // Share a project between Peer A and Peer B so project-scoped MiniApps sync cleanly
    // while personal (projectId: null) MiniApps stay strictly private!
    const sharedProjRes = await jsonApi<{ ok: boolean; project: { id: string } }>(
      srvA.baseUrl,
      "/api/projects",
      {
        method: "POST",
        body: JSON.stringify({ name: "Shared Dash Team", memberFriendIds: ["fr_beta"] }),
      },
    );
    expect(sharedProjRes.status).toBe(200);
    const sharedProjectId = sharedProjRes.body.project.id;
    // Wait for project invite to reach Peer B
    for (let i = 0; i < 20; i++) {
      if (srvB.store.getSnapshot().projects.some((p) => p.id === sharedProjectId)) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    // 0. Create a personal MiniApp (projectId: null) -> MUST NOT leak to Peer B
    const privRes = await jsonApi<{ ok: boolean; miniApp: MiniAppItem }>(srvA.baseUrl, "/api/mini-apps", {
      method: "POST",
      body: JSON.stringify({
        id: "app_personal_secret",
        name: "Private Personal Tool",
        description: "must never leak",
        kind: "url",
        url: "http://127.0.0.1:18766",
      }),
    });
    expect(privRes.status).toBe(200);

    // 1. Create a shared project-scoped MiniApp on Peer A -> automatically pushes to Peer B
    const createRes = await jsonApi<{ ok: boolean; miniApp: MiniAppItem }>(srvA.baseUrl, "/api/mini-apps", {
      method: "POST",
      body: JSON.stringify({
        id: "app_p2p_dash",
        name: "Team Dashboard",
        description: "v1 dashboard",
        kind: "url",
        url: "https://dash.example.com",
        projectId: sharedProjectId,
        visibility: "shared",
      }),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.body.ok).toBe(true);

    // Wait briefly for async push to arrive on Peer B
    let syncedAppB: MiniAppItem | undefined;
    for (let i = 0; i < 20; i++) {
      syncedAppB = srvB.store.getSnapshot().miniApps.find((a) => a.id === "app_p2p_dash");
      if (syncedAppB) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(syncedAppB).toBeDefined();
    expect(syncedAppB?.name).toBe("Team Dashboard");
    expect(syncedAppB?.sessionSignedIn).toBe(false);
    // Personal MiniApp MUST NOT have leaked to Peer B
    expect(srvB.store.getSnapshot().miniApps.find((a) => a.id === "app_personal_secret")).toBeUndefined();

    // 2. Patch MiniApp on Peer B to a newer timestamp, then verify older payload from Peer A does NOT overwrite (LWW)
    const patchB = await jsonApi<{ ok: boolean; miniApp: MiniAppItem }>(
      srvB.baseUrl,
      "/api/mini-apps/app_p2p_dash",
      {
        method: "PATCH",
        body: JSON.stringify({ name: "Team Dashboard v2", description: "newer edit" }),
      },
    );
    expect(patchB.status).toBe(200);
    const newerTs = patchB.body.miniApp.updatedAt;

    const stalePush = await jsonApi<{ ok: boolean; skippedStale?: boolean }>(
      srvB.baseUrl,
      "/api/p2p/sync/miniapp",
      {
        method: "POST",
        body: JSON.stringify({
          fromNodeId: nodeA,
          miniApp: {
            id: "app_p2p_dash",
            name: "STALE OLD NAME",
            description: "stale",
            kind: "url",
            url: "https://old.example.com",
            updatedAt: newerTs - 10_000,
          },
        }),
      },
    );
    expect(stalePush.status).toBe(200);
    expect(stalePush.body.skippedStale).toBe(true);
    expect(srvB.store.getSnapshot().miniApps.find((a) => a.id === "app_p2p_dash")?.name).toBe("Team Dashboard v2");

    // 3. Offline catch-up via reconcile: add a new MiniApp directly to Peer A's store (simulating offline edit) and reconcile from Peer B
    const offlineTs = Date.now() + 5_000;
    srvA.store.mutate("seed_offline_miniapp", (snap) => {
      snap.miniApps.push({
        id: "app_offline_catchup",
        name: "Offline Created App",
        description: "Created while Bob was offline",
        kind: "html",
        htmlContent: "<h1>Hello Offline Catchup</h1>",
        projectId: sharedProjectId,
        readDefaultAllow: true,
        writeRequiresConfirmCard: true,
        sessionSignedIn: true,
        updatedAt: offlineTs,
      });
    });

    const syncB = getP2pSyncCoordinator(srvB.store);
    const recRes = await syncB.reconcileWithPeer(nodeA, { peerUrl: srvA.baseUrl, sinceTs: 0 });
    expect(recRes.ok).toBe(true);
    expect((recRes.syncedMiniApps ?? 0)).toBeGreaterThanOrEqual(1);
    const caughtUp = srvB.store.getSnapshot().miniApps.find((a) => a.id === "app_offline_catchup");
    expect(caughtUp).toBeDefined();
    expect(caughtUp?.name).toBe("Offline Created App");
    expect(caughtUp?.htmlContent).toContain("Hello Offline Catchup");
  });

  it("completes Skill Share -> P2P push -> Import Shared loop and forwards AI artifacts with file preview & truncation", async () => {
    // 1. Seed a rich skill on Peer A
    const now = Date.now();
    srvA.store.mutate("seed_shareable_skill", (snap) => {
      snap.skills.push({
        id: "sk_code_audit_pro",
        name: "Code Audit Pro",
        slug: "code-audit-pro",
        description: "Strict security & concurrency audit",
        version: "2.1.0",
        author: "Alice",
        installed: true,
        category: "代码审查",
        contentMd: "# Code Audit Pro\n1. Check auth boundaries\n2. Verify race conditions",
        modelRules: [
          {
            id: "smr_1",
            targetType: "family",
            targetValue: "claude",
            action: "append",
            replacementMd: "Be concise and cite line numbers.",
          },
        ],
        updatedAt: now,
      });
    });

    // Share skill from Peer A to Bob's DM thread via /api/skills/:skillId/share-to-thread
    const shareRes = await jsonApi<{
      ok: boolean;
      message: Message;
      p2pDelivery?: { ok: boolean; delivered: number };
    }>(srvA.baseUrl, "/api/skills/sk_code_audit_pro/share-to-thread", {
      method: "POST",
      body: JSON.stringify({ threadId: "thr_dm_fr_beta" }),
    });
    expect(shareRes.status).toBe(200);
    expect(shareRes.body.ok).toBe(true);
    expect(shareRes.body.message.kind).toBe("skill_share");
    const sharedPayload = shareRes.body.message.skillShare as unknown as Record<string, unknown>;
    expect(sharedPayload.skillId).toBe("sk_code_audit_pro");
    expect(sharedPayload.contentMd).toContain("Check auth boundaries");
    expect(sharedPayload.category).toBe("代码审查");
    expect(sharedPayload.authorName).toBe("Alice");
    expect(shareRes.body.p2pDelivery?.delivered).toBe(1);

    // Peer B received the skill_share message via P2P
    const bobMsgs = srvB.store.getSnapshot().messagesByThread.thr_dm_fr_alpha ?? [];
    const bobSkillMsg = bobMsgs.find((m) => m.id === shareRes.body.message.id);
    expect(bobSkillMsg).toBeDefined();
    expect(bobSkillMsg?.kind).toBe("skill_share");

    // Peer B imports the shared skill by messageId
    const importRes = await jsonApi<{ ok: boolean; skill: SkillItem }>(
      srvB.baseUrl,
      "/api/skills/import-shared",
      {
        method: "POST",
        body: JSON.stringify({
          messageId: bobSkillMsg!.id,
          threadId: "thr_dm_fr_alpha",
        }),
      },
    );
    expect(importRes.status).toBe(200);
    expect(importRes.body.ok).toBe(true);
    expect(importRes.body.skill.id).toBe("sk_code_audit_pro");
    expect(importRes.body.skill.installed).toBe(true);
    expect(importRes.body.skill.category).toBe("代码审查");
    expect(importRes.body.skill.contentMd).toContain("Verify race conditions");
    expect(importRes.body.skill.modelRules).toHaveLength(1);

    // Verify persisted in Peer B's store
    const bobSnap = (await jsonApi<AppBootstrapSnapshot>(srvB.baseUrl, "/api/bootstrap")).body;
    expect(bobSnap.skills.some((s) => s.id === "sk_code_audit_pro" && s.installed)).toBe(true);

    // 2. Create an AI Artifact on Peer A (pointing to a real file inside dataDir) + a huge >512KB artifact for truncation test
    const reportPath = path.join(tmpDirA, "ai-report.md");
    fs.writeFileSync(reportPath, "# Q4 Architecture Report\nAll P2P systems nominal.\n", "utf8");
    const hugePath = path.join(tmpDirA, "huge-log.txt");
    fs.writeFileSync(hugePath, "A".repeat(600 * 1024), "utf8");

    const art1: ArtifactItem = {
      id: "art_q4_report",
      threadId: "thr_dm_fr_beta",
      localFilePath: reportPath,
      title: "Q4 Architecture Report",
      kind: "doc",
      createdByName: "Claude",
      pinnedAt: now,
    };
    const artHuge: ArtifactItem = {
      id: "art_huge_log",
      threadId: "thr_dm_fr_beta",
      localFilePath: hugePath,
      title: "Huge Log",
      kind: "code",
      createdByName: "Claude",
      pinnedAt: now,
    };
    srvA.store.mutate("seed_artifacts", (snap) => {
      snap.artifacts.push(art1, artHuge);
    });

    // Test GET /api/artifacts/:id/content on normal file
    const previewRes = await jsonApi<{
      ok: boolean;
      id: string;
      title: string;
      kind: string;
      mimeType: string;
      filePath: string;
      textContent: string;
      truncated: boolean;
      rawUrl: string;
    }>(srvA.baseUrl, "/api/artifacts/art_q4_report/content");
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.ok).toBe(true);
    expect(previewRes.body.title).toBe("Q4 Architecture Report");
    expect(previewRes.body.textContent).toContain("All P2P systems nominal.");
    expect(previewRes.body.truncated).toBe(false);
    expect(previewRes.body.rawUrl).toContain("/api/files/raw?path=");

    // Test GET /api/artifacts/:id/content truncates > 512KB files safely
    const hugePreview = await jsonApi<{
      ok: boolean;
      textContent: string;
      truncated: boolean;
      sizeBytes: number;
    }>(srvA.baseUrl, "/api/artifacts/art_huge_log/content");
    expect(hugePreview.status).toBe(200);
    expect(hugePreview.body.ok).toBe(true);
    expect(hugePreview.body.truncated).toBe(true);
    expect(Buffer.byteLength(hugePreview.body.textContent, "utf8")).toBe(512 * 1024);
    expect(hugePreview.body.sizeBytes).toBe(600 * 1024);

    // 3. Forward artifact via POST /api/messages/forward to Peer B's DM thread
    const fwdRes = await jsonApi<{
      ok: boolean;
      message: Message;
      p2pDelivery?: { ok: boolean; delivered: number };
    }>(srvA.baseUrl, "/api/messages/forward", {
      method: "POST",
      body: JSON.stringify({
        targetThreadId: "thr_dm_fr_beta",
        artifactId: "art_q4_report",
        text: "请查收最新架构报告",
      }),
    });
    expect(fwdRes.status).toBe(200);
    expect(fwdRes.body.ok).toBe(true);
    expect(fwdRes.body.message.text).toContain("请查收最新架构报告");
    expect(fwdRes.body.message.attachments).toHaveLength(1);
    expect(fwdRes.body.message.attachments![0]!.name).toBe("ai-report.md");
    expect(fwdRes.body.message.attachments![0]!.localPath).toBeTruthy();
    expect(fwdRes.body.p2pDelivery?.delivered).toBe(1);

    // Peer B received the forwarded message AND the materialized attachment binary on disk!
    const bobMsgsAfter = srvB.store.getSnapshot().messagesByThread.thr_dm_fr_alpha ?? [];
    const bobFwdMsg = bobMsgsAfter.find((m) => m.id === fwdRes.body.message.id);
    expect(bobFwdMsg).toBeDefined();
    expect(bobFwdMsg?.attachments).toHaveLength(1);
    const bobAtt = bobFwdMsg!.attachments![0]!;
    expect(bobAtt.localPath && fs.existsSync(bobAtt.localPath)).toBe(true);
    expect(fs.readFileSync(bobAtt.localPath!, "utf8")).toContain("All P2P systems nominal.");

    // Peer B can also inspect the received attachment via GET /api/artifacts/:attId/content
    const bobPreview = await jsonApi<{ ok: boolean; textContent?: string; rawUrl?: string }>(
      srvB.baseUrl,
      `/api/artifacts/${encodeURIComponent(bobAtt.id)}/content`,
    );
    expect(bobPreview.status).toBe(200);
    expect(bobPreview.body.ok).toBe(true);
    expect(bobPreview.body.textContent).toContain("All P2P systems nominal.");
  });

  it("enforces per-friend P2P remote control policy (off / ask / direct) and host one-click disconnect", async () => {
    const syncA = getP2pSyncCoordinator(srvA.store);
    const syncB = getP2pSyncCoordinator(srvB.store);
    const routesA = registerP2pAndMiniAppRoutes(null, { store: srvA.store, sync: syncA });
    const routesB = registerP2pAndMiniAppRoutes(null, { store: srvB.store, sync: syncB });

    // Stub RemoteControlManager on Host B so tests never touch the real screen or mouse
    const executedActions: Array<Record<string, unknown>> = [];
    syncB.setRemoteControlManager({
      captureScreen: async (opts) => ({
        buffer: Buffer.from("fake-jpeg-bytes"),
        mime: "image/jpeg",
        width: opts?.maxWidth ?? 960,
        height: 540,
        displayWidth: 1920,
        displayHeight: 1080,
        capturedAt: Date.now(),
      }),
      executeAction: async (body) => {
        executedActions.push(body);
        return { ok: true, action: String(body.action ?? ""), detail: "stubbed_ok" };
      },
    });

    // 1. Default policy is "off" -> rejects request from Alice (Peer A) to Bob (Peer B)
    const offReq = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/request");
    expect(offReq.handled).toBe(true);
    expect(offReq.payload).toMatchObject({
      ok: false,
      status: "disabled",
      error: "对方未开启好友远程控制权限",
    });

    // 2. Host B sets Alice's policy to "ask" via HTTP PATCH /api/friends/:friendId/remote-control-policy
    const patchAsk = await jsonApi<{ ok: boolean; policy: string; friend: Friend }>(
      srvB.baseUrl,
      "/api/friends/fr_alpha/remote-control-policy",
      {
        method: "PATCH",
        body: JSON.stringify({ policy: "ask" }),
      },
    );
    expect(patchAsk.status).toBe(200);
    expect(patchAsk.body.ok).toBe(true);
    expect(patchAsk.body.policy).toBe("ask");
    expect(srvB.store.getSnapshot().friends.find((f) => f.id === "fr_alpha")?.remoteControlPolicy).toBe("ask");

    // Alice requests remote control -> pending + NeedsYou item on Host B
    const askReq = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/request");
    expect(askReq.payload).toMatchObject({ ok: true, status: "pending" });
    const askSessionId = String((askReq.payload as Record<string, unknown>).sessionId ?? "");
    expect(askSessionId).toBeTruthy();

    const nyBefore = srvB.store.getSnapshot().needsYou.find(
      (n) => n.kind === "remote_control" && n.remoteSessionId === askSessionId,
    );
    expect(nyBefore).toBeDefined();
    expect(nyBefore?.summary).toContain("Alice");

    // Host B sees pending session in GET /api/remote-control/incoming
    const incomingBefore = await routesB.handleRequest("GET", "/api/remote-control/incoming");
    expect((incomingBefore.payload as { sessions: Array<{ sessionId: string; status: string }> }).sessions).toEqual(
      expect.arrayContaining([expect.objectContaining({ sessionId: askSessionId, status: "pending" })]),
    );

    // While pending, actions & screen capture are blocked
    const pendingAct = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/action", {
      sessionId: askSessionId,
      action: "click",
      x: 100,
      y: 200,
    });
    expect((pendingAct.payload as Record<string, unknown>).ok).toBe(false);
    expect(executedActions).toHaveLength(0);

    // Host B approves the session -> becomes active and clears NeedsYou item
    const approveRes = await routesB.handleRequest(
      "POST",
      `/api/remote-control/incoming/${encodeURIComponent(askSessionId)}/respond`,
      { action: "approve" },
    );
    expect((approveRes.payload as Record<string, unknown>).ok).toBe(true);
    expect(
      srvB.store.getSnapshot().needsYou.some((n) => n.kind === "remote_control" && n.remoteSessionId === askSessionId),
    ).toBe(false);

    // Alice polls status -> sees active
    const pollActive = await routesA.handleRequest(
      "GET",
      "/api/remote-control/peers/fr_beta/status",
      {},
      new URLSearchParams({ sessionId: askSessionId }),
    );
    expect(pollActive.payload).toMatchObject({ ok: true, sessionId: askSessionId, status: "active" });

    // Alice fetches screen & executes click action -> both succeed
    const screenRes = await routesA.handleRequest(
      "GET",
      "/api/remote-control/peers/fr_beta/screen",
      {},
      new URLSearchParams({ sessionId: askSessionId, width: "800" }),
    );
    expect(screenRes.payload).toMatchObject({
      ok: true,
      mimeType: "image/jpeg",
      width: 800,
      displayWidth: 1920,
      displayHeight: 1080,
    });
    expect(typeof (screenRes.payload as Record<string, unknown>).base64).toBe("string");

    const actRes = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/action", {
      sessionId: askSessionId,
      action: "click",
      x: 120,
      y: 240,
    });
    expect(actRes.payload).toMatchObject({ ok: true, action: "click" });
    expect(executedActions).toHaveLength(1);

    // Host B one-click disconnects -> immediately blocks further actions & screen capture
    const discRes = await routesB.handleRequest(
      "POST",
      `/api/remote-control/incoming/${encodeURIComponent(askSessionId)}/respond`,
      { action: "disconnect" },
    );
    expect((discRes.payload as Record<string, unknown>).ok).toBe(true);

    const blockedAfterDisc = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/action", {
      sessionId: askSessionId,
      action: "click",
      x: 120,
      y: 240,
    });
    expect((blockedAfterDisc.payload as Record<string, unknown>).ok).toBe(false);
    expect(executedActions).toHaveLength(1);

    // 3. Host B sets policy to "direct" -> activates immediately & emits snapshot_updated
    const eventsB: string[] = [];
    const unsubB = srvB.store.subscribe((evt) => {
      if (evt.type === "snapshot_updated") eventsB.push(evt.reason);
    });

    const patchDirect = await jsonApi<{ ok: boolean; policy: string }>(
      srvB.baseUrl,
      "/api/friends/fr_alpha/remote-control-policy",
      {
        method: "PATCH",
        body: JSON.stringify({ policy: "direct" }),
      },
    );
    expect(patchDirect.status).toBe(200);
    expect(patchDirect.body.policy).toBe("direct");

    const directReq = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/request");
    expect(directReq.payload).toMatchObject({ ok: true, status: "active" });
    const directSessionId = String((directReq.payload as Record<string, unknown>).sessionId ?? "");
    expect(directSessionId).toBeTruthy();
    expect(eventsB).toContain("remote_control_session_started");

    // Direct session immediately allows action without manual approval
    const directAct = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/action", {
      sessionId: directSessionId,
      action: "type_text",
      text: "hello",
    });
    expect(directAct.payload).toMatchObject({ ok: true, action: "type_text" });
    expect(executedActions).toHaveLength(2);

    // Controller ends session cleanly
    const endRes = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/end", {
      sessionId: directSessionId,
    });
    expect(endRes.payload).toMatchObject({ ok: true, status: "ended" });

    const blockedAfterEnd = await routesA.handleRequest("POST", "/api/remote-control/peers/fr_beta/action", {
      sessionId: directSessionId,
      action: "hotkey",
      keys: "cmd+c",
    });
    expect((blockedAfterEnd.payload as Record<string, unknown>).ok).toBe(false);
    expect(executedActions).toHaveLength(2);

    unsubB();
  });
});
