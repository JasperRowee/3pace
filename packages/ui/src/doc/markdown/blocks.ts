/**
 * Top-level markdown blocks + deterministic block ids (no ids are stored in the document).
 *
 *   text === leading + blocks[0].src + blocks[1].sep + blocks[1].src + … + trailing
 *
 * `blk_<fnv1a(normalised block source)>` with `_<n>` for the n-th duplicate. The server
 * (packages/server/src/tool-doc-ops.ts) carries a byte-identical copy of `splitMarkdownBlocks` /
 * `blockIdsForBlocks`; blocks-contract.doc-editor.test.ts asserts both agree.
 */
import type { MarkdownIt, Token } from "markdown-it";
import { docMarkdownIt } from "./md";

export interface MdTopBlock {
  /** markdown-it token type of the opening token, minus `_open` (paragraph, heading, fence, math_block …) */
  type: string;
  /** [startLine, endLine) — 0-based, endLine exclusive */
  startLine: number;
  endLine: number;
  /** UTF-16 offsets of `src` in the text */
  from: number;
  to: number;
  src: string;
  /** text between the previous block and this one ("" for the first block — see `leading`) */
  sep: string;
}

export interface MdBlockSplit {
  leading: string;
  blocks: MdTopBlock[];
  trailing: string;
  /** top-level token groups, aligned with `blocks` */
  groups: Token[][];
}

export function topLevelTokenGroups(tokens: Token[]): Token[][] {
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

export function splitMarkdownBlocks(text: string, md: MarkdownIt = docMarkdownIt()): MdBlockSplit {
  const tokens = md.parse(text, {});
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

  const blocks: MdTopBlock[] = [];
  const groups: Token[][] = [];
  let prevTo = 0;
  let prevEndLine = 0;
  for (const group of topLevelTokenGroups(tokens)) {
    const map = group[0]!.map;
    if (!map) continue;
    const startLine = Math.max(map[0], prevEndLine);
    const endLine = Math.max(map[1], startLine + 1);
    let from = lineStart[startLine] ?? text.length;
    let to = lineEndOffset(endLine);
    // trailing blank lines inside a block's line range belong to the separator, not the block
    while (to > from && (text[to - 1] === "\n" || text[to - 1] === "\r")) to -= 1;
    if (to < from) to = from;
    if (from < prevTo) from = prevTo;
    // the task-list core rule renames bullet lists; block types stay markdown-it block names (server parity)
    const type = group[0]!.type.replace(/_open$/, "").replace(/^task_list$/, "bullet_list");
    blocks.push({
      type,
      startLine,
      endLine,
      from,
      to,
      src: text.slice(from, to),
      sep: blocks.length === 0 ? "" : text.slice(prevTo, from),
    });
    groups.push(group);
    prevTo = to;
    prevEndLine = endLine;
  }
  if (blocks.length === 0) return { leading: text, blocks, trailing: "", groups };
  return { leading: text.slice(0, blocks[0]!.from), blocks, trailing: text.slice(prevTo), groups };
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function normaliseBlockSource(src: string): string {
  return src
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

export function blockIdsForBlocks(blocks: Array<Pick<MdTopBlock, "src">>): string[] {
  const seen = new Map<string, number>();
  return blocks.map((b) => {
    const base = `blk_${fnv1a(normaliseBlockSource(b.src)).toString(36)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

export function blockIdsForMarkdown(text: string): string[] {
  return blockIdsForBlocks(splitMarkdownBlocks(text).blocks);
}
