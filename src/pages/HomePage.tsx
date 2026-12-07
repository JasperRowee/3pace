import { useEffect, useState } from "react";
import {
  fetchLiveGitHubData,
  getInitialSiteData,
  type LiveSiteData,
} from "../config/site.ts";
import { useAtmosphere } from "../hooks/useAtmosphere.ts";
import { useLang } from "../i18n/useLang.ts";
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
        {/* Act 1 · Unified Hero + Organic Scattered V4 3D Bot Field */}
        <HeroRockStage
          lang={lang}
          siteData={siteData}
          onDownloadMac={() => handleDownloadMac("arm64")}
          onOpenTestFlight={() => setTfOpen(true)}
        />

        {/* Act 2 · Frameless Collaboration & Mobile Segmented Showcase */}
        <FramelessFlows lang={lang} />

        {/* Act 3 · Seamless Obsidian Dark Zone (Mobile Swipe Arena + 3-Col Metrics + Accordion) */}
        <FramelessObsidian lang={lang} atmosphereRef={darkZoneRef} />

        {/* Act 4 · Frameless Companion & Mobile Thumb Trackpad */}
        <FramelessCompanion lang={lang} />

        {/* Act 5 · Featherlight Download (Mobile Defaults to iOS TestFlight) */}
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
