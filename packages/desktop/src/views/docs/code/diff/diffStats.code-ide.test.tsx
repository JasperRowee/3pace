// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeDiffStats, DIFF_STATS_MAX_LINES, useDebouncedDiffStats, type DiffStats } from "./diffStats.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("code-ide diff stats", () => {
  it("counts added / deleted lines via Myers hunks", () => {
    expect(computeDiffStats("a\nb\nc", "a\nB\nc\nd")).toEqual({ additions: 2, deletions: 1, tooLarge: false });
    expect(computeDiffStats("same", "same")).toEqual({ additions: 0, deletions: 0, tooLarge: false });
  });

  it("skips diffing beyond the line cap", () => {
    const big = "x\n".repeat(DIFF_STATS_MAX_LINES + 10);
    expect(computeDiffStats(big, `${big}y`)).toEqual({ additions: 0, deletions: 0, tooLarge: true });
  });

  describe("performance regression: no per-keystroke diff", () => {
    let host: HTMLDivElement;
    let root: Root;
    beforeEach(() => {
      vi.useFakeTimers();
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    });
    afterEach(() => {
      act(() => root.unmount());
      host.remove();
      vi.useRealTimers();
    });

    it("1000 keystrokes on a 20k-line file compute the diff once, after the 300ms idle debounce", () => {
      const base = Array.from({ length: 20_000 }, (_, i) => `const v${i} = ${i};`).join("\n");
      const compute = vi.fn(computeDiffStats);
      let latest: DiffStats | null = null;
      function Probe({ text }: { text: string }) {
        latest = useDebouncedDiffStats(base, text, { delayMs: 300, compute });
        return null;
      }
      let text = base;
      for (let i = 0; i < 1000; i += 1) {
        text += "x";
        act(() => root.render(<Probe text={text} />));
        act(() => vi.advanceTimersByTime(10));
      }
      expect(compute).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(300));
      expect(compute).toHaveBeenCalledTimes(1);
      expect(latest).toEqual({ additions: 1, deletions: 1, tooLarge: false });
    });
  });
});
