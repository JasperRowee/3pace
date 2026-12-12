import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { type AiEngineId, type Bot, mapWorkflowEffortToNative } from "@3pace/shared";

export interface StreamRunHandle {
  controller: AbortController;
  child?: ChildProcess;
  pid?: number | null;
}

/**
 * Cleanly terminate a spawned CLI child and its entire process group (on POSIX),
 * sending SIGTERM first and escalating to SIGKILL after 1500ms if still alive.
 */
export function killChildProcessGroup(child: ChildProcess | undefined | null): void {
  if (!child) return;
  const pid = child.pid;
  const isPosix = process.platform !== "win32";
  try {
    if (isPosix && typeof pid === "number" && pid > 0) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // ignore already exited child
  }
  const forceKillTimer = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (isPosix && typeof pid === "number" && pid > 0) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      } else {
        child.kill("SIGKILL");
      }
    } catch {
      // ignore already exited child
    }
  }, 1_500);
  forceKillTimer.unref?.();
}

export interface CliToolEvent {
  name: string;
  /** "error" = the tool call finished but failed (e.g. Claude tool_result with is_error: true). */
  state?: "running" | "done" | "error";
  toolUseId?: string;
  input?: Record<string, unknown>;
  summary?: string;
  result?: unknown;
}

export interface LlmTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheHitRatio: number;
}

export const MAX_STREAM_EVENT_CHARS = 32_768;

function capEventText(text: string, maxChars = MAX_STREAM_EVENT_CHARS): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n…[truncated ${text.length - maxChars} chars]`;
}

export type CliStreamEvent =
  | { kind: "text"; text: string; isFullMessage?: boolean }
  | { kind: "thinking"; text: string }
  | { kind: "status"; statusText: string }
  | { kind: "session"; sessionId: string }
  | { kind: "tool_event"; tool: CliToolEvent }
  | { kind: "usage"; usage: LlmTokenUsage };

export type CliEffortLevel = NonNullable<Bot["effortLevel"]>;

export interface RunCliEngineOptions {
  model?: string;
  effortLevel?: CliEffortLevel | null;
  env?: Record<string, string>;
  cwd?: string;
  addDirs?: string[];
  autoApprove?: boolean;
  readOnly?: boolean;
  /** Dual-session role: "front" enforces hard read-only tool lockdown while keeping threepace_collab MCP callable. */
  sessionRole?: "worker" | "front";
  imagePaths?: string[];
  resumeSessionId?: string;
  claudeMcpConfigPath?: string;
  codexConfigOverrides?: string[];
  systemPrompt?: string;
  onStatus?: (statusText: string) => void;
  onThinking?: (thinkingText: string) => void;
  onToolEvent?: (tool: CliToolEvent) => void;
  onSessionId?: (sessionId: string) => void;
  onUsage?: (usage: LlmTokenUsage) => void;
  onActivity?: () => void;
  onSpawnPid?: (pid: number | null) => void;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const TASK_SYNC_TOOL_NAMES = new Set([
  "update_steps",
  "todowrite",
  "todo_write",
  "update_plan",
  "invoke_subagent",
  "spawn_subagent",
  "task",
  "agent",
  "taskcreate",
  "taskupdate",
  "tasklist",
  "spawn_agent",
  "wait_agent",
  "send_input",
  "todo_list",
  "collab_tool_call",
  "run_workflow",
  "swarm",
]);

function isTaskSyncToolName(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  const afterColon = lower.includes(":") ? lower.slice(lower.lastIndexOf(":") + 1) : lower;
  const normalized = afterColon.includes("__") ? afterColon.slice(afterColon.lastIndexOf("__") + 2) : afterColon;
  return TASK_SYNC_TOOL_NAMES.has(normalized.trim());
}

function extractToolUseId(rec: Record<string, unknown>, toolInfo?: Record<string, unknown>): string | undefined {
  const candidates = [
    rec.tool_use_id,
    rec.toolUseId,
    rec.tool_call_id,
    rec.call_id,
    rec.id,
    rec.step_id,
    toolInfo?.tool_use_id,
    toolInfo?.tool_call_id,
    toolInfo?.call_id,
    toolInfo?.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  if (typeof rec.step_index === "number" && Number.isFinite(rec.step_index)) {
    return `agy_step_${rec.step_index}`;
  }
  if (typeof toolInfo?.step_index === "number" && Number.isFinite(toolInfo.step_index)) {
    return `agy_step_${toolInfo.step_index}`;
  }
  return undefined;
}

function extractToolResultPayload(rec: Record<string, unknown>): unknown {
  const capIfString = (val: unknown): unknown =>
    typeof val === "string" ? capEventText(val) : val;
  if (rec.result !== undefined) return capIfString(rec.result);
  if (rec.output !== undefined) return capIfString(rec.output);
  if (rec.aggregated_output !== undefined) return capIfString(rec.aggregated_output);
  if (rec.tool_output !== undefined) return capIfString(rec.tool_output);
  if (rec.data !== undefined) return capIfString(rec.data);
  if (typeof rec.content === "string") return capEventText(rec.content);
  if (Array.isArray(rec.content)) {
    const texts: string[] = [];
    for (const block of rec.content) {
      if (typeof block === "string") {
        texts.push(block);
      } else if (block && typeof block === "object" && typeof (block as Record<string, unknown>).text === "string") {
        texts.push((block as Record<string, unknown>).text as string);
      }
    }
    if (texts.length > 0) return capEventText(texts.join("\n"));
    return rec.content;
  }
  if (rec.content && typeof rec.content === "object") return rec.content;
  return undefined;
}

function extractToolResultEvent(rec: Record<string, unknown>): CliToolEvent | null {
  const toolUseId = extractToolUseId(rec);
  if (!toolUseId) return null;
  const rawName = rec.name ?? rec.tool_name ?? rec.tool;
  const name = typeof rawName === "string" && rawName.trim() ? rawName.trim() : "tool_result";
  const rawResult = extractToolResultPayload(rec);
  const rawSummary =
    typeof rec.summary === "string" && rec.summary.trim()
      ? capEventText(rec.summary.trim())
      : typeof rec.content === "string" && rec.content.trim()
        ? capEventText(rec.content.trim())
        : typeof rawResult === "string" && rawResult.trim()
          ? capEventText(rawResult.trim())
          : undefined;
  const statusRaw = typeof rec.status === "string" ? rec.status.trim().toLowerCase() : "";
  const isError =
    rec.is_error === true ||
    rec.isError === true ||
    statusRaw === "error" ||
    statusRaw === "failed" ||
    statusRaw === "failure";
  return {
    name,
    state: isError ? "error" : "done",
    toolUseId,
    ...(rawSummary ? { summary: rawSummary } : {}),
    ...(rawResult !== undefined ? { result: rawResult } : {}),
  };
}

function extractReasoningText(rec: Record<string, unknown>): string | null {
  for (const key of ["thinking", "thought", "thinking_delta", "thought_delta", "reasoning", "reasoning_content", "text"] as const) {
    const val = rec[key];
    if (typeof val === "string" && val.length > 0) {
      return capEventText(val);
    }
  }
  if (typeof rec.summary === "string" && rec.summary.length > 0) {
    return capEventText(rec.summary);
  }
  if (Array.isArray(rec.summary)) {
    const parts: string[] = [];
    for (const part of rec.summary) {
      if (typeof part === "string" && part) parts.push(part);
      else if (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string") {
        parts.push((part as Record<string, unknown>).text as string);
      }
    }
    if (parts.length > 0) return capEventText(parts.join("\n"));
  }
  return null;
}

function extractToolEventFromRecord(
  rec: Record<string, unknown>,
  fallbackState?: "running" | "done",
): CliToolEvent | null {
  const fnRec = asRecord(rec.function);
  const toolInfo = asRecord(rec.tool_info);
  const rawName =
    rec.name ??
    rec.tool_name ??
    rec.tool ??
    fnRec?.name ??
    toolInfo?.name ??
    (rec.type === "todo_list" || rec.type === "collab_tool_call" ? rec.type : undefined);
  if (typeof rawName !== "string" || !rawName.trim()) return null;
  if (!isTaskSyncToolName(rawName)) return null;
  const input =
    asRecord(rec.input) ??
    asRecord(rec.tool_input) ??
    asRecord(rec.arguments) ??
    asRecord(rec.args) ??
    asRecord(rec.params) ??
    asRecord(rec.parameters) ??
    asRecord(fnRec?.arguments) ??
    asRecord(toolInfo?.input) ??
    asRecord(toolInfo?.parameters) ??
    asRecord(toolInfo?.arguments) ??
    asRecord(toolInfo?.args) ??
    asRecord(toolInfo?.params) ??
    (rec.type === "todo_list" && Array.isArray(rec.items) ? rec : undefined);
  const rawState = String(rec.state ?? rec.status ?? "").trim().toUpperCase();
  const state: "running" | "done" =
    rawState === "DONE" || rawState === "COMPLETED" || rawState === "SUCCESS" || rawState === "FINISHED"
      ? "done"
      : fallbackState ?? "running";
  const summary = typeof rec.summary === "string" && rec.summary.trim() ? capEventText(rec.summary.trim()) : undefined;
  const result = extractToolResultPayload(rec);
  const toolUseId = extractToolUseId(rec, toolInfo);
  return {
    name: rawName.trim(),
    state,
    ...(toolUseId ? { toolUseId } : {}),
    ...(input ? { input } : {}),
    ...(summary ? { summary } : {}),
    ...(result !== undefined ? { result } : {}),
  };
}

function extractToolTarget(input?: Record<string, unknown>): string | null {
  if (!input) return null;
  const pickStr = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = input[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };
  const filePath = pickStr("file_path", "filePath", "path", "TargetFile", "AbsolutePath", "DirectoryPath", "SearchPath", "directory", "dir");
  if (filePath) {
    const clean = filePath.replace(/\/+$/, "");
    const seg = clean.split(/[\\/]/).filter(Boolean).pop() ?? clean;
    return capEventText(seg, MAX_STREAM_EVENT_CHARS);
  }
  const cmd = pickStr("command", "CommandLine", "cmd");
  if (cmd) {
    return capEventText(cmd.replace(/\s+/g, " "), MAX_STREAM_EVENT_CHARS);
  }
  const url = pickStr("url", "Url");
  if (url) {
    try {
      const parsed = new URL(url);
      const compact = `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
      return capEventText(compact, MAX_STREAM_EVENT_CHARS);
    } catch {
      return capEventText(url, MAX_STREAM_EVENT_CHARS);
    }
  }
  const query = pickStr("query", "Query", "pattern", "Pattern", "appId", "miniAppId", "appName", "name", "title", "Role", "role");
  if (query) {
    return capEventText(query.replace(/\s+/g, " "), MAX_STREAM_EVENT_CHARS);
  }
  return null;
}

