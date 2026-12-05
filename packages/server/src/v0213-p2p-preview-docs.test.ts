import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autoAttachBotFileLinks } from "./ai/runner.ts";
import { ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { P2pSyncCoordinator } from "./p2p/sync.ts";
import { rewriteMiniAppProxyHtml } from "./routes-p2p-miniapp.ts";

describe("v0.2.13 P2P preview, SW disable shim, and doc delete tombstones", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer | null = null;
  let upstreamSrv: http.Server | null = null;

  beforeEach(() => {
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v0213-"));
  });

  afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = null;
    }
    if (upstreamSrv) {
      await new Promise<void>((resolve) => upstreamSrv!.close(() => resolve()));
      upstreamSrv = null;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("Proxy HTML shim disables navigator.serviceWorker.register and unregisters proxy-scoped SWs", async () => {
    // 1. Direct unit check on rewriteMiniAppProxyHtml
    const rewritten = rewriteMiniAppProxyHtml(
      "<!doctype html><html><head><title>Mask Lab</title></head><body><script src=\"/app.js\"></script></body></html>",
      "/api/mini-apps/app_masklab/proxy",
      "tok_test_123",
    );
    expect(rewritten).toContain("navigator.serviceWorker.getRegistrations");
    expect(rewritten).toContain("r.unregister()");
    expect(rewritten).toContain("navigator.serviceWorker.register=function()");
    expect(rewritten).toContain("unregister:function(){return Promise.resolve(true);}");
    expect(rewritten).toContain("/api/mini-apps/app_masklab/proxy/app.js?token=tok_test_123");

    // 2. End-to-end check through GET /api/mini-apps/:id/proxy
    upstreamSrv = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><head><title>Mask Lab</title></head><body>OK</body></html>");
    });
    await new Promise<void>((resolve) => upstreamSrv!.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstreamSrv.address() as AddressInfo).port;

    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
    const createRes = await fetch(`${srv.baseUrl}/api/mini-apps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "app_masklab_test",
        name: "Mask Lab",
        url: `http://127.0.0.1:${upstreamPort}/`,
      }),
    });
    expect(createRes.status).toBe(200);

    const proxyRes = await fetch(`${srv.baseUrl}/api/mini-apps/app_masklab_test/proxy/`);
    expect(proxyRes.status).toBe(200);
    const html = await proxyRes.text();
    expect(html).toContain("navigator.serviceWorker.register=function()");
    expect(html).toContain("navigator.serviceWorker.getRegistrations");
  });

  it("P2P doc delete tombstone persists and prevents resurrecting a deleted doc on subsequent incoming sync", async () => {
    const store = new ThreePaceStore(tmpDir);
    const peerNodeId = "iroh://peer_tombstone_node_001";
    const now = Date.now();

    store.mutate("seed_tombstone_test", (snap) => {
      snap.friends.push({
        id: "fr_tomb_1",
        name: "Peer Alice",
        note: "",
        avatarUrl: null,
        irohNodeId: peerNodeId,
        status: "online",
        dmThreadId: "thr_dm_fr_tomb_1",
        addedAt: now,
      });
      snap.projects.push({
        id: "proj_tomb_1",
        name: "Tombstone Project",
        description: "",
        sharedMarkdown: "",
        memberFriendIds: ["fr_tomb_1"],
        botIds: [],
        memberBotIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: false,
          allowMemberExport: false,
          allowExternalShare: false,
        },
        ownerNodeId: peerNodeId,
        createdAt: now,
        updatedAt: now,
      });
      snap.docs.push({
        id: "doc_tomb_1",
        title: "Shared Spec",
        kind: "doc",
        projectId: "proj_tomb_1",
        groupId: null,
        visibility: "shared",
        content: "v1",
        ownerId: "fr_tomb_1",
        ownerName: "Peer Alice",
        ownerNodeId: peerNodeId,
        grants: [],
        createdBy: "person",
        createdAt: now - 5_000,
        updatedAt: now - 5_000,
      });
    });

    const sync = new P2pSyncCoordinator(store);

    // Incoming delete sync removes doc and writes deleted-docs.json tombstone
    const deletedAt = now;
    const delRes = sync.handleIncomingDocSync(
      {
        fromNodeId: peerNodeId,
        deleted: true,
        docId: "doc_tomb_1",
        projectId: "proj_tomb_1",
        deletedAt,
      },
      peerNodeId,
    );
    expect(delRes.ok).toBe(true);
    expect(delRes.deleted).toBe(true);
    expect(store.getSnapshot().docs.find((d) => d.id === "doc_tomb_1")).toBeUndefined();

    const tombstoneFile = path.join(tmpDir, "deleted-docs.json");
    expect(fs.existsSync(tombstoneFile)).toBe(true);
    const savedTombstones = JSON.parse(fs.readFileSync(tombstoneFile, "utf8")) as Record<string, number>;
    expect(savedTombstones.doc_tomb_1).toBe(deletedAt);

    // Subsequent incoming doc sync with updatedAt <= deletedAt must NOT resurrect the doc
    const resurrectRes = sync.handleIncomingDocSync(
      {
        fromNodeId: peerNodeId,
        doc: {
          id: "doc_tomb_1",
          title: "Shared Spec",
          kind: "doc",
          projectId: "proj_tomb_1",
          visibility: "shared",
          content: "stale resurrection",
          updatedAt: deletedAt - 1000,
        },
      },
      peerNodeId,
    );
    expect(resurrectRes.ok).toBe(true);
    expect(resurrectRes.skippedStale).toBe(true);
    expect(store.getSnapshot().docs.find((d) => d.id === "doc_tomb_1")).toBeUndefined();

    // Even a fresh coordinator loading deleted-docs.json from disk must block resurrection on reconcile/project invite
    const syncReloaded = new P2pSyncCoordinator(store);
    const inviteRes = syncReloaded.handleIncomingProjectInvite(
      {
        fromNodeId: peerNodeId,
        project: {
          id: "proj_tomb_1",
          name: "Tombstone Project",
        },
        docs: [
          {
            id: "doc_tomb_1",
            title: "Shared Spec",
            kind: "doc",
            projectId: "proj_tomb_1",
            visibility: "shared",
            content: "reconcile resurrection",
            updatedAt: deletedAt,
          },
        ],
      },
      peerNodeId,
      { fromReconcile: true },
    );
    expect(inviteRes.ok).toBe(true);
    expect(store.getSnapshot().docs.find((d) => d.id === "doc_tomb_1")).toBeUndefined();
  });

  it("handleIncomingPeerFileRequest serves a file referenced in a shared message and rejects unreferenced files", () => {
    const store = new ThreePaceStore(tmpDir);
    const peerNodeId = "iroh://peer_file_node_002";
    const now = Date.now();

    const referencedFile = path.join(tmpDir, "preview-chart.png");
    const unreferencedFile = path.join(tmpDir, "secret-notes.txt");
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(referencedFile, pngBytes);
    fs.writeFileSync(unreferencedFile, "top secret content", "utf8");

    store.mutate("seed_peer_file_test", (snap) => {
      snap.friends.push({
        id: "fr_file_1",
        name: "Peer Bob",
        note: "",
        avatarUrl: null,
        irohNodeId: peerNodeId,
        status: "online",
        dmThreadId: "thr_dm_fr_file_1",
        addedAt: now,
      });
      snap.threads.push({
        id: "thr_dm_fr_file_1",
        kind: "friend_dm",
        targetId: "fr_file_1",
        title: "Peer Bob",
        subtitle: "",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread.thr_dm_fr_file_1 = [
        {
          id: "msg_shared_file_1",
          threadId: "thr_dm_fr_file_1",
          role: "bot",
          kind: "text",
          senderBotId: "bot_assistant",
          senderName: "Assistant",
          text: `Here is your preview: [chart](file://${referencedFile})`,
          createdAt: now,
        },
      ];
    });

    const sync = new P2pSyncCoordinator(store);

    // 1. Explicitly referenced file succeeds
    const okRes = sync.handleIncomingPeerFileRequest(
      {
        fromNodeId: peerNodeId,
        filePath: referencedFile,
        messageId: "msg_shared_file_1",
      },
      peerNodeId,
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.fileName).toBe("preview-chart.png");
    expect(okRes.mimeType).toBe("image/png");
    expect(Buffer.from(okRes.base64!, "base64").equals(pngBytes)).toBe(true);

    // 2. Unreferenced file in the same directory is rejected
    const rejectRes = sync.handleIncomingPeerFileRequest(
      {
        fromNodeId: peerNodeId,
        filePath: unreferencedFile,
        messageId: "msg_shared_file_1",
      },
      peerNodeId,
    );
    expect(rejectRes.ok).toBe(false);
    expect(rejectRes.error).toMatch(/Forbidden|not referenced/i);

    // 3. Unknown peer is rejected
    const unknownRes = sync.handleIncomingPeerFileRequest(
      {
        fromNodeId: "iroh://stranger_node_999",
        filePath: referencedFile,
        messageId: "msg_shared_file_1",
      },
      "iroh://stranger_node_999",
    );
    expect(unknownRes.ok).toBe(false);

    // 4. Verify autoAttachBotFileLinks copies referenced media into attachments
    const botMsg: Message = {
      id: "msg_bot_auto_1",
      threadId: "thr_dm_fr_file_1",
      role: "bot",
      kind: "text",
      senderBotId: "bot_assistant",
      senderName: "Assistant",
      text: `Generated image: [chart](file://${referencedFile}) and ignored text: file://${unreferencedFile}`,
      createdAt: now,
    };
    autoAttachBotFileLinks(store, botMsg);
    expect(botMsg.attachments?.length).toBe(1);
    expect(botMsg.attachments?.[0]?.name).toBe("preview-chart.png");
    expect(botMsg.attachments?.[0]?.kind).toBe("image");
  });
});
