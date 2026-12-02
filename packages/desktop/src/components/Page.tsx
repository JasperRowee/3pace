import { cn } from "@3pace/ui";
import type { ReactNode } from "react";

/** The top of every place: a large title on the left, its actions on the right, no rule underneath. The whole bar
 * drags the window. */
export function PageHeader({ title, subtitle, actions, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="app-drag-region shrink-0 px-8 pt-7 pb-4">
      <div className="flex items-end justify-between gap-6">
        <div className="min-w-0">
          <h1 className="tp-title" style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.15 }}>
            {title}
          </h1>
          {subtitle ? (
            <p className="mt-1.5" style={{ fontSize: 13.5, color: "var(--ink-tertiary)" }}>
              {subtitle}
            </p>
          ) : null}
        </div>
        {actions ? <div className="app-no-drag flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children ? <div className="app-no-drag mt-5">{children}</div> : null}
    </header>
  );
}

/** A place with nothing in it yet: what it is for, and the one thing to do next. */
export function EmptyState({ icon, title, body, action, className }: { icon?: ReactNode; title: string; body: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("tp-rise mx-auto flex max-w-[380px] flex-col items-center px-6 py-20 text-center", className)}>
      {icon ? (
        <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-[18px]" style={{ background: "var(--bg-card)", color: "var(--ink-tertiary)" }}>
          {icon}
        </div>
      ) : null}
      <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-0.01em" }}>{title}</div>
      <p className="mt-2" style={{ fontSize: 13.5, lineHeight: 1.6, color: "var(--ink-tertiary)", textWrap: "pretty" }}>
        {body}
      </p>
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

/** A list column beside a detail: quiet panel, title on top, rows below. */
export function ListPane({ title, actions, tabs, children, footer }: { title: string; actions?: ReactNode; tabs?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <aside className="flex h-full w-[272px] shrink-0 flex-col select-none" style={{ background: "var(--bg-panel)", borderRight: "0.5px solid var(--edge-hairline)" }}>
      <div className="app-drag-region shrink-0 px-4 pt-6 pb-3">
        <div className="flex items-center justify-between gap-2">
          <h1 className="tp-title" style={{ fontSize: 20, fontWeight: 600 }}>
            {title}
          </h1>
          {actions ? <div className="app-no-drag flex items-center gap-1">{actions}</div> : null}
        </div>
        {tabs ? <div className="app-no-drag mt-4">{tabs}</div> : null}
      </div>
      <div className="flex flex-1 flex-col gap-px overflow-y-auto px-2.5 pb-3">{children}</div>
      {footer}
    </aside>
  );
}
