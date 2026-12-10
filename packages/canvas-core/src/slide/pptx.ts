/**
 * Editable PowerPoint (OOXML / ECMA-376) parts for a slide deck — pure (no zip, no fs, no network). Every canvas
 * element becomes a native, editable PowerPoint object: text → text box (`p:sp` + `a:txBody`, size / weight / italic /
 * alignment / line spacing / colour), rect / ellipse → preset geometry, line / arrow / path / annotation brush →
 * custom geometry, bitmap → `p:pic` (only when the caller supplies its bytes), speaker notes → notes slides. Groups
 * and nested frames are flattened into slide coordinates. No slide is ever a full-page screenshot.
 *
 * The caller zips the returned parts (the server uses its zero-dependency `writeZip`).
 */
import { flattenPath } from "../geometry/path-flatten.ts";
import { childrenOf, sortedPages } from "../model/tree.ts";
import type { DesignAsset, DesignNode, Hex, TextNode } from "../model/types.ts";
import { deckSize, slideFrameOf, type SlideDeck } from "./deck.ts";

export interface PptxPart {
  name: string;
  data: string | Uint8Array;
}

export type PptxImageExt = "png" | "jpeg" | "gif" | "bmp" | "webp";

export interface PptxImage {
  data: Uint8Array;
  ext: PptxImageExt;
}

export interface PptxOptions {
  title?: string;
  /** bitmap bytes of an asset (already ACL-checked by the caller); null → the image is left out */
  image?: (asset: DesignAsset) => PptxImage | null;
}

/** canvas px → EMU: a 1920 px wide 16:9 slide is exactly 12 192 000 EMU (13.333 in). */
export const EMU_PER_PX = 6350;
const emu = (px: number) => Math.round(px * EMU_PER_PX);

