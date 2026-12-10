import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  type AiEngineId,
  type ArenaContestantRunState,
  type ArenaContestantSpec,
  type ArenaContestantWorkflowConfig,
  type ArenaJudgeScore,
  type ArenaJudgeSpec,
  type ArenaMediaKind,
  type ArenaPromptBankItem,
  type ArenaV2Session,
  type Bot,
  type CoreWorkflowRhythm,
  type DocItem,
  type Message,
  type ScoreboardDomainId,
  compileSkillForModel,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { cleanupSandboxSession, createSandboxSession } from "../runtime/linux-sandbox.ts";
import { formatModelDisplayName, resolveAccountExecutionContext } from "./engines.ts";
import { runSinglePrompt } from "./runner.ts";
import type { StreamRunHandle } from "./stream-exec.ts";

const execFileAsync = promisify(execFile);

export type ModelLabSystemPromptMode = "none" | "default" | "bot" | "custom";
export type ModelLabEffortLevel = "low" | "medium" | "high" | "max";

export interface ModelLabCandidateInput {
  id: string;
  engine: AiEngineId;
  model: string;
  label: string;
  accountProfileId?: string | null;
  effortLevel?: ModelLabEffortLevel | null;
  systemPromptMode?: ModelLabSystemPromptMode;
  customSystemPrompt?: string | null;
  sourceBotId?: string | null;
  skillIds?: string[];
  rhythmId?: string | null;
}

export type ModelLabArenaCandidate = ModelLabCandidateInput;

export interface ModelLabJudgeScoreItem {
  candidateId: string;
  slot?: string;
  score: number;
  comment?: string;
}

export interface ModelLabJudgeResult {
  judgeId: string;
  judgeLabel: string;
  engine: AiEngineId;
  model: string;
  ok: boolean;
  scores: ModelLabJudgeScoreItem[];
  error?: string;
}

export interface ModelLabArenaInput {
  prompt: string;
  domain?: ScoreboardDomainId;
  skillId?: string | null;
  thinkingPresetId?: string | null;
  candidates: ModelLabCandidateInput[];
  judges?: ModelLabCandidateInput[];
}

export interface ModelLabArenaResultItem {
  id: string;
  slot?: string;
  engine: AiEngineId;
  model: string;
  label: string;
  effortLevel?: ModelLabEffortLevel | null;
  systemPromptMode?: ModelLabSystemPromptMode;
  customSystemPrompt?: string | null;
  sourceBotId?: string | null;
  sourceBotName?: string | null;
  skillIds?: string[];
  skillNames: string[];
  rhythmId?: string | null;
  rhythmName?: string | null;
  compiledSkillPreview?: string;
  output: string;
  durationMs: number;
  charCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  metricsEstimated: boolean;
  ok: boolean;
  error?: string;
}

export interface ModelLabArenaRunRecord {
  id: string;
  createdAt: number;
  prompt: string;
  domain?: ScoreboardDomainId;
  results: ModelLabArenaResultItem[];
  judgeResults?: ModelLabJudgeResult[];
  bestScore?: number | null;
}

const MAX_ARENA_CANDIDATES = 12;
const ARENA_TIMEOUT_MS = 60_000;
const JUDGE_TIMEOUT_MS = 45_000;
export const MODEL_LAB_RUNS_FILENAME = "model-lab-runs.json";
const MAX_PERSISTED_RUNS = 100;

function getRunsFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), MODEL_LAB_RUNS_FILENAME);
}

export function listModelLabRuns(dataDir: string): ModelLabArenaRunRecord[] {
  try {
    const filePath = getRunsFilePath(dataDir);
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ModelLabArenaRunRecord =>
          Boolean(item && typeof item === "object" && typeof (item as ModelLabArenaRunRecord).id === "string"),
      )
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  } catch {
    return [];
  }
}

function writeModelLabRuns(dataDir: string, runs: ModelLabArenaRunRecord[]): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getRunsFilePath(dirKey);
  const tmpPath = path.join(dirKey, `.${MODEL_LAB_RUNS_FILENAME}.${process.pid}.${Date.now()}.tmp`);
  const bounded = runs
    .slice()
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, MAX_PERSISTED_RUNS);
  try {
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(bounded, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function saveModelLabRun(dataDir: string, record: ModelLabArenaRunRecord): ModelLabArenaRunRecord {
  const existing = listModelLabRuns(dataDir).filter((r) => r.id !== record.id);
  existing.unshift(record);
  writeModelLabRuns(dataDir, existing);
  return record;
}

export function deleteModelLabRun(dataDir: string, id: string): boolean {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const existing = listModelLabRuns(dataDir);
  const next = existing.filter((r) => r.id !== cleanId);
  if (next.length === existing.length) return false;
  writeModelLabRuns(dataDir, next);
  return true;
}

export function estimateTokenCount(text: string): number {
  const cleaned = (text ?? "").trim();
  if (!cleaned) return 0;
  let cjkChars = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkChars += 1;
    }
  }
  const nonCjkChars = cleaned.length - cjkChars;
  return Math.max(1, Math.round(cjkChars / 1.5 + nonCjkChars / 4));
}

/** Realistic per-1M-token reference pricing [inputUsdPer1M, outputUsdPer1M] by model family */
function resolveReferencePricingPer1M(model: string): [number, number] {
  const lower = (model ?? "").toLowerCase();
  if (lower.includes("fable")) return [15, 75];
  if (lower.includes("opus")) {
    if (lower.includes("opus-5") || lower.includes("opus-4-5") || lower.includes("opus-4.5")) {
      return [4, 20];
    }
    return [15, 75];
  }
  if (lower.includes("sonnet")) return [3, 15];
  if (lower.includes("haiku")) return [0.8, 4];
  if (lower.includes("gpt-6") || lower.includes("astra")) return [10, 50];
  if (lower.includes("gpt-5") && lower.includes("mini")) return [0.4, 1.6];
  if (lower.includes("gpt-4.1-mini") || lower.includes("gpt-4o-mini") || lower.includes("luna")) return [0.4, 1.6];
  if (lower.includes("gpt-5") || lower.includes("gpt-4.1") || lower.includes("o3") || lower.includes("o1") || lower.includes("codex")) {
    return [2.5, 10];
  }
  if (lower.includes("gemini")) {
    if (lower.includes("carbon")) return [2.5, 15];
    if (lower.includes("argon")) return [2.0, 12];
    if (lower.includes("neon")) return [1.25, 10];
    if (lower.includes("flash") || lower.includes("hydrogen")) return [0.15, 0.6];
    return [1.25, 10];
  }
  if (lower.includes("deepseek")) return [0.27, 1.1];
  if (lower.includes("qwen") || lower.includes("kimi") || lower.includes("glm") || lower.includes("minimax")) {
    return [0.5, 2.0];
  }
  if (lower.includes("grok")) return [3, 15];
  return [2.0, 8.0];
}

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const [inRate, outRate] = resolveReferencePricingPer1M(model);
  const usd = (inputTokens * inRate + outputTokens * outRate) / 1_000_000;
  return Number(usd.toFixed(6));
}

function compileRhythmDirective(rhythm: CoreWorkflowRhythm): string {
  const lines: string[] = [
    `[Active Workflow Rhythm: ${rhythm.name}]`,
    ...(rhythm.description ? [`Description: ${rhythm.description}`] : []),
    `Execution style: ${rhythm.execution} | Work mode: ${rhythm.workMode} | Effort: ${rhythm.defaultEffort} | Dispatch: ${rhythm.dispatchStrategy} | Verification: ${rhythm.verification}`,
  ];
  if (rhythm.execution === "tdd") {
    lines.push("Directive: Follow Test-Driven Development — define verifiable test cases and edge conditions before proposing implementation.");
  } else if (rhythm.execution === "sdd") {
    lines.push("Directive: Follow Spec-Driven Development — lay out explicit interface contracts, invariants, and acceptance criteria first.");
  } else if (rhythm.execution === "confirm_first") {
    lines.push("Directive: Present a concise structured plan with clear trade-offs and risks before concrete execution details.");
  } else if (rhythm.execution === "verify_on_edit") {
    lines.push("Directive: Pair every concrete change with an explicit verification command or invariant check.");
  }
  if (rhythm.verification === "independent_review") {
    lines.push("Verification: Include a self-audit checklist of potential failure modes, edge cases, and regressions.");
  } else if (rhythm.verification === "auto_check") {
    lines.push("Verification: Provide concrete automated verification steps.");
  }
  return lines.join("\n");
}

function slotLabelForIndex(idx: number): string {
  if (idx < 26) return String.fromCharCode(65 + idx);
  return `C${idx + 1}`;
}

export function parseBlindJudgeScores(
  rawText: string,
  slotToCandidateId: ReadonlyMap<string, string>,
): ModelLabJudgeScoreItem[] {
  const cleaned = rawText.trim();
  if (!cleaned) return [];

  const mapParsedArray = (arr: unknown[]): ModelLabJudgeScoreItem[] => {
    const out: ModelLabJudgeScoreItem[] = [];
    const seen = new Set<string>();
    for (const entry of arr) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const rawSlot = String(obj.slot ?? obj.candidate ?? obj.id ?? "")
        .trim()
        .replace(/^候选\s*/i, "")
        .toUpperCase();
      const candidateId = slotToCandidateId.get(rawSlot);
      const numScore = Number(obj.score);
      if (!candidateId || seen.has(candidateId) || !Number.isFinite(numScore)) continue;
      seen.add(candidateId);
      const score = Math.max(0, Math.min(100, Math.round(numScore)));
      const comment = typeof obj.comment === "string" && obj.comment.trim() ? obj.comment.trim() : undefined;
      out.push({
        candidateId,
        slot: rawSlot,
        score,
        ...(comment ? { comment } : {}),
      });
    }
    return out;
  };

  // 1. Try fenced JSON or outermost JSON object/array
  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonCandidates = [
    fencedMatch?.[1]?.trim(),
    cleaned,
    cleaned.match(/\{[\s\S]*\}/)?.[0],
    cleaned.match(/\[[\s\S]*\]/)?.[0],
  ].filter((s): s is string => Boolean(s));

  for (const snippet of jsonCandidates) {
    try {
      const parsed = JSON.parse(snippet) as unknown;
      if (Array.isArray(parsed)) {
        const mapped = mapParsedArray(parsed);
        if (mapped.length > 0) return mapped;
      } else if (parsed && typeof parsed === "object") {
        const rec = parsed as Record<string, unknown>;
        if (Array.isArray(rec.scores)) {
          const mapped = mapParsedArray(rec.scores);
          if (mapped.length > 0) return mapped;
        }
      }
    } catch {
      // try next snippet or regex fallback
    }
  }

  // 2. Resilient regex fallback: e.g. `"slot": "A", "score": 88` or `A: 88`
  const fallbackScores: ModelLabJudgeScoreItem[] = [];
  const seenIds = new Set<string>();
  for (const [slot, candidateId] of slotToCandidateId.entries()) {
    const slotRe = new RegExp(
      `(?:["']?slot["']?\\s*:\\s*["']${slot}["'][^}\\n]*?["']?score["']?\\s*:\\s*(\\d{1,3})|(?:^|\\b)(?:候选\\s*)?${slot}\\s*[:：-]\\s*(\\d{1,3})(?:\\s*分)?)`,
      "im",
    );
    const m = cleaned.match(slotRe);
    const rawNum = m?.[1] ?? m?.[2];
    if (rawNum !== undefined && !seenIds.has(candidateId)) {
      const score = Math.max(0, Math.min(100, Math.round(Number(rawNum))));
      seenIds.add(candidateId);
      fallbackScores.push({ candidateId, slot, score });
    }
  }

  return fallbackScores;
}

function buildBlindJudgePrompt(
  originalPrompt: string,
  candidatesWithSlots: Array<{ slot: string; output: string }>,
): string {
  const anonymizedBlocks = candidatesWithSlots
    .map(
      (c) =>
        `=== 匿名候选 ${c.slot} ===\n${(c.output || "（空输出）").slice(0, 5000)}\n=== 候选 ${c.slot} 结束 ===`,
    )
    .join("\n\n");

  return [
    "你正在担任盲测评审裁判。下方是针对同一用户问题的多份匿名回答（仅以字母代号标识，已隐藏真实模型身份）。",
    "请从准确性、结构清晰度、可执行性与边界完备度公正打分（0–100 整数），并给出简短中文评语（不超过 40 字）。",
    "请严格只输出如下 JSON 格式，不要附加任何额外解释文字：",
    '{"scores":[{"slot":"A","score":88,"comment":"逻辑严密，直击要点"}]}',
    "",
    `[原始问题]\n${originalPrompt}`,
    "",
    `[匿名候选回答]\n${anonymizedBlocks}`,
  ].join("\n");
}

