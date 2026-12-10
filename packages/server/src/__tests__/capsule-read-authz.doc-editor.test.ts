import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot, DocItem, FileContextCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { authorizeCapsuleRead } from "../tool-doc-ops.ts";

/**
 * Astra round 4 · #2: a message's context capsule is resolved to content (doc body / local file) only after the
 * SENDER, the EXECUTING BOT and the TARGET are authorised. Local paths must canonicalise inside a mounted folder
 * and never touch credential-like segments. A denied resource contributes nothing (not even its title) to the
 * bot's prompt.
 */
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

function tmp(prefix: string) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(d);
  return d;
}

const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };

function snapWith(over: Partial<AppBootstrapSnapshot> = {}): AppBootstrapSnapshot {
  return {
    me: { id: "u_me", name: "我" },
    docs: [],
    projects: [],
    mountedFolders: [],
    friends: [{ id: "fr_a", name: "A" }],
    bots: [],
    ...over,
  } as unknown as AppBootstrapSnapshot;
}
const doc = (over: Partial<DocItem>): DocItem => ({ id: "d1", title: "机密方案", kind: "doc", ownerId: "u_me", grants: [], content: "SECRET-BODY", ...over }) as DocItem;
const bot = (over: Partial<Bot> = {}): Bot => ({ id: "b1", name: "B", ownerId: "u_me", callPolicy: POLICY, ...over }) as Bot;
const docCap = (id = "d1"): FileContextCapsule => ({ targetKind: "doc", targetId: id, title: "x" });
const fileCap = (p: string): FileContextCapsule => ({ targetKind: "local_file", targetId: p, title: path.basename(p) });

describe("authorizeCapsuleRead · docs", () => {
  it("owner sender + own bot → allowed", () => {
    const s = snapWith({ docs: [doc({})] });
    expect(authorizeCapsuleRead(s, docCap(), { readers: ["u_me"], bot: bot() })).toMatchObject({ ok: true, kind: "doc" });
  });

  it("friend sender without a grant → denied; with a read grant → allowed", () => {
    const s = snapWith({ docs: [doc({})] });
    expect(authorizeCapsuleRead(s, docCap(), { readers: ["fr_a"], bot: bot() })).toMatchObject({ ok: false, code: "SENDER_NO_ACCESS" });
    const shared = snapWith({ docs: [doc({ grants: [{ targetKind: "friend", targetId: "fr_a", access: "read" }] as never })] });
    expect(authorizeCapsuleRead(shared, docCap(), { readers: ["fr_a"], bot: bot() })).toMatchObject({ ok: true });
  });

  it("bot whose policy forbids reading → denied; remote friend's bot needs its owner to have access", () => {
    const s = snapWith({ docs: [doc({})] });
    expect(authorizeCapsuleRead(s, docCap(), { readers: ["u_me"], bot: bot({ callPolicy: { ...POLICY, allowChatAndRead: false } }) })).toMatchObject({ ok: false, code: "BOT_NO_READ" });
    expect(authorizeCapsuleRead(s, docCap(), { readers: ["u_me"], bot: bot({ ownerId: "fr_a" }) })).toMatchObject({ ok: false, code: "BOT_OWNER_NO_ACCESS" });
  });

  it("unknown doc / missing requester → denied (fail closed)", () => {
    const s = snapWith({ docs: [doc({})] });
    expect(authorizeCapsuleRead(s, docCap("nope"), { readers: ["u_me"], bot: bot() })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(authorizeCapsuleRead(s, docCap(), { readers: [""], bot: bot() })).toMatchObject({ ok: false, code: "SENDER_NO_ACCESS" });
  });
});

describe("authorizeCapsuleRead · local files", () => {
  it("only inside a mounted folder (canonical), never sensitive segments, never via symlink escape, only for the local owner", () => {
    const mount = tmp("tp-mount-");
    const outside = tmp("tp-outside-");
    fs.writeFileSync(path.join(mount, "ok.md"), "fine");
    fs.mkdirSync(path.join(mount, ".ssh"));
    fs.writeFileSync(path.join(mount, ".ssh", "id_rsa"), "KEY");
    fs.writeFileSync(path.join(mount, ".env"), "TOKEN=1");
    fs.writeFileSync(path.join(outside, "secret.txt"), "OUTSIDE");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(mount, "link.txt"));
    const s = snapWith({ mountedFolders: [{ id: "mf1", rootPath: mount, name: "m" }] as never });
    const ctx = { readers: ["u_me"], bot: bot() };
    expect(authorizeCapsuleRead(s, fileCap(path.join(mount, "ok.md")), ctx)).toMatchObject({ ok: true, kind: "local_file" });
    expect(authorizeCapsuleRead(s, fileCap(path.join(mount, "..", path.basename(outside), "secret.txt")), ctx)).toMatchObject({ ok: false, code: "OUTSIDE_MOUNT" });
    expect(authorizeCapsuleRead(s, fileCap(path.join(mount, "link.txt")), ctx)).toMatchObject({ ok: false, code: "OUTSIDE_MOUNT" });
    expect(authorizeCapsuleRead(s, fileCap(path.join(mount, ".ssh", "id_rsa")), ctx)).toMatchObject({ ok: false, code: "SENSITIVE_PATH" });
    expect(authorizeCapsuleRead(s, fileCap(path.join(mount, ".env")), ctx)).toMatchObject({ ok: false, code: "SENSITIVE_PATH" });
    expect(authorizeCapsuleRead(s, fileCap(path.join(mount, "ok.md")), { readers: ["fr_a"], bot: bot() })).toMatchObject({ ok: false, code: "SENDER_NO_ACCESS" });
    expect(authorizeCapsuleRead(s, fileCap("relative/ok.md"), ctx)).toMatchObject({ ok: false });
    expect(authorizeCapsuleRead(snapWith(), fileCap(path.join(mount, "ok.md")), ctx)).toMatchObject({ ok: false, code: "OUTSIDE_MOUNT" });
  });
});

