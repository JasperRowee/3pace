import type {
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  RoutineItem,
} from "@3pace/shared";
import type { MobilePlanItem, MobilePlanPriority, MobilePlanRepeatRule } from "../../api.ts";

export type PlansSubTab = "plans" | "routines";

export interface MobilePlanDraft {
  id?: string;
  title: string;
  note: string;
  dueAt: number | null;
  remindBeforeMin: number | null;
  repeatRule: MobilePlanRepeatRule;
  priority: MobilePlanPriority;
  linkedBotId: string;
}

export interface QuotaResetCardRow {
  id: string;
  accountId: string;
  engine: AiEngineId;
  accountName: string;
  email?: string | null;
  engineTag: string;
  available: boolean;
  planLabel: string | null;
  fiveHourLeft: number | null;
  fiveHourResetsAt: string | number | null;
  sevenDayLeft: number | null;
  sevenDayResetsAt: string | number | null;
  modelQuotas: Array<{ name: string; leftPct: number; resetsAt?: string | null }>;
  tokensToday: number;
  resetLabel: string | null;
  isLow: boolean;
  renewalDay: number | null;
  renewalDaySource?: "auto" | "custom" | null;
  monthlyCostUsd: number | null;
  currency: string | null;
  billingCycle: "monthly" | "yearly" | "payg" | null;
  costSource?: "custom" | "plan" | null;
}

export interface CalendarQuotaMarker {
  dateKey: string;
  kind: "renewal" | "reset";
  isPast?: boolean;
  amountUsd?: number | null;
  shortStatus?: string;
  label: string;
  accountName: string;
  engineTag: string;
  accountId?: string;
}

export interface QuotaMilestone {
  id: string;
  dateKey: string;
  timestamp: number;
  timeLabel: string;
  engineTag: string;
  accountName: string;
  windowLabel: string;
  leftPct: number | null;
  countdown: string;
}

export interface MonthCalendarWeek {
  weekNumber: number;
  weekKey: string;
  days: Date[];
}

export const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

export const PRIORITY_META: Record<
  MobilePlanPriority,
  { label: string; shortLabel: string; dotColor: string; textColor: string }
> = {
  high: { label: "高优先", shortLabel: "高", dotColor: "#DC2626", textColor: "#DC2626" },
  normal: { label: "普通", shortLabel: "普通", dotColor: "var(--m-ink-3)", textColor: "var(--m-ink-3)" },
  low: { label: "低优先", shortLabel: "低", dotColor: "var(--m-ink-muted)", textColor: "var(--m-ink-muted)" },
};

export const REPEAT_LABEL: Record<MobilePlanRepeatRule, string> = {
  none: "不重复",
  daily: "每天重置",
  weekdays: "工作日重置",
  weekly: "每周重置",
};

export const REMIND_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: "不提醒" },
  { value: 0, label: "准时" },
  { value: 5, label: "提前 5 分钟" },
  { value: 15, label: "提前 15 分钟" },
  { value: 30, label: "提前 30 分钟" },
  { value: 60, label: "提前 1 小时" },
];

export const ROUTINE_STATUS: Record<string, { label: string; color: string }> = {
  ok: { label: "上次成功", color: "#16A34A" },
  blocked_auth: { label: "上次卡在授权", color: "#D97706" },
  failed: { label: "上次失败", color: "#DC2626" },
};

export function formatRemindBefore(min?: number | null): string | null {
  if (min === null || min === undefined) return null;
  if (min === 0) return "准时提醒";
  if (min < 60) return `提前 ${min} 分钟提醒`;
  if (min % 60 === 0) return `提前 ${min / 60} 小时提醒`;
  return `提前 ${min} 分钟提醒`;
}

// ── Date Helpers ─────────────────────────────────────────────────────────────

export function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function fromDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, delta: number): Date {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  next.setDate(next.getDate() + delta);
  return next;
}

export function startOfWeekMonday(d: Date): Date {
  const base = startOfDay(d);
  const dow = base.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  return addDays(base, diff);
}

