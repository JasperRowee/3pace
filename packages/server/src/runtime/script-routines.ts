import { spawn } from "node:child_process";
import fs from "node:fs";
import type {
  ActionCardPayload,
  EventTriggerRule,
  InboxItem,
  Message,
  NotifyTarget,
  ScriptRoutineConfig,
} from "@3pace/shared";
import { dispatchBotToThread, pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { createActionCardAndNeedsYou, makeId } from "../permissions.ts";
import { notifyPairedMobiles } from "./push-notify.ts";

export const SCRIPT_ROUTINES_KV_KEY = "script_routines";
const SCRIPT_ROUTINE_RUNS_KV_KEY = "script_routine_runs";
const SCRIPT_ROUTINE_RUNS_LIMIT = 200;

type ScriptRoutineRun = { routineId: string; startedAt: number; finishedAt: number; exitCode: number };
export const EVENT_TRIGGERS_KV_KEY = "event_triggers";
export const DEFAULT_SCRIPT_ROUTINE_TIMEOUT_MS = 180_000;

export type ExtendedScriptRoutineConfig = ScriptRoutineConfig & {
  miniAppId?: string | null;
  description?: string | null;
  timeoutMs?: number | null;
};

function normalizeNotifyTarget(raw: unknown): NotifyTarget | undefined {
  if (raw === "owner_only" || raw === "room_all" || raw === "specific_members") {
    return raw;
  }
  return undefined;
}

function normalizeNotifyMemberIds(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ids = raw
    .map((x) => (typeof x === "string" ? x.trim() : ""))
    .filter((x) => x.length > 0);
  return Array.from(new Set(ids));
}

function resolveMemberDmThreadIds(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  memberIds: string[] | undefined,
): string[] {
  if (!memberIds || memberIds.length === 0) return [];
  const wanted = new Set(memberIds.map((m) => m.trim().toLowerCase()).filter(Boolean));
  const threadIds = new Set<string>();
  for (const friend of snap.friends ?? []) {
    const matches =
      wanted.has(friend.id.toLowerCase()) ||
      wanted.has(friend.irohNodeId.toLowerCase()) ||
      wanted.has(friend.dmThreadId.toLowerCase()) ||
      wanted.has(friend.name.trim().toLowerCase());
    if (matches && friend.dmThreadId) {
      if (snap.threads.some((t) => t.id === friend.dmThreadId)) {
        threadIds.add(friend.dmThreadId);
      }
    }
  }
  return Array.from(threadIds);
}

export function listScriptRoutines(
  store: ThreePaceStore,
  opts?: { miniAppId?: string | null },
): ExtendedScriptRoutineConfig[] {
  const raw = store.getKv<ExtendedScriptRoutineConfig[]>(SCRIPT_ROUTINES_KV_KEY);
  const items = Array.isArray(raw) ? raw : [];
  const filterMiniAppId = typeof opts?.miniAppId === "string" ? opts.miniAppId.trim() : "";
  if (filterMiniAppId) {
    return items.filter((item) => item.miniAppId === filterMiniAppId);
  }
  return items;
}

function saveScriptRoutines(store: ThreePaceStore, items: ExtendedScriptRoutineConfig[]): void {
  store.setKv(SCRIPT_ROUTINES_KV_KEY, items);
  store.broadcast({ type: "snapshot_updated", reason: "script_routines_updated", at: Date.now() });
}

export function createScriptRoutine(
  store: ThreePaceStore,
  body: Partial<ExtendedScriptRoutineConfig>,
): { ok: boolean; status?: number; error?: string; routine?: ExtendedScriptRoutineConfig } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const command = typeof body.command === "string" ? body.command.trim() : "";
  if (!name) return { ok: false, status: 400, error: "Script routine name is required" };
  if (!command) return { ok: false, status: 400, error: "Script routine command is required" };

  const miniAppId =
    typeof body.miniAppId === "string" && body.miniAppId.trim() ? body.miniAppId.trim() : null;
  const description =
    typeof body.description === "string" && body.description.trim() ? body.description.trim() : null;
  const timeoutMs =
    typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) && body.timeoutMs > 0
      ? Math.round(body.timeoutMs)
      : undefined;

  const routine: ExtendedScriptRoutineConfig = {
    id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : makeId("srtn"),
    name,
    enabled: typeof body.enabled === "boolean" ? body.enabled : true,
    schedule: typeof body.schedule === "string" && body.schedule.trim() ? body.schedule.trim() : "*/15 * * * *",
    command,
    cwd: typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : null,
    ...(miniAppId !== null ? { miniAppId } : {}),
    ...(description !== null ? { description } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    onFailureWakeBotId:
      typeof body.onFailureWakeBotId === "string" && body.onFailureWakeBotId.trim()
        ? body.onFailureWakeBotId.trim()
        : null,
    onFailureThreadId:
      typeof body.onFailureThreadId === "string" && body.onFailureThreadId.trim()
        ? body.onFailureThreadId.trim()
        : null,
    notifyMode: body.notifyMode === "chat_and_wake" ? "chat_and_wake" : "inbox_only",
    ...(normalizeNotifyTarget(body.notifyTarget) ? { notifyTarget: normalizeNotifyTarget(body.notifyTarget) } : {}),
    ...(normalizeNotifyMemberIds(body.notifyMemberIds)
      ? { notifyMemberIds: normalizeNotifyMemberIds(body.notifyMemberIds) }
      : {}),
    ...(typeof body.muted === "boolean" ? { muted: body.muted } : {}),
    lastRunAt: null,
    lastExitCode: null,
    lastOutputSnippet: null,
    createdAt: Date.now(),
  };

  const items = listScriptRoutines(store);
  items.unshift(routine);
  saveScriptRoutines(store, items);
  return { ok: true, routine };
}

