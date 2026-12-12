/**
 * @3pace/kernel turn policy resolution and plan-approval invariants.
 * Pure, dependency-free autonomy normalization, per-kind limit clamping, and gate checks.
 */

import { AUTONOMY_MODES } from './contracts.ts';
import type { AutonomyMode, TurnKind, TurnPolicy } from './contracts.ts';

export const LOCAL_USER_ID = 'me' as const;

export type TurnPolicyLimits = Pick<TurnPolicy, 'timeoutMs' | 'maxContinuations' | 'summaryReask'>;

export interface TurnPolicyInput {
  /** Bot permission mode. Raw or old strings are accepted; null or '' → default. */
  readonly mode: string | null;
  readonly kind: TurnKind;
  /** 'me' = local user; otherwise a remote user id or a bot id. */
  readonly initiatorId: string;
  readonly initiatorIsBot: boolean;
  /** null = root turn. Child turns run under the approval already given at the root. */
  readonly parentTurnId: string | null;
  /** Bot or room overrides. Non-finite or wrong-type values are ignored. */
  readonly limits: Partial<TurnPolicyLimits> | null;
}

const MIN = 60_000;

const KIND_LIMITS: Readonly<Record<TurnKind, TurnPolicyLimits>> = Object.freeze({
  chat:          { timeoutMs: 30 * MIN, maxContinuations: 3, summaryReask: true },
  plan:          { timeoutMs: 10 * MIN, maxContinuations: 0, summaryReask: true },
  workflow_node: { timeoutMs: 30 * MIN, maxContinuations: 2, summaryReask: false },
  subtask:       { timeoutMs: 20 * MIN, maxContinuations: 2, summaryReask: false },
  continuation:  { timeoutMs: 30 * MIN, maxContinuations: 3, summaryReask: true },
  summary_reask: { timeoutMs: 2 * MIN,  maxContinuations: 0, summaryReask: false },
});

const TIMEOUT_BOUNDS = [10_000, 240 * MIN] as const;
const CONTINUATION_BOUNDS = [0, 10] as const;
const GATE_KINDS: ReadonlySet<TurnKind> = new Set<TurnKind>(['chat', 'plan']);

// A Map avoids Object.prototype lookups (e.g. 'constructor' or '__proto__').
const MODE_ALIASES: ReadonlyMap<string, AutonomyMode> = new Map([
  ['approval', 'confirm_plan'],
  ['review_each', 'confirm_plan'],
  ['discuss', 'confirm_plan'],
  ['default', 'full_auto'],
]);

export const DEFAULT_TURN_POLICY: TurnPolicy = Object.freeze({
  autonomy: 'full_auto',
  requiresPlanApproval: false,
  ...KIND_LIMITS.chat,
});

export function normalizeAutonomyMode(raw: string | null): AutonomyMode {
  const key = raw?.trim().toLowerCase() ?? '';
  if (key === '') return DEFAULT_TURN_POLICY.autonomy;
  if ((AUTONOMY_MODES as readonly string[]).includes(key)) return key as AutonomyMode;
  return MODE_ALIASES.get(key) ?? 'confirm_plan';
}

function isApprovalGate(i: TurnPolicyInput): boolean {
  return GATE_KINDS.has(i.kind) && i.parentTurnId === null && !i.initiatorIsBot;
}

function clampInt(v: unknown, [lo, hi]: readonly [number, number], fb: number): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, Math.trunc(v)))
    : fb;
}

function resolveLimits(kind: TurnKind, o: Partial<TurnPolicyLimits> | null): TurnPolicyLimits {
  const base = KIND_LIMITS[kind];
  if (kind === 'summary_reask') {
    return { ...base, timeoutMs: clampInt(o?.timeoutMs, TIMEOUT_BOUNDS, base.timeoutMs) };
  }
  return {
    timeoutMs: clampInt(o?.timeoutMs, TIMEOUT_BOUNDS, base.timeoutMs),
    maxContinuations: clampInt(o?.maxContinuations, CONTINUATION_BOUNDS, base.maxContinuations),
    summaryReask: typeof o?.summaryReask === 'boolean' ? o.summaryReask : base.summaryReask,
  };
}

