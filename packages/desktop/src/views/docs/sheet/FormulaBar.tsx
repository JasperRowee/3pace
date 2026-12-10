/**
 * 44px single-line formula bar: name box (type an A1 reference + Enter to jump), fx mark, the cell's raw input.
 * The input stays in sync with the in-cell editor (same draft) and is IME-safe (Enter during composition is ignored).
 */
import { useEffect, useRef, useState } from "react";

export interface FormulaBarProps {
  nameLabel: string;
  value: string;
  readOnly?: boolean;
  onFocus: () => void;
  onChange: (raw: string) => void;
  onCommit: (moveDown: boolean) => void;
  onCancel: () => void;
  onJump?: (ref: string) => boolean;
}

export function FormulaBar({ nameLabel, value, readOnly = false, onFocus, onChange, onCommit, onCancel, onJump }: FormulaBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const handledRef = useRef(false);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  useEffect(() => setNameDraft(null), [nameLabel]);

  return (
    <div
      data-sheet-formula-bar=""
      className="flex h-11 shrink-0 items-center"
      style={{ background: "var(--bg-canvas)", borderBottom: "0.5px solid var(--edge-hairline)" }}
    >
      <input
        aria-label="名称框"
        value={nameDraft ?? nameLabel}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setNameDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const raw = (nameDraft ?? e.currentTarget.value).trim();
            if (raw && onJump?.(raw)) {
              setNameDraft(null);
              e.currentTarget.blur();
            }
          } else if (e.key === "Escape") {
            setNameDraft(null);
            e.currentTarget.blur();
          }
        }}
        onBlur={() => setNameDraft(null)}
        className="tp-focus-ring tp-tabular h-full w-[96px] shrink-0 border-0 bg-transparent px-3 text-center outline-none"
        style={{ borderRight: "0.5px solid var(--edge-hairline)", fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
      />
      <span
        aria-hidden
        className="flex h-full w-10 shrink-0 select-none items-center justify-center"
        style={{ borderRight: "0.5px solid var(--edge-hairline)", color: "var(--ink-tertiary)", fontStyle: "italic", fontWeight: 500, fontSize: 13 }}
      >
        fx
      </span>
      <input
        ref={inputRef}
        aria-label="编辑栏"
        type="text"
        readOnly={readOnly}
        value={value}
        onFocus={() => {
          if (readOnly) return;
          handledRef.current = false;
          onFocus();
        }}
        onChange={(e) => !readOnly && onChange(e.target.value)}
        onBlur={() => {
          if (readOnly) return;
          if (handledRef.current) {
            handledRef.current = false;
            return;
          }
          onCommit(false);
        }}
        onKeyDown={(e) => {
          if (readOnly || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            handledRef.current = true;
            onCommit(true);
            inputRef.current?.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            handledRef.current = true;
            onCancel();
            inputRef.current?.blur();
          }
        }}
        placeholder="数值、文本或公式，如 =SUM(B2:B8)、=XLOOKUP(A2, 参数!A:A, 参数!B:B)"
        className="h-full min-w-0 flex-1 border-0 bg-transparent px-3 outline-none"
        style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, color: "var(--ink-primary)" }}
      />
    </div>
  );
}