export function patchScriptRoutine(
  store: ThreePaceStore,
  id: string,
  body: Partial<ExtendedScriptRoutineConfig>,
): { ok: boolean; status?: number; error?: string; routine?: ExtendedScriptRoutineConfig } {
  const items = listScriptRoutines(store);
  const idx = items.findIndex((r) => r.id === id);
  if (idx === -1) return { ok: false, status: 404, error: `Script routine not found: ${id}` };
  const current = items[idx]!;
  const updated: ExtendedScriptRoutineConfig = {
    ...current,
    ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
    ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
    ...(typeof body.schedule === "string" && body.schedule.trim() ? { schedule: body.schedule.trim() } : {}),
    ...(typeof body.command === "string" && body.command.trim() ? { command: body.command.trim() } : {}),
    ...("cwd" in body ? { cwd: typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : null } : {}),
    ...("miniAppId" in body
      ? { miniAppId: typeof body.miniAppId === "string" && body.miniAppId.trim() ? body.miniAppId.trim() : null }
      : {}),
    ...("description" in body
      ? { description: typeof body.description === "string" && body.description.trim() ? body.description.trim() : null }
      : {}),
    ...("timeoutMs" in body
      ? {
          timeoutMs:
            typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) && body.timeoutMs > 0
              ? Math.round(body.timeoutMs)
              : null,
        }
      : {}),
    ...("onFailureWakeBotId" in body
      ? {
          onFailureWakeBotId:
            typeof body.onFailureWakeBotId === "string" && body.onFailureWakeBotId.trim()
              ? body.onFailureWakeBotId.trim()
              : null,
        }
      : {}),
    ...("onFailureThreadId" in body
      ? {
          onFailureThreadId:
            typeof body.onFailureThreadId === "string" && body.onFailureThreadId.trim()
              ? body.onFailureThreadId.trim()
              : null,
        }
      : {}),
    ...("notifyMode" in body
      ? {
          notifyMode: body.notifyMode === "chat_and_wake" ? "chat_and_wake" : "inbox_only",
        }
      : {}),
    ...("notifyTarget" in body
      ? { notifyTarget: normalizeNotifyTarget(body.notifyTarget) }
      : {}),
    ...("notifyMemberIds" in body
      ? { notifyMemberIds: normalizeNotifyMemberIds(body.notifyMemberIds) ?? [] }
      : {}),
    ...("muted" in body ? { muted: Boolean(body.muted) } : {}),
  };
  items[idx] = updated;
  saveScriptRoutines(store, items);
  return { ok: true, routine: updated };
}

