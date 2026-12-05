import fs from "node:fs";
import path from "node:path";
import type { AssistantHeartbeatConfig, InboxItem, Message } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { listImPlugins } from "./im-plugins.ts";
import { listPlans } from "./plans.ts";
import { notifyPairedMobiles } from "./push-notify.ts";

export const ASSISTANT_HEARTBEAT_FILENAME = "assistant-heartbeat.json";

const HEARTBEAT_TICK_INTERVAL_MS = 60_000;
const MAX_INBOX_ITEMS = 200;

export const DEFAULT_ASSISTANT_HEARTBEAT_CONFIG: AssistantHeartbeatConfig = {
  enabled: false,
  intervalMinutes: 30,
  quietHoursStart: "23:00",
  quietHoursEnd: "08:00",
  includeRules: [],
  excludeRules: [],
  lastRunAt: null,
  lastSummary: null,
};

/** Strictly actionable reminder kinds (approvals, friend requests, team/group invites) */
const REMINDER_KINDS = new Set<string>([
  "approval",
  "action_card",
  "friend_request",
  "group_invite",
  "project_invite",
]);

/** Strictly real email channels eligible for the mailbox bucket */
const EMAIL_MAILBOX_CHANNELS = new Set<string>([
  "gmail",
  "feishu",
  "lark",
]);

type InboxSourceChannel = NonNullable<InboxItem["sourceChannel"]>;

const VALID_SOURCE_CHANNELS = new Set<InboxSourceChannel>([
  "internal",
  "gmail",
  "feishu",
  "lark",
  "wechat",
  "whatsapp",
  "telegram",
  "imessage",
  "slack",
  "discord",
]);

const URGENCY_KEYWORDS = [
  "紧急",
  "加急",
  "立刻",
  "马上",
  "审批",
  "批准",
  "确认",
  "付款",
  "打款",
  "发票",
  "报销",
  "账单",
  "合同",
  "客户",
  "报价",
  "异常",
  "故障",
  "报错",
  "失败",
  "告警",
  "截止",
  "完成",
  "交付",
  "urgent",
  "asap",
  "approval",
  "approve",
  "invoice",
  "payment",
  "deadline",
  "outage",
  "incident",
  "failed",
  "error",
];

const DEFAULT_SPAM_PATTERNS = [
  /退订|unsubscribe|促销|满减|优惠券|限时抢购|折上折|营销短信|回复TD|回复T退订|广告/i,
  /验证码[:：\s]*\d{4,8}|verification\s+code\s*[:#]?\s*\d{4,8}/i,
];

function getHeartbeatFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), ASSISTANT_HEARTBEAT_FILENAME);
}

