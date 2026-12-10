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
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { createRequestHandler } from "../routes.ts";
import { evaluateDocAccess } from "../vault/doc-access.ts";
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-board-r8-"));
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

/** a proposal made before round 6: no content baseline on its ghosts */
function makeLegacy(docId: string, reviewId: string) {
  store.mutate("legacy_ghosts", (snap) => {
    const d = snap.docs.find((x) => x.id === docId)!;
    d.boardNodes = elementsToBoardNodes(
      boardNodesToElements(d.boardNodes).map((e) => {
        const g = ghostMark(e);
        if (!g || g.reviewId !== reviewId) return e;
        const { baseSha: _b, ...mark } = g as typeof g & { baseSha?: string };
        void _b;
        return { ...e, customData: { ...e.customData, ghost: mark } };
      }),
    );
  });
}
const loseBase = (reviewId: string) =>
  store.mutate("lose_base", (snap) => {
    snap.reviewDiffs.find((r) => r.id === reviewId)!.baseVersionId = "ver_missing_r8";
  });
/** the target node (+ its label / edges) vanished meanwhile (e.g. deleted on another device) */
function removeLive(docId: string, id: string) {
  store.mutate("p2p_delete", (snap) => {
    const d = snap.docs.find((x) => x.id === docId)!;
    const els = boardNodesToElements(d.boardNodes);
    d.boardNodes = elementsToBoardNodes(els.filter((e) => ghostMark(e) || (e.id !== id && e.containerId !== id && e.startBinding?.elementId !== id && e.endBinding?.elementId !== id)));
  });
  expect(boardNodesToElements(docOf(docId).boardNodes).some((e) => e.id === id && !ghostMark(e))).toBe(false);
}

describe("R8 #2 · legacy delete / update proposals are baseline-checked BEFORE the vanished-target shortcut", () => {
  for (const entry of ENTRIES) {
    it(`${entry.name}: legacy delete, base unrecoverable, target already gone → 409 DIFF_STALE, nothing written`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "delete", ids: ["n_s"] }]);
      makeLegacy(doc.id, rv.id);
      loseBase(rv.id);
      removeLive(doc.id, "n_s");
      await new Promise((r) => setTimeout(r, 30));
      const snap0 = frozen(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.status, JSON.stringify(r.json)).toBe(409);
      expect(r.json.code).toBe("DIFF_STALE");
      expect(frozen(doc.id, rv.id)).toBe(snap0);
    });

    it(`${entry.name}: legacy delete, base unrecoverable, target present → 409 DIFF_STALE, nothing written`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "delete", ids: ["n_s"] }]);
      makeLegacy(doc.id, rv.id);
      loseBase(rv.id);
      await new Promise((r) => setTimeout(r, 30));
      const snap0 = frozen(doc.id, rv.id);
      const r = await entry.decide(doc.id, rv);
      expect(r.status, JSON.stringify(r.json)).toBe(409);
      expect(frozen(doc.id, rv.id)).toBe(snap0);
    });

    it(`${entry.name}: legacy delete with a recoverable base, target already gone → lands (nothing left to delete)`, async () => {
      const doc = await createBoard();
      const rv = propose(doc.id, [{ op: "delete", ids: ["n_s"] }]);
      makeLegacy(doc.id, rv.id);
      removeLive(doc.id, "n_s");
      const r = await entry.decide(doc.id, rv);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect(boardNodesToElements(docOf(doc.id).boardNodes).some((e) => ghostMark(e)?.reviewId === rv.id)).toBe(false);
    });
  }
});

