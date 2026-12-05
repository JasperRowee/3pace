import { execFile, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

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
}

export interface RenderStoryboardPayload {
  title?: string;
  width?: number;
  height?: number;
  fps?: number;
  scenes: StoryboardSceneInput[];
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
}

export class MediaDirectorError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "MediaDirectorError";
    this.statusCode = statusCode;
  }
}

interface CachedFfmpegProbe {
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  hardwareEncoder: "h264_videotoolbox" | null;
  softwareEncoder: "libx264" | null;
  mpeg4Available: boolean;
  drawtextAvailable: boolean;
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

  cachedFfmpegProbe = {
    ffmpegAvailable: true,
    ffmpegPath,
    hardwareEncoder,
    softwareEncoder,
    mpeg4Available,
    drawtextAvailable,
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
const FFMPEG_TIMEOUT_MS = 120_000;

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

function escapeDrawtextValue(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/%/g, "\\%")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 100);
}

function decodeRasterImage(
  dataDir: string,
  scene: StoryboardSceneInput,
): { buffer: Buffer; ext: ".png" | ".jpg" | ".webp" } | null {
  let rawSource = typeof scene.imageBase64 === "string" ? scene.imageBase64.trim() : "";

  // Also accept data: URI passed via imageUrl, or local attachment path under <dataDir>/attachments/
  if (!rawSource && typeof scene.imageUrl === "string" && scene.imageUrl.trim()) {
    const urlStr = scene.imageUrl.trim();
    if (urlStr.startsWith("data:")) {
      rawSource = urlStr;
    } else if (urlStr.startsWith("/api/attachments/")) {
      const rest = decodeURIComponent(urlStr.slice("/api/attachments/".length));
      const base = path.basename(rest);
      const attDir = path.resolve(dataDir, "attachments");
      const candidate = path.resolve(attDir, base);
      if (candidate.startsWith(attDir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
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

interface EncoderCandidate {
  name: string;
  args: string[];
}

function buildEncoderCandidates(caps: MediaDirectorCapabilities): EncoderCandidate[] {
  const list: EncoderCandidate[] = [];
  if (caps.hardwareEncoder === "h264_videotoolbox") {
    list.push({
      name: "h264_videotoolbox",
      args: ["-c:v", "h264_videotoolbox", "-b:v", "3500k"],
    });
  }
  if (caps.softwareEncoder === "libx264") {
    list.push({
      name: "libx264",
      args: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"],
    });
  }
  if (caps.mpeg4Available || list.length === 0) {
    list.push({
      name: "mpeg4",
      args: ["-c:v", "mpeg4", "-q:v", "5"],
    });
  }
  return list;
}

async function runFfmpeg(ffmpegPath: string, args: string[]): Promise<void> {
  await execFileAsync(ffmpegPath, ["-hide_banner", "-loglevel", "error", ...args], {
    timeout: FFMPEG_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
}

function buildSceneEncodeArgs(params: {
  rasterPath: string | null;
  bgColor: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  encoder: EncoderCandidate;
  clipPath: string;
  drawtextFilter: string | null;
}): string[] {
  const { rasterPath, bgColor, width, height, fps, durationSec, encoder, clipPath, drawtextFilter } = params;

  if (rasterPath) {
    const baseVf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${bgColor},setsar=1`;
    const vf = drawtextFilter ? `${baseVf},${drawtextFilter}` : baseVf;
    return [
      "-y",
      "-loop",
      "1",
      "-framerate",
      String(fps),
      "-i",
      rasterPath,
      "-t",
      String(durationSec),
      "-vf",
      vf,
      ...encoder.args,
      "-r",
      String(fps),
      "-pix_fmt",
      "yuv420p",
      "-an",
      clipPath,
    ];
  }

  const args = [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${bgColor}:s=${width}x${height}:d=${durationSec}:r=${fps}`,
  ];
  if (drawtextFilter) {
    args.push("-vf", drawtextFilter);
  }
  args.push(...encoder.args, "-r", String(fps), "-pix_fmt", "yuv420p", "-an", clipPath);
  return args;
}

function buildOptionalDrawtextFilter(scene: StoryboardSceneInput, caps: MediaDirectorCapabilities): string | null {
  if (!caps.drawtextAvailable) return null;
  const parts: string[] = [];
  const title = typeof scene.title === "string" ? escapeDrawtextValue(scene.title) : "";
  const subtitle = typeof scene.subtitle === "string" ? escapeDrawtextValue(scene.subtitle) : "";
  if (title) {
    parts.push(
      `drawtext=text='${title}':fontcolor=white:fontsize=36:x=(w-text_w)/2:y=(h-text_h)/2-24:box=1:boxcolor=black@0.45:boxborderw=12`,
    );
  }
  if (subtitle) {
    parts.push(
      `drawtext=text='${subtitle}':fontcolor=0xE2E8F0:fontsize=22:x=(w-text_w)/2:y=(h-text_h)/2+30:box=1:boxcolor=black@0.4:boxborderw=8`,
    );
  }
  return parts.length > 0 ? parts.join(",") : null;
}

export async function renderStoryboardToMp4(
  dataDir: string,
  payload: RenderStoryboardPayload,
): Promise<RenderStoryboardResult> {
  if (!payload || !Array.isArray(payload.scenes) || payload.scenes.length < 1) {
    throw new MediaDirectorError("scenes must be a non-empty array (1..30 scenes)", 400);
  }
  if (payload.scenes.length > MAX_SCENES) {
    throw new MediaDirectorError(`scenes exceeds maximum limit of ${MAX_SCENES}`, 400);
  }

  const caps = detectMediaCapabilities();
  if (!caps.ffmpegAvailable || !caps.ffmpegPath) {
    throw new MediaDirectorError("FFmpeg binary not found on this machine", 503);
  }
  const ffmpegPath = caps.ffmpegPath;

  const width = clampEvenInt(payload.width, 1280, 160, 3840);
  const height = clampEvenInt(payload.height, 720, 160, 2160);
  const fps = clampFps(payload.fps, 24);
  const encoders = buildEncoderCandidates(caps);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-render-"));
  try {
    let activeEncoderIdx = 0;
    const clipPaths: string[] = [];
    let totalDuration = 0;

    for (let i = 0; i < payload.scenes.length; i += 1) {
      const scene = payload.scenes[i] ?? {};
      const durationSec = clampDuration(scene.durationSec, 3);
      totalDuration += durationSec;
      const bgColor = normalizeHexColor(scene.bgColor);
      const clipPath = path.join(tmpDir, `clip_${i}.mp4`);

      let rasterPath: string | null = null;
      const decoded = decodeRasterImage(dataDir, scene);
      if (decoded) {
        rasterPath = path.join(tmpDir, `scene_${i}${decoded.ext}`);
        fs.writeFileSync(rasterPath, decoded.buffer);
      }

      const drawtextFilter = buildOptionalDrawtextFilter(scene, caps);

      let rendered = false;
      let lastErr: unknown = null;

      for (let eIdx = activeEncoderIdx; eIdx < encoders.length; eIdx += 1) {
        const enc = encoders[eIdx]!;
        const args = buildSceneEncodeArgs({
          rasterPath,
          bgColor,
          width,
          height,
          fps,
          durationSec,
          encoder: enc,
          clipPath,
          drawtextFilter,
        });
        try {
          await runFfmpeg(ffmpegPath, args);
          activeEncoderIdx = eIdx;
          rendered = true;
          break;
        } catch (err) {
          lastErr = err;
          // If drawtext caused failure (e.g., missing default font), retry same encoder without drawtext
          if (drawtextFilter) {
            try {
              const noTextArgs = buildSceneEncodeArgs({
                rasterPath,
                bgColor,
                width,
                height,
                fps,
                durationSec,
                encoder: enc,
                clipPath,
                drawtextFilter: null,
              });
              await runFfmpeg(ffmpegPath, noTextArgs);
              activeEncoderIdx = eIdx;
              rendered = true;
              break;
            } catch (errNoText) {
              lastErr = errNoText;
            }
          }
        }
      }

      if (!rendered) {
        const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
        throw new MediaDirectorError(`Failed to encode storyboard scene ${i + 1}: ${msg}`, 500);
      }

      clipPaths.push(clipPath);
    }

    // Write FFmpeg concat demuxer manifest
    const listPath = path.join(tmpDir, "list.txt");
    const listContent = clipPaths
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join("\n");
    fs.writeFileSync(listPath, `${listContent}\n`, "utf8");

    const attDir = path.join(dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    const safeTitle = sanitizeVideoTitle(payload.title);
    const stamp = Date.now();
    let filename = `${safeTitle}-${stamp}.mp4`;
    let outputPath = path.join(attDir, filename);
    if (fs.existsSync(outputPath)) {
      filename = `${safeTitle}-${stamp}-${crypto.randomBytes(3).toString("hex")}.mp4`;
      outputPath = path.join(attDir, filename);
    }

    // Concatenate all scene clips into final MP4 with yuv420p + faststart.
    // Re-encode with the working encoder (falling back down the encoder chain if needed)
    // so mixed encoder fallback or PTS transitions never break playback.
    let finalEncoder = encoders[activeEncoderIdx]!.name;
    let concated = false;
    let concatErr: unknown = null;

    for (let eIdx = activeEncoderIdx; eIdx < encoders.length; eIdx += 1) {
      const enc = encoders[eIdx]!;
      try {
        await runFfmpeg(ffmpegPath, [
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listPath,
          ...enc.args,
          "-r",
          String(fps),
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          "-an",
          outputPath,
        ]);
        finalEncoder = enc.name;
        concated = true;
        break;
      } catch (err) {
        concatErr = err;
      }
    }

    if (!concated || !fs.existsSync(outputPath)) {
      const msg = concatErr instanceof Error ? concatErr.message : String(concatErr);
      throw new MediaDirectorError(`Failed to concatenate storyboard clips: ${msg}`, 500);
    }

    const stat = fs.statSync(outputPath);
    if (stat.size <= 0) {
      throw new MediaDirectorError("Rendered MP4 file is empty", 500);
    }

    return {
      ok: true,
      filename,
      url: `/api/attachments/${encodeURIComponent(filename)}`,
      bytes: stat.size,
      durationSec: Number(totalDuration.toFixed(3)),
      encoder: finalEncoder,
      sceneCount: payload.scenes.length,
      width,
      height,
      fps,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
