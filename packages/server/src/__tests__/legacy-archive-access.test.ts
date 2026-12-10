import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveActionCard } from "../chat-engine.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { handleVaultRoute } from "../routes-vault.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { LEGACY_ARCHIVE_FOLDER_TITLE } from "../vault/legacy-workbench-archive.ts";

/**
 * Track 0 round 5 #1: the real legacy-workbench archive (copies attachments + creates docs + provenance) must
 * pass the same doc-write authorization as the vault write routes. A bot without doc-write permission gets an
 * ActionCard instead of a write; approval releases it, denial / pending leave everything untouched.
 * Every store + fake HOME lives in its own temp dir.
 */
const PAIR = "pair-token-for-tests-0123456789abcdef";
const cfg: RemoteAccessConfig = { tunnelEnabled: false, customDomain: "", pairToken: PAIR, requireLanAuth: false, remoteControlEnabled: false };
const BOT = "bot_archive_test";
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
let home = "";
let workbench = "";

function tmp(prefix: string) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(d);
  return d;
}

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  home = tmp("tp-archive-access-home-");
  workbench = path.join(home, ".harness3", "workbench");
  fs.mkdirSync(workbench, { recursive: true });
  fs.writeFileSync(path.join(workbench, "notes.md"), "# 旧笔记");
  fs.writeFileSync(path.join(workbench, "data.csv"), "a,b\n1,2\n");
  fs.writeFileSync(path.join(workbench, "logo.png"), Buffer.from([1, 2, 3]));
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function fakeReq(ip: string, headers: Record<string, string> = {}): IncomingMessage {
  return { socket: { remoteAddress: ip }, headers } as unknown as IncomingMessage;
}

