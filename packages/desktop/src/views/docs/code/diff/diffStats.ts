/**
 * Unsaved-change stats (+/-) for the IDE. Replaces the per-keystroke O(m·n) LCS table: the diff runs once
 * after the user pauses (300ms), uses the shared Myers `diffLines`, and is skipped beyond a line cap.
 */
import { diffLines } from "@3pace/shared";
import { useEffect, useRef, useState } from "react";

export const DIFF_STATS_MAX_LINES = 50_000;

export interface DiffStats {
  additions: number;
  deletions: number;
  /** True when the file exceeds the cap and no diff was computed */
  tooLarge: boolean;
}

function countLines(text: string): number {
  let n = 1;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) n += 1;
  return n;
}

export function computeDiffStats(before: string, after: string): DiffStats {
  if (before === after) return { additions: 0, deletions: 0, tooLarge: false };
  if (countLines(before) > DIFF_STATS_MAX_LINES || countLines(after) > DIFF_STATS_MAX_LINES) {
    return { additions: 0, deletions: 0, tooLarge: true };
  }
  let additions = 0;
  let deletions = 0;
  for (const h of diffLines(before, after)) {
    additions += h.newLines;
    deletions += h.oldLines;
  }
  return { additions, deletions, tooLarge: false };
}

/** Idle-debounced stats; returns null while there is nothing to report yet. */
export function useDebouncedDiffStats(
  before: string | null,
  after: string | null,
  opts: { delayMs?: number; compute?: typeof computeDiffStats } = {},
): DiffStats | null {
  const delay = opts.delayMs ?? 300;
  const computeRef = useRef(opts.compute ?? computeDiffStats);
  computeRef.current = opts.compute ?? computeDiffStats;
  const [stats, setStats] = useState<DiffStats | null>(null);
  useEffect(() => {
    if (before === null || after === null) {
      setStats(null);
      return;
    }
    if (before === after) {
      setStats({ additions: 0, deletions: 0, tooLarge: false });
      return;
    }
    const timer = setTimeout(() => setStats(computeRef.current(before, after)), delay);
    return () => clearTimeout(timer);
  }, [before, after, delay]);
  return stats;
}
