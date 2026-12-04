import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import {
  colorValue, createAvatar, pinnedColor, resolveAvatar, STATES,
  type AvatarController, type AvatarShape,
} from "grok-bot-avatar-engine";
import {
  avatarCropRadius, clampAvatarFocus, clampAvatarZoom, extraAvatarColorValue, MAUS_STATES,
  type BotAvatarCrop, type MausMotion, type MausState,
} from "@3pace/shared";
import { cn } from "./cn";

const ENGINE_STATES = new Set<string>(STATES);
const MAUS_STATE_SET = new Set<string>(MAUS_STATES);
const BODY_DISSOLVING_STATES = new Set<string>([
  "thinking", "orbit", "radar", "progress", "spawning", "dictating",
  "sending", "receiving", "uploading", "bouncing", "writing", "alerting", "powering-down",
]);
const MOTION_DURATION_MS = 1400;
/** The engine's own sprite coverage; left at default. */
const DEFAULT_FILL = 0.6;
/** How far a lone mascot is drawn past its box: the body then spans about 80% of the size in list views. */
const BLEED = 1.32;

const MOTION_PRESETS: Record<
  Exclude<MausMotion, "none">,
  { state: MausState; poke?: "spin" | "nod" | "bounce"; blink?: boolean }
> = {
  arrive: { state: "waking", poke: "bounce" },
  switch: { state: "spawning", poke: "spin" },
  customize: { state: "curious", poke: "nod" },
  alert: { state: "alerting", poke: "bounce" },
  thinking: { state: "thinking" },
  working: { state: "working" },
  launch: { state: "bouncing", poke: "bounce" },
  success: { state: "proud", poke: "nod" },
  celebrate: { state: "celebrate", poke: "spin" },
  blink: { state: "happy", blink: true },
  surprise: { state: "surprised", poke: "bounce" },
  failure: { state: "sad" },
};

export interface BotAvatarSource {
  id?: string;
  agentId?: string;
  name?: string;
  avatarShape?: string | null;
  avatarColor?: string | null;
  avatarCrop?: BotAvatarCrop | null;
  avatarUrl?: string | null;
  avatarZoom?: number | null;
  avatarFocusX?: number | null;
  avatarFocusY?: number | null;
  mascotExpression?: MausState | string | null;
  busy?: boolean;
  currentActivity?: string | null;
}

