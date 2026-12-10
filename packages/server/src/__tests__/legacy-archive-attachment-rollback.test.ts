import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fault injection: the Nth attachment copy throws (after the earlier copies already hit the disk).
const attachmentFault = vi.hoisted(() => ({ failOnCall: 0, calls: 0, partialWrite: false }));
vi.mock("../attachments.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../attachments.ts")>();
  const nodeFs = (await import("node:fs")).default;
  return {
    ...actual,
    saveUploadedAttachment: (...args: Parameters<typeof actual.saveUploadedAttachment>) => {
      attachmentFault.calls += 1;
      if (attachmentFault.failOnCall && attachmentFault.calls === attachmentFault.failOnCall) {
        if (attachmentFault.partialWrite) {
          // Partial write: the target path is announced (as the real implementation does), half the bytes
          // land on disk, then the write dies.
          const [store, , opts] = args;
          const dir = (store as { dataDir: string }).dataDir + "/attachments";
          nodeFs.mkdirSync(dir, { recursive: true });
          const target = `${dir}/att_partial-half.png`;
          opts?.onTargetPath?.(target);
          nodeFs.writeFileSync(target, Buffer.from([9]));
        }
        throw new Error("injected attachment write failure");
      }
      return actual.saveUploadedAttachment(...args);
    },
  };
});
import { resolveActionCard } from "../chat-engine.ts";
import { ThreePaceStore } from "../db.ts";
import { handleVaultRoute } from "../routes-vault.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { LEGACY_ARCHIVE_FOLDER_TITLE } from "../vault/legacy-workbench-archive.ts";

/**
 * Track 0 round 6: partial attachment writes. Based on the round 5 #1 harness —: the real legacy-workbench archive (copies attachments + creates docs + provenance) must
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
  fs.writeFileSync(path.join(workbench, "chart.png"), Buffer.from([4, 5, 6, 7]));
  attachmentFault.failOnCall = 0;
  attachmentFault.calls = 0;
  attachmentFault.partialWrite = false;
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
    docs: store.getSnapshot().docs.filter((d) => d.title === LEGACY_ARCHIVE_FOLDER_TITLE || ["notes.md", "data.csv", "logo.png", "chart.png"].includes(d.title)).length,
    provenance: (store.vault!["db"].prepare("SELECT COUNT(*) AS n FROM doc_provenance").get() as { n: number }).n,
    attachments: fs.existsSync(attDir) ? fs.readdirSync(attDir).length : 0,
    marker: store.getKv("legacy_workbench_archive_v1") ?? null,
  };
}
const NONE = { docs: 0, provenance: 0, attachments: 0, marker: null };

function cardOf(body: Record<string, unknown>) {
  return body.actionCard as { id: string; botId: string; status: string; boundOperation?: { tool: string } };
}

function cardOnDisk(store: ThreePaceStore, cardId: string) {
  return Object.values(store.getSnapshot().messagesByThread)
    .flat()
    .find((m) => m.actionCard?.id === cardId)?.actionCard as ({ consumedAt?: number } | undefined);
}

describe("legacy archive · a failure while copying attachments leaves nothing behind", () => {
  it("local user: the 2nd attachment write fails → no attachment, doc, provenance or marker is added", () => {
    const store = setup(true);
    attachmentFault.failOnCall = 2;
    return archive(store, fakeReq("127.0.0.1"), IMPORT).then(
      () => expect.unreachable("the injected failure must surface"),
      (err: Error) => {
        expect(err.message).toMatch(/injected attachment write failure/);
        expect(attachmentFault.calls).toBe(2);
        expect(sideEffects(store)).toEqual(NONE);
      },
    );
  });

  it("restricted bot with a one-time approval: the failed copy keeps the card usable and the retry imports everything", async () => {
    const store = setup(false);
    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_once");

    attachmentFault.failOnCall = 2;
    await expect(archive(store, botReq(), { ...IMPORT, approvedCardId: card.id })).rejects.toThrow(/injected attachment write failure/);
    expect(sideEffects(store)).toEqual(NONE);
    expect(cardOnDisk(store, card.id)?.consumedAt).toBeUndefined();

    attachmentFault.failOnCall = 0;
    const retry = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(retry.body).toMatchObject({ ok: true, imported: 4 });
    const after = sideEffects(store);
    expect(after.attachments).toBe(2);
    expect(after.provenance).toBe(4);
    expect(cardOnDisk(store, card.id)?.consumedAt).toBeTypeOf("number");
  });
});

describe("legacy archive · rollback only removes what this import created", () => {
  it("keeps pre-existing attachments even when attachments/ cannot be listed (EIO), and removes the partial new one", async () => {
    const store = setup(false);
    const attDir = path.join(store.dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    const oldFile = path.join(attDir, "att_old-keep.png");
    fs.writeFileSync(oldFile, "OLD-CONTENT");

    const card = cardOf((await archive(store, botReq(), IMPORT)).body);
    resolveActionCard(store, card.id, "approved_once");

    attachmentFault.failOnCall = 2;
    attachmentFault.partialWrite = true;
    const realReaddir = fs.readdirSync;
    let eioFired = false;
    const spy = vi.spyOn(fs, "readdirSync").mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      // only the FIRST listing fails (transient EIO), later ones succeed
      if (String(p) === attDir && !eioFired) {
        eioFired = true;
        throw Object.assign(new Error(`EIO: i/o error, scandir '${attDir}'`), { code: "EIO" });
      }
      return (realReaddir as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readdirSync);
    let failure: unknown = null;
    try {
      await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    } catch (err) {
      failure = err;
    } finally {
      spy.mockRestore();
    }
    expect(String(failure)).toMatch(/injected attachment write failure|EIO/);

    // pre-existing attachment untouched; the first new copy and the partial second one are gone
    expect(fs.readFileSync(oldFile, "utf8")).toBe("OLD-CONTENT");
    expect(fs.readdirSync(attDir)).toEqual(["att_old-keep.png"]);
    const fx = sideEffects(store);
    expect({ docs: fx.docs, provenance: fx.provenance, marker: fx.marker }).toEqual({ docs: 0, provenance: 0, marker: null });
    expect(cardOnDisk(store, card.id)?.consumedAt).toBeUndefined();

    // the same one-time approval still works
    attachmentFault.failOnCall = 0;
    attachmentFault.partialWrite = false;
    const retry = await archive(store, botReq(), { ...IMPORT, approvedCardId: card.id });
    expect(retry.body).toMatchObject({ ok: true, imported: 4 });
    expect(fs.readFileSync(oldFile, "utf8")).toBe("OLD-CONTENT");
    expect(fs.readdirSync(attDir)).toHaveLength(3);
    expect(cardOnDisk(store, card.id)?.consumedAt).toBeTypeOf("number");
  });
});