export function getWeekDays(anchor: Date): Date[] {
  const mon = startOfWeekMonday(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}

export function getIsoWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

export function getMonthCalendarWeeks(year: number, monthIndex: number): MonthCalendarWeek[] {
  const firstOfMonth = new Date(year, monthIndex, 1);
  const lastOfMonth = new Date(year, monthIndex + 1, 0);
  const start = startOfWeekMonday(firstOfMonth);
  const weeks: MonthCalendarWeek[] = [];
  let cursor = start;
  while (cursor <= lastOfMonth || weeks.length < 5) {
    const days = Array.from({ length: 7 }, (_, i) => addDays(cursor, i));
    weeks.push({
      weekNumber: getIsoWeekNumber(days[0]!),
      weekKey: toDateKey(days[0]!),
      days,
    });
    cursor = addDays(cursor, 7);
    if (weeks.length >= 6) break;
  }
  return weeks;
}

export function formatTimeHHMM(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatDueAt(ts: number, nowMs: number): { label: string; overdue: boolean; timeOnly: string } {
  const d = new Date(ts);
  const now = new Date(nowMs);
  const sameDay = toDateKey(d) === toDateKey(now);
  const isTomorrow = toDateKey(d) === toDateKey(addDays(now, 1));
  const hhmm = formatTimeHHMM(ts);
  if (sameDay) return { label: `今天 ${hhmm}`, overdue: ts < nowMs, timeOnly: hhmm };
  if (isTomorrow) return { label: `明天 ${hhmm}`, overdue: false, timeOnly: hhmm };
  const md = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  return { label: `${md} ${hhmm}`, overdue: ts < nowMs, timeOnly: hhmm };
}

export function doesPlanMatchDate(plan: MobilePlanItem, dateKey: string): boolean {
  if (!plan.dueAt) return false;
  const dueKey = toDateKey(new Date(plan.dueAt));
  if (dueKey === dateKey) return true;
  if (plan.repeatRule && plan.repeatRule !== "none" && dateKey > dueKey) {
    const target = fromDateKey(dateKey);
    const dow = target.getDay();
    if (plan.repeatRule === "daily") return true;
    if (plan.repeatRule === "weekdays") return dow >= 1 && dow <= 5;
    if (plan.repeatRule === "weekly") {
      return dow === new Date(plan.dueAt).getDay();
    }
  }
  return false;
}

// ── Cron Parser for Routine Calendar Projection ──────────────────────────────

function matchCronField(expr: string, value: number, min: number, max: number, normalizeDow = false): boolean {
  const trimmed = expr.trim();
  if (!trimmed || trimmed === "*") return true;

  const parts = trimmed.split(",");
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) continue;

    let rangeStr = part;
    let step = 1;
    if (part.includes("/")) {
      const [lhs, rhs] = part.split("/");
      rangeStr = lhs || "*";
      const parsedStep = Number(rhs);
      if (!Number.isFinite(parsedStep) || parsedStep <= 0) continue;
      step = parsedStep;
    }

    if (rangeStr === "*") {
      if ((value - min) % step === 0) return true;
      continue;
    }

    if (rangeStr.includes("-")) {
      const [startStr, endStr] = rangeStr.split("-");
      let start = Number(startStr);
      let end = Number(endStr);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (normalizeDow) {
        if (start === 7) start = 0;
        if (end === 7) end = 0;
      }
      if (start <= end) {
        if (value >= start && value <= end && (value - start) % step === 0) return true;
      } else {
        if ((value >= start && value <= max) || (value >= min && value <= end)) return true;
      }
      continue;
    }

    let exact = Number(rangeStr);
    if (!Number.isFinite(exact)) continue;
    if (normalizeDow && exact === 7) exact = 0;
    if (value === exact) return true;
  }

  return false;
}

