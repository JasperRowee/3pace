import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, Friend, MiniAppItem, Project } from "@3pace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  type CloudSyncEnvelopePayload,
  buildIncrementalPayloadForNamespace,
  mergeRemoteEnvelopesIntoStore,
} from "../p2p/cloud-sync.ts";
import {
  P2pSyncCoordinator,
  canPeerReadMiniApp,
  canPeerWriteExistingDoc,
  canPeerWriteMiniApp,
  resolveAuthorizedMiniAppFriendIds,
} from "../p2p/sync.ts";
import { evaluateBotCustomGuardrails } from "../permissions.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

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

function makeTempStore(): { store: ThreePaceStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v031-audit-"));
  const store = new ThreePaceStore(dir);
  return { store, dir };
}

describe("3pace v0.3.1 — Permissions, Sync & Architecture Audit", () => {
  const tempDirs: string[] = [];
  let server: RunningThreePaceServer;
  let baseUrl = "";

  beforeAll(async () => {
    const srvDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v031-audit-srv-"));
    tempDirs.push(srvDir);
    server = await startThreePaceServer({
      port: 0,
      host: "127.0.0.1",
      dataDir: srvDir,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server?.close();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Test 1: Private MiniApp is not leaked in project invite/reconcile, proxy returns 403, and read-only friend cannot write", async () => {
    const { store, dir } = makeTempStore();
    tempDirs.push(dir);

    const aliceNodeId = "iroh://alice111111111111111111111111111111111111111111111111111111111";
    const bobNodeId = "iroh://bob22222222222222222222222222222222222222222222222222222222222";
    const now = Date.now();

    store.mutate("setup_miniapp_audit", (snap) => {
      snap.me.irohNodeId = "iroh://owner000000000000000000000000000000000000000000000000000000000";
      const alice: Friend = {
        id: "fr_alice",
        name: "Alice",
        irohNodeId: aliceNodeId,
        status: "online",
        dmThreadId: "thr_dm_alice",
        addedAt: now,
        lastSeenAt: now,
      };
      const bob: Friend = {
        id: "fr_bob",
        name: "Bob",
        irohNodeId: bobNodeId,
        status: "online",
        dmThreadId: "thr_dm_bob",
        addedAt: now,
        lastSeenAt: now,
      };
      snap.friends.push(alice, bob);

      const proj: Project = {
        id: "proj_alpha",
        name: "Alpha Project",
        description: "Test project",
        sharedMarkdown: "",
        ownerNodeId: snap.me.irohNodeId,
        memberFriendIds: ["fr_alice", "fr_bob"],
        botIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: true,
          allowMemberExport: true,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      };
      snap.projects.push(proj);

      const privateApp: MiniAppItem = {
        id: "app_private_proj",
        name: "Owner Private Admin",
        description: "Secret admin console",
        kind: "url",
        url: "http://127.0.0.1:49999",
        projectId: "proj_alpha",
        visibility: "private",
        accessGrants: [
          {
            id: "g_bob_ro",
            targetKind: "friend",
            targetId: "fr_bob",
            targetName: "Bob",
            access: "read",
          },
        ],
        readDefaultAllow: true,
        writeRequiresConfirmCard: true,
        sessionSignedIn: false,
        updatedAt: now,
      };
      const sharedApp: MiniAppItem = {
        id: "app_shared_proj",
        name: "Team Dashboard",
        description: "Shared app",
        kind: "url",
        url: "http://127.0.0.1:49998",
        projectId: "proj_alpha",
        visibility: "shared",
        readDefaultAllow: true,
        writeRequiresConfirmCard: true,
        sessionSignedIn: false,
        updatedAt: now,
      };
      snap.miniApps.push(privateApp, sharedApp);
    });

    const snap = store.getSnapshot();
    const alice = snap.friends.find((f) => f.id === "fr_alice")!;
    const bob = snap.friends.find((f) => f.id === "fr_bob")!;
    const privateApp = snap.miniApps.find((a) => a.id === "app_private_proj")!;
    const sharedApp = snap.miniApps.find((a) => a.id === "app_shared_proj")!;

    // Single Source of Truth helper checks
    expect(canPeerReadMiniApp(snap, privateApp, alice)).toBe(false);
    expect(canPeerReadMiniApp(snap, privateApp, bob)).toBe(true);
    expect(canPeerWriteMiniApp(snap, privateApp, bob, "bob22222222222222222222222222222222222222222222222222222222222")).toBe(false);
    expect(resolveAuthorizedMiniAppFriendIds(snap, privateApp)).toEqual(["fr_bob"]);
    expect(resolveAuthorizedMiniAppFriendIds(snap, sharedApp).sort()).toEqual(["fr_alice", "fr_bob"]);

    const sync = new P2pSyncCoordinator(store);

    // buildProjectInvitePayload via handleIncomingReconcile must NOT leak privateApp to Alice
    const reconcileAlice = sync.handleIncomingReconcile({ fromNodeId: aliceNodeId, sinceTs: 0 }, aliceNodeId);
    expect(reconcileAlice.ok).toBe(true);
    const aliceProjPayload = reconcileAlice.projects.find((p) => p.project.id === "proj_alpha");
    expect(aliceProjPayload).toBeTruthy();
    const aliceProjAppIds = (aliceProjPayload?.miniApps ?? []).map((a) => a.id);
    expect(aliceProjAppIds).not.toContain("app_private_proj");
    expect(aliceProjAppIds).toContain("app_shared_proj");
    expect((reconcileAlice.miniApps ?? []).map((a) => a.id)).not.toContain("app_private_proj");

    // handleIncomingMiniAppProxy returns 403 for non-granted project member Alice
    const proxyRes = await sync.handleIncomingMiniAppProxy(
      { fromNodeId: aliceNodeId, appId: "app_private_proj", method: "GET", subPath: "/" },
      aliceNodeId,
    );
    expect(proxyRes.ok).toBe(false);
    expect(proxyRes.status).toBe(403);

    // handleIncomingMiniAppSync rejects write from read-only granted friend Bob
    const writeRes = sync.handleIncomingMiniAppSync(
      {
        fromNodeId: bobNodeId,
        miniApp: {
          id: "app_private_proj",
          name: "Tampered Admin",
          kind: "url",
          url: "http://127.0.0.1:49999",
          updatedAt: now + 5000,
        },
      },
      bobNodeId,
    );
    expect(writeRes.ok).toBe(false);
    expect(writeRes.error).toMatch(/unauthorized/i);
    expect(store.getSnapshot().miniApps.find((a) => a.id === "app_private_proj")?.name).toBe("Owner Private Admin");
  });

  it("Test 2: Cloud Sync 2.0 respects private doc filter, friend grants, deleted-docs.json tombstones, and full sheet schema", () => {
    const { store, dir } = makeTempStore();
    tempDirs.push(dir);
    const now = Date.now();

    store.mutate("setup_cloud_audit", (snap) => {
      snap.friends.push({
        id: "fr_carol",
        name: "Carol",
        irohNodeId: "iroh://carol3333333333333333333333333333333333333333333333333333333",
        status: "online",
        dmThreadId: "thr_dm_carol",
        addedAt: now,
        lastSeenAt: now,
      });

      const privateProjDoc: DocItem = {
        id: "doc_priv_proj",
        title: "Private Project Notes",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        projectId: "proj_cloud",
        groupId: null,
        visibility: "private",
        grants: [],
        content: "Top secret",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      const sharedProjDoc: DocItem = {
        id: "doc_shared_proj",
        title: "Shared Project Spec",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        projectId: "proj_cloud",
        groupId: null,
        visibility: "shared",
        grants: [],
        content: "Public to project",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      const friendGrantedDoc: DocItem = {
        id: "doc_friend_carol",
        title: "1:1 Doc for Carol",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        projectId: "proj_cloud",
        groupId: null,
        visibility: "private",
        grants: [
          {
            id: "g_carol",
            targetKind: "friend",
            targetId: "fr_carol",
            targetName: "Carol",
            access: "read",
          },
        ],
        content: "Shared only with Carol",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      snap.docs.push(privateProjDoc, sharedProjDoc, friendGrantedDoc);
    });

    const emptyCursor = {
      lastMessageCreatedAt: 0,
      pushedMessageIds: [],
      docUpdatedAtById: {},
      uploadedAttachments: {},
    };

    // project:<id> must NOT push private project doc, MUST push shared project doc
    const projPush = buildIncrementalPayloadForNamespace(store, "project:proj_cloud", now, emptyCursor);
    const projDocIds = projPush.payload.docs.map((d) => d.id);
    expect(projDocIds).not.toContain("doc_priv_proj");
    expect(projDocIds).not.toContain("doc_friend_carol");
    expect(projDocIds).toContain("doc_shared_proj");

    // friend:<id> MUST push friend-granted doc
    const friendPush = buildIncrementalPayloadForNamespace(store, "friend:fr_carol", now, emptyCursor);
    const friendDocIds = friendPush.payload.docs.map((d) => d.id);
    expect(friendDocIds).toContain("doc_friend_carol");
    expect(friendDocIds).not.toContain("doc_priv_proj");

    // Tombstone check: write deleted-docs.json and verify mergeRemoteEnvelopesIntoStore does NOT resurrect deleted doc
    const tombstoneTs = now + 10_000;
    fs.writeFileSync(
      path.join(dir, "deleted-docs.json"),
      JSON.stringify({ doc_deleted_zombie: tombstoneTs }),
      "utf8",
    );

    const remoteEnvelope: CloudSyncEnvelopePayload = {
      version: 1,
      namespace: "owner:self",
      senderId: "remote-device",
      syncedAt: now + 5000,
      messages: [],
      docs: [
        {
          id: "doc_deleted_zombie",
          title: "Zombie Doc",
          kind: "doc",
          visibility: "private",
          grants: [],
          summary: "Should never resurrect",
          content: "Should never resurrect",
          updatedAt: tombstoneTs - 1000,
        },
        {
          id: "doc_remote_sheet",
          title: "Q4 Budget",
          kind: "sheet",
          projectId: "proj_cloud",
          groupId: null,
          visibility: "shared",
          grants: [{ id: "g_1", targetKind: "project", targetId: "proj_cloud", targetName: "Cloud", access: "write" }],
          summary: "Budget sheet",
          content: "",
          sheets: [
            {
              id: "tab_1",
              title: "Summary",
              frozenRows: 1,
              frozenCols: 0,
              colWidths: {},
              rows: [
                [{ raw: "Item" }, { raw: "Amount" }],
                [{ raw: "Infra" }, { raw: "1200" }],
              ],
            },
          ],
          updatedAt: now + 20_000,
        },
      ],
    };

    const merged = mergeRemoteEnvelopesIntoStore(store, [remoteEnvelope], {});
    expect(merged).toBe(1);

    const afterSnap = store.getSnapshot();
    expect(afterSnap.docs.find((d) => d.id === "doc_deleted_zombie")).toBeUndefined();

    const mergedSheet = afterSnap.docs.find((d) => d.id === "doc_remote_sheet");
    expect(mergedSheet).toBeTruthy();
    expect(mergedSheet?.kind).toBe("sheet");
    expect(mergedSheet?.visibility).toBe("shared");
    expect(mergedSheet?.grants.length).toBe(1);
    expect(mergedSheet?.sheets?.[0]?.title).toBe("Summary");
    expect(mergedSheet?.sheets?.[0]?.rows?.[1]?.[1]?.raw).toBe("1200");
  });

  it("Test 3: shareDoc with 1:1 friend grant keeps visibility private, and canPeerWriteExistingDoc blocks read-only project member", () => {
    const { store, dir } = makeTempStore();
    tempDirs.push(dir);
    const now = Date.now();
    const daveNodeId = "iroh://dave44444444444444444444444444444444444444444444444444444444";

    store.mutate("setup_doc_share_audit", (snap) => {
      snap.me.irohNodeId = "iroh://owner000000000000000000000000000000000000000000000000000000000";
      snap.friends.push({
        id: "fr_dave",
        name: "Dave",
        irohNodeId: daveNodeId,
        status: "online",
        dmThreadId: "thr_dm_dave",
        addedAt: now,
        lastSeenAt: now,
      });
      snap.projects.push({
        id: "proj_team",
        name: "Team",
        description: "",
        sharedMarkdown: "",
        ownerNodeId: snap.me.irohNodeId,
        memberFriendIds: ["fr_dave"],
        botIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: true,
          allowMemberExport: true,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      });
      snap.docs.push({
        id: "doc_private_in_team",
        title: "Owner Private Draft",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerNodeId: snap.me.irohNodeId,
        projectId: "proj_team",
        groupId: null,
        visibility: "private",
        grants: [],
        content: "Private draft",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      });
    });

    const crud = handleAssetAndStudioMutations(store);
    // Grant 1:1 read access to Dave without specifying visibility -> MUST stay "private"
    const res = crud.shareDoc("doc_private_in_team", {
      accessGrants: [
        {
          id: "g_dave_ro",
          targetKind: "friend",
          targetId: "fr_dave",
          targetName: "Dave",
          access: "read",
        },
      ],
    });
    expect(res.ok).toBe(true);
    expect(res.doc.visibility).toBe("private");

    // Even if doc is later shared with the project, Dave's explicit read-only grant MUST block remote writes
    store.mutate("flip_shared_for_ro_check", (snap) => {
      const d = snap.docs.find((x) => x.id === "doc_private_in_team")!;
      d.visibility = "shared";
    });
    const snap = store.getSnapshot();
    const doc = snap.docs.find((x) => x.id === "doc_private_in_team")!;
    const dave = snap.friends.find((f) => f.id === "fr_dave")!;
    expect(
      canPeerWriteExistingDoc(snap, doc, dave, "dave44444444444444444444444444444444444444444444444444444444"),
    ).toBe(false);
  });

  it("Test 4: evaluateBotCustomGuardrails hard-blocks deny rules and gates confirm rules", () => {
    const bot: Pick<Bot, "callPolicy"> = {
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: true,
        allowMiniAppWrite: true,
        allowBrowserControl: true,
        allowOsControl: true,
        exposeOwnerPrivateMemoryInGroups: false,
        customGuardrails: [
          {
            id: "gr_1",
            name: "资金交易",
            description: "禁止任何转账或下单操作",
            policy: "deny",
          },
          {
            id: "gr_2",
            name: "删除数据",
            description: "删除前必须人工确认",
            policy: "confirm",
          },
        ],
      },
    };

    const denyEval = evaluateBotCustomGuardrails(bot, "trade_execute", "执行资金交易转账");
    expect(denyEval.policy).toBe("deny");
    expect(denyEval.ruleName).toBe("资金交易");

    const confirmEval = evaluateBotCustomGuardrails(bot, "delete_record", "删除数据表记录");
    expect(confirmEval.policy).toBe("confirm");
    expect(confirmEval.ruleName).toBe("删除数据");

    const allowEval = evaluateBotCustomGuardrails(bot, "doc_read", "读取周报内容");
    expect(allowEval.policy).toBe("allow");

    // Verify invokeRegisteredTool hard-blocks a matching deny guardrail
    const { store, dir } = makeTempStore();
    tempDirs.push(dir);
    let targetBotId = "";
    let targetDocId = "";
    store.mutate("attach_guardrail_to_bot", (snap) => {
      const now = Date.now();
      let b = snap.bots[0];
      if (!b) {
        b = {
          id: "bot_guardrail_test",
          name: "Guardrail Bot",
          title: "Auditor",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          ownerDeviceName: "Mac",
          dmThreadId: "thr_bot_guardrail",
          engine: "claude",
          model: "claude-sonnet-4",
          systemPrompt: "",
          memoryGeneral: "",
          memoryOwnerPrivate: "",
          skillIds: [],
          mcpIds: [],
          callPolicy: {
            allowedCallers: ["*"],
            allowChatAndRead: true,
            allowDocAndSheetWrite: true,
            allowShellExecution: true,
            allowMiniAppWrite: true,
            allowBrowserControl: true,
            allowOsControl: true,
            exposeOwnerPrivateMemoryInGroups: false,
          },
          createdAt: now,
          updatedAt: now,
        } as unknown as Bot;
        snap.bots.push(b);
      }
      targetBotId = b.id;
      b.callPolicy.allowDocAndSheetWrite = true;
      b.callPolicy.customGuardrails = [
        { id: "gr_deny_edit", name: "doc_edit", description: "禁止编辑文档", policy: "deny" },
      ];
      snap.docs.push({
        id: "doc_guardrail_test",
        title: "Protected Doc",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        visibility: "private",
        grants: [],
        content: "Original",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      });
      targetDocId = "doc_guardrail_test";
    });

    const toolRes = invokeRegisteredTool(store, {
      tool: "doc_edit",
      botId: targetBotId,
      callerUserId: store.getSnapshot().me.id,
      args: { docId: targetDocId, content: "Overwritten", summary: "edit doc" },
    });
    expect(toolRes.ok).toBe(false);
    expect(toolRes.code).toBe("BOT_CUSTOM_GUARDRAIL_DENIED");
  });

  it("Test 5: POST /api/fs/open-path validates path cleanly (400 missing, 404 non-existent, 403 app bundle)", async () => {
    const missingRes = await api<{ ok: boolean; error?: string }>(baseUrl, "/api/fs/open-path", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(missingRes.status).toBe(400);
    expect(missingRes.body.ok).toBe(false);

    const notFoundRes = await api<{ ok: boolean; error?: string }>(baseUrl, "/api/fs/open-path", {
      method: "POST",
      body: JSON.stringify({ path: "/tmp/3pace-definitely-does-not-exist-v031-999999" }),
    });
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body.ok).toBe(false);

    const protectedRes = await api<{ ok: boolean; error?: string }>(baseUrl, "/api/fs/open-path", {
      method: "POST",
      body: JSON.stringify({ path: "/Applications/3pace.app/Contents/Info.plist" }),
    });
    expect(protectedRes.status).toBe(403);
    expect(protectedRes.body.ok).toBe(false);
  });
});
