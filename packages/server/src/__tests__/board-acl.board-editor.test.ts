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

describe("GET /api/docs/:id · board reads are ACL-checked", () => {
  it("an unpaired LAN caller gets 401 and no board content", async () => {
    const doc = await createBoard();
    const r = await call("GET", `/api/docs/${doc.id}`, undefined, LAN);
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.json)).not.toContain("n_a");
  });

  it("a bot session without read permission gets an approval card instead of the board", async () => {
    const doc = await createBoard();
    const r = await call("GET", `/api/docs/${doc.id}`, undefined, session(BOT_BLIND));
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect((r.json as { doc?: unknown }).doc).toBeUndefined();
    expect(JSON.stringify(r.json)).not.toContain("n_a");
  });

  it("the local owner and a readable bot session still read it", async () => {
    const doc = await createBoard();
    expect((await call<{ doc: DocItem }>("GET", `/api/docs/${doc.id}`)).json.doc.id).toBe(doc.id);
    expect((await call<{ doc: DocItem }>("GET", `/api/docs/${doc.id}`, undefined, session(BOT_RO))).json.doc.id).toBe(doc.id);
  });
});

describe("PATCH /api/docs/:id · board writes are ACL-checked with the server-resolved caller", () => {
  const edited = (docId: string) => elementsToBoardNodes(sceneOf(docId).map((e) => (e.id === "n_a" ? bump(e, { x: 999 }) : e)));

  it("an unpaired LAN caller cannot write, even claiming to be the owner", async () => {
    const doc = await createBoard();
    const me = store.getSnapshot().me.id;
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: edited(doc.id), actorUserId: me, title: "pwned" }, LAN);
    expect(r.status).toBe(401);
    expect(docOf(doc.id).title).toBe("白板");
    expect(sceneOf(doc.id).find((e) => e.id === "n_a")!.x).toBe(0);
  });

  it("a read-only bot gets an approval card; forging a writable botId in the body does not help", async () => {
    const doc = await createBoard();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: edited(doc.id), botId: BOT_RW }, session(BOT_RO));
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect((r.json as { actionCard?: unknown }).actionCard).toBeTruthy();
    expect(sceneOf(doc.id).find((e) => e.id === "n_a")!.x).toBe(0);
    // title-only patches of a board go through the same gate
    const t = await call("PATCH", `/api/docs/${doc.id}`, { title: "改名" }, session(BOT_RO));
    expect(t.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(docOf(doc.id).title).toBe("白板");
  });

  it("a board that is read-only for the local user (remote-owned, read grant) yields a card, not a write", async () => {
    const doc = await createBoard();
    const me = store.getSnapshot().me.id;
    store.mutate("make_remote", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.ownerId = "u_friend";
      d.ownerNodeId = "iroh://friendnode";
      d.isRemoteShared = true;
      d.grants = [{ targetKind: "friend", targetId: me, access: "read" }] as DocItem["grants"];
    });
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: edited(doc.id) });
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(sceneOf(doc.id).find((e) => e.id === "n_a")!.x).toBe(0);
  });

  it("a writable bot session saves; the stored identity is the session's, not the body's", async () => {
    const doc = await createBoard();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: edited(doc.id), actorUserId: "u_forged", botId: BOT_RO }, session(BOT_RW));
    expect(r.status).toBe(200);
    expect((r.json as { ok: boolean }).ok).toBe(true);
    expect(sceneOf(doc.id).find((e) => e.id === "n_a")!.x).toBe(999);
    expect(JSON.stringify(docOf(doc.id))).not.toContain("u_forged");
  });
});

