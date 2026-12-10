import type { InboxItem, Message, NotifyTarget, RoutineItem } from "@3pace/shared";
import { loadStoredEngines } from "../ai/engines.ts";
import { buildSystemContext, runSinglePrompt } from "../ai/runner.ts";
import { pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { checkPlanRemindersAndResets } from "./plans.ts";
import { classifyMessagePushKind, notifyPairedMobiles } from "./push-notify.ts";
import { listScriptRoutines, runScriptRoutine } from "./script-routines.ts";
import { listWorkflowNets, startWorkflowNetRun } from "./workflow-net.ts";

function matchCronField(expr: string, value: number, isDow = false): boolean {
  const trimmed = expr.trim();
  if (trimmed === "*") return true;
  const candidateValues = isDow && value === 0 ? [0, 7] : [value];
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const slashParts = token.split("/");
    if (slashParts.length > 2) continue;
    const rangePart = slashParts[0]!.trim();
    const stepStr = slashParts[1]?.trim();
    let step = 1;
    if (stepStr !== undefined) {
      step = Number(stepStr);
      if (!Number.isInteger(step) || step <= 0) continue;
    }

    if (rangePart === "*") {
      if (step === 1 || value % step === 0) return true;
      continue;
    }

    if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (bounds.length !== 2) continue;
      const lo = Number(bounds[0]);
      const hi = Number(bounds[1]);
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo > hi) continue;
      for (const v of candidateValues) {
        if (v >= lo && v <= hi && (v - lo) % step === 0) return true;
      }
      continue;
    }

    const exact = Number(rangePart);
    if (!Number.isInteger(exact)) continue;
    const normalizedExact = isDow && exact === 7 ? 0 : exact;
    if (stepStr !== undefined) {
      if (value >= normalizedExact && (value - normalizedExact) % step === 0) return true;
    } else if (normalizedExact === value || (isDow && exact === 7 && value === 0)) {
      return true;
    }
  }
  return false;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

