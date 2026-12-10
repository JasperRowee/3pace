/**
 * KaTeX (MIT), lazy-loaded. `trust:false` + `maxSize` / `maxExpand` caps: KaTeX escapes all input and emits
 * only its own markup, so its HTML string is the one place this renderer uses innerHTML.
 */
import { memo, useEffect, useRef, useState } from "react";

type Katex = typeof import("katex").default;
let katexPromise: Promise<Katex> | null = null;
export function loadKatex(): Promise<Katex> {
  katexPromise ??= Promise.all([import("katex"), import("katex/dist/katex.min.css").catch(() => undefined)]).then(([m]) => m.default);
  return katexPromise;
}

export const KATEX_LIMITS = { maxSize: 20, maxExpand: 500, maxChars: 8000 } as const;

export function renderKatexToString(katex: Katex, latex: string, displayMode: boolean): { html: string } | { error: string } {
  if (latex.length > KATEX_LIMITS.maxChars) return { error: "公式过长" };
  try {
    return {
      html: katex.renderToString(latex, {
        displayMode,
        throwOnError: true,
        trust: false,
        strict: "ignore",
        output: "htmlAndMathml",
        maxSize: KATEX_LIMITS.maxSize,
        maxExpand: KATEX_LIMITS.maxExpand,
      }),
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/, "") : "公式无法解析" };
  }
}

export const KatexView = memo(function KatexView({ latex, display }: { latex: string; display: boolean }) {
  const ref = useRef<HTMLElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadKatex().then((katex) => {
      if (cancelled || !ref.current) return;
      const out = renderKatexToString(katex, latex, display);
      if ("html" in out) {
        ref.current.innerHTML = out.html;
        setError(null);
      } else {
        ref.current.textContent = latex;
        setError(out.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [latex, display]);
  const Tag = display ? "div" : "span";
  return (
    <Tag className={display ? "tp-doc-math-block" : "tp-doc-math-inline"} data-math-error={error ? "true" : undefined} title={error ?? undefined}>
      <Tag ref={ref as never}>{latex}</Tag>
      {error && display ? <span className="tp-doc-render-error">公式错误：{error}</span> : null}
    </Tag>
  );
});
