import type { BoardElement } from "./editor/board/scene.ts";
import type { BotAvatarCrop, MausState } from "./avatar.ts";
import type { DocActorRef, DocVersionSnapshot, EditorSelectionCapsule, InlineDiffHunk, TrashMetadata } from "./editor/contracts.ts";
import type { MediaEntityRef } from "./editor/media-proposal.ts";

export const SERVER_PORT = 19300;
export const DESKTOP_VITE_PORT = 15300;

/** 1. Core Identity & Contacts (Me · Friends · Projects · Bots) */
export interface UserProfile {
  id: string;
  name: string;
  avatarUrl?: string | null;
  irohNodeId: string;
  deviceName: string;
  p2pOnline: boolean;
  pairedDevices: Array<{ id: string; name: string; platform: "ios" | "mac"; online: boolean; lastSeenAt: number }>;
  /** The one bot that works only for you: it sits at the top of the sidebar and gathers everything waiting on you. */
  assistantBotId?: string | null;
  /** Set once the first-run setup is done; until then the app shows the setup flow. */
  onboardedAt?: number | null;
  /** Friend IDs explicitly authorized to inspect local bot runtime logs and stop stuck turns over P2P (legacy boolean list). */
  remoteDebugAllowedFriendIds?: string[];
  /** Per-friend 5-level remote debugging & remote agent permission policy. */
  remoteDebugPolicies?: Record<string, RemoteDebugPolicy>;
  /** Owner-approved permanent remote debug allow rules (for write_approve / rw_approve). */
  remoteDebugPermanentRules?: RemoteDebugApprovalRule[];
}

export type RemoteDebugPolicy = "off" | "readonly" | "write_approve" | "rw_approve" | "full";

export interface RemoteDebugApprovalRule {
  id: string;
  friendId: string;
  scope: "read" | "write" | "exec" | "stop" | "reset" | "all";
  pattern?: string;
  createdAt: number;
}

export interface RemoteBotRuntimeSnapshot {
  botId: string;
  botName: string;
  engine: string;
  model: string;
  busy: boolean;
  turnPhase: string;
  currentActivity: string | null;
  activeThreadId: string | null;
  startedAt: number | null;
  elapsedMs: number;
  activeToolCalls: Array<{ id: string; name: string; summary?: string; status: string }>;
  recentTerminalLines: string[];
  activeProcessCount: number;
  fetchedAt: number;
}

export type FriendRemoteControlPolicy = "off" | "ask" | "direct";

export interface Friend {
  id: string;
  name: string;
  note?: string;
  avatarUrl?: string | null;
  irohNodeId: string;
  status: "online" | "offline" | "pending_in" | "pending_out";
  lastSeenAt?: number | null;
  /** Peer's 3pace app version (e.g. "0.8.3"), exchanged during P2P profile/reconcile sync */
  appVersion?: string | null;
  remoteControlPolicy?: FriendRemoteControlPolicy;
  dmThreadId: string;
  addedAt: number;
}

/** Project shared content restrictions — enforced even when a project member uses their OWN Bot! */
export interface ProjectContentPolicy {
  allowMemberDocEdit: boolean;
  allowMemberSheetWrite: boolean;
  allowMemberMiniAppWrite: boolean;
  allowMemberExport: boolean;
  allowExternalShare: boolean;
}

export interface ProjectNormDoc {
  id: string;
  /** Ordered slot name shown at the top of Overview, e.g. "项目记忆" / "设计规范" / "费用与返佣" */
  slot: string;
  title: string;
  content: string;
  alwaysLoad?: boolean;
  order: number;
  updatedAt: number;
}

export type TeamRole = "owner" | "admin" | "member";

export type TeamPermissionDomain =
  | "read_chat"
  | "edit_content"
  | "code_system"
  | "external_comms"
  | "finance_trade"
  | "sensitive_admin";

export interface TeamMultisigRule {
  requiredApprovals: number; // >= 2 means everyone (including owner) needs N distinct approvals
  approverIds?: string[];    // optional subset of member IDs; if empty, any team member with the permission (or admin/owner) can vote
}

export interface TeamCustomPermissionRule {
  id: string;
  text: string;
  requiredApprovals: number;
}

export interface TeamPermissionsConfig {
  /** Keyed by member identifier ("me", friendId, or nodeId) */
  memberRoles: Record<string, TeamRole>;
  /** Keyed by member identifier; checked domains = direct execution without approval (even owner is not auto-granted everything!) */
  memberGrants: Record<string, TeamPermissionDomain[]>;
  /** Domains requiring >= N distinct approvals from anyone including owner */
  multisigRules: Partial<Record<TeamPermissionDomain, TeamMultisigRule>>;
  customRules?: TeamCustomPermissionRule[];
  updatedAt?: number;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  /** Optional custom project logo image (data URL or remote URL) */
  avatarUrl?: string | null;
  /** Optional Lucide icon identifier for the project logo */
  avatarIcon?: string | null;
  /** Optional accent color hex for the project logo */
  avatarColor?: string | null;
  /** Shared .md knowledge & rules injected into every Group inside this Project */
  sharedMarkdown: string;
  /** Ordered project specifications & memory slots (e.g. 项目记忆、设计规范、架构规范) */
  normDocs?: ProjectNormDoc[];
  memberFriendIds: string[];
  botIds: string[];
  memberBotIds?: string[];
  contentPolicy: ProjectContentPolicy;
  ownerNodeId?: string | null;
  permissions?: TeamPermissionsConfig | null;
  createdAt: number;
  updatedAt: number;
}

export type AiEngineId =
  | "codex"
  | "claude"
  | "antigravity"
  | "antigravity-acp"
  | "gemini"
  | "openai"
  | "grok"
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm"
  | "minimax"
  | "muse"
  | "step"
  | "hunyuan"
  | "doubao"
  | "ollama"
  | "local_openai";

export type ModelPlatformId =
  | "chatgpt"
  | "claude"
  | "gemini"
  | "grok"
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm"
  | "minimax"
  | "muse"
  | "step"
  | "hunyuan"
  | "doubao";

export type ModelFamily = "claude" | "gpt" | "gemini" | "grok";

export function detectModelPlatform(model?: string | null, engine?: AiEngineId | string | null, vendor?: string | null): ModelPlatformId {
  const m = (model ?? "").toLowerCase();
  const e = (engine ?? "").toLowerCase();
  const v = (vendor ?? "").toLowerCase();
  if (m.includes("claude") || m.includes("fable") || m.includes("opus") || m.includes("sonnet") || m.includes("haiku") || e === "claude" || v.includes("anthropic")) {
    return "claude";
  }
  if (m.includes("gemini") || e === "gemini" || e === "antigravity" || e === "antigravity-acp" || v.includes("google")) {
    return "gemini";
  }
  if (m.includes("grok") || e === "grok" || v.includes("xai")) {
    return "grok";
  }
  if (m.includes("deepseek") || e === "deepseek" || v.includes("deepseek")) {
    return "deepseek";
  }
  if (m.includes("kimi") || e === "kimi" || v.includes("moonshot")) {
    return "kimi";
  }
  if (m.includes("qwen") || e === "qwen" || v.includes("alibaba") || v.includes("qwen")) {
    return "qwen";
  }
  if (m.includes("glm") || e === "glm" || v.includes("zhipu") || v.includes("glm")) {
    return "glm";
  }
  if (m.includes("minimax") || m.includes("hailuo") || e === "minimax" || v.includes("minimax")) {
    return "minimax";
  }
  if (m.includes("muse") || e === "muse" || v.includes("muse")) {
    return "muse";
  }
  if (m.includes("step") || e === "step" || v.includes("stepfun")) {
    return "step";
  }
  if (m.includes("hunyuan") || m.includes("hy4") || e === "hunyuan" || v.includes("tencent")) {
    return "hunyuan";
  }
  if (m.includes("doubao") || m.includes("seed") || e === "doubao" || v.includes("bytedance") || v.includes("volc")) {
    return "doubao";
  }
  return "chatgpt";
}

export function detectModelFamily(model?: string | null, engine?: AiEngineId | string | null): ModelFamily {
  const m = (model ?? "").toLowerCase();
  const e = (engine ?? "").toLowerCase();
  if (m.includes("claude") || m.includes("fable") || m.includes("opus") || m.includes("sonnet") || m.includes("haiku") || e === "claude") {
    return "claude";
  }
  if (m.includes("gemini") || e === "gemini" || e === "antigravity" || e === "antigravity-acp") {
    return "gemini";
  }
  if (m.includes("grok") || e === "grok") {
    return "grok";
  }
  return "gpt";
}

export function compileSkillForModel(
  skill: Pick<SkillItem, "contentMd" | "modelRules">,
  model?: string | null,
  engine?: AiEngineId | string | null,
): string {
  let out = typeof skill.contentMd === "string" ? skill.contentMd : "";
  const rules = skill.modelRules ?? [];
  if (rules.length === 0) return out;

  const family = detectModelFamily(model, engine);
  const normModel = (model ?? "").trim().toLowerCase();

  for (const rule of rules) {
    const target = (rule.targetValue ?? "").trim().toLowerCase();
    if (!target) continue;
    const matched =
      rule.targetType === "family"
        ? target === family
        : normModel === target || normModel.replace(/[\s_-]+/g, "") === target.replace(/[\s_-]+/g, "");
    if (!matched) continue;

    const anchor = (rule.anchorText ?? "").trim();
    const rep = rule.replacementMd ?? "";

    if (rule.action === "append") {
      out = out.trimEnd() ? `${out.trimEnd()}\n\n${rep.trim()}` : rep.trim();
    } else if (rule.action === "omit") {
      if (anchor && out.includes(anchor)) {
        out = out.split(anchor).join("").replace(/\n{3,}/g, "\n\n").trim();
      } else if (!anchor) {
        return "";
      }
    } else if (rule.action === "replace") {
      if (anchor && out.includes(anchor)) {
        out = out.split(anchor).join(rep);
      } else if (!anchor) {
        out = rep;
      }
    }
  }
  return out.trim();
}

export type AboutMeCategory = "identity" | "preference" | "workspace" | "taboo";

export interface AboutMeMemoryItem {
  id: string;
  category: AboutMeCategory;
  content: string;
  enabled: boolean;
}

export interface BotGuardrailRule {
  id: string;
  name: string;
  description?: string;
  policy: "allow" | "confirm" | "deny";
  /** Poteto-style classification: deterministic server-side block/confirm vs concise soft engineering rule (capped <= 15) */
  kind?: "hard_block" | "soft_rule";
  scope?: "bot" | "project";
  /** Optional path/tool/command match pattern for deterministic hard_block enforcement */
  pattern?: string;
  /** Default true; 1-click toggle without deleting */
  enabled?: boolean;
  /** Number of times this guardrail intercepted/prevented a mistake */
  hitCount?: number;
  sourceMessageId?: string;
  createdAt?: number;
}

