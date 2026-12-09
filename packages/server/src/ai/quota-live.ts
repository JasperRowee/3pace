import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AiEngineId } from "@3pace/shared";
import { resolveAntigravityAcpBinary, resolveCliBinary } from "./engines.ts";

const execFileAsync = promisify(execFile);

export const QUOTA_CACHE_TTL_MS = 45_000;
export const QUOTA_FAILURE_COOLDOWN_MS = 4_000;
export const PROVIDER_TIMEOUT_MS = 8_000;

export interface LiveProviderQuotaSnapshot {
  fiveHourAvailable: boolean;
  fiveHourUsedPct: number;
  fiveHourLeftPct: number | null;
  fiveHourResetsAt: string | null;
  sevenDayAvailable: boolean;
  weeklyUsedPct: number;
  sevenDayLeftPct: number | null;
  sevenDayResetsAt: string | null;
  planLabel: string | null;
  planName?: string | null;
  usageNote?: string | null;
  recent7dTokens?: number | null;
  modelQuotas?: Array<{ name: string; leftPct: number; resetsAt?: string | null }>;
  subscriptionActiveUntil?: string | null;
  inferredRenewalDay?: number | null;
  liveCheckedAt: string;
}

interface CacheEntry {
  expiresAt: number;
  snapshot: LiveProviderQuotaSnapshot | null;
}

const liveQuotaCache = new Map<string, CacheEntry>();
const hydratedDataDirs = new Set<string>();

function shouldSkipDiskQuotaCache(): boolean {
  if (process.env.THREE_PACE_QUOTA_LIVE_TEST === "1") return false;
  return process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST);
}

export function hydrateLiveQuotaCache(dataDir: string): void {
  if (!dataDir || hydratedDataDirs.has(dataDir)) return;
  if (shouldSkipDiskQuotaCache()) return;
  hydratedDataDirs.add(dataDir);
  try {
    const cacheFile = path.join(dataDir, "live-quota-cache.json");
    if (!fs.existsSync(cacheFile)) return;
    const raw = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as Record<string, LiveProviderQuotaSnapshot>;
    if (!raw || typeof raw !== "object") return;
    for (const [key, snap] of Object.entries(raw)) {
      if (!snap || typeof snap !== "object") continue;
      if (!liveQuotaCache.has(key)) {
        // Hydrate as immediately stale (expiresAt: 0) so UI gets instant data while next refresh updates live
        liveQuotaCache.set(key, { expiresAt: 0, snapshot: snap });
      }
    }
  } catch {
    // ignore corrupt cache file
  }
}

function hasValidQuotaSnapshot(snap: LiveProviderQuotaSnapshot | null | undefined): boolean {
  if (!snap || typeof snap !== "object") return false;
  return Boolean(
    snap.fiveHourAvailable ||
      snap.sevenDayAvailable ||
      (Array.isArray(snap.modelQuotas) && snap.modelQuotas.length > 0) ||
      (typeof snap.recent7dTokens === "number" && snap.recent7dTokens > 0),
  );
}

function persistLiveQuotaCache(dataDir: string): void {
  if (!dataDir || shouldSkipDiskQuotaCache()) return;
  try {
    const cacheFile = path.join(dataDir, "live-quota-cache.json");
    const out: Record<string, LiveProviderQuotaSnapshot> = {};
    // Preserve previously persisted valid snapshots so a transient 429/failed fetch never wipes good cache data
    if (fs.existsSync(cacheFile)) {
      try {
        const existing = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as Record<string, LiveProviderQuotaSnapshot>;
        if (existing && typeof existing === "object") {
          for (const [key, snap] of Object.entries(existing)) {
            if (snap && typeof snap === "object") out[key] = snap;
          }
        }
      } catch {
        // ignore corrupt existing cache file
      }
    }
    for (const [key, entry] of liveQuotaCache.entries()) {
      if (!entry.snapshot) continue;
      const existingSnap = out[key];
      if (existingSnap && hasValidQuotaSnapshot(existingSnap) && !hasValidQuotaSnapshot(entry.snapshot)) {
        continue;
      }
      out[key] = entry.snapshot;
    }
    if (Object.keys(out).length === 0) return;
    const tmp = `${cacheFile}.tmp.${process.pid}.${Date.now()}`;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, cacheFile);
  } catch {
    // ignore write failures
  }
}

export type QuotaFamily = "codex" | "claude" | "gemini" | "grok" | "openai";

export function canonicalQuotaFamily(engine: AiEngineId): QuotaFamily {
  if (engine === "codex") return "codex";
  if (engine === "claude") return "claude";
  if (engine === "antigravity" || engine === "antigravity-acp" || engine === "gemini") return "gemini";
  if (engine === "grok") return "grok";
  return "openai";
}

function makeCacheKey(family: QuotaFamily, profileDir: string): string {
  return `${family}::${path.resolve(profileDir)}`;
}

export function getCachedLiveQuota(engine: AiEngineId, profileDir: string): LiveProviderQuotaSnapshot | null {
  const family = canonicalQuotaFamily(engine);
  const entry = liveQuotaCache.get(makeCacheKey(family, profileDir));
  return entry?.snapshot ?? null;
}

export function setCachedLiveQuota(
  engine: AiEngineId,
  profileDir: string,
  snapshot: LiveProviderQuotaSnapshot | null,
  ttlMs = QUOTA_CACHE_TTL_MS,
): void {
  const family = canonicalQuotaFamily(engine);
  const key = makeCacheKey(family, profileDir);
  const prev = liveQuotaCache.get(key)?.snapshot ?? null;
  const effectiveSnapshot =
    prev && hasValidQuotaSnapshot(prev) && !hasValidQuotaSnapshot(snapshot)
      ? prev
      : snapshot;
  liveQuotaCache.set(key, {
    expiresAt: Date.now() + ttlMs,
    snapshot: effectiveSnapshot,
  });
}

export function clearLiveQuotaCache(): void {
  liveQuotaCache.clear();
}

export function invalidateLiveQuotaCache(): void {
  for (const [key, entry] of liveQuotaCache.entries()) {
    liveQuotaCache.set(key, {
      expiresAt: 0,
      snapshot: entry.snapshot,
    });
  }
}

export function deleteLiveQuotaCacheEntry(engine: AiEngineId, profileDir: string): void {
  const family = canonicalQuotaFamily(engine);
  liveQuotaCache.delete(makeCacheKey(family, profileDir));
}

function normalizeClaudeModelFamilyToken(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  const claudeMatch = lower.match(/\b(?:claude[-_\s]*)?(fable|opus|sonnet|haiku)\b/i);
  if (claudeMatch?.[1]) return claudeMatch[1].toLowerCase();
  if (lower.includes("fable")) return "fable";
  if (lower.includes("opus")) return "opus";
  if (lower.includes("sonnet")) return "sonnet";
  if (lower.includes("haiku")) return "haiku";
  return null;
}

/**
 * Matches a model ID (e.g. `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`)
 * against `quota.modelQuotas` entries. When multiple windows match (e.g. 5h and 7d),
 * returns the most constrained (lowest `leftPct`) entry.
 */
