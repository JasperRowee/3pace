import type { DiscussionChannelState, Group, WorkflowTopMode } from "@3pace/shared";
import {
  normalizePermissionPreset,
  presetToProfile,
  type PermissionProfile,
} from "../../../kernel/src/turn-policy.ts";

/**
 * Deep Module: TurnPolicy
 *
 * Single authoritative seam for resolving orthogonal turn execution policy:
 * - `collaborationMode`: "discuss" | "execute" (conversational contract with the user)
 * - `sandboxMode`: "read_only" | "workspace_write" (physical mutation capability for this turn)
 * - `approvalPolicy`: "ask" | "auto" (whether mutating plans/actions require user confirmation)
 * - `ephemeral`: boolean (stateless read-only session with no memory/doc side effects)
 * - `actionableBuildIntent`: boolean (whether the user prompt requests building/editing/dispatching)
 *
 * Eliminates the 4 fighting flags (`permissionMode`, `workflowTopMode`, `discussionState`, `readOnly`)
 * and prevents stale `group.discussionState.enabled` from silently re-locking explicit non-discuss turns.
 */

export type TurnPermissionMode = "discuss" | "review_each" | "default" | "approval" | "full_auto";

export type CollaborationMode = "discuss" | "execute";
export type SandboxMode = "read_only" | "workspace_write";
export type TurnApprovalPolicy = "ask" | "auto";

export type ScopedDiscussionState = DiscussionChannelState & {
  unlockedBotIds?: string[];
};

export interface TurnPolicyInput {
  userText?: string | null;
  permissionMode?: TurnPermissionMode;
  workflowTopMode?: WorkflowTopMode | null;
  groupWorkflowTopMode?: WorkflowTopMode | null;
  discussion?: ScopedDiscussionState | null;
  groupDiscussion?: ScopedDiscussionState | null;
  groupApprovalPolicy?: Group["approvalPolicy"] | null;
  requirePlanApproval?: boolean;
  readOnlyOverride?: boolean;
  autoApproveOverride?: boolean;
  sessionRole?: "worker" | "front";
  ephemeral?: boolean;
  threadReadOnly?: boolean;
  realMembersOnly?: boolean;
  oneShotGreenlightGranted?: boolean;
  botId?: string;
}

export interface TurnPolicy {
  collaborationMode: CollaborationMode;
  sandboxMode: SandboxMode;
  approvalPolicy: TurnApprovalPolicy;
  ephemeral: boolean;
  actionableBuildIntent: boolean;
  discussionStyle?: DiscussionChannelState["style"];
  reviewEachStep: boolean;
  realMembersOnly: boolean;
  /** True iff `sandboxMode === "read_only"`. */
  readOnly: boolean;
  /**
   * Explicit `autoApprove` boolean when determined by turn policy (`true` for `full_auto`,
   * `false` for `discuss` / approval tiers / `ephemeral` / `realMembersOnly`), or `undefined`
   * when `permissionMode` was omitted and bot/room defaults should apply.
   */
  autoApproveOverride: boolean | undefined;
}

/**
 * Mutating / direct-execution MCP tools that are hidden and blocked during read-only turns.
 * `propose_workflow` and all read-only inspection/query tools remain explicitly admitted.
 */
export const READ_ONLY_BLOCKED_MCP_TOOLS: ReadonlySet<string> = new Set<string>([
  "compile_and_dispatch_workflow",
  "spawn_workers",
  "dispatch_parallel_tasks",
  "run_ephemeral_workflow",
  "start_task_loop",
  "create_workflow_net",
  "run_workflow_net",
  "propose_execution_plan",
  "doc_apply_ops",
  "sheet_apply_ops",
  "board_apply_ops",
  "slide_apply_ops",
  "design_apply_ops",
  "media_apply_ops",
  "update_doc",
  "create_doc",
]);

