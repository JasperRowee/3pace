import fs from "node:fs";
import path from "node:path";
import type {
  AppBootstrapSnapshot,
  BoardNode,
  Bot,
  CellAlign,
  CellFormat,
  DocItem,
  FileContextCapsule,
  ReviewDiffItem,
  SlidePage,
} from "@3pace/shared";
import {
  EDITOR_CAPSULE_EXCERPT_MAX,
  SHEET_OP_LIMITS,
  utf8ByteLength,
  applySheetOps,
  diffLines,
  diffSheetCells,
  parseA1Range,
  renderRangeSummary,
  sanitizeEditorCapsule,
  sheetWorkbookProblem,
  splitLines,
  hostedImageDocMime,
  splitHunksByEntityKeys,
  summarizeRange,
  applyMediaOps,
  buildMediaProposal,
  canonicalMediaContent,
  decideMediaProposal,
  computeEdl,
  expandMediaMacros,
  normalizeSceneAnimation,
  isInternalPatch,
  mediaMacroSchema,
  parseMediaContent,
  serializeMediaProject,
  type MediaAsset,
  type MediaMacro,
  type MediaOp,
  type MediaPeaks,
  type MediaProjectV2,
  boardContentBase,
  boardHunkDecider,
  boardNodesToElements,
  commitBoardElements,
  buildGhostProposal,
  elementsToBoardNodes,
  ghostMark,
  liveElements,
  parseBoardOps,
  applyBoardOps,
  resolveBoardGhosts,
  mergeClientBoardScene,
  BOARD_LIMITS,
  sanitizeBoardScene,
  serializeBoardTopology,
  type BoardBaseVersions,
  type BoardElement,
  type BoardGhostMark,
  type BoardOp,
  type InlineDiffHunk,
  type InlineDiffHunkStatus,
  type SheetOp,
  type SheetTab,
} from "@3pace/shared";
import { canonicalDocBody, stableStringify } from "./vault/doc-body.ts";
import { renderSlideSelectionForBot } from "./slide-doc-ops.ts";
import {
  DESIGN_LIMITS,
  applyDesignHunks,
  applyDesignOps,
  childrenOf,
  designEntityLineKeys,
  designHunkJoin,
  emptyScene,
  imageEditScene,
  isDesignContent,
  isUntouchedStarterHtml,
  parseDesignOps,
  parseScene,
  serializeScene,
  sortedPages,
  subtreeIds,
  type DesignOp,
  type DesignScene,
  type ImageMime,
  type ImageSceneSource,
} from "@3pace/canvas-core";
import MarkdownItCtor, { type MarkdownIt, type StateBlock, type Token } from "markdown-it";
import { z } from "zod";
import type { StoreHelpers } from "./db.ts";
import { PROTECTED_APP_BUNDLE_ERROR, isProtectedAppBundlePath } from "./fs-ops.ts";
import { LEGACY_WORKBENCH_BLOCKED, LEGACY_WORKBENCH_HINT, isLegacyWorkbenchPath } from "./legacy-paths.ts";
import { checkFileAccess, getUserProjectIds, makeId } from "./permissions.ts";
import { isSensitivePathSegment } from "./sensitive-paths.ts";
import { canonicalPdfContent, pdfReviewHunks } from "./runtime/pdf-review-hunks.ts";
import { serializeSheetSummary } from "./seed-sheets.ts";

export function applySheetCenterAndOps(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  opts: {
    doc: DocItem;
    bot: Bot;
    threadId: string;
    align?: CellAlign;
    cellUpdates?: Array<{ row: number; col: number; raw?: string; format?: CellFormat; bold?: boolean; align?: CellAlign }>;
    summary?: string;
  },
): ReviewDiffItem {
  const beforeSheets = structuredClone(opts.doc.sheets ?? []);
  const beforeText = serializeSheetSummary(beforeSheets);
  const nextSheets = structuredClone(beforeSheets);
  const firstTab = nextSheets[0];

  if (firstTab) {
    if (opts.align) {
      for (const row of firstTab.rows) {
        for (const cell of row) cell.align = opts.align;
      }
    }
    if (opts.cellUpdates) {
      for (const upd of opts.cellUpdates) {
        const targetCell = firstTab.rows[upd.row]?.[upd.col];
        if (targetCell) {
          if (upd.raw !== undefined) targetCell.raw = upd.raw;
          if (upd.format !== undefined) targetCell.format = upd.format;
          if (upd.bold !== undefined) targetCell.bold = upd.bold;
          if (upd.align !== undefined) targetCell.align = upd.align;
        }
      }
    }
  }

  const afterText = serializeSheetSummary(nextSheets);
  opts.doc.sheets = nextSheets;
  opts.doc.content = afterText;
  opts.doc.updatedAt = Date.now();

  const review: ReviewDiffItem = {
    id: makeId("rev"),
    threadId: opts.threadId,
    docId: opts.doc.id,
    localFilePath: null,
    targetTitle: opts.doc.title,
    kind: "sheet",
    botId: opts.bot.id,
    botName: opts.bot.name,
    summary: opts.summary ?? `已将《${opts.doc.title}》全部单元格设为 ${opts.align ?? "center"} 对齐`,
    additions: firstTab ? firstTab.rows.length : 1,
    deletions: firstTab ? firstTab.rows.length : 1,
    beforeText,
    afterText,
    status: "pending",
    createdAt: Date.now(),
  };

  // Track 0 unified AI diff: cell hunks + base/after version links.
  review.hunks = diffSheetCells(beforeSheets, nextSheets, review.id);
  attachReviewVersions(review, opts.doc.id, opts.bot, helpers);

  helpers.saveReviewSheets(review.id, beforeSheets);
  snap.reviewDiffs.unshift(review);
  return review;
}

/** Links an AI review to the doc version before the write and the (forced) version the write produces. */
function attachReviewVersions(review: ReviewDiffItem, docId: string, bot: Bot, helpers?: StoreHelpers): void {
  if (!helpers?.vaultEnabled) return;
  review.baseVersionId = helpers.checkpointDoc(docId);
  review.afterVersionId = helpers.allocateVersionId(docId, {
    actorKind: "bot",
    actorId: bot.id,
    reviewId: review.id,
  });
}

export function applyDocEdit(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: Record<string, unknown>,
  helpers?: StoreHelpers,
): ReviewDiffItem {
  const nextContent = typeof args.append === "string" ? `${doc.content}\n${args.append}` : String(args.content ?? doc.content);
  return recordDocContentChange(snap, doc, bot, threadId, nextContent, String(args.summary ?? `更新文档《${doc.title}》`), helpers);
}

/**
 * Write-first AI doc change shared by doc_edit and doc_apply_ops: checkpoint the committed body (pre-AI
 * snapshot), apply the new content, link the forced after-version and record Track 0 line hunks.
 */
function recordDocContentChange(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  rawNext: string,
  summary: string,
  helpers?: StoreHelpers,
): ReviewDiffItem {
  // PDF annotations / pdf_template: canonical line-per-entity form so every annotation id / template field
  // path becomes its own review hunk (Track 7 · Astra rework #4).
  const pdfKind = doc.kind === "pdf" || doc.kind === "pdf_template" ? doc.kind : null;
  // design: compare canonical forms too, so a non-canonical stored body never shows up as noise hunks
  // Track 8 media: canonical line-per-entity project text, so every clip / cut / cue is its own review hunk and any
  // subset of rejected hunks still parses
  const isMedia = doc.kind === "media";
  const beforeText = pdfKind
    ? canonicalPdfContent(doc.content, pdfKind)
    : isMedia
      ? canonicalMediaContent(doc.content, doc.title)
      : isDesignTarget(doc) && isDesignContent(doc.content)
        ? serializeScene(parseScene(doc.content).scene)
        : doc.content;
  const nextContent = pdfKind ? canonicalPdfContent(rawNext, pdfKind) : isMedia ? canonicalMediaContent(rawNext, doc.title) : rawNext;
  doc.content = nextContent;
  doc.updatedAt = Date.now();
  const review: ReviewDiffItem = {
    id: makeId("rev"),
    threadId,
    docId: doc.id,
    targetTitle: doc.title,
    kind: "doc",
    botId: bot.id,
    botName: bot.name,
    summary,
    additions: nextContent.split("\n").length,
    deletions: beforeText.split("\n").length,
    beforeText,
    afterText: nextContent,
    status: "pending",
    createdAt: Date.now(),
  };
  review.hunks = pdfKind
    ? pdfReviewHunks(beforeText, nextContent, review.id, pdfKind)
    : isDesignTarget(doc) && isDesignContent(beforeText) && isDesignContent(nextContent)
      ? designReviewHunks(beforeText, nextContent, review.id)
      : diffLines(beforeText, nextContent, review.id);
  attachReviewVersions(review, doc.id, bot, helpers);
  snap.reviewDiffs.unshift(review);
  return review;
}

export function applyBoardOrSlideOp(doc: DocItem, kind: "board" | "slide", args: Record<string, unknown>): void {
  if (kind === "board") {
    doc.boardNodes = doc.boardNodes ?? [];
    if (args.node && typeof args.node === "object") {
      const n = args.node as Partial<BoardNode>;
      doc.boardNodes.push({
        id: n.id ?? makeId("node"),
        kind: n.kind ?? "rect",
        x: Number(n.x ?? 120),
        y: Number(n.y ?? 120),
        w: Number(n.w ?? 200),
        h: Number(n.h ?? 80),
        label: String(n.label ?? "新节点"),
        sublabel: n.sublabel,
        connectToIds: n.connectToIds ?? [],
      });
    }
  } else {
    doc.slides = doc.slides ?? [];
    if (args.slide && typeof args.slide === "object") {
      const s = args.slide as Partial<SlidePage>;
      doc.slides.push({
        id: s.id ?? makeId("sl"),
        title: String(s.title ?? "新增幻灯片"),
        subtitle: s.subtitle,
        bullets: Array.isArray(s.bullets) ? s.bullets.map(String) : ["核心要点"],
        notes: s.notes,
      });
    }
  }
  doc.updatedAt = Date.now();
}

export function resolveCanonicalPathForBoundary(targetPath: string): string {
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    // Target does not exist yet: canonicalize nearest existing ancestor and re-join relative tail
    let cur = abs;
    const tail: string[] = [];
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        const realParent = fs.realpathSync(cur);
        return path.join(realParent, ...tail);
      } catch {
        // continue walking up
      }
    }
  }
}

export function isPathInsideAnyRoot(targetPath: string, roots: string[]): boolean {
  if (roots.length === 0) return false;
  // Track 0 G4: ~/.harness3 is never an allowed boundary (covers runner / review revert callers).
  if (isLegacyWorkbenchPath(targetPath)) return false;
  const canonicalTarget = resolveCanonicalPathForBoundary(targetPath);
  for (const rawRoot of roots) {
    if (!rawRoot) continue;
    const canonicalRoot = resolveCanonicalPathForBoundary(rawRoot);
    if (canonicalTarget === canonicalRoot || canonicalTarget.startsWith(canonicalRoot + path.sep)) {
      return true;
    }
  }
  return false;
}

export function applyLocalRepoDiff(
  snap: AppBootstrapSnapshot,
  _dataDir: string,
  bot: Bot,
  threadId: string,
  args: Record<string, unknown>,
): { ok: true; review: ReviewDiffItem } | { ok: false; reason: string; code?: typeof LEGACY_WORKBENCH_BLOCKED } {
  const rawFilePath = typeof args.filePath === "string" ? args.filePath.trim() : "";
  if (!rawFilePath) {
    return { ok: false, reason: "缺少目标文件路径 (filePath)" };
  }
  // Track 0 G5: never write into the sealed legacy workspace, even when an old snapshot still mounts it.
  const workspaceRoot = typeof args.workspaceRoot === "string" ? args.workspaceRoot : "";
  if (isLegacyWorkbenchPath(rawFilePath) || (workspaceRoot && isLegacyWorkbenchPath(workspaceRoot))) {
    return { ok: false, reason: LEGACY_WORKBENCH_HINT, code: LEGACY_WORKBENCH_BLOCKED };
  }
  const allowedRoots = (snap.mountedFolders ?? [])
    .map((f) => f.rootPath)
    .filter((p): p is string => typeof p === "string" && p.trim().length > 0 && !isLegacyWorkbenchPath(p))
    .map((p) => path.resolve(p));
  const targetPath = path.isAbsolute(rawFilePath)
    ? path.resolve(rawFilePath)
    : allowedRoots[0]
      ? path.resolve(allowedRoots[0], rawFilePath)
      : path.resolve(rawFilePath);
  if (isProtectedAppBundlePath(rawFilePath) || isProtectedAppBundlePath(targetPath)) {
    return { ok: false, reason: PROTECTED_APP_BUNDLE_ERROR };
  }
  if (isLegacyWorkbenchPath(targetPath)) {
    return { ok: false, reason: LEGACY_WORKBENCH_HINT, code: LEGACY_WORKBENCH_BLOCKED };
  }
  if (!isPathInsideAnyRoot(targetPath, allowedRoots)) {
    return { ok: false, reason: "目标文件不在已挂载目录内" };
  }
  const canonicalTarget = resolveCanonicalPathForBoundary(targetPath);
  if (isProtectedAppBundlePath(canonicalTarget)) {
    return { ok: false, reason: PROTECTED_APP_BUNDLE_ERROR };
  }
  const existedBefore = fs.existsSync(canonicalTarget) && fs.statSync(canonicalTarget).isFile();
  const beforeText = existedBefore ? fs.readFileSync(canonicalTarget, "utf8") : "";
  const afterText = String(args.afterText ?? beforeText);
  fs.mkdirSync(path.dirname(canonicalTarget), { recursive: true });
  fs.writeFileSync(canonicalTarget, afterText, "utf8");
  const review: ReviewDiffItem = {
    id: makeId("rev"),
    threadId,
    docId: null,
    localFilePath: canonicalTarget,
    targetTitle: path.basename(canonicalTarget),
    kind: "code",
    botId: bot.id,
    botName: bot.name,
    summary: String(args.summary ?? `修改本地文件 ${path.basename(canonicalTarget)}`),
    additions: afterText.split("\n").length,
    deletions: beforeText ? beforeText.split("\n").length : 0,
    beforeText,
    afterText,
    existedBefore,
    status: "pending",
    createdAt: Date.now(),
  };
  snap.reviewDiffs.unshift(review);
  return { ok: true, review };
}

