import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  UsageHeatmapDay,
  UsageHeatmapProviderSummary,
  UsageHeatmapResponse,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";

export interface ComputeUsageHeatmapOptions {
  scope?: "all" | "3pace";
  days?: number;
  provider?: string | null;
}

interface DayBucket {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  turns: number;
  estimatedUsd: number;
}

interface ModelBucket {
  tokens: number;
  effectiveTokens: number;
  turns: number;
}

interface FileDayBucket extends DayBucket {
  byModel: Map<string, ModelBucket>;
}

interface ProviderBucket {
  totalTokens: number;
  effectiveTokens: number;
  cacheReadTokens: number;
  turns: number;
  estimatedUsd: number;
}

interface ParsedFileSummary {
  provider: string;
  isThreePaceRelated: boolean;
  sessionId: string | null;
  byDate: Map<string, FileDayBucket>;
}

interface CachedFileEntry {
  mtimeMs: number;
  size: number;
  summary: ParsedFileSummary;
}

const fileSummaryCache = new Map<string, CachedFileEntry>();
const RESPONSE_CACHE_TTL_MS = 5_000;
const responseCache = new Map<string, { expiresAt: number; data: UsageHeatmapResponse }>();

function formatLocalDate(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function normalizeModelName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "<synthetic>") return fallback;
  return trimmed;
}

function estimateTokenCostUsd(
  model: string,
  inputTokens: number,
  cacheCreateTokens: number,
  cacheReadTokens: number,
  outputTokens: number,
): number {
  const m = model.toLowerCase();
  // USD per 1M tokens: [input, cacheCreate, cacheRead, output]
  let rates: [number, number, number, number];
  if (m.includes("opus")) {
    rates = m.includes("opus-4-5") || m.includes("opus-4.5") || m.includes("opus-5")
      ? [5.0, 6.25, 0.5, 25.0]
      : [15.0, 18.75, 1.5, 75.0];
  } else if (m.includes("sonnet")) {
    rates = [3.0, 3.75, 0.3, 15.0];
  } else if (m.includes("haiku")) {
    rates = [0.8, 1.0, 0.08, 4.0];
  } else if (m.includes("claude")) {
    rates = [3.0, 3.75, 0.3, 15.0];
  } else if (m.includes("mini") || m.includes("nano") || m.includes("flash")) {
    rates = [0.3, 0.3, 0.03, 1.2];
  } else if (m.includes("gemini")) {
    rates = [1.25, 1.25, 0.31, 10.0];
  } else if (m.includes("grok")) {
    rates = [2.0, 2.0, 0.5, 10.0];
  } else if (m.includes("deepseek")) {
    rates = [0.27, 0.27, 0.07, 1.1];
  } else if (m.includes("gpt") || m.includes("codex") || m.includes("o3") || m.includes("o4")) {
    rates = [2.5, 2.5, 0.25, 10.0];
  } else {
    rates = [2.0, 2.0, 0.2, 8.0];
  }

  return (
    (inputTokens * rates[0] +
      cacheCreateTokens * rates[1] +
      cacheReadTokens * rates[2] +
      outputTokens * rates[3]) /
    1_000_000
  );
}

function addToDayBucket(
  map: Map<string, DayBucket>,
  date: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  turns: number,
  estimatedUsd: number,
): void {
  const existing = map.get(date);
  if (existing) {
    existing.inputTokens += inputTokens;
    existing.outputTokens += outputTokens;
    existing.cacheReadTokens += cacheReadTokens;
    existing.turns += turns;
    existing.estimatedUsd += estimatedUsd;
  } else {
    map.set(date, {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      turns,
      estimatedUsd,
    });
  }
}

function addToModelBucket(
  map: Map<string, ModelBucket>,
  model: string,
  tokens: number,
  effectiveTokens: number,
  turns: number,
): void {
  const existing = map.get(model);
  if (existing) {
    existing.tokens += tokens;
    existing.effectiveTokens += effectiveTokens;
    existing.turns += turns;
  } else {
    map.set(model, { tokens, effectiveTokens, turns });
  }
}

function addToFileDayBucket(
  map: Map<string, FileDayBucket>,
  date: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  turns: number,
  estimatedUsd: number,
): void {
  let bucket = map.get(date);
  if (!bucket) {
    bucket = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      turns: 0,
      estimatedUsd: 0,
      byModel: new Map(),
    };
    map.set(date, bucket);
  }
  bucket.inputTokens += inputTokens;
  bucket.outputTokens += outputTokens;
  bucket.cacheReadTokens += cacheReadTokens;
  bucket.turns += turns;
  bucket.estimatedUsd += estimatedUsd;
  const effectiveTokens = inputTokens + outputTokens;
  addToModelBucket(bucket.byModel, model, effectiveTokens + cacheReadTokens, effectiveTokens, turns);
}

