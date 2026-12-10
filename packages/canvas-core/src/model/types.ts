/**
 * @3pace/canvas-core scene graph: a multi-page artboard model shared by the design editor (Track 5) and the slide
 * editor (Track 6). Pure data — no DOM, no Konva.
 *
 * Coordinates: a node's x / y are relative to its parent (page origin for top-level nodes, the parent frame / group
 * origin otherwise); rotation (degrees) turns the node around its own origin (top-left), exactly like Konva / SVG
 * `translate(x y) rotate(r)`. Children order = ascending fractional index `z` (ties by id).
 */

/** `#rrggbb`, lower case */
export type Hex = string;

export type NodeType = "frame" | "rect" | "ellipse" | "line" | "arrow" | "path" | "text" | "image" | "mosaic" | "brush" | "group";

/** Artboard presets; `slide-*` are the Track 6 page sizes. */
export type FramePreset = "free" | "desktop-1440" | "tablet-768" | "mobile-390" | "slide-16x9" | "slide-4x3" | "a4";

export interface SolidPaint {
  type: "solid";
  color: Hex;
  alpha: number;
}
export type Paint = SolidPaint;

export interface Stroke {
  color: Hex;
  width: number;
  alpha: number;
  dash?: number[];
}

export interface Shadow {
  color: Hex;
  alpha: number;
  x: number;
  y: number;
  blur: number;
}

/** Image filters; 0 = identity for every field. */
export interface ImageAdjust {
  /** -1 … 1 */
  brightness: number;
  /** -100 … 100 */
  contrast: number;
  /** -1 … 1 (-1 = greyscale) */
  saturation: number;
  /** 0 … 40 px */
  blur: number;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** [top-left, top-right, bottom-right, bottom-left]; 0 = sharp corner */
export type CornerRadii = [number, number, number, number];

export interface NodeBase {
  id: string;
  type: NodeType;
  /** page id or a frame / group node id */
  parentId: string;
  /** fractional index among siblings */
  z: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  fills: Paint[];
  stroke?: Stroke;
  shadow?: Shadow;
}

export interface FrameNode extends NodeBase {
  type: "frame";
  clip: boolean;
  radius: CornerRadii;
  preset: FramePreset;
  /** a direct child (rect / ellipse / path) used as the clipping mask of the other children */
  maskId?: string;
}
export interface GroupNode extends NodeBase {
  type: "group";
  maskId?: string;
}
export interface RectNode extends NodeBase {
  type: "rect";
  radius: CornerRadii;
}
export interface EllipseNode extends NodeBase {
  type: "ellipse";
}
export interface LineNode extends NodeBase {
  type: "line";
  /** flat [x0, y0, x1, y1, …] relative to the node origin */
  points: number[];
}
export interface ArrowNode extends NodeBase {
  type: "arrow";
  points: number[];
  /** arrow heads at [start, end] */
  heads: [boolean, boolean];
}
/** Pen path: `d` is drawn in a vw × vh box and scaled to w × h. */
export interface PathNode extends NodeBase {
  type: "path";
  d: string;
  vw: number;
  vh: number;
}
export type TextAlign = "left" | "center" | "right" | "justify";
export interface TextNode extends NodeBase {
  type: "text";
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  lineHeight: number;
  letterSpacing: number;
  align: TextAlign;
}
export interface ImageNode extends NodeBase {
  type: "image";
  assetId: string;
  /** source-pixel crop of the asset */
  crop?: CropRect;
  adjust?: ImageAdjust;
}
/** Pixelates the area it covers of `targetId` (an image node with the same parent). */
export interface MosaicNode extends NodeBase {
  type: "mosaic";
  targetId: string;
  cell: number;
}
/** Free-hand stroke: an annotation, or a selection mask an AI request can refer to (never exported). */
export interface BrushNode extends NodeBase {
  type: "brush";
  d: string;
  vw: number;
  vh: number;
  width: number;
  role: "annotation" | "selection-mask";
}

export type DesignNode =
  | FrameNode
  | GroupNode
  | RectNode
  | EllipseNode
  | LineNode
  | ArrowNode
  | PathNode
  | TextNode
  | ImageNode
  | MosaicNode
  | BrushNode;

export type NodeOf<T extends NodeType> = Extract<DesignNode, { type: T }>;

export interface DesignPage {
  id: string;
  name: string;
  z: string;
}

export type AssetMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/bmp" | "image/avif" | "image/svg+xml";

/** Bitmap reference. Only an attachment id — never a URL (no data:, http:, file:). */
export interface DesignAsset {
  id: string;
  attachmentId: string;
  name: string;
  mime: AssetMime;
  w: number;
  h: number;
}

export type SceneMode = "design" | "image";

export interface SceneMeta {
  /** image mode: the file doc whose bitmap is being edited */
  sourceDocId?: string;
}

export interface DesignScene {
  v: 1;
  mode: SceneMode;
  meta: SceneMeta;
  pages: Map<string, DesignPage>;
  nodes: Map<string, DesignNode>;
  assets: Map<string, DesignAsset>;
}

export const CONTAINER_TYPES: ReadonlySet<NodeType> = new Set<NodeType>(["frame", "group"]);
export const MASK_SHAPE_TYPES: ReadonlySet<NodeType> = new Set<NodeType>(["rect", "ellipse", "path"]);

export function isContainer(n: DesignNode | undefined): n is FrameNode | GroupNode {
  return Boolean(n && CONTAINER_TYPES.has(n.type));
}
