import fs from "node:fs";
import { type AiEngineId, type AppBootstrapSnapshot, type Bot, type FileContextCapsule, type Message, compileSkillForModel } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { listVaultKeys, loadUserSettings } from "../runtime/settings-store.ts";
import { isCadencePreviewEnabled, runCadencePreview } from "./cadence-preview.ts";
import {
  resolveAccountExecutionContext,
  resolveAntigravityAcpBinary,
  resolveApiCredentials,
  resolveCliBinary,
} from "./engines.ts";
import { type CliEngineId, type StreamRunHandle, runCliEngine, runOpenAiStream } from "./stream-exec.ts";

interface ActiveRun extends StreamRunHandle {
  botId: string;
  messageId: string;
  userPrompt: string;
  streamedText: string;
  steered?: boolean;
}

const activeRuns = new Map<string, ActiveRun>();

export function isThreadAiRunActive(threadId?: string | null, botId?: string | null): boolean {
  if (threadId) {
    if (activeRuns.has(threadId)) return true;
    for (const [key, run] of activeRuns.entries()) {
      if (key.startsWith(`${threadId}::`) && (!botId || run.botId === botId)) {
        return true;
      }
    }
  }
  if (botId) {
    for (const run of activeRuns.values()) {
      if (run.botId === botId) return true;
    }
  }
  return false;
}

