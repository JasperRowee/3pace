import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ImPluginId, ImPluginStatus } from "@3pace/shared";
import { resolveCliBinary, resolveUserShellPath } from "../ai/engines.ts";

const execFileAsync = promisify(execFile);

export const IM_PLUGIN_IDS: readonly ImPluginId[] = [
  "feishu",
  "lark",
  "wechat",
  "imessage",
  "whatsapp",
  "telegram",
  "slack",
  "discord",
] as const;

const IM_PLUGIN_ID_SET = new Set<string>(IM_PLUGIN_IDS);

export function isImPluginId(raw: string): raw is ImPluginId {
  return IM_PLUGIN_ID_SET.has(raw);
}

interface ImPluginDefinition {
  id: ImPluginId;
  name: string;
  subtitle: string;
  transport: "cli" | "mcp" | "local_db";
  packageName: string;
  domain: "feishu" | "lark" | null;
  binaryName?: string;
  npmInstallSpec?: string;
  installCommand?: string;
  notes: string;
}

const IM_PLUGIN_CATALOG: readonly ImPluginDefinition[] = [
  {
    id: "feishu",
    name: "飞书 (Feishu)",
    subtitle: "官方 lark-cli 国内版 · 消息、文档与日历",
    transport: "cli",
    packageName: "@larksuite/cli",
    domain: "feishu",
    binaryName: "lark-cli",
    npmInstallSpec: "@larksuite/cli",
    installCommand: "npm install -g @larksuite/cli",
    notes: "官方 @larksuite/cli 国内飞书域名 (--domain feishu)，完全独立于 Composio，按需安装",
  },
  {
    id: "lark",
    name: "Lark (海外版)",
    subtitle: "官方 lark-cli 海外版 · 独立域名账号配置",
    transport: "cli",
    packageName: "@larksuite/cli",
    domain: "lark",
    binaryName: "lark-cli",
    npmInstallSpec: "@larksuite/cli",
    installCommand: "npm install -g @larksuite/cli",
    notes: "官方 @larksuite/cli 海外版独立域名 (--domain lark)，可与国内飞书并存，完全独立于 Composio",
  },
  {
    id: "wechat",
    name: "微信 (WeChat)",
    subtitle: "本机只读数据库解析 (chatlog)",
    transport: "local_db",
    packageName: "chatlog",
    domain: null,
    binaryName: "chatlog",
    installCommand: "brew install chatlog || go install github.com/sjzar/chatlog@latest",
    notes: "本机只读数据库解析（路线 A），秒查历史消息与文件",
  },
  {
    id: "imessage",
    name: "iMessage / 短信",
    subtitle: "macOS 原生 Messages 数据库只读检索",
    transport: "local_db",
    packageName: "macos-messages-db",
    domain: null,
    notes: "macOS 零安装即用，直接只读检索 ~/Library/Messages/chat.db（需授予完全磁盘访问权限）",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    subtitle: "多端扫码配对 MCP 桥接",
    transport: "mcp",
    packageName: "whatsapp-mcp",
    domain: null,
    npmInstallSpec: "@lharries/whatsapp-mcp",
    installCommand: "npx -y @lharries/whatsapp-mcp",
    notes: "多端扫码配对，本机 SQLite 同步消息与媒体",
  },
  {
    id: "telegram",
    name: "Telegram",
    subtitle: "MTProto 个人号协议 MCP",
    transport: "mcp",
    packageName: "telegram-mcp",
    domain: null,
    npmInstallSpec: "telegram-mcp",
    installCommand: "npx -y telegram-mcp",
    notes: "MTProto 个人号协议，支持全部私聊/群聊历史与文件",
  },
  {
    id: "slack",
    name: "Slack",
    subtitle: "工作区频道与历史消息 MCP",
    transport: "mcp",
    packageName: "@modelcontextprotocol/server-slack",
    domain: null,
    npmInstallSpec: "@modelcontextprotocol/server-slack",
    installCommand: "npx -y @modelcontextprotocol/server-slack",
    notes: "通过 MCP 检索 Slack 工作区频道、讨论串与历史消息",
  },
  {
    id: "discord",
    name: "Discord",
    subtitle: "社区服务器与频道消息 MCP",
    transport: "mcp",
    packageName: "discord-mcp",
    domain: null,
    npmInstallSpec: "discord-mcp",
    installCommand: "npx -y discord-mcp",
    notes: "通过 MCP 连接 Discord 服务器频道、私信与历史记录",
  },
] as const;

