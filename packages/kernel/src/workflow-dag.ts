/** @3pace/kernel workflow DAG engine — validation, attribution, card projection, and dispatch. */
import type { A2AEnvelope, TerminalTurnState, TurnPolicy, TurnState } from './contracts.ts';
import type { KernelEventInput } from './event-bus.ts';

export const WORKFLOW_RUN_STATES = Object.freeze(['proposed', 'waiting_approval', 'running', 'timeout', 'completed', 'failed'] as const);
export type WorkflowRunState = (typeof WORKFLOW_RUN_STATES)[number];
export const TERMINAL_WORKFLOW_STATES = Object.freeze(['timeout', 'completed', 'failed'] as const satisfies readonly WorkflowRunState[]);
export const WORKFLOW_NODE_KINDS = Object.freeze(['agent', 'parallel'] as const);
export type WorkflowNodeKind = (typeof WORKFLOW_NODE_KINDS)[number];
export type WorkflowNodeState = 'pending' | 'running' | 'completed' | 'failed';
export type BranchState = 'running' | 'completed' | 'failed';

export interface WorkflowNode {
  readonly id: string; readonly kind: WorkflowNodeKind; readonly dependsOn: readonly string[];
  readonly prompt: string;
  /** agent: 0..1 bots (empty → lead bot). parallel: >= 1 bots, one branch each. */
  readonly botIds: readonly string[];
}
export interface WorkflowNet {
  readonly id: string; readonly roomId: string; readonly initiatorBotId: string | null;
  readonly nodes: readonly WorkflowNode[];
  /** Wall-clock cap for the whole run; null = none. */
  readonly timeoutMs: number | null;
}
export interface WorkflowBranch { readonly turnId: string; readonly envelopeId: string; readonly botId: string; readonly state: BranchState; }
export interface WorkflowNodeRun { readonly nodeId: string; readonly state: WorkflowNodeState; readonly branches: readonly WorkflowBranch[]; }
export interface WorkflowRun {
  readonly id: string; readonly net: WorkflowNet; readonly rootTurnId: string;
  readonly initiatorBotId: string | null; readonly members: readonly string[];
  readonly leadBotId: string; readonly state: WorkflowRunState;
  readonly nodes: Readonly<Record<string, WorkflowNodeRun>>;
  readonly revision: number; readonly createdAt: number;
  readonly deadlineAt: number | null; readonly endedAt: number | null;
}
export type NetIssueCode = 'empty_net' | 'invalid_node' | 'duplicate_node' | 'self_dependency' | 'missing_dependency' | 'cycle' | 'no_attribution';
export interface NetIssue { readonly code: NetIssueCode; readonly nodeId: string | null; readonly detail: string; }
export interface WorkflowCard {
  readonly messageId: string; readonly runId: string; readonly roomId: string; readonly rootTurnId: string;
  readonly botId: string; readonly state: WorkflowRunState;
  readonly nodes: readonly WorkflowNodeRun[]; readonly updatedAt: number;
}
export interface WorkflowEngineDeps {
  readonly dispatch: (envelope: A2AEnvelope) => void; readonly upsertCard: (card: WorkflowCard) => void;
  readonly publish?: (event: KernelEventInput) => void; readonly now?: () => number; readonly newId?: () => string;
}
export interface WorkflowStartInput {
  readonly runId: string; readonly rootTurnId: string;
  readonly initiatorBotId: string | null; readonly members: readonly string[];
  readonly policy: Pick<TurnPolicy, 'requiresPlanApproval'>;
}
export type WorkflowStartResult = { readonly ok: true; readonly run: WorkflowRun } | { readonly ok: false; readonly issues: readonly NetIssue[] };
export interface NodeSettlement { readonly runId: string; readonly nodeId: string; readonly turnId: string; readonly state: TerminalTurnState; }

