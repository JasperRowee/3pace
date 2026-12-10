import { describe, expect, it } from "vitest";
import { asset } from "../testing/fixtures.ts";
import { emptyDeck, serializeDeck, slideEntityLineKeys, slideFrameOf, type SlideDeck } from "./deck.ts";
import { applySlideHunks, slideHunkJoin } from "./hunks.ts";
import { applySlideOps, type SlideOp } from "./ops.ts";
import { deckToPptxParts, xmlText } from "./pptx.ts";
import { slideToSvg } from "./svg.ts";

const gen = () => {
  let n = 0;
  return (p: "pg" | "nd") => `${p}_h${(++n).toString(36)}`;
};
function ok(d: SlideDeck, ops: SlideOp[], g = gen()): SlideDeck {
  const r = applySlideOps(d, ops, { newId: g });
  if (!r.ok) throw new Error(r.reason);
  return r.deck;
}

/** Entity-level hunks: one per changed key (before / after lines). */
function hunksOf(before: string, after: string) {
  const b = new Map(before.split("\n").map((l, i) => [slideEntityLineKeys(before)[i], l]));
  const a = new Map(after.split("\n").map((l, i) => [slideEntityLineKeys(after)[i], l]));
  const out: Array<{ key: string; before: string; after: string }> = [];
  for (const k of new Set([...b.keys(), ...a.keys()])) {
    if (!k) continue;
    if (b.get(k) !== a.get(k)) out.push({ key: k, before: b.get(k) ?? "", after: a.get(k) ?? "" });
  }
  return out;
}

describe("slide review hunks", () => {
  const base = ok(emptyDeck(), [{ op: "add_slide", id: "pg_a", title: "A", notes: "n" }]);
  const baseText = serializeDeck(base);

  it("accepting every hunk reproduces the proposal exactly", () => {
    const next = ok(base, [{ op: "set_slide_meta", id: "pg_a", notes: "新备注" }, { op: "add_slide", id: "pg_c", title: "C" }, { op: "set_deck", theme: "mono-dark" }]);
    const nextText = serializeDeck(next);
    const r = applySlideHunks(baseText, hunksOf(baseText, nextText));
    expect(r).toEqual({ ok: true, text: nextText });
  });

  it("stale entity → STALE; accepting a new slide's metadata without its page → refused", () => {
    const next = ok(base, [{ op: "set_slide_meta", id: "pg_a", notes: "AI" }]);
    const hs = hunksOf(baseText, serializeDeck(next));
    const edited = serializeDeck(ok(base, [{ op: "set_slide_meta", id: "pg_a", notes: "用户改过" }]));
    expect(applySlideHunks(edited, hs)).toMatchObject({ ok: false, code: "STALE" });
    const added = serializeDeck(ok(base, [{ op: "add_slide", id: "pg_n", title: "N" }]));
    const onlyMeta = hunksOf(baseText, added).filter((h) => h.key === "slide:pg_n");
    expect(applySlideHunks(baseText, onlyMeta).ok).toBe(false);
  });

  it("join rule keeps a slide line and its page line in one hunk", () => {
    const slide = '{"t":"slide","id":"pg_n","layout":"blank","notes":"","transition":{"kind":"none","ms":0},"bg":"paper"}';
    const page = '{"t":"page","id":"pg_n","name":"Slide","z":"k"}';
    expect(slideHunkJoin({ oldLines: [], newLines: [slide] }, { oldLines: [], newLines: [page] })).toBe(true);
    expect(slideHunkJoin({ oldLines: [], newLines: [slide] }, { oldLines: [], newLines: ['{"t":"page","id":"pg_other","name":"x","z":"m"}'] })).toBe(false);
  });
});