/** Characters XML 1.0 forbids are removed; the rest is escaped. */
export function xmlText(s: string): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const hex6 = (c: Hex) => (/^#[0-9a-f]{6}$/i.test(c) ? c.slice(1).toUpperCase() : "000000");
const alphaOf = (a: number) => Math.max(0, Math.min(100_000, Math.round(a * 100_000)));
function solid(color: Hex, alpha: number): string {
  const al = alphaOf(alpha);
  return `<a:solidFill><a:srgbClr val="${hex6(color)}">${al < 100_000 ? `<a:alpha val="${al}"/>` : ""}</a:srgbClr></a:solidFill>`;
}

interface Abs {
  x: number;
  y: number;
  opacity: number;
}

interface Ctx {
  deck: SlideDeck;
  opts: PptxOptions;
  shapes: string[];
  nextId: number;
  rels: string[];
  media: Map<string, { name: string; rid: string }>;
  allMedia: PptxPart[];
  mediaSeq: { n: number };
}

function xfrm(n: DesignNode, abs: Abs): string {
  // canvas-core rotates around the node's top-left; PowerPoint rotates around the box centre
  const r = (n.rotation * Math.PI) / 180;
  const cx = abs.x + n.x + (n.w / 2) * Math.cos(r) - (n.h / 2) * Math.sin(r);
  const cy = abs.y + n.y + (n.w / 2) * Math.sin(r) + (n.h / 2) * Math.cos(r);
  const rot = Math.round((((n.rotation % 360) + 360) % 360) * 60_000);
  return `<a:xfrm${rot ? ` rot="${rot}"` : ""}><a:off x="${emu(cx - n.w / 2)}" y="${emu(cy - n.h / 2)}"/><a:ext cx="${emu(Math.max(1, n.w))}" cy="${emu(Math.max(1, n.h))}"/></a:xfrm>`;
}

function fillXml(n: DesignNode, opacity: number): string {
  const f = n.fills[0];
  return f ? solid(f.color, f.alpha * opacity) : "<a:noFill/>";
}
function lineXml(n: DesignNode, opacity: number, heads?: [boolean, boolean]): string {
  const s = n.stroke;
  if (!s || s.width <= 0) return "<a:ln><a:noFill/></a:ln>";
  const dash = s.dash && s.dash.length ? `<a:prstDash val="dash"/>` : "";
  const he = heads?.[0] ? `<a:headEnd type="triangle"/>` : "";
  const te = heads?.[1] ? `<a:tailEnd type="triangle"/>` : "";
  return `<a:ln w="${emu(s.width)}">${solid(s.color, s.alpha * opacity)}${dash}${he}${te}</a:ln>`;
}

function nvSp(ctx: Ctx, n: DesignNode, txBox = false): string {
  const id = ctx.nextId++;
  return `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlText(n.name || n.type).slice(0, 200)}"/><p:cNvSpPr${txBox ? ' txBox="1"' : ""}/><p:nvPr/></p:nvSpPr>`;
}

function textXml(ctx: Ctx, n: TextNode, abs: Abs): string {
  const color = n.fills[0];
  const sz = Math.max(100, Math.min(400_000, Math.round(n.fontSize * 50)));
  const algn = n.align === "center" ? "ctr" : n.align === "right" ? "r" : n.align === "justify" ? "just" : "l";
  const rPr = `<a:rPr lang="zh-CN" sz="${sz}"${n.fontWeight >= 600 ? ' b="1"' : ""}${n.italic ? ' i="1"' : ""}${n.letterSpacing ? ` spc="${Math.round(n.letterSpacing * 50)}"` : ""} dirty="0">${color ? solid(color.color, color.alpha * abs.opacity * n.opacity) : ""}<a:latin typeface="${xmlText(n.fontFamily)}"/><a:ea typeface="${xmlText(n.fontFamily)}"/></a:rPr>`;
  const paras = n.text.split("\n").map((t) => `<a:p><a:pPr algn="${algn}"><a:lnSpc><a:spcPct val="${Math.round(n.lineHeight * 100_000)}"/></a:lnSpc></a:pPr>${t ? `<a:r>${rPr}<a:t>${xmlText(t)}</a:t></a:r>` : `<a:endParaRPr lang="zh-CN" sz="${sz}" dirty="0"/>`}</a:p>`);
  return `<p:sp>${nvSp(ctx, n, true)}<p:spPr>${xfrm(n, abs)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras.join("")}</p:txBody></p:sp>`;
}

function prstXml(ctx: Ctx, n: DesignNode, abs: Abs, prst: string, av = "<a:avLst/>"): string {
  const op = abs.opacity * n.opacity;
  return `<p:sp>${nvSp(ctx, n)}<p:spPr>${xfrm(n, abs)}<a:prstGeom prst="${prst}">${av}</a:prstGeom>${fillXml(n, op)}${lineXml(n, op)}</p:spPr></p:sp>`;
}

function custXml(ctx: Ctx, n: DesignNode, abs: Abs, polys: Array<Array<[number, number]>>, closed: boolean, heads?: [boolean, boolean]): string {
  const op = abs.opacity * n.opacity;
  const W = Math.max(1, Math.round(n.w * 100));
  const H = Math.max(1, Math.round(n.h * 100));
  const paths = polys
    .filter((p) => p.length > 0)
    .map((p) => {
      const pt = ([x, y]: [number, number]) => `<a:pt x="${Math.round(x * 100)}" y="${Math.round(y * 100)}"/>`;
      return `<a:moveTo>${pt(p[0]!)}</a:moveTo>${p
        .slice(1)
        .map((q) => `<a:lnTo>${pt(q)}</a:lnTo>`)
        .join("")}${closed ? "<a:close/>" : ""}`;
    })
    .join("");
  const fill = closed ? fillXml(n, op) : "<a:noFill/>";
  return `<p:sp>${nvSp(ctx, n)}<p:spPr>${xfrm(n, abs)}<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${W}" h="${H}"${closed ? "" : ' fill="none"'}>${paths}</a:path></a:pathLst></a:custGeom>${fill}${lineXml(n, op, heads)}</p:spPr></p:sp>`;
}

function imageXml(ctx: Ctx, n: Extract<DesignNode, { type: "image" }>, abs: Abs): string {
  const asset = ctx.deck.scene.assets.get(n.assetId);
  if (!asset) return "";
  let m = ctx.media.get(asset.id);
  if (!m) {
    const img = ctx.opts.image?.(asset) ?? null;
    if (!img) return "";
    const name = `image${++ctx.mediaSeq.n}.${img.ext === "jpeg" ? "jpeg" : img.ext}`;
    ctx.allMedia.push({ name: `ppt/media/${name}`, data: img.data });
    m = { name, rid: `rId${ctx.rels.length + 2}` };
    ctx.rels.push(`<Relationship Id="${m.rid}" Type="${REL}/image" Target="../media/${name}"/>`);
    ctx.media.set(asset.id, m);
  }
  const id = ctx.nextId++;
  const op = abs.opacity * n.opacity;
  const crop = n.crop
    ? `<a:srcRect l="${Math.round((n.crop.x / asset.w) * 100_000)}" t="${Math.round((n.crop.y / asset.h) * 100_000)}" r="${Math.round(((asset.w - n.crop.x - n.crop.w) / asset.w) * 100_000)}" b="${Math.round(((asset.h - n.crop.y - n.crop.h) / asset.h) * 100_000)}"/>`
    : "";
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlText(n.name || "Image").slice(0, 200)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${m.rid}">${op < 1 ? `<a:alphaModFix amt="${alphaOf(op)}"/>` : ""}</a:blip>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(n, abs)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

function nodeXml(ctx: Ctx, n: DesignNode, abs: Abs): void {
  if (!n.visible) return;
  switch (n.type) {
    case "text":
      ctx.shapes.push(textXml(ctx, n, abs));
      return;
    case "rect": {
      const r = Math.max(...n.radius);
      const av = r > 0 ? `<a:avLst><a:gd name="adj" fmla="val ${Math.round(Math.min(50_000, (r / Math.max(1, Math.min(n.w, n.h))) * 100_000))}"/></a:avLst>` : "<a:avLst/>";
      ctx.shapes.push(prstXml(ctx, n, abs, r > 0 ? "roundRect" : "rect", av));
      return;
    }
    case "ellipse":
      ctx.shapes.push(prstXml(ctx, n, abs, "ellipse"));
      return;
    case "line":
    case "arrow": {
      const pts: Array<[number, number]> = [];
      for (let i = 0; i + 1 < n.points.length; i += 2) pts.push([n.points[i]!, n.points[i + 1]!]);
      ctx.shapes.push(custXml(ctx, n, abs, [pts], false, n.type === "arrow" ? n.heads : undefined));
      return;
    }
    case "path":
    case "brush": {
      if (n.type === "brush" && n.role === "selection-mask") return;
      const polys = flattenPath(n.d);
      if (!polys) return;
      const sx = n.w / Math.max(0.01, n.vw);
      const sy = n.h / Math.max(0.01, n.vh);
      ctx.shapes.push(
        custXml(
          ctx,
          n.type === "brush" ? ({ ...n, stroke: { color: n.fills[0]?.color ?? n.stroke?.color ?? "#0d0d0d", width: n.width, alpha: 1 } } as DesignNode) : n,
          abs,
          polys.map((p) => p.map(([x, y]) => [x * sx, y * sy] as [number, number])),
          n.type === "path",
        ),
      );
      return;
    }
    case "image":
      ctx.shapes.push(imageXml(ctx, n, abs));
      return;
    case "frame":
    case "group": {
      if (n.type === "frame" && n.fills[0]) ctx.shapes.push(prstXml(ctx, { ...n, rotation: 0 }, abs, "rect"));
      const inner: Abs = { x: abs.x + n.x, y: abs.y + n.y, opacity: abs.opacity * n.opacity };
      for (const c of childrenOf(ctx.deck.scene, n.id)) nodeXml(ctx, c, inner);
      return;
    }
    case "mosaic":
      // pixel effect over a bitmap: not representable as an editable object — left out (the bitmap stays)
      return;
  }
}

function notesXml(text: string, slideIdx: number): string {
  const paras = (text || "")
    .split("\n")
    .map((t) => `<a:p>${t ? `<a:r><a:rPr lang="zh-CN" dirty="0"/><a:t>${xmlText(t)}</a:t></a:r>` : ""}</a:p>`)
    .join("");
  return `${XML}<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image ${slideIdx}"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes ${slideIdx}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras || "<a:p/>"}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

const THEME = (name: string) =>
  `${XML}<a:theme xmlns:a="${NS_A}" name="${name}"><a:themeElements><a:clrScheme name="3pace Mono"><a:dk1><a:srgbClr val="0D0D0D"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="3D3D3D"/></a:dk2><a:lt2><a:srgbClr val="F4F4F4"/></a:lt2><a:accent1><a:srgbClr val="0D0D0D"/></a:accent1><a:accent2><a:srgbClr val="3D3D3D"/></a:accent2><a:accent3><a:srgbClr val="6B6B6B"/></a:accent3><a:accent4><a:srgbClr val="9A9A9A"/></a:accent4><a:accent5><a:srgbClr val="C4C4C4"/></a:accent5><a:accent6><a:srgbClr val="EBEBEB"/></a:accent6><a:hlink><a:srgbClr val="0D0D0D"/></a:hlink><a:folHlink><a:srgbClr val="6B6B6B"/></a:folHlink></a:clrScheme><a:fontScheme name="3pace"><a:majorFont><a:latin typeface="Geist"/><a:ea typeface="PingFang SC"/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Geist"/><a:ea typeface="PingFang SC"/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="3pace"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

const EMPTY_TREE = `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree>`;
const CLR_MAP = `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`;

/** All parts of the .pptx package, in zip order ([Content_Types].xml first). */
export function deckToPptxParts(deck: SlideDeck, opts: PptxOptions = {}): PptxPart[] {
  const size = deckSize(deck.deck.aspect);
  const pages = sortedPages(deck.scene);
  const parts: PptxPart[] = [];
  const media: PptxPart[] = [];
  const mediaSeq = { n: 0 };
  const slideParts: PptxPart[] = [];
  pages.forEach((p, i) => {
    const idx = i + 1;
    const ctx: Ctx = { deck, opts, shapes: [], nextId: 2, rels: [], media: new Map(), allMedia: media, mediaSeq };
    const frame = slideFrameOf(deck, p.id);
    let bg = "";
    if (frame) {
      const f = frame.fills[0];
      if (f) bg = `<p:bg><p:bgPr>${solid(f.color, f.alpha)}<a:effectLst/></p:bgPr></p:bg>`;
      for (const c of childrenOf(deck.scene, frame.id)) nodeXml(ctx, c, { x: 0, y: 0, opacity: frame.opacity });
    } else {
      for (const c of childrenOf(deck.scene, p.id)) nodeXml(ctx, c, { x: 0, y: 0, opacity: 1 });
    }
    const meta = deck.slides.get(p.id);
    const transition =
      meta && meta.transition.kind !== "none"
        ? `<p:transition spd="${meta.transition.ms <= 400 ? "fast" : meta.transition.ms <= 900 ? "med" : "slow"}">${meta.transition.kind === "push" ? '<p:push dir="u"/>' : meta.transition.kind === "dissolve" ? "<p:dissolve/>" : "<p:fade/>"}</p:transition>`
        : "";
    slideParts.push({
      name: `ppt/slides/slide${idx}.xml`,
      data: `${XML}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld name="${xmlText(p.name).slice(0, 200)}">${bg}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${ctx.shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${transition}</p:sld>`,
    });
    slideParts.push({
      name: `ppt/slides/_rels/slide${idx}.xml.rels`,
      data: `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${ctx.rels.join("")}<Relationship Id="rId${ctx.rels.length + 2}" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide${idx}.xml"/></Relationships>`,
    });
    slideParts.push({ name: `ppt/notesSlides/notesSlide${idx}.xml`, data: notesXml(meta?.notes ?? "", idx) });
    slideParts.push({
      name: `ppt/notesSlides/_rels/notesSlide${idx}.xml.rels`,
      data: `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/notesMaster" Target="../notesMasters/notesMaster1.xml"/><Relationship Id="rId2" Type="${REL}/slide" Target="../slides/slide${idx}.xml"/></Relationships>`,
    });
  });

  const n = pages.length;
  const exts = new Set(media.map((m) => m.name.split(".").pop()!));
  const mimeOf: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp" };
  parts.push({
    name: "[Content_Types].xml",
    data:
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      [...exts].map((e) => `<Default Extension="${e}" ContentType="${mimeOf[e]}"/>`).join("") +
      `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
      `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
      `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
      `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>` +
      `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
      `<Override PartName="/ppt/theme/theme2.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
      `<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>` +
      `<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>` +
      `<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>` +
      `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
      `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
      Array.from({ length: n }, (_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`).join("") +
      `</Types>`,
  });
  parts.push({
    name: "_rels/.rels",
    data: `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`,
  });
  parts.push({
    name: "docProps/core.xml",
    data: `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlText(opts.title ?? "3pace 演示文稿").slice(0, 500)}</dc:title><dc:creator>3pace</dc:creator></cp:coreProperties>`,
  });
  parts.push({
    name: "docProps/app.xml",
    data: `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>3pace</Application><Slides>${n}</Slides><Notes>${n}</Notes></Properties>`,
  });
  // presentation: rId1 master, rId2..n+1 slides, then notes master, theme, props
  const rSlide = (i: number) => `rId${i + 2}`;
  const rNotes = `rId${n + 2}`;
  const rTheme = `rId${n + 3}`;
  parts.push({
    name: "ppt/presentation.xml",
    data: `${XML}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="${rNotes}"/></p:notesMasterIdLst><p:sldIdLst>${Array.from({ length: n }, (_, i) => `<p:sldId id="${256 + i}" r:id="${rSlide(i)}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${emu(size.w)}" cy="${emu(size.h)}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr lang="zh-CN"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`,
  });
  parts.push({
    name: "ppt/_rels/presentation.xml.rels",
    data:
      `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>` +
      Array.from({ length: n }, (_, i) => `<Relationship Id="${rSlide(i)}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join("") +
      `<Relationship Id="${rNotes}" Type="${REL}/notesMaster" Target="notesMasters/notesMaster1.xml"/><Relationship Id="${rTheme}" Type="${REL}/theme" Target="theme/theme1.xml"/><Relationship Id="rId${n + 4}" Type="${REL}/presProps" Target="presProps.xml"/><Relationship Id="rId${n + 5}" Type="${REL}/viewProps" Target="viewProps.xml"/><Relationship Id="rId${n + 6}" Type="${REL}/tableStyles" Target="tableStyles.xml"/></Relationships>`,
  });
  parts.push({
    name: "ppt/slideMasters/slideMaster1.xml",
    data: `${XML}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${EMPTY_TREE}</p:cSld>${CLR_MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`,
  });
  parts.push({
    name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    data: `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`,
  });
  parts.push({
    name: "ppt/slideLayouts/slideLayout1.xml",
    data: `${XML}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1"><p:cSld name="Blank">${EMPTY_TREE}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
  });
  parts.push({
    name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    data: `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
  });
  parts.push({
    name: "ppt/notesMasters/notesMaster1.xml",
    data: `${XML}<p:notesMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${EMPTY_TREE}</p:cSld>${CLR_MAP}</p:notesMaster>`,
  });
  parts.push({
    name: "ppt/notesMasters/_rels/notesMaster1.xml.rels",
    data: `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/theme" Target="../theme/theme2.xml"/></Relationships>`,
  });
  parts.push({ name: "ppt/theme/theme1.xml", data: THEME("3pace Mono") });
  parts.push({ name: "ppt/theme/theme2.xml", data: THEME("3pace Notes") });
  parts.push({ name: "ppt/presProps.xml", data: `${XML}<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>` });
  parts.push({ name: "ppt/viewProps.xml", data: `${XML}<p:viewPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>` });
  parts.push({ name: "ppt/tableStyles.xml", data: `${XML}<a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>` });
  parts.push(...slideParts, ...media);
  return parts;
}

/** Bitmap asset ids a PPTX / PDF export of the deck needs (visible image nodes only). */
export function deckImageAssetIds(deck: SlideDeck): string[] {
  const out = new Set<string>();
  for (const n of deck.scene.nodes.values()) if (n.type === "image" && n.visible) out.add(n.assetId);
  return [...out].filter((id) => deck.scene.assets.has(id));
}
