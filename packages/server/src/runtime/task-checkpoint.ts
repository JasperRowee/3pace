import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SHARED_RESULTS_DIRNAME } from "./claim-lock.ts";

export const TASK_CHECKPOINTS_DIRNAME = "task-checkpoints";

const DEFAULT_SHORT_WAIT_MS = 90_000;
const DEFAULT_LONG_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const VALID_TASK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface MissingParam {
  name: string;
  type: "string" | "number" | "boolean" | "choice" | "file";
  prompt: string;
  choices?: string[];
}

export interface ArtifactPointer {
  kind: "file" | "shared_cache";
  path: string;
  sha256?: string;
}

export interface TaskCheckpoint {
  taskId: string;
  threadId: string;
  botId: string;
  completedSteps: string[];
  artifactPointers: ArtifactPointer[];
  nextStep: string;
  missingParam: MissingParam;
  createdAt: number;
  expiresAt: number;
}

export type SuspendMode = "short" | "long";

export interface SuspendOptions {
  shortWaitMs?: number;
  longTtlMs?: number;
}

export type ResumeResult =
  | { ok: true; checkpoint: TaskCheckpoint; value: unknown }
  | {
      ok: false;
      reason:
        | "no_checkpoint"
        | "already_claimed"
        | "expired"
        | "artifact_missing"
        | "thread_mismatch"
        | "invalid_value";
      missing?: ArtifactPointer[];
    };

export class TaskSuspendTimeoutError extends Error {
  readonly taskId: string;

  constructor(taskId: string, message?: string) {
    super(message ?? `Task suspend timed out for taskId=${taskId}`);
    this.name = "TaskSuspendTimeoutError";
    this.taskId = taskId;
  }
}