export async function runModelLabArena(
  store: ThreePaceStore,
  input: ModelLabArenaInput,
): Promise<{
  ok: boolean;
  runId?: string;
  results: ModelLabArenaResultItem[];
  judgeResults?: ModelLabJudgeResult[];
  error?: string;
}> {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) {
    return { ok: false, results: [], error: "对比提示词 (prompt) 不能为空" };
  }
  if (!Array.isArray(input.candidates) || input.candidates.length === 0) {
    return { ok: false, results: [], error: "请至少提供一个参赛模型候选 (candidates)" };
  }
  if (input.candidates.length > MAX_ARENA_CANDIDATES) {
    return { ok: false, results: [], error: `单次盲测最多支持 ${MAX_ARENA_CANDIDATES} 个参赛模型` };
  }

  const snap = store.getSnapshot();
  const fallbackGlobalSkillId =
    typeof input.skillId === "string" && input.skillId.trim() ? input.skillId.trim() : null;

  const rawPresetId =
    input.thinkingPresetId !== undefined ? input.thinkingPresetId : snap.activeThinkingPresetId;
  const effectivePreset =
    typeof rawPresetId === "string" && rawPresetId.trim() && rawPresetId.trim() !== "none"
      ? (snap.thinkingPresets ?? []).find((p) => p.id === rawPresetId.trim())
      : undefined;

  const results = await Promise.all(
    input.candidates.map(async (cand, idx): Promise<ModelLabArenaResultItem> => {
      const candId = String(cand.id ?? makeId("cand"));
      const slot = slotLabelForIndex(idx);
      const engine = cand.engine;
      const model = String(cand.model ?? "").trim();
      const label = String(cand.label ?? "").trim() || formatModelDisplayName(model) || model;
      const startedAt = Date.now();

      // Resolve per-candidate multi-select skills (or fallback to global input.skillId)
      const requestedSkillIds = Array.isArray(cand.skillIds)
        ? Array.from(new Set(cand.skillIds.map((s) => String(s ?? "").trim()).filter(Boolean)))
        : fallbackGlobalSkillId
          ? [fallbackGlobalSkillId]
          : [];

      const matchedSkills = requestedSkillIds
        .map((sid) => (snap.skills ?? []).find((s) => s.id === sid))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));
      const skillNames = matchedSkills.map((s) => s.name);

      const compiledSkillBlocks: string[] = [];
      for (const sk of matchedSkills) {
        const compiled = compileSkillForModel(sk, model, engine);
        if (compiled.trim()) {
          compiledSkillBlocks.push(`### ${sk.name}\n${compiled}`);
        }
      }
      const compiledSkillPreview =
        compiledSkillBlocks.length > 0 ? compiledSkillBlocks.join("\n\n") : undefined;

      // Resolve per-candidate workflow / rhythm
      const rawRhythmId =
        typeof cand.rhythmId === "string" && cand.rhythmId.trim() && cand.rhythmId.trim() !== "none"
          ? cand.rhythmId.trim()
          : null;
      const matchedRhythm = rawRhythmId
        ? (snap.coreWorkflows ?? []).find((r) => r.id === rawRhythmId)
        : undefined;
      const matchedCustomWorkflow =
        !matchedRhythm && rawRhythmId
          ? (snap.workflows ?? []).find((w) => w.id === rawRhythmId)
          : undefined;
      const rhythmName = matchedRhythm?.name ?? matchedCustomWorkflow?.name ?? null;

      const rawEffort = typeof cand.effortLevel === "string" ? cand.effortLevel.trim().toLowerCase() : "";
      const effortLevel: ModelLabEffortLevel | null =
        rawEffort === "low" || rawEffort === "medium" || rawEffort === "high" || rawEffort === "max"
          ? rawEffort
          : null;
      const systemPromptMode: ModelLabSystemPromptMode =
        cand.systemPromptMode === "none" ||
        cand.systemPromptMode === "default" ||
        cand.systemPromptMode === "bot" ||
        cand.systemPromptMode === "custom"
          ? cand.systemPromptMode
          : "default";
      const sourceBotId =
        typeof cand.sourceBotId === "string" && cand.sourceBotId.trim() ? cand.sourceBotId.trim() : null;
      const sourceBot = sourceBotId ? (snap.bots ?? []).find((b) => b.id === sourceBotId) : undefined;
      const sourceBotName = sourceBot?.name ?? null;
      const customSystemPrompt =
        typeof cand.customSystemPrompt === "string" && cand.customSystemPrompt.trim()
          ? cand.customSystemPrompt.trim()
          : null;

      const isRawPromptMode = systemPromptMode === "none";
      const ctxParts: string[] = [];

      if (!isRawPromptMode) {
        const defaultPrompt = `You are ${label} (${engine} · ${model}) participating in a side-by-side Model Lab benchmark.`;
        const basePrompt =
          systemPromptMode === "bot"
            ? sourceBot?.systemPrompt?.trim() || defaultPrompt
            : systemPromptMode === "custom"
              ? customSystemPrompt || defaultPrompt
              : defaultPrompt;
        ctxParts.push(basePrompt);

        if (effectivePreset?.slotSkillMap) {
          const compiledModules: string[] = [];
          const seen = new Set<string>();
          for (const [slotName, skId] of Object.entries(effectivePreset.slotSkillMap)) {
            if (!skId || seen.has(skId)) continue;
            seen.add(skId);
            const sk = (snap.skills ?? []).find((s) => s.id === skId && s.installed);
            if (!sk) continue;
            const compiled = compileSkillForModel(sk, model, engine);
            if (compiled.trim()) {
              compiledModules.push(`### [${slotName}] ${sk.name}\n${compiled}`);
            }
          }
          if (compiledModules.length > 0) {
            ctxParts.push(`[Active Thinking Modules — Auto-invoke when situation matches]\n${compiledModules.join("\n\n")}`);
          }
        }

        if (compiledSkillPreview) {
          ctxParts.push(`[Equipped Bot Skills]\n${compiledSkillPreview}`);
        }

        if (matchedRhythm) {
          ctxParts.push(compileRhythmDirective(matchedRhythm));
        } else if (matchedCustomWorkflow) {
          const stepLines = (matchedCustomWorkflow.steps ?? [])
            .map((st, sIdx) => `${sIdx + 1}. ${st.title}: ${st.instruction}`)
            .join("\n");
          ctxParts.push(
            `[Active Workflow: ${matchedCustomWorkflow.name}]\n${matchedCustomWorkflow.description ? `${matchedCustomWorkflow.description}\n` : ""}${stepLines}`,
          );
        }
      }

      const tempBot: Bot = {
        id: `arena_${candId}`,
        name: label,
        title: "Model Lab Arena",
        ownerId: snap.me.id,
        ownerName: snap.me.name || "User",
        ownerDeviceName: snap.me.deviceName || "Mac",
        engine,
        model,
        accountProfileId: cand.accountProfileId ?? null,
        ...(effortLevel ? { effortLevel } : {}),
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: ctxParts[0] ?? "",
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: false,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          allowOsControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: matchedSkills.map((s) => s.id),
        busy: false,
        currentActivity: null,
        dmThreadId: `thr_arena_${candId}`,
        createdAt: startedAt,
      };

      const systemContext = isRawPromptMode ? "" : ctxParts.join("\n\n");
      const inputTokens = estimateTokenCount(systemContext ? `${systemContext}\n\n${prompt}` : prompt);
      const runHandle: StreamRunHandle = { controller: new AbortController() };
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      try {
        const accCtx = resolveAccountExecutionContext(store.dataDir, engine, cand.accountProfileId);
        const isLocalMockOpenAi =
          engine === "openai" &&
          Boolean(accCtx.apiCreds?.baseUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(accCtx.apiCreds.baseUrl));

        let output = "";
        if (process.env.THREE_PACE_TEST_MODE === "1" && !isLocalMockOpenAi) {
          const tagParts: string[] = [];
          if (skillNames.length > 0) tagParts.push(`Skills=${skillNames.join(",")}`);
          if (rhythmName) tagParts.push(`Workflow=${rhythmName}`);
          const tagNote = tagParts.length > 0 ? ` [${tagParts.join(" | ")}]` : "";
          output = `[${label}]${tagNote} 已按模型适配规则处理请求：${prompt.slice(0, 80)}${compiledSkillPreview ? `\n\n[Compiled Skill]\n${compiledSkillPreview}` : ""}${matchedRhythm ? `\n\n[Workflow]\n${compileRhythmDirective(matchedRhythm)}` : ""}`;
        } else {
          const timeoutPromise = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              runHandle.controller.abort();
              try {
                runHandle.child?.kill("SIGTERM");
              } catch {
                // ignore
              }
              reject(new Error(`Arena candidate timed out after ${ARENA_TIMEOUT_MS}ms`));
            }, ARENA_TIMEOUT_MS);
            timer.unref?.();
          });
          timeoutPromise.catch(() => {});

          const workPromise = runSinglePrompt(store, {
            bot: tempBot,
            systemContext,
            userPrompt: prompt,
            disableCollabMcp: true,
            rawPromptMode: isRawPromptMode,
            run: runHandle,
          });
          workPromise.catch(() => {});

          output = (await Promise.race([workPromise, timeoutPromise])).trim();
        }

        const durationMs = Math.max(1, Date.now() - startedAt);
        const outputTokens = estimateTokenCount(output);
        const totalTokens = inputTokens + outputTokens;
        const estimatedCostUsd = estimateCostUsd(model, inputTokens, outputTokens);
        return {
          id: candId,
          slot,
          engine,
          model,
          label,
          ...(effortLevel ? { effortLevel } : {}),
          systemPromptMode,
          ...(customSystemPrompt ? { customSystemPrompt } : {}),
          ...(sourceBotId ? { sourceBotId } : {}),
          ...(sourceBotName ? { sourceBotName } : {}),
          ...(requestedSkillIds.length > 0 ? { skillIds: requestedSkillIds } : {}),
          skillNames,
          ...(rawRhythmId ? { rhythmId: rawRhythmId } : {}),
          rhythmName,
          ...(compiledSkillPreview !== undefined ? { compiledSkillPreview } : {}),
          output,
          durationMs,
          charCount: output.length,
          inputTokens,
          outputTokens,
          totalTokens,
          estimatedCostUsd,
          metricsEstimated: true,
          ok: true,
        };
      } catch (err) {
        const durationMs = Math.max(1, Date.now() - startedAt);
        const errorMsg = timedOut
          ? "60s 评测超时已自动终止"
          : err instanceof Error
            ? err.message
            : String(err);
        return {
          id: candId,
          slot,
          engine,
          model,
          label,
          ...(effortLevel ? { effortLevel } : {}),
          systemPromptMode,
          ...(customSystemPrompt ? { customSystemPrompt } : {}),
          ...(sourceBotId ? { sourceBotId } : {}),
          ...(sourceBotName ? { sourceBotName } : {}),
          ...(requestedSkillIds.length > 0 ? { skillIds: requestedSkillIds } : {}),
          skillNames,
          ...(rawRhythmId ? { rhythmId: rawRhythmId } : {}),
          rhythmName,
          ...(compiledSkillPreview !== undefined ? { compiledSkillPreview } : {}),
          output: `（评测失败：${errorMsg}）`,
          durationMs,
          charCount: 0,
          inputTokens,
          outputTokens: 0,
          totalTokens: inputTokens,
          estimatedCostUsd: estimateCostUsd(model, inputTokens, 0),
          metricsEstimated: true,
          ok: false,
          error: errorMsg,
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }),
  );

  // Run Multi-Judge Blind Evaluation in parallel if judges were requested
  let judgeResults: ModelLabJudgeResult[] | undefined;
  const rawJudges = Array.isArray(input.judges) ? input.judges : [];
  if (rawJudges.length > 0) {
    const slotToCandidateId = new Map<string, string>();
    const anonymizedInputs: Array<{ slot: string; output: string }> = [];
    results.forEach((resItem, idx) => {
      const slot = resItem.slot ?? slotLabelForIndex(idx);
      slotToCandidateId.set(slot, resItem.id);
      // Strip any self-identifying "[ModelLabel]" prefix injected in test mode so judges never see real model names
      const sanitizedOutput = resItem.output.replace(/^\[[^\]]+\]\s*/, "").trim();
      anonymizedInputs.push({ slot, output: sanitizedOutput || resItem.output });
    });

    const blindPrompt = buildBlindJudgePrompt(prompt, anonymizedInputs);

    judgeResults = await Promise.all(
      rawJudges.slice(0, 8).map(async (judge, judgeIdx): Promise<ModelLabJudgeResult> => {
        const judgeId = String(judge.id ?? makeId("judge"));
        const engine = judge.engine;
        const model = String(judge.model ?? "").trim();
        const judgeLabel = String(judge.label ?? "").trim() || formatModelDisplayName(model) || model;

        const accCtx = resolveAccountExecutionContext(store.dataDir, engine, judge.accountProfileId);
        const isLocalMockOpenAi =
          engine === "openai" &&
          Boolean(accCtx.apiCreds?.baseUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(accCtx.apiCreds.baseUrl));

        if (process.env.THREE_PACE_TEST_MODE === "1" && !isLocalMockOpenAi) {
          const deterministicBaseScores = [88, 82, 79, 76, 74, 72, 70, 68, 66, 64, 62, 60];
          const scores: ModelLabJudgeScoreItem[] = results.map((r, candIdx) => {
            const slot = r.slot ?? slotLabelForIndex(candIdx);
            const base = deterministicBaseScores[candIdx] ?? 70;
            const score = Math.max(50, Math.min(98, base - (judgeIdx % 2)));
            return {
              candidateId: r.id,
              slot,
              score,
              comment: candIdx === 0 ? "结构清晰，边界考虑周全" : "方案可行，细节可进一步收敛",
            };
          });
          return {
            judgeId,
            judgeLabel,
            engine,
            model,
            ok: true,
            scores,
          };
        }

        const judgeBot: Bot = {
          id: `arena_judge_${judgeId}`,
          name: judgeLabel,
          title: "Blind Arena Judge",
          ownerId: snap.me.id,
          ownerName: snap.me.name || "User",
          ownerDeviceName: snap.me.deviceName || "Mac",
          engine,
          model,
          accountProfileId: judge.accountProfileId ?? null,
          memoryGeneral: "",
          memoryOwnerPrivate: "",
          systemPrompt: "你是严谨客观的盲测裁判，严格按 JSON 结构返回匿名候选评分，不透露或猜测模型身份。",
          callPolicy: {
            allowedCallers: ["*"],
            allowChatAndRead: true,
            allowDocAndSheetWrite: false,
            allowShellExecution: false,
            allowMiniAppWrite: false,
            allowBrowserControl: false,
            allowOsControl: false,
            exposeOwnerPrivateMemoryInGroups: false,
          },
          skillIds: [],
          busy: false,
          currentActivity: null,
          dmThreadId: `thr_arena_judge_${judgeId}`,
          createdAt: Date.now(),
        };

        const runHandle: StreamRunHandle = { controller: new AbortController() };
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          const timeoutPromise = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              runHandle.controller.abort();
              try {
                runHandle.child?.kill("SIGTERM");
              } catch {
                // ignore
              }
              reject(new Error("裁判评分超时"));
            }, JUDGE_TIMEOUT_MS);
            timer.unref?.();
          });
          timeoutPromise.catch(() => {});

          const judgeWork = runSinglePrompt(store, {
            bot: judgeBot,
            systemContext: judgeBot.systemPrompt,
            userPrompt: blindPrompt,
            run: runHandle,
          });
          judgeWork.catch(() => {});

          const rawJudgeReply = (await Promise.race([judgeWork, timeoutPromise])).trim();
          const parsedScores = parseBlindJudgeScores(rawJudgeReply, slotToCandidateId);
          if (parsedScores.length === 0) {
            return {
              judgeId,
              judgeLabel,
              engine,
              model,
              ok: false,
              scores: [],
              error: "未能从裁判输出中解析有效 JSON 分数",
            };
          }
          return {
            judgeId,
            judgeLabel,
            engine,
            model,
            ok: true,
            scores: parsedScores,
          };
        } catch (err) {
          return {
            judgeId,
            judgeLabel,
            engine,
            model,
            ok: false,
            scores: [],
            error: err instanceof Error ? err.message : String(err),
          };
        } finally {
          if (timer) clearTimeout(timer);
        }
      }),
    );
  }

  store.mutate("model_lab_arena_completed", (draft) => {
    for (const r of results) {
      if (!r.ok) continue;
      const elapsedSec = Math.max(0.05, r.durationMs / 1000);
      const existing =
        draft.models.find((m) => m.engine === r.engine && m.model === r.model) ??
        draft.models.find((m) => m.model === r.model);
      if (existing) {
        const prev = existing.localTasksCount;
        existing.localTasksCount = prev + 1;
        existing.avgDurationSec = Number(((existing.avgDurationSec * prev + elapsedSec) / (prev + 1)).toFixed(2));
        existing.connected = true;
      } else {
        draft.models.push({
          id: makeId("mdl"),
          engine: r.engine,
          model: r.model,
          displayName: r.label,
          aaIntelligence: null,
          aaCoding: 0,
          localTasksCount: 1,
          localApprovalRate: 1.0,
          avgDurationSec: Number(elapsedSec.toFixed(2)),
          costPerTaskUsd: 0.01,
          connected: true,
        });
      }
    }
  });

  // Persist run record to <dataDir>/model-lab-runs.json (max 100 runs, newest first)
  let bestScore: number | null = null;
  if (judgeResults && judgeResults.length > 0) {
    const scoreByCand = new Map<string, number[]>();
    for (const jr of judgeResults) {
      if (!jr.ok) continue;
      for (const sc of jr.scores) {
        const arr = scoreByCand.get(sc.candidateId) ?? [];
        arr.push(sc.score);
        scoreByCand.set(sc.candidateId, arr);
      }
    }
    for (const arr of scoreByCand.values()) {
      if (arr.length === 0) continue;
      const avg = Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1));
      if (bestScore === null || avg > bestScore) {
        bestScore = avg;
      }
    }
  }

  const runRecord: ModelLabArenaRunRecord = {
    id: makeId("mlrun"),
    createdAt: Date.now(),
    prompt,
    ...(input.domain ? { domain: input.domain } : {}),
    results,
    ...(judgeResults ? { judgeResults } : {}),
    bestScore,
  };
  saveModelLabRun(store.dataDir, runRecord);

  return {
    ok: true,
    runId: runRecord.id,
    results,
    ...(judgeResults ? { judgeResults } : {}),
  };
}

// ============================================================================
// Arena v2 — 10-Point Split-Screen Blind Judging Arena
// ============================================================================

export const ARENA_V2_SESSIONS_FILENAME = "arena-v2-sessions.json";
const MAX_PERSISTED_ARENA_V2_SESSIONS = 100;
const ARENA_V2_EXEC_TIMEOUT_MS = 600_000;
const ARENA_V2_PLAN_TIMEOUT_MS = 45_000;
const ARENA_V2_JUDGE_TIMEOUT_MS = 45_000;
const ARENA_V2_STREAM_PERSIST_MS = 350;
const MAX_ARENA_V2_STEPS = 60;
const MAX_CODE_DIFF_BYTES = 32 * 1024;
const MAX_PREVIEW_HTML_BYTES = 256 * 1024;

const ARENA_V2_CODENAMES = [
  "Nova",
  "Atlas",
  "Juno",
  "Orion",
  "Lyra",
  "Echo",
  "Vega",
  "Kira",
  "Milo",
  "Sora",
  "Nora",
  "Finn",
  "Iris",
  "Zara",
  "Cora",
  "Theo",
  "Maya",
  "Liam",
  "Aria",
  "Ezra",
  "Cleo",
  "Sage",
  "Wren",
  "Lumi",
] as const;

const ARENA_V2_AVATAR_SHAPES = ["circle", "squircle", "shield", "hex", "capsule"] as const;

const ARENA_V2_AVATAR_COLORS = [
  "#18181B",
  "#3F3F46",
  "#2563EB",
  "#0EA5E9",
  "#10B981",
  "#F59E0B",
  "#EF4444",
  "#8B5CF6",
  "#EC4899",
  "#14B8A6",
  "#6366F1",
  "#F97316",
] as const;

export interface ArenaPersona {
  codename: string;
  avatarShape: string;
  avatarColor: string;
}

export function generateArenaPersona(usedCodenames?: Set<string>): ArenaPersona {
  const pool = ARENA_V2_CODENAMES.filter((name) => !usedCodenames?.has(name));
  let codename: string;
  if (pool.length > 0) {
    codename = pool[Math.floor(Math.random() * pool.length)]!;
  } else {
    const base = ARENA_V2_CODENAMES[Math.floor(Math.random() * ARENA_V2_CODENAMES.length)]!;
    let suffix = 2;
    while (usedCodenames?.has(`${base}·${suffix}`)) suffix += 1;
    codename = `${base}·${suffix}`;
  }
  usedCodenames?.add(codename);
  const avatarShape = ARENA_V2_AVATAR_SHAPES[Math.floor(Math.random() * ARENA_V2_AVATAR_SHAPES.length)]!;
  const avatarColor = ARENA_V2_AVATAR_COLORS[Math.floor(Math.random() * ARENA_V2_AVATAR_COLORS.length)]!;
  return { codename, avatarShape, avatarColor };
}

export interface CreateArenaV2ContestantInput {
  id?: string;
  codename?: string;
  avatarColor?: string;
  avatarShape?: string;
  engine: AiEngineId;
  model: string;
  effortLevel?: Bot["effortLevel"];
  useSystemPrompt?: boolean;
  workflow?: ArenaContestantWorkflowConfig | null;
  accountProfileId?: string | null;
}

export interface CreateArenaV2JudgeInput {
  id?: string;
  codename?: string;
  avatarColor?: string;
  avatarShape?: string;
  kind: "human" | "ai";
  engine?: AiEngineId;
  model?: string;
  effortLevel?: Bot["effortLevel"];
  accountProfileId?: string | null;
}

export interface CreateArenaV2SessionInput {
  prompt: string;
  mediaKind?: ArenaMediaKind | "auto";
  contestants: CreateArenaV2ContestantInput[];
  judges?: CreateArenaV2JudgeInput[];
}

const VIDEO_MODEL_RE = /\b(sora|veo|seedance|hailuo|cogvideo|kling|runway|luma|pika|wan[-_]?video)\b/i;
const IMAGE_MODEL_RE = /\b(dall-?e|gpt-image|imagen|flux|midjourney|sdxl|stable-diffusion|seedream|cogview|kolors|ideogram)\b/i;

export function inferArenaMediaKind(
  prompt: string,
  contestants?: ReadonlyArray<Pick<CreateArenaV2ContestantInput, "model">>,
): ArenaMediaKind {
  const models = (contestants ?? []).map((c) => String(c.model ?? "").trim()).filter(Boolean);
  if (models.length > 0 && models.every((m) => VIDEO_MODEL_RE.test(m))) {
    return "video";
  }
  if (models.length > 0 && models.every((m) => IMAGE_MODEL_RE.test(m))) {
    return "image";
  }

  const text = (prompt ?? "").trim();
  if (!text) return "text";

  // Video generation intent (actual video rendering, not purely text scriptwriting)
  const isScriptOnly = /(脚本|分镜|台词|文案|storyboard|script)/i.test(text) && !/(生成.*视频|渲染.*视频|导出.*mp4|generate\s+(?:a\s+)?video)/i.test(text);
  if (
    !isScriptOnly &&
    (/(生成|制作|拍摄|渲染).{0,20}(视频|短片|动画|宣传片|镜头|vlog)/i.test(text) ||
      /\b(generate|create|render)\s+(a\s+)?(\d+\s*s(ec)?\s+)?(video|clip|animation|promo\s+film)\b/i.test(text))
  ) {
    return "video";
  }

  // Image generation intent
  if (
    /(生成|绘制|画一张|创作|设计).{0,20}(海报|概念图|插画|配图|图片|壁纸|封面图|logo|图标|渲染图)/i.test(text) ||
    /(海报\s*\/\s*概念图|概念图生成|文生图|text-to-image)/i.test(text) ||
    /\b(generate|create|draw|render)\s+(an?\s+)?(image|poster|illustration|concept\s+art|artwork|wallpaper|photo|logo)\b/i.test(text)
  ) {
    return "image";
  }

  // Code / Web UI / Algorithm implementation intent
  if (
    /(web\s*应用|单页应用|落地页|landing\s*page|前端|页面设计|组件|html|css|react|vue|svelte|typescript|javascript|python|golang|rust|sql|算法实现|编写.{0,8}(代码|程序|函数|脚本|接口|应用|工具)|实现.{0,12}(应用|页面|组件|番茄钟|游戏|算法|数据结构|api|cli)|源码|可预览|code\s*diff|single-file\s+html)/i.test(
      text,
    ) ||
    /\b(build|implement|code|develop|create)\s+(a\s+|an\s+)?(web\s*app|app|page|component|ui|dashboard|calculator|timer|game|api|cli|algorithm|script|function)\b/i.test(
      text,
    )
  ) {
    return "code";
  }

  return "text";
}

interface DynamicMediaGenModule {
  listAvailableMediaCapabilities?: (dataDir: string) => unknown;
  generateImage?: (...args: unknown[]) => Promise<unknown>;
  generateVideo?: (...args: unknown[]) => Promise<unknown>;
}

