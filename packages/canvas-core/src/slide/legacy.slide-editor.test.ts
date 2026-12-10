import { describe, expect, it } from "vitest";
import { checkDeckIntegrity, serializeDeck, slideOrder } from "./deck.ts";
import { deckPlainText, deckToLegacySlides, legacyToDeck, parseLegacySlideHtml, type LegacySlidePage } from "./legacy.ts";

const SLIDES: LegacySlidePage[] = [
  { id: "sl_cover", title: "3pace 产品简报", subtitle: "本地优先 · 多智能体", bullets: [""], notes: "开场 30 秒" },
  { id: "sl_2", title: "核心能力 & <边界>", subtitle: "", bullets: ["多 Bot 群聊", "三层权限护栏", "一体化文档"], notes: "" },
  { id: "s-3", title: "带副标题的内容页", subtitle: "不会丢的副标题", bullets: ["要点"], notes: "第三页备注\n第二行" },
];

/** The legacy editor's own HTML writer (packages/desktop/src/views/docs/slideSource.ts). */
function legacyHtml(slides: LegacySlidePage[]): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return slides
    .map(
      (sl) =>
        `<section class="tp-slide" data-id="${esc(sl.id)}"${sl.notes ? ` data-notes="${esc(sl.notes)}"` : ""}>\n  <h1>${esc(sl.title)}</h1>\n  <p class="subtitle">${esc(sl.subtitle ?? "")}</p>\n  <ul>\n${sl.bullets.map((b) => `    <li>${esc(b)}</li>`).join("\n")}\n  </ul>\n</section>`,
    )
    .join("\n\n");
}

const norm = (p: LegacySlidePage[]) => p.map((s) => ({ id: s.id, title: s.title, subtitle: s.subtitle ?? "", bullets: s.bullets.filter((b) => b !== ""), notes: s.notes ?? "" }));

describe("legacy slide migration (lossless)", () => {
  it("doc.slides → deck → doc.slides keeps every id, title, subtitle, bullet and note", () => {
    const { deck, source } = legacyToDeck({ content: "", slides: SLIDES });
    expect(source).toBe("slides");
    expect(checkDeckIntegrity(serializeDeck(deck), { canonical: true })).toEqual({ ok: true });
    expect(norm(deckToLegacySlides(deck))).toEqual(norm(SLIDES));
    expect(deck.slides.get(slideOrder(deck)[0]!)?.layout).toBe("title");
    expect(deck.slides.get(slideOrder(deck)[1]!)?.layout).toBe("title_content");
  });

  it("the old <section> HTML parses DOM-free with the same mapping as the legacy DOMParser reader", () => {
    const html = legacyHtml(SLIDES);
    expect(norm(parseLegacySlideHtml(html)!)).toEqual(norm(SLIDES));
    const { deck, source } = legacyToDeck({ content: html, slides: null });
    expect(source).toBe("html");
    expect(norm(deckToLegacySlides(deck))).toEqual(norm(SLIDES));
  });

  it("JSON SlidePage[] and Markdown bodies migrate", () => {
    expect(norm(deckToLegacySlides(legacyToDeck({ content: JSON.stringify(SLIDES) }).deck))).toEqual(norm(SLIDES));
    const md = legacyToDeck({ content: "# 第一页\n- a\n- b\n---\n# 第二页\n正文段落" });
    expect(md.source).toBe("markdown");
    const pages = deckToLegacySlides(md.deck);
    expect(pages.map((p) => p.title)).toEqual(["第一页", "第二页"]);
    expect(pages[0]!.bullets).toEqual(["a", "b"]);
    expect(deckPlainText(md.deck)).toContain("正文段落");
  });

  it("unstructured HTML is kept verbatim (every character) as legacy:html text", () => {
    const raw = `<div style="x">自定义 <b>HTML</b> 演示 ${"长".repeat(30_000)}</div>`;
    const { deck, source } = legacyToDeck({ content: raw });
    expect(source).toBe("raw");
    const kept = [...deck.scene.nodes.values()]
      .filter((n) => n.name === "legacy:html")
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((n) => (n.type === "text" ? n.text : ""))
      .join("");
    expect(kept).toBe(raw);
    expect(checkDeckIntegrity(serializeDeck(deck)).ok).toBe(true);
  });

  it("migration is deterministic (same legacy body → same deck bytes) and ids map stably", () => {
    const a = serializeDeck(legacyToDeck({ slides: SLIDES }).deck);
    const b = serializeDeck(legacyToDeck({ slides: SLIDES }).deck);
    expect(a).toBe(b);
    expect(slideOrder(legacyToDeck({ slides: SLIDES }).deck)).toEqual(["pg_sl_cover", "pg_sl_2", "pg_s-3"]);
  });

  it("an already-migrated deck body is returned as is", () => {
    const text = serializeDeck(legacyToDeck({ slides: SLIDES }).deck);
    const again = legacyToDeck({ content: text, slides: [{ id: "x", title: "ignored", bullets: [] }] });
    expect(again.source).toBe("deck");
    expect(serializeDeck(again.deck)).toBe(text);
  });
});

