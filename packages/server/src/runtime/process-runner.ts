import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { BackgroundProcessItem, TerminalActivityItem } from "@3pace/shared";
import type { SandboxMode } from "../../../kernel/src/turn-policy.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { wrapWithSeatbelt } from "./seatbelt-sandbox.ts";
import { notifyProcessExitedForWakeups } from "./wakeups.ts";

const activeChildren = new Map<string, ChildProcess>();

export interface ProcessSandboxConfig {
  mode: SandboxMode;
  workspaceRoot: string;
}

type TrackedBackgroundProcessItem = BackgroundProcessItem & {
  sandbox?: ProcessSandboxConfig;
};

const processSandboxes = new Map<string, ProcessSandboxConfig>();

export function getTrackedProcessSandbox(processId: string): ProcessSandboxConfig | undefined {
  const saved = processSandboxes.get(processId);
  return saved ? { ...saved } : undefined;
}

const MAX_TERMINAL_ACTIVITIES_PER_THREAD = 100;
const MAX_TERMINAL_ACTIVITY_OUTPUT_CHARS = 16_000;
const terminalActivitiesByThread = new Map<string, TerminalActivityItem[]>();

function normalizeShellScript(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u2028\u2029]/g, "\n")
    .replace(/\u00A0/g, " ")
    .trim();
}

function deriveShellTitleBin(script: string): string {
  const firstExecutableLine = script
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));
  const token = firstExecutableLine?.split(/\s+/)[0]?.trim();
  return token || "shell";
}

function clipActivityOutput(output: string): string {
  if (output.length <= MAX_TERMINAL_ACTIVITY_OUTPUT_CHARS) return output;
  return output.slice(-MAX_TERMINAL_ACTIVITY_OUTPUT_CHARS);
}

export function getThreadTerminalActivities(threadId: string): TerminalActivityItem[] {
  const key = threadId.trim();
  if (!key) return [];
  const list = terminalActivitiesByThread.get(key) ?? [];
  return structuredClone(list);
}

export function recordTerminalActivity(
  store: Pick<ThreePaceStore, "broadcast"> | null | undefined,
  input: Omit<TerminalActivityItem, "id" | "at"> & { id?: string; at?: number },
): TerminalActivityItem {
  const threadId = input.threadId.trim() || "__global__";
  const now = typeof input.at === "number" && Number.isFinite(input.at) ? input.at : Date.now();
  const id = input.id?.trim() || makeId("termact");
  const saved: TerminalActivityItem = {
    id,
    threadId,
    actor: input.actor === "agent" ? "agent" : "user",
    actorName: input.actorName.trim() || (input.actor === "agent" ? "Agent" : "User"),
    command: input.command,
    output: clipActivityOutput(input.output ?? ""),
    exitCode: typeof input.exitCode === "number" && Number.isFinite(input.exitCode) ? input.exitCode : null,
    status: input.status === "done" || input.status === "error" ? input.status : "running",
    at: now,
  };

  const list = terminalActivitiesByThread.get(threadId) ?? [];
  const existingIdx = list.findIndex((item) => item.id === saved.id);
  if (existingIdx >= 0) {
    list[existingIdx] = saved;
  } else {
    list.push(saved);
    if (list.length > MAX_TERMINAL_ACTIVITIES_PER_THREAD) {
      list.splice(0, list.length - MAX_TERMINAL_ACTIVITIES_PER_THREAD);
    }
  }
  terminalActivitiesByThread.set(threadId, list);

  if (store) {
    try {
      store.broadcast({
        type: "terminal_activity",
        activity: structuredClone(saved),
        at: now,
      });
    } catch {
      // ignore broadcast errors during shutdown
    }
  }

  return structuredClone(saved);
}

function appendProcessLog(
  store: ThreePaceStore,
  processId: string,
  line: string,
  status?: "running" | "stopped" | "failed",
): void {
  let finalStatus: "running" | "stopped" | "failed" = status ?? "running";
  try {
    store.mutate("process_log", (snap) => {
      const proc = snap.processes.find((p) => p.id === processId);
      if (!proc) return;
      if (status) proc.status = status;
      finalStatus = proc.status;
      proc.logs.push(line);
      if (proc.logs.length > 400) proc.logs = proc.logs.slice(-400);
    });
  } catch {
    // store may already be closed during shutdown
    return;
  }
  store.broadcast({ type: "process_log", processId, line, status: finalStatus, at: Date.now() });
}

