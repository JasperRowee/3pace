/**
 * Track 8 · media project v2 — ONE timeline project file shared by the pro edit mode and the AI director mode.
 *
 * Storage (`doc.content`): a canonical JSON text in which
 *  - every v1 storyboard field stays at the top level (old storyboard parsers keep reading it), and
 *  - the timeline lives under `timeline`, one entity per line, every array closed by a `null` sentinel.
 * Each entity is therefore its own line-level review hunk, and reverse-applying ANY subset of those hunks keeps
 * valid JSON (Track 0 `diffLines` / `applyHunkDecisions` and the vault hunk routes work unchanged).
 *
 * Pure module: no I/O, no DOM. Times are integer milliseconds.
 */
import type { InlineDiffHunk } from "./contracts.ts";

/* ------------------------------------------------------------------ */
/* Model                                                               */
/* ------------------------------------------------------------------ */

export type MediaAspectRatio = "16:9" | "9:16" | "1:1" | "2.39:1";
export type MediaAssetKind = "video" | "audio" | "image" | "tts" | "render";
export type MediaTrackKind = "video" | "audio" | "subtitle";

export interface MediaAsset {
  id: string;
  kind: MediaAssetKind;
  /** attachment URL path only (`/api/attachments/<id>/<name>` or `/api/attachments/<storedName>`) */
  src: string;
  name: string;
  durationMs: number;
  hasAudio: boolean;
  hasVideo: boolean;
  width?: number;
  height?: number;
}

export interface MediaTrack {
  id: string;
  kind: MediaTrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  /** subtitle tracks: BCP-47 language (bilingual = one track per language) */
  lang?: string;
}

export interface MediaClip {
  id: string;
  trackId: string;
  assetId: string;
  /** position on the (uncut) timeline */
  startMs: number;
  /** source range inside the asset */
  inMs: number;
  outMs: number;
  gainDb: number;
  sceneId?: string;
}

export interface MediaCue {
  id: string;
  trackId: string;
  startMs: number;
  endMs: number;
  text: string;
}

export interface MediaWord {
  id: string;
  text: string;
  /** asset-relative */
  startMs: number;
  endMs: number;
  speaker?: string;
}

export interface MediaTranscript {
  assetId: string;
  lang: string;
  engine: string;
  /** "segment": word times were interpolated from segment times */
  precision: "word" | "segment";
  words: MediaWord[];
}

/** Non-destructive removal of an asset-relative source range (deleted words, silences, manual cuts). */
export interface MediaCut {
  id: string;
  assetId: string;
  startMs: number;
  endMs: number;
  reason: "text_delete" | "silence" | "manual";
  wordIds?: string[];
}

export interface MediaRenderedVideo {
  url: string;
  filename?: string;
  bytes?: number;
  durationSec?: number;
  encoder?: string;
  sceneCount?: number;
  renderedAt?: number;
}

/** v1 storyboard scene; unknown fields are preserved verbatim. */
export type MediaScene = {
  id: string;
  title?: string;
  durationSec?: number;
  shotType?: string;
  visualPrompt?: string;
  narration?: string;
  assetUrl?: string | null;
  themeColor?: string;
} & Record<string, unknown>;

export type MediaCharacter = { id: string; name?: string; traits?: string; color?: string } & Record<string, unknown>;

export interface MediaTimeline {
  settings: { width: number; height: number; sampleRate: number };
  assets: MediaAsset[];
  tracks: MediaTrack[];
  clips: MediaClip[];
  cues: MediaCue[];
  transcripts: MediaTranscript[];
  cuts: MediaCut[];
}

export interface MediaProjectV2 {
  version: 2;
  /* v1 storyboard fields (top level, verbatim) */
  title: string;
  aspectRatio: MediaAspectRatio;
  stylePreset: string;
  fps: number;
  characters: MediaCharacter[];
  renderedVideo: MediaRenderedVideo | null;
  scenes: MediaScene[];
  /* v2 */
  timeline: MediaTimeline;
}

export const MEDIA_LIMITS = {
  assets: 200,
  tracks: 32,
  clips: 2000,
  cues: 5000,
  cuts: 5000,
  words: 200_000,
  textMax: 500,
  nameMax: 200,
  /** 12 h */
  durationMaxMs: 12 * 60 * 60 * 1000,
} as const;

