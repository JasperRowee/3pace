import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { createRequestHandler } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 5 · Astra rework round 3 (server):
 *  #4 design / image-layer bodies follow ONE resource ACL on every generic entry: GET /api/docs/:id, the full and
 *     slim snapshots, the doc list and the AI review summaries are filtered by the server-resolved caller (unpaired
 *     LAN, restricted bots); the generic PATCH derives the caller from the request context (never body fields),
 *     so a restricted bot or a read-only member gets an approval card and nothing is written;
 *  #3 every doc the server serializes carries `docRev` — the vault's monotonic doc event sequence — so clients can
 *     order bodies even when several writes / a restore share one millisecond.
 */
const BOT_RW = "bot_design_rw";
const BOT_RO = "bot_design_ro";
const BOT_BLIND = "bot_design_blind";
const LAN = { "x-test-remote-ip": "192.168.1.20" };
const SECRET = "机密画板-SIGMA";
let tmpDir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let remote: RemoteAccessManager;
const saved = { seed: process.env.THREE_PACE_DEMO_SEED, test: process.env.THREE_PACE_TEST_MODE };

function botOf(id: string, name: string, read: boolean, write: boolean): Bot {
  return {
    id, name, ownerId: store.getSnapshot().me.id, dmThreadId: `th_dm_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
    callPolicy: { allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: write, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
  } as unknown as Bot;
}

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-design-r3-"));
  store = new ThreePaceStore(tmpDir);
  store.mutate("seed_bots", (snap) => {
    snap.bots.push(botOf(BOT_RW, "设计 Bot", true, true), botOf(BOT_RO, "只读设计 Bot", true, false), botOf(BOT_BLIND, "无读权限 Bot", false, false));
  });
  let port = 0;
  remote = new RemoteAccessManager(tmpDir, () => port, { autoStart: false });
  const handler = createRequestHandler(store, () => port, undefined, remote);
  server = http.createServer((req, res) => {
    const spoof = req.headers["x-test-remote-ip"];
    if (typeof spoof === "string") Object.defineProperty(req.socket, "remoteAddress", { value: spoof, configurable: true });
    void handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  for (const [k, v] of [["THREE_PACE_DEMO_SEED", saved.seed], ["THREE_PACE_TEST_MODE", saved.test]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const scene = (name: string, x = 40) =>
  [
    '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
    '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
    `{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"${name}","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}`,
    `{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"k","name":"Card","x":${x},"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#f4f4f4","alpha":1}],"radius":[12,12,12,12]}`,
    '{"t":"end"}',
  ].join("\n");

async function call<T = Record<string, unknown>>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as T };
}
const session = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, null) });
const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (id: string) => store.vault?.getHead(id) ?? null;

