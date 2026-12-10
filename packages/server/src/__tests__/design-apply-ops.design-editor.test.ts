import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, FileContextCapsule } from "@3pace/shared";
import { applyHunkDecisions, toLegacyCapsule } from "@3pace/shared";
import { checkScene, parseScene, serializeScene } from "@3pace/canvas-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveActionCard } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import { saveUploadedAttachment } from "../attachments.ts";
import {
  DESIGN_APPLY_OPS_LIMITS,
  designReviewHunks,
  normalizeIncomingContextCapsule,
  renderDesignSelectionForBot,
} from "../tool-doc-ops.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";
import { decideReviewHunk } from "../vault/review-hunks.ts";

/**
 * Track 5 · design_apply_ops: structured vector edits on a design doc (canonical JSONL scene) through the same chain
 * as doc_apply_ops (strict approval → bot call policy → project content policy → file access), with a mandatory
 * baseVersionId, atomic validation, attachment ACL for bitmap assets and one review hunk per entity.
 * Every store lives in its own temp dir.
 */
const BOT = "bot_design_ops";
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

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_title","type":"text","parentId":"nd_frame","z":"V","name":"Title","x":40,"y":40,"w":400,"h":40,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#0d0d0d","alpha":1}],"text":"Hello","fontFamily":"Geist","fontSize":32,"fontWeight":600,"italic":false,"lineHeight":1.2,"letterSpacing":0,"align":"left"}',
  '{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"k","name":"Card","x":40,"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#f4f4f4","alpha":1}],"radius":[12,12,12,12]}',
  '{"t":"end"}',
].join("\n");

