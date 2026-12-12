import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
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
  botId?: string | null;
}

export interface UsageHeatmapModelShare {
  model: string;
  engine: string;
  tokens: number;
  pct: number;
  messages: number;
}

export interface UsageHeatmapConnectedModel {
  id: string;
  name: string;
  engine: string;
}

export interface UsageHeatmapActivityPattern {
  last7dAvgActiveHoursPerDay: number;
  last7dMaxActiveHoursInDay: number;
  last7dOvernightActiveDays: number;
  last7dEstimatedUsd: number;
  last30dEstimatedUsd: number;
}

export interface UsageHeatmapExtendedResponse extends UsageHeatmapResponse {
  botId?: string | null;
  modelShares: UsageHeatmapModelShare[];
  connectedModels: UsageHeatmapConnectedModel[];
  activityPattern?: UsageHeatmapActivityPattern;
}

interface DayBucket {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  turns: number;
  estimatedUsd: number;
  hoursMask?: number;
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

interface SerializedFileDayBucket {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  turns: number;
  estimatedUsd: number;
  hoursMask?: number;
  byModel: Record<string, ModelBucket>;
}

interface SerializedParsedFileSummary {
  provider: string;
  isThreePaceRelated: boolean;
  sessionId: string | null;
  byDate: Record<string, SerializedFileDayBucket>;
}

interface SerializedCacheEntry {
  mtimeMs: number;
  size: number;
  summary: SerializedParsedFileSummary;
}

interface PersistentHeatmapFileCache {
  version: number;
  entries: Record<string, SerializedCacheEntry>;
}

const PERSISTENT_CACHE_VERSION = 2;
const PERSISTENT_CACHE_FILENAME = "usage-heatmap-file-cache.json";
const fileSummaryCache = new Map<string, CachedFileEntry>();
const loadedPersistentCacheDirs = new Set<string>();
const RESPONSE_CACHE_TTL_MS = 30_000;
const responseCache = new Map<string, { expiresAt: number; data: UsageHeatmapExtendedResponse }>();
const inFlightRequests = new Map<string, Promise<UsageHeatmapExtendedResponse>>();

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function serializeSummary(summary: ParsedFileSummary): SerializedParsedFileSummary {
  const byDate: Record<string, SerializedFileDayBucket> = {};
  for (const [date, b] of summary.byDate) {
    const byModel: Record<string, ModelBucket> = {};
    for (const [model, mb] of b.byModel) {
      byModel[model] = { tokens: mb.tokens, effectiveTokens: mb.effectiveTokens, turns: mb.turns };
    }
    byDate[date] = {
      inputTokens: b.inputTokens,
      outputTokens: b.outputTokens,
      cacheReadTokens: b.cacheReadTokens,
      turns: b.turns,
      estimatedUsd: b.estimatedUsd,
      hoursMask: b.hoursMask ?? 0,
      byModel,
    };
  }
  return {
    provider: summary.provider,
    isThreePaceRelated: summary.isThreePaceRelated,
    sessionId: summary.sessionId,
    byDate,
  };
}

function deserializeSummary(raw: SerializedParsedFileSummary): ParsedFileSummary | null {
  if (!raw || typeof raw !== "object" || typeof raw.provider !== "string") return null;
  const byDate = new Map<string, FileDayBucket>();
  if (raw.byDate && typeof raw.byDate === "object") {
    for (const [date, b] of Object.entries(raw.byDate)) {
      if (!b || typeof b !== "object") continue;
      const byModel = new Map<string, ModelBucket>();
      if (b.byModel && typeof b.byModel === "object") {
        for (const [model, mb] of Object.entries(b.byModel)) {
          if (!mb || typeof mb !== "object") continue;
          byModel.set(model, {
            tokens: Number(mb.tokens) || 0,
            effectiveTokens: Number(mb.effectiveTokens) || 0,
            turns: Number(mb.turns) || 0,
          });
        }
      }
      byDate.set(date, {
        inputTokens: Number(b.inputTokens) || 0,
        outputTokens: Number(b.outputTokens) || 0,
        cacheReadTokens: Number(b.cacheReadTokens) || 0,
        turns: Number(b.turns) || 0,
        estimatedUsd: Number(b.estimatedUsd) || 0,
        hoursMask: Number(b.hoursMask) || 0,
        byModel,
      });
    }
  }
  return {
    provider: raw.provider,
    isThreePaceRelated: Boolean(raw.isThreePaceRelated),
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : null,
    byDate,
  };
}

async function loadPersistentFileCache(dataDir: string): Promise<void> {
  if (loadedPersistentCacheDirs.has(dataDir)) return;
  loadedPersistentCacheDirs.add(dataDir);
  const cachePath = path.join(dataDir, PERSISTENT_CACHE_FILENAME);
  try {
    const rawText = await fs.promises.readFile(cachePath, "utf8");
    const parsed = JSON.parse(rawText) as PersistentHeatmapFileCache;
    if (!parsed || parsed.version !== PERSISTENT_CACHE_VERSION || !parsed.entries || typeof parsed.entries !== "object") {
      return;
    }
    let count = 0;
    for (const [filePath, entry] of Object.entries(parsed.entries)) {
      if (fileSummaryCache.has(filePath)) continue;
      if (!entry || typeof entry.mtimeMs !== "number" || typeof entry.size !== "number") continue;
      const summary = deserializeSummary(entry.summary);
      if (!summary) continue;
      fileSummaryCache.set(filePath, { mtimeMs: entry.mtimeMs, size: entry.size, summary });
      count += 1;
      if (count % 500 === 0) await yieldToEventLoop();
    }
  } catch {
    // missing or malformed cache is non-fatal
  }
}

async function savePersistentFileCache(dataDir: string): Promise<void> {
  const cachePath = path.join(dataDir, PERSISTENT_CACHE_FILENAME);
  const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.mkdir(dataDir, { recursive: true });
    const entries: Record<string, SerializedCacheEntry> = {};
    let count = 0;
    for (const [filePath, entry] of fileSummaryCache) {
      entries[filePath] = {
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        summary: serializeSummary(entry.summary),
      };
      count += 1;
      if (count % 500 === 0) await yieldToEventLoop();
    }
    const payload: PersistentHeatmapFileCache = {
      version: PERSISTENT_CACHE_VERSION,
      entries,
    };
    await fs.promises.writeFile(tmpPath, JSON.stringify(payload), "utf8");
    await fs.promises.rename(tmpPath, cachePath);
  } catch {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // ignore cleanup errors
    }
  }
}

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
  if (m.includes("fable")) {
    rates = [15.0, 18.75, 1.5, 75.0];
  } else if (m.includes("opus")) {
    rates = m.includes("opus-4-5") || m.includes("opus-4.5") || m.includes("opus-5")
      ? [4.0, 5.0, 0.4, 20.0]
      : [15.0, 18.75, 1.5, 75.0];
  } else if (m.includes("sonnet")) {
    rates = [3.0, 3.75, 0.3, 15.0];
  } else if (m.includes("haiku")) {
    rates = [0.8, 1.0, 0.08, 4.0];
  } else if (m.includes("claude")) {
    rates = [3.0, 3.75, 0.3, 15.0];
  } else if (m.includes("gpt-6") || m.includes("astra")) {
    rates = [10.0, 10.0, 1.0, 50.0];
  } else if (m.includes("gemini")) {
    if (m.includes("carbon")) {
      rates = [2.5, 2.5, 0.625, 15.0];
    } else if (m.includes("argon")) {
      rates = [2.0, 2.0, 0.5, 12.0];
    } else if (m.includes("neon")) {
      rates = [1.25, 1.25, 0.31, 10.0];
    } else if (m.includes("flash") || m.includes("hydrogen")) {
      rates = [0.15, 0.15, 0.0375, 0.6];
    } else {
      rates = [1.25, 1.25, 0.31, 10.0];
    }
  } else if (m.includes("mini") || m.includes("nano") || m.includes("flash")) {
    rates = [0.3, 0.3, 0.03, 1.2];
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
  hoursMask = 0,
): void {
  const existing = map.get(date);
  if (existing) {
    existing.inputTokens += inputTokens;
    existing.outputTokens += outputTokens;
    existing.cacheReadTokens += cacheReadTokens;
    existing.turns += turns;
    existing.estimatedUsd += estimatedUsd;
    existing.hoursMask = (existing.hoursMask ?? 0) | hoursMask;
  } else {
    map.set(date, {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      turns,
      estimatedUsd,
      hoursMask,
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
  hourBit = 0,
): void {
  let bucket = map.get(date);
  if (!bucket) {
    bucket = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      turns: 0,
      estimatedUsd: 0,
      hoursMask: 0,
      byModel: new Map(),
    };
    map.set(date, bucket);
  }
  bucket.inputTokens += inputTokens;
  bucket.outputTokens += outputTokens;
  bucket.cacheReadTokens += cacheReadTokens;
  bucket.turns += turns;
  bucket.estimatedUsd += estimatedUsd;
  bucket.hoursMask = (bucket.hoursMask ?? 0) | hourBit;
  const effectiveTokens = inputTokens + outputTokens;
  addToModelBucket(bucket.byModel, model, effectiveTokens + cacheReadTokens, effectiveTokens, turns);
}

async function walkJsonlFilesAsync(
  rootDir: string,
  cutoffMtimeMs: number,
  out: Array<{ filePath: string; mtimeMs: number; size: number }>,
): Promise<void> {
  try {
    await fs.promises.access(rootDir);
  } catch {
    return;
  }
  const stack = [rootDir];
  let dirsVisited = 0;
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const st = await fs.promises.stat(fullPath);
          if (st.mtimeMs >= cutoffMtimeMs && st.size > 0) {
            out.push({ filePath: fullPath, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // ignore unreadable files
        }
      }
    }
    dirsVisited += 1;
    if (dirsVisited % 4 === 0) {
      await yieldToEventLoop();
    }
  }
}

function pathIndicatesThreePace(rawPath: string): boolean {
  const lower = rawPath.toLowerCase();
  return lower.includes("3pace") || lower.includes(".3pace");
}

function lineIndicatesThreePace(line: string): boolean {
  return (
    line.includes("threepace_collab") ||
    line.includes(".3pace-worktrees") ||
    line.includes("THREE_PACE_") ||
    line.includes("wfrun_")
  );
}

function localHourBit(tsMs: number): number {
  const h = new Date(tsMs).getHours();
  return h >= 0 && h < 24 ? 1 << h : 0;
}

function countBits24(mask: number): number {
  let n = mask & 0xffffff;
  let c = 0;
  while (n) {
    n &= n - 1;
    c += 1;
  }
  return c;
}

async function parseClaudeJsonlFileAsync(filePath: string): Promise<ParsedFileSummary> {
  const byDate = new Map<string, FileDayBucket>();
  const baseName = path.basename(filePath, ".jsonl");
  let isThreePaceRelated = pathIndicatesThreePace(filePath);

  interface ClaudeUsageRecord {
    date: string;
    hourBit: number;
    model: string;
    inputTokens: number;
    cacheCreateTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
  }

  // Deduplicate streaming chunks by message.id or requestId (keep highest output/total record)
  const deduped = new Map<string, ClaudeUsageRecord>();
  let fallbackIdx = 0;

  let stream: fs.ReadStream | null = null;
  let rl: readline.Interface | null = null;
  try {
    stream = fs.createReadStream(filePath, { encoding: "utf8" });
    rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let lineCount = 0;
    for await (const line of rl) {
      lineCount += 1;
      if (lineCount % 250 === 0) {
        await yieldToEventLoop();
      }

      if (!line) continue;
      if (!isThreePaceRelated && lineCount <= 40 && lineIndicatesThreePace(line)) {
        isThreePaceRelated = true;
      }
      if (!line.includes('"output_tokens"') || !line.includes('"usage"')) continue;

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
          hourBit: localHourBit(tsMs),
          model,
          inputTokens,
          cacheCreateTokens,
          cacheReadTokens,
          outputTokens,
        });
      }
    }
  } catch {
    return { provider: "Claude", isThreePaceRelated, sessionId: baseName, byDate };
  } finally {
    rl?.close();
    stream?.destroy();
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
    addToFileDayBucket(byDate, rec.date, rec.model, nonCachedInput, rec.outputTokens, rec.cacheReadTokens, 1, usd, rec.hourBit);
  }

  return {
    provider: "Claude",
    isThreePaceRelated,
    sessionId: baseName,
    byDate,
  };
}

