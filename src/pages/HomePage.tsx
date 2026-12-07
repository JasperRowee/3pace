import { useEffect, useState } from "react";
import { Smartphone, Star } from "lucide-react";
import {
  SITE_CONFIG,
  fetchLiveGitHubData,
  getInitialSiteData,
  type LiveSiteData,
} from "../config/site.ts";
import { useAtmosphere } from "../hooks/useAtmosphere.ts";
import { useLang } from "../i18n/useLang.ts";
import { AppleLogo, GitHubLogo } from "../components/BrandIcons.tsx";
import { MockDmgModal, TestFlightModal } from "../components/DownloadModals.tsx";
import { FramelessCompanion } from "../components/FramelessCompanion.tsx";
import { FramelessDownload } from "../components/FramelessDownload.tsx";
import { FramelessFlows } from "../components/FramelessFlows.tsx";
import { FramelessObsidian } from "../components/FramelessObsidian.tsx";
import { HeroRockStage } from "../components/HeroRockStage.tsx";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";

export function HomePage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());
  const [arch, setArch] = useState<"arm64" | "x64">("arm64");
  const [tfOpen, setTfOpen] = useState(false);
  const [mockDmgOpen, setMockDmgOpen] = useState(false);
  const { darkZoneRef, isDarkNav } = useAtmosphere();

  useEffect(() => {
    document.title = zh ? "3pace — 多模型与真人团队的本地协作空间" : "3pace — Local-first workspace for humans & AI teams";
  }, [zh]);

  useEffect(() => {
    let active = true;
    void fetchLiveGitHubData(siteData).then((next) => {
      if (active) setSiteData(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleDownloadMac = (selectedArch: "arm64" | "x64" = arch) => {
    setArch(selectedArch);
    if (siteData.isMock) {
      setMockDmgOpen(true);
      return;
    }
    const url = selectedArch === "arm64" ? siteData.release.arm64Url : siteData.release.x64Url;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      <SiteHeader
        activePage="home"
        lang={lang}
        onToggleLang={() => setLang(zh ? "en" : "zh")}
        siteData={siteData}
        isDark={isDarkNav}
      />

      <main>
        {/* Act 1 · Pure White Opening + Living 3D Member Rock Stage */}
        <section className="hero hero-light">
          <div className="hero-aura" aria-hidden="true" />
          <div className="container">
            <div className="hero-eyebrow">
              <span className="hero-badge-tag">{siteData.release.version}</span>
              <span>
                {zh ? "macOS 桌面端 + iOS 伴侣端 · 本地优先" : "macOS Desktop + iOS Companion · Local-First"}
              </span>
            </div>

            <h1 className="hero-title">
              {zh ? (
                <>
                  让真人团队，与各自的 Agent{" "}
                  <br className="hero-br-desktop" />
                  在同一张桌面并肩工作。
                </>
              ) : (
                <>
                  Humans and their AI agents,{" "}
                  <br className="hero-br-desktop" />
                  working side by side locally.
                </>
              )}
            </h1>

            <p className="hero-subtitle">
              {zh
                ? "把你、队友以及各自的 Claude、GPT、Gemini、Grok 放进同一个加密本地工作台——没有云端中间商，也没有杂乱边界。"
                : "Bring teammates and their own Claude, GPT, Gemini, and Grok agents into one encrypted local workspace—zero cloud relays, zero clutter."}
            </p>

            <div className="hero-ctas">
              <button type="button" onClick={() => handleDownloadMac("arm64")} className="btn btn-primary hero-cta-main">
                <AppleLogo size={16} />
                <span>{zh ? "下载 macOS 版 (.dmg)" : "Download for macOS (.dmg)"}</span>
              </button>

              <button type="button" onClick={() => setTfOpen(true)} className="btn btn-secondary hero-cta-sub">
                <Smartphone size={16} />
                <span>{zh ? "加入 iOS TestFlight" : "Join iOS TestFlight"}</span>
              </button>

              <a
                href={SITE_CONFIG.githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary hero-cta-sub tabular"
              >
                <GitHubLogo size={15} />
                <Star size={14} fill="currentColor" style={{ color: "#EAB308" }} />
                <span>{siteData.stars.toLocaleString()}</span>
              </a>
            </div>
          </div>
        </section>

        <HeroRockStage lang={lang} />

        {/* Act 2 · Frameless Live Collaboration & Approve-Before-Write Strips */}
        <FramelessFlows lang={lang} />

        {/* Act 3 · Seamless Obsidian Dark Atmosphere: Blind Arena + Swiss Index */}
        <FramelessObsidian lang={lang} atmosphereRef={darkZoneRef} />

        {/* Act 4 · Frameless Mobile Companion & Remote Trackpad */}
        <FramelessCompanion lang={lang} />

        {/* Act 5 · Featherlight Segmented Download Band */}
        <FramelessDownload
          lang={lang}
          siteData={siteData}
          arch={arch}
          onChangeArch={setArch}
          onDownloadMac={handleDownloadMac}
          onOpenTestFlight={() => setTfOpen(true)}
        />
      </main>

      <SiteFooter lang={lang} />

      <TestFlightModal open={tfOpen} onClose={() => setTfOpen(false)} lang={lang} siteData={siteData} />
      <MockDmgModal open={mockDmgOpen} arch={arch} onClose={() => setMockDmgOpen(false)} lang={lang} siteData={siteData} />
    </>
  );
}
