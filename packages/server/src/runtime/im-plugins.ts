import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ImPluginId, ImPluginSetupGuide, ImPluginStatus } from "@3pace/shared";
import { ensureOpenCodeHarnessOnDemand, resolveCliBinary, resolveUserShellPath } from "../ai/engines.ts";

const execFileAsync = promisify(execFile);

export const IM_PLUGIN_IDS: readonly ImPluginId[] = [
  "imessage",
  "feishu",
  "lark",
  "slack",
  "discord",
  "telegram",
  "whatsapp",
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
  setupGuide: ImPluginSetupGuide;
}

const IM_PLUGIN_CATALOG: readonly ImPluginDefinition[] = [
  {
    id: "imessage",
    name: "iMessage / 短信",
    subtitle: "macOS 原生 Messages 数据库只读检索",
    transport: "local_db",
    packageName: "macos-messages-db",
    domain: null,
    notes: "macOS 零安装即用，直接只读检索 ~/Library/Messages/chat.db（需授予完全磁盘访问权限）",
    setupGuide: {
      portalUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
      portalLabel: "打开 macOS 完全磁盘访问设置",
      steps: [
        "打开 macOS「系统设置 → 隐私与安全性 → 完全磁盘访问权限」",
        "勾选 3pace（或运行 3pace 的终端应用），重启应用使权限生效",
        "返回此处点击「连接」，自动只读验证 ~/Library/Messages/chat.db",
      ],
    },
  },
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
    setupGuide: {
      portalUrl: "https://open.feishu.cn/app",
      portalLabel: "飞书开放平台",
      steps: [
        "前往飞书开放平台（open.feishu.cn/app）创建企业自建应用",
        "在「凭证与基础信息」复制 App ID 与 App Secret，并在「权限管理」开通消息读取权限",
        "点击「安装」安装官方 @larksuite/cli，填入 App ID 与 App Secret 后点击「登录连接」完成浏览器 OAuth 授权",
      ],
    },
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
    setupGuide: {
      portalUrl: "https://open.larksuite.com/app",
      portalLabel: "Lark Open Platform",
      steps: [
        "前往 Lark 开放平台（open.larksuite.com/app）创建应用",
        "复制 App ID 与 App Secret，并开通 IM 消息读取相关权限",
        "点击「安装」后填入凭据并完成浏览器 OAuth 授权，与国内飞书配置完全隔离",
      ],
    },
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
    setupGuide: {
      portalUrl: "https://api.slack.com/apps",
      portalLabel: "Slack API Apps",
      steps: [
        "前往 api.slack.com/apps 创建 Slack App 并关联目标工作区",
        "在「OAuth & Permissions」添加 channels:history、groups:history、im:history 等只读权限",
        "安装到工作区后复制 xoxb- 或 xoxp- Token，粘贴到此处点击「登录连接」实时验证",
      ],
    },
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
    setupGuide: {
      portalUrl: "https://discord.com/developers/applications",
      portalLabel: "Discord Developer Portal",
      steps: [
        "前往 discord.com/developers/applications 创建 Application 并添加 Bot",
        "在 Bot 页面开启 Message Content Intent，并通过 OAuth2 链接将 Bot 邀请到目标服务器",
        "复制 Bot Token 粘贴到此处点击「登录连接」，自动调用 Discord API 验证身份",
      ],
    },
  },
  {
    id: "telegram",
    name: "Telegram",
    subtitle: "Bot API 即时连接 · 免验证码读取群聊与私聊消息",
    transport: "mcp",
    packageName: "telegram-bot-api",
    domain: null,
    notes: "原生支持 Telegram Bot API（@BotFather），免 OTP 实时校验 Token 并缓存读取群聊/私聊消息",
    setupGuide: {
      portalUrl: "https://t.me/BotFather",
      portalLabel: "打开 @BotFather",
      steps: [
        "在 Telegram 中打开 @BotFather（t.me/BotFather），发送 /newbot 创建机器人并复制 Bot Token",
        "如需读取群消息，将机器人拉入目标群并在 @BotFather 中执行 /setprivacy 选择 Disable",
        "粘贴 Bot Token 点击「登录连接」即时通过 Telegram 官方 getMe 接口校验并启用消息读取（个人号 MTProto API 凭据可另行在 my.telegram.org 申请）",
      ],
    },
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    subtitle: "本地桌面端 / 开源桥接配对",
    transport: "mcp",
    packageName: "whatsapp-bridge",
    domain: null,
    notes: "需在本地运行 WhatsApp Desktop 或开源 WhatsApp 桥接服务完成手机扫码配对（不提供虚假 npm 安装包）",
    setupGuide: {
      portalUrl: "https://www.whatsapp.com/download",
      portalLabel: "WhatsApp 桌面端",
      steps: [
        "WhatsApp 官方未提供开放读取个人消息的 Bot API，需在本地运行 WhatsApp Desktop 或开源 WhatsApp 桥接（如 Go/Python whatsapp-mcp 桥接）",
        "在本地桥接中完成手机端扫码配对，生成本地 SQLite 会话库（~/.whatsapp-mcp/store/messages.db）",
        "完成扫码配对后返回此处点击「连接」，3pace 将自动检测本地已配对数据库",
      ],
    },
  },
] as const;

interface PersistedImPluginRecord {
  installed?: boolean;
  enabled?: boolean;
  connected?: boolean;
  accountLabel?: string | null;
  credential?: string | null;
  binaryPath?: string | null;
  lastCheckedAt?: number;
}

export interface ImPluginLoginPayload {
  appId?: string;
  appSecret?: string;
  token?: string;
  botToken?: string;
  apiId?: string;
  apiHash?: string;
  phone?: string;
  accountLabel?: string;
  credential?: string;
}

export interface ImPluginLoginResult {
  ok: boolean;
  needsConfig?: boolean;
  loginUrl?: string;
  message: string;
  plugin: ImPluginStatus;
  error?: string;
}

interface ImPluginSecretEntry {
  appId?: string;
  appSecret?: string;
  token?: string;
  botToken?: string;
  apiId?: string;
  apiHash?: string;
  phone?: string;
  team?: string;
  user?: string;
  username?: string;
  userId?: string;
  deviceLabel?: string;
  pairedAt?: number;
  updatedAt?: number;
}

