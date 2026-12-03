import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveCliBinary } from "../ai/engines.ts";

const execFileAsync = promisify(execFile);

export type SandboxMode = "worktree_ephemeral" | "isolated_container";
export type ContainerRuntimeKind = "orb" | "docker" | "podman" | "colima";

export interface SandboxSessionItem {
  id: string;
  mode: SandboxMode;
  workDir: string;
  repoDir: string | null;
  gitRoot: string | null;
  isGitWorktree: boolean;
  image: string | null;
  runtime: ContainerRuntimeKind | "worktree_ephemeral";
  loopbackPort: number;
  status: "ready" | "running" | "cleaned";
  createdAt: number;
  lastExecAt: number | null;
}

export interface DetectedContainerRuntime {
  name: ContainerRuntimeKind;
  path: string;
}

export interface SandboxRuntimeDetection {
  gitPath: string | null;
  worktreeAvailable: boolean;
  containerAvailable: boolean;
  preferredRuntime: ContainerRuntimeKind | null;
  preferredRuntimePath: string | null;
  execCli: { bin: string; subcommandPrefix: string[] } | null;
  availableRuntimes: DetectedContainerRuntime[];
  appleContainerDetected: boolean;
  appleContainerPath: string | null;
  appleContainerNote: string | null;
  installGuide: string;
}

export interface LinuxSandboxStatus {
  ok: true;
  tiers: {
    worktree_ephemeral: {
      tier: 1;
      mode: "worktree_ephemeral";
      available: boolean;
      gitPath: string | null;
      detail: string;
    };
    isolated_container: {
      tier: 2;
      mode: "isolated_container";
      available: boolean;
      runtime: ContainerRuntimeKind | null;
      runtimePath: string | null;
      availableRuntimes: DetectedContainerRuntime[];
      appleContainerDetected: boolean;
      appleContainerNote: string | null;
      defaultImage: string;
      installGuide: string;
      detail: string;
    };
  };
  recommendedMode: SandboxMode;
  sessions: SandboxSessionItem[];
}

export interface SandboxExecResult {
  ok: boolean;
  sessionId: string;
  mode: SandboxMode;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  workDir: string;
  loopbackPort: number;
  error?: string;
}

interface InternalSandboxSession extends SandboxSessionItem {
  sandboxRoot: string;
}

const DEFAULT_CONTAINER_IMAGE = "node:22-alpine";
const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
const MAX_EXEC_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const SESSION_ID_RE = /^sbx_[a-zA-Z0-9_-]{4,64}$/;
const IMAGE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,199}$/;

const INSTALL_GUIDE =
  "推荐安装 OrbStack (`brew install --cask orbstack`)、Podman (`brew install podman && podman machine init && podman machine start`) 或 Colima (`brew install colima docker && colima start`) 以解锁 Tier 2 完整 Linux 容器隔离。";

const APPLE_CONTAINER_NOTE =
  "检测到 Apple `container` CLI；当前优先推荐使用 Podman / Colima / OrbStack / Docker，因为它们原生支持按任务动态绑定 127.0.0.1 临时回环端口与标准 OCI `--network=none|bridge` 隔离参数。";

const activeSessions = new Map<string, InternalSandboxSession>();

function getExtraSearchDirs(): string[] {
  const home = os.homedir();
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/opt/podman/bin",
    path.join(home, ".orbstack", "bin"),
    path.join(home, ".docker", "bin"),
    "/usr/bin",
    "/bin",
  ];
}

