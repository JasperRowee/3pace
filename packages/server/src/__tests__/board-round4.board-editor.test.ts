import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  boardNodesToElements,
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
 * Astra 6.2 · Track 4 board closing round:
 *  1. MCP `read_doc` checks the board read ACL (server-bound bot + caller) before any body / topology / version;
 *  2. generic doc entries (share / transfer-owner / PATCH / create) derive the caller from the request, check the
 *     resource, never let a generic assignment change grants / owner, and create + edit share one scene sanitizer;
 *  3. every board decision entry (board route, generic resolve, shared hunk route) runs one server path: identity,
 *     ACL, project content policy, explicit scope, element base versions — stale / denied = zero writes;
 *  4. legacy `board_ops` becomes a ghost proposal (the live board and its export stay as they were until accepted).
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

/* ------------------------------------------------------------------ */
/* 1 · read_doc                                                        */
/* ------------------------------------------------------------------ */

describe("#1 read_doc · board read ACL before body / topology / version", () => {
  const leaks = (out: unknown) => {
    const text = JSON.stringify(out);
    return text.includes(SECRET) || text.includes("headVersionId") || text.includes("topology") || text.includes("boardNodes");
  };

  it("a bot session without read rights gets nothing of the board — by id and by title", async () => {
    const doc = await createBoard();
    for (const args of [{ docId: doc.id }, { docTitle: "R4 白板" }]) {
      const r = await call<{ ok: boolean; code?: string }>("POST", "/api/tools/invoke", { tool: "read_doc", botId: BOT_BLIND, args }, session(BOT_BLIND));
      expect(r.json.ok, JSON.stringify(args)).toBe(false);
      expect(leaks(r.json), JSON.stringify(args)).toBe(false);
    }
  });

  it("an unpaired LAN request gets nothing of the board — by id and by title", async () => {
    const doc = await createBoard();
    for (const args of [{ docId: doc.id }, { docTitle: "R4 白板" }]) {
      const r = await call<{ ok: boolean }>("POST", "/api/tools/invoke", { tool: "read_doc", args }, LAN);
      expect(r.json.ok).not.toBe(true);
      expect(leaks(r.json), JSON.stringify(args)).toBe(false);
    }
  });

  it("a caller without a grant (server-derived friend identity) gets nothing; the denial is an approval card", () => {
    return (async () => {
      const doc = await createBoard();
      for (const args of [{ docId: doc.id }, { docTitle: "R4 白板" }]) {
        const out = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT_RO, callerUserId: FRIEND, args });
        expect(out.ok).toBe(false);
        expect(out.code).toBe("FILE_ACCESS_REQUIRED");
        expect(leaks(out)).toBe(false);
        expect((out as { actionCard?: { id: string } }).actionCard?.id).toBeTruthy();
      }
    })();
  });

  it("control: a read-enabled bot and the owner still get body, topology and the version", async () => {
    const doc = await createBoard();
    const r = await call<{ ok: boolean; data: { doc: { headVersionId: string | null; topology: string } } }>(
      "POST",
      "/api/tools/invoke",
      { tool: "read_doc", botId: BOT_RO, args: { docTitle: "R4 白板" } },
      session(BOT_RO),
    );
    expect(r.json.ok).toBe(true);
    expect(r.json.data.doc.topology).toContain(SECRET);
    expect(r.json.data.doc.headVersionId).toBe(headOf(doc.id));
    const owner = invokeRegisteredTool(store, { tool: "read_doc", args: { docId: doc.id } });
    expect(JSON.stringify(owner)).toContain(SECRET);
  });
});

/* ------------------------------------------------------------------ */
/* 2 · generic doc entries                                             */
/* ------------------------------------------------------------------ */

