import {
  type Bot,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type FileContextCapsule,
  type GroupRecipientRouting,
  type Message,
  type ReviewDiffItem,
  type RhythmDesignFirst,
  type TaskLineItem,
  type WorkflowExecutionMode,
  type WorkflowTopMode,
  sanitizeEditorCapsules,
} from "@3pace/shared";
import {
  LOCAL_USER_ID,
  requiresPlanApproval as kernelRequiresPlanApproval,
  resolveTurnPolicy as resolveKernelTurnPolicy,
  type TurnPolicy as KernelTurnPolicy,
} from "@3pace/kernel";
import { detectPromptScoreboardDomain } from "./ai/aa-sync.ts";
import {
  type TurnPermissionMode,
  type TurnWorkflowSnapshot,
  isThreadAiRunActive,
  isWorkflowOrchestratedTurn,
  recordSkillUsage,
  resolveEffectiveWorkflowTopMode,
  resolveThreadExecutionWorkspace,
  resolveTurnWorkflowSnapshot,
  startThreadAiRun,
} from "./ai/runner.ts";
import type { ThreePaceStore } from "./db.ts";
import { stripCapsuleReferencesFromText } from "./file-center-guards.ts";
import {
  checkBotCallPermission,
  checkFileAccess,
  checkProjectContentPolicy,
  createActionCardAndNeedsYou,
  getUserProjectIds,
  makeId,
} from "./permissions.ts";
import { buildRealWorkflowAgentExecutorForStore } from "./routes-ext.ts";
import {
  buildActiveLiveTaskCardSummary,
  findActiveLiveTaskCardForThread,
  recordMidFlightSteeringNote,
} from "./runtime/assignments.ts";
import { notifyAssistantChatActivity } from "./runtime/assistant-heartbeat.ts";
import { startThreadLoop } from "./runtime/loop-engine.ts";
import { attachEditorCapsule } from "./runtime/pdf-ai-context.ts";
import {
  classifyMessagePushKind,
  formatTaskCardPushNotification,
  notifyPairedMobiles,
  shouldSkipMutedGroupNotification,
} from "./runtime/push-notify.ts";
import { loadUserSettings } from "./runtime/settings-store.ts";
import { startProposedWorkflow } from "./runtime/workflow-compiler.ts";
import { listWorkflowNetRuns, startEphemeralWorkflowNetRun } from "./runtime/workflow-net.ts";
import {
  applySheetCenterAndOps,
  normalizeIncomingContextCapsule,
} from "./tool-doc-ops.ts";
import {
  type TurnPolicy,
  buildTurnPolicyDirective,
  clearActiveTurnPermission,
  isApprovalTierPermissionMode,
  isNaturalWorkflowGreenlight,
  isNonDiscussPermissionMode,
  registerActiveTurnPermission,
  resolveTurnPolicy,
} from "./chat/turn-policy.ts";
import {
  beginFrontDeskTurn,
  endFrontDeskTurn,
  getFrontDeskTurnState,
} from "./chat/front-desk-guard.ts";
import {
  type PostThreadExecOptions,
  setP2pDispatchHooks,
  setPostThreadImpl,
} from "./chat/types.ts";
import {
  buildInvokedSkillsPromptPrefix,
  extractInvokedSkills,
  findExplicitMentionedBot,
  findExplicitMentionedBots,
  isRealMembersOnlyAssistantBot,
  parseSlashCommandInvocation,
  pickRespondingBot,
} from "./chat/routing.ts";
import {
  pushCompletedBotMessageToP2p,
  pushMessageToP2pIfRegistered,
} from "./chat/p2p-bridge.ts";
import {
  ackInterruptionApplied,
  finalizeCompletedBotTurn,
  getBotMaxConcurrency,
  isBotAtConcurrencyCapacity,
  isPrimaryAssistantBot,
  routeUserInterruption,
  runQueuedBotAiTurn,
} from "./chat/turn-queue.ts";
import {
  type ScopedDiscussionChannelState,
  buildCoreRhythmDirective,
  buildThinkingDisciplineDirective,
  getThreadKvDiscussionState,
  isBotGreenlightUnlocked,
  isExplicitExecutionGreenlight,
  relockThreadOneShotGreenlight,
  setThreadKvDiscussionState,
} from "./chat/discussion.ts";
import {
  detectExplicitWorkflowDirective,
  handleBotTurnCompleteHandoff,
  scheduleBotTurnWithHandoff,
} from "./chat/handoff.ts";
import { isLocalUserEligibleApprover } from "./chat/review-actions.ts";
import "./chat/thread-actions.ts";

let testRunnerOverride: PostThreadExecOptions["customRunner"] | null = null;
/** Test-only: default `customRunner` for messages posted without one (ignored outside THREE_PACE_TEST_MODE). */
export function setBotRunnerOverrideForTests(runner: PostThreadExecOptions["customRunner"] | null): void {
  testRunnerOverride = runner ?? null;
}