function walkJsonlFiles(rootDir: string, cutoffMtimeMs: number, out: Array<{ filePath: string; mtimeMs: number; size: number }>): void {
  if (!fs.existsSync(rootDir)) return;
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const st = fs.statSync(fullPath);
          if (st.mtimeMs >= cutoffMtimeMs && st.size > 0) {
            out.push({ filePath: fullPath, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // ignore unreadable files
        }
      }
    }
  }
}

function pathIndicatesThreePace(rawPath: string): boolean {
  const lower = rawPath.toLowerCase();
  return lower.includes("3pace") || lower.includes(".3pace");
}

function parseClaudeJsonlFile(filePath: string): ParsedFileSummary {
  const byDate = new Map<string, FileDayBucket>();
  const baseName = path.basename(filePath, ".jsonl");
  let isThreePaceRelated = pathIndicatesThreePace(filePath);

  interface ClaudeUsageRecord {
    date: string;
    model: string;
    inputTokens: number;
    cacheCreateTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
  }

  // Deduplicate streaming chunks by message.id or requestId (keep highest output/total record)
  const deduped = new Map<string, ClaudeUsageRecord>();
  let fallbackIdx = 0;

  let content = "";
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    return { provider: "Claude", isThreePaceRelated, sessionId: baseName, byDate };
  }

  let start = 0;
  const len = content.length;
  while (start < len) {
    let end = content.indexOf("\n", start);
    if (end === -1) end = len;
    const line = content.slice(start, end);
    start = end + 1;

    if (!line || !line.includes('"output_tokens"') || !line.includes('"usage"')) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (!isThreePaceRelated && typeof obj.cwd === "string" && pathIndicatesThreePace(obj.cwd)) {
      isThreePaceRelated = true;
    }

    const msg = obj.message && typeof obj.message === "object"
      ? (obj.message as Record<string, unknown>)
      : null;
    const usage = msg?.usage && typeof msg.usage === "object"
      ? (msg.usage as Record<string, unknown>)
      : obj.usage && typeof obj.usage === "object"
        ? (obj.usage as Record<string, unknown>)
        : null;
    if (!usage) continue;

    const tsMs = parseTimestampMs(obj.timestamp);
    if (!tsMs) continue;

    const inputTokens = typeof usage.input_tokens === "number" && Number.isFinite(usage.input_tokens) ? Math.max(0, usage.input_tokens) : 0;
    const cacheCreateTokens = typeof usage.cache_creation_input_tokens === "number" && Number.isFinite(usage.cache_creation_input_tokens)
      ? Math.max(0, usage.cache_creation_input_tokens)
      : 0;
    const cacheReadTokens = typeof usage.cache_read_input_tokens === "number" && Number.isFinite(usage.cache_read_input_tokens)
      ? Math.max(0, usage.cache_read_input_tokens)
      : 0;
    const outputTokens = typeof usage.output_tokens === "number" && Number.isFinite(usage.output_tokens) ? Math.max(0, usage.output_tokens) : 0;

    if (inputTokens + cacheCreateTokens + cacheReadTokens + outputTokens === 0) continue;

    const model = normalizeModelName(msg?.model ?? obj.model, "claude");
    const msgId = typeof msg?.id === "string" && msg.id ? msg.id : null;
    const reqId = typeof obj.requestId === "string" && obj.requestId ? obj.requestId : null;
    const key = msgId ?? reqId ?? `line_${fallbackIdx++}`;
    const date = formatLocalDate(tsMs);

    const prev = deduped.get(key);
    const curScore = outputTokens * 10 + inputTokens + cacheCreateTokens + cacheReadTokens;
    const prevScore = prev ? prev.outputTokens * 10 + prev.inputTokens + prev.cacheCreateTokens + prev.cacheReadTokens : -1;
    if (!prev || curScore >= prevScore) {
      deduped.set(key, {
        date,
        model,
        inputTokens,
        cacheCreateTokens,
        cacheReadTokens,
        outputTokens,
      });
    }
  }

  for (const rec of deduped.values()) {
    const nonCachedInput = rec.inputTokens + rec.cacheCreateTokens;
    const usd = estimateTokenCostUsd(
      rec.model,
      rec.inputTokens,
      rec.cacheCreateTokens,
      rec.cacheReadTokens,
      rec.outputTokens,
    );
    addToFileDayBucket(byDate, rec.date, rec.model, nonCachedInput, rec.outputTokens, rec.cacheReadTokens, 1, usd);
  }

  return {
    provider: "Claude",
    isThreePaceRelated,
    sessionId: baseName,
    byDate,
  };
}