function killChild(processId: string, child: ChildProcess): void {
  activeChildren.delete(processId);
  try { child.kill("SIGTERM"); } catch { /* ignore */ }
  const timer = setTimeout(() => {
    if (!child.killed && child.exitCode === null) {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }
  }, 2000);
  timer.unref?.();
}

interface SpawnActivityContext {
  id: string;
  threadId: string;
  actor: "user" | "agent";
  actorName: string;
}

interface SpawnProcessResult {
  output: string;
  exitCode: number | null;
  status: "running" | "done" | "error";
  activity?: TerminalActivityItem;
  enforcement?: "full" | "partial";
}

function spawnIntoProcess(
  store: ThreePaceStore,
  procId: string,
  rawCommand: string,
  cwd: string,
  activityCtx?: SpawnActivityContext,
  sandbox?: { mode: SandboxMode; workspaceRoot: string },
): Promise<SpawnProcessResult> {
  const existing = activeChildren.get(procId);
  if (existing) killChild(procId, existing);

  const command = normalizeShellScript(rawCommand);
  const useZsh = fs.existsSync("/bin/zsh");
  const shellBin = useZsh ? "/bin/zsh" : "/bin/sh";
  const shellArgs = useZsh ? ["-l", "-o", "interactivecomments", "-c", command] : ["-lc", command];
  let spawnBin = shellBin;
  let spawnArgs = shellArgs;
  let enforcement: "full" | "partial" | undefined;
  if (sandbox) {
    const plan = wrapWithSeatbelt([shellBin, ...shellArgs], {
      mode: sandbox.mode,
      workspaceRoot: sandbox.workspaceRoot || cwd,
    });
    enforcement = plan.enforcement;
    spawnBin = plan.argv[0] ?? shellBin;
    spawnArgs = plan.argv.slice(1);
  }
  const child = spawn(spawnBin, spawnArgs, {
    cwd,
    env: { ...process.env, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeChildren.set(procId, child);

  const cmdLines = command.split("\n");
  const formattedCmdLines = cmdLines.map((line, idx) => (idx === 0 ? `$ ${line}` : `> ${line}`));
  const startedAt = Date.now();

  store.mutate("process_started", (snap) => {
    const p = snap.processes.find((x) => x.id === procId);
    if (p) {
      p.pid = child.pid;
      p.status = "running";
      p.startedAt = startedAt;
      p.logs.push(...formattedCmdLines);
      if (p.logs.length > 400) p.logs = p.logs.slice(-400);
    }
  });
  for (const logLine of formattedCmdLines) {
    store.broadcast({ type: "process_log", processId: procId, line: logLine, status: "running", at: startedAt });
  }

  let latestActivity: TerminalActivityItem | undefined;
  if (activityCtx) {
    latestActivity = recordTerminalActivity(store, {
      id: activityCtx.id,
      threadId: activityCtx.threadId,
      actor: activityCtx.actor,
      actorName: activityCtx.actorName,
      command,
      output: "",
      exitCode: null,
      status: "running",
      at: startedAt,
    });
  }

  const collected: string[] = [];
  let outBuf = "";
  let errBuf = "";
  let finalExitCode: number | null = null;
  let finalStatus: "running" | "done" | "error" = "running";

  const flushLines = (chunk: string, isErr: boolean) => {
    const combined = (isErr ? errBuf : outBuf) + chunk;
    const lines = combined.split(/\r?\n/);
    const tail = lines.pop() ?? "";
    if (isErr) errBuf = tail;
    else outBuf = tail;
    for (const line of lines) {
      if (!line) continue;
      collected.push(line);
      appendProcessLog(store, procId, isErr ? `[stderr] ${line}` : line, "running");
    }
  };

  return new Promise<SpawnProcessResult>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      const snapshotOutput = collected.join("\n").trim();
      if (activityCtx && finalStatus === "running" && snapshotOutput) {
        latestActivity = recordTerminalActivity(store, {
          id: activityCtx.id,
          threadId: activityCtx.threadId,
          actor: activityCtx.actor,
          actorName: activityCtx.actorName,
          command,
          output: snapshotOutput,
          exitCode: null,
          status: "running",
        });
      }
      resolve({
        output: snapshotOutput,
        exitCode: finalExitCode,
        status: finalStatus,
        ...(latestActivity ? { activity: latestActivity } : {}),
        ...(enforcement ? { enforcement } : {}),
      });
    };

    const waitTimer = setTimeout(done, 1800);
    waitTimer.unref?.();

    child.stdout.on("data", (b: Buffer) => flushLines(b.toString("utf8"), false));
    child.stderr.on("data", (b: Buffer) => flushLines(b.toString("utf8"), true));

    child.on("error", (err) => {
      activeChildren.delete(procId);
      const msg = `[error] ${err.message}`;
      collected.push(msg);
      finalExitCode = -1;
      finalStatus = "error";
      appendProcessLog(store, procId, msg, "failed");
      if (activityCtx) {
        latestActivity = recordTerminalActivity(store, {
          id: activityCtx.id,
          threadId: activityCtx.threadId,
          actor: activityCtx.actor,
          actorName: activityCtx.actorName,
          command,
          output: collected.join("\n").trim(),
          exitCode: -1,
          status: "error",
        });
      }
      clearTimeout(waitTimer);
      done();
      try {
        notifyProcessExitedForWakeups(store, procId, finalExitCode, collected.slice(-20).join("\n"));
      } catch {
        // ignore wakeup dispatch error during shutdown
      }
    });

    child.on("close", (code, signal) => {
      if (outBuf.trim()) { collected.push(outBuf.trim()); appendProcessLog(store, procId, outBuf.trim()); }
      if (errBuf.trim()) { collected.push(errBuf.trim()); appendProcessLog(store, procId, `[stderr] ${errBuf.trim()}`); }
      const stillCurrent = activeChildren.get(procId) === child;
      if (stillCurrent) activeChildren.delete(procId);
      const succeeded = code === 0 || signal === "SIGTERM";
      const nextStatus: "stopped" | "failed" = succeeded ? "stopped" : "failed";
      finalExitCode = typeof code === "number" ? code : succeeded ? 0 : 1;
      finalStatus = succeeded ? "done" : "error";
      const exitLine = `[exit ${code ?? signal ?? 0}]`;
      if (stillCurrent) appendProcessLog(store, procId, exitLine, nextStatus);
      if (activityCtx) {
        latestActivity = recordTerminalActivity(store, {
          id: activityCtx.id,
          threadId: activityCtx.threadId,
          actor: activityCtx.actor,
          actorName: activityCtx.actorName,
          command,
          output: collected.join("\n").trim(),
          exitCode: finalExitCode,
          status: finalStatus,
        });
      }
      clearTimeout(waitTimer);
      done();
      if (stillCurrent) {
        try {
          notifyProcessExitedForWakeups(store, procId, finalExitCode, collected.slice(-20).join("\n"));
        } catch {
          // ignore wakeup dispatch error during shutdown
        }
      }
    });
  });
}

