/** Descript-style editing: deleting transcript words = non-destructive cuts on the source asset. */
import { cutsForDeletedWords, type MediaOp, type MediaProjectV2 } from "@3pace/shared";

/** wordId → id of the cut that removes it (explicit word cuts, or any cut fully covering the word). */
export function wordCutState(p: MediaProjectV2, assetId: string): Map<string, string> {
  const out = new Map<string, string>();
  const tr = p.timeline.transcripts.find((t) => t.assetId === assetId);
  const cuts = p.timeline.cuts.filter((c) => c.assetId === assetId);
  if (!tr || cuts.length === 0) return out;
  for (const c of cuts) for (const id of c.wordIds ?? []) out.set(id, c.id);
  for (const w of tr.words) {
    if (out.has(w.id)) continue;
    const cover = cuts.find((c) => c.startMs <= w.startMs && c.endMs >= w.endMs);
    if (cover) out.set(w.id, cover.id);
  }
  return out;
}

export function deleteWordsOps(p: MediaProjectV2, assetId: string, wordIds: Iterable<string>): MediaOp[] {
  const tr = p.timeline.transcripts.find((t) => t.assetId === assetId);
  const asset = p.timeline.assets.find((a) => a.id === assetId);
  if (!tr || !asset) return [];
  const already = wordCutState(p, assetId);
  const ids = [...wordIds].filter((id) => !already.has(id));
  return cutsForDeletedWords(tr, ids)
    .map((r) => ({ ...r, endMs: Math.min(r.endMs, asset.durationMs) }))
    .filter((r) => r.endMs > r.startMs)
    .map((r) => ({ op: "cut_ranges" as const, assetId, reason: "text_delete" as const, ranges: [{ startMs: r.startMs, endMs: r.endMs }], wordIds: r.wordIds }));
}

export function restoreWordsOps(p: MediaProjectV2, assetId: string, wordIds: Iterable<string>): MediaOp[] {
  const state = wordCutState(p, assetId);
  const cutIds = new Set<string>();
  for (const id of wordIds) {
    const cut = state.get(id);
    if (cut) cutIds.add(cut);
  }
  return [...cutIds].map((cutId) => ({ op: "restore_cut" as const, cutId }));
}