export function getModelScopedLeftPct(
  quota: { modelQuotas?: Array<{ name: string; leftPct: number; resetsAt?: string | null }> } | null | undefined,
  modelId?: string | null,
): { matchedName: string; leftPct: number; resetsAt?: string | null } | null {
  if (!quota?.modelQuotas || quota.modelQuotas.length === 0) return null;
  const rawModel = (modelId ?? "").trim().toLowerCase();
  if (!rawModel) return null;

  const claudeFamily = normalizeClaudeModelFamilyToken(rawModel);
  const normalizedModelWords = rawModel.replace(/[-_]+/g, " ").trim();

  let bestMatch: { matchedName: string; leftPct: number; resetsAt?: string | null } | null = null;
  for (const entry of quota.modelQuotas) {
    if (!entry || typeof entry.name !== "string" || typeof entry.leftPct !== "number") continue;
    const entryLower = entry.name.toLowerCase();
    let matched = false;
    if (claudeFamily) {
      const entryFamily = normalizeClaudeModelFamilyToken(entryLower);
      matched = entryFamily === claudeFamily || entryLower.includes(claudeFamily);
    } else {
      const entryClean = entryLower.replace(/\([^)]*\)/g, "").replace(/[-_]+/g, " ").trim();
      if (entryClean && (normalizedModelWords.includes(entryClean) || entryClean.includes(normalizedModelWords))) {
        matched = true;
      }
    }
    if (!matched) continue;
    if (!bestMatch || entry.leftPct < bestMatch.leftPct) {
      bestMatch = {
        matchedName: entry.name,
        leftPct: entry.leftPct,
        ...(entry.resetsAt !== undefined ? { resetsAt: entry.resetsAt } : {}),
      };
    }
  }
  return bestMatch;
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function normalizeResetTimestamp(raw: unknown, resetAfterSec?: unknown): string | null {
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      const ms = numeric < 1e12 ? numeric * 1000 : numeric;
      return ms > 0 ? new Date(ms).toISOString() : null;
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
      return parsed > 0 ? new Date(parsed).toISOString() : null;
    }
    return trimmed;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    return ms > 0 ? new Date(ms).toISOString() : null;
  }
  if (typeof resetAfterSec === "number" && Number.isFinite(resetAfterSec) && resetAfterSec > 0) {
    return new Date(Date.now() + resetAfterSec * 1000).toISOString();
  }
  return null;
}

function formatCodexPlanLabel(rawPlan: unknown): string | null {
  if (typeof rawPlan !== "string" || !rawPlan.trim()) return null;
  const clean = rawPlan.trim().toLowerCase();
  if (clean === "promax" || clean === "pro_max") return "Pro Max";
  if (clean === "pro") return "ChatGPT Pro";
  if (clean === "plus") return "ChatGPT Plus";
  if (clean === "team") return "ChatGPT Team";
  if (clean === "enterprise") return "Enterprise";
  return rawPlan.trim()[0]!.toUpperCase() + rawPlan.trim().slice(1);
}

export function parseCodexWhamUsage(payload: unknown): LiveProviderQuotaSnapshot | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const rateLimit =
    obj.rate_limit && typeof obj.rate_limit === "object"
      ? (obj.rate_limit as Record<string, unknown>)
      : null;
  if (!rateLimit) return null;

  let fiveHourAvailable = false;
  let fiveHourUsedPct = 0;
  let fiveHourLeftPct: number | null = null;
  let fiveHourResetsAt: string | null = null;

  let sevenDayAvailable = false;
  let weeklyUsedPct = 0;
  let sevenDayLeftPct: number | null = null;
  let sevenDayResetsAt: string | null = null;

  const assignWindow = (winRaw: unknown, fallbackSlot: "5h" | "7d") => {
    if (!winRaw || typeof winRaw !== "object") return;
    const win = winRaw as Record<string, unknown>;
    const rawUsed =
      typeof win.used_percent === "number"
        ? win.used_percent
        : typeof win.utilization === "number"
          ? win.utilization
          : null;
    if (rawUsed === null || !Number.isFinite(rawUsed)) return;

    const winSec = typeof win.limit_window_seconds === "number" ? win.limit_window_seconds : null;
    let target: "5h" | "7d" | null = null;
    if (winSec !== null) {
      if (winSec >= 3 * 3600 && winSec <= 8 * 3600) target = "5h";
      else if (winSec >= 5 * 86400 && winSec <= 9 * 86400) target = "7d";
      else target = fallbackSlot;
    } else {
      target = fallbackSlot;
    }

    const usedPct = clampPct(rawUsed);
    const leftPct = clampPct(100 - usedPct);
    const resetsAt = normalizeResetTimestamp(win.reset_at ?? win.resets_at, win.reset_after_seconds);

    if (target === "5h") {
      fiveHourAvailable = true;
      fiveHourUsedPct = usedPct;
      fiveHourLeftPct = leftPct;
      fiveHourResetsAt = resetsAt;
    } else {
      sevenDayAvailable = true;
      weeklyUsedPct = usedPct;
      sevenDayLeftPct = leftPct;
      sevenDayResetsAt = resetsAt;
    }
  };

  assignWindow(rateLimit.primary_window, "5h");
  assignWindow(rateLimit.secondary_window, "7d");

  if (!fiveHourAvailable && !sevenDayAvailable) return null;

  return {
    fiveHourAvailable,
    fiveHourUsedPct,
    fiveHourLeftPct,
    fiveHourResetsAt,
    sevenDayAvailable,
    weeklyUsedPct,
    sevenDayLeftPct,
    sevenDayResetsAt,
    planLabel: formatCodexPlanLabel(obj.plan_type),
    liveCheckedAt: new Date().toISOString(),
  };
}