export function deleteScriptRoutine(
  store: ThreePaceStore,
  id: string,
): { ok: boolean; status?: number; error?: string; deletedId?: string } {
  const items = listScriptRoutines(store);
  const next = items.filter((r) => r.id !== id);
  if (next.length === items.length) {
    return { ok: false, status: 404, error: `Script routine not found: ${id}` };
  }
  saveScriptRoutines(store, next);
  return { ok: true, deletedId: id };
}

async function execShellCommandZeroAi(
  command: string,
  cwd?: string | null,
  timeoutMs = DEFAULT_SCRIPT_ROUTINE_TIMEOUT_MS,
): Promise<{ exitCode: number; outputSnippet: string }> {
  return await new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const child = spawn("/bin/sh", ["-lc", command], {
      cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const combined = `${stdout}${stdout && stderr ? "\n" : ""}${stderr}`.trim();
      resolve({
        exitCode,
        outputSnippet: combined.slice(0, 1000),
      });
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore kill failure
      }
      stderr += `\n[timed out after ${timeoutMs}ms]`;
      finish(124);
    }, Math.max(500, timeoutMs));
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 8192) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      stderr += `\n${err.message}`;
      finish(1);
    });
    child.on("close", (code) => {
      finish(typeof code === "number" ? code : 1);
    });
  });
}

