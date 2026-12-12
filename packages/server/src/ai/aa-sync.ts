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
  type WorkerDefaultTier,
  detectModelPlatform,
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
import { getModelScopedLeftPct } from "./quota-live.ts";

export const AA_INDEX_VERSION = "v5.0.2";

export const SUPPORTED_VENDORS = new Set<string>([
  "OpenAI",
  "Anthropic",
  "Google",
  "xAI",
  "DeepSeek",
  "Moonshot",
  "Alibaba",
  "Zhipu",
  "MiniMax",
  "Muse",
  "StepFun",
  "Tencent",
  "ByteDance",
]);

const VENDOR_ALIASES: Record<string, string> = {
  openai: "OpenAI",
  chatgpt: "OpenAI",
  anthropic: "Anthropic",
  claude: "Anthropic",
  google: "Google",
  "google deepmind": "Google",
  deepmind: "Google",
  gemini: "Google",
  xai: "xAI",
  "x.ai": "xAI",
  grok: "xAI",
  deepseek: "DeepSeek",
  "deepseek ai": "DeepSeek",
  moonshot: "Moonshot",
  "moonshot ai": "Moonshot",
  kimi: "Moonshot",
  alibaba: "Alibaba",
  "alibaba cloud": "Alibaba",
  "alibaba qwen": "Alibaba",
  qwen: "Alibaba",
  tongyi: "Alibaba",
  zhipu: "Zhipu",
  "zhipu ai": "Zhipu",
  zhipuai: "Zhipu",
  "z.ai": "Zhipu",
  zai: "Zhipu",
  bigmodel: "Zhipu",
  glm: "Zhipu",
  minimax: "MiniMax",
  "minimax ai": "MiniMax",
  hailuo: "MiniMax",
  muse: "Muse",
  "muse ai": "Muse",
  "muse.ai": "Muse",
  stepfun: "StepFun",
  "step fun": "StepFun",
  step: "StepFun",
  阶跃星辰: "StepFun",
  tencent: "Tencent",
  "tencent cloud": "Tencent",
  hunyuan: "Tencent",
  腾讯: "Tencent",
  腾讯混元: "Tencent",
  bytedance: "ByteDance",
  "byte dance": "ByteDance",
  doubao: "ByteDance",
  volcengine: "ByteDance",
  volces: "ByteDance",
  字节跳动: "ByteDance",
  豆包: "ByteDance",
};

export function normalizeVendorName(vendor?: string | null): string | null {
  if (typeof vendor !== "string") return null;
  const trimmed = vendor.trim();
  if (!trimmed) return null;
  if (SUPPORTED_VENDORS.has(trimmed)) return trimmed;
  const key = trimmed.toLowerCase().replace(/\s+/g, " ");
  if (VENDOR_ALIASES[key]) return VENDOR_ALIASES[key]!;
  if (key.includes("moonshot") || key.includes("kimi")) return "Moonshot";
  if (key.includes("zhipu") || key === "z.ai" || key.includes("z.ai") || key.includes("bigmodel")) return "Zhipu";
  if (key.includes("alibaba") || key.includes("qwen") || key.includes("tongyi")) return "Alibaba";
  if (key.includes("deepseek")) return "DeepSeek";
  if (key === "xai" || key.includes("x.ai") || key.includes("grok")) return "xAI";
  if (key.includes("anthropic")) return "Anthropic";
  if (key.includes("openai")) return "OpenAI";
  if (key.includes("google") || key.includes("deepmind")) return "Google";
  if (key.includes("minimax") || key.includes("hailuo")) return "MiniMax";
  if (key.includes("muse")) return "Muse";
  if (key.includes("stepfun") || key.includes("step fun") || key.includes("阶跃")) return "StepFun";
  if (key.includes("tencent") || key.includes("hunyuan") || key.includes("混元")) return "Tencent";
  if (key.includes("bytedance") || key.includes("doubao") || key.includes("volc") || key.includes("豆包")) return "ByteDance";
  return trimmed;
}

