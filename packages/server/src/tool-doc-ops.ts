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
import type { StoreHelpers } from "./db.ts";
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

  helpers.saveReviewSheets(review.id, beforeSheets);
  snap.reviewDiffs.unshift(review);
  return review;
}

export function applyDocEdit(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  bot: Bot,
  threadId: string,
  args: Record<string, unknown>,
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

export function applyLocalRepoDiff(
  snap: AppBootstrapSnapshot,
  dataDir: string,
  bot: Bot,
  threadId: string,
  args: Record<string, unknown>,
): { ok: true; review: ReviewDiffItem } | { ok: false; reason: string } {
  const targetPath = path.resolve(String(args.filePath ?? path.join(dataDir, "sandbox/settlement-guard.ts")));
  const allowedRoots = [path.resolve(dataDir), ...snap.mountedFolders.map((f) => path.resolve(f.rootPath))];
  if (!allowedRoots.some((root) => targetPath === root || targetPath.startsWith(root + path.sep))) {
    return { ok: false, reason: "目标文件不在已挂载目录内" };
  }
  const beforeText = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, "utf8") : "";
  const afterText = String(args.afterText ?? beforeText);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, afterText, "utf8");
  const review: ReviewDiffItem = {
    id: makeId("rev"),
    threadId,
    docId: null,
    localFilePath: targetPath,
    targetTitle: path.basename(targetPath),
    kind: "code",
    botId: bot.id,
    botName: bot.name,
    summary: String(args.summary ?? `修改本地文件 ${path.basename(targetPath)}`),
    additions: afterText.split("\n").length,
    deletions: beforeText.split("\n").length,
    beforeText,
    afterText,
    status: "pending",
    createdAt: Date.now(),
  };
  snap.reviewDiffs.unshift(review);
  return { ok: true, review };
}
