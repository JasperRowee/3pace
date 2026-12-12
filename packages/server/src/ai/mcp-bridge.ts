import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AppBootstrapSnapshot,
  type Bot,
  type Group,
  SERVER_PORT,
} from "@3pace/shared";
import { guardExecutionDirs, isLegacyWorkbenchPath } from "../legacy-paths.ts";
import { issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { clearStaleAntigravityCliSessions } from "./cli-sessions.ts";

export const COLLAB_MCP_SERVER_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "collab-mcp-server.mjs",
);

export interface ResolvedChildNodeBinary {
  command: string;
  usesElectronFallback: boolean;
}

export function resolveNodeBinaryForChild(options?: {
  candidates?: string[];
  pathEnv?: string;
  execPath?: string;
  existsSync?: (p: string) => boolean;
}): ResolvedChildNodeBinary {
  const exists =
    options?.existsSync ??
    ((p: string) => {
      try {
        return fs.existsSync(p) && fs.statSync(p).isFile();
      } catch {
        return false;
      }
    });

  const fixedCandidates = options?.candidates ?? [
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
  ];
  for (const candidate of fixedCandidates) {
    if (candidate && exists(candidate)) {
      return { command: candidate, usesElectronFallback: false };
    }
  }

  const pathEnv = options?.pathEnv ?? process.env.PATH ?? "";
  const nodeBinName = process.platform === "win32" ? "node.exe" : "node";
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = path.join(trimmed, nodeBinName);
    if (exists(candidate)) {
      return { command: candidate, usesElectronFallback: false };
    }
  }

  return {
    command: options?.execPath ?? process.execPath,
    usesElectronFallback: true,
  };
}

export interface CollabMcpBridgeConfig {
  serverUrl: string;
  env: Record<string, string>;
  claudeMcpConfigPath?: string;
  codexConfigOverrides: string[];
  nodeCommand?: string;
  collabMcpServerPath?: string;
  usesElectronFallback?: boolean;
}

