import type { BoardNode, DocItem } from "@3pace/shared";
import { Badge, Button, SelectMenu } from "@3pace/ui";
import { Link2, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

export function BoardEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const [nodes, setNodes] = useState<BoardNode[]>(() => (Array.isArray(doc.boardNodes) ? doc.boardNodes : []));
  const [selectedId, setSelectedId] = useState<string>(() => (doc.boardNodes?.[0]?.id ?? ""));
  const [inlineEditingId, setInlineEditingId] = useState<string | null>(null);
  const [inlineDraft, setInlineDraft] = useState("");
  const dragRef = useRef<{ id: string; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const nodesRef = useRef<BoardNode[]>(nodes);
  nodesRef.current = nodes;
  const docIdRef = useRef(doc.id);
  const prevReadOnlyRef = useRef(readOnly);
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);

  const flushSave = useCallback(
    (targetDocId: string, payload: BoardNode[]) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      void updateDocOptimistic(targetDocId, { boardNodes: payload });
    },
    [updateDocOptimistic],
  );

  // Sync on doc switch or external update when not actively editing/dragging
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      if (dirtyRef.current && !prevReadOnlyRef.current) {
        flushSave(docIdRef.current, nodesRef.current);
      } else if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        dirtyRef.current = false;
      }
      docIdRef.current = doc.id;
      prevReadOnlyRef.current = readOnly;
      const incoming = Array.isArray(doc.boardNodes) ? doc.boardNodes : [];
      setNodes(incoming);
      setSelectedId(incoming[0]?.id ?? "");
      setInlineEditingId(null);
      return;
    }
    if (readOnly && !prevReadOnlyRef.current && dirtyRef.current) {
      flushSave(docIdRef.current, nodesRef.current);
    }
    prevReadOnlyRef.current = readOnly;
    if (!dragRef.current && !dirtyRef.current && saveTimerRef.current === null) {
      const incoming = Array.isArray(doc.boardNodes) ? doc.boardNodes : [];
      setNodes(incoming);
    }
  }, [doc.id, doc.boardNodes, flushSave, readOnly]);

  // Flush pending debounced save on unmount
  useEffect(() => {
    return () => {
      if (dirtyRef.current && !prevReadOnlyRef.current) {
        flushSave(docIdRef.current, nodesRef.current);
      } else if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [flushSave]);

  const selectedNode = nodes.find((n) => n.id === selectedId) ?? nodes[0];

  useEffect(() => {
    setDocsSelectionLabel(selectedNode ? `节点:${selectedNode.label}` : "画布");
  }, [selectedNode, setDocsSelectionLabel]);

  const scheduleCommitNodes = useCallback(
    (next: BoardNode[], immediate = false) => {
      if (readOnly) return;
      setNodes(next);
      nodesRef.current = next;
      if (immediate) {
        flushSave(doc.id, next);
        return;
      }
      dirtyRef.current = true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      const targetDocId = doc.id;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        dirtyRef.current = false;
        void updateDocOptimistic(targetDocId, { boardNodes: nodesRef.current });
      }, 250);
    },
    [doc.id, flushSave, readOnly, updateDocOptimistic],
  );

  const handleDeleteNode = (nodeId: string) => {
    if (readOnly) return;
    const next = nodes
      .filter((n) => n.id !== nodeId)
      .map((n) =>
        n.connectToIds?.includes(nodeId)
          ? { ...n, connectToIds: n.connectToIds.filter((id) => id !== nodeId) }
          : n,
      );
    if (inlineEditingId === nodeId) setInlineEditingId(null);
    setSelectedId(next[0]?.id ?? "");
    scheduleCommitNodes(next, true);
  };

  const commitInlineEdit = (nodeId: string) => {
    const trimmed = inlineDraft.trim();
    setInlineEditingId(null);
    if (readOnly || !trimmed) return;
    const next = nodes.map((n) => (n.id === nodeId ? { ...n, label: trimmed } : n));
    scheduleCommitNodes(next, true);
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-2">
          {!readOnly ? (
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                const id = `node-${Date.now()}`;
                const next: BoardNode = {
                  id,
                  kind: "rect",
                  x: 80 + (nodes.length % 4) * 90,
                  y: 90 + (nodes.length % 3) * 60,
                  w: 184,
                  h: 68,
                  label: `新模块 ${nodes.length + 1}`,
                  sublabel: "双击编辑名称",
                };
                scheduleCommitNodes([...nodes, next], true);
                setSelectedId(id);
              }}
            >
              <Plus size={12} /> 添加节点
            </Button>
          ) : null}

          {selectedNode && !readOnly ? (
            <>
              <input
                type="text"
                value={selectedNode.label}
                onChange={(e) =>
                  scheduleCommitNodes(
                    nodes.map((n) => (n.id === selectedNode.id ? { ...n, label: e.target.value } : n)),
                    false,
                  )
                }
                className="rounded px-2 py-1 outline-none"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", fontSize: 12 }}
              />
              <SelectMenu
                value={selectedNode.connectToIds?.[0] ?? "none"}
                onChange={(targetId) =>
                  scheduleCommitNodes(
                    nodes.map((n) =>
                      n.id === selectedNode.id ? { ...n, connectToIds: targetId === "none" ? [] : [targetId] } : n,
                    ),
                    true,
                  )
                }
                options={[
                  { value: "none", label: "连线至: 无" },
                  ...nodes.filter((n) => n.id !== selectedNode.id).map((n) => ({ value: n.id, label: `连线至: ${n.label}` })),
                ]}
              />
              <Button
                size="xs"
                variant="ghost"
                onClick={() => handleDeleteNode(selectedNode.id)}
                title="删除选中节点"
              >
                <Trash2 size={12} /> 删除
              </Button>
            </>
          ) : null}
        </div>
        <Badge>{readOnly ? "只读共享白板" : "拖拽排布 · 双击编辑 · 矢量白板"}</Badge>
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
          if (!d || readOnly) return;
          const nx = Math.max(16, d.origX + (e.clientX - d.startX));
          const ny = Math.max(16, d.origY + (e.clientY - d.startY));
          scheduleCommitNodes(
            nodesRef.current.map((n) => (n.id === d.id ? { ...n, x: nx, y: ny } : n)),
            false,
          );
        }}
        onPointerUp={() => {
          if (dragRef.current) {
            dragRef.current = null;
            if (dirtyRef.current && !readOnly) {
              scheduleCommitNodes(nodesRef.current, false);
            }
          }
        }}
      >
        {nodes.length === 0 ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
            <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
              空白白板画布
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              {readOnly ? "该共享白板暂无节点。" : "点击左上角「添加节点」开始绘制流程或架构图。"}
            </div>
          </div>
        ) : null}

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
          const isEditingThis = inlineEditingId === node.id;
          return (
            <div
              key={node.id}
              onPointerDown={(e) => {
                setSelectedId(node.id);
                if (readOnly || isEditingThis) return;
                dragRef.current = { id: node.id, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y };
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (readOnly) return;
                dragRef.current = null;
                setSelectedId(node.id);
                setInlineEditingId(node.id);
                setInlineDraft(node.label);
              }}
              className="group"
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
                cursor: readOnly ? "default" : isEditingThis ? "text" : "grab",
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
              }}
            >
              <div className="flex items-center justify-between gap-1">
                {isEditingThis ? (
                  <input
                    autoFocus
                    type="text"
                    value={inlineDraft}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) => setInlineDraft(e.target.value)}
                    onBlur={() => commitInlineEdit(node.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitInlineEdit(node.id);
                      } else if (e.key === "Escape") {
                        setInlineEditingId(null);
                      }
                    }}
                    className="w-full rounded bg-transparent px-1 py-0.5 outline-none"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--edge-strong)",
                    }}
                  />
                ) : (
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>{node.label}</span>
                )}
                <div className="flex shrink-0 items-center gap-1">
                  {node.connectToIds?.length ? <Link2 size={11} style={{ color: "var(--ink-muted)" }} /> : null}
                  {!readOnly && active && !isEditingThis ? (
                    <button
                      type="button"
                      aria-label="删除节点"
                      title="删除节点"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteNode(node.id);
                      }}
                      className="inline-flex h-4 w-4 items-center justify-center rounded border-0 bg-transparent p-0 opacity-60 hover:opacity-100 cursor-pointer"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      <Trash2 size={10.5} />
                    </button>
                  ) : null}
                </div>
              </div>
              {node.sublabel ? <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 2 }}>{node.sublabel}</div> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
