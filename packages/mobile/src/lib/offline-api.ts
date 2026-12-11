export interface MobileVaultApiKeyEntry {
  provider: string;
  apiKey: string;
  baseUrl?: string;
  defaultModel?: string;
  label?: string;
  source?: string;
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

export interface MobileCredentialVaultState {
  version: 1;
  updatedAt: number | null;
  lastSyncedAt: number | null;
  lastSyncedBaseUrl: string | null;
  apiKeys: Record<string, MobileVaultApiKeyEntry>;
  directApps: Record<string, MobileVaultDirectAppEntry>;
  composio: MobileVaultComposioEntry | null;
  mailAccounts: MobileVaultMailAccountEntry[];
}

export interface MobileCredentialVaultSyncResult {
  ok: boolean;
  skipped?: boolean;
  updatedAt?: number;
  apiKeyCount?: number;
  directAppCount?: number;
  mailAccountCount?: number;
  error?: string;
}

export interface OfflineVaultSummary {
  offlineBackupEnabled: boolean;
  lastSyncedAt: number | null;
  lastSyncedBaseUrl: string | null;
  apiKeyProviders: string[];
  apiKeyCount: number;
  directAppCount: number;
  composioConfigured: boolean;
  mailAccountCount: number;
  hasOfflineChatCapability: boolean;
  preferredProvider: string | null;
}

export interface OfflineDirectChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface OfflineDirectChatInput {
  messages: OfflineDirectChatMessage[];
  model?: string;
  provider?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface OfflineDirectChatResult {
  ok: boolean;
  content?: string;
  provider?: string;
  model?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  error?: string;
}

export interface OfflineProviderPreset {
  id: string;
  label: string;
  kind: "openai_compat" | "anthropic" | "gemini";
  defaultBaseUrl: string;
  defaultModel: string;
}

export const OFFLINE_PROVIDER_PRESETS: readonly OfflineProviderPreset[] = [
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    kind: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1/messages",
    defaultModel: "claude-sonnet-4-5",
  },
  {
    id: "openai",
    label: "OpenAI",
    kind: "openai_compat",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    kind: "gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/models",
    defaultModel: "gemini-2.5-flash",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    kind: "openai_compat",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "openai_compat",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
  },
  {
    id: "grok",
    label: "Grok (xAI)",
    kind: "openai_compat",
    defaultBaseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-3-mini",
  },
  {
    id: "kimi",
    label: "Kimi (Moonshot)",
    kind: "openai_compat",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
  },
  {
    id: "qwen",
    label: "Qwen (DashScope)",
    kind: "openai_compat",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
  },
  {
    id: "glm",
    label: "GLM (智谱)",
    kind: "openai_compat",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
  },
  {
    id: "custom",
    label: "自定义 OpenAI 兼容",
    kind: "openai_compat",
    defaultBaseUrl: "",
    defaultModel: "gpt-4o-mini",
  },
];

const PRESET_BY_ID = new Map<string, OfflineProviderPreset>(
  OFFLINE_PROVIDER_PRESETS.map((p) => [p.id, p]),
);

const VAULT_STORAGE_KEY = "3pace_mobile_credential_vault_v1";
const OFFLINE_BACKUP_ENABLED_KEY = "3pace_mobile_offline_backup_enabled_v1";
export const OFFLINE_VAULT_CHANGED_EVENT = "3pace:offline-vault-changed";

interface CapacitorPreferencesLike {
  get?: (options: { key: string }) => Promise<{ value: string | null }>;
  set?: (options: { key: string; value: string }) => Promise<void>;
  remove?: (options: { key: string }) => Promise<void>;
}

function getCapacitorPreferences(): CapacitorPreferencesLike | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as {
    Capacitor?: {
      Plugins?: {
        Preferences?: CapacitorPreferencesLike;
        Storage?: CapacitorPreferencesLike;
      };
    };
  }).Capacitor;
  return cap?.Plugins?.Preferences ?? cap?.Plugins?.Storage ?? null;
}