interface ArenaV2SandboxRef {
  sandboxId?: string;
  workDir: string;
  isFallbackTmpdir: boolean;
  baselineFiles: Map<string, string>;
}

const liveArenaV2Sessions = new Map<string, ArenaV2Session>();
const arenaV2AccountOverrides = new Map<string, string | null>();
const arenaV2SandboxRefs = new Map<string, ArenaV2SandboxRef>();
const arenaV2JudgingStarted = new Set<string>();
const arenaV2ActiveHandles = new Map<string, Set<StreamRunHandle>>();
const arenaV2ContestantHandles = new Map<string, { handle: StreamRunHandle; manualStop: boolean }>();
const arenaV2LastStreamPersist = new Map<string, number>();

function cleanupArenaV2AccountOverridesForSession(sessionId: string): void {
  const prefix = `${sessionId}::`;
  for (const key of Array.from(arenaV2AccountOverrides.keys())) {
    if (key.startsWith(prefix)) {
      arenaV2AccountOverrides.delete(key);
    }
  }
}

async function cleanupContestantSandbox(
  sessionId: string,
  contestantId: string,
  fallbackWorkDir?: string | null,
): Promise<void> {
  const refKey = `${sessionId}::${contestantId}`;
  const ref = arenaV2SandboxRefs.get(refKey);
  arenaV2SandboxRefs.delete(refKey);
  if (ref?.sandboxId) {
    await cleanupSandboxSession(ref.sandboxId).catch(() => {});
    return;
  }
  const dirToClean = ref?.isFallbackTmpdir ? ref.workDir : fallbackWorkDir;
  if (dirToClean) {
    const resolvedDir = path.resolve(dirToClean);
    const tmpRoot = path.resolve(os.tmpdir());
    if (
      resolvedDir.startsWith(tmpRoot + path.sep) &&
      path.basename(resolvedDir).startsWith("3pace-arena-code-")
    ) {
      try {
        fs.rmSync(resolvedDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

function cleanupAllSessionSandboxes(sessionId: string, session?: ArenaV2Session | null): void {
  const prefix = `${sessionId}::`;
  const contestantIds = new Set<string>();
  for (const key of Array.from(arenaV2SandboxRefs.keys())) {
    if (key.startsWith(prefix)) {
      contestantIds.add(key.slice(prefix.length));
    }
  }
  if (session) {
    for (const [cid, run] of Object.entries(session.runs ?? {})) {
      if (run?.worktreeDir) contestantIds.add(cid);
    }
  }
  for (const cid of contestantIds) {
    const workDir = session?.runs?.[cid]?.worktreeDir ?? null;
    if (session?.runs?.[cid]) {
      session.runs[cid]!.worktreeDir = null;
    }
    void cleanupContestantSandbox(sessionId, cid, workDir).catch(() => {});
  }
}

function arenaV2ContestantKey(sessionId: string, contestantId: string): string {
  return `${sessionId}:${contestantId}`;
}

function arenaV2CacheKey(dataDir: string, sessionId: string): string {
  return `${path.resolve(dataDir)}::${sessionId}`;
}

function getArenaV2SessionsFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), ARENA_V2_SESSIONS_FILENAME);
}

function readPersistedArenaV2Sessions(dataDir: string): ArenaV2Session[] {
  try {
    const filePath = getArenaV2SessionsFilePath(dataDir);
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ArenaV2Session =>
          Boolean(item && typeof item === "object" && typeof (item as ArenaV2Session).id === "string"),
      )
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  } catch {
    return [];
  }
}

function writePersistedArenaV2Sessions(dataDir: string, sessions: ArenaV2Session[]): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getArenaV2SessionsFilePath(dirKey);
  const tmpPath = path.join(
    dirKey,
    `.${ARENA_V2_SESSIONS_FILENAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`,
  );
  const bounded = sessions
    .slice()
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, MAX_PERSISTED_ARENA_V2_SESSIONS);
  try {
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(bounded, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

function persistArenaV2Session(
  dataDir: string,
  session: ArenaV2Session,
  _store?: ThreePaceStore,
  _reason = "arena_v2_updated",
): void {
  const key = arenaV2CacheKey(dataDir, session.id);
  session.updatedAt = Date.now();
  liveArenaV2Sessions.set(key, session);

  const existing = readPersistedArenaV2Sessions(dataDir).filter((s) => s.id !== session.id);
  existing.unshift(structuredClone(session));
  writePersistedArenaV2Sessions(dataDir, existing);
  // NOTE: Arena V2 sessions live in arena-v2-sessions.json (not /api/bootstrap),
  // so do NOT broadcast snapshot_updated here — doing so forces desktop clients
  // to re-fetch & parse the full bootstrap payload (tens of MB with imported mail).
}

function maybePersistStreamProgress(dataDir: string, session: ArenaV2Session, store: ThreePaceStore): void {
  if (!isArenaV2SessionAlive(dataDir, session.id)) return;
  const key = arenaV2CacheKey(dataDir, session.id);
  const now = Date.now();
  const last = arenaV2LastStreamPersist.get(key) ?? 0;
  if (now - last < ARENA_V2_STREAM_PERSIST_MS) return;
  arenaV2LastStreamPersist.set(key, now);
  persistArenaV2Session(dataDir, session, store, "arena_v2_progress");
}

function getMutableArenaV2Session(dataDir: string, id: string): ArenaV2Session | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const key = arenaV2CacheKey(dataDir, cleanId);
  const cached = liveArenaV2Sessions.get(key);
  if (cached) return cached;
  const persisted = readPersistedArenaV2Sessions(dataDir).find((s) => s.id === cleanId);
  if (!persisted) return null;
  liveArenaV2Sessions.set(key, persisted);
  return persisted;
}

export function listArenaV2Sessions(dataDir: string): ArenaV2Session[] {
  const persisted = readPersistedArenaV2Sessions(dataDir);
  const byId = new Map<string, ArenaV2Session>();
  for (const s of persisted) {
    byId.set(s.id, s);
  }
  const prefix = `${path.resolve(dataDir)}::`;
  for (const [key, live] of liveArenaV2Sessions.entries()) {
    if (key.startsWith(prefix)) {
      byId.set(live.id, structuredClone(live));
    }
  }
  return Array.from(byId.values()).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export function getArenaV2Session(dataDir: string, id: string): ArenaV2Session | null {
  const session = getMutableArenaV2Session(dataDir, id);
  return session ? structuredClone(session) : null;
}

export function deleteArenaV2Session(dataDir: string, id: string, _store?: ThreePaceStore): boolean {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const key = arenaV2CacheKey(dataDir, cleanId);

  const handles = arenaV2ActiveHandles.get(key);
  if (handles) {
    for (const h of handles) {
      try {
        h.controller.abort();
        h.child?.kill("SIGTERM");
      } catch {
        // ignore abort failures
      }
    }
    arenaV2ActiveHandles.delete(key);
  }
  const contestantPrefix = `${cleanId}:`;
  for (const [ckey, entry] of arenaV2ContestantHandles.entries()) {
    if (ckey.startsWith(contestantPrefix)) {
      try {
        entry.handle.controller.abort();
        entry.handle.child?.kill("SIGTERM");
      } catch {
        // ignore abort failures
      }
      arenaV2ContestantHandles.delete(ckey);
    }
  }

  const liveSession = liveArenaV2Sessions.get(key) ?? null;
  const hadLive = liveArenaV2Sessions.delete(key);
  arenaV2JudgingStarted.delete(key);
  arenaV2LastStreamPersist.delete(key);
  cleanupArenaV2AccountOverridesForSession(cleanId);
  cleanupAllSessionSandboxes(cleanId, liveSession);

  const existing = readPersistedArenaV2Sessions(dataDir);
  const next = existing.filter((s) => s.id !== cleanId);
  if (next.length === existing.length && !hadLive) return false;
  writePersistedArenaV2Sessions(dataDir, next);
  return true;
}

function registerArenaV2Handle(dataDir: string, sessionId: string, handle: StreamRunHandle): () => void {
  const key = arenaV2CacheKey(dataDir, sessionId);
  let set = arenaV2ActiveHandles.get(key);
  if (!set) {
    set = new Set();
    arenaV2ActiveHandles.set(key, set);
  }
  set.add(handle);
  return () => {
    set?.delete(handle);
    if (set && set.size === 0) arenaV2ActiveHandles.delete(key);
  };
}

function isArenaV2SessionAlive(dataDir: string, sessionId: string): boolean {
  return liveArenaV2Sessions.has(arenaV2CacheKey(dataDir, sessionId));
}

function appendRunStep(
  run: ArenaContestantRunState,
  label: string,
  status: "running" | "done" | "failed",
  detail?: string,
): string {
  const cleanLabel = label.trim().slice(0, 120);
  const last = run.stepsLog[run.stepsLog.length - 1];
  if (last && last.label === cleanLabel && last.status === status && (!detail || last.detail === detail)) {
    return last.id;
  }
  const id = makeId("step");
  run.stepsLog.push({
    id,
    label: cleanLabel,
    status,
    ...(detail ? { detail: detail.slice(0, 240) } : {}),
    at: Date.now(),
  });
  if (run.stepsLog.length > MAX_ARENA_V2_STEPS) {
    run.stepsLog = run.stepsLog.slice(-MAX_ARENA_V2_STEPS);
  }
  return id;
}

function updateRunStepStatus(
  run: ArenaContestantRunState,
  stepId: string,
  status: "running" | "done" | "failed",
  detail?: string,
): void {
  const found = run.stepsLog.find((s) => s.id === stepId);
  if (!found) return;
  found.status = status;
  if (detail !== undefined) found.detail = detail.slice(0, 240);
  found.at = Date.now();
}

function extractCleanSubmissionTitle(outputText: string, prompt: string, mediaKind: ArenaMediaKind): string {
  const raw = (outputText ?? "").trim();
  if (raw) {
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    // Prefer first markdown heading
    const heading = lines.find((l) => /^#{1,4}\s+\S/.test(l));
    if (heading) {
      const cleaned = heading.replace(/^#{1,4}\s+/, "").replace(/[*_`~]/g, "").trim();
      if (cleaned) return cleaned.slice(0, 48);
    }
    // Otherwise pick first non-code-fence prose line
    const prose = lines.find((l) => !l.startsWith("```") && !l.startsWith("---"));
    if (prose) {
      const cleaned = prose
        .replace(/^[-*•\d.)\s]+/, "")
        .replace(/^\[[^\]]+\]\s*/, "")
        .replace(/[*_`~]/g, "")
        .trim();
      if (cleaned) return cleaned.slice(0, 48);
    }
  }
  const promptPreview = prompt.replace(/\s+/g, " ").trim().slice(0, 32);
  if (promptPreview) return promptPreview;
  return mediaKind === "image" ? "图像生成作品" : mediaKind === "video" ? "视频生成作品" : "匿名作品";
}

function buildArenaV2WorkflowContext(
  store: ThreePaceStore,
  contestant: ArenaContestantSpec,
  mediaKind: ArenaMediaKind,
  approvalNote?: string | null,
): { systemContext: string; skillNames: string[] } {
  const snap = store.getSnapshot();
  const wf = contestant.workflow ?? {};
  const ctxParts: string[] = [
    `You are participating in a high-rigor 3pace Workflow task execution (${mediaKind} mode). Deliver thorough, accurate, directly usable results.`,
  ];

  const skillIds = Array.isArray(wf.skillIds)
    ? Array.from(new Set(wf.skillIds.map((s) => String(s ?? "").trim()).filter(Boolean)))
    : [];
  const matchedSkills = skillIds
    .map((sid) => (snap.skills ?? []).find((s) => s.id === sid))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  const skillNames = matchedSkills.map((s) => s.name);

  if (matchedSkills.length > 0) {
    const compiledBlocks: string[] = [];
    for (const sk of matchedSkills) {
      const compiled = compileSkillForModel(sk, contestant.model, contestant.engine);
      if (compiled.trim()) {
        compiledBlocks.push(`### ${sk.name}\n${compiled}`);
      }
    }
    if (compiledBlocks.length > 0) {
      ctxParts.push(`[Equipped 3pace Skills]\n${compiledBlocks.join("\n\n")}`);
    }
  }

  const wfLines: string[] = ["[3pace Workflow Configuration]"];
  if (wf.workMode) wfLines.push(`- Work Mode: ${wf.workMode}`);
  if (wf.dispatchModelTier) wfLines.push(`- Dispatch Tier: ${wf.dispatchModelTier}`);
  if (wf.dispatchEffort) wfLines.push(`- Dispatch Effort: ${wf.dispatchEffort}`);
  if (wf.specEnabled) {
    wfLines.push(
      "- Spec-First Enabled: Begin with a concise specification covering interface contracts, invariants, and acceptance criteria before implementation.",
    );
  }
  if (wf.executionStyle === "tdd") {
    wfLines.push(
      "- Execution Style (TDD): Define verifiable test cases and boundary conditions first, then produce the implementation satisfying all tests.",
    );
  } else if (wf.executionStyle === "verify_as_you_go") {
    wfLines.push(
      "- Execution Style (Verify-as-you-go): Pair each concrete step or edit with explicit verification checks.",
    );
  } else if (wf.executionStyle === "direct") {
    wfLines.push("- Execution Style (Direct): Execute crisply and concisely with minimal ceremony.");
  }
  if (wf.verificationMode === "full") {
    wfLines.push(
      `- Verification Mode (Full${wf.verifierModel && wf.verifierModel !== "auto" ? ` · Verifier: ${wf.verifierModel}` : ""}): Include a complete independent self-audit covering edge cases, potential regressions, and verification results.`,
    );
  } else if (wf.verificationMode === "basic") {
    wfLines.push("- Verification Mode (Basic): Include a concise verification checklist for key requirements.");
  }
  if (wfLines.length > 1) {
    ctxParts.push(wfLines.join("\n"));
  }

  if (mediaKind === "code") {
    ctxParts.push(
      "[Code Arena Workspace]\nYou are running inside an isolated sandbox workspace. Write clean, working code. If producing web UI/HTML output, save index.html in the workspace or include a complete ```html fenced block so it can be previewed live.",
    );
  }

  if (approvalNote && approvalNote.trim()) {
    ctxParts.push(
      `[Human-Approved Execution Plan]\n${approvalNote.trim()}\nFollow this approved plan faithfully to produce the final deliverable.`,
    );
  }

  return { systemContext: ctxParts.join("\n\n"), skillNames };
}

function buildArenaV2TempBot(
  store: ThreePaceStore,
  contestant: ArenaContestantSpec,
  sessionId: string,
  systemPrompt: string,
  allowTools: boolean,
): Bot {
  const snap = store.getSnapshot();
  const accountProfileId = arenaV2AccountOverrides.get(`${sessionId}::${contestant.id}`) ?? null;
  return {
    id: `arena2_${contestant.id}`,
    name: contestant.codename,
    title: "Arena v2 Contestant",
    ownerId: snap.me.id,
    ownerName: snap.me.name || "User",
    ownerDeviceName: snap.me.deviceName || "Mac",
    engine: contestant.engine,
    model: contestant.model,
    accountProfileId,
    ...(contestant.effortLevel ? { effortLevel: contestant.effortLevel } : {}),
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt,
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: allowTools,
      allowShellExecution: allowTools,
      allowMiniAppWrite: false,
      allowBrowserControl: false,
      allowOsControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: contestant.workflow?.skillIds ?? [],
    busy: false,
    currentActivity: null,
    dmThreadId: `thr_arena2_${sessionId}_${contestant.id}`,
    createdAt: Date.now(),
  };
}

function walkFilesLimited(rootDir: string, maxDepth = 3, maxFiles = 40): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      if (ent.name === ".git" || ent.name === "node_modules" || ent.name === ".DS_Store") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        visit(full, depth + 1);
      } else if (ent.isFile()) {
        out.push(full);
      }
    }
  };
  visit(rootDir, 0);
  return out;
}

function extractHtmlFromOutput(outputText: string): string | null {
  const fenced = outputText.match(/```(?:html|htm)\s*\n([\s\S]*?)```/i);
  if (fenced?.[1]?.trim()) {
    return fenced[1].trim().slice(0, MAX_PREVIEW_HTML_BYTES);
  }
  const doctypeMatch = outputText.match(/(<!doctype\s+html[\s\S]*?<\/html>)/i);
  if (doctypeMatch?.[1]?.trim()) {
    return doctypeMatch[1].trim().slice(0, MAX_PREVIEW_HTML_BYTES);
  }
  const htmlTagMatch = outputText.match(/(<html[\s\S]*?<\/html>)/i);
  if (htmlTagMatch?.[1]?.trim()) {
    return htmlTagMatch[1].trim().slice(0, MAX_PREVIEW_HTML_BYTES);
  }
  return null;
}

