import { useEffect, useState } from "react";
import { getNativeConfig, type ThreePaceNativeConfig } from "./api.ts";

export type DuoSideEdge = "trailing" | "leading" | "none";
export type DuoRailEdge = "right" | "left" | null;

export interface DuoLayoutState {
  width: number;
  height: number;
  isDuoWide: boolean;
  isSplitWide: boolean;
  duoSideEdge: DuoSideEdge;
  railEdge: DuoRailEdge;
}

function normalizeDuoSideEdge(value: unknown): DuoSideEdge {
  if (value === "leading" || value === "trailing" || value === "none") {
    return value;
  }
  return "none";
}

function readViewportSize(): { width: number; height: number } {
  if (typeof window === "undefined") {
    return { width: 390, height: 844 };
  }
  return {
    width: window.innerWidth || 390,
    height: window.innerHeight || 844,
  };
}

export function useDuoLayout(options?: { embeddedPreview?: boolean }): DuoLayoutState {
  const embeddedPreview = Boolean(options?.embeddedPreview);
  const [size, setSize] = useState<{ width: number; height: number }>(readViewportSize);
  const [matchesWideMedia, setMatchesWideMedia] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return readViewportSize().width >= 600;
    }
    return window.matchMedia("(min-width: 600px)").matches;
  });
  const [duoSideEdge, setDuoSideEdge] = useState<DuoSideEdge>(() =>
    normalizeDuoSideEdge(getNativeConfig()?.duoSideEdge),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const syncSize = () => {
      setSize(readViewportSize());
    };

    const mql = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 600px)") : null;
    const handleMediaChange = (e: MediaQueryListEvent) => {
      setMatchesWideMedia(e.matches);
      syncSize();
    };

    const handleNativeConfig = (e: Event) => {
      const detail = (e as CustomEvent<ThreePaceNativeConfig | undefined>).detail;
      const edge = detail?.duoSideEdge ?? getNativeConfig()?.duoSideEdge;
      if (edge !== undefined) {
        setDuoSideEdge(normalizeDuoSideEdge(edge));
      }
      syncSize();
    };

    syncSize();
    if (mql) {
      setMatchesWideMedia(mql.matches);
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", handleMediaChange);
      } else {
        mql.addListener(handleMediaChange);
      }
    }

    window.addEventListener("resize", syncSize);
    window.addEventListener("orientationchange", syncSize);
    window.addEventListener("3pace:native-config", handleNativeConfig);

    return () => {
      window.removeEventListener("resize", syncSize);
      window.removeEventListener("orientationchange", syncSize);
      window.removeEventListener("3pace:native-config", handleNativeConfig);
      if (mql) {
        if (typeof mql.removeEventListener === "function") {
          mql.removeEventListener("change", handleMediaChange);
        } else {
          mql.removeListener(handleMediaChange);
        }
      }
    };
  }, []);

  const hasSystemSideRail = duoSideEdge === "trailing" || duoSideEdge === "leading";
  const isDuoWide = !embeddedPreview && (hasSystemSideRail || size.width >= 600 || matchesWideMedia);
  const isSplitWide = !embeddedPreview && size.width >= 660;
  const railEdge: DuoRailEdge = isDuoWide ? (duoSideEdge === "leading" ? "left" : "right") : null;

  return {
    width: size.width,
    height: size.height,
    isDuoWide,
    isSplitWide,
    duoSideEdge,
    railEdge,
  };
}
