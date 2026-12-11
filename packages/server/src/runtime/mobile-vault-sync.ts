import fs from "node:fs";
import path from "node:path";
import type { AiEngineId } from "@3pace/shared";
import {
  loadStoredEngineAccounts,
  loadStoredEngines,
  saveEngineConfig,
} from "../ai/engines.ts";
import { loadVaultKeys } from "./settings-store.ts";

export interface MobileVaultApiKeyEntry {
  provider: string;
  apiKey: string;
  baseUrl?: string;
  defaultModel?: string;
  label?: string;
  source?: "engines" | "engine_accounts" | "settings" | "vault" | "mobile";
  updatedAt?: number;
}

export interface MobileVaultDirectAppEntry {
  slug: string;
  token: string;
  accountLabel?: string;
  label?: string;
  verifiedAt?: number;
}

export interface MobileVaultComposioEntry {
  apiKey?: string;
  userId?: string;
  mcpUrl?: string;
  connectedApps?: Array<{
    id: string;
    appSlug: string;
    label: string;
    status: string;
  }>;
}

export interface MobileVaultMailAccountEntry {
  id: string;
  provider: string;
  label: string;
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  password: string;
}

export interface MobileCredentialVaultPayload {
  ok: true;
  updatedAt: number;
  offlineBackupDefault: true;
  apiKeys: Record<string, MobileVaultApiKeyEntry>;
  directApps: Record<string, MobileVaultDirectAppEntry>;
  composio: MobileVaultComposioEntry | null;
  mailAccounts: MobileVaultMailAccountEntry[];
}

export interface MobileCredentialVaultKeyPatch {
  provider?: string;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  label?: string;
}

export interface MobileCredentialVaultUpdateInput {
  provider?: string;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  label?: string;
  apiKeys?:
    | Record<string, string | MobileCredentialVaultKeyPatch>
    | Array<MobileCredentialVaultKeyPatch>;
}

const ENGINE_TO_PROVIDER: Partial<Record<AiEngineId, string>> = {
  openai: "openai",
  claude: "anthropic",
  gemini: "gemini",
  grok: "grok",
  deepseek: "deepseek",
  kimi: "kimi",
  qwen: "qwen",
  glm: "glm",
  local_openai: "custom",
};

const PROVIDER_TO_ENGINE: Record<string, AiEngineId> = {
  openai: "openai",
  anthropic: "claude",
  claude: "claude",
  gemini: "gemini",
  google: "gemini",
  grok: "grok",
  xai: "grok",
  deepseek: "deepseek",
  kimi: "kimi",
  moonshot: "kimi",
  qwen: "qwen",
  dashscope: "qwen",
  glm: "glm",
  zhipu: "glm",
};

const VAULT_KEY_NAME_TO_PROVIDER: Record<string, string> = {
  OPENAI_API_KEY: "openai",
  ANTHROPIC_API_KEY: "anthropic",
  CLAUDE_API_KEY: "anthropic",
  GEMINI_API_KEY: "gemini",
  GOOGLE_API_KEY: "gemini",
  XAI_API_KEY: "grok",
  GROK_API_KEY: "grok",
  DEEPSEEK_API_KEY: "deepseek",
  MOONSHOT_API_KEY: "kimi",
  KIMI_API_KEY: "kimi",
  DASHSCOPE_API_KEY: "qwen",
  QWEN_API_KEY: "qwen",
  ZHIPU_API_KEY: "glm",
  GLM_API_KEY: "glm",
  OPENROUTER_API_KEY: "openrouter",
};

function normalizeProviderId(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (clean === "claude") return "anthropic";
  if (clean === "google") return "gemini";
  if (clean === "xai") return "grok";
  if (clean === "moonshot") return "kimi";
  if (clean === "dashscope") return "qwen";
  if (clean === "zhipu") return "glm";
  return clean;
}

function readJsonFileSafe(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function writeJsonFileSecure(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort chmod on non-POSIX filesystems
  }
}