function sanitizeRuleList(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const cleaned = entry.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function normalizeTimeString(raw: unknown, fallback: string | null): string | null {
  if (raw === null || raw === "") return null;
  if (typeof raw !== "string") return fallback;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallback;
  }
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function normalizeHeartbeatConfig(raw: Partial<AssistantHeartbeatConfig> | null | undefined): AssistantHeartbeatConfig {
  const src = raw ?? {};
  const intervalRaw = Number(src.intervalMinutes);
  const intervalMinutes =
    Number.isFinite(intervalRaw) && intervalRaw >= 1
      ? Math.min(24 * 60, Math.round(intervalRaw))
      : DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.intervalMinutes;

  return {
    enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.enabled,
    intervalMinutes,
    quietHoursStart:
      src.quietHoursStart !== undefined
        ? normalizeTimeString(src.quietHoursStart, DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.quietHoursStart ?? "23:00")
        : (DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.quietHoursStart ?? "23:00"),
    quietHoursEnd:
      src.quietHoursEnd !== undefined
        ? normalizeTimeString(src.quietHoursEnd, DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.quietHoursEnd ?? "08:00")
        : (DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.quietHoursEnd ?? "08:00"),
    includeRules: sanitizeRuleList(src.includeRules, DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.includeRules),
    excludeRules: sanitizeRuleList(src.excludeRules, DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.excludeRules),
    lastRunAt:
      typeof src.lastRunAt === "number" && Number.isFinite(src.lastRunAt) ? src.lastRunAt : null,
    lastSummary:
      typeof src.lastSummary === "string" && src.lastSummary.trim() ? src.lastSummary.trim() : null,
  };
}

function writeHeartbeatConfigAtomic(dataDir: string, config: AssistantHeartbeatConfig): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getHeartbeatFilePath(dirKey);
  const tmpPath = path.join(
    dirKey,
    `.${ASSISTANT_HEARTBEAT_FILENAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`,
  );
  try {
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function loadAssistantHeartbeatConfig(dataDir: string): AssistantHeartbeatConfig {
  try {
    const filePath = getHeartbeatFilePath(dataDir);
    if (!fs.existsSync(filePath)) {
      return normalizeHeartbeatConfig(DEFAULT_ASSISTANT_HEARTBEAT_CONFIG);
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<AssistantHeartbeatConfig>;
    return normalizeHeartbeatConfig(parsed);
  } catch {
    return normalizeHeartbeatConfig(DEFAULT_ASSISTANT_HEARTBEAT_CONFIG);
  }
}

export function saveAssistantHeartbeatConfig(
  dataDir: string,
  patch: Partial<AssistantHeartbeatConfig>,
): AssistantHeartbeatConfig {
  const current = loadAssistantHeartbeatConfig(dataDir);
  const merged = normalizeHeartbeatConfig({
    ...current,
    ...patch,
    includeRules: patch.includeRules !== undefined ? patch.includeRules : current.includeRules,
    excludeRules: patch.excludeRules !== undefined ? patch.excludeRules : current.excludeRules,
  });
  writeHeartbeatConfigAtomic(dataDir, merged);
  return merged;
}

export function addHeartbeatFeedbackRule(
  dataDir: string,
  kind: "always" | "less",
  ruleText: string,
): AssistantHeartbeatConfig {
  const cleaned = ruleText.trim().slice(0, 120);
  const current = loadAssistantHeartbeatConfig(dataDir);
  if (!cleaned) return current;

  const lower = cleaned.toLowerCase();
  if (kind === "always") {
    const includeRules = current.includeRules.some((r) => r.toLowerCase() === lower)
      ? current.includeRules
      : [...current.includeRules, cleaned];
    const excludeRules = current.excludeRules.filter((r) => r.toLowerCase() !== lower);
    return saveAssistantHeartbeatConfig(dataDir, { includeRules, excludeRules });
  }

  const excludeRules = current.excludeRules.some((r) => r.toLowerCase() === lower)
    ? current.excludeRules
    : [...current.excludeRules, cleaned];
  const includeRules = current.includeRules.filter((r) => r.toLowerCase() !== lower);
  return saveAssistantHeartbeatConfig(dataDir, { includeRules, excludeRules });
}

function parseMinutesOfDay(hhmm: string | null | undefined): number | null {
  if (!hhmm || typeof hhmm !== "string") return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function isWithinQuietHours(config: AssistantHeartbeatConfig, now = new Date()): boolean {
  const startMin = parseMinutesOfDay(config.quietHoursStart);
  const endMin = parseMinutesOfDay(config.quietHoursEnd);
  if (startMin === null || endMin === null || startMin === endMin) return false;
  const currentMin = now.getHours() * 60 + now.getMinutes();
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  return currentMin >= startMin || currentMin < endMin;
}

export function normalizeInboxItemBucket(item: InboxItem): InboxItem {
  const kindStr = String(item.kind ?? "").toLowerCase();
  const rawChannel = typeof item.sourceChannel === "string" ? item.sourceChannel.toLowerCase() : "";
  const sourceChannel: InboxSourceChannel = VALID_SOURCE_CHANNELS.has(rawChannel as InboxSourceChannel)
    ? (rawChannel as InboxSourceChannel)
    : "internal";

  let bucket: "reminders" | "mailbox";
  if (
    REMINDER_KINDS.has(kindStr) ||
    item.id.startsWith("hb_rem_card_") ||
    item.id.startsWith("hb_rem_friend_") ||
    item.id.startsWith("hb_rem_plan_") ||
    item.id.startsWith("hb_rem_rt_")
  ) {
    bucket = "reminders";
  } else if (
    EMAIL_MAILBOX_CHANNELS.has(sourceChannel) ||
    item.id.startsWith("hb_mail_")
  ) {
    bucket = "mailbox";
  } else {
    bucket = "reminders";
  }

  return {
    ...item,
    bucket,
    sourceChannel,
    ...(item.summary !== undefined ? { summary: item.summary } : {}),
  };
}

/** Identify legacy noisy heartbeat items (fake task failures, internal group chats in mailbox) to prune */
function isLegacyPollutedHeartbeatItem(item: InboxItem): boolean {
  const id = String(item.id ?? "");
  if (
    id.startsWith("hb_rem_task_") ||
    id.startsWith("hb_rem_routine_") ||
    id.startsWith("hb_grp_") ||
    id.startsWith("hb_imsg_") ||
    id.startsWith("hb_ext_internal_")
  ) {
    return true;
  }

  const title = String(item.title ?? "");
  const summary = String(item.summary ?? "");
  const body = String(item.body ?? "");
  if (
    item.kind === "resource_shared" &&
    item.fromNodeId === "local_assistant" &&
    (/任务执行异常|任务「.*」执行失败|定时巡检异常/.test(title) ||
      /任务「.*」执行失败/.test(summary) ||
      /任务线执行失败/.test(body))
  ) {
    return true;
  }

  const rawChannel = typeof item.sourceChannel === "string" ? item.sourceChannel.toLowerCase() : "";
  if (item.bucket === "mailbox" && (!rawChannel || rawChannel === "internal")) {
    return true;
  }

  return false;
}

function extractRuleTokens(rule: string): string[] {
  const trimmed = rule.trim().toLowerCase();
  if (!trimmed) return [];
  const parts = trimmed
    .split(/[\s,，、/|+:：;；\-—()（）【】[\]]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  return Array.from(new Set([trimmed, ...parts]));
}

function matchesRuleList(haystackLower: string, rules: string[]): string | null {
  for (const rule of rules) {
    const tokens = extractRuleTokens(rule);
    for (const token of tokens) {
      if (haystackLower.includes(token)) return rule;
    }
  }
  return null;
}

function evaluateExternalEmailSignal(
  text: string,
  config: AssistantHeartbeatConfig,
): { keep: boolean; matchedRule?: string } {
  const cleaned = text.trim();
  if (!cleaned) return { keep: false };
  const lower = cleaned.toLowerCase();

  if (matchesRuleList(lower, config.excludeRules)) {
    return { keep: false };
  }
  if (DEFAULT_SPAM_PATTERNS.some((re) => re.test(cleaned))) {
    return { keep: false };
  }

  const matchedInclude = matchesRuleList(lower, config.includeRules);
  if (matchedInclude) {
    return { keep: true, matchedRule: matchedInclude };
  }

  if (URGENCY_KEYWORDS.some((kw) => lower.includes(kw))) {
    return { keep: true, matchedRule: "高优先级关键词" };
  }

  // When no custom includeRules are configured, keep legitimate unread non-spam emails
  if (config.includeRules.length === 0 && cleaned.length >= 4) {
    return { keep: true };
  }

  return { keep: false };
}

interface CuratedSignalCandidate {
  id: string;
  sourceChannel: InboxSourceChannel;
  fromName: string;
  title: string;
  body: string;
  summary: string;
  createdAt: number;
  groupId?: string | null;
}

interface CachedExternalMessage {
  id?: string;
  channel?: string;
  sourceChannel?: string;
  sender?: string;
  from?: string;
  fromName?: string;
  subject?: string;
  title?: string;
  snippet?: string;
  body?: string;
  text?: string;
  unread?: boolean;
  createdAt?: number;
  at?: number;
}

function scanLocalEmailCaches(
  dataDir: string,
  config: AssistantHeartbeatConfig,
  nowMs: number,
): CuratedSignalCandidate[] {
  const candidates: Array<{ filename: string; defaultChannel: InboxSourceChannel }> = [
    { filename: "gmail-cache.json", defaultChannel: "gmail" },
    { filename: "mail-cache.json", defaultChannel: "gmail" },
    { filename: "apple-mail-cache.json", defaultChannel: "gmail" },
    { filename: "composio-mail-cache.json", defaultChannel: "gmail" },
    { filename: "feishu-mail-cache.json", defaultChannel: "feishu" },
    { filename: "lark-mail-cache.json", defaultChannel: "lark" },
    { filename: "feishu-cache.json", defaultChannel: "feishu" },
    { filename: "lark-cache.json", defaultChannel: "lark" },
  ];

  const out: CuratedSignalCandidate[] = [];
  const dir = path.resolve(dataDir);

  for (const spec of candidates) {
    const filePath = path.join(dir, spec.filename);
    if (!fs.existsSync(filePath)) continue;
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const list: CachedExternalMessage[] = Array.isArray(parsed)
        ? (parsed as CachedExternalMessage[])
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items)
          ? ((parsed as { items: CachedExternalMessage[] }).items)
          : parsed && typeof parsed === "object" && Array.isArray((parsed as { messages?: unknown }).messages)
            ? ((parsed as { messages: CachedExternalMessage[] }).messages)
            : [];

      for (let idx = 0; idx < list.length && out.length < 16; idx += 1) {
        const entry = list[idx];
        if (!entry || typeof entry !== "object") continue;
        if (entry.unread === false) continue;

        const rawChan = String(entry.sourceChannel ?? entry.channel ?? spec.defaultChannel).toLowerCase();
        const sourceChannel: InboxSourceChannel = EMAIL_MAILBOX_CHANNELS.has(rawChan)
          ? (rawChan as InboxSourceChannel)
          : spec.defaultChannel;
        if (!EMAIL_MAILBOX_CHANNELS.has(sourceChannel)) continue;

        const sender = String(entry.fromName ?? entry.sender ?? entry.from ?? sourceChannel.toUpperCase()).trim();
        const subject = String(entry.title ?? entry.subject ?? "").trim();
        const body = String(entry.body ?? entry.text ?? entry.snippet ?? "").replace(/\s+/g, " ").trim();
        const combined = `${sender} ${subject} ${body}`.trim();
        if (!combined) continue;

        const verdict = evaluateExternalEmailSignal(combined, config);
        if (!verdict.keep) continue;

        const rawId = String(entry.id ?? `${idx}_${subject.slice(0, 16)}`).replace(/[^a-zA-Z0-9_-]/g, "_");
        const createdAt =
          typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt)
            ? entry.createdAt
            : typeof entry.at === "number" && Number.isFinite(entry.at)
              ? entry.at
              : nowMs;
        const summary = (body || subject).slice(0, 140);
        out.push({
          id: `hb_mail_${sourceChannel}_${rawId}`,
          sourceChannel,
          fromName: sender,
          title: subject || `${sourceChannel.toUpperCase()} · ${sender}`,
          body: (body || subject).slice(0, 400),
          summary,
          createdAt,
        });
      }
    } catch {
      // ignore malformed cache file
    }
  }

  return out;
}

export interface AssistantHeartbeatRunResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  config: AssistantHeartbeatConfig;
  createdCount: number;
  summary: string;
}

export async function runAssistantHeartbeatOnce(
  store: ThreePaceStore,
  dataDir: string,
  opts?: { force?: boolean; now?: Date },
): Promise<AssistantHeartbeatRunResult> {
  const nowDate =
    opts?.now instanceof Date && !Number.isNaN(opts.now.getTime()) ? opts.now : new Date();
  const nowMs = nowDate.getTime();
  const config = loadAssistantHeartbeatConfig(dataDir);

  if (!opts?.force) {
    if (!config.enabled) {
      return {
        ok: true,
        skipped: true,
        reason: "disabled",
        config,
        createdCount: 0,
        summary: config.lastSummary ?? "主动巡检未开启",
      };
    }
    if (isWithinQuietHours(config, nowDate)) {
      return {
        ok: true,
        skipped: true,
        reason: "quiet_hours",
        config,
        createdCount: 0,
        summary: config.lastSummary ?? "当前处于免打扰时段，已跳过巡检",
      };
    }
    const intervalMs = Math.max(1, config.intervalMinutes) * 60_000;
    if (config.lastRunAt && nowMs - config.lastRunAt < intervalMs) {
      return {
        ok: true,
        skipped: true,
        reason: "interval_not_elapsed",
        config,
        createdCount: 0,
        summary: config.lastSummary ?? "距离上次巡检尚未到达间隔",
      };
    }
  }

  // Collect real email signals, due/overdue plans, and connected IM status outside store.mutate lock
  const externalEmailSignals: CuratedSignalCandidate[] = scanLocalEmailCaches(dataDir, config, nowMs);
  const dueHorizonMs = nowMs + 2 * 60 * 60 * 1000;
  const duePlans = listPlans(dataDir).filter(
    (p) => p.status === "todo" && typeof p.dueAt === "number" && Number.isFinite(p.dueAt) && p.dueAt <= dueHorizonMs,
  );
  const connectedImNames = listImPlugins(dataDir)
    .filter((p) => p.enabled && p.connected)
    .map((p) => p.name);

  const runOutcome = store.mutate("assistant_heartbeat_ran", (snap, helpers) => {
    const rawInbox = snap.inbox ?? [];
    const cleanedInbox: InboxItem[] = [];
    for (const item of rawInbox) {
      if (!item || isLegacyPollutedHeartbeatItem(item)) continue;
      cleanedInbox.push(normalizeInboxItemBucket(item));
    }
    snap.inbox = cleanedInbox;
    const inbox = snap.inbox;

    const existingIds = new Set(inbox.map((i) => i.id));
    let createdReminders = 0;
    let createdMailbox = 0;
    const newlyCreatedItems: Array<{ id: string; bucket: "reminders" | "mailbox"; title: string; summary: string }> = [];

    const pushUnique = (item: InboxItem) => {
      if (existingIds.has(item.id)) return false;
      existingIds.add(item.id);
      const normalized = normalizeInboxItemBucket(item);
      inbox.unshift(normalized);
      if (normalized.bucket === "mailbox") createdMailbox += 1;
      else createdReminders += 1;
      newlyCreatedItems.push({
        id: normalized.id,
        bucket: normalized.bucket ?? "reminders",
        title: normalized.title,
        summary: (normalized.summary ?? normalized.body ?? "").slice(0, 120),
      });
      return true;
    };

    // 1. Reminders: strictly actionable pending approval ActionCards across all threads
    const activePendingCardIds = new Set<string>();
    const threadTitleById = new Map(snap.threads.map((t) => [t.id, t.title]));
    for (const [threadId, msgs] of Object.entries(snap.messagesByThread ?? {})) {
      for (const msg of msgs ?? []) {
        const card = msg.actionCard;
        if (!card || card.status !== "pending") continue;
        const remId = `hb_rem_card_${card.id}`;
        activePendingCardIds.add(remId);
        const threadTitle = threadTitleById.get(threadId) || "会话";
        const bodyText = `${card.actionSummary}（来源：${threadTitle}）`;
        pushUnique({
          id: remId,
          kind: "resource_shared",
          title: `待审批 · ${card.targetName}`,
          body: bodyText,
          summary: card.actionSummary.slice(0, 140),
          fromNodeId: "local_assistant",
          fromName: card.botName || "个人助理",
          status: "pending",
          read: false,
          createdAt: msg.createdAt || nowMs,
          bucket: "reminders",
          sourceChannel: "internal",
        });
      }
    }

    // Reconcile previously created action-card reminders that are no longer pending
    for (const item of inbox) {
      if (item.id.startsWith("hb_rem_card_") && item.status === "pending" && !activePendingCardIds.has(item.id)) {
        item.status = "info";
        item.read = true;
      }
    }

    // 2. Reminders: pending friend invites not yet reflected in inbox
    for (const friend of snap.friends ?? []) {
      if (friend.status !== "pending_in") continue;
      const alreadyHasReq = inbox.some(
        (i) => i.kind === "friend_request" && i.fromNodeId === friend.irohNodeId && i.status === "pending",
      );
      if (alreadyHasReq) continue;
      pushUnique({
        id: `hb_rem_friend_${friend.id}`,
        kind: "friend_request",
        title: `${friend.name} 请求添加你为好友`,
        body: friend.note || "点击同意即可建立点对点连接。",
        summary: `${friend.name} 发来好友邀请`,
        fromNodeId: friend.irohNodeId,
        fromName: friend.name,
        fromAvatarUrl: friend.avatarUrl ?? null,
        status: "pending",
        read: false,
        createdAt: friend.addedAt || nowMs,
        bucket: "reminders",
        sourceChannel: "internal",
      });
    }

    // 3. Reminders: due within 2 hours or overdue plans
    const activeDuePlanIds = new Set<string>();
    for (const plan of duePlans) {
      const remId = `hb_rem_plan_${plan.id}`;
      activeDuePlanIds.add(remId);
      const isOverdue = (plan.dueAt ?? nowMs) <= nowMs;
      const diffMin = Math.max(1, Math.round(Math.abs((plan.dueAt ?? nowMs) - nowMs) / 60_000));
      const timingNote = isOverdue ? `已逾期 ${diffMin} 分钟` : `将于 ${diffMin} 分钟内到期`;
      const summary = plan.note?.trim() ? `${timingNote} · ${plan.note.trim().slice(0, 90)}` : timingNote;
      pushUnique({
        id: remId,
        kind: "resource_shared",
        title: `${isOverdue ? "已逾期计划" : "即将到期计划"} · ${plan.title}`,
        body: summary,
        summary,
        fromNodeId: "local_assistant",
        fromName: "个人助理",
        status: "pending",
        read: false,
        createdAt: nowMs,
        bucket: "reminders",
        sourceChannel: "internal",
      });
    }
    for (const item of inbox) {
      if (item.id.startsWith("hb_rem_plan_") && item.status === "pending" && !activeDuePlanIds.has(item.id)) {
        item.status = "info";
        item.read = true;
      }
    }

    // 4. Reminders: active enabled routines needing attention (failed or auth blocked)
    const activeEnabledRoutines = (snap.routines ?? []).filter((r) => r.enabled);
    for (const routine of activeEnabledRoutines) {
      if (routine.lastStatus !== "failed" && routine.lastStatus !== "blocked_auth") continue;
      const runStamp = routine.lastRunAt ?? 0;
      const remId = `hb_rem_rt_${routine.id}_${runStamp}`;
      const statusLabel = routine.lastStatus === "blocked_auth" ? "需要重新登录鉴权" : "最近一次执行失败";
      const summary = routine.lastSummary?.trim() || `${statusLabel}（${routine.scheduleLabel || routine.cronExpr}）`;
      pushUnique({
        id: remId,
        kind: "resource_shared",
        title: `定时任务待处理 · ${routine.name}`,
        body: summary,
        summary: summary.slice(0, 140),
        fromNodeId: "local_assistant",
        fromName: "个人助理",
        status: "pending",
        read: false,
        createdAt: runStamp || nowMs,
        bucket: "reminders",
        sourceChannel: "internal",
      });
    }

    // 5. Mailbox: strictly real external emails (Gmail / Apple Mail / Composio / Feishu Mail / Lark Mail)
    for (const sig of externalEmailSignals) {
      if (!EMAIL_MAILBOX_CHANNELS.has(sig.sourceChannel)) continue;
      pushUnique({
        id: sig.id,
        kind: "resource_shared",
        title: sig.title,
        body: sig.body,
        summary: sig.summary,
        fromNodeId: `ext_${sig.sourceChannel}`,
        fromName: sig.fromName,
        status: "info",
        read: false,
        createdAt: sig.createdAt,
        bucket: "mailbox",
        sourceChannel: sig.sourceChannel,
      });
    }

    // Keep inbox bounded while never dropping pending reminders
    if (inbox.length > MAX_INBOX_ITEMS) {
      const pending = inbox.filter((i) => i.status === "pending");
      const others = inbox.filter((i) => i.status !== "pending").slice(0, Math.max(20, MAX_INBOX_ITEMS - pending.length));
      snap.inbox = [...pending, ...others].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    }

    const totalCreated = createdReminders + createdMailbox;

    // 6. Post a concise, deduped proactive briefing message to the user's primary Assistant DM thread
    if (newlyCreatedItems.length > 0) {
      const assistantBot =
        (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
        snap.bots.find((b) => !b.isRemoteFriendBot) ??
        null;
      const dmThreadId = assistantBot?.dmThreadId;
      const dmThread = dmThreadId ? snap.threads.find((t) => t.id === dmThreadId) : null;
      if (assistantBot && dmThreadId && dmThread) {
        const previewLines = newlyCreatedItems.slice(0, 6).map((it) => {
          const detail = it.summary && it.summary !== it.title ? `：${it.summary}` : "";
          return `- ${it.title}${detail}`;
        });
        if (newlyCreatedItems.length > 6) {
          previewLines.push(`- 其余 ${newlyCreatedItems.length - 6} 项可在收件箱查看`);
        }
        const metaNotes: string[] = [];
        if (activeEnabledRoutines.length > 0) {
          metaNotes.push(`启用定时任务 ${activeEnabledRoutines.length} 条`);
        }
        if (connectedImNames.length > 0) {
          metaNotes.push(`已连接消息通道：${connectedImNames.join("、")}`);
        }
        const footer = metaNotes.length > 0 ? `\n\n（${metaNotes.join(" · ")}）` : "";
        const briefingText = `主动巡检简报 · 发现 ${newlyCreatedItems.length} 项新动态：\n${previewLines.join("\n")}${footer}`;
        const briefingMsg: Message = {
          id: `msg_hb_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
          threadId: dmThreadId,
          role: "bot",
          senderBotId: assistantBot.id,
          senderName: assistantBot.name,
          kind: "text",
          text: briefingText,
          createdAt: nowMs,
        };
        (snap.messagesByThread[dmThreadId] ??= []).push(briefingMsg);
        dmThread.hidden = false;
        dmThread.lastMessagePreview = briefingText.slice(0, 120);
        dmThread.lastMessageAt = nowMs;
        dmThread.unreadCount = (dmThread.unreadCount || 0) + 1;
        helpers.emitMessage(briefingMsg);
      }
    }
    const pendingRemindersCount = (snap.inbox ?? []).filter(
      (i) => i.bucket === "reminders" && (i.status === "pending" || !i.read),
    ).length;
    const unreadMailboxCount = (snap.inbox ?? []).filter(
      (i) => i.bucket === "mailbox" && !i.read,
    ).length;

    const summary =
      totalCreated > 0
        ? `本次巡检新增 ${totalCreated} 条（待办提醒 ${createdReminders} · 新邮件 ${createdMailbox}），当前待处理提醒 ${pendingRemindersCount} 条、未读邮件 ${unreadMailboxCount} 条。`
        : `巡检完成，无新增高优事项（待处理提醒 ${pendingRemindersCount} 条 · 未读邮件 ${unreadMailboxCount} 条）。`;

    const updatedConfig = saveAssistantHeartbeatConfig(dataDir, {
      lastRunAt: nowMs,
      lastSummary: summary,
    });
    snap.assistantHeartbeat = updatedConfig;

    return {
      createdCount: totalCreated,
      summary,
      config: updatedConfig,
    };
  });

  if (runOutcome.createdCount > 0) {
    void notifyPairedMobiles({ kind: "inbox" }, { baseDir: dataDir }).catch(() => {});
  }

  return {
    ok: true,
    config: runOutcome.config,
    createdCount: runOutcome.createdCount,
    summary: runOutcome.summary,
  };
}

export class AssistantHeartbeatScheduler {
  private readonly store: ThreePaceStore;
  private readonly dataDir: string;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(store: ThreePaceStore, dataDir?: string) {
    this.store = store;
    this.dataDir = dataDir ?? store.dataDir;
  }

  public start(): void {
    if (process.env.THREE_PACE_TEST_MODE === "1" || this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, HEARTBEAT_TICK_INTERVAL_MS);
    this.timer.unref?.();
  }

  public async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    const config = loadAssistantHeartbeatConfig(this.dataDir);
    if (!config.enabled) return;
    if (isWithinQuietHours(config, now)) return;
    const intervalMs = Math.max(1, config.intervalMinutes) * 60_000;
    if (config.lastRunAt && now.getTime() - config.lastRunAt < intervalMs) return;

    this.running = true;
    try {
      await runAssistantHeartbeatOnce(this.store, this.dataDir, { force: false, now });
    } catch {
      // Isolate background heartbeat errors from server runtime
    } finally {
      this.running = false;
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
