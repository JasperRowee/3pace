import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AiEngineId,
  Bot,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineModelOption,
  EngineQuotaReading,
  Message,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { getCachedLiveQuota, refreshLiveEngineQuotas } from "./quota-live.ts";

export { refreshLiveEngineQuotas };

export interface StoredEngineEntry {
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
}

export interface StoredEnginesFile {
  engines: Partial<Record<AiEngineId, StoredEngineEntry>>;
  telegramBotToken?: string;
  telegramChatId?: string;
  aaApiKey?: string;
}

export interface EngineMeta {
  engine: AiEngineId;
  label: string;
  cliName: string | null;
  cliAliases?: string[];
  defaultModel: string;
  defaultBaseUrl: string | null;
}

export const ENGINE_META: EngineMeta[] = [
  { engine: "codex", label: "OpenAI Codex", cliName: "codex", defaultModel: "gpt-6.2-sol", defaultBaseUrl: null },
  { engine: "claude", label: "Anthropic Claude", cliName: "claude", defaultModel: "claude-sonnet-5", defaultBaseUrl: null },
  { engine: "gemini", label: "Google Gemini", cliName: "gemini", cliAliases: ["agy", "antigravity"], defaultModel: "gemini-4-hydrogen", defaultBaseUrl: null },
  { engine: "openai", label: "OpenAI API", cliName: null, defaultModel: "gpt-6.2-sol", defaultBaseUrl: "https://api.openai.com/v1" },
  { engine: "antigravity", label: "Antigravity (Gemini)", cliName: "agy", cliAliases: ["antigravity", "gemini"], defaultModel: "gemini-4-hydrogen", defaultBaseUrl: null },
  { engine: "antigravity-acp", label: "Antigravity ACP", cliName: "agy", cliAliases: ["antigravity", "gemini"], defaultModel: "gemini-4-neon", defaultBaseUrl: null },
];

function formatModelWordTokens(raw: string): string {
  const tokens = raw.split(/[-_]+/).filter(Boolean);
  return tokens
    .map((tok) => {
      const lower = tok.toLowerCase();
      if (lower === "gpt") return "GPT";
      if (lower === "pro") return "Pro";
      if (lower === "mini") return "Mini";
      if (lower === "flash") return "Flash";
      if (lower === "lite") return "Lite";
      if (lower === "codex") return "Codex";
      if (lower === "xhigh") return "Xhigh";
      if (lower === "glm") return "GLM";
      if (lower === "deepseek") return "DeepSeek";
      if (lower === "minimax") return "MiniMax";
      if (/^\d/.test(tok)) return tok;
      return tok[0]!.toUpperCase() + tok.slice(1).toLowerCase();
    })
    .join(" ");
}

export function formatModelDisplayName(rawId: string): string {
  const s = rawId.trim();
  if (!s) return "";
  // Claude models: claude-fable-5-2 -> Claude Fable 5.2, claude-sonnet-5 -> Claude Sonnet 5
  const claudeMatch = s.match(/^claude-(fable|opus|sonnet|haiku)-(\d+)(?:[.-](\d{1,2})(?=$|[-_]))?(?:[-_](.+))?$/i);
  if (claudeMatch) {
    const family = claudeMatch[1]![0]!.toUpperCase() + claudeMatch[1]!.slice(1).toLowerCase();
    const ver = claudeMatch[3] ? `${claudeMatch[2]}.${claudeMatch[3]}` : claudeMatch[2]!;
    const extra = claudeMatch[4] ? ` ${formatModelWordTokens(claudeMatch[4])}` : "";
    return `Claude ${family} ${ver}${extra}`.trim();
  }
  // GPT models: gpt-6.2-astra / gpt-6-2-astra -> GPT-6.2 Astra, gpt-6-luna -> GPT-6 Luna
  const gptMatch = s.match(/^gpt-(\d+)(?:[.-](\d{1,2})(?=$|[-_]))?(?:[-_](.+))?$/i);
  if (gptMatch) {
    const ver = gptMatch[2] ? `${gptMatch[1]}.${gptMatch[2]}` : gptMatch[1]!;
    const extra = gptMatch[3] ? ` ${formatModelWordTokens(gptMatch[3])}` : "";
    return `GPT-${ver}${extra}`.trim();
  }
  return formatModelWordTokens(s);
}