interface PersistedImPluginRecord {
  installed?: boolean;
  enabled?: boolean;
  connected?: boolean;
  accountLabel?: string | null;
  binaryPath?: string | null;
  lastCheckedAt?: number;
}

interface PersistedImPluginsFile {
  plugins: Partial<Record<ImPluginId, PersistedImPluginRecord>>;
}

export interface ImPluginMessageItem {
  id: string;
  sender: string;
  chat?: string | null;
  text: string;
  isFromMe?: boolean;
  timestamp: string | null;
  source: ImPluginId;
}

export interface ImPluginMessagesResult {
  ok: boolean;
  pluginId: ImPluginId;
  transport: "cli" | "mcp" | "local_db";
  installed: boolean;
  enabled: boolean;
  connected: boolean;
  messages: ImPluginMessageItem[];
  count: number;
  hint?: string;
  error?: string;
}

const installingSet = new Set<ImPluginId>();

function getImPluginsFilePath(dataDir: string): string {
  return path.join(dataDir, "im-plugins.json");
}

function getMcpPluginPrefixDir(dataDir: string): string {
  return path.join(dataDir, "im-plugin-packages");
}

function getMacMessagesDbPath(): string {
  return path.join(os.homedir(), "Library", "Messages", "chat.db");
}

function loadPersistedImPlugins(dataDir: string): PersistedImPluginsFile {
  const filePath = getImPluginsFilePath(dataDir);
  if (!fs.existsSync(filePath)) return { plugins: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedImPluginsFile>;
    return {
      plugins: raw.plugins && typeof raw.plugins === "object" ? raw.plugins : {},
    };
  } catch {
    return { plugins: {} };
  }
}

function savePersistedImPlugins(dataDir: string, payload: PersistedImPluginsFile): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getImPluginsFilePath(dataDir);
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod
  }
}