export interface BotLook {
  shape: AvatarShape;
  color: string;
  ink: string;
}

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_RGB_COLOR_RE = /^rgba?\([^<>'";]+\)$/;

function resolveColorHex(raw?: string | null): string | null {
  const c = raw?.trim();
  if (!c) return null;
  return (
    colorValue(c) ??
    extraAvatarColorValue(c) ??
    (SAFE_HEX_COLOR_RE.test(c) || SAFE_RGB_COLOR_RE.test(c) ? c : null)
  );
}

export function botLook(bot?: BotAvatarSource | string | null): BotLook {
  if (typeof bot === "string") {
    const resolved = resolveAvatar(bot || "bot-default");
    const color = pinnedColor(resolved.shape) ?? resolved.color;
    return { shape: resolved.shape, color, ink: resolveColorHex(color) ?? "#18181b" };
  }
  const seed = bot?.id || bot?.agentId || bot?.name || "bot-default";
  // Omit avatarColor when calling resolveAvatar so extra colors never hit upstream `gn`
  const base = resolveAvatar({ agentId: seed, avatarShape: bot?.avatarShape ?? undefined });
  const pinned = pinnedColor(base.shape);
  const customHex = resolveColorHex(bot?.avatarColor);
  const color = pinned ?? (customHex && bot?.avatarColor ? bot.avatarColor : base.color);
  const ink = (pinned ? resolveColorHex(pinned) : customHex) ?? resolveColorHex(base.color) ?? "#18181b";
  return { shape: base.shape, color, ink };
}

export function botInk(botOrColor?: BotAvatarSource | string | null, shapeOverride?: string | null): string {
  const pinned = shapeOverride ? pinnedColor(shapeOverride) : null;
  if (pinned) return resolveColorHex(pinned) ?? "#FF6700";
  if (typeof botOrColor === "string") return resolveColorHex(botOrColor) ?? botLook(botOrColor).ink;
  return botOrColor ? botLook(botOrColor).ink : "#18181b";
}

export function stateForBot(
  bot?: Pick<BotAvatarSource, "busy" | "currentActivity" | "mascotExpression"> | null,
): MausState {
  if (!bot) return "idle";
  if (bot.busy) {
    if (bot.mascotExpression === "working" || bot.mascotExpression === "thinking") return bot.mascotExpression;
    const act = bot.currentActivity?.trim() ?? "";
    return act && !/think|plan|reason|analyz/i.test(act) ? "working" : "thinking";
  }
  const expr = bot.mascotExpression;
  if (expr && MAUS_STATE_SET.has(expr) && !BODY_DISSOLVING_STATES.has(expr)) {
    return expr as MausState;
  }
  return "idle";
}

export interface GrokAvatarProps {
  agentId?: string;
  shape?: string | null;
  color?: string | null;
  state?: MausState | string | null;
  motion?: MausMotion | null;
  motionKey?: string | number;
  size?: number;
  fill?: number;
  playing?: boolean;
  staticOnly?: boolean;
  followPointer?: boolean;
  emphasized?: boolean;
  className?: string;
  style?: CSSProperties;
  title?: string;
}

export function GrokAvatar({
  agentId = "grok-bot", shape, color, state = "idle", motion, motionKey,
  size = 32, fill = DEFAULT_FILL, playing = true, staticOnly = false,
  followPointer = false, emphasized = false, className, style, title,
}: GrokAvatarProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<AvatarController | null>(null);
  const svgId = `tp-av-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [motionState, setMotionState] = useState<MausState | null>(null);

  const look = botLook({ agentId, avatarShape: shape ?? undefined, avatarColor: color ?? undefined });
  const baseState = state && ENGINE_STATES.has(state) ? state : "idle";
  const effectiveState = motionState ?? baseState;

  // Mount using the engine's own fill, rebuilt whenever the look or size changes, with only the state followed live.
  // Passing `fill` or pushing `body` through update() left the mesh clipped to a corner of its box.
  const isStatic = staticOnly || !playing;
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    el.replaceChildren();
    let ctrl: AvatarController | null = null;
    try {
      ctrl = createAvatar(el, {
        id: svgId, agentId, seed: agentId, shape: look.shape, color: look.ink, state: effectiveState,
        size, isStatic, isFollowingPointer: !isStatic && followPointer, isEmphasized: emphasized,
        ...(fill !== DEFAULT_FILL ? { fill } : {}),
      } as Parameters<typeof createAvatar>[1]);
    } catch {
      ctrl = null;
    }
    ctrlRef.current = ctrl;
    return () => {
      ctrlRef.current = null;
      try {
        ctrl?.destroy();
      } catch {
        /* already gone */
      }
      el.replaceChildren();
    };
    // the state is followed below; rebuild only when the look changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svgId, agentId, look.shape, look.ink, size, fill, isStatic, followPointer, emphasized]);

  useEffect(() => {
    try {
      ctrlRef.current?.setState(effectiveState);
    } catch {
      /* renderer not ready */
    }
  }, [effectiveState]);

  useEffect(() => {
    if (!motion || motion === "none") {
      setMotionState(null);
      return;
    }
    const preset = MOTION_PRESETS[motion];
    if (!preset) return;
    setMotionState(preset.state);
    // poke() reaches an undefined upstream helper (`ra`) and throws inside React's commit, blanking the page;
    // blink() goes through the same frame path. The state change alone carries the motion.
    const timer = window.setTimeout(() => setMotionState(null), MOTION_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [motion, motionKey]);

  return (
    <div
      ref={hostRef}
      title={title}
      aria-hidden={title ? undefined : true}
      className={cn("tp-grok-avatar", className)}
      style={{ width: size, height: size, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", ...style }}
    />
  );
}

export interface BotAvatarProps {
  bot?: BotAvatarSource | null;
  size?: number;
  state?: MausState | string | null;
  motion?: MausMotion | null;
  motionKey?: string | number;
  crop?: BotAvatarCrop | null;
  avatarUrl?: string | null;
  zoom?: number;
  focusX?: number;
  focusY?: number;
  fill?: number;
  playing?: boolean;
  staticOnly?: boolean;
  followPointer?: boolean;
  showBusyDot?: boolean;
  /** Draw the mascot past its box so its body, not its padding, fills the size. Off inside a group face. */
  bleed?: boolean;
  /** Override or suppress (`null` / `""`) the native browser tooltip. Defaults to `bot?.name`. */
  title?: string | null;
  className?: string;
  onClick?: () => void;
}

export function BotAvatar({
  bot, size = 32, state, motion, motionKey, crop, avatarUrl, zoom, focusX, focusY,
  fill = DEFAULT_FILL, playing = true, staticOnly = false, followPointer = false, showBusyDot = false,
  bleed = true, title, className, onClick,
}: BotAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const resolvedUrl = avatarUrl ?? bot?.avatarUrl ?? null;
  const resolvedCrop: BotAvatarCrop = crop ?? bot?.avatarCrop ?? (resolvedUrl ? "circle" : "mascot");

  useEffect(() => {
    setImgFailed(false);
  }, [resolvedUrl]);

  const look = botLook(bot);
  const derivedState = state ?? stateForBot(bot);
  const useCustomImage = resolvedCrop !== "mascot" && Boolean(resolvedUrl) && !imgFailed;
  const safeZoom = clampAvatarZoom(zoom ?? bot?.avatarZoom ?? 1);
  const safeX = clampAvatarFocus(focusX ?? bot?.avatarFocusX ?? 0.5);
  const safeY = clampAvatarFocus(focusY ?? bot?.avatarFocusY ?? 0.5);
  const dotSize = Math.max(7, Math.round(size * 0.24));

  const resolvedTitle = title === undefined ? bot?.name : (title || undefined);

  return (
    <span
      onClick={onClick}
      title={resolvedTitle}
      className={cn("tp-bot-avatar", className)}
      style={{ position: "relative", width: size, height: size, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: onClick ? "pointer" : undefined }}
    >
      {useCustomImage && resolvedUrl ? (
        <span style={{ width: size, height: size, borderRadius: avatarCropRadius(resolvedCrop), overflow: "hidden", border: "0.5px solid var(--edge-hairline)", background: "var(--bg-subtle)", display: "block" }}>
          <img
            src={resolvedUrl}
            alt={bot?.name ?? "Bot"}
            onError={() => setImgFailed(true)}
            style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: `${Math.round(safeX * 100)}% ${Math.round(safeY * 100)}%`, transform: safeZoom > 1 ? `scale(${safeZoom})` : undefined, display: "block" }}
          />
        </span>
      ) : (
        <GrokAvatar
          agentId={bot?.id || bot?.agentId || bot?.name || "bot"}
          shape={look.shape} color={look.ink} state={derivedState}
          motion={motion} motionKey={motionKey} size={bleed ? Math.round(size * BLEED) : size} fill={fill}
          playing={playing} staticOnly={staticOnly} followPointer={followPointer}
          style={bleed ? { margin: -Math.round((size * (BLEED - 1)) / 2) } : undefined}
        />
      )}
      {showBusyDot && bot?.busy ? (
        <span style={{ position: "absolute", right: -1, bottom: -1, width: dotSize, height: dotSize, borderRadius: "50%", background: "var(--status-online)", border: "1.5px solid var(--bg-canvas)" }} />
      ) : null}
    </span>
  );
}
