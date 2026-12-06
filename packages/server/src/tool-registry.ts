import {
  type ActionCardPayload,
  type AppBootstrapSnapshot,
  type Bot,
  type CellAlign,
  type CellFormat,
  type DocItem,
  type FileAccessLevel,
  type Message,
  canFileAccessManage,
} from "@3pace/shared";
import {
  generateImage,
  generateVideo,
  listAvailableMediaCapabilities,
} from "./ai/media-gen.ts";
import { dispatchBotToThread, pushMessageToP2pIfRegistered } from "./chat-engine.ts";
import type { StoreHelpers, ThreePaceStore } from "./db.ts";
import { getP2pSyncCoordinator } from "./p2p/sync.ts";
import {
  type PermissionDecision,
  checkBotCallPermission,
  checkFileAccess,
  checkProjectContentPolicy,
  createActionCardAndNeedsYou,
  evaluateBotCustomGuardrails,
  getUserProjectIds,
  makeId,
  resolveGroupApprovalPolicy,
} from "./permissions.ts";
import { isImPluginId, listImPlugins, queryImPluginMessages } from "./runtime/im-plugins.ts";
import { commitDesignSpec, createInterviewCardSync } from "./runtime/interview.ts";
import {
  captureLiveBrowserScreenshot,
  dispatchLiveBrowserAction,
  navigateLiveBrowser,
  validateBrowserUrl,
} from "./runtime/live-browser.ts";
import { savePersistentMemory, type SaveMemoryAction, type SaveMemoryScope } from "./runtime/memory-ops.ts";
import { notifyPairedMobiles } from "./runtime/push-notify.ts";
import { createWakeup } from "./runtime/wakeups.ts";
import { generateWorkflowNetFromPrompt } from "./runtime/workflow-net.ts";
import { applyBoardOrSlideOp, applyDocEdit, applyLocalRepoDiff, applySheetCenterAndOps } from "./tool-doc-ops.ts";
import {
  type MiniAppDomCommand,
  emitMiniAppDomCommandSync,
  evaluateMiniAppDomPolicy,
  mapToolNameToMiniAppAction,
} from "./tool-miniapp-ops.ts";
import {
  execOsAppleScript,
  execOsFrontmostApp,
  execOsOpenApp,
  execOsScreenshot,
} from "./tool-os-ops.ts";

export { applySheetCenterAndOps } from "./tool-doc-ops.ts";
export {
  generateImage,
  generateVideo,
  listAvailableMediaCapabilities,
} from "./ai/media-gen.ts";
export {
  dispatchMiniAppDomCommand,
  invokeMiniAppDomToolAsync,
  resolveMiniAppDomResult,
} from "./tool-miniapp-ops.ts";

export interface ToolDescriptor {
  name: string;
  category: "docs" | "mini_app" | "project" | "automation" | "studio" | "code" | "os" | "media" | "im" | "browser";
  description: string;
  surface: "doc_write" | "sheet_write" | "mini_app_read" | "mini_app_write" | "read" | "shell" | "os_control" | "browser";
}

