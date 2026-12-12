import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type ActionCardPayload,
  type AppBootstrapSnapshot,
  type Bot,
  type Group,
  type Message,
  type ReviewDiffItem,
  applyHunkDecisions,
  canFileAccessManage,
  canFileAccessWrite,
  diffLines,
} from "@3pace/shared";
import {
  type TurnCompleteInfo,
  isThreadAiRunActive,
  resolveThreadExecutionWorkspace,
} from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import { isProtectedAppBundlePath } from "../fs-ops.ts";
import { makeId } from "../permissions.ts";
import { classifyToolRisk, isL3Card } from "../runtime/permission-gate.ts";
import {
  applySheetCenterAndOps,
  decideSheetReviewWhole,
  isPathInsideAnyRoot,
  isWholeSheetReview,
  legacySheetWholeBaseline,
  resolveCanonicalPathForBoundary,
  trustedReviewSheets,
} from "../tool-doc-ops.ts";
import { handleBotTurnCompleteHandoff } from "./handoff.ts";
import { pushMessageToP2pIfRegistered } from "./p2p-bridge.ts";
import {
  enqueueBotTurn,
  mergeLiveTaskCardPayloads,
  runQueuedBotAiTurn,
} from "./turn-queue.ts";

function makeFallbackCardBot(snap: AppBootstrapSnapshot, card: ActionCardPayload): Bot {
  return {
    id: card.botId || "bot_system",
    name: card.botName || "系统助手",
    title: "工作区助手",
    ownerId: snap.me.id,
    ownerName: snap.me.name || "Owner",
    ownerDeviceName: snap.me.deviceName || "Mac",
    engine: "claude",
    model: "claude-opus-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "",
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: true,
      allowOsControl: true,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: `thr_${card.botId || "bot_system"}`,
    createdAt: Date.now(),
  };
}


