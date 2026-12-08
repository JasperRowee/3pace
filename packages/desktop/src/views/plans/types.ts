import type {
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  ModelFamily,
  RoutineItem,
} from "@3pace/shared";

export type PlansTab = "plans" | "routines" | "automations" | "network" | "scripts" | "triggers";
export type PlanRepeatRule = "none" | "daily" | "weekdays" | "weekly";
export type PlanPriority = "low" | "normal" | "high";
export type PlanStatus = "todo" | "done";
export type BillingCycle = "monthly" | "yearly" | "payg";

export const CNY_PER_USD = 7.25;

export interface PlanItem {
  id: string;
  title: string;
  note?: string;
  dueAt?: number | null;
  remindBeforeMin?: number | null;
  repeatRule?: PlanRepeatRule;
  priority: PlanPriority;
  status: PlanStatus;
  linkedBotId?: string | null;
  linkedThreadId?: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
}

export interface PlanDraft {
  id?: string;
  title: string;
  note: string;
  dueAt: number | null;
  remindBeforeMin: number | null;
  repeatRule: PlanRepeatRule;
  priority: PlanPriority;
  linkedBotId: string;
}

export interface QuotaResetCardRow {
  id: string;
  /** Exact backend account id accepted by desktopApi.updateEngineAccount */
  accountId: string;
  engine: AiEngineId;
  brandSlug: string;
  isDefault: boolean;
  accountName: string;
  engineTag: string;
  family: ModelFamily;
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
  /** Subscription billing metadata */
  renewalDay: number | null;
  renewalDaySource?: "auto" | "custom" | null;
  monthlyCostUsd: number | null;
  currency: string;
  billingCycle: BillingCycle | null;
  costSource?: "custom" | "plan" | null;
}

export interface QuotaMilestone {
  id: string;
  dateKey: string;
  timestamp: number;
  timeLabel: string;
  engineTag: string;
  brandSlug: string;
  accountName: string;
  family: ModelFamily;
  windowLabel: string;
  leftPct: number | null;
  countdown: string;
}

export interface CalendarBillingEvent {
  id: string;
  rowId: string;
  kind: "renewal" | "quota_reset";
  dateKey: string;
  timestamp: number;
  timeLabel: string | null;
  engineTag: string;
  brandSlug: string;
  accountName: string;
  title: string;
  subtitle: string;
  statusLabel: string;
  isPast: boolean;
  amountLabel: string | null;
  shortAmount: string | null;
  leftPct?: number | null;
}

export interface NextRenewalInfo {
  date: Date;
  dateKey: string;
  daysUntil: number;
  dateLabel: string;
  countdownLabel: string;
}

export const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export const CHANNEL_LABEL = {
  in_app: "发到群里",
  telegram: "发到 Telegram",
  webhook: "由 Webhook 触发",
} as const;

export const ROUTINE_STATUS = {
  ok: { label: "上次成功", color: "var(--status-online)" },
  blocked_auth: { label: "上次卡在授权", color: "var(--status-warning)" },
  failed: { label: "上次失败", color: "var(--status-danger)" },
} as const;

export const PRIORITY_META: Record<
  PlanPriority,
  { label: string; shortLabel: string; dotColor: string; textColor: string }
> = {
  high: { label: "高优先", shortLabel: "高", dotColor: "var(--status-danger)", textColor: "var(--status-danger)" },
  normal: { label: "普通", shortLabel: "普通", dotColor: "var(--ink-tertiary)", textColor: "var(--ink-tertiary)" },
  low: { label: "低优先", shortLabel: "低", dotColor: "var(--ink-muted)", textColor: "var(--ink-muted)" },
};

export const REPEAT_LABEL: Record<PlanRepeatRule, string> = {
  none: "不重复",
  daily: "每天重置",
  weekdays: "工作日重置",
  weekly: "每周重置",
};

export const BILLING_CYCLE_LABEL: Record<BillingCycle, string> = {
  monthly: "按月订阅",
  yearly: "按年订阅",
  payg: "按量付费",
};

