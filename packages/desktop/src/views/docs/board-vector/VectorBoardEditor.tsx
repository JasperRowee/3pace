import {
  anchorsToSvgD,
  applyBooleanOp,
  createDiamondPath,
  createEllipsePath,
  createFreedrawPath,
  createLinePath,
  createPolygonPath,
  createRectPath,
  createStarPath,
  createVectorId,
  deleteAnchor,
  exportVectorSceneToSvg,
  findNearestPointOnPath,
  flipAnchors,
  getPathBounds,
  hitTestPathFill,
  importSvgToVectorShapes,
  insertAnchorOnSegment,
  moveAnchor,
  moveHandle,
  scaleAnchors,
  splitPathAtPoint,
  toggleAnchorMode,
  translateAnchors,
  type BooleanOp,
  type VectorAnchor,
  type VectorBounds,
  type VectorPaint,
  type VectorPathShape,
  type VectorPoint,
  type VectorScene,
  type VectorShape,
  type VectorTextShape,
} from "@3pace/canvas-core";
import { boardNodesToElements, type DocItem } from "@3pace/shared";
import {
  AlignCenterHorizontal,
  AlignEndVertical,
  AlignLeft,
  AlignRight,
  AlignStartVertical,
  ArrowDownToLine,
  ArrowUpToLine,
  Circle,
  Copy,
  Download,
  Eraser,
  FlipHorizontal2,
  FlipVertical2,
  Grid3x3,
  Hand,
  Hexagon,
  ImageDown,
  LayoutGrid,
  Maximize2,
  Minus,
  MousePointer2,
  MoveRight,
  PaintBucket,
  PenTool,
  Pencil,
  Spline,
  Square,
  Star,
  Trash2,
  Type,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { EditorShellToolbar, useEditorShellHistory } from "../shell/editorShellBridge.tsx";
import { VectorComponentsDrawer, type VectorComponentTemplate } from "./VectorComponentsDrawer.tsx";
import "./vector-board.css";

type VectorTool =
  | "select"
  | "node"
  | "pen"
  | "rect"
  | "ellipse"
  | "polygon"
  | "star"
  | "line"
  | "freedraw"
  | "bucket"
  | "eraser"
  | "text"
  | "hand";

type EraserMode = "whole" | "slice";
type ResizeHandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

const SAVE_DEBOUNCE_MS = 500;
const MAX_HISTORY = 100;
const MIN_ZOOM = 0.15;
const MAX_ZOOM = 6;
const ERASER_RADIUS_SCREEN = 14;

const CURATED_SWATCHES = [
  "#ffffff",
  "#f4f4f5",
  "#18181b",
  "#dbeafe",
  "#2563eb",
  "#dcfce7",
  "#fef3c7",
  "#fce7f3",
  "#ede9fe",
];

const STROKE_WIDTHS = [0, 1, 2, 3.5, 6];

interface ToolDef {
  id: VectorTool;
  label: string;
  shortcut?: string;
  icon: ReactNode;
}

const TOOL_DEFS: ToolDef[] = [
  { id: "select", label: "选择", shortcut: "V", icon: <MousePointer2 size={15} strokeWidth={1.7} /> },
  { id: "node", label: "锚点编辑", shortcut: "A", icon: <Spline size={15} strokeWidth={1.7} /> },
  { id: "pen", label: "钢笔", shortcut: "P", icon: <PenTool size={15} strokeWidth={1.7} /> },
  { id: "rect", label: "矩形", shortcut: "R", icon: <Square size={15} strokeWidth={1.7} /> },
  { id: "ellipse", label: "椭圆", shortcut: "O", icon: <Circle size={15} strokeWidth={1.7} /> },
  { id: "polygon", label: "多边形", icon: <Hexagon size={15} strokeWidth={1.7} /> },
  { id: "star", label: "星形", icon: <Star size={15} strokeWidth={1.7} /> },
  { id: "line", label: "直线", shortcut: "L", icon: <Minus size={15} strokeWidth={1.7} /> },
  { id: "freedraw", label: "画笔", shortcut: "B", icon: <Pencil size={15} strokeWidth={1.7} /> },
  { id: "bucket", label: "油漆桶", shortcut: "G", icon: <PaintBucket size={15} strokeWidth={1.7} /> },
  { id: "eraser", label: "橡皮擦", shortcut: "E", icon: <Eraser size={15} strokeWidth={1.7} /> },
  { id: "text", label: "文本", shortcut: "T", icon: <Type size={15} strokeWidth={1.7} /> },
  { id: "hand", label: "抓手", shortcut: "H", icon: <Hand size={15} strokeWidth={1.7} /> },
];

const safeFilename = (title: string) => (title || "白板").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80);

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getShapeBounds(shape: VectorShape): VectorBounds {
  if (shape.type === "path") {
    return getPathBounds(shape.anchors, shape.closed);
  }
  return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
}

