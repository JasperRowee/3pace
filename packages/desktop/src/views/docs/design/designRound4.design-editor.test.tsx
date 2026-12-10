// @vitest-environment happy-dom
/**
 * Track 5 · Astra 6.2 closing round (desktop):
 *  #3 a new pending AI proposal opens the Before / After review by default (design canvas AND image editor); closing it
 *     sticks for that proposal, a newer proposal opens again. 「全部接受 / 全部拒绝」 of an artboard is ONE atomic batch
 *     request whose scope is the artboard's hunks plus the pending hunks they depend on (asset / parent / page).
 *  #4 hosted raster formats (PNG / JPEG / WebP / GIF / BMP / AVIF) open in the image editor; a WebP source is saved as a
 *     lossless WebP revision when the encoder produced VP8L, otherwise as PNG.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseScene, serializeScene } from "@3pace/canvas-core";
import { useReviewAutoOpen } from "./useReviewAutoOpen.ts";
import { designBatchScope, designReviewModel } from "./designReview.ts";
import { decideHunksBatch } from "./designApi.ts";
import { editableImageOf, imageSaveMime, isLosslessWebp } from "./imageModel.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const here = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ */
/* #3 · Before / After opens by default on a new proposal             */
/* ------------------------------------------------------------------ */

type Api = ReturnType<typeof useReviewAutoOpen>;
function Harness({ reviewId, onApi }: { reviewId: string | null; onApi: (a: Api) => void }) {
  onApi(useReviewAutoOpen(reviewId));
  return null;
}

describe("#3 useReviewAutoOpen", () => {
  let host: HTMLDivElement;
  let root: Root;
  let api: Api;
  const render = (reviewId: string | null) =>
    act(() => {
      root.render(<Harness reviewId={reviewId} onApi={(a) => (api = a)} />);
    });
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("no proposal → closed; a new proposal → open; closing sticks; a newer proposal opens again", () => {
    render(null);
    expect(api[0]).toBe(false);
    render("rev_1");
    expect(api[0]).toBe(true);
    act(() => api[1](false));
    expect(api[0]).toBe(false);
    render("rev_1"); // same proposal re-rendered (e.g. a hunk was decided): stays closed
    expect(api[0]).toBe(false);
    render("rev_2");
    expect(api[0]).toBe(true);
    render(null);
    expect(api[0]).toBe(false);
  });

  it("the design canvas and the image editor both use it (no closed-by-default review state)", () => {
    for (const file of ["../UiDesignCanvas.tsx", "ImageEditor.tsx"]) {
      const src = fs.readFileSync(path.resolve(here, file), "utf8");
      expect(src, file).toMatch(/useReviewAutoOpen\(review\?\.review\.id \?\? null\)/);
      expect(src, file).not.toMatch(/const \[reviewOpen, setReviewOpen\] = useState\(false\)/);
    }
  });
});

/* ------------------------------------------------------------------ */
/* #3 · artboard batch = its hunks + pending dependencies, ONE request */
/* ------------------------------------------------------------------ */

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_a","type":"frame","parentId":"pg_1","z":"V","name":"A","x":0,"y":0,"w":400,"h":300,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"clip":true,"radius":[0,0,0,0],"preset":"free"}',
  '{"t":"node","id":"nd_b","type":"frame","parentId":"pg_1","z":"k","name":"B","x":500,"y":0,"w":400,"h":300,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"clip":true,"radius":[0,0,0,0],"preset":"free"}',
  '{"t":"node","id":"nd_b1","type":"rect","parentId":"nd_b","z":"V","name":"B1","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"end"}',
].join("\n");

