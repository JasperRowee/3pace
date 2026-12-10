/**
 * Track 4 · free whiteboard. Excalidraw kernel (lazy) inside the 44px EditorShell: one tool capsule in the shell
 * bar, history owned by the shell, AI through structured selection capsules, AI changes shown as a ghost layer
 * until the user lands them. Storage stays the legacy `boardNodes` field (carriers, see @3pace/shared board/legacy).
 */
import { ghostMark, toLegacyCapsule, type BoardElement, type DocItem } from "@3pace/shared";
import { Button, IconButton } from "@3pace/ui";
import {
  Brush,
  Circle,
  Diamond,
  Download,
  Group,
  Hand,
  LayoutGrid,
  Magnet,
  Maximize,
  Minus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Plus,
  Sparkles,
  Square,
  Type,
  Ungroup,
  Workflow,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { BOARD_AI_ACTIONS, buildBoardAiPrompt, type BoardAiAction } from "./board/boardAi.ts";
import type { BoardCanvasHandle, BoardTool } from "./board/BoardCanvas.tsx";
import { buildBoardCapsule, selectionNodeIds } from "./board/boardCapsule.ts";
import { publishBoardSelection } from "./board/boardSelectionStore.ts";
import {
  addNodeAt,
  autoLayoutScene,
  boardBaseVersions,
  boardFullKey,
  boardPersistNodes,
  boardSceneFromDoc,
  boardSceneKey,
  pendingGhostGroups,
} from "./board/boardModel.ts";
import { isCanvasSupported } from "./board/canvasSupport.ts";
import { GhostLayer } from "./board/GhostLayer.tsx";
import { EditorShellPopover, EditorShellToolbar, isInEditorShellPopover, useEditorShellHistory, useInEditorShell } from "./shell/editorShellBridge.tsx";
import { useHeadVersionId } from "./shell/headVersion.ts";

const BoardCanvas = lazy(() => import("./board/BoardCanvas.tsx"));

const SAVE_DEBOUNCE_MS = 600;

const TOOLS: Array<{ id: BoardTool; label: string; key: string; icon: ReactNode }> = [
  { id: "selection", label: "选择", key: "V", icon: <MousePointer2 size={14} strokeWidth={1.7} /> },
  { id: "hand", label: "抓手", key: "H", icon: <Hand size={14} strokeWidth={1.7} /> },
  { id: "rectangle", label: "矩形", key: "R", icon: <Square size={14} strokeWidth={1.7} /> },
  { id: "ellipse", label: "椭圆", key: "O", icon: <Circle size={14} strokeWidth={1.7} /> },
  { id: "diamond", label: "菱形", key: "D", icon: <Diamond size={14} strokeWidth={1.7} /> },
  { id: "arrow", label: "箭头", key: "A", icon: <MoveUpRight size={14} strokeWidth={1.7} /> },
  { id: "line", label: "直线", key: "L", icon: <Minus size={14} strokeWidth={1.7} /> },
  { id: "freedraw", label: "画笔", key: "P", icon: <Pencil size={14} strokeWidth={1.7} /> },
  { id: "text", label: "文本", key: "T", icon: <Type size={14} strokeWidth={1.7} /> },
];

type Menu = "ai" | "mermaid" | "export" | null;

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const safeName = (title: string) => (title || "白板").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80);