export const REMIND_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: "不提醒" },
  { value: 0, label: "准时" },
  { value: 5, label: "提前 5 分钟" },
  { value: 15, label: "提前 15 分钟" },
  { value: 30, label: "提前 30 分钟" },
  { value: 60, label: "提前 1 小时" },
];

export const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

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

/** Returns Monday of the week containing `d`. */
export function startOfWeekMonday(d: Date): Date {
  const base = startOfDay(d);
  const dow = base.getDay(); // 0 = Sun, 1 = Mon, ...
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

export interface MonthCalendarWeek {
  weekNumber: number;
  weekKey: string;
  days: Date[];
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

export function timeAgo(ts?: number | null): string {
  if (!ts) return "";
  const m = Math.round((Date.now() - ts) / 60_000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} 小时前` : `${Math.round(h / 24)} 天前`;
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

/** Checks if a plan belongs to a given calendar day `dateKey`. */
export function doesPlanMatchDate(plan: PlanItem, dateKey: string): boolean {
  if (plan.dueAt) {
    const dueKey = toDateKey(new Date(plan.dueAt));
    if (dueKey === dateKey) return true;
    if (plan.repeatRule && plan.repeatRule !== "none" && dateKey > dueKey) {
      const target = fromDateKey(dateKey);
      const dow = target.getDay();
      if (plan.repeatRule === "daily") return true;
      if (plan.repeatRule === "weekdays") return dow >= 1 && dow <= 5;
      if (plan.repeatRule === "weekly") {
        const dueDate = new Date(plan.dueAt);
        return dow === dueDate.getDay();
      }
    }
    return false;
  }
  return false;
}

// ── Cron Parser for Calendar Projection ──────────────────────────────────────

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
    if (hour.startsWith("*/")) {
      return `每 ${hour.slice(2)}h`;
    }
    if (min.startsWith("*/")) {
      return `每 ${min.slice(2)}m`;
    }
  }
  const match = routine.scheduleLabel.match(/\d{1,2}:\d{2}/);
  return match ? match[0] : routine.scheduleLabel;
}

// ── Quota & Subscription Helpers ─────────────────────────────────────────────

/** Only subscription-capable CLI / plan engines belong in Plans calendar & billing. */
const SUBSCRIPTION_ELIGIBLE_ENGINES: ReadonlySet<AiEngineId> = new Set<AiEngineId>([
  "claude",
  "codex",
  "antigravity",
  "antigravity-acp",
  "gemini",
  "grok",
]);

export function isSubscriptionEngine(engine: AiEngineId): boolean {
  return SUBSCRIPTION_ELIGIBLE_ENGINES.has(engine);
}

const ENGINE_DISPLAY_ORDER: ReadonlyArray<AiEngineId> = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "grok",
  "antigravity-acp",
];

function isGeminiEngine(engine: AiEngineId): boolean {
  return engine === "antigravity" || engine === "antigravity-acp" || engine === "gemini";
}

function getBrandSlugForEngine(engine: AiEngineId): string {
  switch (engine) {
    case "claude":
      return "claude";
    case "codex":
    case "openai":
      return "openai";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "googlegemini";
    case "grok":
      return "grok";
    case "deepseek":
      return "deepseek";
    case "kimi":
      return "kimi";
    case "qwen":
      return "qwen";
    case "glm":
      return "glm";
    case "minimax":
      return "minimax";
    case "muse":
      return "muse";
    case "step":
      return "step";
    case "hunyuan":
      return "hunyuan";
    case "doubao":
      return "doubao";
    default:
      return String(engine);
  }
}

function normalizeQuotaAccountName(engine: AiEngineId, rawName: string, isDefault?: boolean): string {
  const trimmed = rawName.trim();
  if (isGeminiEngine(engine)) {
    const lower = trimmed.toLowerCase();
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
  return trimmed;
}

function getEngineTag(engine: AiEngineId): string {
  switch (engine) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "Gemini";
    case "openai":
      return "OpenAI";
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
      return "Step";
    case "hunyuan":
      return "混元";
    case "doubao":
      return "豆包";
    default:
      return String(engine);
  }
}

function inferModelFamily(engine: AiEngineId, label?: string): ModelFamily {
  const key = `${engine} ${label ?? ""}`.toLowerCase();
  if (key.includes("claude") || key.includes("anthropic")) return "claude";
  if (key.includes("gemini") || key.includes("antigravity")) return "gemini";
  return "gpt";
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
      if (days > 0) countdown = hours > 0 ? `${days}天${hours}h` : `${days}天`;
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
  const todayStart = startOfDay(now);
  const targetStart = startOfDay(d);
  const dayDiff = Math.round((targetStart.getTime() - todayStart.getTime()) / 86_400_000);
  const hhmm = formatTimeHHMM(ts);

  let exact: string;
  if (dayDiff === 0) {
    exact = `今天 ${hhmm}`;
  } else if (dayDiff === 1) {
    exact = `明天 ${hhmm}`;
  } else if (dayDiff > 1 && dayDiff <= 6) {
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    exact = `周${wd} ${hhmm}`;
  } else {
    exact = `${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`;
  }

  return { countdown, exact, timestamp: ts };
}

export function getRenewalDateForMonth(year: number, monthIndex: number, renewalDay: number): Date {
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const clamped = Math.max(1, Math.min(Math.round(renewalDay), daysInMonth));
  return new Date(year, monthIndex, clamped);
}

export function computeNextRenewal(renewalDay: number | null | undefined, nowMs: number): NextRenewalInfo | null {
  if (!renewalDay || !Number.isFinite(renewalDay) || renewalDay < 1 || renewalDay > 31) return null;
  const today = startOfDay(new Date(nowMs));
  let candidate = getRenewalDateForMonth(today.getFullYear(), today.getMonth(), renewalDay);
  if (candidate.getTime() < today.getTime()) {
    const nextMonth = today.getMonth() === 11 ? 0 : today.getMonth() + 1;
    const nextYear = today.getMonth() === 11 ? today.getFullYear() + 1 : today.getFullYear();
    candidate = getRenewalDateForMonth(nextYear, nextMonth, renewalDay);
  }
  const daysUntil = Math.round((candidate.getTime() - today.getTime()) / 86_400_000);
  const dateLabel = `${candidate.getMonth() + 1}月${candidate.getDate()}日`;
  const countdownLabel =
    daysUntil === 0 ? "今日续费" : daysUntil === 1 ? "明天续费" : `${daysUntil} 天后续费`;

  return {
    date: candidate,
    dateKey: toDateKey(candidate),
    daysUntil,
    dateLabel,
    countdownLabel,
  };
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  CNY: "¥",
  RMB: "¥",
  HKD: "HK$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  SGD: "S$",
};

const USD_PER_UNIT: Record<string, number> = {
  USD: 1,
  CNY: 1 / CNY_PER_USD,
  RMB: 1 / CNY_PER_USD,
  HKD: 1 / 7.8,
  EUR: 1.08,
  GBP: 1.27,
  JPY: 1 / 150,
  SGD: 1 / 1.34,
};

export function formatMoneyAmount(amount: number, currency: string): string {
  const code = (currency || "USD").trim().toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code] ?? "$";
  const rounded = Math.round(amount * 100) / 100;
  const isInt = Math.abs(rounded - Math.round(rounded)) < 0.005;
  const numStr = isInt
    ? Math.round(rounded).toLocaleString("en-US")
    : rounded.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${symbol}${numStr}`;
}

export function formatAccountCostLabel(row: QuotaResetCardRow): string | null {
  if (row.monthlyCostUsd === null || row.monthlyCostUsd === undefined || !Number.isFinite(row.monthlyCostUsd)) {
    return row.billingCycle === "payg" ? "按量计费" : null;
  }
  const formatted = formatMoneyAmount(row.monthlyCostUsd, row.currency);
  const planSuffix = row.costSource === "plan" ? " · 按套餐" : "";
  if (row.billingCycle === "yearly") return `${formatted} / 月（年付折算）${planSuffix}`;
  if (row.billingCycle === "payg") return `约 ${formatted} / 月`;
  return `${formatted} / 月${planSuffix}`;
}

export function getRowMonthlyUsd(row: QuotaResetCardRow): number {
  if (row.monthlyCostUsd === null || row.monthlyCostUsd === undefined || !Number.isFinite(row.monthlyCostUsd)) {
    return 0;
  }
  if (row.monthlyCostUsd <= 0) return 0;
  const code = (row.currency || "USD").trim().toUpperCase();
  const rate = USD_PER_UNIT[code] ?? 1;
  return row.monthlyCostUsd * rate;
}

export function summarizeBillingTotals(rows: QuotaResetCardRow[]): {
  totalUsd: number;
  totalCny: number;
  configuredCount: number;
} {
  let totalUsd = 0;
  let configuredCount = 0;
  for (const row of rows) {
    if (row.billingCycle === "payg") continue;
    const usd = getRowMonthlyUsd(row);
    if (usd > 0) {
      totalUsd += usd;
      configuredCount += 1;
    }
  }
  return {
    totalUsd,
    totalCny: totalUsd * CNY_PER_USD,
    configuredCount,
  };
}

type QuotaWindowAlias = {
  label?: string;
  name?: string;
  window?: string;
  leftPct?: number | null;
  usedPct?: number | null;
  resetAt?: string | number | null;
  resetsAt?: string | number | null;
};

type QuotaReadingWithAliases = EngineQuotaReading & {
  resetAt?: string | number | null;
  sevenDayResetAt?: string | number | null;
  windows?: QuotaWindowAlias[];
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
    // Exclude pure pay-as-you-go API engines (openai, deepseek, kimi, qwen, glm)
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

      const rawName = (acc.label || (acc.isDefault ? eng.accountName : undefined) || eng.label || eng.engine).trim();
      const accountName = normalizeQuotaAccountName(eng.engine, rawName, acc.isDefault);
      const engineTag = getEngineTag(eng.engine);
      const family = inferModelFamily(eng.engine, eng.label);

      let fiveHourLeft = q?.fiveHourAvailable ? clampPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct) : null;
      let sevenDayLeft = q?.sevenDayAvailable ? clampPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct) : null;
      let fiveHourResetsAt: string | number | null = q?.fiveHourResetsAt ?? q?.resetAt ?? null;
      let sevenDayResetsAt: string | number | null = q?.sevenDayResetsAt ?? q?.sevenDayResetAt ?? null;

      // Support optional `quota.windows[]` alias if provided by newer engines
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

      const rawCurrency = (acc.currency ?? "USD").trim().toUpperCase();
      const currency = rawCurrency === "RMB" ? "CNY" : rawCurrency in CURRENCY_SYMBOLS ? rawCurrency : "USD";
      const billingCycle: BillingCycle | null =
        acc.billingCycle === "monthly" || acc.billingCycle === "yearly" || acc.billingCycle === "payg"
          ? acc.billingCycle
          : null;

      rows.push({
        id: `${eng.engine}:${acc.id}`,
        accountId: acc.id,
        engine: eng.engine,
        brandSlug: getBrandSlugForEngine(eng.engine),
        isDefault: Boolean(acc.isDefault),
        accountName,
        engineTag,
        family,
        available: isConnected,
        planLabel: q?.planLabel ?? null,
        fiveHourLeft,
        fiveHourResetsAt,
        sevenDayLeft,
        sevenDayResetsAt,
        modelQuotas,
        tokensToday: q?.tokensToday ?? 0,
        resetLabel: q?.resetLabel ?? null,
        isLow,
        renewalDay: typeof acc.renewalDay === "number" && acc.renewalDay >= 1 && acc.renewalDay <= 31 ? acc.renewalDay : null,
        renewalDaySource: acc.renewalDaySource ?? null,
        monthlyCostUsd: typeof acc.monthlyCostUsd === "number" && Number.isFinite(acc.monthlyCostUsd) ? acc.monthlyCostUsd : null,
        currency,
        billingCycle,
        costSource: acc.costSource ?? null,
      });
    }
  }

  return rows;
}

