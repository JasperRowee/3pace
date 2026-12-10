/**
 * Bridge between the unified EditorShell and the editor mounted beneath it.
 * Editors keep their own undo/redo stacks and simply publish them with `useEditorShellHistory`;
 * the shell renders the single canonical Undo/Redo pair (DESIGN.md §6: no duplicate toolbar buttons).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@3pace/ui";

export interface EditorShellHistoryRegistration {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Editor-local debounce in flight (not yet handed to the save queue) */
  saving?: boolean;
}

type Publish = (reg: EditorShellHistoryRegistration | null) => void;

const EditorShellBridgeContext = createContext<Publish | null>(null);

export const EMPTY_SHELL_HISTORY: EditorShellHistoryRegistration = {
  canUndo: false,
  canRedo: false,
  onUndo: () => {},
  onRedo: () => {},
};

/** Owner side (DocsWorkspaceView): returns the active registration and a provider to wrap the editor. */
export function useEditorShellHistoryHost(): {
  history: EditorShellHistoryRegistration;
  Provider: (props: { children: ReactNode }) => ReactNode;
} {
  const [history, setHistory] = useState<EditorShellHistoryRegistration>(EMPTY_SHELL_HISTORY);
  const publish = useCallback<Publish>((reg) => setHistory(reg ?? EMPTY_SHELL_HISTORY), []);
  const Provider = useMemo(
    () =>
      function EditorShellBridgeProvider({ children }: { children: ReactNode }) {
        return <EditorShellBridgeContext.Provider value={publish}>{children}</EditorShellBridgeContext.Provider>;
      },
    [publish],
  );
  return { history, Provider };
}

/** Editor side: publish undo/redo availability; handlers are read through a ref so they never go stale. */
export function useEditorShellHistory(reg: EditorShellHistoryRegistration): void {
  const publish = useContext(EditorShellBridgeContext);
  const handlers = useRef(reg);
  handlers.current = reg;
  useEffect(() => {
    if (!publish) return;
    publish({
      canUndo: reg.canUndo,
      canRedo: reg.canRedo,
      onUndo: () => handlers.current.onUndo(),
      onRedo: () => handlers.current.onRedo(),
      saving: reg.saving ?? false,
    });
  }, [publish, reg.canUndo, reg.canRedo, reg.saving]);
  useEffect(() => {
    if (!publish) return;
    return () => publish(null);
  }, [publish]);
}

/* ------------------------------------------------------------------ */
/* toolbar slot                                                       */
/* ------------------------------------------------------------------ */

/**
 * The shell's toolbar slot. `undefined` = not rendered inside an EditorShell;
 * `null` = inside a shell whose slot element is not mounted yet.
 */
export const EditorShellToolbarSlotContext = createContext<HTMLElement | null | undefined>(undefined);

/** Optional mount-registration hook so EditorShell only shows its 38px toolbar sub-bar when an editor mounts tools. */
export const EditorShellToolbarPresenceContext = createContext<(() => () => void) | null>(null);

/**
 * Editor-specific tools. Inside EditorShell they are portaled into the dedicated 38px toolbar sub-bar;
 * rendered standalone (tests, previews) they fall back to a regular row with `className` / `style`.
 */
export function EditorShellToolbar({
  children,
  className,
  style,
  containerRef,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Ref to the element that actually contains the tools (portal wrapper or fallback row), e.g. for outside-click. */
  containerRef?: Ref<HTMLDivElement>;
}): ReactNode {
  const slot = useContext(EditorShellToolbarSlotContext);
  const registerToolbar = useContext(EditorShellToolbarPresenceContext);
  useLayoutEffect(() => {
    if (!registerToolbar) return;
    return registerToolbar();
  }, [registerToolbar]);
  if (slot === undefined) {
    return (
      <div ref={containerRef} className={className} style={style}>
        {children}
      </div>
    );
  }
  if (!slot) return null;
  return createPortal(
    <div
      ref={containerRef}
      data-editor-shell-tools="true"
      className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 whitespace-nowrap [&>*]:shrink-0 [&>*]:flex-nowrap"
    >
      {children}
    </div>,
    slot,
  );
}

