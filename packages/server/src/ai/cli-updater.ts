import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ThreePaceStore } from "../db.ts";
import {
  clearLocalModelsCache,
  discoverModelsForEngine,
  invalidateLiveQuotaCache,
  resolveUserShellPath,
} from "./engines.ts";
import { resolveNodeBinaryForChild } from "./mcp-bridge.ts";
import { getActiveAiRunCount, listActiveAiRuns } from "./runner.ts";

export type ManagedCliId = "codex" | "claude";
export type CliInstallMethod = "homebrew" | "npm" | "unknown";
export type CliUpdateResultStatus =
  | "up_to_date"
  | "update_available"
  | "upgraded"
  | "unchanged"
  | "deferred_busy"
  | "not_installed"
  | "error";

export interface ManagedCliSpec {
  id: ManagedCliId;
  displayName: string;
  binary: string;
  npmPackage: string;
  defaultBrewFormula: string;
}

export const MANAGED_CLIS: ReadonlyArray<ManagedCliSpec> = [
  {
    id: "codex",
    displayName: "Codex CLI",
    binary: "codex",
    npmPackage: "@openai/codex",
    defaultBrewFormula: "codex",
  },
  {
    id: "claude",
    displayName: "Claude Code CLI",
    binary: "claude",
    npmPackage: "@anthropic-ai/claude-code",
    defaultBrewFormula: "claude-code",
  },
];

export interface CliPerToolState {
  cli: ManagedCliId;
  packageName: string;
  binaryPath: string | null;
  realPath: string | null;
  current: string | null;
  latest: string | null;
  method: CliInstallMethod;
  updateAvailable: boolean;
  lastResult: CliUpdateResultStatus | null;
  lastMessage: string | null;
  lastUpdatedAt: number | null;
}

export interface CliUpdaterPersistedState {
  enabled: boolean;
  lastCheckAt: number | null;
  perCli: Record<ManagedCliId, CliPerToolState>;
}

export interface CliUpdaterStatus extends CliUpdaterPersistedState {
  checking: boolean;
  upgrading: boolean;
  deferredUntil: number | null;
  deferredAttempts: number;
  activeAiRuns: number;
}

export interface CliUpgradeSummary {
  deferred: boolean;
  reason?: string;
  activeRuns: number;
  upgraded: ManagedCliId[];
  errors: Array<{ cli: ManagedCliId; error: string }>;
  status: CliUpdaterStatus;
}

export interface ExecCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CliUpdaterDeps {
  execCommand?: (
    command: string,
    args: string[],
    options?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
  ) => Promise<ExecCommandResult>;
  realpathSync?: (filePath: string) => string;
  getActiveAiRunCount?: () => number;
  refreshModelCache?: (upgradedClis: ManagedCliId[]) => void | Promise<void>;
  now?: () => number;
  startupDelayMs?: number;
  checkIntervalMs?: number;
  deferRetryIntervalMs?: number;
  deferMaxWindowMs?: number;
}

const DEFAULT_STARTUP_DELAY_MS = 30_000;
const DEFAULT_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_DEFER_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_DEFER_MAX_WINDOW_MS = 60 * 60 * 1000;
const VERSION_CMD_TIMEOUT_MS = 15_000;
const UPGRADE_CMD_TIMEOUT_MS = 5 * 60 * 1000;

export function getCliUpdaterStatePath(dataDir: string): string {
  return path.join(dataDir, "cli-updater.json");
}

function makeDefaultPerCli(spec: ManagedCliSpec): CliPerToolState {
  return {
    cli: spec.id,
    packageName: spec.npmPackage,
    binaryPath: null,
    realPath: null,
    current: null,
    latest: null,
    method: "unknown",
    updateAvailable: false,
    lastResult: null,
    lastMessage: null,
    lastUpdatedAt: null,
  };
}

function makeDefaultState(): CliUpdaterPersistedState {
  return {
    enabled: true,
    lastCheckAt: null,
    perCli: {
      codex: makeDefaultPerCli(MANAGED_CLIS[0]!),
      claude: makeDefaultPerCli(MANAGED_CLIS[1]!),
    },
  };
}

