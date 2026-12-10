import {
  anchorsToSvgD,
  createDiamondPath,
  createEllipsePath,
  createLinePath,
  createPolygonPath,
  createRectPath,
  createStarPath,
  createVectorId,
  getPathBounds,
  type VectorAnchor,
  type VectorPaint,
  type VectorPathShape,
  type VectorShape,
  type VectorStroke,
} from "@3pace/canvas-core";
import { X } from "lucide-react";
import { useMemo, useState } from "react";

export type ComponentCategoryId = "flow" | "product" | "shapes";

export interface VectorComponentTemplate {
  id: string;
  category: ComponentCategoryId;
  label: string;
  create: (cx: number, cy: number) => VectorShape[];
}

const DEFAULT_STROKE: VectorStroke = {
  color: "#1f2937",
  width: 1.75,
  alpha: 1,
  lineCap: "round",
  lineJoin: "round",
};

function makePath(
  name: string,
  anchors: VectorAnchor[],
  opts: {
    closed?: boolean;
    fill?: VectorPaint;
    stroke?: Partial<VectorStroke>;
    text?: string;
    textColor?: string;
    fontSize?: number;
    componentKind?: string;
    groupId?: string;
  } = {},
): VectorPathShape {
  return {
    id: createVectorId("shape"),
    type: "path",
    name,
    anchors,
    closed: opts.closed ?? true,
    fill: opts.fill ?? { type: "solid", color: "#ffffff", alpha: 1 },
    stroke: { ...DEFAULT_STROKE, ...opts.stroke },
    opacity: 1,
    visible: true,
    locked: false,
    ...(opts.text !== undefined ? { text: opts.text } : {}),
    ...(opts.textColor !== undefined ? { textColor: opts.textColor } : {}),
    ...(opts.fontSize !== undefined ? { fontSize: opts.fontSize } : {}),
    ...(opts.componentKind !== undefined ? { componentKind: opts.componentKind } : {}),
    ...(opts.groupId !== undefined ? { groupId: opts.groupId } : {}),
  };
}

function corner(x: number, y: number): VectorAnchor {
  return { id: createVectorId("anc"), x, y, mode: "corner" };
}

/** Speech bubble with bottom-left tail (fully editable anchors). */
function createSpeechBubblePath(x: number, y: number, w: number, h: number): VectorAnchor[] {
  const bodyH = h * 0.78;
  const r = Math.min(14, w / 4, bodyH / 3);
  const tailLeft = x + w * 0.22;
  const tailTipX = x + w * 0.14;
  const tailRight = x + w * 0.38;
  return [
    corner(x + r, y),
    corner(x + w - r, y),
    corner(x + w, y + r),
    corner(x + w, y + bodyH - r),
    corner(x + w - r, y + bodyH),
    corner(tailRight, y + bodyH),
    corner(tailTipX, y + h),
    corner(tailLeft, y + bodyH),
    corner(x + r, y + bodyH),
    corner(x, y + bodyH - r),
    corner(x, y + r),
  ];
}

/** Double-headed horizontal arrow (fully editable anchors). */
function createDoubleArrowPath(x: number, y: number, w: number, h: number): VectorAnchor[] {
  const headW = Math.min(w * 0.26, h * 0.75);
  const shaftTop = y + h * 0.3;
  const shaftBottom = y + h * 0.7;
  const cy = y + h / 2;
  return [
    corner(x, cy),
    corner(x + headW, y),
    corner(x + headW, shaftTop),
    corner(x + w - headW, shaftTop),
    corner(x + w - headW, y),
    corner(x + w, cy),
    corner(x + w - headW, y + h),
    corner(x + w - headW, shaftBottom),
    corner(x + headW, shaftBottom),
    corner(x + headW, y + h),
  ];
}

/** Shield emblem with curved lower sides. */
function createShieldPath(x: number, y: number, w: number, h: number): VectorAnchor[] {
  const cx = x + w / 2;
  const shoulderY = y + h * 0.14;
  const midY = y + h * 0.56;
  return [
    { id: createVectorId("anc"), x: cx, y, mode: "corner" },
    { id: createVectorId("anc"), x: x + w, y: shoulderY, mode: "corner" },
    {
      id: createVectorId("anc"),
      x: x + w * 0.94,
      y: midY,
      outX: x + w * 0.88,
      outY: y + h * 0.82,
      mode: "disconnected",
    },
    {
      id: createVectorId("anc"),
      x: cx,
      y: y + h,
      inX: cx + w * 0.16,
      inY: y + h * 0.94,
      outX: cx - w * 0.16,
      outY: y + h * 0.94,
      mode: "disconnected",
    },
    {
      id: createVectorId("anc"),
      x: x + w * 0.06,
      y: midY,
      inX: x + w * 0.12,
      inY: y + h * 0.82,
      mode: "disconnected",
    },
    { id: createVectorId("anc"), x, y: shoulderY, mode: "corner" },
  ];
}