export const DISCUSSION_STYLE_GUIDES: Record<DiscussionChannelState["style"], string> = {
  auto: "自动选择最匹配的讨论推进方式，给出清晰结论与方案权衡。",
  listen_collect:
    "倾听收集模式：只读倾听用户的想法与碎片信息，帮你整理要点、提炼结构、记录待办，不急于下结论、不擅自修改文件或派发任务，等待你进一步指示。",
  free: "自由讨论：围绕议题敞开分析可行方案、边界条件与风险取舍。",
  listen:
    "倾听收集模式：只读倾听用户的想法与碎片信息，帮你整理要点、提炼结构、记录待办，不急于下结论、不擅自修改文件或派发任务，等待你进一步指示。",
  research_first: "先调研后发言：先基于现有代码、文档与事实上下文核实依据，再输出分析结论。",
  parallel: "多视角并行评审：独立给出你的专业判断、潜在盲点与建议，不迎合或重复他人观点。",
  interview: "访谈对齐：每次提出 1–3 个决定架构或业务走向的关键问题，协助用户收敛决策。",
};

export function isApprovalTierPermissionMode(mode?: TurnPermissionMode | string | null): boolean {
  return mode === "review_each" || mode === "default" || mode === "approval";
}

export function isNonDiscussPermissionMode(mode?: TurnPermissionMode | string | null): boolean {
  return mode === "review_each" || mode === "default" || mode === "approval" || mode === "full_auto";
}

export function isBotGreenlightUnlocked(
  discussion: ScopedDiscussionState | null | undefined,
  botId?: string,
): boolean {
  if (!discussion?.enabled) return false;
  const scoped = Array.isArray(discussion.unlockedBotIds)
    ? discussion.unlockedBotIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  if (scoped.length > 0) {
    return botId ? scoped.includes(botId) : true;
  }
  return discussion.oneShotWriteUnlocked === true;
}

const PURE_CONCEPTUAL_QUERY_ZH_RE =
  /(?:怎么看|如何看|有什么思路|有什么想法|有什么建议|怎么理解|什么原理|为什么会|是什么原因)/u;

const HYPOTHETICAL_QUESTION_ZH_RE =
  /^(?:如果|假如|要是|假设)[\s\S]*(?:呢|吗|怎么样|如何|好不好|行不行|什么影响|什么风险|会怎样)[?？。!！~～…\s]*$/u;

const HYPOTHETICAL_QUESTION_EN_RE =
  /^(?:what\s+if|how\s+about\s+if|what\s+do\s+you\s+think(?:\s+about|\s+of)?|any\s+(?:ideas|thoughts)\b)[\s\S]*$/i;

const IMPERATIVE_OVERRIDE_ZH_RE =
  /(?:帮我(?:改|写|修|做|加|删|实现|重构|替换|落地|拆单|派)|先把|请先?(?:把|实现|修改|替换|重构|修复|派给|做出来)|做出来)/u;

const ACTIONABLE_BUILD_ZH_RE = new RegExp(
  [
    // Build / make / land (e.g. "先把1-2做出来", "把这个做一下", "落地第1步")
    "做出来",
    "做一下",
    "做个",
    "做完",
    "先做",
    "把[^，,。？?\\n]{1,28}做(?:出|好|完|掉|一下)",
    "落地(?:一下|这个|方案|第|\\s*[0-9一二三四])",
    // Help-me / direct edit & code changes (e.g. "帮我改", "修改代码", "改成...")
    "帮我(?:改|写|修|做|加|删|实现|重构|替换|落地|拆单|派|创建|新建|补)",
    "修改(?:一下|这个|这处|代码|文件|接口|逻辑|组件|配置)?",
    "改一下",
    "改代码",
    "写代码",
    "重写",
    "改成",
    "改掉",
    "改好",
    "(?:创建|新建|删除|编辑)文件",
    "(?:新增|添加|补齐|补上|加上)(?:一个|这个|一下|接口|模块|测试|单测|功能|字段|组件)",
    // Replace / fix / refactor (e.g. "替换现在的...", "修复...", "重构...")
    "替换(?:现在|现有|当前|原来|旧|掉|成|为)",
    "修复",
    "修一下",
    "修好",
    "改\\s*bug",
    "重构",
    // Implement (e.g. "实现...", excluding "怎么实现/如何实现/能否实现")
    "实现",
    // Dispatch / assign to teammates or workers (e.g. "派给...", "派单", "拆单派发")
    "派给",
    "派单",
    "派发",
    "委派给?",
    "交给[^，,。？?\\n]{1,18}(?:做|改|写|实现|重构|修复|处理)",
    "拉起\\s*worker",
    // Command / git execution requests
    "(?:运行|执行)(?:一下)?(?:命令|脚本|测试)",
    "部署到",
    "提交\\s*(?:pr|代码)",
    "git\\s+(?:commit|push|merge)",
  ].join("|"),
  "iu",
);