function freeze(p: TurnPolicy): TurnPolicy {
  return Object.freeze(p);
}

export function resolveTurnPolicy(input: TurnPolicyInput): TurnPolicy {
  const mode = normalizeAutonomyMode(input.mode);
  const l = resolveLimits(input.kind, input.limits);
  if (mode === 'read_only') {
    return freeze({ ...l, autonomy: 'read_only', requiresPlanApproval: false });
  }
  if (mode === 'confirm_plan' && isApprovalGate(input)) {
    return freeze({ ...l, autonomy: 'confirm_plan', requiresPlanApproval: true });
  }
  return freeze({ ...l, autonomy: 'full_auto', requiresPlanApproval: false });
}

export function requiresPlanApproval(policy: TurnPolicy): boolean {
  return policy.autonomy === 'confirm_plan' && policy.requiresPlanApproval === true;
}

export function canAutoContinue(policy: TurnPolicy, used = 0): boolean {
  if (!Number.isFinite(used) || used < 0) return false;
  return !requiresPlanApproval(policy) && used < policy.maxContinuations;
}

export function needsStartApproval(policy: TurnPolicy, initiatorId: string): boolean {
  return requiresPlanApproval(policy) && initiatorId === LOCAL_USER_ID;
}

// ---------------------------------------------------------------------------
// Unified 2-Knob + 4-Tier Risk Permission Model (additive; MODE_ALIASES intact)
// ---------------------------------------------------------------------------

export type SandboxMode = 'read_only' | 'workspace_write' | 'danger_full_access';
export type ApprovalPolicy = 'ask' | 'never';
export type RiskTier = 'L0' | 'L1' | 'L2' | 'L3';
export type PermissionPreset = 'read_only' | 'approval' | 'general' | 'full_auto';
export type TierVerdict = 'allow' | 'ask' | 'deny';

export interface PermissionProfile {
  readonly preset: PermissionPreset;
  readonly sandbox: SandboxMode;
  readonly approval: ApprovalPolicy;
}

const PRESET_ALIASES: ReadonlyMap<string, PermissionPreset> = new Map([
  ['discuss', 'read_only'],
  ['read_only', 'read_only'],
  ['approval', 'approval'],
  ['review_each', 'approval'],
  ['default', 'general'],
  ['auto_internal', 'general'],
  ['general', 'general'],
  ['full_auto', 'full_auto'],
]);

export function normalizePermissionPreset(raw: string | null | undefined): PermissionPreset {
  const key = raw?.trim().toLowerCase() ?? '';
  if (key === '') return 'general';
  return PRESET_ALIASES.get(key) ?? 'approval';
}

export function presetToProfile(p: PermissionPreset, headless = false): PermissionProfile {
  const approval: ApprovalPolicy = headless ? 'never' : 'ask';
  let sandbox: SandboxMode;
  switch (p) {
    case 'read_only':
      sandbox = 'read_only';
      break;
    case 'approval':
    case 'general':
      sandbox = 'workspace_write';
      break;
    case 'full_auto':
      sandbox = 'danger_full_access';
      break;
    default: {
      // Fail-closed for unexpected runtime values
      return Object.freeze({ preset: 'approval', sandbox: 'workspace_write', approval });
    }
  }
  return Object.freeze({ preset: p, sandbox, approval });
}

export function decideTier(
  profile: PermissionProfile,
  tier: RiskTier,
  ctx: { isOwnerBot: boolean },
): TierVerdict {
  if (tier === 'L0') return 'allow';

  let verdict: TierVerdict;
  if (profile.preset === 'read_only' || profile.sandbox === 'read_only') {
    verdict = 'deny';
  } else if (tier === 'L1') {
    if (profile.preset === 'general' || profile.preset === 'full_auto') {
      verdict = ctx.isOwnerBot ? 'allow' : 'ask';
    } else {
      verdict = 'ask';
    }
  } else if (tier === 'L2') {
    verdict = profile.preset === 'full_auto' ? 'allow' : 'ask';
  } else {
    // L3: always ask even under full_auto
    verdict = 'ask';
  }

  if (profile.approval === 'never' && verdict === 'ask') {
    return 'deny';
  }
  return verdict;
}
