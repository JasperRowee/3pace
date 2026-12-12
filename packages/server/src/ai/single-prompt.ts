import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type AiEngineId, type Bot, type Message, mapWorkflowEffortToNative } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { loadUserSettings } from "../runtime/settings-store.ts";
import { detectPromptScoreboardDomain, resolveTopModelsForTier } from "./aa-sync.ts";
import { acquireEngineIpSlot, evaluateAccountQuotaGuard, findNextAvailableSameEngineAccount, getEngineStatuses, isAccountRateLimited, isRateLimitOrQuotaError, markAccountRateLimited, resolveAccountExecutionContext, resolveAntigravityAcpBinary, resolveApiCredentials, resolveBestAvailableAccountForModel, resolveCliBinary, resolveGrokCliBinary, resolveLocalEngineConfig, resolveOpenCodeBinary } from "./engines.ts";
import { type CliEngineId, type CliToolEvent, type LlmTokenUsage, type StreamRunHandle, isApiOnlyHarnessEngine, isOpenAiCompatibleEngine, runCliEngine, runLocalOpenAiStream, runOllamaStream, runOpenAiStream, runOpenCodeHarness } from "./stream-exec.ts";
import { type ScopedDiscussionState, type TurnPermissionMode, resolveTurnPolicy } from "../chat/turn-policy.ts";
import { computeEffectiveInputTokens, createTurnPidTracker, resolveRecentThreadInputTokens, shouldSkipCliResumeForTurn } from "./turn-runtime.ts";
import { ensureAntigravityCollabMcpRegistered, ensureGeminiCollabMcpRegistered, prepareCollabMcpBridge, resolveEffectiveExecutionDirs } from "./mcp-bridge.ts";
import { resolveBotAutoApprove } from "./workflow-mirror.ts";
import { buildCrossEngineIncrementalSyncBlock, buildResumeTurnPrompt, deleteCliSessionSlot, getCliSessionSlot, setCliSessionSlot, supportsCliSessionResume, updateCliSessionLastSeen } from "./cli-sessions.ts";
import { BUILTIN_AGENTIC_TOOLS, EPHEMERAL_READONLY_ALLOWED_TOOLS, FRONT_DISALLOWED_HEAVY_TOOLS, createBuiltinAgenticToolExecutor } from "./agentic-tools.ts";
import { activeBotTurnMeta, appendBotDebugLog } from "./run-control.ts";



function toCliEngineOrUndefined(eng: AiEngineId): CliEngineId | undefined {
  if (isOpenAiCompatibleEngine(eng) || eng === "ollama" || eng === "local_openai") return undefined;
  return eng === "antigravity" ? "antigravity-acp" : eng;
}


function parseFallbackSpec(spec: string): { engine?: AiEngineId; cliEngine?: CliEngineId; model?: string } {
  const raw = spec.trim();
  if (!raw) return {};
  const knownEngines = new Set<string>([
    "codex",
    "claude",
    "gemini",
    "openai",
    "antigravity",
    "antigravity-acp",
    "grok",
    "deepseek",
    "kimi",
    "qwen",
    "glm",
    "minimax",
    "muse",
    "step",
    "hunyuan",
    "doubao",
  ]);
  if (knownEngines.has(raw)) {
    const eng = raw as AiEngineId;
    return { engine: eng, cliEngine: toCliEngineOrUndefined(eng) };
  }
  const sepMatch = raw.match(/^([a-z0-9_-]+)[:/](.+)$/i);
  if (sepMatch && knownEngines.has(sepMatch[1]!.toLowerCase())) {
    const eng = sepMatch[1]!.toLowerCase() as AiEngineId;
    return { engine: eng, cliEngine: toCliEngineOrUndefined(eng), model: sepMatch[2]!.trim() };
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith("claude")) return { engine: "claude", cliEngine: "claude", model: raw };
  if (lower.startsWith("gemini")) return { engine: "gemini", cliEngine: "antigravity-acp", model: raw };
  if (lower.startsWith("gpt-") || lower.startsWith("o3") || lower.startsWith("o4")) {
    return { engine: "openai", cliEngine: "codex", model: raw };
  }
  if (lower.startsWith("grok")) return { engine: "grok", model: raw };
  if (lower.startsWith("deepseek")) return { engine: "deepseek", model: raw };
  if (lower.startsWith("kimi")) return { engine: "kimi", model: raw };
  if (lower.startsWith("qwen")) return { engine: "qwen", model: raw };
  if (lower.startsWith("glm")) return { engine: "glm", model: raw };
  if (lower.startsWith("minimax") || lower.startsWith("hailuo")) return { engine: "minimax", model: raw };
  if (lower.startsWith("muse")) return { engine: "muse", model: raw };
  if (lower.startsWith("step")) return { engine: "step", model: raw };
  if (lower.startsWith("hunyuan") || lower.startsWith("hy4")) return { engine: "hunyuan", model: raw };
  if (lower.startsWith("doubao") || lower.startsWith("seed")) return { engine: "doubao", model: raw };
  return { model: raw };
}


function isModelCompatibleWithCliEngine(eng: CliEngineId, model?: string): boolean {
  const m = (model ?? "").trim().toLowerCase();
  if (!m) return false;
  if (eng === "claude") {
    return m.startsWith("claude") || m === "sonnet" || m === "opus" || m === "haiku";
  }
  if (eng === "codex") {
    return m.startsWith("gpt-") || m.startsWith("o1") || m.startsWith("o3") || m.startsWith("o4") || m.includes("codex");
  }
  if (eng === "gemini") {
    return m.startsWith("gemini");
  }
  if (eng === "antigravity-acp") {
    return m.startsWith("gemini") || m.startsWith("claude") || m.startsWith("gpt-");
  }
  if (eng === "grok") {
    return m.startsWith("grok");
  }
  return false;
}