interface PersistedImPluginSecretsFile {
  secrets: Partial<Record<ImPluginId, ImPluginSecretEntry>>;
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
let bundledToolingScheduled = false;
let bundledToolingInFlight: Promise<void> | null = null;

export function ensureBundledToolingBackground(dataDir: string): void {
  if (
    process.env.VITEST ||
    process.env.NODE_ENV === "test" ||
    process.env.THREE_PACE_TEST_MODE === "1"
  ) {
    return;
  }
  if (bundledToolingScheduled || bundledToolingInFlight) {
    return;
  }
  bundledToolingScheduled = true;

  const timer = setTimeout(() => {
    if (bundledToolingInFlight) return;
    bundledToolingInFlight = (async () => {
      try {
        if (!resolveBinaryAcrossCommonDirs("lark-cli")) {
          await installImPlugin(dataDir, "feishu").catch(() => {});
        }
      } catch {
        // best-effort background pre-install
      }
      try {
        if (!resolveBinaryAcrossCommonDirs("opencode")) {
          await ensureOpenCodeHarnessOnDemand().catch(() => {});
        }
      } catch {
        // best-effort background pre-install
      }
    })().finally(() => {
      bundledToolingInFlight = null;
    });
  }, 8_000);
  timer.unref?.();
}

function getImPluginsFilePath(dataDir: string): string {
  return path.join(dataDir, "im-plugins.json");
}

function getImPluginsSecretsFilePath(dataDir: string): string {
  return path.join(dataDir, "im-plugins-secrets.json");
}

function loadImPluginSecrets(dataDir: string): PersistedImPluginSecretsFile {
  const filePath = getImPluginsSecretsFilePath(dataDir);
  if (!fs.existsSync(filePath)) return { secrets: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedImPluginSecretsFile>;
    return {
      secrets: raw.secrets && typeof raw.secrets === "object" ? raw.secrets : {},
    };
  } catch {
    return { secrets: {} };
  }
}

function saveImPluginSecrets(dataDir: string, payload: PersistedImPluginSecretsFile): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getImPluginsSecretsFilePath(dataDir);
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod
  }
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
  let notes = def.notes;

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
  } else if (def.id === "telegram") {
    // Built-in Telegram Bot API support (no external npm package required)
    installed = true;
    binaryPath = "telegram-bot-api";
    const secretsFile = loadImPluginSecrets(dataDir);
    const botToken =
      secretsFile.secrets.telegram?.botToken?.trim() ||
      secretsFile.secrets.telegram?.token?.trim() ||
      "";
    if (!botToken) {
      connected = false;
      notes =
        "当前未配置 @BotFather Bot Token，无法读取消息；可粘贴 Bot Token 连接，或直接在 3pace 后台浏览器登录 web.telegram.org 读取个人号消息。";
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
    notes,
    ...(def.installCommand ? { installCommand: def.installCommand } : {}),
    setupGuide: def.setupGuide,
    lastCheckedAt: persisted?.lastCheckedAt ?? Date.now(),
  };
}

export function listImPlugins(dataDir: string): ImPluginStatus[] {
  const persisted = loadPersistedImPlugins(dataDir);
  return IM_PLUGIN_CATALOG.map((def) => buildPluginStatus(dataDir, def, persisted.plugins[def.id]));
}

function sanitizeCliMessage(raw: string, fallback: string): string {
  const cleanedLines = raw
    // Strip ANSI escape codes
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^npm\s+(warn|notice)\b/i.test(line) &&
        !/^added\s+\d+\s+packages?/i.test(line) &&
        !/^up to date\b/i.test(line),
    );
  const firstMeaningful = cleanedLines[0];
  if (!firstMeaningful) return fallback;
  return firstMeaningful.length > 160 ? `${firstMeaningful.slice(0, 160)}…` : firstMeaningful;
}

const LARK_OAUTH_HOSTS = new Set([
  "open.feishu.cn",
  "open.larksuite.com",
  "accounts.feishu.cn",
  "passport.feishu.cn",
  "login.larksuite.com",
  "accounts.larksuite.com",
  "passport.larksuite.com",
]);

function isLarkOAuthAuthorizeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    const fullLower = `${parsed.pathname}${parsed.search}`.toLowerCase();
    // Never treat documentation, package registry, or issue links as OAuth login URLs
    if (
      host === "github.com" ||
      host.endsWith(".github.com") ||
      host === "npmjs.com" ||
      host.endsWith(".npmjs.com") ||
      host === "nodejs.org" ||
      fullLower.includes("/document/") ||
      fullLower.includes("/docs/") ||
      fullLower.includes("/issues/")
    ) {
      return false;
    }
    if (LARK_OAUTH_HOSTS.has(host)) return true;
    return fullLower.includes("/oauth") || fullLower.includes("authorize");
  } catch {
    return false;
  }
}

