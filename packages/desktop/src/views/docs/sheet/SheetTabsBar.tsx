/** Bottom multi-sheet tab bar: switch, double-click to rename, add, delete (via the tab's × when more than one). */
import { cn } from "@3pace/ui";
import { Plus, X } from "lucide-react";
import { useState } from "react";

export interface SheetTabsBarProps {
  tabs: Array<{ id: string; title: string }>;
  activeId: string;
  readOnly?: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

export function SheetTabsBar({ tabs, activeId, readOnly = false, onSelect, onAdd, onRename, onDelete }: SheetTabsBarProps) {
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const commit = () => {
    if (renaming && renaming.draft.trim()) onRename(renaming.id, renaming.draft.trim());
    setRenaming(null);
  };
  return (
    <div
      role="tablist"
      aria-label="工作表"
      data-sheet-tabs=""
      className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto px-2"
      style={{ background: "var(--bg-panel)", borderTop: "0.5px solid var(--edge-hairline)" }}
    >
      {tabs.map((t) =>
        renaming?.id === t.id ? (
          <input
            key={t.id}
            autoFocus
            aria-label="重命名工作表"
            value={renaming.draft}
            onChange={(e) => setRenaming({ id: t.id, draft: e.target.value })}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setRenaming(null);
            }}
            className="h-7 w-32 rounded-[7px] px-2 text-[12px] outline-none"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
          />
        ) : (
          <div key={t.id} className="group relative flex shrink-0 items-center">
            <button
              type="button"
              role="tab"
              aria-selected={t.id === activeId}
              onClick={() => onSelect(t.id)}
              onDoubleClick={() => !readOnly && setRenaming({ id: t.id, draft: t.title })}
              title={readOnly ? t.title : `${t.title}（双击重命名）`}
              className={cn(
                "tp-focus-ring h-7 max-w-[180px] truncate rounded-[7px] px-3 text-[12px] transition-colors",
                t.id === activeId ? "font-semibold" : "font-normal hover:bg-[var(--bg-hover)]",
              )}
              style={{
                background: t.id === activeId ? "var(--bg-elevated)" : "transparent",
                color: t.id === activeId ? "var(--ink-primary)" : "var(--ink-secondary)",
                boxShadow: t.id === activeId ? "inset 0 0 0 0.5px var(--edge-strong)" : "none",
                paddingRight: !readOnly && tabs.length > 1 ? 24 : undefined,
              }}
            >
              {t.title}
            </button>
            {!readOnly && tabs.length > 1 ? (
              <button
                type="button"
                aria-label={`删除工作表 ${t.title}`}
                title="删除工作表"
                onClick={() => onDelete(t.id)}
                className="tp-focus-ring absolute right-1 inline-flex h-5 w-5 items-center justify-center rounded-[5px] opacity-0 transition-opacity hover:bg-[var(--bg-hover)] focus-visible:opacity-100 group-hover:opacity-100"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <X size={11} />
              </button>
            ) : null}
          </div>
        ),
      )}
      {!readOnly ? (
        <button
          type="button"
          aria-label="新建工作表"
          title="新建工作表"
          onClick={onAdd}
          className="tp-focus-ring ml-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--ink-secondary)" }}
        >
          <Plus size={13} />
        </button>
      ) : null}
    </div>
  );
}