export function getUnifiedModelQuota(row: QuotaResetCardRow): { leftPct: number; resetsAt: string | null } | null {
  if (row.modelQuotas.length === 0) return null;
  const geminiQuotas =
    row.engineTag === "Gemini"
      ? row.modelQuotas.filter((mq) => mq.name.toLowerCase().includes("gemini"))
      : row.modelQuotas;
  const pool = geminiQuotas.length > 0 ? geminiQuotas : row.modelQuotas;

  let earliestTs: number | null = null;
  let earliestResetsAt: string | null = null;
  let minLeftPct = 100;
  for (const mq of pool) {
    const pct = clampPct(mq.leftPct);
    if (pct < minLeftPct) minLeftPct = pct;
    const ts = parseResetTimestamp(mq.resetsAt);
    if (ts && (earliestTs === null || ts < earliestTs)) {
      earliestTs = ts;
      earliestResetsAt = mq.resetsAt ?? null;
    }
  }
  return { leftPct: minLeftPct, resetsAt: earliestResetsAt };
}

/** Extracts concrete upcoming 7-day weekly quota reset timestamps (omits noisy 5h resets). */
export function extractQuotaMilestones(quotaCards: QuotaResetCardRow[], nowMs: number): QuotaMilestone[] {
  const milestones: QuotaMilestone[] = [];
  for (const row of quotaCards) {
    if (row.billingCycle === "payg") continue;

    const sevenTs = parseResetTimestamp(row.sevenDayResetsAt);
    if (sevenTs && sevenTs > nowMs - 60_000) {
      const disp = formatResetDisplay(sevenTs, nowMs, false);
      milestones.push({
        id: `${row.id}:7d`,
        dateKey: toDateKey(new Date(sevenTs)),
        timestamp: sevenTs,
        timeLabel: formatTimeHHMM(sevenTs),
        engineTag: row.engineTag,
        brandSlug: row.brandSlug,
        accountName: row.accountName,
        family: row.family,
        windowLabel: "7天额度重置",
        leftPct: row.sevenDayLeft,
        countdown: disp?.countdown ?? "",
      });
    }
  }

  return milestones.sort((a, b) => a.timestamp - b.timestamp);
}