export function doesRoutineRunOnDate(routine: RoutineItem, date: Date): boolean {
  const fields = routine.cronExpr.trim().split(/\s+/);
  if (fields.length < 5) {
    const lbl = routine.scheduleLabel;
    const dow = date.getDay();
    if (lbl.includes("工作日")) return dow >= 1 && dow <= 5;
    if (lbl.includes("每天") || lbl.includes("每日")) return true;
    return false;
  }
  const [, , domExpr, monthExpr, dowExpr] = fields;
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay();

  const monthOk = matchCronField(monthExpr!, month, 1, 12);
  if (!monthOk) return false;

  const domWild = domExpr === "*" || domExpr === "?";
  const dowWild = dowExpr === "*" || dowExpr === "?";
  const domOk = matchCronField(domExpr!, dom, 1, 31);
  const dowOk = matchCronField(dowExpr!, dow, 0, 6, true);

  if (!domWild && !dowWild) return domOk || dowOk;
  return domOk && dowOk;
}

export function getRoutineTimeLabel(routine: RoutineItem): string {
  const fields = routine.cronExpr.trim().split(/\s+/);
  if (fields.length >= 2) {
    const min = fields[0]!;
    const hour = fields[1]!;
    if (/^\d+$/.test(min) && /^\d+$/.test(hour)) {
      return `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
    }
    if (hour.startsWith("*/")) return `每${hour.slice(2)}h`;
    if (min.startsWith("*/")) return `每${min.slice(2)}m`;
  }
  const match = routine.scheduleLabel.match(/\d{1,2}:\d{2}/);
  return match ? match[0] : routine.scheduleLabel;
}

// ── Quota Helpers ────────────────────────────────────────────────────────────

const ENGINE_DISPLAY_ORDER: ReadonlyArray<AiEngineId> = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "grok",
  "antigravity-acp",
];

const PAYG_API_ENGINES = new Set<string>([
  "openai",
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

export function isSubscriptionEngine(engine: string, billingCycle?: string | null): boolean {
  if (billingCycle === "payg") return false;
  if (PAYG_API_ENGINES.has(engine.toLowerCase())) return false;
  return true;
}

const CURRENCY_SYMBOL_MAP: Record<string, string> = {
  USD: "$",
  CNY: "¥",
  HKD: "HK$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  SGD: "S$",
};

export function getCurrencySymbol(currency?: string | null): string {
  const code = (currency || "USD").trim().toUpperCase();
  return CURRENCY_SYMBOL_MAP[code] ?? "$";
}

export function formatCurrencyAmount(amount: number, currency?: string | null): string {
  const sym = getCurrencySymbol(currency);
  if (!Number.isFinite(amount) || amount <= 0) return `${sym}0`;
  return amount % 1 === 0 ? `${sym}${amount.toFixed(0)}` : `${sym}${amount.toFixed(2)}`;
}

export function formatMultiCurrencyTotals(rows: QuotaResetCardRow[]): string {
  const byCurrency = new Map<string, number>();
  for (const row of rows) {
    const cost = getEffectiveMonthlyUsd(row);
    if (cost <= 0) continue;
    const code = (row.currency || "USD").trim().toUpperCase();
    byCurrency.set(code, (byCurrency.get(code) ?? 0) + cost);
  }
  if (byCurrency.size === 0) return "$0";
  return Array.from(byCurrency.entries())
    .map(([code, sum]) => formatCurrencyAmount(sum, code))
    .join(" + ");
}

export function formatUsd(amount: number, currency?: string | null): string {
  return formatCurrencyAmount(amount, currency ?? "USD");
}

export function getEffectiveMonthlyUsd(row: QuotaResetCardRow): number {
  if (typeof row.monthlyCostUsd !== "number" || !Number.isFinite(row.monthlyCostUsd) || row.monthlyCostUsd <= 0) {
    return 0;
  }
  return row.monthlyCostUsd;
}

function isGeminiEngine(engine: AiEngineId): boolean {
  return engine === "antigravity" || engine === "antigravity-acp" || engine === "gemini";
}

function normalizeQuotaAccountName(
  engine: AiEngineId,
  rawName: string,
  isDefault?: boolean,
): string {
  const trimmed = rawName.trim();
  const lower = trimmed.toLowerCase();
  if (isGeminiEngine(engine)) {
    if (
      !trimmed ||
      lower === "gemini" ||
      lower === "gemini cli" ||
      lower === "antigravity" ||
      lower === "antigravity acp" ||
      lower === "antigravity-acp" ||
      lower.includes("gemini 默认") ||
      lower.includes("antigravity 默认") ||
      trimmed === "默认本机账号" ||
      (isDefault && trimmed.includes("默认"))
    ) {
      return "Gemini";
    }
  }
  if (engine === "codex" || engine === "openai") {
    if (
      !trimmed ||
      lower === "codex" ||
      lower === "openai" ||
      lower === "chatgpt" ||
      lower === "chatgpt (openai)" ||
      lower === "codex cli" ||
      lower.includes("codex 默认") ||
      trimmed === "默认本机账号" ||
      (isDefault && trimmed.includes("默认"))
    ) {
      return "ChatGPT";
    }
  }
  if (engine === "claude") {
    if (
      !trimmed ||
      lower === "claude" ||
      lower === "claude code" ||
      lower.includes("claude 默认") ||
      trimmed === "默认本机账号" ||
      (isDefault && trimmed.includes("默认"))
    ) {
      return "Claude";
    }
  }
  if (engine === "grok") {
    if (
      !trimmed ||
      lower === "grok" ||
      lower === "grok (xai)" ||
      lower === "xai" ||
      lower.includes("grok 默认") ||
      trimmed === "默认本机账号" ||
      (isDefault && trimmed.includes("默认"))
    ) {
      return "Grok";
    }
    return trimmed.replace(/\s*\(xAI\)\s*$/i, "").trim() || "Grok";
  }
  return trimmed;
}

function getEngineTag(engine: AiEngineId): string {
  switch (engine) {
    case "claude":
      return "Claude";
    case "codex":
    case "openai":
      return "ChatGPT";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "Gemini";
    case "grok":
      return "Grok";
    case "deepseek":
      return "DeepSeek";
    case "kimi":
      return "Kimi";
    case "qwen":
      return "Qwen";
    case "glm":
      return "GLM";
    case "minimax":
      return "MiniMax";
    case "muse":
      return "Muse";
    case "step":
      return "StepFun";
    case "hunyuan":
      return "混元";
    case "doubao":
      return "豆包";
    default:
      return String(engine);
  }
}

export function clampPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function hasLiveQuotaWindow(q: EngineQuotaReading | undefined): boolean {
  if (!q) return false;
  return Boolean(q.fiveHourAvailable || q.sevenDayAvailable || (q.modelQuotas && q.modelQuotas.length > 0));
}

export function parseResetTimestamp(raw?: string | number | null): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{10,13}$/.test(trimmed)) {
    const num = Number(trimmed);
    return trimmed.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatResetDisplay(
  raw: string | number | null | undefined,
  nowMs: number,
  compact = false,
): { countdown: string; exact: string; timestamp: number | null } | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const ts = parseResetTimestamp(raw);
  if (!ts) {
    return { countdown: String(raw), exact: "", timestamp: null };
  }

  const diffMs = ts - nowMs;
  let countdown: string;
  if (diffMs <= 0) {
    countdown = "即将重置";
  } else {
    const totalMinutes = Math.floor(diffMs / 60_000);
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;
    if (compact) {
      if (days > 0) countdown = hours > 0 ? `${days}d${hours}h` : `${days}d`;
      else if (hours > 0) countdown = minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
      else if (minutes > 0) countdown = `${minutes}m`;
      else countdown = "<1m";
    } else {
      if (days > 0) countdown = hours > 0 ? `${days}天 ${hours}小时后` : `${days}天后`;
      else if (hours > 0) countdown = minutes > 0 ? `${hours}小时 ${minutes}分后` : `${hours}小时后`;
      else if (minutes > 0) countdown = `${minutes}分钟后`;
      else countdown = "1分钟内";
    }
  }

  const d = new Date(ts);
  const now = new Date(nowMs);
  const sameDay = toDateKey(d) === toDateKey(now);
  const isTomorrow = toDateKey(d) === toDateKey(addDays(now, 1));
  const hhmm = formatTimeHHMM(ts);
  const exact = sameDay
    ? `今天 ${hhmm}`
    : isTomorrow
      ? `明天 ${hhmm}`
      : `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${hhmm}`;

  return { countdown, exact, timestamp: ts };
}

type QuotaReadingWithAliases = EngineQuotaReading & {
  resetAt?: string | number | null;
  sevenDayResetAt?: string | number | null;
  windows?: Array<{
    label?: string;
    name?: string;
    window?: string;
    leftPct?: number | null;
    usedPct?: number | null;
    resetAt?: string | number | null;
    resetsAt?: string | number | null;
  }>;
};

export function buildConnectedQuotaCards(engines: EngineAccountStatus[]): QuotaResetCardRow[] {
  const rows: QuotaResetCardRow[] = [];
  const byEngine = new Map<AiEngineId, EngineAccountStatus>();
  for (const eng of engines) {
    byEngine.set(eng.engine, eng);
  }

  const antigravityEng = byEngine.get("antigravity");
  const hasAntigravityConnected = Boolean(
    antigravityEng &&
      (antigravityEng.available ||
        antigravityEng.apiKeyConfigured ||
        hasLiveQuotaWindow(antigravityEng.quota) ||
        antigravityEng.accounts?.some((a) => a.authenticated || a.apiKeyConfigured || hasLiveQuotaWindow(a.quota))),
  );
  let hasUnifiedGeminiDefault = false;

  const orderedEngines: EngineAccountStatus[] = [];
  const seen = new Set<string>();
  for (const engId of ENGINE_DISPLAY_ORDER) {
    const found = byEngine.get(engId);
    if (found) {
      orderedEngines.push(found);
      seen.add(found.engine);
    }
  }
  for (const eng of engines) {
    if (!seen.has(eng.engine)) {
      orderedEngines.push(eng);
      seen.add(eng.engine);
    }
  }

  for (const eng of orderedEngines) {
    if (!isSubscriptionEngine(eng.engine)) continue;
    if (hasAntigravityConnected && eng.engine === "antigravity-acp") continue;

    const rawAccounts: EngineAccountProfile[] =
      eng.accounts && eng.accounts.length > 0
        ? eng.accounts
        : eng.available || eng.apiKeyConfigured || hasLiveQuotaWindow(eng.quota)
          ? [
              {
                id: `default_${eng.engine}`,
                engine: eng.engine,
                label: eng.accountName || eng.label || eng.engine,
                profileDir: "",
                apiKeyConfigured: eng.apiKeyConfigured,
                isDefault: true,
                active: true,
                authenticated: eng.available,
                quota: eng.quota,
                createdAt: 0,
              },
            ]
          : [];

    for (const acc of rawAccounts) {
      if (!isSubscriptionEngine(eng.engine, acc.billingCycle)) continue;
      const q = (acc.quota ?? (acc.isDefault ? eng.quota : undefined)) as QuotaReadingWithAliases | undefined;
      const isConnected = Boolean(
        acc.authenticated || acc.apiKeyConfigured || (acc.isDefault && eng.available) || hasLiveQuotaWindow(q),
      );
      if (!isConnected) continue;

      if (isGeminiEngine(eng.engine) && acc.isDefault) {
        const isCustomApiKey = Boolean(acc.apiKeyConfigured || eng.apiKeyConfigured);
        if (!isCustomApiKey && hasUnifiedGeminiDefault) {
          continue;
        }
        if (!isCustomApiKey) {
          hasUnifiedGeminiDefault = true;
        }
      }

      const engineTag = getEngineTag(eng.engine);
      const rawName = (acc.label || (acc.isDefault ? eng.accountName : undefined) || eng.label || eng.engine).trim();
      const accountName = normalizeQuotaAccountName(eng.engine, rawName, acc.isDefault);

      let fiveHourLeft = q?.fiveHourAvailable ? clampPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct) : null;
      let sevenDayLeft = q?.sevenDayAvailable ? clampPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct) : null;
      let fiveHourResetsAt: string | number | null = q?.fiveHourResetsAt ?? q?.resetAt ?? null;
      let sevenDayResetsAt: string | number | null = q?.sevenDayResetsAt ?? q?.sevenDayResetAt ?? null;

      if (Array.isArray(q?.windows)) {
        for (const win of q.windows) {
          const key = `${win.label ?? ""} ${win.name ?? ""} ${win.window ?? ""}`.toLowerCase();
          const resetVal = win.resetAt ?? win.resetsAt ?? null;
          const pct =
            typeof win.leftPct === "number"
              ? clampPct(win.leftPct)
              : typeof win.usedPct === "number"
                ? clampPct(100 - win.usedPct)
                : null;
          if (key.includes("5h") || key.includes("5小时")) {
            if (fiveHourLeft === null && pct !== null) fiveHourLeft = pct;
            if (!fiveHourResetsAt && resetVal) fiveHourResetsAt = resetVal;
          } else if (key.includes("7d") || key.includes("7天") || key.includes("week")) {
            if (sevenDayLeft === null && pct !== null) sevenDayLeft = pct;
            if (!sevenDayResetsAt && resetVal) sevenDayResetsAt = resetVal;
          }
        }
      }

      const modelQuotas = q?.modelQuotas ?? [];

      const isLow =
        (fiveHourLeft !== null && fiveHourLeft < 20) ||
        (sevenDayLeft !== null && sevenDayLeft < 20) ||
        modelQuotas.some((m) => m.leftPct < 20) ||
        q?.status === "warning" ||
        q?.status === "rerouted";

      rows.push({
        id: `${eng.engine}:${acc.id}`,
        accountId: acc.id,
        engine: eng.engine,
        accountName,
        email: acc.email ?? null,
        engineTag,
        available: isConnected,
        planLabel:
          q?.planLabel ??
          (eng.engine === "antigravity" || eng.engine === "antigravity-acp" ? "Antigravity" : null),
        fiveHourLeft,
        fiveHourResetsAt,
        sevenDayLeft,
        sevenDayResetsAt,
        modelQuotas,
        tokensToday: q?.tokensToday ?? 0,
        resetLabel: q?.resetLabel ?? null,
        isLow,
        renewalDay:
          typeof acc.renewalDay === "number" && Number.isFinite(acc.renewalDay) && acc.renewalDay >= 1 && acc.renewalDay <= 31
            ? Math.round(acc.renewalDay)
            : null,
        renewalDaySource: acc.renewalDaySource ?? null,
        monthlyCostUsd:
          typeof acc.monthlyCostUsd === "number" && Number.isFinite(acc.monthlyCostUsd) && acc.monthlyCostUsd >= 0
            ? acc.monthlyCostUsd
            : null,
        currency: acc.currency ?? "USD",
        billingCycle: acc.billingCycle ?? null,
        costSource: acc.costSource ?? null,
      });
    }
  }

  return rows;
}

export function extractQuotaMilestones(quotaCards: QuotaResetCardRow[], nowMs: number): QuotaMilestone[] {
  const milestones: QuotaMilestone[] = [];
  for (const row of quotaCards) {
    // Only surface 7-day cycle resets (omit noisy 5-hour rolling window resets)
    const sevenTs = parseResetTimestamp(row.sevenDayResetsAt);
    if (sevenTs) {
      const disp = formatResetDisplay(sevenTs, nowMs, true);
      milestones.push({
        id: `${row.id}:7d`,
        dateKey: toDateKey(new Date(sevenTs)),
        timestamp: sevenTs,
        timeLabel: formatTimeHHMM(sevenTs),
        engineTag: row.engineTag,
        accountName: row.accountName,
        windowLabel: "7天额度恢复",
        leftPct: row.sevenDayLeft,
        countdown: disp?.countdown ?? "",
      });
    }

    // For Gemini / per-model quotas, collapse to at most ONE unified milestone per account
    if (!sevenTs && row.modelQuotas.length > 0) {
      const geminiQuotas =
        row.engineTag === "Gemini"
          ? row.modelQuotas.filter((mq) => mq.name.toLowerCase().includes("gemini"))
          : row.modelQuotas;
      const pool = geminiQuotas.length > 0 ? geminiQuotas : row.modelQuotas;

      let earliestTs: number | null = null;
      let earliestLeft = 100;
      for (const mq of pool) {
        const mqTs = parseResetTimestamp(mq.resetsAt);
        if (!mqTs) continue;
        if (earliestTs === null || mqTs < earliestTs) {
          earliestTs = mqTs;
          earliestLeft = clampPct(mq.leftPct);
        }
      }
      if (earliestTs !== null) {
        const disp = formatResetDisplay(earliestTs, nowMs, true);
        milestones.push({
          id: `${row.id}:unified`,
          dateKey: toDateKey(new Date(earliestTs)),
          timestamp: earliestTs,
          timeLabel: formatTimeHHMM(earliestTs),
          engineTag: row.engineTag,
          accountName: row.accountName,
          windowLabel: "额度恢复",
          leftPct: earliestLeft,
          countdown: disp?.countdown ?? "",
        });
      }
    }
  }

  return milestones.sort((a, b) => a.timestamp - b.timestamp);
}

export function getNextRenewalDate(renewalDay: number, nowMs: number): Date {
  const now = new Date(nowMs);
  const todayStart = startOfDay(now);
  const clampedForMonth = (year: number, month: number, day: number) => {
    const lastDay = new Date(year, month + 1, 0).getDate();
    return new Date(year, month, Math.min(day, lastDay));
  };
  const thisMonth = clampedForMonth(now.getFullYear(), now.getMonth(), renewalDay);
  if (thisMonth >= todayStart) return thisMonth;
  return clampedForMonth(now.getFullYear(), now.getMonth() + 1, renewalDay);
}

export function daysUntilDate(target: Date, nowMs: number): number {
  const todayStart = startOfDay(new Date(nowMs));
  const targetStart = startOfDay(target);
  return Math.max(0, Math.round((targetStart.getTime() - todayStart.getTime()) / 86_400_000));
}

export function buildCalendarBillingMarkers(
  quotaCards: QuotaResetCardRow[],
  nowMs: number,
  referenceYear?: number,
  referenceMonth?: number,
): Map<string, CalendarQuotaMarker[]> {
  const map = new Map<string, CalendarQuotaMarker[]>();
  const pushMarker = (marker: CalendarQuotaMarker) => {
    const list = map.get(marker.dateKey) ?? [];
    list.push(marker);
    map.set(marker.dateKey, list);
  };

  const now = new Date(nowMs);
  const todayKey = toDateKey(startOfDay(now));
  const targetYear = referenceYear ?? now.getFullYear();
  const targetMonth = referenceMonth ?? now.getMonth();

  // Add renewal markers for the reference month + adjacent months so week views crossing month boundary work too
  const monthsToProject = [
    { y: targetMonth === 0 ? targetYear - 1 : targetYear, m: (targetMonth + 11) % 12 },
    { y: targetYear, m: targetMonth },
    { y: targetMonth === 11 ? targetYear + 1 : targetYear, m: (targetMonth + 1) % 12 },
  ];

  const firstMonth = monthsToProject[0]!;
  const lastMonth = monthsToProject[monthsToProject.length - 1]!;
  const windowStart = new Date(firstMonth.y, firstMonth.m, 1);
  const windowEnd = new Date(lastMonth.y, lastMonth.m + 1, 0, 23, 59, 59, 999);
  const seenKeys = new Set<string>();

  const pushUnique = (dedupeKey: string, marker: CalendarQuotaMarker) => {
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    pushMarker(marker);
  };

  for (const row of quotaCards) {
    if (!isSubscriptionEngine(row.engine, row.billingCycle)) continue;

    // 1. Monthly renewal markers (respecting both auto-extracted and custom renewalDay)
    if (row.renewalDay && row.renewalDay >= 1 && row.renewalDay <= 31) {
      const amount = getEffectiveMonthlyUsd(row);
      const amountText = amount > 0 ? ` · ${formatCurrencyAmount(amount, row.currency)}` : "";
      for (const ym of monthsToProject) {
        const lastDay = new Date(ym.y, ym.m + 1, 0).getDate();
        const d = new Date(ym.y, ym.m, Math.min(row.renewalDay, lastDay));
        const dKey = toDateKey(d);
        const isPast = dKey < todayKey;
        const isToday = dKey === todayKey;
        const statusPrefix = isPast ? "已续费" : isToday ? "今日续费" : "即将续费";
        const shortStatus = `${statusPrefix}${amountText}`;
        pushUnique(`renewal:${row.id}:${dKey}`, {
          dateKey: dKey,
          kind: "renewal",
          isPast,
          amountUsd: amount > 0 ? amount : null,
          shortStatus,
          label: `${row.accountName} · ${shortStatus}`,
          accountName: row.accountName,
          engineTag: row.engineTag,
          accountId: row.accountId,
        });
      }
    }

    // 2. Project 7-day weekly quota resets every ±7 days across ALL visible calendar dates
    const sevenTs = parseResetTimestamp(row.sevenDayResetsAt);
    if (sevenTs) {
      const anchorDate = new Date(sevenTs);
      const anchorDay = startOfDay(anchorDate);
      const anchorKey = toDateKey(anchorDay);
      const timeLabel = formatTimeHHMM(sevenTs);

      const diffDays = Math.floor((windowStart.getTime() - anchorDay.getTime()) / 86_400_000);
      let step = Math.floor(diffDays / 7);
      while (addDays(anchorDay, step * 7) < windowStart) {
        step += 1;
      }

      for (; ; step += 1) {
        const projected = addDays(anchorDay, step * 7);
        if (projected > windowEnd) break;
        const dKey = toDateKey(projected);
        const isPast = dKey < todayKey;
        const isAnchor = dKey === anchorKey;
        const statusBase = isPast
          ? "7天额度已重置"
          : isAnchor && row.sevenDayLeft !== null
            ? `余 ${row.sevenDayLeft}% · 7天重置`
            : "7天额度重置";
        pushUnique(`reset:${row.id}:${dKey}`, {
          dateKey: dKey,
          kind: "reset",
          isPast,
          shortStatus: timeLabel ? `${statusBase} ${timeLabel}` : statusBase,
          label: `${row.accountName} · 7天额度重置`,
          accountName: row.accountName,
          engineTag: row.engineTag,
          accountId: row.accountId,
        });
      }
    } else if (row.modelQuotas.length > 0) {
      // Unified per-model quota milestone (e.g. Gemini)
      const geminiQuotas =
        row.engineTag === "Gemini"
          ? row.modelQuotas.filter((mq) => mq.name.toLowerCase().includes("gemini"))
          : row.modelQuotas;
      const pool = geminiQuotas.length > 0 ? geminiQuotas : row.modelQuotas;
      let earliestTs: number | null = null;
      for (const mq of pool) {
        const mqTs = parseResetTimestamp(mq.resetsAt);
        if (!mqTs) continue;
        if (earliestTs === null || mqTs < earliestTs) {
          earliestTs = mqTs;
        }
      }
      if (earliestTs !== null) {
        const dKey = toDateKey(new Date(earliestTs));
        const timeLabel = formatTimeHHMM(earliestTs);
        pushUnique(`reset:${row.id}:${dKey}`, {
          dateKey: dKey,
          kind: "reset",
          isPast: dKey < todayKey,
          shortStatus: timeLabel ? `额度恢复 ${timeLabel}` : "额度恢复",
          label: `${row.accountName} · 额度恢复`,
          accountName: row.accountName,
          engineTag: row.engineTag,
          accountId: row.accountId,
        });
      }
    }
  }

  for (const list of map.values()) {
    list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "renewal" ? -1 : 1;
      return a.accountName.localeCompare(b.accountName);
    });
  }

  return map;
}