function resolveModelForCliCandidate(
  eng: CliEngineId,
  idx: number,
  primaryModel: string | undefined,
  fallbackSpec: ReturnType<typeof parseFallbackSpec>,
  store: ThreePaceStore,
): string | undefined {
  if (idx === 0) return primaryModel;
  if (fallbackSpec.cliEngine === eng && fallbackSpec.model) {
    return fallbackSpec.model;
  }
  if (fallbackSpec.model && isModelCompatibleWithCliEngine(eng, fallbackSpec.model)) {
    return fallbackSpec.model;
  }
  if (primaryModel && isModelCompatibleWithCliEngine(eng, primaryModel)) {
    return primaryModel;
  }
  const statuses = getEngineStatuses(store.dataDir, store);
  const statusForEng = statuses.find((s) => s.engine === eng || (eng === "antigravity-acp" && s.engine === "antigravity"));
  const candidateModel = statusForEng?.defaultModel || statusForEng?.models?.[0]?.id;
  if (candidateModel && isModelCompatibleWithCliEngine(eng, candidateModel)) {
    return candidateModel;
  }
  return undefined;
}



export async function runSinglePrompt(
  store: ThreePaceStore,
  opts: {
    bot: Bot;
    systemContext: string;
    dynamicContext?: string;
    resumeDynamicContext?: string;
    userPrompt: string;
    threadId?: string;
    userMessageId?: string;
    assistantMessageId?: string;
    cwd?: string;
    addDirs?: string[];
    autoApprove?: boolean;
    readOnly?: boolean;
    permissionMode?: TurnPermissionMode;
    sessionRole?: "worker" | "front";
    imagePaths?: string[];
    turnAttachments?: Message["attachments"];
    disableCollabMcp?: boolean;
    rawPromptMode?: boolean;
    resumeSessionId?: string;
    onSessionId?: (sessionId: string) => void;
    run?: StreamRunHandle;
    onDelta?: (d: string) => void;
    onResetStream?: () => void;
    onStatus?: (statusText: string) => void;
    onToolEvent?: (tool: CliToolEvent) => void;
    onUsage?: (usage: LlmTokenUsage) => void;
    onActivity?: () => void;
    onSpawnPid?: (pid: number | null) => void;
  },
): Promise<string> {
  // Never execute remote friend bots locally (owned by another peer, not this Mac)
  if (opts.bot.isRemoteFriendBot === true) {
    return "";
  }
  const run = opts.run ?? { controller: new AbortController() };
  const handleSpawnPid = createTurnPidTracker({
    run,
    getMeta: () => (opts.sessionRole !== "front" ? activeBotTurnMeta.get(opts.bot.id) : undefined),
    onPidChange: opts.onSpawnPid,
  });
  let latestTurnInputTokens = 0;
  const wrappedOnUsage = (usage: LlmTokenUsage) => {
    const eff = computeEffectiveInputTokens(usage);
    if (eff > latestTurnInputTokens) {
      latestTurnInputTokens = eff;
    }
    opts.onUsage?.(usage);
  };
  const rawOnDelta = opts.onDelta ?? (() => {});
  let attemptStreamedAny = false;
  const onDelta = (d: string) => {
    if (d) attemptStreamedAny = true;
    rawOnDelta(d);
  };
  const resetStreamBeforeRetry = () => {
    if (attemptStreamedAny) {
      attemptStreamedAny = false;
      opts.onResetStream?.();
    }
  };
  const settings = loadUserSettings(store);
  const fallbackSpec = parseFallbackSpec(settings.ai.fallbackModel);
  const snapNow = store.getSnapshot();
  const { cwd: effectiveCwd, addDirs: effectiveAddDirs } = resolveEffectiveExecutionDirs({
    dataDir: store.dataDir,
    snap: snapNow,
    bot: opts.bot,
    threadId: opts.threadId,
    cwd: opts.cwd,
    addDirs: opts.addDirs,
  });
  const isRealMembersOnlyAssistant = Boolean(
    snapNow.me.assistantBotId &&
      opts.bot.id === snapNow.me.assistantBotId &&
      opts.bot.dispatchScope === "real_members_only",
  );
  const threadForRo = opts.threadId ? snapNow.threads.find((t) => t.id === opts.threadId) : undefined;
  const groupForRo = opts.threadId
    ? snapNow.groups.find(
        (g) => g.threadId === opts.threadId || (threadForRo?.kind === "group" && g.id === threadForRo.targetId),
      )
    : undefined;
  const discState = groupForRo?.discussionState as ScopedDiscussionState | null | undefined;
  const singleTurnPolicy = resolveTurnPolicy({
    userText: opts.userPrompt,
    permissionMode: opts.permissionMode,
    groupWorkflowTopMode: groupForRo?.workflowTopMode ?? null,
    groupDiscussion: discState ?? null,
    groupApprovalPolicy: groupForRo?.approvalPolicy ?? null,
    readOnlyOverride: opts.readOnly,
    autoApproveOverride: opts.autoApprove,
    sessionRole: opts.sessionRole,
    ephemeral: Boolean(threadForRo?.ephemeral),
    threadReadOnly: Boolean(threadForRo?.readOnly),
    realMembersOnly: isRealMembersOnlyAssistant,
    botId: opts.bot.id,
  });
  const isEphemeralReadOnly = singleTurnPolicy.ephemeral;
  const effectiveAutoApprove =
    typeof singleTurnPolicy.autoApproveOverride === "boolean"
      ? singleTurnPolicy.autoApproveOverride
      : resolveBotAutoApprove(opts.bot, snapNow, opts.threadId);
  const effectiveReadOnly = singleTurnPolicy.readOnly;

  let effectiveSystemContext = opts.systemContext;
  if (!opts.rawPromptMode) {
    const aboutMe = settings.profile.aboutMe?.trim();
    if (aboutMe && !effectiveSystemContext.includes("[About the User")) {
      const userName = snapNow.me.name || "User";
      effectiveSystemContext = `${effectiveSystemContext}\n\n[About the User (${userName})]\n${aboutMe}`;
    }
  }

  const effectiveUserPrompt =
    !opts.rawPromptMode && opts.dynamicContext?.trim()
      ? `${opts.userPrompt}\n\n${opts.dynamicContext.trim()}`
      : opts.userPrompt;

  const fullPrompt = opts.rawPromptMode
    ? opts.userPrompt
    : `${effectiveSystemContext}\n\n[User Request]\n${effectiveUserPrompt}`;

  // 100% offline local models (Ollama & Local OpenAI-compatible MLX / LM Studio / vLLM)
  if (opts.bot.engine === "ollama" || opts.bot.engine === "local_openai") {
    const localEngine = opts.bot.engine;
    const localCfg = resolveLocalEngineConfig(store.dataDir, localEngine);
    const localAccCtx = resolveAccountExecutionContext(store.dataDir, localEngine, opts.bot.accountProfileId);
    const baseUrl = (localAccCtx.profile.baseUrl || localCfg.baseUrl).trim().replace(/\/+$/, "");
    const model = opts.bot.model?.trim() || localAccCtx.profile.defaultModel || localCfg.model;
    const apiKey = localAccCtx.apiCreds?.apiKey ?? localCfg.apiKey;
    try {
      if (localEngine === "ollama") {
        return await runOllamaStream(
          { baseUrl, model },
          effectiveSystemContext,
          effectiveUserPrompt,
          run.controller.signal,
          onDelta,
          opts.onActivity,
        );
      }
      return await runLocalOpenAiStream(
        { baseUrl, model, apiKey },
        effectiveSystemContext,
        effectiveUserPrompt,
        run.controller.signal,
        onDelta,
        opts.onActivity,
        {
          onStatus: opts.onStatus,
          onToolEvent: opts.onToolEvent,
          onUsage: opts.onUsage,
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `当前未能连接本地模型服务 ${localEngine} (${baseUrl})：${msg}。请确认本地服务（Ollama / LM Studio / MLX）已启动且模型「${model}」已加载。`;
    }
  }

  // Zero-connected-model guard: never fabricate an active fallback model when 0 engines are connected
  const connectedEngines = getEngineStatuses(store.dataDir, store).filter((e) => e.available);
  if (connectedEngines.length === 0) {
    return "当前尚未连接任何 AI 模型账号。请前往「设置 → AI 引擎账号」登录本地 CLI（agy / codex / claude / gemini）或配置 API Key 后再试。";
  }

  // Per-account Quota Guard enforcement before executing a turn
  const initialAccountId = opts.bot.accountProfileId ?? null;
  const initialEngine = opts.bot.engine;
  let effectiveBot: Bot = opts.bot;
  let guardMaxSingleTurnTokens: number | null = null;
  const primaryGuard = evaluateAccountQuotaGuard(
    store.dataDir,
    effectiveBot.engine,
    effectiveBot.accountProfileId,
    store,
  );
  guardMaxSingleTurnTokens = primaryGuard.maxSingleTurnTokens ?? null;

  if (!primaryGuard.allowed) {
    if (primaryGuard.action === "block") {
      return `⚠️ 已触发账号配额护栏（已阻止本次执行）：${primaryGuard.reason ?? "达到配额上限"}。请前往「设置 → AI 引擎账号」调整配额护栏或切换其他账号。`;
    }
    if (primaryGuard.action === "fallback") {
      // 1) Prefer same-engine backup account first before falling back across engines
      const currentAccountId =
        (effectiveBot.accountProfileId && effectiveBot.accountProfileId.trim()) ||
        connectedEngines.find((e) => e.engine === effectiveBot.engine)?.activeAccountId ||
        `default_${effectiveBot.engine}`;
      const sameEngineAlt = findNextAvailableSameEngineAccount(
        store.dataDir,
        effectiveBot.engine,
        currentAccountId,
        store,
      );
      if (sameEngineAlt) {
        effectiveBot = {
          ...effectiveBot,
          accountProfileId: sameEngineAlt.id,
        };
        const fbGuard = evaluateAccountQuotaGuard(
          store.dataDir,
          effectiveBot.engine,
          effectiveBot.accountProfileId,
          store,
        );
        guardMaxSingleTurnTokens = fbGuard.maxSingleTurnTokens ?? null;
        opts.onStatus?.(`当前账号额度已满，已自动切换至同引擎备用账号「${sameEngineAlt.label}」`);
      } else {
        const promptDomain = detectPromptScoreboardDomain(opts.userPrompt);
        const tierCandidates = [
          ...resolveTopModelsForTier(store, promptDomain, "sub_flagship", 6),
          ...resolveTopModelsForTier(store, promptDomain, "mainstream", 6),
        ];
        const fallbackSlot = tierCandidates.find((slot) => {
          if (
            slot.engine === effectiveBot.engine &&
            (slot.accountProfileId ?? null) === (effectiveBot.accountProfileId ?? null)
          ) {
            return false;
          }
          const altGuard = evaluateAccountQuotaGuard(
            store.dataDir,
            slot.engine,
            slot.accountProfileId ?? null,
            store,
          );
          return altGuard.allowed;
        });
        if (fallbackSlot) {
          effectiveBot = {
            ...effectiveBot,
            engine: fallbackSlot.engine,
            model: fallbackSlot.model,
            accountProfileId: fallbackSlot.accountProfileId ?? null,
          };
          const fbGuard = evaluateAccountQuotaGuard(
            store.dataDir,
            effectiveBot.engine,
            effectiveBot.accountProfileId,
            store,
          );
          guardMaxSingleTurnTokens = fbGuard.maxSingleTurnTokens ?? null;
          opts.onStatus?.(`配额护栏触发，已自动切换至 ${fallbackSlot.label}`);
        } else {
          return `⚠️ 已触发账号配额护栏（尝试自动回退但暂无可用备选通道）：${primaryGuard.reason ?? "达到配额上限"}。请前往「设置 → AI 引擎账号」检查配额或切换账号。`;
        }
      }
    }
  } else if (primaryGuard.action === "warn" && primaryGuard.reason) {
    opts.onStatus?.(`⚠️ 配额护栏提醒：${primaryGuard.reason}`);
    console.warn(`[3pace quota-guard warn] ${primaryGuard.reason}`);
  }

  // Proactive low-quota same-engine account protection:
  // If 5h remaining < 10% or 7d remaining < 5% AND a healthier authenticated same-engine backup exists,
  // seamlessly switch before hitting a mid-run 429 error.
  {
    const engineStatus = connectedEngines.find((e) => e.engine === effectiveBot.engine);
    const accounts = engineStatus?.accounts ?? [];
    if (accounts.length > 1) {
      const currentAccountId =
        (effectiveBot.accountProfileId && effectiveBot.accountProfileId.trim()) ||
        engineStatus?.activeAccountId ||
        `default_${effectiveBot.engine}`;
      const currentAcc =
        accounts.find((a) => a.id === currentAccountId) ??
        accounts.find((a) => a.active) ??
        accounts[0];
      const q = currentAcc?.quota ?? engineStatus?.quota;
      const fiveHrLeft =
        q?.fiveHourAvailable && typeof q.fiveHourLeftPct === "number"
          ? q.fiveHourLeftPct
          : q?.fiveHourAvailable && typeof q.fiveHourUsedPct === "number"
            ? Math.max(0, 100 - q.fiveHourUsedPct)
            : null;
      const sevenDayLeft =
        q?.sevenDayAvailable && typeof q.sevenDayLeftPct === "number"
          ? q.sevenDayLeftPct
          : q?.sevenDayAvailable && typeof q.weeklyUsedPct === "number"
            ? Math.max(0, 100 - q.weeklyUsedPct)
            : null;
      const lowFiveHr = fiveHrLeft !== null && fiveHrLeft < 10;
      const lowSevenDay = sevenDayLeft !== null && sevenDayLeft < 5;
      if (lowFiveHr || lowSevenDay) {
        const sameEngineAlt = findNextAvailableSameEngineAccount(
          store.dataDir,
          effectiveBot.engine,
          currentAccountId,
          store,
        );
        if (sameEngineAlt && !isAccountRateLimited(effectiveBot.engine, sameEngineAlt.id).limited) {
          const altQ = sameEngineAlt.quota;
          const altHasLiveQuota = Boolean(altQ && (altQ.fiveHourAvailable || altQ.sevenDayAvailable));
          const primaryExhausted =
            (fiveHrLeft !== null && fiveHrLeft <= 0) ||
            (sevenDayLeft !== null && sevenDayLeft <= 0);
          const altFiveHrLeft =
            altQ?.fiveHourAvailable && typeof altQ.fiveHourLeftPct === "number"
              ? altQ.fiveHourLeftPct
              : altQ?.fiveHourAvailable && typeof altQ.fiveHourUsedPct === "number"
                ? Math.max(0, 100 - altQ.fiveHourUsedPct)
                : null;
          const altSevenDayLeft =
            altQ?.sevenDayAvailable && typeof altQ.sevenDayLeftPct === "number"
              ? altQ.sevenDayLeftPct
              : altQ?.sevenDayAvailable && typeof altQ.weeklyUsedPct === "number"
                ? Math.max(0, 100 - altQ.weeklyUsedPct)
                : null;
          // NEVER switch proactively to an uncached backup unless the primary is actually exhausted (<= 0%)
          const isBackupHealthier = primaryExhausted
            ? (altFiveHrLeft === null || altFiveHrLeft > 0) && (altSevenDayLeft === null || altSevenDayLeft > 0)
            : altHasLiveQuota &&
              ((lowFiveHr && altFiveHrLeft !== null && altFiveHrLeft > (fiveHrLeft ?? 0) + 5) ||
                (lowSevenDay && altSevenDayLeft !== null && altSevenDayLeft > (sevenDayLeft ?? 0) + 5));
          if (isBackupHealthier) {
            effectiveBot = {
              ...effectiveBot,
              accountProfileId: sameEngineAlt.id,
            };
            opts.onStatus?.(
              `主账号剩余额度偏低，已提前切至同引擎备用账号「${sameEngineAlt.label}」`,
            );
          }
        }
      }
    }
  }

  // Model-scoped multi-account failover (e.g. Claude Fable 7d exhausted -> switch to healthy Claude account)
  {
    const modelAccRes = resolveBestAvailableAccountForModel(
      store.dataDir,
      store,
      effectiveBot.engine,
      effectiveBot.accountProfileId,
      effectiveBot.model,
    );
    if (modelAccRes.switchedFrom && modelAccRes.accountId) {
      effectiveBot = {
        ...effectiveBot,
        accountProfileId: modelAccRes.accountId,
      };
      opts.onStatus?.(
        modelAccRes.reason ??
          `当前账号模型配额已耗尽，已自动切换至同引擎备用账号「${modelAccRes.accountLabel ?? modelAccRes.accountId}」`,
      );
    }
  }

  const cliCandidates: CliEngineId[] = [];
  if (
    effectiveBot.engine === "codex" ||
    effectiveBot.engine === "claude" ||
    effectiveBot.engine === "antigravity-acp"
  ) {
    cliCandidates.push(effectiveBot.engine);
  } else if (effectiveBot.engine === "gemini") {
    // Prefer native Antigravity CLI (agy) when installed for fast stream-json + session reuse,
    // falling back to standalone gemini CLI if agy is unavailable.
    if (resolveAntigravityAcpBinary()) {
      cliCandidates.push("antigravity-acp", "gemini");
    } else {
      cliCandidates.push("gemini");
    }
  } else if (effectiveBot.engine === "antigravity") {
    cliCandidates.push("antigravity-acp");
  } else if (effectiveBot.engine === "grok") {
    cliCandidates.push("grok");
  }
  if (fallbackSpec.cliEngine && !cliCandidates.includes(fallbackSpec.cliEngine)) {
    cliCandidates.push(fallbackSpec.cliEngine);
  }
  for (const fallback of ["antigravity-acp", "codex", "claude", "gemini"] as const) {
    if (!cliCandidates.includes(fallback)) cliCandidates.push(fallback);
  }

  const primaryAccountCtx = resolveAccountExecutionContext(
    store.dataDir,
    effectiveBot.engine,
    effectiveBot.accountProfileId,
  );
  const collabBridge =
    opts.disableCollabMcp || isEphemeralReadOnly
      ? null
      : prepareCollabMcpBridge(store.dataDir, opts.threadId, effectiveBot.id, undefined, {
          ...(isRealMembersOnlyAssistant ? { dispatchScope: "real_members_only" } : {}),
          turnReadOnly: effectiveReadOnly,
        });

  const errors: string[] = [];
  if (isOpenAiCompatibleEngine(effectiveBot.engine)) {
    const compatEngine = effectiveBot.engine;
    const triedCompatAccounts = new Set<string>();
    let currentCompatCtx = primaryAccountCtx;

    for (let accAttempt = 0; accAttempt < 4; accAttempt++) {
      if (run.controller.signal.aborted) return "";
      triedCompatAccounts.add(currentCompatCtx.profile.id);
      const creds = currentCompatCtx.apiCreds ?? resolveApiCredentials(store.dataDir, compatEngine);
      if (!creds) break;

      const primaryModel = effectiveBot.model || creds.model;
      const agenticCwdActive = Boolean(!opts.rawPromptMode && effectiveCwd && fs.existsSync(effectiveCwd));
      let hitRateLimit = false;
      let rateLimitReason = "";

      const releaseIpSlot = await acquireEngineIpSlot(
        compatEngine,
        currentCompatCtx.profile.id,
        currentCompatCtx.profile.proxyUrl,
        run.controller.signal,
      );
      try {
        // 1) OpenCode Harness for API-only engines when opencode CLI is installed & working directory is active
        if (agenticCwdActive && !effectiveReadOnly && isApiOnlyHarnessEngine(compatEngine)) {
          const openCodeBin = resolveOpenCodeBinary();
          if (openCodeBin && !run.controller.signal.aborted) {
            try {
              const openCodeEnv = collabBridge
                ? { ...currentCompatCtx.env, ...collabBridge.env }
                : { ...currentCompatCtx.env };
              const openCodeOut = await runOpenCodeHarness(
                openCodeBin,
                compatEngine,
                { ...creds, model: primaryModel },
                fullPrompt,
                run,
                onDelta,
                {
                  cwd: effectiveCwd,
                  env: openCodeEnv,
                  ...(collabBridge?.nodeCommand && collabBridge.collabMcpServerPath
                    ? {
                        collabMcp: {
                          nodeCommand: collabBridge.nodeCommand,
                          collabMcpServerPath: collabBridge.collabMcpServerPath,
                          usesElectronFallback: collabBridge.usesElectronFallback,
                        },
                      }
                    : {}),
                  onStatus: opts.onStatus,
                  onActivity: opts.onActivity,
                  onSpawnPid: handleSpawnPid,
                },
              );
              if (openCodeOut) return openCodeOut;
            } catch (ocErr) {
              errors.push(ocErr instanceof Error ? ocErr.message : String(ocErr));
              resetStreamBeforeRetry();
              if (isRateLimitOrQuotaError(ocErr)) {
                hitRateLimit = true;
                rateLimitReason = ocErr instanceof Error ? ocErr.message : String(ocErr);
              }
            }
          }
        }

        // 2) Built-in OpenAI-Compatible Agentic Tool-Use Loop (zero-dependency fallback)
        if (!hitRateLimit && !run.controller.signal.aborted) {
          const toolOptions = agenticCwdActive
            ? {
                tools: isEphemeralReadOnly
                  ? BUILTIN_AGENTIC_TOOLS.filter((t) => EPHEMERAL_READONLY_ALLOWED_TOOLS.has(t.function.name))
                  : opts.sessionRole === "front"
                    ? BUILTIN_AGENTIC_TOOLS.filter((t) => !FRONT_DISALLOWED_HEAVY_TOOLS.has(t.function.name))
                    : effectiveReadOnly
                      ? BUILTIN_AGENTIC_TOOLS.filter(
                          (t) => t.function.name !== "write_file" && t.function.name !== "run_command",
                        )
                      : BUILTIN_AGENTIC_TOOLS,
                toolExecutor: createBuiltinAgenticToolExecutor(store, effectiveCwd, effectiveAutoApprove, {
                  signal: run.controller.signal,
                  threadId: opts.threadId,
                  bot: effectiveBot,
                  addDirs: effectiveAddDirs,
                  readOnly: effectiveReadOnly,
                  ephemeral: isEphemeralReadOnly,
                  sessionRole: opts.sessionRole,
                }),
                maxToolIterations: 12,
                onStatus: opts.onStatus,
                onToolEvent: opts.onToolEvent,
              }
            : {};

          try {
            return await runOpenAiStream(
              { ...creds, model: primaryModel },
              effectiveSystemContext,
              effectiveUserPrompt,
              run.controller.signal,
              onDelta,
              opts.onActivity,
              {
                effortLevel:
                  mapWorkflowEffortToNative(effectiveBot.effortLevel, compatEngine, primaryModel) ??
                  effectiveBot.effortLevel,
                engine: compatEngine,
                maxTokens: guardMaxSingleTurnTokens,
                onUsage: opts.onUsage,
                ...toolOptions,
              },
            );
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
            resetStreamBeforeRetry();
            if (isRateLimitOrQuotaError(err)) {
              hitRateLimit = true;
              rateLimitReason = err instanceof Error ? err.message : String(err);
            } else if (fallbackSpec.model && fallbackSpec.model !== primaryModel && !run.controller.signal.aborted) {
              try {
                return await runOpenAiStream(
                  { ...creds, model: fallbackSpec.model },
                  effectiveSystemContext,
                  effectiveUserPrompt,
                  run.controller.signal,
                  onDelta,
                  opts.onActivity,
                  {
                    effortLevel:
                      mapWorkflowEffortToNative(effectiveBot.effortLevel, compatEngine, fallbackSpec.model) ??
                      effectiveBot.effortLevel,
                    engine: compatEngine,
                    maxTokens: guardMaxSingleTurnTokens,
                    onUsage: opts.onUsage,
                    ...toolOptions,
                  },
                );
              } catch (fbErr) {
                errors.push(fbErr instanceof Error ? fbErr.message : String(fbErr));
                resetStreamBeforeRetry();
                if (isRateLimitOrQuotaError(fbErr)) {
                  hitRateLimit = true;
                  rateLimitReason = fbErr instanceof Error ? fbErr.message : String(fbErr);
                }
              }
            }
          }
        }
      } finally {
        releaseIpSlot();
      }

      if (hitRateLimit && !run.controller.signal.aborted) {
        markAccountRateLimited(compatEngine, currentCompatCtx.profile.id, {
          reason: rateLimitReason || "HTTP 429 / quota exhausted",
        });
        const nextSameEngine = findNextAvailableSameEngineAccount(
          store.dataDir,
          compatEngine,
          triedCompatAccounts,
          store,
          primaryModel,
        );
        if (nextSameEngine) {
          opts.onStatus?.(`当前账号额度已满，已自动切换至同引擎备用账号「${nextSameEngine.label}」`);
          currentCompatCtx = resolveAccountExecutionContext(store.dataDir, compatEngine, nextSameEngine.id);
          resetStreamBeforeRetry();
          continue;
        }
      }
      break;
    }
  }

  for (let idx = 0; idx < cliCandidates.length; idx++) {
    const eng = cliCandidates[idx]!;
    if (run.controller.signal.aborted) return "";
    const bin =
      eng === "antigravity-acp" || eng === "antigravity"
        ? resolveAntigravityAcpBinary()
        : eng === "grok"
          ? resolveGrokCliBinary()
          : resolveCliBinary(eng);
    if (!bin) continue;

    if (idx > 0) {
      const fbGuard = evaluateAccountQuotaGuard(store.dataDir, eng, null, store);
      if (!fbGuard.allowed && fbGuard.action === "block") {
        errors.push(`${eng}: 配额护栏已阻止回退 (${fbGuard.reason ?? "达到配额上限"})`);
        continue;
      }
    }

    const triedEngAccounts = new Set<string>();
    const initialModelForEng = resolveModelForCliCandidate(eng, idx, effectiveBot.model, fallbackSpec, store);
    const initialAccForEng =
      idx === 0
        ? effectiveBot.accountProfileId
        : resolveBestAvailableAccountForModel(store.dataDir, store, eng, null, initialModelForEng).accountId;
    let currentCliCtx =
      idx === 0
        ? primaryAccountCtx
        : resolveAccountExecutionContext(store.dataDir, eng, initialAccForEng ?? undefined);

    for (let accAttempt = 0; accAttempt < 4; accAttempt++) {
      if (run.controller.signal.aborted) return "";
      triedEngAccounts.add(currentCliCtx.profile.id);
      resetStreamBeforeRetry();

      const cliEnv = collabBridge
        ? { ...currentCliCtx.env, ...collabBridge.env }
        : { ...currentCliCtx.env };
      if (collabBridge) {
        const isTestEnv = process.env.VITEST === "true" || process.env.THREE_PACE_TEST_MODE === "1";
        if (eng === "gemini") {
          const geminiHome = cliEnv.GEMINI_CLI_HOME || (!isTestEnv ? os.homedir() : "");
          if (geminiHome) {
            ensureGeminiCollabMcpRegistered(geminiHome);
          }
        } else if (eng === "antigravity-acp" || eng === "antigravity") {
          const agyDir =
            cliEnv.ANTIGRAVITY_APP_DATA_DIR ||
            (!isTestEnv ? path.join(cliEnv.HOME || os.homedir(), ".gemini", "antigravity") : "");
          if (agyDir) {
            ensureAntigravityCollabMcpRegistered(agyDir, undefined, {
              dataDir: store.dataDir,
              currentThreadId: opts.threadId,
            });
          }
        }
      }
      const primaryModelForEng = resolveModelForCliCandidate(eng, idx, effectiveBot.model, fallbackSpec, store);
      const usesNativeCliSystemPrompt =
        (eng === "claude" || eng === "codex") && !opts.rawPromptMode && Boolean(effectiveSystemContext.trim());
      const cliPromptForEng = usesNativeCliSystemPrompt ? effectiveUserPrompt : fullPrompt;
      const cliSystemPromptForEng = usesNativeCliSystemPrompt ? effectiveSystemContext : undefined;
      const activeAccountId = currentCliCtx.profile.id;
      const cliSessionBotId = opts.sessionRole === "front" ? `${opts.bot.id}::front` : opts.bot.id;
      const canSaveSession = Boolean(opts.threadId && supportsCliSessionResume(eng));
      const canResume = Boolean(accAttempt === 0 && canSaveSession);
      const onSessionId =
        canSaveSession || opts.onSessionId
          ? (sessionId: string) => {
              if (canSaveSession) {
                setCliSessionSlot(store.dataDir, opts.threadId!, cliSessionBotId, eng, sessionId, undefined, activeAccountId);
              }
              opts.onSessionId?.(sessionId);
            }
          : undefined;
      const markTurnLastSeen = () => {
        if (canSaveSession && (opts.assistantMessageId || latestTurnInputTokens > 0)) {
          updateCliSessionLastSeen(
            store.dataDir,
            opts.threadId!,
            cliSessionBotId,
            eng,
            opts.assistantMessageId,
            activeAccountId,
            latestTurnInputTokens > 0 ? latestTurnInputTokens : undefined,
          );
        }
      };

      let hitRateLimit = false;
      let rateLimitReason = "";
      const releaseIpSlot = await acquireEngineIpSlot(
        eng,
        currentCliCtx.profile.id,
        currentCliCtx.profile.proxyUrl,
        run.controller.signal,
      );
      try {
        const explicitResumeId =
          idx === 0 &&
          accAttempt === 0 &&
          effectiveBot.engine === initialEngine &&
          (effectiveBot.accountProfileId ?? null) === initialAccountId &&
          typeof opts.resumeSessionId === "string" &&
          opts.resumeSessionId.trim() &&
          supportsCliSessionResume(eng)
            ? opts.resumeSessionId.trim()
            : undefined;
        const existingSlot =
          !explicitResumeId && canResume
            ? getCliSessionSlot(store.dataDir, opts.threadId!, cliSessionBotId, eng, activeAccountId)
            : undefined;
        const previousInputTokens = Math.max(
          existingSlot?.lastInputTokens ?? 0,
          opts.threadId
            ? resolveRecentThreadInputTokens(snapNow.messagesByThread[opts.threadId], opts.bot.id)
            : 0,
        );
        const skipBloatedReadOnlyResume =
          !explicitResumeId &&
          Boolean(existingSlot?.sessionId) &&
          shouldSkipCliResumeForTurn({
            readOnly: effectiveReadOnly,
            sessionRole: opts.sessionRole,
            engine: eng,
            previousInputTokens,
          });
        if (skipBloatedReadOnlyResume) {
          appendBotDebugLog(
            opts.bot.id,
            `[session:skip-readonly-resume] skipped bloated ${eng} session (${previousInputTokens} input tokens > 220000) for fast read-only/front turn`,
          );
        }
        const resumeTargetSessionId = skipBloatedReadOnlyResume
          ? undefined
          : (explicitResumeId ?? existingSlot?.sessionId);
        if (resumeTargetSessionId && !run.controller.signal.aborted) {
          const excludeIds = new Set<string>(
            [opts.userMessageId, opts.assistantMessageId].filter((id): id is string => Boolean(id)),
          );
          const syncBlock =
            !explicitResumeId && opts.threadId
              ? buildCrossEngineIncrementalSyncBlock(
                  snapNow,
                  opts.threadId,
                  existingSlot?.lastSeenMessageId,
                  excludeIds,
                )
              : "";
          const concisePrompt = buildResumeTurnPrompt(
            opts.userPrompt,
            opts.turnAttachments,
            syncBlock,
            !opts.rawPromptMode ? opts.resumeDynamicContext : undefined,
          );
          const resumeController = new AbortController();
          const onParentAbortForResume = () => resumeController.abort();
          run.controller.signal.addEventListener("abort", onParentAbortForResume, { once: true });
          const resumeRun: typeof run = {
            ...run,
            controller: resumeController,
          };
          let resumeHasLiveness = false;
          let resumeStartupTimedOut = false;
          const markResumeLive = () => {
            if (resumeHasLiveness) return;
            resumeHasLiveness = true;
            if (resumeStartupTimer) {
              clearTimeout(resumeStartupTimer);
              resumeStartupTimer = null;
            }
          };
          let resumeStartupTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
            if (resumeHasLiveness || run.controller.signal.aborted) return;
            resumeStartupTimedOut = true;
            appendBotDebugLog(
              opts.bot.id,
              `[resume:auto-recover] stale ${eng} --resume produced 0 output for 45s; clearing session slot and retrying fresh`,
            );
            if (!explicitResumeId && opts.threadId) {
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng, activeAccountId);
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng);
            }
            resumeController.abort();
            try {
              resumeRun.child?.kill("SIGTERM");
            } catch {
              // ignore kill errors
            }
          }, 45_000);
          resumeStartupTimer.unref?.();

          try {
            const resumedText = await runCliEngine(eng, bin, concisePrompt, resumeRun, (delta) => {
              markResumeLive();
              onDelta(delta);
            }, {
              model: primaryModelForEng,
              effortLevel:
                mapWorkflowEffortToNative(opts.bot.effortLevel, eng === "antigravity" || eng === "antigravity-acp" ? "agy" : eng, primaryModelForEng) ??
                opts.bot.effortLevel,
              env: cliEnv,
              cwd: effectiveCwd,
              addDirs: effectiveAddDirs,
              autoApprove: effectiveAutoApprove,
              readOnly: effectiveReadOnly,
              sessionRole: opts.sessionRole,
              imagePaths: opts.imagePaths,
              resumeSessionId: resumeTargetSessionId,
              ...(cliSystemPromptForEng ? { systemPrompt: cliSystemPromptForEng } : {}),
              ...(collabBridge
                ? {
                    claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                    codexConfigOverrides: collabBridge.codexConfigOverrides,
                  }
                : {}),
              onStatus: (st) => {
                markResumeLive();
                opts.onStatus?.(st);
              },
              onToolEvent: (ev) => {
                markResumeLive();
                opts.onToolEvent?.(ev);
              },
              onSessionId,
              onUsage: wrappedOnUsage,
              onActivity: () => {
                markResumeLive();
                opts.onActivity?.();
              },
              onSpawnPid: handleSpawnPid,
            });
            if (resumedText && !resumeStartupTimedOut) {
              markTurnLastSeen();
              return resumedText;
            }
            if (run.controller.signal.aborted) return "";
            if (!explicitResumeId && opts.threadId) {
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng, activeAccountId);
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng);
            }
          } catch (resumeErr) {
            if (run.controller.signal.aborted) return "";
            resetStreamBeforeRetry();
            if (!explicitResumeId && opts.threadId) {
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng, activeAccountId);
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng);
            }
            if (!resumeStartupTimedOut && isRateLimitOrQuotaError(resumeErr)) {
              const msg = resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
              errors.push(`${eng}: ${msg}`);
              hitRateLimit = true;
              rateLimitReason = msg;
            }
          } finally {
            if (resumeStartupTimer) {
              clearTimeout(resumeStartupTimer);
              resumeStartupTimer = null;
            }
            run.controller.signal.removeEventListener("abort", onParentAbortForResume);
          }
        }

        if (!hitRateLimit && !run.controller.signal.aborted) {
          resetStreamBeforeRetry();
          try {
            const text = await runCliEngine(eng, bin, cliPromptForEng, run, onDelta, {
              model: primaryModelForEng,
              effortLevel:
                mapWorkflowEffortToNative(opts.bot.effortLevel, eng === "antigravity" || eng === "antigravity-acp" ? "agy" : eng, primaryModelForEng) ??
                opts.bot.effortLevel,
              env: cliEnv,
              cwd: effectiveCwd,
              addDirs: effectiveAddDirs,
              autoApprove: effectiveAutoApprove,
              readOnly: effectiveReadOnly,
              sessionRole: opts.sessionRole,
              imagePaths: opts.imagePaths,
              ...(cliSystemPromptForEng ? { systemPrompt: cliSystemPromptForEng } : {}),
              ...(collabBridge
                ? {
                    claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                    codexConfigOverrides: collabBridge.codexConfigOverrides,
                  }
                : {}),
              onStatus: opts.onStatus,
              onToolEvent: opts.onToolEvent,
              onSessionId,
              onUsage: wrappedOnUsage,
              onActivity: opts.onActivity,
              onSpawnPid: handleSpawnPid,
            });
            if (text) {
              markTurnLastSeen();
              return text;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`${eng}: ${msg}`);
            resetStreamBeforeRetry();
            if (isRateLimitOrQuotaError(err)) {
              hitRateLimit = true;
              rateLimitReason = msg;
            }
          }
        }

        if (
          !hitRateLimit &&
          idx === 0 &&
          accAttempt === 0 &&
          fallbackSpec.model &&
          fallbackSpec.model !== primaryModelForEng &&
          (!fallbackSpec.cliEngine || fallbackSpec.cliEngine === eng) &&
          isModelCompatibleWithCliEngine(eng, fallbackSpec.model) &&
          !run.controller.signal.aborted
        ) {
          resetStreamBeforeRetry();
          try {
            const fbText = await runCliEngine(eng, bin, cliPromptForEng, run, onDelta, {
              model: fallbackSpec.model,
              effortLevel:
                mapWorkflowEffortToNative(opts.bot.effortLevel, eng === "antigravity" || eng === "antigravity-acp" ? "agy" : eng, fallbackSpec.model) ??
                opts.bot.effortLevel,
              env: cliEnv,
              cwd: effectiveCwd,
              addDirs: effectiveAddDirs,
              autoApprove: effectiveAutoApprove,
              readOnly: effectiveReadOnly,
              sessionRole: opts.sessionRole,
              imagePaths: opts.imagePaths,
              ...(cliSystemPromptForEng ? { systemPrompt: cliSystemPromptForEng } : {}),
              ...(collabBridge
                ? {
                    claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                    codexConfigOverrides: collabBridge.codexConfigOverrides,
                  }
                : {}),
              onStatus: opts.onStatus,
              onToolEvent: opts.onToolEvent,
              onSessionId,
              onUsage: wrappedOnUsage,
              onActivity: opts.onActivity,
              onSpawnPid: handleSpawnPid,
            });
            if (fbText) {
              markTurnLastSeen();
              return fbText;
            }
          } catch (fbErr) {
            const msg = fbErr instanceof Error ? fbErr.message : String(fbErr);
            errors.push(`${eng} (${fallbackSpec.model}): ${msg}`);
            resetStreamBeforeRetry();
            if (isRateLimitOrQuotaError(fbErr)) {
              hitRateLimit = true;
              rateLimitReason = msg;
            }
          }
        }
      } finally {
        releaseIpSlot();
      }

      if (hitRateLimit && !run.controller.signal.aborted) {
        markAccountRateLimited(eng, currentCliCtx.profile.id, {
          reason: rateLimitReason || "HTTP 429 / quota exhausted",
        });
        const nextSameEngine = findNextAvailableSameEngineAccount(
          store.dataDir,
          eng,
          triedEngAccounts,
          store,
          primaryModelForEng,
        );
        if (nextSameEngine) {
          opts.onStatus?.(`当前账号额度已满，已自动切换至同引擎备用账号「${nextSameEngine.label}」`);
          currentCliCtx = resolveAccountExecutionContext(store.dataDir, eng, nextSameEngine.id);
          resetStreamBeforeRetry();
          continue;
        }
      }
      break;
    }
  }

  const fallbackCreds =
    (fallbackSpec.engine ? resolveApiCredentials(store.dataDir, fallbackSpec.engine) : null) ??
    primaryAccountCtx.apiCreds ??
    resolveApiCredentials(store.dataDir, effectiveBot.engine);
  if (fallbackCreds && !run.controller.signal.aborted) {
    resetStreamBeforeRetry();
    const apiModel = fallbackSpec.model || fallbackCreds.model;
    try {
      return await runOpenAiStream(
        { ...fallbackCreds, model: apiModel },
        effectiveSystemContext,
        effectiveUserPrompt,
        run.controller.signal,
        onDelta,
        opts.onActivity,
        {
          effortLevel:
            mapWorkflowEffortToNative(effectiveBot.effortLevel, fallbackSpec.engine ?? effectiveBot.engine, apiModel) ??
            effectiveBot.effortLevel,
          maxTokens: guardMaxSingleTurnTokens,
          onUsage: opts.onUsage,
        },
      );
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return `当前未能连接到 ${effectiveBot.engine} 引擎${errors.length ? `（${errors[0]}）` : ""}。请前往「设置 → AI 引擎账号」检查本地 CLI（agy / codex / claude / gemini）登录状态或配置 API Key。`;
}