describe("#2 generic doc entries · server identity, resource ACL, PATCH whitelist, one scene sanitizer", () => {
  const evilGrant = [{ id: "g_evil", targetKind: "friend", targetId: FRIEND, targetName: "Mia", access: "admin" }];

  it("share: unpaired → 401, bot session (even claiming actorUserId) → refused; grants / visibility unchanged", async () => {
    const doc = await createBoard();
    const before = JSON.stringify({ g: docOf(doc.id).grants, v: docOf(doc.id).visibility });
    const lan = await call("POST", `/api/docs/${doc.id}/share`, { grants: evilGrant, visibility: "shared" }, LAN);
    expect(lan.status).toBe(401);
    const bot = await call<{ ok: boolean }>("POST", `/api/docs/${doc.id}/share`, { grants: evilGrant, visibility: "shared", actorUserId: store.getSnapshot().me.id }, session(BOT_RW));
    expect(bot.json.ok).toBe(false);
    expect(JSON.stringify({ g: docOf(doc.id).grants, v: docOf(doc.id).visibility })).toBe(before);
    // control: the local owner may share
    const own = await call<{ ok: boolean }>("POST", `/api/docs/${doc.id}/share`, { grants: evilGrant });
    expect(own.json.ok).toBe(true);
  });

  it("share: a body actorUserId never stands in for the request identity (friend board, loopback claiming the owner)", async () => {
    const doc = await createBoard();
    store.mutate("make_friend_board", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.ownerId = FRIEND;
      d.ownerNodeId = "iroh://node-r4-friend";
      d.isRemoteShared = true;
      d.grants = [{ id: "g_me", targetKind: "friend", targetId: snap.me.id, targetName: "我", access: "write" }] as never;
    });
    const before = JSON.stringify(docOf(doc.id).grants);
    const r = await call<{ ok?: boolean }>("POST", `/api/docs/${doc.id}/share`, { grants: evilGrant, actorUserId: FRIEND });
    expect(r.json.ok).not.toBe(true);
    expect(JSON.stringify(docOf(doc.id).grants)).toBe(before);
  });

  it("transfer-owner: unpaired → 401, bot session → refused; owner unchanged", async () => {
    const doc = await createBoard();
    const owner = docOf(doc.id).ownerId;
    expect((await call("POST", `/api/docs/${doc.id}/transfer-owner`, { newOwnerFriendId: FRIEND }, LAN)).status).toBe(401);
    const bot = await call<{ ok: boolean }>("POST", `/api/docs/${doc.id}/transfer-owner`, { newOwnerFriendId: FRIEND }, session(BOT_RW));
    expect(bot.json.ok).toBe(false);
    expect(docOf(doc.id).ownerId).toBe(owner);
    expect(docOf(doc.id).isRemoteShared ?? false).toBe(false);
  });

  // (a `kind` change is refused outright with 400 BOARD_KIND_IMMUTABLE since round 8 — see board-round8)
  it("PATCH: grants / owner / visibility / remote flags are not assignable on a board (owner and write bot alike)", async () => {
    const doc = await createBoard();
    const meId = store.getSnapshot().me.id;
    for (const headers of [{}, session(BOT_RW)]) {
      const r = await call<{ ok: boolean }>(
        "PATCH",
        `/api/docs/${doc.id}`,
        { title: "改名后", grants: evilGrant, accessGrants: evilGrant, ownerId: FRIEND, ownerNodeId: "iroh://evil", ownerName: "Evil", isRemoteShared: true, visibility: "shared", sharedByFriendId: FRIEND, createdByBotId: "bot_x" },
        headers,
      );
      expect(r.status).toBe(200);
      const d = docOf(doc.id);
      expect(d.title).toBe("改名后");
      expect(d.grants).toEqual([]);
      expect(d.ownerId).toBe(meId);
      expect(d.ownerNodeId ?? null).not.toBe("iroh://evil");
      expect(d.isRemoteShared ?? false).toBe(false);
      expect(d.visibility).toBe("private");
      expect(d.kind).toBe("board");
      expect(d.sharedByFriendId).toBeUndefined();
      expect(d.createdByBotId ?? null).toBeNull();
    }
  });

  it("create: same strict scene sanitizer as PATCH (unsafe element → 400, nothing created), ghosts dropped, owner from the server", async () => {
    const bad = makeElement("rectangle", "el_bad", { x: 0, y: 0, width: 100, height: 40 });
    const badCarrier = { id: "el_bad", kind: "rect", x: 0, y: 0, w: 100, h: 40, label: "", el: { ...bad, link: "javascript:alert(1)" } };
    const countBefore = store.getSnapshot().docs.length;
    const rejected = await call<{ ok: boolean; code?: string }>("POST", "/api/docs", { title: "坏白板", kind: "board", boardNodes: [badCarrier] });
    expect(rejected.status).toBe(400);
    expect(rejected.json.code).toBe("BAD_BOARD");
    expect(store.getSnapshot().docs.length).toBe(countBefore);
    // PATCH refuses the very same scene
    const doc = await createBoard();
    const patched = await call<{ code?: string }>("PATCH", `/api/docs/${doc.id}`, { boardNodes: [badCarrier] });
    expect(patched.status).toBe(400);
    expect(patched.json.code).toBe("BAD_BOARD");

    const ghost = { ...makeElement("rectangle", "g_forged", { x: 0, y: 0, width: 100, height: 40 }), customData: { ghost: { reviewId: "rev_x", hunkId: "rev_x:0", op: "add" } } };
    const created = await call<{ doc: DocItem }>("POST", "/api/docs", {
      title: "伪造白板",
      kind: "board",
      boardNodes: [...SEED, { id: "g_forged", kind: "rect", x: 0, y: 0, w: 100, h: 40, label: "", el: ghost }],
      ownerId: FRIEND,
      ownerNodeId: "iroh://evil",
      isRemoteShared: true,
      boardTombstones: { n_s: 999 },
    });
    expect(created.status).toBe(200);
    const d = docOf(created.json.doc.id);
    expect(d.ownerId).toBe(store.getSnapshot().me.id);
    expect(d.isRemoteShared ?? false).toBe(false);
    expect(d.ownerNodeId ?? null).not.toBe("iroh://evil");
    expect(boardNodesToElements(d.boardNodes).some((e) => ghostMark(e))).toBe(false);
    expect(d.boardTombstones ?? {}).toEqual({});
  });

  it("create: an unpaired request cannot create a board", async () => {
    const before = store.getSnapshot().docs.length;
    const r = await call("POST", "/api/docs", { title: "LAN 白板", kind: "board", boardNodes: SEED }, LAN);
    expect(r.status).toBe(401);
    expect(store.getSnapshot().docs.length).toBe(before);
  });
});