async function parseCodexJsonlFileAsync(filePath: string): Promise<ParsedFileSummary> {
  const byDate = new Map<string, FileDayBucket>();
  let isThreePaceRelated = pathIndicatesThreePace(filePath);
  let sessionId: string | null = null;
  let currentModel = "codex";

  let prevTotalTokens = -1;
  let stream: fs.ReadStream | null = null;
  let rl: readline.Interface | null = null;
  try {
    stream = fs.createReadStream(filePath, { encoding: "utf8" });
    rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let lineCount = 0;
    for await (const line of rl) {
      lineCount += 1;
      if (lineCount % 250 === 0) {
        await yieldToEventLoop();
      }

      if (!line) continue;
      if (!isThreePaceRelated && lineCount <= 40 && lineIndicatesThreePace(line)) {
        isThreePaceRelated = true;
      }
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
        addToFileDayBucket(byDate, date, currentModel, nonCachedInput, outputTokens, cachedInput, 1, usd, localHourBit(tsMs));
      }
    }
  } catch {
    return { provider: "ChatGPT/Codex", isThreePaceRelated, sessionId, byDate };
  } finally {
    rl?.close();
    stream?.destroy();
  }

  return {
    provider: "ChatGPT/Codex",
    isThreePaceRelated,
    sessionId,
    byDate,
  };
}

