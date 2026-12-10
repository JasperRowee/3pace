import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { type Bot, type BoardNode, type DocItem, type ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { decideBoardReview } from "../tool-doc-ops.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra REJECT round 3 (server):
 *  #1 the generic doc append / DELETE routes no longer bypass the board ACL: Markdown append is refused for boards
 *     (no body echoed), deletes that touch a board (directly, as a folder's descendant or as a re-parented child)
 *     resolve the caller from the request context and need write access (unpaired → 401, denied → approval card,
 *     nothing deleted), and no delete response carries a board body;
 *  #3 a board decision names its scope explicitly: `scope: "all"` or a non-empty list of this review's hunk ids.
 *     An empty / invalid / partially foreign list is refused and changes neither the scene nor the review.
 */

const BOT_RO = "bot_board_ro";
const BOT_RW = "bot_board_rw";
const BOT_BLIND = "bot_board_blind";
const LAN = { "x-test-remote-ip": "192.168.1.20" };
let tmpDir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let remote: RemoteAccessManager;
const saved = { seed: process.env.THREE_PACE_DEMO_SEED, test: process.env.THREE_PACE_TEST_MODE };

function botOf(id: string, name: string, read: boolean, write: boolean): Bot {
  return {
    id,
    name,
    ownerId: store.getSnapshot().me.id,
    dmThreadId: `th_dm_${id}`,
    busy: false,
    skillIds: [],
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: read,
      allowDocAndSheetWrite: write,
      allowShellExecution: false,
      allowMiniAppWrite: false,
      allowBrowserControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    createdAt: Date.now(),
  } as unknown as Bot;
}

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-board-acl-"));
  store = new ThreePaceStore(tmpDir);
  store.mutate("seed_bots", (snap) => {
    snap.bots.push(botOf(BOT_RW, "白板 Bot", true, true), botOf(BOT_RO, "只读白板 Bot", true, false), botOf(BOT_BLIND, "无读权限 Bot", false, false));
  });
  let port = 0;
  remote = new RemoteAccessManager(tmpDir, () => port, { autoStart: false });
  const handler = createRequestHandler(store, () => port, undefined, remote);
  server = http.createServer((req, res) => {
    // simulate an unpaired LAN peer (the outer gate lets it through while requireLanAuth is off, the default)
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

const SEED: BoardNode[] = [
  { id: "n_a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A", connectToIds: ["n_b"] },
  { id: "n_b", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "B" },
];

async function call<T = Record<string, unknown>>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as T };
}
const session = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, null) });

async function createDoc(over: Record<string, unknown>): Promise<DocItem> {
  return (await call<{ doc: DocItem }>("POST", "/api/docs", over)).json.doc;
}
const SECRET = "机密拓扑-ZETA";
const secretBoard = (over: Record<string, unknown> = {}) =>
  createDoc({ title: "白板", kind: "board", boardNodes: [{ id: "n_s", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: SECRET }] satisfies BoardNode[], ...over });
const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id);
const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const reviewOf = (id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
function propose(docId: string, ops: unknown[]): ReviewDiffItem {
  const res = invokeRegisteredTool(store, { tool: "board_apply_ops", botId: BOT_RW, args: { docId, baseVersionId: headOf(docId), ops } });
  if (!res.ok) throw new Error(String(res.reason));
  return (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
}

describe("#1 generic append on a board", () => {
  it("is refused for the owner without echoing the board; the board is unchanged", async () => {
    const b = await secretBoard();
    const before = JSON.stringify(docOf(b.id)!.boardNodes);
    const r = await call("POST", `/api/docs/${b.id}/append`, { heading: "x", content: "注入" });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, code: "BOARD_APPEND_UNSUPPORTED" });
    expect(JSON.stringify(r.json)).not.toContain(SECRET);
    expect(JSON.stringify(docOf(b.id)!.boardNodes)).toBe(before);
    expect(docOf(b.id)!.content ?? "").not.toContain("注入");
  });

  it("an unpaired LAN caller and a blind bot get nothing of the board either", async () => {
    const b = await secretBoard();
    for (const h of [LAN, session(BOT_BLIND)]) {
      const r = await call("POST", `/api/docs/${b.id}/append`, { heading: "x", content: "注入" }, h);
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(r.json)).not.toContain(SECRET);
    }
    expect(docOf(b.id)!.content ?? "").not.toContain("注入");
  });
});