export interface TeamCustomPermission {
  id: string;
  name: string;
  description?: string;
  /** Default policy for team members ("confirm" recommended for sensitive actions like 资金交易) */
  defaultPolicy: "allow" | "confirm" | "deny";
  /** Optional per-member overrides (friendId/userId -> policy) */
  memberOverrides?: Record<string, "allow" | "confirm" | "deny">;
  createdAt: number;
}

/** Permission 1: What callers are allowed/forbidden to do with MY Bot on MY Mac */
export interface BotCallPolicy {
  /** Friend IDs or Project IDs allowed to invoke this bot ("*" = anyone in a group I pulled this bot into) */
  allowedCallers: string[];
  allowChatAndRead: boolean;
  allowDocAndSheetWrite: boolean;
  allowShellExecution: boolean;
  allowMiniAppWrite: boolean;
  allowBrowserControl: boolean;
  /** Computer Use / macOS Accessibility & AppleScript control (high-risk writes still require ActionCard) */
  allowOsControl?: boolean;
  /** Default false: shields owner's DM/private-file memory when bot speaks in multi-person groups */
  exposeOwnerPrivateMemoryInGroups: boolean;
  /** User-defined custom guardrail rules (manual add + allow/confirm/deny) */
  customGuardrails?: BotGuardrailRule[];
}

export interface BotSlashCommand {
  id: string;
  command: string;       // e.g. "review" (without leading slash)
  description: string;   // e.g. "审查代码改动并列出风险"
  promptTemplate: string;// e.g. "请仔细审查以下内容并按严重程度列出问题："
}

export interface Bot {
  id: string;
  name: string;
  title: string;
  ownerId: string;
  ownerName: string;
  ownerDeviceName: string;
  /** True when this bot belongs to a remote P2P friend and only participates when pulled into a shared group */
  isRemoteFriendBot?: boolean;
  /** True when the local user explicitly overrode a remote friend bot's engine/model/reasoningEffort for their turns */
  localModelOverride?: boolean;
  /** Snapshot of the remote bot owner's currently connected/available models (synced over P2P) */
  ownerAvailableModels?: Array<{ engine: AiEngineId; model: string; label?: string }>;
  /** Raw Iroh NodeId of the remote owner when isRemoteFriendBot is true */
  ownerNodeId?: string | null;
  avatarShape?: string | null;
  avatarColor?: string | null;
  avatarCrop?: BotAvatarCrop;
  avatarUrl?: string | null;
  mascotExpression?: MausState | null;
  engine: AiEngineId;
  model: string;
  /** Optional bound EngineAccountProfile ID (multi-account CLI support) */
  accountProfileId?: string | null;
  /** When set, this Bot belongs exclusively to this single Project (专属成员); null/omitted = 全局常驻 */
  exclusiveProjectId?: string | null;
  /** Execution target environment: current macOS session, isolated Linux container, or Background Mac */
  runtimeTarget?: "local_mac" | "linux_sandbox" | "background_mac";
  /** Layer 1: General skill/methodology memory usable across groups */
  memoryGeneral: string;
  /** Layer 2: Owner-private context shielded from external groups unless explicitly allowed */
  memoryOwnerPrivate: string;
  systemPrompt: string;
  callPolicy: BotCallPolicy;
  skillIds: string[];
  slashCommands?: BotSlashCommand[];
  busy: boolean;
  /** Fine-grained 8-state turn lifecycle for live thinking feedback (local & P2P remote) */
  turnPhase?: BotTurnPhase;
  /** Thread ID where this bot is currently active (prevents cross-group thinking bleed) */
  activeThreadId?: string | null;
  /** Live surface the bot is currently touching (opens its live screen on click) */
  activeSurface?: "file" | "terminal" | "web" | null;
  /** Thinking effort level for CLI / reasoning models */
  /** Native model thinking/reasoning effort level (model-specific values) */
  effortLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  /** Max concurrent turns for this bot (default 1 for normal bots; primary assistant is unlimited) */
  maxConcurrency?: number;
  /** Whether proactive auto-patrol is enabled for this bot */
  autoPatrolEnabled?: boolean;
  /** Personal assistant dispatch scope: "all" (AI + real human members, default) or "real_members_only" (coordinate/handoff to humans only, never spawn/delegate to AI) */
  dispatchScope?: "all" | "real_members_only";
  /** Native raw CLI session fields (zero 3pace system prompt, optional 3pace MCP) */
  nativeRawSession?: boolean;
  nativeAttachMcp?: boolean;
  nativeEphemeral?: boolean;
  nativeEngine?: "claude" | "codex" | "antigravity-acp";
  currentActivity?: string | null;
  dmThreadId: string;
  createdAt: number;
}

export type BotTurnPhase =
  | "idle"
  | "accepted"
  | "queued"
  | "starting"
  | "thinking"
  | "reading"
  | "searching"
  | "operating"
  | "editing"
  | "testing"
  | "delegating"
  | "collaborating"
  | "reviewing"
  | "writing"
  | "waiting_approval";

export const BOT_TURN_PHASE_LABELS: Record<BotTurnPhase, string> = {
  idle: "空闲",
  accepted: "已接单",
  queued: "排队中",
  starting: "接单中",
  thinking: "思考中",
  reading: "读取中",
  searching: "查询中",
  operating: "操作中",
  editing: "动手中",
  testing: "测试验证中",
  delegating: "派单中",
  collaborating: "协作执行中",
  reviewing: "审核中",
  writing: "撰写回复中",
  waiting_approval: "等你拍板",
};

export function isActiveBotTurnPhase(phase?: BotTurnPhase | null): boolean {
  return Boolean(phase && phase !== "idle");
}

/** 2. Conversations & Groups (No private/shared split — ONLY who is pulled in!) */
export type DefaultResponderMode =
  | { kind: "bot"; botId: string }
  | { kind: "auto" }
  | { kind: "mention_only" };

export interface WorkflowStepDef {
  id: string;
  title: string;
  botId: string;
  instruction: string;
  requireApproval?: boolean;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description?: string;
  groupId?: string | null;
  requirePlanApproval?: boolean;
  steps: WorkflowStepDef[];
  updatedAt: number;
}

export type WorkflowItem = WorkflowDefinition;

export type RhythmWorkMode = "auto" | "solo" | "dispatch" | "parallel" | "self_claim" | "blind";
export type RhythmSpecSplit = "auto" | "off" | "on";
/**
 * Design-First mode (evolution of specSplit):
 * - "auto": small tasks run directly; complex/multi-module/permission/UI changes run Design First
 * - "off": skip design phase, execute immediately
 * - "self_design": Turn 1 read-only self-interview & architecture spec -> auto-wakes Turn 2 execution
 * - "align_first": Turn 1 designs clear parts & pops <=5-question Interview Card -> commits Spec & executes
 */
export type RhythmDesignFirst = "auto" | "off" | "self_design" | "align_first";
export type RhythmApprovalMode = "auto" | "off" | "on";
export type RhythmExecution = "auto" | "direct" | "confirm_first" | "verify_on_edit" | "tdd" | "sdd";
export type RhythmEffort = "auto" | "low" | "medium" | "high" | "max";
export type RhythmDispatchStrategy = "auto" | "parallel" | "pool" | "arena";
export type ModelTierId = "flagship" | "sub_flagship" | "mainstream" | "value";
export type RhythmModelTier = "auto" | ModelTierId | "light" | "balanced" | "heavy";
export type RhythmVerification =
  | "auto"
  | "none"
  | "off"
  | "basic_check"
  | "full_test"
  | "auto_check"
  | "independent_review";
export type RhythmVerifierModel = "auto" | "self" | "same_model" | (string & {});

export interface CoreWorkflowRhythm {
  id: string;
  builtIn?: boolean;
  name: string;
  description?: string;
  workMode: RhythmWorkMode;
  specSplit?: RhythmSpecSplit;
  designFirst?: RhythmDesignFirst;
  approvalMode?: RhythmApprovalMode;
  execution: RhythmExecution;
  effortLevel?: RhythmEffort;
  defaultEffort: RhythmEffort;
  dispatchStrategy: RhythmDispatchStrategy;
  modelTier: RhythmModelTier;
  verification: RhythmVerification;
  verifierModel?: RhythmVerifierModel;
  requirePlanApproval?: boolean;
  updatedAt?: number;
}

export type DiscussionStyleId =
  | "auto"
  | "listen_collect"
  | "research_first"
  | "interview"
  | "free"
  | "listen"
  | "parallel";

export type DiscussionStyle = DiscussionStyleId;

export interface DiscussionChannelState {
  enabled: boolean;
  style: DiscussionStyleId;
  thinking?: "none" | "low" | "medium" | "high";
  /**
   * When `enabled` ("获准再动手") is active, an explicit greenlight (phrase or button click)
   * grants a single-delivery write unlock that automatically re-locks after the turn completes.
   */
  oneShotWriteUnlocked?: boolean;
  unlockedAt?: number | null;
}

/**
 * Group recipient routing mode in composer:
 * - "mention_only": only trigger AI when explicitly @mentioned (safe default for multi-human groups)
 * - "auto": automatic model/capability matching among idle group members
 * - "by_member": route by @mention, reply target, or group default lead member
 * - "model:<modelSlug>": route to an idle group member running the chosen model
 */
export type GroupRecipientRouting = "mention_only" | "auto" | "by_member" | `model:${string}`;

export type WorkflowExecutionMode = "solo" | "parallel" | "self_claim" | "blind";

export type LiveTaskCardPhase =
  | "proposed"
  | "awaiting_approval"
  | "dispatching"
  | "running"
  | "summarizing"
  | "completed"
  | "cancelled";

export type ProposedWorkflowMode =
  | "solo"
  | "parallel"
  | "self_claim"
  | "pipeline"
  | "blind_arena"
  | "multi_bot";

export type ProposedWorkflowNodeKind =
  | "ai"
  | "approval_gate"
  | "notify"
  | "script"
  | "miniapp"
  | "emit_doc";

export type PermissionMode = "discuss" | "review_each" | "default" | "full_auto" | "approval";

export type ProposedWorkflowBlindDecisionMode = "user_pick" | "ai_auto";
export type ProposedWorkflowPlanMode = "skip" | "light" | "design";
export type ProposedWorkflowExecuteMode = "direct" | "tdd" | "readonly";
export type ProposedWorkflowVerifyMode = "self" | "independent";