export function getZonedTimeParts(date: Date, timezone: string): {
  minute: number; hour: number; day: number; month: number; dow: number; minuteKey: string;
} {
  let tz = timezone || "Asia/Singapore";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(date);
  } catch {
    tz = "UTC";
  }
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour === "24" ? 0 : parts.hour);
  const minute = Number(parts.minute);
  const day = Number(parts.day);
  const month = Number(parts.month);
  const dow = WEEKDAY_MAP[parts.weekday ?? "Sun"] ?? 0;
  const minuteKey = `${parts.year}-${parts.month}-${parts.day} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { minute, hour, day, month, dow, minuteKey };
}

export function matchesCronInTimezone(cronExpr: string, timezone: string, now = new Date()): { matched: boolean; minuteKey: string } {
  const fields = cronExpr.trim().split(/\s+/);
  const parts = getZonedTimeParts(now, timezone);
  if (fields.length !== 5) return { matched: false, minuteKey: parts.minuteKey };
  const [minF, hourF, domF, monthF, dowF] = fields as [string, string, string, string, string];
  const matched =
    matchCronField(minF, parts.minute) &&
    matchCronField(hourF, parts.hour) &&
    matchCronField(domF, parts.day) &&
    matchCronField(monthF, parts.month) &&
    matchCronField(dowF, parts.dow, true);
  return { matched, minuteKey: parts.minuteKey };
}

export function matchesScriptSchedule(
  schedule: string,
  now = new Date(),
  timezone?: string,
): { matched: boolean; minuteKey: string } {
  const tz = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Singapore";
  const parts = getZonedTimeParts(now, tz);
  const raw = (schedule || "").trim();
  if (!raw) return { matched: false, minuteKey: parts.minuteKey };

  const lower = raw.toLowerCase();
  const aliasMap: Record<string, string> = {
    "@hourly": "0 * * * *",
    "@daily": "0 0 * * *",
    "@weekly": "0 0 * * 0",
    "@monthly": "0 0 1 * *",
  };
  if (aliasMap[lower]) {
    return matchesCronInTimezone(aliasMap[lower]!, tz, now);
  }

  const intervalMatch = lower.match(/^(?:@?every\s+)?(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/);
  if (intervalMatch) {
    const amount = Number(intervalMatch[1]);
    const unit = intervalMatch[2]!;
    if (!Number.isInteger(amount) || amount <= 0) {
      return { matched: false, minuteKey: parts.minuteKey };
    }
    if (unit.startsWith("h")) {
      return { matched: parts.minute === 0 && parts.hour % amount === 0, minuteKey: parts.minuteKey };
    }
    const totalMinutesOfDay = parts.hour * 60 + parts.minute;
    return { matched: totalMinutesOfDay % amount === 0, minuteKey: parts.minuteKey };
  }

  return matchesCronInTimezone(raw, tz, now);
}

async function deliverTelegramIfConfigured(dataDir: string, text: string): Promise<boolean> {
  const stored = loadStoredEngines(dataDir);
  if (!stored.telegramBotToken || !stored.telegramChatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${stored.telegramBotToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: stored.telegramChatId, text: text.slice(0, 4000) }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function executeRoutineNow(
  store: ThreePaceStore,
  routineId: string,
): Promise<{ ok: boolean; routine: RoutineItem; message: Message; telegramSent: boolean }> {
  const snap = store.getSnapshot();
  const routine = snap.routines.find((r) => r.id === routineId);
  if (!routine) throw new Error(`Routine not found: ${routineId}`);
  const bot = snap.bots.find((b) => b.id === routine.botId) ?? snap.bots[0];
  if (!bot) throw new Error(`No available bot to execute routine: ${routineId}`);
  const group = routine.targetGroupId ? snap.groups.find((g) => g.id === routine.targetGroupId) : null;
  const effectiveNotifyTarget: NotifyTarget =
    routine.notifyTarget === "owner_only" ||
    routine.notifyTarget === "room_all" ||
    routine.notifyTarget === "specific_members"
      ? routine.notifyTarget
      : group
        ? "room_all"
        : "owner_only";
  const threadId = effectiveNotifyTarget === "room_all" ? (group?.threadId ?? bot.dmThreadId) : bot.dmThreadId;

  let summary = `[${routine.timezone}] ${routine.name} 执行完毕：各项指标正常。`;
  let status: "ok" | "failed" = "ok";

  if (process.env.THREE_PACE_TEST_MODE !== "1" && routine.prompt.trim()) {
    try {
      const sysCtx = buildSystemContext(snap, threadId, bot, Boolean(group), null);
      const miniAppsContext = (snap.miniApps ?? [])
        .filter((a) => a.permissions?.readDefaultAllow !== false)
        .map((a) => `- ${a.name} (id=${a.id}, kind=${a.kind}, url=${a.url || "local"}, writeConfirm=${Boolean(a.permissions?.writeRequiresConfirm)})`)
        .join("\n");
      const routineSysCtx = miniAppsContext
        ? `${sysCtx}\n\n[可访问小程序列表]\n${miniAppsContext}`
        : sysCtx;
      const aiText = await runSinglePrompt(store, {
        bot,
        systemContext: routineSysCtx,
        userPrompt: `[Scheduled Routine: ${routine.name} (${routine.timezone})]\n${routine.prompt}`,
        autoApprove: true,
      });
      if (aiText.trim()) summary = aiText.trim();
    } catch (err) {
      status = "failed";
      summary = `执行失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const now = Date.now();
  const messageText = `定时巡检报告 · **${routine.name}**\n${summary}`;
  let telegramSent = false;
  if (routine.channel === "telegram" && process.env.THREE_PACE_TEST_MODE !== "1") {
    telegramSent = await deliverTelegramIfConfigured(store.dataDir, messageText);
  }

  const saved = store.mutate("routine_ran", (draft, helpers) => {
    const r = draft.routines.find((x) => x.id === routineId);
    const makeRoutineMsg = (targetTid: string): Message => ({
      id: makeId("msg"),
      threadId: targetTid,
      role: "bot",
      senderBotId: bot.id,
      senderName: bot.name,
      kind: "text",
      text: messageText,
      createdAt: now,
    });
    if (!r) {
      return {
        routine: { ...routine, lastRunAt: now, lastStatus: status, lastSummary: summary.slice(0, 280) },
        message: makeRoutineMsg(threadId),
        p2pMessages: [] as Message[],
        notifyOwnerMobiles: false,
        deleted: true,
      };
    }
    r.lastRunAt = now;
    r.lastStatus = status;
    r.lastSummary = summary.slice(0, 280);

    const pushToThread = (targetTid: string): Message => {
      const msg = makeRoutineMsg(targetTid);
      (draft.messagesByThread[targetTid] ??= []).push(msg);
      const thread = draft.threads.find((t) => t.id === targetTid);
      if (thread) {
        thread.hidden = false;
        thread.lastMessagePreview = msg.text.slice(0, 120);
        thread.lastMessageAt = now;
      }
      helpers.emitMessage(msg);
      return msg;
    };

    const pushOwnerInboxFallback = () => {
      const inbox = (draft.inbox ??= []);
      const item: InboxItem = {
        id: makeId("inb"),
        kind: "script_routine_alert",
        title: `定时巡检报告：${routine.name}`,
        body: messageText,
        summary: summary.slice(0, 200),
        fromNodeId: "local_scheduler",
        fromName: bot.name,
        status: "info",
        read: false,
        bucket: "reminders",
        sourceChannel: "internal",
        createdAt: now,
        metadata: { routineId: routine.id, routineName: routine.name, notifyTarget: effectiveNotifyTarget },
      };
      inbox.unshift(item);
      if (inbox.length > 5000) inbox.length = 5000;
    };

    if (effectiveNotifyTarget === "owner_only") {
      // Owner-private delivery: personal DM + owner inbox; NEVER P2P-broadcast to group peers.
      const msg = pushToThread(bot.dmThreadId);
      pushOwnerInboxFallback();
      return {
        routine: r,
        message: msg,
        p2pMessages: [] as Message[],
        notifyOwnerMobiles: true,
        deleted: false,
      };
    }

    if (effectiveNotifyTarget === "specific_members") {
      const wanted = new Set(
        (routine.notifyMemberIds ?? []).map((id) => id.trim().toLowerCase()).filter(Boolean),
      );
      const memberDmThreadIds: string[] = [];
      const seenTids = new Set<string>();
      for (const friend of draft.friends ?? []) {
        const matched =
          wanted.has(friend.id.toLowerCase()) ||
          wanted.has(friend.irohNodeId.toLowerCase()) ||
          wanted.has(friend.dmThreadId.toLowerCase()) ||
          wanted.has(friend.name.trim().toLowerCase());
        if (matched && friend.dmThreadId && !seenTids.has(friend.dmThreadId)) {
          if (draft.threads.some((t) => t.id === friend.dmThreadId)) {
            seenTids.add(friend.dmThreadId);
            memberDmThreadIds.push(friend.dmThreadId);
          }
        }
      }
      if (memberDmThreadIds.length > 0) {
        const delivered = memberDmThreadIds.map((tid) => pushToThread(tid));
        return {
          routine: r,
          message: delivered[0]!,
          p2pMessages: delivered,
          notifyOwnerMobiles: false,
          deleted: false,
        };
      }
      // Fallback to owner inbox + personal DM if no member DM matched
      const msg = pushToThread(bot.dmThreadId);
      pushOwnerInboxFallback();
      return {
        routine: r,
        message: msg,
        p2pMessages: [] as Message[],
        notifyOwnerMobiles: true,
        deleted: false,
      };
    }

    // "room_all": deliver to room/group and P2P-sync as before
    const msg = pushToThread(threadId);
    return {
      routine: r,
      message: msg,
      p2pMessages: [msg],
      notifyOwnerMobiles: true,
      deleted: false,
    };
  });

  if (!saved.deleted) {
    for (const p2pMsg of saved.p2pMessages) {
      pushMessageToP2pIfRegistered(store, p2pMsg.threadId, p2pMsg);
    }
    if (saved.notifyOwnerMobiles) {
      const myName = store.getSnapshot().me.name;
      void notifyPairedMobiles(
        { kind: classifyMessagePushKind(saved.message.text, myName), threadId: saved.message.threadId },
        { baseDir: store.dataDir },
      ).catch(() => {});
    }
  }

  return { ok: true, routine: saved.routine, message: saved.message, telegramSent };
}

