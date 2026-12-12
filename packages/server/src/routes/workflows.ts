import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { LiveTaskCardPayload, LiveTaskCardPhase, Message, ModuleRoutingRule } from "@3pace/shared";
import { saveModelDomainPrefs, syncArtificialAnalysisScoreboard } from "../ai/aa-sync.ts";
import { resolveThreadExecutionWorkspace } from "../ai/mcp-bridge.ts";
import { resolveRequestActor } from "../vault/doc-access.ts";
import { saveAaApiKey } from "../ai/engines.ts";
import { type ModelLabArenaInput, runModelLabArena, activeRunRequester } from "../ai/runner.ts";
import { executeGreenlightedPlanForBot, pushMessageToP2pIfRegistered, stopThreadAndClearQueues, unlockThreadOneShotGreenlight } from "../chat-engine.ts";
import { handleEntityMutations } from "../crud-handlers.ts";
import { type ThreePaceStore } from "../db.ts";
import { type ExportSelectionOptions, buildSelectiveRedactedExport } from "../fs-ops.ts";
import { buildRealWorkflowAgentExecutorForStore } from "../routes-ext.ts";
import { composioToolkitsApiBase, getComposioStatus, loadComposioConfig, relayComposioMcp } from "../runtime/composio.ts";
import { buildHtmlEmailWithSignature, resolveEffectiveMailSignature } from "../runtime/mail-hub.ts";
import { registerP2pAndMiniAppRoutes } from "../routes-p2p-miniapp.ts";
import { normalizeInboxItemBucket } from "../runtime/assistant-heartbeat.ts";
import { type RemoteAccessConfig } from "../runtime/remote-access.ts";
import { MCP_SESSION_HEADER, resolveToolInvokeCaller } from "../runtime/mcp-session.ts";
import { executeRoutineNow } from "../runtime/scheduler.ts";
import { controlThreadLoop } from "../runtime/loop-engine.ts";
import { cancelWakeup, createWakeup, fireWakeupNow, listWakeups } from "../runtime/wakeups.ts";
import { resolveWorkflowApprovalGate } from "../runtime/workflow-compiler.ts";
import { getWorkflowNetRun, listWorkflowNetRuns, resolveWorkflowNetGate } from "../runtime/workflow-net.ts";
import { requestMacPermission } from "../system-permissions.ts";
import { type ToolInvokeInput, findActiveBubbleAnchorMessage, invokeBrowserToolAsync, invokeRegisteredTool, invokeRenderPdfTemplateAsync, invokeShellExecAsync } from "../tool-registry.ts";
import { matchPath, sendJson } from "./http.ts";
import { isThreadRemovedByPeer, messageSenderForRequest } from "./files.ts";

export interface WorkflowsRouteCtx {
  store: ThreePaceStore;
  crud: ReturnType<typeof handleEntityMutations>;
  p2pMiniApp: ReturnType<typeof registerP2pAndMiniAppRoutes>;
  remoteAccessCfg: RemoteAccessConfig;
}

async function executeComposioMailTool(
  store: ThreePaceStore,
  appSlug: string,
  toolSlug: string,
  toolArgs: Record<string, unknown>,
  preferredAccountId?: string,
): Promise<{ ok: boolean; connected: boolean; data?: unknown; error?: string }> {
  const TIMEOUT_MS = 8_000;
  const status = await Promise.race([
    getComposioStatus(store),
    new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), TIMEOUT_MS);
      t.unref?.();
    }),
  ]);
  if (!status || !status.configured) {
    return { ok: false, connected: false, error: `Composio 未配置，无法调用 ${appSlug}` };
  }
  const targetApp = status.apps.find((a) => a.slug === appSlug);
  if (!targetApp || !targetApp.connected) {
    return { ok: false, connected: false, error: `Composio ${appSlug} 未连接，请先在「连接应用」中授权 ${appSlug}` };
  }

  const cfg = loadComposioConfig(store);
  const apiKey = cfg.apiKey?.trim() || process.env.COMPOSIO_API_KEY?.trim() || "";
  const activeAcc =
    (preferredAccountId
      ? targetApp.accounts.find(
          (a) => a.id === preferredAccountId || a.connectedAccountId === preferredAccountId,
        )
      : undefined) ??
    targetApp.accounts.find((a) => a.status === "connected") ??
    targetApp.accounts[0];
  const userId = activeAcc?.userId || cfg.userId;
  const connectedAccountId = activeAcc?.connectedAccountId || undefined;

  let lastError = "";
  if (apiKey) {
    try {
      const executeUrl = `${composioToolkitsApiBase()}/tools/execute/${encodeURIComponent(toolSlug)}`;
      const res = await fetch(executeUrl, {
        method: "POST",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          user_id: userId,
          ...(connectedAccountId ? { connected_account_id: connectedAccountId } : {}),
          arguments: toolArgs,
        }),
      });
      const text = await res.text();
      let parsed: unknown = {};
      if (text.trim()) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text.slice(0, 300) };
        }
      }
      if (res.ok) {
        const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
        if (obj?.successful === false || (typeof obj?.error === "string" && obj.error.trim())) {
          lastError = String(obj.error ?? `Composio ${appSlug} tool returned unsuccessful`);
        } else {
          return { ok: true, connected: true, data: parsed };
        }
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  try {
    const rpcRes = await Promise.race([
      relayComposioMcp(store, {
        jsonrpc: "2.0",
        id: `sig_${toolSlug}_${Date.now()}`,
        method: "tools/call",
        params: {
          name: toolSlug,
          arguments: toolArgs,
        },
      }),
      new Promise<never>((_, reject) => {
        const t = setTimeout(() => reject(new Error("Composio MCP timeout")), TIMEOUT_MS);
        t.unref?.();
      }),
    ]);
    const rpcObj = rpcRes && typeof rpcRes === "object" ? (rpcRes as Record<string, unknown>) : null;
    if (rpcObj?.error) {
      const errDetail =
        typeof rpcObj.error === "string"
          ? rpcObj.error
          : typeof (rpcObj.error as Record<string, unknown>).message === "string"
            ? String((rpcObj.error as Record<string, unknown>).message)
            : "MCP tool error";
      return { ok: false, connected: true, error: errDetail };
    }
    return { ok: true, connected: true, data: rpcRes };
  } catch (err) {
    const mcpErr = err instanceof Error ? err.message : String(err);
    return { ok: false, connected: true, error: lastError || mcpErr };
  }
}

function extractComposioSentMessageId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.messageId,
    obj.message_id,
    obj.id,
    (obj.data as Record<string, unknown> | undefined)?.messageId,
    (obj.data as Record<string, unknown> | undefined)?.message_id,
    (obj.data as Record<string, unknown> | undefined)?.id,
    (obj.result as Record<string, unknown> | undefined)?.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return null;
}

