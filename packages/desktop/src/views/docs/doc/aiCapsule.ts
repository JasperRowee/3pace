/**
 * Selection → Track 0 EditorSelectionCapsule. The anchor addresses the *serialized markdown* (the stored
 * `DocItem.content`), widened to whole top-level blocks — the granularity bots edit at via doc_apply_ops and the
 * granularity of Track 0 line hunks. The label carries the block ids so a bot can target them directly.
 */
import type { Editor } from "@tiptap/core";
import { EDITOR_CAPSULE_EXCERPT_MAX, type DocItem, type EditorSelectionCapsule } from "@3pace/shared";
import { blockIdsForBlocks, splitMarkdownBlocks } from "@3pace/ui/doc";
import { serializeWithSpans, type BlockSpan, type MdFrame } from "@3pace/ui/doc";

export interface CapsuleContext {
  doc: Pick<DocItem, "id" | "title">;
  baseVersionId: string | null;
  frame: MdFrame;
}

export interface SelectionCapsuleResult extends EditorSelectionCapsule {
  blockIds: string[];
}

function lineLabel(a: number, b: number) {
  return a === b ? `L${a}` : `L${a}-${b}`;
}

/** Spans covered by [from, to]; an empty selection covers the block holding the caret. */
function coveredSpans(spans: BlockSpan[], from: number, to: number): BlockSpan[] {
  return spans.filter((s) => {
    const start = s.pos;
    const end = s.pos + s.node.nodeSize;
    return from === to ? from >= start && from <= end : start < to && end > from;
  });
}

export function buildSelectionCapsule(
  editor: Editor,
  ctx: CapsuleContext,
  opts: { wholeBlockAtCaret?: boolean } = {},
): SelectionCapsuleResult | null {
  const { from, to, empty } = editor.state.selection;
  if (empty && !opts.wholeBlockAtCaret) return null;
  const { text, spans } = serializeWithSpans(editor.state.doc, ctx.frame);
  const covered = coveredSpans(spans, from, to).filter((s) => s.to > s.from);
  if (covered.length === 0) return null;
  const first = covered[0]!;
  const last = covered[covered.length - 1]!;
  const split = splitMarkdownBlocks(text);
  const ids = blockIdsForBlocks(split.blocks);
  const blockIds = split.blocks.flatMap((b, i) => (b.from < last.to && b.to > first.from ? [ids[i]!] : []));
  const excerpt = text.slice(first.from, last.to).slice(0, EDITOR_CAPSULE_EXCERPT_MAX);
  const lines = lineLabel(first.startLine, last.endLine);
  return {
    v: 1,
    editorKind: "doc",
    targetId: ctx.doc.id,
    source: "doc",
    title: ctx.doc.title,
    baseVersionId: ctx.baseVersionId,
    anchor: { kind: "text", from: first.from, to: last.to, lineStart: first.startLine, lineEnd: last.endLine },
    excerpt,
    // human label only; block ids + base version travel structurally (contextCapsule.editor)
    label: blockIds.length > 1 ? `${lines} · ${blockIds.length} 块` : lines,
    blockIds,
  };
}

export type DocAiAction = "continue" | "rewrite" | "expand" | "table";

export const DOC_AI_ACTIONS: Record<DocAiAction, { label: string; verb: string; op: "insert_after" | "replace" }> = {
  continue: { label: "AI 续写", verb: "续写", op: "insert_after" },
  rewrite: { label: "AI 改写", verb: "改写", op: "replace" },
  expand: { label: "AI 扩写", verb: "扩写", op: "replace" },
  table: { label: "AI 转表格", verb: "整理为 Markdown 表格", op: "replace" },
};

/**
 * Visible prompt for the doc AI thread. Neither the write-back contract (docId, base version, block ids) nor the
 * selected text is in the message: both travel in the structured capsule, and the server puts the selected blocks
 * into the bot turn only after the readers and the bot pass the read check (authorizeCapsuleRead).
 */
export function buildDocAiPrompt(action: DocAiAction, cap: SelectionCapsuleResult): string {
  const a = DOC_AI_ACTIONS[action];
  const how = a.op === "insert_after" ? "在选区之后续写" : `${a.verb}选区内容并替换原块`;
  return `【文档 AI · ${a.verb}】请${a.verb}《${cap.title}》中 ${cap.label} 的内容（${how}，用 doc_apply_ops 写回，改动会逐块交给我审阅）。选区内容见附带的文档选区。`;
}