export function isSupportedVendor(vendor?: string | null): boolean {
  const normalized = normalizeVendorName(vendor);
  return Boolean(normalized && SUPPORTED_VENDORS.has(normalized));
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
 * Published Artificial Analysis Intelligence Index v5.0.2 leaderboard snapshot
 * across all 8 official platforms (OpenAI, Anthropic, Google, xAI, DeepSeek, Moonshot, Alibaba, Zhipu).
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
    pricePer1MUsd: 25.0,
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
    pricePer1MUsd: 15.0,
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
    pricePer1MUsd: 3.5,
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
    pricePer1MUsd: 15.0,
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
    pricePer1MUsd: 8.0,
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
    pricePer1MUsd: 10.0,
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
    pricePer1MUsd: 3.5,
    aaCostToRunUsd: 3.85,
    aaTimeMin: 15.1,
    aaTtftSec: 39.8,
    contextWindow: "1M",
  },
  {
    model: "grok-4-7",
    aaSlug: "grok-4-7",
    displayName: "Grok 4.7 (Max)",
    effortTier: "Max",
    vendor: "xAI",
    engine: "grok",
    aaIntelligence: 58,
    pricePer1MUsd: 6.0,
    aaCostToRunUsd: 4.85,
    aaTimeMin: 18.4,
    aaTtftSec: 74.2,
    contextWindow: "256k",
  },
  {
    model: "gpt-6.2-sol",
    aaSlug: "gpt-6-2-sol",
    displayName: "GPT-6.2 Sol (Max)",
    effortTier: "Max",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 57,
    pricePer1MUsd: 3.0,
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
    pricePer1MUsd: 10.0,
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
    pricePer1MUsd: 15.0,
    aaCostToRunUsd: 1.32,
    aaTimeMin: 7.4,
    aaTtftSec: 58.6,
    contextWindow: "1M",
  },
  {
    model: "deepseek-v4-pro",
    aaSlug: "deepseek-v4-pro",
    displayName: "DeepSeek V4 Pro (Max)",
    effortTier: "Max",
    vendor: "DeepSeek",
    engine: "deepseek",
    aaIntelligence: 56,
    pricePer1MUsd: 2.0,
    aaCostToRunUsd: 0.86,
    aaTimeMin: 14.2,
    aaTtftSec: 54.6,
    contextWindow: "256k",
  },
  {
    model: "claude-sonnet-5-5",
    aaSlug: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5 (Max)",
    effortTier: "Max",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 55,
    pricePer1MUsd: 4.0,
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
    pricePer1MUsd: 3.5,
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
    pricePer1MUsd: 3.0,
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
    pricePer1MUsd: 0.75,
    aaCostToRunUsd: 3.16,
    aaTimeMin: 15.9,
    aaTtftSec: 45.56,
    contextWindow: "1M",
  },
  {
    model: "kimi-k3-1-pro",
    aaSlug: "kimi-k3-1-pro",
    displayName: "Kimi K3.1 Pro (Max)",
    effortTier: "Max",
    vendor: "Moonshot",
    engine: "kimi",
    aaIntelligence: 54,
    pricePer1MUsd: 2.4,
    aaCostToRunUsd: 1.48,
    aaTimeMin: 16.5,
    aaTtftSec: 62.1,
    contextWindow: "256k",
  },
  {
    model: "claude-opus-5-5",
    aaSlug: "claude-opus-5-5-medium",
    displayName: "Claude Opus 5.5 (Medium)",
    effortTier: "Medium",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 53,
    pricePer1MUsd: 10.0,
    aaCostToRunUsd: 3.42,
    aaTimeMin: 10.2,
    aaTtftSec: 92.5,
    contextWindow: "1M",
  },
  {
    model: "qwen4-max",
    aaSlug: "qwen4-max",
    displayName: "Qwen4 Max",
    effortTier: null,
    vendor: "Alibaba",
    engine: "qwen",
    aaIntelligence: 53,
    pricePer1MUsd: 2.5,
    aaCostToRunUsd: 1.32,
    aaTimeMin: 15.8,
    aaTtftSec: 65.08,
    contextWindow: "984k",
  },
  {
    model: "glm-5-3",
    aaSlug: "glm-5-3",
    displayName: "GLM-5.3 (Max)",
    effortTier: "Max",
    vendor: "Zhipu",
    engine: "glm",
    aaIntelligence: 52,
    pricePer1MUsd: 2.2,
    aaCostToRunUsd: 1.18,
    aaTimeMin: 14.9,
    aaTtftSec: 58.4,
    contextWindow: "256k",
  },
  {
    model: "doubao-seed-2.0-pro",
    aaSlug: "doubao-seed-2-0-pro",
    displayName: "Doubao Seed 2.0 Pro (Max)",
    effortTier: "Max",
    vendor: "ByteDance",
    engine: "doubao",
    aaIntelligence: 53,
    pricePer1MUsd: 2.0,
    aaCostToRunUsd: 1.08,
    aaTimeMin: 13.8,
    aaTtftSec: 49.2,
    contextWindow: "256k",
  },
  {
    model: "minimax-m3.1-pro",
    aaSlug: "minimax-m3-1-pro",
    displayName: "MiniMax M3.1 Pro (Max)",
    effortTier: "Max",
    vendor: "MiniMax",
    engine: "minimax",
    aaIntelligence: 52,
    pricePer1MUsd: 1.8,
    aaCostToRunUsd: 0.98,
    aaTimeMin: 14.1,
    aaTtftSec: 51.6,
    contextWindow: "1M",
  },
  {
    model: "step-5",
    aaSlug: "step-5",
    displayName: "Step-5 (Max)",
    effortTier: "Max",
    vendor: "StepFun",
    engine: "step",
    aaIntelligence: 51,
    pricePer1MUsd: 2.1,
    aaCostToRunUsd: 1.12,
    aaTimeMin: 15.2,
    aaTtftSec: 55.4,
    contextWindow: "256k",
  },
  {
    model: "hunyuan-t1",
    aaSlug: "hunyuan-t1",
    displayName: "Hunyuan T1 (Max)",
    effortTier: "Max",
    vendor: "Tencent",
    engine: "hunyuan",
    aaIntelligence: 51,
    pricePer1MUsd: 1.9,
    aaCostToRunUsd: 1.04,
    aaTimeMin: 14.6,
    aaTtftSec: 52.8,
    contextWindow: "256k",
  },
  {
    model: "muse-wonder",
    aaSlug: "muse-wonder",
    displayName: "Muse Wonder (Max)",
    effortTier: "Max",
    vendor: "Muse",
    engine: "muse",
    aaIntelligence: 50,
    pricePer1MUsd: 2.2,
    aaCostToRunUsd: 1.15,
    aaTimeMin: 13.5,
    aaTtftSec: 47.9,
    contextWindow: "256k",
  },
  {
    model: "gpt-6.1-terra",
    aaSlug: "gpt-6-1-terra",
    displayName: "GPT-6.1 Terra (Max)",
    effortTier: "Max",
    vendor: "OpenAI",
    engine: "codex",
    aaIntelligence: 51,
    pricePer1MUsd: 1.0,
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
    pricePer1MUsd: 3.0,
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
    pricePer1MUsd: 6.0,
    aaCostToRunUsd: 7.06,
    aaTimeMin: 24.5,
    aaTtftSec: 33.73,
    contextWindow: "1M",
  },
  {
    model: "grok-4-7-mini",
    aaSlug: "grok-4-7-mini",
    displayName: "Grok 4.7 Mini (High)",
    effortTier: "High",
    vendor: "xAI",
    engine: "grok",
    aaIntelligence: 46,
    pricePer1MUsd: 0.6,
    aaCostToRunUsd: 0.48,
    aaTimeMin: 9.2,
    aaTtftSec: 28.4,
    contextWindow: "256k",
  },
  {
    model: "deepseek-v4-lite",
    aaSlug: "deepseek-v4-lite",
    displayName: "DeepSeek V4 Lite (High)",
    effortTier: "High",
    vendor: "DeepSeek",
    engine: "deepseek",
    aaIntelligence: 44,
    pricePer1MUsd: 0.4,
    aaCostToRunUsd: 0.24,
    aaTimeMin: 8.6,
    aaTtftSec: 24.1,
    contextWindow: "256k",
  },
  {
    model: "kimi-k3-flash",
    aaSlug: "kimi-k3-flash",
    displayName: "Kimi K3 Flash (High)",
    effortTier: "High",
    vendor: "Moonshot",
    engine: "kimi",
    aaIntelligence: 42,
    pricePer1MUsd: 0.5,
    aaCostToRunUsd: 0.31,
    aaTimeMin: 8.1,
    aaTtftSec: 21.5,
    contextWindow: "256k",
  },
  {
    model: "qwen4-flash",
    aaSlug: "qwen4-flash",
    displayName: "Qwen4 Flash (High)",
    effortTier: "High",
    vendor: "Alibaba",
    engine: "qwen",
    aaIntelligence: 41,
    pricePer1MUsd: 0.35,
    aaCostToRunUsd: 0.22,
    aaTimeMin: 7.4,
    aaTtftSec: 19.8,
    contextWindow: "256k",
  },
  {
    model: "glm-5-3-flash",
    aaSlug: "glm-5-3-flash",
    displayName: "GLM-5.3 Flash (High)",
    effortTier: "High",
    vendor: "Zhipu",
    engine: "glm",
    aaIntelligence: 40,
    pricePer1MUsd: 0.3,
    aaCostToRunUsd: 0.19,
    aaTimeMin: 7.2,
    aaTtftSec: 18.6,
    contextWindow: "256k",
  },
  {
    model: "doubao-seed-2.0-lite",
    aaSlug: "doubao-seed-2-0-lite",
    displayName: "Doubao Seed 2.0 Lite (High)",
    effortTier: "High",
    vendor: "ByteDance",
    engine: "doubao",
    aaIntelligence: 43,
    pricePer1MUsd: 0.35,
    aaCostToRunUsd: 0.21,
    aaTimeMin: 7.5,
    aaTtftSec: 19.2,
    contextWindow: "256k",
  },
  {
    model: "minimax-m3.1-flash",
    aaSlug: "minimax-m3-1-flash",
    displayName: "MiniMax M3.1 Flash (High)",
    effortTier: "High",
    vendor: "MiniMax",
    engine: "minimax",
    aaIntelligence: 42,
    pricePer1MUsd: 0.3,
    aaCostToRunUsd: 0.18,
    aaTimeMin: 7.1,
    aaTtftSec: 17.8,
    contextWindow: "1M",
  },
  {
    model: "step-5-mini",
    aaSlug: "step-5-mini",
    displayName: "Step-5 Mini (High)",
    effortTier: "High",
    vendor: "StepFun",
    engine: "step",
    aaIntelligence: 41,
    pricePer1MUsd: 0.35,
    aaCostToRunUsd: 0.22,
    aaTimeMin: 7.4,
    aaTtftSec: 20.1,
    contextWindow: "256k",
  },
  {
    model: "hunyuan-turbo-s",
    aaSlug: "hunyuan-turbo-s",
    displayName: "Hunyuan Turbo S (High)",
    effortTier: "High",
    vendor: "Tencent",
    engine: "hunyuan",
    aaIntelligence: 40,
    pricePer1MUsd: 0.3,
    aaCostToRunUsd: 0.2,
    aaTimeMin: 7.0,
    aaTtftSec: 18.4,
    contextWindow: "256k",
  },
  {
    model: "muse-spark",
    aaSlug: "muse-spark",
    displayName: "Muse Spark (High)",
    effortTier: "High",
    vendor: "Muse",
    engine: "muse",
    aaIntelligence: 39,
    pricePer1MUsd: 0.4,
    aaCostToRunUsd: 0.23,
    aaTimeMin: 6.9,
    aaTtftSec: 17.5,
    contextWindow: "256k",
  },
  {
    model: "claude-haiku-5-5",
    aaSlug: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5 (Max)",
    effortTier: "Max",
    vendor: "Anthropic",
    engine: "claude",
    aaIntelligence: 37,
    pricePer1MUsd: 0.8,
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
    pricePer1MUsd: 0.3,
    aaCostToRunUsd: 0.15,
    aaTimeMin: 8.8,
    aaTtftSec: 56.81,
    contextWindow: "1M",
  },
];