export function buildSystemContext(
  snap: AppBootstrapSnapshot,
  threadId: string,
  bot: Bot,
  isGroup: boolean,
  contextCapsule?: FileContextCapsule | null,
  store?: ThreePaceStore,
): string {
  const settings = store ? loadUserSettings(store) : null;
  const parts: string[] = [
    `You are ${bot.name} (${bot.title}).`,
    bot.systemPrompt,
    bot.memoryGeneral ? `[General Memory]\n${bot.memoryGeneral}` : "",
  ];

  const shieldPrivateInGroup = settings ? settings.security.shieldPrivateMem : false;
  const allowPrivateMem = !isGroup || (!shieldPrivateInGroup && bot.callPolicy.exposeOwnerPrivateMemoryInGroups);
  if (allowPrivateMem && bot.memoryOwnerPrivate) {
    parts.push(`[Owner Private Memory]\n${bot.memoryOwnerPrivate}`);
  }

  const aboutMe = settings?.profile.aboutMe?.trim();
  if (aboutMe) {
    parts.push(`[About the User (${snap.me.name || "User"})]\n${aboutMe}`);
  }

  const enabledMcpNames = (snap.mcpServers ?? []).filter((m) => m.enabled).map((m) => m.name);
  if (enabledMcpNames.length > 0) {
    parts.push(`[Connected Apps & MCP]\n${enabledMcpNames.join(", ")}`);
  }

  if (store) {
    const vaultKeyNames = listVaultKeys(store.dataDir).map((k) => k.name);
    if (vaultKeyNames.length > 0) {
      parts.push(`[Available Vault Keys]\n${vaultKeyNames.join(", ")}`);
    }
  }

  const thread = snap.threads.find((t) => t.id === threadId);
  const group = snap.groups.find(
    (g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId),
  );

  const rawPresetId =
    group && group.thinkingPresetId !== undefined
      ? group.thinkingPresetId
      : snap.activeThinkingPresetId;
  const effectivePresetId =
    typeof rawPresetId === "string" && rawPresetId.trim() && rawPresetId.trim() !== "none"
      ? rawPresetId.trim()
      : null;

  if (effectivePresetId) {
    const preset = (snap.thinkingPresets ?? []).find((p) => p.id === effectivePresetId);
    if (preset?.slotSkillMap) {
      const compiledModules: string[] = [];
      const seenSkillIds = new Set<string>();
      for (const [slotName, skillId] of Object.entries(preset.slotSkillMap)) {
        if (!skillId || seenSkillIds.has(skillId)) continue;
        seenSkillIds.add(skillId);
        const skill = (snap.skills ?? []).find((s) => s.id === skillId && s.installed);
        if (!skill) continue;
        const compiled = compileSkillForModel(skill, bot.model, bot.engine);
        if (compiled.trim()) {
          compiledModules.push(`### [${slotName}] ${skill.name}\n${compiled}`);
        }
      }
      if (compiledModules.length > 0) {
        parts.push(`[Active Thinking Modules — Auto-invoke when situation matches]\n${compiledModules.join("\n\n")}`);
      }
    }
  }

  if (Array.isArray(bot.skillIds) && bot.skillIds.length > 0) {
    const compiledEquipped: string[] = [];
    for (const skillId of bot.skillIds) {
      const skill = (snap.skills ?? []).find((s) => s.id === skillId);
      if (!skill) continue;
      const compiled = compileSkillForModel(skill, bot.model, bot.engine);
      if (compiled.trim()) {
        compiledEquipped.push(`### ${skill.name}\n${compiled}`);
      }
    }
    if (compiledEquipped.length > 0) {
      parts.push(`[Equipped Bot Skills]\n${compiledEquipped.join("\n\n")}`);
    }
  }

  const project = thread?.projectId
    ? snap.projects.find((p) => p.id === thread.projectId)
    : group?.projectId
      ? snap.projects.find((p) => p.id === group.projectId)
      : undefined;
  if (project) {
    const activeNorms = (project.normDocs ?? [])
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order);
    if (activeNorms.length > 0) {
      const formattedNorms = activeNorms
        .map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim()}`)
        .join("\n\n");
      parts.push(`[Project: ${project.name} — Norms & Memory]\n${formattedNorms}`);
      const sharedMd = project.sharedMarkdown?.trim();
      if (sharedMd && !activeNorms.some((d) => d.content.includes(sharedMd))) {
        parts.push(`[Project: ${project.name}]\n${sharedMd}`);
      }
    } else if (project.sharedMarkdown?.trim()) {
      parts.push(`[Project: ${project.name}]\n${project.sharedMarkdown.trim()}`);
    }
  } else if (group?.normDocs?.length) {
    const groupNorms = group.normDocs
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order);
    if (groupNorms.length > 0) {
      const formattedGroupNorms = groupNorms
        .map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim()}`)
        .join("\n\n");
      parts.push(`[Group: ${group.name} — Norms & Memory]\n${formattedGroupNorms}`);
    }
  }
  if (contextCapsule) {
    const doc = snap.docs.find((d) => d.id === contextCapsule.targetId);
    if (doc?.kind === "sheet" && doc.sheets?.[0]) {
      const preview = doc.sheets[0].rows.slice(0, 30).map((r) => r.map((c) => c.raw).join("\t")).join("\n");
      parts.push(`[Attached Sheet: ${doc.title}${contextCapsule.selectionLabel ? ` (${contextCapsule.selectionLabel})` : ""}]\n${preview}`);
    } else if (doc) {
      parts.push(`[Attached Doc: ${doc.title}]\n${doc.content.slice(0, 6000)}`);
    } else if (contextCapsule.targetKind === "local_file" && fs.existsSync(contextCapsule.targetId)) {
      try {
        parts.push(`[Attached File: ${contextCapsule.title}]\n${fs.readFileSync(contextCapsule.targetId, "utf8").slice(0, 6000)}`);
      } catch { /* ignore unreadable file */ }
    }
  }
  const history = (snap.messagesByThread[threadId] ?? []).slice(-10);
  const recentAttachments = history
    .flatMap((m) => m.attachments ?? [])
    .slice(-6);
  if (recentAttachments.length > 0) {
    const attLines = recentAttachments.map((att) => {
      const pathNote = att.localPath ? ` (Local file path: ${att.localPath})` : "";
      const previewNote = att.textPreview ? `\nContent preview:\n${att.textPreview.slice(0, 4000)}` : "";
      return `- [${att.kind.toUpperCase()}] ${att.name}${pathNote}${previewNote}`;
    });
    parts.push(`[Attached Files & Images — inspect local file paths directly when needed]\n${attLines.join("\n\n")}`);
  }
  if (history.length > 0) {
    const lines = history.map((m) => `${m.senderName || m.role}: ${m.text}`).join("\n");
    parts.push(`[Recent Conversation]\n${lines}`);
  }
  return parts.filter(Boolean).join("\n\n");
}

