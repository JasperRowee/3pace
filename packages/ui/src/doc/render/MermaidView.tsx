/**
 * Mermaid (MIT) diagrams, lazy-loaded with `securityLevel:"strict"` (DOMPurify-sanitised SVG, no click handlers,
 * no HTML labels). Theme variables are read from the 3pace design tokens at render time — no hard-coded colours.
 */
import { memo, useEffect, useRef, useState } from "react";

type Mermaid = typeof import("mermaid").default;
let mermaidPromise: Promise<Mermaid> | null = null;
let renderSeq = 0;
const MAX_SOURCE = 20_000;

function tokenColor(name: string, fallbackVar: string): string {
  if (typeof window === "undefined") return fallbackVar;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallbackVar;
}

export function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import("mermaid").then((m) => m.default);
  return mermaidPromise;
}

function configure(mermaid: Mermaid) {
  const ink = tokenColor("--ink-primary", "currentColor");
  const ink2 = tokenColor("--ink-secondary", ink);
  const bg = tokenColor("--bg-canvas", "transparent");
  const panel = tokenColor("--bg-panel", bg);
  const edge = tokenColor("--edge-strong", ink2);
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    flowchart: { htmlLabels: false },
    fontFamily: "var(--font-sans)",
    themeVariables: {
      background: bg,
      primaryColor: panel,
      primaryTextColor: ink,
      primaryBorderColor: edge,
      lineColor: ink2,
      secondaryColor: panel,
      tertiaryColor: bg,
      textColor: ink,
      noteBkgColor: panel,
      noteTextColor: ink,
    },
  });
}

export const MermaidView = memo(function MermaidView({ source }: { source: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (source.length > MAX_SOURCE) {
      setError("图表源码过长");
      return;
    }
    const timer = window.setTimeout(() => {
      void loadMermaid()
        .then(async (mermaid) => {
          configure(mermaid);
          const { svg } = await mermaid.render(`tp-mermaid-${++renderSeq}`, source);
          if (cancelled || !ref.current) return;
          ref.current.innerHTML = svg;
          setError(null);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message.split("\n")[0]! : "图表无法渲染");
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source]);
  return (
    <div className="tp-doc-mermaid" aria-label="Mermaid 图表">
      <div ref={ref} />
      {error ? <span className="tp-doc-render-error">图表错误：{error}</span> : null}
    </div>
  );
});