export async function handleWakeupSkillGetRoutes(
  ctx: WorkflowsRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  const { store, remoteAccessCfg } = ctx;
  let params: Record<string, string> | null = null;

  if (method === "GET" && pathname === "/api/wakeups") {
    const threadId = url.searchParams.get("threadId") || undefined;
    sendJson(res, 200, { ok: true, wakeups: listWakeups(store, threadId) });
    return true;
  }

  if (
    method === "GET" &&
    ((params = matchPath(pathname, "/api/internal/skills/:skillId")) ||
      (params = matchPath(pathname, "/api/skills/:skillId")))
  ) {
    const snapRO = store.getSnapshotReadOnly();
    const skillActor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
    if (skillActor.untrusted) {
      sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能读取技能详情" });
      return true;
    }
    const key = (params.skillId ?? "").trim();
    const skills = snapRO.skills ?? [];
    const skill =
      skills.find((s) => s.id === key) ??
      skills.find((s) => s.slug.toLowerCase() === key.toLowerCase());
    if (!skill) {
      sendJson(res, 404, { ok: false, error: `Skill not found: ${key}` });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      skill,
      id: skill.id,
      name: skill.name,
      slug: skill.slug,
      description: skill.description ?? "",
      contentMd: skill.contentMd ?? "",
    });
    return true;
  }

  return false;
}

