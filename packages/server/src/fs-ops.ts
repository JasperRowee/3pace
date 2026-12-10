import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AppBootstrapSnapshot, BotGuardrailRule, LocalFileNode, MountedFolder } from "@3pace/shared";

const IGNORED_NAMES = new Set(["node_modules", ".git", "dist", ".DS_Store", ".turbo", "coverage"]);

export const PROTECTED_APP_BUNDLE_PATH = "/Applications/3pace.app";
export const PROTECTED_APP_BUNDLE_ERROR = "Protected app bundle: /Applications/3pace.app is read-only";

function normalizeMacPathForCompare(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function isProtectedAppBundlePath(targetPath: string): boolean {
  const raw = String(targetPath ?? "").trim();
  if (!raw) return false;
  const protectedNorm = normalizeMacPathForCompare(PROTECTED_APP_BUNDLE_PATH);
  const candidates = new Set<string>([raw, path.resolve(raw)]);

  // Also resolve symlinks if target or nearest ancestor exists
  try {
    candidates.add(fs.realpathSync(path.resolve(raw)));
  } catch {
    let cur = path.resolve(raw);
    const tail: string[] = [];
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        const realParent = fs.realpathSync(cur);
        candidates.add(path.join(realParent, ...tail));
        break;
      } catch {
        // continue walking up
      }
    }
  }

  for (const candidate of candidates) {
    const norm = normalizeMacPathForCompare(candidate);
    if (norm === protectedNorm || norm.startsWith(`${protectedNorm}/`)) {
      return true;
    }
  }
  return false;
}

export function assertNotProtectedAppBundle(targetPath: string): void {
  if (isProtectedAppBundlePath(targetPath)) {
    const err = new Error(PROTECTED_APP_BUNDLE_ERROR) as Error & { status?: number };
    err.status = 403;
    throw err;
  }
}

export function assertNotBlockedByHardGuardrails(
  targetPath: string,
  rules?: BotGuardrailRule[] | null,
): { blocked: boolean; rule?: BotGuardrailRule } {
  const cleanTarget = String(targetPath ?? "").trim();
  if (!cleanTarget || !Array.isArray(rules) || rules.length === 0) {
    return { blocked: false };
  }
  const targetNorm = normalizeMacPathForCompare(cleanTarget);
  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    if (rule.kind === "soft_rule") continue;
    if (rule.policy !== "deny") continue;
    const pat = typeof rule.pattern === "string" ? rule.pattern.trim() : "";
    if (!pat) continue;
    const patNorm = normalizeMacPathForCompare(pat);
    if (patNorm && targetNorm.includes(patNorm)) {
      const err = new Error(
        `Guardrail hard_block 「${rule.name}」 blocked file operation on ${cleanTarget} (pattern: ${pat})`,
      ) as Error & { status?: number; ruleId?: string };
      err.status = 403;
      err.ruleId = rule.id;
      throw err;
    }
  }
  return { blocked: false };
}

function isIgnoredWorkspaceEntry(currentDir: string, rootAbs: string, entry: fs.Dirent): boolean {
  if (IGNORED_NAMES.has(entry.name)) return true;
  if (!entry.isDirectory() && entry.name.toLowerCase() === "skill.md") {
    return true;
  }
  if (entry.isDirectory() && entry.name.toLowerCase() === "skills") {
    const parentName = path.basename(currentDir).toLowerCase();
    if (parentName === ".agents" || parentName === ".3pace") {
      return true;
    }
    const rel = path.relative(rootAbs, path.join(currentDir, entry.name)).split(path.sep).join("/").toLowerCase();
    if (
      rel === ".agents/skills" ||
      rel === ".3pace/skills" ||
      rel.endsWith("/.agents/skills") ||
      rel.endsWith("/.3pace/skills")
    ) {
      return true;
    }
  }
  return false;
}

function getFolderGitStatusMap(rootAbs: string): Map<string, "M" | "A" | "U"> {
  const map = new Map<string, "M" | "A" | "U">();
  try {
    const out = execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: rootAbs,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const rawLine of out.split(/\r?\n/)) {
      if (rawLine.length < 4) continue;
      const xy = rawLine.slice(0, 2);
      let filePart = rawLine.slice(3).trim();
      if (filePart.includes(" -> ")) filePart = filePart.split(" -> ").pop()!.trim();
      if (filePart.startsWith('"') && filePart.endsWith('"')) filePart = filePart.slice(1, -1);
      const normalized = filePart.split(path.sep).join("/");
      const status: "M" | "A" | "U" = xy === "??" ? "U" : (xy.includes("A") ? "A" : "M");
      map.set(normalized, status);
    }
  } catch {
    // not a git repository or git unavailable
  }
  return map;
}

