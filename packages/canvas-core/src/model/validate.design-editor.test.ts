import { describe, expect, it } from "vitest";
import { asset, node, page, sampleScene, scene } from "../testing/fixtures.ts";
import { checkScene, validateAsset, validateNode, validatePage } from "./validate.ts";
import { DESIGN_LIMITS } from "./limits.ts";

const ok = (raw: unknown) => {
  const r = validateNode(raw);
  if (!r.ok) throw new Error(`${r.code}: ${r.reason}`);
  return r.node;
};
const codeOf = (raw: unknown) => {
  const r = validateNode(raw);
  return r.ok ? "OK" : r.code;
};

describe("validateNode · whitelisted, bounded, finite", () => {
  it("accepts every node type and drops unknown keys", () => {
    for (const t of ["frame", "group", "rect", "ellipse", "line", "arrow", "path", "text", "image", "mosaic", "brush"] as const) {
      const n = ok({ ...node(t, "nd_a", "pg_1", "V"), onclick: "alert(1)", __proto__x: 1 });
      expect(n.type).toBe(t);
      expect(Object.keys(n)).not.toContain("onclick");
      expect(Object.keys(n)).not.toContain("__proto__x");
    }
  });

  it("clamps ranges and normalises colours to lower case", () => {
    const n = ok({ ...node("rect", "nd_a", "pg_1", "V"), opacity: 7, w: -5, h: 9e9, x: -9e9, radius: [-1, 2, 3, 1e9], fills: [{ type: "solid", color: "#ABCDEF", alpha: 3 }] });
    expect(n).toMatchObject({ opacity: 1, w: 0, h: DESIGN_LIMITS.maxSize, x: -DESIGN_LIMITS.maxCoord });
    expect((n as { radius: number[] }).radius).toEqual([0, 2, 3, DESIGN_LIMITS.maxSize]);
    expect(n.fills[0]).toEqual({ type: "solid", color: "#abcdef", alpha: 1 });
  });

  it("rejects bad ids, z keys, colours, non-finite numbers and unknown types", () => {
    const base = node("rect", "nd_a", "pg_1", "V");
    expect(codeOf({ ...base, id: "x" })).toBe("BAD_ID");
    expect(codeOf({ ...base, id: "nd_<script>" })).toBe("BAD_ID");
    expect(codeOf({ ...base, parentId: "../etc" })).toBe("BAD_ID");
    expect(codeOf({ ...base, z: "a0" })).toBe("BAD_FIELD");
    expect(codeOf({ ...base, type: "iframe" })).toBe("BAD_FIELD");
    expect(codeOf({ ...base, fills: [{ type: "solid", color: "red", alpha: 1 }] })).toBe("BAD_COLOR");
    expect(codeOf({ ...base, fills: [{ type: "solid", color: "url(http://x)", alpha: 1 }] })).toBe("BAD_COLOR");
    expect(codeOf({ ...base, x: Number.NaN })).toBe("BAD_NUMBER");
    expect(codeOf({ ...base, w: Number.POSITIVE_INFINITY })).toBe("BAD_NUMBER");
    expect(codeOf({ ...base, x: "12" })).toBe("BAD_NUMBER");
    expect(codeOf({ ...base, fills: Array.from({ length: DESIGN_LIMITS.maxFills + 1 }, () => ({ type: "solid", color: "#000000", alpha: 1 })) })).toBe("LIMIT");
  });

  it("path data: SVG path grammar only, bounded", () => {
    expect(codeOf(node("path", "nd_p", "pg_1", "V", { d: "M0 0 C 1 2 3 4 5 6 a1 1 0 0 1 2 2 z" }))).toBe("OK");
    expect(codeOf(node("path", "nd_p", "pg_1", "V", { d: "M0 0 L url(javascript:alert(1))" }))).toBe("BAD_PATH");
    expect(codeOf(node("path", "nd_p", "pg_1", "V", { d: "M0 0 <script>" }))).toBe("BAD_PATH");
    expect(codeOf(node("path", "nd_p", "pg_1", "V", { d: "M".padEnd(DESIGN_LIMITS.maxPathBytes + 2, "0") }))).toBe("LIMIT");
    expect(codeOf(node("brush", "nd_b", "pg_1", "V", { d: "M0 0 Lfoo" }))).toBe("BAD_PATH");
  });

  it("text, font family and points are bounded; font family has no markup / control chars", () => {
    expect(codeOf(node("text", "nd_t", "pg_1", "V", { text: "x".repeat(DESIGN_LIMITS.maxTextChars + 1) }))).toBe("LIMIT");
    expect(codeOf(node("text", "nd_t", "pg_1", "V", { fontFamily: 'Geist"><script>' }))).toBe("BAD_FIELD");
    expect(codeOf(node("text", "nd_t", "pg_1", "V", { fontFamily: "PingFang SC" }))).toBe("OK");
    expect(codeOf(node("line", "nd_l", "pg_1", "V", { points: [0, 0, 1] }))).toBe("BAD_FIELD");
    expect(codeOf(node("line", "nd_l", "pg_1", "V", { points: Array.from({ length: DESIGN_LIMITS.maxPoints + 2 }, () => 0) }))).toBe("LIMIT");
  });
});