function extractFirstHttpUrl(raw: string): string | undefined {
  const stripped = raw.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");
  const matches = stripped.matchAll(/https?:\/\/[^\s"'<>)\]]+/gi);
  for (const m of matches) {
    const candidate = m[0].replace(/[.,;!?]+$/, "");
    if (isLarkOAuthAuthorizeUrl(candidate)) {
      return candidate;
    }
  }
  return undefined;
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
        accountLabel: persisted.plugins.imessage?.accountLabel ?? "本机 iMessage",
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);
      return {
        ok: true,
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.imessage),
        output: "已验证本机信息数据库权限，iMessage 已就绪",
      };
    } catch {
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
        error: "无法读取 ~/Library/Messages/chat.db，请在 macOS「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授权后重试",
      };
    }
  }

  if (def.id === "telegram") {
    const persisted = loadPersistedImPlugins(dataDir);
    persisted.plugins.telegram = {
      ...persisted.plugins.telegram,
      installed: true,
      enabled: true,
      binaryPath: "telegram-bot-api",
      lastCheckedAt: now,
    };
    savePersistedImPlugins(dataDir, persisted);
    return {
      ok: true,
      plugin: buildPluginStatus(dataDir, def, persisted.plugins.telegram),
      output: "Telegram Bot API 已内置就绪，请填入 @BotFather 获取的 Bot Token 完成连接",
    };
  }

  if (def.id === "whatsapp") {
    const persisted = loadPersistedImPlugins(dataDir);
    return {
      ok: false,
      plugin: buildPluginStatus(dataDir, def, persisted.plugins.whatsapp),
      error: "WhatsApp 暂不支持自动安装，需在本地运行 WhatsApp Desktop 或开源 WhatsApp 桥接服务完成手机扫码配对（请参考配置指引）",
    };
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
    const plugin = buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
    if (!ok) {
      const cleanErr = sanitizeCliMessage(
        result.stderr || result.stdout,
        `安装 ${def.name} 失败，请检查网络环境后重试`,
      );
      return {
        ok: false,
        plugin,
        output: cleanErr,
        error: cleanErr,
      };
    }
    return {
      ok: true,
      plugin,
      output: "安装完成，点击「登录连接」即可使用",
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

function clearImPluginSecrets(dataDir: string, id: ImPluginId): void {
  const secretsFile = loadImPluginSecrets(dataDir);
  if (secretsFile.secrets[id] !== undefined) {
    delete secretsFile.secrets[id];
    saveImPluginSecrets(dataDir, secretsFile);
  }
}

async function logoutLarkCliBestEffort(binary: string | null, domain: "feishu" | "lark"): Promise<void> {
  if (!binary || process.env.THREE_PACE_TEST_MODE === "1") return;
  try {
    await execFileAsync(binary, ["auth", "logout", "--profile", domain], {
      timeout: 5_000,
      encoding: "utf8",
      env: { ...process.env, PATH: resolveUserShellPath() || process.env.PATH || "" },
    });
  } catch {
    // Best-effort logout
  }
}

export async function disconnectImPlugin(dataDir: string, id: ImPluginId): Promise<ImPluginStatus> {
  const def = getDefinitionOrThrow(id);
  const persisted = loadPersistedImPlugins(dataDir);
  const prev = persisted.plugins[def.id] ?? {};

  if (def.id === "feishu" || def.id === "lark") {
    const domain: "feishu" | "lark" = def.domain ?? def.id;
    const binary = prev.binaryPath || resolveBinaryAcrossCommonDirs("lark-cli");
    await logoutLarkCliBestEffort(binary, domain);
  }

  clearImPluginSecrets(dataDir, def.id);

  persisted.plugins[def.id] = {
    ...prev,
    connected: false,
    accountLabel: null,
    credential: null,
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

  if (auth.connected === false) {
    clearImPluginSecrets(dataDir, def.id);
    if (def.id === "feishu" || def.id === "lark") {
      const domain: "feishu" | "lark" = def.domain ?? def.id;
      const binary = prev.binaryPath || resolveBinaryAcrossCommonDirs("lark-cli");
      void logoutLarkCliBestEffort(binary, domain);
    }
  }

  persisted.plugins[def.id] = {
    ...prev,
    accountLabel: auth.connected === false ? null : nextLabel,
    connected: nextConnected,
    ...(auth.connected === false ? { credential: null } : {}),
    ...(nextConnected ? { enabled: true } : {}),
    lastCheckedAt: Date.now(),
  };
  savePersistedImPlugins(dataDir, persisted);
  return buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
}

function extractLoginUrlFromOutput(raw: string): string | undefined {
  const stripped = raw.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");
  try {
    const jsonMatch = stripped.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      const candidates = [
        parsed.verification_uri_complete,
        parsed.verification_uri,
        parsed.login_url,
        parsed.loginUrl,
        parsed.url,
        (parsed.data as Record<string, unknown> | undefined)?.verification_uri_complete,
        (parsed.data as Record<string, unknown> | undefined)?.verification_uri,
      ];
      for (const c of candidates) {
        if (typeof c === "string" && isLarkOAuthAuthorizeUrl(c.trim())) {
          return c.trim();
        }
      }
    }
  } catch {
    // fall back to regex extraction
  }
  return extractFirstHttpUrl(stripped);
}

async function isLarkCliConfigured(
  binary: string,
  domain: "feishu" | "lark",
  extraEnv?: Record<string, string>,
): Promise<boolean> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, ["config", "show", "--profile", domain], {
      timeout: 5_000,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: resolveUserShellPath() || process.env.PATH || "",
        ...extraEnv,
      },
    });
    const combined = `${stdout}\n${stderr}`.trim();
    if (!combined) return false;
    if (/not_configured|not configured|profile.*not found/i.test(combined)) return false;
    try {
      const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
      if (parsed.ok === false) return false;
      if (parsed.ok === true) return true;
      if (typeof parsed.app_id === "string" && parsed.app_id.trim()) return true;
      if (typeof parsed.appId === "string" && parsed.appId.trim()) return true;
    } catch {
      // non-JSON output
    }
    return /cli_[a-zA-Z0-9]+|app[_-]?id/i.test(combined);
  } catch {
    return false;
  }
}

async function configureLarkCliApp(
  binary: string,
  domain: "feishu" | "lark",
  appId: string,
  appSecret: string,
): Promise<void> {
  const env = {
    ...process.env,
    PATH: resolveUserShellPath() || process.env.PATH || "",
    LARK_APP_ID: appId,
    LARK_APP_SECRET: appSecret,
  };

  const runInitWithArgs = (args: string[]): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const child = spawn(binary, args, { env, stdio: ["pipe", "pipe", "pipe"] });
      const timer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        resolve(false);
      }, 10_000);
      timer.unref?.();
      child.on("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
      try {
        child.stdin.write(`${appSecret}\n`);
        child.stdin.end();
      } catch {
        // ignore
      }
    });

  // Primary: isolated --profile <domain> so Feishu & Lark never overwrite each other
  const initOk = await runInitWithArgs([
    "config",
    "init",
    "--profile",
    domain,
    "--app-id",
    appId,
    "--app-secret-stdin",
    "--brand",
    domain,
    "--name",
    domain,
    "--force-init",
  ]);
  if (initOk) return;

  // Fallback 1: without --profile flag (in case an older lark-cli rejects --profile on init)
  const legacyInitOk = await runInitWithArgs([
    "config",
    "init",
    "--app-id",
    appId,
    "--app-secret-stdin",
    "--brand",
    domain,
    "--name",
    domain,
    "--force-init",
  ]);
  if (legacyInitOk) return;

  // Fallback 2: older lark-cli versions supporting `lark-cli config set`
  try {
    await execFileAsync(binary, ["config", "set", "--profile", domain, "--domain", domain], {
      timeout: 8_000,
      env,
    });
  } catch {
    // Non-fatal: LARK_APP_ID & LARK_APP_SECRET are still passed in env to auth login
  }
}

