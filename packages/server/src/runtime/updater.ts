import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerEvent } from "@3pace/shared";

export const DEFAULT_GITHUB_REPO = "JasperRowee/3pace";

export interface UpdaterConfig {
  githubRepo?: string;
  updateUrl?: string;
  channel?: string;
  autoCheck?: boolean;
}

export interface ActiveBundleInfo {
  version: string;
  bundleDir: string;
  appliedAt: number;
  sourceUrl?: string;
  sha256?: string;
}

export interface ReleaseManifest {
  version: string;
  downloadUrl: string;
  assetName?: string;
  assetSize?: number;
  htmlUrl?: string;
  sha256?: string;
  notes?: string;
  publishedAt?: string;
}

export type UpdaterDownloadPhase = "idle" | "downloading" | "verifying" | "ready" | "error";

export interface UpdaterDownloadState {
  phase: UpdaterDownloadPhase;
  version?: string;
  assetName?: string;
  filePath?: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  sha256Verified?: boolean;
  sha256?: string;
  error?: string;
}

export interface UpdaterStatus {
  ok: boolean;
  currentVersion: string;
  channel: string;
  githubRepo: string;
  updateUrl: string | null;
  activeBundle: ActiveBundleInfo | null;
  installedVersions: string[];
  lastCheckedAt: number | null;
  latestRelease: ReleaseManifest | null;
  updateAvailable: boolean;
  readyToRestart: boolean;
  readyVersion: string | null;
  downloadState: UpdaterDownloadState;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  githubRepo: string;
  updateAvailable: boolean;
  latestRelease: ReleaseManifest | null;
  checkedAt: number;
  offline?: boolean;
  message?: string;
  error?: string;
}

export interface ApplyUpdateResult {
  ok: boolean;
  version?: string;
  bundleDir?: string;
  sha256?: string;
  restartRequired?: boolean;
  message?: string;
  error?: string;
}

export interface OpenInstallerResult {
  ok: boolean;
  filePath?: string;
  revealed?: boolean;
  error?: string;
}

export interface InstallAndRestartResult {
  ok: boolean;
  message?: string;
  error?: string;
}

interface GitHubReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
  digest?: unknown;
}

const DEFAULT_BASE_DIR = path.join(os.homedir(), ".3pace");
const ACTIVE_BUNDLE_FILENAME = "active-bundle.json";
const BACKGROUND_INITIAL_DELAY_MS = 15_000;
const BACKGROUND_POLL_INTERVAL_MS = 2 * 60 * 60 * 1000;
const LAUNCHD_SELF_UPDATE_LABEL = "io.3pace.selfupdate";

let lastCheckedAt: number | null = null;
let cachedLatestRelease: ReleaseManifest | null = null;
let downloadState: UpdaterDownloadState = {
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: 0,
  percent: 0,
};
let backgroundUpdaterStarted = false;
let backgroundUpdaterBaseDir: string | undefined;
let backgroundInitialTimer: ReturnType<typeof setTimeout> | null = null;
let backgroundIntervalTimer: ReturnType<typeof setInterval> | null = null;
let backgroundCheckInFlight = false;

export type UpdaterStatusEvent = Extract<ServerEvent, { type: "updater_status" }>;
export type UpdaterEventBroadcaster = (event: UpdaterStatusEvent) => void;

let updaterEventBroadcaster: UpdaterEventBroadcaster | null = null;

export function setUpdaterEventBroadcaster(fn: UpdaterEventBroadcaster | null): void {
  updaterEventBroadcaster = fn;
}

function broadcastUpdaterStatus(payload: {
  updateAvailable: boolean;
  readyToRestart: boolean;
  version?: string | null;
  phase?: string;
  percent?: number;
}): void {
  if (!updaterEventBroadcaster) return;
  try {
    updaterEventBroadcaster({
      type: "updater_status",
      updateAvailable: payload.updateAvailable,
      readyToRestart: payload.readyToRestart,
      version: payload.version ?? null,
      phase: payload.phase,
      percent: payload.percent,
      at: Date.now(),
    });
  } catch {
    // Isolate SSE broadcast errors from updater runtime
  }
}

function readPackageVersion(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../../package.json"),
    path.resolve(here, "../../package.json"),
  ];
  for (const pkgPath of candidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
        if (typeof parsed.version === "string" && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // try next candidate
    }
  }
  return "0.1.0";
}

function getUpdaterConfigPath(baseDir = DEFAULT_BASE_DIR): string {
  return path.join(baseDir, "updater.json");
}

function getUpdatesDir(baseDir = DEFAULT_BASE_DIR): string {
  return path.join(baseDir, "updates");
}

function getActiveBundlePath(baseDir = DEFAULT_BASE_DIR): string {
  return path.join(getUpdatesDir(baseDir), ACTIVE_BUNDLE_FILENAME);
}

function loadUpdaterConfig(baseDir = DEFAULT_BASE_DIR): UpdaterConfig {
  const cfgPath = getUpdaterConfigPath(baseDir);
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Partial<UpdaterConfig>;
    return {
      githubRepo: typeof raw.githubRepo === "string" && raw.githubRepo.trim() ? raw.githubRepo.trim() : undefined,
      updateUrl: typeof raw.updateUrl === "string" && raw.updateUrl.trim() ? raw.updateUrl.trim() : undefined,
      channel: typeof raw.channel === "string" && raw.channel.trim() ? raw.channel.trim() : undefined,
      autoCheck: typeof raw.autoCheck === "boolean" ? raw.autoCheck : undefined,
    };
  } catch {
    return {};
  }
}

export function saveUpdaterConfig(
  patch: Partial<UpdaterConfig>,
  baseDir = DEFAULT_BASE_DIR,
): UpdaterConfig {
  const current = loadUpdaterConfig(baseDir);
  const next: UpdaterConfig = { ...current };
  if (patch.githubRepo !== undefined) {
    next.githubRepo = patch.githubRepo.trim() || undefined;
  }
  if (patch.updateUrl !== undefined) {
    next.updateUrl = patch.updateUrl.trim() || undefined;
  }
  if (patch.channel !== undefined) {
    next.channel = patch.channel.trim() || undefined;
  }
  if (patch.autoCheck !== undefined) {
    next.autoCheck = Boolean(patch.autoCheck);
  }
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(getUpdaterConfigPath(baseDir), JSON.stringify(next, null, 2), "utf8");
  return next;
}

function resolveGithubRepo(cfg: UpdaterConfig): string {
  return process.env.THREEPACE_GITHUB_REPO?.trim() || cfg.githubRepo || DEFAULT_GITHUB_REPO;
}

function readActiveBundle(baseDir = DEFAULT_BASE_DIR): ActiveBundleInfo | null {
  const activePath = getActiveBundlePath(baseDir);
  if (!fs.existsSync(activePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(activePath, "utf8")) as Partial<ActiveBundleInfo>;
    if (typeof raw.version === "string" && typeof raw.bundleDir === "string") {
      return {
        version: raw.version,
        bundleDir: raw.bundleDir,
        appliedAt: typeof raw.appliedAt === "number" ? raw.appliedAt : Date.now(),
        sourceUrl: typeof raw.sourceUrl === "string" ? raw.sourceUrl : undefined,
        sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
      };
    }
  } catch {
    // ignore malformed file
  }
  return null;
}

function listInstalledVersions(baseDir = DEFAULT_BASE_DIR): string[] {
  const dir = getUpdatesDir(baseDir);
  if (!fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir)
      .filter((entry) => {
        if (entry === ACTIVE_BUNDLE_FILENAME || entry === "downloads" || entry.startsWith(".")) return false;
        try {
          return fs.statSync(path.join(dir, entry)).isDirectory();
        } catch {
          return false;
        }
      })
      .sort(compareSemver)
      .reverse();
  } catch {
    return [];
  }
}

