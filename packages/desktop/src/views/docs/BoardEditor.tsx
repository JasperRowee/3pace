import { DocSaveStatus } from "./DocSaveStatus";
import type { BoardNode, DocItem } from "@3pace/shared";
import { Badge, Button } from "@3pace/ui";
import { Link2, Plus, Redo2, Trash2, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

const BOARD_SHAPES: Array<{ id: BoardNode["kind"]; label: string }> = [
  { id: "rect", label: "矩形" },
  { id: "pill", label: "胶囊" },
  { id: "note", label: "便签" },
];

export function BoardEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const [nodes, setNodes] = useState<BoardNode[]>(() => (Array.isArray(doc.boardNodes) ? doc.boardNodes : []));
  const [selectedId, setSelectedId] = useState<string>(() => doc.boardNodes?.[0]?.id ?? "");
  const [inlineEditingId, setInlineEditingId] = useState<string | null>(null);
  const [inlineDraft, setInlineDraft] = useState("");
  const [inlineSubDraft, setInlineSubDraft] = useState("");
  const [zoom, setZoom] = useState<number>(100);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving">("saved");
  const [historyState, setHistoryState] = useState<{ past: BoardNode[][]; future: BoardNode[][] }>({
    past: [],
    future: [],
  });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    snapshotBeforeDrag: BoardNode[];
    moved: boolean;
  } | null>(null);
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
      setSaveStatus("saved");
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
      setHistoryState({ past: [], future: [] });
      setSaveStatus("saved");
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
    (next: BoardNode[], immediate = false, recordHistory = true) => {
      if (readOnly) return;
      if (recordHistory) {
        const prevSnapshot = nodesRef.current;
        setHistoryState((h) => ({
          past: [...h.past.slice(-39), prevSnapshot],
          future: [],
        }));
      }
      setNodes(next);
      nodesRef.current = next;
      if (immediate) {
        flushSave(doc.id, next);
        return;
      }
      dirtyRef.current = true;
      setSaveStatus("saving");
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      const targetDocId = doc.id;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        dirtyRef.current = false;
        void updateDocOptimistic(targetDocId, { boardNodes: nodesRef.current });
        setSaveStatus("saved");
      }, 250);
    },
    [doc.id, flushSave, readOnly, updateDocOptimistic],
  );

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1]!;
      const cur = nodesRef.current;
      scheduleCommitNodes(prev, false, false);
      return { past: h.past.slice(0, -1), future: [cur, ...h.future.slice(0, 39)] };
    });
  }, [readOnly, scheduleCommitNodes]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0]!;
      const cur = nodesRef.current;
      scheduleCommitNodes(next, false, false);
      return { past: [...h.past.slice(-39), cur], future: h.future.slice(1) };
    });
  }, [readOnly, scheduleCommitNodes]);

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      if (readOnly) return;
      const next = nodesRef.current
        .filter((n) => n.id !== nodeId)
        .map((n) =>
          n.connectToIds?.includes(nodeId)
            ? { ...n, connectToIds: n.connectToIds.filter((id) => id !== nodeId) }
            : n,
        );
      if (inlineEditingId === nodeId) setInlineEditingId(null);
      setSelectedId(next[0]?.id ?? "");
      scheduleCommitNodes(next, true, true);
    },
    [inlineEditingId, readOnly, scheduleCommitNodes],
  );

  // Keyboard shortcuts: Delete/Backspace to remove selected node, ⌘Z / ⇧⌘Z for Undo/Redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (readOnly) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (containerRef.current && target && !containerRef.current.contains(target) && target !== document.body) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedNode && !inlineEditingId) {
        e.preventDefault();
        handleDeleteNode(selectedNode.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [readOnly, selectedNode, inlineEditingId, handleDeleteNode, handleUndo, handleRedo]);

  const commitInlineEdit = (nodeId: string) => {
    const trimmedLabel = inlineDraft.trim();
    const trimmedSub = inlineSubDraft.trim();
    setInlineEditingId(null);
    if (readOnly) return;
    const next = nodesRef.current.map((n) =>
      n.id === nodeId
        ? {
            ...n,
            label: trimmedLabel || n.label,
            sublabel: trimmedSub,
          }
        : n,
    );
    scheduleCommitNodes(next, true, true);
  };

  const toggleConnection = (srcId: string, targetId: string) => {
    if (readOnly || srcId === targetId) return;
    const next = nodesRef.current.map((n) => {
      if (n.id !== srcId) return n;
      const existing = n.connectToIds ?? [];
      const has = existing.includes(targetId);
      return {
        ...n,
        connectToIds: has ? existing.filter((id) => id !== targetId) : [...existing, targetId],
      };
    });
    scheduleCommitNodes(next, true, true);
  };

  // Dynamic SVG & canvas bounds so dragged nodes never clip connectors
  const canvasBounds = useMemo(() => {
    let maxRight = 960;
    let maxBottom = 580;
    for (const n of nodes) {
      maxRight = Math.max(maxRight, n.x + n.w + 160);
      maxBottom = Math.max(maxBottom, n.y + n.h + 160);
    }
    return { width: Math.ceil(maxRight), height: Math.ceil(maxBottom) };
  }, [nodes]);

  const scale = zoom / 100;

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex flex-1 min-h-0 flex-col overflow-hidden outline-none"
      style={{ background: "var(--bg-canvas)" }}
    >
      {/* Top Toolbar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly ? (
            <>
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
                    w: 192,
                    h: 72,
                    label: `新模块 ${nodes.length + 1}`,
                    sublabel: "双击编辑说明",
                  };
                  scheduleCommitNodes([...nodes, next], true, true);
                  setSelectedId(id);
                }}
              >
                <Plus size={12} /> 添加节点
              </Button>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  title="撤销 (⌘Z)"
                  disabled={historyState.past.length === 0}
                  onClick={handleUndo}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-subtle)]"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <Undo2 size={12.5} />
                </button>
                <button
                  type="button"
                  title="重做 (⇧⌘Z)"
                  disabled={historyState.future.length === 0}
                  onClick={handleRedo}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-subtle)]"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <Redo2 size={12.5} />
                </button>
                <span
                  className="ml-0.5 rounded-full px-2 py-0.5 text-[10px] font-medium"
                  style={{
                    background: saveStatus === "saving" ? "rgba(37,99,235,0.12)" : "var(--bg-subtle)",
                    color: saveStatus === "saving" ? "#2563EB" : "var(--ink-muted)",
                  }}
                >
                  <DocSaveStatus id={doc.id} pending={saveStatus === "saving"} readOnly={readOnly} />
                </span>
              </div>
            </>
          ) : null}

          {selectedNode && !readOnly ? (
            <>
              <input
                type="text"
                value={selectedNode.label}
                placeholder="节点标题"
                onChange={(e) =>
                  scheduleCommitNodes(
                    nodes.map((n) => (n.id === selectedNode.id ? { ...n, label: e.target.value } : n)),
                    false,
                    true,
                  )
                }
                className="rounded px-2 py-1 outline-none"
                style={{
                  width: 132,
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  color: "var(--ink-primary)",
                }}
              />
              <input
                type="text"
                value={selectedNode.sublabel ?? ""}
                placeholder="副标题 / 说明"
                onChange={(e) =>
                  scheduleCommitNodes(
                    nodes.map((n) => (n.id === selectedNode.id ? { ...n, sublabel: e.target.value } : n)),
                    false,
                    true,
                  )
                }
                className="rounded px-2 py-1 outline-none"
                style={{
                  width: 140,
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 11.5,
                  color: "var(--ink-secondary)",
                }}
              />

              {/* Shape Switcher: rect | pill | note */}
              <div
                className="inline-flex items-center rounded-[7px] p-0.5"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                {BOARD_SHAPES.map((sh) => {
                  const active = (selectedNode.kind ?? "rect") === sh.id;
                  return (
                    <button
                      key={sh.id}
                      type="button"
                      onClick={() =>
                        scheduleCommitNodes(
                          nodes.map((n) => (n.id === selectedNode.id ? { ...n, kind: sh.id } : n)),
                          true,
                          true,
                        )
                      }
                      className="h-6 rounded-[5px] px-2 text-[11px] cursor-pointer border-0"
                      style={{
                        background: active ? "var(--bg-elevated)" : "transparent",
                        color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        fontWeight: active ? 600 : 450,
                      }}
                    >
                      {sh.label}
                    </button>
                  );
                })}
              </div>

              <Button
                size="xs"
                variant="ghost"
                onClick={() => handleDeleteNode(selectedNode.id)}
                title="删除选中节点 (Delete)"
              >
                <Trash2 size={12} /> 删除
              </Button>
            </>
          ) : null}
        </div>

        {/* Zoom Controls (50% - 150%) + Status */}
        <div className="flex items-center gap-2">
          <div
            className="inline-flex items-center gap-0.5 rounded-[7px] p-0.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <button
              type="button"
              title="缩小"
              disabled={zoom <= 50}
              onClick={() => setZoom((z) => Math.max(50, z - 25))}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ZoomOut size={12} />
            </button>
            <button
              type="button"
              title="重置缩放 100%"
              onClick={() => setZoom(100)}
              className="tp-tabular h-6 min-w-[40px] rounded-[5px] border-0 bg-transparent px-1 text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-primary)" }}
            >
              {zoom}%
            </button>
            <button
              type="button"
              title="放大"
              disabled={zoom >= 150}
              onClick={() => setZoom((z) => Math.min(150, z + 25))}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ZoomIn size={12} />
            </button>
          </div>
          <Badge>{readOnly ? "只读共享白板" : "拖拽 · 双击编辑 · Del 删除"}</Badge>
        </div>
      </div>

      {/* Multi-Connection Toggle Strip for Selected Node */}
      {selectedNode && !readOnly && nodes.length > 1 ? (
        <div
          className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 py-1.5 text-[11px]"
          style={{ background: "var(--bg-subtle)", borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <span className="inline-flex items-center gap-1 font-medium" style={{ color: "var(--ink-tertiary)" }}>
            <Link2 size={11.5} />
            从「{selectedNode.label}」连线至（可多选）：
          </span>
          {nodes
            .filter((n) => n.id !== selectedNode.id)
            .map((target) => {
              const connected = Boolean(selectedNode.connectToIds?.includes(target.id));
              return (
                <button
                  key={target.id}
                  type="button"
                  onClick={() => toggleConnection(selectedNode.id, target.id)}
                  className="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] cursor-pointer transition-colors"
                  style={{
                    background: connected ? "#2563EB" : "var(--bg-elevated)",
                    color: connected ? "#FFFFFF" : "var(--ink-secondary)",
                    border: connected ? "0.5px solid #2563EB" : "0.5px solid var(--edge-hairline)",
                    fontWeight: connected ? 600 : 450,
                  }}
                >
                  <span>{connected ? "✓" : "+"}</span>
                  <span>{target.label}</span>
                </button>
              );
            })}
        </div>
      ) : null}

      {/* Scrollable Infinite-Feeling Zoomable Canvas */}
      <div
        className="relative flex-1 overflow-auto select-none"
        style={{
          background: "var(--bg-canvas)",
          backgroundImage: "radial-gradient(var(--edge-strong) 0.75px, transparent 0.75px)",
          backgroundSize: `${20 * scale}px ${20 * scale}px`,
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
        ) : (
          <div
            style={{
              width: Math.ceil(canvasBounds.width * scale),
              height: Math.ceil(canvasBounds.height * scale),
              position: "relative",
            }}
          >
            <div
              style={{
                width: canvasBounds.width,
                height: canvasBounds.height,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
                position: "relative",
              }}
            >
              <svg
                className="pointer-events-none absolute top-0 left-0"
                width={canvasBounds.width}
                height={canvasBounds.height}
              >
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
                        strokeWidth={1.35}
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
                      e.currentTarget.setPointerCapture(e.pointerId);
                      dragRef.current = {
                        id: node.id,
                        pointerId: e.pointerId,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: node.x,
                        origY: node.y,
                        snapshotBeforeDrag: nodesRef.current,
                        moved: false,
                      };
                    }}
                    onPointerMove={(e) => {
                      const d = dragRef.current;
                      if (!d || d.id !== node.id || readOnly) return;
                      const dx = (e.clientX - d.startX) / scale;
                      const dy = (e.clientY - d.startY) / scale;
                      if (!d.moved && Math.hypot(dx, dy) > 2) {
                        d.moved = true;
                      }
                      const nx = Math.max(16, Math.round(d.origX + dx));
                      const ny = Math.max(16, Math.round(d.origY + dy));
                      const updated = nodesRef.current.map((n) =>
                        n.id === d.id ? { ...n, x: nx, y: ny } : n,
                      );
                      setNodes(updated);
                      nodesRef.current = updated;
                    }}
                    onPointerUp={(e) => {
                      const d = dragRef.current;
                      if (!d || d.id !== node.id) return;
                      try {
                        e.currentTarget.releasePointerCapture(d.pointerId);
                      } catch {
                        // ignore if already released
                      }
                      dragRef.current = null;
                      if (d.moved && !readOnly) {
                        setHistoryState((h) => ({
                          past: [...h.past.slice(-39), d.snapshotBeforeDrag],
                          future: [],
                        }));
                        scheduleCommitNodes(nodesRef.current, false, false);
                      }
                    }}
                    onPointerCancel={(e) => {
                      const d = dragRef.current;
                      if (!d || d.id !== node.id) return;
                      try {
                        e.currentTarget.releasePointerCapture(d.pointerId);
                      } catch {
                        // ignore
                      }
                      dragRef.current = null;
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (readOnly) return;
                      dragRef.current = null;
                      setSelectedId(node.id);
                      setInlineEditingId(node.id);
                      setInlineDraft(node.label);
                      setInlineSubDraft(node.sublabel ?? "");
                    }}
                    className="group"
                    style={{
                      position: "absolute",
                      left: node.x,
                      top: node.y,
                      width: node.w,
                      minHeight: node.h,
                      borderRadius: node.kind === "pill" ? 999 : node.kind === "note" ? 6 : 10,
                      background: node.kind === "note" ? "var(--bg-subtle)" : "var(--bg-elevated)",
                      border: active ? "1.5px solid var(--ink-primary)" : "0.5px solid var(--edge-strong)",
                      boxShadow: "var(--shadow-xs)",
                      padding: node.kind === "pill" ? "10px 18px" : "10px 14px",
                      cursor: readOnly ? "default" : isEditingThis ? "text" : "grab",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "center",
                    }}
                  >
                    <div className="flex items-center justify-between gap-1">
                      {isEditingThis ? (
                        <div
                          className="flex w-full flex-col gap-1"
                          onPointerDown={(e) => e.stopPropagation()}
                          onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget)) commitInlineEdit(node.id);
                          }}
                        >
                          <input
                            autoFocus
                            type="text"
                            value={inlineDraft}
                            onChange={(e) => setInlineDraft(e.target.value)}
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
                          <input
                            type="text"
                            value={inlineSubDraft}
                            placeholder="副标题…"
                            onChange={(e) => setInlineSubDraft(e.target.value)}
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
                              fontSize: 11,
                              color: "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          />
                        </div>
                      ) : (
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{node.label}</span>
                      )}
                      {!isEditingThis ? (
                        <div className="flex shrink-0 items-center gap-1">
                          {node.connectToIds?.length ? (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px]"
                              style={{ color: "var(--ink-muted)" }}
                              title={`已连接 ${node.connectToIds.length} 个节点`}
                            >
                              <Link2 size={11} />
                              {node.connectToIds.length > 1 ? node.connectToIds.length : null}
                            </span>
                          ) : null}
                          {!readOnly && active ? (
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
                      ) : null}
                    </div>
                    {!isEditingThis && node.sublabel ? (
                      <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 2 }}>
                        {node.sublabel}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
