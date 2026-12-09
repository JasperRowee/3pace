import { useEffect, useId, useMemo, useState } from "react";
import { Users } from "lucide-react";
import { botLook, type BotAvatarSource } from "./avatar";
import { cn } from "./cn";
import {
  getShapeRadii,
  radiiToPath,
  renderLivingBgSvg,
  renderLivingFaceSvg,
  renderLivingNeckSvg,
} from "./threePaceBotEngine";

export const GROUP_AVATAR_FACES = 4;

interface MondrianTile {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  s: number;
}

const SQUIRCLE_CLIP_PATH_D = radiiToPath(getShapeRadii("squircle"));

function tilesForCount(count: number): { tiles: readonly MondrianTile[]; seams: string } {
  if (count === 1) {
    return {
      tiles: [{ x: 0, y: 0, w: 100, h: 100, cx: 50, cy: 48, s: 1.0 }],
      seams: "",
    };
  }
  if (count === 2) {
    return {
      tiles: [
        { x: 0, y: 0, w: 50, h: 100, cx: 26, cy: 50, s: 0.62 },
        { x: 50, y: 0, w: 50, h: 100, cx: 74, cy: 50, s: 0.62 },
      ],
      seams: `<line x1="50" y1="0" x2="50" y2="100" stroke="#ffffff" stroke-width="2.2"/>`,
    };
  }
  if (count === 3) {
    return {
      tiles: [
        { x: 0, y: 0, w: 52, h: 100, cx: 27, cy: 50, s: 0.64 },
        { x: 52, y: 0, w: 48, h: 50, cx: 75, cy: 27, s: 0.52 },
        { x: 52, y: 50, w: 48, h: 50, cx: 75, cy: 73, s: 0.52 },
      ],
      seams:
        `<line x1="52" y1="0" x2="52" y2="100" stroke="#ffffff" stroke-width="2"/>` +
        `<line x1="52" y1="50" x2="100" y2="50" stroke="#ffffff" stroke-width="2"/>`,
    };
  }
  return {
    tiles: [
      { x: 0, y: 0, w: 50, h: 50, cx: 26, cy: 27, s: 0.54 },
      { x: 50, y: 0, w: 50, h: 50, cx: 74, cy: 27, s: 0.54 },
      { x: 0, y: 50, w: 50, h: 50, cx: 26, cy: 73, s: 0.54 },
      { x: 50, y: 50, w: 50, h: 50, cx: 74, cy: 73, s: 0.54 },
    ],
    seams:
      `<line x1="50" y1="0" x2="50" y2="100" stroke="#ffffff" stroke-width="2"/>` +
      `<line x1="0" y1="50" x2="100" y2="50" stroke="#ffffff" stroke-width="2"/>`,
  };
}

