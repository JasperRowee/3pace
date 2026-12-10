import { execFile, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { isMainThread } from "node:worker_threads";

import { realFileInside, resolveAttachmentFileOnDisk } from "../file-center-guards.ts";
import { computeEdl, flattenVideoSpans, losslessCutsExact, normalizeSceneAnimation, parseAttachmentSrc, planLosslessExport, type CutBoundaries, sceneAnimationToAss, type MediaAsset, type SceneAnimation, type MediaCue, type MediaEdl, type MediaProjectV2, type MediaWord } from "@3pace/shared";
import { recordExportArtifact, removeExportArtifact } from "./pdf-export-access.ts";

const execFileAsync = promisify(execFile);

export type StoryboardStyle = "cinematic" | "anime" | "minimal" | "cyberpunk" | "documentary";
export type StoryboardAspect = "16:9" | "9:16" | "1:1";

export interface MediaDirectorCapabilities {
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  hardwareEncoder: "h264_videotoolbox" | null;
  softwareEncoder: "libx264" | null;
  mpeg4Available: boolean;
  drawtextAvailable: boolean;
  /** libass `subtitles` filter (burn-in); without it exports embed a soft subtitle track */
  subtitlesAvailable: boolean;
  ffprobeAvailable: boolean;
  providers: {
    openaiImage: boolean;
    geminiImage: boolean;
    localConceptRenderer: true;
  };
}

export interface GenerateStoryboardFrameInput {
  prompt: string;
  style?: string;
  aspect?: string;
  characterName?: string;
  useLiveProvider?: boolean;
}

export interface GenerateStoryboardFrameResult {
  ok: true;
  dataUrl: string;
  imageDataUrl: string;
  imageUrl: string;
  mimeType: "image/svg+xml" | "image/png";
  width: number;
  height: number;
  aspect: StoryboardAspect;
  style: StoryboardStyle;
  provider: "local-concept-svg" | "openai";
  prompt: string;
  characterName?: string;
  bgColor: string;
  fallbackReason?: string;
}

export interface StoryboardSceneInput {
  id?: string;
  title?: string;
  subtitle?: string;
  durationSec?: number;
  bgColor?: string;
  imageBase64?: string;
  imageUrl?: string;
  /** code-driven scene animation (the route takes it from the source doc, never from the request) */
  animation?: unknown;
}

export interface RenderStoryboardPayload {
  title?: string;
  width?: number;
  height?: number;
  fps?: number;
  scenes: StoryboardSceneInput[];
  /** Resolves `/api/attachments/...` scene images to real files (the route checks the actor's read right first). */
  resolveAttachment?: (url: string) => string | null;
  /** source doc: recorded as the artifact provenance (download ACL) */
  docId?: string | null;
  /** parent for the job temp dir (default os.tmpdir()) */
  workDir?: string;
}

export interface RenderStoryboardResult {
  ok: true;
  filename: string;
  url: string;
  bytes: number;
  durationSec: number;
  encoder: string;
  sceneCount: number;
  width: number;
  height: number;
  fps: number;
  /** scene animations / title cards: burned by libass, skipped (no libass) or none */
  animation: "burned" | "skipped" | "none";
  animationNotice?: string;
}

export class MediaDirectorError extends Error {
  readonly statusCode: number;
  readonly code?: string;

  constructor(message: string, statusCode = 400, code?: string) {
    super(message);
    this.name = "MediaDirectorError";
    this.statusCode = statusCode;
    if (code) this.code = code;
  }
}

interface CachedFfmpegProbe {
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  hardwareEncoder: "h264_videotoolbox" | null;
  softwareEncoder: "libx264" | null;
  mpeg4Available: boolean;
  drawtextAvailable: boolean;
  subtitlesAvailable: boolean;
  ffprobeAvailable: boolean;
}

let cachedFfmpegProbe: CachedFfmpegProbe | null = null;

function isExecutableFile(candidate: string): boolean {
  try {
    if (!fs.existsSync(candidate)) return false;
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveFfmpegBinary(): string | null {
  const fixedCandidates = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
  for (const candidate of fixedCandidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  const pathEnv = process.env.PATH || "";
  const pathSep = process.platform === "win32" ? ";" : ":";
  const binName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  for (const dir of pathEnv.split(pathSep)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = path.join(trimmed, binName);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  // Final probe via bare "ffmpeg" on PATH
  const probe = spawnSync("ffmpeg", ["-version"], {
    encoding: "utf8",
    timeout: 5_000,
    windowsHide: true,
  });
  if (!probe.error && probe.status === 0) {
    return "ffmpeg";
  }

  return null;
}

export function resetMediaCapabilitiesCache(): void {
  cachedFfmpegProbe = null;
}

function probeFfmpegCapabilities(force = false): CachedFfmpegProbe {
  if (cachedFfmpegProbe && !force) {
    return cachedFfmpegProbe;
  }

  const ffmpegPath = resolveFfmpegBinary();
  if (!ffmpegPath) {
    cachedFfmpegProbe = {
      ffmpegAvailable: false,
      ffmpegPath: null,
      hardwareEncoder: null,
      softwareEncoder: null,
      mpeg4Available: false,
      drawtextAvailable: false,
      subtitlesAvailable: false,
      ffprobeAvailable: false,
    };
    return cachedFfmpegProbe;
  }

  const encRes = spawnSync(ffmpegPath, ["-hide_banner", "-encoders"], {
    encoding: "utf8",
    timeout: 8_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });

  if (encRes.error || encRes.status !== 0) {
    cachedFfmpegProbe = {
      ffmpegAvailable: false,
      ffmpegPath: null,
      hardwareEncoder: null,
      softwareEncoder: null,
      mpeg4Available: false,
      drawtextAvailable: false,
      subtitlesAvailable: false,
      ffprobeAvailable: false,
    };
    return cachedFfmpegProbe;
  }

  const encOutput = `${encRes.stdout ?? ""}\n${encRes.stderr ?? ""}`;
  const hardwareEncoder = /\bh264_videotoolbox\b/.test(encOutput) ? "h264_videotoolbox" : null;
  const softwareEncoder = /\blibx264\b/.test(encOutput) ? "libx264" : null;
  const mpeg4Available = /\bmpeg4\b/.test(encOutput);

  const fltRes = spawnSync(ffmpegPath, ["-hide_banner", "-filters"], {
    encoding: "utf8",
    timeout: 8_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  const fltOutput = `${fltRes.stdout ?? ""}\n${fltRes.stderr ?? ""}`;
  const drawtextAvailable = !fltRes.error && fltRes.status === 0 && /\bdrawtext\b/.test(fltOutput);
  const subtitlesAvailable = !fltRes.error && fltRes.status === 0 && /^\s*\S+\s+subtitles\s/m.test(fltOutput);

  cachedFfmpegProbe = {
    ffmpegAvailable: true,
    ffmpegPath,
    hardwareEncoder,
    softwareEncoder,
    mpeg4Available,
    drawtextAvailable,
    subtitlesAvailable,
    ffprobeAvailable: Boolean(resolveFfprobeBinary()),
  };
  return cachedFfmpegProbe;
}

export function detectMediaCapabilities(options?: { force?: boolean }): MediaDirectorCapabilities {
  const probed = probeFfmpegCapabilities(Boolean(options?.force));
  return {
    ...probed,
    providers: {
      openaiImage: Boolean(process.env.OPENAI_API_KEY?.trim()),
      geminiImage: Boolean(process.env.GEMINI_API_KEY?.trim()),
      localConceptRenderer: true,
    },
  };
}

// ============================================================================
// Storyboard Concept Frame Generator (Deterministic SVG + Optional OpenAI Live)
// ============================================================================

const STYLE_PALETTES: Record<
  StoryboardStyle,
  {
    label: string;
    bgTop: string;
    bgMid: string;
    bgBottom: string;
    accent: string;
    accent2: string;
    gridColor: string;
    textPrimary: string;
    textMuted: string;
    badgeBg: string;
  }
> = {
  cinematic: {
    label: "CINEMATIC",
    bgTop: "#09131d",
    bgMid: "#13293d",
    bgBottom: "#2a1b12",
    accent: "#f59e0b",
    accent2: "#38bdf8",
    gridColor: "rgba(248, 250, 252, 0.14)",
    textPrimary: "#f8fafc",
    textMuted: "#cbd5e1",
    badgeBg: "rgba(15, 23, 42, 0.78)",
  },
  anime: {
    label: "ANIME",
    bgTop: "#1d1b4b",
    bgMid: "#4f46e5",
    bgBottom: "#f472b6",
    accent: "#fde047",
    accent2: "#67e8f9",
    gridColor: "rgba(255, 255, 255, 0.22)",
    textPrimary: "#ffffff",
    textMuted: "#f1f5f9",
    badgeBg: "rgba(30, 27, 75, 0.72)",
  },
  minimal: {
    label: "MINIMAL",
    bgTop: "#18181b",
    bgMid: "#27272a",
    bgBottom: "#3f3f46",
    accent: "#e4e4e7",
    accent2: "#a1a1aa",
    gridColor: "rgba(228, 228, 231, 0.16)",
    textPrimary: "#fafafa",
    textMuted: "#d4d4d8",
    badgeBg: "rgba(24, 24, 27, 0.8)",
  },
  cyberpunk: {
    label: "CYBERPUNK",
    bgTop: "#090418",
    bgMid: "#240a42",
    bgBottom: "#0a2a38",
    accent: "#f43f5e",
    accent2: "#22d3ee",
    gridColor: "rgba(34, 211, 238, 0.22)",
    textPrimary: "#f8fafc",
    textMuted: "#a5f3fc",
    badgeBg: "rgba(9, 4, 24, 0.82)",
  },
  documentary: {
    label: "DOCUMENTARY",
    bgTop: "#1c1f1c",
    bgMid: "#2e352d",
    bgBottom: "#463928",
    accent: "#d97706",
    accent2: "#84cc16",
    gridColor: "rgba(231, 229, 228, 0.15)",
    textPrimary: "#f5f5f4",
    textMuted: "#d6d3d1",
    badgeBg: "rgba(28, 31, 28, 0.8)",
  },
};

function normalizeStyle(raw?: string): StoryboardStyle {
  const s = (raw || "").trim().toLowerCase();
  if (s === "cinematic" || s === "anime" || s === "minimal" || s === "cyberpunk" || s === "documentary") {
    return s;
  }
  return "cinematic";
}

function normalizeAspect(raw?: string): StoryboardAspect {
  const a = (raw || "").trim();
  if (a === "16:9" || a === "9:16" || a === "1:1") {
    return a;
  }
  return "16:9";
}

function aspectDimensions(aspect: StoryboardAspect): { width: number; height: number } {
  switch (aspect) {
    case "9:16":
      return { width: 720, height: 1280 };
    case "1:1":
      return { width: 1024, height: 1024 };
    case "16:9":
    default:
      return { width: 1280, height: 720 };
  }
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapCaptionLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const lines: string[] = [];
  let current = "";
  let currentUnits = 0;

  for (const ch of Array.from(cleaned)) {
    // Count CJK wide chars as ~1.8 units so wrapping fits nicely in SVG
    const unit = ch.charCodeAt(0) > 0x2e80 ? 1.8 : 1;
    if (currentUnits + unit > maxCharsPerLine && current.length > 0) {
      lines.push(current.trim());
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1]!;
        lines[lines.length - 1] = last.length > 2 ? `${last.slice(0, -1)}…` : `${last}…`;
        return lines;
      }
      current = ch === " " ? "" : ch;
      currentUnits = ch === " " ? 0 : unit;
    } else {
      current += ch;
      currentUnits += unit;
    }
  }
  if (current.trim() && lines.length < maxLines) {
    lines.push(current.trim());
  }
  return lines;
}

function buildStoryboardConceptSvg(params: {
  prompt: string;
  style: StoryboardStyle;
  aspect: StoryboardAspect;
  width: number;
  height: number;
  characterName?: string;
}): string {
  const { prompt, style, aspect, width, height, characterName } = params;
  const palette = STYLE_PALETTES[style];
  const hash = crypto.createHash("sha256").update(`${style}|${aspect}|${characterName ?? ""}|${prompt}`).digest();

  // Deterministic focal coordinates & lighting position from prompt hash
  const focusX = Math.round(width * (0.28 + (hash[0]! / 255) * 0.44));
  const focusY = Math.round(height * (0.30 + (hash[1]! / 255) * 0.28));
  const glowRadius = Math.round(Math.min(width, height) * (0.36 + (hash[2]! / 255) * 0.2));
  const horizonY = Math.round(height * (0.58 + (hash[3]! / 255) * 0.14));

  const pad = Math.round(Math.min(width, height) * 0.045);
  const bracket = Math.round(Math.min(width, height) * 0.04);
  const thirdX1 = Math.round(width / 3);
  const thirdX2 = Math.round((width * 2) / 3);
  const thirdY1 = Math.round(height / 3);
  const thirdY2 = Math.round((height * 2) / 3);

  const maxChars = aspect === "9:16" ? 36 : aspect === "1:1" ? 50 : 68;
  const captionLines = wrapCaptionLines(prompt, maxChars, 3);
  const captionFontSize = aspect === "9:16" ? 24 : 22;
  const captionLineHeight = Math.round(captionFontSize * 1.4);
  const captionBoxH = Math.max(96, captionLines.length * captionLineHeight + 48);
  const captionBoxY = height - pad - captionBoxH;

  // Deterministic geometric horizon / scenic silhouette shapes
  const ridgePoints = [
    `0,${height}`,
    `0,${horizonY}`,
    `${Math.round(width * 0.18)},${horizonY - 24 - (hash[4]! % 50)}`,
    `${Math.round(width * 0.36)},${horizonY + 8 - (hash[5]! % 36)}`,
    `${Math.round(width * 0.54)},${horizonY - 34 - (hash[6]! % 56)}`,
    `${Math.round(width * 0.76)},${horizonY - 12 - (hash[7]! % 42)}`,
    `${width},${horizonY - 20 + (hash[8]! % 30)}`,
    `${width},${height}`,
  ].join(" ");

  const safeChar = characterName?.trim() ? escapeXml(characterName.trim().slice(0, 36)) : "";
  const charBadgeWidth = safeChar ? Math.min(width - pad * 2, Math.max(170, safeChar.length * 14 + 78)) : 0;

  const captionTspans = captionLines
    .map(
      (line, idx) =>
        `<tspan x="${pad + 24}" dy="${idx === 0 ? 0 : captionLineHeight}">${escapeXml(line)}</tspan>`,
    )
    .join("");

  const cyberGrid =
    style === "cyberpunk"
      ? `<g stroke="${palette.accent2}" stroke-opacity="0.18" stroke-width="1">
          ${Array.from({ length: 7 }, (_, i) => {
            const y = horizonY + Math.round(((height - horizonY) * (i + 1)) / 7);
            return `<line x1="0" y1="${y}" x2="${width}" y2="${y}" />`;
          }).join("")}
          ${Array.from({ length: 9 }, (_, i) => {
            const xBottom = Math.round((width * i) / 8);
            const xTop = Math.round(width * 0.5 + (xBottom - width * 0.5) * 0.25);
            return `<line x1="${xTop}" y1="${horizonY}" x2="${xBottom}" y2="${height}" />`;
          }).join("")}
        </g>`
      : "";

  const characterBadgeSvg = safeChar
    ? `<g transform="translate(${pad}, ${pad + 54})">
        <rect x="0" y="0" width="${charBadgeWidth}" height="38" rx="19" fill="${palette.badgeBg}" stroke="${palette.accent}" stroke-width="1.5" />
        <circle cx="20" cy="19" r="10" fill="${palette.accent}" />
        <text x="20" y="23" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="700" fill="#09090b">${escapeXml(
          characterName!.trim().slice(0, 1).toUpperCase(),
        )}</text>
        <text x="40" y="24" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="600" fill="${palette.textPrimary}">CHAR: ${safeChar}</text>
      </g>`
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${palette.bgTop}" />
      <stop offset="55%" stop-color="${palette.bgMid}" />
      <stop offset="100%" stop-color="${palette.bgBottom}" />
    </linearGradient>
    <radialGradient id="keyLight" cx="${Math.round((focusX / width) * 100)}%" cy="${Math.round(
      (focusY / height) * 100,
    )}%" r="55%">
      <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.42" />
      <stop offset="45%" stop-color="${palette.accent2}" stop-opacity="0.16" />
      <stop offset="100%" stop-color="${palette.bgTop}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="ridgeGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${palette.bgTop}" stop-opacity="0.55" />
      <stop offset="100%" stop-color="#020617" stop-opacity="0.92" />
    </linearGradient>
  </defs>

  <!-- Lighting Backdrop -->
  <rect width="${width}" height="${height}" fill="url(#bgGrad)" />
  <rect width="${width}" height="${height}" fill="url(#keyLight)" />

  <!-- Scenic Depth Silhouette -->
  <circle cx="${focusX}" cy="${focusY}" r="${Math.round(glowRadius * 0.24)}" fill="${palette.accent}" fill-opacity="0.22" stroke="${palette.accent}" stroke-opacity="0.48" stroke-width="1.5" />
  <circle cx="${focusX}" cy="${focusY}" r="${Math.round(glowRadius * 0.42)}" fill="none" stroke="${palette.accent2}" stroke-opacity="0.26" stroke-dasharray="6 8" stroke-width="1.5" />
  <polygon points="${ridgePoints}" fill="url(#ridgeGrad)" />
  ${cyberGrid}

  <!-- Rule-of-Thirds Composition Guides -->
  <g stroke="${palette.gridColor}" stroke-width="1" stroke-dasharray="5 6">
    <line x1="${thirdX1}" y1="${pad}" x2="${thirdX1}" y2="${height - pad}" />
    <line x1="${thirdX2}" y1="${pad}" x2="${thirdX2}" y2="${height - pad}" />
    <line x1="${pad}" y1="${thirdY1}" x2="${width - pad}" y2="${thirdY1}" />
    <line x1="${pad}" y1="${thirdY2}" x2="${width - pad}" y2="${thirdY2}" />
  </g>

  <!-- Camera Viewfinder Safe-Area Corner Brackets -->
  <g stroke="${palette.accent}" stroke-width="2.5" fill="none" stroke-linecap="square" opacity="0.88">
    <path d="M ${pad} ${pad + bracket} L ${pad} ${pad} L ${pad + bracket} ${pad}" />
    <path d="M ${width - pad - bracket} ${pad} L ${width - pad} ${pad} L ${width - pad} ${pad + bracket}" />
    <path d="M ${pad} ${height - pad - bracket} L ${pad} ${height - pad} L ${pad + bracket} ${height - pad}" />
    <path d="M ${width - pad - bracket} ${height - pad} L ${width - pad} ${height - pad} L ${width - pad} ${height - pad - bracket}" />
  </g>

  <!-- Center Crosshair -->
  <g stroke="${palette.textPrimary}" stroke-opacity="0.4" stroke-width="1.2">
    <line x1="${Math.round(width / 2) - 14}" y1="${Math.round(height / 2)}" x2="${Math.round(width / 2) + 14}" y2="${Math.round(height / 2)}" />
    <line x1="${Math.round(width / 2)}" y1="${Math.round(height / 2) - 14}" x2="${Math.round(width / 2)}" y2="${Math.round(height / 2) + 14}" />
  </g>

  <!-- Top Metadata Header -->
  <g transform="translate(${pad}, ${pad})">
    <rect x="0" y="0" width="218" height="36" rx="8" fill="${palette.badgeBg}" stroke="${palette.gridColor}" />
    <circle cx="18" cy="18" r="5" fill="${palette.accent}" />
    <text x="32" y="23" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" letter-spacing="1.2" fill="${palette.textPrimary}">STORYBOARD · ${palette.label}</text>
  </g>
  <g transform="translate(${width - pad - 178}, ${pad})">
    <rect x="0" y="0" width="178" height="36" rx="8" fill="${palette.badgeBg}" stroke="${palette.gridColor}" />
    <text x="89" y="23" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="600" fill="${palette.textMuted}">${escapeXml(
      aspect,
    )} · ${width}×${height}</text>
  </g>

  ${characterBadgeSvg}

  <!-- Prompt Caption Overlay -->
  <g>
    <rect x="${pad}" y="${captionBoxY}" width="${width - pad * 2}" height="${captionBoxH}" rx="12" fill="${palette.badgeBg}" stroke="${palette.gridColor}" />
    <text x="${pad + 24}" y="${captionBoxY + 34}" font-family="system-ui, -apple-system, BlinkMacSystemFont, sans-serif" font-size="${captionFontSize}" font-weight="600" fill="${palette.textPrimary}">${captionTspans}</text>
  </g>
</svg>`;

  return svg;
}

async function tryGenerateOpenAiFrame(params: {
  prompt: string;
  style: StoryboardStyle;
  aspect: StoryboardAspect;
  characterName?: string;
}): Promise<{ dataUrl: string } | { error: string }> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return { error: "OPENAI_API_KEY is not configured" };
  }

  const size =
    params.aspect === "9:16"
      ? "1024x1536"
      : params.aspect === "1:1"
        ? "1024x1024"
        : "1536x1024";
  const styledPrompt = [
    `Storyboard frame in ${params.style} visual style.`,
    params.characterName ? `Featured character: ${params.characterName}.` : "",
    params.prompt,
  ]
    .filter(Boolean)
    .join(" ");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-image-1",
        prompt: styledPrompt,
        size,
        n: 1,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { error: `OpenAI Images API returned HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };
    const item = json.data?.[0];
    if (item?.b64_json) {
      return { dataUrl: `data:image/png;base64,${item.b64_json}` };
    }
    if (item?.url) {
      const imgRes = await fetch(item.url, { signal: controller.signal });
      if (imgRes.ok) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        return { dataUrl: `data:image/png;base64,${buf.toString("base64")}` };
      }
    }
    return { error: "OpenAI Images API returned empty image payload" };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timeout);
  }
}