export interface ProposedWorkflowStepSpec {
  id?: string;
  title: string;
  role?: string;
  instruction: string;
  thinkingModules?: string[];
  skills?: string[];
  model?: string;
  effort?: string;
  targetBotName?: string;
  targetBotId?: string;
  assigneeKind?: "bot" | "temp_worker" | "human";
  assigneeName?: string;
  description?: string;
  nodeKind?: ProposedWorkflowNodeKind;
  blindDecisionMode?: ProposedWorkflowBlindDecisionMode;
  planMode?: ProposedWorkflowPlanMode;
  executeMode?: ProposedWorkflowExecuteMode;
  verifyMode?: ProposedWorkflowVerifyMode;
  verifyModel?: string;
  verifyBotName?: string;
  maxRetries?: number;
}

export interface ProposedWorkflowWaveSpec {
  name?: string;
  title?: string;
  mode?: "parallel" | "sequential";
  steps?: ProposedWorkflowStepSpec[];
  workers?: ProposedWorkflowStepSpec[];
}

export interface ProposedWorkflowNotifySpec {
  inbox?: boolean;
  push?: boolean;
  group?: boolean;
}

export interface ProposedWorkflowSpec {
  mode: ProposedWorkflowMode;
  title: string;
  summary?: string;
  steps: ProposedWorkflowStepSpec[];
  waves?: ProposedWorkflowWaveSpec[];
  notifyOnComplete?: ProposedWorkflowNotifySpec;
  blindDecisionMode?: ProposedWorkflowBlindDecisionMode;
  planMode?: ProposedWorkflowPlanMode;
  executeMode?: ProposedWorkflowExecuteMode;
  verifyMode?: ProposedWorkflowVerifyMode;
  verifyModel?: string;
  verifyBotName?: string;
  maxRetries?: number;
  approvalRequired?: boolean;
  approvalPrompt?: string;
  scopeSummary?: string;
  skills?: string[];
  thinkingModules?: string[];
}

export interface LiveTaskReviewGate {
  mode: "none" | "self" | "independent";
  reviewerBotId?: string | null;
  reviewerName?: string | null;
  reviewerModel?: string | null;
  maxRetries?: number;
  retryCount?: number;
  status: "pending" | "running" | "passed" | "failed" | "skipped";
  summary?: string | null;
}

export interface LiveTaskApprovalGate {
  required: boolean;
  label?: string | null;
  approverUserId?: string | null;
  status: "not_required" | "pending" | "waiting" | "approved" | "rework_requested";
  decidedAt?: number | null;
  feedback?: string | null;
}

export interface LiveTaskWorkerSlot {
  id: string;
  role: string;
  engine: AiEngineId;
  model: string;
  effortLevel?: Bot["effortLevel"];
  task: string;
  status: "pending" | "running" | "done" | "failed";
  startedAt?: number;
  completedAt?: number;
  summary?: string;
  output?: string;
  workerSessionId?: string;
  toolCalls?: Array<{ id: string; name: string; summary?: string; status: "running" | "done" }>;
}

export interface LiveTaskClaimItem {
  id: string;
  title: string;
  prompt: string;
  status: "pending" | "claimed" | "done" | "failed";
  claimedByWorkerId?: string | null;
  claimedByLabel?: string | null;
  startedAt?: number;
  completedAt?: number;
  summary?: string;
  output?: string;
}

export interface LiveTaskBlindResult {
  summary?: string;
  labRunId?: string | null;
  savedAsReference?: boolean;
  winnerWorkerId?: string | null;
  rankings?: Array<{
    workerId: string;
    role: string;
    model: string;
    effortLevel?: Bot["effortLevel"];
    score?: number;
    comment?: string;
    output?: string;
    durationMs?: number;
  }>;
}

export type WakeupTriggerKind = "on_bot_complete" | "on_process_exit" | "on_file_change" | "after_delay";

export interface AgentWakeup {
  id: string;
  threadId: string;
  subscriberBotId: string;
  subscriberBotName: string;
  triggerKind: WakeupTriggerKind;
  targetBotId?: string | null;
  targetBotName?: string | null;
  targetProcessId?: string | null;
  targetFilePath?: string | null;
  triggerAt?: number | null;
  instruction: string;
  status: "pending" | "fired" | "cancelled";
  createdBy: "user" | "bot";
  createdAt: number;
  firedAt?: number | null;
  cardMessageId?: string | null;
}

export interface LoopLedgerEntry {
  round: number;
  summary: string;
  metric?: string | null;
  status: "running" | "passed" | "failed" | "no_progress";
  finishedAt?: number | null;
}

export type WorkflowTopMode = "none" | "discuss" | "execute";
/**
 * Approval friction policy:
 * - "auto_internal" (default): internal routine work (project code/doc edits, internal 3pace group messages,
 *   bot-to-bot handoffs, running tests) executes silently without interrupting the user; ONLY high-risk external/
 *   irreversible actions or explicit "confirm" Poteto guardrails prompt for approval.
 * - "strict": prompt before mutating steps.
 */
export type ApprovalReleasePolicy = "auto_internal" | "strict";

export interface InterviewQuestion {
  id: string;
  prompt: string;
  options: string[];
  multiSelect?: boolean;
  recommended?: string;
  answer?: string | string[] | null;
  customText?: string;
}