export const MODEL_TIER_RANK: Record<ModelTierId, number> = {
  value: 0,
  mainstream: 1,
  sub_flagship: 2,
  flagship: 3,
};

/**
 * Upward Competition Rule:
 * Low-price models CAN compete upward in higher tiers;
 * expensive models CANNOT invade lower tiers.
 * - flagship accepts: flagship, sub_flagship, mainstream, value
 * - sub_flagship accepts: sub_flagship, mainstream, value
 * - mainstream accepts: mainstream, value
 * - value accepts: value only
 */
export function canModelCompeteInTier(baseTier: ModelTierId, targetTier: ModelTierId): boolean {
  return MODEL_TIER_RANK[baseTier] <= MODEL_TIER_RANK[targetTier];
}

function getSeedPriceByModelStem(model: string): number | null {
  const stem = normalizeModelStem(model);
  if (!stem) return null;
  for (const row of REAL_AA_V5_SEED) {
    if (normalizeModelStem(row.model) === stem && typeof row.pricePer1MUsd === "number") {
      return row.pricePer1MUsd;
    }
  }
  return null;
}

/**
 * Base Price Tier derivation:
 * 1) Explicit anchor model overrides (always honored regardless of temporary AA price quirks)
 * 2) Strict API blended price ($/1M tokens) thresholds:
 *    - flagship:     >= $12 / 1M
 *    - sub_flagship: >= $5 and < $12 / 1M
 *    - mainstream:   >= $1.5 and < $5 / 1M
 *    - value:        < $1.5 / 1M
 */
