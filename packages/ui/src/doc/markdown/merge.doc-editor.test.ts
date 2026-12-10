import { describe, expect, it } from "vitest";
import { mergeMarkdownBlocks } from "./merge";

const BASE = "# 标题\n\n第一段。\n\n第二段。\n\n第三段。\n";

describe("mergeMarkdownBlocks · block-level three-way merge (local edits vs bot / remote update)", () => {
  it("returns theirs when there are no local edits and mine when nothing came in", () => {
    const theirs = BASE.replace("第三段。", "第三段（Bot）。");
    expect(mergeMarkdownBlocks(BASE, BASE, theirs)).toEqual({ ok: true, text: theirs });
    const mine = BASE.replace("第一段。", "第一段，我改的。");
    expect(mergeMarkdownBlocks(BASE, mine, BASE)).toEqual({ ok: true, text: mine });
  });

  it("merges disjoint block changes, keeping both sides byte-exact", () => {
    const mine = BASE.replace("第一段。", "第一段，我改的。");
    const theirs = BASE.replace("第三段。", "第三段（Bot）。\n\n新增块。");
    expect(mergeMarkdownBlocks(BASE, mine, theirs)).toEqual({ ok: true, text: "# 标题\n\n第一段，我改的。\n\n第二段。\n\n第三段（Bot）。\n\n新增块。\n" });
  });

  it("handles a remote insertion at the very top and a local deletion further down", () => {
    const mine = BASE.replace("第二段。\n\n", "");
    const theirs = `前言\n\n${BASE}`;
    expect(mergeMarkdownBlocks(BASE, mine, theirs)).toEqual({ ok: true, text: "前言\n\n# 标题\n\n第一段。\n\n第三段。\n" });
  });

  it("reports a conflict when both sides change the same block or insert at the same spot", () => {
    expect(mergeMarkdownBlocks(BASE, BASE.replace("第二段。", "我的第二段。"), BASE.replace("第二段。", "Bot 的第二段。"))).toMatchObject({ ok: false });
    expect(mergeMarkdownBlocks(BASE, BASE.replace("第一段。", "第一段。\n\n我插入。"), BASE.replace("第一段。", "第一段。\n\nBot 插入。"))).toMatchObject({ ok: false });
  });

  it("identical changes on both sides are not a conflict", () => {
    const both = BASE.replace("第二段。", "一样的改动。");
    expect(mergeMarkdownBlocks(BASE, both, both)).toEqual({ ok: true, text: both });
  });

  // Astra round 4: each side may carry several independent hunks
  const FOUR = "甲段。\n\n乙段。\n\n丙段。\n\n丁段。\n";

  it("interleaved edits merge: mine changes 1st + 3rd, theirs changes 2nd", () => {
    const mine = FOUR.replace("甲段。", "甲段（我）。").replace("丙段。", "丙段（我）。");
    const theirs = FOUR.replace("乙段。", "乙段（远端）。");
    expect(mergeMarkdownBlocks(FOUR, mine, theirs)).toEqual({ ok: true, text: "甲段（我）。\n\n乙段（远端）。\n\n丙段（我）。\n\n丁段。\n" });
    // symmetric
    expect(mergeMarkdownBlocks(FOUR, theirs, mine)).toEqual({ ok: true, text: "甲段（我）。\n\n乙段（远端）。\n\n丙段（我）。\n\n丁段。\n" });
  });

  it("many hunks on both sides: inserts, deletes and edits weave together", () => {
    const mine = "新开头。\n\n甲段。\n\n丙段（我）。\n\n丁段。\n"; // insert top, delete 乙, edit 丙
    const theirs = "甲段（远端）。\n\n乙段。\n\n丙段。\n\n丁段。\n\n远端结尾。\n"; // edit 甲, append
    expect(mergeMarkdownBlocks(FOUR, mine, theirs)).toEqual({
      ok: true,
      text: "新开头。\n\n甲段（远端）。\n\n丙段（我）。\n\n丁段。\n\n远端结尾。\n",
    });
  });

  it("a real conflict keeps BOTH sides: only the conflicting block is doubled, independent hunks still merge", () => {
    const mine = FOUR.replace("甲段。", "甲段（我）。").replace("丁段。", "丁段（我）。");
    const theirs = FOUR.replace("乙段。", "乙段（远端）。").replace("丁段。", "丁段（远端）。");
    const r = mergeMarkdownBlocks(FOUR, mine, theirs);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflicts).toEqual([{ base: "丁段。", mine: "丁段（我）。", theirs: "丁段（远端）。" }]);
    expect(r.bothText).toBe("甲段（我）。\n\n乙段（远端）。\n\n丙段。\n\n丁段（我）。\n\n丁段（远端）。\n");
    expect(r.theirsText).toBe("甲段（我）。\n\n乙段（远端）。\n\n丙段。\n\n丁段（远端）。\n");
    expect(r.mineText).toBe("甲段（我）。\n\n乙段（远端）。\n\n丙段。\n\n丁段（我）。\n");
  });

  it("stays fast on long documents (5000 blocks, scattered edits)", () => {
    const blocks = Array.from({ length: 5000 }, (_, i) => `段落 ${i}。`);
    const base = blocks.join("\n\n") + "\n";
    const mineB = [...blocks];
    const theirsB = [...blocks];
    for (let i = 0; i < 5000; i += 500) mineB[i] = `段落 ${i}（我）。`;
    for (let i = 250; i < 5000; i += 500) theirsB[i] = `段落 ${i}（远端）。`;
    const mine = mineB.join("\n\n") + "\n";
    const theirs = theirsB.join("\n\n") + "\n";
    // warm-up + best of 3 of this worker's CPU time (forks pool: own process): measures the algorithm, not JIT
    // warm-up nor the time spent waiting for a core while parallel workers / other processes load the machine
    let r = mergeMarkdownBlocks(base, mine, theirs);
    let ms = Infinity;
    for (let k = 0; k < 3; k += 1) {
      const c0 = process.cpuUsage();
      r = mergeMarkdownBlocks(base, mine, theirs);
      const c = process.cpuUsage(c0);
      ms = Math.min(ms, (c.user + c.system) / 1000);
    }
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text.split("（").length - 1).toBe(20);
    expect(ms).toBeLessThan(150);
  });

  it("property: random disjoint edits / deletes always merge to the union of both sides (300 runs)", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let run = 0; run < 300; run += 1) {
      const n = 4 + Math.floor(rnd() * 26);
      const blocks = Array.from({ length: n }, (_, i) => `块${i}。`);
      const owner = blocks.map(() => (rnd() < 0.3 ? "m" : rnd() < 0.45 ? "t" : ""));
      const apply = (who: string, also = "-") =>
        blocks.flatMap((blk, i) => {
          const o = owner[i];
          if (o !== who && o !== also) return [blk];
          return i % 3 === 0 ? [] : [`${blk}（${o}）`]; // every third owned block is deleted, others edited
        });
      const join = (bs: string[]) => (bs.length ? bs.join("\n\n") + "\n" : "");
      const r = mergeMarkdownBlocks(join(blocks), join(apply("m")), join(apply("t")));
      expect(r).toEqual({ ok: true, text: join(apply("m", "t")) });
    }
  });

  it("adjacent modified blocks are separate hunks: taking a remote change then editing the next block is not a conflict", () => {
    const theirs = FOUR.replace("甲段。", "甲段（远端）。");
    const mine = FOUR.replace("甲段。", "甲段（远端）。").replace("乙段。", "乙段（我）。");
    expect(mergeMarkdownBlocks(FOUR, mine, theirs)).toEqual({ ok: true, text: mine });
  });
});