export function parseClaudeOauthUsage(payload: unknown): LiveProviderQuotaSnapshot | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const fiveHourObj =
    obj.five_hour && typeof obj.five_hour === "object" ? (obj.five_hour as Record<string, unknown>) : null;
  const sevenDayObj =
    obj.seven_day && typeof obj.seven_day === "object" ? (obj.seven_day as Record<string, unknown>) : null;
  const limits = Array.isArray(obj.limits)
    ? obj.limits.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    : [];

  const raw5h = typeof fiveHourObj?.utilization === "number" ? fiveHourObj.utilization : null;
  const raw7d = typeof sevenDayObj?.utilization === "number" ? sevenDayObj.utilization : null;

  const presentVals = [raw5h, raw7d].filter((v): v is number => v !== null && Number.isFinite(v));
  const isUnitFractionScale =
    presentVals.length > 0 &&
    presentVals.every((v) => v >= 0 && v <= 1) &&
    presentVals.some((v) => v > 0 && v < 1 && !Number.isInteger(v));

  const toPct = (v: number): number => clampPct(isUnitFractionScale ? v * 100 : v);
  const extractLimitPercent = (item: Record<string, unknown>): number | null => {
    if (typeof item.percent_precise === "number" && Number.isFinite(item.percent_precise)) {
      return clampPct(item.percent_precise);
    }
    if (typeof item.percent === "number" && Number.isFinite(item.percent)) {
      return clampPct(item.percent);
    }
    if (typeof item.utilization === "number" && Number.isFinite(item.utilization)) {
      return toPct(item.utilization);
    }
    return null;
  };

  let fiveHourAvailable = raw5h !== null && Number.isFinite(raw5h);
  let fiveHourUsedPct = fiveHourAvailable ? toPct(raw5h!) : 0;
  let fiveHourLeftPct = fiveHourAvailable ? clampPct(100 - fiveHourUsedPct) : null;
  let fiveHourResetsAt = fiveHourAvailable ? normalizeResetTimestamp(fiveHourObj?.resets_at) : null;

  if (!fiveHourAvailable) {
    const fiveHourAll = limits.find((l) => l.kind === "five_hour_all");
    const used = fiveHourAll ? extractLimitPercent(fiveHourAll) : null;
    if (fiveHourAll && used !== null) {
      fiveHourAvailable = true;
      fiveHourUsedPct = used;
      fiveHourLeftPct = clampPct(100 - used);
      fiveHourResetsAt = normalizeResetTimestamp(fiveHourAll.resets_at);
    }
  }

  let sevenDayAvailable = raw7d !== null && Number.isFinite(raw7d);
  let weeklyUsedPct = sevenDayAvailable ? toPct(raw7d!) : 0;
  let sevenDayLeftPct = sevenDayAvailable ? clampPct(100 - weeklyUsedPct) : null;
  let sevenDayResetsAt = sevenDayAvailable ? normalizeResetTimestamp(sevenDayObj?.resets_at) : null;

  if (!sevenDayAvailable) {
    const weeklyAll = limits.find((l) => l.kind === "weekly_all");
    const used = weeklyAll ? extractLimitPercent(weeklyAll) : null;
    if (weeklyAll && used !== null) {
      sevenDayAvailable = true;
      weeklyUsedPct = used;
      sevenDayLeftPct = clampPct(100 - used);
      sevenDayResetsAt = normalizeResetTimestamp(weeklyAll.resets_at);
    }
  }

  const modelQuotasMap = new Map<string, { name: string; leftPct: number; resetsAt?: string | null }>();

  // Legacy top-level seven_day_opus / seven_day_sonnet fields
  for (const [key, familyKey, label] of [
    ["seven_day_opus", "opus", "Claude Opus (7天)"],
    ["seven_day_sonnet", "sonnet", "Claude Sonnet (7天)"],
  ] as const) {
    const sub = obj[key];
    if (sub && typeof sub === "object") {
      const subObj = sub as Record<string, unknown>;
      if (typeof subObj.utilization === "number" && Number.isFinite(subObj.utilization)) {
        const used = toPct(subObj.utilization);
        modelQuotasMap.set(`${familyKey}::7天`, {
          name: label,
          leftPct: clampPct(100 - used),
          resetsAt: normalizeResetTimestamp(subObj.resets_at),
        });
      }
    }
  }

  // New Anthropic limits[] array (e.g. weekly_scoped / five_hour_scoped for Fable, Opus, Sonnet)
  for (const item of limits) {
    const kind = typeof item.kind === "string" ? item.kind : "";
    const scopeObj = item.scope && typeof item.scope === "object" ? (item.scope as Record<string, unknown>) : null;
    const modelObj =
      scopeObj?.model && typeof scopeObj.model === "object" ? (scopeObj.model as Record<string, unknown>) : null;
    const displayName = typeof modelObj?.display_name === "string" ? modelObj.display_name.trim() : "";
    const scopeModelId = typeof modelObj?.id === "string" ? modelObj.id.trim() : "";
    const modelName = displayName || scopeModelId;

    const isScopedLimit =
      kind === "weekly_scoped" ||
      kind === "five_hour_scoped" ||
      Boolean(modelName);
    if (!isScopedLimit || !modelName) continue;

    const used = extractLimitPercent(item);
    if (used === null) continue;

    const leftPct = clampPct(100 - used);
    const resetsAt = normalizeResetTimestamp(item.resets_at);
    const windowTag = item.group === "five_hour" || kind === "five_hour_scoped" ? "5小时" : "7天";
    const prefixedName = modelName.toLowerCase().startsWith("claude ") ? modelName : `Claude ${modelName}`;
    const familyKey = normalizeClaudeModelFamilyToken(modelName) ?? modelName.toLowerCase();

    // Overwrite any legacy entry for the same normalized model family + window so limits[] never duplicates
    modelQuotasMap.set(`${familyKey}::${windowTag}`, {
      name: `${prefixedName} (${windowTag})`,
      leftPct,
      resetsAt,
    });
  }

  const modelQuotas = [...modelQuotasMap.values()];
  if (!fiveHourAvailable && !sevenDayAvailable && modelQuotas.length === 0) return null;

  return {
    fiveHourAvailable,
    fiveHourUsedPct,
    fiveHourLeftPct,
    fiveHourResetsAt,
    sevenDayAvailable,
    weeklyUsedPct,
    sevenDayLeftPct,
    sevenDayResetsAt,
    planLabel: "Claude Code",
    ...(modelQuotas.length > 0 ? { modelQuotas } : {}),
    liveCheckedAt: new Date().toISOString(),
  };
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | null {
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

export interface CodexJwtSubscriptionMeta {
  subscriptionActiveUntil: string | null;
  inferredRenewalDay: number | null;
  planLabel: string | null;
}

export function inferRenewalDayFromIso(isoOrDate?: string | null): number | null {
  if (!isoOrDate || typeof isoOrDate !== "string") return null;
  const ts = Date.parse(isoOrDate.trim());
  if (Number.isNaN(ts) || ts <= 0) return null;
  const day = new Date(ts).getUTCDate();
  return day >= 1 && day <= 31 ? day : null;
}

export function parseCodexJwtClaims(jwtToken: string): CodexJwtSubscriptionMeta {
  const empty: CodexJwtSubscriptionMeta = {
    subscriptionActiveUntil: null,
    inferredRenewalDay: null,
    planLabel: null,
  };
  if (typeof jwtToken !== "string") return empty;
  const parts = jwtToken.trim().split(".");
  if (parts.length !== 3 || !parts[1]) return empty;
  try {
    const payloadRaw = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadRaw) as Record<string, unknown>;
    const authClaim =
      payload["https://api.openai.com/auth"] && typeof payload["https://api.openai.com/auth"] === "object"
        ? (payload["https://api.openai.com/auth"] as Record<string, unknown>)
        : payload;
    const rawUntil =
      authClaim.chatgpt_subscription_active_until ??
      payload.chatgpt_subscription_active_until ??
      null;
    const subscriptionActiveUntil = normalizeResetTimestamp(rawUntil);
    const inferredRenewalDay = inferRenewalDayFromIso(subscriptionActiveUntil);
    const planLabel = formatCodexPlanLabel(authClaim.chatgpt_plan_type ?? payload.chatgpt_plan_type);
    return {
      subscriptionActiveUntil,
      inferredRenewalDay,
      planLabel,
    };
  } catch {
    return empty;
  }
}

export function extractCodexJwtSubscriptionMeta(profileDir: string): CodexJwtSubscriptionMeta {
  const candidates = [
    path.join(profileDir, ".codex", "auth.json"),
    path.join(profileDir, "auth.json"),
  ];
  let subscriptionActiveUntil: string | null = null;
  let inferredRenewalDay: number | null = null;
  let planLabel: string | null = null;

  for (const fp of candidates) {
    const data = readJsonFileSafe(fp);
    if (!data) continue;
    const tokens =
      data.tokens && typeof data.tokens === "object" ? (data.tokens as Record<string, unknown>) : null;
    const jwtCandidates = [
      tokens?.id_token,
      tokens?.access_token,
      data.id_token,
      data.access_token,
    ].filter((t): t is string => typeof t === "string" && t.trim().length > 10);

    for (const jwt of jwtCandidates) {
      const parsed = parseCodexJwtClaims(jwt);
      if (!subscriptionActiveUntil && parsed.subscriptionActiveUntil) {
        subscriptionActiveUntil = parsed.subscriptionActiveUntil;
        inferredRenewalDay = parsed.inferredRenewalDay;
      }
      if (!planLabel && parsed.planLabel) {
        planLabel = parsed.planLabel;
      }
      if (subscriptionActiveUntil && planLabel) {
        return { subscriptionActiveUntil, inferredRenewalDay, planLabel };
      }
    }
  }
  return { subscriptionActiveUntil, inferredRenewalDay, planLabel };
}

function resolveCodexAccessToken(profileDir: string): string | null {
  const candidates = [
    path.join(profileDir, ".codex", "auth.json"),
    path.join(profileDir, "auth.json"),
  ];
  for (const fp of candidates) {
    const data = readJsonFileSafe(fp);
    if (!data) continue;
    const tokens = data.tokens && typeof data.tokens === "object" ? (data.tokens as Record<string, unknown>) : null;
    const token =
      typeof tokens?.access_token === "string"
        ? tokens.access_token.trim()
        : typeof data.access_token === "string"
          ? data.access_token.trim()
          : "";
    if (token) return token;
  }
  return null;
}

export function computeClaudeKeychainServiceName(profileDir: string, isDefault: boolean): string {
  if (isDefault) return "Claude Code-credentials";
  const hash = crypto
    .createHash("sha256")
    .update(path.resolve(profileDir))
    .digest("hex")
    .slice(0, 8);
  return `Claude Code-credentials-${hash}`;
}