export async function runScriptRoutine(
  store: ThreePaceStore,
  id: string,
): Promise<{
  ok: boolean;
  status?: number;
  error?: string;
  routine?: ScriptRoutineConfig;
  exitCode?: number;
  outputSnippet?: string;
  aiTokensUsed?: number;
  wokeBot?: boolean;
  alertMessage?: Message | null;
  inboxItem?: InboxItem | null;
}> {
  const initial = listScriptRoutines(store).find((item) => item.id === id);
  if (!initial) return { ok: false, status: 404, error: `Script routine not found: ${id}` };
  const startedAt = Date.now();

  const effectiveTimeoutMs =
    typeof initial.timeoutMs === "number" && Number.isFinite(initial.timeoutMs) && initial.timeoutMs > 0
      ? initial.timeoutMs
      : DEFAULT_SCRIPT_ROUTINE_TIMEOUT_MS;
  const { exitCode, outputSnippet } = await execShellCommandZeroAi(initial.command, initial.cwd, effectiveTimeoutMs);
  const now = Date.now();
  const runs = store.getKv<ScriptRoutineRun[]>(SCRIPT_ROUTINE_RUNS_KV_KEY);
  store.setKv(SCRIPT_ROUTINE_RUNS_KV_KEY, [
    { routineId: id, startedAt, finishedAt: now, exitCode },
    ...(Array.isArray(runs) ? runs : []),
  ].slice(0, SCRIPT_ROUTINE_RUNS_LIMIT));

  const items = listScriptRoutines(store);
  const idx = items.findIndex((item) => item.id === id && item.createdAt === initial.createdAt);
  if (idx === -1) return { ok: true, exitCode, outputSnippet, aiTokensUsed: 0 };

  const routine = { ...items[idx]!, lastRunAt: now, lastExitCode: exitCode, lastOutputSnippet: outputSnippet };
  items[idx] = routine;
  saveScriptRoutines(store, items);

  let wokeBot = false;
  let alertMessage: Message | null = null;
  let inboxItem: InboxItem | null = null;

  const effectiveNotifyMode: "inbox_only" | "chat_and_wake" =
    routine.notifyMode === "chat_and_wake" ? "chat_and_wake" : "inbox_only";
  const notifyTarget = normalizeNotifyTarget(routine.notifyTarget);

  const deliverOwnerInboxAlert = () => {
    const summaryText = outputSnippet
      ? outputSnippet.slice(0, 300)
      : `脚本退出码 ${exitCode}`;
    const bodyText = [
      `脚本巡检失败：**${routine.name}**（exitCode=${exitCode}）`,
      `命令：\`${initial.command}\``,
      outputSnippet ? `输出摘要：\n${outputSnippet.slice(0, 500)}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    inboxItem = store.mutate("script_routine_inbox_alert", (snap) => {
      const inbox = (snap.inbox ??= []);
      const nextTitle = `脚本巡检异常：${routine.name}（exit ${exitCode}）`;
      const existingIdx = inbox.findIndex(
        (entry) =>
          entry.kind === "script_routine_alert" &&
          (entry.metadata as Record<string, unknown> | undefined)?.routineId === routine.id,
      );
      if (existingIdx >= 0) {
        const existing = inbox[existingIdx]!;
        const prevMeta = (existing.metadata ?? {}) as Record<string, unknown>;
        const prevRepeat =
          typeof prevMeta.repeatCount === "number" && Number.isFinite(prevMeta.repeatCount) && prevMeta.repeatCount >= 1
            ? Math.floor(prevMeta.repeatCount)
            : 1;
        existing.title = nextTitle;
        existing.body = bodyText;
        existing.summary = summaryText;
        existing.createdAt = now;
        existing.read = false;
        existing.status = "info";
        existing.miniAppId = routine.miniAppId ?? null;
        existing.metadata = {
          ...prevMeta,
          routineId: routine.id,
          routineName: routine.name,
          exitCode,
          command: initial.command,
          outputSnippet: outputSnippet.slice(0, 500),
          onFailureThreadId: routine.onFailureThreadId ?? null,
          onFailureWakeBotId: routine.onFailureWakeBotId ?? null,
          miniAppId: routine.miniAppId ?? null,
          repeatCount: prevRepeat + 1,
        };
        if (existingIdx > 0) {
          inbox.splice(existingIdx, 1);
          inbox.unshift(existing);
        }
        return structuredClone(existing);
      }

      const item: InboxItem = {
        id: makeId("inb"),
        kind: "script_routine_alert",
        title: nextTitle,
        body: bodyText,
        summary: summaryText,
        fromNodeId: "local_script_engine",
        fromName: "脚本巡检引擎",
        miniAppId: routine.miniAppId ?? null,
        status: "info",
        read: false,
        bucket: "reminders",
        sourceChannel: "internal",
        createdAt: now,
        metadata: {
          routineId: routine.id,
          routineName: routine.name,
          exitCode,
          command: initial.command,
          outputSnippet: outputSnippet.slice(0, 500),
          onFailureThreadId: routine.onFailureThreadId ?? null,
          onFailureWakeBotId: routine.onFailureWakeBotId ?? null,
          miniAppId: routine.miniAppId ?? null,
          repeatCount: 1,
        },
      };
      inbox.unshift(item);
      if (inbox.length > 5000) {
        inbox.length = 5000;
      }
      return structuredClone(item);
    });

    if (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
      void notifyPairedMobiles(
        {
          kind: "inbox",
          threadId: routine.onFailureThreadId ?? "inbox",
          title: `脚本巡检异常：${routine.name}`,
          body: `exitCode=${exitCode} · ${summaryText.slice(0, 140)}`,
        },
        { baseDir: store.dataDir },
      ).catch(() => {});
    }
  };

  if (routine.muted === true) {
    // Muted script routines still execute and record exitCode/output, but suppress inbox alerts and pushes.
  } else if (exitCode !== 0 && notifyTarget === "owner_only") {
    // Strictly private to owner: inbox + paired mobiles (and optional personal bot DM if chat_and_wake); NEVER P2P-broadcast to group peers.
    deliverOwnerInboxAlert();
    if (effectiveNotifyMode === "chat_and_wake" && routine.onFailureWakeBotId) {
      const wakeBotId = routine.onFailureWakeBotId;
      const posted = store.mutate("script_routine_owner_dm_alert", (snap, helpers) => {
        const bot = snap.bots.find((b) => b.id === wakeBotId);
        if (!bot) return null;
        const dmThread = snap.threads.find((t) => t.id === bot.dmThreadId);
        if (!dmThread) return null;
        const alertText = [
          `@${bot.name} ⚠️ 零 Token 脚本巡检失败：**${routine.name}**（exitCode=${exitCode}）`,
          `命令：\`${initial.command}\``,
          outputSnippet ? `输出摘要：\n\`\`\`\n${outputSnippet.slice(0, 500)}\n\`\`\`` : "",
          "请排查原因并给出修复建议。",
        ]
          .filter(Boolean)
          .join("\n");
        const msg: Message = {
          id: makeId("msg"),
          threadId: dmThread.id,
          role: "system",
          senderName: "脚本巡检引擎",
          kind: "text",
          text: alertText,
          createdAt: now,
        };
        (snap.messagesByThread[dmThread.id] ??= []).push(msg);
        dmThread.hidden = false;
        dmThread.lastMessagePreview = alertText.slice(0, 120);
        dmThread.lastMessageAt = now;
        helpers.emitMessage(msg);
        return { msg: structuredClone(msg), botId: bot.id, threadId: dmThread.id };
      });
      if (posted) {
        wokeBot = true;
        alertMessage = posted.msg;
        if (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
          try {
            dispatchBotToThread(store, {
              fromBotId: posted.botId,
              targetThreadId: posted.threadId,
              text: posted.msg.text,
            });
          } catch {
            // ignore dispatch error
          }
        }
      }
    }
  } else if (exitCode !== 0 && notifyTarget === "specific_members") {
    const postedList = store.mutate("script_routine_member_dm_alert", (snap, helpers) => {
      const dmThreadIds = resolveMemberDmThreadIds(snap, routine.notifyMemberIds);
      if (dmThreadIds.length === 0) return [];
      const alertText = [
        `⚠️ 脚本巡检失败：**${routine.name}**（exitCode=${exitCode}）`,
        `命令：\`${initial.command}\``,
        outputSnippet ? `输出摘要：\n\`\`\`\n${outputSnippet.slice(0, 500)}\n\`\`\`` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const out: Message[] = [];
      for (const dmThreadId of dmThreadIds) {
        const thread = snap.threads.find((t) => t.id === dmThreadId);
        if (!thread) continue;
        const msg: Message = {
          id: makeId("msg"),
          threadId: dmThreadId,
          role: "system",
          senderName: "脚本巡检引擎",
          kind: "text",
          text: alertText,
          createdAt: now,
        };
        (snap.messagesByThread[dmThreadId] ??= []).push(msg);
        thread.hidden = false;
        thread.lastMessagePreview = alertText.slice(0, 120);
        thread.lastMessageAt = now;
        helpers.emitMessage(msg);
        out.push(structuredClone(msg));
      }
      return out;
    });
    if (postedList.length > 0) {
      alertMessage = postedList[0] ?? null;
      for (const msg of postedList) {
        pushMessageToP2pIfRegistered(store, msg.threadId, msg);
      }
    } else {
      // Fallback to owner inbox if no member DM threads matched
      deliverOwnerInboxAlert();
    }
  } else if (exitCode !== 0 && effectiveNotifyMode === "inbox_only" && notifyTarget !== "room_all") {
    deliverOwnerInboxAlert();
  } else if (
    exitCode !== 0 &&
    ((effectiveNotifyMode === "chat_and_wake" && routine.onFailureWakeBotId && routine.onFailureThreadId) ||
      (notifyTarget === "room_all" && routine.onFailureThreadId))
  ) {
    const targetThreadId = routine.onFailureThreadId!;
    const wakeBotId = routine.onFailureWakeBotId;

    const posted = store.mutate("script_routine_failure_alert", (snap, helpers) => {
      const thread = snap.threads.find((t) => t.id === targetThreadId);
      if (!thread) return null;
      const bot = wakeBotId ? snap.bots.find((b) => b.id === wakeBotId) : undefined;
      const botMention = bot ? `@${bot.name} ` : "";
      const alertText = [
        `${botMention}⚠️ 零 Token 脚本巡检失败：**${routine.name}**（exitCode=${exitCode}）`,
        `命令：\`${initial.command}\``,
        outputSnippet ? `输出摘要：\n\`\`\`\n${outputSnippet.slice(0, 500)}\n\`\`\`` : "",
        effectiveNotifyMode === "chat_and_wake" && wakeBotId ? "请排查原因并给出修复建议。" : "",
      ]
        .filter(Boolean)
        .join("\n");
      const msg: Message = {
        id: makeId("msg"),
        threadId: targetThreadId,
        role: "system",
        senderName: "脚本巡检引擎",
        kind: "text",
        text: alertText,
        createdAt: now,
      };
      (snap.messagesByThread[targetThreadId] ??= []).push(msg);
      thread.hidden = false;
      thread.lastMessagePreview = alertText.slice(0, 120);
      thread.lastMessageAt = now;
      helpers.emitMessage(msg);
      return { msg: structuredClone(msg), botId: bot?.id ?? wakeBotId ?? null };
    });

    if (posted) {
      alertMessage = posted.msg;
      pushMessageToP2pIfRegistered(store, targetThreadId, posted.msg);
      if (effectiveNotifyMode === "chat_and_wake" && posted.botId) {
        wokeBot = true;
        if (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
          try {
            dispatchBotToThread(store, {
              fromBotId: posted.botId,
              targetThreadId,
              text: posted.msg.text,
            });
          } catch {
            // ignore dispatch error if bot cannot be woken right now
          }
        }
      }
    } else {
      deliverOwnerInboxAlert();
    }
  } else if (exitCode !== 0 && notifyTarget === "room_all") {
    deliverOwnerInboxAlert();
  }

  return {
    ok: true,
    routine,
    exitCode,
    outputSnippet,
    aiTokensUsed: 0,
    wokeBot,
    alertMessage,
    inboxItem,
  };
}

