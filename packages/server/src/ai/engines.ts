import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AccountQuotaGuard,
  AiEngineId,
  Bot,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineModelOption,
  EngineQuotaReading,
  Message,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import {
  clearLiveQuotaCache,
  computeClaudeKeychainServiceName,
  deleteLiveQuotaCacheEntry,
  ensureMacKeychainSymlinkInProfileDir,
  extractCodexJwtSubscriptionMeta,
  getCachedLiveQuota,
  getModelScopedLeftPct,
  hydrateLiveQuotaCache,
  invalidateLiveQuotaCache,
  refreshLiveEngineQuotas,
} from "./quota-live.ts";

export { clearLiveQuotaCache, getModelScopedLeftPct, invalidateLiveQuotaCache, refreshLiveEngineQuotas };

export interface StoredEngineEntry {
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
}

export interface StoredEnginesFile {
  engines: Partial<Record<AiEngineId, StoredEngineEntry>>;
  telegramBotToken?: string;
  telegramChatId?: string;
  aaApiKey?: string;
}

export interface EngineMeta {
  engine: AiEngineId;
  label: string;
  vendor?: string;
  cliName: string | null;
  cliAliases?: string[];
  cliBinaries?: string[];
  defaultModel: string;
  defaultBaseUrl: string | null;
  /** Whether the local CLI supports isolated multi-profile OAuth directories */
  supportsMultiLocalOAuth?: boolean;
}

