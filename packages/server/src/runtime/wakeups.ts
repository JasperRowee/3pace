import fs from "node:fs";
import path from "node:path";
import type { AgentWakeup, Bot, WakeupTriggerKind } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";

export const MAX_PENDING_WAKEUPS_PER_THREAD = 20;
const MAX_TIMEOUT_MS = 2_147_483_647;
const VALID_TRIGGER_KINDS = new Set<WakeupTriggerKind>([
  "on_bot_complete",
  "on_process_exit",
  "on_file_change",
  "after_delay",
]);

export type WakeupDispatchHandler = (
  store: ThreePaceStore,
  wakeup: AgentWakeup,
  triggerSummary: string,
) => void;

let wakeupDispatcher: WakeupDispatchHandler | null = null;

const activeTimers = new Map<string, ReturnType<typeof setTimeout>>();
const activeWatchers = new Map<string, { watcher: fs.FSWatcher; debounceTimer?: ReturnType<typeof setTimeout> }>();

export function registerWakeupDispatcher(handler: WakeupDispatchHandler | null): void {
  wakeupDispatcher = handler;
}

export interface CreateWakeupInput {
  threadId: string;
  subscriberBotId: string;
  triggerKind: WakeupTriggerKind;
  targetBotId?: string | null;
  targetProcessId?: string | null;
  targetFilePath?: string | null;
  triggerAt?: number | null;
  delaySeconds?: number | null;
  instruction: string;
  createdBy?: "user" | "bot";
  cardMessageId?: string | null;
}

export interface WakeupOpResult {
  ok: boolean;
  wakeup?: AgentWakeup;
  alreadyHandled?: boolean;
  error?: string;
}

function resolveBotByIdOrName(bots: Bot[], idOrName?: string | null): Bot | undefined {
  const raw = typeof idOrName === "string" ? idOrName.trim() : "";
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  return (
    bots.find((b) => b.id === raw) ??
    bots.find((b) => b.name.trim().toLowerCase() === lower)
  );
}

/**
 * Checks whether adding an `on_bot_complete` edge (targetBotId -> subscriberBotId)
 * creates a cycle among pending wakeups in the same thread.
 */
