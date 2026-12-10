/**
 * Small pure helpers of the slide editor: thumbnail-rail reorder → `move_slide`, IME-safe notes commits, the
 * selection capsule for AI, and SVG markup for thumbnails / presenter (inert `slideToSvg`).
 */
import { EDITOR_CAPSULE_EXCERPT_MAX, type EditorSelectionCapsule } from "@3pace/shared";
import { childrenOf, slideFrameOf, slideOrder, slideToSvg, type DesignAsset, type SlideDeck, type SlideOp } from "@3pace/canvas-core";
import { slideAttachmentPath } from "./slideApi.ts";

/** Drop slide `from` so it ends up at index `to` (indices in the current order); null = no move. */
export function reorderOp(order: readonly string[], from: number, to: number): SlideOp | null {
  if (from < 0 || from >= order.length || to < 0 || to >= order.length || from === to) return null;
  const id = order[from]!;
  const rest = order.filter((x) => x !== id);
  const afterId = to === 0 ? null : rest[to - 1]!;
  return { op: "move_slide", id, afterId };
}

/** Multi-selection of the thumbnail rail: the selected slides (deck order), the Shift anchor and the open slide. */
export interface RailSelection {
  selected: string[];
  anchor: string;
  current?: string;
}

/**
 * Rail click → selection: plain click selects one slide; ⌘ / Ctrl toggles a slide (the last one cannot be removed);
 * Shift selects the range from the anchor. `current` (the slide shown on the canvas) is always a selected slide.
 */
export function railSelect(prev: RailSelection, order: readonly string[], id: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean }): Required<RailSelection> {
  const inOrder = (ids: Iterable<string>) => {
    const set = new Set(ids);
    return order.filter((x) => set.has(x));
  };
  if (!order.includes(id)) {
    const keep = inOrder(prev.selected);
    return { selected: keep, anchor: prev.anchor, current: prev.current ?? keep[0] ?? order[0]! };
  }
  if (mods.shift) {
    const a = order.indexOf(order.includes(prev.anchor) ? prev.anchor : id);
    const b = order.indexOf(id);
    return { selected: order.slice(Math.min(a, b), Math.max(a, b) + 1), anchor: order[a]!, current: id };
  }
  if (mods.meta || mods.ctrl) {
    const has = prev.selected.includes(id);
    if (has && prev.selected.length <= 1) return { selected: inOrder(prev.selected), anchor: id, current: id };
    const selected = inOrder(has ? prev.selected.filter((x) => x !== id) : [...prev.selected, id]);
    if (has) {
      const current = prev.current && prev.current !== id && selected.includes(prev.current) ? prev.current : selected[0]!;
      return { selected, anchor: current, current };
    }
    return { selected, anchor: id, current: id };
  }
  return { selected: [id], anchor: id, current: id };
}

/** Rail keyboard: ↑ / ↓ select, ⌘D duplicate, Delete / Backspace delete. */
export type RailKeyAction = { kind: "select"; index: number } | { kind: "duplicate" } | { kind: "delete" } | null;
export function railKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean }, index: number, count: number): RailKeyAction {
  if (e.key === "ArrowDown") return { kind: "select", index: Math.min(count - 1, index + 1) };
  if (e.key === "ArrowUp") return { kind: "select", index: Math.max(0, index - 1) };
  if ((e.metaKey || e.ctrlKey) && (e.key === "d" || e.key === "D")) return { kind: "duplicate" };
  if (e.key === "Delete" || e.key === "Backspace") return count > 1 ? { kind: "delete" } : null;
  return null;
}

/**
 * Speaker-notes draft: text typed during an IME composition (中文 pinyin) is NEVER committed — only the composed
 * result is, on compositionend; ordinary typing commits after the debounce, blur commits right away.
 */
export class NotesDraft {
  private composing = false;
  private value: string;
  constructor(
    initial: string,
    private readonly commit: (value: string) => void,
  ) {
    this.value = initial;
  }
  get current(): string {
    return this.value;
  }
  compositionStart(): void {
    this.composing = true;
  }
  compositionEnd(value: string): void {
    this.composing = false;
    this.value = value;
  }
  /** returns true when the input may be committed (caller debounces) */
  input(value: string, isComposing: boolean): boolean {
    this.value = value;
    return !(isComposing || this.composing);
  }
  flush(): boolean {
    if (this.composing) return false;
    this.commit(this.value);
    return true;
  }
}

