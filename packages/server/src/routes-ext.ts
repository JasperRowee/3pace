import type {
  AiEngineId,
  LiveTaskCardPayload,
  LiveTaskWorkerSlot,
  Message,
  WorkflowExecutionMode,
} from "@3pace/shared";
import {
  type AddEngineAccountInput,
  type SaveEngineConfigInput,
  addEngineAccount,
  deleteEngineAccount,
  getEngineStatuses,
  launchEngineAccountLogin,
  refreshLiveEngineQuotas,
  renameEngineAccount,
  saveEngineConfig,
  setActiveEngineAccount,
} from "./ai/engines.ts";
import {
  loadModelTierRouting,
  resetModelTierRouting,
  saveModelTierRouting,
} from "./ai/aa-sync.ts";
import { deleteModelLabRun, listModelLabRuns } from "./ai/model-lab-arena.ts";
import { runSinglePrompt, stopThreadAiRun } from "./ai/runner.ts";
import { dispatchBotToThread } from "./chat-engine.ts";
import type { ThreePaceStore } from "./db.ts";
import { type WorkspaceImportOptions, importWorkspaceBackupReadOnly } from "./migrate.ts";
import type { IrohP2pEngine } from "./p2p/iroh.ts";
import { createActionCardAndNeedsYou, makeId } from "./permissions.ts";
import {
  type SpawnClaimTaskInput,
  type SpawnWorkerSpec,
  type SpawnWorkersInput,
  adoptBlindContender,
  approveLiveTaskCard,
  cancelLiveTaskCard,
  createAssignments,
  listAssignments,
  notifyAssignmentOutcome,
  patchLiveTaskCard,
  spawnWorkers,
} from "./runtime/assignments.ts";

export interface ExtRouteResult {
  handled: boolean;
  status?: number;
  payload?: unknown;
}

export async function handleExtendedGetRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  pathname: string,
  searchParams?: URLSearchParams,
): Promise<ExtRouteResult> {
  const [cleanPath, inlineQuery] = pathname.split("?", 2);
  const query = searchParams ?? (inlineQuery ? new URLSearchParams(inlineQuery) : undefined);

  if (cleanPath === "/api/engines/status") {
    await refreshLiveEngineQuotas(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, engines: getEngineStatuses(store.dataDir, store) } };
  }
  if (cleanPath === "/api/p2p/status") {
    const status = p2p?.getStatus() ?? {
      online: false,
      nodeId: store.getSnapshot().me.irohNodeId,
      relayUrl: null,
      directAddrs: [],
      peerCount: 0,
    };
    return { handled: true, status: 200, payload: { ok: true, ...status } };
  }

  if (cleanPath === "/api/internal/collab/bots") {
    const snap = store.getSnapshot();
    const bots = snap.bots.map((b) => ({
      id: b.id,
      name: b.name,
      role: b.title,
      engine: b.engine,
      model: b.model,
      busy: Boolean(b.busy),
      turnPhase: b.turnPhase ?? "idle",
      dmThreadId: b.dmThreadId,
    }));
    return { handled: true, status: 200, payload: { ok: true, bots } };
  }

  if (cleanPath === "/api/internal/collab/rooms") {
    const snap = store.getSnapshot();
    const rooms = snap.groups.map((g) => ({
      id: g.id,
      name: g.name,
      threadId: g.threadId,
      memberBotIds: [...g.memberBotIds],
      memberNames: g.memberBotIds
        .map((id) => snap.bots.find((b) => b.id === id)?.name)
        .filter((name): name is string => Boolean(name)),
    }));
    return { handled: true, status: 200, payload: { ok: true, rooms } };
  }

  if (cleanPath === "/api/internal/collab/assignments" || cleanPath?.startsWith("/api/internal/collab/assignments/")) {
    const pathId = cleanPath.startsWith("/api/internal/collab/assignments/")
      ? decodeURIComponent(cleanPath.slice("/api/internal/collab/assignments/".length))
      : undefined;
    const id = pathId || query?.get("id")?.trim() || undefined;
    const parentThreadId = query?.get("parentThreadId")?.trim() || undefined;
    const targetThreadId = query?.get("targetThreadId")?.trim() || undefined;
    const assignments = listAssignments(store.dataDir, {
      ...(id ? { id } : {}),
      ...(parentThreadId ? { parentThreadId } : {}),
      ...(targetThreadId ? { targetThreadId } : {}),
    });
    return { handled: true, status: 200, payload: { ok: true, assignments } };
  }

  if (cleanPath === "/api/model-lab/runs") {
    const runs = listModelLabRuns(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, runs } };
  }

  if (cleanPath === "/api/model-lab/tier-routing") {
    const config = loadModelTierRouting(store);
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  return { handled: false };
}