function formatToolStatus(name: unknown, input?: Record<string, unknown>, fallback = "正在调用工具…"): string {
  if (typeof name === "string" && name.trim()) {
    const cleanName = name.trim();
    const target = extractToolTarget(input);
    return target ? `正在调用工具: ${cleanName} · ${target}` : `正在调用工具: ${cleanName}`;
  }
  return fallback;
}

function normalizeWsForDedupe(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Finds the index in `raw` right after the prefix whose whitespace-normalized form equals `normPrefix`.
 * Returns -1 if `raw` does not start with `normPrefix` after whitespace normalization.
 */
function findNormalizedPrefixEndIndex(raw: string, normPrefix: string): number {
  if (!normPrefix) return 0;
  let normIdx = 0;
  let i = 0;
  const n = raw.length;
  // Skip leading whitespace
  while (i < n && /\s/.test(raw[i]!)) i += 1;
  while (i < n && normIdx < normPrefix.length) {
    if (/\s/.test(raw[i]!)) {
      if (normPrefix[normIdx] !== " ") return -1;
      normIdx += 1;
      while (i < n && /\s/.test(raw[i]!)) i += 1;
    } else {
      if (raw[i] !== normPrefix[normIdx]) return -1;
      normIdx += 1;
      i += 1;
    }
  }
  return normIdx === normPrefix.length ? i : -1;
}

function collapseExactDoubledHalves(raw: string, minHalfLen = 60): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < minHalfLen * 2) return null;

  const mid = Math.floor(trimmed.length / 2);
  for (let offset = -4; offset <= 4; offset += 1) {
    const splitIdx = mid + offset;
    if (splitIdx < minHalfLen || splitIdx > trimmed.length - minHalfLen) continue;
    const left = trimmed.slice(0, splitIdx).trim();
    const right = trimmed.slice(splitIdx).trim();
    if (left.length >= minHalfLen && left === right) {
      return left;
    }
  }

  const norm = normalizeWsForDedupe(trimmed);
  if (norm.length >= minHalfLen * 2) {
    const normMid = Math.floor(norm.length / 2);
    for (let offset = -4; offset <= 4; offset += 1) {
      const splitIdx = normMid + offset;
      if (splitIdx < minHalfLen || splitIdx > norm.length - minHalfLen) continue;
      const normLeft = norm.slice(0, splitIdx).trim();
      const normRight = norm.slice(splitIdx).trim();
      if (normLeft.length >= minHalfLen && normLeft === normRight) {
        const cutIdx = findNormalizedPrefixEndIndex(trimmed, normLeft);
        if (cutIdx > 0 && cutIdx < trimmed.length) {
          return trimmed.slice(0, cutIdx).trim();
        }
        return normLeft;
      }
    }
  }

  return null;
}

/**
 * Safety deduplicator for bot replies where a CLI stream (e.g. Gemini / agy) concatenated
 * the exact same response twice (`A + A` or `shortPreamble + A + A`, with `A.length >= 60`).
 */
export function deduplicateRepeatedBotReply(text: string): string {
  if (!text || typeof text !== "string") return text;

  const direct = collapseExactDoubledHalves(text, 60);
  if (direct) return direct;

  // Check after a short 1-line (or up to 2-line) preamble, e.g. "同步包精简重打中...\n" + body + "\n" + body
  const maxPreambleScan = Math.min(text.length, 300);
  let searchFrom = 0;
  for (let lineCount = 0; lineCount < 3; lineCount += 1) {
    const nlIdx = text.indexOf("\n", searchFrom);
    if (nlIdx < 0 || nlIdx >= maxPreambleScan) break;
    const preambleRaw = text.slice(0, nlIdx + 1);
    const rest = text.slice(nlIdx + 1);
    const collapsed = collapseExactDoubledHalves(rest, 60);
    if (collapsed) {
      const leadingNewlines = rest.match(/^[\r\n]*/)?.[0] ?? "";
      return `${preambleRaw}${leadingNewlines}${collapsed}`;
    }
    searchFrom = nlIdx + 1;
  }

  return text;
}

export function dedupeRepeatedFinalText(raw: string): string {
  const dedupedLong = deduplicateRepeatedBotReply(raw);
  if (dedupedLong !== raw) return dedupedLong;

  const trimmed = raw.trim();
  if (trimmed.length < 8) return raw;
  const mid = Math.floor(trimmed.length / 2);
  for (let offset = -2; offset <= 2; offset += 1) {
    const splitIdx = mid + offset;
    if (splitIdx <= 3 || splitIdx >= trimmed.length - 3) continue;
    const left = trimmed.slice(0, splitIdx).trim();
    const right = trimmed.slice(splitIdx).trim();
    if (!left || left !== right) continue;
    const boundary = trimmed.slice(Math.max(0, splitIdx - 1), Math.min(trimmed.length, splitIdx + 1));
    if (left.length >= 10 || (left.length >= 4 && /[\r\n]/.test(boundary))) {
      return left;
    }
  }
  // Whitespace-normalized half check: catches near-identical double replies that differ only by
  // blank lines, newlines, or spacing (e.g. text_delta followed by result.response).
  const norm = normalizeWsForDedupe(trimmed);
  if (norm.length >= 20) {
    const normMid = Math.floor(norm.length / 2);
    for (let offset = -2; offset <= 2; offset += 1) {
      const splitIdx = normMid + offset;
      if (splitIdx <= 9 || splitIdx >= norm.length - 9) continue;
      const normLeft = norm.slice(0, splitIdx).trim();
      const normRight = norm.slice(splitIdx).trim();
      if (!normLeft || normLeft.length < 10 || normLeft !== normRight) continue;
      const cutIdx = findNormalizedPrefixEndIndex(trimmed, normLeft);
      if (cutIdx > 0 && cutIdx < trimmed.length) {
        return trimmed.slice(0, cutIdx).trim();
      }
      return normLeft;
    }
  }
  // Anchor-based near-identical doubled reply check: catches long replies doubled when 1-2 chars
  // differed between streamed deltas and final result (e.g. replacement char U+FFFD or punctuation).
  if (trimmed.length >= 160) {
    const anchorHead = trimmed.slice(0, 48).trim();
    const anchorTail = trimmed.slice(-48).trim();
    if (anchorHead.length >= 24 && anchorTail.length >= 24) {
      const secondStart = trimmed.indexOf(anchorHead, Math.floor(trimmed.length * 0.35));
      if (secondStart > 0 && secondStart <= Math.ceil(trimmed.length * 0.65)) {
        const firstHalf = trimmed.slice(0, secondStart).trim();
        const secondHalf = trimmed.slice(secondStart).trim();
        const lenRatio = firstHalf.length / Math.max(1, secondHalf.length);
        if (
          lenRatio >= 0.9 &&
          lenRatio <= 1.12 &&
          firstHalf.endsWith(anchorTail) &&
          secondHalf.endsWith(anchorTail)
        ) {
          const firstHasCorrupt = firstHalf.includes("\uFFFD");
          const secondHasCorrupt = secondHalf.includes("\uFFFD");
          if (firstHasCorrupt && !secondHasCorrupt) return secondHalf;
          return firstHalf;
        }
      }
    }
  }
  return raw;
}

export function mergeStreamTextChunk(
  accumulated: string,
  incoming: string,
  engine?: string,
  isFullMessage?: boolean,
): { next: string; delta: string } {
  if (!incoming) return { next: accumulated, delta: "" };
  if (!accumulated) return { next: incoming, delta: incoming };
  if (accumulated.endsWith(incoming)) {
    return { next: accumulated, delta: "" };
  }
  const trimmedAcc = accumulated.trim();
  const trimmedInc = incoming.trim();
  if (trimmedAcc && trimmedInc) {
    if (trimmedAcc === trimmedInc || trimmedAcc.endsWith(trimmedInc)) {
      return { next: accumulated, delta: "" };
    }
    if ((isFullMessage || trimmedInc.length >= 60) && trimmedAcc.includes(trimmedInc)) {
      return { next: accumulated, delta: "" };
    }
    // If final result is a superset of streamed deltas, replace cleanly and emit only the missing tail.
    if (trimmedInc.startsWith(trimmedAcc) && trimmedInc.length > trimmedAcc.length) {
      const idx = incoming.indexOf(trimmedAcc);
      const tail = idx >= 0 ? incoming.slice(idx + trimmedAcc.length) : incoming.slice(trimmedAcc.length);
      return { next: incoming, delta: tail };
    }
    // Whitespace-normalized dedupe: catches final result.response duplicating streamed text_delta
    // with minor whitespace / blank-line differences.
    const normAcc = normalizeWsForDedupe(trimmedAcc);
    const normInc = normalizeWsForDedupe(trimmedInc);
    if (normAcc && normInc) {
      if (normAcc === normInc || normAcc.endsWith(normInc)) {
        return { next: accumulated, delta: "" };
      }
      if ((isFullMessage || normInc.length >= 60) && normAcc.includes(normInc)) {
        return { next: accumulated, delta: "" };
      }
      if (normInc.length >= 40 && normInc.length >= normAcc.length * 0.5 && normAcc.includes(normInc)) {
        return { next: accumulated, delta: "" };
      }
      if (normInc.startsWith(normAcc) && normInc.length > normAcc.length) {
        const cutIdx = findNormalizedPrefixEndIndex(incoming, normAcc);
        const tail = cutIdx >= 0 ? incoming.slice(cutIdx) : "";
        return { next: incoming, delta: tail };
      }
      // Near-identical full-message replacement (e.g. final result.response after streamed deltas
      // where 1-2 chars differed due to stream chunking or punctuation normalization).
      if (isFullMessage && normAcc.length >= 80 && normInc.length >= 80) {
        const lenRatio = normInc.length / Math.max(1, normAcc.length);
        const headLen = Math.min(36, Math.floor(Math.min(normAcc.length, normInc.length) / 3));
        if (
          lenRatio >= 0.88 &&
          lenRatio <= 1.15 &&
          normAcc.slice(0, headLen) === normInc.slice(0, headLen) &&
          normAcc.slice(-headLen) === normInc.slice(-headLen)
        ) {
          const preferIncoming = accumulated.includes("\uFFFD") && !incoming.includes("\uFFFD");
          return { next: preferIncoming ? incoming : accumulated, delta: "" };
        }
      }
    }
  }
  const chunk =
    engine === "codex" && accumulated.length > 0 && !accumulated.endsWith("\n") && !incoming.startsWith("\n")
      ? `\n\n${incoming}`
      : incoming;
  return { next: accumulated + chunk, delta: chunk };
}