function getCombinedBounds(shapes: VectorShape[]): VectorBounds | null {
  if (shapes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of shapes) {
    const b = getShapeBounds(s);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function translateShape(shape: VectorShape, dx: number, dy: number): VectorShape {
  if (shape.type === "path") {
    return { ...shape, anchors: translateAnchors(shape.anchors, dx, dy) };
  }
  return { ...shape, x: shape.x + dx, y: shape.y + dy };
}

function scaleShape(
  shape: VectorShape,
  originX: number,
  originY: number,
  sx: number,
  sy: number,
): VectorShape {
  if (shape.type === "path") {
    return { ...shape, anchors: scaleAnchors(shape.anchors, originX, originY, sx, sy) };
  }
  const nx = originX + (shape.x - originX) * sx;
  const ny = originY + (shape.y - originY) * sy;
  const nw = Math.max(24, Math.abs(shape.w * sx));
  const nh = Math.max(18, Math.abs(shape.h * sy));
  return {
    ...shape,
    x: sx < 0 ? nx - nw : nx,
    y: sy < 0 ? ny - nh : ny,
    w: nw,
    h: nh,
  };
}

function hitTestShape(shape: VectorShape, pt: VectorPoint, tolerance: number): boolean {
  if (!shape.visible) return false;
  if (shape.type === "text") {
    return (
      pt.x >= shape.x - tolerance &&
      pt.x <= shape.x + shape.w + tolerance &&
      pt.y >= shape.y - tolerance &&
      pt.y <= shape.y + shape.h + tolerance
    );
  }
  if (shape.anchors.length === 0) return false;
  if (shape.closed && shape.fill.type !== "none") {
    if (hitTestPathFill(shape.anchors, true, pt.x, pt.y)) return true;
  }
  const nearest = findNearestPointOnPath(shape.anchors, shape.closed, pt.x, pt.y);
  const strokeTol = Math.max(tolerance, (shape.stroke.width || 1) / 2 + tolerance * 0.6);
  return Boolean(nearest && nearest.distance <= strokeTol);
}

function rectIntersects(a: VectorBounds, b: VectorBounds): boolean {
  return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
}

function linearGradientCoords(angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad) * 0.5;
  const dy = Math.sin(rad) * 0.5;
  return {
    x1: `${(0.5 - dx) * 100}%`,
    y1: `${(0.5 - dy) * 100}%`,
    x2: `${(0.5 + dx) * 100}%`,
    y2: `${(0.5 + dy) * 100}%`,
  };
}

/**
 * Load a VectorScene from doc.content (v2 JSON) or gracefully migrate legacy doc.boardNodes.
 */
function loadSceneFromDoc(doc: DocItem): VectorScene {
  if (typeof doc.content === "string" && doc.content.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(doc.content) as Partial<VectorScene>;
      if (parsed && parsed.version === 2 && parsed.kind === "vector-board" && Array.isArray(parsed.shapes)) {
        return {
          version: 2,
          kind: "vector-board",
          shapes: parsed.shapes,
          viewport: parsed.viewport ?? { x: 0, y: 0, zoom: 1 },
        };
      }
    } catch {
      // Fall through to legacy migration
    }
  }

  // Graceful fallback: import legacy doc.boardNodes into editable VectorPathShape / VectorTextShape
  const legacyShapes: VectorShape[] = [];
  if (Array.isArray(doc.boardNodes) && doc.boardNodes.length > 0) {
    try {
      const elements = boardNodesToElements(doc.boardNodes);
      const containerTextMap = new Map<string, { text: string; color: string; fontSize: number }>();
      for (const el of elements) {
        if (el.isDeleted) continue;
        if (el.type === "text" && el.containerId) {
          containerTextMap.set(el.containerId, {
            text: el.text || "",
            color: el.strokeColor || "#18181b",
            fontSize: el.fontSize || 14,
          });
        }
      }

      for (const el of elements) {
        if (el.isDeleted) continue;
        const opacity = typeof el.opacity === "number" ? Math.max(0.05, Math.min(1, el.opacity / 100)) : 1;
        const strokeColor = el.strokeColor && el.strokeColor !== "transparent" ? el.strokeColor : "#18181b";
        const bgColor = el.backgroundColor && el.backgroundColor !== "transparent" ? el.backgroundColor : null;
        const fill: VectorPaint = bgColor ? { type: "solid", color: bgColor, alpha: 1 } : { type: "none" };
        const dash =
          el.strokeStyle === "dashed"
            ? [8, 5]
            : el.strokeStyle === "dotted"
              ? [2, 4]
              : undefined;

        if (el.type === "text") {
          if (el.containerId) continue;
          legacyShapes.push({
            id: el.id || createVectorId("txt"),
            type: "text",
            name: "文本",
            x: el.x,
            y: el.y,
            w: Math.max(60, el.width || 140),
            h: Math.max(24, el.height || 32),
            text: el.text || "",
            color: strokeColor,
            fontSize: el.fontSize || 16,
            align: el.textAlign === "center" || el.textAlign === "right" ? el.textAlign : "left",
            opacity,
            visible: true,
            locked: Boolean(el.locked),
          });
          continue;
        }

        const boundText = containerTextMap.get(el.id);

        if (el.type === "rectangle") {
          legacyShapes.push({
            id: el.id || createVectorId("shape"),
            type: "path",
            name: boundText?.text || "矩形",
            anchors: createRectPath(el.x, el.y, el.width || 140, el.height || 70, el.roundness ? 10 : 0),
            closed: true,
            fill,
            stroke: {
              color: strokeColor,
              width: el.strokeWidth || 1.75,
              alpha: 1,
              dash,
              lineCap: "round",
              lineJoin: "round",
            },
            opacity,
            visible: true,
            locked: Boolean(el.locked),
            ...(boundText
              ? { text: boundText.text, textColor: boundText.color, fontSize: boundText.fontSize }
              : {}),
          });
        } else if (el.type === "ellipse") {
          legacyShapes.push({
            id: el.id || createVectorId("shape"),
            type: "path",
            name: boundText?.text || "椭圆",
            anchors: createEllipsePath(el.x, el.y, el.width || 120, el.height || 80),
            closed: true,
            fill,
            stroke: {
              color: strokeColor,
              width: el.strokeWidth || 1.75,
              alpha: 1,
              dash,
              lineCap: "round",
              lineJoin: "round",
            },
            opacity,
            visible: true,
            locked: Boolean(el.locked),
            ...(boundText
              ? { text: boundText.text, textColor: boundText.color, fontSize: boundText.fontSize }
              : {}),
          });
        } else if (el.type === "diamond") {
          legacyShapes.push({
            id: el.id || createVectorId("shape"),
            type: "path",
            name: boundText?.text || "菱形",
            anchors: createDiamondPath(el.x, el.y, el.width || 130, el.height || 90),
            closed: true,
            fill,
            stroke: {
              color: strokeColor,
              width: el.strokeWidth || 1.75,
              alpha: 1,
              dash,
              lineCap: "round",
              lineJoin: "round",
            },
            opacity,
            visible: true,
            locked: Boolean(el.locked),
            ...(boundText
              ? { text: boundText.text, textColor: boundText.color, fontSize: boundText.fontSize }
              : {}),
          });
        } else if (el.type === "line" || el.type === "arrow") {
          const pts = Array.isArray(el.points) && el.points.length >= 2
            ? el.points.map(([px, py]) => ({ x: el.x + px, y: el.y + py }))
            : [
                { x: el.x, y: el.y },
                { x: el.x + (el.width || 120), y: el.y + (el.height || 0) },
              ];
          const anchors: VectorAnchor[] = pts.map((p) => ({
            id: createVectorId("anc"),
            x: p.x,
            y: p.y,
            mode: "corner",
          }));
          legacyShapes.push({
            id: el.id || createVectorId("shape"),
            type: "path",
            name: el.type === "arrow" ? "箭头" : "折线",
            anchors,
            closed: false,
            fill: { type: "none" },
            stroke: {
              color: strokeColor,
              width: el.strokeWidth || 1.75,
              alpha: 1,
              dash,
              lineCap: "round",
              lineJoin: "round",
              endArrow: el.type === "arrow",
            },
            opacity,
            visible: true,
            locked: Boolean(el.locked),
          });
        } else if (el.type === "freedraw" && Array.isArray(el.points) && el.points.length >= 2) {
          const pts = el.points.map(([px, py]) => ({ x: el.x + px, y: el.y + py }));
          legacyShapes.push({
            id: el.id || createVectorId("shape"),
            type: "path",
            name: "手绘路径",
            anchors: createFreedrawPath(pts, 2),
            closed: false,
            fill: { type: "none" },
            stroke: {
              color: strokeColor,
              width: el.strokeWidth || 2,
              alpha: 1,
              lineCap: "round",
              lineJoin: "round",
            },
            opacity,
            visible: true,
            locked: Boolean(el.locked),
          });
        }
      }
    } catch {
      // Fallback: import raw boardNodes as simple cards
      for (const node of doc.boardNodes) {
        const raw = node as unknown as Record<string, unknown>;
        const x = typeof raw.x === "number" ? raw.x : 80;
        const y = typeof raw.y === "number" ? raw.y : 80;
        const w = typeof raw.w === "number" ? raw.w : typeof raw.width === "number" ? raw.width : 160;
        const h = typeof raw.h === "number" ? raw.h : typeof raw.height === "number" ? raw.height : 72;
        const label = typeof raw.text === "string" ? raw.text : typeof raw.title === "string" ? raw.title : "节点";
        legacyShapes.push({
          id: typeof raw.id === "string" ? raw.id : createVectorId("shape"),
          type: "path",
          name: label,
          anchors: createRectPath(x, y, w, h, 10),
          closed: true,
          fill: { type: "solid", color: "#ffffff", alpha: 1 },
          stroke: { color: "#27272a", width: 1.75, alpha: 1, lineCap: "round", lineJoin: "round" },
          opacity: 1,
          visible: true,
          locked: false,
          text: label,
          textColor: "#18181b",
          fontSize: 13.5,
        });
      }
    }
  }

  return {
    version: 2,
    kind: "vector-board",
    shapes: legacyShapes,
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

interface PenDraft {
  anchors: VectorAnchor[];
  draggingHandle: boolean;
  cursor: VectorPoint | null;
}

type DragInteraction =
  | { kind: "pan"; startClientX: number; startClientY: number; startVpX: number; startVpY: number }
  | { kind: "move"; startWorld: VectorPoint; snapshot: VectorShape[]; moved: boolean }
  | {
      kind: "resize";
      handle: ResizeHandleId;
      startWorld: VectorPoint;
      initialBounds: VectorBounds;
      snapshot: VectorShape[];
      moved: boolean;
    }
  | { kind: "marquee"; startWorld: VectorPoint; currentWorld: VectorPoint }
  | {
      kind: "draw-primitive";
      tool: "rect" | "ellipse" | "polygon" | "star" | "line";
      startWorld: VectorPoint;
      currentWorld: VectorPoint;
    }
  | { kind: "freedraw"; points: VectorPoint[] }
  | { kind: "move-anchor"; shapeId: string; anchorIndex: number; lastWorld: VectorPoint; snapshot: VectorShape[]; moved: boolean }
  | { kind: "move-handle"; shapeId: string; anchorIndex: number; which: "in" | "out"; snapshot: VectorShape[]; moved: boolean }
  | { kind: "erase"; snapshot: VectorShape[]; changed: boolean };

export function VectorBoardEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic } = useAppState();

  const initialScene = useMemo(() => loadSceneFromDoc(doc), [doc.id]);
  const [shapes, setShapes] = useState<VectorShape[]>(initialScene.shapes);
  const [viewport, setViewport] = useState<{ x: number; y: number; zoom: number }>(
    initialScene.viewport ?? { x: 0, y: 0, zoom: 1 },
  );
  const [tool, setTool] = useState<VectorTool>("select");
  const [eraserMode, setEraserMode] = useState<EraserMode>("slice");
  const [showGrid, setShowGrid] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingShapeId, setEditingShapeId] = useState<string | null>(null);
  const [selectedAnchorIdx, setSelectedAnchorIdx] = useState<number | null>(null);
  const [ghostPoint, setGhostPoint] = useState<{
    shapeId: string;
    segmentIndex: number;
    t: number;
    x: number;
    y: number;
  } | null>(null);

  const [penDraft, setPenDraft] = useState<PenDraft | null>(null);
  const [previewShape, setPreviewShape] = useState<VectorPathShape | null>(null);
  const [marqueeBounds, setMarqueeBounds] = useState<VectorBounds | null>(null);
  const [eraserCursor, setEraserCursor] = useState<VectorPoint | null>(null);

  // Active default paint for newly created shapes & fill bucket
  const [activeFillColor, setActiveFillColor] = useState("#ffffff");
  const [activeStrokeColor, setActiveStrokeColor] = useState("#18181b");
  const [activeStrokeWidth, setActiveStrokeWidth] = useState(1.75);

  // Inline text editing state
  const [textEdit, setTextEdit] = useState<{
    shapeId: string;
    value: string;
    bounds: VectorBounds;
    fontSize: number;
    color: string;
    align: "left" | "center" | "right";
  } | null>(null);

  const [toast, setToast] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);

  // Undo / Redo stacks
  const pastRef = useRef<VectorShape[][]>([]);
  const futureRef = useRef<VectorShape[][]>([]);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<DragInteraction | null>(null);
  const shapesRef = useRef(shapes);
  shapesRef.current = shapes;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const saveTimerRef = useRef<number | null>(null);
  const pendingSceneRef = useRef<VectorScene | null>(null);
  const docIdRef = useRef(doc.id);
  docIdRef.current = doc.id;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 2400);
  }, []);

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    });
  }, []);

  const scheduleSave = useCallback(
    (nextShapes: VectorShape[], nextViewport = viewportRef.current) => {
      if (readOnlyRef.current) return;
      const scenePayload: VectorScene = {
        version: 2,
        kind: "vector-board",
        shapes: nextShapes,
        viewport: nextViewport,
      };
      pendingSceneRef.current = scenePayload;
      setSaving(true);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const pending = pendingSceneRef.current;
        pendingSceneRef.current = null;
        if (pending) {
          void updateDocOptimistic(docIdRef.current, { content: JSON.stringify(pending) });
        }
        setSaving(false);
      }, SAVE_DEBOUNCE_MS);
    },
    [updateDocOptimistic],
  );

  // Flush pending save on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pending = pendingSceneRef.current;
      pendingSceneRef.current = null;
      if (pending && !readOnlyRef.current) {
        void updateDocOptimistic(docIdRef.current, { content: JSON.stringify(pending) });
      }
    };
  }, [updateDocOptimistic]);

  const commitShapes = useCallback(
    (nextShapes: VectorShape[], prevSnapshot?: VectorShape[]) => {
      const prev = prevSnapshot ?? shapesRef.current;
      pastRef.current = [...pastRef.current.slice(-(MAX_HISTORY - 1)), prev];
      futureRef.current = [];
      setShapes(nextShapes);
      syncHistoryMeta();
      scheduleSave(nextShapes);
    },
    [scheduleSave, syncHistoryMeta],
  );

  const handleUndo = useCallback(() => {
    if (readOnlyRef.current || pastRef.current.length === 0) return;
    const prev = pastRef.current[pastRef.current.length - 1]!;
    pastRef.current = pastRef.current.slice(0, -1);
    futureRef.current = [shapesRef.current, ...futureRef.current.slice(0, MAX_HISTORY - 1)];
    setShapes(prev);
    setSelectedAnchorIdx(null);
    syncHistoryMeta();
    scheduleSave(prev);
  }, [scheduleSave, syncHistoryMeta]);

  const handleRedo = useCallback(() => {
    if (readOnlyRef.current || futureRef.current.length === 0) return;
    const next = futureRef.current[0]!;
    futureRef.current = futureRef.current.slice(1);
    pastRef.current = [...pastRef.current.slice(-(MAX_HISTORY - 1)), shapesRef.current];
    setShapes(next);
    setSelectedAnchorIdx(null);
    syncHistoryMeta();
    scheduleSave(next);
  }, [scheduleSave, syncHistoryMeta]);

  useEditorShellHistory({
    canUndo: !readOnly && historyMeta.canUndo,
    canRedo: !readOnly && historyMeta.canRedo,
    onUndo: handleUndo,
    onRedo: handleRedo,
    saving,
  });

  // Coordinate conversions
  const clientToWorld = useCallback((clientX: number, clientY: number): VectorPoint => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const vp = viewportRef.current;
    return {
      x: (clientX - rect.left - vp.x) / vp.zoom,
      y: (clientY - rect.top - vp.y) / vp.zoom,
    };
  }, []);

  const worldToStage = useCallback((wx: number, wy: number): VectorPoint => {
    const vp = viewportRef.current;
    return {
      x: wx * vp.zoom + vp.x,
      y: wy * vp.zoom + vp.y,
    };
  }, []);

  const getStageCenterWorld = useCallback((): VectorPoint => {
    const rect = stageRef.current?.getBoundingClientRect();
    const vp = viewportRef.current;
    if (!rect) return { x: 320, y: 240 };
    return {
      x: (rect.width / 2 - vp.x) / vp.zoom,
      y: (rect.height / 2 - vp.y) / vp.zoom,
    };
  }, []);

  // Viewport zoom / fit helpers
  const zoomAroundCenter = useCallback((factor: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    const cx = rect ? rect.width / 2 : 400;
    const cy = rect ? rect.height / 2 : 300;
    setViewport((vp) => {
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, vp.zoom * factor));
      const scale = nextZoom / vp.zoom;
      return {
        zoom: nextZoom,
        x: cx - (cx - vp.x) * scale,
        y: cy - (cy - vp.y) * scale,
      };
    });
  }, []);

  const resetZoom = useCallback(() => {
    setViewport((vp) => ({ ...vp, zoom: 1 }));
  }, []);

  const fitCanvas = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const bounds = getCombinedBounds(shapesRef.current.filter((s) => s.visible));
    if (!bounds || (bounds.w < 1 && bounds.h < 1)) {
      setViewport({ x: 0, y: 0, zoom: 1 });
      return;
    }
    const pad = 72;
    const zoom = Math.max(
      MIN_ZOOM,
      Math.min(
        2,
        Math.min((rect.width - pad * 2) / Math.max(bounds.w, 40), (rect.height - pad * 2) / Math.max(bounds.h, 40)),
      ),
    );
    const x = rect.width / 2 - (bounds.x + bounds.w / 2) * zoom;
    const y = rect.height / 2 - (bounds.y + bounds.h / 2) * zoom;
    setViewport({ x, y, zoom });
  }, []);

  // Finish pen path helper
  const finishPenPath = useCallback(
    (closed: boolean) => {
      setPenDraft((draft) => {
        if (!draft) return null;
        if (draft.anchors.length >= 2) {
          const newShape: VectorPathShape = {
            id: createVectorId("shape"),
            type: "path",
            name: closed ? "钢笔闭合路径" : "钢笔路径",
            anchors: draft.anchors,
            closed,
            fill: closed ? { type: "solid", color: activeFillColor, alpha: 1 } : { type: "none" },
            stroke: {
              color: activeStrokeColor,
              width: activeStrokeWidth > 0 ? activeStrokeWidth : 1.75,
              alpha: 1,
              lineCap: "round",
              lineJoin: "round",
            },
            opacity: 1,
            visible: true,
            locked: false,
          };
          const next = [...shapesRef.current, newShape];
          commitShapes(next);
          setSelectedIds([newShape.id]);
        }
        return null;
      });
    },
    [activeFillColor, activeStrokeColor, activeStrokeWidth, commitShapes],
  );

  // Selected shapes derived state
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedShapes = useMemo(
    () => shapes.filter((s) => selectedSet.has(s.id)),
    [shapes, selectedSet],
  );
  const selectedPathShapes = useMemo(
    () => selectedShapes.filter((s): s is VectorPathShape => s.type === "path"),
    [selectedShapes],
  );
  const selectedClosedPaths = useMemo(
    () => selectedPathShapes.filter((s) => s.closed && s.anchors.length >= 3),
    [selectedPathShapes],
  );
  const selectionBounds = useMemo(() => getCombinedBounds(selectedShapes), [selectedShapes]);
  const editingShape = useMemo(
    () =>
      tool === "node" && editingShapeId
        ? shapes.find((s): s is VectorPathShape => s.id === editingShapeId && s.type === "path") ?? null
        : null,
    [tool, editingShapeId, shapes],
  );

  // Shape property mutators
  const updateSelectedShapes = useCallback(
    (updater: (shape: VectorShape) => VectorShape) => {
      if (readOnlyRef.current || selectedSet.size === 0) return;
      const next = shapesRef.current.map((s) => (selectedSet.has(s.id) ? updater(s) : s));
      commitShapes(next);
    },
    [commitShapes, selectedSet],
  );

  const handleDeleteSelected = useCallback(() => {
    if (readOnlyRef.current) return;
    if (tool === "node" && editingShape && selectedAnchorIdx !== null) {
      const nextAnchors = deleteAnchor(editingShape.anchors, selectedAnchorIdx, editingShape.closed);
      if (nextAnchors.length < 2) {
        const next = shapesRef.current.filter((s) => s.id !== editingShape.id);
        commitShapes(next);
        setEditingShapeId(null);
        setSelectedIds([]);
        setSelectedAnchorIdx(null);
      } else {
        const next = shapesRef.current.map((s) =>
          s.id === editingShape.id && s.type === "path" ? { ...s, anchors: nextAnchors } : s,
        );
        commitShapes(next);
        setSelectedAnchorIdx(Math.min(selectedAnchorIdx, nextAnchors.length - 1));
      }
      return;
    }
    if (selectedSet.size === 0) return;
    const next = shapesRef.current.filter((s) => !selectedSet.has(s.id));
    commitShapes(next);
    setSelectedIds([]);
    setEditingShapeId(null);
  }, [commitShapes, editingShape, selectedAnchorIdx, selectedSet, tool]);

  const handleDuplicateSelected = useCallback(() => {
    if (readOnlyRef.current || selectedSet.size === 0) return;
    const clones: VectorShape[] = [];
    for (const s of shapesRef.current) {
      if (!selectedSet.has(s.id)) continue;
      const moved = translateShape(s, 24, 24);
      if (moved.type === "path") {
        clones.push({
          ...moved,
          id: createVectorId("shape"),
          anchors: moved.anchors.map((a) => ({ ...a, id: createVectorId("anc") })),
        });
      } else {
        clones.push({ ...moved, id: createVectorId("txt") });
      }
    }
    if (clones.length === 0) return;
    commitShapes([...shapesRef.current, ...clones]);
    setSelectedIds(clones.map((c) => c.id));
  }, [commitShapes, selectedSet]);

  const handleBringToFront = useCallback(() => {
    if (readOnlyRef.current || selectedSet.size === 0) return;
    const rest = shapesRef.current.filter((s) => !selectedSet.has(s.id));
    const sel = shapesRef.current.filter((s) => selectedSet.has(s.id));
    commitShapes([...rest, ...sel]);
  }, [commitShapes, selectedSet]);

  const handleSendToBack = useCallback(() => {
    if (readOnlyRef.current || selectedSet.size === 0) return;
    const rest = shapesRef.current.filter((s) => !selectedSet.has(s.id));
    const sel = shapesRef.current.filter((s) => selectedSet.has(s.id));
    commitShapes([...sel, ...rest]);
  }, [commitShapes, selectedSet]);

  const handleFlip = useCallback(
    (axis: "x" | "y") => {
      if (readOnlyRef.current || selectedSet.size === 0) return;
      updateSelectedShapes((s) =>
        s.type === "path" ? { ...s, anchors: flipAnchors(s.anchors, axis) } : s,
      );
    },
    [selectedSet, updateSelectedShapes],
  );

  const handleBooleanOp = useCallback(
    (op: BooleanOp) => {
      if (readOnlyRef.current || selectedClosedPaths.length < 2) return;
      let acc: VectorPathShape | null = selectedClosedPaths[0]!;
      for (let i = 1; i < selectedClosedPaths.length; i += 1) {
        if (!acc) break;
        acc = applyBooleanOp(acc, selectedClosedPaths[i]!, op);
      }
      if (!acc) {
        showToast("布尔运算结果为空");
        return;
      }
      const consumedIds = new Set(selectedClosedPaths.map((s) => s.id));
      const firstIndex = shapesRef.current.findIndex((s) => consumedIds.has(s.id));
      const remaining = shapesRef.current.filter((s) => !consumedIds.has(s.id));
      const insertAt = firstIndex >= 0 ? Math.min(firstIndex, remaining.length) : remaining.length;
      const next = [...remaining.slice(0, insertAt), acc, ...remaining.slice(insertAt)];
      commitShapes(next);
      setSelectedIds([acc.id]);
      setEditingShapeId(null);
    },
    [commitShapes, selectedClosedPaths, showToast],
  );

  const handleAlign = useCallback(
    (dir: "left" | "centerX" | "right" | "top" | "bottom") => {
      if (readOnlyRef.current || selectedShapes.length < 2 || !selectionBounds) return;
      const next = shapesRef.current.map((s) => {
        if (!selectedSet.has(s.id)) return s;
        const b = getShapeBounds(s);
        let dx = 0;
        let dy = 0;
        if (dir === "left") dx = selectionBounds.x - b.x;
        else if (dir === "centerX") dx = selectionBounds.x + selectionBounds.w / 2 - (b.x + b.w / 2);
        else if (dir === "right") dx = selectionBounds.x + selectionBounds.w - (b.x + b.w);
        else if (dir === "top") dy = selectionBounds.y - b.y;
        else if (dir === "bottom") dy = selectionBounds.y + selectionBounds.h - (b.y + b.h);
        return dx !== 0 || dy !== 0 ? translateShape(s, dx, dy) : s;
      });
      commitShapes(next);
    },
    [commitShapes, selectedSet, selectedShapes.length, selectionBounds],
  );

  // Insert component from drawer
  const handleInsertComponent = useCallback(
    (template: VectorComponentTemplate) => {
      if (readOnlyRef.current) return;
      const center = getStageCenterWorld();
      const jitterX = ((shapesRef.current.length % 5) - 2) * 18;
      const jitterY = ((shapesRef.current.length % 4) - 1) * 16;
      const created = template.create(center.x + jitterX, center.y + jitterY);
      commitShapes([...shapesRef.current, ...created]);
      setSelectedIds(created.map((s) => s.id));
      setTool("select");
      setEditingShapeId(null);
    },
    [commitShapes, getStageCenterWorld],
  );

  // Import SVG
  const handleImportSvgFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || readOnlyRef.current) return;
      try {
        const text = await file.text();
        const imported = importSvgToVectorShapes(text);
        if (imported.length === 0) {
          showToast("未在 SVG 中检测到可编辑矢量图形");
          return;
        }
        const bounds = getCombinedBounds(imported);
        const center = getStageCenterWorld();
        const dx = bounds ? center.x - (bounds.x + bounds.w / 2) : 0;
        const dy = bounds ? center.y - (bounds.y + bounds.h / 2) : 0;
        const placed = imported.map((s) => translateShape(s, dx, dy));
        commitShapes([...shapesRef.current, ...placed]);
        setSelectedIds(placed.map((s) => s.id));
        setTool("select");
        showToast(`已导入 ${placed.length} 个可编辑矢量路径`);
      } catch {
        showToast("导入 SVG 失败");
      }
    },
    [commitShapes, getStageCenterWorld, showToast],
  );

  // Export SVG
  const handleExportSvg = useCallback(() => {
    const svgText = exportVectorSceneToSvg({
      version: 2,
      kind: "vector-board",
      shapes: shapesRef.current,
    });
    downloadBlob(`${safeFilename(doc.title)}.svg`, new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }));
    showToast("已导出 SVG");
  }, [doc.title, showToast]);

  // Export PNG via offscreen canvas rasterization
  const handleExportPng = useCallback(() => {
    const svgText = exportVectorSceneToSvg({
      version: 2,
      kind: "vector-board",
      shapes: shapesRef.current,
    });
    const svgBlob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const w = Math.max(1, Math.ceil(img.naturalWidth || 800));
      const h = Math.max(1, Math.ceil(img.naturalHeight || 600));
      const canvas = document.createElement("canvas");
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(url);
          if (blob) {
            downloadBlob(`${safeFilename(doc.title)}.png`, blob);
            showToast("已导出 PNG");
          }
        }, "image/png");
      } else {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showToast("导出 PNG 失败");
    };
    img.src = url;
  }, [doc.title, showToast]);

  // Commit inline text editor
  const commitTextEdit = useCallback(() => {
    if (!textEdit) return;
    const { shapeId, value } = textEdit;
    setTextEdit(null);
    const next = shapesRef.current.map((s) => {
      if (s.id !== shapeId) return s;
      if (s.type === "text") {
        return { ...s, text: value };
      }
      return { ...s, text: value };
    });
    commitShapes(next);
  }, [commitShapes, textEdit]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        Boolean(target?.isContentEditable);

      if (e.code === "Space" && !isEditable) {
        setSpacePressed(true);
        return;
      }

      if (isEditable) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (mod && e.key.toLowerCase() === "d") {
        e.preventDefault();
        handleDuplicateSelected();
        return;
      }
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelectedIds(shapesRef.current.filter((s) => s.visible).map((s) => s.id));
        return;
      }

      if (e.key === "Enter" && tool === "pen" && penDraft) {
        e.preventDefault();
        finishPenPath(false);
        return;
      }

      if (e.key === "Escape") {
        if (penDraft) {
          e.preventDefault();
          finishPenPath(false);
          return;
        }
        if (tool === "node") {
          setTool("select");
          setEditingShapeId(null);
          setSelectedAnchorIdx(null);
          setGhostPoint(null);
          return;
        }
        setSelectedIds([]);
        setTool("select");
        return;
      }

      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        handleDeleteSelected();
        return;
      }

      if (!mod && !e.altKey) {
        const k = e.key.toLowerCase();
        const map: Record<string, VectorTool> = {
          v: "select",
          a: "node",
          p: "pen",
          r: "rect",
          o: "ellipse",
          l: "line",
          b: "freedraw",
          g: "bucket",
          e: "eraser",
          t: "text",
          h: "hand",
        };
        if (map[k]) {
          e.preventDefault();
          if (penDraft) finishPenPath(false);
          const nextTool = map[k]!;
          setTool(nextTool);
          if (nextTool === "node" && selectedPathShapes.length > 0) {
            setEditingShapeId(selectedPathShapes[0]!.id);
          } else if (nextTool !== "node") {
            setEditingShapeId(null);
            setSelectedAnchorIdx(null);
            setGhostPoint(null);
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpacePressed(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    finishPenPath,
    handleDeleteSelected,
    handleDuplicateSelected,
    handleRedo,
    handleUndo,
    penDraft,
    selectedPathShapes,
    tool,
  ]);

  // Eraser execution at world point
  const applyEraserAt = useCallback(
    (worldPt: VectorPoint): boolean => {
      const radius = ERASER_RADIUS_SCREEN / viewportRef.current.zoom;
      const curr = shapesRef.current;
      let changed = false;
      const next: VectorShape[] = [];

      for (const s of curr) {
        if (!s.visible || s.locked) {
          next.push(s);
          continue;
        }
        if (eraserMode === "whole") {
          if (hitTestShape(s, worldPt, radius)) {
            changed = true;
            continue;
          }
          next.push(s);
        } else {
          // Path slice mode using splitPathAtPoint
          if (s.type === "text") {
            if (hitTestShape(s, worldPt, radius)) {
              changed = true;
              continue;
            }
            next.push(s);
            continue;
          }
          const nearest = findNearestPointOnPath(s.anchors, s.closed, worldPt.x, worldPt.y);
          if (!nearest || nearest.distance >= radius) {
            next.push(s);
            continue;
          }
          const pieces = splitPathAtPoint(s.anchors, s.closed, worldPt.x, worldPt.y, radius);
          changed = true;
          for (const piece of pieces) {
            next.push({
              ...s,
              id: createVectorId("shape"),
              anchors: piece.anchors,
              closed: piece.closed,
              fill: piece.closed ? s.fill : { type: "none" },
            });
          }
        }
      }

      if (changed) {
        setShapes(next);
        shapesRef.current = next;
      }
      return changed;
    },
    [eraserMode],
  );

  // Wheel pan / zoom
  const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (e.ctrlKey || e.metaKey) {
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.0025);
      setViewport((vp) => {
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, vp.zoom * factor));
        const scale = nextZoom / vp.zoom;
        return {
          zoom: nextZoom,
          x: sx - (sx - vp.x) * scale,
          y: sy - (sy - vp.y) * scale,
        };
      });
    } else {
      setViewport((vp) => ({
        ...vp,
        x: vp.x - e.deltaX,
        y: vp.y - e.deltaY,
      }));
    }
  }, []);

  // Pointer Down on SVG stage
  const handleStagePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (textEdit) {
        commitTextEdit();
      }
      const worldPt = clientToWorld(e.clientX, e.clientY);

      // Middle click, Hand tool, or Spacebar -> pan
      if (e.button === 1 || tool === "hand" || spacePressed) {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
          kind: "pan",
          startClientX: e.clientX,
          startClientY: e.clientY,
          startVpX: viewportRef.current.x,
          startVpY: viewportRef.current.y,
        };
        return;
      }

      if (e.button !== 0 || readOnlyRef.current) return;

      // Fill Bucket (G): uses hitTestPathFill!
      if (tool === "bucket") {
        for (let i = shapesRef.current.length - 1; i >= 0; i -= 1) {
          const s = shapesRef.current[i]!;
          if (s.type === "path" && s.visible && !s.locked && s.closed) {
            if (hitTestPathFill(s.anchors, true, worldPt.x, worldPt.y)) {
              const next = shapesRef.current.map((item) =>
                item.id === s.id
                  ? { ...item, fill: { type: "solid" as const, color: activeFillColor, alpha: 1 } }
                  : item,
              );
              commitShapes(next);
              setSelectedIds([s.id]);
              return;
            }
          }
        }
        return;
      }

      // Eraser (E)
      if (tool === "eraser") {
        e.currentTarget.setPointerCapture(e.pointerId);
        const snap = shapesRef.current;
        const changed = applyEraserAt(worldPt);
        dragRef.current = { kind: "erase", snapshot: snap, changed };
        return;
      }

      // Text (T)
      if (tool === "text") {
        const newText: VectorTextShape = {
          id: createVectorId("txt"),
          type: "text",
          name: "文本",
          x: worldPt.x,
          y: worldPt.y - 12,
          w: 160,
          h: 32,
          text: "双击输入文本",
          color: activeStrokeColor,
          fontSize: 16,
          fontWeight: 500,
          align: "left",
          opacity: 1,
          visible: true,
          locked: false,
        };
        commitShapes([...shapesRef.current, newText]);
        setSelectedIds([newText.id]);
        setTool("select");
        setTextEdit({
          shapeId: newText.id,
          value: "",
          bounds: { x: newText.x, y: newText.y, w: newText.w, h: newText.h },
          fontSize: newText.fontSize,
          color: newText.color,
          align: "left",
        });
        return;
      }

      // Pen tool (P)
      if (tool === "pen") {
        e.currentTarget.setPointerCapture(e.pointerId);
        const closeTol = 12 / viewportRef.current.zoom;
        if (penDraft && penDraft.anchors.length >= 2) {
          const first = penDraft.anchors[0]!;
          if (Math.hypot(worldPt.x - first.x, worldPt.y - first.y) <= closeTol) {
            finishPenPath(true);
            return;
          }
        }
        const newAnchor: VectorAnchor = {
          id: createVectorId("anc"),
          x: worldPt.x,
          y: worldPt.y,
          mode: "corner",
        };
        setPenDraft((prev) => ({
          anchors: prev ? [...prev.anchors, newAnchor] : [newAnchor],
          draggingHandle: true,
          cursor: worldPt,
        }));
        return;
      }

      // Freedraw (B)
      if (tool === "freedraw") {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { kind: "freedraw", points: [worldPt] };
        return;
      }

      // Primitive drawing tools
      if (
        tool === "rect" ||
        tool === "ellipse" ||
        tool === "polygon" ||
        tool === "star" ||
        tool === "line"
      ) {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
          kind: "draw-primitive",
          tool,
          startWorld: worldPt,
          currentWorld: worldPt,
        };
        return;
      }

      // Node edit mode (A)
      if (tool === "node") {
        // Click on ghost preview dot -> insert anchor without distorting curve!
        if (ghostPoint && editingShape && ghostPoint.shapeId === editingShape.id) {
          const inserted = insertAnchorOnSegment(
            editingShape.anchors,
            editingShape.closed,
            ghostPoint.segmentIndex,
            ghostPoint.t,
          );
          const next = shapesRef.current.map((s) =>
            s.id === editingShape.id && s.type === "path" ? { ...s, anchors: inserted } : s,
          );
          commitShapes(next);
          setSelectedAnchorIdx(ghostPoint.segmentIndex + 1);
          setGhostPoint(null);
          return;
        }

        // Check if user clicked another path shape to switch node editing to it
        const tol = 8 / viewportRef.current.zoom;
        for (let i = shapesRef.current.length - 1; i >= 0; i -= 1) {
          const s = shapesRef.current[i]!;
          if (s.type === "path" && hitTestShape(s, worldPt, tol)) {
            setEditingShapeId(s.id);
            setSelectedIds([s.id]);
            setSelectedAnchorIdx(null);
            return;
          }
        }

        // Clicked empty canvas -> exit node edit mode
        setEditingShapeId(null);
        setSelectedAnchorIdx(null);
        setGhostPoint(null);
        setSelectedIds([]);
        setTool("select");
        return;
      }

      // Select tool (V)
      if (tool === "select") {
        const tol = 8 / viewportRef.current.zoom;
        let hit: VectorShape | null = null;
        for (let i = shapesRef.current.length - 1; i >= 0; i -= 1) {
          const s = shapesRef.current[i]!;
          if (hitTestShape(s, worldPt, tol)) {
            hit = s;
            break;
          }
        }

        if (hit) {
          let nextSel: string[];
          if (e.shiftKey) {
            nextSel = selectedSet.has(hit.id)
              ? selectedIds.filter((id) => id !== hit!.id)
              : [...selectedIds, hit.id];
          } else if (selectedSet.has(hit.id)) {
            nextSel = selectedIds;
          } else {
            nextSel = [hit.id];
          }
          setSelectedIds(nextSel);

          if (!hit.locked) {
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = {
              kind: "move",
              startWorld: worldPt,
              snapshot: shapesRef.current,
              moved: false,
            };
          }
        } else {
          if (!e.shiftKey) setSelectedIds([]);
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = {
            kind: "marquee",
            startWorld: worldPt,
            currentWorld: worldPt,
          };
          setMarqueeBounds({ x: worldPt.x, y: worldPt.y, w: 0, h: 0 });
        }
      }
    },
    [
      activeFillColor,
      activeStrokeColor,
      applyEraserAt,
      clientToWorld,
      commitShapes,
      commitTextEdit,
      editingShape,
      finishPenPath,
      ghostPoint,
      penDraft,
      selectedIds,
      selectedSet,
      spacePressed,
      textEdit,
      tool,
    ],
  );

  // Pointer Move on SVG stage
  const handleStagePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const worldPt = clientToWorld(e.clientX, e.clientY);

      if (tool === "eraser") {
        setEraserCursor(worldPt);
      } else if (eraserCursor) {
        setEraserCursor(null);
      }

      // Pen tool live rubber-band & handle drag
      if (tool === "pen" && penDraft) {
        if (penDraft.draggingHandle && penDraft.anchors.length > 0) {
          setPenDraft((prev) => {
            if (!prev || prev.anchors.length === 0) return prev;
            const idx = prev.anchors.length - 1;
            const last = prev.anchors[idx]!;
            const dx = worldPt.x - last.x;
            const dy = worldPt.y - last.y;
            if (Math.hypot(dx, dy) < 3 / viewportRef.current.zoom) {
              return { ...prev, cursor: worldPt };
            }
            const updated: VectorAnchor = {
              ...last,
              outX: worldPt.x,
              outY: worldPt.y,
              inX: last.x - dx,
              inY: last.y - dy,
              mode: "mirrored",
            };
            const anchors = prev.anchors.slice();
            anchors[idx] = updated;
            return { ...prev, anchors, cursor: worldPt };
          });
        } else {
          setPenDraft((prev) => (prev ? { ...prev, cursor: worldPt } : prev));
        }
        return;
      }

      const drag = dragRef.current;

      // Hover ghost dot in Node edit mode (when not dragging)
      if (!drag && tool === "node" && editingShape) {
        const tol = 10 / viewportRef.current.zoom;
        // Skip if hovering directly over an existing anchor
        const nearAnchor = editingShape.anchors.some(
          (a) => Math.hypot(a.x - worldPt.x, a.y - worldPt.y) <= tol,
        );
        if (nearAnchor) {
          setGhostPoint(null);
        } else {
          const nearest = findNearestPointOnPath(
            editingShape.anchors,
            editingShape.closed,
            worldPt.x,
            worldPt.y,
          );
          if (nearest && nearest.distance <= tol && nearest.t > 0.03 && nearest.t < 0.97) {
            setGhostPoint({
              shapeId: editingShape.id,
              segmentIndex: nearest.segmentIndex,
              t: nearest.t,
              x: nearest.x,
              y: nearest.y,
            });
          } else {
            setGhostPoint(null);
          }
        }
        return;
      }

      if (!drag) return;

      if (drag.kind === "pan") {
        setViewport((vp) => ({
          ...vp,
          x: drag.startVpX + (e.clientX - drag.startClientX),
          y: drag.startVpY + (e.clientY - drag.startClientY),
        }));
        return;
      }

      if (drag.kind === "erase") {
        if (applyEraserAt(worldPt)) {
          drag.changed = true;
        }
        return;
      }

      if (drag.kind === "move") {
        const dx = worldPt.x - drag.startWorld.x;
        const dy = worldPt.y - drag.startWorld.y;
        if (Math.hypot(dx, dy) > 1 / viewportRef.current.zoom) {
          drag.moved = true;
        }
        const next = drag.snapshot.map((s) =>
          selectedSet.has(s.id) && !s.locked ? translateShape(s, dx, dy) : s,
        );
        setShapes(next);
        return;
      }

      if (drag.kind === "resize") {
        const b = drag.initialBounds;
        const dx = worldPt.x - drag.startWorld.x;
        const dy = worldPt.y - drag.startWorld.y;
        if (Math.hypot(dx, dy) > 1 / viewportRef.current.zoom) {
          drag.moved = true;
        }
        const minSize = 12;
        let originX = b.x;
        let originY = b.y;
        let sx = 1;
        let sy = 1;

        if (drag.handle.includes("e")) {
          originX = b.x;
          sx = Math.max(minSize, b.w + dx) / Math.max(b.w, 1);
        } else if (drag.handle.includes("w")) {
          originX = b.x + b.w;
          sx = Math.max(minSize, b.w - dx) / Math.max(b.w, 1);
        }
        if (drag.handle.includes("s")) {
          originY = b.y;
          sy = Math.max(minSize, b.h + dy) / Math.max(b.h, 1);
        } else if (drag.handle.includes("n")) {
          originY = b.y + b.h;
          sy = Math.max(minSize, b.h - dy) / Math.max(b.h, 1);
        }

        if (e.shiftKey && drag.handle.length === 2) {
          const uniform = Math.max(sx, sy);
          sx = uniform;
          sy = uniform;
        }

        const next = drag.snapshot.map((s) =>
          selectedSet.has(s.id) && !s.locked ? scaleShape(s, originX, originY, sx, sy) : s,
        );
        setShapes(next);
        return;
      }

      if (drag.kind === "marquee") {
        drag.currentWorld = worldPt;
        setMarqueeBounds({
          x: Math.min(drag.startWorld.x, worldPt.x),
          y: Math.min(drag.startWorld.y, worldPt.y),
          w: Math.abs(worldPt.x - drag.startWorld.x),
          h: Math.abs(worldPt.y - drag.startWorld.y),
        });
        return;
      }

      if (drag.kind === "draw-primitive") {
        drag.currentWorld = worldPt;
        const x = Math.min(drag.startWorld.x, worldPt.x);
        const y = Math.min(drag.startWorld.y, worldPt.y);
        let w = Math.abs(worldPt.x - drag.startWorld.x);
        let h = Math.abs(worldPt.y - drag.startWorld.y);
        if (e.shiftKey && drag.tool !== "line") {
          const side = Math.max(w, h);
          w = side;
          h = side;
        }

        let anchors: VectorAnchor[] = [];
        let closed = true;
        if (drag.tool === "rect") anchors = createRectPath(x, y, w, h, 8);
        else if (drag.tool === "ellipse") anchors = createEllipsePath(x, y, w, h);
        else if (drag.tool === "polygon") anchors = createPolygonPath(x, y, w, h, 6);
        else if (drag.tool === "star") anchors = createStarPath(x, y, w, h, 5, 0.45);
        else if (drag.tool === "line") {
          anchors = createLinePath(drag.startWorld.x, drag.startWorld.y, worldPt.x, worldPt.y);
          closed = false;
        }

        setPreviewShape({
          id: "preview",
          type: "path",
          name: "预览",
          anchors,
          closed,
          fill: closed ? { type: "solid", color: activeFillColor, alpha: 1 } : { type: "none" },
          stroke: {
            color: activeStrokeColor,
            width: activeStrokeWidth > 0 ? activeStrokeWidth : 1.75,
            alpha: 1,
            lineCap: "round",
            lineJoin: "round",
          },
          opacity: 0.9,
          visible: true,
          locked: false,
        });
        return;
      }

      if (drag.kind === "freedraw") {
        const last = drag.points[drag.points.length - 1]!;
        if (Math.hypot(worldPt.x - last.x, worldPt.y - last.y) >= 2.5 / viewportRef.current.zoom) {
          drag.points.push(worldPt);
          const anchors = createFreedrawPath(drag.points, 2 / viewportRef.current.zoom);
          setPreviewShape({
            id: "preview",
            type: "path",
            name: "手绘路径",
            anchors,
            closed: false,
            fill: { type: "none" },
            stroke: {
              color: activeStrokeColor,
              width: activeStrokeWidth > 0 ? activeStrokeWidth : 2,
              alpha: 1,
              lineCap: "round",
              lineJoin: "round",
            },
            opacity: 1,
            visible: true,
            locked: false,
          });
        }
        return;
      }

      if (drag.kind === "move-anchor") {
        const dx = worldPt.x - drag.lastWorld.x;
        const dy = worldPt.y - drag.lastWorld.y;
        drag.lastWorld = worldPt;
        drag.moved = true;
        setShapes((curr) =>
          curr.map((s) =>
            s.id === drag.shapeId && s.type === "path"
              ? { ...s, anchors: moveAnchor(s.anchors, drag.anchorIndex, dx, dy) }
              : s,
          ),
        );
        return;
      }

      if (drag.kind === "move-handle") {
        drag.moved = true;
        setShapes((curr) =>
          curr.map((s) =>
            s.id === drag.shapeId && s.type === "path"
              ? { ...s, anchors: moveHandle(s.anchors, drag.anchorIndex, drag.which, worldPt.x, worldPt.y) }
              : s,
          ),
        );
      }
    },
    [
      activeFillColor,
      activeStrokeColor,
      activeStrokeWidth,
      applyEraserAt,
      clientToWorld,
      editingShape,
      eraserCursor,
      penDraft,
      selectedSet,
      tool,
    ],
  );

  // Pointer Up on SVG stage
  const handleStagePointerUp = useCallback(() => {
    if (tool === "pen" && penDraft?.draggingHandle) {
      setPenDraft((prev) => (prev ? { ...prev, draggingHandle: false } : null));
      return;
    }

    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;

    if (drag.kind === "move" || drag.kind === "resize" || drag.kind === "move-anchor" || drag.kind === "move-handle") {
      if (drag.moved) {
        commitShapes(shapesRef.current, drag.snapshot);
      }
      return;
    }

    if (drag.kind === "erase") {
      if (drag.changed) {
        commitShapes(shapesRef.current, drag.snapshot);
      }
      return;
    }

    if (drag.kind === "marquee") {
      const mb: VectorBounds = {
        x: Math.min(drag.startWorld.x, drag.currentWorld.x),
        y: Math.min(drag.startWorld.y, drag.currentWorld.y),
        w: Math.abs(drag.currentWorld.x - drag.startWorld.x),
        h: Math.abs(drag.currentWorld.y - drag.startWorld.y),
      };
      setMarqueeBounds(null);
      if (mb.w > 3 || mb.h > 3) {
        const hitIds = shapesRef.current
          .filter((s) => s.visible && rectIntersects(mb, getShapeBounds(s)))
          .map((s) => s.id);
        setSelectedIds(hitIds);
      }
      return;
    }

    if (drag.kind === "draw-primitive") {
      setPreviewShape(null);
      const dx = drag.currentWorld.x - drag.startWorld.x;
      const dy = drag.currentWorld.y - drag.startWorld.y;
      const dist = Math.hypot(dx, dy);
      const x = dist < 4 ? drag.startWorld.x - 60 : Math.min(drag.startWorld.x, drag.currentWorld.x);
      const y = dist < 4 ? drag.startWorld.y - 40 : Math.min(drag.startWorld.y, drag.currentWorld.y);
      const w = dist < 4 ? 120 : Math.abs(dx);
      const h = dist < 4 ? 80 : Math.abs(dy);

      let anchors: VectorAnchor[] = [];
      let closed = true;
      let name = "图形";
      if (drag.tool === "rect") {
        anchors = createRectPath(x, y, w, h, 8);
        name = "矩形";
      } else if (drag.tool === "ellipse") {
        anchors = createEllipsePath(x, y, w, h);
        name = "椭圆";
      } else if (drag.tool === "polygon") {
        anchors = createPolygonPath(x, y, w, h, 6);
        name = "六边形";
      } else if (drag.tool === "star") {
        anchors = createStarPath(x, y, w, h, 5, 0.45);
        name = "星形";
      } else if (drag.tool === "line") {
        anchors =
          dist < 4
            ? createLinePath(drag.startWorld.x, drag.startWorld.y, drag.startWorld.x + 120, drag.startWorld.y)
            : createLinePath(drag.startWorld.x, drag.startWorld.y, drag.currentWorld.x, drag.currentWorld.y);
        closed = false;
        name = "直线";
      }

      const created: VectorPathShape = {
        id: createVectorId("shape"),
        type: "path",
        name,
        anchors,
        closed,
        fill: closed ? { type: "solid", color: activeFillColor, alpha: 1 } : { type: "none" },
        stroke: {
          color: activeStrokeColor,
          width: activeStrokeWidth > 0 ? activeStrokeWidth : 1.75,
          alpha: 1,
          lineCap: "round",
          lineJoin: "round",
        },
        opacity: 1,
        visible: true,
        locked: false,
      };
      commitShapes([...shapesRef.current, created]);
      setSelectedIds([created.id]);
      setTool("select");
      return;
    }

    if (drag.kind === "freedraw") {
      setPreviewShape(null);
      if (drag.points.length >= 2) {
        const anchors = createFreedrawPath(drag.points, 2 / viewportRef.current.zoom);
        const created: VectorPathShape = {
          id: createVectorId("shape"),
          type: "path",
          name: "手绘路径",
          anchors,
          closed: false,
          fill: { type: "none" },
          stroke: {
            color: activeStrokeColor,
            width: activeStrokeWidth > 0 ? activeStrokeWidth : 2,
            alpha: 1,
            lineCap: "round",
            lineJoin: "round",
          },
          opacity: 1,
          visible: true,
          locked: false,
        };
        commitShapes([...shapesRef.current, created]);
        setSelectedIds([created.id]);
      }
    }
  }, [activeFillColor, activeStrokeColor, activeStrokeWidth, commitShapes, penDraft, tool]);

  // Double-click on stage: enter node edit mode on any path shape, or inline edit text!
  const handleStageDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (readOnlyRef.current) return;
      const worldPt = clientToWorld(e.clientX, e.clientY);
      const tol = 8 / viewportRef.current.zoom;
      for (let i = shapesRef.current.length - 1; i >= 0; i -= 1) {
        const s = shapesRef.current[i]!;
        if (!hitTestShape(s, worldPt, tol)) continue;
        if (s.type === "text") {
          setTextEdit({
            shapeId: s.id,
            value: s.text,
            bounds: { x: s.x, y: s.y, w: s.w, h: s.h },
            fontSize: s.fontSize,
            color: s.color,
            align: s.align ?? "left",
          });
          return;
        }
        // Double-click ANY path shape -> enter node edit mode!
        setTool("node");
        setEditingShapeId(s.id);
        setSelectedIds([s.id]);
        setSelectedAnchorIdx(null);
        return;
      }
    },
    [clientToWorld],
  );

  // Start dragging a resize handle
  const handleResizePointerDown = useCallback(
    (handle: ResizeHandleId, e: ReactPointerEvent<SVGRectElement>) => {
      e.stopPropagation();
      if (readOnlyRef.current || !selectionBounds) return;
      stageRef.current?.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: "resize",
        handle,
        startWorld: clientToWorld(e.clientX, e.clientY),
        initialBounds: selectionBounds,
        snapshot: shapesRef.current,
        moved: false,
      };
    },
    [clientToWorld, selectionBounds],
  );

  // Start dragging an anchor in node edit mode
  const handleAnchorPointerDown = useCallback(
    (shapeId: string, anchorIndex: number, e: ReactPointerEvent<SVGElement>) => {
      e.stopPropagation();
      if (readOnlyRef.current) return;
      setSelectedAnchorIdx(anchorIndex);
      stageRef.current?.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: "move-anchor",
        shapeId,
        anchorIndex,
        lastWorld: clientToWorld(e.clientX, e.clientY),
        snapshot: shapesRef.current,
        moved: false,
      };
    },
    [clientToWorld],
  );

  // Double-click an anchor to toggle corner <-> smooth (mirrored)
  const handleAnchorDoubleClick = useCallback(
    (shapeId: string, anchorIndex: number, e: React.MouseEvent<SVGElement>) => {
      e.stopPropagation();
      if (readOnlyRef.current) return;
      const next = shapesRef.current.map((s) =>
        s.id === shapeId && s.type === "path"
          ? { ...s, anchors: toggleAnchorMode(s.anchors, anchorIndex) }
          : s,
      );
      commitShapes(next);
    },
    [commitShapes],
  );

  // Start dragging an in/out Bézier handle
  const handleControlPointerDown = useCallback(
    (shapeId: string, anchorIndex: number, which: "in" | "out", e: ReactPointerEvent<SVGCircleElement>) => {
      e.stopPropagation();
      if (readOnlyRef.current) return;
      setSelectedAnchorIdx(anchorIndex);
      stageRef.current?.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: "move-handle",
        shapeId,
        anchorIndex,
        which,
        snapshot: shapesRef.current,
        moved: false,
      };
    },
    [],
  );

  // Determine current primary selected shape for property bar
  const primaryShape = selectedShapes[0] ?? null;
  const primaryPath = selectedPathShapes[0] ?? null;

  const primaryFillType: VectorPaint["type"] = primaryPath ? primaryPath.fill.type : "solid";
  const primaryFillColor =
    primaryPath?.fill.type === "solid"
      ? primaryPath.fill.color
      : primaryPath?.fill.type === "linear"
        ? (primaryPath.fill.stops[0]?.color ?? "#dbeafe")
        : primaryShape?.type === "text"
          ? primaryShape.color
          : activeFillColor;
  const primaryGradEndColor =
    primaryPath?.fill.type === "linear"
      ? (primaryPath.fill.stops[1]?.color ?? "#ede9fe")
      : "#e0e7ff";
  const primaryOpacity = primaryShape ? primaryShape.opacity : 1;
  const primaryStrokeColor = primaryPath ? primaryPath.stroke.color : activeStrokeColor;
  const primaryStrokeWidth = primaryPath ? primaryPath.stroke.width : activeStrokeWidth;
  const primaryDashed = Boolean(primaryPath?.stroke.dash && primaryPath.stroke.dash.length > 0);
  const primaryEndArrow = Boolean(primaryPath?.stroke.endArrow);

  const stageCursorClass =
    spacePressed || tool === "hand"
      ? dragRef.current?.kind === "pan"
        ? "vb-canvas-stage--hand-panning"
        : "vb-canvas-stage--hand"
      : tool === "text"
        ? "vb-canvas-stage--text"
        : tool === "select" || tool === "node"
          ? "vb-canvas-stage--default"
          : "vb-canvas-stage--crosshair";

  const handleSize = 7 / viewport.zoom;
  const anchorSize = 7.5 / viewport.zoom;
  const handleDotR = 4.2 / viewport.zoom;

  // Render gradient / arrow defs for active SVG
  const svgDefs = useMemo(() => {
    const grads: ReactNode[] = [];
    const arrowColors = new Set<string>();
    const allPaths = [...shapes, ...(previewShape ? [previewShape] : [])];

    for (const s of allPaths) {
      if (s.type !== "path") continue;
      if (s.fill.type === "linear") {
        const coords = linearGradientCoords(s.fill.angle);
        grads.push(
          <linearGradient key={`grad-${s.id}`} id={`vb-grad-${s.id}`} {...coords}>
            {s.fill.stops.map((st, idx) => (
              <stop key={idx} offset={`${st.offset * 100}%`} stopColor={st.color} stopOpacity={st.alpha} />
            ))}
          </linearGradient>,
        );
      }
      if (s.stroke.endArrow || s.stroke.startArrow) {
        arrowColors.add(s.stroke.color);
      }
    }

    const markers: ReactNode[] = [];
    for (const color of arrowColors) {
      const safeId = color.replace(/[^a-zA-Z0-9]/g, "");
      markers.push(
        <marker
          key={`arr-end-${safeId}`}
          id={`vb-arrow-end-${safeId}`}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill={color} />
        </marker>,
      );
      markers.push(
        <marker
          key={`arr-start-${safeId}`}
          id={`vb-arrow-start-${safeId}`}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill={color} />
        </marker>,
      );
    }

    return (
      <defs>
        {grads}
        {markers}
      </defs>
    );
  }, [shapes, previewShape]);

  // Dot grid spacing scaled cleanly
  const gridSpacing = 24 * viewport.zoom;
  const gridOffsetX = ((viewport.x % gridSpacing) + gridSpacing) % gridSpacing;
  const gridOffsetY = ((viewport.y % gridSpacing) + gridSpacing) % gridSpacing;

  const renderShapeNode = (shape: VectorShape) => {
    if (!shape.visible) return null;
    if (shape.type === "text") {
      if (textEdit?.shapeId === shape.id) return null;
      const anchor =
        shape.align === "center" ? "middle" : shape.align === "right" ? "end" : "start";
      const tx =
        shape.align === "center"
          ? shape.x + shape.w / 2
          : shape.align === "right"
            ? shape.x + shape.w
            : shape.x;
      return (
        <text
          key={shape.id}
          x={tx}
          y={shape.y + shape.fontSize}
          fontSize={shape.fontSize}
          fontWeight={shape.fontWeight ?? 450}
          fill={shape.color}
          textAnchor={anchor}
          opacity={shape.opacity}
          style={{ pointerEvents: "none", userSelect: "none" }}
        >
          {shape.text}
        </text>
      );
    }

    const d = anchorsToSvgD(shape.anchors, shape.closed);
    if (!d) return null;

    const fillAttr =
      shape.fill.type === "none"
        ? "none"
        : shape.fill.type === "solid"
          ? shape.fill.color
          : `url(#vb-grad-${shape.id})`;
    const fillOpacity = shape.fill.type === "solid" ? shape.fill.alpha : 1;
    const hasStroke = shape.stroke.width > 0 && shape.stroke.alpha > 0;
    const safeStrokeId = shape.stroke.color.replace(/[^a-zA-Z0-9]/g, "");

    const textBounds = shape.text ? getPathBounds(shape.anchors, shape.closed) : null;

    return (
      <g key={shape.id} opacity={shape.opacity}>
        <path
          d={d}
          fill={fillAttr}
          fillOpacity={fillOpacity}
          stroke={hasStroke ? shape.stroke.color : "none"}
          strokeWidth={hasStroke ? shape.stroke.width : 0}
          strokeOpacity={hasStroke ? shape.stroke.alpha : 0}
          strokeDasharray={shape.stroke.dash?.join(" ")}
          strokeLinecap={shape.stroke.lineCap ?? "round"}
          strokeLinejoin={shape.stroke.lineJoin ?? "round"}
          markerStart={hasStroke && shape.stroke.startArrow ? `url(#vb-arrow-start-${safeStrokeId})` : undefined}
          markerEnd={hasStroke && shape.stroke.endArrow ? `url(#vb-arrow-end-${safeStrokeId})` : undefined}
        />
        {shape.text && textBounds && textEdit?.shapeId !== shape.id ? (
          <text
            x={textBounds.x + textBounds.w / 2}
            y={textBounds.y + textBounds.h / 2}
            fontSize={shape.fontSize ?? 13.5}
            fontWeight={500}
            fill={shape.textColor ?? "#18181b"}
            textAnchor="middle"
            dominantBaseline="central"
            style={{ pointerEvents: "none", userSelect: "none" }}
          >
            {shape.text}
          </text>
        ) : null}
      </g>
    );
  };

  return (
    <div className="vb-root">
      {/* Hidden SVG file input for Import SVG */}
      <input
        ref={svgInputRef}
        type="file"
        accept=".svg,image/svg+xml"
        hidden
        onChange={(e) => void handleImportSvgFile(e)}
      />

      {/* EditorShell unified top toolbar slot */}
      <EditorShellToolbar>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="vb-icon-btn"
            onClick={() => zoomAroundCenter(1 / 1.2)}
            title="缩小"
          >
            <ZoomOut size={14} strokeWidth={1.7} />
          </button>
          <button
            type="button"
            className="vb-icon-btn vb-num-pill"
            onClick={resetZoom}
            title="重置缩放到 100%"
          >
            {Math.round(viewport.zoom * 100)}%
          </button>
          <button
            type="button"
            className="vb-icon-btn"
            onClick={() => zoomAroundCenter(1.2)}
            title="放大"
          >
            <ZoomIn size={14} strokeWidth={1.7} />
          </button>
          <button
            type="button"
            className="vb-icon-btn"
            onClick={fitCanvas}
            title="适应画布"
          >
            <Maximize2 size={13.5} strokeWidth={1.7} />
            <span>适应画布</span>
          </button>

          <span className="vb-prop-sep" />

          <button
            type="button"
            className={`vb-icon-btn ${showGrid ? "vb-icon-btn--active" : ""}`}
            onClick={() => setShowGrid((g) => !g)}
            title="显示/隐藏点阵网格"
          >
            <Grid3x3 size={14} strokeWidth={1.7} />
            <span>网格</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          {!readOnly ? (
            <button
              type="button"
              className="vb-icon-btn"
              onClick={() => svgInputRef.current?.click()}
              title="导入 SVG 为可编辑矢量路径"
            >
              <Upload size={13.5} strokeWidth={1.7} />
              <span>导入 SVG</span>
            </button>
          ) : null}
          <button
            type="button"
            className="vb-icon-btn"
            onClick={handleExportSvg}
            title="导出为无损 SVG"
          >
            <Download size={13.5} strokeWidth={1.7} />
            <span>导出 SVG</span>
          </button>
          <button
            type="button"
            className="vb-icon-btn"
            onClick={handleExportPng}
            title="导出为高清 PNG"
          >
            <ImageDown size={13.5} strokeWidth={1.7} />
            <span>导出 PNG</span>
          </button>
        </div>
      </EditorShellToolbar>

      {/* Left floating Component Library Drawer */}
      <VectorComponentsDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onInsert={handleInsertComponent}
      />

      {/* Contextual Floating Property Bar (when 1+ shapes selected) */}
      {!readOnly && selectedShapes.length > 0 && tool !== "pen" ? (
        <div className="vb-propbar" onPointerDown={(e) => e.stopPropagation()}>
          {/* Fill controls */}
          {primaryPath ? (
            <div className="vb-prop-group">
              <span className="vb-prop-label">填充</span>
              <button
                type="button"
                className={`vb-seg-btn ${primaryFillType === "none" ? "vb-seg-btn--active" : ""}`}
                onClick={() =>
                  updateSelectedShapes((s) =>
                    s.type === "path" ? { ...s, fill: { type: "none" } } : s,
                  )
                }
              >
                无
              </button>
              <button
                type="button"
                className={`vb-seg-btn ${primaryFillType === "solid" ? "vb-seg-btn--active" : ""}`}
                onClick={() =>
                  updateSelectedShapes((s) =>
                    s.type === "path"
                      ? { ...s, fill: { type: "solid", color: primaryFillColor, alpha: 1 } }
                      : s,
                  )
                }
              >
                纯色
              </button>
              <button
                type="button"
                className={`vb-seg-btn ${primaryFillType === "linear" ? "vb-seg-btn--active" : ""}`}
                onClick={() =>
                  updateSelectedShapes((s) =>
                    s.type === "path"
                      ? {
                          ...s,
                          fill: {
                            type: "linear",
                            angle: 135,
                            stops: [
                              { offset: 0, color: primaryFillColor, alpha: 1 },
                              { offset: 1, color: primaryGradEndColor, alpha: 1 },
                            ],
                          },
                        }
                      : s,
                  )
                }
              >
                渐变
              </button>

              {CURATED_SWATCHES.slice(0, 6).map((sw) => (
                <button
                  key={sw}
                  type="button"
                  className={`vb-swatch ${primaryFillType === "solid" && primaryFillColor.toLowerCase() === sw ? "vb-swatch--active" : ""}`}
                  style={{ background: sw }}
                  title={sw}
                  onClick={() => {
                    setActiveFillColor(sw);
                    updateSelectedShapes((s) =>
                      s.type === "path"
                        ? { ...s, fill: { type: "solid", color: sw, alpha: 1 } }
                        : { ...s, color: sw },
                    );
                  }}
                />
              ))}

              <input
                type="color"
                className="vb-color-input"
                value={primaryFillColor.startsWith("#") && primaryFillColor.length === 7 ? primaryFillColor : "#ffffff"}
                title="自定义填充色"
                onChange={(e) => {
                  const color = e.target.value;
                  setActiveFillColor(color);
                  updateSelectedShapes((s) => {
                    if (s.type !== "path") return { ...s, color };
                    if (s.fill.type === "linear") {
                      return {
                        ...s,
                        fill: {
                          ...s.fill,
                          stops: [
                            { offset: 0, color, alpha: 1 },
                            s.fill.stops[1] ?? { offset: 1, color: primaryGradEndColor, alpha: 1 },
                          ],
                        },
                      };
                    }
                    return { ...s, fill: { type: "solid", color, alpha: 1 } };
                  });
                }}
              />

              {primaryFillType === "linear" ? (
                <input
                  type="color"
                  className="vb-color-input"
                  value={primaryGradEndColor.startsWith("#") && primaryGradEndColor.length === 7 ? primaryGradEndColor : "#e0e7ff"}
                  title="渐变终点色"
                  onChange={(e) => {
                    const color = e.target.value;
                    updateSelectedShapes((s) => {
                      if (s.type !== "path" || s.fill.type !== "linear") return s;
                      return {
                        ...s,
                        fill: {
                          ...s.fill,
                          stops: [
                            s.fill.stops[0] ?? { offset: 0, color: primaryFillColor, alpha: 1 },
                            { offset: 1, color, alpha: 1 },
                          ],
                        },
                      };
                    });
                  }}
                />
              ) : null}

              <input
                type="range"
                className="vb-range"
                min={0.1}
                max={1}
                step={0.05}
                value={primaryOpacity}
                title={`不透明度 ${Math.round(primaryOpacity * 100)}%`}
                onChange={(e) => {
                  const op = parseFloat(e.target.value);
                  updateSelectedShapes((s) => ({ ...s, opacity: op }));
                }}
              />
            </div>
          ) : primaryShape?.type === "text" ? (
            <div className="vb-prop-group">
              <span className="vb-prop-label">文字</span>
              <input
                type="color"
                className="vb-color-input"
                value={primaryShape.color.startsWith("#") && primaryShape.color.length === 7 ? primaryShape.color : "#18181b"}
                onChange={(e) => {
                  const color = e.target.value;
                  updateSelectedShapes((s) => (s.type === "text" ? { ...s, color } : s));
                }}
              />
              <button
                type="button"
                className="vb-icon-btn"
                onClick={() =>
                  updateSelectedShapes((s) =>
                    s.type === "text" ? { ...s, fontSize: Math.max(10, s.fontSize - 2) } : s,
                  )
                }
              >
                A-
              </button>
              <span className="vb-num-pill">{primaryShape.fontSize}</span>
              <button
                type="button"
                className="vb-icon-btn"
                onClick={() =>
                  updateSelectedShapes((s) =>
                    s.type === "text" ? { ...s, fontSize: Math.min(72, s.fontSize + 2) } : s,
                  )
                }
              >
                A+
              </button>
            </div>
          ) : null}

          {/* Stroke controls */}
          {primaryPath ? (
            <>
              <span className="vb-prop-sep" />
              <div className="vb-prop-group">
                <span className="vb-prop-label">描边</span>
                <input
                  type="color"
                  className="vb-color-input"
                  value={primaryStrokeColor.startsWith("#") && primaryStrokeColor.length === 7 ? primaryStrokeColor : "#18181b"}
                  title="描边颜色"
                  onChange={(e) => {
                    const color = e.target.value;
                    setActiveStrokeColor(color);
                    updateSelectedShapes((s) =>
                      s.type === "path" ? { ...s, stroke: { ...s.stroke, color, alpha: 1 } } : s,
                    );
                  }}
                />
                {STROKE_WIDTHS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    className={`vb-seg-btn ${Math.abs(primaryStrokeWidth - w) < 0.4 ? "vb-seg-btn--active" : ""}`}
                    onClick={() => {
                      setActiveStrokeWidth(w);
                      updateSelectedShapes((s) =>
                        s.type === "path"
                          ? { ...s, stroke: { ...s.stroke, width: w, alpha: w > 0 ? 1 : 0 } }
                          : s,
                      );
                    }}
                    title={w === 0 ? "无描边" : `描边宽度 ${w}px`}
                  >
                    {w === 0 ? "无" : w}
                  </button>
                ))}
                <button
                  type="button"
                  className={`vb-icon-btn ${primaryDashed ? "vb-icon-btn--active" : ""}`}
                  onClick={() =>
                    updateSelectedShapes((s) =>
                      s.type === "path"
                        ? { ...s, stroke: { ...s.stroke, dash: primaryDashed ? undefined : [7, 5] } }
                        : s,
                    )
                  }
                  title="虚线描边"
                >
                  虚线
                </button>
                <button
                  type="button"
                  className={`vb-icon-btn ${primaryEndArrow ? "vb-icon-btn--active" : ""}`}
                  onClick={() =>
                    updateSelectedShapes((s) =>
                      s.type === "path"
                        ? { ...s, stroke: { ...s.stroke, endArrow: !primaryEndArrow } }
                        : s,
                    )
                  }
                  title="末端箭头"
                >
                  <MoveRight size={13.5} strokeWidth={1.7} />
                </button>
              </div>
            </>
          ) : null}

          {/* Boolean operations when 2+ closed paths selected */}
          {selectedClosedPaths.length >= 2 ? (
            <>
              <span className="vb-prop-sep" />
              <div className="vb-prop-group">
                <span className="vb-prop-label">布尔</span>
                <button type="button" className="vb-seg-btn" onClick={() => handleBooleanOp("union")}>
                  合并
                </button>
                <button type="button" className="vb-seg-btn" onClick={() => handleBooleanOp("subtract")}>
                  减去
                </button>
                <button type="button" className="vb-seg-btn" onClick={() => handleBooleanOp("intersect")}>
                  交集
                </button>
                <button type="button" className="vb-seg-btn" onClick={() => handleBooleanOp("exclude")}>
                  差集
                </button>
              </div>
            </>
          ) : null}

          {/* Align controls when 2+ shapes selected */}
          {selectedShapes.length >= 2 ? (
            <>
              <span className="vb-prop-sep" />
              <div className="vb-prop-group">
                <button type="button" className="vb-icon-btn" onClick={() => handleAlign("left")} title="左对齐">
                  <AlignLeft size={13.5} strokeWidth={1.7} />
                </button>
                <button type="button" className="vb-icon-btn" onClick={() => handleAlign("centerX")} title="水平居中">
                  <AlignCenterHorizontal size={13.5} strokeWidth={1.7} />
                </button>
                <button type="button" className="vb-icon-btn" onClick={() => handleAlign("right")} title="右对齐">
                  <AlignRight size={13.5} strokeWidth={1.7} />
                </button>
                <button type="button" className="vb-icon-btn" onClick={() => handleAlign("top")} title="顶对齐">
                  <AlignStartVertical size={13.5} strokeWidth={1.7} />
                </button>
                <button type="button" className="vb-icon-btn" onClick={() => handleAlign("bottom")} title="底对齐">
                  <AlignEndVertical size={13.5} strokeWidth={1.7} />
                </button>
              </div>
            </>
          ) : null}

          {/* Transform & Layer actions */}
          <span className="vb-prop-sep" />
          <div className="vb-prop-group">
            {primaryPath ? (
              <>
                <button type="button" className="vb-icon-btn" onClick={() => handleFlip("x")} title="水平翻转">
                  <FlipHorizontal2 size={13.5} strokeWidth={1.7} />
                </button>
                <button type="button" className="vb-icon-btn" onClick={() => handleFlip("y")} title="垂直翻转">
                  <FlipVertical2 size={13.5} strokeWidth={1.7} />
                </button>
              </>
            ) : null}
            <button type="button" className="vb-icon-btn" onClick={handleBringToFront} title="置于顶层">
              <ArrowUpToLine size={13.5} strokeWidth={1.7} />
            </button>
            <button type="button" className="vb-icon-btn" onClick={handleSendToBack} title="置于底层">
              <ArrowDownToLine size={13.5} strokeWidth={1.7} />
            </button>
            <button type="button" className="vb-icon-btn" onClick={handleDuplicateSelected} title="复制 (⌘D)">
              <Copy size={13.5} strokeWidth={1.7} />
            </button>
            <button
              type="button"
              className="vb-icon-btn vb-icon-btn--danger"
              onClick={handleDeleteSelected}
              title="删除 (Delete)"
            >
              <Trash2 size={13.5} strokeWidth={1.7} />
            </button>
          </div>
        </div>
      ) : null}

      {/* Infinite SVG Canvas Stage */}
      <div
        ref={stageRef}
        className={`vb-canvas-stage ${stageCursorClass}`}
        style={
          showGrid
            ? {
                backgroundImage: "radial-gradient(circle, var(--edge-strong) 1px, transparent 1px)",
                backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
                backgroundPosition: `${gridOffsetX}px ${gridOffsetY}px`,
              }
            : undefined
        }
        onWheel={handleWheel}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onDoubleClick={handleStageDoubleClick}
      >
        <svg className="vb-svg">
          {svgDefs}
          <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`}>
            {/* Committed shapes */}
            {shapes.map(renderShapeNode)}

            {/* Live primitive / freedraw preview */}
            {previewShape ? renderShapeNode(previewShape) : null}

            {/* Live Pen tool draft */}
            {penDraft && penDraft.anchors.length > 0 ? (
              <g>
                <path
                  d={anchorsToSvgD(penDraft.anchors, false)}
                  fill="none"
                  stroke={activeStrokeColor}
                  strokeWidth={activeStrokeWidth > 0 ? activeStrokeWidth : 1.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {penDraft.cursor ? (
                  <line
                    x1={penDraft.anchors[penDraft.anchors.length - 1]!.x}
                    y1={penDraft.anchors[penDraft.anchors.length - 1]!.y}
                    x2={penDraft.cursor.x}
                    y2={penDraft.cursor.y}
                    className="vb-handle-line"
                    strokeDasharray={`${4 / viewport.zoom} ${3 / viewport.zoom}`}
                  />
                ) : null}
                {penDraft.anchors.map((a, idx) => (
                  <g key={a.id}>
                    {a.inX !== undefined && a.inY !== undefined ? (
                      <>
                        <line x1={a.x} y1={a.y} x2={a.inX} y2={a.inY} className="vb-handle-line" />
                        <circle cx={a.inX} cy={a.inY} r={handleDotR} className="vb-handle-dot" />
                      </>
                    ) : null}
                    {a.outX !== undefined && a.outY !== undefined ? (
                      <>
                        <line x1={a.x} y1={a.y} x2={a.outX} y2={a.outY} className="vb-handle-line" />
                        <circle cx={a.outX} cy={a.outY} r={handleDotR} className="vb-handle-dot" />
                      </>
                    ) : null}
                    <circle
                      cx={a.x}
                      cy={a.y}
                      r={anchorSize * 0.55}
                      className={`vb-anchor-node ${idx === 0 && penDraft.anchors.length >= 2 ? "vb-anchor-node--selected" : ""}`}
                    />
                  </g>
                ))}
              </g>
            ) : null}

            {/* Selection bounding box + 8 resize handles (in select mode) */}
            {tool === "select" && selectionBounds && !readOnly ? (
              <g>
                <rect
                  x={selectionBounds.x}
                  y={selectionBounds.y}
                  width={Math.max(1, selectionBounds.w)}
                  height={Math.max(1, selectionBounds.h)}
                  strokeWidth={1.25}
                  className="vb-selection-rect"
                  style={{ pointerEvents: "none" }}
                />
                {(
                  [
                    ["nw", selectionBounds.x, selectionBounds.y, "nwse-resize"],
                    ["n", selectionBounds.x + selectionBounds.w / 2, selectionBounds.y, "ns-resize"],
                    ["ne", selectionBounds.x + selectionBounds.w, selectionBounds.y, "nesw-resize"],
                    ["e", selectionBounds.x + selectionBounds.w, selectionBounds.y + selectionBounds.h / 2, "ew-resize"],
                    ["se", selectionBounds.x + selectionBounds.w, selectionBounds.y + selectionBounds.h, "nwse-resize"],
                    ["s", selectionBounds.x + selectionBounds.w / 2, selectionBounds.y + selectionBounds.h, "ns-resize"],
                    ["sw", selectionBounds.x, selectionBounds.y + selectionBounds.h, "nesw-resize"],
                    ["w", selectionBounds.x, selectionBounds.y + selectionBounds.h / 2, "ew-resize"],
                  ] as Array<[ResizeHandleId, number, number, string]>
                ).map(([id, hx, hy, cursor]) => (
                  <rect
                    key={id}
                    x={hx - handleSize / 2}
                    y={hy - handleSize / 2}
                    width={handleSize}
                    height={handleSize}
                    rx={1.5 / viewport.zoom}
                    className="vb-resize-handle"
                    style={{ cursor }}
                    onPointerDown={(e) => handleResizePointerDown(id, e)}
                  />
                ))}
              </g>
            ) : null}

            {/* Node Edit Overlay: path outline, ghost insert dot, anchors, and Bézier handles */}
            {tool === "node" && editingShape && !readOnly ? (
              <g>
                <path
                  d={anchorsToSvgD(editingShape.anchors, editingShape.closed)}
                  fill="none"
                  stroke="#2563eb"
                  strokeWidth={1.4}
                  vectorEffect="non-scaling-stroke"
                  style={{ pointerEvents: "none" }}
                />

                {/* Ghost insert preview dot */}
                {ghostPoint && ghostPoint.shapeId === editingShape.id ? (
                  <circle
                    cx={ghostPoint.x}
                    cy={ghostPoint.y}
                    r={anchorSize * 0.6}
                    className="vb-ghost-dot"
                  />
                ) : null}

                {/* Bézier handle arms & control points */}
                {editingShape.anchors.map((a, idx) => (
                  <g key={`h-${a.id}`}>
                    {a.inX !== undefined && a.inY !== undefined ? (
                      <>
                        <line x1={a.x} y1={a.y} x2={a.inX} y2={a.inY} className="vb-handle-line" />
                        <circle
                          cx={a.inX}
                          cy={a.inY}
                          r={handleDotR}
                          className="vb-handle-dot"
                          onPointerDown={(e) => handleControlPointerDown(editingShape.id, idx, "in", e)}
                        />
                      </>
                    ) : null}
                    {a.outX !== undefined && a.outY !== undefined ? (
                      <>
                        <line x1={a.x} y1={a.y} x2={a.outX} y2={a.outY} className="vb-handle-line" />
                        <circle
                          cx={a.outX}
                          cy={a.outY}
                          r={handleDotR}
                          className="vb-handle-dot"
                          onPointerDown={(e) => handleControlPointerDown(editingShape.id, idx, "out", e)}
                        />
                      </>
                    ) : null}
                  </g>
                ))}

                {/* Anchor points (square for corner, circle for smooth) */}
                {editingShape.anchors.map((a, idx) => {
                  const isSel = selectedAnchorIdx === idx;
                  const cls = `vb-anchor-node ${isSel ? "vb-anchor-node--selected" : ""}`;
                  if (a.mode === "corner") {
                    return (
                      <rect
                        key={a.id}
                        x={a.x - anchorSize / 2}
                        y={a.y - anchorSize / 2}
                        width={anchorSize}
                        height={anchorSize}
                        className={cls}
                        onPointerDown={(e) => handleAnchorPointerDown(editingShape.id, idx, e)}
                        onDoubleClick={(e) => handleAnchorDoubleClick(editingShape.id, idx, e)}
                      />
                    );
                  }
                  return (
                    <circle
                      key={a.id}
                      cx={a.x}
                      cy={a.y}
                      r={anchorSize * 0.55}
                      className={cls}
                      onPointerDown={(e) => handleAnchorPointerDown(editingShape.id, idx, e)}
                      onDoubleClick={(e) => handleAnchorDoubleClick(editingShape.id, idx, e)}
                    />
                  );
                })}
              </g>
            ) : null}

            {/* Marquee selection rect */}
            {marqueeBounds ? (
              <rect
                x={marqueeBounds.x}
                y={marqueeBounds.y}
                width={marqueeBounds.w}
                height={marqueeBounds.h}
                className="vb-marquee"
              />
            ) : null}

            {/* Eraser ring indicator */}
            {tool === "eraser" && eraserCursor ? (
              <circle
                cx={eraserCursor.x}
                cy={eraserCursor.y}
                r={ERASER_RADIUS_SCREEN / viewport.zoom}
                className="vb-eraser-ring"
              />
            ) : null}
          </g>
        </svg>

        {/* Inline text editor overlay */}
        {textEdit ? (() => {
          const pos = worldToStage(textEdit.bounds.x, textEdit.bounds.y);
          return (
            <textarea
              autoFocus
              className="vb-text-editor"
              value={textEdit.value}
              placeholder="输入文本…"
              style={{
                left: pos.x,
                top: pos.y,
                minWidth: Math.max(120, textEdit.bounds.w * viewport.zoom),
                minHeight: Math.max(32, textEdit.bounds.h * viewport.zoom),
                fontSize: Math.max(12, textEdit.fontSize * viewport.zoom),
                textAlign: textEdit.align,
              }}
              onChange={(e) => setTextEdit((prev) => (prev ? { ...prev, value: e.target.value } : null))}
              onBlur={commitTextEdit}
              onKeyDown={(e) => {
                if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
                  e.preventDefault();
                  commitTextEdit();
                }
              }}
              onPointerDown={(e) => e.stopPropagation()}
            />
          );
        })() : null}
      </div>

      {/* Contextual sub-mode pill above bottom dock */}
      {!readOnly && tool === "eraser" ? (
        <div className="vb-subbar" onPointerDown={(e) => e.stopPropagation()}>
          <span className="vb-prop-label">橡皮模式</span>
          <button
            type="button"
            className={`vb-seg-btn ${eraserMode === "slice" ? "vb-seg-btn--active" : ""}`}
            onClick={() => setEraserMode("slice")}
          >
            路径擦断
          </button>
          <button
            type="button"
            className={`vb-seg-btn ${eraserMode === "whole" ? "vb-seg-btn--active" : ""}`}
            onClick={() => setEraserMode("whole")}
          >
            整块擦除
          </button>
        </div>
      ) : null}

      {!readOnly && tool === "bucket" ? (
        <div className="vb-subbar" onPointerDown={(e) => e.stopPropagation()}>
          <span className="vb-prop-label">油漆桶颜色</span>
          {CURATED_SWATCHES.slice(0, 7).map((sw) => (
            <button
              key={sw}
              type="button"
              className={`vb-swatch ${activeFillColor.toLowerCase() === sw ? "vb-swatch--active" : ""}`}
              style={{ background: sw }}
              onClick={() => setActiveFillColor(sw)}
            />
          ))}
          <input
            type="color"
            className="vb-color-input"
            value={activeFillColor}
            onChange={(e) => setActiveFillColor(e.target.value)}
          />
        </div>
      ) : null}

      {!readOnly && tool === "node" ? (
        <div className="vb-subbar">
          <span>锚点模式：点击边线插入锚点 · 拖拽手柄调曲率 · 双击锚点切平滑/尖角 · Delete 删除锚点</span>
        </div>
      ) : null}

      {!readOnly && tool === "pen" ? (
        <div className="vb-subbar" onPointerDown={(e) => e.stopPropagation()}>
          <span>钢笔：点击放尖角 · 拖拽拉平滑手柄 · 点起点闭合 · Enter 结束</span>
          {penDraft && penDraft.anchors.length >= 2 ? (
            <button type="button" className="vb-seg-btn vb-seg-btn--active" onClick={() => finishPenPath(false)}>
              完成路径
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Floating Bottom Tool Capsule */}
      {!readOnly ? (
        <div className="vb-dock" role="toolbar" aria-label="矢量工具栏" onPointerDown={(e) => e.stopPropagation()}>
          {TOOL_DEFS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`vb-tool-btn ${tool === t.id ? "vb-tool-btn--active" : ""}`}
              title={t.shortcut ? `${t.label} (${t.shortcut})` : t.label}
              aria-label={t.label}
              onClick={() => {
                if (penDraft && t.id !== "pen") finishPenPath(false);
                setTool(t.id);
                if (t.id === "node" && selectedPathShapes.length > 0) {
                  setEditingShapeId(selectedPathShapes[0]!.id);
                } else if (t.id !== "node") {
                  setEditingShapeId(null);
                  setSelectedAnchorIdx(null);
                  setGhostPoint(null);
                }
              }}
            >
              {t.icon}
              {t.shortcut ? <span className="vb-tool-kbd">{t.shortcut}</span> : null}
            </button>
          ))}

          <span className="vb-dock-sep" />

          <button
            type="button"
            className={`vb-tool-btn vb-tool-btn--pill ${drawerOpen ? "vb-tool-btn--active" : ""}`}
            onClick={() => setDrawerOpen((o) => !o)}
            title="打开/关闭预设矢量组件库"
          >
            <LayoutGrid size={14.5} strokeWidth={1.7} />
            <span>组件库</span>
          </button>
        </div>
      ) : null}

      {toast ? <div className="vb-toast">{toast}</div> : null}
    </div>
  );
}