export const VECTOR_COMPONENT_TEMPLATES: VectorComponentTemplate[] = [
  // ---- Tab 1: 流程与架构 ----
  {
    id: "flow-pill",
    category: "flow",
    label: "开始/结束胶囊",
    create: (cx, cy) => [
      makePath("开始 / 结束", createRectPath(cx - 80, cy - 26, 160, 52, 26), {
        fill: { type: "solid", color: "#18181b", alpha: 1 },
        stroke: { color: "#18181b", width: 1.5, alpha: 1 },
        text: "开始 / 结束",
        textColor: "#ffffff",
        fontSize: 13,
        componentKind: "flow-pill",
      }),
    ],
  },
  {
    id: "flow-process",
    category: "flow",
    label: "流程节点",
    create: (cx, cy) => [
      makePath("流程节点", createRectPath(cx - 84, cy - 30, 168, 60, 10), {
        fill: { type: "solid", color: "#ffffff", alpha: 1 },
        stroke: { color: "#27272a", width: 1.75, alpha: 1 },
        text: "处理步骤",
        textColor: "#111827",
        fontSize: 13.5,
        componentKind: "flow-process",
      }),
    ],
  },
  {
    id: "flow-decision",
    category: "flow",
    label: "条件菱形",
    create: (cx, cy) => [
      makePath("条件判断", createDiamondPath(cx - 68, cy - 48, 136, 96), {
        fill: { type: "solid", color: "#fef9c3", alpha: 1 },
        stroke: { color: "#b45309", width: 1.75, alpha: 1 },
        text: "条件判断?",
        textColor: "#78350f",
        fontSize: 13,
        componentKind: "flow-decision",
      }),
    ],
  },
  {
    id: "flow-api",
    category: "flow",
    label: "API 服务",
    create: (cx, cy) => {
      const gid = createVectorId("grp");
      return [
        makePath("API 服务外框", createRectPath(cx - 90, cy - 38, 180, 76, 12), {
          fill: { type: "solid", color: "#eff6ff", alpha: 1 },
          stroke: { color: "#2563eb", width: 1.75, alpha: 1 },
          text: "API Service",
          textColor: "#1e3a8a",
          fontSize: 13.5,
          componentKind: "flow-api",
          groupId: gid,
        }),
        makePath("API 标识条", createRectPath(cx - 90, cy - 38, 180, 16, 4), {
          fill: { type: "solid", color: "#2563eb", alpha: 0.14 },
          stroke: { color: "#2563eb", width: 0, alpha: 0 },
          groupId: gid,
        }),
      ];
    },
  },
  {
    id: "flow-db",
    category: "flow",
    label: "数据库节点",
    create: (cx, cy) => {
      const gid = createVectorId("grp");
      const w = 136;
      const h = 92;
      const x = cx - w / 2;
      const y = cy - h / 2;
      return [
        makePath("数据库柱体", createRectPath(x, y + 14, w, h - 14, 14), {
          fill: { type: "solid", color: "#f4f4f5", alpha: 1 },
          stroke: { color: "#3f3f46", width: 1.75, alpha: 1 },
          text: "Database",
          textColor: "#18181b",
          fontSize: 13,
          componentKind: "flow-db",
          groupId: gid,
        }),
        makePath("数据库顶盖", createEllipsePath(x, y, w, 28), {
          fill: { type: "solid", color: "#e4e4e7", alpha: 1 },
          stroke: { color: "#3f3f46", width: 1.75, alpha: 1 },
          groupId: gid,
        }),
      ];
    },
  },
  {
    id: "flow-agent",
    category: "flow",
    label: "AI Agent 节点",
    create: (cx, cy) => {
      const gid = createVectorId("grp");
      return [
        makePath("AI Agent", createRectPath(cx - 92, cy - 38, 184, 76, 16), {
          fill: {
            type: "linear",
            angle: 135,
            stops: [
              { offset: 0, color: "#f5f3ff", alpha: 1 },
              { offset: 1, color: "#e0e7ff", alpha: 1 },
            ],
          },
          stroke: { color: "#6d28d9", width: 1.75, alpha: 1 },
          text: "AI Agent",
          textColor: "#4c1d95",
          fontSize: 13.5,
          componentKind: "flow-agent",
          groupId: gid,
        }),
        makePath("Agent 星标", createStarPath(cx - 76, cy - 10, 20, 20, 4, 0.42), {
          fill: { type: "solid", color: "#7c3aed", alpha: 1 },
          stroke: { color: "#7c3aed", width: 0, alpha: 0 },
          groupId: gid,
        }),
      ];
    },
  },
  {
    id: "flow-frame",
    category: "flow",
    label: "分组容器 Frame",
    create: (cx, cy) => [
      makePath("分组容器 Frame", createRectPath(cx - 170, cy - 110, 340, 220, 14), {
        fill: { type: "solid", color: "#f4f4f5", alpha: 0.45 },
        stroke: { color: "#71717a", width: 1.5, alpha: 0.85, dash: [6, 4] },
        text: "模块分组 Frame",
        textColor: "#52525b",
        fontSize: 12.5,
        componentKind: "flow-frame",
      }),
    ],
  },

  // ---- Tab 2: 产品与协作 ----
  {
    id: "prod-card",
    category: "product",
    label: "信息卡片",
    create: (cx, cy) => {
      const gid = createVectorId("grp");
      return [
        makePath("信息卡片", createRectPath(cx - 110, cy - 64, 220, 128, 14), {
          fill: { type: "solid", color: "#ffffff", alpha: 1 },
          stroke: { color: "#d4d4d8", width: 1.5, alpha: 1 },
          text: "信息卡片标题",
          textColor: "#18181b",
          fontSize: 14,
          componentKind: "prod-card",
          groupId: gid,
        }),
        makePath("卡片顶栏", createRectPath(cx - 110, cy - 64, 220, 26, 6), {
          fill: { type: "solid", color: "#f4f4f5", alpha: 1 },
          stroke: { color: "#e4e4e7", width: 1, alpha: 1 },
          groupId: gid,
        }),
      ];
    },
  },
  {
    id: "prod-sticky",
    category: "product",
    label: "便签卡",
    create: (cx, cy) => [
      makePath("便签卡", createRectPath(cx - 78, cy - 72, 156, 144, 6), {
        fill: { type: "solid", color: "#fef3c7", alpha: 1 },
        stroke: { color: "#f59e0b", width: 1.25, alpha: 0.7 },
        text: "想法记录…",
        textColor: "#78350f",
        fontSize: 13.5,
        componentKind: "prod-sticky",
      }),
    ],
  },
  {
    id: "prod-badge",
    category: "product",
    label: "状态徽章",
    create: (cx, cy) => [
      makePath("状态徽章", createRectPath(cx - 54, cy - 17, 108, 34, 17), {
        fill: { type: "solid", color: "#dcfce7", alpha: 1 },
        stroke: { color: "#1f9d55", width: 1.25, alpha: 1 },
        text: "● 已就绪",
        textColor: "#14532d",
        fontSize: 12.5,
        componentKind: "prod-badge",
      }),
    ],
  },
  {
    id: "prod-callout",
    category: "product",
    label: "标注气泡",
    create: (cx, cy) => [
      makePath("标注气泡", createSpeechBubblePath(cx - 92, cy - 48, 184, 96), {
        fill: { type: "solid", color: "#ffffff", alpha: 1 },
        stroke: { color: "#18181b", width: 1.6, alpha: 1 },
        text: "批注说明",
        textColor: "#18181b",
        fontSize: 13,
        componentKind: "prod-callout",
      }),
    ],
  },
  {
    id: "prod-timeline",
    category: "product",
    label: "时间轴节点",
    create: (cx, cy) => {
      const gid = createVectorId("grp");
      return [
        makePath("时间轴连线", createLinePath(cx - 110, cy, cx + 110, cy), {
          closed: false,
          fill: { type: "none" },
          stroke: { color: "#52525b", width: 2, alpha: 1, endArrow: true },
          groupId: gid,
        }),
        makePath("里程碑圆点", createEllipsePath(cx - 14, cy - 14, 28, 28), {
          fill: { type: "solid", color: "#18181b", alpha: 1 },
          stroke: { color: "#ffffff", width: 2, alpha: 1 },
          text: "M1",
          textColor: "#ffffff",
          fontSize: 11,
          componentKind: "prod-timeline",
          groupId: gid,
        }),
      ];
    },
  },

  // ---- Tab 3: 矢量造型 ----
  {
    id: "shape-star",
    category: "shapes",
    label: "星形",
    create: (cx, cy) => [
      makePath("五角星", createStarPath(cx - 56, cy - 56, 112, 112, 5, 0.44), {
        fill: { type: "solid", color: "#fde68a", alpha: 1 },
        stroke: { color: "#b45309", width: 1.75, alpha: 1 },
        componentKind: "shape-star",
      }),
    ],
  },
  {
    id: "shape-hex",
    category: "shapes",
    label: "六边形",
    create: (cx, cy) => [
      makePath("六边形", createPolygonPath(cx - 56, cy - 56, 112, 112, 6), {
        fill: { type: "solid", color: "#e0e7ff", alpha: 1 },
        stroke: { color: "#3730a3", width: 1.75, alpha: 1 },
        componentKind: "shape-hex",
      }),
    ],
  },
  {
    id: "shape-bubble",
    category: "shapes",
    label: "对话气泡",
    create: (cx, cy) => [
      makePath("对话气泡", createSpeechBubblePath(cx - 72, cy - 48, 144, 96), {
        fill: { type: "solid", color: "#f4f4f5", alpha: 1 },
        stroke: { color: "#18181b", width: 1.75, alpha: 1 },
        componentKind: "shape-bubble",
      }),
    ],
  },
  {
    id: "shape-double-arrow",
    category: "shapes",
    label: "双向箭头",
    create: (cx, cy) => [
      makePath("双向箭头", createDoubleArrowPath(cx - 76, cy - 30, 152, 60), {
        fill: { type: "solid", color: "#e4e4e7", alpha: 1 },
        stroke: { color: "#18181b", width: 1.75, alpha: 1 },
        componentKind: "shape-double-arrow",
      }),
    ],
  },
  {
    id: "shape-shield",
    category: "shapes",
    label: "盾牌",
    create: (cx, cy) => [
      makePath("盾牌", createShieldPath(cx - 48, cy - 58, 96, 116), {
        fill: { type: "solid", color: "#dcfce7", alpha: 1 },
        stroke: { color: "#15803d", width: 1.75, alpha: 1 },
        componentKind: "shape-shield",
      }),
    ],
  },
];

