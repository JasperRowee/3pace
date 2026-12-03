import fs from "node:fs";
import path from "node:path";
import {
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type CapabilityModuleId,
  type EngineAccountStatus,
  type Group,
  type ModelBenchmarkEntry,
  type ModelDomainPreferences,
  type ModelTierId,
  type ModelTierRoutingConfig,
  type ModelTierSlot,
  type ModuleRoutingRule,
  type ScoreboardDomainId,
  type TierRoutingDomainId,
  detectModelFamily,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { createDefaultModuleRouting } from "../seed-studio.ts";
import {
  formatModelDisplayName,
  getEngineStatuses,
  loadStoredEngines,
  saveAaApiKey,
} from "./engines.ts";

export const AA_INDEX_VERSION = "v5.0.2";

export const SUPPORTED_VENDORS = new Set<string>(["OpenAI", "Anthropic", "Google"]);

export function isSupportedVendor(vendor?: string | null): boolean {
  return typeof vendor === "string" && SUPPORTED_VENDORS.has(vendor.trim());
}

export interface ParsedAaLeaderboardRow {
  model: string;
  aaSlug: string;
  displayName: string;
  effortTier?: string | null;
  vendor: string;
  engine: AiEngineId;
  aaIntelligence: number | null;
  aaCoding?: number | null;
  aaReasoning?: number | null;
  aaSpeedTps?: number | null;
  pricePer1MUsd?: number | null;
  aaCostToRunUsd: number | null;
  aaTimeMin: number | null;
  aaTtftSec: number | null;
  contextWindow: string | null;
}

/**
 * Published Artificial Analysis Intelligence Index v5.0.2 leaderboard snapshot.
 * Strictly real published metrics on AA's v5.0.2 scale — zero fabricated 90+ scores.
 */
export const REAL_AA_V5_SEED: readonly ParsedAaLeaderboardRow[] = [
  {
    model: "claude-fable-5-2",
    aaSlug: "claude-fable-5-2",
    displayName: "Claude Fable 5.2 (Max)",
    effortTier: "Max",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 65,
    aaCostToRunUsd: 26.54,
    aaTimeMin: 41.6,
    aaTtftSec: 209.68,
    contextWindow: "1M",
  },
  {
    model: "gpt-6.2-astra",
    aaSlug: "gpt-6-2-astra",
    displayName: "GPT-6.2 Astra (Max)",
    effortTier: "Max",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 62,
    aaCostToRunUsd: 4.0,
    aaTimeMin: 17.2,
    aaTtftSec: 195.19,
    contextWindow: "1M",
  },
  {
    model: "gemini-4-neon",
    aaSlug: "gemini-4-neon",
    displayName: "Gemini 4 Neon (Xhigh)",
    effortTier: "Xhigh",
    vendor: "Google",
    engine: "gemini",
    aaIntelligence: 62,
    aaCostToRunUsd: 6.44,
    aaTimeMin: 23.4,
    aaTtftSec: 65.39,
    contextWindow: "1M",
  },
  {
    model: "gpt-6.2-astra",
    aaSlug: "gpt-6-2-astra-high",
    displayName: "GPT-6.2 Astra (High)",
    effortTier: "High",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 60,
    aaCostToRunUsd: 2.45,
    aaTimeMin: 11.8,
    aaTtftSec: 112.4,
    contextWindow: "1M",
  },
  {
    model: "gemini-4-carbon",
    aaSlug: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon (High)",
    effortTier: "High",
    vendor: "Google",
    engine: "gemini",
    aaIntelligence: 60,
    aaCostToRunUsd: 7.76,
    aaTimeMin: 35.6,
    aaTtftSec: 80.13,
    contextWindow: "1M",
  },
  {
    model: "claude-opus-5-5",
    aaSlug: "claude-opus-5-5",
    displayName: "Claude Opus 5.5 (Max)",
    effortTier: "Max",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 59,
    aaCostToRunUsd: 10.04,
    aaTimeMin: 25.1,
    aaTtftSec: 338.16,
    contextWindow: "1M",
  },
  {
    model: "gemini-4-neon",
    aaSlug: "gemini-4-neon-high",
    displayName: "Gemini 4 Neon (High)",
    effortTier: "High",
    vendor: "Google",
    engine: "gemini",
    aaIntelligence: 59,
    aaCostToRunUsd: 3.85,
    aaTimeMin: 15.1,
    aaTtftSec: 39.8,
    contextWindow: "1M",
  },
  {
    model: "gpt-6.2-sol",
    aaSlug: "gpt-6-2-sol",
    displayName: "GPT-6.2 Sol (Max)",
    effortTier: "Max",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 57,
    aaCostToRunUsd: 1.01,
    aaTimeMin: 10.4,
    aaTtftSec: 103.13,
    contextWindow: "1M",
  },
  {
    model: "claude-opus-5-5",
    aaSlug: "claude-opus-5-5-high",
    displayName: "Claude Opus 5.5 (High)",
    effortTier: "High",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 57,
    aaCostToRunUsd: 6.18,
    aaTimeMin: 16.4,
    aaTtftSec: 184.2,
    contextWindow: "1M",
  },
  {
    model: "gpt-6.2-astra",
    aaSlug: "gpt-6-2-astra-medium",
    displayName: "GPT-6.2 Astra (Medium)",
    effortTier: "Medium",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 56,
    aaCostToRunUsd: 1.32,
    aaTimeMin: 7.4,
    aaTtftSec: 58.6,
    contextWindow: "1M",
  },
  {
    model: "claude-sonnet-5-5",
    aaSlug: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5 (Max)",
    effortTier: "Max",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 55,
    aaCostToRunUsd: 10.02,
    aaTimeMin: 31.2,
    aaTtftSec: 255.74,
    contextWindow: "1M",
  },
  {
    model: "gemini-4-neon",
    aaSlug: "gemini-4-neon-medium",
    displayName: "Gemini 4 Neon (Medium)",
    effortTier: "Medium",
    vendor: "Google",
    engine: "gemini",
    aaIntelligence: 55,
    aaCostToRunUsd: 2.04,
    aaTimeMin: 9.3,
    aaTtftSec: 22.4,
    contextWindow: "1M",
  },
  {
    model: "gpt-6.2-sol",
    aaSlug: "gpt-6-2-sol-high",
    displayName: "GPT-6.2 Sol (High)",
    effortTier: "High",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 55,
    aaCostToRunUsd: 0.68,
    aaTimeMin: 7.1,
    aaTtftSec: 64.2,
    contextWindow: "1M",
  },
  {
    model: "gemini-4-hydrogen",
    aaSlug: "gemini-4-hydrogen",
    displayName: "Gemini 4 Hydrogen (Xhigh)",
    effortTier: "Xhigh",
    vendor: "Google",
    engine: "gemini",
    aaIntelligence: 54,
    aaCostToRunUsd: 3.16,
    aaTimeMin: 15.9,
    aaTtftSec: 45.56,
    contextWindow: "1M",
  },
  {
    model: "claude-opus-5-5",
    aaSlug: "claude-opus-5-5-medium",
    displayName: "Claude Opus 5.5 (Medium)",
    effortTier: "Medium",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 53,
    aaCostToRunUsd: 3.42,
    aaTimeMin: 10.2,
    aaTtftSec: 92.5,
    contextWindow: "1M",
  },
  {
    model: "gpt-6.1-terra",
    aaSlug: "gpt-6-1-terra",
    displayName: "GPT-6.1 Terra (Max)",
    effortTier: "Max",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 51,
    aaCostToRunUsd: 0.96,
    aaTimeMin: 15.6,
    aaTtftSec: 191.99,
    contextWindow: "1M",
  },
  {
    model: "gpt-6.2-sol",
    aaSlug: "gpt-6-2-sol-medium",
    displayName: "GPT-6.2 Sol (Medium)",
    effortTier: "Medium",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 51,
    aaCostToRunUsd: 0.39,
    aaTimeMin: 4.5,
    aaTtftSec: 31.8,
    contextWindow: "1M",
  },
  {
    model: "gemini-4-argon",
    aaSlug: "gemini-4-argon",
    displayName: "Gemini 4 Argon (High)",
    effortTier: "High",
    vendor: "Google",
    engine: "gemini",
    aaIntelligence: 51,
    aaCostToRunUsd: 7.06,
    aaTimeMin: 24.5,
    aaTtftSec: 33.73,
    contextWindow: "1M",
  },
  {
    model: "claude-haiku-5-5",
    aaSlug: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5 (Max)",
    effortTier: "Max",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 37,
    aaCostToRunUsd: 0.41,
    aaTimeMin: 15.0,
    aaTtftSec: 190.53,
    contextWindow: "1M",
  },
  {
    model: "gpt-6-luna",
    aaSlug: "gpt-6-luna",
    displayName: "GPT-6 Luna (Max)",
    effortTier: "Max",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 28,
    aaCostToRunUsd: 0.15,
    aaTimeMin: 8.8,
    aaTtftSec: 56.81,
    contextWindow: "1M",
  },
];

function normalizeModelKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_.-]+/g, "");
}

