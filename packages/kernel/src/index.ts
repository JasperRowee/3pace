/** @3pace/kernel public barrel: explicit re-exports + `createKernel` (construction only: no I/O, subscriptions or timers; caller MUST `await turnStore.reconcileOnStartup(probe)` before any mutation). */
export { A2A_ENVELOPE_KINDS, AUTONOMY_MODES, C2A_MODES, DELIVERABLE_KINDS, ERROR_HINT_CODES, TERMINAL_TURN_STATES, TURN_KINDS, TURN_STATES, WORKER_TIERS } from './contracts.ts';
export type { A2AEnvelope, A2AEnvelopeKind, AutonomyMode, C2AControls, C2AMode, C2ARouteDecision, DeliverableItem, DeliverableKind, ErrorHint, ErrorHintAction, ErrorHintCode, KernelEvent, KernelEventOf } from './contracts.ts';
export type { KernelEventType, NextTurnState, OwnerModelGroup, PagedMessagesResult, QueueHolder, QueueNotice, TerminalTurnState, TurnKind, TurnPolicy, TurnRun, TurnState, TurnStateTransitions, TurnWorkflowRef, WorkerTier } from './contracts.ts';
import { KernelEventBus } from './event-bus.ts';
export { DEFAULT_EVENT_BUS_CAPACITY, type KernelEventBusOptions, type KernelEventInput, type KernelEventListener, type KernelReplay, type Unsubscribe } from './event-bus.ts';
import { LiveTurns } from './live-turns.ts';
export type { LiveTurnEntry, LiveTurnIdentity, LiveTurnPhase, LiveTurnsOptions, LiveTurnsSnapshot, TurnEpoch } from './live-turns.ts';
import { RoomMemberLock } from './room-lock.ts';
export type { RoomClaimResult } from './room-lock.ts';
import { RoomQueue } from './room-queue.ts';
export type { EnqueueInput, FreePredicate, HolderLookup, QueuedItem, RoomQueueOptions } from './room-queue.ts';
export { PASS_TOKENS, REASK_ELIGIBLE_KINDS, REASK_LIMITS, RoomReplyPolicy, buildSummaryReaskPrompt, classifyEnvelope, classifyReply, collapseNarration, isSilentPass, needsSummaryReask, type CollapsedReplies, type ReplyClass, type ReplyContext, type ReplySegment, type SummaryReaskInput, type TurnReplyOutcome } from './room-reply.ts';
export { DEFAULT_TURN_POLICY, LOCAL_USER_ID, canAutoContinue, needsStartApproval, normalizeAutonomyMode, requiresPlanApproval, resolveTurnPolicy, type TurnPolicyInput, type TurnPolicyLimits } from './turn-policy.ts';
export { classifyDeliverable, deliverableStem, filterDeliverables, isCompanionPreviewImage, type DeliverableLike } from './deliverables.ts';
export { C2A_CONTROL_FLAGS, C2A_ROUTE_REASONS, groupBotsByOwnerModel, parseMentions, resolveC2ARoute, toRouteDecision, type C2AControlFlags, type C2AMember, type C2AMemberKind, type C2ARoute, type C2ARouteContext, type C2ARouteReason, type C2AThreadKind } from './c2a-router.ts';
export { TIER_LIMITS, pickWorkerTier, planTempWorkers, resolveWorkerAttribution, type TaskWeight, type TierLimits, type WorkerAssignment, type WorkerAttribution, type WorkerTask } from './worker-dispatch.ts';
export { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, MIN_PAGE_LIMIT, PREVIEW_MAX_CHARS, clampLimit, pageMessages, toInboxSummary, toLiteSnapshot, type InboxLike, type InboxSummary, type LiteSnapshot, type LiteSnapshotSource, type PageQuery, type PageableMessage, type ThreadLiteStats } from './store-views.ts';
export { ARCHIVE_AFTER_MS, LearningLoop, MIN_TOOL_STEPS, STALE_AFTER_MS, applyMemoryPatch, inferScope, normalizeTopicKey, reconcileArtifactStaleness, shouldReflectOnTurn, type LearningArtifactKind, type LearningEntry, type LearningLoopOptions, type LearningLoopSnapshot, type LearningMode, type LearningProposal, type LearningScope, type LearningStatus, type MemoryPatchResult, type ProposeResult, type SkillLifecycleReport, type TurnReflectionInput } from './learning-loop.ts';
export { DEFAULT_RECALL_LIMIT, MAX_FTS_TERMS, MAX_RECALL_LIMIT, SNIPPET_RADIUS, SessionRecallIndex, buildFtsQuery, filterByPrivacyBoundary, tokenize, type FtsCandidate, type FtsSearchAdapter, type RecallDocument, type RecallHit, type RecallQuery, type RecallScope } from './session-recall.ts';
import { TurnRunStore } from './turn-store.ts';
export { LEGAL_TRANSITIONS, RESTART_INTERRUPTIBLE, TurnStoreError, canTransition, createMemoryTurnPersistence, isTerminalState, type PidProbe, type ReconcileReport, type TurnAnnotation, type TurnCreateInput, type TurnListFilter, type TurnPersistence, type TurnRunStoreOptions, type TurnStoreErrorCode, type TurnTransitionPatch } from './turn-store.ts';
import { TurnRunner } from './turn-runner.ts';
export { toErrorHint, type TurnExecResult, type TurnExecSink, type TurnExecSpec, type TurnExecutor, type TurnKillTarget, type TurnRequest, type TurnRunnerOptions, type TurnStartResult } from './turn-runner.ts';
import { WorkflowEngine } from './workflow-dag.ts';
export { TERMINAL_WORKFLOW_STATES, WORKFLOW_NODE_KINDS, WORKFLOW_RUN_STATES, readyNodes, resolveDeliveryBot, resolveLeadBot, validateNet, wfCardMessageId } from './workflow-dag.ts';
export type { BranchState, NetIssue, NetIssueCode, NodeSettlement, WorkflowBranch, WorkflowCard, WorkflowEngineDeps, WorkflowNet, WorkflowNode, WorkflowNodeKind, WorkflowNodeRun, WorkflowNodeState, WorkflowRun, WorkflowRunState, WorkflowStartInput, WorkflowStartResult } from './workflow-dag.ts';
export { KernelEventBus, LiveTurns, RoomMemberLock, RoomQueue, TurnRunStore, TurnRunner, WorkflowEngine };
/** `now`/`newId` are shared by store + workflows (and seed bus/liveTurns/queue clocks; defined `busOptions.now`/`liveTurnsOptions.now` override). */
export type KernelDeps = Omit<ConstructorParameters<typeof TurnRunStore>[0], 'bus' | 'liveTurns'> & Omit<ConstructorParameters<typeof WorkflowEngine>[0], 'publish'>
  & Pick<ConstructorParameters<typeof TurnRunner>[0], 'executor' | 'onSettled' | 'onError'> & { readonly busOptions?: ConstructorParameters<typeof KernelEventBus>[0]; readonly liveTurnsOptions?: ConstructorParameters<typeof LiveTurns>[0] };