function readCodexCachedModels(): EngineModelOption[] {
  const skip = new Set(["gpt-reserve", "codex-auto-review"]);
  const candidates = [
    path.join(os.homedir(), ".codex", "models_cache.json"),
    path.join(os.homedir(), ".codex", "models_cache.codex_work_desktop.json"),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { models?: Array<{ slug?: string; id?: string; display_name?: string }> };
      const list = (parsed.models ?? [])
        .map((m) => String(m.slug ?? m.id ?? "").trim())
        .filter((id) => id && !skip.has(id.toLowerCase()) && !id.toLowerCase().includes("auto-review"));
      if (list.length > 0) {
        const seen = new Set<string>();
        const out: EngineModelOption[] = [];
        for (const id of list) {
          if (seen.has(id)) continue;
          seen.add(id);
          out.push({ id, label: formatModelDisplayName(id) });
          if (out.length >= 8) break;
        }
        return out;
      }
    } catch {
      // ignore unreadable cache
    }
  }
  return [
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6-luna", label: "GPT-6 Luna" },
  ];
}

export function discoverModelsForEngine(engine: AiEngineId): EngineModelOption[] {
  if (engine === "codex" || engine === "openai") {
    return readCodexCachedModels();
  }
  if (engine === "claude") {
    return [
      { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
      { id: "claude-opus-4-6", label: "Claude Opus 4.6" },
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    ];
  }
  return [
    { id: "gemini-4-neon", label: "Gemini 4 Neon" },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { id: "gemini-4-argon", label: "Gemini 4 Argon" },
  ];
}

const EXTRA_MAC_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), ".gemini", "bin"),
  path.join(os.homedir(), ".antigravity", "bin"),
  "/Applications/Antigravity.app/Contents/Resources/app/bin",
  path.join(os.homedir(), ".npm-global", "bin"),
  path.join(os.homedir(), ".volta", "bin"),
  path.join(os.homedir(), ".fnm", "aliases", "default", "bin"),
  path.join(os.homedir(), ".bun", "bin"),
];

let cachedUserShellPath: string | null = null;

function listNvmNodeBinDirs(): string[] {
  const nvmRoot = path.join(os.homedir(), ".nvm", "versions", "node");
  try {
    if (!fs.existsSync(nvmRoot)) return [];
    return fs
      .readdirSync(nvmRoot)
      .filter((entry) => !entry.startsWith("."))
      .sort()
      .reverse()
      .map((entry) => path.join(nvmRoot, entry, "bin"));
  } catch {
    return [];
  }
}

export function resolveUserShellPath(): string {
  if (cachedUserShellPath !== null) return cachedUserShellPath;

  let shellPath = "";
  if (process.platform !== "win32") {
    try {
      shellPath = execFileSync("/bin/zsh", ["-lc", 'printf \'%s\' "$PATH"'], {
        timeout: 1500,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      shellPath = "";
    }
  }

  const parts = [
    ...shellPath.split(path.delimiter),
    ...(process.env.PATH || "").split(path.delimiter),
    ...EXTRA_MAC_BIN_DIRS,
    ...listNvmNodeBinDirs(),
  ]
    .map((dir) => dir.trim())
    .filter(Boolean);

  cachedUserShellPath = Array.from(new Set(parts)).join(path.delimiter);
  if (cachedUserShellPath) {
    process.env.PATH = cachedUserShellPath;
  }
  return cachedUserShellPath;
}

export function resolveCliBinary(cliName: string): string | null {
  const dirs = resolveUserShellPath().split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, cliName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // continue searching
    }
  }
  return null;
}

export function resolveEngineCliBinary(meta: Pick<EngineMeta, "cliName" | "cliAliases">): string | null {
  const names = [meta.cliName, ...(meta.cliAliases ?? [])].filter((n): n is string => Boolean(n));
  for (const name of names) {
    const found = resolveCliBinary(name);
    if (found) return found;
  }
  return null;
}

export function resolveAntigravityAcpBinary(): string | null {
  return resolveCliBinary("agy") ?? resolveCliBinary("antigravity");
}

export function getEnginesConfigPath(dataDir: string): string {
  return path.join(dataDir, "engines.json");
}

export function loadStoredEngines(dataDir: string): StoredEnginesFile {
  const filePath = getEnginesConfigPath(dataDir);
  if (!fs.existsSync(filePath)) return { engines: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredEnginesFile>;
    return {
      engines: raw.engines && typeof raw.engines === "object" ? raw.engines : {},
      telegramBotToken: typeof raw.telegramBotToken === "string" ? raw.telegramBotToken : undefined,
      telegramChatId: typeof raw.telegramChatId === "string" ? raw.telegramChatId : undefined,
      aaApiKey: typeof raw.aaApiKey === "string" ? raw.aaApiKey : undefined,
    };
  } catch {
    return { engines: {} };
  }
}

