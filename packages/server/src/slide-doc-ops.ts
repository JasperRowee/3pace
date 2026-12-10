/**
 * Track 6 · slide deck server operations (pure over the snapshot; callers run them inside `store.mutate`):
 *   - `slide_apply_ops`: AI edits become a PENDING proposal (one hunk per deck entity, Before / After); the official
 *     deck changes only when the user accepts;
 *   - accept / reject of proposal hunks (same algorithm as design: stale per entity, complete deck or nothing);
 *   - the deck summary `read_doc` returns, the bot-facing selection contract, the PATCH body check and PPTX packaging.
 */
import {
  SLIDE_LIMITS,
  applySlideHunks,
  applySlideOps,
  checkDeckIntegrity,
  childrenOf,
  deckImageAssetIds,
  deckToPptxParts,
  isSlideContent,
  legacyToDeck,
  parseDeck,
  parseSlideOps,
  scanJsonText,
  serializeDeck,
  slideEntityLineKeys,
  slideFrameOf,
  slideHunkJoin,
  slideOfNode,
  slideOrder,
  type DesignAsset,
  type PptxImage,
  type SlideDeck,
  type SlideOp,
} from "@3pace/canvas-core";
import { diffLines, splitHunksByEntityKeys, type AppBootstrapSnapshot, type Bot, type DocItem, type FileContextCapsule, type InlineDiffHunk, type ReviewDiffItem } from "@3pace/shared";
import type { StoreHelpers } from "./db.ts";
import { makeId } from "./permissions.ts";

export const SLIDE_BATCH_LIMIT = 5000;

/** Fields the generic PATCH may change on a slide doc; identity fields are dropped and re-stamped by the server. */
export const SLIDE_PATCH_FIELDS = new Set(["content", "title", "baseFingerprint", "category", "parentId", "pinned"]);
export const SLIDE_PATCH_IDENTITY_FIELDS = new Set(["actorUserId", "botId", "threadId"]);

export const SLIDE_PROPOSAL_REQUIRED_REASON = "幻灯片正文只能通过 slide_apply_ops 提交待审提案修改（doc_edit / update_doc / doc_apply_ops 不可直接写入幻灯片）";

/** The deck a slide doc holds now (legacy bodies migrate in memory; nothing is written). */
export function slideDeckOf(doc: Pick<DocItem, "content" | "slides">): SlideDeck {
  return legacyToDeck({ content: doc.content, slides: doc.slides }).deck;
}

/**
 * Body check of a generic PATCH on a slide doc: lexical scan of every line BEFORE JSON.parse (depth, precision,
 * duplicate keys), then strict deck integrity and canonical form — anything the loader would drop / rewrite is refused.
 */
export function checkSlideContentSubmission(content: unknown): { ok: true } | { ok: false; reason: string; code: string } {
  if (typeof content !== "string") return { ok: false, code: "NOT_STRING", reason: "content 必须是字符串" };
  if (content.length > SLIDE_LIMITS.maxDeckBytes) return { ok: false, code: "LIMIT", reason: `正文超过 ${SLIDE_LIMITS.maxDeckBytes} 字节` };
  if (!isSlideContent(content)) return { ok: false, code: "NOT_DECK", reason: "正文必须是 3pace 幻灯片格式（3pace-slide JSONL）" };
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const p = scanJsonText(lines[i]!);
    if (p) return { ok: false, code: p.code, reason: `第 ${i + 1} 行：${p.reason}` };
  }
  const v = checkDeckIntegrity(content, { canonical: true });
  return v.ok ? { ok: true } : { ok: false, code: v.code, reason: v.reason };
}

/* ------------------------------------------------------------------ */
/* summary / selection                                                  */
/* ------------------------------------------------------------------ */

export interface SlideDeckSummary {
  headVersionId: string | null;
  aspect: string;
  theme: string;
  slideCount: number;
  slides: Array<{
    id: string;
    index: number;
    layout: string;
    title: string;
    notes: string;
    transition: string;
    bg: string;
    frameId: string | null;
    nodes: Array<{ id: string; type: string; name: string; text?: string }>;
  }>;
}

