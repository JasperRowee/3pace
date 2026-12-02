import { extraAvatarColorValue } from "@3pace/shared";
import { colorValue, pinnedColor, renderAvatarSvg, resolveAvatar } from "grok-bot-avatar-engine";

/** A bot's mascot as a still SVG, drawn by the same self-hosted engine the desktop uses, for clients that cannot run
 * it themselves (the SwiftUI phone app). Shape and colour resolve exactly as the desktop's botLook() does. */
export function renderBotAvatarSvg(params: URLSearchParams): string {
  const seed = params.get("seed") || "bot";
  const size = Math.max(16, Math.min(512, Number(params.get("size")) || 96));
  const base = resolveAvatar({ agentId: seed, avatarShape: params.get("shape") || undefined });
  const pinned = pinnedColor(base.shape);
  const raw = params.get("color")?.trim() || "";
  const custom = raw ? colorValue(raw) ?? extraAvatarColorValue(raw) ?? (raw.startsWith("#") ? raw : null) : null;
  const ink = (pinned ? colorValue(pinned) : custom) ?? colorValue(base.color) ?? base.color;
  return renderAvatarSvg({ agentId: seed, seed, shape: base.shape, color: ink, state: params.get("state") || "happy", size, isStatic: true, id: "a" });
}