export function normalizeModelStem(raw: string): string {
  let s = raw
    .trim()
    .toLowerCase()
    .replace(/,\s*default\s*fallback/gi, "")
    .replace(/\((?:max|xhigh|high|medium|low|minimal|thinking|adaptive|reasoning)\)/gi, "")
    .trim();
  // Strip trailing reasoning/effort tier unless part of Qwen4 Max / MiniMax
  if (!/\bqwen\d*[-_\s]*max$/i.test(s) && !/minimax$/i.test(s)) {
    s = s.replace(/[-_\s]+(?:max|xhigh|high|medium|low|minimal|thinking|adaptive)$/i, "");
  }
  return s.replace(/[\s_.-]+/g, "");
}

export function hasLegacyFakeAaScores(models?: readonly ModelBenchmarkEntry[] | null): boolean {
  if (!Array.isArray(models) || models.length === 0) return true;
  return models.some(
    (m) =>
      (typeof m.aaIntelligence === "number" && m.aaIntelligence >= 90) ||
      !isSupportedVendor(m.vendor ?? inferVendorAndEngine(m.aaSlug ?? m.model, m.displayName).vendor),
  );
}

export function inferVendorAndEngine(
  slug: string,
  displayName: string,
  explicitCreator?: string | null,
): { vendor: string; engine: AiEngineId } {
  const creator = (explicitCreator ?? "").trim();
  const blob = `${slug} ${displayName} ${creator}`.toLowerCase();

  if (/(claude|fable|opus|sonnet|haiku|anthropic)/.test(blob)) {
    return { vendor: "Anthropic", engine: "claude" };
  }
  if (/(^|\b)(gpt|o1|o3|o4|codex|openai)(\b|[-_\d])/.test(blob)) {
    return { vendor: "OpenAI", engine: "codex" };
  }
  if (/(gemini|gemma|google)/.test(blob)) {
    return { vendor: "Google", engine: "gemini" };
  }
  if (/(kimi|moonshot)/.test(blob)) {
    return { vendor: "Moonshot", engine: "openai" };
  }
  if (/(qwen|alibaba|qwq)/.test(blob)) {
    return { vendor: "Alibaba", engine: "openai" };
  }
  if (/(step[-\s]?\d|stepfun)/.test(blob)) {
    return { vendor: "StepFun", engine: "openai" };
  }
  if (/(grok|xai)/.test(blob)) {
    return { vendor: "xAI", engine: "openai" };
  }
  if (/(deepseek)/.test(blob)) {
    return { vendor: "DeepSeek", engine: "openai" };
  }
  if (/(glm|zhipu|chatglm)/.test(blob)) {
    return { vendor: "Zhipu", engine: "openai" };
  }
  if (/(minimax)/.test(blob)) {
    return { vendor: "MiniMax", engine: "openai" };
  }
  if (/(llama|meta)/.test(blob)) {
    return { vendor: "Meta", engine: "openai" };
  }
  if (/(mistral|codestral|pixtral)/.test(blob)) {
    return { vendor: "Mistral", engine: "openai" };
  }
  return { vendor: creator || "Other", engine: "openai" };
}

function decodeHtmlText(rawHtml: string): string {
  return rawHtml
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+,/g, ",")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractAaEffortTier(displayName: string, aaSlug?: string | null): string | null {
  const cleanName = (displayName ?? "").trim();
  const parenMatch = cleanName.match(/\((Max|Xhigh|High|Medium|Low|Minimal)\)/i);
  if (parenMatch?.[1]) {
    const raw = parenMatch[1];
    return raw[0]!.toUpperCase() + raw.slice(1).toLowerCase();
  }
  const trailingWord = cleanName.match(/^(.*?)\s+(Max|Xhigh|High|Medium|Low|Minimal)$/i);
  if (trailingWord?.[1] && trailingWord[2]) {
    const base = trailingWord[1].trim();
    const raw = trailingWord[2];
    const isModelTierMax = raw.toLowerCase() === "max" && (/\bqwen\d*$/i.test(base) || /minimax$/i.test(base));
    if (!isModelTierMax) {
      return raw[0]!.toUpperCase() + raw.slice(1).toLowerCase();
    }
  }
  const cleanSlug = (aaSlug ?? "").trim().toLowerCase();
  if (cleanSlug && !/\bqwen\d*[-_]?max$/i.test(cleanSlug) && !/minimax$/i.test(cleanSlug)) {
    const slugMatch = cleanSlug.match(/[-_](max|xhigh|high|medium|low|minimal)$/);
    if (slugMatch?.[1]) {
      const raw = slugMatch[1];
      return raw[0]!.toUpperCase() + raw.slice(1).toLowerCase();
    }
  }
  return null;
}

