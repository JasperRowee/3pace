import "../styles/mobile-flagship.css";
import type { HomeViewProps } from "../types/homeView.ts";
import { MobileDownloadFinale } from "./MobileDownloadFinale.tsx";
import { MobileEcosystem } from "./MobileEcosystem.tsx";
import { MobileEngineDark } from "./MobileEngineDark.tsx";
import { MobileHero } from "./MobileHero.tsx";
import { MobileSecurityRemote } from "./MobileSecurityRemote.tsx";
import { MobileTeamDeck } from "./MobileTeamDeck.tsx";
import { MobileWorkspace } from "./MobileWorkspace.tsx";

/**
 * 3pace Mobile Flagship Home (<= 768px)
 * Medium-native iOS editorial & tactile architecture designed from first principles
 * for one-handed thumb flow on 375px / 390px / 430px viewports.
 */
export function MobileHome({
  lang,
  siteData,
  arch,
  onChangeArch,
  onDownloadMac,
  onOpenTestFlight,
  darkZoneRef,
}: HomeViewProps) {
  return (
    <div className="mb-root">
      {/* 00 · Poster Hero + Fingertip Living Shapes Playground + Manifesto */}
      <MobileHero
        lang={lang}
        siteData={siteData}
        onDownloadMac={onDownloadMac}
        onOpenTestFlight={onOpenTestFlight}
      />

      {/* 01 · #team-flow · Full-Bleed Swipeable Story Deck */}
      <MobileTeamDeck lang={lang} />

      {/* 02 · #workspace · 4-Slot Thumb Workbench + 9-Editor Swipe Gallery */}
      <MobileWorkspace lang={lang} />

      {/* 03 · #engine-lab (ref={darkZoneRef}) · Obsidian Dark Theater */}
      <MobileEngineDark lang={lang} darkZoneRef={darkZoneRef} />

      {/* 04 · #ecosystem · Varied-Rhythm Magazine Card Stream */}
      <MobileEcosystem lang={lang} />

      {/* 05 · #security-remote · Full-Width 60fps Remote Mac Trackpad + Pocket Sign-Off */}
      <MobileSecurityRemote lang={lang} />

      {/* 06 · #download · iOS-First Sculptural Finale */}
      <MobileDownloadFinale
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