function resolveExecutable(name: string): string | null {
  const fromEnginePath = resolveCliBinary(name);
  if (fromEnginePath) return fromEnginePath;

  for (const dir of getExtraSearchDirs()) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export function detectSandboxRuntimes(): SandboxRuntimeDetection {
  const gitPath = resolveExecutable("git");
  const orbPath = resolveExecutable("orb");
  const dockerPath = resolveExecutable("docker");
  const podmanPath = resolveExecutable("podman");
  const colimaPath = resolveExecutable("colima");
  const appleContainerPath = resolveExecutable("container");

  const availableRuntimes: DetectedContainerRuntime[] = [];
  if (orbPath) availableRuntimes.push({ name: "orb", path: orbPath });
  if (dockerPath) availableRuntimes.push({ name: "docker", path: dockerPath });
  if (podmanPath) availableRuntimes.push({ name: "podman", path: podmanPath });
  if (colimaPath) availableRuntimes.push({ name: "colima", path: colimaPath });

  const preferred = availableRuntimes[0] ?? null;

  let execCli: { bin: string; subcommandPrefix: string[] } | null = null;
  if (preferred) {
    if (preferred.name === "podman") {
      execCli = { bin: preferred.path, subcommandPrefix: [] };
    } else if (preferred.name === "docker") {
      execCli = { bin: preferred.path, subcommandPrefix: [] };
    } else if (preferred.name === "orb") {
      if (dockerPath) {
        execCli = { bin: dockerPath, subcommandPrefix: [] };
      } else if (podmanPath) {
        execCli = { bin: podmanPath, subcommandPrefix: [] };
      } else {
        execCli = { bin: orbPath!, subcommandPrefix: [] };
      }
    } else if (preferred.name === "colima") {
      if (dockerPath) {
        execCli = { bin: dockerPath, subcommandPrefix: [] };
      } else {
        execCli = { bin: colimaPath!, subcommandPrefix: ["nerdctl"] };
      }
    }
  }

  return {
    gitPath,
    worktreeAvailable: Boolean(gitPath),
    containerAvailable: Boolean(preferred && execCli),
    preferredRuntime: preferred?.name ?? null,
    preferredRuntimePath: preferred?.path ?? null,
    execCli,
    availableRuntimes,
    appleContainerDetected: Boolean(appleContainerPath),
    appleContainerPath,
    appleContainerNote: appleContainerPath ? APPLE_CONTAINER_NOTE : null,
    installGuide: INSTALL_GUIDE,
  };
}

function toPublicSession(session: InternalSandboxSession): SandboxSessionItem {
  return {
    id: session.id,
    mode: session.mode,
    workDir: session.workDir,
    repoDir: session.repoDir,
    gitRoot: session.gitRoot,
    isGitWorktree: session.isGitWorktree,
    image: session.image,
    runtime: session.runtime,
    loopbackPort: session.loopbackPort,
    status: session.status,
    createdAt: session.createdAt,
    lastExecAt: session.lastExecAt,
  };
}

export function getLinuxSandboxStatus(): LinuxSandboxStatus {
  const detected = detectSandboxRuntimes();
  const runtimeLabel = detected.preferredRuntime ?? "container";
  const sessions = Array.from(activeSessions.values())
    .filter((s) => s.status !== "cleaned")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toPublicSession);

  return {
    ok: true,
    tiers: {
      worktree_ephemeral: {
        tier: 1,
        mode: "worktree_ephemeral",
        available: detected.worktreeAvailable,
        gitPath: detected.gitPath,
        detail: detected.worktreeAvailable
          ? "零依赖轻量隔离已就绪：按任务创建独立 Git Worktree 与临时回环端口，任务结束后自动清理"
          : "未检测到 git 可执行文件，无法创建 Git Worktree 沙箱",
      },
      isolated_container: {
        tier: 2,
        mode: "isolated_container",
        available: detected.containerAvailable,
        runtime: detected.preferredRuntime,
        runtimePath: detected.preferredRuntimePath,
        availableRuntimes: detected.availableRuntimes,
        appleContainerDetected: detected.appleContainerDetected,
        appleContainerNote: detected.appleContainerNote,
        defaultImage: DEFAULT_CONTAINER_IMAGE,
        installGuide: detected.installGuide,
        detail: detected.containerAvailable
          ? `已就绪 · ${runtimeLabel} Linux 容器隔离（支持 --network=none|bridge 与独立工作区挂载）`
          : detected.appleContainerDetected
            ? "未检测到 OrbStack / Docker / Podman / Colima（已检测到 Apple container CLI，但推荐使用支持动态回环端口绑定的 OCI 引擎）"
            : "未检测到 OrbStack / Docker / Podman / Colima，安装后可解锁完整 Linux 容器隔离",
      },
    },
    recommendedMode: detected.containerAvailable ? "isolated_container" : "worktree_ephemeral",
    sessions,
  };
}

