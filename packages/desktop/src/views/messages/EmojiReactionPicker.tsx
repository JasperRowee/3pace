import {
  cn,
  THREEPACE_EMOJI_LABELS,
  THREEPACE_QUICK_REACTIONS,
  THREEPACE_REACTION_CATEGORIES,
  ThreePaceEmoji,
} from "@3pace/ui";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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
  const [activeCategoryId, setActiveCategoryId] = useState<string>(
    THREEPACE_REACTION_CATEGORIES[0]!.id,
  );
  const [poppingEmoji, setPoppingEmoji] = useState<string | null>(null);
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
    THREEPACE_REACTION_CATEGORIES.find((c) => c.id === activeCategoryId) ??
    THREEPACE_REACTION_CATEGORIES[0]!;

  const triggerPick = (emoji: string, closePopover: boolean) => {
    setPoppingEmoji(emoji);
    window.setTimeout(() => {
      setPoppingEmoji((curr) => (curr === emoji ? null : curr));
    }, 360);
    onPick(emoji);
    if (closePopover) setOpenState(false);
  };

  return (
    <div ref={rootRef} className="relative inline-flex items-center gap-0.5">
      {/* Telegram-style quick native Apple Emoji row */}
      {THREEPACE_QUICK_REACTIONS.map((emoji) => {
        const label = THREEPACE_EMOJI_LABELS[emoji] ?? emoji;
        const isPopping = poppingEmoji === emoji;
        return (
          <button
            key={emoji}
            type="button"
            disabled={disabled}
            aria-label={`回应 ${label}`}
            title={label}
            onClick={(e) => {
              e.stopPropagation();
              triggerPick(emoji, false);
            }}
            className="tp-press inline-flex h-[26px] w-[26px] items-center justify-center rounded-full border-0 bg-transparent p-0 transition-transform duration-150 hover:scale-125 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
          >
            <ThreePaceEmoji
              emoji={emoji}
              size={17}
              className={isPopping ? "tp-emoji-pop" : undefined}
            />
          </button>
        );
      })}

      {/* Expandable + full emoji category picker button */}
      <button
        type="button"
        disabled={disabled}
        aria-label="更多表情回应"
        title="更多表情回应"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpenState(!open);
        }}
        className={cn(
          "tp-press inline-flex h-[24px] w-[24px] items-center justify-center rounded-full border-0 transition-colors cursor-pointer disabled:opacity-50",
          open
            ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
            : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
        )}
      >
        <Plus size={13.5} strokeWidth={2.2} />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="选择表情回应"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "tp-popover pointer-events-auto absolute bottom-full z-[60] mb-2 w-[278px] overflow-hidden rounded-[14px] p-2",
            align === "end" ? "right-0" : "left-0",
          )}
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-strong)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <div
            className="mb-1.5 flex items-center gap-0.5 pb-1.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {THREEPACE_REACTION_CATEGORIES.map((cat) => {
              const isActive = cat.id === activeCategory.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategoryId(cat.id)}
                  className={cn(
                    "tp-press rounded-[7px] border-0 px-1.5 py-1 text-[10.5px] font-medium whitespace-nowrap transition-colors cursor-pointer",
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

          <div className="grid grid-cols-6 gap-1">
            {activeCategory.emojis.map((emoji) => {
              const emojiLabel = THREEPACE_EMOJI_LABELS[emoji] ?? emoji;
              const isPopping = poppingEmoji === emoji;
              return (
                <button
                  key={`${activeCategory.id}-${emoji}`}
                  type="button"
                  aria-label={`回应 ${emojiLabel}`}
                  title={emojiLabel}
                  onClick={() => triggerPick(emoji, true)}
                  className="tp-press inline-flex h-[34px] w-[34px] items-center justify-center rounded-[10px] border-0 bg-transparent p-0 transition-transform duration-150 hover:scale-125 hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <ThreePaceEmoji
                    emoji={emoji}
                    size={22}
                    className={isPopping ? "tp-emoji-pop" : undefined}
                  />
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
