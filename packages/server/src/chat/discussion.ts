import {
  type AppBootstrapSnapshot,
  type Bot,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type LiveTaskCardPayload,
  type Message,
  type RhythmDesignFirst,
  normalizeDesignFirstMode,
} from "@3pace/shared";
import {
  requiresPlanApproval as kernelRequiresPlanApproval,
  type TurnPolicy as KernelTurnPolicy,
} from "@3pace/kernel";
import { type TurnWorkflowSnapshot, startThreadAiRun } from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import {
  checkBotCallPermission,
  createActionCardAndNeedsYou,
  makeId,
} from "../permissions.ts";
import { loadUserSettings } from "../runtime/settings-store.ts";
import {
  buildTurnPolicyDirective,
  detectActionableBuildIntent,
  isBotGreenlightUnlocked as isPolicyBotGreenlightUnlocked,
  resolveTurnPolicy,
} from "./turn-policy.ts";
import {
  type P2pRemoteWakeupPayload,
  pushMessageToP2pIfRegistered,
  pushWakeupToP2pIfRegistered,
} from "./p2p-bridge.ts";
import {
  enqueueBotTurn,
  mergeLiveTaskCardPayloads,
  runQueuedBotAiTurn,
} from "./turn-queue.ts";

const GREENLIGHT_CAVEAT_ZH_RE =
  /(?:但是|不过|但|还有|另外|顺便|顺带|再加|再改|再看|再查|还要|需要改|需要看|先讨论|讨论一下|聊一下|先别|别动手|别改|先不|暂缓|等等|稍等|如果|除非|怎么处理|好不好|行不行|能不能|可以吗|吗$|呢$)/u;

