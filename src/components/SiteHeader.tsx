import { useEffect, useState } from "react";
import { Star } from "lucide-react";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import type { Lang } from "../i18n/useLang.ts";
import { GitHubLogo, ThreePaceWordmark } from "./BrandIcons.tsx";

export interface SiteHeaderProps {
  activePage: "home" | "privacy" | "terms" | "support";
  lang: Lang;
  onToggleLang: () => void;
  siteData: LiveSiteData;
  isDark?: boolean;
}

const SECTION_IDS = ["collab", "arena", "os-control", "mobile", "workflows", "download"] as const;

export function SiteHeader({ activePage, lang, onToggleLang, siteData, isDark = false }: SiteHeaderProps) {
  const zh = lang === "zh";
  const [readPct, setReadPct] = useState(0);
  const [activeSection, setActiveSection] = useState<string>("");

  useEffect(() => {
    const onScroll = () => {
      const doc = document.documentElement;
      const max = Math.max(1, doc.scrollHeight - window.innerHeight);
      setReadPct(Math.max(0, Math.min(100, (window.scrollY / max) * 100)));

      if (activePage !== "home") return;
      const triggerY = window.innerHeight * 0.36;
      let current = "";
      for (const id of SECTION_IDS) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= triggerY) {
          current = id;
        }
      }
      setActiveSection(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [activePage]);

  const navItems = [
    { id: "collab", label: zh ? "团队协作" : "Teams" },
    { id: "arena", label: zh ? "盲测榜单" : "Arena" },
    { id: "os-control", label: zh ? "权限审批" : "Approvals" },
    { id: "mobile", label: zh ? "移动端" : "Mobile" },
    { id: "workflows", label: zh ? "全栈能力" : "Platform" },
    { id: "download", label: zh ? "下载" : "Download" },
  ];

  return (
    <div className="site-header-wrap">
      <header className={`site-header ${isDark ? "is-dark" : ""}`} style={{ position: "relative", overflow: "hidden" }}>
        <a href="./index.html" className="header-brand" aria-label="3pace Home">
          <ThreePaceWordmark height={19} />
          <span className="status-dot" title={zh ? "本地优先 · 在线" : "Local-first · Online"} />
        </a>

        <nav className="header-nav" aria-label="Primary">
          {navItems.map((item) => (
            <a
              key={item.id}
              href={`./index.html#${item.id}`}
              className={activePage === "home" && activeSection === item.id ? "is-active" : undefined}
            >
              {item.label}
            </a>
          ))}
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

        {/* Subtle Hairline Scroll Reading Progress */}
        {activePage === "home" && (
          <div className="header-progress-track" aria-hidden="true">
            <div className="header-progress-fill" style={{ width: `${readPct.toFixed(1)}%` }} />
          </div>
        )}
      </header>
    </div>
  );
}
