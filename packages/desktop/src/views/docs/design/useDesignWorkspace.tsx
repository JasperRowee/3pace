/**
 * Shared host for the vector design editor and the image editor: one DesignSession (scene + command stack), one
 * konva stage, selection / tool / page state, the IME-safe inline text editor and canvas shortcuts. History is
 * returned for the host to publish to the 44px shell (the shell owns ⌘Z / ⇧⌘Z).
 */
import { childrenOf, isContainer, newId, sortedPages, type AABB, type DesignOp } from "@3pace/canvas-core";
import { mountDesignStage, type DesignStage, type DesignTool, type OpsMeta } from "@3pace/canvas-core/render";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { isTypingTarget, resolveDesignShortcut, textEditKeyAction } from "./designKeys.ts";
import type { ApplyMeta } from "./designSession.ts";
import type { ApplyResult, DesignScene } from "@3pace/canvas-core";

/**
 * What the workspace needs from its session: the design editor's DesignSession, or the slide editor's SlideSession
 * (which edits the current slide's artboard through the same stage).
 */
export interface DesignWorkspaceSession {
  readonly scene: DesignScene;
  apply(ops: DesignOp[], meta: ApplyMeta): ApplyResult;
  sealGesture(): void;
  undo(): boolean;
  redo(): boolean;
  history(): { canUndo: boolean; canRedo: boolean; size: number };
}
import { readStageTheme, watchTheme } from "./designTheme.ts";

export interface DesignWorkspaceOptions {
  session: DesignWorkspaceSession;
  readOnly: boolean;
  urlFor: (attachmentId: string) => string | null;
  assetsVersion: number;
  /** after every successful change of the scene (apply / undo / redo) */
  onChanged: (reason: "edit" | "undo" | "redo") => void;
  onCrop?: (imageId: string, crop: AABB) => void;
  rulers?: boolean;
  /** first fit target (artboard id) */
  fitTo?: string;
}