export async function handleWakeupLoopRoutes(
  ctx: WorkflowsRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, p2pMiniApp, remoteAccessCfg } = ctx;
  void req;
  void url;
  void remoteAccessCfg;
  let params: Record<string, string> | null = null;

  if (method === "POST" && pathname === "/api/wakeups") {
    const created = createWakeup(store, {
      threadId: typeof body.threadId === "string" ? body.threadId : "",
      subscriberBotId: typeof body.subscriberBotId === "string" ? body.subscriberBotId : "",
      triggerKind: body.triggerKind as Parameters<typeof createWakeup>[1]["triggerKind"],
      targetBotId: typeof body.targetBotId === "string" ? body.targetBotId : null,
      targetProcessId: typeof body.targetProcessId === "string" ? body.targetProcessId : null,
      targetFilePath: typeof body.targetFilePath === "string" ? body.targetFilePath : null,
      triggerAt: typeof body.triggerAt === "number" ? body.triggerAt : null,
      delaySeconds: typeof body.delaySeconds === "number" ? body.delaySeconds : null,
      instruction: typeof body.instruction === "string" ? body.instruction : "",
      createdBy: body.createdBy === "bot" ? "bot" : "user",
      cardMessageId: typeof body.cardMessageId === "string" ? body.cardMessageId : null,
    });
    sendJson(res, created.ok ? 200 : 400, created);
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/wakeups/:wakeupId/fire"))) {
    const fired = fireWakeupNow(
      store,
      params.wakeupId!,
      typeof body.triggerSummary === "string" ? body.triggerSummary : undefined,
    );
    sendJson(res, fired.ok ? 200 : 404, fired);
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/wakeups/:wakeupId"))) {
    const cancelled = cancelWakeup(store, params.wakeupId!);
    sendJson(res, cancelled.ok ? 200 : 404, cancelled);
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/loop/control"))) {
    const action = String(body.action ?? "").trim();
    if (action !== "pause" && action !== "resume" && action !== "stop") {
      sendJson(res, 400, { ok: false, error: "action 必须是 pause / resume / stop" });
      return true;
    }
    const controlled = controlThreadLoop(store, params.threadId!, action);
    sendJson(res, controlled.ok ? 200 : 404, controlled);
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/stop"))) {
    const threadId = params.threadId!;
    const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
    const snapBeforeStop = store.getSnapshot();
    const threadMsgs = snapBeforeStop.messagesByThread[threadId] ?? [];
    const activeRemoteBotIdsInThread = new Set<string>();
    for (const msg of threadMsgs) {
      const isActiveStreaming = (msg as typeof msg & { streaming?: boolean }).streaming === true;
      const isRunningTaskCard =
        Boolean(msg.liveTaskCard) &&
        msg.liveTaskCard!.phase !== "completed" &&
        msg.liveTaskCard!.phase !== "cancelled";
      if (isActiveStreaming || isRunningTaskCard) {
        if (msg.senderBotId) activeRemoteBotIdsInThread.add(msg.senderBotId);
        if (msg.liveTaskCard?.leadBotId) activeRemoteBotIdsInThread.add(msg.liveTaskCard.leadBotId);
      }
    }
    const targetRemoteBots = snapBeforeStop.bots.filter((b) => {
      if (b.isRemoteFriendBot !== true) return false;
      if (botId) return b.id === botId;
      const isBusyInThread =
        (b.busy === true || (b.turnPhase !== undefined && b.turnPhase !== "idle")) &&
        b.activeThreadId === threadId;
      return isBusyInThread || activeRemoteBotIdsInThread.has(b.id);
    });

    const localResult = stopThreadAndClearQueues(store, threadId, botId);

    const remoteStoppedBotIds: string[] = [];
    if (targetRemoteBots.length > 0) {
      const REMOTE_STOP_TIMEOUT_MS = 4_000;
      const settled = await Promise.allSettled(
        targetRemoteBots.map(async (remoteBot) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const stopRes = await Promise.race([
              p2pMiniApp.sync.stopRemoteBotTurn(remoteBot.id),
              new Promise<{ ok: false; status: number; error: string }>((resolve) => {
                timer = setTimeout(
                  () => resolve({ ok: false, status: 504, error: "remote stop timed out" }),
                  REMOTE_STOP_TIMEOUT_MS,
                );
                timer.unref?.();
              }),
            ]);
            return { botId: remoteBot.id, ok: Boolean(stopRes?.ok) };
          } finally {
            if (timer) clearTimeout(timer);
          }
        }),
      );
      for (const item of settled) {
        if (item.status === "fulfilled" && item.value.ok) {
          remoteStoppedBotIds.push(item.value.botId);
        }
      }
    }

    sendJson(res, 200, {
      ...localResult,
      stopped: localResult.stopped || remoteStoppedBotIds.length > 0,
      remoteStoppedBotIds,
    });
    return true;
  }

  if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/greenlight"))) {
    const threadId = params.threadId!;
    if (isThreadRemovedByPeer(store, threadId)) {
      sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法执行开工操作" });
      return true;
    }
    const autoTrigger = body.autoTrigger === true;
    const customPrompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim() : null;
    const promptField = autoTrigger || customPrompt ? { prompt: customPrompt || "按已确认的方案开工执行吧" } : {};

    const snapNow = store.getSnapshot();
    const thread = snapNow.threads.find((t) => t.id === threadId);
    const group =
      thread?.kind === "group"
        ? snapNow.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
        : undefined;
    const threadMsgs = snapNow.messagesByThread[threadId] ?? [];
    const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
    const requestedMsgId = typeof body.messageId === "string" ? body.messageId.trim() : "";

    const targetMsg =
      (requestedMsgId ? threadMsgs.find((m) => m.id === requestedMsgId) : undefined) ??
      [...threadMsgs].reverse().find((m) => m.role !== "system") ??
      threadMsgs[threadMsgs.length - 1];

    let targetBot = requestedBotId
      ? snapNow.bots.find((b) => b.id === requestedBotId)
      : undefined;
    if (!targetBot && requestedMsgId && targetMsg?.role === "bot" && targetMsg.senderBotId) {
      targetBot = snapNow.bots.find((b) => b.id === targetMsg.senderBotId);
    }
    if (!targetBot && thread?.kind === "bot_dm") {
      targetBot = snapNow.bots.find((b) => b.id === thread.targetId);
    }
    if (!targetBot && group) {
      const lastBotSpeaker = [...threadMsgs].reverse().find((m) => m.role === "bot" && m.senderBotId);
      if (lastBotSpeaker?.senderBotId) {
        targetBot = snapNow.bots.find((b) => b.id === lastBotSpeaker.senderBotId);
      }
      if (!targetBot && group.memberBotIds.length > 0) {
        targetBot = snapNow.bots.find((b) => b.id === group.memberBotIds[0]);
      }
    }

    // Composer-only unlock (no explicit botId/messageId) keeps unlock thread-wide
    // so the caller's immediate follow-up postThreadMessage consumes it.
    const isComposerOnlyUnlock = !requestedBotId && !requestedMsgId;
    const scopedBotIdForUnlock = isComposerOnlyUnlock
      ? undefined
      : (requestedBotId || (requestedMsgId ? targetBot?.id : undefined));
    const unlocked = unlockThreadOneShotGreenlight(store, threadId, scopedBotIdForUnlock);
    if (!unlocked.ok) {
      sendJson(res, 404, unlocked);
      return true;
    }

    if (!isComposerOnlyUnlock && body.wake !== false && targetBot?.isRemoteFriendBot === true) {
      void p2pMiniApp.sync
        .pushSilentWakeup({
          threadId,
          groupId: group?.id ?? null,
          messageId: targetMsg?.id ?? "",
          botId: targetBot.id,
          botName: targetBot.name,
          requestedBy: snapNow.me.id,
          requestedByName: snapNow.me.name,
          greenlight: true,
          targetOwnerNodeId: targetBot.ownerNodeId ?? null,
        })
        .catch(() => {});
      sendJson(res, 200, {
        ok: true,
        threadId,
        botId: targetBot.id,
        messageId: targetMsg?.id ?? null,
        discussionState: unlocked.discussionState,
        ...promptField,
        silentRemoteWakeup: true,
        woken: true,
      });
      return true;
    }

    if (!isComposerOnlyUnlock && body.wake !== false && targetBot && targetMsg) {
      const executionResult = executeGreenlightedPlanForBot(
        store,
        threadId,
        targetMsg.id,
        targetBot.id,
        { customPrompt },
      );
      sendJson(res, 200, {
        ok: true,
        threadId,
        botId: targetBot.id,
        messageId: targetMsg.id,
        discussionState: unlocked.discussionState,
        ...promptField,
        woken: true,
        executionResult,
        pickResult: executionResult,
      });
      return true;
    }

    sendJson(res, 200, {
      ok: true,
      threadId,
      botId: targetBot?.id ?? null,
      messageId: targetMsg?.id ?? null,
      discussionState: unlocked.discussionState,
      ...promptField,
      woken: false,
    });
    return true;
  }

  const directReplyParams = method === "POST" ? matchPath(pathname, "/api/inbox/:itemId/reply-email") : null;
  if (directReplyParams?.itemId) {
    const itemId = directReplyParams.itemId;
    const snap = store.getSnapshot();
    const existing = (snap.inbox ?? []).find((item) => item.id === itemId);
    const channelKey =
      String(existing?.sourceChannel ?? "").toLowerCase() === "outlook" ? "outlook" : "gmail";
    const activeSignature =
      resolveEffectiveMailSignature(store.dataDir, channelKey) ??
      resolveEffectiveMailSignature(store.dataDir, "gmail");

    if (existing && activeSignature) {
      const normalized = normalizeInboxItemBucket(existing);
      const meta = (existing.metadata && typeof existing.metadata === "object"
        ? existing.metadata
        : {}) as Record<string, unknown>;

      const replyBody = typeof body.body === "string" ? body.body.trim() : "";
      if (!replyBody) {
        { sendJson(res, 400, { ok: false, error: "回复正文不能为空" }); return true; }
      }

      const rawTo =
        (typeof body.to === "string" && body.to.trim() ? body.to.trim() : "") ||
        normalized.emailTo ||
        "";
      if (!rawTo) {
        { sendJson(res, 400, { ok: false, error: "收件人邮箱 (to) 不能为空，请填写有效的邮箱地址" }); return true; }
      }

      const baseSubject = (normalized.emailSubject || existing.title || "").trim();
      const replySubject =
        typeof body.subject === "string" && body.subject.trim()
          ? body.subject.trim()
          : baseSubject
            ? /^(re|回复)\s*[:：]/i.test(baseSubject)
              ? baseSubject
              : `Re: ${baseSubject}`
            : "Re: (无主题)";

      const replyThreadId =
        (typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : "") ||
        normalized.emailThreadId ||
        undefined;
      const replyMessageId =
        (typeof body.messageId === "string" && body.messageId.trim() ? body.messageId.trim() : "") ||
        normalized.emailMessageId ||
        undefined;
      const preferredAccountId =
        (typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : "") ||
        (typeof meta.accountId === "string" && meta.accountId.trim() ? meta.accountId.trim() : undefined);

      const status = await Promise.race([
        getComposioStatus(store),
        new Promise<null>((resolve) => {
          const t = setTimeout(() => resolve(null), 8_000);
          t.unref?.();
        }),
      ]);

      const gmailApp = status?.configured ? status.apps.find((a) => a.slug === "gmail" && a.connected) : undefined;
      const outlookApp = status?.configured
        ? status.apps.find((a) => a.slug === "outlook" && a.connected)
        : undefined;

      if (!gmailApp && !outlookApp) {
        { sendJson(res, 400, {
          ok: false,
          error: "未连接邮箱账号（请先在插件/集成中连接 Gmail 或 Outlook）",
        }); return true; }
      }

      const preferOutlook =
        String(existing.sourceChannel ?? "").toLowerCase() === "outlook" && Boolean(outlookApp);
      const htmlBody = buildHtmlEmailWithSignature(replyBody, activeSignature.html);

      let sentVia: string;
      let sendRes: { ok: boolean; connected: boolean; data?: unknown; error?: string };

      if (!preferOutlook && gmailApp) {
        sentVia = "composio:gmail";
        sendRes = await executeComposioMailTool(
          store,
          "gmail",
          "GMAIL_SEND_EMAIL",
          {
            recipient_email: rawTo,
            subject: replySubject,
            body: htmlBody,
            is_html: true,
            ...(replyThreadId ? { thread_id: replyThreadId } : {}),
          },
          preferredAccountId,
        );
      } else {
        sentVia = "composio:outlook";
        sendRes = await executeComposioMailTool(
          store,
          "outlook",
          "OUTLOOK_SEND_EMAIL",
          {
            to_email: rawTo,
            subject: replySubject,
            body: htmlBody,
            is_html: true,
            ...(replyMessageId ? { message_id: replyMessageId } : {}),
          },
          preferredAccountId,
        );
      }

      if (!sendRes.connected) {
        { sendJson(res, 400, {
          ok: false,
          error: "未连接邮箱账号（请先在插件/集成中连接 Gmail 或 Outlook）",
        }); return true; }
      }

      if (!sendRes.ok) {
        { sendJson(res, 502, {
          ok: false,
          error: `邮件发送失败：${sendRes.error ?? "未知错误"}`,
        }); return true; }
      }

      const sentMessageId = extractComposioSentMessageId(sendRes.data);
      const repliedAt = Date.now();
      const updatedItem = store.mutate("inbox_email_replied", (draft) => {
        const inbox = (draft.inbox ??= []);
        const target = inbox.find((i) => i.id === itemId);
        if (!target) return null;
        target.read = true;
        if (target.status === "pending") {
          target.status = "accepted";
        }
        target.metadata = {
          ...(target.metadata && typeof target.metadata === "object" ? target.metadata : {}),
          repliedAt,
          replyText: replyBody,
          replyHtml: htmlBody,
          replyTo: rawTo,
          replySubject,
          replyStatus: "done",
          sentVia,
          ...(sentMessageId ? { replyMessageId: sentMessageId } : {}),
        };
        return normalizeInboxItemBucket(structuredClone(target));
      });

      { sendJson(res, 200, {
        ok: true,
        sentVia,
        messageId: sentMessageId,
        item: updatedItem,
      }); return true; }
    }
  }

  return false;
}