function parseCodexJsonlFile(filePath: string): ParsedFileSummary {
  const byDate = new Map<string, FileDayBucket>();
  let isThreePaceRelated = pathIndicatesThreePace(filePath);
  let sessionId: string | null = null;
  let currentModel = "codex";

  let content = "";
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    return { provider: "ChatGPT/Codex", isThreePaceRelated, sessionId, byDate };
  }

  let prevTotalTokens = -1;
  let start = 0;
  const len = content.length;

  while (start < len) {
    let end = content.indexOf("\n", start);
    if (end === -1) end = len;
    const line = content.slice(start, end);
    start = end + 1;

    if (!line) continue;
    const isMeta = line.includes('"session_meta"');
    const isTurnCtx = line.includes('"turn_context"');
    const isTokenCount = line.includes('"token_count"');
    if (!isMeta && !isTurnCtx && !isTokenCount) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const payload = obj.payload && typeof obj.payload === "object"
      ? (obj.payload as Record<string, unknown>)
      : null;

    if (obj.type === "session_meta" && payload) {
      if (typeof payload.session_id === "string" && payload.session_id) {
        sessionId = payload.session_id;
      } else if (typeof payload.id === "string" && payload.id) {
        sessionId = payload.id;
      }
      if (typeof payload.cwd === "string" && pathIndicatesThreePace(payload.cwd)) {
        isThreePaceRelated = true;
      }
      continue;
    }

    if (obj.type === "turn_context" && payload) {
      if (typeof payload.model === "string" && payload.model.trim()) {
        currentModel = payload.model.trim();
      }
      if (typeof payload.cwd === "string" && pathIndicatesThreePace(payload.cwd)) {
        isThreePaceRelated = true;
      }
      continue;
    }

    if (obj.type === "event_msg" && payload?.type === "token_count") {
      const info = payload.info && typeof payload.info === "object"
        ? (payload.info as Record<string, unknown>)
        : null;
      if (!info) continue;

      const totalUsage = info.total_token_usage && typeof info.total_token_usage === "object"
        ? (info.total_token_usage as Record<string, unknown>)
        : null;
      const lastUsage = info.last_token_usage && typeof info.last_token_usage === "object"
        ? (info.last_token_usage as Record<string, unknown>)
        : null;

      const cumulativeTotal = typeof totalUsage?.total_tokens === "number" && Number.isFinite(totalUsage.total_tokens)
        ? totalUsage.total_tokens
        : null;

      // Skip duplicate token_count events that didn't advance cumulative usage
      if (cumulativeTotal !== null && prevTotalTokens >= 0 && cumulativeTotal <= prevTotalTokens) {
        continue;
      }
      if (cumulativeTotal !== null) {
        prevTotalTokens = cumulativeTotal;
      }

      const src = lastUsage ?? totalUsage;
      if (!src) continue;

      const tsMs = parseTimestampMs(obj.timestamp);
      if (!tsMs) continue;

      const rawInput = typeof src.input_tokens === "number" && Number.isFinite(src.input_tokens) ? Math.max(0, src.input_tokens) : 0;
      const cachedInput = typeof src.cached_input_tokens === "number" && Number.isFinite(src.cached_input_tokens)
        ? Math.max(0, src.cached_input_tokens)
        : 0;
      const cacheWrite = typeof src.cache_write_input_tokens === "number" && Number.isFinite(src.cache_write_input_tokens)
        ? Math.max(0, src.cache_write_input_tokens)
        : 0;
      const outputTokens = typeof src.output_tokens === "number" && Number.isFinite(src.output_tokens) ? Math.max(0, src.output_tokens) : 0;

      const uncachedInput = Math.max(0, rawInput - cachedInput);
      const nonCachedInput = uncachedInput + cacheWrite;
      const total = nonCachedInput + cachedInput + outputTokens;
      if (total <= 0) continue;

      const date = formatLocalDate(tsMs);
      const usd = estimateTokenCostUsd(currentModel, uncachedInput, cacheWrite, cachedInput, outputTokens);
      addToFileDayBucket(byDate, date, currentModel, nonCachedInput, outputTokens, cachedInput, 1, usd);
    }
  }

  return {
    provider: "ChatGPT/Codex",
    isThreePaceRelated,
    sessionId,
    byDate,
  };
}

function walkGrokUsageFiles(
  rootDir: string,
  cutoffMtimeMs: number,
  out: Array<{ filePath: string; mtimeMs: number; size: number }>,
): void {
  if (!fs.existsSync(rootDir)) return;
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && entry.name === "usage.json") {
        try {
          const st = fs.statSync(fullPath);
          if (st.mtimeMs >= cutoffMtimeMs && st.size > 0) {
            out.push({ filePath: fullPath, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // ignore unreadable files
        }
      }
    }
  }
}

