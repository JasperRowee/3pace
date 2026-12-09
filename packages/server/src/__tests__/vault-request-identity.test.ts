import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { handleVaultRoute } from "../routes-vault.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { classifyRequestOrigin, type RemoteAccessConfig } from "../runtime/remote-access.ts";
import { resolveRequestActor } from "../vault/doc-access.ts";

/**
 * Track 0 round 4 #1: with the default `requireLanAuth: false` an unpaired LAN request passes the outer
 * gate. The vault must NOT treat it as the local owner: writes need loopback, the pair token, or a signed
 * bot session — and a bot session keeps its own constraints.
 */
const PAIR = "pair-token-for-tests-0123456789abcdef";
const cfg: RemoteAccessConfig = { tunnelEnabled: false, customDomain: "", pairToken: PAIR, requireLanAuth: false, remoteControlEnabled: false };
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function fakeReq(ip: string, headers: Record<string, string> = {}): IncomingMessage {
  return { socket: { remoteAddress: ip }, headers } as unknown as IncomingMessage;
}

async function call(store: ThreePaceStore, method: string, p: string, req: IncomingMessage) {
  let status = 0;
  let body: Record<string, unknown> = {};
  const url = new URL(`http://h${p}`);
  const handled = await handleVaultRoute({
    method,
    pathname: url.pathname,
    url,
    req,
    res: {} as ServerResponse,
    store,
    remoteAccess: cfg,
    readBody: async () => ({}),
    sendJson: (_res, s, payload) => {
      status = s;
      body = payload as Record<string, unknown>;
    },
    matchPath: (pathname, pattern) => {
      const a = pathname.split("/");
      const b = pattern.split("/");
      if (a.length !== b.length) return null;
      const out: Record<string, string> = {};
      for (let i = 0; i < a.length; i++) {
        if (b[i]!.startsWith(":")) out[b[i]!.slice(1)] = decodeURIComponent(a[i]!);
        else if (a[i] !== b[i]) return null;
      }
      return out;
    },
  });
  expect(handled).toBe(true);
  return { status, body };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-ident-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  const crud = handleAssetAndStudioMutations(store);
  const doc = crud.createDoc({ title: "身份", kind: "doc", content: "one" }).doc;
  store.mutate("tool:doc_edit", (snap) => {
    snap.docs.find((d) => d.id === doc.id)!.content = "two";
  });
  const first = store.vault!.listVersions(doc.id).find((v) => v.seq === 1)!;
  const trashed = crud.createDoc({ title: "回收", kind: "doc", content: "x" }).doc;
  crud.deleteDoc(trashed.id);
  return { store, crud, doc, first, trashed };
}
const content = (store: ThreePaceStore, id: string) => store.getSnapshot().docs.find((d) => d.id === id)!.content;

describe("classifyRequestOrigin", () => {
  it("separates loopback, paired, unpaired LAN and proxied requests", () => {
    const u = new URL("http://h/api/trash");
    expect(classifyRequestOrigin(fakeReq("127.0.0.1"), u, cfg)).toBe("loopback");
    expect(classifyRequestOrigin(fakeReq("192.168.1.20"), u, cfg)).toBe("lan_unpaired");
    expect(classifyRequestOrigin(fakeReq("192.168.1.20", { authorization: `Bearer ${PAIR}` }), u, cfg)).toBe("paired");
    expect(classifyRequestOrigin(fakeReq("192.168.1.20", { authorization: "Bearer wrong" }), u, cfg)).toBe("lan_unpaired");
    expect(classifyRequestOrigin(fakeReq("127.0.0.1", { "x-forwarded-for": "8.8.8.8" }), u, cfg)).toBe("external");
  });
});

describe("unpaired LAN requests are not the local owner", () => {
  it("cannot restore a version or purge the trash", async () => {
    const { store, doc, first, trashed } = setup();
    const lan = fakeReq("192.168.1.20");
    const restore = await call(store, "POST", `/api/docs/${doc.id}/versions/${first.id}/restore`, lan);
    expect(restore.status).toBe(401);
    expect(restore.body).toMatchObject({ ok: false, code: "PAIRING_REQUIRED" });
    expect(content(store, doc.id)).toBe("two");

    const purge = await call(store, "DELETE", `/api/trash/${trashed.id}`, lan);
    expect(purge.status).toBe(401);
    expect(store.vault!.getTrashGroup(trashed.id)).toHaveLength(1);

    const trashRestore = await call(store, "POST", `/api/trash/${trashed.id}/restore`, lan);
    expect(trashRestore.status).toBe(401);
    expect(store.getSnapshot().docs.some((d) => d.id === trashed.id)).toBe(false);
    expect(resolveRequestActor(store.getSnapshot(), lan, new URL("http://h/api/trash"), cfg).isLocal).toBe(false);
  });

  it("the same requests succeed with the pair token, and from loopback", async () => {
    const { store, doc, first, trashed } = setup();
    const paired = fakeReq("192.168.1.20", { authorization: `Bearer ${PAIR}` });
    expect((await call(store, "POST", `/api/docs/${doc.id}/versions/${first.id}/restore`, paired)).body.ok).toBe(true);
    expect(content(store, doc.id)).toBe("one");
    expect((await call(store, "DELETE", `/api/trash/${trashed.id}`, fakeReq("127.0.0.1"))).body.ok).toBe(true);
    expect(store.vault!.getTrashGroup(trashed.id)).toHaveLength(0);
  });
});

describe("signed bot sessions keep the bot's constraints", () => {
  function withBot(store: ThreePaceStore, allowWrite: boolean): string {
    return store.mutate("bot_policy", (snap) => {
      let bot = snap.bots.find((b) => b.id === "bot_vault_test");
      if (!bot) {
        bot = {
          id: "bot_vault_test",
          name: "测试 Bot",
          ownerId: snap.me.id,
          dmThreadId: "th_dm_bot_vault_test",
          busy: false,
          skillIds: [],
          callPolicy: {
            allowedCallers: ["*"],
            allowChatAndRead: true,
            allowDocAndSheetWrite: true,
            allowShellExecution: false,
            allowMiniAppWrite: false,
            allowBrowserControl: false,
            exposeOwnerPrivateMemoryInGroups: false,
          },
          createdAt: Date.now(),
        } as unknown as Bot;
        snap.bots.push(bot);
      }
      bot.callPolicy = { ...bot.callPolicy, allowDocAndSheetWrite: allowWrite };
      return bot.id;
    });
  }

  it("a bot can never permanently purge — that needs the human's approval", async () => {
    const { store, trashed } = setup();
    const botId = withBot(store, true);
    const req = fakeReq("127.0.0.1", { [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") });
    const out = await call(store, "DELETE", `/api/trash/${trashed.id}`, req);
    expect(out.body).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(store.vault!.getTrashGroup(trashed.id)).toHaveLength(1);
  });

  it("a bot without doc-write permission cannot restore versions", async () => {
    const { store, doc, first } = setup();
    const botId = withBot(store, false);
    const req = fakeReq("127.0.0.1", { [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") });
    const out = await call(store, "POST", `/api/docs/${doc.id}/versions/${first.id}/restore`, req);
    expect(out.body).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(content(store, doc.id)).toBe("two");

    withBot(store, true);
    expect((await call(store, "POST", `/api/docs/${doc.id}/versions/${first.id}/restore`, req)).body.ok).toBe(true);
  });
});