function mirrorToNativeStorage(key: string, value: string | null): void {
  const prefs = getCapacitorPreferences();
  if (!prefs) return;
  try {
    if (value === null) {
      void prefs.remove?.({ key }).catch(() => {});
    } else {
      void prefs.set?.({ key, value }).catch(() => {});
    }
  } catch {
    // Ignore native storage bridge failures
  }
}

function emitVaultChanged(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(OFFLINE_VAULT_CHANGED_EVENT));
  } catch {
    // Ignore
  }
}

function emptyVaultState(): MobileCredentialVaultState {
  return {
    version: 1,
    updatedAt: null,
    lastSyncedAt: null,
    lastSyncedBaseUrl: null,
    apiKeys: {},
    directApps: {},
    composio: null,
    mailAccounts: [],
  };
}

export function normalizeOfflineProviderId(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (clean === "claude") return "anthropic";
  if (clean === "google") return "gemini";
  if (clean === "xai") return "grok";
  if (clean === "moonshot") return "kimi";
  if (clean === "dashscope") return "qwen";
  if (clean === "zhipu") return "glm";
  return clean;
}

export function isOfflineBackupEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(OFFLINE_BACKUP_ENABLED_KEY);
    if (raw === null) return true; // Enabled by default
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function setOfflineBackupEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  const serialized = enabled ? "1" : "0";
  try {
    window.localStorage.setItem(OFFLINE_BACKUP_ENABLED_KEY, serialized);
  } catch {
    // Ignore storage quota errors
  }
  mirrorToNativeStorage(OFFLINE_BACKUP_ENABLED_KEY, serialized);
  emitVaultChanged();
}

export function getStoredCredentialVault(): MobileCredentialVaultState {
  if (typeof window === "undefined") return emptyVaultState();
  try {
    const raw = window.localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) return emptyVaultState();
    const parsed = JSON.parse(raw) as Partial<MobileCredentialVaultState>;
    if (!parsed || typeof parsed !== "object") return emptyVaultState();
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : null,
      lastSyncedAt: typeof parsed.lastSyncedAt === "number" ? parsed.lastSyncedAt : null,
      lastSyncedBaseUrl: typeof parsed.lastSyncedBaseUrl === "string" ? parsed.lastSyncedBaseUrl : null,
      apiKeys: parsed.apiKeys && typeof parsed.apiKeys === "object" ? parsed.apiKeys : {},
      directApps: parsed.directApps && typeof parsed.directApps === "object" ? parsed.directApps : {},
      composio: parsed.composio && typeof parsed.composio === "object" ? parsed.composio : null,
      mailAccounts: Array.isArray(parsed.mailAccounts) ? parsed.mailAccounts : [],
    };
  } catch {
    return emptyVaultState();
  }
}

