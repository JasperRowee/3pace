import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function resolveChallengesDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, "arena-challenges"),
    path.resolve(here, "../../assets/arena-challenges"),
    path.resolve(process.cwd(), "packages/server/assets/arena-challenges"),
    path.resolve(process.cwd(), "assets/arena-challenges"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "manifest.json"))) {
      return dir;
    }
  }
  return null;
}

function extractCodeFromOutput(raw: string): string {
  const fences = [...raw.matchAll(/```(?:[a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g)];
  if (fences.length > 0) {
    fences.sort((a, b) => (b[1]?.length ?? 0) - (a[1]?.length ?? 0));
    return fences[0]![1]!.trim();
  }
  return raw.trim();
}

export function listArenaSolveChallenges(): { ok: boolean; items?: unknown[]; error?: string } {
  const dir = resolveChallengesDir();
  if (!dir) {
    return { ok: true, items: [] };
  }
  try {
    const manifestPath = path.join(dir, "manifest.json");
    const items = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Array<{
      id: string;
      targetFile?: string;
    }>;
    const enriched = items.map((item) => {
      const target = item.targetFile || "solution.mjs";
      const starterPath = path.join(dir, item.id, target);
      const starterCode = fs.existsSync(starterPath) ? fs.readFileSync(starterPath, "utf8") : "";
      return { ...item, starterCode };
    });
    return { ok: true, items: enriched };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export async function verifyArenaSolveSubmission(body: Record<string, unknown>): Promise<{
  status: number;
  payload: Record<string, unknown>;
}> {
  const challengeId = typeof body.challengeId === "string" ? body.challengeId.trim() : "";
  const codeOutput = typeof body.codeOutput === "string" ? body.codeOutput : "";
  const customRepoPath = typeof body.repoPath === "string" ? body.repoPath.trim() : "";
  const customCmd = typeof body.verifyCommand === "string" ? body.verifyCommand.trim() : "";

  const started = Date.now();
  let tmpDir: string | null = null;
  try {
    let cwd = customRepoPath;
    let cmd = customCmd || "node --test test.mjs";

    if (challengeId) {
      const challengesDir = resolveChallengesDir();
      const srcDir = challengesDir ? path.join(challengesDir, challengeId) : "";
      if (!srcDir || !fs.existsSync(srcDir)) {
        return { status: 404, payload: { ok: false, error: `Challenge not found: ${challengeId}` } };
      }
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `arena-solve-${challengeId}-`));
      fs.cpSync(srcDir, tmpDir, { recursive: true });
      const extracted = extractCodeFromOutput(codeOutput);
      if (!extracted) {
        return {
          status: 200,
          payload: {
            ok: true,
            passed: false,
            exitCode: 1,
            passCount: 0,
            failCount: 1,
            durationMs: Date.now() - started,
            stdout: "",
            stderr: "模型输出中未检测到可执行的 solution.mjs 代码块。",
          },
        };
      }
      fs.writeFileSync(path.join(tmpDir, "solution.mjs"), extracted, "utf8");
      cwd = tmpDir;
      cmd = "node --test test.mjs";
    }

    if (!cwd || !fs.existsSync(cwd)) {
      return { status: 400, payload: { ok: false, error: "未指定有效的沙盒或本地仓库目录" } };
    }

    const [bin, ...args] = cmd.split(/\s+/).filter(Boolean);
    let stdout = "";
    let stderr = "";
    let exitCode = 0;
    try {
      const out = await execFileAsync(bin!, args, { cwd, timeout: 15_000, maxBuffer: 512 * 1024 });
      stdout = out.stdout || "";
      stderr = out.stderr || "";
    } catch (err: unknown) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      exitCode = typeof e.code === "number" ? e.code : 1;
      stdout = e.stdout || "";
      stderr = e.stderr || e.message || String(err);
    }

    const combined = `${stdout}\n${stderr}`;
    const passMatch = combined.match(/# pass (\d+)/);
    const failMatch = combined.match(/# fail (\d+)/);
    const passCount = passMatch ? Number(passMatch[1]) : exitCode === 0 ? 1 : 0;
    const failCount = failMatch ? Number(failMatch[1]) : exitCode === 0 ? 0 : 1;

    return {
      status: 200,
      payload: {
        ok: true,
        passed: exitCode === 0,
        exitCode,
        passCount,
        failCount,
        durationMs: Date.now() - started,
        stdout: stdout.slice(0, 4000),
        stderr: stderr.slice(0, 4000),
      },
    };
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}