export const TOOL_DESCRIPTORS: ToolDescriptor[] = [
  { name: "sheet_ops", category: "docs", description: "表格单元格对齐、公式写入与数值格式修改（自动生成 ReviewDiff）", surface: "sheet_write" },
  { name: "doc_edit", category: "docs", description: "文稿 Markdown 编辑与追加（自动生成 ReviewDiff）", surface: "doc_write" },
  { name: "board_ops", category: "docs", description: "架构白板节点新增、移动与连线修改", surface: "doc_write" },
  { name: "slide_ops", category: "docs", description: "演示简报页面新增与要点编辑", surface: "doc_write" },
  { name: "file_share_grant", category: "docs", description: "Google Workspace 风格文件读写共享授权管理", surface: "doc_write" },
  { name: "mini_app_read", category: "mini_app", description: "读取受控小程序页面摘要（默认放行，未登录时发卡提醒）", surface: "mini_app_read" },
  { name: "mini_app_write_with_card", category: "mini_app", description: "向小程序执行高危写操作（强制经过 ActionCard 审批）", surface: "mini_app_write" },
  { name: "mini_app.read_page", category: "mini_app", description: "读取小程序 WebView 当前页面 DOM 文本与结构（只读默认放行，绝不返回 403）", surface: "mini_app_read" },
  { name: "mini_app.click", category: "mini_app", description: "在小程序 WebView 中点击元素（敏感操作自动弹 ActionCard 审批）", surface: "mini_app_write" },
  { name: "mini_app.type", category: "mini_app", description: "在小程序 WebView 输入框中输入文本（敏感操作自动弹 ActionCard 审批）", surface: "mini_app_write" },
  { name: "mini_app.navigate", category: "mini_app", description: "控制小程序 WebView 导航至目标 URL", surface: "mini_app_read" },
  { name: "mini_app.eval", category: "mini_app", description: "在小程序 WebView 中执行脚本（只读查询放行，变更操作自动弹 ActionCard 审批）", surface: "mini_app_read" },
  { name: "project_md_read_write", category: "project", description: "读取或更新项目共享规范 sharedMarkdown", surface: "doc_write" },
  { name: "routine_manage", category: "automation", description: "创建、启停或立即执行定时巡检任务", surface: "doc_write" },
  { name: "skill_share", category: "studio", description: "将已安装的 Skill 卡片分享到群聊或私聊", surface: "read" },
  { name: "local_repo_diff", category: "code", description: "修改挂载目录代码文件并生成可回滚的 ReviewDiff", surface: "shell" },
  { name: "os_frontmost_app", category: "os", description: "读取当前 macOS 前台应用名称与活动窗口标题（只读）", surface: "read" },
  { name: "os_screenshot", category: "os", description: "静默截取屏幕快照保存至 ~/.3pace/screenshots/shot-<ts>.png（只读）", surface: "read" },
  { name: "os_open_app", category: "os", description: "唤起或切换 macOS 应用程序（受 allowOsControl 与 ActionCard 保护）", surface: "os_control" },
  { name: "os_applescript", category: "os", description: "执行 macOS AppleScript 系统控制脚本（未始终允许时强制生成 ActionCard）", surface: "os_control" },
  { name: "generate_image", category: "media", description: "调用已绑定的多模态模型（OpenAI / Gemini / Grok / 豆包 / GLM / Qwen / 混元 / Fal 等）生成图片并保存到本地附件目录", surface: "read" },
  { name: "generate_video", category: "media", description: "调用已绑定的视频生成模型（Sora / Veo / 豆包 Seedance / MiniMax 海螺 / GLM CogVideoX / Fal 等）生成视频并保存到本地附件目录", surface: "read" },
  { name: "im_read_messages", category: "im", description: "读取已连接的外部 IM 插件消息（支持 telegram / feishu / lark / imessage），支持关键词筛选与条数限制", surface: "read" },
  { name: "schedule_wakeup", category: "automation", description: "注册零 Token 事件驱动唤醒器（支持 on_bot_complete / on_process_exit / on_file_change / after_delay），满足条件时自动唤醒目标成员", surface: "read" },
  { name: "save_memory", category: "project", description: "持久化保存长期记忆（bot_general 通用记忆、bot_private 主人私密记忆、user_profile 用户画像），自动去重", surface: "doc_write" },
  { name: "start_interview_card", category: "project", description: "向用户弹出结构化交互对齐问卷卡（最多 5 个关键决策题及推荐默认值），用于在编码前快速对齐关键决策", surface: "read" },
  { name: "commit_design_spec", category: "docs", description: "将设计规格书（Spec Markdown）落盘为工作区文档并在当前会话发送规格卡片，可选自动唤醒第 2 轮进入编码实施", surface: "doc_write" },
  { name: "browser_navigate", category: "browser", description: "在持久化真实 Chrome Live Browser 中导航到指定 http(s) URL（保留登录态与 Cookie）", surface: "browser" },
  { name: "browser_screenshot", category: "browser", description: "截取当前真实 Chrome Live Browser 页面快照（dataUrl + 尺寸 + 标题）", surface: "read" },
  { name: "browser_click", category: "browser", description: "在真实 Chrome Live Browser 指定坐标 (x, y) 模拟真实鼠标点击", surface: "browser" },
  { name: "browser_type", category: "browser", description: "在真实 Chrome Live Browser 当前焦点输入框中输入文本", surface: "browser" },
  { name: "create_workflow_net", category: "automation", description: "根据自然语言描述生成并保存可视化 Workflow Net 工作流网（支持常驻触发与临时编排 DAG）", surface: "read" },
];

export interface ToolInvokeInput {
  tool: string;
  botId?: string;
  callerUserId?: string;
  threadId?: string;
  projectId?: string | null;
  approvedCardId?: string;
  args?: Record<string, unknown>;
  /** Internal flag used by async wrappers to run gate checks without double-dispatching side effects */
  _skipAsyncDispatch?: boolean;
}

export interface ToolInvokeResult {
  ok: boolean;
  status: "executed" | "confirmation_required" | "login_required";
  code: string;
  reason?: string;
  data?: Record<string, unknown>;
  actionCard?: unknown;
  needsYou?: unknown;
}

function resolveThread(snap: AppBootstrapSnapshot, bot: Bot, threadId?: string, projectId?: string | null): string {
  if (threadId && snap.threads.some((t) => t.id === threadId)) return threadId;
  if (projectId) {
    const grpThread = snap.threads.find((t) => t.projectId === projectId && t.kind === "group");
    if (grpThread) return grpThread.id;
  }
  return bot.dmThreadId;
}

type ConsumableActionCard = ActionCardPayload & { consumedAt?: number };

function isApprovedCardSurfaceCompatible(
  cardSurface: ActionCardPayload["surface"],
  toolSurface: ToolDescriptor["surface"],
): boolean {
  if (toolSurface === "read") return true;
  if (toolSurface === "doc_write" || toolSurface === "sheet_write") {
    return cardSurface === "file_share";
  }
  if (toolSurface === "mini_app_read" || toolSurface === "mini_app_write") {
    return cardSurface === "mini_app";
  }
  if (toolSurface === "shell") return cardSurface === "shell";
  if (toolSurface === "os_control") return cardSurface === "os_control";
  if (toolSurface === "browser") return cardSurface === "browser";
  return false;
}

function toCardResult(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  decision: PermissionDecision,
  bot: Bot,
  threadId: string,
  targetName: string,
  opts?: {
    approvalScope?: "business" | "asset_security";
    requesterUserId?: string | null;
    requesterName?: string | null;
  },
): { result: ToolInvokeResult; createdMessage: Message } {
  const defaultScope: "business" | "asset_security" =
    decision.surface === "os_control" ||
    decision.surface === "mini_app" ||
    decision.surface === "shell" ||
    decision.surface === "browser"
      ? "asset_security"
      : "asset_security";
  const created = createActionCardAndNeedsYou(snap, helpers, {
    threadId,
    bot,
    kind: decision.code === "LOGIN_REQUIRED" ? "login_required" : "permission_confirm",
    surface: decision.surface,
    targetName,
    actionSummary: decision.reason,
    pendingOp: decision.pendingOp,
    approvalScope: opts?.approvalScope ?? defaultScope,
    requesterUserId: opts?.requesterUserId ?? decision.pendingOp?.callerUserId ?? null,
    requesterName: opts?.requesterName ?? null,
  });
  return {
    createdMessage: created.message,
    result: {
      ok: false,
      status: decision.code === "LOGIN_REQUIRED" ? "login_required" : "confirmation_required",
      code: decision.code,
      reason: decision.reason,
      actionCard: created.card,
      needsYou: created.needsYou,
    },
  };
}

