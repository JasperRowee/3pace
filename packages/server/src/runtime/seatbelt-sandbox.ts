import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SandboxMode } from "../../../kernel/src/turn-policy.ts";

export const SANDBOX_EXEC_BIN = "/usr/bin/sandbox-exec";

export interface SeatbeltPlan {
  argv: string[];
  profile: string;
  enforcement: "full" | "partial";
  reason?: string;
}

export interface WrapWithSeatbeltOptions {
  mode: SandboxMode;
  workspaceRoot: string;
  /** Optional test overrides (defaults to runtime process.platform / isSeatbeltAvailable()). */
  platform?: NodeJS.Platform;
  seatbeltAvailable?: boolean;
}

let cachedSeatbeltAvailable: boolean | null = null;

export function isSeatbeltAvailable(): boolean {
  if (cachedSeatbeltAvailable !== null) return cachedSeatbeltAvailable;
  if (process.platform !== "darwin") {
    cachedSeatbeltAvailable = false;
    return false;
  }
  try {
    fs.accessSync(SANDBOX_EXEC_BIN, fs.constants.X_OK);
    cachedSeatbeltAvailable = true;
  } catch {
    cachedSeatbeltAvailable = false;
  }
  return cachedSeatbeltAvailable;
}

function safeRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent && parent !== resolved) {
      try {
        return path.join(fs.realpathSync(parent), path.basename(resolved));
      } catch {
        return resolved;
      }
    }
    return resolved;
  }
}

export function paramNameForIndex(index: number): string {
  return index === 0 ? "ROOT" : `ROOT_${index}`;
}

/**
 * Builds a macOS Seatbelt (SBPL) profile for `read_only` or `workspace_write`.
 * Paths are NEVER string-interpolated; writable roots are referenced strictly via `(param "ROOT")` etc.
 */
export function buildSeatbeltProfile(
  mode: "read_only" | "workspace_write",
  writableRoots: string[],
): string {
  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (subpath "/dev/fd"))',
  ];

  if (mode === "workspace_write" && writableRoots.length > 0) {
    const paramClauses = writableRoots.map((_, idx) => `(subpath (param "${paramNameForIndex(idx)}"))`);
    lines.push(`(allow file-write* ${paramClauses.join(" ")})`);
  }

  return lines.join("\n");
}

export function wrapWithSeatbelt(
  shellArgv: string[],
  opts: WrapWithSeatbeltOptions,
): SeatbeltPlan {
  if (opts.mode === "danger_full_access") {
    return {
      argv: [...shellArgv],
      profile: "",
      enforcement: "full",
    };
  }

  const writableRoots: string[] = [];
  if (opts.mode === "workspace_write") {
    const realWorkspace = safeRealpath(opts.workspaceRoot);
    const realTmp = safeRealpath(os.tmpdir());
    writableRoots.push(realWorkspace);
    if (realTmp && realTmp !== realWorkspace) {
      writableRoots.push(realTmp);
    }
  }

  const profile = buildSeatbeltProfile(opts.mode, writableRoots);
  const platform = opts.platform ?? process.platform;
  const available = opts.seatbeltAvailable ?? (platform === "darwin" ? isSeatbeltAvailable() : false);

  if (platform !== "darwin") {
    return {
      argv: [...shellArgv],
      profile,
      enforcement: "partial",
      reason: `macOS Seatbelt unavailable on platform "${platform}"`,
    };
  }

  if (!available) {
    return {
      argv: [...shellArgv],
      profile,
      enforcement: "partial",
      reason: `${SANDBOX_EXEC_BIN} is not executable`,
    };
  }

  const defineArgs: string[] = [];
  for (let i = 0; i < writableRoots.length; i += 1) {
    defineArgs.push("-D", `${paramNameForIndex(i)}=${writableRoots[i]!}`);
  }

  return {
    argv: [SANDBOX_EXEC_BIN, "-p", profile, ...defineArgs, "--", ...shellArgv],
    profile,
    enforcement: "full",
  };
}
