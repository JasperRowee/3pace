/**
 * Excalidraw kernel (MIT), lazy-loaded. Unbounded canvas with zoom / pan, marquee select, grouping, arrow binding
 * (smart connector snapping), object snapping and hand-drawn ⇄ vector strokes. The kernel only sees elements the
 * board model hands it; its own chrome is hidden (see excalidrawTheme.ts) and fonts never leave the app origin.
 */
// raw text (no asset processing): injected with its @font-face rules stripped, see excalidrawTheme.ts
import kernelCss from "@excalidraw/excalidraw/index.css?raw";
import {
  CaptureUpdateAction,
  Excalidraw,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeleted } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { BOARD_FONT_FAMILY, BOARD_INK, BOARD_PAPER, contentBounds, ghostMark, type BoardElement } from "@3pace/shared";
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { normalizeImportedElements } from "./boardModel.ts";
import { ensureBoardTheme } from "./excalidrawTheme.ts";
import { installFontGuard } from "./fontGuard.ts";

export type BoardTool = "selection" | "hand" | "rectangle" | "ellipse" | "diamond" | "arrow" | "line" | "freedraw" | "text";

export interface BoardCanvasHandle {
  setTool(tool: BoardTool): void;
  getScene(): BoardElement[];
  getSelectedIds(): Record<string, boolean>;
  /** `silent`: an external change (server / peer) that must not enter the undo history */
  replaceScene(elements: BoardElement[], opts?: { silent?: boolean }): void;
  viewportCenter(): { x: number; y: number };
  scrollToContent(): void;
  undo(): void;
  redo(): void;
  exportSvg(): Promise<string>;
  exportPng(): Promise<Blob>;
  importMermaid(source: string): Promise<{ ok: true; count: number } | { ok: false; reason: string }>;
}

export interface BoardCanvasProps {
  /** initial scene (live + styled ghosts); later changes go through `replaceScene` */
  scene: BoardElement[];
  readOnly: boolean;
  theme: "light" | "dark";
  roughness: 0 | 1;
  snap: boolean;
  onSceneChange(elements: BoardElement[]): void;
  onSelectionChange(ids: Record<string, boolean>): void;
}

const asBoard = (els: readonly ExcalidrawElement[]) => els as unknown as BoardElement[];
const asKernel = (els: readonly BoardElement[]) => restoreElements(els as unknown as ExcalidrawElement[], null, { refreshDimensions: false, repairBindings: true });

function sendKey(root: HTMLElement | null, key: string, shift: boolean) {
  const target = root?.querySelector<HTMLElement>(".excalidraw") ?? root;
  if (!target) return;
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, shiftKey: shift, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
}