const TABS: Array<{ id: ComponentCategoryId; label: string }> = [
  { id: "flow", label: "流程与架构" },
  { id: "product", label: "产品与协作" },
  { id: "shapes", label: "矢量造型" },
];

function MiniPreview({ template }: { template: VectorComponentTemplate }) {
  const preview = useMemo(() => {
    const shapes = template.create(0, 0);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const paths: Array<{
      id: string;
      d: string;
      fill: string;
      fillOpacity: number;
      stroke: string;
      strokeWidth: number;
      dash?: string;
    }> = [];

    for (const s of shapes) {
      if (s.type !== "path" || s.anchors.length === 0) continue;
      const b = getPathBounds(s.anchors, s.closed);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
      const fill =
        s.fill.type === "solid"
          ? s.fill.color
          : s.fill.type === "linear"
            ? (s.fill.stops[0]?.color ?? "#e0e7ff")
            : "none";
      const fillOpacity =
        s.fill.type === "solid"
          ? s.fill.alpha
          : s.fill.type === "linear"
            ? (s.fill.stops[0]?.alpha ?? 1)
            : 0;
      paths.push({
        id: s.id,
        d: anchorsToSvgD(s.anchors, s.closed),
        fill,
        fillOpacity,
        stroke: s.stroke.width > 0 && s.stroke.alpha > 0 ? s.stroke.color : "none",
        strokeWidth: Math.max(1.2, s.stroke.width * 1.4),
        dash: s.stroke.dash?.join(" "),
      });
    }

    const pad = 12;
    const w = Math.max(20, maxX - minX + pad * 2);
    const h = Math.max(20, maxY - minY + pad * 2);
    return {
      viewBox: `${minX - pad} ${minY - pad} ${w} ${h}`,
      paths,
    };
  }, [template]);

  return (
    <svg viewBox={preview.viewBox} width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
      {preview.paths.map((p) => (
        <path
          key={p.id}
          d={p.d}
          fill={p.fill}
          fillOpacity={p.fillOpacity}
          stroke={p.stroke}
          strokeWidth={p.strokeWidth}
          strokeDasharray={p.dash}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

export function VectorComponentsDrawer({
  open,
  onClose,
  onInsert,
}: {
  open: boolean;
  onClose: () => void;
  onInsert: (template: VectorComponentTemplate) => void;
}) {
  const [tab, setTab] = useState<ComponentCategoryId>("flow");

  if (!open) return null;

  const items = VECTOR_COMPONENT_TEMPLATES.filter((t) => t.category === tab);

  return (
    <aside className="vb-drawer" aria-label="矢量组件库">
      <div className="vb-drawer-header">
        <span className="vb-drawer-title">组件库</span>
        <button
          type="button"
          className="vb-icon-btn"
          onClick={onClose}
          title="关闭组件库"
          aria-label="关闭组件库"
        >
          <X size={14} strokeWidth={1.7} />
        </button>
      </div>

      <div className="vb-drawer-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`vb-drawer-tab ${tab === t.id ? "vb-drawer-tab--active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="vb-drawer-grid">
        {items.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            className="vb-comp-card"
            onClick={() => onInsert(tpl)}
            title={`点击插入「${tpl.label}」，双击图形可编辑锚点`}
          >
            <div className="vb-comp-preview">
              <MiniPreview template={tpl} />
            </div>
            <span className="vb-comp-label">{tpl.label}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}
