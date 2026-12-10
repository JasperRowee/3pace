import { describe, expect, it } from "vitest";
import { checkScene } from "../model/validate.ts";
import { asset, bigScene, node, page, sampleScene, scene } from "../testing/fixtures.ts";
import { DESIGN_HEADER_PREFIX, designEntityKey, emptyDesignScene, entityJson, isDesignContent, parseScene, serializeScene } from "./canonical.ts";
import { isLegacyHtmlDesign, isUntouchedStarterHtml } from "./legacy.ts";

describe("canonical JSONL", () => {
  it("one entity per line: header, page, nodes in tree DFS order, assets, end", () => {
    const text = serializeScene(sampleScene());
    const lines = text.split("\n");
    expect(lines[0]!.startsWith(DESIGN_HEADER_PREFIX)).toBe(true);
    expect(lines.at(-1)).toBe('{"t":"end"}');
    const ids = lines.map((l) => designEntityKey(l));
    expect(ids).toEqual([null, "page:pg_1", "node:nd_frame", "node:nd_rect", "node:nd_text", "node:nd_group", "node:nd_ell", null]);
  });

  it("round trips byte-for-byte and is independent of map insertion order", () => {
    const s = sampleScene();
    const a = serializeScene(s);
    const reversed = scene([...s.nodes.values()].reverse(), [...s.pages.values()], [...s.assets.values()]);
    expect(serializeScene(reversed)).toBe(a);
    const parsed = parseScene(a);
    expect(parsed.report).toMatchObject({ badLines: 0, orphans: [], legacy: false });
    expect(serializeScene(parsed.scene)).toBe(a);
  });

  it("numbers are rounded to 0.01 (and -0 → 0) so tiny float noise does not create diffs", () => {
    const s = scene([node("rect", "nd_a", "pg_1", "V", { x: 1.0000001, y: -0, w: 33.3333333 })]);
    const line = serializeScene(s).split("\n")[2]!;
    expect(line).toContain('"x":1,');
    expect(line).toContain('"y":0,');
    expect(line).toContain('"w":33.33,');
  });

  it("parse is tolerant: bad lines are counted, orphans re-attached to the first page, cycles broken, never throws", () => {
    const good = serializeScene(scene([node("frame", "nd_f", "pg_1", "V"), node("rect", "nd_r", "nd_f", "V")]));
    const lines = good.split("\n");
    const broken = [
      lines[0],
      lines[1],
      "{not json",
      JSON.stringify({ t: "node", ...node("rect", "nd_orphan", "nd_gone", "k") }),
      JSON.stringify({ t: "node", ...node("rect", "nd_bad", "pg_1", "V", { x: "NaN" }) }),
      JSON.stringify({ t: "node", ...node("group", "nd_c1", "nd_c2", "V") }),
      JSON.stringify({ t: "node", ...node("group", "nd_c2", "nd_c1", "V") }),
      lines[2],
      lines[3],
      lines.at(-1),
    ].join("\n");
    const { scene: s, report } = parseScene(broken);
    expect(report.badLines).toBe(2);
    expect(report.orphans.sort()).toEqual(["nd_c1", "nd_orphan"].sort());
    expect(s.nodes.get("nd_orphan")!.parentId).toBe("pg_1");
    expect(s.nodes.has("nd_r")).toBe(true);
    expect(checkScene(s)).toEqual({ ok: true });
    for (const junk of ["", "null", "[]", "{}", "<html></html>", "\u0000\u0001"]) expect(() => parseScene(junk)).not.toThrow();
  });

  it("a node whose image asset is missing is kept but repaired (dangling refs never break the scene)", () => {
    const text = serializeScene(scene([node("image", "nd_i", "pg_1", "V")], [page()], [asset()])).replace(/\n\{"t":"asset".*$/m, "");
    const { scene: s, report } = parseScene(text);
    expect(s.nodes.has("nd_i")).toBe(false);
    expect(report.dropped).toContain("nd_i");
    expect(checkScene(s)).toEqual({ ok: true });
  });

  it("an empty / whitespace / legacy HTML body parses to an empty scene with one page", () => {
    for (const t of ["", "   \n", "<!DOCTYPE html><html><body>x</body></html>"]) {
      const { scene: s, report } = parseScene(t);
      expect(s.pages.size).toBe(1);
      expect(s.nodes.size).toBe(0);
      expect(report.legacy).toBe(t.includes("<html"));
    }
  });

  it("emptyDesignScene: one page with one 1440×900 frame; isDesignContent recognises the format", () => {
    const s = emptyDesignScene();
    expect(s.pages.size).toBe(1);
    expect([...s.nodes.values()]).toEqual([expect.objectContaining({ type: "frame", w: 1440, h: 900, preset: "desktop-1440" })]);
    const text = serializeScene(s);
    expect(isDesignContent(text)).toBe(true);
    expect(isDesignContent("<html></html>")).toBe(false);
    expect(isLegacyHtmlDesign("<html></html>")).toBe(true);
    expect(isLegacyHtmlDesign(text)).toBe(false);
    expect(isLegacyHtmlDesign("")).toBe(false);
    expect(isUntouchedStarterHtml("<html></html>")).toBe(false);
  });

  it("the direct canonical writer is byte-identical to the reference (sort keys, round numbers, then JSON.stringify)", () => {
    const KEYS = ["t", "id", "type", "x", "y", "w", "fills", "zz", "aa", "text", "meta", "points", "a\u0001b", "a", "b"];
    const rank = (k: string) => {
      const order = ["t", "v", "kind", "mode", "meta", "sourceDocId", "id", "type", "parentId", "z", "name", "x", "y", "w", "h", "rotation", "opacity", "visible", "locked", "fills", "color", "alpha", "stroke", "width", "dash", "shadow", "blur", "clip", "radius", "preset", "maskId", "points", "heads", "d", "vw", "vh", "text", "fontFamily", "fontSize", "fontWeight", "italic", "lineHeight", "letterSpacing", "align", "assetId", "crop", "adjust", "brightness", "contrast", "saturation", "targetId", "cell", "role", "attachmentId", "mime"];
      const i = order.indexOf(k);
      return i < 0 ? order.length : i;
    };
    const reference = (v: unknown): unknown => {
      if (typeof v === "number") {
        const r = Math.round(v * 100) / 100;
        return Object.is(r, -0) ? 0 : r;
      }
      if (Array.isArray(v)) return v.map(reference);
      if (v && typeof v === "object") {
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(v).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))) {
          const val = (v as Record<string, unknown>)[k];
          if (val !== undefined) out[k] = reference(val);
        }
        return out;
      }
      return v;
    };
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const gen = (depth: number): unknown => {
      const r = rnd();
      if (depth > 3 || r < 0.3) return [1.005, -0.004, 1e21, Number.NaN, Infinity, "é\"<", true, false, null, undefined, 0, -0, 123.456][Math.floor(rnd() * 13)];
      if (r < 0.5) return Array.from({ length: Math.floor(rnd() * 4) }, () => gen(depth + 1));
      const o: Record<string, unknown> = {};
      for (const k of KEYS) if (rnd() < 0.4) o[k] = gen(depth + 1);
      return o;
    };
    for (let i = 0; i < 2000; i++) {
      const v = gen(0);
      expect(entityJson(v)).toBe(JSON.stringify(reference(v)) ?? "undefined");
    }
    for (const n of sampleScene().nodes.values()) expect(entityJson(n)).toBe(JSON.stringify(reference(n)));
    // already-canonical entities (the fast path) and whole bodies: identical to the reference line by line
    const big = bigScene(300);
    for (const n of big.nodes.values()) expect(entityJson(n)).toBe(JSON.stringify(reference(n)));
    for (const l of serializeScene(big).split("\n").slice(0, -1)) expect(l).toBe(JSON.stringify(reference(JSON.parse(l))));
    expect(entityJson(new Date(0))).toBe("{}");
    expect(entityJson({ b: 1.234, a: [{ y: 0.005, x: -0 }] })).toBe('{"a":[{"x":0,"y":0.01}],"b":1.23}');
  });
});