export function extractSemver(raw: string): string | null {
  const match = raw.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return match?.[1] ?? null;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "0.0.0", pre = ""] = v.trim().replace(/^v/i, "").split("-", 2);
    const parts = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { major: parts[0] ?? 0, minor: parts[1] ?? 0, patch: parts[2] ?? 0, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

const MANAGED_NPM_PACKAGES: ReadonlyArray<string> = MANAGED_CLIS.map((spec) => spec.npmPackage);

export function detectInstallMethodFromPath(
  realPath: string | null,
  expectedNpmPackage?: string,
): CliInstallMethod {
  if (!realPath) return "unknown";
  const normalized = realPath.replace(/\\/g, "/");
  if (/\/Cellar\/[^/]+\//.test(normalized)) {
    return "homebrew";
  }
  const npmPackages = expectedNpmPackage ? [expectedNpmPackage] : MANAGED_NPM_PACKAGES;
  for (const pkg of npmPackages) {
    if (
      normalized.includes(`/node_modules/${pkg}/`) ||
      normalized.endsWith(`/node_modules/${pkg}`) ||
      normalized.startsWith(`node_modules/${pkg}/`) ||
      normalized === `node_modules/${pkg}`
    ) {
      return "npm";
    }
  }
  return "unknown";
}

export function inferBrewFormula(realPath: string | null, fallbackFormula: string): string {
  if (realPath) {
    const cellarMatch = realPath.match(/\/Cellar\/([^/]+)\//);
    if (cellarMatch?.[1]) return cellarMatch[1];
  }
  return fallbackFormula;
}

function buildSafeChildEnv(): NodeJS.ProcessEnv {
  const shellPath = resolveUserShellPath();
  const nodeResolved = resolveNodeBinaryForChild();
  const pathParts: string[] = [];
  if (!nodeResolved.usesElectronFallback && nodeResolved.command) {
    pathParts.push(path.dirname(nodeResolved.command));
  }
  if (shellPath) {
    pathParts.push(...shellPath.split(path.delimiter));
  }
  if (process.env.PATH) {
    pathParts.push(...process.env.PATH.split(path.delimiter));
  }
  const mergedPath = Array.from(new Set(pathParts.filter(Boolean))).join(path.delimiter);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: mergedPath,
  };
  // Never propagate Electron-specific flags into CLI upgrade subprocesses.
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function defaultExecCommand(
  command: string,
  args: string[],
  options?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
): Promise<ExecCommandResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        timeout: options?.timeoutMs ?? VERSION_CMD_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        env: options?.env ?? buildSafeChildEnv(),
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ exitCode: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
          return;
        }
        const code =
          typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === "number"
            ? ((err as unknown as { code: number }).code)
            : 1;
        resolve({
          exitCode: code,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? err.message ?? ""),
        });
      },
    );
  });
}

function defaultRefreshModelCache(upgradedClis: ManagedCliId[]): void {
  try {
    clearLocalModelsCache();
  } catch {
    // non-fatal
  }
  try {
    invalidateLiveQuotaCache();
  } catch {
    // non-fatal
  }
  for (const cli of upgradedClis) {
    try {
      discoverModelsForEngine(cli);
    } catch {
      // non-fatal
    }
  }
}

export class CliAutoUpdater {
  private readonly dataDir: string;
  private readonly statePath: string;
  private readonly execCommand: NonNullable<CliUpdaterDeps["execCommand"]>;
  private readonly realpathSync: NonNullable<CliUpdaterDeps["realpathSync"]>;
  private readonly getActiveRuns: NonNullable<CliUpdaterDeps["getActiveAiRunCount"]>;
  private readonly refreshModelCache: NonNullable<CliUpdaterDeps["refreshModelCache"]>;
  private readonly now: NonNullable<CliUpdaterDeps["now"]>;
  private readonly startupDelayMs: number;
  private readonly checkIntervalMs: number;
  private readonly deferRetryIntervalMs: number;
  private readonly deferMaxWindowMs: number;