function parseFallbackSpec(spec: string): { engine?: AiEngineId; cliEngine?: CliEngineId; model?: string } {
  const raw = spec.trim();
  if (!raw) return {};
  const knownEngines = new Set<string>(["codex", "claude", "gemini", "openai", "antigravity", "antigravity-acp"]);
  if (knownEngines.has(raw)) {
    const eng = raw as AiEngineId;
    const cliEng: CliEngineId | undefined =
      eng === "openai" ? undefined : eng === "antigravity" ? "antigravity-acp" : eng;
    return { engine: eng, cliEngine: cliEng };
  }
  const sepMatch = raw.match(/^([a-z0-9_-]+)[:/](.+)$/i);
  if (sepMatch && knownEngines.has(sepMatch[1]!.toLowerCase())) {
    const eng = sepMatch[1]!.toLowerCase() as AiEngineId;
    const cliEng: CliEngineId | undefined =
      eng === "openai" ? undefined : eng === "antigravity" ? "antigravity-acp" : eng;
    return { engine: eng, cliEngine: cliEng, model: sepMatch[2]!.trim() };
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith("claude")) return { engine: "claude", cliEngine: "claude", model: raw };
  if (lower.startsWith("gemini")) return { engine: "gemini", cliEngine: "antigravity-acp", model: raw };
  if (lower.startsWith("gpt-") || lower.startsWith("o3") || lower.startsWith("o4")) {
    return { engine: "openai", cliEngine: "codex", model: raw };
  }
  return { model: raw };
}