function snapshotDirBaseline(rootDir: string): Map<string, string> {
  const baseline = new Map<string, string>();
  if (!rootDir || !fs.existsSync(rootDir)) return baseline;
  const files = walkFilesLimited(rootDir, 3, 200);
  for (const abs of files) {
    try {
      const st = fs.statSync(abs);
      baseline.set(path.relative(rootDir, abs), `${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch {
      // ignore stat errors
    }
  }
  return baseline;
}

async function prepareArenaCodeSandbox(
  store: ThreePaceStore,
): Promise<{
  workDir: string;
  isGitWorktree: boolean;
  sandboxId?: string;
  isFallbackTmpdir: boolean;
  baselineFiles: Map<string, string>;
}> {
  const snap = store.getSnapshot();
  const mountedRepo = (snap.mountedFolders ?? [])
    .map((f) => f.rootPath)
    .find((p) => Boolean(p && fs.existsSync(p) && fs.statSync(p).isDirectory()));

  try {
    const sbx = await createSandboxSession({
      mode: "worktree_ephemeral",
      ...(mountedRepo ? { repoDir: mountedRepo } : {}),
      dataDir: store.dataDir,
    });
    const isGit = fs.existsSync(path.join(sbx.workDir, ".git"));
    return {
      workDir: sbx.workDir,
      isGitWorktree: isGit,
      sandboxId: sbx.id,
      isFallbackTmpdir: false,
      baselineFiles: isGit ? new Map() : snapshotDirBaseline(sbx.workDir),
    };
  } catch {
    const fallbackDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-arena-code-"));
    return {
      workDir: fallbackDir,
      isGitWorktree: false,
      isFallbackTmpdir: true,
      baselineFiles: new Map(),
    };
  }
}

export interface CollectedSandboxArtifacts {
  codeDiff: string | null;
  previewHtml: string | null;
  files: string[];
  fileSummary: string | null;
}

const COLLECTIBLE_TEXT_EXT_RE =
  /\.(html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|json|md|txt|py|rb|go|rs|java|kt|swift|sh|yaml|yml|toml|svg|xml|sql|vue|svelte)$/i;

export async function collectSandboxArtifacts(
  worktreeDir: string | null,
  outputText = "",
  opts?: { baselineFiles?: ReadonlyMap<string, string> },
): Promise<CollectedSandboxArtifacts> {
  let codeDiff: string | null = null;
  let previewHtml: string | null = null;
  let relFiles: string[] = [];

  if (worktreeDir && fs.existsSync(worktreeDir)) {
    const diffChunks: string[] = [];
    let totalDiffBytes = 0;
    const pushChunk = (chunk: string) => {
      if (!chunk || totalDiffBytes >= MAX_CODE_DIFF_BYTES) return;
      const remaining = MAX_CODE_DIFF_BYTES - totalDiffBytes;
      const clipped = chunk.length > remaining ? chunk.slice(0, remaining) : chunk;
      diffChunks.push(clipped);
      totalDiffBytes += clipped.length;
    };

    let isGitRepo = false;
    const changedAbsFiles: string[] = [];

    // 1. Check git status --porcelain + git diff HEAD when inside a git repo
    try {
      const { stdout: statusOut } = await execFileAsync(
        "git",
        ["-C", worktreeDir, "status", "--porcelain"],
        { timeout: 10_000, encoding: "utf8" },
      );
      isGitRepo = true;
      const statusLines = statusOut.split(/\r?\n/).filter((line) => line.trim().length > 0);
      const untracked: string[] = [];
      const changedSet = new Set<string>();
      for (const line of statusLines) {
        const code = line.slice(0, 2);
        const rawPath = line.slice(3).trim();
        if (!rawPath) continue;
        const normalizedRel = rawPath.includes(" -> ") ? rawPath.split(" -> ").pop()!.trim() : rawPath;
        const cleanRel = normalizedRel.replace(/^"|"$/g, "");
        if (!cleanRel) continue;
        changedSet.add(cleanRel);
        if (code === "??") {
          untracked.push(cleanRel);
        }
      }
      relFiles = Array.from(changedSet);
      for (const rel of relFiles) {
        const abs = path.join(worktreeDir, rel);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          changedAbsFiles.push(abs);
        }
      }

      const { stdout: trackedDiff } = await execFileAsync("git", ["-C", worktreeDir, "diff", "HEAD"], {
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: "utf8",
      });
      if (trackedDiff.trim()) {
        pushChunk(trackedDiff.trim());
      }

      for (const rel of untracked.slice(0, 16)) {
        if (totalDiffBytes >= MAX_CODE_DIFF_BYTES) break;
        const abs = path.join(worktreeDir, rel);
        try {
          if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
          const stat = fs.statSync(abs);
          if (stat.size > 128 * 1024) continue;
          const perFileCap = Math.min(16 * 1024, MAX_CODE_DIFF_BYTES - totalDiffBytes);
          const content = fs.readFileSync(abs, "utf8").slice(0, perFileCap);
          const lines = content.split(/\r?\n/).map((l) => `+${l}`).join("\n");
          pushChunk(`--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${lines}`);
        } catch {
          // skip unreadable/binary
        }
      }
    } catch {
      isGitRepo = false;
    }

    // 2. Non-git sandbox: compare against baseline snapshot so untouched files are never falsely counted
    if (!isGitRepo) {
      const files = walkFilesLimited(worktreeDir, 2, 40);
      const baseline = opts?.baselineFiles;
      for (const abs of files) {
        const rel = path.relative(worktreeDir, abs);
        if (baseline) {
          try {
            const st = fs.statSync(abs);
            const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
            if (baseline.get(rel) === sig) continue;
          } catch {
            continue;
          }
        }
        changedAbsFiles.push(abs);
        relFiles.push(rel);
      }

      if (changedAbsFiles.length > 0) {
        const sortedFiles = changedAbsFiles.slice().sort((a, b) => {
          const aScore = path.basename(a).toLowerCase() === "index.html" ? 0 : COLLECTIBLE_TEXT_EXT_RE.test(a) ? 1 : 2;
          const bScore = path.basename(b).toLowerCase() === "index.html" ? 0 : COLLECTIBLE_TEXT_EXT_RE.test(b) ? 1 : 2;
          return aScore - bScore || a.length - b.length;
        });
        for (const abs of sortedFiles.slice(0, 16)) {
          if (totalDiffBytes >= MAX_CODE_DIFF_BYTES) break;
          const rel = path.relative(worktreeDir, abs);
          try {
            const stat = fs.statSync(abs);
            if (stat.size > 128 * 1024) continue;
            if (!COLLECTIBLE_TEXT_EXT_RE.test(abs) && stat.size > 16 * 1024) continue;
            const perFileCap = Math.min(16 * 1024, MAX_CODE_DIFF_BYTES - totalDiffBytes);
            const content = fs.readFileSync(abs, "utf8").slice(0, perFileCap);
            if (content.includes("\u0000")) continue; // skip binary
            const lines = content.split(/\r?\n/).map((l) => `+${l}`).join("\n");
            pushChunk(`--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${lines}`);
          } catch {
            // ignore
          }
        }
      }
    }

    // 3. Look for newly created/modified HTML files ONLY (never untouched baseline repo files)
    const htmlFiles = changedAbsFiles.filter((f) => /\.(html|htm)$/i.test(f));
    htmlFiles.sort((a, b) => {
      const aIndex = path.basename(a).toLowerCase() === "index.html" ? 0 : 1;
      const bIndex = path.basename(b).toLowerCase() === "index.html" ? 0 : 1;
      return aIndex - bIndex || a.length - b.length;
    });
    if (htmlFiles[0]) {
      try {
        const htmlRaw = fs.readFileSync(htmlFiles[0], "utf8");
        if (htmlRaw.trim()) {
          previewHtml = htmlRaw.slice(0, MAX_PREVIEW_HTML_BYTES);
        }
      } catch {
        // ignore read error
      }
    }

    if (diffChunks.length > 0) {
      codeDiff = diffChunks.join("\n\n").slice(0, MAX_CODE_DIFF_BYTES);
    }
  }

  // Fallback extraction from model output text
  if (!previewHtml) {
    previewHtml = extractHtmlFromOutput(outputText);
  }
  if (!codeDiff) {
    const fencedDiff = outputText.match(/```diff\s*\n([\s\S]*?)```/i);
    if (fencedDiff?.[1]?.trim()) {
      codeDiff = fencedDiff[1].trim().slice(0, MAX_CODE_DIFF_BYTES);
    }
  }

  const fileSummary =
    relFiles.length > 0
      ? `已生成文件 (${relFiles.length}): ${relFiles.slice(0, 15).join(", ")}${relFiles.length > 15 ? " ..." : ""}`
      : null;

  return { codeDiff, previewHtml, files: relFiles, fileSummary };
}

async function loadMediaGenModuleSafe(): Promise<DynamicMediaGenModule | null> {
  try {
    const specifier = "./media-gen.ts";
    const mod = (await import(specifier)) as DynamicMediaGenModule;
    return mod ?? null;
  } catch {
    return null;
  }
}

async function invokeMediaGenFunction(
  fn: (...args: unknown[]) => Promise<unknown>,
  dataDir: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = fn.length >= 2 ? await fn(dataDir, { ...payload, dataDir }) : await fn({ ...payload, dataDir });
  if (res && typeof res === "object") {
    return res as Record<string, unknown>;
  }
  return { ok: false, error: "Invalid response from media-gen module" };
}

function isLocalMockOpenAiForContestant(store: ThreePaceStore, engine: AiEngineId, accountProfileId?: string | null): boolean {
  if (engine !== "openai") return false;
  const accCtx = resolveAccountExecutionContext(store.dataDir, engine, accountProfileId);
  return Boolean(
    accCtx.apiCreds?.baseUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(accCtx.apiCreds.baseUrl),
  );
}

async function executeMediaContestant(
  store: ThreePaceStore,
  session: ArenaV2Session,
  contestant: ArenaContestantSpec,
): Promise<void> {
  const run = session.runs[contestant.id];
  if (!run) return;
  const startedAt = run.startedAt ?? Date.now();
  const isImage = session.mediaKind === "image";
  const stepId = appendRunStep(run, isImage ? "调用图像生成模型" : "调用视频生成模型", "running");
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_progress");

  const accountProfileId = arenaV2AccountOverrides.get(`${session.id}::${contestant.id}`) ?? null;
  const mediaMod = await loadMediaGenModuleSafe();
  const genFn = isImage ? mediaMod?.generateImage : mediaMod?.generateVideo;

  const finishWithTestMockMedia = async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="320"><rect width="100%" height="100%" fill="${contestant.avatarColor}"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="20">${contestant.codename} (${session.mediaKind})</text></svg>`;
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
    run.mediaUrl = dataUrl;
    run.mediaKind = session.mediaKind;
    run.outputText = `# ${session.prompt.slice(0, 28) || "生成作品"}\n\n已完成 ${isImage ? "图像" : "视频"} 渲染（测试模式）。`;
    run.title = extractCleanSubmissionTitle(run.outputText, session.prompt, session.mediaKind);
    run.completedAt = Date.now();
    run.durationMs = Math.max(1, run.completedAt - startedAt);
    run.tokens = estimateTokenCount(session.prompt);
    run.estimatedUsd = isImage ? 0.04 : 0.12;
    run.status = "done";
    updateRunStepStatus(run, stepId, "done", "生成完成");
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_contestant_done");
    await maybeTransitionArenaV2ToJudging(store, session);
  };

  try {
    if (process.env.THREE_PACE_TEST_MODE === "1") {
      const caps = mediaMod?.listAvailableMediaCapabilities
        ? (mediaMod.listAvailableMediaCapabilities(store.dataDir) as { hasImageGen?: boolean; hasVideoGen?: boolean } | null)
        : null;
      const hasLiveCapability = isImage ? Boolean(caps?.hasImageGen) : Boolean(caps?.hasVideoGen);
      if (!genFn || !hasLiveCapability) {
        await finishWithTestMockMedia();
        return;
      }
    }

    if (!genFn) {
      throw new Error("媒体生成模块 (media-gen.ts) 尚未就绪或不可用");
    }

    const res = await invokeMediaGenFunction(genFn, store.dataDir, {
      prompt: session.prompt,
      kind: session.mediaKind,
      provider: contestant.engine,
      engine: contestant.engine,
      model: contestant.model,
      accountProfileId,
    });

    if (res.ok === false) {
      throw new Error(typeof res.error === "string" && res.error ? res.error : "媒体生成失败");
    }

    const rawLocalPath =
      (typeof res.localPath === "string" && res.localPath) ||
      (typeof res.filePath === "string" && res.filePath) ||
      null;
    const mediaUrl =
      (typeof res.url === "string" && res.url) ||
      (typeof res.mediaUrl === "string" && res.mediaUrl) ||
      (typeof res.rawUrl === "string" && res.rawUrl) ||
      (rawLocalPath ? `/api/files/raw?path=${encodeURIComponent(rawLocalPath)}` : null);

    if (!mediaUrl) {
      throw new Error("媒体生成未返回可用 URL 或文件路径");
    }

    const revisedPrompt =
      typeof res.revisedPrompt === "string" && res.revisedPrompt.trim()
        ? res.revisedPrompt.trim()
        : typeof res.summary === "string" && res.summary.trim()
          ? res.summary.trim()
          : "";

    run.mediaUrl = mediaUrl;
    run.mediaKind = session.mediaKind;
    run.outputText = revisedPrompt || `已生成 ${isImage ? "图像" : "视频"} 作品：${session.prompt.slice(0, 80)}`;
    run.title = extractCleanSubmissionTitle(run.outputText, session.prompt, session.mediaKind);
    run.completedAt = Date.now();
    run.durationMs = Math.max(1, run.completedAt - startedAt);
    run.tokens = estimateTokenCount(session.prompt) + estimateTokenCount(run.outputText);
    run.estimatedUsd =
      typeof res.estimatedUsd === "number" && Number.isFinite(res.estimatedUsd)
        ? res.estimatedUsd
        : isImage
          ? 0.04
          : 0.15;
    run.status = "done";
    updateRunStepStatus(run, stepId, "done", "渲染完成");
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    run.status = "failed";
    run.error = errMsg;
    run.completedAt = Date.now();
    run.durationMs = Math.max(1, run.completedAt - startedAt);
    run.title = run.title || extractCleanSubmissionTitle("", session.prompt, session.mediaKind);
    updateRunStepStatus(run, stepId, "failed", errMsg);
  }

  if (isArenaV2SessionAlive(store.dataDir, session.id)) {
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_contestant_done");
    await maybeTransitionArenaV2ToJudging(store, session);
  }
}

async function runContestantPlanForApproval(
  store: ThreePaceStore,
  session: ArenaV2Session,
  contestant: ArenaContestantSpec,
): Promise<void> {
  const run = session.runs[contestant.id];
  if (!run) return;
  const startedAt = run.startedAt ?? Date.now();
  const planStepId = appendRunStep(run, "生成执行计划（等待审批）", "running");
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_progress");

  const accountProfileId = arenaV2AccountOverrides.get(`${session.id}::${contestant.id}`) ?? null;
  const isLocalMock = isLocalMockOpenAiForContestant(store, contestant.engine, accountProfileId);
  const { systemContext } = buildArenaV2WorkflowContext(store, contestant, session.mediaKind);
  const planPrompt = [
    "在正式执行前，请先输出一份简明清晰的执行计划（包含：1. 目标理解与边界；2. 核心步骤；3. 验证要点），控制在 200 字以内：",
    "",
    session.prompt,
  ].join("\n");

  const inputTokens = estimateTokenCount(`${systemContext}\n\n${planPrompt}`);
  const runHandle: StreamRunHandle = { controller: new AbortController() };
  const contestantKey = arenaV2ContestantKey(session.id, contestant.id);
  const contestantEntry = { handle: runHandle, manualStop: false };
  arenaV2ContestantHandles.set(contestantKey, contestantEntry);
  const unregister = registerArenaV2Handle(store.dataDir, session.id, runHandle);
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    let planText = "";
    if (process.env.THREE_PACE_TEST_MODE === "1" && !isLocalMock) {
      planText = [
        `执行计划（${contestant.workflow?.workMode ?? "auto"} / ${contestant.workflow?.executionStyle ?? "auto"}）：`,
        `1. 拆解需求边界：${session.prompt.slice(0, 60)}`,
        "2. 按既定工作流规范生成结构化成果",
        "3. 自检边界条件并输出最终交付",
      ].join("\n");
    } else {
      const tempBot = buildArenaV2TempBot(store, contestant, session.id, systemContext, false);
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          runHandle.controller.abort();
          try {
            runHandle.child?.kill("SIGTERM");
          } catch {
            // ignore
          }
          reject(new Error("规划阶段超时"));
        }, ARENA_V2_PLAN_TIMEOUT_MS);
        timer.unref?.();
      });
      timeoutPromise.catch(() => {});

      const workPromise = runSinglePrompt(store, {
        bot: tempBot,
        systemContext,
        userPrompt: planPrompt,
        disableCollabMcp: true,
        rawPromptMode: false,
        run: runHandle,
      });
      workPromise.catch(() => {});

      planText = (await Promise.race([workPromise, timeoutPromise])).trim();
    }

    if (contestantEntry.manualStop) {
      return;
    }

    const outTokens = estimateTokenCount(planText);
    run.approvalNote = planText || "已生成执行计划，等待人工确认后开始正式执行。";
    run.durationMs = Math.max(1, Date.now() - startedAt);
    run.tokens = inputTokens + outTokens;
    run.estimatedUsd = estimateCostUsd(contestant.model, inputTokens, outTokens);
    updateRunStepStatus(run, planStepId, "done", "计划已生成");
    appendRunStep(run, "等待人工审批", "running", "点击批准后继续执行");
    run.status = "awaiting_approval";
  } catch (err) {
    if (contestantEntry.manualStop) {
      return;
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    run.status = "failed";
    run.error = errMsg;
    run.completedAt = Date.now();
    run.durationMs = Math.max(1, run.completedAt - startedAt);
    updateRunStepStatus(run, planStepId, "failed", errMsg);
  } finally {
    if (timer) clearTimeout(timer);
    if (arenaV2ContestantHandles.get(contestantKey) === contestantEntry) {
      arenaV2ContestantHandles.delete(contestantKey);
    }
    unregister();
  }

  if (isArenaV2SessionAlive(store.dataDir, session.id)) {
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_awaiting_approval");
    if (run.status === "failed") {
      await maybeTransitionArenaV2ToJudging(store, session);
    }
  }
}

