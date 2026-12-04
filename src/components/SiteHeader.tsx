import { Star } from "lucide-react";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import type { Lang } from "../i18n/useLang.ts";
import { GitHubLogo, ThreePaceWordmark } from "./BrandIcons.tsx";

export interface SiteHeaderProps {
  activePage: "home" | "privacy" | "terms" | "support";
  lang: Lang;
  onToggleLang: () => void;
  siteData: LiveSiteData;
}

export function SiteHeader({ activePage, lang, onToggleLang, siteData }: SiteHeaderProps) {
  const zh = lang === "zh";

  return (
    <div className="site-header-wrap">
      <header className="site-header">
        <a href="./index.html" className="header-brand" aria-label="3pace Home">
          <ThreePaceWordmark height={19} />
          <span className="status-dot" title={zh ? "本地优先 · 在线" : "Local-first · Online"} />
        </a>

        <nav className="header-nav" aria-label="Primary">
          <a href="./index.html#capabilities" className={activePage === "home" ? "is-active" : undefined}>
            {zh ? "核心能力" : "Capabilities"}
          </a>
          <a href="./index.html#remote">
            {zh ? "远程控制" : "Remote"}
          </a>
          <a href="./index.html#download">
            {zh ? "下载" : "Download"}
          </a>
        </nav>

        <div className="header-actions">
          <a
            href={SITE_CONFIG.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="pill-ghost tabular"
            title={siteData.isMock ? (zh ? "当前为测试星数（Mock）" : "Mock Star Count") : "GitHub Stars"}
          >
            <GitHubLogo size={14} />
            <Star size={12.5} fill="currentColor" style={{ color: "#EAB308" }} />
            <span>{siteData.stars > 0 ? siteData.stars.toLocaleString() : "—"}</span>
          </a>

          <button type="button" onClick={onToggleLang} className="pill-ghost">
            {zh ? "EN" : "中文"}
          </button>

          <a href="./index.html#download" className="btn btn-primary btn-sm">
            {zh ? "下载" : "Get 3pace"}
          </a>
        </div>
      </header>
    </div>
  );
}
