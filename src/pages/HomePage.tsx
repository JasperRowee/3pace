import { useEffect, useState } from "react";
import {
  fetchLiveGitHubData,
  getInitialSiteData,
  type LiveSiteData,
} from "../config/site.ts";
import { useAtmosphere } from "../hooks/useAtmosphere.ts";
import { useLang } from "../i18n/useLang.ts";
import { MockDmgModal, TestFlightModal } from "../components/DownloadModals.tsx";
import { EcosystemBand } from "../components/EcosystemBand.tsx";
import { EngineDarkBand } from "../components/EngineDarkBand.tsx";
import { FramelessDownload } from "../components/FramelessDownload.tsx";
import { SecurityRemoteBand } from "../components/SecurityRemoteBand.tsx";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";
import { StudioHero } from "../components/StudioHero.tsx";
import { TeamWorkflowBand } from "../components/TeamWorkflowBand.tsx";
import { WorkspaceFlowStage } from "../components/WorkspaceFlowStage.tsx";

export function HomePage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());
  const [arch, setArch] = useState<"arm64" | "x64">("arm64");
  const [tfOpen, setTfOpen] = useState(false);
  const [mockDmgOpen, setMockDmgOpen] = useState(false);
  const { darkZoneRef, isDarkNav } = useAtmosphere();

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
        {/* Hero · Brand-New Living Shapes Ensemble & Multi-Modal Positioning */}
        <StudioHero
          lang={lang}
          siteData={siteData}
          onDownloadMac={() => handleDownloadMac("arm64")}
          onOpenTestFlight={() => setTfOpen(true)}
        />

        {/* Act 01 · Multi-Agent Team Rooms, Custom Workflow Nets DAG & Approval Boundaries */}
        <TeamWorkflowBand lang={lang} />

        {/* Act 02 · Integrated Editors, Local File Vault & Inline Hunk Diff */}
        <WorkspaceFlowStage lang={lang} />

        {/* Act 03 · Obsidian Dark Theater: Model Lab Routing, Adaptive Skills & KV Cache */}
        <EngineDarkBand lang={lang} atmosphereRef={darkZoneRef} />

        {/* Act 04 · Extended Workspace: MiniApps, Connected Apps, Inbox & Cron Routines */}
        <EcosystemBand lang={lang} />

        {/* Act 05 · Local-First Guardrails + 60fps Remote Mac Control */}
        <SecurityRemoteBand lang={lang} />

        {/* Act 06 · Featherlight Download */}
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
