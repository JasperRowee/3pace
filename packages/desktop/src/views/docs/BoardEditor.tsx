import type { BoardNode, DocItem } from "@3pace/shared";
import { Badge, Button, SelectMenu } from "@3pace/ui";
import { Link2, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

const FALLBACK_NODES: BoardNode[] = [
  { id: "n1", kind: "pill", x: 64, y: 80, w: 180, h: 64, label: "手机端 / 桌面端指令", sublabel: "Iroh P2P 直连", connectToIds: ["n2"] },
  { id: "n2", kind: "rect", x: 310, y: 74, w: 200, h: 76, label: "群主理 Bot 编排", sublabel: "权限双护栏校验", connectToIds: ["n3"] },
  { id: "n3", kind: "note", x: 580, y: 74, w: 196, h: 76, label: "文档台 & 表格实时落盘", sublabel: "Review 一键回滚" },
];

export function BoardEditor({ doc }: { doc: DocItem }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const nodes = doc.boardNodes && doc.boardNodes.length > 0 ? doc.boardNodes : FALLBACK_NODES;
  const [selectedId, setSelectedId] = useState<string>(nodes[0]?.id ?? "");
  const dragRef = useRef<{ id: string; startX: number; startY: number; origX: number; origY: number } | null>(null);

  const selectedNode = nodes.find((n) => n.id === selectedId) ?? nodes[0];

  useEffect(() => {
    setDocsSelectionLabel(selectedNode ? `节点:${selectedNode.label}` : "画布");
  }, [selectedNode, setDocsSelectionLabel]);

  const commitNodes = (next: BoardNode[]) => {
    void updateDocOptimistic(doc.id, { boardNodes: next });
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              const id = `node-${Date.now()}`;
              const next: BoardNode = {
                id,
                kind: "rect",
                x: 120 + (nodes.length % 4) * 90,
                y: 200 + (nodes.length % 3) * 50,
                w: 184,
                h: 68,
                label: `新模块 ${nodes.length + 1}`,
                sublabel: "双击或顶部编辑",
              };
              commitNodes([...nodes, next]);
              setSelectedId(id);
            }}
          >
            <Plus size={12} /> 添加节点
          </Button>

          {selectedNode ? (
            <>
              <input
                type="text"
                value={selectedNode.label}
                onChange={(e) =>
                  commitNodes(nodes.map((n) => (n.id === selectedNode.id ? { ...n, label: e.target.value } : n)))
                }
                className="rounded px-2 py-1 outline-none"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", fontSize: 12 }}
              />
              <SelectMenu
                value={selectedNode.connectToIds?.[0] ?? "none"}
                onChange={(targetId) =>
                  commitNodes(
                    nodes.map((n) =>
                      n.id === selectedNode.id ? { ...n, connectToIds: targetId === "none" ? [] : [targetId] } : n,
                    ),
                  )
                }
                options={[
                  { value: "none", label: "连线至: 无" },
                  ...nodes.filter((n) => n.id !== selectedNode.id).map((n) => ({ value: n.id, label: `连线至: ${n.label}` })),
                ]}
              />
            </>
          ) : null}
        </div>
        <Badge>拖拽节点排布 · 矢量单色白板</Badge>
      </div>

      <div
        className="relative flex-1 overflow-auto select-none"
        style={{
          background: "var(--bg-canvas)",
          backgroundImage: "radial-gradient(var(--edge-strong) 0.75px, transparent 0.75px)",
          backgroundSize: "20px 20px",
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d) return;
          const nx = Math.max(16, d.origX + (e.clientX - d.startX));
          const ny = Math.max(16, d.origY + (e.clientY - d.startY));
          commitNodes(nodes.map((n) => (n.id === d.id ? { ...n, x: nx, y: ny } : n)));
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
      >
        <svg className="pointer-events-none absolute inset-0 h-full w-full" style={{ minWidth: 960, minHeight: 580 }}>
          <defs>
            <marker id="tp-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--ink-secondary)" />
            </marker>
          </defs>
          {nodes.flatMap((src) =>
            (src.connectToIds ?? []).map((dstId) => {
              const dst = nodes.find((n) => n.id === dstId);
              if (!dst) return null;
              const x1 = src.x + src.w;
              const y1 = src.y + src.h / 2;
              const x2 = dst.x;
              const y2 = dst.y + dst.h / 2;
              const mx = (x1 + x2) / 2;
              return (
                <path
                  key={`${src.id}-${dst.id}`}
                  d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke="var(--ink-secondary)"
                  strokeWidth={1.3}
                  markerEnd="url(#tp-arrow)"
                />
              );
            }),
          )}
        </svg>

        {nodes.map((node) => {
          const active = node.id === selectedNode?.id;
          return (
            <div
              key={node.id}
              onPointerDown={(e) => {
                setSelectedId(node.id);
                dragRef.current = { id: node.id, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y };
              }}
              style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: node.w,
                minHeight: node.h,
                borderRadius: node.kind === "pill" ? 999 : 10,
                background: node.kind === "note" ? "var(--bg-subtle)" : "var(--bg-elevated)",
                border: active ? "1.5px solid var(--ink-primary)" : "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-xs)",
                padding: "10px 14px",
                cursor: "grab",
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
              }}
            >
              <div className="flex items-center justify-between gap-1">
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{node.label}</span>
                {node.connectToIds?.length ? <Link2 size={11} style={{ color: "var(--ink-muted)" }} /> : null}
              </div>
              {node.sublabel ? <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 2 }}>{node.sublabel}</div> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