async function executeArenaV2Contestant(
  store: ThreePaceStore,
  session: ArenaV2Session,
  contestant: ArenaContestantSpec,
  opts?: { skipApprovalCheck?: boolean },
): Promise<void> {
  const run = session.runs[contestant.id];
  if (!run) return;

  // Image / Video media generation path
  if (session.mediaKind === "image" || session.mediaKind === "video") {
    await executeMediaContestant(store, session, contestant);
    return;
  }

  // Approval gate in 3pace Workflow mode
  if (contestant.useSystemPrompt && contestant.workflow?.approvalRequired === true && !opts?.skipApprovalCheck) {
    await runContestantPlanForApproval(store, session, contestant);
    return;
  }

  const startedAt = run.startedAt ?? Date.now();
  const isNativeMode = !contestant.useSystemPrompt;
  const accountProfileId = arenaV2AccountOverrides.get(`${session.id}::${contestant.id}`) ?? null;
  const isLocalMock = isLocalMockOpenAiForContestant(store, contestant.engine, accountProfileId);

  let workDir: string | null = run.worktreeDir ?? null;
  const sandboxRefKey = `${session.id}::${contestant.id}`;
  if (session.mediaKind === "code" && !workDir) {
    const sbxStepId = appendRunStep(run, "创建独立代码沙箱", "running");
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_progress");
    const prepared = await prepareArenaCodeSandbox(store);
    workDir = prepared.workDir;
    run.worktreeDir = workDir;
    arenaV2SandboxRefs.set(sandboxRefKey, {
      sandboxId: prepared.sandboxId,
      workDir: prepared.workDir,
      isFallbackTmpdir: prepared.isFallbackTmpdir,
      baselineFiles: prepared.baselineFiles,
    });
    updateRunStepStatus(run, sbxStepId, "done", prepared.isGitWorktree ? "Git Worktree 就绪" : "独立工作目录就绪");
  }

  let systemContext = "";
  let skillNames: string[] = [];
  if (isNativeMode) {
    appendRunStep(run, "原生模式直连模型", "running");
  } else {
    const built = buildArenaV2WorkflowContext(store, contestant, session.mediaKind, run.approvalNote);
    systemContext = built.systemContext;
    skillNames = built.skillNames;
    const wfBadge = [
      contestant.workflow?.workMode ? `模式:${contestant.workflow.workMode}` : null,
      contestant.workflow?.executionStyle ? `风格:${contestant.workflow.executionStyle}` : null,
      skillNames.length > 0 ? `技能:${skillNames.join(",")}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    appendRunStep(run, "3pace 工作流编排执行", "running", wfBadge || undefined);
  }
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_progress");

  const execStepId = run.stepsLog[run.stepsLog.length - 1]?.id ?? "";
  const inputTokens = estimateTokenCount(systemContext ? `${systemContext}\n\n${session.prompt}` : session.prompt);
  const runHandle: StreamRunHandle = { controller: new AbortController() };
  const contestantKey = arenaV2ContestantKey(session.id, contestant.id);
  const contestantEntry = { handle: runHandle, manualStop: false };
  arenaV2ContestantHandles.set(contestantKey, contestantEntry);
  const unregister = registerArenaV2Handle(store.dataDir, session.id, runHandle);
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    let outputText = "";
    if (process.env.THREE_PACE_TEST_MODE === "1" && !isLocalMock) {
      const modeTag = isNativeMode ? "原生直出" : "3pace 工作流";
      const header = `# ${session.prompt.slice(0, 24) || "对比方案"}（${modeTag}）`;
      const wfSummary = !isNativeMode
        ? `\n\n工作流配置：workMode=${contestant.workflow?.workMode ?? "auto"}, executionStyle=${contestant.workflow?.executionStyle ?? "auto"}, verification=${contestant.workflow?.verificationMode ?? "auto"}${skillNames.length > 0 ? `, skills=${skillNames.join(",")}` : ""}`
        : "";
      const planAck = run.approvalNote ? `\n\n已按审批计划完成执行。` : "";

      if (session.mediaKind === "code") {
        const sampleHtml = `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${contestant.codename}</title></head><body><h1>${contestant.codename}</h1><p>${session.prompt.slice(0, 80)}</p></body></html>`;
        if (workDir && fs.existsSync(workDir)) {
          fs.writeFileSync(path.join(workDir, "index.html"), sampleHtml, "utf8");
        }
        outputText = `${header}${wfSummary}${planAck}\n\n已生成可预览代码实现：\n\`\`\`html\n${sampleHtml}\n\`\`\``;
      } else {
        outputText = `${header}${wfSummary}${planAck}\n\n针对任务「${session.prompt.slice(0, 100)}」给出完整方案与关键落地细节。`;
      }
      run.outputText = outputText;
    } else {
      const tempBot = buildArenaV2TempBot(
        store,
        contestant,
        session.id,
        systemContext,
        session.mediaKind === "code",
      );

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          runHandle.controller.abort();
          try {
            runHandle.child?.kill("SIGTERM");
          } catch {
            // ignore
          }
          reject(new Error(`执行超时（${Math.round(ARENA_V2_EXEC_TIMEOUT_MS / 1000)}s）`));
        }, ARENA_V2_EXEC_TIMEOUT_MS);
        timer.unref?.();
      });
      timeoutPromise.catch(() => {});

      run.outputText = "";
      const workPromise = runSinglePrompt(store, {
        bot: tempBot,
        systemContext,
        userPrompt: session.prompt,
        ...(workDir ? { cwd: workDir } : {}),
        disableCollabMcp: true,
        rawPromptMode: isNativeMode,
        run: runHandle,
        onDelta: (chunk) => {
          if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
          run.outputText += chunk;
          const outTokens = estimateTokenCount(run.outputText);
          run.durationMs = Math.max(1, Date.now() - startedAt);
          run.tokens = inputTokens + outTokens;
          run.estimatedUsd = estimateCostUsd(contestant.model, inputTokens, outTokens);
          maybePersistStreamProgress(store.dataDir, session, store);
        },
        onStatus: (statusText) => {
          if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
          const cleaned = statusText.trim();
          if (!cleaned) return;
          appendRunStep(run, cleaned, "done");
          run.durationMs = Math.max(1, Date.now() - startedAt);
          maybePersistStreamProgress(store.dataDir, session, store);
        },
      });
      workPromise.catch(() => {});

      outputText = (await Promise.race([workPromise, timeoutPromise])).trim();
      if (outputText) {
        run.outputText = outputText;
      }
    }

    if (session.mediaKind === "code" || workDir) {
      const sbxRef = arenaV2SandboxRefs.get(sandboxRefKey);
      const artifacts = await collectSandboxArtifacts(workDir, run.outputText, {
        baselineFiles: sbxRef?.baselineFiles,
      });
      run.codeDiff = artifacts.codeDiff;
      run.previewHtml = artifacts.previewHtml;
    }

    const outTokens = estimateTokenCount(run.outputText);
    run.completedAt = Date.now();
    run.durationMs = Math.max(1, run.completedAt - startedAt);
    run.tokens = inputTokens + outTokens;
    run.estimatedUsd = estimateCostUsd(contestant.model, inputTokens, outTokens);
    run.title = extractCleanSubmissionTitle(run.outputText, session.prompt, session.mediaKind);
    run.status = "done";
    run.error = null;
    if (execStepId) updateRunStepStatus(run, execStepId, "done", "生成完成");
  } catch (err) {
    if (contestantEntry.manualStop) {
      // Already finalized by stopArenaV2Contestant
      return;
    }
    const errMsg = timedOut
      ? `${Math.round(ARENA_V2_EXEC_TIMEOUT_MS / 1000)}s 评测超时已自动终止`
      : err instanceof Error
        ? err.message
        : String(err);

    const sbxRef = arenaV2SandboxRefs.get(sandboxRefKey);
    const artifacts =
      session.mediaKind === "code" || workDir
        ? await collectSandboxArtifacts(workDir, run.outputText, {
            baselineFiles: sbxRef?.baselineFiles,
          })
        : { codeDiff: null, previewHtml: null, files: [], fileSummary: null };

    if (artifacts.codeDiff) run.codeDiff = artifacts.codeDiff;
    if (artifacts.previewHtml) run.previewHtml = artifacts.previewHtml;

    const hasRealArtifacts = Boolean(
      artifacts.previewHtml || artifacts.codeDiff || artifacts.files.length > 0,
    );
    const wasAbortedOrTimedOut = timedOut || runHandle.controller.signal.aborted;

    run.completedAt = Date.now();
    run.durationMs = Math.max(1, run.completedAt - startedAt);
    if (!run.outputText.trim() && artifacts.fileSummary) {
      run.outputText = artifacts.fileSummary;
    }
    run.tokens = inputTokens + estimateTokenCount(run.outputText);
    run.estimatedUsd = estimateCostUsd(contestant.model, inputTokens, estimateTokenCount(run.outputText));
    run.title = run.title || extractCleanSubmissionTitle(run.outputText, session.prompt, session.mediaKind);

    if (wasAbortedOrTimedOut && hasRealArtifacts) {
      run.status = "done";
      run.error = null;
      const finishNote = timedOut
        ? "已收集已生成产物（执行超时自动收尾）"
        : "已收集已生成产物（执行中止自动收尾）";
      if (execStepId) updateRunStepStatus(run, execStepId, "done", finishNote);
      appendRunStep(run, finishNote, "done", artifacts.fileSummary ?? undefined);
    } else {
      run.status = "failed";
      run.error = errMsg;
      if (execStepId) updateRunStepStatus(run, execStepId, "failed", errMsg);
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (arenaV2ContestantHandles.get(contestantKey) === contestantEntry) {
      arenaV2ContestantHandles.delete(contestantKey);
    }
    unregister();
    if (!contestantEntry.manualStop && (workDir || arenaV2SandboxRefs.has(sandboxRefKey))) {
      await cleanupContestantSandbox(session.id, contestant.id, workDir);
      run.worktreeDir = null;
    }
  }

  if (isArenaV2SessionAlive(store.dataDir, session.id)) {
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_contestant_done");
    await maybeTransitionArenaV2ToJudging(store, session);
  }
}

function normalizeArenaV2Score10(rawScore: number): number {
  const scaled = rawScore > 10 && rawScore <= 100 ? rawScore / 10 : rawScore;
  const clamped = Math.max(0, Math.min(10, scaled));
  return Number(clamped.toFixed(1));
}

function normalizeWorkLabelKey(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:作品|候选|submission|entry|work)\s*/i, "")
    .replace(/^[:：#\-\s]+/, "")
    .trim()
    .toUpperCase();
}

export function parseArenaV2JudgeScores(
  rawText: string,
  slotToContestantId: ReadonlyMap<string, string>,
): Array<{ contestantId: string; label: string; score: number; comment: string }> {
  const cleaned = rawText.trim();
  if (!cleaned) return [];

  const mapParsedArray = (arr: unknown[]) => {
    const out: Array<{ contestantId: string; label: string; score: number; comment: string }> = [];
    const seen = new Set<string>();
    for (const entry of arr) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const rawLabel = String(obj.label ?? obj.slot ?? obj.work ?? obj.candidate ?? obj.id ?? "");
      const slotKey = normalizeWorkLabelKey(rawLabel);
      const contestantId = slotToContestantId.get(slotKey);
      const numScore = Number(obj.score);
      if (!contestantId || seen.has(contestantId) || !Number.isFinite(numScore)) continue;
      seen.add(contestantId);
      const comment = typeof obj.comment === "string" && obj.comment.trim() ? obj.comment.trim() : "";
      out.push({
        contestantId,
        label: `作品 ${slotKey}`,
        score: normalizeArenaV2Score10(numScore),
        comment,
      });
    }
    return out;
  };

  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonCandidates = [
    fencedMatch?.[1]?.trim(),
    cleaned,
    cleaned.match(/\{[\s\S]*\}/)?.[0],
    cleaned.match(/\[[\s\S]*\]/)?.[0],
  ].filter((s): s is string => Boolean(s));

  for (const snippet of jsonCandidates) {
    try {
      const parsed = JSON.parse(snippet) as unknown;
      if (Array.isArray(parsed)) {
        const mapped = mapParsedArray(parsed);
        if (mapped.length > 0) return mapped;
      } else if (parsed && typeof parsed === "object") {
        const rec = parsed as Record<string, unknown>;
        if (Array.isArray(rec.scores)) {
          const mapped = mapParsedArray(rec.scores);
          if (mapped.length > 0) return mapped;
        }
      }
    } catch {
      // try next snippet
    }
  }

  // Regex fallback for 10-point scores like "作品 A: 8.5" or `"label": "作品 A", "score": 8.5`
  const fallback: Array<{ contestantId: string; label: string; score: number; comment: string }> = [];
  const seenIds = new Set<string>();
  for (const [slotKey, contestantId] of slotToContestantId.entries()) {
    const re = new RegExp(
      `(?:["']?(?:label|slot)["']?\\s*:\\s*["'](?:作品\\s*)?${slotKey}["'][^}\\n]*?["']?score["']?\\s*:\\s*(\\d+(?:\\.\\d+)?)|(?:^|\\b)(?:作品\\s*|候选\\s*)?${slotKey}\\s*[:：-]\\s*(\\d+(?:\\.\\d+)?)(?:\\s*分)?)`,
      "im",
    );
    const m = cleaned.match(re);
    const rawNum = m?.[1] ?? m?.[2];
    if (rawNum !== undefined && !seenIds.has(contestantId)) {
      const num = Number(rawNum);
      if (Number.isFinite(num)) {
        seenIds.add(contestantId);
        fallback.push({
          contestantId,
          label: `作品 ${slotKey}`,
          score: normalizeArenaV2Score10(num),
          comment: "",
        });
      }
    }
  }

  return fallback;
}

function buildArenaV2BlindJudgePrompt(
  session: ArenaV2Session,
  anonymizedWorks: Array<{ slot: string; label: string; content: string }>,
): string {
  const blocks = anonymizedWorks
    .map(
      (w) =>
        `=== ${w.label} ===\n${(w.content || "（空输出）").slice(0, 12000)}\n=== ${w.label} 结束 ===`,
    )
    .join("\n\n");

  return [
    "你正在担任 10 分制盲测评审裁判。下方是针对同一任务的匿名作品（仅以「作品 A / 作品 B / ...」标识，已完全隐藏模型、工作流与身份信息）。",
    "请从准确性、完成度、结构清晰度与实用性公正打分（0.0–10.0 分，精确到 0.1 或 0.5 分），并给出简短中文评语（不超过 40 字）。",
    "请严格只输出如下 JSON 格式，不要附加任何额外解释文字：",
    '{"scores":[{"label":"作品 A","score":8.5,"comment":"结构清晰，落地性强"}]}',
    "",
    `[任务类型] ${session.mediaKind}`,
    `[原始任务]\n${session.prompt}`,
    "",
    `[匿名作品列表]\n${blocks}`,
  ].join("\n");
}

function upsertArenaV2Score(session: ArenaV2Session, score: ArenaJudgeScore): void {
  const idx = session.scores.findIndex(
    (s) => s.judgeId === score.judgeId && s.contestantId === score.contestantId,
  );
  if (idx >= 0) {
    session.scores[idx] = score;
  } else {
    session.scores.push(score);
  }
}

function hasPendingHumanJudge(session: ArenaV2Session): boolean {
  return session.judges.some((j) => j.kind === "human" && session.judgeStatuses[j.id] !== "done");
}

function areAllAiJudgesSettled(session: ArenaV2Session): boolean {
  return session.judges
    .filter((j) => j.kind === "ai")
    .every((j) => {
      const st = session.judgeStatuses[j.id];
      return st === "done" || st === "failed";
    });
}

async function runSingleAiJudgeV2(
  store: ThreePaceStore,
  session: ArenaV2Session,
  judge: ArenaJudgeSpec,
  judgeIdx: number,
  blindPrompt: string,
  slotToContestantId: ReadonlyMap<string, string>,
): Promise<void> {
  if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
  session.judgeStatuses[judge.id] = "judging";
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_judging");

  const engine = judge.engine ?? "openai";
  const model = String(judge.model ?? "").trim() || "gpt-4o";
  const accountProfileId = arenaV2AccountOverrides.get(`${session.id}::${judge.id}`) ?? null;
  const isLocalMock = isLocalMockOpenAiForContestant(store, engine, accountProfileId);

  if (process.env.THREE_PACE_TEST_MODE === "1" && !isLocalMock) {
    const baseScores = [8.8, 8.3, 7.9, 7.5, 7.2, 6.9, 6.6, 6.4, 6.1, 5.8, 5.5, 5.2];
    const now = Date.now();
    session.contestants.forEach((c, idx) => {
      const base = baseScores[idx] ?? 7.0;
      const delta = (judgeIdx % 3) * 0.2;
      const run = session.runs[c.id];
      const score = run?.status === "failed" ? 2.0 : normalizeArenaV2Score10(base - delta);
      upsertArenaV2Score(session, {
        judgeId: judge.id,
        contestantId: c.id,
        score,
        comment:
          run?.status === "failed"
            ? "执行失败，未产出有效结果"
            : idx === 0
              ? "结构清晰，切中核心要点"
              : "整体完整，细节可进一步精炼",
        scoredAt: now,
      });
    });
    session.judgeStatuses[judge.id] = "done";
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_judge_done");
    return;
  }

  const snap = store.getSnapshot();
  const judgeBot: Bot = {
    id: `arena2_judge_${judge.id}`,
    name: judge.codename,
    title: "Arena v2 Blind Judge",
    ownerId: snap.me.id,
    ownerName: snap.me.name || "User",
    ownerDeviceName: snap.me.deviceName || "Mac",
    engine,
    model,
    accountProfileId,
    ...(judge.effortLevel ? { effortLevel: judge.effortLevel } : {}),
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt:
      "你是严谨客观的 10 分制盲测裁判。只根据作品本身的质量评分，严格返回 JSON，不猜测或透露模型身份。",
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: false,
      allowShellExecution: false,
      allowMiniAppWrite: false,
      allowBrowserControl: false,
      allowOsControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: `thr_arena2_judge_${session.id}_${judge.id}`,
    createdAt: Date.now(),
  };

  const runHandle: StreamRunHandle = { controller: new AbortController() };
  const unregister = registerArenaV2Handle(store.dataDir, session.id, runHandle);
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        runHandle.controller.abort();
        try {
          runHandle.child?.kill("SIGTERM");
        } catch {
          // ignore
        }
        reject(new Error("AI 裁判评分超时"));
      }, ARENA_V2_JUDGE_TIMEOUT_MS);
      timer.unref?.();
    });
    timeoutPromise.catch(() => {});

    const workPromise = runSinglePrompt(store, {
      bot: judgeBot,
      systemContext: judgeBot.systemPrompt,
      userPrompt: blindPrompt,
      disableCollabMcp: true,
      run: runHandle,
    });
    workPromise.catch(() => {});

    const rawReply = (await Promise.race([workPromise, timeoutPromise])).trim();
    const parsed = parseArenaV2JudgeScores(rawReply, slotToContestantId);
    if (parsed.length === 0) {
      session.judgeStatuses[judge.id] = "failed";
    } else {
      const now = Date.now();
      for (const item of parsed) {
        upsertArenaV2Score(session, {
          judgeId: judge.id,
          contestantId: item.contestantId,
          score: item.score,
          comment: item.comment,
          scoredAt: now,
        });
      }
      session.judgeStatuses[judge.id] = "done";
    }
  } catch {
    session.judgeStatuses[judge.id] = "failed";
  } finally {
    if (timer) clearTimeout(timer);
    unregister();
  }

  if (isArenaV2SessionAlive(store.dataDir, session.id)) {
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_judge_done");
  }
}

async function maybeTransitionArenaV2ToJudging(store: ThreePaceStore, session: ArenaV2Session): Promise<void> {
  if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
  if (session.phase !== "running") return;

  const allSettled = session.contestants.every((c) => {
    const st = session.runs[c.id]?.status;
    return st === "done" || st === "failed";
  });
  if (!allSettled) return;

  const key = arenaV2CacheKey(store.dataDir, session.id);
  if (arenaV2JudgingStarted.has(key)) return;
  arenaV2JudgingStarted.add(key);

  // Ensure every submission has a clean title
  for (const c of session.contestants) {
    const run = session.runs[c.id];
    if (run && !run.title.trim()) {
      run.title = extractCleanSubmissionTitle(run.outputText, session.prompt, session.mediaKind);
    }
  }

  session.phase = "judging";
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_phase_judging");

  const aiJudges = session.judges.filter((j) => j.kind === "ai");
  const humanJudges = session.judges.filter((j) => j.kind === "human");
  for (const hj of humanJudges) {
    if (session.judgeStatuses[hj.id] === "pending") {
      session.judgeStatuses[hj.id] = "judging";
    }
  }

  if (aiJudges.length === 0) {
    if (!hasPendingHumanJudge(session) && session.phase === "judging") {
      session.phase = "revealed";
      cleanupArenaV2AccountOverridesForSession(session.id);
      cleanupAllSessionSandboxes(session.id, session);
      persistArenaV2Session(store.dataDir, session, store, "arena_v2_revealed");
    } else {
      persistArenaV2Session(store.dataDir, session, store, "arena_v2_judging");
    }
    return;
  }

  // Build strictly anonymized submissions (作品 A, 作品 B, ...)
  const slotToContestantId = new Map<string, string>();
  const anonymizedWorks: Array<{ slot: string; label: string; content: string }> = [];
  session.contestants.forEach((c, idx) => {
    const slot = slotLabelForIndex(idx);
    const label = `作品 ${slot}`;
    slotToContestantId.set(slot, c.id);
    const run = session.runs[c.id];
    const parts: string[] = [];
    if (run?.title) parts.push(`标题：${run.title}`);
    if (run?.outputText) {
      parts.push(run.outputText.replace(/^\[[^\]]+\]\s*/, "").trim());
    }
    if (run?.codeDiff) {
      parts.push(`[代码产物与变更]\n${run.codeDiff.slice(0, 6000)}`);
    }
    if (run?.previewHtml) {
      const htmlSnippet = run.previewHtml.slice(0, 6000);
      if (!run.codeDiff || !run.codeDiff.includes(htmlSnippet.slice(0, 120))) {
        parts.push(`[HTML 预览源码]\n${htmlSnippet}`);
      }
    }
    if (run?.mediaUrl) {
      parts.push(`[媒体产物] ${session.mediaKind} 已生成 (${run.mediaUrl.slice(0, 120)})`);
    }
    if (run?.status === "failed" && run.error) {
      parts.push(`[执行状态] 失败：${run.error}`);
    }
    anonymizedWorks.push({
      slot,
      label,
      content: parts.join("\n\n") || "（空输出）",
    });
  });

  const blindPrompt = buildArenaV2BlindJudgePrompt(session, anonymizedWorks);

  await Promise.allSettled(
    aiJudges.map((judge, idx) =>
      runSingleAiJudgeV2(store, session, judge, idx, blindPrompt, slotToContestantId),
    ),
  );

  if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
  if (session.phase === "judging" && !hasPendingHumanJudge(session)) {
    session.phase = "revealed";
    cleanupArenaV2AccountOverridesForSession(session.id);
    cleanupAllSessionSandboxes(session.id, session);
    persistArenaV2Session(store.dataDir, session, store, "arena_v2_revealed");
  }
}