export function useDesignWorkspace(opts: DesignWorkspaceOptions) {
  const { session, readOnly } = opts;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<DesignStage | null>(null);
  const [version, setVersion] = useState(0);
  const [selection, setSelectionState] = useState<string[]>([]);
  const [tool, setToolState] = useState<DesignTool>("select");
  const [pageId, setPageId] = useState<string | null>(() => sortedPages(session.scene)[0]?.id ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [textEdit, setTextEdit] = useState<{ id: string; rect: AABB; value: string } | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((m) => (m === msg ? null : m)), 2600);
  }, []);

  const bump = useCallback((reason: "edit" | "undo" | "redo") => {
    setVersion((v) => v + 1);
    optsRef.current.onChanged(reason);
  }, []);

  const applyOps = useCallback(
    (ops: DesignOp[], meta: OpsMeta) => {
      if (ops.length === 0) {
        session.sealGesture();
        return true;
      }
      if (optsRef.current.readOnly) return false;
      const res = session.apply(ops, meta);
      if (!res.ok) {
        flash(res.code === "LOCKED" ? "图层已锁定" : `无法应用：${res.reason}`);
        stageRef.current?.setScene(session.scene, pageId ?? undefined); // snap konva back to the model
        return false;
      }
      if (meta.select) setSelectionState(meta.select.filter((id) => session.scene.nodes.has(id)));
      bump("edit");
      return true;
    },
    [bump, flash, pageId, session],
  );
  const applyRef = useRef(applyOps);
  applyRef.current = applyOps;

  const undo = useCallback(() => {
    if (session.undo()) bump("undo");
  }, [bump, session]);
  const redo = useCallback(() => {
    if (session.redo()) bump("redo");
  }, [bump, session]);

  const h = session.history();
  /** For the host's `useEditorShellHistory` (the 44px shell owns ⌘Z / ⇧⌘Z and the undo buttons). */
  const history = { canUndo: !readOnly && h.canUndo, canRedo: !readOnly && h.canRedo, onUndo: undo, onRedo: redo };

  // mount the konva stage once per session
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const stage = mountDesignStage({
      container: el,
      theme: readStageTheme(),
      readOnly,
      rulers: opts.rulers !== false,
      assetUrl: (a) => optsRef.current.urlFor(a.attachmentId),
      onOps: (ops, meta) => void applyRef.current(ops, meta),
      onSelectionChange: (ids) => setSelectionState(ids),
      onTextEdit: (id, rect) => {
        const n = session.scene.nodes.get(id);
        if (n?.type === "text") setTextEdit({ id, rect, value: n.text });
      },
      onCrop: (imageId, crop) => optsRef.current.onCrop?.(imageId, crop),
      onToolDone: () => {
        setToolState("select");
        stage.setTool("select");
      },
    });
    stageRef.current = stage;
    stage.setScene(session.scene, pageId ?? undefined);
    requestAnimationFrame(() => stage.fit(optsRef.current.fitTo ?? "page"));
    const ro = new ResizeObserver(() => stage.resize(el.clientWidth, el.clientHeight));
    ro.observe(el);
    const unwatch = watchTheme((t) => stage.setTheme(t));
    const seal = () => session.sealGesture();
    window.addEventListener("pointerup", seal);
    return () => {
      window.removeEventListener("pointerup", seal);
      unwatch();
      ro.disconnect();
      stage.destroy();
      stageRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  useEffect(() => {
    stageRef.current?.setReadOnly(readOnly);
  }, [readOnly]);

  // scene / page / assets → stage
  useEffect(() => {
    if (pageId && !session.scene.pages.has(pageId)) {
      setPageId(sortedPages(session.scene)[0]?.id ?? null);
      return;
    }
    stageRef.current?.setScene(session.scene, pageId ?? undefined);
    setSelectionState((sel) => sel.filter((id) => session.scene.nodes.has(id)));
  }, [version, pageId, session, opts.assetsVersion]);

  useEffect(() => {
    stageRef.current?.setSelection(selection);
  }, [selection, version]);

  const setTool = useCallback((t: DesignTool) => {
    setToolState(t);
    stageRef.current?.setTool(t);
  }, []);

  const select = useCallback((ids: string[], additive = false) => {
    // additive (⇧ / ⌘ click in the layer tree) toggles the clicked layers
    setSelectionState((cur) => {
      if (!additive) return ids;
      const all = ids.every((id) => cur.includes(id));
      return all ? cur.filter((id) => !ids.includes(id)) : [...cur, ...ids.filter((id) => !cur.includes(id))];
    });
  }, []);

  /** Replace the scene from outside (AI write, version restore): keeps page + valid selection. */
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  // canvas shortcuts (⌘Z stays with the shell)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = rootRef.current;
      if (!root) return;
      const active = document.activeElement;
      if (active && active !== document.body && !root.contains(active)) return;
      const sc = resolveDesignShortcut(e, { typing: isTypingTarget(e.target) });
      if (!sc) return;
      const scene = session.scene;
      const sel = selectionRef.current.filter((id) => scene.nodes.has(id));
      const stage = stageRef.current;
      switch (sc.kind) {
        case "tool":
          if (readOnly && sc.tool !== "select" && sc.tool !== "hand") return;
          setTool(sc.tool);
          break;
        case "escape":
          stage?.cancelDraft();
          setTool("select");
          setSelectionState([]);
          break;
        case "delete":
          if (!sel.length) return;
          applyRef.current(sel.map((id) => ({ op: "delete_node", id })), { label: "删除", select: [] });
          break;
        case "duplicate": {
          if (!sel.length) return;
          const ids = sel.map(() => newId("nd"));
          applyRef.current(sel.map((id, i) => ({ op: "duplicate", id, newId: ids[i]!, dx: 16, dy: 16 })), { label: "复制", select: ids });
          break;
        }
        case "group":
        case "frame-selection": {
          if (!sel.length) return;
          const id = newId("nd");
          applyRef.current([{ op: "create_frame_from_selection", ids: sel, id, kind: sc.kind === "group" ? "group" : "frame" }], { label: sc.kind === "group" ? "编组" : "创建画板", select: [id] });
          break;
        }
        case "select-all": {
          const parent = sel[0] ? scene.nodes.get(sel[0])?.parentId : pageId;
          if (!parent) return;
          setSelectionState(childrenOf(scene, parent).filter((n) => n.visible && !n.locked).map((n) => n.id));
          break;
        }
        case "nudge":
          if (!sel.length) return;
          applyRef.current(
            sel.map((id) => {
              const n = scene.nodes.get(id)!;
              return { op: "set_props", id, props: { x: n.x + sc.dx, y: n.y + sc.dy } };
            }),
            { label: "微移", mergeKey: `nudge:${sel.join(",")}` },
          );
          break;
        case "zoom":
          if (!stage) return;
          if (sc.to === "fit") stage.fit("page");
          else if (sc.to === "100") stage.setViewport({ ...stage.getViewport(), zoom: 1 });
          else stage.zoomBy(sc.to === "in" ? 1.25 : 0.8);
          break;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageId, readOnly, session, setTool]);

  const commitText = useCallback(
    (value: string) => {
      const t = textEdit;
      setTextEdit(null);
      if (!t) return;
      const n = session.scene.nodes.get(t.id);
      if (n?.type === "text" && value !== n.text) applyRef.current([{ op: "set_props", id: t.id, props: { text: value.slice(0, 20000) } }], { label: "编辑文字" });
    },
    [session, textEdit],
  );

  const textOverlay: ReactNode = textEdit
    ? (() => {
        const n = session.scene.nodes.get(textEdit.id);
        if (!n || n.type !== "text") return null;
        const zoom = stageRef.current?.getViewport().zoom ?? 1;
        return (
          <textarea
            autoFocus
            aria-label="编辑文字"
            defaultValue={textEdit.value}
            onBlur={(e) => commitText(e.currentTarget.value)}
            onKeyDown={(e) => {
              const action = textEditKeyAction(e.nativeEvent);
              if (action === "commit") {
                e.preventDefault();
                commitText(e.currentTarget.value);
              } else if (action === "cancel") {
                e.preventDefault();
                setTextEdit(null);
              }
              e.stopPropagation();
            }}
            className="absolute z-10 resize-none border-0 p-0 outline-none"
            style={{
              left: textEdit.rect.x,
              top: textEdit.rect.y,
              width: Math.max(40, textEdit.rect.w + 8),
              height: Math.max(24, textEdit.rect.h + 8),
              fontFamily: `"${n.fontFamily}", "PingFang SC", sans-serif`,
              fontSize: n.fontSize * zoom,
              fontWeight: n.fontWeight,
              fontStyle: n.italic ? "italic" : "normal",
              lineHeight: n.lineHeight,
              letterSpacing: n.letterSpacing * zoom,
              textAlign: n.align,
              color: n.fills[0]?.color ?? "var(--ink-primary)",
              background: "var(--bg-elevated)",
              boxShadow: "0 0 0 1px var(--ink-primary)",
            }}
          />
        );
      })()
    : null;

  /** Inserts a node at the centre of the current view (inside the artboard under it, else the page). */
  const insertNode = useCallback(
    (node: Record<string, unknown>, label: string) => {
      const stage = stageRef.current;
      const scene = session.scene;
      if (!stage || !pageId) return;
      const vp = stage.getViewport();
      const el = containerRef.current;
      const cx = ((el?.clientWidth ?? 800) / 2 - vp.x) / vp.zoom;
      const cy = ((el?.clientHeight ?? 600) / 2 - vp.y) / vp.zoom;
      const frame = childrenOf(scene, pageId)
        .filter((f) => f.type === "frame")
        .reverse()
        .find((f) => cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h);
      const parent = frame && isContainer(frame) ? frame : null;
      const w = Number(node.w ?? 100);
      const hgt = Number(node.h ?? 100);
      const id = String(node.id ?? newId("nd"));
      applyRef.current(
        [{ op: "create_node", node: { ...node, id, parentId: parent?.id ?? pageId, x: Math.round(cx - (parent?.x ?? 0) - w / 2), y: Math.round(cy - (parent?.y ?? 0) - hgt / 2) } }],
        { label, select: [id] },
      );
    },
    [pageId, session],
  );

  return {
    rootRef,
    containerRef,
    stageRef,
    version,
    selection,
    select,
    setSelection: setSelectionState,
    tool,
    setTool,
    pageId,
    setPageId,
    applyOps,
    undo,
    redo,
    history,
    refresh,
    notice,
    flash,
    textOverlay,
    insertNode,
  };
}