/** True when rendered inside an EditorShell (tools go to the shell bar). */
export function useInEditorShell(): boolean {
  return useContext(EditorShellToolbarSlotContext) !== undefined;
}

/* ------------------------------------------------------------------ */
/* popover layer                                                      */
/* ------------------------------------------------------------------ */

/**
 * Shell-level layer (outside the horizontally scrolling toolbar slot) that tool popovers portal into, so a
 * scroll container never clips them. `undefined` = not inside an EditorShell.
 */
export const EditorShellPopoverLayerContext = createContext<HTMLElement | null | undefined>(undefined);

const POPOVER_ATTR = "data-editor-shell-popover";

/** For outside-click handlers: true when `node` sits inside a (portaled) EditorShellPopover. */
export function isInEditorShellPopover(node: EventTarget | Node | null | undefined): boolean {
  if (!node || typeof (node as Node).nodeType !== "number") return false;
  const el = (node as Node).nodeType === 1 ? (node as Element) : (node as Node).parentElement;
  return Boolean(el?.closest(`[${POPOVER_ATTR}]`));
}

interface PopoverPosition {
  top: number;
  left?: number;
  right?: number;
}

/**
 * Dropdown anchored to its nearest parent element (the `relative` wrapper around the trigger). Inside the
 * shell it renders in the popover layer, positioned from the anchor's rect and kept in sync while the toolbar
 * scrolls / the window resizes; standalone it is a plain `absolute top-full` element as before.
 */
export function EditorShellPopover({
  align = "left",
  role,
  className,
  style,
  popoverRef,
  children,
}: {
  align?: "left" | "right";
  role?: string;
  className?: string;
  style?: CSSProperties;
  popoverRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}): ReactNode {
  const layer = useContext(EditorShellPopoverLayerContext);
  const markerRef = useRef<HTMLSpanElement | null>(null);
  const [pos, setPos] = useState<PopoverPosition | null>(null);

  useLayoutEffect(() => {
    if (!layer) return;
    const update = () => {
      const anchor = markerRef.current?.parentElement;
      if (!anchor) return;
      const a = anchor.getBoundingClientRect();
      const l = layer.getBoundingClientRect();
      // Drop below the toolbar sub-bar (or 44px top bar) so the menu never overlaps its hairline.
      const bar = anchor.closest("[data-editor-shell-toolbar-bar], [data-editor-shell-bar]");
      const floor = bar ? bar.getBoundingClientRect().bottom + 4 : a.bottom + 6;
      const top = Math.max(a.bottom + 6, floor) - l.top;
      setPos(align === "right" ? { top, right: l.right - a.right } : { top, left: a.left - l.left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [layer, align]);

  if (layer === undefined) {
    return (
      <div
        ref={popoverRef}
        role={role}
        {...{ [POPOVER_ATTR]: "inline" }}
        className={cn("absolute top-full z-50 mt-1.5", align === "right" ? "right-0" : "left-0", className)}
        style={style}
      >
        {children}
      </div>
    );
  }
  return (
    <>
      <span ref={markerRef} hidden aria-hidden="true" />
      {layer
        ? createPortal(
            <div
              ref={popoverRef}
              role={role}
              {...{ [POPOVER_ATTR]: "layer" }}
              className={cn("pointer-events-auto", className)}
              style={{
                ...style,
                position: "absolute",
                top: pos ? `${pos.top}px` : 0,
                ...(pos?.right !== undefined ? { right: `${pos.right}px` } : { left: `${pos?.left ?? 0}px` }),
                visibility: pos ? undefined : "hidden",
                zIndex: 60,
              }}
            >
              {children}
            </div>,
            layer,
          )
        : null}
    </>
  );
}