export function createAndStartArenaV2Session(
  store: ThreePaceStore,
  input: CreateArenaV2SessionInput,
): ArenaV2Session {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) {
    throw new Error("对比提示词 (prompt) 不能为空");
  }
  if (!Array.isArray(input.contestants) || input.contestants.length === 0) {
    throw new Error("请至少提供一个参赛者 (contestants)");
  }
  if (input.contestants.length > MAX_ARENA_CANDIDATES) {
    throw new Error(`单次 Arena 最多支持 ${MAX_ARENA_CANDIDATES} 个参赛者`);
  }

  const rawMediaKind = input.mediaKind;
  const mediaKind: ArenaMediaKind =
    rawMediaKind === "code" || rawMediaKind === "image" || rawMediaKind === "video" || rawMediaKind === "text"
      ? rawMediaKind
      : inferArenaMediaKind(prompt, input.contestants);

  const now = Date.now();
  const sessionId = makeId("arena2");
  const usedCodenames = new Set<string>();

  const contestants: ArenaContestantSpec[] = input.contestants.map((c) => {
    const id = typeof c.id === "string" && c.id.trim() ? c.id.trim() : makeId("cont");
    const persona = generateArenaPersona(usedCodenames);
    const codename = typeof c.codename === "string" && c.codename.trim() ? c.codename.trim() : persona.codename;
    usedCodenames.add(codename);
    const avatarColor =
      typeof c.avatarColor === "string" && c.avatarColor.trim() ? c.avatarColor.trim() : persona.avatarColor;
    const avatarShape =
      typeof c.avatarShape === "string" && c.avatarShape.trim() ? c.avatarShape.trim() : persona.avatarShape;
    const engine = c.engine;
    const model = String(c.model ?? "").trim();
    if (!engine || !model) {
      throw new Error("每个参赛者都必须指定 engine 和 model");
    }
    if (c.accountProfileId !== undefined) {
      arenaV2AccountOverrides.set(`${sessionId}::${id}`, c.accountProfileId ?? null);
    }
    return {
      id,
      codename,
      avatarColor,
      avatarShape,
      engine,
      model,
      effortLevel: c.effortLevel ?? undefined,
      useSystemPrompt: Boolean(c.useSystemPrompt),
      workflow: c.workflow ?? null,
    };
  });

  const rawJudges = Array.isArray(input.judges) ? input.judges.slice(0, 8) : [];
  const judges: ArenaJudgeSpec[] = rawJudges.map((j) => {
    const id = typeof j.id === "string" && j.id.trim() ? j.id.trim() : makeId("jdg");
    const persona = generateArenaPersona(usedCodenames);
    const kind: "human" | "ai" = j.kind === "human" ? "human" : "ai";
    const codename =
      typeof j.codename === "string" && j.codename.trim()
        ? j.codename.trim()
        : kind === "human"
          ? "人工裁判"
          : persona.codename;
    usedCodenames.add(codename);
    const avatarColor =
      typeof j.avatarColor === "string" && j.avatarColor.trim() ? j.avatarColor.trim() : persona.avatarColor;
    const avatarShape =
      typeof j.avatarShape === "string" && j.avatarShape.trim() ? j.avatarShape.trim() : persona.avatarShape;
    if (j.accountProfileId !== undefined) {
      arenaV2AccountOverrides.set(`${sessionId}::${id}`, j.accountProfileId ?? null);
    }
    return {
      id,
      codename,
      avatarColor,
      avatarShape,
      kind,
      ...(j.engine ? { engine: j.engine } : {}),
      ...(j.model ? { model: String(j.model).trim() } : {}),
      ...(j.effortLevel ? { effortLevel: j.effortLevel } : {}),
    };
  });

  const runs: Record<string, ArenaContestantRunState> = {};
  for (const c of contestants) {
    runs[c.id] = {
      contestantId: c.id,
      status: "running",
      startedAt: now,
      completedAt: null,
      durationMs: 0,
      tokens: 0,
      estimatedUsd: 0,
      title: "",
      outputText: "",
      stepsLog: [],
      approvalNote: null,
      mediaUrl: null,
      mediaKind,
      codeDiff: null,
      previewHtml: null,
      worktreeDir: null,
      error: null,
    };
  }

  const judgeStatuses: Record<string, "pending" | "judging" | "done" | "failed"> = {};
  for (const j of judges) {
    judgeStatuses[j.id] = "pending";
  }

  const session: ArenaV2Session = {
    id: sessionId,
    prompt,
    mediaKind,
    phase: "running",
    createdAt: now,
    updatedAt: now,
    contestants,
    judges,
    runs,
    judgeStatuses,
    scores: [],
  };

  persistArenaV2Session(store.dataDir, session, store, "arena_v2_created");
  const initialSnapshot = structuredClone(session);

  // Launch all contestants concurrently in the background (non-blocking)
  queueMicrotask(() => {
    if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
    void Promise.allSettled(
      session.contestants.map((contestant) => executeArenaV2Contestant(store, session, contestant)),
    );
  });

  return initialSnapshot;
}

export function approveArenaV2Contestant(
  store: ThreePaceStore,
  sessionId: string,
  contestantId: string,
): ArenaV2Session {
  const session = getMutableArenaV2Session(store.dataDir, sessionId);
  if (!session) {
    throw new Error(`Arena session not found: ${sessionId}`);
  }
  const contestant = session.contestants.find((c) => c.id === contestantId);
  const run = session.runs[contestantId];
  if (!contestant || !run) {
    throw new Error(`Contestant not found: ${contestantId}`);
  }
  if (run.status !== "awaiting_approval") {
    throw new Error(`Contestant ${contestantId} is not awaiting approval (status=${run.status})`);
  }

  for (const step of run.stepsLog) {
    if (step.status === "running") {
      step.status = "done";
      step.detail = "已批准";
      step.at = Date.now();
    }
  }
  appendRunStep(run, "审批通过 · 开始执行", "done");
  run.status = "running";
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_contestant_approved");
  const snapshot = structuredClone(session);

  queueMicrotask(() => {
    if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
    void executeArenaV2Contestant(store, session, contestant, { skipApprovalCheck: true });
  });

  return snapshot;
}

export async function stopArenaV2Contestant(
  store: ThreePaceStore,
  sessionId: string,
  contestantId: string,
): Promise<ArenaV2Session> {
  const session = getMutableArenaV2Session(store.dataDir, sessionId);
  if (!session) {
    throw new Error(`Arena session not found: ${sessionId}`);
  }
  const contestant = session.contestants.find((c) => c.id === contestantId);
  const run = session.runs[contestantId];
  if (!contestant || !run) {
    throw new Error(`Contestant not found: ${contestantId}`);
  }
  if (run.status === "done" || run.status === "failed") {
    return structuredClone(session);
  }

  const ckey = arenaV2ContestantKey(sessionId, contestantId);
  const activeEntry = arenaV2ContestantHandles.get(ckey);
  if (activeEntry) {
    activeEntry.manualStop = true;
    arenaV2ContestantHandles.delete(ckey);
    try {
      activeEntry.handle.controller.abort();
      activeEntry.handle.child?.kill("SIGTERM");
    } catch {
      // ignore abort errors
    }
  }

  const sbxRef = arenaV2SandboxRefs.get(`${sessionId}::${contestantId}`);
  const workDirToClean = run.worktreeDir ?? null;
  const artifacts =
    session.mediaKind === "code" || workDirToClean
      ? await collectSandboxArtifacts(workDirToClean, run.outputText, {
          baselineFiles: sbxRef?.baselineFiles,
        })
      : { codeDiff: null, previewHtml: null, files: [], fileSummary: null };
  if (workDirToClean || sbxRef) {
    await cleanupContestantSandbox(sessionId, contestantId, workDirToClean);
    run.worktreeDir = null;
  }

  if (artifacts.codeDiff) run.codeDiff = artifacts.codeDiff;
  if (artifacts.previewHtml) run.previewHtml = artifacts.previewHtml;

  const hasRealArtifacts = Boolean(
    artifacts.previewHtml || artifacts.codeDiff || artifacts.files.length > 0,
  );
  const hasOutput = Boolean(run.outputText && run.outputText.trim().length > 0);
  const now = Date.now();
  const startedAt = run.startedAt ?? now;

  if (!hasOutput && artifacts.fileSummary) {
    run.outputText = artifacts.fileSummary;
  }

  run.completedAt = now;
  run.durationMs = Math.max(1, now - startedAt);
  const inTokens = estimateTokenCount(session.prompt);
  const outTokens = estimateTokenCount(run.outputText);
  run.tokens = Math.max(run.tokens, inTokens + outTokens);
  run.estimatedUsd = Math.max(run.estimatedUsd, estimateCostUsd(contestant.model, inTokens, outTokens));
  run.title = run.title || extractCleanSubmissionTitle(run.outputText, session.prompt, session.mediaKind);

  if (hasRealArtifacts || hasOutput) {
    run.status = "done";
    run.error = null;
    for (const step of run.stepsLog) {
      if (step.status === "running") {
        step.status = "done";
        step.detail = "已手动停止并收尾";
        step.at = now;
      }
    }
    appendRunStep(run, "已手动停止并收集已生成产物", "done", artifacts.fileSummary ?? undefined);
  } else {
    run.status = "failed";
    run.error = "已手动停止执行";
    for (const step of run.stepsLog) {
      if (step.status === "running") {
        step.status = "failed";
        step.detail = "已手动停止";
        step.at = now;
      }
    }
    appendRunStep(run, "已手动停止执行", "failed");
  }

  persistArenaV2Session(store.dataDir, session, store, "arena_v2_contestant_stopped");
  const snapshot = structuredClone(session);

  queueMicrotask(() => {
    if (!isArenaV2SessionAlive(store.dataDir, session.id)) return;
    void maybeTransitionArenaV2ToJudging(store, session);
  });

  return snapshot;
}

export function submitArenaV2HumanScores(
  store: ThreePaceStore,
  sessionId: string,
  scores: Array<{ contestantId: string; score: number; comment?: string }>,
  options?: { judgeId?: string; revealNow?: boolean; excludeFromRanking?: boolean },
): ArenaV2Session {
  const session = getMutableArenaV2Session(store.dataDir, sessionId);
  if (!session) {
    throw new Error(`Arena session not found: ${sessionId}`);
  }
  if (!Array.isArray(scores) || scores.length === 0) {
    throw new Error("请提供至少一条人工评分 (scores)");
  }

  let humanJudge =
    (options?.judgeId ? session.judges.find((j) => j.id === options.judgeId) : undefined) ??
    session.judges.find((j) => j.kind === "human");

  if (!humanJudge) {
    const persona = generateArenaPersona(new Set(session.judges.map((j) => j.codename)));
    humanJudge = {
      id: options?.judgeId?.trim() || makeId("jdg_human"),
      codename: "人工裁判",
      avatarColor: persona.avatarColor,
      avatarShape: persona.avatarShape,
      kind: "human",
    };
    session.judges.push(humanJudge);
  }

  const validContestantIds = new Set(session.contestants.map((c) => c.id));
  const now = Date.now();
  let applied = 0;

  for (const item of scores) {
    const cid = String(item.contestantId ?? "").trim();
    const numScore = Number(item.score);
    if (!validContestantIds.has(cid) || !Number.isFinite(numScore)) continue;
    upsertArenaV2Score(session, {
      judgeId: humanJudge.id,
      contestantId: cid,
      score: normalizeArenaV2Score10(numScore),
      comment: typeof item.comment === "string" ? item.comment.trim() : "",
      scoredAt: now,
    });
    applied += 1;
  }

  if (applied === 0) {
    throw new Error("没有匹配到有效的参赛者评分");
  }

  session.judgeStatuses[humanJudge.id] = "done";
  if (typeof options?.excludeFromRanking === "boolean") {
    session.excludeFromRanking = options.excludeFromRanking;
  }

  const allContestantsSettled = session.contestants.every((c) => {
    const st = session.runs[c.id]?.status;
    return st === "done" || st === "failed";
  });

  if (
    allContestantsSettled &&
    (options?.revealNow === true || (areAllAiJudgesSettled(session) && !hasPendingHumanJudge(session)))
  ) {
    session.phase = "revealed";
    cleanupArenaV2AccountOverridesForSession(session.id);
    cleanupAllSessionSandboxes(session.id, session);
  }

  persistArenaV2Session(
    store.dataDir,
    session,
    store,
    session.phase === "revealed" ? "arena_v2_revealed" : "arena_v2_human_scored",
  );
  return structuredClone(session);
}

export function revealArenaV2Session(
  store: ThreePaceStore,
  sessionId: string,
  options?: { excludeFromRanking?: boolean },
): ArenaV2Session {
  const session = getMutableArenaV2Session(store.dataDir, sessionId);
  if (!session) {
    throw new Error(`Arena session not found: ${sessionId}`);
  }
  session.phase = "revealed";
  if (typeof options?.excludeFromRanking === "boolean") {
    session.excludeFromRanking = options.excludeFromRanking;
  }
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_revealed");
  return structuredClone(session);
}

export function setArenaV2SessionRankingExclusion(
  store: ThreePaceStore,
  sessionId: string,
  excludeFromRanking: boolean,
): ArenaV2Session {
  const session = getMutableArenaV2Session(store.dataDir, sessionId);
  if (!session) {
    throw new Error(`Arena session not found: ${sessionId}`);
  }
  session.excludeFromRanking = Boolean(excludeFromRanking);
  persistArenaV2Session(store.dataDir, session, store, "arena_v2_ranking_exclusion");
  return structuredClone(session);
}

// ============================================================================
// Arena Prompt Bank — Curated Built-in Prompts + Custom User Persistence
// ============================================================================

export const ARENA_PROMPT_BANK_FILENAME = "arena-prompt-bank.json";

const BUILTIN_PROMPT_BASE_TS = 1_700_000_000_000;

export type ArenaPromptDifficulty = "beginner" | "intermediate" | "hard" | "expert";

function normalizeArenaPromptDifficulty(raw: unknown): ArenaPromptDifficulty {
  if (raw === "beginner" || raw === "intermediate" || raw === "hard" || raw === "expert") {
    return raw;
  }
  return "intermediate";
}