export function cleanAaModelDisplayName(rawName: string): string {
  let cleaned = rawName
    .replace(/,\s*default\s*fallback/gi, "")
    .replace(/\(\s*default\s*fallback\s*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  // Already has trailing parenthesized effort like "(Max)" or "(Xhigh)"
  if (/\((?:Max|Xhigh|High|Medium|Low|Minimal)\)$/i.test(cleaned)) {
    return cleaned.replace(/\((max|xhigh|high|medium|low|minimal)\)$/i, (_m, eff: string) => {
      const cap = eff[0]!.toUpperCase() + eff.slice(1).toLowerCase();
      return `(${cap})`;
    });
  }

  const effortMatch = cleaned.match(/^(.*?)\s+(Max|Xhigh|High|Medium|Low|Minimal)$/i);
  if (effortMatch) {
    const base = effortMatch[1]!.trim();
    const effortRaw = effortMatch[2]!;
    const effortFormatted = effortRaw[0]!.toUpperCase() + effortRaw.slice(1).toLowerCase();
    // Keep "Qwen4 Max" intact when "Max" is the model family tier rather than an effort suffix
    const isModelTierMax = effortRaw.toLowerCase() === "max" && /\bqwen\d*$/i.test(base);
    if (!isModelTierMax && base.length > 0) {
      return `${base} (${effortFormatted})`;
    }
  }
  return cleaned;
}

function canonicalModelIdFromSlug(aaSlug: string): string {
  const s = aaSlug
    .trim()
    .toLowerCase()
    .replace(/-(?:adaptive|reasoning|thinking|non-reasoning)$/i, "");
  // Convert AA's gpt-6-2-astra -> gpt-6.2-astra so it matches local Codex CLI model IDs
  const gptHyphenVer = s.match(/^gpt-(\d+)-(\d)(?:-(.+))?$/);
  if (gptHyphenVer) {
    return `gpt-${gptHyphenVer[1]}.${gptHyphenVer[2]}${gptHyphenVer[3] ? `-${gptHyphenVer[3]}` : ""}`;
  }
  return s;
}

function parseNullableMetric(raw: string, opts?: { integer?: boolean; stripCurrency?: boolean; stripUnitSuffix?: boolean }): number | null {
  let s = raw.trim();
  if (!s || s === "--" || s === "-" || s === "—" || /^n\/?a$/i.test(s)) return null;
  if (opts?.stripCurrency) s = s.replace(/[$,]/g, "");
  else s = s.replace(/,/g, "");
  if (opts?.stripUnitSuffix) {
    s = s.replace(/\s*(?:mins?|m|secs?|s)\s*$/i, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return opts?.integer ? Math.round(n) : Number(n.toFixed(2));
}

function parseContextWindowCell(raw: string): string | null {
  const s = raw.trim();
  if (!s || s === "--" || s === "-" || s === "—" || /^n\/?a$/i.test(s)) return null;
  return s;
}

/**
 * Parse SSR HTML rows from https://artificialanalysis.ai/leaderboards/models.
 * Each model row contains href="/models/<slug>" and 6 <td> cells:
 * [modelNameRaw, intelligenceStr, costPerTaskStr, timePerTaskMinStr, ttftSecStr, contextWindowStr].
 */
export function parseArtificialAnalysisLeaderboardHtml(html: string): ParsedAaLeaderboardRow[] {
  if (!html || typeof html !== "string") return [];
  const rows: ParsedAaLeaderboardRow[] = [];
  const seenStems = new Set<string>();
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;

  while ((trMatch = trRegex.exec(html)) !== null) {
    const rowHtml = trMatch[1]!;
    const slugMatch = rowHtml.match(/href=["']\/models\/([^"'/?#\s]+)["']/i);
    if (!slugMatch) continue;
    const aaSlug = decodeURIComponent(slugMatch[1]!.trim());
    if (!aaSlug) continue;

    const tdCells: string[] = [];
    const tdRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch: RegExpExecArray | null;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      tdCells.push(tdMatch[1]!);
    }
    if (tdCells.length < 6) continue;

    // On artificialanalysis.ai/leaderboards/models, href="/models/<slug>" may live in the trailing "Further Analysis" cell
    // while cells 0..5 (or 1..6 if a leading rank column is present) hold [Model, Index, Cost, Time, TTFT, Context].
    const firstCellText = decodeHtmlText(tdCells[0]!);
    const startIdx = /^#?\d+$/.test(firstCellText) && tdCells.length >= 7 ? 1 : 0;
    if (tdCells.length < startIdx + 6) continue;

    const [rawNameHtml, intHtml, costHtml, timeHtml, ttftHtml, ctxHtml] = tdCells.slice(
      startIdx,
      startIdx + 6,
    ) as [string, string, string, string, string, string];

    const anchorMatch = rawNameHtml.match(/<a\b[^>]*href=["']\/models\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/i);
    const anchorText = anchorMatch ? decodeHtmlText(anchorMatch[1]!) : "";
    const fullCellText = decodeHtmlText(rawNameHtml);
    const rawNameSource =
      anchorText && !/^(?:model|models|providers?)$/i.test(anchorText)
        ? fullCellText.toLowerCase().startsWith(anchorText.toLowerCase())
          ? fullCellText
          : anchorText
        : fullCellText;

    const model = canonicalModelIdFromSlug(aaSlug);
    const displayName = cleanAaModelDisplayName(rawNameSource) || formatModelDisplayName(model);
    const effortTier = extractAaEffortTier(displayName, aaSlug);
    const stem = normalizeModelStem(model) || normalizeModelStem(aaSlug);
    const dedupKey = stem ? `${stem}::${(effortTier ?? "default").toLowerCase()}` : "";
    if (!dedupKey || seenStems.has(dedupKey)) continue;
    seenStems.add(dedupKey);

    const aaIntelligence = parseNullableMetric(decodeHtmlText(intHtml), { integer: true });
    const aaCostToRunUsd = parseNullableMetric(decodeHtmlText(costHtml), { stripCurrency: true });
    const aaTimeMin = parseNullableMetric(decodeHtmlText(timeHtml), { stripUnitSuffix: true });
    const aaTtftSec = parseNullableMetric(decodeHtmlText(ttftHtml), { stripUnitSuffix: true });
    const contextWindow = parseContextWindowCell(decodeHtmlText(ctxHtml));
    const { vendor, engine } = inferVendorAndEngine(aaSlug, displayName);
    if (!SUPPORTED_VENDORS.has(vendor)) continue;

    rows.push({
      model,
      aaSlug,
      displayName,
      effortTier,
      vendor,
      engine,
      aaIntelligence,
      aaCostToRunUsd,
      aaTimeMin,
      aaTtftSec,
      contextWindow,
    });

    if (rows.length >= 80) break;
  }

  return rows;
}

function extractNumberOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === "" || val === "--") return null;
  const n = typeof val === "number" ? val : typeof val === "string" ? Number(val.replace(/[$,]/g, "")) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function parseAaV2JsonItems(rawItems: unknown[]): ParsedAaLeaderboardRow[] {
  const candidates: ParsedAaLeaderboardRow[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const rawSlug = String(item.slug ?? item.model ?? item.id ?? "").trim();
    const rawName = String(item.name ?? item.displayName ?? rawSlug).trim();
    if (!rawSlug && !rawName) continue;

    const evals = (item.evaluations && typeof item.evaluations === "object" ? item.evaluations : {}) as Record<string, unknown>;
    const pricing = (item.pricing && typeof item.pricing === "object" ? item.pricing : {}) as Record<string, unknown>;
    const creatorObj = (item.model_creator && typeof item.model_creator === "object" ? item.model_creator : {}) as Record<string, unknown>;
    const creatorName = typeof creatorObj.name === "string" ? creatorObj.name : typeof item.vendor === "string" ? item.vendor : null;

    const aaSlug = rawSlug || rawName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const model = canonicalModelIdFromSlug(aaSlug);
    const displayName = cleanAaModelDisplayName(rawName) || formatModelDisplayName(model);
    const intelligenceRaw =
      extractNumberOrNull(item.aaIntelligence) ??
      extractNumberOrNull(item.intelligence_index) ??
      extractNumberOrNull(evals.artificial_analysis_intelligence_index);
    const codingRaw =
      extractNumberOrNull(item.aaCoding) ??
      extractNumberOrNull(item.coding_index) ??
      extractNumberOrNull(evals.artificial_analysis_coding_index);
    const reasoningRaw =
      extractNumberOrNull(item.aaReasoning) ??
      extractNumberOrNull(item.math_index) ??
      extractNumberOrNull(evals.artificial_analysis_math_index);
    const speedRaw =
      extractNumberOrNull(item.aaSpeedTps) ??
      extractNumberOrNull(item.median_output_tokens_per_second) ??
      extractNumberOrNull(item.speed_tps);
    const priceRaw =
      extractNumberOrNull(item.pricePer1MUsd) ??
      extractNumberOrNull(pricing.price_1m_blended_3_to_1) ??
      extractNumberOrNull(item.price_per_1m_usd);
    const costToRunRaw =
      extractNumberOrNull(item.aaCostToRunUsd) ??
      extractNumberOrNull(item.cost_to_run_usd) ??
      extractNumberOrNull(pricing.cost_to_run);
    const timeMinRaw =
      extractNumberOrNull(item.aaTimeMin) ??
      extractNumberOrNull(item.time_minutes);
    const ttftRaw =
      extractNumberOrNull(item.aaTtftSec) ??
      extractNumberOrNull(item.median_time_to_first_answer_token) ??
      extractNumberOrNull(item.median_time_to_first_token_seconds);
    const contextWindow =
      typeof item.contextWindow === "string" && item.contextWindow.trim()
        ? item.contextWindow.trim()
        : typeof item.context_window === "string" && item.context_window.trim()
          ? item.context_window.trim()
          : null;

    const { vendor, engine } = inferVendorAndEngine(aaSlug, displayName, creatorName);
    if (!SUPPORTED_VENDORS.has(vendor)) continue;
    const effortTier =
      typeof item.effortTier === "string" && item.effortTier.trim()
        ? item.effortTier.trim()
        : extractAaEffortTier(displayName, aaSlug);

    candidates.push({
      model,
      aaSlug,
      displayName,
      effortTier,
      vendor,
      engine,
      aaIntelligence: intelligenceRaw !== null ? Math.round(intelligenceRaw) : null,
      aaCoding: codingRaw !== null ? Math.round(codingRaw) : null,
      aaReasoning: reasoningRaw !== null ? Math.round(reasoningRaw) : null,
      aaSpeedTps: speedRaw !== null ? Math.round(speedRaw) : null,
      pricePer1MUsd: priceRaw !== null ? Number(priceRaw.toFixed(2)) : null,
      aaCostToRunUsd: costToRunRaw !== null ? Number(costToRunRaw.toFixed(2)) : null,
      aaTimeMin: timeMinRaw !== null ? Number(timeMinRaw.toFixed(1)) : null,
      aaTtftSec: ttftRaw !== null ? Number(ttftRaw.toFixed(2)) : null,
      contextWindow,
    });
  }

  candidates.sort((a, b) => {
    if (a.aaIntelligence === null && b.aaIntelligence === null) return 0;
    if (a.aaIntelligence === null) return 1;
    if (b.aaIntelligence === null) return -1;
    return b.aaIntelligence - a.aaIntelligence;
  });

  const deduped: ParsedAaLeaderboardRow[] = [];
  const seenKeys = new Set<string>();
  for (const row of candidates) {
    const stem = normalizeModelStem(row.model) || normalizeModelStem(row.aaSlug);
    const dedupKey = stem ? `${stem}::${(row.effortTier ?? "default").toLowerCase()}` : "";
    if (!dedupKey || seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    deduped.push(row);
    if (deduped.length >= 80) break;
  }
  return deduped;
}

function extractArrayFromJson(json: unknown): unknown[] {
  if (Array.isArray(json)) return json;
  if (json && typeof json === "object") {
    const rec = json as Record<string, unknown>;
    if (Array.isArray(rec.data)) return rec.data;
    if (Array.isArray(rec.models)) return rec.models;
    if (Array.isArray(rec.items)) return rec.items;
  }
  return [];
}

async function fetchAaViaApiKey(apiKey: string): Promise<ParsedAaLeaderboardRow[] | null> {
  const allItems: unknown[] = [];
  try {
    for (let page = 1; page <= 4; page++) {
      const url = `https://artificialanalysis.ai/api/v2/language/models/free?page=${page}`;
      const res = await fetch(url, {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          Accept: "application/json",
          "User-Agent": "3pace-server/0.2",
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) break;
      const json = (await res.json()) as unknown;
      const pageItems = extractArrayFromJson(json);
      if (pageItems.length === 0) break;
      allItems.push(...pageItems);
      if (pageItems.length < 15) break;
    }
    if (allItems.length === 0) return null;
    const rows = parseAaV2JsonItems(allItems);
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

async function fetchAaPublicLeaderboardHtml(endpointUrl: string, apiKey?: string): Promise<ParsedAaLeaderboardRow[] | null> {
  try {
    const headers: Record<string, string> = {
      Accept: "text/html,application/xhtml+xml,application/json;q=0.9",
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    };
    if (apiKey) headers["x-api-key"] = apiKey;

    const res = await fetch(endpointUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    if (!text) return null;

    if (text.startsWith("{") || text.startsWith("[")) {
      const parsedJson = JSON.parse(text) as unknown;
      const rows = parseAaV2JsonItems(extractArrayFromJson(parsedJson));
      return rows.length > 0 ? rows : null;
    }

    const htmlRows = parseArtificialAnalysisLeaderboardHtml(text);
    return htmlRows.length > 0 ? htmlRows : null;
  } catch {
    return null;
  }
}

interface AaCachePayload {
  version: string;
  updatedAt: string;
  rows: ParsedAaLeaderboardRow[];
}

function getAaCachePath(dataDir: string): string {
  return path.join(dataDir, "aa-leaderboard-cache.json");
}

function readCachedAaRows(dataDir: string): AaCachePayload | null {
  const filePath = getAaCachePath(dataDir);
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<AaCachePayload>;
    if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) return null;
    const hasFake = parsed.rows.some((r) => typeof r?.aaIntelligence === "number" && r.aaIntelligence >= 90);
    if (hasFake) return null;
    const supportedRows = parsed.rows.filter((r) => {
      if (!r || typeof r !== "object") return false;
      const inferredVendor = r.vendor || inferVendorAndEngine(r.aaSlug ?? r.model ?? "", r.displayName ?? "").vendor;
      return SUPPORTED_VENDORS.has(inferredVendor);
    });
    if (supportedRows.length === 0) return null;
    return {
      version: typeof parsed.version === "string" ? parsed.version : AA_INDEX_VERSION,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      rows: supportedRows,
    };
  } catch {
    return null;
  }
}

function writeCachedAaRows(dataDir: string, payload: AaCachePayload): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(getAaCachePath(dataDir), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  } catch {
    // ignore cache write error
  }
}

function assembleBenchmarkEntries(
  rows: readonly ParsedAaLeaderboardRow[],
  source: "live" | "cached" | "bundled",
  updatedAt: string,
  dataDir: string,
  store?: { getSnapshot: () => AppBootstrapSnapshot },
  existingModels: readonly ModelBenchmarkEntry[] = [],
): ModelBenchmarkEntry[] {
  const engineStatuses = getEngineStatuses(dataDir, store);

  // Build map of locally connected model stems -> preferred local engine
  const connectedStemToEngine = new Map<string, AiEngineId>();
  const recordConnectedStem = (stem: string, eng: AiEngineId) => {
    if (!stem) return;
    if (!connectedStemToEngine.has(stem)) {
      connectedStemToEngine.set(stem, eng);
      return;
    }
    const cur = connectedStemToEngine.get(stem)!;
    // Prefer native CLI engines over secondary aliases
    if (cur === "openai" && eng === "codex") connectedStemToEngine.set(stem, eng);
    if ((cur === "antigravity" || cur === "antigravity-acp") && eng === "gemini") {
      connectedStemToEngine.set(stem, eng);
    }
  };

  const codexAvailable = engineStatuses.some((s) => s.engine === "codex" && s.available);
  const openaiAvailable = engineStatuses.some((s) => s.engine === "openai" && s.available);
  const preferredGptEngine: AiEngineId | null = codexAvailable ? "codex" : openaiAvailable ? "openai" : null;
  if (preferredGptEngine) {
    for (const gptModel of ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"]) {
      recordConnectedStem(normalizeModelStem(gptModel), preferredGptEngine);
    }
  }

  for (const st of engineStatuses) {
    if (!st.available) continue;
    if (st.defaultModel) {
      recordConnectedStem(normalizeModelStem(st.defaultModel), st.engine);
    }
    for (const opt of st.models ?? []) {
      recordConnectedStem(normalizeModelStem(opt.id), st.engine);
    }
  }

  // Preserve local usage telemetry across syncs
  const existingByKey = new Map<string, ModelBenchmarkEntry>();
  const existingByStem = new Map<string, ModelBenchmarkEntry>();
  for (const prev of existingModels) {
    const stem = normalizeModelStem(prev.model);
    if (!stem) continue;
    const prevTier = prev.effortTier ?? extractAaEffortTier(prev.displayName, prev.aaSlug);
    const key = `${stem}::${(prevTier ?? "default").toLowerCase()}`;
    if (!existingByKey.has(key)) existingByKey.set(key, prev);
    if (!existingByStem.has(stem)) existingByStem.set(stem, prev);
  }

  const seenRowKeys = new Set<string>();
  const seenStems = new Set<string>();
  const out: ModelBenchmarkEntry[] = [];

  for (const row of rows) {
    const inferred = inferVendorAndEngine(row.aaSlug || row.model, row.displayName, row.vendor);
    const resolvedVendor = isSupportedVendor(row.vendor) ? row.vendor : inferred.vendor;
    if (!SUPPORTED_VENDORS.has(resolvedVendor)) continue;
    const stem = normalizeModelStem(row.model) || normalizeModelStem(row.aaSlug);
    const effortTier = row.effortTier ?? extractAaEffortTier(row.displayName, row.aaSlug);
    const dedupKey = stem ? `${stem}::${(effortTier ?? "default").toLowerCase()}` : "";
    if (!dedupKey || seenRowKeys.has(dedupKey)) continue;
    seenRowKeys.add(dedupKey);
    const isFirstForStem = !seenStems.has(stem);
    seenStems.add(stem);

    const prev = existingByKey.get(dedupKey) ?? (isFirstForStem ? existingByStem.get(stem) : undefined);
    const localEngine = connectedStemToEngine.get(stem);
    const connected = Boolean(localEngine);
    const effectiveEngine = localEngine ?? row.engine ?? inferred.engine;
    const localTasksCount = prev?.localTasksCount ?? 0;
    const localApprovalRate = prev?.localApprovalRate ?? 1.0;
    const avgDurationSec =
      localTasksCount > 0 && prev?.avgDurationSec
        ? prev.avgDurationSec
        : row.aaTimeMin !== null
          ? Number((row.aaTimeMin * 60).toFixed(1))
          : 0;
    const costPerTaskUsd = row.aaCostToRunUsd ?? prev?.costPerTaskUsd ?? 0;
    const baseId = `mdl_${row.model.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`;
    const generatedId = effortTier ? `${baseId}_${effortTier.toLowerCase()}` : baseId;

    out.push({
      id: prev?.id || generatedId,
      engine: effectiveEngine,
      model: row.model,
      displayName: row.displayName,
      aaIntelligence: row.aaIntelligence,
      aaCoding: row.aaCoding ?? (row.aaIntelligence ?? 0),
      ...(row.aaReasoning !== null && row.aaReasoning !== undefined ? { aaReasoning: row.aaReasoning } : {}),
      ...(row.aaSpeedTps !== null && row.aaSpeedTps !== undefined ? { aaSpeedTps: row.aaSpeedTps } : {}),
      ...(row.pricePer1MUsd !== null && row.pricePer1MUsd !== undefined ? { pricePer1MUsd: row.pricePer1MUsd } : {}),
      aaCostToRunUsd: row.aaCostToRunUsd,
      aaTimeMin: row.aaTimeMin,
      aaTtftSec: row.aaTtftSec,
      contextWindow: row.contextWindow,
      vendor: row.vendor,
      aaSlug: row.aaSlug,
      effortTier,
      localTasksCount,
      localApprovalRate,
      avgDurationSec,
      costPerTaskUsd,
      connected,
      aaSource: source,
      aaVersion: AA_INDEX_VERSION,
      aaUpdatedAt: updatedAt,
    });
  }

  // Append extra locally discovered CLI/API models NOT on the AA leaderboard with aaIntelligence: null (strictly OpenAI/Anthropic/Google only)
  for (const st of engineStatuses) {
    for (const opt of st.models ?? []) {
      const stem = normalizeModelStem(opt.id);
      if (!stem || seenStems.has(stem)) continue;
      const { vendor } = inferVendorAndEngine(opt.id, opt.label);
      if (!SUPPORTED_VENDORS.has(vendor)) continue;
      seenStems.add(stem);

      const prev = existingByStem.get(stem);
      const localEngine = connectedStemToEngine.get(stem);
      const connected = Boolean(localEngine || st.available);
      const effectiveEngine = localEngine ?? st.engine;

      out.push({
        id: prev?.id || `mdl_${opt.id.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}` || makeId("mdl"),
        engine: effectiveEngine,
        model: opt.id,
        displayName: opt.label || formatModelDisplayName(opt.id),
        aaIntelligence: null,
        aaCoding: 0,
        aaCostToRunUsd: null,
        aaTimeMin: null,
        aaTtftSec: null,
        contextWindow: null,
        vendor,
        aaSlug: null,
        localTasksCount: prev?.localTasksCount ?? 0,
        localApprovalRate: prev?.localApprovalRate ?? 1.0,
        avgDurationSec: prev?.avgDurationSec ?? 0,
        costPerTaskUsd: prev?.costPerTaskUsd ?? 0,
        connected,
        aaSource: source,
        aaVersion: AA_INDEX_VERSION,
        aaUpdatedAt: updatedAt,
      });
    }
  }

  return out;
}

export function buildBundledAaModels(
  dataDir: string,
  store?: { getSnapshot: () => AppBootstrapSnapshot },
  existingModels: readonly ModelBenchmarkEntry[] = [],
): ModelBenchmarkEntry[] {
  const cached = readCachedAaRows(dataDir);
  if (cached) {
    return assembleBenchmarkEntries(cached.rows, "cached", cached.updatedAt, dataDir, store, existingModels);
  }
  return assembleBenchmarkEntries(
    REAL_AA_V5_SEED,
    "bundled",
    new Date().toISOString(),
    dataDir,
    store,
    existingModels,
  );
}

export const AA_CACHE_TTL_MS = 6 * 3_600_000;

export function isAaCacheFresh(cached: AaCachePayload | null, nowMs = Date.now()): boolean {
  if (!cached || !cached.updatedAt) return false;
  const ts = Date.parse(cached.updatedAt);
  if (Number.isNaN(ts)) return false;
  return nowMs - ts < AA_CACHE_TTL_MS;
}

export async function syncArtificialAnalysisScoreboard(
  store: ThreePaceStore,
  explicitAaApiKey?: string,
  options?: { force?: boolean },
): Promise<{
  ok: true;
  models: ModelBenchmarkEntry[];
  updatedAt: string;
  source: "live" | "cached" | "bundled";
  version: string;
  hasApiKey: boolean;
}> {
  if (typeof explicitAaApiKey === "string" && explicitAaApiKey.trim()) {
    saveAaApiKey(store.dataDir, explicitAaApiKey.trim());
  }

  const storedKey = loadStoredEngines(store.dataDir).aaApiKey;
  const effectiveApiKey =
    (typeof explicitAaApiKey === "string" && explicitAaApiKey.trim()) ||
    storedKey ||
    process.env.ARTIFICIAL_ANALYSIS_API_KEY ||
    "";

  const forceRefresh = options?.force !== false;
  const existingCache = readCachedAaRows(store.dataDir);

  if (!forceRefresh && existingCache && isAaCacheFresh(existingCache)) {
    const models = store.mutate("model_lab_aa_synced", (snap) => {
      const nextModels = assembleBenchmarkEntries(
        existingCache.rows,
        "cached",
        existingCache.updatedAt,
        store.dataDir,
        store,
        snap.models ?? [],
      );
      snap.models = nextModels;
      return nextModels;
    });
    return {
      ok: true,
      models,
      updatedAt: existingCache.updatedAt,
      source: "cached",
      version: existingCache.version || AA_INDEX_VERSION,
      hasApiKey: Boolean(effectiveApiKey),
    };
  }

  const cloudFeedUrl = process.env.THREE_PACE_AA_FEED_URL?.trim();
  const customTestEndpoint = process.env.THREE_PACE_AA_API_URL?.trim();
  const skipNetwork = process.env.THREE_PACE_TEST_MODE === "1" && !customTestEndpoint && !cloudFeedUrl;

  let liveRows: ParsedAaLeaderboardRow[] | null = null;
  if (!skipNetwork) {
    if (customTestEndpoint) {
      liveRows = await fetchAaPublicLeaderboardHtml(customTestEndpoint, effectiveApiKey || undefined);
    } else {
      if (cloudFeedUrl) {
        liveRows = await fetchAaPublicLeaderboardHtml(cloudFeedUrl);
      }
      if (!liveRows && effectiveApiKey) {
        liveRows = await fetchAaViaApiKey(effectiveApiKey);
      }
      if (!liveRows) {
        liveRows = await fetchAaPublicLeaderboardHtml("https://artificialanalysis.ai/leaderboards/models");
      }
    }
  }

  let source: "live" | "cached" | "bundled" = "bundled";
  let updatedAt = new Date().toISOString();
  let rowsToUse: readonly ParsedAaLeaderboardRow[] = REAL_AA_V5_SEED;

  if (liveRows && liveRows.length > 0) {
    source = "live";
    rowsToUse = liveRows;
    writeCachedAaRows(store.dataDir, {
      version: AA_INDEX_VERSION,
      updatedAt,
      rows: liveRows,
    });
  } else if (existingCache) {
    source = "cached";
    updatedAt = existingCache.updatedAt;
    rowsToUse = existingCache.rows;
  }

  const models = store.mutate("model_lab_aa_synced", (snap) => {
    const nextModels = assembleBenchmarkEntries(
      rowsToUse,
      source,
      updatedAt,
      store.dataDir,
      store,
      snap.models ?? [],
    );
    snap.models = nextModels;
    return nextModels;
  });

  return {
    ok: true,
    models,
    updatedAt,
    source,
    version: AA_INDEX_VERSION,
    hasApiKey: Boolean(effectiveApiKey),
  };
}

const VALID_MODULE_IDS = new Set<CapabilityModuleId>([
  "overall",
  "clarify",
  "plan",
  "coding",
  "debug",
  "review",
  "writing",
]);

const DEFAULT_LABELS: Record<CapabilityModuleId, string> = {
  overall: "综合路由",
  clarify: "需求澄清",
  plan: "方案规划",
  coding: "代码实现",
  debug: "系统排错",
  review: "代码审查",
  writing: "文档与总结",
};

export function sanitizeModuleRouting(raw: unknown): ModuleRoutingRule[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return createDefaultModuleRouting();
  }
  const out: ModuleRoutingRule[] = [];
  const seen = new Set<CapabilityModuleId>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<ModuleRoutingRule>;
    const moduleId = String(item.moduleId ?? "").trim() as CapabilityModuleId;
    if (!VALID_MODULE_IDS.has(moduleId) || seen.has(moduleId)) continue;
    seen.add(moduleId);
    out.push({
      moduleId,
      label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : DEFAULT_LABELS[moduleId],
      engine: typeof item.engine === "string" && item.engine.trim() ? (item.engine.trim() as AiEngineId) : null,
      model: typeof item.model === "string" && item.model.trim() ? item.model.trim() : null,
      botId: typeof item.botId === "string" && item.botId.trim() ? item.botId.trim() : null,
    });
  }
  return out.length > 0 ? out : createDefaultModuleRouting();
}

export function saveModuleRouting(
  store: ThreePaceStore,
  body: { moduleRouting?: unknown },
): { ok: true; moduleRouting: ModuleRoutingRule[] } {
  const sanitized = sanitizeModuleRouting(body.moduleRouting);
  return store.mutate("module_routing_saved", (snap) => {
    snap.moduleRouting = sanitized;
    return { ok: true, moduleRouting: snap.moduleRouting };
  });
}

export function detectPromptCapabilityModule(text: string): CapabilityModuleId | null {
  const lower = text.toLowerCase();
  if (/(排错|报错|异常|崩溃|修复|\bbug\b|\berror\b|\bfix\b|stack\s*trace)/i.test(lower)) {
    return "debug";
  }
  if (/(审查|评审|审计|\breview\b|code\s*review)/i.test(lower)) {
    return "review";
  }
  if (/(规划|架构|方案|\bplan\b|architecture|roadmap)/i.test(lower)) {
    return "plan";
  }
  if (/(代码|实现|重构|\bts\b|typescript|javascript|编写函数|\brefactor\b|\bcoding\b)/i.test(lower)) {
    return "coding";
  }
  if (/(文档|润色|总结|简报|纪要|\bwriting\b|\bsummarize\b|\bsummary\b)/i.test(lower)) {
    return "writing";
  }
  if (/(澄清|边界|需求对齐|\bclarify\b)/i.test(lower)) {
    return "clarify";
  }
  return null;
}

function enginesCompatible(a: AiEngineId, b: AiEngineId): boolean {
  if (a === b) return true;
  if ((a === "antigravity" || a === "antigravity-acp" || a === "gemini") && (b === "antigravity" || b === "antigravity-acp" || b === "gemini")) {
    return true;
  }
  if ((a === "codex" || a === "openai") && (b === "codex" || b === "openai")) {
    return true;
  }
  return false;
}

export function pickBotByModuleRouting(
  snap: AppBootstrapSnapshot,
  group: Group,
  text: string,
): Bot | null {
  const rules = snap.moduleRouting ?? [];
  if (rules.length === 0) return null;

  const detectedModule = detectPromptCapabilityModule(text);
  const rule =
    (detectedModule ? rules.find((r) => r.moduleId === detectedModule) : undefined) ??
    rules.find((r) => r.moduleId === "overall");
  if (!rule) return null;

  const groupBots = snap.bots.filter((b) => group.memberBotIds.includes(b.id));
  const idleGroupBots = groupBots.filter((b) => !b.busy);
  const pool = idleGroupBots.length > 0 ? idleGroupBots : groupBots.length > 0 ? groupBots : snap.bots;

  if (rule.botId) {
    const matchedById = pool.find((b) => b.id === rule.botId) ?? groupBots.find((b) => b.id === rule.botId);
    if (matchedById) return matchedById;
  }

  const ruleModelNorm = rule.model ? normalizeModelKey(rule.model) : "";
  if (ruleModelNorm && rule.engine) {
    const exactBoth = pool.find(
      (b) => normalizeModelKey(b.model) === ruleModelNorm && enginesCompatible(b.engine, rule.engine!),
    );
    if (exactBoth) return exactBoth;
  }

  if (ruleModelNorm) {
    const byModel = pool.find(
      (b) =>
        normalizeModelKey(b.model) === ruleModelNorm ||
        normalizeModelKey(b.model).includes(ruleModelNorm) ||
        ruleModelNorm.includes(normalizeModelKey(b.model)),
    );
    if (byModel) return byModel;
  }

  if (rule.engine) {
    const strictEngine = pool.find((b) => b.engine === rule.engine);
    if (strictEngine) return strictEngine;
    const compatEngine = pool.find((b) => enginesCompatible(b.engine, rule.engine!));
    if (compatEngine) return compatEngine;
  }

  return null;
}

const VALID_DOMAIN_IDS = new Set<ScoreboardDomainId>([
  "overall",
  "frontend",
  "backend",
  "mobile",
  "debug",
  "docs",
]);

export function sanitizeModelDomainPrefs(raw: unknown, now = Date.now()): ModelDomainPreferences {
  if (!raw || typeof raw !== "object") {
    return { customOrder: {}, scoreDeltas: {}, updatedAt: now };
  }
  const obj = raw as Partial<ModelDomainPreferences>;
  const customOrder: Partial<Record<ScoreboardDomainId, string[]>> = {};
  if (obj.customOrder && typeof obj.customOrder === "object") {
    for (const [dom, arr] of Object.entries(obj.customOrder)) {
      if (!VALID_DOMAIN_IDS.has(dom as ScoreboardDomainId) || !Array.isArray(arr)) continue;
      const cleaned = Array.from(
        new Set(
          arr
            .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
            .map((s) => s.trim()),
        ),
      );
      if (cleaned.length > 0) {
        customOrder[dom as ScoreboardDomainId] = cleaned;
      }
    }
  }

  const scoreDeltas: Record<string, Partial<Record<ScoreboardDomainId, number>>> = {};
  if (obj.scoreDeltas && typeof obj.scoreDeltas === "object") {
    for (const [modelKey, domMap] of Object.entries(obj.scoreDeltas)) {
      const cleanModel = modelKey.trim();
      if (!cleanModel || !domMap || typeof domMap !== "object") continue;
      const nextDomMap: Partial<Record<ScoreboardDomainId, number>> = {};
      for (const [dom, delta] of Object.entries(domMap)) {
        if (!VALID_DOMAIN_IDS.has(dom as ScoreboardDomainId)) continue;
        const num = Number(delta);
        if (Number.isFinite(num) && num !== 0) {
          nextDomMap[dom as ScoreboardDomainId] = Math.max(-50, Math.min(50, Math.round(num * 10) / 10));
        }
      }
      if (Object.keys(nextDomMap).length > 0) {
        scoreDeltas[cleanModel] = nextDomMap;
      }
    }
  }

  return {
    customOrder,
    scoreDeltas,
    updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : now,
  };
}

export function saveModelDomainPrefs(
  store: ThreePaceStore,
  body: Record<string, unknown>,
): { ok: true; modelDomainPrefs: ModelDomainPreferences } {
  const source =
    body.modelDomainPrefs && typeof body.modelDomainPrefs === "object"
      ? body.modelDomainPrefs
      : body;
  const sanitized = sanitizeModelDomainPrefs(source, Date.now());
  return store.mutate("model_domain_prefs_saved", (snap) => {
    snap.modelDomainPrefs = sanitized;
    return { ok: true, modelDomainPrefs: snap.modelDomainPrefs };
  });
}

export function detectPromptScoreboardDomain(text: string): ScoreboardDomainId {
  const lower = text.toLowerCase();
  if (/(移动端|手机端|安卓|小程序|\bios\b|swift|swiftui|android|kotlin|flutter|react\s*native|testflight|app\s*store)/i.test(lower)) {
    return "mobile";
  }
  if (/(前端|界面|组件|样式|排版|动画|弹窗|表单|布局|\bui\b|\bux\b|react|css|tailwind|dom|html|svg|vite|nextjs)/i.test(lower)) {
    return "frontend";
  }
  if (/(排错|报错|异常|崩溃|修复|卡死|死锁|白屏|\bbug\b|\berror\b|\bfix\b|stack\s*trace|crash)/i.test(lower)) {
    return "debug";
  }
  if (/(后端|服务端|数据库|接口|路由|鉴权|队列|缓存|\bapi\b|\bsql\b|sqlite|postgres|redis|docker|server|webhook)/i.test(lower)) {
    return "backend";
  }
  if (/(文档|润色|总结|简报|纪要|周报|文案|翻译|说明|\bdoc\b|\bdocs\b|readme|markdown|\bsummary\b)/i.test(lower)) {
    return "docs";
  }
  return "overall";
}

function matchBotToModelRef(bot: Bot, ref: string): boolean {
  const refStem = normalizeModelStem(ref);
  const botStem = normalizeModelStem(bot.model);
  if (!refStem || !botStem) return false;
  if (botStem === refStem || bot.model.trim().toLowerCase() === ref.trim().toLowerCase()) return true;
  if (`mdl_${bot.model.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}` === ref.trim().toLowerCase()) return true;
  return botStem.includes(refStem) || refStem.includes(botStem);
}

export function pickBotByDomainPrefs(
  snap: AppBootstrapSnapshot,
  group: Group,
  text: string,
): Bot | null {
  const prefs = snap.modelDomainPrefs;
  if (!prefs) return null;

  const domain = detectPromptScoreboardDomain(text);
  const groupBots = snap.bots.filter((b) => group.memberBotIds.includes(b.id));
  if (groupBots.length === 0) return null;
  const idleGroupBots = groupBots.filter((b) => !b.busy);

  const orderList =
    (prefs.customOrder?.[domain] && prefs.customOrder[domain]!.length > 0
      ? prefs.customOrder[domain]
      : prefs.customOrder?.overall) ?? [];

  if (orderList.length > 0) {
    for (const modelRef of orderList) {
      const idleHit = idleGroupBots.find((b) => matchBotToModelRef(b, modelRef));
      if (idleHit) return idleHit;
      const anyHit = groupBots.find((b) => matchBotToModelRef(b, modelRef));
      if (anyHit) return anyHit;
    }
  }

  // Also check if scoreDeltas exist for this domain
  const deltaEntries = Object.entries(prefs.scoreDeltas ?? {}).filter(
    ([, dMap]) => typeof dMap?.[domain] === "number" && dMap[domain] !== 0,
  );
  if (deltaEntries.length > 0) {
    const pool = idleGroupBots.length > 0 ? idleGroupBots : groupBots;
    let bestBot: Bot | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const bot of pool) {
      const botStem = normalizeModelStem(bot.model);
      const bench = (snap.models ?? []).find((m) => normalizeModelStem(m.model) === botStem);
      let delta = 0;
      for (const [mKey, dMap] of deltaEntries) {
        if (matchBotToModelRef(bot, mKey) || (bench && bench.id === mKey)) {
          delta += dMap[domain] ?? 0;
        }
      }
      if (delta <= 0 && bestBot !== null) continue;
      const score = (bench?.aaIntelligence ?? 50) + delta;
      if (delta > 0 && score > bestScore) {
        bestScore = score;
        bestBot = bot;
      }
    }
    if (bestBot) return bestBot;
  }

  return null;
}

// ── Model Tier Priority Chain + Quota Auto-Fallback Engine ──

export const MODEL_TIER_ROUTING_FILENAME = "model-tier-routing.json";
export const DEFAULT_TIER_THRESHOLDS = {
  fiveHourMinPct: 15,
  sevenDayMinPct: 10,
} as const;

const VALID_TIER_IDS = new Set<ModelTierId>(["flagship", "sub_flagship", "mainstream", "value"]);
const VALID_TIER_DOMAIN_IDS = new Set<TierRoutingDomainId>([
  "default",
  "overall",
  "frontend",
  "backend",
  "mobile",
  "debug",
  "docs",
]);
const VALID_AI_ENGINES = new Set<AiEngineId>([
  "codex",
  "claude",
  "antigravity",
  "antigravity-acp",
  "gemini",
  "openai",
]);

function getTierRoutingFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), MODEL_TIER_ROUTING_FILENAME);
}

