import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Group, Project } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { THREEPACE_PLATFORM_HANDBOOK, buildSplitPromptContext } from "./ai/runner.ts";
import { buildCliEngineArgs } from "./ai/stream-exec.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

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

describe("3pace v0.2.6 backend features", () => {
  let tmpDirs: string[] = [];
  let servers: RunningThreePaceServer[] = [];

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDirs = [];
    servers = [];
  });

  afterEach(async () => {
    for (const srv of servers) {
      await srv.close();
    }
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function createServer(tag: string): Promise<RunningThreePaceServer> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `3pace-v026-${tag}-`));
    tmpDirs.push(dir);
    const srv = await startThreePaceServer({ port: 0, dataDir: dir });
    servers.push(srv);
    return srv;
  }

  it("1. buildCliEngineArgs emits native system prompt flags for Claude and Codex, and preserves Gemini/AGY", () => {
    const sysPrompt = "You are a native 3pace AI team member.\nFollow project norms.";

    const claudeArgs = buildCliEngineArgs("claude", "hello user", {
      systemPrompt: sysPrompt,
      autoApprove: true,
    });
    const appendIdx = claudeArgs.indexOf("--append-system-prompt");
    expect(appendIdx).toBeGreaterThan(-1);
    expect(claudeArgs[appendIdx + 1]).toBe(sysPrompt);
    expect(claudeArgs[claudeArgs.indexOf("-p") + 1]).toBe("hello user");

    const codexArgs = buildCliEngineArgs("codex", "fix bug", {
      systemPrompt: sysPrompt,
      autoApprove: true,
    });
    const devInstrFlag = `developer_instructions=${JSON.stringify(sysPrompt)}`;
    expect(codexArgs).toContain("-c");
    expect(codexArgs).toContain(devInstrFlag);
    expect(codexArgs[codexArgs.length - 1]).toBe("fix bug");

    // Codex should not duplicate developer_instructions if already supplied via codexConfigOverrides
    const codexOverrideArgs = buildCliEngineArgs("codex", "fix bug", {
      systemPrompt: sysPrompt,
      codexConfigOverrides: ['developer_instructions="custom"'],
    });
    expect(codexOverrideArgs).toContain('developer_instructions="custom"');
    expect(codexOverrideArgs).not.toContain(devInstrFlag);

    // Gemini & Antigravity should not receive unsupported flags
    const geminiArgs = buildCliEngineArgs("gemini", "full prompt", { systemPrompt: sysPrompt });
    expect(geminiArgs).not.toContain("--append-system-prompt");
    expect(geminiArgs.some((a) => a.includes("developer_instructions"))).toBe(false);

    const agyArgs = buildCliEngineArgs("antigravity-acp", "full prompt", { systemPrompt: sysPrompt });
    expect(agyArgs).not.toContain("--append-system-prompt");
    expect(agyArgs.some((a) => a.includes("developer_instructions"))).toBe(false);
  });

  it("2. THREEPACE_PLATFORM_HANDBOOK is exported, covers MiniApps & P2P sync boundaries, and is included in static system prompt", async () => {
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("window.ThreePace");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("/api/mini-apps/:id/render");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("127.0.0.1:19300");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("Iroh");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("IndexedDB");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("stateData");

    const srv = await createServer("handbook");
    const createdBot = await jsonApi<{ ok: boolean; bot: { id: string } }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "Coder", title: "Engineer", engine: "claude", model: "claude-sonnet-4-6" }),
    });
    expect(createdBot.status).toBe(200);

    const snap = srv.store.getSnapshot();
    const bot = snap.bots.find((b) => b.id === createdBot.body.bot.id)!;
    const split = buildSplitPromptContext(snap, bot.dmThreadId, bot, false, null, srv.store);
    expect(split.systemPrompt).toContain(THREEPACE_PLATFORM_HANDBOOK);
  });

  it("3. PATCH /api/groups/:id links and unlinks an existing group to/from a project and persists in SQLite", async () => {
    const srv = await createServer("group-link");
    const projRes = await jsonApi<{ ok: boolean; project: Project }>(srv.baseUrl, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Alpha Project" }),
    });
    expect(projRes.status).toBe(200);
    const projectId = projRes.body.project.id;

    const grpRes = await jsonApi<{ ok: boolean; group: Group; threadId: string }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({ name: "Standalone Chat", projectId: null }),
    });
    expect(grpRes.status).toBe(200);
    expect(grpRes.body.group.projectId).toBeNull();
    const groupId = grpRes.body.group.id;

    // Link group to project
    const linkRes = await jsonApi<{ ok: boolean; group: Group }>(srv.baseUrl, `/api/groups/${groupId}`, {
      method: "PATCH",
      body: JSON.stringify({ projectId }),
    });
    expect(linkRes.status).toBe(200);
    expect(linkRes.body.group.projectId).toBe(projectId);

    const snapLinked = srv.store.getSnapshot();
    expect(snapLinked.groups.find((g) => g.id === groupId)?.projectId).toBe(projectId);
    const linkedThread = snapLinked.threads.find((t) => t.id === grpRes.body.threadId);
    expect(linkedThread?.projectId).toBe(projectId);
    expect(linkedThread?.projectName).toBe("Alpha Project");

    // Unlink group from project
    const unlinkRes = await jsonApi<{ ok: boolean; group: Group }>(srv.baseUrl, `/api/groups/${groupId}`, {
      method: "PATCH",
      body: JSON.stringify({ projectId: null }),
    });
    expect(unlinkRes.status).toBe(200);
    expect(unlinkRes.body.group.projectId).toBeNull();

    const snapUnlinked = srv.store.getSnapshot();
    expect(snapUnlinked.groups.find((g) => g.id === groupId)?.projectId).toBeNull();
    const unlinkedThread = snapUnlinked.threads.find((t) => t.id === grpRes.body.threadId);
    expect(unlinkedThread?.projectId).toBeNull();
    expect(unlinkedThread?.projectName).toBeNull();
  });

  it("4. removing a friend from a project cascades to all project groups locally and on P2P peer", async () => {
    const srvA = await createServer("kick-a");
    const srvB = await createServer("kick-b");
    const now = Date.now();

    srvA.store.mutate("seed_kick_a", (snap) => {
      snap.me.irohNodeId = "iroh://node-owner-a";
      snap.me.name = "Alice";
      snap.friends.push(
        {
          id: "fr_bob",
          name: "Bob",
          note: `peerUrl:${srvB.baseUrl}`,
          avatarUrl: null,
          irohNodeId: "iroh://node-member-b",
          status: "online",
          dmThreadId: "thr_dm_bob",
          addedAt: now,
        },
        {
          id: "fr_carol",
          name: "Carol",
          note: "",
          avatarUrl: null,
          irohNodeId: "iroh://node-member-c",
          status: "online",
          dmThreadId: "thr_dm_carol",
          addedAt: now,
        },
      );
      snap.projects.push({
        id: "proj_alpha",
        name: "Alpha",
        description: "Alpha project",
        sharedMarkdown: "",
        ownerNodeId: "iroh://node-owner-a",
        memberFriendIds: ["fr_bob", "fr_carol"],
        botIds: [],
        memberBotIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: true,
          allowMemberExport: false,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      });
      snap.groups.push(
        {
          id: "grp_alpha_1",
          name: "Alpha Dev",
          projectId: "proj_alpha",
          ownerNodeId: "iroh://node-owner-a",
          memberFriendIds: ["fr_bob", "fr_carol"],
          memberBotIds: [],
          defaultResponder: { kind: "mention_only" },
          recipientRouting: "by_member",
          workflowMode: "chat",
          threadId: "thr_alpha_1",
          createdAt: now,
        },
        {
          id: "grp_alpha_2",
          name: "Alpha Design",
          projectId: "proj_alpha",
          ownerNodeId: "iroh://node-owner-a",
          memberFriendIds: ["fr_bob"],
          memberBotIds: [],
          defaultResponder: { kind: "mention_only" },
          recipientRouting: "by_member",
          workflowMode: "chat",
          threadId: "thr_alpha_2",
          createdAt: now,
        },
        {
          id: "grp_other",
          name: "Random Hangout",
          projectId: null,
          ownerNodeId: "iroh://node-owner-a",
          memberFriendIds: ["fr_bob"],
          memberBotIds: [],
          defaultResponder: { kind: "mention_only" },
          recipientRouting: "by_member",
          workflowMode: "chat",
          threadId: "thr_other",
          createdAt: now,
        },
      );
    });

    srvB.store.mutate("seed_kick_b", (snap) => {
      snap.me.irohNodeId = "iroh://node-member-b";
      snap.me.name = "Bob";
      snap.friends.push({
        id: "fr_alice",
        name: "Alice",
        note: `peerUrl:${srvA.baseUrl}`,
        avatarUrl: null,
        irohNodeId: "iroh://node-owner-a",
        status: "online",
        dmThreadId: "thr_dm_alice",
        addedAt: now,
      });
      snap.projects.push({
        id: "proj_alpha",
        name: "Alpha",
        description: "Alpha project",
        sharedMarkdown: "",
        ownerNodeId: "iroh://node-owner-a",
        memberFriendIds: ["fr_alice"],
        botIds: [],
        memberBotIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: true,
          allowMemberExport: false,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      });
      snap.groups.push(
        {
          id: "grp_alpha_1",
          name: "Alpha Dev",
          projectId: "proj_alpha",
          ownerNodeId: "iroh://node-owner-a",
          memberFriendIds: ["fr_alice"],
          memberBotIds: [],
          defaultResponder: { kind: "mention_only" },
          recipientRouting: "by_member",
          workflowMode: "chat",
          threadId: "thr_alpha_1",
          createdAt: now,
        },
        {
          id: "grp_alpha_2",
          name: "Alpha Design",
          projectId: "proj_alpha",
          ownerNodeId: "iroh://node-owner-a",
          memberFriendIds: ["fr_alice"],
          memberBotIds: [],
          defaultResponder: { kind: "mention_only" },
          recipientRouting: "by_member",
          workflowMode: "chat",
          threadId: "thr_alpha_2",
          createdAt: now,
        },
      );
      snap.threads.push(
        {
          id: "thr_alpha_1",
          kind: "group",
          targetId: "grp_alpha_1",
          title: "Alpha Dev",
          projectId: "proj_alpha",
          projectName: "Alpha",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        },
        {
          id: "thr_alpha_2",
          kind: "group",
          targetId: "grp_alpha_2",
          title: "Alpha Design",
          projectId: "proj_alpha",
          projectName: "Alpha",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        },
      );
      snap.messagesByThread.thr_alpha_1 = [];
      snap.messagesByThread.thr_alpha_2 = [];
    });

    // Kick fr_bob from proj_alpha on srvA
    const patchRes = await jsonApi<{ ok: boolean; project: Project }>(srvA.baseUrl, "/api/projects/proj_alpha", {
      method: "PATCH",
      body: JSON.stringify({ memberFriendIds: ["fr_carol"] }),
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.project.memberFriendIds).toEqual(["fr_carol"]);

    // Verify local cascade on srvA: fr_bob removed from both proj_alpha groups, fr_carol kept, unrelated group untouched
    const snapA = srvA.store.getSnapshot();
    expect(snapA.groups.find((g) => g.id === "grp_alpha_1")?.memberFriendIds).toEqual(["fr_carol"]);
    expect(snapA.groups.find((g) => g.id === "grp_alpha_2")?.memberFriendIds).toEqual([]);
    expect(snapA.groups.find((g) => g.id === "grp_other")?.memberFriendIds).toEqual(["fr_bob"]);

    // Wait briefly for fire-and-forget P2P project-remove / group-remove delivery to srvB
    for (let i = 0; i < 20; i++) {
      const snapB = srvB.store.getSnapshot();
      const g1 = snapB.groups.find((g) => g.id === "grp_alpha_1");
      const g2 = snapB.groups.find((g) => g.id === "grp_alpha_2");
      if (g1?.removedByPeer && g2?.removedByPeer) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const snapBFinal = srvB.store.getSnapshot();
    expect(snapBFinal.groups.find((g) => g.id === "grp_alpha_1")?.removedByPeer).toBe(true);
    expect(snapBFinal.groups.find((g) => g.id === "grp_alpha_2")?.removedByPeer).toBe(true);
  });
});