describe("PPTX parts (editable OOXML) and slide SVG", () => {
  const withShapes = () => {
    let d = ok(emptyDeck(), [{ op: "add_slide", id: "pg_a", layout: "title_content", title: "标题 <&>", bullets: ["要点一", "要点二"], notes: "演讲者备注\n第二行" }]);
    const f = slideFrameOf(d, "pg_a")!;
    d = ok(d, [
      {
        op: "scene",
        ops: [
          { op: "add_asset", asset: { ...asset("as_p", "att_photo") } },
          { op: "create_node", node: { id: "nd_e", type: "ellipse", parentId: f.id, x: 100, y: 100, w: 50, h: 50, fills: [{ type: "solid", color: "#3d3d3d", alpha: 1 }] } },
          { op: "create_node", node: { id: "nd_ar", type: "arrow", parentId: f.id, x: 10, y: 10, w: 100, h: 0, points: [0, 0, 100, 0], stroke: { color: "#0d0d0d", width: 2, alpha: 1 } } },
          { op: "create_node", node: { id: "nd_i", type: "image", parentId: f.id, x: 300, y: 300, w: 320, h: 240, assetId: "as_p" } },
        ],
      },
      { op: "set_slide_meta", id: "pg_a", transition: { kind: "fade", ms: 300 } },
    ]);
    return d;
  };

  it("emits a complete package: content types, presentation size, one slide + notes slide per page", () => {
    const parts = deckToPptxParts(withShapes(), { title: "简报", image: () => ({ data: new Uint8Array([137, 80, 78, 71]), ext: "png" }) });
    const names = parts.map((p) => p.name);
    expect(names[0]).toBe("[Content_Types].xml");
    for (const n of ["ppt/presentation.xml", "ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/notesSlides/notesSlide2.xml", "ppt/slideMasters/slideMaster1.xml", "ppt/theme/theme1.xml", "ppt/media/image1.png"]) expect(names).toContain(n);
    const pres = parts.find((p) => p.name === "ppt/presentation.xml")!.data as string;
    expect(pres).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
    const slide = parts.find((p) => p.name === "ppt/slides/slide2.xml")!.data as string;
    // real editable objects: text boxes with runs, preset ellipse, custom-geometry arrow with an arrow head, a picture
    expect(slide).toContain('txBox="1"');
    expect(slide).toContain("<a:t>标题 &lt;&amp;&gt;</a:t>");
    expect(slide).toContain("<a:t>要点二</a:t>");
    expect(slide).toContain('prst="ellipse"');
    expect(slide).toContain('<a:tailEnd type="triangle"/>');
    expect(slide).toContain("<p:pic>");
    expect(slide).toContain("<p:fade/>");
    expect((slide.match(/<p:pic>/g) ?? []).length).toBe(1);
    const notes = parts.find((p) => p.name === "ppt/notesSlides/notesSlide2.xml")!.data as string;
    expect(notes).toContain("<a:t>演讲者备注</a:t>");
    expect(notes).toContain("<a:t>第二行</a:t>");
  });

  it("4:3 decks get a 4:3 slide size; images without bytes are left out (never a whole-slide bitmap)", () => {
    const d = ok(withShapes(), [{ op: "set_deck", aspect: "4:3" }]);
    const parts = deckToPptxParts(d);
    expect(parts.find((p) => p.name === "ppt/presentation.xml")!.data).toContain('<p:sldSz cx="9144000" cy="6858000"/>');
    expect(parts.some((p) => p.name.startsWith("ppt/media/"))).toBe(false);
    for (const p of parts) if (p.name.startsWith("ppt/slides/slide")) expect(String(p.data)).not.toContain("<p:pic>");
  });

  it("XML text strips control characters and lone surrogates", () => {
    expect(xmlText("a\u0001b\uD800c<")).toBe("abc&lt;");
  });

  it("slide SVG renders only the artboard and never references remote URLs", () => {
    const svg = slideToSvg(withShapes(), "pg_a", { assetHref: () => "https://evil.example/x.png" });
    expect(svg).toContain('viewBox="0 0 1920 1080"');
    expect(svg).not.toContain("evil.example");
    expect(svg).not.toMatch(/<script|foreignObject/i);
  });
});