export interface InterviewSession {
  id: string;
  threadId: string;
  botId: string;
  topic: string;
  status: "active" | "completed" | "cancelled";
  pageSize: number;
  questions: InterviewQuestion[];
  answeredIds: string[];
  summaryMarkdown?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface LoopRunState {
  id: string;
  threadId: string;
  botId: string;
  currentRound: number;
  maxRounds: number | null;
  status: "running" | "waiting_process" | "paused" | "awaiting_approval" | "completed" | "stopped";
  consecutiveNoProgress: number;
  ledger: LoopLedgerEntry[];
  waitingReason?: string | null;
  cardMessageId?: string | null;
  /** Persisted goal prompt for crash/restart auto-resume */
  goalPrompt?: string;
  /** Optional deterministic shell command run after each round to score pass/fail objectively */
  verifyCommand?: string | null;
  /** Optional delay between rounds in ms (e.g. 3600_000 for hourly research loops) */
  intervalMs?: number | null;
  nextRunAt?: number | null;
  interruptedByRestart?: boolean;
  updatedAt: number;
}

export interface LiveTaskCardPayload {
  taskLineId: string;
  mode: WorkflowExecutionMode;
  specEnabled: boolean;
  approvalRequired: boolean;
  phase: LiveTaskCardPhase;
  leadBotId: string;
  title: string;
  startedAt: number;
  updatedAt: number;
  toolCallCount?: number;
  scopeSummary?: string | null;
  activityHeartbeat?: string | null;
  steps?: Array<{
    id: string;
    title: string;
    prompt?: string;
    description?: string;
    assigneeKind?: "bot" | "temp_worker" | "human";
    assigneeBotId?: string | null;
    assigneeName?: string | null;
    model?: string | null;
    effort?: string | null;
    status: "pending" | "running" | "done" | "blocked" | "failed";
    startedAt?: number;
    completedAt?: number;
    toolCalls?: Array<{ id: string; name: string; summary?: string; status: "running" | "done" }>;
  }>;
  workers?: LiveTaskWorkerSlot[];
  reviewGate?: LiveTaskReviewGate | null;
  approvalGate?: LiveTaskApprovalGate | null;
  claimPool?: {
    tasks: LiveTaskClaimItem[];
    workers: Array<{
      id: string;
      role: string;
      engine: AiEngineId;
      model: string;
      effortLevel?: Bot["effortLevel"];
      status: "idle" | "running" | "done";
    }>;
  };
  blindResult?: LiveTaskBlindResult;
  loopState?: LoopRunState | null;
  proposedWorkflow?: ProposedWorkflowSpec;
}

export type SharedScreenKind = "cloud_computer" | "sandbox" | "host_screen" | "miniapp" | "browser";

export interface GroupSharedScreenState {
  activeKind: SharedScreenKind | null;
  /** For host_screen, defaults to true so bots can use Computer Use directly when host screen is opened. */
  computerUseEnabled?: boolean;
  /** Optional current URL when activeKind === "browser" */
  browserUrl?: string | null;
  /** Optional active miniapp id when activeKind === "miniapp" */
  miniAppId?: string | null;
  openedBy?: string | null;
  updatedAt: number;
}

export interface Group {
  id: string;
  name: string;
  projectId?: string | null;
  ownerNodeId?: string | null;
  memberFriendIds: string[];
  memberBotIds: string[];
  defaultResponder: DefaultResponderMode;
  /** Composer routing selection ("auto" | "by_member" | "model:<slug>") */
  recipientRouting?: GroupRecipientRouting;
  workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
  specEnabled?: boolean;
  activeSkillIds?: string[];
  activeWorkflowId?: string | null;
  /** Optional sticky or last-used CoreWorkflowRhythm ID */
  activeRhythmId?: string | null;
  /** Top-level continuous optimization loop toggle layered above any workflow rhythm */
  loopEnabled?: boolean;
  /** Max loop rounds (default 10; null = unlimited) */
  loopMaxRounds?: number | null;
  /** Orthogonal plan-approval gate: require execution_plan ActionCard before edits/dispatch */
  requirePlanApproval?: boolean;
  /** Optional read-only discussion channel state for this group */
  discussionState?: DiscussionChannelState | null;
  /** Optional shared screen state visible to all members & bots in this group */
  sharedScreen?: GroupSharedScreenState | null;
  /** Group-level ordered norm docs when group has no parent project */
  normDocs?: ProjectNormDoc[];
  thinkingPresetId?: string | null;
  threadId: string;
  createdAt: number;
  updatedAt?: number;
}

export interface ThreadReadReceipt {
  userId: string;
  userName: string;
  avatar?: string | null;
  lastReadMessageId?: string | null;
  lastReadAt: number;
}

export interface ThreadSummary {
  id: string;
  kind: "group" | "bot_dm" | "friend_dm";
  targetId: string; // groupId | botId | friendId
  title: string;
  subtitle?: string;
  projectId?: string | null;
  projectName?: string | null;
  pinned: boolean;
  /** WeChat-style "Don't show this chat" — hidden until searched or new message arrives */
  hidden: boolean;
  unreadCount: number;
  lastMessagePreview: string;
  lastMessageAt: number;
  readReceipts?: Record<string, ThreadReadReceipt>;
  /** Top-level continuous optimization loop toggle for DM/group threads */
  loopEnabled?: boolean;
  /** Max loop rounds (default 10; null = unlimited) */
  loopMaxRounds?: number | null;
  /** Non-destructive compacted context summary for fresh CLI sessions */
  contextSummary?: string | null;
  /** Timestamp when thread context was last compacted */
  compactedAt?: number | null;
  /** Message ID up to which older messages were summarized into contextSummary */
  compactedUpToMessageId?: string | null;
  permissionMode?: PermissionMode;
  /** Temporary ephemeral session that can be discarded without polluting memory or persistent history */
  ephemeral?: boolean;
  /** Enforces physical read-only mode (no file/shell/memory/send mutations) */
  readOnly?: boolean;
  /** Pure native raw CLI session: zero 3pace system prompt injected (100% native harness & KV cache) */
  nativeRawSession?: boolean;
  /** Default true: keeps threepace_collab MCP mounted even in native raw session mode */
  nativeAttachMcp?: boolean;
  /** Temporary/incognito native session toggle (no long-term memory saved) */
  nativeEphemeral?: boolean;
  /** Selected native CLI engine for native raw session */
  nativeEngine?: "claude" | "codex" | "antigravity-acp";
}

export interface FileContextCapsule {
  targetKind: "doc" | "sheet" | "local_file";
  targetId: string;
  title: string;
  selectionLabel?: string; // e.g. "C2:G10" or "L340-370"
  /** Track 0 structured selection (block ids, base version, excerpt); sanitised by the server on intake */
  editor?: EditorSelectionCapsule;
  /** Server-owned: doc head version stamped on intake (client values are discarded) */
  serverHeadVersionId?: string | null;
  /**
   * Server-owned: every principal that must be allowed to read the target before its content may enter a bot turn
   * (authenticated request identity, claimed sender, verified P2P peer). Client / peer supplied values are discarded.
   */
  authorizedReaders?: string[];
}

export interface ActionCardPayload {
  id: string;
  kind: "permission_confirm" | "login_required" | "execution_plan" | "email_send_confirm" | "login_challenge";
  status: "pending" | "approved_once" | "approved_always" | "approved_session" | "denied" | "signed_in";
  botId: string;
  botName: string;
  surface: "mini_app" | "browser" | "shell" | "file_share" | "os_control";
  targetName: string;
  actionSummary: string;
  /** Structured email draft payload when kind === "email_send_confirm" */
  emailDraft?: {
    to: string;
    cc?: string;
    subject: string;
    body: string;
    attachments?: string[];
    accountId?: string;
    /** Internal-only AI judgement reason displayed on the confirmation card — NEVER sent in the customer email body */
    reason?: string;
    /** Optional Gmail threadId to reply within the same thread */
    replyToThreadId?: string;
  };
  /** Structured dynamic login challenge fields when kind === "login_challenge" (values NEVER persisted in DB) */
  loginChallenge?: {
    appId?: string;
    siteName: string;
    url: string;
    fields: Array<{
      name: string;
      label: string;
      kind: "email" | "username" | "password" | "otp" | "text";
      required?: boolean;
      placeholder?: string;
    }>;
    canFetchEmailOtp?: boolean;
    emailHint?: string;
    rememberable?: boolean;
    savedCredential?: { username?: string; savedAt: number } | null;
    otpMode?: "credentials" | "otp_permission" | "otp_manual";
    otpSourceHint?: string;
  };
  sensitiveAction?: {
    category: "payment" | "transfer" | "delete" | "publish" | "external_send" | "critical_settings";
    origin: string;
    tool: string;
  };
  planSteps?: string[];
  planDispatches?: Array<{ botName: string; model?: string; task: string }>;
  permissionDomain?: TeamPermissionDomain;
  requiredApprovals?: number;
  approvals?: Array<{ actorId: string; actorName: string; approvedAt: number }>;
  eligibleApproverIds?: string[];
  ownerNodeId?: string | null;
  /** "business" = approved by task requester/initiator; "asset_security" = approved by device/bot owner */
  approvalScope?: "business" | "asset_security";
  requesterUserId?: string | null;
  requesterName?: string | null;
  resolvedAt?: number;
  /**
   * Exact operation a one-time approval authorizes (os_control). `fingerprint` is a SHA-256 over the
   * canonicalized tool arguments, so an approval for one click/script cannot authorize a different
   * tool or a script edited after review.
   */
  boundOperation?: { tool: string; fingerprint: string };
}

export type ActionCard = ActionCardPayload;

export type AssignmentStatus = "queued" | "running" | "waiting_user" | "done" | "failed" | "cancelled";

export interface AssignmentItem {
  id: string;
  batchId?: string;
  parentThreadId: string;
  targetThreadId: string;
  fromBotId: string;
  toBotId: string;
  toBotName: string;
  message: string;
  status: AssignmentStatus;
  resultSummary?: string;
  hopDepth?: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
}

export interface SkillSharePayload {
  skillId: string;
  name: string;
  slug: string;
  description: string;
  version: string;
  author: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: "image" | "file";
  url: string;
  localPath?: string;
  textPreview?: string;
}

export interface MessageReaction {
  emoji: string;
  userId: string;
  userName: string;
  avatar?: string | null;
  createdAt: number;
}

export interface Message {
  id: string;
  threadId: string;
  role: "user" | "bot" | "system";
  senderUserId?: string;
  senderName?: string;
  senderBotId?: string;
  kind: "text" | "action_card" | "skill_share" | "workflow_plan" | "task_card";
  text: string;
  replyToId?: string | null;
  pinned?: boolean;
  editedAt?: number | null;
  reactions?: MessageReaction[];
  attachments?: ChatAttachment[];
  reviewDiffIds?: string[];
  contextCapsule?: FileContextCapsule | null;
  /**
   * Every structured capsule of a multi-file / multi-block AI request (Track 0 contract, validated by the server
   * with `sanitizeEditorCapsules`). `contextCapsule` stays the legacy single-chip view of the first one.
   */
  contextCapsules?: EditorSelectionCapsule[] | null;
  actionCard?: ActionCardPayload | null;
  skillShare?: SkillSharePayload | null;
  liveTaskCard?: LiveTaskCardPayload | null;
  blindResult?: LiveTaskBlindResult | null;
  workflowSteps?: Array<{ id: string; title: string; botId: string; botName: string; status: "pending" | "running" | "done" }>;
  /**
   * Set when `text` embeds untrusted third-party data (e.g. an inbound email's sender/subject).
   * Prompt builders must render such messages as quoted external data, never as system/operator text.
   */
  untrustedExternalSource?: "email" | "im";
  /** Set on bot replies produced during discuss / approve-before-execute mode so UI can render a 「开工」 button */
  needsStartApproval?: boolean;
  /** User ID that triggered this bot reply (e.g. "me" or P2P friend ID) */
  triggeredByUserId?: string;
  /** Silent custom-sender notification message (0 AI cost, never wakes bots by default) */
  isNotifier?: boolean;
  /** Optional badge label rendered next to a notifier's senderName (e.g. "通知器") */
  notifierBadge?: string | null;
  /** Optional accent color for a notifier badge/avatar */
  notifierColor?: string | null;
  /** Message visibility: "public" (default, user-facing) or "internal" (bot-to-bot dispatch/relay) */
  visibility?: "public" | "internal";
  /** Structured delivery semantics for bot/system messages */
  deliveryKind?: "ack" | "progress" | "final" | "approval";
  permissionMode?: PermissionMode;
  createdAt: number;
}

export interface NeedsYouItem {
  id: string;
  threadId: string;
  threadTitle: string;
  actionCardId?: string;
  taskLineId?: string;
  routineId?: string;
  remoteSessionId?: string;
  kind: "permission" | "login" | "routine_error" | "approval" | "blind_pick" | "remote_control";
  botId?: string;
  botName?: string;
  summary: string;
  createdAt: number;
}

/** 3. Right Dock: Task Line, Subagents, Review Diffs, Artifacts, Live Surface & Terminal */
export interface SubagentRun {
  id: string;
  role: string;
  botId: string;
  status: "running" | "done" | "failed";
  summary: string;
  startedAt: number;
}

export interface TaskLineItem {
  id: string;
  threadId: string;
  title: string;
  status: "running" | "waiting_user" | "done" | "failed";
  leadBotId: string;
  steps: Array<{ id: string; title: string; status: "pending" | "running" | "done" | "blocked"; assigneeName?: string }>;
  subagents: SubagentRun[];
  liveTaskCard?: LiveTaskCardPayload | null;
  cardMessageId?: string | null;
  progressPct?: number;
  createdAt?: number;
  completedAt?: number | null;
  source?: "live" | "history";
  updatedAt: number;
}

export interface ReviewDiffItem {
  id: string;
  threadId: string;
  docId?: string | null;
  localFilePath?: string | null;
  targetTitle: string;
  /** "file_ops": batch rename / move proposal (one hunk per op, applied server-side on accept). */
  kind: "code" | "sheet" | "doc" | "file_ops" | "board";
  botId: string;
  botName: string;
  summary: string;
  additions: number;
  deletions: number;
  beforeText: string;
  afterText: string;
  /** Whether the local file existed before this edit (false = newly created file, safe to unlink on revert) */
  existedBefore?: boolean;
  /** Workspace root / cwd where the edit was executed (used to validate revert path boundary) */
  workspaceRoot?: string | null;
  /** "partial" = some hunks accepted, some rejected (Track 0 per-hunk review) */
  status: "pending" | "accepted" | "reverted" | "partial";
  /** Track 0 unified AI diff: per-hunk breakdown (optional, back-compatible) */
  hunks?: InlineDiffHunk[];
  /** Doc version before the AI write */
  baseVersionId?: string | null;
  /** Doc version produced by the AI write */
  afterVersionId?: string | null;
  /**
   * kind "board" (Track 4): hunks anchor node units; the proposed elements live in the doc as ghost elements
   * (`customData.ghost`) until each hunk is landed (accept) or discarded (reject).
   */
  /** kind "file_ops": the structured op behind each hunk (same order / ids as `hunks`). */
  fileOps?: FileOpProposal[];
  /**
   * Design / image-layer proposals: the official body is NOT written by the AI. `afterText` holds the pending
   * After; accepting a hunk applies exactly its entities onto the current body (per-entity stale check, new
   * version), rejecting writes nothing. No `afterVersionId` exists until something is accepted.
   */
  pendingApply?: boolean;
  /**
   * Track 8 · AI media proposal: the formal project was NOT changed; each hunk (one timeline entity, media time
   * anchor) lands on accept. hunk id → the entity it changes.
   */
  mediaProposal?: { refs: Record<string, MediaEntityRef> };
  createdAt: number;
}

/** One reviewed file-center op. `before*` is the state the proposal was made against (stale check on accept). */
export interface FileOpProposal {
  hunkId: string;
  docId: string;
  op: "rename" | "move";
  beforeTitle: string;
  afterTitle: string;
  beforeParentId: string | null;
  afterParentId: string | null;
}

export interface ArtifactItem {
  id: string;
  threadId: string;
  docId?: string | null;
  localFilePath?: string | null;
  title: string;
  kind: "doc" | "sheet" | "board" | "slide" | "code" | "pdf";
  createdByBotId?: string | null;
  createdByName: string;
  pinnedAt: number;
}

export interface BackgroundProcessItem {
  id: string;
  threadId?: string | null;
  title: string;
  command: string;
  cwd: string;
  pid?: number;
  port?: number | null;
  status: "running" | "stopped" | "failed";
  logs: string[];
  startedAt: number;
}

/** 4. Unified Docs + Sheet + PDF Template + Board + Slide + UI Design + Code + Media Director */
export type DocKind = "doc" | "sheet" | "pdf" | "pdf_template" | "board" | "slide" | "design" | "code" | "media" | "file" | "folder";

export interface MessageDocRef {
  docId: string;
  title: string;
  kind: DocKind;
  action: "created" | "updated" | "imported";
}

export interface MiniAppDuoRailItem {
  id: string;
  label: string;
  icon?: string;
  badge?: number | string;
  active?: boolean;
}

export interface MiniAppDuoLayoutPayload {
  isDuo: boolean;
  isSplitWide: boolean;
  railEdge: "right" | "left" | null;
  railWidth: number;
  viewport: { width: number; height: number };
}

export interface EventTriggerRule {
  id: string;
  name: string;
  enabled: boolean;
  source: "email" | "webhook" | "cron";
  /** Filter pattern (e.g. sender/subject regex for email, path token for webhook, cron expr for cron) */
  matchFilter: string;
  targetThreadId: string;
  targetBotId?: string | null;
  skillSlug?: string | null;
  /** When true, Bot creates external draft (e.g. Gmail Draft) + posts ActionCard in group for 1-click send */
  draftWithApproval?: boolean;
  lastTriggeredAt?: number | null;
  createdAt: number;
}

export type NotifyTarget = "owner_only" | "room_all" | "specific_members";

export interface InboxEmailThreadMessage {
  id: string;
  threadId?: string;
  from: string;
  to?: string;
  subject?: string;
  date: string;
  timestampMs?: number;
  body: string;
  isSent?: boolean;
}

export interface ScriptRoutineConfig {
  id: string;
  name: string;
  enabled: boolean;
  /** Standard 5-field cron or interval minutes */
  schedule: string;
  command: string;
  cwd?: string | null;
  /** Zero-AI by default: only wake this Bot if script exits non-zero */
  onFailureWakeBotId?: string | null;
  onFailureThreadId?: string | null;
  /** Notification mode on non-zero exit. Defaults to "inbox_only" to avoid spamming group chats. */
  notifyMode?: "inbox_only" | "chat_and_wake";
  /** Recipient scope for alerts/notifications: owner only (private), whole room, or specific member DMs. */
  notifyTarget?: NotifyTarget;
  /** Target member friend IDs (or node IDs) when notifyTarget === "specific_members". */
  notifyMemberIds?: string[];
  /** When true, failures do not create new script_routine_alert inbox items or push notifications */
  muted?: boolean;
  lastRunAt?: number | null;
  lastExitCode?: number | null;
  lastOutputSnippet?: string | null;
  createdAt: number;
}

export interface CloudSyncShareGrant {
  id: string;
  targetKind: "friend" | "group" | "project";
  targetId: string;
  targetName: string;
  issuedToken: string;
  revoked?: boolean;
  createdAt: number;
}

export interface CloudSyncConfig {
  enabled: boolean;
  cloudUrl: string;
  adminSecret?: string;
  syncMyAll: boolean;
  syncAttachments: boolean;
  maxAttachmentMb: number;
  e2eeEnabled: boolean;
  shares: CloudSyncShareGrant[];
  lastSyncedAt?: number | null;
  lastError?: string | null;
}

/** 5. Unified Workflow Net (Standing Triggered Flows + Ephemeral Run-Time Flows) */
export type WorkflowNetKind = "standing" | "run";
export type WorkflowNetNodeType = "trigger" | "agent" | "parallel" | "loop" | "gate" | "action";
export type WorkflowBlockKind =
  | "interview"
  | "design"
  | "execute"
  | "test"
  | "dispatch"
  | "converge"
  | "return"
  | "archive";
export type WorkflowEffortLevel = "low" | "medium" | "high";
export type WorkflowExecuteMode = "direct" | "tdd" | "readonly";
export type WorkflowDispatchCategory = "blind" | "parallel" | "pool";
export type WorkflowTestMethod = "unit_build" | "browser_check" | "script";
export type WorkflowConvergeMode = "blind_judge" | "merge" | "present_all";

export interface WorkflowNetParallelBranch {
  id: string;
  label: string;
  botId?: string | null;
  botName?: string | null;
  access?: "read" | "write";
  instruction?: string;
}

export interface WorkflowNetNodeConfig {
  /** Lego block semantics (7 fixed blocks + optional archive) */
  blockKind?: WorkflowBlockKind;
  /** Universal approval sticker attachable to ANY block ("✋ 需我拍板") */
  requireApproval?: boolean;
  /** Thinking / execution effort level */
  effort?: WorkflowEffortLevel;
  /** Execute block mode: direct edit / TDD / read-only research */
  executeMode?: WorkflowExecuteMode;
  /** Test block method */
  testMethod?: WorkflowTestMethod;
  /** Dispatch (fork) block category & shared inner-branch pipeline toggles */
  dispatchCategory?: WorkflowDispatchCategory;
  branchDesignFirst?: boolean;
  branchExecuteMode?: WorkflowExecuteMode;
  branchTestAfter?: boolean;
  /** Converge block mode & optional independent acceptance review */
  convergeMode?: WorkflowConvergeMode;
  independentReview?: boolean;
  reviewerBotId?: string | null;
  reviewerBotName?: string | null;
  /** Return (retry/jump-back) block config */
  returnTargetNodeId?: string | null;
  returnMaxCount?: number;
  returnCondition?: "on_fail" | "always";
  /** trigger */
  triggerKind?: "manual" | "email" | "webhook" | "cron" | "script_fail";
  matchFilter?: string;
  schedule?: string;
  /** agent */
  botId?: string | null;
  botName?: string | null;
  access?: "read" | "write";
  instruction?: string;
  /** Optional TDD / blind / interview execution hints */
  tddMode?: boolean;
  blindMode?: boolean;
  interviewFirst?: boolean;
  /** Stop-hook verification retries when verifyCommand fails on an agent/parallel node */
  maxVerifyRetries?: number;
  /** parallel */
  branches?: WorkflowNetParallelBranch[];
  /** loop */
  maxRounds?: number;
  verifyCommand?: string;
  intervalMs?: number;
  /** gate */
  approverKind?: "requester" | "owner";
  rejectTargetNodeId?: string | null;
  /** action (zero-AI) */
  actionKind?: "script" | "post_message" | "append_doc";
  command?: string;
  targetThreadId?: string;
  targetDocId?: string;
  messageTemplate?: string;
}

export interface WorkflowNetNode {
  id: string;
  type: WorkflowNetNodeType;
  label: string;
  x: number;
  y: number;
  config: WorkflowNetNodeConfig;
}

export interface WorkflowNetEdge {
  id: string;
  from: string;
  to: string;
  condition?: string;
}

export interface WorkflowNetDefinition {
  id: string;
  name: string;
  description?: string;
  kind: WorkflowNetKind;
  enabled: boolean;
  builtIn?: boolean;
  threadId?: string | null;
  projectId?: string | null;
  nodes: WorkflowNetNode[];
  edges: WorkflowNetEdge[];
  createdBy?: "user" | "bot";
  initiatorBotId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowNetNodeRunState {
  status: "pending" | "running" | "waiting_gate" | "done" | "failed" | "skipped";
  output?: string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface WorkflowNetRun {
  id: string;
  netId: string;
  netName: string;
  threadId: string;
  kind: WorkflowNetKind;
  status: "running" | "waiting_gate" | "completed" | "failed" | "cancelled";
  requesterUserId?: string | null;
  requesterName?: string | null;
  initiatorBotId?: string | null;
  currentNodeId?: string | null;
  pendingGateCardId?: string | null;
  nodeStates: Record<string, WorkflowNetNodeRunState>;
  /** Structured per-node output map supporting {{nodeId.output}} & {{prev.output}} interpolation */
  outputs?: Record<string, string>;
  contextSummary?: string;
  startedAt: number;
  finishedAt?: number | null;
  updatedAt: number;
}

export interface BrowserProfileInfo {
  id: string;
  name: string;
  builtIn?: boolean;
  createdAt?: number;
}

export interface LiveBrowserTabInfo {
  id: string;
  title: string;
  url: string;
  active: boolean;
  botName?: string | null;
}

export type LiveBrowserActionType =
  | "back"
  | "forward"
  | "reload"
  | "click"
  | "wheel"
  | "type"
  | "key"
  | "select_tab"
  | "new_tab"
  | "close_tab"
  | "popout"
  | "detach"
  | "dock_background"
  | "open_system_chrome"
  | "set_profile"
  | "create_profile";

export interface LiveBrowserActionPayload {
  roomId?: string;
  action: LiveBrowserActionType;
  x?: number;
  y?: number;
  deltaY?: number;
  text?: string;
  key?: string;
  tabId?: string;
  url?: string;
  profileId?: string;
  profileName?: string;
  botName?: string;
}

export interface LiveBrowserAiAction {
  botName: string;
  action: string;
  label: string;
  x?: number;
  y?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  at: number;
}

export interface LiveBrowserStatusResponse {
  ok: boolean;
  running: boolean;
  url: string;
  title: string;
  tabs: LiveBrowserTabInfo[];
  roomId?: string;
  profileId?: string;
  profiles?: BrowserProfileInfo[];
  detached?: boolean;
  activeBotName?: string | null;
  lastAiAction?: LiveBrowserAiAction | null;
  backend?: "electron" | "chrome_cdp";
  profileDir?: string;
  port?: number | null;
  chromeAvailable?: boolean;
  requiresHeadedLogin?: boolean;
  headedLoginTip?: string;
  error?: string;
}

export interface LiveBrowserScreenshotResponse {
  ok: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  url?: string;
  title?: string;
  roomId?: string;
  profileId?: string;
  detached?: boolean;
  activeBotName?: string | null;
  lastAiAction?: LiveBrowserAiAction | null;
  error?: string;
}

/**
 * Google Workspace-style collaborator access level:
 * - "viewer" (legacy "read"): view/use only
 * - "maintainer" (legacy "write"): edit content/code/config
 * - "admin": edit + manage collaborator access
 */
export type FileAccessLevel = "viewer" | "maintainer" | "admin" | "read" | "write";

export interface FileAccessGrant {
  id: string;
  targetKind: "friend" | "project";
  targetId: string;
  targetName: string;
  access: FileAccessLevel;
}

export type CellAlign = "left" | "center" | "right";
export type CellFormat = "plain" | "number" | "currency_usd" | "percent";

/** Display format of a sheet cell (supersedes `format`; both are honoured, `displayFormat` wins). */
export type SheetDisplayFormat = "plain" | "number" | "decimal" | "percent" | "currency_cny" | "currency_usd" | "date" | "datetime";
/** Text colours: neutral ink + semantic status only (Swiss monochrome — no hex, no blue). */
export type SheetInk = "ink-primary" | "ink-secondary" | "ink-tertiary" | "status-ok" | "status-warn" | "status-danger";
/** Fill colours: neutral greys + soft semantic tints only. */
export type SheetFill = "none" | "subtle" | "card" | "raised" | "ok-soft" | "warn-soft" | "danger-soft";
export const SHEET_INKS: readonly SheetInk[] = ["ink-primary", "ink-secondary", "ink-tertiary", "status-ok", "status-warn", "status-danger"];
export const SHEET_FILLS: readonly SheetFill[] = ["none", "subtle", "card", "raised", "ok-soft", "warn-soft", "danger-soft"];

export interface SheetCell {
  raw: string; // value or formula starting with '='
  align?: CellAlign;
  bold?: boolean;
  format?: CellFormat;
  tone?: "default" | "muted" | "subtle";
  italic?: boolean;
  textColor?: SheetInk;
  bgColor?: SheetFill;
  displayFormat?: SheetDisplayFormat;
  wrap?: boolean;
}

/** A merged block, A1 range without sheet prefix (e.g. "B2:D3"); the top-left cell holds the value. */
export interface SheetMerge {
  range: string;
}

export type SheetConditionalRule =
  | { kind: "cell"; op: "gt" | "lt" | "gte" | "lte" | "eq" | "ne" | "between"; a: string; b?: string }
  | { kind: "text_contains"; text: string }
  | { kind: "duplicate" }
  | { kind: "top_n"; n: number; bottom?: boolean }
  | { kind: "data_bar" }
  | { kind: "scale" };

export interface SheetConditionalFormat {
  id: string;
  range: string;
  rule: SheetConditionalRule;
  style: { ink?: SheetInk; fill?: SheetFill; bold?: boolean };
}

export interface SheetFilterCriterion {
  values?: string[];
  op?: "gt" | "lt" | "gte" | "lte" | "eq" | "ne" | "contains";
  arg?: string;
}

/** Auto-filter: header row = first row of `range`; criteria keyed by column offset inside the range. Never mutates data. */
export interface SheetFilter {
  range: string;
  criteria: Record<number, SheetFilterCriterion>;
}

export interface SheetChart {
  id: string;
  kind: "bar" | "line" | "area" | "pie" | "scatter";
  /** source range, optionally sheet-prefixed ("'销售 Q1'!B2:F40"); first row = series names, first column = categories */
  source: string;
  anchor: { row: number; col: number; w: number; h: number };
  title?: string;
}

export interface SheetTab {
  id: string;
  title: string;
  frozenRows: number;
  frozenCols: number;
  colWidths: Record<number, number>;
  rows: SheetCell[][];
  rowHeights?: Record<number, number>;
  merges?: SheetMerge[];
  conditionalFormats?: SheetConditionalFormat[];
  filter?: SheetFilter | null;
  charts?: SheetChart[];
  hiddenRows?: number[];
  hiddenCols?: number[];
}

/**
 * Legacy board node. Track 4: each canvas element rides on one node (`el`); the other fields are its projection
 * (containers keep id / kind / geometry / label / connections, arrows and bound labels are zero-size and unlabeled),
 * so old clients, previews, search, the vault and P2P / cloud sync keep working on this field.
 */
export interface BoardNode {
  id: string;
  /** rect / pill / note: legacy node shapes; the rest only appear on Track 4 carriers */
  kind: "rect" | "pill" | "note" | "ellipse" | "diamond" | "frame" | "text" | "edge" | "ink";
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  sublabel?: string;
  connectToIds?: string[];
  /** Track 4: the canvas element this node carries (packages/shared/src/editor/board) */
  el?: BoardElement;
}

/** Legacy view of a connection (derived from `BoardNode.connectToIds`). */
export interface BoardEdge {
  from: string;
  to: string;
}

export interface SlidePage {
  id: string;
  title: string;
  subtitle?: string;
  bullets: string[];
  notes?: string;
}

export type UnifiedDocPageKind = "doc" | "sheet" | "pdf" | "pdf_template";

export interface UnifiedDocPage {
  id: string;
  kind: UnifiedDocPageKind;
  title: string;
  sourceDocId?: string | null;
  content?: string;
  sheets?: SheetTab[];
  pdfUrl?: string | null;
  pdfFileName?: string | null;
  pdfSizeBytes?: number | null;
  icon?: string | null;
  coverId?: string | null;
  subtitle?: string | null;
  updatedAt?: number;
}

export interface DocItem {
  id: string;
  title: string;
  kind: DocKind;
  ownerId: string;
  ownerName: string;
  /** Canonical Iroh NodeId of the doc owner (used for P2P ownership & write-back routing) */
  ownerNodeId?: string | null;
  /** True when this doc originated from a remote P2P peer */
  isRemoteShared?: boolean;
  projectId?: string | null;
  groupId?: string | null;
  /** Pinned into its project's knowledge base: always injected into the project's bot prompt context. */
  pinned?: boolean;
  /** Optional user-defined document category (e.g. "产品宣传图", "合同发票") */
  category?: string;
  /** Optional parent folder doc ID (null/undefined = root level) */
  parentId?: string | null;
  /** Google Workspace model: default private, explicit grants for friends or projects */
  visibility: "private" | "shared";
  grants: FileAccessGrant[];
  content: string;
  sheets?: SheetTab[];
  boardNodes?: BoardNode[];
  /**
   * Track 4 · write-only transport field of a board save (PATCH): element id → version the client based its edit
   * on, for the server's per-element three-way merge. Never persisted or returned.
   */
  boardBase?: Record<string, number>;
  /**
   * Track 4 · board delete records (element id → version at deletion), maintained by the server on every board
   * commit and carried by P2P / cloud sync, so replicas merge per element and converge in any arrival order.
   */
  boardTombstones?: Record<string, number>;
  /**
   * Server revision of this doc state, stamped by the server when it serializes a doc (bootstrap, GET, PATCH /
   * 409 replies): the vault's monotonic doc event sequence at read time. Orders bodies independently of the
   * wall clock (several writes / a restore can share one millisecond). Never persisted; clients never send it.
   */
  docRev?: number;
  slides?: SlidePage[];
  /** Unified multi-page document pages (doc / sheet / pdf / pdf_template tabs inside a single DocItem) */
  unifiedPages?: UnifiedDocPage[];
  /** Native uploaded / archived PDF file metadata when kind === "pdf" */
  pdfUrl?: string | null;
  pdfAttachmentId?: string | null;
  pdfFileName?: string | null;
  pdfSizeBytes?: number | null;
  /** Native uploaded / archived generic file metadata when kind === "file" (e.g. .zip, .docx, .xlsx, .pptx) */
  fileUrl?: string;
  fileAttachmentId?: string;
  fileName?: string;
  fileSizeBytes?: number;
  fileMime?: string;
  createdBy: "person" | "bot";
  createdByBotId?: string | null;
  updatedAt: number;
  createdAt: number;
}

export interface MountedFolder {
  id: string;
  name: string;
  rootPath: string;
  projectId?: string | null;
  addedAt: number;
}

export interface LocalFileNode {
  name: string;
  relativePath: string;
  absolutePath: string;
  kind: "file" | "dir";
  gitStatus?: "M" | "A" | "U" | null;
  /** File size in bytes (files only; from the tree scan's stat). */
  size?: number;
  children?: LocalFileNode[];
}

/** 5. Mini Apps, Routines, Studio (Skills, MCP, Model Lab, Selective Export) */
export interface MiniAppItem {
  id: string;
  name: string;
  description: string;
  kind: "url" | "html";
  url?: string;
  htmlContent?: string;
  readDefaultAllow: boolean;
  writeRequiresConfirmCard: boolean;
  sessionSignedIn: boolean;
  pinnedToNav?: boolean;
  navIcon?: string | null;
  storeSlug?: string | null;
  updatedAt: number;
}

export interface RoutineItem {
  id: string;
  name: string;
  botId: string;
  projectId?: string | null;
  targetGroupId?: string | null;
  scheduleLabel: string;
  cronExpr: string;
  timezone: string;
  channel: "in_app" | "telegram" | "webhook";
  prompt: string;
  enabled: boolean;
  /** Recipient scope for routine outputs: owner only (private DM/inbox, no P2P broadcast), room_all, or specific_members. */
  notifyTarget?: NotifyTarget;
  /** Target member friend IDs (or node IDs) when notifyTarget === "specific_members". */
  notifyMemberIds?: string[];
  lastRunAt?: number | null;
  lastStatus?: "ok" | "blocked_auth" | "failed" | null;
  lastSummary?: string | null;
}

export type SkillOverrideAction = "replace" | "omit" | "append";

export interface SkillModelRule {
  id: string;
  /** Match either a whole model family ("claude" | "gpt" | "gemini") or a specific model slug/name */
  targetType: "family" | "model";
  targetValue: string;
  action: SkillOverrideAction;
  /** Snippet/section anchor to replace or omit (empty = applies to whole skill or appends at end) */
  anchorText?: string;
  replacementMd?: string;
}

export interface SkillItem {
  id: string;
  name: string;
  slug: string;
  description: string;
  version: string;
  author: string;
  installed: boolean;
  contentMd: string;
  /** Uncategorized = manual invocation only; categorized = enters that Thinking Module slot AND remains manually invocable */
  category?: string | null;
  /** Model-family or specific-model conditional adaptations */
  modelRules?: SkillModelRule[];
  /** Built-in Superpowers methodology preset skill */
  isSuperpowerPreset?: boolean;
  /** Number of times this skill has been auto-matched or invoked via read_skill */
  usageCount?: number;
  /** Epoch ms when this skill was last auto-matched or invoked */
  lastUsedAt?: number | null;
  updatedAt: number;
}

export interface ThinkingModulePreset {
  id: string;
  name: string;
  description?: string;
  /** Maps category name -> active Skill ID (null/empty = disabled for this category) */
  slotSkillMap: Record<string, string | null>;
  isBuiltIn?: boolean;
  updatedAt: number;
}

export interface McpServerItem {
  id: string;
  name: string;
  commandOrUrl: string;
  transport: "stdio" | "http";
  enabled: boolean;
  toolCount: number;
  description?: string;
  builtInPreset?: boolean;
}

export type CapabilityModuleId =
  | "overall"
  | "clarify"
  | "plan"
  | "coding"
  | "debug"
  | "review"
  | "writing";

export interface ModuleRoutingRule {
  moduleId: CapabilityModuleId;
  label: string;
  engine?: AiEngineId | null;
  model?: string | null;
  botId?: string | null;
}

export type ScoreboardDomainId = "overall" | "frontend" | "backend" | "mobile" | "debug" | "docs";

export type TierRoutingDomainId = "default" | ScoreboardDomainId;

export interface ModelTierSlot {
  id: string;
  engine: AiEngineId;
  model: string;
  label: string;
  accountProfileId?: string | null;
  fiveHourMinPct?: number | null;
  sevenDayMinPct?: number | null;
}

export interface ModelTierRoutingConfig {
  defaultThresholds: {
    fiveHourMinPct: number;
    sevenDayMinPct: number;
  };
  domains: Partial<Record<TierRoutingDomainId, Partial<Record<ModelTierId, ModelTierSlot[]>>>>;
  updatedAt: number;
}

export interface ModelDomainPreferences {
  /** Per-domain ordered list of canonical model slugs/IDs dragged by the user */
  customOrder: Partial<Record<ScoreboardDomainId, string[]>>;
  /** Per-model, per-domain user adjustments (e.g. +2 / -3 from thumbs or blind arena adoption) */
  scoreDeltas: Record<string, Partial<Record<ScoreboardDomainId, number>>>;
  updatedAt: number;
}

export type MacPermissionId =
  | "full_disk"
  | "accessibility"
  | "screen_recording"
  | "automation"
  | "microphone"
  | "notifications"
  | "folders";

export interface MacPermissionItem {
  id: MacPermissionId;
  label: string;
  description: string;
  status: "granted" | "not_granted" | "prompt";
  settingsUrl: string;
  canPrompt?: boolean;
}

export interface RuntimeEnvironmentStatus {
  id: "local_mac" | "linux_sandbox" | "background_mac";
  label: string;
  available: boolean;
  detail: string;
  runtimeName?: string | null;
}

export interface EngineQuotaReading {
  fiveHourUsedPct: number;
  weeklyUsedPct: number;
  fiveHourAvailable?: boolean;
  fiveHourLeftPct?: number | null;
  fiveHourResetsAt?: string | null;
  sevenDayAvailable?: boolean;
  sevenDayLeftPct?: number | null;
  sevenDayResetsAt?: string | null;
  planLabel?: string | null;
  modelQuotas?: Array<{ name: string; leftPct: number; resetsAt?: string | null }>;
  liveCheckedAt?: string | null;
  tokensToday: number;
  turnsToday: number;
  estimatedCostUsd: number;
  status: "healthy" | "warning" | "rerouted";
  resetLabel?: string;
}

export interface ModelBenchmarkEntry {
  id: string;
  engine: AiEngineId;
  model: string;
  displayName: string;
  /** Official Artificial Analysis Intelligence Index v5 score (0-100 scale, e.g. 65, 62, 59). Null if unindexed. */
  aaIntelligence: number | null;
  aaCoding: number;
  aaReasoning?: number;
  aaSpeedTps?: number;
  pricePer1MUsd?: number;
  /** Official AA Cost per Task in USD (e.g. 26.54, 4.00, 1.01) */
  aaCostToRunUsd?: number | null;
  /** Official AA Time per Task in minutes (e.g. 41.6, 17.2, 10.4) */
  aaTimeMin?: number | null;
  /** Official AA First Answer Token latency in seconds */
  aaTtftSec?: number | null;
  /** Context window label from AA (e.g. "1M", "500k", "256k") */
  contextWindow?: string | null;
  /** Vendor/creator display name (e.g. "Anthropic", "OpenAI", "Google", "DeepSeek") */
  vendor?: string | null;
  /** Official AA slug for linking to https://artificialanalysis.ai/models/<slug> */
  aaSlug?: string | null;
  /** Reasoning effort tier on AA leaderboard (e.g. "Max", "Xhigh", "High", "Medium", "Low", "Minimal") */
  effortTier?: string | null;
  /** Base tier derived from API blended price ($/1M tokens) or anchor model mapping */
  priceTier?: ModelTierId | null;
  localTasksCount: number;
  localApprovalRate: number;
  avgDurationSec: number;
  costPerTaskUsd: number;
  connected: boolean;
  aaSource?: "live" | "cached" | "bundled";
  aaVersion?: string;
  aaUpdatedAt?: string;
}

/** Complete initial state snapshot returned by GET /api/bootstrap */
export interface AppBootstrapSnapshot {
  me: UserProfile;
  friends: Friend[];
  projects: Project[];
  bots: Bot[];
  groups: Group[];
  threads: ThreadSummary[];
  messagesByThread: Record<string, Message[]>;
  needsYou: NeedsYouItem[];
  taskLines: TaskLineItem[];
  reviewDiffs: ReviewDiffItem[];
  artifacts: ArtifactItem[];
  processes: BackgroundProcessItem[];
  docs: DocItem[];
  docCategories?: string[];
  mountedFolders: MountedFolder[];
  miniApps: MiniAppItem[];
  routines: RoutineItem[];
  skills: SkillItem[];
  thinkingPresets?: ThinkingModulePreset[];
  activeThinkingPresetId?: string | null;
  customThinkingCategories?: string[];
  workflows?: WorkflowDefinition[];
  coreWorkflows?: CoreWorkflowRhythm[];
  moduleRouting?: ModuleRoutingRule[];
  modelDomainPrefs?: ModelDomainPreferences;
  mcpServers: McpServerItem[];
  models: ModelBenchmarkEntry[];
  locale?: AppLocale;
  languagePacks?: LanguagePackMeta[];
  assistantHeartbeat?: AssistantHeartbeatConfig;
  imPlugins?: ImPluginStatus[];
  wakeups?: AgentWakeup[];
}

export interface EngineModelOption {
  id: string;
  label: string;
}

export interface AccountQuotaGuard {
  /** Subscription mode: max single-turn consumption % / reserve threshold (e.g. 10) */
  maxSingleTurnPct?: number | null;
  /** Subscription mode: max 5-hour / daily window consumption % (ONLY compared against 5h window, NEVER 7d cumulative) */
  maxDailyPct?: number | null;
  /** Subscription mode: max 7-day weekly window consumption % (explicitly separate from maxDailyPct) */
  maxWeeklyPct?: number | null;
  /** API mode: max single-turn total tokens (e.g. 50000) */
  maxSingleTurnTokens?: number | null;
  /** API mode: max daily total tokens (e.g. 500000) */
  maxDailyTokens?: number | null;
  /** Action when limit is reached */
  onLimitAction?: "fallback" | "warn" | "block";
}

export interface EngineAccountProfile {
  id: string;
  engine: AiEngineId;
  label: string;
  email?: string | null;
  profileDir: string;
  apiKeyConfigured?: boolean;
  baseUrl?: string | null;
  defaultModel?: string | null;
  isDefault?: boolean;
  active?: boolean;
  authenticated?: boolean;
  pending?: boolean;
  proxyUrl?: string | null;
  quota?: EngineQuotaReading;
  /** Subscription billing metadata for Plans & Account overview */
  renewalDay?: number | null;
  renewalDaySource?: "auto" | "custom" | null;
  monthlyCostUsd?: number | null;
  currency?: string | null;
  billingCycle?: "monthly" | "yearly" | "payg" | null;
  costSource?: "custom" | "plan" | null;
  quotaGuard?: AccountQuotaGuard | null;
  createdAt: number;
}

export type AccountRiskLevel = "low" | "medium" | "high";

export interface AccountRiskCheckFactor {
  id:
    | "network_ip"
    | "ip_drift"
    | "multi_account"
    | "channel_auth"
    | "quota_exhaustion"
    | "continuous_load";
  label: string;
  level: AccountRiskLevel;
  summary: string;
  detail?: string;
  recommendation?: string;
}

export interface AccountRiskCheckResult {
  accountId: string;
  engine: AiEngineId;
  label: string;
  email?: string | null;
  level: AccountRiskLevel;
  score: number;
  checkedAt: number;
  headline: string;
  egress?: {
    ip?: string | null;
    country?: string | null;
    countryCode?: string | null;
    city?: string | null;
    org?: string | null;
    isp?: string | null;
    isHosting?: boolean | null;
    isProxy?: boolean | null;
    viaProxyUrl?: string | null;
    probeError?: string | null;
  };
  factors: AccountRiskCheckFactor[];
  suggestedQuotaGuard?: {
    maxDailyPct?: number;
    maxWeeklyPct?: number;
    onLimitAction?: "fallback" | "warn" | "block";
    reason: string;
  } | null;
}

export interface AccountsRiskCheckResponse {
  ok: true;
  checkedAt: number;
  overallLevel: AccountRiskLevel;
  highRiskCount: number;
  mediumRiskCount: number;
  lowRiskCount: number;
  results: AccountRiskCheckResult[];
}

export interface UsageHeatmapDay {
  date: string; // YYYY-MM-DD
  totalTokens: number;
  effectiveTokens?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  turns: number;
  estimatedUsd: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface UsageHeatmapProviderSummary {
  provider: string;
  totalTokens: number;
  effectiveTokens?: number;
  cacheReadTokens?: number;
  turns: number;
  estimatedUsd: number;
}

export interface UsageHeatmapResponse {
  ok: true;
  scope: "all" | "3pace";
  provider?: string | null;
  days: number;
  generatedAt: number;
  series: UsageHeatmapDay[];
  summary: {
    totalTokens: number;
    effectiveTokens: number;
    cacheReadTokens: number;
    last7dTokens: number;
    last7dEffectiveTokens?: number;
    last30dTokens: number;
    last30dEffectiveTokens?: number;
    totalTurns: number;
    cacheHitRate: number;
    estimatedTotalUsd: number;
    activeDays: number;
    currentStreak: number;
    longestStreak: number;
    topModels: Array<{ model: string; tokens: number; effectiveTokens?: number; turns: number }>;
    byProvider: UsageHeatmapProviderSummary[];
  };
}

export interface ComposioAccountSlot {
  id: string;
  appSlug: string;
  label: string;
  userId: string;
  connectedAccountId?: string | null;
  status: "connected" | "pending" | "disconnected";
  connectedAt?: number | null;
}

export type ArenaMediaKind = "text" | "code" | "image" | "video";

export interface ArenaContestantWorkflowConfig {
  skillIds?: string[];
  workMode?: "auto" | "solo" | "parallel" | "self_claim" | "blind";
  specEnabled?: boolean;
  approvalRequired?: boolean;
  dispatchModelTier?: ModelTierId;
  dispatchEffort?: Bot["effortLevel"];
  executionStyle?: "auto" | "direct" | "tdd" | "verify_as_you_go";
  verificationMode?: "auto" | "off" | "basic" | "full";
  verifierModel?: string | null;
}

export interface ArenaContestantSpec {
  id: string;
  codename: string;
  avatarColor: string;
  avatarShape: string;
  engine: AiEngineId;
  model: string;
  effortLevel: Bot["effortLevel"];
  useSystemPrompt: boolean;
  workflow?: ArenaContestantWorkflowConfig | null;
}

export interface ArenaJudgeSpec {
  id: string;
  codename: string;
  avatarColor: string;
  avatarShape: string;
  kind: "human" | "ai";
  engine?: AiEngineId;
  model?: string;
  effortLevel?: Bot["effortLevel"];
}

export interface ArenaJudgeScore {
  judgeId: string;
  contestantId: string;
  /** 10-point scale (0.0 to 10.0) */
  score: number;
  comment: string;
  scoredAt: number;
}

export interface ArenaContestantRunState {
  contestantId: string;
  status: "pending" | "running" | "awaiting_approval" | "done" | "failed";
  startedAt?: number | null;
  completedAt?: number | null;
  durationMs: number;
  tokens: number;
  estimatedUsd: number;
  title: string;
  outputText: string;
  stepsLog: Array<{ id: string; label: string; status: "running" | "done" | "failed"; detail?: string; at: number }>;
  approvalNote?: string | null;
  mediaUrl?: string | null;
  mediaKind?: ArenaMediaKind;
  codeDiff?: string | null;
  previewHtml?: string | null;
  worktreeDir?: string | null;
  error?: string | null;
}

export interface ArenaV2Session {
  id: string;
  prompt: string;
  mediaKind: ArenaMediaKind;
  phase: "running" | "judging" | "revealed";
  createdAt: number;
  updatedAt: number;
  contestants: ArenaContestantSpec[];
  judges: ArenaJudgeSpec[];
  runs: Record<string, ArenaContestantRunState>;
  judgeStatuses: Record<string, "pending" | "judging" | "done" | "failed">;
  scores: ArenaJudgeScore[];
  excludeFromRanking?: boolean;
}

export interface TtsVoiceOption {
  id: string;
  name: string;
  lang: string;
  gender: "female" | "male" | "neutral";
  provider: "edge" | "macos_say";
  description: string;
}

export interface SandboxSessionItem {
  id: string;
  mode: "worktree_ephemeral" | "isolated_container";
  runtime?: string | null;
  workDir: string;
  repoDir?: string | null;
  port?: number | null;
  status: "running" | "stopped" | "cleaned";
  createdAt: number;
}

export interface EngineAccountStatus {
  engine: AiEngineId;
  label: string;
  accountName?: string;
  cliInstalled: boolean;
  cliPath?: string | null;
  apiKeyConfigured: boolean;
  baseUrl?: string | null;
  defaultModel: string;
  defaultModelLabel?: string;
  models?: EngineModelOption[];
  accounts?: EngineAccountProfile[];
  activeAccountId?: string | null;
  quota?: EngineQuotaReading;
  supportsMultiLocalOAuth?: boolean;
  available: boolean;
}

export type ServerEvent =
  | { type: "ready"; at: number }
  | { type: "snapshot_updated"; reason: string; at: number }
  | { type: "bot_updated"; bot: Bot; at: number }
  | { type: "message_created"; threadId: string; message: Message; at: number }
  | { type: "stream_delta"; threadId: string; messageId: string; botId: string; delta: string; at: number }
  | { type: "stream_done"; threadId: string; messageId: string; botId: string; text: string; at: number }
  | { type: "process_log"; processId: string; line: string; status: "running" | "stopped" | "failed"; at: number }
  | {
      type: "mini_app_dom_cmd";
      requestId: string;
      miniAppId: string;
      action: "read_page" | "click" | "type" | "navigate" | "eval";
      selector?: string;
      text?: string;
      url?: string;
      script?: string;
      at: number;
    }
  | {
      type: "plan_reminder";
      planId: string;
      title: string;
      dueAt: number;
      remindBeforeMin: number;
      linkedThreadId?: string | null;
      at: number;
    }
  | {
      type: "terminal_activity";
      activity: TerminalActivityItem;
      at: number;
    }
  | {
      type: "engine_account_authenticated";
      engine: AiEngineId;
      accountId: string;
      at: number;
    }
  | {
      type: "updater_status";
      updateAvailable: boolean;
      readyToRestart: boolean;
      version?: string | null;
      phase?: string;
      percent?: number;
      at: number;
    }
  | {
      type: "thread_read_receipt";
      threadId: string;
      receipt: ThreadReadReceipt;
      at: number;
    }
  /** Track 0 incremental doc events (bodies are never included; fetch GET /api/docs/:id) */
  | {
      type: "doc_changed";
      docSeq: number;
      docId: string;
      headVersionId: string | null;
      bodySha: string;
      title: string;
      kind: DocKind;
      updatedAt: number;
      changed: Array<"meta" | "body">;
      actor: DocActorRef;
      at: number;
    }
  | { type: "doc_version_created"; docSeq: number; docId: string; version: DocVersionSnapshot; at: number }
  | { type: "doc_trashed"; docSeq: number; docIds: string[]; trash: TrashMetadata; at: number }
  | { type: "doc_restored"; docSeq: number; docIds: string[]; at: number };

/** 6. i18n, Language Pack Plugins, Assistant Heartbeat, IM Plugins, Prompt Bank & Terminal Activity */
export type BuiltinLocale = "en-US" | "zh-CN" | "zh-TW" | "ja-JP" | "ko-KR" | "es-ES";
export type AppLocale = BuiltinLocale | (string & {});

export interface LanguagePackSkillMeta {
  name: string;
  description: string;
  prompt?: string;
}

export interface LanguagePackMeta {
  locale: string;
  name: string;
  nativeName: string;
  builtin: boolean;
  installed: boolean;
  author?: string;
  version?: string;
  entryCount: number;
  ttsLang?: string;
  hasSystemPrompt?: boolean;
  skillCount?: number;
  updatedAt?: number;
}

export interface LanguagePackPayload {
  locale: string;
  name: string;
  nativeName: string;
  author?: string;
  version?: string;
  ttsLang?: string;
  systemPrompt?: string;
  skills?: Record<string, LanguagePackSkillMeta>;
  strings: Record<string, string>;
}

export interface I18nStateSnapshot {
  locale: AppLocale;
  packs: LanguagePackMeta[];
  activeStrings: Record<string, string>;
  activeSystemPrompt?: string;
  activeSkills?: Record<string, LanguagePackSkillMeta>;
}

export type AssistantProactiveMode = "reactive" | "balanced" | "active";

export interface AssistantHeartbeatConfig {
  enabled: boolean;
  /** Proactive cadence: "reactive" (quiet/on-demand only), "balanced" (morning/evening briefings + urgent emails), "active" (periodic interval checks). */
  proactiveMode?: AssistantProactiveMode;
  /** Optional user-coachable communication tone / partner style preference. */
  toneStyle?: string;
  intervalMinutes: number;
  quietHoursStart?: string | null; // e.g. "23:00"
  quietHoursEnd?: string | null;   // e.g. "08:00"
  includeRules: string[];
  excludeRules: string[];
  /** Scheduled daily briefing slots in HH:MM format, e.g. ["09:00", "21:00"]. */
  dailyBriefingTimes?: string[];
  /** Future-only email polling watermark (epoch ms). Emails with createdAt <= emailWatermarkAt are skipped. */
  emailWatermarkAt?: number | null;
  lastRunAt?: number | null;
  lastSummary?: string | null;
}

export type ImPluginId =
  | "feishu"
  | "lark"
  | "wechat"
  | "whatsapp"
  | "telegram"
  | "imessage"
  | "slack"
  | "discord";

export interface ImPluginSetupGuide {
  portalUrl?: string;
  portalLabel?: string;
  steps: string[];
}

export interface ImPluginStatus {
  id: ImPluginId;
  name: string;
  subtitle: string;
  transport: "cli" | "mcp" | "local_db";
  packageName: string;
  installed: boolean;
  enabled: boolean;
  connected: boolean;
  installing?: boolean;
  binaryPath?: string | null;
  domain?: "feishu" | "lark" | null;
  accountLabel?: string | null;
  notes?: string;
  installCommand?: string;
  setupGuide?: ImPluginSetupGuide;
  lastCheckedAt?: number;
}

export interface ArenaPromptBankItem {
  id: string;
  title: string;
  prompt: string;
  category: string;
  difficulty?: "beginner" | "intermediate" | "hard" | "expert";
  isBuiltin?: boolean;
  createdAt: number;
}

export interface TerminalActivityItem {
  id: string;
  threadId: string;
  actor: "user" | "agent";
  actorName: string;
  command: string;
  output: string;
  exitCode: number | null;
  status: "running" | "done" | "error";
  at: number;
}

/** Track 5 · GET /api/system/fonts (family names only — never a path). */
export interface SystemFontListResponse {
  ok: true;
  families: string[];
  /** the scan hit its file cap */
  truncated: boolean;
  cachedAt: number;
}

/** Track 5 · POST /api/docs/:docId/image-revision (lossless PNG / WebP saved as a new attachment). */
export interface ImageRevisionRequest {
  /** lossless only: PNG (fully decoded) or lossless WebP / VP8L (container verified; lossy VP8 → LOSSY_WEBP) */
  mime: "image/png" | "image/webp";
  dataBase64: string;
  /** REQUIRED: head the editing session is based on (null when the doc has no version yet); a mismatch → DIFF_STALE (409) */
  baseVersionId: string | null;
}
export interface ImageRevisionResponse {
  ok: true;
  doc: DocItem;
  attachmentId: string;
  url: string;
  width: number;
  height: number;
}

/** User-configured baseline gravity/floor tier for adaptive ephemeral worker model routing */
export type WorkerDefaultTier = "T1" | "T2" | "T3" | "T4";

export interface UserSettings {
  profile: {
    name: string;
    aboutMe: string;
    aboutMeItems?: AboutMeMemoryItem[];
    launchAtLogin: boolean;
  };
  appearance: {
    theme: "light" | "dark";
    sendKey: "enter" | "cmd_enter";
    notifications: boolean;
    sound: boolean;
    chatWidth: "normal" | "wide";
    fontSize: "sm" | "md" | "lg";
    density: "compact" | "comfortable";
    respectQuietHours?: boolean;
    pushWhenDesktopActive?: boolean;
  };
  p2p: {
    relayFallback: boolean;
    remoteAccess: boolean;
  };
  voice: {
    ttsEnabled: boolean;
    ttsAutoRead: boolean;
    ttsRate: number;
    ttsVoice: string;
    whisperPythonPath: string;
  };
  security: {
    readDefaultAllow: boolean;
    writeConfirmCard: boolean;
    shieldPrivateMem: boolean;
  };
  ai: {
    fallbackModel: string;
    cadencePreview: boolean;
    groupTimeoutSec: number;
    maxConcurrency: number;
    turnTimeoutSec?: number;
    workerDefaultTier?: WorkerDefaultTier;
  };
  /** Optional top-level alias kept in sync with `ai.workerDefaultTier` (default "T3") */
  workerDefaultTier?: WorkerDefaultTier;
}