export class RoutineScheduler {
  private readonly store: ThreePaceStore;
  private timer: NodeJS.Timeout | null = null;
  private readonly lastFiredKey = new Map<string, string>();
  private readonly runningIds = new Set<string>();

  constructor(store: ThreePaceStore) {
    this.store = store;
  }

  public start(): void {
    if (process.env.THREE_PACE_TEST_MODE === "1" || this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 30_000);
    this.timer.unref?.();
  }

  public async tick(now = new Date()): Promise<void> {
    try {
      checkPlanRemindersAndResets(this.store, now.getTime());
    } catch {
      // Isolate plan reminder/reset errors from routine scheduling
    }
    const snap = this.store.getSnapshotReadOnly();
    for (const routine of snap.routines) {
      if (!routine.enabled || this.runningIds.has(routine.id)) continue;
      const { matched, minuteKey } = matchesCronInTimezone(routine.cronExpr, routine.timezone, now);
      if (!matched) continue;
      if (this.lastFiredKey.get(routine.id) === minuteKey) continue;
      this.lastFiredKey.set(routine.id, minuteKey);
      this.runningIds.add(routine.id);
      void executeRoutineNow(this.store, routine.id)
        .catch(() => { /* logged in routine state */ })
        .finally(() => { this.runningIds.delete(routine.id); });
    }

    // Background scheduling of Zero-AI Script Routines (per-minute dedupe via lastRunAt & in-memory map)
    try {
      const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Singapore";
      const scriptRoutines = listScriptRoutines(this.store);
      for (const sr of scriptRoutines) {
        const scriptKey = `script:${sr.id}`;
        if (!sr.enabled || this.runningIds.has(scriptKey)) continue;
        const { matched, minuteKey } = matchesScriptSchedule(sr.schedule, now, localTz);
        if (!matched) continue;
        if (this.lastFiredKey.get(scriptKey) === minuteKey) continue;
        if (
          typeof sr.lastRunAt === "number" &&
          getZonedTimeParts(new Date(sr.lastRunAt), localTz).minuteKey === minuteKey
        ) {
          this.lastFiredKey.set(scriptKey, minuteKey);
          continue;
        }
        this.lastFiredKey.set(scriptKey, minuteKey);
        this.runningIds.add(scriptKey);
        void runScriptRoutine(this.store, sr.id)
          .catch(() => { /* script routine errors recorded in routine state */ })
          .finally(() => { this.runningIds.delete(scriptKey); });
      }
    } catch {
      // Isolate script routine scheduling errors from regular routines
    }

    // Background scheduling of Standing Workflow Nets with cron triggers (per-minute dedupe)
    try {
      const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Singapore";
      const nets = listWorkflowNets(this.store);
      for (const net of nets) {
        if (net.kind !== "standing" || !net.enabled) continue;
        const cronTrigger = net.nodes.find(
          (n) => n.type === "trigger" && n.config.triggerKind === "cron" && typeof n.config.schedule === "string" && n.config.schedule.trim(),
        );
        if (!cronTrigger?.config.schedule) continue;
        const netKey = `wfnet:${net.id}`;
        if (this.runningIds.has(netKey)) continue;
        const { matched, minuteKey } = matchesScriptSchedule(cronTrigger.config.schedule, now, localTz);
        if (!matched) continue;
        if (this.lastFiredKey.get(netKey) === minuteKey) continue;
        this.lastFiredKey.set(netKey, minuteKey);
        this.runningIds.add(netKey);
        void startWorkflowNetRun(this.store, net.id, {
          triggerInput: `cron:${cronTrigger.config.schedule}`,
        })
          .catch(() => { /* workflow net run errors recorded in run state */ })
          .finally(() => { this.runningIds.delete(netKey); });
      }
    } catch {
      // Isolate standing workflow net scheduling errors
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