const EMPTY_NODES: readonly WorkflowNode[] = Object.freeze([]);
const nonEmpty = (s: string | null | undefined): s is string => typeof s === 'string' && s.trim().length > 0;
const isTerminal = (s: WorkflowRunState): boolean => (TERMINAL_WORKFLOW_STATES as readonly WorkflowRunState[]).includes(s);
const issue = (code: NetIssueCode, nodeId: string | null, detail: string): NetIssue => Object.freeze({ code, nodeId, detail });

export function wfCardMessageId(runId: string): string {
  if (!nonEmpty(runId)) throw new TypeError('Workflow runId must be a non-empty string');
  return `msg_wfcard_${runId}`;
}

export function resolveLeadBot(
  run: Pick<WorkflowRun, 'initiatorBotId'>, net: Pick<WorkflowNet, 'initiatorBotId'>, members: readonly string[],
): string | null {
  if (nonEmpty(run.initiatorBotId)) return run.initiatorBotId;
  if (nonEmpty(net.initiatorBotId)) return net.initiatorBotId;
  return members.find(nonEmpty) ?? null;
}

/** Resolves the bot that owns the `msg_wfcard_` card. */
export function resolveDeliveryBot(
  run: Pick<WorkflowRun, 'initiatorBotId'>, net: Pick<WorkflowNet, 'initiatorBotId'>, members: readonly string[],
): string | null {
  return resolveLeadBot(run, net, members);
}

