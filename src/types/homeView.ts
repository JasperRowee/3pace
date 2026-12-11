import type { RefObject } from "react";
import type { LiveSiteData } from "../config/site.ts";
import type { Lang } from "../i18n/useLang.ts";

/**
 * Shared contract between DesktopHome (>= 769px) and MobileHome (<= 768px).
 * Both platforms share the exact same brand truth, data, i18n, and Living Shapes
 * engine, while rendering 100% independent medium-native architectures with zero
 * mutual compromise.
 */
export interface HomeViewProps {
  lang: Lang;
  siteData: LiveSiteData;
  arch: "arm64" | "x64";
  onChangeArch: (arch: "arm64" | "x64") => void;
  onDownloadMac: (arch?: "arm64" | "x64") => void;
  onOpenTestFlight: () => void;
  darkZoneRef: RefObject<HTMLElement | null>;
}