function parseGrokUsageFile(filePath: string): ParsedFileSummary {
  const byDate = new Map<string, FileDayBucket>();
  const sessionDir = path.dirname(filePath);
  let decodedPath = filePath;
  try {
    decodedPath = decodeURIComponent(filePath);
  } catch {
    // keep original path
  }
  let isThreePaceRelated = pathIndicatesThreePace(decodedPath);
  let sessionId: string | null = path.basename(sessionDir) || null;

  if (!isThreePaceRelated) {
    const summaryPath = path.join(sessionDir, "summary.json");
    try {
      if (fs.existsSync(summaryPath)) {
        const summaryObj = JSON.parse(fs.readFileSync(summaryPath, "utf8")) as {
          info?: { cwd?: unknown; id?: unknown };
        };
        if (typeof summaryObj.info?.cwd === "string" && pathIndicatesThreePace(summaryObj.info.cwd)) {
          isThreePaceRelated = true;
        }
        if (typeof summaryObj.info?.id === "string" && summaryObj.info.id.trim()) {
          sessionId = summaryObj.info.id.trim();
        }
      }
    } catch {
      // ignore malformed summary.json
    }
  }

  let rawObj: Record<string, unknown>;
  try {
    rawObj = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return { provider: "Grok", isThreePaceRelated, sessionId, byDate };
  }

  if (typeof rawObj.sessionId === "string" && rawObj.sessionId.trim()) {
    sessionId = rawObj.sessionId.trim();
  }

  let fallbackTsMs = parseTimestampMs(rawObj.updatedAt);
  if (!fallbackTsMs) {
    try {
      fallbackTsMs = fs.statSync(filePath).mtimeMs;
    } catch {
      fallbackTsMs = null;
    }
  }

  const recordUsageBlock = (
    block: Record<string, unknown>,
    tsMs: number | null,
    defaultTurns: number,
  ): void => {
    if (!tsMs) return;
    const date = formatLocalDate(tsMs);
    const primaryModel = normalizeModelName(block.primaryModelId ?? block.model, "grok");
    const modelUsage =
      block.modelUsage && typeof block.modelUsage === "object"
        ? (block.modelUsage as Record<string, unknown>)
        : null;
    const modelEntries = modelUsage
      ? Object.entries(modelUsage).filter(([, v]) => Boolean(v && typeof v === "object"))
      : [];

    if (modelEntries.length > 0) {
      let assignedTurns = false;
      for (const [modelKey, rawMetrics] of modelEntries) {
        const m = rawMetrics as Record<string, unknown>;
        const rawInput =
          typeof m.inputTokens === "number" && Number.isFinite(m.inputTokens) ? Math.max(0, m.inputTokens) : 0;
        const cachedRead =
          typeof m.cachedReadTokens === "number" && Number.isFinite(m.cachedReadTokens)
            ? Math.max(0, m.cachedReadTokens)
            : 0;
        const cacheWrite =
          typeof m.cacheCreationTokens === "number" && Number.isFinite(m.cacheCreationTokens)
            ? Math.max(0, m.cacheCreationTokens)
            : 0;
        const outputTokens =
          typeof m.outputTokens === "number" && Number.isFinite(m.outputTokens) ? Math.max(0, m.outputTokens) : 0;

        const uncachedInput = Math.max(0, rawInput - cachedRead);
        const nonCachedInput = uncachedInput + cacheWrite;
        if (nonCachedInput + cachedRead + outputTokens <= 0) continue;

        const model = normalizeModelName(modelKey, primaryModel);
        const ticks =
          typeof m.costUsdTicks === "number" && Number.isFinite(m.costUsdTicks) && m.costUsdTicks > 0
            ? m.costUsdTicks
            : 0;
        const usd =
          ticks > 0
            ? ticks / 1e10
            : estimateTokenCostUsd(model, uncachedInput, cacheWrite, cachedRead, outputTokens);
        const turns = !assignedTurns ? defaultTurns : 0;
        assignedTurns = true;
        addToFileDayBucket(byDate, date, model, nonCachedInput, outputTokens, cachedRead, turns, usd);
      }
      return;
    }

    const rawInput =
      typeof block.inputTokens === "number" && Number.isFinite(block.inputTokens) ? Math.max(0, block.inputTokens) : 0;
    const cachedRead =
      typeof block.cachedReadTokens === "number" && Number.isFinite(block.cachedReadTokens)
        ? Math.max(0, block.cachedReadTokens)
        : 0;
    const cacheWrite =
      typeof block.cacheCreationTokens === "number" && Number.isFinite(block.cacheCreationTokens)
        ? Math.max(0, block.cacheCreationTokens)
        : 0;
    const outputTokens =
      typeof block.outputTokens === "number" && Number.isFinite(block.outputTokens)
        ? Math.max(0, block.outputTokens)
        : 0;

    const uncachedInput = Math.max(0, rawInput - cachedRead);
    const nonCachedInput = uncachedInput + cacheWrite;
    if (nonCachedInput + cachedRead + outputTokens <= 0) return;

    const ticks =
      typeof block.costUsdTicks === "number" && Number.isFinite(block.costUsdTicks) && block.costUsdTicks > 0
        ? block.costUsdTicks
        : 0;
    const usd =
      ticks > 0
        ? ticks / 1e10
        : estimateTokenCostUsd(primaryModel, uncachedInput, cacheWrite, cachedRead, outputTokens);
    addToFileDayBucket(byDate, date, primaryModel, nonCachedInput, outputTokens, cachedRead, defaultTurns, usd);
  };

  const turnsArr = Array.isArray(rawObj.turns) ? rawObj.turns : [];
  if (turnsArr.length > 0) {
    for (const rawTurn of turnsArr) {
      if (!rawTurn || typeof rawTurn !== "object") continue;
      const turn = rawTurn as Record<string, unknown>;
      const tsMs = parseTimestampMs(turn.endedAt ?? turn.updatedAt) ?? fallbackTsMs;
      recordUsageBlock(turn, tsMs, 1);
    }
  } else if (rawObj.session && typeof rawObj.session === "object") {
    const sess = rawObj.session as Record<string, unknown>;
    const turnCount =
      typeof sess.turnCount === "number" && Number.isFinite(sess.turnCount) && sess.turnCount > 0
        ? Math.round(sess.turnCount)
        : 1;
    recordUsageBlock(sess, fallbackTsMs, turnCount);
  }

  return {
    provider: "Grok",
    isThreePaceRelated,
    sessionId,
    byDate,
  };
}

