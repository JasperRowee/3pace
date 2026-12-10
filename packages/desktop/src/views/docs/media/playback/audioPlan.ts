/** Audio scheduling on the AudioContext from the shared EDL (the same EDL the exporter mixes). */
import type { MediaEdl } from "@3pace/shared";

export interface AudioPlayItem {
  trackId: string;
  assetId: string;
  /** AudioContext time at which the source starts */
  whenSec: number;
  /** offset inside the asset */
  offsetSec: number;
  durationSec: number;
  /** linear gain (clip gain in dB → amplitude) */
  gain: number;
}

/** Every audible segment that is still ahead of (or under) the playhead `fromMs`, started at `startAtSec`. */
export function planAudioPlayback(edl: Pick<MediaEdl, "tracks">, hasAudio: (assetId: string) => boolean, fromMs: number, startAtSec: number): AudioPlayItem[] {
  const out: AudioPlayItem[] = [];
  for (const t of edl.tracks) {
    if (t.muted) continue;
    for (const s of t.segments) {
      if (!hasAudio(s.assetId)) continue;
      const len = s.srcEndMs - s.srcStartMs;
      const end = s.startMs + len;
      if (end <= fromMs || len <= 0) continue;
      const skip = Math.max(0, fromMs - s.startMs);
      out.push({
        trackId: t.trackId,
        assetId: s.assetId,
        whenSec: startAtSec + Math.max(0, s.startMs - fromMs) / 1000,
        offsetSec: (s.srcStartMs + skip) / 1000,
        durationSec: (len - skip) / 1000,
        gain: Math.pow(10, s.gainDb / 20),
      });
    }
  }
  return out;
}
