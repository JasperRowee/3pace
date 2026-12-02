import { type ChildProcess, spawn } from "node:child_process";
import type { AiEngineId } from "@3pace/shared";

export interface StreamRunHandle {
  controller: AbortController;
  child?: ChildProcess;
}

export function parseCliLine(engine: AiEngineId, line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return "";
  if (engine === "gemini") return line;
  try {
    const evt = JSON.parse(trimmed) as Record<string, unknown>;
    if (engine === "claude") {
      if (evt.type === "stream_event") {
        const inner = evt.event as Record<string, unknown> | undefined;
        const delta = inner?.delta as Record<string, unknown> | undefined;
        if (typeof delta?.text === "string") return delta.text;
      }
      if (evt.type === "content_block_delta") {
        const delta = evt.delta as Record<string, unknown> | undefined;
        if (typeof delta?.text === "string") return delta.text;
      }
      if (evt.type === "result" && typeof evt.result === "string") return evt.result;
      return "";
    }
    if (engine === "codex") {
      const item = evt.item as Record<string, unknown> | undefined;
      if (item && typeof item.text === "string" && (item.type === "agent_message" || item.type === "message")) {
        return item.text;
      }
      if (typeof evt.delta === "string") return evt.delta;
      if (typeof evt.text === "string") return evt.text;
      return "";
    }
    if (engine === "antigravity-acp" || engine === "antigravity") {
      if (evt.type === "stream_event") {
        const inner = evt.event as Record<string, unknown> | undefined;
        const delta = inner?.delta as Record<string, unknown> | undefined;
        if (typeof delta?.text === "string") return delta.text;
      }
      if (evt.type === "content_block_delta" || evt.type === "assistant_delta" || evt.type === "delta") {
        const delta = evt.delta as Record<string, unknown> | string | undefined;
        if (typeof delta === "string") return delta;
        if (typeof delta?.text === "string") return delta.text;
      }
      if (evt.type === "assistant" && evt.message && typeof evt.message === "object") {
        const content = (evt.message as { content?: unknown }).content;
        if (typeof content === "string") return content;
        if (Array.isArray(content)) {
          return content
            .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
            .join("");
        }
      }
      if (typeof evt.result === "string") return evt.result;
      if (typeof evt.text === "string") return evt.text;
      if (typeof evt.delta === "string") return evt.delta;
      return "";
    }
  } catch {
    return trimmed.startsWith("{") ? "" : `${line}\n`;
  }
  return "";
}

export type CliEngineId = "codex" | "claude" | "gemini" | "antigravity-acp" | "antigravity";

export async function runCliEngine(
  engine: CliEngineId,
  binPath: string,
  fullPrompt: string,
  run: StreamRunHandle,
  onDelta: (chunk: string) => void,
  options?: { model?: string; env?: Record<string, string>; imagePaths?: string[] },
): Promise<string> {
  const imageFlags = options?.imagePaths?.length ? options.imagePaths.flatMap((p) => ["-i", p]) : [];
  const args =
    engine === "codex" ? ["exec", "--skip-git-repo-check", "--json", ...imageFlags, fullPrompt] :
    engine === "claude" ? ["-p", fullPrompt, "--output-format", "stream-json", "--verbose", "--include-partial-messages"] :
    engine === "antigravity-acp" || engine === "antigravity"
      ? [
          "-p",
          fullPrompt,
          "--output-format",
          "stream-json",
          ...(options?.model ? ["--model", options.model] : []),
        ] :
    ["-p", fullPrompt];

  return new Promise<string>((resolve, reject) => {
    const child = spawn(binPath, args, {
      env: { ...process.env, NO_COLOR: "1", ...(options?.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    run.child = child;
    let accumulated = "";
    let stdoutBuf = "";
    let stderrText = "";

    const onAbort = () => { try { child.kill("SIGTERM"); } catch { /* ignore */ } };
    run.controller.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (buf: Buffer) => {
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
        const chunk = parseCliLine(engine, line);
        if (chunk && !accumulated.endsWith(chunk)) {
          accumulated += chunk;
          onDelta(chunk);
        }
      }
    });
    child.stderr.on("data", (buf: Buffer) => { stderrText += buf.toString("utf8"); });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      run.controller.signal.removeEventListener("abort", onAbort);
      if (stdoutBuf.trim()) {
        const tail = parseCliLine(engine, stdoutBuf);
        if (tail && !accumulated.endsWith(tail)) {
          accumulated += tail;
          onDelta(tail);
        }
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