export const ENGINE_META: EngineMeta[] = [
  { engine: "codex", label: "ChatGPT", vendor: "OpenAI", cliName: "codex", defaultModel: "gpt-6.2-sol", defaultBaseUrl: null, supportsMultiLocalOAuth: true },
  { engine: "claude", label: "Claude", vendor: "Anthropic", cliName: "claude", defaultModel: "claude-sonnet-5", defaultBaseUrl: null, supportsMultiLocalOAuth: true },
  { engine: "gemini", label: "Gemini", vendor: "Google", cliName: "gemini", cliAliases: ["agy", "antigravity"], defaultModel: "gemini-4-hydrogen", defaultBaseUrl: null, supportsMultiLocalOAuth: true },
  { engine: "openai", label: "OpenAI API", vendor: "OpenAI", cliName: null, defaultModel: "gpt-6.2-sol", defaultBaseUrl: "https://api.openai.com/v1", supportsMultiLocalOAuth: false },
  { engine: "antigravity", label: "Gemini", vendor: "Google", cliName: "agy", cliAliases: ["antigravity", "gemini"], defaultModel: "gemini-4-hydrogen", defaultBaseUrl: null, supportsMultiLocalOAuth: false },
  { engine: "antigravity-acp", label: "Gemini", vendor: "Google", cliName: "agy", cliAliases: ["antigravity", "gemini"], defaultModel: "gemini-4-neon", defaultBaseUrl: null, supportsMultiLocalOAuth: false },
  { engine: "grok", label: "Grok (xAI)", vendor: "xAI", cliName: "grok", cliAliases: ["grok-build", "grok-cli"], cliBinaries: ["grok", "grok-build", "grok-cli"], defaultModel: "grok-4-7", defaultBaseUrl: "https://api.x.ai/v1", supportsMultiLocalOAuth: true },
  { engine: "deepseek", label: "DeepSeek", vendor: "DeepSeek", cliName: null, defaultModel: "deepseek-v4-pro", defaultBaseUrl: "https://api.deepseek.com/v1", supportsMultiLocalOAuth: false },
  { engine: "kimi", label: "Kimi (Moonshot)", vendor: "Moonshot", cliName: null, defaultModel: "kimi-k3-1-pro", defaultBaseUrl: "https://api.moonshot.cn/v1", supportsMultiLocalOAuth: false },
  { engine: "qwen", label: "Qwen (通义千问)", vendor: "Alibaba", cliName: null, defaultModel: "qwen4-max", defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", supportsMultiLocalOAuth: false },
  { engine: "glm", label: "GLM (智谱)", vendor: "Zhipu", cliName: null, defaultModel: "glm-5-3", defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4", supportsMultiLocalOAuth: false },
  { engine: "minimax", label: "MiniMax", vendor: "MiniMax", cliName: null, defaultModel: "minimax-m3.1-pro", defaultBaseUrl: "https://api.minimax.chat/v1", supportsMultiLocalOAuth: false },
  { engine: "muse", label: "Muse", vendor: "Muse", cliName: null, defaultModel: "muse-wonder", defaultBaseUrl: "https://api.muse.ai/v1", supportsMultiLocalOAuth: false },
  { engine: "step", label: "阶跃星辰 Step", vendor: "StepFun", cliName: null, defaultModel: "step-5", defaultBaseUrl: "https://api.stepfun.com/v1", supportsMultiLocalOAuth: false },
  { engine: "hunyuan", label: "腾讯混元 HY", vendor: "Tencent", cliName: null, defaultModel: "hunyuan-t1", defaultBaseUrl: "https://api.hunyuan.cloud.tencent.com/v1", supportsMultiLocalOAuth: false },
  { engine: "doubao", label: "豆包 Doubao", vendor: "ByteDance", cliName: null, defaultModel: "doubao-seed-2.0-pro", defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3", supportsMultiLocalOAuth: false },
];

export interface LocalModelEntry {
  id: string;
  name: string;
  engine: "ollama" | "local_openai";
  sizeBytes?: number | null;
  modifiedAt?: string | null;
}

export interface LocalProviderProbeResult {
  reachable: boolean;
  baseUrl: string;
  models: LocalModelEntry[];
}

export interface LocalModelsDetectionResult {
  ollama: LocalProviderProbeResult;
  localOpenAi: LocalProviderProbeResult;
  checkedAt: number;
}

const LOCAL_PROBE_CACHE_TTL_MS = 5_000;
const LOCAL_PROBE_TIMEOUT_MS = 800;

let localModelsCache: { key: string; expiresAt: number; result: LocalModelsDetectionResult } | null = null;

export function clearLocalModelsCache(): void {
  localModelsCache = null;
}

export function getCachedLocalModels(): LocalModelsDetectionResult | null {
  return localModelsCache?.result ?? null;
}

function normalizeHttpBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

async function fetchJsonWithTimeout(url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function probeOllamaServer(baseUrl: string, timeoutMs: number): Promise<LocalProviderProbeResult> {
  const normalized = normalizeHttpBaseUrl(baseUrl);
  try {
    const payload = (await fetchJsonWithTimeout(`${normalized}/api/tags`, timeoutMs)) as {
      models?: Array<{ name?: string; model?: string; size?: number; modified_at?: string }>;
    };
    const rawModels = Array.isArray(payload?.models) ? payload.models : [];
    const seen = new Set<string>();
    const models: LocalModelEntry[] = [];
    for (const item of rawModels) {
      const id = String(item?.name ?? item?.model ?? "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({
        id,
        name: id,
        engine: "ollama",
        sizeBytes: typeof item?.size === "number" ? item.size : null,
        modifiedAt: typeof item?.modified_at === "string" ? item.modified_at : null,
      });
    }
    return { reachable: true, baseUrl: normalized, models };
  } catch {
    return { reachable: false, baseUrl: normalized, models: [] };
  }
}

async function probeLocalOpenAiServer(candidates: string[], timeoutMs: number): Promise<LocalProviderProbeResult> {
  const firstNormalized = normalizeHttpBaseUrl(candidates[0] ?? "http://127.0.0.1:1234");
  for (const rawCandidate of candidates) {
    const normalized = normalizeHttpBaseUrl(rawCandidate);
    const modelsEndpoint = /\/v1$/i.test(normalized) ? `${normalized}/models` : `${normalized}/v1/models`;
    try {
      const payload = (await fetchJsonWithTimeout(modelsEndpoint, timeoutMs)) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rawList = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : [];
      const seen = new Set<string>();
      const models: LocalModelEntry[] = [];
      for (const item of rawList) {
        const id = String(item?.id ?? item?.name ?? "").trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({ id, name: id, engine: "local_openai" });
      }
      return { reachable: true, baseUrl: normalized, models };
    } catch {
      // try next candidate
    }
  }
  return { reachable: false, baseUrl: firstNormalized, models: [] };
}

export async function detectLocalModels(opts?: {
  force?: boolean;
  timeoutMs?: number;
}): Promise<LocalModelsDetectionResult> {
  const ollamaHost = normalizeHttpBaseUrl(process.env.OLLAMA_HOST || "http://127.0.0.1:11434");
  const envLocalOpenAi = process.env.LOCAL_OPENAI_URL?.trim();
  const localOpenAiCandidates = envLocalOpenAi
    ? [normalizeHttpBaseUrl(envLocalOpenAi)]
    : ["http://127.0.0.1:1234", "http://127.0.0.1:8080"];
  const cacheKey = `${ollamaHost}|${localOpenAiCandidates.join(",")}`;
  const now = Date.now();

  if (!opts?.force && localModelsCache && localModelsCache.key === cacheKey && localModelsCache.expiresAt > now) {
    return localModelsCache.result;
  }

  const timeoutMs =
    typeof opts?.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Math.min(opts.timeoutMs, LOCAL_PROBE_TIMEOUT_MS)
      : LOCAL_PROBE_TIMEOUT_MS;

  const [ollama, localOpenAi] = await Promise.all([
    probeOllamaServer(ollamaHost, timeoutMs),
    probeLocalOpenAiServer(localOpenAiCandidates, timeoutMs),
  ]);

  const result: LocalModelsDetectionResult = {
    ollama,
    localOpenAi,
    checkedAt: Date.now(),
  };
  localModelsCache = {
    key: cacheKey,
    expiresAt: Date.now() + LOCAL_PROBE_CACHE_TTL_MS,
    result,
  };
  return result;
}

export function resolveLocalEngineConfig(
  dataDir: string,
  engine: "ollama" | "local_openai",
): { baseUrl: string; model: string; apiKey?: string } {
  const stored = loadStoredEngines(dataDir);
  const saved = stored.engines[engine];
  const cached = localModelsCache?.result;

  if (engine === "ollama") {
    const baseUrl = normalizeHttpBaseUrl(
      saved?.baseUrl ||
        process.env.OLLAMA_HOST ||
        (cached?.ollama.reachable ? cached.ollama.baseUrl : "") ||
        "http://127.0.0.1:11434",
    );
    const model =
      saved?.defaultModel ||
      cached?.ollama.models[0]?.id ||
      "qwen2.5:latest";
    return { baseUrl, model, ...(saved?.apiKey ? { apiKey: saved.apiKey } : {}) };
  }

  const baseUrl = normalizeHttpBaseUrl(
    saved?.baseUrl ||
      process.env.LOCAL_OPENAI_URL ||
      (cached?.localOpenAi.reachable ? cached.localOpenAi.baseUrl : "") ||
      "http://127.0.0.1:1234",
  );
  const model =
    saved?.defaultModel ||
    cached?.localOpenAi.models[0]?.id ||
    "local-model";
  return { baseUrl, model, ...(saved?.apiKey ? { apiKey: saved.apiKey } : {}) };
}

export const OPENAI_COMPAT_ENGINES = new Set<AiEngineId>([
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

function resolveEnvApiKeyForEngine(engine: AiEngineId): string | undefined {
  switch (engine) {
    case "openai":
      return process.env.OPENAI_API_KEY;
    case "grok":
      return process.env.XAI_API_KEY || process.env.GROK_API_KEY;
    case "deepseek":
      return process.env.DEEPSEEK_API_KEY;
    case "kimi":
      return process.env.MOONSHOT_API_KEY || process.env.KIMI_API_KEY;
    case "qwen":
      return process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY;
    case "glm":
      return process.env.ZHIPU_API_KEY || process.env.GLM_API_KEY;
    case "minimax":
      return process.env.MINIMAX_API_KEY;
    case "muse":
      return process.env.MUSE_API_KEY;
    case "step":
      return process.env.STEPFUN_API_KEY || process.env.STEP_API_KEY;
    case "hunyuan":
      return process.env.HUNYUAN_API_KEY || process.env.TENCENT_HUNYUAN_API_KEY;
    case "doubao":
      return process.env.ARK_API_KEY || process.env.DOUBAO_API_KEY || process.env.VOLC_API_KEY;
    default:
      return undefined;
  }
}

function formatModelWordTokens(raw: string): string {
  const tokens = raw.split(/[-_]+/).filter(Boolean);
  return tokens
    .map((tok) => {
      const lower = tok.toLowerCase();
      if (lower === "gpt") return "GPT";
      if (lower === "pro") return "Pro";
      if (lower === "max") return "Max";
      if (lower === "plus") return "Plus";
      if (lower === "mini") return "Mini";
      if (lower === "flash") return "Flash";
      if (lower === "lite") return "Lite";
      if (lower === "codex") return "Codex";
      if (lower === "xhigh") return "Xhigh";
      if (lower === "glm") return "GLM";
      if (lower === "deepseek") return "DeepSeek";
      if (lower === "minimax") return "MiniMax";
      if (lower === "grok") return "Grok";
      if (lower === "kimi") return "Kimi";
      if (lower === "hunyuan") return "Hunyuan";
      if (lower === "doubao") return "Doubao";
      if (lower === "muse") return "Muse";
      if (lower === "step") return "Step";
      if (lower === "seed") return "Seed";
      if (lower === "turbo") return "Turbo";
      if (lower === "s") return "S";
      if (/^qwen\d*$/i.test(lower)) return `Qwen${lower.slice(4)}`;
      if (/^[vkmrt]\d+(?:\.\d+)?$/i.test(lower)) return tok.toUpperCase();
      if (/^\d/.test(tok)) return tok;
      return tok[0]!.toUpperCase() + tok.slice(1).toLowerCase();
    })
    .join(" ");
}

export function formatModelDisplayName(rawId: string): string {
  const s = rawId.trim();
  if (!s) return "";
  // Claude models: claude-fable-5-2 -> Claude Fable 5.2, claude-sonnet-5 -> Claude Sonnet 5
  const claudeMatch = s.match(/^claude-(fable|opus|sonnet|haiku)-(\d+)(?:[.-](\d{1,2})(?=$|[-_]))?(?:[-_](.+))?$/i);
  if (claudeMatch) {
    const family = claudeMatch[1]![0]!.toUpperCase() + claudeMatch[1]!.slice(1).toLowerCase();
    const ver = claudeMatch[3] ? `${claudeMatch[2]}.${claudeMatch[3]}` : claudeMatch[2]!;
    const extra = claudeMatch[4] ? ` ${formatModelWordTokens(claudeMatch[4])}` : "";
    return `Claude ${family} ${ver}${extra}`.trim();
  }
  // GPT models: gpt-6.2-astra / gpt-6-2-astra -> GPT-6.2 Astra, gpt-6-luna -> GPT-6 Luna
  const gptMatch = s.match(/^gpt-(\d+)(?:[.-](\d{1,2})(?=$|[-_]))?(?:[-_](.+))?$/i);
  if (gptMatch) {
    const ver = gptMatch[2] ? `${gptMatch[1]}.${gptMatch[2]}` : gptMatch[1]!;
    const extra = gptMatch[3] ? ` ${formatModelWordTokens(gptMatch[3])}` : "";
    return `GPT-${ver}${extra}`.trim();
  }
  // Grok models: grok-4-7 -> Grok 4.7, grok-4-7-mini -> Grok 4.7 Mini
  const grokMatch = s.match(/^grok-(\d+)(?:[.-](\d{1,2})(?=$|[-_]))?(?:[-_](.+))?$/i);
  if (grokMatch) {
    const ver = grokMatch[2] ? `${grokMatch[1]}.${grokMatch[2]}` : grokMatch[1]!;
    const extra = grokMatch[3] ? ` ${formatModelWordTokens(grokMatch[3])}` : "";
    return `Grok ${ver}${extra}`.trim();
  }
  // Kimi models: kimi-k3-1-pro -> Kimi K3.1 Pro, kimi-k3-flash -> Kimi K3 Flash
  const kimiMatch = s.match(/^kimi-k(\d+)(?:[.-](\d{1,2})(?=$|[-_]))?(?:[-_](.+))?$/i);
  if (kimiMatch) {
    const ver = kimiMatch[2] ? `K${kimiMatch[1]}.${kimiMatch[2]}` : `K${kimiMatch[1]}`;
    const extra = kimiMatch[3] ? ` ${formatModelWordTokens(kimiMatch[3])}` : "";
    return `Kimi ${ver}${extra}`.trim();
  }
  // GLM models: glm-5-3 -> GLM-5.3, glm-5-3-flash -> GLM-5.3 Flash
  const glmMatch = s.match(/^glm-(\d+)(?:[.-](\d{1,2})(?=$|[-_]))?(?:[-_](.+))?$/i);
  if (glmMatch) {
    const ver = glmMatch[2] ? `${glmMatch[1]}.${glmMatch[2]}` : glmMatch[1]!;
    const extra = glmMatch[3] ? ` ${formatModelWordTokens(glmMatch[3])}` : "";
    return `GLM-${ver}${extra}`.trim();
  }
  return formatModelWordTokens(s);
}

function readCodexCachedModels(): EngineModelOption[] {
  const skip = new Set(["gpt-reserve", "codex-auto-review"]);
  const candidates = [
    path.join(os.homedir(), ".codex", "models_cache.json"),
    path.join(os.homedir(), ".codex", "models_cache.codex_work_desktop.json"),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { models?: Array<{ slug?: string; id?: string; display_name?: string }> };
      const list = (parsed.models ?? [])
        .map((m) => String(m.slug ?? m.id ?? "").trim())
        .filter((id) => id && !skip.has(id.toLowerCase()) && !id.toLowerCase().includes("auto-review"));
      if (list.length > 0) {
        const seen = new Set<string>();
        const out: EngineModelOption[] = [];
        for (const id of list) {
          if (seen.has(id)) continue;
          seen.add(id);
          out.push({ id, label: formatModelDisplayName(id) });
          if (out.length >= 8) break;
        }
        return out;
      }
    } catch {
      // ignore unreadable cache
    }
  }
  return [
    { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6-luna", label: "GPT-6 Luna" },
  ];
}

export function discoverModelsForEngine(engine: AiEngineId): EngineModelOption[] {
  if (engine === "codex" || engine === "openai") {
    return readCodexCachedModels();
  }
  if (engine === "claude") {
    return [
      { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
      { id: "claude-opus-4-6", label: "Claude Opus 4.6" },
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    ];
  }
  if (engine === "grok") {
    return [
      { id: "grok-4-7", label: "Grok 4.7" },
      { id: "grok-4-7-mini", label: "Grok 4.7 Mini" },
    ];
  }
  if (engine === "deepseek") {
    return [
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
      { id: "deepseek-v4-lite", label: "DeepSeek V4 Lite" },
    ];
  }
  if (engine === "kimi") {
    return [
      { id: "kimi-k3-1-pro", label: "Kimi K3.1 Pro" },
      { id: "kimi-k3-flash", label: "Kimi K3 Flash" },
    ];
  }
  if (engine === "qwen") {
    return [
      { id: "qwen4-max", label: "Qwen4 Max" },
      { id: "qwen4-flash", label: "Qwen4 Flash" },
    ];
  }
  if (engine === "glm") {
    return [
      { id: "glm-5-3", label: "GLM-5.3" },
      { id: "glm-5-3-flash", label: "GLM-5.3 Flash" },
    ];
  }
  if (engine === "minimax") {
    return [
      { id: "minimax-m3.1-pro", label: "MiniMax M3.1 Pro" },
      { id: "minimax-m3.1-flash", label: "MiniMax M3.1 Flash" },
    ];
  }
  if (engine === "muse") {
    return [
      { id: "muse-wonder", label: "Muse Wonder" },
      { id: "muse-spark", label: "Muse Spark" },
    ];
  }
  if (engine === "step") {
    return [
      { id: "step-5", label: "Step-5" },
      { id: "step-5-mini", label: "Step-5 Mini" },
    ];
  }
  if (engine === "hunyuan") {
    return [
      { id: "hunyuan-t1", label: "Hunyuan T1" },
      { id: "hunyuan-turbo-s", label: "Hunyuan Turbo S" },
    ];
  }
  if (engine === "doubao") {
    return [
      { id: "doubao-seed-2.0-pro", label: "Doubao Seed 2.0 Pro" },
      { id: "doubao-seed-2.0-lite", label: "Doubao Seed 2.0 Lite" },
    ];
  }
  if (engine === "ollama") {
    const cached = localModelsCache?.result.ollama.models ?? [];
    if (cached.length > 0) {
      return cached.map((m) => ({ id: m.id, label: m.name }));
    }
    return [
      { id: "qwen2.5:latest", label: "Qwen 2.5 (Local)" },
      { id: "llama3.2:latest", label: "Llama 3.2 (Local)" },
    ];
  }
  if (engine === "local_openai") {
    const cached = localModelsCache?.result.localOpenAi.models ?? [];
    if (cached.length > 0) {
      return cached.map((m) => ({ id: m.id, label: m.name }));
    }
    return [{ id: "local-model", label: "Local Model (MLX / LM Studio)" }];
  }
  return [
    { id: "gemini-4-neon", label: "Gemini 4 Neon" },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { id: "gemini-4-argon", label: "Gemini 4 Argon" },
  ];
}

const EXTRA_MAC_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), ".gemini", "bin"),
  path.join(os.homedir(), ".antigravity", "bin"),
  "/Applications/Antigravity.app/Contents/Resources/app/bin",
  path.join(os.homedir(), ".npm-global", "bin"),
  path.join(os.homedir(), ".volta", "bin"),
  path.join(os.homedir(), ".fnm", "aliases", "default", "bin"),
  path.join(os.homedir(), ".bun", "bin"),
];

let cachedUserShellPath: string | null = null;

function listNvmNodeBinDirs(): string[] {
  const nvmRoot = path.join(os.homedir(), ".nvm", "versions", "node");
  try {
    if (!fs.existsSync(nvmRoot)) return [];
    return fs
      .readdirSync(nvmRoot)
      .filter((entry) => !entry.startsWith("."))
      .sort()
      .reverse()
      .map((entry) => path.join(nvmRoot, entry, "bin"));
  } catch {
    return [];
  }
}

export function resolveUserShellPath(): string {
  if (cachedUserShellPath !== null) return cachedUserShellPath;

  let shellPath = "";
  if (process.platform !== "win32") {
    try {
      shellPath = execFileSync("/bin/zsh", ["-lc", 'printf \'%s\' "$PATH"'], {
        timeout: 1500,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      shellPath = "";
    }
  }

  const parts = [
    ...shellPath.split(path.delimiter),
    ...(process.env.PATH || "").split(path.delimiter),
    ...EXTRA_MAC_BIN_DIRS,
    ...listNvmNodeBinDirs(),
  ]
    .map((dir) => dir.trim())
    .filter(Boolean);

  cachedUserShellPath = Array.from(new Set(parts)).join(path.delimiter);
  if (cachedUserShellPath) {
    process.env.PATH = cachedUserShellPath;
  }
  return cachedUserShellPath;
}

export function resolveCliBinary(cliName: string): string | null {
  const dirs = resolveUserShellPath().split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, cliName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // continue searching
    }
  }
  return null;
}

export function resolveEngineCliBinary(
  meta: Pick<EngineMeta, "cliName" | "cliAliases" | "cliBinaries">,
): string | null {
  const names = Array.from(
    new Set(
      [meta.cliName, ...(meta.cliAliases ?? []), ...(meta.cliBinaries ?? [])].filter(
        (n): n is string => Boolean(n),
      ),
    ),
  );
  for (const name of names) {
    const found = resolveCliBinary(name);
    if (found) return found;
  }
  return null;
}

export function resolveGrokCliBinary(): string | null {
  return resolveCliBinary("grok") ?? resolveCliBinary("grok-build") ?? resolveCliBinary("grok-cli");
}

export function resolveAntigravityAcpBinary(): string | null {
  return resolveCliBinary("agy") ?? resolveCliBinary("antigravity");
}

export function resolveOpenCodeBinary(): string | null {
  return resolveCliBinary("opencode");
}

export function isOpenCodeInstalled(): boolean {
  return Boolean(resolveOpenCodeBinary());
}

export interface OpenCodeHarnessStatus {
  installed: boolean;
  binaryPath: string | null;
  installing: boolean;
  lastError: string | null;
}

let openCodeInstalling = false;
let openCodeLastError: string | null = null;
let openCodeInstallAttempted = false;
let openCodeInstallInFlight: Promise<OpenCodeHarnessStatus> | null = null;

export function getOpenCodeHarnessStatus(): OpenCodeHarnessStatus {
  const binaryPath = resolveOpenCodeBinary();
  return {
    installed: Boolean(binaryPath),
    binaryPath,
    installing: openCodeInstalling,
    lastError: openCodeLastError,
  };
}

export function ensureOpenCodeHarnessOnDemand(
  opts?: { force?: boolean },
): Promise<OpenCodeHarnessStatus> {
  const existing = resolveOpenCodeBinary();
  if (existing && !opts?.force) {
    openCodeLastError = null;
    return Promise.resolve({
      installed: true,
      binaryPath: existing,
      installing: false,
      lastError: null,
    });
  }

  if (openCodeInstallInFlight) {
    return openCodeInstallInFlight;
  }

  if (!opts?.force && openCodeInstallAttempted) {
    return Promise.resolve(getOpenCodeHarnessStatus());
  }

  if (!opts?.force && process.env.THREE_PACE_TEST_MODE === "1") {
    return Promise.resolve(getOpenCodeHarnessStatus());
  }

  openCodeInstallAttempted = true;
  openCodeInstalling = true;
  openCodeLastError = null;

  openCodeInstallInFlight = new Promise<OpenCodeHarnessStatus>((resolve) => {
    const npmBin = resolveCliBinary("npm") ?? "npm";
    const env = {
      ...process.env,
      PATH: resolveUserShellPath() || process.env.PATH || "",
    };

    let stderrTail = "";
    let settled = false;
    const finish = (errorMsg?: string | null) => {
      if (settled) return;
      settled = true;
      cachedUserShellPath = null;
      const detectedPath = resolveOpenCodeBinary();
      openCodeInstalling = false;
      openCodeInstallInFlight = null;
      openCodeLastError = detectedPath ? null : (errorMsg || null);
      resolve({
        installed: Boolean(detectedPath),
        binaryPath: detectedPath,
        installing: false,
        lastError: openCodeLastError,
      });
    };

    try {
      const child = spawn(npmBin, ["install", "-g", "opencode-ai"], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const timer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        finish("OpenCode harness install timed out after 180s");
      }, 180_000);
      timer.unref?.();

      child.stderr.on("data", (chunk: Buffer) => {
        stderrTail += chunk.toString("utf8");
        if (stderrTail.length > 4000) stderrTail = stderrTail.slice(-4000);
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        finish(err instanceof Error ? err.message : String(err));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          finish(null);
        } else {
          const detail = stderrTail.trim() || `npm install -g opencode-ai exited with code ${code ?? "unknown"}`;
          finish(detail.slice(0, 800));
        }
      });
    } catch (err) {
      finish(err instanceof Error ? err.message : String(err));
    }
  });

  return openCodeInstallInFlight;
}

export function getEnginesConfigPath(dataDir: string): string {
  return path.join(dataDir, "engines.json");
}

export function loadStoredEngines(dataDir: string): StoredEnginesFile {
  const filePath = getEnginesConfigPath(dataDir);
  if (!fs.existsSync(filePath)) return { engines: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredEnginesFile>;
    return {
      engines: raw.engines && typeof raw.engines === "object" ? raw.engines : {},
      telegramBotToken: typeof raw.telegramBotToken === "string" ? raw.telegramBotToken : undefined,
      telegramChatId: typeof raw.telegramChatId === "string" ? raw.telegramChatId : undefined,
      aaApiKey: typeof raw.aaApiKey === "string" ? raw.aaApiKey : undefined,
    };
  } catch {
    return { engines: {} };
  }
}

export interface AccountBillingMetadata {
  renewalDay?: number | null;
  monthlyCostUsd?: number | null;
  currency?: string | null;
  billingCycle?: "monthly" | "yearly" | "payg" | null;
}

export function sanitizeAccountBillingPatch(input?: AccountBillingMetadata | null): AccountBillingMetadata {
  if (!input || typeof input !== "object") return {};
  const out: AccountBillingMetadata = {};
  if (input.renewalDay !== undefined) {
    if (input.renewalDay === null) {
      out.renewalDay = null;
    } else {
      const n = Number(input.renewalDay);
      if (Number.isFinite(n) && n >= 1 && n <= 31) {
        out.renewalDay = Math.round(n);
      } else {
        out.renewalDay = null;
      }
    }
  }
  if (input.monthlyCostUsd !== undefined) {
    if (input.monthlyCostUsd === null) {
      out.monthlyCostUsd = null;
    } else {
      const n = Number(input.monthlyCostUsd);
      if (Number.isFinite(n) && n >= 0) {
        out.monthlyCostUsd = Number(n.toFixed(2));
      } else {
        out.monthlyCostUsd = null;
      }
    }
  }
  if (input.currency !== undefined) {
    if (input.currency === null || String(input.currency).trim() === "") {
      out.currency = null;
    } else {
      out.currency = String(input.currency).trim().toUpperCase().slice(0, 8);
    }
  }
  if (input.billingCycle !== undefined) {
    if (input.billingCycle === "monthly" || input.billingCycle === "yearly" || input.billingCycle === "payg") {
      out.billingCycle = input.billingCycle;
    } else {
      out.billingCycle = null;
    }
  }
  return out;
}

function hasAnyBillingField(input?: AccountBillingMetadata | null): boolean {
  if (!input || typeof input !== "object") return false;
  return (
    input.renewalDay !== undefined ||
    input.monthlyCostUsd !== undefined ||
    input.currency !== undefined ||
    input.billingCycle !== undefined
  );
}

export function sanitizeAccountQuotaGuard(
  input?: AccountQuotaGuard | null,
): AccountQuotaGuard | null | undefined {
  if (input === undefined) return undefined;
  if (input === null || typeof input !== "object") return null;
  const clampPct = (val: unknown): number | null | undefined => {
    if (val === undefined) return undefined;
    if (val === null || val === "") return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.max(1, Math.min(100, Math.round(n)));
  };
  const clampTokens = (val: unknown): number | null | undefined => {
    if (val === undefined) return undefined;
    if (val === null || val === "") return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.round(n);
  };
  const maxSingleTurnPct = clampPct(input.maxSingleTurnPct);
  const maxDailyPct = clampPct(input.maxDailyPct);
  const maxWeeklyPct = clampPct(input.maxWeeklyPct);
  const maxSingleTurnTokens = clampTokens(input.maxSingleTurnTokens);
  const maxDailyTokens = clampTokens(input.maxDailyTokens);
  const rawAction = input.onLimitAction;
  const onLimitAction: AccountQuotaGuard["onLimitAction"] =
    rawAction === "fallback" || rawAction === "warn" || rawAction === "block" ? rawAction : undefined;

  const hasAnyLimit =
    (maxSingleTurnPct !== undefined && maxSingleTurnPct !== null) ||
    (maxDailyPct !== undefined && maxDailyPct !== null) ||
    (maxWeeklyPct !== undefined && maxWeeklyPct !== null) ||
    (maxSingleTurnTokens !== undefined && maxSingleTurnTokens !== null) ||
    (maxDailyTokens !== undefined && maxDailyTokens !== null);

  if (!hasAnyLimit && !onLimitAction) {
    return null;
  }

  return {
    ...(maxSingleTurnPct !== undefined ? { maxSingleTurnPct } : {}),
    ...(maxDailyPct !== undefined ? { maxDailyPct } : {}),
    ...(maxWeeklyPct !== undefined ? { maxWeeklyPct } : {}),
    ...(maxSingleTurnTokens !== undefined ? { maxSingleTurnTokens } : {}),
    ...(maxDailyTokens !== undefined ? { maxDailyTokens } : {}),
    onLimitAction: onLimitAction ?? "warn",
  };
}

export function sanitizeProxyUrl(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (
      proto === "http:" ||
      proto === "https:" ||
      proto === "socks5:" ||
      proto === "socks5h:" ||
      proto === "socks4:"
    ) {
      return trimmed;
    }
  } catch {
    // invalid proxy URL ignored
  }
  return null;
}

