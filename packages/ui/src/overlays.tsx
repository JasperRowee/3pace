import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "./cn";
import { IconButton } from "./primitives";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  widthClass?: string;
  footer?: ReactNode;
  children: ReactNode;
}

export function Modal({ open, onClose, title, subtitle, icon, widthClass, footer, children }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="tp-modal-backdrop"
    >
      <div
        className={cn("tp-modal-panel", widthClass)}
        style={{ width: "100%", maxWidth: widthClass ? undefined : 520 }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
            padding: "22px 24px 6px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            {icon ? <div style={{ flexShrink: 0 }}>{icon}</div> : null}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--ink-primary)" }}>
                {title}
              </div>
              {subtitle ? (
                <div style={{ marginTop: 4, fontSize: 13, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>{subtitle}</div>
              ) : null}
            </div>
          </div>
          <IconButton label="关闭" size="sm" onClick={onClose}>
            <X size={14} />
          </IconButton>
        </div>

        <div style={{ padding: "16px 24px 20px", overflowY: "auto", flex: "1 1 auto" }}>{children}</div>

        {footer ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 8,
              padding: "4px 24px 22px",
            }}
          >
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

export interface SplitPaneProps {
  side?: "left" | "right";
  width: number;
  minWidth?: number;
  maxWidth?: number;
  onWidthChange: (w: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  className?: string;
  children: ReactNode;
}

export function SplitPane({
  side = "left",
  width,
  minWidth = 200,
  maxWidth = 640,
  onWidthChange,
  onDraggingChange,
  className,
  children,
}: SplitPaneProps) {
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    setDragging(true);
    onDraggingChange?.(true);

    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    let finished = false;
    const onMove = (ev: PointerEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      const next = Math.round(Math.min(maxWidth, Math.max(minWidth, startWidth + delta)));
      onWidthChange(next);
    };
    const onEnd = () => {
      if (finished) return;
      finished = true;
      setDragging(false);
      onDraggingChange?.(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      window.removeEventListener("blur", onEnd);
      cleanupRef.current = null;
    };
    cleanupRef.current = onEnd;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    window.addEventListener("blur", onEnd);
  };

  const sashActive = dragging || hovered;

  return (
    <div
      className={cn("tp-split-pane", className)}
      style={{
        position: "relative",
        width,
        minWidth,
        maxWidth,
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        height: "100%",
        borderRight: side === "left" ? "0.5px solid var(--edge-hairline)" : undefined,
        borderLeft: side === "right" ? "0.5px solid var(--edge-hairline)" : undefined,
      }}
    >
      {children}
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={handlePointerDown}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          [side === "left" ? "right" : "left"]: -3,
          width: 6,
          cursor: "col-resize",
          zIndex: 30,
          display: "flex",
          justifyContent: "center",
        }}
      >
        <span
          style={{
            width: 1.5,
            height: "100%",
            background: sashActive ? "var(--ink-muted)" : "transparent",
            transition: "background-color 120ms ease",
          }}
        />
      </div>
    </div>
  );
}