function extractApiKeysFromSettings(dataDir: string): Record<string, MobileVaultApiKeyEntry> {
  const out: Record<string, MobileVaultApiKeyEntry> = {};
  const parsed = readJsonFileSafe(path.join(dataDir, "settings.json"));
  if (!parsed || typeof parsed !== "object") return out;
  const root = parsed as Record<string, unknown>;

  const sources: unknown[] = [
    root.apiKeys,
    root.ai && typeof root.ai === "object" ? (root.ai as Record<string, unknown>).apiKeys : undefined,
  ];

  for (const src of sources) {
    if (!src || typeof src !== "object" || Array.isArray(src)) continue;
    for (const [rawKey, rawVal] of Object.entries(src as Record<string, unknown>)) {
      const provider = normalizeProviderId(rawKey);
      if (!provider) continue;
      if (typeof rawVal === "string" && rawVal.trim()) {
        out[provider] = {
          provider,
          apiKey: rawVal.trim(),
          source: "settings",
        };
      } else if (rawVal && typeof rawVal === "object") {
        const rec = rawVal as Record<string, unknown>;
        const apiKey = typeof rec.apiKey === "string" ? rec.apiKey.trim() : "";
        if (!apiKey) continue;
        const baseUrl = typeof rec.baseUrl === "string" && rec.baseUrl.trim() ? rec.baseUrl.trim().replace(/\/+$/, "") : undefined;
        const defaultModel = typeof rec.defaultModel === "string" && rec.defaultModel.trim() ? rec.defaultModel.trim() : undefined;
        const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : undefined;
        const updatedAt = typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : undefined;
        out[provider] = {
          provider,
          apiKey,
          ...(baseUrl ? { baseUrl } : {}),
          ...(defaultModel ? { defaultModel } : {}),
          ...(label ? { label } : {}),
          ...(updatedAt !== undefined ? { updatedAt } : {}),
          source: "settings",
        };
      }
    }
  }

  return out;
}

function readDirectAppsCredentials(dataDir: string): Record<string, MobileVaultDirectAppEntry> {
  const out: Record<string, MobileVaultDirectAppEntry> = {};
  const parsed = readJsonFileSafe(path.join(dataDir, "direct-apps.json"));
  if (!parsed || typeof parsed !== "object") return out;
  const apps = (parsed as { apps?: unknown }).apps;
  if (!apps || typeof apps !== "object" || Array.isArray(apps)) return out;

  for (const [slug, rawRec] of Object.entries(apps as Record<string, unknown>)) {
    if (!rawRec || typeof rawRec !== "object") continue;
    const rec = rawRec as Record<string, unknown>;
    const token = typeof rec.token === "string" ? rec.token.trim() : "";
    if (!token) continue;
    out[slug] = {
      slug,
      token,
      ...(typeof rec.accountLabel === "string" && rec.accountLabel.trim() ? { accountLabel: rec.accountLabel.trim() } : {}),
      ...(typeof rec.label === "string" && rec.label.trim() ? { label: rec.label.trim() } : {}),
      ...(typeof rec.verifiedAt === "number" && Number.isFinite(rec.verifiedAt) ? { verifiedAt: rec.verifiedAt } : {}),
    };
  }
  return out;
}

function readComposioCredentials(dataDir: string): MobileVaultComposioEntry | null {
  const parsed = readJsonFileSafe(path.join(dataDir, "composio.json"));
  if (!parsed || typeof parsed !== "object") return null;
  const rec = parsed as Record<string, unknown>;
  const apiKey = typeof rec.apiKey === "string" && rec.apiKey.trim() ? rec.apiKey.trim() : undefined;
  const userId = typeof rec.userId === "string" && rec.userId.trim() ? rec.userId.trim() : undefined;
  const mcpUrl = typeof rec.mcpUrl === "string" && rec.mcpUrl.trim() ? rec.mcpUrl.trim() : undefined;
  const rawSlots = Array.isArray(rec.accountSlots) ? rec.accountSlots : [];
  const connectedApps: NonNullable<MobileVaultComposioEntry["connectedApps"]> = [];
  for (const item of rawSlots) {
    if (!item || typeof item !== "object") continue;
    const slot = item as Record<string, unknown>;
    const id = typeof slot.id === "string" ? slot.id.trim() : "";
    const appSlug = typeof slot.appSlug === "string" ? slot.appSlug.trim() : "";
    if (!id || !appSlug) continue;
    connectedApps.push({
      id,
      appSlug,
      label: typeof slot.label === "string" && slot.label.trim() ? slot.label.trim() : appSlug,
      status: typeof slot.status === "string" ? slot.status : "pending",
    });
  }
  if (!apiKey && !mcpUrl && connectedApps.length === 0) {
    return null;
  }
  return {
    ...(apiKey ? { apiKey } : {}),
    ...(userId ? { userId } : {}),
    ...(mcpUrl ? { mcpUrl } : {}),
    ...(connectedApps.length > 0 ? { connectedApps } : {}),
  };
}

