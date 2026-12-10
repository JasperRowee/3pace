import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { boardNodesToElements, elementsToBoardNodes, ghostMark, type Bot, type BoardNode, type DocItem, type ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 4 · board HTTP routes. Caller identity comes only from the request context (loopback / pair token / signed
 * MCP session), every write is checked against the doc ACL (bot limits included) and a denial is an approval card,
 * never a silent 403. Ghost elements are server-owned: clients cannot forge, edit or drop them.
 */
const BOT_RO = "bot_board_ro";
const BOT_RW = "bot_board_rw";
let tmpDir: string;
let srv: RunningThreePaceServer;
const saved = { seed: process.env.THREE_PACE_DEMO_SEED, test: process.env.THREE_PACE_TEST_MODE };

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-board-routes-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  srv.store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT_RW,
      name: "白板 Bot",
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${BOT_RW}`,
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
    snap.bots.push({
      id: BOT_RO,
      name: "只读白板 Bot",
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${BOT_RO}`,
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: false,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
});
afterEach(async () => {
  await srv.close();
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
  const res = await fetch(`${srv.baseUrl}${p}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as T };
}

async function createBoard(): Promise<DocItem> {
  const r = await call<{ doc: DocItem }>("POST", "/api/docs", { title: "白板", kind: "board", boardNodes: SEED });
  return r.json.doc;
}
const docOf = (id: string) => srv.store.getSnapshot().docs.find((d) => d.id === id)!;
const sceneOf = (id: string) => boardNodesToElements(docOf(id).boardNodes);
const headOf = (id: string) => srv.store.vault?.getHead(id)?.versionId ?? null;

function propose(docId: string): ReviewDiffItem {
  const res = invokeRegisteredTool(srv.store, {
    tool: "board_apply_ops",
    botId: BOT_RW,
    args: {
      docId,
      baseVersionId: headOf(docId),
      ops: [
        { op: "add_node", tempId: "c", label: "C", x: 600, y: 0 },
        { op: "update_node", id: "n_a", label: "A2" },
      ],
    },
  });
  if (!res.ok) throw new Error(String(res.reason));
  return (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
}

describe("PATCH /api/docs/:id boardNodes · strict sanitize, server-owned ghosts", () => {
  it("rejects unsafe elements (embeddable / javascript: links) and writes nothing", async () => {
    const doc = await createBoard();
    const before = structuredClone(docOf(doc.id).boardNodes);
    const els = boardNodesToElements(docOf(doc.id).boardNodes);
    const evil = elementsToBoardNodes(els).map((n, i) => (i === 0 ? { ...n, el: { ...n.el!, type: "embeddable", link: "javascript:alert(1)" } } : n));
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: evil });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, code: "BAD_BOARD" });
    expect(docOf(doc.id).boardNodes).toEqual(before);
  });

  it("a forged ghost is ignored; pending server ghosts survive a client save that omits them", async () => {
    const doc = await createBoard();
    const review = propose(doc.id);
    const live = sceneOf(doc.id).filter((e) => !ghostMark(e));
    const forged = elementsToBoardNodes([
      ...live.map((e) => (e.id === "n_b" ? { ...e, x: 333, version: e.version + 1 } : e)),
      { ...live[0]!, id: "forged_ghost", customData: { ghost: { reviewId: review.id, hunkId: `${review.id}:0`, op: "add" as const } } },
    ]);
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: forged });
    expect(r.status).toBe(200);
    const scene = sceneOf(doc.id);
    expect(scene.some((e) => e.id === "forged_ghost")).toBe(false);
    expect(scene.find((e) => e.id === "n_b")!.x).toBe(333);
    const ghosts = scene.filter((e) => ghostMark(e));
    expect(new Set(ghosts.map((g) => ghostMark(g)!.hunkId))).toEqual(new Set(review.hunks!.map((h) => h.id)));
  });

  it("an old client's legacy save (no el) is migrated losslessly", async () => {
    const doc = await createBoard();
    const legacy: BoardNode[] = [...SEED, { id: "n_c", kind: "pill", x: 0, y: 200, w: 160, h: 60, label: "旧端", connectToIds: ["n_a"] }];
    const r = await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: legacy });
    expect(r.status).toBe(200);
    const nodes = docOf(doc.id).boardNodes!;
    expect(nodes.every((n) => n.el)).toBe(true);
    expect(nodes.find((n) => n.id === "n_c")).toMatchObject({ kind: "pill", label: "旧端", connectToIds: ["n_a"] });
  });
});

describe("POST /api/docs/:id/board/reviews/:reviewId · land / discard", () => {
  it("the local user lands one hunk and discards the rest", async () => {
    const doc = await createBoard();
    const review = propose(doc.id);
    const insert = review.hunks!.find((h) => h.op === "insert")!;
    const a = await call<{ ok: boolean; applied: string[] }>("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "accept", hunkIds: [insert.id] });
    expect(a.status).toBe(200);
    expect(a.json).toMatchObject({ ok: true, applied: [insert.id] });
    const r = await call("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "reject", scope: "all" });
    expect(r.status).toBe(200);
    const scene = sceneOf(doc.id);
    expect(scene.some((e) => ghostMark(e))).toBe(false);
    expect(scene.some((e) => e.type === "text" && e.text === "C")).toBe(true);
    expect(scene.some((e) => e.type === "text" && e.text === "A2")).toBe(false);
  });

  it("a bot without doc-write acting through its MCP session gets an approval card; nothing lands", async () => {
    const doc = await createBoard();
    const review = propose(doc.id);
    const token = issueMcpSessionToken(BOT_RO, null);
    const r = await call("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "accept", scope: "all" }, { [MCP_SESSION_HEADER]: token });
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect((r.json as { actionCard?: unknown }).actionCard).toBeTruthy();
    expect(sceneOf(doc.id).filter((e) => ghostMark(e)).length).toBeGreaterThan(0);
  });

  it("a whole-review revert through the generic review route discards every pending ghost", async () => {
    const doc = await createBoard();
    const review = propose(doc.id);
    const r = await call("POST", `/api/reviews/${review.id}/resolve`, { decision: "reverted", status: "reverted", action: "revert" });
    expect(r.status).toBe(200);
    // the next write settles the decided ghosts (lazy settlement)
    const live = sceneOf(doc.id).filter((e) => !ghostMark(e));
    expect((await call("PATCH", `/api/docs/${doc.id}`, { boardNodes: elementsToBoardNodes(live) })).status).toBe(200);
    const scene = sceneOf(doc.id);
    expect(scene.some((e) => ghostMark(e))).toBe(false);
    expect(scene.some((e) => e.type === "text" && e.text === "A2")).toBe(false);
  });

  it("bad decisions and unknown reviews are refused", async () => {
    const doc = await createBoard();
    const review = propose(doc.id);
    expect((await call("POST", `/api/docs/${doc.id}/board/reviews/${review.id}`, { decision: "maybe" })).status).toBe(400);
    expect((await call("POST", `/api/docs/${doc.id}/board/reviews/rev_nope`, { decision: "accept", scope: "all" })).status).toBe(404);
  });
});

describe("POST /api/docs/:id/board/annotate · mobile light annotation", () => {
  const ink = (id: string, extra: Record<string, unknown> = {}) => ({
    ...boardNodesToElements([{ id: "tmp", kind: "rect", x: 0, y: 0, w: 1, h: 1, label: "" }])[0]!,
    id,
    type: "freedraw",
    x: 10,
    y: 10,
    width: 40,
    height: 20,
    points: [
      [0, 0],
      [40, 20],
    ],
    pressures: [],
    simulatePressure: true,
    customData: undefined,
    ...extra,
  });

  it("appends stamped annotations", async () => {
    const doc = await createBoard();
    const r = await call<{ ok: boolean; added: string[] }>("POST", `/api/docs/${doc.id}/board/annotate`, { elements: [ink("ink_1")] });
    expect(r.status).toBe(200);
    expect(r.json.added).toEqual(["ink_1"]);
    const el = sceneOf(doc.id).find((e) => e.id === "ink_1")!;
    expect(el.customData?.by).toBe(srv.store.getSnapshot().me.id);
  });

  it("cannot modify existing elements, bind to them or forge ghosts", async () => {
    const doc = await createBoard();
    expect((await call("POST", `/api/docs/${doc.id}/board/annotate`, { elements: [ink("n_a")] })).status).toBe(400);
    expect(
      (await call("POST", `/api/docs/${doc.id}/board/annotate`, { elements: [ink("ink_g", { customData: { ghost: { reviewId: "r", hunkId: "r:0", op: "add" } } })] })).status,
    ).toBe(400);
    expect((await call("POST", `/api/docs/${doc.id}/board/annotate`, { elements: [ink("ink_t", { type: "embeddable" })] })).status).toBe(400);
    expect(sceneOf(doc.id).some((e) => e.id.startsWith("ink_"))).toBe(false);
  });

  it("a bot without doc-write gets an approval card", async () => {
    const doc = await createBoard();
    const r = await call("POST", `/api/docs/${doc.id}/board/annotate`, { elements: [ink("ink_2")] }, { [MCP_SESSION_HEADER]: issueMcpSessionToken(BOT_RO, null) });
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(sceneOf(doc.id).some((e) => e.id === "ink_2")).toBe(false);
  });
});