function launchLarkCliAuthLogin(
  dataDir: string,
  def: ImPluginDefinition,
  binary: string,
  domain: "feishu" | "lark",
  options?: {
    accountLabelOverride?: string;
    appId?: string;
    appSecret?: string;
    argsOverride?: string[];
  },
): Promise<{ ok: boolean; needsConfig?: boolean; loginUrl?: string; message: string; error?: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: resolveUserShellPath() || process.env.PATH || "",
      ...(options?.appId ? { LARK_APP_ID: options.appId } : {}),
      ...(options?.appSecret ? { LARK_APP_SECRET: options.appSecret } : {}),
    };
    let settled = false;
    let combined = "";
    let detectedUrl: string | undefined;

    const markConnected = () => {
      const persisted = loadPersistedImPlugins(dataDir);
      const prev = persisted.plugins[def.id] ?? {};
      persisted.plugins[def.id] = {
        ...prev,
        installed: true,
        enabled: true,
        connected: true,
        binaryPath: binary,
        accountLabel:
          options?.accountLabelOverride ||
          prev.accountLabel ||
          (domain === "feishu" ? "飞书已授权账号" : "Lark Authorized"),
        lastCheckedAt: Date.now(),
      };
      savePersistedImPlugins(dataDir, persisted);
    };

    const spawnArgs = options?.argsOverride ?? ["auth", "login", "--profile", domain, "--domain", "im"];
    const child = spawn(binary, spawnArgs, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const finish = (outcome: {
      ok: boolean;
      needsConfig?: boolean;
      loginUrl?: string;
      message: string;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(initialTimer);
      resolve(outcome);
    };

    // Safety cap for background OAuth listener so orphaned auth processes don't linger forever
    const hardTimeout = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }, 120_000);
    hardTimeout.unref?.();

    const inspectChunk = (chunk: Buffer) => {
      combined += chunk.toString("utf8");
      if (combined.length > 8_000) combined = combined.slice(-8_000);
      if (!detectedUrl) {
        const foundUrl = extractLoginUrlFromOutput(combined);
        if (foundUrl) {
          detectedUrl = foundUrl;
          finish({
            ok: true,
            loginUrl: foundUrl,
            message: `已生成 ${def.name} 授权登录链接，请在浏览器中完成确认。`,
          });
        }
      }
    };

    child.stdout.on("data", inspectChunk);
    child.stderr.on("data", inspectChunk);

    child.on("error", (err) => {
      clearTimeout(hardTimeout);
      const cleanErr = sanitizeCliMessage(err.message, `无法启动 ${def.name} 登录程序`);
      finish({
        ok: false,
        message: cleanErr,
        error: cleanErr,
      });
    });

    child.on("close", (code) => {
      clearTimeout(hardTimeout);
      if (code === 0) {
        markConnected();
        finish({
          ok: true,
          ...(detectedUrl ? { loginUrl: detectedUrl } : {}),
          message: `${def.name} 登录授权成功，已自动连接。`,
        });
        return;
      }

      // Fallback if an older lark-cli rejects --profile
      if (
        !options?.argsOverride &&
        /unknown (flag|option).*profile|unexpected.*--profile/i.test(combined)
      ) {
        clearTimeout(initialTimer);
        if (!settled) {
          settled = true;
          void launchLarkCliAuthLogin(dataDir, def, binary, domain, {
            ...options,
            argsOverride: ["auth", "login", "--domain", "im"],
          }).then(resolve);
        }
        return;
      }

      if (/not_configured|not configured|app.?id|app.?secret/i.test(combined)) {
        finish({
          ok: false,
          needsConfig: true,
          message: "请先填入飞书/Lark 开放平台应用的 App ID 与 App Secret",
          error: "lark_cli_not_configured",
        });
        return;
      }

      const cleanErr = sanitizeCliMessage(
        combined,
        `登录授权未完成，请重试或在终端执行 lark-cli auth login --profile ${domain} --domain im`,
      );
      finish({
        ok: false,
        ...(detectedUrl ? { loginUrl: detectedUrl } : {}),
        message: cleanErr,
        error: cleanErr,
      });
    });

    // If CLI stays open waiting for browser callback (having opened browser itself), return guided prompt
    const initialTimer = setTimeout(() => {
      child.unref();
      finish({
        ok: true,
        ...(detectedUrl ? { loginUrl: detectedUrl } : {}),
        message: detectedUrl
          ? `已生成 ${def.name} 授权链接，请在浏览器中完成确认。`
          : `已启动 ${def.name} 浏览器授权流程，完成确认后将自动连接。`,
      });
    }, 5_000);
    initialTimer.unref?.();
  });
}

