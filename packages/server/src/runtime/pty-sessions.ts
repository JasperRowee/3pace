import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { isProtectedAppBundlePath } from "../fs-ops.ts";

const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const SWEEP_INTERVAL_MS = 60 * 1000;
const MAX_CHUNKS_PER_SESSION = 1200;
const MAX_BUFFER_BYTES_PER_SESSION = 512 * 1024;
const MAX_CONCURRENT_SESSIONS = 24;
export const PTY_RESIZE_MIN = 2;
export const PTY_RESIZE_MAX = 1000;

export interface TerminalOutputChunk {
  seq: number;
  stream: "stdout" | "stderr" | "system";
  data: string;
  at: number;
}

export interface TerminalSessionSummary {
  id: string;
  cwd: string;
  alive: boolean;
  exitCode: number | null;
  cols: number;
  rows: number;
  createdAt: number;
  lastActivityAt: number;
  latestSeq: number;
}

/** Live subscriber of a session's output (one per connected `/stream` client). */
export interface TerminalStreamListener {
  onChunk(chunk: TerminalOutputChunk): void;
  onExit(info: { exitCode: number | null; closed: boolean }): void;
}

interface InternalTerminalSession {
  id: string;
  cwd: string;
  cols: number;
  rows: number;
  createdAt: number;
  lastActivityAt: number;
  alive: boolean;
  exitCode: number | null;
  child: ChildProcessWithoutNullStreams;
  /** fd 3 of the python pty bridge: accepts `R <cols> <rows>\n` winsize commands. */
  control: Writable | null;
  listeners: Set<TerminalStreamListener>;
  chunks: TerminalOutputChunk[];
  bufferedBytes: number;
  latestSeq: number;
}

const sessions = new Map<string, InternalTerminalSession>();
let sweepTimer: ReturnType<typeof setInterval> | null = null;

function ensureSweepTimer(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, session] of sessions.entries()) {
      if (now - session.lastActivityAt > IDLE_TIMEOUT_MS) {
        closeTerminalSession(id);
      }
    }
    if (sessions.size === 0 && sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
  }, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

function appendChunk(
  session: InternalTerminalSession,
  stream: "stdout" | "stderr" | "system",
  data: string,
): void {
  if (!data) return;
  const seq = ++session.latestSeq;
  const bytes = Buffer.byteLength(data, "utf8");
  session.chunks.push({ seq, stream, data, at: Date.now() });
  session.bufferedBytes += bytes;
  session.lastActivityAt = Date.now();
  const chunk = session.chunks[session.chunks.length - 1]!;
  for (const listener of [...session.listeners]) {
    try {
      listener.onChunk(chunk);
    } catch {
      session.listeners.delete(listener);
    }
  }

  while (
    session.chunks.length > MAX_CHUNKS_PER_SESSION ||
    (session.bufferedBytes > MAX_BUFFER_BYTES_PER_SESSION && session.chunks.length > 1)
  ) {
    const dropped = session.chunks.shift();
    if (dropped) {
      session.bufferedBytes = Math.max(0, session.bufferedBytes - Buffer.byteLength(dropped.data, "utf8"));
    }
  }
}

function summarizeSession(session: InternalTerminalSession): TerminalSessionSummary {
  return {
    id: session.id,
    cwd: session.cwd,
    alive: session.alive,
    exitCode: session.exitCode,
    cols: session.cols,
    rows: session.rows,
    createdAt: session.createdAt,
    lastActivityAt: session.lastActivityAt,
    latestSeq: session.latestSeq,
  };
}

const PYTHON_PTY_BRIDGE = [
  "import fcntl, os, pty, select, signal, struct, sys, termios",
  "cols = int(os.environ.get('COLUMNS', '120'))",
  "rows = int(os.environ.get('LINES', '32'))",
  "shell = os.environ.get('THREEPACE_PTY_SHELL', '/bin/zsh')",
  "pid, fd = pty.fork()",
  "if pid == 0:",
  "    os.execvp(shell, [shell, '-i'])",
  "try:",
  "    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))",
  "except Exception:",
  "    pass",
  "stdin_fd = sys.stdin.fileno()",
  "stdout_fd = sys.stdout.fileno()",
  "ctl_fd = 3 if os.environ.get('THREEPACE_PTY_CTL_FD') == '3' else None",
  "ctl_buf = b''",
  "def handle_term(signum, frame):",
  "    try: os.kill(pid, signal.SIGTERM)",
  "    except Exception: pass",
  "    sys.exit(0)",
  "signal.signal(signal.SIGTERM, handle_term)",
  "while True:",
  "    watch = [fd, stdin_fd] + ([ctl_fd] if ctl_fd is not None else [])",
  "    r, _, _ = select.select(watch, [], [], 0.2)",
  "    if ctl_fd is not None and ctl_fd in r:",
  "        try:",
  "            got = os.read(ctl_fd, 1024)",
  "        except OSError:",
  "            got = b''",
  "        if not got:",
  "            ctl_fd = None",
  "        else:",
  "            ctl_buf += got",
  "            while b'\\n' in ctl_buf:",
  "                line, ctl_buf = ctl_buf.split(b'\\n', 1)",
  "                parts = line.split()",
  "                if len(parts) == 3 and parts[0] == b'R':",
  "                    try:",
  "                        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', int(parts[2]), int(parts[1]), 0, 0))",
  "                    except Exception:",
  "                        pass",
  "    if fd in r:",
  "        try:",
  "            data = os.read(fd, 4096)",
  "            if not data: break",
  "            os.write(stdout_fd, data)",
  "        except OSError:",
  "            break",
  "    if stdin_fd in r:",
  "        try:",
  "            data = os.read(stdin_fd, 4096)",
  "            if not data: break",
  "            os.write(fd, data)",
  "        except OSError:",
  "            break",
  "    wpid, _ = os.waitpid(pid, os.WNOHANG)",
  "    if wpid == pid:",
  "        break",
].join("\n");