describe("legacy migration boundaries (Astra 6.2 round 2): lossless or explicitly blocked", () => {
  const pages = (n: number): LegacySlidePage[] => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, title: `第 ${i + 1} 页`, bullets: [`要点 ${i + 1}`], notes: `备注 ${i + 1}` }));

  it("exactly 200 legacy slides migrate completely (the seed page never takes a slot)", () => {
    const r = legacyToDeck({ content: "", slides: pages(200) });
    expect(r.losses).toEqual([]);
    expect(slideOrder(r.deck)).toHaveLength(200);
    expect(norm(deckToLegacySlides(r.deck))).toEqual(norm(pages(200)));
    expect(checkDeckIntegrity(serializeDeck(r.deck), { canonical: true })).toEqual({ ok: true });
  });

  it("more slides than the deck holds → never throws, reported as a loss (the caller must block the save)", () => {
    const r = legacyToDeck({ content: "", slides: pages(201) });
    expect(r.losses.length).toBeGreaterThan(0);
    expect(r.losses.join()).toContain("201");
  });

  it("speaker notes longer than the deck limit are never silently truncated: reported as a loss", () => {
    const long = "备".repeat(20_011);
    const r = legacyToDeck({ content: "", slides: [{ id: "a", title: "T", bullets: [], notes: long }] });
    expect(r.losses.length).toBeGreaterThan(0);
    // a note within the limit is kept byte for byte
    const ok = legacyToDeck({ content: "", slides: [{ id: "a", title: "T", bullets: [], notes: "备".repeat(20_000) }] });
    expect(ok.losses).toEqual([]);
    expect(ok.deck.slides.get(slideOrder(ok.deck)[0]!)?.notes).toBe("备".repeat(20_000));
  });

  it("<section> HTML: extra paragraphs, second headings, tables and text outside sections survive as slide text", () => {
    const html = [
      "<p>导语：写在第一页之前</p>",
      '<section class="tp-slide" data-id="a" data-notes="n1"><h1>标题</h1><p class="subtitle">副标题</p><p>额外段落 A</p><h2>第二个标题</h2><ul><li>x</li></ul><table><tr><td>单元格 B</td></tr></table></section>',
      "<div>两页之间的说明</div>",
      '<section data-id="b"><h1>第二页</h1><blockquote>引用 C</blockquote></section>',
      "<footer>页脚 D</footer>",
    ].join("\n");
    const r = legacyToDeck({ content: html, slides: null });
    expect(r.source).toBe("html");
    expect(r.losses).toEqual([]);
    const text = deckPlainText(r.deck);
    for (const s of ["导语：写在第一页之前", "额外段落 A", "第二个标题", "单元格 B", "两页之间的说明", "引用 C", "页脚 D", "标题", "副标题", "x", "第二页"]) expect(text).toContain(s);
    expect(r.deck.slides.get(slideOrder(r.deck)[0]!)?.notes).toBe("n1");
    expect(checkDeckIntegrity(serializeDeck(r.deck), { canonical: true })).toEqual({ ok: true });
  });

  it("custom HTML next to doc.slides: neither source loses text (notes from doc.slides, extra text from the HTML)", () => {
    const html = '<section data-id="a"><h1>新标题</h1><p class="subtitle">S</p><p>只在 HTML 里的段落</p><ul><li>b1</li></ul></section>';
    const r = legacyToDeck({ content: html, slides: [{ id: "a", title: "新标题", subtitle: "S", bullets: ["b1"], notes: "只在 slides 里的备注" }] });
    expect(r.losses).toEqual([]);
    const text = deckPlainText(r.deck);
    expect(text).toContain("只在 HTML 里的段落");
    expect(text).toContain("只在 slides 里的备注");
  });

  it("over-long titles / bullet bodies are split across text nodes instead of throwing or truncating", () => {
    const title = "题".repeat(25_000);
    const bullets = Array.from({ length: 30 }, (_, i) => `${i}`.padEnd(1_000, "要"));
    const r = legacyToDeck({ content: "", slides: [{ id: "a", title, bullets, notes: "" }, { id: "b", title: "二", bullets: [] }] });
    expect(r.losses).toEqual([]);
    const all = deckPlainText(r.deck).replace(/\n/g, "");
    expect(all).toContain(title);
    for (const b of bullets) expect(all).toContain(b);
    expect(checkDeckIntegrity(serializeDeck(r.deck), { canonical: true })).toEqual({ ok: true });
  });

  it("raw bodies too large for one deck are reported as a loss instead of being cut", () => {
    const r = legacyToDeck({ content: "<div>" + "字".repeat(9_000_000) + "</div>", slides: null });
    expect(r.losses.length).toBeGreaterThan(0);
  });
});