function normalizeApproverNodeId(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "";
  return raw.trim().replace(/^iroh:\/\//i, "").split(/[?#/]/)[0]?.trim().toLowerCase() ?? "";
}

export function isLocalUserEligibleApprover(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  eligibleApproverIds?: string[] | null,
): boolean {
  if (!Array.isArray(eligibleApproverIds) || eligibleApproverIds.length === 0) return true;
  const localAliases = new Set<string>(["me"]);
  if (snap.me.id) localAliases.add(snap.me.id);
  const localNorm = normalizeApproverNodeId(snap.me.irohNodeId);
  if (localNorm) localAliases.add(localNorm);
  return eligibleApproverIds.some((id) => {
    const clean = id.trim();
    if (!clean) return false;
    if (localAliases.has(clean)) return true;
    const norm = normalizeApproverNodeId(clean);
    return Boolean(norm && localAliases.has(norm));
  });
}

export function resolveActionCard(
  store: ThreePaceStore,
  cardId: string,
  resolution: Exclude<ActionCardPayload["status"], "pending">,
  actor?: { actorId?: string; actorName?: string },
) {
  const tx = store.mutate("action_card_resolved", (snap, helpers) => {
    let targetMsg: Message | undefined;
    for (const msgs of Object.values(snap.messagesByThread)) {
      const found = msgs.find((m) => m.actionCard?.id === cardId);
      if (found) { targetMsg = found; break; }
    }
    if (!targetMsg || !targetMsg.actionCard) {
      const orphanNow = Date.now();
      snap.needsYou = (snap.needsYou ?? []).filter(
        (n) => n.actionCardId !== cardId && n.id !== cardId,
      );
      const orphanCard: ActionCardPayload = {
        id: cardId,
        kind: "permission_confirm",
        status: resolution,
        botId: "",
        botName: "",
        surface: "file_share",
        targetName: "",
        actionSummary: "已清理失效的待办审批项",
        resolvedAt: orphanNow,
      };
      return {
        result: {
          ok: true,
          cleanedOrphan: true,
          actionCard: orphanCard,
          continuationMessage: null as Message | null,
          reviewDiff: null as ReviewDiffItem | null,
        },
        silentResume: null,
        p2pMessages: [] as Array<{ threadId: string; message: Message }>,
      };
    }

    const now = Date.now();
    const card = targetMsg.actionCard;
    const cardThread = snap.threads.find((t) => t.id === targetMsg.threadId);
    let bot = snap.bots.find((b) => b.id === card.botId);

    // Determine current actor identity & aliases
    const actorId = actor?.actorId?.trim() || "me";
    const isLocalMe = actorId === "me" || actorId === snap.me.id;
    const actorFriend = !isLocalMe ? snap.friends.find((f) => f.id === actorId) : undefined;
    const actorName =
      actor?.actorName?.trim() ||
      (isLocalMe ? snap.me.name : (actorFriend?.name ?? actorId));

    const actorAliases = new Set<string>([actorId]);
    if (isLocalMe) {
      actorAliases.add("me");
      if (snap.me.id) actorAliases.add(snap.me.id);
      const localNorm = normalizeApproverNodeId(snap.me.irohNodeId);
      if (localNorm) actorAliases.add(localNorm);
    } else if (actorFriend?.irohNodeId) {
      const friendNorm = normalizeApproverNodeId(actorFriend.irohNodeId);
      if (friendNorm) actorAliases.add(friendNorm);
    } else {
      const rawNorm = normalizeApproverNodeId(actorId);
      if (rawNorm) actorAliases.add(rawNorm);
    }

    const isBotOwnerAction =
      !card.permissionDomain &&
      Boolean(bot && !bot.isRemoteFriendBot && (isLocalMe || actorId === bot.ownerId));

    // Enforce eligibleApproverIds / ownerNodeId
    if (Array.isArray(card.eligibleApproverIds) && card.eligibleApproverIds.length > 0) {
      const isEligible = card.eligibleApproverIds.some((id) => {
        const clean = id.trim();
        if (!clean) return false;
        if (actorAliases.has(clean)) return true;
        const norm = normalizeApproverNodeId(clean);
        return Boolean(norm && actorAliases.has(norm));
      });
      if (!isEligible && !isBotOwnerAction) {
        const err = new Error("你没有该项操作的审批权限") as Error & { status?: number };
        err.status = 403;
        throw err;
      }
    } else if (card.ownerNodeId) {
      const cardOwnerNorm = normalizeApproverNodeId(card.ownerNodeId);
      if (cardOwnerNorm && !actorAliases.has(cardOwnerNorm) && !isBotOwnerAction) {
        const err = new Error("你没有该项操作的审批权限") as Error & { status?: number };
        err.status = 403;
        throw err;
      }
    }

    // L3 high-risk operations strictly require single-use `approved_once`; never allow session or permanent grants.
    const isL3ApprovalCard =
      isL3Card(card.id) ||
      Boolean(card.sensitiveAction) ||
      (typeof card.actionSummary === "string" && card.actionSummary.includes("（L3）")) ||
      Boolean(card.boundOperation?.tool && classifyToolRisk(card.boundOperation.tool, {}, card.surface) === "L3");
    if (isL3ApprovalCard && (resolution === "approved_session" || resolution === "approved_always")) {
      const err = new Error("高危操作（L3）仅支持单次确认（approved_once），禁止会话级或永久授权") as Error & {
        status?: number;
        code?: string;
      };
      err.status = 400;
      err.code = "L3_REQUIRES_ONCE_APPROVAL";
      throw err;
    }

    // Multisig approval support: accumulate distinct approvals until requiredApprovals is met
    const isApprovalResolution =
      resolution === "approved_once" ||
      resolution === "approved_always" ||
      resolution === "approved_session";
    const requiredApprovals =
      typeof card.requiredApprovals === "number" && card.requiredApprovals > 1
        ? Math.floor(card.requiredApprovals)
        : 1;

    if (isApprovalResolution && requiredApprovals > 1) {
      const approvals = (card.approvals ??= []);
      if (!approvals.some((a) => a.actorId === actorId)) {
        approvals.push({ actorId, actorName, approvedAt: now });
      }
      if (approvals.length < requiredApprovals) {
        card.status = "pending";
        return {
          result: {
            ok: true,
            actionCard: card,
            continuationMessage: null as Message | null,
            reviewDiff: null as ReviewDiffItem | null,
            awaitingMoreApprovals: true,
            approvalsCount: approvals.length,
            requiredApprovals,
          },
          silentResume: null,
          p2pMessages: [{ threadId: targetMsg.threadId, message: structuredClone(targetMsg) }],
        };
      }
    }

    card.status = resolution;
    card.resolvedAt = now;
    snap.needsYou = snap.needsYou.filter((n) => n.actionCardId !== cardId && n.id !== cardId);
    const pendingOp = helpers.popCardOp(cardId);
    if (pendingOp?.botId && pendingOp.botId !== card.botId) {
      bot = snap.bots.find((b) => b.id === pendingOp.botId) ?? bot;
    }

    // Orthogonal execution_plan ActionCard: silent resume without inserting any fake user message!
    if (card.kind === "execution_plan") {
      const isApproved =
        resolution === "approved_once" ||
        resolution === "approved_session" ||
        resolution === "approved_always";

      const p2pMessages: Array<{ threadId: string; message: Message }> = [
        { threadId: targetMsg.threadId, message: structuredClone(targetMsg) },
      ];

      for (const tl of snap.taskLines) {
        const matchesTaskLine = pendingOp?.parentTaskLineId
          ? tl.id === pendingOp.parentTaskLineId
          : tl.threadId === targetMsg.threadId;
        if (matchesTaskLine && (tl.status === "waiting_user" || tl.status === "running")) {
          for (const st of tl.steps) {
            if (st.status === "blocked") {
              st.status = isApproved ? "running" : "pending";
            }
          }
          if (isApproved) {
            tl.status = "running";
          } else if (resolution === "denied") {
            tl.status = "failed";
            tl.completedAt = now;
          }
          if (tl.liveTaskCard) {
            if (isApproved) {
              tl.liveTaskCard.phase = "running";
              tl.liveTaskCard.approvalRequired = false;
            } else if (resolution === "denied") {
              tl.liveTaskCard.phase = "cancelled";
              tl.liveTaskCard.approvalRequired = false;
            }
            tl.liveTaskCard.updatedAt = now;
            const tCardMsg = (snap.messagesByThread[targetMsg.threadId] ?? []).find(
              (m) => m.liveTaskCard?.taskLineId === tl.id,
            );
            if (tCardMsg) {
              tCardMsg.kind = "task_card";
              tCardMsg.liveTaskCard = structuredClone(
                mergeLiveTaskCardPayloads(tCardMsg.liveTaskCard, tl.liveTaskCard),
              );
              helpers.emitMessage(tCardMsg);
              p2pMessages.push({ threadId: targetMsg.threadId, message: structuredClone(tCardMsg) });
            }
          }
          tl.updatedAt = now;
        }
      }

      if (cardThread) {
        cardThread.unreadCount = 0;
        cardThread.lastMessageAt = now;
      }

      if (isApproved) {
        const planStepsNote = card.planSteps?.length
          ? `\n已确认步骤：\n${card.planSteps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`
          : "";
        const planDispatchNote = card.planDispatches?.length
          ? `\n已确认派单：\n${card.planDispatches.map((d) => `- ${d.botName}${d.model ? ` (${d.model})` : ""}: ${d.task}`).join("\n")}`
          : "";
        const resumeInstruction = `[执行方案已获用户确认开工，请严格按已确认方案立即执行或调用 coordinate_bots 派单，不要再次询问确认]\n方案标题：${card.targetName}\n方案摘要：${card.actionSummary}${planStepsNote}${planDispatchNote}`;
        const execBot = bot ? structuredClone(bot) : makeFallbackCardBot(snap, card);
        return {
          result: {
            ok: true,
            actionCard: card,
            continuationMessage: null as Message | null,
            reviewDiff: null as ReviewDiffItem | null,
            silentResumeTriggered: true,
            resumeInstruction,
          },
          silentResume: {
            threadId: targetMsg.threadId,
            bot: execBot,
            userMsg: structuredClone(targetMsg),
            promptText: resumeInstruction,
            isGroup: cardThread?.kind === "group",
            legacyWorkflowId: pendingOp?.legacyWorkflowId ?? null,
            legacyWorkflowStepIndex: pendingOp?.legacyWorkflowStepIndex,
            parentTaskLineId: pendingOp?.parentTaskLineId ?? null,
            taskStepId: pendingOp?.taskStepId ?? null,
            handoffDepth: pendingOp?.handoffDepth ?? 0,
            senderUserId: pendingOp?.senderUserId ?? snap.me.id,
          },
          p2pMessages,
        };
      }

      return {
        result: {
          ok: true,
          actionCard: card,
          continuationMessage: null as Message | null,
          reviewDiff: null as ReviewDiffItem | null,
          silentResumeTriggered: false,
        },
        silentResume: null,
        p2pMessages,
      };
    }

    const doc = pendingOp?.docId
      ? snap.docs.find((d) => d.id === pendingOp.docId)
      : snap.docs.find((d) => d.title === card.targetName);
    const projectId = pendingOp?.projectId ?? doc?.projectId ?? cardThread?.projectId ?? null;
    const project = projectId
      ? snap.projects.find((p) => p.id === projectId)
      : snap.projects.find((p) => p.name === card.targetName);
    const callerUserId = pendingOp?.callerUserId ?? pendingOp?.targetId;
    const blockedCode = pendingOp?.blockedCode;

    if (resolution === "approved_always") {
      if (
        blockedCode === "BOT_CALL_POLICY" ||
        pendingOp?.kind === "bot_call_override" ||
        (!blockedCode && bot && card.targetName === bot.name)
      ) {
        if (bot) {
          if (callerUserId && callerUserId !== bot.ownerId && !bot.callPolicy.allowedCallers.includes(callerUserId)) {
            bot.callPolicy.allowedCallers.push(callerUserId);
          }
          if (projectId && !bot.callPolicy.allowedCallers.includes(projectId)) {
            bot.callPolicy.allowedCallers.push(projectId);
          }
          const surf = pendingOp?.blockedSurface;
          if (!surf || surf === "chat" || surf === "read" || surf === "mini_app_read") {
            bot.callPolicy.allowChatAndRead = true;
          }
          if (surf === "doc_write" || surf === "sheet_write") {
            bot.callPolicy.allowChatAndRead = true;
            bot.callPolicy.allowDocAndSheetWrite = true;
          }
          if (surf === "shell" || card.surface === "shell") {
            bot.callPolicy.allowShellExecution = true;
          }
          if (surf === "mini_app_write" || card.surface === "mini_app") {
            bot.callPolicy.allowMiniAppWrite = true;
          }
          if (surf === "browser" || card.surface === "browser") {
            bot.callPolicy.allowBrowserControl = true;
          }
          if (surf === "os_control" || card.surface === "os_control") {
            bot.callPolicy.allowOsControl = true;
          }
        }
      }
      if (card.surface === "os_control" && bot) {
        bot.callPolicy.allowOsControl = true;
      }

      if (blockedCode === "PROJECT_CONTENT_POLICY" || pendingOp?.kind === "project_policy_override") {
        if (project) {
          const act = pendingOp?.blockedProjectAction;
          if (act === "doc_edit") project.contentPolicy.allowMemberDocEdit = true;
          else if (act === "sheet_write") project.contentPolicy.allowMemberSheetWrite = true;
          else if (act === "mini_app_write") project.contentPolicy.allowMemberMiniAppWrite = true;
          else if (act === "export") project.contentPolicy.allowMemberExport = true;
          else if (act === "external_share") project.contentPolicy.allowExternalShare = true;
          else if (card.surface === "mini_app") project.contentPolicy.allowMemberMiniAppWrite = true;
          else if (doc?.kind === "sheet") project.contentPolicy.allowMemberSheetWrite = true;
          else project.contentPolicy.allowMemberDocEdit = true;
          project.updatedAt = now;
        }
      }

      if (card.surface === "mini_app") {
        const app = snap.miniApps.find((a) => a.id === pendingOp?.appId || a.name === card.targetName);
        if (app) {
          app.writeRequiresConfirmCard = false;
          if (app.permissions) app.permissions.writeRequiresConfirm = false;
        }
        if (bot) bot.callPolicy.allowMiniAppWrite = true;
      }
    }

    if (resolution === "signed_in" && card.surface === "mini_app") {
      const app = snap.miniApps.find((a) => a.name === card.targetName || a.id === pendingOp?.appId);
      if (app) app.sessionSignedIn = true;
    }

    let createdReview: ReviewDiffItem | null = null;
    if (resolution === "approved_once" || resolution === "approved_always" || resolution === "approved_session") {
      if ((blockedCode === "FILE_ACCESS_REQUIRED" || pendingOp?.kind === "file_share_grant") && doc) {
        const targetKind: "friend" | "project" =
          pendingOp?.targetKind ?? (callerUserId ? "friend" : projectId ? "project" : "friend");
        const targetId = targetKind === "project"
          ? (pendingOp?.targetId ?? projectId ?? "")
          : (pendingOp?.targetId ?? callerUserId ?? "");
        if (targetId) {
          const friendObj = snap.friends.find((f) => f.id === targetId);
          const projObj = snap.projects.find((p) => p.id === targetId);
          const targetName = pendingOp?.targetName ?? friendObj?.name ?? projObj?.name ?? targetId;
          const requestedAccess = pendingOp?.requiredAccess ?? pendingOp?.access ?? (resolution === "approved_always" ? "write" : "read");
          const prevGrant = doc.grants.find((g) => g.targetKind === targetKind && g.targetId === targetId);
          const finalAccess = canFileAccessManage(prevGrant?.access)
            ? "admin"
            : canFileAccessWrite(prevGrant?.access) || canFileAccessWrite(requestedAccess)
              ? "write"
              : "read";
          doc.grants = doc.grants.filter((g) => !(g.targetKind === targetKind && g.targetId === targetId));
          doc.grants.push({ id: makeId("grant"), targetKind, targetId, targetName, access: finalAccess });
          doc.visibility = "shared";
          doc.updatedAt = now;
        }
      }

      if (pendingOp?.resumeSheetCenter && pendingOp.docId) {
        const sheetDoc = snap.docs.find((d) => d.id === pendingOp.docId);
        if (sheetDoc && sheetDoc.kind === "sheet") {
          const execBot = bot ?? makeFallbackCardBot(snap, card);
          createdReview = applySheetCenterAndOps(snap, helpers, {
            doc: sheetDoc,
            bot: execBot,
            threadId: targetMsg.threadId,
            align: "center",
            summary: `授权通过后自动将《${sheetDoc.title}》全部单元格居中对齐`,
          });
        }
      }
    }

    const activeStream = isThreadAiRunActive(targetMsg.threadId);
    for (const tl of snap.taskLines) {
      if (
        tl.threadId === targetMsg.threadId &&
        (tl.status === "waiting_user" || tl.status === "running")
      ) {
        for (const st of tl.steps) {
          if (st.status === "blocked") {
            st.status = resolution === "denied" ? "pending" : "done";
          } else if (!activeStream && resolution !== "denied" && (st.status === "running" || st.status === "pending")) {
            st.status = "done";
          }
        }
        if (!activeStream) {
          for (const sub of tl.subagents) {
            if (sub.status === "running") sub.status = "done";
          }
          tl.status = "done";
        } else {
          tl.status = "running";
        }
        tl.updatedAt = now;
      }
    }

    if (bot && !isThreadAiRunActive(targetMsg.threadId, bot.id)) {
      bot.busy = false;
      bot.turnPhase = "idle";
      bot.activeThreadId = null;
      bot.currentActivity = null;
    }

    const sheetSuffix = createdReview ? "（已自动完成表格居中对齐并生成 Review Diff）" : "";
    const labels: Record<typeof resolution, string> = {
      approved_once: `已获「允许本次」授权，已完成对 ${card.targetName} 的操作并归档回执。${sheetSuffix}`,
      approved_always: `已获「始终允许」授权，已完成 ${card.targetName} 操作并记录信任策略。${sheetSuffix}`,
      approved_session: `已获「本会话允许」授权，已完成对 ${card.targetName} 的操作并归档回执。${sheetSuffix}`,
      denied: `已收到拒绝指令，已取消对 ${card.targetName} 的操作。`,
      signed_in: `已确认 ${card.targetName} 登录态恢复，正在继续同步数据。`,
    };
    const contMsg: Message = { id: makeId("msg"), threadId: targetMsg.threadId, role: "bot", senderBotId: card.botId, senderName: card.botName, kind: "text", text: labels[resolution], replyToId: targetMsg.id, createdAt: now };
    (snap.messagesByThread[targetMsg.threadId] ??= []).push(contMsg);
    if (cardThread) { cardThread.lastMessagePreview = contMsg.text; cardThread.lastMessageAt = now; cardThread.unreadCount = 0; }
    helpers.emitMessage(contMsg);
    return {
      result: { ok: true, actionCard: card, continuationMessage: contMsg, reviewDiff: createdReview },
      silentResume: null,
      p2pMessages: [
        { threadId: targetMsg.threadId, message: structuredClone(targetMsg) },
        { threadId: targetMsg.threadId, message: structuredClone(contMsg) },
      ],
    };
  });

  if (Array.isArray(tx.p2pMessages)) {
    for (const item of tx.p2pMessages) {
      pushMessageToP2pIfRegistered(store, item.threadId, item.message);
    }
  }

  if (tx.silentResume && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
    const {
      threadId,
      bot,
      userMsg,
      promptText,
      isGroup,
      legacyWorkflowId,
      legacyWorkflowStepIndex,
      parentTaskLineId,
      taskStepId,
      handoffDepth,
      senderUserId,
    } = tx.silentResume;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(store, {
        threadId,
        bot,
        userMsg,
        promptText,
        isGroup,
        allowConcurrentInThread: true,
        taskLineId: parentTaskLineId ?? null,
        taskStepId: taskStepId ?? null,
        ...(legacyWorkflowId
          ? {
              onTurnComplete: (info: TurnCompleteInfo) => {
                handleBotTurnCompleteHandoff(store, info, {
                  handoffDepth: handoffDepth ?? 0,
                  visitedBotIds: new Set([bot.id]),
                  senderUserId: senderUserId || store.getSnapshot().me.id,
                  isDispatchMode: true,
                  legacyWorkflowId,
                  legacyWorkflowStepIndex,
                  dispatchStrategy: "parallel",
                  leadBotId: bot.id,
                  parentTaskLineId: parentTaskLineId ?? null,
                });
              },
            }
          : {}),
      }),
    );
  }

  return tx.result;
}

