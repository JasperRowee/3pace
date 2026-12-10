import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import {
  avatarCropRadius,
  clampAvatarFocus,
  clampAvatarZoom,
  MAUS_STATES,
  parseLivingAvatarSpec,
  type BotAvatarCrop,
  type BotTurnPhase,
  type LivingAccessory,
  type LivingPalette,
  type LivingPaletteId,
  type LivingPattern,
  type MausMotion,
  type MausState,
  type ThreePaceShape,
} from "@3pace/shared";
import { cn } from "./cn";
import {
  createThreePaceBotController,
  hashSeed,
  normalizeBotState,
  renderThreePaceBotSvg,
  resolveColorHex,
  type ThreePaceBotController,
} from "./threePaceBotEngine";

const MAUS_STATE_SET = new Set<string>(MAUS_STATES);
const BODY_DISSOLVING_STATES = new Set<string>([
  "thinking", "orbit", "radar", "progress", "spawning", "dictating",
  "sending", "receiving", "uploading", "bouncing", "writing", "alerting", "powering-down",
]);
const MOTION_DURATION_MS = 1400;
/** Full-bleed living block fill ratio (94% optical fullness). */
const DEFAULT_FILL = 0.94;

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
  turnPhase?: BotTurnPhase | null;
  currentActivity?: string | null;
}

export interface BotLook {
  shape: ThreePaceShape;
  pattern: LivingPattern;
  accessories: LivingAccessory[];
  accessory: LivingAccessory;
  glasses: boolean;
  color: LivingPaletteId;
  palette: LivingPalette;
  ink: string;
}

export function botLook(bot?: BotAvatarSource | string | null): BotLook {
  if (typeof bot === "string") {
    const seed = bot || "bot-default";
    const spec = parseLivingAvatarSpec(null, null, seed);
    return {
      shape: spec.shape,
      pattern: spec.pattern,
      accessories: spec.accessories,
      accessory: spec.accessory,
      glasses: spec.glasses,
      color: spec.paletteId,
      palette: spec.palette,
      ink: spec.palette.c1,
    };
  }
  const seed = bot?.id || bot?.agentId || bot?.name || "bot-default";
  const spec = parseLivingAvatarSpec(bot?.avatarShape, bot?.avatarColor, seed);
  return {
    shape: spec.shape,
    pattern: spec.pattern,
    accessories: spec.accessories,
    accessory: spec.accessory,
    glasses: spec.glasses,
    color: spec.paletteId,
    palette: spec.palette,
    ink: spec.palette.c1,
  };
}

export function botInk(botOrColor?: BotAvatarSource | string | null, _shapeOverride?: string | null): string {
  if (typeof botOrColor === "string") {
    return resolveColorHex(botOrColor) ?? botLook(botOrColor).ink;
  }
  return botOrColor ? botLook(botOrColor).ink : "#181A20";
}

export function avatarStateForTurnPhase(phase?: BotTurnPhase | null): MausState | null {
  switch (phase) {
    case "queued":
      return "queued";
    case "reading":
      return "searching";
    case "editing":
    case "testing":
      return "working";
    case "delegating":
      return "handoff";
    case "waiting_approval":
      return "approval";
    case "accepted":
    case "starting":
    case "thinking":
      return "thinking";
    default:
      return null;
  }
}

