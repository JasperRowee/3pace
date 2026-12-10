/**
 * Track 8 · AI media proposals ("propose first, land on accept").
 *
 * An AI timeline edit never touches the formal project (`doc.content`, the source of playback and export). It is
 * stored as a review whose hunks are one timeline entity each (asset / track / clip / cue / cut / transcript, plus
 * one "project" hunk for storyboard-level fields), anchored by time on its track. Accepting hunks applies exactly
 * those entities onto the CURRENT formal project — an entity the user changed since the proposal is stale and is
 * never overwritten — and the result must validate (no dangling references). Rejecting changes nothing.
 */
import type { InlineDiffHunk, SelectionAnchor } from "./contracts.ts";
import { validateMediaProject, type MediaProjectV2 } from "./media.ts";

export type MediaEntityColl = "assets" | "tracks" | "clips" | "cues" | "cuts" | "transcripts" | "project";
export interface MediaEntityRef {
  coll: MediaEntityColl;
  id: string;
}
export interface MediaProposal {
  hunks: InlineDiffHunk[];
  /** hunk id → the entity it changes */
  refs: Record<string, MediaEntityRef>;
}

const COLLS: Exclude<MediaEntityColl, "project">[] = ["assets", "tracks", "clips", "cues", "cuts", "transcripts"];

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) if (o[k] !== undefined) out[k] = sortKeys(o[k]);
    return out;
  }
  return v;
}
const stable = (v: unknown) => JSON.stringify(sortKeys(v));

function keyOf(coll: MediaEntityColl, e: Record<string, unknown>): string {
  return coll === "transcripts" ? String(e.assetId) : String(e.id);
}

/** Storyboard-level part of the project (everything except the timeline entity collections). */
function projectPart(p: MediaProjectV2): Record<string, unknown> {
  const { timeline, ...rest } = p;
  return { ...rest, timeline: { settings: timeline.settings } };
}

function entitiesOf(p: MediaProjectV2): Map<string, { ref: MediaEntityRef; json: string; value: Record<string, unknown> }> {
  const out = new Map<string, { ref: MediaEntityRef; json: string; value: Record<string, unknown> }>();
  for (const coll of COLLS) {
    for (const e of p.timeline[coll] as unknown as Array<Record<string, unknown>>) {
      const id = keyOf(coll, e);
      out.set(`${coll}:${id}`, { ref: { coll, id }, json: stable(e), value: e });
    }
  }
  const pp = projectPart(p);
  out.set("project:project", { ref: { coll: "project", id: "project" }, json: stable(pp), value: pp });
  return out;
}

function anchorOf(ref: MediaEntityRef, e: Record<string, unknown> | undefined, p: MediaProjectV2): SelectionAnchor {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (e && ref.coll === "clips") {
    const s = n(e.startMs);
    return { kind: "media", trackId: String(e.trackId), startMs: s, endMs: s + n(e.outMs) - n(e.inMs) };
  }
  if (e && ref.coll === "cues") return { kind: "media", trackId: String(e.trackId), startMs: n(e.startMs), endMs: n(e.endMs) };
  if (e && ref.coll === "cuts") {
    // asset-relative cut → the timeline range of the clip that shows it
    const s = n(e.startMs);
    const en = n(e.endMs);
    const clip = p.timeline.clips.find((c) => c.assetId === e.assetId && s < c.outMs && en > c.inMs);
    if (!clip) return { kind: "media", startMs: s, endMs: en };
    return { kind: "media", trackId: clip.trackId, startMs: clip.startMs + Math.max(0, s - clip.inMs), endMs: clip.startMs + Math.min(clip.outMs, en) - clip.inMs };
  }
  if (ref.coll === "tracks") return { kind: "media", trackId: ref.id, startMs: 0, endMs: 0 };
  return { kind: "media", startMs: 0, endMs: 0 };
}

/** Entity-level difference between the formal project and the AI result. */
export function buildMediaProposal(before: MediaProjectV2, after: MediaProjectV2, reviewId: string): MediaProposal {
  const B = entitiesOf(before);
  const A = entitiesOf(after);
  const keys = [...new Set([...B.keys(), ...A.keys()])];
  const hunks: InlineDiffHunk[] = [];
  const refs: Record<string, MediaEntityRef> = {};
  for (const k of keys) {
    const b = B.get(k);
    const a = A.get(k);
    if (b && a && b.json === a.json) continue;
    const ref = (a ?? b)!.ref;
    const index = hunks.length;
    const id = `${reviewId}:${index}`;
    hunks.push({
      id,
      index,
      anchor: anchorOf(ref, (a ?? b)!.value, a ? after : before),
      op: !b ? "insert" : !a ? "delete" : "replace",
      before: b?.json ?? "",
      after: a?.json ?? "",
      oldStart: 0,
      oldLines: 0,
      newStart: 0,
      newLines: 0,
      status: "pending",
    });
    refs[id] = ref;
  }
  return { hunks, refs };
}

export type MediaProposalDecision =
  | { ok: true; project: MediaProjectV2 }
  | { ok: false; code: "DIFF_STALE" | "HUNK_NOT_FOUND"; reason: string; hunkId?: string };

/**
 * Decide hunks of a proposal against the CURRENT formal project. `reject` never changes the project; `accept` lands
 * the listed entities atomically (all or nothing).
 */
export function decideMediaProposal(current: MediaProjectV2, proposal: MediaProposal, hunkIds: readonly string[], decision: "accept" | "reject"): MediaProposalDecision {
  const hunks = hunkIds.map((id) => proposal.hunks.find((h) => h.id === id));
  const missing = hunkIds.find((_, i) => !hunks[i] || !proposal.refs[hunkIds[i]!]);
  if (missing !== undefined) return { ok: false, code: "HUNK_NOT_FOUND", reason: `hunk 不属于该提案：${missing}`, hunkId: missing };
  if (decision === "reject") return { ok: true, project: current };
  const next = structuredClone(current);
  const now = entitiesOf(current);
  for (const h of hunks as InlineDiffHunk[]) {
    const ref = proposal.refs[h.id]!;
    const cur = now.get(`${ref.coll}:${ref.id}`);
    if ((cur?.json ?? "") !== h.before) {
      return { ok: false, code: "DIFF_STALE", reason: `「${ref.coll}:${ref.id}」在 AI 提案之后已被修改，这一处不能再落地（请拒绝后重新生成）`, hunkId: h.id };
    }
    const value = h.after ? (JSON.parse(h.after) as Record<string, unknown>) : null;
    if (ref.coll === "project") {
      if (!value) continue;
      const { timeline: tl, ...rest } = value as { timeline?: { settings?: MediaProjectV2["timeline"]["settings"] } } & Record<string, unknown>;
      Object.assign(next, rest);
      if (tl?.settings) next.timeline.settings = tl.settings;
      continue;
    }
    const list = next.timeline[ref.coll] as unknown as Array<Record<string, unknown>>;
    const at = list.findIndex((e) => keyOf(ref.coll, e) === ref.id);
    if (value && at >= 0) list[at] = value;
    else if (value) list.push(value);
    else if (at >= 0) list.splice(at, 1);
  }
  const v = validateMediaProject(next);
  if (!v.ok) {
    return { ok: false, code: "DIFF_STALE", reason: `单独落地这几处会让工程出现失效引用（${v.reason}）。请连同它依赖的改动（如新轨道、素材）一起接受。` };
  }
  return { ok: true, project: next };
}
