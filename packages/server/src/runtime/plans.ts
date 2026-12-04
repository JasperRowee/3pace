import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ThreePaceStore } from "../db.ts";
import { notifyPairedMobiles } from "./push-notify.ts";

export const PLANS_FILENAME = "plans.json";

export type PlanRepeatRule = "none" | "daily" | "weekdays" | "weekly";
export type PlanPriority = "low" | "normal" | "high";
export type PlanStatus = "todo" | "done";

export interface PlanItem {
  id: string;
  title: string;
  note?: string;
  dueAt?: number | null;
  remindBeforeMin?: number | null;
  lastRemindedAt?: number | null;
  repeatRule?: PlanRepeatRule;
  priority: PlanPriority;
  status: PlanStatus;
  linkedBotId?: string | null;
  linkedThreadId?: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
}

export interface CreatePlanInput {
  title: string;
  note?: string;
  dueAt?: number | string | null;
  remindBeforeMin?: number | null;
  repeatRule?: PlanRepeatRule;
  priority?: PlanPriority;
  status?: PlanStatus;
  linkedBotId?: string | null;
  linkedThreadId?: string | null;
}

export interface UpdatePlanPatch {
  title?: string;
  note?: string | null;
  dueAt?: number | string | null;
  remindBeforeMin?: number | null;
  lastRemindedAt?: number | string | null;
  repeatRule?: PlanRepeatRule;
  priority?: PlanPriority;
  status?: PlanStatus;
  linkedBotId?: string | null;
  linkedThreadId?: string | null;
  completedAt?: number | string | null;
}

const VALID_REPEAT_RULES = new Set<PlanRepeatRule>(["none", "daily", "weekdays", "weekly"]);
const VALID_PRIORITIES = new Set<PlanPriority>(["low", "normal", "high"]);
const VALID_STATUSES = new Set<PlanStatus>(["todo", "done"]);

function getPlansFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), PLANS_FILENAME);
}

function makePlanId(): string {
  return `plan_${crypto.randomBytes(5).toString("hex")}`;
}

function normalizeRepeatRule(raw: unknown): PlanRepeatRule {
  if (typeof raw === "string" && VALID_REPEAT_RULES.has(raw as PlanRepeatRule)) {
    return raw as PlanRepeatRule;
  }
  return "none";
}

function normalizePriority(raw: unknown): PlanPriority {
  if (typeof raw === "string" && VALID_PRIORITIES.has(raw as PlanPriority)) {
    return raw as PlanPriority;
  }
  return "normal";
}

function normalizeStatus(raw: unknown): PlanStatus {
  if (typeof raw === "string" && VALID_STATUSES.has(raw as PlanStatus)) {
    return raw as PlanStatus;
  }
  return "todo";
}

function normalizeOptionalTimestamp(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum) && asNum > 0) return Math.floor(asNum);
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
  }
  return null;
}

function normalizeOptionalRemindBeforeMin(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.min(7 * 24 * 60, Math.floor(num));
}

function normalizeOptionalId(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  return str ? str : null;
}

function sanitizeStoredPlan(raw: unknown): PlanItem | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (!id || !title) return null;

  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now();
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt;
  const status = normalizeStatus(obj.status);
  const note = typeof obj.note === "string" && obj.note.trim() ? obj.note.trim() : undefined;
  const dueAt = normalizeOptionalTimestamp(obj.dueAt);
  const remindBeforeMin = normalizeOptionalRemindBeforeMin(obj.remindBeforeMin);
  const lastRemindedAt = normalizeOptionalTimestamp(obj.lastRemindedAt);
  const completedAt =
    status === "done" ? (normalizeOptionalTimestamp(obj.completedAt) ?? updatedAt) : null;

  return {
    id,
    title,
    ...(note !== undefined ? { note } : {}),
    dueAt,
    remindBeforeMin,
    lastRemindedAt,
    repeatRule: normalizeRepeatRule(obj.repeatRule),
    priority: normalizePriority(obj.priority),
    status,
    linkedBotId: normalizeOptionalId(obj.linkedBotId),
    linkedThreadId: normalizeOptionalId(obj.linkedThreadId),
    createdAt,
    updatedAt,
    completedAt,
  };
}

function readPlansFile(dataDir: string): PlanItem[] {
  try {
    const filePath = getPlansFilePath(dataDir);
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const items: PlanItem[] = [];
    for (const entry of parsed) {
      const sanitized = sanitizeStoredPlan(entry);
      if (sanitized) items.push(sanitized);
    }
    return items;
  } catch {
    return [];
  }
}

