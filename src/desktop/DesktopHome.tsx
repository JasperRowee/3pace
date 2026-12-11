import "../styles/desktop-flagship.css";
import type { HomeViewProps } from "../types/homeView.ts";
import { DesktopEcosystem } from "./DesktopEcosystem.tsx";
import { DesktopEngineLab } from "./DesktopEngineLab.tsx";
import { DesktopFinale } from "./DesktopFinale.tsx";
import { DesktopHero } from "./DesktopHero.tsx";
import { DesktopSecurityRemote } from "./DesktopSecurityRemote.tsx";
import { DesktopTeamFlow } from "./DesktopTeamFlow.tsx";
import { DesktopWorkspace } from "./DesktopWorkspace.tsx";

export function DesktopHome({
  lang,
  siteData,
  arch,
  onChangeArch,
  onDownloadMac,
  onOpenTestFlight,
  darkZoneRef,
}: HomeViewProps) {
  return (
    <div className="dk-root">
      {/* 0 · Asymmetric Sculptural Widescreen Hero + Breathing Manifesto Strip */}
      <DesktopHero
        lang={lang}
        siteData={siteData}
        onDownloadMac={() => onDownloadMac(arch)}
        onOpenTestFlight={onOpenTestFlight}
      />

      {/* Act 01 (#team-flow) · Human+AI Room × SVG Bezier Workflow Net × Tilted Approval Ticket */}
      <DesktopTeamFlow lang={lang} />

      {/* Act 02 (#workspace) · Tactile macOS Workbench + 9 Shipped Editors Asymmetric Spread */}
      <DesktopWorkspace lang={lang} />

      {/* Act 03 (#engine-lab) · Obsidian Dark Theater (mounts darkZoneRef for useAtmosphere) */}
      <DesktopEngineLab lang={lang} darkZoneRef={darkZoneRef} />

      {/* Act 04 (#ecosystem) · 4-Piece Asymmetric Editorial Spread (Zero Hidden Tabs) */}
      <DesktopEcosystem lang={lang} />

      {/* Act 05 (#security-remote) · Local Sovereignty Manifesto × 60fps Remote Mac Sculpture */}
      <DesktopSecurityRemote lang={lang} />

      {/* Finale (#download) · Sculptural Frameless Download Ending */}
      <DesktopFinale
        lang={lang}
        siteData={siteData}
        arch={arch}
        onChangeArch={onChangeArch}
        onDownloadMac={onDownloadMac}
        onOpenTestFlight={onOpenTestFlight}
      />
    </div>
  );
}