function saveStoredCredentialVault(next: MobileCredentialVaultState): void {
  if (typeof window === "undefined") return;
  const serialized = JSON.stringify(next);
  try {
    window.localStorage.setItem(VAULT_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota errors
  }
  mirrorToNativeStorage(VAULT_STORAGE_KEY, serialized);
  emitVaultChanged();
}

export async function hydrateOfflineVaultFromNativeStorage(): Promise<void> {
  if (typeof window === "undefined") return;
  const prefs = getCapacitorPreferences();
  if (!prefs?.get) return;
  try {
    if (!window.localStorage.getItem(OFFLINE_BACKUP_ENABLED_KEY)) {
      const enabledRes = await prefs.get({ key: OFFLINE_BACKUP_ENABLED_KEY });
      if (enabledRes?.value !== null && enabledRes?.value !== undefined) {
        window.localStorage.setItem(OFFLINE_BACKUP_ENABLED_KEY, enabledRes.value);
      }
    }
    if (!window.localStorage.getItem(VAULT_STORAGE_KEY)) {
      const vaultRes = await prefs.get({ key: VAULT_STORAGE_KEY });
      if (vaultRes?.value) {
        window.localStorage.setItem(VAULT_STORAGE_KEY, vaultRes.value);
        emitVaultChanged();
      }
    }
  } catch {
    // Ignore hydration errors
  }
}

function inferProviderFromModel(model?: string): string | null {
  const m = (model ?? "").trim().toLowerCase();
  if (!m) return null;
  if (m.includes("claude")) return "anthropic";
  if (m.includes("gemini")) return "gemini";
  if (m.includes("deepseek")) return "deepseek";
  if (m.includes("grok")) return "grok";
  if (m.includes("kimi") || m.includes("moonshot")) return "kimi";
  if (m.includes("qwen")) return "qwen";
  if (m.includes("glm")) return "glm";
  if (m.includes("/")) return "openrouter";
  if (m.startsWith("gpt-") || m.startsWith("o1") || m.startsWith("o3") || m.startsWith("o4")) {
    return "openai";
  }
  return null;
}

export function selectBestOfflineProvider(
  preferredProvider?: string,
  requestedModel?: string,
): { provider: string; entry: MobileVaultApiKeyEntry } | null {
  const vault = getStoredCredentialVault();
  const entries = vault.apiKeys;

  const tryPick = (raw?: string | null) => {
    if (!raw) return null;
    const key = normalizeOfflineProviderId(raw);
    const hit = entries[key];
    if (hit && typeof hit.apiKey === "string" && hit.apiKey.trim()) {
      if (key === "custom" && !hit.baseUrl?.trim()) return null;
      return { provider: key, entry: hit };
    }
    return null;
  };

  const directHit = tryPick(preferredProvider);
  if (directHit) return directHit;

  const modelHit = tryPick(inferProviderFromModel(requestedModel));
  if (modelHit) return modelHit;

  const priorityOrder = [
    "anthropic",
    "openai",
    "gemini",
    "deepseek",
    "openrouter",
    "grok",
    "kimi",
    "qwen",
    "glm",
    "custom",
  ];
  for (const id of priorityOrder) {
    const picked = tryPick(id);
    if (picked) return picked;
  }

  for (const [provider, entry] of Object.entries(entries)) {
    if (entry?.apiKey?.trim()) {
      return { provider, entry };
    }
  }
  return null;
}

export function getOfflineVaultSummary(): OfflineVaultSummary {
  const enabled = isOfflineBackupEnabled();
  const vault = getStoredCredentialVault();
  const apiKeyProviders = Object.entries(vault.apiKeys)
    .filter(([, entry]) => Boolean(entry?.apiKey?.trim()))
    .map(([provider]) => provider);
  const best = selectBestOfflineProvider();

  return {
    offlineBackupEnabled: enabled,
    lastSyncedAt: vault.lastSyncedAt,
    lastSyncedBaseUrl: vault.lastSyncedBaseUrl,
    apiKeyProviders,
    apiKeyCount: apiKeyProviders.length,
    directAppCount: Object.keys(vault.directApps).length,
    composioConfigured: Boolean(vault.composio?.apiKey || vault.composio?.mcpUrl),
    mailAccountCount: vault.mailAccounts.length,
    hasOfflineChatCapability: Boolean(best),
    preferredProvider: best?.provider ?? null,
  };
}

export async function syncCredentialVaultFromMac(
  apiBase: string,
  headers?: Record<string, string>,
): Promise<MobileCredentialVaultSyncResult> {
  if (!isOfflineBackupEnabled()) {
    return { ok: true, skipped: true };
  }
  const cleanBase = (apiBase ?? "").trim().replace(/\/+$/, "");
  const targetUrl = cleanBase ? `${cleanBase}/api/mobile/credential-vault` : "/api/mobile/credential-vault";

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 10_000) : null;

  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        "Content-Type": "application/json",
        ...(headers ?? {}),
      },
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      updatedAt?: number;
      apiKeys?: Record<string, MobileVaultApiKeyEntry>;
      directApps?: Record<string, MobileVaultDirectAppEntry>;
      composio?: MobileVaultComposioEntry | null;
      mailAccounts?: MobileVaultMailAccountEntry[];
      error?: string;
    } | null;

    if (!data || data.ok === false) {
      return { ok: false, error: data?.error ?? "同步凭证库失败" };
    }

    const current = getStoredCredentialVault();
    const mergedApiKeys: Record<string, MobileVaultApiKeyEntry> = { ...current.apiKeys };
    if (data.apiKeys && typeof data.apiKeys === "object") {
      for (const [rawProvider, entry] of Object.entries(data.apiKeys)) {
        const provider = normalizeOfflineProviderId(rawProvider);
        if (!provider || !entry || typeof entry.apiKey !== "string" || !entry.apiKey.trim()) continue;
        mergedApiKeys[provider] = {
          ...mergedApiKeys[provider],
          ...entry,
          provider,
          apiKey: entry.apiKey.trim(),
        };
      }
    }

    const now = Date.now();
    const nextVault: MobileCredentialVaultState = {
      version: 1,
      updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : now,
      lastSyncedAt: now,
      lastSyncedBaseUrl: cleanBase || current.lastSyncedBaseUrl,
      apiKeys: mergedApiKeys,
      directApps:
        data.directApps && typeof data.directApps === "object" ? data.directApps : current.directApps,
      composio: data.composio !== undefined ? data.composio : current.composio,
      mailAccounts: Array.isArray(data.mailAccounts) ? data.mailAccounts : current.mailAccounts,
    };

    saveStoredCredentialVault(nextVault);

    return {
      ok: true,
      updatedAt: nextVault.updatedAt ?? now,
      apiKeyCount: Object.keys(nextVault.apiKeys).length,
      directAppCount: Object.keys(nextVault.directApps).length,
      mailAccountCount: nextVault.mailAccounts.length,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "无法连接到 Mac 同步凭证",
    };
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