export function resolveReviewDiff(store: ThreePaceStore, reviewId: string, action: "accept" | "revert") {
  // A sheet review with cell hunks is settled hunk by hunk through the same path as single-cell and batch
  // decisions: the workbook must still equal "AI result minus hunks already rejected" (else DIFF_STALE, nothing
  // written), and a revert only puts the AI cells back — never the whole pre-AI workbook over later human work.
  const existing = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === reviewId);
  if (isWholeSheetReview(existing)) {
    // every sheet_apply_ops review — any size, zero-hunk structural ones included — settles in one transaction
    // that first checks the AI-result baseline
    const out = decideSheetReviewWhole(store, reviewId, action === "revert" ? "reject" : "accept");
    if (!out.ok) {
      // keep the decision layer's status / code / current head (409 DIFF_STALE, 409 VERSION_NOT_FOUND, …)
      const message = out.code === "DIFF_STALE" && out.message.startsWith("该审阅已整单") ? `DIFF_STALE: ${out.message}` : out.code === "DIFF_STALE" ? `DIFF_STALE: 表格在 AI 改动后已被修改，整单${action === "revert" ? "还原" : "接受"}未写入（${out.message}）` : `${out.code}: ${out.message}`;
      throw new ReviewDecisionError(out.status, out.code, message, out.headVersionId ?? null);
    }
    return { ok: true, review: out.review, doc: out.doc ?? store.getSnapshotReadOnly().docs.find((d) => d.id === existing!.docId) ?? null };
  }
  if (existing?.kind === "sheet" && (existing.status === "accepted" || existing.status === "reverted")) {
    // a settled legacy sheet review is final: the same decision again is an idempotent retry (existing result, nothing
    // written — the baseline check would otherwise see the decided hunks and answer DIFF_STALE); the opposite decision
    // is refused. Terminal states never change, so this read needs no transaction.
    const doc = existing.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === existing.docId) ?? null : null;
    if (existing.status === (action === "accept" ? "accepted" : "reverted")) {
      return { ok: true, review: structuredClone(existing), doc: doc ? structuredClone(doc) : null };
    }
    const done = existing.status === "accepted" ? "接受" : "还原";
    throw new ReviewDecisionError(409, "DIFF_STALE", `DIFF_STALE: 该审阅已整单${done}，不能再整单${action === "accept" ? "接受" : "还原"}`, doc ? store.vault?.getHead(doc.id)?.versionId ?? null : null);
  }
  return store.mutate(`review_${action}`, (snap, helpers) => {
    const review = snap.reviewDiffs.find((r) => r.id === reviewId);
    if (!review) throw new Error(`ReviewDiff not found: ${reviewId}`);
    // board proposals are decided only through vault/board-decision.ts (ACL, project policy, base versions);
    // flipping their statuses here would bypass every check and leave the ghosts unsettled
    if (review.kind === "board") throw new Error("Board reviews are decided through the board decision path");
    // legacy whole-review accept (message card): a local file is settled only while it still holds the AI text
    if (action === "accept" && review.kind === "code" && review.localFilePath && (review.status === "pending" || review.status === "partial")) {
      const target = localReviewWriteTarget(store, snap, review);
      if (target) assertLocalReviewDiskCurrent(target, review.afterText);
    }

    if (review.kind === "sheet") {
      // only reachable for a sheet review outside the cell-hunk shape. Accept AND revert settle the review only while
      // the FULL current workbook (this draft) still equals the AI-result version — checked before anything changes,
      // so a refusal (thrown) leaves body, versions and review state exactly as they were
      const target = review.docId ? snap.docs.find((d) => d.id === review.docId) : undefined;
      const base = target ? legacySheetWholeBaseline(store, review, target, action) : ({ ok: false, code: "DIFF_STALE", message: "目标表格不存在" } as const);
      if (!base.ok) throw new ReviewDecisionError(409, base.code, `${base.code}: ${base.message}`, target ? store.vault?.getHead(target.id)?.versionId ?? null : null);
      // a revert restores the FULL pre-AI workbook: it must be recoverable before anything changes (the text-hunk
      // shape has no per-cell fallback — restoring only the summary text would leave the AI cells in place)
      if (action === "revert" && !trustedReviewSheets(helpers, review.id)) {
        throw new ReviewDecisionError(409, "VERSION_NOT_FOUND", "VERSION_NOT_FOUND: 改前工作簿快照缺失或损坏，无法整单还原，未写入", store.vault?.getHead(target!.id)?.versionId ?? null);
      }
    }
    review.status = action === "accept" ? "accepted" : "reverted";
    if (Array.isArray(review.hunks)) {
      for (const hunk of review.hunks) {
        if (action === "revert") hunk.status = "rejected";
        else if (hunk.status === "pending") hunk.status = "accepted";
      }
    }
    const updatedDoc = review.docId ? snap.docs.find((d) => d.id === review.docId) ?? null : null;
    if (updatedDoc && helpers.vaultEnabled) {
      helpers.setVersionMeta({ actorKind: "person", actorId: snap.me.id, reviewId: review.id }, updatedDoc.id);
    }

    if (action === "revert") {
      if (review.kind === "sheet" && updatedDoc) {
        // baseline checked at the top of this transaction (before any review state changed)
        updatedDoc.sheets = trustedReviewSheets(helpers, review.id)!; // verified at the top of this transaction
        updatedDoc.content = review.beforeText;
        updatedDoc.updatedAt = Date.now();
      } else if (review.kind === "doc" && updatedDoc) {
        updatedDoc.content = review.beforeText;
        updatedDoc.updatedAt = Date.now();
      } else if (review.kind === "code") {
        if (updatedDoc) { updatedDoc.content = review.beforeText; updatedDoc.updatedAt = Date.now(); }
        if (review.localFilePath) {
          const canonicalTarget = localReviewWriteTarget(store, snap, review);
          if (canonicalTarget) {
            // never overwrite / unlink / recreate a file that moved on (or vanished) after the AI edit
            commitLocalReviewChange(canonicalTarget, review.afterText, undefined, review.existedBefore === false ? null : review.beforeText);
          }
        }
      }
    }
    return { ok: true, review, doc: updatedDoc };
  });
}

