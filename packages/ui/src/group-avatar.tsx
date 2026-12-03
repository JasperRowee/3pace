import { useId } from "react";
import { renderAvatarSvg } from "grok-bot-avatar-engine";
import { Users } from "lucide-react";
import { botLook, type BotAvatarSource } from "./avatar";
import { cn } from "./cn";

/* A group's composite face: its first four bots overlapping, each cut out of the ones behind it along
   its own outline so the background shows between them. */

export const GROUP_AVATAR_FACES = 4;

type Slot = { left: number; top: number; size: number };
type Face = { slot: Slot; box: Slot; outline: string | null };

const OVERLAP = 0.24;
const PACK_SCALE: Record<2 | 3 | 4, number> = {
  2: 1 / (1 + (1 - OVERLAP) / Math.SQRT2),
  3: 1 / (2 - OVERLAP),
  4: 1 / (2 - OVERLAP),
};
/** How much of its box a generated mascot's body spans. */
const MASCOT_FILL = 0.6;
const MASK_SCALE = 4;

function slotsFor(count: number, size: number): Slot[] {
  if (count <= 0) return [];
  if (count === 1) return [{ left: 0, top: 0, size }];
  // Keep a small optical safe margin so tall/pointed shapes (star, clover, etc.) never clip at top/bottom
  const pad = Math.max(1.5, Math.round(size * 0.055));
  const usable = Math.max(8, size - pad * 2);
  const shown = Math.min(count, GROUP_AVATAR_FACES) as 2 | 3 | 4;
  const face = Math.round(usable * PACK_SCALE[shown]);
  const far = usable - face;
  const corners: [number, number][] =
    shown === 2 ? [[0, 0], [far, far]]
      : shown === 3 ? [[0, 0], [far, 0], [Math.round(far / 2), far]]
        : [[0, 0], [far, 0], [0, far], [far, far]];
  return corners.map(([left, top]) => ({ left: pad + left, top: pad + top, size: face }));
}

function boxFor(slot: Slot, fill: number): Slot {
  const size = Math.round(slot.size / fill);
  const inset = (size - slot.size) / 2;
  return { left: slot.left - inset, top: slot.top - inset, size };
}

function mascotOutline(svg: string): string {
  return svg
    .replace(/ mask="url\(#[^)]*\)"/g, "")
    .replace(/<path d="(M[^Z"]*Z)[^"]*"([^>]*?) fill-rule="evenodd"/g, '<path d="$1"$2');
}

const round = (v: number) => Math.round(v * 1000) / 1000;

const mascotSvgCache = new Map<string, string>();
const outlineCache = new Map<string, string | null>();

function hasPhoto(bot: BotAvatarSource): boolean {
  return Boolean(bot.avatarUrl) && bot.avatarCrop !== "mascot";
}

function mascotSvgOf(bot: BotAvatarSource, size: number, id: string): string {
  const look = botLook(bot);
  const seed = bot.id || bot.agentId || bot.name || "bot";
  const key = JSON.stringify([seed, look.shape, look.ink, size, id]);
  if (!mascotSvgCache.has(key)) {
    let svg = "";
    try {
      svg = renderAvatarSvg({
        agentId: seed,
        seed,
        shape: look.shape,
        color: look.ink,
        state: "happy",
        size,
        isStatic: true,
        id,
      });
    } catch {
      svg = "";
    }
    mascotSvgCache.set(key, svg);
  }
  return mascotSvgCache.get(key) ?? "";
}

function outlineOf(bot: BotAvatarSource, size: number, id: string): string | null {
  if (hasPhoto(bot)) return null;
  const look = botLook(bot);
  const seed = bot.id || bot.agentId || bot.name || "bot";
  const key = JSON.stringify([seed, look.shape, look.ink, size, id]);
  if (!outlineCache.has(key)) {
    const raw = mascotSvgOf(bot, size, id);
    outlineCache.set(key, raw ? mascotOutline(raw) : null);
  }
  return outlineCache.get(key) ?? null;
}

/** Builds a native inline SVG cutout path string for mask layers (zero CSS data-URI bitmap resampling). */
function buildNativeMaskContent(
  faces: readonly Face[],
  index: number,
  ring: number,
  canvasSize: number,
): string | null {
  const front = faces.slice(index + 1);
  if (front.length === 0) return null;
  const strokeWidth = round(Math.max(1.6, ring * 2));
  const mascots = front
    .filter((f) => f.outline !== null)
    .map((f) => {
      const vectorCut = (f.outline ?? "")
        .replace(/\sfill="[^"]*"/g, "")
        .replace(/\sstroke="[^"]*"/g, "")
        .replace(/\sstroke-width="[^"]*"/g, "")
        .replace(
          /<path\b/g,
          `<path fill="#000" stroke="#000" stroke-width="${strokeWidth}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"`,
        );
      return `<svg x="${f.box.left}" y="${f.box.top}" width="${f.box.size}" height="${f.box.size}" overflow="visible">${vectorCut}</svg>`;
    });
  const photos = front
    .filter((f) => f.outline === null)
    .map(
      ({ slot }) =>
        `<circle cx="${slot.left + slot.size / 2}" cy="${slot.top + slot.size / 2}" r="${slot.size / 2 + ring}" fill="#000"/>`,
    );
  const maskPad = Math.round(canvasSize * 0.3);
  const maskSpan = Math.round(canvasSize * 1.6);
  return (
    `<rect x="${-maskPad}" y="${-maskPad}" width="${maskSpan}" height="${maskSpan}" fill="#fff"/>` +
    (mascots.length ? `<g>${mascots.join("")}</g>` : "") +
    photos.join("")
  );
}

