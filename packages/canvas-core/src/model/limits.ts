/** Hard bounds for a scene and for one design_apply_ops / editor transaction. */
export const DESIGN_LIMITS = {
  maxNodes: 20_000,
  maxPages: 200,
  maxAssets: 2_000,
  /** serialized canonical JSONL */
  maxSceneBytes: 4 * 1024 * 1024,
  maxOps: 100,
  /** JSON size of one op */
  maxOpBytes: 64 * 1024,
  maxTextChars: 20_000,
  maxPathBytes: 64 * 1024,
  maxPoints: 4_000,
  maxFills: 8,
  maxNameChars: 200,
  maxFontFamilyChars: 120,
  /** |x|, |y| */
  maxCoord: 1_000_000,
  /** w, h */
  maxSize: 100_000,
  maxZKey: 256,
} as const;