export interface SaveEngineConfigInput {
  engine?: AiEngineId;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  aaApiKey?: string;
}

export function saveEngineConfig(dataDir: string, input: SaveEngineConfigInput): EngineAccountStatus[] {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadStoredEngines(dataDir);
  if (input.engine) {
    const prev = current.engines[input.engine] ?? {};
    const next: StoredEngineEntry = { ...prev };
    if (typeof input.apiKey === "string") {
      if (input.apiKey.trim() === "") delete next.apiKey;
      else next.apiKey = input.apiKey.trim();
    }
    if (typeof input.baseUrl === "string") {
      if (input.baseUrl.trim() === "") delete next.baseUrl;
      else next.baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
    }
    if (typeof input.defaultModel === "string" && input.defaultModel.trim()) {
      next.defaultModel = input.defaultModel.trim();
    }
    current.engines[input.engine] = next;
  }
  if (typeof input.telegramBotToken === "string") {
    current.telegramBotToken = input.telegramBotToken.trim() || undefined;
  }
  if (typeof input.telegramChatId === "string") {
    current.telegramChatId = input.telegramChatId.trim() || undefined;
  }
  if (typeof input.aaApiKey === "string") {
    current.aaApiKey = input.aaApiKey.trim() || undefined;
  }

  const filePath = getEnginesConfigPath(dataDir);
  fs.writeFileSync(filePath, JSON.stringify(current, null, 2), { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(filePath, 0o600); } catch { /* ignore on non-posix */ }
  return getEngineStatuses(dataDir);
}

export function saveAaApiKey(dataDir: string, aaApiKey?: string | null): { ok: true; hasApiKey: boolean } {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadStoredEngines(dataDir);
  const trimmed = typeof aaApiKey === "string" ? aaApiKey.trim() : "";
  if (trimmed) {
    current.aaApiKey = trimmed;
  } else {
    delete current.aaApiKey;
  }
  const filePath = getEnginesConfigPath(dataDir);
  fs.writeFileSync(filePath, JSON.stringify(current, null, 2), { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(filePath, 0o600); } catch { /* ignore on non-posix */ }
  return { ok: true, hasApiKey: Boolean(current.aaApiKey) };
}

export interface StoredEngineAccountRecord extends EngineAccountProfile {
  apiKey?: string;
}

export interface StoredEngineAccountsFile {
  accounts: StoredEngineAccountRecord[];
  activeByEngine: Partial<Record<AiEngineId, string>>;
  defaultLabels?: Partial<Record<AiEngineId, string>>;
}

export function getEngineAccountsPath(dataDir: string): string {
  return path.join(dataDir, "engine-accounts.json");
}

export function loadStoredEngineAccounts(dataDir: string): StoredEngineAccountsFile {
  const filePath = getEngineAccountsPath(dataDir);
  if (!fs.existsSync(filePath)) return { accounts: [], activeByEngine: {}, defaultLabels: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredEngineAccountsFile>;
    const accounts = Array.isArray(raw.accounts)
      ? raw.accounts.filter((a): a is StoredEngineAccountRecord => Boolean(a && typeof a === "object" && typeof a.id === "string"))
      : [];
    const activeByEngine =
      raw.activeByEngine && typeof raw.activeByEngine === "object" ? raw.activeByEngine : {};
    const defaultLabels =
      raw.defaultLabels && typeof raw.defaultLabels === "object" ? raw.defaultLabels : {};
    return { accounts, activeByEngine, defaultLabels };
  } catch {
    return { accounts: [], activeByEngine: {}, defaultLabels: {} };
  }
}

export function parseDefaultAccountEngine(accountId: string): AiEngineId | null {
  const trimmed = String(accountId ?? "").trim();
  const prefixes = ["default_", "default:", "default-"];
  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      const rawEng = trimmed.slice(prefix.length) as AiEngineId;
      if (ENGINE_META.some((m) => m.engine === rawEng)) {
        return rawEng;
      }
    }
  }
  return null;
}

export function getDefaultAccountFallbackLabel(engine: AiEngineId): string {
  switch (engine) {
    case "claude":
      return "Claude 默认账号";
    case "codex":
      return "Codex 默认账号";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "Gemini 默认账号";
    case "openai":
      return "OpenAI 默认账号";
    default: {
      const meta = ENGINE_META.find((m) => m.engine === engine);
      return `${meta?.label ?? String(engine)} 默认账号`;
    }
  }
}

