import { renderAvatarSvg } from "grok-bot-avatar-engine";
import { Users } from "lucide-react";
import { BotAvatar, botLook, type BotAvatarSource } from "./avatar";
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
  const shown = Math.min(count, GROUP_AVATAR_FACES) as 2 | 3 | 4;
  const face = Math.round(size * PACK_SCALE[shown]);
  const far = size - face;
  const corners: [number, number][] =
    shown === 2 ? [[0, 0], [far, far]]
      : shown === 3 ? [[0, 0], [far, 0], [Math.round(far / 2), far]]
        : [[0, 0], [far, 0], [0, far], [far, far]];
  return corners.map(([left, top]) => ({ left, top, size: face }));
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

function cutoutFor(faces: readonly Face[], index: number, ring: number): string | undefined {
  const own = faces[index];
  const front = faces.slice(index + 1);
  if (!own || front.length === 0) return undefined;
  const { left, top, size } = own.box;
  const strokeWidth = round(Math.max(1.5, ring * 2));
  const mascots = front
    .filter((f) => f.outline !== null)
    .map((f) => {
      // Strip fills/strokes from inner paths and apply crisp vector non-scaling-stroke cutout (zero jagged blur edges)
      const vectorCut = (f.outline ?? "")
        .replace(/\sfill="[^"]*"/g, "")
        .replace(/\sstroke="[^"]*"/g, "")
        .replace(/\sstroke-width="[^"]*"/g, "")
        .replace(
          /<path\b/g,
          `<path fill="#000" stroke="#000" stroke-width="${strokeWidth}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"`,
        );
      return `<svg x="${f.box.left - left}" y="${f.box.top - top}" width="${f.box.size}" height="${f.box.size}" overflow="visible">${vectorCut}</svg>`;
    });
  const photos = front
    .filter((f) => f.outline === null)
    .map(({ slot }) => `<circle cx="${slot.left + slot.size / 2 - left}" cy="${slot.top + slot.size / 2 - top}" r="${slot.size / 2 + ring}" fill="#000"/>`);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size * MASK_SCALE}" height="${size * MASK_SCALE}" viewBox="0 0 ${size} ${size}" shape-rendering="geometricPrecision">` +
    `<defs><mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">` +
    `<rect width="${size}" height="${size}" fill="#fff"/>` +
    (mascots.length ? `<g>${mascots.join("")}</g>` : "") +
    photos.join("") +
    `</mask></defs><rect width="${size}" height="${size}" mask="url(#cut)"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const outlineCache = new Map<string, string | null>();
const cutoutCache = new Map<string, string | undefined>();

function hasPhoto(bot: BotAvatarSource): boolean {
  return Boolean(bot.avatarUrl) && bot.avatarCrop !== "mascot";
}

function outlineOf(bot: BotAvatarSource, size: number, id: string): string | null {
  if (hasPhoto(bot)) return null;
  const look = botLook(bot);
  const seed = bot.id || bot.agentId || bot.name || "bot";
  const key = JSON.stringify([seed, look.shape, look.ink, size, id]);
  if (!outlineCache.has(key)) {
    let outline: string | null = null;
    try {
      outline = mascotOutline(
        renderAvatarSvg({ agentId: seed, seed, shape: look.shape, color: look.ink, state: "happy", size, isStatic: true, id }),
      );
    } catch {
      outline = null;
    }
    outlineCache.set(key, outline);
  }
  return outlineCache.get(key) ?? null;
}

export interface GroupAvatarProps {
  members: readonly BotAvatarSource[];
  size: number;
  label?: string;
  className?: string;
}

export function GroupAvatar({ members, size, label, className }: GroupAvatarProps) {
  const shown = members.slice(0, GROUP_AVATAR_FACES);
  const slots = slotsFor(shown.length, size);
  const ring = Math.max(1, size / 16);
  const faces: Face[] = shown.map((bot, i) => {
    const slot = slots[i]!;
    const fill = hasPhoto(bot) ? 1 : MASCOT_FILL;
    const box = shown.length === 1 ? slot : boxFor(slot, fill);
    return { slot, box, outline: i === 0 ? null : outlineOf(bot, box.size, `group-face-${i}`) };
  });
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full", className)}
      style={{ width: size, height: size, background: shown.length === 0 ? "var(--bg-raised)" : undefined }}
    >
      {shown.length === 0 ? <Users size={Math.round(size * 0.5)} style={{ color: "var(--ink-tertiary)" }} /> : null}
      {shown.map((bot, i) => {
        const { box } = faces[i]!;
        const key = JSON.stringify([shown.map((b) => b.id).slice(i), ring, size]);
        if (!cutoutCache.has(key)) cutoutCache.set(key, cutoutFor(faces, i, ring));
        const cutout = cutoutCache.get(key);
        return (
          <span
            key={bot.id ?? i}
            className="absolute flex"
            style={{
              left: box.left,
              top: box.top,
              width: box.size,
              height: box.size,
              ...(cutout
                ? {
                    maskImage: cutout,
                    WebkitMaskImage: cutout,
                    maskSize: "100% 100%",
                    WebkitMaskSize: "100% 100%",
                    maskRepeat: "no-repeat",
                    WebkitMaskRepeat: "no-repeat",
                  }
                : {}),
            }}
          >
            <BotAvatar bot={bot} state="happy" size={box.size} fill={MASCOT_FILL} playing={false} staticOnly bleed={false} />
          </span>
        );
      })}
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
    <span className={cn("relative inline-flex shrink-0", className)} style={{ width: size, height: size }}>
      {avatarUrl ? (
        <img src={avatarUrl} alt={name} className="h-full w-full object-cover" style={{ borderRadius: "32%" }} />
      ) : (
        <span
          className="flex h-full w-full items-center justify-center"
          style={{ borderRadius: "32%", background: "var(--bg-raised)", color: "var(--ink-secondary)", fontSize: Math.round(size * 0.36), fontWeight: 550, letterSpacing: "-0.02em" }}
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
            border: "2px solid var(--bg-panel)",
          }}
        />
      ) : null}
    </span>
  );
}