export async function resolveClaudeAccessToken(profileDir: string, isDefault: boolean): Promise<string | null> {
  const candidates = isDefault
    ? [
        path.join(profileDir, ".claude", ".credentials.json"),
        path.join(profileDir, ".credentials.json"),
        path.join(profileDir, "credentials.json"),
      ]
    : [
        path.join(profileDir, ".credentials.json"),
        path.join(profileDir, ".claude", ".credentials.json"),
        path.join(profileDir, "credentials.json"),
      ];
  for (const fp of candidates) {
    const data = readJsonFileSafe(fp);
    if (!data) continue;
    const oauth =
      data.claudeAiOauth && typeof data.claudeAiOauth === "object"
        ? (data.claudeAiOauth as Record<string, unknown>)
        : null;
    const token =
      typeof oauth?.accessToken === "string"
        ? oauth.accessToken.trim()
        : typeof data.accessToken === "string"
          ? data.accessToken.trim()
          : "";
    if (token) return token;
  }

  if (
    process.platform === "darwin" &&
    (process.env.THREE_PACE_TEST_MODE !== "1" || process.env.THREE_PACE_KEYCHAIN_TEST === "1")
  ) {
    // On macOS, Claude Code stores non-default CLAUDE_CONFIG_DIR OAuth tokens under
    // "Claude Code-credentials-<sha256(resolvedProfileDir).slice(0, 8)>".
    // Never fall back to the default "Claude Code-credentials" for non-default profiles.
    const serviceName = computeClaudeKeychainServiceName(profileDir, isDefault);
    try {
      const { stdout } = await execFileAsync(
        "/usr/bin/security",
        ["find-generic-password", "-s", serviceName, "-w"],
        { timeout: 2_000, encoding: "utf8" },
      );
      const trimmed = stdout.trim();
      if (trimmed.startsWith("{")) {
        const parsed = JSON.parse(trimmed) as {
          claudeAiOauth?: { accessToken?: unknown };
          accessToken?: unknown;
        };
        const tok =
          typeof parsed?.claudeAiOauth?.accessToken === "string"
            ? parsed.claudeAiOauth.accessToken.trim()
            : typeof parsed?.accessToken === "string"
              ? parsed.accessToken.trim()
              : "";
        if (tok) return tok;
      } else if (trimmed.length > 16) {
        return trimmed;
      }
    } catch {
      // Keychain entry absent or locked; fail silently
    }
  }
  return null;
}

export async function fetchCodexLiveQuota(profileDir: string): Promise<LiveProviderQuotaSnapshot | null> {
  const jwtMeta = extractCodexJwtSubscriptionMeta(profileDir);
  const token = resolveCodexAccessToken(profileDir);
  const attachJwtMeta = (snap: LiveProviderQuotaSnapshot): LiveProviderQuotaSnapshot => ({
    ...snap,
    planLabel: snap.planLabel ?? jwtMeta.planLabel,
    ...(jwtMeta.subscriptionActiveUntil ? { subscriptionActiveUntil: jwtMeta.subscriptionActiveUntil } : {}),
    ...(jwtMeta.inferredRenewalDay !== null ? { inferredRenewalDay: jwtMeta.inferredRenewalDay } : {}),
  });

  if (token) {
    const endpoint = process.env.THREE_PACE_CODEX_USAGE_URL?.trim() || "https://chatgpt.com/backend-api/wham/usage";
    try {
      const res = await fetch(endpoint, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "User-Agent": "3pace/0.2",
        },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      if (res.ok) {
        const json = (await res.json()) as unknown;
        const parsed = parseCodexWhamUsage(json);
        if (parsed) return attachJwtMeta(parsed);
      }
    } catch {
      // fall through to local JWT metadata snapshot if available
    }
  }

  if (jwtMeta.subscriptionActiveUntil || jwtMeta.planLabel) {
    return {
      fiveHourAvailable: false,
      fiveHourUsedPct: 0,
      fiveHourLeftPct: null,
      fiveHourResetsAt: null,
      sevenDayAvailable: false,
      weeklyUsedPct: 0,
      sevenDayLeftPct: null,
      sevenDayResetsAt: null,
      planLabel: jwtMeta.planLabel,
      subscriptionActiveUntil: jwtMeta.subscriptionActiveUntil,
      inferredRenewalDay: jwtMeta.inferredRenewalDay,
      liveCheckedAt: new Date().toISOString(),
    };
  }
  return null;
}

const claudeRenewCooldown = new Map<string, number>();

async function tryRenewClaudeCliToken(profileDir: string, isDefault: boolean): Promise<void> {
  if (process.env.THREE_PACE_TEST_MODE === "1") return;
  const key = path.resolve(profileDir);
  const now = Date.now();
  const lastAt = claudeRenewCooldown.get(key) ?? 0;
  if (now - lastAt < 10 * 60_000) return;
  claudeRenewCooldown.set(key, now);

  const claudeBin = resolveCliBinary("claude");
  if (!claudeBin) return;
  try {
    const env = isDefault
      ? process.env
      : {
          ...process.env,
          CLAUDE_CONFIG_DIR: profileDir,
          XDG_CONFIG_HOME: path.join(profileDir, ".config"),
        };
    await execFileAsync(claudeBin, ["-p", "/usage"], {
      timeout: 7_000,
      encoding: "utf8",
      env,
    });
  } catch {
    // Non-fatal: CLI prints /usage or exits after refreshing OAuth credentials
  }
}

async function fetchClaudeLiveQuota(profileDir: string, isDefault: boolean): Promise<LiveProviderQuotaSnapshot | null> {
  let token = await resolveClaudeAccessToken(profileDir, isDefault);
  if (!token) return null;
  const endpoint = process.env.THREE_PACE_CLAUDE_USAGE_URL?.trim() || "https://api.anthropic.com/api/oauth/usage";
  const requestOnce = async (bearer: string) =>
    fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "anthropic-beta": "oauth-2025-04-20",
        Accept: "application/json",
        "User-Agent": "claude-code/2.0",
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });

  try {
    let res = await requestOnce(token);
    if (res.status === 401 && !process.env.THREE_PACE_CLAUDE_USAGE_URL) {
      await tryRenewClaudeCliToken(profileDir, isDefault);
      const refreshed = await resolveClaudeAccessToken(profileDir, isDefault);
      if (refreshed && refreshed !== token) {
        token = refreshed;
        res = await requestOnce(token);
      }
    }
    if (!res.ok) return null;
    const json = (await res.json()) as unknown;
    return parseClaudeOauthUsage(json);
  } catch {
    return null;
  }
}