describe("#3 designBatchScope + decideHunksBatch", () => {
  const canon = serializeScene(parseScene(SCENE).scene);
  const assetLine = '{"t":"asset","id":"as_pic","attachmentId":"att_pic","name":"pic.png","mime":"image/png","w":2,"h":2}';
  const picLine =
    '{"t":"node","id":"nd_pic","type":"image","parentId":"nd_a","z":"V","name":"Pic","x":0,"y":0,"w":2,"h":2,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"assetId":"as_pic"}';
  const b1 = canon.split("\n").find((l) => l.includes('"id":"nd_b1"'))!;
  const hunk = (id: string, before: string, after: string) => ({
    id, index: 0, before, after, status: "pending", op: before ? "replace" : "insert",
    anchor: { kind: "text", from: 0, to: 0, lineStart: 1, lineEnd: 1 }, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1,
  });
  const review = {
    id: "rev_b", docId: "doc_d", status: "pending", pendingApply: true, beforeText: canon, afterText: canon,
    hunks: [hunk("h_asset", "", assetLine), hunk("h_pic", "", picLine), hunk("h_b1", b1, b1.replace('"name":"B1"', '"name":"B1-AI"'))],
  };

  it("an artboard's batch carries the asset its new image depends on, and nothing from other artboards", () => {
    const m = designReviewModel([review as never], "doc_d", canon)!;
    const groupA = m.groups.find((g) => g.frameId === "nd_a")!;
    expect(groupA.hunkIds).toEqual(["h_pic"]);
    expect(designBatchScope(m, groupA).sort()).toEqual(["h_asset", "h_pic"]);
    const groupB = m.groups.find((g) => g.frameId === "nd_b")!;
    expect(designBatchScope(m, groupB)).toEqual(["h_b1"]);
  });

  it("decideHunksBatch is ONE request to the atomic batch route", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, review: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const r = await decideHunksBatch("rev_b", ["h_asset", "h_pic"], "accept");
      expect(r.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toMatch(/\/api\/reviews\/rev_b\/hunks-batch$/);
      expect(JSON.parse(String(init.body))).toEqual({ decision: "accept", hunkIds: ["h_asset", "h_pic"] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the review layer's bulk buttons send one batch (never a per-hunk loop)", () => {
    const src = fs.readFileSync(path.resolve(here, "DesignReviewLayer.tsx"), "utf8");
    expect(src).toMatch(/decideHunksBatch\(/);
    expect(src).toMatch(/designBatchScope\(/);
    expect(src).not.toMatch(/for \(const id of ids\)/);
  });
});

/* ------------------------------------------------------------------ */
/* #4 · hosted formats + lossless WebP save path                       */
/* ------------------------------------------------------------------ */

describe("#4 hosted raster formats and the WebP revision path", () => {
  const file = (extra: Record<string, unknown>) => ({ kind: "file", title: "x", fileAttachmentId: "att_1", ...extra });

  it("PNG / JPEG / WebP / GIF / BMP / AVIF open in the image editor (by mime or extension); SVG / HEIC / others do not", () => {
    for (const [mime, name] of [["image/png", "a.png"], ["image/jpeg", "a.jpg"], ["image/webp", "a.webp"], ["image/gif", "a.gif"], ["image/bmp", "a.bmp"], ["image/avif", "a.avif"]]) {
      expect(editableImageOf(file({ fileMime: mime, fileName: name })), mime).toMatchObject({ mime });
      expect(editableImageOf(file({ fileMime: "", fileName: name })), name).toMatchObject({ mime });
    }
    expect(editableImageOf(file({ fileMime: "image/x-ms-bmp", fileName: "a.bmp" }))).toMatchObject({ mime: "image/bmp" });
    for (const [mime, name] of [["image/svg+xml", "a.svg"], ["image/heic", "a.heic"], ["application/zip", "a.zip"]]) {
      expect(editableImageOf(file({ fileMime: mime, fileName: name })), mime).toBeNull();
    }
  });

  it("WebP sources save as lossless WebP; everything else as PNG", () => {
    expect(imageSaveMime("image/webp")).toBe("image/webp");
    for (const m of ["image/png", "image/jpeg", "image/gif", "image/bmp", "image/avif"] as const) expect(imageSaveMime(m)).toBe("image/png");
  });

  it("isLosslessWebp: VP8L (simple or extended) yes; lossy VP8 / truncated / other bytes no", () => {
    const vp8l = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
    expect(isLosslessWebp(new Uint8Array(vp8l))).toBe(true);
    const lossy = Buffer.from(vp8l);
    lossy.write("VP8 ", 12, "latin1");
    expect(isLosslessWebp(new Uint8Array(lossy))).toBe(false);
    expect(isLosslessWebp(new Uint8Array(vp8l.subarray(0, vp8l.length - 3)))).toBe(false);
    expect(isLosslessWebp(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  });

  it("the image editor falls back to PNG when the encoder did not produce a lossless WebP", () => {
    const src = fs.readFileSync(path.resolve(here, "ImageEditor.tsx"), "utf8");
    expect(src).toMatch(/isLosslessWebp\(/);
    expect(src).toMatch(/"image\/png"/);
  });
});

/* ------------------------------------------------------------------ */
/* #5 · export safety (viewport findings)                              */
/* ------------------------------------------------------------------ */

describe("#5 export file names and the WebP 无损 promise", () => {
  it("safeFileBase strips path separators, markup and dot-segments (no leading dots, no '..')", async () => {
    const { safeFileBase } = await import("./exportDesign.ts");
    const out = safeFileBase('../落地页/<img src=x onerror=alert(1)>-首页');
    expect(out).not.toMatch(/[\\/<>"]|\.\./);
    expect(out.startsWith(".")).toBe(false);
    expect(out).toContain("落地页");
    expect(safeFileBase("....")).toBe("design");
    expect(safeFileBase(" .hidden. ")).toBe("hidden");
    expect(safeFileBase("v1.2 稿")).toBe("v1.2 稿");
  });

  it("the design canvas verifies the WebP export is lossless VP8L and otherwise falls back to PNG", () => {
    const src = fs.readFileSync(path.resolve(here, "../UiDesignCanvas.tsx"), "utf8");
    expect(src).toMatch(/isLosslessWebp\(/);
  });
});

/* ------------------------------------------------------------------ */
/* #5 · narrow windows keep a usable canvas (640×720)                  */
/* ------------------------------------------------------------------ */

describe("#5 fitDesignPanels", () => {
  it("wide: both panels as the user wants them", async () => {
    const { fitDesignPanels } = await import("./panelFit.ts");
    expect(fitDesignPanels(1280, { layers: true, inspector: true }, "inspector")).toEqual({ layers: true, inspector: true });
    expect(fitDesignPanels(1280, { layers: false, inspector: true }, "inspector")).toEqual({ layers: false, inspector: true });
  });

  it("640 px: panels that would squeeze the canvas below the minimum are hidden, the last-toggled one wins", async () => {
    const { fitDesignPanels, MIN_CANVAS_WIDTH } = await import("./panelFit.ts");
    expect(MIN_CANVAS_WIDTH).toBeGreaterThanOrEqual(240);
    expect(fitDesignPanels(640, { layers: true, inspector: true }, "inspector")).toEqual({ layers: false, inspector: true });
    expect(fitDesignPanels(640, { layers: true, inspector: true }, "layers")).toEqual({ layers: true, inspector: false });
    for (const w of [640, 520, 420]) {
      const f = fitDesignPanels(w, { layers: true, inspector: true }, "inspector");
      const used = (f.layers ? 240 : 0) + (f.inspector ? 260 : 0);
      expect(w - used, String(w)).toBeGreaterThanOrEqual(Math.min(MIN_CANVAS_WIDTH, w));
    }
  });

  it("both editors render panels through it", () => {
    for (const file of ["../UiDesignCanvas.tsx", "ImageEditor.tsx"]) {
      expect(fs.readFileSync(path.resolve(here, file), "utf8"), file).toMatch(/fitDesignPanels\(/);
    }
  });
});
