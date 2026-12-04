import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { clampViewportPoint, cn } from "./cn";

export interface SelectMenuProps<T extends string> {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; description?: string }>;
  placeholder?: string;
  size?: "sm" | "md";
  className?: string;
}

export function SelectMenu<T extends string>({
  value,
  onChange,
  options,
  placeholder = "选择…",
  size = "sm",
  className,
}: SelectMenuProps<T>) {
  const [open, setOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [coords, setCoords] = useState<{ left: number; top: number; minWidth: number }>({
    left: 0,
    top: 0,
    minWidth: 160,
  });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const highlightIdxRef = useRef(highlightIdx);
  highlightIdxRef.current = highlightIdx;
  const selected = options.find((o) => o.value === value);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const menuEl = menuRef.current;
    const menuW = Math.max(rect.width, menuEl?.offsetWidth ?? 180);
    const menuH = menuEl?.offsetHeight ?? Math.min(280, options.length * 34 + 10);
    const belowY = rect.bottom + 4;
    const flipAbove =
      typeof window !== "undefined" && belowY + menuH > window.innerHeight - 8 && rect.top - menuH - 4 >= 8;
    const targetY = flipAbove ? rect.top - menuH - 4 : belowY;
    const clamped = clampViewportPoint(rect.left, targetY, menuW, menuH, 8);
    setCoords({ left: clamped.left, top: clamped.top, minWidth: Math.round(rect.width) });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const selectedIdx = options.findIndex((o) => o.value === value);
    const initialIdx = selectedIdx >= 0 ? selectedIdx : 0;
    highlightIdxRef.current = initialIdx;
    setHighlightIdx(initialIdx);
    // Only reset highlight index when the menu transitions to open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlightIdx((prev) => {
          const next = options.length ? (prev + 1) % options.length : 0;
          highlightIdxRef.current = next;
          return next;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlightIdx((prev) => {
          const next = options.length ? (prev - 1 + options.length) % options.length : 0;
          highlightIdxRef.current = next;
          return next;
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        const picked = options[highlightIdxRef.current];
        if (picked) {
          onChange(picked.value);
          setOpen(false);
          triggerRef.current?.focus({ preventScroll: true });
        }
      }
    };
    const onViewportChange = (e: Event) => {
      if (e.type === "scroll" && menuRef.current?.contains(e.target as Node | null)) return;
      setOpen(false);
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, options, onChange]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={cn("tp-btn tp-btn-secondary", size === "md" ? "tp-btn-md" : "tp-btn-sm", className)}
        style={{ justifyContent: "space-between", minWidth: 112 }}
      >
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            color: selected ? "var(--ink-primary)" : "var(--ink-tertiary)",
          }}
        >
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown size={13} style={{ color: "var(--ink-tertiary)", flexShrink: 0 }} />
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              role="listbox"
              className="tp-popover"
              style={{
                position: "fixed",
                left: coords.left,
                top: coords.top,
                minWidth: coords.minWidth,
                maxWidth: "min(340px, calc(100vw - 16px))",
                maxHeight: "min(300px, calc(100vh - 16px))",
                overflowY: "auto",
                zIndex: 9500,
              }}
            >
              {options.map((opt, idx) => {
                const isSelected = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-highlighted={idx === highlightIdx}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                      triggerRef.current?.focus({ preventScroll: true });
                    }}
                    className="tp-menu-item"
                  >
                    <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
                      <span style={{ fontWeight: isSelected ? 500 : 400 }}>{opt.label}</span>
                      {opt.description ? (
                        <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>{opt.description}</span>
                      ) : null}
                    </span>
                    <span style={{ width: 14, display: "inline-flex", justifyContent: "center", flexShrink: 0 }}>
                      {isSelected ? <Check size={13} strokeWidth={2.25} /> : null}
                    </span>
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  onClose: () => void;
  items: ContextMenuItem[];
}

export function ContextMenu({ open, x, y, onClose, items }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState(() => clampViewportPoint(x, y, 200, items.length * 30 + 12, 8));

  useLayoutEffect(() => {
    if (!open) return;
    const el = menuRef.current;
    const w = el?.offsetWidth ?? 200;
    const h = el?.offsetHeight ?? items.length * 30 + 12;
    setPos(clampViewportPoint(x, y, w, h, 8));
  }, [open, x, y, items.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node | null)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const onDismiss = (e: Event) => {
      if (e.type === "scroll" && menuRef.current?.contains(e.target as Node | null)) return;
      onClose();
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("blur", onDismiss);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("blur", onDismiss);
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
      className="tp-popover"
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        minWidth: 188,
        maxWidth: 280,
        zIndex: 9600,
      }}
    >
      {items.map((item) => (
        <div key={item.id}>
          {item.separatorBefore ? (
            <div style={{ height: 0.5, background: "var(--edge-hairline)", margin: "4px 4px" }} />
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              item.onSelect();
              onClose();
            }}
            className={cn("tp-menu-item", item.danger && "tp-menu-item-danger")}
          >
            <span>{item.label}</span>
            {item.shortcut ? (
              <span
                className="tp-tabular"
                style={{ fontSize: 11, color: item.danger ? "inherit" : "var(--ink-muted)", opacity: item.danger ? 0.8 : 1 }}
              >
                {item.shortcut}
              </span>
            ) : null}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