const GREENLIGHT_CAVEAT_EN_RE =
  /\b(?:but|however|also|except|wait|hold\s+on|don'?t|do\s+not|not\s+yet|unless|before|what\s+about|how\s+about|maybe|question|discuss)\b/i;

const GREENLIGHT_EXACT_RE = new RegExp(
  "^(?:(?:好的|好|行|嗯|ok|okay|yes|yep|yeah|sure|lgtm|没问题|方案没问题|方案不错|同意|确认)[,，、\\s]+)?" +
    "(?:" +
    "开工(?:吧|了|啦)?|" +
    "开始干(?:吧|活|活吧)?|" +
    "去改(?:吧)?|" +
    "动手(?:吧)?|" +
    "按这个(?:做|改|来|执行|实现|办)(?:吧)?|" +
    "照这个(?:做|改|来|执行|实现|办)(?:吧)?|" +
    "按(?:已确认的)?方案(?:开工|执行|开工执行|做|改|来|实现)(?:吧)?|" +
    "直接(?:改|做|写|执行|实现|开工|动手)(?:吧)?|" +
    "确认(?:开工|执行|动手|开始)(?:吧)?|" +
    "批准(?:执行|开工|改动|修改)(?:吧)?|" +
    "可以(?:开始|开工|动手|改|做|执行)(?:了|吧)?|" +
    "开始(?:实现|编码|写代码|改动|修改|执行)(?:吧)?|" +
    "go\\s+ahead(?:\\s+and\\s+(?:do\\s+it|implement(?:\\s+it)?|build(?:\\s+it)?|code(?:\\s+it)?|make\\s+the\\s+changes?))?|" +
    "start\\s+(?:coding|implementing|building|working)|" +
    "proceed(?:\\s+with\\s+(?:the\\s+)?(?:plan|implementation|changes?))?|" +
    "let'?s\\s+(?:build|code|implement|do|ship)\\s+it|" +
    "ship\\s+it|" +
    "approved?,?\\s+(?:go\\s+ahead|proceed|start\\s+coding)|" +
    "make\\s+the\\s+changes?|" +
    "implement\\s+(?:it|this|the\\s+plan)" +
    ")$",
  "iu",
);

/**
 * Pure predicate for 「获准再动手」 mode: returns true ONLY when the user's message is a
 * clear, unambiguous execution go-ahead without unresolved follow-up modifications,
 * conditions, caveats, or questions.
 */
export function isExplicitExecutionGreenlight(text: string): boolean {
  const raw = String(text ?? "").trim();
  if (!raw) return false;
  if (/[?？]/.test(raw)) return false;
  // Strip optional leading @BotName mentions (one or more)
  const withoutMentions = raw.replace(/^(?:@[\w\u4e00-\u9fa5.-]+\s+)+/u, "").trim();
  if (!withoutMentions || withoutMentions.length > 64) return false;
  // Strip minor trailing non-question punctuation
  const normalized = withoutMentions.replace(/[!！。.~～…\s]+$/u, "").trim();
  if (!normalized) return false;
  if (GREENLIGHT_CAVEAT_ZH_RE.test(normalized) || GREENLIGHT_CAVEAT_EN_RE.test(normalized)) {
    return false;
  }
  return GREENLIGHT_EXACT_RE.test(normalized);
}

const THREAD_DISCUSSION_KV_KEY = "thread_discussion_states";

export function getThreadKvDiscussionState(store: ThreePaceStore, threadId: string): DiscussionChannelState | null {
  const map = store.getKv<Record<string, DiscussionChannelState>>(THREAD_DISCUSSION_KV_KEY);
  if (!map || typeof map !== "object") return null;
  const entry = map[threadId];
  return entry && typeof entry === "object" ? entry : null;
}

export function setThreadKvDiscussionState(
  store: ThreePaceStore,
  threadId: string,
  state: DiscussionChannelState | null,
): void {
  const existing = store.getKv<Record<string, DiscussionChannelState>>(THREAD_DISCUSSION_KV_KEY);
  const next: Record<string, DiscussionChannelState> =
    existing && typeof existing === "object" ? { ...existing } : {};
  if (state) {
    next[threadId] = state;
  } else {
    delete next[threadId];
  }
  store.setKv(THREAD_DISCUSSION_KV_KEY, next);
}

export type ScopedDiscussionChannelState = DiscussionChannelState & {
  unlockedBotIds?: string[];
};

export function isBotGreenlightUnlocked(
  discussion: ScopedDiscussionChannelState | null | undefined,
  botId?: string,
): boolean {
  return isPolicyBotGreenlightUnlocked(discussion, botId);
}

export function unlockThreadOneShotGreenlight(
  store: ThreePaceStore,
  threadId: string,
  botId?: string,
): { ok: true; discussionState: ScopedDiscussionChannelState } | { ok: false; error: string } {
  const preSnap = store.getSnapshot();
  const thread = preSnap.threads.find((t) => t.id === threadId);
  if (!thread) {
    return { ok: false, error: `Thread not found: ${threadId}` };
  }
  const now = Date.now();
  const scopedBotId = typeof botId === "string" && botId.trim() ? botId.trim() : null;
  const existingGroup =
    thread.kind === "group"
      ? preSnap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
      : undefined;

  if (existingGroup) {
    const nextState = store.mutate("thread_greenlight_unlocked", (snap) => {
      const grp = snap.groups.find((g) => g.id === existingGroup.id);
      const base = grp?.discussionState as ScopedDiscussionChannelState | null | undefined;
      const prevBotIds = Array.isArray(base?.unlockedBotIds) ? base.unlockedBotIds : [];
      const nextBotIds = scopedBotId
        ? Array.from(new Set([...prevBotIds, scopedBotId]))
        : prevBotIds;
      const updated: ScopedDiscussionChannelState = {
        ...(base ?? { style: "auto" }),
        enabled: true,
        style: base?.style ?? "auto",
        oneShotWriteUnlocked: true,
        unlockedAt: now,
        ...(nextBotIds.length > 0 ? { unlockedBotIds: nextBotIds } : {}),
      };
      if (grp) {
        grp.discussionState = updated;
        grp.updatedAt = now;
      }
      return updated;
    });
    return { ok: true, discussionState: nextState };
  }

  const baseKv = getThreadKvDiscussionState(store, threadId) as ScopedDiscussionChannelState | null;
  const prevKvBotIds = Array.isArray(baseKv?.unlockedBotIds) ? baseKv.unlockedBotIds : [];
  const nextKvBotIds = scopedBotId
    ? Array.from(new Set([...prevKvBotIds, scopedBotId]))
    : prevKvBotIds;
  const updatedKv: ScopedDiscussionChannelState = {
    ...(baseKv ?? { style: "auto" }),
    enabled: true,
    style: baseKv?.style ?? "auto",
    oneShotWriteUnlocked: true,
    unlockedAt: now,
    ...(nextKvBotIds.length > 0 ? { unlockedBotIds: nextKvBotIds } : {}),
  };
  setThreadKvDiscussionState(store, threadId, updatedKv);
  store.broadcast({ type: "snapshot_updated", reason: "thread_greenlight_unlocked", at: now });
  return { ok: true, discussionState: updatedKv };
}

export function relockThreadOneShotGreenlight(
  store: ThreePaceStore,
  threadId: string,
  botId?: string,
): ScopedDiscussionChannelState | null {
  const preSnap = store.getSnapshot();
  const thread = preSnap.threads.find((t) => t.id === threadId);
  const scopedBotId = typeof botId === "string" && botId.trim() ? botId.trim() : null;
  const existingGroup =
    thread?.kind === "group"
      ? preSnap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
      : preSnap.groups.find((g) => g.threadId === threadId);

  if (existingGroup?.discussionState?.enabled) {
    const now = Date.now();
    return store.mutate("thread_greenlight_relocked", (snap) => {
      const grp = snap.groups.find((g) => g.id === existingGroup.id);
      if (!grp?.discussionState) return null;
      const prev = grp.discussionState as ScopedDiscussionChannelState;
      const prevBotIds = Array.isArray(prev.unlockedBotIds) ? prev.unlockedBotIds : [];
      const remainingBotIds = scopedBotId ? prevBotIds.filter((id) => id !== scopedBotId) : [];
      const stillUnlocked = remainingBotIds.length > 0;
      const next: ScopedDiscussionChannelState = {
        ...prev,
        enabled: true,
        oneShotWriteUnlocked: stillUnlocked,
        unlockedAt: stillUnlocked ? (prev.unlockedAt ?? now) : null,
        unlockedBotIds: remainingBotIds,
      };
      grp.discussionState = next;
      grp.updatedAt = now;
      return next;
    });
  }

  const kvState = getThreadKvDiscussionState(store, threadId) as ScopedDiscussionChannelState | null;
  if (kvState?.enabled) {
    const prevBotIds = Array.isArray(kvState.unlockedBotIds) ? kvState.unlockedBotIds : [];
    const remainingBotIds = scopedBotId ? prevBotIds.filter((id) => id !== scopedBotId) : [];
    const stillUnlocked = remainingBotIds.length > 0;
    const updatedKv: ScopedDiscussionChannelState = {
      ...kvState,
      enabled: true,
      oneShotWriteUnlocked: stillUnlocked,
      unlockedAt: stillUnlocked ? (kvState.unlockedAt ?? Date.now()) : null,
      unlockedBotIds: remainingBotIds,
    };
    setThreadKvDiscussionState(store, threadId, updatedKv);
    store.broadcast({ type: "snapshot_updated", reason: "thread_greenlight_relocked", at: Date.now() });
    return updatedKv;
  }
  return null;
}

export function detectWriteIntentInDiscussMode(text: string): boolean {
  return detectActionableBuildIntent(text);
}

export function buildDiscussionDirective(
  discussion: DiscussionChannelState,
  userText?: string,
): string {
  return buildTurnPolicyDirective(
    resolveTurnPolicy({
      permissionMode: "discuss",
      discussion,
      userText,
    }),
  );
}

export function buildCoreRhythmDirective(
  rhythm: CoreWorkflowRhythm,
  designFirstOverride?: RhythmDesignFirst,
  kernelPolicy?: KernelTurnPolicy,
): string {
  const directives: string[] = [];
  if (rhythm.workMode === "solo") directives.push("工作模式：独立闭环完成当前任务（自己做）。");
  else if (rhythm.workMode === "dispatch") directives.push("工作模式：主责统筹拆解并组织任务派发协同（派单）。");
  else if (rhythm.workMode === "parallel") directives.push("工作模式：并行拆单委派，使用 `spawn_workers({ mode: 'parallel', ... })` 同时推进多个子任务。");
  else if (rhythm.workMode === "self_claim") directives.push("工作模式：自领任务池，先拆分 Tickets 再调用 `spawn_workers({ mode: 'self_claim', ... })`。");
  else if (rhythm.workMode === "blind") directives.push("工作模式：模型竞争盲评，调用 `spawn_workers({ mode: 'blind', ... })` 让多候选独立解题。");

  const effectiveSpecSplit = rhythm.workMode === "self_claim" ? "on" : rhythm.specSplit;
  const designFirst = normalizeDesignFirstMode({
    designFirst: designFirstOverride ?? rhythm.designFirst,
    specSplit: effectiveSpecSplit,
  });
  if (designFirst === "self_design") {
    directives.push(
      "先行设计（自主设计）：第 1 轮严格为只读设计轮，先对数据结构、归属权限、同步/边界条件、UI 清晰度与验证计划做自我推演并输出架构规格，严禁直接改代码；结束时调用 `commit_design_spec({ title, specMarkdown, autoWakeExecution: true })` 落盘规格书并自动唤醒第 2 轮进入编码实施。",
    );
  } else if (designFirst === "align_first") {
    directives.push(
      "先行设计（先对齐再做）：明确部分自主设计，最多通过 `start_interview_card` 抛出 ≤5 个关键决策题（附推荐默认值）与用户对齐，确认后再调用 `commit_design_spec` 落盘规格书并实施。",
    );
  } else if (designFirst === "auto") {
    directives.push(
      "先行设计（智能判断）：简单明确的小任务直接执行零开销；涉及多模块、架构调整、权限变更或大型 UI 改造的任务主动走先行设计流程。",
    );
  } else {
    directives.push("先行设计：已关闭，跳过前置设计直接推进。");
  }
  if (effectiveSpecSplit === "on") directives.push("拆单规范：先拆分为结构化 Tickets（明确范围与验收标准）再实施。");

  const allowPlanApproval = kernelPolicy ? kernelRequiresPlanApproval(kernelPolicy) : true;
  if (allowPlanApproval && (rhythm.approvalMode === "on" || rhythm.requirePlanApproval)) {
    directives.push("确认门禁：动手修改或派发前需暂停在 `awaiting_approval` 等待用户确认。");
  } else if (
    rhythm.approvalMode === "off" ||
    (!allowPlanApproval &&
      (rhythm.approvalMode === "on" ||
        rhythm.requirePlanApproval ||
        kernelPolicy?.autonomy === "full_auto"))
  ) {
    directives.push("确认门禁：免人工方案确认，直接执行。");
  }

  if (rhythm.execution === "direct") directives.push("执行策略：直接高效交付结果，避免冗余铺垫（直出）。");
  else if (rhythm.execution === "confirm_first") {
    if (allowPlanApproval) {
      directives.push("执行策略：动手修改前先列出简明变更方案等待用户确认。");
    } else {
      directives.push("执行策略：直接高效交付结果，避免冗余铺垫（直出）。");
    }
  }
  else if (rhythm.execution === "verify_on_edit") directives.push("执行策略：每次修改后立即验证局部编译与行为正确性。");
  else if (rhythm.execution === "tdd") directives.push("执行策略：严格执行测试先行，先写失败断言再最小实现转绿。");
  else if (rhythm.execution === "sdd") directives.push("执行策略：规格先行，先对齐接口契约与规范文档再实施编码。");

  const eff = rhythm.effortLevel ?? rhythm.defaultEffort;
  if (eff && eff !== "auto") directives.push(`思考投入度：${eff}。`);
  if (rhythm.dispatchStrategy === "parallel") directives.push("派单策略：拆分为互不阻塞的独立子任务并行推进。");
  else if (rhythm.dispatchStrategy === "pool") directives.push("派单策略：汇总进入任务池按成员专长自领推进。");
  else if (rhythm.dispatchStrategy === "arena") directives.push("派单策略：多候选独立作答供用户盲选对比。");

  if (rhythm.modelTier !== "auto") directives.push(`模型档位偏好：${rhythm.modelTier}。`);
  if (rhythm.verification === "none" || rhythm.verification === "off") directives.push("验收要求：快速交付，免额外独立审查环节。");
  else if (rhythm.verification === "basic_check" || rhythm.verification === "auto_check") directives.push("验收要求：交付前必须自动运行类型检查与相关测试自检闭环。");
  else if (rhythm.verification === "full_test") directives.push("验收要求：交付前必须运行完整测试套件与回归验收。");
  else if (rhythm.verification === "independent_review") directives.push("验收要求：交付前进行独立规格与代码边界审查。");

  if (rhythm.verifierModel && rhythm.verifierModel !== "auto" && rhythm.verifierModel !== "self" && rhythm.verifierModel !== "same_model") {
    directives.push(`独立验收模型：${rhythm.verifierModel}。`);
  }

  if (directives.length === 0) {
    directives.push("按任务复杂度全自动匹配最合适的执行与验证策略。");
  }
  return `[Core Workflow Rhythm · 工作流节奏：${rhythm.name}]\n${directives.map((d) => `- ${d}`).join("\n")}`;
}

/**
 * Formats active Thinking Modules strictly as thinking discipline / style buffs
 * (e.g., inspect before editing, align before coding, verify before claiming done).
 * Thinking Modules NEVER filter out or hide installed skills — all enabled workspace skills remain open.
 */
export function buildThinkingDisciplineDirective(
  snap: AppBootstrapSnapshot,
  threadId: string,
  workflowSnapshot?: TurnWorkflowSnapshot,
): string {
  const thread = snap.threads.find((t) => t.id === threadId);
  const group = snap.groups.find(
    (g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId),
  );
  const rawPresetId =
    workflowSnapshot?.thinkingPresetId !== undefined
      ? workflowSnapshot.thinkingPresetId
      : group && group.thinkingPresetId !== undefined
        ? group.thinkingPresetId
        : snap.activeThinkingPresetId;
  const explicitDisabled =
    typeof rawPresetId === "string" &&
    (rawPresetId.trim() === "none" || rawPresetId.trim() === "preset_none");
  if (explicitDisabled) return "";

  const effectivePresetId =
    typeof rawPresetId === "string" && rawPresetId.trim()
      ? rawPresetId.trim()
      : (snap.thinkingPresets ?? []).some((p) => p.id === "preset_all_in")
        ? "preset_all_in"
        : null;
  const preset =
    workflowSnapshot?.thinkingPreset !== undefined
      ? workflowSnapshot.thinkingPreset
      : effectivePresetId
        ? (snap.thinkingPresets ?? []).find((p) => p.id === effectivePresetId)
        : undefined;
  if (!preset?.slotSkillMap) return "";

  const activeSlots = Object.entries(preset.slotSkillMap).filter(([, sid]) => Boolean(sid));
  if (activeSlots.length === 0) return "";

  const buffs: string[] = [];
  const slotText = activeSlots.map(([slot, sid]) => `${slot} ${sid ?? ""}`).join(" ").toLowerCase();
  if (/规划|架构|plan|design|brainstorm|构思|需求/.test(slotText)) {
    buffs.push("先对齐再动手：复杂改动先理清目标、边界与方案再落代码");
  }
  if (/排查|调试|debug/.test(slotText)) {
    buffs.push("先查证再修改：定位根因与证据后再动手修复，不盲猜补丁");
  }
  if (/测试|tdd|验证|验收|verif/.test(slotText)) {
    buffs.push("先验证再宣称完成：交付前用真实类型检查/测试/运行结果核验");
  }
  if (/审查|review|安全|audit/.test(slotText)) {
    buffs.push("交付前自审边界、回归风险与代码整洁度");
  }
  if (buffs.length === 0) {
    buffs.push("先查证再修改、先对齐再动手、先验证再宣称完成");
  }
  return [
    `[Thinking Discipline Buffs · 思考模块：${preset.name}]`,
    ...buffs.map((b) => `- ${b}`),
    "- 开放技能箱原则：思考模块仅强化思考深度与行事纪律，绝不限制或屏蔽任何已启用技能；工作区内所有已启用技能均对你开放按需调用。",
  ].join("\n");
}


export function buildGreenlightExecutionPrompt(
  proposalMsg: Pick<Message, "id" | "text" | "role" | "senderName">,
  customPrompt?: string | null,
): string {
  const planText = (proposalMsg.text || "").trim();
  const isProposalFromBot = proposalMsg.role === "bot";
  return [
    "【系统指令：用户已点击「开工」正式批准执行】",
    isProposalFromBot
      ? "用户已点击「开工」正式批准你刚才提出的方案，请立即开始动手执行落地，不要再次点评或复述方案！直接调用工具执行代码修改、命令运行或交付最终结果。"
      : "用户已点击「开工」正式批准执行以下任务，请立即开始动手执行落地，不要停留在方案讨论阶段。",
    customPrompt?.trim() ? `\n[用户补充说明]\n${customPrompt.trim()}` : "",
    `\n[已获批方案 / USER-APPROVED PLAN (messageId: ${proposalMsg.id})]\n${planText.slice(0, 6000)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function executeGreenlightedPlanForBot(
  store: ThreePaceStore,
  threadId: string,
  messageId: string,
  botId: string,
  opts?: {
    customPrompt?: string | null;
    customRunner?: Parameters<typeof startThreadAiRun>[1]["customRunner"];
  },
) {
  const settings = loadUserSettings(store);

  const tx = store.mutate("greenlight_execution_started", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const targetMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === messageId);
    if (!targetMsg) throw new Error(`Message not found: ${messageId}`);

    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);

    const isGroup = thread.kind === "group";
    const callerUserId = snap.me.id;
    const botPerm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

    const executionPrompt = buildGreenlightExecutionPrompt(targetMsg, opts?.customPrompt);

    if (!botPerm.allowed) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "permission_confirm",
        surface: botPerm.surface,
        targetName: bot.name,
        actionSummary: botPerm.reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          executionPrompt,
          taskLineId: null as string | null,
          botMessages: [cardRes.message],
          actionCard: cardRes.card,
        },
        deferred: null,
        consumeUnlockForBotId: null as string | null,
      };
    }

    if (bot.isRemoteFriendBot === true) {
      const groupForWakeup =
        thread.kind === "group"
          ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
          : undefined;
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          executionPrompt,
          taskLineId: null as string | null,
          botMessages: [] as Message[],
          silentRemoteWakeup: true,
        },
        deferred: null,
        consumeUnlockForBotId: bot.id,
        p2pSilentWakeup: {
          threadId,
          groupId: groupForWakeup?.id ?? null,
          messageId,
          botId: bot.id,
          botName: bot.name,
          requestedBy: snap.me.id,
          requestedByName: snap.me.name,
          greenlight: true,
          targetOwnerNodeId: bot.ownerNodeId ?? null,
        } as P2pRemoteWakeupPayload,
      };
    }

    const useRealAsyncRun = Boolean(opts?.customRunner) || process.env.THREE_PACE_TEST_MODE !== "1";
    if (useRealAsyncRun) {
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          executionPrompt,
          taskLineId: null as string | null,
          botMessages: [] as Message[],
        },
        deferred: {
          bot: structuredClone(bot),
          targetMsg: structuredClone(targetMsg),
          executionPrompt,
          isGroup,
        },
        consumeUnlockForBotId: bot.id,
      };
    }

    // Test mode (no customRunner): still persist TaskLine + liveTaskCard and return executionPrompt
    const now = Date.now();
    const taskLineId = makeId("tl");
    const stepId = makeId("st");
    const title = `执行已批准方案：${(targetMsg.text || bot.name).replace(/\s+/g, " ").trim().slice(0, 36)}`;
    const liveTaskCard: LiveTaskCardPayload = {
      taskLineId,
      mode: "solo",
      specEnabled: false,
      approvalRequired: false,
      phase: "running",
      leadBotId: bot.id,
      title,
      startedAt: now,
      updatedAt: now,
      toolCallCount: 0,
      steps: [
        {
          id: stepId,
          title: `${bot.name} · 开始执行方案`,
          status: "running",
          startedAt: now,
          toolCalls: [],
        },
      ],
    };
    const replyText = `${bot.name} 已收到「开工」批准，正在按已确认方案执行落地。`;
    const threadMsgs = (snap.messagesByThread[threadId] ??= []);
    const existingTaskMsg = threadMsgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
    let emittedMsg: Message;
    if (existingTaskMsg) {
      const mergedCard = mergeLiveTaskCardPayloads(existingTaskMsg.liveTaskCard, liveTaskCard);
      existingTaskMsg.kind = "task_card";
      existingTaskMsg.liveTaskCard = structuredClone(mergedCard);
      if (!existingTaskMsg.text?.trim() || existingTaskMsg.text.trim() === (existingTaskMsg.liveTaskCard?.title ?? "").trim()) {
        existingTaskMsg.text = replyText;
      }
      emittedMsg = existingTaskMsg;
    } else {
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "task_card",
        text: replyText,
        replyToId: messageId,
        liveTaskCard: structuredClone(liveTaskCard),
        contextCapsule: targetMsg.contextCapsule ?? null,
        createdAt: now,
      };
      threadMsgs.push(replyMsg);
      emittedMsg = replyMsg;
    }
    snap.taskLines ??= [];
    snap.taskLines.unshift({
      id: taskLineId,
      threadId,
      title,
      status: "running",
      leadBotId: bot.id,
      cardMessageId: emittedMsg.id,
      liveTaskCard: structuredClone(emittedMsg.liveTaskCard ?? liveTaskCard),
      steps: [
        {
          id: stepId,
          title: `${bot.name} · 开始执行方案`,
          status: "running",
          assigneeName: bot.name,
        },
      ],
      subagents: [],
      progressPct: 0,
      createdAt: now,
      completedAt: null,
      source: "live",
      updatedAt: now,
    });
    thread.hidden = false;
    thread.lastMessagePreview = replyText;
    thread.lastMessageAt = emittedMsg.createdAt;
    helpers.emitMessage(emittedMsg);

    return {
      response: {
        ok: true,
        botId: bot.id,
        messageId,
        replyToId: messageId,
        explicitBotId: bot.id,
        executionPrompt,
        taskLineId,
        botMessages: [emittedMsg],
      },
      deferred: null,
      consumeUnlockForBotId: bot.id,
    };
  });

  if (tx.consumeUnlockForBotId) {
    // Automatically clear this bot's one-shot unlock as soon as its execution run starts
    relockThreadOneShotGreenlight(store, threadId, tx.consumeUnlockForBotId);
  }

  if ("p2pSilentWakeup" in tx && tx.p2pSilentWakeup) {
    pushWakeupToP2pIfRegistered(store, tx.p2pSilentWakeup);
  }

  if (tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if (tx.deferred) {
    const { bot, targetMsg, executionPrompt, isGroup } = tx.deferred;
    let immediatePlaceholder: Message | null = null;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: { ...targetMsg, id: messageId },
          promptText: executionPrompt,
          isGroup,
          contextCapsule: targetMsg.contextCapsule ?? null,
          allowConcurrentInThread: true,
          readOnly: false,
          trackTaskLine: true,
          immediateLiveTaskCard: true,
          ...(opts?.customRunner ? { customRunner: opts.customRunner } : {}),
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      ),
    );
    if (immediatePlaceholder) {
      const ph = immediatePlaceholder as Message;
      tx.response.botMessages.push(ph);
      tx.response.taskLineId = ph.liveTaskCard?.taskLineId ?? tx.response.taskLineId;
    }
  }

  return tx.response;
}
