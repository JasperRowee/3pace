/**
 * Pure diff helpers for the unified AI Diff protocol (no external dependency).
 */
import type { SheetTab } from "../models.ts";
import { cellRangeLabel, type InlineDiffHunk } from "./contracts.ts";

type Op = { t: "eq" | "del" | "ins"; line: string };

/** Normalizes CRLF/CR to LF and splits into lines (a trailing newline yields a final empty line). */
export function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/** Myers O(ND) shortest edit script over lines. */
function myers(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max;
  let v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  outer: for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) {
        x = v[offset + k + 1]!;
      } else {
        x = v[offset + k - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(next);
        v = next;
        break outer;
      }
    }
    v = next;
  }
  // Backtrack: trace[d] holds V before step d; trace[d+1] after step d.
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 2; d >= 0; d -= 1) {
    const vPrev = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && vPrev[offset + k - 1]! < vPrev[offset + k + 1]!)) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = d === 0 ? 0 : vPrev[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY && x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
      ops.push({ t: "eq", line: a[x - 1]! });
      x -= 1;
      y -= 1;
    }
    if (d === 0) break;
    if (x === prevX) {
      ops.push({ t: "ins", line: b[y - 1]! });
      y -= 1;
    } else {
      ops.push({ t: "del", line: a[x - 1]! });
      x -= 1;
    }
  }
  while (x > 0 && y > 0) {
    ops.push({ t: "eq", line: a[x - 1]! });
    x -= 1;
    y -= 1;
  }
  while (x > 0) {
    ops.push({ t: "del", line: a[x - 1]! });
    x -= 1;
  }
  while (y > 0) {
    ops.push({ t: "ins", line: b[y - 1]! });
    y -= 1;
  }
  return ops.reverse();
}

function lineOffsets(lines: string[]): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const line of lines) {
    offsets.push(acc);
    acc += line.length + 1;
  }
  offsets.push(acc);
  return offsets;
}

/** Line-level diff merged into zero-context hunks; anchors point into `after`. */
export function diffLines(before: string, after: string, reviewId = "diff"): InlineDiffHunk[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = myers(a, b);
  const offsets = lineOffsets(b);
  const afterNormalizedLength = b.join("\n").length;
  const hunks: InlineDiffHunk[] = [];
  let oldIdx = 0;
  let newIdx = 0;
  let i = 0;
  while (i < ops.length) {
    const op = ops[i]!;
    if (op.t === "eq") {
      oldIdx += 1;
      newIdx += 1;
      i += 1;
      continue;
    }
    const oldStartIdx = oldIdx;
    const newStartIdx = newIdx;
    const removed: string[] = [];
    const added: string[] = [];
    while (i < ops.length && ops[i]!.t !== "eq") {
      const cur = ops[i]!;
      if (cur.t === "del") {
        removed.push(cur.line);
        oldIdx += 1;
      } else {
        added.push(cur.line);
        newIdx += 1;
      }
      i += 1;
    }
    const index = hunks.length;
    const from = Math.min(offsets[newStartIdx] ?? afterNormalizedLength, afterNormalizedLength);
    const to = added.length
      ? Math.min(offsets[newStartIdx + added.length - 1]! + added[added.length - 1]!.length, afterNormalizedLength)
      : from;
    hunks.push({
      id: `${reviewId}:${index}`,
      index,
      anchor: {
        kind: "text",
        from,
        to,
        lineStart: newStartIdx + 1,
        lineEnd: added.length ? newStartIdx + added.length : newStartIdx + 1,
      },
      op: removed.length && added.length ? "replace" : added.length ? "insert" : "delete",
      before: removed.join("\n"),
      after: added.join("\n"),
      oldStart: oldStartIdx + 1,
      oldLines: removed.length,
      newStart: newStartIdx + 1,
      newLines: added.length,
      status: "pending",
    });
  }
  return hunks;
}

/**
 * Reverse-applies the rejected hunks onto `after` (the text the hunks were computed against).
 * Hunks not listed in `rejectIds` are kept as-is.
 */
export function applyHunkDecisions(after: string, hunks: InlineDiffHunk[], rejectIds: Iterable<string>): string {
  const reject = new Set(rejectIds);
  const lines = splitLines(after);
  const targets = hunks
    .filter((h) => reject.has(h.id) && h.anchor.kind === "text")
    .sort((x, y) => y.newStart - x.newStart);
  for (const h of targets) {
    const restored = h.oldLines > 0 ? splitLines(h.before) : [];
    lines.splice(h.newStart - 1, h.newLines, ...restored);
  }
  return lines.join("\n");
}

/** Cell-level diff for sheets; one hunk per changed cell. */
export function diffSheetCells(before: SheetTab[], after: SheetTab[], reviewId = "diff"): InlineDiffHunk[] {
  const hunks: InlineDiffHunk[] = [];
  const beforeById = new Map(before.map((t) => [t.id, t]));
  for (const tab of after) {
    const prev = beforeById.get(tab.id);
    const rowCount = Math.max(tab.rows.length, prev?.rows.length ?? 0);
    for (let r = 0; r < rowCount; r += 1) {
      const nextRow = tab.rows[r] ?? [];
      const prevRow = prev?.rows[r] ?? [];
      const colCount = Math.max(nextRow.length, prevRow.length);
      for (let c = 0; c < colCount; c += 1) {
        const was = prevRow[c]?.raw ?? "";
        const now = nextRow[c]?.raw ?? "";
        if (was === now) continue;
        const index = hunks.length;
        hunks.push({
          id: `${reviewId}:${index}`,
          index,
          anchor: { kind: "cells", sheetId: tab.id, range: cellRangeLabel(r, c) },
          op: !was ? "insert" : !now ? "delete" : "replace",
          before: was,
          after: now,
          oldStart: 0,
          oldLines: 0,
          newStart: 0,
          newLines: 0,
          status: "pending",
        });
      }
    }
  }
  return hunks;
}