function formatCommandStatus(command: unknown): string {
  if (typeof command === "string" && command.trim()) {
    const compact = command.trim().replace(/\s+/g, " ");
    return `正在执行命令: ${capEventText(compact, MAX_STREAM_EVENT_CHARS)}`;
  }
  return "正在执行命令…";
}

function toNonNegInt(val: unknown): number {
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
}

export function extractTokenUsageFromRecord(rec: Record<string, unknown>): LlmTokenUsage | null {
  const evtRec = asRecord(rec.event);
  const msgRec = asRecord(rec.message);
  const resRec = asRecord(rec.result);
  const stepRec = asRecord(rec.step_update);
  const respRec = asRecord(rec.response);
  const evtMsgRec = asRecord(evtRec?.message);
  const candidates: Array<Record<string, unknown> | undefined> = [
    asRecord(rec.usage),
    asRecord(rec.usageMetadata),
    asRecord(rec.usage_metadata),
    asRecord(msgRec?.usage),
    asRecord(msgRec?.usageMetadata),
    asRecord(msgRec?.usage_metadata),
    asRecord(resRec?.usage),
    asRecord(resRec?.usageMetadata),
    asRecord(resRec?.usage_metadata),
    asRecord(stepRec?.usage),
    asRecord(stepRec?.usageMetadata),
    asRecord(stepRec?.usage_metadata),
    asRecord(respRec?.usage),
    asRecord(respRec?.usageMetadata),
    asRecord(respRec?.usage_metadata),
    asRecord(evtRec?.usage),
    asRecord(evtRec?.usageMetadata),
    asRecord(evtRec?.usage_metadata),
    asRecord(evtMsgRec?.usage),
    asRecord(evtMsgRec?.usageMetadata),
    asRecord(evtMsgRec?.usage_metadata),
    rec,
  ];
  for (const src of candidates) {
    if (!src) continue;
    const promptDetails =
      asRecord(src.prompt_tokens_details) ??
      asRecord(src.input_tokens_details) ??
      asRecord(src.usageMetadata) ??
      asRecord(src.usage_metadata);
    const hasInclusivePromptTokens =
      typeof src.prompt_tokens === "number" ||
      typeof src.promptTokens === "number" ||
      typeof src.promptTokenCount === "number" ||
      typeof src.prompt_token_count === "number" ||
      Boolean(asRecord(src.input_tokens_details)) ||
      typeof src.cached_input_tokens === "number";
    const inputTokens = toNonNegInt(
      src.input_tokens ??
        src.prompt_tokens ??
        src.inputTokens ??
        src.promptTokens ??
        src.promptTokenCount ??
        src.prompt_token_count,
    );
    const outputTokens = toNonNegInt(
      src.output_tokens ??
        src.completion_tokens ??
        src.outputTokens ??
        src.completionTokens ??
        src.candidatesTokenCount ??
        src.candidates_token_count,
    );
    const cacheReadTokens = toNonNegInt(
      src.cache_read_input_tokens ??
        src.cached_tokens ??
        src.cached_input_tokens ??
        src.cachedContentTokenCount ??
        src.cached_content_token_count ??
        src.cacheReadTokens ??
        src.cacheReadInputTokens ??
        promptDetails?.cached_tokens ??
        promptDetails?.cached_input_tokens ??
        promptDetails?.cache_read_input_tokens ??
        promptDetails?.cachedContentTokenCount ??
        promptDetails?.cached_content_token_count ??
        promptDetails?.cacheReadTokens ??
        promptDetails?.cacheReadInputTokens,
    );
    const cacheCreationTokens = toNonNegInt(
      src.cache_creation_input_tokens ??
        src.cacheCreationTokens ??
        src.cacheCreationInputTokens,
    );
    if (inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens === 0) continue;
    const totalPrompt = hasInclusivePromptTokens
      ? Math.max(inputTokens, cacheReadTokens + cacheCreationTokens)
      : inputTokens + cacheReadTokens + cacheCreationTokens;
    const cacheHitRatio =
      totalPrompt > 0
        ? Math.min(1, Math.max(0, Number((cacheReadTokens / totalPrompt).toFixed(4))))
        : 0;
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      cacheHitRatio,
    };
  }
  return null;
}