export function slideDeckSummary(deck: SlideDeck, headVersionId: string | null, opts: { maxNodesPerSlide?: number } = {}): SlideDeckSummary {
  const maxNodes = opts.maxNodesPerSlide ?? 40;
  return {
    headVersionId,
    aspect: deck.deck.aspect,
    theme: deck.deck.theme,
    slideCount: deck.slides.size,
    slides: slideOrder(deck).map((id, index) => {
      const m = deck.slides.get(id)!;
      const f = slideFrameOf(deck, id);
      const kids = f ? childrenOf(deck.scene, f.id) : [];
      const title = kids.find((k) => k.name === "ph:title");
      return {
        id,
        index,
        layout: m.layout,
        title: title && title.type === "text" ? title.text.slice(0, 200) : "",
        notes: m.notes.slice(0, 500),
        transition: m.transition.kind === "none" ? "none" : `${m.transition.kind}/${m.transition.ms}ms`,
        bg: m.bg,
        frameId: f?.id ?? null,
        nodes: kids.slice(0, maxNodes).map((k) => ({ id: k.id, type: k.type, name: k.name, ...(k.type === "text" ? { text: k.text.slice(0, 300) } : {}) })),
      };
    }),
  };
}

const SLIDE_SELECTION_MAX = 16_000;