  private state: CliUpdaterPersistedState;
  private checking = false;
  private upgrading = false;
  private deferredUntil: number | null = null;
  private deferredStartedAt: number | null = null;
  private deferredAttempts = 0;
  private deferredTargetCli: ManagedCliId | undefined;

  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private deferTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;

  constructor(dataDir: string, deps: CliUpdaterDeps = {}) {
    this.dataDir = dataDir;
    this.statePath = getCliUpdaterStatePath(dataDir);
    this.execCommand = deps.execCommand ?? defaultExecCommand;
    this.realpathSync = deps.realpathSync ?? ((p) => fs.realpathSync(p));
    this.getActiveRuns =
      deps.getActiveAiRunCount ?? (() => Math.max(getActiveAiRunCount(), listActiveAiRuns().length));
    this.refreshModelCache = deps.refreshModelCache ?? defaultRefreshModelCache;
    this.now = deps.now ?? (() => Date.now());
    this.startupDelayMs = deps.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
    this.checkIntervalMs = deps.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
    this.deferRetryIntervalMs = deps.deferRetryIntervalMs ?? DEFAULT_DEFER_RETRY_INTERVAL_MS;
    this.deferMaxWindowMs = deps.deferMaxWindowMs ?? DEFAULT_DEFER_MAX_WINDOW_MS;
    this.state = this.loadState();
  }

  private loadState(): CliUpdaterPersistedState {
    const defaults = makeDefaultState();
    try {
      if (!fs.existsSync(this.statePath)) return defaults;
      const raw = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<CliUpdaterPersistedState>;
      const enabled = typeof raw.enabled === "boolean" ? raw.enabled : true;
      const lastCheckAt = typeof raw.lastCheckAt === "number" && Number.isFinite(raw.lastCheckAt) ? raw.lastCheckAt : null;
      const perCli = { ...defaults.perCli };
      for (const spec of MANAGED_CLIS) {
        const stored = raw.perCli?.[spec.id];
        if (stored && typeof stored === "object") {
          perCli[spec.id] = {
            ...makeDefaultPerCli(spec),
            ...stored,
            cli: spec.id,
            packageName: spec.npmPackage,
          };
        }
      }
      return { enabled, lastCheckAt, perCli };
    } catch {
      return defaults;
    }
  }

