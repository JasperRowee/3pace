export type SiteDataMode = "mock" | "live";

export interface ReleaseAssetInfo {
  version: string;
  releasedAt: string;
  arm64Url: string;
  arm64FileName: string;
  arm64Size: string;
  arm64Sha256: string;
  x64Url: string;
  x64FileName: string;
  x64Size: string;
  x64Sha256: string;
  minMacOs: string;
}

export interface SiteConfig {
  /** Switch to "live" once the real GitHub Releases & TestFlight links are ready */
  mode: SiteDataMode;
  brandName: string;
  domain: string;
  githubRepo: string;
  githubUrl: string;
  contactEmail: string;
  privacyUpdatedAtZh: string;
  privacyUpdatedAtEn: string;
  mock: {
    stars: number;
    testFlightUrl: string;
    testFlightBuild: string;
    minIos: string;
    release: ReleaseAssetInfo;
  };
  live: {
    testFlightUrl: string;
    testFlightBuild: string;
    minIos: string;
    fallbackRelease: ReleaseAssetInfo;
  };
}

/**
 * Single source of truth for DMG links, TestFlight URL, GitHub Stars, and Legal metadata.
 * Currently running in "mock" mode for UI & flow testing; flip `mode` to "live" to fetch
 * real GitHub Stars & latest DMG release assets automatically.
 */
export const SITE_CONFIG: SiteConfig = {
  mode: "mock",
  brandName: "3pace",
  domain: "3pace.app",
  githubRepo: "JasperRowee/3pace",
  githubUrl: "https://github.com/JasperRowee/3pace",
  contactEmail: "jasperrowee@gmail.com",
  privacyUpdatedAtZh: "2026 年 12 月 4 日",
  privacyUpdatedAtEn: "December 4, 2026",
  mock: {
    stars: 1284,
    testFlightUrl: "https://testflight.apple.com/join/MOCK3PACE",
    testFlightBuild: "0.2.0 (24)",
    minIos: "iOS 17.0+",
    release: {
      version: "v0.2.0-preview",
      releasedAt: "2026-12-04",
      arm64Url: "#mock-dmg-arm64",
      arm64FileName: "3pace-0.2.0-preview-arm64.dmg",
      arm64Size: "68.4 MB",
      arm64Sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      x64Url: "#mock-dmg-x64",
      x64FileName: "3pace-0.2.0-preview-x64.dmg",
      x64Size: "71.2 MB",
      x64Sha256: "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4",
      minMacOs: "macOS 14.0 Sonoma+",
    },
  },
  live: {
    testFlightUrl: "https://testflight.apple.com/join/REPLACE_ME",
    testFlightBuild: "0.2.0",
    minIos: "iOS 17.0+",
    fallbackRelease: {
      version: "v0.2.0",
      releasedAt: "2026-12-04",
      arm64Url: "https://github.com/JasperRowee/3pace/releases/latest",
      arm64FileName: "3pace-latest-arm64.dmg",
      arm64Size: "~68 MB",
      arm64Sha256: "",
      x64Url: "https://github.com/JasperRowee/3pace/releases/latest",
      x64FileName: "3pace-latest-x64.dmg",
      x64Size: "~71 MB",
      x64Sha256: "",
      minMacOs: "macOS 14.0 Sonoma+",
    },
  },
};

export interface LiveSiteData {
  isMock: boolean;
  stars: number;
  testFlightUrl: string;
  testFlightBuild: string;
  minIos: string;
  release: ReleaseAssetInfo;
}

export function getInitialSiteData(): LiveSiteData {
  if (SITE_CONFIG.mode === "mock") {
    return {
      isMock: true,
      stars: SITE_CONFIG.mock.stars,
      testFlightUrl: SITE_CONFIG.mock.testFlightUrl,
      testFlightBuild: SITE_CONFIG.mock.testFlightBuild,
      minIos: SITE_CONFIG.mock.minIos,
      release: SITE_CONFIG.mock.release,
    };
  }
  return {
    isMock: false,
    stars: 0,
    testFlightUrl: SITE_CONFIG.live.testFlightUrl,
    testFlightBuild: SITE_CONFIG.live.testFlightBuild,
    minIos: SITE_CONFIG.live.minIos,
    release: SITE_CONFIG.live.fallbackRelease,
  };
}

export async function fetchLiveGitHubData(current: LiveSiteData): Promise<LiveSiteData> {
  if (SITE_CONFIG.mode === "mock") return current;
  let nextStars = current.stars;
  let nextRelease = current.release;

  try {
    const repoRes = await fetch(`https://api.github.com/repos/${SITE_CONFIG.githubRepo}`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (repoRes.ok) {
      const repoJson = (await repoRes.json()) as { stargazers_count?: number };
      if (typeof repoJson.stargazers_count === "number") {
        nextStars = repoJson.stargazers_count;
      }
    }
  } catch {
    // Keep fallback stars
  }

  try {
    const relRes = await fetch(`https://api.github.com/repos/${SITE_CONFIG.githubRepo}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (relRes.ok) {
      const relJson = (await relRes.json()) as {
        tag_name?: string;
        published_at?: string;
        assets?: Array<{ name: string; browser_download_url: string; size?: number }>;
      };
      const assets = relJson.assets ?? [];
      const arm64 = assets.find((a) => /arm64\.dmg$/i.test(a.name));
      const x64 = assets.find((a) => /x64\.dmg$/i.test(a.name));
      const fmtSize = (bytes?: number) =>
        bytes && bytes > 0 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : "~68 MB";
      nextRelease = {
        ...nextRelease,
        version: relJson.tag_name || nextRelease.version,
        releasedAt: relJson.published_at ? relJson.published_at.slice(0, 10) : nextRelease.releasedAt,
        arm64Url: arm64?.browser_download_url || nextRelease.arm64Url,
        arm64FileName: arm64?.name || nextRelease.arm64FileName,
        arm64Size: arm64 ? fmtSize(arm64.size) : nextRelease.arm64Size,
        x64Url: x64?.browser_download_url || nextRelease.x64Url,
        x64FileName: x64?.name || nextRelease.x64FileName,
        x64Size: x64 ? fmtSize(x64.size) : nextRelease.x64Size,
      };
    }
  } catch {
    // Keep fallback release
  }

  return { ...current, stars: nextStars, release: nextRelease };
}