describe("legacy images (Astra 6.2 round 3): kept as image nodes, or reported — never dropped silently", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const imagesOf = (deck: ReturnType<typeof legacyToDeck>["deck"]) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "image").map((n) => ({ name: n.name, attachmentId: deck.scene.assets.get((n as { assetId: string }).assetId)?.attachmentId, parent: n.parentId }));

  it("an attachment image in a <section> becomes an image node on that slide with its alt text; nothing reported lost", () => {
    const html = '<section data-id="a"><h1>封面</h1><img src="/api/attachments/att_logo1/logo.png" alt="公司标志" width="320" height="160"><ul><li>x</li></ul></section>';
    const r = legacyToDeck({ content: html, slides: null });
    expect(r.losses).toEqual([]);
    const imgs = imagesOf(r.deck);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toMatchObject({ attachmentId: "att_logo1" });
    expect(imgs[0]!.name).toContain("公司标志");
    expect(r.deck.scene.assets.size).toBe(1);
    expect([...r.deck.scene.assets.values()][0]).toMatchObject({ attachmentId: "att_logo1", mime: "image/png", name: "logo.png" });
    expect(checkDeckIntegrity(serializeDeck(r.deck), { canonical: true })).toEqual({ ok: true });
  });

  it("an inline data: PNG (or a remote / relative image) cannot be carried → reported as a loss; its alt text is kept", () => {
    for (const src of [PNG, "https://cdn.example.com/a.png", "img/local.png"]) {
      const r = legacyToDeck({ content: `<section data-id="a"><h1>T</h1><p><img src="${src}" alt="内嵌图说明"></p></section>`, slides: null });
      expect(r.losses.join(), src).toMatch(/图片/);
      expect(deckPlainText(r.deck) + imagesOf(r.deck).map((i) => i.name).join()).toContain("内嵌图说明");
    }
  });

  it("other embedded media (inline svg, video, iframe, object, CSS background images) are reported as losses", () => {
    for (const media of ['<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>', '<video src="/api/attachments/att_v/v.mp4"></video>', '<iframe src="https://x.example"></iframe>', '<object data="x.swf"></object>', '<div style="background-image:url(/api/attachments/att_b/b.png)">bg</div>']) {
      const r = legacyToDeck({ content: `<section><h1>T</h1>${media}</section>`, slides: null });
      expect(r.losses.length, media).toBeGreaterThan(0);
    }
  });

  it("images in text outside sections, Markdown images and raw HTML images follow the same rule", () => {
    const outside = legacyToDeck({ content: '<img src="/api/attachments/att_o/o.jpg" alt="页外图"><section><h1>T</h1></section>', slides: null });
    expect(outside.losses).toEqual([]);
    expect(imagesOf(outside.deck).map((i) => i.attachmentId)).toEqual(["att_o"]);
    const md = legacyToDeck({ content: "# 一\n![图一](/api/attachments/att_m/m.png)\n---\n# 二\n![外链](https://x.example/y.png)", slides: null });
    expect(md.source).toBe("markdown");
    expect(imagesOf(md.deck).map((i) => i.attachmentId)).toEqual(["att_m"]);
    expect(md.losses.join()).toMatch(/图片/);
    const raw = legacyToDeck({ content: '<div class="custom"><img src="/api/attachments/att_r/r.webp" alt="原始"></div>', slides: null });
    expect(raw.source).toBe("raw");
    expect(raw.losses).toEqual([]);
    expect(imagesOf(raw.deck).map((i) => i.attachmentId)).toEqual(["att_r"]);
  });

  it("doc.slides + a custom <section> body with an image: the image is added to the matching slide", () => {
    const r = legacyToDeck({
      content: '<section data-id="a"><h1>A</h1><img src="/api/attachments/att_s/s.png" alt="补图"></section>',
      slides: [{ id: "a", title: "A", bullets: [] }],
    });
    expect(r.losses).toEqual([]);
    const imgs = imagesOf(r.deck);
    expect(imgs.map((i) => i.attachmentId)).toEqual(["att_s"]);
    expect(imgs[0]!.name).toContain("补图");
  });

  it("migration with images is deterministic (same legacy body → same deck bytes)", () => {
    const html = '<section data-id="a"><h1>封面</h1><img src="/api/attachments/att_logo1/logo.png" alt="L"></section>';
    expect(serializeDeck(legacyToDeck({ content: html }).deck)).toBe(serializeDeck(legacyToDeck({ content: html }).deck));
  });
});

describe("legacy media detection is precise", () => {
  it("prose mentioning url( is not media; a <style> background image is", () => {
    expect(legacyToDeck({ content: "<section><h1>T</h1><p>调用 url(x) 即可</p></section>" }).losses).toEqual([]);
    expect(legacyToDeck({ content: "<style>.a{background:url(/x.png)}</style><section><h1>T</h1></section>" }).losses.length).toBeGreaterThan(0);
  });
});

