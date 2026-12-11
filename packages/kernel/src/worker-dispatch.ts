/**
 * @3pace/kernel temp worker dispatch — pure, deterministic tier planner for A2A fan-out.
 * Maps each subtask's declared weight to a WorkerTier, packs tasks into per-tier lanes
 * capped by concurrency limits, and attributes every worker to the chain's initiator bot.
 * No I/O, no clock, no randomness: identical input → identical plan.
 */

import { WORKER_TIERS } from './contracts.ts';
import type { WorkerTier } from './contracts.ts';

export type TierLimits = Readonly<Record<WorkerTier, number>>;

/** Default max concurrent temp workers per tier. Tiers run as independent parallel lanes. */
export const TIER_LIMITS: TierLimits = Object.freeze({ light: 4, standard: 2, heavy: 1 });

/** Declared weight: an explicit tier, or a 1–10 effort score. `null`/invalid → `standard`. */
export type TaskWeight = WorkerTier | number | null;

export interface WorkerTask {
  /** Subtask / workflow node id; unique within one plan. */
  readonly id: string;
  readonly weight: TaskWeight;
}

/** Attribution chain; first non-empty wins: run initiator → net initiator → first group member. */
export interface WorkerAttribution {
  readonly runInitiatorBotId: string | null;
  readonly netInitiatorBotId: string | null;
  readonly groupBotIds: readonly string[];
}

export interface WorkerAssignment {
  readonly taskId: string;
  readonly tier: WorkerTier;
  /** 0-based lane within the tier; always < effective tier limit. */
  readonly slot: number;
  /** 0-based; wave 0 starts immediately, wave n starts when its lane frees. */
  readonly wave: number;
  /** `${tier}:${slot}` — tasks sharing a lane run strictly sequentially. */
  readonly laneKey: string;
  readonly attributedBotId: string;
}

const MIN_WEIGHT = 1;
const LIGHT_MAX_WEIGHT = 3;
const STANDARD_MAX_WEIGHT = 7;
const MAX_WEIGHT = 10;
const EMPTY_PLAN: readonly WorkerAssignment[] = Object.freeze([]);

function isTier(value: unknown): value is WorkerTier {
  return typeof value === 'string' && (WORKER_TIERS as readonly string[]).includes(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function effectiveLimit(override: number | undefined, fallback: number): number {
  if (typeof override !== 'number' || !Number.isFinite(override)) return fallback;
  return Math.max(1, Math.floor(override));
}

/** Total function: never throws; unknown/garbage weights (e.g. LLM JSON) fall back to `standard`. */
export function pickWorkerTier(task: Pick<WorkerTask, 'weight'>): WorkerTier {
  const { weight } = task;
  if (isTier(weight)) return weight;
  if (typeof weight !== 'number' || !Number.isFinite(weight)) return 'standard';
  if (weight < MIN_WEIGHT || weight > MAX_WEIGHT) return 'standard';
  if (weight <= LIGHT_MAX_WEIGHT) return 'light';
  return weight <= STANDARD_MAX_WEIGHT ? 'standard' : 'heavy';
}

/** Prefers the run initiator, then the net initiator, then the first group member. */
export function resolveWorkerAttribution(attribution: WorkerAttribution): string {
  if (isNonEmptyString(attribution.runInitiatorBotId)) return attribution.runInitiatorBotId;
  if (isNonEmptyString(attribution.netInitiatorBotId)) return attribution.netInitiatorBotId;
  const member = attribution.groupBotIds.find(isNonEmptyString);
  if (member === undefined) {
    throw new TypeError('planTempWorkers: no initiator or group bot to attribute workers to');
  }
  return member;
}

export function planTempWorkers(
  tasks: readonly WorkerTask[],
  limits: Partial<TierLimits>,
  attribution: WorkerAttribution,
): readonly WorkerAssignment[] {
  if (tasks.length === 0) return EMPTY_PLAN;
  const attributedBotId = resolveWorkerAttribution(attribution);
  const caps: TierLimits = {
    light: effectiveLimit(limits.light, TIER_LIMITS.light),
    standard: effectiveLimit(limits.standard, TIER_LIMITS.standard),
    heavy: effectiveLimit(limits.heavy, TIER_LIMITS.heavy),
  };
  const ordinals: Record<WorkerTier, number> = { light: 0, standard: 0, heavy: 0 };
  const seen = new Set<string>();
  const plan: WorkerAssignment[] = [];
  for (const task of tasks) {
    if (!isNonEmptyString(task.id)) throw new TypeError('planTempWorkers: task.id must be a non-empty string');
    if (seen.has(task.id)) throw new TypeError(`planTempWorkers: duplicate task id "${task.id}"`);
    seen.add(task.id);
    const tier = pickWorkerTier(task);
    const ordinal = ordinals[tier]++;
    const slot = ordinal % caps[tier];
    plan.push(Object.freeze({
      taskId: task.id,
      tier,
      slot,
      wave: Math.floor(ordinal / caps[tier]),
      laneKey: `${tier}:${slot}`,
      attributedBotId,
    }));
  }
  return Object.freeze(plan);
}