export async function execRealProcessCommand(
  store: ThreePaceStore,
  input: {
    command: string;
    processId?: string;
    cwd?: string;
    title?: string;
    threadId?: string | null;
    actor?: "user" | "agent";
    actorName?: string;
    sandbox?: { mode: SandboxMode; workspaceRoot: string };
  },
): Promise<{
  ok: boolean;
  output: string;
  exitCode: number | null;
  process: BackgroundProcessItem;
  activity?: TerminalActivityItem;
  enforcement?: "full" | "partial";
}> {
  const command = normalizeShellScript(input.command);
  if (!command) throw new Error("Command cannot be empty");

  const snap = store.getSnapshot();
  const defaultCwd = snap.mountedFolders[0]?.rootPath ?? store.dataDir;
  const cwd = input.cwd && fs.existsSync(input.cwd) ? path.resolve(input.cwd) : (fs.existsSync(defaultCwd) ? defaultCwd : process.cwd());

  let procId = input.processId;
  const existingProc = procId
    ? (snap.processes.find((p) => p.id === procId) as TrackedBackgroundProcessItem | undefined)
    : undefined;
  const resolvedThreadId =
    (typeof input.threadId === "string" && input.threadId.trim()) ||
    (typeof existingProc?.threadId === "string" && existingProc.threadId.trim()) ||
    null;

  const effectiveSandbox: ProcessSandboxConfig | undefined = input.sandbox
    ? {
        mode: input.sandbox.mode,
        workspaceRoot: input.sandbox.workspaceRoot || cwd,
      }
    : (procId ? processSandboxes.get(procId) : undefined) ?? existingProc?.sandbox;

  if (!procId || !existingProc) {
    const created = store.mutate("process_created", (draft) => {
      const bin = deriveShellTitleBin(command);
      const proc: TrackedBackgroundProcessItem = {
        id: procId ?? makeId("proc"),
        threadId: resolvedThreadId,
        title: input.title ?? `Shell (${bin})`,
        command,
        cwd,
        pid: undefined,
        port: null,
        status: "running",
        logs: [],
        startedAt: Date.now(),
        ...(effectiveSandbox ? { sandbox: { ...effectiveSandbox } } : {}),
      };
      draft.processes.unshift(proc);
      return proc;
    });
    procId = created.id;
  } else {
    store.mutate("process_updated", (draft) => {
      const existing = draft.processes.find((p) => p.id === procId) as TrackedBackgroundProcessItem | undefined;
      if (existing) {
        existing.command = command;
        existing.cwd = cwd;
        if (resolvedThreadId) existing.threadId = resolvedThreadId;
        if (effectiveSandbox) existing.sandbox = { ...effectiveSandbox };
      }
    });
  }

  if (effectiveSandbox) {
    processSandboxes.set(procId, { ...effectiveSandbox });
  }

  const actor: "user" | "agent" = input.actor === "agent" ? "agent" : "user";
  const actorName =
    (typeof input.actorName === "string" && input.actorName.trim()) ||
    (actor === "agent" ? "Agent" : snap.me?.name?.trim() || "用户");
  const activityCtx: SpawnActivityContext = {
    id: makeId("termact"),
    threadId: resolvedThreadId ?? "__global__",
    actor,
    actorName,
  };

  const spawned = await spawnIntoProcess(store, procId, command, cwd, activityCtx, effectiveSandbox);
  const finalProc = store.getSnapshot().processes.find((p) => p.id === procId)!;
  return {
    ok: true,
    output: spawned.output,
    exitCode: spawned.exitCode,
    process: finalProc,
    ...(spawned.activity ? { activity: spawned.activity } : {}),
    ...(spawned.enforcement ? { enforcement: spawned.enforcement } : {}),
  };
}