export async function generateStoryboardFrame(
  input: GenerateStoryboardFrameInput,
): Promise<GenerateStoryboardFrameResult> {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) {
    throw new MediaDirectorError("prompt is required", 400);
  }

  const style = normalizeStyle(input.style);
  const aspect = normalizeAspect(input.aspect);
  const { width, height } = aspectDimensions(aspect);
  const characterName =
    typeof input.characterName === "string" && input.characterName.trim()
      ? input.characterName.trim()
      : undefined;
  const bgColor = STYLE_PALETTES[style].bgMid;

  let fallbackReason: string | undefined;
  if (input.useLiveProvider === true && process.env.OPENAI_API_KEY?.trim()) {
    const live = await tryGenerateOpenAiFrame({ prompt, style, aspect, characterName });
    if ("dataUrl" in live) {
      return {
        ok: true,
        dataUrl: live.dataUrl,
        imageDataUrl: live.dataUrl,
        imageUrl: live.dataUrl,
        mimeType: "image/png",
        width,
        height,
        aspect,
        style,
        provider: "openai",
        prompt,
        ...(characterName ? { characterName } : {}),
        bgColor,
      };
    }
    fallbackReason = live.error;
  }

  const svg = buildStoryboardConceptSvg({
    prompt,
    style,
    aspect,
    width,
    height,
    characterName,
  });
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;

  return {
    ok: true,
    dataUrl,
    imageDataUrl: dataUrl,
    imageUrl: dataUrl,
    mimeType: "image/svg+xml",
    width,
    height,
    aspect,
    style,
    provider: "local-concept-svg",
    prompt,
    ...(characterName ? { characterName } : {}),
    bgColor,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

// ============================================================================
// FFmpeg Storyboard-to-MP4 Video Renderer
// ============================================================================

const DEFAULT_BG_HEX = "0x111827";
const MAX_SCENES = 30;
const MIN_DURATION_SEC = 0.5;
const MAX_DURATION_SEC = 30;

function clampEvenInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : Number(raw);
  const base = Number.isFinite(n) && n > 0 ? n : fallback;
  const clamped = Math.max(min, Math.min(max, Math.round(base)));
  const even = clamped % 2 === 0 ? clamped : clamped - 1;
  return Math.max(min, even);
}