/* ------------------------------------------------------------------ */
/* doc_apply_ops — block-addressed doc edits (Track 1)                 */
/* ------------------------------------------------------------------ */
/*
 * Block model: byte-identical copy of packages/desktop/src/views/docs/doc/markdown/{md,blocks}.ts (only the
 * block-level `math_block` rule affects block boundaries). blocks-contract.doc-editor.test.ts asserts the two
 * copies agree on ids and ranges, so a capsule / client blockId always addresses the same block here.
 */

/** `$$ … $$` display math (may contain blank lines). Unclosed `$$` is left to the paragraph rule. */
function mathBlockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const start = state.bMarks[startLine]! + state.tShift[startLine]!;
  const max = state.eMarks[startLine]!;
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
  if (state.src.slice(start, start + 2) !== "$$") return false;
  const firstRest = state.src.slice(start + 2, max);
  let content: string;
  let next = startLine;
  if (firstRest.trim().endsWith("$$") && firstRest.trim().length >= 2) {
    content = firstRest.trim().slice(0, -2);
  } else {
    const lines: string[] = [firstRest];
    let closed = false;
    for (next = startLine + 1; next < endLine; next++) {
      const ls = state.bMarks[next]! + state.tShift[next]!;
      const le = state.eMarks[next]!;
      const line = state.src.slice(ls, le);
      if (state.sCount[next]! < state.blkIndent && line.trim() !== "") break;
      if (line.trimEnd().endsWith("$$")) {
        lines.push(line.trimEnd().slice(0, -2));
        closed = true;
        break;
      }
      lines.push(state.src.slice(state.bMarks[next]!, le));
    }
    if (!closed) return false;
    content = lines.join("\n").replace(/^\n/, "").replace(/\n$/, "");
  }
  if (silent) return true;
  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.content = content.trim() === "" ? "" : content;
  token.markup = "$$";
  token.map = [startLine, next + 1];
  state.line = next + 1;
  return true;
}

