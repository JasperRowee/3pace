/**
 * Track 8 · media timeline operations — ONE pure implementation for the client undo stack and the server
 * `media_apply_ops` tool. A batch is atomic: every op compiles to primitive entity changes; if any op (or the final
 * validation) fails nothing changes and the failing op is named. The returned `inverse` is a primitive patch that
 * restores the exact input project.
 */
import { normalizeSceneAnimation } from "./media-animation.ts";
import { z } from "zod";
import {
  MEDIA_LIMITS,
  clipDurationMs,
  detectSilences,
  subtitlesFromTranscript,
  newMediaId,
  validateMediaProject,
  type MediaAsset,
  type MediaClip,
  type MediaCue,
  type MediaCut,
  type MediaErrorCode,
  type MediaProjectV2,
  type MediaScene,
  type MediaTrack,
  type MediaTranscript,
} from "./media.ts";

const ms = z.number().finite().min(0).max(MEDIA_LIMITS.durationMaxMs);
const mid = z.string().min(3).max(80);
const range = z.object({ startMs: ms, endMs: ms });

type Coll = "assets" | "tracks" | "clips" | "cues" | "cuts" | "transcripts" | "scenes";
type Entity = MediaAsset | MediaTrack | MediaClip | MediaCue | MediaCut | MediaTranscript | MediaScene;
/** Primitive change: `before` null = insert, `after` null = delete. `index` keeps array order on restore. */
export interface MediaChange {
  coll: Coll;
  key: string;
  before: Entity | null;
  after: Entity | null;
  index: number;
}

/** Ops an editor / AI may send. Asset + transcript ops are only accepted from server routes (`trusted`). */
export const mediaOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_track"), track: z.object({ id: mid.optional(), kind: z.enum(["video", "audio", "subtitle"]), name: z.string().max(200).optional(), lang: z.string().max(35).optional() }) }),
  z.object({ op: z.literal("remove_track"), trackId: mid }),
  z.object({ op: z.literal("set_track"), trackId: mid, name: z.string().max(200).optional(), muted: z.boolean().optional(), locked: z.boolean().optional() }),
  z.object({
    op: z.literal("insert_clip"),
    clip: z.object({ id: mid.optional(), trackId: mid, assetId: mid, startMs: ms, inMs: ms.optional(), outMs: ms.optional(), gainDb: z.number().min(-60).max(12).optional(), sceneId: z.string().max(200).optional() }),
  }),
  z.object({ op: z.literal("trim_clip"), clipId: mid, inMs: ms.optional(), outMs: ms.optional(), startMs: ms.optional() }),
  z.object({ op: z.literal("split_clip"), clipId: mid, atMs: ms, newClipId: mid.optional() }),
  z.object({ op: z.literal("move_clip"), clipId: mid, startMs: ms, trackId: mid.optional() }),
  z.object({ op: z.literal("delete_clip"), clipId: mid, ripple: z.boolean().optional() }),
  z.object({ op: z.literal("set_clip_props"), clipId: mid, gainDb: z.number().min(-60).max(12).optional(), sceneId: z.string().max(200).nullable().optional() }),
  z.object({
    op: z.literal("cut_ranges"),
    assetId: mid,
    ranges: z.array(range).min(1).max(1000),
    reason: z.enum(["text_delete", "silence", "manual"]),
    wordIds: z.array(z.string().max(80)).max(5000).optional(),
    cutIds: z.array(mid).max(1000).optional(),
  }),
  z.object({ op: z.literal("restore_cut"), cutId: mid }),
  z.object({
    op: z.literal("set_subtitle_cues"),
    trackId: mid,
    mode: z.enum(["replace", "append"]),
    cues: z.array(z.object({ id: mid.optional(), startMs: ms, endMs: ms, text: z.string().max(MEDIA_LIMITS.textMax) })).max(MEDIA_LIMITS.cues),
  }),
  z.object({ op: z.literal("upsert_scene"), scene: z.object({ id: z.string().min(1).max(200) }).passthrough() }),
  z.object({ op: z.literal("link_scene_clip"), sceneId: z.string().min(1).max(200), clipId: mid }),
  // trusted (server route) only
  z.object({ op: z.literal("add_asset"), asset: z.object({ id: mid.optional(), kind: z.enum(["video", "audio", "image", "tts", "render"]), src: z.string().max(700), name: z.string().max(200), durationMs: ms, hasAudio: z.boolean(), hasVideo: z.boolean(), width: z.number().int().positive().max(16384).optional(), height: z.number().int().positive().max(16384).optional() }) }),
  z.object({ op: z.literal("set_transcript"), transcript: z.object({ assetId: mid, lang: z.string().max(35), engine: z.string().max(60), precision: z.enum(["word", "segment"]), words: z.array(z.object({ id: z.string().max(80), text: z.string().max(100), startMs: ms, endMs: ms, speaker: z.string().max(60).optional() })).max(MEDIA_LIMITS.words) }) }),
  // internal: the inverse of a batch
  z.object({ op: z.literal("_patch"), changes: z.array(z.any()) }),
]);
export type MediaOp = z.infer<typeof mediaOpSchema>;