function clampFps(raw: unknown, fallback = 24): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : Number(raw);
  const base = Number.isFinite(n) && n > 0 ? n : fallback;
  return Math.max(1, Math.min(60, Math.round(base)));
}

function clampDuration(raw: unknown, fallback = 3): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : Number(raw);
  const base = Number.isFinite(n) && n > 0 ? n : fallback;
  return Number(Math.max(MIN_DURATION_SEC, Math.min(MAX_DURATION_SEC, base)).toFixed(3));
}

function normalizeHexColor(raw?: string): string {
  if (typeof raw !== "string") return DEFAULT_BG_HEX;
  const trimmed = raw.trim().replace(/^#/, "").replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `0x${trimmed.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const expanded = trimmed
      .split("")
      .map((c) => `${c}${c}`)
      .join("")
      .toLowerCase();
    return `0x${expanded}`;
  }
  return DEFAULT_BG_HEX;
}

function sanitizeVideoTitle(raw?: string): string {
  const cleaned = (raw || "storyboard")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "storyboard";
}

function decodeRasterImage(
  dataDir: string,
  scene: StoryboardSceneInput,
  resolveAttachment?: (url: string) => string | null,
): { buffer: Buffer; ext: ".png" | ".jpg" | ".webp" } | null {
  let rawSource = typeof scene.imageBase64 === "string" ? scene.imageBase64.trim() : "";

  // Also accept data: URI passed via imageUrl, or local attachment path under <dataDir>/attachments/
  if (!rawSource && typeof scene.imageUrl === "string" && scene.imageUrl.trim()) {
    const urlStr = scene.imageUrl.trim();
    if (urlStr.startsWith("data:")) {
      rawSource = urlStr;
    } else if (urlStr.startsWith("/api/attachments/")) {
      // canonical attachment resolution (attId / stored name, symlinks resolved and kept inside attachments/);
      // the caller decides beforehand whether the actor may read it
      const candidate = (resolveAttachment ?? ((u: string) => resolveMediaAssetPath(dataDir, u)))(urlStr);
      if (candidate) {
        const ext = path.extname(candidate).toLowerCase();
        if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp") {
          const buf = fs.readFileSync(candidate);
          return { buffer: buf, ext: ext === ".jpeg" ? ".jpg" : (ext as ".png" | ".jpg" | ".webp") };
        }
      }
    }
  }

  if (!rawSource) return null;

  let declaredMime = "";
  let b64Payload = rawSource;
  const dataUriMatch = rawSource.match(/^data:([^;,\s]+)(?:;base64)?,([\s\S]+)$/i);
  if (dataUriMatch) {
    declaredMime = dataUriMatch[1]!.toLowerCase();
    b64Payload = dataUriMatch[2]!;
    // Avoid passing SVG directly to FFmpeg (Homebrew builds frequently lack librsvg)
    if (declaredMime.includes("svg")) {
      return null;
    }
    if (
      declaredMime !== "image/png" &&
      declaredMime !== "image/jpeg" &&
      declaredMime !== "image/jpg" &&
      declaredMime !== "image/webp"
    ) {
      return null;
    }
  }

  const cleanB64 = b64Payload.replace(/\s+/g, "");
  if (!cleanB64) return null;

  let buf: Buffer;
  try {
    buf = Buffer.from(cleanB64, "base64");
  } catch {
    return null;
  }
  if (buf.length < 16) return null;

  // Reject SVG content even if provided as raw base64 without a data URI header
  const headText = buf.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  if (headText.startsWith("<svg") || headText.startsWith("<?xml")) {
    return null;
  }

  // Detect raster format by magic bytes
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { buffer: buf, ext: ".png" };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { buffer: buf, ext: ".jpg" };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { buffer: buf, ext: ".webp" };
  }

  if (declaredMime === "image/png") return { buffer: buf, ext: ".png" };
  if (declaredMime === "image/jpeg" || declaredMime === "image/jpg") return { buffer: buf, ext: ".jpg" };
  if (declaredMime === "image/webp") return { buffer: buf, ext: ".webp" };

  return null;
}

type VideoEncoderName = "libx264" | "h264_videotoolbox" | "mpeg4";

function encoderChain(caps: Pick<MediaDirectorCapabilities, "hardwareEncoder" | "softwareEncoder" | "mpeg4Available">): VideoEncoderName[] {
  const list: VideoEncoderName[] = [];
  if (caps.softwareEncoder === "libx264") list.push("libx264");
  if (caps.hardwareEncoder === "h264_videotoolbox") list.push("h264_videotoolbox");
  if (caps.mpeg4Available || list.length === 0) list.push("mpeg4");
  return list;
}

function encoderArgs(enc: VideoEncoderName): string[] {
  return enc === "libx264" ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"] : ["-c:v", enc, "-b:v", "6000k"];
}

