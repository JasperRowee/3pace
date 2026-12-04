import { SITE_CONFIG } from "../config/site.ts";
import type { Lang } from "../i18n/useLang.ts";
import { ThreePaceWordmark } from "./BrandIcons.tsx";

export function SiteFooter({ lang }: { lang: Lang }) {
  const zh = lang === "zh";

  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <ThreePaceWordmark height={16} />
          <span style={{ fontSize: 13, color: "var(--ink-3)" }}>
            {zh ? "本地优先的多模型 AI 协同空间 · © 2026" : "Local-first multi-model AI workspace · © 2026"}
          </span>
        </div>

        <div className="footer-links">
          <a href="./privacy.html">{zh ? "隐私政策" : "Privacy Policy"}</a>
          <a href="./terms.html">{zh ? "使用条款" : "Terms"}</a>
          <a href="./support.html">{zh ? "支持与反馈" : "Support"}</a>
          <a href={SITE_CONFIG.githubUrl} target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          <a href={`mailto:${SITE_CONFIG.contactEmail}`}>{SITE_CONFIG.contactEmail}</a>
        </div>
      </div>
    </footer>
  );
}