async function walkGrokUsageFilesAsync(
  rootDir: string,
  cutoffMtimeMs: number,
  out: Array<{ filePath: string; mtimeMs: number; size: number }>,
): Promise<void> {
  try {
    await fs.promises.access(rootDir);
  } catch {
    return;
  }
  const stack = [rootDir];
  let dirsVisited = 0;
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && entry.name === "usage.json") {
        try {
          const st = await fs.promises.stat(fullPath);
          if (st.mtimeMs >= cutoffMtimeMs && st.size > 0) {
            out.push({ filePath: fullPath, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // ignore unreadable files
        }
      }
    }
    dirsVisited += 1;
    if (dirsVisited % 4 === 0) {
      await yieldToEventLoop();
    }
  }
}

async function parseGrokUsageFileAsync(filePath: string): Promise<ParsedFileSummary> {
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
      const summaryText = await fs.promises.readFile(summaryPath, "utf8");
      const summaryObj = JSON.parse(summaryText) as {
        info?: { cwd?: unknown; id?: unknown };
      };
      if (typeof summaryObj.info?.cwd === "string" && pathIndicatesThreePace(summaryObj.info.cwd)) {
        isThreePaceRelated = true;
      }
      if (typeof summaryObj.info?.id === "string" && summaryObj.info.id.trim()) {
        sessionId = summaryObj.info.id.trim();
      }
    } catch {
      // ignore missing or malformed summary.json
    }
  }

  let rawObj: Record<string, unknown>;
  try {
    rawObj = JSON.parse(await fs.promises.readFile(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return { provider: "Grok", isThreePaceRelated, sessionId, byDate };
  }

  if (typeof rawObj.sessionId === "string" && rawObj.sessionId.trim()) {
    sessionId = rawObj.sessionId.trim();
  }

  let fallbackTsMs = parseTimestampMs(rawObj.updatedAt);
  if (!fallbackTsMs) {
    try {
      fallbackTsMs = (await fs.promises.stat(filePath)).mtimeMs;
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

async function getCachedFileSummaryAsync(
  filePath: string,
  mtimeMs: number,
  size: number,
  kind: "claude" | "codex" | "grok",
): Promise<{ summary: ParsedFileSummary; cacheHit: boolean }> {
  const cached = fileSummaryCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return { summary: cached.summary, cacheHit: true };
  }
  const summary =
    kind === "claude"
      ? await parseClaudeJsonlFileAsync(filePath)
      : kind === "codex"
        ? await parseCodexJsonlFileAsync(filePath)
        : await parseGrokUsageFileAsync(filePath);
  fileSummaryCache.set(filePath, { mtimeMs, size, summary });
  return { summary, cacheHit: false };
}

async function loadThreePaceCliSessionIdsAsync(dataDir: string): Promise<Set<string>> {
  const ids = new Set<string>();
  const filePath = path.join(dataDir, "cli-sessions.json");
  try {
    const rawText = await fs.promises.readFile(filePath, "utf8");
    const parsed = JSON.parse(rawText) as Record<string, { sessionId?: unknown }>;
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

async function collectExtraProfileDirsAsync(dataDir: string): Promise<{
  claudeDirs: string[];
  codexDirs: string[];
  grokDirs: string[];
}> {
  const claudeDirs: string[] = [];
  const codexDirs: string[] = [];
  const grokDirs: string[] = [];
  const accPath = path.join(dataDir, "engine-accounts.json");
  try {
    const rawText = await fs.promises.readFile(accPath, "utf8");
    const parsed = JSON.parse(rawText) as {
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
): Promise<UsageHeatmapExtendedResponse> {
  const scope: "all" | "3pace" = opts?.scope === "3pace" ? "3pace" : "all";
  const rawDays = typeof opts?.days === "number" && Number.isFinite(opts.days) ? Math.round(opts.days) : 182;
  const days = Math.max(28, Math.min(365, rawDays));
  const providerFilter = normalizeProviderKey(opts?.provider);
  const botIdFilter = typeof opts?.botId === "string" && opts.botId.trim() ? opts.botId.trim() : null;

  const respCacheKey = `${store?.dataDir || "default"}:${scope}:${days}:${providerFilter ?? "all"}:${botIdFilter ?? "all"}`;
  const cachedResp = responseCache.get(respCacheKey);
  if (cachedResp && cachedResp.expiresAt > Date.now()) {
    return cachedResp.data;
  }

  const existingInFlight = inFlightRequests.get(respCacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const workPromise = computeUsageHeatmapInternal(store, scope, days, providerFilter, botIdFilter, respCacheKey).finally(() => {
    inFlightRequests.delete(respCacheKey);
  });
  inFlightRequests.set(respCacheKey, workPromise);
  return workPromise;
}

async function computeUsageHeatmapInternal(
  store: ThreePaceStore | null | undefined,
  scope: "all" | "3pace",
  days: number,
  providerFilter: string | null,
  botIdFilter: string | null,
  respCacheKey: string,
): Promise<UsageHeatmapExtendedResponse> {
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
  const modelShareTotals = new Map<string, { model: string; engine: string; tokens: number; messages: number }>();

  const addModelShare = (model: string, engine: string, tokens: number, messages: number) => {
    const key = `${engine}::${model}`;
    const existing = modelShareTotals.get(key);
    if (existing) {
      existing.tokens += tokens;
      existing.messages += messages;
    } else {
      modelShareTotals.set(key, { model, engine, tokens, messages });
    }
  };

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
      addToDayBucket(dayTotals, date, b.inputTokens, b.outputTokens, b.cacheReadTokens, b.turns, b.estimatedUsd, b.hoursMask ?? 0);
      const eff = b.inputTokens + b.outputTokens;
      addedEffective += eff;
      addedCacheRead += b.cacheReadTokens;
      addedTokens += eff + b.cacheReadTokens;
      addedTurns += b.turns;
      addedUsd += b.estimatedUsd;
      for (const [model, mb] of b.byModel) {
        addToModelBucket(modelTotals, model, mb.tokens, mb.effectiveTokens, mb.turns);
        const inferredEngine = normalizeProviderKey(summary.provider) ?? summary.provider.toLowerCase();
        addModelShare(model, inferredEngine, mb.tokens, mb.turns);
      }
    }

    if (addedTokens > 0 || addedTurns > 0) {
      mergeProvider(summary.provider, addedTokens, addedEffective, addedCacheRead, addedTurns, addedUsd);
    }
  };

  const homeDir = os.homedir();
  const dataDir = store?.dataDir || path.join(homeDir, ".3pace");

  let matchedClaudeThreePace = false;
  let matchedCodexThreePace = false;
  let matchedGrokThreePace = false;

  // Scan CLI JSONL logs for both scope === "all" and scope === "3pace" (skipped only for per-bot filter).
  // In scope === "3pace", only sessions tied to 3pace (cli-sessions, 3pace cwd/worktrees, or threepace_collab markers)
  // are merged so background workflow-net / spawn_workers runs (e.g. Opus 5.5) and real cache_read tokens are included.
  if (!botIdFilter) {
    await loadPersistentFileCache(dataDir);
    const [threePaceSessionIds, extraDirs] = await Promise.all([
      loadThreePaceCliSessionIdsAsync(dataDir),
      collectExtraProfileDirsAsync(dataDir),
    ]);
    const { claudeDirs: extraClaudeDirs, codexDirs: extraCodexDirs, grokDirs: extraGrokDirs } = extraDirs;

    let cacheDirty = false;
    let processedFiles = 0;

    const processFiles = async (
      files: Array<{ filePath: string; mtimeMs: number; size: number }>,
      kind: "claude" | "codex" | "grok",
    ): Promise<boolean> => {
      let matchedThreePace = false;
      for (const f of files) {
        const { summary, cacheHit } = await getCachedFileSummaryAsync(f.filePath, f.mtimeMs, f.size, kind);
        if (!cacheHit) {
          cacheDirty = true;
        }
        const isThreePace =
          summary.isThreePaceRelated || (summary.sessionId !== null && threePaceSessionIds.has(summary.sessionId));
        if (isThreePace) matchedThreePace = true;
        if (scope === "all" || isThreePace) {
          mergeFileSummary(summary);
        }
        processedFiles += 1;
        if (!cacheHit || processedFiles % 50 === 0) {
          await yieldToEventLoop();
        }
      }
      return matchedThreePace;
    };

    const skipHostHomeCliLogs = process.env.THREE_PACE_TEST_MODE === "1";

    if (!providerFilter || providerFilter === "claude") {
      const claudeRoots = Array.from(
        new Set([...(skipHostHomeCliLogs ? [] : [path.join(homeDir, ".claude", "projects")]), ...extraClaudeDirs]),
      );
      const claudeFiles: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
      for (const root of claudeRoots) {
        await walkJsonlFilesAsync(root, cutoffMtimeMs, claudeFiles);
      }
      matchedClaudeThreePace = await processFiles(claudeFiles, "claude");
    }

    if (!providerFilter || providerFilter === "codex") {
      const codexRoots = Array.from(
        new Set([...(skipHostHomeCliLogs ? [] : [path.join(homeDir, ".codex", "sessions")]), ...extraCodexDirs]),
      );
      const codexFiles: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
      for (const root of codexRoots) {
        await walkJsonlFilesAsync(root, cutoffMtimeMs, codexFiles);
      }
      matchedCodexThreePace = await processFiles(codexFiles, "codex");
    }

    if (!providerFilter || providerFilter === "grok") {
      const grokRoots = Array.from(
        new Set([...(skipHostHomeCliLogs ? [] : [path.join(homeDir, ".grok", "sessions")]), ...extraGrokDirs]),
      );
      const grokFiles: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
      for (const root of grokRoots) {
        await walkGrokUsageFilesAsync(root, cutoffMtimeMs, grokFiles);
      }
      matchedGrokThreePace = await processFiles(grokFiles, "grok");
    }

    if (cacheDirty) {
      await savePersistentFileCache(dataDir);
    }
  }

  // Merge 3pace internal store messages & recorded turn usage
  const connectedModelMap = new Map<string, UsageHeatmapConnectedModel>();
  if (store) {
    try {
      const snap = store.getSnapshot();
      const botById = new Map(snap.bots.map((b) => [b.id, b]));

      // Collect connected models for profile/bot cards
      if (botIdFilter) {
        const targetBot = botById.get(botIdFilter);
        if (targetBot) {
          const modelId = normalizeModelName(targetBot.model, targetBot.engine);
          connectedModelMap.set(`${targetBot.engine}::${modelId}`, {
            id: modelId,
            name: targetBot.model || modelId,
            engine: targetBot.engine,
          });
        }
      } else {
        for (const m of snap.models ?? []) {
          const modelId = m.model || m.id;
          if (!modelId) continue;
          const key = `${m.engine}::${modelId}`;
          if (!connectedModelMap.has(key)) {
            connectedModelMap.set(key, {
              id: modelId,
              name: m.displayName || modelId,
              engine: m.engine,
            });
          }
        }
        for (const b of snap.bots ?? []) {
          const modelId = normalizeModelName(b.model, b.engine);
          const key = `${b.engine}::${modelId}`;
          if (!connectedModelMap.has(key)) {
            connectedModelMap.set(key, {
              id: modelId,
              name: b.model || modelId,
              engine: b.engine,
            });
          }
        }
      }

      for (const msgs of Object.values(snap.messagesByThread ?? {})) {
        for (const msg of msgs) {
          if (msg.role !== "bot" || !msg.senderBotId || !msg.createdAt) continue;
          if (botIdFilter && msg.senderBotId !== botIdFilter) continue;
          if (msg.createdAt < startMs) continue;
          const date = formatLocalDate(msg.createdAt);
          if (!validDates.has(date)) continue;

          const bot = botById.get(msg.senderBotId);
          const engine = bot?.engine ?? "openai";
          const canonicalProvider = normalizeProviderKey(engine);
          if (providerFilter && canonicalProvider !== providerFilter) continue;

          // Avoid double counting Claude/Codex/Grok turns already captured in CLI logs
          if (!botIdFilter) {
            if (engine === "claude" && (scope === "all" || matchedClaudeThreePace)) continue;
            if (engine === "codex" && (scope === "all" || matchedCodexThreePace)) continue;
            if (engine === "grok" && (scope === "all" || matchedGrokThreePace)) continue;
          }

          const rawUsage = (msg as {
            usage?: {
              inputTokens?: number;
              outputTokens?: number;
              cacheReadTokens?: number;
              cacheCreationTokens?: number;
            };
          }).usage;

          let inTok = 0;
          let outTok = 0;
          let cacheRead = 0;
          let cacheCreate = 0;

          if (
            rawUsage &&
            ((Number(rawUsage.inputTokens) || 0) > 0 ||
              (Number(rawUsage.outputTokens) || 0) > 0 ||
              (Number(rawUsage.cacheReadTokens) || 0) > 0)
          ) {
            inTok = Math.max(0, Number(rawUsage.inputTokens) || 0);
            outTok = Math.max(0, Number(rawUsage.outputTokens) || 0);
            cacheRead = Math.max(0, Number(rawUsage.cacheReadTokens) || 0);
            cacheCreate = Math.max(0, Number(rawUsage.cacheCreationTokens) || 0);
          } else {
            const textLen = (msg.text || "").length;
            if (textLen === 0) continue;
            outTok = Math.max(16, Math.ceil(textLen / 2.2));
            inTok = Math.max(64, Math.ceil(outTok * 2.5));
          }

          const effective = inTok + outTok;
          const total = effective + cacheRead;
          const model = normalizeModelName(bot?.model, engine);
          const provider = providerNameForEngine(engine);
          const usd = estimateTokenCostUsd(model, inTok, cacheCreate, cacheRead, outTok);

          addToDayBucket(dayTotals, date, inTok, outTok, cacheRead, 1, usd);
          addToModelBucket(modelTotals, model, total, effective, 1);
          addModelShare(model, engine, total, 1);
          mergeProvider(provider, total, effective, cacheRead, 1, usd);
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

  const totalShareTokens = Array.from(modelShareTotals.values()).reduce((acc, v) => acc + v.tokens, 0);
  const modelShares: UsageHeatmapModelShare[] = Array.from(modelShareTotals.values())
    .sort((a, b) => b.tokens - a.tokens || b.messages - a.messages)
    .map((v) => ({
      model: v.model,
      engine: v.engine,
      tokens: v.tokens,
      pct: totalShareTokens > 0 ? Number(((v.tokens / totalShareTokens) * 100).toFixed(1)) : 0,
      messages: v.messages,
    }));

  const connectedModels: UsageHeatmapConnectedModel[] = Array.from(connectedModelMap.values());

  // Compute 7d/30d burn & active-hours pattern for risk assessment
  const OVERNIGHT_MASK = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5); // 00:00–05:59 local
  let last7dEstimatedUsd = 0;
  let last30dEstimatedUsd = 0;
  let last7dActiveHoursSum = 0;
  let last7dActiveDaysWithHours = 0;
  let last7dMaxActiveHoursInDay = 0;
  let last7dOvernightActiveDays = 0;

  for (let idx = 0; idx < series.length; idx++) {
    const d = series[idx]!;
    const fromEnd = series.length - 1 - idx;
    const rawBucket = dayTotals.get(d.date);
    if (fromEnd < 30) {
      last30dEstimatedUsd += d.estimatedUsd;
    }
    if (fromEnd < 7) {
      last7dEstimatedUsd += d.estimatedUsd;
      const mask = rawBucket?.hoursMask ?? 0;
      const hrs = countBits24(mask);
      if (hrs > 0) {
        last7dActiveHoursSum += hrs;
        last7dActiveDaysWithHours += 1;
        if (hrs > last7dMaxActiveHoursInDay) last7dMaxActiveHoursInDay = hrs;
      }
      if ((mask & OVERNIGHT_MASK) !== 0 && hrs >= 4) {
        last7dOvernightActiveDays += 1;
      }
    }
  }

  const activityPattern: UsageHeatmapActivityPattern = {
    last7dAvgActiveHoursPerDay:
      last7dActiveDaysWithHours > 0 ? Number((last7dActiveHoursSum / last7dActiveDaysWithHours).toFixed(1)) : 0,
    last7dMaxActiveHoursInDay,
    last7dOvernightActiveDays,
    last7dEstimatedUsd: Number(last7dEstimatedUsd.toFixed(2)),
    last30dEstimatedUsd: Number(last30dEstimatedUsd.toFixed(2)),
  };

  const result: UsageHeatmapExtendedResponse = {
    ok: true,
    scope,
    provider: providerFilter,
    ...(botIdFilter ? { botId: botIdFilter } : {}),
    days,
    generatedAt: Date.now(),
    series,
    modelShares,
    connectedModels,
    activityPattern,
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
