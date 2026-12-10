/**
 * Block-level three-way merge of markdown (base = last committed text, mine = editor, theirs = incoming bot /
 * remote content). A real diff3: each side is diffed against base into MANY independent hunks (Myers diff on
 * top-level blocks); hunks from the two sides only conflict when they overlap. Untouched blocks keep their bytes.
 *
 * Overlap rules (base block indices, [start, end)):
 *  - two replacements/deletions overlap when their ranges intersect (adjacent ranges do not);
 *  - an insertion at p conflicts with an insertion at the same p, or with a range strictly containing p;
 *  - an insertion at the start of the other side's range goes before it (and at its end, after it).
 * A conflict never loses content: the result carries `mineText`, `theirsText` and `bothText` (both versions of
 * every conflicting region, mine first) with all non-conflicting hunks merged in each.
 */
import type { MarkdownIt } from "markdown-it";
import { splitMarkdownBlocks, type MdBlockSplit } from "./blocks";
import { createDocMarkdownIt } from "./md";

let blockOnly: MarkdownIt | undefined;
/**
 * `splitMarkdownBlocks` with a block-only parser: same block rules (math blocks included) and pre-inline core rules, but no
 * inline / task-list pass — those never move a block boundary, and they were most of the cost on long documents.
 * Block `type` may say `bullet_list` for a task list either way; the merge only reads boundaries, `sep` and `src`.
 */
export function splitBlocksForMerge(text: string): MdBlockSplit {
  if (!blockOnly) {
    blockOnly = createDocMarkdownIt();
    // keep every core rule that runs BEFORE inline (normalize, block, strip_references, …): they shape the blocks
    const names = (blockOnly.core.ruler as unknown as { __rules__: Array<{ name: string }> }).__rules__.map((r) => r.name);
    const inline = names.indexOf("inline");
    blockOnly.core.ruler.enableOnly(inline < 0 ? names : names.slice(0, inline));
  }
  return splitMarkdownBlocks(text, blockOnly);
}

export interface MergeConflict {
  base: string;
  mine: string;
  theirs: string;
}

export type MergeResult =
  | { ok: true; text: string }
  | { ok: false; conflicts: MergeConflict[]; mineText: string; theirsText: string; bothText: string };

interface Units {
  leading: string;
  pieces: string[];
  keys: string[];
  trailing: string;
}

function units(text: string): Units {
  const split = splitBlocksForMerge(text);
  const pieces = split.blocks.map((b) => b.sep + b.src);
  return { leading: split.leading, pieces, keys: pieces.map(stripLeadingSep), trailing: split.trailing };
}

function stripLeadingSep(piece: string): string {
  return piece.replace(/^\s+/, "");
}

interface Hunk {
  /** base range */
  start: number;
  end: number;
  /** side range */
  sStart: number;
  sEnd: number;
}

/**
 * Equal-length replacements are block-for-block edits: split them so adjacent edited blocks stay independent
 * hunks (otherwise "edit block 1 + block 2" would collide with the other side's edit of block 1 alone).
 */
function splitAligned(hunks: Hunk[], a: readonly string[], b: readonly string[]): Hunk[] {
  const out: Hunk[] = [];
  for (const h of hunks) {
    const n = h.end - h.start;
    if (n > 1 && n === h.sEnd - h.sStart) {
      for (let i = 0; i < n; i += 1) {
        if (a[h.start + i] !== b[h.sStart + i]) out.push({ start: h.start + i, end: h.start + i + 1, sStart: h.sStart + i, sEnd: h.sStart + i + 1 });
      }
    } else out.push(h);
  }
  return out;
}

/** Myers diff, then aligned replacements split per block. */
export function diffHunks(a: readonly string[], b: readonly string[]): Hunk[] {
  return splitAligned(myersHunks(a, b), a, b);
}

/** Myers O((N+M)·D) diff → hunks of `a` (base) replaced by ranges of `b`. Falls back to one hunk when D is huge. */
function myersHunks(a: readonly string[], b: readonly string[]): Hunk[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;
  const N = a.length - pre - suf;
  const M = b.length - pre - suf;
  if (N === 0 && M === 0) return [];
  const whole: Hunk[] = [{ start: pre, end: pre + N, sStart: pre, sEnd: pre + M }];
  if (N === 0 || M === 0) return whole;
  const A = (i: number) => a[pre + i];
  const B = (j: number) => b[pre + j];
  const MAX = N + M;
  const off = MAX + 1;
  // bounded memory for the trace (~80 MB worst case); beyond that one coarse hunk is still correct, just less precise
  const dLimit = Math.max(16, Math.floor(20_000_000 / (2 * MAX + 2)));
  const v = new Int32Array(2 * MAX + 2);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= MAX && d <= dLimit; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < N && y < M && A(x) === B(y)) {
        x += 1;
        y += 1;
      }
      v[off + k] = x;
      if (x >= N && y >= M) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return whole;
  // backtrack → matched (x, y) pairs, ascending
  const matches: Array<[number, number]> = [];
  let x = N;
  let y = M;
  for (let d = found; d >= 0; d -= 1) {
    const tv = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && tv[off + k - 1]! < tv[off + k + 1]!) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : tv[off + prevK]!;
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      matches.push([x, y]);
    }
    x = prevX;
    y = prevY;
  }
  matches.reverse();
  const hunks: Hunk[] = [];
  let ai = 0;
  let bi = 0;
  for (const [ma, mb] of [...matches, [N, M] as [number, number]]) {
    if (ma > ai || mb > bi) hunks.push({ start: pre + ai, end: pre + ma, sStart: pre + bi, sEnd: pre + mb });
    ai = ma + 1;
    bi = mb + 1;
  }
  return hunks;
}

