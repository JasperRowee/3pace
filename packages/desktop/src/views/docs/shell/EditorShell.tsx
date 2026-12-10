/**
 * Track 0 unified editor chrome: responsive 2-row Swiss monochrome chrome shared by all editors.
 * Row 1 (44px): [tree][back] │ title · kind (flexible) │ save · undo redo · versions · share · AI(n) · more
 * Row 2 (38px, on-demand): full-width horizontally scrollable editor toolbar slot (zero clipping at 960px–2560px)
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, History, Lock, MessageSquareShare, MoreHorizontal, PanelLeft, Redo2, Share2, Undo2 } from "lucide-react";
import type { EditorSaveState, EditorShellMoreAction, EditorShellProps } from "@3pace/shared";
import { IconButton, cn } from "@3pace/ui";
import {
  EditorShellPopoverLayerContext,
  EditorShellToolbarPresenceContext,
  EditorShellToolbarSlotContext,
} from "./editorShellBridge";

/** Top title & shell-actions bar height. */
export const EDITOR_SHELL_BAR_HEIGHT = 44;
/** Dedicated editor-specific toolbar sub-bar height (shown only when an editor mounts tools). */
export const EDITOR_SHELL_TOOLBAR_HEIGHT = 38;

export interface EditorShellViewProps extends EditorShellProps {
  /** Short kind label, e.g. "文档" / "表格" */
  kindLabel?: string;
  /** Muted meta text after the kind label (owner / project) */
  metaText?: string | null;
  /** Back button label (parent folder name) */
  backLabel?: string;
  /** Live title typing (debounced saves upstream); commit still goes through onTitleCommit */
  onTitleInput?: (next: string) => void;
  /** Editor-specific tools rendered in the center slot */
  toolbar?: ReactNode;
  children?: ReactNode;
}

/* ------------------------------------------------------------------ */
/* pure helpers                                                       */
/* ------------------------------------------------------------------ */

export function describeSaveState(save: EditorSaveState): { label: string; tone: string; retry: boolean } {
  switch (save.status) {
    case "saving":
      return { label: "保存中…", tone: "var(--ink-muted)", retry: false };
    case "error":
      return { label: "保存失败", tone: "var(--status-danger)", retry: true };
    default:
      return { label: "已保存", tone: "var(--ink-tertiary)", retry: false };
  }
}

export type ShellShortcut = "undo" | "redo" | "versions" | "close_ai";

export interface ShellKeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
  /** True when focus is in an input/textarea/contentEditable that owns native undo */
  targetIsTextInput: boolean;
}

/** Shell-level shortcuts. Editors that already handled the key (preventDefault) and native text undo win. */
export function resolveShellShortcut(e: ShellKeyEventLike): ShellShortcut | null {
  if (e.defaultPrevented || e.isComposing) return null;
  if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) return "close_ai";
  const mod = e.metaKey || e.ctrlKey;
  if (!mod || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (key === "h" && e.shiftKey) return "versions";
  if (e.targetIsTextInput) return null;
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  if (key === "y" && !e.shiftKey) return "redo";
  return null;
}

export function isTextInputTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== "string") return false;
  const el = target as HTMLElement;
  const tag = el.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable === true;
}

/* ------------------------------------------------------------------ */
/* pieces                                                             */
/* ------------------------------------------------------------------ */

export function SaveIndicator({ save, onRetry }: { save: EditorSaveState; onRetry?: () => void }) {
  const d = describeSaveState(save);
  return (
    <span
      role={save.status === "error" ? "alert" : "status"}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tp-tabular"
      style={{ fontSize: 11.5, color: d.tone }}
      title={save.status === "error" && save.error ? save.error : undefined}
    >
      {d.label}
      {d.retry && onRetry ? (
        <>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => onRetry()}
            className="cursor-pointer border-0 bg-transparent p-0 underline underline-offset-2"
            style={{ fontSize: 11.5, color: "var(--status-danger)" }}
          >
            重试
          </button>
        </>
      ) : null}
    </span>
  );
}