export const MEDIA_ID_RE = /^(ast|trk|clp|cue|cut|w)_[A-Za-z0-9_-]{1,64}$/;
/** Only attachment URL paths: `/api/attachments/<id>/<name>` or `/api/attachments/<storedName>`; no traversal. */
export const MEDIA_SRC_RE = /^\/api\/attachments\/(?!.*(?:\.\.|%2e%2e|%2f|%5c|\\))[^?#\s]{1,600}$/i;
const DIRECTOR_TRACK_NAME = "导演出片";

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Deep clone of JSON data without prototype-pollution keys. */
function cleanJson(v: unknown, depth = 0): unknown {
  if (depth > 20) return null;
  if (Array.isArray(v)) return v.map((x) => cleanJson(x, depth + 1));
  if (isObj(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (!FORBIDDEN_KEYS.has(k) && x !== undefined) out[k] = cleanJson(x, depth + 1);
    return out;
  }
  return v;
}

const int = (v: unknown, min = 0, max: number = MEDIA_LIMITS.durationMaxMs): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : null;
const str = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const sortKeys = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isObj(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
};
const line = (v: unknown) => JSON.stringify(sortKeys(v));

let idCounter = 0;
/** Random-enough id with the media prefix (crypto when available). */
export function newMediaId(prefix: "ast" | "trk" | "clp" | "cue" | "cut" | "w"): string {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  let rand = "";
  if (c?.getRandomValues) {
    const bytes = c.getRandomValues(new Uint8Array(6));
    rand = Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("");
  } else {
    idCounter += 1;
    rand = `${Date.now().toString(36)}${idCounter.toString(36)}`;
  }
  return `${prefix}_${rand}`;
}

export function clipDurationMs(c: Pick<MediaClip, "inMs" | "outMs">): number {
  return c.outMs - c.inMs;
}

/** Parses an attachment URL path into `{ attId?, filename }` (null for anything else). */
export function parseAttachmentSrc(src: string): { attId?: string; name: string } | null {
  if (!MEDIA_SRC_RE.test(src)) return null;
  const rest = src.slice("/api/attachments/".length).split("/");
  let parts: string[];
  try {
    parts = rest.map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
  if (parts.some((p) => !p || p === "." || p === ".." || p.includes("/") || p.includes("\\"))) return null;
  if (parts.length === 2 && /^[A-Za-z0-9_-]+$/.test(parts[0]!)) return { attId: parts[0]!, name: parts[1]! };
  if (parts.length === 1) return { name: parts[0]! };
  return null;
}

/* ------------------------------------------------------------------ */
/* Defaults, normalization, validation                                 */
/* ------------------------------------------------------------------ */

function aspectSize(aspect: MediaAspectRatio): { width: number; height: number } {
  if (aspect === "9:16") return { width: 720, height: 1280 };
  if (aspect === "1:1") return { width: 1080, height: 1080 };
  if (aspect === "2.39:1") return { width: 1280, height: 536 };
  return { width: 1280, height: 720 };
}

export function createDefaultMediaProject(title = "未命名媒体工程"): MediaProjectV2 {
  return {
    version: 2,
    title,
    aspectRatio: "16:9",
    stylePreset: "cinematic",
    fps: 24,
    characters: [],
    renderedVideo: null,
    scenes: [],
    timeline: {
      settings: { ...aspectSize("16:9"), sampleRate: 48_000 },
      assets: [],
      tracks: [
        { id: "trk_v1", kind: "video", name: "视频 1", muted: false, locked: false },
        { id: "trk_a1", kind: "audio", name: "音频 1", muted: false, locked: false },
        { id: "trk_s1", kind: "subtitle", name: "字幕", muted: false, locked: false, lang: "zh" },
      ],
      clips: [],
      cues: [],
      transcripts: [],
      cuts: [],
    },
  };
}

const ASSET_KINDS = new Set<MediaAssetKind>(["video", "audio", "image", "tts", "render"]);
const TRACK_KINDS = new Set<MediaTrackKind>(["video", "audio", "subtitle"]);

function normAsset(v: unknown): MediaAsset | null {
  if (!isObj(v)) return null;
  const id = str(v.id, 80);
  const kind = v.kind as MediaAssetKind;
  const src = str(v.src, 700);
  if (!id || !MEDIA_ID_RE.test(id) || !ASSET_KINDS.has(kind) || !src || !parseAttachmentSrc(src)) return null;
  const out: MediaAsset = {
    id,
    kind,
    src,
    name: str(v.name, MEDIA_LIMITS.nameMax) ?? "",
    durationMs: int(v.durationMs) ?? 0,
    hasAudio: v.hasAudio === true,
    hasVideo: v.hasVideo === true,
  };
  const w = int(v.width, 1, 16_384);
  const h = int(v.height, 1, 16_384);
  if (w) out.width = w;
  if (h) out.height = h;
  return out;
}

function normTrack(v: unknown): MediaTrack | null {
  if (!isObj(v)) return null;
  const id = str(v.id, 80);
  const kind = v.kind as MediaTrackKind;
  if (!id || !TRACK_KINDS.has(kind)) return null;
  const out: MediaTrack = { id, kind, name: str(v.name, MEDIA_LIMITS.nameMax) ?? "", muted: v.muted === true, locked: v.locked === true };
  const lang = str(v.lang, 35);
  if (lang) out.lang = lang;
  return out;
}

function normClip(v: unknown): MediaClip | null {
  if (!isObj(v)) return null;
  const [id, trackId, assetId] = [str(v.id, 80), str(v.trackId, 80), str(v.assetId, 80)];
  const [startMs, inMs, outMs] = [int(v.startMs), int(v.inMs), int(v.outMs)];
  if (!id || !trackId || !assetId || startMs === null || inMs === null || outMs === null) return null;
  const gain = typeof v.gainDb === "number" && Number.isFinite(v.gainDb) ? Math.max(-60, Math.min(12, v.gainDb)) : 0;
  const out: MediaClip = { id, trackId, assetId, startMs, inMs, outMs, gainDb: gain };
  const sceneId = str(v.sceneId, 200);
  if (sceneId) out.sceneId = sceneId;
  return out;
}

function normCue(v: unknown): MediaCue | null {
  if (!isObj(v)) return null;
  const [id, trackId] = [str(v.id, 80), str(v.trackId, 80)];
  const [startMs, endMs] = [int(v.startMs), int(v.endMs)];
  if (!id || !trackId || startMs === null || endMs === null) return null;
  return { id, trackId, startMs, endMs, text: str(v.text, MEDIA_LIMITS.textMax) ?? "" };
}

function normCut(v: unknown): MediaCut | null {
  if (!isObj(v)) return null;
  const [id, assetId] = [str(v.id, 80), str(v.assetId, 80)];
  const [startMs, endMs] = [int(v.startMs), int(v.endMs)];
  const reason = v.reason === "silence" || v.reason === "manual" ? v.reason : "text_delete";
  if (!id || !assetId || startMs === null || endMs === null) return null;
  const out: MediaCut = { id, assetId, startMs, endMs, reason };
  if (Array.isArray(v.wordIds)) out.wordIds = v.wordIds.filter((w): w is string => typeof w === "string").slice(0, 5000);
  return out;
}

function normTranscript(v: unknown): MediaTranscript | null {
  if (!isObj(v) || !Array.isArray(v.words)) return null;
  const assetId = str(v.assetId, 80);
  if (!assetId) return null;
  const words: MediaWord[] = [];
  for (const w of v.words) {
    if (!isObj(w)) continue;
    const [id, text] = [str(w.id, 80), str(w.text, 100)];
    const [startMs, endMs] = [int(w.startMs), int(w.endMs)];
    if (!id || text === null || startMs === null || endMs === null) continue;
    const word: MediaWord = { id, text, startMs, endMs };
    const speaker = str(w.speaker, 60);
    if (speaker) word.speaker = speaker;
    words.push(word);
  }
  return {
    assetId,
    lang: str(v.lang, 35) ?? "",
    engine: str(v.engine, 60) ?? "",
    precision: v.precision === "segment" ? "segment" : "word",
    words,
  };
}

function normList<T>(v: unknown, f: (x: unknown) => T | null): T[] {
  return Array.isArray(v) ? v.map(f).filter((x): x is T => x !== null) : [];
}

/* known-field contracts of the verbatim v1 metadata (unknown fields are preserved as JSON) */
type FieldCheck = (v: unknown) => boolean;
const isStr: FieldCheck = (v) => typeof v === "string";
const isNonEmptyStr: FieldCheck = (v) => typeof v === "string" && v.length > 0;
const isNonNegNum: FieldCheck = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isNonNegInt: FieldCheck = (v) => isNonNegNum(v) && Number.isSafeInteger(v);
/** A duration in seconds within the project cap (12 h): its ms conversion can never overflow. */
const isDurationSec: FieldCheck = (v) => isNonNegNum(v) && (v as number) * 1000 <= MEDIA_LIMITS.durationMaxMs;
/** An epoch-ms timestamp `Date` can represent. */
const isTimestampMs: FieldCheck = (v) => isNonNegNum(v) && (v as number) <= 8.64e15;
const isStrOrNull: FieldCheck = (v) => v === null || typeof v === "string";

const RENDERED_FIELDS: Record<keyof MediaRenderedVideo, FieldCheck> = {
  url: isNonEmptyStr,
  filename: isNonEmptyStr,
  bytes: isNonNegInt,
  durationSec: isDurationSec,
  encoder: isStr,
  sceneCount: isNonNegInt,
  renderedAt: isTimestampMs,
};
const SCENE_FIELDS: Record<string, FieldCheck> = {
  id: isStr,
  title: isStr,
  durationSec: isDurationSec,
  shotType: isStr,
  visualPrompt: isStr,
  narration: isStr,
  assetUrl: isStrOrNull,
  themeColor: isStr,
};
const CHARACTER_FIELDS: Record<string, FieldCheck> = { id: isStr, name: isStr, traits: isStr, color: isStr };

/** JSON copy of `v` without the known fields that break their contract (the loader never hands those on). */
function keepValidKnown(v: Record<string, unknown>, fields: Record<string, FieldCheck>): Record<string, unknown> {
  const out = cleanJson(v) as Record<string, unknown>;
  for (const [k, ok] of Object.entries(fields)) if (k in out && !ok(out[k])) delete out[k];
  return out;
}

function normRendered(v: unknown): MediaRenderedVideo | null {
  if (!isObj(v) || !RENDERED_FIELDS.url(v.url)) return null;
  return keepValidKnown(v, RENDERED_FIELDS) as unknown as MediaRenderedVideo;
}

function normalizeProject(raw: Record<string, unknown>, fallbackTitle: string, opts: { keepDangling?: boolean } = {}): MediaProjectV2 {
  const base = createDefaultMediaProject(fallbackTitle);
  const aspect: MediaAspectRatio =
    raw.aspectRatio === "9:16" || raw.aspectRatio === "1:1" || raw.aspectRatio === "2.39:1" ? raw.aspectRatio : "16:9";
  const tl = isObj(raw.timeline) ? raw.timeline : {};
  const settings = isObj(tl.settings) ? tl.settings : {};
  const size = aspectSize(aspect);
  const p: MediaProjectV2 = {
    version: 2,
    title: typeof raw.title === "string" && raw.title ? raw.title.slice(0, MEDIA_LIMITS.nameMax) : base.title,
    aspectRatio: aspect,
    stylePreset: typeof raw.stylePreset === "string" ? raw.stylePreset.slice(0, MEDIA_LIMITS.nameMax) : base.stylePreset,
    fps: typeof raw.fps === "number" && Number.isFinite(raw.fps) ? Math.min(120, Math.max(1, Math.round(raw.fps))) : 24,
    characters: Array.isArray(raw.characters) ? (raw.characters.filter(isObj).map((c) => keepValidKnown(c, CHARACTER_FIELDS)) as MediaCharacter[]) : [],
    renderedVideo: normRendered(raw.renderedVideo),
    scenes: Array.isArray(raw.scenes) ? (raw.scenes.filter(isObj).map((s) => keepValidKnown(s, SCENE_FIELDS)) as MediaScene[]) : [],
    timeline: {
      settings: {
        width: int(settings.width, 16, 8192) ?? size.width,
        height: int(settings.height, 16, 8192) ?? size.height,
        sampleRate: int(settings.sampleRate, 8000, 192_000) ?? 48_000,
      },
      assets: normList(tl.assets, normAsset),
      tracks: Array.isArray(tl.tracks) ? normList(tl.tracks, normTrack) : base.timeline.tracks,
      clips: normList(tl.clips, normClip),
      cues: normList(tl.cues, normCue),
      transcripts: normList(tl.transcripts, normTranscript),
      cuts: normList(tl.cuts, normCut),
    },
  };
  return opts.keepDangling ? p : dropDangling(p);
}

/** Removes references that no longer resolve (e.g. after a partially rejected review). */
function dropDangling(p: MediaProjectV2): MediaProjectV2 {
  const assets = new Set(p.timeline.assets.map((a) => a.id));
  const tracks = new Map(p.timeline.tracks.map((t) => [t.id, t]));
  const t = p.timeline;
  t.clips = t.clips.filter((c) => assets.has(c.assetId) && tracks.get(c.trackId) && tracks.get(c.trackId)!.kind !== "subtitle");
  t.cues = t.cues.filter((c) => tracks.get(c.trackId)?.kind === "subtitle");
  t.cuts = t.cuts.filter((c) => assets.has(c.assetId));
  t.transcripts = t.transcripts.filter((x) => assets.has(x.assetId));
  return p;
}

export type MediaValidation = { ok: true } | { ok: false; code: MediaErrorCode; reason: string };
export type MediaErrorCode =
  | "BAD_ID"
  | "DUPLICATE_ID"
  | "DANGLING_REF"
  | "CLIP_RANGE"
  | "CLIP_OVERLAP"
  | "CUE_RANGE"
  | "TRACK_KIND"
  | "LIMIT"
  | "BAD_SRC"
  | "BAD_SHAPE"
  | "BAD_VALUE"
  | "BAD_JSON";

const fail = (code: MediaErrorCode, reason: string): MediaValidation => ({ ok: false, code, reason });

/** Structural invariants every saved / AI-produced project must satisfy. */
export function validateMediaProject(p: MediaProjectV2): MediaValidation {
  const t = p.timeline;
  const limits: Array<[string, number, number]> = [
    ["assets", t.assets.length, MEDIA_LIMITS.assets],
    ["tracks", t.tracks.length, MEDIA_LIMITS.tracks],
    ["clips", t.clips.length, MEDIA_LIMITS.clips],
    ["cues", t.cues.length, MEDIA_LIMITS.cues],
    ["cuts", t.cuts.length, MEDIA_LIMITS.cuts],
    ["words", t.transcripts.reduce((n, x) => n + x.words.length, 0), MEDIA_LIMITS.words],
  ];
  for (const [name, n, max] of limits) if (n > max) return fail("LIMIT", `${name} 数量 ${n} 超过上限 ${max}`);
  const seen = new Set<string>();
  const all: Array<{ id: string }> = [...t.assets, ...t.tracks, ...t.clips, ...t.cues, ...t.cuts];
  for (const e of all) {
    if (!MEDIA_ID_RE.test(e.id)) return fail("BAD_ID", `非法 id：${e.id}`);
    if (seen.has(e.id)) return fail("DUPLICATE_ID", `重复 id：${e.id}`);
    seen.add(e.id);
  }
  for (const a of t.assets) if (!parseAttachmentSrc(a.src)) return fail("BAD_SRC", `素材 ${a.id} 的来源不是本机附件`);
  const assets = new Map(t.assets.map((a) => [a.id, a]));
  const tracks = new Map(t.tracks.map((x) => [x.id, x]));
  for (const c of t.clips) {
    const a = assets.get(c.assetId);
    const tr = tracks.get(c.trackId);
    if (!a || !tr) return fail("DANGLING_REF", `片段 ${c.id} 引用了不存在的素材或轨道`);
    if (tr.kind === "subtitle") return fail("TRACK_KIND", `片段 ${c.id} 不能放在字幕轨`);
    const max = a.kind === "image" ? MEDIA_LIMITS.durationMaxMs : a.durationMs;
    if (!(c.inMs < c.outMs) || c.outMs > max) return fail("CLIP_RANGE", `片段 ${c.id} 的入点/出点超出素材范围`);
    // the project cap covers where a clip ENDS, not only where it starts (e.g. a render appended to a full track)
    if (c.startMs + clipDurationMs(c) > MEDIA_LIMITS.durationMaxMs) {
      return fail("LIMIT", `片段 ${c.id} 结束于 ${c.startMs + clipDurationMs(c)} ms，超过工程时长上限 ${MEDIA_LIMITS.durationMaxMs} ms`);
    }
  }
  const byTrack = new Map<string, MediaClip[]>();
  for (const c of t.clips) byTrack.set(c.trackId, [...(byTrack.get(c.trackId) ?? []), c]);
  for (const list of byTrack.values()) {
    const sorted = [...list].sort((a, b) => a.startMs - b.startMs);
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!;
      if (prev.startMs + clipDurationMs(prev) > sorted[i]!.startMs) return fail("CLIP_OVERLAP", `片段 ${prev.id} 与 ${sorted[i]!.id} 在同一轨道重叠`);
    }
  }
  for (const c of t.cues) {
    if (tracks.get(c.trackId)?.kind !== "subtitle") return fail("DANGLING_REF", `字幕 ${c.id} 不在字幕轨上`);
    if (!(c.startMs < c.endMs)) return fail("CUE_RANGE", `字幕 ${c.id} 的时间范围无效`);
  }
  for (const c of t.cuts) {
    if (!assets.has(c.assetId)) return fail("DANGLING_REF", `剪除区间 ${c.id} 引用了不存在的素材`);
    if (!(c.startMs < c.endMs)) return fail("CLIP_RANGE", `剪除区间 ${c.id} 的时间范围无效`);
  }
  for (const x of t.transcripts) if (!assets.has(x.assetId)) return fail("DANGLING_REF", `逐字稿引用了不存在的素材 ${x.assetId}`);
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Parse / migrate / serialize                                         */
/* ------------------------------------------------------------------ */

export interface ParsedMediaContent {
  project: MediaProjectV2;
  /** true when the content was a v1 storyboard (or not yet v2) and must be checkpointed before the first v2 save */
  migrated: boolean;
  warning?: string;
}

/** Ensures the director output track exists; returns its id. */
function directorTrack(p: MediaProjectV2): string {
  const existing = p.timeline.tracks.find((t) => t.kind === "video" && t.name === DIRECTOR_TRACK_NAME);
  if (existing) return existing.id;
  let id = "trk_director";
  while (p.timeline.tracks.some((t) => t.id === id)) id = newMediaId("trk");
  p.timeline.tracks.push({ id, kind: "video", name: DIRECTOR_TRACK_NAME, muted: false, locked: false });
  return id;
}

function uniqueId(p: MediaProjectV2, prefix: "ast" | "clp", seed: string): string {
  const taken = new Set([...p.timeline.assets.map((a) => a.id), ...p.timeline.clips.map((c) => c.id)]);
  const base = `${prefix}_${seed.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "x"}`;
  let id = base;
  for (let i = 2; taken.has(id); i += 1) id = `${base}_${i}`;
  return id;
}

/** Seconds → ms clamped to [minMs, project cap]; a missing / non-finite / negative value uses `fallbackSec`. */
function secToMs(sec: unknown, fallbackSec: number, minMs: number): number {
  const s = typeof sec === "number" && Number.isFinite(sec) && sec >= 0 ? sec : fallbackSec;
  return Math.min(MEDIA_LIMITS.durationMaxMs, Math.max(minMs, Math.round(s * 1000)));
}

/**
 * Director renders (`renderedVideo`) become render assets + clips on the director track (once per URL). A render
 * that would end past the project cap is still placed as is (never clamped, shifted or silently dropped), so every
 * save entry refuses the result through `validateMediaProject` (LIMIT) and nothing is written.
 */
export function syncDirectorRenders(p: MediaProjectV2): MediaProjectV2 {
  const rv = p.renderedVideo;
  if (!rv || !parseAttachmentSrc(rv.url) || p.timeline.assets.some((a) => a.src === rv.url)) return p;
  if (p.timeline.assets.length >= MEDIA_LIMITS.assets || p.timeline.clips.length >= MEDIA_LIMITS.clips) return p;
  const durationMs = secToMs(rv.durationSec, 1, 1);
  const assetId = uniqueId(p, "ast", `render_${(rv.filename ?? rv.url).split("/").pop() ?? "render"}`);
  p.timeline.assets.push({ id: assetId, kind: "render", src: rv.url, name: rv.filename ?? "director.mp4", durationMs, hasAudio: false, hasVideo: true });
  const trackId = directorTrack(p);
  const end = p.timeline.clips.filter((c) => c.trackId === trackId).reduce((m, c) => Math.max(m, c.startMs + clipDurationMs(c)), 0);
  p.timeline.clips.push({ id: uniqueId(p, "clp", `render_${assetId}`), trackId, assetId, startMs: end, inMs: 0, outMs: durationMs, gainDb: 0 });
  return p;
}

/** v1 → v2: scene frames that are attachments become image assets + clips laid out by duration. */
function migrateV1Timeline(p: MediaProjectV2): void {
  const trackId = p.timeline.tracks.find((t) => t.kind === "video")?.id;
  if (!trackId) return;
  let cursor = 0;
  for (const scene of p.scenes) {
    const durMs = secToMs(scene.durationSec, 4, 500);
    if (cursor + durMs > MEDIA_LIMITS.durationMaxMs) break; // the migrated timeline stays within the project cap
    const url = typeof scene.assetUrl === "string" ? scene.assetUrl : "";
    if (url && parseAttachmentSrc(url) && p.timeline.assets.length < MEDIA_LIMITS.assets) {
      const assetId = uniqueId(p, "ast", `scene_${scene.id}`);
      p.timeline.assets.push({ id: assetId, kind: "image", src: url, name: url.split("/").pop() ?? scene.id, durationMs: 0, hasAudio: false, hasVideo: true });
      p.timeline.clips.push({ id: uniqueId(p, "clp", `scene_${scene.id}`), trackId, assetId, startMs: cursor, inMs: 0, outMs: durMs, gainDb: 0, sceneId: scene.id });
    }
    cursor += durMs;
  }
}

/** Parses any media doc content (v1 storyboard, v2 project, empty, corrupt). Never throws. */
export function parseMediaContent(raw: string | null | undefined, fallbackTitle = "未命名媒体工程"): ParsedMediaContent {
  if (!raw || !raw.trim()) return { project: createDefaultMediaProject(fallbackTitle), migrated: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { project: createDefaultMediaProject(fallbackTitle), migrated: true, warning: "媒体工程内容无法解析，已载入空白工程（原文仍保存在版本历史中）" };
  }
  if (!isObj(parsed)) return { project: createDefaultMediaProject(fallbackTitle), migrated: true, warning: "媒体工程内容无法解析，已载入空白工程" };
  const clean = cleanJson(parsed) as Record<string, unknown>;
  const isV2 = clean.version === 2 && isObj(clean.timeline);
  const project = normalizeProject(clean, fallbackTitle);
  if (!isV2) {
    migrateV1Timeline(project);
    syncDirectorRenders(project);
  }
  return { project, migrated: !isV2 };
}

/**
 * true only for stored v2 project text (`version: 2` + a timeline object). Empty / v1 storyboard / unparsable
 * content is "not yet v2": its first v2 write must be preceded by a `media_migrate_v2` checkpoint.
 */
export function isMediaV2Content(raw: string | null | undefined): boolean {
  if (!raw || !raw.trim()) return false;
  // nothing nested past the media depth limit is a loadable v2 project: decided without ever parsing it
  if (scanMediaJsonText(raw, { depthOnly: true })) return false;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isObj(parsed) && parsed.version === 2 && isObj(parsed.timeline);
  } catch {
    return false;
  }
}

/**
 * Strict check of stored content BEFORE it is saved (e.g. a single review hunk being reverted): unlike
 * `parseMediaContent`, dangling references are NOT dropped — a project that only parses because the lenient loader
 * hides entities is reported (`DANGLING_REF`) so the caller can refuse the write. Non-v2 content (empty, v1
 * storyboard) is migrated on load and is not an integrity failure; unparsable JSON is.
 */
export function checkMediaContentIntegrity(raw: string | null | undefined): MediaValidation {
  if (!raw || !raw.trim()) return { ok: true };
  // BEFORE JSON.parse loses anything and before any recursive walk sees the data: one non-recursive lexical pass
  // bounds the nesting depth, refuses duplicate keys (parse keeps only the last) and every number literal whose value
  // would change on parse → serialize (precision, overflow to Infinity, underflow to 0, negative zero)
  const parsed = scanThenParse(raw);
  if (!parsed.ok) return parsed;
  if (parsed.value.version !== 2) return { ok: true };
  return checkParsedV2(parsed.value);
}

/** Lexical scan FIRST (depth, duplicate keys, number literals), then the single JSON.parse of the text. */
function scanThenParse(raw: string): { ok: true; value: Record<string, unknown> } | Extract<MediaValidation, { ok: false }> {
  const lex = scanMediaJsonText(raw);
  if (lex) return fail(lex.code, lex.reason) as Extract<MediaValidation, { ok: false }>;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("BAD_JSON", "媒体工程内容不是有效的 JSON") as Extract<MediaValidation, { ok: false }>;
  }
  if (!isObj(parsed)) return fail("BAD_JSON", "媒体工程内容不是对象") as Extract<MediaValidation, { ok: false }>;
  return { ok: true, value: parsed };
}

/** v2 structure + project contract of an already parsed submission (checked as is: what gets saved). */
function checkParsedV2(parsed: Record<string, unknown>): MediaValidation {
  // the ORIGINAL submission is what gets saved: it is checked as is (a cleaned copy would already hide depth
  // truncation and dropped keys)
  const shape = checkMediaV2Structure(parsed);
  if (!shape.ok) return shape;
  return validateMediaProject(normalizeProject(cleanJson(parsed) as Record<string, unknown>, "未命名媒体工程", { keepDangling: true }));
}

/**
 * A generic save of media content: it must be a valid v2 project. The raw text is lexically scanned BEFORE it is
 * parsed (so a 10 000-level document or a lossy number never reaches JSON.parse or a recursive walk), then parsed
 * exactly once and checked for the v2 shape, structure and project contract.
 */
export function checkMediaV2Submission(raw: string): MediaValidation {
  if (!raw.trim()) return fail("BAD_SHAPE", "媒体工程内容必须是 v2 工程 JSON（version: 2 + timeline）");
  const parsed = scanThenParse(raw);
  if (!parsed.ok) return parsed;
  if (parsed.value.version !== 2 || !isObj(parsed.value.timeline)) return fail("BAD_SHAPE", "媒体工程内容必须是 v2 工程 JSON（version: 2 + timeline）");
  return checkParsedV2(parsed.value);
}

/**
 * Deepest `[` / `{` nesting a stored media project may use. The loader keeps 20 levels (`cleanJson`), so anything
 * deeper is refused as a rewrite anyway; the lexical limit only guarantees no recursive walk ever sees more.
 */
export const MEDIA_JSON_MAX_DEPTH = 32;

/** Strict JSON number grammar (RFC 8259). */
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

const isDigit = (c: number) => c >= 48 && c <= 57;

/** Mantissa digits (integer + fraction, as one string), fraction length and exponent text of a JSON number lexeme. */
function splitNumberLexeme(lexeme: string): { neg: boolean; digits: string; fracLen: number; exp: string } | null {
  const n = lexeme.length;
  let i = 0;
  const neg = lexeme.charCodeAt(0) === 45; // "-"
  if (neg) i = 1;
  const intStart = i;
  while (i < n && isDigit(lexeme.charCodeAt(i))) i += 1;
  if (i === intStart) return null;
  let digits = lexeme.slice(intStart, i);
  let fracLen = 0;
  if (i < n && lexeme[i] === ".") {
    const fracStart = i + 1;
    i = fracStart;
    while (i < n && isDigit(lexeme.charCodeAt(i))) i += 1;
    if (i === fracStart) return null;
    fracLen = i - fracStart;
    digits += lexeme.slice(fracStart, i);
  }
  let exp = "0";
  if (i < n && (lexeme[i] === "e" || lexeme[i] === "E")) {
    const expStart = i + 1;
    i = expStart;
    if (i < n && (lexeme[i] === "+" || lexeme[i] === "-")) i += 1;
    const expDigits = i;
    while (i < n && isDigit(lexeme.charCodeAt(i))) i += 1;
    if (i === expDigits) return null;
    exp = lexeme.slice(expStart, i);
  }
  return i === n ? { neg, digits, fracLen, exp } : null;
}

/**
 * Exact decimal value of a number lexeme, normalised (`<sign><digits>e<exp>`, no leading / trailing zeros; "0" for
 * zero): two lexemes denote the same real number iff their keys are equal. Linear time: one lexing pass, then one
 * forward scan for leading zeros and one BACKWARD scan for trailing zeros (no backtracking regex); exponents use
 * BigInt (no overflow).
 */
function decimalKey(lexeme: string): string | null {
  const parts = splitNumberLexeme(lexeme);
  if (!parts) return null;
  const { neg, digits, fracLen, exp } = parts;
  let first = 0;
  while (first < digits.length && digits.charCodeAt(first) === 48) first += 1;
  if (first === digits.length) return "0";
  let last = digits.length - 1;
  while (digits.charCodeAt(last) === 48) last -= 1; // stops at the first non-zero (exists: first < length)
  const trailing = digits.length - 1 - last;
  const e = BigInt(exp) - BigInt(fracLen) + BigInt(trailing);
  return `${neg ? "-" : ""}${digits.slice(first, last + 1)}e${e}`;
}

/** True when the mantissa of a lexeme has a non-zero digit (its value is not zero), without building its key. */
function hasNonZeroDigit(lexeme: string): boolean {
  const parts = splitNumberLexeme(lexeme);
  if (!parts) return false;
  for (let i = 0; i < parts.digits.length; i += 1) if (parts.digits.charCodeAt(i) !== 48) return true;
  return false;
}

/**
 * Why a number lexeme does not survive JSON.parse → JSON.stringify unchanged in VALUE, or null when it does. Spelling
 * may change (`1.0` → `1`, `1e3` → `1000`, `0.1` stays `0.1`): only the denoted decimal value matters. Rules:
 *  - finite after parse (an overflow becomes Infinity → `null` on save);
 *  - magnitude ≤ Number.MAX_SAFE_INTEGER (2^53 − 1): every double above it is an integer outside the safe range, which
 *    neighbouring integers collapse onto (9007199254740993 → …992) — refused even when this literal happens to be exact;
 *  - a zero value only from an all-zero mantissa, never negative (an underflow becomes 0, `-0` saves as `0`);
 *  - otherwise the exact decimal value must equal that of the parsed double (`0.1000000000000000000001` → `0.1`).
 */
export function mediaNumberLiteralProblem(lexeme: string): string | null {
  if (!splitNumberLexeme(lexeme)) return "不是有效的数字";
  const v = Number(lexeme);
  if (!Number.isFinite(v)) return "超出双精度范围（加载后会变成 null）";
  if (Math.abs(v) > Number.MAX_SAFE_INTEGER) return `超出安全整数范围 ±${Number.MAX_SAFE_INTEGER}（相邻整数在加载后无法区分）`;
  if (v === 0) {
    if (hasNonZeroDigit(lexeme)) return "过小，加载后会变成 0";
    if (lexeme.startsWith("-")) return "是负零（保存后会变成 0）";
    return null;
  }
  return decimalKey(String(v)) === decimalKey(lexeme) ? null : `精度超出双精度可表示范围（加载后会变成 ${String(v)}）`;
}

type LexProblem = { code: MediaErrorCode; reason: string };

/**
 * One NON-recursive pass over JSON text (iterative, O(n), constant stack): nesting depth (≤ MEDIA_JSON_MAX_DEPTH),
 * duplicate keys per object (compared decoded, `"a"` ≡ `"\u0061"`), and every number literal (see
 * `mediaNumberLiteralProblem`). Invalid JSON is left to JSON.parse (a malformed lexeme is not reported here).
 */
export function scanMediaJsonText(text: string, opts: { keysOnly?: boolean; depthOnly?: boolean } = {}): LexProblem | null {
  const stack: Array<Set<string> | null> = []; // a Set per open object, null per open array
  let expectKey = false;
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack[stack.length - 1];
      if (top && expectKey && !opts.depthOnly) {
        let key: string;
        try {
          key = JSON.parse(text.slice(i, j + 1)) as string;
        } catch {
          return null; // malformed string: JSON.parse reports it
        }
        if (top.has(key)) return { code: "BAD_JSON", reason: `媒体工程内容含重复键 ${JSON.stringify(key)}（加载时只会保留最后一个值）` };
        top.add(key);
        expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      let j = i + 1;
      while (j < text.length && /[0-9eE.+-]/.test(text[j]!)) j += 1;
      const lexeme = text.slice(i, j);
      if (!opts.keysOnly && !opts.depthOnly && JSON_NUMBER.test(lexeme)) {
        const problem = mediaNumberLiteralProblem(lexeme);
        if (problem) return { code: "BAD_VALUE", reason: `数字 ${lexeme.length > 40 ? `${lexeme.slice(0, 40)}…` : lexeme} ${problem}` };
      }
      i = j;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (!opts.keysOnly && stack.length >= MEDIA_JSON_MAX_DEPTH) return { code: "LIMIT", reason: `嵌套层级超过上限 ${MEDIA_JSON_MAX_DEPTH}` };
      stack.push(ch === "{" ? new Set() : null);
      expectKey = ch === "{";
    } else if (ch === "}" || ch === "]") {
      stack.pop();
      expectKey = false;
    } else if (ch === ",") {
      expectKey = stack[stack.length - 1] instanceof Set;
    }
    i += 1;
  }
  return null;
}

