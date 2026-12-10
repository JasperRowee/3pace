import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveActionCard } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { DOC_APPLY_OPS_LIMITS, docBlocksWithIds } from "../tool-doc-ops.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 1 · doc_apply_ops: block-addressed edits (replace / insert_after / delete by blockId) that go through
 * the same permission chain as doc_edit (bot call policy → project content policy → file access → strict
 * approval), checkpoint the pre-edit version, link the after-version and record Track 0 line hunks.
 * Every store lives in its own temp dir.
 */
const BOT = "bot_doc_ops";
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const CONTENT = "# Title\n\nalpha  para\n\n\n\nbeta para\n\n- x\n- y\n";

function setup(opts: { allowWrite?: boolean; owner?: "me" | "friend"; grantFriendWrite?: boolean; content?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-apply-ops-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT,
      name: "块编辑 Bot",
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
  const doc = crud.createDoc({ title: "Spec", kind: "doc", content: opts.content ?? CONTENT }).doc;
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

function apply(
  store: ThreePaceStore,
  args: Record<string, unknown>,
  extra: { approvedCardId?: string; threadId?: string; callerUserId?: string } = {},
) {
  // callers must name the version they read; default to the current head unless a test sets it explicitly
  const withBase = "baseVersionId" in args ? args : { ...args, baseVersionId: headOf(store, String(args.docId)) };
  return invokeRegisteredTool(store, { tool: "doc_apply_ops", botId: BOT, ...extra, args: withBase });
}

/** Raw call: exactly the given args (used to prove omissions are refused). */
function applyRaw(store: ThreePaceStore, args: Record<string, unknown>) {
  return invokeRegisteredTool(store, { tool: "doc_apply_ops", botId: BOT, args });
}

const headOf = (store: ThreePaceStore, docId: string): string | null => store.vault?.getHead(docId)?.versionId ?? null;

function untouched(store: ThreePaceStore, docId: string) {
  const snap = () => ({
    content: docOf(store, docId).content,
    reviews: store.getSnapshot().reviewDiffs.length,
    versions: store.vault!.listVersions(docId).length,
    head: headOf(store, docId),
  });
  const before = snap();
  return () => expect(snap()).toEqual(before);
}

describe("doc_apply_ops · block-addressed edits", () => {
  it("is registered on the doc_write surface", () => {
    expect(TOOL_DESCRIPTORS.find((d) => d.name === "doc_apply_ops")).toMatchObject({ category: "docs", surface: "doc_write" });
  });

  it("replace / insert_after / delete by blockId; untouched bytes stay byte-identical", () => {
    const { store, doc } = setup();
    const blocks = docBlocksWithIds(CONTENT);
    expect(blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "paragraph", "bullet_list"]);
    const [title, alpha, beta, list] = blocks;
    const res = apply(store, {
      docId: doc.id,
      summary: "改写 beta",
      ops: [
        { op: "replace", blockId: beta!.id, markdown: "beta **rewritten**" },
        { op: "insert_after", blockId: title!.id, markdown: "> inserted quote" },
        { op: "delete", blockId: list!.id },
      ],
    });
    expect(res, String(res.reason)).toMatchObject({ ok: true, status: "executed", code: "OK" });
    const after = docOf(store, doc.id).content;
    expect(after).toBe("# Title\n\n> inserted quote\n\nalpha  para\n\n\n\nbeta **rewritten**\n");
    // the odd spacing inside alpha and the triple blank line survive untouched
    expect(after).toContain(`${alpha!.src}\n\n\n\n`);
    const data = res.data as { blocks: Array<{ id: string }> };
    expect(data.blocks.map((b) => b.id)).toContain(alpha!.id);
  });

  it("insert at the very start with __start__", () => {
    const { store, doc } = setup();
    const res = apply(store, { docId: doc.id, ops: [{ op: "insert_after", blockId: "__start__", markdown: "前言" }] });
    expect(res.ok).toBe(true);
    expect(docOf(store, doc.id).content).toBe(`前言\n\n${CONTENT}`);
  });

  it("deleting the first block keeps the document tidy", () => {
    const { store, doc } = setup();
    const [title] = docBlocksWithIds(CONTENT);
    expect(apply(store, { docId: doc.id, ops: [{ op: "delete", blockId: title!.id }] }).ok).toBe(true);
    expect(docOf(store, doc.id).content).toBe("alpha  para\n\n\n\nbeta para\n\n- x\n- y\n");
  });

  it("unknown blockId → DIFF_STALE with the current block list; document, reviews and versions untouched", () => {
    const { store, doc } = setup();
    const reviewsBefore = store.getSnapshot().reviewDiffs.length;
    const versionsBefore = store.vault!.listVersions(doc.id).length;
    const res = apply(store, {
      docId: doc.id,
      baseVersionId: "ver_old",
      ops: [{ op: "replace", blockId: "blk_doesnotexist", markdown: "x" }],
    });
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect((res.data as { blocks: unknown[] }).blocks).toHaveLength(4);
    expect(docOf(store, doc.id).content).toBe(CONTENT);
    expect(store.getSnapshot().reviewDiffs.length).toBe(reviewsBefore);
    expect(store.vault!.listVersions(doc.id).length).toBe(versionsBefore);
  });

  it("an outdated baseVersionId is DIFF_STALE even when every blockId still exists; nothing is written", () => {
    const { store, doc } = setup();
    const [title, alpha, beta] = docBlocksWithIds(CONTENT);
    // establish a head, then move the doc forward with a write that leaves alpha/title untouched
    const first = apply(store, { docId: doc.id, ops: [{ op: "replace", blockId: beta!.id, markdown: "beta v2" }] });
    expect(first.ok).toBe(true);
    const oldBase = (first.data as { reviewDiff: { baseVersionId: string } }).reviewDiff.baseVersionId;
    const head = store.vault!.getHead(doc.id)!.versionId;
    expect(oldBase).toBeTruthy();
    expect(head).not.toBe(oldBase);

    const contentBefore = docOf(store, doc.id).content;
    const reviewsBefore = store.getSnapshot().reviewDiffs.length;
    const versionsBefore = store.vault!.listVersions(doc.id).length;
    const stale = apply(store, { docId: doc.id, baseVersionId: oldBase, ops: [{ op: "replace", blockId: alpha!.id, markdown: "ALPHA" }] });
    expect(stale).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(String(stale.reason)).toContain(oldBase);
    expect(stale.data).toMatchObject({ headVersionId: head });
    expect((stale.data as { blocks: Array<{ id: string }> }).blocks.map((b) => b.id)).toContain(title!.id);
    expect(docOf(store, doc.id).content).toBe(contentBefore);
    expect(store.getSnapshot().reviewDiffs.length).toBe(reviewsBefore);
    expect(store.vault!.listVersions(doc.id).length).toBe(versionsBefore);

    // the current head is accepted
    const fresh = apply(store, { docId: doc.id, baseVersionId: head, ops: [{ op: "replace", blockId: alpha!.id, markdown: "ALPHA" }] });
    expect(fresh.ok).toBe(true);
    expect(docOf(store, doc.id).content).toContain("ALPHA");
  });

  it("baseVersionId is mandatory: omitting it is BAD_OPS and nothing is written", () => {
    const { store, doc } = setup();
    const [, alpha] = docBlocksWithIds(CONTENT);
    const check = untouched(store, doc.id);
    const res = applyRaw(store, { docId: doc.id, ops: [{ op: "replace", blockId: alpha!.id, markdown: "x" }] });
    expect(res).toMatchObject({ ok: false, code: "BAD_OPS" });
    expect(String(res.reason)).toContain("baseVersionId");
    check();
  });

  it("an explicit null base is compared strictly: stale once the doc has a head, accepted only while it has none", () => {
    const { store, doc } = setup();
    const [, alpha, beta] = docBlocksWithIds(CONTENT);
    const initialHead = headOf(store, doc.id);
    if (initialHead === null) {
      const first = apply(store, { docId: doc.id, baseVersionId: null, ops: [{ op: "replace", blockId: beta!.id, markdown: "beta v2" }] });
      expect(first.ok).toBe(true);
    } else {
      expect(apply(store, { docId: doc.id, ops: [{ op: "replace", blockId: beta!.id, markdown: "beta v2" }] }).ok).toBe(true);
    }
    const head = headOf(store, doc.id);
    expect(head).not.toBeNull();
    const check = untouched(store, doc.id);
    const res = apply(store, { docId: doc.id, baseVersionId: null, ops: [{ op: "replace", blockId: alpha!.id, markdown: "ALPHA" }] });
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(res.data).toMatchObject({ headVersionId: head });
    check();
  });

  it("__start__ is only an insertion anchor: replace / delete on it is BAD_OPS with no write", () => {
    const { store, doc } = setup();
    const check = untouched(store, doc.id);
    for (const op of [{ op: "delete", blockId: "__start__" }, { op: "replace", blockId: "__start__", markdown: "x" }]) {
      const res = apply(store, { docId: doc.id, ops: [op] });
      expect(res, JSON.stringify(op)).toMatchObject({ ok: false, code: "BAD_OPS" });
      expect(String(res.reason)).toContain("__start__");
    }
    check();
  });

  it("ops that change nothing are BAD_OPS: no body write, no snapshot, no review", () => {
    const { store, doc } = setup();
    const [, alpha] = docBlocksWithIds(CONTENT);
    const check = untouched(store, doc.id);
    const cases = [
      [{ op: "insert_after", blockId: "__start__", markdown: "  \n\n " }],
      [{ op: "replace", blockId: alpha!.id, markdown: alpha!.src }],
    ];
    for (const ops of cases) {
      const res = apply(store, { docId: doc.id, ops });
      expect(res, JSON.stringify(ops)).toMatchObject({ ok: false, code: "BAD_OPS" });
    }
    check();
  });

  it("read_doc hands bots the headVersionId and block ids doc_apply_ops needs", () => {
    const { store, doc } = setup();
    expect(apply(store, { docId: doc.id, ops: [{ op: "insert_after", blockId: "__start__", markdown: "前言" }] }).ok).toBe(true);
    const read = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT, args: { docId: doc.id } });
    const d = (read.data as { doc: { headVersionId: string | null; blocks: Array<{ id: string; type: string }> } }).doc;
    expect(d.headVersionId).toBe(headOf(store, doc.id));
    expect(d.blocks.map((b) => b.id)).toEqual(docBlocksWithIds(docOf(store, doc.id).content).map((b) => b.id));
    // the pair is directly usable
    const ok = invokeRegisteredTool(store, {
      tool: "doc_apply_ops", botId: BOT,
      args: { docId: doc.id, baseVersionId: d.headVersionId, ops: [{ op: "delete", blockId: d.blocks[0]!.id }] },
    });
    expect(ok.ok).toBe(true);
  });

  it("records a pending review with pre-edit checkpoint, after-version and hunks only for the changed block", () => {
    const { store, doc } = setup();
    const [, alpha] = docBlocksWithIds(CONTENT);
    const res = apply(store, { docId: doc.id, summary: "s", ops: [{ op: "replace", blockId: alpha!.id, markdown: "ALPHA" }] });
    const review = (res.data as { reviewDiff: { id: string; baseVersionId: string; afterVersionId: string; hunks: unknown[]; kind: string; status: string } }).reviewDiff;
    expect(review).toMatchObject({ kind: "doc", status: "pending" });
    expect(review.hunks).toHaveLength(1);
    expect(store.vault!.getVersion(doc.id, review.baseVersionId)!.body.content).toBe(CONTENT);
    expect(store.vault!.listVersions(doc.id)[0]).toMatchObject({ id: review.afterVersionId, reviewId: review.id });
    expect(store.getSnapshot().reviewDiffs[0]!.id).toBe(review.id);
  });

  it("an external caller of a bot without doc-write permission gets an ActionCard (no silent 403); approval releases exactly one retry", () => {
    // the friend may write the doc (grant), but the bot does not lend doc writes to external callers
    const { store, doc } = setup({ allowWrite: false, grantFriendWrite: true });
    const friend = { callerUserId: "u_friend" };
    const [, alpha] = docBlocksWithIds(CONTENT);
    const args = { docId: doc.id, ops: [{ op: "replace", blockId: alpha!.id, markdown: "ALPHA" }] };
    const denied = apply(store, args, friend);
    expect(denied).toMatchObject({ ok: false, status: "confirmation_required" });
    const card = denied.actionCard as { id: string };
    expect(card?.id).toBeTruthy();
    expect(docOf(store, doc.id).content).toBe(CONTENT);

    resolveActionCard(store, card.id, "approved_once");
    const ok = apply(store, args, { ...friend, approvedCardId: card.id });
    expect(ok).toMatchObject({ ok: true, status: "executed" });
    expect(docOf(store, doc.id).content).toContain("ALPHA");

    // spent: the same card does not release a second write
    const again = apply(store, { docId: doc.id, ops: [{ op: "insert_after", blockId: "__start__", markdown: "again" }] }, { ...friend, approvedCardId: card.id });
    expect(again.ok).toBe(false);
    expect(docOf(store, doc.id).content.startsWith("again")).toBe(false);
  });

  it("a doc the caller cannot write (foreign owner, no grant) is gated by file access", () => {
    const { store, doc } = setup({ owner: "friend" });
    const [, alpha] = docBlocksWithIds(CONTENT);
    const res = invokeRegisteredTool(store, {
      tool: "doc_apply_ops",
      botId: BOT,
      callerUserId: store.getSnapshot().me.id,
      args: { docId: doc.id, ops: [{ op: "replace", blockId: alpha!.id, markdown: "x" }] },
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("confirmation_required");
    expect(docOf(store, doc.id).content).toBe(CONTENT);
  });

  it("strict group approval policy gates doc_apply_ops like doc_edit", () => {
    const { store, doc } = setup();
    const threadId = "th_grp_strict_ops";
    store.mutate("seed_group", (snap) => {
      snap.threads.push({ id: threadId, kind: "group", targetId: "grp_strict_ops", title: "Strict", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: Date.now() } as never);
      snap.groups.push({ id: "grp_strict_ops", threadId, name: "Strict", memberBotIds: [BOT], memberUserIds: [], approvalPolicy: "strict", createdAt: Date.now() } as never);
      snap.messagesByThread[threadId] = [];
    });
    const [, alpha] = docBlocksWithIds(CONTENT);
    const res = apply(store, { docId: doc.id, ops: [{ op: "replace", blockId: alpha!.id, markdown: "x" }] }, { threadId });
    expect(res).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(docOf(store, doc.id).content).toBe(CONTENT);
  });

  it("rejects malformed / oversized requests with structured errors and no write", () => {
    const { store, doc } = setup();
    const [, alpha] = docBlocksWithIds(CONTENT);
    const cases: Array<Record<string, unknown>> = [
      { docId: doc.id, ops: [] },
      { docId: doc.id, ops: [{ op: "explode", blockId: alpha!.id }] },
      { docId: doc.id, ops: [{ op: "replace", blockId: alpha!.id }] },
      { docId: doc.id, ops: Array.from({ length: DOC_APPLY_OPS_LIMITS.maxOps + 1 }, () => ({ op: "insert_after", blockId: "__start__", markdown: "x" })) },
      { docId: doc.id, ops: [{ op: "replace", blockId: alpha!.id, markdown: "x".repeat(DOC_APPLY_OPS_LIMITS.maxOpBytes + 1) }] },
      {
        docId: doc.id,
        ops: [
          { op: "replace", blockId: alpha!.id, markdown: "a" },
          { op: "delete", blockId: alpha!.id },
        ],
      },
      {
        docId: doc.id,
        ops: Array.from({ length: 40 }, () => ({ op: "insert_after", blockId: "__start__", markdown: "y".repeat(60_000) })),
      },
    ];
    for (const args of cases) {
      const res = apply(store, args);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("BAD_OPS");
      expect(typeof res.reason).toBe("string");
    }
    expect(docOf(store, doc.id).content).toBe(CONTENT);
    expect(store.getSnapshot().reviewDiffs.filter((r) => r.docId === doc.id)).toHaveLength(0);
  });

  it("refuses non-doc targets (sheet) instead of corrupting them", () => {
    const { store } = setup();
    const crud = handleAssetAndStudioMutations(store);
    const sheet = crud.createDoc({ title: "S", kind: "sheet" }).doc;
    const res = apply(store, { docId: sheet.id, ops: [{ op: "insert_after", blockId: "__start__", markdown: "x" }] });
    expect(res).toMatchObject({ ok: false, code: "BAD_OPS" });
  });
});