export const TRUSTED_ONLY_MEDIA_OPS = new Set(["add_asset", "set_transcript", "_patch"]);

export type MediaOpsErrorCode = MediaErrorCode | "NOT_FOUND" | "TRACK_LOCKED" | "TRACK_NOT_EMPTY" | "BAD_OPS";
export type ApplyMediaOpsResult =
  | { ok: true; project: MediaProjectV2; inverse: MediaOp[]; changes: MediaChange[] }
  | { ok: false; code: MediaOpsErrorCode; reason: string; opIndex?: number };

class OpError extends Error {
  constructor(
    readonly code: MediaOpsErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const keyOf = (coll: Coll, e: Entity): string => (coll === "transcripts" ? (e as MediaTranscript).assetId : (e as { id: string }).id);

function listOf(p: MediaProjectV2, coll: Coll): Entity[] {
  return coll === "scenes" ? p.scenes : (p.timeline[coll] as Entity[]);
}

/** Working copy: arrays are copied, entities are replaced (never mutated) so the input project is untouched. */
class Draft {
  readonly changes: MediaChange[] = [];
  constructor(readonly p: MediaProjectV2) {}

  find<T extends Entity>(coll: Coll, key: string): T | undefined {
    return listOf(this.p, coll).find((e) => keyOf(coll, e) === key) as T | undefined;
  }
  must<T extends Entity>(coll: Coll, key: string, what: string): T {
    const e = this.find<T>(coll, key);
    if (!e) throw new OpError("NOT_FOUND", `${what} 不存在：${key}`);
    return e;
  }
  put(coll: Coll, e: Entity, atIndex?: number): void {
    const list = listOf(this.p, coll);
    const key = keyOf(coll, e);
    const i = list.findIndex((x) => keyOf(coll, x) === key);
    if (i >= 0) {
      this.changes.push({ coll, key, before: list[i]!, after: e, index: i });
      list[i] = e;
    } else {
      const idx = atIndex === undefined ? list.length : Math.min(atIndex, list.length);
      this.changes.push({ coll, key, before: null, after: e, index: idx });
      list.splice(idx, 0, e);
    }
  }
  del(coll: Coll, key: string): void {
    const list = listOf(this.p, coll);
    const i = list.findIndex((x) => keyOf(coll, x) === key);
    if (i < 0) throw new OpError("NOT_FOUND", `不存在：${key}`);
    this.changes.push({ coll, key, before: list[i]!, after: null, index: i });
    list.splice(i, 1);
  }
  taken(id: string): boolean {
    const t = this.p.timeline;
    return [t.assets, t.tracks, t.clips, t.cues, t.cuts].some((l) => (l as Array<{ id: string }>).some((e) => e.id === id));
  }
  freshId(prefix: "trk" | "clp" | "cue" | "cut" | "ast", wanted?: string): string {
    if (wanted) {
      if (this.taken(wanted)) throw new OpError("BAD_OPS", `id 已存在：${wanted}`);
      if (!wanted.startsWith(`${prefix}_`)) throw new OpError("BAD_ID", `id 必须以 ${prefix}_ 开头：${wanted}`);
      return wanted;
    }
    let id = newMediaId(prefix);
    while (this.taken(id)) id = newMediaId(prefix);
    return id;
  }
  track(id: string): MediaTrack {
    return this.must<MediaTrack>("tracks", id, "轨道");
  }
  unlockedTrack(id: string): MediaTrack {
    const t = this.track(id);
    if (t.locked) throw new OpError("TRACK_LOCKED", `轨道「${t.name || t.id}」已锁定`);
    return t;
  }
  clip(id: string): MediaClip {
    const c = this.must<MediaClip>("clips", id, "片段");
    this.unlockedTrack(c.trackId);
    return c;
  }
}

function applyOne(d: Draft, op: MediaOp): void {
  const t = d.p.timeline;
  switch (op.op) {
    case "add_track": {
      const id = d.freshId("trk", op.track.id);
      const tr: MediaTrack = { id, kind: op.track.kind, name: op.track.name ?? "", muted: false, locked: false };
      if (op.track.lang) tr.lang = op.track.lang;
      d.put("tracks", tr);
      return;
    }
    case "remove_track": {
      d.unlockedTrack(op.trackId);
      if (t.clips.some((c) => c.trackId === op.trackId) || t.cues.some((c) => c.trackId === op.trackId)) {
        throw new OpError("TRACK_NOT_EMPTY", "轨道上还有片段或字幕，先删除它们");
      }
      d.del("tracks", op.trackId);
      return;
    }
    case "set_track": {
      const tr = d.track(op.trackId);
      const next: MediaTrack = { ...tr };
      if (op.name !== undefined) next.name = op.name;
      if (op.muted !== undefined) next.muted = op.muted;
      if (op.locked !== undefined) next.locked = op.locked;
      d.put("tracks", next);
      return;
    }
    case "insert_clip": {
      const tr = d.unlockedTrack(op.clip.trackId);
      if (tr.kind === "subtitle") throw new OpError("TRACK_KIND", "字幕轨不能放音视频片段");
      const a = d.must<MediaAsset>("assets", op.clip.assetId, "素材");
      const inMs = Math.round(op.clip.inMs ?? 0);
      const outMs = Math.round(op.clip.outMs ?? (a.kind === "image" ? 4000 : a.durationMs));
      const c: MediaClip = { id: d.freshId("clp", op.clip.id), trackId: tr.id, assetId: a.id, startMs: Math.round(op.clip.startMs), inMs, outMs, gainDb: op.clip.gainDb ?? 0 };
      if (op.clip.sceneId) c.sceneId = op.clip.sceneId;
      d.put("clips", c);
      return;
    }
    case "trim_clip": {
      const c = d.clip(op.clipId);
      d.put("clips", { ...c, ...(op.inMs !== undefined ? { inMs: Math.round(op.inMs) } : {}), ...(op.outMs !== undefined ? { outMs: Math.round(op.outMs) } : {}), ...(op.startMs !== undefined ? { startMs: Math.round(op.startMs) } : {}) });
      return;
    }
    case "split_clip": {
      const c = d.clip(op.clipId);
      const at = Math.round(op.atMs);
      const off = at - c.startMs;
      if (off <= 0 || off >= clipDurationMs(c)) throw new OpError("CLIP_RANGE", `分割点 ${at}ms 不在片段 ${c.id} 内`);
      const right: MediaClip = { ...c, id: d.freshId("clp", op.newClipId), startMs: at, inMs: c.inMs + off };
      d.put("clips", { ...c, outMs: c.inMs + off });
      d.put("clips", right);
      return;
    }
    case "move_clip": {
      const c = d.clip(op.clipId);
      if (op.trackId && op.trackId !== c.trackId) {
        const tr = d.unlockedTrack(op.trackId);
        if (tr.kind === "subtitle") throw new OpError("TRACK_KIND", "字幕轨不能放音视频片段");
      }
      d.put("clips", { ...c, startMs: Math.round(op.startMs), trackId: op.trackId ?? c.trackId });
      return;
    }
    case "delete_clip": {
      const c = d.clip(op.clipId);
      d.del("clips", c.id);
      if (op.ripple) {
        const dur = clipDurationMs(c);
        for (const o of [...t.clips]) if (o.trackId === c.trackId && o.startMs >= c.startMs + dur) d.put("clips", { ...o, startMs: o.startMs - dur });
      }
      return;
    }
    case "set_clip_props": {
      const c = d.clip(op.clipId);
      const next: MediaClip = { ...c };
      if (op.gainDb !== undefined) next.gainDb = op.gainDb;
      if (op.sceneId === null) delete next.sceneId;
      else if (op.sceneId !== undefined) next.sceneId = op.sceneId;
      d.put("clips", next);
      return;
    }
    case "cut_ranges": {
      const a = d.must<MediaAsset>("assets", op.assetId, "素材");
      for (const c of t.clips) if (c.assetId === a.id) d.unlockedTrack(c.trackId);
      op.ranges.forEach((r, i) => {
        const [s, e] = [Math.round(r.startMs), Math.round(r.endMs)];
        if (!(s < e) || e > a.durationMs) throw new OpError("CLIP_RANGE", `剪除区间 ${s}-${e}ms 超出素材范围`);
        const cut: MediaCut = { id: d.freshId("cut", op.cutIds?.[i]), assetId: a.id, startMs: s, endMs: e, reason: op.reason };
        if (op.wordIds?.length) cut.wordIds = [...op.wordIds];
        d.put("cuts", cut);
      });
      return;
    }
    case "restore_cut": {
      d.must<MediaCut>("cuts", op.cutId, "剪除区间");
      d.del("cuts", op.cutId);
      return;
    }
    case "set_subtitle_cues": {
      const tr = d.unlockedTrack(op.trackId);
      if (tr.kind !== "subtitle") throw new OpError("TRACK_KIND", "字幕只能写入字幕轨");
      if (op.mode === "replace") for (const c of [...t.cues]) if (c.trackId === tr.id) d.del("cues", c.id);
      for (const c of op.cues) d.put("cues", { id: d.freshId("cue", c.id), trackId: tr.id, startMs: Math.round(c.startMs), endMs: Math.round(c.endMs), text: c.text });
      return;
    }
    case "upsert_scene": {
      const prev = d.find<MediaScene>("scenes", op.scene.id);
      const next = { ...(prev ?? {}), ...(op.scene as MediaScene) } as MediaScene;
      if ("animation" in op.scene) {
        // code-driven animation is data only: normalized here, never evaluated; `null` removes it
        if (op.scene.animation === null) delete next.animation;
        else {
          const anim = normalizeSceneAnimation(op.scene.animation);
          if (!anim) throw new OpError("BAD_OPS", `分镜 ${op.scene.id} 的 animation 无效（需要 { layers: [...] }）`);
          next.animation = anim;
        }
      }
      d.put("scenes", next);
      return;
    }
    case "link_scene_clip": {
      d.must<MediaScene>("scenes", op.sceneId, "分镜");
      const c = d.clip(op.clipId);
      d.put("clips", { ...c, sceneId: op.sceneId });
      return;
    }
    case "add_asset": {
      const a: MediaAsset = { ...op.asset, id: d.freshId("ast", op.asset.id) } as MediaAsset;
      d.put("assets", a);
      return;
    }
    case "set_transcript": {
      d.must<MediaAsset>("assets", op.transcript.assetId, "素材");
      d.put("transcripts", structuredClone(op.transcript) as MediaTranscript);
      return;
    }
    case "_patch": {
      for (const ch of op.changes as MediaChange[]) {
        if (ch.after === null) d.del(ch.coll, ch.key);
        else d.put(ch.coll, ch.after, ch.index);
      }
      return;
    }
  }
}

/** Inverse primitive patch (reverse order: deletes re-insert at their index, inserts are removed). */
function invert(changes: MediaChange[]): MediaOp[] {
  const rev = [...changes].reverse().map((c) => ({ ...c, before: c.after, after: c.before }));
  return [{ op: "_patch", changes: rev }];
}

function workingCopy(p: MediaProjectV2): MediaProjectV2 {
  const t = p.timeline;
  return {
    ...p,
    scenes: [...p.scenes],
    timeline: { ...t, assets: [...t.assets], tracks: [...t.tracks], clips: [...t.clips], cues: [...t.cues], transcripts: [...t.transcripts], cuts: [...t.cuts] },
  };
}

/**
 * Applies a batch atomically. `opts.trusted` admits asset / transcript ops (server routes after their own
 * attachment ACL); AI and editor callers never add assets by URL.
 */
export function applyMediaOps(p: MediaProjectV2, rawOps: unknown[], opts: { trusted?: boolean } = {}): ApplyMediaOpsResult {
  const d = new Draft(workingCopy(p));
  for (let i = 0; i < rawOps.length; i += 1) {
    const parsed = mediaOpSchema.safeParse(rawOps[i]);
    if (!parsed.success) return { ok: false, code: "BAD_OPS", reason: `第 ${i + 1} 个操作格式无效：${parsed.error.issues[0]?.message ?? ""}`, opIndex: i };
    const op = parsed.data;
    if (TRUSTED_ONLY_MEDIA_OPS.has(op.op) && !opts.trusted && op.op !== "_patch") {
      return { ok: false, code: "BAD_OPS", reason: `${op.op} 只能通过素材导入 / 转写接口执行`, opIndex: i };
    }
    try {
      applyOne(d, op);
    } catch (err) {
      if (err instanceof OpError) return { ok: false, code: err.code, reason: err.message, opIndex: i };
      throw err;
    }
  }
  const v = validateMediaProject(d.p);
  if (!v.ok) {
    // name the first op whose entity the violation is about (best effort), else the last op
    return { ok: false, code: v.code, reason: v.reason, opIndex: rawOps.length - 1 };
  }
  return { ok: true, project: d.p, inverse: invert(d.changes), changes: d.changes };
}

/** `_patch` from a client is accepted only as the inverse of its own local batch (undo); the server never accepts it. */
export function isInternalPatch(op: unknown): boolean {
  return Boolean(op && typeof op === "object" && (op as { op?: unknown }).op === "_patch");
}

/* ------------------------------------------------------------------ */
/* AI macros (expanded to plain ops before the same atomic pipeline)   */
/* ------------------------------------------------------------------ */

export const mediaMacroSchema = z.discriminatedUnion("macro", [
  z.object({
    macro: z.literal("auto_cut_silences"),
    assetId: mid.optional(),
    thresholdDb: z.number().min(-90).max(-10).optional(),
    minMs: z.number().int().min(100).max(10_000).optional(),
    padMs: z.number().int().min(0).max(1000).optional(),
  }),
  z.object({
    macro: z.literal("subtitles_from_transcript"),
    assetId: mid,
    trackId: mid.optional(),
    lang: z.string().max(35).optional(),
    maxChars: z.number().int().min(8).max(120).optional(),
  }),
]);
export type MediaMacro = z.infer<typeof mediaMacroSchema>;

export type MediaPeaks = { peaksPerSecond: number; values: ArrayLike<number> };

/**
 * Expands macros into plain ops. `peaksFor` returns already-computed peaks (never decodes); a silence macro whose
 * asset has no peaks yet fails with PEAKS_NOT_READY so nothing is half-applied.
 */
export function expandMediaMacros(
  p: MediaProjectV2,
  macros: MediaMacro[],
  ctx: { peaksFor?: (asset: MediaAsset) => MediaPeaks | null },
): { ok: true; ops: MediaOp[] } | { ok: false; code: "PEAKS_NOT_READY" | "NOT_FOUND" | "BAD_OPS"; reason: string } {
  const ops: MediaOp[] = [];
  for (const m of macros) {
    if (m.macro === "auto_cut_silences") {
      const assets = p.timeline.assets.filter((a) => a.hasAudio && (!m.assetId || a.id === m.assetId) && p.timeline.clips.some((c) => c.assetId === a.id));
      if (m.assetId && assets.length === 0) return { ok: false, code: "NOT_FOUND", reason: `素材 ${m.assetId} 不存在、没有音轨或不在时间轴上` };
      for (const a of assets) {
        const peaks = ctx.peaksFor?.(a) ?? null;
        if (!peaks) return { ok: false, code: "PEAKS_NOT_READY", reason: `素材「${a.name || a.id}」的波形尚未生成：先在剪辑台打开它（或调用 /api/docs/:id/media/assets/${a.id}/peaks）后重试` };
        const existing = p.timeline.cuts.filter((c) => c.assetId === a.id);
        const ranges = detectSilences(peaks, { thresholdDb: m.thresholdDb, minMs: m.minMs, padMs: m.padMs })
          .map((r) => ({ startMs: r.startMs, endMs: Math.min(r.endMs, a.durationMs) }))
          .filter((r) => r.startMs < r.endMs && !existing.some((c) => c.startMs < r.endMs && c.endMs > r.startMs));
        if (ranges.length) ops.push({ op: "cut_ranges", assetId: a.id, ranges: ranges.slice(0, 1000), reason: "silence" });
      }
    } else {
      if (!p.timeline.assets.some((a) => a.id === m.assetId)) return { ok: false, code: "NOT_FOUND", reason: `素材 ${m.assetId} 不存在` };
      let trackId = m.trackId;
      if (!trackId) {
        trackId = p.timeline.tracks.find((t) => t.kind === "subtitle" && (!m.lang || t.lang === m.lang))?.id;
        if (!trackId) {
          trackId = newMediaId("trk");
          ops.push({ op: "add_track", track: { id: trackId, kind: "subtitle", name: m.lang ? `字幕 · ${m.lang}` : "字幕", ...(m.lang ? { lang: m.lang } : {}) } });
        }
      }
      const cues = subtitlesFromTranscript(p, m.assetId, { maxChars: m.maxChars }).slice(0, MEDIA_LIMITS.cues);
      ops.push({ op: "set_subtitle_cues", trackId, mode: "replace", cues });
    }
  }
  return { ok: true, ops };
}