export function getDefaultAccountLabel(engine: AiEngineId, storedAccounts: StoredEngineAccountsFile): string {
  const custom = storedAccounts.defaultLabels?.[engine]?.trim();
  if (custom) return custom;
  return getDefaultAccountFallbackLabel(engine);
}

function writeStoredEngineAccounts(dataDir: string, payload: StoredEngineAccountsFile): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getEngineAccountsPath(dataDir);
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore on non-posix
  }
}

function detectProfileDirAuthenticated(engine: AiEngineId, profileDir: string): boolean {
  try {
    if (!fs.existsSync(profileDir)) return false;
    const candidates =
      engine === "codex"
        ? [path.join(profileDir, "auth.json"), path.join(profileDir, ".codex", "auth.json")]
        : engine === "claude"
          ? [
              path.join(profileDir, ".credentials.json"),
              path.join(profileDir, "credentials.json"),
              path.join(profileDir, ".claude.json"),
            ]
          : engine === "gemini"
            ? [
                path.join(profileDir, "oauth_creds.json"),
                path.join(profileDir, "google_accounts.json"),
                path.join(profileDir, ".gemini", "oauth_creds.json"),
              ]
            : [
                path.join(profileDir, ".config"),
                path.join(profileDir, "antigravity"),
                path.join(profileDir, ".gemini", "antigravity"),
              ];
    return candidates.some((p) => {
      if (!fs.existsSync(p)) return false;
      const st = fs.statSync(p);
      return st.isFile() ? st.size > 2 : fs.readdirSync(p).length > 0;
    });
  } catch {
    return false;
  }
}

function toPublicAccountProfile(rec: StoredEngineAccountRecord): EngineAccountProfile {
  const apiKeyConfigured = Boolean(rec.apiKey && rec.apiKey.length > 0);
  const authenticated = Boolean(
    rec.authenticated || apiKeyConfigured || detectProfileDirAuthenticated(rec.engine, rec.profileDir),
  );
  return {
    id: rec.id,
    engine: rec.engine,
    label: rec.label,
    profileDir: rec.profileDir,
    apiKeyConfigured,
    baseUrl: rec.baseUrl ?? null,
    defaultModel: rec.defaultModel ?? null,
    isDefault: Boolean(rec.isDefault),
    authenticated,
    createdAt: rec.createdAt,
  };
}

function shellSingleQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

export function buildEngineLoginCommand(engine: AiEngineId, profileDir: string, isDefault: boolean): string {
  const baseCmd =
    engine === "codex"
      ? "codex login"
      : engine === "claude"
        ? "claude login"
        : engine === "gemini"
          ? "gemini"
          : engine === "antigravity" || engine === "antigravity-acp"
            ? "agy auth login"
            : "echo 'OpenAI API 模式请在设置中填入 API Key'";
  if (isDefault) return baseCmd;
  const xdgDir = path.join(profileDir, ".config");
  const envPrefix =
    engine === "codex"
      ? `CODEX_HOME=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)}`
      : engine === "claude"
        ? `CLAUDE_CONFIG_DIR=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)}`
        : engine === "gemini"
          ? `GEMINI_CLI_HOME=${shellSingleQuote(profileDir)} XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)}`
          : `XDG_CONFIG_HOME=${shellSingleQuote(xdgDir)} GEMINI_CLI_HOME=${shellSingleQuote(profileDir)}`;
  return `${envPrefix} ${baseCmd}`;
}

export interface AddEngineAccountInput {
  engine: AiEngineId;
  label: string;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  setDefault?: boolean;
}