/* ------------------------------------------------------------------ */
/* 3 · one decision path                                               */
/* ------------------------------------------------------------------ */

type Entry = { name: string; decide: (docId: string, rv: ReviewDiffItem, headers?: Record<string, string>) => Promise<{ status: number; json: Record<string, unknown> }> };
const ENTRIES: Entry[] = [
  { name: "board route", decide: (docId, rv, h = {}) => call("POST", `/api/docs/${docId}/board/reviews/${rv.id}`, { decision: "accept", scope: "all" }, h) },
  { name: "generic resolve", decide: (_d, rv, h = {}) => call("POST", `/api/reviews/${rv.id}/resolve`, { action: "accept" }, h) },
  { name: "shared hunk route", decide: (_d, rv, h = {}) => call("POST", `/api/reviews/${rv.id}/hunks/${encodeURIComponent(rv.hunks![0]!.id)}`, { decision: "accept" }, h) },
];

describe("#3 every board decision entry · same identity / ACL / policy / base checks, zero writes when refused", () => {
  for (const entry of ENTRIES) {
    it(`${entry.name}: unpaired → 401, read-only bot → approval card; nothing changes`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", label: "提案改名" }]);
      const snap0 = frozen(doc.id, rv.id);
      expect((await entry.decide(doc.id, rv, LAN)).status).toBe(401);
      const ro = await entry.decide(doc.id, rv, session(BOT_RO));
      expect(ro.json.ok).toBe(false);
      expect(String(ro.json.code)).toMatch(/FORBIDDEN_NEEDS_APPROVAL|FILE_ACCESS_REQUIRED|confirmation/);
      expect(frozen(doc.id, rv.id)).toBe(snap0);
    });

    it(`${entry.name}: project content policy forbids → PROJECT_CONTENT_POLICY card; nothing changes`, async () => {
      const doc = await createBoard({ projectId: "proj_r4" });
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", label: "提案改名" }]);
      store.mutate("lock_project", (snap) => {
        snap.projects.find((p) => p.id === "proj_r4")!.contentPolicy.allowMemberDocEdit = false;
      });
      const snap0 = frozen(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.json.ok).toBe(false);
      expect(r.json.code).toBe("PROJECT_CONTENT_POLICY");
      expect((r.json.actionCard as { id?: string } | undefined)?.id).toBeTruthy();
      expect(frozen(doc.id, rv.id)).toBe(snap0);
    });

    it(`${entry.name}: element base moved after the proposal → DIFF_STALE; body, version and hunks unchanged`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", label: "提案改名" }]);
      // the user moves the proposal's target node after the AI read it (the editor moves the box and its bound
      // label together: both element versions move past the proposal's base)
      const els = boardNodesToElements(docOf(doc.id).boardNodes).filter((e) => !ghostMark(e));
      const base = Object.fromEntries(els.map((e) => [e.id, e.version]));
      const inNode = (e: BoardElement) => e.id === "n_s" || e.containerId === "n_s";
      const moved = els.map((e) => (inNode(e) ? { ...e, x: e.x + 40, version: e.version + 1, versionNonce: e.versionNonce + 1 } : e));
      const { elementsToBoardNodes } = await import("@3pace/shared");
      const saved = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: elementsToBoardNodes(moved), boardBase: base });
      expect(saved.status).toBe(200);
      const snap0 = frozen(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("DIFF_STALE");
      expect(frozen(doc.id, rv.id)).toBe(snap0);
    });

    it(`${entry.name}: an authorized accept lands the ghost (same result on every entry)`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "update_node", id: "n_s", label: "提案改名" }]);
      const r = await entry.decide(doc.id, rv);
      expect(r.status).toBe(200);
      expect(r.json.ok).toBe(true);
      expect(liveLabels(doc.id)).toContain("提案改名");
      expect(liveLabels(doc.id)).not.toContain(SECRET);
      expect(boardNodesToElements(docOf(doc.id).boardNodes).some((e) => ghostMark(e))).toBe(false);
      expect(reviewOf(rv.id).hunks!.every((h) => h.status === "accepted")).toBe(true);
    });
  }

  it("generic resolve (revert) discards the ghost through the same path; the live board is untouched", async () => {
    const doc = await createBoard();
    const liveBefore = liveLabels(doc.id);
    const rv = propose(doc.id, [{ op: "update_node", id: "n_s", label: "提案改名" }]);
    const r = await call<{ ok: boolean }>("POST", `/api/reviews/${rv.id}/resolve`, { action: "revert" });
    expect(r.json.ok).toBe(true);
    expect(liveLabels(doc.id)).toEqual(liveBefore);
    expect(boardNodesToElements(docOf(doc.id).boardNodes).some((e) => ghostMark(e))).toBe(false);
    expect(reviewOf(rv.id).status).toBe("reverted");
  });
});

