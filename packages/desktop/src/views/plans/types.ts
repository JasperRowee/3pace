import type {
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  ModelFamily,
  RoutineItem,
} from "@3pace/shared";

export type PlansTab = "plans" | "routines";
export type PlanRepeatRule = "none" | "daily" | "weekdays" | "weekly";
export type PlanPriority = "low" | "normal" | "high";
export type PlanStatus = "todo" | "done";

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
}

export interface QuotaMilestone {
  id: string;
  dateKey: string;
  timestamp: number;
  timeLabel: string;
  engineTag: string;
  accountName: string;
  family: ModelFamily;
  windowLabel: string;
  leftPct: number | null;
  countdown: string;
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

export const PRIORITY_META: Record<PlanPriority, { label: string; shortLabel: string; dotColor: string; textColor: string }> = {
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
    // Repeating plan projection onto future dates
    if (plan.repeatRule && plan.repeatRule !== "none" && dateKey > dueKey) {
      const target = fromDateKey(dateKey);
      const dow = target.getDay(); // 0 Sun..6 Sat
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
        // Wrap-around e.g. 5-1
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
    // Fallback to scheduleLabel heuristics
    const lbl = routine.scheduleLabel;
    const dow = date.getDay();
    if (lbl.includes("工作日")) return dow >= 1 && dow <= 5;
    if (lbl.includes("每天") || lbl.includes("每日")) return true;
    return false;
  }
  const [, , domExpr, monthExpr, dowExpr] = fields;
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay(); // 0 = Sun..6 = Sat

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

// ── Quota Helpers ────────────────────────────────────────────────────────────

const ENGINE_DISPLAY_ORDER: ReadonlyArray<AiEngineId> = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "openai",
  "antigravity-acp",
];

function isGeminiEngine(engine: AiEngineId): boolean {
  return engine === "antigravity" || engine === "antigravity-acp" || engine === "gemini";
}

function normalizeQuotaAccountName(
  engine: AiEngineId,
  rawName: string,
  isDefault?: boolean,
): string {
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

      const fiveHourLeft = q?.fiveHourAvailable ? clampPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct) : null;
      const sevenDayLeft = q?.sevenDayAvailable ? clampPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct) : null;
      const fiveHourResetsAt = q?.fiveHourResetsAt ?? q?.resetAt ?? null;
      const sevenDayResetsAt = q?.sevenDayResetsAt ?? q?.sevenDayResetAt ?? null;
      const modelQuotas = q?.modelQuotas ?? [];

      const isLow =
        (fiveHourLeft !== null && fiveHourLeft < 20) ||
        (sevenDayLeft !== null && sevenDayLeft < 20) ||
        modelQuotas.some((m) => m.leftPct < 20) ||
        q?.status === "warning" ||
        q?.status === "rerouted";

      rows.push({
        id: `${eng.engine}:${acc.id}`,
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
      });
    }
  }

  return rows;
}

/** Extracts concrete upcoming quota reset timestamps to plot onto both calendars. */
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
        family: row.family,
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
          family: row.family,
          windowLabel: "额度恢复",
          leftPct: earliestLeft,
          countdown: disp?.countdown ?? "",
        });
      }
    }
  }

  return milestones.sort((a, b) => a.timestamp - b.timestamp);
}