function clampPct(val: unknown, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function clampNullablePct(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function stripEffortParen(label: string): string {
  return label
    .replace(/\s*\((?:Max|Xhigh|High|Medium|Low|Minimal)\)\s*$/i, "")
    .trim();
}

export function normalizeRhythmModelTierToId(raw?: string | null): ModelTierId | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s === "flagship" || s === "heavy") return "flagship";
  if (s === "sub_flagship" || s === "balanced") return "sub_flagship";
  if (s === "mainstream") return "mainstream";
  if (s === "value" || s === "light") return "value";
  return null;
}

const DOMAIN_TIER_PREFERRED_STEMS: Record<
  Exclude<TierRoutingDomainId, "overall">,
  Record<ModelTierId, readonly string[]>
> = {
  default: {
    flagship: ["claude-fable-5-2", "gpt-6.2-astra", "gemini-4-neon", "gemini-4-carbon"],
    sub_flagship: ["claude-opus-5-5", "gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
    mainstream: ["gemini-4-hydrogen", "gpt-6.2-sol", "gpt-6.1-terra", "gemini-4-argon"],
    value: ["claude-haiku-5-5", "gpt-6-luna", "gemini-4-argon", "gemini-4-hydrogen"],
  },
  frontend: {
    flagship: ["gemini-4-neon", "claude-fable-5-2", "gpt-6.2-astra", "gemini-4-carbon"],
    sub_flagship: ["claude-sonnet-5-5", "gemini-4-carbon", "claude-opus-5-5", "gpt-6.2-sol"],
    mainstream: ["gemini-4-hydrogen", "claude-sonnet-5-5", "gpt-6.2-sol", "gemini-4-argon"],
    value: ["gemini-4-argon", "claude-haiku-5-5", "gpt-6-luna"],
  },
  backend: {
    flagship: ["gpt-6.2-astra", "claude-fable-5-2", "gemini-4-carbon", "gemini-4-neon"],
    sub_flagship: ["gpt-6.2-sol", "claude-opus-5-5", "gemini-4-carbon", "claude-sonnet-5-5"],
    mainstream: ["gpt-6.1-terra", "gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-hydrogen"],
    value: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-argon"],
  },
  mobile: {
    flagship: ["claude-fable-5-2", "gemini-4-neon", "gpt-6.2-astra", "gemini-4-carbon"],
    sub_flagship: ["claude-opus-5-5", "gemini-4-neon", "gpt-6.2-sol", "claude-sonnet-5-5"],
    mainstream: ["claude-sonnet-5-5", "gemini-4-hydrogen", "gpt-6.1-terra", "gemini-4-argon"],
    value: ["claude-haiku-5-5", "gemini-4-argon", "gpt-6-luna"],
  },
  debug: {
    flagship: ["gpt-6.2-astra", "claude-fable-5-2", "claude-opus-5-5", "gemini-4-carbon"],
    sub_flagship: ["claude-opus-5-5", "gpt-6.2-sol", "gemini-4-carbon", "claude-sonnet-5-5"],
    mainstream: ["gpt-6.2-sol", "claude-sonnet-5-5", "gpt-6.1-terra", "gemini-4-hydrogen"],
    value: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-argon"],
  },
  docs: {
    flagship: ["claude-fable-5-2", "gemini-4-carbon", "gemini-4-neon", "gpt-6.2-astra"],
    sub_flagship: ["claude-sonnet-5-5", "gemini-4-neon", "claude-opus-5-5", "gpt-6.2-sol"],
    mainstream: ["gemini-4-hydrogen", "claude-sonnet-5-5", "gemini-4-argon", "gpt-6.1-terra"],
    value: ["claude-haiku-5-5", "gemini-4-argon", "gpt-6-luna"],
  },
};

export function buildDefaultTierRoutingFromAa(
  snap?: (Partial<AppBootstrapSnapshot> & { modelBenchmarks?: ModelBenchmarkEntry[] }) | null,
): ModelTierRoutingConfig {
  const now = Date.now();
  const rawEntries: Array<{
    engine: AiEngineId;
    model: string;
    displayName: string;
    vendor?: string | null;
    aaIntelligence: number | null;
    aaCostToRunUsd?: number | null;
  }> =
    Array.isArray(snap?.modelBenchmarks) && snap.modelBenchmarks.length > 0
      ? snap.modelBenchmarks
      : Array.isArray(snap?.models) && snap.models.length > 0
        ? snap.models
        : REAL_AA_V5_SEED.map((r) => ({
            engine: r.engine,
            model: r.model,
            displayName: r.displayName,
            vendor: r.vendor,
            aaIntelligence: r.aaIntelligence,
            aaCostToRunUsd: r.aaCostToRunUsd,
          }));

  // Deduplicate by model stem, keeping the highest AA Intelligence entry per supported vendor model
  const sorted = [...rawEntries]
    .filter((e) => {
      if (typeof e.model !== "string" || !e.model.trim()) return false;
      const vendor = isSupportedVendor(e.vendor)
        ? e.vendor!
        : inferVendorAndEngine(e.model, e.displayName).vendor;
      return SUPPORTED_VENDORS.has(vendor);
    })
    .sort((a, b) => (b.aaIntelligence ?? -1) - (a.aaIntelligence ?? -1));

  const unique: typeof sorted = [];
  const seenStems = new Set<string>();
  const byStem = new Map<string, (typeof sorted)[number]>();
  for (const entry of sorted) {
    const stem = normalizeModelStem(entry.model);
    if (!stem || seenStems.has(stem)) continue;
    seenStems.add(stem);
    unique.push(entry);
    byStem.set(stem, entry);
  }

  // Also index bundled seed rows so differentiated domain chains always resolve cleanly
  for (const seedRow of REAL_AA_V5_SEED) {
    const stem = normalizeModelStem(seedRow.model);
    if (stem && !byStem.has(stem)) {
      byStem.set(stem, {
        engine: seedRow.engine,
        model: seedRow.model,
        displayName: seedRow.displayName,
        vendor: seedRow.vendor,
        aaIntelligence: seedRow.aaIntelligence,
        aaCostToRunUsd: seedRow.aaCostToRunUsd,
      });
    }
  }

  const buckets: Record<ModelTierId, typeof unique> = {
    flagship: [],
    sub_flagship: [],
    mainstream: [],
    value: [],
  };

  for (const item of unique) {
    const score = item.aaIntelligence;
    if (typeof score !== "number") continue;
    if (score >= 60) {
      buckets.flagship.push(item);
    } else if (score >= 55) {
      buckets.sub_flagship.push(item);
    } else if (score >= 43) {
      buckets.mainstream.push(item);
    } else {
      buckets.value.push(item);
    }
  }

  const fallbacks = unique.length > 0 ? unique : REAL_AA_V5_SEED;
  if (buckets.flagship.length === 0) buckets.flagship.push(...fallbacks.slice(0, 3));
  if (buckets.sub_flagship.length === 0) buckets.sub_flagship.push(...fallbacks.slice(1, 4));
  if (buckets.mainstream.length === 0) buckets.mainstream.push(...fallbacks.slice(2, 6));
  if (buckets.value.length === 0) buckets.value.push(...fallbacks.slice(-4));

  const toSlots = (
    domainKey: string,
    tier: ModelTierId,
    list: typeof unique,
  ): ModelTierSlot[] =>
    list.slice(0, 6).map((item, idx) => ({
      id: `tier_${domainKey}_${tier}_${idx + 1}_${item.model.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`,
      engine: VALID_AI_ENGINES.has(item.engine) ? item.engine : inferVendorAndEngine(item.model, item.displayName).engine,
      model: item.model,
      label: stripEffortParen(item.displayName) || formatModelDisplayName(item.model),
      accountProfileId: null,
      fiveHourMinPct: null,
      sevenDayMinPct: null,
    }));

  const buildDomainTierList = (
    domainKey: Exclude<TierRoutingDomainId, "overall">,
    tier: ModelTierId,
  ): typeof unique => {
    const preferredIds = DOMAIN_TIER_PREFERRED_STEMS[domainKey][tier];
    const picked: typeof unique = [];
    const usedStems = new Set<string>();
    for (const modelId of preferredIds) {
      const stem = normalizeModelStem(modelId);
      const found = stem ? byStem.get(stem) : undefined;
      if (found && !usedStems.has(stem)) {
        usedStems.add(stem);
        picked.push(found);
      }
    }
    for (const fallbackItem of buckets[tier]) {
      const stem = normalizeModelStem(fallbackItem.model);
      if (stem && !usedStems.has(stem)) {
        usedStems.add(stem);
        picked.push(fallbackItem);
      }
    }
    return picked.length > 0 ? picked : buckets[tier];
  };

  const domains: ModelTierRoutingConfig["domains"] = {};
  for (const domKey of ["default", "frontend", "backend", "mobile", "debug", "docs"] as const) {
    domains[domKey] = {
      flagship: toSlots(domKey, "flagship", buildDomainTierList(domKey, "flagship")),
      sub_flagship: toSlots(domKey, "sub_flagship", buildDomainTierList(domKey, "sub_flagship")),
      mainstream: toSlots(domKey, "mainstream", buildDomainTierList(domKey, "mainstream")),
      value: toSlots(domKey, "value", buildDomainTierList(domKey, "value")),
    };
  }

  return {
    defaultThresholds: {
      fiveHourMinPct: DEFAULT_TIER_THRESHOLDS.fiveHourMinPct,
      sevenDayMinPct: DEFAULT_TIER_THRESHOLDS.sevenDayMinPct,
    },
    domains,
    updatedAt: now,
  };
}

export function sanitizeModelTierRoutingConfig(
  raw: unknown,
  fallbackSnap?: Partial<AppBootstrapSnapshot> | null,
): ModelTierRoutingConfig {
  const now = Date.now();
  const base = buildDefaultTierRoutingFromAa(fallbackSnap);
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Partial<ModelTierRoutingConfig>;

  const defaultThresholds = {
    fiveHourMinPct: clampPct(
      obj.defaultThresholds?.fiveHourMinPct,
      DEFAULT_TIER_THRESHOLDS.fiveHourMinPct,
    ),
    sevenDayMinPct: clampPct(
      obj.defaultThresholds?.sevenDayMinPct,
      DEFAULT_TIER_THRESHOLDS.sevenDayMinPct,
    ),
  };

  const domains: ModelTierRoutingConfig["domains"] = {};
  if (obj.domains && typeof obj.domains === "object") {
    for (const [domKey, tierMap] of Object.entries(obj.domains)) {
      if (!VALID_TIER_DOMAIN_IDS.has(domKey as TierRoutingDomainId)) continue;
      if (!tierMap || typeof tierMap !== "object") continue;
      const sanitizedTierMap: Partial<Record<ModelTierId, ModelTierSlot[]>> = {};
      for (const [tierKey, rawSlots] of Object.entries(tierMap)) {
        if (!VALID_TIER_IDS.has(tierKey as ModelTierId)) continue;
        if (!Array.isArray(rawSlots)) continue;
        const slots: ModelTierSlot[] = [];
        const seenIds = new Set<string>();
        for (let i = 0; i < rawSlots.length; i += 1) {
          const s = rawSlots[i] as Partial<ModelTierSlot> | null | undefined;
          if (!s || typeof s !== "object") continue;
          const model = typeof s.model === "string" ? s.model.trim() : "";
          if (!model) continue;
          const inferred = inferVendorAndEngine(model, String(s.label ?? model));
          if (!SUPPORTED_VENDORS.has(inferred.vendor)) continue;
          const engine = VALID_AI_ENGINES.has(s.engine as AiEngineId)
            ? (s.engine as AiEngineId)
            : inferred.engine;
          let slotId = typeof s.id === "string" && s.id.trim() ? s.id.trim() : `slot_${tierKey}_${i + 1}_${makeId("m")}`;
          if (seenIds.has(slotId)) slotId = `${slotId}_${i + 1}`;
          seenIds.add(slotId);
          slots.push({
            id: slotId,
            engine,
            model,
            label: typeof s.label === "string" && s.label.trim() ? s.label.trim() : formatModelDisplayName(model),
            accountProfileId:
              typeof s.accountProfileId === "string" && s.accountProfileId.trim()
                ? s.accountProfileId.trim()
                : null,
            fiveHourMinPct: clampNullablePct(s.fiveHourMinPct),
            sevenDayMinPct: clampNullablePct(s.sevenDayMinPct),
          });
        }
        sanitizedTierMap[tierKey as ModelTierId] = slots;
      }
      if (Object.keys(sanitizedTierMap).length > 0) {
        domains[domKey as TierRoutingDomainId] = sanitizedTierMap;
      }
    }
  }

  for (const [domKey, defaultTierMap] of Object.entries(base.domains)) {
    const k = domKey as TierRoutingDomainId;
    if (!domains[k] && defaultTierMap) {
      domains[k] = defaultTierMap;
    }
  }

  return {
    defaultThresholds,
    domains,
    updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : now,
  };
}

function writeModelTierRoutingFile(dataDir: string, config: ModelTierRoutingConfig): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getTierRoutingFilePath(dirKey);
  const tmpPath = path.join(dirKey, `.${MODEL_TIER_ROUTING_FILENAME}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export function loadModelTierRouting(store: ThreePaceStore): ModelTierRoutingConfig {
  const filePath = getTierRoutingFilePath(store.dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      return sanitizeModelTierRoutingConfig(parsed, store.getSnapshot());
    }
  } catch {
    // fall through to default
  }
  return buildDefaultTierRoutingFromAa(store.getSnapshot());
}

export function saveModelTierRouting(store: ThreePaceStore, raw: unknown): ModelTierRoutingConfig {
  const source =
    raw && typeof raw === "object" && "config" in (raw as Record<string, unknown>) && (raw as Record<string, unknown>).config
      ? (raw as Record<string, unknown>).config
      : raw;
  const sanitized = sanitizeModelTierRoutingConfig(source, store.getSnapshot());
  sanitized.updatedAt = Date.now();
  writeModelTierRoutingFile(store.dataDir, sanitized);
  return sanitized;
}

export function resetModelTierRouting(store: ThreePaceStore): ModelTierRoutingConfig {
  const fresh = buildDefaultTierRoutingFromAa(store.getSnapshot());
  writeModelTierRoutingFile(store.dataDir, fresh);
  return fresh;
}

export function resolveModelForTier(
  store: ThreePaceStore,
  domain: TierRoutingDomainId | undefined,
  tier: ModelTierId,
  opts?: { engineStatuses?: EngineAccountStatus[] },
): { slot: ModelTierSlot | null; fallbackReason?: string } {
  const config = loadModelTierRouting(store);
  const domainSlots = domain && domain !== "default" ? config.domains[domain]?.[tier] : undefined;
  const defaultSlots = config.domains.default?.[tier] ?? [];
  const chain = domainSlots && domainSlots.length > 0 ? domainSlots : defaultSlots;
  if (chain.length === 0) {
    return { slot: null, fallbackReason: `未配置档位 ${tier} 的模型优先级链` };
  }

  const statuses = opts?.engineStatuses ?? getEngineStatuses(store.dataDir, store);
  const skippedReasons: string[] = [];

  for (const slot of chain) {
    const engineStatus =
      statuses.find((s) => s.engine === slot.engine) ??
      statuses.find((s) => enginesCompatible(s.engine, slot.engine));
    const accountQuota = slot.accountProfileId
      ? engineStatus?.accounts?.find((a) => a.id === slot.accountProfileId)?.quota
      : undefined;
    const quota = accountQuota ?? engineStatus?.quota;

    const fiveHourMin = slot.fiveHourMinPct ?? config.defaultThresholds.fiveHourMinPct;
    const sevenDayMin = slot.sevenDayMinPct ?? config.defaultThresholds.sevenDayMinPct;

    // Skip window checks for pay-as-you-go / API-key engines without fiveHourAvailable / sevenDayAvailable
    if (quota?.fiveHourAvailable && typeof quota.fiveHourLeftPct === "number" && quota.fiveHourLeftPct < fiveHourMin) {
      skippedReasons.push(`${slot.label} 5h配额不足 (${quota.fiveHourLeftPct}% < ${fiveHourMin}%)`);
      continue;
    }
    if (quota?.sevenDayAvailable && typeof quota.sevenDayLeftPct === "number" && quota.sevenDayLeftPct < sevenDayMin) {
      skippedReasons.push(`${slot.label} 7d配额不足 (${quota.sevenDayLeftPct}% < ${sevenDayMin}%)`);
      continue;
    }

    return {
      slot,
      ...(skippedReasons.length > 0 ? { fallbackReason: skippedReasons.join("；") } : {}),
    };
  }

  // All slots fell below threshold — gracefully return the first slot with a clear fallbackReason
  return {
    slot: chain[0]!,
    fallbackReason: `档位 ${tier} 所有候选均低于配额阈值（${skippedReasons.join("；")}），已回退首位 ${chain[0]!.label}`,
  };
}

export function resolveTopModelsForTier(
  store: ThreePaceStore,
  domain: TierRoutingDomainId | undefined,
  tier: ModelTierId,
  count = 3,
  opts?: { engineStatuses?: EngineAccountStatus[] },
): ModelTierSlot[] {
  const targetCount = Math.max(1, Math.min(6, Math.floor(count)));
  const config = loadModelTierRouting(store);
  const statuses = opts?.engineStatuses ?? getEngineStatuses(store.dataDir, store);

  const tierOrder: ModelTierId[] = [
    tier,
    ...(["flagship", "sub_flagship", "mainstream", "value"] as const).filter((t) => t !== tier),
  ];

  const rawCandidates: ModelTierSlot[] = [];
  for (const t of tierOrder) {
    const domSlots = domain && domain !== "default" ? config.domains[domain]?.[t] : undefined;
    if (domSlots?.length) rawCandidates.push(...domSlots);
    const defSlots = config.domains.default?.[t];
    if (defSlots?.length) rawCandidates.push(...defSlots);
  }

  // Deduplicate by stem preserving priority order
  const deduped: ModelTierSlot[] = [];
  const seenStems = new Set<string>();
  for (const slot of rawCandidates) {
    const stem = normalizeModelStem(slot.model);
    if (!stem || seenStems.has(stem)) continue;
    seenStems.add(stem);
    deduped.push(slot);
  }

  if (deduped.length === 0) return [];

  const getStatusForSlot = (slot: ModelTierSlot) =>
    statuses.find((s) => s.engine === slot.engine) ??
    statuses.find((s) => enginesCompatible(s.engine, slot.engine));

  const isSlotHealthy = (slot: ModelTierSlot): boolean => {
    const st = getStatusForSlot(slot);
    const accountQuota = slot.accountProfileId
      ? st?.accounts?.find((a) => a.id === slot.accountProfileId)?.quota
      : undefined;
    const quota = accountQuota ?? st?.quota;
    const fiveHourMin = slot.fiveHourMinPct ?? config.defaultThresholds.fiveHourMinPct;
    const sevenDayMin = slot.sevenDayMinPct ?? config.defaultThresholds.sevenDayMinPct;
    if (quota?.fiveHourAvailable && typeof quota.fiveHourLeftPct === "number" && quota.fiveHourLeftPct < fiveHourMin) {
      return false;
    }
    if (quota?.sevenDayAvailable && typeof quota.sevenDayLeftPct === "number" && quota.sevenDayLeftPct < sevenDayMin) {
      return false;
    }
    return true;
  };

  const isSlotConnected = (slot: ModelTierSlot): boolean => Boolean(getStatusForSlot(slot)?.available);

  // Rank candidates into connected+healthy, healthy, connected, rest — preserving priority order inside each bucket
  const ranked: ModelTierSlot[] = [
    ...deduped.filter((s) => isSlotConnected(s) && isSlotHealthy(s)),
    ...deduped.filter((s) => !isSlotConnected(s) && isSlotHealthy(s)),
    ...deduped.filter((s) => isSlotConnected(s) && !isSlotHealthy(s)),
    ...deduped.filter((s) => !isSlotConnected(s) && !isSlotHealthy(s)),
  ];

  const chosen: ModelTierSlot[] = [];
  const chosenStems = new Set<string>();
  const chosenFamilies = new Set<string>();

  // Pass 1: maximize cross-vendor / cross-family diversity (Anthropic / OpenAI / Google)
  for (const slot of ranked) {
    if (chosen.length >= targetCount) break;
    const stem = normalizeModelStem(slot.model);
    const family = detectModelFamily(slot.model, slot.engine);
    if (chosenStems.has(stem) || chosenFamilies.has(family)) continue;
    chosen.push(slot);
    chosenStems.add(stem);
    chosenFamilies.add(family);
  }

  // Pass 2: fill remaining slots with distinct model stems
  for (const slot of ranked) {
    if (chosen.length >= targetCount) break;
    const stem = normalizeModelStem(slot.model);
    if (chosenStems.has(stem)) continue;
    chosen.push(slot);
    chosenStems.add(stem);
  }

  return chosen;
}
