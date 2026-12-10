/** Small monochrome toolbar parts shared by the design and image editors (44px shell bar). */
import { Download } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { EditorShellPopover, isInEditorShellPopover } from "../shell/editorShellBridge.tsx";
import type { ExportFormat } from "./Inspector.tsx";

export function ToolButton({ label, shortcut, active, disabled, onClick, children }: { label: string; shortcut?: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={shortcut ? `${label} (${shortcut})` : label}
      disabled={disabled}
      onClick={onClick}
      className="tp-press flex h-7 w-7 items-center justify-center rounded-[7px] border-0 p-0 disabled:opacity-40"
      style={{ background: active ? "var(--bg-raised)" : "transparent", color: active ? "var(--ink-primary)" : "var(--ink-secondary)" }}
    >
      {children}
    </button>
  );
}

export function ToolDivider() {
  return <span aria-hidden className="mx-1 h-4 w-px shrink-0" style={{ background: "var(--edge-hairline)" }} />;
}

/** Wrapper whose open popover closes on outside click / Esc. */
export function useOutsideClose(open: boolean, setOpen: (v: boolean) => void) {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (anchorRef.current?.contains(e.target as Node) || popRef.current?.contains(e.target as Node) || isInEditorShellPopover(e.target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);
  return { anchorRef, popRef };
}

export const POPOVER_STYLE = { background: "var(--bg-elevated)", boxShadow: "var(--shadow-popover)", border: "0.5px solid var(--edge-hairline)" } as const;

export function ExportMenu({ onExport, disabled, label = "导出" }: { onExport: (f: ExportFormat) => void; disabled?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  const { anchorRef, popRef } = useOutsideClose(open, setOpen);
  return (
    <div ref={anchorRef} className="relative shrink-0">
      <ToolButton label={label} disabled={disabled} active={open} onClick={() => setOpen((v) => !v)}>
        <Download size={14} />
      </ToolButton>
      {open ? (
        <EditorShellPopover align="right" role="menu" popoverRef={popRef} className="w-[200px] rounded-[12px] p-1" style={POPOVER_STYLE}>
          {(
            [
              ["png", "PNG · 无损"],
              ["webp", "WebP · 无损"],
              ["svg", "SVG · 矢量"],
            ] as const
          ).map(([f, l]) => (
            <button
              key={f}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onExport(f);
              }}
              className="flex h-8 w-full items-center rounded-[8px] border-0 bg-transparent px-2.5 text-left text-[12px] hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-primary)" }}
            >
              {l}
            </button>
          ))}
        </EditorShellPopover>
      ) : null}
    </div>
  );
}

export function Notice({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div role="status" className="pointer-events-none absolute bottom-4 left-1/2 z-30 -translate-x-1/2 rounded-[999px] px-3 py-1.5 text-[12px]" style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}>
      {text}
    </div>
  );
}