function setup(allowWrite: boolean) {
  const store = new ThreePaceStore(tmp("tp-archive-access-data-"));
  stores.push(store);
  store.mutate("bot_policy", (snap) => {
    snap.bots.push({
      id: BOT,
      name: "归档 Bot",
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${BOT}`,
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: allowWrite,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
  return store;
}

const botReq = () => fakeReq("127.0.0.1", { [MCP_SESSION_HEADER]: issueMcpSessionToken(BOT, "") });

async function archive(store: ThreePaceStore, req: IncomingMessage, body: Record<string, unknown>) {
  let status = 0;
  let payload: Record<string, unknown> = {};
  const url = new URL("http://h/api/legacy/workbench/archive");
  const handled = await handleVaultRoute({
    method: "POST",
    pathname: url.pathname,
    url,
    req,
    res: {} as ServerResponse,
    store,
    remoteAccess: cfg,
    legacyHomeDir: home,
    readBody: async () => body,
    sendJson: (_res, s, p) => {
      status = s;
      payload = p as Record<string, unknown>;
    },
    matchPath: () => null,
  });
  expect(handled).toBe(true);
  return { status, body: payload };
}

const IMPORT = { dryRun: false, confirm: true };

/** Everything the archive could write: docs, provenance, attachment files, the run marker. */
function sideEffects(store: ThreePaceStore) {
  const attDir = path.join(store.dataDir, "attachments");
  return {
    docs: store.getSnapshot().docs.filter((d) => d.title === LEGACY_ARCHIVE_FOLDER_TITLE || ["notes.md", "data.csv", "logo.png"].includes(d.title)).length,
    provenance: (store.vault!["db"].prepare("SELECT COUNT(*) AS n FROM doc_provenance").get() as { n: number }).n,
    attachments: fs.existsSync(attDir) ? fs.readdirSync(attDir).length : 0,
    marker: store.getKv("legacy_workbench_archive_v1") ?? null,
  };
}
const NONE = { docs: 0, provenance: 0, attachments: 0, marker: null };

function cardOf(body: Record<string, unknown>) {
  return body.actionCard as { id: string; botId: string; status: string; boundOperation?: { tool: string } };
}

describe("legacy workbench archive · doc-write authorization", () => {
  it("the local user (loopback, no bot) imports directly", async () => {
    const store = setup(false);
    const out = await archive(store, fakeReq("127.0.0.1"), IMPORT);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, imported: 3 });
    expect(sideEffects(store).provenance).toBe(3);
  });

  it("a bot WITH doc-write permission imports directly (same rule as vault write routes)", async () => {
    const store = setup(true);
    const out = await archive(store, botReq(), IMPORT);
    expect(out.body).toMatchObject({ ok: true, imported: 3 });
  });

  it("a restricted bot: dry-run preview stays read-only and needs no card", async () => {
    const store = setup(false);
    const out = await archive(store, botReq(), { dryRun: true });
    expect(out.body).toMatchObject({ ok: true, dryRun: true, imported: 0 });
    expect((out.body.files as unknown[]).length).toBe(3);
    expect(out.body.actionCard).toBeUndefined();
    expect(store.getSnapshot().needsYou.length).toBe(0);
    expect(sideEffects(store)).toEqual(NONE);
  });

  it("a restricted bot's real import is intercepted with an ActionCard + needsYou and writes nothing", async () => {
    const store = setup(false);
    const out = await archive(store, botReq(), IMPORT);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    const card = cardOf(out.body);
    expect(card.botId).toBe(BOT);
    expect(card.status).toBe("pending");
    expect(card.boundOperation?.tool).toBe("legacy_workbench_archive");
    expect(store.getSnapshot().needsYou.some((n) => n.actionCardId === card.id)).toBe(true);
    expect(sideEffects(store)).toEqual(NONE);

    // still pending → retrying with the card does not write either
    const pending = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(pending.body.ok).toBe(false);
    expect(sideEffects(store)).toEqual(NONE);
  });

  it("one-time approval releases exactly one import; the card cannot be reused", async () => {
    const store = setup(false);
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_once");
    const ok = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(ok.body).toMatchObject({ ok: true, imported: 3 });
    expect(sideEffects(store).provenance).toBe(3);

    fs.writeFileSync(path.join(workbench, "later.md"), "新文件");
    const reuse = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(reuse.body).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(sideEffects(store).provenance).toBe(3);
  });

  it("an approval card of another bot / unrelated op cannot release the import", async () => {
    const store = setup(false);
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    store.mutate("tamper", (snap) => {
      for (const msgs of Object.values(snap.messagesByThread)) {
        const m = msgs.find((x) => x.actionCard?.id === card.id);
        if (m?.actionCard) {
          m.actionCard.status = "approved_once";
          m.actionCard.boundOperation = { tool: "os_click", fingerprint: "x" };
        }
      }
    });
    const out = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(out.body.ok).toBe(false);
    expect(sideEffects(store)).toEqual(NONE);
  });

  it("“always allow” grants the bot doc-write, so later imports go straight through", async () => {
    const store = setup(false);
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_always");
    expect(store.getSnapshot().bots.find((b) => b.id === BOT)!.callPolicy.allowDocAndSheetWrite).toBe(true);
    const out = await archive(store, botReq(), IMPORT);
    expect(out.body).toMatchObject({ ok: true, imported: 3 });
  });

  it("a denied card blocks the import with a structured error and zero side effects", async () => {
    const store = setup(false);
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "denied");
    const before = store.getSnapshot().needsYou.length;
    const out = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ ok: false, code: "APPROVAL_DENIED" });
    expect(sideEffects(store)).toEqual(NONE);
    expect(store.getSnapshot().needsYou.length).toBe(before);
  });

  it("unpaired LAN callers are refused before scanning", async () => {
    const store = setup(true);
    const out = await archive(store, fakeReq("192.168.1.20"), IMPORT);
    expect(out.status).toBe(401);
    expect(sideEffects(store)).toEqual(NONE);
  });

  it("a one-time archive approval cannot be replayed to release a different doc-write tool", async () => {
    const store = setup(false);
    const doc = handleAssetAndStudioMutations(store).createDoc({ title: "别的文档", kind: "doc", content: "原文" }).doc;
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_once");
    invokeRegisteredTool(store, {
      tool: "doc_edit",
      botId: BOT,
      approvedCardId: card.id,
      args: { docId: doc.id, content: "其它写入" },
    });
    // the doc_edit call must not have treated (and spent) the archive approval as its own
    const spent = Object.values(store.getSnapshot().messagesByThread)
      .flat()
      .find((m) => m.actionCard?.id === card.id)!.actionCard as { consumedAt?: number };
    expect(spent.consumedAt).toBeUndefined();
    // the archive approval is still unspent and releases the archive it was issued for
    const ok = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(ok.body).toMatchObject({ ok: true, imported: 3 });
  });

});

describe("legacy archive · one-time approval is spent in the import transaction", () => {
  function cardOnDisk(store: ThreePaceStore, cardId: string) {
    return Object.values(store.getSnapshot().messagesByThread)
      .flat()
      .find((m) => m.actionCard?.id === cardId)?.actionCard as ({ consumedAt?: number; status: string } | undefined);
  }

  it("a crash right after the import commits never leaves a reusable approval behind", async () => {
    const store = setup(false);
    const dataDir = store.dataDir;
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_once");

    // Simulated process death: once a transaction containing the imported docs has committed, every
    // further write on this store throws (whatever the implementation does next never reaches the disk).
    let committed = false;
    const realMutate = store.mutate.bind(store);
    const realSetKv = store.setKv.bind(store);
    vi.spyOn(store, "mutate").mockImplementation(((reason: string, fn: Parameters<ThreePaceStore["mutate"]>[1]) => {
      if (committed) throw new Error("simulated crash after commit");
      const out = realMutate(reason, fn);
      if (store.getSnapshot().docs.some((d) => d.title === "notes.md")) committed = true;
      return out;
    }) as ThreePaceStore["mutate"]);
    vi.spyOn(store, "setKv").mockImplementation((key, value) => {
      if (committed) throw new Error("simulated crash after commit");
      realSetKv(key, value);
    });
    await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id }).catch(() => undefined);
    vi.restoreAllMocks();
    store.close();
    stores.splice(stores.indexOf(store), 1);

    const reopened = new ThreePaceStore(dataDir);
    stores.push(reopened);
    const imported = reopened.getSnapshot().docs.some((d) => d.title === "notes.md");
    expect(imported).toBe(true);
    // imported ⇒ the approval was spent in the same commit, and the run marker is there too
    expect(cardOnDisk(reopened, card.id)?.consumedAt).toBeTypeOf("number");
    expect(reopened.getKv("legacy_workbench_archive_v1")).not.toBeNull();
    fs.writeFileSync(path.join(workbench, "later.md"), "新文件");
    const replay = await archive(reopened, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(replay.body).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(reopened.getSnapshot().docs.some((d) => d.title === "later.md")).toBe(false);
  });

  it("a failed import transaction leaves the card unspent and nothing written, so the same card can retry", async () => {
    const store = setup(false);
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_once");
    const vault = store.vault!;
    const realApply = vault.apply.bind(vault);
    const spy = vi.spyOn(vault, "apply").mockImplementationOnce(() => {
      throw new Error("injected disk failure");
    });
    await expect(archive(store, botReq(), { ...IMPORT, approvedCardId: card.id })).rejects.toThrow(/injected disk failure/);
    spy.mockImplementation(realApply);
    expect(sideEffects(store)).toEqual(NONE);
    expect(cardOnDisk(store, card.id)?.consumedAt).toBeUndefined();

    const retry = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(retry.body).toMatchObject({ ok: true, imported: 3 });
    expect(cardOnDisk(store, card.id)?.consumedAt).toBeTypeOf("number");
  });

  it("an approval revoked between the check and the commit rolls the whole import back", async () => {
    const store = setup(false);
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_once");
    // Spend the card in a write that lands while the import is being prepared (after the route's check,
    // before the archive transaction): the import must refuse to commit.
    const realMutate = store.mutate.bind(store);
    let raced = false;
    vi.spyOn(store, "mutate").mockImplementation(((reason: string, fn: Parameters<ThreePaceStore["mutate"]>[1]) => {
      if (!raced && reason === "legacy_workbench_archive") {
        raced = true;
        realMutate("race_spend", (snap) => {
          for (const msgs of Object.values(snap.messagesByThread)) {
            const m = msgs.find((x) => x.actionCard?.id === card.id);
            if (m?.actionCard) (m.actionCard as { consumedAt?: number }).consumedAt = Date.now();
          }
        });
      }
      return realMutate(reason, fn);
    }) as ThreePaceStore["mutate"]);
    const out = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id }).catch((e: Error) => ({ status: 0, body: { error: e.message } }));
    vi.restoreAllMocks();
    expect(raced).toBe(true);
    expect((out.body as { ok?: boolean }).ok).not.toBe(true);
    expect(sideEffects(store)).toEqual(NONE);
  });
});