export function parseAgyUsageCommandJson(rawStdout: string): LiveProviderQuotaSnapshot | null {
  const trimmed = rawStdout.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const root = JSON.parse(trimmed) as Record<string, unknown>;
    if (root.status !== "SUCCESS") return null;
    const cmd = root.command && typeof root.command === "object" ? (root.command as Record<string, unknown>) : null;
    const data = cmd?.data && typeof cmd.data === "object" ? (cmd.data as Record<string, unknown>) : null;
    const groups = Array.isArray(data?.groups) ? data.groups : [];

    let fiveHourAvailable = false;
    let fiveHourUsedPct = 0;
    let fiveHourLeftPct: number | null = null;
    let fiveHourResetsAt: string | null = null;

    let sevenDayAvailable = false;
    let weeklyUsedPct = 0;
    let sevenDayLeftPct: number | null = null;
    let sevenDayResetsAt: string | null = null;

    const modelQuotas: Array<{ name: string; leftPct: number; resetsAt?: string | null }> = [];
    const seenPoolKeys = new Set<string>();
    const addPoolQuota = (name: string, leftPct: number, resetsAt: string | null) => {
      if (seenPoolKeys.has(name)) return;
      seenPoolKeys.add(name);
      modelQuotas.push({ name, leftPct, resetsAt });
    };

    for (const grpRaw of groups) {
      if (!grpRaw || typeof grpRaw !== "object") continue;
      const grp = grpRaw as Record<string, unknown>;
      const grpName = String(grp.name ?? "").toLowerCase();
      const buckets = Array.isArray(grp.buckets) ? grp.buckets : [];
      for (const bRaw of buckets) {
        if (!bRaw || typeof bRaw !== "object") continue;
        const b = bRaw as Record<string, unknown>;
        const frac = typeof b.remaining_fraction === "number" ? b.remaining_fraction : Number.NaN;
        if (!Number.isFinite(frac) || frac < 0 || frac > 1) continue;
        const idStr = String(b.id ?? "").toLowerCase();
        const winStr = String(b.window ?? "").toLowerCase();
        const left = clampPct(frac * 100);
        const used = clampPct(100 - left);
        const resetIso = normalizeResetTimestamp(b.reset_time);

        const isGeminiPool = idStr.includes("gemini") || grpName.includes("gemini");
        const isClaudePool = idStr.startsWith("3p-") || idStr.includes("claude") || grpName.includes("claude");

        if (isGeminiPool && winStr === "5h") {
          fiveHourAvailable = true;
          fiveHourLeftPct = left;
          fiveHourUsedPct = used;
          fiveHourResetsAt = resetIso;
          addPoolQuota("Gemini (5h)", left, resetIso);
        } else if (isGeminiPool && winStr === "weekly") {
          sevenDayAvailable = true;
          sevenDayLeftPct = left;
          weeklyUsedPct = used;
          sevenDayResetsAt = resetIso;
          addPoolQuota("Gemini (7天)", left, resetIso);
        } else if (isClaudePool && winStr === "5h") {
          addPoolQuota("Claude (5h)", left, resetIso);
        } else if (isClaudePool && winStr === "weekly") {
          addPoolQuota("Claude (7天)", left, resetIso);
        }
      }
    }

    // Fallback TSV response parsing if groups/buckets shape changes
    if (!fiveHourAvailable && !sevenDayAvailable && typeof root.response === "string") {
      for (const line of root.response.split(/\r?\n/)) {
        const cols = line.split("\t");
        if (cols.length < 3) continue;
        const poolCol = cols[0]!.toLowerCase();
        const pctMatch = cols[2]!.match(/(\d+(?:\.\d+)?)%/);
        if (!pctMatch) continue;
        const left = clampPct(Number(pctMatch[1]));
        const resetIso = cols[3] ? normalizeResetTimestamp(cols[3]) : null;
        const isFiveHour = /five\s*hour|5h/i.test(cols[1]!);
        const isWeekly = /weekly|7/i.test(cols[1]!);
        if (poolCol.includes("gemini")) {
          if (isFiveHour) {
            fiveHourAvailable = true;
            fiveHourLeftPct = left;
            fiveHourUsedPct = clampPct(100 - left);
            fiveHourResetsAt = resetIso;
            addPoolQuota("Gemini (5h)", left, resetIso);
          } else if (isWeekly) {
            sevenDayAvailable = true;
            sevenDayLeftPct = left;
            weeklyUsedPct = clampPct(100 - left);
            sevenDayResetsAt = resetIso;
            addPoolQuota("Gemini (7天)", left, resetIso);
          }
        } else if (poolCol.includes("claude")) {
          if (isFiveHour) addPoolQuota("Claude (5h)", left, resetIso);
          else if (isWeekly) addPoolQuota("Claude (7天)", left, resetIso);
        }
      }
    }

    if (!fiveHourAvailable && !sevenDayAvailable && modelQuotas.length === 0) return null;
    return {
      fiveHourAvailable,
      fiveHourUsedPct,
      fiveHourLeftPct,
      fiveHourResetsAt,
      sevenDayAvailable,
      weeklyUsedPct,
      sevenDayLeftPct,
      sevenDayResetsAt,
      planLabel: "Antigravity · Gemini",
      ...(modelQuotas.length > 0 ? { modelQuotas } : {}),
      liveCheckedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * On macOS, Security.framework looks up the login keychain at `$HOME/Library/Keychains/`.
 * When isolating non-default CLI accounts (e.g. Antigravity `agy`) with `HOME=<profileDir>`,
 * symlinking `<profileDir>/Library/Keychains` -> `<realHome>/Library/Keychains` prevents
 * macOS from popping up the blocking "找不到用于储存 antigravity 的钥匙串" native dialog,
 * while keeping `$HOME/.gemini/antigravity/...` account state 100% isolated per profile.
 */
export function ensureMacKeychainSymlinkInProfileDir(profileDir: string): void {
  if (process.platform !== "darwin") return;
  try {
    const realHome = os.homedir();
    if (!realHome || path.resolve(profileDir) === path.resolve(realHome)) return;
    const realKeychains = path.join(realHome, "Library", "Keychains");
    if (!fs.existsSync(realKeychains)) return;
    const profileLib = path.join(profileDir, "Library");
    const profileKeychains = path.join(profileLib, "Keychains");
    fs.mkdirSync(profileLib, { recursive: true, mode: 0o700 });
    try {
      fs.lstatSync(profileKeychains);
      return; // already exists (symlink or dir)
    } catch {
      fs.symlinkSync(realKeychains, profileKeychains, "dir");
    }
  } catch {
    // Non-fatal: never break execution if symlink cannot be created
  }
}

function isOwnNonEmptyFile(filePath: string, profileDir: string, minBytes = 2): boolean {
  try {
    const lstat = fs.lstatSync(filePath);
    if (lstat.isSymbolicLink()) {
      const realTarget = fs.realpathSync(filePath);
      const resolvedProfile = path.resolve(profileDir);
      if (!realTarget.startsWith(resolvedProfile + path.sep)) return false;
    }
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > minBytes;
  } catch {
    return false;
  }
}

export function hasDistinctAgyAuthState(profileDir: string): boolean {
  if (!profileDir || !fs.existsSync(profileDir)) return false;
  const pbCandidates = [
    path.join(profileDir, ".gemini", "antigravity", "antigravity_state.pbtxt"),
    path.join(profileDir, "antigravity", "antigravity_state.pbtxt"),
    path.join(profileDir, ".gemini", "antigravity", "user_settings.pb"),
    path.join(profileDir, "antigravity", "user_settings.pb"),
  ];
  for (const fp of pbCandidates) {
    if (isOwnNonEmptyFile(fp, profileDir, 16)) return true;
  }
  const jsonCandidates = [
    path.join(profileDir, ".gemini", "antigravity", "auth.json"),
    path.join(profileDir, "antigravity", "auth.json"),
    path.join(profileDir, ".gemini", "oauth_creds.json"),
    path.join(profileDir, "oauth_creds.json"),
    path.join(profileDir, ".gemini", "gemini-credentials.json"),
    path.join(profileDir, "gemini-credentials.json"),
    path.join(profileDir, ".gemini", "google_accounts.json"),
    path.join(profileDir, "google_accounts.json"),
  ];
  for (const fp of jsonCandidates) {
    if (!isOwnNonEmptyFile(fp, profileDir, 2)) continue;
    const data = readJsonFileSafe(fp);
    if (!data) continue;
    const hasValue = Object.values(data).some((v) => {
      if (typeof v === "string") return v.trim().length > 0;
      if (Array.isArray(v)) return v.length > 0;
      if (v && typeof v === "object") return Object.keys(v as Record<string, unknown>).length > 0;
      return typeof v === "number" || v === true;
    });
    if (hasValue) return true;
  }
  return false;
}

function isLikelyDuplicateDefaultAgySnapshot(
  candidate: LiveProviderQuotaSnapshot,
  defaultSnap: LiveProviderQuotaSnapshot | null,
): boolean {
  if (!defaultSnap) return false;
  const both5h = candidate.fiveHourAvailable && defaultSnap.fiveHourAvailable;
  const both7d = candidate.sevenDayAvailable && defaultSnap.sevenDayAvailable;
  if (!both5h && !both7d) return false;
  const same5h =
    !both5h ||
    (candidate.fiveHourLeftPct === defaultSnap.fiveHourLeftPct &&
      Boolean(candidate.fiveHourResetsAt) &&
      candidate.fiveHourResetsAt === defaultSnap.fiveHourResetsAt);
  const same7d =
    !both7d ||
    (candidate.sevenDayLeftPct === defaultSnap.sevenDayLeftPct &&
      Boolean(candidate.sevenDayResetsAt) &&
      candidate.sevenDayResetsAt === defaultSnap.sevenDayResetsAt);
  return same5h && same7d;
}

export async function fetchAntigravityGeminiLiveQuota(
  profileDir: string,
  isDefault = path.resolve(profileDir) === path.resolve(os.homedir()),
): Promise<LiveProviderQuotaSnapshot | null> {
  const isNonDefault = !isDefault || path.resolve(profileDir) !== path.resolve(os.homedir());
  const hasOwnAuth = !isNonDefault || hasDistinctAgyAuthState(profileDir);

  // For non-default profiles without any isolated auth state, never invoke `agy --print /usage`
  // because `agy` would connect to the shared default `agy --hub` daemon and duplicate the default account's quota.
  if (isNonDefault && !hasOwnAuth && !process.env.THREE_PACE_GEMINI_USAGE_URL) {
    return null;
  }

  // Primary: Antigravity `agy --print /usage --output-format json` reports exact 5h + weekly Gemini limits.
  // For non-default profiles, isolate via HOME + ANTIGRAVITY_APP_DATA_DIR so `agy` reads only that profile's credentials.
  if (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.THREE_PACE_GEMINI_USAGE_URL) {
    const agyBin = resolveAntigravityAcpBinary();
    if (agyBin) {
      try {
        if (isNonDefault) {
          ensureMacKeychainSymlinkInProfileDir(profileDir);
        }
        const agyAppDataDir = path.join(profileDir, ".gemini", "antigravity");
        const agyEnv = isNonDefault
          ? {
              ...process.env,
              HOME: profileDir,
              ANTIGRAVITY_APP_DATA_DIR: agyAppDataDir,
              XDG_CONFIG_HOME: path.join(profileDir, ".config"),
              GEMINI_CLI_HOME: profileDir,
            }
          : process.env;
        const { stdout } = await execFileAsync(
          agyBin,
          ["--print", "/usage", "--output-format", "json", "--print-timeout", "5s"],
          { timeout: 5_500, encoding: "utf8", env: agyEnv },
        );
        const parsedAgy = parseAgyUsageCommandJson(stdout);
        if (parsedAgy) {
          if (isNonDefault) {
            const defaultSnap = getCachedLiveQuota("gemini", os.homedir());
            if (isLikelyDuplicateDefaultAgySnapshot(parsedAgy, defaultSnap)) {
              // Isolated profile returned an identical snapshot (same pct + exact reset timestamps)
              // as the default hub daemon — do not duplicate default account quota.
            } else {
              return parsedAgy;
            }
          } else {
            return parsedAgy;
          }
        }
      } catch {
        // Fall through to Gemini OAuth bucket check
      }
    }
  }
  const credsCandidates = isNonDefault
    ? [
        path.join(profileDir, "oauth_creds.json"),
        path.join(profileDir, ".gemini", "oauth_creds.json"),
      ]
    : [
        path.join(profileDir, ".gemini", "oauth_creds.json"),
        path.join(profileDir, "oauth_creds.json"),
      ];
  let accessToken = "";
  let notExpired = false;
  for (const fp of credsCandidates) {
    const creds = readJsonFileSafe(fp);
    if (!creds) continue;
    const tok = typeof creds.access_token === "string" ? creds.access_token.trim() : "";
    const expiry = typeof creds.expiry_date === "number" ? creds.expiry_date : 0;
    if (tok) {
      accessToken = tok;
      notExpired = expiry === 0 || expiry > Date.now() + 10_000;
      break;
    }
  }

  let modelQuotas: Array<{ name: string; leftPct: number; resetsAt?: string | null }> | undefined;
  const customGeminiQuotaUrl = process.env.THREE_PACE_GEMINI_USAGE_URL?.trim();

  if (accessToken && (notExpired || customGeminiQuotaUrl)) {
    const endpoint =
      customGeminiQuotaUrl || "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota";
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          buckets?: Array<{ modelId?: unknown; remainingFraction?: unknown; resetTime?: unknown }>;
        };
        if (Array.isArray(json.buckets) && json.buckets.length > 0) {
          const parsedBuckets: Array<{ name: string; leftPct: number; resetsAt?: string | null }> = [];
          const seen = new Set<string>();
          for (const b of json.buckets) {
            const name = typeof b.modelId === "string" ? b.modelId.trim() : "";
            const frac = typeof b.remainingFraction === "number" ? b.remainingFraction : Number.NaN;
            if (!name || seen.has(name) || !Number.isFinite(frac)) continue;
            seen.add(name);
            parsedBuckets.push({
              name,
              leftPct: clampPct(frac <= 1 ? frac * 100 : frac),
              resetsAt: normalizeResetTimestamp(b.resetTime),
            });
            if (parsedBuckets.length >= 6) break;
          }
          if (parsedBuckets.length > 0) {
            modelQuotas = parsedBuckets;
          }
        }
      }
    } catch {
      // Ignore quota probe errors; never fabricate 5h/7d windows
    }
  }

  if (isNonDefault && !accessToken && !modelQuotas) {
    return null;
  }

  // Never fabricate fake 5h/7d 100% windows when real window data wasn't returned
  return {
    fiveHourAvailable: false,
    fiveHourUsedPct: 0,
    fiveHourLeftPct: null,
    fiveHourResetsAt: null,
    sevenDayAvailable: false,
    weeklyUsedPct: 0,
    sevenDayLeftPct: null,
    sevenDayResetsAt: null,
    planLabel: "Antigravity · Gemini",
    ...(modelQuotas ? { modelQuotas } : {}),
    liveCheckedAt: new Date().toISOString(),
  };
}