function resolveEffectiveActiveBundle(baseDir: string, currentVersion: string): ActiveBundleInfo | null {
  const activeBundle = readActiveBundle(baseDir);
  if (!activeBundle) return null;
  if (compareSemver(currentVersion, activeBundle.version) >= 0) {
    try {
      const activePath = getActiveBundlePath(baseDir);
      if (fs.existsSync(activePath)) fs.unlinkSync(activePath);
    } catch {
      // ignore cleanup error
    }
    return null;
  }
  return activeBundle;
}

function parseSemverParts(raw: string): { core: number[]; pre: string[] } {
  const withoutV = raw.trim().replace(/^v/i, "");
  const withoutBuild = withoutV.split("+")[0] ?? "";
  const dashIdx = withoutBuild.indexOf("-");
  const coreStr = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
  const preStr = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : "";
  const core = coreStr.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pre = preStr ? preStr.split(".").filter(Boolean) : [];
  return { core, pre };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  const len = Math.max(pa.core.length, pb.core.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa.core[i] ?? 0) - (pb.core[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  // SemVer 2.0: a version without prerelease has higher precedence than one with prerelease
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;

  const preLen = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < preLen; i++) {
    const idA = pa.pre[i];
    const idB = pb.pre[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;
    const isNumA = /^\d+$/.test(idA);
    const isNumB = /^\d+$/.test(idB);
    if (isNumA && isNumB) {
      const diff = Number.parseInt(idA, 10) - Number.parseInt(idB, 10);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (isNumA) {
      return -1;
    } else if (isNumB) {
      return 1;
    } else {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

function sanitizeVersion(version: string): string {
  const cleaned = version.trim().replace(/^v/i, "");
  if (!/^[0-9A-Za-z._-]+$/.test(cleaned) || cleaned.includes("..")) {
    throw new Error(`Invalid version string: ${version}`);
  }
  return cleaned;
}

function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^0-9A-Za-z._-]/g, "_");
  if (!base || base === "." || base === "..") return "3pace-installer.dmg";
  return base;
}

function isMetadataAsset(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "sha256sums.txt" ||
    lower.endsWith(".sha256") ||
    lower.endsWith(".sha256sum") ||
    lower.endsWith(".sig") ||
    lower.endsWith(".asc") ||
    lower.endsWith(".yml") ||
    lower.endsWith(".yaml") ||
    lower.endsWith(".blockmap")
  );
}

interface NormalizedAsset {
  name: string;
  downloadUrl: string;
  size?: number;
  digest?: string;
}

function pickPlatformAsset(
  assets: NormalizedAsset[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): NormalizedAsset | null {
  const installers = assets.filter((a) => !isMetadataAsset(a.name));
  if (installers.length === 0) return null;

  const byExt = (extRegex: RegExp) => installers.filter((a) => extRegex.test(a.name));
  const isArm64 = (n: string) => /arm64|aarch64|apple[-_]?silicon/i.test(n);
  const isX64 = (n: string) => /x64|x86_64|amd64|intel/i.test(n);

  if (platform === "darwin") {
    const dmgs = byExt(/\.dmg$/i);
    const zips = byExt(/\.zip$/i);
    if (arch === "arm64") {
      return (
        dmgs.find((a) => isArm64(a.name)) ??
        dmgs.find((a) => !isX64(a.name)) ??
        dmgs[0] ??
        zips.find((a) => isArm64(a.name)) ??
        zips[0] ??
        installers[0]!
      );
    }
    return (
      dmgs.find((a) => isX64(a.name)) ??
      dmgs.find((a) => !isArm64(a.name)) ??
      dmgs[0] ??
      zips.find((a) => isX64(a.name)) ??
      zips[0] ??
      installers[0]!
    );
  }

  if (platform === "win32") {
    const exes = byExt(/\.exe$/i);
    const msis = byExt(/\.msi$/i);
    const zips = byExt(/\.zip$/i);
    return exes[0] ?? msis[0] ?? zips[0] ?? installers[0]!;
  }

  if (platform === "linux") {
    const appImages = byExt(/\.appimage$/i);
    const debs = byExt(/\.deb$/i);
    const tarballs = byExt(/\.(tar\.gz|tgz)$/i);
    return appImages[0] ?? debs[0] ?? tarballs[0] ?? installers[0]!;
  }

  return installers[0]!;
}

function parseSha256Sums(content: string, assetName: string): string | undefined {
  const targetLower = assetName.toLowerCase();
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (match) {
      const hash = match[1]!.toLowerCase();
      const filePart = path.basename(match[2]!.trim()).toLowerCase();
      if (filePart === targetLower) {
        return hash;
      }
    }
  }
  // Single-hash file (e.g., <asset>.sha256)
  const solo = /^([0-9a-fA-F]{64})$/.exec(content.trim());
  if (solo) return solo[1]!.toLowerCase();
  return undefined;
}

async function fetchExpectedSha256(
  assets: NormalizedAsset[],
  chosenAssetName: string,
): Promise<string | undefined> {
  const sumsAsset =
    assets.find((a) => a.name.toLowerCase() === "sha256sums.txt") ??
    assets.find((a) => a.name.toLowerCase() === `${chosenAssetName.toLowerCase()}.sha256`);
  if (!sumsAsset) return undefined;

  try {
    const res = await fetch(sumsAsset.downloadUrl, {
      headers: { "User-Agent": "3pace-updater" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return undefined;
    const text = await res.text();
    return parseSha256Sums(text, chosenAssetName);
  } catch {
    return undefined;
  }
}

async function parseReleasePayload(raw: unknown): Promise<ReleaseManifest | null> {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  // Custom manifest format: { version, url | downloadUrl, sha256?, notes?, publishedAt?, htmlUrl?, assetName? }
  if (typeof obj.version === "string" && obj.version.trim()) {
    const downloadUrl =
      typeof obj.downloadUrl === "string"
        ? obj.downloadUrl.trim()
        : typeof obj.url === "string"
          ? obj.url.trim()
          : "";
    if (!downloadUrl) return null;
    return {
      version: obj.version.trim().replace(/^v/i, ""),
      downloadUrl,
      assetName: typeof obj.assetName === "string" ? obj.assetName.trim() : undefined,
      assetSize: typeof obj.assetSize === "number" ? obj.assetSize : undefined,
      htmlUrl: typeof obj.htmlUrl === "string" ? obj.htmlUrl.trim() : undefined,
      sha256: typeof obj.sha256 === "string" ? obj.sha256.trim() : undefined,
      notes: typeof obj.notes === "string" ? obj.notes : undefined,
      publishedAt: typeof obj.publishedAt === "string" ? obj.publishedAt : undefined,
    };
  }

  // GitHub Releases API format: { tag_name, body, published_at, html_url, assets: [{ name, browser_download_url, size }] }
  if (typeof obj.tag_name === "string" && obj.tag_name.trim()) {
    const rawAssets = Array.isArray(obj.assets) ? (obj.assets as GitHubReleaseAsset[]) : [];
    const normalizedAssets: NormalizedAsset[] = rawAssets
      .filter(
        (a): a is { name: string; browser_download_url: string; size?: number; digest?: unknown } =>
          typeof a.name === "string" &&
          a.name.trim().length > 0 &&
          typeof a.browser_download_url === "string" &&
          a.browser_download_url.trim().length > 0,
      )
      .map((a) => ({
        name: a.name.trim(),
        downloadUrl: a.browser_download_url.trim(),
        size: typeof a.size === "number" ? a.size : undefined,
        digest: typeof a.digest === "string" && a.digest.trim().length > 0 ? a.digest.trim() : undefined,
      }));

    const picked = pickPlatformAsset(normalizedAssets);
    const downloadUrl =
      picked?.downloadUrl ??
      (typeof obj.tarball_url === "string" ? obj.tarball_url.trim() : "") ??
      "";
    if (!downloadUrl) return null;

    const rawDigest = picked?.digest
      ? picked.digest.replace(/^sha256:/i, "").trim().toLowerCase()
      : "";
    const digestSha256 = /^[0-9a-f]{64}$/.test(rawDigest) ? rawDigest : undefined;
    const sha256 =
      digestSha256 ?? (picked ? await fetchExpectedSha256(normalizedAssets, picked.name) : undefined);

    return {
      version: obj.tag_name.trim().replace(/^v/i, ""),
      downloadUrl,
      assetName: picked?.name,
      assetSize: picked?.size,
      htmlUrl: typeof obj.html_url === "string" ? obj.html_url.trim() : undefined,
      sha256,
      notes: typeof obj.body === "string" ? obj.body : undefined,
      publishedAt: typeof obj.published_at === "string" ? obj.published_at : undefined,
    };
  }

  return null;
}

export function resetDownloadState(): void {
  downloadState = {
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
  };
}

export function getDownloadState(): UpdaterDownloadState {
  return { ...downloadState };
}

export function getUpdaterStatus(baseDir = DEFAULT_BASE_DIR): UpdaterStatus {
  const cfg = loadUpdaterConfig(baseDir);
  const currentVersion = readPackageVersion();
  const activeBundle = resolveEffectiveActiveBundle(baseDir, currentVersion);
  const effectiveVersion = activeBundle?.version ?? currentVersion;
  const githubRepo = resolveGithubRepo(cfg);
  const updateUrl = process.env.THREE_PACE_UPDATE_URL?.trim() || cfg.updateUrl || null;
  const updateAvailable = Boolean(
    cachedLatestRelease && compareSemver(cachedLatestRelease.version, effectiveVersion) > 0,
  );

  if (
    cachedLatestRelease &&
    downloadState.phase === "ready" &&
    downloadState.version &&
    compareSemver(cachedLatestRelease.version, downloadState.version) !== 0
  ) {
    resetDownloadState();
  }

  const hasReadyFile =
    downloadState.phase === "ready" &&
    Boolean(downloadState.version) &&
    Boolean(downloadState.filePath && fs.existsSync(downloadState.filePath));
  const readyToRestart = hasReadyFile;
  const readyVersion = readyToRestart ? (downloadState.version ?? null) : null;

  return {
    ok: true,
    currentVersion,
    channel: cfg.channel || "stable",
    githubRepo,
    updateUrl,
    activeBundle,
    installedVersions: listInstalledVersions(baseDir),
    lastCheckedAt,
    latestRelease: cachedLatestRelease,
    updateAvailable,
    readyToRestart,
    readyVersion,
    downloadState: getDownloadState(),
  };
}

async function runBackgroundAutoUpdateCycle(): Promise<void> {
  if (process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST)) {
    return;
  }
  if (backgroundCheckInFlight) return;
  backgroundCheckInFlight = true;
  try {
    const baseDir = backgroundUpdaterBaseDir ?? DEFAULT_BASE_DIR;
    const cfg = loadUpdaterConfig(baseDir);
    if (cfg.autoCheck === false) return;

    const check = await checkForUpdates(baseDir);
    if (!check.ok || !check.updateAvailable || !check.latestRelease?.downloadUrl) {
      return;
    }

    const targetVersion = check.latestRelease.version;
    if (downloadState.phase === "downloading" || downloadState.phase === "verifying") {
      return;
    }
    if (
      downloadState.phase === "ready" &&
      downloadState.version &&
      compareSemver(downloadState.version, targetVersion) === 0 &&
      downloadState.filePath &&
      fs.existsSync(downloadState.filePath)
    ) {
      return;
    }

    await startInstallerDownload({ autoOpen: false, baseDir });
  } catch {
    // Non-fatal: background auto-update silently retries on the next cycle
  } finally {
    backgroundCheckInFlight = false;
  }
}

export function startBackgroundAutoUpdater(baseDir?: string): void {
  if (process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST)) {
    return;
  }
  if (baseDir) {
    backgroundUpdaterBaseDir = baseDir;
  }
  if (backgroundUpdaterStarted) {
    return;
  }
  backgroundUpdaterStarted = true;

  backgroundInitialTimer = setTimeout(() => {
    backgroundInitialTimer = null;
    void runBackgroundAutoUpdateCycle();
  }, BACKGROUND_INITIAL_DELAY_MS);
  if (typeof backgroundInitialTimer.unref === "function") {
    backgroundInitialTimer.unref();
  }

  backgroundIntervalTimer = setInterval(() => {
    void runBackgroundAutoUpdateCycle();
  }, BACKGROUND_POLL_INTERVAL_MS);
  if (typeof backgroundIntervalTimer.unref === "function") {
    backgroundIntervalTimer.unref();
  }
}

export function stopBackgroundAutoUpdater(): void {
  if (backgroundInitialTimer) {
    clearTimeout(backgroundInitialTimer);
    backgroundInitialTimer = null;
  }
  if (backgroundIntervalTimer) {
    clearInterval(backgroundIntervalTimer);
    backgroundIntervalTimer = null;
  }
  backgroundUpdaterStarted = false;
}

function buildCanonicalReleaseAssetName(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const cleanVer = sanitizeVersion(version);
  if (platform === "darwin") {
    const macArch = arch === "arm64" ? "arm64" : "x64";
    return `3pace-v${cleanVer}-mac-${macArch}.dmg`;
  }
  if (platform === "win32") {
    return `3pace-v${cleanVer}-win-x64.exe`;
  }
  return `3pace-v${cleanVer}-linux-x64.AppImage`;
}

async function fetchLatestReleaseViaGithubRedirect(githubRepo: string): Promise<ReleaseManifest | null> {
  const latestPageUrl = `https://github.com/${githubRepo}/releases/latest`;
  const res = await fetch(latestPageUrl, {
    method: "GET",
    redirect: "manual",
    headers: { "User-Agent": "3pace-updater" },
    signal: AbortSignal.timeout(6_000),
  });
  const location = res.headers.get("location")?.trim() ?? "";
  const tagMatch = /\/releases\/tag\/([^/?#]+)/i.exec(location);
  if (!tagMatch?.[1]) return null;

  const rawTag = decodeURIComponent(tagMatch[1]);
  const version = rawTag.replace(/^v/i, "").trim();
  if (!version) return null;

  const assetName = buildCanonicalReleaseAssetName(version);
  const downloadUrl = `https://github.com/${githubRepo}/releases/download/${encodeURIComponent(rawTag)}/${encodeURIComponent(assetName)}`;
  const htmlUrl = `https://github.com/${githubRepo}/releases/tag/${encodeURIComponent(rawTag)}`;

  let sha256: string | undefined;
  try {
    const sumsUrl = `https://github.com/${githubRepo}/releases/download/${encodeURIComponent(rawTag)}/SHA256SUMS.txt`;
    const sumsRes = await fetch(sumsUrl, {
      headers: { "User-Agent": "3pace-updater" },
      signal: AbortSignal.timeout(4_000),
    });
    if (sumsRes.ok) {
      sha256 = parseSha256Sums(await sumsRes.text(), assetName);
    }
  } catch {
    // Non-fatal: SHA256SUMS.txt may not exist on all releases
  }

  return {
    version,
    downloadUrl,
    assetName,
    htmlUrl,
    sha256,
  };
}

export async function checkForUpdates(baseDir = DEFAULT_BASE_DIR): Promise<UpdateCheckResult> {
  const checkedAt = Date.now();
  const cfg = loadUpdaterConfig(baseDir);
  const currentVersion = readPackageVersion();
  const activeBundle = resolveEffectiveActiveBundle(baseDir, currentVersion);
  const effectiveVersion = activeBundle?.version ?? currentVersion;
  const githubRepo = resolveGithubRepo(cfg);
  const customUrl = process.env.THREE_PACE_UPDATE_URL?.trim() || cfg.updateUrl || null;
  const targetUrl = customUrl || `https://api.github.com/repos/${githubRepo}/releases/latest`;

  lastCheckedAt = checkedAt;

  try {
    const res = await fetch(targetUrl, {
      headers: {
        Accept: customUrl ? "application/json" : "application/vnd.github+json",
        "User-Agent": "3pace-updater",
      },
      signal: AbortSignal.timeout(6_000),
    });

    if (res.status === 404) {
      cachedLatestRelease = null;
      return {
        ok: true,
        currentVersion,
        githubRepo,
        updateAvailable: false,
        latestRelease: null,
        checkedAt,
        message: "当前已是最新版本",
      };
    }

    let manifest: ReleaseManifest | null = null;

    if ((res.status === 403 || res.status === 429) && !customUrl) {
      // Rate-limited by api.github.com: fall back to github.com/<repo>/releases/latest redirect (immune to 60/hr limit)
      try {
        manifest = await fetchLatestReleaseViaGithubRedirect(githubRepo);
      } catch {
        manifest = null;
      }
      if (!manifest) {
        return {
          ok: false,
          currentVersion,
          githubRepo,
          updateAvailable: false,
          latestRelease: cachedLatestRelease,
          checkedAt,
          offline: true,
          error: `更新源返回 HTTP ${res.status}`,
        };
      }
    } else if (!res.ok) {
      return {
        ok: false,
        currentVersion,
        githubRepo,
        updateAvailable: false,
        latestRelease: cachedLatestRelease,
        checkedAt,
        offline: true,
        error: `更新源返回 HTTP ${res.status}`,
      };
    } else {
      const payload = (await res.json()) as unknown;
      manifest = await parseReleasePayload(payload);
    }
    if (!manifest) {
      cachedLatestRelease = null;
      return {
        ok: true,
        currentVersion,
        githubRepo,
        updateAvailable: false,
        latestRelease: null,
        checkedAt,
        message: "当前已是最新版本",
      };
    }

    cachedLatestRelease = manifest;
    if (
      downloadState.phase !== "downloading" &&
      downloadState.phase !== "verifying" &&
      downloadState.version &&
      compareSemver(manifest.version, downloadState.version) !== 0
    ) {
      resetDownloadState();
    }
    const updateAvailable = compareSemver(manifest.version, effectiveVersion) > 0;
    if (updateAvailable) {
      broadcastUpdaterStatus({
        updateAvailable: true,
        readyToRestart: downloadState.phase === "ready" && downloadState.version === manifest.version,
        version: manifest.version,
        phase: downloadState.phase,
        percent: downloadState.percent,
      });
    }
    return {
      ok: true,
      currentVersion,
      githubRepo,
      updateAvailable,
      latestRelease: manifest,
      checkedAt,
      message: updateAvailable
        ? `发现新版本 v${manifest.version}`
        : `当前已是最新版本 (v${effectiveVersion})`,
    };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      githubRepo,
      updateAvailable: false,
      latestRelease: cachedLatestRelease,
      checkedAt,
      offline: true,
      error: err instanceof Error ? err.message : "无法连接到更新源（可能处于离线状态）",
    };
  }
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function detectTargetAppPath(): string {
  const match = /^(.+\.app)\/Contents\//.exec(process.execPath);
  if (match?.[1]) {
    return match[1];
  }
  return "/Applications/3pace.app";
}

function buildSelfUpdateLaunchAgentPlist(label: string, scriptPath: string, logPath: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    "    <string>/bin/sh</string>",
    `    <string>${xmlEscape(scriptPath)}</string>`,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <false/>",
    "  <key>ProcessType</key>",
    "  <string>Interactive</string>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(logPath)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function installAndRestartFromDownloadedDmg(
  options?: { baseDir?: string; port?: number },
): InstallAndRestartResult {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      error: "当前平台暂不支持一键替换安装，请手动打开安装包完成更新",
    };
  }

  const filePath = downloadState.filePath;
  if (
    downloadState.phase !== "ready" ||
    !filePath ||
    !filePath.toLowerCase().endsWith(".dmg") ||
    !fs.existsSync(filePath)
  ) {
    return {
      ok: false,
      error: "安装包尚未下载完成或不是有效的 macOS .dmg 安装包",
    };
  }

  const targetAppPath = detectTargetAppPath();
  const homeDir = os.homedir();
  const stateDir = options?.baseDir?.trim() || backgroundUpdaterBaseDir || DEFAULT_BASE_DIR;
  const serverPort =
    typeof options?.port === "number" && Number.isFinite(options.port) && options.port > 0
      ? Math.round(options.port)
      : Number(process.env.PORT) > 0
        ? Math.round(Number(process.env.PORT))
        : 19300;
  const scriptPath = path.join(stateDir, "self-update.sh");
  const logPath = path.join(stateDir, "updater.log");
  const launchAgentsDir = path.join(homeDir, "Library", "LaunchAgents");
  const plistPath = path.join(launchAgentsDir, `${LAUNCHD_SELF_UPDATE_LABEL}.plist`);
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "";

  const scriptContent = [
    "#!/bin/sh",
    "set -u",
    'PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"',
    "export PATH",
    "",
    `LOG_DIR=${shellSingleQuote(stateDir)}`,
    `LOG=${shellSingleQuote(logPath)}`,
    'mkdir -p "$LOG_DIR" 2>/dev/null || true',
    'exec >>"$LOG" 2>&1',
    "",
    `DMG=${shellSingleQuote(filePath)}`,
    `TARGET_APP=${shellSingleQuote(targetAppPath)}`,
    `SERVER_PORT=${serverPort}`,
    `PLIST=${shellSingleQuote(plistPath)}`,
    `LAUNCHD_LABEL=${shellSingleQuote(LAUNCHD_SELF_UPDATE_LABEL)}`,
    'UID_NUM=$(id -u 2>/dev/null || echo "")',
    'MNT=""',
    'STAGE_DIR=""',
    "REOPEN_APP=0",
    "REOPENED=0",
    "",
    'log() { echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] [pid=$$ ppid=$(ps -o ppid= -p $$ 2>/dev/null | tr -d " ")] $*"; }',
    "",
    "cleanup() {",
    '  if [ -n "$MNT" ]; then',
    '    hdiutil detach "$MNT" -force >/dev/null 2>&1 || true',
    '    rmdir "$MNT" >/dev/null 2>&1 || true',
    "  fi",
    '  if [ -n "$STAGE_DIR" ]; then',
    '    rm -rf "$STAGE_DIR" >/dev/null 2>&1 || true',
    "  fi",
    '  if [ "$REOPEN_APP" = "1" ] && [ "$REOPENED" = "0" ]; then',
    '    log "EXIT trap: reopening $TARGET_APP"',
    '    open -n -a "$TARGET_APP" >/dev/null 2>&1 || open -a "$TARGET_APP" >/dev/null 2>&1 || true',
    "  fi",
    '  rm -f "$PLIST" >/dev/null 2>&1 || true',
    '  if [ -n "$UID_NUM" ]; then',
    '    launchctl bootout "gui/$UID_NUM/$LAUNCHD_LABEL" >/dev/null 2>&1 || true',
    "  fi",
    "}",
    "trap cleanup EXIT",
    "",
    'log "Starting 3pace self-update: DMG=$DMG TARGET_APP=$TARGET_APP"',
    "",
    "# Phase 1: Stage & verify DMG BEFORE quitting the running app",
    'xattr -d com.apple.quarantine "$DMG" 2>/dev/null || true',
    "",
    'MNT=$(mktemp -d /tmp/3pace-update-XXXXXX)',
    'if [ -z "$MNT" ]; then',
    '  log "ERROR: failed to create mount directory"',
    "  exit 1",
    "fi",
    "",
    'if ! hdiutil attach -nobrowse -readonly -noverify -quiet -mountpoint "$MNT" "$DMG"; then',
    '  log "WARN: initial hdiutil attach failed; detaching existing mounts and retrying"',
    '  DMG_BASE=$(basename "$DMG")',
    '  hdiutil info 2>/dev/null | awk -v base="$DMG_BASE" \'/image-path/ { match_img = (index($0, base) > 0) } match_img && /^\\/dev\\// { print $1; match_img = 0 }\' | while read -r dev; do',
    '    [ -n "$dev" ] && hdiutil detach "$dev" -force >/dev/null 2>&1 || true',
    "  done",
    "  for vol in /Volumes/3pace*; do",
    '    [ -d "$vol" ] && hdiutil detach "$vol" -force >/dev/null 2>&1 || true',
    "  done",
    "  sleep 0.5",
    '  if ! hdiutil attach -nobrowse -readonly -noverify -quiet -mountpoint "$MNT" "$DMG"; then',
    '    log "ERROR: hdiutil attach failed on retry; aborting without quitting running app"',
    "    exit 1",
    "  fi",
    "fi",
    "",
    'if [ ! -d "$MNT/3pace.app" ]; then',
    '  log "ERROR: $MNT/3pace.app not found inside DMG; aborting without quitting running app"',
    "  exit 1",
    "fi",
    "",
    'STAGE_DIR=$(mktemp -d /tmp/3pace-stage-XXXXXX)',
    'if [ -z "$STAGE_DIR" ] || ! ditto "$MNT/3pace.app" "$STAGE_DIR/3pace.app"; then',
    '  log "ERROR: failed to stage 3pace.app via ditto; aborting without quitting running app"',
    "  exit 1",
    "fi",
    "",
    'hdiutil detach "$MNT" -force >/dev/null 2>&1 || true',
    'rmdir "$MNT" >/dev/null 2>&1 || true',
    'MNT=""',
    'log "Staged 3pace.app successfully in $STAGE_DIR"',
    "",
    "# Phase 2: Staging succeeded — arm REOPEN_APP trap, quit running app politely (up to 6s), then pkill if needed",
    "REOPEN_APP=1",
    "sleep 0.3",
    "",
    'log "Requesting 3pace to quit via AppleScript"',
    'osascript -e \'tell application "3pace" to quit\' >/dev/null 2>&1 || true',
    "",
    "WAIT_COUNT=0",
    "while [ $WAIT_COUNT -lt 12 ]; do",
    '  if ! pgrep -f "3pace.app" >/dev/null 2>&1 && ! lsof -tiTCP:"$SERVER_PORT" -sTCP:LISTEN >/dev/null 2>&1; then',
    '    log "3pace exited cleanly after $((WAIT_COUNT * 500))ms"',
    "    break",
    "  fi",
    "  sleep 0.5",
    "  WAIT_COUNT=$((WAIT_COUNT + 1))",
    "done",
    "",
    'if pgrep -f "3pace.app" >/dev/null 2>&1 || lsof -tiTCP:"$SERVER_PORT" -sTCP:LISTEN >/dev/null 2>&1; then',
    '  log "3pace still running after graceful wait; sending SIGTERM"',
    '  pkill -TERM -f "3pace.app" 2>/dev/null || true',
    '  lsof -tiTCP:"$SERVER_PORT" -sTCP:LISTEN 2>/dev/null | xargs kill -TERM 2>/dev/null || true',
    "  sleep 1.0",
    "fi",
    "",
    'if pgrep -f "3pace.app" >/dev/null 2>&1 || lsof -tiTCP:"$SERVER_PORT" -sTCP:LISTEN >/dev/null 2>&1; then',
    '  log "3pace still running after SIGTERM; sending SIGKILL"',
    '  pkill -KILL -f "3pace.app" 2>/dev/null || true',
    '  lsof -tiTCP:"$SERVER_PORT" -sTCP:LISTEN 2>/dev/null | xargs kill -KILL 2>/dev/null || true',
    "  sleep 0.4",
    "fi",
    "",
    'TARGET_PARENT=$(dirname "$TARGET_APP")',
    'if [ -w "$TARGET_PARENT" ]; then',
    '  log "Atomically replacing $TARGET_APP"',
    '  TARGET_NEW="${TARGET_APP}.new"',
    '  TARGET_OLD="${TARGET_APP}.old"',
    '  rm -rf "$TARGET_NEW" "$TARGET_OLD" 2>/dev/null || true',
    '  if ! ditto "$STAGE_DIR/3pace.app" "$TARGET_NEW"; then',
    '    log "ERROR: failed to stage replacement bundle at $TARGET_NEW"',
    '    rm -rf "$TARGET_NEW" 2>/dev/null || true',
    "    exit 1",
    "  fi",
    '  if [ -e "$TARGET_APP" ]; then',
    '    if ! mv "$TARGET_APP" "$TARGET_OLD"; then',
    '      log "ERROR: failed to move existing app to $TARGET_OLD"',
    '      rm -rf "$TARGET_NEW" 2>/dev/null || true',
    "      exit 1",
    "    fi",
    "  fi",
    '  if ! mv "$TARGET_NEW" "$TARGET_APP"; then',
    '    log "ERROR: failed to move $TARGET_NEW into place; rolling back"',
    '    if [ -e "$TARGET_OLD" ]; then mv "$TARGET_OLD" "$TARGET_APP" 2>/dev/null || true; fi',
    '    rm -rf "$TARGET_NEW" 2>/dev/null || true',
    "    exit 1",
    "  fi",
    '  rm -rf "$TARGET_OLD" 2>/dev/null || true',
    "else",
    '  log "Target directory $TARGET_PARENT is not writable; requesting administrator privileges"',
    '  if ! osascript -e "do shell script \\"rm -rf \\" & quoted form of \\"$TARGET_APP\\" & \\" && ditto \\" & quoted form of \\"$STAGE_DIR/3pace.app\\" & \\" \\" & quoted form of \\"$TARGET_APP\\" with administrator privileges"; then',
    '    log "ERROR: privileged replacement failed"',
    "    exit 1",
    "  fi",
    "fi",
    "",
    'xattr -cr "$TARGET_APP" 2>/dev/null || true',
    'rm -rf "$STAGE_DIR" >/dev/null 2>&1 || true',
    'STAGE_DIR=""',
    "",
    'log "Update installed successfully; launching $TARGET_APP"',
    "REOPENED=1",
    'open -n -a "$TARGET_APP" || open -a "$TARGET_APP" || true',
    "",
    "LAUNCH_VERIFIED=0",
    "VERIFY_COUNT=0",
    "while [ $VERIFY_COUNT -lt 10 ]; do",
    "  sleep 0.5",
    '  if pgrep -f "$TARGET_APP" >/dev/null 2>&1 || pgrep -x "3pace" >/dev/null 2>&1; then',
    "    LAUNCH_VERIFIED=1",
    '    log "Verified $TARGET_APP launched successfully"',
    "    break",
    "  fi",
    "  VERIFY_COUNT=$((VERIFY_COUNT + 1))",
    "done",
    'if [ "$LAUNCH_VERIFIED" = "0" ]; then',
    '  log "WARN: $TARGET_APP not detected after initial launch; retrying open"',
    '  open -n -a "$TARGET_APP" || open -a "$TARGET_APP" || true',
    "fi",
    'log "Self-update finished"',
    "",
  ].join("\n");

  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(scriptPath, scriptContent, { encoding: "utf8", mode: 0o755 });
    fs.chmodSync(scriptPath, 0o755);

    // Launch outside Electron's process tree via macOS launchd (gui/<uid> LaunchAgent)
    if (uid) {
      try {
        fs.mkdirSync(launchAgentsDir, { recursive: true });
        const plistContent = buildSelfUpdateLaunchAgentPlist(LAUNCHD_SELF_UPDATE_LABEL, scriptPath, logPath);
        fs.writeFileSync(plistPath, plistContent, { encoding: "utf8", mode: 0o644 });

        const domain = `gui/${uid}`;
        spawnSync("launchctl", ["bootout", `${domain}/${LAUNCHD_SELF_UPDATE_LABEL}`], {
          stdio: "ignore",
          timeout: 5_000,
        });

        const bootstrapRes = spawnSync("launchctl", ["bootstrap", domain, plistPath], {
          encoding: "utf8",
          timeout: 10_000,
        });
        if (bootstrapRes.status === 0) {
          return {
            ok: true,
            message: "正在替换安装并自动重启 3pace…",
          };
        }
      } catch {
        // fall through to launchctl submit / detached spawn fallback
      }
    }

    // Fallback 1: launchctl submit (detached under launchd)
    const submitLabel = `${LAUNCHD_SELF_UPDATE_LABEL}.${Date.now()}`;
    const submitRes = spawnSync("launchctl", ["submit", "-l", submitLabel, "--", "/bin/sh", scriptPath], {
      encoding: "utf8",
      timeout: 10_000,
    });
    if (submitRes.status === 0) {
      return {
        ok: true,
        message: "正在替换安装并自动重启 3pace…",
      };
    }

    // Fallback 2: detached shell spawn
    const child = spawn("/bin/sh", [scriptPath], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return {
      ok: true,
      message: "正在替换安装并自动重启 3pace…",
    };
  } catch (err) {
    try {
      if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath);
    } catch {
      // ignore
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function openDownloadedInstaller(revealInFinder = false): OpenInstallerResult {
  const filePath = downloadState.filePath;
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: "安装包尚未下载或文件已被移走" };
  }

  try {
    if (process.platform === "darwin") {
      const args = revealInFinder ? ["-R", filePath] : [filePath];
      const child = spawn("open", args, { detached: true, stdio: "ignore" });
      child.unref();
    } else if (process.platform === "win32") {
      const child = revealInFinder
        ? spawn("explorer", [`/select,${filePath}`], { detached: true, stdio: "ignore" })
        : spawn("cmd", ["/c", "start", "", filePath], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const target = revealInFinder ? path.dirname(filePath) : filePath;
      const child = spawn("xdg-open", [target], { detached: true, stdio: "ignore" });
      child.unref();
    }
    return { ok: true, filePath, revealed: revealInFinder };
  } catch (err) {
    return {
      ok: false,
      filePath,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const DOWNLOAD_CONNECT_TIMEOUT_MS = 30_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
const DOWNLOAD_MAX_ATTEMPTS = 12;
const DOWNLOAD_RETRY_BACKOFF_MS = [1_000, 2_000, 3_000, 5_000, 8_000] as const;
const GITHUB_MIRROR_PREFIXES = [
  "https://gh-proxy.com/",
  "https://mirror.ghproxy.com/",
] as const;

export interface InstallerDownloadOptions {
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxAttempts?: number;
  retryBackoffMs?: readonly number[];
  mirrorPrefixes?: readonly string[];
}

function parseContentRangeHeader(
  header: string | null,
): { start?: number; end?: number; total?: number } | null {
  if (!header) return null;
  const trimmed = header.trim();
  const unsatisfied = /^bytes\s+\*\/(\d+)$/i.exec(trimmed);
  if (unsatisfied?.[1]) {
    const total = Number.parseInt(unsatisfied[1], 10);
    return Number.isFinite(total) ? { total } : null;
  }
  const rangeMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(trimmed);
  if (!rangeMatch) return null;
  const start = Number.parseInt(rangeMatch[1]!, 10);
  const end = Number.parseInt(rangeMatch[2]!, 10);
  const total = rangeMatch[3] === "*" ? undefined : Number.parseInt(rangeMatch[3]!, 10);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return {
    start,
    end,
    total: total !== undefined && Number.isFinite(total) ? total : undefined,
  };
}

function getExistingPartSize(partPath: string): number {
  try {
    if (!fs.existsSync(partPath)) return 0;
    const stat = fs.statSync(partPath);
    return stat.isFile() && stat.size > 0 ? stat.size : 0;
  } catch {
    return 0;
  }
}

export function buildDownloadUrlCandidates(
  primaryUrl: string,
  mirrorPrefixes: readonly string[] = GITHUB_MIRROR_PREFIXES,
): string[] {
  const candidates = [primaryUrl];
  if (/^https:\/\/github\.com\//i.test(primaryUrl)) {
    for (const prefix of mirrorPrefixes) {
      const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
      const mirrored = `${normalizedPrefix}${primaryUrl}`;
      if (!candidates.includes(mirrored)) {
        candidates.push(mirrored);
      }
    }
  }
  return candidates;
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      resolve(hash.digest("hex").toLowerCase());
    });
  });
}

async function flushAndCloseWriteStream(stream: fs.WriteStream | null): Promise<void> {
  if (!stream || stream.destroyed || stream.closed) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    stream.once("close", done);
    stream.once("error", done);
    try {
      stream.end();
    } catch {
      done();
    }
  });
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function runInstallerDownloadTask(
  release: ReleaseManifest,
  filePath: string,
  autoOpen: boolean,
  options?: InstallerDownloadOptions,
): Promise<void> {
  const partPath = `${filePath}.part`;
  const connectTimeoutMs = options?.connectTimeoutMs ?? DOWNLOAD_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = options?.idleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS;
  const maxAttempts = Math.max(1, options?.maxAttempts ?? DOWNLOAD_MAX_ATTEMPTS);
  const retryBackoffMs = options?.retryBackoffMs ?? DOWNLOAD_RETRY_BACKOFF_MS;
  const candidates = buildDownloadUrlCandidates(release.downloadUrl, options?.mirrorPrefixes);

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    let totalBytes = release.assetSize ?? downloadState.totalBytes ?? 0;
    let downloadedBytes = getExistingPartSize(partPath);
    const initialPercent =
      totalBytes > 0 && downloadedBytes > 0
        ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
        : 0;

    downloadState = {
      ...downloadState,
      phase: "downloading",
      version: release.version,
      assetName: downloadState.assetName ?? release.assetName,
      filePath,
      downloadedBytes,
      totalBytes,
      percent: initialPercent,
      error: undefined,
    };
    broadcastUpdaterStatus({
      updateAvailable: true,
      readyToRestart: false,
      version: release.version,
      phase: "downloading",
      percent: initialPercent,
    });

    let lastBroadcastStep = Math.floor(initialPercent / 10);
    let candidateIndex = 0;
    let consecutiveFailuresOnCandidate = 0;
    let downloadCompleted = false;
    let lastErrorMessage = "下载安装包时发生网络错误";

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const existingBytes = getExistingPartSize(partPath);
      downloadedBytes = existingBytes;
      const attemptUrl = candidates[candidateIndex]!;
      const isMirror = candidateIndex > 0;

      const attemptController = new AbortController();
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const clearTimer = () => {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      };
      const resetTimer = (ms: number, reason: string) => {
        clearTimer();
        idleTimer = setTimeout(() => {
          attemptController.abort(new Error(reason));
        }, ms);
      };

      let writeStream: fs.WriteStream | null = null;
      let bytesReceivedThisAttempt = 0;
      let nonRetryableFatalError: string | null = null;
      let rotateCandidateImmediately = false;

      try {
        const headers: Record<string, string> = {
          "User-Agent": "3pace-updater",
        };
        if (existingBytes > 0) {
          headers.Range = `bytes=${existingBytes}-`;
        }

        resetTimer(connectTimeoutMs, `连接超时 (${connectTimeoutMs}ms)`);
        const res = await fetch(attemptUrl, {
          headers,
          redirect: "follow",
          signal: attemptController.signal,
        });

        if (res.status === 416) {
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
          clearTimer();
          const contentRange = parseContentRangeHeader(res.headers.get("content-range"));
          const knownTotal = contentRange?.total ?? release.assetSize ?? 0;
          if (knownTotal > 0 && existingBytes === knownTotal) {
            totalBytes = knownTotal;
            downloadedBytes = existingBytes;
            downloadCompleted = true;
            break;
          }
          try {
            if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
          } catch {
            // ignore
          }
          downloadedBytes = 0;
          lastBroadcastStep = 0;
          throw new Error("分片偏移与服务端不一致 (HTTP 416)，已重置分片并重试");
        }

        if (!res.ok || !res.body) {
          const status = res.status;
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
          clearTimer();
          const isRetryableHttp = status === 408 || status === 429 || status >= 500;
          if (!isRetryableHttp && !isMirror) {
            nonRetryableFatalError = `下载安装包失败 (HTTP ${status})`;
          } else {
            if (!isRetryableHttp && isMirror) {
              rotateCandidateImmediately = true;
            }
            throw new Error(`下载安装包失败 (HTTP ${status})`);
          }
        } else {
          const contentLengthHeader = res.headers.get("content-length");
          const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
          const validContentLength = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : 0;
          const contentRange = parseContentRangeHeader(res.headers.get("content-range"));

          let writeFlags: "a" | "w" = "w";
          let attemptStartBytes = 0;

          if (res.status === 206 && existingBytes > 0) {
            if (contentRange?.start !== undefined && contentRange.start !== existingBytes) {
              if (contentRange.start === 0) {
                writeFlags = "w";
                attemptStartBytes = 0;
                downloadedBytes = 0;
                lastBroadcastStep = 0;
              } else {
                try {
                  await res.body.cancel();
                } catch {
                  // ignore
                }
                throw new Error(
                  `服务端 Content-Range 起始偏移不匹配 (${contentRange.start} !== ${existingBytes})`,
                );
              }
            } else {
              writeFlags = "a";
              attemptStartBytes = existingBytes;
              downloadedBytes = existingBytes;
            }

            if (contentRange?.total && contentRange.total > 0) {
              totalBytes = contentRange.total;
            } else if (validContentLength > 0) {
              totalBytes = attemptStartBytes + validContentLength;
            } else if (release.assetSize && release.assetSize > 0) {
              totalBytes = release.assetSize;
            }
          } else {
            // 200 OK (or starting from byte 0): truncate partPath and start fresh
            writeFlags = "w";
            attemptStartBytes = 0;
            downloadedBytes = 0;
            lastBroadcastStep = 0;
            totalBytes =
              validContentLength > 0 ? validContentLength : (release.assetSize ?? totalBytes);
          }

          const startPercent =
            totalBytes > 0 && downloadedBytes > 0
              ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
              : 0;
          downloadState = {
            ...downloadState,
            phase: "downloading",
            downloadedBytes,
            totalBytes,
            percent: startPercent,
            error: undefined,
          };

          writeStream = fs.createWriteStream(partPath, { flags: writeFlags });
          const reader = res.body.getReader();
          const expectedAttemptEndBytes =
            validContentLength > 0 ? attemptStartBytes + validContentLength : totalBytes;

          resetTimer(idleTimeoutMs, `下载停滞超时 (${idleTimeoutMs}ms 无数据)`);

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              resetTimer(idleTimeoutMs, `下载停滞超时 (${idleTimeoutMs}ms 无数据)`);
              const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
              if (!writeStream.write(chunk)) {
                await new Promise<void>((resolve, reject) => {
                  const onDrain = () => {
                    writeStream?.off("error", onError);
                    resolve();
                  };
                  const onError = (err: Error) => {
                    writeStream?.off("drain", onDrain);
                    reject(err);
                  };
                  writeStream!.once("drain", onDrain);
                  writeStream!.once("error", onError);
                });
              }
              bytesReceivedThisAttempt += chunk.byteLength;
              downloadedBytes += chunk.byteLength;
              const effectiveTotal = totalBytes > 0 ? totalBytes : downloadedBytes;
              const percent =
                totalBytes > 0
                  ? Math.min(99, Math.round((downloadedBytes / effectiveTotal) * 100))
                  : 0;
              downloadState = {
                ...downloadState,
                phase: "downloading",
                downloadedBytes,
                totalBytes,
                percent,
              };
              const step = Math.floor(percent / 10);
              if (step > lastBroadcastStep && step < 10) {
                lastBroadcastStep = step;
                broadcastUpdaterStatus({
                  updateAvailable: true,
                  readyToRestart: false,
                  version: release.version,
                  phase: "downloading",
                  percent,
                });
              }
            }
          }

          clearTimer();
          await flushAndCloseWriteStream(writeStream);
          writeStream = null;

          const actualDiskSize = getExistingPartSize(partPath);
          downloadedBytes = actualDiskSize;

          if (expectedAttemptEndBytes > 0 && actualDiskSize < expectedAttemptEndBytes) {
            throw new Error(
              `下载流提前中断 (已接收 ${actualDiskSize}/${expectedAttemptEndBytes} 字节)`,
            );
          }
          if (totalBytes > 0 && actualDiskSize < totalBytes) {
            throw new Error(`下载未完整 (已接收 ${actualDiskSize}/${totalBytes} 字节)`);
          }

          downloadCompleted = true;
          break;
        }
      } catch (err) {
        clearTimer();
        await flushAndCloseWriteStream(writeStream);
        writeStream = null;

        const abortReason = attemptController.signal.aborted ? attemptController.signal.reason : null;
        if (abortReason instanceof Error && abortReason.message) {
          lastErrorMessage = abortReason.message;
        } else {
          lastErrorMessage = err instanceof Error ? err.message : "下载安装包时发生网络错误";
        }

        // Preserve .part progress smoothly across retries
        const preservedBytes = getExistingPartSize(partPath);
        downloadedBytes = preservedBytes;
        const preservedPercent =
          totalBytes > 0 && preservedBytes > 0
            ? Math.min(99, Math.round((preservedBytes / totalBytes) * 100))
            : downloadState.percent;
        downloadState = {
          ...downloadState,
          phase: "downloading",
          downloadedBytes: preservedBytes,
          totalBytes,
          percent: preservedPercent,
        };

        if (bytesReceivedThisAttempt > 0) {
          consecutiveFailuresOnCandidate = 0;
        } else {
          consecutiveFailuresOnCandidate += 1;
          if (
            candidates.length > 1 &&
            (rotateCandidateImmediately || consecutiveFailuresOnCandidate >= 2)
          ) {
            candidateIndex = (candidateIndex + 1) % candidates.length;
            consecutiveFailuresOnCandidate = 0;
          }
        }

        if (attempt < maxAttempts) {
          const delayMs =
            retryBackoffMs[Math.min(attempt - 1, retryBackoffMs.length - 1)] ?? 8_000;
          await sleepMs(delayMs);
        }
      } finally {
        clearTimer();
        if (writeStream) {
          await flushAndCloseWriteStream(writeStream);
          writeStream = null;
        }
      }

      if (nonRetryableFatalError) {
        lastErrorMessage = nonRetryableFatalError;
        break;
      }
    }

    if (!downloadCompleted) {
      // Preserve partPath on disk so a subsequent retry can resume from existing bytes
      const preservedBytes = getExistingPartSize(partPath);
      const preservedPercent =
        totalBytes > 0 && preservedBytes > 0
          ? Math.min(99, Math.round((preservedBytes / totalBytes) * 100))
          : downloadState.percent;
      downloadState = {
        ...downloadState,
        phase: "error",
        downloadedBytes: preservedBytes,
        totalBytes,
        percent: preservedPercent,
        error: lastErrorMessage,
      };
      return;
    }

    const finalBytes = getExistingPartSize(partPath);
    const finalTotal = totalBytes > 0 ? totalBytes : finalBytes;

    downloadState = {
      ...downloadState,
      phase: "verifying",
      downloadedBytes: finalBytes,
      totalBytes: finalTotal,
      percent: 100,
    };
    broadcastUpdaterStatus({
      updateAvailable: true,
      readyToRestart: false,
      version: release.version,
      phase: "verifying",
      percent: 100,
    });

    const actualSha256 = await computeFileSha256(partPath);
    let sha256Verified: boolean | undefined;

    if (release.sha256) {
      if (release.sha256.toLowerCase() !== actualSha256) {
        try {
          fs.unlinkSync(partPath);
        } catch {
          // ignore
        }
        downloadState = {
          ...downloadState,
          phase: "error",
          sha256: actualSha256,
          sha256Verified: false,
          error: "安装包 SHA-256 校验不匹配，已取消安装",
        };
        return;
      }
      sha256Verified = true;
    }

    fs.renameSync(partPath, filePath);

    if (process.platform === "darwin") {
      try {
        spawnSync("xattr", ["-d", "com.apple.quarantine", filePath], {
          stdio: "ignore",
          timeout: 5_000,
        });
      } catch {
        // ignore if quarantine attribute is absent
      }
    }

    downloadState = {
      ...downloadState,
      phase: "ready",
      filePath,
      downloadedBytes: finalBytes,
      totalBytes: finalTotal,
      percent: 100,
      sha256: actualSha256,
      sha256Verified,
      error: undefined,
    };
    broadcastUpdaterStatus({
      updateAvailable: true,
      readyToRestart: true,
      version: release.version,
      phase: "ready",
      percent: 100,
    });

    if (autoOpen) {
      openDownloadedInstaller(false);
    }
  } catch (err) {
    downloadState = {
      ...downloadState,
      phase: "error",
      error: err instanceof Error ? err.message : "下载安装包时发生网络错误",
    };
  } finally {
    if (downloadState.phase === "downloading" || downloadState.phase === "verifying") {
      downloadState = {
        ...downloadState,
        phase: "error",
        error: downloadState.error || "下载意外中断，请重试",
      };
    }
  }
}