  private saveState(): void {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmpPath = `${this.statePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), "utf8");
      fs.renameSync(tmpPath, this.statePath);
    } catch {
      // ignore persistence errors on read-only or removed temp dirs
    }
  }

  getStatus(): CliUpdaterStatus {
    return {
      enabled: this.state.enabled,
      lastCheckAt: this.state.lastCheckAt,
      perCli: {
        codex: { ...this.state.perCli.codex },
        claude: { ...this.state.perCli.claude },
      },
      checking: this.checking,
      upgrading: this.upgrading,
      deferredUntil: this.deferredUntil,
      deferredAttempts: this.deferredAttempts,
      activeAiRuns: this.getActiveRuns(),
    };
  }

  setEnabled(enabled: boolean): CliUpdaterStatus {
    this.state.enabled = Boolean(enabled);
    if (!this.state.enabled) {
      this.clearDeferral();
    }
    this.saveState();
    return this.getStatus();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      if (!this.state.enabled) return;
      void this.runScheduledCycle();
    }, this.startupDelayMs);
    this.startupTimer.unref();

    this.intervalTimer = setInterval(() => {
      if (!this.state.enabled) return;
      void this.runScheduledCycle();
    }, this.checkIntervalMs);
    this.intervalTimer.unref();
  }

  stop(): void {
    this.started = false;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    this.clearDeferral();
  }

  private clearDeferral(): void {
    if (this.deferTimer) {
      clearTimeout(this.deferTimer);
      this.deferTimer = null;
    }
    this.deferredUntil = null;
    this.deferredStartedAt = null;
    this.deferredAttempts = 0;
    this.deferredTargetCli = undefined;
  }

  private async runScheduledCycle(): Promise<void> {
    if (!this.state.enabled) return;
    try {
      const status = await this.checkUpdates();
      const anyUpdates = MANAGED_CLIS.some(
        (spec) => status.perCli[spec.id].updateAvailable && status.perCli[spec.id].method !== "unknown",
      );
      if (anyUpdates && this.state.enabled) {
        await this.upgrade({ trigger: "scheduled" });
      }
    } catch {
      // background cycle must never throw unhandled rejections
    }
  }

  private async verifyInstallMethod(spec: ManagedCliSpec, realPath: string | null): Promise<CliInstallMethod> {
    const fromPath = detectInstallMethodFromPath(realPath, spec.npmPackage);
    if (fromPath !== "unknown") {
      return fromPath;
    }
    if (!realPath) return "unknown";
    const normalized = realPath.replace(/\\/g, "/");
    const underBrewPrefix =
      normalized.startsWith("/opt/homebrew/") ||
      normalized.startsWith("/usr/local/opt/") ||
      normalized.startsWith("/home/linuxbrew/");
    if (!underBrewPrefix) {
      return "unknown";
    }
    const formula = inferBrewFormula(realPath, spec.defaultBrewFormula);
    const brewListRes = await this.execCommand("brew", ["list", "--formula"], {
      timeoutMs: VERSION_CMD_TIMEOUT_MS,
    });
    if (brewListRes.exitCode !== 0) {
      return "unknown";
    }
    const installedFormulas = new Set(
      brewListRes.stdout
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    return installedFormulas.has(formula) ? "homebrew" : "unknown";
  }

  private async resolveBinaryViaCommandV(binary: string): Promise<string | null> {
    const res = await this.execCommand("/bin/sh", ["-c", 'command -v "$1"', "--", binary], {
      timeoutMs: VERSION_CMD_TIMEOUT_MS,
    });
    if (res.exitCode !== 0) return null;
    const found = res.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
    return found || null;
  }

  private async detectSingleCli(spec: ManagedCliSpec): Promise<CliPerToolState> {
    const prev = this.state.perCli[spec.id];
    const binaryPath = await this.resolveBinaryViaCommandV(spec.binary);
    if (!binaryPath) {
      return {
        ...prev,
        cli: spec.id,
        packageName: spec.npmPackage,
        binaryPath: null,
        realPath: null,
        current: null,
        method: "unknown",
        updateAvailable: false,
        lastResult: "not_installed",
        lastMessage: "未安装本地 CLI",
      };
    }

    let realPath = binaryPath;
    try {
      realPath = this.realpathSync(binaryPath);
    } catch {
      realPath = binaryPath;
    }
    const method = await this.verifyInstallMethod(spec, realPath);

    const verRes = await this.execCommand(binaryPath, ["--version"], {
      timeoutMs: VERSION_CMD_TIMEOUT_MS,
    });
    const current = extractSemver(`${verRes.stdout}\n${verRes.stderr}`);

    const npmViewRes = await this.execCommand("npm", ["view", spec.npmPackage, "version"], {
      timeoutMs: VERSION_CMD_TIMEOUT_MS,
    });
    const latest =
      npmViewRes.exitCode === 0 ? (extractSemver(npmViewRes.stdout) ?? npmViewRes.stdout.trim()) || null : prev.latest;

    const updateAvailable = Boolean(current && latest && compareSemver(latest, current) > 0);
    let lastResult: CliUpdateResultStatus = updateAvailable ? "update_available" : "up_to_date";
    let lastMessage: string | null = updateAvailable
      ? `发现新版本 ${latest}`
      : current
        ? "已是最新版本"
        : "无法读取当前版本";

    if (npmViewRes.exitCode !== 0 && !latest) {
      lastResult = "error";
      lastMessage = (npmViewRes.stderr || "无法查询最新版本").trim().slice(0, 200);
    }

    return {
      ...prev,
      cli: spec.id,
      packageName: spec.npmPackage,
      binaryPath,
      realPath,
      current,
      latest,
      method,
      updateAvailable,
      lastResult,
      lastMessage,
    };
  }

  async checkUpdates(): Promise<CliUpdaterStatus> {
    if (this.checking) return this.getStatus();
    this.checking = true;
    try {
      for (const spec of MANAGED_CLIS) {
        this.state.perCli[spec.id] = await this.detectSingleCli(spec);
      }
      this.state.lastCheckAt = this.now();
      this.saveState();
      return this.getStatus();
    } finally {
      this.checking = false;
    }
  }

  private scheduleDeferral(cli?: ManagedCliId): void {
    const nowTs = this.now();
    if (this.deferredStartedAt === null) {
      this.deferredStartedAt = nowTs;
    }
    if (nowTs - this.deferredStartedAt >= this.deferMaxWindowMs) {
      this.clearDeferral();
      return;
    }
    this.deferredTargetCli = cli;
    this.deferredAttempts += 1;
    this.deferredUntil = nowTs + this.deferRetryIntervalMs;

    if (this.deferTimer) {
      clearTimeout(this.deferTimer);
    }
    this.deferTimer = setTimeout(() => {
      this.deferTimer = null;
      void this.upgrade({ cli: this.deferredTargetCli, trigger: "deferred" });
    }, this.deferRetryIntervalMs);
    this.deferTimer.unref();
  }

  async upgrade(opts?: { cli?: ManagedCliId; trigger?: "manual" | "scheduled" | "deferred" }): Promise<CliUpgradeSummary> {
    const targetSpecs = opts?.cli ? MANAGED_CLIS.filter((s) => s.id === opts.cli) : [...MANAGED_CLIS];

    // If we have never checked yet, detect first so we know paths & install methods.
    if (this.state.lastCheckAt === null) {
      await this.checkUpdates();
    }

    // Strict idle check immediately before spawning any upgrade command.
    const activeRuns = this.getActiveRuns();
    if (activeRuns > 0) {
      for (const spec of targetSpecs) {
        const entry = this.state.perCli[spec.id];
        if (entry.binaryPath && (entry.updateAvailable || opts?.trigger === "manual")) {
          entry.lastResult = "deferred_busy";
          entry.lastMessage = `当前有 ${activeRuns} 个 AI 任务运行中，已延迟至空闲后重试`;
        }
      }
      this.scheduleDeferral(opts?.cli);
      this.saveState();
      return {
        deferred: true,
        reason: "active_ai_runs",
        activeRuns,
        upgraded: [],
        errors: [],
        status: this.getStatus(),
      };
    }

    if (this.upgrading) {
      return {
        deferred: false,
        reason: "already_upgrading",
        activeRuns: 0,
        upgraded: [],
        errors: [],
        status: this.getStatus(),
      };
    }

    this.upgrading = true;
    const upgraded: ManagedCliId[] = [];
    const errors: Array<{ cli: ManagedCliId; error: string }> = [];

    try {
      for (const spec of targetSpecs) {
        const entry = this.state.perCli[spec.id];
        if (!entry.binaryPath) {
          entry.lastResult = "not_installed";
          continue;
        }
        if (!entry.updateAvailable && opts?.trigger !== "manual") {
          continue;
        }

        // Re-check idle right before each individual spawn.
        const currentActive = this.getActiveRuns();
        if (currentActive > 0) {
          entry.lastResult = "deferred_busy";
          entry.lastMessage = `当前有 ${currentActive} 个 AI 任务运行中，已延迟至空闲后重试`;
          this.scheduleDeferral(opts?.cli);
          this.saveState();
          return {
            deferred: true,
            reason: "active_ai_runs",
            activeRuns: currentActive,
            upgraded,
            errors,
            status: this.getStatus(),
          };
        }

        const method = await this.verifyInstallMethod(spec, entry.realPath);
        entry.method = method;
        if (method === "unknown") {
          entry.lastMessage = "无法确认安装来源（非 Homebrew / npm 托管），已跳过自动更新";
          continue;
        }

        const prevVer = entry.current;
        let cmdRes: ExecCommandResult;
        if (method === "homebrew") {
          const formula = inferBrewFormula(entry.realPath, spec.defaultBrewFormula);
          cmdRes = await this.execCommand("brew", ["upgrade", formula], {
            timeoutMs: UPGRADE_CMD_TIMEOUT_MS,
          });
        } else {
          cmdRes = await this.execCommand("npm", ["i", "-g", `${spec.npmPackage}@latest`], {
            timeoutMs: UPGRADE_CMD_TIMEOUT_MS,
          });
        }

        if (cmdRes.exitCode === 0) {
          const verRes = await this.execCommand(entry.binaryPath, ["--version"], {
            timeoutMs: VERSION_CMD_TIMEOUT_MS,
          });
          const nextVer =
            verRes.exitCode === 0 ? extractSemver(`${verRes.stdout}\n${verRes.stderr}`) : null;
          if (!nextVer) {
            const errMsg = "更新命令已执行，但无法验证更新后的 CLI 版本";
            entry.lastResult = "error";
            entry.lastMessage = errMsg;
            errors.push({ cli: spec.id, error: errMsg });
            continue;
          }

          const versionAdvanced = Boolean(prevVer && compareSemver(nextVer, prevVer) > 0);
          const matchesLatestWithoutPrev = Boolean(
            !prevVer && entry.latest && compareSemver(nextVer, entry.latest) >= 0,
          );
          entry.current = nextVer;
          entry.updateAvailable = Boolean(
            entry.current && entry.latest && compareSemver(entry.latest, entry.current) > 0,
          );

          if (!versionAdvanced && !matchesLatestWithoutPrev) {
            const errMsg = `更新后版本未变化（仍为 ${nextVer}）`;
            entry.lastResult = "unchanged";
            entry.lastMessage = errMsg;
            errors.push({ cli: spec.id, error: errMsg });
            continue;
          }

          entry.lastResult = "upgraded";
          entry.lastMessage = `已更新至 ${nextVer}`;
          entry.lastUpdatedAt = this.now();
          upgraded.push(spec.id);
        } else {
          const errMsg = (cmdRes.stderr || cmdRes.stdout || `exit code ${cmdRes.exitCode}`).trim().slice(0, 240);
          entry.lastResult = "error";
          entry.lastMessage = errMsg;
          errors.push({ cli: spec.id, error: errMsg });
        }
      }

      if (upgraded.length > 0) {
        this.clearDeferral();
        try {
          await this.refreshModelCache(upgraded);
        } catch {
          // model cache refresh is best-effort
        }
      } else if (errors.length === 0) {
        this.clearDeferral();
      }

      this.saveState();
      return {
        deferred: false,
        activeRuns: this.getActiveRuns(),
        upgraded,
        errors,
        status: this.getStatus(),
      };
    } finally {
      this.upgrading = false;
    }
  }
}

const updatersByDataDir = new Map<string, CliAutoUpdater>();

export function getCliAutoUpdater(dataDir: string, deps?: CliUpdaterDeps): CliAutoUpdater {
  const key = path.resolve(dataDir);
  let inst = updatersByDataDir.get(key);
  if (!inst) {
    inst = new CliAutoUpdater(key, deps);
    updatersByDataDir.set(key, inst);
  }
  return inst;
}

export function startCliAutoUpdater(store: Pick<ThreePaceStore, "dataDir">, deps?: CliUpdaterDeps): CliAutoUpdater {
  const inst = getCliAutoUpdater(store.dataDir, deps);
  inst.start();
  return inst;
}

export function ensureCliAutoUpdaterStarted(store: Pick<ThreePaceStore, "dataDir">): CliAutoUpdater {
  return startCliAutoUpdater(store);
}

export function stopCliAutoUpdater(dataDir?: string): void {
  if (dataDir) {
    const key = path.resolve(dataDir);
    const inst = updatersByDataDir.get(key);
    if (inst) {
      inst.stop();
      updatersByDataDir.delete(key);
    }
    return;
  }
  for (const inst of updatersByDataDir.values()) {
    inst.stop();
  }
  updatersByDataDir.clear();
}