describe("validateAsset / validatePage", () => {
  it("assets reference attachment ids only — never URLs or paths", () => {
    expect(validateAsset(asset()).ok).toBe(true);
    for (const attachmentId of ["data:image/png;base64,AAAA", "http://evil.example/x.png", "https://x", "file:///etc/passwd", "../../secret", "/abs/path"]) {
      const r = validateAsset({ ...asset(), attachmentId });
      expect(r.ok, attachmentId).toBe(false);
      if (!r.ok) expect(r.code).toBe("BAD_ASSET_REF");
    }
    expect(validateAsset({ ...asset(), mime: "text/html" }).ok).toBe(false);
  });

  it("pages need a page id and a z key", () => {
    expect(validatePage(page()).ok).toBe(true);
    expect(validatePage({ ...page(), id: "nd_x" }).ok).toBe(false);
  });
});

describe("checkScene · references, tree shape, limits", () => {
  it("a well-formed scene passes", () => {
    expect(checkScene(sampleScene())).toEqual({ ok: true });
  });

  it("dangling parent / asset / mosaic target / mask references fail", () => {
    const cases = [
      scene([node("rect", "nd_a", "pg_missing", "V")]),
      scene([node("image", "nd_i", "pg_1", "V", { assetId: "as_missing" })]),
      scene([node("mosaic", "nd_m", "pg_1", "V", { targetId: "nd_none" })]),
      scene([node("frame", "nd_f", "pg_1", "V", { maskId: "nd_other" }), node("rect", "nd_other", "pg_1", "k")]),
      // a parent must be a container
      scene([node("rect", "nd_a", "pg_1", "V"), node("rect", "nd_b", "nd_a", "V")]),
    ];
    for (const s of cases) expect(checkScene(s).ok).toBe(false);
  });

  it("a mosaic targets an image sibling; a mask is a direct rect / ellipse / path child", () => {
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { maskId: "nd_mask" }),
        node("ellipse", "nd_mask", "nd_f", "V"),
        node("image", "nd_img", "nd_f", "k"),
        node("mosaic", "nd_m", "nd_f", "r", { targetId: "nd_img" }),
      ],
      [page()],
      [asset()],
    );
    expect(checkScene(s)).toEqual({ ok: true });
    const textMask = scene([node("frame", "nd_f", "pg_1", "V", { maskId: "nd_t" }), node("text", "nd_t", "nd_f", "V")]);
    expect(checkScene(textMask).ok).toBe(false);
  });

  it("parent cycles fail", () => {
    const s = scene([node("group", "nd_a", "nd_b", "V"), node("group", "nd_b", "nd_a", "V")]);
    const r = checkScene(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("CYCLE");
  });

  it("at least one page; node / page counts are bounded", () => {
    expect(checkScene(scene([], [])).ok).toBe(false);
    const many = scene(Array.from({ length: DESIGN_LIMITS.maxNodes + 1 }, (_, i) => node("rect", `nd_${i}`, "pg_1", "V")));
    const r = checkScene(many);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("LIMIT");
  });
});