function readMailHubCredentials(dataDir: string): MobileVaultMailAccountEntry[] {
  const candidates = [
    path.join(dataDir, "mail-hub", "accounts.json"),
    path.join(dataDir, "mail-hub", "mail-hub.json"),
    path.join(dataDir, "mail-hub-accounts.json"),
  ];
  const out: MobileVaultMailAccountEntry[] = [];
  const seen = new Set<string>();

  for (const filePath of candidates) {
    const parsed = readJsonFileSafe(filePath);
    if (!parsed) continue;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { accounts?: unknown }).accounts)
        ? (parsed as { accounts: unknown[] }).accounts
        : [];

    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const email = typeof rec.email === "string" ? rec.email.trim() : "";
      if (!email) continue;
      const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : email.toLowerCase();
      const dedupeKey = `${id}::${email.toLowerCase()}`;
      if (seen.has(dedupeKey) || seen.has(email.toLowerCase())) continue;
      seen.add(dedupeKey);
      seen.add(email.toLowerCase());
      out.push({
        id,
        provider: typeof rec.provider === "string" && rec.provider.trim() ? rec.provider.trim() : "custom",
        label: typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : email,
        email,
        imapHost: typeof rec.imapHost === "string" ? rec.imapHost.trim() : "",
        imapPort: typeof rec.imapPort === "number" && Number.isFinite(rec.imapPort) ? rec.imapPort : 993,
        smtpHost: typeof rec.smtpHost === "string" ? rec.smtpHost.trim() : "",
        smtpPort: typeof rec.smtpPort === "number" && Number.isFinite(rec.smtpPort) ? rec.smtpPort : 465,
        password: typeof rec.password === "string" ? rec.password : "",
      });
    }
  }

  return out;
}