function extractSessionId(evt: Record<string, unknown>): string | null {
  const candidates = [
    evt.session_id,
    evt.sessionId,
    evt.thread_id,
    evt.threadId,
    evt.conversation_id,
    evt.conversationId,
    asRecord(evt.thread)?.id,
    asRecord(evt.session)?.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function formatStepStatus(step: unknown): string {
  if (typeof step === "string" && step.trim()) {
    return `正在执行：${capEventText(step.trim().replace(/\s+/g, " "), MAX_STREAM_EVENT_CHARS)}`;
  }
  const rec = asRecord(step);
  const label = rec?.title ?? rec?.name ?? rec?.label ?? rec?.step;
  if (typeof label === "string" && label.trim()) {
    return `正在执行：${capEventText(label.trim().replace(/\s+/g, " "), MAX_STREAM_EVENT_CHARS)}`;
  }
  return "正在执行步骤…";
}

function formatGenericStatus(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "ok" || lower === "done" || lower === "completed" || lower === "success" || lower === "idle") {
    return null;
  }
  if (lower === "thinking" || lower === "thought" || lower === "reasoning") {
    return "正在思考…";
  }
  if (lower === "in_progress" || lower === "running" || lower === "working" || lower === "processing") {
    return "正在处理…";
  }
  return capEventText(trimmed, MAX_STREAM_EVENT_CHARS);
}

function extractBlockStatus(block: Record<string, unknown>): string | null {
  const type = typeof block.type === "string" ? block.type : "";
  if (type === "thinking" || type === "reasoning" || type === "thought") return "正在思考…";
  if (type === "tool_use" || type === "tool_call" || type === "function_call") {
    const fnRec = asRecord(block.function);
    const input =
      asRecord(block.input) ??
      asRecord(block.tool_input) ??
      asRecord(block.arguments) ??
      asRecord(block.args) ??
      asRecord(fnRec?.arguments);
    return formatToolStatus(
      block.name ?? block.tool_name ?? block.tool ?? fnRec?.name,
      input,
    );
  }
  if (type === "mcp_tool_call") {
    const input = asRecord(block.arguments) ?? asRecord(block.input) ?? asRecord(block.params);
    return formatToolStatus(block.tool ?? block.name ?? block.server, input);
  }
  if (type === "command_execution") {
    return formatCommandStatus(block.command);
  }
  if (type === "file_change") {
    return "正在修改文件…";
  }
  if (type === "web_search") {
    return "正在搜索网页…";
  }
  if (type === "step_start") {
    return formatStepStatus(block.title ?? block.name ?? block.step ?? block);
  }
  if (type === "status") {
    return formatGenericStatus(block.status ?? block.message ?? block.text ?? block.detail ?? block.label) ?? "正在处理…";
  }
  return null;
}

export function parseCliEvent(engine: AiEngineId, line: string): CliStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  if (engine === "gemini") return [{ kind: "text", text: line }];

  const events: CliStreamEvent[] = [];
  const pushStatus = (statusText: string | null) => {
    if (statusText) events.push({ kind: "status", statusText });
  };
  const pushText = (text: string, isFullMessage = false) => {
    if (text) events.push({ kind: "text", text, ...(isFullMessage ? { isFullMessage: true } : {}) });
  };
  const pushThinking = (text: string | null | undefined) => {
    if (typeof text === "string" && text.length > 0) {
      events.push({ kind: "thinking", text: capEventText(text) });
    }
  };

  try {
    const evt = JSON.parse(trimmed) as Record<string, unknown>;
    const sessionId = extractSessionId(evt);
    if (sessionId) {
      events.push({ kind: "session", sessionId });
    }
    const usage = extractTokenUsageFromRecord(evt);
    if (usage) {
      events.push({ kind: "usage", usage });
    }

    if (engine === "claude") {
      const isNestedSubagent = Boolean(evt.parent_tool_use_id);
      const isTaskListOverwritingTool = (name: string): boolean => {
        const lower = name.trim().toLowerCase();
        const afterColon = lower.includes(":") ? lower.slice(lower.lastIndexOf(":") + 1) : lower;
        const norm = afterColon.includes("__") ? afterColon.slice(afterColon.lastIndexOf("__") + 2) : afterColon;
        return (
          norm === "todowrite" ||
          norm === "todo_write" ||
          norm === "taskcreate" ||
          norm === "taskupdate" ||
          norm === "tasklist" ||
          norm === "update_steps" ||
          norm === "update_plan" ||
          norm === "todo_list"
        );
      };
      if (evt.type === "stream_event") {
        const inner = asRecord(evt.event);
        if (inner?.type === "content_block_start") {
          const cb = asRecord(inner.content_block);
          if (cb) {
            pushStatus(extractBlockStatus(cb));
            if (cb.type === "tool_use" || cb.type === "tool_call" || cb.type === "function_call") {
              const te = extractToolEventFromRecord(cb, "running");
              if (te && !(isNestedSubagent && isTaskListOverwritingTool(te.name))) {
                events.push({ kind: "tool_event", tool: te });
              }
            }
          }
        } else {
          const delta = asRecord(inner?.delta);
          if (delta?.type === "thinking_delta" || typeof delta?.thinking === "string") {
            pushThinking(typeof delta?.thinking === "string" ? delta.thinking : null);
            pushStatus("正在思考…");
          } else if (typeof delta?.text === "string") {
            pushText(delta.text);
          }
        }
        return events;
      }
      if (evt.type === "content_block_start") {
        const cb = asRecord(evt.content_block);
        if (cb) {
          pushStatus(extractBlockStatus(cb));
          if (cb.type === "thinking") {
            pushThinking(extractReasoningText(cb));
          }
          if (cb.type === "tool_use" || cb.type === "tool_call" || cb.type === "function_call") {
            const te = extractToolEventFromRecord(cb, "running");
            if (te && !(isNestedSubagent && isTaskListOverwritingTool(te.name))) {
              events.push({ kind: "tool_event", tool: te });
            }
          }
        }
        return events;
      }
      if (evt.type === "content_block_delta") {
        const delta = asRecord(evt.delta);
        if (delta?.type === "thinking_delta" || typeof delta?.thinking === "string") {
          pushThinking(typeof delta?.thinking === "string" ? delta.thinking : null);
          pushStatus("正在思考…");
        } else if (typeof delta?.text === "string") {
          pushText(delta.text);
        }
        return events;
      }
      if (evt.type === "assistant") {
        const content = asRecord(evt.message)?.content;
        if (Array.isArray(content)) {
          let pushedStatus = false;
          for (const part of content) {
            const block = asRecord(part);
            if (block) {
              if (block.type === "thinking") {
                pushThinking(extractReasoningText(block));
              }
              if (block.type === "tool_use" || block.type === "tool_call" || block.type === "function_call") {
                const te = extractToolEventFromRecord(block, "running");
                if (te && !(isNestedSubagent && isTaskListOverwritingTool(te.name))) {
                  events.push({ kind: "tool_event", tool: te });
                }
              }
              if (!pushedStatus) {
                const status = extractBlockStatus(block);
                if (status) {
                  pushStatus(status);
                  pushedStatus = true;
                }
              }
            }
          }
        }
        return events;
      }
      if (evt.type === "user") {
        const content = asRecord(evt.message)?.content;
        if (Array.isArray(content)) {
          for (const part of content) {
            const block = asRecord(part);
            if (block?.type === "tool_result") {
              const tr = extractToolResultEvent(block);
              if (tr) events.push({ kind: "tool_event", tool: tr });
            }
          }
        }
        return events;
      }
      if (evt.type === "tool_result") {
        const tr = extractToolResultEvent(evt);
        if (tr) events.push({ kind: "tool_event", tool: tr });
        return events;
      }
      if (evt.type === "result" && typeof evt.result === "string") {
        pushText(evt.result, true);
        return events;
      }
      pushStatus(extractBlockStatus(evt));
      return events;
    }

    if (engine === "codex") {
      if (evt.type === "turn.started") {
        pushStatus("正在思考…");
        return events;
      }
      const item = asRecord(evt.item);
      if (item) {
        if (typeof item.text === "string" && (item.type === "agent_message" || item.type === "message")) {
          pushText(item.text);
          return events;
        }
        if (item.type === "reasoning") {
          pushThinking(extractReasoningText(item));
          pushStatus("正在思考…");
          return events;
        }
        const doneFallback = evt.type === "item.completed" ? "done" : "running";
        const itemStatusStr = typeof item.status === "string" ? item.status.trim().toLowerCase() : "";
        const itemState: "running" | "done" | "error" =
          itemStatusStr === "failed" || itemStatusStr === "error" || (typeof item.exit_code === "number" && item.exit_code !== 0)
            ? "error"
            : itemStatusStr === "completed" || itemStatusStr === "done" || itemStatusStr === "success"
              ? "done"
              : doneFallback;
        if (item.type === "command_execution") {
          const cmd = typeof item.command === "string" ? capEventText(item.command) : undefined;
          const out = extractToolResultPayload(item);
          const toolUseId = extractToolUseId(item);
          events.push({
            kind: "tool_event",
            tool: {
              name: "command_execution",
              state: itemState,
              ...(toolUseId ? { toolUseId } : {}),
              ...(cmd ? { input: { command: cmd }, summary: cmd } : {}),
              ...(out !== undefined ? { result: out } : {}),
            },
          });
          pushStatus(formatCommandStatus(item.command));
          return events;
        }
        if (item.type === "file_change") {
          const toolUseId = extractToolUseId(item);
          const changes = item.changes ?? item.files ?? item.path;
          const out = extractToolResultPayload(item);
          events.push({
            kind: "tool_event",
            tool: {
              name: "file_change",
              state: itemState,
              ...(toolUseId ? { toolUseId } : {}),
              ...(changes !== undefined ? { input: { changes } } : {}),
              ...(out !== undefined ? { result: out } : {}),
            },
          });
          pushStatus("正在修改文件…");
          return events;
        }
        if (item.type === "mcp_tool_call") {
          const te = extractToolEventFromRecord(item, doneFallback);
          if (te) {
            events.push({ kind: "tool_event", tool: { ...te, state: itemState } });
          } else {
            const rawToolName = item.tool ?? item.name ?? item.server;
            const mcpName = typeof rawToolName === "string" && rawToolName.trim() ? rawToolName.trim() : "mcp_tool_call";
            const input = asRecord(item.arguments) ?? asRecord(item.input) ?? asRecord(item.params);
            const out = extractToolResultPayload(item);
            const toolUseId = extractToolUseId(item);
            events.push({
              kind: "tool_event",
              tool: {
                name: mcpName,
                state: itemState,
                ...(toolUseId ? { toolUseId } : {}),
                ...(input ? { input } : {}),
                ...(out !== undefined ? { result: out } : {}),
              },
            });
          }
          const itemStatus = extractBlockStatus(item);
          if (itemStatus) pushStatus(itemStatus);
          return events;
        }
        const itemStatus = extractBlockStatus(item);
        if (
          item.type === "tool_call" ||
          item.type === "function_call" ||
          item.type === "tool_use" ||
          item.type === "collab_tool_call" ||
          item.type === "todo_list"
        ) {
          const te = extractToolEventFromRecord(item, doneFallback);
          if (te) events.push({ kind: "tool_event", tool: te });
        }
        if (itemStatus) {
          pushStatus(itemStatus);
          return events;
        }
      }
      const topStatus = extractBlockStatus(evt);
      if (topStatus) {
        pushStatus(topStatus);
        return events;
      }
      if (typeof evt.delta === "string") {
        pushText(evt.delta);
        return events;
      }
      if (typeof evt.text === "string") {
        pushText(evt.text);
        return events;
      }
      return events;
    }

    if (engine === "grok") {
      if (typeof evt.delta === "string") {
        pushText(evt.delta);
        return events;
      }
      if (typeof evt.text === "string") {
        pushText(evt.text);
        return events;
      }
      if (typeof evt.result === "string") {
        pushText(evt.result, true);
        return events;
      }
      if (typeof evt.content === "string") {
        pushText(evt.content);
        return events;
      }
      const topStatus = extractBlockStatus(evt);
      if (topStatus) {
        pushStatus(topStatus);
        return events;
      }
      return events;
    }

    if (engine === "antigravity-acp" || engine === "antigravity") {
      // Native agy CLI stream-json schema:
      // {"event":"init","conversation_id":"...","init":{...}}
      // {"event":"step_update","step_update":{"conversation_id":"...","state":"ACTIVE"|"DONE","step_type":"tool"|"agent_response"|"thinking","tool_name":"...","text_delta":"...","thinking_delta":"..."}}
      // {"event":"result","result":{"conversation_id":"...","status":"SUCCESS","response":"..."}}
      if (evt.event === "init") {
        const initRec = asRecord(evt.init);
        const initSid = extractSessionId(initRec ?? {});
        if (initSid && !sessionId) {
          events.push({ kind: "session", sessionId: initSid });
        }
        pushStatus("正在思考…");
        return events;
      }
      if (evt.event === "step_update") {
        const su = asRecord(evt.step_update);
        if (!su) return events;
        const suSid = extractSessionId(su);
        if (suSid && !sessionId) {
          events.push({ kind: "session", sessionId: suSid });
        }
        const stepType = typeof su.step_type === "string" ? su.step_type : "";
        const state = typeof su.state === "string" ? su.state.toUpperCase() : "";
        if (stepType === "tool" || typeof su.tool_name === "string") {
          const toolInfo = asRecord(su.tool_info);
          const input =
            asRecord(su.input) ??
            asRecord(su.tool_input) ??
            asRecord(su.arguments) ??
            asRecord(su.parameters) ??
            asRecord(toolInfo?.input) ??
            asRecord(toolInfo?.parameters) ??
            asRecord(toolInfo?.arguments) ??
            asRecord(toolInfo?.args);
          const rawToolName = su.tool_name ?? toolInfo?.name;
          if (
            (rawToolName === "update_focus" || String(rawToolName ?? "").endsWith(":update_focus")) &&
            typeof input?.focus === "string" &&
            input.focus.trim()
          ) {
            pushStatus(input.focus.trim());
          } else {
            pushStatus(formatToolStatus(rawToolName, input));
          }
          const te = extractToolEventFromRecord(su, state === "DONE" || state === "COMPLETED" ? "done" : "running");
          if (te) events.push({ kind: "tool_event", tool: te });
        } else if (
          stepType === "thinking" ||
          stepType === "thought" ||
          typeof su.thinking_delta === "string" ||
          typeof su.thought_delta === "string"
        ) {
          pushThinking(extractReasoningText(su));
          pushStatus("正在思考…");
        } else if (stepType === "agent_response") {
          if (typeof su.text_delta === "string" && su.text_delta) {
            pushText(su.text_delta);
          } else if (state === "ACTIVE") {
            pushStatus("正在思考…");
          }
        }
        return events;
      }
      if (evt.event === "result") {
        const resRec = asRecord(evt.result);
        if (resRec) {
          const resSid = extractSessionId(resRec);
          if (resSid && !sessionId) {
            events.push({ kind: "session", sessionId: resSid });
          }
          if (typeof resRec.response === "string" && resRec.response) {
            pushText(resRec.response, true);
          } else if (typeof resRec.text === "string" && resRec.text) {
            pushText(resRec.text, true);
          }
        } else if (typeof evt.result === "string" && evt.result) {
          pushText(evt.result, true);
        }
        return events;
      }

      if (evt.type === "stream_event") {
        const inner = asRecord(evt.event);
        if (inner?.type === "content_block_start") {
          const cb = asRecord(inner.content_block);
          if (cb) {
            pushStatus(extractBlockStatus(cb));
            if (cb.type === "tool_use" || cb.type === "tool_call" || cb.type === "function_call") {
              const te = extractToolEventFromRecord(cb, "running");
              if (te) events.push({ kind: "tool_event", tool: te });
            }
          }
        } else {
          const delta = asRecord(inner?.delta);
          if (
            delta?.type === "thinking_delta" ||
            delta?.type === "thought" ||
            typeof delta?.thinking === "string" ||
            typeof delta?.thought === "string"
          ) {
            pushThinking(extractReasoningText(delta));
            pushStatus("正在思考…");
          } else if (typeof delta?.text === "string") {
            pushText(delta.text);
          } else if (inner) {
            pushStatus(extractBlockStatus(inner));
          }
        }
        return events;
      }
      if (evt.type === "content_block_start") {
        const cb = asRecord(evt.content_block);
        if (cb) pushStatus(extractBlockStatus(cb));
        return events;
      }
      if (evt.type === "content_block_delta" || evt.type === "assistant_delta" || evt.type === "delta") {
        if (typeof evt.delta === "string") {
          pushText(evt.delta);
          return events;
        }
        const delta = asRecord(evt.delta);
        if (
          delta?.type === "thinking_delta" ||
          delta?.type === "thought" ||
          typeof delta?.thinking === "string" ||
          typeof delta?.thought === "string"
        ) {
          pushThinking(extractReasoningText(delta));
          pushStatus("正在思考…");
        } else if (typeof delta?.text === "string") {
          pushText(delta.text);
        }
        return events;
      }
      if (evt.type === "thinking" || evt.type === "thought") {
        pushStatus("正在思考…");
        return events;
      }
      if (evt.type === "tool_result") {
        const tr = extractToolResultEvent(evt);
        if (tr) events.push({ kind: "tool_event", tool: tr });
        return events;
      }
      if (evt.type === "tool_call" || evt.type === "tool_use" || evt.type === "function_call") {
        const nestedCall = asRecord(evt.tool_call) ?? asRecord(evt.tool_use) ?? asRecord(evt.function_call) ?? asRecord(evt.function);
        pushStatus(
          formatToolStatus(
            evt.name ??
              evt.tool_name ??
              evt.tool ??
              nestedCall?.name ??
              nestedCall?.tool_name ??
              nestedCall?.tool ??
              asRecord(nestedCall?.function)?.name,
          ),
        );
        const te = extractToolEventFromRecord(nestedCall ?? evt, "running");
        if (te) events.push({ kind: "tool_event", tool: te });
        return events;
      }
      if (evt.type === "step_start") {
        pushStatus(formatStepStatus(evt.title ?? evt.name ?? evt.step ?? evt));
        return events;
      }
      if (evt.type === "status") {
        const dataRec = asRecord(evt.data);
        pushStatus(
          formatGenericStatus(
            evt.status ?? evt.message ?? evt.text ?? evt.detail ?? evt.label ?? dataRec?.status ?? dataRec?.message,
          ) ?? "正在处理…",
        );
        return events;
      }
      if (evt.type === "assistant" || evt.type === "message") {
        const msgRec = asRecord(evt.message) ?? evt;
        const msgStatus = formatGenericStatus(evt.status ?? msgRec.status);
        if (msgStatus) {
          pushStatus(msgStatus);
        }
        const content = msgRec.content;
        if (typeof content === "string") {
          if (evt.role === "status" || msgRec.role === "status" || evt.subtype === "status") {
            pushStatus(formatGenericStatus(content) ?? capEventText(content));
          } else {
            pushText(content, true);
          }
        } else if (Array.isArray(content)) {
          let textParts = "";
          for (const part of content) {
            const block = asRecord(part);
            if (!block) continue;
            const status = extractBlockStatus(block);
            if (status) {
              pushStatus(status);
            } else if (typeof block.text === "string") {
              textParts += block.text;
            }
          }
          if (textParts) pushText(textParts, true);
        } else if (evt.type === "message") {
          if (typeof evt.message === "string" && evt.message.trim()) {
            pushStatus(formatGenericStatus(evt.message) ?? capEventText(evt.message.trim()));
          } else if (typeof evt.text === "string" && evt.text) {
            if (evt.role === "status" || evt.subtype === "status") {
              pushStatus(formatGenericStatus(evt.text) ?? capEventText(evt.text));
            } else {
              pushText(evt.text, true);
            }
          }
        }
        return events;
      }
      const toolCallObj = asRecord(evt.tool_call) ?? asRecord(evt.tool_use) ?? asRecord(evt.function_call);
      if (toolCallObj) {
        pushStatus(
          formatToolStatus(
            toolCallObj.name ?? toolCallObj.tool_name ?? toolCallObj.tool ?? asRecord(toolCallObj.function)?.name,
          ),
        );
        return events;
      }
      if (typeof evt.thinking === "string" || typeof evt.thought === "string") {
        pushStatus("正在思考…");
        return events;
      }
      const topStatus = extractBlockStatus(evt);
      if (topStatus) {
        pushStatus(topStatus);
        return events;
      }
      if (typeof evt.result === "string") {
        pushText(evt.result, true);
        return events;
      }
      if (typeof evt.text === "string") {
        pushText(evt.text);
        return events;
      }
      if (typeof evt.delta === "string") {
        pushText(evt.delta);
        return events;
      }
      const fallbackStatus = formatGenericStatus(evt.status ?? evt.detail);
      if (fallbackStatus) {
        pushStatus(fallbackStatus);
      }
      return events;
    }
  } catch {
    if (!trimmed.startsWith("{")) {
      return [{ kind: "text", text: `${line}\n` }];
    }
    return [];
  }
  return events;
}