describe("#1 generic DELETE touching a board", () => {
  it("unpaired LAN caller → 401, board kept, no body in the reply", async () => {
    const b = await secretBoard();
    const r = await call("DELETE", `/api/docs/${b.id}`, undefined, LAN);
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.json)).not.toContain(SECRET);
    expect(docOf(b.id)).toBeTruthy();
  });

  it("read-only bot → approval card (not a silent 403), board kept", async () => {
    const b = await secretBoard();
    const r = await call<{ ok: boolean; status?: string; actionCardId?: string }>("DELETE", `/api/docs/${b.id}`, undefined, session(BOT_RO));
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(false);
    expect(r.json).toMatchObject({ status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect((r.json as { actionCard?: { id?: string } }).actionCard?.id).toBeTruthy();
    expect(store.getSnapshot().needsYou.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.json)).not.toContain(SECRET);
    expect(docOf(b.id)).toBeTruthy();
  });

  it("folder delete with children: a board inside needs write access too — nothing is deleted on denial", async () => {
    const folder = await createDoc({ title: "目录", kind: "folder" });
    const b = await secretBoard({ parentId: folder.id });
    const r = await call<{ ok: boolean }>("DELETE", `/api/docs/${folder.id}?deleteChildren=true`, undefined, session(BOT_RO));
    expect(r.json.ok).toBe(false);
    expect(docOf(folder.id)).toBeTruthy();
    expect(docOf(b.id)).toBeTruthy();
    const lan = await call("DELETE", `/api/docs/${folder.id}?deleteChildren=true`, undefined, LAN);
    expect(lan.status).toBe(401);
    expect(docOf(b.id)).toBeTruthy();
  });

  it("folder delete keeping children re-parents the board: also needs write access on the board", async () => {
    const folder = await createDoc({ title: "目录", kind: "folder" });
    const b = await secretBoard({ parentId: folder.id });
    const r = await call<{ ok: boolean }>("DELETE", `/api/docs/${folder.id}`, undefined, session(BOT_RO));
    expect(r.json.ok).toBe(false);
    expect(docOf(folder.id)).toBeTruthy();
    expect(docOf(b.id)!.parentId).toBe(folder.id);
  });

  it("the owner deletes (board and folder with a board) and the replies never carry board bodies", async () => {
    const b = await secretBoard();
    const r = await call<{ ok: boolean; deletedIds: string[] }>("DELETE", `/api/docs/${b.id}`);
    expect(r.json).toMatchObject({ ok: true, deletedIds: [b.id] });
    expect(JSON.stringify(r.json)).not.toContain(SECRET);
    expect(docOf(b.id)).toBeUndefined();

    const folder = await createDoc({ title: "目录", kind: "folder" });
    const kept = await secretBoard({ parentId: folder.id });
    const r2 = await call<{ ok: boolean }>("DELETE", `/api/docs/${folder.id}`);
    expect(r2.json.ok).toBe(true);
    expect(JSON.stringify(r2.json)).not.toContain(SECRET);
    expect(docOf(kept.id)!.parentId ?? null).toBeNull();
  });

  it("batch delete containing a board stays guarded (regression)", async () => {
    const b = await secretBoard();
    const lan = await call("POST", "/api/docs/batch", { ids: [b.id], action: "delete" }, LAN);
    expect(lan.status).toBe(401);
    const ro = await call<{ ok: boolean }>("POST", "/api/docs/batch", { ids: [b.id], action: "delete" }, session(BOT_RO));
    expect(ro.json.ok).toBe(false);
    expect(docOf(b.id)).toBeTruthy();
  });
});

describe("#3 board decisions need an explicit scope", () => {
  async function twoHunks() {
    const b = await createDoc({ title: "白板", kind: "board", boardNodes: [{ id: "n_a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A" }] });
    await new Promise((r) => setTimeout(r, 50));
    const review = propose(b.id, [
      { op: "add_node", tempId: "p", label: "P" },
      { op: "add_node", tempId: "q", label: "Q", x: 600 },
    ]);
    expect(review.hunks!.length).toBeGreaterThanOrEqual(2);
    return { b, review };
  }
  const scene = (id: string) => JSON.stringify(docOf(id)!.boardNodes);
  const statuses = (id: string) => reviewOf(id).hunks!.map((h) => h.status);
  const route = (b: DocItem, r: ReviewDiffItem) => `/api/docs/${b.id}/board/reviews/${r.id}`;

  it("decideBoardReview: an empty list is refused, nothing lands", async () => {
    const { b, review } = await twoHunks();
    const s0 = scene(b.id);
    const out = store.mutate("t", (snap, helpers) => decideBoardReview(snap, helpers, { docId: b.id, reviewId: review.id, decision: "accept", scope: [], actorId: snap.me.id }));
    expect(out).toMatchObject({ ok: false, code: "BAD_REQUEST" });
    expect(scene(b.id)).toBe(s0);
    expect(statuses(review.id).every((s) => s === "pending")).toBe(true);
  });

  for (const [name, body] of [
    ["no scope at all", { decision: "accept" }],
    ["empty hunkIds", { decision: "accept", hunkIds: [] }],
    ["only foreign ids", { decision: "accept", hunkIds: ["rev_x:0"] }],
    ["non-string ids", { decision: "accept", hunkIds: [1, null] }],
    ["one valid + one foreign", { decision: "accept", hunkIds: ["__VALID__", "rev_x:0"] }],
    ["unknown scope word", { decision: "reject", scope: "everything" }],
  ] as const) {
    it(`route: ${name} → 400, scene and review unchanged`, async () => {
      const { b, review } = await twoHunks();
      const s0 = scene(b.id);
      const payload = JSON.parse(JSON.stringify(body).replace("__VALID__", review.hunks![0]!.id));
      const r = await call("POST", route(b, review), payload);
      expect(r.status).toBe(400);
      expect(scene(b.id)).toBe(s0);
      expect(statuses(review.id).every((s) => s === "pending")).toBe(true);
    });
  }

  it('route: scope "all" settles every hunk; a non-empty valid list settles exactly those', async () => {
    const one = await twoHunks();
    const h0 = one.review.hunks![0]!.id;
    expect((await call("POST", route(one.b, one.review), { decision: "accept", hunkIds: [h0] })).status).toBe(200);
    expect(reviewOf(one.review.id).hunks!.filter((h) => h.status === "accepted").map((h) => h.id)).toEqual([h0]);
    const all = await twoHunks();
    expect((await call("POST", route(all.b, all.review), { decision: "reject", scope: "all" })).status).toBe(200);
    expect(statuses(all.review.id).every((s) => s === "rejected")).toBe(true);
  });
});