/** Builds calendar events (past + future subscription renewals & 7-day weekly resets) across visible dates. */
export function buildCalendarBillingEvents(
  quotaCards: QuotaResetCardRow[],
  visibleDates: Date[],
  nowMs: number,
): Map<string, CalendarBillingEvent[]> {
  const byDate = new Map<string, CalendarBillingEvent[]>();
  const todayKey = toDateKey(startOfDay(new Date(nowMs)));

  const push = (ev: CalendarBillingEvent) => {
    const list = byDate.get(ev.dateKey);
    if (list) list.push(ev);
    else byDate.set(ev.dateKey, [ev]);
  };

  // Collect unique (year, month) pairs visible in the calendar (supports past, current & future months)
  const monthsSeen = new Set<string>();
  const monthPairs: Array<{ year: number; month: number }> = [];
  for (const d of visibleDates) {
    const mk = `${d.getFullYear()}-${d.getMonth()}`;
    if (!monthsSeen.has(mk)) {
      monthsSeen.add(mk);
      monthPairs.push({ year: d.getFullYear(), month: d.getMonth() });
    }
  }

  // 1. Subscription renewal markers (past + today + future)
  for (const row of quotaCards) {
    if (!row.renewalDay || row.billingCycle === "payg") continue;
    const costLabel = formatAccountCostLabel(row);
    const shortAmount =
      row.monthlyCostUsd !== null && row.monthlyCostUsd !== undefined && Number.isFinite(row.monthlyCostUsd) && row.monthlyCostUsd > 0
        ? formatMoneyAmount(row.monthlyCostUsd, row.currency)
        : null;

    for (const { year, month } of monthPairs) {
      const renewDate = getRenewalDateForMonth(year, month, row.renewalDay);
      const dateKey = toDateKey(renewDate);
      const isPast = dateKey < todayKey;
      const isToday = dateKey === todayKey;
      const statusLabel = isPast ? "已续费" : isToday ? "今日续费" : "即将续费";
      const autoSuffix = row.renewalDaySource === "auto" ? " · 自动读取" : "";
      const subtitle = shortAmount
        ? `${statusLabel} · ${shortAmount}${autoSuffix}`
        : `${statusLabel} · 每月 ${row.renewalDay} 日${autoSuffix}`;

      push({
        id: `renew:${row.id}:${dateKey}`,
        rowId: row.id,
        kind: "renewal",
        dateKey,
        timestamp: renewDate.getTime(),
        timeLabel: null,
        engineTag: row.engineTag,
        brandSlug: row.brandSlug,
        accountName: row.accountName,
        title: `${row.accountName} 订阅续费`,
        subtitle,
        statusLabel,
        isPast,
        amountLabel: costLabel,
        shortAmount,
      });
    }
  }

  // 2. 7-day weekly quota reset milestones projected forward & backward by exact 7-day steps across visibleDates
  if (visibleDates.length > 0) {
    const WEEK_MS = 7 * 86_400_000;
    const visibleDateKeys = new Set<string>();
    let minVisibleMs = Infinity;
    let maxVisibleMs = -Infinity;
    for (const d of visibleDates) {
      visibleDateKeys.add(toDateKey(d));
      const dayStartMs = startOfDay(d).getTime();
      if (dayStartMs < minVisibleMs) minVisibleMs = dayStartMs;
      const dayEndMs = dayStartMs + 86_400_000 - 1;
      if (dayEndMs > maxVisibleMs) maxVisibleMs = dayEndMs;
    }

    for (const row of quotaCards) {
      if (row.billingCycle === "payg") continue;
      const anchorTs = parseResetTimestamp(row.sevenDayResetsAt);
      if (!anchorTs) continue;

      const kStart = Math.max(-52, Math.floor((minVisibleMs - anchorTs) / WEEK_MS) - 1);
      const kEnd = Math.min(52, Math.ceil((maxVisibleMs - anchorTs) / WEEK_MS) + 1);

      for (let k = kStart; k <= kEnd; k += 1) {
        const ts = anchorTs + k * WEEK_MS;
        const dateKey = toDateKey(new Date(ts));
        if (!visibleDateKeys.has(dateKey)) continue;

        const timeLabel = formatTimeHHMM(ts);
        const isAnchor = k === 0;
        const isPast = dateKey < todayKey;
        const subtitle =
          isAnchor && row.sevenDayLeft !== null
            ? `每周额度重置 · 余 ${row.sevenDayLeft}% · ${timeLabel}`
            : `每周额度重置 · ${timeLabel}`;

        push({
          id: `reset:${row.id}:7d:${dateKey}`,
          rowId: row.id,
          kind: "quota_reset",
          dateKey,
          timestamp: ts,
          timeLabel,
          engineTag: row.engineTag,
          brandSlug: row.brandSlug,
          accountName: row.accountName,
          title: `${row.accountName} 每周额度重置`,
          subtitle,
          statusLabel: isPast ? "已重置" : "每周额度重置",
          isPast,
          amountLabel: null,
          shortAmount: null,
          leftPct: isAnchor ? row.sevenDayLeft : null,
        });
      }
    }
  }

  for (const list of byDate.values()) {
    list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "renewal" ? -1 : 1;
      return a.timestamp - b.timestamp;
    });
  }

  return byDate;
}