describe("legacy migration round 4: every reference and every page is accounted for", () => {
  type Deck = ReturnType<typeof legacyToDeck>["deck"];
  const imageNodes = (deck: Deck, pageId?: string) =>
    [...deck.scene.nodes.values()]
      .filter((n) => n.type === "image")
      .filter((n) => !pageId || slideOrder(deck).includes(pageId) && pageOf(deck, n.id) === pageId)
      .map((n) => ({ name: n.name, visible: n.visible, att: deck.scene.assets.get((n as { assetId: string }).assetId)?.attachmentId }));
  const pageOf = (deck: Deck, id: string): string | null => {
    let cur = deck.scene.nodes.get(id);
    while (cur && !cur.parentId.startsWith("pg_")) cur = deck.scene.nodes.get(cur.parentId);
    return cur?.parentId ?? null;
  };
  const textOfPage = (deck: Deck, pageId: string) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "text" && pageOf(deck, n.id) === pageId).map((n) => (n as { text: string }).text).join("\n");

  it("srcset candidates that are attachments are kept as (hidden) image nodes next to the src image; nothing lost", () => {
    const html = '<section data-id="a"><h1>T</h1><img src="/api/attachments/att_1x/p.png" srcset="/api/attachments/att_1x/p.png 1x, /api/attachments/att_2x/p@2x.png 2x" alt="图"></section>';
    const r = legacyToDeck({ content: html, slides: null });
    expect(r.losses).toEqual([]);
    const imgs = imageNodes(r.deck);
    expect(imgs.map((i) => i.att).sort()).toEqual(["att_1x", "att_2x"]);
    expect(imgs.find((i) => i.att === "att_1x")!.visible).toBe(true);
    expect(imgs.find((i) => i.att === "att_2x")!.visible).toBe(false);
  });

  it("a srcset candidate the deck cannot reference (remote / data:) is reported as a loss", () => {
    const html = '<section><h1>T</h1><img src="/api/attachments/att_1x/p.png" srcset="https://cdn.example/p@2x.png 2x" alt="图"></section>';
    expect(legacyToDeck({ content: html, slides: null }).losses.join()).toMatch(/图片/);
  });

  it("Markdown mixed with HTML: both `![](attachment)` and `<img src=attachment>` become image nodes on their slide", () => {
    const md = '# 第一页\n<div class="note">说明</div>\n![甲](/api/attachments/att_md/a.png)\n---\n# 第二页\n<img src="/api/attachments/att_html/b.jpg" alt="乙">';
    const r = legacyToDeck({ content: md, slides: null });
    expect(r.source).toBe("markdown");
    expect(r.losses).toEqual([]);
    const [p1, p2] = slideOrder(r.deck);
    expect(imageNodes(r.deck, p1).map((i) => i.att)).toEqual(["att_md"]);
    expect(imageNodes(r.deck, p2).map((i) => i.att)).toEqual(["att_html"]);
  });

  it("doc.slides has 1 slide, the HTML body has 2: the 2nd HTML slide stays its own slide (text + image on it)", () => {
    const html = '<section data-id="a"><h1>一</h1></section><section data-id="b"><h1>第二页标题</h1><p>第二页正文</p><img src="/api/attachments/att_p2/x.png" alt="二图"></section>';
    const r = legacyToDeck({ content: html, slides: [{ id: "a", title: "一", bullets: ["只在 slides 里"] }] });
    expect(r.losses).toEqual([]);
    const order = slideOrder(r.deck);
    expect(order).toHaveLength(2);
    expect(textOfPage(r.deck, order[0]!)).toContain("只在 slides 里");
    expect(textOfPage(r.deck, order[0]!)).not.toContain("第二页标题");
    expect(textOfPage(r.deck, order[1]!)).toContain("第二页标题");
    expect(textOfPage(r.deck, order[1]!)).toContain("第二页正文");
    expect(imageNodes(r.deck, order[1]!).map((i) => i.att)).toEqual(["att_p2"]);
    expect(imageNodes(r.deck, order[0]!)).toEqual([]);
  });

  it("doc.slides has 2 slides, the HTML body has 1: the extra structured slide is kept as its own slide", () => {
    const r = legacyToDeck({ content: '<section data-id="a"><h1>一</h1></section>', slides: [{ id: "a", title: "一", bullets: [] }, { id: "b", title: "二", bullets: ["b1"], notes: "备注二" }] });
    expect(r.losses).toEqual([]);
    const order = slideOrder(r.deck);
    expect(order).toHaveLength(2);
    expect(textOfPage(r.deck, order[1]!)).toContain("b1");
    expect(r.deck.slides.get(order[1]!)?.notes).toBe("备注二");
  });

  it("notes from both sources are kept (HTML data-notes + doc.slides notes)", () => {
    const r = legacyToDeck({ content: '<section data-id="a" data-notes="HTML 备注"><h1>一</h1></section>', slides: [{ id: "a", title: "一", bullets: [], notes: "数组备注" }] });
    expect(r.losses).toEqual([]);
    const n = r.deck.slides.get(slideOrder(r.deck)[0]!)!.notes;
    expect(n).toContain("HTML 备注");
    expect(n).toContain("数组备注");
  });

  it("link targets are kept as text next to the link; any other URL-bearing attribute the deck cannot keep is a loss", () => {
    const linked = legacyToDeck({ content: '<section><h1>T</h1><p>详见 <a href="https://docs.example/spec">规格</a></p></section>', slides: null });
    expect(linked.losses).toEqual([]);
    expect(deckPlainText(linked.deck)).toContain("https://docs.example/spec");
    const poster = legacyToDeck({ content: '<section><h1>T</h1><div data-bg="/api/attachments/att_bg/bg.png">x</div></section>', slides: null });
    expect(poster.losses.length).toBeGreaterThan(0);
  });

  it("every attachment referenced anywhere in the body must survive: an image attachment only inside a comment / unknown tag is a loss", () => {
    const r = legacyToDeck({ content: '<section><h1>T</h1><!-- <img src="/api/attachments/att_hidden/h.png"> --></section>', slides: null });
    expect(r.losses.length).toBeGreaterThan(0);
  });
});

