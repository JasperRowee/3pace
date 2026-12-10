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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-board-r7-"));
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

/**
 * P2P inbound: the peer copy of n_s has the SAME version AND versionNonce, only `patch` differs; the merge keeps
 * the lexicographically lower JSON. Tries a few values until the peer copy is the one the server keeps.
 */
function peerContentTieEdit(docId: string, variants: Array<Partial<BoardElement>>): BoardElement {
  const els = boardNodesToElements(docOf(docId).boardNodes).filter((e) => !ghostMark(e));
  const target = els.find((e) => e.id === "n_s")!;
  for (const patch of variants) {
    const peer = els.map((e) => (e.id === "n_s" ? { ...e, ...patch } : e));
    const trial = mergeBoardReplicas(docOf(docId), { boardNodes: elementsToBoardNodes(peer), boardTombstones: {} });
    const won = boardNodesToElements(trial.boardNodes).find((e) => e.id === "n_s")!;
    if (JSON.stringify(won) === JSON.stringify(target)) continue;
    store.mutate("p2p_board_inbound", (snap) => {
      const d = snap.docs.find((x) => x.id === docId)!;
      d.boardNodes = trial.boardNodes;
      d.boardTombstones = trial.boardTombstones;
    });
    const now = boardNodesToElements(docOf(docId).boardNodes).find((e) => e.id === "n_s")!;
    expect(now.version).toBe(target.version);
    expect(now.versionNonce).toBe(target.versionNonce);
    expect(now.index).toBe(target.index);
    return now;
  }
  throw new Error("no peer variant won the content tie-break");
}

/** strip the round-6 content baseline from every ghost of a review: what a proposal made before it looked like */
function makeLegacy(docId: string, reviewId: string) {
  store.mutate("legacy_ghosts", (snap) => {
    const d = snap.docs.find((x) => x.id === docId)!;
    const els = boardNodesToElements(d.boardNodes).map((e) => {
      const g = ghostMark(e);
      if (!g || g.reviewId !== reviewId) return e;
      const { baseSha: _b, ...mark } = g as typeof g & { baseSha?: string };
      void _b;
      return { ...e, customData: { ...e.customData, ghost: mark } };
    });
    d.boardNodes = elementsToBoardNodes(els);
  });
  const ghosts = boardNodesToElements(docOf(docId).boardNodes).filter((e) => ghostMark(e)?.reviewId === reviewId);
  expect(ghosts.length).toBeGreaterThan(0);
  expect(ghosts.every((g) => (ghostMark(g) as { baseSha?: string }).baseSha === undefined)).toBe(true);
}
const xShifts = (t: BoardElement) => [-10, 10, -1, 1, -100, 100].map((d) => ({ x: t.x + d }));

describe("R7 #1 · a legacy proposal (no baseSha) is checked against the trusted base version, else 409", () => {
  for (const entry of ENTRIES) {
    it(`${entry.name}: same version + nonce peer copy kept by content → 409 DIFF_STALE, nothing written`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", x: 120 }]);
      makeLegacy(doc.id, rv.id);
      const base = boardNodesToElements(docOf(doc.id).boardNodes).find((e) => e.id === "n_s")!;
      const now = peerContentTieEdit(doc.id, xShifts(base));
      await new Promise((r) => setTimeout(r, 30));
      const snap0 = frozen(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.status, JSON.stringify(r.json)).toBe(409);
      expect(r.json.code).toBe("DIFF_STALE");
      expect(frozen(doc.id, rv.id)).toBe(snap0);
      expect(boardNodesToElements(docOf(doc.id).boardNodes).find((e) => e.id === "n_s")!.x).toBe(now.x);
    });

    it(`${entry.name}: untouched legacy proposal → its baseline is restored from the base version and it lands`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", x: 120 }]);
      makeLegacy(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect(boardNodesToElements(docOf(doc.id).boardNodes).find((e) => e.id === "n_s")!.x).toBe(120);
    });

    it(`${entry.name}: legacy proposal whose base version cannot be found → 409 DIFF_STALE, nothing written`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", x: 120 }]);
      makeLegacy(doc.id, rv.id);
      store.mutate("lose_base", (snap) => {
        snap.reviewDiffs.find((r) => r.id === rv.id)!.baseVersionId = "ver_missing_r7";
      });
      await new Promise((r) => setTimeout(r, 30));
      const snap0 = frozen(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.status, JSON.stringify(r.json)).toBe(409);
      expect(r.json.code).toBe("DIFF_STALE");
      expect(frozen(doc.id, rv.id)).toBe(snap0);
    });
  }
});

describe("R7 #2 · a desktop save from an older copy never undoes the copy the server kept", () => {
  it("unedited element (version = base) keeps the server's content winner; the edited one lands", async () => {
    const doc = await createBoard();
    const stale = boardNodesToElements(docOf(doc.id).boardNodes).filter((e) => !ghostMark(e));
    const base = Object.fromEntries(stale.map((e) => [e.id, e.version]));
    const target = stale.find((e) => e.id === "n_s")!;
    const won = peerContentTieEdit(doc.id, xShifts(target));
    expect(won.x).not.toBe(target.x);
    // the desktop still shows its old copy of n_s and only moves n_t
    const t0 = stale.find((e) => e.id === "n_t")!;
    const client = stale.map((e) => (e.id === "n_t" ? { ...e, x: e.x + 33, version: e.version + 1, versionNonce: e.versionNonce + 1 } : e));
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: elementsToBoardNodes(client), boardBase: base });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const after = boardNodesToElements(docOf(doc.id).boardNodes);
    expect(after.find((e) => e.id === "n_s")!.x).toBe(won.x);
    expect(JSON.stringify(after.find((e) => e.id === "n_s"))).toBe(JSON.stringify(boardNodesToElements(docOf(doc.id).boardNodes).find((e) => e.id === "n_s")));
    expect(after.find((e) => e.id === "n_t")!.x).toBe(t0.x + 33);
  });

  it("the same unedited copy against the server's nonce winner keeps the server copy too", async () => {
    const doc = await createBoard();
    const stale = boardNodesToElements(docOf(doc.id).boardNodes).filter((e) => !ghostMark(e));
    const base = Object.fromEntries(stale.map((e) => [e.id, e.version]));
    const target = stale.find((e) => e.id === "n_s")!;
    const won = peerContentTieEdit(doc.id, xShifts(target));
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: elementsToBoardNodes(stale), boardBase: base });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(boardNodesToElements(docOf(doc.id).boardNodes).find((e) => e.id === "n_s")!.x).toBe(won.x);
  });
});