export interface SlideCapsuleInput {
  doc: { id: string; title: string };
  deck: SlideDeck;
  /** selected slides (rail), at least the current one */
  slideIds: string[];
  /** selected canvas nodes on the current slide */
  nodeIds: string[];
  headVersionId: string | null;
}

/** Slide / element selection → Track 0 capsule (`editorKind: "slide"`, `slides` anchor). Server re-reads and ACLs. */
export function buildSlideCapsule(input: SlideCapsuleInput): EditorSelectionCapsule | null {
  const order = slideOrder(input.deck);
  const wanted = new Set(input.slideIds);
  const slideIds = order.filter((id) => wanted.has(id) && input.deck.slides.has(id));
  if (!slideIds.length) return null;
  const nodes = input.nodeIds.map((id) => input.deck.scene.nodes.get(id)).filter((n): n is NonNullable<typeof n> => !!n && n.type !== "frame");
  const pages = slideIds.map((id) => order.indexOf(id) + 1).sort((a, b) => a - b);
  const label = `${pages.length === 1 ? `第 ${pages[0]} 页` : `第 ${pages.join("、")} 页`}${nodes.length ? ` · ${nodes.length === 1 ? nodes[0]!.name : `${nodes.length} 个元素`}` : ""}`;
  const lines: string[] = [];
  for (const id of slideIds) {
    const meta = input.deck.slides.get(id)!;
    lines.push(JSON.stringify({ t: "slide", id, page: order.indexOf(id) + 1, layout: meta.layout, notes: meta.notes.slice(0, 400) }));
    const f = slideFrameOf(input.deck, id);
    for (const n of f ? childrenOf(input.deck.scene, f.id) : []) {
      if (nodes.length && !nodes.some((x) => x.id === n.id)) continue;
      lines.push(JSON.stringify({ t: "node", id: n.id, type: n.type, name: n.name, ...(n.type === "text" ? { text: n.text.slice(0, 400) } : {}) }));
    }
  }
  return {
    v: 1,
    editorKind: "slide",
    targetId: input.doc.id,
    source: "doc",
    title: input.doc.title,
    baseVersionId: input.headVersionId,
    anchor: { kind: "slides", slideIds, ...(nodes.length ? { nodeIds: nodes.map((n) => n.id) } : {}) },
    excerpt: lines.join("\n").slice(0, EDITOR_CAPSULE_EXCERPT_MAX),
    label: label.slice(0, 200),
  };
}

/** Inert SVG markup of one slide; bitmaps only through same-origin attachment paths. */
export function slideSvgMarkup(deck: SlideDeck, pageId: string): string {
  return slideToSvg(deck, pageId, { assetHref: (a: DesignAsset) => slideAttachmentPath(a.attachmentId, a.name) });
}

export const SLIDE_RAIL_WIDTH = 200;
export const SLIDE_RAIL_COMPACT = 120;
export const SLIDE_MIN_CANVAS = 280;

/**
 * Narrow-window layout: the thumbnail rail narrows below 900 px; the inspector (or the rail) is shown only while
 * the canvas keeps `SLIDE_MIN_CANVAS`. The panel toggled last wins; the user's choice comes back when it widens.
 */
export function fitSlidePanels(width: number, want: { rail: boolean; inspector: boolean }, last: "rail" | "inspector", inspectorWidth: number): { rail: boolean; inspector: boolean; railWidth: number } {
  const railWidth = width > 0 && width < 900 ? SLIDE_RAIL_COMPACT : SLIDE_RAIL_WIDTH;
  const size = { rail: railWidth, inspector: inspectorWidth };
  const out = { rail: false, inspector: false, railWidth };
  let free = width > 0 ? width - SLIDE_MIN_CANVAS : Number.POSITIVE_INFINITY;
  for (const p of last === "rail" ? (["rail", "inspector"] as const) : (["inspector", "rail"] as const)) {
    if (want[p] && size[p] <= free) {
      out[p] = true;
      free -= size[p];
    }
  }
  return out;
}

/** The id a structural op created: the first id of `after` that `before` did not have. */
export function addedSlideId(before: readonly string[], after: readonly string[]): string | null {
  const had = new Set(before);
  return after.find((id) => !had.has(id)) ?? null;
}

/** Where the selection goes after deleting `id`: the next slide, else the previous one. */
export function neighbourAfterDelete(order: readonly string[], id: string): string | null {
  const i = order.indexOf(id);
  if (i < 0) return order[0] ?? null;
  return order[i + 1] ?? order[i - 1] ?? null;
}
