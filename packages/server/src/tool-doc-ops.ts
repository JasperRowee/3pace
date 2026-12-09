import fs from "node:fs";
import path from "node:path";
import type {
  AppBootstrapSnapshot,
  BoardNode,
  Bot,
  CellAlign,
  CellFormat,
  DocItem,
  ReviewDiffItem,
  SlidePage,
} from "@3pace/shared";
import { diffLines, diffSheetCells } from "@3pace/shared";
import type { StoreHelpers } from "./db.ts";
import { PROTECTED_APP_BUNDLE_ERROR, isProtectedAppBundlePath } from "./fs-ops.ts";
import { LEGACY_WORKBENCH_BLOCKED, LEGACY_WORKBENCH_HINT, isLegacyWorkbenchPath } from "./legacy-paths.ts";
import { makeId } from "./permissions.ts";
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
  const beforeText = doc.content;
  const nextContent = typeof args.append === "string" ? `${doc.content}\n${args.append}` : String(args.content ?? doc.content);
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
    summary: String(args.summary ?? `更新文档《${doc.title}》`),
    additions: nextContent.split("\n").length,
    deletions: beforeText.split("\n").length,
    beforeText,
    afterText: nextContent,
    status: "pending",
    createdAt: Date.now(),
  };
  review.hunks = diffLines(beforeText, nextContent, review.id);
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