export function stateForBot(
  bot?: Pick<BotAvatarSource, "busy" | "turnPhase" | "currentActivity" | "mascotExpression"> | null,
): MausState {
  if (!bot) return "idle";
  const phaseState = avatarStateForTurnPhase(bot.turnPhase);
  if (phaseState) return phaseState;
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
  agentId = "grok-bot",
  shape,
  color,
  state = "idle",
  motion,
  motionKey,
  size = 32,
  fill = DEFAULT_FILL,
  playing = true,
  staticOnly = false,
  followPointer = false,
  emphasized: _emphasized = false,
  className,
  style,
  title,
}: GrokAvatarProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<ThreePaceBotController | null>(null);
  const [motionState, setMotionState] = useState<MausState | null>(null);
  const [hovered, setHovered] = useState(false);

  const spec = useMemo(
    () => parseLivingAvatarSpec(shape, color, agentId),
    [shape, color, agentId],
  );
  const effectiveCoreState = normalizeBotState(motionState ?? state ?? "idle");
  // Avoid spinning up live rAF controllers on small idle/sleeping list avatars unless hovered, busy, or tracking pointer
  const isQuietSmall =
    size <= 40 &&
    (effectiveCoreState === "idle" || effectiveCoreState === "sleeping") &&
    !hovered &&
    !followPointer &&
    !motionState;
  const isStatic = staticOnly || !playing || isQuietSmall;
  const idleDelaySec = useMemo(
    () => -(((hashSeed(agentId) % 380) / 100)).toFixed(2),
    [agentId],
  );

  const accessoriesKey = spec.accessories.join("+");

  // Fast zero-timer static SVG when staticOnly or paused
  const staticSvg = useMemo(() => {
    if (!isStatic) return "";
    return renderThreePaceBotSvg({
      seed: agentId,
      shape: spec.shape,
      pattern: spec.pattern,
      accessories: spec.accessories,
      accessory: spec.accessory,
      glasses: spec.glasses,
      color: spec.paletteId,
      state: effectiveCoreState,
      size,
      fill,
    });
  }, [isStatic, agentId, spec.shape, spec.pattern, accessoriesKey, spec.accessory, spec.glasses, spec.paletteId, effectiveCoreState, size, fill]);

  useEffect(() => {
    if (isStatic) return;
    const el = hostRef.current;
    if (!el) return;
    const ctrl = createThreePaceBotController(el, {
      seed: agentId,
      shape: spec.shape,
      pattern: spec.pattern,
      palette: spec.palette,
      accessories: spec.accessories,
      accessory: spec.accessory,
      glasses: spec.glasses,
      ink: spec.palette.c1,
      state: effectiveCoreState,
      size,
      fill,
      isStatic: false,
      followPointer,
      interactive: true,
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrlRef.current = null;
      ctrl.destroy();
    };
    // Shape, pattern, palette, accessories, state, and size flow through live setters below
    // so switching shapes performs a smooth 60fps liquid morph without recreating the SVG!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStatic, agentId, followPointer]);

  useEffect(() => {
    if (isStatic) return;
    ctrlRef.current?.setSpec({
      shape: spec.shape,
      pattern: spec.pattern,
      palette: spec.palette,
      accessories: spec.accessories,
      accessory: spec.accessory,
      glasses: spec.glasses,
    });
  }, [isStatic, spec.shape, spec.pattern, spec.palette, accessoriesKey, spec.accessory, spec.glasses]);

  useEffect(() => {
    if (isStatic) return;
    ctrlRef.current?.setSize(size);
  }, [isStatic, size]);

  useEffect(() => {
    if (isStatic) return;
    ctrlRef.current?.setState(effectiveCoreState);
  }, [isStatic, effectiveCoreState]);

  useEffect(() => {
    if (!motion || motion === "none") {
      setMotionState(null);
      return;
    }
    const preset = MOTION_PRESETS[motion];
    if (!preset) return;
    setMotionState(preset.state);
    if (!isStatic && preset.poke) {
      ctrlRef.current?.poke(preset.poke);
    }
    const timer = window.setTimeout(() => setMotionState(null), MOTION_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [motion, motionKey, isStatic]);

  if (isStatic) {
    const canHoverWake = !staticOnly && playing;
    return (
      <div
        title={title}
        aria-hidden={title ? undefined : true}
        className={cn("tp-grok-avatar", !playing && "tp-grok-avatar--paused", className)}
        onMouseEnter={canHoverWake ? () => setHovered(true) : undefined}
        onMouseLeave={canHoverWake ? () => setHovered(false) : undefined}
        style={
          {
            width: size,
            height: size,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            "--tp-avatar-delay": `${idleDelaySec}s`,
            ...style,
          } as CSSProperties
        }
        dangerouslySetInnerHTML={{ __html: staticSvg }}
      />
    );
  }

  return (
    <div
      ref={hostRef}
      title={title}
      aria-hidden={title ? undefined : true}
      className={cn("tp-grok-avatar", className)}
      onMouseEnter={() => {
        setHovered(true);
        ctrlRef.current?.setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
        ctrlRef.current?.setHovered(false);
      }}
      style={
        {
          width: size,
          height: size,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          "--tp-avatar-delay": `${idleDelaySec}s`,
          ...style,
        } as CSSProperties
      }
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
  /** Kept for backwards compatibility; Living Shapes already fill 94% of their frame cleanly. */
  bleed?: boolean;
  /** Override or suppress (`null` / `""`) the native browser tooltip. Defaults to `bot?.name`. */
  title?: string | null;
  className?: string;
  onClick?: () => void;
}

export function BotAvatar({
  bot,
  size = 32,
  state,
  motion,
  motionKey,
  crop,
  avatarUrl,
  zoom,
  focusX,
  focusY,
  fill = DEFAULT_FILL,
  playing = true,
  staticOnly = false,
  followPointer = false,
  showBusyDot = false,
  bleed: _bleed = true,
  title,
  className,
  onClick,
}: BotAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const resolvedUrl = avatarUrl ?? bot?.avatarUrl ?? null;
  const resolvedCrop: BotAvatarCrop = crop ?? bot?.avatarCrop ?? (resolvedUrl ? "circle" : "mascot");

  useEffect(() => {
    setImgFailed(false);
  }, [resolvedUrl]);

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
      className={cn("tp-bot-avatar", !playing && "tp-bot-avatar--paused", className)}
      style={{
        position: "relative",
        width: size,
        height: size,
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: onClick ? "pointer" : undefined,
      }}
    >
      {useCustomImage && resolvedUrl ? (
        <span
          style={{
            width: size,
            height: size,
            borderRadius: avatarCropRadius(resolvedCrop),
            overflow: "hidden",
            border: "0.5px solid var(--edge-hairline)",
            background: "var(--bg-subtle)",
            display: "block",
          }}
        >
          <img
            src={resolvedUrl}
            alt={bot?.name ?? "Bot"}
            onError={() => setImgFailed(true)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: `${Math.round(safeX * 100)}% ${Math.round(safeY * 100)}%`,
              transform: safeZoom > 1 ? `scale(${safeZoom})` : undefined,
              display: "block",
            }}
          />
        </span>
      ) : (
        <GrokAvatar
          agentId={bot?.id || bot?.agentId || bot?.name || "bot"}
          shape={bot?.avatarShape}
          color={bot?.avatarColor}
          state={derivedState}
          motion={motion}
          motionKey={motionKey}
          size={size}
          fill={fill}
          playing={playing}
          staticOnly={staticOnly}
          followPointer={followPointer}
        />
      )}
      {showBusyDot && bot?.busy ? (
        <span
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: dotSize,
            height: dotSize,
            borderRadius: "50%",
            background: "var(--status-online)",
            border: "1.5px solid var(--bg-canvas)",
          }}
        />
      ) : null}
    </span>
  );
}