const HOW_TO_IMPLEMENT_QUESTION_ZH_RE =
  /(?:怎么|如何|能不能|能否|可不可以|好不好|难不难)实现|(?:实现|重构|替换|修改)(?:起来)?(?:难吗|复杂吗|合理吗|可行吗|有什么风险|有什么问题)/u;

const ACTIONABLE_BUILD_EN_RE =
  /\b(?:please\s+|let'?s\s+|help\s+(?:me\s+)?|(?:can|could)\s+you\s+)?(?:implement|refactor|replace|fix|build|edit|modify|rewrite|wire\s+up|dispatch|delegate|create\s+(?:a\s+)?file|delete\s+(?:the\s+)?file|add\s+(?:unit\s+)?tests?)\b/i;

/**
 * Detects whether a user prompt expresses actionable build, edit, implement, replace, fix,
 * refactor, or task-dispatch intent (requiring a `propose_workflow` card in `discuss` mode),
 * while returning `false` for pure conceptual questions, opinions, or hypothetical brainstorming.
 */
export function detectActionableBuildIntent(text: string): boolean {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return false;

  // Strip optional leading @BotName mentions
  const normalized = trimmed.replace(/^(?:@[\w\u4e00-\u9fa5.-]+\s+)+/u, "").trim();
  if (!normalized) return false;

  const hasExplicitImperative = IMPERATIVE_OVERRIDE_ZH_RE.test(normalized);

  if (!hasExplicitImperative) {
    if (HYPOTHETICAL_QUESTION_ZH_RE.test(normalized) || HYPOTHETICAL_QUESTION_EN_RE.test(normalized)) {
      return false;
    }
    if (PURE_CONCEPTUAL_QUERY_ZH_RE.test(normalized)) {
      return false;
    }
    if (HOW_TO_IMPLEMENT_QUESTION_ZH_RE.test(normalized)) {
      return false;
    }
  }

  if (ACTIONABLE_BUILD_ZH_RE.test(normalized)) {
    // Guard against bare "怎么实现?" / "如果...呢?" false positives
    if (!hasExplicitImperative && /[?？]\s*$/.test(normalized) && /(?:怎么|如何|为什么|是不是|吗|呢)[?？]\s*$/u.test(normalized)) {
      return false;
    }
    return true;
  }

  if (ACTIONABLE_BUILD_EN_RE.test(normalized)) {
    if (/^(?:how\s+(?:do|does|would|should|can)|why\s+(?:do|does|did|is|are)|what\s+(?:is|are|if|would))\b/i.test(normalized)) {
      return false;
    }
    return true;
  }

  return false;
}

const GREENLIGHT_CAVEAT_ZH_RE =
  /(?:但是|不过|但|还有|另外|顺便|顺带|再加|再改|再看|再查|还要|需要改|需要看|先讨论|讨论一下|聊一下|先别|别动手|别改|别做|不要|先不|暂缓|等等|稍等|如果|除非|怎么处理|好不好|行不行|能不能|可以吗|吗$|呢$)/u;

const GREENLIGHT_CAVEAT_EN_RE =
  /\b(?:but|however|also|except|wait|hold\s+on|don'?t|do\s+not|not\s+yet|unless|before|what\s+about|how\s+about|maybe|question|discuss)\b/i;

const NATURAL_WORKFLOW_GREENLIGHT_RE = new RegExp(
  "^(?:(?:好的|好|行|嗯|可以|没问题|方案没问题|方案不错|同意|确认|ok|okay|yes|yep|lgtm)[,，、\\s]+)?" +
    "(?:" +
    "开始(?:吧|了|啦|执行|实现|改动)?|" +
    "开工(?:吧|了|啦)?|" +
    "做吧|去做吧|" +
    "改吧|去改(?:吧)?|" +
    "动吧|动手(?:吧)?|" +
    "干吧|开始干(?:吧)?|" +
    "执行(?:吧)?|" +
    "批准(?:了|吧)?|" +
    "批准(?:执行|开工|方案|改动)(?:吧)?|" +
    "确认(?:开工|执行|动手|开始)(?:吧)?|" +
    "同意(?:执行|开工|方案)(?:吧)?|" +
    "按这个(?:做|改|来|执行|开工|实现|办)(?:吧)?|" +
    "照这个(?:做|改|来|执行|开工|实现|办)(?:吧)?|" +
    "就按这个(?:来|做|改|执行|办)(?:吧)?|" +
    "可以(?:做|改|开始|开工|动手|执行)(?:了|吧)?|" +
    "直接(?:做|改|执行|开工|动手)(?:吧)?|" +
    "go\\s+ahead|ship\\s+it|let'?s\\s+do\\s+it|do\\s+it|proceed|approved|start\\s+now" +
    ")$",
  "iu",
);

/**
 * Matches concise natural-language workflow greenlights (<= 16 chars after stripping
 * leading `@Bot` mentions and trailing exclamation/period punctuation) when a
 * `phase === "proposed"` workflow card is waiting in the thread.
 */
export function isNaturalWorkflowGreenlight(text: string): boolean {
  const raw = String(text ?? "").trim();
  if (!raw) return false;
  if (/[?？]/.test(raw)) return false;

  const withoutMentions = raw.replace(/^(?:@[\w\u4e00-\u9fa5.-]+\s+)+/u, "").trim();
  if (!withoutMentions) return false;

  const normalized = withoutMentions.replace(/[!！。.~～…\s]+$/u, "").trim();
  if (!normalized || normalized.length > 16) return false;

  if (GREENLIGHT_CAVEAT_ZH_RE.test(normalized) || GREENLIGHT_CAVEAT_EN_RE.test(normalized)) {
    return false;
  }

  return NATURAL_WORKFLOW_GREENLIGHT_RE.test(normalized);
}

/**
 * Resolves the single orthogonal `TurnPolicy` for a chat or bot turn.
 *
 * Key invariant (No Silent Re-Lock Ambush):
 * When the caller explicitly passes a non-discuss `permissionMode` (`"default"`, `"full_auto"`,
 * `"approval"`, or `"review_each"`), stale `group.discussionState.enabled` or `workflowTopMode: "discuss"`
 * NEVER pulls the turn back into `collaborationMode: "discuss"` or `sandboxMode: "read_only"`.
 */
export function resolveTurnPolicy(input: TurnPolicyInput = {}): TurnPolicy {
  const ephemeral = Boolean(input.ephemeral || input.threadReadOnly);
  const realMembersOnly = Boolean(input.realMembersOnly);
  const reviewEachStep = input.permissionMode === "review_each";

  const isExplicitDiscuss = input.permissionMode === "discuss";
  const isExplicitNonDiscuss = isNonDiscussPermissionMode(input.permissionMode);
  const isExplicitApprovalTier = isApprovalTierPermissionMode(input.permissionMode);

  const effectiveDiscussion =
    input.discussion !== undefined ? input.discussion : (input.groupDiscussion ?? null);
  const botGreenlightUnlocked = isBotGreenlightUnlocked(effectiveDiscussion, input.botId);
  const greenlighted =
    !isExplicitDiscuss && Boolean(input.oneShotGreenlightGranted || botGreenlightUnlocked);

  let collaborationMode: CollaborationMode;
  if (realMembersOnly) {
    collaborationMode = "execute";
  } else if (isExplicitDiscuss) {
    collaborationMode = "discuss";
  } else if (isExplicitNonDiscuss) {
    // Explicit non-discuss permissionMode ALWAYS wins over stale room discussionState / workflowTopMode.
    collaborationMode = "execute";
  } else if (greenlighted) {
    collaborationMode = "execute";
  } else if (input.workflowTopMode === "discuss") {
    collaborationMode = "discuss";
  } else if (input.workflowTopMode === "execute" || input.workflowTopMode === "none") {
    collaborationMode = "execute";
  } else if (effectiveDiscussion?.enabled) {
    collaborationMode = "discuss";
  } else if (input.groupWorkflowTopMode === "discuss") {
    collaborationMode = "discuss";
  } else if (
    input.readOnlyOverride === true &&
    input.sessionRole !== "front" &&
    !ephemeral
  ) {
    collaborationMode = "discuss";
  } else {
    collaborationMode = "execute";
  }

  let sandboxMode: SandboxMode;
  if (ephemeral || realMembersOnly || input.sessionRole === "front") {
    sandboxMode = "read_only";
  } else if (isExplicitDiscuss) {
    sandboxMode = "read_only";
  } else if (isExplicitNonDiscuss) {
    sandboxMode = "workspace_write";
  } else if (typeof input.readOnlyOverride === "boolean") {
    sandboxMode = input.readOnlyOverride ? "read_only" : "workspace_write";
  } else {
    sandboxMode = collaborationMode === "discuss" ? "read_only" : "workspace_write";
  }

  let approvalPolicy: TurnApprovalPolicy;
  let autoApproveOverride: boolean | undefined;
  if (ephemeral || realMembersOnly) {
    approvalPolicy = "ask";
    autoApproveOverride = false;
  } else if (typeof input.autoApproveOverride === "boolean") {
    approvalPolicy = input.autoApproveOverride ? "auto" : "ask";
    autoApproveOverride = input.autoApproveOverride;
  } else if (input.permissionMode === "full_auto") {
    approvalPolicy = "auto";
    autoApproveOverride = true;
  } else if (isExplicitDiscuss || isExplicitApprovalTier) {
    approvalPolicy = "ask";
    autoApproveOverride = false;
  } else {
    autoApproveOverride = undefined;
    approvalPolicy =
      collaborationMode === "discuss" ||
      input.requirePlanApproval === true ||
      input.groupApprovalPolicy === "strict"
        ? "ask"
        : "auto";
  }

  const actionableBuildIntent = detectActionableBuildIntent(input.userText ?? "");
  const discussionStyle: DiscussionChannelState["style"] | undefined =
    collaborationMode === "discuss" ? (effectiveDiscussion?.style ?? "free") : undefined;

  return {
    collaborationMode,
    sandboxMode,
    approvalPolicy,
    ephemeral,
    actionableBuildIntent,
    ...(discussionStyle ? { discussionStyle } : {}),
    reviewEachStep,
    realMembersOnly,
    readOnly: sandboxMode === "read_only",
    autoApproveOverride,
  };
}

/**
 * Builds the single authoritative prompt directive for a resolved `TurnPolicy`.
 *
 * - In `discuss` mode with `actionableBuildIntent === false`: instructs concise natural-language
 *   response and explicitly forbids calling `propose_workflow`.
 * - In `discuss` mode with `actionableBuildIntent === true`: instructs concise natural-language
 *   explanation first AND requires calling `propose_workflow` in the same turn so a ready-to-approve
 *   workflow card renders beneath the prose.
 */
export function buildTurnPolicyDirective(policy: TurnPolicy): string {
  if (policy.ephemeral) {
    return "[Ephemeral Read-Only Session: read-only tools only, do NOT save memory, do NOT modify files or send external messages]";
  }

  if (policy.collaborationMode === "discuss") {
    const style = policy.discussionStyle ?? "free";
    const styleGuide = DISCUSSION_STYLE_GUIDES[style] ?? DISCUSSION_STYLE_GUIDES.free;
    const intentDirective = policy.actionableBuildIntent
      ? [
          "【本轮讨论产出要求（已识别到明确开发/修改/派单意图 — 必须生成待审批工作流卡）】",
          "1. 请先用简洁自然的文字向用户说明你的实现方案与核心思路；",
          "2. 你必须在本轮同时调用 `propose_workflow`（填好 `title`、`summary`、`mode`、`steps` 中每一步清晰的执行角色/负责人与具体说明，并按需设置 `verifyMode` 与 `approvalRequired`），让一张可直接点击确认开工的工作流卡片紧跟在你的文字下方渲染出来！",
          "3. 本轮仍处于只读讨论阶段，严禁直接修改代码/文档或调用 `compile_and_dispatch_workflow`、`spawn_workers` 直接执行，等待用户点击卡片确认或说「开工 / 做吧」后再执行。",
        ].join("\n")
      : [
          "【本轮讨论产出要求（纯交流/分析/头脑风暴 — 严禁弹工作流卡片）】",
          "请直接用简洁自然的文字回答、分析或探讨，不要调用 `propose_workflow`，也不要生成任何待审批工作流卡片或执行计划按钮。",
        ].join("\n");

    return [
      `[Read-Only Turn Mode · 只读模式 (${style}) · 本轮只读模式说明]`,
      "当前处于「获准再动手」只读讨论阶段：在获得用户明确动手授权（如说「开工/做吧/去改吧」、点击「确认开工」或切换到执行模式）前，请仅做只读调研、分析与方案沟通，请勿修改代码文件、写入文档/表格或执行具有写副作用的终端及后台变更操作。",
      "你依然保留你本机/项目的真实读写与执行能力；本轮仅处于「只读模式」暂不动手修改。如果用户询问你「能不能写入/有没有权限做某事」，必须按你的真实底层能力如实回答（例如：可以，获准或切到可写/执行模式即可立即动手），绝不可谎称自己没有权限！",
      `讨论风格：${styleGuide}`,
      intentDirective,
    ].join("\n");
  }

  if (policy.reviewEachStep) {
    return [
      "[SECURITY POLICY · STRICT STEP-BY-STEP APPROVAL (review_each)]",
      "You are running in strict step-by-step approval mode (review_each). Before EVERY non-readonly execution, file write, shell command, or worker/tool dispatch, you MUST present the exact planned action and obtain explicit user approval first. Never auto-execute mutating steps without approval.",
    ].join("\n");
  }

  return "";
}

// ---------------------------------------------------------------------------
// Active Turn Permission Registry (bridges composer mode -> tool-registry)
// ---------------------------------------------------------------------------

const activeTurnPermissions = new Map<string, string>();

function activeTurnPermissionKey(threadId: string, botId: string): string {
  return `${threadId.trim()}::${botId.trim()}`;
}

export function registerActiveTurnPermission(
  threadId: string,
  botId: string,
  mode?: string | null,
): void {
  const tid = threadId.trim();
  const bid = botId.trim();
  if (!tid || !bid) return;
  if (mode && mode.trim()) {
    activeTurnPermissions.set(activeTurnPermissionKey(tid, bid), mode.trim());
  } else {
    activeTurnPermissions.delete(activeTurnPermissionKey(tid, bid));
  }
}

export function clearActiveTurnPermission(threadId: string, botId: string): void {
  const tid = threadId.trim();
  const bid = botId.trim();
  if (!tid || !bid) return;
  activeTurnPermissions.delete(activeTurnPermissionKey(tid, bid));
}

export function resolveActivePermissionProfile(opts: {
  threadId?: string | null;
  botId?: string | null;
  explicitMode?: string | null;
  roomDefaultMode?: string | null;
  botDefaultMode?: string | null;
  headless?: boolean;
}): PermissionProfile {
  const tid = opts.threadId?.trim() ?? "";
  const bid = opts.botId?.trim() ?? "";
  const activeMode = tid && bid ? activeTurnPermissions.get(activeTurnPermissionKey(tid, bid)) : undefined;
  // Server-side active turn permission ALWAYS takes precedence over caller-supplied explicitMode
  // to prevent permission escalation during an active turn (explicitMode is only a fallback when no
  // active turn permission is registered).
  const rawMode =
    activeMode ??
    (opts.explicitMode?.trim() ? opts.explicitMode.trim() : null) ??
    (opts.roomDefaultMode?.trim() ? opts.roomDefaultMode.trim() : null) ??
    (opts.botDefaultMode?.trim() ? opts.botDefaultMode.trim() : null) ??
    "general";
  const preset = normalizePermissionPreset(rawMode);
  return presetToProfile(preset, Boolean(opts.headless));
}
