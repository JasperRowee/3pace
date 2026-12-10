/**
 * Track 8 · director "code-driven" scene animation.
 *
 * A scene may carry `animation`: declarative layers (text / rect / ellipse) with keyframes. The AI writes it as
 * structured data (`upsert_scene` via media_apply_ops, reviewed like every other edit); nothing is ever evaluated.
 * ONE model feeds both outputs:
 *  - the editor preview samples it per frame on a canvas (`sampleSceneAnimation`), and
 *  - the director render compiles it to an ASS script burned by libass (`sceneAnimationToAss`).
 * Interpolation is identical on both sides: position is linear (ASS `\move`), scale / rotation / opacity follow
 * the libass `\t(t1,t2,accel,…)` power curve `progress^accel` (linear 1 · in 2 · out 0.5).
 *
 * Pure module: no I/O, no DOM.
 */

export type SceneAnimEase = "linear" | "in" | "out";
export type SceneAnimLayerKind = "text" | "rect" | "ellipse";

export interface SceneAnimKey {
  atMs: number;
  x: number;
  y: number;
  opacity: number;
  scale: number;
  rotate: number;
  /** easing of the segment that ENDS at this key */
  ease: SceneAnimEase;
}

export interface SceneAnimLayer {
  id: string;
  kind: SceneAnimLayerKind;
  text?: string;
  fill: string;
  fontSize: number;
  w: number;
  h: number;
  keyframes: SceneAnimKey[];
}

export interface SceneAnimation {
  v: 1;
  durationMs: number;
  background?: string;
  layers: SceneAnimLayer[];
}

export interface SampledLayer {
  id: string;
  kind: SceneAnimLayerKind;
  text: string;
  fill: string;
  fontSize: number;
  w: number;
  h: number;
  x: number;
  y: number;
  opacity: number;
  scale: number;
  rotate: number;
}

export const SCENE_ANIMATION_LIMITS = { layers: 32, keyframes: 64, textMax: 200, durationMaxMs: 60_000, coordMax: 100_000 } as const;