let blockMd: MarkdownIt | null = null;
function docBlockMarkdownIt(): MarkdownIt {
  if (!blockMd) {
    blockMd = new MarkdownItCtor("default", { html: true, linkify: false, typographer: false, breaks: false });
    blockMd.block.ruler.before("fence", "math_block", mathBlockRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  }
  return blockMd;
}

export interface DocBlock {
  id: string;
  type: string;
  startLine: number;
  endLine: number;
  from: number;
  to: number;
  src: string;
  sep: string;
}

function topLevelTokenGroups(tokens: Token[]): Token[][] {
  const groups: Token[][] = [];
  let current: Token[] | null = null;
  let depth = 0;
  for (const t of tokens) {
    if (current === null) {
      current = [t];
      depth = t.nesting === 1 ? 1 : 0;
    } else {
      current.push(t);
      depth += t.nesting;
    }
    if (depth === 0) {
      groups.push(current);
      current = null;
    }
  }
  if (current) groups.push(current);
  return groups;
}

export function splitDocBlocks(text: string): { leading: string; blocks: Omit<DocBlock, "id">[]; trailing: string } {
  const tokens = docBlockMarkdownIt().parse(text, {});
  const lines = text.split("\n");
  const lineStart: number[] = new Array(lines.length + 1);
  let acc = 0;
  for (let i = 0; i < lines.length; i++) {
    lineStart[i] = acc;
    acc += lines[i]!.length + 1;
  }
  lineStart[lines.length] = text.length;
  const lineEndOffset = (endLineExclusive: number) => {
    const last = Math.min(endLineExclusive, lines.length) - 1;
    return last < 0 ? 0 : lineStart[last]! + lines[last]!.length;
  };
  const blocks: Omit<DocBlock, "id">[] = [];
  let prevTo = 0;
  let prevEndLine = 0;
  for (const group of topLevelTokenGroups(tokens)) {
    const map = group[0]!.map;
    if (!map) continue;
    const startLine = Math.max(map[0], prevEndLine);
    const endLine = Math.max(map[1], startLine + 1);
    let from = lineStart[startLine] ?? text.length;
    let to = lineEndOffset(endLine);
    while (to > from && (text[to - 1] === "\n" || text[to - 1] === "\r")) to -= 1;
    if (to < from) to = from;
    if (from < prevTo) from = prevTo;
    blocks.push({
      type: group[0]!.type.replace(/_open$/, ""),
      startLine,
      endLine,
      from,
      to,
      src: text.slice(from, to),
      sep: blocks.length === 0 ? "" : text.slice(prevTo, from),
    });
    prevTo = to;
    prevEndLine = endLine;
  }
  if (blocks.length === 0) return { leading: text, blocks, trailing: "" };
  return { leading: text.slice(0, blocks[0]!.from), blocks, trailing: text.slice(prevTo) };
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function normaliseBlockSource(src: string): string {
  return src
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

export function blockIdsForSources(sources: string[]): string[] {
  const seen = new Map<string, number>();
  return sources.map((src) => {
    const base = `blk_${fnv1a(normaliseBlockSource(src)).toString(36)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

export function docBlocksWithIds(text: string): DocBlock[] {
  const { blocks } = splitDocBlocks(text);
  const ids = blockIdsForSources(blocks.map((b) => b.src));
  return blocks.map((b, i) => ({ ...b, id: ids[i]! }));
}

/** Compact block list returned to bots (ids + a short preview, never the whole body). */
export function docBlockSummaries(text: string): Array<{ id: string; type: string; lines: [number, number]; preview: string }> {
  return docBlocksWithIds(text).map((b) => ({
    id: b.id,
    type: b.type,
    lines: [b.startLine + 1, b.endLine] as [number, number],
    preview: b.src.length > 120 ? `${b.src.slice(0, 120)}…` : b.src,
  }));
}

export const DOC_APPLY_OPS_LIMITS = { maxOps: 50, maxOpBytes: 64 * 1024, maxDocBytes: 2 * 1024 * 1024 } as const;
export const DOC_START_ANCHOR = "__start__";

const markdownField = z
  .string()
  .max(DOC_APPLY_OPS_LIMITS.maxOpBytes, `单个操作的 markdown 不能超过 ${DOC_APPLY_OPS_LIMITS.maxOpBytes} 字符`);
const blockIdField = z.string().min(1).max(200);
const docOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("replace"), blockId: blockIdField, markdown: markdownField }),
  z.object({ op: z.literal("insert_after"), blockId: blockIdField, markdown: markdownField }),
  z.object({ op: z.literal("delete"), blockId: blockIdField }),
]);
export type DocBlockOp = z.infer<typeof docOpSchema>;
const docApplyOpsArgs = z.object({
  docId: z.string().min(1),
  // Mandatory optimistic-lock base: the headVersionId the caller read (read_doc / capsule), or null when the doc had
  // no version yet. Compared strictly with the head inside the write transaction.
  baseVersionId: z.string().min(1).max(200).nullable(),
  summary: z.string().max(500).optional(),
  ops: z.array(docOpSchema).min(1, "ops 不能为空").max(DOC_APPLY_OPS_LIMITS.maxOps, `一次最多 ${DOC_APPLY_OPS_LIMITS.maxOps} 个操作`),
});
export type DocApplyOpsArgs = z.infer<typeof docApplyOpsArgs>;

export type DocOpsFailure = {
  ok: false;
  code: "BAD_OPS" | "DIFF_STALE";
  reason: string;
  blocks?: ReturnType<typeof docBlockSummaries>;
  /** Present on a version conflict: the head the caller must re-read before retrying. */
  headVersionId?: string | null;
};

export function parseDocApplyOpsArgs(args: Record<string, unknown>): { ok: true; value: DocApplyOpsArgs } | DocOpsFailure {
  const parsed = docApplyOpsArgs.safeParse(args);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.path[0] === "baseVersionId" && args.baseVersionId === undefined) {
      return {
        ok: false,
        code: "BAD_OPS",
        reason: "doc_apply_ops 必须提供 baseVersionId（read_doc 返回的 headVersionId 或选区胶囊的 baseVersionId；文档尚无版本时传 null）",
      };
    }
    return { ok: false, code: "BAD_OPS", reason: `doc_apply_ops 参数无效：${issue ? `${issue.path.join(".") || "args"} ${issue.message}` : "格式错误"}` };
  }
  const seen = new Set<string>();
  for (const op of parsed.data.ops) {
    if (op.op !== "insert_after" && op.blockId === DOC_START_ANCHOR) {
      return { ok: false, code: "BAD_OPS", reason: `${DOC_START_ANCHOR} 只能用作 insert_after 的插入锚点，不能被${op.op === "delete" ? "删除" : "替换"}` };
    }
    if (op.op === "insert_after") continue;
    if (seen.has(op.blockId)) return { ok: false, code: "BAD_OPS", reason: `同一个块（${op.blockId}）只能被替换或删除一次` };
    seen.add(op.blockId);
  }
  return { ok: true, value: parsed.data };
}

/** Pure: applies block ops to markdown. Unknown ids → DIFF_STALE; nothing is partially applied. */
export function applyBlockOpsToMarkdown(text: string, ops: DocBlockOp[]): { ok: true; content: string } | DocOpsFailure {
  const split = splitDocBlocks(text);
  const ids = blockIdsForSources(split.blocks.map((b) => b.src));
  const index = new Map(ids.map((id, i) => [id, i] as const));
  const missing = ops.map((o) => o.blockId).filter((id) => id !== DOC_START_ANCHOR && !index.has(id));
  if (missing.length > 0) {
    return {
      ok: false,
      code: "DIFF_STALE",
      reason: `文档已变化，找不到块：${[...new Set(missing)].join(", ")}。请按返回的最新块列表重试。`,
      blocks: docBlockSummaries(text),
    };
  }
  const clean = (md: string) => md.replace(/\r\n/g, "\n").replace(/^\n+|\s+$/g, "");
  const replaced = new Map<number, string | null>();
  const insertsAfter = new Map<number, string[]>();
  const atStart: string[] = [];
  for (const op of ops) {
    if (op.op === "insert_after") {
      const md = clean(op.markdown);
      if (!md) continue;
      if (op.blockId === DOC_START_ANCHOR) atStart.push(md);
      else {
        const i = index.get(op.blockId)!;
        insertsAfter.set(i, [...(insertsAfter.get(i) ?? []), md]);
      }
    } else if (op.op === "replace") {
      replaced.set(index.get(op.blockId)!, clean(op.markdown) || null);
    } else {
      replaced.set(index.get(op.blockId)!, null);
    }
  }
  // Rebuild: untouched neighbours keep their exact bytes and separator; anything new is fenced by a blank line.
  const pieces: Array<{ sep: string; src: string; orig: number | null }> = [];
  split.blocks.forEach((b, i) => {
    if (!replaced.has(i)) pieces.push({ sep: b.sep, src: b.src, orig: i });
    else if (replaced.get(i) !== null) pieces.push({ sep: b.sep, src: replaced.get(i)!, orig: null });
    for (const md of insertsAfter.get(i) ?? []) pieces.push({ sep: "\n\n", src: md, orig: null });
  });
  for (const md of atStart.reverse()) pieces.unshift({ sep: "\n\n", src: md, orig: null });
  let body = "";
  pieces.forEach((p, i) => {
    if (i > 0) {
      const prev = pieces[i - 1]!;
      const adjacentOriginals = p.orig !== null && prev.orig !== null && p.orig === prev.orig + 1;
      body += adjacentOriginals || /\n[ \t]*\n/.test(p.sep) ? p.sep : "\n\n";
    }
    body += p.src;
  });
  const content = pieces.length === 0 ? split.leading + split.trailing : split.leading + body + split.trailing;
  if (content === text) {
    return { ok: false, code: "BAD_OPS", reason: "这些操作不会改变文档（空插入或与原文相同的替换），未写入任何内容" };
  }
  if (content.length > DOC_APPLY_OPS_LIMITS.maxDocBytes) {
    return { ok: false, code: "BAD_OPS", reason: `修改后的文档超过 ${DOC_APPLY_OPS_LIMITS.maxDocBytes} 字符上限` };
  }
  return { ok: true, content };
}

/**
 * Applies validated ops inside the caller's store.mutate (atomic with the review + versions).
 *
 * Optimistic concurrency: the caller must name the version it read (`baseVersionId`, null only for a doc without
 * versions) and it must equal the doc's head (`currentHeadVersionId`, read in the same synchronous transaction);
 * otherwise DIFF_STALE with the current head + block list and nothing is written — even if every blockId still
 * exists. Block ids are checked as well, so a missing id is stale either way.
 */
export function applyDocOps(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: DocApplyOpsArgs,
  helpers?: StoreHelpers,
  versioning: { currentHeadVersionId: string | null } = { currentHeadVersionId: null },
): { ok: true; review: ReviewDiffItem; blocks: ReturnType<typeof docBlockSummaries> } | DocOpsFailure {
  const base = args.baseVersionId;
  if (base !== versioning.currentHeadVersionId) {
    return {
      ok: false,
      code: "DIFF_STALE",
      reason: `文档已在版本 ${base} 之后被修改（当前版本 ${versioning.currentHeadVersionId ?? "无"}）。请按返回的最新块列表与 headVersionId 重新生成操作。`,
      blocks: docBlockSummaries(doc.content),
      headVersionId: versioning.currentHeadVersionId,
    };
  }
  const next = applyBlockOpsToMarkdown(doc.content, args.ops);
  if (!next.ok) return next;
  const summary = args.summary?.trim() || `按块更新文档《${doc.title}》（${args.ops.length} 处）`;
  const review = recordDocContentChange(snap, doc, bot, threadId, next.content, summary, helpers);
  return { ok: true, review, blocks: docBlockSummaries(next.content) };
}

/* ------------------------------------------------------------------ */
/* Structured doc selection capsule → bot turn (doc_apply_ops inputs)  */
/* ------------------------------------------------------------------ */

/**
 * Resource-level authorisation for a message's context capsule, decided BEFORE any content is read. ONE helper for
 * every track (Track 1 doc + Track 7 pdf): see `runtime/capsule-authz.ts` (all stamped readers must pass; executing
 * bot policy + owner; local files only for the local owner's own bots, canonical path inside a mount, no sensitive /
 * legacy path, bounded regular file). Fails closed.
 */
export { authorizeCapsuleRead, CAPSULE_LOCAL_FILE_MAX_BYTES, type CapsuleReadDecision } from "./runtime/capsule-authz.ts";

/**
 * A capsule that arrived from a P2P peer: whatever stamp the peer sent is discarded and the capsule is readable only
 * on behalf of the transport-verified peer identity.
 */
export function stampPeerCapsule<T extends FileContextCapsule | null | undefined>(capsule: T, verifiedPeerId: string): T {
  if (!capsule || typeof capsule !== "object") return capsule;
  const { authorizedReaders: _forged, serverHeadVersionId: _head, ...rest } = capsule as FileContextCapsule;
  void _forged;
  void _head;
  return { ...rest, authorizedReaders: verifiedPeerId ? [verifiedPeerId] : [] } as T;
}

/**
 * Intake normalisation for a message's context capsule: the structured `editor` capsule is sanitised (and dropped
 * when it targets another doc than the capsule), client-sent `serverHeadVersionId` is discarded, and for a doc
 * selection the server stamps the doc's current head so the bot turn can tell whether the selection is stale.
 */
export function normalizeIncomingContextCapsule(
  raw: FileContextCapsule | null | undefined,
  /** server-derived principals (never from the request body / peer payload) */
  readers: readonly string[],
  lookup: {
    getDoc: (id: string) => DocItem | undefined;
    headOf: (docId: string) => string | null;
    /** all `readers` may read the target doc (no head / selection is stamped otherwise) */
    canRead?: (docId: string, readers: readonly string[]) => boolean;
  },
): FileContextCapsule | null {
  if (!raw || typeof raw !== "object") return null;
  const { editor: rawEditor, serverHeadVersionId: _ignored, authorizedReaders: _forged, ...legacy } = raw;
  void _ignored;
  void _forged;
  const stamp = [...new Set(readers.map((r) => r.trim()).filter(Boolean))];
  const out: FileContextCapsule = { ...legacy, authorizedReaders: stamp };
  const editor = sanitizeEditorCapsule(rawEditor);
  if (editor && editor.targetId === out.targetId && editor.editorKind === "sheet") {
    // Track 2: a cell selection is kept only when it is a real selection of this sheet doc that every reader may
    // read; the excerpt is recomputed from stored data (the client's text is never forwarded to the bot).
    const doc = editor.source === "doc" ? lookup.getDoc(editor.targetId) : undefined;
    const selection = doc ? serverSheetSelection(doc, editor.anchor) : null;
    if (doc && selection && (!lookup.canRead || lookup.canRead(doc.id, stamp))) {
      out.editor = { ...editor, excerpt: selection.excerpt, label: selection.label };
      out.serverHeadVersionId = lookup.headOf(doc.id);
    }
    return out;
  }
  if (editor && editor.targetId === out.targetId) {
    out.editor = editor;
    const structured = (editor.editorKind === "doc" || editor.editorKind === "board" || editor.editorKind === "design" || editor.editorKind === "media" || editor.editorKind === "slide") && editor.source === "doc";
    const doc = structured ? lookup.getDoc(editor.targetId) : undefined;
    if (doc && lookup.canRead && !lookup.canRead(doc.id, stamp)) delete out.editor;
    else if (doc?.kind === "doc" || (doc?.kind === "board" && editor.editorKind === "board") || (doc && (doc.kind === editor.editorKind || (editor.editorKind === "design" && isEditableImageDoc(doc))))) out.serverHeadVersionId = lookup.headOf(doc.id);
  }
  return out;
}

/** Bot-facing write-back contract for a doc selection; null when the capsule is not a usable doc selection. */
export function renderDocSelectionForBot(doc: DocItem | undefined, capsule: FileContextCapsule | null | undefined): string | null {
  if (doc?.kind === "board") return renderBoardForBot(doc, capsule);
  if (doc && isDesignTarget(doc)) return renderDesignSelectionForBot(doc, capsule);
  if (doc?.kind === "slide") return renderSlideSelectionForBot(doc, capsule);
  if (doc?.kind === "media" && capsule) return renderMediaSelectionForBot(doc, capsule);
  const editor = capsule?.editor;
  if (!doc || doc.kind !== "doc" || !editor || editor.editorKind !== "doc" || editor.targetId !== doc.id) return null;
  const selected = new Set(editor.blockIds ?? []);
  const live = docBlocksWithIds(doc.content ?? "").filter((b) => selected.has(b.id));
  const head = capsule!.serverHeadVersionId !== undefined ? capsule!.serverHeadVersionId : editor.baseVersionId;
  const changed = head !== editor.baseVersionId || live.length < selected.size;
  const lines = [`[文档选区 · doc_apply_ops 写回]《${doc.title}》${editor.label ? ` ${editor.label}` : ""}`];
  if (changed) {
    const gone = selected.size - live.length;
    lines.push(
      `注意：选区取自版本 ${editor.baseVersionId ?? "（无）"}，文档此后已变化（当前版本 ${head ?? "（无）"}）${
        gone > 0 ? `，其中 ${gone} 个选中块已被修改或删除——需要时先 read_doc 获取最新块` : ""
      }。`,
    );
  }
  if (live.length > 0) {
    lines.push(
      `写回请调用 doc_apply_ops：docId="${doc.id}"，baseVersionId=${JSON.stringify(head)}，只修改这些块 blockId：${live
        .map((b) => `"${b.id}"`)
        .join(", ")}；其余内容保持不变，修改会以逐块审阅呈现给用户。`,
      "选中块当前内容：",
      "```markdown",
      live.map((b) => b.src).join("\n\n").slice(0, EDITOR_CAPSULE_EXCERPT_MAX),
      "```",
    );
  } else {
    lines.push(`选中的块已不在文档中；写回前请先 read_doc（docId="${doc.id}"）重新定位，baseVersionId=${JSON.stringify(head)}。`);
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Track 2 · sheet selections, sheet_apply_ops, batch cell decisions   */
/* ------------------------------------------------------------------ */

/** Server-side view of a sheet cell selection: null unless it is a valid range on one of the doc's sheets. */
export function serverSheetSelection(doc: DocItem, anchor: unknown): { sheetId: string; range: string; label: string; excerpt: string } | null {
  if (doc.kind !== "sheet" || !anchor || typeof anchor !== "object") return null;
  const a = anchor as { kind?: unknown; sheetId?: unknown; range?: unknown };
  if (a.kind !== "cells" || typeof a.sheetId !== "string" || typeof a.range !== "string") return null;
  const tab = (doc.sheets ?? []).find((t) => t.id === a.sheetId);
  const r = parseA1Range(a.range);
  if (!tab || !r) return null;
  if (r.sheet !== null && r.sheet.toLowerCase() !== tab.title.toLowerCase()) return null;
  const summary = summarizeRange(doc.sheets ?? [], tab.id, a.range);
  if (!summary) return null;
  return { sheetId: tab.id, range: summary.range, label: summary.label, excerpt: renderRangeSummary(summary, EDITOR_CAPSULE_EXCERPT_MAX) };
}

/**
 * Bot-facing write-back contract for a sheet cell selection, recomputed from the STORED sheet (never the client's
 * excerpt / label): which sheet and range, the verified head to pass as baseVersionId, and the range summary.
 * Null when the capsule is not a usable selection of this sheet doc.
 */
export function renderSheetSelectionForBot(doc: DocItem | undefined, capsule: FileContextCapsule | null | undefined): string | null {
  const editor = capsule?.editor;
  if (!doc || doc.kind !== "sheet" || !editor || editor.editorKind !== "sheet" || editor.targetId !== doc.id) return null;
  const anchor = editor.anchor as { kind?: unknown; sheetId?: unknown; range?: unknown };
  if (anchor.kind !== "cells" || typeof anchor.sheetId !== "string" || typeof anchor.range !== "string") return null;
  const tab = (doc.sheets ?? []).find((t) => t.id === anchor.sheetId);
  if (!tab) return null;
  const summary = summarizeRange(doc.sheets ?? [], tab.id, anchor.range);
  if (!summary) return null;
  const head = capsule!.serverHeadVersionId !== undefined ? capsule!.serverHeadVersionId : null;
  const lines = [`[表格选区 · sheet_apply_ops 写回]《${doc.title}》${summary.label}`];
  if (capsule!.serverHeadVersionId === undefined) lines.push("注意：该选区未经服务端确认版本，写回前请先 read_doc 获取 headVersionId。");
  else if (head !== editor.baseVersionId) {
    lines.push(`注意：选区取自版本 ${editor.baseVersionId ?? "（无）"}，表格此后已变化（当前版本 ${head ?? "（无）"}）；以下为最新内容。`);
  }
  lines.push(
    `写回请调用 sheet_apply_ops：docId="${doc.id}"，baseVersionId=${JSON.stringify(head)}，sheet 用 {"id":"${tab.id}"}（「${tab.title}」）；ops 可用 set_cells（值或 = 开头的公式）/ set_format / create_table / add_conditional_format / add_sheet / sort_range 等；只改与选区相关的单元格，修改会以逐格审阅呈现给用户。`,
    renderRangeSummary(summary, EDITOR_CAPSULE_EXCERPT_MAX),
  );
  return lines.join("\n");
}

export const SHEET_APPLY_OPS_LIMITS = { maxOps: SHEET_OP_LIMITS.maxOps, maxWorkbookBytes: 16 * 1024 * 1024 } as const;

/** Ops a client / AI may send. Undo-only internal ops (restore_*) are never accepted over the wire. */
const PUBLIC_SHEET_OPS = new Set([
  "set_cells", "set_format", "create_table", "add_conditional_format", "add_sheet", "rename_sheet", "delete_sheet",
  "merge_cells", "unmerge_cells", "insert_rows", "delete_rows", "insert_cols", "delete_cols", "sort_range",
  "set_freeze", "set_filter", "add_chart", "set_col_width",
]);

const sheetApplyOpsArgs = z.object({
  docId: z.string().min(1),
  baseVersionId: z.string().min(1).max(200).nullable(),
  summary: z.string().max(500).optional(),
  ops: z
    .array(z.object({ op: z.string() }).passthrough())
    .min(1, "ops 不能为空")
    .max(SHEET_APPLY_OPS_LIMITS.maxOps, `一次最多 ${SHEET_APPLY_OPS_LIMITS.maxOps} 个操作`),
});
export type SheetApplyOpsArgs = { docId: string; baseVersionId: string | null; summary?: string; ops: SheetOp[] };
export type SheetOpsFailure = { ok: false; code: "BAD_OPS" | "DIFF_STALE" | "LIMIT" | "CIRCULAR"; reason: string; opIndex?: number; headVersionId?: string | null };

export function parseSheetApplyOpsArgs(args: Record<string, unknown>): { ok: true; value: SheetApplyOpsArgs } | SheetOpsFailure {
  const parsed = sheetApplyOpsArgs.safeParse(args);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.path[0] === "baseVersionId" && args.baseVersionId === undefined) {
      return { ok: false, code: "BAD_OPS", reason: "sheet_apply_ops 必须提供 baseVersionId（read_doc 返回的 headVersionId 或选区胶囊的 baseVersionId；表格尚无版本时传 null）" };
    }
    return { ok: false, code: "BAD_OPS", reason: `sheet_apply_ops 参数无效：${issue ? `${issue.path.join(".") || "args"} ${issue.message}` : "格式错误"}` };
  }
  const bad = parsed.data.ops.findIndex((o) => !PUBLIC_SHEET_OPS.has(o.op));
  if (bad >= 0) return { ok: false, code: "BAD_OPS", reason: `未知或不允许的操作：${parsed.data.ops[bad]!.op}`, opIndex: bad };
  return { ok: true, value: parsed.data as unknown as SheetApplyOpsArgs };
}

type SheetRefInput = { id?: unknown; title?: unknown; name?: unknown; index?: unknown };

/**
 * Normalizes AI-provided sheet refs inside `sheet_apply_ops` ops:
 * supports `{ id }`, `{ title }`, `{ name }` (mapped to `{ title }`), and `{ index }` (resolved against the live
 * ordered sheet list across sequential ops in the same batch).
 */
function normalizeSheetApplyOps(
  beforeSheets: readonly SheetTab[],
  rawOps: readonly SheetOp[],
): { ok: true; ops: SheetOp[] } | SheetOpsFailure {
  const tracked: Array<{ id: string | null; title: string }> = beforeSheets.map((s) => ({ id: s.id, title: s.title }));
  const findTrackedIndex = (ref: unknown): number => {
    if (!ref || typeof ref !== "object") return -1;
    const r = ref as SheetRefInput;
    if (typeof r.id === "string" && r.id) return tracked.findIndex((t) => t.id === r.id);
    const nameOrTitle = typeof r.title === "string" ? r.title : typeof r.name === "string" ? r.name : null;
    if (nameOrTitle !== null) {
      const q = nameOrTitle.trim().toLowerCase();
      return tracked.findIndex((t) => t.title.trim().toLowerCase() === q);
    }
    if (typeof r.index === "number" && Number.isInteger(r.index) && r.index >= 0 && r.index < tracked.length) {
      return r.index;
    }
    return -1;
  };
  const resolveRef = (ref: unknown, opIndex: number): { ok: true; ref: { id: string } | { title: string } } | SheetOpsFailure => {
    if (!ref || typeof ref !== "object") {
      return { ok: false, code: "BAD_OPS", reason: `第 ${opIndex + 1} 个操作失败：缺少有效的工作表引用（支持 id / title / name / index）`, opIndex };
    }
    const r = ref as SheetRefInput;
    if (typeof r.id === "string" && r.id.trim()) return { ok: true, ref: { id: r.id } };
    if (typeof r.title === "string" && r.title.trim()) return { ok: true, ref: { title: r.title } };
    if (typeof r.name === "string" && r.name.trim()) return { ok: true, ref: { title: r.name } };
    if (typeof r.index === "number") {
      if (!Number.isInteger(r.index) || r.index < 0 || r.index >= tracked.length) {
        return {
          ok: false,
          code: "BAD_OPS",
          reason: `第 ${opIndex + 1} 个操作失败：工作表索引 ${r.index} 超出范围（当前共 ${tracked.length} 个工作表）`,
          opIndex,
        };
      }
      const target = tracked[r.index]!;
      return { ok: true, ref: target.id ? { id: target.id } : { title: target.title } };
    }
    return { ok: false, code: "BAD_OPS", reason: `第 ${opIndex + 1} 个操作失败：缺少有效的工作表引用（支持 id / title / name / index）`, opIndex };
  };

  const out: SheetOp[] = [];
  for (let i = 0; i < rawOps.length; i += 1) {
    const raw = rawOps[i]! as Record<string, unknown>;
    const next: Record<string, unknown> = { ...raw };
    if ("sheet" in raw && raw.sheet !== undefined) {
      const resolved = resolveRef(raw.sheet, i);
      if (!resolved.ok) return resolved;
      next.sheet = resolved.ref;
    }
    if ("afterSheet" in raw && raw.afterSheet !== undefined) {
      const resolved = resolveRef(raw.afterSheet, i);
      if (!resolved.ok) return resolved;
      next.afterSheet = resolved.ref;
    }
    const opName = String(raw.op ?? "");
    if (opName === "add_sheet" && typeof raw.title === "string") {
      const afterIdx = next.afterSheet !== undefined ? findTrackedIndex(next.afterSheet) : -1;
      const entry = { id: null as string | null, title: raw.title };
      if (afterIdx >= 0) tracked.splice(afterIdx + 1, 0, entry);
      else tracked.push(entry);
    } else if (opName === "delete_sheet") {
      const idx = findTrackedIndex(next.sheet);
      if (idx >= 0) tracked.splice(idx, 1);
    } else if (opName === "rename_sheet" && typeof raw.title === "string") {
      const idx = findTrackedIndex(next.sheet);
      if (idx >= 0) tracked[idx]!.title = raw.title;
    }
    out.push(next as unknown as SheetOp);
  }
  return { ok: true, ops: out };
}

/**
 * Applies validated sheet ops inside the caller's store.mutate (atomic with the review + versions). The caller's
 * `baseVersionId` must equal the head read in the same synchronous transaction; any op failure writes nothing.
 */
export function applySheetApplyOps(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: SheetApplyOpsArgs,
  helpers: StoreHelpers | undefined,
  versioning: { currentHeadVersionId: string | null },
): { ok: true; review: ReviewDiffItem } | SheetOpsFailure {
  if (args.baseVersionId !== versioning.currentHeadVersionId) {
    return {
      ok: false,
      code: "DIFF_STALE",
      reason: `表格已在版本 ${args.baseVersionId} 之后被修改（当前版本 ${versioning.currentHeadVersionId ?? "无"}）。请 read_doc 重新读取后再生成操作。`,
      headVersionId: versioning.currentHeadVersionId,
    };
  }
  const beforeSheets: SheetTab[] = structuredClone(doc.sheets ?? []);
  const normalized = normalizeSheetApplyOps(beforeSheets, args.ops);
  if (!normalized.ok) return normalized;
  const applied = applySheetOps(beforeSheets, normalized.ops);
  if (!applied.ok) return { ok: false, code: applied.code, reason: `第 ${applied.opIndex + 1} 个操作失败：${applied.reason}`, opIndex: applied.opIndex };
  const nextSheets = applied.sheets;
  if (utf8ByteLength(JSON.stringify(nextSheets)) > SHEET_APPLY_OPS_LIMITS.maxWorkbookBytes) {
    return { ok: false, code: "LIMIT", reason: `修改后的工作簿超过 ${SHEET_APPLY_OPS_LIMITS.maxWorkbookBytes} 字节上限` };
  }
  const beforeText = serializeSheetSummary(beforeSheets);
  const afterText = serializeSheetSummary(nextSheets);
  doc.sheets = nextSheets;
  doc.content = afterText;
  doc.updatedAt = Date.now();
  const review: ReviewDiffItem = {
    id: makeId("rev"),
    threadId,
    docId: doc.id,
    localFilePath: null,
    targetTitle: doc.title,
    kind: "sheet",
    botId: bot.id,
    botName: bot.name,
    summary: args.summary?.trim() || `更新表格《${doc.title}》（${args.ops.length} 个操作）`,
    additions: 0,
    deletions: 0,
    beforeText,
    afterText,
    status: "pending",
    createdAt: Date.now(),
  };
  review.hunks = diffSheetCells(beforeSheets, nextSheets, review.id);
  review.additions = review.hunks.filter((h) => h.op !== "delete").length;
  review.deletions = review.hunks.filter((h) => h.op !== "insert").length;
  attachReviewVersions(review, doc.id, bot, helpers);
  helpers?.saveReviewSheets(review.id, beforeSheets);
  snap.reviewDiffs.unshift(review);
  return { ok: true, review };
}

export const SHEET_HUNK_BATCH_MAX = 2000;

type BatchFailure = { ok: false; code: string; message: string; status: number; headVersionId?: string | null };

function cellA1(range: string): { row: number; col: number } | null {
  const r = parseA1Range(range);
  return r && r.r1 === r.r2 && r.c1 === r.c2 && r.sheet === null ? { row: r.r1, col: r.c1 } : null;
}

function setSheetCellRaw(tab: SheetTab, rc: { row: number; col: number }, rawValue: string) {
  while (tab.rows.length <= rc.row) tab.rows.push([]);
  const row = tab.rows[rc.row]!;
  while (row.length <= rc.col) row.push({ raw: "" });
  row[rc.col] = { ...row[rc.col]!, raw: rawValue };
}

/** The AI result minus the given rejected hunks — exactly what per-hunk decisions write. */
function expectedSheetBody(after: ReturnType<typeof canonicalDocBody>, hunks: InlineDiffHunk[], rejected: Set<string>) {
  const body = structuredClone(after);
  for (const h of hunks) {
    if (!rejected.has(h.id) || h.anchor.kind !== "cells") continue;
    const anchor = h.anchor;
    const tab = (body.sheets ?? []).find((t) => t.id === anchor.sheetId);
    const rc = cellA1(anchor.range);
    if (tab && rc) setSheetCellRaw(tab, rc, h.before);
  }
  if (rejected.size > 0) body.content = serializeSheetSummary(body.sheets ?? []);
  return body;
}

function comparable(body: ReturnType<typeof canonicalDocBody>): string {
  // same normalisation as vault/review-hunks.ts (CRLF / trailing newline) so both decision paths agree
  return stableStringify({ ...body, content: splitLines(body.content ?? "").join("\n") });
}

type SheetDecisionStore = {
  getSnapshotReadOnly(): AppBootstrapSnapshot;
  mutate<T>(reason: string, fn: (draft: AppBootstrapSnapshot, helpers: StoreHelpers) => T): T;
  vault?: { getHead(docId: string): { versionId: string } | null; getVersion(docId: string, versionId: string): { body: ReturnType<typeof canonicalDocBody> } | null } | null;
};
type SheetDecisionResult = { ok: true; review: ReviewDiffItem; doc: DocItem | null } | BatchFailure;

/**
 * Accept / reject many cell hunks of one sheet review at once (a column, a region) in ONE transaction with ONE
 * forced version. Same staleness rule as single hunk decisions: the whole doc must equal "AI result minus hunks
 * already rejected", otherwise DIFF_STALE and nothing changes. Capped at SHEET_HUNK_BATCH_MAX explicit ids; a
 * whole-review decision goes through {@link decideSheetReviewWhole} instead.
 */
export function decideSheetHunksBatch(store: SheetDecisionStore, reviewId: string, hunkIds: readonly string[], decision: "accept" | "reject"): SheetDecisionResult {
  if (decision !== "accept" && decision !== "reject") return { ok: false, code: "BAD_REQUEST", message: "decision must be 'accept' or 'reject'", status: 400 };
  if (!Array.isArray(hunkIds) || hunkIds.length === 0 || hunkIds.length > SHEET_HUNK_BATCH_MAX || hunkIds.some((h) => typeof h !== "string")) {
    return { ok: false, code: "BAD_REQUEST", message: `hunkIds must hold 1..${SHEET_HUNK_BATCH_MAX} ids`, status: 400 };
  }
  const existing = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === reviewId);
  if (!existing) return { ok: false, code: "REVIEW_NOT_FOUND", message: `Review not found: ${reviewId}`, status: 404 };
  if (existing.kind !== "sheet" || !existing.hunks?.length || existing.hunks.some((h) => h.anchor.kind !== "cells")) {
    return { ok: false, code: "BAD_REQUEST", message: "batch decisions are only for sheet cell reviews", status: 400 };
  }
  const ids = new Set(hunkIds);
  const missing = [...ids].filter((id) => !existing.hunks!.some((h) => h.id === id));
  if (missing.length) return { ok: false, code: "HUNK_NOT_FOUND", message: `Hunk not found: ${missing.slice(0, 3).join(", ")}`, status: 404 };
  if (existing.status === "accepted" || existing.status === "reverted") {
    return { ok: false, code: "DIFF_STALE", message: "Review was already resolved as a whole", status: 409, headVersionId: existing.docId ? store.vault?.getHead(existing.docId)?.versionId ?? null : null };
  }
  return settleSheetReview(store, existing, ids, decision, false);
}

/**
 * Full-workbook baseline of a sheet review outside the cell-hunk shape (legacy text hunks): `doc` (the mutate draft)
 * must equal the AI-result version `afterVersionId` exactly — formats, every tab and structure included. Partial
 * text-hunk decisions cannot be replayed onto a workbook, so any decided hunk means "cannot verify" as well.
 */
/**
 * The saved pre-AI workbook of a sheet review, only when it passes the strict full-workbook check
 * (`sheetWorkbookProblem`). A missing / unparsable / malformed snapshot is `null`: a whole revert never "restores" it.
 */
export function trustedReviewSheets(helpers: Pick<StoreHelpers, "getReviewSheets">, reviewId: string): SheetTab[] | null {
  let sheets: unknown;
  try {
    sheets = helpers.getReviewSheets(reviewId);
  } catch {
    return null;
  }
  // the COMPLETE workbook, every cell and field typed (a shaped-but-corrupt snapshot — e.g. a numeric raw — is refused)
  return sheetWorkbookProblem(sheets) === null ? (sheets as SheetTab[]) : null;
}

export function legacySheetWholeBaseline(
  store: SheetDecisionStore,
  review: ReviewDiffItem,
  doc: DocItem,
  action: "accept" | "revert" = "revert",
): { ok: true } | { ok: false; code: "DIFF_STALE" | "VERSION_NOT_FOUND"; message: string } {
  const what = action === "accept" ? "整单接受" : "整单还原";
  if (!review.afterVersionId) return { ok: false, code: "DIFF_STALE", message: `缺少 AI 改动后的工作簿版本基线，${what}未写入` };
  const v = store.vault?.getVersion(doc.id, review.afterVersionId);
  if (!v) return { ok: false, code: "VERSION_NOT_FOUND", message: `AI 改动后的版本不存在：${review.afterVersionId}，无法校验工作簿基线，${what}未写入` };
  if ((review.hunks ?? []).some((h) => h.status !== "pending")) {
    return { ok: false, code: "DIFF_STALE", message: "该审阅已有逐条裁决，无法校验整本工作簿基线，请逐条审阅" };
  }
  if (comparable(canonicalDocBody(doc)) !== comparable(v.body)) return { ok: false, code: "DIFF_STALE", message: `表格在 AI 改动后已被修改，${what}未写入` };
  return { ok: true };
}

/** True when a sheet review can be settled as a whole by {@link decideSheetReviewWhole} (cell hunks only, or none). */
export function isWholeSheetReview(review: ReviewDiffItem | undefined): boolean {
  return review?.kind === "sheet" && (review.hunks ?? []).every((h) => h.anchor.kind === "cells");
}

/**
 * Whole-review accept / revert of a sheet review — any size sheet_apply_ops can produce, including reviews with no
 * cell hunk at all (structural ops such as rename_sheet). One transaction: the workbook must still equal "AI result
 * minus hunks already rejected" (else DIFF_STALE, nothing written). A revert of a review nobody has decided on yet
 * restores the saved pre-AI workbook (structure included); after partial decisions it only puts the pending AI cells
 * back. A revert needs the AI-result version (`afterVersionId`) as a trusted full-workbook baseline: without it the
 * answer is 409 DIFF_STALE and nothing is written. Already-settled reviews answer idempotently.
 */
export function decideSheetReviewWhole(store: SheetDecisionStore, reviewId: string, decision: "accept" | "reject"): SheetDecisionResult {
  const existing = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === reviewId);
  if (!existing) return { ok: false, code: "REVIEW_NOT_FOUND", message: `Review not found: ${reviewId}`, status: 404 };
  if (!isWholeSheetReview(existing)) return { ok: false, code: "BAD_REQUEST", message: "not a sheet cell review", status: 400 };
  if (existing.status === "accepted" || existing.status === "reverted") {
    // final state: the same decision is an idempotent retry; the opposite one is refused (nothing written either way)
    const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === existing.docId) ?? null;
    if (existing.status === (decision === "accept" ? "accepted" : "reverted")) {
      return { ok: true, review: structuredClone(existing), doc: doc ? structuredClone(doc) : null };
    }
    const docId = existing.docId ?? "";
    return { ok: false, code: "DIFF_STALE", message: `该审阅已整单${existing.status === "accepted" ? "接受" : "还原"}，不能再整单${decision === "accept" ? "接受" : "还原"}`, status: 409, headVersionId: docId ? store.vault?.getHead(docId)?.versionId ?? null : null };
  }
  if (decision === "reject" && !existing.afterVersionId) {
    // no AI-result version → no trusted FULL-workbook baseline (a first-tab summary misses formats, other tabs and
    // structure): a whole revert could overwrite later human work, so refuse; per-cell decisions stay available
    const docId = existing.docId ?? "";
    return { ok: false, code: "DIFF_STALE", message: "缺少 AI 改动后的工作簿版本基线，无法安全整单还原，请逐格审阅", status: 409, headVersionId: docId ? store.vault?.getHead(docId)?.versionId ?? null : null };
  }
  const pending = new Set((existing.hunks ?? []).filter((h) => h.status === "pending").map((h) => h.id));
  const untouched = (existing.hunks ?? []).every((h) => h.status === "pending");
  return settleSheetReview(store, existing, pending, decision, decision === "reject" && untouched);
}

