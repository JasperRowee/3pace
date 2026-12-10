import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  boardNodesToElements,
  elementsToBoardNodes,
  ghostMark,
  liveElements,
  sanitizeBoardScene,
  type Bot,
  type BoardElement,
  type BoardNode,
  type DocItem,
  type ReviewDiffItem,
} from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { upsertIncomingDocIntoSnapshot } from "../p2p/sync.ts";
import { createRequestHandler } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra REJECT round 2 · #3: board AI proposals are decided through ONE service whichever entry the user uses —
 * the shared per-hunk review route (/api/reviews/:id/hunks/:hunkId, the workspace review bar) accepts `nodes`
 * anchors and delegates to the board decision, with the same ACL and the same result as the board route.
 *
 * (harness shared with round 1)
 * Astra REJECT round 1 · board reads / writes through the generic doc routes resolve the caller from the request
 * context only (loopback / pair token / signed MCP session), enforce the doc ACL incl. bot limits (denial = approval
 * card, never a silent 403), AI ghost decisions stay referentially valid, several proposals may target one node,
 * and concurrent saves (desktop / mobile / P2P) merge per element instead of overwriting each other.
 */
const BOT_RO = "bot_board_ro";
const BOT_RW = "bot_board_rw";
const BOT_BLIND = "bot_board_blind";
const LAN = { "x-test-remote-ip": "192.168.1.20" };
let tmpDir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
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
  const handler = createRequestHandler(store, () => port, undefined, new RemoteAccessManager(tmpDir, () => port, { autoStart: false }));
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

async function createBoard(over: Record<string, unknown> = {}): Promise<DocItem> {
  const r = await call<{ doc: DocItem }>("POST", "/api/docs", { title: "白板", kind: "board", boardNodes: SEED, ...over });
  return r.json.doc;
}
const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const sceneOf = (id: string) => boardNodesToElements(docOf(id).boardNodes);
const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const versionsOf = (els: readonly BoardElement[]) => Object.fromEntries(els.filter((e) => !ghostMark(e)).map((e) => [e.id, e.version]));
const bump = (e: BoardElement, patch: Partial<BoardElement>): BoardElement => ({ ...e, ...patch, version: e.version + 1, versionNonce: e.versionNonce + 1, updated: Date.now() });

function dangling(els: readonly BoardElement[]): string[] {
  const live = liveElements([...els]);
  const has = new Set(live.map((e) => e.id));
  const bad: string[] = [];
  for (const e of live) {
    for (const end of [e.startBinding?.elementId, e.endBinding?.elementId]) if (end && !has.has(end)) bad.push(`${e.id}→${end}`);
    if (e.containerId && !has.has(e.containerId)) bad.push(`${e.id}∈${e.containerId}`);
    for (const b of e.boundElements ?? []) if (!has.has(b.id)) bad.push(`${e.id}∋${b.id}`);
  }
  return bad;
}

function propose(docId: string, ops: unknown[], botId = BOT_RW): ReviewDiffItem {
  const res = invokeRegisteredTool(store, { tool: "board_apply_ops", botId, args: { docId, baseVersionId: headOf(docId), ops } });
  if (!res.ok) throw new Error(String(res.reason));
  return (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
}

const liveIds = (id: string) => sceneOf(id).filter((e) => !ghostMark(e) && e.type === "rectangle").map((e) => e.id).sort();
const labels = (id: string) =>
  sceneOf(id)
    .filter((e) => !ghostMark(e) && e.type === "text" && e.containerId)
    .map((e) => e.text)
    .sort();
const ghostsOf = (id: string, reviewId: string) => sceneOf(id).filter((e) => ghostMark(e)?.reviewId === reviewId);

async function twoHunkProposal() {
  const doc = await createBoard();
  await new Promise((r) => setTimeout(r, 50));
  const review = propose(doc.id, [
    { op: "add_node", tempId: "x", label: "X 新节点", x: 0, y: 400 },
    { op: "add_node", tempId: "y", label: "Y 新节点", x: 400, y: 400 },
  ]);
  expect(review.hunks!.length).toBeGreaterThanOrEqual(2);
  for (const h of review.hunks!) expect(h.anchor.kind).toBe("nodes");
  return { doc, review };
}

describe("shared review route · board `nodes` hunks go through the board decision", () => {
  it("accept on the shared route lands the ghost, reject discards it (same effect as the board route)", async () => {
    const a = await twoHunkProposal();
    const [h1, h2] = a.review.hunks!;
    const r1 = await call("POST", `/api/reviews/${a.review.id}/hunks/${h1!.id}`, { decision: "accept" });
    expect(r1.status).toBe(200);
    expect(r1.json).toMatchObject({ ok: true });
    const r2 = await call("POST", `/api/reviews/${a.review.id}/hunks/${h2!.id}`, { decision: "reject" });
    expect(r2.status).toBe(200);
    const sharedLabels = labels(a.doc.id);
    expect(ghostsOf(a.doc.id, a.review.id)).toEqual([]);
    const ra = store.getSnapshot().reviewDiffs.find((r) => r.id === a.review.id)!;
    expect(ra.hunks!.find((h) => h.id === h1!.id)!.status).toBe("accepted");
    expect(ra.hunks!.find((h) => h.id === h2!.id)!.status).toBe("rejected");

    // the same decisions through the board route give the same board
    const b = await twoHunkProposal();
    const [g1, g2] = b.review.hunks!;
    expect((await call("POST", `/api/docs/${b.doc.id}/board/reviews/${b.review.id}`, { decision: "accept", hunkIds: [g1!.id] })).status).toBe(200);
    expect((await call("POST", `/api/docs/${b.doc.id}/board/reviews/${b.review.id}`, { decision: "reject", hunkIds: [g2!.id] })).status).toBe(200);
    expect(labels(b.doc.id)).toEqual(sharedLabels);
    expect(sharedLabels).toContain("X 新节点");
    expect(sharedLabels).not.toContain("Y 新节点");
    expect(dangling(sceneOf(a.doc.id))).toEqual([]);
  });

  it("a decision made on one entry is visible on the other (already decided → no double landing)", async () => {
    const { doc, review } = await twoHunkProposal();
    const [h1] = review.hunks!;
    await call("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "accept", hunkIds: [h1!.id] });
    const before = liveIds(doc.id);
    const again = await call("POST", `/api/reviews/${review.id}/hunks/${h1!.id}`, { decision: "reject" });
    expect(again.status).toBe(200);
    expect(liveIds(doc.id)).toEqual(before);
    expect(store.getSnapshot().reviewDiffs.find((r) => r.id === review.id)!.hunks!.find((h) => h.id === h1!.id)!.status).toBe("accepted");
  });

  it("the shared route keeps the board ACL: unpaired LAN is refused, a bot without write rights gets an approval card", async () => {
    const { doc, review } = await twoHunkProposal();
    const [h1] = review.hunks!;
    const lan = await call("POST", `/api/reviews/${review.id}/hunks/${h1!.id}`, { decision: "accept" }, LAN);
    expect(lan.status).toBe(401);
    const ro = await call("POST", `/api/reviews/${review.id}/hunks/${h1!.id}`, { decision: "accept" }, session(BOT_RO));
    expect(JSON.stringify(ro.json)).not.toContain('"status":"accepted"');
    expect(store.getSnapshot().reviewDiffs.find((r) => r.id === review.id)!.hunks!.find((h) => h.id === h1!.id)!.status).toBe("pending");
    expect(ghostsOf(doc.id, review.id).length).toBeGreaterThan(0);
  });
});