describe("bot turn context · denied resources never reach the prompt", () => {
  function setup() {
    const dir = tmp("tp-capsule-authz-");
    const store = new ThreePaceStore(dir);
    stores.push(store);
    const b = { id: "bot_az", name: "Bot", ownerId: "", dmThreadId: "th_dm_bot_az", busy: false, skillIds: [], callPolicy: POLICY, createdAt: Date.now() } as unknown as Bot;
    store.mutate("seed", (snap) => {
      snap.bots.push({ ...b, ownerId: snap.me.id });
      snap.threads.push({ id: b.dmThreadId, kind: "bot_dm", title: b.name, botId: b.id, createdAt: Date.now(), updatedAt: Date.now() } as never);
      snap.messagesByThread[b.dmThreadId] = [];
    });
    return { store, bot: b };
  }
  async function turn(store: ThreePaceStore, b: Bot, capsule: FileContextCapsule) {
    let ctxText = "";
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("turn timeout")), 8000);
      postThreadMessage(store, b.dmThreadId, { text: "看看这个", contextCapsule: capsule }, {
        customRunner: async (ctx) => {
          ctxText = `${ctx.dynamicContext ?? ""}\n${ctx.userPrompt}`;
          clearTimeout(timer);
          resolve();
          return "ok";
        },
      });
    });
    return ctxText;
  }

  it("doc owned by someone else without a grant: neither body nor title is in the prompt", async () => {
    const { store, bot: b } = setup();
    const d = handleAssetAndStudioMutations(store).createDoc({ title: "别人的机密", kind: "doc", content: "TOP-SECRET-BODY" }).doc;
    store.mutate("foreign", (snap) => {
      snap.docs.find((x) => x.id === d.id)!.ownerId = "fr_other";
    });
    const text = await turn(store, b, { targetKind: "doc", targetId: d.id, title: "别人的机密" });
    expect(text).not.toContain("TOP-SECRET-BODY");
    expect(text).not.toContain("[Attached Doc");
  });

  it("own doc is attached", async () => {
    const { store, bot: b } = setup();
    const d = handleAssetAndStudioMutations(store).createDoc({ title: "我的", kind: "doc", content: "MY-BODY" }).doc;
    expect(await turn(store, b, { targetKind: "doc", targetId: d.id, title: "我的" })).toContain("MY-BODY");
  });

  it("local file outside every mount (or sensitive) is not read; inside a mount it is", async () => {
    const mount = tmp("tp-mount2-");
    const outside = tmp("tp-out2-");
    fs.writeFileSync(path.join(mount, "notes.md"), "MOUNT-OK");
    fs.writeFileSync(path.join(mount, ".env"), "ENV-SECRET");
    fs.writeFileSync(path.join(outside, "x.txt"), "OUTSIDE-SECRET");
    const run = async (file: string) => {
      const { store, bot: b } = setup(); // one fresh thread per turn (the bot stays busy after a turn)
      store.mutate("mount", (snap) => {
        snap.mountedFolders = [...(snap.mountedFolders ?? []), { id: "mf_t", rootPath: mount, name: "t", createdAt: Date.now() } as never];
      });
      return turn(store, b, fileCap(file));
    };
    expect(await run(path.join(outside, "x.txt"))).not.toContain("OUTSIDE-SECRET");
    expect(await run(path.join(mount, ".env"))).not.toContain("ENV-SECRET");
    expect(await run(path.join(mount, "notes.md"))).toContain("MOUNT-OK");
  }, 20_000);
});