function readTextFileSafe(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function formatGrokPlanLabel(rawTier?: string | null, hasOidcPersonal?: boolean): string {
  const clean = (rawTier ?? "").trim().toLowerCase();
  if (clean.includes("heavy")) return "SuperGrok Heavy";
  if (clean.includes("supergrok") || clean.includes("super_grok") || clean.includes("super-grok")) return "SuperGrok";
  if (clean.includes("enterprise")) return "Grok Enterprise";
  if (clean.includes("team") || clean.includes("business")) return "Grok Team";
  if (clean.includes("pro")) return "Grok Pro";
  if (hasOidcPersonal) return "SuperGrok";
  return "Grok Build CLI";
}

export function formatGrokRecent7dUsageNote(recent7dTokens: number): string {
  const safe = Number.isFinite(recent7dTokens) ? Math.max(0, Math.round(recent7dTokens)) : 0;
  if (safe >= 10_000) {
    const wan = safe / 10_000;
    const formatted = wan >= 100 ? Math.round(wan).toString() : wan.toFixed(1).replace(/\.0$/, "");
    return `近 7 日已用 ${formatted}万`;
  }
  if (safe > 0) {
    return `近 7 日已用 ${safe.toLocaleString("en-US")} tokens`;
  }
  return "近 7 日暂无用量";
}

function extractEffectiveTokens(rec: Record<string, unknown>): number {
  const input = typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens) ? rec.inputTokens : 0;
  const output = typeof rec.outputTokens === "number" && Number.isFinite(rec.outputTokens) ? rec.outputTokens : 0;
  if (input > 0 || output > 0) return Math.max(0, input + output);
  const total = typeof rec.totalTokens === "number" && Number.isFinite(rec.totalTokens) ? rec.totalTokens : 0;
  return Math.max(0, total);
}