describe("R8 #1 · generic PATCH never converts a doc to / from a board, nor rewrites a board's ownership or grants", () => {
  const snapshotOf = (id: string) => {
    const d = docOf(id);
    return JSON.stringify({ kind: d.kind, ownerId: d.ownerId, ownerName: d.ownerName, ownerNodeId: d.ownerNodeId ?? null, grants: d.grants ?? [], visibility: d.visibility, content: d.content ?? "", boardNodes: d.boardNodes ?? null, versions: store.vault?.listVersions(id).length ?? 0, head: headOf(id) });
  };
  it("a text doc cannot be turned into a board (with or without boardNodes)", async () => {
    const created = await call<{ doc: DocItem }>("POST", "/api/docs", { title: "普通文档", kind: "doc", content: "正文" });
    const id = created.json.doc.id;
    await new Promise((r) => setTimeout(r, 40));
    const before = snapshotOf(id);
    for (const body of [{ kind: "board" }, { kind: "board", title: "改" }, { kind: "board", boardNodes: elementsToBoardNodes([makeElement("rectangle", "x_1", { x: 0, y: 0, width: 10, height: 10 })]) }]) {
      const r = await call("PATCH", `/api/docs/${id}`, body);
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json.ok).toBe(false);
      await new Promise((res) => setTimeout(res, 20));
      expect(snapshotOf(id)).toBe(before);
    }
  });
  it("a board cannot be turned into another kind; ownership / grants fields are refused, the board unchanged", async () => {
    const doc = await createBoard();
    const before = snapshotOf(doc.id);
    for (const body of [{ kind: "doc" }, { kind: "sheet", content: "x" }]) {
      const r = await call("PATCH", `/api/docs/${doc.id}`, body);
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      await new Promise((res) => setTimeout(res, 20));
      expect(snapshotOf(doc.id)).toBe(before);
    }
  });
  it("CRUD layer: generic assignment on a board refuses kind / ownership / grants even without the route filter", () => {
    const doc = createdBoardDirect();
    const before = snapshotOf(doc.id);
    for (const patch of [{ kind: "doc" }, { ownerId: "u_evil" }, { ownerNodeId: "node_evil" }, { grants: [{ id: "g", targetKind: "friend", targetId: "u_evil", targetName: "E", access: "write" }] }, { visibility: "public" }]) {
      const out = handleAssetAndStudioMutations(store).patchDoc(doc.id, patch as never) as { ok: boolean; code?: string };
      expect(out.ok, JSON.stringify(patch)).toBe(false);
      expect(out.code).toBe("BOARD_FIELD_FORBIDDEN");
      expect(snapshotOf(doc.id)).toBe(before);
    }
    // a doc cannot be converted INTO a board through generic assignment either
    const text = handleAssetAndStudioMutations(store).createDoc({ title: "t", kind: "doc", content: "c" }).doc;
    const out = handleAssetAndStudioMutations(store).patchDoc(text.id, { kind: "board" } as never) as { ok: boolean; code?: string };
    expect(out.ok).toBe(false);
    expect(docOf(text.id).kind).toBe("doc");
    // content-level fields still work
    expect((handleAssetAndStudioMutations(store).patchDoc(doc.id, { title: "新标题" } as never) as { ok: boolean }).ok).toBe(true);
    expect(docOf(doc.id).title).toBe("新标题");
  });
});

function createdBoardDirect(): { id: string } {
  return handleAssetAndStudioMutations(store).createDoc({ title: "CRUD 白板", kind: "board", boardNodes: SEED } as never).doc;
}

describe("R9 · generic board PATCH: locked fields equal to the current value never reach assignment / access derivation", () => {
  const lockedOf = (id: string) => {
    const d = docOf(id);
    return JSON.stringify({ kind: d.kind, ownerId: d.ownerId, ownerName: d.ownerName, ownerNodeId: d.ownerNodeId ?? null, isRemoteShared: d.isRemoteShared ?? null, grants: d.grants ?? null, visibility: d.visibility ?? null, nodes: d.boardNodes ?? null, versions: store.vault?.listVersions(id).length ?? 0, head: headOf(id) });
  };
  function sharedBoard(grants: DocItem["grants"]): string {
    const id = createdBoardDirect().id;
    store.mutate("test_share_board", (snap) => {
      const d = snap.docs.find((x) => x.id === id)!;
      d.visibility = "shared";
      d.grants = grants;
    });
    return id;
  }
  const PROJECT_GRANT = [{ id: "g_p", targetKind: "project", targetId: "p_1", targetName: "P", access: "read" }] as unknown as DocItem["grants"];
  for (const [label, grants] of [["empty grants", [] as unknown as DocItem["grants"]], ["project grant", PROJECT_GRANT]] as const) {
    it(`CRUD: shared board (${label}) + same-value grants / ownership / kind → shared state, owner, grants and versions unchanged`, async () => {
      const id = sharedBoard(grants);
      await new Promise((r) => setTimeout(r, 40));
      const d0 = docOf(id);
      const before = lockedOf(id);
      for (const patch of [
        { grants: structuredClone(d0.grants) },
        { grants: structuredClone(d0.grants), ownerId: d0.ownerId, kind: "board" },
        { grants: structuredClone(d0.grants), visibility: "shared" },
        { ownerId: d0.ownerId, ownerName: d0.ownerName, kind: "board" },
      ]) {
        const out = handleAssetAndStudioMutations(store).patchDoc(id, patch as never) as { ok: boolean };
        expect(out.ok, JSON.stringify(patch)).toBe(true);
        await new Promise((r) => setTimeout(r, 20));
        expect(lockedOf(id), JSON.stringify(patch)).toBe(before);
        expect(docOf(id).visibility).toBe("shared");
      }
    });
  }
  it("CRUD: same-value grants together with a content field → only the content field changes", () => {
    const id = sharedBoard([] as unknown as DocItem["grants"]);
    const d0 = docOf(id);
    const out = handleAssetAndStudioMutations(store).patchDoc(id, { title: "共享白板改名", grants: [] } as never) as { ok: boolean };
    expect(out.ok).toBe(true);
    expect(docOf(id).title).toBe("共享白板改名");
    expect(docOf(id).visibility).toBe("shared");
    expect(docOf(id).grants).toEqual(d0.grants);
    expect(docOf(id).ownerId).toBe(d0.ownerId);
  });
  it("route: shared board PATCH with same-value grants keeps it shared", async () => {
    const id = sharedBoard([] as unknown as DocItem["grants"]);
    await new Promise((r) => setTimeout(r, 40));
    const before = lockedOf(id);
    const r = await call("PATCH", `/api/docs/${id}`, { grants: [], visibility: "shared" });
    expect(r.status).toBeLessThan(500);
    await new Promise((res) => setTimeout(res, 20));
    expect(lockedOf(id)).toBe(before);
  });
});

