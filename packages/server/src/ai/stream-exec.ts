import { type ChildProcess, spawn } from "node:child_process";
import type { AiEngineId } from "@3pace/shared";

export interface StreamRunHandle {
  controller: AbortController;
  child?: ChildProcess;
}

export type CliStreamEvent =
  | { kind: "text"; text: string }
  | { kind: "status"; statusText: string }
  | { kind: "session"; sessionId: string };

export interface RunCliEngineOptions {
  model?: string;
  env?: Record<string, string>;
  imagePaths?: string[];
  resumeSessionId?: string;
  onStatus?: (statusText: string) => void;
  onSessionId?: (sessionId: string) => void;
  onActivity?: () => void;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function formatToolStatus(name: unknown, fallback = "正在调用工具…"): string {
  if (typeof name === "string" && name.trim()) {
    return `正在调用工具: ${name.trim().slice(0, 40)}`;
  }
  return fallback;
}

function formatCommandStatus(command: unknown): string {
  if (typeof command === "string" && command.trim()) {
    const compact = command.trim().replace(/\s+/g, " ");
    return `正在执行命令: ${compact.slice(0, 36)}`;
  }
  return "正在执行命令…";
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

function extractBlockStatus(block: Record<string, unknown>): string | null {
  const type = typeof block.type === "string" ? block.type : "";
  if (type === "thinking" || type === "reasoning") return "正在思考…";
  if (type === "tool_use" || type === "tool_call") {
    return formatToolStatus(block.name ?? block.tool_name ?? block.tool);
  }
  if (type === "mcp_tool_call") {
    return formatToolStatus(block.tool ?? block.name ?? block.server);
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
  const pushText = (text: string) => {
    if (text) events.push({ kind: "text", text });
  };

  try {
    const evt = JSON.parse(trimmed) as Record<string, unknown>;
    const sessionId = extractSessionId(evt);
    if (sessionId) {
      events.push({ kind: "session", sessionId });
    }

    if (engine === "claude") {
      if (evt.type === "stream_event") {
        const inner = asRecord(evt.event);
        if (inner?.type === "content_block_start") {
          const cb = asRecord(inner.content_block);
          if (cb) pushStatus(extractBlockStatus(cb));
        } else {
          const delta = asRecord(inner?.delta);
          if (delta?.type === "thinking_delta" || typeof delta?.thinking === "string") {
            pushStatus("正在思考…");
          } else if (typeof delta?.text === "string") {
            pushText(delta.text);
          }
        }
        return events;
      }
      if (evt.type === "content_block_start") {
        const cb = asRecord(evt.content_block);
        if (cb) pushStatus(extractBlockStatus(cb));
        return events;
      }
      if (evt.type === "content_block_delta") {
        const delta = asRecord(evt.delta);
        if (delta?.type === "thinking_delta" || typeof delta?.thinking === "string") {
          pushStatus("正在思考…");
        } else if (typeof delta?.text === "string") {
          pushText(delta.text);
        }
        return events;
      }
      if (evt.type === "assistant") {
        const content = asRecord(evt.message)?.content;
        if (Array.isArray(content)) {
          for (const part of content) {
            const block = asRecord(part);
            if (block) {
              const status = extractBlockStatus(block);
              if (status) {
                pushStatus(status);
                break;
              }
            }
          }
        }
        return events;
      }
      if (evt.type === "result" && typeof evt.result === "string") {
        pushText(evt.result);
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
        const itemStatus = extractBlockStatus(item);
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

    if (engine === "antigravity-acp" || engine === "antigravity") {
      if (evt.type === "stream_event") {
        const inner = asRecord(evt.event);
        if (inner?.type === "content_block_start") {
          const cb = asRecord(inner.content_block);
          if (cb) pushStatus(extractBlockStatus(cb));
        } else {
          const delta = asRecord(inner?.delta);
          if (delta?.type === "thinking_delta" || typeof delta?.thinking === "string") {
            pushStatus("正在思考…");
          } else if (typeof delta?.text === "string") {
            pushText(delta.text);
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
        if (delta?.type === "thinking_delta" || typeof delta?.thinking === "string") {
          pushStatus("正在思考…");
        } else if (typeof delta?.text === "string") {
          pushText(delta.text);
        }
        return events;
      }
      if (evt.type === "assistant" && evt.message && typeof evt.message === "object") {
        const content = (evt.message as { content?: unknown }).content;
        if (typeof content === "string") {
          pushText(content);
        } else if (Array.isArray(content)) {
          let textParts = "";
          for (const part of content) {
            const block = asRecord(part);
            if (!block) continue;
            if (typeof block.text === "string") {
              textParts += block.text;
            } else {
              const status = extractBlockStatus(block);
              if (status) pushStatus(status);
            }
          }
          if (textParts) pushText(textParts);
        }
        return events;
      }
      const toolCallObj = asRecord(evt.tool_call);
      if (toolCallObj) {
        pushStatus(formatToolStatus(toolCallObj.name ?? toolCallObj.tool_name));
        return events;
      }
      const topStatus = extractBlockStatus(evt);
      if (topStatus) {
        pushStatus(topStatus);
        return events;
      }
      if (typeof evt.result === "string") {
        pushText(evt.result);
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

export type CliEngineId = "codex" | "claude" | "gemini" | "antigravity-acp" | "antigravity";

export function buildCliEngineArgs(
  engine: CliEngineId,
  prompt: string,
  options?: Pick<RunCliEngineOptions, "model" | "imagePaths" | "resumeSessionId">,
): string[] {
  const imageFlags = options?.imagePaths?.length ? options.imagePaths.flatMap((p) => ["-i", p]) : [];
  const resumeId = options?.resumeSessionId?.trim() || "";

  if (engine === "codex") {
    if (resumeId) {
      return ["exec", "resume", "--skip-git-repo-check", "--json", ...imageFlags, resumeId, prompt];
    }
    return ["exec", "--skip-git-repo-check", "--json", ...imageFlags, prompt];
  }
  if (engine === "claude") {
    return [
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      ...(resumeId ? ["--resume", resumeId] : []),
    ];
  }
  if (engine === "antigravity-acp" || engine === "antigravity") {
    return [
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      ...(resumeId ? ["--resume", resumeId] : []),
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

  return new Promise<string>((resolve, reject) => {
    const child = spawn(binPath, args, {
      env: { ...process.env, NO_COLOR: "1", ...(options?.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    run.child = child;
    let accumulated = "";
    let stdoutBuf = "";
    let stderrText = "";
    let lastSessionId = "";

    const handleLine = (line: string) => {
      const events = parseCliEvent(engine, line);
      for (const evt of events) {
        if (evt.kind === "session") {
          if (evt.sessionId !== lastSessionId) {
            lastSessionId = evt.sessionId;
            options?.onSessionId?.(evt.sessionId);
          }
        } else if (evt.kind === "status") {
          options?.onStatus?.(evt.statusText);
        } else if (evt.kind === "text") {
          if (evt.text && !accumulated.endsWith(evt.text)) {
            accumulated += evt.text;
            onDelta(evt.text);
          }
        }
      }
    };

    const onAbort = () => { try { child.kill("SIGTERM"); } catch { /* ignore */ } };
    run.controller.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (buf: Buffer) => {
      options?.onActivity?.();
      const text = buf.toString("utf8");
      if (engine === "gemini") {
        accumulated += text;
        onDelta(text);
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
      stderrText += buf.toString("utf8");
    });
    child.on("error", (err) => {
      run.controller.signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      run.controller.signal.removeEventListener("abort", onAbort);
      if (stdoutBuf.trim()) {
        handleLine(stdoutBuf);
      }
      if (run.controller.signal.aborted) return resolve(accumulated);
      if (code !== 0 && !accumulated.trim()) {
        return reject(new Error(`${engine} exited with code ${code}: ${stderrText.slice(0, 240)}`));
      }
      resolve(accumulated.trim());
    });
  });
}

export async function runOpenAiStream(
  creds: { apiKey: string; baseUrl: string; model: string },
  systemContext: string,
  userPrompt: string,
  signal: AbortSignal,
  onDelta: (chunk: string) => void,
  onActivity?: () => void,
): Promise<string> {
  const res = await fetch(`${creds.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${creds.apiKey}` },
    body: JSON.stringify({
      model: creds.model,
      stream: true,
      messages: [
        { role: "system", content: systemContext },
        { role: "user", content: userPrompt },
      ],
    }),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`OpenAI API HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let accumulated = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    onActivity?.();
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:") || trimmed === "data: [DONE]") continue;
      try {
        const json = JSON.parse(trimmed.slice(5).trim()) as { choices?: Array<{ delta?: { content?: string } }> };
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) { accumulated += delta; onDelta(delta); }
      } catch { /* skip malformed SSE chunk */ }
    }
  }
  return accumulated.trim();
}
