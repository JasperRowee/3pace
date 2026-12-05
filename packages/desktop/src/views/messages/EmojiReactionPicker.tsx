import { cn } from "@3pace/ui";
import { SmilePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface EmojiCategory {
  id: string;
  label: string;
  emojis: readonly string[];
}

const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  {
    id: "frequent",
    label: "常用",
    emojis: [
      "👍", "👌", "❤️", "😂", "🔥", "🎉", "👏", "🙏",
      "👀", "💯", "✨", "🚀", "🤝", "💡", "✅", "🤔",
    ],
  },
  {
    id: "mood",
    label: "情绪",
    emojis: [
      "😊", "😄", "🥳", "😎", "🥹", "😍", "🤣", "😅",
      "😮", "😢", "😤", "🤯", "😴", "🫠", "😬", "🫡",
    ],
  },
  {
    id: "gesture",
    label: "手势",
    emojis: [
      "👍", "👎", "👏", "🙌", "🫶", "💪", "✌️", "🤞",
      "🤙", "👋", "🫡", "🙏",
    ],
  },
  {
    id: "symbols",
    label: "符号",
    emojis: [
      "❤️", "🧡", "💚", "💙", "⭐", "⚡", "🎯", "📌",
      "💎", "🏆", "❓", "❗",
    ],
  },
];

export interface EmojiReactionPickerProps {
  align?: "start" | "end";
  disabled?: boolean;
  onPick: (emoji: string) => void;
  onOpenChange?: (open: boolean) => void;
}

export function EmojiReactionPicker({
  align = "start",
  disabled = false,
  onPick,
  onOpenChange,
}: EmojiReactionPickerProps) {
  const [open, setOpen] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<string>(EMOJI_CATEGORIES[0]!.id);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const setOpenState = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenState(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpenState(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const activeCategory =
    EMOJI_CATEGORIES.find((c) => c.id === activeCategoryId) ?? EMOJI_CATEGORIES[0]!;

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        type="button"
        disabled={disabled}
        aria-label="添加表情回应"
        title="添加表情回应"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpenState(!open);
        }}
        className={cn(
          "tp-press inline-flex h-[26px] w-[26px] items-center justify-center rounded-full border-0 transition-colors cursor-pointer disabled:opacity-50",
          open
            ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
            : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
        )}
      >
        <SmilePlus size={14} />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="选择表情回应"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "tp-popover absolute bottom-full z-50 mb-1.5 w-[252px] overflow-hidden rounded-[14px] p-2",
            align === "end" ? "right-0" : "left-0",
          )}
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-strong)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <div
            className="mb-1.5 flex items-center gap-1 pb-1.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {EMOJI_CATEGORIES.map((cat) => {
              const isActive = cat.id === activeCategory.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategoryId(cat.id)}
                  className={cn(
                    "tp-press flex-1 rounded-[7px] border-0 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                    isActive
                      ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                      : "bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-8 gap-0.5">
            {activeCategory.emojis.map((emoji) => (
              <button
                key={`${activeCategory.id}-${emoji}`}
                type="button"
                aria-label={`回应 ${emoji}`}
                title={`回应 ${emoji}`}
                onClick={() => {
                  onPick(emoji);
                  setOpenState(false);
                }}
                className="tp-press inline-flex h-[28px] w-[28px] items-center justify-center rounded-[8px] border-0 bg-transparent p-0 text-[15px] leading-none transition-transform hover:scale-115 hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