export interface SaveEngineConfigInput extends AccountBillingMetadata {
  engine?: AiEngineId;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  proxyUrl?: string | null;
  quotaGuard?: AccountQuotaGuard | null;
  telegramBotToken?: string;
  telegramChatId?: string;
  aaApiKey?: string;
}

export function saveEngineConfig(dataDir: string, input: SaveEngineConfigInput): EngineAccountStatus[] {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadStoredEngines(dataDir);
  if (input.engine) {
    const prev = current.engines[input.engine] ?? {};
    const next: StoredEngineEntry = { ...prev };
    if (typeof input.apiKey === "string") {
      if (input.apiKey.trim() === "") delete next.apiKey;
      else next.apiKey = input.apiKey.trim();
    }
    if (typeof input.baseUrl === "string") {
      if (input.baseUrl.trim() === "") delete next.baseUrl;
      else next.baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
    }
    if (typeof input.defaultModel === "string" && input.defaultModel.trim()) {
      next.defaultModel = input.defaultModel.trim();
    }
    current.engines[input.engine] = next;

    if (hasAnyBillingField(input) || input.quotaGuard !== undefined || input.proxyUrl !== undefined) {
      const storedAccounts = loadStoredEngineAccounts(dataDir);
      if (hasAnyBillingField(input)) {
        const billingPatch = sanitizeAccountBillingPatch(input);
        const prevBilling = storedAccounts.defaultBilling?.[input.engine] ?? {};
        storedAccounts.defaultBilling = {
          ...(storedAccounts.defaultBilling ?? {}),
          [input.engine]: { ...prevBilling, ...billingPatch },
        };
      }
      if (input.quotaGuard !== undefined) {
        const sanitizedGuard = sanitizeAccountQuotaGuard(input.quotaGuard);
        storedAccounts.defaultQuotaGuards = {
          ...(storedAccounts.defaultQuotaGuards ?? {}),
          [input.engine]: sanitizedGuard ?? null,
        };
      }
      if (input.proxyUrl !== undefined) {
        const sanitizedProxy = sanitizeProxyUrl(input.proxyUrl);
        storedAccounts.defaultProxies = {
          ...(storedAccounts.defaultProxies ?? {}),
          [input.engine]: sanitizedProxy ?? null,
        };
      }
      writeStoredEngineAccounts(dataDir, storedAccounts);
    }
  }
  if (typeof input.telegramBotToken === "string") {
    current.telegramBotToken = input.telegramBotToken.trim() || undefined;
  }
  if (typeof input.telegramChatId === "string") {
    current.telegramChatId = input.telegramChatId.trim() || undefined;
  }
  if (typeof input.aaApiKey === "string") {
    current.aaApiKey = input.aaApiKey.trim() || undefined;
  }

  const filePath = getEnginesConfigPath(dataDir);
  fs.writeFileSync(filePath, JSON.stringify(current, null, 2), { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(filePath, 0o600); } catch { /* ignore on non-posix */ }
  invalidateLiveQuotaCache();
  if (input.engine && typeof input.apiKey === "string" && input.apiKey.trim().length > 0) {
    void ensureOpenCodeHarnessOnDemand();
  }
  return getEngineStatuses(dataDir);
}

export function saveAaApiKey(dataDir: string, aaApiKey?: string | null): { ok: true; hasApiKey: boolean } {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadStoredEngines(dataDir);
  const trimmed = typeof aaApiKey === "string" ? aaApiKey.trim() : "";
  if (trimmed) {
    current.aaApiKey = trimmed;
  } else {
    delete current.aaApiKey;
  }
  const filePath = getEnginesConfigPath(dataDir);
  fs.writeFileSync(filePath, JSON.stringify(current, null, 2), { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(filePath, 0o600); } catch { /* ignore on non-posix */ }
  return { ok: true, hasApiKey: Boolean(current.aaApiKey) };
}

export interface StoredEngineAccountRecord extends EngineAccountProfile {
  apiKey?: string;
}

export interface StoredEngineAccountsFile {
  accounts: StoredEngineAccountRecord[];
  activeByEngine: Partial<Record<AiEngineId, string>>;
  defaultLabels?: Partial<Record<AiEngineId, string>>;
  defaultBilling?: Partial<Record<AiEngineId, AccountBillingMetadata>>;
  defaultQuotaGuards?: Partial<Record<AiEngineId, AccountQuotaGuard | null>>;
  defaultProxies?: Partial<Record<AiEngineId, string | null>>;
}

export function getEngineAccountsPath(dataDir: string): string {
  return path.join(dataDir, "engine-accounts.json");
}

export function loadStoredEngineAccounts(dataDir: string): StoredEngineAccountsFile {
  const filePath = getEngineAccountsPath(dataDir);
  if (!fs.existsSync(filePath)) {
    return { accounts: [], activeByEngine: {}, defaultLabels: {}, defaultBilling: {}, defaultQuotaGuards: {}, defaultProxies: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredEngineAccountsFile>;
    const accounts = Array.isArray(raw.accounts)
      ? raw.accounts.filter((a): a is StoredEngineAccountRecord => Boolean(a && typeof a === "object" && typeof a.id === "string"))
      : [];
    const activeByEngine =
      raw.activeByEngine && typeof raw.activeByEngine === "object" ? raw.activeByEngine : {};
    const defaultLabels =
      raw.defaultLabels && typeof raw.defaultLabels === "object" ? raw.defaultLabels : {};
    const defaultBilling =
      raw.defaultBilling && typeof raw.defaultBilling === "object" ? raw.defaultBilling : {};
    const defaultQuotaGuards =
      raw.defaultQuotaGuards && typeof raw.defaultQuotaGuards === "object" ? raw.defaultQuotaGuards : {};
    const defaultProxies =
      raw.defaultProxies && typeof raw.defaultProxies === "object" ? raw.defaultProxies : {};
    return { accounts, activeByEngine, defaultLabels, defaultBilling, defaultQuotaGuards, defaultProxies };
  } catch {
    return { accounts: [], activeByEngine: {}, defaultLabels: {}, defaultBilling: {}, defaultQuotaGuards: {}, defaultProxies: {} };
  }
}

export function parseDefaultAccountEngine(accountId: string): AiEngineId | null {
  const trimmed = String(accountId ?? "").trim();
  const prefixes = ["default_", "default:", "default-"];
  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      const rawEng = trimmed.slice(prefix.length) as AiEngineId;
      if (ENGINE_META.some((m) => m.engine === rawEng)) {
        return rawEng;
      }
    }
  }
  return null;
}

export function getDefaultAccountFallbackLabel(engine: AiEngineId): string {
  switch (engine) {
    case "claude":
      return "Claude 默认账号";
    case "codex":
      return "ChatGPT 默认账号";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "Gemini 默认账号";
    case "openai":
      return "OpenAI 默认账号";
    case "grok":
      return "Grok 默认账号";
    case "deepseek":
      return "DeepSeek 默认账号";
    case "kimi":
      return "Kimi 默认账号";
    case "qwen":
      return "Qwen 默认账号";
    case "glm":
      return "GLM 默认账号";
    case "minimax":
      return "MiniMax 默认账号";
    case "muse":
      return "Muse 默认账号";
    case "step":
      return "阶跃星辰 Step 默认账号";
    case "hunyuan":
      return "腾讯混元 HY 默认账号";
    case "doubao":
      return "豆包 Doubao 默认账号";
    default: {
      const meta = ENGINE_META.find((m) => m.engine === engine);
      return `${meta?.label ?? String(engine)} 默认账号`;
    }
  }
}

export function getDefaultAccountLabel(engine: AiEngineId, storedAccounts: StoredEngineAccountsFile): string {
  const custom = storedAccounts.defaultLabels?.[engine]?.trim();
  if (custom) return custom;
  return getDefaultAccountFallbackLabel(engine);
}

function writeStoredEngineAccounts(dataDir: string, payload: StoredEngineAccountsFile): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getEngineAccountsPath(dataDir);
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore on non-posix
  }
}

function getProfileAuthCandidates(engine: AiEngineId, profileDir: string): string[] {
  if (engine === "codex") {
    return [path.join(profileDir, "auth.json"), path.join(profileDir, ".codex", "auth.json")];
  }
  if (engine === "claude") {
    return [
      path.join(profileDir, ".credentials.json"),
      path.join(profileDir, ".claude", ".credentials.json"),
      path.join(profileDir, "credentials.json"),
      path.join(profileDir, ".anthropic"),
    ];
  }
  if (engine === "gemini") {
    return [
      path.join(profileDir, ".gemini", "gemini-credentials.json"),
      path.join(profileDir, "gemini-credentials.json"),
      path.join(profileDir, ".gemini", "oauth_creds.json"),
      path.join(profileDir, "oauth_creds.json"),
      path.join(profileDir, ".gemini", "google_accounts.json"),
      path.join(profileDir, "google_accounts.json"),
      path.join(profileDir, ".gemini", "antigravity", "antigravity_state.pbtxt"),
      path.join(profileDir, "antigravity", "antigravity_state.pbtxt"),
    ];
  }
  if (engine === "grok") {
    return [
      path.join(profileDir, "auth.json"),
      path.join(profileDir, ".grok", "auth.json"),
    ];
  }
  return [
    path.join(profileDir, ".gemini", "antigravity", "antigravity_state.pbtxt"),
    path.join(profileDir, "antigravity", "antigravity_state.pbtxt"),
    path.join(profileDir, "antigravity", "auth.json"),
    path.join(profileDir, ".gemini", "antigravity", "auth.json"),
    path.join(profileDir, ".gemini", "oauth_creds.json"),
    path.join(profileDir, "oauth_creds.json"),
  ];
}

