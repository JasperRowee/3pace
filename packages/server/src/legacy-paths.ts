/**
 * Track 0 guard: the legacy Chorus/harness workspace (~/.harness3, incl. ~/.harness3/workbench) is no longer a
 * writable/readable side-channel. All docs live in the 3pace vault; legacy files are only reachable through the
 * explicit read-only archive flow (vault/legacy-workbench-archive.ts).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const LEGACY_WORKBENCH_BLOCKED = "LEGACY_WORKBENCH_BLOCKED" as const;
export const LEGACY_WORKBENCH_HINT =
  "~/.harness3 旧工作区已封存：请使用 create_doc / update_doc 写入 3pace 文档，或通过「归档 · harness3」一键导入旧文件。";

const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";

/** realpath of the path, or of its nearest existing ancestor joined with the remaining tail. */
function canonicalize(target: string): string {
  const abs = path.resolve(target);
  try {
    return fs.realpathSync(abs);
  } catch {
    let cur = abs;
    const tail: string[] = [];
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(fs.realpathSync(cur), ...tail);
      } catch {
        // keep walking up
      }
    }
  }
}

function norm(p: string): string {
  return CASE_INSENSITIVE_FS ? p.toLowerCase() : p;
}

function isInside(target: string, root: string): boolean {
  const t = norm(target);
  const r = norm(root);
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

export function legacyWorkbenchRoot(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".harness3");
}

/** True when `target` (lexically or after resolving symlinks) is ~/.harness3 or anything below it. */
export function isLegacyWorkbenchPath(target: string, homeDir: string = os.homedir()): boolean {
  if (typeof target !== "string" || !target.trim()) return false;
  const expanded = target.startsWith("~/") ? path.join(homeDir, target.slice(2)) : target;
  const root = legacyWorkbenchRoot(homeDir);
  const roots = new Set([path.resolve(root), canonicalize(root)]);
  const candidates = new Set([path.resolve(expanded), canonicalize(expanded)]);
  for (const c of candidates) {
    for (const r of roots) {
      if (isInside(c, r)) return true;
    }
  }
  return false;
}

export function legacyBlockedPayload(target?: string): { ok: false; code: typeof LEGACY_WORKBENCH_BLOCKED; message: string; error: string; path?: string } {
  return {
    ok: false,
    code: LEGACY_WORKBENCH_BLOCKED,
    message: LEGACY_WORKBENCH_HINT,
    error: LEGACY_WORKBENCH_HINT,
    ...(target ? { path: target } : {}),
  };
}

/**
 * Final guard for a bot run's working directories: historical config (group.workingDir, mounted folders,
 * stored workflow cwd …) may still point into ~/.harness3. Those entries are dropped; a legacy cwd is
 * replaced by `fallbackCwd`, which is always included in addDirs.
 */
export function guardExecutionDirs(
  dirs: { cwd: string; addDirs: string[] },
  fallbackCwd: string,
  homeDir: string = os.homedir(),
): { cwd: string; addDirs: string[]; blocked: string[] } {
  const blocked: string[] = [];
  const keep = (d: string) => {
    if (!isLegacyWorkbenchPath(d, homeDir)) return true;
    if (!blocked.includes(d)) blocked.push(d);
    return false;
  };
  const cwd = keep(dirs.cwd) ? dirs.cwd : fallbackCwd;
  const addDirs = Array.from(new Set([...dirs.addDirs.filter(keep), cwd]));
  return { cwd, addDirs, blocked };
}