export async function saveLocalApiKey(
  provider: string,
  apiKey: string,
  baseUrl?: string,
  options?: {
    defaultModel?: string;
    label?: string;
    apiBase?: string;
    headers?: Record<string, string>;
  },
): Promise<{ ok: boolean; syncedToMac: boolean; error?: string }> {
  const normalizedProvider = normalizeOfflineProviderId(provider);
  const trimmedKey = apiKey.trim();
  const trimmedBaseUrl = baseUrl?.trim().replace(/\/+$/, "") || undefined;
  const trimmedModel = options?.defaultModel?.trim() || undefined;
  const trimmedLabel = options?.label?.trim() || undefined;

  if (!normalizedProvider || !trimmedKey) {
    return { ok: false, syncedToMac: false, error: "提供商名称和 API Key 不能为空" };
  }

  const current = getStoredCredentialVault();
  const now = Date.now();
  const nextEntry: MobileVaultApiKeyEntry = {
    ...(current.apiKeys[normalizedProvider] ?? {}),
    provider: normalizedProvider,
    apiKey: trimmedKey,
    ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
    ...(trimmedModel ? { defaultModel: trimmedModel } : {}),
    ...(trimmedLabel ? { label: trimmedLabel } : {}),
    source: "mobile",
    updatedAt: now,
  };

  saveStoredCredentialVault({
    ...current,
    updatedAt: now,
    apiKeys: {
      ...current.apiKeys,
      [normalizedProvider]: nextEntry,
    },
  });

  const targetBase = (options?.apiBase ?? current.lastSyncedBaseUrl ?? "").trim().replace(/\/+$/, "");
  if (!targetBase) {
    return { ok: true, syncedToMac: false };
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 8_000) : null;
  try {
    const res = await fetch(`${targetBase}/api/mobile/credential-vault`, {
      method: "PUT",
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
      body: JSON.stringify({
        apiKeys: {
          [normalizedProvider]: {
            provider: normalizedProvider,
            apiKey: trimmedKey,
            ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
            ...(trimmedModel ? { defaultModel: trimmedModel } : {}),
            ...(trimmedLabel ? { label: trimmedLabel } : {}),
          },
        },
      }),
    });
    return { ok: true, syncedToMac: res.ok };
  } catch {
    return { ok: true, syncedToMac: false };
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

export function removeLocalApiKey(provider: string): void {
  const normalized = normalizeOfflineProviderId(provider);
  if (!normalized) return;
  const current = getStoredCredentialVault();
  if (!current.apiKeys[normalized]) return;
  const nextKeys = { ...current.apiKeys };
  delete nextKeys[normalized];
  saveStoredCredentialVault({
    ...current,
    updatedAt: Date.now(),
    apiKeys: nextKeys,
  });
}

function buildSystemAndChatMessages(
  messages: OfflineDirectChatMessage[],
  systemPrompt?: string,
): { system: string; chatMessages: Array<{ role: "user" | "assistant"; content: string }> } {
  const sysParts: string[] = [];
  if (systemPrompt?.trim()) sysParts.push(systemPrompt.trim());
  const chatMessages: Array<{ role: "user" | "assistant"; content: string }> = [];

  for (const m of messages) {
    const content = typeof m.content === "string" ? m.content : "";
    if (!content.trim()) continue;
    if (m.role === "system") {
      sysParts.push(content.trim());
    } else {
      chatMessages.push({
        role: m.role === "assistant" ? "assistant" : "user",
        content,
      });
    }
  }

  return {
    system: sysParts.join("\n\n"),
    chatMessages,
  };
}

async function callAnthropicDirect(
  entry: MobileVaultApiKeyEntry,
  model: string,
  messages: OfflineDirectChatMessage[],
  systemPrompt: string | undefined,
  temperature: number | undefined,
  maxTokens: number | undefined,
  signal: AbortSignal | undefined,
): Promise<OfflineDirectChatResult> {
  const { system, chatMessages } = buildSystemAndChatMessages(messages, systemPrompt);
  const endpoint = entry.baseUrl?.trim()
    ? entry.baseUrl.endsWith("/messages")
      ? entry.baseUrl
      : `${entry.baseUrl.replace(/\/+$/, "")}/v1/messages`
    : "https://api.anthropic.com/v1/messages";

  const res = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": entry.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens ?? 2048,
      ...(typeof temperature === "number" ? { temperature } : {}),
      ...(system ? { system } : {}),
      messages: chatMessages.length > 0 ? chatMessages : [{ role: "user", content: "Hello" }],
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
    error?: { message?: string } | string;
  } | null;

  if (!res.ok || !payload) {
    const errMsg =
      typeof payload?.error === "string"
        ? payload.error
        : payload?.error?.message ?? `Anthropic API HTTP ${res.status}`;
    return { ok: false, provider: "anthropic", model, error: errMsg };
  }

  const text = (payload.content ?? [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("");

  const inputTokens = payload.usage?.input_tokens;
  const outputTokens = payload.usage?.output_tokens;
  return {
    ok: true,
    provider: "anthropic",
    model,
    content: text,
    usage: {
      inputTokens,
      outputTokens,
      totalTokens:
        typeof inputTokens === "number" && typeof outputTokens === "number"
          ? inputTokens + outputTokens
          : undefined,
    },
  };
}

async function callGeminiDirect(
  entry: MobileVaultApiKeyEntry,
  model: string,
  messages: OfflineDirectChatMessage[],
  systemPrompt: string | undefined,
  temperature: number | undefined,
  maxTokens: number | undefined,
  signal: AbortSignal | undefined,
): Promise<OfflineDirectChatResult> {
  const { system, chatMessages } = buildSystemAndChatMessages(messages, systemPrompt);
  const cleanModel = model.replace(/^models\//i, "");
  const baseRoot = entry.baseUrl?.trim()
    ? entry.baseUrl.replace(/\/+$/, "")
    : "https://generativelanguage.googleapis.com/v1beta/models";
  const endpoint = `${baseRoot}/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(entry.apiKey)}`;

  const contents = (chatMessages.length > 0 ? chatMessages : [{ role: "user" as const, content: "Hello" }]).map(
    (m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }),
  );

  const res = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents,
      generationConfig: {
        ...(typeof temperature === "number" ? { temperature } : {}),
        ...(typeof maxTokens === "number" ? { maxOutputTokens: maxTokens } : {}),
      },
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
    error?: { message?: string } | string;
  } | null;

  if (!res.ok || !payload) {
    const errMsg =
      typeof payload?.error === "string"
        ? payload.error
        : payload?.error?.message ?? `Gemini API HTTP ${res.status}`;
    return { ok: false, provider: "gemini", model: cleanModel, error: errMsg };
  }

  const text = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((p) => (typeof p?.text === "string" ? p.text : ""))
    .join("");

  return {
    ok: true,
    provider: "gemini",
    model: cleanModel,
    content: text,
    usage: {
      inputTokens: payload.usageMetadata?.promptTokenCount,
      outputTokens: payload.usageMetadata?.candidatesTokenCount,
      totalTokens: payload.usageMetadata?.totalTokenCount,
    },
  };
}

async function callOpenAiCompatDirect(
  provider: string,
  entry: MobileVaultApiKeyEntry,
  model: string,
  messages: OfflineDirectChatMessage[],
  systemPrompt: string | undefined,
  temperature: number | undefined,
  maxTokens: number | undefined,
  signal: AbortSignal | undefined,
): Promise<OfflineDirectChatResult> {
  const preset = PRESET_BY_ID.get(provider);
  const rawBase = (entry.baseUrl?.trim() || preset?.defaultBaseUrl || "https://api.openai.com/v1").replace(
    /\/+$/,
    "",
  );
  const endpoint = rawBase.endsWith("/chat/completions") ? rawBase : `${rawBase}/chat/completions`;

  const allMessages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];
  if (systemPrompt?.trim()) {
    allMessages.push({ role: "system", content: systemPrompt.trim() });
  }
  for (const m of messages) {
    if (typeof m.content === "string" && m.content.trim()) {
      allMessages.push({ role: m.role, content: m.content });
    }
  }

  const res = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${entry.apiKey}`,
      ...(provider === "openrouter" ? { "X-Title": "3pace Mobile Offline" } : {}),
    },
    body: JSON.stringify({
      model,
      messages: allMessages.length > 0 ? allMessages : [{ role: "user", content: "Hello" }],
      ...(typeof temperature === "number" ? { temperature } : {}),
      ...(typeof maxTokens === "number" ? { max_tokens: maxTokens } : {}),
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    error?: { message?: string } | string;
  } | null;

  if (!res.ok || !payload) {
    const errMsg =
      typeof payload?.error === "string"
        ? payload.error
        : payload?.error?.message ?? `${provider} API HTTP ${res.status}`;
    return { ok: false, provider, model, error: errMsg };
  }

  const rawContent = payload.choices?.[0]?.message?.content;
  const content =
    typeof rawContent === "string"
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
        : "";

  return {
    ok: true,
    provider,
    model,
    content,
    usage: {
      inputTokens: payload.usage?.prompt_tokens,
      outputTokens: payload.usage?.completion_tokens,
      totalTokens: payload.usage?.total_tokens,
    },
  };
}

export async function sendOfflineDirectChat(
  input: OfflineDirectChatInput,
): Promise<OfflineDirectChatResult> {
  const picked = selectBestOfflineProvider(input.provider, input.model);
  if (!picked) {
    return {
      ok: false,
      error: "本地离线凭证库中暂无可用的 API Key，请先连接 Mac 同步或手动添加 API Key",
    };
  }

  const { provider, entry } = picked;
  const preset = PRESET_BY_ID.get(provider);
  const model =
    input.model?.trim() ||
    entry.defaultModel?.trim() ||
    preset?.defaultModel ||
    "gpt-4o-mini";

  try {
    if (provider === "anthropic" || preset?.kind === "anthropic") {
      return await callAnthropicDirect(
        entry,
        model,
        input.messages,
        input.systemPrompt,
        input.temperature,
        input.maxTokens,
        input.signal,
      );
    }
    if (provider === "gemini" || preset?.kind === "gemini") {
      return await callGeminiDirect(
        entry,
        model,
        input.messages,
        input.systemPrompt,
        input.temperature,
        input.maxTokens,
        input.signal,
      );
    }
    return await callOpenAiCompatDirect(
      provider,
      entry,
      model,
      input.messages,
      input.systemPrompt,
      input.temperature,
      input.maxTokens,
      input.signal,
    );
  } catch (err) {
    return {
      ok: false,
      provider,
      model,
      error: err instanceof Error ? err.message : "离线直连请求失败",
    };
  }
}