/* ---------------- tiny PNG writer (solid storyboard cards; no lavfi source ever) ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 16×16 opaque PNG of one colour (`0xRRGGBB`). */
export function solidPng(hex: string): Buffer {
  const rgb = /^0x([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "111827";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(rgb.slice(i, i + 2), 16));
  const size = 16;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) raw.set([r!, g!, b!], y * (size * 3 + 1) + 1 + x * 3);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export interface StoryboardRenderScene {
  /** absolute raster inside the job dir */
  raster: string;
  durationMs: number;
  /** pad colour `0xRRGGBB` */
  bg?: string;
  animation?: SceneAnimation | null;
}

/**
 * One guarded ffmpeg job for the whole storyboard: every scene is a still image (decoded frame or generated colour
 * card) looped for its duration, scaled / padded, concatenated; scene animations and title cards are compiled to a
 * fixed `anim.ass` burned by libass. User text never enters a filter string; no lavfi source, no drawtext.
 */
export function buildStoryboardRenderArgv(opts: {
  scenes: StoryboardRenderScene[];
  width: number;
  height: number;
  fps: number;
  encoder: VideoEncoderName;
  tmpDir: string;
  outPath: string;
  burnAnimation: boolean;
}): { argv: string[]; files: Record<string, string>; durationMs: number } {
  const { width: W, height: H, fps } = opts;
  const argv = ["-y", "-hide_banner", "-loglevel", "error"];
  const graph: string[] = [];
  const parts: string[] = [];
  const anim: Array<{ animation: SceneAnimation; offsetMs: number; durationMs: number }> = [];
  let cursor = 0;
  opts.scenes.forEach((sc, i) => {
    const d = sec(sc.durationMs);
    const bg = sc.bg && /^0x[0-9a-f]{6}$/i.test(sc.bg) ? sc.bg : "black";
    argv.push("-loop", "1", "-framerate", String(fps), "-t", d, ...rasterInputArgs(sc.raster));
    graph.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${bg},setsar=1,fps=${fps},format=yuv420p,trim=duration=${d},setpts=PTS-STARTPTS[v${i}]`);
    parts.push(`[v${i}]`);
    if (sc.animation && sc.animation.layers.length) anim.push({ animation: sc.animation, offsetMs: cursor, durationMs: sc.durationMs });
    cursor += sc.durationMs;
  });
  graph.push(`${parts.join("")}concat=n=${parts.length}:v=1:a=0[vcat]`);
  const files: Record<string, string> = {};
  if (opts.burnAnimation && anim.length) {
    files["anim.ass"] = sceneAnimationToAss(anim, { width: W, height: H });
    graph.push("[vcat]subtitles=anim.ass[vout]");
  } else graph.push("[vcat]null[vout]");
  argv.push("-filter_complex", graph.join(";"), "-map", "[vout]", ...encoderArgs(opts.encoder), "-pix_fmt", "yuv420p", "-r", String(fps), "-an", "-t", sec(cursor), "-movflags", "+faststart", "-f", "mp4", opts.outPath);
  return { argv, files, durationMs: cursor };
}

/** Static title / subtitle card of a v1 scene (what drawtext used to draw), as a scene animation. */
function titleCardAnimation(scene: StoryboardSceneInput, width: number, height: number, durationMs: number): SceneAnimation | null {
  const layers: unknown[] = [];
  const size = Math.round(Math.min(width, height) / 20);
  if (typeof scene.title === "string" && scene.title.trim()) layers.push({ id: "title", kind: "text", text: scene.title, fill: "#FFFFFF", fontSize: size * 2, keyframes: [{ atMs: 0, x: width / 2, y: height / 2 - size }] });
  if (typeof scene.subtitle === "string" && scene.subtitle.trim()) layers.push({ id: "sub", kind: "text", text: scene.subtitle, fill: "#E2E2E2", fontSize: Math.round(size * 1.2), keyframes: [{ atMs: 0, x: width / 2, y: height / 2 + size * 1.4 }] });
  return layers.length ? normalizeSceneAnimation({ durationMs, layers }) : null;
}

export async function renderStoryboardToMp4(dataDir: string, payload: RenderStoryboardPayload): Promise<RenderStoryboardResult> {
  if (!payload || !Array.isArray(payload.scenes) || payload.scenes.length < 1) {
    throw new MediaDirectorError("scenes must be a non-empty array (1..30 scenes)", 400);
  }
  if (payload.scenes.length > MAX_SCENES) {
    throw new MediaDirectorError(`scenes exceeds maximum limit of ${MAX_SCENES}`, 400);
  }
  const caps = detectMediaCapabilities();
  if (!caps.ffmpegAvailable || !caps.ffmpegPath) {
    throw new MediaDirectorError("本机未检测到 FFmpeg，无法出片。请先安装：brew install ffmpeg", 503, "FFMPEG_MISSING");
  }
  const attachmentsDir = trustedAttachmentsDir(dataDir);
  if (!attachmentsDir) throw new MediaDirectorError("附件目录不可信（不是数据目录下的真实目录）", 500, "ATTACHMENTS_DIR_UNTRUSTED");
  const width = clampEvenInt(payload.width, 1280, 160, 3840);
  const height = clampEvenInt(payload.height, 720, 160, 2160);
  const fps = clampFps(payload.fps, 24);
  const tmpDir = fs.mkdtempSync(path.join(payload.workDir ?? os.tmpdir(), "3pace-media-render-"));
  try {
    const scenes: StoryboardRenderScene[] = [];
    payload.scenes.forEach((scene, i) => {
      const durationMs = Math.round(clampDuration(scene?.durationSec, 3) * 1000);
      const bg = normalizeHexColor(scene?.bgColor);
      const decoded = decodeRasterImage(dataDir, scene ?? {}, payload.resolveAttachment);
      const raster = path.join(tmpDir, `scene_${i}.png`);
      if (decoded) fs.writeFileSync(path.join(tmpDir, `src_${i}${decoded.ext}`), decoded.buffer, { flag: "wx" });
      else fs.writeFileSync(raster, solidPng(bg), { flag: "wx" });
      const own = scene?.animation ? normalizeSceneAnimation(scene.animation) : null;
      const card = own ? null : titleCardAnimation(scene ?? {}, width, height, durationMs);
      scenes.push({ raster, durationMs, bg, animation: own ?? card });
    });
    // every decoded image is first normalized to one PNG frame by a short guarded job: a corrupt image (which would
    // make a looped input spin until the job timeout) degrades to the scene's colour card instead
    for (let i = 0; i < scenes.length; i += 1) {
      const src = fs.readdirSync(tmpDir).find((n) => n.startsWith(`src_${i}.`));
      if (!src) continue;
      try {
        await runFfmpegJob(caps.ffmpegPath, ["-y", "-hide_banner", "-loglevel", "error", ...ffmpegInputArgs(path.join(tmpDir, src)), "-frames:v", "1", scenes[i]!.raster], { cwd: tmpDir, timeoutMs: 15_000, inputRoots: [tmpDir], outputRoot: tmpDir });
      } catch (err) {
        if (err instanceof MediaDirectorError && err.code === "FFMPEG_ARGV_REFUSED") throw err;
      }
      if (!fs.existsSync(scenes[i]!.raster) || fs.statSync(scenes[i]!.raster).size === 0) fs.writeFileSync(scenes[i]!.raster, solidPng(scenes[i]!.bg ?? DEFAULT_BG_HEX));
    }
    const wantsAnimation = scenes.some((s) => s.animation?.layers.length);
    const burn = wantsAnimation && caps.subtitlesAvailable;
    const outPath = path.join(tmpDir, "out.mp4");
    let lastErr: unknown = null;
    let used: VideoEncoderName | null = null;
    let durationMs = 0;
    for (const enc of encoderChain(caps)) {
      const built = buildStoryboardRenderArgv({ scenes, width, height, fps, encoder: enc, tmpDir, outPath, burnAnimation: burn });
      for (const [name, body] of Object.entries(built.files)) fs.writeFileSync(path.join(tmpDir, name), body, "utf8");
      try {
        await runFfmpegJob(caps.ffmpegPath, built.argv, { cwd: tmpDir, timeoutMs: Math.min(30 * 60_000, built.durationMs * 4 + 60_000), inputRoots: [tmpDir], outputRoot: tmpDir });
        used = enc;
        durationMs = built.durationMs;
        break;
      } catch (err) {
        lastErr = err;
        if (err instanceof MediaDirectorError && err.code === "FFMPEG_ARGV_REFUSED") throw err;
      }
    }
    if (!used) {
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
      throw new MediaDirectorError(`分镜出片失败：${msg}`, 500, "FFMPEG_FAILED");
    }
    const published = publishRenderArtifact(dataDir, attachmentsDir, outPath, `${sanitizeVideoTitle(payload.title)}.mp4`, payload.docId ?? null);
    return {
      ok: true,
      filename: published.storedName,
      url: `/api/attachments/${encodeURIComponent(published.storedName)}`,
      bytes: published.bytes,
      durationSec: Number((durationMs / 1000).toFixed(3)),
      encoder: used,
      sceneCount: payload.scenes.length,
      width,
      height,
      fps,
      animation: !wantsAnimation ? "none" : burn ? "burned" : "skipped",
      ...(wantsAnimation && !burn ? { animationNotice: "本机 FFmpeg 缺少 libass（subtitles 滤镜），分镜动画与标题未烧录" } : {}),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * The ONE publish path for rendered artifacts: provenance is recorded first (downloads then go through the export
 * ACL of the source doc), the file is copied exclusively to a fresh `att_<hex>-<name>` inside the trusted
 * attachments dir, and the record is rolled back if the copy fails.
 */
function publishRenderArtifact(dataDir: string, attachmentsDir: string, file: string, baseName: string, docId: string | null): { storedName: string; attId: string; baseName: string; bytes: number } {
  const stat = fs.statSync(file);
  if (stat.size <= 0) throw new MediaDirectorError("导出的文件为空", 500, "FFMPEG_FAILED");
  const safeBase = baseName.replace(/[/\\\u0000-\u001f]/g, "_").slice(0, 120) || "media.mp4";
  const attId = `att_${crypto.randomBytes(8).toString("hex")}`;
  const storedName = `${attId}-${safeBase}`;
  const target = path.join(attachmentsDir, storedName);
  fs.mkdirSync(attachmentsDir, { recursive: true });
  recordExportArtifact(dataDir, storedName, { docId });
  try {
    if (!realInside(target, [attachmentsDir], false)) throw new MediaDirectorError("导出目录无效", 500, "PUBLISH_REFUSED");
    fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    removeExportArtifact(dataDir, storedName);
    throw err;
  }
  return { storedName, attId, baseName: safeBase, bytes: stat.size };
}

// ============================================================================
// Track 8 · timeline runtime: ffmpeg/ffprobe sandbox, serial job runner, probe, peaks, render, transcription
// ============================================================================

/** ffprobe next to the resolved ffmpeg, else on PATH. */
export function resolveFfprobeBinary(): string | null {
  const ffmpeg = resolveFfmpegBinary();
  const candidates: string[] = [];
  if (ffmpeg && path.isAbsolute(ffmpeg)) candidates.push(path.join(path.dirname(ffmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe"));
  candidates.push("/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe");
  for (const dir of (process.env.PATH || "").split(process.platform === "win32" ? ";" : ":")) {
    if (dir.trim()) candidates.push(path.join(dir.trim(), process.platform === "win32" ? "ffprobe.exe" : "ffprobe"));
  }
  return candidates.find((c) => isExecutableFile(c)) ?? null;
}

const refuse = (message: string): never => {
  throw new MediaDirectorError(`FFmpeg 参数被拒绝：${message}`, 400, "FFMPEG_ARGV_REFUSED");
};

/**
 * A sandbox root is bound to where it is, not to where it points: a root that is itself a symlink is refused
 * (ancestor links such as macOS /var → /private/var are resolved normally).
 */
function boundRoot(r: string): string | null {
  try {
    const st = fs.lstatSync(r);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    return fs.realpathSync(r);
  } catch {
    return null;
  }
}

/** `<real dataDir>/attachments` when it is a real directory (or does not exist yet); null when it is a link / file. */
export function trustedAttachmentsDir(dataDir: string): string | null {
  let realData: string;
  try {
    realData = fs.realpathSync(dataDir);
  } catch {
    return null;
  }
  const att = path.join(realData, "attachments");
  try {
    const st = fs.lstatSync(att);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  return att;
}

function realInside(target: string, roots: readonly string[], mustExist: boolean): boolean {
  if (!path.isAbsolute(target) || target.includes("\0")) return false;
  let real: string;
  try {
    real = mustExist ? fs.realpathSync(target) : path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
  } catch {
    return false;
  }
  return roots.some((r) => {
    const rr = boundRoot(r);
    return rr !== null && real.startsWith(rr + path.sep);
  });
}

/* ---------------- containers: extension + magic → fixed demuxer ---------------- */

/** Input demuxers ffmpeg / ffprobe may use. Never auto-probed: playlists (hls / concat lists) are not reachable. */
const INPUT_DEMUXERS = new Set(["mov", "mp3", "wav", "aac", "matroska", "png_pipe", "jpeg_pipe", "webp_pipe", "gif", "srt", "ass", "concat", "image2"]);

export interface MediaContainer {
  demuxer: "mov" | "mp3" | "wav" | "aac" | "matroska" | "png_pipe" | "jpeg_pipe" | "webp_pipe" | "gif" | "srt" | "ass";
  family: "av" | "image" | "text";
}

const EXT_CONTAINERS: Record<string, MediaContainer["demuxer"]> = {
  mp4: "mov", mov: "mov", m4a: "mov", m4v: "mov", "3gp": "mov",
  mp3: "mp3", wav: "wav", aac: "aac", webm: "matroska", mkv: "matroska",
  png: "png_pipe", jpg: "jpeg_pipe", jpeg: "jpeg_pipe", webp: "webp_pipe", gif: "gif",
  srt: "srt", ass: "ass",
};
const MOV_BOXES = new Set(["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"]);

function magicMatches(demuxer: MediaContainer["demuxer"], b: Buffer): boolean {
  const ascii = (from: number, to: number) => b.subarray(from, to).toString("latin1");
  switch (demuxer) {
    case "mov":
      return b.length >= 8 && MOV_BOXES.has(ascii(4, 8));
    case "mp3":
      return ascii(0, 3) === "ID3" || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0);
    case "wav":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE";
    case "aac":
      return b[0] === 0xff && ((b[1] ?? 0) & 0xf6) === 0xf0;
    case "matroska":
      return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    case "png_pipe":
      return b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    case "jpeg_pipe":
      return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "webp_pipe":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
    case "gif":
      return ascii(0, 4) === "GIF8";
    case "srt":
    case "ass":
      // our own generated subtitle files only (never a playlist / list): plain text without directives
      return !/^(#EXTM3U|ffconcat|file\s)/i.test(ascii(0, 32).trimStart());
  }
}

/**
 * The container of a sandboxed file from its extension AND leading bytes, or null when they disagree / are not an
 * allowlisted media container (e.g. an HLS playlist or ffconcat list renamed to .mp4).
 */
export function sniffMediaContainer(file: string): MediaContainer | null {
  const demuxer = EXT_CONTAINERS[path.extname(file).slice(1).toLowerCase()];
  if (!demuxer) return null;
  let head: Buffer;
  try {
    const fd = fs.openSync(file, "r");
    try {
      head = Buffer.alloc(64);
      const n = fs.readSync(fd, head, 0, 64, 0);
      head = head.subarray(0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  if (!magicMatches(demuxer, head)) return null;
  return { demuxer, family: demuxer === "srt" || demuxer === "ass" ? "text" : /pipe|gif/.test(demuxer) ? "image" : "av" };
}

/**
 * `-f <fixed demuxer> -protocol_whitelist file [-enable_drefs 0] -i <file>`: the only way an input reaches ffmpeg /
 * ffprobe. Throws (400 UNSUPPORTED_MEDIA) when the bytes are not the container the extension claims.
 */
export function ffmpegInputArgs(file: string, opts: { image2?: boolean } = {}): string[] {
  const c = sniffMediaContainer(file);
  if (!c) throw new MediaDirectorError(`不支持的素材容器：${path.basename(file)}（扩展名与文件内容不符或不是音视频文件）`, 400, "UNSUPPORTED_MEDIA");
  const demuxer = opts.image2 && c.family === "image" ? "image2" : c.demuxer;
  return [
    "-f",
    demuxer,
    "-protocol_whitelist",
    "file",
    ...(demuxer === "mov" ? ["-enable_drefs", "0"] : []),
    ...(demuxer === "image2" ? ["-pattern_type", "none"] : []),
    "-i",
    file,
  ];
}

/**
 * Storyboard scene rasters are PNGs we render ourselves into the job dir, possibly after the argv is built: looped
 * through the image2 demuxer (single file, no pattern expansion), file protocol only.
 */
function rasterInputArgs(file: string): string[] {
  return ["-f", "image2", "-protocol_whitelist", "file", "-pattern_type", "none", "-i", file];
}

/** ffprobe form of `ffmpegInputArgs` (the input itself is positional). */
export function ffprobeInputArgs(file: string): string[] {
  return ffmpegInputArgs(file).slice(0, -2);
}

/* ---------------- process sandbox (macOS sandbox-exec) ---------------- */

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const sbStr = (p: string) => JSON.stringify(p); // seatbelt string literal: same escaping as JSON for \\ and "
const realOr = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * Seatbelt profile for one ffmpeg / ffprobe process: no network; no reads of user / temp areas except the sandbox
 * roots and the binary's own install prefix (system libraries stay readable); writes only to the job dir.
 */
export function mediaSandboxProfile(opts: { bin: string; readRoots: readonly string[]; writeRoots: readonly string[] }): string {
  const home = realOr(os.homedir());
  // real paths only: a rule on a symlink itself (/tmp → /private/tmp) would break resolution of everything below it
  const userAreas = [home, "/Users", "/Volumes", "/private/tmp", "/private/var/folders", realOr(os.tmpdir())];
  // the binary's own directory (+ its install prefix when it sits in a `bin/` dir) for bundled libraries
  const binDir = path.dirname(realOr(opts.bin));
  const binPrefix = path.basename(binDir) === "bin" ? path.dirname(binDir) : binDir;
  const reads = [...new Set([...opts.readRoots, ...opts.writeRoots].map(realOr)), binPrefix];
  const writes = [...new Set(opts.writeRoots.map(realOr))];
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    `(deny file-read* ${[...new Set(userAreas)].map((p) => `(subpath ${sbStr(p)})`).join(" ")})`,
    `(allow file-read* ${reads.map((p) => `(subpath ${sbStr(p)})`).join(" ")})`,
    "(deny file-write*)",
    `(allow file-write* ${writes.map((p) => `(subpath ${sbStr(p)})`).join(" ")} (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/dtracehelper"))`,
  ].join("\n");
}

/** [command, argv] that runs `bin argv` inside the process sandbox where the platform provides one. */
export function sandboxedCommand(bin: string, argv: readonly string[], roots: { readRoots: readonly string[]; writeRoots: readonly string[] }): [string, string[]] {
  if (process.platform !== "darwin" || !fs.existsSync(SANDBOX_EXEC)) return [bin, [...argv]];
  return [SANDBOX_EXEC, ["-p", mediaSandboxProfile({ bin, ...roots }), bin, ...argv]];
}

const NUM = /^\d{1,7}(\.\d{1,6})?$/;
const FLAG_ONLY = new Set(["-y", "-n", "-hide_banner", "-nostdin", "-vn", "-an", "-sn", "-shortest"]);
/** Option → value validator. Anything else (incl. `-protocol_whitelist`, `-dump_attachment`, `-attach`) is refused. */
const VALUE_OPTIONS: ReadonlyMap<string, (v: string) => boolean> = new Map<string, (v: string) => boolean>([
  ["-loglevel", (v) => /^(quiet|panic|fatal|error|warning)$/.test(v)],
  ["-v", (v) => /^(quiet|panic|fatal|error|warning)$/.test(v)],
  ["-ss", (v) => NUM.test(v)],
  ["-to", (v) => NUM.test(v)],
  ["-t", (v) => NUM.test(v)],
  ["-r", (v) => NUM.test(v)],
  ["-framerate", (v) => NUM.test(v)],
  ["-loop", (v) => v === "1"],
  ["-ar", (v) => /^\d{4,6}$/.test(v)],
  ["-ac", (v) => /^[12]$/.test(v)],
  ["-frames:v", (v) => v === "1"],
  ["-crf", (v) => /^\d{1,2}$/.test(v)],
  ["-b:v", (v) => /^\d{1,6}k?$/.test(v)],
  ["-b:a", (v) => /^\d{1,6}k?$/.test(v)],
  ["-preset", (v) => /^(ultrafast|superfast|veryfast|faster|fast|medium)$/.test(v)],
  ["-pix_fmt", (v) => v === "yuv420p"],
  ["-movflags", (v) => v === "+faststart"],
  ["-c:v", (v) => /^(libx264|h264_videotoolbox|mpeg4|copy)$/.test(v)],
  ["-c:a", (v) => /^(aac|pcm_s16le|copy)$/.test(v)],
  ["-c:s", (v) => v === "mov_text"],
  ["-f", (v) => /^(mp4|mov|s16le|wav)$/.test(v)],
  ["-map", (v) => /^(\[[A-Za-z0-9_]{1,16}\]|\d{1,3}:[vas](:\d{1,2})?\??)$/.test(v)],
  ["-filter_complex", (v) => safeFilter(v)],
  ["-vf", (v) => safeFilter(v)],
  ["-af", (v) => safeFilter(v)],
]);

/** Filters only from our own builders: plain charset, no file-reading / command filters, no quoting. */
function safeFilter(v: string): boolean {
  if (v.length > 200_000 || !/^[A-Za-z0-9_=:,.;[\]\-+*/()| ]+$/.test(v)) return false;
  const rest = v.replace(/subtitles=(subs\.srt|anim\.ass)(?=[[\],;]|$)/g, "");
  return !/\b(a?movie|sendcmd|asendcmd|zmq|azmq|lavfi|ladspa|lv2|frei0r|ocr|subtitles|ass|drawtext|drawbox|select|metadata|ametadata)\b/.test(rest);
}

/**
 * The ONE gate every ffmpeg invocation passes: allowlisted options with validated values, `-i` inputs and the
 * final output are canonical absolute paths inside the sandbox roots (symlinks resolved). Throws
 * MediaDirectorError(400, FFMPEG_ARGV_REFUSED).
 */
export function assertFfmpegArgv(argv: readonly string[], ctx: { inputRoots: readonly string[]; outputRoot: string }): void {
  if (argv.length < 2) refuse("缺少输入或输出");
  const output = argv[argv.length - 1]!;
  const lastInput = argv.lastIndexOf("-i");
  // per-input options (reset at every -i): a fixed demuxer and file-only protocols are mandatory
  let inFormat: string | null = null;
  let fileOnly = false;
  for (let i = 0; i < argv.length - 1; i += 1) {
    const a = argv[i]!;
    if (/[\0\r\n]/.test(a)) refuse("包含控制字符");
    const v = argv[i + 1];
    const isInputOption = i < lastInput;
    if (a === "-i") {
      if (v === undefined || i + 1 === argv.length - 1) refuse("-i 缺少输入");
      if (!inFormat) refuse("每个输入都必须用 -f 指定固定的解复用器（不允许自动探测）");
      if (!fileOnly) refuse("每个输入都必须带 -protocol_whitelist file");
      if (!realInside(v!, ctx.inputRoots, true)) refuse(`输入不在沙箱目录内：${path.basename(String(v))}`);
      if (inFormat === "concat") assertConcatList(v!, ctx.inputRoots);
      inFormat = null;
      fileOnly = false;
      i += 1;
      continue;
    }
    if (a === "-f" && isInputOption) {
      if (!v || !INPUT_DEMUXERS.has(v)) refuse(`不允许的输入解复用器 ${String(v).slice(0, 20)}`);
      // the concat demuxer is legal only as `-f concat -safe 0 …`: every listed file is checked above
      if (v === "concat" && (argv[i + 2] !== "-safe" || argv[i + 3] !== "0")) refuse("concat 只能写作 -f concat -safe 0 …");
      inFormat = v!;
      i += v === "concat" ? 3 : 1;
      continue;
    }
    if (a === "-safe") refuse("-safe 只能紧跟 -f concat");
    if (a === "-protocol_whitelist") {
      if (!isInputOption || v !== "file") refuse("-protocol_whitelist 只允许 file");
      fileOnly = true;
      i += 1;
      continue;
    }
    if (a === "-enable_drefs") {
      if (!isInputOption || v !== "0" || inFormat !== "mov") refuse("-enable_drefs 只允许 0（mov 输入）");
      i += 1;
      continue;
    }
    if (a === "-pattern_type") {
      if (!isInputOption || v !== "none" || inFormat !== "image2") refuse("-pattern_type 只允许 none（image2 输入）");
      i += 1;
      continue;
    }
    if (FLAG_ONLY.has(a)) continue;
    const check = VALUE_OPTIONS.get(a);
    if (!check) refuse(`不允许的选项 ${a.slice(0, 40)}`);
    if (v === undefined || i + 1 === argv.length - 1 || !check!(v)) refuse(`${a} 的取值无效`);
    i += 1;
  }
  if (output.startsWith("-") || !realInside(output, [ctx.outputRoot], false)) refuse("输出不在任务沙箱目录内");
}

/** ffconcat list: only `file '<absolute path inside the roots>'` + numeric in/out points; nothing else is read. */
function assertConcatList(list: string, roots: readonly string[]): void {
  let body: string;
  try {
    const st = fs.statSync(list);
    if (st.size > 1024 * 1024) refuse("concat 清单过大");
    body = fs.readFileSync(list, "utf8");
  } catch (err) {
    if (err instanceof MediaDirectorError) throw err;
    return refuse("concat 清单不可读");
  }
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line || line === "ffconcat version 1.0" || /^(inpoint|outpoint|duration) \d{1,7}(\.\d{1,6})?$/.test(line)) continue;
    const m = /^file '((?:[^']|'\\'')*)'$/.exec(line);
    if (!m) refuse(`concat 清单含不允许的行：${line.slice(0, 40)}`);
    const file = m![1]!.replace(/'\\''/g, "'");
    if (!path.isAbsolute(file) || !realInside(file, roots, true)) refuse(`concat 清单引用了沙箱外的文件：${path.basename(file)}`);
    // the concat demuxer auto-probes every listed file: each must itself be an allowlisted audio/video container
    if (sniffMediaContainer(file)?.family !== "av") refuse(`concat 清单引用了非音视频容器：${path.basename(file)}`);
  }
}

/* ---------------- serial job runner ---------------- */

let ffmpegQueue: Promise<unknown> = Promise.resolve();
/** process groups of running jobs: killed if the server process exits mid-job (detached children never orphan) */
const runningGroups = new Set<number>();
let exitHookInstalled = false;
function trackGroup(pid: number | undefined): void {
  if (!pid) return;
  runningGroups.add(pid);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", () => {
      for (const g of runningGroups) killGroup(g);
    });
  }
}

