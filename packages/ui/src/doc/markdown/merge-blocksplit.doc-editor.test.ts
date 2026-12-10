import { describe, expect, it } from "vitest";
import { splitMarkdownBlocks } from "./blocks";
import { mergeMarkdownBlocks, splitBlocksForMerge } from "./merge";

/**
 * The merge only needs block boundaries, so it splits with a block-only parser (no inline pass: that was ~⅔ of the
 * time on long documents and made the 5000-block budget fail under full-suite load). The boundaries must be exactly
 * those of the full `splitMarkdownBlocks`.
 */
const FIXTURES = [
  "",
  "\n\n",
  "单段",
  "# 标题\n\n段落 **粗** *斜* `code` [链](http://x)\n\n- a\n- b\n\n- [ ] 任务\n- [x] 完成\n",
  "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\n$$\nx^2\n\n$$\n\n> 引用\n> 第二行\n\n| a | b |\n|---|---|\n| 1 | 2 |\n",
  "前导\r\n\r\n第二段\r\n\r\n\r\n   \n第三段   \n",
  "1. 一\n2. 二\n\n   续段\n\n<div>\nhtml\n</div>\n\n---\n\n[ref]: http://x\n\n末尾\n\n\n",
  "  缩进代码\n\n\t制表\n\n文本\n===\n\n脚注[^1]\n\n[^1]: 说明\n",
];

describe("splitBlocksForMerge = splitMarkdownBlocks boundaries without the inline pass", () => {
  it.each(FIXTURES.map((f, i) => [i, f] as const))("fixture %i", (_i, text) => {
    const full = splitMarkdownBlocks(text);
    const fast = splitBlocksForMerge(text);
    expect(fast.leading).toBe(full.leading);
    expect(fast.trailing).toBe(full.trailing);
    expect(fast.blocks.map((b) => [b.from, b.to, b.sep, b.src])).toEqual(full.blocks.map((b) => [b.from, b.to, b.sep, b.src]));
  });

  // intrinsic cost = this worker's CPU time (forks pool: own process), best of 5 — wall time on a loaded machine
  // also counts time spent waiting for a core. Full-parse split costs ~250 ms here, block-only ~60 ms.
  it("5000-block merge: intrinsic cost well under the 150 ms budget (best of 5 < 100 ms), result unchanged", () => {
    const blocks = Array.from({ length: 5000 }, (_, i) => `段落 **${i}** [x](y)。`);
    const base = blocks.join("\n\n") + "\n";
    const m = [...blocks];
    const t = [...blocks];
    for (let i = 0; i < 5000; i += 500) m[i] = `段落 ${i}（我）。`;
    for (let i = 250; i < 5000; i += 500) t[i] = `段落 ${i}（远端）。`;
    const mine = m.join("\n\n") + "\n";
    const theirs = t.join("\n\n") + "\n";
    mergeMarkdownBlocks(base, mine, theirs); // warm-up
    const runs: number[] = [];
    for (let k = 0; k < 5; k += 1) {
      const c0 = process.cpuUsage();
      const r = mergeMarkdownBlocks(base, mine, theirs);
      const c = process.cpuUsage(c0);
      runs.push((c.user + c.system) / 1000);
      expect(r.ok && r.text.split("（").length - 1).toBe(20);
    }
    expect(Math.min(...runs), runs.map((x) => x.toFixed(1)).join(" ")).toBeLessThan(100);
  });
});
