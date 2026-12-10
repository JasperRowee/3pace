/**
 * Slide layouts (master templates) as plain canvas-core ops. A layout places named placeholder nodes inside the slide
 * artboard (`ph:title`, `ph:subtitle`, `ph:body`, `ph:body2`, `ph:metric`, `ph:image`, `ph:rule`). Re-applying a
 * layout restyles / moves the placeholders that exist (their text is kept), creates the missing ones and never touches
 * free elements — nor placeholders the new layout has no slot for (nothing is deleted).
 */
import { keyBetween } from "../model/fractional-index.ts";
import { childrenOf } from "../model/tree.ts";
import type { DesignNode, DesignScene, FrameNode } from "../model/types.ts";
import type { DesignOp } from "../ops/schema.ts";
import { SLIDE_PALETTE, deckSize, textColor, type DeckSettings, type SlideBg, type SlideLayout } from "./deck.ts";

export type PlaceholderRole = "title" | "subtitle" | "body" | "body2" | "metric" | "image" | "rule";

export interface LayoutContent {
  title?: string;
  subtitle?: string;
  body?: string[];
  body2?: string[];
  metric?: string;
}

interface Slot {
  role: PlaceholderRole;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize?: number;
  fontWeight?: number;
  lineHeight?: number;
  muted?: boolean;
}

export const PLACEHOLDER_PREFIX = "ph:";
export const placeholderName = (role: PlaceholderRole) => `${PLACEHOLDER_PREFIX}${role}`;
export function placeholderRole(n: Pick<DesignNode, "name">): PlaceholderRole | null {
  return n.name.startsWith(PLACEHOLDER_PREFIX) ? (n.name.slice(PLACEHOLDER_PREFIX.length) as PlaceholderRole) : null;
}

/** Slots of a layout for a W × H canvas (Swiss grid: 120 px margins, left aligned). */
export function layoutSlots(layout: SlideLayout, W: number, H: number): Slot[] {
  const m = 120;
  const cw = W - 2 * m;
  const title = (y = 96, h = 120): Slot => ({ role: "title", x: m, y, w: cw, h, fontSize: 64, fontWeight: 700, lineHeight: 1.15 });
  switch (layout) {
    case "title":
      return [
        { role: "title", x: m + 40, y: Math.round(H * 0.36), w: cw - 80, h: 180, fontSize: 96, fontWeight: 700, lineHeight: 1.1 },
        { role: "subtitle", x: m + 40, y: Math.round(H * 0.36) + 200, w: cw - 80, h: 100, fontSize: 40, fontWeight: 400, lineHeight: 1.3, muted: true },
      ];
    case "title_content":
      return [title(), { role: "body", x: m, y: 260, w: cw, h: H - 360, fontSize: 36, fontWeight: 400, lineHeight: 1.5 }];
    case "two_col": {
      const half = (cw - 80) / 2;
      return [
        title(),
        { role: "body", x: m, y: 260, w: half, h: H - 360, fontSize: 32, fontWeight: 400, lineHeight: 1.5 },
        { role: "body2", x: m + half + 80, y: 260, w: half, h: H - 360, fontSize: 32, fontWeight: 400, lineHeight: 1.5 },
      ];
    }
    case "image_text": {
      const half = (cw - 80) / 2;
      return [
        title(),
        { role: "image", x: m, y: 260, w: half, h: H - 380 },
        { role: "body", x: m + half + 80, y: 260, w: half, h: H - 360, fontSize: 32, fontWeight: 400, lineHeight: 1.5 },
      ];
    }
    case "data":
      return [
        title(),
        { role: "metric", x: m, y: 300, w: cw, h: 260, fontSize: 200, fontWeight: 700, lineHeight: 1 },
        { role: "body", x: m, y: 600, w: cw, h: H - 700, fontSize: 32, fontWeight: 400, lineHeight: 1.5, muted: true },
      ];
    case "summary":
      return [
        title(120, 120),
        { role: "rule", x: m, y: 260, w: 160, h: 1 },
        { role: "body", x: m, y: 300, w: cw, h: H - 400, fontSize: 36, fontWeight: 500, lineHeight: 1.6 },
      ];
    case "blank":
      return [];
  }
}

