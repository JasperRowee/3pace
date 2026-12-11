import { useLayoutEffect, useRef, useState } from "react";

function lerp(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Smoothly interpolates the entire document's background atmosphere between
 * pure gallery white (#FFFFFF) and deep obsidian (#090A0D) cleanly inside the
 * breathing corridor around the dark chapter — zero hard seams, zero lag,
 * and crisp contrast on both light and dark neighbors.
 */
export function useAtmosphere(rebindKey?: unknown) {
  const darkZoneRef = useRef<HTMLElement | null>(null);
  const [isDarkNav, setIsDarkNav] = useState(false);

  useLayoutEffect(() => {
    const zone = darkZoneRef.current;
    let raf = 0;

    const update = () => {
      raf = 0;
      const rect = zone?.getBoundingClientRect();
      const vh = window.innerHeight || 900;

      // Dim smoothly as the dark section enters the upper-middle corridor (after #collab exits)
      const enterT = rect ? smoothstep((vh * 0.68 - rect.top) / (vh * 0.42)) : 0;
      // Brighten back cleanly before #mobile's heading reaches mid-screen
      const exitT = rect ? smoothstep((rect.bottom - vh * 0.34) / (vh * 0.42)) : 0;
      const darkness = Math.max(0, Math.min(1, Math.min(enterT, exitT)));

      const r = lerp(255, 9, darkness);
      const g = lerp(255, 10, darkness);
      const b = lerp(255, 13, darkness);

      const root = document.documentElement;
      root.style.setProperty("--atmo-bg", `rgb(${r}, ${g}, ${b})`);
      root.style.setProperty("--atmo-dark", darkness.toFixed(3));
      root.dataset.atmosphere = darkness > 0.5 ? "dark" : "light";

      // Keep navbar polarity locked directly to the exact same atmosphere threshold
      const navDark = darkness > 0.5;
      setIsDarkNav((prev) => (prev === navDark ? prev : navDark));
    };

    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      document.documentElement.style.removeProperty("--atmo-bg");
      document.documentElement.style.removeProperty("--atmo-dark");
      delete document.documentElement.dataset.atmosphere;
    };
  }, [rebindKey]);

  return { darkZoneRef, isDarkNav };
}