describe("legacy migration round 5: doc.slides × <section> pages are matched by stable identity, never by shifting indices", () => {
  type Deck = ReturnType<typeof legacyToDeck>["deck"];
  const pageOf = (deck: Deck, id: string): string | null => {
    let cur = deck.scene.nodes.get(id);
    while (cur && !cur.parentId.startsWith("pg_")) cur = deck.scene.nodes.get(cur.parentId);
    return cur?.parentId ?? null;
  };
  const textOf = (deck: Deck, pageId: string) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "text" && pageOf(deck, n.id) === pageId).map((n) => (n as { text: string }).text).join("\n");
  const imagesOf = (deck: Deck, pageId: string) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "image" && pageOf(deck, n.id) === pageId).map((n) => deck.scene.assets.get((n as { assetId: string }).assetId)?.attachmentId);
  /** per slide: [title marker found on it, images, notes] */
  const layout = (deck: Deck, markers: string[]) =>
    slideOrder(deck).map((id) => ({ page: markers.filter((m) => textOf(deck, id).includes(m)), images: imagesOf(deck, id), notes: deck.slides.get(id)!.notes }));
  const sec = (id: string, title: string, extra = "") => `<section class="tp-slide" data-id="${id}"><h1>${title}</h1>${extra}</section>`;
  const A = { id: "a", title: "页A", subtitle: "", bullets: ["A要点"], notes: "备注A" };
  const B = { id: "b", title: "页B", subtitle: "", bullets: ["B要点"], notes: "备注B" };
  const imgB = '<img src="/api/attachments/att_b/b.png" alt="B图">';
  const M = ["页X", "页A", "页B", "页Y", "页Z", "页W"];

  it("prepended HTML slide [X, A, B]: exactly 3 slides in that order, B keeps its image AND its notes on one slide (Astra probe)", () => {
    const r = legacyToDeck({ content: sec("x", "页X") + sec("a", "页A") + sec("b", "页B", imgB), slides: [A, B] });
    expect(r.losses).toEqual([]);
    expect(layout(r.deck, M)).toEqual([
      { page: ["页X"], images: [], notes: "" },
      { page: ["页A"], images: [], notes: "备注A" },
      { page: ["页B"], images: ["att_b"], notes: "备注B" },
    ]);
  });

  it("inserted in the middle [A, X, B] and several inserts [X, A, Y, Z, B, W]: exact order, nothing split", () => {
    const mid = legacyToDeck({ content: sec("a", "页A") + sec("x", "页X") + sec("b", "页B", imgB), slides: [A, B] });
    expect(mid.losses).toEqual([]);
    expect(layout(mid.deck, M).map((p) => p.page)).toEqual([["页A"], ["页X"], ["页B"]]);
    expect(layout(mid.deck, M)[2]).toEqual({ page: ["页B"], images: ["att_b"], notes: "备注B" });
    const many = legacyToDeck({ content: sec("x", "页X") + sec("a", "页A") + sec("y", "页Y") + sec("z", "页Z") + sec("b", "页B", imgB) + sec("w", "页W"), slides: [A, B] });
    expect(many.losses).toEqual([]);
    expect(layout(many.deck, M).map((p) => p.page)).toEqual([["页X"], ["页A"], ["页Y"], ["页Z"], ["页B"], ["页W"]]);
    expect(layout(many.deck, M)[4]).toEqual({ page: ["页B"], images: ["att_b"], notes: "备注B" });
  });

  it("structured slides missing from the HTML stay in place between their neighbours [A, (C), B]", () => {
    const C = { id: "c", title: "页C", subtitle: "", bullets: [], notes: "备注C" };
    const r = legacyToDeck({ content: sec("x", "页X") + sec("a", "页A") + sec("b", "页B"), slides: [A, C, B] });
    expect(r.losses).toEqual([]);
    expect(layout(r.deck, [...M, "页C"]).map((p) => p.page)).toEqual([["页X"], ["页A"], ["页C"], ["页B"]]);
  });

  it("duplicate titles / empty slides are matched by id, not by text", () => {
    const S1 = { id: "s1", title: "同名", subtitle: "", bullets: ["一"], notes: "n1" };
    const S2 = { id: "s2", title: "同名", subtitle: "", bullets: [], notes: "" };
    const r = legacyToDeck({ content: sec("new", "同名") + sec("s1", "同名") + '<section class="tp-slide" data-id="s2"></section>', slides: [S1, S2] });
    expect(r.losses).toEqual([]);
    const order = slideOrder(r.deck);
    expect(order).toHaveLength(3);
    expect(r.deck.slides.get(order[1]!)!.notes).toBe("n1");
    expect(textOf(r.deck, order[1]!)).toContain("一");
  });

  it("a reordered body [B, A] cannot be merged one-to-one without guessing → reported as a loss", () => {
    const r = legacyToDeck({ content: sec("b", "页B", imgB) + sec("a", "页A"), slides: [A, B] });
    expect(r.losses.join()).toMatch(/页序/);
  });

  it("duplicate slide ids (HTML or doc.slides) are ambiguous → reported as a loss", () => {
    expect(legacyToDeck({ content: sec("a", "页A") + sec("a", "页A2"), slides: [A, B] }).losses.join()).toMatch(/重复/);
    expect(legacyToDeck({ content: sec("a", "页A"), slides: [A, { ...B, id: "a" }] }).losses.join()).toMatch(/重复/);
  });

  it("id-less HTML slides: same count → by position; otherwise by a title unique on both sides; duplicate titles → ambiguous loss", () => {
    const same = legacyToDeck({ content: "<section><h1>页A</h1></section><section><h1>页B</h1></section>", slides: [A, B] });
    expect(same.losses).toEqual([]);
    expect(slideOrder(same.deck)).toHaveLength(2);
    // the old editor's id-less HTML next to a longer doc.slides (desktop viewport fixture shape): one slide per page
    const shorter = legacyToDeck({ content: "<section><h1>页A</h1></section>", slides: [A, B] });
    expect(shorter.losses).toEqual([]);
    expect(layout(shorter.deck, M)).toEqual([
      { page: ["页A"], images: [], notes: "备注A" },
      { page: ["页B"], images: [], notes: "备注B" },
    ]);
    const prepended = legacyToDeck({ content: `<section><h1>页X</h1></section><section><h1>页A</h1></section><section><h1>页B</h1>${imgB}</section>`, slides: [A, B] });
    expect(prepended.losses).toEqual([]);
    expect(layout(prepended.deck, M)).toEqual([
      { page: ["页X"], images: [], notes: "" },
      { page: ["页A"], images: [], notes: "备注A" },
      { page: ["页B"], images: ["att_b"], notes: "备注B" },
    ]);
    const dupTitles = legacyToDeck({ content: "<section><h1>同名</h1></section><section><h1>同名</h1></section><section><h1>页X</h1></section>", slides: [{ ...A, title: "同名" }, { ...B, title: "同名" }] });
    expect(dupTitles.losses.join()).toMatch(/对应/);
  });
});