interface EntityPiece {
  oldIdx: number;
  oldLines: string[];
  newIdx: number;
  newLines: string[];
}

/**
 * Splits zero-context line hunks so each touches exactly one entity line, given one entity key per line of both
 * texts (null = structural line). Hunks with structural lines, duplicate keys or entities reordered inside the hunk
 * stay whole (correct, just coarser). Output keeps `applyHunkDecisions` semantics: any subset can be rejected.
 */
export function splitHunksByEntityKeys(
  hunks: InlineDiffHunk[],
  beforeKeys: ReadonlyArray<string | null>,
  afterKeys: ReadonlyArray<string | null>,
  afterText: string,
  reviewId: string,
  opts: {
    /** merge two adjacent (contiguous on both sides) pieces into one hunk when they depend on each other */
    join?: (prev: { oldLines: readonly string[]; newLines: readonly string[] }, next: { oldLines: readonly string[]; newLines: readonly string[] }) => boolean;
  } = {},
): InlineDiffHunk[] {
  const afterLines = splitLines(afterText);
  const offsets = lineOffsets(afterLines);
  const total = afterLines.join("\n").length;
  const pieces: EntityPiece[] = [];
  for (const h of hunks) {
    const B = h.oldLines > 0 ? splitLines(h.before) : [];
    const A = h.newLines > 0 ? splitLines(h.after) : [];
    const o0 = h.oldStart - 1;
    const n0 = h.newStart - 1;
    const kb = B.map((_, i) => beforeKeys[o0 + i] ?? null);
    const ka = A.map((_, j) => afterKeys[n0 + j] ?? null);
    const whole: EntityPiece = { oldIdx: o0, oldLines: B, newIdx: n0, newLines: A };
    const inA = new Set(ka);
    const inB = new Set(kb);
    if (h.anchor.kind !== "text" || inA.has(null) || inB.has(null) || inA.size !== ka.length || inB.size !== kb.length) {
      pieces.push(whole);
      continue;
    }
    const local: EntityPiece[] = [];
    let i = 0;
    let j = 0;
    let ok = true;
    while (i < B.length || j < A.length) {
      const bk = i < B.length ? kb[i]! : null;
      const ak = j < A.length ? ka[j]! : null;
      if (bk !== null && bk === ak) {
        local.push({ oldIdx: o0 + i, oldLines: [B[i]!], newIdx: n0 + j, newLines: [A[j]!] });
        i++;
        j++;
      } else if (bk !== null && !inA.has(bk)) {
        local.push({ oldIdx: o0 + i, oldLines: [B[i]!], newIdx: n0 + j, newLines: [] });
        i++;
      } else if (ak !== null && !inB.has(ak)) {
        local.push({ oldIdx: o0 + i, oldLines: [], newIdx: n0 + j, newLines: [A[j]!] });
        j++;
      } else {
        ok = false;
        break;
      }
    }
    pieces.push(...(ok ? local : [whole]));
  }
  // same start: a replacing piece must be reverted before an insertion-only one at that spot (stable sort)
  pieces.sort((x, y) => x.newIdx - y.newIdx || y.newLines.length - x.newLines.length);
  const joined: EntityPiece[] = [];
  for (const p of pieces) {
    const prev = joined[joined.length - 1];
    if (opts.join && prev && prev.oldIdx + prev.oldLines.length === p.oldIdx && prev.newIdx + prev.newLines.length === p.newIdx && opts.join(prev, p)) {
      joined[joined.length - 1] = { oldIdx: prev.oldIdx, oldLines: [...prev.oldLines, ...p.oldLines], newIdx: prev.newIdx, newLines: [...prev.newLines, ...p.newLines] };
    } else joined.push(p);
  }
  return joined.map((p, index) => {
    const from = Math.min(offsets[p.newIdx] ?? total, total);
    const to = p.newLines.length ? Math.min(offsets[p.newIdx + p.newLines.length - 1]! + p.newLines[p.newLines.length - 1]!.length, total) : from;
    return {
      id: `${reviewId}:${index}`,
      index,
      anchor: { kind: "text", from, to, lineStart: p.newIdx + 1, lineEnd: p.newLines.length ? p.newIdx + p.newLines.length : p.newIdx + 1 },
      op: p.oldLines.length && p.newLines.length ? "replace" : p.newLines.length ? "insert" : "delete",
      before: p.oldLines.join("\n"),
      after: p.newLines.join("\n"),
      oldStart: p.oldIdx + 1,
      oldLines: p.oldLines.length,
      newStart: p.newIdx + 1,
      newLines: p.newLines.length,
      status: "pending",
    } satisfies InlineDiffHunk;
  });
}
