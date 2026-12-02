import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn";

export type ButtonProps = {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "xs" | "sm" | "md";
  active?: boolean;
} & ButtonHTMLAttributes<HTMLButtonElement>;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "sm", active = false, className, type = "button", children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn("tp-btn", `tp-btn-${variant}`, `tp-btn-${size}`, active && "tp-is-active", className)}
      {...rest}
    >
      {children}
    </button>
  );
});

export type IconButtonProps = {
  label: string;
  size?: "sm" | "md";
  active?: boolean;
  badge?: number | boolean;
} & ButtonHTMLAttributes<HTMLButtonElement>;

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = "sm", active = false, badge, className, type = "button", title, children, ...rest },
  ref,
) {
  const showNumber = typeof badge === "number" && badge > 0;
  const showDot = badge === true;

  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      className={cn("tp-icon-btn", `tp-icon-btn-${size}`, active && "tp-is-active", className)}
      {...rest}
    >
      {children}
      {showNumber ? (
        <span
          className="tp-tabular"
          style={{
            position: "absolute",
            top: -3,
            right: -4,
            minWidth: 15,
            height: 15,
            padding: "0 4px",
            borderRadius: 999,
            background: "var(--ink-primary)",
            color: "var(--bg-canvas)",
            border: "1.5px solid var(--bg-canvas)",
            fontSize: 9.5,
            fontWeight: 600,
            lineHeight: "12px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {badge > 99 ? "99+" : badge}
        </span>
      ) : showDot ? (
        <span
          style={{
            position: "absolute",
            top: 3,
            right: 3,
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: "var(--status-danger)",
            border: "1px solid var(--bg-canvas)",
          }}
        />
      ) : null}
    </button>
  );
});

export interface BadgeProps {
  tone?: "neutral" | "online" | "warning" | "danger";
  children: ReactNode;
  className?: string;
}

const BADGE_DOT_COLOR: Record<Exclude<NonNullable<BadgeProps["tone"]>, "neutral">, string> = {
  online: "var(--status-online)",
  warning: "var(--status-warning)",
  danger: "var(--status-danger)",
};

export function Badge({ tone = "neutral", children, className }: BadgeProps) {
  const dot = tone === "neutral" ? null : BADGE_DOT_COLOR[tone];
  return (
    <span
      className={cn("tp-tabular", className)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        height: 22,
        padding: "0 8px",
        borderRadius: 7,
        fontSize: 11.5,
        fontWeight: 500,
        lineHeight: 1,
        whiteSpace: "nowrap",
        background: tone === "danger" ? "color-mix(in srgb, var(--status-danger) 10%, transparent)" : "var(--bg-subtle)",
        color: tone === "danger" ? "var(--status-danger)" : "var(--ink-secondary)",
      }}
    >
      {dot ? <span style={{ width: 5.5, height: 5.5, borderRadius: "50%", background: dot, flexShrink: 0 }} /> : null}
      {children}
    </span>
  );
}