describe("R10 · board project / group membership is access-relevant: generic assignment never changes it", () => {
  const ME_LOCAL = () => ({ id: store.getSnapshot().me.id, isLocal: true });
  const writeAllowed = (id: string) => evaluateDocAccess(store.getSnapshot(), docOf(id), ME_LOCAL(), "write").allowed;
  const accessOf = (id: string) => {
    const d = docOf(id);
    return JSON.stringify({
      kind: d.kind, ownerId: d.ownerId, ownerName: d.ownerName, ownerNodeId: d.ownerNodeId ?? null, projectId: d.projectId ?? null, groupId: d.groupId ?? null,
      grants: d.grants ?? null, visibility: d.visibility ?? null, nodes: d.boardNodes ?? null, updatedAt: d.updatedAt,
      versions: store.vault?.listVersions(id).length ?? 0, head: headOf(id), write: writeAllowed(id),
    });
  };
  /** a project-shared board owned by a peer: the local user may write ONLY through the project membership */
  function peerProjectBoard(): string {
    const id = createdBoardDirect().id;
    store.mutate("test_peer_project_board", (snap) => {
      const d = snap.docs.find((x) => x.id === id)!;
      d.ownerId = FRIEND;
      d.ownerName = "Mia";
      d.ownerNodeId = "iroh://node-r4-friend";
      d.isRemoteShared = true;
      d.visibility = "shared";
      d.projectId = "proj_r4";
      d.groupId = null;
      d.grants = [];
    });
    return id;
  }

  it("precondition: the peer board is writable only through its project", () => {
    const id = peerProjectBoard();
    expect(writeAllowed(id)).toBe(true);
  });

  for (const patch of [{ projectId: "proj_missing" }, { projectId: null }, { groupId: "grp_missing" }, { projectId: "proj_missing", groupId: "grp_x", title: "顺带改名" }]) {
    it(`CRUD patchDoc ${JSON.stringify(patch)} → BOARD_FIELD_FORBIDDEN, doc / versions / ownership / effective access unchanged`, async () => {
      const id = peerProjectBoard();
      await new Promise((r) => setTimeout(r, 40));
      const before = accessOf(id);
      const out = handleAssetAndStudioMutations(store).patchDoc(id, patch as never) as { ok: boolean; code?: string; fields?: string[] };
      expect(out.ok).toBe(false);
      expect(out.code).toBe("BOARD_FIELD_FORBIDDEN");
      expect(out.fields?.some((f) => f === "projectId" || f === "groupId")).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect(accessOf(id)).toBe(before);
      expect(docOf(id).title).toBe("CRUD 白板");
    });
  }

  it("CRUD: same-value projectId / groupId are dropped — content field still applies, membership + access unchanged", () => {
    const id = peerProjectBoard();
    const out = handleAssetAndStudioMutations(store).patchDoc(id, { projectId: "proj_r4", groupId: null, title: "项目白板改名" } as never) as { ok: boolean };
    expect(out.ok).toBe(true);
    expect(docOf(id).title).toBe("项目白板改名");
    expect(docOf(id).projectId).toBe("proj_r4");
    expect(writeAllowed(id)).toBe(true);
  });

  it("CRUD: a non-board doc can still be moved between projects (lock is board-only)", () => {
    const text = handleAssetAndStudioMutations(store).createDoc({ title: "普通文档", kind: "doc", content: "x" } as never).doc;
    const out = handleAssetAndStudioMutations(store).patchDoc(text.id, { projectId: "proj_r4" } as never) as { ok: boolean };
    expect(out.ok).toBe(true);
    expect(docOf(text.id).projectId).toBe("proj_r4");
  });

  it("route PATCH with projectId / groupId on the board: membership and effective access unchanged", async () => {
    const id = peerProjectBoard();
    await new Promise((r) => setTimeout(r, 40));
    const before = accessOf(id);
    const r = await call("PATCH", `/api/docs/${id}`, { projectId: "proj_missing", groupId: "grp_missing" });
    expect(r.status).toBeLessThan(500);
    await new Promise((res) => setTimeout(res, 20));
    expect(JSON.parse(accessOf(id)).projectId).toBe("proj_r4");
    expect(JSON.parse(accessOf(id)).write).toBe(JSON.parse(before).write);
  });
});