let cachedPython3Binary: string | null | undefined;

function hasMacOsCommandLineTools(): boolean {
  if (process.platform !== "darwin") return true;
  try {
    execFileSync("/usr/bin/xcode-select", ["-p"], { timeout: 1500, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function resolvePython3Binary(): string | null {
  if (cachedPython3Binary !== undefined) return cachedPython3Binary;
  const candidates = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"];
  let macCltChecked = false;
  let macCltAvailable = false;

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    // On macOS without Command Line Tools, invoking /usr/bin/python3 triggers an Apple CLT GUI popup!
    if (process.platform === "darwin" && candidate === "/usr/bin/python3") {
      if (!macCltChecked) {
        macCltAvailable = hasMacOsCommandLineTools();
        macCltChecked = true;
      }
      if (!macCltAvailable) continue;
    }
    try {
      execFileSync(candidate, ["-c", "import pty"], { timeout: 1500, stdio: "ignore" });
      cachedPython3Binary = candidate;
      return candidate;
    } catch {
      // Try next candidate
    }
  }
  cachedPython3Binary = null;
  return null;
}

function resolveShellSpawnSpec(): { command: string; args: string[]; shell: string; ptyBridge: boolean } {
  if (process.platform === "win32") {
    const shell = process.env.ComSpec || "cmd.exe";
    return { command: shell, args: [], shell, ptyBridge: false };
  }
  const shell =
    process.platform === "darwin"
      ? (fs.existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh")
      : (fs.existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh");

  const python3 = resolvePython3Binary();
  if (python3) {
    return {
      command: python3,
      args: ["-u", "-c", PYTHON_PTY_BRIDGE],
      shell,
      ptyBridge: true,
    };
  }
  return { command: shell, args: [], shell, ptyBridge: false };
}

export function listTerminalSessions(): { ok: true; sessions: TerminalSessionSummary[] } {
  return {
    ok: true,
    sessions: [...sessions.values()].map(summarizeSession),
  };
}

export function createTerminalSession(input?: {
  cwd?: string;
  cols?: number;
  rows?: number;
}): {
  ok: boolean;
  status?: number;
  id?: string;
  cwd?: string;
  alive?: boolean;
  createdAt?: number;
  cols?: number;
  rows?: number;
  error?: string;
} {
  if (sessions.size >= MAX_CONCURRENT_SESSIONS) {
    return {
      ok: false,
      status: 429,
      error: `已达到同时运行的交互式终端会话上限 (${MAX_CONCURRENT_SESSIONS})，请关闭不再使用的会话后重试`,
    };
  }

  const rawCwd = typeof input?.cwd === "string" && input.cwd.trim() ? input.cwd.trim() : os.homedir();
  const resolvedCwd = path.resolve(rawCwd);

  if (isProtectedAppBundlePath(resolvedCwd)) {
    return {
      ok: false,
      status: 403,
      error: "禁止在只读应用包 /Applications/3pace.app 目录内启动交互式终端",
    };
  }

  if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
    return {
      ok: false,
      status: 400,
      error: `工作目录不存在或不是目录: ${resolvedCwd}`,
    };
  }

  const cols =
    typeof input?.cols === "number" && Number.isFinite(input.cols)
      ? Math.max(20, Math.min(400, Math.round(input.cols)))
      : 120;
  const rows =
    typeof input?.rows === "number" && Number.isFinite(input.rows)
      ? Math.max(5, Math.min(200, Math.round(input.rows)))
      : 32;

  const { command, args, shell, ptyBridge } = resolveShellSpawnSpec();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    COLUMNS: String(cols),
    LINES: String(rows),
    LANG: process.env.LANG || "en_US.UTF-8",
    THREEPACE_PTY_SHELL: shell,
    // Disable zsh's partial-line `%` marker & RPS1 clutter for cleaner terminal output
    PROMPT_EOL_MARK: "",
    ...(ptyBridge ? { THREEPACE_PTY_CTL_FD: "3" } : {}),
  };

  // The python bridge gets an extra pipe on fd 3 as its winsize control channel (see resizeTerminalSession).
  const child = spawn(command, args, {
    cwd: resolvedCwd,
    env,
    stdio: ptyBridge ? ["pipe", "pipe", "pipe", "pipe"] : "pipe",
  }) as ChildProcessWithoutNullStreams;
  const control = ptyBridge ? ((child.stdio[3] as Writable | null | undefined) ?? null) : null;
  control?.on("error", () => {
    // bridge gone — resize becomes a no-op
  });

  const now = Date.now();
  const id = `pty_${crypto.randomBytes(6).toString("hex")}`;
  const session: InternalTerminalSession = {
    id,
    cwd: resolvedCwd,
    cols,
    rows,
    createdAt: now,
    lastActivityAt: now,
    alive: true,
    exitCode: null,
    child,
    control,
    listeners: new Set(),
    chunks: [],
    bufferedBytes: 0,
    latestSeq: 0,
  };

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  child.stdout.on("data", (chunk: string) => {
    appendChunk(session, "stdout", chunk);
  });

  child.stderr.on("data", (chunk: string) => {
    appendChunk(session, "stderr", chunk);
  });

  child.on("error", (err) => {
    session.alive = false;
    appendChunk(session, "system", `\r\n[terminal error: ${err.message}]\r\n`);
  });

  child.on("close", (code) => {
    session.alive = false;
    session.exitCode = typeof code === "number" ? code : 0;
    session.lastActivityAt = Date.now();
    notifyExit(session, false);
  });

  sessions.set(id, session);
  ensureSweepTimer();

  return {
    ok: true,
    id: session.id,
    cwd: session.cwd,
    alive: session.alive,
    createdAt: session.createdAt,
    cols: session.cols,
    rows: session.rows,
  };
}

export function writeTerminalSession(
  id: string,
  data: string,
): { ok: boolean; status?: number; id?: string; alive?: boolean; error?: string } {
  const session = sessions.get(id);
  if (!session) {
    return { ok: false, status: 404, error: "terminal_session_not_found" };
  }
  if (!session.alive || !session.child.stdin.writable) {
    return { ok: false, status: 409, error: "terminal_session_exited" };
  }
  session.lastActivityAt = Date.now();
  session.child.stdin.write(data);
  return { ok: true, id: session.id, alive: session.alive };
}

export function signalTerminalSession(
  id: string,
  signal: "SIGINT" | "SIGTERM",
): { ok: boolean; status?: number; id?: string; alive?: boolean; signal?: string; error?: string } {
  const session = sessions.get(id);
  if (!session) {
    return { ok: false, status: 404, error: "terminal_session_not_found" };
  }
  session.lastActivityAt = Date.now();

  if (signal === "SIGINT") {
    if (session.alive && session.child.stdin.writable) {
      // Send Ctrl+C over PTY so the foreground job is interrupted without killing the interactive shell
      session.child.stdin.write("\x03");
    } else if (session.alive) {
      try {
        session.child.kill("SIGINT");
      } catch {
        // ignore if already dead
      }
    }
    return { ok: true, id: session.id, alive: session.alive, signal: "SIGINT" };
  }

  if (signal === "SIGTERM") {
    try {
      session.child.kill("SIGTERM");
    } catch {
      // ignore if already dead
    }
    return { ok: true, id: session.id, alive: session.alive, signal: "SIGTERM" };
  }

  return { ok: false, status: 400, error: "unsupported_signal" };
}

export function readTerminalOutput(
  id: string,
  sinceSeq = 0,
): {
  ok: boolean;
  status?: number;
  id?: string;
  cwd?: string;
  alive?: boolean;
  exitCode?: number | null;
  chunks?: TerminalOutputChunk[];
  latestSeq?: number;
  error?: string;
} {
  const session = sessions.get(id);
  if (!session) {
    return { ok: false, status: 404, error: "terminal_session_not_found" };
  }
  session.lastActivityAt = Date.now();
  const minSeq = Number.isFinite(sinceSeq) && sinceSeq > 0 ? Math.floor(sinceSeq) : 0;
  const chunks = minSeq > 0 ? session.chunks.filter((c) => c.seq > minSeq) : [...session.chunks];
  return {
    ok: true,
    id: session.id,
    cwd: session.cwd,
    alive: session.alive,
    exitCode: session.exitCode,
    chunks,
    latestSeq: session.latestSeq,
  };
}

export function closeTerminalSession(id: string): { ok: boolean; status?: number; closed?: boolean; error?: string } {
  const session = sessions.get(id);
  if (!session) {
    return { ok: false, status: 404, error: "terminal_session_not_found" };
  }
  sessions.delete(id);
  notifyExit(session, true);
  if (session.alive) {
    try {
      session.child.stdin.end();
    } catch {
      // ignore
    }
    try {
      session.child.kill("SIGTERM");
    } catch {
      // ignore
    }
    const killTimer = setTimeout(() => {
      if (session.alive) {
        try {
          session.child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }, 1500);
    killTimer.unref?.();
  }
  return { ok: true, closed: true };
}

export function closeAllTerminalSessions(): void {
  for (const id of [...sessions.keys()]) {
    closeTerminalSession(id);
  }
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

function notifyExit(session: InternalTerminalSession, closed: boolean): void {
  const listeners = [...session.listeners];
  session.listeners.clear();
  for (const listener of listeners) {
    try {
      listener.onExit({ exitCode: session.exitCode, closed });
    } catch {
      // a broken subscriber must not affect the others
    }
  }
}

export interface TerminalReplayPlan {
  /** true when the client's `after` is not contiguous with the ring buffer (evicted or ahead): it must clear and replay. */
  reset: boolean;
  firstSeq: number;
  latestSeq: number;
  chunks: TerminalOutputChunk[];
}

/** Pure resume planner: which buffered chunks a client that has seen everything up to `after` must receive. */
export function planTerminalReplay(chunks: readonly TerminalOutputChunk[], latestSeq: number, after: number): TerminalReplayPlan {
  const firstSeq = chunks.length ? chunks[0]!.seq : latestSeq + 1;
  const from = Number.isFinite(after) && after > 0 ? Math.floor(after) : 0;
  const gap = from > 0 && (from < firstSeq - 1 || from > latestSeq);
  if (from === 0 || gap) return { reset: gap, firstSeq, latestSeq, chunks: [...chunks] };
  return { reset: false, firstSeq, latestSeq, chunks: chunks.filter((c) => c.seq > from) };
}

/**
 * Atomically snapshot the replay for `after` and attach a live listener (no output can slip in between).
 * If the session has already exited, no listener is attached and `alive` is false.
 */
export function subscribeTerminalOutput(
  id: string,
  after: number,
  listener: TerminalStreamListener,
):
  | { ok: false; status: number; error: string }
  | { ok: true; plan: TerminalReplayPlan; alive: boolean; exitCode: number | null; cols: number; rows: number; unsubscribe: () => void } {
  const session = sessions.get(id);
  if (!session) return { ok: false, status: 404, error: "terminal_session_not_found" };
  session.lastActivityAt = Date.now();
  const plan = planTerminalReplay(session.chunks, session.latestSeq, after);
  if (session.alive) session.listeners.add(listener);
  return {
    ok: true,
    plan,
    alive: session.alive,
    exitCode: session.exitCode,
    cols: session.cols,
    rows: session.rows,
    unsubscribe: () => {
      session.listeners.delete(listener);
    },
  };
}

/** Diagnostics/tests: number of attached stream listeners (0 for unknown sessions). */
export function getTerminalStreamListenerCount(id: string): number {
  return sessions.get(id)?.listeners.size ?? 0;
}

function parseWinsizeDim(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < PTY_RESIZE_MIN || value > PTY_RESIZE_MAX) return null;
  return value;
}

/** Resize a running PTY. `applied` is false when there is no real pty (plain-pipe fallback). */
export function resizeTerminalSession(
  id: string,
  colsInput: unknown,
  rowsInput: unknown,
): { ok: boolean; status?: number; id?: string; cols?: number; rows?: number; applied?: boolean; error?: string } {
  const cols = parseWinsizeDim(colsInput);
  const rows = parseWinsizeDim(rowsInput);
  const session = sessions.get(id);
  if (!session) return { ok: false, status: 404, error: "terminal_session_not_found" };
  if (cols === null || rows === null) {
    return {
      ok: false,
      status: 400,
      error: `cols/rows must be integers in ${PTY_RESIZE_MIN}..${PTY_RESIZE_MAX}`,
    };
  }
  if (!session.alive) return { ok: false, status: 409, error: "terminal_session_exited" };
  session.lastActivityAt = Date.now();
  session.cols = cols;
  session.rows = rows;
  let applied = false;
  if (session.control?.writable) {
    try {
      session.control.write(`R ${cols} ${rows}\n`);
      applied = true;
    } catch {
      applied = false;
    }
  }
  return { ok: true, id: session.id, cols, rows, applied };
}