export async function runSinglePrompt(
  store: ThreePaceStore,
  opts: {
    bot: Bot;
    systemContext: string;
    userPrompt: string;
    imagePaths?: string[];
    run?: StreamRunHandle;
    onDelta?: (d: string) => void;
  },
): Promise<string> {
  const run = opts.run ?? { controller: new AbortController() };
  const onDelta = opts.onDelta ?? (() => {});
  const settings = loadUserSettings(store);
  const fallbackSpec = parseFallbackSpec(settings.ai.fallbackModel);

  let effectiveSystemContext = opts.systemContext;
  const aboutMe = settings.profile.aboutMe?.trim();
  if (aboutMe && !effectiveSystemContext.includes("[About the User")) {
    const userName = store.getSnapshot().me.name || "User";
    effectiveSystemContext = `${effectiveSystemContext}\n\n[About the User (${userName})]\n${aboutMe}`;
  }

  const fullPrompt = `${effectiveSystemContext}\n\n[User Request]\n${opts.userPrompt}`;

  const cliCandidates: CliEngineId[] = [];
  if (
    opts.bot.engine === "codex" ||
    opts.bot.engine === "claude" ||
    opts.bot.engine === "gemini" ||
    opts.bot.engine === "antigravity-acp"
  ) {
    cliCandidates.push(opts.bot.engine);
  } else if (opts.bot.engine === "antigravity") {
    cliCandidates.push("antigravity-acp");
  }
  if (fallbackSpec.cliEngine && !cliCandidates.includes(fallbackSpec.cliEngine)) {
    cliCandidates.push(fallbackSpec.cliEngine);
  }
  for (const fallback of ["antigravity-acp", "codex", "claude", "gemini"] as const) {
    if (!cliCandidates.includes(fallback)) cliCandidates.push(fallback);
  }

  const primaryAccountCtx = resolveAccountExecutionContext(
    store.dataDir,
    opts.bot.engine,
    opts.bot.accountProfileId,
  );

  const errors: string[] = [];
  if (opts.bot.engine === "openai") {
    const creds = primaryAccountCtx.apiCreds ?? resolveApiCredentials(store.dataDir, "openai");
    if (creds) {
      const primaryModel = opts.bot.model || creds.model;
      try {
        return await runOpenAiStream({ ...creds, model: primaryModel }, effectiveSystemContext, opts.userPrompt, run.controller.signal, onDelta);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        if (fallbackSpec.model && fallbackSpec.model !== primaryModel && !run.controller.signal.aborted) {
          try {
            return await runOpenAiStream({ ...creds, model: fallbackSpec.model }, effectiveSystemContext, opts.userPrompt, run.controller.signal, onDelta);
          } catch (fbErr) {
            errors.push(fbErr instanceof Error ? fbErr.message : String(fbErr));
          }
        }
      }
    }
  }

  for (let idx = 0; idx < cliCandidates.length; idx++) {
    const eng = cliCandidates[idx]!;
    if (run.controller.signal.aborted) return "";
    const bin = eng === "antigravity-acp" || eng === "antigravity"
      ? resolveAntigravityAcpBinary()
      : resolveCliBinary(eng);
    if (!bin) continue;

    const cliEnv =
      idx === 0
        ? primaryAccountCtx.env
        : resolveAccountExecutionContext(store.dataDir, eng, undefined).env;
    const primaryModelForEng = idx === 0 ? opts.bot.model : (fallbackSpec.model ?? opts.bot.model);
    try {
      const text = await runCliEngine(eng, bin, fullPrompt, run, onDelta, {
        model: primaryModelForEng,
        env: cliEnv,
        imagePaths: opts.imagePaths,
      });
      if (text) return text;
    } catch (err) {
      errors.push(`${eng}: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (
      idx === 0 &&
      fallbackSpec.model &&
      fallbackSpec.model !== primaryModelForEng &&
      (!fallbackSpec.cliEngine || fallbackSpec.cliEngine === eng) &&
      !run.controller.signal.aborted
    ) {
      try {
        const fbText = await runCliEngine(eng, bin, fullPrompt, run, onDelta, {
          model: fallbackSpec.model,
          env: cliEnv,
        });
        if (fbText) return fbText;
      } catch (fbErr) {
        errors.push(`${eng} (${fallbackSpec.model}): ${fbErr instanceof Error ? fbErr.message : String(fbErr)}`);
      }
    }
  }

  const fallbackCreds =
    (fallbackSpec.engine ? resolveApiCredentials(store.dataDir, fallbackSpec.engine) : null) ??
    primaryAccountCtx.apiCreds ??
    resolveApiCredentials(store.dataDir, opts.bot.engine);
  if (fallbackCreds && !run.controller.signal.aborted) {
    const apiModel = fallbackSpec.model || fallbackCreds.model;
    try {
      return await runOpenAiStream({ ...fallbackCreds, model: apiModel }, effectiveSystemContext, opts.userPrompt, run.controller.signal, onDelta);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return `当前未能连接到 ${opts.bot.engine} 引擎${errors.length ? `（${errors[0]}）` : ""}。请前往「设置 → AI 引擎账号」检查本地 CLI（agy / codex / claude / gemini）登录状态或配置 API Key。`;
}

export function stopThreadAiRun(store: ThreePaceStore, threadId: string): { ok: boolean; stopped: boolean } {
  const matchingEntries: Array<[string, ActiveRun]> = [];
  for (const [key, run] of activeRuns.entries()) {
    if (key === threadId || key.startsWith(`${threadId}::`)) {
      matchingEntries.push([key, run]);
    }
  }
  if (matchingEntries.length === 0) return { ok: true, stopped: false };

  for (const [key, existing] of matchingEntries) {
    activeRuns.delete(key);
    terminateRunGracefully(existing);

    let finalText = "";
    store.mutate("ai_run_stopped", (snap) => {
      const bot = snap.bots.find((b) => b.id === existing.botId);
      if (bot) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeSurface = null;
        bot.currentActivity = null;
      }
      const msg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === existing.messageId);
      if (msg) {
        if (!msg.text.trim()) {
          msg.text = existing.streamedText.trim()
            ? `${existing.streamedText.trim()}\n\n（已手动停止生成）`
            : "（已手动停止生成）";
        }
        finalText = msg.text;
      }
    });
    store.broadcast({ type: "stream_done", threadId, messageId: existing.messageId, botId: existing.botId, text: finalText, at: Date.now() });
  }
  return { ok: true, stopped: true };
}

function terminateRunGracefully(run: ActiveRun): void {
  run.controller.abort();
  const child = run.child;
  if (!child) return;
  try {
    child.kill("SIGTERM");
    const forceKill = setTimeout(() => {
      try {
        if (!child.killed && child.exitCode === null) child.kill("SIGKILL");
      } catch {
        // ignore already exited child
      }
    }, 1_500);
    forceKill.unref?.();
  } catch {
    // ignore
  }
}

export function steerThreadAiRun(
  store: ThreePaceStore,
  threadId: string,
  steeringText: string,
): { steered: boolean; mergedPrompt: string; previousPartial: string } {
  const prev = activeRuns.get(threadId);
  if (!prev) {
    return { steered: false, mergedPrompt: steeringText, previousPartial: "" };
  }
  prev.steered = true;
  activeRuns.delete(threadId);
  terminateRunGracefully(prev);

  const partial = prev.streamedText.trim();
  const finalPrevText = partial ? `${partial}\n\n（已根据你的新指令调整方向）` : "（已根据你的新指令调整方向）";
  store.mutate("ai_run_steered", (snap) => {
    const prevBot = snap.bots.find((b) => b.id === prev.botId);
    if (prevBot) {
      prevBot.busy = false;
      prevBot.currentActivity = null;
    }
    const msg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === prev.messageId);
    if (msg) msg.text = finalPrevText;
  });
  store.broadcast({
    type: "stream_done",
    threadId,
    messageId: prev.messageId,
    botId: prev.botId,
    text: finalPrevText,
    at: Date.now(),
  });

  const partialSection = partial ? `\n\n[Partial Draft Before Steering]\n${partial.slice(0, 1200)}` : "";
  const mergedPrompt = `${prev.userPrompt}${partialSection}\n\n[User Soft-Steer Interruption]\n${steeringText}`;
  return { steered: true, mergedPrompt, previousPartial: partial };
}

export interface StartThreadAiRunParams {
  threadId: string;
  bot: Bot;
  userMsg: Message;
  isGroup: boolean;
  contextCapsule?: FileContextCapsule | null;
  timeoutMs?: number;
  allowConcurrentInThread?: boolean;
  customRunner?: (ctx: {
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    userPrompt: string;
    systemContext: string;
  }) => Promise<string>;
}

export function startThreadAiRun(
  store: ThreePaceStore,
  params: StartThreadAiRunParams,
): Message {
  const steer = params.allowConcurrentInThread
    ? { steered: false, mergedPrompt: params.userMsg.text, previousPartial: "" }
    : steerThreadAiRun(store, params.threadId, params.userMsg.text);
  const effectivePrompt = steer.mergedPrompt;
  const runKey = params.allowConcurrentInThread
    ? `${params.threadId}::${params.bot.id}`
    : params.threadId;

  const placeholder: Message = {
    id: makeId("msg"), threadId: params.threadId, role: "bot", senderBotId: params.bot.id,
    senderName: params.bot.name, kind: "text", text: "", replyToId: params.userMsg.id,
    contextCapsule: params.contextCapsule ?? null, createdAt: Date.now(),
  };

  store.mutate("ai_run_started", (snap, helpers) => {
    const bot = snap.bots.find((b) => b.id === params.bot.id);
    if (bot) {
      bot.busy = true;
      bot.turnPhase = "starting";
      bot.currentActivity = steer.steered
        ? `正在调整方向：${params.userMsg.text.slice(0, 24)}`
        : `正在响应：${params.userMsg.text.slice(0, 28)}`;
    }
    (snap.messagesByThread[params.threadId] ??= []).push(placeholder);
    helpers.emitMessage(placeholder);
  });

  const run: ActiveRun = {
    controller: new AbortController(),
    botId: params.bot.id,
    messageId: placeholder.id,
    userPrompt: effectivePrompt,
    streamedText: "",
  };
  activeRuns.set(runKey, run);
  const startedAt = Date.now();
  const snapForCtx = store.getSnapshot();
  const systemContext = buildSystemContext(snapForCtx, params.threadId, params.bot, params.isGroup, params.contextCapsule, store);

  const timeoutMs = params.timeoutMs ?? 180_000;
  let timedOut = false;
  let forceUnblockTimeout: ((reason?: Error) => void) | null = null;
  const timeoutBarrier = new Promise<never>((_resolve, reject) => {
    forceUnblockTimeout = reject;
  });
  timeoutBarrier.catch(() => { /* prevent unhandled rejection if settled after work */ });

  const watchdog = setTimeout(() => {
    timedOut = true;
    run.controller.abort();
    terminateRunGracefully(run);
    const grace = setTimeout(() => {
      forceUnblockTimeout?.(new Error(`AI run timed out after ${timeoutMs}ms`));
    }, 30);
    grace.unref?.();
  }, timeoutMs);
  watchdog.unref?.();

  let markedThinking = false;
  const onDelta = (delta: string) => {
    if (activeRuns.get(runKey) !== run) return;
    if (!markedThinking) {
      markedThinking = true;
      store.mutate("ai_run_thinking", (snap) => {
        const b = snap.bots.find((item) => item.id === params.bot.id);
        if (b) b.turnPhase = "thinking";
      });
    }
    streamed += delta;
    run.streamedText = streamed;
    store.broadcast({ type: "stream_delta", threadId: params.threadId, messageId: placeholder.id, botId: params.bot.id, delta, at: Date.now() });
  };

  let streamed = "";

  void (async () => {
    let finalOutput = "";
    let runErr: unknown = null;
    try {
      const workPromise = params.customRunner
        ? params.customRunner({ signal: run.controller.signal, onDelta, userPrompt: effectivePrompt, systemContext })
        : isCadencePreviewEnabled(store.dataDir)
          ? runCadencePreview({
              bot: params.bot,
              userPrompt: effectivePrompt,
              capsule: params.contextCapsule,
              signal: run.controller.signal,
              onStage: (activity) => {
                if (activeRuns.get(runKey) !== run) return;
                store.mutate("ai_stage", (snap) => {
                  const b = snap.bots.find((item) => item.id === params.bot.id);
                  if (b) b.currentActivity = activity;
                });
              },
              onDelta,
            })
          : runSinglePrompt(store, {
              bot: params.bot,
              systemContext,
              userPrompt: effectivePrompt,
              imagePaths: (params.userMsg.attachments ?? [])
                .filter((a) => a.kind === "image" && a.localPath && fs.existsSync(a.localPath))
                .map((a) => a.localPath!),
              run,
              onDelta,
            });
      workPromise.catch(() => { /* handled via Promise.race */ });
      const finalText = await Promise.race([workPromise, timeoutBarrier]);
      finalOutput = (finalText || streamed).trim();
    } catch (err) {
      runErr = err;
    } finally {
      clearTimeout(watchdog);
      if (activeRuns.get(runKey) === run) {
        activeRuns.delete(runKey);
        const partial = streamed.trim();
        const fallbackText = timedOut
          ? `${partial ? `${partial}\n\n` : ""}（响应超时已自动终止，请重试或精简问题）`
          : runErr
            ? `${partial ? `${partial}\n\n` : ""}（生成中断：${runErr instanceof Error ? runErr.message : String(runErr)}）`
            : "（无输出）";
        const output = finalOutput || fallbackText;
        const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        let resolvedText = output;

        store.mutate(runErr || timedOut ? "ai_run_failed" : "ai_run_completed", (snap) => {
          const bot = snap.bots.find((b) => b.id === params.bot.id);
          if (bot) {
            bot.busy = false;
            bot.turnPhase = "idle";
            bot.activeSurface = null;
            bot.currentActivity = null;
          }
          const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
          if (msg) {
            if (!msg.text.trim() || finalOutput) {
              msg.text = output;
            }
            resolvedText = msg.text || fallbackText;
            msg.text = resolvedText;
            const runReviews = (snap.reviewDiffs ?? [])
              .filter((r) => r.threadId === params.threadId && r.botId === params.bot.id && r.createdAt >= startedAt - 1000)
              .map((r) => r.id);
            if (runReviews.length > 0) {
              msg.reviewDiffIds = Array.from(new Set([...(msg.reviewDiffIds ?? []), ...runReviews]));
            }
          }
          const thread = snap.threads.find((t) => t.id === params.threadId);
          if (thread) {
            thread.lastMessagePreview = resolvedText.slice(0, 120);
            thread.lastMessageAt = Date.now();
          }
          if (!runErr && !timedOut) {
            const modelEntry =
              snap.models.find((m) => m.engine === params.bot.engine && m.model === params.bot.model) ??
              snap.models.find((m) => m.engine === params.bot.engine);
            if (modelEntry) {
              const prevCount = modelEntry.localTasksCount;
              modelEntry.localTasksCount = prevCount + 1;
              modelEntry.avgDurationSec = Number(((modelEntry.avgDurationSec * prevCount + elapsedSec) / (prevCount + 1)).toFixed(2));
            }
          }
        });
        store.broadcast({
          type: "stream_done",
          threadId: params.threadId,
          messageId: placeholder.id,
          botId: params.bot.id,
          text: resolvedText,
          at: Date.now(),
        });
      }
    }
  })();

  return placeholder;
}

export {
  type ModelLabArenaCandidate,
  type ModelLabArenaInput,
  type ModelLabArenaResultItem,
  type ModelLabCandidateInput,
  type ModelLabJudgeResult,
  type ModelLabJudgeScoreItem,
  parseBlindJudgeScores,
  runModelLabArena,
} from "./model-lab-arena.ts";

export function stopAllAiRuns(): void {
  for (const [, run] of activeRuns) {
    terminateRunGracefully(run);
  }
  activeRuns.clear();
}