export async function handleInternalNotifyWorkflowRoutes(
  ctx: WorkflowsRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, p2pMiniApp } = ctx;
  void req;
  void url;

  const actionCardResolveParams =
    method === "POST" ? matchPath(pathname, "/api/action-cards/:cardId/resolve") : null;
  if (actionCardResolveParams?.cardId) {
    const cardId = decodeURIComponent(actionCardResolveParams.cardId);
    const snapRO = store.getSnapshotReadOnly();
    let cardMessage: Message | null = null;
    for (const msgs of Object.values(snapRO.messagesByThread)) {
      const found = msgs.find((m) => m.actionCard?.id === cardId);
      if (found) {
        cardMessage = found;
        break;
      }
    }

    const cardObj = cardMessage?.actionCard as Record<string, unknown> | undefined;
    const cardMeta =
      cardObj?.metadata && typeof cardObj.metadata === "object"
        ? (cardObj.metadata as Record<string, unknown>)
        : undefined;
    const msgObj = cardMessage as unknown as Record<string, unknown> | undefined;

    const pickNonEmptyString = (...vals: unknown[]): string => {
      for (const v of vals) {
        if (typeof v === "string" && v.trim()) return v.trim();
      }
      return "";
    };

    const liveCardObj = cardMessage?.liveTaskCard as Record<string, unknown> | undefined;
    const explicitWorkflowRunId = pickNonEmptyString(
      body.workflowRunId,
      cardObj?.workflowRunId,
      cardMeta?.workflowRunId,
      msgObj?.workflowRunId,
      liveCardObj?.workflowRunId,
    );
    const explicitTaskLineId = pickNonEmptyString(
      body.taskLineId,
      cardObj?.taskLineId,
      cardMeta?.taskLineId,
      cardMessage?.liveTaskCard?.taskLineId,
    );
    const isApprovalGateCard =
      typeof cardObj?.kind === "string" && cardObj.kind.trim().toLowerCase() === "approval_gate";

    const allRuns = listWorkflowNetRuns(store);
    const targetRun =
      allRuns.find((r) => r.status === "waiting_gate" && r.pendingGateCardId === cardId) ??
      (explicitWorkflowRunId ? getWorkflowNetRun(store, explicitWorkflowRunId) : null) ??
      (isApprovalGateCard && cardMessage?.threadId
        ? allRuns.find((r) => r.status === "waiting_gate" && r.threadId === cardMessage!.threadId) ?? null
        : null);

    if (targetRun || explicitWorkflowRunId || isApprovalGateCard) {
      const rawResolution = String(body.resolution ?? body.decision ?? body.status ?? "approved_once")
        .trim()
        .toLowerCase();
      const isDenied =
        rawResolution === "denied" ||
        rawResolution === "reject" ||
        rawResolution === "rejected" ||
        rawResolution === "cancel" ||
        rawResolution === "cancelled";
      const gateDecision: "approve" | "reject" = isDenied ? "reject" : "approve";
      const cardFinalStatus: "approved_once" | "denied" = isDenied ? "denied" : "approved_once";
      const comment = typeof body.comment === "string" ? body.comment : undefined;

      const markCardResolvedInStore = () => {
        store.mutate("workflow_approval_gate_card_resolved", (draft) => {
          const now = Date.now();
          for (const msgs of Object.values(draft.messagesByThread)) {
            for (const m of msgs) {
              if (m.actionCard?.id === cardId && m.actionCard.status === "pending") {
                m.actionCard.status = cardFinalStatus;
                m.actionCard.resolvedAt = now;
              }
            }
          }
          if (Array.isArray(draft.needsYou)) {
            draft.needsYou = draft.needsYou.filter((n) => n.actionCardId !== cardId);
          }
        });
      };

      if (targetRun) {
        const ws = resolveThreadExecutionWorkspace(store.getSnapshot(), targetRun.threadId ?? undefined);
        const executor = buildRealWorkflowAgentExecutorForStore(store, body.dryRun === true);
        const gateRes = await resolveWorkflowNetGate(store, targetRun.id, {
          decision: gateDecision,
          ...(comment !== undefined ? { comment } : {}),
          ...(typeof body.dryRun === "boolean" ? { dryRun: body.dryRun } : {}),
          ...(ws.cwd ? { cwd: ws.cwd } : {}),
          ...(executor ? { executeAgentNode: executor } : {}),
        });
        if (gateRes.ok) {
          markCardResolvedInStore();
        }
        sendJson(res, gateRes.status ?? (gateRes.ok ? 200 : 400), {
          ok: gateRes.ok,
          workflowRunId: targetRun.id,
          workflowNetRun: gateRes.run,
          ...(gateRes.error ? { error: gateRes.error } : {}),
        });
        return true;
      }

      if (explicitTaskLineId) {
        const tlGateRes = resolveWorkflowApprovalGate(store, explicitTaskLineId, {
          decision: isDenied ? "rework" : "approve",
          ...(comment ? { feedback: comment } : {}),
        });
        if (tlGateRes.ok) {
          markCardResolvedInStore();
        }
        sendJson(res, tlGateRes.status ?? (tlGateRes.ok ? 200 : 400), tlGateRes);
        return true;
      }

      sendJson(res, 404, {
        ok: false,
        error: explicitWorkflowRunId
          ? `Workflow Net run not found: ${explicitWorkflowRunId}`
          : `Workflow approval gate target not found for action card: ${cardId}`,
      });
      return true;
    }
  }

  if (method === "POST" && (pathname === "/api/internal/notify" || pathname === "/api/notifiers/send")) {
    const rawText = typeof body.text === "string" ? body.text : "";
    if (!rawText.trim()) {
      sendJson(res, 400, { ok: false, error: "text is required" });
      return true;
    }
    const rawThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const rawGroupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
    const rawGroupName = typeof body.groupName === "string" ? body.groupName.trim() : "";
    const rawTarget = typeof body.target === "string" ? body.target.trim() : "";
    const senderName =
      typeof body.senderName === "string" && body.senderName.trim() ? body.senderName.trim() : "通知器";
    const notifierBadge =
      typeof body.badge === "string" && body.badge.trim() ? body.badge.trim() : "通知器";
    const notifierColor =
      typeof body.color === "string" && body.color.trim() ? body.color.trim() : null;
    const senderAvatarUrl =
      typeof body.avatarUrl === "string" && body.avatarUrl.trim() ? body.avatarUrl.trim() : null;
    const notifyTarget =
      body.notifyTarget === "owner_only" ||
      body.notifyTarget === "room_all" ||
      body.notifyTarget === "specific_members"
        ? body.notifyTarget
        : undefined;
    const notifyMemberIds = Array.isArray(body.notifyMemberIds)
      ? Array.from(
          new Set(
            body.notifyMemberIds
              .map((id) => (typeof id === "string" ? id.trim() : ""))
              .filter((id) => id.length > 0),
          ),
        )
      : [];

    const notifyOutcome = store.mutate("notifier_message", (snap, helpers) => {
      const now = Date.now();
      const makeNotifierMsg = (tid: string): Message => ({
        id: `msg_notify_${crypto.randomBytes(6).toString("hex")}`,
        threadId: tid,
        role: "bot",
        kind: "text",
        isNotifier: true,
        senderName,
        notifierBadge,
        notifierColor,
        senderAvatarUrl,
        text: rawText,
        createdAt: now,
      });
      const pushOwnerInbox = () => {
        const inbox = (snap.inbox ??= []);
        inbox.unshift({
          id: `inb_notify_${crypto.randomBytes(6).toString("hex")}`,
          kind: "script_routine_alert",
          title: senderName,
          body: rawText,
          summary: rawText.trim().slice(0, 180),
          fromNodeId: "local_notifier",
          fromName: senderName,
          status: "info",
          read: false,
          bucket: "reminders",
          sourceChannel: "internal",
          createdAt: now,
          metadata: { notifyTarget: notifyTarget ?? "owner_only" },
        });
        if (inbox.length > 5000) inbox.length = 5000;
      };

      if (notifyTarget === "owner_only") {
        pushOwnerInbox();
        const assistantBot =
          (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
          snap.bots.find((b) => !b.isRemoteFriendBot) ??
          snap.bots[0];
        const ownerDm = assistantBot
          ? snap.threads.find((t) => t.id === assistantBot.dmThreadId)
          : snap.threads.find((t) => t.kind === "bot_dm");
        if (ownerDm) {
          const msg = makeNotifierMsg(ownerDm.id);
          (snap.messagesByThread[ownerDm.id] ??= []).push(msg);
          ownerDm.hidden = false;
          ownerDm.lastMessagePreview = rawText.trim().slice(0, 120);
          ownerDm.lastMessageAt = Math.max(ownerDm.lastMessageAt || 0, now);
          helpers.emitMessage(msg);
          return { ok: true as const, threadId: ownerDm.id, message: msg, p2pMessages: [] as Message[] };
        }
        return {
          ok: true as const,
          threadId: "inbox",
          message: makeNotifierMsg("inbox"),
          p2pMessages: [] as Message[],
        };
      }

      if (notifyTarget === "specific_members") {
        const wanted = new Set(notifyMemberIds.map((m) => m.toLowerCase()));
        const matchedThreadIds: string[] = [];
        const seen = new Set<string>();
        for (const friend of snap.friends ?? []) {
          const matched =
            wanted.has(friend.id.toLowerCase()) ||
            wanted.has(friend.irohNodeId.toLowerCase()) ||
            wanted.has(friend.dmThreadId.toLowerCase()) ||
            wanted.has(friend.name.trim().toLowerCase());
          if (matched && friend.dmThreadId && !seen.has(friend.dmThreadId)) {
            if (snap.threads.some((t) => t.id === friend.dmThreadId)) {
              seen.add(friend.dmThreadId);
              matchedThreadIds.push(friend.dmThreadId);
            }
          }
        }
        if (matchedThreadIds.length > 0) {
          const delivered: Message[] = [];
          for (const tid of matchedThreadIds) {
            const thread = snap.threads.find((t) => t.id === tid);
            if (!thread) continue;
            const msg = makeNotifierMsg(tid);
            (snap.messagesByThread[tid] ??= []).push(msg);
            thread.hidden = false;
            thread.lastMessagePreview = rawText.trim().slice(0, 120);
            thread.lastMessageAt = Math.max(thread.lastMessageAt || 0, now);
            helpers.emitMessage(msg);
            delivered.push(msg);
          }
          return {
            ok: true as const,
            threadId: delivered[0]!.threadId,
            message: delivered[0]!,
            p2pMessages: delivered,
          };
        }
        // Fallback to owner inbox if no member DM matched (never broadcast to group peers)
        pushOwnerInbox();
        return {
          ok: true as const,
          threadId: "inbox",
          message: makeNotifierMsg("inbox"),
          p2pMessages: [] as Message[],
        };
      }

      const resolveTargetThread = () => {
        if (rawThreadId) {
          const byId = snap.threads.find((t) => t.id === rawThreadId);
          if (byId) return byId;
        }
        if (rawGroupId) {
          const group = snap.groups.find((g) => g.id === rawGroupId);
          if (group) {
            const byGroupThread = snap.threads.find((t) => t.id === group.threadId || t.targetId === group.id);
            if (byGroupThread) return byGroupThread;
          }
          const directByGroup = snap.threads.find((t) => t.kind === "group" && t.targetId === rawGroupId);
          if (directByGroup) return directByGroup;
        }
        const nameCandidate = rawGroupName || rawTarget;
        if (nameCandidate) {
          // Exact threadId / groupId match when passed via `target`
          const exactThread = snap.threads.find((t) => t.id === nameCandidate);
          if (exactThread) return exactThread;
          const exactGroup = snap.groups.find((g) => g.id === nameCandidate);
          if (exactGroup) {
            const byGroupThread = snap.threads.find((t) => t.id === exactGroup.threadId || t.targetId === exactGroup.id);
            if (byGroupThread) return byGroupThread;
          }
          const lower = nameCandidate.toLowerCase();
          const groupByName =
            snap.groups.find((g) => g.name.trim().toLowerCase() === lower) ??
            snap.groups.find((g) => g.name.trim().toLowerCase().includes(lower));
          if (groupByName) {
            const byGroupThread = snap.threads.find((t) => t.id === groupByName.threadId || t.targetId === groupByName.id);
            if (byGroupThread) return byGroupThread;
          }
          const threadByTitle =
            snap.threads.find((t) => t.title.trim().toLowerCase() === lower) ??
            snap.threads.find((t) => t.title.trim().toLowerCase().includes(lower));
          if (threadByTitle) return threadByTitle;
        }
        return null;
      };

      const targetThread = resolveTargetThread();
      if (!targetThread) {
        return { ok: false as const, error: "Target thread or group not found" };
      }

      const msg = makeNotifierMsg(targetThread.id);
      const list = (snap.messagesByThread[targetThread.id] ??= []);
      list.push(msg);
      targetThread.hidden = false;
      targetThread.lastMessagePreview = rawText.trim().slice(0, 120);
      targetThread.lastMessageAt = Math.max(targetThread.lastMessageAt || 0, now);
      helpers.emitMessage(msg);
      return { ok: true as const, threadId: targetThread.id, message: msg, p2pMessages: [msg] };
    });

    if (!notifyOutcome.ok) {
      sendJson(res, 404, notifyOutcome);
      return true;
    }
    // Sync to P2P peers only for room_all / specific_members (never for owner_only)
    for (const p2pMsg of notifyOutcome.p2pMessages) {
      pushMessageToP2pIfRegistered(store, p2pMsg.threadId, p2pMsg);
    }
    // NOTE: By default (triggerMentionWakeup !== true), NEVER wakes any AI bot (0 AI, 0 token cost).
    sendJson(res, 200, {
      ok: true,
      threadId: notifyOutcome.threadId,
      message: notifyOutcome.message,
    });
    return true;
  }

  if (method === "POST" && (pathname === "/api/internal/workflow-progress" || pathname === "/api/workflow-progress")) {
    const op = typeof body.op === "string" ? body.op.trim().toLowerCase() : "";
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    if (!threadId) {
      sendJson(res, 400, { ok: false, error: "threadId is required" });
      return true;
    }
    if (op !== "start" && op !== "step" && op !== "gate" && op !== "finish") {
      sendJson(res, 400, { ok: false, error: `Unsupported workflow-progress op: ${op || "(empty)"}` });
      return true;
    }
    const now = Date.now();
    const normalizeStepStatus = (raw: unknown): "pending" | "running" | "done" | "blocked" => {
      const s = String(raw ?? "").trim().toLowerCase();
      if (s === "running" || s === "in_progress") return "running";
      if (s === "done" || s === "completed" || s === "success") return "done";
      if (s === "blocked" || s === "failed" || s === "error") return "blocked";
      return "pending";
    };

    const outcome = store.mutate("workflow_progress_update", (snap, helpers) => {
      const msgs = (snap.messagesByThread[threadId] ??= []);
      const requestedTaskLineId =
        typeof body.taskLineId === "string" && body.taskLineId.trim() ? body.taskLineId.trim() : "";
      const requestedBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : "";
      const bot =
        (requestedBotId ? snap.bots.find((b) => b.id === requestedBotId) : null) ??
        snap.bots.find((b) => b.dmThreadId === threadId) ??
        snap.bots.find((b) => !b.isRemoteFriendBot) ??
        null;
      const leadBotId = requestedBotId || bot?.id || "bot_system";
      const senderName = bot?.name || "Workflow";

      const findExistingMsg = (tlId: string): Message | undefined => {
        if (!tlId) return undefined;
        for (let i = msgs.length - 1; i >= 0; i -= 1) {
          const m = msgs[i];
          if (m?.liveTaskCard?.taskLineId === tlId) return m;
        }
        return undefined;
      };

      if (op === "start") {
        const requestedCardMessageId =
          typeof body.cardMessageId === "string" && body.cardMessageId.trim()
            ? body.cardMessageId.trim()
            : null;
        const anchorMsg = findActiveBubbleAnchorMessage(snap, threadId, leadBotId, {
          preferredCardMessageId: requestedCardMessageId,
          preferredTaskLineId: requestedTaskLineId || null,
        });
        const taskLineId =
          requestedTaskLineId ||
          anchorMsg?.liveTaskCard?.taskLineId ||
          `wf_prog_${now}_${Math.random().toString(36).slice(2, 7)}`;
        const title =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : anchorMsg?.liveTaskCard?.title || "自动化工作流执行中";
        const rawSteps = Array.isArray(body.steps) ? body.steps : [];
        const steps: NonNullable<LiveTaskCardPayload["steps"]> = rawSteps.map((st, idx) => {
          const rec = st && typeof st === "object" ? (st as Record<string, unknown>) : {};
          const stepStatus = normalizeStepStatus(rec.status);
          return {
            id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `step_${idx + 1}`,
            title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : `步骤 ${idx + 1}`,
            status: stepStatus,
            ...(typeof rec.assigneeName === "string" && rec.assigneeName.trim()
              ? { prompt: rec.assigneeName.trim() }
              : {}),
            ...(stepStatus === "running" ? { startedAt: now } : {}),
            ...(stepStatus === "done" ? { completedAt: now } : {}),
          };
        });

        const card: LiveTaskCardPayload = {
          taskLineId,
          mode: anchorMsg?.liveTaskCard?.mode ?? "solo",
          specEnabled: anchorMsg?.liveTaskCard?.specEnabled ?? false,
          approvalRequired: anchorMsg?.liveTaskCard?.approvalRequired ?? false,
          phase: "running",
          leadBotId,
          title,
          startedAt: anchorMsg?.liveTaskCard?.startedAt ?? now,
          updatedAt: now,
          steps: steps.length > 0 ? steps : (anchorMsg?.liveTaskCard?.steps ?? []),
        };

        if (anchorMsg) {
          anchorMsg.kind = "task_card";
          anchorMsg.text = title;
          anchorMsg.liveTaskCard = card;
          const linkedTl = (snap.taskLines ?? []).find(
            (t) => t.id === taskLineId || t.cardMessageId === anchorMsg.id,
          );
          if (linkedTl) {
            linkedTl.cardMessageId = anchorMsg.id;
            linkedTl.liveTaskCard = structuredClone(card);
          }
          const thread = snap.threads.find((t) => t.id === threadId);
          if (thread) {
            thread.lastMessagePreview = title.slice(0, 120);
            thread.lastMessageAt = now;
          }
          helpers.emitMessage(anchorMsg);
          return { ok: true as const, created: false, taskLineId, message: structuredClone(anchorMsg) };
        }

        const msg: Message = {
          id: `msg_wf_${now}_${Math.random().toString(36).slice(2, 7)}`,
          threadId,
          role: "bot",
          senderBotId: leadBotId,
          senderName,
          kind: "task_card",
          text: title,
          liveTaskCard: card,
          createdAt: now,
        };
        msgs.push(msg);
        const thread = snap.threads.find((t) => t.id === threadId);
        if (thread) {
          thread.lastMessagePreview = title.slice(0, 120);
          thread.lastMessageAt = now;
        }
        helpers.emitMessage(msg);
        return { ok: true as const, created: true, taskLineId, message: structuredClone(msg) };
      }

      if (!requestedTaskLineId) {
        return { ok: false as const, status: 400, error: "taskLineId is required for step/gate/finish" };
      }
      const existing = findExistingMsg(requestedTaskLineId);
      if (!existing || !existing.liveTaskCard) {
        return {
          ok: false as const,
          status: 404,
          error: `Live task card not found for taskLineId=${requestedTaskLineId}`,
        };
      }

      if (op === "step") {
        const stepId = typeof body.stepId === "string" ? body.stepId.trim() : "";
        if (!stepId) {
          return { ok: false as const, status: 400, error: "stepId is required for op=step" };
        }
        const nextStatus = normalizeStepStatus(body.status);
        const steps = [...(existing.liveTaskCard.steps ?? [])];
        const idx = steps.findIndex((s) => s.id === stepId);
        const detail = typeof body.detail === "string" && body.detail.trim() ? body.detail.trim() : undefined;
        const stepTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
        const assigneeName =
          typeof body.assigneeName === "string" && body.assigneeName.trim() ? body.assigneeName.trim() : undefined;
        if (idx >= 0) {
          const prev = steps[idx]!;
          steps[idx] = {
            ...prev,
            ...(stepTitle ? { title: stepTitle } : {}),
            ...(detail || assigneeName ? { prompt: detail ?? assigneeName } : {}),
            status: nextStatus,
            ...(nextStatus === "running" && !prev.startedAt ? { startedAt: now } : {}),
            ...(nextStatus === "done" || nextStatus === "blocked" ? { completedAt: now } : {}),
          };
        } else {
          steps.push({
            id: stepId,
            title: stepTitle ?? stepId,
            ...(detail || assigneeName ? { prompt: detail ?? assigneeName } : {}),
            status: nextStatus,
            ...(nextStatus === "running" ? { startedAt: now } : {}),
            ...(nextStatus === "done" || nextStatus === "blocked" ? { completedAt: now } : {}),
          });
        }
        existing.liveTaskCard = {
          ...existing.liveTaskCard,
          phase: existing.liveTaskCard.phase === "awaiting_approval" ? "running" : existing.liveTaskCard.phase,
          steps,
          updatedAt: now,
        };
      } else if (op === "gate") {
        const gateTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
        const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : undefined;
        existing.liveTaskCard = {
          ...existing.liveTaskCard,
          ...(gateTitle ? { title: gateTitle } : {}),
          phase: "awaiting_approval",
          approvalRequired: true,
          updatedAt: now,
        };
        if (summary) {
          existing.text = summary;
        }
      } else if (op === "finish") {
        const rawStatus = typeof body.status === "string" ? body.status.trim().toLowerCase() : "completed";
        const finalPhase = (rawStatus === "failed" ? "failed" : "completed") as LiveTaskCardPhase;
        const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : undefined;
        const docRefs = Array.isArray(body.docRefs)
          ? body.docRefs
              .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
              .map((d) => ({
                id: typeof d.id === "string" ? d.id : "",
                title: typeof d.title === "string" ? d.title : typeof d.id === "string" ? d.id : "文档",
              }))
              .filter((d) => d.id || d.title)
          : [];
        existing.liveTaskCard = {
          ...existing.liveTaskCard,
          phase: finalPhase,
          updatedAt: now,
          ...(docRefs.length > 0 ? ({ docRefs } as Record<string, unknown>) : {}),
        };
        if (summary) {
          existing.text =
            docRefs.length > 0
              ? `${summary}\n\n相关文档：${docRefs.map((d) => d.title).join("、")}`
              : summary;
        } else if (docRefs.length > 0) {
          existing.text = `${existing.liveTaskCard.title}\n\n相关文档：${docRefs.map((d) => d.title).join("、")}`;
        }
      }

      const thread = snap.threads.find((t) => t.id === threadId);
      if (thread) {
        thread.lastMessagePreview = existing.text.slice(0, 120);
        thread.lastMessageAt = now;
      }
      return { ok: true as const, created: false, taskLineId: requestedTaskLineId, message: structuredClone(existing) };
    });

    if (!outcome.ok) {
      sendJson(res, outcome.status ?? 400, { ok: false, error: outcome.error });
      return true;
    }
    if (!outcome.created) {
      store.broadcast({
        type: "message_updated",
        threadId,
        message: outcome.message,
        at: now,
      } as unknown as Parameters<typeof store.broadcast>[0]);
    }
    pushMessageToP2pIfRegistered(store, threadId, outcome.message);
    sendJson(res, 200, {
      ok: true,
      taskLineId: outcome.taskLineId,
      messageId: outcome.message.id,
      liveTaskCard: outcome.message.liveTaskCard,
    });
    return true;
  }

  return false;
}

