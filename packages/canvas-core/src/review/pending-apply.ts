/**
 * Accepting pending AI design hunks: the official body changes only when the user accepts. Each hunk's `before`
 * entity lines must still be what the current body holds (and ids it creates must not exist yet); then exactly
 * those entities are replaced / created / deleted, the result is checked for completeness and canonicalised.
 * Pure: shared by the server (atomic accept) and the desktop Before / After preview.
 */
import { designEntityKey, isDesignContent, parseScene, serializeScene } from "../serialize/canonical.ts";
import { checkDesignIntegrity } from "./integrity.ts";
import type { DesignHunkLike } from "./design-hunks.ts";

export type DesignHunkApply =
  | { ok: true; text: string }
  | { ok: false; code: "STALE" | "BAD_LINE" | "DANGLING_REF"; reason: string; ids: string[] };

const END = '{"t":"end"}';

function entityLines(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of (text ?? "").split("\n")) {
    const l = raw.trim();
    const k = designEntityKey(l);
    if (k) out.set(k, l);
  }
  return out;
}

export function applyDesignHunks(current: string, hunks: readonly DesignHunkLike[]): DesignHunkApply {
  if (!isDesignContent(current)) return { ok: false, code: "BAD_LINE", reason: "正文不是矢量设计稿", ids: [] };
  const lines = current.split("\n").map((l) => l.trim());
  const header = lines[0]!;
  const live = entityLines(current);
  for (const h of hunks) {
    const before = entityLines(h.before);
    const after = entityLines(h.after);
    const stale: string[] = [];
    for (const [k, l] of before) if (live.get(k) !== l) stale.push(k);
    for (const k of after.keys()) if (!before.has(k) && live.has(k)) stale.push(k);
    if (stale.length) {
      return { ok: false, code: "STALE", reason: `设计稿在 AI 提议之后已修改：${stale.slice(0, 8).join(", ")}`, ids: stale.map((k) => k.slice(k.indexOf(":") + 1)) };
    }
    for (const k of before.keys()) if (!after.has(k)) live.delete(k);
    for (const [k, l] of after) live.set(k, l);
  }
  const text = [header, ...live.values(), END].join("\n");
  const verdict = checkDesignIntegrity(text);
  if (!verdict.ok) return verdict;
  return { ok: true, text: serializeScene(parseScene(text).scene) };
}
