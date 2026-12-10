import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  boardNodesToElements,
  ghostMark,
  liveElements,
  serializeBoardTopology,
  type Bot,
  type BoardNode,
  type DocItem,
  type FileContextCapsule,
  type ReviewDiffItem,
} from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { decideBoardReview, normalizeIncomingContextCapsule, renderDocSelectionForBot } from "../tool-doc-ops.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 4 · board_apply_ops: the AI proposes board changes as ghost elements + Track 0 hunks (never a direct
 * canvas write), through the same permission chain as doc_apply_ops (bot call policy → project content policy →
 * file access → strict approval), with an optimistic version lock and a pre-AI checkpoint.
 */
const BOT = "bot_board_ops";
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const SEED: BoardNode[] = [
  { id: "n_api", kind: "rect", x: 0, y: 0, w: 180, h: 64, label: "API", connectToIds: ["n_db"] },
  { id: "n_db", kind: "note", x: 300, y: 0, w: 180, h: 64, label: "DB", sublabel: "WAL" },
  { id: "n_secret", kind: "rect", x: 0, y: 200, w: 180, h: 64, label: "机密节点" },
];

function setup(opts: { allowWrite?: boolean; owner?: "me" | "friend"; kind?: "board" | "doc"; grantFriendWrite?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-board-ops-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT,
      name: "白板 Bot",
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${BOT}`,
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: opts.allowWrite ?? true,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
  const crud = handleAssetAndStudioMutations(store);
  const kind = opts.kind ?? "board";
  const doc = crud.createDoc({ title: "架构图", kind, content: "", ...(kind === "board" ? { boardNodes: structuredClone(SEED) } : {}) }).doc;
  if (opts.owner === "friend") {
    store.mutate("seed_owner", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.ownerId = "u_friend";
      d.ownerName = "Friend";
      d.grants = [];
    });
  }
  if (opts.grantFriendWrite) {
    store.mutate("seed_grant", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never];
    });
  }
  return { store, doc };
}

const docOf = (store: ThreePaceStore, id: string): DocItem => store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (store: ThreePaceStore, docId: string): string | null => store.vault?.getHead(docId)?.versionId ?? null;
const sceneOf = (store: ThreePaceStore, id: string) => boardNodesToElements(docOf(store, id).boardNodes);
const liveTopology = (store: ThreePaceStore, id: string) => serializeBoardTopology(liveElements(sceneOf(store, id)).filter((e) => !ghostMark(e)));

function apply(store: ThreePaceStore, docId: string, ops: unknown[], extra: { baseVersionId?: string | null; callerUserId?: string } = {}) {
  return invokeRegisteredTool(store, {
    tool: "board_apply_ops",
    botId: BOT,
    ...(extra.callerUserId ? { callerUserId: extra.callerUserId } : {}),
    args: { docId, baseVersionId: "baseVersionId" in extra ? extra.baseVersionId : headOf(store, docId), summary: "加缓存层", ops },
  });
}

const PROPOSAL = [
  { op: "add_node", tempId: "cache", label: "Redis 缓存", x: 600, y: 0 },
  { op: "connect", from: "n_api", to: "cache", label: "读穿透" },
  { op: "update_node", id: "n_api", label: "API v2" },
];

describe("board_apply_ops · registration and proposal", () => {
  it("is a registered doc_write tool", () => {
    expect(TOOL_DESCRIPTORS.find((t) => t.name === "board_apply_ops")).toMatchObject({ category: "docs", surface: "doc_write" });
  });

  it("proposes ghosts + per-node hunks with a pre-AI checkpoint; the live canvas is untouched", () => {
    const { store, doc } = setup();
    const before = liveTopology(store, doc.id);
    const nodesBefore = structuredClone(docOf(store, doc.id).boardNodes);
    const res = apply(store, doc.id, PROPOSAL);
    expect(res).toMatchObject({ ok: true, status: "executed", code: "OK" });
    const review = (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
    expect(review).toMatchObject({ kind: "board", docId: doc.id, status: "pending", botId: BOT });
    expect(review.baseVersionId).toBeTruthy();
    // pre-AI checkpoint: the base version holds the board exactly as it was before the proposal
    expect(store.vault!.getVersion(doc.id, review.baseVersionId!)!.body.boardNodes).toEqual(nodesBefore);
    expect(store.vault!.listVersions(doc.id)[0]).toMatchObject({ id: review.afterVersionId, reviewId: review.id });
    expect(review.hunks!.map((h) => h.op).sort()).toEqual(["insert", "replace"]);
    expect(review.hunks!.every((h) => h.anchor.kind === "nodes")).toBe(true);
    expect(liveTopology(store, doc.id)).toBe(before);
    const ghosts = sceneOf(store, doc.id).filter((e) => ghostMark(e));
    expect(ghosts.length).toBeGreaterThan(0);
    expect(ghosts.every((g) => ghostMark(g)!.reviewId === review.id)).toBe(true);
    // the review is visible in the snapshot (shell AI badge / chat review card)
    expect(store.getSnapshot().reviewDiffs.some((r) => r.id === review.id)).toBe(true);
  });

  it("a stale baseVersionId is refused with the live topology and nothing is written", () => {
    const { store, doc } = setup();
    const nodesBefore = structuredClone(docOf(store, doc.id).boardNodes);
    const res = apply(store, doc.id, PROPOSAL, { baseVersionId: "v_old" });
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(String((res.data as { topology?: string }).topology)).toContain("#n_api");
    expect(docOf(store, doc.id).boardNodes).toEqual(nodesBefore);
    expect(store.getSnapshot().reviewDiffs.filter((r) => r.kind === "board")).toHaveLength(0);
  });

  it("refuses calls without baseVersionId, bad ops and non-board docs", () => {
    const { store, doc } = setup();
    const raw = invokeRegisteredTool(store, { tool: "board_apply_ops", botId: BOT, args: { docId: doc.id, ops: PROPOSAL } });
    expect(raw).toMatchObject({ ok: false, code: "BAD_OPS" });
    expect(apply(store, doc.id, [{ op: "update_node", id: "ghost_id", label: "x" }])).toMatchObject({ ok: false, code: "BAD_OPS" });
    const plain = setup({ kind: "doc" });
    expect(apply(plain.store, plain.doc.id, PROPOSAL)).toMatchObject({ ok: false, code: "BAD_OPS" });
  });

  it("an external caller of a bot without doc-write policy gets an approval card (never a silent 403) and writes nothing", () => {
    // the friend may write the board (grant), but the bot does not lend board writes to external callers
    const { store, doc } = setup({ allowWrite: false, grantFriendWrite: true });
    const nodesBefore = structuredClone(docOf(store, doc.id).boardNodes);
    const res = apply(store, doc.id, PROPOSAL, { callerUserId: "u_friend" });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("confirmation_required");
    expect(res.actionCard).toBeTruthy();
    expect(docOf(store, doc.id).boardNodes).toEqual(nodesBefore);
  });

  it("a caller without write access to someone else's board gets an approval card", () => {
    const { store, doc } = setup({ owner: "friend" });
    const res = apply(store, doc.id, PROPOSAL, { callerUserId: "u_stranger" });
    expect(res).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(res.actionCard).toBeTruthy();
    expect(sceneOf(store, doc.id).some((e) => ghostMark(e))).toBe(false);
  });

  it("at most three pending proposals per board", () => {
    const { store, doc } = setup();
    for (let i = 0; i < 3; i += 1) {
      expect(apply(store, doc.id, [{ op: "add_node", tempId: `t${i}`, label: `N${i}` }]).ok).toBe(true);
    }
    expect(apply(store, doc.id, [{ op: "add_node", tempId: "t9", label: "N9" }])).toMatchObject({ ok: false, code: "BAD_OPS" });
  });

  it("the legacy board_ops tool still works for old bots — as a ghost proposal, not a direct write (Astra 6.2 #4)", () => {
    const { store, doc } = setup();
    const res = invokeRegisteredTool(store, { tool: "board_ops", botId: BOT, args: { docId: doc.id, node: { label: "旧接口节点" } } });
    expect(res.ok).toBe(true);
    expect((res.data as { reviewDiff: ReviewDiffItem }).reviewDiff.kind).toBe("board");
    // the live board is unchanged until the user accepts (acceptance is covered in board-round4)
    expect(liveTopology(store, doc.id)).not.toContain("旧接口节点");
  });

  it("read_doc returns the board topology and the version lock for board_apply_ops", () => {
    const { store, doc } = setup();
    const res = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT, args: { docId: doc.id } });
    expect(res.ok).toBe(true);
    const data = (res.data as { doc: { headVersionId?: string | null; topology?: string } }).doc;
    expect(data.headVersionId).toBe(headOf(store, doc.id));
    expect(data.topology).toContain('#n_api rect "API"');
  });
});

describe("decideBoardReview · land or discard hunks", () => {
  function proposed() {
    const ctx = setup();
    const res = apply(ctx.store, ctx.doc.id, PROPOSAL);
    const review = (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
    return { ...ctx, review };
  }
  const decide = (store: ThreePaceStore, docId: string, reviewId: string, decision: "accept" | "reject", hunkIds?: string[]) =>
    store.mutate("board_review_decide", (snap, helpers) => decideBoardReview(snap, helpers, { docId, reviewId, decision, scope: hunkIds ?? "all", actorId: snap.me.id }));

  it("accepting one hunk lands it; rejecting the other discards it; the review settles as partial", () => {
    const { store, doc, review } = proposed();
    const insert = review.hunks!.find((h) => h.op === "insert")!;
    const replace = review.hunks!.find((h) => h.op === "replace")!;
    const a = decide(store, doc.id, review.id, "accept", [insert.id]);
    expect(a).toMatchObject({ ok: true, applied: [insert.id], stale: [] });
    expect(liveTopology(store, doc.id)).toContain("Redis 缓存");
    expect(liveTopology(store, doc.id)).toContain('"API"');
    const r = decide(store, doc.id, review.id, "reject", [replace.id]);
    expect(r.ok).toBe(true);
    expect(sceneOf(store, doc.id).some((e) => ghostMark(e))).toBe(false);
    expect(liveTopology(store, doc.id)).not.toContain("API v2");
    expect(store.getSnapshot().reviewDiffs.find((x) => x.id === review.id)!.status).toBe("partial");
  });

  it("accept-all lands everything and records a new version", () => {
    const { store, doc, review } = proposed();
    const v0 = store.vault!.listVersions(doc.id).length;
    expect(decide(store, doc.id, review.id, "accept").ok).toBe(true);
    expect(liveTopology(store, doc.id)).toContain("API v2");
    expect(store.getSnapshot().reviewDiffs.find((x) => x.id === review.id)!.status).toBe("accepted");
    expect(store.vault!.listVersions(doc.id).length).toBeGreaterThan(v0);
  });

  it("a hunk whose node the user edited after the proposal is stale: the user's edit is kept", () => {
    const { store, doc, review } = proposed();
    store.mutate("user_edit", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      const els = boardNodesToElements(d.boardNodes).map((e) =>
        e.type === "text" && e.containerId === "n_api" ? { ...e, text: "用户改名", originalText: "用户改名", version: e.version + 1 } : e,
      );
      d.boardNodes = els.length ? (structuredClone(d.boardNodes ?? []).map((n) => ({ ...n, el: els.find((e) => e.id === n.id) ?? n.el, ...(n.id === "n_api" ? { label: "用户改名" } : {}) })) as BoardNode[]) : d.boardNodes;
    });
    const replace = review.hunks!.find((h) => h.op === "replace")!;
    const out = decide(store, doc.id, review.id, "accept", [replace.id]);
    expect(out).toMatchObject({ ok: true, stale: [replace.id] });
    expect(liveTopology(store, doc.id)).toContain("用户改名");
    expect(liveTopology(store, doc.id)).not.toContain("API v2");
  });

  it("unknown review / foreign doc / non-board review are refused", () => {
    const { store, doc, review } = proposed();
    expect(decide(store, doc.id, "rev_nope", "accept")).toMatchObject({ ok: false, code: "REVIEW_NOT_FOUND" });
    expect(decide(store, "doc_other", review.id, "accept")).toMatchObject({ ok: false });
  });
});

describe("board selection capsule · server-side ACL and server-rendered topology", () => {
  const capsule = (docId: string, nodeIds: string[], excerpt = "客户端伪造的 SECRET 摘录"): FileContextCapsule => ({
    targetKind: "doc",
    targetId: docId,
    title: "架构图",
    editor: {
      v: 1,
      editorKind: "board",
      targetId: docId,
      source: "doc",
      title: "架构图",
      baseVersionId: null,
      anchor: { kind: "nodes", nodeIds },
      excerpt,
      label: `${nodeIds.length} 个节点`,
    },
  });

  it("intake drops the structured selection when the readers cannot read the board, stamps the head otherwise", () => {
    const { store, doc } = setup();
    const lookup = (canRead: boolean) => ({
      getDoc: (id: string) => store.getSnapshot().docs.find((d) => d.id === id),
      headOf: (id: string) => headOf(store, id),
      canRead: () => canRead,
    });
    expect(normalizeIncomingContextCapsule(capsule(doc.id, ["n_api"]), ["u_x"], lookup(false))?.editor).toBeUndefined();
    const ok = normalizeIncomingContextCapsule(capsule(doc.id, ["n_api"]), ["u_me"], lookup(true))!;
    expect(ok.editor?.editorKind).toBe("board");
    expect(ok.serverHeadVersionId).toBe(headOf(store, doc.id));
  });

  it("the bot sees the live topology of the selected nodes (not the client excerpt, not unselected labels) + the write contract", () => {
    const { store, doc } = setup();
    const text = renderDocSelectionForBot(docOf(store, doc.id), { ...capsule(doc.id, ["n_api"]), serverHeadVersionId: headOf(store, doc.id) })!;
    expect(text).toContain("board_apply_ops");
    expect(text).toContain(`docId="${doc.id}"`);
    expect(text).toContain('#n_api rect "API"');
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("机密节点");
  });

  it("a board attached without a selection gives the bot the whole-board summary", () => {
    const { store, doc } = setup();
    const text = renderDocSelectionForBot(docOf(store, doc.id), { targetKind: "doc", targetId: doc.id, title: "架构图" })!;
    expect(text).toContain("[board] 3 个节点");
  });
});