function resolveBinaryAcrossCommonDirs(binaryName: string): string | null {
  const fromPath = resolveCliBinary(binaryName);
  if (fromPath) return fromPath;
  const extraCandidates = [
    path.join(os.homedir(), "go", "bin", binaryName),
    path.join("/opt/homebrew/bin", binaryName),
    path.join("/usr/local/bin", binaryName),
    path.join(os.homedir(), ".npm-global", "bin", binaryName),
    path.join(os.homedir(), ".local", "bin", binaryName),
  ];
  for (const candidate of extraCandidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function resolveInstalledMcpPackagePath(dataDir: string, def: ImPluginDefinition): string | null {
  if (!def.npmInstallSpec) return null;
  const pkgPath = path.join(getMcpPluginPrefixDir(dataDir), "node_modules", ...def.npmInstallSpec.split("/"), "package.json");
  if (fs.existsSync(pkgPath)) {
    return path.dirname(pkgPath);
  }
  return null;
}

function getDefinitionOrThrow(id: string): ImPluginDefinition {
  const found = IM_PLUGIN_CATALOG.find((item) => item.id === id);
  if (!found) {
    throw new Error(`IM plugin not found: ${id}`);
  }
  return found;
}

function buildPluginStatus(
  dataDir: string,
  def: ImPluginDefinition,
  persisted: PersistedImPluginRecord | undefined,
): ImPluginStatus {
  let installed = Boolean(persisted?.installed);
  let binaryPath: string | null = persisted?.binaryPath ?? null;
  let connected = Boolean(persisted?.connected);
  let enabled = Boolean(persisted?.enabled);

  if (def.id === "imessage") {
    const dbPath = getMacMessagesDbPath();
    const exists = process.platform === "darwin" && fs.existsSync(dbPath);
    installed = exists;
    binaryPath = exists ? dbPath : null;
    if (exists && persisted?.enabled === undefined) {
      enabled = true;
    }
    if (exists && persisted?.connected === undefined) {
      try {
        fs.accessSync(dbPath, fs.constants.R_OK);
        connected = true;
      } catch {
        connected = false;
      }
    }
  } else if (def.binaryName) {
    const resolved = resolveBinaryAcrossCommonDirs(def.binaryName);
    if (resolved) {
      installed = true;
      binaryPath = resolved;
    } else if (!persisted?.installed) {
      installed = false;
      binaryPath = null;
    }
  } else if (def.transport === "mcp") {
    const localPkg = resolveInstalledMcpPackagePath(dataDir, def);
    if (localPkg) {
      installed = true;
      binaryPath = localPkg;
    }
  }

  return {
    id: def.id,
    name: def.name,
    subtitle: def.subtitle,
    transport: def.transport,
    packageName: def.packageName,
    installed,
    enabled,
    connected,
    installing: installingSet.has(def.id),
    binaryPath,
    domain: def.domain,
    accountLabel: persisted?.accountLabel ?? null,
    notes: def.notes,
    ...(def.installCommand ? { installCommand: def.installCommand } : {}),
    lastCheckedAt: persisted?.lastCheckedAt ?? Date.now(),
  };
}

export function listImPlugins(dataDir: string): ImPluginStatus[] {
  const persisted = loadPersistedImPlugins(dataDir);
  return IM_PLUGIN_CATALOG.map((def) => buildPluginStatus(dataDir, def, persisted.plugins[def.id]));
}

function runCommandWithOutput(
  command: string,
  args: string[],
  timeoutMs = 120_000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      PATH: resolveUserShellPath() || process.env.PATH || "",
    };
    const child = spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(" ")}`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 16_000) stdout = stdout.slice(-16_000);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

export async function installImPlugin(
  dataDir: string,
  id: ImPluginId,
): Promise<{ ok: boolean; plugin: ImPluginStatus; output?: string; error?: string }> {
  const def = getDefinitionOrThrow(id);
  const now = Date.now();

  if (def.id === "imessage") {
    const dbPath = getMacMessagesDbPath();
    const persisted = loadPersistedImPlugins(dataDir);
    if (process.platform !== "darwin") {
      const plugin = buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
      return { ok: false, plugin, error: "iMessage 本地数据库仅在 macOS 上可用" };
    }
    if (!fs.existsSync(dbPath)) {
      const plugin = buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
      return { ok: false, plugin, error: `未找到 macOS 信息数据库：${dbPath}` };
    }
    try {
      fs.accessSync(dbPath, fs.constants.R_OK);
      const sqliteBin = fs.existsSync("/usr/bin/sqlite3") ? "/usr/bin/sqlite3" : (resolveCliBinary("sqlite3") ?? "sqlite3");
      await execFileAsync(sqliteBin, ["-readonly", "-json", dbPath, "SELECT COUNT(*) AS total FROM message LIMIT 1;"], {
        timeout: 5_000,
      });
      persisted.plugins.imessage = {
        ...persisted.plugins.imessage,
        installed: true,
        enabled: true,
        connected: true,
        binaryPath: dbPath,
        accountLabel: persisted.plugins.imessage?.accountLabel ?? "macOS 本机信息",
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);
      return {
        ok: true,
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.imessage),
        output: `已验证 ${dbPath} 只读访问权限`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      persisted.plugins.imessage = {
        ...persisted.plugins.imessage,
        installed: true,
        enabled: true,
        connected: false,
        binaryPath: dbPath,
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);
      return {
        ok: false,
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.imessage),
        error: `无法读取 ~/Library/Messages/chat.db，请在 macOS「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授权：${msg}`,
      };
    }
  }

  if (installingSet.has(def.id)) {
    const persisted = loadPersistedImPlugins(dataDir);
    return {
      ok: true,
      plugin: buildPluginStatus(dataDir, def, persisted.plugins[def.id]),
      output: `${def.name} 正在安装中`,
    };
  }

  installingSet.add(def.id);
  try {
    let result: { code: number | null; stdout: string; stderr: string };
    let resolvedPath: string | null = null;

    if (def.id === "feishu" || def.id === "lark") {
      const npmBin = resolveCliBinary("npm") ?? "npm";
      result = await runCommandWithOutput(npmBin, ["install", "-g", "@larksuite/cli"], 180_000);
      resolvedPath = resolveBinaryAcrossCommonDirs("lark-cli");
    } else if (def.id === "wechat") {
      const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
      const shellArgs =
        process.platform === "win32"
          ? ["/c", "go install github.com/sjzar/chatlog@latest"]
          : ["-c", "brew install chatlog || go install github.com/sjzar/chatlog@latest"];
      result = await runCommandWithOutput(shell, shellArgs, 180_000);
      resolvedPath = resolveBinaryAcrossCommonDirs("chatlog");
    } else {
      // On-demand MCP server package install in isolated dataDir prefix
      const prefixDir = getMcpPluginPrefixDir(dataDir);
      fs.mkdirSync(prefixDir, { recursive: true });
      const npmBin = resolveCliBinary("npm") ?? "npm";
      const pkgSpec = def.npmInstallSpec ?? def.packageName;
      result = await runCommandWithOutput(
        npmBin,
        ["install", "--prefix", prefixDir, "--no-audit", "--no-fund", pkgSpec],
        180_000,
      );
      resolvedPath = resolveInstalledMcpPackagePath(dataDir, def);
    }

    const ok = result.code === 0 || Boolean(resolvedPath);
    const persisted = loadPersistedImPlugins(dataDir);
    const prev = persisted.plugins[def.id] ?? {};
    persisted.plugins[def.id] = {
      ...prev,
      installed: ok ? true : Boolean(prev.installed),
      enabled: ok ? true : Boolean(prev.enabled),
      binaryPath: resolvedPath ?? prev.binaryPath ?? null,
      lastCheckedAt: Date.now(),
    };

    // Since Feishu and Lark share the @larksuite/cli binary, reflect installed binary on both without cross-linking auth/domain
    if (ok && (def.id === "feishu" || def.id === "lark") && resolvedPath) {
      const sibling: ImPluginId = def.id === "feishu" ? "lark" : "feishu";
      const siblingPrev = persisted.plugins[sibling] ?? {};
      persisted.plugins[sibling] = {
        ...siblingPrev,
        installed: true,
        binaryPath: resolvedPath,
        lastCheckedAt: Date.now(),
      };
    }

    savePersistedImPlugins(dataDir, persisted);
    const combinedOutput = [result.stdout, result.stderr].filter(Boolean).join("\n").slice(0, 2000);
    const plugin = buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
    if (!ok) {
      return {
        ok: false,
        plugin,
        output: combinedOutput,
        error: result.stderr || `安装 ${def.name} 失败 (exit ${result.code ?? "unknown"})`,
      };
    }
    return {
      ok: true,
      plugin,
      output: combinedOutput || `${def.name} 安装完成`,
    };
  } catch (err) {
    const persisted = loadPersistedImPlugins(dataDir);
    return {
      ok: false,
      plugin: buildPluginStatus(dataDir, def, persisted.plugins[def.id]),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    installingSet.delete(def.id);
  }
}

export function toggleImPlugin(dataDir: string, id: ImPluginId, enabled: boolean): ImPluginStatus {
  const def = getDefinitionOrThrow(id);
  const persisted = loadPersistedImPlugins(dataDir);
  const prev = persisted.plugins[def.id] ?? {};
  persisted.plugins[def.id] = {
    ...prev,
    enabled: Boolean(enabled),
    lastCheckedAt: Date.now(),
  };
  savePersistedImPlugins(dataDir, persisted);
  return buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
}

export function updateImPluginAuth(
  dataDir: string,
  id: ImPluginId,
  auth: { accountLabel?: string | null; connected?: boolean },
): ImPluginStatus {
  const def = getDefinitionOrThrow(id);
  const persisted = loadPersistedImPlugins(dataDir);
  const prev = persisted.plugins[def.id] ?? {};
  const nextLabel =
    auth.accountLabel === undefined
      ? prev.accountLabel ?? null
      : auth.accountLabel === null || String(auth.accountLabel).trim() === ""
        ? null
        : String(auth.accountLabel).trim();
  const nextConnected =
    typeof auth.connected === "boolean" ? auth.connected : Boolean(prev.connected);
  persisted.plugins[def.id] = {
    ...prev,
    accountLabel: nextLabel,
    connected: nextConnected,
    ...(nextConnected ? { enabled: true } : {}),
    lastCheckedAt: Date.now(),
  };
  savePersistedImPlugins(dataDir, persisted);
  return buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
}

function escapeSqlLiteral(raw: string): string {
  return raw.replace(/\0/g, "").replace(/'/g, "''");
}

function normalizeLimit(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 20;
  return Math.max(1, Math.min(100, Math.round(raw)));
}

async function queryMacOsIMessages(
  status: ImPluginStatus,
  query: string,
  limit: number,
): Promise<ImPluginMessagesResult> {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      pluginId: "imessage",
      transport: "local_db",
      installed: false,
      enabled: status.enabled,
      connected: false,
      messages: [],
      count: 0,
      error: "iMessage 本地数据库仅支持 macOS",
    };
  }
  const dbPath = getMacMessagesDbPath();
  if (!fs.existsSync(dbPath)) {
    return {
      ok: false,
      pluginId: "imessage",
      transport: "local_db",
      installed: false,
      enabled: status.enabled,
      connected: false,
      messages: [],
      count: 0,
      error: `未找到 macOS 信息数据库：${dbPath}`,
    };
  }

  const trimmedQuery = query.trim();
  const whereClause = trimmedQuery
    ? `WHERE m.text IS NOT NULL AND m.text != '' AND (m.text LIKE '%${escapeSqlLiteral(trimmedQuery)}%' OR COALESCE(h.id, '') LIKE '%${escapeSqlLiteral(trimmedQuery)}%' OR COALESCE(c.display_name, '') LIKE '%${escapeSqlLiteral(trimmedQuery)}%')`
    : `WHERE m.text IS NOT NULL AND m.text != ''`;

  const sql = `
    SELECT
      m.ROWID AS id,
      m.text AS text,
      m.is_from_me AS is_from_me,
      COALESCE(h.id, c.chat_identifier, 'unknown') AS sender,
      COALESCE(NULLIF(c.display_name, ''), c.chat_identifier, h.id, '') AS chat,
      datetime(
        CASE WHEN m.date > 1000000000000 THEN m.date / 1000000000 ELSE m.date END + strftime('%s', '2001-01-01'),
        'unixepoch',
        'localtime'
      ) AS timestamp
    FROM message m
    LEFT JOIN handle h ON m.handle_id = h.ROWID
    LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
    LEFT JOIN chat c ON c.ROWID = cmj.chat_id
    ${whereClause}
    ORDER BY m.date DESC
    LIMIT ${limit};
  `.trim();

  const sqliteBin = fs.existsSync("/usr/bin/sqlite3")
    ? "/usr/bin/sqlite3"
    : (resolveCliBinary("sqlite3") ?? "sqlite3");

  try {
    const { stdout } = await execFileAsync(sqliteBin, ["-readonly", "-json", dbPath, sql], {
      timeout: 8_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const rawText = stdout.trim();
    const rows = rawText ? (JSON.parse(rawText) as Array<Record<string, unknown>>) : [];
    const messages: ImPluginMessageItem[] = rows.map((row) => ({
      id: String(row.id ?? ""),
      sender: row.is_from_me === 1 ? "Me" : String(row.sender ?? "unknown"),
      chat: typeof row.chat === "string" && row.chat.trim() ? row.chat.trim() : null,
      text: String(row.text ?? ""),
      isFromMe: row.is_from_me === 1,
      timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
      source: "imessage",
    }));
    return {
      ok: true,
      pluginId: "imessage",
      transport: "local_db",
      installed: true,
      enabled: status.enabled,
      connected: true,
      messages,
      count: messages.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const permissionHint = /authorization denied|unable to open database|permission/i.test(msg)
      ? "请在 macOS「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授予 3pace / 终端 访问权限"
      : undefined;
    return {
      ok: false,
      pluginId: "imessage",
      transport: "local_db",
      installed: true,
      enabled: status.enabled,
      connected: false,
      messages: [],
      count: 0,
      error: msg,
      ...(permissionHint ? { hint: permissionHint } : {}),
    };
  }
}

async function queryLarkCliMessages(
  status: ImPluginStatus,
  domain: "feishu" | "lark",
  query: string,
  limit: number,
): Promise<ImPluginMessagesResult> {
  const binary = status.binaryPath || resolveBinaryAcrossCommonDirs("lark-cli");
  if (!binary) {
    return {
      ok: false,
      pluginId: status.id,
      transport: "cli",
      installed: false,
      enabled: status.enabled,
      connected: false,
      messages: [],
      count: 0,
      hint: `请先安装 ${status.name} 插件（${status.installCommand ?? "npm install -g @larksuite/cli"}），然后运行 lark-cli auth login --domain ${domain}`,
    };
  }

  const trimmedQuery = query.trim();
  const args = trimmedQuery
    ? ["im", "messages", "search", "--domain", domain, "--query", trimmedQuery, "--limit", String(limit), "--json"]
    : ["im", "messages", "list", "--domain", domain, "--limit", String(limit), "--json"];

  try {
    const { stdout } = await execFileAsync(binary, args, {
      timeout: 15_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, PATH: resolveUserShellPath() || process.env.PATH || "" },
    });
    const raw = stdout.trim();
    let messages: ImPluginMessageItem[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).items)
            ? ((parsed as Record<string, unknown>).items as unknown[])
            : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).messages)
              ? ((parsed as Record<string, unknown>).messages as unknown[])
              : [];
        messages = list.slice(0, limit).map((item, idx) => {
          const obj = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
          return {
            id: String(obj.message_id ?? obj.id ?? `${domain}_${idx}`),
            sender: String(obj.sender_name ?? obj.sender ?? obj.sender_id ?? "unknown"),
            chat: typeof obj.chat_name === "string" ? obj.chat_name : typeof obj.chat_id === "string" ? obj.chat_id : null,
            text: String(obj.text ?? obj.content ?? obj.body ?? ""),
            timestamp: typeof obj.create_time === "string" ? obj.create_time : typeof obj.timestamp === "string" ? obj.timestamp : null,
            source: status.id,
          };
        });
      } catch {
        messages = raw
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(0, limit)
          .map((line, idx) => ({
            id: `${domain}_${idx}`,
            sender: status.name,
            text: line,
            timestamp: null,
            source: status.id,
          }));
      }
    }
    return {
      ok: true,
      pluginId: status.id,
      transport: "cli",
      installed: true,
      enabled: status.enabled,
      connected: true,
      messages,
      count: messages.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      pluginId: status.id,
      transport: "cli",
      installed: true,
      enabled: status.enabled,
      connected: status.connected,
      messages: [],
      count: 0,
      error: msg,
      hint: `请确认已完成 ${status.name} 登录授权：lark-cli auth login --domain ${domain}`,
    };
  }
}

export async function queryImPluginMessages(
  dataDir: string,
  id: ImPluginId,
  opts?: { query?: string; limit?: number },
): Promise<ImPluginMessagesResult> {
  const def = getDefinitionOrThrow(id);
  const persisted = loadPersistedImPlugins(dataDir);
  const status = buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
  const query = typeof opts?.query === "string" ? opts.query : "";
  const limit = normalizeLimit(opts?.limit);

  if (def.id === "imessage") {
    return queryMacOsIMessages(status, query, limit);
  }

  if (def.id === "feishu" || def.id === "lark") {
    return queryLarkCliMessages(status, def.domain ?? def.id, query, limit);
  }

  if (def.id === "wechat") {
    if (!status.installed) {
      return {
        ok: false,
        pluginId: "wechat",
        transport: "local_db",
        installed: false,
        enabled: status.enabled,
        connected: false,
        messages: [],
        count: 0,
        hint: `请先安装 chatlog（${def.installCommand}）并启动本机只读 HTTP/MCP 服务以检索微信历史消息。`,
      };
    }
    return {
      ok: true,
      pluginId: "wechat",
      transport: "local_db",
      installed: true,
      enabled: status.enabled,
      connected: status.connected,
      messages: [],
      count: 0,
      hint: "chatlog 已安装。请运行 `chatlog server` 解密本机微信数据库后通过 MCP / HTTP 检索历史消息与文件。",
    };
  }

  // MCP-based plugins: whatsapp, telegram, slack, discord
  if (!status.installed) {
    return {
      ok: false,
      pluginId: def.id,
      transport: "mcp",
      installed: false,
      enabled: status.enabled,
      connected: false,
      messages: [],
      count: 0,
      hint: `${def.name} 插件尚未安装，请先点击安装（${def.installCommand}）。`,
    };
  }

  return {
    ok: true,
    pluginId: def.id,
    transport: "mcp",
    installed: true,
    enabled: status.enabled,
    connected: status.connected,
    messages: [],
    count: 0,
    hint: status.connected
      ? `${def.name} MCP 插件已连接（${status.accountLabel || def.packageName}），Agent 可通过 MCP 工具实时查询消息。`
      : `${def.name} MCP 插件已安装，请完成账号配对/凭据配置后开启连接（${def.installCommand}）。`,
  };
}
