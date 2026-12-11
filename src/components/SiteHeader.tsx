import { useEffect, useId, useRef, useState } from "react";
import { Menu, Star, X } from "lucide-react";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import type { Lang } from "../i18n/useLang.ts";
import { GitHubLogo, ThreePaceWordmark } from "./BrandIcons.tsx";

export interface SiteHeaderProps {
  activePage: "home" | "editors" | "privacy" | "terms" | "support";
  lang: Lang;
  onToggleLang: () => void;
  siteData: LiveSiteData;
  isDark?: boolean;
}

const SECTION_IDS = ["team-flow", "workspace", "engine-lab", "ecosystem", "security-remote", "download"] as const;

export function SiteHeader({ activePage, lang, onToggleLang, siteData, isDark = false }: SiteHeaderProps) {
  const zh = lang === "zh";
  const [readPct, setReadPct] = useState(0);
  const [activeSection, setActiveSection] = useState<string>("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isMobile = useIsMobile(768);
  const isDrawerOpen = isMobile && drawerOpen;
  const drawerId = useId();
  const menuRef = useRef<HTMLButtonElement>(null);
  const sectionHref = (id: string) => `${activePage === "home" ? "" : "./index.html"}#${id}`;
  const downloadHref = sectionHref("download");

  const closeDrawer = () => {
    setDrawerOpen(false);
    menuRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!isMobile) setDrawerOpen(false);
  }, [isMobile]);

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
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [activePage, isMobile]);

  useEffect(() => {
    if (!isDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDrawerOpen]);

  const navItems: readonly { id: string; num: string; label: string; href: string }[] = [
    { id: "team-flow", num: "01", label: zh ? "团队与流程" : "Teams", href: sectionHref("team-flow") },
    { id: "editors", num: "02", label: zh ? "编辑器" : "Editors", href: "./editors.html" },
    { id: "engine-lab", num: "03", label: zh ? "模型与缓存" : "Models", href: sectionHref("engine-lab") },
    { id: "ecosystem", num: "04", label: zh ? "多元生态" : "Ecosystem", href: sectionHref("ecosystem") },
    { id: "security-remote", num: "05", label: zh ? "安全与远程" : "Security", href: sectionHref("security-remote") },
    { id: "download", num: "06", label: zh ? "下载" : "Download", href: downloadHref },
  ];

  return (
    <div className="site-header-wrap">
      <header className={`site-header ${isDark ? "is-dark" : ""}`}>
        <a href="./index.html" className="header-brand" aria-label="3pace Home">
          <ThreePaceWordmark height={19} />
          <span className="status-dot" title={zh ? "本地优先 · 在线" : "Local-first · Online"} />
        </a>

        <nav className="header-nav" aria-label="Primary">
          {navItems.map((item) => {
            const isActive =
              (activePage === "editors" && item.id === "editors") ||
              (activePage === "home" && activeSection === item.id);
            return (
              <a
                key={item.id}
                href={item.href}
                className={isActive ? "is-active" : undefined}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="header-actions">
          <a
            href={SITE_CONFIG.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="pill-ghost tabular header-gh-pill"
            title={siteData.isMock ? (zh ? "当前为测试星数（Mock）" : "Mock Star Count") : "GitHub Stars"}
          >
            <GitHubLogo size={14} />
            <Star size={12.5} fill="currentColor" style={{ color: "#EAB308" }} />
            <span>{siteData.stars > 0 ? siteData.stars.toLocaleString() : "—"}</span>
          </a>

          <button type="button" onClick={onToggleLang} className="pill-ghost header-lang-btn">
            {zh ? "EN" : "中文"}
          </button>

          <a href={downloadHref} className="btn btn-primary btn-sm header-dl-btn">
            {zh ? "下载" : "Get 3pace"}
          </a>

          <button
            type="button"
            className="header-menu-btn"
            ref={menuRef}
            aria-controls={drawerId}
            aria-label={isDrawerOpen ? (zh ? "关闭导航菜单" : "Close menu") : (zh ? "打开导航菜单" : "Open menu")}
            aria-expanded={isDrawerOpen}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            {isDrawerOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>

        {/* Subtle Hairline Scroll Reading Progress */}
        {activePage === "home" && (
          <div className="header-progress-track" aria-hidden="true">
            <div className="header-progress-fill" style={{ width: `${readPct.toFixed(1)}%` }} />
          </div>
        )}
      </header>

      {/* Mobile Dropdown Drawer — Minimal Swiss Index (Zero Bottom Bar) */}
      {isDrawerOpen && <div className="mobile-drawer-backdrop" onClick={closeDrawer} aria-hidden="true" />}
      <nav
        id={drawerId}
        className={`mobile-drawer ${isDark ? "is-dark" : ""}${isDrawerOpen ? " is-open" : ""}`}
        inert={!isDrawerOpen}
        aria-label={zh ? "移动导航" : "Mobile Navigation"}
      >
        <div className="mobile-drawer-links">
          {navItems.map((item) => {
            const isActive =
              (activePage === "editors" && item.id === "editors") ||
              (activePage === "home" && activeSection === item.id);
            return (
              <a
                key={item.id}
                href={item.href}
                onClick={closeDrawer}
                className={isActive ? "is-active" : undefined}
              >
                <span className="mobile-drawer-num tabular">{item.num}</span>
                <span>{item.label}</span>
              </a>
            );
          })}
        </div>

        <div className="mobile-drawer-divider" />

        <div className="mobile-drawer-foot">
          <a
            href={SITE_CONFIG.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mobile-drawer-gh tabular"
            onClick={closeDrawer}
          >
            <GitHubLogo size={15} />
            <Star size={13} fill="currentColor" style={{ color: "#EAB308" }} />
            <span>GitHub · {siteData.stars > 0 ? siteData.stars.toLocaleString() : "—"}</span>
          </a>

          <div className="mobile-drawer-subpages">
            <a href="./support.html" onClick={closeDrawer}>{zh ? "支持" : "Support"}</a>
            <a href="./privacy.html" onClick={closeDrawer}>{zh ? "隐私" : "Privacy"}</a>
            <a href="./terms.html" onClick={closeDrawer}>{zh ? "条款" : "Terms"}</a>
          </div>
        </div>
      </nav>
    </div>
  );
}
