import fs from "node:fs";
import path from "node:path";
import {
  type AiEngineId,
  type Bot,
  type CoreWorkflowRhythm,
  type ScoreboardDomainId,
  compileSkillForModel,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { formatModelDisplayName, resolveAccountExecutionContext } from "./engines.ts";
import { runSinglePrompt } from "./runner.ts";
import type { StreamRunHandle } from "./stream-exec.ts";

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
  if (lower.includes("opus") || lower.includes("fable")) return [15, 75];
  if (lower.includes("sonnet")) return [3, 15];
  if (lower.includes("haiku")) return [0.8, 4];
  if (lower.includes("gpt-5") && lower.includes("mini")) return [0.4, 1.6];
  if (lower.includes("gpt-4.1-mini") || lower.includes("gpt-4o-mini") || lower.includes("luna")) return [0.4, 1.6];
  if (lower.includes("gpt-6") || lower.includes("gpt-5") || lower.includes("gpt-4.1") || lower.includes("o3") || lower.includes("o1") || lower.includes("codex")) {
    return [2.5, 10];
  }
  if (lower.includes("gemini") && (lower.includes("flash") || lower.includes("argon") || lower.includes("hydrogen"))) {
    return [0.15, 0.6];
  }
  if (lower.includes("gemini")) return [1.25, 10];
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
