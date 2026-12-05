import { useScrollProgress } from "../hooks/useScrollProgress.ts";
import type { Lang } from "../i18n/useLang.ts";

/**
 * Chapter 2 — Pure Frameless Editorial Manifesto (ZERO cards, ZERO borders, ZERO UI).
 * Oversized typography progressively illuminates line-by-line as the visitor scrolls.
 */
export function ManifestoBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const { ref, progress } = useScrollProgress();

  const lines = zh
    ? [
        "AI 不该只是孤独的单人对话窗。",
        "3pace 把真人队友与各自的模型，",
        "装进同一张本地运转的加密桌面——",
        "协作、盲测、工作流、审批与远程接管，全部发生在本机。",
      ]
    : [
        "AI shouldn't stay trapped in solo chat windows.",
        "3pace brings teammates and their own models",
        "onto one encrypted, local-first desktop—",
        "collaboration, blind evals, workflows, approvals, and remote control.",
      ];

  return (
    <section className="manifesto-section" aria-label={zh ? "产品理念" : "Product Philosophy"}>
      <div ref={ref} className="container">
        <div className="manifesto-kicker">
          {zh ? "为什么是 3PACE" : "WHY 3PACE"}
        </div>
        <div className="manifesto-lines">
          {lines.map((line, idx) => {
            const threshold = idx * 0.22;
            const localT = Math.max(0, Math.min(1, (progress - threshold) / 0.28));
            const opacity = 0.16 + localT * 0.84;
            return (
              <p
                key={line}
                className={`manifesto-line ${idx === lines.length - 1 ? "is-accent" : ""}`}
                style={{
                  opacity,
                  transform: `translateY(${((1 - localT) * 10).toFixed(1)}px)`,
                }}
              >
                {line}
              </p>
            );
          })}
        </div>
      </div>
    </section>
  );
}