function writePlansFileAtomic(dataDir: string, plans: PlanItem[]): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getPlansFilePath(dirKey);
  const nonce = crypto.randomBytes(4).toString("hex");
  const tmpPath = path.join(dirKey, `.${PLANS_FILENAME}.${process.pid}.${Date.now()}.${nonce}.tmp`);
  try {
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(plans, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function listPlans(dataDir: string): PlanItem[] {
  return readPlansFile(dataDir);
}

export function getPlan(dataDir: string, id: string): PlanItem | null {
  const trimmed = id.trim();
  if (!trimmed) return null;
  return readPlansFile(dataDir).find((p) => p.id === trimmed) ?? null;
}

export function createPlan(dataDir: string, input: CreatePlanInput): PlanItem {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new Error("Plan title is required");
  }

  const now = Date.now();
  const status = normalizeStatus(input.status);
  const note = typeof input.note === "string" && input.note.trim() ? input.note.trim() : undefined;
  const item: PlanItem = {
    id: makePlanId(),
    title,
    ...(note !== undefined ? { note } : {}),
    dueAt: normalizeOptionalTimestamp(input.dueAt),
    remindBeforeMin: normalizeOptionalRemindBeforeMin(input.remindBeforeMin),
    lastRemindedAt: null,
    repeatRule: normalizeRepeatRule(input.repeatRule),
    priority: normalizePriority(input.priority),
    status,
    linkedBotId: normalizeOptionalId(input.linkedBotId),
    linkedThreadId: normalizeOptionalId(input.linkedThreadId),
    createdAt: now,
    updatedAt: now,
    completedAt: status === "done" ? now : null,
  };

  const existing = readPlansFile(dataDir);
  existing.unshift(item);
  writePlansFileAtomic(dataDir, existing);
  return item;
}

export function updatePlan(dataDir: string, id: string, patch: UpdatePlanPatch): PlanItem | null {
  const trimmed = id.trim();
  if (!trimmed) return null;

  const plans = readPlansFile(dataDir);
  const idx = plans.findIndex((p) => p.id === trimmed);
  if (idx < 0) return null;

  const current = plans[idx]!;
  const now = Date.now();

  const nextTitle =
    patch.title !== undefined
      ? typeof patch.title === "string" && patch.title.trim()
        ? patch.title.trim()
        : current.title
      : current.title;

  let nextNote = current.note;
  if (patch.note === null) {
    nextNote = undefined;
  } else if (typeof patch.note === "string") {
    const trimmedNote = patch.note.trim();
    nextNote = trimmedNote ? trimmedNote : undefined;
  }

  const nextDueAt = patch.dueAt !== undefined ? normalizeOptionalTimestamp(patch.dueAt) : (current.dueAt ?? null);
  const nextRemindBeforeMin =
    patch.remindBeforeMin !== undefined
      ? normalizeOptionalRemindBeforeMin(patch.remindBeforeMin)
      : (current.remindBeforeMin ?? null);
  const nextRepeatRule =
    patch.repeatRule !== undefined ? normalizeRepeatRule(patch.repeatRule) : (current.repeatRule ?? "none");
  const nextPriority = patch.priority !== undefined ? normalizePriority(patch.priority) : current.priority;
  const nextStatus = patch.status !== undefined ? normalizeStatus(patch.status) : current.status;
  const dueAtChanged = patch.dueAt !== undefined && nextDueAt !== (current.dueAt ?? null);
  const remindBeforeChanged =
    patch.remindBeforeMin !== undefined && nextRemindBeforeMin !== (current.remindBeforeMin ?? null);
  const returnedToTodo = nextStatus === "todo" && current.status !== "todo";
  const nextLastRemindedAt =
    patch.lastRemindedAt !== undefined
      ? normalizeOptionalTimestamp(patch.lastRemindedAt)
      : dueAtChanged || remindBeforeChanged || returnedToTodo
        ? null
        : (current.lastRemindedAt ?? null);
  const nextLinkedBotId =
    patch.linkedBotId !== undefined ? normalizeOptionalId(patch.linkedBotId) : (current.linkedBotId ?? null);
  const nextLinkedThreadId =
    patch.linkedThreadId !== undefined ? normalizeOptionalId(patch.linkedThreadId) : (current.linkedThreadId ?? null);

  let nextCompletedAt: number | null = current.completedAt ?? null;
  if (patch.completedAt !== undefined) {
    nextCompletedAt = normalizeOptionalTimestamp(patch.completedAt);
  } else if (patch.status === "done" && current.status !== "done") {
    nextCompletedAt = now;
  } else if (patch.status === "todo") {
    nextCompletedAt = null;
  }

  const updated: PlanItem = {
    id: current.id,
    title: nextTitle,
    ...(nextNote !== undefined ? { note: nextNote } : {}),
    dueAt: nextDueAt,
    remindBeforeMin: nextRemindBeforeMin,
    lastRemindedAt: nextLastRemindedAt,
    repeatRule: nextRepeatRule,
    priority: nextPriority,
    status: nextStatus,
    linkedBotId: nextLinkedBotId,
    linkedThreadId: nextLinkedThreadId,
    createdAt: current.createdAt,
    updatedAt: now,
    completedAt: nextCompletedAt,
  };

  plans[idx] = updated;
  writePlansFileAtomic(dataDir, plans);
  return updated;
}

export function deletePlan(dataDir: string, id: string): boolean {
  const trimmed = id.trim();
  if (!trimmed) return false;

  const plans = readPlansFile(dataDir);
  const next = plans.filter((p) => p.id !== trimmed);
  if (next.length === plans.length) return false;

  writePlansFileAtomic(dataDir, next);
  return true;
}

function localDayStartMs(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function shouldResetRepeatedPlan(plan: PlanItem, now: number): boolean {
  if (plan.status !== "done") return false;
  const rule = plan.repeatRule ?? "none";
  if (rule === "none") return false;
  const refTs = plan.completedAt ?? plan.updatedAt ?? plan.createdAt;
  const refDay = localDayStartMs(refTs);
  const today = localDayStartMs(now);
  if (today <= refDay) return false;
  if (rule === "daily") return true;
  if (rule === "weekdays") {
    const dow = new Date(now).getDay();
    return dow >= 1 && dow <= 5;
  }
  if (rule === "weekly") {
    const diffDays = Math.round((today - refDay) / 86_400_000);
    return diffDays >= 7;
  }
  return false;
}

export function checkPlanRemindersAndResets(
  store: ThreePaceStore,
  now = Date.now(),
): { resetCount: number; remindedCount: number } {
  const plans = readPlansFile(store.dataDir);
  if (plans.length === 0) return { resetCount: 0, remindedCount: 0 };

  let resetCount = 0;
  let remindedCount = 0;
  const todayStart = localDayStartMs(now);
  const remindersToEmit: Array<{
    planId: string;
    title: string;
    dueAt: number;
    remindBeforeMin: number;
    linkedThreadId: string | null;
  }> = [];

  for (const plan of plans) {
    if (shouldResetRepeatedPlan(plan, now)) {
      plan.status = "todo";
      plan.completedAt = null;
      plan.lastRemindedAt = null;
      plan.updatedAt = now;
      if (typeof plan.dueAt === "number" && plan.dueAt > 0 && plan.dueAt < todayStart) {
        const orig = new Date(plan.dueAt);
        const nowDate = new Date(now);
        plan.dueAt = new Date(
          nowDate.getFullYear(),
          nowDate.getMonth(),
          nowDate.getDate(),
          orig.getHours(),
          orig.getMinutes(),
          orig.getSeconds(),
        ).getTime();
      }
      resetCount += 1;
    }

    if (
      plan.status === "todo" &&
      typeof plan.dueAt === "number" &&
      plan.dueAt > 0 &&
      plan.remindBeforeMin !== null &&
      plan.remindBeforeMin !== undefined
    ) {
      const triggerAt = plan.dueAt - plan.remindBeforeMin * 60_000;
      const alreadyReminded = typeof plan.lastRemindedAt === "number" && plan.lastRemindedAt >= triggerAt;
      if (now >= triggerAt && !alreadyReminded) {
        plan.lastRemindedAt = now;
        plan.updatedAt = now;
        remindedCount += 1;
        remindersToEmit.push({
          planId: plan.id,
          title: plan.title,
          dueAt: plan.dueAt,
          remindBeforeMin: plan.remindBeforeMin,
          linkedThreadId: plan.linkedThreadId ?? null,
        });
      }
    }
  }

  if (resetCount > 0 || remindedCount > 0) {
    writePlansFileAtomic(store.dataDir, plans);
  }

  for (const rem of remindersToEmit) {
    store.broadcast({
      type: "plan_reminder",
      planId: rem.planId,
      title: rem.title,
      dueAt: rem.dueAt,
      remindBeforeMin: rem.remindBeforeMin,
      linkedThreadId: rem.linkedThreadId,
      at: now,
    });
    const leadLabel =
      rem.remindBeforeMin === 0 ? "已到计划截止时间" : `距离截止还有 ${rem.remindBeforeMin} 分钟`;
    void notifyPairedMobiles(
      {
        kind: "inbox",
        title: `计划提醒 · ${rem.title}`,
        body: leadLabel,
        ...(rem.linkedThreadId ? { threadId: rem.linkedThreadId } : {}),
      },
      { baseDir: store.dataDir },
    ).catch(() => {});
  }

  return { resetCount, remindedCount };
}
