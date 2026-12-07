import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLiveQuotaCache, getCachedLiveQuota, refreshLiveEngineQuotas } from "./ai/quota-live.ts";
import { createBuiltinAgenticToolExecutor } from "./ai/runner.ts";
import { resolveActionCard, resolveReviewDiff } from "./chat-engine.ts";
import { ThreePaceStore } from "./db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "./index.ts";
import { P2pSyncCoordinator } from "./p2p/sync.ts";

async function api<T = Record<string, unknown>>(
  baseUrl: string,
  urlPath: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: unknown = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  return { status: res.status, body: body as T };
}

describe("QA Root-Fix Regression Suite (Privacy, P2P Roster/Roles, Remote Bot Override, DB Inbox, Edit Pin, Reset)", () => {
  let dirA: string;
  let dirB: string;
  let dirC: string;
  let srvA: RunningThreePaceServer;
  let srvB: RunningThreePaceServer;
  let srvC: RunningThreePaceServer;

  const nodeA = "iroh://qa-node-alice-1111";
  const nodeB = "iroh://qa-node-bob-2222";
  const nodeC = "iroh://qa-node-carol-3333";

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    dirA = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-qa-a-"));
    dirB = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-qa-b-"));
    dirC = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-qa-c-"));
    srvA = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirA });
    srvB = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirB });
    srvC = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirC });

    const now = Date.now();
    srvA.store.mutate("setup_a", (s) => {
      s.me.irohNodeId = nodeA;
      s.me.name = "Alice";
      s.friends.push(
        { id: "fr_b", name: "Bob", note: srvB.baseUrl, avatarUrl: null, irohNodeId: nodeB, status: "online", dmThreadId: "th_dm_b", addedAt: now, lastSeenAt: now },
        { id: "fr_c", name: "Carol", note: srvC.baseUrl, avatarUrl: null, irohNodeId: nodeC, status: "online", dmThreadId: "th_dm_c", addedAt: now, lastSeenAt: now },
      );
      s.threads.push(
        { id: "th_dm_b", kind: "friend_dm", targetId: "fr_b", title: "Bob", subtitle: "", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: now },
        { id: "th_dm_c", kind: "friend_dm", targetId: "fr_c", title: "Carol", subtitle: "", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: now },
      );
    });
    srvB.store.mutate("setup_b", (s) => {
      s.me.irohNodeId = nodeB;
      s.me.name = "Bob";
      s.friends.push(
        { id: "fr_a", name: "Alice", note: srvA.baseUrl, avatarUrl: null, irohNodeId: nodeA, status: "online", dmThreadId: "th_dm_a", addedAt: now, lastSeenAt: now },
      );
      s.threads.push(
        { id: "th_dm_a", kind: "friend_dm", targetId: "fr_a", title: "Alice", subtitle: "", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: now },
      );
    });
    srvC.store.mutate("setup_c", (s) => {
      s.me.irohNodeId = nodeC;
      s.me.name = "Carol";
      s.friends.push(
        { id: "fr_a", name: "Alice", note: srvA.baseUrl, avatarUrl: null, irohNodeId: nodeA, status: "online", dmThreadId: "th_dm_a", addedAt: now, lastSeenAt: now },
      );
      s.threads.push(
        { id: "th_dm_a", kind: "friend_dm", targetId: "fr_a", title: "Alice", subtitle: "", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: now },
      );
    });
  });

  afterEach(async () => {
    await srvA.close();
    await srvB.close();
    await srvC.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.rmSync(dirC, { recursive: true, force: true });
  });

  it("1. Strictly blocks leaking private docs & personal mini-apps while syncing shared team roster (B sees C) & remote bot model override", async () => {
    // Alice creates a team with Bob & Carol + a local bot Clover
    const botRes = await api<{ ok: boolean; bot: { id: string } }>(srvA.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "CloverQA", title: "助手", engine: "codex", model: "gpt-5.3-codex" }),
    });
    expect(botRes.status).toBe(200);
    const cloverId = botRes.body.bot.id;

    const projRes = await api<{ ok: boolean; project: { id: string } }>(srvA.baseUrl, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "CoreTeam", memberFriendIds: ["fr_b", "fr_c"] }),
    });
    expect(projRes.status).toBe(200);
    const projId = projRes.body.project.id;

    // Private doc inside CoreTeam + personal miniApp (projectId: null) MUST NOT leak!
    const privDocRes = await api<{ ok: boolean; doc: { id: string } }>(srvA.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Top Secret Notes", kind: "doc", content: "private!", projectId: projId, visibility: "private" }),
    });
    expect(privDocRes.status).toBe(200);
    const privDocId = privDocRes.body.doc.id;

    const sharedDocRes = await api<{ ok: boolean; doc: { id: string } }>(srvA.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Public Team Spec", kind: "doc", content: "shared!", projectId: projId, visibility: "shared" }),
    });
    expect(sharedDocRes.status).toBe(200);
    const sharedDocId = sharedDocRes.body.doc.id;

    await api(srvA.baseUrl, "/api/mini-apps", {
      method: "POST",
      body: JSON.stringify({ id: "app_priv_ide", name: "My Private IDE", kind: "url", url: "http://127.0.0.1:18766" }),
    });

    // Create shared group with CloverQA + Bob + Carol
    const grpRes = await api<{ ok: boolean; group: { id: string; threadId: string } }>(srvA.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({ name: "CoreGroup", projectId: projId, memberBotIds: [cloverId], memberFriendIds: ["fr_b", "fr_c"] }),
    });
    expect(grpRes.status).toBe(200);
    const grpId = grpRes.body.group.id;

    // Wait for P2P invites to settle on Bob
    for (let i = 0; i < 25; i++) {
      const snapB = srvB.store.getSnapshot();
      if (snapB.groups.some((g) => g.id === grpId) && snapB.bots.some((b) => b.id === cloverId)) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    const snapB = srvB.store.getSnapshot();
    // Privacy assertions: private doc & personal mini-app NEVER leaked to Bob
    expect(snapB.docs.some((d) => d.id === privDocId)).toBe(false);
    expect(snapB.docs.some((d) => d.id === sharedDocId)).toBe(true);
    expect(snapB.miniApps.some((a) => a.id === "app_priv_ide")).toBe(false);

    // Roster assertion: Bob sees Carol in the synced group & friends!
    const grpOnB = snapB.groups.find((g) => g.id === grpId);
    expect(grpOnB).toBeDefined();
    expect(snapB.friends.some((f) => f.name === "Carol")).toBe(true);

    // Remote friend bot model override on Bob:
    // Allowed: { engine, model, effortLevel } -> 200 OK!
    const overrideOk = await api<{ ok: boolean; bot: { model: string; localModelOverride?: boolean } }>(
      srvB.baseUrl,
      `/api/bots/${cloverId}`,
      { method: "PATCH", body: JSON.stringify({ engine: "claude", model: "claude-opus-4-6", effortLevel: "high" }) },
    );
    expect(overrideOk.status).toBe(200);
    expect(overrideOk.body.bot.model).toBe("claude-opus-4-6");
    expect(overrideOk.body.bot.localModelOverride).toBe(true);

    // Blocked: modifying protected name or deleting remote friend bot -> 403!
    const overrideBlocked = await api(srvB.baseUrl, `/api/bots/${cloverId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "HackedName" }),
    });
    expect(overrideBlocked.status).toBe(403);
    const deleteBlocked = await api(srvB.baseUrl, `/api/bots/${cloverId}`, { method: "DELETE" });
    expect(deleteBlocked.status).toBe(403);

    // Non-owner Bob can cleanly leave the group without 403!
    const leaveRes = await api<{ ok: boolean }>(srvB.baseUrl, `/api/groups/${grpId}/leave`, { method: "POST", body: JSON.stringify({}) });
    expect(leaveRes.status).toBe(200);
    expect(leaveRes.body.ok).toBe(true);

    // Owner Alice can dissolve the group cleanly!
    const dissolveRes = await api<{ ok: boolean }>(srvA.baseUrl, `/api/groups/${grpId}`, { method: "DELETE" });
    expect(dissolveRes.status).toBe(200);
    expect(dissolveRes.body.ok).toBe(true);
  });

  it("2. Persists inbox across SQLite restart, prunes orphaned needsYou, preserves pin on message edit, supports profile lookup irohNodeId & inbox bucket query, and allows re-onboarding after reset", async () => {
    // 1. Profile lookup accepts { irohNodeId } AND returns both flat + nested profile
    const lookupRes = await api<{ ok: boolean; name?: string; profile?: { name?: string } }>(
      srvA.baseUrl,
      "/api/p2p/profile/lookup",
      { method: "POST", body: JSON.stringify({ irohNodeId: nodeB, peerUrl: srvB.baseUrl }) },
    );
    expect(lookupRes.status).toBe(200);
    expect(lookupRes.body.ok).toBe(true);
    expect(lookupRes.body.name).toBe("Bob");
    expect(lookupRes.body.profile?.name).toBe("Bob");

    // 2. Editing a message's text does NOT flip pinned state
    const dmThreadId = "th_dm_b";
    srvA.store.mutate("seed_msg_pin", (s) => {
      (s.messagesByThread[dmThreadId] ??= []).push({
        id: "msg_pin_test_1",
        threadId: dmThreadId,
        role: "user",
        senderUserId: s.me.id,
        senderName: s.me.name,
        kind: "text",
        text: "original text",
        pinned: false,
        createdAt: Date.now(),
      });
    });
    const editRes = await api<{ ok: boolean }>(srvA.baseUrl, `/api/threads/${dmThreadId}/messages/msg_pin_test_1`, {
      method: "PATCH",
      body: JSON.stringify({ text: "edited text" }),
    });
    expect(editRes.status).toBe(200);
    const editedMsg = srvA.store.getSnapshot().messagesByThread[dmThreadId]?.find((m) => m.id === "msg_pin_test_1");
    expect(editedMsg?.text).toBe("edited text");
    expect(editedMsg?.pinned).toBe(false);

    // 3. GET /api/inbox?bucket=reminders filters properly using url.searchParams
    srvA.store.mutate("seed_inbox_and_orphan", (s) => {
      (s.inbox ??= []).push(
        { id: "inb_rem_1", kind: "group_invite", status: "pending", title: "Invite", body: "Join", fromNodeId: nodeB, fromName: "Bob", read: false, createdAt: Date.now() },
        { id: "inb_mail_1", kind: "external_message" as never, sourceChannel: "gmail", status: "info", title: "Invoice", body: "PDF", fromNodeId: "ext:gmail", fromName: "Stripe", read: false, createdAt: Date.now() },
      );
      s.needsYou.push({
        id: "ny_orphan_1",
        threadId: "th_nonexistent_999",
        threadTitle: "Ghost Thread",
        actionCardId: "card_ghost_999",
        kind: "approval",
        botId: "bot_ghost",
        botName: "Ghost",
        summary: "Stale orphan",
        createdAt: Date.now(),
      });
    });

    const remRes = await api<{ ok: boolean; items: Array<{ id: string }> }>(srvA.baseUrl, "/api/inbox?bucket=reminders");
    expect(remRes.status).toBe(200);
    expect(remRes.body.items.some((i) => i.id === "inb_rem_1")).toBe(true);
    expect(remRes.body.items.some((i) => i.id === "inb_mail_1")).toBe(false);

    // Resolving an orphaned actionCard cleans it up instead of throwing!
    const cleanOrphan = await api<{ ok: boolean; cleanedOrphan?: boolean }>(
      srvA.baseUrl,
      "/api/action-cards/card_ghost_999/resolve",
      { method: "POST", body: JSON.stringify({ decision: "denied" }) },
    );
    expect(cleanOrphan.status).toBe(200);
    expect(srvA.store.getSnapshot().needsYou.some((n) => n.id === "ny_orphan_1")).toBe(false);

    // 4. Inbox survives SQLite close & reopen, AND orphaned needsYou gets pruned on load!
    srvA.store.mutate("add_boot_orphan", (s) => {
      s.needsYou.push({
        id: "ny_boot_orphan",
        threadId: "th_deleted_xyz",
        threadTitle: "Deleted",
        kind: "approval",
        botId: "b",
        botName: "B",
        summary: "Orphan",
        createdAt: Date.now(),
      });
    });
    await srvA.close();
    const reopened = new ThreePaceStore(dirA);
    try {
      const reSnap = reopened.getSnapshot();
      expect((reSnap.inbox ?? []).some((i) => i.id === "inb_rem_1")).toBe(true);
      expect(reSnap.needsYou.some((n) => n.id === "ny_boot_orphan")).toBe(false);
    } finally {
      reopened.close();
    }

    // Reopen srvA and verify POST /api/data/reset allows immediate re-onboarding
    srvA = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirA });
    const resetRes = await api<{ ok: boolean }>(srvA.baseUrl, "/api/data/reset", { method: "POST", body: JSON.stringify({}) });
    expect(resetRes.status).toBe(200);
    expect(srvA.store.getSnapshot().me.onboardedAt).toBeNull();
    const reOnboard = await api<{ ok: boolean }>(srvA.baseUrl, "/api/onboarding", {
      method: "POST",
      body: JSON.stringify({ myName: "Alice New", assistant: { name: "Nova" } }),
    });
    expect(reOnboard.status).toBe(200);
    expect(reOnboard.body.ok).toBe(true);
  });

  it("3. Supports DELETE /api/folders/:folderId (without deleting disk files) and DELETE /api/mcp-servers/:serverId", async () => {
    const mountedDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-mounted-folder-"));
    const diskFile = path.join(mountedDir, "keep-me.txt");
    fs.writeFileSync(diskFile, "must remain intact on disk", "utf8");

    try {
      const createdFolder = await api<{ ok: boolean; folder: { id: string } }>(srvA.baseUrl, "/api/folders", {
        method: "POST",
        body: JSON.stringify({ name: "My Repo", rootPath: mountedDir }),
      });
      expect(createdFolder.status).toBe(200);
      const folderId = createdFolder.body.folder.id;

      // Ensure DELETE /api/folders/:folderId/file still matches its own route cleanly
      const tempFile = path.join(mountedDir, "temp.txt");
      fs.writeFileSync(tempFile, "temp", "utf8");
      const delFileRes = await api<{ ok: boolean; deletedPath: string }>(
        srvA.baseUrl,
        `/api/folders/${folderId}/file?path=temp.txt`,
        { method: "DELETE" },
      );
      expect(delFileRes.status).toBe(200);
      expect(delFileRes.body.ok).toBe(true);
      expect(fs.existsSync(tempFile)).toBe(false);

      // Unmount folder via DELETE /api/folders/:folderId — removes from store, NEVER touches disk files
      const delFolderRes = await api<{ ok: boolean; deletedId: string }>(srvA.baseUrl, `/api/folders/${folderId}`, {
        method: "DELETE",
      });
      expect(delFolderRes.status).toBe(200);
      expect(delFolderRes.body).toEqual({ ok: true, deletedId: folderId });
      expect(srvA.store.getSnapshot().mountedFolders.some((f) => f.id === folderId)).toBe(false);
      expect(fs.existsSync(diskFile)).toBe(true);
      expect(fs.readFileSync(diskFile, "utf8")).toBe("must remain intact on disk");

      // Deleting unknown folder returns 404
      const delFolderMissing = await api<{ ok: boolean }>(srvA.baseUrl, "/api/folders/fld_nonexistent", {
        method: "DELETE",
      });
      expect(delFolderMissing.status).toBe(404);

      // Create & delete MCP server via DELETE /api/mcp-servers/:serverId
      const createdMcp = await api<{ ok: boolean; mcpServer: { id: string } }>(srvA.baseUrl, "/api/mcp-servers", {
        method: "POST",
        body: JSON.stringify({ name: "QA Test MCP", transport: "http", commandOrUrl: "http://127.0.0.1:9999" }),
      });
      expect(createdMcp.status).toBe(200);
      const serverId = createdMcp.body.mcpServer.id;
      expect(srvA.store.getSnapshot().mcpServers.some((m) => m.id === serverId)).toBe(true);

      const delMcpRes = await api<{ ok: boolean; deletedId: string }>(srvA.baseUrl, `/api/mcp-servers/${serverId}`, {
        method: "DELETE",
      });
      expect(delMcpRes.status).toBe(200);
      expect(delMcpRes.body).toEqual({ ok: true, deletedId: serverId });
      expect(srvA.store.getSnapshot().mcpServers.some((m) => m.id === serverId)).toBe(false);

      // Deleting unknown MCP server returns 404
      const delMcpMissing = await api<{ ok: boolean }>(srvA.baseUrl, "/api/mcp-servers/mcp_nonexistent", {
        method: "DELETE",
      });
      expect(delMcpMissing.status).toBe(404);
    } finally {
      fs.rmSync(mountedDir, { recursive: true, force: true });
    }
  });

  it("4. Rejects stranger/pending/removed group & project invites, blocks non-member group envelopes & cross-thread card forgery, and merges blindResult on authorized threads", () => {
    const syncA = new P2pSyncCoordinator(srvA.store);
    const now = Date.now();
    const strangerNode = "iroh://stranger-attacker-9999";
    const pendingNode = "iroh://pending-peer-8888";

    srvA.store.mutate("seed_pending_and_groups", (s) => {
      s.friends.push({
        id: "fr_pending",
        name: "PendingPeer",
        note: "",
        avatarUrl: null,
        irohNodeId: pendingNode,
        status: "pending_in",
        dmThreadId: "th_dm_pending",
        addedAt: now,
      });
      // Group where ONLY Bob (fr_b) is a member, NOT Carol (fr_c)
      s.groups.push({
        id: "grp_bob_only",
        name: "Bob Only Group",
        ownerNodeId: nodeA,
        memberFriendIds: ["fr_b"],
        memberBotIds: [],
        defaultResponder: { kind: "mention_only" },
        workflowMode: "chat",
        threadId: "thr_grp_bob_only",
        createdAt: now,
      });
      s.threads.push(
        {
          id: "thr_grp_bob_only",
          kind: "group",
          targetId: "grp_bob_only",
          title: "Bob Only Group",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        },
        {
          id: "thr_bot_private_a",
          kind: "bot_dm",
          targetId: "bot_private_a",
          title: "Private Bot",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        },
      );
      s.messagesByThread.thr_grp_bob_only = [
        {
          id: "msg_blind_bob_group",
          threadId: "thr_grp_bob_only",
          role: "bot",
          kind: "task_card",
          text: "Blind task",
          createdAt: now,
        },
      ];
      s.messagesByThread.thr_bot_private_a = [
        {
          id: "msg_private_bot_card",
          threadId: "thr_bot_private_a",
          role: "bot",
          kind: "action_card",
          text: "Private card",
          actionCard: {
            id: "card_priv_1",
            kind: "permission_confirm",
            status: "pending",
            botId: "bot_private_a",
            botName: "PrivBot",
            surface: "shell",
            targetName: "rm",
            actionSummary: "Pending",
          },
          createdAt: now,
        },
      ];
    });

    // 1) Stranger group-invite MUST be rejected and NEVER auto-create a friend
    const strangerGrpInv = syncA.handleIncomingGroupInvite(
      {
        inviter: { nodeId: strangerNode, name: "Attacker" },
        group: { id: "grp_evil", name: "Evil Group", threadId: "thr_grp_evil", memberBotIds: [] },
        botProfiles: [],
      },
      strangerNode,
    );
    expect(strangerGrpInv.ok).toBe(false);
    expect(srvA.store.getSnapshot().friends.some((f) => f.irohNodeId.includes("stranger-attacker-9999"))).toBe(false);
    expect(srvA.store.getSnapshot().groups.some((g) => g.id === "grp_evil")).toBe(false);

    // 2) Pending peer project-invite MUST be rejected and NEVER promoted to "online"
    const pendingProjInv = syncA.handleIncomingProjectInvite(
      {
        inviter: { nodeId: pendingNode, name: "PendingPeer" },
        project: { id: "proj_evil", name: "Evil Proj", description: "", sharedMarkdown: "" },
        groups: [],
        botProfiles: [],
      },
      pendingNode,
    );
    expect(pendingProjInv.ok).toBe(false);
    expect(srvA.store.getSnapshot().friends.find((f) => f.id === "fr_pending")?.status).toBe("pending_in");

    // 3) Non-member (Carol) sending a NEW envelope to grp_bob_only MUST be rejected
    const nonMemberNew = syncA.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_carol_intrude",
      fromNodeId: nodeC,
      fromName: "Carol",
      threadId: "thr_grp_bob_only",
      threadKind: "group",
      groupId: "grp_bob_only",
      message: {
        id: "msg_carol_intrude_1",
        threadId: "thr_grp_bob_only",
        role: "user",
        senderName: "Carol",
        kind: "text",
        text: "Should be blocked",
        createdAt: now + 10,
      },
      sentAt: now + 10,
      signature: "sig",
    });
    expect(nonMemberNew.ok).toBe(false);
    expect(srvA.store.getSnapshot().messagesByThread.thr_grp_bob_only?.some((m) => m.id === "msg_carol_intrude_1")).toBe(false);

    // 4) Cross-thread card forgery on alreadyExists (Bob trying to mutate private bot_dm card) MUST be rejected
    const forgedCard = syncA.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_bob_forge_priv",
      fromNodeId: nodeB,
      fromName: "Bob",
      threadId: "th_dm_b",
      threadKind: "friend_dm",
      message: {
        id: "msg_private_bot_card",
        threadId: "thr_bot_private_a",
        role: "bot",
        kind: "action_card",
        text: "Private card",
        actionCard: {
          id: "card_priv_1",
          kind: "permission_confirm",
          status: "approved_always",
          botId: "bot_private_a",
          botName: "PrivBot",
          surface: "shell",
          targetName: "rm",
          actionSummary: "FORGED",
        },
        createdAt: now + 20,
      },
      sentAt: now + 20,
      signature: "sig",
    });
    expect(forgedCard.ok).toBe(false);
    const privCardAfter = srvA.store.getSnapshot().messagesByThread.thr_bot_private_a?.[0]?.actionCard;
    expect(privCardAfter?.status).toBe("pending");
    expect(privCardAfter?.actionSummary).toBe("Pending");

    // 5) Authorized group member (Bob) updating blindResult on existing message merges cleanly
    const blindUpdate = syncA.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_bob_blind_update",
      fromNodeId: nodeB,
      fromName: "Bob",
      threadId: "thr_grp_bob_only",
      threadKind: "group",
      groupId: "grp_bob_only",
      message: {
        id: "msg_blind_bob_group",
        threadId: "thr_grp_bob_only",
        role: "bot",
        kind: "task_card",
        text: "Blind task",
        blindResult: { winnerWorkerId: "wk_1", savedAsReference: true, summary: "Winner picked" },
        createdAt: now + 30,
      },
      sentAt: now + 30,
      signature: "sig",
    });
    expect(blindUpdate.ok).toBe(true);
    expect(blindUpdate.deduplicated).toBe(false);
    const mergedMsg = srvA.store.getSnapshot().messagesByThread.thr_grp_bob_only?.find((m) => m.id === "msg_blind_bob_group");
    expect(mergedMsg?.blindResult?.winnerWorkerId).toBe("wk_1");
    expect(mergedMsg?.blindResult?.savedAsReference).toBe(true);

    syncA.stopBackgroundPullSync();
  });

  it("5. Canonicalizes P2P doc ownerId (never stores u_me on receiver), keeps 1:1 friend grant visibility private, and preserves blind_pick & force-quota cache", async () => {
    // 1) 1:1 friend grant keeps private project doc visibility === "private" (does NOT leak to Carol)
    const projRes = await api<{ ok: boolean; project: { id: string } }>(srvA.baseUrl, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "GrantScopeTeam", memberFriendIds: ["fr_b", "fr_c"] }),
    });
    const projId = projRes.body.project.id;

    const privDocRes = await api<{ ok: boolean; doc: { id: string; visibility: string } }>(srvA.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Alice-Bob 1on1 Note",
        kind: "doc",
        content: "initial 1on1",
        projectId: projId,
        visibility: "private",
      }),
    });
    expect(privDocRes.body.doc.visibility).toBe("private");
    const docId = privDocRes.body.doc.id;

    // Grant ONLY Bob write access via PATCH /api/docs/:docId
    const patchGrant = await api<{ ok: boolean; doc: { visibility: string; grants: Array<{ targetId: string }> } }>(
      srvA.baseUrl,
      `/api/docs/${docId}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          grants: [{ id: "g_bob_w", targetKind: "friend", targetId: "fr_b", targetName: "Bob", access: "write" }],
        }),
      },
    );
    expect(patchGrant.status).toBe(200);
    expect(patchGrant.body.doc.visibility).toBe("private");

    // Wait for P2P doc sync to arrive on Bob (and confirm Carol did NOT get it)
    for (let i = 0; i < 25; i++) {
      if (srvB.store.getSnapshot().docs.some((d) => d.id === docId)) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    const docOnB = srvB.store.getSnapshot().docs.find((d) => d.id === docId);
    expect(docOnB).toBeDefined();
    expect(docOnB?.ownerId).not.toBe("u_me");
    expect(docOnB?.ownerId).not.toBe("me");
    expect(docOnB?.ownerId).toBe("fr_a");
    expect(docOnB?.ownerNodeId).toBe(nodeA);
    expect(docOnB?.isRemoteShared).toBe(true);
    expect(srvC.store.getSnapshot().docs.some((d) => d.id === docId)).toBe(false);

    // 2) blind_pick NeedsYou survives SQLite restart when tl.status === "done" and !winnerWorkerId
    const now = Date.now();
    srvA.store.mutate("seed_blind_pick", (s) => {
      s.taskLines.push({
        id: "tl_blind_survive",
        threadId: "th_dm_b",
        title: "Blind Compare",
        status: "done",
        leadBotId: "bot_lead",
        steps: [],
        subagents: [],
        liveTaskCard: {
          taskLineId: "tl_blind_survive",
          mode: "blind",
          specEnabled: false,
          approvalRequired: false,
          phase: "completed",
          leadBotId: "bot_lead",
          title: "Blind Compare",
          startedAt: now,
          updatedAt: now,
          blindResult: { summary: "Pick a winner", winnerWorkerId: null },
        },
        updatedAt: now,
      });
      s.needsYou.push({
        id: "ny_blind_survive",
        threadId: "th_dm_b",
        threadTitle: "Bob",
        taskLineId: "tl_blind_survive",
        kind: "blind_pick",
        summary: "请从盲选方案中选择胜出者",
        createdAt: now,
      });
    });

    await srvA.close();
    const reopenedStore = new ThreePaceStore(dirA);
    try {
      expect(reopenedStore.getSnapshot().needsYou.some((n) => n.id === "ny_blind_survive")).toBe(true);
    } finally {
      reopenedStore.close();
    }
    srvA = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirA });

    // 3) resolveActionCard preserves historical done taskLines & updates active liveTaskCard phase
    srvA.store.mutate("seed_hist_and_active_tl", (s) => {
      s.taskLines.push(
        {
          id: "tl_hist_done",
          threadId: "th_dm_b",
          title: "Finished Earlier",
          status: "done",
          leadBotId: "bot_lead",
          steps: [{ id: "st_done", title: "Done Step", status: "done" }],
          subagents: [],
          updatedAt: now - 5000,
        },
        {
          id: "tl_active_plan",
          threadId: "th_dm_b",
          title: "Pending Plan",
          status: "waiting_user",
          leadBotId: "bot_lead",
          steps: [{ id: "st_wait", title: "Await", status: "blocked" }],
          subagents: [],
          liveTaskCard: {
            taskLineId: "tl_active_plan",
            mode: "solo",
            specEnabled: false,
            approvalRequired: true,
            phase: "awaiting_approval",
            leadBotId: "bot_lead",
            title: "Pending Plan",
            startedAt: now,
            updatedAt: now,
          },
          updatedAt: now,
        },
      );
      (s.messagesByThread.th_dm_b ??= []).push(
        {
          id: "msg_tc_active_plan",
          threadId: "th_dm_b",
          role: "bot",
          kind: "task_card",
          text: "",
          liveTaskCard: s.taskLines.find((t) => t.id === "tl_active_plan")!.liveTaskCard!,
          createdAt: now,
        },
        {
          id: "msg_ac_exec_plan",
          threadId: "th_dm_b",
          role: "bot",
          kind: "action_card",
          text: "Confirm plan",
          actionCard: {
            id: "card_exec_plan_1",
            kind: "execution_plan",
            status: "pending",
            botId: "bot_lead",
            botName: "Lead",
            surface: "file_share",
            targetName: "Plan A",
            actionSummary: "Run Plan A",
          },
          createdAt: now,
        },
      );
    });
    resolveActionCard(srvA.store, "card_exec_plan_1", "denied");
    const snapAfterDeny = srvA.store.getSnapshot();
    expect(snapAfterDeny.taskLines.find((t) => t.id === "tl_hist_done")?.status).toBe("done");
    expect(snapAfterDeny.taskLines.find((t) => t.id === "tl_active_plan")?.status).toBe("failed");
    expect(snapAfterDeny.taskLines.find((t) => t.id === "tl_active_plan")?.liveTaskCard?.phase).toBe("cancelled");
    expect(
      snapAfterDeny.messagesByThread.th_dm_b?.find((m) => m.id === "msg_tc_active_plan")?.liveTaskCard?.phase,
    ).toBe("cancelled");

    // 4) resolveReviewDiff("revert") preserves pre-existing empty files while unlinking newly created files in cwd
    const cwdDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-revert-cwd-"));
    try {
      const preExistingEmpty = path.join(cwdDir, "empty-init.ts");
      fs.writeFileSync(preExistingEmpty, "", "utf8");
      const executor = createBuiltinAgenticToolExecutor(srvA.store, cwdDir, true, { threadId: "th_dm_b" });

      const wEmptyRes = JSON.parse(await executor("write_file", { path: "empty-init.ts", content: "export {};\n" })) as {
        ok: boolean;
        reviewDiffId: string;
      };
      expect(wEmptyRes.ok).toBe(true);
      const wNewRes = JSON.parse(await executor("write_file", { path: "brand-new.ts", content: "const x = 1;\n" })) as {
        ok: boolean;
        reviewDiffId: string;
      };
      expect(wNewRes.ok).toBe(true);

      resolveReviewDiff(srvA.store, wEmptyRes.reviewDiffId, "revert");
      expect(fs.existsSync(preExistingEmpty)).toBe(true);
      expect(fs.readFileSync(preExistingEmpty, "utf8")).toBe("");

      resolveReviewDiff(srvA.store, wNewRes.reviewDiffId, "revert");
      expect(fs.existsSync(path.join(cwdDir, "brand-new.ts"))).toBe(false);
    } finally {
      fs.rmSync(cwdDir, { recursive: true, force: true });
    }

    // 5) refreshLiveEngineQuotas({ force: true }) preserves prevSnap when provider fetch returns null
    const quotaDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-quota-force-"));
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-fake-home-"));
    const customProfile = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-codex-prof-"));
    const prevQuotaEnv = process.env.THREE_PACE_QUOTA_LIVE_TEST;
    const homeSpy = vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("transient network error"));
    try {
      clearLiveQuotaCache();
      process.env.THREE_PACE_QUOTA_LIVE_TEST = "1";
      fs.writeFileSync(
        path.join(quotaDataDir, "engine-accounts.json"),
        JSON.stringify({
          activeByEngine: {},
          accounts: [{ id: "acc_codex_qa", engine: "codex", label: "QA Codex", profileDir: customProfile, isDefault: false, createdAt: now }],
        }),
        "utf8",
      );
      const cacheKey = `codex::${path.resolve(customProfile)}`;
      fs.writeFileSync(
        path.join(quotaDataDir, "live-quota-cache.json"),
        JSON.stringify({
          [cacheKey]: {
            planLabel: "Plus",
            fiveHourAvailable: true,
            fiveHourUsedPct: 42,
            fiveHourLeftPct: 58,
            fiveHourResetsAt: null,
            sevenDayAvailable: true,
            weeklyUsedPct: 18,
            sevenDayLeftPct: 82,
            sevenDayResetsAt: null,
            liveCheckedAt: new Date(now - 60_000).toISOString(),
          },
        }),
        "utf8",
      );

      await refreshLiveEngineQuotas(quotaDataDir, { force: true });
      const preserved = getCachedLiveQuota("codex", customProfile);
      expect(preserved).not.toBeNull();
      expect(preserved?.fiveHourUsedPct).toBe(42);
      expect(preserved?.weeklyUsedPct).toBe(18);
    } finally {
      homeSpy.mockRestore();
      fetchSpy.mockRestore();
      if (prevQuotaEnv === undefined) delete process.env.THREE_PACE_QUOTA_LIVE_TEST;
      else process.env.THREE_PACE_QUOTA_LIVE_TEST = prevQuotaEnv;
      clearLiveQuotaCache();
      fs.rmSync(quotaDataDir, { recursive: true, force: true });
      fs.rmSync(fakeHome, { recursive: true, force: true });
      fs.rmSync(customProfile, { recursive: true, force: true });
    }
  });
});