function MoreMenu({ actions }: { actions: EditorShellMoreAction[] }) {
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setConfirmId(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);
  if (actions.length === 0) return null;
  return (
    <div ref={rootRef} className="relative">
      <IconButton label="更多" size="sm" active={open} onClick={() => setOpen((v) => !v)}>
        <MoreHorizontal size={14} strokeWidth={1.7} />
      </IconButton>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-[30px] min-w-[168px] rounded-[12px] p-1"
          style={{
            zIndex: "var(--z-popover)" as unknown as number,
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          {actions.map((a) => {
            const confirming = confirmId === a.id;
            return (
              <button
                key={a.id}
                type="button"
                role="menuitem"
                className="tp-press flex w-full cursor-pointer items-center rounded-[6px] border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 12.5, color: a.danger ? "var(--status-danger)" : "var(--ink-secondary)" }}
                onClick={() => {
                  if (a.danger && !confirming) {
                    setConfirmId(a.id);
                    return;
                  }
                  setOpen(false);
                  setConfirmId(null);
                  a.onSelect();
                }}
              >
                {confirming ? `再次点击确认${a.label}` : a.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

const Divider = () => <span aria-hidden="true" className="mx-0.5 h-3.5 w-[0.5px] shrink-0" style={{ background: "var(--edge-hairline)" }} />;

/* ------------------------------------------------------------------ */
/* shell                                                              */
/* ------------------------------------------------------------------ */

/** Generous upper bound of the title column in the clean 44px top bar (tools live in the 38px sub-bar). */
export const TITLE_MAX_WIDTH = "min(560px, 60vw)";

/**
 * Keyboard reachability: when Tab lands on a tool that is (partly) scrolled out of the toolbar slot,
 * scroll the slot just enough to show it. Native listeners: the tools are portaled into the slot, so React
 * synthetic events bubble to the editor, not to the slot element.
 */
export function scrollToolIntoView(slot: HTMLElement, target: EventTarget | null): void {
  if (!(target instanceof Element) || target === slot || !slot.contains(target)) return;
  const s = slot.getBoundingClientRect();
  const r = target.getBoundingClientRect();
  const pad = 8;
  if (r.right > s.right) slot.scrollLeft += r.right - s.right + pad;
  else if (r.left < s.left) slot.scrollLeft -= s.left - r.left + pad;
}

function useScrollableToolbar(slot: HTMLElement | null): void {
  useEffect(() => {
    if (!slot) return;
    const onFocusIn = (e: FocusEvent) => scrollToolIntoView(slot, e.target);
    // Mouse wheels without a horizontal axis still scroll the overflowing toolbar.
    const onWheel = (e: WheelEvent) => {
      if (e.deltaX !== 0 || e.deltaY === 0 || slot.scrollWidth <= slot.clientWidth) return;
      slot.scrollLeft += e.deltaY;
    };
    slot.addEventListener("focusin", onFocusIn);
    slot.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      slot.removeEventListener("focusin", onFocusIn);
      slot.removeEventListener("wheel", onWheel);
    };
  }, [slot]);
}

export function EditorShell(props: EditorShellViewProps) {
  const {
    title,
    titleEditable,
    readOnly,
    readOnlyReason,
    save,
    history,
    pendingReviewCount,
    aiPanelOpen,
    treeOpen,
    onTitleCommit,
    onTitleInput,
    onToggleTree,
    onBack,
    onToggleAi,
    onOpenVersions,
    onOpenShare,
    onRetrySave,
    moreActions,
    kindLabel,
    metaText,
    backLabel,
    toolbar,
    children,
  } = props;

  const [draft, setDraft] = useState(title);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
  const [popoverLayer, setPopoverLayer] = useState<HTMLElement | null>(null);
  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);
  const [mountedToolbarCount, setMountedToolbarCount] = useState(0);
  const registerToolbar = useCallback(() => {
    setMountedToolbarCount((c) => c + 1);
    return () => setMountedToolbarCount((c) => Math.max(0, c - 1));
  }, []);
  const hasToolbar = Boolean(toolbar) || mountedToolbarCount > 0;
  useScrollableToolbar(slotEl);
  const editingRef = useRef(false);
  useEffect(() => {
    if (!editingRef.current) setDraft(title);
  }, [title]);

  // Shell-level shortcuts (editors that handle the key themselves call preventDefault first).
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = resolveShellShortcut({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        defaultPrevented: e.defaultPrevented,
        isComposing: e.isComposing,
        targetIsTextInput: isTextInputTarget(e.target),
      });
      if (!action) return;
      const p = latest.current;
      if (action === "undo" && p.history.canUndo && !p.readOnly) {
        e.preventDefault();
        p.history.onUndo();
      } else if (action === "redo" && p.history.canRedo && !p.readOnly) {
        e.preventDefault();
        p.history.onRedo();
      } else if (action === "versions") {
        e.preventDefault();
        p.onOpenVersions();
      } else if (action === "close_ai" && p.aiPanelOpen) {
        p.onToggleAi();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commitTitle = () => {
    editingRef.current = false;
    const next = draft.trim();
    if (next && next !== title) onTitleCommit(next);
    else setDraft(title);
  };

  return (
    <div data-editor-shell="true" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <header
        data-editor-shell-bar="true"
        className="app-drag-region grid h-11 shrink-0 items-center gap-2 px-3"
        style={{
          height: EDITOR_SHELL_BAR_HEIGHT,
          // tree/back · title & meta (flexible, never crushed) · shell actions
          gridTemplateColumns: "auto minmax(120px, 1fr) auto",
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="app-no-drag flex items-center gap-0.5">
          <IconButton label={treeOpen ? "收起导航栏" : "展开导航栏"} size="sm" active={treeOpen} onClick={onToggleTree}>
            <PanelLeft size={14} strokeWidth={1.7} />
          </IconButton>
          <button
            type="button"
            title={backLabel ? `返回「${backLabel}」(⌘[)` : "返回文件 (⌘[)"}
            aria-label={backLabel ? `返回「${backLabel}」(⌘[)` : "返回文件 (⌘[)"}
            onClick={onBack}
            className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-transparent px-2 transition-colors hover:bg-[var(--bg-subtle)]"
            style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}
          >
            <ArrowLeft size={13.5} strokeWidth={1.8} />
            <span className="max-w-[110px] truncate">{backLabel ? `返回 ${backLabel}` : "返回文件"}</span>
          </button>
          <Divider />
        </div>

        <div
          data-editor-shell-title="true"
          className="app-no-drag flex min-w-0 items-center gap-2 overflow-hidden"
          style={{ maxWidth: TITLE_MAX_WIDTH }}
        >
          {titleEditable && !readOnly ? (
            <input
              type="text"
              aria-label="标题"
              value={draft}
              onFocus={() => {
                editingRef.current = true;
              }}
              onChange={(e) => {
                setDraft(e.target.value);
                onTitleInput?.(e.target.value);
              }}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  editingRef.current = false;
                  setDraft(title);
                  e.currentTarget.blur();
                }
              }}
              size={Math.max(4, Math.min(36, draft.length + 2))}
              className="min-w-0 shrink truncate rounded-[7px] border-0 bg-transparent px-1.5 py-0.5 outline-none transition-colors hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-subtle)]"
              style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-0.015em", color: "var(--ink-primary)", maxWidth: 420 }}
            />
          ) : (
            <span
              className="min-w-0 truncate px-1.5"
              style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-0.015em", color: "var(--ink-primary)" }}
              title={title}
            >
              {title}
            </span>
          )}
          {kindLabel ? (
            <span className="shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              {kindLabel}
            </span>
          ) : null}
          {metaText ? (
            <span className="hidden min-w-0 truncate lg:inline" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              · {metaText}
            </span>
          ) : null}
          {readOnly ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[2px]"
              style={{ fontSize: 11, color: "var(--ink-tertiary)", background: "var(--bg-subtle)" }}
              title={readOnlyReason === "remote" ? "远端共享文档" : readOnlyReason === "trashed" ? "已移入回收站" : "只读共享"}
            >
              <Lock size={11} strokeWidth={1.8} />
              只读
            </span>
          ) : null}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-0.5">
          <SaveIndicator save={save} onRetry={readOnly ? undefined : onRetrySave} />
          <Divider />
          <IconButton label="撤销 (⌘Z)" size="sm" disabled={readOnly || !history.canUndo} onClick={history.onUndo}>
            <Undo2 size={14} strokeWidth={1.7} />
          </IconButton>
          <IconButton label="重做 (⇧⌘Z)" size="sm" disabled={readOnly || !history.canRedo} onClick={history.onRedo}>
            <Redo2 size={14} strokeWidth={1.7} />
          </IconButton>
          <IconButton label="版本历史 (⇧⌘H)" size="sm" onClick={onOpenVersions}>
            <History size={14} strokeWidth={1.7} />
          </IconButton>
          {onOpenShare ? (
            <IconButton label="分享 / 权限" size="sm" onClick={onOpenShare}>
              <Share2 size={14} strokeWidth={1.7} />
            </IconButton>
          ) : null}
          <IconButton
            label={pendingReviewCount > 0 ? `问 AI · ${pendingReviewCount} 处待审` : "问 AI"}
            size="sm"
            active={aiPanelOpen}
            badge={pendingReviewCount > 0 ? pendingReviewCount : undefined}
            onClick={onToggleAi}
            className={cn("relative")}
          >
            <MessageSquareShare size={14} strokeWidth={1.7} />
          </IconButton>
          <MoreMenu actions={moreActions} />
        </div>
      </header>
      {/* Dedicated 38px hairline editor toolbar sub-bar: shown only when an editor mounts tools or passes toolbar */}
      <div
        data-editor-shell-toolbar-bar="true"
        className={cn("flex shrink-0 items-center px-3", !hasToolbar && "hidden")}
        style={{
          height: EDITOR_SHELL_TOOLBAR_HEIGHT,
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div
          ref={setSlotEl}
          data-editor-shell-slot="true"
          className="app-no-drag no-scrollbar flex h-full min-w-0 flex-1 items-center gap-1"
          // Full-width single row that scrolls horizontally on very narrow viewports; popovers live in the shell
          // popover layer (outside this scroll container) so they are never clipped.
          style={{ overflowX: "auto", overflowY: "hidden", scrollbarWidth: "none", overscrollBehaviorX: "contain" }}
        >
          {toolbar}
          {/* Editors portal their tools here via <EditorShellToolbar> */}
          <div ref={setToolbarSlot} className="contents" />
        </div>
      </div>
      <EditorShellPopoverLayerContext.Provider value={popoverLayer}>
        <EditorShellToolbarPresenceContext.Provider value={registerToolbar}>
          <EditorShellToolbarSlotContext.Provider value={toolbarSlot}>{children}</EditorShellToolbarSlotContext.Provider>
        </EditorShellToolbarPresenceContext.Provider>
      </EditorShellPopoverLayerContext.Provider>
      {/* Tool popovers portal here: outside the scrolling slot, above the editor surface */}
      <div ref={setPopoverLayer} data-editor-shell-popover-layer="true" className="pointer-events-none absolute inset-0" style={{ zIndex: 60 }} />
    </div>
  );
}