function hasPhoto(bot: BotAvatarSource): boolean {
  return Boolean(bot.avatarUrl) && bot.avatarCrop !== "mascot";
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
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

  const innerSvgHtml = useMemo(() => {
    if (shown.length === 0) return "";
    const outerClipId = `ga-sq-${uid}`;
    const { tiles, seams } = tilesForCount(shown.length);
    const extraDefs: string[] = [];

    const tilesMarkup = tiles
      .map((t, i) => {
        const bot = shown[i]!;
        if (hasPhoto(bot) && bot.avatarUrl) {
          const tileClipId = `ga-tile-${uid}-${i}`;
          extraDefs.push(
            `<clipPath id="${tileClipId}"><rect x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}"/></clipPath>`,
          );
          const safeHref = escapeXmlAttr(bot.avatarUrl);
          return `<image href="${safeHref}" x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${tileClipId})"/>`;
        }

        const look = botLook(bot);
        const pal = look.palette;
        if (shown.length === 1) {
          return (
            renderLivingBgSvg(look.pattern, pal) +
            renderLivingNeckSvg(pal, look.accessories) +
            renderLivingFaceSvg(pal, "idle", look.accessories)
          );
        }

        const tileClipId = `ga-tile-bg-${uid}-${i}`;
        extraDefs.push(
          `<clipPath id="${tileClipId}"><rect x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}"/></clipPath>`,
        );
        const coverScale = Math.max(t.w / 100, t.h / 100);
        const tx = t.x + t.w / 2 - 50 * coverScale;
        const ty = t.y + t.h / 2 - 50 * coverScale;
        const bgMarkup =
          `<g clip-path="url(#${tileClipId})">` +
          `<g transform="translate(${tx.toFixed(2)}, ${ty.toFixed(2)}) scale(${coverScale.toFixed(4)})">` +
          renderLivingBgSvg(look.pattern, pal) +
          `</g></g>`;

        const re = +(9.5 * t.s).toFixed(2);
        const rp = +(5.0 * t.s).toFixed(2);
        const gap = +(12.0 * t.s).toFixed(2);
        const stroke = pal.dark ? "#F5C451" : pal.ink;
        const accSet = new Set(look.accessories);

        let faceAccessoryMarkup = "";
        if (accSet.has("blush")) {
          const bxOff = gap + re * 0.65;
          const by = +(t.cy + re * 1.05).toFixed(2);
          const brx = +(re * 0.62).toFixed(2);
          const bry = +(re * 0.36).toFixed(2);
          faceAccessoryMarkup +=
            `<ellipse cx="${(t.cx - bxOff).toFixed(2)}" cy="${by}" rx="${brx}" ry="${bry}" fill="#FF7B9C" opacity="0.56"/>` +
            `<ellipse cx="${(t.cx + bxOff).toFixed(2)}" cy="${by}" rx="${brx}" ry="${bry}" fill="#FF7B9C" opacity="0.56"/>`;
        }
        if (accSet.has("glasses") || look.glasses) {
          faceAccessoryMarkup +=
            `<g fill="none" stroke="${stroke}" stroke-width="${(2.8 * t.s).toFixed(2)}">` +
            `<circle cx="${(t.cx - gap).toFixed(2)}" cy="${t.cy}" r="${(re * 1.18).toFixed(2)}"/>` +
            `<circle cx="${(t.cx + gap).toFixed(2)}" cy="${t.cy}" r="${(re * 1.18).toFixed(2)}"/>` +
            `<line x1="${(t.cx - gap + re * 1.18).toFixed(2)}" y1="${t.cy}" x2="${(t.cx + gap - re * 1.18).toFixed(2)}" y2="${t.cy}"/>` +
            `</g>`;
        }
        if (accSet.has("shades")) {
          const lw = +(re * 2.3).toFixed(2);
          const lh = +(re * 1.62).toFixed(2);
          const lrx = +(re * 0.5).toFixed(2);
          const ly = +(t.cy - lh / 2).toFixed(2);
          const lx1 = +(t.cx - gap - lw / 2).toFixed(2);
          const lx2 = +(t.cx + gap - lw / 2).toFixed(2);
          const lensFill = pal.dark ? "#0B0D12" : pal.ink;
          const sw = (2.1 * t.s).toFixed(2);
          const hlSw = (2.0 * t.s).toFixed(2);
          faceAccessoryMarkup +=
            `<g>` +
            `<rect x="${lx1}" y="${ly}" width="${lw}" height="${lh}" rx="${lrx}" fill="${lensFill}" stroke="${stroke}" stroke-width="${sw}"/>` +
            `<rect x="${lx2}" y="${ly}" width="${lw}" height="${lh}" rx="${lrx}" fill="${lensFill}" stroke="${stroke}" stroke-width="${sw}"/>` +
            `<line x1="${(lx1 + lw).toFixed(2)}" y1="${(t.cy - lh * 0.16).toFixed(2)}" x2="${lx2}" y2="${(t.cy - lh * 0.16).toFixed(2)}" stroke="${stroke}" stroke-width="${(2.6 * t.s).toFixed(2)}" stroke-linecap="round"/>` +
            `<line x1="${(lx1 + lw * 0.2).toFixed(2)}" y1="${(ly + lh * 0.76).toFixed(2)}" x2="${(lx1 + lw * 0.52).toFixed(2)}" y2="${(ly + lh * 0.22).toFixed(2)}" stroke="#FFFFFF" stroke-width="${hlSw}" stroke-linecap="round" opacity="0.34"/>` +
            `<line x1="${(lx2 + lw * 0.2).toFixed(2)}" y1="${(ly + lh * 0.76).toFixed(2)}" x2="${(lx2 + lw * 0.52).toFixed(2)}" y2="${(ly + lh * 0.22).toFixed(2)}" stroke="#FFFFFF" stroke-width="${hlSw}" stroke-linecap="round" opacity="0.34"/>` +
            `</g>`;
        }
        if (accSet.has("monocle")) {
          const metal = pal.dark ? "#FDE047" : "#D97706";
          faceAccessoryMarkup +=
            `<circle cx="${(t.cx + gap).toFixed(2)}" cy="${t.cy}" r="${(re * 1.18).toFixed(2)}" fill="none" stroke="${metal}" stroke-width="${(2.6 * t.s).toFixed(2)}"/>`;
        }

        return (
          bgMarkup +
          `<g clip-path="url(#${tileClipId})">` +
          `<circle cx="${(t.cx - gap).toFixed(2)}" cy="${t.cy}" r="${re}" fill="${pal.eyeBg}"/>` +
          `<circle cx="${(t.cx + gap).toFixed(2)}" cy="${t.cy}" r="${re}" fill="${pal.eyeBg}"/>` +
          `<circle cx="${(t.cx - gap).toFixed(2)}" cy="${t.cy}" r="${rp}" fill="${pal.ink}"/>` +
          `<circle cx="${(t.cx + gap).toFixed(2)}" cy="${t.cy}" r="${rp}" fill="${pal.ink}"/>` +
          faceAccessoryMarkup +
          `</g>`
        );
      })
      .join("");

    return (
      `<defs><clipPath id="${outerClipId}"><path d="${SQUIRCLE_CLIP_PATH_D}"/></clipPath>${extraDefs.join("")}</defs>` +
      `<g clip-path="url(#${outerClipId})">${tilesMarkup}${seams}</g>`
    );
  }, [shown, uid]);

  if (shown.length === 0) {
    return (
      <span
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
        style={{
          position: "relative",
          display: "inline-flex",
          flexShrink: 0,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "28%",
          width: size,
          height: size,
          background: "var(--bg-raised, var(--m-subtle))",
        }}
      >
        <Users size={Math.round(size * 0.5)} style={{ color: "var(--ink-tertiary, var(--m-ink-3))" }} />
      </span>
    );
  }

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
      style={{
        position: "relative",
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        overflow: "visible",
      }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 100 100"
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
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const initials = name.trim().slice(0, 2).toUpperCase() || "?";
  const dot = Math.max(7, Math.round(size * 0.24));
  const showImage = Boolean(avatarUrl) && !imgFailed;
  return (
    <span
      className={cn("relative inline-flex shrink-0", className)}
      style={{ position: "relative", display: "inline-flex", flexShrink: 0, width: size, height: size }}
    >
      {showImage && avatarUrl ? (
        <img
          src={avatarUrl}
          alt={name}
          onError={() => setImgFailed(true)}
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
