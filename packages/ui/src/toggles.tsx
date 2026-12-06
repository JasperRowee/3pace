import { Check } from "lucide-react";
import { cn } from "./cn";

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  ariaLabel?: string;
  className?: string;
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  ariaLabel,
  className,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel || label}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={cn("tp-focus-ring", className)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        padding: 0,
        border: 0,
        background: "transparent",
        color: "var(--ink-primary)",
        fontFamily: "var(--font-sans)",
        fontSize: 12.5,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.45 : 1,
        userSelect: "none",
      }}
    >
      <span
        style={{
          position: "relative",
          width: 36,
          height: 22,
          borderRadius: 999,
          background: checked ? "var(--accent)" : "var(--bg-raised)",
          border: 0,
          transition: "background-color 200ms var(--ease-out)",
          flexShrink: 0,
        }}
      >
        <span
          style={{
            position: "absolute",
            top: 2,
            left: checked ? 16 : 2,
            width: 18,
            height: 18,
            borderRadius: "50%",
            background: checked ? "var(--accent-ink)" : "var(--bg-elevated)",
            boxShadow: "0 1px 3px rgba(0,0,0,0.18)",
            transition: "left 220ms var(--ease-spring)",
          }}
        />
      </span>
      {label ? <span>{label}</span> : null}
    </button>
  );
}

export interface CheckboxProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
}

export function Checkbox({ checked, onChange, label, disabled = false, className }: CheckboxProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={cn("tp-focus-ring", className)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 7,
        padding: 0,
        border: 0,
        background: "transparent",
        color: "var(--ink-primary)",
        fontFamily: "var(--font-sans)",
        fontSize: 12.5,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.45 : 1,
        userSelect: "none",
      }}
    >
      <span
        style={{
          width: 15,
          height: 15,
          borderRadius: 4,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          background: checked ? "var(--ink-primary)" : "var(--bg-elevated)",
          color: "var(--bg-canvas)",
          border: checked ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-strong)",
          transition: "background-color 120ms ease, border-color 120ms ease",
        }}
      >
        {checked ? <Check size={11} strokeWidth={2.75} /> : null}
      </span>
      {label ? <span>{label}</span> : null}
    </button>
  );
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; count?: number }>;
  size?: "sm" | "md";
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = "sm",
  className,
}: SegmentedControlProps<T>) {
  const height = size === "md" ? 34 : 30;
  return (
    <div
      role="tablist"
      className={cn("tp-segmented", className)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 2,
        padding: 3,
        borderRadius: 999,
        background: "var(--bg-subtle)",
      }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className="tp-focus-ring"
            style={{
              height: height - 6,
              padding: size === "md" ? "0 14px" : "0 11px",
              borderRadius: 999,
              border: 0,
              background: active ? "var(--bg-elevated)" : "transparent",
              color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
              boxShadow: active ? "var(--shadow-xs)" : "none",
              fontFamily: "var(--font-sans)",
              fontSize: size === "md" ? 13 : 12.5,
              fontWeight: active ? 500 : 450,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              cursor: "pointer",
              whiteSpace: "nowrap",
              transition: "background-color 180ms var(--ease-out), color 180ms var(--ease-out), box-shadow 180ms var(--ease-out)",
            }}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined ? (
              <span
                className="tp-tabular"
                style={{ fontSize: 10.5, color: active ? "var(--ink-secondary)" : "var(--ink-muted)" }}
              >
                {opt.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