export function prepareCollabMcpBridge(
  dataDir: string,
  threadId: string | undefined,
  botId: string,
  nodeBinaryOverride?: ResolvedChildNodeBinary,
  options?: { dispatchScope?: string; turnReadOnly?: boolean },
): CollabMcpBridgeConfig {
  const serverUrl = (
    process.env.THREEPACE_SERVER_URL || `http://127.0.0.1:${process.env.PORT || SERVER_PORT}`
  ).replace(/\/+$/, "");
  const resolvedNode = nodeBinaryOverride ?? resolveNodeBinaryForChild();
  const dispatchScope = options?.dispatchScope?.trim() || "";
  const turnReadOnlyFlag = options?.turnReadOnly ? "1" : "0";
  const env: Record<string, string> = {
    THREEPACE_SERVER_URL: serverUrl,
    THREEPACE_THREAD_ID: threadId || "",
    THREEPACE_BOT_ID: botId,
    // Server-signed identity binding verified by POST /api/tools/invoke (see runtime/mcp-session.ts).
    THREEPACE_MCP_SESSION_TOKEN: issueMcpSessionToken(botId, threadId),
    THREE_PACE_TURN_READ_ONLY: turnReadOnlyFlag,
    ...(dispatchScope ? { THREEPACE_DISPATCH_SCOPE: dispatchScope } : {}),
    ...(resolvedNode.usesElectronFallback ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };

  if (!fs.existsSync(COLLAB_MCP_SERVER_PATH)) {
    return { serverUrl, env, codexConfigOverrides: [] };
  }

  let claudeMcpConfigPath: string | undefined;
  try {
    const cfgDir = path.join(path.resolve(dataDir), "mcp-configs");
    fs.mkdirSync(cfgDir, { recursive: true });
    const modeSuffix = options?.turnReadOnly ? "ro" : "rw";
    const safeKey = `${botId}_${threadId || "global"}_${modeSuffix}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 68);
    claudeMcpConfigPath = path.join(cfgDir, `collab-${safeKey}.json`);
    const payload = {
      mcpServers: {
        threepace_collab: {
          command: resolvedNode.command,
          args: [COLLAB_MCP_SERVER_PATH],
          env,
        },
      },
    };
    fs.writeFileSync(claudeMcpConfigPath, JSON.stringify(payload, null, 2), "utf8");
    env.THREEPACE_MCP_CONFIG_PATH = claudeMcpConfigPath;
  } catch {
    claudeMcpConfigPath = undefined;
  }

  const codexConfigOverrides = [
    `mcp_servers.threepace_collab.command=${JSON.stringify(resolvedNode.command)}`,
    `mcp_servers.threepace_collab.args=${JSON.stringify([COLLAB_MCP_SERVER_PATH])}`,
    `mcp_servers.threepace_collab.env.THREEPACE_SERVER_URL=${JSON.stringify(env.THREEPACE_SERVER_URL)}`,
    `mcp_servers.threepace_collab.env.THREEPACE_THREAD_ID=${JSON.stringify(env.THREEPACE_THREAD_ID)}`,
    `mcp_servers.threepace_collab.env.THREEPACE_BOT_ID=${JSON.stringify(env.THREEPACE_BOT_ID)}`,
    `mcp_servers.threepace_collab.env.THREEPACE_MCP_SESSION_TOKEN=${JSON.stringify(env.THREEPACE_MCP_SESSION_TOKEN)}`,
    `mcp_servers.threepace_collab.env.THREE_PACE_TURN_READ_ONLY=${JSON.stringify(env.THREE_PACE_TURN_READ_ONLY)}`,
    ...(dispatchScope
      ? [`mcp_servers.threepace_collab.env.THREEPACE_DISPATCH_SCOPE=${JSON.stringify(dispatchScope)}`]
      : []),
    ...(resolvedNode.usesElectronFallback
      ? [`mcp_servers.threepace_collab.env.ELECTRON_RUN_AS_NODE="1"`]
      : []),
  ];

  return {
    serverUrl,
    env,
    claudeMcpConfigPath,
    codexConfigOverrides,
    nodeCommand: resolvedNode.command,
    collabMcpServerPath: COLLAB_MCP_SERVER_PATH,
    usesElectronFallback: resolvedNode.usesElectronFallback,
  };
}

/**
 * Ensures `threepace_collab` is registered in Gemini CLI's user settings file
 * (`<geminiHomeDir>/.gemini/settings.json`) using `$THREEPACE_*` env references
 * so each spawned `gemini` process injects its own per-turn bot/thread/session token
 * without race conditions or clobbering the user's other MCP servers.
 */
export function ensureGeminiCollabMcpRegistered(
  geminiHomeDir: string,
  nodeBinaryOverride?: ResolvedChildNodeBinary,
): string | undefined {
  if (!geminiHomeDir || !fs.existsSync(COLLAB_MCP_SERVER_PATH)) return undefined;
  const resolvedNode = nodeBinaryOverride ?? resolveNodeBinaryForChild();
  const settingsDir = path.join(path.resolve(geminiHomeDir), ".gemini");
  const settingsPath = path.join(settingsDir, "settings.json");

  try {
    fs.mkdirSync(settingsDir, { recursive: true });
    let current: Record<string, unknown> = {};
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, "utf8").trim();
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          current = parsed as Record<string, unknown>;
        }
      }
    }

    const desiredEntry: Record<string, unknown> = {
      command: resolvedNode.command,
      args: [COLLAB_MCP_SERVER_PATH],
      env: {
        THREEPACE_SERVER_URL: "$THREEPACE_SERVER_URL",
        THREEPACE_THREAD_ID: "$THREEPACE_THREAD_ID",
        THREEPACE_BOT_ID: "$THREEPACE_BOT_ID",
        THREEPACE_MCP_SESSION_TOKEN: "$THREEPACE_MCP_SESSION_TOKEN",
        THREEPACE_DISPATCH_SCOPE: "$THREEPACE_DISPATCH_SCOPE",
        THREE_PACE_TURN_READ_ONLY: "$THREE_PACE_TURN_READ_ONLY",
        ...(resolvedNode.usesElectronFallback ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      },
      trust: true,
    };

    const existingServers =
      current.mcpServers && typeof current.mcpServers === "object" && !Array.isArray(current.mcpServers)
        ? { ...(current.mcpServers as Record<string, unknown>) }
        : {};
    const prevSerialized = JSON.stringify(existingServers.threepace_collab ?? null);
    const nextSerialized = JSON.stringify(desiredEntry);
    if (prevSerialized !== nextSerialized) {
      existingServers.threepace_collab = desiredEntry;
      current.mcpServers = existingServers;
      fs.writeFileSync(settingsPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    }
    return settingsPath;
  } catch {
    return undefined;
  }
}

/**
 * Ensures `threepace_collab` is registered in Antigravity (`agy`) MCP config
 * (`<agyAppDataDir>/mcp_config.json`) while preserving all existing MCP servers.
 */
export function ensureAntigravityCollabMcpRegistered(
  agyAppDataDir: string,
  nodeBinaryOverride?: ResolvedChildNodeBinary,
  options?: { dataDir?: string; currentThreadId?: string },
): string | undefined {
  if (!agyAppDataDir || !fs.existsSync(COLLAB_MCP_SERVER_PATH)) return undefined;
  const resolvedNode = nodeBinaryOverride ?? resolveNodeBinaryForChild();
  const resolvedDir = path.resolve(agyAppDataDir);
  const configPath = path.join(resolvedDir, "mcp_config.json");

  try {
    fs.mkdirSync(resolvedDir, { recursive: true });
    let current: Record<string, unknown> = {};
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, "utf8").trim();
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          current = parsed as Record<string, unknown>;
        }
      }
    }

    const desiredEntry: Record<string, unknown> = {
      command: resolvedNode.command,
      args: [COLLAB_MCP_SERVER_PATH],
      ...(resolvedNode.usesElectronFallback ? { env: { ELECTRON_RUN_AS_NODE: "1" } } : {}),
    };

    const existingServers =
      current.mcpServers && typeof current.mcpServers === "object" && !Array.isArray(current.mcpServers)
        ? { ...(current.mcpServers as Record<string, unknown>) }
        : {};
    const prevSerialized = JSON.stringify(existingServers.threepace_collab ?? null);
    const nextSerialized = JSON.stringify(desiredEntry);
    let agyCliConfigUpdated = false;
    if (prevSerialized !== nextSerialized) {
      existingServers.threepace_collab = desiredEntry;
      current.mcpServers = existingServers;
      fs.writeFileSync(configPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    }

    // Also mirror into sibling `<geminiRoot>/config/mcp_config.json`, which `agy` CLI reads natively (`agy mcp list`).
    const agyCliConfigDir = path.join(path.dirname(resolvedDir), "config");
    const agyCliConfigPath = path.join(agyCliConfigDir, "mcp_config.json");
    if (agyCliConfigPath !== configPath) {
      try {
        fs.mkdirSync(agyCliConfigDir, { recursive: true });
        let cliCfg: Record<string, unknown> = {};
        if (fs.existsSync(agyCliConfigPath)) {
          const rawCli = fs.readFileSync(agyCliConfigPath, "utf8").trim();
          if (rawCli) {
            const parsedCli = JSON.parse(rawCli) as unknown;
            if (parsedCli && typeof parsedCli === "object" && !Array.isArray(parsedCli)) {
              cliCfg = parsedCli as Record<string, unknown>;
            }
          }
        }
        const cliServers =
          cliCfg.mcpServers && typeof cliCfg.mcpServers === "object" && !Array.isArray(cliCfg.mcpServers)
            ? { ...(cliCfg.mcpServers as Record<string, unknown>) }
            : {};
        if (JSON.stringify(cliServers.threepace_collab ?? null) !== nextSerialized) {
          cliServers.threepace_collab = desiredEntry;
          cliCfg.mcpServers = cliServers;
          fs.writeFileSync(agyCliConfigPath, `${JSON.stringify(cliCfg, null, 2)}\n`, "utf8");
          agyCliConfigUpdated = true;
        }
      } catch {
        // non-fatal
      }
    } else if (prevSerialized !== nextSerialized) {
      agyCliConfigUpdated = true;
    }
    if (agyCliConfigUpdated && options?.dataDir) {
      clearStaleAntigravityCliSessions(options.dataDir, {
        currentThreadId: options.currentThreadId,
      });
    }
    return configPath;
  } catch {
    return undefined;
  }
}

export function resolveThreadExecutionWorkspace(
  snap: AppBootstrapSnapshot,
  threadId?: string,
): { cwd: string; addDirs: string[] } {
  const thread = threadId ? snap.threads.find((t) => t.id === threadId) : undefined;
  const group = threadId
    ? snap.groups.find((g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId))
    : undefined;
  const projectId = thread?.projectId ?? group?.projectId ?? null;

  const isExistingDir = (dirPath?: string | null): dirPath is string => {
    if (typeof dirPath !== "string" || !dirPath.trim()) return false;
    // Track 0: historical config may still point into the sealed ~/.harness3 workspace.
    if (isLegacyWorkbenchPath(dirPath.trim())) return false;
    try {
      return fs.existsSync(dirPath.trim());
    } catch {
      return false;
    }
  };

  const matchedMountedDirs = projectId
    ? (snap.mountedFolders ?? [])
        .filter((f) => f.projectId === projectId && isExistingDir(f.rootPath))
        .map((f) => f.rootPath.trim())
    : [];

  const rawGroupWorkingDir = (group as (Group & { workingDir?: string | null }) | undefined)?.workingDir;
  const validGroupWorkingDir = isExistingDir(rawGroupWorkingDir) ? rawGroupWorkingDir.trim() : undefined;

  const cwd = matchedMountedDirs[0] ?? validGroupWorkingDir ?? os.homedir();
  const addDirs = Array.from(
    new Set([
      ...matchedMountedDirs,
      ...(validGroupWorkingDir ? [validGroupWorkingDir] : []),
      cwd,
    ]),
  );
  return { cwd, addDirs };
}

/**
 * Final cwd / addDirs for a bot run. Explicit opts win over the thread workspace, but every entry passes the
 * legacy ~/.harness3 guard; a legacy cwd falls back to the bot's own workspace under the data dir.
 */
export function resolveEffectiveExecutionDirs(input: {
  dataDir: string;
  snap: AppBootstrapSnapshot;
  bot?: Pick<Bot, "id"> | null;
  threadId?: string;
  cwd?: string;
  addDirs?: string[];
}): { cwd: string; addDirs: string[]; blocked: string[] } {
  const workspace = resolveThreadExecutionWorkspace(input.snap, input.threadId);
  const botWorkspace = path.join(input.dataDir, "workspaces", (input.bot?.id ?? "default").replace(/[^A-Za-z0-9_-]/g, "_"));
  const out = guardExecutionDirs(
    { cwd: input.cwd ?? workspace.cwd, addDirs: input.addDirs ?? workspace.addDirs },
    botWorkspace,
  );
  if (out.cwd === botWorkspace) {
    try {
      fs.mkdirSync(botWorkspace, { recursive: true });
    } catch {
      // best effort: an unusable workspace surfaces later as a normal cwd error
    }
  }
  if (out.blocked.length > 0) console.warn(`[runner] dropped legacy ~/.harness3 exec dirs: ${out.blocked.join(", ")}`);
  return out;
}