export function listEventTriggers(store: ThreePaceStore): EventTriggerRule[] {
  const raw = store.getKv<EventTriggerRule[]>(EVENT_TRIGGERS_KV_KEY);
  return Array.isArray(raw) ? raw : [];
}

function saveEventTriggers(store: ThreePaceStore, items: EventTriggerRule[]): void {
  store.setKv(EVENT_TRIGGERS_KV_KEY, items);
  store.broadcast({ type: "snapshot_updated", reason: "event_triggers_updated", at: Date.now() });
}

export function createEventTrigger(
  store: ThreePaceStore,
  body: Partial<EventTriggerRule>,
): { ok: boolean; status?: number; error?: string; trigger?: EventTriggerRule } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const targetThreadId = typeof body.targetThreadId === "string" ? body.targetThreadId.trim() : "";
  if (!name) return { ok: false, status: 400, error: "Event trigger name is required" };
  if (!targetThreadId) return { ok: false, status: 400, error: "targetThreadId is required" };

  const source: EventTriggerRule["source"] =
    body.source === "email" || body.source === "cron" || body.source === "webhook"
      ? body.source
      : "webhook";

  const trigger: EventTriggerRule = {
    id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : makeId("trg"),
    name,
    enabled: typeof body.enabled === "boolean" ? body.enabled : true,
    source,
    matchFilter: typeof body.matchFilter === "string" ? body.matchFilter.trim() : "",
    targetThreadId,
    targetBotId:
      typeof body.targetBotId === "string" && body.targetBotId.trim() ? body.targetBotId.trim() : null,
    skillSlug:
      typeof body.skillSlug === "string" && body.skillSlug.trim() ? body.skillSlug.trim() : null,
    draftWithApproval: body.draftWithApproval === true,
    lastTriggeredAt: null,
    createdAt: Date.now(),
  };

  const items = listEventTriggers(store);
  items.unshift(trigger);
  saveEventTriggers(store, items);
  return { ok: true, trigger };
}