export interface GroupAvatarProps {
  members: readonly BotAvatarSource[];
  size: number;
  label?: string;
  className?: string;
}

export function GroupAvatar({ members, size, label, className }: GroupAvatarProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const shown = members.slice(0, GROUP_AVATAR_FACES);
  const slots = slotsFor(shown.length, size);
  const ring = Math.max(1.1, size / 16);
  const faces: Face[] = shown.map((bot, i) => {
    const slot = slots[i]!;
    const fill = hasPhoto(bot) ? 1 : MASCOT_FILL;
    const box = shown.length === 1 ? slot : boxFor(slot, fill);
    return { slot, box, outline: i === 0 ? null : outlineOf(bot, box.size, `gf-${uid}-${i}`) };
  });

  if (shown.length === 0) {
    return (
      <span
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full", className)}
        style={{
          position: "relative",
          display: "inline-flex",
          flexShrink: 0,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "9999px",
          width: size,
          height: size,
          background: "var(--bg-raised, var(--m-subtle))",
        }}
      >
        <Users size={Math.round(size * 0.5)} style={{ color: "var(--ink-tertiary, var(--m-ink-3))" }} />
      </span>
    );
  }

  // Render entire composite group avatar inside ONE native inline <svg> with native <defs><mask>
  // so WebKit/iOS WKWebView composites transparent cutouts at full 3x Retina vector anti-aliasing.
  const defsHtml: string[] = [];
  const layersHtml: string[] = [];

  shown.forEach((bot, i) => {
    const { box, slot } = faces[i]!;
    const maskId = `gmask-${uid}-${i}`;
    const maskInner = buildNativeMaskContent(faces, i, ring, size);
    if (maskInner) {
      const maskPad = Math.round(size * 0.3);
      const maskSpan = Math.round(size * 1.6);
      defsHtml.push(
        `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="${-maskPad}" y="${-maskPad}" width="${maskSpan}" height="${maskSpan}">${maskInner}</mask>`,
      );
    }
    const maskAttr = maskInner ? ` mask="url(#${maskId})"` : "";

    if (hasPhoto(bot) && bot.avatarUrl) {
      const clipId = `gclip-${uid}-${i}`;
      const cx = slot.left + slot.size / 2;
      const cy = slot.top + slot.size / 2;
      const r = slot.size / 2;
      defsHtml.push(`<clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`);
      const safeHref = bot.avatarUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
      layersHtml.push(
        `<g${maskAttr}><image href="${safeHref}" x="${slot.left}" y="${slot.top}" width="${slot.size}" height="${slot.size}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})"/></g>`,
      );
    } else {
      const rawSvg = mascotSvgOf(bot, box.size, `ga-${uid}-${i}`);
      layersHtml.push(
        `<g${maskAttr}><svg x="${box.left}" y="${box.top}" width="${box.size}" height="${box.size}" overflow="visible">${rawSvg}</svg></g>`,
      );
    }
  });

  const innerSvgHtml = `${defsHtml.length ? `<defs>${defsHtml.join("")}</defs>` : ""}${layersHtml.join("")}`;

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full", className)}
      style={{
        position: "relative",
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "9999px",
        width: size,
        height: size,
        overflow: "visible",
      }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="geometricPrecision"
        style={{ width: size, height: size, display: "block", overflow: "visible" }}
        dangerouslySetInnerHTML={{ __html: innerSvgHtml }}
      />
    </span>
  );
}

export interface PersonAvatarProps {
  name: string;
  avatarUrl?: string | null;
  size: number;
  online?: boolean;
  className?: string;
}

/** A person: their photo, or their initials on a quiet disc. */
export function PersonAvatar({ name, avatarUrl, size, online, className }: PersonAvatarProps) {
  const initials = name.trim().slice(0, 2).toUpperCase() || "?";
  const dot = Math.max(7, Math.round(size * 0.24));
  return (
    <span
      className={cn("relative inline-flex shrink-0", className)}
      style={{ position: "relative", display: "inline-flex", flexShrink: 0, width: size, height: size }}
    >
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt={name}
          className="h-full w-full object-cover"
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", borderRadius: "32%" }}
        />
      ) : (
        <span
          className="flex h-full w-full items-center justify-center"
          style={{
            display: "flex",
            width: "100%",
            height: "100%",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: "32%",
            background: "var(--bg-raised, var(--m-subtle))",
            color: "var(--ink-secondary, var(--m-ink-2))",
            fontSize: Math.round(size * 0.36),
            fontWeight: 550,
            letterSpacing: "-0.02em",
          }}
        >
          {initials}
        </span>
      )}
      {online ? (
        <span
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: dot,
            height: dot,
            borderRadius: "50%",
            background: "var(--status-online)",
            border: "2px solid var(--bg-panel, var(--m-surface))",
          }}
        />
      ) : null}
    </span>
  );
}
