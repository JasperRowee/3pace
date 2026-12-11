import { useEffect, useState } from "react";
import {
  fetchLiveGitHubData,
  getInitialSiteData,
  type LiveSiteData,
} from "../config/site.ts";
import { useAtmosphere } from "../hooks/useAtmosphere.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useLang } from "../i18n/useLang.ts";
import { MockDmgModal, TestFlightModal } from "../components/DownloadModals.tsx";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";
import { DesktopHome } from "../desktop/DesktopHome.tsx";
import { MobileHome } from "../mobile/MobileHome.tsx";

export function HomePage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());
  const [arch, setArch] = useState<"arm64" | "x64">("arm64");
  const [tfOpen, setTfOpen] = useState(false);
  const [mockDmgOpen, setMockDmgOpen] = useState(false);
  const isMobile = useIsMobile(768);
  const { darkZoneRef, isDarkNav } = useAtmosphere(isMobile);

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (!hash) return;
    const target = document.getElementById(hash);
    target?.scrollIntoView({ behavior: "instant" });
  }, []);

  useEffect(() => {
    document.title = zh
      ? "3pace — 人类团队与 AI 深度集成的多元工作台"
      : "3pace — Local-first multi-modal workspace for teams & AI";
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

  const viewProps = {
    lang,
    siteData,
    arch,
    onChangeArch: setArch,
    onDownloadMac: handleDownloadMac,
    onOpenTestFlight: () => setTfOpen(true),
    darkZoneRef,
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

      <main className={`site-home ${isMobile ? "is-mobile-home" : "is-desktop-home"}`}>
        {isMobile ? <MobileHome {...viewProps} /> : <DesktopHome {...viewProps} />}
      </main>

      <SiteFooter lang={lang} />

      <TestFlightModal open={tfOpen} onClose={() => setTfOpen(false)} lang={lang} siteData={siteData} />
      <MockDmgModal open={mockDmgOpen} arch={arch} onClose={() => setMockDmgOpen(false)} lang={lang} siteData={siteData} />
    </>
  );
}