function wouldCreateBotCompleteCycle(
  existingPending: AgentWakeup[],
  threadId: string,
  targetBotId: string,
  subscriberBotId: string,
): boolean {
  if (targetBotId === subscriberBotId) return true;
  const adjacency = new Map<string, string[]>();
  for (const w of existingPending) {
    if (
      w.threadId === threadId &&
      w.status === "pending" &&
      w.triggerKind === "on_bot_complete" &&
      w.targetBotId
    ) {
      const list = adjacency.get(w.targetBotId) ?? [];
      list.push(w.subscriberBotId);
      adjacency.set(w.targetBotId, list);
    }
  }

  // BFS from subscriberBotId: if we can reach targetBotId, adding targetBotId -> subscriberBotId forms a cycle.
  const visited = new Set<string>([subscriberBotId]);
  const queue: string[] = [subscriberBotId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const nextList = adjacency.get(curr);
    if (!nextList) continue;
    for (const next of nextList) {
      if (next === targetBotId) return true;
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

function clearWakeupHandle(wakeupId: string): void {
  const timer = activeTimers.get(wakeupId);
  if (timer) {
    clearTimeout(timer);
    activeTimers.delete(wakeupId);
  }
  const watchEntry = activeWatchers.get(wakeupId);
  if (watchEntry) {
    if (watchEntry.debounceTimer) clearTimeout(watchEntry.debounceTimer);
    try {
      watchEntry.watcher.close();
    } catch {
      // ignore watcher close error
    }
    activeWatchers.delete(wakeupId);
  }
}

function armDelayWatcher(store: ThreePaceStore, wakeup: AgentWakeup): void {
  clearWakeupHandle(wakeup.id);
  if (wakeup.status !== "pending" || wakeup.triggerKind !== "after_delay") return;
  const targetTs = typeof wakeup.triggerAt === "number" && Number.isFinite(wakeup.triggerAt)
    ? wakeup.triggerAt
    : Date.now();
  const delayMs = Math.max(0, targetTs - Date.now());

  if (delayMs > MAX_TIMEOUT_MS) {
    // Re-arm after MAX_TIMEOUT_MS chunk
    const chunkTimer = setTimeout(() => {
      activeTimers.delete(wakeup.id);
      const current = (store.getSnapshotReadOnly().wakeups ?? []).find((w) => w.id === wakeup.id);
      if (current && current.status === "pending") {
        armDelayWatcher(store, current);
      }
    }, MAX_TIMEOUT_MS);
    chunkTimer.unref?.();
    activeTimers.set(wakeup.id, chunkTimer);
    return;
  }

  const timer = setTimeout(() => {
    activeTimers.delete(wakeup.id);
    fireWakeupNow(store, wakeup.id, `定时唤醒已到点 (${new Date().toLocaleTimeString()})`);
  }, delayMs);
  timer.unref?.();
  activeTimers.set(wakeup.id, timer);
}

function armFileWatcher(store: ThreePaceStore, wakeup: AgentWakeup): void {
  clearWakeupHandle(wakeup.id);
  if (wakeup.status !== "pending" || wakeup.triggerKind !== "on_file_change") return;
  const rawPath = wakeup.targetFilePath?.trim();
  if (!rawPath) return;

  const resolved = path.resolve(rawPath);
  const parentDir = path.dirname(resolved);
  const targetBase = path.basename(resolved);
  const watchTarget = fs.existsSync(resolved) ? resolved : (fs.existsSync(parentDir) ? parentDir : null);
  if (!watchTarget) return;

  try {
    const watchingParent = watchTarget !== resolved;
    const watcher = fs.watch(watchTarget, (eventType, filename) => {
      if (watchingParent && filename && String(filename) !== targetBase) {
        return;
      }
      const entry = activeWatchers.get(wakeup.id);
      if (!entry) return;
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
      entry.debounceTimer = setTimeout(() => {
        fireWakeupNow(store, wakeup.id, `文件变更触发 (${eventType}): ${rawPath}`);
      }, 250);
      entry.debounceTimer.unref?.();
    });
    watcher.on("error", () => {
      clearWakeupHandle(wakeup.id);
    });
    watcher.unref?.();
    activeWatchers.set(wakeup.id, { watcher });
  } catch {
    // Path not watchable in current environment; manual fire still works
  }
}

function armWakeupWatcher(store: ThreePaceStore, wakeup: AgentWakeup): void {
  if (wakeup.status !== "pending") return;
  if (wakeup.triggerKind === "after_delay") {
    armDelayWatcher(store, wakeup);
  } else if (wakeup.triggerKind === "on_file_change") {
    armFileWatcher(store, wakeup);
  }
}

export function listWakeups(store: ThreePaceStore, threadId?: string): AgentWakeup[] {
  const all = store.getSnapshotReadOnly().wakeups ?? [];
  if (!threadId?.trim()) return all;
  const tid = threadId.trim();
  return all.filter((w) => w.threadId === tid);
}

export function createWakeup(store: ThreePaceStore, input: CreateWakeupInput): WakeupOpResult {
  const threadId = typeof input.threadId === "string" ? input.threadId.trim() : "";
  const instruction = typeof input.instruction === "string" ? input.instruction.trim() : "";
  const triggerKind = input.triggerKind;

  if (!threadId) {
    return { ok: false, error: "threadId 不能为空" };
  }
  if (!instruction) {
    return { ok: false, error: "instruction 不能为空" };
  }
  if (!VALID_TRIGGER_KINDS.has(triggerKind)) {
    return {
      ok: false,
      error: `无效的触发类型: ${String(triggerKind)}（支持 on_bot_complete / on_process_exit / on_file_change / after_delay）`,
    };
  }

  const created = store.mutate<WakeupOpResult>("wakeup_created", (snap) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) {
      return { ok: false, error: `会话不存在: ${threadId}` };
    }

    const subscriberBot = resolveBotByIdOrName(snap.bots, input.subscriberBotId);
    if (!subscriberBot) {
      return { ok: false, error: `未找到被唤醒的成员: ${input.subscriberBotId}` };
    }

    snap.wakeups ??= [];
    const pendingInThread = snap.wakeups.filter((w) => w.threadId === threadId && w.status === "pending");
    if (pendingInThread.length >= MAX_PENDING_WAKEUPS_PER_THREAD) {
      return {
        ok: false,
        error: `当前会话待触发的唤醒器已达上限（最多 ${MAX_PENDING_WAKEUPS_PER_THREAD} 个），请先取消或触发旧唤醒器。`,
      };
    }

    let targetBotId: string | null = null;
    let targetBotName: string | null = null;
    let targetProcessId: string | null = null;
    let targetFilePath: string | null = null;
    let triggerAt: number | null = null;

    if (triggerKind === "on_bot_complete") {
      const targetBot = resolveBotByIdOrName(snap.bots, input.targetBotId);
      if (!targetBot) {
        return { ok: false, error: `未找到监听目标成员: ${input.targetBotId ?? "(未指定)"}` };
      }
      if (wouldCreateBotCompleteCycle(pendingInThread, threadId, targetBot.id, subscriberBot.id)) {
        return {
          ok: false,
          error: `检测到循环唤醒依赖（${targetBot.name} → ${subscriberBot.name} 将构成死循环），已拒绝创建。`,
        };
      }
      targetBotId = targetBot.id;
      targetBotName = targetBot.name;
    } else if (triggerKind === "on_process_exit") {
      const pid = typeof input.targetProcessId === "string" ? input.targetProcessId.trim() : "";
      if (!pid) {
        return { ok: false, error: "on_process_exit 需要提供 targetProcessId" };
      }
      targetProcessId = pid;
    } else if (triggerKind === "on_file_change") {
      const fp = typeof input.targetFilePath === "string" ? input.targetFilePath.trim() : "";
      if (!fp) {
        return { ok: false, error: "on_file_change 需要提供 targetFilePath" };
      }
      targetFilePath = fp;
    } else if (triggerKind === "after_delay") {
      const now = Date.now();
      if (typeof input.triggerAt === "number" && Number.isFinite(input.triggerAt)) {
        triggerAt = Math.round(input.triggerAt);
      } else if (typeof input.delaySeconds === "number" && Number.isFinite(input.delaySeconds) && input.delaySeconds >= 0) {
        triggerAt = now + Math.round(input.delaySeconds * 1000);
      } else {
        return { ok: false, error: "after_delay 需要提供有效的 triggerAt 或 delaySeconds" };
      }
    }

    const wakeup: AgentWakeup = {
      id: makeId("wkp"),
      threadId,
      subscriberBotId: subscriberBot.id,
      subscriberBotName: subscriberBot.name,
      triggerKind,
      targetBotId,
      targetBotName,
      targetProcessId,
      targetFilePath,
      triggerAt,
      instruction,
      status: "pending",
      createdBy: input.createdBy === "bot" ? "bot" : "user",
      createdAt: Date.now(),
      firedAt: null,
      cardMessageId: input.cardMessageId ?? null,
    };

    snap.wakeups.unshift(wakeup);
    return { ok: true, wakeup };
  });

  if (created.ok && created.wakeup) {
    armWakeupWatcher(store, created.wakeup);
  }
  return created;
}

export function cancelWakeup(store: ThreePaceStore, wakeupId: string): WakeupOpResult {
  const cleanId = wakeupId.trim();
  clearWakeupHandle(cleanId);
  return store.mutate<WakeupOpResult>("wakeup_cancelled", (snap) => {
    const w = (snap.wakeups ?? []).find((item) => item.id === cleanId);
    if (!w) {
      return { ok: false, error: `未找到唤醒器: ${cleanId}` };
    }
    if (w.status !== "pending") {
      return { ok: true, alreadyHandled: true, wakeup: structuredClone(w) };
    }
    w.status = "cancelled";
    return { ok: true, wakeup: structuredClone(w) };
  });
}

export function fireWakeupNow(
  store: ThreePaceStore,
  wakeupId: string,
  triggerSummary?: string,
): WakeupOpResult {
  const cleanId = wakeupId.trim();
  clearWakeupHandle(cleanId);

  const tx = store.mutate<WakeupOpResult>("wakeup_fired", (snap) => {
    const w = (snap.wakeups ?? []).find((item) => item.id === cleanId);
    if (!w) {
      return { ok: false, error: `未找到唤醒器: ${cleanId}` };
    }
    if (w.status !== "pending") {
      return { ok: true, alreadyHandled: true, wakeup: structuredClone(w) };
    }
    w.status = "fired";
    w.firedAt = Date.now();
    return { ok: true, wakeup: structuredClone(w) };
  });

  if (tx.ok && tx.wakeup && !tx.alreadyHandled && wakeupDispatcher) {
    const summary =
      triggerSummary?.trim() ||
      (tx.wakeup.triggerKind === "on_bot_complete"
        ? `成员 ${tx.wakeup.targetBotName || tx.wakeup.targetBotId} 已完成任务`
        : tx.wakeup.triggerKind === "on_process_exit"
          ? `后台进程 ${tx.wakeup.targetProcessId} 已退出`
          : tx.wakeup.triggerKind === "on_file_change"
            ? `文件 ${tx.wakeup.targetFilePath} 已更新`
            : "定时唤醒已触发");
    try {
      wakeupDispatcher(store, tx.wakeup, summary);
    } catch {
      // keep fireWakeupNow resilient even if dispatch fails
    }
  }

  return tx;
}

export function notifyBotCompletedForWakeups(
  store: ThreePaceStore,
  threadId: string,
  completedBotId: string,
  summary: string,
): AgentWakeup[] {
  const pending = (store.getSnapshotReadOnly().wakeups ?? []).filter(
    (w) =>
      w.status === "pending" &&
      w.triggerKind === "on_bot_complete" &&
      w.threadId === threadId &&
      w.targetBotId === completedBotId,
  );
  const fired: AgentWakeup[] = [];
  const clippedSummary = summary.trim().slice(0, 600);
  for (const w of pending) {
    const res = fireWakeupNow(
      store,
      w.id,
      `前置成员 ${w.targetBotName || completedBotId} 已完成工作${clippedSummary ? `，摘要：\n${clippedSummary}` : ""}`,
    );
    if (res.ok && res.wakeup && !res.alreadyHandled) {
      fired.push(res.wakeup);
    }
  }
  return fired;
}

export function notifyProcessExitedForWakeups(
  store: ThreePaceStore,
  processId: string,
  exitCode: number | null,
  tailLogs: string,
): AgentWakeup[] {
  const pending = (store.getSnapshotReadOnly().wakeups ?? []).filter(
    (w) =>
      w.status === "pending" &&
      w.triggerKind === "on_process_exit" &&
      w.targetProcessId === processId,
  );
  const fired: AgentWakeup[] = [];
  const clippedLogs = tailLogs.trim().slice(-800);
  for (const w of pending) {
    const res = fireWakeupNow(
      store,
      w.id,
      `后台进程 ${processId} 已退出（exitCode=${exitCode ?? "unknown"}）${clippedLogs ? `\n尾部日志：\n${clippedLogs}` : ""}`,
    );
    if (res.ok && res.wakeup && !res.alreadyHandled) {
      fired.push(res.wakeup);
    }
  }
  return fired;
}

export function hydrateWakeupWatchers(store: ThreePaceStore): number {
  const pending = (store.getSnapshotReadOnly().wakeups ?? []).filter((w) => w.status === "pending");
  let armed = 0;
  for (const w of pending) {
    if (w.triggerKind === "after_delay" || w.triggerKind === "on_file_change") {
      armWakeupWatcher(store, w);
      armed += 1;
    }
  }
  return armed;
}

export function stopAllWakeupWatchers(): void {
  for (const id of [...activeTimers.keys()]) {
    clearWakeupHandle(id);
  }
  for (const id of [...activeWatchers.keys()]) {
    clearWakeupHandle(id);
  }
}
