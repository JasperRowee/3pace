/**
 * Strict integrity of a canonical design body, for writes that must not silently lose entities (e.g. a per-hunk
 * review revert): the lenient parser would re-home orphans, drop bitmaps whose asset is gone and strip broken
 * masks — here any of that is a refusal. Plus the hunk-join rule that keeps dependent entities in one hunk.
 */
import { isDesignContent, parseScene } from "../serialize/canonical.ts";

export type DesignIntegrity = { ok: true } | { ok: false; code: "BAD_LINE" | "DANGLING_REF"; reason: string; ids: string[] };

export function checkDesignIntegrity(text: string): DesignIntegrity {
  if (!isDesignContent(text)) return { ok: true };
  const { report } = parseScene(text);
  if (report.badLines > 0) return { ok: false, code: "BAD_LINE", reason: `${report.badLines} 行无法解析`, ids: [] };
  const ids = [...new Set([...report.orphans, ...report.dropped, ...report.repaired])];
  if (ids.length) return { ok: false, code: "DANGLING_REF", reason: `引用失效的实体：${ids.slice(0, 8).join(", ")}`, ids };
  return { ok: true };
}

const REF_KEYS = ["parentId", "maskId", "targetId", "assetId"] as const;

function lineId(line: string): string | null {
  return /^\{"t":"(?:page|node|asset)","id":"([A-Za-z0-9_-]{1,64})"/.exec(line.trim())?.[1] ?? null;
}

function lineRefs(line: string): string[] {
  try {
    const o = JSON.parse(line) as Record<string, unknown>;
    return REF_KEYS.map((k) => o[k]).filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

export interface LinePiece {
  oldLines: readonly string[];
  newLines: readonly string[];
}

function created(p: LinePiece): Set<string> {
  const before = new Set(p.oldLines.map(lineId));
  return new Set(p.newLines.map(lineId).filter((id): id is string => !!id && !before.has(id)));
}
function removed(p: LinePiece): Set<string> {
  const after = new Set(p.newLines.map(lineId));
  return new Set(p.oldLines.map(lineId).filter((id): id is string => !!id && !after.has(id)));
}
const refsAny = (lines: readonly string[], ids: Set<string>) => ids.size > 0 && lines.some((l) => lineRefs(l).some((r) => ids.has(r)));

/**
 * Should two adjacent review pieces be one hunk? Yes when one side's lines reference an entity the other piece
 * creates (new side) or removes (old side) — rejecting either alone would leave a dangling `parentId` / `maskId` /
 * `targetId` / `assetId`.
 */
export function designHunkJoin(prev: LinePiece, next: LinePiece): boolean {
  return refsAny(next.newLines, created(prev)) || refsAny(next.oldLines, removed(prev)) || refsAny(prev.newLines, created(next)) || refsAny(prev.oldLines, removed(next));
}