let localReviewRaceHook: (() => void) | null = null;
let localReviewAfterLinkHook: (() => void) | null = null;
/**
 * Test seam: runs after the disk version check and right before the file is swapped ("before_swap", default), or
 * right after the candidate was published at the target ("after_link").
 */
export function setLocalReviewRaceHookForTests(hook: (() => void) | null, phase: "before_swap" | "after_link" = "before_swap"): void {
  if (!hook) {
    localReviewRaceHook = null;
    localReviewAfterLinkHook = null;
  } else if (phase === "after_link") localReviewAfterLinkHook = hook;
  else localReviewRaceHook = hook;
}

/** A whole-review decision refused by the decision layer, with its HTTP status and structured code. */
export class ReviewDecisionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headVersionId: string | null = null,
  ) {
    super(message);
  }
}

/** A local file moved on after the AI wrote it: resolving must not touch it. */
export class LocalReviewConflictError extends Error {
  readonly code = "DIFF_STALE" as const;
}

const normalizeEol = (s: string) => s.replace(/\r\n/g, "\n");

function diskMatches(disk: Buffer, expected: string, expectedSha256?: string): boolean {
  if (normalizeEol(disk.toString("utf8")) !== normalizeEol(expected)) return false;
  return !expectedSha256 || crypto.createHash("sha256").update(disk).digest("hex") === expectedSha256;
}