export async function handleStudioCrudRoutes(
  ctx: WorkflowsRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, crud, p2pMiniApp, remoteAccessCfg } = ctx;
  let params: Record<string, string> | null = null;

  if (method === "POST" && pathname === "/api/routines") { sendJson(res, 200, crud.createRoutine(body)); return true; }
  if (method === "POST" && (params = matchPath(pathname, "/api/routines/:routineId/run"))) { sendJson(res, 200, await executeRoutineNow(store, params.routineId!)); return true; }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/routines/:routineId"))) { sendJson(res, 200, crud.patchRoutine(params.routineId!, body)); return true; }
  if (method === "POST" && pathname === "/api/mcp-servers") { sendJson(res, 200, crud.createMcpServer(body)); return true; }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/mcp-servers/:serverId"))) { sendJson(res, 200, crud.patchMcpServer(params.serverId!, body)); return true; }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/mcp-servers/:serverId"))) { sendJson(res, 200, crud.deleteMcpServer(params.serverId!)); return true; }

  if (method === "POST" && pathname === "/api/skills") {
    sendJson(res, 200, crud.createSkill(body));
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/skills/:skillId/install"))) {
    sendJson(res, 200, crud.installSkill(params.skillId!, typeof body.installed === "boolean" ? body.installed : undefined));
    return true;
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/skills/:skillId"))) {
    sendJson(res, 200, crud.patchSkill(params.skillId!, body));
    return true;
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/skills/:skillId"))) {
    sendJson(res, 200, crud.deleteSkill(params.skillId!));
    return true;
  }
  if (method === "POST" && pathname === "/api/thinking-presets") {
    sendJson(
      res,
      200,
      crud.saveThinkingPresets(body as Parameters<typeof crud.saveThinkingPresets>[0]),
    );
    return true;
  }
  if (method === "POST" && pathname === "/api/workflows") {
    sendJson(
      res,
      200,
      crud.saveWorkflows(body as Parameters<typeof crud.saveWorkflows>[0]),
    );
    return true;
  }
  if (method === "POST" && pathname === "/api/core-workflows") {
    sendJson(
      res,
      200,
      crud.saveCoreWorkflows(body as Parameters<typeof crud.saveCoreWorkflows>[0]),
    );
    return true;
  }
  if (method === "POST" && pathname === "/api/model-lab/arena") {
    const arenaRes = await runModelLabArena(store, body as unknown as ModelLabArenaInput);
    sendJson(res, arenaRes.ok ? 200 : 400, arenaRes);
    return true;
  }
  if (method === "POST" && pathname === "/api/model-lab/aa-key") {
    const keyResult = saveAaApiKey(
      store.dataDir,
      typeof body.aaApiKey === "string" ? body.aaApiKey : null,
    );
    sendJson(res, 200, keyResult);
    return true;
  }
  if (method === "POST" && pathname === "/api/model-lab/sync-aa") {
    const explicitKey = typeof body.aaApiKey === "string" ? body.aaApiKey : undefined;
    const force = typeof body.force === "boolean" ? body.force : true;
    const synced = await syncArtificialAnalysisScoreboard(store, explicitKey, { force });
    sendJson(res, 200, synced);
    return true;
  }
  if (method === "POST" && pathname === "/api/model-lab/domain-prefs") {
    sendJson(res, 200, saveModelDomainPrefs(store, body));
    return true;
  }
  if (method === "POST" && pathname === "/api/system/permissions/request") {
    const permRes = await requestMacPermission(body.permissionId);
    sendJson(res, permRes.ok ? 200 : 400, permRes);
    return true;
  }
  if (method === "POST" && pathname === "/api/model-lab/routing") {
    const rules = Array.isArray(body.moduleRouting) ? (body.moduleRouting as ModuleRoutingRule[]) : [];
    store.mutate("module_routing_saved", (snap) => {
      snap.moduleRouting = rules;
    });
    sendJson(res, 200, { ok: true, moduleRouting: rules });
    return true;
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/skills/:skillId/share"))) {
    const resShare = invokeRegisteredTool(store, {
      tool: "skill_share",
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      // attribution from the authenticated request, never a body claim
      callerUserId: messageSenderForRequest(
        store.getSnapshotReadOnly(),
        resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg),
      ).senderUserId,
      args: { skillId: params.skillId! },
    });
    sendJson(res, 200, { ok: resShare.ok, ...(resShare.data ?? {}) });
    return true;
  }

  if (method === "POST" && pathname === "/api/tools/invoke") {
    // The trusted request identity is resolved BEFORE any tool is dispatched: the outer gate may let an unpaired
    // LAN device through (requireLanAuth off), but tools act with the local owner's authority, so only loopback
    // (the desktop app / local MCP bridge) and paired devices may invoke them.
    const invokeActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    if (invokeActor.untrusted) {
      sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要先完成设备配对才能调用工具" });
      return true;
    }
    const callerRes = resolveToolInvokeCaller(req.headers, (body ?? {}) as unknown as ToolInvokeInput);
    if (!callerRes.ok) {
      sendJson(res, callerRes.status, { ok: false, code: callerRes.code, error: callerRes.error });
      return true;
    }
    // The tool caller is ALWAYS derived by the server, never taken from the body (Track 2 · Astra round 3 #2):
    //  - signed bot session: the verified initiator of the bot's active turn in the bound thread, else the owner;
    //  - loopback / paired device: the authenticated request identity (the local owner).
    // A body `callerUserId` can neither borrow a friend's grant nor change any authorization outcome.
    const toolInput = { ...callerRes.input };
    delete (toolInput as { callerUserId?: unknown }).callerUserId;
    // server-owned: callers can never supply or escalate permissionMode over HTTP
    delete (toolInput as { permissionMode?: unknown }).permissionMode;
    // server-owned: whether this request comes from an unpaired peer (a body can never set or clear it)
    delete (toolInput as { requestUntrusted?: unknown }).requestUntrusted;
    if (resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg).untrusted) toolInput.requestUntrusted = true;
    if (req.headers[MCP_SESSION_HEADER]) {
      const requester = activeRunRequester(toolInput.threadId, toolInput.botId);
      if (requester) toolInput.callerUserId = requester;
    } else {
      toolInput.callerUserId = messageSenderForRequest(store.getSnapshotReadOnly(), invokeActor).senderUserId;
    }
    if (toolInput?.tool === "shell_exec") {
      const out = await invokeShellExecAsync(store, toolInput);
      sendJson(res, 200, out);
      return true;
    }
    if (typeof toolInput?.tool === "string" && toolInput.tool.startsWith("browser_")) {
      const out = await invokeBrowserToolAsync(store, toolInput);
      sendJson(res, 200, out);
      return true;
    }
    if (toolInput?.tool === "render_pdf_template") {
      const out = await invokeRenderPdfTemplateAsync(store, toolInput);
      sendJson(res, 200, out);
      return true;
    }
    if (toolInput?.tool === "import_local_files_to_docs") {
      const out = invokeRegisteredTool(store, toolInput);
      if (out.ok && out.data && Array.isArray((out.data as { docs?: unknown }).docs)) {
        const importedDocs = (out.data as { docs: Array<{ id: string }> }).docs;
        const snap = store.getSnapshotReadOnly();
        for (const item of importedDocs) {
          const fullDoc = snap.docs.find((d) => d.id === item.id);
          if (fullDoc) {
            void p2pMiniApp.sync.pushDocUpdate(fullDoc).catch(() => {});
          }
        }
      }
      sendJson(res, 200, { ...out, ...(out.data ?? {}) });
      return true;
    }
    if (
      toolInput?.tool === "list_docs" ||
      toolInput?.tool === "read_doc" ||
      toolInput?.tool === "create_doc" ||
      toolInput?.tool === "update_doc" ||
      toolInput?.tool === "propose_file_ops"
    ) {
      const out = invokeRegisteredTool(store, toolInput);
      if (
        out.ok &&
        (toolInput.tool === "create_doc" || toolInput.tool === "update_doc") &&
        out.data &&
        typeof (out.data as { doc?: { id?: unknown } }).doc?.id === "string"
      ) {
        const targetId = (out.data as { doc: { id: string } }).doc.id;
        const fullDoc = store.getSnapshotReadOnly().docs.find((d) => d.id === targetId);
        if (fullDoc) {
          void p2pMiniApp.sync.pushDocUpdate(fullDoc).catch(() => {});
        }
      }
      sendJson(res, 200, { ...out, ...(out.data ?? {}) });
      return true;
    }
    const invoked = invokeRegisteredTool(store, toolInput);
    if (!invoked.ok && invoked.code === "DIFF_STALE") {
      // optimistic base-version lock lost: a real conflict status, with the head the caller must rebase on
      sendJson(res, 409, { ...invoked, ...(invoked.data ?? {}) });
      return true;
    }
    sendJson(res, 200, invoked);
    return true;
  }

  if (method === "POST" && pathname === "/api/export") {
    sendJson(res, 200, buildSelectiveRedactedExport(store.getSnapshot(), body as ExportSelectionOptions));
    return true;
  }

  return false;
}