type Side = "mine" | "theirs";
interface SidedHunk extends Hunk {
  side: Side;
}
interface Cluster {
  start: number;
  end: number;
  hunks: SidedHunk[];
}

function overlaps(h: Hunk, c: { start: number; end: number }): boolean {
  const hEmpty = h.start === h.end;
  const cEmpty = c.start === c.end;
  if (hEmpty && cEmpty) return h.start === c.start;
  if (hEmpty) return c.start < h.start && h.start < c.end;
  if (cEmpty) return h.start < c.start && c.start < h.end;
  return h.start < c.end && c.start < h.end;
}

function clusterHunks(mine: Hunk[], theirs: Hunk[]): Cluster[] {
  const all: SidedHunk[] = [
    ...mine.map((h) => ({ ...h, side: "mine" as const })),
    ...theirs.map((h) => ({ ...h, side: "theirs" as const })),
  ].sort((p, q) => p.start - q.start || (p.end - p.start) - (q.end - q.start));
  const out: Cluster[] = [];
  for (const h of all) {
    const last = out.at(-1);
    if (last && overlaps(h, last)) {
      last.hunks.push(h);
      last.start = Math.min(last.start, h.start);
      last.end = Math.max(last.end, h.end);
    } else {
      out.push({ start: h.start, end: h.end, hunks: [h] });
    }
  }
  return out;
}

/** The pieces one side puts in place of base[c.start, c.end). */
function sideRegion(c: Cluster, side: Side, base: Units, sidePieces: readonly string[]): string[] {
  const hs = c.hunks.filter((h) => h.side === side).sort((p, q) => p.start - q.start);
  const out: string[] = [];
  let i = c.start;
  for (const h of hs) {
    out.push(...base.pieces.slice(i, h.start), ...sidePieces.slice(h.sStart, h.sEnd));
    i = h.end;
  }
  out.push(...base.pieces.slice(i, c.end));
  return out;
}

const keyOf = (pieces: readonly string[]) => pieces.map(stripLeadingSep).join("\n\n");

/** Re-normalise separators after splicing: the first block has none, later ones need a blank-line separator. */
function assemble(leading: string, pieces: readonly string[], trailing: string): string {
  const fixed = pieces.map((p, i) => {
    if (i === 0) return stripLeadingSep(p);
    return /^[ \t]*\n[ \t]*\n/.test(p) || /^\s*\n\s*\n/.test(p) ? p : `\n\n${stripLeadingSep(p)}`;
  });
  return leading + fixed.join("") + trailing;
}

function mergeFrame(base: string, mine: string, theirs: string): string | null {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  return null;
}

export function mergeMarkdownBlocks(base: string, mine: string, theirs: string): MergeResult {
  if (theirs === base || theirs === mine) return { ok: true, text: mine };
  if (mine === base) return { ok: true, text: theirs };
  const b = units(base);
  const m = units(mine);
  const t = units(theirs);
  const clusters = clusterHunks(diffHunks(b.keys, m.keys), diffHunks(b.keys, t.keys));

  const conflicts: MergeConflict[] = [];
  const merged: string[] = [];
  const mineOut: string[] = [];
  const theirsOut: string[] = [];
  const bothOut: string[] = [];
  const pushAll = (pieces: readonly string[]) => {
    merged.push(...pieces);
    mineOut.push(...pieces);
    theirsOut.push(...pieces);
    bothOut.push(...pieces);
  };
  let i = 0;
  for (const c of clusters) {
    pushAll(b.pieces.slice(i, c.start));
    i = c.end;
    const sides = new Set(c.hunks.map((h) => h.side));
    const mr = sides.has("mine") ? sideRegion(c, "mine", b, m.pieces) : null;
    const tr = sides.has("theirs") ? sideRegion(c, "theirs", b, t.pieces) : null;
    if (!mr || !tr || keyOf(mr) === keyOf(tr)) {
      pushAll((mr ?? tr)!);
      continue;
    }
    conflicts.push({ base: keyOf(b.pieces.slice(c.start, c.end)), mine: keyOf(mr), theirs: keyOf(tr) });
    mineOut.push(...mr);
    theirsOut.push(...tr);
    bothOut.push(...mr, ...tr);
  }
  pushAll(b.pieces.slice(i));

  const leading = mergeFrame(b.leading, m.leading, t.leading);
  const trailing = mergeFrame(b.trailing, m.trailing, t.trailing);
  if (leading === null) conflicts.push({ base: b.leading, mine: m.leading, theirs: t.leading });
  if (trailing === null) conflicts.push({ base: b.trailing, mine: m.trailing, theirs: t.trailing });

  if (conflicts.length === 0) return { ok: true, text: assemble(leading!, merged, trailing!) };
  return {
    ok: false,
    conflicts,
    mineText: assemble(leading ?? m.leading, mineOut, trailing ?? m.trailing),
    theirsText: assemble(leading ?? t.leading, theirsOut, trailing ?? t.trailing),
    bothText: assemble(leading ?? m.leading, bothOut, trailing ?? m.trailing),
  };
}