function getCachedFileSummary(
  filePath: string,
  mtimeMs: number,
  size: number,
  kind: "claude" | "codex" | "grok",
): ParsedFileSummary {
  const cached = fileSummaryCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.summary;
  }
  const summary =
    kind === "claude"
      ? parseClaudeJsonlFile(filePath)
      : kind === "codex"
        ? parseCodexJsonlFile(filePath)
        : parseGrokUsageFile(filePath);
  fileSummaryCache.set(filePath, { mtimeMs, size, summary });
  return summary;
}

function loadThreePaceCliSessionIds(dataDir: string): Set<string> {
  const ids = new Set<string>();
  const filePath = path.join(dataDir, "cli-sessions.json");
  try {
    if (!fs.existsSync(filePath)) return ids;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, { sessionId?: unknown }>;
    for (const entry of Object.values(parsed)) {
      if (typeof entry?.sessionId === "string" && entry.sessionId.trim()) {
        ids.add(entry.sessionId.trim());
      }
    }
  } catch {
    // ignore malformed or missing cli-sessions.json
  }
  return ids;
}

function collectExtraProfileDirs(dataDir: string): {
  claudeDirs: string[];
  codexDirs: string[];
  grokDirs: string[];
} {
  const claudeDirs: string[] = [];
  const codexDirs: string[] = [];
  const grokDirs: string[] = [];
  const accPath = path.join(dataDir, "engine-accounts.json");
  try {
    if (!fs.existsSync(accPath)) return { claudeDirs, codexDirs, grokDirs };
    const parsed = JSON.parse(fs.readFileSync(accPath, "utf8")) as {
      accounts?: Array<{ engine?: string; profileDir?: string; isDefault?: boolean }>;
    };
    for (const acc of parsed.accounts ?? []) {
      if (!acc?.profileDir || acc.isDefault) continue;
      if (acc.engine === "claude") {
        claudeDirs.push(path.join(acc.profileDir, ".claude", "projects"));
      } else if (acc.engine === "codex") {
        codexDirs.push(path.join(acc.profileDir, ".codex", "sessions"));
      } else if (acc.engine === "grok") {
        grokDirs.push(path.join(acc.profileDir, ".grok", "sessions"));
      }
    }
  } catch {
    // ignore
  }
  return { claudeDirs, codexDirs, grokDirs };
}

export function normalizeProviderKey(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (!v || v === "all" || v === "*") return null;
  if (v === "claude" || v === "anthropic" || v.includes("claude")) return "claude";
  if (v === "codex" || v === "openai" || v === "chatgpt" || v === "chatgpt/codex" || v.includes("codex")) {
    return "codex";
  }
  if (v === "gemini" || v === "antigravity" || v === "antigravity-acp" || v === "google" || v.includes("gemini")) {
    return "gemini";
  }
  if (v === "grok" || v === "xai" || v === "x.ai" || v.includes("grok")) return "grok";
  if (v === "deepseek" || v.includes("deepseek")) return "deepseek";
  if (v === "kimi" || v === "moonshot" || v.includes("kimi")) return "kimi";
  if (v === "qwen" || v === "dashscope" || v.includes("qwen")) return "qwen";
  if (v === "glm" || v === "zhipu" || v.includes("glm")) return "glm";
  if (v === "minimax" || v.includes("minimax")) return "minimax";
  if (v === "muse" || v.includes("muse")) return "muse";
  if (v === "step" || v === "stepfun" || v.includes("step")) return "step";
  if (v === "hunyuan" || v.includes("hunyuan")) return "hunyuan";
  if (v === "doubao" || v === "volcengine" || v === "ark" || v.includes("doubao")) return "doubao";
  return v;
}

function providerNameForEngine(engine?: string | null): string {
  const key = normalizeProviderKey(engine);
  if (key === "claude") return "Claude";
  if (key === "codex") return "ChatGPT/Codex";
  if (key === "gemini") return "Gemini";
  if (key === "grok") return "Grok";
  if (key === "deepseek") return "DeepSeek";
  if (key === "kimi") return "Kimi";
  if (key === "qwen") return "Qwen";
  if (key === "glm") return "GLM";
  if (key === "minimax") return "MiniMax";
  if (key === "muse") return "Muse";
  if (key === "step") return "Step";
  if (key === "hunyuan") return "Hunyuan";
  if (key === "doubao") return "Doubao";
  return "Other";
}

