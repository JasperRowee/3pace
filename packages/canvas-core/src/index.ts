/**
 * @3pace/canvas-core — pure (node + browser) entry: scene model, validation, canonical JSONL serialisation,
 * structured ops + inverse + command stack, geometry / snapping, SVG export, review-hunk helpers and the
 * OpenType family-name reader. The konva renderer lives in `@3pace/canvas-core/render` (browser only).
 */
export * from "./model/types.ts";
export * from "./model/limits.ts";
export * from "./model/ids.ts";
export * from "./model/fractional-index.ts";
export * from "./model/validate.ts";
export * from "./model/tree.ts";
export * from "./serialize/canonical.ts";
export * from "./serialize/legacy.ts";
export * from "./serialize/svg.ts";
export * from "./geometry/bounds.ts";
export * from "./geometry/snap.ts";
export * from "./ops/schema.ts";
export { applyDesignOps, type ApplyErrorCode, type ApplyFailure, type ApplyResult, type ApplyOptions } from "./ops/apply.ts";
export * from "./ops/invert.ts";
export * from "./history/command-stack.ts";
export * from "./review/design-hunks.ts";
export * from "./fonts/opentype-name.ts";
export * from "./render/mapping.ts";
export * from "./export/bake.ts";
export * from "./review/integrity.ts";
export * from "./review/pending-apply.ts";
export * from "./ops/merge3.ts";
export * from "./image/image-scene.ts";
export * from "./slide/index.ts";
export * from "./vector/index.ts";