/** Bot-facing write-back contract for a slide selection (pages / elements), recomputed from the stored deck. */
export function renderSlideSelectionForBot(doc: DocItem | undefined, capsule: FileContextCapsule | null | undefined): string | null {
  const editor = capsule?.editor;
  if (!doc || doc.kind !== "slide" || !editor || editor.editorKind !== "slide" || editor.targetId !== doc.id) return null;
  if (editor.anchor.kind !== "slides") return null;
  const anchor = editor.anchor;
  const deck = slideDeckOf(doc);
  const head = capsule!.serverHeadVersionId !== undefined ? capsule!.serverHeadVersionId : editor.baseVersionId;
  const order = slideOrder(deck);
  const pages = anchor.slideIds.filter((id) => deck.slides.has(id));
  const lines = [`[幻灯片选区 · slide_apply_ops 写回]《${doc.title}》${editor.label ? ` ${editor.label}` : ""}`];
  if (head !== editor.baseVersionId) lines.push(`注意：选区取自版本 ${editor.baseVersionId ?? "（无）"}，演示文稿此后已变化（当前版本 ${head ?? "（无）"}）；以下方最新内容为准。`);
  const gone = anchor.slideIds.length - pages.length;
  if (gone) lines.push(`其中 ${gone} 页已被删除。`);
  lines.push(
    `写回请调用 slide_apply_ops：docId="${doc.id}"，baseVersionId=${JSON.stringify(head ?? null)}；可用 add_slide / duplicate_slide / delete_slide / move_slide / set_slide_meta（notes / transition / bg）/ apply_layout / set_deck / generate_outline / scene（canvas-core 节点 ops：create_node / set_props / move / delete_node …，节点必须位于幻灯片画布内）。修改会作为逐页 / 逐元素待审提议呈现给用户。`,
  );
  // element ids only count when they sit on one of the selected (and still existing) slides
  const nodeIds = new Set((anchor.nodeIds ?? []).filter((id) => deck.scene.nodes.has(id) && pages.includes(slideOfNode(deck, id) ?? "")));
  const text = serializeDeck(deck)
    .split("\n")
    .filter((l) => {
      const slide = /^\{"t":"slide","id":"([^"]+)"/.exec(l);
      if (slide) return pages.includes(slide[1]!);
      const node = /^\{"t":"node","id":"([^"]+)","type":"[a-z]+","parentId":"([^"]+)"/.exec(l);
      if (!node) return false;
      if (nodeIds.size) return nodeIds.has(node[1]!);
      return pages.some((p) => node[2] === p || node[2] === slideFrameOf(deck, p)?.id);
    });
  let body = "";
  for (const l of text) {
    if (body.length + l.length + 1 > SLIDE_SELECTION_MAX) {
      body += "\n…（其余已省略，需要时 read_doc）";
      break;
    }
    body += (body ? "\n" : "") + l;
  }
  lines.push(`选中：${pages.map((p) => `第 ${order.indexOf(p) + 1} 页（${p}）`).join("、") || "无"}`);
  if (body) lines.push("当前内容（canonical JSONL）：", "```jsonl", body, "```");
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* slide_apply_ops (pending proposal)                                   */
/* ------------------------------------------------------------------ */

export interface SlideApplyOpsArgs {
  docId: string;
  baseVersionId: string | null;
  ops: SlideOp[];
  summary?: string;
}
export type SlideOpsFailure = { ok: false; code: string; reason: string; data?: Record<string, unknown> };

export function parseSlideApplyOpsArgs(args: Record<string, unknown>): { ok: true; value: SlideApplyOpsArgs } | SlideOpsFailure {
  if (typeof args.docId !== "string" || !args.docId.trim()) return { ok: false, code: "BAD_OPS", reason: "slide_apply_ops 需要 docId" };
  if (!("baseVersionId" in args) || (args.baseVersionId !== null && typeof args.baseVersionId !== "string")) {
    return { ok: false, code: "BAD_OPS", reason: "slide_apply_ops 必须提供 baseVersionId（read_doc 返回的 slide.headVersionId 或选区胶囊的 baseVersionId；尚无版本时传 null）" };
  }
  const ops = parseSlideOps(args.ops);
  if (!ops.ok) return { ok: false, code: ops.code, reason: `slide_apply_ops 参数无效：${ops.reason}` };
  const summary = typeof args.summary === "string" ? args.summary.slice(0, 300) : undefined;
  return { ok: true, value: { docId: args.docId.trim(), baseVersionId: args.baseVersionId as string | null, ops: ops.ops, ...(summary ? { summary } : {}) } };
}

/** Attachment ids the ops introduce as new bitmap assets (inside `scene` add_asset ops). */
function newAttachmentIds(deck: SlideDeck, ops: readonly SlideOp[]): string[] {
  const known = new Set([...deck.scene.assets.values()].map((a) => a.attachmentId));
  const out: string[] = [];
  for (const o of ops) {
    if (o.op !== "scene") continue;
    for (const d of o.ops) if (d.op === "add_asset" && typeof d.asset.attachmentId === "string" && !known.has(d.asset.attachmentId)) out.push(d.asset.attachmentId);
  }
  return out;
}

export function slideReviewHunks(beforeText: string, afterText: string, reviewId: string): InlineDiffHunk[] {
  return splitHunksByEntityKeys(diffLines(beforeText, afterText, reviewId), slideEntityLineKeys(beforeText), slideEntityLineKeys(afterText), afterText, reviewId, { join: slideHunkJoin });
}

export function applySlideDocOps(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: SlideApplyOpsArgs,
  helpers: StoreHelpers | undefined,
  ctx: { currentHeadVersionId: string | null; checkAttachment: (attachmentId: string) => "ok" | "missing" | "forbidden" },
): { ok: true; review: ReviewDiffItem; slide: SlideDeckSummary } | SlideOpsFailure {
  if (doc.kind !== "slide") return { ok: false, code: "BAD_OPS", reason: `slide_apply_ops 只适用于幻灯片（当前为 ${doc.kind}）` };
  // every proposal must be pinned to a vault version — without one it could never be applied safely
  if (!helpers?.vaultEnabled) return { ok: false, code: "VERSION_NOT_FOUND", reason: "版本库不可用，无法为 AI 提议建立可信基线，未创建提议" };
  const opened = legacyToDeck({ content: doc.content, slides: doc.slides });
  if (opened.losses.length) {
    return { ok: false, code: "SLIDE_MIGRATION_LOSSY", reason: `这份旧版幻灯片无法无损升级（${opened.losses.join("；")}），已保留原稿，不能生成修改提议` };
  }
  const deck = opened.deck;
  if (args.baseVersionId !== ctx.currentHeadVersionId) {
    return {
      ok: false,
      code: "DIFF_STALE",
      reason: `幻灯片已在版本 ${args.baseVersionId ?? "（无）"} 之后被修改（当前版本 ${ctx.currentHeadVersionId ?? "无"}）。请按返回的最新摘要与 headVersionId 重新生成操作。`,
      data: { headVersionId: ctx.currentHeadVersionId, slide: slideDeckSummary(deck, ctx.currentHeadVersionId) },
    };
  }
  for (const att of newAttachmentIds(deck, args.ops)) {
    const verdict = ctx.checkAttachment(att);
    if (verdict === "missing") return { ok: false, code: "BAD_ASSET_REF", reason: `附件 ${att.slice(0, 80)} 不存在或不是图片` };
    if (verdict === "forbidden") return { ok: false, code: "ASSET_FORBIDDEN", reason: `无权在此幻灯片中引用附件 ${att.slice(0, 80)}（来源文档不可读）` };
  }
  const applied = applySlideOps(deck, args.ops);
  if (!applied.ok) return { ok: false, code: String(applied.code), reason: `ops#${applied.index}: ${applied.reason}` };
  const beforeText = serializeDeck(deck);
  const afterText = serializeDeck(applied.deck);
  if (beforeText === afterText) return { ok: false, code: "NO_CHANGE", reason: "这些操作没有改变幻灯片" };
  const summary = args.summary?.trim() || `更新幻灯片《${doc.title}》（${args.ops.length} 处）`;
  const review: ReviewDiffItem = {
    id: makeId("rev"),
    threadId,
    docId: doc.id,
    targetTitle: doc.title,
    kind: "doc",
    botId: bot.id,
    botName: bot.name,
    summary,
    additions: afterText.split("\n").length,
    deletions: beforeText.split("\n").length,
    beforeText,
    afterText,
    status: "pending",
    pendingApply: true,
    createdAt: Date.now(),
  };
  review.hunks = slideReviewHunks(beforeText, afterText, review.id);
  const base = helpers.checkpointDoc(doc.id);
  if (typeof base !== "string" || !base) return { ok: false, code: "VERSION_NOT_FOUND", reason: "无法为当前幻灯片建立基线版本，未创建提议" };
  review.baseVersionId = base;
  snap.reviewDiffs.unshift(review);
  return { ok: true, review, slide: slideDeckSummary(applied.deck, ctx.currentHeadVersionId) };
}

/* ------------------------------------------------------------------ */
/* accept / reject (inside the caller's store.mutate)                   */
/* ------------------------------------------------------------------ */

export type PendingSlideDecision =
  | { ok: true; review: ReviewDiffItem; doc: DocItem; changed: boolean }
  | { ok: false; code: "DIFF_STALE" | "VERSION_NOT_FOUND"; reason: string; ids: string[] };

/**
 * The official body a pending proposal is accepted onto: the current deck; for a legacy (not yet migrated) slide doc,
 * the in-memory migration — accepted only when it is exactly the deck the proposal was made against.
 */
function pendingSlideCurrent(doc: DocItem, review: ReviewDiffItem): string | null {
  const text = doc.content ?? "";
  if (isSlideContent(text)) return serializeDeck(parseDeck(text).deck);
  const migrated = serializeDeck(slideDeckOf(doc));
  return migrated === review.beforeText ? migrated : null;
}

export function decidePendingSlideHunks(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  review: ReviewDiffItem,
  hunkIds: readonly string[],
  decision: "accept" | "reject",
  actorId: string,
): PendingSlideDecision {
  const doc = review.docId ? snap.docs.find((d) => d.id === review.docId) : undefined;
  if (!doc || doc.kind !== "slide") return { ok: false, code: "DIFF_STALE", reason: "目标幻灯片已不存在", ids: [] };
  const hunks = (review.hunks ?? []).filter((h) => hunkIds.includes(h.id) && h.status === "pending");
  let changed = false;
  if (decision === "accept" && hunks.length) {
    if (typeof review.baseVersionId !== "string" || !review.baseVersionId.trim()) {
      return { ok: false, code: "VERSION_NOT_FOUND", reason: "提案缺少可信的基线版本，无法安全应用，未写入", ids: [] };
    }
    const current = pendingSlideCurrent(doc, review);
    if (current === null) return { ok: false, code: "DIFF_STALE", reason: "幻灯片正文已被替换，无法应用这处 AI 修改", ids: [] };
    const out = applySlideHunks(current, hunks);
    if (!out.ok) {
      const reason = out.code === "STALE" ? `${out.reason}。请刷新后重新审阅。` : `单独接受这一处会留下不完整的幻灯片（${out.reason}）。请先接受它依赖的改动，或整体接受。`;
      return { ok: false, code: "DIFF_STALE", reason, ids: out.ids };
    }
    if (doc.content !== out.text) {
      doc.content = out.text;
      doc.updatedAt = Date.now();
      changed = true;
      if (helpers.vaultEnabled) helpers.setVersionMeta({ actorKind: "person", actorId, reviewId: review.id, force: true }, doc.id);
    }
  }
  for (const h of hunks) h.status = decision === "accept" ? "accepted" : "rejected";
  const all = review.hunks ?? [];
  const anyPending = all.some((h) => h.status === "pending");
  const anyRejected = all.some((h) => h.status === "rejected");
  if (anyPending) review.status = anyRejected ? "partial" : "pending";
  else if (all.every((h) => h.status === "accepted")) review.status = "accepted";
  else review.status = all.every((h) => h.status === "rejected") ? "reverted" : "partial";
  return { ok: true, review, doc, changed };
}

/** Attachment ids the accepted hunks depend on in the resulting deck (assets they write or images they place). */
export function slideBatchAttachmentIds(resultText: string, hunks: readonly { after: string }[]): Set<string> {
  const out = new Set<string>();
  if (!isSlideContent(resultText)) return out;
  const { scene } = parseDeck(resultText).deck;
  const add = (assetId: unknown) => {
    const att = typeof assetId === "string" ? scene.assets.get(assetId)?.attachmentId : undefined;
    if (att) out.add(att);
  };
  for (const h of hunks) {
    for (const line of h.after.split("\n")) {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!e || typeof e !== "object") continue;
      if (e.t === "asset") add(e.id);
      else if (e.t === "node") {
        const n = scene.nodes.get(String(e.id)) as unknown as Record<string, unknown> | undefined;
        if (n) add(n.assetId);
        if (n && typeof n.targetId === "string") add((scene.nodes.get(n.targetId) as unknown as Record<string, unknown> | undefined)?.assetId);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* PPTX                                                                 */
/* ------------------------------------------------------------------ */

const EXT_OF_MIME: Record<string, PptxImage["ext"] | undefined> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/bmp": "bmp", "image/webp": "webp" };

/** The attachment ids a deck export needs, with their asset records. */
export function slideExportAssets(deck: SlideDeck): DesignAsset[] {
  return deckImageAssetIds(deck).map((id) => deck.scene.assets.get(id)!).filter(Boolean);
}

/** PPTX parts for a deck; `bytesOf` returns the (already ACL-checked) bitmap of an asset. */
export function slidePptxParts(deck: SlideDeck, title: string, bytesOf: (asset: DesignAsset) => Uint8Array | null) {
  return deckToPptxParts(deck, {
    title,
    image: (a) => {
      const ext = EXT_OF_MIME[a.mime];
      const data = ext ? bytesOf(a) : null;
      return ext && data ? { data, ext } : null;
    },
  });
}