function settleSheetReview(store: SheetDecisionStore, existing: ReviewDiffItem, ids: ReadonlySet<string>, decision: "accept" | "reject", restoreWorkbook: boolean): SheetDecisionResult {
  const reviewId = existing.id;
  const docId = existing.docId ?? "";
  const stale = (message: string): BatchFailure => ({ ok: false, code: "DIFF_STALE", message, status: 409, headVersionId: docId ? store.vault?.getHead(docId)?.versionId ?? null : null });
  let after: ReturnType<typeof canonicalDocBody> | null = null;
  if (existing.afterVersionId) {
    const v = store.vault?.getVersion(docId, existing.afterVersionId);
    if (!v) return { ok: false, code: "VERSION_NOT_FOUND", message: `AI 改动后的版本不存在：${existing.afterVersionId}`, status: 409, headVersionId: docId ? store.vault?.getHead(docId)?.versionId ?? null : null };
    after = v.body;
  }
  class Stale extends Error {}
  class Unrecoverable extends Error {}
  try {
    const out = store.mutate(decision === "reject" ? "review_hunks_batch_reject" : "review_hunks_batch_accept", (draft, helpers) => {
      const r = draft.reviewDiffs.find((x) => x.id === reviewId)!;
      const doc = draft.docs.find((d) => d.id === r.docId);
      if (!doc) throw new Stale("Target doc no longer exists");
      const hs = r.hunks ?? [];
      const rejectedSoFar = new Set(hs.filter((h) => h.status === "rejected").map((h) => h.id));
      // a cell hunk's before / after become cell raws: a stored non-string would be persisted as is
      if (hs.some((h) => typeof h.before !== "string" || typeof h.after !== "string")) {
        throw new Stale("审阅记录中的单元格改动已损坏（before / after 不是文本），未写入");
      }
      // baseline: checked in this transaction for every review shape — zero-hunk (structural) reviews included
      if (after) {
        if (comparable(canonicalDocBody(doc)) !== comparable(expectedSheetBody(after, hs, rejectedSoFar))) throw new Stale("Sheet changed after the AI edit");
      } else {
        if (rejectedSoFar.size === 0 && splitLines(serializeSheetSummary(doc.sheets ?? [])).join("\n") !== splitLines(r.afterText).join("\n")) {
          throw new Stale("Sheet changed after the AI edit");
        }
        for (const h of hs) {
          const a = h.anchor as Extract<InlineDiffHunk["anchor"], { kind: "cells" }>;
          const rc = cellA1(a.range);
          const tab = (doc.sheets ?? []).find((t) => t.id === a.sheetId);
          if (!tab || !rc || (tab.rows[rc.row]?.[rc.col]?.raw ?? "") !== (rejectedSoFar.has(h.id) ? h.before : h.after)) throw new Stale("Cell changed after the AI edit");
        }
      }
      let wrote = false;
      const savedSheets = restoreWorkbook ? trustedReviewSheets(helpers, r.id) : null;
      if (restoreWorkbook && !savedSheets) {
        // no usable snapshot: per-cell reverts only reproduce the pre-AI workbook when "AI result minus every hunk"
        // equals the pre-AI checkpoint (a structural change — rename, insert row… — has no cell hunk). Unproven → refuse.
        const base = r.baseVersionId ? store.vault?.getVersion(docId, r.baseVersionId) : undefined;
        const all = new Set(hs.map((h) => h.id));
        // workbook equality: `content` is only the derived text summary (may be stale / empty in a checkpoint)
        const workbook = (b: ReturnType<typeof canonicalDocBody>) => comparable({ ...b, content: "" });
        if (!after || !base || workbook(expectedSheetBody(after, hs, all)) !== workbook(base.body)) {
          throw new Unrecoverable("改前工作簿快照不可恢复（快照缺失且无法由改前版本验证），整单还原未写入；可逐格审阅");
        }
      }
      if (savedSheets) {
        // the baseline holds and nothing was decided yet: the pre-AI workbook is exactly "AI result minus all hunks"
        // plus the structural changes, so restoring it never touches human work
        doc.sheets = structuredClone(savedSheets);
        for (const h of hs) h.status = "rejected";
        wrote = true;
      } else {
        for (const h of hs) {
          if (!ids.has(h.id) || h.status !== "pending") continue;
          if (decision === "reject") {
            const a = h.anchor as Extract<InlineDiffHunk["anchor"], { kind: "cells" }>;
            const tab = (doc.sheets ?? []).find((t) => t.id === a.sheetId);
            const rc = cellA1(a.range);
            if (tab && rc) setSheetCellRaw(tab, rc, h.before);
            h.status = "rejected";
            wrote = true;
          } else h.status = "accepted";
        }
      }
      if (wrote) {
        doc.content = serializeSheetSummary(doc.sheets ?? []);
        doc.updatedAt = Date.now();
        helpers.setVersionMeta({ actorKind: "person", actorId: draft.me.id, reviewId: r.id, force: true }, doc.id);
      }
      const pending = hs.some((h) => h.status === "pending");
      if (hs.length === 0) r.status = decision === "accept" ? "accepted" : "reverted";
      else {
        r.status = !pending
          ? hs.every((h) => h.status === "accepted") ? "accepted" : hs.every((h) => h.status === "rejected") ? "reverted" : "partial"
          : hs.some((h) => h.status === "rejected") ? "partial" : "pending";
      }
      return { review: structuredClone(r) as ReviewDiffItem, doc: wrote ? (structuredClone(doc) as DocItem) : null };
    });
    return { ok: true, ...out };
  } catch (err) {
    if (err instanceof Stale) return stale(err.message);
    if (err instanceof Unrecoverable) return { ok: false, code: "VERSION_NOT_FOUND", message: err.message, status: 409, headVersionId: docId ? store.vault?.getHead(docId)?.versionId ?? null : null };
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Track 4 · board: board_apply_ops proposals, ghost review, writes     */
/* ------------------------------------------------------------------ */

export const BOARD_MAX_PENDING_PROPOSALS = 3;
const BOARD_BOT_TOPOLOGY_MAX = 6000;

const boardApplyOpsArgsSchema = z
  .object({
    docId: z.string().min(1).max(200),
    // required key: callers must name the version they read (null only for a board without versions)
    baseVersionId: z.union([z.string().min(1).max(200), z.null()]),
    summary: z.string().max(500).optional(),
    ops: z.unknown(),
    threadId: z.string().max(200).optional(),
  })
  .passthrough();

export interface BoardApplyOpsArgs {
  docId: string;
  baseVersionId: string | null;
  summary?: string;
  ops: BoardOp[];
}

export function parseBoardApplyOpsArgs(args: unknown): { ok: true; value: BoardApplyOpsArgs } | { ok: false; code: "BAD_OPS"; reason: string } {
  const parsed = boardApplyOpsArgsSchema.safeParse(args);
  if (!parsed.success || !("baseVersionId" in (args as object))) {
    return { ok: false, code: "BAD_OPS", reason: "board_apply_ops 需要 docId、baseVersionId（read_doc 返回的 headVersionId）与 ops" };
  }
  const ops = parseBoardOps(parsed.data.ops);
  if (!ops.ok) return ops;
  return { ok: true, value: { docId: parsed.data.docId, baseVersionId: parsed.data.baseVersionId, summary: parsed.data.summary, ops: ops.ops } };
}

/**
 * The one way the server writes a board: carriers + delete records (`commitBoardElements`), so every local delete
 * is known to P2P / cloud replicas and never resurrected by a stale snapshot.
 */
export function commitBoard(doc: DocItem, elements: readonly BoardElement[]): void {
  const next = commitBoardElements(doc, elements);
  doc.boardNodes = next.boardNodes;
  doc.boardTombstones = next.boardTombstones;
}

/** Status of every board hunk known to this store (ghosts of unknown reviews, e.g. from a peer, stay pending). */
export function boardHunkStatuses(snap: AppBootstrapSnapshot): (hunkId: string) => InlineDiffHunkStatus | undefined {
  return boardHunkDecider(snap.reviewDiffs);
}

/** The board as the user currently sees it: live elements + still-pending ghosts (decided ghosts settled). */
export function boardSceneOf(snap: AppBootstrapSnapshot, doc: DocItem): BoardElement[] {
  return resolveBoardGhosts(boardNodesToElements(doc.boardNodes), boardHunkStatuses(snap));
}

/** Live (committed) topology of a board — ghosts excluded. */
export function boardLiveTopology(snap: AppBootstrapSnapshot | null, doc: DocItem, opts: { nodeIds?: string[] | null; max?: number } = {}): string {
  const scene = snap ? boardSceneOf(snap, doc) : boardNodesToElements(doc.boardNodes);
  return serializeBoardTopology(liveElements(scene).filter((e) => !ghostMark(e)), opts);
}

export type BoardOpsFailure = { ok: false; code: "BAD_OPS" | "DIFF_STALE"; reason: string; topology?: string; headVersionId?: string | null };

/**
 * AI proposal: the ops run against the live board, the difference becomes ghost elements stored next to the
 * untouched live ones + one review hunk per node unit. Optimistic lock as doc_apply_ops; the pre-AI checkpoint is
 * taken before the ghosts are written.
 */
export function proposeBoardOps(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: BoardApplyOpsArgs,
  helpers: StoreHelpers | undefined,
  versioning: { currentHeadVersionId: string | null },
): { ok: true; review: ReviewDiffItem; topology: string } | BoardOpsFailure {
  if (args.baseVersionId !== versioning.currentHeadVersionId) {
    return {
      ok: false,
      code: "DIFF_STALE",
      reason: `白板已在版本 ${args.baseVersionId} 之后被修改（当前版本 ${versioning.currentHeadVersionId ?? "无"}）。请按返回的最新拓扑与 headVersionId 重新生成操作。`,
      topology: boardLiveTopology(snap, doc),
      headVersionId: versioning.currentHeadVersionId,
    };
  }
  const pending = snap.reviewDiffs.filter((r) => r.kind === "board" && r.docId === doc.id && (r.status === "pending" || r.status === "partial") && (r.hunks ?? []).some((h) => h.status === "pending"));
  if (pending.length >= BOARD_MAX_PENDING_PROPOSALS) {
    return { ok: false, code: "BAD_OPS", reason: `《${doc.title}》已有 ${pending.length} 个待处理的 AI 白板提案，请先落图或拒绝后再提新的。` };
  }
  const scene = boardSceneOf(snap, doc);
  const live = scene.filter((e) => !ghostMark(e));
  // a caller-chosen node id must not collide with anything the scene still knows: deleted records, pending ghost
  // elements and the live ids those ghosts will land on
  const reservedIds = new Set<string>();
  for (const e of scene) {
    reservedIds.add(e.id);
    const target = ghostMark(e)?.targetId;
    if (target) reservedIds.add(target);
  }
  const after = applyBoardOps(live, args.ops, { newId: () => makeId("el"), reservedIds });
  if (!after.ok) return { ok: false, code: "BAD_OPS", reason: after.reason, topology: boardLiveTopology(snap, doc) };
  const review: ReviewDiffItem = {
    id: makeId("rev"),
    threadId,
    docId: doc.id,
    targetTitle: doc.title,
    kind: "board",
    botId: bot.id,
    botName: bot.name,
    summary: args.summary?.trim() || `AI 白板提案《${doc.title}》（${args.ops.length} 步）`,
    additions: 0,
    deletions: 0,
    beforeText: serializeBoardTopology(live),
    afterText: serializeBoardTopology(after.elements),
    status: "pending",
    createdAt: Date.now(),
  };
  const proposal = buildGhostProposal(live, after.elements, review.id);
  if (!proposal.hunks.length) return { ok: false, code: "BAD_OPS", reason: "这些操作没有改变白板" };
  const checked = sanitizeBoardScene([...scene, ...proposal.ghosts], { mode: "strict", allowGhost: true });
  if (!checked.ok) return { ok: false, code: "BAD_OPS", reason: checked.reason };
  review.hunks = proposal.hunks;
  review.additions = proposal.hunks.filter((h) => h.op !== "delete").length;
  review.deletions = proposal.hunks.filter((h) => h.op === "delete").length;
  attachReviewVersions(review, doc.id, bot, helpers);
  commitBoard(doc, checked.elements);
  doc.updatedAt = Date.now();
  snap.reviewDiffs.unshift(review);
  return { ok: true, review, topology: serializeBoardTopology(after.elements) };
}

export type BoardDecisionResult =
  | { ok: true; review: ReviewDiffItem; doc: DocItem; applied: string[]; stale: string[] }
  | { ok: false; code: "REVIEW_NOT_FOUND" | "DOC_NOT_FOUND" | "BAD_REQUEST"; message: string; status: number };

/**
 * Land (accept) or discard (reject) hunks of a board proposal inside one store transaction. A hunk whose live
 * target changed after the proposal is stale: it is discarded and reported, never overwriting the user's edit.
 */
export function decideBoardReview(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers | undefined,
  /** `scope`: "all" (the whole proposal) or a NON-EMPTY list of this review's hunk ids — nothing else is accepted */
  input: {
    docId: string;
    reviewId: string;
    decision: "accept" | "reject";
    scope: "all" | readonly string[];
    actorId: string;
    /** trusted live scene a review was proposed on (its base version), for proposals without a content baseline */
    baseSceneOf?: (review: ReviewDiffItem) => BoardElement[] | null;
  },
): BoardDecisionResult {
  const review = snap.reviewDiffs.find((r) => r.id === input.reviewId);
  if (!review || review.kind !== "board") return { ok: false, code: "REVIEW_NOT_FOUND", message: `Board review not found: ${input.reviewId}`, status: 404 };
  if (review.docId !== input.docId) return { ok: false, code: "BAD_REQUEST", message: "评审不属于该白板", status: 400 };
  const doc = snap.docs.find((d) => d.id === input.docId);
  if (!doc || doc.kind !== "board") return { ok: false, code: "DOC_NOT_FOUND", message: `Board not found: ${input.docId}`, status: 404 };
  const hunks = review.hunks ?? [];
  let wanted: Set<string> | null = null;
  if (input.scope !== "all") {
    if (!Array.isArray(input.scope) || input.scope.length === 0) {
      return { ok: false, code: "BAD_REQUEST", message: "请指定要裁决的 hunk（或整份提案 scope: \"all\"）", status: 400 };
    }
    wanted = new Set(input.scope);
    if ([...wanted].some((id) => typeof id !== "string" || !hunks.some((h) => h.id === id))) {
      return { ok: false, code: "BAD_REQUEST", message: "hunk 不属于该评审", status: 400 };
    }
  }
  const targets = hunks.filter((h) => h.status === "pending" && (!wanted || wanted.has(h.id)));
  const nextStatus: InlineDiffHunkStatus = input.decision === "accept" ? "accepted" : "rejected";
  for (const h of targets) h.status = nextStatus;
  const applied: string[] = [];
  const stale: string[] = [];
  const statuses = boardHunkStatuses(snap);
  const touchedReviews = new Set<ReviewDiffItem>([review]);
  const hunkOwner = (id: string) => {
    for (const r of snap.reviewDiffs) {
      if (r.kind !== "board" || r.docId !== doc.id) continue;
      const h = (r.hunks ?? []).find((x) => x.id === id);
      if (h) return { r, h };
    }
    return null;
  };
  const baseScenes = new Map<string, BoardElement[] | null>();
  const legacyContentBase = (m: BoardGhostMark): string | null => {
    if (!baseScenes.has(m.reviewId)) {
      const r = snap.reviewDiffs.find((x) => x.id === m.reviewId);
      baseScenes.set(m.reviewId, r && input.baseSceneOf ? input.baseSceneOf(r) : null);
    }
    // the target as it was when the proposal was made: same (version, versionNonce) in the base version, else unverifiable
    const t = baseScenes.get(m.reviewId)?.find((e) => e.id === m.targetId && !ghostMark(e));
    if (!t || t.version !== m.baseVersion || (m.baseNonce !== undefined && t.versionNonce !== m.baseNonce)) return null;
    return boardContentBase(t);
  };
  const resolved = resolveBoardGhosts(boardNodesToElements(doc.boardNodes), statuses, {
    now: Date.now(),
    keepReplicaRefs: true,
    legacyContentBase,
    onStale: (id) => stale.push(id),
    onApplied: (id) => {
      const owner = hunkOwner(id);
      // landed atomically with an accepted edge that depends on it: record it as accepted too
      if (owner && owner.h.status === "pending") {
        owner.h.status = "accepted";
        touchedReviews.add(owner.r);
        applied.push(id);
        return;
      }
      if (targets.some((t) => t.id === id) && input.decision === "accept") applied.push(id);
    },
  });
  // a stale hunk was not landed: record it as rejected so it never comes back
  for (const h of hunks) if (stale.includes(h.id)) h.status = "rejected";
  for (const r of touchedReviews) {
    const hs = r.hunks ?? [];
    const left = hs.filter((h) => h.status === "pending").length;
    const accepted = hs.filter((h) => h.status === "accepted").length;
    r.status = left ? (left === hs.length ? "pending" : "partial") : accepted === hs.length ? "accepted" : accepted === 0 ? "reverted" : "partial";
  }
  commitBoard(doc, resolved);
  doc.updatedAt = Date.now();
  if (helpers?.vaultEnabled) helpers.setVersionMeta({ actorKind: "person", actorId: input.actorId, reviewId: review.id }, doc.id);
  return { ok: true, review, doc, applied, stale: stale.filter((id) => targets.some((t) => t.id === id)) };
}

/**
 * A client board write (PATCH boardNodes): carriers are sanitized strictly; ghost elements are server-owned, so
 * any ghost the client sends is ignored and the server's still-pending ghosts are kept (decided ones settle).
 */
export function mergeClientBoardWrite(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  incoming: unknown,
  rawBase?: unknown,
): { ok: true; boardNodes: BoardNode[]; boardTombstones: Record<string, number> } | { ok: false; code: "BAD_BOARD"; reason: string } {
  if (!Array.isArray(incoming)) return { ok: false, code: "BAD_BOARD", reason: "boardNodes 必须是数组" };
  const base = parseBoardBase(rawBase);
  if (base === false) return { ok: false, code: "BAD_BOARD", reason: "boardBase 必须是 {元素 id: 版本号}" };
  const carriers = (incoming as unknown[]).filter((n): n is BoardNode => Boolean(n && typeof n === "object" && typeof (n as BoardNode).id === "string"));
  const clientNodes = carriers.filter((n) => !(n.el && typeof n.el === "object" && (n.el as { customData?: { ghost?: unknown } }).customData?.ghost));
  const checked = sanitizeBoardScene(
    clientNodes.filter((n) => n.el).map((n) => n.el),
    { mode: "strict" },
  );
  if (!checked.ok) return checked;
  const clean = clientNodes.map((n) => {
    const legacy: BoardNode = {
      id: String(n.id).slice(0, 200),
      kind: n.kind,
      x: Number(n.x) || 0,
      y: Number(n.y) || 0,
      w: Number(n.w) || 0,
      h: Number(n.h) || 0,
      label: String(n.label ?? "").slice(0, 10_000),
      ...(typeof n.sublabel === "string" ? { sublabel: n.sublabel.slice(0, 10_000) } : {}),
      ...(Array.isArray(n.connectToIds) ? { connectToIds: n.connectToIds.filter((t): t is string => typeof t === "string").slice(0, 500) } : {}),
    };
    const el = n.el ? checked.elements.find((e) => e.id === n.el!.id) : undefined;
    return el ? { ...legacy, el } : legacy;
  });
  const server = boardNodesToElements(doc.boardNodes);
  const serverGhosts = server.filter((e) => ghostMark(e));
  // element-version three-way merge: edits made elsewhere since the client's base survive this save
  const live = mergeClientBoardScene(
    server.filter((e) => !ghostMark(e)),
    boardNodesToElements(clean),
    base,
  );
  const merged = resolveBoardGhosts([...live, ...serverGhosts], boardHunkStatuses(snap), { now: Date.now(), keepReplicaRefs: true });
  const final = sanitizeBoardScene(merged, { mode: "strict", allowGhost: true });
  if (!final.ok) return final;
  return { ok: true, ...commitBoardElements(doc, final.elements) };
}

/** `boardBase` of a client save: null when absent (old client), false when malformed. */
function parseBoardBase(raw: unknown): BoardBaseVersions | null | false {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return false;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > BOARD_LIMITS.maxElements) return false;
  const out: Record<string, number> = Object.create(null);
  for (const [id, v] of entries) {
    if (id.length > 200 || typeof v !== "number" || !Number.isInteger(v) || v < 0) return false;
    out[id] = v;
  }
  return out;
}

export const BOARD_ANNOTATION_MAX = 200;
const ANNOTATION_TYPES = new Set(["freedraw", "text", "rectangle", "arrow", "line", "ellipse"]);

/** Mobile light annotation: append-only (never modifies / deletes existing elements), stamped with the author. */
export function appendBoardAnnotation(
  doc: DocItem,
  rawElements: unknown,
  authorId: string,
): { ok: true; added: string[] } | { ok: false; code: "BAD_BOARD"; reason: string } {
  if (!Array.isArray(rawElements) || rawElements.length === 0 || rawElements.length > BOARD_ANNOTATION_MAX) {
    return { ok: false, code: "BAD_BOARD", reason: `标注需要 1-${BOARD_ANNOTATION_MAX} 个元素` };
  }
  const checked = sanitizeBoardScene(rawElements, { mode: "strict" });
  if (!checked.ok) return checked;
  const existing = boardNodesToElements(doc.boardNodes);
  const ids = new Set(existing.map((e) => e.id));
  for (const e of checked.elements) {
    if (!ANNOTATION_TYPES.has(e.type)) return { ok: false, code: "BAD_BOARD", reason: `标注不支持 ${e.type}` };
    if (ids.has(e.id)) return { ok: false, code: "BAD_BOARD", reason: "标注只能新增元素，不能修改已有元素" };
    if (e.containerId || e.startBinding || e.endBinding || e.boundElements) {
      return { ok: false, code: "BAD_BOARD", reason: "标注不能绑定到已有元素" };
    }
  }
  const stamped = checked.elements.map((e) => ({ ...e, customData: { by: authorId } }));
  const all = sanitizeBoardScene([...existing, ...stamped], { mode: "strict", allowGhost: true });
  if (!all.ok) return all;
  commitBoard(doc, all.elements);
  doc.updatedAt = Date.now();
  return { ok: true, added: stamped.map((e) => e.id) };
}

/** Bot-facing board context: server-rendered live topology (never the client excerpt) + the write contract. */
function renderBoardForBot(doc: DocItem, capsule: FileContextCapsule | null | undefined): string {
  const editor = capsule?.editor;
  const selection = editor && editor.editorKind === "board" && editor.targetId === doc.id && editor.anchor.kind === "nodes" ? editor.anchor.nodeIds : null;
  const head = capsule?.serverHeadVersionId !== undefined ? capsule.serverHeadVersionId : (editor?.baseVersionId ?? null);
  const lines: string[] = [];
  if (selection) {
    lines.push(`[白板选区 · board_apply_ops 写回]《${doc.title}》${editor?.label ? ` ${editor.label}` : ""}`);
    if (editor && head !== editor.baseVersionId) {
      lines.push(`注意：选区取自版本 ${editor.baseVersionId ?? "（无）"}，白板此后已变化（当前版本 ${head ?? "（无）"}），以下为最新内容。`);
    }
  } else {
    lines.push(`[白板《${doc.title}》· board_apply_ops 写回]`);
  }
  lines.push(
    `写回请调用 board_apply_ops：docId="${doc.id}"，baseVersionId=${JSON.stringify(head ?? null)}，ops 用节点 #id 引用（add_node / update_node / move / delete / connect / disconnect / group / ungroup / auto_layout / generate）。` +
      "AI 改动先进入半透明幽灵层，由用户逐项落图或拒绝；一句话生成架构图 / 流程图 / 思维导图用 generate，整理排版用 auto_layout。",
    selection ? "选中节点拓扑：" : "白板拓扑：",
    "```text",
    boardLiveTopology(null, doc, { nodeIds: selection, max: selection ? EDITOR_CAPSULE_EXCERPT_MAX : BOARD_BOT_TOPOLOGY_MAX }),
    "```",
  );
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Track 5 · design_apply_ops (structured vector scene)                 */
/* ------------------------------------------------------------------ */

export const DESIGN_APPLY_OPS_LIMITS = {
  maxOps: DESIGN_LIMITS.maxOps,
  maxOpBytes: DESIGN_LIMITS.maxOpBytes,
  maxSceneBytes: DESIGN_LIMITS.maxSceneBytes,
} as const;

/** Line diff of two canonical design bodies, split into one hunk per page / node / asset line. */
/** Adjacent pieces that depend on each other (a new artboard and its children, a moved node and its new parent …)
 * stay one hunk, so no single revert can orphan / drop an entity on its own. */
export function designReviewHunks(beforeText: string, afterText: string, reviewId: string): InlineDiffHunk[] {
  return splitHunksByEntityKeys(diffLines(beforeText, afterText, reviewId), designEntityLineKeys(beforeText), designEntityLineKeys(afterText), afterText, reviewId, {
    join: designHunkJoin,
  });
}

/**
 * Raster file doc that opens in the image editor — the hosted raster formats PNG / JPEG / WebP / GIF / BMP / AVIF
 * (GIF edits its first frame; every revision is a new lossless attachment, the original stays restorable). SVG (active
 * content) and HEIC / TIFF (not decodable by the renderer) stay with the file viewer. The decision itself is the
 * shared `hostedImageDocMime` (@3pace/shared), so the desktop editor, the AI edit layer and `/image-revision` agree.
 */
export function editableImageMime(doc: Pick<DocItem, "kind" | "fileAttachmentId" | "fileMime" | "fileName">): ImageMime | null {
  return hostedImageDocMime(doc);
}
export const isEditableImageDoc = (doc: Pick<DocItem, "kind" | "fileAttachmentId" | "fileMime" | "fileName">): boolean => editableImageMime(doc) !== null;
/** Docs whose `content` is a canonical design scene the structured design tools work on. */
export const isDesignTarget = (doc: Pick<DocItem, "kind" | "fileAttachmentId" | "fileMime" | "fileName">): boolean => doc.kind === "design" || isEditableImageDoc(doc);

/**
 * Edit-layer scene of an image file doc: the stored image-mode scene when it belongs to the CURRENT bitmap, else a
 * fresh artboard + bitmap scene built from `src` (a revision burns the layers in, so a scene over an older
 * attachment is obsolete). Content that is not a design scene (user notes) is never overwritten.
 */
export function imageDocSceneOf(
  doc: DocItem,
  src: ImageSceneSource | null,
): { ok: true; scene: DesignScene } | DesignOpsFailure {
  const text = doc.content ?? "";
  if (isDesignContent(text)) {
    const { scene } = parseScene(text);
    const current = scene.mode === "image" && [...scene.assets.values()].some((a) => a.attachmentId === doc.fileAttachmentId);
    if (current) return { ok: true, scene };
  } else if (text.trim()) {
    return { ok: false, code: "IMAGE_CONTENT_IN_USE", reason: `图片《${doc.title}》的正文已有其他内容，不能写入编辑图层。` };
  }
  if (!src) return { ok: false, code: "BAD_OPS", reason: `无法读取图片《${doc.title}》的原图尺寸` };
  return { ok: true, scene: imageEditScene(src, doc.id) };
}

export interface DesignSceneSummary {
  mode: DesignScene["mode"];
  headVersionId: string | null;
  nodeCount: number;
  rootIds: string[];
  artboardIds: string[];
  pages: Array<{
    id: string;
    name: string;
    frames: Array<{ id: string; name: string; x: number; y: number; w: number; h: number; preset: string; childCount: number }>;
    looseNodes: number;
  }>;
  assets: Array<{ id: string; name: string; mime: string; w: number; h: number }>;
}

export function designSceneSummary(scene: DesignScene, headVersionId: string | null): DesignSceneSummary {
  const pages = sortedPages(scene).map((p) => {
    const top = childrenOf(scene, p.id);
    return {
      id: p.id,
      name: p.name,
      frames: top
        .filter((n) => n.type === "frame")
        .map((f) => ({ id: f.id, name: f.name, x: f.x, y: f.y, w: f.w, h: f.h, preset: f.type === "frame" ? f.preset : "free", childCount: subtreeIds(scene, f.id).length - 1 })),
      looseNodes: top.filter((n) => n.type !== "frame").length,
    };
  });
  const rootIds = pages.map((p) => p.id);
  const artboardIds = pages.flatMap((p) => p.frames.map((f) => f.id));
  return {
    mode: scene.mode,
    headVersionId,
    nodeCount: scene.nodes.size,
    rootIds,
    artboardIds,
    pages,
    assets: [...scene.assets.values()].map((a) => ({ id: a.id, name: a.name, mime: a.mime, w: a.w, h: a.h })),
  };
}

/** Scene of a design doc body; null for a legacy HTML design that still holds user work. */
export function designSceneOf(content: string | null | undefined): DesignScene | null {
  const text = content ?? "";
  if (isDesignContent(text)) return parseScene(text).scene;
  if (!text.trim() || isUntouchedStarterHtml(text)) return emptyScene("design");
  return null;
}

export interface DesignApplyOpsArgs {
  docId: string;
  baseVersionId: string | null;
  ops: DesignOp[];
  summary?: string;
}

export type DesignOpsFailure = { ok: false; code: string; reason: string; data?: Record<string, unknown> };

export function parseDesignApplyOpsArgs(args: Record<string, unknown>): { ok: true; value: DesignApplyOpsArgs } | DesignOpsFailure {
  if (typeof args.docId !== "string" || !args.docId.trim()) return { ok: false, code: "BAD_OPS", reason: "design_apply_ops 需要 docId" };
  if (!("baseVersionId" in args) || (args.baseVersionId !== null && typeof args.baseVersionId !== "string")) {
    return {
      ok: false,
      code: "BAD_OPS",
      reason: "design_apply_ops 必须提供 baseVersionId（read_doc 返回的 design.headVersionId 或选区胶囊的 baseVersionId；尚无版本时传 null）",
    };
  }
  const ops = parseDesignOps(args.ops);
  if (!ops.ok) return { ok: false, code: ops.code, reason: `design_apply_ops 参数无效：${ops.reason}` };
  const summary = typeof args.summary === "string" ? args.summary.slice(0, 300) : undefined;
  return { ok: true, value: { docId: args.docId.trim(), baseVersionId: args.baseVersionId as string | null, ops: ops.ops, ...(summary ? { summary } : {}) } };
}

/** Attachment check for bitmap assets an AI write introduces (the attachment must exist AND be readable by it). */
export type DesignAttachmentCheck = (attachmentId: string) => "ok" | "missing" | "forbidden";

/**
 * Write-first structured design edit: stale check against the live head, attachment ACL for new bitmap assets,
 * atomic validated apply (nothing is written on any failure), canonical JSONL body and per-entity review hunks.
 */
export function applyDesignDocOps(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: DesignApplyOpsArgs,
  helpers: StoreHelpers | undefined,
  ctx: { currentHeadVersionId: string | null; checkAttachment: DesignAttachmentCheck; imageSource?: ImageSceneSource | null },
): { ok: true; review: ReviewDiffItem; design: DesignSceneSummary } | DesignOpsFailure {
  if (!isDesignTarget(doc)) return { ok: false, code: "BAD_OPS", reason: `design_apply_ops 只适用于设计稿或可编辑图片（当前为 ${doc.kind}）` };
  let scene: DesignScene | null;
  if (doc.kind === "design") scene = designSceneOf(doc.content);
  else {
    const img = imageDocSceneOf(doc, ctx.imageSource ?? null);
    if (!img.ok) return img;
    scene = img.scene;
  }
  if (!scene) {
    return {
      ok: false,
      code: "LEGACY_DESIGN",
      reason: `《${doc.title}》是旧版 HTML 设计稿，不能直接按矢量节点修改；请让用户在编辑器中「新建矢量副本」后对副本操作。`,
    };
  }
  if (args.baseVersionId !== ctx.currentHeadVersionId) {
    return {
      ok: false,
      code: "DIFF_STALE",
      reason: `设计稿已在版本 ${args.baseVersionId ?? "（无）"} 之后被修改（当前版本 ${ctx.currentHeadVersionId ?? "无"}）。请按返回的最新场景摘要与 headVersionId 重新生成操作。`,
      data: { design: designSceneSummary(scene, ctx.currentHeadVersionId), nodes: [...scene.nodes.keys()].slice(0, 2000) },
    };
  }
  const known = new Set([...scene.assets.values()].map((a) => a.attachmentId));
  for (let i = 0; i < args.ops.length; i++) {
    const op = args.ops[i]!;
    if (op.op !== "add_asset") continue;
    const att = op.asset.attachmentId;
    if (typeof att !== "string" || known.has(att)) continue;
    const verdict = ctx.checkAttachment(att);
    if (verdict === "missing") return { ok: false, code: "BAD_ASSET_REF", reason: `ops#${i}: 附件 ${att.slice(0, 80)} 不存在或不是图片` };
    if (verdict === "forbidden") return { ok: false, code: "ASSET_FORBIDDEN", reason: `ops#${i}: 无权在此设计稿中引用附件 ${att.slice(0, 80)}（来源文档不可读）` };
  }
  const applied = applyDesignOps(scene, args.ops);
  if (!applied.ok) return { ok: false, code: applied.code, reason: `ops#${applied.index}: ${applied.reason}` };
  const next = serializeScene(applied.scene);
  const summary = args.summary?.trim() || `更新${doc.kind === "design" ? "设计稿" : "图片编辑图层"}《${doc.title}》（${args.ops.length} 处）`;
  const review = recordDesignProposal(snap, doc, bot, threadId, serializeScene(scene), next, summary, helpers);
  return { ok: true, review, design: designSceneSummary(applied.scene, ctx.currentHeadVersionId) };
}

/**
 * Pending design proposal (Astra round 3 #6): the official body is left untouched. The review keeps the canonical
 * Before (the scene the ops were applied to — for image docs the not-yet-materialised layer scene) and the After,
 * one hunk per entity, plus the automatic pre-AI snapshot as its base version. Nothing is written until accept.
 */
function recordDesignProposal(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  beforeText: string,
  afterText: string,
  summary: string,
  helpers?: StoreHelpers,
): ReviewDiffItem {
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
  review.hunks = designReviewHunks(beforeText, afterText, review.id);
  if (helpers?.vaultEnabled) review.baseVersionId = helpers.checkpointDoc(doc.id);
  snap.reviewDiffs.unshift(review);
  return review;
}

export type PendingDesignDecision =
  | { ok: true; review: ReviewDiffItem; doc: DocItem }
  | { ok: false; code: "DIFF_STALE" | "BAD_REQUEST"; reason: string; ids: string[] };

/**
 * The official body a pending design proposal is accepted onto: the doc's canonical scene; for a design that has no
 * scene yet (empty / untouched starter) or an image doc whose layers were never materialised (empty body), the
 * scene the proposal was made against (image: same bitmap only). Legacy / foreign bodies → null (stale).
 */
function pendingDesignCurrent(doc: DocItem, review: ReviewDiffItem): string | null {
  const text = doc.content ?? "";
  if (isDesignContent(text)) return serializeScene(parseScene(text).scene);
  if (!isDesignContent(review.beforeText)) return null;
  // a new design (empty / untouched starter body): the proposal was made against the empty scene
  if (doc.kind === "design") return designSceneOf(text) ? review.beforeText : null;
  if (text.trim()) return null;
  const base = parseScene(review.beforeText).scene;
  const sameBitmap = base.mode === "image" && [...base.assets.values()].some((a) => a.attachmentId === doc.fileAttachmentId);
  return sameBitmap ? review.beforeText : null;
}

/**
 * Accept / reject hunks of a pending design proposal inside the caller's store.mutate (atomic). Reject only marks the
 * hunks. Accept applies exactly those hunks onto the CURRENT official body — every entity must still be what the AI
 * saw and the result must be a complete scene — writes it as a forced person version, then marks them accepted.
 * On any refusal nothing (body, version, hunk status) changes.
 */
export function decidePendingDesignHunks(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  review: ReviewDiffItem,
  hunkIds: readonly string[],
  decision: "accept" | "reject",
): PendingDesignDecision {
  const doc = review.docId ? snap.docs.find((d) => d.id === review.docId) : undefined;
  if (!doc || !isDesignTarget(doc)) return { ok: false, code: "DIFF_STALE", reason: "目标设计稿已不存在", ids: [] };
  const hunks = (review.hunks ?? []).filter((h) => hunkIds.includes(h.id) && h.status === "pending");
  if (decision === "accept" && hunks.length) {
    const current = pendingDesignCurrent(doc, review);
    if (current === null) return { ok: false, code: "DIFF_STALE", reason: "设计稿正文已被替换，无法应用这处 AI 修改", ids: [] };
    const out = applyDesignHunks(current, hunks);
    if (!out.ok) {
      const reason =
        out.code === "STALE"
          ? `${out.reason}。请刷新后重新审阅。`
          : `单独接受这一处会留下失效引用（${out.reason}）。请先接受它依赖的改动，或整体接受。`;
      return { ok: false, code: "DIFF_STALE", reason, ids: out.ids };
    }
    if (out.text !== current || doc.content !== out.text) {
      doc.content = out.text;
      doc.updatedAt = Date.now();
      if (helpers.vaultEnabled) {
        helpers.setVersionMeta({ actorKind: "person", actorId: snap.me.id, reviewId: review.id, force: true }, doc.id);
      }
    }
  }
  for (const h of hunks) h.status = decision === "accept" ? "accepted" : "rejected";
  // same rule as the vault's per-hunk status summary
  const all = review.hunks ?? [];
  const anyPending = all.some((h) => h.status === "pending");
  const anyRejected = all.some((h) => h.status === "rejected");
  if (anyPending) review.status = anyRejected ? "partial" : "pending";
  else if (all.every((h) => h.status === "accepted")) review.status = "accepted";
  else review.status = all.every((h) => h.status === "rejected") ? "reverted" : "partial";
  return { ok: true, review, doc };
}

const DESIGN_SELECTION_MAX = 16_000;

/** Bot-facing write-back contract for a design selection (nodes / artboard / brush mask); null when not usable. */
export function renderDesignSelectionForBot(doc: DocItem | undefined, capsule: FileContextCapsule | null | undefined): string | null {
  const editor = capsule?.editor;
  if (!doc || !isDesignTarget(doc) || !editor || editor.editorKind !== "design" || editor.targetId !== doc.id) return null;
  if (editor.anchor.kind !== "nodes") return null;
  const anchor = editor.anchor;
  const isImage = doc.kind !== "design";
  // image docs without stored layers: the artboard / bitmap ids are fixed (frame nd_artboard, bitmap nd_bitmap)
  const scene = isImage ? (isDesignContent(doc.content) ? parseScene(doc.content).scene : emptyScene("image", "pg_image")) : designSceneOf(doc.content);
  const head = capsule!.serverHeadVersionId !== undefined ? capsule!.serverHeadVersionId : editor.baseVersionId;
  const lines = [`[${isImage ? "图片选区" : "设计稿选区"} · design_apply_ops 写回]《${doc.title}》${editor.label ? ` ${editor.label}` : ""}`];
  if (isImage) {
    lines.push(
      "这是图片的编辑图层（image 模式场景）：画板 id=nd_artboard（与原图同尺寸，坐标即像素），原图节点 id=nd_bitmap（不可删除或替换）。标注、马赛克（mosaic，targetId=nd_bitmap）、遮罩都作为画板的子节点添加，用户审阅后才会烧录进图片。",
    );
  }
  if (!scene) {
    lines.push("这是旧版 HTML 设计稿，不能按矢量节点修改；请提示用户先「新建矢量副本」。");
    return lines.join("\n");
  }
  if (head !== editor.baseVersionId) {
    lines.push(`注意：选区取自版本 ${editor.baseVersionId ?? "（无）"}，设计稿此后已变化（当前版本 ${head ?? "（无）"}）；节点以下方最新内容为准。`);
  }
  const frame = anchor.frameId ? scene.nodes.get(anchor.frameId) : undefined;
  if (frame) lines.push(`画板：${frame.name}（id=${frame.id}，${frame.w}×${frame.h}）`);
  if (anchor.mask) {
    const b = anchor.mask.bbox;
    lines.push(`画笔选区（页面坐标）：x=${b.x} y=${b.y} w=${b.w} h=${b.h}${anchor.mask.pathD ? "（含轮廓路径）" : ""}`);
  }
  const ids = new Set<string>();
  for (const id of anchor.nodeIds) if (scene.nodes.has(id)) for (const s of subtreeIds(scene, id)) ids.add(s);
  const gone = anchor.nodeIds.filter((id) => !scene.nodes.has(id)).length;
  if (gone) lines.push(`其中 ${gone} 个选中节点已被删除。`);
  lines.push(
    `写回请调用 design_apply_ops：docId="${doc.id}"，baseVersionId=${JSON.stringify(head)}，ops 可用 create_node / set_props / set_image_adjust / move / delete_node / duplicate / create_frame_from_selection / create_page / add_asset；只修改与选区相关的节点（id 形如 nd_xxx），其余保持不变，修改会以逐节点审阅呈现给用户。`,
  );
  if (ids.size > 0) {
    const body = serializeScene(scene)
      .split("\n")
      .filter((l) => {
        const m = /^\{"t":"node","id":"([^"]+)"/.exec(l);
        return m ? ids.has(m[1]!) : false;
      });
    let text = "";
    for (const l of body) {
      if (text.length + l.length + 1 > DESIGN_SELECTION_MAX) {
        text += "\n…（其余节点已省略，需要时 read_doc）";
        break;
      }
      text += (text ? "\n" : "") + l;
    }
    lines.push("选中节点当前内容（每行一个节点，canonical JSON）：", "```jsonl", text, "```");
  } else if (!anchor.mask) {
    lines.push(`没有可用的选中节点；写回前请先 read_doc（docId="${doc.id}"）。`);
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Track 8 · media_apply_ops                                           */
/* ------------------------------------------------------------------ */

export const MEDIA_APPLY_OPS_LIMITS = { maxOps: 200, maxMacros: 10 } as const;

const mediaApplyOpsArgs = z.object({
  docId: z.string().min(1).max(200),
  baseVersionId: z.string().min(1).max(200).nullable(),
  summary: z.string().max(500).optional(),
  ops: z.array(z.unknown()).max(MEDIA_APPLY_OPS_LIMITS.maxOps).default([]),
  macros: z.array(mediaMacroSchema).max(MEDIA_APPLY_OPS_LIMITS.maxMacros).optional(),
});
export type MediaApplyOpsArgs = z.infer<typeof mediaApplyOpsArgs>;

export function parseMediaApplyOpsArgs(args: Record<string, unknown>): { ok: true; value: MediaApplyOpsArgs } | { ok: false; code: "BAD_OPS"; reason: string } {
  if (!("baseVersionId" in args)) return { ok: false, code: "BAD_OPS", reason: "media_apply_ops 需要 baseVersionId（先 media_read_project 读取 headVersionId）" };
  const parsed = mediaApplyOpsArgs.safeParse(args);
  if (!parsed.success) return { ok: false, code: "BAD_OPS", reason: `参数无效：${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message ?? ""}` };
  if (parsed.data.ops.length === 0 && !parsed.data.macros?.length) return { ok: false, code: "BAD_OPS", reason: "ops 与 macros 不能同时为空" };
  return { ok: true, value: parsed.data };
}

export type MediaOpsFailure = {
  ok: false;
  code: string;
  reason: string;
  headVersionId?: string | null;
  project?: ReturnType<typeof mediaProjectSummary>;
};

/** Bounded view for bots (long transcripts are clipped; ids and times stay exact). */
export function mediaProjectSummary(p: MediaProjectV2, opts: { maxWords?: number } = {}) {
  const maxWords = opts.maxWords ?? 2000;
  return {
    title: p.title,
    fps: p.fps,
    aspectRatio: p.aspectRatio,
    scenes: p.scenes.map((s) => ({ id: s.id, title: s.title, durationSec: s.durationSec, narration: s.narration })),
    timeline: {
      settings: p.timeline.settings,
      assets: p.timeline.assets.map(({ id, kind, name, durationMs, hasAudio, hasVideo }) => ({ id, kind, name, durationMs, hasAudio, hasVideo })),
      tracks: p.timeline.tracks,
      clips: p.timeline.clips,
      cues: p.timeline.cues.slice(0, 500),
      cuts: p.timeline.cuts,
      transcripts: p.timeline.transcripts.map((t) => ({
        assetId: t.assetId,
        lang: t.lang,
        precision: t.precision,
        wordCount: t.words.length,
        words: t.words.slice(0, maxWords),
      })),
    },
  };
}

/**
 * AI timeline edit (write first, review after): strict base version, AI-safe ops only (no asset / transcript /
 * internal patch ops), macros expanded server-side, one atomic batch, validated project, canonical line hunks.
 */
export function applyMediaDocOps(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: MediaApplyOpsArgs,
  helpers: StoreHelpers | undefined,
  versioning: { currentHeadVersionId: string | null },
  ctx: {
    peaksFor?: (asset: MediaAsset) => MediaPeaks | null;
    /** server-generated asset ops (e.g. a synthesized dub) proposed together with the AI ops; never from a caller */
    trustedOps?: MediaOp[];
  } = {},
): { ok: true; review: ReviewDiffItem; project: MediaProjectV2 } | MediaOpsFailure {
  if (doc.kind !== "media") return { ok: false, code: "BAD_OPS", reason: `media_apply_ops 只适用于媒体工程（当前为 ${doc.kind}）` };
  const current = parseMediaContent(doc.content, doc.title).project;
  if (args.baseVersionId !== versioning.currentHeadVersionId) {
    return {
      ok: false,
      code: "DIFF_STALE",
      reason: `媒体工程已在版本 ${args.baseVersionId} 之后被修改（当前版本 ${versioning.currentHeadVersionId ?? "无"}）。请按返回的最新工程与 headVersionId 重新生成操作。`,
      headVersionId: versioning.currentHeadVersionId,
      project: mediaProjectSummary(current),
    };
  }
  if (args.ops.some(isInternalPatch)) return { ok: false, code: "BAD_OPS", reason: "_patch 是编辑器内部撤销格式，不接受外部调用" };
  const expanded = expandMediaMacros(current, (args.macros ?? []) as MediaMacro[], ctx);
  if (!expanded.ok) return { ok: false, code: expanded.code, reason: expanded.reason };
  let base = current;
  if (ctx.trustedOps?.length) {
    const seeded = applyMediaOps(current, ctx.trustedOps, { trusted: true });
    if (!seeded.ok) return { ok: false, code: seeded.code, reason: seeded.reason };
    base = seeded.project;
  }
  const applied = applyMediaOps(base, [...args.ops, ...expanded.ops]);
  if (!applied.ok) return { ok: false, code: applied.code, reason: `${applied.reason}${applied.opIndex !== undefined ? `（第 ${applied.opIndex + 1} 个操作）` : ""}` };
  const summary = args.summary?.trim() || `AI 剪辑《${doc.title}》（${args.ops.length + expanded.ops.length} 项操作）`;
  const review = recordMediaProposal(snap, doc, bot, threadId, current, applied.project, summary, helpers);
  if (!review) return { ok: false, code: "BAD_OPS", reason: "这些操作没有改变媒体工程" };
  return { ok: true, review, project: current };
}

/**
 * Propose, don't write: the AI result becomes a review next to the untouched formal project (one hunk per
 * timeline entity, media time anchors). Only the pre-AI checkpoint is taken now; the version that lands the
 * accepted hunks is created by `decideMediaReview`. A v1 storyboard is normalized to its (content-equivalent) v2
 * form first so the proposal's stale checks compare against stable entity ids.
 */
function recordMediaProposal(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  current: MediaProjectV2,
  next: MediaProjectV2,
  summary: string,
  helpers?: StoreHelpers,
): ReviewDiffItem | null {
  const id = makeId("rev");
  const proposal = buildMediaProposal(current, next, id);
  if (!proposal.hunks.length) return null;
  const baseVersionId = helpers?.vaultEnabled ? helpers.checkpointDoc(doc.id) : null;
  const canonical = serializeMediaProject(current);
  if (doc.content !== canonical) {
    doc.content = canonical; // format normalization only (same timeline): never the AI result
    doc.updatedAt = Date.now();
  }
  const review: ReviewDiffItem = {
    id,
    threadId,
    docId: doc.id,
    targetTitle: doc.title,
    kind: "doc",
    botId: bot.id,
    botName: bot.name,
    summary,
    additions: proposal.hunks.filter((h) => h.op !== "delete").length,
    deletions: proposal.hunks.filter((h) => h.op === "delete").length,
    beforeText: canonical,
    afterText: serializeMediaProject(next),
    status: "pending",
    hunks: proposal.hunks,
    mediaProposal: { refs: proposal.refs },
    ...(baseVersionId !== null ? { baseVersionId } : {}),
    createdAt: Date.now(),
  };
  snap.reviewDiffs.unshift(review);
  return review;
}

export type MediaDecisionResult =
  | { ok: true; review: ReviewDiffItem; doc: DocItem; changed: boolean }
  | { ok: false; code: string; message: string; status: number; hunkId?: string };

/**
 * Accept / reject hunks of an AI media proposal (null hunkIds = every pending hunk). Accept lands exactly those
 * entities onto the CURRENT formal project, atomically, stale-checked per entity and validated as a whole; reject
 * writes nothing. Runs inside one store transaction; the caller authorized `actorId` for write.
 */
export function decideMediaReview(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers | undefined,
  input: { reviewId: string; hunkIds: readonly string[] | null; decision: "accept" | "reject"; actorId: string; actorKind: "person" | "bot" },
): MediaDecisionResult {
  const review = snap.reviewDiffs.find((r) => r.id === input.reviewId);
  if (!review?.mediaProposal) return { ok: false, code: "REVIEW_NOT_FOUND", message: `Media proposal not found: ${input.reviewId}`, status: 404 };
  const doc = review.docId ? snap.docs.find((d) => d.id === review.docId) : undefined;
  if (!doc || doc.kind !== "media") return { ok: false, code: "DOC_NOT_FOUND", message: "媒体工程不存在", status: 404 };
  const hunks = review.hunks ?? [];
  const ids = input.hunkIds ? [...new Set(input.hunkIds)] : hunks.filter((h) => h.status === "pending").map((h) => h.id);
  const unknown = ids.find((id) => !hunks.some((h) => h.id === id));
  if (unknown) return { ok: false, code: "HUNK_NOT_FOUND", message: `Hunk not found: ${unknown}`, status: 404, hunkId: unknown };
  const pending = ids.filter((id) => hunks.find((h) => h.id === id)!.status === "pending");
  let changed = false;
  if (pending.length && input.decision === "accept") {
    const current = parseMediaContent(doc.content, doc.title).project;
    const out = decideMediaProposal(current, { hunks, refs: review.mediaProposal.refs }, pending, "accept");
    if (!out.ok) return { ok: false, code: out.code, message: out.reason, status: out.code === "HUNK_NOT_FOUND" ? 404 : 409, ...(out.hunkId ? { hunkId: out.hunkId } : {}) };
    doc.content = serializeMediaProject(out.project);
    doc.updatedAt = Date.now();
    changed = true;
    if (helpers?.vaultEnabled) helpers.setVersionMeta({ actorKind: input.actorKind, actorId: input.actorId, reviewId: review.id, force: true }, doc.id);
  }
  for (const h of hunks) if (pending.includes(h.id)) h.status = input.decision === "accept" ? "accepted" : "rejected";
  const left = hunks.filter((h) => h.status === "pending").length;
  const accepted = hunks.filter((h) => h.status === "accepted").length;
  const rejected = hunks.filter((h) => h.status === "rejected").length;
  // same summary as the vault's per-hunk review: pending until something is rejected
  review.status = left ? (rejected ? "partial" : "pending") : accepted === hunks.length ? "accepted" : rejected === hunks.length ? "reverted" : "partial";
  return { ok: true, review, doc, changed };
}

/** Bot-facing write-back contract for a media time-range / scene selection. */
export function renderMediaSelectionForBot(doc: DocItem, capsule: FileContextCapsule): string | null {
  const editor = capsule.editor;
  if (!editor || editor.editorKind !== "media" || editor.targetId !== doc.id) return null;
  const p = parseMediaContent(doc.content, doc.title).project;
  const head = capsule.serverHeadVersionId !== undefined ? capsule.serverHeadVersionId : editor.baseVersionId;
  const lines = [`[媒体选区 · media_apply_ops 写回]《${doc.title}》${editor.label ? ` ${editor.label}` : ""}`];
  if (head !== editor.baseVersionId) {
    lines.push(`注意：选区取自版本 ${editor.baseVersionId ?? "（无）"}，工程此后已变化（当前版本 ${head ?? "（无）"}）——需要时先 media_read_project。`);
  }
  const anchor = editor.anchor;
  if (anchor.kind === "media") {
    const { startMs, endMs } = anchor;
    const clips = p.timeline.clips.filter((c) => (!anchor.trackId || c.trackId === anchor.trackId || p.timeline.tracks.find((t) => t.id === anchor.trackId)?.kind === "subtitle") && c.startMs < endMs && c.startMs + (c.outMs - c.inMs) > startMs);
    lines.push(`时间段：${startMs}–${endMs}ms${anchor.trackId ? `（轨道 ${anchor.trackId}）` : ""}`);
    if (clips.length) lines.push(`片段：${clips.map((c) => `${c.id}[track=${c.trackId} asset=${c.assetId} start=${c.startMs} in=${c.inMs} out=${c.outMs}]`).join("; ")}`);
    const words: string[] = [];
    for (const c of clips) {
      const t = p.timeline.transcripts.find((x) => x.assetId === c.assetId);
      for (const w of t?.words ?? []) {
        const tl = c.startMs + (w.startMs - c.inMs);
        if (w.startMs >= c.inMs && w.endMs <= c.outMs && tl < endMs && tl >= startMs) words.push(`${w.id}:${w.text}@${w.startMs}-${w.endMs}`);
      }
    }
    if (words.length) lines.push("逐字稿（wordId:文字@素材内毫秒）：", words.join(" ").slice(0, EDITOR_CAPSULE_EXCERPT_MAX));
    const cues = p.timeline.cues.filter((c) => c.startMs < endMs && c.endMs > startMs);
    if (cues.length) lines.push(`字幕：${cues.map((c) => `${c.id}@${c.startMs}-${c.endMs}「${c.text}」`).join(" ").slice(0, 1500)}`);
  } else if (anchor.kind === "nodes") {
    const scenes = p.scenes.filter((s) => anchor.nodeIds.includes(s.id));
    lines.push(`分镜：${scenes.map((s) => `${s.id}「${s.title ?? ""}」${s.durationSec ?? ""}s`).join("; ")}`);
    for (const s of scenes) {
      const anim = s.animation ? normalizeSceneAnimation(s.animation) : null;
      lines.push(`分镜 ${s.id} 当前动画：${anim ? JSON.stringify(anim).slice(0, 3000) : "无"}`);
    }
    lines.push(
      '分镜动画写在 upsert_scene 的 scene.animation（纯数据，不会执行代码）：{ durationMs, background?: "#RRGGBB", layers: [{ id, kind: "text"|"rect"|"ellipse", text?, fill: "#RRGGBB", fontSize?, w?, h?, keyframes: [{ atMs, x, y, opacity?, scale?, rotate?, ease?: "linear"|"in"|"out" }] }] }；坐标为画面像素、图层中心对齐；animation: null 删除动画。编辑器预览与出片烧录使用同一模型。',
    );
  }
  lines.push(
    `写回请调用 media_apply_ops：docId="${doc.id}"，baseVersionId=${JSON.stringify(head)}，ops 可用 trim_clip / split_clip / move_clip / delete_clip / cut_ranges(按 wordId 删字即剪) / restore_cut / set_subtitle_cues / add_track(双语字幕一语一轨) / upsert_scene / link_scene_clip，macros 可用 auto_cut_silences / subtitles_from_transcript；修改以逐条审阅呈现给用户，可逐条接受或撤回。`,
  );
  return lines.join("\n");
}

export function mediaEdlSummary(p: MediaProjectV2) {
  const edl = computeEdl(p);
  return { durationMs: edl.durationMs, removedMs: edl.removed.reduce((n, r) => n + (r.endMs - r.startMs), 0), cueCount: edl.cues.length };
}