async function designWithReview(): Promise<{ doc: DocItem; review: ReviewDiffItem }> {
  const doc = handleAssetAndStudioMutations(store).createDoc({ title: "Landing", kind: "design", content: scene(SECRET) }).doc;
  await new Promise((r) => setTimeout(r, 50));
  const res = invokeRegisteredTool(store, {
    tool: "design_apply_ops",
    botId: BOT_RW,
    args: { docId: doc.id, baseVersionId: headOf(doc.id)?.versionId ?? null, ops: [{ op: "set_props", id: "nd_card", props: { name: "提案-OMEGA" } }] },
  });
  if (!res.ok) throw new Error(String(res.reason));
  return { doc, review: (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff };
}
const SNAPSHOT_PATHS = ["/api/bootstrap", "/api/snapshot", "/api/bootstrap?slim=1", "/api/docs", "/api/docs?slim=1"];

describe("#4 design reads follow the resource ACL on every generic entry", () => {
  it("unpaired LAN: GET doc is refused (401) and no snapshot path carries the body or the AI review text", async () => {
    const { doc, review } = await designWithReview();
    const one = await call("GET", `/api/docs/${doc.id}`, undefined, LAN);
    expect(one.status).toBe(401);
    expect(JSON.stringify(one.json)).not.toContain(SECRET);
    for (const p of SNAPSHOT_PATHS) {
      const text = JSON.stringify((await call("GET", p, undefined, LAN)).json);
      expect(text, p).not.toContain(SECRET);
      expect(text, p).not.toContain("提案-OMEGA");
      expect(text, p).not.toContain(review.id);
    }
  });

  it("a bot session without read rights: GET doc is an approval card without the body; snapshots are filtered (slim cache included)", async () => {
    const { doc, review } = await designWithReview();
    expect(JSON.stringify((await call("GET", "/api/bootstrap?slim=1")).json)).toContain(review.id); // owner warms the cache
    const one = await call("GET", `/api/docs/${doc.id}`, undefined, session(BOT_BLIND));
    expect(one.status).toBe(200);
    expect(one.json.ok).toBe(false);
    expect(JSON.stringify(one.json)).not.toContain(SECRET);
    for (const p of SNAPSHOT_PATHS) {
      const text = JSON.stringify((await call("GET", p, undefined, session(BOT_BLIND))).json);
      expect(text, p).not.toContain(SECRET);
      expect(text, p).not.toContain(review.id);
    }
    expect(JSON.stringify((await call("GET", "/api/bootstrap?slim=1")).json)).toContain(review.id);
  });

  it("the owner, a read-enabled bot and a paired client read the body", async () => {
    const { doc } = await designWithReview();
    const paired = { authorization: `Bearer ${remote.getConfig().pairToken}`, ...LAN };
    for (const h of [{}, session(BOT_RO), paired]) {
      expect(JSON.stringify((await call("GET", `/api/docs/${doc.id}`, undefined, h)).json)).toContain(SECRET);
      expect(JSON.stringify((await call("GET", "/api/bootstrap", undefined, h)).json)).toContain(SECRET);
    }
  });
});

describe("#4 generic PATCH of a design: caller from the request context", () => {
  it("body identity fields are ignored: a loopback save with actorUserId / botId claims is recorded as the local user", async () => {
    const { doc } = await designWithReview();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: scene(SECRET, 77), actorUserId: "u_stranger", botId: BOT_BLIND });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(docOf(doc.id).content).toContain('"x":77');
    expect(headOf(doc.id)?.actorId ?? null).not.toBe("u_stranger"); // (before the fix this write was refused as the stranger)
  });

  it("unpaired LAN cannot write; a bot without write rights and a read-only member get an approval card; nothing is written", async () => {
    const { doc } = await designWithReview();
    const before = docOf(doc.id).content;
    expect((await call("PATCH", `/api/docs/${doc.id}`, { content: scene(SECRET, 1) }, LAN)).status).toBe(401);
    const ro = await call("PATCH", `/api/docs/${doc.id}`, { content: scene(SECRET, 2) }, session(BOT_RO));
    expect(ro.json.ok).toBe(false);
    expect(JSON.stringify(ro.json)).toMatch(/confirmation_required|actionCard|approval/);
    expect(docOf(doc.id).content).toBe(before);

    // a friend's design shared with me read-only
    store.mutate("ro_member", (snap) => {
      snap.docs.push({
        ...structuredClone(docOf(doc.id)), id: "doc_ro_member", ownerId: "u_friend", ownerName: "Mia", isRemoteShared: true, visibility: "shared",
        grants: [{ id: "gr_ro", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "read" }],
      } as DocItem);
    });
    const member = await call("PATCH", "/api/docs/doc_ro_member", { content: scene(SECRET, 3) });
    expect(member.json.ok).toBe(false);
    expect(docOf("doc_ro_member").content).toBe(before);
  });
});

describe("#3 server revision (docRev) on every serialized doc", () => {
  it("strictly increases across same-millisecond saves and a restore; PATCH 200 / 409, GET and bootstrap carry it", async () => {
    const { doc } = await designWithReview();
    const g0 = (await call<{ doc: DocItem }>("GET", `/api/docs/${doc.id}`)).json.doc.docRev!;
    expect(typeof g0).toBe("number");
    const s1 = await call<{ doc: DocItem }>("PATCH", `/api/docs/${doc.id}`, { content: scene(SECRET, 1) });
    const s2 = await call<{ doc: DocItem }>("PATCH", `/api/docs/${doc.id}`, { content: scene(SECRET, 2) });
    expect(s1.json.doc.docRev!).toBeGreaterThan(g0);
    expect(s2.json.doc.docRev!).toBeGreaterThan(s1.json.doc.docRev!);
    const stale = await call<{ doc: DocItem }>("PATCH", `/api/docs/${doc.id}`, { content: scene(SECRET, 9), baseFingerprint: "fp_gone" });
    expect(stale.status).toBe(409);
    expect(stale.json.doc.docRev!).toBeGreaterThanOrEqual(s2.json.doc.docRev!);
    // restore the first version: a new, higher revision even though the body equals an earlier one
    const versions = store.vault!.listVersions(doc.id).map((v) => v.id);
    const first = versions[versions.length - 1]!;
    const restored = await call("POST", `/api/docs/${doc.id}/versions/${first}/restore`, {});
    expect(restored.status).toBe(200);
    const g1 = (await call<{ doc: DocItem }>("GET", `/api/docs/${doc.id}`)).json.doc.docRev!;
    expect(g1).toBeGreaterThan(s2.json.doc.docRev!);
    const boot = (await call<{ docs: DocItem[] }>("GET", "/api/bootstrap")).json.docs.find((d) => d.id === doc.id)!;
    expect(boot.docRev).toBe(g1);
  });

  it("a client-sent docRev is never persisted", async () => {
    const { doc } = await designWithReview();
    await call("PATCH", `/api/docs/${doc.id}`, { content: scene(SECRET, 5), docRev: 999_999 });
    expect(docOf(doc.id).docRev).toBeUndefined();
  });
});