function hasClaudeJsonOAuthPayload(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 2) return false;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return false;
    if (typeof parsed.accessToken === "string" && parsed.accessToken.trim().length > 0) return true;
    if (typeof parsed.oauthToken === "string" && parsed.oauthToken.trim().length > 0) return true;
    const oauthAccount = parsed.oauthAccount;
    if (oauthAccount && typeof oauthAccount === "object") {
      const acct = oauthAccount as Record<string, unknown>;
      if (
        (typeof acct.accountUuid === "string" && acct.accountUuid.trim().length > 0) ||
        (typeof acct.emailAddress === "string" && acct.emailAddress.trim().length > 0) ||
        (typeof acct.organizationUuid === "string" && acct.organizationUuid.trim().length > 0)
      ) {
        return true;
      }
    }
    const claudeOauth = parsed.claudeAiOauth;
    if (claudeOauth && typeof claudeOauth === "object") {
      const tok = (claudeOauth as Record<string, unknown>).accessToken;
      if (typeof tok === "string" && tok.trim().length > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function hasNonEmptyJsonAuthFile(filePath: string): boolean {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw || raw.length <= 2) return false;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return false;
    if (Array.isArray(parsed)) return parsed.length > 0;
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length === 0) return false;
    return entries.some(([, val]) => {
      if (typeof val === "string") return val.trim().length > 0;
      if (val && typeof val === "object") return Object.keys(val as Record<string, unknown>).length > 0;
      return typeof val === "number" || val === true;
    });
  } catch {
    return false;
  }
}

function hasNonEmptyFileInDir(dirPath: string): boolean {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        const st = fs.statSync(full);
        if (st.size > 2) return true;
      } else if (entry.isDirectory()) {
        if (hasNonEmptyFileInDir(full)) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function getProfileAuthFingerprint(engine: AiEngineId, profileDir: string): string {
  const parts: string[] = [];
  for (const p of getProfileAuthCandidates(engine, profileDir)) {
    try {
      if (!fs.existsSync(p)) continue;
      const st = fs.statSync(p);
      if (st.isFile()) {
        parts.push(`${p}:f:${st.size}:${Math.floor(st.mtimeMs)}`);
      } else if (st.isDirectory()) {
        const entries = fs.readdirSync(p);
        parts.push(`${p}:d:${entries.length}:${Math.floor(st.mtimeMs)}`);
      }
    } catch {
      // ignore unreadable entry
    }
  }
  if (engine === "claude") {
    const claudeJson = path.join(profileDir, ".claude.json");
    if (hasClaudeJsonOAuthPayload(claudeJson)) {
      try {
        const st = fs.statSync(claudeJson);
        parts.push(`${claudeJson}:oauth:${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {
        // ignore
      }
    }
  }
  return parts.join("|");
}

export function detectProfileDirAuthenticated(engine: AiEngineId, profileDir: string): boolean {
  try {
    if (!fs.existsSync(profileDir)) return false;
    const candidates = getProfileAuthCandidates(engine, profileDir);
    const matchedCandidate = candidates.some((p) => {
      if (!fs.existsSync(p)) return false;
      const st = fs.statSync(p);
      if (st.isFile()) {
        if (p.endsWith(".json")) return hasNonEmptyJsonAuthFile(p);
        if (p.endsWith(".pbtxt")) return st.size > 16;
        return st.size > 2;
      }
      if (st.isDirectory()) {
        return hasNonEmptyFileInDir(p);
      }
      return false;
    });
    if (matchedCandidate) return true;
    if (engine === "claude") {
      return hasClaudeJsonOAuthPayload(path.join(profileDir, ".claude.json"));
    }
    return false;
  } catch {
    return false;
  }
}

function hasValidLiveQuotaSnapshot(engine: AiEngineId, profileDir: string): boolean {
  const live = getCachedLiveQuota(engine, profileDir);
  return Boolean(
    live &&
      (live.fiveHourAvailable ||
        live.sevenDayAvailable ||
        (Array.isArray(live.modelQuotas) && live.modelQuotas.length > 0)),
  );
}

function readJsonObjectSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function cleanEmailCandidate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.includes("@") || trimmed.length > 254) return null;
  return trimmed;
}

function extractEmailFromJwtToken(jwtToken: unknown): string | null {
  if (typeof jwtToken !== "string") return null;
  const parts = jwtToken.trim().split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const payloadRaw = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadRaw) as Record<string, unknown>;
    const profileClaim =
      payload["https://api.openai.com/profile"] && typeof payload["https://api.openai.com/profile"] === "object"
        ? (payload["https://api.openai.com/profile"] as Record<string, unknown>)
        : null;
    const authClaim =
      payload["https://api.openai.com/auth"] && typeof payload["https://api.openai.com/auth"] === "object"
        ? (payload["https://api.openai.com/auth"] as Record<string, unknown>)
        : null;
    return (
      cleanEmailCandidate(payload.email) ??
      cleanEmailCandidate(profileClaim?.email) ??
      cleanEmailCandidate(payload["https://api.openai.com/profile.email"]) ??
      cleanEmailCandidate(authClaim?.email) ??
      null
    );
  } catch {
    return null;
  }
}

export function extractAccountEmail(
  engine: AiEngineId,
  profileDir: string,
  isDefault: boolean,
): string | null {
  if (!profileDir) return null;

  if (engine === "codex") {
    const candidates = isDefault
      ? [path.join(profileDir, ".codex", "auth.json"), path.join(profileDir, "auth.json")]
      : [path.join(profileDir, "auth.json"), path.join(profileDir, ".codex", "auth.json")];
    for (const fp of candidates) {
      const data = readJsonObjectSafe(fp);
      if (!data) continue;
      const direct = cleanEmailCandidate(data.email);
      if (direct) return direct;
      const tokens = data.tokens && typeof data.tokens === "object" ? (data.tokens as Record<string, unknown>) : null;
      const fromJwt =
        extractEmailFromJwtToken(tokens?.id_token) ??
        extractEmailFromJwtToken(tokens?.access_token) ??
        extractEmailFromJwtToken(data.id_token) ??
        extractEmailFromJwtToken(data.access_token);
      if (fromJwt) return fromJwt;
    }
    return null;
  }

  if (engine === "claude") {
    const candidates = [
      path.join(profileDir, ".claude.json"),
      path.join(profileDir, ".claude", ".claude.json"),
    ];
    for (const fp of candidates) {
      const data = readJsonObjectSafe(fp);
      if (!data) continue;
      const oauthAccount =
        data.oauthAccount && typeof data.oauthAccount === "object"
          ? (data.oauthAccount as Record<string, unknown>)
          : null;
      const found =
        cleanEmailCandidate(oauthAccount?.emailAddress) ??
        cleanEmailCandidate(oauthAccount?.email) ??
        cleanEmailCandidate(data.emailAddress) ??
        cleanEmailCandidate(data.email);
      if (found) return found;
    }
    return null;
  }

  if (engine === "gemini" || engine === "antigravity" || engine === "antigravity-acp") {
    const googleAccountCandidates = isDefault
      ? [
          path.join(profileDir, ".gemini", "google_accounts.json"),
          path.join(profileDir, "google_accounts.json"),
        ]
      : [
          path.join(profileDir, "google_accounts.json"),
          path.join(profileDir, ".gemini", "google_accounts.json"),
        ];
    for (const fp of googleAccountCandidates) {
      const data = readJsonObjectSafe(fp);
      if (!data) continue;
      const direct =
        cleanEmailCandidate(data.active) ??
        cleanEmailCandidate(data.email) ??
        cleanEmailCandidate(data.account_email);
      if (direct) return direct;
      if (Array.isArray(data.accounts)) {
        for (const item of data.accounts) {
          const fromItem =
            cleanEmailCandidate(item) ??
            (item && typeof item === "object"
              ? cleanEmailCandidate((item as Record<string, unknown>).email) ??
                cleanEmailCandidate((item as Record<string, unknown>).account_email)
              : null);
          if (fromItem) return fromItem;
        }
      }
    }

    const oauthCandidates = isDefault
      ? [
          path.join(profileDir, ".gemini", "oauth_creds.json"),
          path.join(profileDir, "oauth_creds.json"),
          path.join(profileDir, ".gemini", "antigravity", "auth.json"),
          path.join(profileDir, "antigravity", "auth.json"),
          path.join(profileDir, ".gemini", "antigravity", "config.json"),
          path.join(profileDir, "antigravity", "config.json"),
        ]
      : [
          path.join(profileDir, "oauth_creds.json"),
          path.join(profileDir, ".gemini", "oauth_creds.json"),
          path.join(profileDir, "antigravity", "auth.json"),
          path.join(profileDir, ".gemini", "antigravity", "auth.json"),
          path.join(profileDir, "antigravity", "config.json"),
          path.join(profileDir, ".gemini", "antigravity", "config.json"),
        ];
    for (const fp of oauthCandidates) {
      const data = readJsonObjectSafe(fp);
      if (!data) continue;
      const userObj = data.user && typeof data.user === "object" ? (data.user as Record<string, unknown>) : null;
      const found =
        cleanEmailCandidate(data.email) ??
        cleanEmailCandidate(data.account_email) ??
        cleanEmailCandidate(userObj?.email) ??
        extractEmailFromJwtToken(data.id_token) ??
        extractEmailFromJwtToken(data.access_token);
      if (found) return found;
    }
    return null;
  }

  if (engine === "grok") {
    const candidates = isDefault
      ? [path.join(profileDir, ".grok", "auth.json"), path.join(profileDir, "auth.json")]
      : [path.join(profileDir, "auth.json"), path.join(profileDir, ".grok", "auth.json")];
    for (const fp of candidates) {
      const data = readJsonObjectSafe(fp);
      if (!data) continue;
      const direct = cleanEmailCandidate(data.email);
      if (direct) return direct;
    }
  }

  return null;
}

function toPublicAccountProfile(rec: StoredEngineAccountRecord): EngineAccountProfile {
  const apiKeyConfigured = Boolean(rec.apiKey && rec.apiKey.length > 0);
  const authenticated = Boolean(
    rec.authenticated ||
      apiKeyConfigured ||
      detectProfileDirAuthenticated(rec.engine, rec.profileDir) ||
      hasValidLiveQuotaSnapshot(rec.engine, rec.profileDir),
  );
  const detectedEmail = extractAccountEmail(rec.engine, rec.profileDir, Boolean(rec.isDefault));
  return {
    id: rec.id,
    engine: rec.engine,
    label: rec.label,
    email: detectedEmail ?? rec.email ?? null,
    profileDir: rec.profileDir,
    apiKeyConfigured,
    baseUrl: rec.baseUrl ?? null,
    defaultModel: rec.defaultModel ?? null,
    isDefault: Boolean(rec.isDefault),
    authenticated,
    pending: Boolean(rec.pending && !authenticated),
    proxyUrl: rec.proxyUrl ?? null,
    renewalDay: rec.renewalDay ?? null,
    monthlyCostUsd: rec.monthlyCostUsd ?? null,
    currency: rec.currency ?? null,
    billingCycle: rec.billingCycle ?? null,
    quotaGuard: rec.quotaGuard ?? null,
    createdAt: rec.createdAt,
  };
}

function shellSingleQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

const LOGIN_PATH_BOOTSTRAP =
  'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.antigravity/bin:$HOME/.npm-global/bin:$HOME/.local/bin:$PATH"';

export function buildEngineLoginCommand(engine: AiEngineId, profileDir: string, isDefault: boolean): string {
  const meta = ENGINE_META.find((m) => m.engine === engine);
  const xdgDir = path.join(profileDir, ".config");
  if (!isDefault && (engine === "grok" || engine === "antigravity" || engine === "antigravity-acp")) {
    ensureMacKeychainSymlinkInProfileDir(profileDir);
  }
  const envPrefix = isDefault
    ? ""
    : engine === "codex"
      ? `CODEX_HOME=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)} `
      : engine === "claude"
        ? `CLAUDE_CONFIG_DIR=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)} `
        : engine === "gemini"
          ? `env -u GEMINI_API_KEY -u GOOGLE_API_KEY GEMINI_FORCE_FILE_STORAGE=true GEMINI_CLI_HOME=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)} `
          : engine === "grok"
            ? `HOME=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)} `
            : `HOME=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)} GEMINI_CLI_HOME=${shellSingleQuote(profileDir)} ANTIGRAVITY_APP_DATA_DIR=${shellSingleQuote(path.join(profileDir, ".gemini", "antigravity"))} `;

  if (engine === "codex") {
    return `${LOGIN_PATH_BOOTSTRAP}; if ! command -v codex >/dev/null 2>&1; then if command -v npm >/dev/null 2>&1; then echo "正在自动安装 Codex CLI..." && npm install -g @openai/codex; else echo "未检测到 Node.js / npm，请先安装 Node.js (https://nodejs.org) 或在 3pace 中改用 API Key 连接" && exit 1; fi; fi; ${envPrefix}codex login`;
  }
  if (engine === "claude") {
    return `${LOGIN_PATH_BOOTSTRAP}; if ! command -v claude >/dev/null 2>&1; then if command -v npm >/dev/null 2>&1; then echo "正在自动安装 Claude Code CLI..." && npm install -g @anthropic-ai/claude-code; else echo "未检测到 Node.js / npm，请先安装 Node.js (https://nodejs.org) 或在 3pace 中改用 API Key 连接" && exit 1; fi; fi; ${envPrefix}claude`;
  }
  if (engine === "gemini") {
    return `${LOGIN_PATH_BOOTSTRAP}; if ! command -v gemini >/dev/null 2>&1; then if command -v npm >/dev/null 2>&1; then echo "正在自动安装 Gemini CLI..." && npm install -g @google/gemini-cli; else echo "未检测到 Node.js / npm，请先安装 Node.js (https://nodejs.org) 或在 3pace 中改用 API Key 连接" && exit 1; fi; fi; ${envPrefix}gemini`;
  }
  if (engine === "grok") {
    return `${LOGIN_PATH_BOOTSTRAP}; if ! command -v grok >/dev/null 2>&1; then echo "正在自动安装 Grok CLI..." && curl -fsSL https://grok.x.ai/install.sh | sh; fi; ${envPrefix}grok`;
  }
  if (engine === "antigravity" || engine === "antigravity-acp") {
    return `${LOGIN_PATH_BOOTSTRAP}; if ! command -v agy >/dev/null 2>&1; then echo "未检测到 Antigravity CLI (agy)，请先安装 Antigravity CLI 并确保 $HOME/.antigravity/bin 在 PATH 中" && exit 1; fi; ${envPrefix}agy`;
  }
  return `echo '${meta?.label ?? engine} API 模式请在设置中填入 API Key'`;
}