const ACCEL: Record<SceneAnimEase, number> = { linear: 1, in: 2, out: 0.5 };
const HEX = /^#[0-9A-Fa-f]{6}$/;
const LAYER_ID = /^[A-Za-z0-9_-]{1,40}$/;

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
function num(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function normKey(v: unknown): SceneAnimKey | null {
  if (!isObj(v)) return null;
  const C = SCENE_ANIMATION_LIMITS.coordMax;
  return {
    atMs: Math.round(num(v.atMs, 0, SCENE_ANIMATION_LIMITS.durationMaxMs, 0)),
    x: Math.round(num(v.x, -C, C, 0) * 100) / 100,
    y: Math.round(num(v.y, -C, C, 0) * 100) / 100,
    opacity: num(v.opacity, 0, 1, 1),
    scale: num(v.scale, 0.01, 20, 1),
    rotate: num(v.rotate, -3600, 3600, 0),
    ease: v.ease === "in" || v.ease === "out" ? v.ease : "linear",
  };
}

function normLayer(v: unknown, i: number): SceneAnimLayer | null {
  if (!isObj(v)) return null;
  if (v.kind !== "text" && v.kind !== "rect" && v.kind !== "ellipse") return null;
  const keyframes = (Array.isArray(v.keyframes) ? v.keyframes : [])
    .slice(0, SCENE_ANIMATION_LIMITS.keyframes)
    .map(normKey)
    .filter((k): k is SceneAnimKey => k !== null)
    .sort((a, b) => a.atMs - b.atMs);
  if (keyframes.length === 0) return null;
  const layer: SceneAnimLayer = {
    id: typeof v.id === "string" && LAYER_ID.test(v.id) ? v.id : `l${i}`,
    kind: v.kind,
    fill: typeof v.fill === "string" && HEX.test(v.fill) ? v.fill.toUpperCase() : "#FFFFFF",
    fontSize: Math.round(num(v.fontSize, 8, 400, 48)),
    w: Math.round(num(v.w, 1, 8192, 100)),
    h: Math.round(num(v.h, 1, 8192, 100)),
    keyframes,
  };
  if (v.kind === "text") layer.text = typeof v.text === "string" ? v.text.slice(0, SCENE_ANIMATION_LIMITS.textMax) : "";
  return layer;
}

/** Untrusted (AI / file) animation → normalized model, or null when it is not an animation object at all. */
export function normalizeSceneAnimation(raw: unknown): SceneAnimation | null {
  if (!isObj(raw) || !Array.isArray(raw.layers)) return null;
  const layers = raw.layers
    .slice(0, SCENE_ANIMATION_LIMITS.layers * 4)
    .map(normLayer)
    .filter((l): l is SceneAnimLayer => l !== null)
    .slice(0, SCENE_ANIMATION_LIMITS.layers);
  const lastKey = layers.reduce((m, l) => Math.max(m, l.keyframes[l.keyframes.length - 1]!.atMs), 0);
  const out: SceneAnimation = { v: 1, durationMs: Math.round(num(raw.durationMs, 100, SCENE_ANIMATION_LIMITS.durationMaxMs, Math.max(3000, lastKey))), layers };
  if (typeof raw.background === "string" && HEX.test(raw.background)) out.background = raw.background.toUpperCase();
  return out;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Layer state at scene-relative `tMs` (held before the first and after the last key). */
export function sampleSceneAnimation(anim: SceneAnimation, tMs: number): SampledLayer[] {
  return anim.layers.map((l) => {
    const ks = l.keyframes;
    let a = ks[0]!;
    let b = a;
    let lin = 0;
    if (tMs >= ks[ks.length - 1]!.atMs) a = b = ks[ks.length - 1]!;
    else if (tMs > ks[0]!.atMs) {
      const i = ks.findIndex((k) => k.atMs > tMs);
      a = ks[i - 1]!;
      b = ks[i]!;
      lin = (tMs - a.atMs) / Math.max(1, b.atMs - a.atMs);
    }
    const eased = Math.pow(lin, ACCEL[b.ease]);
    return {
      id: l.id,
      kind: l.kind,
      text: l.text ?? "",
      fill: l.fill,
      fontSize: l.fontSize,
      w: l.w,
      h: l.h,
      x: lerp(a.x, b.x, lin),
      y: lerp(a.y, b.y, lin),
      opacity: lerp(a.opacity, b.opacity, eased),
      scale: lerp(a.scale, b.scale, eased),
      rotate: lerp(a.rotate, b.rotate, eased),
    };
  });
}

/* ---------------- ASS (libass) compilation ---------------- */

function assTime(ms: number): string {
  const cs = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(cs / 360_000);
  const m = Math.floor((cs % 360_000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const r = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(r).padStart(2, "0")}`;
}

/** Text body for an ASS event: no override blocks, no escapes, no line breaks. */
export function escapeAssText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[{}]/g, "")
    .replace(/\\/g, "＼")
    .trim();
}

const f2 = (n: number) => String(Math.round(n * 100) / 100);
const alpha = (opacity: number) => Math.round((1 - opacity) * 255).toString(16).toUpperCase().padStart(2, "0");
/** #RRGGBB → &HBBGGRR& */
const assColor = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();

function drawing(l: SceneAnimLayer): string {
  const { w, h } = l;
  if (l.kind === "rect") return `m 0 0 l ${w} 0 ${w} ${h} 0 ${h}`;
  const k = 0.5523;
  const [rx, ry] = [w / 2, h / 2];
  const p = (x: number, y: number) => `${f2(x)} ${f2(y)}`;
  return [
    `m ${p(rx, 0)}`,
    `b ${p(rx + rx * k, 0)} ${p(w, ry - ry * k)} ${p(w, ry)}`,
    `b ${p(w, ry + ry * k)} ${p(rx + rx * k, h)} ${p(rx, h)}`,
    `b ${p(rx - rx * k, h)} ${p(0, ry + ry * k)} ${p(0, ry)}`,
    `b ${p(0, ry - ry * k)} ${p(rx - rx * k, 0)} ${p(rx, 0)}`,
  ].join(" ");
}

const transformTags = (k: Pick<SceneAnimKey, "scale" | "rotate" | "opacity">) =>
  `\\fscx${f2(k.scale * 100)}\\fscy${f2(k.scale * 100)}\\frz${f2(-k.rotate)}\\alpha&H${alpha(k.opacity)}&`;

function layerEvents(l: SceneAnimLayer, layerIdx: number, offsetMs: number, durationMs: number): string[] {
  const body = l.kind === "text" ? escapeAssText(l.text ?? "") : drawing(l);
  if (!body) return [];
  const tags = (pos: string, extra: string) => `\\an5${pos}\\bord0\\shad0\\1c${assColor(l.fill)}${l.kind === "text" ? `\\fs${l.fontSize}` : ""}${extra}`;
  const text = (pos: string, extra: string) => (l.kind === "text" ? `{${tags(pos, extra)}}${body}` : `{${tags(pos, extra)}\\p1}${body}{\\p0}`);
  const ev = (s: number, e: number, t: string) => `Dialogue: ${layerIdx},${assTime(offsetMs + s)},${assTime(offsetMs + e)},Default,,0,0,0,,${t}`;
  const ks = l.keyframes;
  const out: string[] = [];
  const first = ks[0]!;
  const last = ks[ks.length - 1]!;
  const hold = (k: SceneAnimKey) => `\\pos(${f2(k.x)},${f2(k.y)})`;
  if (first.atMs > 0) out.push(ev(0, Math.min(first.atMs, durationMs), text(hold(first), transformTags(first))));
  for (let i = 1; i < ks.length; i += 1) {
    const [a, b] = [ks[i - 1]!, ks[i]!];
    if (a.atMs >= durationMs) break;
    const end = Math.min(b.atMs, durationMs);
    if (end <= a.atMs) continue;
    const span = b.atMs - a.atMs;
    // a truncated event (scene shorter than the key) keeps the key's timing explicitly
    const move = `\\move(${f2(a.x)},${f2(a.y)},${f2(b.x)},${f2(b.y)}${end < b.atMs ? `,0,${span}` : ""})`;
    out.push(ev(a.atMs, end, text(move, `${transformTags(a)}\\t(0,${span},${ACCEL[b.ease]},${transformTags(b)})`)));
  }
  if (last.atMs < durationMs) out.push(ev(last.atMs, durationMs, text(hold(last), transformTags(last))));
  return out;
}

/** Compiles scene animations (each at its timeline offset) into one ASS script. User text stays plain text. */
export function sceneAnimationToAss(items: ReadonlyArray<{ animation: SceneAnimation; offsetMs: number; durationMs?: number }>, opts: { width: number; height: number }): string {
  const head = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${Math.round(opts.width)}`,
    `PlayResY: ${Math.round(opts.height)}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,PingFang SC,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const events: string[] = [];
  for (const it of items) {
    const dur = Math.max(1, Math.round(it.durationMs ?? it.animation.durationMs));
    it.animation.layers.forEach((l, i) => events.push(...layerEvents(l, i, Math.max(0, Math.round(it.offsetMs)), dur)));
  }
  return `${[...head, ...events].join("\n")}\n`;
}