export function scanGrokRecent7dTokens(profileDir: string, nowMs = Date.now()): number {
  const cutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const sessionsCandidates = [
    path.join(profileDir, ".grok", "sessions"),
    path.join(profileDir, "sessions"),
  ];
  const sessionsRoot = sessionsCandidates.find((dir) => {
    try {
      return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
  if (!sessionsRoot) return 0;

  let totalTokens = 0;
  let workspaceEntries: fs.Dirent[] = [];
  try {
    workspaceEntries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const wsEntry of workspaceEntries) {
    if (!wsEntry.isDirectory()) continue;
    const wsDir = path.join(sessionsRoot, wsEntry.name);
    let sessionEntries: fs.Dirent[] = [];
    try {
      sessionEntries = fs.readdirSync(wsDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const sessEntry of sessionEntries) {
      if (!sessEntry.isDirectory()) continue;
      const usagePath = path.join(wsDir, sessEntry.name, "usage.json");
      let mtimeMs = 0;
      try {
        const st = fs.statSync(usagePath);
        if (!st.isFile()) continue;
        mtimeMs = st.mtimeMs;
        // Skip files clearly untouched for > 8 days
        if (mtimeMs < cutoffMs - 86_400_000) continue;
      } catch {
        continue;
      }

      const data = readJsonFileSafe(usagePath);
      if (!data) continue;

      const updatedAtMs =
        typeof data.updatedAt === "string" && !Number.isNaN(Date.parse(data.updatedAt))
          ? Date.parse(data.updatedAt)
          : mtimeMs;

      if (Array.isArray(data.turns) && data.turns.length > 0) {
        for (const turnRaw of data.turns) {
          if (!turnRaw || typeof turnRaw !== "object") continue;
          const turn = turnRaw as Record<string, unknown>;
          const turnTs =
            typeof turn.endedAt === "string" && !Number.isNaN(Date.parse(turn.endedAt))
              ? Date.parse(turn.endedAt)
              : updatedAtMs;
          if (turnTs >= cutoffMs) {
            totalTokens += extractEffectiveTokens(turn);
          }
        }
      } else if (data.session && typeof data.session === "object" && updatedAtMs >= cutoffMs) {
        totalTokens += extractEffectiveTokens(data.session as Record<string, unknown>);
      }
    }
  }

  return Math.max(0, Math.round(totalTokens));
}

async function scanGrokRecent7dTokensAsync(profileDir: string, nowMs = Date.now()): Promise<number> {
  const cutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const sessionsCandidates = [
    path.join(profileDir, ".grok", "sessions"),
    path.join(profileDir, "sessions"),
  ];
  let sessionsRoot: string | undefined;
  for (const dir of sessionsCandidates) {
    try {
      const st = await fs.promises.stat(dir);
      if (st.isDirectory()) {
        sessionsRoot = dir;
        break;
      }
    } catch {
      // ignore
    }
  }
  if (!sessionsRoot) return 0;

  let workspaceEntries: fs.Dirent[] = [];
  try {
    workspaceEntries = await fs.promises.readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return 0;
  }

  let totalTokens = 0;
  let scanned = 0;
  for (const wsEntry of workspaceEntries) {
    if (!wsEntry.isDirectory()) continue;
    const wsDir = path.join(sessionsRoot, wsEntry.name);
    let sessionEntries: fs.Dirent[] = [];
    try {
      sessionEntries = await fs.promises.readdir(wsDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const sessEntry of sessionEntries) {
      if (!sessEntry.isDirectory()) continue;
      const usagePath = path.join(wsDir, sessEntry.name, "usage.json");
      let mtimeMs = 0;
      try {
        const st = await fs.promises.stat(usagePath);
        if (!st.isFile()) continue;
        mtimeMs = st.mtimeMs;
        // Skip files clearly untouched for > 8 days
        if (mtimeMs < cutoffMs - 86_400_000) continue;
      } catch {
        continue;
      }

      let data: Record<string, unknown> | null = null;
      try {
        const raw = await fs.promises.readFile(usagePath, "utf8");
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>;
        }
      } catch {
        data = null;
      }
      if (!data) continue;

      const updatedAtMs =
        typeof data.updatedAt === "string" && !Number.isNaN(Date.parse(data.updatedAt))
          ? Date.parse(data.updatedAt)
          : mtimeMs;

      if (Array.isArray(data.turns) && data.turns.length > 0) {
        for (const turnRaw of data.turns) {
          if (!turnRaw || typeof turnRaw !== "object") continue;
          const turn = turnRaw as Record<string, unknown>;
          const turnTs =
            typeof turn.endedAt === "string" && !Number.isNaN(Date.parse(turn.endedAt))
              ? Date.parse(turn.endedAt)
              : updatedAtMs;
          if (turnTs >= cutoffMs) {
            totalTokens += extractEffectiveTokens(turn);
          }
        }
      } else if (data.session && typeof data.session === "object" && updatedAtMs >= cutoffMs) {
        totalTokens += extractEffectiveTokens(data.session as Record<string, unknown>);
      }

      scanned += 1;
      if (scanned % 20 === 0) {
        await new Promise<void>((r) => setImmediate(r));
      }
    }
  }

  return Math.max(0, Math.round(totalTokens));
}

export function parseGrokLocalAuthAndConfig(
  authData: Record<string, unknown> | null,
  configToml: string | null,
  settingsCacheData?: Record<string, unknown> | null,
  recent7dTokens?: number | null,
): LiveProviderQuotaSnapshot | null {
  let authenticated = false;
  let detectedTier: string | null = null;
  let hasOidcPersonal = false;
  let subscriptionActiveUntil: string | null = null;
  let fiveHourAvailable = false;
  let fiveHourUsedPct = 0;
  let fiveHourLeftPct: number | null = null;
  let fiveHourResetsAt: string | null = null;
  let sevenDayAvailable = false;
  let weeklyUsedPct = 0;
  let sevenDayLeftPct: number | null = null;
  let sevenDayResetsAt: string | null = null;

  const inspectRecord = (rec: Record<string, unknown>) => {
    const hasSecret =
      (typeof rec.key === "string" && rec.key.trim().length > 0) ||
      (typeof rec.access_token === "string" && rec.access_token.trim().length > 0) ||
      (typeof rec.refresh_token === "string" && rec.refresh_token.trim().length > 0) ||
      (typeof rec.api_key === "string" && rec.api_key.trim().length > 0) ||
      (typeof rec.user_id === "string" && rec.user_id.trim().length > 0) ||
      (typeof rec.email === "string" && rec.email.trim().length > 0);
    if (hasSecret) authenticated = true;

    const tierCandidate =
      rec.subscription_tier ?? rec.plan_type ?? rec.plan ?? rec.tier ?? rec.subscription ?? null;
    if (!detectedTier && typeof tierCandidate === "string" && tierCandidate.trim()) {
      detectedTier = tierCandidate.trim();
    }
    if (
      typeof rec.coding_data_team === "string" &&
      rec.coding_data_team.trim().toLowerCase() === "personal" &&
      typeof rec.oidc_issuer === "string" &&
      rec.oidc_issuer.includes("x.ai")
    ) {
      hasOidcPersonal = true;
    }

    const untilCandidate =
      rec.subscription_active_until ?? rec.active_until ?? rec.renewal_at ?? rec.current_period_end ?? null;
    if (!subscriptionActiveUntil && untilCandidate) {
      subscriptionActiveUntil = normalizeResetTimestamp(untilCandidate);
    }

    const readQuotaWindow = (win: unknown, slot: "5h" | "7d") => {
      if (!win || typeof win !== "object") return;
      const w = win as Record<string, unknown>;
      const rawUsed =
        typeof w.used_percent === "number"
          ? w.used_percent
          : typeof w.utilization === "number"
            ? w.utilization <= 1 && w.utilization > 0 && !Number.isInteger(w.utilization)
              ? w.utilization * 100
              : w.utilization
            : typeof w.remaining_percent === "number"
              ? 100 - w.remaining_percent
              : null;
      if (rawUsed === null || !Number.isFinite(rawUsed)) return;
      const used = clampPct(rawUsed);
      const left = clampPct(100 - used);
      const reset = normalizeResetTimestamp(w.reset_at ?? w.resets_at, w.reset_after_seconds);
      if (slot === "5h") {
        fiveHourAvailable = true;
        fiveHourUsedPct = used;
        fiveHourLeftPct = left;
        fiveHourResetsAt = reset;
      } else {
        sevenDayAvailable = true;
        weeklyUsedPct = used;
        sevenDayLeftPct = left;
        sevenDayResetsAt = reset;
      }
    };
    readQuotaWindow(rec.five_hour ?? rec.primary_window, "5h");
    readQuotaWindow(rec.seven_day ?? rec.secondary_window, "7d");
  };

  if (authData) {
    inspectRecord(authData);
    for (const val of Object.values(authData)) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        inspectRecord(val as Record<string, unknown>);
      }
    }
  }

  if (settingsCacheData) {
    let parsedPayload: Record<string, unknown> | null = null;
    if (typeof settingsCacheData.payload === "string" && settingsCacheData.payload.trim().startsWith("{")) {
      try {
        parsedPayload = JSON.parse(settingsCacheData.payload) as Record<string, unknown>;
      } catch {
        parsedPayload = null;
      }
    }
    const target = parsedPayload ?? settingsCacheData;
    const settingsObj =
      target.settings && typeof target.settings === "object"
        ? (target.settings as Record<string, unknown>)
        : target;
    const tierCandidate =
      settingsObj.subscription_tier ?? settingsObj.plan ?? settingsObj.tier ?? target.subscription_tier ?? null;
    if (!detectedTier && typeof tierCandidate === "string" && tierCandidate.trim()) {
      detectedTier = tierCandidate.trim();
    }
    const quotaObj =
      settingsObj.quota && typeof settingsObj.quota === "object"
        ? (settingsObj.quota as Record<string, unknown>)
        : null;
    if (quotaObj) {
      inspectRecord(quotaObj);
    }
  }

  let hasConfig = false;
  if (configToml && configToml.trim().length > 0) {
    hasConfig = true;
    const tierMatch = configToml.match(/^\s*(?:plan|tier|subscription_tier|subscription)\s*=\s*["']([^"'\n]+)["']/im);
    if (!detectedTier && tierMatch?.[1]?.trim()) {
      detectedTier = tierMatch[1].trim();
    }
  }

  const hasUsageTokens = typeof recent7dTokens === "number" && Number.isFinite(recent7dTokens) && recent7dTokens > 0;
  if (!authenticated && !hasConfig && !fiveHourAvailable && !sevenDayAvailable && !hasUsageTokens) {
    return null;
  }

  const inferredRenewalDay = inferRenewalDayFromIso(subscriptionActiveUntil);
  const planName =
    authenticated || hasUsageTokens
      ? formatGrokPlanLabel(detectedTier, hasOidcPersonal || (!detectedTier && (authenticated || hasUsageTokens)))
      : "Grok Build CLI";
  const normalizedRecent7dTokens =
    typeof recent7dTokens === "number" && Number.isFinite(recent7dTokens)
      ? Math.max(0, Math.round(recent7dTokens))
      : null;
  const usageSuffix =
    normalizedRecent7dTokens !== null && normalizedRecent7dTokens > 0
      ? formatGrokRecent7dUsageNote(normalizedRecent7dTokens)
      : null;
  const usageNote = usageSuffix ? `${planName} · ${usageSuffix}` : null;
  const planLabel = usageNote ?? planName;

  return {
    fiveHourAvailable,
    fiveHourUsedPct,
    fiveHourLeftPct,
    fiveHourResetsAt,
    sevenDayAvailable,
    weeklyUsedPct,
    sevenDayLeftPct,
    sevenDayResetsAt,
    planLabel,
    planName,
    ...(usageNote ? { usageNote } : {}),
    ...(normalizedRecent7dTokens !== null ? { recent7dTokens: normalizedRecent7dTokens } : {}),
    ...(subscriptionActiveUntil ? { subscriptionActiveUntil } : {}),
    ...(inferredRenewalDay !== null ? { inferredRenewalDay } : {}),
    liveCheckedAt: new Date().toISOString(),
  };
}

export async function fetchGrokLiveQuota(profileDir: string): Promise<LiveProviderQuotaSnapshot | null> {
  const authCandidates = [
    path.join(profileDir, ".grok", "auth.json"),
    path.join(profileDir, "auth.json"),
  ];
  const cfgCandidates = [
    path.join(profileDir, ".grok", "config.toml"),
    path.join(profileDir, "config.toml"),
  ];
  const settingsCandidates = [
    path.join(profileDir, ".grok", "settings_cache.json"),
    path.join(profileDir, "settings_cache.json"),
  ];

  let authData: Record<string, unknown> | null = null;
  for (const fp of authCandidates) {
    authData = readJsonFileSafe(fp);
    if (authData) break;
  }
  let configToml: string | null = null;
  for (const fp of cfgCandidates) {
    configToml = readTextFileSafe(fp);
    if (configToml !== null) break;
  }
  let settingsCacheData: Record<string, unknown> | null = null;
  for (const fp of settingsCandidates) {
    settingsCacheData = readJsonFileSafe(fp);
    if (settingsCacheData) break;
  }

  const recent7dTokens = await scanGrokRecent7dTokensAsync(profileDir);
  return parseGrokLocalAuthAndConfig(authData, configToml, settingsCacheData, recent7dTokens);
}

export async function refreshLiveEngineQuotas(
  dataDir: string,
  opts?: { force?: boolean },
): Promise<void> {
  if (process.env.THREE_PACE_TEST_MODE === "1" && process.env.THREE_PACE_QUOTA_LIVE_TEST !== "1") {
    return;
  }
  hydrateLiveQuotaCache(dataDir);

  const now = Date.now();
  const homeDir = os.homedir();
  const targets: Array<{
    family: Exclude<QuotaFamily, "openai">;
    profileDir: string;
    isDefault: boolean;
  }> = [
    { family: "codex", profileDir: homeDir, isDefault: true },
    { family: "claude", profileDir: homeDir, isDefault: true },
    { family: "gemini", profileDir: homeDir, isDefault: true },
    { family: "grok", profileDir: homeDir, isDefault: true },
  ];

  // Also check custom isolated profiles from engine-accounts.json
  try {
    const accPath = path.join(dataDir, "engine-accounts.json");
    if (fs.existsSync(accPath)) {
      const parsed = JSON.parse(fs.readFileSync(accPath, "utf8")) as {
        accounts?: Array<{ engine?: AiEngineId; profileDir?: string; isDefault?: boolean }>;
      };
      for (const acc of parsed.accounts ?? []) {
        if (!acc?.engine || !acc.profileDir || acc.isDefault) continue;
        const family = canonicalQuotaFamily(acc.engine);
        if (family === "openai") continue;
        targets.push({ family, profileDir: acc.profileDir, isDefault: false });
      }
    }
  } catch {
    // ignore
  }

  const tasks = targets
    .filter((t) => {
      if (opts?.force === true) return true;
      const key = makeCacheKey(t.family, t.profileDir);
      const cached = liveQuotaCache.get(key);
      return !cached || cached.expiresAt <= now;
    })
    .map(async (t) => {
      const key = makeCacheKey(t.family, t.profileDir);
      let snapshot: LiveProviderQuotaSnapshot | null = null;
      if (t.family === "codex") {
        snapshot = await fetchCodexLiveQuota(t.profileDir);
      } else if (t.family === "claude") {
        snapshot = await fetchClaudeLiveQuota(t.profileDir, t.isDefault);
      } else if (t.family === "gemini") {
        snapshot = await fetchAntigravityGeminiLiveQuota(t.profileDir, t.isDefault);
      } else if (t.family === "grok") {
        snapshot = await fetchGrokLiveQuota(t.profileDir);
      }
      const prevSnap = liveQuotaCache.get(key)?.snapshot ?? null;
      const mergedSnap =
        snapshot && prevSnap && hasValidQuotaSnapshot(prevSnap) && !hasValidQuotaSnapshot(snapshot)
          ? {
              ...prevSnap,
              planLabel: snapshot.planLabel ?? prevSnap.planLabel,
              planName: snapshot.planName ?? prevSnap.planName ?? null,
              usageNote: snapshot.usageNote ?? prevSnap.usageNote ?? null,
              recent7dTokens: snapshot.recent7dTokens ?? prevSnap.recent7dTokens ?? null,
              subscriptionActiveUntil: snapshot.subscriptionActiveUntil ?? prevSnap.subscriptionActiveUntil ?? null,
              inferredRenewalDay: snapshot.inferredRenewalDay ?? prevSnap.inferredRenewalDay ?? null,
              liveCheckedAt: snapshot.liveCheckedAt,
            }
          : (snapshot ?? prevSnap);
      const ttlMs = snapshot !== null ? QUOTA_CACHE_TTL_MS : QUOTA_FAILURE_COOLDOWN_MS;
      liveQuotaCache.set(key, {
        expiresAt: Date.now() + ttlMs,
        snapshot: mergedSnap,
      });
    });

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
    persistLiveQuotaCache(dataDir);
  }
}
