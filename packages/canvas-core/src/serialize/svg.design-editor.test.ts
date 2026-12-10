import { describe, expect, it } from "vitest";
import { asset, node, page, sampleScene, scene } from "../testing/fixtures.ts";
import { roundedRectPath, sceneToSvg } from "./svg.ts";

describe("sceneToSvg · self-contained, inert vector export", () => {
  it("exports one frame as an SVG document sized to the frame", () => {
    const svg = sceneToSvg(sampleScene(), { frameId: "nd_frame" });
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('viewBox="0 0 1440 900"');
    expect(svg).toContain('width="1440"');
  });

  it("four independent corner radii (0 = sharp corner)", () => {
    const d = roundedRectPath(200, 120, [0, 8, 16, 24]);
    expect(d.startsWith("M0 0")).toBe(true);
    expect(d).toContain("A8 8 0 0 1");
    expect(d).toContain("A16 16 0 0 1");
    expect(d).toContain("A24 24 0 0 1");
    expect(roundedRectPath(10, 10, [50, 50, 50, 50])).toContain("A5 5"); // clamped to half the short side
    expect(sceneToSvg(sampleScene(), { frameId: "nd_frame" })).toContain(roundedRectPath(200, 120, [0, 8, 16, 24]));
  });

  it("escapes text and font names; never emits scripts, event handlers or remote URLs", () => {
    const s = scene([
      node("frame", "nd_f", "pg_1", "V"),
      node("text", "nd_t", "nd_f", "V", { text: '<script>alert("x")</script> & </text><a href="javascript:1">', fontFamily: "PingFang SC" }),
      node("image", "nd_i", "nd_f", "k"),
    ], [page()], [asset()]);
    const svg = sceneToSvg(s, { frameId: "nd_f", assetHref: () => "https://evil.example/track.png" });
    expect(svg).not.toMatch(/<script/i);
    expect(svg).not.toMatch(/\son\w+=/i);
    expect(svg).not.toMatch(/href="(?:https?:|javascript:|file:)/i);
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain('font-family="PingFang SC"');
  });

  it("images: only same-origin attachment URLs or inline raster data are embedded", () => {
    const s = scene([node("frame", "nd_f", "pg_1", "V", { w: 640, h: 480 }), node("image", "nd_i", "nd_f", "V", { w: 640, h: 480 })], [page()], [asset()]);
    const a = sceneToSvg(s, { frameId: "nd_f", assetHref: (as) => `/api/attachments/${as.attachmentId}/photo.png` });
    expect(a).toContain('href="/api/attachments/att_1/photo.png"');
    const b = sceneToSvg(s, { frameId: "nd_f", assetHref: () => "data:image/png;base64,iVBORw0KGgo=" });
    expect(b).toContain('href="data:image/png;base64,iVBORw0KGgo="');
    const c = sceneToSvg(s, { frameId: "nd_f", assetHref: () => "data:text/html;base64,PHNjcmlwdD4=" });
    expect(c).not.toContain("data:text/html");
    // cropped / adjusted: only a baked bitmap (same URL rules) is embedded, never the source
    const cropped = scene([node("frame", "nd_f", "pg_1", "V"), node("image", "nd_i", "nd_f", "V", { crop: { x: 10, y: 10, w: 100, h: 80 }, adjust: { brightness: 0.2, contrast: 0, saturation: -1, blur: 0 } })], [page()], [asset()]);
    const src = (as: { attachmentId: string }) => `/api/attachments/${as.attachmentId}/photo.png`;
    expect(sceneToSvg(cropped, { frameId: "nd_f", assetHref: src })).not.toContain("/api/attachments/att_1/photo.png");
    expect(sceneToSvg(cropped, { frameId: "nd_f", assetHref: src, bakedImageHref: () => "https://evil.example/x.png" })).not.toContain("evil.example");
    expect(sceneToSvg(cropped, { frameId: "nd_f", assetHref: src, bakedImageHref: () => "data:image/png;base64,QkFLRUQ=" })).toContain("data:image/png;base64,QkFLRUQ=");
  });

  it("hidden nodes and selection masks are not exported; annotations are", () => {
    const s = scene([
      node("frame", "nd_f", "pg_1", "V"),
      node("rect", "nd_hidden", "nd_f", "V", { visible: false }),
      node("brush", "nd_sel", "nd_f", "k", { role: "selection-mask" }),
      node("brush", "nd_note", "nd_f", "r", { role: "annotation" }),
    ]);
    const svg = sceneToSvg(s, { frameId: "nd_f" });
    expect(svg).not.toContain('data-id="nd_hidden"');
    expect(svg).not.toContain('data-id="nd_sel"');
    expect(svg).toContain('data-id="nd_note"');
  });

  it("frame clip, masks, shadows, strokes and rotation are expressed in SVG", () => {
    const s = scene([
      node("frame", "nd_f", "pg_1", "V", { maskId: "nd_m", shadow: { color: "#000000", alpha: 0.3, x: 0, y: 4, blur: 12 } }),
      node("ellipse", "nd_m", "nd_f", "V"),
      node("rect", "nd_r", "nd_f", "k", { rotation: 30, stroke: { color: "#333333", width: 2, alpha: 1, dash: [4, 2] } }),
      node("arrow", "nd_a", "nd_f", "r"),
    ]);
    const svg = sceneToSvg(s, { frameId: "nd_f" });
    expect(svg).toContain("<clipPath");
    expect(svg).toContain('clip-path="url(#m-nd_m)"');
    expect(svg).toContain("feDropShadow");
    expect(svg).toContain('stroke-dasharray="4 2"');
    expect(svg).toContain("rotate(30)");
    expect(svg).toContain("<polygon"); // arrow head
    expect(svg).not.toContain('data-id="nd_m"'); // the mask shape is not painted
  });

  it("whole page export covers every top-level node", () => {
    const s = scene([node("rect", "nd_a", "pg_1", "V", { x: -50, y: 10, w: 20, h: 20 }), node("rect", "nd_b", "pg_1", "k", { x: 100, y: 200, w: 50, h: 50 })]);
    const svg = sceneToSvg(s, { pageId: "pg_1" });
    expect(svg).toContain('viewBox="-50 10 200 240"');
  });
});