export function deriveModelPriceTier(model: string, pricePer1MUsd?: number | null): ModelTierId {
  const m = (model ?? "").trim().toLowerCase();

  // 1) Explicit value anchors (check lightweight suffixes before base family prefixes)
  if (
    /gemini[-_\s.]*4[-_\s.]*hydrogen/.test(m) ||
    /gpt[-_\s.]*6\.?1[-_\s.]*terra/.test(m) ||
    /(?:^|[-_\s.])terra(?:$|[-_\s.\d])/.test(m) ||
    /gpt[-_\s.]*6[-_\s.]*luna/.test(m) ||
    /(?:^|[-_\s.])luna(?:$|[-_\s.\d])/.test(m) ||
    /claude[-_\s.]*haiku/.test(m) ||
    /(?:^|[-_\s.])haiku(?:$|[-_\s.\d])/.test(m) ||
    /(?:^|[-_\s.])(flash|mini|lite)(?:$|[-_\s.\d])/.test(m)
  ) {
    return "value";
  }

  // 2) Explicit flagship anchors
  if (
    /claude[-_\s.]*fable/.test(m) ||
    /(?:^|[-_\s.])fable(?:$|[-_\s.\d])/.test(m) ||
    /gpt[-_\s.]*6(?:\.?2)?[-_\s.]*astra/.test(m) ||
    /(?:^|[-_\s.])astra(?:$|[-_\s.\d])/.test(m)
  ) {
    return "flagship";
  }

  // 3) Explicit sub_flagship anchors
  if (
    /gemini[-_\s.]*4[-_\s.]*carbon/.test(m) ||
    /(?:^|[-_\s.])carbon(?:$|[-_\s.\d])/.test(m) ||
    /gemini[-_\s.]*4[-_\s.]*argon/.test(m) ||
    /(?:^|[-_\s.])argon(?:$|[-_\s.\d])/.test(m) ||
    /claude[-_\s.]*opus/.test(m) ||
    /(?:^|[-_\s.])opus(?:$|[-_\s.\d])/.test(m) ||
    /grok[-_\s.]*4[-_\s.]*7/.test(m)
  ) {
    return "sub_flagship";
  }

  // 4) Explicit mainstream anchors
  if (
    /gpt[-_\s.]*6\.?2[-_\s.]*sol/.test(m) ||
    /(?:^|[-_\s.])sol(?:$|[-_\s.\d])/.test(m) ||
    /gemini[-_\s.]*4[-_\s.]*neon/.test(m) ||
    /(?:^|[-_\s.])neon(?:$|[-_\s.\d])/.test(m) ||
    /claude[-_\s.]*sonnet/.test(m) ||
    /(?:^|[-_\s.])sonnet(?:$|[-_\s.\d])/.test(m) ||
    /kimi[-_\s.]*k3/.test(m) ||
    /qwen\d*[-_\s.]*max/.test(m) ||
    /glm[-_\s.]*5[-_\s.]*3/.test(m) ||
    /deepseek[-_\s.]*v4[-_\s.]*pro/.test(m)
  ) {
    return "mainstream";
  }

  // 5) Price threshold classification for all other models
  const effectivePrice =
    typeof pricePer1MUsd === "number" && Number.isFinite(pricePer1MUsd) && pricePer1MUsd >= 0
      ? pricePer1MUsd
      : getSeedPriceByModelStem(model);

  if (effectivePrice !== null) {
    if (effectivePrice >= 12) return "flagship";
    if (effectivePrice >= 5) return "sub_flagship";
    if (effectivePrice >= 1.5) return "mainstream";
    return "value";
  }

  return "mainstream";
}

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
  if (models.some((m) => !m.priceTier)) return true;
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
  const normalizedCreator = normalizeVendorName(creator);
  const blob = `${slug} ${displayName} ${creator}`.toLowerCase();

  if (/(claude|fable|opus|sonnet|haiku|anthropic)/.test(blob)) {
    return { vendor: "Anthropic", engine: "claude" };
  }
  if (/(^|\b)(gpt|o1|o3|o4|codex|openai)(\b|[-_\d])/.test(blob)) {
    return { vendor: "OpenAI", engine: "codex" };
  }
  if (/(gemini|gemma|google|deepmind)/.test(blob)) {
    return { vendor: "Google", engine: "gemini" };
  }
  if (/(grok|\bx\.?ai\b)/.test(blob) || normalizedCreator === "xAI") {
    return { vendor: "xAI", engine: "grok" };
  }
  if (/(deepseek)/.test(blob) || normalizedCreator === "DeepSeek") {
    return { vendor: "DeepSeek", engine: "deepseek" };
  }
  if (/(kimi|moonshot)/.test(blob) || normalizedCreator === "Moonshot") {
    return { vendor: "Moonshot", engine: "kimi" };
  }
  if (/(qwen|alibaba|qwq|tongyi)/.test(blob) || normalizedCreator === "Alibaba") {
    return { vendor: "Alibaba", engine: "qwen" };
  }
  if (/(glm|zhipu|chatglm|\bz\.ai\b|bigmodel)/.test(blob) || normalizedCreator === "Zhipu") {
    return { vendor: "Zhipu", engine: "glm" };
  }
  if (/(minimax|hailuo)/.test(blob) || normalizedCreator === "MiniMax") {
    return { vendor: "MiniMax", engine: "minimax" };
  }
  if (/(muse[-\s]?(?:wonder|spark|\d)|\bmuse\b)/.test(blob) || normalizedCreator === "Muse") {
    return { vendor: "Muse", engine: "muse" };
  }
  if (/(step[-\s]?\d|stepfun|阶跃)/.test(blob) || normalizedCreator === "StepFun") {
    return { vendor: "StepFun", engine: "step" };
  }
  if (/(hunyuan|hy4|tencent|混元)/.test(blob) || normalizedCreator === "Tencent") {
    return { vendor: "Tencent", engine: "hunyuan" };
  }
  if (/(doubao|bytedance|volces|volcengine|seed[-\s]?2|豆包)/.test(blob) || normalizedCreator === "ByteDance") {
    return { vendor: "ByteDance", engine: "doubao" };
  }
  if (/(llama|meta)/.test(blob)) {
    return { vendor: "Meta", engine: "openai" };
  }
  if (/(mistral|codestral|pixtral)/.test(blob)) {
    return { vendor: "Mistral", engine: "openai" };
  }
  return { vendor: normalizedCreator || creator || "Other", engine: "openai" };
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
    const inputPriceRaw =
      extractNumberOrNull(pricing.price_1m_input_tokens) ??
      extractNumberOrNull(pricing.input_price_per_1m) ??
      extractNumberOrNull(item.price_1m_input_tokens);
    const outputPriceRaw =
      extractNumberOrNull(pricing.price_1m_output_tokens) ??
      extractNumberOrNull(pricing.output_price_per_1m) ??
      extractNumberOrNull(item.price_1m_output_tokens);
    const computedBlendedPrice =
      inputPriceRaw !== null && outputPriceRaw !== null
        ? (3 * inputPriceRaw + outputPriceRaw) / 4
        : null;
    const priceRaw =
      extractNumberOrNull(item.pricePer1MUsd) ??
      extractNumberOrNull(pricing.price_1m_blended_3_to_1) ??
      extractNumberOrNull(item.price_per_1m_usd) ??
      computedBlendedPrice;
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
    const supportedRows = parsed.rows
      .filter((r) => {
        if (!r || typeof r !== "object") return false;
        const inferredVendor =
          normalizeVendorName(r.vendor) ??
          inferVendorAndEngine(r.aaSlug ?? r.model ?? "", r.displayName ?? "", r.vendor).vendor;
        return SUPPORTED_VENDORS.has(inferredVendor);
      })
      .map((r) => {
        const inferred = inferVendorAndEngine(r.aaSlug ?? r.model ?? "", r.displayName ?? "", r.vendor);
        const normalizedVendor = normalizeVendorName(r.vendor) ?? inferred.vendor;
        const effectiveEngine =
          r.engine === "openai" && inferred.engine !== "openai" && inferred.engine !== "codex"
            ? inferred.engine
            : (r.engine ?? inferred.engine);
        return {
          ...r,
          vendor: normalizedVendor,
          engine: effectiveEngine,
        };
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
    for (const gptModel of ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"]) {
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
    const resolvedVendor = normalizeVendorName(row.vendor) ?? inferred.vendor;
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
    const rowEngineNormalized =
      row.engine === "openai" && inferred.engine !== "openai" && inferred.engine !== "codex"
        ? inferred.engine
        : row.engine;
    const effectiveEngine = localEngine ?? rowEngineNormalized ?? inferred.engine;
    const localTasksCount = prev?.localTasksCount ?? 0;
    const localApprovalRate = prev?.localApprovalRate ?? 1.0;
    const avgDurationSec =
      localTasksCount > 0 && prev?.avgDurationSec
        ? prev.avgDurationSec
        : row.aaTimeMin !== null
          ? Number((row.aaTimeMin * 60).toFixed(1))
          : 0;
    const costPerTaskUsd = row.aaCostToRunUsd ?? prev?.costPerTaskUsd ?? 0;
    const resolvedPricePer1MUsd =
      row.pricePer1MUsd !== null && row.pricePer1MUsd !== undefined
        ? row.pricePer1MUsd
        : getSeedPriceByModelStem(row.model);
    const priceTier = deriveModelPriceTier(row.model, resolvedPricePer1MUsd);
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
      ...(resolvedPricePer1MUsd !== null && resolvedPricePer1MUsd !== undefined ? { pricePer1MUsd: resolvedPricePer1MUsd } : {}),
      priceTier,
      aaCostToRunUsd: row.aaCostToRunUsd,
      aaTimeMin: row.aaTimeMin,
      aaTtftSec: row.aaTtftSec,
      contextWindow: row.contextWindow,
      vendor: resolvedVendor,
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

  // Append extra locally discovered CLI/API models NOT on the AA leaderboard with aaIntelligence: null (strictly 8 official vendors)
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
      const resolvedPricePer1MUsd = getSeedPriceByModelStem(opt.id);
      const priceTier = deriveModelPriceTier(opt.id, resolvedPricePer1MUsd);

      out.push({
        id: prev?.id || `mdl_${opt.id.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}` || makeId("mdl"),
        engine: effectiveEngine,
        model: opt.id,
        displayName: opt.label || formatModelDisplayName(opt.id),
        aaIntelligence: null,
        aaCoding: 0,
        ...(resolvedPricePer1MUsd !== null ? { pricePer1MUsd: resolvedPricePer1MUsd } : {}),
        priceTier,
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
  "grok",
  "deepseek",
  "kimi",
  "qwen",
  "glm",
  "minimax",
  "muse",
  "step",
  "hunyuan",
  "doubao",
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
  if (s === "flagship" || s === "heavy" || s === "t1") return "flagship";
  if (s === "sub_flagship" || s === "balanced" || s === "t2") return "sub_flagship";
  if (s === "mainstream" || s === "t3") return "mainstream";
  if (s === "value" || s === "light" || s === "t4") return "value";
  return null;
}

const COMPLEX_WORKER_TASK_RE =
  /(?:architect|architecture|refactor|debug|root\s*cause|audit|security|algorithm|system\s*design|migration|performance|optimi[sz]e|full\s*test|code\s*review|implement|brochure|whitepaper|strategy|架构|重构|排查|根因|审计|安全|算法|系统设计|迁移|性能优化|全量测试|代码审查|深度分析|核心实现|设计方案|修复\s*bug|修复问题|手册|方案)/i;

const LIGHT_WORKER_TASK_RE =
  /(?:format|translate|summari[sz]e|rename|typo|list\s+files|check\s+status|extract|copy|lookup|fetch\s+title|simple\s+check|翻译|摘要|总结|润色|整理列表|格式化|简单查询|检索|提取|核对|检查状态|重命名|错别字|列出)/i;

export type WorkerTaskComplexity = "complex" | "medium" | "light";

export function classifyWorkerTaskComplexity(taskText: string): WorkerTaskComplexity {
  const clean = (taskText || "").trim();
  if (!clean) return "medium";
  if (COMPLEX_WORKER_TASK_RE.test(clean) || clean.length >= 360) {
    return "complex";
  }
  if (LIGHT_WORKER_TASK_RE.test(clean) && clean.length < 220) {
    return "light";
  }
  return "medium";
}

/**
 * Resolve the adaptive ModelTierId for an ephemeral worker using the user's configured
 * `workerDefaultTier` ("T1" | "T2" | "T3" | "T4", default "T3") as baseline gravity/floor:
 * - T1 (旗舰): complex/medium -> flagship (T1), light -> sub_flagship (T2) (NEVER drops to value/T4)
 * - T2 (次旗舰): complex -> flagship (T1), medium -> sub_flagship (T2), light -> mainstream (T3) (NEVER drops to value/T4)
 * - T3 (主力, default): complex -> sub_flagship (T2), medium -> mainstream (T3), light -> value (T4)
 * - T4 (轻量): default value (T4), complex bumps up to mainstream (T3)
 */
export function resolveAdaptiveWorkerTier(
  baseline: WorkerDefaultTier | null | undefined,
  taskText: string,
  explicitTier?: ModelTierId | null,
): ModelTierId {
  const effectiveBaseline: WorkerDefaultTier =
    baseline === "T1" || baseline === "T2" || baseline === "T3" || baseline === "T4" ? baseline : "T3";

  if (explicitTier) {
    if ((effectiveBaseline === "T1" || effectiveBaseline === "T2") && explicitTier === "value") {
      return "mainstream";
    }
    return explicitTier;
  }

  const complexity = classifyWorkerTaskComplexity(taskText);
  switch (effectiveBaseline) {
    case "T1":
      return complexity === "light" ? "sub_flagship" : "flagship";
    case "T2":
      if (complexity === "complex") return "flagship";
      if (complexity === "light") return "mainstream";
      return "sub_flagship";
    case "T3":
      if (complexity === "complex") return "sub_flagship";
      if (complexity === "light") return "value";
      return "mainstream";
    case "T4":
      return complexity === "complex" ? "mainstream" : "value";
  }
}

export interface TierCandidateEntry {
  engine: AiEngineId;
  model: string;
  displayName: string;
  vendor?: string | null;
  aaIntelligence: number | null;
  aaCoding?: number | null;
  pricePer1MUsd?: number | null;
  priceTier?: ModelTierId | null;
  aaCostToRunUsd?: number | null;
}

function getDomainVendorBonus(
  domainKey: Exclude<TierRoutingDomainId, "overall">,
  vendor: string,
): number {
  if (domainKey === "default") return 0;
  if (domainKey === "frontend") {
    if (vendor === "Google") return 5;
    if (vendor === "Anthropic" || vendor === "Alibaba") return 1;
    return 0;
  }
  if (domainKey === "backend") {
    if (vendor === "OpenAI") return 5;
    if (vendor === "DeepSeek") return 4;
    if (vendor === "xAI") return 1;
    return 0;
  }
  if (domainKey === "mobile") {
    if (vendor === "Anthropic") return 4;
    if (vendor === "Google") return 2;
    return 0;
  }
  if (domainKey === "debug") {
    if (vendor === "OpenAI") return 4;
    if (vendor === "DeepSeek") return 4;
    if (vendor === "Anthropic") return 2;
    return 0;
  }
  if (domainKey === "docs") {
    if (vendor === "Anthropic") return 4;
    if (vendor === "Moonshot") return 3;
    if (vendor === "Google" || vendor === "Alibaba" || vendor === "Zhipu" || vendor === "MiniMax" || vendor === "ByteDance" || vendor === "Tencent") return 2;
    if (vendor === "StepFun" || vendor === "Muse") return 1;
    return 0;
  }
  return 0;
}

/**
 * List and rank all models eligible to compete in `targetTier` for `domainKey`
 * under the Upward Competition Rule:
 * - Only models with `canModelCompeteInTier(baseTier, targetTier)` are eligible.
 * - Ranked by AA score (+ modest domain affinity for specialized domains; strictly pure AA score for `default`).
 */
export function listEligibleModelsForTier<T extends TierCandidateEntry>(
  models: readonly T[],
  targetTier: ModelTierId,
  domainKey: Exclude<TierRoutingDomainId, "overall"> = "default",
): Array<T & { resolvedVendor: string; baseTier: ModelTierId }> {
  const dedupedByStem = new Map<string, T & { resolvedVendor: string; baseTier: ModelTierId }>();

  for (const entry of models) {
    if (typeof entry.model !== "string" || !entry.model.trim()) continue;
    const inferred = inferVendorAndEngine(entry.model, entry.displayName, entry.vendor);
    const resolvedVendor = normalizeVendorName(entry.vendor) ?? inferred.vendor;
    if (!SUPPORTED_VENDORS.has(resolvedVendor)) continue;
    const baseTier = entry.priceTier ?? deriveModelPriceTier(entry.model, entry.pricePer1MUsd);
    if (!canModelCompeteInTier(baseTier, targetTier)) continue;

    const stem = normalizeModelStem(entry.model);
    if (!stem) continue;
    const existing = dedupedByStem.get(stem);
    if (!existing || (entry.aaIntelligence ?? -1) > (existing.aaIntelligence ?? -1)) {
      dedupedByStem.set(stem, { ...entry, resolvedVendor, baseTier });
    }
  }

  const eligible = Array.from(dedupedByStem.values());
  const scored = eligible.filter((e) => typeof e.aaIntelligence === "number");
  const pool = scored.length > 0 ? scored : eligible;

  return pool.sort((a, b) => {
    const scoreA = (a.aaIntelligence ?? -1) + getDomainVendorBonus(domainKey, a.resolvedVendor);
    const scoreB = (b.aaIntelligence ?? -1) + getDomainVendorBonus(domainKey, b.resolvedVendor);
    if (scoreB !== scoreA) return scoreB - scoreA;
    const rawAaDiff = (b.aaIntelligence ?? -1) - (a.aaIntelligence ?? -1);
    if (rawAaDiff !== 0) return rawAaDiff;
    const codingDiff = (b.aaCoding ?? -1) - (a.aaCoding ?? -1);
    if (codingDiff !== 0) return codingDiff;
    const priceA = a.pricePer1MUsd ?? getSeedPriceByModelStem(a.model) ?? Number.POSITIVE_INFINITY;
    const priceB = b.pricePer1MUsd ?? getSeedPriceByModelStem(b.model) ?? Number.POSITIVE_INFINITY;
    if (priceA !== priceB) return priceA - priceB;
    return a.model.localeCompare(b.model);
  });
}

export function buildDefaultTierRoutingFromAa(
  snap?: (Partial<AppBootstrapSnapshot> & { modelBenchmarks?: ModelBenchmarkEntry[] }) | null,
): ModelTierRoutingConfig {
  const now = Date.now();
  const rawEntries: TierCandidateEntry[] =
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
            aaCoding: r.aaCoding,
            pricePer1MUsd: r.pricePer1MUsd,
            priceTier: deriveModelPriceTier(r.model, r.pricePer1MUsd),
            aaCostToRunUsd: r.aaCostToRunUsd,
          }));

  const toSlots = (
    domainKey: string,
    tier: ModelTierId,
    list: readonly (TierCandidateEntry & { resolvedVendor: string; baseTier: ModelTierId })[],
  ): ModelTierSlot[] =>
    list.slice(0, 6).map((item, idx) => {
      const inferred = inferVendorAndEngine(item.model, item.displayName, item.vendor);
      const engine =
        VALID_AI_ENGINES.has(item.engine) &&
        !(item.engine === "openai" && inferred.engine !== "openai" && inferred.engine !== "codex")
          ? item.engine
          : inferred.engine;
      return {
        id: `tier_${domainKey}_${tier}_${idx + 1}_${item.model.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`,
        engine,
        model: item.model,
        label: stripEffortParen(item.displayName) || formatModelDisplayName(item.model),
        accountProfileId: null,
        fiveHourMinPct: null,
        sevenDayMinPct: null,
      };
    });

  const domains: ModelTierRoutingConfig["domains"] = {};
  for (const domKey of ["default", "frontend", "backend", "mobile", "debug", "docs"] as const) {
    domains[domKey] = {
      flagship: toSlots(domKey, "flagship", listEligibleModelsForTier(rawEntries, "flagship", domKey)),
      sub_flagship: toSlots(domKey, "sub_flagship", listEligibleModelsForTier(rawEntries, "sub_flagship", domKey)),
      mainstream: toSlots(domKey, "mainstream", listEligibleModelsForTier(rawEntries, "mainstream", domKey)),
      value: toSlots(domKey, "value", listEligibleModelsForTier(rawEntries, "value", domKey)),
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

export const buildDefaultModelTierRouting = buildDefaultTierRoutingFromAa;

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
    const scopedQuota = getModelScopedLeftPct(quota, slot.model);
    if (scopedQuota && (scopedQuota.leftPct <= 0 || scopedQuota.leftPct < sevenDayMin)) {
      skippedReasons.push(
        `${slot.label} ${scopedQuota.matchedName}配额不足 (${scopedQuota.leftPct}% < ${sevenDayMin}%)`,
      );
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

  // Strictly respect upward competition: only consider `tier` and lower tiers (never let expensive tiers invade lower tiers)
  const tierOrder: ModelTierId[] = [
    tier,
    ...(["flagship", "sub_flagship", "mainstream", "value"] as const).filter(
      (t) => t !== tier && canModelCompeteInTier(t, tier),
    ),
  ];

  const rawCandidates: ModelTierSlot[] = [];
  for (const t of tierOrder) {
    const domSlots = domain && domain !== "default" ? config.domains[domain]?.[t] : undefined;
    if (domSlots?.length) rawCandidates.push(...domSlots);
    const defSlots = config.domains.default?.[t];
    if (defSlots?.length) rawCandidates.push(...defSlots);
  }

  if (rawCandidates.length === 0) return [];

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
    const scopedQuota = getModelScopedLeftPct(quota, slot.model);
    if (scopedQuota && (scopedQuota.leftPct <= 0 || scopedQuota.leftPct < sevenDayMin)) {
      return false;
    }
    return true;
  };

  const isSlotConnected = (slot: ModelTierSlot): boolean => Boolean(getStatusForSlot(slot)?.available);

  // Rank candidates BEFORE deduplicating by model stem so a healthy backup account for the same model
  // always beats an exhausted primary account instead of getting deduplicated away.
  const rankedRaw: ModelTierSlot[] = [
    ...rawCandidates.filter((s) => isSlotConnected(s) && isSlotHealthy(s)),
    ...rawCandidates.filter((s) => !isSlotConnected(s) && isSlotHealthy(s)),
    ...rawCandidates.filter((s) => isSlotConnected(s) && !isSlotHealthy(s)),
    ...rawCandidates.filter((s) => !isSlotConnected(s) && !isSlotHealthy(s)),
  ];

  // Deduplicate by stem preserving ranked priority order
  const ranked: ModelTierSlot[] = [];
  const seenStems = new Set<string>();
  for (const slot of rankedRaw) {
    const stem = normalizeModelStem(slot.model);
    if (!stem || seenStems.has(stem)) continue;
    seenStems.add(stem);
    ranked.push(slot);
  }

  const chosen: ModelTierSlot[] = [];
  const chosenStems = new Set<string>();
  const chosenFamilies = new Set<string>();

  // Pass 1: maximize cross-platform diversity across all 8 official platforms
  for (const slot of ranked) {
    if (chosen.length >= targetCount) break;
    const stem = normalizeModelStem(slot.model);
    const platform = detectModelPlatform(slot.model, slot.engine);
    if (chosenStems.has(stem) || chosenFamilies.has(platform)) continue;
    chosen.push(slot);
    chosenStems.add(stem);
    chosenFamilies.add(platform);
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