export const BUILTIN_ARENA_PROMPT_BANK: ReadonlyArray<ArenaPromptBankItem> = [
  // ── 入门 (beginner, 6 题) ──────────────────────────────────────────────────
  {
    id: "pb_builtin_beg_onepager",
    title: "简明产品一页纸",
    category: "产品写作",
    difficulty: "beginner",
    prompt:
      "为一款面向远程自由职业者的「AI 智能发票与收款提醒助手」撰写一份简明的产品一页纸（One-Pager）。请包含：1）一句话产品定位；2）目标用户与 3 个核心痛点；3）MVP 核心功能清单（不超过 5 项）；4）核心体验闭环（从创建发票到自动催款）；5）首月验证成功指标（3 个可量化 KPI）。要求结构清晰、克制务实、拒绝空洞套话。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 1,
  },
  {
    id: "pb_builtin_beg_todo_html",
    title: "极简待办清单 HTML",
    category: "前端交互",
    difficulty: "beginner",
    prompt:
      "使用单个自包含 HTML 文件（内联 CSS 与原生 JS）实现一个极简高质感待办清单应用：支持回车新增任务、点击勾选完成（带柔和划线动效）、删除任务、按「全部 / 待办 / 已完成」筛选、一键清除已完成项、底部显示剩余待办计数，并通过 localStorage 持久化。界面采用温暖纸张质感与克制留白，支持移动端适配。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 2,
  },
  {
    id: "pb_builtin_beg_biz_email",
    title: "英文商务邮件润色",
    category: "职场沟通",
    difficulty: "beginner",
    prompt:
      "请帮我把下面这段中文想法润色成一封专业、礼貌、不卑不亢的英文商务邮件，发给美国企业客户的项目负责人：\n「上周我们演示了新版本的数据看板，但因为第三方接口限流，导出功能临时推迟了 3 天。现在已经修复并通过压测，我们周四上午可以安排 20 分钟复测，如果没问题就可以按原计划下周一正式上线。顺便附上了更新后的验收清单。」\n请输出：1）推荐邮件主题（Subject）与正文（美式商务简洁风）；2）更正式/更轻松两个备选语气版本；3）关键地道表达亮点解析。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 3,
  },
  {
    id: "pb_builtin_beg_data_summary",
    title: "数据摘要提炼",
    category: "数据分析",
    difficulty: "beginner",
    prompt:
      "以下是一份 SaaS 产品 Q1 运营周报片段：\n「1月新增注册 4,200，付费转化率 3.1%，客单价 $29，月流失率 4.8%；2月新增注册 5,800（主要来自 Product Hunt 发布），付费转化率 2.2%，客单价 $31，月流失率 5.6%；3月新增注册 4,900，付费转化率 3.8%，客单价 $35，月流失率 3.9%，其中团队版占比从 18% 提升至 31%。」\n请提炼：1）3 条核心业务结论（给管理层 30 秒看完）；2）用 Markdown 表格对比 1–3 月关键指标与估算新增 MRR；3）指出 2 月转化下滑与 3 月质量回升的可能原因，并给出 Q2 最优先的 2 项增长动作。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 4,
  },
  {
    id: "pb_builtin_beg_science_story",
    title: "趣味科普故事",
    category: "创意写作",
    difficulty: "beginner",
    prompt:
      "用一段 600–800 字的趣味故事，向一位 12 岁好奇少年解释「为什么光速不可超越，以及如果坐着接近光速的飞船去旅行，回到地球时同学已经变老了（时间膨胀）」。要求：1）全程不出现复杂数学公式，用生动可感的日常类比；2）有完整的故事开头、奇遇转折与温暖收尾；3）科学原理准确无硬伤，并在文末附 3 个能激发继续思考的趣味问题。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 5,
  },
  {
    id: "pb_builtin_beg_clock_html",
    title: "单文件极简时钟 / 倒计时",
    category: "前端交互",
    difficulty: "beginner",
    prompt:
      "使用单个自包含 HTML 文件实现一款 Dieter Rams 工业设计风格的极简数字/模拟双模时钟与倒计时工具：支持「当前时间 / 倒计时」切换、12/24 小时制切换、深浅色主题切换、预设 1/5/10/25 分钟快捷倒计时与自定义分钟输入、平滑秒针或进度条动效，以及倒计时归零时的视觉脉冲与 Web Audio 轻音提示。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 6,
  },

  // ── 进阶 (intermediate, 6 题) ──────────────────────────────────────────────
  {
    id: "pb_builtin_pomodoro",
    title: "瑞士极简黑白番茄钟 Web 应用",
    category: "前端交互",
    difficulty: "intermediate",
    prompt:
      "使用单个自包含 HTML 文件（内联 CSS 与原生 JS）实现一个极简高质感番茄钟 Web 应用：支持 25/5/15 分钟模式切换、SVG 圆形倒计时进度环、开始/暂停/重置、今日完成番茄数统计与轻量化任务清单（支持 localStorage 持久化）、以及计时结束时的 Web Audio 柔和提示音。界面采用克制的黑白灰瑞士排版风格，并适配移动端。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 7,
  },
  {
    id: "pb_builtin_int_sql_tuning",
    title: "SQL 慢查询诊断与索引优化",
    category: "数据库",
    difficulty: "intermediate",
    prompt:
      "某 PostgreSQL 15 订单表 `orders` 已有 4,800 万行，字段包含 `(id, tenant_id, user_id, status, amount_cents, created_at, updated_at, metadata jsonb)`。核心列表接口执行以下查询耗时 4.2s：\n```sql\nSELECT id, user_id, status, amount_cents, created_at\nFROM orders\nWHERE tenant_id = $1 AND status IN ('paid', 'shipped') AND created_at >= now() - interval '30 days'\nORDER BY created_at DESC\nLIMIT 20 OFFSET 20000;\n```\n请给出：1）逐步剖析该查询变慢的 3 个关键根因（索引失效/回表、深分页 OFFSET、热点租户数据倾斜）；2）具体的联合索引与部分索引设计（含列顺序依据）；3）改写为 Keyset 游标分页的完整 SQL 与 API 参数约定；4）线上无锁创建索引（CONCURRENTLY）与 EXPLAIN ANALYZE 验证指标清单。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 8,
  },
  {
    id: "pb_builtin_saas_landing",
    title: "跨境 SaaS 落地页设计",
    category: "视觉代码",
    difficulty: "intermediate",
    prompt:
      "用单个完整可预览的 HTML 文件设计一款面向全球研发团队的 AI Workflow 跨境 SaaS 官网落地页（英文主文案 + 中英切换按钮）。包含：极简导航栏、具备视觉冲击力的 Hero 区（带交互式产品工作流预览卡片）、客户信任 Logo 墙、3 大核心能力 Bento Grid、透明三档定价卡片（支持月付/年付切换动画）、FAQ 折叠区与页脚。拒绝模板感，追求 Linear / Stripe 级别的留白、层次与微交互细节。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 9,
  },
  {
    id: "pb_builtin_prd_arch",
    title: "多人协作需求拆解与边界评审",
    category: "架构设计",
    difficulty: "intermediate",
    prompt:
      "我们要为一款面向中小团队的多人实时协作文档产品上线「离线编辑 + 断网重连自动合并 + 细粒度权限审计」能力。请作为首席架构师输出完整的评审方案：1）拆解核心产品需求与非功能指标（延迟、冲突率、合规审计）；2）对比 CRDT 与 OT 的选型权衡；3）给出客户端本地存储、同步协议、权限校验与灰度回滚的分层架构；4）列出 5 个最容易踩坑的边界场景及应对策略。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 10,
  },
  {
    id: "pb_builtin_int_react_fsm",
    title: "React 状态机与防抖表单",
    category: "前端工程",
    difficulty: "intermediate",
    prompt:
      "请使用 TypeScript + React 18 设计并实现一个无第三方状态库依赖的「显式有限状态机（useReducer FSM）+ 异步防抖校验表单」组件，用于企业级域名/工作区 Slug 注册流程。要求：1）覆盖 `idle | editing | validating | valid | invalid | submitting | submitted | error` 状态与严格合法迁移表；2）处理 350ms 防抖远端查重、竞态请求丢弃（AbortController / sequence id）、提交中禁用重复提交与失败保留用户输入；3）给出核心代码与 6 个关键交互边界测试用例。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 11,
  },
  {
    id: "pb_builtin_promo_video",
    title: "产品 10 秒宣传分镜脚本",
    category: "视频创意",
    difficulty: "intermediate",
    prompt:
      "为一款主打「一人指挥一支 AI 专家团队」的桌面端协作产品，撰写一支 10 秒高密度产品宣传短片脚本与逐秒分镜表（0–2s 钩子、2–5s 多模型并行协作爆发、5–8s 实时审阅与一键交付、8–10s 品牌定帧与 Slogan）。每个镜头需明确：画面构图与运镜、屏幕 UI 动效细节、音效/BGM 节拍点、精炼中英双语字幕，以及可直接喂给视频生成模型的英文 Prompt。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 12,
  },

  // ── 困难 (hard, 6 题) ──────────────────────────────────────────────────────
  {
    id: "pb_builtin_hard_order_idempotency",
    title: "分布式订单幂等与防重扣架构设计",
    category: "分布式架构",
    difficulty: "hard",
    prompt:
      "设计一套支撑峰值 20,000 TPS 的电商「下单 + 扣库存 + 余额/渠道支付」分布式幂等与防重扣架构。要求：1）端到端幂等键（Idempotency-Key）生成、状态机（PROCESSING / SUCCEEDED / FAILED）与并发重入处理；2）支付渠道超时未知状态下的主动查单与异步回调防重；3）基于 Outbox + 本地消息表或 TCC 的最终一致性方案与对账补偿设计；4）重点推演 4 种极端故障（客户端弱网连点、网关重试触发双活机房、MQ 重复投递、回调乱序到达）下如何保证 0 资损。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 13,
  },
  {
    id: "pb_builtin_hard_crdt_proto",
    title: "实时协同编辑 CRDT/OT 冲突解决原型",
    category: "协同算法",
    difficulty: "hard",
    prompt:
      "用单个自包含可运行的 HTML 文件实现一个直观的「双端实时协同编辑 CRDT（如 RGA / LSEQ / Lamport 字符序列）冲突解决可视化原型」。页面左右并排两个独立编辑器（Client A 与 Client B），内置「网络延迟滑块（0–2000ms）」、「一键断网/重连」与「操作日志/因果时钟时间线」面板。支持两端断网期间同时在相同位置插入、删除文字，重连后自动交换 Op 并收敛到完全一致的文档状态，同时高亮展示收敛过程与一致性校验结果。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 14,
  },
  {
    id: "pb_builtin_incident_rca",
    title: "线上 P99 延迟飙升根因排查与止血方案",
    category: "排障推演",
    difficulty: "hard",
    prompt:
      "生产环境告警：某电商核心结算服务在晚高峰 20:05 突现 P99 延迟从 120ms 飙升至 6.8s，数据库连接池打满，同时 Redis 命中率从 98% 跌至 61%，但 CPU 仅 35%、近期无结算代码发布（仅 19:50 上线了一项营销活动缓存预热脚本）。请按一线 SRE 应急视角给出：1）5 分钟内紧急止血动作（按优先级排序）；2）最可能的 3 个根因假设与逐条验证命令/指标；3）长期架构防呆改造与复盘 Action Items。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 15,
  },
  {
    id: "pb_builtin_hard_matching_engine",
    title: "高频撮合引擎内存与锁竞争优化",
    category: "系统性能",
    difficulty: "hard",
    prompt:
      "某数字资产现货撮合引擎在行情剧烈波动时出现撮合延迟抖动（P99.9 从 80μs 升至 14ms）。现有实现使用多线程共享订单簿（红黑树 + 互斥锁）并频繁动态分配 Order 对象。请作为底层系统架构师给出重构方案：1）单线程核心撮合循环（Disruptor / RingBuffer）与无锁 I/O 线程分离模型；2）缓存行对齐、对象池（Slab/Arena）与价格档位扁平化数据结构选型；3）CPU 亲和性绑核、NUMA 避坑与零拷贝行情广播；4）如何通过压测火焰图与 `perf stat` 验证优化收益。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 16,
  },
  {
    id: "pb_builtin_hard_fin_dashboard",
    title: "复杂可视化财务仪表盘",
    category: "数据可视化",
    difficulty: "hard",
    prompt:
      "使用单个自包含 HTML 文件（不依赖外网 CDN，纯原生 SVG/Canvas + JS）打造一款专业级 SaaS 财务与现金流分析仪表盘。包含：1）顶部 KPI 卡片（ARR、净留存 NDR、Burn Multiple、现金跑道月数）及环比趋势微图；2）可交互切换时间范围（季度/年度）的收入与支出双轴柱线组合图（带精准 Hover Tooltip）；3）部门成本结构环形图与可筛选、可排序、支持 CSV 导出的明细账单表；4）实时「增长假设模拟器」滑块（调整流失率与获客成本，动态重算未来 12 个月现金流预测曲线）。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 17,
  },
  {
    id: "pb_builtin_hard_rbac_multisig",
    title: "多端权限矩阵与多签审批系统设计",
    category: "安全架构",
    difficulty: "hard",
    prompt:
      "为一款跨桌面端、移动端与 AI Agent 协同的企业资金/生产变更平台，设计一套「RBAC + ABAC 混合权限矩阵与 M-of-N 多签审批系统」。请详细设计：1）数据模型与策略求值引擎（含显式拒绝优先、资源继承与临时提权 TTL）；2）高危动作的多签审批工作流（支持串行/并行会签、金额阶梯阈值、防审批人自审）；3）审批快照签名与防篡改审计链（确保执行时的参数与审批时完全一致）；4）AI Agent 代理执行时的最小权限沙箱与撤销即时生效机制。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 18,
  },

  // ── 专家 (expert, 6 题) ────────────────────────────────────────────────────
  {
    id: "pb_builtin_exp_reactive_vdom",
    title: "零依赖手写轻量 TypeScript 反应式框架与虚拟 DOM",
    category: "底层框架",
    difficulty: "expert",
    prompt:
      "请用零依赖 TypeScript 从零实现一个紧凑但完备的反应式前端微框架（约 250–400 行核心代码），包含：1）基于 Proxy 的细粒度响应式系统（`signal` / `computed` / `effect`，需正确处理依赖清理、菱形依赖防重复计算与微任务批量调度 `batch`）；2）轻量 Virtual DOM（`h()`、Keyed Diff 最小化 DOM 变更、事件委托与组件生命周期清理）；3）用该框架编写一个带列表重排、派生汇总与嵌套组件的完整示例；4）分析其时间复杂度与已知局限。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 19,
  },
  {
    id: "pb_builtin_exp_e2ee_p2p_sync",
    title: "端到端加密 P2P 离线优先同步协议设计",
    category: "密码与协议",
    difficulty: "expert",
    prompt:
      "从零设计一套面向多设备 + 多人群组的「端到端加密（E2EE）P2P 离线优先同步协议」（仅借助不可信中继节点做盲转发与离线暂存）。请严格给出：1）密钥体系与群组成员变更协议（对比 Sender Keys 与 MLS，说明前向保密 FS 与后向保密 PCS 如何保证）；2）基于 Merkle Clock / Hash DAG 的增量差量同步与弱网断点续传帧格式；3）设备吊销、历史消息授权回溯与密钥恢复机制；4）针对重放攻击、中继恶意丢包/分叉视图（Equivocation）与元数据泄露的威胁模型与防御措施。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 20,
  },
  {
    id: "pb_builtin_exp_particle_audio",
    title: "浏览器端物理粒子与音画互动实验",
    category: "图形音频",
    difficulty: "expert",
    prompt:
      "用单个自包含 HTML 文件（Canvas 2D / WebGL + 原生 Web Audio API，零外部资源）创作一个可玩且极具美学的「物理引力粒子 + 实时合成音画互动实验」。要求：1）2,000+ 粒子基于空间网格/四叉树优化的高帧率物理模拟（支持鼠标左键引力井、右键斥力波、拖拽发射星尘轨道、粒子碰撞火花）；2）将粒子速度、聚集密度与碰撞事件实时映射为五声音阶 Web Audio 合成器（带低通滤波与卷积混响质感，可一键静音）；3）提供精致的悬浮参数控制面板（重力、阻尼、拖尾、配色主题、预设场景切换与 FPS 监控）。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 21,
  },
  {
    id: "pb_builtin_exp_kv_cache",
    title: "大模型推理 KV-Cache 显存预算与调度算法推导",
    category: "AI 系统",
    difficulty: "expert",
    prompt:
      "针对一个 70B 参数量（GQA: 64 query heads, 8 KV heads, head_dim=128, 80 layers, FP16/FP8）的大语言模型推理集群（8×H100 80GB，TP=8），请完成系统的理论推导与调度算法设计：1）精确推导单 token 与不同上下文长度下的 KV-Cache 显存占用公式，并计算留出模型权重与激活后的最大并发 token 池容量；2）设计支持 Continuous Batching + PagedAttention + Prefix Caching（Radix Tree）的内存块分配与驱逐策略；3）推导 Prefill 与 Decode 阶段（PD 分离 vs Chunked Prefill）在 TTFT 与 TPOT SLA 约束下的调度决策模型；4）给出核心调度器伪代码与抢占（Preemption / Swap vs Recompute）代价阈值分析。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 22,
  },
  {
    id: "pb_builtin_exp_fin_clearing",
    title: "金融级双花防护与跨币种清算对账系统设计",
    category: "金融架构",
    difficulty: "expert",
    prompt:
      "设计一套面向全球跨境支付平台的「金融级复式记账、双花防护与多币种实时清算对账系统」。要求：1）复式记账核心账本 Schema（不可变分录、会计恒等式校验、多币种精确最小单位与汇兑损益科目）；2）热点账户（如平台备付金总户）在高并发下的防双花与热点行锁拆分（子户缓冲 + 定时汇总）方案；3）T+0 / T+1 跨通道三方对账引擎（内部账 vs 银行/卡组织清分文件 vs 路由流水）与自动挂账、长短款差异分诊流程；4）满足审计可追溯与灾难恢复 RPO=0 的存储与一致性保障架构。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 23,
  },
  {
    id: "pb_builtin_exp_gateway_resilience",
    title: "高并发网关熔断限流与灰度发布全景方案",
    category: "高可用架构",
    difficulty: "expert",
    prompt:
      "设计一套支撑百万 QPS、多区域多活的「核心 API 网关熔断限流、自适应过载保护与全链路灰度发布全景方案」。请包含：1）多维度分级限流架构（本地令牌桶 + Redis 异步配额协同 + 自适应 BBR/Little's Law 过载保护）；2）基于滑动错误率与慢调用比例的三态熔断器及防雪崩隔离舱设计；3）基于流量染色（Header/Baggage）贯穿网关、RPC、MQ 与缓存的全链路灰度路由与影子压测机制；4）自动化金丝雀指标门禁（误差预算消耗速率）与秒级无损回滚预案。",
    isBuiltin: true,
    createdAt: BUILTIN_PROMPT_BASE_TS + 24,
  },
];

const BUILTIN_PROMPT_IDS = new Set(BUILTIN_ARENA_PROMPT_BANK.map((p) => p.id));

function getArenaPromptBankFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), ARENA_PROMPT_BANK_FILENAME);
}