function assertValidTaskId(taskId: string): void {
  if (typeof taskId !== "string" || !VALID_TASK_ID_RE.test(taskId)) {
    throw new Error(`Invalid taskId: ${String(taskId)}`);
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function isErrno(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && (err as NodeJS.ErrnoException).code === code;
}

export function coerceMissingParamValue(
  p: MissingParam,
  raw: string,
): { ok: true; value: unknown } | { ok: false } {
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();

  switch (p.type) {
    case "string":
    case "file": {
      if (trimmed.length === 0) return { ok: false };
      return { ok: true, value: trimmed };
    }
    case "number": {
      if (trimmed.length === 0) return { ok: false };
      const num = Number(trimmed);
      if (!Number.isFinite(num)) return { ok: false };
      return { ok: true, value: num };
    }
    case "boolean": {
      const lower = trimmed.toLowerCase();
      if (lower === "true" || lower === "1" || lower === "yes" || lower === "y" || lower === "是") {
        return { ok: true, value: true };
      }
      if (lower === "false" || lower === "0" || lower === "no" || lower === "n" || lower === "否") {
        return { ok: true, value: false };
      }
      return { ok: false };
    }
    case "choice": {
      if (trimmed.length === 0) return { ok: false };
      if (!p.choices || p.choices.length === 0) {
        return { ok: true, value: trimmed };
      }
      const exact = p.choices.find((c) => c === trimmed);
      if (exact !== undefined) return { ok: true, value: exact };
      const lower = trimmed.toLowerCase();
      const ci = p.choices.find((c) => c.toLowerCase() === lower);
      if (ci !== undefined) return { ok: true, value: ci };
      return { ok: false };
    }
    default:
      return { ok: false };
  }
}

interface ShortWaiter {
  threadId: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

export class TaskCheckpointStore {
  private readonly dataDir: string;
  private readonly checkpointsDir: string;
  private readonly shortWaiters = new Map<string, ShortWaiter>();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.checkpointsDir = path.join(this.dataDir, TASK_CHECKPOINTS_DIRNAME);
  }

  private getFilePath(taskId: string): string {
    assertValidTaskId(taskId);
    return path.join(this.checkpointsDir, `${taskId}.json`);
  }

  /**
   * Short wait: in-memory promise. Resolves with the reply value, or rejects
   * with TaskSuspendTimeoutError after shortWaitMs.
   */
  suspendShort(
    taskId: string,
    threadId: string,
    shortWaitMs: number = DEFAULT_SHORT_WAIT_MS,
  ): Promise<unknown> {
    assertValidTaskId(taskId);

    const existing = this.shortWaiters.get(taskId);
    if (existing) {
      clearTimeout(existing.timer);
      this.shortWaiters.delete(taskId);
      existing.reject(new TaskSuspendTimeoutError(taskId, `Superseded short suspend for taskId=${taskId}`));
    }

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.shortWaiters.delete(taskId);
        reject(new TaskSuspendTimeoutError(taskId));
      }, shortWaitMs);
      if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
        timer.unref();
      }
      this.shortWaiters.set(taskId, {
        threadId,
        timer,
        resolve,
        reject,
      });
    });
  }

  /**
   * Escalates a timed-out short wait (or a direct long wait) to disk via atomic write.
   */
  checkpointLong(
    cp: Omit<TaskCheckpoint, "createdAt" | "expiresAt">,
    opts?: SuspendOptions,
    now: number = Date.now(),
  ): TaskCheckpoint {
    assertValidTaskId(cp.taskId);
    const longTtlMs = opts?.longTtlMs ?? DEFAULT_LONG_TTL_MS;
    const full: TaskCheckpoint = {
      ...cp,
      createdAt: now,
      expiresAt: now + longTtlMs,
    };
    const filePath = this.getFilePath(cp.taskId);
    writeJsonAtomic(filePath, full);
    return full;
  }

  /**
   * Returns a suggestion only: "short" when expectedReplyMs <= shortWaitMs, otherwise "long".
   */
  chooseMode(expectedReplyMs: number, opts?: SuspendOptions): SuspendMode {
    const shortWaitMs = opts?.shortWaitMs ?? DEFAULT_SHORT_WAIT_MS;
    return expectedReplyMs <= shortWaitMs ? "short" : "long";
  }

  /**
   * Routes a user reply: resolves an in-memory waiter first, otherwise resumes from disk.
   */
  deliverReply(
    taskId: string,
    threadId: string,
    rawValue: string,
    now: number = Date.now(),
  ): ResumeResult | { ok: true; resolvedInMemory: true } {
    assertValidTaskId(taskId);

    const waiter = this.shortWaiters.get(taskId);
    if (waiter) {
      if (waiter.threadId !== threadId) {
        return { ok: false, reason: "thread_mismatch" };
      }
      clearTimeout(waiter.timer);
      this.shortWaiters.delete(taskId);
      waiter.resolve(rawValue);
      return { ok: true, resolvedInMemory: true };
    }

    return this.resume(taskId, threadId, rawValue, now);
  }

  private resolveSafeArtifactPointer(ptr: ArtifactPointer): string | null {
    if (!ptr || typeof ptr.path !== "string" || ptr.path.length === 0 || ptr.path.includes("\0")) {
      return null;
    }
    if (ptr.path.split(/[\\/]/).includes("..")) {
      return null;
    }

    if (ptr.kind === "shared_cache") {
      // Reject absolute paths for shared_cache pointers.
      if (path.isAbsolute(ptr.path)) {
        return null;
      }

      const sharedRoot = path.join(this.dataDir, SHARED_RESULTS_DIRNAME);
      const prefixSlash = `${SHARED_RESULTS_DIRNAME}/`;
      const prefixBackslash = `${SHARED_RESULTS_DIRNAME}\\`;
      const resolved =
        ptr.path.startsWith(prefixSlash) || ptr.path.startsWith(prefixBackslash)
          ? path.resolve(this.dataDir, ptr.path)
          : path.resolve(sharedRoot, ptr.path);

      const lexicalRel = path.relative(sharedRoot, resolved);
      if (
        !lexicalRel ||
        lexicalRel.startsWith("..") ||
        path.isAbsolute(lexicalRel) ||
        lexicalRel === "index.json"
      ) {
        return null;
      }

      try {
        const realRoot = fs.realpathSync(sharedRoot);
        const lstat = fs.lstatSync(resolved);
        if (lstat.isSymbolicLink() || !lstat.isFile()) {
          return null;
        }
        const realTarget = fs.realpathSync(resolved);
        const realRel = path.relative(realRoot, realTarget);
        if (
          !realRel ||
          realRel.startsWith("..") ||
          path.isAbsolute(realRel) ||
          realRel === "index.json"
        ) {
          return null;
        }
        return realTarget;
      } catch {
        return null;
      }
    }

    // kind === "file": must stay strictly inside dataDir and not escape via symlinks.
    const resolved = path.isAbsolute(ptr.path)
      ? path.resolve(ptr.path)
      : path.resolve(this.dataDir, ptr.path);
    const lexicalRel = path.relative(this.dataDir, resolved);
    if (!lexicalRel || lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) {
      return null;
    }

    try {
      const realDataDir = fs.realpathSync(this.dataDir);
      const lstat = fs.lstatSync(resolved);
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        return null;
      }
      const realTarget = fs.realpathSync(resolved);
      const realRel = path.relative(realDataDir, realTarget);
      if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
        return null;
      }
      return realTarget;
    } catch {
      return null;
    }
  }

  private hasActiveClaimFile(taskId: string): boolean {
    if (!fs.existsSync(this.checkpointsDir)) return false;
    const prefix = `${taskId}.json.claiming.`;
    try {
      const entries = fs.readdirSync(this.checkpointsDir);
      return entries.some((entry) => entry.startsWith(prefix));
    } catch {
      return false;
    }
  }

  /**
   * Atomically claims the checkpoint file via rename to `.claiming.<id>` before
   * validating the reply and EVERY artifactPointer (existence, safe containment,
   * and sha256 when present). Unlinks the claimed file on success, or restores it
   * on recoverable validation failure so callers can retry/re-plan.
   */
  resume(
    taskId: string,
    threadId: string,
    rawValue: string,
    now: number = Date.now(),
  ): ResumeResult {
    assertValidTaskId(taskId);
    const filePath = this.getFilePath(taskId);
    const claimId = `${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}`;
    const claimingPath = `${filePath}.claiming.${claimId}`;

    try {
      fs.renameSync(filePath, claimingPath);
    } catch (err) {
      if (isErrno(err, "ENOENT")) {
        return {
          ok: false,
          reason: this.hasActiveClaimFile(taskId) ? "already_claimed" : "no_checkpoint",
        };
      }
      throw err;
    }

    const restoreClaim = (): void => {
      try {
        fs.linkSync(claimingPath, filePath);
      } catch (err) {
        if (!isErrno(err, "EEXIST")) {
          try {
            fs.renameSync(claimingPath, filePath);
            return;
          } catch {
            // ignore restore failure
          }
        }
      }
      try {
        fs.unlinkSync(claimingPath);
      } catch {
        // ignore cleanup failure
      }
    };

    let checkpoint: TaskCheckpoint;
    try {
      const raw = fs.readFileSync(claimingPath, "utf8");
      const parsed = JSON.parse(raw) as TaskCheckpoint;
      if (!parsed || typeof parsed !== "object" || parsed.taskId !== taskId) {
        restoreClaim();
        return { ok: false, reason: "no_checkpoint" };
      }
      checkpoint = parsed;
    } catch {
      restoreClaim();
      return { ok: false, reason: "no_checkpoint" };
    }

    if (checkpoint.threadId !== threadId) {
      restoreClaim();
      return { ok: false, reason: "thread_mismatch" };
    }
    if (checkpoint.expiresAt <= now) {
      restoreClaim();
      return { ok: false, reason: "expired" };
    }

    const coerced = coerceMissingParamValue(checkpoint.missingParam, rawValue);
    if (!coerced.ok) {
      restoreClaim();
      return { ok: false, reason: "invalid_value" };
    }

    const missing: ArtifactPointer[] = [];
    for (const ptr of checkpoint.artifactPointers) {
      const safePath = this.resolveSafeArtifactPointer(ptr);
      if (!safePath) {
        missing.push(ptr);
        continue;
      }
      if (ptr.sha256) {
        try {
          const actualHash = sha256File(safePath);
          if (actualHash !== ptr.sha256) {
            missing.push(ptr);
          }
        } catch {
          missing.push(ptr);
        }
      }
    }

    if (missing.length > 0) {
      // Restore the checkpoint file so the caller can re-plan.
      restoreClaim();
      return { ok: false, reason: "artifact_missing", missing };
    }

    // All checks passed; delete the claimed checkpoint file.
    try {
      fs.unlinkSync(claimingPath);
    } catch {
      // ignore if already removed
    }

    return { ok: true, checkpoint, value: coerced.value };
  }

  get(taskId: string): TaskCheckpoint | null {
    const filePath = this.getFilePath(taskId);
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as TaskCheckpoint;
      if (!parsed || typeof parsed !== "object" || parsed.taskId !== taskId) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  listForThread(threadId: string): TaskCheckpoint[] {
    if (!fs.existsSync(this.checkpointsDir)) return [];
    const entries = fs.readdirSync(this.checkpointsDir);
    const result: TaskCheckpoint[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const fullPath = path.join(this.checkpointsDir, entry);
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as TaskCheckpoint;
        if (parsed && typeof parsed === "object" && parsed.threadId === threadId) {
          result.push(parsed);
        }
      } catch {
        // skip unreadable/corrupt entries
      }
    }
    return result.sort((a, b) => a.createdAt - b.createdAt);
  }

  sweepExpired(now: number = Date.now()): string[] {
    if (!fs.existsSync(this.checkpointsDir)) return [];
    const entries = fs.readdirSync(this.checkpointsDir);
    const removed: string[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const fullPath = path.join(this.checkpointsDir, entry);
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as TaskCheckpoint;
        if (parsed && typeof parsed === "object" && typeof parsed.expiresAt === "number" && parsed.expiresAt <= now) {
          fs.unlinkSync(fullPath);
          removed.push(parsed.taskId);
        }
      } catch {
        // ignore unreadable files
      }
    }
    return removed;
  }
}
