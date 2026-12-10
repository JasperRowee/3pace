import { describe, expect, it } from "vitest";
import { isDesignContent, parseScene, serializeScene } from "../serialize/canonical.ts";
import { emptyDesignScene } from "../serialize/canonical.ts";
import {
  checkDeckIntegrity,
  deckEntityKey,
  emptyDeck,
  isSlideContent,
  parseDeck,
  scanJsonText,
  serializeDeck,
  slideEntityLineKeys,
  slideFrameOf,
  slideOrder,
  SLIDE_PALETTE,
} from "./deck.ts";
import { applySlideOps } from "./ops.ts";

const gen = () => {
  let n = 0;
  return (p: "pg" | "nd") => `${p}_t${(++n).toString(36)}`;
};

function sampleDeck() {
  const r = applySlideOps(
    emptyDeck(),
    [
      { op: "add_slide", id: "pg_b", layout: "title_content", title: "议程", bullets: ["一", "二"], notes: "讲两点" },
      { op: "set_slide_meta", id: "pg_b", transition: { kind: "fade", ms: 300 } },
    ],
    { newId: gen() },
  );
  if (!r.ok) throw new Error(r.reason);
  return r.deck;
}

describe("slide deck canonical body", () => {
  it("round-trips byte-identically and is idempotent", () => {
    const text = serializeDeck(sampleDeck());
    expect(isSlideContent(text)).toBe(true);
    const again = serializeDeck(parseDeck(text).deck);
    expect(again).toBe(text);
    expect(checkDeckIntegrity(text, { canonical: true })).toEqual({ ok: true });
  });

  it("header first, a slide line right before its page line, end line last", () => {
    const lines = serializeDeck(sampleDeck()).split("\n");
    expect(lines[0]).toBe('{"v":1,"kind":"3pace-slide","deck":{"aspect":"16:9","theme":"mono-light"}}');
    expect(lines.at(-1)).toBe('{"t":"end"}');
    const i = lines.findIndex((l) => l.startsWith('{"t":"slide","id":"pg_b"'));
    expect(lines[i + 1]!.startsWith('{"t":"page","id":"pg_b"')).toBe(true);
    expect(lines[i]).toBe('{"t":"slide","id":"pg_b","layout":"title_content","notes":"讲两点","transition":{"kind":"fade","ms":300},"bg":"paper"}');
  });

  it("entity keys: deck / slide / page / node", () => {
    const keys = slideEntityLineKeys(serializeDeck(sampleDeck()));
    expect(keys[0]).toBe("deck:main");
    expect(keys).toContain("slide:pg_b");
    expect(keys).toContain("page:pg_b");
    expect(keys.at(-1)).toBeNull();
    expect(deckEntityKey('{"t":"node","id":"nd_x","type":"rect"}')).toBe("node:nd_x");
  });

  it("design and slide bodies are never confused", () => {
    const design = serializeScene(emptyDesignScene());
    const slide = serializeDeck(emptyDeck());
    expect(isSlideContent(design)).toBe(false);
    expect(isDesignContent(slide)).toBe(false);
    expect(parseDeck(design).report.notDeck).toBe(true);
    // the design loader sees nothing of a slide body
    expect(parseScene(slide).report.legacy).toBe(false);
    expect(parseScene(slide).scene.nodes.size).toBe(0);
  });

  it("unknown slide keys are dropped by the loader and refused by strict integrity", () => {
    const text = serializeDeck(sampleDeck()).replace('"bg":"paper"}', '"bg":"paper","evil":1}');
    const { report } = parseDeck(text);
    expect(report.strippedKeys).toHaveLength(1);
    const v = checkDeckIntegrity(text);
    expect(v.ok).toBe(false);
  });

  it("orphan slide lines, pages without metadata and frameless pages are reported", () => {
    const base = serializeDeck(sampleDeck()).split("\n");
    const orphan = [...base.slice(0, -1), '{"t":"slide","id":"pg_ghost","layout":"blank","notes":"","transition":{"kind":"none","ms":0},"bg":"paper"}', base.at(-1)!].join("\n");
    expect(parseDeck(orphan).report.orphanSlides).toEqual(["pg_ghost"]);
    expect(checkDeckIntegrity(orphan).ok).toBe(false);
    const noMeta = base.filter((l) => !l.startsWith('{"t":"slide","id":"pg_b"')).join("\n");
    expect(parseDeck(noMeta).report.missingMeta).toEqual(["pg_b"]);
    expect(checkDeckIntegrity(noMeta).ok).toBe(false);
    const frameless = base.filter((l) => !l.includes('"preset":"slide-16x9"') || !l.includes('"parentId":"pg_s1"')).join("\n");
    expect(parseDeck(frameless).report.frameless).toContain("pg_s1");
  });

  it("strict canonical check refuses anything the loader would rewrite", () => {
    const text = serializeDeck(sampleDeck());
    const reordered = text.replace('{"t":"slide","id":"pg_b","layout":"title_content"', '{"layout":"title_content","t":"slide","id":"pg_b"');
    expect(checkDeckIntegrity(reordered).ok).toBe(true);
    expect(checkDeckIntegrity(reordered, { canonical: true })).toMatchObject({ ok: false, code: "NOT_CANONICAL" });
    const precision = text.replace('"x":0,', '"x":0.123456789,');
    expect(checkDeckIntegrity(precision, { canonical: true }).ok).toBe(false);
  });

  it("lexical scan: depth, overflowing / imprecise numbers, duplicate keys", () => {
    expect(scanJsonText('{"a":1}')).toBeNull();
    expect(scanJsonText(`${"[".repeat(40)}${"]".repeat(40)}`)?.code).toBe("DEPTH");
    expect(scanJsonText('{"a":1e400}')?.code).toBe("NUMBER");
    expect(scanJsonText('{"a":12345678901234567890}')?.code).toBe("NUMBER");
    expect(scanJsonText('{"a":1,"a":2}')?.code).toBe("DUPLICATE_KEY");
    expect(scanJsonText('{"a":{"a":1},"b":"a"}')).toBeNull();
    const deep = serializeDeck(emptyDeck()).replace('"bg":"paper"}', `"bg":"paper","x":${"[".repeat(5000)}${"]".repeat(5000)}}`);
    expect(() => checkDeckIntegrity(deep)).not.toThrow();
    expect(checkDeckIntegrity(deep).ok).toBe(false);
  });

  it("limits: more than 200 slides / oversized body are refused", () => {
    const text = serializeDeck(emptyDeck());
    expect(checkDeckIntegrity(text + " ".repeat(8 * 1024 * 1024)).ok).toBe(false);
    let d = emptyDeck();
    const g = gen();
    const ops = Array.from({ length: 100 }, () => ({ op: "add_slide" as const, layout: "blank" as const }));
    let r = applySlideOps(d, ops, { newId: g });
    expect(r.ok).toBe(true);
    d = (r as { deck: typeof d }).deck;
    r = applySlideOps(d, ops, { newId: g });
    expect(r.ok).toBe(false);
  });

  it("every slide has exactly one 1920×1080 artboard; mono palette has no blue", () => {
    const d = sampleDeck();
    for (const id of slideOrder(d)) expect(slideFrameOf(d, id)).toMatchObject({ x: 0, y: 0, w: 1920, h: 1080, preset: "slide-16x9" });
    const colors = Object.values(SLIDE_PALETTE).flatMap((p) => Object.values(p));
    for (const c of colors) {
      expect(c.toLowerCase()).not.toBe(["#1a", "73", "e8"].join(""));
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
      expect(r).toBe(g);
      expect(g).toBe(b);
    }
  });
});