/** First duplicate key of any object in `text` (decoded, as `JSON.stringify(key)`); null when every key is distinct. */
export function findDuplicateJsonKey(text: string): string | null {
  const p = scanMediaJsonText(text, { keysOnly: true });
  const m = p?.code === "BAD_JSON" ? /重复键 (".*")（/.exec(p.reason) : null;
  return m ? m[1]! : null;
}

const TIMELINE_LISTS: ReadonlyArray<[string, (v: unknown) => unknown]> = [
  ["assets", normAsset],
  ["tracks", normTrack],
  ["clips", normClip],
  ["cues", normCue],
  ["cuts", normCut],
  ["transcripts", normTranscript],
];

/**
 * Raw shape of stored v2 JSON, checked BEFORE the lenient loader runs (which would silently drop or default what it
 * cannot read): top-level field types, a settings object, every timeline list present as an array whose entries
 * are either the canonical `null` sentinel or an entity the loader keeps as is (no entity / word silently lost).
 */
export function checkMediaV2Structure(raw: Record<string, unknown>): MediaValidation {
  const bad = (reason: string) => fail("BAD_SHAPE", reason);
  if (typeof raw.title !== "string") return bad("title 必须是字符串");
  for (const k of ["aspectRatio", "stylePreset"] as const) if (k in raw && typeof raw[k] !== "string") return bad(`${k} 必须是字符串`);
  if ("fps" in raw && !(typeof raw.fps === "number" && Number.isFinite(raw.fps))) return bad("fps 必须是数字");
  for (const k of ["characters", "scenes"] as const) {
    if (k in raw && !(Array.isArray(raw[k]) && (raw[k] as unknown[]).every(isObj))) return bad(`${k} 必须是对象数组`);
  }
  if ("renderedVideo" in raw && raw.renderedVideo !== null && !isObj(raw.renderedVideo)) return bad("renderedVideo 必须是对象或 null");
  const tl = raw.timeline;
  if (!isObj(tl)) return bad("timeline 必须是对象");
  const settings = tl.settings;
  if (!isObj(settings)) return bad("timeline.settings 必须是对象");
  for (const k of ["width", "height", "sampleRate"]) {
    if (!(typeof settings[k] === "number" && Number.isFinite(settings[k]))) return bad(`timeline.settings.${k} 必须是数字`);
  }
  for (const [name, norm] of TIMELINE_LISTS) {
    const list = tl[name];
    if (!Array.isArray(list)) return bad(`timeline.${name} 必须是数组`);
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      if (entry === null) {
        if (i === list.length - 1) continue; // the canonical sentinel: ONE null, closing the list
        return bad(`timeline.${name}[${i}] 为 null：只允许列表末尾的单个收尾标记`);
      }
      const kept = isObj(entry) ? norm(entry) : null;
      if (kept === null) return bad(`timeline.${name}[${i}] 不是有效的条目`);
      if (name === "transcripts" && (kept as MediaTranscript).words.length !== (entry.words as unknown[]).length) {
        return bad(`timeline.transcripts[${i}] 含无效的词条`);
      }
    }
  }
  // the v2 contract (enums, numeric ranges, nested fields): every submitted value must survive the loader exactly —
  // anything it would rewrite (fps 0 → 1, an unknown aspect → 16:9, width -1 → 16, a gain clamp) or drop (unknown
  // keys, a renderedVideo without a string url) is refused instead of being saved and silently changed on load
  // `raw` is the submission as parsed; the loader sees its cleaned copy (depth limit, forbidden keys), exactly as on load
  const loaded = normalizeProject(cleanJson(raw) as Record<string, unknown>, "未命名媒体工程", { keepDangling: true }) as unknown as Record<string, unknown>;
  // only the single trailing marker of a known timeline list is exempt (checked above); any other null is compared
  const lists = new Set(TIMELINE_LISTS.map(([n]) => n));
  const dropMarker = (k: string, v: unknown) => (lists.has(k) && Array.isArray(v) && v.length > 0 && v[v.length - 1] === null ? v.slice(0, -1) : v);
  const submitted = { ...raw, timeline: Object.fromEntries(Object.entries(tl).map(([k, v]) => [k, dropMarker(k, v)])) };
  const rewritten = firstRewrite(submitted, loaded, "");
  if (rewritten) return fail("BAD_VALUE", `${rewritten} 不符合 v2 工程契约（加载时会被改写或丢弃）`);
  return { ok: true };
}