export async function startInstallerDownload(options?: {
  autoOpen?: boolean;
  baseDir?: string;
  downloadOptions?: InstallerDownloadOptions;
}): Promise<UpdaterDownloadState> {
  if (downloadState.phase === "downloading" || downloadState.phase === "verifying") {
    return getDownloadState();
  }

  const baseDir = options?.baseDir ?? DEFAULT_BASE_DIR;
  const isCacheStale = !cachedLatestRelease || !lastCheckedAt || Date.now() - lastCheckedAt > 5_000;
  let release = cachedLatestRelease;
  if (isCacheStale || !release?.downloadUrl) {
    const check = await checkForUpdates(baseDir);
    release = check.latestRelease;
  }

  if (!release || !release.downloadUrl) {
    downloadState = {
      phase: "error",
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      error: "未找到可下载的新版本安装包",
    };
    return getDownloadState();
  }

  let fallbackName = `3pace-${sanitizeVersion(release.version)}.dmg`;
  try {
    const urlPath = new URL(release.downloadUrl).pathname;
    const base = path.basename(urlPath);
    if (base && base.includes(".")) fallbackName = base;
  } catch {
    // keep fallback
  }

  const assetName = sanitizeFilename(release.assetName || fallbackName);
  const downloadsDir = path.join(baseDir, "updates", "downloads");
  const filePath = path.join(downloadsDir, assetName);
  const partPath = `${filePath}.part`;
  const existingBytes = getExistingPartSize(partPath);
  const totalBytes = release.assetSize ?? 0;
  const initialPercent =
    totalBytes > 0 && existingBytes > 0
      ? Math.min(99, Math.round((existingBytes / totalBytes) * 100))
      : 0;

  downloadState = {
    phase: "downloading",
    version: release.version,
    assetName,
    filePath,
    downloadedBytes: existingBytes,
    totalBytes,
    percent: initialPercent,
    sha256Verified: undefined,
    sha256: undefined,
    error: undefined,
  };

  const autoOpen = options?.autoOpen === true;
  void runInstallerDownloadTask(release, filePath, autoOpen, options?.downloadOptions);

  return getDownloadState();
}

