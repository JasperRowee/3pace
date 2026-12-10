/** Searchable local font family picker (macOS font list from the server; names only). */
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export function FontPicker({ value, fonts, onChange, disabled }: { value: string; fonts: readonly string[]; onChange: (family: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (needle ? fonts.filter((f) => f.toLowerCase().includes(needle)) : fonts).slice(0, 300);
  }, [fonts, q]);
  return (
    <div ref={ref} className="relative min-w-0 flex-1">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="字体"
        onClick={() => setOpen((v) => !v)}
        className="flex h-7 w-full items-center justify-between gap-1 rounded-[7px] border-0 px-2 text-[12px]"
        style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
      >
        <span className="truncate" style={{ fontFamily: `"${value}", var(--font-sans)` }}>
          {value}
        </span>
        <ChevronDown size={12} style={{ color: "var(--ink-tertiary)" }} />
      </button>
      {open ? (
        <div
          className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-[12px]"
          style={{ background: "var(--bg-elevated)", boxShadow: "var(--shadow-popover)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索字体"
            aria-label="搜索字体"
            className="h-8 w-full border-0 px-2.5 text-[12px] outline-none"
            style={{ background: "transparent", color: "var(--ink-primary)", borderBottom: "0.5px solid var(--edge-hairline)" }}
          />
          <ul role="listbox" aria-label="字体列表" className="m-0 max-h-64 overflow-y-auto p-1">
            {list.map((f) => (
              <li
                key={f}
                role="option"
                aria-selected={f === value}
                onClick={() => {
                  onChange(f);
                  setOpen(false);
                }}
                className="flex h-7 cursor-default list-none items-center justify-between rounded-[7px] px-2 text-[12px]"
                style={{ fontFamily: `"${f}", var(--font-sans)`, color: "var(--ink-primary)", background: f === value ? "var(--bg-raised)" : undefined }}
              >
                <span className="truncate">{f}</span>
                {f === value ? <Check size={12} /> : null}
              </li>
            ))}
            {list.length === 0 ? <li className="list-none px-2 py-1.5 text-[12px]" style={{ color: "var(--ink-muted)" }}>没有匹配的字体</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