export function readMobileCredentialVault(dataDir: string): MobileCredentialVaultPayload {
  const apiKeys: Record<string, MobileVaultApiKeyEntry> = {};

  // 1. Lowest priority: vault.json generic named secrets
  const vaultKeys = loadVaultKeys(dataDir);
  for (const vk of vaultKeys) {
    const provider = VAULT_KEY_NAME_TO_PROVIDER[vk.name.trim().toUpperCase()];
    if (!provider || !vk.value?.trim()) continue;
    apiKeys[provider] = {
      provider,
      apiKey: vk.value.trim(),
      label: vk.name.trim(),
      source: "vault",
      updatedAt: vk.updatedAt,
    };
  }

  // 2. settings.json apiKeys (supports openrouter, custom OpenAI-compatible, etc.)
  const fromSettings = extractApiKeysFromSettings(dataDir);
  for (const [provider, entry] of Object.entries(fromSettings)) {
    apiKeys[provider] = { ...(apiKeys[provider] ?? {}), ...entry };
  }

  // 3. engines.json stored engine entries
  const storedEngines = loadStoredEngines(dataDir);
  for (const [engineId, entry] of Object.entries(storedEngines.engines ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    const apiKey = typeof entry.apiKey === "string" ? entry.apiKey.trim() : "";
    if (!apiKey) continue;
    const provider = ENGINE_TO_PROVIDER[engineId as AiEngineId] ?? normalizeProviderId(engineId);
    if (!provider) continue;
    apiKeys[provider] = {
      ...(apiKeys[provider] ?? {}),
      provider,
      apiKey,
      ...(entry.baseUrl?.trim() ? { baseUrl: entry.baseUrl.trim().replace(/\/+$/, "") } : {}),
      ...(entry.defaultModel?.trim() ? { defaultModel: entry.defaultModel.trim() } : {}),
      source: "engines",
    };
  }

  // 4. engine-accounts.json (prefer active account per engine if it carries an apiKey)
  const storedAccounts = loadStoredEngineAccounts(dataDir);
  const activeMap = storedAccounts.activeByEngine ?? {};
  for (const account of storedAccounts.accounts ?? []) {
    const apiKey = typeof account.apiKey === "string" ? account.apiKey.trim() : "";
    if (!apiKey) continue;
    const provider = ENGINE_TO_PROVIDER[account.engine] ?? normalizeProviderId(account.engine);
    if (!provider) continue;
    const isActive = activeMap[account.engine] === account.id;
    if (!apiKeys[provider] || isActive) {
      apiKeys[provider] = {
        ...(apiKeys[provider] ?? {}),
        provider,
        apiKey,
        ...(account.label?.trim() ? { label: account.label.trim() } : {}),
        source: "engine_accounts",
      };
    }
  }

  return {
    ok: true,
    updatedAt: Date.now(),
    offlineBackupDefault: true,
    apiKeys,
    directApps: readDirectAppsCredentials(dataDir),
    composio: readComposioCredentials(dataDir),
    mailAccounts: readMailHubCredentials(dataDir),
  };
}

function normalizeUpdateEntries(input: MobileCredentialVaultUpdateInput): MobileVaultApiKeyEntry[] {
  const out: MobileVaultApiKeyEntry[] = [];
  const pushEntry = (rawProvider: string | undefined, entry: MobileCredentialVaultKeyPatch | string) => {
    const provider = normalizeProviderId(rawProvider ?? (typeof entry === "object" ? entry.provider ?? "" : ""));
    if (!provider) return;
    if (typeof entry === "string") {
      const apiKey = entry.trim();
      if (!apiKey) return;
      out.push({ provider, apiKey, source: "mobile", updatedAt: Date.now() });
      return;
    }
    const apiKey = typeof entry.apiKey === "string" ? entry.apiKey.trim() : "";
    if (!apiKey) return;
    const baseUrl =
      typeof entry.baseUrl === "string" && entry.baseUrl.trim()
        ? entry.baseUrl.trim().replace(/\/+$/, "")
        : undefined;
    const defaultModel =
      typeof entry.defaultModel === "string" && entry.defaultModel.trim()
        ? entry.defaultModel.trim()
        : undefined;
    const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined;
    out.push({
      provider,
      apiKey,
      ...(baseUrl ? { baseUrl } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(label ? { label } : {}),
      source: "mobile",
      updatedAt: Date.now(),
    });
  };

  if (typeof input.provider === "string" && typeof input.apiKey === "string") {
    pushEntry(input.provider, {
      provider: input.provider,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      defaultModel: input.defaultModel,
      label: input.label,
    });
  }

  if (Array.isArray(input.apiKeys)) {
    for (const item of input.apiKeys) {
      if (item && typeof item === "object") {
        pushEntry(item.provider, item);
      }
    }
  } else if (input.apiKeys && typeof input.apiKeys === "object") {
    for (const [provider, val] of Object.entries(input.apiKeys)) {
      if (typeof val === "string" || (val && typeof val === "object")) {
        pushEntry(provider, val);
      }
    }
  }

  return out;
}

export function mergeMobileCredentialVaultUpdate(
  dataDir: string,
  input: MobileCredentialVaultUpdateInput,
): { ok: true; updatedProviders: string[]; vault: MobileCredentialVaultPayload } {
  const entries = normalizeUpdateEntries(input);
  const updatedProviders: string[] = [];

  if (entries.length === 0) {
    return {
      ok: true,
      updatedProviders,
      vault: readMobileCredentialVault(dataDir),
    };
  }

  // Merge into settings.json (preserving all unrelated fields)
  const settingsFile = path.join(dataDir, "settings.json");
  const existingSettingsRaw = readJsonFileSafe(settingsFile);
  const nextSettings: Record<string, unknown> =
    existingSettingsRaw && typeof existingSettingsRaw === "object" && !Array.isArray(existingSettingsRaw)
      ? { ...(existingSettingsRaw as Record<string, unknown>) }
      : {};
  const existingApiKeys =
    nextSettings.apiKeys && typeof nextSettings.apiKeys === "object" && !Array.isArray(nextSettings.apiKeys)
      ? { ...(nextSettings.apiKeys as Record<string, unknown>) }
      : {};

  // Also check if engine-accounts.json has active accounts for any updated engine
  const engineAccountsFile = path.join(dataDir, "engine-accounts.json");
  const storedAccounts = loadStoredEngineAccounts(dataDir);
  let engineAccountsDirty = false;

  for (const entry of entries) {
    const prevSetting =
      existingApiKeys[entry.provider] && typeof existingApiKeys[entry.provider] === "object"
        ? (existingApiKeys[entry.provider] as Record<string, unknown>)
        : {};
    existingApiKeys[entry.provider] = {
      ...prevSetting,
      provider: entry.provider,
      apiKey: entry.apiKey,
      ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
      ...(entry.defaultModel ? { defaultModel: entry.defaultModel } : {}),
      ...(entry.label ? { label: entry.label } : {}),
      updatedAt: entry.updatedAt ?? Date.now(),
    };

    const mappedEngine = PROVIDER_TO_ENGINE[entry.provider];
    if (mappedEngine) {
      saveEngineConfig(dataDir, {
        engine: mappedEngine,
        apiKey: entry.apiKey,
        ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
        ...(entry.defaultModel ? { defaultModel: entry.defaultModel } : {}),
      });

      const activeId = storedAccounts.activeByEngine?.[mappedEngine];
      if (activeId) {
        const activeIdx = storedAccounts.accounts.findIndex(
          (a) => a.id === activeId && a.engine === mappedEngine && typeof a.apiKey === "string",
        );
        if (activeIdx >= 0) {
          storedAccounts.accounts[activeIdx] = {
            ...storedAccounts.accounts[activeIdx]!,
            apiKey: entry.apiKey,
          };
          engineAccountsDirty = true;
        }
      }
    }

    if (!updatedProviders.includes(entry.provider)) {
      updatedProviders.push(entry.provider);
    }
  }

  nextSettings.apiKeys = existingApiKeys;
  writeJsonFileSecure(settingsFile, nextSettings);

  if (engineAccountsDirty) {
    writeJsonFileSecure(engineAccountsFile, storedAccounts);
  }

  return {
    ok: true,
    updatedProviders,
    vault: readMobileCredentialVault(dataDir),
  };
}