function computeQuartileLevels(series: UsageHeatmapDay[]): void {
  const effectiveValues = series
    .map((d) => d.effectiveTokens ?? d.inputTokens + d.outputTokens)
    .filter((t) => t > 0)
    .sort((a, b) => a - b);

  const useEffective = effectiveValues.length > 0;
  const nonZero = useEffective
    ? effectiveValues
    : series
        .map((d) => d.totalTokens)
        .filter((t) => t > 0)
        .sort((a, b) => a - b);

  if (nonZero.length === 0) return;

  const getMetric = (d: UsageHeatmapDay): number =>
    useEffective ? (d.effectiveTokens ?? d.inputTokens + d.outputTokens) : d.totalTokens;

  if (nonZero.length <= 3) {
    const maxVal = nonZero[nonZero.length - 1]!;
    for (const d of series) {
      const val = getMetric(d);
      if (val <= 0) {
        d.level = d.totalTokens > 0 ? 1 : 0;
      } else {
        const ratio = val / maxVal;
        d.level = ratio >= 0.75 ? 4 : ratio >= 0.45 ? 3 : ratio >= 0.2 ? 2 : 1;
      }
    }
    return;
  }

  const pickPct = (p: number) => nonZero[Math.min(nonZero.length - 1, Math.floor((nonZero.length - 1) * p))]!;
  const p25 = pickPct(0.25);
  const p50 = pickPct(0.5);
  const p75 = pickPct(0.75);

  for (const d of series) {
    const val = getMetric(d);
    if (val <= 0) {
      d.level = d.totalTokens > 0 ? 1 : 0;
    } else if (val <= p25) {
      d.level = 1;
    } else if (val <= p50) {
      d.level = 2;
    } else if (val <= p75) {
      d.level = 3;
    } else {
      d.level = 4;
    }
  }
}

