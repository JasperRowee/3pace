import type { MiniAppItem } from "@3pace/shared";
import { useEffect, useState, type CSSProperties } from "react";
import { desktopApi, isFieldOmitted } from "../../lib/api.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const htmlCache = new Map<string, string>();

export function HtmlMiniAppFrame({
  app,
  className,
  style,
}: {
  app: MiniAppItem;
  className?: string;
  style?: CSSProperties;
}) {
  const cacheKey = `${app.id}:${app.updatedAt ?? ""}`;
  const inlineHtml = !isFieldOmitted(app, "htmlContent") && app.htmlContent ? app.htmlContent : "";
  const [hydratedHtml, setHydratedHtml] = useState<string>(() => inlineHtml || htmlCache.get(cacheKey) || "");
  const [loading, setLoading] = useState<boolean>(() => !inlineHtml && !htmlCache.has(cacheKey));

  useEffect(() => {
    if (inlineHtml) {
      htmlCache.set(cacheKey, inlineHtml);
      setHydratedHtml(inlineHtml);
      setLoading(false);
      return;
    }
    const cached = htmlCache.get(cacheKey);
    if (cached) {
      setHydratedHtml(cached);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setHydratedHtml("");
    void desktopApi
      .fetchMiniAppById(app.id)
      .then((full) => {
        if (cancelled) return;
        const html = full?.htmlContent ?? "";
        if (html) {
          htmlCache.set(cacheKey, html);
          if (full?.updatedAt !== undefined) {
            htmlCache.set(`${app.id}:${full.updatedAt}`, html);
          }
          setHydratedHtml(html);
        }
      })
      .catch(() => {
        // Fallback to server render endpoint below
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [app.id, cacheKey, inlineHtml]);

  const effectiveHtml = inlineHtml || hydratedHtml;

  if (effectiveHtml) {
    return (
      <iframe
        key={cacheKey}
        title={app.name}
        sandbox="allow-scripts allow-forms"
        srcDoc={effectiveHtml}
        style={style}
        className={className}
      />
    );
  }

  if (loading) {
    return (
      <div
        style={{
          ...style,
          background: "var(--bg-panel)",
          color: "var(--ink-tertiary)",
        }}
        className={`flex items-center justify-center text-[11.5px] ${className ?? ""}`}
      >
        正在加载小程序…
      </div>
    );
  }

  const renderUrl = `${API_ORIGIN}/api/mini-apps/${encodeURIComponent(app.id)}/render${
    app.updatedAt ? `?v=${encodeURIComponent(String(app.updatedAt))}` : ""
  }`;
  return (
    <iframe
      key={`${cacheKey}:render`}
      title={app.name}
      sandbox="allow-scripts allow-forms"
      src={renderUrl}
      style={style}
      className={className}
    />
  );
}