export function parseCliLine(engine: AiEngineId, line: string): string {
  return parseCliEvent(engine, line)
    .filter((evt): evt is Extract<CliStreamEvent, { kind: "text" }> => evt.kind === "text")
    .map((evt) => evt.text)
    .join("");
}

export type CliEngineId = "codex" | "claude" | "gemini" | "antigravity-acp" | "antigravity" | "grok";

export type OpenAiCompatEngineId =
  | "openai"
  | "grok"
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm"
  | "minimax"
  | "muse"
  | "step"
  | "hunyuan"
  | "doubao";

export const OPENAI_COMPAT_ENGINE_IDS = new Set<OpenAiCompatEngineId>([
  "openai",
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

export const API_ONLY_HARNESS_ENGINE_IDS = new Set<OpenAiCompatEngineId>([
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

export function isOpenAiCompatibleEngine(engine: AiEngineId | string): engine is OpenAiCompatEngineId {
  return OPENAI_COMPAT_ENGINE_IDS.has(engine as OpenAiCompatEngineId);
}

export function isApiOnlyHarnessEngine(engine: AiEngineId | string): engine is OpenAiCompatEngineId {
  return API_ONLY_HARNESS_ENGINE_IDS.has(engine as OpenAiCompatEngineId);
}

const OPENAI_COMPAT_PROVIDER_LABELS: Record<OpenAiCompatEngineId, string> = {
  openai: "OpenAI API",
  grok: "Grok (xAI) API",
  deepseek: "DeepSeek API",
  kimi: "Kimi (Moonshot) API",
  qwen: "Qwen (Alibaba) API",
  glm: "GLM (Zhipu) API",
  minimax: "MiniMax API",
  muse: "Muse API",
  step: "阶跃星辰 Step API",
  hunyuan: "腾讯混元 HY API",
  doubao: "豆包 Doubao API",
};

function resolveExistingDir(rawDir?: string | null): string | undefined {
  if (typeof rawDir !== "string") return undefined;
  const trimmed = rawDir.trim();
  if (!trimmed) return undefined;
  try {
    return fs.existsSync(trimmed) ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

function resolveExistingDirs(dirs?: string[]): string[] {
  if (!Array.isArray(dirs) || dirs.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of dirs) {
    const valid = resolveExistingDir(raw);
    if (valid && !seen.has(valid)) {
      seen.add(valid);
      out.push(valid);
    }
  }
  return out;
}

export function buildCliEngineArgs(
  engine: CliEngineId,
  prompt: string,
  options?: Pick<
    RunCliEngineOptions,
    | "model"
    | "effortLevel"
    | "imagePaths"
    | "resumeSessionId"
    | "cwd"
    | "addDirs"
    | "autoApprove"
    | "readOnly"
    | "sessionRole"
    | "claudeMcpConfigPath"
    | "codexConfigOverrides"
    | "systemPrompt"
  >,
): string[] {
  const imageFlags = options?.imagePaths?.length ? options.imagePaths.flatMap((p) => ["-i", p]) : [];
  const resumeId = options?.resumeSessionId?.trim() || "";
  const validCwd = resolveExistingDir(options?.cwd);
  const validAddDirs = resolveExistingDirs(options?.addDirs);
  const rawOverrides = options?.codexConfigOverrides ?? [];
  const codexOverrides = rawOverrides.flatMap((ov) => ["-c", ov]);
  const rawEffort = typeof options?.effortLevel === "string" ? options.effortLevel.trim().toLowerCase() : "";
  const normalizedEngine = engine === "antigravity" || engine === "antigravity-acp" ? "agy" : engine;
  const mappedNativeEffort =
    rawEffort && rawEffort !== "auto"
      ? mapWorkflowEffortToNative(rawEffort, normalizedEngine, options?.model)
      : undefined;
  const fallbackNoModelEffort =
    !mappedNativeEffort && !options?.model?.trim() && rawEffort && rawEffort !== "auto"
      ? rawEffort === "off" ||
        rawEffort === "minimal" ||
        rawEffort === "low" ||
        rawEffort === "medium" ||
        rawEffort === "high" ||
        rawEffort === "xhigh" ||
        rawEffort === "max"
        ? rawEffort
        : null
      : null;
  const resolvedEffort = mappedNativeEffort ?? fallbackNoModelEffort;
  const codexEffort =
    resolvedEffort && resolvedEffort !== "off"
      ? resolvedEffort === "max"
        ? "xhigh"
        : resolvedEffort
      : null;
  const claudeEffort =
    resolvedEffort && resolvedEffort !== "off"
      ? resolvedEffort === "xhigh"
        ? "max"
        : resolvedEffort === "minimal"
          ? "low"
          : resolvedEffort
      : null;
  const agyGeminiEffort = resolvedEffort ?? null;
  const trimmedSystemPrompt = options?.systemPrompt?.trim() || "";
  const hasCodexEffortOverride = rawOverrides.some((ov) => /^\s*model_reasoning_effort\s*=/i.test(ov));
  const codexEffortFlags =
    codexEffort && !hasCodexEffortOverride
      ? ["-c", `model_reasoning_effort=${codexEffort}`]
      : [];
  const hasCodexDeveloperInstructions = rawOverrides.some((ov) => /^\s*developer_instructions\s*=/i.test(ov));
  const codexSystemPromptFlags =
    trimmedSystemPrompt && !hasCodexDeveloperInstructions
      ? ["-c", `developer_instructions=${JSON.stringify(trimmedSystemPrompt)}`]
      : [];
  const claudeMcpFlags =
    options?.claudeMcpConfigPath && fs.existsSync(options.claudeMcpConfigPath)
      ? ["--mcp-config", options.claudeMcpConfigPath]
      : [];
  const claudeSystemPromptFlags = trimmedSystemPrompt
    ? ["--append-system-prompt", trimmedSystemPrompt]
    : [];

  const isReadOnly = options?.readOnly === true || options?.sessionRole === "front";

  if (engine === "codex") {
    const autoFlags = isReadOnly
      ? ["--sandbox", "read-only"]
      : options?.autoApprove !== false
        ? ["--dangerously-bypass-approvals-and-sandbox"]
        : ["-s", "workspace-write"];
    const resumeAutoFlags = isReadOnly
      ? []
      : options?.autoApprove !== false
        ? ["--dangerously-bypass-approvals-and-sandbox"]
        : [];
    const resumeSandboxFlags = isReadOnly ? ["--sandbox", "read-only"] : [];
    const cwdFlags = validCwd ? ["-C", validCwd] : [];
    const addDirFlags = validAddDirs.flatMap((dir) => ["--add-dir", dir]);
    if (resumeId) {
      return ["exec", ...codexOverrides, ...codexEffortFlags, ...codexSystemPromptFlags, ...resumeSandboxFlags, ...cwdFlags, "resume", "--skip-git-repo-check", "--json", ...resumeAutoFlags, ...imageFlags, resumeId, prompt];
    }
    return ["exec", ...codexOverrides, ...codexEffortFlags, ...codexSystemPromptFlags, "--skip-git-repo-check", "--json", ...autoFlags, ...cwdFlags, ...addDirFlags, ...imageFlags, prompt];
  }
  if (engine === "claude") {
    const permissionMode = isReadOnly
      ? "plan"
      : options?.autoApprove === true
        ? "bypassPermissions"
        : "acceptEdits";
    const readOnlyFlags = isReadOnly
      ? ["--disallowedTools", "Edit,Write,NotebookEdit,Bash"]
      : [];
    return [
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-mode",
      permissionMode,
      ...readOnlyFlags,
      ...(claudeEffort ? ["--effort", claudeEffort] : []),
      ...claudeSystemPromptFlags,
      ...claudeMcpFlags,
      ...validAddDirs.flatMap((dir) => ["--add-dir", dir]),
      ...(resumeId ? ["--resume", resumeId] : []),
    ];
  }
  if (engine === "antigravity-acp" || engine === "antigravity") {
    return [
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      ...(isReadOnly
        ? ["--mode", "plan", "--sandbox"]
        : options?.autoApprove !== false
          ? ["--dangerously-skip-permissions"]
          : []),
      ...(agyGeminiEffort ? ["--effort", agyGeminiEffort] : []),
      ...validAddDirs.flatMap((dir) => ["--add-dir", dir]),
      ...(resumeId ? ["--resume", resumeId] : []),
      ...(options?.model ? ["--model", options.model] : []),
    ];
  }
  if (engine === "grok") {
    // Note: Grok Build CLI 1.0.92 does not accept `--mcp-config` (reads ~/.grok/config.toml instead).
    const grokEffort =
      resolvedEffort && resolvedEffort !== "off"
        ? resolvedEffort === "max"
          ? "high"
          : resolvedEffort
        : null;
    const grokPermissionFlags = isReadOnly
      ? ["--permission-mode", "plan", "--disallowed-tools", "Edit,Write,NotebookEdit,Bash"]
      : options?.autoApprove !== false
        ? ["--always-approve"]
        : [];
    return [
      "-p",
      prompt,
      "--output-format",
      "streaming-json",
      ...grokPermissionFlags,
      ...(validCwd ? ["--cwd", validCwd] : []),
      ...validAddDirs.flatMap((dir) => ["--add-dir", dir]),
      ...(grokEffort ? ["--reasoning-effort", grokEffort] : []),
      ...(trimmedSystemPrompt ? ["--rules", trimmedSystemPrompt] : []),
      ...(resumeId ? ["--resume", resumeId] : []),
      ...(options?.model ? ["--model", options.model] : []),
    ];
  }
  if (engine === "gemini") {
    return [
      "-p",
      prompt,
      ...(options?.claudeMcpConfigPath ? ["--skip-trust"] : []),
      ...(agyGeminiEffort ? ["--effort", agyGeminiEffort] : []),
      ...(options?.model ? ["--model", options.model] : []),
    ];
  }
  return ["-p", prompt];
}

export async function runCliEngine(
  engine: CliEngineId,
  binPath: string,
  fullPrompt: string,
  run: StreamRunHandle,
  onDelta: (chunk: string) => void,
  options?: RunCliEngineOptions,
): Promise<string> {
  const args = buildCliEngineArgs(engine, fullPrompt, options);
  const validCwd = resolveExistingDir(options?.cwd);

  return new Promise<string>((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", ...(options?.env ?? {}) };
    delete childEnv.THREEPACE_MCP_SESSION_SECRET;
    const child = spawn(binPath, args, {
      ...(validCwd ? { cwd: validCwd } : {}),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    run.child = child;
    const spawnedPid = typeof child.pid === "number" ? child.pid : null;
    run.pid = spawnedPid;
    options?.onSpawnPid?.(spawnedPid);
    let pidCleared = false;
    const clearSpawnPid = () => {
      if (pidCleared) return;
      pidCleared = true;
      if (run.child === child) {
        run.pid = null;
      }
      options?.onSpawnPid?.(null);
    };
    let accumulated = "";
    let currentSegment = "";
    const preToolSegments: string[] = [];
    let stdoutBuf = "";
    let stderrText = "";
    let lastSessionId = "";

    const flushPreToolSegment = () => {
      const trimmed = currentSegment.trim();
      if (trimmed) {
        preToolSegments.push(trimmed);
        currentSegment = "";
      }
    };

    const handleLine = (line: string) => {
      const events = parseCliEvent(engine, line);
      for (const evt of events) {
        if (evt.kind === "session") {
          if (evt.sessionId !== lastSessionId) {
            lastSessionId = evt.sessionId;
            options?.onSessionId?.(evt.sessionId);
          }
        } else if (evt.kind === "thinking") {
          options?.onThinking?.(evt.text);
        } else if (evt.kind === "status") {
          if (/^(?:调用|执行|读取|编辑|运行|搜索|查看|检查)/.test(evt.statusText.trim())) {
            flushPreToolSegment();
          }
          options?.onStatus?.(evt.statusText);
        } else if (evt.kind === "tool_event") {
          flushPreToolSegment();
          options?.onToolEvent?.(evt.tool);
        } else if (evt.kind === "usage") {
          options?.onUsage?.(evt.usage);
        } else if (evt.kind === "text") {
          const mergedAll = mergeStreamTextChunk(accumulated, evt.text, engine, evt.isFullMessage);
          accumulated = mergedAll.next;
          const mergedSeg = mergeStreamTextChunk(currentSegment, evt.text, engine, evt.isFullMessage);
          currentSegment = mergedSeg.next;
          if (mergedSeg.delta) {
            onDelta(mergedSeg.delta);
          }
        }
      }
    };

    const onAbort = () => {
      killChildProcessGroup(child);
    };
    run.controller.signal.addEventListener("abort", onAbort, { once: true });

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");

    child.stdout.on("data", (buf: Buffer) => {
      options?.onActivity?.();
      const text = stdoutDecoder.write(buf);
      if (!text) return;
      if (engine === "gemini") {
        const merged = mergeStreamTextChunk(accumulated, text, engine);
        accumulated = merged.next;
        if (merged.delta) {
          onDelta(merged.delta);
        }
        return;
      }
      stdoutBuf += text;
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        handleLine(line);
      }
    });
    child.stderr.on("data", (buf: Buffer) => {
      options?.onActivity?.();
      stderrText += stderrDecoder.write(buf);
    });
    child.on("error", (err) => {
      clearSpawnPid();
      run.controller.signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      clearSpawnPid();
      run.controller.signal.removeEventListener("abort", onAbort);
      const tailOut = stdoutDecoder.end();
      const tailErr = stderrDecoder.end();
      if (tailErr) stderrText += tailErr;
      if (tailOut) {
        if (engine === "gemini") {
          const merged = mergeStreamTextChunk(accumulated, tailOut, engine);
          accumulated = merged.next;
          if (merged.delta) onDelta(merged.delta);
        } else {
          stdoutBuf += tailOut;
        }
      }
      if (stdoutBuf.trim()) {
        handleLine(stdoutBuf);
      }
      if (run.controller.signal.aborted) {
        return resolve(currentSegment.trim() || preToolSegments.join("\n\n").trim() || accumulated);
      }
      const finalResolved =
        currentSegment.trim() || preToolSegments.join("\n\n").trim() || accumulated.trim();
      if (code !== 0 && !finalResolved) {
        return reject(new Error(`${engine} exited with code ${code}: ${stderrText.slice(0, 240)}`));
      }
      resolve(dedupeRepeatedFinalText(finalResolved));
    });
  });
}

function isOpenAiReasoningModel(model: string): boolean {
  return /^(?:o1|o3|o4|gpt-5|gpt-6|codex|deepseek-r|qwq|hunyuan-t1)|reasoning|think/i.test(model.trim());
}

export function buildOpenCodeHarnessArgs(
  model: string,
  prompt: string,
): string[] {
  const cleanModel = model.trim();
  const qualifiedModel = cleanModel
    ? cleanModel.includes("/")
      ? cleanModel
      : `openai/${cleanModel}`
    : "";
  return [
    "run",
    ...(qualifiedModel ? ["--model", qualifiedModel] : []),
    prompt,
  ];
}

export interface OpenCodeMcpConfigOptions {
  nodeCommand: string;
  collabMcpServerPath: string;
  usesElectronFallback?: boolean;
}

export function buildOpenCodeHarnessEnv(
  engine: OpenAiCompatEngineId,
  creds: { apiKey: string; baseUrl: string; model: string },
  extraEnv?: Record<string, string>,
  collabMcp?: OpenCodeMcpConfigOptions,
): Record<string, string> {
  const normalizedBaseUrl = creds.baseUrl.replace(/\/+$/, "");
  const env: Record<string, string> = {
    ...(extraEnv ?? {}),
    NO_COLOR: "1",
    OPENAI_API_KEY: creds.apiKey,
    OPENAI_BASE_URL: normalizedBaseUrl,
    OPENAI_API_BASE: normalizedBaseUrl,
  };
  switch (engine) {
    case "deepseek":
      env.DEEPSEEK_API_KEY = creds.apiKey;
      break;
    case "kimi":
      env.MOONSHOT_API_KEY = creds.apiKey;
      break;
    case "qwen":
      env.DASHSCOPE_API_KEY = creds.apiKey;
      break;
    case "glm":
      env.ZHIPU_API_KEY = creds.apiKey;
      break;
    case "minimax":
      env.MINIMAX_API_KEY = creds.apiKey;
      break;
    case "muse":
      env.MUSE_API_KEY = creds.apiKey;
      break;
    case "step":
      env.STEPFUN_API_KEY = creds.apiKey;
      break;
    case "hunyuan":
      env.HUNYUAN_API_KEY = creds.apiKey;
      break;
    case "doubao":
      env.ARK_API_KEY = creds.apiKey;
      break;
    case "grok":
      env.XAI_API_KEY = creds.apiKey;
      break;
    default:
      break;
  }
  if (collabMcp?.nodeCommand && collabMcp.collabMcpServerPath) {
    const mcpEnvironment: Record<string, string> = {};
    for (const key of [
      "THREEPACE_SERVER_URL",
      "THREEPACE_THREAD_ID",
      "THREEPACE_BOT_ID",
      "THREEPACE_MCP_SESSION_TOKEN",
      "THREEPACE_DISPATCH_SCOPE",
      "THREE_PACE_TURN_READ_ONLY",
    ] as const) {
      if (typeof extraEnv?.[key] === "string" && extraEnv[key] !== "") {
        mcpEnvironment[key] = extraEnv[key]!;
      }
    }
    if (collabMcp.usesElectronFallback || extraEnv?.ELECTRON_RUN_AS_NODE === "1") {
      mcpEnvironment.ELECTRON_RUN_AS_NODE = "1";
    }
    let baseConfig: Record<string, unknown> = {};
    if (typeof extraEnv?.OPENCODE_CONFIG_CONTENT === "string" && extraEnv.OPENCODE_CONFIG_CONTENT.trim()) {
      try {
        const parsed = JSON.parse(extraEnv.OPENCODE_CONFIG_CONTENT) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          baseConfig = { ...(parsed as Record<string, unknown>) };
        }
      } catch {
        // ignore invalid pre-existing OPENCODE_CONFIG_CONTENT
      }
    }
    const existingMcp =
      baseConfig.mcp && typeof baseConfig.mcp === "object" && !Array.isArray(baseConfig.mcp)
        ? { ...(baseConfig.mcp as Record<string, unknown>) }
        : {};
    existingMcp.threepace_collab = {
      type: "local",
      command: [collabMcp.nodeCommand, collabMcp.collabMcpServerPath],
      ...(Object.keys(mcpEnvironment).length > 0 ? { environment: mcpEnvironment } : {}),
      enabled: true,
    };
    baseConfig.mcp = existingMcp;
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify(baseConfig);
  }
  return env;
}

export async function runOpenCodeHarness(
  binPath: string,
  engine: OpenAiCompatEngineId,
  creds: { apiKey: string; baseUrl: string; model: string },
  fullPrompt: string,
  run: StreamRunHandle,
  onDelta: (chunk: string) => void,
  options?: {
    cwd?: string;
    env?: Record<string, string>;
    collabMcp?: OpenCodeMcpConfigOptions;
    onStatus?: (statusText: string) => void;
    onActivity?: () => void;
    onSpawnPid?: (pid: number | null) => void;
  },
): Promise<string> {
  const validCwd = resolveExistingDir(options?.cwd);
  const args = buildOpenCodeHarnessArgs(creds.model, fullPrompt);
  const harnessEnv = buildOpenCodeHarnessEnv(engine, creds, options?.env, options?.collabMcp);

  return new Promise<string>((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, ...harnessEnv };
    delete childEnv.THREEPACE_MCP_SESSION_SECRET;
    const child = spawn(binPath, args, {
      ...(validCwd ? { cwd: validCwd } : {}),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    run.child = child;
    const spawnedPid = typeof child.pid === "number" ? child.pid : null;
    run.pid = spawnedPid;
    options?.onSpawnPid?.(spawnedPid);
    let pidCleared = false;
    const clearSpawnPid = () => {
      if (pidCleared) return;
      pidCleared = true;
      if (run.child === child) {
        run.pid = null;
      }
      options?.onSpawnPid?.(null);
    };
    let accumulated = "";
    let stderrText = "";

    const onAbort = () => {
      killChildProcessGroup(child);
    };
    run.controller.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (buf: Buffer) => {
      options?.onActivity?.();
      const text = buf.toString("utf8");
      if (text) {
        accumulated += text;
        onDelta(text);
      }
    });
    child.stderr.on("data", (buf: Buffer) => {
      options?.onActivity?.();
      const chunk = buf.toString("utf8");
      stderrText += chunk;
      const toolHint = chunk.match(/(?:tool|running|executing|reading|writing)[:：]\s*([^\n]{1,48})/i);
      if (toolHint?.[1]) {
        options?.onStatus?.(formatToolStatus(toolHint[1]));
      }
    });
    child.on("error", (err) => {
      clearSpawnPid();
      run.controller.signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      clearSpawnPid();
      run.controller.signal.removeEventListener("abort", onAbort);
      if (run.controller.signal.aborted) return resolve(accumulated);
      if (code !== 0 && !accumulated.trim()) {
        return reject(new Error(`opencode (${engine}) exited with code ${code}: ${stderrText.slice(0, 240)}`));
      }
      resolve(dedupeRepeatedFinalText(accumulated.trim()));
    });
  });
}

export interface OpenAiToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export type OpenAiToolExecutor = (
  name: string,
  args: Record<string, unknown>,
) => Promise<string> | string;

export interface RunOpenAiStreamOptions {
  effortLevel?: CliEffortLevel | null;
  engine?: OpenAiCompatEngineId;
  maxTokens?: number | null;
  tools?: OpenAiToolDefinition[];
  toolExecutor?: OpenAiToolExecutor;
  maxToolIterations?: number;
  onStatus?: (statusText: string) => void;
  onThinking?: (thinkingText: string) => void;
  onToolEvent?: (tool: CliToolEvent) => void;
  onUsage?: (usage: LlmTokenUsage) => void;
}

interface ChatCompletionToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

type OpenAiChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatCompletionToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

const MAX_TOOL_OUTPUT_CHARS = MAX_STREAM_EVENT_CHARS;

async function executeSingleOpenAiTurn(
  endpointUrl: string,
  apiKey: string,
  providerLabel: string,
  requestBody: Record<string, unknown>,
  signal: AbortSignal,
  onDelta: (chunk: string) => void,
  onActivity?: () => void,
  onUsage?: (usage: LlmTokenUsage) => void,
  onThinking?: (thinkingText: string) => void,
): Promise<{ text: string; toolCalls: ChatCompletionToolCall[]; status: number }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey && apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  const res = await fetch(endpointUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(requestBody),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = new Error(`${providerLabel} HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
    onActivity?.();
    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    const msg = json.choices?.[0]?.message;
    const reasoning = typeof msg?.reasoning_content === "string"
      ? msg.reasoning_content
      : typeof msg?.reasoning === "string"
        ? msg.reasoning
        : "";
    if (reasoning) onThinking?.(capEventText(reasoning));
    const text = typeof msg?.content === "string" ? msg.content : "";
    if (text) onDelta(text);
    const jsonUsage = extractTokenUsageFromRecord(json as unknown as Record<string, unknown>);
    if (jsonUsage) onUsage?.(jsonUsage);
    const toolCalls: ChatCompletionToolCall[] = (msg?.tool_calls ?? [])
      .filter((tc) => Boolean(tc?.function?.name))
      .map((tc, idx) => ({
        id: tc.id?.trim() || `call_${Date.now()}_${idx}`,
        type: "function",
        function: {
          name: tc.function!.name!,
          arguments: typeof tc.function?.arguments === "string" ? tc.function.arguments : "{}",
        },
      }));
    return { text, toolCalls, status: res.status };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let turnText = "";
  const toolCallMap = new Map<number, ChatCompletionToolCall>();

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:") || trimmed === "data: [DONE]") return;
    try {
      const json = JSON.parse(trimmed.slice(5).trim()) as {
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              type?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      const delta = json.choices?.[0]?.delta;
      const chunkUsage = extractTokenUsageFromRecord(json as unknown as Record<string, unknown>);
      if (chunkUsage) onUsage?.(chunkUsage);
      const reasoningDelta =
        typeof delta?.reasoning_content === "string" && delta.reasoning_content.length > 0
          ? delta.reasoning_content
          : typeof delta?.reasoning === "string" && delta.reasoning.length > 0
            ? delta.reasoning
            : "";
      if (reasoningDelta) {
        onThinking?.(capEventText(reasoningDelta));
      }
      if (typeof delta?.content === "string" && delta.content.length > 0) {
        turnText += delta.content;
        onDelta(delta.content);
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === "number" ? tc.index : 0;
          const existing = toolCallMap.get(idx) ?? {
            id: tc.id?.trim() || `call_${Date.now()}_${idx}`,
            type: "function" as const,
            function: { name: "", arguments: "" },
          };
          if (tc.id && tc.id.trim()) existing.id = tc.id.trim();
          if (tc.function?.name) existing.function.name += tc.function.name;
          if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
          toolCallMap.set(idx, existing);
        }
      }
    } catch {
      /* skip malformed SSE chunk */
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    onActivity?.();
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      processLine(line);
    }
  }
  if (buf.trim()) {
    processLine(buf);
  }

  const toolCalls = Array.from(toolCallMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc)
    .filter((tc) => Boolean(tc.function.name.trim()));

  return { text: turnText, toolCalls, status: res.status };
}

export async function runOpenAiStream(
  creds: { apiKey: string; baseUrl: string; model: string },
  systemContext: string,
  userPrompt: string,
  signal: AbortSignal,
  onDelta: (chunk: string) => void,
  onActivity?: () => void,
  options?: RunOpenAiStreamOptions,
): Promise<string> {
  const messages: OpenAiChatMessage[] = [];
  if (systemContext.trim()) {
    messages.push({ role: "system", content: systemContext });
  }
  messages.push({ role: "user", content: userPrompt });

  const rawEffort = typeof options?.effortLevel === "string" ? options.effortLevel.trim().toLowerCase() : "";
  const nativeEffort =
    rawEffort && rawEffort !== "auto"
      ? mapWorkflowEffortToNative(rawEffort, options?.engine ?? "openai", creds.model)
      : undefined;

  const normalizedBaseUrl = creds.baseUrl.replace(/\/+$/, "");
  const endpointUrl = `${normalizedBaseUrl}/chat/completions`;
  const providerLabel = options?.engine ? OPENAI_COMPAT_PROVIDER_LABELS[options.engine] : "OpenAI API";
  const maxTokens =
    typeof options?.maxTokens === "number" && Number.isFinite(options.maxTokens) && options.maxTokens > 0
      ? Math.round(options.maxTokens)
      : null;

  const useTools = Boolean(options?.tools && options.tools.length > 0 && options.toolExecutor);
  const maxIterations = useTools ? Math.max(1, Math.min(20, options?.maxToolIterations ?? 12)) : 1;

  const buildRequestBody = (includeTools: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: creds.model,
      stream: true,
      messages,
    };
    if (nativeEffort && nativeEffort !== "off" && isOpenAiReasoningModel(creds.model)) {
      body.reasoning_effort = nativeEffort === "max" ? "high" : nativeEffort;
    }
    if (maxTokens !== null) {
      body.max_tokens = maxTokens;
    }
    if (includeTools && options?.tools?.length) {
      body.tools = options.tools;
      body.tool_choice = "auto";
    }
    return body;
  };

  let fullAccumulated = "";
  const preToolNarrations: string[] = [];
  let postToolFinalText = "";
  let toolsEnabled = useTools;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    if (signal.aborted) break;
    let turnResult: { text: string; toolCalls: ChatCompletionToolCall[]; status: number };
    try {
      turnResult = await executeSingleOpenAiTurn(
        endpointUrl,
        creds.apiKey,
        providerLabel,
        buildRequestBody(toolsEnabled),
        signal,
        onDelta,
        onActivity,
        options?.onUsage,
        options?.onThinking,
      );
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (iter === 0 && toolsEnabled && (status === 400 || status === 422)) {
        // Model or endpoint does not support OpenAI function calling — degrade gracefully to plain streaming
        toolsEnabled = false;
        turnResult = await executeSingleOpenAiTurn(
          endpointUrl,
          creds.apiKey,
          providerLabel,
          buildRequestBody(false),
          signal,
          onDelta,
          onActivity,
          options?.onUsage,
          options?.onThinking,
        );
      } else {
        throw err;
      }
    }

    if (turnResult.text) {
      if (fullAccumulated && !fullAccumulated.endsWith("\n") && !turnResult.text.startsWith("\n")) {
        fullAccumulated += "\n";
      }
      fullAccumulated += turnResult.text;
    }

    if (!toolsEnabled || !options?.toolExecutor || turnResult.toolCalls.length === 0) {
      if (turnResult.text.trim()) {
        postToolFinalText = turnResult.text.trim();
      }
      break;
    }

    // Multi-step tool turn: keep pre-tool narration out of the final answer body
    if (turnResult.text.trim()) {
      preToolNarrations.push(turnResult.text.trim());
    }

    messages.push({
      role: "assistant",
      content: turnResult.text || null,
      tool_calls: turnResult.toolCalls,
    });

    for (const tc of turnResult.toolCalls) {
      if (signal.aborted) break;
      const toolName = tc.function.name.trim();
      options.onStatus?.(formatToolStatus(toolName));
      onActivity?.();
      let parsedArgs: Record<string, unknown> = {};
      if (tc.function.arguments && tc.function.arguments.trim()) {
        try {
          const parsed = JSON.parse(tc.function.arguments) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            parsedArgs = parsed as Record<string, unknown>;
          }
        } catch {
          parsedArgs = { _raw: tc.function.arguments };
        }
      }
      options.onToolEvent?.({ name: toolName, state: "running", input: parsedArgs });
      let resultText: string;
      let rawResult: unknown;
      let toolFailed = false;
      try {
        rawResult = await options.toolExecutor(toolName, parsedArgs);
        resultText = typeof rawResult === "string" ? rawResult : JSON.stringify(rawResult);
      } catch (toolErr) {
        toolFailed = true;
        rawResult = {
          ok: false,
          error: toolErr instanceof Error ? toolErr.message : String(toolErr),
        };
        resultText = JSON.stringify(rawResult);
      } finally {
        options.onToolEvent?.({
          name: toolName,
          state: toolFailed ? "error" : "done",
          input: parsedArgs,
          result: rawResult,
        });
      }
      if (resultText.length > MAX_TOOL_OUTPUT_CHARS) {
        resultText = `${resultText.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n...[truncated ${resultText.length - MAX_TOOL_OUTPUT_CHARS} chars]`;
      }
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: resultText,
      });
    }
  }

  return postToolFinalText || preToolNarrations.join("\n\n").trim() || fullAccumulated.trim();
}

export async function runOpenAiCompatEngineStream(
  engine: OpenAiCompatEngineId,
  creds: { apiKey: string; baseUrl: string; model: string },
  systemContext: string,
  userPrompt: string,
  signal: AbortSignal,
  onDelta: (chunk: string) => void,
  onActivity?: () => void,
  options?: Omit<RunOpenAiStreamOptions, "engine">,
): Promise<string> {
  return runOpenAiStream(creds, systemContext, userPrompt, signal, onDelta, onActivity, {
    ...options,
    engine,
  });
}

export async function runOllamaStream(
  creds: { baseUrl: string; model: string },
  systemContext: string,
  userPrompt: string,
  signal: AbortSignal,
  onDelta: (chunk: string) => void,
  onActivity?: () => void,
): Promise<string> {
  const normalizedBaseUrl = creds.baseUrl.trim().replace(/\/+$/, "");
  const endpointUrl = `${normalizedBaseUrl}/api/chat`;
  const messages: Array<{ role: "system" | "user"; content: string }> = [];
  if (systemContext.trim()) {
    messages.push({ role: "system", content: systemContext });
  }
  messages.push({ role: "user", content: userPrompt });

  const res = await fetch(endpointUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: creds.model,
      stream: true,
      messages,
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = new Error(`Ollama HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let accumulated = "";

  const processNdjsonLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const json = JSON.parse(trimmed) as {
        message?: { content?: string };
        response?: string;
        error?: string;
        done?: boolean;
      };
      if (typeof json.error === "string" && json.error.trim()) {
        throw new Error(`Ollama error: ${json.error.trim()}`);
      }
      const delta =
        typeof json.message?.content === "string"
          ? json.message.content
          : typeof json.response === "string"
            ? json.response
            : "";
      if (delta) {
        accumulated += delta;
        onDelta(delta);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Ollama error:")) {
        throw err;
      }
      // skip malformed NDJSON fragment
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    onActivity?.();
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      processNdjsonLine(line);
    }
  }
  if (buf.trim()) {
    processNdjsonLine(buf);
  }

  return accumulated.trim();
}

export async function runLocalOpenAiStream(
  creds: { baseUrl: string; model: string; apiKey?: string },
  systemContext: string,
  userPrompt: string,
  signal: AbortSignal,
  onDelta: (chunk: string) => void,
  onActivity?: () => void,
  options?: Omit<RunOpenAiStreamOptions, "engine">,
): Promise<string> {
  const cleaned = creds.baseUrl.trim().replace(/\/+$/, "");
  const v1BaseUrl = /\/v1$/i.test(cleaned) ? cleaned : `${cleaned}/v1`;
  return runOpenAiStream(
    {
      apiKey: creds.apiKey ?? "",
      baseUrl: v1BaseUrl,
      model: creds.model,
    },
    systemContext,
    userPrompt,
    signal,
    onDelta,
    onActivity,
    options,
  );
}