export interface AddEngineAccountInput extends AccountBillingMetadata {
  engine: AiEngineId;
  label: string;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  proxyUrl?: string | null;
  pending?: boolean;
  quotaGuard?: AccountQuotaGuard | null;
  setDefault?: boolean;
}

export function addEngineAccount(
  dataDir: string,
  input: AddEngineAccountInput,
): { ok: true; account: EngineAccountProfile; loginCommand: string } {
  const meta = ENGINE_META.find((m) => m.engine === input.engine);
  if (!meta) {
    throw new Error(`Unsupported engine: ${String(input.engine)}`);
  }
  const label = String(input.label ?? "").trim() || `${meta.label} 独立账号`;
  const safeEngineSlug = meta.engine.replace(/[^a-z0-9]/gi, "");
  const id = `acc_${safeEngineSlug}_${crypto.randomBytes(4).toString("hex")}`;
  const profileDir = path.join(dataDir, "engine-profiles", id);
  fs.mkdirSync(path.join(profileDir, ".config"), { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(profileDir, 0o700);
  } catch {
    // ignore
  }

  const stored = loadStoredEngineAccounts(dataDir);
  const apiKey = typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : undefined;
  const baseUrl =
    typeof input.baseUrl === "string" && input.baseUrl.trim()
      ? input.baseUrl.trim().replace(/\/+$/, "")
      : null;
  const defaultModel =
    typeof input.defaultModel === "string" && input.defaultModel.trim()
      ? input.defaultModel.trim()
      : null;
  const proxyUrl = sanitizeProxyUrl(input.proxyUrl) ?? null;
  const isPending = Boolean(input.pending && !apiKey);
  const billing = sanitizeAccountBillingPatch(input);
  const quotaGuard = sanitizeAccountQuotaGuard(input.quotaGuard) ?? null;

  const record: StoredEngineAccountRecord = {
    id,
    engine: meta.engine,
    label,
    profileDir,
    ...(apiKey ? { apiKey } : {}),
    apiKeyConfigured: Boolean(apiKey),
    baseUrl,
    defaultModel,
    proxyUrl,
    isDefault: false,
    authenticated: Boolean(apiKey),
    pending: isPending,
    renewalDay: billing.renewalDay ?? null,
    monthlyCostUsd: billing.monthlyCostUsd ?? null,
    currency: billing.currency ?? null,
    billingCycle: billing.billingCycle ?? null,
    quotaGuard,
    createdAt: Date.now(),
  };
  const existingCustomForEngine = stored.accounts.filter((a) => a.engine === meta.engine);
  const storedEngines = loadStoredEngines(dataDir);
  const savedEngineEntry = storedEngines.engines[meta.engine];
  const envKey = resolveEnvApiKeyForEngine(meta.engine);
  const defaultAccountAuthenticated =
    Boolean(resolveEngineCliBinary(meta)) ||
    Boolean(savedEngineEntry?.apiKey && savedEngineEntry.apiKey.length > 0) ||
    Boolean(envKey && envKey.length > 0);
  const anyExistingCustomAuthenticated = existingCustomForEngine.some(
    (a) => Boolean(a.apiKey && a.apiKey.length > 0) || Boolean(a.authenticated) || detectProfileDirAuthenticated(a.engine, a.profileDir),
  );
  const engineAlreadyHasAuthenticatedAccount =
    defaultAccountAuthenticated || anyExistingCustomAuthenticated;

  stored.accounts.push(record);
  if (input.setDefault && !isPending && (Boolean(apiKey) || !engineAlreadyHasAuthenticatedAccount)) {
    stored.activeByEngine[meta.engine] = id;
  }
  writeStoredEngineAccounts(dataDir, stored);
  invalidateLiveQuotaCache();

  if (apiKey) {
    void ensureOpenCodeHarnessOnDemand();
  }

  return {
    ok: true,
    account: toPublicAccountProfile(record),
    loginCommand: buildEngineLoginCommand(meta.engine, profileDir, false),
  };
}

export function deleteEngineAccount(
  dataDir: string,
  accountId: string,
): { ok: true; deletedId: string; engines: EngineAccountStatus[] } {
  if (parseDefaultAccountEngine(accountId)) {
    throw new Error("默认本机账号不可删除");
  }
  const activeTimer = activeLoginWatchers.get(accountId);
  if (activeTimer) {
    clearInterval(activeTimer);
    activeLoginWatchers.delete(accountId);
  }
  const stored = loadStoredEngineAccounts(dataDir);
  const target = stored.accounts.find((a) => a.id === accountId);
  if (!target) {
    throw new Error(`Engine account not found: ${accountId}`);
  }
  if (target.isDefault) {
    throw new Error("默认本机账号不可删除");
  }
  stored.accounts = stored.accounts.filter((a) => a.id !== accountId);
  if (stored.activeByEngine[target.engine] === accountId) {
    stored.activeByEngine[target.engine] = `default_${target.engine}`;
  }
  writeStoredEngineAccounts(dataDir, stored);
  deleteLiveQuotaCacheEntry(target.engine, target.profileDir);
  invalidateLiveQuotaCache();

  const safeProfilesRoot = path.resolve(path.join(dataDir, "engine-profiles"));
  const resolvedProfileDir = path.resolve(target.profileDir);

  // Clean up non-default Claude OAuth Keychain entry and CLI session BEFORE removing profileDir
  // so re-adding an account never reuses stale credentials.
  if (!target.isDefault && target.engine === "claude" && process.env.THREE_PACE_TEST_MODE !== "1") {
    if (process.platform === "darwin") {
      try {
        const serviceName = computeClaudeKeychainServiceName(resolvedProfileDir, false);
        execFileSync("/usr/bin/security", ["delete-generic-password", "-s", serviceName], {
          timeout: 2_000,
          stdio: "ignore",
        });
      } catch {
        // Keychain entry may already be absent; non-fatal
      }
    }
    const claudeBin = resolveCliBinary("claude");
    if (claudeBin) {
      try {
        execFileSync(claudeBin, ["auth", "logout"], {
          timeout: 3_000,
          stdio: "ignore",
          env: {
            ...process.env,
            CLAUDE_CONFIG_DIR: resolvedProfileDir,
            XDG_CONFIG_HOME: path.join(resolvedProfileDir, ".config"),
          },
        });
      } catch {
        // Best-effort logout; non-fatal
      }
    }
  }

  if (resolvedProfileDir.startsWith(safeProfilesRoot + path.sep)) {
    try {
      fs.rmSync(resolvedProfileDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
  return { ok: true, deletedId: accountId, engines: getEngineStatuses(dataDir) };
}

export const removeEngineAccount = deleteEngineAccount;

export interface UpdateEngineAccountInput extends AccountBillingMetadata {
  label?: string;
  apiKey?: string;
  baseUrl?: string | null;
  defaultModel?: string | null;
  proxyUrl?: string | null;
  pending?: boolean;
  quotaGuard?: AccountQuotaGuard | null;
}

export function updateEngineAccount(
  dataDir: string,
  accountId: string,
  patch: UpdateEngineAccountInput,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
): { ok: true; accountId: string; label: string; account?: EngineAccountProfile; engines: EngineAccountStatus[] } {
  const stored = loadStoredEngineAccounts(dataDir);
  const billingPatch = sanitizeAccountBillingPatch(patch);
  const guardPatch = sanitizeAccountQuotaGuard(patch.quotaGuard);
  const proxyPatch = sanitizeProxyUrl(patch.proxyUrl);
  const defaultEngine = parseDefaultAccountEngine(accountId);
  if (defaultEngine) {
    if (patch.label !== undefined) {
      const trimmed = String(patch.label ?? "").trim();
      if (!trimmed) {
        throw new Error("账号名称不能为空");
      }
      stored.defaultLabels = { ...(stored.defaultLabels ?? {}), [defaultEngine]: trimmed };
    }
    if (hasAnyBillingField(patch)) {
      const prevBilling = stored.defaultBilling?.[defaultEngine] ?? {};
      stored.defaultBilling = {
        ...(stored.defaultBilling ?? {}),
        [defaultEngine]: { ...prevBilling, ...billingPatch },
      };
    }
    if (guardPatch !== undefined) {
      stored.defaultQuotaGuards = {
        ...(stored.defaultQuotaGuards ?? {}),
        [defaultEngine]: guardPatch,
      };
    }
    if (proxyPatch !== undefined) {
      stored.defaultProxies = {
        ...(stored.defaultProxies ?? {}),
        [defaultEngine]: proxyPatch,
      };
    }
    writeStoredEngineAccounts(dataDir, stored);
    invalidateLiveQuotaCache();
    const engines = getEngineStatuses(dataDir, store);
    const defaultId = `default_${defaultEngine}`;
    const account = engines
      .find((e) => e.engine === defaultEngine)
      ?.accounts?.find((a) => a.id === defaultId);
    return {
      ok: true,
      accountId: defaultId,
      label: getDefaultAccountLabel(defaultEngine, stored),
      ...(account ? { account } : {}),
      engines,
    };
  }

  const target = stored.accounts.find((a) => a.id === accountId);
  if (!target) {
    throw new Error(`Engine account not found: ${accountId}`);
  }
  if (patch.label !== undefined) {
    const trimmed = String(patch.label ?? "").trim();
    if (!trimmed) {
      throw new Error("账号名称不能为空");
    }
    target.label = trimmed;
  }
  if (typeof patch.apiKey === "string") {
    if (patch.apiKey.trim() === "") {
      delete target.apiKey;
      target.apiKeyConfigured = false;
    } else {
      target.apiKey = patch.apiKey.trim();
      target.apiKeyConfigured = true;
      target.authenticated = true;
      target.pending = false;
    }
  }
  if (patch.baseUrl !== undefined) {
    target.baseUrl =
      typeof patch.baseUrl === "string" && patch.baseUrl.trim()
        ? patch.baseUrl.trim().replace(/\/+$/, "")
        : null;
  }
  if (patch.defaultModel !== undefined) {
    target.defaultModel =
      typeof patch.defaultModel === "string" && patch.defaultModel.trim()
        ? patch.defaultModel.trim()
        : null;
  }
  if (proxyPatch !== undefined) target.proxyUrl = proxyPatch;
  if (patch.pending !== undefined) target.pending = Boolean(patch.pending);
  if (billingPatch.renewalDay !== undefined) target.renewalDay = billingPatch.renewalDay;
  if (billingPatch.monthlyCostUsd !== undefined) target.monthlyCostUsd = billingPatch.monthlyCostUsd;
  if (billingPatch.currency !== undefined) target.currency = billingPatch.currency;
  if (billingPatch.billingCycle !== undefined) target.billingCycle = billingPatch.billingCycle;
  if (guardPatch !== undefined) target.quotaGuard = guardPatch;

  writeStoredEngineAccounts(dataDir, stored);
  invalidateLiveQuotaCache();
  if (typeof patch.apiKey === "string" && patch.apiKey.trim().length > 0) {
    void ensureOpenCodeHarnessOnDemand();
  }
  const engines = getEngineStatuses(dataDir, store);
  const account = engines
    .find((e) => e.engine === target.engine)
    ?.accounts?.find((a) => a.id === target.id);
  return {
    ok: true,
    accountId: target.id,
    label: target.label,
    ...(account ? { account } : {}),
    engines,
  };
}

export function renameEngineAccount(
  dataDir: string,
  accountId: string,
  label: string,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
  billingPatch?: AccountBillingMetadata,
): { ok: true; accountId: string; label: string; engines: EngineAccountStatus[] } {
  const trimmed = String(label ?? "").trim();
  const hasBilling = hasAnyBillingField(billingPatch);
  if (!trimmed && !hasBilling) {
    throw new Error("账号名称不能为空");
  }
  const res = updateEngineAccount(
    dataDir,
    accountId,
    {
      ...(trimmed ? { label: trimmed } : {}),
      ...(billingPatch ?? {}),
    },
    store,
  );
  return {
    ok: true,
    accountId: res.accountId,
    label: res.label,
    engines: res.engines,
  };
}

export function setActiveEngineAccount(
  dataDir: string,
  engine: AiEngineId,
  accountId: string,
): { ok: true; engine: AiEngineId; activeAccountId: string; engines: EngineAccountStatus[] } {
  const meta = ENGINE_META.find((m) => m.engine === engine);
  if (!meta) throw new Error(`Unsupported engine: ${String(engine)}`);
  const stored = loadStoredEngineAccounts(dataDir);
  const defaultId = `default_${engine}`;
  const parsedDefault = parseDefaultAccountEngine(accountId);
  const isDefault = accountId === defaultId || parsedDefault === engine;
  const custom = stored.accounts.find((a) => a.id === accountId && a.engine === engine);
  if (!isDefault && !custom) {
    throw new Error(`Engine account not found: ${accountId}`);
  }
  const normalizedId = isDefault ? defaultId : accountId;
  stored.activeByEngine[engine] = normalizedId;
  writeStoredEngineAccounts(dataDir, stored);
  invalidateLiveQuotaCache();
  return { ok: true, engine, activeAccountId: normalizedId, engines: getEngineStatuses(dataDir) };
}

function appleScriptQuote(raw: string): string {
  return `"${raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const activeLoginWatchers = new Map<string, ReturnType<typeof setInterval>>();
const LOGIN_POLL_INTERVAL_MS = 2_000;
const LOGIN_POLL_TIMEOUT_MS = 180_000;

interface LoginWatcherStoreLike {
  getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot;
  mutate?: (reason: string, fn: (snap: import("@3pace/shared").AppBootstrapSnapshot) => unknown) => unknown;
  broadcast?: (event: import("@3pace/shared").ServerEvent) => void;
}

function startEngineLoginAuthWatcher(
  dataDir: string,
  accountId: string,
  engine: AiEngineId,
  profileDir: string,
  isDefault: boolean,
  baselineFingerprint: string,
  store?: LoginWatcherStoreLike,
): void {
  const prevTimer = activeLoginWatchers.get(accountId);
  if (prevTimer) {
    clearInterval(prevTimer);
    activeLoginWatchers.delete(accountId);
  }

  const startedAt = Date.now();
  let refreshing = false;

  const stopWatcher = () => {
    const t = activeLoginWatchers.get(accountId);
    if (t) {
      clearInterval(t);
      activeLoginWatchers.delete(accountId);
    }
  };

  const timer = setInterval(() => {
    if (refreshing) return;
    if (Date.now() - startedAt >= LOGIN_POLL_TIMEOUT_MS) {
      stopWatcher();
      // Clean up unauthenticated pending ghost account on timeout
      if (!isDefault) {
        try {
          const latest = loadStoredEngineAccounts(dataDir);
          const rec = latest.accounts.find((a) => a.id === accountId);
          if (
            rec &&
            rec.pending &&
            !rec.authenticated &&
            !detectProfileDirAuthenticated(rec.engine, rec.profileDir) &&
            !hasValidLiveQuotaSnapshot(rec.engine, rec.profileDir)
          ) {
            deleteEngineAccount(dataDir, accountId);
            store?.mutate?.("engine_account_pending_expired", () => null);
          }
        } catch {
          // ignore cleanup error
        }
      }
      return;
    }

    const currentFingerprint = getProfileAuthFingerprint(engine, profileDir);
    const hasAuthNow =
      detectProfileDirAuthenticated(engine, profileDir) ||
      hasValidLiveQuotaSnapshot(engine, profileDir);
    const detectedChange = isDefault
      ? hasAuthNow && currentFingerprint !== baselineFingerprint
      : hasAuthNow && (baselineFingerprint === "" || currentFingerprint !== baselineFingerprint);

    if (!detectedChange) return;

    refreshing = true;
    stopWatcher();

    try {
      if (!isDefault) {
        const latestAccounts = loadStoredEngineAccounts(dataDir);
        const rec = latestAccounts.accounts.find((a) => a.id === accountId);
        if (rec && (!rec.authenticated || rec.pending)) {
          rec.authenticated = true;
          rec.pending = false;
          writeStoredEngineAccounts(dataDir, latestAccounts);
        }
      }
    } catch {
      // ignore non-fatal persistence update
    }

    invalidateLiveQuotaCache();
    void refreshLiveEngineQuotas(dataDir, { force: true })
      .catch(() => {})
      .finally(() => {
        try {
          getEngineStatuses(dataDir, store);
          store?.mutate?.("engine_account_authenticated", () => null);
          store?.broadcast?.({
            type: "engine_account_authenticated",
            engine,
            accountId,
            at: Date.now(),
          });
        } catch {
          // ignore notification error
        }
      });
  }, LOGIN_POLL_INTERVAL_MS);

  timer.unref?.();
  activeLoginWatchers.set(accountId, timer);
}

export function launchEngineAccountLogin(
  dataDir: string,
  accountId: string,
  store?: LoginWatcherStoreLike,
): { ok: true; command: string; message: string } {
  const stored = loadStoredEngineAccounts(dataDir);
  let engine: AiEngineId;
  let profileDir: string;
  let isDefault = false;
  let label = "默认本机账号";

  const parsedDefault = parseDefaultAccountEngine(accountId);
  if (parsedDefault) {
    engine = parsedDefault;
    profileDir = os.homedir();
    isDefault = true;
    label = getDefaultAccountLabel(engine, stored);
  } else {
    const found = stored.accounts.find((a) => a.id === accountId);
    if (!found) throw new Error(`Engine account not found: ${accountId}`);
    engine = found.engine;
    profileDir = found.profileDir;
    label = found.label;
    fs.mkdirSync(path.join(profileDir, ".config"), { recursive: true, mode: 0o700 });
  }

  invalidateLiveQuotaCache();
  const baselineFingerprint = getProfileAuthFingerprint(engine, profileDir);

  const command = buildEngineLoginCommand(engine, profileDir, isDefault);
  let openedTerminal = false;
  if (process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1") {
    try {
      const script = `tell application "Terminal"\nactivate\ndo script ${appleScriptQuote(command)}\nend tell`;
      execFileSync("/usr/bin/osascript", ["-e", script], {
        encoding: "utf8",
        timeout: 5_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      openedTerminal = true;
    } catch {
      openedTerminal = false;
    }
  }

  if (openedTerminal && process.env.THREE_PACE_TEST_MODE !== "1") {
    startEngineLoginAuthWatcher(dataDir, accountId, engine, profileDir, isDefault, baselineFingerprint, store);
  }

  const message = openedTerminal
    ? `已在 macOS「终端」中为账号「${label}」打开独立隔离登录窗口，请按终端提示完成授权。`
    : `已生成账号「${label}」独立隔离登录命令，可在终端直接执行：${command}`;

  return { ok: true, command, message };
}

function injectProxyEnv(env: Record<string, string>, proxyUrl?: string | null): void {
  const cleaned = sanitizeProxyUrl(proxyUrl);
  if (!cleaned) return;
  env.HTTP_PROXY = cleaned;
  env.HTTPS_PROXY = cleaned;
  env.ALL_PROXY = cleaned;
  env.http_proxy = cleaned;
  env.https_proxy = cleaned;
  env.all_proxy = cleaned;
}

export function resolveAccountExecutionContext(
  dataDir: string,
  engine: AiEngineId,
  accountProfileId?: string | null,
): {
  profile: EngineAccountProfile;
  env: Record<string, string>;
  apiCreds: { apiKey: string; baseUrl: string; model: string } | null;
} {
  const storedAccounts = loadStoredEngineAccounts(dataDir);
  const defaultId = `default_${engine}`;
  const targetId =
    (accountProfileId && accountProfileId.trim()) ||
    storedAccounts.activeByEngine[engine] ||
    defaultId;

  const customRecord =
    targetId !== defaultId
      ? storedAccounts.accounts.find((a) => a.id === targetId && (a.engine === engine || (engine === "antigravity-acp" && a.engine === "antigravity") || (engine === "antigravity" && a.engine === "antigravity-acp"))) ??
        storedAccounts.accounts.find((a) => a.id === targetId)
      : undefined;

  const enrichedPath = resolveUserShellPath();

  if (!customRecord) {
    const defBilling = storedAccounts.defaultBilling?.[engine];
    const defGuard = storedAccounts.defaultQuotaGuards?.[engine] ?? null;
    const defProxy = storedAccounts.defaultProxies?.[engine] ?? null;
    const env: Record<string, string> = { PATH: enrichedPath };
    injectProxyEnv(env, defProxy);
    return {
      profile: {
        id: defaultId,
        engine,
        label: getDefaultAccountLabel(engine, storedAccounts),
        profileDir: os.homedir(),
        isDefault: true,
        active: true,
        proxyUrl: defProxy,
        renewalDay: defBilling?.renewalDay ?? null,
        monthlyCostUsd: defBilling?.monthlyCostUsd ?? null,
        currency: defBilling?.currency ?? null,
        billingCycle: defBilling?.billingCycle ?? null,
        quotaGuard: defGuard,
        createdAt: 0,
      },
      env,
      apiCreds: resolveApiCredentials(dataDir, engine),
    };
  }

  fs.mkdirSync(path.join(customRecord.profileDir, ".config"), { recursive: true, mode: 0o700 });
  if (engine === "grok" || engine === "antigravity" || engine === "antigravity-acp") {
    ensureMacKeychainSymlinkInProfileDir(customRecord.profileDir);
  }
  const xdgConfig = path.join(customRecord.profileDir, ".config");
  const env: Record<string, string> = {
    PATH: enrichedPath,
    CODEX_HOME: customRecord.profileDir,
    CLAUDE_CONFIG_DIR: customRecord.profileDir,
    GEMINI_CLI_HOME: customRecord.profileDir,
    ...(engine === "gemini" ? { GEMINI_FORCE_FILE_STORAGE: "true" } : {}),
    XDG_CONFIG_HOME: xdgConfig,
    ...(engine === "grok" || engine === "antigravity" || engine === "antigravity-acp"
      ? { HOME: customRecord.profileDir }
      : {}),
  };
  injectProxyEnv(env, customRecord.proxyUrl);

  if (customRecord.apiKey) {
    if (engine === "codex" || engine === "openai") {
      env.OPENAI_API_KEY = customRecord.apiKey;
      if (customRecord.baseUrl) env.OPENAI_BASE_URL = customRecord.baseUrl;
    } else if (engine === "claude") {
      env.ANTHROPIC_API_KEY = customRecord.apiKey;
      if (customRecord.baseUrl) env.ANTHROPIC_BASE_URL = customRecord.baseUrl;
    } else if (engine === "grok") {
      env.XAI_API_KEY = customRecord.apiKey;
    } else if (engine === "deepseek") {
      env.DEEPSEEK_API_KEY = customRecord.apiKey;
    } else if (engine === "kimi") {
      env.MOONSHOT_API_KEY = customRecord.apiKey;
    } else if (engine === "qwen") {
      env.DASHSCOPE_API_KEY = customRecord.apiKey;
    } else if (engine === "glm") {
      env.ZHIPU_API_KEY = customRecord.apiKey;
    } else if (engine === "minimax") {
      env.MINIMAX_API_KEY = customRecord.apiKey;
    } else if (engine === "muse") {
      env.MUSE_API_KEY = customRecord.apiKey;
    } else if (engine === "step") {
      env.STEPFUN_API_KEY = customRecord.apiKey;
    } else if (engine === "hunyuan") {
      env.HUNYUAN_API_KEY = customRecord.apiKey;
    } else if (engine === "doubao") {
      env.ARK_API_KEY = customRecord.apiKey;
    } else {
      env.GEMINI_API_KEY = customRecord.apiKey;
      env.GOOGLE_API_KEY = customRecord.apiKey;
    }
  }

  const meta = ENGINE_META.find((m) => m.engine === engine) ?? ENGINE_META[3]!;
  const apiCreds = customRecord.apiKey
    ? {
        apiKey: customRecord.apiKey,
        baseUrl: (customRecord.baseUrl || meta.defaultBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, ""),
        model: customRecord.defaultModel || meta.defaultModel,
      }
    : resolveApiCredentials(dataDir, engine);

  return {
    profile: toPublicAccountProfile(customRecord),
    env,
    apiCreds,
  };
}

function isSameEngineOrUnifiedGemini(a: AiEngineId, b: AiEngineId): boolean {
  if (a === b) return true;
  const geminiSet = new Set<AiEngineId>(["antigravity", "antigravity-acp", "gemini"]);
  return geminiSet.has(a) && geminiSet.has(b);
}

function computeQuotaForEngine(
  engine: AiEngineId,
  profileDir: string,
  accountId: string | null,
  isDefault: boolean,
  available: boolean,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
): EngineQuotaReading {
  const live = available ? getCachedLiveQuota(engine, profileDir) : null;

  let charsDay = 0;
  let turnsDay = 0;

  if (store && available) {
    const snap = store.getSnapshot();
    const dayAgo = Date.now() - 24 * 3600_000;
    const botIds = new Set(
      snap.bots
        .filter((b) => {
          if (!isSameEngineOrUnifiedGemini(b.engine, engine)) return false;
          if (!accountId) return true;
          if (isDefault) return !b.accountProfileId || b.accountProfileId === accountId || b.accountProfileId.startsWith("default_");
          return b.accountProfileId === accountId;
        })
        .map((b) => b.id),
    );

    for (const msgs of Object.values(snap.messagesByThread ?? {})) {
      for (const m of msgs) {
        if (m.role !== "bot" || !m.senderBotId || !botIds.has(m.senderBotId)) continue;
        if (m.createdAt >= dayAgo) {
          charsDay += (m.text || "").length;
          turnsDay += 1;
        }
      }
    }
  }

  const tokensToday = Math.ceil((charsDay * 2.4) / 3.2);
  const ratePer1k =
    engine === "claude"
      ? 0.012
      : engine === "codex" || engine === "openai" || engine === "grok"
        ? 0.008
        : engine === "deepseek" ||
            engine === "kimi" ||
            engine === "qwen" ||
            engine === "glm" ||
            engine === "minimax" ||
            engine === "muse" ||
            engine === "step" ||
            engine === "hunyuan" ||
            engine === "doubao"
          ? 0.002
          : 0.004;
  const estimatedCostUsd = Number(((tokensToday / 1000) * ratePer1k).toFixed(3));

  const fiveHourAvailable = Boolean(live?.fiveHourAvailable);
  const sevenDayAvailable = Boolean(live?.sevenDayAvailable);
  const fiveHourUsedPct = fiveHourAvailable ? (live?.fiveHourUsedPct ?? 0) : 0;
  const weeklyUsedPct = sevenDayAvailable ? (live?.weeklyUsedPct ?? 0) : 0;
  const fiveHourLeftPct = fiveHourAvailable ? (live?.fiveHourLeftPct ?? Math.max(0, 100 - fiveHourUsedPct)) : null;
  const sevenDayLeftPct = sevenDayAvailable ? (live?.sevenDayLeftPct ?? Math.max(0, 100 - weeklyUsedPct)) : null;

  const status =
    (fiveHourAvailable && fiveHourUsedPct >= 85) || (sevenDayAvailable && weeklyUsedPct >= 90)
      ? "warning"
      : "healthy";

  let resetLabel: string;
  if (!available) {
    resetLabel = "未连接";
  } else if (fiveHourAvailable || sevenDayAvailable) {
    const parts: string[] = [];
    if (fiveHourAvailable && fiveHourLeftPct !== null) parts.push(`5h 剩余 ${fiveHourLeftPct}%`);
    if (sevenDayAvailable && sevenDayLeftPct !== null) parts.push(`7天剩余 ${sevenDayLeftPct}%`);
    resetLabel = parts.join(" · ");
  } else if (live?.modelQuotas && live.modelQuotas.length > 0) {
    const first = live.modelQuotas[0]!;
    resetLabel = `${first.name} 剩余 ${first.leftPct}%`;
  } else if (turnsDay > 0) {
    resetLabel = `今日 ${turnsDay} 轮 · 约 ${tokensToday.toLocaleString()} tokens`;
  } else if (live?.planLabel) {
    resetLabel = `已连接 · ${live.planLabel}`;
  } else {
    resetLabel = "已就绪";
  }

  return {
    fiveHourUsedPct,
    weeklyUsedPct,
    fiveHourAvailable,
    fiveHourLeftPct,
    fiveHourResetsAt: fiveHourAvailable ? (live?.fiveHourResetsAt ?? null) : null,
    sevenDayAvailable,
    sevenDayLeftPct,
    sevenDayResetsAt: sevenDayAvailable ? (live?.sevenDayResetsAt ?? null) : null,
    planLabel: live?.planLabel ?? null,
    ...(live?.modelQuotas ? { modelQuotas: live.modelQuotas } : {}),
    liveCheckedAt: live?.liveCheckedAt ?? null,
    tokensToday,
    turnsToday: turnsDay,
    estimatedCostUsd,
    status,
    resetLabel,
  };
}

export function inferPlanMonthlyCostUsd(engine: AiEngineId, planLabel?: string | null): number | null {
  const label = (planLabel ?? "").trim().toLowerCase();
  if (!label) return null;
  if (engine === "codex" || engine === "openai") {
    if (label.includes("pro max") || /\bpro\b/.test(label)) return 200;
    if (label.includes("team") || label.includes("business")) return 30;
    if (label.includes("plus")) return 20;
    return null;
  }
  if (engine === "claude") {
    if (label.includes("20x")) return 200;
    if (label.includes("5x") || /\bmax\b/.test(label)) return 100;
    if (label.includes("team")) return 30;
    if (label.includes("pro") || label.includes("claude code")) return 20;
    return null;
  }
  if (engine === "gemini" || engine === "antigravity" || engine === "antigravity-acp") {
    if (label.includes("ultra")) return 249.99;
    if (label.includes("pro") || label.includes("antigravity") || label.includes("one")) return 19.99;
    return null;
  }
  if (engine === "grok") {
    if (label.includes("heavy")) return 300;
    if (label.includes("supergrok")) return 30;
    if (label.includes("grok")) return 30;
    return null;
  }
  return null;
}

function applyPlanBillingFallback(
  profile: EngineAccountProfile,
  inferredRenewalDay?: number | null,
): EngineAccountProfile {
  const hasCustomRenewal = typeof profile.renewalDay === "number" && Number.isFinite(profile.renewalDay);
  const autoRenewalDay =
    !hasCustomRenewal &&
    typeof inferredRenewalDay === "number" &&
    Number.isFinite(inferredRenewalDay) &&
    inferredRenewalDay >= 1 &&
    inferredRenewalDay <= 31
      ? Math.round(inferredRenewalDay)
      : null;
  const withRenewal: EngineAccountProfile = hasCustomRenewal
    ? { ...profile, renewalDaySource: "custom" }
    : autoRenewalDay !== null
      ? { ...profile, renewalDay: autoRenewalDay, renewalDaySource: "auto" }
      : { ...profile, renewalDaySource: null };

  if (typeof withRenewal.monthlyCostUsd === "number" && Number.isFinite(withRenewal.monthlyCostUsd)) {
    return { ...withRenewal, costSource: "custom" };
  }
  if (withRenewal.billingCycle === "payg") {
    return { ...withRenewal, costSource: "custom" };
  }
  const inferred = inferPlanMonthlyCostUsd(withRenewal.engine, withRenewal.quota?.planLabel);
  if (inferred !== null) {
    return {
      ...withRenewal,
      monthlyCostUsd: inferred,
      currency: withRenewal.currency ?? "USD",
      billingCycle: withRenewal.billingCycle ?? "monthly",
      costSource: "plan",
    };
  }
  return { ...withRenewal, costSource: null };
}

export interface AccountQuotaGuardEvaluation {
  allowed: boolean;
  reason?: string;
  action: "allow" | "fallback" | "warn" | "block";
  maxSingleTurnTokens?: number | null;
  maxSingleTurnPct?: number | null;
  guard?: AccountQuotaGuard | null;
}

export function evaluateAccountQuotaGuard(
  dataDir: string,
  engine: AiEngineId,
  accountId?: string | null,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
): AccountQuotaGuardEvaluation {
  const statuses = getEngineStatuses(dataDir, store);
  const engineStatus = statuses.find((s) => s.engine === engine);
  const accounts = engineStatus?.accounts ?? [];
  const targetId = (accountId && accountId.trim()) || engineStatus?.activeAccountId || `default_${engine}`;
  const profile =
    accounts.find((a) => a.id === targetId) ??
    accounts.find((a) => a.active) ??
    accounts[0];
  const guard = profile?.quotaGuard ?? null;
  if (!guard) {
    return { allowed: true, action: "allow", maxSingleTurnTokens: null, maxSingleTurnPct: null, guard: null };
  }

  const quota = profile?.quota ?? engineStatus?.quota;
  const maxSingleTurnTokens = guard.maxSingleTurnTokens ?? null;
  const maxSingleTurnPct = guard.maxSingleTurnPct ?? null;
  const isSubscriptionAccount =
    !OPENAI_COMPAT_ENGINES.has(engine) || Boolean(quota?.fiveHourAvailable || quota?.sevenDayAvailable);

  const reasons: string[] = [];

  if (isSubscriptionAccount) {
    // Bug 1 Fix: maxDailyPct ONLY compares against 5-hour / daily window when fiveHourAvailable === true.
    // NEVER compare 7-day cumulative weeklyUsedPct against maxDailyPct!
    const fiveHourUsedPct =
      quota?.fiveHourAvailable && typeof quota.fiveHourUsedPct === "number"
        ? quota.fiveHourUsedPct
        : null;
    const weeklyUsedPct =
      quota?.sevenDayAvailable && typeof quota.weeklyUsedPct === "number"
        ? quota.weeklyUsedPct
        : null;
    const windowLeftPct = quota?.fiveHourAvailable
      ? (quota.fiveHourLeftPct ?? Math.max(0, 100 - (quota.fiveHourUsedPct ?? 0)))
      : quota?.sevenDayAvailable
        ? (quota.sevenDayLeftPct ?? Math.max(0, 100 - (quota.weeklyUsedPct ?? 0)))
        : null;

    if (guard.maxDailyPct != null && fiveHourUsedPct !== null && fiveHourUsedPct >= guard.maxDailyPct) {
      reasons.push(
        `账号「${profile?.label ?? engine}」5h/日窗口配额已用 ${fiveHourUsedPct}%，达到上限 ${guard.maxDailyPct}%`,
      );
    }
    if (guard.maxWeeklyPct != null && weeklyUsedPct !== null && weeklyUsedPct >= guard.maxWeeklyPct) {
      reasons.push(
        `账号「${profile?.label ?? engine}」7天累计配额已用 ${weeklyUsedPct}%，达到周上限 ${guard.maxWeeklyPct}%`,
      );
    }
    if (guard.maxSingleTurnPct != null && windowLeftPct !== null && windowLeftPct < guard.maxSingleTurnPct) {
      reasons.push(
        `账号「${profile?.label ?? engine}」剩余窗口配额 ${windowLeftPct}%，低于单轮护栏保留线 ${guard.maxSingleTurnPct}%`,
      );
    }
  }

  const tokensToday = quota?.tokensToday ?? 0;
  if (guard.maxDailyTokens != null && tokensToday >= guard.maxDailyTokens) {
    reasons.push(
      `账号「${profile?.label ?? engine}」今日已用约 ${tokensToday.toLocaleString()} tokens，达到单日护栏上限 ${guard.maxDailyTokens.toLocaleString()} tokens`,
    );
  }

  if (reasons.length === 0) {
    return {
      allowed: true,
      action: "allow",
      maxSingleTurnTokens,
      maxSingleTurnPct,
      guard,
    };
  }

  const onLimit = guard.onLimitAction ?? "warn";
  const reason = reasons.join("；");
  if (onLimit === "block") {
    return { allowed: false, action: "block", reason, maxSingleTurnTokens, maxSingleTurnPct, guard };
  }
  if (onLimit === "fallback") {
    return { allowed: false, action: "fallback", reason, maxSingleTurnTokens, maxSingleTurnPct, guard };
  }
  return { allowed: true, action: "warn", reason, maxSingleTurnTokens, maxSingleTurnPct, guard };
}

export function getEngineStatuses(
  dataDir: string,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
): EngineAccountStatus[] {
  hydrateLiveQuotaCache(dataDir);
  const stored = loadStoredEngines(dataDir);
  const storedAccounts = loadStoredEngineAccounts(dataDir);
  let storedAccountsDirty = false;
  const statuses = ENGINE_META.map((meta) => {
    const cliPath = resolveEngineCliBinary(meta);
    const saved = stored.engines[meta.engine];
    const envKey = resolveEnvApiKeyForEngine(meta.engine);
    const customForEngine = storedAccounts.accounts.filter((a) => a.engine === meta.engine);
    const anyCustomKey = customForEngine.some((a) => Boolean(a.apiKey && a.apiKey.length > 0));
    const sysApiKeyConfigured = Boolean((saved?.apiKey && saved.apiKey.length > 0) || (envKey && envKey.length > 0));
    const apiKeyConfigured = sysApiKeyConfigured || anyCustomKey;
    const baseUrl = saved?.baseUrl ?? meta.defaultBaseUrl;
    const models = discoverModelsForEngine(meta.engine);
    const defaultModel =
      saved?.defaultModel ??
      (models.some((m) => m.id === meta.defaultModel) ? meta.defaultModel : (models[0]?.id ?? meta.defaultModel));
    const cliInstalled = Boolean(cliPath);
    const available = cliInstalled || apiKeyConfigured;

    const defaultId = `default_${meta.engine}`;
    const homeDir = os.homedir();
    const defBilling = storedAccounts.defaultBilling?.[meta.engine];
    const defGuard = storedAccounts.defaultQuotaGuards?.[meta.engine] ?? null;
    const defProxy = storedAccounts.defaultProxies?.[meta.engine] ?? null;
    const defaultAccount: EngineAccountProfile = {
      id: defaultId,
      engine: meta.engine,
      label: getDefaultAccountLabel(meta.engine, storedAccounts),
      email: extractAccountEmail(meta.engine, homeDir, true),
      profileDir: homeDir,
      apiKeyConfigured: sysApiKeyConfigured,
      baseUrl: baseUrl ?? null,
      defaultModel,
      isDefault: true,
      authenticated: cliInstalled || sysApiKeyConfigured,
      proxyUrl: defProxy,
      quota: computeQuotaForEngine(meta.engine, homeDir, defaultId, true, cliInstalled || sysApiKeyConfigured, store),
      renewalDay: defBilling?.renewalDay ?? null,
      monthlyCostUsd: defBilling?.monthlyCostUsd ?? null,
      currency: defBilling?.currency ?? null,
      billingCycle: defBilling?.billingCycle ?? null,
      quotaGuard: defGuard,
      createdAt: 0,
    };
    const defaultConnected = cliInstalled || sysApiKeyConfigured;
    const rawAccounts: EngineAccountProfile[] = [
      ...(defaultConnected ? [defaultAccount] : []),
      ...customForEngine.map((rec) => {
        const pub = toPublicAccountProfile(rec);
        if (pub.authenticated && (rec.pending || !rec.authenticated)) {
          rec.authenticated = true;
          rec.pending = false;
          storedAccountsDirty = true;
        }
        pub.quota = computeQuotaForEngine(meta.engine, pub.profileDir, pub.id, false, Boolean(pub.authenticated || cliInstalled), store);
        return pub;
      }),
    ];
    const savedActive = storedAccounts.activeByEngine[meta.engine];
    const activeAccountId =
      savedActive && rawAccounts.some((a) => a.id === savedActive)
        ? savedActive
        : (rawAccounts[0]?.id ?? null);
    const accounts: EngineAccountProfile[] = rawAccounts.map((acc) => {
      const liveQuota = getCachedLiveQuota(meta.engine, acc.profileDir);
      let inferredRenewalDay = liveQuota?.inferredRenewalDay ?? null;
      if (
        inferredRenewalDay === null &&
        meta.engine === "codex" &&
        (process.env.THREE_PACE_TEST_MODE !== "1" || process.env.THREE_PACE_QUOTA_LIVE_TEST === "1" || !acc.isDefault)
      ) {
        inferredRenewalDay = extractCodexJwtSubscriptionMeta(acc.profileDir).inferredRenewalDay;
      }
      return applyPlanBillingFallback(
        {
          ...acc,
          active: acc.id === activeAccountId,
        },
        inferredRenewalDay,
      );
    });
    const activeProfile = accounts.find((a) => a.id === activeAccountId) ?? accounts[0] ?? null;

    return {
      engine: meta.engine,
      label: meta.label,
      ...(activeProfile ? { accountName: activeProfile.label } : {}),
      cliInstalled,
      cliPath,
      apiKeyConfigured,
      baseUrl,
      defaultModel,
      defaultModelLabel: formatModelDisplayName(defaultModel),
      models,
      accounts,
      activeAccountId,
      quota: activeProfile?.quota ?? computeQuotaForEngine(meta.engine, homeDir, null, true, available, store),
      supportsMultiLocalOAuth: Boolean(meta.supportsMultiLocalOAuth),
      available,
    };
  });
  if (storedAccountsDirty) {
    try {
      writeStoredEngineAccounts(dataDir, storedAccounts);
    } catch {
      // ignore non-fatal persistence update
    }
  }
  return statuses;
}

// ─── Anti-Risk-Control: Same-Engine Same-IP Concurrency & Fairness Guard ─────

export const DEFAULT_ENGINE_MAX_CONCURRENCY = 16;

export function getEngineMaxConcurrency(): number {
  const raw = process.env.THREEPACE_ENGINE_MAX_CONCURRENCY;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return Math.min(128, parsed);
    }
  }
  return DEFAULT_ENGINE_MAX_CONCURRENCY;
}

interface EngineIpSlotState {
  activeAccountId: string | null;
  activeCount: number;
  waiters: Array<{ accountId: string; resolve: () => void }>;
}

const engineIpSlots = new Map<string, EngineIpSlotState>();

function buildEngineIpKey(engine: AiEngineId, proxyUrl?: string | null): string {
  const normalizedProxy = sanitizeProxyUrl(proxyUrl)?.toLowerCase() ?? "__direct__";
  return `${engine}::${normalizedProxy}`;
}

/**
 * Serializes concurrent executions from DIFFERENT accounts of the same engine
 * that share the same effective exit IP (both direct or identical proxyUrl),
 * while allowing generous concurrency (default 16, configurable via
 * THREEPACE_ENGINE_MAX_CONCURRENCY) for the active account and fair handoff
 * without starving other queued accounts.
 */
export async function acquireEngineIpSlot(
  engine: AiEngineId,
  accountId: string,
  proxyUrl?: string | null,
  signal?: AbortSignal,
): Promise<() => void> {
  if (signal?.aborted) {
    throw new Error("Aborted while waiting for engine execution slot");
  }
  const key = buildEngineIpKey(engine, proxyUrl);
  const acct = accountId.trim() || `default_${engine}`;
  const maxConcurrency = getEngineMaxConcurrency();
  let state = engineIpSlots.get(key);
  if (!state) {
    state = { activeAccountId: null, activeCount: 0, waiters: [] };
    engineIpSlots.set(key, state);
  }

  const canEnterNow =
    (state.activeAccountId === null ||
      (state.activeAccountId === acct && state.waiters.length === 0)) &&
    state.activeCount < maxConcurrency;

  if (canEnterNow) {
    state.activeAccountId = acct;
    state.activeCount += 1;
  } else {
    await new Promise<void>((resolve, reject) => {
      const waiter = {
        accountId: acct,
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        const idx = state!.waiters.indexOf(waiter);
        if (idx >= 0) state!.waiters.splice(idx, 1);
        reject(new Error("Aborted while waiting for engine execution slot"));
      };
      if (signal) {
        if (signal.aborted) {
          reject(new Error("Aborted while waiting for engine execution slot"));
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      state!.waiters.push(waiter);
    });
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = engineIpSlots.get(key);
    if (!current) return;
    current.activeCount = Math.max(0, current.activeCount - 1);
    const limit = getEngineMaxConcurrency();

    if (current.activeCount > 0) {
      // If the head waiter belongs to the same active account and a slot freed up, wake it
      const toWakeSame: Array<() => void> = [];
      while (
        current.activeCount < limit &&
        current.waiters.length > 0 &&
        current.waiters[0]!.accountId === current.activeAccountId
      ) {
        const next = current.waiters.shift()!;
        current.activeCount += 1;
        toWakeSame.push(next.resolve);
      }
      for (const wake of toWakeSame) wake();
      return;
    }

    if (current.waiters.length > 0) {
      const nextAcct = current.waiters[0]!.accountId;
      current.activeAccountId = nextAcct;
      const toWake: Array<() => void> = [];
      const remaining: Array<{ accountId: string; resolve: () => void }> = [];
      for (const w of current.waiters) {
        if (w.accountId === nextAcct && current.activeCount < limit) {
          current.activeCount += 1;
          toWake.push(w.resolve);
        } else {
          remaining.push(w);
        }
      }
      current.waiters = remaining;
      for (const wake of toWake) wake();
    } else {
      engineIpSlots.delete(key);
    }
  };
}

// ─── Same-Engine Multi-Account Cooldown & Auto-Failover ─────────────────────

interface AccountRateLimitRecord {
  until: number;
  reason?: string;
}

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30 * 60_000;
const accountRateLimitCooldowns = new Map<string, AccountRateLimitRecord>();

function rateLimitKey(engine: AiEngineId, accountId: string): string {
  return `${engine}::${accountId}`;
}

export function markAccountRateLimited(
  engine: AiEngineId,
  accountId: string,
  opts?: number | { cooldownMs?: number; resetsAtIso?: string | null; reason?: string },
): void {
  const now = Date.now();
  let until = now + DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  let reason: string | undefined;

  if (typeof opts === "number") {
    until = now + Math.max(1_000, Math.round(opts));
  } else if (opts && typeof opts === "object") {
    reason = typeof opts.reason === "string" && opts.reason.trim() ? opts.reason.trim() : undefined;
    const parsedReset =
      typeof opts.resetsAtIso === "string" && opts.resetsAtIso.trim()
        ? Date.parse(opts.resetsAtIso.trim())
        : NaN;
    if (Number.isFinite(parsedReset) && parsedReset > now) {
      until = parsedReset;
    } else if (typeof opts.cooldownMs === "number" && Number.isFinite(opts.cooldownMs)) {
      until = now + Math.max(1_000, Math.round(opts.cooldownMs));
    }
  }

  accountRateLimitCooldowns.set(rateLimitKey(engine, accountId), {
    until,
    ...(reason ? { reason } : {}),
  });
}

export function isAccountRateLimited(
  engine: AiEngineId,
  accountId: string,
  now = Date.now(),
): { limited: boolean; until?: number; reason?: string } {
  const key = rateLimitKey(engine, accountId);
  const entry = accountRateLimitCooldowns.get(key);
  if (!entry) return { limited: false };
  if (now >= entry.until) {
    accountRateLimitCooldowns.delete(key);
    return { limited: false };
  }
  return {
    limited: true,
    until: entry.until,
    ...(entry.reason ? { reason: entry.reason } : {}),
  };
}

export function clearAccountRateLimit(engine: AiEngineId, accountId: string): void {
  accountRateLimitCooldowns.delete(rateLimitKey(engine, accountId));
}

export function clearAllAccountRateLimits(): void {
  accountRateLimitCooldowns.clear();
}

export function clearAccountRateLimitCooldowns(): void {
  clearAllAccountRateLimits();
}

const RATE_LIMIT_ERROR_RE =
  /\b429\b|rate[\s_-]?limit|too many requests|insufficient_quota|usage[\s_-]?limit|exceeded.*quota|\bquota\b.*(exceed|exhaust|limit|full|reach)|you(?:'ve)?\s+(?:hit|reached)\s+(?:your\s+)?(?:usage\s+)?limit|out of extra usage/i;

export function isRateLimitOrQuotaError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return RATE_LIMIT_ERROR_RE.test(text);
}

function scoreAccountRemainingQuota(acc: EngineAccountProfile, modelId?: string | null): number {
  if (isAccountRateLimited(acc.engine, acc.id).limited) return -1;
  const q = acc.quota;
  const scoped = getModelScopedLeftPct(q, modelId);
  const hasKnownQuota = Boolean(q && (q.fiveHourAvailable || q.sevenDayAvailable || scoped));
  // Neutral score for uncached accounts: strictly lower than known healthy accounts (>0% left),
  // but still above exhausted (0%) and rate-limited (-1) accounts.
  if (!hasKnownQuota || !q) return 50;

  let base = 100;
  if (q.fiveHourAvailable && typeof q.fiveHourLeftPct === "number") {
    base = Math.min(base, q.fiveHourLeftPct);
  } else if (q.fiveHourAvailable) {
    base = Math.min(base, Math.max(0, 100 - (q.fiveHourUsedPct ?? 0)));
  }
  if (q.sevenDayAvailable && typeof q.sevenDayLeftPct === "number") {
    base = Math.min(base, q.sevenDayLeftPct);
  } else if (q.sevenDayAvailable) {
    base = Math.min(base, Math.max(0, 100 - (q.weeklyUsedPct ?? 0)));
  }
  if (scoped) {
    base = Math.min(base, scoped.leftPct);
  }
  return base <= 0 ? 0 : 100 + base;
}

export function findNextAvailableSameEngineAccount(
  dataDir: string,
  engine: AiEngineId,
  excludeAccountId: string | Iterable<string>,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
  modelId?: string | null,
): EngineAccountProfile | null {
  const excluded =
    typeof excludeAccountId === "string"
      ? new Set([excludeAccountId])
      : new Set(excludeAccountId);
  const statuses = getEngineStatuses(dataDir, store);
  const engineStatus = statuses.find((s) => s.engine === engine);
  if (!engineStatus?.accounts || engineStatus.accounts.length <= 1) return null;

  const now = Date.now();
  const candidates = engineStatus.accounts.filter((acc) => {
    if (excluded.has(acc.id)) return false;
    if (!acc.authenticated || acc.pending) return false;
    if (isAccountRateLimited(engine, acc.id, now).limited) return false;
    const guard = evaluateAccountQuotaGuard(dataDir, engine, acc.id, store);
    if (!guard.allowed) return false;
    const scoped = getModelScopedLeftPct(acc.quota, modelId);
    if (scoped && scoped.leftPct <= 0) return false;
    return true;
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => scoreAccountRemainingQuota(b, modelId) - scoreAccountRemainingQuota(a, modelId));
  return candidates[0] ?? null;
}

export interface ModelAccountResolution {
  accountId: string | null;
  accountLabel?: string;
  switchedFrom: string | null;
  reason?: string;
}

/**
 * Resolves the best available account for `(engine, modelId)` starting from `preferredAccountId`.
 * Checks both overall 5h/7d windows, per-account quota guard, rate-limit cooldowns,
 * AND model-scoped quotas (e.g. Claude Fable 7d/5h).
 * If `preferredAccountId` is exhausted/blocked and another connected account for the same engine
 * is healthy for `modelId` (> 0% remaining), automatically fails over to that account.
 */
export function resolveBestAvailableAccountForModel(
  dataDir: string,
  store: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot } | undefined,
  engine: AiEngineId,
  preferredAccountId?: string | null,
  modelId?: string | null,
  opts?: { engineStatuses?: EngineAccountStatus[]; excludeAccountIds?: Iterable<string> },
): ModelAccountResolution {
  const statuses = opts?.engineStatuses ?? getEngineStatuses(dataDir, store);
  const engineStatus = statuses.find((s) => s.engine === engine);
  const accounts = engineStatus?.accounts ?? [];
  const excluded = new Set<string>(opts?.excludeAccountIds ?? []);

  const targetId =
    (preferredAccountId && preferredAccountId.trim()) ||
    engineStatus?.activeAccountId ||
    accounts.find((a) => a.active)?.id ||
    accounts[0]?.id ||
    null;

  if (accounts.length === 0) {
    return { accountId: targetId, switchedFrom: null };
  }

  const now = Date.now();
  const checkAccountHealth = (acc: EngineAccountProfile): { healthy: boolean; reason?: string } => {
    if (!acc.authenticated || acc.pending) {
      return { healthy: false, reason: "账号未认证" };
    }
    const rateLimitState = isAccountRateLimited(engine, acc.id, now);
    if (rateLimitState.limited) {
      return { healthy: false, reason: rateLimitState.reason ? `账号限流冷却中 (${rateLimitState.reason})` : "账号处于限流冷却期" };
    }
    if (!opts?.engineStatuses) {
      const guard = evaluateAccountQuotaGuard(dataDir, engine, acc.id, store);
      if (!guard.allowed) {
        return { healthy: false, reason: guard.reason ?? "触发配额护栏" };
      }
    }
    const q = acc.quota;
    if (q?.fiveHourAvailable) {
      const fiveLeft =
        typeof q.fiveHourLeftPct === "number"
          ? q.fiveHourLeftPct
          : Math.max(0, 100 - (q.fiveHourUsedPct ?? 0));
      if (fiveLeft <= 0) {
        return { healthy: false, reason: "5h配额已耗尽 (0%)" };
      }
    }
    if (q?.sevenDayAvailable) {
      const sevenLeft =
        typeof q.sevenDayLeftPct === "number"
          ? q.sevenDayLeftPct
          : Math.max(0, 100 - (q.weeklyUsedPct ?? 0));
      if (sevenLeft <= 0) {
        return { healthy: false, reason: "7天配额已耗尽 (0%)" };
      }
    }
    const scoped = getModelScopedLeftPct(q, modelId);
    if (scoped && scoped.leftPct <= 0) {
      return { healthy: false, reason: `${scoped.matchedName}配额已耗尽 (${scoped.leftPct}%)` };
    }
    return { healthy: true };
  };

  const preferredAcc = accounts.find((a) => a.id === targetId) ?? null;
  if (preferredAcc && !excluded.has(preferredAcc.id)) {
    const check = checkAccountHealth(preferredAcc);
    if (check.healthy) {
      return {
        accountId: preferredAcc.id,
        accountLabel: preferredAcc.label,
        switchedFrom: null,
      };
    }

    const alternatives = accounts.filter(
      (a) => a.id !== preferredAcc.id && !excluded.has(a.id) && checkAccountHealth(a).healthy,
    );
    if (alternatives.length > 0) {
      alternatives.sort((a, b) => scoreAccountRemainingQuota(b, modelId) - scoreAccountRemainingQuota(a, modelId));
      const bestAlt = alternatives[0]!;
      return {
        accountId: bestAlt.id,
        accountLabel: bestAlt.label,
        switchedFrom: preferredAcc.id,
        reason: `账号「${preferredAcc.label}」${check.reason ?? "配额不足"}，已自动切换至「${bestAlt.label}」`,
      };
    }

    return {
      accountId: preferredAcc.id,
      accountLabel: preferredAcc.label,
      switchedFrom: null,
      reason: check.reason,
    };
  }

  const healthyFallback = accounts
    .filter((a) => !excluded.has(a.id) && checkAccountHealth(a).healthy)
    .sort((a, b) => scoreAccountRemainingQuota(b, modelId) - scoreAccountRemainingQuota(a, modelId))[0];

  if (healthyFallback) {
    return {
      accountId: healthyFallback.id,
      accountLabel: healthyFallback.label,
      switchedFrom: targetId && targetId !== healthyFallback.id ? targetId : null,
      ...(targetId && targetId !== healthyFallback.id
        ? { reason: `原账号不可用，已自动切换至「${healthyFallback.label}」` }
        : {}),
    };
  }

  return { accountId: targetId, switchedFrom: null };
}

export function resolveApiCredentials(dataDir: string, engine: AiEngineId): { apiKey: string; baseUrl: string; model: string } | null {
  const stored = loadStoredEngines(dataDir);
  const isDedicatedCompat = OPENAI_COMPAT_ENGINES.has(engine) && engine !== "openai";
  const entry = isDedicatedCompat
    ? stored.engines[engine]
    : (stored.engines[engine] ?? stored.engines.openai);
  const apiKey =
    entry?.apiKey ||
    resolveEnvApiKeyForEngine(engine) ||
    (!isDedicatedCompat ? process.env.OPENAI_API_KEY : undefined);
  if (!apiKey) return null;
  const meta =
    ENGINE_META.find((m) => m.engine === engine) ??
    ENGINE_META.find((m) => m.engine === "openai")!;
  const baseUrl = (entry?.baseUrl || meta.defaultBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = entry?.defaultModel || meta.defaultModel;
  return { apiKey, baseUrl, model };
}