export function patchEventTrigger(
  store: ThreePaceStore,
  id: string,
  body: Partial<EventTriggerRule>,
): { ok: boolean; status?: number; error?: string; trigger?: EventTriggerRule } {
  const items = listEventTriggers(store);
  const idx = items.findIndex((t) => t.id === id);
  if (idx === -1) return { ok: false, status: 404, error: `Event trigger not found: ${id}` };
  const current = items[idx]!;
  const updated: EventTriggerRule = {
    ...current,
    ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
    ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
    ...(body.source === "email" || body.source === "cron" || body.source === "webhook"
      ? { source: body.source }
      : {}),
    ...(typeof body.matchFilter === "string" ? { matchFilter: body.matchFilter.trim() } : {}),
    ...(typeof body.targetThreadId === "string" && body.targetThreadId.trim()
      ? { targetThreadId: body.targetThreadId.trim() }
      : {}),
    ...("targetBotId" in body
      ? {
          targetBotId:
            typeof body.targetBotId === "string" && body.targetBotId.trim()
              ? body.targetBotId.trim()
              : null,
        }
      : {}),
    ...("skillSlug" in body
      ? {
          skillSlug:
            typeof body.skillSlug === "string" && body.skillSlug.trim() ? body.skillSlug.trim() : null,
        }
      : {}),
    ...(typeof body.draftWithApproval === "boolean" ? { draftWithApproval: body.draftWithApproval } : {}),
  };
  items[idx] = updated;
  saveEventTriggers(store, items);
  return { ok: true, trigger: updated };
}

