/**
 * Editor undo / redo over the shared op kernel: every user edit is a batch of ops; the stacks hold the inverse
 * batches (`_patch`) returned by applyMediaOps, so undo is exact and never re-derives state.
 */
import { applyMediaOps, type MediaOp, type MediaProjectV2 } from "@3pace/shared";

export interface MediaHistory {
  project: MediaProjectV2;
  past: MediaOp[][];
  future: MediaOp[][];
}

export type HistoryResult = { ok: true; history: MediaHistory } | { ok: false; reason: string };

const MAX_STEPS = 100;

export function createMediaHistory(project: MediaProjectV2): MediaHistory {
  return { project, past: [], future: [] };
}

/** A user edit (untrusted op set: assets / transcripts only arrive through the server routes). */
export function pushEdit(h: MediaHistory, ops: MediaOp[]): HistoryResult {
  if (ops.length === 0) return { ok: false, reason: "没有要应用的修改" };
  const r = applyMediaOps(h.project, ops);
  if (!r.ok) return { ok: false, reason: r.reason };
  return { ok: true, history: { project: r.project, past: [...h.past.slice(-(MAX_STEPS - 1)), r.inverse], future: [] } };
}

export function undoEdit(h: MediaHistory): HistoryResult {
  const inv = h.past[h.past.length - 1];
  if (!inv) return { ok: false, reason: "没有可撤销的操作" };
  const r = applyMediaOps(h.project, inv, { trusted: true });
  // the project changed underneath (e.g. an AI review hunk was rejected): drop the stale step
  if (!r.ok) return { ok: true, history: { ...h, past: h.past.slice(0, -1) } };
  return { ok: true, history: { project: r.project, past: h.past.slice(0, -1), future: [...h.future, r.inverse] } };
}

export function redoEdit(h: MediaHistory): HistoryResult {
  const fwd = h.future[h.future.length - 1];
  if (!fwd) return { ok: false, reason: "没有可重做的操作" };
  const r = applyMediaOps(h.project, fwd, { trusted: true });
  if (!r.ok) return { ok: true, history: { ...h, future: h.future.slice(0, -1) } };
  return { ok: true, history: { project: r.project, past: [...h.past, r.inverse], future: h.future.slice(0, -1) } };
}
