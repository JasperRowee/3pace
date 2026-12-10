/**
 * Review helpers over the canonical deck body: one line = one entity (`deck:main`, `slide:<pg>`, `page:`, `node:`,
 * `asset:`), so a Track 0 line hunk maps onto the slides it touches. Same algorithm as `applyDesignHunks`: every
 * entity a hunk replaces must still be what the current body holds; the result must be a complete deck.
 */
import { designHunkJoin, type LinePiece } from "../review/integrity.ts";
import { deckEntityKey, checkDeckIntegrity, isSlideContent, parseDeck, serializeDeck, type SlideDeck } from "./deck.ts";
import { slideOfNode } from "./ops.ts";

export interface SlideHunkLike {
  before: string;
  after: string;
}

export type SlideHunkApply = { ok: true; text: string } | { ok: false; code: "STALE" | "BAD_LINE" | "DANGLING_REF"; reason: string; ids: string[] };

const END = '{"t":"end"}';

function entityLines(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of (text ?? "").split("\n")) {
    const l = raw.trim();
    const k = deckEntityKey(l);
    if (k) out.set(k, l);
  }
  return out;
}

const pageIdsOf = (lines: readonly string[]) => {
  const s = new Set<string>();
  for (const l of lines) {
    const k = deckEntityKey(l);
    if (k && (k.startsWith("slide:") || k.startsWith("page:"))) s.add(k.slice(k.indexOf(":") + 1));
  }
  return s;
};

/**
 * Should two adjacent review pieces be one hunk? The design dependency rule (parent / mask / target / asset refs),
 * plus: a slide's metadata line and its page line always travel together (accepting one without the other would leave
 * a page without metadata or metadata without a page).
 */
export function slideHunkJoin(prev: LinePiece, next: LinePiece): boolean {
  if (designHunkJoin(prev, next)) return true;
  const a = pageIdsOf([...prev.oldLines, ...prev.newLines]);
  if (!a.size) return false;
  for (const id of pageIdsOf([...next.oldLines, ...next.newLines])) if (a.has(id)) return true;
  return false;
}

export function applySlideHunks(current: string, hunks: readonly SlideHunkLike[]): SlideHunkApply {
  if (!isSlideContent(current)) return { ok: false, code: "BAD_LINE", reason: "正文不是幻灯片", ids: [] };
  const live = entityLines(current);
  for (const h of hunks) {
    const before = entityLines(h.before);
    const after = entityLines(h.after);
    const stale: string[] = [];
    for (const [k, l] of before) if (live.get(k) !== l) stale.push(k);
    for (const k of after.keys()) if (!before.has(k) && live.has(k)) stale.push(k);
    if (stale.length) return { ok: false, code: "STALE", reason: `幻灯片在 AI 提议之后已修改：${stale.slice(0, 8).join(", ")}`, ids: stale.map((k) => k.slice(k.indexOf(":") + 1)) };
    for (const k of before.keys()) if (!after.has(k)) live.delete(k);
    for (const [k, l] of after) live.set(k, l);
  }
  const header = live.get("deck:main");
  if (!header) return { ok: false, code: "BAD_LINE", reason: "缺少演示文稿头", ids: [] };
  live.delete("deck:main");
  const text = [header, ...live.values(), END].join("\n");
  const verdict = checkDeckIntegrity(text);
  if (!verdict.ok) return { ok: false, code: verdict.code === "DANGLING_REF" ? "DANGLING_REF" : "BAD_LINE", reason: verdict.reason, ids: verdict.ids };
  return { ok: true, text: serializeDeck(parseDeck(text).deck) };
}

/** Slide (page) ids a hunk touches, in either version — for per-slide grouping in the review UI. */
export function hunkSlideIds(h: SlideHunkLike, before: SlideDeck, after: SlideDeck): string[] {
  const out: string[] = [];
  const add = (id: string | null) => {
    if (id && !out.includes(id)) out.push(id);
  };
  for (const l of `${h.before ?? ""}\n${h.after ?? ""}`.split("\n")) {
    const k = deckEntityKey(l);
    if (!k) continue;
    const id = k.slice(k.indexOf(":") + 1);
    if (k.startsWith("slide:") || k.startsWith("page:")) add(id);
    else if (k.startsWith("node:")) add(slideOfNode(after, id) ?? slideOfNode(before, id));
  }
  return out;
}
