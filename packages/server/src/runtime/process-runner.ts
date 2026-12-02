import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { BackgroundProcessItem } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";

const activeChildren = new Map<string, ChildProcess>();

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

function spawnIntoProcess(
  store: ThreePaceStore,
  procId: string,
  command: string,
  cwd: string,
): Promise<string> {
  const existing = activeChildren.get(procId);
  if (existing) killChild(procId, existing);

  const shellBin = fs.existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh";
  const child = spawn(shellBin, ["-lc", command], {
    cwd,
    env: { ...process.env, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeChildren.set(procId, child);

  store.mutate("process_started", (snap) => {
    const p = snap.processes.find((x) => x.id === procId);
    if (p) {
      p.pid = child.pid;
      p.status = "running";
      p.startedAt = Date.now();
      p.logs.push(`$ ${command}`);
    }
  });
  store.broadcast({ type: "process_log", processId: procId, line: `$ ${command}`, status: "running", at: Date.now() });

  const collected: string[] = [];
  let outBuf = "";
  let errBuf = "";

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

  return new Promise<string>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve(collected.join("\n").trim());
    };

    const waitTimer = setTimeout(done, 1800);
    waitTimer.unref?.();

    child.stdout.on("data", (b: Buffer) => flushLines(b.toString("utf8"), false));
    child.stderr.on("data", (b: Buffer) => flushLines(b.toString("utf8"), true));

    child.on("error", (err) => {
      activeChildren.delete(procId);
      const msg = `[error] ${err.message}`;
      collected.push(msg);
      appendProcessLog(store, procId, msg, "failed");
      clearTimeout(waitTimer);
      done();
    });

    child.on("close", (code, signal) => {
      if (outBuf.trim()) { collected.push(outBuf.trim()); appendProcessLog(store, procId, outBuf.trim()); }
      if (errBuf.trim()) { collected.push(errBuf.trim()); appendProcessLog(store, procId, `[stderr] ${errBuf.trim()}`); }
      const stillCurrent = activeChildren.get(procId) === child;
      if (stillCurrent) activeChildren.delete(procId);
      const nextStatus: "stopped" | "failed" = code === 0 || signal === "SIGTERM" ? "stopped" : "failed";
      const exitLine = `[exit ${code ?? signal ?? 0}]`;
      if (stillCurrent) appendProcessLog(store, procId, exitLine, nextStatus);
      clearTimeout(waitTimer);
      done();
    });
  });
}

export async function execRealProcessCommand(
  store: ThreePaceStore,
  input: { command: string; processId?: string; cwd?: string; title?: string; threadId?: string | null },
): Promise<{ ok: boolean; output: string; process: BackgroundProcessItem }> {
  const command = input.command.trim();
  if (!command) throw new Error("Command cannot be empty");

  const snap = store.getSnapshot();
  const defaultCwd = snap.mountedFolders[0]?.rootPath ?? store.dataDir;
  const cwd = input.cwd && fs.existsSync(input.cwd) ? path.resolve(input.cwd) : (fs.existsSync(defaultCwd) ? defaultCwd : process.cwd());

  let procId = input.processId;
  if (!procId || !snap.processes.some((p) => p.id === procId)) {
    const created = store.mutate("process_created", (draft) => {
      const bin = command.split(/\s+/)[0] ?? "shell";
      const proc: BackgroundProcessItem = {
        id: procId ?? makeId("proc"),
        threadId: input.threadId ?? null,
        title: input.title ?? `Shell (${bin})`,
        command,
        cwd,
        pid: undefined,
        port: null,
        status: "running",
        logs: [],
        startedAt: Date.now(),
      };
      draft.processes.unshift(proc);
      return proc;
    });
    procId = created.id;
  } else {
    store.mutate("process_updated", (draft) => {
      const existing = draft.processes.find((p) => p.id === procId);
      if (existing) { existing.command = command; existing.cwd = cwd; }
    });
  }

  const output = await spawnIntoProcess(store, procId, command, cwd);
  const finalProc = store.getSnapshot().processes.find((p) => p.id === procId)!;
  return { ok: true, output, process: finalProc };
}

export async function controlRealProcess(
  store: ThreePaceStore,
  processId: string,
  action: "stop" | "restart",
): Promise<{ ok: boolean; process: BackgroundProcessItem }> {
  const snap = store.getSnapshot();
  const proc = snap.processes.find((p) => p.id === processId);
  if (!proc) throw new Error(`Process not found: ${processId}`);

  const child = activeChildren.get(processId);
  if (action === "stop") {
    if (child) killChild(processId, child);
    appendProcessLog(store, processId, `[${new Date().toISOString()}] Process stopped (SIGTERM)`, "stopped");
    return { ok: true, process: store.getSnapshot().processes.find((p) => p.id === processId)! };
  }

  if (child) killChild(processId, child);
  const cwd = fs.existsSync(proc.cwd) ? proc.cwd : process.cwd();
  await spawnIntoProcess(store, processId, proc.command, cwd);
  return { ok: true, process: store.getSnapshot().processes.find((p) => p.id === processId)! };
}

export function stopAllProcesses(): void {
  for (const [id, child] of activeChildren) {
    killChild(id, child);
  }
  activeChildren.clear();
}
