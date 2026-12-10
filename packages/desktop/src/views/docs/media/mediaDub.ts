/**
 * Where an AI dub is aligned (sent to `/media/tts`, proposed as a pending review). The user's LATEST explicit pick
 * wins: a range dragged after a clip was selected targets that range, a clip picked after a range targets the
 * clip's scene (else its span). Without an order: the clip's scene, else the range, else the clip's span, else the
 * playhead.
 */
import { clipDurationMs, type MediaProjectV2 } from "@3pace/shared";
import { formatShort } from "./timelineGeometry.ts";

/** `clipId` (with its scene): the server places the dub on THAT clip — a scene can have several clips */
export type DubTarget = { sceneId: string; clipId: string; label: string } | { startMs: number; endMs?: number; label: string };

export function dubTarget(
  p: MediaProjectV2,
  sel: { selectedClipId: string | null; range: { startMs: number; endMs: number } | null; playheadMs: number; latest?: "clip" | "range" | null },
): DubTarget {
  const clip = sel.selectedClipId ? p.timeline.clips.find((c) => c.id === sel.selectedClipId) : undefined;
  const range = sel.range && sel.range.endMs > sel.range.startMs ? sel.range : null;
  const ofRange = (r: { startMs: number; endMs: number }): DubTarget => ({ startMs: Math.round(r.startMs), endMs: Math.round(r.endMs), label: `选区 ${formatShort(r.startMs)}–${formatShort(r.endMs)}` });
  if (range && sel.latest === "range") return ofRange(range);
  if (clip?.sceneId) return { sceneId: clip.sceneId, clipId: clip.id, label: `分镜 ${p.scenes.find((s) => s.id === clip.sceneId)?.title || clip.sceneId}` };
  if (range && (sel.latest !== "clip" || !clip)) return ofRange(range);
  if (clip) return { startMs: clip.startMs, endMs: clip.startMs + clipDurationMs(clip), label: `片段 ${formatShort(clip.startMs)}` };
  return { startMs: Math.round(sel.playheadMs), label: `播放头 ${formatShort(sel.playheadMs)}` };
}
