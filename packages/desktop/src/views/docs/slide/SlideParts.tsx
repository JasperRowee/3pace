/** Small slide UI parts: inert slide SVG and the PPTX / PDF export menu (44px shell bar, monochrome). */
import type { SlideDeck } from "@3pace/canvas-core";
import { Download } from "lucide-react";
import { memo, useMemo, useState, type CSSProperties } from "react";
import { EditorShellPopover } from "../shell/editorShellBridge.tsx";
import { POPOVER_STYLE, ToolButton, useOutsideClose } from "../design/DesignToolbarParts.tsx";
import { slideSvgMarkup } from "./slideModel.ts";

/** One slide drawn from `slideToSvg` (escaped, script-free, same-origin bitmaps only), scaled to its box width. */
export const SlideSvg = memo(function SlideSvg({ deck, pageId, className, style, label }: { deck: SlideDeck; pageId: string; className?: string; style?: CSSProperties; label?: string }) {
  const html = useMemo(() => slideSvgMarkup(deck, pageId).replace("<svg ", '<svg preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block" '), [deck, pageId]);
  return <div role="img" aria-label={label} data-slide-svg={pageId} className={className} style={{ lineHeight: 0, ...style }} dangerouslySetInnerHTML={{ __html: html }} />;
});

export type SlideExportFormat = "pptx" | "pdf";

export function SlideExportMenu({ onExport, disabled }: { onExport: (f: SlideExportFormat) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const { anchorRef, popRef } = useOutsideClose(open, setOpen);
  return (
    <div ref={anchorRef} className="relative shrink-0">
      <ToolButton label="导出" disabled={disabled} active={open} onClick={() => setOpen((v) => !v)}>
        <Download size={14} />
      </ToolButton>
      {open ? (
        <EditorShellPopover align="right" role="menu" popoverRef={popRef} className="w-[220px] rounded-[12px] p-1" style={POPOVER_STYLE}>
          {(
            [
              ["pptx", "导出 PPTX", "可编辑文本框、形状与备注"],
              ["pdf", "导出 PDF", "矢量，每页一张幻灯片"],
            ] as const
          ).map(([f, l, hint]) => (
            <button
              key={f}
              type="button"
              role="menuitem"
              data-export={f}
              onClick={() => {
                setOpen(false);
                onExport(f);
              }}
              className="flex w-full flex-col items-start rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
            >
              <span className="text-[12px]" style={{ color: "var(--ink-primary)" }}>
                {l}
              </span>
              <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                {hint}
              </span>
            </button>
          ))}
        </EditorShellPopover>
      ) : null}
    </div>
  );
}