/** First path where `submitted` differs from what the loader produced from it (null when every submitted value survives). */
function firstRewrite(submitted: unknown, loaded: unknown, at: string): string | null {
  const here = at || "工程";
  if (Array.isArray(submitted)) {
    if (!Array.isArray(loaded) || loaded.length !== submitted.length) return here;
    for (let i = 0; i < submitted.length; i += 1) {
      const hit = firstRewrite(submitted[i], loaded[i], `${at}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (isObj(submitted)) {
    if (!isObj(loaded)) return here;
    for (const [k, v] of Object.entries(submitted)) {
      const path = at ? `${at}.${k}` : k;
      if (v === undefined || !Object.prototype.hasOwnProperty.call(loaded, k)) return path;
      const hit = firstRewrite(v, loaded[k], path);
      if (hit) return hit;
    }
    return null;
  }
  // Object.is, and a submitted -0 is never accepted: it is stored as is but the project serializes it as 0 (a
  // rewrite), whether or not the loader keeps the sign. The one tolerated mismatch is a submitted +0 the loader
  // turned into -0: it serializes back to "0", so nothing observable changes
  if (Object.is(submitted, -0)) return here;
  return Object.is(submitted, loaded) || (Object.is(submitted, 0) && loaded === 0) ? null : here;
}

/**
 * Canonical text: top-level keys one per line (v1 fields first), each timeline entity on its own line, every
 * timeline array closed by a `null` sentinel so any subset of line-level reversions stays valid JSON.
 */
export function serializeMediaProject(p: MediaProjectV2): string {
  const t = p.timeline;
  const arr = (name: string, items: unknown[], last = false) => [
    `${JSON.stringify(name)}: [`,
    ...items.map((x) => `${line(x)},`),
    `null]${last ? "" : ","}`,
  ];
  return [
    "{",
    `"version": 2,`,
    `"title": ${JSON.stringify(p.title)},`,
    `"aspectRatio": ${JSON.stringify(p.aspectRatio)},`,
    `"stylePreset": ${JSON.stringify(p.stylePreset)},`,
    `"fps": ${p.fps},`,
    `"characters": ${JSON.stringify(p.characters)},`,
    `"renderedVideo": ${JSON.stringify(p.renderedVideo)},`,
    `"scenes": ${JSON.stringify(p.scenes)},`,
    `"timeline": {`,
    `"settings": ${line(t.settings)},`,
    ...arr("assets", t.assets),
    ...arr("tracks", t.tracks),
    ...arr("clips", t.clips),
    ...arr("cues", t.cues),
    ...arr("cuts", t.cuts),
    ...arr("transcripts", t.transcripts, true),
    "}",
    "}",
  ].join("\n");
}

/** Canonical form of arbitrary media content (server review hunks are computed on this). */
export function canonicalMediaContent(raw: string, fallbackTitle = "未命名媒体工程"): string {
  return serializeMediaProject(parseMediaContent(raw, fallbackTitle).project);
}

/**
 * The (v1-shaped) director studio saves its storyboard: merge it into the current project, keep the timeline, and
 * land a new director render on the director track.
 */
export function mergeStoryboardIntoMediaContent(currentContent: string, board: Record<string, unknown>): string {
  const cur = parseMediaContent(currentContent, typeof board.title === "string" ? board.title : undefined).project;
  const next = normalizeProject({ ...(cleanJson(board) as Record<string, unknown>), version: 2, timeline: cur.timeline }, cur.title);
  // the v1-shaped studio does not know AI scene animations: never drop them on its save
  const prevById = new Map(cur.scenes.map((s) => [s.id, s]));
  next.scenes = next.scenes.map((s) => {
    const prev = prevById.get(s.id);
    return prev && !("animation" in s) && prev.animation ? { ...s, animation: prev.animation } : s;
  });
  syncDirectorRenders(next);
  return serializeMediaProject(next);
}

/* ------------------------------------------------------------------ */
/* EDL: the ONE effective timeline (preview and export both use it)    */
/* ------------------------------------------------------------------ */

export interface EdlSegment {
  clipId: string;
  assetId: string;
  srcStartMs: number;
  srcEndMs: number;
  /** effective timeline position (after cuts) */
  startMs: number;
  gainDb: number;
}

export interface MediaEdl {
  tracks: Array<{ trackId: string; kind: "video" | "audio"; muted: boolean; segments: EdlSegment[] }>;
  cues: MediaCue[];
  /** removed intervals on the primary track, in uncut timeline coordinates, sorted */
  removed: Array<{ startMs: number; endMs: number }>;
  durationMs: number;
}

/** `[inMs,outMs]` minus the cut ranges (asset-relative), as sorted kept sub-ranges. */
export function subtractCuts(inMs: number, outMs: number, cuts: ReadonlyArray<{ startMs: number; endMs: number }>): Array<[number, number]> {
  const rel = cuts
    .filter((c) => c.endMs > inMs && c.startMs < outMs)
    .map((c) => [Math.max(inMs, c.startMs), Math.min(outMs, c.endMs)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  let cur = inMs;
  for (const [s, e] of rel) {
    if (s > cur) out.push([cur, s]);
    cur = Math.max(cur, e);
  }
  if (cur < outMs) out.push([cur, outMs]);
  return out;
}

export function computeEdl(p: MediaProjectV2): MediaEdl {
  const cutsByAsset = new Map<string, MediaCut[]>();
  for (const c of p.timeline.cuts) cutsByAsset.set(c.assetId, [...(cutsByAsset.get(c.assetId) ?? []), c]);
  const tracks: MediaEdl["tracks"] = [];
  let primary: { trackId: string; removed: MediaEdl["removed"] } | null = null;
  let durationMs = 0;
  for (const tr of p.timeline.tracks) {
    if (tr.kind === "subtitle") continue;
    const clips = p.timeline.clips.filter((c) => c.trackId === tr.id).sort((a, b) => a.startMs - b.startMs);
    const segments: EdlSegment[] = [];
    const removed: MediaEdl["removed"] = [];
    let shift = 0;
    for (const c of clips) {
      const kept = subtractCuts(c.inMs, c.outMs, cutsByAsset.get(c.assetId) ?? []);
      let cursor = c.startMs - shift;
      let prevSrc = c.inMs;
      for (const [s, e] of kept) {
        if (s > prevSrc) removed.push({ startMs: c.startMs + (prevSrc - c.inMs), endMs: c.startMs + (s - c.inMs) });
        segments.push({ clipId: c.id, assetId: c.assetId, srcStartMs: s, srcEndMs: e, startMs: cursor, gainDb: c.gainDb });
        cursor += e - s;
        prevSrc = e;
      }
      if (prevSrc < c.outMs) removed.push({ startMs: c.startMs + (prevSrc - c.inMs), endMs: c.startMs + (c.outMs - c.inMs) });
      shift += clipDurationMs(c) - kept.reduce((n, [s, e]) => n + (e - s), 0);
      durationMs = Math.max(durationMs, cursor);
    }
    tracks.push({ trackId: tr.id, kind: tr.kind, muted: tr.muted, segments });
    if (!primary && tr.kind === "video" && clips.length > 0) primary = { trackId: tr.id, removed };
  }
  if (!primary) {
    const firstAudio = tracks.find((t) => t.kind === "audio" && t.segments.length > 0);
    if (firstAudio) {
      // recompute removed for the audio track (cheap; rare)
      const sub = computeEdl({ ...p, timeline: { ...p.timeline, tracks: p.timeline.tracks.filter((t) => t.id === firstAudio.trackId).map((t) => ({ ...t, kind: "video" as const })) } });
      primary = { trackId: firstAudio.trackId, removed: sub.removed };
    }
  }
  const removed = primary?.removed ?? [];
  const edl: MediaEdl = { tracks, cues: [], removed, durationMs };
  for (const cue of [...p.timeline.cues].sort((a, b) => a.startMs - b.startMs)) {
    const kept = subtractCuts(cue.startMs, cue.endMs, removed);
    if (kept.length === 0) continue;
    const startMs = mapTimelineMs(edl, kept[0]![0]);
    const endMs = mapTimelineMs(edl, kept[kept.length - 1]![1]);
    if (endMs <= startMs) continue;
    edl.cues.push({ ...cue, startMs, endMs });
    edl.durationMs = Math.max(edl.durationMs, endMs);
  }
  return edl;
}

/** Uncut timeline position → effective position (time inside a removed interval maps to its start). */
export function mapTimelineMs(edl: Pick<MediaEdl, "removed">, ms: number): number {
  let shift = 0;
  for (const r of edl.removed) {
    if (r.startMs >= ms) break;
    shift += Math.min(ms, r.endMs) - r.startMs;
  }
  return ms - shift;
}

/* ------------------------------------------------------------------ */
/* Video track priority (preview and export share it)                  */
/* ------------------------------------------------------------------ */

/** A stretch of the output picture taken from one segment of one track. */
export interface VideoSpan {
  trackId: string;
  clipId: string;
  assetId: string;
  /** effective (cut) timeline */
  startMs: number;
  endMs: number;
  /** source position at `startMs` */
  srcStartMs: number;
}

/**
 * The ONE picture rule: at every instant the top-most (first in `timeline.tracks`) unmuted video track that has a
 * picture-bearing segment there wins; lower tracks show through wherever the upper ones are empty. Gaps are black.
 * The monitor shows `videoSpanAt(spans, t)` and the exporter concatenates exactly these spans.
 */
export function flattenVideoSpans(edl: Pick<MediaEdl, "tracks">, hasPicture: (assetId: string) => boolean): VideoSpan[] {
  const layers = edl.tracks
    .filter((t) => t.kind === "video" && !t.muted)
    .map((t) => ({ trackId: t.trackId, segs: t.segments.filter((s) => s.srcEndMs > s.srcStartMs && hasPicture(s.assetId)) }))
    .filter((t) => t.segs.length > 0);
  const bounds = new Set<number>();
  for (const t of layers) for (const s of t.segs) bounds.add(s.startMs).add(s.startMs + (s.srcEndMs - s.srcStartMs));
  const points = [...bounds].sort((a, b) => a - b);
  const cursor = layers.map(() => 0);
  const out: VideoSpan[] = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [a, b] = [points[i]!, points[i + 1]!];
    let pick: VideoSpan | null = null;
    for (let li = 0; li < layers.length && !pick; li += 1) {
      const segs = layers[li]!.segs;
      while (cursor[li]! < segs.length && segs[cursor[li]!]!.startMs + (segs[cursor[li]!]!.srcEndMs - segs[cursor[li]!]!.srcStartMs) <= a) cursor[li]! += 1;
      const s = segs[cursor[li]!];
      if (s && s.startMs <= a) pick = { trackId: layers[li]!.trackId, clipId: s.clipId, assetId: s.assetId, startMs: a, endMs: b, srcStartMs: s.srcStartMs + (a - s.startMs) };
    }
    if (!pick) continue;
    const prev = out[out.length - 1];
    if (prev && prev.clipId === pick.clipId && prev.trackId === pick.trackId && prev.endMs === a && prev.srcStartMs + (a - prev.startMs) === pick.srcStartMs) prev.endMs = b;
    else out.push(pick);
  }
  return out;
}

/** Sorted, with time-and-source-contiguous neighbours merged. */
function mergePieces(list: ReadonlyArray<{ startMs: number; endMs: number; srcStartMs: number }>): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  for (const x of [...list].sort((a, b) => a.startMs - b.startMs)) {
    const last = out[out.length - 1];
    if (last && last[1] === x.startMs && last[2] + (last[1] - last[0]) === x.srcStartMs) last[1] = x.endMs;
    else out.push([x.startMs, x.endMs, x.srcStartMs]);
  }
  return out;
}

/** The span (and source position) showing at effective time `ms`, or null for black. */
export function videoSpanAt(spans: readonly VideoSpan[], ms: number): (VideoSpan & { srcMs: number }) | null {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid]!;
    if (ms < s.startMs) hi = mid - 1;
    else if (ms >= s.endMs) lo = mid + 1;
    else return { ...s, srcMs: s.srcStartMs + (ms - s.startMs) };
  }
  return null;
}

export interface LosslessExportPlan {
  assetId: string;
  /** source ranges of the one asset, in output order (concat inpoint / outpoint) */
  segments: Array<{ srcStartMs: number; srcEndMs: number }>;
  durationMs: number;
}

/**
 * Stream copy is possible only when the output is literally "pieces of one video file in order": a single
 * video/render asset fills the picture from 0 to the end with no gap, everything audible is that same asset at the
 * same positions with 0 dB gain, and nothing is burned in. Anything composed (gaps, images, other tracks, gain,
 * subtitles) → null → re-encode.
 */
export function planLosslessExport(p: MediaProjectV2, edl: MediaEdl, opts: { subtitles: boolean }): LosslessExportPlan | null {
  if (opts.subtitles || edl.durationMs <= 0) return null;
  const assets = new Map(p.timeline.assets.map((a) => [a.id, a]));
  const spans = flattenVideoSpans(edl, (id) => Boolean(assets.get(id)?.hasVideo));
  if (spans.length === 0) return null;
  const asset = assets.get(spans[0]!.assetId);
  if (!asset || (asset.kind !== "video" && asset.kind !== "render")) return null;
  let at = 0;
  for (const s of spans) {
    if (s.assetId !== asset.id || s.startMs !== at) return null;
    at = s.endMs;
  }
  if (at !== edl.durationMs) return null;
  const audible: Array<{ startMs: number; endMs: number; srcStartMs: number }> = [];
  for (const t of edl.tracks) {
    if (t.muted) continue;
    for (const s of t.segments) {
      if (!assets.get(s.assetId)?.hasAudio) continue;
      if (s.assetId !== asset.id || s.gainDb !== 0) return null;
      audible.push({ startMs: s.startMs, endMs: s.startMs + (s.srcEndMs - s.srcStartMs), srcStartMs: s.srcStartMs });
    }
  }
  // everything audible must be exactly the picture pieces (same positions, same source time), or silence
  if (audible.length > 0 && JSON.stringify(mergePieces(audible)) !== JSON.stringify(mergePieces(spans))) return null;
  const segments: LosslessExportPlan["segments"] = [];
  for (const s of spans) {
    const last = segments[segments.length - 1];
    const srcEnd = s.srcStartMs + (s.endMs - s.startMs);
    if (last && last.srcEndMs === s.srcStartMs) last.srcEndMs = srcEnd;
    else segments.push({ srcStartMs: s.srcStartMs, srcEndMs: srcEnd });
  }
  return { assetId: asset.id, segments, durationMs: edl.durationMs };
}

/** Where the source file can be cut exactly by a stream copy (from ffprobe packet timestamps, ms from 0). */
export interface CutBoundaries {
  assetDurationMs: number;
  /** pts of video key frames */
  keyframesMs: readonly number[];
  /** pts of audio packets (each one also ends the previous packet); null when the file has no audio */
  audioPacketsMs: readonly number[] | null;
}

function nearAny(sorted: readonly number[], ms: number, tol: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = sorted[mid]!;
    if (Math.abs(v - ms) <= tol) return true;
    if (v < ms) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/**
 * A lossless plan may only be stream-copied when every cut is exact: each segment STARTS on a video key frame (a copy
 * from a non-key frame decodes back to the previous key frame and brings removed pictures back) and ENDS on a key
 * frame or the end of the file; with audio, both ends also sit on an audio packet boundary. Anything else (or no
 * boundary data) → false → re-encode.
 */
export function losslessCutsExact(plan: Pick<LosslessExportPlan, "segments">, b: CutBoundaries, tolMs = 1): boolean {
  const kf = [...b.keyframesMs].filter(Number.isFinite).sort((x, y) => x - y);
  if (kf.length === 0 || plan.segments.length === 0) return false;
  const audio = b.audioPacketsMs ? [...b.audioPacketsMs].filter(Number.isFinite).sort((x, y) => x - y) : null;
  if (audio && audio.length === 0) return false;
  const isEnd = (ms: number) => Math.abs(ms - b.assetDurationMs) <= tolMs;
  for (const s of plan.segments) {
    if (!(s.srcEndMs > s.srcStartMs)) return false;
    if (!nearAny(kf, s.srcStartMs, tolMs)) return false;
    if (!isEnd(s.srcEndMs) && !nearAny(kf, s.srcEndMs, tolMs)) return false;
    if (audio) {
      if (!nearAny(audio, s.srcStartMs, tolMs)) return false;
      if (!isEnd(s.srcEndMs) && !nearAny(audio, s.srcEndMs, tolMs)) return false;
    }
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Transcript → cuts, silences, subtitles                              */
/* ------------------------------------------------------------------ */

/** Deleted words → merged asset-relative ranges (words adjacent in the transcript merge into one range). */
export function cutsForDeletedWords(
  transcript: MediaTranscript,
  wordIds: Iterable<string>,
  opts: { mergeGapMs?: number } = {},
): Array<{ startMs: number; endMs: number; wordIds: string[] }> {
  const gap = opts.mergeGapMs ?? 120;
  const del = new Set(wordIds);
  const out: Array<{ startMs: number; endMs: number; wordIds: string[] }> = [];
  let cur: { startMs: number; endMs: number; wordIds: string[] } | null = null;
  let prevDeleted = false;
  for (const w of transcript.words) {
    if (!del.has(w.id)) {
      prevDeleted = false;
      continue;
    }
    if (cur && (prevDeleted || w.startMs - cur.endMs <= gap)) {
      cur.endMs = Math.max(cur.endMs, w.endMs);
      cur.wordIds.push(w.id);
    } else {
      cur = { startMs: w.startMs, endMs: w.endMs, wordIds: [w.id] };
      out.push(cur);
    }
    prevDeleted = true;
  }
  return out;
}

/** Peaks (absolute amplitude 0..1, `peaksPerSecond` samples/s) → padded silent ranges in ms. */
export function detectSilences(
  peaks: { peaksPerSecond: number; values: ArrayLike<number> },
  opts: { thresholdDb?: number; minMs?: number; padMs?: number } = {},
): Array<{ startMs: number; endMs: number }> {
  const threshold = Math.pow(10, (opts.thresholdDb ?? -40) / 20);
  const minMs = opts.minMs ?? 350;
  const padMs = opts.padMs ?? 80;
  const msPer = 1000 / Math.max(1, peaks.peaksPerSecond);
  const out: Array<{ startMs: number; endMs: number }> = [];
  let start = -1;
  const flush = (endIdx: number) => {
    if (start < 0) return;
    const s = Math.round(start * msPer);
    const e = Math.round(endIdx * msPer);
    if (e - s >= minMs && e - s > 2 * padMs) out.push({ startMs: s + padMs, endMs: e - padMs });
    start = -1;
  };
  for (let i = 0; i < peaks.values.length; i += 1) {
    if (Math.abs(peaks.values[i]!) < threshold) {
      if (start < 0) start = i;
    } else flush(i);
  }
  flush(peaks.values.length);
  return out;
}

const SENTENCE_END = /[。！？!?；;…]$|[.,，、]$/;

/** Subtitle cues (uncut timeline coordinates) from an asset's transcript, skipping cut words. */
export function subtitlesFromTranscript(
  p: MediaProjectV2,
  assetId: string,
  opts: { maxChars?: number; maxGapMs?: number } = {},
): Array<{ startMs: number; endMs: number; text: string }> {
  const transcript = p.timeline.transcripts.find((t) => t.assetId === assetId);
  if (!transcript) return [];
  const maxChars = opts.maxChars ?? 42;
  const maxGap = opts.maxGapMs ?? 1500;
  const cuts = p.timeline.cuts.filter((c) => c.assetId === assetId);
  const clips = p.timeline.clips.filter((c) => c.assetId === assetId).sort((a, b) => a.startMs - b.startMs);
  const toTimeline = (ms: number): number | null => {
    const c = clips.find((x) => ms >= x.inMs && ms <= x.outMs);
    return c ? c.startMs + (ms - c.inMs) : null;
  };
  const out: Array<{ startMs: number; endMs: number; text: string }> = [];
  let cur: { startMs: number; endMs: number; text: string } | null = null;
  let lastSrcEnd = 0;
  /** silence between two kept words, measured AFTER cuts (cut time is not a pause) */
  const effectiveGap = (from: number, to: number) =>
    to - from - cuts.reduce((n, c) => n + Math.max(0, Math.min(to, c.endMs) - Math.max(from, c.startMs)), 0);
  const latin = (s: string) => /^[A-Za-z0-9]/.test(s);
  for (const w of transcript.words) {
    if (cuts.some((c) => w.startMs >= c.startMs && w.endMs <= c.endMs)) continue;
    const s = toTimeline(w.startMs);
    const e = toTimeline(w.endMs);
    if (s === null || e === null) continue;
    const text = w.text.trim();
    if (!text) continue;
    if (cur && (effectiveGap(lastSrcEnd, w.startMs) > maxGap || (cur.text + text).length > maxChars)) cur = null;
    lastSrcEnd = w.endMs;
    if (!cur) {
      cur = { startMs: s, endMs: e, text };
      out.push(cur);
    } else {
      cur.text += latin(text) && latin(cur.text.slice(-1)) ? ` ${text}` : text;
      cur.endMs = e;
    }
    if (SENTENCE_END.test(text)) cur = null;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Review hunks → timeline ghost overlay                               */
/* ------------------------------------------------------------------ */

export interface MediaHunkTarget {
  coll: "assets" | "tracks" | "clips" | "cues" | "cuts" | "transcripts" | "project";
  id: string;
  trackId?: string;
  startMs?: number;
  endMs?: number;
  label: string;
}

function entityOfLine(text: string): Record<string, unknown> | null {
  const t = text.trim().replace(/,$/, "");
  if (!t.startsWith("{")) return null;
  try {
    const v = JSON.parse(t) as unknown;
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** Which entity (and time range on which track) a canonical-content line hunk touches. */
export function describeMediaHunk(h: Pick<InlineDiffHunk, "before" | "after">, p: MediaProjectV2): MediaHunkTarget {
  const lines = [...h.after.split("\n"), ...h.before.split("\n")];
  for (const l of lines) {
    const e = entityOfLine(l);
    if (!e) continue;
    const id = typeof e.id === "string" ? e.id : typeof e.assetId === "string" && Array.isArray(e.words) ? e.assetId : "";
    const prefix = id.split("_")[0];
    if (Array.isArray(e.words)) return { coll: "transcripts", id, label: `逐字稿 · ${id}` };
    if (prefix === "clp") {
      const s = Number(e.startMs);
      return { coll: "clips", id, trackId: String(e.trackId), startMs: s, endMs: s + Number(e.outMs) - Number(e.inMs), label: `片段 ${id}` };
    }
    if (prefix === "cue") return { coll: "cues", id, trackId: String(e.trackId), startMs: Number(e.startMs), endMs: Number(e.endMs), label: `字幕「${String(e.text ?? "").slice(0, 20)}」` };
    if (prefix === "cut") {
      const assetId = String(e.assetId);
      const clip = p.timeline.clips.find((c) => c.assetId === assetId && Number(e.startMs) < c.outMs && Number(e.endMs) > c.inMs);
      const startMs = clip ? clip.startMs + Math.max(0, Number(e.startMs) - clip.inMs) : Number(e.startMs);
      const endMs = clip ? clip.startMs + Math.min(clip.outMs, Number(e.endMs)) - clip.inMs : Number(e.endMs);
      return { coll: "cuts", id, ...(clip ? { trackId: clip.trackId } : {}), startMs, endMs, label: e.reason === "silence" ? "去气口" : "删字剪辑" };
    }
    if (prefix === "trk") return { coll: "tracks", id, trackId: id, label: `轨道 ${String(e.name ?? id)}` };
    if (prefix === "ast") return { coll: "assets", id, label: `素材 ${String(e.name ?? id)}` };
  }
  return { coll: "project", id: "project", label: "工程设置 / 分镜" };
}