export function addEngineAccount(
  dataDir: string,
  input: AddEngineAccountInput,
): { ok: true; account: EngineAccountProfile; loginCommand: string } {
  const meta = ENGINE_META.find((m) => m.engine === input.engine);
  if (!meta) {
    throw new Error(`Unsupported engine: ${String(input.engine)}`);
  }
  const label = String(input.label ?? "").trim() || `${meta.label} 独立账号`;
  const safeEngineSlug = meta.engine.replace(/[^a-z0-9]/gi, "");
  const id = `acc_${safeEngineSlug}_${crypto.randomBytes(4).toString("hex")}`;
  const profileDir = path.join(dataDir, "engine-profiles", id);
  fs.mkdirSync(path.join(profileDir, ".config"), { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(profileDir, 0o700);
  } catch {
    // ignore
  }

  const stored = loadStoredEngineAccounts(dataDir);
  const apiKey = typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : undefined;
  const baseUrl =
    typeof input.baseUrl === "string" && input.baseUrl.trim()
      ? input.baseUrl.trim().replace(/\/+$/, "")
      : null;
  const defaultModel =
    typeof input.defaultModel === "string" && input.defaultModel.trim()
      ? input.defaultModel.trim()
      : null;

  const record: StoredEngineAccountRecord = {
    id,
    engine: meta.engine,
    label,
    profileDir,
    ...(apiKey ? { apiKey } : {}),
    apiKeyConfigured: Boolean(apiKey),
    baseUrl,
    defaultModel,
    isDefault: false,
    authenticated: Boolean(apiKey),
    createdAt: Date.now(),
  };
  stored.accounts.push(record);
  if (input.setDefault) {
    stored.activeByEngine[meta.engine] = id;
  }
  writeStoredEngineAccounts(dataDir, stored);

  return {
    ok: true,
    account: toPublicAccountProfile(record),
    loginCommand: buildEngineLoginCommand(meta.engine, profileDir, false),
  };
}

export function deleteEngineAccount(
  dataDir: string,
  accountId: string,
): { ok: true; deletedId: string; engines: EngineAccountStatus[] } {
  if (parseDefaultAccountEngine(accountId)) {
    throw new Error("默认本机账号不可删除");
  }
  const stored = loadStoredEngineAccounts(dataDir);
  const target = stored.accounts.find((a) => a.id === accountId);
  if (!target) {
    throw new Error(`Engine account not found: ${accountId}`);
  }
  if (target.isDefault) {
    throw new Error("默认本机账号不可删除");
  }
  stored.accounts = stored.accounts.filter((a) => a.id !== accountId);
  if (stored.activeByEngine[target.engine] === accountId) {
    stored.activeByEngine[target.engine] = `default_${target.engine}`;
  }
  writeStoredEngineAccounts(dataDir, stored);

  const safeProfilesRoot = path.resolve(path.join(dataDir, "engine-profiles"));
  const resolvedProfileDir = path.resolve(target.profileDir);
  if (resolvedProfileDir.startsWith(safeProfilesRoot + path.sep)) {
    try {
      fs.rmSync(resolvedProfileDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
  return { ok: true, deletedId: accountId, engines: getEngineStatuses(dataDir) };
}

export function renameEngineAccount(
  dataDir: string,
  accountId: string,
  label: string,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
): { ok: true; accountId: string; label: string; engines: EngineAccountStatus[] } {
  const trimmed = String(label ?? "").trim();
  if (!trimmed) {
    throw new Error("账号名称不能为空");
  }
  const stored = loadStoredEngineAccounts(dataDir);
  const defaultEngine = parseDefaultAccountEngine(accountId);
  if (defaultEngine) {
    stored.defaultLabels = { ...(stored.defaultLabels ?? {}), [defaultEngine]: trimmed };
    writeStoredEngineAccounts(dataDir, stored);
    return {
      ok: true,
      accountId: `default_${defaultEngine}`,
      label: trimmed,
      engines: getEngineStatuses(dataDir, store),
    };
  }
  const target = stored.accounts.find((a) => a.id === accountId);
  if (!target) {
    throw new Error(`Engine account not found: ${accountId}`);
  }
  target.label = trimmed;
  writeStoredEngineAccounts(dataDir, stored);
  return {
    ok: true,
    accountId: target.id,
    label: trimmed,
    engines: getEngineStatuses(dataDir, store),
  };
}

export function setActiveEngineAccount(
  dataDir: string,
  engine: AiEngineId,
  accountId: string,
): { ok: true; engine: AiEngineId; activeAccountId: string; engines: EngineAccountStatus[] } {
  const meta = ENGINE_META.find((m) => m.engine === engine);
  if (!meta) throw new Error(`Unsupported engine: ${String(engine)}`);
  const stored = loadStoredEngineAccounts(dataDir);
  const defaultId = `default_${engine}`;
  const parsedDefault = parseDefaultAccountEngine(accountId);
  const isDefault = accountId === defaultId || parsedDefault === engine;
  const custom = stored.accounts.find((a) => a.id === accountId && a.engine === engine);
  if (!isDefault && !custom) {
    throw new Error(`Engine account not found: ${accountId}`);
  }
  const normalizedId = isDefault ? defaultId : accountId;
  stored.activeByEngine[engine] = normalizedId;
  writeStoredEngineAccounts(dataDir, stored);
  return { ok: true, engine, activeAccountId: normalizedId, engines: getEngineStatuses(dataDir) };
}

function appleScriptQuote(raw: string): string {
  return `"${raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function launchEngineAccountLogin(
  dataDir: string,
  accountId: string,
): { ok: true; command: string; message: string } {
  const stored = loadStoredEngineAccounts(dataDir);
  let engine: AiEngineId;
  let profileDir: string;
  let isDefault = false;
  let label = "默认本机账号";

  const parsedDefault = parseDefaultAccountEngine(accountId);
  if (parsedDefault) {
    engine = parsedDefault;
    profileDir = os.homedir();
    isDefault = true;
    label = getDefaultAccountLabel(engine, stored);
  } else {
    const found = stored.accounts.find((a) => a.id === accountId);
    if (!found) throw new Error(`Engine account not found: ${accountId}`);
    engine = found.engine;
    profileDir = found.profileDir;
    label = found.label;
    fs.mkdirSync(path.join(profileDir, ".config"), { recursive: true, mode: 0o700 });
  }

  const command = buildEngineLoginCommand(engine, profileDir, isDefault);
  let openedTerminal = false;
  if (process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1") {
    try {
      const script = `tell application "Terminal"\nactivate\ndo script ${appleScriptQuote(command)}\nend tell`;
      execFileSync("/usr/bin/osascript", ["-e", script], {
        encoding: "utf8",
        timeout: 5_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      openedTerminal = true;
    } catch {
      openedTerminal = false;
    }
  }

  const message = openedTerminal
    ? `已在 macOS「终端」中为账号「${label}」打开独立隔离登录窗口，请按终端提示完成授权。`
    : `已生成账号「${label}」独立隔离登录命令，可在终端直接执行：${command}`;

  return { ok: true, command, message };
}

export function resolveAccountExecutionContext(
  dataDir: string,
  engine: AiEngineId,
  accountProfileId?: string | null,
): {
  profile: EngineAccountProfile;
  env: Record<string, string>;
  apiCreds: { apiKey: string; baseUrl: string; model: string } | null;
} {
  const storedAccounts = loadStoredEngineAccounts(dataDir);
  const defaultId = `default_${engine}`;
  const targetId =
    (accountProfileId && accountProfileId.trim()) ||
    storedAccounts.activeByEngine[engine] ||
    defaultId;

  const customRecord =
    targetId !== defaultId
      ? storedAccounts.accounts.find((a) => a.id === targetId && (a.engine === engine || (engine === "antigravity-acp" && a.engine === "antigravity") || (engine === "antigravity" && a.engine === "antigravity-acp"))) ??
        storedAccounts.accounts.find((a) => a.id === targetId)
      : undefined;

  const enrichedPath = resolveUserShellPath();

  if (!customRecord) {
    return {
      profile: {
        id: defaultId,
        engine,
        label: getDefaultAccountLabel(engine, storedAccounts),
        profileDir: os.homedir(),
        isDefault: true,
        active: true,
        createdAt: 0,
      },
      env: { PATH: enrichedPath },
      apiCreds: resolveApiCredentials(dataDir, engine),
    };
  }

  fs.mkdirSync(path.join(customRecord.profileDir, ".config"), { recursive: true, mode: 0o700 });
  const xdgConfig = path.join(customRecord.profileDir, ".config");
  const env: Record<string, string> = {
    PATH: enrichedPath,
    CODEX_HOME: customRecord.profileDir,
    CLAUDE_CONFIG_DIR: customRecord.profileDir,
    GEMINI_CLI_HOME: customRecord.profileDir,
    XDG_CONFIG_HOME: xdgConfig,
  };

  if (customRecord.apiKey) {
    if (engine === "codex" || engine === "openai") {
      env.OPENAI_API_KEY = customRecord.apiKey;
      if (customRecord.baseUrl) env.OPENAI_BASE_URL = customRecord.baseUrl;
    } else if (engine === "claude") {
      env.ANTHROPIC_API_KEY = customRecord.apiKey;
      if (customRecord.baseUrl) env.ANTHROPIC_BASE_URL = customRecord.baseUrl;
    } else {
      env.GEMINI_API_KEY = customRecord.apiKey;
      env.GOOGLE_API_KEY = customRecord.apiKey;
    }
  }

  const meta = ENGINE_META.find((m) => m.engine === engine) ?? ENGINE_META[3]!;
  const apiCreds = customRecord.apiKey
    ? {
        apiKey: customRecord.apiKey,
        baseUrl: (customRecord.baseUrl || meta.defaultBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, ""),
        model: customRecord.defaultModel || meta.defaultModel,
      }
    : resolveApiCredentials(dataDir, engine);

  return {
    profile: toPublicAccountProfile(customRecord),
    env,
    apiCreds,
  };
}

function isSameEngineOrUnifiedGemini(a: AiEngineId, b: AiEngineId): boolean {
  if (a === b) return true;
  const geminiSet = new Set<AiEngineId>(["antigravity", "antigravity-acp", "gemini"]);
  return geminiSet.has(a) && geminiSet.has(b);
}

function computeQuotaForEngine(
  engine: AiEngineId,
  profileDir: string,
  accountId: string | null,
  isDefault: boolean,
  available: boolean,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
): EngineQuotaReading {
  const live = available ? getCachedLiveQuota(engine, profileDir) : null;

  let charsDay = 0;
  let turnsDay = 0;

  if (store && available) {
    const snap = store.getSnapshot();
    const dayAgo = Date.now() - 24 * 3600_000;
    const botIds = new Set(
      snap.bots
        .filter((b) => {
          if (!isSameEngineOrUnifiedGemini(b.engine, engine)) return false;
          if (!accountId) return true;
          if (isDefault) return !b.accountProfileId || b.accountProfileId === accountId || b.accountProfileId.startsWith("default_");
          return b.accountProfileId === accountId;
        })
        .map((b) => b.id),
    );

    for (const msgs of Object.values(snap.messagesByThread ?? {})) {
      for (const m of msgs) {
        if (m.role !== "bot" || !m.senderBotId || !botIds.has(m.senderBotId)) continue;
        if (m.createdAt >= dayAgo) {
          charsDay += (m.text || "").length;
          turnsDay += 1;
        }
      }
    }
  }

  const tokensToday = Math.ceil((charsDay * 2.4) / 3.2);
  const ratePer1k = engine === "claude" ? 0.012 : engine === "codex" || engine === "openai" ? 0.008 : 0.004;
  const estimatedCostUsd = Number(((tokensToday / 1000) * ratePer1k).toFixed(3));

  const fiveHourAvailable = Boolean(live?.fiveHourAvailable);
  const sevenDayAvailable = Boolean(live?.sevenDayAvailable);
  const fiveHourUsedPct = fiveHourAvailable ? (live?.fiveHourUsedPct ?? 0) : 0;
  const weeklyUsedPct = sevenDayAvailable ? (live?.weeklyUsedPct ?? 0) : 0;
  const fiveHourLeftPct = fiveHourAvailable ? (live?.fiveHourLeftPct ?? Math.max(0, 100 - fiveHourUsedPct)) : null;
  const sevenDayLeftPct = sevenDayAvailable ? (live?.sevenDayLeftPct ?? Math.max(0, 100 - weeklyUsedPct)) : null;

  const status =
    (fiveHourAvailable && fiveHourUsedPct >= 85) || (sevenDayAvailable && weeklyUsedPct >= 90)
      ? "warning"
      : "healthy";

  let resetLabel: string;
  if (!available) {
    resetLabel = "未连接";
  } else if (fiveHourAvailable || sevenDayAvailable) {
    const parts: string[] = [];
    if (fiveHourAvailable && fiveHourLeftPct !== null) parts.push(`5h 剩余 ${fiveHourLeftPct}%`);
    if (sevenDayAvailable && sevenDayLeftPct !== null) parts.push(`7天剩余 ${sevenDayLeftPct}%`);
    resetLabel = parts.join(" · ");
  } else if (live?.modelQuotas && live.modelQuotas.length > 0) {
    const first = live.modelQuotas[0]!;
    resetLabel = `${first.name} 剩余 ${first.leftPct}%`;
  } else if (turnsDay > 0) {
    resetLabel = `今日 ${turnsDay} 轮 · 约 ${tokensToday.toLocaleString()} tokens`;
  } else if (live?.planLabel) {
    resetLabel = `已连接 · ${live.planLabel}`;
  } else {
    resetLabel = "已就绪";
  }

  return {
    fiveHourUsedPct,
    weeklyUsedPct,
    fiveHourAvailable,
    fiveHourLeftPct,
    fiveHourResetsAt: fiveHourAvailable ? (live?.fiveHourResetsAt ?? null) : null,
    sevenDayAvailable,
    sevenDayLeftPct,
    sevenDayResetsAt: sevenDayAvailable ? (live?.sevenDayResetsAt ?? null) : null,
    planLabel: live?.planLabel ?? null,
    ...(live?.modelQuotas ? { modelQuotas: live.modelQuotas } : {}),
    liveCheckedAt: live?.liveCheckedAt ?? null,
    tokensToday,
    turnsToday: turnsDay,
    estimatedCostUsd,
    status,
    resetLabel,
  };
}

export function getEngineStatuses(
  dataDir: string,
  store?: { getSnapshot: () => import("@3pace/shared").AppBootstrapSnapshot },
): EngineAccountStatus[] {
  const stored = loadStoredEngines(dataDir);
  const storedAccounts = loadStoredEngineAccounts(dataDir);
  return ENGINE_META.map((meta) => {
    const cliPath = resolveEngineCliBinary(meta);
    const saved = stored.engines[meta.engine];
    const envKey = meta.engine === "openai" ? process.env.OPENAI_API_KEY : undefined;
    const customForEngine = storedAccounts.accounts.filter((a) => a.engine === meta.engine);
    const anyCustomKey = customForEngine.some((a) => Boolean(a.apiKey && a.apiKey.length > 0));
    const sysApiKeyConfigured = Boolean((saved?.apiKey && saved.apiKey.length > 0) || (envKey && envKey.length > 0));
    const apiKeyConfigured = sysApiKeyConfigured || anyCustomKey;
    const baseUrl = saved?.baseUrl ?? meta.defaultBaseUrl;
    const models = discoverModelsForEngine(meta.engine);
    const defaultModel =
      saved?.defaultModel ??
      (models.some((m) => m.id === meta.defaultModel) ? meta.defaultModel : (models[0]?.id ?? meta.defaultModel));
    const cliInstalled = Boolean(cliPath);
    const available = cliInstalled || apiKeyConfigured;

    const defaultId = `default_${meta.engine}`;
    const homeDir = os.homedir();
    const defaultAccount: EngineAccountProfile = {
      id: defaultId,
      engine: meta.engine,
      label: getDefaultAccountLabel(meta.engine, storedAccounts),
      profileDir: homeDir,
      apiKeyConfigured: sysApiKeyConfigured,
      baseUrl: baseUrl ?? null,
      defaultModel,
      isDefault: true,
      authenticated: cliInstalled || sysApiKeyConfigured,
      quota: computeQuotaForEngine(meta.engine, homeDir, defaultId, true, cliInstalled || sysApiKeyConfigured, store),
      createdAt: 0,
    };
    const rawAccounts: EngineAccountProfile[] = [
      defaultAccount,
      ...customForEngine.map((rec) => {
        const pub = toPublicAccountProfile(rec);
        pub.quota = computeQuotaForEngine(meta.engine, pub.profileDir, pub.id, false, Boolean(pub.authenticated || cliInstalled), store);
        return pub;
      }),
    ];
    const savedActive = storedAccounts.activeByEngine[meta.engine];
    const activeAccountId =
      savedActive && rawAccounts.some((a) => a.id === savedActive) ? savedActive : defaultAccount.id;
    const accounts: EngineAccountProfile[] = rawAccounts.map((acc) => ({
      ...acc,
      active: acc.id === activeAccountId,
    }));
    const activeProfile = accounts.find((a) => a.id === activeAccountId) ?? accounts[0]!;

    return {
      engine: meta.engine,
      label: meta.label,
      accountName: activeProfile.label,
      cliInstalled,
      cliPath,
      apiKeyConfigured,
      baseUrl,
      defaultModel,
      defaultModelLabel: formatModelDisplayName(defaultModel),
      models,
      accounts,
      activeAccountId,
      quota: activeProfile.quota ?? computeQuotaForEngine(meta.engine, homeDir, null, true, available, store),
      available,
    };
  });
}

export function resolveApiCredentials(dataDir: string, engine: AiEngineId): { apiKey: string; baseUrl: string; model: string } | null {
  const stored = loadStoredEngines(dataDir);
  const entry = stored.engines[engine] ?? stored.engines.openai;
  const apiKey = entry?.apiKey || (engine === "openai" ? process.env.OPENAI_API_KEY : undefined);
  if (!apiKey) return null;
  const meta = ENGINE_META.find((m) => m.engine === engine) ?? ENGINE_META[3]!;
  const baseUrl = (entry?.baseUrl || meta.defaultBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = entry?.defaultModel || meta.defaultModel;
  return { apiKey, baseUrl, model };
}
