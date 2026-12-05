import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

/**
 * Ultra-minimal, quiet one-sentence editorial pause.
 * Light weight, restrained contrast, generous breathing room — never shouting.
 */
export function ManifestoBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal(0.35);

  return (
    <section className="quiet-bridge" aria-label={zh ? "产品理念" : "Philosophy"}>
      <div ref={reveal.ref} className={`container choreo-group ${reveal.visible ? "is-in" : ""}`}>
        <div className="quiet-bridge-inner">
          <span className="quiet-rule st-1" aria-hidden="true" />
          <p className="quiet-statement st-2">
            {zh ? (
              <>
                不只是又一个聊天窗口——
                <span>而是让团队与多模型在本机并肩交付的操作系统。</span>
              </>
            ) : (
              <>
                Not another chat tab—
                <span>a local-first workspace where teams and models ship together.</span>
              </>
            )}
          </p>
        </div>
      </div>
    </section>
  );
}