describe("legacy migration round 6: id-less pages are matched by unique titles before position; explicit ids are identity", () => {
  type Deck = ReturnType<typeof legacyToDeck>["deck"];
  const pageOf = (deck: Deck, id: string): string | null => {
    let cur = deck.scene.nodes.get(id);
    while (cur && !cur.parentId.startsWith("pg_")) cur = deck.scene.nodes.get(cur.parentId);
    return cur?.parentId ?? null;
  };
  const textOf = (deck: Deck, pageId: string) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "text" && pageOf(deck, n.id) === pageId).map((n) => (n as { text: string }).text).join("\n");
  const imagesOf = (deck: Deck, pageId: string) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "image" && pageOf(deck, n.id) === pageId).map((n) => deck.scene.assets.get((n as { assetId: string }).assetId)?.attachmentId);
  const A = { id: "a", title: "页A", subtitle: "", bullets: ["A要点"], notes: "备注A" };
  const B = { id: "b", title: "页B", subtitle: "", bullets: ["B要点"], notes: "备注B" };
  const imgB = '<img src="/api/attachments/att_b/b.png" alt="B图">';
  const bare = (title: string, extra = "") => `<section class="tp-slide"><h1>${title}</h1>${extra}</section>`;
  const sec = (id: string, title: string, extra = "") => `<section class="tp-slide" data-id="${id}"><h1>${title}</h1>${extra}</section>`;

  it("id-less [B, A] next to doc.slides [A, B] (same count): matched by title → page order conflict → loss, never positional (Astra probe)", () => {
    const r = legacyToDeck({ content: bare("页B", imgB) + bare("页A"), slides: [A, B] });
    expect(r.losses.join()).toMatch(/页序/);
  });

  it("id-less pages of the same count whose titles repeat are ambiguous → loss, never positional", () => {
    const r = legacyToDeck({ content: bare("同名", imgB) + bare("同名"), slides: [{ ...A, title: "同名" }, { ...B, title: "同名" }] });
    expect(r.losses.join()).toMatch(/对应/);
  });

  it("id-less, same count, a page renamed in the HTML: title match for the rest, position only for the renamed page", () => {
    const r = legacyToDeck({ content: bare("页A（改）") + bare("页B", imgB), slides: [A, B] });
    expect(r.losses).toEqual([]);
    const [p1, p2] = slideOrder(r.deck);
    expect(slideOrder(r.deck)).toHaveLength(2);
    expect(r.deck.slides.get(p1!)!.notes).toBe("备注A");
    expect(textOf(r.deck, p1!)).toContain("页A（改）");
    expect(r.deck.slides.get(p2!)!.notes).toBe("备注B");
    expect(imagesOf(r.deck, p2!)).toEqual(["att_b"]);
  });

  it("an explicit data-id that merely looks generated (sl-1) is an id: duplicates are a loss (with or without doc.slides)", () => {
    const html = sec("sl-1", "页X") + sec("sl-1", "页Y");
    expect(legacyToDeck({ content: html, slides: [A, B] }).losses.join()).toMatch(/重复/);
    expect(legacyToDeck({ content: html, slides: null }).losses.join()).toMatch(/重复/);
    expect(legacyToDeck({ content: html, slides: [{ id: "sl_srv1", title: "旧稿", bullets: ["核心议题"] }] }).losses.join()).toMatch(/重复/);
  });

  it("an explicit data-id=\"sl-2\" matches the doc.slides entry with that id, not position", () => {
    const S1 = { id: "sl-1", title: "一", subtitle: "", bullets: [], notes: "n1" };
    const S2 = { id: "sl-2", title: "二", subtitle: "", bullets: [], notes: "n2" };
    const r = legacyToDeck({ content: sec("sl-new", "新") + sec("sl-1", "一") + sec("sl-2", "二", imgB), slides: [S1, S2] });
    expect(r.losses).toEqual([]);
    const order = slideOrder(r.deck);
    expect(order).toHaveLength(3);
    expect(r.deck.slides.get(order[2]!)!.notes).toBe("n2");
    expect(imagesOf(r.deck, order[2]!)).toEqual(["att_b"]);
  });

  it("an id-less HTML slide never matches a doc.slides entry through a generated id (sl-N)", () => {
    // doc.slides entries without ids get generated ids too: [A', B'] ids sl-1 / sl-2; HTML id-less [页B, 页A]
    const r = legacyToDeck({ content: bare("页B", imgB) + bare("页A"), slides: [{ ...A, id: "" }, { ...B, id: "" }] as never });
    expect(r.losses.join()).toMatch(/页序/);
  });
});