export function invokeRegisteredTool(store: ThreePaceStore, input: ToolInvokeInput): ToolInvokeResult {
  if (input.tool === "schedule_wakeup") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const fallbackBotId = input.botId || snapNow.bots[0]?.id || "";
    const created = createWakeup(store, {
      threadId: typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : (input.threadId ?? ""),
      subscriberBotId:
        typeof args.subscriberBotId === "string" && args.subscriberBotId.trim()
          ? args.subscriberBotId.trim()
          : fallbackBotId,
      triggerKind: args.triggerKind as Parameters<typeof createWakeup>[1]["triggerKind"],
      targetBotId: typeof args.targetBotId === "string" ? args.targetBotId : null,
      targetProcessId: typeof args.targetProcessId === "string" ? args.targetProcessId : null,
      targetFilePath: typeof args.targetFilePath === "string" ? args.targetFilePath : null,
      triggerAt: typeof args.triggerAt === "number" ? args.triggerAt : null,
      delaySeconds: typeof args.delaySeconds === "number" ? args.delaySeconds : null,
      instruction: typeof args.instruction === "string" ? args.instruction : "",
      createdBy: args.createdBy === "user" ? "user" : "bot",
      cardMessageId: typeof args.cardMessageId === "string" ? args.cardMessageId : null,
    });
    if (!created.ok) {
      return { ok: false, status: "confirmation_required", code: "WAKEUP_INVALID", reason: created.error };
    }
    return { ok: true, status: "executed", code: "OK", data: { wakeup: created.wakeup } };
  }

  if (input.tool === "save_memory") {
    const args = input.args ?? {};
    const saved = savePersistentMemory(store, {
      scope: args.scope as SaveMemoryScope,
      content: typeof args.content === "string" ? args.content : "",
      action: args.action === "replace" ? ("replace" as SaveMemoryAction) : "append",
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
    });
    if (!saved.ok) {
      return { ok: false, status: "confirmation_required", code: "MEMORY_SAVE_FAILED", reason: saved.error };
    }
    return { ok: true, status: "executed", code: "OK", data: saved as unknown as Record<string, unknown> };
  }

  if (input.tool === "create_workflow_net") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      snapNow.threads[0]?.id ||
      null;
    const res = generateWorkflowNetFromPrompt(store, {
      prompt: typeof args.prompt === "string" ? args.prompt : "",
      threadId: resolvedThreadId,
      projectId:
        typeof args.projectId === "string"
          ? args.projectId
          : input.projectId !== undefined
            ? input.projectId
            : null,
      createdBy: "bot",
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "WORKFLOW_NET_CREATE_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "start_interview_card") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    const res = createInterviewCardSync(store, {
      threadId: resolvedThreadId,
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
      topic: typeof args.topic === "string" ? args.topic : "",
      questions: Array.isArray(args.questions)
        ? (args.questions as import("@3pace/shared").InterviewQuestion[])
        : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "INTERVIEW_START_FAILED", reason: res.error };
    }
    if (res.message) {
      pushMessageToP2pIfRegistered(store, resolvedThreadId, res.message);
    }
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "commit_design_spec") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    const res = commitDesignSpec(store, {
      threadId: resolvedThreadId,
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
      title: typeof args.title === "string" ? args.title : undefined,
      specMarkdown: typeof args.specMarkdown === "string" ? args.specMarkdown : "",
      projectId:
        typeof args.projectId === "string"
          ? args.projectId
          : input.projectId !== undefined
            ? input.projectId
            : undefined,
      autoWakeExecution: args.autoWakeExecution === true,
      skipAutoWake: args.skipAutoWake === true,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "DESIGN_SPEC_COMMIT_FAILED", reason: res.error };
    }
    if (res.message && res.threadId) {
      pushMessageToP2pIfRegistered(store, res.threadId, res.message);
    }
    if (res.doc && res.doc.visibility === "shared" && (store.getSnapshot().friends ?? []).length > 0) {
      void getP2pSyncCoordinator(store).pushDocUpdate(res.doc).catch(() => {});
    }
    let autoWokeExecution = false;
    if (
      res.shouldAutoWake &&
      res.botId &&
      res.threadId &&
      res.autoWakeText &&
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !process.env.VITEST
    ) {
      try {
        dispatchBotToThread(store, {
          fromBotId: res.botId,
          targetThreadId: res.threadId,
          text: res.autoWakeText,
        });
        autoWokeExecution = true;
      } catch {
        autoWokeExecution = false;
      }
    }
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: { ...res, autoWokeExecution } as unknown as Record<string, unknown>,
    };
  }

  const sideEffects: {
    p2pMessageToPush: { threadId: string; message: Message } | null;
    updatedDocToPush: DocItem | null;
  } = {
    p2pMessageToPush: null,
    updatedDocToPush: null,
  };

  const result = store.mutate<ToolInvokeResult>(`tool:${input.tool}`, (snap, helpers) => {
    const args = input.args ?? {};
    const callerUserId = input.callerUserId || snap.me.id;
    const bot: Bot =
      snap.bots.find((b) => b.id === input.botId) ??
      snap.bots[0] ?? {
        id: input.botId || "bot_system",
        name: "系统助手",
        title: "工作区守卫",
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
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          allowOsControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        currentActivity: null,
        dmThreadId: `thr_${input.botId || "bot_system"}`,
        createdAt: Date.now(),
      };
    const descriptor = TOOL_DESCRIPTORS.find((d) => d.name === input.tool);
    if (!descriptor) {
      return { ok: false, status: "confirmation_required", code: "UNKNOWN_TOOL", reason: `未知工具: ${input.tool}` };
    }

    const docId = typeof args.docId === "string" && args.docId.trim() ? args.docId.trim() : undefined;
    const targetDoc = docId ? snap.docs.find((d) => d.id === docId) : undefined;
    const projectId = input.projectId ?? targetDoc?.projectId ?? (typeof args.projectId === "string" ? args.projectId : null);
    const project = projectId ? snap.projects.find((p) => p.id === projectId) : undefined;
    const threadId = resolveThread(snap, bot, input.threadId, projectId);
    const threadObj = snap.threads.find((t) => t.id === threadId);
    const threadGroup =
      threadObj?.kind === "group"
        ? snap.groups.find((g) => g.id === threadObj.targetId || g.threadId === threadObj.id)
        : undefined;
    const approvalPolicy = resolveGroupApprovalPolicy(threadGroup);

    const recordCardResult = (
      decision: PermissionDecision,
      targetName: string,
      cardOpts?: { approvalScope?: "business" | "asset_security"; requesterUserId?: string | null },
    ): ToolInvokeResult => {
      const built = toCardResult(snap, helpers, decision, bot, threadId, targetName, {
        requesterUserId: cardOpts?.requesterUserId ?? callerUserId,
        ...(cardOpts?.approvalScope ? { approvalScope: cardOpts.approvalScope } : {}),
      });
      sideEffects.p2pMessageToPush = { threadId: built.createdMessage.threadId, message: structuredClone(built.createdMessage) };
      return built.result;
    };

    let approvedCard: ConsumableActionCard | undefined;
    if (input.approvedCardId) {
      for (const msgs of Object.values(snap.messagesByThread)) {
        const foundMsg = msgs.find((m) => m.actionCard?.id === input.approvedCardId);
        if (!foundMsg?.actionCard) continue;
        const candidate = foundMsg.actionCard as ConsumableActionCard;
        const statusOk =
          candidate.status === "approved_once" ||
          candidate.status === "approved_session" ||
          candidate.status === "approved_always";
        const notConsumed = candidate.status !== "approved_once" || !candidate.consumedAt;
        const botMatches = !input.botId || candidate.botId === bot.id;
        const threadMatches = !input.threadId || foundMsg.threadId === threadId;
        const surfaceMatches = isApprovedCardSurfaceCompatible(candidate.surface, descriptor.surface);
        if (statusOk && notConsumed && botMatches && threadMatches && surfaceMatches) {
          approvedCard = candidate;
        }
        break;
      }
    }

    const consumeApprovedOnceIfNeeded = () => {
      if (approvedCard && approvedCard.status === "approved_once" && !approvedCard.consumedAt) {
        approvedCard.consumedAt = Date.now();
      }
    };

    const guardrailFilePath =
      typeof args.filePath === "string"
        ? args.filePath
        : typeof args.path === "string"
          ? args.path
          : typeof args.relativePath === "string"
            ? args.relativePath
            : typeof args.targetPath === "string"
              ? args.targetPath
              : "";
    const guardrailActionSummary = `${input.tool} ${guardrailFilePath} ${typeof args.summary === "string" ? args.summary : ""} ${typeof args.command === "string" ? args.command : ""} ${typeof args.script === "string" ? args.script : ""} ${targetDoc?.title ?? ""}`.trim();
    const guardrail = evaluateBotCustomGuardrails(bot, input.tool, guardrailActionSummary, {
      projectRules: project?.guardrailRules,
      filePath: guardrailFilePath || null,
    });
    const bumpGuardrailHit = () => {
      if (!guardrail.ruleId) return;
      if (guardrail.scope === "project" && project && Array.isArray(project.guardrailRules)) {
        const matched = project.guardrailRules.find((r) => r.id === guardrail.ruleId);
        if (matched) matched.hitCount = (matched.hitCount ?? 0) + 1;
      } else if (Array.isArray(bot.callPolicy?.customGuardrails)) {
        const matched = bot.callPolicy.customGuardrails.find((r) => r.id === guardrail.ruleId);
        if (matched) matched.hitCount = (matched.hitCount ?? 0) + 1;
      }
    };
    if (guardrail.policy === "deny") {
      bumpGuardrailHit();
      return {
        ok: false,
        status: "confirmation_required",
        code: "BOT_CUSTOM_GUARDRAIL_DENIED",
        reason: `硬护栏规则「${guardrail.ruleName}」已静默拦截此操作（${input.tool}）。请遵守该约束并改用合规替代方案，无需打扰用户审批。`,
        data: {
          ruleId: guardrail.ruleId,
          ruleName: guardrail.ruleName,
          scope: guardrail.scope ?? "bot",
        },
      };
    }
    if (guardrail.policy === "confirm" && !approvedCard) {
      bumpGuardrailHit();
      const reason = `Bot「${bot.name}」触发自定义护栏规则「${guardrail.ruleName}」，需人工确认后才能执行（${input.tool}）。`;
      const guardrailDecision: PermissionDecision = {
        allowed: false,
        requiresConfirmation: true,
        code: "BOT_CALL_POLICY",
        surface:
          descriptor.surface === "shell"
            ? "shell"
            : descriptor.surface === "os_control"
              ? "os_control"
              : descriptor.surface === "doc_write" || descriptor.surface === "sheet_write"
                ? "file_share"
                : "mini_app",
        reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: descriptor.surface,
          summary: reason,
        },
      };
      return recordCardResult(guardrailDecision, targetDoc?.title ?? bot.name);
    }

    const isMiniAppDomTool = input.tool.startsWith("mini_app.");
    if (!approvedCard && input.tool !== "mini_app_write_with_card" && !isMiniAppDomTool) {
      const bp = checkBotCallPermission({
        bot,
        callerUserId,
        projectId,
        surface: descriptor.surface,
        isMultiPersonGroup: threadObj?.kind === "group",
        approvalPolicy,
      });
      if (!bp.allowed) {
        const osTarget =
          descriptor.surface === "os_control"
            ? String(args.appName ?? args.app ?? (input.tool === "os_applescript" ? "macOS AppleScript" : bot.name))
            : (targetDoc?.title ?? bot.name);
        const enrichedReason =
          descriptor.surface === "os_control" && input.tool === "os_open_app" && (args.appName || args.app)
            ? `${bp.reason}（目标应用：${String(args.appName ?? args.app)}）`
            : descriptor.surface === "os_control" && input.tool === "os_applescript" && typeof args.script === "string"
              ? `${bp.reason}（脚本摘要：${args.script.slice(0, 60)}）`
              : bp.reason;
        return recordCardResult(
          { ...bp, reason: enrichedReason, pendingOp: bp.pendingOp ? { ...bp.pendingOp, summary: enrichedReason } : undefined },
          osTarget,
          { approvalScope: "asset_security", requesterUserId: callerUserId },
        );
      }
    }

    const STRICT_MUTATING_TOOLS = new Set([
      "doc_edit",
      "sheet_ops",
      "board_ops",
      "slide_ops",
      "project_md_read_write",
      "local_repo_diff",
      "routine_manage",
      "commit_design_spec",
    ]);
    if (approvalPolicy === "strict" && !approvedCard && STRICT_MUTATING_TOOLS.has(input.tool)) {
      const strictReason = `当前群聊处于严格审批策略（strict），执行「${input.tool}」前需由任务发起人确认。`;
      const strictDecision: PermissionDecision = {
        allowed: false,
        requiresConfirmation: true,
        code: "BOT_CALL_POLICY",
        surface: descriptor.surface === "shell" ? "shell" : "file_share",
        reason: strictReason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: descriptor.surface,
          summary: strictReason,
        },
      };
      return recordCardResult(strictDecision, targetDoc?.title ?? bot.name, {
        approvalScope: "business",
        requesterUserId: callerUserId,
      });
    }

    const userProjectIds = getUserProjectIds(snap, callerUserId);

    switch (input.tool) {
      case "sheet_ops": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定表格: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs.find((d) => d.kind === "sheet");
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "当前工作区没有可操作的表格" };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "sheet_write" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        const review = applySheetCenterAndOps(snap, helpers, {
          doc,
          bot,
          threadId,
          align: args.align === null ? undefined : ((args.align as CellAlign | undefined) ?? "center"),
          cellUpdates: Array.isArray(args.cellUpdates) ? (args.cellUpdates as Array<{ row: number; col: number; raw?: string; format?: CellFormat; bold?: boolean; align?: CellAlign }>) : undefined,
          summary: typeof args.summary === "string" ? args.summary : undefined,
        });
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: review } };
      }

      case "doc_edit": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs.find((d) => d.kind === "doc");
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "当前工作区没有可编辑的文档" };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        const review = applyDocEdit(snap, doc, bot, threadId, args);
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: review } };
      }

      case "board_ops":
      case "slide_ops": {
        const kind = input.tool === "board_ops" ? "board" : "slide";
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs.find((d) => d.kind === kind);
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `当前工作区没有可操作的${kind === "board" ? "白板" : "简报"}` };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        applyBoardOrSlideOp(doc, kind, args);
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc } };
      }

      case "file_share_grant": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs[0];
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "当前工作区没有可共享的文件" };
        }
        const targetKind = (args.targetKind as "friend" | "project") ?? "friend";
        const targetId = String(args.targetId ?? "");
        const targetName = String(args.targetName ?? targetId);
        const rawAccess = args.access;
        const access: FileAccessLevel =
          rawAccess === "viewer" ||
          rawAccess === "maintainer" ||
          rawAccess === "admin" ||
          rawAccess === "read" ||
          rawAccess === "write"
            ? rawAccess
            : "viewer";
        if (doc.projectId && targetKind === "friend" && !approvedCard) {
          const docProj = snap.projects.find((p) => p.id === doc.projectId);
          if (docProj && !docProj.memberFriendIds.includes(targetId)) {
            const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "external_share" });
            if (!pp.allowed) return recordCardResult(pp, doc.title);
          }
        }
        const callerCanManage =
          doc.ownerId === callerUserId ||
          (doc.grants ?? []).some(
            (g) =>
              canFileAccessManage(g.access) &&
              ((g.targetKind === "friend" && g.targetId === callerUserId) ||
                (g.targetKind === "project" && userProjectIds.includes(g.targetId))),
          );
        if (!callerCanManage && !approvedCard) {
          const created = createActionCardAndNeedsYou(snap, helpers, {
            threadId, bot, kind: "permission_confirm", surface: "file_share", targetName: doc.title,
            actionSummary: `${callerUserId} 请求为 ${targetName} 开通《${doc.title}》的 ${access} 权限`,
            pendingOp: { kind: "file_share_grant", docId: doc.id, targetKind, targetId, targetName, access: access === "viewer" || access === "read" ? "read" : "write", summary: `授权 ${targetName} 访问《${doc.title}》` },
          });
          sideEffects.p2pMessageToPush = { threadId: created.message.threadId, message: structuredClone(created.message) };
          return { ok: false, status: "confirmation_required", code: "FILE_ACCESS_REQUIRED", reason: created.card.actionSummary, actionCard: created.card, needsYou: created.needsYou };
        }
        doc.grants = doc.grants.filter((g) => !(g.targetKind === targetKind && g.targetId === targetId));
        if (args.revoke !== true) doc.grants.push({ id: makeId("grant"), targetKind, targetId, targetName, access });
        const hasWorkspaceGrant = doc.grants.some(
          (g) => g.targetKind === "project" || (g.targetKind as string) === "group",
        );
        if (hasWorkspaceGrant) {
          doc.visibility = "shared";
        } else if (doc.grants.length === 0) {
          doc.visibility = "private";
        }
        doc.updatedAt = Date.now();
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc } };
      }

      case "mini_app_read": {
        const app = snap.miniApps.find((a) => a.id === args.appId || a.name === args.appName) ?? snap.miniApps[0];
        if (!app) {
          return { ok: false, status: "confirmation_required", code: "MINI_APP_NOT_FOUND", reason: "未找到可用的小程序实例" };
        }
        if (!app.sessionSignedIn) {
          return recordCardResult({ allowed: false, requiresConfirmation: true, code: "LOGIN_REQUIRED", surface: "mini_app", reason: `小程序「${app.name}」尚未登录，请先完成登录再读取数据。` }, app.name);
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { appId: app.id, name: app.name, summary: `已读取 ${app.name} 快照` } };
      }

      case "mini_app_write_with_card": {
        const app = snap.miniApps.find((a) => a.id === args.appId || a.name === args.appName) ?? snap.miniApps[0];
        if (!app) {
          return { ok: false, status: "confirmation_required", code: "MINI_APP_NOT_FOUND", reason: "未找到可用的小程序实例" };
        }
        if (!app.sessionSignedIn) {
          return recordCardResult({ allowed: false, requiresConfirmation: true, code: "LOGIN_REQUIRED", surface: "mini_app", reason: `小程序「${app.name}」未登录，无法执行写入。` }, app.name);
        }
        if (project && !approvedCard) {
          const pp = checkProjectContentPolicy({ project, actorUserId: callerUserId, bot, action: "mini_app_write" });
          if (!pp.allowed) return recordCardResult(pp, app.name);
        }
        if ((app.writeRequiresConfirmCard || !bot.callPolicy.allowMiniAppWrite) && !approvedCard) {
          const actionSummary = String(args.actionSummary ?? `请求向小程序「${app.name}」写入数据`);
          const created = createActionCardAndNeedsYou(snap, helpers, {
            threadId,
            bot,
            kind: "permission_confirm",
            surface: "mini_app",
            targetName: app.name,
            actionSummary,
            approvalScope: "asset_security",
            requesterUserId: callerUserId,
            pendingOp: { kind: "mini_app_write", appId: app.id, summary: actionSummary },
          });
          sideEffects.p2pMessageToPush = { threadId: created.message.threadId, message: structuredClone(created.message) };
          return { ok: false, status: "confirmation_required", code: "MINI_APP_CONFIRM_REQUIRED", reason: actionSummary, actionCard: created.card, needsYou: created.needsYou };
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { appId: app.id, executedSummary: String(args.actionSummary ?? `已完成 ${app.name} 写入`) } };
      }

      case "mini_app.read_page":
      case "mini_app.click":
      case "mini_app.type":
      case "mini_app.navigate":
      case "mini_app.eval": {
        const action = mapToolNameToMiniAppAction(input.tool)!;
        const app =
          snap.miniApps.find((a) => a.id === args.miniAppId || a.id === args.appId || a.name === args.appName) ??
          snap.miniApps[0];
        if (!app) {
          return { ok: false, status: "confirmation_required", code: "MINI_APP_NOT_FOUND", reason: "未找到可用的小程序实例" };
        }
        const cmd: MiniAppDomCommand = {
          action,
          selector: typeof args.selector === "string" ? args.selector : undefined,
          text: typeof args.text === "string" ? args.text : undefined,
          url: typeof args.url === "string" ? args.url : undefined,
          script: typeof args.script === "string" ? args.script : undefined,
          label: typeof args.label === "string" ? args.label : undefined,
        };
        const policy = evaluateMiniAppDomPolicy(snap, helpers, {
          app,
          bot,
          threadId,
          cmd,
          approvedCard: Boolean(approvedCard),
        });
        if (!policy.allowed) {
          const cardId = (policy.actionCard as { id?: string } | undefined)?.id;
          if (cardId) {
            const cardMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.actionCard?.id === cardId);
            if (cardMsg) {
              sideEffects.p2pMessageToPush = { threadId: cardMsg.threadId, message: structuredClone(cardMsg) };
            }
          }
          return {
            ok: false,
            status: "confirmation_required",
            code: policy.code,
            reason: policy.reason,
            actionCard: policy.actionCard,
            needsYou: policy.needsYou,
          };
        }
        consumeApprovedOnceIfNeeded();
        const emitted = emitMiniAppDomCommandSync(store, app.id, cmd);
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            appId: app.id,
            miniAppId: app.id,
            requestId: emitted.requestId,
            action: emitted.action,
            dispatched: true,
          },
        };
      }

      case "project_md_read_write": {
        const proj = project ?? snap.projects[0];
        if (!proj) {
          return { ok: false, status: "confirmation_required", code: "PROJECT_NOT_FOUND", reason: "当前工作区没有可操作的项目" };
        }
        const mode = String(args.mode ?? "read");
        if (mode === "read") return { ok: true, status: "executed", code: "OK", data: { projectId: proj.id, sharedMarkdown: proj.sharedMarkdown } };
        if (!approvedCard) {
          const pp = checkProjectContentPolicy({ project: proj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, proj.name);
        }
        proj.sharedMarkdown = mode === "append" ? `${proj.sharedMarkdown}\n${String(args.content ?? "")}` : String(args.content ?? proj.sharedMarkdown);
        proj.updatedAt = Date.now();
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { project: proj } };
      }

      case "routine_manage": {
        const routine = snap.routines.find((r) => r.id === args.routineId) ?? snap.routines[0];
        if (!routine) {
          return { ok: false, status: "confirmation_required", code: "ROUTINE_NOT_FOUND", reason: "未找到指定的定时巡检任务" };
        }
        if (typeof args.enabled === "boolean") routine.enabled = args.enabled;
        if (args.runNow) {
          routine.lastRunAt = Date.now();
          routine.lastStatus = "ok";
          routine.lastSummary = `由 ${bot.name} 触发执行完成`;
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { routine } };
      }

      case "skill_share": {
        const skill = snap.skills.find((s) => s.id === args.skillId) ?? snap.skills[0];
        if (!skill) {
          return { ok: false, status: "confirmation_required", code: "SKILL_NOT_FOUND", reason: "未找到指定技能" };
        }
        const now = Date.now();
        const msg: Message = {
          id: makeId("msg"), threadId, role: "user", senderUserId: callerUserId,
          senderName: callerUserId === snap.me.id ? snap.me.name : callerUserId,
          kind: "skill_share", text: `分享技能：${skill.name}`,
          skillShare: { skillId: skill.id, name: skill.name, slug: skill.slug, description: skill.description, version: skill.version, author: skill.author },
          createdAt: now,
        };
        (snap.messagesByThread[threadId] ??= []).push(msg);
        if (threadObj) { threadObj.hidden = false; threadObj.lastMessagePreview = msg.text; threadObj.lastMessageAt = now; }
        helpers.emitMessage(msg);
        sideEffects.p2pMessageToPush = { threadId, message: structuredClone(msg) };
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { message: msg, skill } };
      }

      case "local_repo_diff": {
        const res = applyLocalRepoDiff(snap, store.dataDir, bot, threadId, args);
        if (!res.ok) return { ok: false, status: "confirmation_required", code: "PATH_OUTSIDE_MOUNT", reason: res.reason };
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { reviewDiff: res.review } };
      }

      case "os_frontmost_app": {
        const info = execOsFrontmostApp();
        return { ok: true, status: "executed", code: "OK", data: info };
      }

      case "os_screenshot": {
        const shot = execOsScreenshot(store.dataDir, args);
        return { ok: true, status: "executed", code: "OK", data: shot };
      }

      case "os_open_app": {
        const resOpen = execOsOpenApp(args);
        if (!resOpen.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: resOpen.error };
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: resOpen };
      }

      case "os_applescript": {
        const resScript = execOsAppleScript(args);
        if (!resScript.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: resScript.error };
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: resScript };
      }

      case "generate_image": {
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "请提供图片生成提示词 (prompt)" };
        }
        const provider = typeof args.provider === "string" ? args.provider.trim() : undefined;
        const model = typeof args.model === "string" ? args.model.trim() : undefined;
        const size = typeof args.size === "string" ? args.size.trim() : undefined;
        const caps = listAvailableMediaCapabilities(store.dataDir);
        const targetCap = provider
          ? caps.imageModels.find((m) => m.provider === provider.toLowerCase() && m.available)
          : caps.imageModels.find((m) => m.available);
        if (!targetCap) {
          return {
            ok: false,
            status: "confirmation_required",
            code: "MEDIA_API_KEY_REQUIRED",
            reason: provider
              ? `未配置 ${provider} 的生图 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。`
              : "未配置任何支持生图的 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。",
          };
        }
        void generateImage(store.dataDir, { prompt, provider: targetCap.provider, model, size }).catch(() => {});
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            dispatched: true,
            kind: "image",
            prompt,
            provider: targetCap.provider,
            model: model || targetCap.model,
          },
        };
      }

      case "generate_video": {
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "请提供视频生成提示词 (prompt)" };
        }
        const provider = typeof args.provider === "string" ? args.provider.trim() : undefined;
        const model = typeof args.model === "string" ? args.model.trim() : undefined;
        const durationSec = typeof args.durationSec === "number" ? args.durationSec : undefined;
        const caps = listAvailableMediaCapabilities(store.dataDir);
        const targetCap = provider
          ? caps.videoModels.find((m) => m.provider === provider.toLowerCase() && m.available)
          : caps.videoModels.find((m) => m.available);
        if (!targetCap) {
          return {
            ok: false,
            status: "confirmation_required",
            code: "MEDIA_API_KEY_REQUIRED",
            reason: provider
              ? `未配置 ${provider} 的视频生成 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。`
              : "未配置任何支持视频生成的 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。",
          };
        }
        void generateVideo(store.dataDir, { prompt, provider: targetCap.provider, model, durationSec }).catch(() => {});
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            dispatched: true,
            kind: "video",
            prompt,
            provider: targetCap.provider,
            model: model || targetCap.model,
          },
        };
      }

      case "im_read_messages": {
        const connected = listImPlugins(store.dataDir).filter((p) => p.connected && p.enabled);
        const requested = typeof args.pluginId === "string" ? args.pluginId.trim() : "";
        const targetPlugin = requested && isImPluginId(requested)
          ? requested
          : connected[0]?.id;
        if (!targetPlugin) {
          return {
            ok: false,
            status: "confirmation_required",
            code: "IM_PLUGIN_NOT_CONNECTED",
            reason: "当前尚未连接任何外部 IM 插件（Telegram / 飞书 / Lark / iMessage），请前往「设置 → IM 插件」完成连接。",
          };
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            pluginId: targetPlugin,
            query: typeof args.query === "string" ? args.query : "",
            limit: typeof args.limit === "number" ? args.limit : 20,
            connectedPlugins: connected.map((p) => ({ id: p.id, name: p.name, accountLabel: p.accountLabel })),
          },
        };
      }

      case "browser_navigate": {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        const check = validateBrowserUrl(url);
        if (!check.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: check.error };
        }
        consumeApprovedOnceIfNeeded();
        if (!input._skipAsyncDispatch) {
          void navigateLiveBrowser(check.url, store.dataDir).catch(() => {});
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "navigate", url: check.url },
        };
      }

      case "browser_screenshot": {
        const format = args.format === "png" ? "png" : "jpeg";
        const quality = typeof args.quality === "number" ? args.quality : undefined;
        consumeApprovedOnceIfNeeded();
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "screenshot", format, quality },
        };
      }

      case "browser_click": {
        const x = Number(args.x);
        const y = Number(args.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "browser_click 需要有效的 x, y 坐标" };
        }
        consumeApprovedOnceIfNeeded();
        if (!input._skipAsyncDispatch) {
          void dispatchLiveBrowserAction({ action: "click", x, y }, store.dataDir).catch(() => {});
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "click", x, y },
        };
      }

      case "browser_type": {
        const text = typeof args.text === "string" ? args.text : "";
        if (!text) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "browser_type 需要非空 text" };
        }
        consumeApprovedOnceIfNeeded();
        if (!input._skipAsyncDispatch) {
          void dispatchLiveBrowserAction({ action: "type", text }, store.dataDir).catch(() => {});
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "type", textLength: text.length },
        };
      }

      default:
        return { ok: false, status: "confirmation_required", code: "UNSUPPORTED", reason: `暂不支持工具 ${input.tool}` };
    }
  });
  if (sideEffects.p2pMessageToPush) {
    pushMessageToP2pIfRegistered(store, sideEffects.p2pMessageToPush.threadId, sideEffects.p2pMessageToPush.message);
  }
  if (sideEffects.updatedDocToPush) {
    const snapAfter = store.getSnapshot();
    if ((snapAfter.friends ?? []).length > 0) {
      void getP2pSyncCoordinator(store).pushDocUpdate(sideEffects.updatedDocToPush).catch(() => {});
    }
  }
  if (result.actionCard) {
    const targetThreadId =
      (result.needsYou as { threadId?: string } | undefined)?.threadId ?? input.threadId;
    void notifyPairedMobiles({ kind: "approval", threadId: targetThreadId }, { baseDir: store.dataDir }).catch(() => {});
  }
  return result;
}

