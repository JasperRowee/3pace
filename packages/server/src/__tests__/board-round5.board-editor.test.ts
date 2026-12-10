import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  boardNodesToElements,
  elementsToBoardNodes,
  mergeBoardReplicas,
  ghostMark,
  liveElements,
  makeElement,
  type Bot,
  type BoardElement,
  type BoardNode,
  type DocItem,
  type ReviewDiffItem,
} from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra 6.2 · Track 4 board closing round 2 (rework):
 *  1. MCP `read_doc` checks the board read ACL (server-bound bot + caller) before any body / topology / version;
 *  2. generic doc entries (share / transfer-owner / PATCH / create) derive the caller from the request, check the
 *     resource, never let a generic assignment change grants / owner, and create + edit share one scene sanitizer;
 *  3. every board decision entry (board route, generic resolve, shared hunk route) runs one server path: identity,
 *     ACL, project content policy, explicit scope, element base versions — stale / denied = zero writes;
 *  4. legacy `board_ops` becomes a ghost proposal (the live board and its export stay as they were until accepted).
 */
/*
 * Rework of the round-4 REJECT:
 *  1. a proposal records version AND versionNonce of its targets: a same-version peer edit that won by nonce makes
 *     it stale on every decision entry (409 DIFF_STALE, zero writes);
 *  2. the generic whole-review resolve needs an explicit, consistent decision (empty / invalid / conflicting → 400);
 *  3. legacy board_ops keeps a valid, unused caller node id, so a later legacy call can connect to it.
 */
