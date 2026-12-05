import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { assertNotProtectedAppBundle } from "../fs-ops.ts";
import { makeId } from "../permissions.ts";

const execFileAsync = promisify(execFile);

export interface WorktreeRecord {
  id: string;
  repoPath: string;
  worktreePath: string;
  branchName: string;
  taskId: string;
  label?: string;
  createdAt: number;
}

function getWorktreesBaseDir(dataDir: string): string {
  return path.join(path.resolve(dataDir), "worktrees");
}

function getRegistryPath(dataDir: string): string {
  return path.join(getWorktreesBaseDir(dataDir), "registry.json");
}

function loadRegistry(dataDir: string): WorktreeRecord[] {
  const regPath = getRegistryPath(dataDir);
  if (!fs.existsSync(regPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(regPath, "utf8")) as unknown;
    return Array.isArray(raw) ? (raw as WorktreeRecord[]) : [];
  } catch {
    return [];
  }
}

function saveRegistry(dataDir: string, records: WorktreeRecord[]): void {
  const baseDir = getWorktreesBaseDir(dataDir);
  fs.mkdirSync(baseDir, { recursive: true });
  const regPath = getRegistryPath(dataDir);
  const tmpPath = `${regPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), "utf8");
  fs.renameSync(tmpPath, regPath);
}

async function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 20_000,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync("git", args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
}

export function listWorktrees(dataDir: string): {
  ok: true;
  worktrees: Array<WorktreeRecord & { exists: boolean }>;
} {
  const records = loadRegistry(dataDir);
  return {
    ok: true,
    worktrees: records.map((rec) => ({
      ...rec,
      exists: fs.existsSync(rec.worktreePath),
    })),
  };
}

export async function allocateWorktree(
  dataDir: string,
  input: {
    repoPath: string;
    taskId: string;
    label?: string;
  },
): Promise<{ ok: boolean; status?: number; error?: string; worktree?: WorktreeRecord }> {
  const rawRepo = String(input.repoPath ?? "").trim();
  const taskId = String(input.taskId ?? "").trim();
  if (!rawRepo) return { ok: false, status: 400, error: "repoPath is required" };
  if (!taskId) return { ok: false, status: 400, error: "taskId is required" };

  assertNotProtectedAppBundle(rawRepo);

  const absRepo = path.resolve(rawRepo);
  if (!fs.existsSync(absRepo)) {
    return { ok: false, status: 404, error: `Repository path not found: ${absRepo}` };
  }

  let repoTopLevel: string;
  try {
    const res = await runGit(absRepo, ["rev-parse", "--show-toplevel"]);
    repoTopLevel = res.stdout.trim();
    if (!repoTopLevel) throw new Error("Not a git repository");
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: `Not a valid git repository: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  assertNotProtectedAppBundle(repoTopLevel);

  const id = makeId("wt").replace(/[^a-zA-Z0-9_-]/g, "");
  const branchName = `3pace-wt-${id}`;
  const baseDir = getWorktreesBaseDir(dataDir);
  fs.mkdirSync(baseDir, { recursive: true });
  const worktreePath = path.join(baseDir, id);

  try {
    await runGit(repoTopLevel, ["worktree", "add", "-b", branchName, worktreePath, "HEAD"]);
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: `Failed to allocate git worktree: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const record: WorktreeRecord = {
    id,
    repoPath: repoTopLevel,
    worktreePath,
    branchName,
    taskId,
    ...(typeof input.label === "string" && input.label.trim() ? { label: input.label.trim() } : {}),
    createdAt: Date.now(),
  };

  const records = loadRegistry(dataDir);
  records.push(record);
  saveRegistry(dataDir, records);

  return { ok: true, worktree: record };
}

export async function getWorktreeDiff(
  dataDir: string,
  id: string,
): Promise<{
  ok: boolean;
  statusCode?: number;
  error?: string;
  id?: string;
  worktreePath?: string;
  branchName?: string;
  status?: string;
  diff?: string;
}> {
  const records = loadRegistry(dataDir);
  const record = records.find((r) => r.id === id);
  if (!record) return { ok: false, statusCode: 404, error: `Worktree not found: ${id}` };
  if (!fs.existsSync(record.worktreePath)) {
    return { ok: false, statusCode: 404, error: `Worktree directory missing: ${record.worktreePath}` };
  }

  try {
    const statusRes = await runGit(record.worktreePath, ["status", "--short"]);
    const diffRes = await runGit(record.worktreePath, ["diff"]);
    let diff = diffRes.stdout;
    if (!diff.trim()) {
      const cachedRes = await runGit(record.worktreePath, ["diff", "--cached"]);
      diff = cachedRes.stdout;
    }
    if (!diff.trim()) {
      // Also include commits made on the worktree branch relative to merge-base with HEAD
      const committedRes = await runGit(record.repoPath, ["diff", `HEAD...${record.branchName}`]).catch(() => ({
        stdout: "",
        stderr: "",
      }));
      if (committedRes.stdout.trim()) diff = committedRes.stdout;
    }
    return {
      ok: true,
      id: record.id,
      worktreePath: record.worktreePath,
      branchName: record.branchName,
      status: statusRes.stdout.trim(),
      diff,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 500,
      error: `Failed to read worktree diff: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function mergeWorktree(
  dataDir: string,
  id: string,
  opts?: { commitMessage?: string },
): Promise<{
  ok: boolean;
  statusCode?: number;
  merged?: boolean;
  conflict?: boolean;
  branchName?: string;
  output?: string;
  error?: string;
}> {
  const records = loadRegistry(dataDir);
  const record = records.find((r) => r.id === id);
  if (!record) return { ok: false, statusCode: 404, error: `Worktree not found: ${id}` };
  if (!fs.existsSync(record.worktreePath)) {
    return { ok: false, statusCode: 404, error: `Worktree directory missing: ${record.worktreePath}` };
  }

  assertNotProtectedAppBundle(record.repoPath);

  try {
    // Stage & commit any dirty changes inside the isolated worktree onto its branch
    const wtStatus = (await runGit(record.worktreePath, ["status", "--porcelain"])).stdout.trim();
    if (wtStatus) {
      await runGit(record.worktreePath, ["add", "-A"]);
      const msg = opts?.commitMessage?.trim() || `3pace worktree merge (${record.taskId})`;
      await runGit(record.worktreePath, [
        "-c",
        "user.name=3pace",
        "-c",
        "user.email=3pace@local",
        "commit",
        "-m",
        msg,
      ]);
    }
  } catch (err) {
    return {
      ok: false,
      statusCode: 500,
      error: `Failed to commit worktree changes before merge: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  try {
    const mergeRes = await runGit(record.repoPath, [
      "-c",
      "user.name=3pace",
      "-c",
      "user.email=3pace@local",
      "merge",
      "--no-edit",
      record.branchName,
    ]);
    return {
      ok: true,
      merged: true,
      conflict: false,
      branchName: record.branchName,
      output: `${mergeRes.stdout}\n${mergeRes.stderr}`.trim(),
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const stdout = (err as { stdout?: string })?.stdout ?? "";
    const stderr = (err as { stderr?: string })?.stderr ?? "";
    const combined = `${stdout}\n${stderr}\n${errMsg}`;
    const isConflict = /conflict|automatic merge failed|merge_head/i.test(combined);
    if (isConflict) {
      await runGit(record.repoPath, ["merge", "--abort"]).catch(() => {});
      return {
        ok: false,
        statusCode: 409,
        merged: false,
        conflict: true,
        branchName: record.branchName,
        error: "Merge conflict detected; aborted merge to keep main repository clean",
        output: combined.trim().slice(0, 1000),
      };
    }
    return {
      ok: false,
      statusCode: 500,
      merged: false,
      conflict: false,
      branchName: record.branchName,
      error: `Git merge failed: ${combined.trim().slice(0, 600)}`,
    };
  }
}

export async function removeWorktree(
  dataDir: string,
  id: string,
): Promise<{ ok: boolean; statusCode?: number; error?: string; removedId?: string; branchName?: string }> {
  const records = loadRegistry(dataDir);
  const idx = records.findIndex((r) => r.id === id);
  if (idx === -1) {
    return { ok: false, statusCode: 404, error: `Worktree not found: ${id}` };
  }
  const record = records[idx]!;

  // Remove git worktree cleanly
  if (fs.existsSync(record.repoPath)) {
    await runGit(record.repoPath, ["worktree", "remove", "--force", record.worktreePath]).catch(() => {});
    await runGit(record.repoPath, ["worktree", "prune"]).catch(() => {});
  }
  if (fs.existsSync(record.worktreePath)) {
    try {
      fs.rmSync(record.worktreePath, { recursive: true, force: true });
    } catch {
      // ignore fs cleanup error
    }
  }
  if (fs.existsSync(record.repoPath)) {
    await runGit(record.repoPath, ["branch", "-D", record.branchName]).catch(() => {});
  }

  records.splice(idx, 1);
  saveRegistry(dataDir, records);

  return { ok: true, removedId: id, branchName: record.branchName };
}