export async function invokeMediaToolAsync(
  store: ThreePaceStore,
  input: Pick<ToolInvokeInput, "tool" | "args">,
): Promise<ToolInvokeResult> {
  const args = input.args ?? {};
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!prompt) {
    return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "请提供生成提示词 (prompt)" };
  }
  if (input.tool === "generate_image") {
    const res = await generateImage(store.dataDir, {
      prompt,
      provider: typeof args.provider === "string" ? args.provider : undefined,
      model: typeof args.model === "string" ? args.model : undefined,
      size: typeof args.size === "string" ? args.size : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "MEDIA_GEN_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: { ...res } };
  }
  if (input.tool === "generate_video") {
    const res = await generateVideo(store.dataDir, {
      prompt,
      provider: typeof args.provider === "string" ? args.provider : undefined,
      model: typeof args.model === "string" ? args.model : undefined,
      durationSec: typeof args.durationSec === "number" ? args.durationSec : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "MEDIA_GEN_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: { ...res } };
  }
  return { ok: false, status: "confirmation_required", code: "UNSUPPORTED", reason: `暂不支持媒体工具 ${input.tool}` };
}

export async function invokeImReadMessagesAsync(
  store: ThreePaceStore,
  args?: { pluginId?: string; query?: string; limit?: number },
): Promise<ToolInvokeResult> {
  const connected = listImPlugins(store.dataDir).filter((p) => p.connected && p.enabled);
  const requested = typeof args?.pluginId === "string" ? args.pluginId.trim() : "";
  const targetPlugin =
    requested && isImPluginId(requested) ? requested : connected[0]?.id;
  if (!targetPlugin) {
    return {
      ok: false,
      status: "confirmation_required",
      code: "IM_PLUGIN_NOT_CONNECTED",
      reason: "当前尚未连接任何外部 IM 插件（Telegram / 飞书 / Lark / iMessage）。",
    };
  }
  const res = await queryImPluginMessages(store.dataDir, targetPlugin, {
    query: typeof args?.query === "string" ? args.query : "",
    limit: typeof args?.limit === "number" ? args.limit : undefined,
  });
  return {
    ok: res.ok,
    status: "executed",
    code: res.ok ? "OK" : "IM_READ_FAILED",
    ...(res.error ? { reason: res.error } : res.hint ? { reason: res.hint } : {}),
    data: { ...res },
  };
}

export async function invokeBrowserToolAsync(
  store: ThreePaceStore,
  input: ToolInvokeInput,
): Promise<ToolInvokeResult> {
  // Run permission/guardrail gate synchronously first without double-dispatching
  const gate = invokeRegisteredTool(store, { ...input, _skipAsyncDispatch: true });
  if (!gate.ok) {
    return gate;
  }
  const args = input.args ?? {};
  switch (input.tool) {
    case "browser_navigate": {
      const res = await navigateLiveBrowser(String(args.url ?? ""), store.dataDir);
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_screenshot": {
      const format = args.format === "png" ? "png" : "jpeg";
      const quality = typeof args.quality === "number" ? args.quality : undefined;
      const res = await captureLiveBrowserScreenshot({ format, quality });
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_click": {
      const res = await dispatchLiveBrowserAction(
        { action: "click", x: Number(args.x), y: Number(args.y) },
        store.dataDir,
      );
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_type": {
      const res = await dispatchLiveBrowserAction(
        { action: "type", text: String(args.text ?? "") },
        store.dataDir,
      );
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    default:
      return gate;
  }
}
