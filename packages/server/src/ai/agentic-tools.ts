import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Bot, ReviewDiffItem } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { isImPluginId, listImPlugins, queryImPluginMessages } from "../runtime/im-plugins.ts";
import { savePersistentMemory, type SaveMemoryAction, type SaveMemoryScope } from "../runtime/memory-ops.ts";
import { createWakeup } from "../runtime/wakeups.ts";
import { isPathInsideAnyRoot, resolveCanonicalPathForBoundary } from "../tool-doc-ops.ts";
import { generateImage, generateVideo } from "./media-gen.ts";
import type { OpenAiToolDefinition, OpenAiToolExecutor } from "./stream-exec.ts";

const execFileAsync = promisify(execFile);

let appendBotDebugLogImpl: (botId: string, line: string) => void = () => {};

export function registerAgenticToolsHost(hooks: {
  appendBotDebugLog: (botId: string, line: string) => void;
}): void {
  appendBotDebugLogImpl = hooks.appendBotDebugLog;
}

export const BUILTIN_AGENTIC_TOOLS: OpenAiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read UTF-8 text content from a file (supports optional 1-based startLine/endLine).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative or absolute file path." },
          startLine: { type: "integer", description: "Optional 1-based start line." },
          endLine: { type: "integer", description: "Optional 1-based end line (inclusive)." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a UTF-8 text file at the given path.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative or absolute file path." },
          content: { type: "string", description: "Full file content to write." },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "List files and directories inside a folder.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path (defaults to current working directory)." },
          depth: { type: "integer", description: "Max recursion depth (1-3, default 1)." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_code",
      description: "Search for text or regex pattern across files in the workspace.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search substring or regular expression." },
          path: { type: "string", description: "Optional subdirectory to search." },
          maxResults: { type: "integer", description: "Maximum matches to return (default 40)." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command inside the active working directory.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to execute." },
          timeoutMs: { type: "integer", description: "Timeout in milliseconds (default 30000)." },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_image",
      description: "Generate an image using bound multimodal providers and save it to attachments.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Detailed image generation prompt." },
          provider: { type: "string", description: "Optional provider (openai, gemini, grok, doubao, glm, qwen, hunyuan, fal, bfl, replicate)." },
          model: { type: "string", description: "Optional model ID override." },
          size: { type: "string", description: "Optional image size (e.g. 1024x1024)." },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_video",
      description: "Generate a video using bound video providers (Sora, Veo, Seedance, Hailuo, CogVideoX, Fal, Kling) and save MP4 to attachments.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Detailed video generation prompt." },
          provider: { type: "string", description: "Optional provider (openai, gemini, doubao, minimax, glm, fal, kling, replicate)." },
          model: { type: "string", description: "Optional model ID override." },
          durationSec: { type: "integer", description: "Optional duration in seconds (default 5)." },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "im_read_messages",
      description: "Read recent or searched messages from connected external IM plugins (telegram, feishu, lark, imessage).",
      parameters: {
        type: "object",
        properties: {
          pluginId: {
            type: "string",
            enum: ["telegram", "feishu", "lark", "imessage"],
            description: "Optional IM plugin ID. Omit to automatically pick the first connected IM plugin.",
          },
          query: {
            type: "string",
            description: "Optional keyword filter to match message text, sender, or chat name.",
          },
          limit: {
            type: "integer",
            description: "Optional maximum number of messages to return (1-100, default 20).",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "schedule_wakeup",
      description:
        "Schedule a zero-token passive wakeup trigger (on_bot_complete, on_process_exit, on_file_change, or after_delay) that wakes a subscriber bot with an instruction when the event occurs.",
      parameters: {
        type: "object",
        properties: {
          triggerKind: {
            type: "string",
            enum: ["on_bot_complete", "on_process_exit", "on_file_change", "after_delay"],
            description: "Event type that triggers the wakeup.",
          },
          instruction: {
            type: "string",
            description: "Instruction to deliver when triggered.",
          },
          subscriberBotId: {
            type: "string",
            description: "Optional bot ID or name to wake (defaults to current bot).",
          },
          targetBotId: {
            type: "string",
            description: "Target bot ID or name for on_bot_complete.",
          },
          targetProcessId: {
            type: "string",
            description: "Target background process ID for on_process_exit.",
          },
          targetFilePath: {
            type: "string",
            description: "Target file path for on_file_change.",
          },
          delaySeconds: {
            type: "number",
            description: "Seconds to wait for after_delay.",
          },
          triggerAt: {
            type: "number",
            description: "Target Unix epoch timestamp in ms for after_delay.",
          },
          threadId: {
            type: "string",
            description: "Optional thread ID (defaults to current thread).",
          },
        },
        required: ["triggerKind", "instruction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_memory",
      description:
        "Persist durable memory with automatic deduplication. Call this whenever the user asks you to remember something.",
      parameters: {
        type: "object",
        properties: {
          scope: {
            type: "string",
            enum: ["bot_general", "bot_private", "user_profile"],
            description: "bot_general (general memory), bot_private (owner private memory), or user_profile (user About Me).",
          },
          content: {
            type: "string",
            description: "Concise memory content to persist.",
          },
          action: {
            type: "string",
            enum: ["append", "replace"],
            description: "append (deduplicated, default) or replace.",
          },
        },
        required: ["scope", "content"],
      },
    },
  },
];

const IGNORED_SEARCH_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".turbo", "coverage"]);
const SENSITIVE_DB_FILENAMES = new Set(["3pace.db", "3pace.db-wal", "3pace.db-shm", "vault.json", "engine-accounts.json"]);
const REDOS_RISK_RE = /(\([^)]*[+*][^)]*\)[+*?{])|(\([^)]*\|[^)]*\)[+*?{])|([+*?]\s*[+*?])|(\{[\d,]+\}\s*[+*?{])/;


export const FRONT_DISALLOWED_HEAVY_TOOLS = new Set([
  "read_file",
  "write_file",
  "list_dir",
  "search_code",
  "run_command",
  "generate_image",
  "generate_video",
]);

export const EPHEMERAL_READONLY_ALLOWED_TOOLS = new Set([
  "read_file",
  "list_dir",
  "search_code",
  "im_read_messages",
]);

export function createBuiltinAgenticToolExecutor(
  store: ThreePaceStore,
  cwd: string,
  autoApprove: boolean,
  opts?: {
    signal?: AbortSignal;
    threadId?: string;
    bot?: Bot;
    addDirs?: string[];
    readOnly?: boolean;
    ephemeral?: boolean;
    sessionRole?: "worker" | "front";
  },
): OpenAiToolExecutor {
  const threadMeta = opts?.threadId
    ? store.getSnapshotReadOnly().threads.find((t) => t.id === opts.threadId)
    : undefined;
  const isEphemeralSession = Boolean(opts?.ephemeral || threadMeta?.ephemeral || threadMeta?.readOnly);
  const isReadOnlyMode = Boolean(opts?.readOnly || isEphemeralSession);
  const canonicalCwd = resolveCanonicalPathForBoundary(cwd);
  const canonicalDataDir = store.dataDir ? resolveCanonicalPathForBoundary(store.dataDir) : null;
  const cwdIsInsideDataDir = Boolean(
    canonicalDataDir &&
      (canonicalCwd === canonicalDataDir || canonicalCwd.startsWith(canonicalDataDir + path.sep)),
  );

  const getAllowedRoots = (): string[] => {
    const snap = store.getSnapshot();
    const roots = [
      cwd,
      ...(opts?.addDirs ?? []),
      ...(snap.mountedFolders ?? []).map((f) => f.rootPath),
    ].filter((r): r is string => typeof r === "string" && r.trim().length > 0);
    return Array.from(new Set(roots.map((r) => path.resolve(r))));
  };

  const resolveAndValidatePath = (rawPath?: unknown): { ok: true; target: string } | { ok: false; error: string } => {
    const p = typeof rawPath === "string" && rawPath.trim() ? rawPath.trim() : ".";
    const resolved = path.isAbsolute(p) ? path.resolve(p) : path.resolve(cwd, p);
    const canonical = resolveCanonicalPathForBoundary(resolved);
    const allowedRoots = getAllowedRoots();
    if (!isPathInsideAnyRoot(canonical, allowedRoots)) {
      return { ok: false, error: `Access denied: path outside allowed workspace boundary (${p})` };
    }
    const baseName = path.basename(canonical).toLowerCase();
    if (SENSITIVE_DB_FILENAMES.has(baseName)) {
      return { ok: false, error: `Access denied: sensitive internal file (${baseName})` };
    }
    if (
      canonicalDataDir &&
      !cwdIsInsideDataDir &&
      (canonical === canonicalDataDir || canonical.startsWith(canonicalDataDir + path.sep))
    ) {
      return { ok: false, error: "Access denied: server data directory is protected" };
    }
    return { ok: true, target: canonical };
  };

  return async (name: string, args: Record<string, unknown>): Promise<string> => {
    if (isEphemeralSession && !EPHEMERAL_READONLY_ALLOWED_TOOLS.has(name)) {
      return JSON.stringify({
        ok: false,
        error: `Tool "${name}" is disabled in an ephemeral read-only session.`,
      });
    }
    if (opts?.sessionRole === "front" && FRONT_DISALLOWED_HEAVY_TOOLS.has(name)) {
      return JSON.stringify({
        ok: false,
        error: `Tool "${name}" is disabled in Front-Desk mode. Foreground is strictly limited to lightweight native queries and workflow/dispatch/skill tools; dispatch heavy code exploration, debugging, coding, or audits directly to your background Worker via compile_and_dispatch_workflow.`,
      });
    }
    if (name === "read_file") {
      const checked = resolveAndValidatePath(args.path);
      if (!checked.ok) return JSON.stringify(checked);
      const target = checked.target;
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return JSON.stringify({ ok: false, error: `File not found: ${target}` });
      }
      const stat = fs.statSync(target);
      if (stat.size > 1024 * 1024) {
        return JSON.stringify({ ok: false, error: `File too large (${stat.size} bytes)` });
      }
      const lines = fs.readFileSync(target, "utf8").split(/\r?\n/);
      const start = Math.max(1, typeof args.startLine === "number" ? Math.floor(args.startLine) : 1);
      const end = Math.min(
        lines.length,
        typeof args.endLine === "number" ? Math.floor(args.endLine) : Math.min(lines.length, start + 399),
      );
      const body = lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join("\n");
      return JSON.stringify({ ok: true, path: target, totalLines: lines.length, startLine: start, endLine: end, content: body });
    }

    if (name === "write_file") {
      if (isReadOnlyMode || !autoApprove) {
        return JSON.stringify({ ok: false, error: "Write operations are disabled in read-only mode or by this bot's call policy." });
      }
      const checked = resolveAndValidatePath(args.path);
      if (!checked.ok) return JSON.stringify(checked);
      const target = checked.target;
      const content = typeof args.content === "string" ? args.content : String(args.content ?? "");
      const existedBefore = fs.existsSync(target) && fs.statSync(target).isFile();
      const beforeText = existedBefore ? fs.readFileSync(target, "utf8") : "";
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
      const review = store.mutate("agentic_file_written", (snap) => {
        const rev: ReviewDiffItem = {
          id: makeId("rev"),
          threadId: opts?.threadId ?? "",
          docId: null,
          localFilePath: target,
          targetTitle: path.basename(target),
          kind: "code",
          botId: opts?.bot?.id ?? "bot_agent",
          botName: opts?.bot?.name ?? "AI",
          summary: `写入本地文件 ${path.relative(canonicalCwd, target) || path.basename(target)}`,
          additions: content.split("\n").length,
          deletions: beforeText ? beforeText.split("\n").length : 0,
          beforeText,
          afterText: content,
          existedBefore,
          workspaceRoot: canonicalCwd,
          status: "pending",
          createdAt: Date.now(),
        };
        (snap.reviewDiffs ??= []).unshift(rev);
        return rev;
      });
      return JSON.stringify({
        ok: true,
        path: target,
        bytesWritten: Buffer.byteLength(content, "utf8"),
        reviewDiffId: review.id,
      });
    }

    if (name === "list_dir") {
      const checked = resolveAndValidatePath(args.path);
      if (!checked.ok) return JSON.stringify(checked);
      const target = checked.target;
      if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
        return JSON.stringify({ ok: false, error: `Directory not found: ${target}` });
      }
      const maxDepth = Math.max(1, Math.min(3, typeof args.depth === "number" ? Math.floor(args.depth) : 1));
      const entries: string[] = [];
      const walk = (dir: string, relPrefix: string, depth: number) => {
        if (entries.length >= 200) return;
        let items: fs.Dirent[];
        try {
          items = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const item of items) {
          if (entries.length >= 200) break;
          if (IGNORED_SEARCH_DIRS.has(item.name)) continue;
          const full = path.join(dir, item.name);
          if (item.isSymbolicLink() && !resolveAndValidatePath(full).ok) continue;
          const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
          entries.push(item.isDirectory() ? `${rel}/` : rel);
          if (item.isDirectory() && depth < maxDepth) {
            walk(full, rel, depth + 1);
          }
        }
      };
      walk(target, "", 1);
      return JSON.stringify({ ok: true, path: target, entries });
    }

    if (name === "search_code") {
      const rawQuery = typeof args.query === "string" ? args.query.trim() : "";
      if (!rawQuery) return JSON.stringify({ ok: false, error: "Empty search query." });
      if (rawQuery.length > 200) {
        return JSON.stringify({ ok: false, error: "Search query too long (max 200 characters)." });
      }
      const query = rawQuery;
      const checked = resolveAndValidatePath(args.path);
      if (!checked.ok) return JSON.stringify(checked);
      const target = checked.target;
      if (!fs.existsSync(target)) return JSON.stringify({ ok: false, error: `Path not found: ${target}` });
      const maxResults = Math.max(1, Math.min(100, typeof args.maxResults === "number" ? Math.floor(args.maxResults) : 40));
      let regex: RegExp | null = null;
      const isRiskyRegex = query.length > 120 || REDOS_RISK_RE.test(query);
      if (!isRiskyRegex) {
        try {
          regex = new RegExp(query, "i");
        } catch {
          regex = null;
        }
      }
      const lowerQuery = query.toLowerCase();
      const matches: Array<{ file: string; line: number; text: string }> = [];
      let scannedFiles = 0;

      const scanFile = (filePath: string) => {
        if (matches.length >= maxResults || scannedFiles >= 400) return;
        const fileCheck = resolveAndValidatePath(filePath);
        if (!fileCheck.ok) return;
        scannedFiles += 1;
        try {
          const st = fs.statSync(fileCheck.target);
          if (!st.isFile() || st.size > 512 * 1024) return;
          const content = fs.readFileSync(fileCheck.target, "utf8");
          if (content.includes("\u0000")) return;
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i]!;
            const hit = regex ? regex.test(line) : line.toLowerCase().includes(lowerQuery);
            if (hit) {
              matches.push({
                file: path.relative(canonicalCwd, fileCheck.target) || fileCheck.target,
                line: i + 1,
                text: line.trim().slice(0, 200),
              });
              if (matches.length >= maxResults) return;
            }
          }
        } catch {
          // ignore unreadable files
        }
      };

      const walkSearch = (dir: string, depth: number) => {
        if (matches.length >= maxResults || scannedFiles >= 400 || depth > 6) return;
        let items: fs.Dirent[];
        try {
          items = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const item of items) {
          if (matches.length >= maxResults || scannedFiles >= 400) break;
          if (IGNORED_SEARCH_DIRS.has(item.name)) continue;
          const full = path.join(dir, item.name);
          if (item.isSymbolicLink() && !resolveAndValidatePath(full).ok) continue;
          if (item.isDirectory()) walkSearch(full, depth + 1);
          else if (item.isFile()) scanFile(full);
        }
      };

      if (fs.statSync(target).isFile()) scanFile(target);
      else walkSearch(target, 0);
      return JSON.stringify({ ok: true, query, count: matches.length, matches });
    }

    if (name === "run_command") {
      if (isReadOnlyMode || !autoApprove) {
        return JSON.stringify({ ok: false, error: "Shell command execution is disabled in read-only mode or by this bot's call policy." });
      }
      const command = typeof args.command === "string" ? args.command.trim() : "";
      if (!command) return JSON.stringify({ ok: false, error: "Empty command." });
      const timeoutMs = Math.max(1_000, Math.min(120_000, typeof args.timeoutMs === "number" ? Math.floor(args.timeoutMs) : 30_000));
      const shell = process.platform === "win32" ? "cmd.exe" : "/bin/zsh";
      const shellArgs = process.platform === "win32" ? ["/c", command] : ["-lc", command];
      try {
        const { stdout, stderr } = await execFileAsync(shell, shellArgs, {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
          encoding: "utf8",
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        if (opts?.bot?.id && stderr && stderr.trim()) {
          appendBotDebugLogImpl(opts.bot.id, `[stderr] ${stderr.trim()}`);
        }
        return JSON.stringify({
          ok: true,
          exitCode: 0,
          stdout: (stdout || "").slice(0, 12_000),
          stderr: (stderr || "").slice(0, 4_000),
        });
      } catch (err) {
        const execErr = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        const stderrText = String(execErr.stderr ?? execErr.message ?? "").trim();
        if (opts?.bot?.id && stderrText) {
          appendBotDebugLogImpl(opts.bot.id, `[stderr] ${stderrText}`);
        }
        return JSON.stringify({
          ok: false,
          exitCode: typeof execErr.code === "number" ? execErr.code : 1,
          stdout: String(execErr.stdout ?? "").slice(0, 8_000),
          stderr: stderrText.slice(0, 4_000),
        });
      }
    }

    if (name === "generate_image") {
      const res = await generateImage(store.dataDir, {
        prompt: String(args.prompt ?? ""),
        provider: typeof args.provider === "string" ? args.provider : undefined,
        model: typeof args.model === "string" ? args.model : undefined,
        size: typeof args.size === "string" ? args.size : undefined,
      });
      return JSON.stringify(res);
    }

    if (name === "generate_video") {
      const res = await generateVideo(store.dataDir, {
        prompt: String(args.prompt ?? ""),
        provider: typeof args.provider === "string" ? args.provider : undefined,
        model: typeof args.model === "string" ? args.model : undefined,
        durationSec: typeof args.durationSec === "number" ? args.durationSec : undefined,
      });
      return JSON.stringify(res);
    }

    if (name === "im_read_messages") {
      const requested = typeof args.pluginId === "string" ? args.pluginId.trim() : "";
      const connected = listImPlugins(store.dataDir).filter((p) => p.connected && p.enabled);
      const targetPlugin =
        requested && isImPluginId(requested) ? requested : connected[0]?.id;
      if (!targetPlugin) {
        return JSON.stringify({
          ok: false,
          messages: [],
          count: 0,
          hint: "当前尚未连接任何外部 IM 插件（Telegram / 飞书 / Lark / iMessage），请前往「设置 → IM 插件」完成连接。",
        });
      }
      const res = await queryImPluginMessages(store.dataDir, targetPlugin, {
        query: typeof args.query === "string" ? args.query : "",
        limit: typeof args.limit === "number" ? args.limit : undefined,
      });
      return JSON.stringify(res);
    }

    if (name === "schedule_wakeup") {
      const wakeupThreadId =
        typeof args.threadId === "string" && args.threadId.trim()
          ? args.threadId.trim()
          : (opts?.threadId ?? "");
      const wakeupSubBotId =
        typeof args.subscriberBotId === "string" && args.subscriberBotId.trim()
          ? args.subscriberBotId.trim()
          : (opts?.bot?.id ?? "");
      let resolvedCardMsgId =
        typeof args.cardMessageId === "string" && args.cardMessageId.trim() ? args.cardMessageId.trim() : null;
      if (!resolvedCardMsgId && wakeupThreadId) {
        const snapNow = store.getSnapshot();
        const activeTl = (snapNow.taskLines ?? []).find(
          (t) =>
            t.threadId === wakeupThreadId &&
            (!wakeupSubBotId || t.leadBotId === wakeupSubBotId) &&
            (t.status === "running" || t.status === "waiting_user") &&
            Boolean(t.cardMessageId),
        );
        if (activeTl?.cardMessageId) {
          resolvedCardMsgId = activeTl.cardMessageId;
        } else {
          const msgs = snapNow.messagesByThread[wakeupThreadId] ?? [];
          for (let i = msgs.length - 1; i >= 0; i -= 1) {
            const m = msgs[i];
            if (
              m &&
              m.role === "bot" &&
              (!wakeupSubBotId || m.senderBotId === wakeupSubBotId) &&
              (m.liveTaskCard?.phase === "running" || m.liveTaskCard?.phase === "dispatching")
            ) {
              resolvedCardMsgId = m.id;
              break;
            }
          }
        }
      }
      const res = createWakeup(store, {
        threadId: wakeupThreadId,
        subscriberBotId: wakeupSubBotId,
        triggerKind: args.triggerKind as Parameters<typeof createWakeup>[1]["triggerKind"],
        targetBotId: typeof args.targetBotId === "string" ? args.targetBotId : null,
        targetProcessId: typeof args.targetProcessId === "string" ? args.targetProcessId : null,
        targetFilePath: typeof args.targetFilePath === "string" ? args.targetFilePath : null,
        delaySeconds: typeof args.delaySeconds === "number" ? args.delaySeconds : null,
        triggerAt: typeof args.triggerAt === "number" ? args.triggerAt : null,
        instruction: typeof args.instruction === "string" ? args.instruction : "",
        createdBy: "bot",
        cardMessageId: resolvedCardMsgId,
      });
      return JSON.stringify(res);
    }

    if (name === "save_memory") {
      if (isEphemeralSession) {
        return JSON.stringify({
          ok: false,
          error: "Memory persistence is disabled in ephemeral read-only sessions.",
        });
      }
      const res = savePersistentMemory(store, {
        scope: args.scope as SaveMemoryScope,
        content: typeof args.content === "string" ? args.content : "",
        action: args.action === "replace" ? ("replace" as SaveMemoryAction) : "append",
        botId: opts?.bot?.id,
      });
      return JSON.stringify(res);
    }

    return JSON.stringify({ ok: false, error: `Unknown tool: ${name}` });
  };
}