describe("ghost decisions over HTTP stay referentially valid", () => {
  it("accepting only the hunk holding a new edge lands its new source node too (both marked accepted)", async () => {
    const doc = await createBoard();
    const review = propose(doc.id, [
      { op: "add_node", tempId: "x", label: "X", x: 600, y: 0 },
      { op: "add_node", tempId: "y", label: "Y", x: 900, y: 0 },
      { op: "connect", from: "x", to: "y" },
    ]);
    const scene = sceneOf(doc.id);
    const edge = scene.find((e) => ghostMark(e) && e.type === "arrow")!;
    const edgeHunk = ghostMark(edge)!.hunkId;
    const r = await call<{ ok: boolean; applied: string[]; review: ReviewDiffItem }>("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "accept", hunkIds: [edgeHunk] });
    expect(r.json.ok).toBe(true);
    expect(r.json.applied).toHaveLength(2);
    expect(r.json.review.hunks!.every((h) => h.status === "accepted")).toBe(true);
    const after = sceneOf(doc.id);
    expect(after.some((e) => ghostMark(e))).toBe(false);
    expect(after.some((e) => e.id === edge.id)).toBe(true);
    expect(dangling(after)).toEqual([]);
  });

  it("rejecting the source and accepting the edge's hunk never stores a dangling arrow", async () => {
    const doc = await createBoard();
    const review = propose(doc.id, [
      { op: "add_node", tempId: "x", label: "X", x: 600, y: 0 },
      { op: "add_node", tempId: "y", label: "Y", x: 900, y: 0 },
      { op: "connect", from: "x", to: "y" },
    ]);
    const scene = sceneOf(doc.id);
    const edgeHunk = ghostMark(scene.find((e) => ghostMark(e) && e.type === "arrow")!)!.hunkId;
    const other = review.hunks!.find((h) => h.id !== edgeHunk)!.id;
    await call("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "reject", hunkIds: [other] });
    await call("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "accept", hunkIds: [edgeHunk] });
    const after = sceneOf(doc.id);
    expect(dangling(after)).toEqual([]);
    expect(sanitizeBoardScene(after, { mode: "strict", allowGhost: true }).ok).toBe(true);
  });

  it("two pending proposals may update the same node and are decided one by one", async () => {
    const doc = await createBoard();
    const r1 = propose(doc.id, [{ op: "update_node", id: "n_a", label: "A-1" }]);
    const r2 = propose(doc.id, [{ op: "update_node", id: "n_a", label: "A-2" }]);
    expect(r1.id).not.toBe(r2.id);
    const ghosts = sceneOf(doc.id).filter((e) => ghostMark(e));
    expect(new Set(ghosts.map((g) => g.id)).size).toBe(ghosts.length);
    const a2 = await call<{ ok: boolean; applied: string[] }>("POST", `/api/docs/${doc.id}/board/reviews/${r2.id}`, { decision: "accept", scope: "all" });
    expect(a2.json.applied).toHaveLength(1);
    const a1 = await call<{ ok: boolean; stale: string[] }>("POST", `/api/docs/${doc.id}/board/reviews/${r1.id}`, { decision: "accept", scope: "all" });
    expect(a1.json.stale).toHaveLength(1);
    const label = sceneOf(doc.id).find((e) => e.type === "text" && e.containerId === "n_a")!.text;
    expect(label).toBe("A-2");
  });
});

describe("concurrent board writes merge per element", () => {
  const ink = (id: string) => ({
    ...boardNodesToElements([{ id: "tmp", kind: "rect", x: 0, y: 0, w: 1, h: 1, label: "" }])[0]!,
    id,
    type: "freedraw",
    x: 10,
    y: 400,
    width: 40,
    height: 20,
    points: [
      [0, 0],
      [40, 20],
    ],
    pressures: [],
    simulatePressure: true,
    customData: undefined,
  });

  it("a desktop save based on an older state keeps a mobile annotation made meanwhile, and both edits survive", async () => {
    const doc = await createBoard();
    const loaded = sceneOf(doc.id); // desktop opens the board
    const base = versionsOf(loaded);
    expect((await call("POST", `/api/docs/${doc.id}/board/annotate`, { elements: [ink("ink_phone")] })).status).toBe(200);
    const desktop = loaded.map((e) => (e.id === "n_b" ? bump(e, { x: 450 }) : e));
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: elementsToBoardNodes(desktop), boardBase: base });
    expect(r.status).toBe(200);
    const after = sceneOf(doc.id);
    expect(after.find((e) => e.id === "n_b")!.x).toBe(450);
    expect(after.some((e) => e.id === "ink_phone")).toBe(true);
    expect(JSON.stringify(docOf(doc.id))).not.toContain("boardBase");
  });

  it("a stale desktop save does not resurrect an element another client deleted", async () => {
    const doc = await createBoard();
    const loaded = sceneOf(doc.id);
    const base = versionsOf(loaded);
    // another client (fresh) deletes n_b and its arrow
    const other = loaded.filter((e) => e.id !== "n_b" && e.containerId !== "n_b" && e.type !== "arrow");
    expect((await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: elementsToBoardNodes(other), boardBase: base })).status).toBe(200);
    // the stale desktop moves n_a only
    const desktop = loaded.map((e) => (e.id === "n_a" ? bump(e, { y: 77 }) : e));
    await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: elementsToBoardNodes(desktop), boardBase: base });
    const after = sceneOf(doc.id);
    expect(after.some((e) => e.id === "n_b")).toBe(false);
    expect(after.find((e) => e.id === "n_a")!.y).toBe(77);
    expect(dangling(after)).toEqual([]);
  });

  it("a P2P update from a peer merges with a newer local edit instead of replacing the array", async () => {
    const doc = await createBoard();
    const loaded = sceneOf(doc.id);
    const peerAt = docOf(doc.id).updatedAt + 10;
    const peerNodes = elementsToBoardNodes(loaded.map((e) => (e.id === "n_b" ? { ...bump(e, { x: 321 }), updated: peerAt } : e)));
    // local edit after the peer's snapshot
    store.mutate("local_edit", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.boardNodes = elementsToBoardNodes(boardNodesToElements(d.boardNodes).map((e) => (e.id === "n_a" ? { ...bump(e, { x: 55 }), updated: peerAt + 100 } : e)));
      d.updatedAt = peerAt - 5;
    });
    store.mutate("p2p_in", (snap) => {
      upsertIncomingDocIntoSnapshot(snap, { ...docOf(doc.id), boardNodes: peerNodes, updatedAt: peerAt }, null, null, Date.now());
    });
    const after = sceneOf(doc.id);
    expect(after.find((e) => e.id === "n_a")!.x).toBe(55);
    expect(after.find((e) => e.id === "n_b")!.x).toBe(321);
  });
});