export function getFileGitDiff(folder: MountedFolder, relativePath: string): string {
  const rootAbs = path.resolve(folder.rootPath);
  if (!fs.existsSync(rootAbs) || !relativePath) return "";
  try {
    const unstaged = execFileSync("git", ["diff", "--", relativePath], {
      cwd: rootAbs,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (unstaged) return unstaged;
    return execFileSync("git", ["diff", "--cached", "--", relativePath], {
      cwd: rootAbs,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Scans a mounted folder. `startAbs` (already confined to the mount by the caller) lists a sub directory; with
 * `maxDepth = 1` that is one level. Directories past `maxDepth` are returned WITHOUT `children` (= not loaded, the
 * client fetches that level on demand) — never as an empty list.
 */
export function scanMountedFolderTree(folder: MountedFolder, maxDepth = 4, startAbs?: string): LocalFileNode[] {
  const rootAbs = path.resolve(folder.rootPath);
  if (!fs.existsSync(rootAbs)) return [];
  const gitMap = getFolderGitStatusMap(rootAbs);

  function walk(currentDir: string, depth: number): LocalFileNode[] {
    if (depth > maxDepth) return [];
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const filtered = entries
      .filter((e) => !isIgnoredWorkspaceEntry(currentDir, rootAbs, e))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    return filtered.map((entry) => {
      const abs = path.join(currentDir, entry.name);
      const rel = path.relative(rootAbs, abs).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (depth >= maxDepth) {
          return { name: entry.name, relativePath: rel, absolutePath: abs, kind: "dir", gitStatus: dirGitStatus(gitMap, rel) };
        }
        const children = walk(abs, depth + 1);
        const dirStatus = children.some((c) => c.gitStatus === "M")
          ? "M"
          : children.some((c) => c.gitStatus === "A")
            ? "A"
            : children.some((c) => c.gitStatus === "U")
              ? "U"
              : null;
        return {
          name: entry.name,
          relativePath: rel,
          absolutePath: abs,
          kind: "dir",
          gitStatus: dirStatus,
          children,
        };
      }
      let size: number | undefined;
      try {
        size = fs.statSync(abs).size;
      } catch {
        size = undefined;
      }
      return {
        name: entry.name,
        relativePath: rel,
        absolutePath: abs,
        kind: "file",
        gitStatus: gitMap.get(rel) ?? null,
        ...(size !== undefined ? { size } : {}),
      };
    });
  }

  return walk(startAbs ?? rootAbs, 1);
}

/** Git status of an unexpanded directory, derived from the status map (no walk needed). */
function dirGitStatus(gitMap: Map<string, "M" | "A" | "U">, rel: string): "M" | "A" | "U" | null {
  const prefix = `${rel}/`;
  let best: "M" | "A" | "U" | null = null;
  for (const [p, st] of gitMap) {
    if (!p.startsWith(prefix)) continue;
    if (st === "M") return "M";
    if (st === "A" || (st === "U" && best === null)) best = st === "A" ? "A" : best ?? "U";
  }
  return best;
}

const BUDGET_READ_CHUNK = 64 * 1024;

export type BudgetedFileRead =
  | { kind: "text"; content: string; size: number }
  | { kind: "tooLarge"; size: number }
  | { kind: "binary"; size: number };

/**
 * ⇧⌘F search read. The budget is enforced on the opened descriptor, not on an earlier `stat`: at most
 * `maxBytes + 1` bytes are ever read (a file that grows after stat is still caught), and the WHOLE in-budget
 * buffer is scanned for NUL before any text is returned (a late binary marker is still caught).
 */
export function readFileWithinBudget(absolutePath: string, maxBytes: number): BudgetedFileRead {
  const fd = fs.openSync(absolutePath, "r");
  try {
    const statSize = fs.fstatSync(fd).size;
    if (statSize > maxBytes) return { kind: "tooLarge", size: statSize };
    const limit = maxBytes + 1;
    const chunks: Buffer[] = [];
    let read = 0;
    while (read < limit) {
      const chunk = Buffer.alloc(Math.min(BUDGET_READ_CHUNK, limit - read));
      const n = fs.readSync(fd, chunk, 0, chunk.length, read);
      if (n === 0) break;
      chunks.push(n === chunk.length ? chunk : chunk.subarray(0, n));
      read += n;
    }
    if (read > maxBytes) return { kind: "tooLarge", size: Math.max(read, statSize) };
    const buf = Buffer.concat(chunks, read);
    if (buf.includes(0)) return { kind: "binary", size: read };
    return { kind: "text", content: buf.toString("utf8"), size: read };
  } finally {
    fs.closeSync(fd);
  }
}

export function resolveSafeMountedFile(
  folder: MountedFolder,
  requestedPath: string,
  opts?: { write?: boolean },
): { absolutePath: string; relativePath: string } {
  const trimmed = String(requestedPath ?? "").trim();
  if (!trimmed || trimmed.includes("\0")) {
    const err = new Error("Missing or invalid file path") as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (opts?.write) {
    assertNotProtectedAppBundle(trimmed);
    assertNotProtectedAppBundle(folder.rootPath);
  }

  const rootAbs = path.resolve(folder.rootPath);
  let rootReal = rootAbs;
  if (fs.existsSync(rootAbs)) {
    try {
      rootReal = fs.realpathSync(rootAbs);
    } catch {
      rootReal = rootAbs;
    }
  }

  const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(rootAbs, trimmed);
  if (opts?.write) {
    assertNotProtectedAppBundle(abs);
  }
  if (abs === rootAbs) {
    const err = new Error("Path must target a file inside mounted folder") as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (!abs.startsWith(rootAbs + path.sep)) {
    const err = new Error("Path escapes mounted folder root") as Error & { status?: number };
    err.status = 403;
    throw err;
  }

  // Symlink escape guard via fs.realpathSync (checks existing target or nearest existing ancestor)
  if (fs.existsSync(abs)) {
    const realTarget = fs.realpathSync(abs);
    if (realTarget !== rootReal && !realTarget.startsWith(rootReal + path.sep)) {
      const err = new Error("Path escapes mounted folder root via symlink") as Error & { status?: number };
      err.status = 403;
      throw err;
    }
  } else {
    let ancestor = path.dirname(abs);
    while (ancestor && ancestor !== path.dirname(ancestor) && !fs.existsSync(ancestor)) {
      ancestor = path.dirname(ancestor);
    }
    if (fs.existsSync(ancestor)) {
      const realAncestor = fs.realpathSync(ancestor);
      if (realAncestor !== rootReal && !realAncestor.startsWith(rootReal + path.sep)) {
        const err = new Error("Path escapes mounted folder root via symlink") as Error & { status?: number };
        err.status = 403;
        throw err;
      }
    }
  }

  const rel = path.relative(rootAbs, abs).split(path.sep).join("/");
  return { absolutePath: abs, relativePath: rel };
}

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}\b/g,
  /\bwhsec_[A-Za-z0-9_-]{6,}\b/g,
  /\bghp_[A-Za-z0-9_-]{6,}\b/g,
  /\bxoxb-[A-Za-z0-9_-]{6,}\b/g,
  /((?:apiKey|api_key|token|secret|password|API\s*Key)\s*[=:]\s*)([^\s&"',;）)]+)/gi,
  /(Bearer\s+)([A-Za-z0-9._-]+)/gi,
];

export function redactSecretsInText(input?: string | null): { text: string; replacements: number } {
  let text = String(input ?? "");
  if (!text) return { text: "", replacements: 0 };
  let replacements = 0;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (...args) => {
      replacements += 1;
      // Patterns with capture prefix vs full token
      if (typeof args[1] === "string" && typeof args[2] === "string") {
        return `${args[1]}[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  return { text, replacements };
}

export function redactSecrets(val: unknown): string {
  return redactSecretsInText(String(val ?? "")).text;
}

function deepRedact<T>(value: T, counter: { count: number }): T {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    const res = redactSecretsInText(value);
    counter.count += res.replacements;
    return res.text as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => deepRedact(v, counter)) as unknown as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(secret|token|password|apiKey|privateKey)/i.test(k) && v !== null && v !== undefined && String(v).length > 0) {
        counter.count += 1;
        out[k] = "[REDACTED]";
      } else {
        out[k] = deepRedact(v, counter);
      }
    }
    return out as T;
  }
  return value;
}

export interface ExportSelectionOptions {
  botIds?: string[];
  projectIds?: string[];
  skillIds?: string[];
  routineIds?: string[];
  miniAppIds?: string[];
  mcpServerIds?: string[];
  thinkingPresetIds?: string[];
  workflowIds?: string[];
  includeBots?: boolean;
  includeProjects?: boolean;
  includeSkills?: boolean;
  includeRoutines?: boolean;
  includeMiniApps?: boolean;
  includeMcpServers?: boolean;
  includeThinkingPresets?: boolean;
  includeWorkflows?: boolean;
  includeDocs?: boolean;
  includeMessages?: boolean;
  includeOwnerPrivateMemory?: boolean;
  redactSecrets?: boolean;
  extraSecrets?: Record<string, string>;
}

export function buildSelectiveRedactedExport(snap: AppBootstrapSnapshot, opts: ExportSelectionOptions = {}) {
  const counter = { count: 0 };
  const includeBots = opts.includeBots ?? true;
  const includeProjects = opts.includeProjects ?? true;
  const includeSkills = opts.includeSkills ?? true;
  const includeRoutines = opts.includeRoutines ?? true;
  const includeMiniApps = opts.includeMiniApps ?? true;
  const includeMcpServers = opts.includeMcpServers ?? true;
  const includeThinkingPresets = opts.includeThinkingPresets ?? true;
  const includeWorkflows = opts.includeWorkflows ?? true;

  const rawBundle: Record<string, unknown> = {
    version: "3pace-export-v1",
    exportedBy: { id: snap.me?.id ?? "u_me", name: String(snap.me?.name ?? "") },
  };

  if (includeBots) {
    const bots = snap.bots ?? [];
    const selected = opts.botIds ? bots.filter((b) => opts.botIds!.includes(b.id)) : bots;
    rawBundle.bots = selected.map((b) => ({
      ...b,
      memoryOwnerPrivate: opts.includeOwnerPrivateMemory ? String(b.memoryOwnerPrivate ?? "") : "[REDACTED_OWNER_PRIVATE]",
    }));
    if (!opts.includeOwnerPrivateMemory) counter.count += selected.length;
  }
  if (includeProjects) {
    const projects = snap.projects ?? [];
    rawBundle.projects = opts.projectIds ? projects.filter((p) => opts.projectIds!.includes(p.id)) : projects;
  }
  if (includeSkills) {
    const skills = snap.skills ?? [];
    rawBundle.skills = opts.skillIds ? skills.filter((s) => opts.skillIds!.includes(s.id)) : skills;
  }
  if (includeThinkingPresets) {
    const presets = snap.thinkingPresets ?? [];
    rawBundle.thinkingPresets = opts.thinkingPresetIds
      ? presets.filter((p) => opts.thinkingPresetIds!.includes(p.id))
      : presets;
    rawBundle.activeThinkingPresetId = snap.activeThinkingPresetId ?? null;
  }
  if (includeWorkflows) {
    const workflows = snap.workflows ?? [];
    rawBundle.workflows = opts.workflowIds
      ? workflows.filter((w) => opts.workflowIds!.includes(w.id))
      : workflows;
  }
  if (includeRoutines) {
    const routines = snap.routines ?? [];
    rawBundle.routines = opts.routineIds ? routines.filter((r) => opts.routineIds!.includes(r.id)) : routines;
  }
  if (includeMiniApps) {
    const miniApps = snap.miniApps ?? [];
    rawBundle.miniApps = opts.miniAppIds ? miniApps.filter((a) => opts.miniAppIds!.includes(a.id)) : miniApps;
  }
  if (includeMcpServers) {
    const mcpServers = snap.mcpServers ?? [];
    rawBundle.mcpServers = opts.mcpServerIds ? mcpServers.filter((m) => opts.mcpServerIds!.includes(m.id)) : mcpServers;
  }
  if (opts.includeDocs === true) {
    rawBundle.docs = snap.docs ?? [];
  }
  if (opts.includeMessages === true) {
    rawBundle.groups = snap.groups ?? [];
    rawBundle.friends = snap.friends ?? [];
    rawBundle.threads = snap.threads ?? [];
    rawBundle.messagesByThread = snap.messagesByThread ?? {};
  }
  if (opts.extraSecrets) {
    rawBundle.extraSecrets = opts.extraSecrets;
  }

  const bundle = opts.redactSecrets === false ? rawBundle : deepRedact(rawBundle, counter);
  return {
    ok: true,
    exportedAt: Date.now(),
    redactedCount: counter.count,
    bundle,
  };
}