function extractArchive(archivePath: string, targetDir: string): void {
  const lower = archivePath.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    const res = spawnSync("tar", ["-xzf", archivePath, "-C", targetDir], {
      encoding: "utf8",
      timeout: 60_000,
    });
    if (res.status !== 0) {
      throw new Error(`解压 tar.gz 失败: ${(res.stderr || "").slice(0, 200)}`);
    }
    return;
  }
  if (lower.endsWith(".zip")) {
    const res = spawnSync("unzip", ["-oq", archivePath, "-d", targetDir], {
      encoding: "utf8",
      timeout: 60_000,
    });
    if (res.status !== 0) {
      throw new Error(`解压 zip 失败: ${(res.stderr || "").slice(0, 200)}`);
    }
    return;
  }
  fs.copyFileSync(archivePath, path.join(targetDir, path.basename(archivePath)));
}

function resolveArchiveExtension(downloadUrl: string): string {
  let pathname = downloadUrl;
  try {
    pathname = new URL(downloadUrl).pathname;
  } catch {
    pathname = downloadUrl.split(/[?#]/)[0] ?? downloadUrl;
  }
  const lower = pathname.toLowerCase();
  if (lower.endsWith(".tar.gz")) return ".tar.gz";
  if (lower.endsWith(".tgz")) return ".tgz";
  if (lower.endsWith(".zip")) return ".zip";
  const ext = path.extname(pathname);
  return ext || ".tgz";
}

export async function applyUpdate(version?: string, baseDir = DEFAULT_BASE_DIR): Promise<ApplyUpdateResult> {
  const updatesDir = getUpdatesDir(baseDir);
  fs.mkdirSync(updatesDir, { recursive: true });

  // If caller asked to activate an already-installed local bundle version
  if (version && version.trim()) {
    const cleanVer = sanitizeVersion(version);
    const existingDir = path.join(updatesDir, cleanVer);
    if (fs.existsSync(existingDir) && fs.statSync(existingDir).isDirectory()) {
      const active: ActiveBundleInfo = {
        version: cleanVer,
        bundleDir: existingDir,
        appliedAt: Date.now(),
      };
      fs.writeFileSync(getActiveBundlePath(baseDir), JSON.stringify(active, null, 2), "utf8");
      broadcastUpdaterStatus({
        updateAvailable: true,
        readyToRestart: true,
        version: cleanVer,
        phase: "ready",
        percent: 100,
      });
      return {
        ok: true,
        version: cleanVer,
        bundleDir: existingDir,
        restartRequired: true,
        message: `已切换到本地更新包 v${cleanVer}，下次启动生效`,
      };
    }
  }

  let release = cachedLatestRelease;
  if (!release) {
    const check = await checkForUpdates(baseDir);
    release = check.latestRelease;
  }
  if (!release) {
    return {
      ok: false,
      error: "没有可应用的新版本，请先检查更新",
    };
  }

  const targetVersion = sanitizeVersion(version?.trim() || release.version);
  const targetDir = path.join(updatesDir, targetVersion);
  const tmpFile = path.join(
    os.tmpdir(),
    `3pace-bundle-${targetVersion}-${Date.now()}${resolveArchiveExtension(release.downloadUrl)}`,
  );

  try {
    const res = await fetch(release.downloadUrl, {
      headers: { "User-Agent": "3pace-updater" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      return { ok: false, error: `下载更新包失败 (HTTP ${res.status})` };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const sha256 = createHash("sha256").update(buf).digest("hex");
    if (release.sha256 && release.sha256.toLowerCase() !== sha256.toLowerCase()) {
      return { ok: false, error: `更新包 SHA-256 校验失败（期望 ${release.sha256}，实际 ${sha256}）` };
    }

    fs.writeFileSync(tmpFile, buf);
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });
    extractArchive(tmpFile, targetDir);

    const active: ActiveBundleInfo = {
      version: targetVersion,
      bundleDir: targetDir,
      appliedAt: Date.now(),
      sourceUrl: release.downloadUrl,
      sha256,
    };
    fs.writeFileSync(getActiveBundlePath(baseDir), JSON.stringify(active, null, 2), "utf8");
    broadcastUpdaterStatus({
      updateAvailable: true,
      readyToRestart: true,
      version: targetVersion,
      phase: "ready",
      percent: 100,
    });

    return {
      ok: true,
      version: targetVersion,
      bundleDir: targetDir,
      sha256,
      restartRequired: true,
      message: `更新包 v${targetVersion} 已校验并就绪，下次启动自动生效`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
}