export interface FfmpegJobOptions {
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  inputRoots?: readonly string[];
  outputRoot?: string;
  /** tests driving a fake binary with a non-ffmpeg argv */
  skipArgvCheck?: boolean;
}

function killGroup(pid: number | undefined): void {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/**
 * Runs one ffmpeg job (argv only, never a shell) after every earlier job finished: concurrency 1 per server.
 * The whole process group is killed on timeout / abort.
 */
export function runFfmpegJob(bin: string, argv: string[], opts: FfmpegJobOptions): Promise<void> {
  if (!opts.skipArgvCheck) {
    try {
      assertFfmpegArgv(argv, { inputRoots: opts.inputRoots ?? [], outputRoot: opts.outputRoot ?? opts.cwd });
    } catch (err) {
      return Promise.reject(err);
    }
  }
  const run = () =>
    new Promise<void>((resolve, reject) => {
      if (opts.signal?.aborted) return reject(new MediaDirectorError("FFmpeg 任务已取消", 499, "ABORTED"));
      const [cmd, cmdArgv] = sandboxedCommand(bin, argv, { readRoots: [...(opts.inputRoots ?? []), opts.cwd], writeRoots: [opts.outputRoot ?? opts.cwd, opts.cwd] });
      const child = spawn(cmd, cmdArgv, { cwd: opts.cwd, detached: true, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      trackGroup(child.pid);
      let stderr = "";
      let settled = false;
      const done = (err: Error | null) => {
        if (settled) return;
        settled = true;
        if (child.pid) runningGroups.delete(child.pid);
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => {
        killGroup(child.pid);
        done(new MediaDirectorError(`FFmpeg 任务超时（${Math.round(opts.timeoutMs / 1000)}s）已终止`, 504, "FFMPEG_TIMEOUT"));
      }, opts.timeoutMs);
      const onAbort = () => {
        killGroup(child.pid);
        done(new MediaDirectorError("FFmpeg 任务已取消", 499, "ABORTED"));
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      child.stderr?.on("data", (d: Buffer) => {
        stderr = (stderr + d.toString("utf8")).slice(-4000);
      });
      child.on("error", (err) => done(new MediaDirectorError(`无法启动 FFmpeg：${err.message}`, 500, "FFMPEG_SPAWN")));
      child.on("close", (code) => {
        if (code === 0) done(null);
        else done(new MediaDirectorError(`FFmpeg 失败（退出码 ${code}）：${stderr.trim().split("\n").slice(-3).join(" ").slice(0, 600)}`, 500, "FFMPEG_FAILED"));
      });
    });
  const job = ffmpegQueue.then(run, run);
  ffmpegQueue = job.catch(() => undefined);
  return job;
}

/* ---------------- probe / peaks ---------------- */

export interface MediaProbe {
  durationMs: number;
  hasAudio: boolean;
  hasVideo: boolean;
  width?: number;
  height?: number;
}

export async function probeMediaFile(ffprobe: string, input: string, ctx: { inputRoots: readonly string[] }): Promise<MediaProbe> {
  if (!realInside(input, ctx.inputRoots, true)) refuse("探测的文件不在沙箱目录内");
  const [cmd, argv] = sandboxedCommand(ffprobe, ["-v", "error", ...ffprobeInputArgs(input), "-show_entries", "format=duration:stream=codec_type,width,height,duration", "-of", "json", input], { readRoots: ctx.inputRoots, writeRoots: [] });
  const { stdout } = await execFileAsync(cmd, argv, {
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  const info = JSON.parse(String(stdout)) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }> };
  const streams = info.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video");
  const dur = Number(info.format?.duration ?? v?.duration ?? 0);
  return {
    durationMs: Number.isFinite(dur) ? Math.round(dur * 1000) : 0,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    hasVideo: Boolean(v),
    ...(v?.width ? { width: v.width } : {}),
    ...(v?.height ? { height: v.height } : {}),
  };
}

/**
 * Exact cut points of a sandboxed file for a stream copy: video key-frame and audio packet timestamps (ms). Null when
 * they cannot be read or the streams do not start at 0 (an offset / priming start makes copy cut points ambiguous) —
 * callers then re-encode.
 */
export async function probeCutBoundaries(ffprobe: string, input: string, ctx: { inputRoots: readonly string[]; durationMs: number; hasAudio: boolean }): Promise<CutBoundaries | null> {
  if (!realInside(input, ctx.inputRoots, true)) refuse("探测的文件不在沙箱目录内");
  const packets = async (stream: "v:0" | "a:0") => {
    const [cmd, argv] = sandboxedCommand(ffprobe, ["-v", "error", ...ffprobeInputArgs(input), "-select_streams", stream, "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", input], { readRoots: ctx.inputRoots, writeRoots: [] });
    const { stdout } = await execFileAsync(cmd, argv, {
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    return String(stdout)
      .split("\n")
      .map((l) => l.trim().split(","))
      .filter((c) => c[0] && c[0] !== "N/A")
      .map((c) => ({ ms: Number(c[0]) * 1000, key: (c[1] ?? "").includes("K") }))
      .filter((x) => Number.isFinite(x.ms));
  };
  try {
    const v = await packets("v:0");
    if (v.length === 0 || Math.abs(Math.min(...v.map((x) => x.ms))) > 1) return null;
    let audioPacketsMs: number[] | null = null;
    if (ctx.hasAudio) {
      const a = await packets("a:0");
      if (a.length === 0 || Math.abs(Math.min(...a.map((x) => x.ms))) > 1) return null;
      audioPacketsMs = a.map((x) => Math.round(x.ms * 1000) / 1000);
    }
    return { assetDurationMs: ctx.durationMs, keyframesMs: v.filter((x) => x.key).map((x) => Math.round(x.ms * 1000) / 1000), audioPacketsMs };
  } catch {
    return null;
  }
}

const PEAK_SAMPLE_RATE = 8000;

/** Cache entry name of one input at one resolution: (real path, size, mtime, pps). */
function peaksCacheName(real: string, st: fs.Stats, pps: number): string {
  return `${crypto.createHash("sha256").update(`${real}\0${st.size}\0${st.mtimeMs}\0${pps}`).digest("hex").slice(0, 32)}.peaks.json`;
}

const PEAKS_CACHE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Runs `fn` with the process cwd bound to the validated cache directory OBJECT (`<realpath(dataDir)>/media-cache`, a
 * real directory, never a link): the root is lstat'ed, entered, and its dev/ino proven to be the validated one, so
 * every relative name `fn` uses (open / temp write / rename) resolves against that inode — a later swap of the path
 * for a link, or a move of the directory, can no longer redirect a read or a write. Synchronous and main-thread
 * only (`process.chdir`); the previous cwd is always restored. Returns null when no trusted root can be bound.
 */
function withBoundPeaksCache<T>(dataDir: string, create: boolean, fn: () => T): T | null {
  if (!isMainThread) return null;
  const dir = mediaCacheDir(dataDir, { create });
  if (!dir) return null;
  let id: fs.Stats;
  try {
    id = fs.lstatSync(dir);
  } catch {
    return null;
  }
  if (id.isSymbolicLink() || !id.isDirectory()) return null;
  let prev: string;
  try {
    prev = process.cwd();
  } catch {
    prev = os.tmpdir();
  }
  try {
    peaksCacheRaceHook?.("validated");
    process.chdir(dir);
    const here = fs.statSync(".");
    if (here.dev !== id.dev || here.ino !== id.ino) return null; // swapped between validation and binding
    peaksCacheRaceHook?.("bound");
    return fn();
  } catch {
    return null;
  } finally {
    try {
      process.chdir(prev);
    } catch {
      process.chdir(os.tmpdir());
    }
  }
}

/** Reads one cache entry (relative to the BOUND cache dir) without following links: a regular, singly-linked file. */
function readPeaksCacheEntry(name: string, pps: number): { peaksPerSecond: number; values: number[] } | null {
  let fd: number;
  try {
    fd = fs.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    return null; // missing, or a symlink (ELOOP)
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > PEAKS_CACHE_MAX_BYTES) return null;
    const hit = JSON.parse(fs.readFileSync(fd, "utf8")) as { peaksPerSecond?: unknown; values?: unknown };
    if (hit.peaksPerSecond !== pps || !Array.isArray(hit.values) || !hit.values.every((v) => typeof v === "number")) return null;
    return { peaksPerSecond: pps, values: hit.values as number[] };
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Atomic publish inside the BOUND cache dir (relative names): exclusive temp file, fsync, rename over the entry. A
 * rename replaces a planted symlink itself — it never writes through it. Best effort: any failure leaves no temp
 * file behind.
 */
function writePeaksCacheEntry(name: string, out: { peaksPerSecond: number; values: number[] }): void {
  const tmp = `.${name}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(out));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, name);
  } catch {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Max-abs amplitude (0..1) per bucket from a mono 8 kHz decode; cached per (real path, size, mtime) under the
 * trusted cache root of `cacheDataDir` (see `mediaCacheDir`). An untrusted root means no cache, never a detour.
 */
export async function computePeaks(
  ffmpeg: string,
  input: string,
  opts: { peaksPerSecond?: number; inputRoots: readonly string[]; cacheDataDir?: string; durationHintMs?: number },
): Promise<{ peaksPerSecond: number; values: number[] }> {
  const pps = Math.min(200, Math.max(10, Math.round(opts.peaksPerSecond ?? 100)));
  if (!realInside(input, opts.inputRoots, true)) refuse("波形输入不在沙箱目录内");
  const real = fs.realpathSync(input);
  const name = peaksCacheName(real, fs.statSync(real), pps);
  if (opts.cacheDataDir) {
    const hit = withBoundPeaksCache(opts.cacheDataDir, true, () => readPeaksCacheEntry(name, pps));
    if (hit) return hit;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-peaks-"));
  try {
    const raw = path.join(tmpDir, "peaks.raw");
    const timeoutMs = Math.min(30 * 60_000, (opts.durationHintMs ?? 600_000) * 3 + 60_000);
    await runFfmpegJob(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", ...ffmpegInputArgs(input), "-vn", "-ac", "1", "-ar", String(PEAK_SAMPLE_RATE), "-f", "s16le", raw], {
      cwd: tmpDir,
      timeoutMs,
      inputRoots: opts.inputRoots,
      outputRoot: tmpDir,
    });
    const buf = fs.readFileSync(raw);
    const samples = Math.floor(buf.length / 2);
    const per = PEAK_SAMPLE_RATE / pps;
    const values: number[] = [];
    for (let b = 0; b * per < samples; b += 1) {
      let max = 0;
      const end = Math.min(samples, Math.floor((b + 1) * per));
      for (let i = Math.floor(b * per); i < end; i += 1) {
        const v = Math.abs(buf.readInt16LE(i * 2));
        if (v > max) max = v;
      }
      values.push(Math.round((max / 32768) * 1000) / 1000);
    }
    const out = { peaksPerSecond: pps, values };
    // re-validated and re-bound at publish time: a root swapped for a link during the decode is not written to
    if (opts.cacheDataDir) withBoundPeaksCache(opts.cacheDataDir, false, () => writePeaksCacheEntry(name, out));
    return out;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** Cached peaks only (sync, never decodes): what the AI silence macro may use inside a store transaction. */
export function readCachedPeaks(input: string, dataDir: string, peaksPerSecond = 100): { peaksPerSecond: number; values: number[] } | null {
  let name: string;
  try {
    const real = fs.realpathSync(input);
    name = peaksCacheName(real, fs.statSync(real), peaksPerSecond);
  } catch {
    return null;
  }
  return withBoundPeaksCache(dataDir, false, () => readPeaksCacheEntry(name, peaksPerSecond));
}

/** Publishes peaks for `input` into the bound cache (same key as `computePeaks`); best effort. */
export function writeCachedPeaks(input: string, dataDir: string, peaksPerSecond: number, out: { peaksPerSecond: number; values: number[] }): void {
  let name: string;
  try {
    const real = fs.realpathSync(input);
    name = peaksCacheName(real, fs.statSync(real), peaksPerSecond);
  } catch {
    return;
  }
  withBoundPeaksCache(dataDir, true, () => writePeaksCacheEntry(name, out));
}

let peaksCacheRaceHook: ((stage: "validated" | "bound") => void) | null = null;
/** Test seam: runs after the cache root was validated, and again once the operation is bound to it. */
export function setPeaksCacheRaceHookForTests(hook: ((stage: "validated" | "bound") => void) | null): void {
  peaksCacheRaceHook = hook;
}

/* ---------------- timeline render ---------------- */

export interface RenderAssetInput {
  path: string;
  kind: MediaAsset["kind"];
  hasAudio: boolean;
  hasVideo: boolean;
}

const sec = (ms: number) => (Math.max(0, ms) / 1000).toFixed(3);

function srtTime(ms: number): string {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor((t % 3_600_000) / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  const r = t % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

/** SRT body; user text is neutralised for libass (no override blocks, no hard breaks, no cue arrows). */
export function buildSrt(cues: ReadonlyArray<Pick<MediaCue, "startMs" | "endMs" | "text">>): string {
  return cues
    .map((c, i) => {
      const text = c.text
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/[{}]/g, "")
        .replace(/\\[Nnh]/g, " ")
        .replace(/\\/g, "／")
        .replace(/-->/g, "→")
        .trim();
      return `${i + 1}\n${srtTime(c.startMs)} --> ${srtTime(c.endMs)}\n${text || " "}\n`;
    })
    .join("\n");
}

/**
 * Builds the single ffmpeg argv for the EDL (the same `computeEdl` the editor previews with). User text is never part
 * of a filter: subtitles go into `subs.srt` inside the job dir and are referenced by that fixed name.
 */
export function buildTimelineRenderArgv(
  project: MediaProjectV2,
  edl: MediaEdl,
  inputs: ReadonlyMap<string, RenderAssetInput>,
  opts: { tmpDir: string; outPath: string; format: "mp4" | "mov"; subtitles: "burn" | "soft" | "none"; videoEncoder: "libx264" | "h264_videotoolbox" | "mpeg4"; subtitlesTrackId?: string },
): { argv: string[]; files: Record<string, string>; durationMs: number } {
  const { width: W, height: H } = project.timeline.settings;
  const fps = project.fps;
  const total = Math.max(1, edl.durationMs);
  const argv: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
  const inputIndex = new Map<string, number>();
  const inputOf = (assetId: string): number => {
    const known = inputIndex.get(assetId);
    if (known !== undefined) return known;
    const inp = inputs.get(assetId);
    if (!inp) throw new MediaDirectorError(`素材 ${assetId} 不可用`, 400, "ASSET_UNAVAILABLE");
    if (inp.kind === "image") argv.push("-loop", "1", "-framerate", String(fps), ...ffmpegInputArgs(inp.path, { image2: true }));
    else argv.push(...ffmpegInputArgs(inp.path));
    const idx = inputIndex.size;
    inputIndex.set(assetId, idx);
    return idx;
  };
  const graph: string[] = [];

  // video: the shared priority rule (top-most unmuted track with picture wins, lower tracks show through) — the
  // monitor previews exactly these spans
  const spans = flattenVideoSpans(edl, (id) => Boolean(inputs.get(id)?.hasVideo));
  const vParts: string[] = [];
  let cursor = 0;
  let k = 0;
  const gap = (ms: number) => {
    graph.push(`color=c=black:s=${W}x${H}:r=${fps}:d=${sec(ms)},format=yuv420p,setsar=1[g${k}]`);
    vParts.push(`[g${k}]`);
    k += 1;
  };
  for (const s of spans) {
    if (s.startMs > cursor) gap(s.startMs - cursor);
    const idx = inputOf(s.assetId);
    const srcEnd = s.srcStartMs + (s.endMs - s.startMs);
    graph.push(
      `[${idx}:v:0]trim=start=${sec(s.srcStartMs)}:end=${sec(srcEnd)},setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${fps},format=yuv420p[v${k}]`,
    );
    vParts.push(`[v${k}]`);
    k += 1;
    cursor = s.endMs;
  }
  if (cursor < total) gap(total - cursor);
  graph.push(`${vParts.join("")}concat=n=${vParts.length}:v=1:a=0[vcat]`);

  // audio: every non-muted segment whose asset has audio, delayed to its effective position and mixed
  const aParts: string[] = [];
  for (const t of edl.tracks) {
    if (t.muted) continue;
    for (const s of t.segments) {
      const inp = inputs.get(s.assetId);
      if (!inp?.hasAudio) continue;
      const idx = inputOf(s.assetId);
      const delay = Math.max(0, Math.round(s.startMs));
      graph.push(`[${idx}:a:0]atrim=start=${sec(s.srcStartMs)}:end=${sec(s.srcEndMs)},asetpts=PTS-STARTPTS,aresample=48000,volume=${s.gainDb.toFixed(2)}dB,adelay=${delay}:all=1[a${k}]`);
      aParts.push(`[a${k}]`);
      k += 1;
    }
  }
  // bounded padding: an unbounded apad after amix produces broken timestamps and never ends
  const tail = `apad=whole_dur=${sec(total)},atrim=end=${sec(total)},asetpts=N/SR/TB`;
  if (aParts.length > 0) graph.push(`${aParts.join("")}amix=inputs=${aParts.length}:normalize=0:duration=longest,${tail}[aout]`);
  else graph.push(`anullsrc=r=48000:cl=stereo,atrim=end=${sec(total)}[aout]`);

  const files: Record<string, string> = {};
  const cues = opts.subtitlesTrackId ? edl.cues.filter((c) => c.trackId === opts.subtitlesTrackId) : [];
  const subMode = cues.length > 0 ? opts.subtitles : "none";
  if (subMode !== "none") files["subs.srt"] = buildSrt(cues);
  if (subMode === "burn") graph.push(`[vcat]subtitles=subs.srt[vout]`);
  else graph.push(`[vcat]null[vout]`);

  let subInput = -1;
  if (subMode === "soft") {
    // our own generated SRT (written with the job files): fixed subtitle demuxer, file protocol only
    argv.push("-f", "srt", "-protocol_whitelist", "file", "-i", path.join(opts.tmpDir, "subs.srt"));
    subInput = inputIndex.size;
  }
  argv.push("-filter_complex", graph.join(";"), "-map", "[vout]", "-map", "[aout]");
  if (subInput >= 0) argv.push("-map", `${subInput}:s`, "-c:s", "mov_text");
  argv.push("-c:v", opts.videoEncoder);
  if (opts.videoEncoder === "libx264") argv.push("-preset", "veryfast", "-crf", "20");
  else argv.push("-b:v", "6000k");
  argv.push("-pix_fmt", "yuv420p", "-r", String(fps), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", sec(total), "-movflags", "+faststart", "-f", opts.format, opts.outPath);
  return { argv, files, durationMs: total };
}

/** ffconcat quoting: `'` → `'\''`. */
const ffconcatQuote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;

/**
 * Stream-copy export of pieces of ONE file (`planLosslessExport`): a concat list of inpoint / outpoint ranges in the
 * job dir, demuxed with `-f concat -safe 0` (the guard re-reads the list and checks every listed path), no re-encode.
 */
export function buildLosslessConcatArgv(opts: {
  input: string;
  segments: ReadonlyArray<{ srcStartMs: number; srcEndMs: number }>;
  hasAudio: boolean;
  tmpDir: string;
  outPath: string;
  format: "mp4" | "mov";
}): { argv: string[]; files: Record<string, string> } {
  const list = ["ffconcat version 1.0", ...opts.segments.flatMap((s) => [`file ${ffconcatQuote(opts.input)}`, `inpoint ${sec(s.srcStartMs)}`, `outpoint ${sec(s.srcEndMs)}`])].join("\n") + "\n";
  const argv = ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-protocol_whitelist", "file", "-i", path.join(opts.tmpDir, "list.ffconcat"), "-map", "0:v:0"];
  if (opts.hasAudio) argv.push("-map", "0:a:0?");
  argv.push("-c:v", "copy");
  if (opts.hasAudio) argv.push("-c:a", "copy");
  argv.push("-movflags", "+faststart", "-f", opts.format, opts.outPath);
  return { argv, files: { "list.ffconcat": list } };
}

export interface RenderTimelineOptions {
  ffmpegPath: string | null;
  /** cut-point probe + output check for the stream-copy path (default: the resolved ffprobe; none → always re-encode) */
  ffprobePath?: string | null;
  /** resolves an asset to a sandboxed real file (the route applies the attachment ACL before returning it) */
  resolveAsset: (asset: MediaAsset) => RenderAssetInput | null;
  title: string;
  format: "mp4" | "mov";
  subtitlesTrackId?: string;
  docId?: string;
  signal?: AbortSignal;
  /** parent for the job temp dir (default os.tmpdir()) */
  workDir?: string;
  /** "auto" (default) stream-copies when nothing needs re-encoding */
  mode?: "auto" | "reencode";
}

export interface RenderTimelineResult {
  ok: true;
  url: string;
  storedName: string;
  filename: string;
  bytes: number;
  durationMs: number;
  subtitles: "burned" | "soft" | "none";
  /** lossless = stream copy (keyframe-aligned cut points), reencode = composed + encoded */
  mode: "lossless" | "reencode";
}

/** Renders the project's EDL to an export artifact under attachments/ (provenance recorded before publishing). */
export async function renderMediaTimeline(dataDir: string, project: MediaProjectV2, opts: RenderTimelineOptions): Promise<RenderTimelineResult> {
  if (!opts.ffmpegPath) throw new MediaDirectorError("本机未检测到 FFmpeg，无法导出。请先安装：brew install ffmpeg（剪辑与预览不受影响）", 503, "FFMPEG_MISSING");
  const edl = computeEdl(project);
  if (edl.durationMs <= 0) throw new MediaDirectorError("时间轴为空，没有可导出的内容", 400, "EMPTY_TIMELINE");
  const attachmentsDir = trustedAttachmentsDir(dataDir);
  if (!attachmentsDir) throw new MediaDirectorError("附件目录不可信（不是数据目录下的真实目录）", 500, "ATTACHMENTS_DIR_UNTRUSTED");
  const caps = probeFfmpegCapabilities();
  const inputs = new Map<string, RenderAssetInput>();
  for (const a of project.timeline.assets) {
    if (!edl.tracks.some((t) => t.segments.some((s) => s.assetId === a.id))) continue;
    const r = opts.resolveAsset(a);
    if (!r) throw new MediaDirectorError(`素材「${a.name || a.id}」不可读取或已不存在`, 403, "ASSET_UNAVAILABLE");
    inputs.set(a.id, r);
  }
  const hasCues = Boolean(opts.subtitlesTrackId && edl.cues.some((c) => c.trackId === opts.subtitlesTrackId));
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(opts.workDir ?? os.tmpdir(), "3pace-media-render-"));
  try {
    const outPath = path.join(tmpDir, `out.${opts.format}`);
    const job = (argv: string[], durationMs: number) =>
      runFfmpegJob(opts.ffmpegPath!, argv, { cwd: tmpDir, timeoutMs: Math.min(30 * 60_000, durationMs * 3 + 60_000), signal: opts.signal, inputRoots: [attachmentsDir, tmpDir], outputRoot: tmpDir });
    const write = (files: Record<string, string>) => {
      for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(tmpDir, name), body, { encoding: "utf8", flag: "w" });
    };
    let mode: RenderTimelineResult["mode"] = "reencode";
    let subtitles: RenderTimelineResult["subtitles"] = "none";
    let durationMs = edl.durationMs;
    const plan = opts.mode === "reencode" ? null : planLosslessExport(project, edl, { subtitles: hasCues });
    const planInput = plan ? inputs.get(plan.assetId) : undefined;
    const ffprobe = opts.ffprobePath === undefined ? resolveFfprobeBinary() : opts.ffprobePath;
    const planAsset = plan ? project.timeline.assets.find((a) => a.id === plan.assetId) : undefined;
    // stream copy only when every cut is exact (key frame + audio packet boundary) — else re-encode
    const exact =
      plan && planInput && ffprobe && planAsset
        ? await probeCutBoundaries(ffprobe, planInput.path, { inputRoots: [attachmentsDir, tmpDir], durationMs: planAsset.durationMs, hasAudio: planInput.hasAudio }).then((b) => Boolean(b && losslessCutsExact(plan, b)))
        : false;
    if (plan && planInput && ffprobe && exact) {
      const built = buildLosslessConcatArgv({ input: planInput.path, segments: plan.segments, hasAudio: planInput.hasAudio, tmpDir, outPath, format: opts.format });
      write(built.files);
      try {
        await job(built.argv, plan.durationMs);
        // trust the copy only if the real output is as long as the project says (± one frame-ish)
        const real = await probeMediaFile(ffprobe, outPath, { inputRoots: [tmpDir] }).catch(() => null);
        if (real && Math.abs(real.durationMs - plan.durationMs) <= 50) mode = "lossless";
        else fs.rmSync(outPath, { force: true });
      } catch (err) {
        // codec / container combinations that cannot be stream-copied fall back to the composed render
        if (err instanceof MediaDirectorError && (err.code === "FFMPEG_ARGV_REFUSED" || err.code === "ABORTED")) throw err;
        fs.rmSync(outPath, { force: true });
      }
    }
    if (mode === "reencode") {
      const encoder = caps.softwareEncoder ?? caps.hardwareEncoder ?? (caps.mpeg4Available ? "mpeg4" : null);
      if (!encoder) throw new MediaDirectorError("FFmpeg 缺少可用的 H.264 / MPEG-4 编码器", 503, "FFMPEG_NO_ENCODER");
      const built = buildTimelineRenderArgv(project, edl, inputs, {
        tmpDir,
        outPath,
        format: opts.format,
        subtitles: caps.subtitlesAvailable ? "burn" : "soft",
        videoEncoder: encoder,
        subtitlesTrackId: opts.subtitlesTrackId,
      });
      write(built.files);
      await job(built.argv, built.durationMs);
      durationMs = built.durationMs;
      subtitles = built.files["subs.srt"] ? (caps.subtitlesAvailable ? "burned" : "soft") : "none";
    }
    const pub = publishRenderArtifact(dataDir, attachmentsDir, outPath, `${sanitizeVideoTitle(opts.title) || "media"}.${opts.format}`, opts.docId ?? null);
    return {
      ok: true,
      url: `/api/attachments/${encodeURIComponent(pub.attId)}/${encodeURIComponent(pub.baseName)}`,
      storedName: pub.storedName,
      filename: pub.baseName,
      bytes: pub.bytes,
      durationMs,
      subtitles,
      mode,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/* ---------------- transcription ---------------- */

let wordSeq = 0;
const wordId = () => `w_${Date.now().toString(36)}${(wordSeq++).toString(36)}`;

/** whisper.cpp `-oj` output (use `-ml 1` for word-level entries). */
export function parseWhisperCliJson(json: unknown): MediaWord[] {
  const items = (json as { transcription?: Array<{ offsets?: { from?: number; to?: number }; text?: string }> })?.transcription ?? [];
  const out: MediaWord[] = [];
  for (const it of items) {
    const text = (it.text ?? "").trim();
    const s = Number(it.offsets?.from);
    const e = Number(it.offsets?.to);
    if (!text || !Number.isFinite(s) || !Number.isFinite(e) || e < s) continue;
    out.push({ id: wordId(), text: text.slice(0, 100), startMs: Math.round(s), endMs: Math.round(e) });
  }
  return out;
}

/** faster-whisper `word_timestamps=True` dump: `{ segments: [{ words: [{ start, end, word }] }] }` (seconds). */
export function parseFasterWhisperJson(json: unknown): MediaWord[] {
  const segs = (json as { segments?: Array<{ words?: Array<{ start?: number; end?: number; word?: string }> }> })?.segments ?? [];
  const out: MediaWord[] = [];
  for (const seg of segs) {
    for (const w of seg.words ?? []) {
      const text = (w.word ?? "").trim();
      const s = Number(w.start);
      const e = Number(w.end);
      if (!text || !Number.isFinite(s) || !Number.isFinite(e) || e < s) continue;
      out.push({ id: wordId(), text: text.slice(0, 100), startMs: Math.round(s * 1000), endMs: Math.round(e * 1000) });
    }
  }
  return out;
}

/**
 * Text-only engines: split into CJK characters / latin words (trailing punctuation stays attached) and spread them
 * evenly over the duration, weighted by length. The caller marks the transcript `precision: "segment"`.
 */
export function wordsFromPlainText(text: string, durationMs: number): MediaWord[] {
  const tokens = text.match(/[A-Za-z0-9'’-]+[.,!?;:，。！？；：、…]*|[㐀-鿿豈-﫿぀-ヿ가-힯][，。！？；：、…]*|[^\s]/g) ?? [];
  const clean = tokens.filter((t) => /[\p{L}\p{N}]/u.test(t));
  const weights = clean.map((t) => Math.max(1, t.replace(/[^\p{L}\p{N}]/gu, "").length));
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const out: MediaWord[] = [];
  let acc = 0;
  clean.forEach((t, i) => {
    const startMs = Math.round((acc / totalW) * durationMs);
    acc += weights[i]!;
    const endMs = Math.round((acc / totalW) * durationMs);
    out.push({ id: wordId(), text: t.slice(0, 100), startMs, endMs });
  });
  return out;
}

export type MediaTranscribeEngine = (wavPath: string, language: string | undefined, durationMs: number) => Promise<{ engine: string; precision: "word" | "segment"; words: MediaWord[] }>;

/** What the engine chain needs to know about the local voice runtime (subset of `VoiceStatus`). */
export interface TranscribeRuntimeStatus {
  ready: boolean;
  engine: string;
  pythonPath?: string;
  pythonModule?: string;
  cliPath?: string;
}

/**
 * faster-whisper with `word_timestamps=True`: the segments + words are dumped as JSON to `outJson` (argv:
 * `-c <script> <wav> <outJson> <lang>`), then parsed by `parseFasterWhisperJson`.
 */
const FASTER_WHISPER_WORDS_SCRIPT = [
  "import json, sys",
  "from faster_whisper import WhisperModel",
  "audio_path, out_path = sys.argv[1], sys.argv[2]",
  "lang = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None",
  "model = WhisperModel('base', device='auto', compute_type='int8')",
  "segments, _ = model.transcribe(audio_path, language=lang, vad_filter=True, word_timestamps=True)",
  "out = {'segments': [{'start': s.start, 'end': s.end, 'text': s.text, 'words': [{'start': w.start, 'end': w.end, 'word': w.word} for w in (s.words or [])]} for s in segments]}",
  "with open(out_path, 'w', encoding='utf-8') as f: json.dump(out, f, ensure_ascii=False)",
].join("\n");

async function transcribeWithFasterWhisperWords(
  pythonPath: string,
  wavPath: string,
  language: string | undefined,
  durationMs: number,
): Promise<{ engine: string; precision: "word" | "segment"; words: MediaWord[] }> {
  const outJson = path.join(path.dirname(wavPath), "faster-whisper-words.json");
  let dump: unknown;
  try {
    await execFileAsync(pythonPath, ["-c", FASTER_WHISPER_WORDS_SCRIPT, wavPath, outJson, language ?? ""], {
      timeout: Math.min(30 * 60_000, durationMs * 3 + 60_000),
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    dump = JSON.parse(fs.readFileSync(outJson, "utf8"));
  } catch (err) {
    const detail = String((err as { stderr?: unknown }).stderr ?? (err as Error).message ?? err).slice(0, 240);
    throw new MediaDirectorError(`faster-whisper 转写失败：${detail}`, 502, "TRANSCRIBE_FAILED");
  }
  const words = parseFasterWhisperJson(dump);
  if (words.length) return { engine: "faster-whisper", precision: "word", words };
  // graceful degradation ONLY when the run produced no word timestamps: each segment's text is spread inside its
  // own time range (segment precision)
  const segs = (dump as { segments?: Array<{ start?: number; end?: number; text?: string }> })?.segments ?? [];
  const spread: MediaWord[] = [];
  for (const seg of segs) {
    const s = Math.max(0, Math.round(Number(seg.start) * 1000));
    const e = Math.round(Number(seg.end) * 1000);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || !seg.text?.trim()) continue;
    for (const w of wordsFromPlainText(seg.text, e - s)) spread.push({ ...w, startMs: w.startMs + s, endMs: w.endMs + s });
  }
  return { engine: "faster-whisper", precision: "segment", words: spread };
}

/**
 * Engine chain for a runtime: faster-whisper (system or bundled) with word timestamps, whisper.cpp with word JSON,
 * else the voice runtime's plain text (segment precision).
 */
export function buildTranscribeEngine(status: () => TranscribeRuntimeStatus | Promise<TranscribeRuntimeStatus>): MediaTranscribeEngine {
  return async (wavPath, language, durationMs) => {
    const st = await status();
    if (st.pythonPath && st.pythonModule === "faster_whisper") return transcribeWithFasterWhisperWords(st.pythonPath, wavPath, language, durationMs);
    if (st.engine === "whisper-cli" && st.cliPath) {
      const outBase = path.join(path.dirname(wavPath), "words");
      const args = ["-f", wavPath, "-oj", "-ml", "1", "-of", outBase];
      if (language) args.push("-l", language);
      await execFileAsync(st.cliPath, args, { timeout: Math.min(30 * 60_000, durationMs * 3 + 60_000), maxBuffer: 8 * 1024 * 1024, windowsHide: true });
      const words = parseWhisperCliJson(JSON.parse(fs.readFileSync(`${outBase}.json`, "utf8")));
      return { engine: "whisper-cli", precision: "word", words };
    }
    if (!st.ready) throw new MediaDirectorError("未检测到可用的语音转写引擎（Whisper / 系统语音识别）", 503, "TRANSCRIBE_UNAVAILABLE");
    const { transcribeAudio } = await import("./voice.ts");
    const res = await transcribeAudio({ audioBuffer: fs.readFileSync(wavPath), mimeType: "audio/wav", language });
    if (!res.ok) throw new MediaDirectorError(res.error || "语音转写失败", 502, "TRANSCRIBE_FAILED");
    return { engine: res.engine, precision: "segment", words: wordsFromPlainText(res.text, durationMs) };
  };
}

/** Production engine: the local voice runtime as detected right now. */
export const defaultTranscribeEngine: MediaTranscribeEngine = buildTranscribeEngine(async () => (await import("./voice.ts")).getVoiceStatus());

/** Extracts 16 kHz mono wav (sandboxed ffmpeg job) and transcribes it. */
export async function transcribeMediaFile(
  input: string,
  opts: { ffmpegPath: string | null; inputRoots: readonly string[]; durationMs: number; language?: string; engine?: MediaTranscribeEngine },
): Promise<{ engine: string; precision: "word" | "segment"; words: MediaWord[] }> {
  if (!opts.ffmpegPath) throw new MediaDirectorError("本机未检测到 FFmpeg，无法抽取音轨转写", 503, "FFMPEG_MISSING");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-asr-"));
  try {
    const wav = path.join(tmpDir, "audio.wav");
    await runFfmpegJob(opts.ffmpegPath, ["-y", "-hide_banner", "-loglevel", "error", ...ffmpegInputArgs(input), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", wav], {
      cwd: tmpDir,
      timeoutMs: Math.min(30 * 60_000, opts.durationMs * 2 + 60_000),
      inputRoots: opts.inputRoots,
      outputRoot: tmpDir,
    });
    const out = await (opts.engine ?? defaultTranscribeEngine)(wav, opts.language, opts.durationMs);
    return { ...out, words: out.words.slice(0, 200_000) };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * Real file behind a media asset `src` (attachment URL path only): `<attId>/<name>` through the canonical
 * attachment-id resolver, `<storedName>` as a direct child of attachments/. Symlinks are resolved and must stay
 * inside attachments/. Authorization is the caller's job (routes: attachment ACL + doc access).
 */
export function resolveMediaAssetPath(dataDir: string, src: string): string | null {
  const ref = parseAttachmentSrc(src);
  if (!ref) return null;
  // the attachments root itself must be the real child of the real dataDir (not a link to elsewhere)
  const attDir = trustedAttachmentsDir(dataDir);
  if (!attDir) return null;
  if (ref.attId) return resolveAttachmentFileOnDisk(dataDir, ref.attId)?.realPath ?? null;
  if (ref.name.startsWith(".") || ref.name === "peer-cache") return null;
  return realFileInside(attDir, path.join(attDir, ref.name));
}

/**
 * Trusted waveform cache root: `<realpath(dataDir)>/media-cache`, a real directory (never a symlink, never anything
 * else). `create` makes it (0700) when missing. null = no usable cache (callers then decode without caching).
 */
export function mediaCacheDir(dataDir: string, opts: { create?: boolean } = {}): string | null {
  let realData: string;
  try {
    realData = fs.realpathSync(dataDir);
  } catch {
    return null;
  }
  const dir = path.join(realData, "media-cache");
  const usable = (): boolean | null => {
    try {
      const st = fs.lstatSync(dir);
      return !st.isSymbolicLink() && st.isDirectory();
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : false;
    }
  };
  const state = usable();
  if (state === true) return dir;
  if (state === false || !opts.create) return null;
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") return null;
  }
  return usable() === true ? dir : null;
}

/* ------------------------------------------------------------------ */
/* injectable engines (tests / alternative providers)                  */
/* ------------------------------------------------------------------ */

export type MediaSynthesizeEngine = (text: string, opts: { voice?: string }) => Promise<{ audioBuffer: Buffer; mimeType: string; ext?: string }>;

export interface MediaRuntimeSeams {
  transcribe?: MediaTranscribeEngine;
  synthesize?: MediaSynthesizeEngine;
}

let runtimeSeams: MediaRuntimeSeams = {};

/** Test seam: replaces the ASR / TTS engines (never the sandbox, ACL or ffmpeg checks). */
export function setMediaRuntimeSeamsForTests(seams: MediaRuntimeSeams): void {
  runtimeSeams = { ...seams };
}

export function mediaTranscribeEngine(): MediaTranscribeEngine {
  return runtimeSeams.transcribe ?? defaultTranscribeEngine;
}

export function mediaSynthesizeEngine(): MediaSynthesizeEngine {
  return (
    runtimeSeams.synthesize ??
    (async (text, opts) => {
      const { synthesizeEdgeTts } = await import("./tts-edge.ts");
      const out = await synthesizeEdgeTts(text, opts.voice ? { voice: opts.voice } : undefined);
      return { audioBuffer: out.audioBuffer, mimeType: out.mimeType };
    })
  );
}

const AUDIO_EXT_BY_MIME: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
};

export function audioExtForMime(mime: string, fallback?: string): string {
  if (fallback && /^\.[a-z0-9]{2,5}$/.test(fallback)) return fallback;
  return AUDIO_EXT_BY_MIME[mime.split(";")[0]!.trim().toLowerCase()] ?? ".mp3";
}