export async function controlRealProcess(
  store: ThreePaceStore,
  processId: string,
  action: "stop" | "restart",
): Promise<{ ok: boolean; process: BackgroundProcessItem; enforcement?: "full" | "partial" }> {
  const snap = store.getSnapshot();
  const proc = snap.processes.find((p) => p.id === processId) as TrackedBackgroundProcessItem | undefined;
  if (!proc) throw new Error(`Process not found: ${processId}`);

  const child = activeChildren.get(processId);
  if (action === "stop") {
    if (child) killChild(processId, child);
    appendProcessLog(store, processId, `[${new Date().toISOString()}] Process stopped (SIGTERM)`, "stopped");
    return { ok: true, process: store.getSnapshot().processes.find((p) => p.id === processId)! };
  }

  if (child) killChild(processId, child);
  const cwd = fs.existsSync(proc.cwd) ? proc.cwd : process.cwd();
  const savedSandbox = processSandboxes.get(processId) ?? proc.sandbox;
  if (savedSandbox) {
    processSandboxes.set(processId, { ...savedSandbox });
  }
  const spawned = await spawnIntoProcess(store, processId, proc.command, cwd, undefined, savedSandbox);
  return {
    ok: true,
    process: store.getSnapshot().processes.find((p) => p.id === processId)!,
    ...(spawned.enforcement ? { enforcement: spawned.enforcement } : {}),
  };
}

export function stopAllProcesses(): void {
  for (const [id, child] of activeChildren) {
    killChild(id, child);
  }
  activeChildren.clear();
}
