export type AnchorMode = "corner" | "mirrored" | "asymmetric" | "disconnected";

export interface VectorAnchor {
  id: string;
  x: number;
  y: number;
  inX?: number;
  inY?: number;
  outX?: number;
  outY?: number;
  mode: AnchorMode;
}

export type VectorPaint =
  | { type: "none" }
  | { type: "solid"; color: string; alpha: number }
  | {
      type: "linear";
      angle: number;
      stops: Array<{ offset: number; color: string; alpha: number }>;
    };

export interface VectorStroke {
  color: string;
  width: number;
  alpha: number;
  dash?: number[];
  lineCap?: "round" | "butt" | "square";
  lineJoin?: "round" | "miter" | "bevel";
  startArrow?: boolean;
  endArrow?: boolean;
}

export interface VectorPathShape {
  id: string;
  type: "path";
  name: string;
  anchors: VectorAnchor[];
  closed: boolean;
  fill: VectorPaint;
  stroke: VectorStroke;
  opacity: number;
  visible: boolean;
  locked: boolean;
  groupId?: string;
  text?: string;
  textColor?: string;
  fontSize?: number;
  componentKind?: string;
}

export interface VectorTextShape {
  id: string;
  type: "text";
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: string;
  fontSize: number;
  fontWeight?: number;
  align?: "left" | "center" | "right";
  opacity: number;
  visible: boolean;
  locked: boolean;
  groupId?: string;
}

export type VectorShape = VectorPathShape | VectorTextShape;

export interface VectorScene {
  version: 2;
  kind: "vector-board";
  shapes: VectorShape[];
  viewport?: { x: number; y: number; zoom: number };
}

export interface VectorPoint {
  x: number;
  y: number;
}

export interface VectorBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

let vectorIdCounter = 0;

export function createVectorId(prefix = "vec"): string {
  vectorIdCounter += 1;
  return `${prefix}_${vectorIdCounter.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
