import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";

export interface CommandPaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandPaletteItem[];
}

export function CommandPalette({ open, onClose, items }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q) ||
        (it.subtitle?.toLowerCase().includes(q) ?? false),
    );
  }, [items, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ item: CommandPaletteItem; flatIdx: number }>>();
    filtered.forEach((item, flatIdx) => {
      const bucket = map.get(item.group);
      if (bucket) {
        bucket.push({ item, flatIdx });
      } else {
        map.set(item.group, [{ item, flatIdx }]);
      }
    });
    return Array.from(map.entries());
  }, [filtered]);

  useEffect(() => {
    if (activeIdx >= filtered.length) {
      setActiveIdx(0);
    }
  }, [filtered.length, activeIdx]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${activeIdx}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [open, activeIdx]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const chosen = filtered[activeIdx];
        if (chosen) {
          chosen.onSelect();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, filtered, activeIdx, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="tp-modal-backdrop"
      style={{ alignItems: "flex-start", paddingTop: "13vh" }}
    >
      <div className="tp-modal-panel" style={{ width: "100%", maxWidth: 560 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 9,
            padding: "11px 14px",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          <Search size={15} style={{ color: "var(--ink-tertiary)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            placeholder="Type a command or search…"
            style={{
              flex: 1,
              border: 0,
              outline: "none",
              background: "transparent",
              color: "var(--ink-primary)",
              fontFamily: "var(--font-sans)",
              fontSize: 13.5,
            }}
          />
          <kbd
            style={{
              padding: "2px 6px",
              borderRadius: 4,
              fontSize: 10.5,
              fontFamily: "var(--font-sans)",
              background: "var(--bg-subtle)",
              color: "var(--ink-tertiary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            ESC
          </kbd>
        </div>

        <div ref={listRef} style={{ maxHeight: 360, overflowY: "auto", padding: 6 }}>
          {grouped.length === 0 ? (
            <div style={{ padding: "28px 12px", textAlign: "center", fontSize: 12.5, color: "var(--ink-tertiary)" }}>
              No matching commands
            </div>
          ) : (
            grouped.map(([groupName, entries]) => (
              <div key={groupName} style={{ marginBottom: 4 }}>
                <div
                  style={{
                    padding: "5px 8px 3px",
                    fontSize: 10.5,
                    fontWeight: 600,
                    letterSpacing: "0.04em",
                    textTransform: "uppercase",
                    color: "var(--ink-muted)",
                  }}
                >
                  {groupName}
                </div>
                {entries.map(({ item, flatIdx }) => {
                  const highlighted = flatIdx === activeIdx;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-cmd-idx={flatIdx}
                      data-highlighted={highlighted}
                      onMouseEnter={() => setActiveIdx(flatIdx)}
                      onClick={() => {
                        item.onSelect();
                        onClose();
                      }}
                      className="tp-menu-item"
                      style={{ padding: "7px 9px" }}
                    >
                      <span style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
                        <span style={{ fontWeight: 500, whiteSpace: "nowrap" }}>{item.title}</span>
                        {item.subtitle ? (
                          <span
                            style={{
                              fontSize: 11.5,
                              color: "var(--ink-tertiary)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {item.subtitle}
                          </span>
                        ) : null}
                      </span>
                      {item.shortcut ? (
                        <span
                          className="tp-tabular"
                          style={{
                            padding: "1px 5px",
                            borderRadius: 4,
                            fontSize: 11,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-tertiary)",
                            border: "0.5px solid var(--edge-hairline)",
                            flexShrink: 0,
                          }}
                        >
                          {item.shortcut}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "7px 14px",
            fontSize: 11,
            color: "var(--ink-muted)",
            background: "var(--bg-panel)",
            borderTop: "0.5px solid var(--edge-hairline)",
          }}
        >
          <span>↑↓ Navigate · ↵ Run</span>
          <span className="tp-tabular">{filtered.length} commands</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