export function BoardEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const app = useAppState();
  const inShell = useInEditorShell();
  const { updateDocOptimistic, setDocsSelectionLabel } = app;
  const reviews = app.snapshot?.reviewDiffs;
  const canvasOk = useMemo(() => isCanvasSupported(), []);
  // head version for the AI capsule (only where the canvas can run)
  const headVersionId = useHeadVersionId(canvasOk ? doc.id : null);
  const boardReviews = useMemo(() => (reviews ?? []).filter((r) => r.kind === "board" && r.docId === doc.id), [reviews, doc.id]);
  const docScene = useMemo(() => boardSceneFromDoc(doc, boardReviews), [doc, boardReviews]);

  const canvasRef = useRef<BoardCanvasHandle | null>(null);
  const [scene, setScene] = useState<BoardElement[]>(docScene);
  const [tool, setTool] = useState<BoardTool>("selection");
  const [roughness, setRoughness] = useState<0 | 1>(0);
  const [snap, setSnap] = useState(true);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<Menu>(null);
  const [aiInput, setAiInput] = useState("");
  const [mermaid, setMermaid] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState({ edits: 0, undone: 0 });

  // sync bookkeeping
  const savedLiveKeyRef = useRef(boardSceneKey(docScene));
  const canvasFullKeyRef = useRef(boardFullKey(docScene));
  const pendingRef = useRef<BoardElement[] | null>(null);
  /** element versions this client last saw from / sent to the server (base of the server's per-element merge) */
  const baseRef = useRef(boardBaseVersions(docScene));
  const timerRef = useRef<number | null>(null);
  const docIdRef = useRef(doc.id);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const els = pendingRef.current;
    pendingRef.current = null;
    setSaving(false);
    if (!els || readOnlyRef.current) return;
    savedLiveKeyRef.current = boardSceneKey(els);
    const boardBase = baseRef.current;
    baseRef.current = boardBaseVersions(els);
    void updateDocOptimistic(docIdRef.current, { boardNodes: boardPersistNodes(els), boardBase });
  }, [updateDocOptimistic]);

  // flush a pending save when the editor goes away (doc switch remounts by key)
  useEffect(() => () => flush(), [flush]);

  /** live key last reported by the canvas (the kernel reports on every render; only real changes count) */
  const canvasLiveKeyRef = useRef(boardSceneKey(docScene));
  /** the next live change comes from the shell undo / redo (not a new edit) */
  const historyStepRef = useRef(false);

  const onSceneChange = useCallback(
    (els: BoardElement[]) => {
      canvasFullKeyRef.current = boardFullKey(els);
      const live = boardSceneKey(els);
      if (live === canvasLiveKeyRef.current) return;
      canvasLiveKeyRef.current = live;
      if (readOnlyRef.current) return;
      if (historyStepRef.current) historyStepRef.current = false;
      else setHistory((h) => ({ edits: h.edits + 1, undone: 0 }));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      if (live === savedLiveKeyRef.current) {
        // back to what is saved (e.g. undo of an unsaved edit)
        pendingRef.current = null;
        setSaving(false);
        return;
      }
      pendingRef.current = els;
      setSaving(true);
      timerRef.current = window.setTimeout(flush, SAVE_DEBOUNCE_MS);
    },
    [flush],
  );

  // external changes (server ghosts, landed proposals, peers): authoritative unless a local save is pending,
  // in which case only the server-owned ghost layer is refreshed (the pending save is merged server-side)
  useEffect(() => {
    const full = boardFullKey(docScene);
    if (full === canvasFullKeyRef.current) return;
    const handle = canvasRef.current;
    let next: BoardElement[];
    if (pendingRef.current && handle) {
      const local = handle.getScene().filter((e) => !ghostMark(e));
      next = [...local, ...docScene.filter((e) => ghostMark(e))];
    } else {
      next = docScene;
      savedLiveKeyRef.current = boardSceneKey(docScene);
      baseRef.current = boardBaseVersions(docScene);
    }
    canvasFullKeyRef.current = boardFullKey(next);
    canvasLiveKeyRef.current = boardSceneKey(next);
    setScene(next);
    handle?.replaceScene(next, { silent: true });
  }, [docScene]);

  const ghostGroups = useMemo(() => pendingGhostGroups(scene, boardReviews), [scene, boardReviews]);

  /* ---------------- history (owned by the shell) ---------------- */

  useEditorShellHistory({
    canUndo: !readOnly && history.edits > 0,
    canRedo: !readOnly && history.undone > 0,
    onUndo: () => {
      historyStepRef.current = true;
      canvasRef.current?.undo();
      setHistory((h) => ({ edits: Math.max(0, h.edits - 1), undone: h.undone + 1 }));
    },
    onRedo: () => {
      historyStepRef.current = true;
      canvasRef.current?.redo();
      setHistory((h) => ({ edits: h.edits + 1, undone: Math.max(0, h.undone - 1) }));
    },
    saving,
  });

  /* ---------------- selection → shell label ---------------- */

  const onSelectionChange = useCallback(
    (ids: Record<string, boolean>) => {
      setSelected(ids);
      const n = selectionNodeIds(canvasRef.current?.getScene() ?? scene, ids).length;
      setDocsSelectionLabel(n ? `${n} 个节点` : "");
    },
    [scene, setDocsSelectionLabel],
  );

  // the marquee selection as a structured capsule for every AI entry (side panel plain send included)
  useEffect(() => {
    const els = canvasRef.current?.getScene() ?? scene;
    const ids = selectionNodeIds(els, selected);
    publishBoardSelection(doc.id, ids.length ? buildBoardCapsule({ doc, scene: els, selectedIds: selected, headVersionId }) : null);
  }, [doc, scene, selected, headVersionId]);
  useEffect(() => () => publishBoardSelection(doc.id, null), [doc.id]);

  /* ---------------- actions ---------------- */

  const currentScene = () => canvasRef.current?.getScene() ?? scene;

  const replace = (next: BoardElement[]) => {
    setScene(next);
    canvasRef.current?.replaceScene(next);
  };

  const pickTool = (t: BoardTool) => {
    setTool(t);
    canvasRef.current?.setTool(t);
  };

  const addNode = () => {
    const at = canvasRef.current?.viewportCenter() ?? { x: 240, y: 160 };
    const count = currentScene().filter((e) => !e.isDeleted && !ghostMark(e) && e.type === "rectangle").length;
    replace(addNodeAt(currentScene(), at, `新节点 ${count + 1}`, () => `node_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`));
  };

  const autoLayout = () => {
    const els = currentScene();
    const next = autoLayoutScene(els, selectionNodeIds(els, canvasRef.current?.getSelectedIds() ?? selected));
    if (next) replace(next);
    else setNotice("当前内容无法自动布局");
  };

  const sendAi = async (action: BoardAiAction) => {
    const def = BOARD_AI_ACTIONS.find((a) => a.id === action)!;
    if (def.needsInput && !aiInput.trim()) {
      setNotice("先用一句话描述要画什么");
      return;
    }
    const els = currentScene();
    const cap = buildBoardCapsule({ doc, scene: els, selectedIds: canvasRef.current?.getSelectedIds() ?? selected, headVersionId });
    setDocsSelectionLabel(cap.label);
    app.setCapsuleDetached(false);
    app.setDocsAiPanelOpen(true);
    const threadId = app.docsAiThreadId || "";
    if (!threadId) {
      setNotice("请先在 AI 面板选择群聊或 Bot，选好后再发送");
      return;
    }
    setMenu(null);
    await app.sendMessage(threadId, buildBoardAiPrompt(action, aiInput), { contextCapsule: toLegacyCapsule(cap), contextCapsules: [cap] });
    setAiInput("");
  };

  const importMermaid = async () => {
    const r = await canvasRef.current?.importMermaid(mermaid);
    if (!r) return;
    if (r.ok) {
      setMenu(null);
      setMermaid("");
    } else setNotice(`Mermaid 导入失败：${r.reason}`);
  };

  const exportAs = async (kind: "svg" | "png") => {
    const handle = canvasRef.current;
    if (!handle) return;
    setMenu(null);
    if (kind === "svg") download(`${safeName(doc.title)}.svg`, new Blob([await handle.exportSvg()], { type: "image/svg+xml" }));
    else download(`${safeName(doc.title)}.png`, await handle.exportPng());
  };

  // close popovers on outside click
  const menuRootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (menuRootRef.current?.contains(t) || isInEditorShellPopover(t)) return;
      setMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const hasSelection = selectionNodeIds(scene, selected).length > 0 || Object.values(selected).some(Boolean);
  const toggle = (m: Exclude<Menu, null>) => setMenu((cur) => (cur === m ? null : m));

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <EditorShellToolbar
        containerRef={menuRootRef}
        className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-1">
          {!readOnly ? (
            <>
              <Button size="xs" variant="secondary" onClick={addNode}>
                <Plus size={12} /> 添加节点
              </Button>
              <span aria-hidden="true" className="mx-1 h-4" style={{ width: 0.5, background: "var(--edge-hairline)" }} />
              {TOOLS.map((t) => (
                <IconButton key={t.id} label={`${t.label} (${t.key})`} size="sm" active={tool === t.id} onClick={() => pickTool(t.id)}>
                  {t.icon}
                </IconButton>
              ))}
              <span aria-hidden="true" className="mx-1 h-4" style={{ width: 0.5, background: "var(--edge-hairline)" }} />
              <IconButton label={roughness ? "手绘风格（点击切换为矢量）" : "矢量风格（点击切换为手绘）"} size="sm" active={roughness === 1} onClick={() => setRoughness(roughness ? 0 : 1)}>
                <Brush size={14} strokeWidth={1.7} />
              </IconButton>
              <IconButton label="吸附对齐" size="sm" active={snap} onClick={() => setSnap(!snap)}>
                <Magnet size={14} strokeWidth={1.7} />
              </IconButton>
              <IconButton label="组合 (⌘G)" size="sm" disabled={!hasSelection} onClick={() => canvasRef.current && sendShortcut("g", false)}>
                <Group size={14} strokeWidth={1.7} />
              </IconButton>
              <IconButton label="取消组合 (⇧⌘G)" size="sm" disabled={!hasSelection} onClick={() => canvasRef.current && sendShortcut("g", true)}>
                <Ungroup size={14} strokeWidth={1.7} />
              </IconButton>
              <IconButton label="自动布局" size="sm" onClick={autoLayout}>
                <LayoutGrid size={14} strokeWidth={1.7} />
              </IconButton>
            </>
          ) : null}
          <IconButton label="适应画布" size="sm" onClick={() => canvasRef.current?.scrollToContent()}>
            <Maximize size={14} strokeWidth={1.7} />
          </IconButton>
        </div>

        <div className="flex items-center gap-1">
          {!readOnly ? (
            <div className="relative">
              <IconButton label="Mermaid 导入" size="sm" active={menu === "mermaid"} onClick={() => toggle("mermaid")}>
                <Workflow size={14} strokeWidth={1.7} />
              </IconButton>
              {menu === "mermaid" ? (
                <EditorShellPopover align="right" className="tp-popover flex w-80 flex-col gap-2 p-3">
                  <textarea
                    aria-label="Mermaid 源码"
                    value={mermaid}
                    onChange={(e) => setMermaid(e.target.value)}
                    placeholder={"flowchart LR\n  A[用户] --> B[网关]"}
                    rows={6}
                    className="w-full resize-none p-2 outline-none"
                    style={{ fontFamily: "var(--font-mono)", fontSize: 12, background: "var(--bg-subtle)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-hairline)", borderRadius: 12 }}
                  />
                  <div className="flex justify-end">
                    <Button size="xs" variant="primary" disabled={!mermaid.trim()} onClick={() => void importMermaid()}>
                      转为白板
                    </Button>
                  </div>
                </EditorShellPopover>
              ) : null}
            </div>
          ) : null}
          <div className="relative">
            <IconButton label="导出" size="sm" active={menu === "export"} onClick={() => toggle("export")}>
              <Download size={14} strokeWidth={1.7} />
            </IconButton>
            {menu === "export" ? (
              <EditorShellPopover align="right" role="menu" className="tp-popover w-44 p-1">
                <MenuItem onClick={() => void exportAs("svg")}>导出 SVG（矢量）</MenuItem>
                <MenuItem onClick={() => void exportAs("png")}>导出 PNG（3× 高清）</MenuItem>
              </EditorShellPopover>
            ) : null}
          </div>
          {!readOnly && !inShell ? (
            <div className="relative">
              <Button size="xs" variant={menu === "ai" ? "primary" : "secondary"} aria-label="AI 白板助手" onClick={() => toggle("ai")}>
                <Sparkles size={12} /> AI
              </Button>
              {menu === "ai" ? (
                <EditorShellPopover align="right" className="tp-popover flex w-80 flex-col gap-2 p-3">
                  <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                    {selectionNodeIds(scene, selected).length ? `针对选中的 ${selectionNodeIds(scene, selected).length} 个节点` : "针对整个白板"} · 改动先进入幽灵层
                  </span>
                  <textarea
                    aria-label="一句话描述"
                    value={aiInput}
                    onChange={(e) => setAiInput(e.target.value)}
                    placeholder="一句话描述，例如：电商下单链路的微服务架构"
                    rows={3}
                    className="w-full resize-none p-2 outline-none"
                    style={{ fontSize: 12.5, background: "var(--bg-subtle)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-hairline)", borderRadius: 12 }}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {BOARD_AI_ACTIONS.map((a) => (
                      <Button key={a.id} size="xs" variant={a.needsInput ? "secondary" : "ghost"} onClick={() => void sendAi(a.id)}>
                        {a.label}
                      </Button>
                    ))}
                  </div>
                </EditorShellPopover>
              ) : null}
            </div>
          ) : null}
        </div>
      </EditorShellToolbar>

      <div className="relative min-h-0 flex-1">
        {canvasOk ? (
          <Suspense fallback={<CanvasNote>正在加载白板…</CanvasNote>}>
            <BoardCanvas
              ref={canvasRef}
              scene={scene}
              readOnly={readOnly}
              theme={app.theme === "dark" ? "dark" : "light"}
              roughness={roughness}
              snap={snap}
              onSceneChange={onSceneChange}
              onSelectionChange={onSelectionChange}
            />
          </Suspense>
        ) : (
          <CanvasNote>当前环境不支持白板画布</CanvasNote>
        )}
        <GhostLayer docId={doc.id} groups={ghostGroups} readOnly={readOnly} />
        {notice ? (
          <div
            role="status"
            className="absolute left-1/2 top-3 z-10 -translate-x-1/2 px-3 py-1.5"
            style={{ fontSize: 12, background: "var(--bg-elevated)", color: "var(--ink-secondary)", border: "0.5px solid var(--edge-strong)", borderRadius: 999, boxShadow: "var(--shadow-popover)" }}
          >
            {notice}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Excalidraw group / ungroup are keyboard actions (⌘G / ⇧⌘G) on the focused canvas. */
function sendShortcut(key: string, shift: boolean) {
  const target = document.querySelector<HTMLElement>(".tp-board .excalidraw");
  if (!target) return;
  const mac = /Mac/i.test(navigator.platform);
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, shiftKey: shift, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
}

function MenuItem({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="tp-press flex w-full cursor-pointer items-center border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
      style={{ fontSize: 12.5, color: "var(--ink-primary)", borderRadius: 8 }}
    >
      {children}
    </button>
  );
}

function CanvasNote({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
      {children}
    </div>
  );
}
