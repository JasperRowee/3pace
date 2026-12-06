import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer } from "../index.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import { rewriteMiniAppProxyHtml } from "../routes-p2p-miniapp.ts";
import { renderDocToPrintHtml } from "../runtime/pdf-export.ts";

describe("v0.4.2 Server Polish Wave (Share, P2P Tombstones, MiniApp SDK, Custom A4 PDF)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v042-share-sdk-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("Deliverable 1: /api/share/ingest-files omits redundant fallback text", () => {
    it("posts attachments with empty text when no text/url is provided", async () => {
      const sampleTxt = path.join(tmpDir, "spec.txt");
      fs.writeFileSync(sampleTxt, "Hello attachment without text", "utf8");

      const app = await startThreePaceServer({ dataDir: tmpDir, port: 0, host: "127.0.0.1" });
      const threadId = "th_share_clean_test";
      app.store.mutate("seed_thread", (snap) => {
        snap.threads.push({
          id: threadId,
          kind: "friend_dm",
          targetId: "fr_share_1",
          title: "Share Target",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: Date.now(),
        });
      });

      try {
        const res = await fetch(`${app.baseUrl}/api/share/ingest-files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            threadId,
            filePaths: [sampleTxt],
          }),
        });
        const json = (await res.json()) as {
          ok: boolean;
          uploadedCount: number;
          message: { id: string; text: string; attachments?: Array<{ name: string }> };
        };
        expect(res.status, JSON.stringify(json)).toBe(200);
        expect(json.ok).toBe(true);
        expect(json.uploadedCount).toBe(1);
        expect(json.message.text).toBe("");
        expect(json.message.text).not.toContain("分享了");
        expect(json.message.attachments).toHaveLength(1);
        expect(json.message.attachments?.[0]?.name).toBe("spec.txt");
      } finally {
        await app.close();
      }
    });
  });

  describe("Deliverable 2: Message Deletion Tombstones & Sender Identity Guard", () => {
    it("persists deleted message IDs on DELETE and blocks P2P resurrection across restarts", async () => {
      const app = await startThreePaceServer({ dataDir: tmpDir, port: 0, host: "127.0.0.1" });
      const peerNodeId = "iroh://peer-alpha-node-id-0001";
      const dmThreadId = "th_dm_peer_alpha";
      const msgId = "msg_to_delete_001";

      app.store.mutate("seed_friend_and_msg", (snap) => {
        snap.friends.push({
          id: "fr_alpha",
          name: "Alpha",
          irohNodeId: peerNodeId,
          status: "online",
          dmThreadId,
          addedAt: Date.now(),
        });
        snap.threads.push({
          id: dmThreadId,
          kind: "friend_dm",
          targetId: "fr_alpha",
          title: "Alpha",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "Original text",
          lastMessageAt: Date.now(),
        });
        snap.messagesByThread[dmThreadId] = [
          {
            id: msgId,
            threadId: dmThreadId,
            role: "user",
            kind: "text",
            senderUserId: snap.me.id,
            senderName: snap.me.name,
            text: "Original text",
            createdAt: Date.now() - 1000,
          },
        ];
      });

      try {
        const delRes = await fetch(
          `${app.baseUrl}/api/threads/${encodeURIComponent(dmThreadId)}/messages/${encodeURIComponent(msgId)}`,
          { method: "DELETE" },
        );
        expect(delRes.status).toBe(200);

        const persisted = app.store.getKv<string[]>("deleted_message_ids") ?? [];
        expect(persisted).toContain(msgId);

        // Simulate reboot: fresh P2pSyncCoordinator reading same SQLite store
        const rebootedSync = new P2pSyncCoordinator(app.store);
        const replay = rebootedSync.handleIncomingEnvelope({
          version: 1,
          envelopeId: "env_resurrect_1",
          fromNodeId: peerNodeId,
          threadId: dmThreadId,
          threadKind: "friend_dm",
          message: {
            id: msgId,
            threadId: dmThreadId,
            role: "user",
            kind: "text",
            senderUserId: "fr_alpha",
            senderName: "Alpha",
            text: "Original text",
            createdAt: Date.now(),
          },
          sentAt: Date.now(),
          signature: "sig",
        });

        expect(replay.ok).toBe(true);
        expect(replay.deduplicated).toBe(true);
        const remaining = app.store.getSnapshot().messagesByThread[dmThreadId] ?? [];
        expect(remaining.some((m) => m.id === msgId)).toBe(false);
      } finally {
        await app.close();
      }
    });

    it("caps persisted deleted_message_ids at 5000 most recent entries", () => {
      const store = new ThreePaceStore(tmpDir);
      try {
        const sync = new P2pSyncCoordinator(store);
        for (let i = 0; i < 5005; i += 1) {
          sync.recordDeletedMessageId(`msg_cap_${i}`);
        }
        const ids = sync.getDeletedMessageIds();
        expect(ids).toHaveLength(5000);
        expect(ids[0]).toBe("msg_cap_5");
        expect(ids[ids.length - 1]).toBe("msg_cap_5004");
        expect(sync.isMessageDeleted("msg_cap_0")).toBe(false);
        expect(sync.isMessageDeleted("msg_cap_5004")).toBe(true);
      } finally {
        store.close();
      }
    });

    it("preserves role: 'user' and never marks our own echoed message as remote friend", () => {
      const store = new ThreePaceStore(tmpDir);
      try {
        const peerNodeId = "iroh://peer-beta-node-id-0002";
        const myNodeId = "iroh://my-own-node-id-9999";
        const dmThreadId = "th_dm_peer_beta";

        store.mutate("seed_identity_guard", (snap) => {
          snap.me.irohNodeId = myNodeId;
          snap.friends.push({
            id: "fr_beta",
            name: "Beta",
            irohNodeId: peerNodeId,
            status: "online",
            dmThreadId,
            addedAt: Date.now(),
          });
          snap.threads.push({
            id: dmThreadId,
            kind: "friend_dm",
            targetId: "fr_beta",
            title: "Beta",
            pinned: false,
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: Date.now(),
          });
        });

        const sync = new P2pSyncCoordinator(store);
        const echoedMsg = {
          id: "msg_echoed_self_001",
          threadId: dmThreadId,
          role: "user",
          senderUserId: "remote_alias_id",
          senderNodeId: myNodeId,
          senderName: "Me",
          text: "Echoed back from peer",
          createdAt: Date.now(),
        } as Message & { senderNodeId?: string };

        const res = sync.handleIncomingEnvelope({
          version: 1,
          envelopeId: "env_echo_1",
          fromNodeId: peerNodeId,
          senderNodeId: myNodeId,
          threadId: dmThreadId,
          threadKind: "friend_dm",
          message: echoedMsg,
          sentAt: Date.now(),
          signature: "sig",
        });

        expect(res.ok).toBe(true);
        expect(res.deduplicated).toBe(false);
        const inserted = (store.getSnapshot().messagesByThread[dmThreadId] ?? []).find(
          (m) => m.id === "msg_echoed_self_001",
        );
        expect(inserted).toBeTruthy();
        expect(inserted?.role).toBe("user");
        expect(inserted?.isRemoteFriend).toBe(false);
        expect(inserted?.senderUserId).toBe(store.getSnapshot().me.id);
        const thread = store.getSnapshot().threads.find((t) => t.id === dmThreadId);
        expect(thread?.unreadCount).toBe(0);
      } finally {
        store.close();
      }
    });
  });

  describe("Deliverable 3: window.threePaceApp MiniApp SDK & Per-User Settings API", () => {
    it("serves sdk-context and per-user settings CRUD persisted in SQLite KV", async () => {
      const app = await startThreePaceServer({ dataDir: tmpDir, port: 0, host: "127.0.0.1" });
      const appId = "app_sdk_demo";
      const myNodeId = "iroh://sdk-owner-node-001";

      app.store.mutate("seed_miniapp_sdk", (snap) => {
        snap.me.irohNodeId = myNodeId;
        snap.me.name = "Alice";
        snap.me.avatarUrl = "https://example.com/alice.png";
        snap.miniApps.push({
          id: appId,
          name: "Kanban MiniApp",
          description: "Team board",
          kind: "url",
          url: "http://127.0.0.1:4123",
          projectId: "proj_sdk_1",
          readDefaultAllow: true,
          writeRequiresConfirmCard: false,
          sessionSignedIn: false,
          stateData: { counter: 42 },
          stateUpdatedAt: 1700000000000,
          updatedAt: Date.now(),
        });
      });

      try {
        // 1. Initial GET user-settings is empty
        const getEmpty = await fetch(`${app.baseUrl}/api/mini-apps/${appId}/user-settings`);
        const emptyJson = (await getEmpty.json()) as { ok: boolean; settings: Record<string, unknown> };
        expect(getEmpty.status).toBe(200);
        expect(emptyJson).toEqual({ ok: true, settings: {} });

        // 2. PATCH user-settings merges & persists to KV
        const patch1 = await fetch(`${app.baseUrl}/api/mini-apps/${appId}/user-settings`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ theme: "dark", compact: true }),
        });
        const patch1Json = (await patch1.json()) as { ok: boolean; settings: Record<string, unknown> };
        expect(patch1.status).toBe(200);
        expect(patch1Json).toEqual({ ok: true, settings: { theme: "dark", compact: true } });

        const patch2 = await fetch(`${app.baseUrl}/api/mini-apps/${appId}/user-settings`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fontSize: 15 }),
        });
        const patch2Json = (await patch2.json()) as { ok: boolean; settings: Record<string, unknown> };
        expect(patch2.status).toBe(200);
        expect(patch2Json).toEqual({ ok: true, settings: { theme: "dark", compact: true, fontSize: 15 } });

        // Verify persisted under miniapp_user_settings[`${appId}::${myRawNodeId}`]
        const activeNodeId = app.store.getSnapshot().me.irohNodeId;
        const activeRawNodeId = activeNodeId.replace(/^iroh:\/\//i, "").split(/[/?#]/)[0]!.trim();
        const kv = app.store.getKv<Record<string, Record<string, unknown>>>("miniapp_user_settings") ?? {};
        expect(kv[`${appId}::${activeRawNodeId}`]).toEqual({ theme: "dark", compact: true, fontSize: 15 });

        // 3. GET sdk-context returns user, app, sharedState, and userSettings
        const ctxRes = await fetch(`${app.baseUrl}/api/mini-apps/${appId}/sdk-context`);
        const ctxJson = (await ctxRes.json()) as {
          ok: boolean;
          user: { nodeId: string; name: string; avatarUrl: string | null; isOwner: boolean; role: string };
          app: { id: string; name: string; projectId: string | null };
          sharedState: Record<string, unknown>;
          userSettings: Record<string, unknown>;
        };
        expect(ctxRes.status).toBe(200);
        expect(ctxJson.ok).toBe(true);
        expect(ctxJson.user).toEqual({
          nodeId: activeNodeId,
          name: "Alice",
          avatarUrl: "https://example.com/alice.png",
          isOwner: true,
          role: "owner",
        });
        expect(ctxJson.app).toEqual({
          id: appId,
          name: "Kanban MiniApp",
          projectId: "proj_sdk_1",
        });
        expect(ctxJson.sharedState).toEqual({ counter: 42 });
        expect(ctxJson.userSettings).toEqual({ theme: "dark", compact: true, fontSize: 15 });

        // 4. 404 on unknown appId
        const missingRes = await fetch(`${app.baseUrl}/api/mini-apps/app_missing/sdk-context`);
        expect(missingRes.status).toBe(404);
      } finally {
        await app.close();
      }
    });

    it("injects window.threePaceApp SDK into MiniApp proxy HTML using unrewritten origFetch", () => {
      const html = "<!doctype html><html><head><title>App</title></head><body><h1>Hi</h1></body></html>";
      const rewritten = rewriteMiniAppProxyHtml(html, "/api/mini-apps/app_demo_1/proxy", "tok_123", "app_demo_1");

      expect(rewritten).toContain("window.threePaceApp={");
      expect(rewritten).toContain('version:"1.0"');
      expect(rewritten).toContain('var A="app_demo_1"');
      expect(rewritten).toContain('"/api/mini-apps/"+EA+"/sdk-context"');
      expect(rewritten).toContain('"/api/mini-apps/"+EA+"/state"');
      expect(rewritten).toContain('"/api/mini-apps/"+EA+"/user-settings"');
      expect(rewritten).toContain("origFetch.call(window,addTok(path),opts)");
      expect(rewritten).toContain("shared:{");
      expect(rewritten).toContain("settings:{");
      expect(rewritten).toContain("subscribe:function");
    });
  });

  describe("Deliverable 4: Custom 1:1 A4 HTML Support in pdf_template Export", () => {
    it("renders custom_html JSON payload directly, strips contenteditable, and injects @page when missing", () => {
      const doc: DocItem = {
        id: "doc_custom_a4_1",
        title: "Custom Brochure",
        kind: "pdf_template",
        content: JSON.stringify({
          mode: "custom_html",
          customHtml:
            '<!DOCTYPE html><html><head><title>Brochure</title></head><body><h1 contenteditable="true">Custom A4</h1><p contenteditable>Editable</p></body></html>',
        }),
        updatedAt: Date.now(),
        createdAt: Date.now(),
      } as DocItem;

      const html = renderDocToPrintHtml(doc);
      expect(html).toContain("<h1>Custom A4</h1>");
      expect(html).toContain("<p>Editable</p>");
      expect(html).not.toContain("contenteditable");
      expect(html).toContain("@page { size: A4; margin: 0; }");
      // Must NOT wrap in generic invoice template
      expect(html).not.toContain("tpl-banner");
      expect(html).not.toContain("doc-shell");
    });

    it("preserves existing @page rule without injecting a duplicate and supports raw HTML documents", () => {
      const rawHtmlDoc: DocItem = {
        id: "doc_raw_a4_2",
        title: "Raw HTML Poster",
        kind: "pdf_template",
        content:
          '<!doctype html><html><head><style>@page { size: A4; margin: 10mm; }</style></head><body contenteditable="plaintext-only"><div>Poster</div></body></html>',
        updatedAt: Date.now(),
        createdAt: Date.now(),
      } as DocItem;

      const html = renderDocToPrintHtml(rawHtmlDoc);
      expect(html).toContain("<body><div>Poster</div></body>");
      expect(html).not.toContain("contenteditable");
      const pageMatches = html.match(/@page\b/gi) ?? [];
      expect(pageMatches).toHaveLength(1);
      expect(html).toContain("margin: 10mm");
      expect(html).not.toContain("tpl-banner");
    });
  });
});