export function deleteEventTrigger(
  store: ThreePaceStore,
  id: string,
): { ok: boolean; status?: number; error?: string; deletedId?: string } {
  const items = listEventTriggers(store);
  const next = items.filter((t) => t.id !== id);
  if (next.length === items.length) {
    return { ok: false, status: 404, error: `Event trigger not found: ${id}` };
  }
  saveEventTriggers(store, next);
  return { ok: true, deletedId: id };
}

export function handleWebhookEventTrigger(
  store: ThreePaceStore,
  id: string,
  input: {
    providedToken?: string | null;
    payload: Record<string, unknown>;
  },
): {
  ok: boolean;
  status?: number;
  error?: string;
  trigger?: EventTriggerRule;
  message?: Message;
  actionCard?: ActionCardPayload | null;
} {
  const items = listEventTriggers(store);
  const idx = items.findIndex((t) => t.id === id);
  if (idx === -1) return { ok: false, status: 404, error: `Event trigger not found: ${id}` };
  const rule = items[idx]!;
  if (!rule.enabled) {
    return { ok: false, status: 403, error: `Event trigger is disabled: ${id}` };
  }

  const filter = (rule.matchFilter ?? "").trim();
  if (filter && filter !== "*") {
    const provided = (input.providedToken ?? "").trim();
    const payloadToken = typeof input.payload.token === "string" ? input.payload.token.trim() : "";
    const tokenMatched = provided === filter || payloadToken === filter;
    if (!tokenMatched) {
      return { ok: false, status: 403, error: "Webhook token mismatch" };
    }
  }

  const now = Date.now();
  rule.lastTriggeredAt = now;
  items[idx] = rule;
  saveEventTriggers(store, items);

  const summary =
    typeof input.payload.summary === "string" && input.payload.summary.trim()
      ? input.payload.summary.trim()
      : typeof input.payload.title === "string" && input.payload.title.trim()
        ? input.payload.title.trim()
        : typeof input.payload.event === "string" && input.payload.event.trim()
          ? input.payload.event.trim()
          : JSON.stringify(input.payload).slice(0, 300);

  const tx = store.mutate("event_trigger_webhook_received", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === rule.targetThreadId);
    if (!thread) {
      return { ok: false as const, status: 404, error: `Target thread not found: ${rule.targetThreadId}` };
    }
    const bot =
      (rule.targetBotId ? snap.bots.find((b) => b.id === rule.targetBotId) : undefined) ??
      snap.bots[0];

    const eventText = [
      `🔔 收到事件触发 · **${rule.name}** (${rule.source})`,
      summary,
      rule.skillSlug ? `关联技能：/${rule.skillSlug}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const msg: Message = {
      id: makeId("msg"),
      threadId: rule.targetThreadId,
      role: "system",
      senderName: `Webhook · ${rule.name}`,
      kind: "text",
      text: eventText,
      createdAt: now,
    };
    (snap.messagesByThread[rule.targetThreadId] ??= []).push(msg);
    thread.hidden = false;
    thread.lastMessagePreview = eventText.slice(0, 120);
    thread.lastMessageAt = now;
    helpers.emitMessage(msg);

    let actionCard: ActionCardPayload | null = null;
    if (rule.draftWithApproval && bot) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId: rule.targetThreadId,
        bot,
        kind: "permission_confirm",
        surface: "browser",
        targetName: `事件触发审批 · ${rule.name}`,
        actionSummary: `已为「${rule.name}」生成外部回复/操作草稿（${summary.slice(0, 120)}），点击一键确认发送或拒绝。`,
      });
      cardRes.card.permissionDomain = "external_comms";
      actionCard = structuredClone(cardRes.card);
    }

    return { ok: true as const, message: structuredClone(msg), actionCard };
  });

  if (!tx.ok) {
    return { ok: false, status: tx.status, error: tx.error };
  }

  return {
    ok: true,
    trigger: rule,
    message: tx.message,
    actionCard: tx.actionCard,
  };
}