function readCustomArenaPromptBank(dataDir: string): ArenaPromptBankItem[] {
  try {
    const filePath = getArenaPromptBankFilePath(dataDir);
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ArenaPromptBankItem =>
          Boolean(
            item &&
              typeof item === "object" &&
              typeof (item as ArenaPromptBankItem).id === "string" &&
              typeof (item as ArenaPromptBankItem).title === "string" &&
              typeof (item as ArenaPromptBankItem).prompt === "string" &&
              !BUILTIN_PROMPT_IDS.has((item as ArenaPromptBankItem).id),
          ),
      )
      .map((item) => ({
        id: item.id,
        title: item.title.trim(),
        prompt: item.prompt.trim(),
        category: typeof item.category === "string" && item.category.trim() ? item.category.trim() : "自定义",
        difficulty: normalizeArenaPromptDifficulty(item.difficulty),
        isBuiltin: false,
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

function writeCustomArenaPromptBank(dataDir: string, items: ArenaPromptBankItem[]): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getArenaPromptBankFilePath(dirKey);
  const tmpPath = path.join(
    dirKey,
    `.${ARENA_PROMPT_BANK_FILENAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`,
  );
  const bounded = items
    .filter((i) => !BUILTIN_PROMPT_IDS.has(i.id))
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 200);
  try {
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(bounded, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function listArenaPromptBank(dataDir: string): ArenaPromptBankItem[] {
  const custom = readCustomArenaPromptBank(dataDir);
  return [...custom, ...BUILTIN_ARENA_PROMPT_BANK.map((item) => ({ ...item }))];
}

export function addArenaPromptBankItem(
  dataDir: string,
  input: { title: string; prompt: string; category?: string; difficulty?: ArenaPromptDifficulty },
): ArenaPromptBankItem {
  const title = String(input.title ?? "").trim();
  const prompt = String(input.prompt ?? "").trim();
  const category = typeof input.category === "string" && input.category.trim() ? input.category.trim() : "自定义";
  const difficulty = normalizeArenaPromptDifficulty(input.difficulty);

  if (!title) {
    throw new Error("题目名称 (title) 不能为空");
  }
  if (!prompt) {
    throw new Error("题目提示词 (prompt) 不能为空");
  }

  const item: ArenaPromptBankItem = {
    id: makeId("pb"),
    title: title.slice(0, 120),
    prompt: prompt.slice(0, 8000),
    category: category.slice(0, 40),
    difficulty,
    isBuiltin: false,
    createdAt: Date.now(),
  };

  const existing = readCustomArenaPromptBank(dataDir);
  existing.unshift(item);
  writeCustomArenaPromptBank(dataDir, existing);
  return item;
}

export function deleteArenaPromptBankItem(dataDir: string, id: string): boolean {
  const cleanId = id.trim();
  if (!cleanId || BUILTIN_PROMPT_IDS.has(cleanId)) return false;
  const existing = readCustomArenaPromptBank(dataDir);
  const next = existing.filter((item) => item.id !== cleanId);
  if (next.length === existing.length) return false;
  writeCustomArenaPromptBank(dataDir, next);
  return true;
}

// ============================================================================
// 2D Competitive Model Lab — Domain-Segmented ELO Leaderboard & Run Adoption
// ============================================================================

export type ModelLabLeaderboardDomain = "overall" | "coding" | "design" | "research";

export interface ModelLabLeaderboardEntry {
  modelId: string;
  name: string;
  engine: AiEngineId;
  elo: number;
  wins: number;
  losses: number;
  ties: number;
  winRate: number;
  avgLatencyMs: number;
  matches: number;
}

export interface ModelLabLeaderboardResponse {
  ok: true;
  updatedAt: number;
  totalRuns: number;
  overall: ModelLabLeaderboardEntry[];
  coding: ModelLabLeaderboardEntry[];
  design: ModelLabLeaderboardEntry[];
  research: ModelLabLeaderboardEntry[];
  domains: Record<ModelLabLeaderboardDomain, ModelLabLeaderboardEntry[]>;
}

interface InternalEloBucket {
  modelId: string;
  name: string;
  engine: AiEngineId;
  elo: number;
  wins: number;
  losses: number;
  ties: number;
  matches: number;
  totalLatencyMs: number;
  latencySamples: number;
}

function classifyLeaderboardDomain(
  domain?: string | null,
  prompt?: string | null,
  mediaKind?: string | null,
): Exclude<ModelLabLeaderboardDomain, "overall"> {
  const d = (domain ?? "").trim().toLowerCase();
  if (
    d === "coding" ||
    d === "code" ||
    d === "agent" ||
    d === "engineering" ||
    d === "debug" ||
    d === "backend" ||
    d === "mobile"
  ) {
    return "coding";
  }
  if (
    d === "design" ||
    d === "ui" ||
    d === "frontend" ||
    d === "creative" ||
    d === "visual" ||
    d === "image" ||
    d === "video" ||
    d === "media"
  ) {
    return "design";
  }
  if (
    d === "research" ||
    d === "reasoning" ||
    d === "analysis" ||
    d === "writing" ||
    d === "docs" ||
    d === "general"
  ) {
    return "research";
  }
  if (mediaKind === "code") return "coding";
  if (mediaKind === "image" || mediaKind === "video") return "design";

  const text = (prompt ?? "").toLowerCase();
  if (/(ui|ux|design|css|figma|layout|poster|brand|配色|排版|界面|视觉|设计|海报|插画|落地页)/i.test(text)) {
    return "design";
  }
  if (/(code|bug|refactor|typescript|python|rust|sql|api|algorithm|test|vitest|函数|代码|接口|算法|脚本|重构|调试)/i.test(text)) {
    return "coding";
  }
  return "research";
}

function computeCandidateAverageScores(
  judgeResults?: ModelLabJudgeResult[],
): Map<string, number> {
  const acc = new Map<string, number[]>();
  for (const jr of judgeResults ?? []) {
    if (!jr?.ok) continue;
    for (const sc of jr.scores ?? []) {
      if (typeof sc.score !== "number" || !Number.isFinite(sc.score)) continue;
      const arr = acc.get(sc.candidateId) ?? [];
      arr.push(sc.score);
      acc.set(sc.candidateId, arr);
    }
  }
  const avg = new Map<string, number>();
  for (const [id, arr] of acc.entries()) {
    if (arr.length > 0) {
      avg.set(id, arr.reduce((s, v) => s + v, 0) / arr.length);
    }
  }
  return avg;
}

export function computeModelLabLeaderboard(store: ThreePaceStore): ModelLabLeaderboardResponse {
  const runs = listModelLabRuns(store.dataDir);
  const arenaSessions = listArenaV2Sessions(store.dataDir);

  const buckets: Record<ModelLabLeaderboardDomain, Map<string, InternalEloBucket>> = {
    overall: new Map(),
    coding: new Map(),
    design: new Map(),
    research: new Map(),
  };

  const getOrCreate = (
    domain: ModelLabLeaderboardDomain,
    engine: AiEngineId,
    model: string,
    name?: string,
  ): InternalEloBucket => {
    const cleanModel = (model || "").trim() || engine;
    const key = `${engine}:${cleanModel}`;
    const map = buckets[domain];
    let entry = map.get(key);
    if (!entry) {
      entry = {
        modelId: cleanModel,
        name: (name || "").trim() || formatModelDisplayName(cleanModel) || cleanModel,
        engine,
        elo: 1200,
        wins: 0,
        losses: 0,
        ties: 0,
        matches: 0,
        totalLatencyMs: 0,
        latencySamples: 0,
      };
      map.set(key, entry);
    } else if (name && name.trim() && entry.name === entry.modelId) {
      entry.name = name.trim();
    }
    return entry;
  };

  interface NormalizedMatchContender {
    engine: AiEngineId;
    model: string;
    name: string;
    score: number | null;
    ok: boolean;
    latencyMs: number;
  }

  interface NormalizedMatch {
    createdAt: number;
    domain: Exclude<ModelLabLeaderboardDomain, "overall">;
    contenders: NormalizedMatchContender[];
  }

  const allMatches: NormalizedMatch[] = [];

  // 1. Model Lab classic arena runs
  for (const run of runs) {
    if (!Array.isArray(run.results) || run.results.length === 0) continue;
    const scoreMap = computeCandidateAverageScores(run.judgeResults);
    const domain = classifyLeaderboardDomain(run.domain, run.prompt, null);
    const contenders: NormalizedMatchContender[] = run.results.map((r) => ({
      engine: r.engine,
      model: r.model,
      name: r.label || formatModelDisplayName(r.model) || r.model,
      score: scoreMap.has(r.id) ? scoreMap.get(r.id)! : null,
      ok: Boolean(r.ok),
      latencyMs: typeof r.durationMs === "number" && Number.isFinite(r.durationMs) ? Math.max(0, r.durationMs) : 0,
    }));
    allMatches.push({
      createdAt: run.createdAt ?? 0,
      domain,
      contenders,
    });
  }

  // 2. Arena v2 sessions (completed or scored, excluding unranked matches)
  for (const session of arenaSessions) {
    if (session.excludeFromRanking === true) continue;
    if (!Array.isArray(session.contestants) || session.contestants.length === 0) continue;
    const scoreAcc = new Map<string, number[]>();
    for (const js of session.scores ?? []) {
      if (typeof js.score !== "number" || !Number.isFinite(js.score)) continue;
      const arr = scoreAcc.get(js.contestantId) ?? [];
      arr.push(js.score);
      scoreAcc.set(js.contestantId, arr);
    }
    const domain = classifyLeaderboardDomain(null, session.prompt, session.mediaKind);
    const contenders: NormalizedMatchContender[] = session.contestants.map((c) => {
      const rState = session.runs?.[c.id];
      const scores = scoreAcc.get(c.id);
      const avgScore =
        scores && scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
      const durMs =
        rState && typeof rState.durationMs === "number" && Number.isFinite(rState.durationMs) && rState.durationMs > 0
          ? rState.durationMs
          : rState && typeof rState.startedAt === "number" && typeof rState.completedAt === "number"
            ? Math.max(0, rState.completedAt - rState.startedAt)
            : 0;
      return {
        engine: c.engine,
        model: c.model,
        name: formatModelDisplayName(c.model) || c.model,
        score: avgScore,
        ok: rState ? rState.status === "done" : avgScore !== null,
        latencyMs: durMs,
      };
    });
    if (contenders.some((c) => c.ok || c.score !== null)) {
      allMatches.push({
        createdAt: session.createdAt ?? 0,
        domain,
        contenders,
      });
    }
  }

  // Process chronologically (oldest first) for stable ELO progression
  allMatches.sort((a, b) => a.createdAt - b.createdAt);

  const applyMatchToDomain = (
    domain: ModelLabLeaderboardDomain,
    contenders: NormalizedMatchContender[],
  ) => {
    for (const c of contenders) {
      const bucket = getOrCreate(domain, c.engine, c.model, c.name);
      if (c.latencyMs > 0) {
        bucket.totalLatencyMs += c.latencyMs;
        bucket.latencySamples += 1;
      }
    }
    if (contenders.length < 2) return;
    const kFactor = 32 / Math.max(1, contenders.length - 1);
    for (let i = 0; i < contenders.length; i += 1) {
      for (let j = i + 1; j < contenders.length; j += 1) {
        const a = contenders[i]!;
        const b = contenders[j]!;
        if (`${a.engine}:${a.model}` === `${b.engine}:${b.model}`) continue;

        let scoreA: number | null = null;
        if (a.score !== null && b.score !== null) {
          const diff = a.score - b.score;
          scoreA = Math.abs(diff) <= 0.1 ? 0.5 : diff > 0 ? 1 : 0;
        } else if (a.ok !== b.ok) {
          scoreA = a.ok ? 1 : 0;
        } else if (a.ok && b.ok) {
          scoreA = 0.5;
        }
        if (scoreA === null) continue;

        const bucketA = getOrCreate(domain, a.engine, a.model, a.name);
        const bucketB = getOrCreate(domain, b.engine, b.model, b.name);
        const expectedA = 1 / (1 + 10 ** ((bucketB.elo - bucketA.elo) / 400));
        const expectedB = 1 - expectedA;
        const scoreB = 1 - scoreA;

        bucketA.elo += kFactor * (scoreA - expectedA);
        bucketB.elo += kFactor * (scoreB - expectedB);
        bucketA.matches += 1;
        bucketB.matches += 1;
        if (scoreA === 1) {
          bucketA.wins += 1;
          bucketB.losses += 1;
        } else if (scoreA === 0) {
          bucketA.losses += 1;
          bucketB.wins += 1;
        } else {
          bucketA.ties += 1;
          bucketB.ties += 1;
        }
      }
    }
  };

  for (const m of allMatches) {
    applyMatchToDomain("overall", m.contenders);
    applyMatchToDomain(m.domain, m.contenders);
  }

  // Seed connected catalog models with base ELO 1200 into overall if not already present
  const snapModels = store.getSnapshot().models ?? [];
  for (const m of snapModels) {
    if (!m.connected || !m.model) continue;
    const key = `${m.engine}:${m.model}`;
    if (!buckets.overall.has(key)) {
      const entry = getOrCreate("overall", m.engine, m.model, m.displayName || m.model);
      if (typeof m.avgDurationSec === "number" && m.avgDurationSec > 0) {
        entry.totalLatencyMs = Math.round(m.avgDurationSec * 1000);
        entry.latencySamples = 1;
      }
    }
  }

  const finalizeDomain = (domain: ModelLabLeaderboardDomain): ModelLabLeaderboardEntry[] =>
    Array.from(buckets[domain].values())
      .map((b) => {
        const winRate =
          b.matches > 0 ? Number(((b.wins + 0.5 * b.ties) / b.matches).toFixed(4)) : 0;
        const avgLatencyMs =
          b.latencySamples > 0 ? Math.round(b.totalLatencyMs / b.latencySamples) : 0;
        return {
          modelId: b.modelId,
          name: b.name,
          engine: b.engine,
          elo: Math.round(b.elo),
          wins: b.wins,
          losses: b.losses,
          ties: b.ties,
          winRate,
          avgLatencyMs,
          matches: b.matches,
        };
      })
      .sort((a, b) => {
        if (b.elo !== a.elo) return b.elo - a.elo;
        if (b.winRate !== a.winRate) return b.winRate - a.winRate;
        if (b.matches !== a.matches) return b.matches - a.matches;
        return a.avgLatencyMs - b.avgLatencyMs;
      });

  const overall = finalizeDomain("overall");
  const coding = finalizeDomain("coding");
  const design = finalizeDomain("design");
  const research = finalizeDomain("research");

  return {
    ok: true,
    updatedAt: Date.now(),
    totalRuns: allMatches.length,
    overall,
    coding,
    design,
    research,
    domains: { overall, coding, design, research },
  };
}

export interface AdoptModelLabRunInput {
  candidateId?: string;
  mode?: "doc" | "thread" | "both";
  threadId?: string | null;
  projectId?: string | null;
  title?: string;
}

export interface AdoptModelLabRunResult {
  ok: boolean;
  status: number;
  error?: string;
  runId?: string;
  candidateId?: string;
  model?: string;
  engine?: AiEngineId;
  docId?: string;
  messageId?: string;
}

export function adoptModelLabRunOutput(
  store: ThreePaceStore,
  runId: string,
  input: AdoptModelLabRunInput = {},
): AdoptModelLabRunResult {
  const cleanRunId = runId.trim();
  if (!cleanRunId) {
    return { ok: false, status: 400, error: "runId is required" };
  }

  let prompt = "";
  let winnerId = "";
  let winnerLabel = "";
  let winnerModel = "";
  let winnerEngine: AiEngineId = "codex";
  let winnerOutput = "";

  const classicRun = listModelLabRuns(store.dataDir).find((r) => r.id === cleanRunId);
  if (classicRun) {
    prompt = classicRun.prompt ?? "";
    const scoreMap = computeCandidateAverageScores(classicRun.judgeResults);
    let chosen: ModelLabArenaResultItem | undefined;
    if (input.candidateId?.trim()) {
      chosen = classicRun.results.find((r) => r.id === input.candidateId!.trim());
    }
    if (!chosen) {
      const okCandidates = classicRun.results.filter((r) => r.ok && r.output?.trim());
      if (okCandidates.length > 0) {
        chosen = [...okCandidates].sort((a, b) => {
          const sa = scoreMap.get(a.id) ?? -1;
          const sb = scoreMap.get(b.id) ?? -1;
          return sb - sa;
        })[0];
      } else {
        chosen = classicRun.results.find((r) => r.output?.trim()) ?? classicRun.results[0];
      }
    }
    if (!chosen || !chosen.output?.trim()) {
      return { ok: false, status: 400, error: "No adoptable model output found in this run" };
    }
    winnerId = chosen.id;
    winnerLabel = chosen.label || formatModelDisplayName(chosen.model) || chosen.model;
    winnerModel = chosen.model;
    winnerEngine = chosen.engine;
    winnerOutput = chosen.output.trim();
  } else {
    const arenaSession = getArenaV2Session(store.dataDir, cleanRunId);
    if (!arenaSession) {
      return { ok: false, status: 404, error: `Model Lab run not found: ${cleanRunId}` };
    }
    prompt = arenaSession.prompt ?? "";
    const scoreAcc = new Map<string, number[]>();
    for (const js of arenaSession.scores ?? []) {
      if (typeof js.score === "number" && Number.isFinite(js.score)) {
        const arr = scoreAcc.get(js.contestantId) ?? [];
        arr.push(js.score);
        scoreAcc.set(js.contestantId, arr);
      }
    }
    let chosenContestant = input.candidateId?.trim()
      ? arenaSession.contestants.find((c) => c.id === input.candidateId!.trim())
      : undefined;
    if (!chosenContestant) {
      const scored = arenaSession.contestants
        .filter((c) => Boolean(arenaSession.runs?.[c.id]?.outputText?.trim()))
        .sort((a, b) => {
          const sa = scoreAcc.get(a.id);
          const sb = scoreAcc.get(b.id);
          const avgA = sa && sa.length > 0 ? sa.reduce((x, y) => x + y, 0) / sa.length : -1;
          const avgB = sb && sb.length > 0 ? sb.reduce((x, y) => x + y, 0) / sb.length : -1;
          return avgB - avgA;
        });
      chosenContestant = scored[0];
    }
    const chosenRun = chosenContestant ? arenaSession.runs?.[chosenContestant.id] : undefined;
    if (!chosenContestant || !chosenRun?.outputText?.trim()) {
      return { ok: false, status: 400, error: "No adoptable contestant output found in this session" };
    }
    winnerId = chosenContestant.id;
    winnerLabel = formatModelDisplayName(chosenContestant.model) || chosenContestant.model;
    winnerModel = chosenContestant.model;
    winnerEngine = chosenContestant.engine;
    winnerOutput = chosenRun.outputText.trim();
  }

  const targetThreadId = typeof input.threadId === "string" && input.threadId.trim() ? input.threadId.trim() : null;
  const resolvedMode: "doc" | "thread" | "both" =
    input.mode === "doc" || input.mode === "thread" || input.mode === "both"
      ? input.mode
      : targetThreadId
        ? "thread"
        : "doc";

  if ((resolvedMode === "thread" || resolvedMode === "both") && !targetThreadId) {
    return { ok: false, status: 400, error: "threadId is required when adopting into a thread" };
  }

  const now = Date.now();
  const promptSnippet = prompt.replace(/\s+/g, " ").trim().slice(0, 48);
  const docTitle =
    (typeof input.title === "string" && input.title.trim()) ||
    `Model Lab 采纳 · ${winnerLabel}${promptSnippet ? ` — ${promptSnippet}` : ""}`;
  const targetProjectId =
    typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null;

  return store.mutate("model_lab_run_adopted", (snap, helpers): AdoptModelLabRunResult => {
    let docId: string | undefined;
    let messageId: string | undefined;

    if (resolvedMode === "thread" || resolvedMode === "both") {
      const thread = snap.threads.find((t) => t.id === targetThreadId);
      if (!thread) {
        return { ok: false, status: 404, error: `Thread not found: ${targetThreadId}` };
      }
      const msgText = `🏆 **Model Lab 优胜方案采纳**（${winnerLabel} / \`${winnerModel}\`）\n\n${winnerOutput}`;
      const msg: Message = {
        id: makeId("msg"),
        threadId: thread.id,
        role: "user",
        senderUserId: snap.me.id,
        senderName: snap.me.name,
        kind: "text",
        text: msgText,
        createdAt: now,
      };
      (snap.messagesByThread[thread.id] ??= []).push(msg);
      thread.hidden = false;
      thread.lastMessagePreview = msgText.slice(0, 120);
      thread.lastMessageAt = now;
      helpers.emitMessage(msg);
      messageId = msg.id;
    }

    if (resolvedMode === "doc" || resolvedMode === "both") {
      const docContent = [
        `# ${docTitle}`,
        "",
        `> 来源：Model Lab 盲评优胜采纳 · 模型：\`${winnerModel}\` (${winnerEngine})`,
        ...(prompt.trim() ? ["", `**原始任务**：${prompt.trim()}`] : []),
        "",
        "---",
        "",
        winnerOutput,
      ].join("\n");
      const doc: DocItem = {
        id: makeId("doc"),
        title: docTitle,
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerNodeId: snap.me.irohNodeId || null,
        parentId: null,
        projectId: targetProjectId,
        visibility: targetProjectId ? "shared" : "private",
        grants: [],
        content: docContent,
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      snap.docs.unshift(doc);
      docId = doc.id;
    }

    return {
      ok: true,
      status: 200,
      runId: cleanRunId,
      candidateId: winnerId,
      model: winnerModel,
      engine: winnerEngine,
      ...(docId ? { docId } : {}),
      ...(messageId ? { messageId } : {}),
    };
  });
}