/* ------------------------------------------------------------------ */
/* 4 · legacy board_ops                                                */
/* ------------------------------------------------------------------ */

describe("#4 legacy board_ops · a ghost proposal, never a direct write", () => {
  it("keeps the old arguments, proposes into the ghost layer, leaves the live board / export as is until accepted", async () => {
    const doc = await createBoard();
    const liveBefore = JSON.stringify(liveElements(boardNodesToElements(docOf(doc.id).boardNodes)).filter((e) => !ghostMark(e)));
    const headBefore = headOf(doc.id);
    const out = invokeRegisteredTool(store, {
      tool: "board_ops",
      botId: BOT_RW,
      args: { docId: doc.id, node: { id: "n_legacy", kind: "pill", x: 600, y: 0, w: 180, h: 60, label: "旧接口节点", connectToIds: ["n_s", "n_missing"] } },
    });
    expect(out.ok).toBe(true);
    const review = (out.data as { reviewDiff?: ReviewDiffItem }).reviewDiff!;
    expect(review?.kind).toBe("board");
    expect(review.hunks!.length).toBeGreaterThan(0);
    // live board + its export / read view unchanged: the new node exists only as a ghost
    const els = boardNodesToElements(docOf(doc.id).boardNodes);
    expect(JSON.stringify(liveElements(els).filter((e) => !ghostMark(e)))).toBe(liveBefore);
    expect(els.some((e) => ghostMark(e))).toBe(true);
    expect(liveLabels(doc.id)).not.toContain("旧接口节点");
    const read = invokeRegisteredTool(store, { tool: "read_doc", args: { docId: doc.id } });
    expect(String((read.data as { doc: { topology: string } }).doc.topology)).not.toContain("旧接口节点");
    // the owner's snapshot export (live elements) is unchanged too
    const list = await call<{ docs: DocItem[] }>("GET", "/api/docs");
    const listed = list.json.docs.find((d) => d.id === doc.id)!;
    expect(JSON.stringify(liveElements(boardNodesToElements(listed.boardNodes)).filter((e) => !ghostMark(e)))).toBe(liveBefore);
    expect(headOf(doc.id)).not.toBeNull();
    expect(headBefore).not.toBeNull();
    // accepting lands it
    const acc = await call<{ ok: boolean }>("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "accept", scope: "all" });
    expect(acc.json.ok).toBe(true);
    expect(liveLabels(doc.id)).toContain("旧接口节点");
  });

  it("without a node the legacy call is refused (no empty write)", async () => {
    const doc = await createBoard();
    const before = JSON.stringify(docOf(doc.id).boardNodes);
    const out = invokeRegisteredTool(store, { tool: "board_ops", botId: BOT_RW, args: { docId: doc.id } });
    expect(out.ok).toBe(false);
    expect(JSON.stringify(docOf(doc.id).boardNodes)).toBe(before);
  });
});