const STALE_MSG = "DIFF_STALE: 文件在 AI 改动后已被修改或删除，未写入";
const isErrno = (err: unknown, code: string) => (err as NodeJS.ErrnoException | null)?.code === code;

/** Settling without a write (accept): the disk must still hold exactly the AI text (missing file → stale). */
function assertLocalReviewDiskCurrent(target: string, afterText: string, expectedSha256?: string): void {
  let disk: Buffer;
  try {
    disk = fs.readFileSync(target);
  } catch (err) {
    if (isErrno(err, "ENOENT")) throw new LocalReviewConflictError(STALE_MSG);
    throw err;
  }
  if (!diskMatches(disk, afterText, expectedSha256)) throw new LocalReviewConflictError(STALE_MSG);
}

/**
 * Conditional replace of a local file (`next === null` → delete it), only if the disk still holds `expected`.
 * `store.mutate` + a plain rename cannot do this across processes, so the swap is done on inodes:
 *   1. read + compare (missing file → stale: a revert must never recreate a deleted file);
 *   2. stage `next` in a temp file next to the target;
 *   3. rename the live inode aside (atomic; ENOENT → it was deleted meanwhile → stale);
 *   4. re-read the inode we now hold — a write that landed between 1 and 3 is detected → put it back, stale;
 *   5. link() the staged file in (EEXIST → someone recreated the path → theirs wins, stale);
 *   6. re-read the aside inode once more (writes through an fd still open on the old inode) → roll back, stale.
 * Every stale outcome leaves the disk as the other writer left it; the caller's transaction aborts so the review
 * stays pending.
 */