export function validateNet(net: WorkflowNet): readonly NetIssue[] {
  if (net.nodes.length === 0) return Object.freeze([issue('empty_net', null, 'Workflow net has no nodes')]);
  const issues: NetIssue[] = [], order: string[] = [], seen = new Set<string>();
  const known = new Set(net.nodes.map((n) => n.id).filter(nonEmpty));
  const depsOf = new Map<string, Set<string>>(), dependents = new Map<string, string[]>();
  for (const id of known) dependents.set(id, []);

  for (const n of net.nodes) {
    const validId = nonEmpty(n.id), validKind = n.kind === 'agent' || n.kind === 'parallel', validDeps = Array.isArray(n.dependsOn);
    const validBots = Array.isArray(n.botIds) && n.botIds.every(nonEmpty) && (n.kind === 'parallel' ? n.botIds.length >= 1 : n.botIds.length <= 1);
    if (!validId || !validKind || typeof n.prompt !== 'string' || !validBots || !validDeps) {
      issues.push(issue('invalid_node', validId ? n.id : null, `Invalid workflow node${validId ? `: ${n.id}` : ''}`));
    }
    if (!validId) continue;
    if (seen.has(n.id)) issues.push(issue('duplicate_node', n.id, `Duplicate node id: ${n.id}`));
    else { seen.add(n.id); order.push(n.id); depsOf.set(n.id, new Set<string>()); }
    if (!validDeps) continue;
    const clean = depsOf.get(n.id);
    for (const dep of n.dependsOn) {
      if (dep === n.id) issues.push(issue('self_dependency', n.id, `${n.id} → ${dep}`));
      else if (!known.has(dep)) issues.push(issue('missing_dependency', n.id, `${n.id} → ${dep}`));
      else if (clean && !clean.has(dep)) { clean.add(dep); dependents.get(dep)?.push(n.id); }
    }
  }

  const inDegree = new Map<string, number>(order.map((id) => [id, depsOf.get(id)?.size ?? 0]));
  const queue = order.filter((id) => (inDegree.get(id) ?? 0) === 0), visited = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (cur === undefined) continue;
    visited.add(cur);
    for (const next of dependents.get(cur) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  const leftover = order.filter((id) => !visited.has(id));
  if (leftover[0] !== undefined) issues.push(issue('cycle', leftover[0], leftover.join(' ↔ ')));
  return Object.freeze(issues);
}

export function readyNodes(run: WorkflowRun): readonly WorkflowNode[] {
  if (run.state !== 'running') return EMPTY_NODES;
  return Object.freeze(run.net.nodes.filter((n) =>
    run.nodes[n.id]?.state === 'pending' && n.dependsOn.every((dep) => run.nodes[dep]?.state === 'completed'),
  ));
}

export class WorkflowEngine {
  readonly #runs = new Map<string, WorkflowRun>();
  readonly #deps: WorkflowEngineDeps;
  readonly #now: () => number;
  readonly #newId: () => string;

  constructor(deps: WorkflowEngineDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#newId = deps.newId ?? (() => globalThis.crypto.randomUUID());
  }

  get(runId: string): WorkflowRun | null { return this.#runs.get(runId) ?? null; }
  list(): readonly WorkflowRun[] { return Object.freeze(Array.from(this.#runs.values())); }

  start(net: WorkflowNet, input: WorkflowStartInput): WorkflowStartResult {
    if (this.#runs.has(input.runId)) throw new TypeError(`Duplicate workflow run: ${input.runId}`);
    const netIssues = validateNet(net), lead = resolveLeadBot(input, net, input.members);
    const issues = lead === null ? Object.freeze([...netIssues, issue('no_attribution', null, 'No attributable lead bot')]) : netIssues;
    if (lead === null || issues.length > 0) return Object.freeze({ ok: false, issues });
    wfCardMessageId(input.runId);
    const createdAt = this.#now(), initNodes: Record<string, WorkflowNodeRun> = {};
    for (const n of net.nodes) initNodes[n.id] = Object.freeze({ nodeId: n.id, state: 'pending', branches: Object.freeze([]) });
    const proposed: WorkflowRun = Object.freeze({
      id: input.runId, net, rootTurnId: input.rootTurnId, initiatorBotId: input.initiatorBotId,
      members: Object.freeze([...input.members]), leadBotId: lead, state: 'proposed',
      nodes: Object.freeze(initNodes), revision: 1, createdAt,
      deadlineAt: net.timeoutMs == null ? null : createdAt + net.timeoutMs, endedAt: null,
    });
    if (input.policy.requiresPlanApproval) {
      return Object.freeze({ ok: true, run: this.#commit(proposed, { state: 'waiting_approval' }, createdAt) });
    }
    this.#commit(proposed, { state: 'running' }, createdAt);
    this.#pump(input.runId);
    return Object.freeze({ ok: true, run: this.#runs.get(input.runId) ?? proposed });
  }

  approve(runId: string): boolean {
    const run = this.#runs.get(runId);
    if (!run || run.state !== 'waiting_approval') return false;
    this.#commit(run, { state: 'running' });
    this.#pump(runId);
    return true;
  }

  fail(runId: string, _reason?: string): boolean {
    const run = this.#runs.get(runId);
    if (!run || isTerminal(run.state)) return false;
    this.#commit(run, { state: 'failed' });
    return true;
  }

  checkTimeouts(at = this.#now()): readonly string[] {
    const expired: string[] = [];
    for (const run of this.#runs.values()) {
      if ((run.state === 'running' || run.state === 'waiting_approval') && run.deadlineAt !== null && at >= run.deadlineAt) {
        this.#commit(run, { state: 'timeout' }, at);
        expired.push(run.id);
      }
    }
    return Object.freeze(expired);
  }

  onNodeSettled(s: NodeSettlement): boolean {
    const run = this.#runs.get(s.runId), nodeRun = run?.nodes[s.nodeId];
    if (!run || isTerminal(run.state) || !nodeRun) return false;
    const idx = nodeRun.branches.findIndex((b) => b.turnId === s.turnId);
    const target = idx >= 0 ? nodeRun.branches[idx] : undefined;
    if (!target || target.state !== 'running') return false;
    const branchState: BranchState = s.state === 'completed' ? 'completed' : 'failed';
    const branches = Object.freeze(nodeRun.branches.map((b, i) => (i === idx ? Object.freeze({ ...b, state: branchState }) : b)));
    const nodeState: WorkflowNodeState = branches.some((b) => b.state === 'failed')
      ? 'failed' : branches.every((b) => b.state === 'completed') ? 'completed' : 'running';
    const nodes = Object.freeze({ ...run.nodes, [s.nodeId]: Object.freeze({ nodeId: s.nodeId, state: nodeState, branches }) });
    const allDone = nodeState === 'completed' && run.net.nodes.every((n) => nodes[n.id]?.state === 'completed');
    const state: WorkflowRunState = nodeState === 'failed' ? 'failed' : allDone ? 'completed' : 'running';
    this.#commit(run, { state, nodes });
    this.#emitNode(s.runId, s.nodeId, s.turnId, s.state);
    if (state === 'running') this.#pump(s.runId);
    return true;
  }

  #pump(runId: string): void {
    for (;;) {
      const current = this.#runs.get(runId), ready = current ? readyNodes(current) : EMPTY_NODES;
      if (!current || ready.length === 0) return;
      const nextNodes: Record<string, WorkflowNodeRun> = { ...current.nodes }, at = this.#now();
      const outbound: { readonly nodeId: string; readonly turnId: string; readonly envelope: A2AEnvelope }[] = [];
      for (const node of ready) {
        const bots = node.kind === 'parallel' ? node.botIds : [node.botIds[0] ?? current.leadBotId];
        const branches: WorkflowBranch[] = [];
        for (const botId of bots) {
          const turnId = `wft_${this.#newId()}`, envelopeId = `a2a_${this.#newId()}`;
          branches.push(Object.freeze({ turnId, envelopeId, botId, state: 'running' }));
          outbound.push({
            nodeId: node.id, turnId,
            envelope: Object.freeze({
              id: envelopeId, roomId: current.net.roomId, turnId, rootTurnId: current.rootTurnId,
              fromBotId: current.leadBotId, toBotIds: Object.freeze([botId]), kind: 'request',
              text: node.prompt, terminal: false, hop: 1, replyTo: null, deliverables: Object.freeze([]), createdAt: at,
            }),
          });
        }
        nextNodes[node.id] = Object.freeze({ nodeId: node.id, state: 'running', branches: Object.freeze(branches) });
      }
      this.#commit(current, { nodes: Object.freeze(nextNodes) }, at);
      for (const item of outbound) {
        if (this.#stopped(runId)) return;
        this.#emitNode(runId, item.nodeId, item.turnId, 'running');
        try { this.#deps.dispatch(item.envelope); } catch {
          this.onNodeSettled({ runId, nodeId: item.nodeId, turnId: item.turnId, state: 'failed' });
        }
        if (this.#stopped(runId)) return;
      }
    }
  }

  #stopped(runId: string): boolean { const r = this.#runs.get(runId); return !r || isTerminal(r.state); }

  #commit(prev: WorkflowRun, patch: Partial<Pick<WorkflowRun, 'state' | 'nodes'>>, at = this.#now()): WorkflowRun {
    const state = patch.state ?? prev.state;
    const next: WorkflowRun = Object.freeze({
      ...prev, ...patch, state, revision: prev.revision + 1,
      endedAt: isTerminal(state) ? (prev.endedAt ?? at) : null,
    });
    this.#runs.set(next.id, next);
    const cardNodes: WorkflowNodeRun[] = [];
    for (const n of next.net.nodes) { const nr = next.nodes[n.id]; if (nr) cardNodes.push(nr); }
    this.#deps.upsertCard(Object.freeze({
      messageId: wfCardMessageId(next.id), runId: next.id, roomId: next.net.roomId,
      rootTurnId: next.rootTurnId, botId: resolveDeliveryBot(next, next.net, next.members) ?? next.leadBotId,
      state: next.state, nodes: Object.freeze(cardNodes), updatedAt: at,
    }));
    return next;
  }

  #emitNode(runId: string, nodeId: string, turnId: string, state: TurnState): void {
    this.#deps.publish?.(Object.freeze({ type: 'workflow.node', runId, nodeId, turnId, state }));
  }
}