describe("legacy migration round 7: position is a fallback that must be confirmed by content, never contradicted", () => {
  type Deck = ReturnType<typeof legacyToDeck>["deck"];
  const pageOf = (deck: Deck, id: string): string | null => {
    let cur = deck.scene.nodes.get(id);
    while (cur && !cur.parentId.startsWith("pg_")) cur = deck.scene.nodes.get(cur.parentId);
    return cur?.parentId ?? null;
  };
  const imagesOf = (deck: Deck, pageId: string) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "image" && pageOf(deck, n.id) === pageId).map((n) => deck.scene.assets.get((n as { assetId: string }).assetId)?.attachmentId);
  const imgB = '<img src="/api/attachments/att_b/b.png" alt="B图">';
  const A0 = { id: "a", title: "", subtitle: "", bullets: [], notes: "备注A" };
  const B0 = { id: "b", title: "", subtitle: "", bullets: [], notes: "备注B" };
  const A = { id: "a", title: "页A", subtitle: "", bullets: ["A要点"], notes: "备注A" };
  const B = { id: "b", title: "页B", subtitle: "", bullets: ["B要点"], notes: "备注B" };
  const untitled = (notes: string, extra = "") => `<section class="tp-slide" data-notes="${notes}">${extra}</section>`;
  const bare = (title: string, extra = "") => `<section class="tp-slide"><h1>${title}</h1>${extra}</section>`;

  it("untitled id-less pages reversed [B, A] (their notes say so) → loss; notes never mixed, image never moved (Astra probe)", () => {
    const r = legacyToDeck({ content: untitled("备注B", imgB) + untitled("备注A"), slides: [A0, B0] });
    expect(r.losses.join()).toMatch(/对应|页序/);
  });

  it("renamed id-less pages reversed [B', A'] (their bullets say so) → loss (Astra probe)", () => {
    const r = legacyToDeck({ content: bare("页B（改）", `<ul><li>B要点</li></ul>${imgB}`) + bare("页A（改）", "<ul><li>A要点</li></ul>"), slides: [A, B] });
    expect(r.losses.join()).toMatch(/对应|页序/);
  });

  it("two renamed id-less pages with nothing in common with their positions: the mapping cannot be confirmed → loss", () => {
    const r = legacyToDeck({ content: bare("页A（改）") + bare("页B（改）"), slides: [A, B] });
    expect(r.losses.join()).toMatch(/对应/);
  });

  it("untitled id-less pages in the original order, confirmed by their notes: merged one to one, notes not duplicated", () => {
    const r = legacyToDeck({ content: untitled("备注A") + untitled("备注B", imgB), slides: [A0, B0] });
    expect(r.losses).toEqual([]);
    const [p1, p2] = slideOrder(r.deck);
    expect(slideOrder(r.deck)).toHaveLength(2);
    expect(r.deck.slides.get(p1!)!.notes).toBe("备注A");
    expect(r.deck.slides.get(p2!)!.notes).toBe("备注B");
    expect(imagesOf(r.deck, p1!)).toEqual([]);
    expect(imagesOf(r.deck, p2!)).toEqual(["att_b"]);
  });

  it("a title match whose content belongs to another original page is a conflict too", () => {
    const r = legacyToDeck({ content: bare("页A", "<ul><li>B要点</li></ul>") + bare("页B", "<ul><li>A要点</li></ul>"), slides: [A, B] });
    expect(r.losses.join()).toMatch(/对应/);
  });
});

