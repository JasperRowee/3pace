/**
 * @3pace/kernel contracts — readonly vocabulary shared by kernel, server and desktop.
 * Runtime surface: frozen const tuples only. Timestamps are epoch ms. Absent values are
 * `null` (never `undefined`/optional) so persisted JSON and SSE payloads keep a stable shape.
 */

// ── Enum tuples ──────────────────────────────────────────────────────────────
export const TURN_STATES = Object.freeze([
  'queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled', 'interrupted',
] as const);
export type TurnState = (typeof TURN_STATES)[number];
/** Once terminal, a turn never transitions again; LiveTurns drops any later event for it. */
export const TERMINAL_TURN_STATES = Object.freeze(
  ['completed', 'failed', 'cancelled', 'interrupted'] as const satisfies readonly TurnState[],
);
export type TerminalTurnState = (typeof TERMINAL_TURN_STATES)[number];
export const TURN_KINDS = Object.freeze(['chat', 'plan', 'workflow_node', 'subtask', 'continuation', 'summary_reask'] as const);
export type TurnKind = (typeof TURN_KINDS)[number];
export const AUTONOMY_MODES = Object.freeze(['full_auto', 'confirm_plan', 'read_only'] as const);
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];
export const C2A_MODES = Object.freeze(['bot_dm', 'human_dm', 'solo_group', 'multi_group', 'explicit_mention'] as const);
export type C2AMode = (typeof C2A_MODES)[number];
export const WORKER_TIERS = Object.freeze(['light', 'standard', 'heavy'] as const);
export type WorkerTier = (typeof WORKER_TIERS)[number];
export const A2A_ENVELOPE_KINDS = Object.freeze(['request', 'reply', 'pass', 'narration', 'summary_reask'] as const);
export type A2AEnvelopeKind = (typeof A2A_ENVELOPE_KINDS)[number];
export const DELIVERABLE_KINDS = Object.freeze([
  'pdf', 'document', 'spreadsheet', 'presentation', 'image', 'markdown', 'html', 'code', 'archive', 'audio', 'video', 'other',
] as const);
export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number];
export const ERROR_HINT_CODES = Object.freeze([
  'cli_missing', 'auth_required', 'rate_limited', 'quota_exhausted', 'network', 'timeout',
  'context_overflow', 'session_stale', 'process_crashed', 'interrupted_by_restart',
  'permission_denied', 'model_unavailable', 'cancelled', 'unknown',
] as const);
export type ErrorHintCode = (typeof ERROR_HINT_CODES)[number];

// ── State machine ────────────────────────────────────────────────────────────
/** Legal next states. `queued` and `waiting_approval` survive a restart; `running` becomes `interrupted`. */
export interface TurnStateTransitions {
  readonly queued: 'running' | 'cancelled';
  readonly running: 'waiting_approval' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  readonly waiting_approval: 'running' | 'cancelled';
  readonly completed: never;
  readonly failed: never;
  readonly cancelled: never;
  readonly interrupted: never;
}
export type NextTurnState<S extends TurnState> = TurnStateTransitions[S];

// ── Policy (orthogonal to routing) ───────────────────────────────────────────
interface TurnPolicyBase {
  /** Hard wall-clock cap for one turn; the runner kills the PID when exceeded. */
  readonly timeoutMs: number;
  /** Max automatic `continuation` turns under one root turn. */
  readonly maxContinuations: number;
  /** Spawn a `summary_reask` turn if the bot finishes with no foreground text. */
  readonly summaryReask: boolean;
}
/** Invariant encoded in the type: only `confirm_plan` ever requires plan approval. */
export type TurnPolicy = TurnPolicyBase & (
  | { readonly autonomy: 'full_auto'; readonly requiresPlanApproval: false }
  | { readonly autonomy: 'confirm_plan'; readonly requiresPlanApproval: true }
  | { readonly autonomy: 'read_only'; readonly requiresPlanApproval: false }
);

// ── Errors ───────────────────────────────────────────────────────────────────
export type ErrorHintAction = 'retry' | 'reauth' | 'open_settings' | 'install_cli' | 'none';
export interface ErrorHint {
  readonly code: ErrorHintCode;
  /** One human-readable line. Never a stack trace or raw stderr. */
  readonly message: string;
  readonly action: ErrorHintAction;
  readonly retryable: boolean;
  /** Redacted, truncated (<= 2 KB) raw diagnostic; for a details disclosure only. */
  readonly detail: string | null;
}

// ── Turn run ─────────────────────────────────────────────────────────────────
export interface TurnWorkflowRef { readonly runId: string; readonly nodeId: string; }
export interface TurnRun {
  readonly id: string;
  readonly threadId: string;
  readonly botId: string;
  readonly kind: TurnKind;
  readonly state: TurnState;
  readonly policy: TurnPolicy;
  /** `=== id` for root turns. Every turn sharing a root renders in ONE hot bubble. */
  readonly rootTurnId: string;
  readonly parentTurnId: string | null;
  /** `'me'` for the local user, otherwise a remote user id or bot id. */
  readonly initiatorId: string;
  /** First bot in the chain; workflow attribution prefers this before group members. */
  readonly initiatorBotId: string | null;
  readonly triggerMessageId: string | null;
  readonly replyMessageId: string | null;
  readonly workflow: TurnWorkflowRef | null;
  readonly workerTier: WorkerTier | null;
  /** Bumped by the store on every write; consumers drop snapshots with a lower revision. */
  readonly revision: number;
  /** 1-based; a restart-recovery continuation gets `attempt + 1`. */
  readonly attempt: number;
  readonly pid: number | null;
  /** CLI resume session; cleared on `session_stale` self-heal. */
  readonly sessionId: string | null;
  readonly queuedAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  /** Non-null for `'failed'` or `'interrupted'` only; `'cancelled'` and all other states carry `null`. */
  readonly error: ErrorHint | null;
}

