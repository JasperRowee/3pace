import type { ReactNode } from "react";

export function SettingsGroup({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)", letterSpacing: "0.01em" }}>{title}</h3>
        {hint ? <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{hint}</span> : null}
      </div>
      <div
        className="flex flex-col divide-y"
        style={{
          borderTop: "0.5px solid var(--edge-hairline)",
          borderBottom: "0.5px solid var(--edge-hairline)",
          borderColor: "var(--edge-hairline)",
        }}
      >
        {children}
      </div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  control,
}: {
  title: ReactNode;
  description?: ReactNode;
  control: ReactNode;
}) {
  return (
    <div
      className="flex items-center justify-between gap-6 py-3"
      style={{ borderColor: "var(--edge-hairline)" }}
    >
      <div className="min-w-0 flex-1">
        <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>{title}</div>
        {description ? (
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2, lineHeight: 1.45 }}>{description}</div>
        ) : null}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}