export type Kernel = ReturnType<typeof createKernel>;
export function createKernel(deps: KernelDeps) {
  const bus = new KernelEventBus({ ...deps.busOptions, now: deps.busOptions?.now ?? deps.now });
  const liveTurns = new LiveTurns({ ...deps.liveTurnsOptions, now: deps.liveTurnsOptions?.now ?? deps.now });
  const roomLock = new RoomMemberLock();
  const roomQueue = new RoomQueue({ holderOf: (botId) => roomLock.holderOf(botId), now: deps.now });
  const turnStore = new TurnRunStore({ persistence: deps.persistence, bus, liveTurns, now: deps.now, newId: deps.newId, maxTerminalInMemory: deps.maxTerminalInMemory, interruptHint: deps.interruptHint, onPersistError: deps.onPersistError });
  const runner = new TurnRunner({ store: turnStore, liveTurns, bus, lock: roomLock, queue: roomQueue, executor: deps.executor, onSettled: deps.onSettled, onError: deps.onError });
  const workflows = new WorkflowEngine({ dispatch: deps.dispatch, upsertCard: deps.upsertCard, publish: (event) => { bus.publish(event); }, now: deps.now, newId: deps.newId });
  return Object.freeze({ bus, liveTurns, roomLock, roomQueue, turnStore, runner, workflows });
}