export function allocateEphemeralLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("无法分配临时回环端口")));
        return;
      }
      const { port } = addr;
      srv.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

function getSandboxRoot(dataDir?: string): string {
  const base = dataDir && dataDir.trim() ? path.resolve(dataDir.trim()) : path.join(os.tmpdir(), "3pace-sandbox-data");
  return path.join(base, "sandboxes");
}

function isPathInside(childPath: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

async function resolveGitRepoRoot(gitPath: string, repoDir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(gitPath, ["-C", repoDir, "rev-parse", "--show-toplevel"], {
      timeout: 5_000,
      encoding: "utf8",
    });
    const root = stdout.trim();
    if (!root) return null;
    // Verify the repo has at least one commit so `git worktree add --detach` succeeds
    await execFileAsync(gitPath, ["-C", root, "rev-parse", "--verify", "HEAD"], {
      timeout: 5_000,
      encoding: "utf8",
    });
    return root;
  } catch {
    return null;
  }
}

function copyNonGitWorkspace(sourceDir: string, targetDir: string): void {
  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(sourceDir, targetDir, {
    recursive: true,
    dereference: false,
    filter: (src) => {
      const base = path.basename(src);
      return base !== ".git" && base !== "node_modules";
    },
  });
}

export async function createSandboxSession(options?: {
  mode?: SandboxMode;
  repoDir?: string;
  image?: string;
  dataDir?: string;
}): Promise<SandboxSessionItem> {
  const detected = detectSandboxRuntimes();
  const mode: SandboxMode = options?.mode ?? (detected.containerAvailable ? "isolated_container" : "worktree_ephemeral");

  if (mode !== "worktree_ephemeral" && mode !== "isolated_container") {
    throw new Error(`不支持的沙箱模式: ${String(mode)}`);
  }

  if (mode === "isolated_container" && !detected.containerAvailable) {
    throw new Error(`未检测到可用的 Linux 容器引擎 (OrbStack / Docker / Podman / Colima)。${detected.installGuide}`);
  }

  let resolvedImage: string | null = null;
  if (mode === "isolated_container") {
    const candidateImage = typeof options?.image === "string" && options.image.trim()
      ? options.image.trim()
      : DEFAULT_CONTAINER_IMAGE;
    if (!IMAGE_NAME_RE.test(candidateImage)) {
      throw new Error(`无效的容器镜像名称: ${candidateImage}`);
    }
    resolvedImage = candidateImage;
  }

  let resolvedRepoDir: string | null = null;
  if (typeof options?.repoDir === "string" && options.repoDir.trim()) {
    const candidate = path.resolve(options.repoDir.trim());
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
      throw new Error(`工作目录不存在或不是目录: ${candidate}`);
    }
    resolvedRepoDir = candidate;
  }

  const sandboxRoot = getSandboxRoot(options?.dataDir);
  fs.mkdirSync(sandboxRoot, { recursive: true });

  const id = `sbx_${crypto.randomBytes(6).toString("hex")}`;
  const workDir = path.join(sandboxRoot, id);
  const loopbackPort = await allocateEphemeralLoopbackPort();

  let gitRoot: string | null = null;
  let isGitWorktree = false;

  try {
    if (resolvedRepoDir && detected.gitPath) {
      gitRoot = await resolveGitRepoRoot(detected.gitPath, resolvedRepoDir);
    }

    if (gitRoot && detected.gitPath) {
      await execFileAsync(
        detected.gitPath,
        ["-C", gitRoot, "worktree", "add", "--detach", "--force", workDir, "HEAD"],
        { timeout: 20_000, encoding: "utf8" },
      );
      isGitWorktree = true;
    } else if (resolvedRepoDir) {
      copyNonGitWorkspace(resolvedRepoDir, workDir);
    } else {
      fs.mkdirSync(workDir, { recursive: true });
    }
  } catch (err) {
    try {
      if (isPathInside(workDir, sandboxRoot)) {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  const session: InternalSandboxSession = {
    id,
    mode,
    workDir,
    repoDir: resolvedRepoDir,
    gitRoot,
    isGitWorktree,
    image: resolvedImage,
    runtime: mode === "isolated_container" ? detected.preferredRuntime! : "worktree_ephemeral",
    loopbackPort,
    status: "ready",
    createdAt: Date.now(),
    lastExecAt: null,
    sandboxRoot,
  };

  activeSessions.set(id, session);
  return toPublicSession(session);
}

export async function execInSandbox(
  sessionId: string,
  command: string,
  opts?: {
    allowNetwork?: boolean;
    timeoutMs?: number;
    env?: Record<string, string>;
  },
): Promise<SandboxExecResult> {
  if (!SESSION_ID_RE.test(sessionId)) {
    throw new Error(`无效的沙箱会话 ID: ${sessionId}`);
  }
  const session = activeSessions.get(sessionId);
  if (!session || session.status === "cleaned") {
    throw new Error(`沙箱会话不存在或已清理: ${sessionId}`);
  }
  if (typeof command !== "string" || !command.trim()) {
    throw new Error("command 不能为空");
  }

  const timeoutMs = Math.max(
    1_000,
    Math.min(MAX_EXEC_TIMEOUT_MS, Math.round(opts?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS)),
  );
  const allowNetwork = opts?.allowNetwork === true;
  const startedAt = Date.now();
  session.status = "running";
  session.lastExecAt = startedAt;

  try {
    if (session.mode === "worktree_ephemeral") {
      const shellBin = process.platform === "win32" ? "cmd" : "/bin/sh";
      const shellArgs = process.platform === "win32" ? ["/c", command] : ["-lc", command];
      try {
        const { stdout, stderr } = await execFileAsync(shellBin, shellArgs, {
          cwd: session.workDir,
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          encoding: "utf8",
          env: {
            ...process.env,
            ...(opts?.env ?? {}),
            PORT: String(session.loopbackPort),
            SANDBOX_PORT: String(session.loopbackPort),
            THREE_PACE_SANDBOX_ID: session.id,
            THREE_PACE_SANDBOX_MODE: session.mode,
            THREE_PACE_SANDBOX_PORT: String(session.loopbackPort),
          },
        });
        return {
          ok: true,
          sessionId: session.id,
          mode: session.mode,
          exitCode: 0,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          timedOut: false,
          durationMs: Date.now() - startedAt,
          workDir: session.workDir,
          loopbackPort: session.loopbackPort,
        };
      } catch (err) {
        const execErr = err as {
          code?: number | string;
          killed?: boolean;
          signal?: string | null;
          stdout?: string;
          stderr?: string;
          message?: string;
        };
        const timedOut = Boolean(execErr.killed && execErr.signal === "SIGTERM");
        const exitCode = typeof execErr.code === "number" ? execErr.code : null;
        return {
          ok: false,
          sessionId: session.id,
          mode: session.mode,
          exitCode,
          stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
          stderr: typeof execErr.stderr === "string" ? execErr.stderr : (execErr.message ?? String(err)),
          timedOut,
          durationMs: Date.now() - startedAt,
          workDir: session.workDir,
          loopbackPort: session.loopbackPort,
          error: timedOut ? "sandbox_exec_timeout" : "sandbox_exec_failed",
        };
      }
    }

    // Tier 2: isolated_container
    const detected = detectSandboxRuntimes();
    if (!detected.containerAvailable || !detected.execCli) {
      return {
        ok: false,
        sessionId: session.id,
        mode: session.mode,
        exitCode: null,
        stdout: "",
        stderr: `未检测到可用的 Linux 容器引擎。${detected.installGuide}`,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        workDir: session.workDir,
        loopbackPort: session.loopbackPort,
        error: "container_runtime_unavailable",
      };
    }

    const image = session.image || DEFAULT_CONTAINER_IMAGE;
    const args: string[] = [
      ...detected.execCli.subcommandPrefix,
      "run",
      "--rm",
      "--network",
      allowNetwork ? "bridge" : "none",
      "-v",
      `${session.workDir}:/workspace`,
      "-w",
      "/workspace",
      "-e",
      `PORT=${session.loopbackPort}`,
      "-e",
      `SANDBOX_PORT=${session.loopbackPort}`,
      "-e",
      `THREE_PACE_SANDBOX_ID=${session.id}`,
    ];

    if (opts?.env) {
      for (const [k, v] of Object.entries(opts.env)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
          args.push("-e", `${k}=${v}`);
        }
      }
    }

    if (allowNetwork) {
      args.push("-p", `127.0.0.1:${session.loopbackPort}:${session.loopbackPort}`);
    }

    args.push(image, "sh", "-lc", command);

    try {
      const { stdout, stderr } = await execFileAsync(detected.execCli.bin, args, {
        cwd: session.workDir,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: "utf8",
      });
      return {
        ok: true,
        sessionId: session.id,
        mode: session.mode,
        exitCode: 0,
        stdout: stdout ?? "",
        stderr: stderr ?? "",
        timedOut: false,
        durationMs: Date.now() - startedAt,
        workDir: session.workDir,
        loopbackPort: session.loopbackPort,
      };
    } catch (err) {
      const execErr = err as {
        code?: number | string;
        killed?: boolean;
        signal?: string | null;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      const timedOut = Boolean(execErr.killed && execErr.signal === "SIGTERM");
      const exitCode = typeof execErr.code === "number" ? execErr.code : null;
      return {
        ok: false,
        sessionId: session.id,
        mode: session.mode,
        exitCode,
        stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
        stderr: typeof execErr.stderr === "string" ? execErr.stderr : (execErr.message ?? String(err)),
        timedOut,
        durationMs: Date.now() - startedAt,
        workDir: session.workDir,
        loopbackPort: session.loopbackPort,
        error: timedOut ? "sandbox_exec_timeout" : "sandbox_exec_failed",
      };
    }
  } finally {
    if (session.status === "running") {
      session.status = "ready";
    }
  }
}

export async function runOneShotInSandbox(options: {
  mode?: SandboxMode;
  repoDir?: string;
  image?: string;
  command: string;
  allowNetwork?: boolean;
  timeoutMs?: number;
  dataDir?: string;
  env?: Record<string, string>;
}): Promise<SandboxExecResult> {
  const session = await createSandboxSession({
    mode: options.mode,
    repoDir: options.repoDir,
    image: options.image,
    dataDir: options.dataDir,
  });
  try {
    return await execInSandbox(session.id, options.command, {
      allowNetwork: options.allowNetwork,
      timeoutMs: options.timeoutMs,
      env: options.env,
    });
  } finally {
    await cleanupSandboxSession(session.id).catch(() => {});
  }
}

export async function cleanupSandboxSession(
  sessionId: string,
): Promise<{ ok: true; sessionId: string; removed: boolean }> {
  if (!SESSION_ID_RE.test(sessionId)) {
    return { ok: true, sessionId, removed: false };
  }
  const session = activeSessions.get(sessionId);
  if (!session) {
    return { ok: true, sessionId, removed: false };
  }

  activeSessions.delete(sessionId);
  session.status = "cleaned";

  const gitPath = resolveExecutable("git");
  if (session.isGitWorktree && session.gitRoot && gitPath) {
    try {
      await execFileAsync(gitPath, ["-C", session.gitRoot, "worktree", "remove", "--force", session.workDir], {
        timeout: 15_000,
      });
    } catch {
      // Fallback to fs.rmSync + git worktree prune below
    }
  }

  try {
    if (isPathInside(session.workDir, session.sandboxRoot)) {
      fs.rmSync(session.workDir, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }

  if (session.isGitWorktree && session.gitRoot && gitPath) {
    try {
      await execFileAsync(gitPath, ["-C", session.gitRoot, "worktree", "prune"], { timeout: 5_000 });
    } catch {
      // ignore
    }
  }

  return { ok: true, sessionId, removed: true };
}

export async function cleanupAllSandboxes(): Promise<{ ok: true; cleanedCount: number }> {
  const ids = Array.from(activeSessions.keys());
  let cleanedCount = 0;
  for (const id of ids) {
    const res = await cleanupSandboxSession(id);
    if (res.removed) cleanedCount += 1;
  }
  return { ok: true, cleanedCount };
}