const BoardCanvas = forwardRef<BoardCanvasHandle, BoardCanvasProps>(function BoardCanvas(props, ref) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selectionRef = useRef<string>("");
  const propsRef = useRef(props);
  propsRef.current = props;

  ensureBoardTheme(kernelCss);
  installFontGuard();

  const initialData = useMemo(
    () => ({
      elements: asKernel(props.scene),
      appState: {
        currentItemFontFamily: BOARD_FONT_FAMILY,
        currentItemRoughness: props.roughness,
        currentItemStrokeColor: BOARD_INK,
        currentItemStrokeWidth: 1,
        currentItemRoundness: "round" as const,
        objectsSnapModeEnabled: props.snap,
        viewBackgroundColor: "transparent",
      },
      scrollToContent: true,
    }),
    // initial only; later changes go through updateScene
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    apiRef.current?.updateScene({ appState: { objectsSnapModeEnabled: props.snap }, captureUpdate: CaptureUpdateAction.NEVER });
  }, [props.snap]);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    api.updateScene({ appState: { currentItemRoughness: props.roughness }, captureUpdate: CaptureUpdateAction.NEVER });
  }, [props.roughness]);

  useImperativeHandle(
    ref,
    (): BoardCanvasHandle => ({
      setTool: (tool) => apiRef.current?.setActiveTool({ type: tool }),
      getScene: () => asBoard(apiRef.current?.getSceneElementsIncludingDeleted() ?? []),
      getSelectedIds: () => ({ ...(apiRef.current?.getAppState().selectedElementIds ?? {}) }),
      replaceScene: (elements, opts) => {
        apiRef.current?.updateScene({ elements: asKernel(elements), captureUpdate: opts?.silent ? CaptureUpdateAction.NEVER : CaptureUpdateAction.IMMEDIATELY });
      },
      viewportCenter: () => {
        const s = apiRef.current?.getAppState();
        if (!s) return { x: 0, y: 0 };
        return { x: -s.scrollX + s.width / 2 / s.zoom.value, y: -s.scrollY + s.height / 2 / s.zoom.value };
      },
      scrollToContent: () => apiRef.current?.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9, animate: true }),
      undo: () => sendKey(rootRef.current, "z", false),
      redo: () => sendKey(rootRef.current, "z", true),
      exportSvg: async () => {
        const api = apiRef.current;
        if (!api) return "";
        const svg = await exportToSvg({
          elements: exportable(api),
          appState: { exportBackground: true, viewBackgroundColor: BOARD_PAPER, exportWithDarkMode: false },
          files: null,
          exportPadding: 24,
          skipInliningFonts: true,
        });
        return new XMLSerializer().serializeToString(svg);
      },
      exportPng: async () => {
        const api = apiRef.current;
        if (!api) return new Blob();
        return exportToBlob({
          elements: exportable(api),
          appState: { exportBackground: true, viewBackgroundColor: BOARD_PAPER, exportWithDarkMode: false, exportScale: 3 },
          files: null,
          mimeType: "image/png",
          exportPadding: 24,
          getDimensions: (w: number, h: number) => ({ width: w * 3, height: h * 3, scale: 3 }),
        });
      },
      importMermaid: async (source) => {
        const api = apiRef.current;
        if (!api) return { ok: false, reason: "画布未就绪" };
        try {
          const { parseMermaidToExcalidraw } = await import("@excalidraw/mermaid-to-excalidraw");
          const { elements: skeleton } = await parseMermaidToExcalidraw(source.slice(0, 20_000), { themeVariables: { fontSize: "16px" } });
          const raw = asBoard(convertToExcalidrawElements(skeleton, { regenerateIds: true })).filter((e) => (e.type as string) !== "image");
          const scene = asBoard(api.getSceneElementsIncludingDeleted());
          const taken = new Set(scene.map((e) => e.id));
          const stamp = Date.now().toString(36);
          const imported = normalizeImportedElements(raw, taken, (i) => `mm_${stamp}_${i}`);
          const live = scene.filter((e) => !e.isDeleted);
          const at = contentBounds(live);
          const from = contentBounds(imported);
          if (at && from) for (const e of imported) Object.assign(e, { x: e.x - from.minX + at.maxX + 120, y: e.y - from.minY + at.minY });
          api.updateScene({ elements: asKernel([...scene, ...imported]), captureUpdate: CaptureUpdateAction.IMMEDIATELY });
          api.scrollToContent(imported as unknown as ExcalidrawElement[], { fitToViewport: true, viewportZoomFactor: 0.8, animate: true });
          return { ok: true, count: imported.length };
        } catch (err) {
          return { ok: false, reason: err instanceof Error ? err.message.slice(0, 200) : "Mermaid 解析失败" };
        }
      },
    }),
    [],
  );

  // stable kernel props: the kernel reports onChange after every one of its renders
  const onApi = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
  }, []);
  const onChange = useCallback((elements: readonly ExcalidrawElement[], appState: AppState) => {
    const sel = Object.keys(appState.selectedElementIds)
      .filter((id) => appState.selectedElementIds[id])
      .sort()
      .join(",");
    if (sel !== selectionRef.current) {
      selectionRef.current = sel;
      propsRef.current.onSelectionChange({ ...appState.selectedElementIds });
    }
    propsRef.current.onSceneChange(asBoard(elements));
  }, []);
  const onLinkOpen = useCallback((_el: unknown, ev: { preventDefault(): void }) => ev.preventDefault(), []);

  return (
    <div ref={rootRef} className="tp-board absolute inset-0">
      <Excalidraw
        excalidrawAPI={onApi}
        initialData={initialData}
        theme={props.theme}
        viewModeEnabled={props.readOnly}
        langCode="zh-CN"
        handleKeyboardGlobally={false}
        autoFocus={false}
        detectScroll
        UIOptions={UI_OPTIONS}
        onChange={onChange}
        onLinkOpen={onLinkOpen}
      />
    </div>
  );
});

const UI_OPTIONS = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false as const,
    loadScene: false,
    saveToActiveFile: false,
    toggleTheme: false,
    saveAsImage: false,
  },
  tools: { image: false },
};

function exportable(api: ExcalidrawImperativeAPI): NonDeleted<ExcalidrawElement>[] {
  return api.getSceneElements().filter((e) => !ghostMark(e as unknown as BoardElement)) as NonDeleted<ExcalidrawElement>[];
}

export default memo(BoardCanvas);