function slotText(role: PlaceholderRole, c: LayoutContent): string {
  switch (role) {
    case "title":
      return c.title ?? "";
    case "subtitle":
      return c.subtitle ?? "";
    case "body":
      return (c.body ?? []).join("\n");
    case "body2":
      return (c.body2 ?? []).join("\n");
    case "metric":
      return c.metric ?? "";
    default:
      return "";
  }
}

function slotNode(slot: Slot, deck: DeckSettings, bg: SlideBg, frameId: string, id: string, z: string, text: string): Record<string, unknown> {
  const pal = SLIDE_PALETTE[deck.theme];
  const ink = textColor(deck.theme, bg);
  const base = { id, parentId: frameId, z, name: placeholderName(slot.role), x: slot.x, y: slot.y, w: slot.w, h: slot.h, rotation: 0, opacity: 1, visible: true, locked: false };
  if (slot.role === "image") {
    return { ...base, type: "rect", fills: [{ type: "solid", color: pal.subtle, alpha: 1 }], radius: [0, 0, 0, 0] };
  }
  if (slot.role === "rule") {
    return { ...base, type: "rect", fills: [{ type: "solid", color: ink, alpha: 1 }], radius: [0, 0, 0, 0] };
  }
  return {
    ...base,
    type: "text",
    fills: [{ type: "solid", color: slot.muted ? pal.muted : ink, alpha: 1 }],
    text,
    fontFamily: "Geist",
    fontSize: slot.fontSize ?? 32,
    fontWeight: slot.fontWeight ?? 400,
    italic: false,
    lineHeight: slot.lineHeight ?? 1.4,
    letterSpacing: 0,
    align: "left",
  };
}

/**
 * Ops that put `layout` onto the slide artboard `frame`: existing placeholders of a slot role are moved / restyled in
 * place (text kept unless `content` overrides it); missing ones are created after the last child.
 */
export function layoutOps(
  scene: DesignScene,
  frame: FrameNode,
  layout: SlideLayout,
  deck: DeckSettings,
  bg: SlideBg,
  content: LayoutContent,
  newNodeId: () => string,
): DesignOp[] {
  const size = deckSize(deck.aspect);
  const slots = layoutSlots(layout, size.w, size.h);
  const kids = childrenOf(scene, frame.id);
  const byRole = new Map<PlaceholderRole, DesignNode>();
  for (const k of kids) {
    const r = placeholderRole(k);
    if (r && !byRole.has(r)) byRole.set(r, k);
  }
  const ops: DesignOp[] = [];
  let lastZ = kids.length ? kids[kids.length - 1]!.z : null;
  for (const slot of slots) {
    const existing = byRole.get(slot.role);
    const override = slotOverride(slot.role, content);
    if (existing) {
      const fresh = slotNode(slot, deck, bg, frame.id, existing.id, existing.z, existing.type === "text" ? existing.text : "");
      const props: Record<string, unknown> = { x: fresh.x, y: fresh.y, w: fresh.w, h: fresh.h, rotation: 0 };
      if (existing.type === "text" && fresh.type === "text") {
        Object.assign(props, { fontSize: fresh.fontSize, fontWeight: fresh.fontWeight, lineHeight: fresh.lineHeight, fills: fresh.fills });
        if (override !== null) props.text = override;
      }
      ops.push({ op: "set_props", id: existing.id, props });
    } else {
      const z = keyBetween(lastZ, null);
      lastZ = z;
      ops.push({ op: "create_node", node: slotNode(slot, deck, bg, frame.id, newNodeId(), z, override ?? slotText(slot.role, content)) });
    }
  }
  return ops;
}

function slotOverride(role: PlaceholderRole, c: LayoutContent): string | null {
  if (role === "title" && c.title !== undefined) return c.title;
  if (role === "subtitle" && c.subtitle !== undefined) return c.subtitle;
  if (role === "body" && c.body !== undefined) return c.body.join("\n");
  if (role === "body2" && c.body2 !== undefined) return c.body2.join("\n");
  if (role === "metric" && c.metric !== undefined) return c.metric;
  return null;
}
