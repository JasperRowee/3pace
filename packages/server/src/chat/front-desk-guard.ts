export const FRONT_DESK_LIGHT_TOOLS: ReadonlySet<string> = Object.freeze(
  new Set(
    [
      "assignment_status",
      "compile_and_dispatch_workflow",
      "coordinate_bots",
      "list_bots",
      "list_rooms",
      "post_to_room",
      "propose_workflow",
      "read_skill",
      "run_ephemeral_workflow",
      "run_workflow_net",
      "steer_workflow",
      "stop_workflow",
      "web_search",
    ].sort((a, b) => a.localeCompare(b)),
  ),
);

export const FRONT_DESK_HEAVY_TOOL_PATTERNS: readonly RegExp[] = Object.freeze([
  /^(bash|shell|exec|run_command)$/i,
  /^(edit|write|apply_patch|str_replace)/i,
  /^(read_file|grep|rg|glob|list_dir)/i,
  /^browser_/i,
  /^mcp__/i,
]);

export interface FrontDeskBudget {
  maxToolCalls: number;
  softLatencyMs: number;
}

export const DEFAULT_FRONT_DESK_BUDGET: Readonly<FrontDeskBudget> = Object.freeze({
  maxToolCalls: 4,
  softLatencyMs: 8_000,
});

export type FrontDeskToolVerdict =
  | { allow: true }
  | {
      allow: false;
      reason: "not_whitelisted" | "heavy_tool" | "tool_cap_exceeded";
      escalate: true;
    };

export interface FrontDeskTurnState {
  key: string;
  turnId: string;
  threadId: string;
  botId: string;
  startedAt: number;
  toolCalls: number;
  softLatencyExceeded: boolean;
  escalated: boolean;
  budget: FrontDeskBudget;
}

const activeFrontDeskTurns = new Map<string, FrontDeskTurnState>();
const activeFrontDeskTimers = new Map<string, ReturnType<typeof setTimeout>>();

function makeFrontDeskKey(threadId: string, botId: string, turnId?: string): string {
  const normalizedTurnId = typeof turnId === "string" ? turnId.trim() : "";
  return normalizedTurnId ? `${threadId}::${botId}::${normalizedTurnId}` : `${threadId}::${botId}`;
}

function clearFrontDeskTimerByKey(key: string): void {
  const timer = activeFrontDeskTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    activeFrontDeskTimers.delete(key);
  }
}

