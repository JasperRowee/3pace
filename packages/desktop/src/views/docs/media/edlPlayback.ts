/** Playback over the EDL (single source for preview and export): effective time ↔ source time ↔ uncut timeline. */
import type { MediaEdl } from "@3pace/shared";

export interface ActiveSegment {
  trackId: string;
  kind: "video" | "audio";
  muted: boolean;
  clipId: string;
  assetId: string;
  /** source position inside the asset */
  srcMs: number;
  /** effective time at which this segment ends */
  segEndMs: number;
  gainDb: number;
}

export function activeSegmentsAt(edl: MediaEdl, effMs: number): ActiveSegment[] {
  const out: ActiveSegment[] = [];
  for (const t of edl.tracks) {
    for (const s of t.segments) {
      const len = s.srcEndMs - s.srcStartMs;
      if (effMs >= s.startMs && effMs < s.startMs + len) {
        out.push({ trackId: t.trackId, kind: t.kind, muted: t.muted, clipId: s.clipId, assetId: s.assetId, srcMs: s.srcStartMs + (effMs - s.startMs), segEndMs: s.startMs + len, gainDb: s.gainDb });
        break;
      }
    }
  }
  return out;
}

/** Effective (cut) time → position on the uncut timeline the editor draws. */
export function unmapTimelineMs(edl: Pick<MediaEdl, "removed">, effMs: number): number {
  let uncut = effMs;
  for (const r of edl.removed) {
    if (r.startMs <= uncut) uncut += r.endMs - r.startMs;
    else break;
  }
  return uncut;
}