export function postThreadMessage(
  store: ThreePaceStore,
  threadId: string,
  body: {
    clientMsgId?: string;
    text: string;
    replyToId?: string | null;
    attachments?: Message["attachments"];
    contextCapsule?: FileContextCapsule | null;
    /** Untrusted request data: validated with `sanitizeEditorCapsules` before it is stored. */
    contextCapsules?: unknown;
    kind?: "text" | "skill_share";
    skillShare?: Message["skillShare"];
    senderUserId?: string;
    senderName?: string;
    targetBotId?: string;
    workflowTopMode?: WorkflowTopMode;
    workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
    designFirst?: RhythmDesignFirst;
    recipientRouting?: GroupRecipientRouting;
    discussion?: DiscussionChannelState | null;
    permissionMode?: TurnPermissionMode;
    rhythmId?: string | null;
    loopEnabled?: boolean;
    loopMaxRounds?: number | null;
    steerTaskLineId?: string | null;
    reuseMessageId?: string;
    resumeMode?: "foreground" | "background";
  },
  execOpts?: PostThreadExecOptions,
) {
  // Test seam (THREE_PACE_TEST_MODE only): lets HTTP-level tests observe the real prompt of a routed message.
  if (!execOpts?.customRunner && testRunnerOverride && process.env.THREE_PACE_TEST_MODE === "1") {
    execOpts = { ...execOpts, customRunner: testRunnerOverride };
  }
  // Context capsule intake (all server-owned): Track 7 binds the sanitised structured capsule sent in
  // `contextCapsules` for the chip's target; Track 1 then sanitises it, stamps who may read it and the doc head.
  if (body.contextCapsule) {
    const meId = store.getSnapshotReadOnly().me.id;
    const readers =
      execOpts?.capsuleReaders ??
      (Array.isArray(body.contextCapsule.authorizedReaders) && body.contextCapsule.authorizedReaders.length > 0
        ? body.contextCapsule.authorizedReaders // internal re-post of a stored, already stamped capsule
        : [body.senderUserId || meId]);
    const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
    const getDoc = (id: string) => store.getSnapshotReadOnly().docs.find((d) => d.id === id);
    // no head / selection contract is stamped for a doc the readers cannot read
    const canRead = (id: string, who: readonly string[]) => {
      const snap = store.getSnapshotReadOnly();
      const doc = snap.docs.find((d) => d.id === id);
      return (
        Boolean(doc) &&
        who.length > 0 &&
        who.every((u) => checkFileAccess({ doc: doc!, userId: u, userProjectIds: getUserProjectIds(snap, u), requiredAccess: "read" }).allowed)
      );
    };
    const bound = attachEditorCapsule(body.contextCapsule, sanitizeEditorCapsules(body.contextCapsules), headOf);
    let capsule = normalizeIncomingContextCapsule(bound, readers, { getDoc, headOf, canRead });
    // Track 7: a PDF page / pdf_template selection carries the server head too (stale check), only when every
    // reader may read the target
    const pdfDoc = capsule?.editor ? getDoc(capsule.editor.targetId) : undefined;
    if (capsule?.editor && pdfDoc && (pdfDoc.kind === "pdf" || pdfDoc.kind === "pdf_template") && capsule.editor.source === "doc") {
      if (canRead(pdfDoc.id, capsule.authorizedReaders ?? [])) capsule = { ...capsule, serverHeadVersionId: headOf(pdfDoc.id) };
      else {
        const { editor: _hidden, ...rest } = capsule;
        void _hidden;
        capsule = rest;
      }
    }
    body = { ...body, contextCapsule: capsule };
  }
  // Track 9 · file references travel only as structured capsules (authorized per executing bot below); names, ids,
  // paths or capsule JSON pasted into the text by an old client are removed before storage and prompting.
  if (typeof body.text === "string" && (body.contextCapsules || body.contextCapsule)) {
    const cleaned = stripCapsuleReferencesFromText(body.text, body.contextCapsules, body.contextCapsule);
    if (cleaned !== body.text) body = { ...body, text: cleaned };
  }
  const settings = loadUserSettings(store);
  const normalizedClientMsgId =
    typeof body.clientMsgId === "string" && body.clientMsgId.trim() ? body.clientMsgId.trim() : undefined;

  // Idempotency guard: prevent duplicate user messages & double AI dispatch on retries/reconnects
  const preSnap = store.getSnapshot();
  const preThread = preSnap.threads.find((t) => t.id === threadId);
  if (preThread) {
    const preMsgs = preSnap.messagesByThread[threadId] ?? [];
    if (normalizedClientMsgId) {
      for (let i = preMsgs.length - 1; i >= 0; i--) {
        const m = preMsgs[i]!;
        if ((m as Message & { clientMsgId?: string }).clientMsgId === normalizedClientMsgId || m.id === normalizedClientMsgId) {
          return {
            ok: true,
            deduplicated: true as const,
            message: m,
            userMessage: m,
            botMessages: [] as Message[],
            dispatchedBotIds: [] as string[],
            thread: preThread,
            reviewDiff: null,
          };
        }
      }
    }

    const isFromLocalMe = !body.senderUserId || body.senderUserId === preSnap.me.id;
    if (isFromLocalMe) {
      const trimmedText = (body.text ?? "").trim();
      const incomingAttachmentIds = (Array.isArray(body.attachments) ? body.attachments : []).map((a) => a.id);
      const nowCheck = Date.now();
      for (let i = preMsgs.length - 1; i >= 0; i--) {
        const m = preMsgs[i]!;
        if (m.role === "user" && !m.isRemoteFriend && !m.senderFriendId && (!m.senderUserId || m.senderUserId === preSnap.me.id)) {
          const existingAttachmentIds = (Array.isArray(m.attachments) ? m.attachments : []).map((a) => a.id);
          const attachmentsMatch =
            incomingAttachmentIds.length === existingAttachmentIds.length &&
            incomingAttachmentIds.every((id, idx) => id === existingAttachmentIds[idx]);
          if (nowCheck - m.createdAt < 3000 && (m.text ?? "").trim() === trimmedText && attachmentsMatch) {
            return {
              ok: true,
              deduplicated: true as const,
              message: m,
              userMessage: m,
              botMessages: [] as Message[],
              dispatchedBotIds: [] as string[],
              thread: preThread,
              reviewDiff: null,
            };
          }
          break;
        }
      }
    }
  }

  const tx = store.mutate("message_posted", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const now = Date.now();
    const senderUserId = body.senderUserId || snap.me.id;
    const senderName =
      body.senderName || (senderUserId === snap.me.id ? snap.me.name : snap.friends.find((f) => f.id === senderUserId)?.name || senderUserId);

    const group =
      thread.kind === "group"
        ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
        : undefined;

    const explicitPermissionMode: TurnPermissionMode | undefined =
      body.permissionMode === "discuss" ||
      body.permissionMode === "review_each" ||
      body.permissionMode === "default" ||
      body.permissionMode === "approval" ||
      body.permissionMode === "full_auto"
        ? body.permissionMode
        : undefined;
    const isExplicitNonDiscuss = isNonDiscussPermissionMode(explicitPermissionMode);
    const isExplicitApprovalTier = isApprovalTierPermissionMode(explicitPermissionMode);

    if (group) {
      const prevDisc = group.discussionState as ScopedDiscussionChannelState | null | undefined;
      const prevOneShotUnlocked = Boolean(prevDisc?.oneShotWriteUnlocked);
      const prevUnlockedAt = prevDisc?.unlockedAt ?? null;
      const prevUnlockedBotIds = Array.isArray(prevDisc?.unlockedBotIds) ? prevDisc.unlockedBotIds : [];
      if (body.recipientRouting) group.recipientRouting = body.recipientRouting;
      const resolvedGroupDiscussion: DiscussionChannelState | null | undefined =
        explicitPermissionMode === "discuss"
          ? {
              ...(body.discussion ?? { style: prevDisc?.style ?? "free" }),
              enabled: true,
            }
          : isExplicitNonDiscuss
            ? body.discussion
              ? { ...body.discussion, enabled: false }
              : prevDisc
                ? { ...prevDisc, enabled: false }
                : null
            : body.discussion;
      if (resolvedGroupDiscussion !== undefined) {
        if (resolvedGroupDiscussion) {
          const nextDisc: ScopedDiscussionChannelState = {
            ...resolvedGroupDiscussion,
            // Never trust client-supplied oneShotWriteUnlocked / unlockedBotIds; only preserve server-persisted unlock
            oneShotWriteUnlocked: resolvedGroupDiscussion.enabled ? prevOneShotUnlocked : false,
            unlockedAt: resolvedGroupDiscussion.enabled && prevOneShotUnlocked ? prevUnlockedAt : null,
            ...(resolvedGroupDiscussion.enabled && prevUnlockedBotIds.length > 0
              ? { unlockedBotIds: prevUnlockedBotIds }
              : { unlockedBotIds: [] }),
          };
          group.discussionState = nextDisc;
        } else {
          group.discussionState = null;
        }
      }
      if (isExplicitNonDiscuss && group.workflowTopMode === "discuss") {
        group.workflowTopMode = "execute";
      }
      if (body.rhythmId !== undefined) group.activeRhythmId = body.rhythmId;
      if (typeof body.loopEnabled === "boolean") group.loopEnabled = body.loopEnabled;
      if (body.loopMaxRounds !== undefined) {
        group.loopMaxRounds =
          body.loopMaxRounds === null
            ? null
            : typeof body.loopMaxRounds === "number" && Number.isFinite(body.loopMaxRounds)
              ? Math.max(1, Math.min(100, Math.round(body.loopMaxRounds)))
              : group.loopMaxRounds;
      }
    }
    if (typeof body.loopEnabled === "boolean") thread.loopEnabled = body.loopEnabled;
    if (body.loopMaxRounds !== undefined) {
      thread.loopMaxRounds =
        body.loopMaxRounds === null
          ? null
          : typeof body.loopMaxRounds === "number" && Number.isFinite(body.loopMaxRounds)
            ? Math.max(1, Math.min(100, Math.round(body.loopMaxRounds)))
            : thread.loopMaxRounds;
    }

    const kvDiscussion = !group ? (getThreadKvDiscussionState(store, threadId) as ScopedDiscussionChannelState | null) : null;
    const dmBaseDiscussion = !group
      ? explicitPermissionMode === "discuss"
        ? {
            ...(body.discussion ?? { style: kvDiscussion?.style ?? "free" }),
            enabled: true,
          }
        : isExplicitNonDiscuss
          ? body.discussion
            ? { ...body.discussion, enabled: false }
            : kvDiscussion
              ? { ...kvDiscussion, enabled: false }
              : null
          : body.discussion !== undefined
            ? body.discussion
            : kvDiscussion
      : null;
    const dmEffectiveDiscussion: ScopedDiscussionChannelState | null = dmBaseDiscussion
      ? {
          ...dmBaseDiscussion,
          // Never trust client-supplied oneShotWriteUnlocked on DM threads; only trust server-persisted kvDiscussion
          oneShotWriteUnlocked: Boolean(dmBaseDiscussion.enabled && kvDiscussion?.oneShotWriteUnlocked),
          unlockedAt:
            dmBaseDiscussion.enabled && kvDiscussion?.oneShotWriteUnlocked
              ? (kvDiscussion.unlockedAt ?? null)
              : null,
          ...(dmBaseDiscussion.enabled && Array.isArray(kvDiscussion?.unlockedBotIds) && kvDiscussion.unlockedBotIds.length > 0
            ? { unlockedBotIds: kvDiscussion.unlockedBotIds }
            : {}),
        }
      : null;
    if (!group && isExplicitNonDiscuss && kvDiscussion?.enabled) {
      setThreadKvDiscussionState(store, threadId, dmEffectiveDiscussion);
    }
    const effectiveDiscussion: ScopedDiscussionChannelState | null =
      group ? ((group.discussionState as ScopedDiscussionChannelState | null) ?? null) : dmEffectiveDiscussion;
    const effectiveRhythmId =
      body.rhythmId !== undefined ? body.rhythmId : (group?.activeRhythmId ?? null);
    const activeRhythm = effectiveRhythmId
      ? (snap.coreWorkflows ?? []).find((r) => r.id === effectiveRhythmId)
      : undefined;

    const explicitDesignFirst: RhythmDesignFirst | undefined =
      body.designFirst === "auto" ||
      body.designFirst === "off" ||
      body.designFirst === "self_design" ||
      body.designFirst === "align_first"
        ? body.designFirst
        : undefined;

    const isDiscussionApprovalMode = Boolean(effectiveDiscussion?.enabled);
    const explicitGreenlightPhrase = isExplicitExecutionGreenlight(body.text);
    const serverPersistedOneShotUnlocked = isBotGreenlightUnlocked(effectiveDiscussion);
    const oneShotGreenlightGranted =
      explicitPermissionMode !== "discuss" &&
      isDiscussionApprovalMode &&
      (serverPersistedOneShotUnlocked || explicitGreenlightPhrase);

    const consumeOneShotGreenlight = (consumedBotIds?: string[]) => {
      if (!oneShotGreenlightGranted) return;
      const consumeSet =
        Array.isArray(consumedBotIds) && consumedBotIds.length > 0 ? new Set(consumedBotIds) : null;
      if (group?.discussionState) {
        const prev = group.discussionState as ScopedDiscussionChannelState;
        const prevBotIds = Array.isArray(prev.unlockedBotIds) ? prev.unlockedBotIds : [];
        const remaining =
          consumeSet && prevBotIds.length > 0 ? prevBotIds.filter((id) => !consumeSet.has(id)) : [];
        const stillUnlocked = remaining.length > 0;
        const next: ScopedDiscussionChannelState = {
          ...prev,
          enabled: true,
          oneShotWriteUnlocked: stillUnlocked,
          unlockedAt: stillUnlocked ? (prev.unlockedAt ?? now) : null,
          unlockedBotIds: remaining,
        };
        group.discussionState = next;
        group.updatedAt = now;
      } else if (kvDiscussion?.enabled) {
        const prevBotIds = Array.isArray(kvDiscussion.unlockedBotIds) ? kvDiscussion.unlockedBotIds : [];
        const remaining =
          consumeSet && prevBotIds.length > 0 ? prevBotIds.filter((id) => !consumeSet.has(id)) : [];
        const stillUnlocked = remaining.length > 0;
        const nextKv: ScopedDiscussionChannelState = {
          ...kvDiscussion,
          enabled: true,
          oneShotWriteUnlocked: stillUnlocked,
          unlockedAt: stillUnlocked ? (kvDiscussion.unlockedAt ?? now) : null,
          unlockedBotIds: remaining,
        };
        setThreadKvDiscussionState(store, threadId, nextKv);
      }
    };

    const turnPolicy: TurnPolicy = resolveTurnPolicy({
      userText: body.text,
      permissionMode: explicitPermissionMode,
      workflowTopMode:
        isExplicitNonDiscuss && body.workflowTopMode === "discuss" ? undefined : body.workflowTopMode,
      groupWorkflowTopMode: group?.workflowTopMode ?? null,
      discussion: effectiveDiscussion,
      groupDiscussion: (group?.discussionState as ScopedDiscussionChannelState | null) ?? null,
      groupApprovalPolicy: group?.approvalPolicy ?? null,
      ephemeral: Boolean(thread.ephemeral),
      threadReadOnly: Boolean(thread.readOnly),
      oneShotGreenlightGranted,
    });
    const effectiveTopMode: WorkflowTopMode = oneShotGreenlightGranted
      ? "execute"
      : resolveEffectiveWorkflowTopMode(group, {
          workflowTopMode:
            isExplicitNonDiscuss && body.workflowTopMode === "discuss" ? undefined : body.workflowTopMode,
          discussion: effectiveDiscussion,
          workflowMode: body.workflowMode,
          designFirst: explicitDesignFirst,
          rhythm: body.rhythmId !== undefined ? (activeRhythm ?? null) : undefined,
          permissionMode: explicitPermissionMode,
        });
    const isReadOnlyDiscussion = turnPolicy.collaborationMode === "discuss";
    const turnReadOnly: boolean = turnPolicy.readOnly;
    const turnAutoApprove: boolean | undefined = turnPolicy.autoApproveOverride;
    const isWorkflowNone = effectiveTopMode === "none";
    const suggestedSingleTurnUpgrade: "execute" | undefined =
      isReadOnlyDiscussion && turnPolicy.actionableBuildIntent ? "execute" : undefined;

    const effectiveLoopEnabled =
      !isReadOnlyDiscussion &&
      Boolean(body.loopEnabled !== undefined ? body.loopEnabled : (group?.loopEnabled ?? thread.loopEnabled));
    const effectiveLoopMaxRounds =
      body.loopMaxRounds !== undefined
        ? body.loopMaxRounds
        : (group?.loopMaxRounds !== undefined ? group.loopMaxRounds : thread.loopMaxRounds);

    const slashInv = parseSlashCommandInvocation(snap, threadId, body.text);
    const explicitMentionedBots = findExplicitMentionedBots(snap, threadId, body.text);
    const explicitMentionedBot = slashInv?.bot ?? explicitMentionedBots[0] ?? findExplicitMentionedBot(snap, threadId, body.text);
    const repliedMsg = body.replyToId
      ? (snap.messagesByThread[threadId] ?? []).find((m) => m.id === body.replyToId)
      : undefined;
    const repliedToBot = Boolean(repliedMsg?.role === "bot" && repliedMsg.senderBotId);

    const effectiveRouting: GroupRecipientRouting | undefined =
      body.recipientRouting ?? group?.recipientRouting;
    const isModelPinned = Boolean(effectiveRouting && effectiveRouting.startsWith("model:"));
    const isMentionOnly = effectiveRouting === "mention_only";

    const effectiveWorkflowMode = body.workflowMode ?? group?.workflowMode ?? "chat";
    const activeWorkflow =
      !isReadOnlyDiscussion &&
      !isMentionOnly &&
      thread.kind === "group" &&
      group &&
      effectiveWorkflowMode === "orchestrated" &&
      group.activeWorkflowId &&
      !isModelPinned
        ? (snap.workflows ?? []).find((w) => w.id === group.activeWorkflowId && w.steps.length > 0)
        : undefined;
    const workflowFirstBot = activeWorkflow
      ? snap.bots.find((b) => b.id === activeWorkflow.steps[0]!.botId) ?? null
      : null;

    const kernelInitiatorId = senderUserId === snap.me.id ? LOCAL_USER_ID : senderUserId;
    const kernelPolicyMode: string | null =
      explicitPermissionMode === "full_auto"
        ? "full_auto"
        : explicitPermissionMode === "discuss"
          ? "read_only"
          : explicitPermissionMode === "approval" ||
              explicitPermissionMode === "review_each" ||
              explicitPermissionMode === "default"
            ? "confirm_plan"
            : isReadOnlyDiscussion
              ? "read_only"
              : activeRhythm?.approvalMode === "on" ||
                  activeRhythm?.requirePlanApproval ||
                  activeRhythm?.execution === "confirm_first" ||
                  activeWorkflow?.requirePlanApproval ||
                  activeWorkflow?.steps[0]?.requireApproval ||
                  group?.requirePlanApproval === true ||
                  group?.approvalPolicy === "strict"
                ? "confirm_plan"
                : null;
    const kernelTurnPolicy: KernelTurnPolicy = resolveKernelTurnPolicy({
      mode: kernelPolicyMode,
      kind: "chat",
      initiatorId: kernelInitiatorId,
      initiatorIsBot: false,
      parentTurnId: null,
      limits: null,
    });
    const kernelAllowsPlanApproval = kernelRequiresPlanApproval(kernelTurnPolicy);
    const effectiveRhythm: CoreWorkflowRhythm | undefined =
      activeRhythm && !kernelAllowsPlanApproval
        ? {
            ...activeRhythm,
            ...(activeRhythm.approvalMode === "on" || activeRhythm.requirePlanApproval
              ? { approvalMode: "off", requirePlanApproval: false }
              : { requirePlanApproval: false }),
            ...(activeRhythm.execution === "confirm_first" ? { execution: "direct" } : {}),
          }
        : activeRhythm;

    // Check for active mid-flight Live Task Card in this thread
    const activeLiveTaskLine = findActiveLiveTaskCardForThread(snap, threadId);
    const activeTaskCardBotId =
      activeLiveTaskLine?.liveTaskCard?.leadBotId || activeLiveTaskLine?.leadBotId || null;
    const isReplyingToActiveTaskLine = Boolean(
      activeLiveTaskLine &&
        body.replyToId &&
        (body.replyToId === activeLiveTaskLine.cardMessageId ||
          repliedMsg?.liveTaskCard?.taskLineId === activeLiveTaskLine.id ||
          (repliedMsg as (Message & { taskLineId?: string }) | undefined)?.taskLineId === activeLiveTaskLine.id),
    );
    const isExplicitlyMentioningTaskBot = Boolean(
      activeLiveTaskLine &&
        activeTaskCardBotId &&
        explicitMentionedBot?.id === activeTaskCardBotId,
    );
    const isExplicitSteerFlag = Boolean(
      activeLiveTaskLine &&
        typeof body.steerTaskLineId === "string" &&
        body.steerTaskLineId.trim() === activeLiveTaskLine.id,
    );
    const shouldSteerActiveLiveTaskLine = Boolean(
      activeLiveTaskLine &&
        body.text.trim() &&
        (isReplyingToActiveTaskLine || isExplicitlyMentioningTaskBot || isExplicitSteerFlag),
    );
    let midFlightSteeringPrefix = "";
    if (shouldSteerActiveLiveTaskLine && activeLiveTaskLine) {
      recordMidFlightSteeringNote(snap, activeLiveTaskLine.id, body.text);
      midFlightSteeringPrefix = [
        buildActiveLiveTaskCardSummary(activeLiveTaskLine),
        "[用户中途补充指令 / Mid-flight Steering]",
        "当前已有正在执行的任务卡，用户中途发送了新指示。请结合活跃任务卡状态响应用户：如需新增或调整子任务可直接调用 `spawn_workers`，或简短确认方向调整。",
      ].join("\n");
    }

    // Resolve responding bot via unified priority state machine BEFORE pushing userMsg
    // so replyToId lookup sees clean prior history
    const contextualCapsuleBotId =
      !isModelPinned &&
      !isMentionOnly &&
      !body.targetBotId &&
      !explicitMentionedBot &&
      !repliedToBot &&
      body.contextCapsule &&
      group?.defaultResponder?.kind === "bot"
        ? group.defaultResponder.botId
        : undefined;
    const pickedBot = pickRespondingBot(snap, threadId, body.text, {
      explicitBotId:
        body.targetBotId ??
        (thread.kind !== "friend_dm" &&
        !isModelPinned &&
        !isMentionOnly &&
        !explicitMentionedBot &&
        !repliedToBot &&
        shouldSteerActiveLiveTaskLine &&
        activeLiveTaskLine?.liveTaskCard?.leadBotId
          ? activeLiveTaskLine.liveTaskCard.leadBotId
          : contextualCapsuleBotId),
      replyToId: body.replyToId,
      recipientRouting: effectiveRouting,
      workflowFirstBotId: workflowFirstBot?.id ?? null,
    });
    const bot =
      pickedBot?.isRemoteFriendBot === true && explicitMentionedBots.length > 1
        ? (explicitMentionedBots.find((b) => b.isRemoteFriendBot !== true) ?? pickedBot)
        : pickedBot;

    const safeAttachments = Array.isArray(body.attachments) ? body.attachments : undefined;
    thread.hidden = false;
    thread.lastMessagePreview = body.text || (safeAttachments?.length ? `[附件] ${safeAttachments[0]!.name}` : "");
    thread.lastMessageAt = now;
    // Auto-name native raw sessions from the first user message (just like ChatGPT / Claude / Antigravity)
    if (
      thread.nativeRawSession === true &&
      (thread.title === "新对话" || thread.title.startsWith("原生会话"))
    ) {
      const cleanedTitle = (body.text || (safeAttachments?.length ? safeAttachments[0]!.name : ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 24);
      if (cleanedTitle) {
        thread.title = cleanedTitle;
        const matchedNativeBot =
          snap.bots.find((b) => b.id === thread.targetId || b.dmThreadId === thread.id);
        if (matchedNativeBot) {
          matchedNativeBot.name = cleanedTitle;
        }
      }
    }

    const existingMsgs = snap.messagesByThread[threadId] ?? [];
    const safeClientMsgId =
      normalizedClientMsgId &&
      /^msg_[a-zA-Z0-9_-]{6,32}$/.test(normalizedClientMsgId) &&
      !existingMsgs.some((m) => m.id === normalizedClientMsgId)
        ? normalizedClientMsgId
        : null;
    const contextCapsules = sanitizeEditorCapsules(body.contextCapsules);
    const userMsg: Message & { clientMsgId?: string } = {
      id: safeClientMsgId ?? makeId("msg"), threadId, role: "user", senderUserId, senderName,
      kind: body.kind === "skill_share" && body.skillShare ? "skill_share" : "text",
      text: body.text, replyToId: body.replyToId ?? null,
      ...(normalizedClientMsgId ? { clientMsgId: normalizedClientMsgId } : {}),
      ...(safeAttachments?.length ? { attachments: safeAttachments } : {}),
      contextCapsule: body.contextCapsule ?? null,
      ...(contextCapsules ? { contextCapsules } : {}),
      skillShare: body.skillShare ?? null,
      createdAt: now,
    };
    (snap.messagesByThread[threadId] ??= []).push(userMsg);
    helpers.emitMessage(userMsg);

    // Natural-language greenlight for pending proposed workflow cards (e.g. "开工" / "做吧" / "批准执行" / "按这个做")
    if (isNaturalWorkflowGreenlight(body.text)) {
      const pendingProposedTl = (snap.taskLines ?? []).find(
        (tl) => tl.threadId === threadId && tl.liveTaskCard?.phase === "proposed",
      );
      if (pendingProposedTl) {
        return {
          response: { ok: true, message: userMsg, botMessages: [] as Message[], thread, reviewDiff: null },
          deferredAiList: [],
          deferredProposedStartTaskLineId: pendingProposedTl.id,
        };
      }
    }

    const matchedSlash = slashInv && bot && slashInv.bot?.id === bot.id ? slashInv.matchedCommand : null;
    let effectivePrompt = matchedSlash && slashInv ? slashInv.expandedPrompt : body.text;
    if (midFlightSteeringPrefix) {
      effectivePrompt = `${midFlightSteeringPrefix}\n\n[用户新消息]\n${effectivePrompt}`;
    }
    // Track 9 · capsules are authorized per executing bot inside startThreadAiRun (authorizeCapsulesForRun).
    const botMessages: Message[] = [];
    let createdReview: ReviewDiffItem | null = null;
    if (!bot) return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null }, deferredAiList: [] };

    // Never execute remote friend bots locally — let the P2P push deliver the @mention
    // to the bot's owner Mac, which executes the bot and syncs the reply back.
    if (bot.isRemoteFriendBot === true) {
      return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null }, deferredAiList: [] };
    }

    const isPrimaryAssistant = Boolean(snap.me.assistantBotId && bot.id === snap.me.assistantBotId);
    const isRealMembersOnlyTarget = isRealMembersOnlyAssistantBot(snap, bot);
    const busyElsewhere = !isPrimaryAssistant && Boolean(bot.busy && bot.activeThreadId && bot.activeThreadId !== threadId);
    const isGroup = thread.kind === "group";
    const project = thread.projectId ? snap.projects.find((p) => p.id === thread.projectId) : undefined;
    const botPerm = checkBotCallPermission({
      bot,
      callerUserId: senderUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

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
          callerUserId: senderUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      botMessages.push(cardRes.message);
      return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null, actionCard: cardRes.card }, deferredAiList: [] };
    }

    if (busyElsewhere) {
      const canRunFrontDesk = process.env.THREE_PACE_TEST_MODE !== "1" || Boolean(execOpts?.customRunner);
      if (canRunFrontDesk) {
        const frontWorkflowSnapshot = resolveTurnWorkflowSnapshot(snap, threadId, {
          workflowTopMode: effectiveTopMode,
          discussion: effectiveDiscussion,
          workflowMode: body.workflowMode,
          designFirst: explicitDesignFirst,
          rhythm: isWorkflowNone ? null : effectiveRhythm,
          workflow: isWorkflowNone ? undefined : activeWorkflow,
          domain: detectPromptScoreboardDomain(body.text),
          permissionMode: explicitPermissionMode,
        });
        return {
          response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null },
          deferredAiList: [],
          deferredFrontReply: {
            bot: structuredClone(bot),
            userMsg,
            effectivePrompt,
            isGroup,
            workflowSnapshot: frontWorkflowSnapshot,
            steeringQueuedForWorker: false,
          },
        };
      }
      const noticeMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "system",
        kind: "text",
        text: `「${bot.name}」当前正在其他会话忙碌中，请稍后再试`,
        createdAt: Date.now(),
      };
      (snap.messagesByThread[threadId] ??= []).push(noticeMsg);
      helpers.emitMessage(noticeMsg);
      return {
        response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null },
        deferredAiList: [],
      };
    }

    const capsuleDoc = body.contextCapsule ? snap.docs.find((d) => d.id === body.contextCapsule?.targetId) : undefined;

    if (!isReadOnlyDiscussion && (body.text.includes("居中") || body.text.toLowerCase().includes("center")) && capsuleDoc?.kind === "sheet") {
      const docProj = capsuleDoc.projectId ? snap.projects.find((p) => p.id === capsuleDoc.projectId) : project;
      if (docProj) {
        const pp = checkProjectContentPolicy({ project: docProj, actorUserId: senderUserId, bot, action: "sheet_write" });
        if (!pp.allowed) {
          const cardRes = createActionCardAndNeedsYou(snap, helpers, {
            threadId,
            bot,
            kind: "permission_confirm",
            surface: "file_share",
            targetName: capsuleDoc.title,
            actionSummary: pp.reason,
            pendingOp: {
              kind: "project_policy_override",
              docId: capsuleDoc.id,
              projectId: docProj.id,
              botId: bot.id,
              callerUserId: senderUserId,
              blockedCode: "PROJECT_CONTENT_POLICY",
              blockedProjectAction: "sheet_write",
              resumeSheetCenter: true,
              selectionLabel: body.contextCapsule?.selectionLabel,
              summary: pp.reason,
            },
          });
          botMessages.push(cardRes.message);
          return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null, actionCard: cardRes.card }, deferredAiList: [] };
        }
      }
      const fa = checkFileAccess({ doc: capsuleDoc, userId: senderUserId, userProjectIds: getUserProjectIds(snap, senderUserId), requiredAccess: "write" });
      if (!fa.allowed) {
        const cardRes = createActionCardAndNeedsYou(snap, helpers, {
          threadId,
          bot,
          kind: "permission_confirm",
          surface: "file_share",
          targetName: capsuleDoc.title,
          actionSummary: fa.reason,
          pendingOp: {
            kind: "file_share_grant",
            docId: capsuleDoc.id,
            targetKind: "friend",
            targetId: senderUserId,
            callerUserId: senderUserId,
            projectId: capsuleDoc.projectId ?? thread.projectId ?? null,
            botId: bot.id,
            blockedCode: "FILE_ACCESS_REQUIRED",
            requiredAccess: "write",
            access: "write",
            resumeSheetCenter: true,
            selectionLabel: body.contextCapsule?.selectionLabel,
            summary: fa.reason,
          },
        });
        botMessages.push(cardRes.message);
        return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null, actionCard: cardRes.card }, deferredAiList: [] };
      }

      createdReview = applySheetCenterAndOps(snap, helpers, {
        doc: capsuleDoc, bot, threadId, align: "center",
        summary: `根据对话指令将《${capsuleDoc.title}》全部单元格居中对齐`,
      });
      const replyText = `已将《${capsuleDoc.title}》${body.contextCapsule?.selectionLabel ? `（含选区 ${body.contextCapsule.selectionLabel}）` : ""}所有单元格调整为居中对齐，并已在右侧生成可随时回滚的 Review Diff。`;
      const replyMsg: Message = { id: makeId("msg"), threadId, role: "bot", senderBotId: bot.id, senderName: bot.name, kind: "text", text: replyText, reviewDiffIds: [createdReview.id], contextCapsule: body.contextCapsule, createdAt: Date.now() };
      (snap.messagesByThread[threadId] ??= []).push(replyMsg);
      thread.lastMessagePreview = replyText;
      thread.lastMessageAt = replyMsg.createdAt;
      helpers.emitMessage(replyMsg);
      botMessages.push(replyMsg);
      consumeOneShotGreenlight();
      return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: createdReview }, deferredAiList: [] };
    }

    let createdTaskLine: TaskLineItem | null = null;
    if (activeWorkflow && !isRealMembersOnlyTarget) {
      const firstStep = activeWorkflow.steps[0]!;
      const firstStepNeedsApproval = Boolean(firstStep.requireApproval && kernelAllowsPlanApproval);
      createdTaskLine = {
        id: makeId("tl"),
        threadId,
        title: `${activeWorkflow.name} · ${body.text.slice(0, 32)}`,
        status: firstStepNeedsApproval ? "waiting_user" : "running",
        leadBotId: bot.id,
        steps: activeWorkflow.steps.map((st, idx) => {
          const stBot = snap.bots.find((b) => b.id === st.botId);
          return {
            id: st.id || makeId("st"),
            title: st.title,
            status: idx === 0 ? (firstStepNeedsApproval ? "blocked" : "running") : "pending",
            assigneeName: stBot?.name ?? st.botId,
          };
        }),
        subagents: [],
        updatedAt: now,
      };
      snap.taskLines.unshift(createdTaskLine);

      const stepLines = activeWorkflow.steps
        .map((st, idx) => {
          const stBotName = snap.bots.find((b) => b.id === st.botId)?.name ?? st.botId;
          return `${idx + 1}. [${stBotName}] ${st.title}${st.instruction ? `：${st.instruction}` : ""}${st.requireApproval && kernelAllowsPlanApproval ? "（需人工审批）" : ""}`;
        })
        .join("\n");

      if (firstStepNeedsApproval) {
        const cardRes = createActionCardAndNeedsYou(snap, helpers, {
          threadId,
          bot,
          kind: "execution_plan",
          surface: "file_share",
          targetName: `${activeWorkflow.name} · 第 1 步「${firstStep.title}」`,
          actionSummary: firstStep.instruction || `请确认后由 ${bot.name} 启动「${activeWorkflow.name}」`,
          approvalScope: "business",
          requesterUserId: body.senderUserId ?? snap.me.id,
          requesterName: body.senderName ?? undefined,
          pendingOp: {
            kind: "execution_plan_resume",
            botId: bot.id,
            legacyWorkflowId: activeWorkflow.id,
            legacyWorkflowStepIndex: 0,
            parentTaskLineId: createdTaskLine.id,
            taskStepId: createdTaskLine.steps[0]?.id ?? null,
            handoffDepth: 0,
            senderUserId: body.senderUserId ?? snap.me.id,
            summary: firstStep.instruction || `启动工作流「${activeWorkflow.name}」第 1 步`,
          },
        });
        cardRes.card.planSteps = activeWorkflow.steps.map((st) => st.title);
        botMessages.push(cardRes.message);
        return {
          response: {
            ok: true,
            message: userMsg,
            botMessages,
            thread,
            reviewDiff: null,
            actionCard: cardRes.card,
            taskLine: createdTaskLine,
          },
          deferredAiList: [],
        };
      }

      const secondStep = activeWorkflow.steps[1];
      const nextBotName = secondStep
        ? (snap.bots.find((b) => b.id === secondStep.botId)?.name ?? secondStep.botId)
        : null;
      const handoffNote = secondStep
        ? `请在完成第 1 步（${firstStep.title}）后输出结构化交接结论给 @${nextBotName} 执行第 2 步（${secondStep.title}）。`
        : "你是该工作流的最终执行步骤，请输出完整结论。";
      effectivePrompt = `[Orchestrated Workflow: ${activeWorkflow.name}]\n${stepLines}\n\n当前步骤指令（第 1 步 · ${firstStep.title}）：${firstStep.instruction}\n${handoffNote}\n\n[用户请求]\n${effectivePrompt}`;
    }

    const invokedSkillsResult = extractInvokedSkills(snap, body.text);
    const invokedSkills = invokedSkillsResult.skills;
    if (invokedSkills.length > 0) {
      recordSkillUsage(store, invokedSkills.map((s) => s.id));
    }

    // Capture per-turn workflow snapshot at message dispatch time so later room mode switches never corrupt in-flight turns.
    // When target is a personal assistant with dispatchScope === "real_members_only", bypass server-side task_card /
    // orchestrator / workflow-net spawning so it runs directly as a lightweight read-only coordination turn.
    const baseTurnWorkflowSnapshot: TurnWorkflowSnapshot = resolveTurnWorkflowSnapshot(snap, threadId, {
      workflowTopMode: isRealMembersOnlyTarget ? "none" : effectiveTopMode,
      discussion: isRealMembersOnlyTarget ? null : effectiveDiscussion,
      workflowMode: isRealMembersOnlyTarget ? "chat" : body.workflowMode,
      designFirst: isRealMembersOnlyTarget ? undefined : explicitDesignFirst,
      rhythm: isWorkflowNone || isRealMembersOnlyTarget ? null : effectiveRhythm,
      workflow: isWorkflowNone || isRealMembersOnlyTarget ? undefined : activeWorkflow,
      domain: detectPromptScoreboardDomain(body.text),
      permissionMode: explicitPermissionMode,
    });
    const turnWorkflowSnapshot: TurnWorkflowSnapshot = isRealMembersOnlyTarget
      ? {
          ...baseTurnWorkflowSnapshot,
          mode: "solo",
          specSplit: "off",
          approvalMode: "off",
          workflowTopMode: "none",
        }
      : baseTurnWorkflowSnapshot;

    const isWorkflowOrchestrated =
      !isReadOnlyDiscussion &&
      !isWorkflowNone &&
      !isRealMembersOnlyTarget &&
      isWorkflowOrchestratedTurn(turnWorkflowSnapshot);
    const isDispatchMode =
      !isReadOnlyDiscussion &&
      !isWorkflowNone &&
      !isRealMembersOnlyTarget &&
      (activeRhythm?.workMode === "dispatch" ||
        activeRhythm?.workMode === "parallel" ||
        activeRhythm?.workMode === "self_claim" ||
        activeRhythm?.workMode === "blind");
    const dispatchStrategy: CoreWorkflowRhythm["dispatchStrategy"] =
      activeRhythm?.workMode === "blind"
        ? "arena"
        : activeRhythm?.workMode === "self_claim"
          ? "pool"
          : activeRhythm?.workMode === "parallel"
            ? "parallel"
            : (activeRhythm?.dispatchStrategy ?? "auto");
    const isArenaDispatch = !isWorkflowOrchestrated && !isModelPinned && isDispatchMode && dispatchStrategy === "arena";
    const isLeadDispatchMode = !isWorkflowOrchestrated && !isModelPinned && isDispatchMode && !isArenaDispatch;
    const isNarrowSoloDocEdit = Boolean(
      body.contextCapsule &&
        body.text.trim().length <= 48 &&
        /(改一下|改个错别字|错别字|改一句|居中|润色这句|typo)/i.test(body.text),
    );

    const promptPrefixes: string[] = [];
    if (isReadOnlyDiscussion && !isRealMembersOnlyTarget) {
      promptPrefixes.push(buildTurnPolicyDirective(turnPolicy));
    } else if (!isWorkflowNone && !isRealMembersOnlyTarget && effectiveRhythm) {
      promptPrefixes.push(buildCoreRhythmDirective(effectiveRhythm, explicitDesignFirst, kernelTurnPolicy));
      if (isLeadDispatchMode && isGroup && group && group.memberBotIds.length >= 2 && !isNarrowSoloDocEdit) {
        const peerBots = snap.bots.filter(
          (b) => group.memberBotIds.includes(b.id) && b.id !== bot.id,
        );
        if (peerBots.length > 0) {
          promptPrefixes.push(
            [
              "[可派单群成员与并行委派指令]",
              `当前群内可协作的成员：${peerBots.map((p) => `@${p.name}（${p.title}）`).join("、")}`,
              "如果当前任务可以拆分为适合不同成员的分工子任务，请务必在回复中逐行明确委派，格式为：",
              "@BotName 任务说明",
              "系统会自动解析这些「@成员名 任务说明」行并并发唤醒对应成员并行执行。",
            ].join("\n"),
          );
        }
      }
    }
    if (!isWorkflowNone && !isRealMembersOnlyTarget) {
      const thinkingDiscipline = buildThinkingDisciplineDirective(snap, threadId, turnWorkflowSnapshot);
      if (thinkingDiscipline) {
        promptPrefixes.push(thinkingDiscipline);
      }
    }
    if (promptPrefixes.length > 0) {
      effectivePrompt = `${promptPrefixes.join("\n\n")}\n\n[用户消息]\n${effectivePrompt}`;
    }

    // Strict single-lead guard: when a group message has NO explicit `@bot` mentions,
    // dispatch to strictly at most ONE lead bot (chosen by `pickRespondingBot`) — never pile-on 2-3 bots.
    // When explicit `@bot1 @bot2` mentions ARE present, keep multi-bot dispatch working normally.
    const respondingBots: Bot[] = [bot];
    if (
      isGroup &&
      group &&
      !body.targetBotId &&
      explicitMentionedBots.length > 1
    ) {
      const seenIds = new Set<string>([bot.id]);
      for (const mentioned of explicitMentionedBots) {
        if (seenIds.has(mentioned.id)) continue;
        if (mentioned.isRemoteFriendBot === true) continue;
        const isBusyElsewhere =
          mentioned.id !== snap.me.assistantBotId &&
          Boolean(mentioned.busy && mentioned.activeThreadId && mentioned.activeThreadId !== threadId);
        if (isBusyElsewhere) continue;
        const peerPerm = checkBotCallPermission({
          bot: mentioned,
          callerUserId: senderUserId,
          projectId: thread.projectId,
          surface: "chat",
          isMultiPersonGroup: isGroup,
          shieldPrivateMem: settings.security.shieldPrivateMem,
        });
        if (peerPerm.allowed) {
          seenIds.add(mentioned.id);
          respondingBots.push(mentioned);
        }
      }
    }

    const useRealAsyncRun = process.env.THREE_PACE_TEST_MODE !== "1" || Boolean(execOpts?.customRunner);

    if (isArenaDispatch && respondingBots.length >= 2 && !createdTaskLine) {
      createdTaskLine = {
        id: makeId("tl"),
        threadId,
        title: `盲选对比 · ${body.text.replace(/\s+/g, " ").trim().slice(0, 32)}`,
        status: useRealAsyncRun ? "running" : "done",
        leadBotId: bot.id,
        steps: respondingBots.map((rb) => ({
          id: makeId("st"),
          title: `${rb.name} 独立作答`,
          status: useRealAsyncRun ? "pending" : "done",
          assigneeName: rb.name,
        })),
        subagents: respondingBots.slice(1).map((rb) => ({
          id: makeId("sub"),
          role: rb.title || rb.name,
          botId: rb.id,
          status: useRealAsyncRun ? "running" : "done",
          summary: `盲选独立候选 · ${rb.name}`,
          startedAt: now,
        })),
        progressPct: useRealAsyncRun ? 0 : 100,
        createdAt: now,
        completedAt: useRealAsyncRun ? null : now,
        source: "live",
        updatedAt: now,
      };
      snap.taskLines.unshift(createdTaskLine);
    }

    if (
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !execOpts?.customRunner &&
      !isReadOnlyDiscussion &&
      !isRealMembersOnlyTarget &&
      !bot.isRemoteFriendBot &&
      !activeWorkflow &&
      !createdTaskLine
    ) {
      const nlWorkflowSpec = detectExplicitWorkflowDirective(body.text);
      const hasActiveWfRun = nlWorkflowSpec
        ? listWorkflowNetRuns(store, { threadId }).some(
            (r) => r.status === "running" || r.status === "waiting_gate",
          )
        : false;
      if (nlWorkflowSpec && !hasActiveWfRun) {
        consumeOneShotGreenlight();
        return {
          response: {
            ok: true,
            message: userMsg,
            botMessages,
            thread,
            reviewDiff: null,
            ...(suggestedSingleTurnUpgrade ? { suggestedSingleTurnUpgrade } : {}),
          },
          deferredAiList: [],
          deferredEphemeralWorkflow: {
            spec: nlWorkflowSpec,
            threadId,
            projectId: thread.projectId ?? null,
            triggerInput: body.text,
            requesterUserId: senderUserId,
            requesterName: senderName,
          },
        };
      }
    }

    if (useRealAsyncRun) {
      // Compute per-bot readOnly BEFORE consuming scoped greenlight so Bot A's unlock never leaks to Bot B.
      const perBotReadOnly = new Map<string, boolean>();
      for (const rb of respondingBots) {
        const rbPolicy = resolveTurnPolicy({
          userText: body.text,
          permissionMode: explicitPermissionMode,
          workflowTopMode:
            isExplicitNonDiscuss && body.workflowTopMode === "discuss" ? undefined : body.workflowTopMode,
          groupWorkflowTopMode: group?.workflowTopMode ?? null,
          discussion: effectiveDiscussion,
          groupDiscussion: (group?.discussionState as ScopedDiscussionChannelState | null) ?? null,
          ephemeral: Boolean(thread.ephemeral),
          threadReadOnly: Boolean(thread.readOnly),
          botId: rb.id,
          oneShotGreenlightGranted:
            explicitPermissionMode !== "discuss" &&
            isDiscussionApprovalMode &&
            (explicitGreenlightPhrase || isBotGreenlightUnlocked(effectiveDiscussion, rb.id)),
          realMembersOnly: isRealMembersOnlyAssistantBot(snap, rb),
        });
        perBotReadOnly.set(rb.id, rbPolicy.readOnly);
      }
      // Synchronously consume one-shot greenlight before releasing store.mutate so a concurrent
      // second message sent while this turn is running cannot also escape read-only mode.
      consumeOneShotGreenlight(respondingBots.map((rb) => rb.id));
      const initialVisitedIds = respondingBots.map((rb) => rb.id);
      return {
        response: {
          ok: true,
          message: userMsg,
          botMessages,
          thread,
          reviewDiff: null,
          ...(createdTaskLine ? { taskLine: createdTaskLine } : {}),
          ...(suggestedSingleTurnUpgrade ? { suggestedSingleTurnUpgrade } : {}),
        },
        deferredAiList: respondingBots.map((rb, idx) => {
          const skillPrefix = buildInvokedSkillsPromptPrefix(invokedSkills, rb);
          const promptForBot = skillPrefix ? `${skillPrefix}\n\n${effectivePrompt}` : effectivePrompt;
          const assignedStepId =
            createdTaskLine && isArenaDispatch
              ? (createdTaskLine.steps[idx]?.id ?? null)
              : createdTaskLine && idx === 0
                ? (createdTaskLine.steps[0]?.id ?? null)
                : null;
          const rbIsRealMembersOnly = isRealMembersOnlyAssistantBot(snap, rb);
          const rbReadOnly = rbIsRealMembersOnly ? true : (perBotReadOnly.get(rb.id) ?? turnReadOnly);
          return {
            bot: structuredClone(rb),
            userMsg,
            effectivePrompt: promptForBot,
            isGroup,
            allowConcurrentInThread:
              respondingBots.length > 1 ||
              isGroup ||
              rb.id === snap.me.assistantBotId ||
              (typeof rb.maxConcurrency === "number" ? rb.maxConcurrency > 1 : true),
            taskLineId: rbIsRealMembersOnly ? null : (createdTaskLine?.id ?? null),
            taskStepId: rbIsRealMembersOnly ? null : assignedStepId,
            trackTaskLine: rbIsRealMembersOnly ? false : undefined,
            senderUserId,
            isDispatchMode: rbIsRealMembersOnly ? false : isDispatchMode,
            isWorkflowOrchestrated: rbIsRealMembersOnly ? false : isWorkflowOrchestrated,
            legacyWorkflowId: rbIsRealMembersOnly ? null : (activeWorkflow?.id ?? null),
            legacyWorkflowStepIndex: rbIsRealMembersOnly ? undefined : (activeWorkflow ? 0 : undefined),
            dispatchStrategy,
            leadBotId: bot.id,
            initialVisitedIds,
            workflowSnapshot: turnWorkflowSnapshot,
            readOnly: rbReadOnly,
            permissionMode: explicitPermissionMode,
            autoApprove: rbIsRealMembersOnly ? false : turnAutoApprove,
            needsStartApproval: !rbIsRealMembersOnly && rbReadOnly ? true : undefined,
            triggeredByUserId: !rbIsRealMembersOnly && rbReadOnly ? senderUserId : undefined,
            relockGreenlightAfterTurn: false,
            loopEnabled: !rbIsRealMembersOnly && effectiveLoopEnabled && idx === 0,
            loopMaxRounds: effectiveLoopMaxRounds,
          };
        }),
      };
    }

    // Synchronous test-mode delivery: auto re-lock oneShotWriteUnlocked after delivery while keeping enabled=true
    consumeOneShotGreenlight(respondingBots.map((rb) => rb.id));

    const projHint = project ? `（遵循《${project.name}》共享规范）` : "";
    const capsuleHint = capsuleDoc ? `已读取关联资产《${capsuleDoc.title}》。` : "";
    const privHint = !isGroup && botPerm.effectiveMemory?.ownerPrivate ? "（私聊上下文已就绪）" : "";
    const cmdHint = matchedSlash ? `已触发指令 /${matchedSlash.command}（${effectivePrompt.slice(0, 80)}）。` : "";
    const skillHint =
      invokedSkills.length > 0
        ? `已调用技能 ${invokedSkills.map((s) => `/${s.slug}（${s.name}）`).join("、")}。`
        : "";
    const wfHint = activeWorkflow
      ? `已按编排工作流《${activeWorkflow.name}》启动第 1 步「${activeWorkflow.steps[0]!.title}」。`
      : "";
    const rhythmHint = !isReadOnlyDiscussion && activeRhythm ? `【工作流节奏：${activeRhythm.name}】` : "";
    const discHint =
      isReadOnlyDiscussion && effectiveDiscussion
        ? `【只读讨论模式 · ${effectiveDiscussion.style}】本轮暂不修改文件、文档或后台数据（保留底层真实读写能力），仅输出独立分析观点：`
        : "";

    for (let idx = 0; idx < respondingBots.length; idx++) {
      const rBot = respondingBots[idx]!;
      const replyText = isReadOnlyDiscussion
        ? `${rBot.name} ${projHint}${discHint}${capsuleHint}基于当前上下文给出只读分析结论（不执行任何写入或文件变更）。`
        : `${rBot.name} 收到${projHint}：${rhythmHint}${wfHint}${cmdHint}${skillHint}${capsuleHint}${privHint}我已结合当前上下文完成核对，如需修改表格对齐或写入后台可随时直接指示。`;
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: rBot.id,
        senderName: rBot.name,
        kind: "text",
        text: replyText,
        replyToId: userMsg.id,
        contextCapsule: body.contextCapsule ?? null,
        ...(isReadOnlyDiscussion ? { needsStartApproval: true, triggeredByUserId: senderUserId } : {}),
        createdAt: Date.now() + idx,
      };
      (snap.messagesByThread[threadId] ??= []).push(replyMsg);
      if (createdTaskLine && !createdTaskLine.cardMessageId) {
        createdTaskLine.cardMessageId = replyMsg.id;
      }
      thread.lastMessagePreview = replyText;
      thread.lastMessageAt = replyMsg.createdAt;
      helpers.emitMessage(replyMsg);
      botMessages.push(replyMsg);
    }

    return {
      response: {
        ok: true,
        message: userMsg,
        botMessages,
        thread,
        reviewDiff: null,
        ...(createdTaskLine ? { taskLine: createdTaskLine } : {}),
        ...(suggestedSingleTurnUpgrade ? { suggestedSingleTurnUpgrade } : {}),
      },
      deferredAiList: [],
    };
  });

  try {
    notifyAssistantChatActivity(store, threadId, "user");
  } catch {
    // Non-fatal quiet-review activity notification
  }

  if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if ("actionCard" in tx.response && tx.response.actionCard) {
    const snapNow = store.getSnapshot();
    if (isLocalUserEligibleApprover(snapNow, tx.response.actionCard.eligibleApproverIds)) {
      void notifyPairedMobiles({ kind: "approval", threadId }, { baseDir: store.dataDir }).catch(() => {});
    }
  } else if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    const snapNow = store.getSnapshot();
    const lastBotMsg = tx.response.botMessages[tx.response.botMessages.length - 1];
    const pushThread = snapNow.threads.find((t) => t.id === threadId);
    if (lastBotMsg?.kind === "task_card" || lastBotMsg?.liveTaskCard) {
      const cardPush = formatTaskCardPushNotification(lastBotMsg, {
        isGroup: pushThread?.kind === "group",
        threadTitle: pushThread?.title,
      });
      if (cardPush && !shouldSkipMutedGroupNotification(snapNow, threadId, cardPush.body, cardPush.kind)) {
        void notifyPairedMobiles(
          { kind: cardPush.kind, threadId, title: cardPush.title, body: cardPush.body },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    } else {
      const lastText = lastBotMsg?.text;
      const pushKind = classifyMessagePushKind(lastText, snapNow.me.name);
      if (!shouldSkipMutedGroupNotification(snapNow, threadId, lastText, pushKind)) {
        const senderLabel = lastBotMsg?.senderName?.trim() || pushThread?.title || "3pace";
        const cleanPreview = (lastText ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || "收到一条新消息";
        const pushTitle = pushThread?.kind === "group" && pushThread.title ? pushThread.title : senderLabel;
        const pushBody = pushThread?.kind === "group" ? `${senderLabel}：${cleanPreview}` : cleanPreview;
        void notifyPairedMobiles(
          { kind: pushKind, threadId, title: pushTitle, body: pushBody },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    }
  }

  if ("deferredProposedStartTaskLineId" in tx && tx.deferredProposedStartTaskLineId) {
    startProposedWorkflow(store, tx.deferredProposedStartTaskLineId);
    return tx.response;
  }

  if ("deferredEphemeralWorkflow" in tx && tx.deferredEphemeralWorkflow) {
    const wfJob = tx.deferredEphemeralWorkflow;
    const snapNow = store.getSnapshot();
    const ws = resolveThreadExecutionWorkspace(snapNow, wfJob.threadId);
    const executor = buildRealWorkflowAgentExecutorForStore(store, false);
    void startEphemeralWorkflowNetRun(
      store,
      {
        name: wfJob.spec.name,
        description: wfJob.spec.description,
        nodes: wfJob.spec.nodes,
        edges: wfJob.spec.edges,
        threadId: wfJob.threadId,
        projectId: wfJob.projectId,
        createdBy: "user",
      },
      {
        threadId: wfJob.threadId,
        requesterUserId: wfJob.requesterUserId,
        requesterName: wfJob.requesterName,
        triggerInput: wfJob.triggerInput,
        dryRun: false,
        async: true,
        ...(ws.cwd ? { cwd: ws.cwd } : {}),
        ...(executor ? { executeAgentNode: executor } : {}),
      },
    );
    return tx.response;
  }

  if ("deferredFrontReply" in tx && tx.deferredFrontReply) {
    const front = tx.deferredFrontReply;
    const boundFrontRunner = execOpts?.customRunner
      ? (ctx: {
          signal: AbortSignal;
          onDelta: (delta: string) => void;
          userPrompt: string;
          systemContext: string;
          dynamicContext?: string;
          readOnly?: boolean;
          sessionRole?: "worker" | "front";
          onSpawnPid?: (pid: number | null) => void;
        }) => execOpts.customRunner!({ ...ctx, bot: front.bot, threadId })
      : undefined;
    beginFrontDeskTurn(threadId, front.bot.id);
    let frontStarted = false;
    try {
      const frontPlaceholder = startThreadAiRun(store, {
        threadId,
        bot: front.bot,
        userMsg: front.userMsg,
        promptText: front.effectivePrompt,
        isGroup: front.isGroup,
        contextCapsule: body.contextCapsule ?? null,
        allowConcurrentInThread: true,
        sessionRole: "front",
        deliveryKind: "ack",
        readOnly: true,
        trackTaskLine: false,
        steeringQueuedForWorker: front.steeringQueuedForWorker,
        workflowSnapshot: front.workflowSnapshot,
        customRunner: boundFrontRunner,
        onTurnComplete: (info) => {
          try {
            const cleanup = finalizeCompletedBotTurn(store, {
              threadId: info.threadId,
              botId: info.bot.id,
              botMessageId: info.botMessageId,
              checkDuplicate: true,
            });
            if (!cleanup.removed) {
              pushCompletedBotMessageToP2p(store, info);
            }
          } finally {
            endFrontDeskTurn(info.threadId, info.bot.id);
          }
        },
      });
      frontStarted = true;
      tx.response.botMessages.push(frontPlaceholder);
      return tx.response;
    } finally {
      if (!frontStarted) {
        endFrontDeskTurn(threadId, front.bot.id);
      }
    }
  }

  for (const deferred of tx.deferredAiList) {
    let runTaskLineId = deferred.taskLineId;
    let runPrompt = deferred.effectivePrompt;
    if ("loopEnabled" in deferred && deferred.loopEnabled) {
      const startedLoop = startThreadLoop(store, {
        threadId,
        botId: deferred.bot.id,
        goalPrompt: body.text,
        maxRounds: deferred.loopMaxRounds,
        taskLineId: deferred.taskLineId,
      });
      runTaskLineId = startedLoop.taskLineId;
      runPrompt = `${startedLoop.roundPrompt}\n\n${deferred.effectivePrompt}`;
    }
    const isAssistantBot = isPrimaryAssistantBot(store, deferred.bot.id);
    const botMaxConcurrency = getBotMaxConcurrency(store, deferred.bot.id);
    const canAcceptConcurrentInDm = isAssistantBot || botMaxConcurrency > 1;
    const hasActiveTurnInThread =
      isThreadAiRunActive(threadId, deferred.bot.id) ||
      Boolean(getFrontDeskTurnState(threadId, deferred.bot.id));

    if (hasActiveTurnInThread) {
      const chainCtx = {
        handoffDepth: 0,
        visitedBotIds: new Set(deferred.initialVisitedIds),
        senderUserId: deferred.senderUserId,
        contextCapsule: body.contextCapsule ?? null,
        isDispatchMode: deferred.isDispatchMode,
        isWorkflowOrchestrated: deferred.isWorkflowOrchestrated,
        legacyWorkflowId: deferred.legacyWorkflowId ?? null,
        legacyWorkflowStepIndex: deferred.legacyWorkflowStepIndex,
        dispatchStrategy: deferred.dispatchStrategy,
        leadBotId: deferred.leadBotId,
        parentTaskLineId: runTaskLineId,
        customRunner: execOpts?.customRunner,
      };
      const boundInterruptRunner = execOpts?.customRunner
        ? (ctx: {
            signal: AbortSignal;
            onDelta: (delta: string) => void;
            userPrompt: string;
            systemContext: string;
            dynamicContext?: string;
            readOnly?: boolean;
            autoApprove?: boolean;
            permissionMode?: TurnPermissionMode;
            sessionRole?: "worker" | "front";
            onSpawnPid?: (pid: number | null) => void;
          }) => execOpts.customRunner!({ ...ctx, bot: deferred.bot, threadId })
        : undefined;
      routeUserInterruption(store, {
        botId: deferred.bot.id,
        threadId,
        userMsg: deferred.userMsg,
        promptText: runPrompt,
        run: async (mergedPrompt, latestUserMsg) => {
          ackInterruptionApplied(threadId, deferred.bot.id, latestUserMsg.id);
          registerActiveTurnPermission(
            threadId,
            deferred.bot.id,
            deferred.permissionMode ?? (deferred.readOnly ? "discuss" : undefined),
          );
          try {
            await runQueuedBotAiTurn(store, {
              threadId,
              bot: deferred.bot,
              userMsg: latestUserMsg,
              promptText: mergedPrompt ?? runPrompt,
              isGroup: deferred.isGroup,
              contextCapsule: body.contextCapsule ?? null,
              allowConcurrentInThread: deferred.allowConcurrentInThread || deferred.isGroup || canAcceptConcurrentInDm,
              taskLineId: runTaskLineId,
              taskStepId: deferred.taskStepId,
              ...(deferred.trackTaskLine !== undefined ? { trackTaskLine: deferred.trackTaskLine } : {}),
              workflowSnapshot: deferred.workflowSnapshot,
              readOnly: deferred.readOnly,
              permissionMode: deferred.permissionMode,
              autoApprove: deferred.autoApprove,
              needsStartApproval: deferred.needsStartApproval,
              triggeredByUserId: deferred.triggeredByUserId,
              ...(body.reuseMessageId ? { reuseMessageId: body.reuseMessageId } : {}),
              ...(body.resumeMode ? { resumeMode: body.resumeMode } : {}),
              customRunner: boundInterruptRunner,
              onTurnComplete: (info) => {
                handleBotTurnCompleteHandoff(store, info, chainCtx);
              },
            });
          } finally {
            clearActiveTurnPermission(threadId, deferred.bot.id);
            if (deferred.relockGreenlightAfterTurn) {
              relockThreadOneShotGreenlight(store, threadId);
            }
          }
        },
        answerStatus: async (msg) => {
          beginFrontDeskTurn(threadId, deferred.bot.id);
          let statusStarted = false;
          try {
            startThreadAiRun(store, {
              threadId,
              bot: deferred.bot,
              userMsg: msg,
              promptText: runPrompt,
              isGroup: deferred.isGroup,
              contextCapsule: body.contextCapsule ?? null,
              allowConcurrentInThread: true,
              sessionRole: "front",
              deliveryKind: "ack",
              readOnly: true,
              trackTaskLine: false,
              workflowSnapshot: deferred.workflowSnapshot,
              customRunner: boundInterruptRunner,
              onTurnComplete: (info) => {
                try {
                  const cleanup = finalizeCompletedBotTurn(store, {
                    threadId: info.threadId,
                    botId: info.bot.id,
                    botMessageId: info.botMessageId,
                    checkDuplicate: true,
                  });
                  if (!cleanup.removed) {
                    pushCompletedBotMessageToP2p(store, info);
                  }
                } finally {
                  endFrontDeskTurn(info.threadId, info.bot.id);
                }
              },
            });
            statusStarted = true;
          } finally {
            if (!statusStarted) {
              endFrontDeskTurn(threadId, deferred.bot.id);
            }
          }
        },
      });
      continue;
    }

    const immediatePlaceholder = scheduleBotTurnWithHandoff(
      store,
      threadId,
      deferred.bot,
      deferred.userMsg,
      {
        isGroup: deferred.isGroup,
        allowConcurrentInThread: deferred.allowConcurrentInThread || deferred.isGroup || canAcceptConcurrentInDm,
        taskLineId: runTaskLineId,
        taskStepId: deferred.taskStepId,
        trackTaskLine: deferred.trackTaskLine,
        promptText: runPrompt,
        workflowSnapshot: deferred.workflowSnapshot,
        readOnly: deferred.readOnly,
        permissionMode: deferred.permissionMode,
        autoApprove: deferred.autoApprove,
        needsStartApproval: deferred.needsStartApproval,
        triggeredByUserId: deferred.triggeredByUserId,
        relockGreenlightAfterTurn: deferred.relockGreenlightAfterTurn,
        ...(body.reuseMessageId ? { reuseMessageId: body.reuseMessageId } : {}),
        ...(body.resumeMode ? { resumeMode: body.resumeMode } : {}),
      },
      {
        handoffDepth: 0,
        visitedBotIds: new Set(deferred.initialVisitedIds),
        senderUserId: deferred.senderUserId,
        contextCapsule: body.contextCapsule ?? null,
        isDispatchMode: deferred.isDispatchMode,
        isWorkflowOrchestrated: deferred.isWorkflowOrchestrated,
        legacyWorkflowId: deferred.legacyWorkflowId ?? null,
        legacyWorkflowStepIndex: deferred.legacyWorkflowStepIndex,
        dispatchStrategy: deferred.dispatchStrategy,
        leadBotId: deferred.leadBotId,
        parentTaskLineId: runTaskLineId,
        customRunner: execOpts?.customRunner,
      },
    );
    if (immediatePlaceholder) {
      tx.response.botMessages.push(immediatePlaceholder);
    }
  }
  return tx.response;
}

setPostThreadImpl(postThreadMessage);
setP2pDispatchHooks({
  buildCoreRhythmDirective,
  buildThinkingDisciplineDirective,
  isBotAtConcurrencyCapacity,
  scheduleBotTurnWithHandoff,
});

export type { PostThreadExecOptions } from "./chat/types.ts";
export {
  MAX_BOT_HANDOFF_HOPS,
  buildInvokedSkillsPromptPrefix,
  extractBotHandoffTargets,
  extractInvokedSkills,
  extractPerBotTaskInstructions,
  isBotOccupiedForAutoRoute,
  pickRespondingBot,
  sanitizeGroupNonMemberMentions,
  type PickRespondingBotOptions,
} from "./chat/routing.ts";
export {
  clearBotTurnQueue,
  enqueueBotTurn,
  getBotMaxConcurrency,
  getBotTurnQueueLength,
  recoverInterruptedRunsOnStartup,
  stopThreadAndClearQueues,
} from "./chat/turn-queue.ts";
export {
  buildDiscussionDirective,
  buildGreenlightExecutionPrompt,
  detectWriteIntentInDiscussMode,
  executeGreenlightedPlanForBot,
  isBotGreenlightUnlocked,
  isExplicitExecutionGreenlight,
  relockThreadOneShotGreenlight,
  unlockThreadOneShotGreenlight,
  type ScopedDiscussionChannelState,
} from "./chat/discussion.ts";
export {
  dispatchIncomingPeerMessageToLocalBots,
  pushBotTurnStatusToP2pIfRegistered,
  pushMessageToP2pIfRegistered,
  pushWakeupToP2pIfRegistered,
  registerP2pBotStatusPusher,
  registerP2pMessagePusher,
  registerP2pWakeupPusher,
  type DispatchIncomingPeerBotsResult,
  type P2pBotTurnStatusPayload,
  type P2pBotTurnStatusStep,
  type P2pBotTurnStatusToolCall,
  type P2pPeerBotModelOverride,
  type P2pPeerRunContext,
  type P2pRemoteWakeupPayload,
} from "./chat/p2p-bridge.ts";
export {
  detectExplicitWorkflowDirective,
  dispatchBotToThread,
  extractCrossGroupDirectives,
  type CrossGroupDirective,
  type DispatchBotToThreadOptions,
  type DispatchBotToThreadResult,
  type ExplicitWorkflowDirectiveSpec,
} from "./chat/handoff.ts";
export {
  LocalReviewConflictError,
  ReviewDecisionError,
  resolveActionCard,
  resolveLocalCodeReview,
  resolveReviewDiff,
  setLocalReviewRaceHookForTests,
  type ResolveLocalReviewResult,
} from "./chat/review-actions.ts";
export {
  CONTEXT_COMPACT_DIVIDER_TEXT,
  clearOrCompactThread,
  continueStoppedBotMessage,
  deleteThreadMessage,
  pickMessageForBot,
  recoverOriginalUserMessageForBotMessage,
  retryOrEditThreadMessage,
} from "./chat/thread-actions.ts";