function isHeavyToolName(toolName: string): boolean {
  const normalized = toolName.trim();
  if (!normalized) return false;
  return FRONT_DESK_HEAVY_TOOL_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isFrontDeskLightTool(toolName: string): boolean {
  const normalized = toolName.trim();
  if (!normalized) return false;
  if (isHeavyToolName(normalized)) return false;
  return FRONT_DESK_LIGHT_TOOLS.has(normalized);
}

export function beginFrontDeskTurn(
  threadId: string,
  botId: string,
  budget?: Partial<FrontDeskBudget> & { turnId?: string },
  now: number = Date.now(),
  turnId?: string,
): FrontDeskTurnState {
  const effectiveTurnId = (turnId ?? budget?.turnId ?? "").trim();
  const key = makeFrontDeskKey(threadId, botId, effectiveTurnId || undefined);
  clearFrontDeskTimerByKey(key);
  const resolvedBudget: FrontDeskBudget = {
    maxToolCalls:
      typeof budget?.maxToolCalls === "number" && Number.isFinite(budget.maxToolCalls) && budget.maxToolCalls >= 0
        ? Math.floor(budget.maxToolCalls)
        : DEFAULT_FRONT_DESK_BUDGET.maxToolCalls,
    softLatencyMs:
      typeof budget?.softLatencyMs === "number" && Number.isFinite(budget.softLatencyMs) && budget.softLatencyMs > 0
        ? Math.floor(budget.softLatencyMs)
        : DEFAULT_FRONT_DESK_BUDGET.softLatencyMs,
  };
  const state: FrontDeskTurnState = {
    key,
    turnId: effectiveTurnId || key,
    threadId,
    botId,
    startedAt: now,
    toolCalls: 0,
    softLatencyExceeded: false,
    escalated: false,
    budget: resolvedBudget,
  };
  activeFrontDeskTurns.set(key, state);
  return state;
}

export function scheduleFrontDeskLatencyTimer(
  threadId: string,
  botId: string,
  turnId?: string,
  onExceeded?: (state: FrontDeskTurnState) => void,
): ReturnType<typeof setTimeout> | null {
  const key = makeFrontDeskKey(threadId, botId, turnId);
  const state = activeFrontDeskTurns.get(key);
  if (!state) return null;
  clearFrontDeskTimerByKey(key);
  const timer = setTimeout(() => {
    activeFrontDeskTimers.delete(key);
    const current = activeFrontDeskTurns.get(key);
    if (!current) return;
    current.softLatencyExceeded = true;
    onExceeded?.(current);
  }, state.budget.softLatencyMs);
  timer.unref?.();
  activeFrontDeskTimers.set(key, timer);
  return timer;
}

export function checkFrontDeskToolCall(
  threadId: string,
  botId: string,
  toolName: string,
  now: number = Date.now(),
  turnId?: string,
): FrontDeskToolVerdict {
  const key = makeFrontDeskKey(threadId, botId, turnId);
  const state = activeFrontDeskTurns.get(key) ?? null;
  const normalized = toolName.trim();

  if (state && now - state.startedAt > state.budget.softLatencyMs) {
    state.softLatencyExceeded = true;
  }

  // Heavy-pattern match is denied BEFORE the whitelist is checked.
  if (isHeavyToolName(normalized)) {
    if (state) state.escalated = true;
    return { allow: false, reason: "heavy_tool", escalate: true };
  }

  if (!FRONT_DESK_LIGHT_TOOLS.has(normalized)) {
    if (state) state.escalated = true;
    return { allow: false, reason: "not_whitelisted", escalate: true };
  }

  const maxToolCalls = state ? state.budget.maxToolCalls : DEFAULT_FRONT_DESK_BUDGET.maxToolCalls;
  const currentCalls = state ? state.toolCalls : 0;
  if (currentCalls + 1 > maxToolCalls) {
    if (state) state.escalated = true;
    return { allow: false, reason: "tool_cap_exceeded", escalate: true };
  }

  if (state) {
    state.toolCalls += 1;
  }
  return { allow: true };
}

export function checkFrontDeskLatency(
  threadId: string,
  botId: string,
  now: number = Date.now(),
  turnId?: string,
): { exceeded: boolean; elapsedMs: number } {
  const key = makeFrontDeskKey(threadId, botId, turnId);
  const state = activeFrontDeskTurns.get(key);
  if (!state) {
    return { exceeded: false, elapsedMs: 0 };
  }
  const elapsedMs = Math.max(0, now - state.startedAt);
  if (elapsedMs > state.budget.softLatencyMs) {
    state.softLatencyExceeded = true;
  }
  return {
    exceeded: state.softLatencyExceeded,
    elapsedMs,
  };
}

export function endFrontDeskTurn(
  threadId: string,
  botId: string,
  turnId?: string,
): FrontDeskTurnState | null {
  const key = makeFrontDeskKey(threadId, botId, turnId);
  clearFrontDeskTimerByKey(key);
  const state = activeFrontDeskTurns.get(key) ?? null;
  if (state) {
    activeFrontDeskTurns.delete(key);
  }
  return state;
}

export function getFrontDeskTurnState(
  threadId: string,
  botId: string,
  turnId?: string,
): FrontDeskTurnState | null {
  return activeFrontDeskTurns.get(makeFrontDeskKey(threadId, botId, turnId)) ?? null;
}

export function hasActiveFrontDeskTimer(
  threadId: string,
  botId: string,
  turnId?: string,
): boolean {
  return activeFrontDeskTimers.has(makeFrontDeskKey(threadId, botId, turnId));
}

export function __resetFrontDeskGuardForTests(): void {
  for (const timer of activeFrontDeskTimers.values()) {
    clearTimeout(timer);
  }
  activeFrontDeskTimers.clear();
  activeFrontDeskTurns.clear();
}