function setup(opts: { allowWrite?: boolean; allowRead?: boolean; owner?: "me" | "friend"; content?: string; strict?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-design-ops-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT,
      name: "设计 Bot",
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${BOT}`,
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: opts.allowRead ?? true,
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
  const doc = crud.createDoc({ title: "Landing", kind: "design", content: opts.content ?? SCENE }).doc;
  if (opts.owner === "friend") {
    store.mutate("seed_owner", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.ownerId = "u_friend";
      d.ownerName = "Friend";
      d.grants = [];
    });
  }
  return { store, doc, crud, dir };
}

const docOf = (store: ThreePaceStore, id: string): DocItem => store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (store: ThreePaceStore, docId: string): string | null => store.vault?.getHead(docId)?.versionId ?? null;

function apply(store: ThreePaceStore, args: Record<string, unknown>, extra: { approvedCardId?: string; threadId?: string; callerUserId?: string } = {}) {
  const withBase = "baseVersionId" in args ? args : { ...args, baseVersionId: headOf(store, String(args.docId)) };
  return invokeRegisteredTool(store, { tool: "design_apply_ops", botId: BOT, ...extra, args: withBase });
}

function untouched(store: ThreePaceStore, docId: string) {
  const snap = () => ({
    content: docOf(store, docId).content,
    reviews: store.getSnapshot().reviewDiffs.length,
    versions: store.vault!.listVersions(docId).length,
  });
  const before = snap();
  return () => expect(snap()).toEqual(before);
}

describe("design_apply_ops · structured vector edits", () => {
  it("is registered on the doc_write surface", () => {
    expect(TOOL_DESCRIPTORS.find((d) => d.name === "design_apply_ops")).toMatchObject({ category: "docs", surface: "doc_write" });
  });

  it("applies ops atomically, stores canonical JSONL, checkpoints and records one hunk per entity", () => {
    const { store, doc } = setup();
    const res = apply(store, {
      docId: doc.id,
      summary: "主标题加粗并新增按钮",
      ops: [
        { op: "set_props", id: "nd_title", props: { text: "Ship faster", fontWeight: 700 } },
        { op: "create_node", node: { id: "nd_cta", type: "rect", parentId: "nd_frame", x: 40, y: 360, w: 160, h: 48, radius: [24, 24, 24, 24], fills: [{ type: "solid", color: "#0d0d0d", alpha: 1 }] } },
      ],
    });
    expect(res).toMatchObject({ ok: true, code: "OK" });
    const review = (res.data as { reviewDiff: { id: string; afterText: string; hunks: Array<{ id: string; before: string; after: string }>; baseVersionId?: string; afterVersionId?: string; pendingApply?: boolean } }).reviewDiff;
    // the proposal: canonical JSONL After, one hunk per entity, pre-AI snapshot as base, nothing written yet
    const proposed = parseScene(review.afterText);
    expect(proposed.report.badLines).toBe(0);
    expect(serializeScene(proposed.scene)).toBe(review.afterText);
    expect(proposed.scene.nodes.get("nd_title")).toMatchObject({ text: "Ship faster", fontWeight: 700 });
    expect(review.hunks).toHaveLength(2);
    expect(review.pendingApply).toBe(true);
    expect(review.baseVersionId).toBeTruthy();
    expect(review.afterVersionId ?? null).toBeNull();
    expect((res.data as { design: { headVersionId: string | null } }).design.headVersionId).toBe(headOf(store, doc.id));
    // accepting everything writes the After as the official canonical body
    for (const h of review.hunks) expect(decideReviewHunk(store, review.id, h.id, "accept")).toMatchObject({ ok: true });
    expect(docOf(store, doc.id).content).toBe(review.afterText);
  });

  it("baseVersionId is mandatory; a stale base returns DIFF_STALE with the live scene summary and changes nothing", () => {
    const { store, doc } = setup();
    const check = untouched(store, doc.id);
    const missing = invokeRegisteredTool(store, { tool: "design_apply_ops", botId: BOT, args: { docId: doc.id, ops: [{ op: "delete_node", id: "nd_card" }] } });
    expect(missing).toMatchObject({ ok: false, code: "BAD_OPS" });
    const stale = apply(store, { docId: doc.id, baseVersionId: "ver_old", ops: [{ op: "delete_node", id: "nd_card" }] });
    expect(stale).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(JSON.stringify(stale.data)).toContain("nd_card");
    check();
  });

  it("invalid / hostile ops are rejected as a whole with the failing index", () => {
    const { store, doc } = setup();
    const check = untouched(store, doc.id);
    const bad = apply(store, {
      docId: doc.id,
      ops: [
        { op: "set_props", id: "nd_title", props: { text: "ok" } },
        { op: "set_props", id: "nd_card", props: { fills: [{ type: "solid", color: "url(javascript:alert(1))", alpha: 1 }] } },
      ],
    });
    expect(bad).toMatchObject({ ok: false, code: "BAD_COLOR" });
    expect(bad.reason).toContain("#1");
    expect(apply(store, { docId: doc.id, ops: [{ op: "move", id: "nd_frame", parentId: "nd_card" }] }).ok).toBe(false);
    expect(apply(store, { docId: doc.id, ops: [{ op: "create_node", node: { id: "nd_p", type: "path", parentId: "nd_frame", d: "M0 0 <script>" } }] }).ok).toBe(false);
    expect(apply(store, { docId: doc.id, ops: Array.from({ length: DESIGN_APPLY_OPS_LIMITS.maxOps + 1 }, () => ({ op: "set_props", id: "nd_title", props: { x: 1 } })) })).toMatchObject({ ok: false, code: "BAD_OPS" });
    expect(apply(store, { docId: doc.id, ops: [{ op: "set_props", id: "nd_title", props: { text: "x".repeat(DESIGN_APPLY_OPS_LIMITS.maxOpBytes) } }] })).toMatchObject({ ok: false, code: "BAD_OPS" });
    check();
  });

  it("only design docs; legacy HTML designs are refused unless untouched / empty", () => {
    const { store, crud } = setup();
    const plain = crud.createDoc({ title: "Spec", kind: "doc", content: "# hi" }).doc;
    expect(apply(store, { docId: plain.id, ops: [] })).toMatchObject({ ok: false, code: "BAD_OPS" });
    const legacy = crud.createDoc({ title: "Old", kind: "design", content: "<!doctype html><html><body><h1>Custom work</h1></body></html>" }).doc;
    const check = untouched(store, legacy.id);
    expect(apply(store, { docId: legacy.id, ops: [{ op: "create_page", page: { id: "pg_x", name: "x" } }] })).toMatchObject({ ok: false, code: "LEGACY_DESIGN" });
    check();
    const empty = crud.createDoc({ title: "New", kind: "design", content: "" }).doc;
    const res = apply(store, { docId: empty.id, ops: [{ op: "create_node", node: { id: "nd_f", type: "frame", parentId: "pg_main", w: 390, h: 844 } }] });
    expect(res.ok).toBe(true);
    // pending proposal: the empty body stays until the user accepts
    expect(docOf(store, empty.id).content).toBe("");
    const review = (res.data as { reviewDiff: { id: string; hunks: Array<{ id: string }> } }).reviewDiff;
    for (const h of review.hunks) expect(decideReviewHunk(store, review.id, h.id, "accept")).toMatchObject({ ok: true });
    expect(parseScene(docOf(store, empty.id).content).scene.nodes.has("nd_f")).toBe(true);
  });

  it("write denials become approval cards (never a silent refusal), change nothing, and an approved card applies once", () => {
    // the bot's call policy restricts EXTERNAL members (the owner's own calls are not limited by it)
    const ext = setup({ allowWrite: false });
    ext.store.mutate("grant_friend", (snap) => {
      snap.docs.find((x) => x.id === ext.doc.id)!.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never];
    });
    const c1 = untouched(ext.store, ext.doc.id);
    const args = { docId: ext.doc.id, ops: [{ op: "delete_node", id: "nd_card" }] };
    const r1 = apply(ext.store, args, { callerUserId: "u_friend" });
    expect(r1).toMatchObject({ ok: false, status: "confirmation_required" });
    const card = r1.actionCard as { id: string } | undefined;
    expect(card?.id).toBeTruthy();
    c1();
    resolveActionCard(ext.store, card!.id, "approved_once");
    expect(apply(ext.store, args, { callerUserId: "u_friend", approvedCardId: card!.id })).toMatchObject({ ok: true, status: "executed" });
    // a caller with no access to someone else's design gets a card too
    const foreign = setup({ owner: "friend" });
    const c2 = untouched(foreign.store, foreign.doc.id);
    const r2 = apply(foreign.store, { docId: foreign.doc.id, ops: [{ op: "delete_node", id: "nd_card" }] }, { callerUserId: "u_stranger" });
    expect(r2.ok).toBe(false);
    expect(r2.actionCard).toBeTruthy();
    c2();
  });

  it("bitmap assets: an external caller can never pull the owner's private image into a design it may write", () => {
    const { store, crud, doc } = setup();
    // the external member may write THIS design (shared with them)…
    store.mutate("grant", (snap) => {
      snap.docs.find((x) => x.id === doc.id)!.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never];
    });
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082", "hex");
    const upload = (name: string) => saveUploadedAttachment(store, { name, mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    const own = upload("own.png");
    recordAttachmentSource(store.dataDir, path.basename(own.localPath!), { docId: doc.id });
    // …but not the owner's private doc that an image was uploaded for
    const secretDoc = crud.createDoc({ title: "Secret", kind: "doc", content: "x" }).doc;
    const secret = upload("secret.png");
    recordAttachmentSource(store.dataDir, path.basename(secret.localPath!), { docId: secretDoc.id });
    const unrecorded = upload("loose.png");
    const asset = (id: string, attachmentId: string) => ({ op: "add_asset", asset: { id, attachmentId, name: "img.png", mime: "image/png", w: 1, h: 1 } });
    const friend = { callerUserId: "u_friend" };
    const check = untouched(store, doc.id);
    expect(apply(store, { docId: doc.id, ops: [asset("as_s", secret.id)] }, friend)).toMatchObject({ ok: false, code: "ASSET_FORBIDDEN" });
    expect(apply(store, { docId: doc.id, ops: [asset("as_l", unrecorded.id)] }, friend)).toMatchObject({ ok: false, code: "ASSET_FORBIDDEN" });
    expect(apply(store, { docId: doc.id, ops: [asset("as_x", "att_doesnotexist")] }, friend)).toMatchObject({ ok: false, code: "BAD_ASSET_REF" });
    expect(apply(store, { docId: doc.id, ops: [asset("as_t", "../../etc/passwd")] }, friend).ok).toBe(false);
    check();
    // an image uploaded for THIS design is usable by everyone who may write it
    const ok = apply(store, { docId: doc.id, ops: [asset("as_o", own.id), { op: "create_node", node: { id: "nd_img", type: "image", parentId: "nd_frame", assetId: "as_o", w: 100, h: 100 } }] }, friend);
    expect(ok.ok).toBe(true);
    // the local owner's own bot may use the owner's local images
    expect(apply(store, { docId: doc.id, ops: [asset("as_s2", secret.id)] }).ok).toBe(true);
  });


  it("strict group approval policy turns the call into a confirmation first", () => {
    const { store, doc } = setup();
    const threadId = "th_grp_strict_design";
    store.mutate("seed_group", (snap) => {
      snap.threads.push({ id: threadId, kind: "group", targetId: "grp_strict_design", title: "Strict", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: Date.now() } as never);
      snap.groups.push({ id: "grp_strict_design", threadId, name: "Strict", memberBotIds: [BOT], memberUserIds: [], approvalPolicy: "strict", createdAt: Date.now() } as never);
      snap.messagesByThread[threadId] = [];
    });
    const check = untouched(store, doc.id);
    const res = apply(store, { docId: doc.id, ops: [{ op: "delete_node", id: "nd_card" }] }, { threadId });
    expect(res).toMatchObject({ ok: false, status: "confirmation_required" });
    check();
  });

  it("rejecting ANY single review hunk leaves a scene that loads and validates", () => {
    const { store, doc } = setup();
    const res = apply(store, {
      docId: doc.id,
      ops: [
        { op: "create_node", node: { id: "nd_g", type: "group", parentId: "nd_frame", x: 500, y: 40, w: 200, h: 200 } },
        { op: "move", id: "nd_card", parentId: "nd_g" },
        { op: "set_props", id: "nd_title", props: { text: "Next" } },
        { op: "delete_node", id: "nd_title" },
        { op: "create_page", page: { id: "pg_2", name: "Mobile" } },
        { op: "create_node", node: { id: "nd_m", type: "frame", parentId: "pg_2", w: 390, h: 844, maskId: undefined } },
      ],
    });
    expect(res.ok).toBe(true);
    const review = (res.data as { reviewDiff: { afterText: string; beforeText: string; hunks: Parameters<typeof applyHunkDecisions>[1] } }).reviewDiff;
    expect(review.hunks.length).toBeGreaterThanOrEqual(4);
    for (const h of review.hunks) {
      const reverted = applyHunkDecisions(review.afterText, review.hunks, [h.id]);
      const { scene } = parseScene(reverted);
      expect(checkScene(scene), h.id).toEqual({ ok: true });
    }
    expect(applyHunkDecisions(review.afterText, review.hunks, review.hunks.map((h) => h.id))).toBe(review.beforeText);
  });

  it("designReviewHunks splits a contiguous block into per-entity hunks", () => {
    const after = SCENE.replace('"text":"Hello"', '"text":"Hi"').replace('"w":300', '"w":320');
    const hunks = designReviewHunks(SCENE, after, "rev_t");
    expect(hunks.map((h) => /"id":"(nd_[a-z]+)"/.exec(h.after)?.[1])).toEqual(["nd_title", "nd_card"]);
  });

  it("read_doc on a design returns a structured scene summary + head version", () => {
    const { store, doc } = setup();
    const res = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT, args: { docId: doc.id } });
    expect(res.ok).toBe(true);
    const design = (res.data as { design: { headVersionId: string | null; pages: Array<{ id: string; frames: Array<{ id: string; name: string; w: number }> }>; nodeCount: number } }).design;
    expect(design.pages[0]).toMatchObject({ id: "pg_1", frames: [expect.objectContaining({ id: "nd_frame", name: "Hero", w: 1440 })] });
    expect(design.nodeCount).toBe(3);
    expect(design.headVersionId).toBe(headOf(store, doc.id));
  });
});

describe("design selection capsule → bot", () => {
  const capsuleFor = (doc: DocItem, over: Record<string, unknown> = {}): FileContextCapsule =>
    toLegacyCapsule({
      v: 1,
      editorKind: "design",
      targetId: doc.id,
      source: "doc",
      title: doc.title,
      baseVersionId: "ver_client_claims",
      anchor: { kind: "nodes", nodeIds: ["nd_card"], pageId: "pg_1", frameId: "nd_frame" },
      excerpt: "",
      label: "",
      ...over,
    });

  it("server stamps the live head (client value discarded) and renders exact write-back inputs", () => {
    const { store, doc } = setup();
    const live = docOf(store, doc.id);
    const head = headOf(store, doc.id);
    const cap = normalizeIncomingContextCapsule({ ...capsuleFor(live), serverHeadVersionId: "forged" }, ["u_me"], {
      getDoc: (id) => (id === live.id ? live : undefined),
      headOf: () => head,
      canRead: () => true,
    });
    expect(cap?.serverHeadVersionId).toBe(head);
    const text = renderDesignSelectionForBot(live, cap)!;
    expect(text).toContain("design_apply_ops");
    expect(text).toContain(`docId="${live.id}"`);
    expect(text).toContain(`baseVersionId=${JSON.stringify(head)}`);
    expect(text).toContain('"id":"nd_card"');
    expect(text).not.toContain('"id":"nd_title"'); // only the selection (and its artboard outline) is sent
  });

  it("a reader that may not read the doc gets no structured selection at all", () => {
    const { store, doc } = setup();
    const live = docOf(store, doc.id);
    const cap = normalizeIncomingContextCapsule(capsuleFor(live), ["u_stranger"], {
      getDoc: (id) => (id === live.id ? live : undefined),
      headOf: () => null,
      canRead: () => false,
    });
    expect(cap?.editor).toBeUndefined();
    expect(renderDesignSelectionForBot(live, cap)).toBeNull();
  });

  it("brush-mask selections are described by bbox, and capsules for other docs are ignored", () => {
    const { store, doc, crud } = setup();
    const live = docOf(store, doc.id);
    const cap = normalizeIncomingContextCapsule(
      capsuleFor(live, { anchor: { kind: "nodes", nodeIds: [], pageId: "pg_1", frameId: "nd_frame", mask: { bbox: { x: 10, y: 20, w: 30, h: 40 } } } }),
      ["u_me"],
      { getDoc: (id) => (id === live.id ? live : undefined), headOf: () => null, canRead: () => true },
    );
    expect(renderDesignSelectionForBot(live, cap)).toContain("x=10 y=20 w=30 h=40");
    const other = crud.createDoc({ title: "Other", kind: "design", content: SCENE }).doc;
    expect(renderDesignSelectionForBot(docOf(store, other.id), cap)).toBeNull();
  });
});
