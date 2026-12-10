/**
 * Time-range / storyboard selection → EditorSelectionCapsule (media anchor). The server re-derives the caller and
 * re-checks the doc ACL before a bot ever sees it; the excerpt only carries what the editor already shows.
 */
import { clipDurationMs, EDITOR_CAPSULE_EXCERPT_MAX, normalizeSceneAnimation, type DocItem, type MediaScene, type EditorSelectionCapsule, type MediaProjectV2 } from "@3pace/shared";
import { formatShort } from "./timelineGeometry.ts";
import { wordCutState } from "./transcriptOps.ts";

export type MediaSelection =
  | { kind: "range"; startMs: number; endMs: number; trackId?: string }
  | { kind: "scene"; sceneId: string }
  /** director storyboard selection: one or more scenes → `nodes` anchor (scene ids) */
  | { kind: "scenes"; sceneIds: string[] };

const CJK = /[　-鿿＀-￯]/;

function joinWords(words: string[]): string {
  let out = "";
  for (const w of words) {
    if (out && !(CJK.test(out.slice(-1)) || CJK.test(w[0] ?? ""))) out += " ";
    out += w;
  }
  return out;
}

function excerptFor(p: MediaProjectV2, startMs: number, endMs: number): string {
  const lines: string[] = [];
  for (const c of p.timeline.clips) {
    const end = c.startMs + clipDurationMs(c);
    if (end <= startMs || c.startMs >= endMs) continue;
    const tr = p.timeline.transcripts.find((t) => t.assetId === c.assetId);
    if (!tr) continue;
    const cut = wordCutState(p, c.assetId);
    const words = tr.words.filter((w) => {
      if (cut.has(w.id) || w.startMs < c.inMs || w.endMs > c.outMs) return false;
      const at = c.startMs + (w.startMs - c.inMs);
      return at >= startMs && at < endMs;
    });
    if (words.length) lines.push(joinWords(words.map((w) => w.text)));
  }
  for (const cue of p.timeline.cues) if (cue.endMs > startMs && cue.startMs < endMs) lines.push(`[字幕] ${cue.text}`);
  const sceneIds = new Set(p.timeline.clips.filter((c) => c.sceneId && c.startMs < endMs && c.startMs + clipDurationMs(c) > startMs).map((c) => c.sceneId!));
  for (const s of p.scenes) if (sceneIds.has(s.id)) lines.push(`[分镜] ${s.title ?? s.id}${s.narration ? `：${s.narration}` : ""}`);
  return lines.join("\n").slice(0, EDITOR_CAPSULE_EXCERPT_MAX);
}

/** One storyboard line for the capsule excerpt: title, duration, narration and the animation layers. */
export function sceneExcerpt(s: MediaScene): string {
  const anim = s.animation ? normalizeSceneAnimation(s.animation) : null;
  const layers = anim?.layers.map((l) => `${l.id}(${l.kind}${l.kind === "text" && l.text ? `「${l.text.slice(0, 40)}」` : ""}·${l.keyframes.length} 帧)`).join("，");
  return `[分镜 ${s.id}] ${s.title ?? ""}（${Number(s.durationSec) || 0}s）${s.narration ? `：${s.narration}` : ""}${anim ? ` · 动画 ${anim.layers.length} 层：${layers}` : " · 无动画"}`;
}

export function buildMediaCapsule(input: {
  doc: Pick<DocItem, "id" | "title">;
  headVersionId: string | null;
  project: MediaProjectV2;
  selection: MediaSelection;
}): EditorSelectionCapsule {
  const { doc, project: p, selection: sel } = input;
  if (sel.kind === "scenes") {
    const scenes = sel.sceneIds.map((id) => p.scenes.find((s) => s.id === id)).filter((s): s is MediaScene => Boolean(s));
    const label = scenes.length === 1 ? `分镜 ${p.scenes.indexOf(scenes[0]!) + 1} · ${scenes[0]!.title ?? scenes[0]!.id}` : `${scenes.length} 个分镜 · ${scenes.map((s) => s.title ?? s.id).join("、")}`;
    return {
      v: 1,
      editorKind: "media",
      targetId: doc.id,
      source: "doc",
      title: doc.title.slice(0, 300),
      baseVersionId: input.headVersionId,
      anchor: { kind: "nodes", nodeIds: scenes.map((s) => s.id) },
      excerpt: scenes.map(sceneExcerpt).join("\n").slice(0, EDITOR_CAPSULE_EXCERPT_MAX),
      label: label.slice(0, 200),
    };
  }
  let startMs: number;
  let endMs: number;
  let trackId: string | undefined;
  let label: string;
  let extra = "";
  if (sel.kind === "range") {
    startMs = Math.max(0, Math.round(Math.min(sel.startMs, sel.endMs)));
    endMs = Math.max(startMs + 1, Math.round(Math.max(sel.startMs, sel.endMs)));
    trackId = sel.trackId;
    label = `${formatShort(startMs)}–${formatShort(endMs)}`;
  } else {
    const idx = p.scenes.findIndex((s) => s.id === sel.sceneId);
    const scene = p.scenes[idx];
    const clips = p.timeline.clips.filter((c) => c.sceneId === sel.sceneId).sort((a, b) => a.startMs - b.startMs);
    if (clips.length) {
      startMs = clips[0]!.startMs;
      endMs = Math.max(...clips.map((c) => c.startMs + clipDurationMs(c)));
      trackId = clips[0]!.trackId;
    } else {
      // scene not on the timeline yet: its slot in the storyboard order
      startMs = Math.round(p.scenes.slice(0, Math.max(0, idx)).reduce((n, s) => n + (Number(s.durationSec) || 0), 0) * 1000);
      endMs = startMs + Math.max(1, Math.round((Number(scene?.durationSec) || 1) * 1000));
    }
    label = `分镜 ${idx + 1} · ${scene?.title ?? sel.sceneId}`.slice(0, 200);
    if (scene && !clips.length) extra = `[分镜] ${scene.title ?? scene.id}${scene.narration ? `：${scene.narration}` : ""}`;
  }
  const excerpt = [excerptFor(p, startMs, endMs), extra].filter(Boolean).join("\n").slice(0, EDITOR_CAPSULE_EXCERPT_MAX);
  return {
    v: 1,
    editorKind: "media",
    targetId: doc.id,
    source: "doc",
    title: doc.title.slice(0, 300),
    baseVersionId: input.headVersionId,
    anchor: { kind: "media", startMs, endMs, ...(trackId ? { trackId } : {}) },
    excerpt,
    label,
  };
}