function commitLocalReviewChange(target: string, expected: string, expectedSha256: string | undefined, next: string | null): void {
  let disk: Buffer;
  try {
    disk = fs.readFileSync(target);
  } catch (err) {
    if (isErrno(err, "ENOENT")) throw new LocalReviewConflictError(STALE_MSG);
    throw err;
  }
  if (!diskMatches(disk, expected, expectedSha256)) throw new LocalReviewConflictError(STALE_MSG);

  const dir = path.dirname(target);
  const tag = `${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const staged = next === null ? null : path.join(dir, `.${path.basename(target)}.tp-new-${tag}`);
  const aside = path.join(dir, `.${path.basename(target)}.tp-old-${tag}`);
  if (staged !== null) {
    const mode = fs.statSync(target).mode & 0o7777;
    fs.writeFileSync(staged, next as string, { encoding: "utf8", mode, flag: "wx" });
  }
  const dropStaged = () => {
    if (staged) fs.rmSync(staged, { force: true });
  };
  /** Put the held inode back at `target` without clobbering anything created there meanwhile. */
  const putBack = () => {
    try {
      fs.linkSync(aside, target);
      fs.rmSync(aside, { force: true });
    } catch {
      // the path was recreated by someone else: keep both (theirs at target, the held copy next to it)
    }
  };

  localReviewRaceHook?.();
  try {
    fs.renameSync(target, aside);
  } catch (err) {
    dropStaged();
    if (isErrno(err, "ENOENT")) throw new LocalReviewConflictError(STALE_MSG);
    throw err;
  }
  if (!diskMatches(fs.readFileSync(aside), expected, expectedSha256)) {
    dropStaged();
    putBack();
    throw new LocalReviewConflictError(STALE_MSG);
  }
  const stagedIno = staged !== null ? fs.lstatSync(staged).ino : -1;
  if (staged !== null) {
    try {
      fs.linkSync(staged, target);
    } catch (err) {
      dropStaged();
      if (isErrno(err, "EEXIST")) {
        fs.rmSync(aside, { force: true }); // the held inode is the AI text the newcomer superseded
        throw new LocalReviewConflictError(STALE_MSG);
      }
      putBack();
      throw err;
    }
    dropStaged();
    localReviewAfterLinkHook?.();
  }
  if (!diskMatches(fs.readFileSync(aside), expected, expectedSha256)) {
    if (staged !== null) restoreHeldOverOurCandidate(target, aside, stagedIno, next as string);
    else putBack();
    throw new LocalReviewConflictError(STALE_MSG);
  }
  fs.rmSync(aside, { force: true });
}

/**
 * A late write reached the held (aside) inode after our candidate was published. Put the held inode back ONLY in
 * place of our own candidate — never over a save that replaced it meanwhile:
 *   - atomically move whatever is at `target` into a quarantine name (one rename, no window to clobber);
 *   - target missing (deleted after publish) → leave it missing; the held copy (late write) stays at `aside`;
 *   - ours (staged inode AND identical raw bytes) → drop it, then link() the held inode in (EEXIST → a newer save
 *     arrived: keep it and the held copy next to it);
 *   - not ours (another editor's save) → link it straight back (EEXIST → an even newer save; keep both) and keep the
 *     held copy next to the target.
 */
function restoreHeldOverOurCandidate(target: string, aside: string, stagedIno: number, candidateText: string): void {
  const quarantine = `${aside}.q`;
  try {
    fs.renameSync(target, quarantine);
  } catch {
    // ENOENT: the target was deleted after publish — that deletion is the newest state, never re-link the held inode
    // over it (the late write stays in the `aside` copy); any other error: cannot inspect safely, leave as is
    return;
  }
  let ours = false;
  try {
    // ours = our inode AND byte-for-byte our candidate (raw bytes, no EOL normalisation): an editor may have saved
    // IN PLACE into it, even if only the line endings changed
    ours =
      fs.lstatSync(quarantine).ino === stagedIno && fs.readFileSync(quarantine).equals(Buffer.from(candidateText, "utf8"));
  } catch {
    ours = false;
  }
  if (!ours) {
    try {
      fs.linkSync(quarantine, target);
      fs.rmSync(quarantine, { force: true });
    } catch {
      // an even newer save is at target: keep the quarantined save next to it
    }
    return; // held copy stays at `aside`
  }
  fs.rmSync(quarantine, { force: true });
  try {
    fs.linkSync(aside, target);
    fs.rmSync(aside, { force: true });
  } catch {
    // a newer save took the path: keep the held copy next to it
  }
}

/**
 * Canonical path a local code review may write, or null when it is outside every allowed root (mounted folders,
 * bot / group / thread workspaces, the sandbox) or inside the protected data dir / app bundle.
 */
function localReviewWriteTarget(store: ThreePaceStore, snap: AppBootstrapSnapshot, review: ReviewDiffItem): string | null {
  if (!review.localFilePath) return null;
  const resolved = path.resolve(review.localFilePath);
  const workspace = resolveThreadExecutionWorkspace(snap, review.threadId);
  const reviewBot = snap.bots.find((b) => b.id === review.botId) as (Bot & { workingDir?: string | null }) | undefined;
  const reviewGroup = snap.groups.find((g) => g.threadId === review.threadId) as (Group & { workingDir?: string | null }) | undefined;
  const sandboxRoot = resolveCanonicalPathForBoundary(path.resolve(store.dataDir, "sandbox"));
  const canonicalDataDir = resolveCanonicalPathForBoundary(store.dataDir);
  const allowedRoots = Array.from(
    new Set(
      [
        ...(snap.mountedFolders ?? []).map((f) => f.rootPath),
        sandboxRoot,
        reviewBot?.workingDir,
        reviewGroup?.workingDir,
        review.workspaceRoot,
        ...workspace.addDirs,
        workspace.cwd,
      ]
        .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        .map((p) => resolveCanonicalPathForBoundary(path.resolve(p))),
    ),
  );
  const canonicalTarget = resolveCanonicalPathForBoundary(resolved);
  // Never write inside store.dataDir (3pace.db & secrets) except its sandbox subdir.
  const isInsideProtectedDataDir =
    (canonicalTarget === canonicalDataDir || canonicalTarget.startsWith(canonicalDataDir + path.sep)) &&
    !(canonicalTarget === sandboxRoot || canonicalTarget.startsWith(sandboxRoot + path.sep));
  if (isProtectedAppBundlePath(canonicalTarget) || isInsideProtectedDataDir || !isPathInsideAnyRoot(canonicalTarget, allowedRoots)) return null;
  return canonicalTarget;
}

export type ResolveLocalReviewResult =
  | { ok: true; decision: "accepted" | "reverted"; text: string; review: ReviewDiffItem }
  | { ok: false; code: "NOT_FOUND" | "NOT_LOCAL" | "NOT_PENDING" | "FORBIDDEN_PATH" | "DIFF_STALE"; error: string };

/**
 * Track 3: per-hunk resolve of an AI edit to a LOCAL file, atomically on the server: in one store transaction the
 * target is boundary-checked, the disk is compared with the review's afterText (and the client's expected hash),
 * the hunk decisions are merged and written (temp + rename) and the review is settled. A stale disk writes nothing
 * and keeps the review pending. Rejecting every hunk reverts (beforeText / unlink a created file); rejecting none
 * only settles the review (the AI text is already on disk).
 */
export function resolveLocalCodeReview(
  store: ThreePaceStore,
  reviewId: string,
  input: { rejectHunkIds: readonly string[]; expectedSha256?: string },
): ResolveLocalReviewResult {
  try {
    return store.mutate("review_local_resolved", (snap) => {
      const review = snap.reviewDiffs.find((r) => r.id === reviewId);
      if (!review) return { ok: false as const, code: "NOT_FOUND" as const, error: `ReviewDiff not found: ${reviewId}` };
      if (!review.localFilePath) return { ok: false as const, code: "NOT_LOCAL" as const, error: "不是本地文件审阅" };
      if (review.status !== "pending" && review.status !== "partial") {
        return { ok: false as const, code: "NOT_PENDING" as const, error: "审阅已处理" };
      }
      const target = localReviewWriteTarget(store, snap, review);
      if (!target) return { ok: false as const, code: "FORBIDDEN_PATH" as const, error: "目标文件不在允许的目录内" };
      const hunks = review.hunks?.length ? review.hunks : diffLines(review.beforeText, review.afterText, review.id);
      const known = new Set(hunks.map((h) => h.id));
      const reject = new Set(input.rejectHunkIds.filter((id) => known.has(id)));
      const textHunks = hunks.filter((h) => h.anchor.kind === "text");
      const revertAll = textHunks.length > 0 && textHunks.every((h) => reject.has(h.id));
      let text = normalizeEol(review.afterText);
      if (reject.size === 0) {
        // accept-all writes nothing, but only settles a review whose AI text is still exactly what is on disk
        assertLocalReviewDiskCurrent(target, review.afterText, input.expectedSha256);
      } else {
        if (revertAll && review.existedBefore === false) {
          text = "";
          commitLocalReviewChange(target, review.afterText, input.expectedSha256, null);
        } else {
          text = revertAll ? normalizeEol(review.beforeText) : applyHunkDecisions(review.afterText, hunks, reject);
          commitLocalReviewChange(target, review.afterText, input.expectedSha256, text);
        }
      }
      const decision = revertAll ? ("reverted" as const) : ("accepted" as const);
      review.status = decision;
      review.hunks = hunks.map((h) => ({ ...h, status: reject.has(h.id) ? ("rejected" as const) : ("accepted" as const) }));
      return { ok: true as const, decision, text, review: structuredClone(review) };
    });
  } catch (err) {
    if (err instanceof LocalReviewConflictError) return { ok: false, code: "DIFF_STALE", error: err.message };
    throw err;
  }
}