export async function computeUsageHeatmap(
  store?: ThreePaceStore | null,
  opts?: ComputeUsageHeatmapOptions,
): Promise<UsageHeatmapResponse> {
  const scope: "all" | "3pace" = opts?.scope === "3pace" ? "3pace" : "all";
  const rawDays = typeof opts?.days === "number" && Number.isFinite(opts.days) ? Math.round(opts.days) : 182;
  const days = Math.max(28, Math.min(365, rawDays));
  const providerFilter = normalizeProviderKey(opts?.provider);

  const respCacheKey = `${store?.dataDir || "default"}:${scope}:${days}:${providerFilter ?? "all"}`;
  const cachedResp = responseCache.get(respCacheKey);
  if (cachedResp && cachedResp.expiresAt > Date.now()) {
    return cachedResp.data;
  }

  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dateKeys: string[] = [];
  const validDates = new Set<string>();

  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(todayMidnight.getFullYear(), todayMidnight.getMonth(), todayMidnight.getDate() - i);
    const key = formatLocalDate(d.getTime());
    dateKeys.push(key);
    validDates.add(key);
  }

  const startMs = new Date(
    todayMidnight.getFullYear(),
    todayMidnight.getMonth(),
    todayMidnight.getDate() - (days - 1),
  ).getTime();
  // 24h buffer for timezone / file flush skew
  const cutoffMtimeMs = startMs - 24 * 3600_000;

  const dayTotals = new Map<string, DayBucket>();
  const modelTotals = new Map<string, ModelBucket>();
  const providerTotals = new Map<string, ProviderBucket>();

  const mergeProvider = (
    provider: string,
    totalTokens: number,
    effectiveTokens: number,
    cacheReadTokens: number,
    turns: number,
    usd: number,
  ) => {
    const cur = providerTotals.get(provider);
    if (cur) {
      cur.totalTokens += totalTokens;
      cur.effectiveTokens += effectiveTokens;
      cur.cacheReadTokens += cacheReadTokens;
      cur.turns += turns;
      cur.estimatedUsd += usd;
    } else {
      providerTotals.set(provider, { totalTokens, effectiveTokens, cacheReadTokens, turns, estimatedUsd: usd });
    }
  };

  const mergeFileSummary = (summary: ParsedFileSummary) => {
    let addedTokens = 0;
    let addedEffective = 0;
    let addedCacheRead = 0;
    let addedTurns = 0;
    let addedUsd = 0;

    for (const [date, b] of summary.byDate) {
      if (!validDates.has(date)) continue;
      addToDayBucket(dayTotals, date, b.inputTokens, b.outputTokens, b.cacheReadTokens, b.turns, b.estimatedUsd);
      const eff = b.inputTokens + b.outputTokens;
      addedEffective += eff;
      addedCacheRead += b.cacheReadTokens;
      addedTokens += eff + b.cacheReadTokens;
      addedTurns += b.turns;
      addedUsd += b.estimatedUsd;
      for (const [model, mb] of b.byModel) {
        addToModelBucket(modelTotals, model, mb.tokens, mb.effectiveTokens, mb.turns);
      }
    }

    if (addedTokens > 0 || addedTurns > 0) {
      mergeProvider(summary.provider, addedTokens, addedEffective, addedCacheRead, addedTurns, addedUsd);
    }
  };

  const homeDir = os.homedir();
  const dataDir = store?.dataDir || path.join(homeDir, ".3pace");
  const threePaceSessionIds = loadThreePaceCliSessionIds(dataDir);
  const { claudeDirs: extraClaudeDirs, codexDirs: extraCodexDirs, grokDirs: extraGrokDirs } =
    collectExtraProfileDirs(dataDir);

  let matchedClaudeThreePace = false;
  let matchedCodexThreePace = false;
  let matchedGrokThreePace = false;

  if (!providerFilter || providerFilter === "claude") {
    const claudeRoots = Array.from(new Set([path.join(homeDir, ".claude", "projects"), ...extraClaudeDirs]));
    const claudeFiles: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
    for (const root of claudeRoots) {
      walkJsonlFiles(root, cutoffMtimeMs, claudeFiles);
    }
    for (const f of claudeFiles) {
      const summary = getCachedFileSummary(f.filePath, f.mtimeMs, f.size, "claude");
      const isThreePace =
        summary.isThreePaceRelated || (summary.sessionId !== null && threePaceSessionIds.has(summary.sessionId));
      if (scope === "3pace" && !isThreePace) continue;
      if (isThreePace) matchedClaudeThreePace = true;
      mergeFileSummary(summary);
    }
  }

  if (!providerFilter || providerFilter === "codex") {
    const codexRoots = Array.from(new Set([path.join(homeDir, ".codex", "sessions"), ...extraCodexDirs]));
    const codexFiles: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
    for (const root of codexRoots) {
      walkJsonlFiles(root, cutoffMtimeMs, codexFiles);
    }
    for (const f of codexFiles) {
      const summary = getCachedFileSummary(f.filePath, f.mtimeMs, f.size, "codex");
      const isThreePace =
        summary.isThreePaceRelated || (summary.sessionId !== null && threePaceSessionIds.has(summary.sessionId));
      if (scope === "3pace" && !isThreePace) continue;
      if (isThreePace) matchedCodexThreePace = true;
      mergeFileSummary(summary);
    }
  }

  if (!providerFilter || providerFilter === "grok") {
    const grokRoots = Array.from(new Set([path.join(homeDir, ".grok", "sessions"), ...extraGrokDirs]));
    const grokFiles: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
    for (const root of grokRoots) {
      walkGrokUsageFiles(root, cutoffMtimeMs, grokFiles);
    }
    for (const f of grokFiles) {
      const summary = getCachedFileSummary(f.filePath, f.mtimeMs, f.size, "grok");
      const isThreePace =
        summary.isThreePaceRelated || (summary.sessionId !== null && threePaceSessionIds.has(summary.sessionId));
      if (scope === "3pace" && !isThreePace) continue;
      if (isThreePace) matchedGrokThreePace = true;
      mergeFileSummary(summary);
    }
  }

  // Merge 3pace internal store messages for engines without CLI session logs
  // (e.g. Gemini / Antigravity / OpenAI / DeepSeek / Kimi / Qwen / GLM / MiniMax / Grok API),
  // or as fallback for Claude/Codex/Grok when no 3pace CLI logs matched
  if (store) {
    try {
      const snap = store.getSnapshot();
      const botById = new Map(snap.bots.map((b) => [b.id, b]));
      for (const msgs of Object.values(snap.messagesByThread ?? {})) {
        for (const msg of msgs) {
          if (msg.role !== "bot" || !msg.senderBotId || !msg.createdAt) continue;
          if (msg.createdAt < startMs) continue;
          const date = formatLocalDate(msg.createdAt);
          if (!validDates.has(date)) continue;

          const bot = botById.get(msg.senderBotId);
          const engine = bot?.engine ?? "openai";
          const canonicalProvider = normalizeProviderKey(engine);
          if (providerFilter && canonicalProvider !== providerFilter) continue;

          // Avoid double counting Claude/Codex/Grok turns already captured in CLI logs
          if (engine === "claude" && (scope === "all" || matchedClaudeThreePace)) continue;
          if (engine === "codex" && (scope === "all" || matchedCodexThreePace)) continue;
          if (engine === "grok" && matchedGrokThreePace) continue;

          const textLen = (msg.text || "").length;
          if (textLen === 0) continue;

          const estOut = Math.max(16, Math.ceil(textLen / 2.2));
          const estIn = Math.max(64, Math.ceil(estOut * 2.5));
          const total = estIn + estOut;
          const model = normalizeModelName(bot?.model, engine);
          const provider = providerNameForEngine(engine);
          const usd = estimateTokenCostUsd(model, estIn, 0, 0, estOut);

          addToDayBucket(dayTotals, date, estIn, estOut, 0, 1, usd);
          addToModelBucket(modelTotals, model, total, total, 1);
          mergeProvider(provider, total, total, 0, 1, usd);
        }
      }
    } catch {
      // non-fatal if store snapshot unavailable
    }
  }

  const series: UsageHeatmapDay[] = dateKeys.map((date) => {
    const b = dayTotals.get(date);
    if (!b) {
      return {
        date,
        totalTokens: 0,
        effectiveTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        turns: 0,
        estimatedUsd: 0,
        level: 0,
      };
    }
    const effectiveTokens = b.inputTokens + b.outputTokens;
    const totalTokens = effectiveTokens + b.cacheReadTokens;
    return {
      date,
      totalTokens,
      effectiveTokens,
      inputTokens: b.inputTokens,
      outputTokens: b.outputTokens,
      cacheReadTokens: b.cacheReadTokens,
      turns: b.turns,
      estimatedUsd: Number(b.estimatedUsd.toFixed(4)),
      level: 0,
    };
  });

  computeQuartileLevels(series);

  let totalTokens = 0;
  let effectiveTokens = 0;
  let last7dTokens = 0;
  let last7dEffectiveTokens = 0;
  let last30dTokens = 0;
  let last30dEffectiveTokens = 0;
  let totalTurns = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let estimatedTotalUsd = 0;
  let activeDays = 0;
  let longestStreak = 0;
  let runStreak = 0;

  const idx7Start = Math.max(0, series.length - 7);
  const idx30Start = Math.max(0, series.length - 30);

  for (let i = 0; i < series.length; i++) {
    const d = series[i]!;
    const dayEff = d.effectiveTokens ?? d.inputTokens + d.outputTokens;
    totalTokens += d.totalTokens;
    effectiveTokens += dayEff;
    totalTurns += d.turns;
    totalInput += d.inputTokens;
    totalCacheRead += d.cacheReadTokens;
    estimatedTotalUsd += d.estimatedUsd;
    if (i >= idx7Start) {
      last7dTokens += d.totalTokens;
      last7dEffectiveTokens += dayEff;
    }
    if (i >= idx30Start) {
      last30dTokens += d.totalTokens;
      last30dEffectiveTokens += dayEff;
    }

    if (d.totalTokens > 0) {
      activeDays += 1;
      runStreak += 1;
      if (runStreak > longestStreak) longestStreak = runStreak;
    } else {
      runStreak = 0;
    }
  }

  // Current streak: count backwards from today, or from yesterday if today has no usage yet
  let currentStreak = 0;
  if (series.length > 0) {
    let cursor = series.length - 1;
    if (series[cursor]!.totalTokens === 0 && cursor > 0 && series[cursor - 1]!.totalTokens > 0) {
      cursor -= 1;
    }
    while (cursor >= 0 && series[cursor]!.totalTokens > 0) {
      currentStreak += 1;
      cursor -= 1;
    }
  }

  const cacheDenom = totalInput + totalCacheRead;
  const cacheHitRate = cacheDenom > 0 ? Number(((totalCacheRead / cacheDenom) * 100).toFixed(1)) : 0;

  const topModels = Array.from(modelTotals.entries())
    .map(([model, v]) => ({
      model,
      tokens: v.tokens,
      effectiveTokens: v.effectiveTokens,
      turns: v.turns,
    }))
    .sort((a, b) => b.effectiveTokens - a.effectiveTokens || b.tokens - a.tokens)
    .slice(0, 6);

  const byProvider: UsageHeatmapProviderSummary[] = Array.from(providerTotals.entries())
    .map(([provider, v]) => ({
      provider,
      totalTokens: v.totalTokens,
      effectiveTokens: v.effectiveTokens,
      cacheReadTokens: v.cacheReadTokens,
      turns: v.turns,
      estimatedUsd: Number(v.estimatedUsd.toFixed(2)),
    }))
    .sort((a, b) => (b.effectiveTokens ?? b.totalTokens) - (a.effectiveTokens ?? a.totalTokens));

  const result: UsageHeatmapResponse = {
    ok: true,
    scope,
    provider: providerFilter,
    days,
    generatedAt: Date.now(),
    series,
    summary: {
      totalTokens,
      effectiveTokens,
      cacheReadTokens: totalCacheRead,
      last7dTokens,
      last7dEffectiveTokens,
      last30dTokens,
      last30dEffectiveTokens,
      totalTurns,
      cacheHitRate,
      estimatedTotalUsd: Number(estimatedTotalUsd.toFixed(2)),
      activeDays,
      currentStreak,
      longestStreak,
      topModels,
      byProvider,
    },
  };
  responseCache.set(respCacheKey, { expiresAt: Date.now() + RESPONSE_CACHE_TTL_MS, data: result });
  return result;
}