export async function startImPluginLogin(
  dataDir: string,
  id: ImPluginId,
  payload?: ImPluginLoginPayload,
): Promise<ImPluginLoginResult> {
  const def = getDefinitionOrThrow(id);
  const now = Date.now();
  const labelInput = typeof payload?.accountLabel === "string" ? payload.accountLabel.trim() : "";

  if (def.id === "imessage") {
    const persisted = loadPersistedImPlugins(dataDir);
    if (process.platform !== "darwin") {
      return {
        ok: false,
        message: "iMessage 本地连接仅支持 macOS 设备。",
        error: "仅支持 macOS",
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.imessage),
      };
    }
    const dbPath = getMacMessagesDbPath();
    if (!fs.existsSync(dbPath)) {
      return {
        ok: false,
        message: "未找到本机信息数据库（~/Library/Messages/chat.db）。",
        error: "未找到信息数据库",
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.imessage),
      };
    }
    try {
      fs.accessSync(dbPath, fs.constants.R_OK);
      const sqliteBin = fs.existsSync("/usr/bin/sqlite3")
        ? "/usr/bin/sqlite3"
        : (resolveCliBinary("sqlite3") ?? "sqlite3");
      await execFileAsync(sqliteBin, ["-readonly", "-json", dbPath, "SELECT COUNT(*) AS total FROM message LIMIT 1;"], {
        timeout: 5_000,
      });
      persisted.plugins.imessage = {
        ...persisted.plugins.imessage,
        installed: true,
        enabled: true,
        connected: true,
        binaryPath: dbPath,
        accountLabel: labelInput || "本机 iMessage",
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);
      return {
        ok: true,
        message: "已通过 sqlite3 只读探针验证本机信息数据库可读，本机 iMessage 连接成功。",
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.imessage),
      };
    } catch {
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
        message: "缺少信息数据库读取权限，请在 macOS「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授权后重试。",
        error: "缺少完全磁盘访问权限",
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.imessage),
      };
    }
  }

  if (def.id === "feishu" || def.id === "lark") {
    const domain: "feishu" | "lark" = def.domain ?? def.id;
    const persisted = loadPersistedImPlugins(dataDir);
    const currentStatus = buildPluginStatus(dataDir, def, persisted.plugins[def.id]);
    const secretsFile = loadImPluginSecrets(dataDir);
    const savedSecret = secretsFile.secrets[def.id];

    const appIdInput = typeof payload?.appId === "string" ? payload.appId.trim() : "";
    const appSecretInput = typeof payload?.appSecret === "string" ? payload.appSecret.trim() : "";
    const effectiveAppId = appIdInput || savedSecret?.appId?.trim() || "";
    const effectiveAppSecret = appSecretInput || savedSecret?.appSecret?.trim() || "";

    if (appIdInput || appSecretInput) {
      if (!effectiveAppId || !effectiveAppSecret) {
        return {
          ok: false,
          needsConfig: true,
          message: "请先填入飞书/Lark 开放平台应用的 App ID 与 App Secret",
          error: "missing_lark_app_credentials",
          plugin: currentStatus,
        };
      }
      secretsFile.secrets[def.id] = {
        ...savedSecret,
        appId: effectiveAppId,
        appSecret: effectiveAppSecret,
        updatedAt: now,
      };
      saveImPluginSecrets(dataDir, secretsFile);
    }

    if (process.env.THREE_PACE_TEST_MODE === "1") {
      if (!effectiveAppId || !effectiveAppSecret) {
        return {
          ok: false,
          needsConfig: true,
          message: "请先填入飞书/Lark 开放平台应用的 App ID 与 App Secret",
          error: "lark_cli_not_configured",
          plugin: currentStatus,
        };
      }
      const prev = persisted.plugins[def.id] ?? {};
      persisted.plugins[def.id] = {
        ...prev,
        installed: true,
        enabled: true,
        connected: true,
        accountLabel: labelInput || prev.accountLabel || (domain === "feishu" ? "飞书已授权账号" : "Lark Authorized"),
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);
      return {
        ok: true,
        message: `${def.name} 登录连接成功。`,
        plugin: buildPluginStatus(dataDir, def, persisted.plugins[def.id]),
      };
    }

    const binary = currentStatus.binaryPath || resolveBinaryAcrossCommonDirs("lark-cli");
    if (!binary) {
      return {
        ok: false,
        message: `请先点击「安装」完成 ${def.name} 插件安装，再进行登录连接。`,
        error: "尚未安装 lark-cli",
        plugin: currentStatus,
      };
    }

    if (effectiveAppId && effectiveAppSecret) {
      await configureLarkCliApp(binary, domain, effectiveAppId, effectiveAppSecret);
    } else {
      const configured = await isLarkCliConfigured(binary, domain);
      if (!configured) {
        return {
          ok: false,
          needsConfig: true,
          message: "请先填入飞书/Lark 开放平台应用的 App ID 与 App Secret",
          error: "lark_cli_not_configured",
          plugin: currentStatus,
        };
      }
    }

    const authOutcome = await launchLarkCliAuthLogin(dataDir, def, binary, domain, {
      accountLabelOverride: labelInput || undefined,
      appId: effectiveAppId || undefined,
      appSecret: effectiveAppSecret || undefined,
    });
    const refreshed = loadPersistedImPlugins(dataDir);
    return {
      ok: authOutcome.ok,
      ...(authOutcome.needsConfig ? { needsConfig: true } : {}),
      ...(authOutcome.loginUrl ? { loginUrl: authOutcome.loginUrl } : {}),
      message: authOutcome.message,
      ...(authOutcome.error ? { error: authOutcome.error } : {}),
      plugin: buildPluginStatus(dataDir, def, refreshed.plugins[def.id]),
    };
  }

  if (def.id === "slack") {
    const persisted = loadPersistedImPlugins(dataDir);
    const prev = persisted.plugins.slack ?? {};
    const token = (
      typeof payload?.token === "string"
        ? payload.token
        : typeof payload?.credential === "string"
          ? payload.credential
          : ""
    ).trim();

    if (!token || (!token.startsWith("xoxp-") && !token.startsWith("xoxb-"))) {
      return {
        ok: false,
        needsConfig: true,
        message: "请填入有效的 Slack Token（需以 xoxp- 或 xoxb- 开头）。",
        error: "invalid_slack_token",
        plugin: buildPluginStatus(dataDir, def, prev),
      };
    }

    try {
      const res = await fetch("https://slack.com/api/auth.test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        team?: string;
        user?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        const slackErr = data.error || `HTTP ${res.status}`;
        return {
          ok: false,
          message: `Slack 验证失败：${slackErr}`,
          error: slackErr,
          plugin: buildPluginStatus(dataDir, def, prev),
        };
      }

      const team = typeof data.team === "string" ? data.team.trim() : "";
      const user = typeof data.user === "string" ? data.user.trim() : "";
      const computedLabel =
        labelInput ||
        (team && user ? `${team} · ${user}` : team || user || "Slack 工作区");

      const secretsFile = loadImPluginSecrets(dataDir);
      secretsFile.secrets.slack = {
        token,
        team: team || undefined,
        user: user || undefined,
        updatedAt: now,
      };
      saveImPluginSecrets(dataDir, secretsFile);

      persisted.plugins.slack = {
        ...prev,
        enabled: true,
        connected: true,
        accountLabel: computedLabel,
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);

      return {
        ok: true,
        message: `Slack Token 验证成功，已连接 ${computedLabel}。`,
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.slack),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: `无法连接 Slack API：${errMsg}`,
        error: errMsg,
        plugin: buildPluginStatus(dataDir, def, prev),
      };
    }
  }

  if (def.id === "discord") {
    const persisted = loadPersistedImPlugins(dataDir);
    const prev = persisted.plugins.discord ?? {};
    const token = (
      typeof payload?.token === "string"
        ? payload.token
        : typeof payload?.credential === "string"
          ? payload.credential
          : ""
    ).trim();

    if (!token) {
      return {
        ok: false,
        needsConfig: true,
        message: "请填入 Discord Bot Token。",
        error: "missing_discord_token",
        plugin: buildPluginStatus(dataDir, def, prev),
      };
    }

    try {
      const res = await fetch("https://discord.com/api/v10/users/@me", {
        method: "GET",
        headers: {
          Authorization: `Bot ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        username?: string;
        global_name?: string | null;
        message?: string;
      };
      if (res.status !== 200) {
        const discordErr =
          typeof data.message === "string" && data.message.trim()
            ? data.message.trim()
            : res.status === 401
              ? "Unauthorized（Bot Token 无效）"
              : `HTTP ${res.status}`;
        return {
          ok: false,
          message: `Discord Bot 验证失败：${discordErr}`,
          error: discordErr,
          plugin: buildPluginStatus(dataDir, def, prev),
        };
      }

      const username =
        (typeof data.username === "string" && data.username.trim()) ||
        (typeof data.global_name === "string" && data.global_name.trim()) ||
        "Discord Bot";
      const computedLabel = labelInput || username;

      const secretsFile = loadImPluginSecrets(dataDir);
      secretsFile.secrets.discord = {
        token,
        username,
        userId: typeof data.id === "string" ? data.id : undefined,
        updatedAt: now,
      };
      saveImPluginSecrets(dataDir, secretsFile);

      persisted.plugins.discord = {
        ...prev,
        enabled: true,
        connected: true,
        accountLabel: computedLabel,
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);

      return {
        ok: true,
        message: `Discord Bot 验证成功，已连接 ${computedLabel}。`,
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.discord),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: `无法连接 Discord API：${errMsg}`,
        error: errMsg,
        plugin: buildPluginStatus(dataDir, def, prev),
      };
    }
  }

  if (def.id === "telegram") {
    const persisted = loadPersistedImPlugins(dataDir);
    const prev = persisted.plugins.telegram ?? {};
    const botToken = (
      typeof payload?.botToken === "string"
        ? payload.botToken
        : typeof payload?.token === "string"
          ? payload.token
          : typeof payload?.credential === "string"
            ? payload.credential
            : ""
    ).trim();

    if (!botToken) {
      const hasLegacyFields = Boolean(
        (typeof payload?.apiId === "string" && payload.apiId.trim()) ||
          (typeof payload?.apiHash === "string" && payload.apiHash.trim()) ||
          (typeof payload?.phone === "string" && payload.phone.trim()),
      );
      return {
        ok: false,
        needsConfig: true,
        message: hasLegacyFields
          ? "Telegram 个人号 MTProto 无法免验证码直连。请改用 @BotFather 获取 Bot Token（打开 t.me/BotFather 发送 /newbot），填入即可免 OTP 即时验证并读取消息。"
          : "请填入从 Telegram @BotFather 获取的 Bot Token（格式如 123456:ABC-DEF...），无需验证码即可即时连接。",
        error: "请提供有效的 Telegram Bot Token",
        plugin: buildPluginStatus(dataDir, def, prev),
      };
    }

    const telegramApiBase = (
      process.env.THREE_PACE_TELEGRAM_API_BASE?.trim() || "https://api.telegram.org"
    ).replace(/\/+$/, "");

    try {
      const res = await fetch(`${telegramApiBase}/bot${encodeURIComponent(botToken)}/getMe`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        result?: {
          id?: number | string;
          is_bot?: boolean;
          first_name?: string;
          username?: string;
        };
      };
      if (!res.ok || !data.ok || !data.result) {
        const tgErr =
          typeof data.description === "string" && data.description.trim()
            ? data.description.trim()
            : res.status === 401 || res.status === 404
              ? "Bot Token 无效或已被吊销"
              : `HTTP ${res.status}`;
        persisted.plugins.telegram = {
          ...prev,
          installed: true,
          connected: false,
          lastCheckedAt: now,
        };
        savePersistedImPlugins(dataDir, persisted);
        return {
          ok: false,
          needsConfig: true,
          message: `Telegram Bot Token 验证失败：${tgErr}`,
          error: tgErr,
          plugin: buildPluginStatus(dataDir, def, persisted.plugins.telegram),
        };
      }

      const username = typeof data.result.username === "string" ? data.result.username.trim() : "";
      const firstName = typeof data.result.first_name === "string" ? data.result.first_name.trim() : "";
      const userId = data.result.id !== undefined ? String(data.result.id) : undefined;
      const computedLabel =
        labelInput || (username ? `@${username}` : firstName || "Telegram Bot");

      const secretsFile = loadImPluginSecrets(dataDir);
      secretsFile.secrets.telegram = {
        botToken,
        token: botToken,
        username: username || undefined,
        userId,
        updatedAt: now,
      };
      saveImPluginSecrets(dataDir, secretsFile);

      persisted.plugins.telegram = {
        ...prev,
        installed: true,
        enabled: true,
        connected: true,
        binaryPath: "telegram-bot-api",
        accountLabel: computedLabel,
        lastCheckedAt: now,
      };
      savePersistedImPlugins(dataDir, persisted);

      return {
        ok: true,
        message: `Telegram Bot 验证成功，已连接 ${computedLabel}。`,
        plugin: buildPluginStatus(dataDir, def, persisted.plugins.telegram),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: `无法连接 Telegram Bot API：${errMsg}`,
        error: errMsg,
        plugin: buildPluginStatus(dataDir, def, prev),
      };
    }
  }

  // WhatsApp local pairing bridge — verify real local bridge & paired QR session exist; never fake connected=true
  const persisted = loadPersistedImPlugins(dataDir);
  const prev = persisted.plugins.whatsapp ?? {};
  const sessionCandidates = [
    path.join(dataDir, "whatsapp-session", "whatsapp.db"),
    path.join(dataDir, "whatsapp-session", "messages.db"),
    path.join(os.homedir(), ".whatsapp-mcp", "store", "whatsapp.db"),
    path.join(os.homedir(), ".whatsapp-mcp", "store", "messages.db"),
  ];
  const matchedSessionDb = sessionCandidates.find((fp) => {
    try {
      return fs.existsSync(fp) && fs.statSync(fp).size > 0;
    } catch {
      return false;
    }
  });
  const hasPairedSession = Boolean(matchedSessionDb);

  if (!hasPairedSession) {
    persisted.plugins.whatsapp = {
      ...prev,
      connected: false,
      lastCheckedAt: now,
    };
    savePersistedImPlugins(dataDir, persisted);
    const missingHint =
      "WhatsApp 需要先在本地运行 WhatsApp Desktop 或开源 WhatsApp 桥接服务并完成手机扫码配对（生成 ~/.whatsapp-mcp/store/messages.db 后再点击连接）。";
    return {
      ok: false,
      needsConfig: true,
      message: missingHint,
      error: "未检测到本地 WhatsApp 扫码配对会话，请先配置本地桥接服务",
      plugin: buildPluginStatus(dataDir, def, persisted.plugins.whatsapp),
    };
  }

  const deviceLabel = labelInput || prev.accountLabel || "WhatsApp 已配对设备";
  const secretsFile = loadImPluginSecrets(dataDir);
  secretsFile.secrets.whatsapp = {
    ...secretsFile.secrets.whatsapp,
    deviceLabel,
    pairedAt: now,
    updatedAt: now,
  };
  saveImPluginSecrets(dataDir, secretsFile);

  persisted.plugins.whatsapp = {
    ...prev,
    installed: true,
    binaryPath: matchedSessionDb ?? null,
    enabled: true,
    connected: true,
    accountLabel: deviceLabel,
    lastCheckedAt: now,
  };
  savePersistedImPlugins(dataDir, persisted);

  return {
    ok: true,
    message: `WhatsApp 本地配对桥接已验证并连接（${deviceLabel}）。`,
    plugin: buildPluginStatus(dataDir, def, persisted.plugins.whatsapp),
  };
}

export function extractTextFromAttributedBodyHex(rawHex: unknown): string {
  if (typeof rawHex !== "string") return "";
  const cleanedHex = rawHex.trim();
  if (!cleanedHex || cleanedHex.length < 4 || cleanedHex.length % 2 !== 0) return "";
  try {
    const buf = Buffer.from(cleanedHex, "hex");
    if (buf.length === 0) return "";

    // Apple NSArchiver streamtyped format: "NSString" ... 0x2b ('+') <length> <utf8-bytes>
    const nsStringIdx = buf.indexOf(Buffer.from("NSString", "ascii"));
    if (nsStringIdx >= 0) {
      const plusIdx = buf.indexOf(0x2b, nsStringIdx + 8);
      if (plusIdx >= 0 && plusIdx + 2 < buf.length) {
        const lenMarker = buf[plusIdx + 1]!;
        let strStart = plusIdx + 2;
        let strLen = lenMarker;
        if (lenMarker === 0x81 && plusIdx + 3 < buf.length) {
          strLen = buf.readUInt16LE(plusIdx + 2);
          strStart = plusIdx + 4;
        } else if (lenMarker === 0x82 && plusIdx + 5 < buf.length) {
          strLen = buf.readUInt32LE(plusIdx + 2);
          strStart = plusIdx + 6;
        }
        if (strLen > 0 && strStart + strLen <= buf.length) {
          const decoded = buf.subarray(strStart, strStart + strLen).toString("utf8").replace(/\u0000/g, "").trim();
          if (decoded) return decoded;
        }
      }
    }

    // Fallback: extract printable UTF-8 segment between NSString and NSDictionary/NSAttributes markers
    const asUtf8 = buf.toString("utf8");
    const nsIdx = asUtf8.indexOf("NSString");
    if (nsIdx >= 0) {
      let slice = asUtf8.slice(nsIdx + 8);
      const endMarkers = ["NSDictionary", "NSNumber", "NSValue", "iI"];
      for (const marker of endMarkers) {
        const mIdx = slice.indexOf(marker);
        if (mIdx > 0) slice = slice.slice(0, mIdx);
      }
      const plusPos = slice.indexOf("+");
      if (plusPos >= 0) slice = slice.slice(plusPos + 2);
      const cleaned = slice.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFD]+/g, " ").trim();
      if (cleaned) return cleaned;
    }
    return "";
  } catch {
    return "";
  }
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
  const sqlLimit = trimmedQuery ? Math.min(500, Math.max(limit * 10, 150)) : limit;
  const whereClause = trimmedQuery
    ? `WHERE (
        (m.text IS NOT NULL AND m.text != '' AND (m.text LIKE '%${escapeSqlLiteral(trimmedQuery)}%' OR COALESCE(h.id, '') LIKE '%${escapeSqlLiteral(trimmedQuery)}%' OR COALESCE(c.display_name, '') LIKE '%${escapeSqlLiteral(trimmedQuery)}%'))
        OR m.attributedBody IS NOT NULL
      )`
    : `WHERE ((m.text IS NOT NULL AND m.text != '') OR m.attributedBody IS NOT NULL)`;

  const sql = `
    SELECT
      m.ROWID AS id,
      m.text AS text,
      CASE WHEN (m.text IS NULL OR m.text = '') AND m.attributedBody IS NOT NULL THEN HEX(m.attributedBody) ELSE '' END AS attributed_body_hex,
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
    LIMIT ${sqlLimit};
  `.trim();

  const sqliteBin = fs.existsSync("/usr/bin/sqlite3")
    ? "/usr/bin/sqlite3"
    : (resolveCliBinary("sqlite3") ?? "sqlite3");

  try {
    const { stdout } = await execFileAsync(sqliteBin, ["-readonly", "-json", dbPath, sql], {
      timeout: 8_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const rawText = stdout.trim();
    const rows = rawText ? (JSON.parse(rawText) as Array<Record<string, unknown>>) : [];
    const lowerQuery = trimmedQuery.toLowerCase();
    const messages: ImPluginMessageItem[] = [];
    for (const row of rows) {
      const directText = typeof row.text === "string" ? row.text.trim() : "";
      const decodedText = directText || extractTextFromAttributedBodyHex(row.attributed_body_hex);
      if (!decodedText) continue;
      const sender = row.is_from_me === 1 ? "Me" : String(row.sender ?? "unknown");
      const chat = typeof row.chat === "string" && row.chat.trim() ? row.chat.trim() : null;
      if (lowerQuery) {
        const hay = `${decodedText} ${sender} ${chat ?? ""}`.toLowerCase();
        if (!hay.includes(lowerQuery)) continue;
      }
      messages.push({
        id: String(row.id ?? ""),
        sender,
        chat,
        text: decodedText,
        isFromMe: row.is_from_me === 1,
        timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
        source: "imessage",
      });
      if (messages.length >= limit) break;
    }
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
      hint: `请先安装 ${status.name} 插件（${status.installCommand ?? "npm install -g @larksuite/cli"}），然后运行 lark-cli auth login --profile ${domain} --domain im`,
    };
  }

  const trimmedQuery = query.trim();
  const args = trimmedQuery
    ? ["im", "+messages-search", "--profile", domain, "--query", trimmedQuery, "--limit", String(limit), "--json"]
    : ["im", "+chat-messages-list", "--profile", domain, "--limit", String(limit), "--json"];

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
      hint: `请确认已完成 ${status.name} 登录授权：lark-cli auth login --profile ${domain} --domain im`,
    };
  }
}

interface TelegramUpdatesCache {
  lastUpdateId: number;
  messages: ImPluginMessageItem[];
}

function getTelegramUpdatesCachePath(dataDir: string): string {
  return path.join(dataDir, "telegram-updates-cache.json");
}

function loadTelegramUpdatesCache(dataDir: string): TelegramUpdatesCache {
  const fp = getTelegramUpdatesCachePath(dataDir);
  if (!fs.existsSync(fp)) return { lastUpdateId: 0, messages: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as Partial<TelegramUpdatesCache>;
    return {
      lastUpdateId: typeof raw.lastUpdateId === "number" && Number.isFinite(raw.lastUpdateId) ? raw.lastUpdateId : 0,
      messages: Array.isArray(raw.messages) ? raw.messages : [],
    };
  } catch {
    return { lastUpdateId: 0, messages: [] };
  }
}

function saveTelegramUpdatesCache(dataDir: string, cache: TelegramUpdatesCache): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const fp = getTelegramUpdatesCachePath(dataDir);
  fs.writeFileSync(fp, `${JSON.stringify(cache, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(fp, 0o600);
  } catch {
    // ignore on non-posix
  }
}

async function queryTelegramMessages(
  dataDir: string,
  status: ImPluginStatus,
  query: string,
  limit: number,
): Promise<ImPluginMessagesResult> {
  const secrets = loadImPluginSecrets(dataDir);
  const botToken = secrets.secrets.telegram?.botToken?.trim() || secrets.secrets.telegram?.token?.trim() || "";
  if (!botToken) {
    return {
      ok: false,
      pluginId: "telegram",
      transport: status.transport,
      installed: true,
      enabled: status.enabled,
      connected: false,
      messages: [],
      count: 0,
      hint: "请先在「设置 → IM 插件」中使用 @BotFather 获取的 Bot Token 完成 Telegram 连接。",
    };
  }

  const cache = loadTelegramUpdatesCache(dataDir);
  const telegramApiBase = (
    process.env.THREE_PACE_TELEGRAM_API_BASE?.trim() || "https://api.telegram.org"
  ).replace(/\/+$/, "");
  const offsetParam = cache.lastUpdateId > 0 ? `&offset=${cache.lastUpdateId + 1}` : "";

  try {
    const res = await fetch(
      `${telegramApiBase}/bot${encodeURIComponent(botToken)}/getUpdates?limit=100&timeout=0${offsetParam}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: Array<Record<string, unknown>>;
    };
    if (!res.ok || !data.ok) {
      const errMsg = data.description || `HTTP ${res.status}`;
      return {
        ok: false,
        pluginId: "telegram",
        transport: status.transport,
        installed: true,
        enabled: status.enabled,
        connected: status.connected,
        messages: [],
        count: 0,
        error: errMsg,
        hint: `读取 Telegram 消息失败：${errMsg}`,
      };
    }

    const updates = Array.isArray(data.result) ? data.result : [];
    let maxUpdateId = cache.lastUpdateId;
    const byId = new Map<string, ImPluginMessageItem>();
    for (const existing of cache.messages) {
      byId.set(existing.id, existing);
    }

    for (const upd of updates) {
      const updateId = typeof upd.update_id === "number" ? upd.update_id : 0;
      if (updateId > maxUpdateId) maxUpdateId = updateId;

      const msgObj = (upd.message ?? upd.channel_post ?? upd.edited_message) as Record<string, unknown> | undefined;
      if (!msgObj || typeof msgObj !== "object") continue;

      const text =
        (typeof msgObj.text === "string" && msgObj.text.trim()) ||
        (typeof msgObj.caption === "string" && msgObj.caption.trim()) ||
        "";
      if (!text) continue;

      const from = msgObj.from && typeof msgObj.from === "object" ? (msgObj.from as Record<string, unknown>) : null;
      const chatObj = msgObj.chat && typeof msgObj.chat === "object" ? (msgObj.chat as Record<string, unknown>) : null;

      const fromUsername = typeof from?.username === "string" && from.username.trim() ? `@${from.username.trim()}` : "";
      const fromFullName = [from?.first_name, from?.last_name]
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .join(" ")
        .trim();
      const chatTitle =
        (typeof chatObj?.title === "string" && chatObj.title.trim()) ||
        (typeof chatObj?.username === "string" && chatObj.username.trim() ? `@${chatObj.username.trim()}` : "") ||
        (chatObj?.id !== undefined ? String(chatObj.id) : "");

      const sender = fromFullName || fromUsername || chatTitle || "Telegram User";
      const msgId = `${chatObj?.id ?? "chat"}_${msgObj.message_id ?? updateId}`;
      const ts =
        typeof msgObj.date === "number" && Number.isFinite(msgObj.date)
          ? new Date(msgObj.date * 1000).toISOString()
          : null;

      byId.set(msgId, {
        id: msgId,
        sender,
        chat: chatTitle || null,
        text,
        timestamp: ts,
        source: "telegram",
      });
    }

    const merged = Array.from(byId.values())
      .sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""))
      .slice(0, 500);

    if (updates.length > 0 || maxUpdateId !== cache.lastUpdateId) {
      saveTelegramUpdatesCache(dataDir, { lastUpdateId: maxUpdateId, messages: merged });
    }

    const lowerQuery = query.trim().toLowerCase();
    const filtered = lowerQuery
      ? merged.filter((m) => `${m.text} ${m.sender} ${m.chat ?? ""}`.toLowerCase().includes(lowerQuery))
      : merged;
    const sliced = filtered.slice(0, limit);

    return {
      ok: true,
      pluginId: "telegram",
      transport: status.transport,
      installed: true,
      enabled: status.enabled,
      connected: true,
      messages: sliced,
      count: sliced.length,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      pluginId: "telegram",
      transport: status.transport,
      installed: true,
      enabled: status.enabled,
      connected: status.connected,
      messages: [],
      count: 0,
      error: errMsg,
      hint: `无法拉取 Telegram 消息：${errMsg}`,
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

  if (def.id === "telegram") {
    return queryTelegramMessages(dataDir, status, query, limit);
  }

  // MCP-based plugins: whatsapp, slack, discord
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
      hint: def.installCommand
        ? `${def.name} 插件尚未安装，请先点击安装（${def.installCommand}）。`
        : `${def.name} 需要本地桥接服务完成配对后才能读取消息，请查看配置指引。`,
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