export async function handleExtendedMutationRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  matchPath: (p: string, pat: string) => Record<string, string> | null,
): Promise<ExtRouteResult> {
  if (method === "POST" && pathname === "/api/engines/config") {
    const engines = saveEngineConfig(store.dataDir, body as SaveEngineConfigInput);
    return { handled: true, status: 200, payload: { ok: true, engines } };
  }

  if (method === "POST" && pathname === "/api/engines/accounts") {
    const created = addEngineAccount(store.dataDir, {
      engine: String(body.engine ?? "") as AiEngineId,
      label: String(body.label ?? ""),
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
      defaultModel: typeof body.defaultModel === "string" ? body.defaultModel : undefined,
      setDefault: Boolean(body.setDefault),
    } satisfies AddEngineAccountInput);
    return { handled: true, status: 200, payload: created };
  }

  if (method === "POST" && pathname === "/api/engines/accounts/active") {
    const res = setActiveEngineAccount(
      store.dataDir,
      String(body.engine ?? "") as AiEngineId,
      String(body.accountId ?? ""),
    );
    return { handled: true, status: 200, payload: res };
  }

  const renameAccParams =
    method === "PATCH"
      ? (matchPath(pathname, "/api/ai/accounts/:accountId") ?? matchPath(pathname, "/api/engines/accounts/:accountId"))
      : null;
  if (renameAccParams?.accountId) {
    try {
      const label = typeof body.label === "string" ? body.label : "";
      const res = renameEngineAccount(store.dataDir, renameAccParams.accountId, label, store);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 400;
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  const loginAccParams = method === "POST" ? matchPath(pathname, "/api/engines/accounts/:accountId/login") : null;
  if (loginAccParams?.accountId) {
    const res = launchEngineAccountLogin(store.dataDir, loginAccParams.accountId);
    return { handled: true, status: 200, payload: res };
  }

  const delAccParams = method === "DELETE" ? matchPath(pathname, "/api/engines/accounts/:accountId") : null;
  if (delAccParams?.accountId) {
    const res = deleteEngineAccount(store.dataDir, delAccParams.accountId);
    store.mutate("engine_account_deleted", (snap) => {
      for (const bot of snap.bots) {
        if (bot.accountProfileId === delAccParams.accountId) {
          bot.accountProfileId = null;
        }
      }
    });
    return { handled: true, status: 200, payload: res };
  }

  const stopParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/stop") : null;
  if (stopParams?.threadId) {
    return { handled: true, status: 200, payload: stopThreadAiRun(store, stopParams.threadId) };
  }

  if (method === "POST" && pathname === "/api/p2p/ping") {
    const payload = p2p
      ? p2p.dispatchP2pJson("/api/p2p/ping", body)
      : { ok: true, pong: true, nodeId: store.getSnapshot().me.irohNodeId, name: store.getSnapshot().me.name, at: Date.now() };
    return { handled: true, status: 200, payload };
  }

  if (method === "POST" && pathname === "/api/p2p/message") {
    if (!p2p) return { handled: true, status: 503, payload: { ok: false, error: "P2P engine not initialized" } };
    return { handled: true, status: 200, payload: p2p.dispatchP2pJson("/api/p2p/message", body) };
  }

  if (method === "POST" && pathname === "/api/migrate/import") {
    const res = importWorkspaceBackupReadOnly(store, body as WorkspaceImportOptions);
    return { handled: true, status: 200, payload: res };
  }

  if (method === "POST" && pathname === "/api/internal/collab/coordinate") {
    const parentThreadId = typeof body.parentThreadId === "string" ? body.parentThreadId.trim() : "";
    const fromBotId = typeof body.fromBotId === "string" ? body.fromBotId.trim() : "";
    const botIds = Array.isArray(body.botIds)
      ? body.botIds.map((x) => String(x ?? "").trim()).filter(Boolean)
      : typeof body.botId === "string" && body.botId.trim()
        ? [body.botId.trim()]
        : [];
    const message = typeof body.message === "string" ? body.message : "";
    const groupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : undefined;
    const hopDepth = typeof body.hopDepth === "number" && Number.isFinite(body.hopDepth) ? body.hopDepth : undefined;

    const result = createAssignments(store, {
      parentThreadId,
      fromBotId,
      botIds,
      message,
      groupId,
      hopDepth,
    });
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  if (method === "POST" && pathname === "/api/internal/collab/spawn-workers") {
    const parentThreadId = typeof body.parentThreadId === "string" ? body.parentThreadId.trim() : "";
    const fromBotId = typeof body.fromBotId === "string" ? body.fromBotId.trim() : "";
    const workers = Array.isArray(body.workers) ? (body.workers as SpawnWorkerSpec[]) : [];
    const mode =
      body.mode === "solo" || body.mode === "parallel" || body.mode === "self_claim" || body.mode === "blind"
        ? (body.mode as WorkflowExecutionMode)
        : undefined;
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
    const specEnabled = typeof body.specEnabled === "boolean" ? body.specEnabled : undefined;
    const approvalRequired = typeof body.approvalRequired === "boolean" ? body.approvalRequired : undefined;
    const approved = typeof body.approved === "boolean" ? body.approved : undefined;
    const taskLineId = typeof body.taskLineId === "string" && body.taskLineId.trim() ? body.taskLineId.trim() : undefined;
    const steps = Array.isArray(body.steps) ? (body.steps as LiveTaskCardPayload["steps"]) : undefined;
    const claimTasks = Array.isArray(body.claimTasks) ? (body.claimTasks as SpawnClaimTaskInput[]) : undefined;
    const modelTier = typeof body.modelTier === "string" && body.modelTier.trim() ? (body.modelTier.trim() as SpawnWorkersInput["modelTier"]) : undefined;
    const domain = typeof body.domain === "string" && body.domain.trim() ? (body.domain.trim() as SpawnWorkersInput["domain"]) : undefined;
    const hopDepth = typeof body.hopDepth === "number" && Number.isFinite(body.hopDepth) ? body.hopDepth : undefined;
    const triggerAsync = typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined;

    const result = spawnWorkers(store, {
      parentThreadId,
      fromBotId,
      workers,
      mode,
      title,
      specEnabled,
      approvalRequired,
      approved,
      taskLineId,
      steps,
      claimTasks,
      modelTier,
      domain,
      hopDepth,
      triggerAsync,
    });
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  const patchTaskCardParams = method === "PATCH" ? matchPath(pathname, "/api/task-cards/:taskLineId") : null;
  if (patchTaskCardParams?.taskLineId) {
    const res = patchLiveTaskCard(store, patchTaskCardParams.taskLineId, {
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(body.mode === "solo" || body.mode === "parallel" || body.mode === "self_claim" || body.mode === "blind"
        ? { mode: body.mode as WorkflowExecutionMode }
        : {}),
      ...(typeof body.specEnabled === "boolean" ? { specEnabled: body.specEnabled } : {}),
      ...(Array.isArray(body.steps) ? { steps: body.steps as LiveTaskCardPayload["steps"] } : {}),
      ...(Array.isArray(body.workers) ? { workers: body.workers as LiveTaskWorkerSlot[] } : {}),
      ...(body.claimPool && typeof body.claimPool === "object"
        ? { claimPool: body.claimPool as LiveTaskCardPayload["claimPool"] }
        : {}),
    });
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  const approveTaskCardParams = method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/approve") : null;
  if (approveTaskCardParams?.taskLineId) {
    const triggerAsync = typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined;
    const res = approveLiveTaskCard(store, approveTaskCardParams.taskLineId, { triggerAsync });
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  const cancelTaskCardParams = method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/cancel") : null;
  if (cancelTaskCardParams?.taskLineId) {
    const res = cancelLiveTaskCard(store, cancelTaskCardParams.taskLineId);
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  const rewritePromptParams =
    method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/rewrite-prompt") : null;
  if (rewritePromptParams?.taskLineId) {
    const draftText = typeof body.draft === "string" ? body.draft.trim() : "";
    if (!draftText) {
      return { handled: true, status: 400, payload: { ok: false, error: "draft 不能为空" } };
    }
    const extraCtx = typeof body.context === "string" ? body.context.trim() : "";
    const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
    const snap = store.getSnapshot();
    const tl = (snap.taskLines ?? []).find((t) => t.id === rewritePromptParams.taskLineId);
    const bot =
      (requestedBotId ? snap.bots.find((b) => b.id === requestedBotId) : undefined) ??
      (tl?.leadBotId ? snap.bots.find((b) => b.id === tl.leadBotId) : undefined) ??
      snap.bots[0];

    const fallbackRewrite = () => {
      const cleaned = draftText.replace(/\s+/g, " ").trim();
      const ctxLine = extraCtx ? `\n背景约束：${extraCtx.slice(0, 300)}` : "";
      return `目标：${cleaned}${ctxLine}\n执行要求：\n1. 明确范围与边界条件，先核实相关文件与现状。\n2. 直接产出可落地的修改或结构化结论，并附验证结果。`;
    };

    const isTestMode = process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST);
    if (isTestMode || !bot) {
      return { handled: true, status: 200, payload: { ok: true, rewritten: fallbackRewrite() } };
    }

    const rewriteInstruction = [
      "请将以下用户的粗略草稿改写为清晰、具体、可直接交给 AI 执行代理的中文执行指令（只输出改写后的指令正文，不要寒暄或解释）：",
      extraCtx ? `\n[上下文]\n${extraCtx.slice(0, 1200)}` : "",
      `\n[用户草稿]\n${draftText}`,
    ]
      .filter(Boolean)
      .join("\n");

    try {
      const out = (
        await runSinglePrompt(store, {
          bot,
          systemContext: "",
          userPrompt: rewriteInstruction,
          rawPromptMode: true,
          disableCollabMcp: true,
        })
      ).trim();
      return { handled: true, status: 200, payload: { ok: true, rewritten: out || fallbackRewrite() } };
    } catch {
      return { handled: true, status: 200, payload: { ok: true, rewritten: fallbackRewrite() } };
    }
  }

  const adoptBlindParams =
    method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/adopt-blind") : null;
  if (adoptBlindParams?.taskLineId) {
    const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
    const res = adoptBlindContender(store, adoptBlindParams.taskLineId, workerId);
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  const delModelLabRunParams = method === "DELETE" ? matchPath(pathname, "/api/model-lab/runs/:id") : null;
  if (delModelLabRunParams?.id) {
    const deleted = deleteModelLabRun(store.dataDir, delModelLabRunParams.id);
    if (!deleted) {
      return { handled: true, status: 404, payload: { ok: false, error: `Model Lab run not found: ${delModelLabRunParams.id}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, id: delModelLabRunParams.id } };
  }

  if (method === "PUT" && pathname === "/api/model-lab/tier-routing") {
    const config = saveModelTierRouting(store, body);
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (method === "POST" && pathname === "/api/model-lab/tier-routing/reset") {
    const config = resetModelTierRouting(store);
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (method === "POST" && pathname === "/api/internal/collab/post-to-room") {
    const fromBotId = typeof body.fromBotId === "string" ? body.fromBotId.trim() : "";
    const roomIdOrName = typeof body.roomIdOrName === "string" ? body.roomIdOrName.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!roomIdOrName || !message) {
      return { handled: true, status: 400, payload: { ok: false, error: "roomIdOrName 和 message 不能为空" } };
    }

    const snap = store.getSnapshot();
    const fromBot = snap.bots.find(
      (b) => b.id === fromBotId || b.name.trim().toLowerCase() === fromBotId.toLowerCase(),
    );
    const needle = roomIdOrName.toLowerCase();
    const targetGroup = snap.groups.find(
      (g) =>
        g.id === roomIdOrName ||
        g.threadId === roomIdOrName ||
        g.name.trim().toLowerCase() === needle,
    );
    if (!targetGroup) {
      return { handled: true, status: 404, payload: { ok: false, error: `未找到目标群聊: ${roomIdOrName}` } };
    }

    if (fromBot) {
      const dispatchRes = dispatchBotToThread(store, {
        fromBotId: fromBot.id,
        targetGroupId: targetGroup.id,
        text: message,
        workMode: "chat",
      });
      if (dispatchRes.ok) {
        return { handled: true, status: 200, payload: dispatchRes };
      }
      // Allow internal collab posting even if bot is not yet listed in group.memberBotIds
      const now = Date.now();
      const posted = store.mutate("collab_posted_to_room", (draft, helpers) => {
        const msg: Message = {
          id: makeId("msg"),
          threadId: targetGroup.threadId,
          role: "bot",
          senderBotId: fromBot.id,
          senderName: fromBot.name,
          kind: "text",
          text: message,
          createdAt: now,
        };
        (draft.messagesByThread[targetGroup.threadId] ??= []).push(msg);
        const thread = draft.threads.find((t) => t.id === targetGroup.threadId);
        if (thread) {
          thread.hidden = false;
          thread.lastMessagePreview = message.slice(0, 120);
          thread.lastMessageAt = now;
        }
        helpers.emitMessage(msg);
        return msg;
      });
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          threadId: targetGroup.threadId,
          groupId: targetGroup.id,
          groupName: targetGroup.name,
          message: posted,
        },
      };
    }

    return { handled: true, status: 404, payload: { ok: false, error: `未找到发送者 Bot: ${fromBotId}` } };
  }

  if (method === "POST" && pathname === "/api/internal/collab/propose-plan") {
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const botId = typeof body.botId === "string" ? body.botId.trim() : "";
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "执行方案确认";
    const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : title;
    const steps = Array.isArray(body.steps)
      ? body.steps.map((s) => String(s ?? "").trim()).filter(Boolean)
      : [];
    const dispatches = Array.isArray(body.dispatches)
      ? body.dispatches
          .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
          .map((d) => ({
            botName: String(d.botName ?? "").trim(),
            ...(typeof d.model === "string" && d.model.trim() ? { model: d.model.trim() } : {}),
            task: String(d.task ?? "").trim(),
          }))
          .filter((d) => d.botName && d.task)
      : undefined;

    if (!threadId) {
      return { handled: true, status: 400, payload: { ok: false, error: "threadId 不能为空" } };
    }

    const created = store.mutate("execution_plan_proposed", (snap, helpers) => {
      const bot =
        snap.bots.find((b) => b.id === botId || b.name.trim().toLowerCase() === botId.toLowerCase()) ??
        snap.bots[0];
      if (!bot) throw new Error(`Bot not found: ${botId}`);

      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "execution_plan",
        surface: "file_share",
        targetName: title,
        actionSummary: summary,
      });
      if (steps.length > 0) {
        cardRes.card.planSteps = steps;
      }
      if (dispatches && dispatches.length > 0) {
        cardRes.card.planDispatches = dispatches;
      }
      for (const tl of snap.taskLines ?? []) {
        if (tl.threadId === threadId && tl.status === "running") {
          tl.status = "waiting_user";
          tl.updatedAt = Date.now();
        }
      }
      return { ok: true, actionCard: cardRes.card, message: cardRes.message, needsYou: cardRes.needsYou, botId: bot.id };
    });

    notifyAssignmentOutcome(store, {
      targetThreadId: threadId,
      botId: created.botId,
      status: "waiting_user",
      summary: `等待用户确认执行方案：${title}`,
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        actionCard: created.actionCard,
        message: created.message,
        needsYou: created.needsYou,
      },
    };
  }

  const patchWorkflowParams = method === "PATCH" ? matchPath(pathname, "/api/workflows/:id") : null;
  if (patchWorkflowParams?.id) {
    const wfId = patchWorkflowParams.id;
    const updated = store.mutate("workflow_patched", (snap) => {
      const wf = (snap.workflows ?? []).find((w) => w.id === wfId);
      if (!wf) return null;
      if (typeof body.name === "string" && body.name.trim()) wf.name = body.name.trim();
      if (typeof body.description === "string") wf.description = body.description;
      if ("groupId" in body) {
        wf.groupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
      }
      if (typeof body.requirePlanApproval === "boolean") {
        wf.requirePlanApproval = body.requirePlanApproval;
      }
      wf.updatedAt = Date.now();
      return wf;
    });
    if (!updated) {
      return { handled: true, status: 404, payload: { ok: false, error: `Workflow not found: ${wfId}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, workflow: updated } };
  }

  const patchCoreWfParams = method === "PATCH" ? matchPath(pathname, "/api/core-workflows/:id") : null;
  if (patchCoreWfParams?.id) {
    const rhythmId = patchCoreWfParams.id;
    const updated = store.mutate("core_workflow_patched", (snap) => {
      const rhythm = (snap.coreWorkflows ?? []).find((r) => r.id === rhythmId);
      if (!rhythm) return null;
      if (typeof body.name === "string" && body.name.trim()) rhythm.name = body.name.trim();
      if (typeof body.description === "string") rhythm.description = body.description;
      if (typeof body.workMode === "string" && body.workMode.trim()) {
        rhythm.workMode = body.workMode.trim() as typeof rhythm.workMode;
      }
      if (body.specSplit === "auto" || body.specSplit === "off" || body.specSplit === "on") {
        rhythm.specSplit = body.specSplit;
      }
      if (rhythm.workMode === "self_claim") {
        rhythm.specSplit = "on";
      }
      if (body.approvalMode === "auto" || body.approvalMode === "off" || body.approvalMode === "on") {
        rhythm.approvalMode = body.approvalMode;
      }
      if (typeof body.modelTier === "string" && body.modelTier.trim()) {
        rhythm.modelTier = body.modelTier.trim() as typeof rhythm.modelTier;
      }
      if (typeof body.effortLevel === "string" && body.effortLevel.trim()) {
        rhythm.effortLevel = body.effortLevel.trim() as typeof rhythm.effortLevel;
        rhythm.defaultEffort = rhythm.effortLevel!;
      } else if (typeof body.defaultEffort === "string" && body.defaultEffort.trim()) {
        rhythm.defaultEffort = body.defaultEffort.trim() as typeof rhythm.defaultEffort;
      }
      if (typeof body.dispatchStrategy === "string" && body.dispatchStrategy.trim()) {
        rhythm.dispatchStrategy = body.dispatchStrategy.trim() as typeof rhythm.dispatchStrategy;
      }
      if (typeof body.execution === "string" && body.execution.trim()) {
        rhythm.execution = body.execution.trim() as typeof rhythm.execution;
      }
      if (typeof body.verification === "string" && body.verification.trim()) {
        rhythm.verification = body.verification.trim() as typeof rhythm.verification;
      }
      if (typeof body.verifierModel === "string") {
        rhythm.verifierModel = body.verifierModel.trim() || "auto";
      }
      if (typeof body.requirePlanApproval === "boolean") {
        rhythm.requirePlanApproval = body.requirePlanApproval;
      }
      rhythm.updatedAt = Date.now();
      return rhythm;
    });
    if (!updated) {
      return { handled: true, status: 404, payload: { ok: false, error: `Core workflow not found: ${rhythmId}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, coreWorkflow: updated } };
  }

  return { handled: false };
}