// ── C2A routing ──────────────────────────────────────────────────────────────
export interface OwnerModelGroup { readonly ownerId: string; readonly botIds: readonly string[]; }
export type C2ARouteDecision =
  | { readonly mode: 'bot_dm'; readonly controls: 'model_only'; readonly targetBotIds: readonly [string] }
  | { readonly mode: 'human_dm'; readonly controls: 'none'; readonly targetBotIds: readonly [] }
  | {
      readonly mode: 'solo_group'; readonly controls: 'bot_or_auto';
      readonly selection: 'default_bot' | 'auto'; readonly targetBotIds: readonly string[];
    }
  | {
      readonly mode: 'multi_group'; readonly controls: 'owner_models';
      readonly ownerGroups: readonly OwnerModelGroup[]; readonly targetBotIds: readonly string[];
    }
  | { readonly mode: 'explicit_mention'; readonly controls: 'hidden'; readonly targetBotIds: readonly string[] };
export type C2AControls = C2ARouteDecision['controls'];

// ── Deliverables ─────────────────────────────────────────────────────────────
export interface DeliverableItem {
  /** Stable id derived from `path`; dedupe key across events. */
  readonly id: string;
  readonly kind: DeliverableKind;
  /** Basename with extension. */
  readonly name: string;
  /** Absolute local path or URL, resolved at runtime. */
  readonly path: string;
  readonly mime: string | null;
  readonly sizeBytes: number | null;
  readonly botId: string;
  readonly turnId: string;
  readonly createdAt: number;
}

// ── A2A ──────────────────────────────────────────────────────────────────────
export interface A2AEnvelope {
  readonly id: string;
  /** Group thread id (rooms share the thread id space). */
  readonly roomId: string;
  readonly turnId: string;
  readonly rootTurnId: string;
  readonly fromBotId: string;
  readonly toBotIds: readonly string[];
  readonly kind: A2AEnvelopeKind;
  /** Empty string iff `kind === 'pass'`. */
  readonly text: string;
  /** Terminal reply: earlier `narration` envelopes of the same root collapse. */
  readonly terminal: boolean;
  /** Loop guard: incremented per bot-to-bot relay. */
  readonly hop: number;
  readonly replyTo: string | null;
  readonly deliverables: readonly DeliverableItem[];
  readonly createdAt: number;
}

// ── Queue ────────────────────────────────────────────────────────────────────
export interface QueueHolder { readonly turnId: string; readonly roomId: string; readonly botId: string; }
export interface QueueNotice {
  readonly turnId: string;
  readonly roomId: string;
  readonly botId: string;
  /** 1-based; 1 = runs next. */
  readonly position: number;
  /** Current RoomMemberLock holder for `botId`, possibly in another room. */
  readonly waitingFor: QueueHolder | null;
  readonly enqueuedAt: number;
}

// ── Paging ───────────────────────────────────────────────────────────────────
export interface PagedMessagesResult<T> {
  /** Oldest → newest within the page. */
  readonly items: readonly T[];
  /** Older messages exist before `items[0]`. */
  readonly hasMore: boolean;
  /** Opaque cursor for `?before=`; `null` iff `!hasMore`. */
  readonly nextBefore: string | null;
  /** Effective limit after server clamping. */
  readonly limit: number;
}

// ── Events ───────────────────────────────────────────────────────────────────
interface KernelEventBase {
  /** Strictly increasing per bus, starting at 1; sent as SSE `id`. */
  readonly seq: number;
  readonly at: number;
}
export type KernelEvent = KernelEventBase & (
  | { readonly type: 'turn.updated'; readonly turn: TurnRun }
  | {
      readonly type: 'turn.delta'; readonly turnId: string; readonly threadId: string;
      /** Character offset where `text` starts; replayed chunks with offset < known length are ignored. */
      readonly offset: number; readonly text: string;
    }
  | { readonly type: 'turn.queued'; readonly notice: QueueNotice }
  | { readonly type: 'route.decided'; readonly threadId: string; readonly messageId: string; readonly decision: C2ARouteDecision }
  | { readonly type: 'message.appended'; readonly threadId: string; readonly messageId: string }
  | { readonly type: 'deliverables.updated'; readonly threadId: string; readonly turnId: string; readonly items: readonly DeliverableItem[] }
  | { readonly type: 'a2a.envelope'; readonly envelope: A2AEnvelope }
  | {
      readonly type: 'workflow.node'; readonly runId: string; readonly nodeId: string;
      readonly turnId: string | null; readonly state: TurnState;
    }
  | { readonly type: 'resync'; readonly reason: 'gap' | 'restart' | 'overflow' }
);
export type KernelEventType = KernelEvent['type'];
export type KernelEventOf<K extends KernelEventType> = Extract<KernelEvent, { readonly type: K }>;