const BOT_RO = "bot_r4_ro";
const BOT_RW = "bot_r4_rw";
const BOT_BLIND = "bot_r4_blind";
const FRIEND = "fr_r4";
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-board-r4-"));
  store = new ThreePaceStore(tmpDir);
  store.mutate("seed_r4", (snap) => {
    snap.bots.push(botOf(BOT_RW, "白板 Bot", true, true), botOf(BOT_RO, "只读白板 Bot", true, false), botOf(BOT_BLIND, "无读权限 Bot", false, false));
    snap.friends.push({ id: FRIEND, name: "Mia", irohNodeId: "iroh://node-r4-friend", status: "online", dmThreadId: "th_dm_r4", addedAt: Date.now() } as never);
    snap.projects.push({
      id: "proj_r4",
      name: "锁定项目",
      description: "",
      sharedMarkdown: "",
      ownerNodeId: snap.me.irohNodeId ?? null,
      memberFriendIds: [FRIEND],
      botIds: [],
      contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowMemberExport: true, allowExternalShare: true },
      createdAt: Date.now(),
    } as never);
  });
  let port = 0;
  remote = new RemoteAccessManager(tmpDir, () => port, { autoStart: false });
  const handler = createRequestHandler(store, () => port, undefined, remote);
  server = http.createServer((req, res) => {
    const spoof = req.headers["x-test-remote-ip"];
    // keep-alive reuses sockets: reset the spoof on every request (own property → back to the real address)
    delete (req.socket as unknown as { remoteAddress?: string }).remoteAddress;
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

const SECRET = "机密拓扑-R4";
const SEED: BoardNode[] = [
  { id: "n_s", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: SECRET, connectToIds: ["n_t"] },
  { id: "n_t", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "下游" },
];

async function call<T = Record<string, unknown>>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}
const session = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, null) });
const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const reviewOf = (id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
const liveLabels = (id: string) =>
  liveElements(boardNodesToElements(docOf(id).boardNodes))
    .filter((e) => !ghostMark(e) && e.type === "text")
    .map((e) => (e as BoardElement & { text?: string }).text)
    .sort();

async function createBoard(over: Record<string, unknown> = {}): Promise<DocItem> {
  const r = await call<{ doc: DocItem }>("POST", "/api/docs", { title: "R4 白板", kind: "board", boardNodes: SEED, ...over });
  await new Promise((res) => setTimeout(res, 40)); // vault baseline
  return r.json.doc;
}
function propose(docId: string, ops: unknown[]): ReviewDiffItem {
  const res = invokeRegisteredTool(store, { tool: "board_apply_ops", botId: BOT_RW, args: { docId, baseVersionId: headOf(docId), ops } });
  if (!res.ok) throw new Error(String(res.reason));
  return (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
}
/** everything a decision could change: body, delete records, head version, every hunk status */
function frozen(docId: string, reviewId: string) {
  const d = docOf(docId);
  const r = reviewOf(reviewId);
  return JSON.stringify({ nodes: d.boardNodes, tombs: d.boardTombstones ?? {}, head: headOf(docId), status: r.status, hunks: (r.hunks ?? []).map((h) => [h.id, h.status]) });
}

type Entry = { name: string; decide: (docId: string, rv: ReviewDiffItem) => Promise<{ status: number; json: Record<string, unknown> }> };
const ENTRIES: Entry[] = [
  { name: "board route", decide: (docId, rv) => call("POST", `/api/docs/${docId}/board/reviews/${rv.id}`, { decision: "accept", scope: "all" }) },
  { name: "generic resolve", decide: (_d, rv) => call("POST", `/api/reviews/${rv.id}/resolve`, { action: "accept" }) },
  { name: "shared hunk route", decide: (_d, rv) => call("POST", `/api/reviews/${rv.id}/hunks/${encodeURIComponent(rv.hunks![0]!.id)}`, { decision: "accept" }) },
];

/** P2P inbound: the peer edited n_s at the SAME version with a lower versionNonce (wins under the merge rule). */
function peerSameVersionEdit(docId: string): number {
  const els = boardNodesToElements(docOf(docId).boardNodes).filter((e) => !ghostMark(e));
  const target = els.find((e) => e.id === "n_s")!;
  const peer = els.map((e) => (e.id === "n_s" ? { ...e, x: e.x + 77, versionNonce: target.versionNonce - 1 } : e));
  store.mutate("p2p_board_inbound", (snap) => {
    const d = snap.docs.find((x) => x.id === docId)!;
    const m = mergeBoardReplicas(d, { boardNodes: elementsToBoardNodes(peer), boardTombstones: {} });
    d.boardNodes = m.boardNodes;
    d.boardTombstones = m.boardTombstones;
  });
  const now = boardNodesToElements(docOf(docId).boardNodes).find((e) => e.id === "n_s")!;
  expect(now.version).toBe(target.version);
  expect(now.x).toBe(target.x + 77); // the peer copy won
  return now.x;
}

describe("R5 #1 · a same-version, nonce-winning peer edit makes the proposal stale on every entry", () => {
  for (const entry of ENTRIES) {
    it(`${entry.name}: 409 DIFF_STALE; body, delete records, head and hunks unchanged`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", x: 500 }]);
      const peerX = peerSameVersionEdit(doc.id);
      await new Promise((r) => setTimeout(r, 30));
      const snap0 = frozen(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.status, JSON.stringify(r.json)).toBe(409);
      expect(r.json.code).toBe("DIFF_STALE");
      expect(frozen(doc.id, rv.id)).toBe(snap0);
      expect(boardNodesToElements(docOf(doc.id).boardNodes).find((e) => e.id === "n_s")!.x).toBe(peerX);
    });
  }
});

describe("R5 #2 · generic resolve needs an explicit decision", () => {
  for (const body of [{}, { action: "maybe" }, { decision: "later" }, { action: "accept", decision: "reverted" }, { action: "revert", status: "accepted" }, { action: "accept", hunkIds: [] }, { action: "accept", hunkIds: "x" }]) {
    it(`board review · ${JSON.stringify(body)} → 400, nothing changes`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", label: "提案改名" }]);
      const snap0 = frozen(doc.id, rv.id);
      const r = await call("POST", `/api/reviews/${rv.id}/resolve`, body);
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json.ok).toBe(false);
      expect(frozen(doc.id, rv.id)).toBe(snap0);
    });
  }

  it("desktop ({decision,status,action}) and mobile ({action}) formats still work", async () => {
    const doc = await createBoard();
    const a = propose(doc.id, [{ op: "update_node", id: "n_s", label: "桌面接受" }]);
    const d = await call("POST", `/api/reviews/${a.id}/resolve`, { decision: "accepted", status: "accepted", action: "accept" });
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    expect(liveLabels(doc.id)).toContain("桌面接受");
    const b = propose(doc.id, [{ op: "update_node", id: "n_t", label: "手机拒绝" }]);
    const m = await call("POST", `/api/reviews/${b.id}/resolve`, { action: "revert" });
    expect(m.status).toBe(200);
    expect(reviewOf(b.id).status).toBe("reverted");
    expect(liveLabels(doc.id)).not.toContain("手机拒绝");
    const c = propose(doc.id, [{ op: "update_node", id: "n_t", label: "桌面拒绝" }]);
    expect((await call("POST", `/api/reviews/${c.id}/resolve`, { decision: "reverted", status: "reverted", action: "revert" })).status).toBe(200);
    expect(reviewOf(c.id).status).toBe("reverted");
  });

  it("an explicit hunk scope is honoured", async () => {
    const doc = await createBoard();
    const rv = propose(doc.id, [{ op: "update_node", id: "n_s", label: "只接受这个" }, { op: "update_node", id: "n_t", label: "不动这个" }]);
    const first = rv.hunks!.find((h) => h.after.includes("只接受这个"))!;
    const r = await call("POST", `/api/reviews/${rv.id}/resolve`, { action: "accept", hunkIds: [first.id] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(liveLabels(doc.id)).toContain("只接受这个");
    expect(liveLabels(doc.id)).not.toContain("不动这个");
  });
});

describe("R5 #3 · legacy board_ops keeps the caller's node id", () => {
  const legacy = (docId: string, node: Record<string, unknown>) => {
    const out = invokeRegisteredTool(store, { tool: "board_ops", botId: BOT_RW, args: { docId, node } });
    expect(out.ok, String(out.reason)).toBe(true);
    return (out.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
  };
  const accept = async (docId: string, rv: ReviewDiffItem) => {
    const r = await call("POST", `/api/docs/${docId}/board/reviews/${rv.id}`, { decision: "accept", scope: "all" });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  };

  it("legacy_first lands with its own id; a later legacy call connects to it", async () => {
    const doc = await createBoard();
    await accept(doc.id, legacy(doc.id, { id: "legacy_first", kind: "rect", x: 600, y: 0, label: "第一" }));
    let live = liveElements(boardNodesToElements(docOf(doc.id).boardNodes)).filter((e) => !ghostMark(e));
    expect(live.some((e) => e.id === "legacy_first")).toBe(true);
    await accept(doc.id, legacy(doc.id, { id: "legacy_second", kind: "rect", x: 900, y: 0, label: "第二", connectToIds: ["legacy_first"] }));
    live = liveElements(boardNodesToElements(docOf(doc.id).boardNodes)).filter((e) => !ghostMark(e));
    expect(live.some((e) => e.id === "legacy_second")).toBe(true);
    const edge = live.find((e) => e.type === "arrow" && e.startBinding?.elementId === "legacy_second" && e.endBinding?.elementId === "legacy_first");
    expect(edge, JSON.stringify(live.filter((e) => e.type === "arrow").map((e) => [e.startBinding?.elementId, e.endBinding?.elementId]))).toBeTruthy();
    // the legacy carrier projection shows the connection too
    expect(docOf(doc.id).boardNodes!.find((n) => n.id === "legacy_second")?.connectToIds).toContain("legacy_first");
  });

  it("an id that is taken (live or pending ghost) or malformed falls back to a generated id", async () => {
    const doc = await createBoard();
    const taken = legacy(doc.id, { id: "n_s", label: "撞 ID" });
    const ghostIds = boardNodesToElements(docOf(doc.id).boardNodes).filter((e) => ghostMark(e)?.reviewId === taken.id).map((e) => e.id);
    expect(ghostIds).not.toContain("n_s");
    const pending = legacy(doc.id, { id: "legacy_dup", label: "第一份" });
    const dup = legacy(doc.id, { id: "legacy_dup", label: "第二份" });
    const dupIds = boardNodesToElements(docOf(doc.id).boardNodes).filter((e) => ghostMark(e)?.reviewId === dup.id).map((e) => e.id);
    expect(dupIds).not.toContain("legacy_dup");
    expect(boardNodesToElements(docOf(doc.id).boardNodes).some((e) => e.id === "legacy_dup" && ghostMark(e)?.reviewId === pending.id)).toBe(true);
    // stay under the pending-proposal cap
    const rej = await call("POST", `/api/docs/${doc.id}/board/reviews/${taken.id}`, { decision: "reject", scope: "all" });
    expect(rej.status, JSON.stringify(rej.json)).toBe(200);
    const bad = legacy(doc.id, { id: "../evil id", label: "坏 ID" });
    expect(boardNodesToElements(docOf(doc.id).boardNodes).filter((e) => ghostMark(e)?.reviewId === bad.id).every((e) => /^[A-Za-z0-9_-]+$/.test(e.id))).toBe(true);
  });
});