describe("legacy migration round 8: elimination needs exactly one unmatched page on each side", () => {
  type Deck = ReturnType<typeof legacyToDeck>["deck"];
  const pageOf = (deck: Deck, id: string): string | null => {
    let cur = deck.scene.nodes.get(id);
    while (cur && !cur.parentId.startsWith("pg_")) cur = deck.scene.nodes.get(cur.parentId);
    return cur?.parentId ?? null;
  };
  const imagesOf = (deck: Deck, pageId: string) =>
    [...deck.scene.nodes.values()].filter((n) => n.type === "image" && pageOf(deck, n.id) === pageId).map((n) => deck.scene.assets.get((n as { assetId: string }).assetId)?.attachmentId);
  const A = { id: "a", title: "页A", subtitle: "", bullets: ["A要点"], notes: "备注A" };
  const B = { id: "b", title: "页B", subtitle: "", bullets: ["B要点"], notes: "备注B" };
  const imgW = '<img src="/api/attachments/att_w/w.png" alt="W图">';
  const bare = (title: string, extra = "") => `<section class="tp-slide"><h1>${title}</h1>${extra}</section>`;
  const sec = (id: string, title: string, extra = "") => `<section class="tp-slide" data-id="${id}"><h1>${title}</h1>${extra}</section>`;

  it("id-less W (nothing in common) + a new explicit-id Z next to unmatched [A, B]: never merged into A → loss (Astra probe)", () => {
    const r = legacyToDeck({ content: bare("页W", imgW) + sec("z", "页Z"), slides: [A, B] });
    expect(r.losses.join()).toMatch(/对应/);
  });

  it("id-less W + id-less V next to unmatched [A, B] with nothing in common: loss", () => {
    const r = legacyToDeck({ content: bare("页W", imgW) + bare("页V"), slides: [A, B] });
    expect(r.losses.join()).toMatch(/对应/);
  });

  it("one id-less page left against one original page left (everything else matched): forced pair, merged", () => {
    const r = legacyToDeck({ content: sec("a", "页A") + bare("页B（改）", imgW), slides: [A, B] });
    expect(r.losses).toEqual([]);
    const order = slideOrder(r.deck);
    expect(order).toHaveLength(2);
    expect(r.deck.slides.get(order[1]!)!.notes).toBe("备注B");
    expect(imagesOf(r.deck, order[1]!)).toEqual(["att_w"]);
  });

  it("an id-less page whose content identifies one original page is matched to it wherever it stands", () => {
    const r = legacyToDeck({ content: sec("z", "页Z") + bare("页A（改）", "<ul><li>A要点</li></ul>") + sec("b", "页B"), slides: [A, B] });
    expect(r.losses).toEqual([]);
    const order = slideOrder(r.deck);
    expect(order).toHaveLength(3);
    expect(r.deck.slides.get(order[1]!)!.notes).toBe("备注A");
  });

  it("id-less new pages are kept as their own slides once every original page is matched", () => {
    const r = legacyToDeck({ content: bare("页W", imgW) + sec("a", "页A") + sec("b", "页B"), slides: [A, B] });
    expect(r.losses).toEqual([]);
    expect(slideOrder(r.deck)).toHaveLength(3);
    expect(imagesOf(r.deck, slideOrder(r.deck)[0]!)).toEqual(["att_w"]);
  });
});
