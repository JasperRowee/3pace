import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type DirectAppSlug =
  | "mail_native"
  | "github"
  | "linear"
  | "notion"
  | "cloudflare"
  | "vercel"
  | "stripe";

export type DirectAppSource = "token" | "cli" | "imap" | null;

export interface DirectAppAccountSummary {
  id?: string;
  email: string;
  provider: string;
  label?: string;
}

export interface DirectAppStatusItem {
  slug: DirectAppSlug;
  name: string;
  subtitle: string;
  description: string;
  authKind: "token" | "imap";
  iconSlug: string;
  tokenPlaceholder?: string;
  tokenHelpUrl?: string;
  tokenHelpHint?: string;
  connected: boolean;
  source: DirectAppSource;
  accountLabel: string | null;
  tokenHint: string | null;
  avatarUrl: string | null;
  verifiedAt: number | null;
  canDisconnect: boolean;
  accounts?: DirectAppAccountSummary[];
  gmailConnected?: boolean;
  gmailAccounts?: DirectAppAccountSummary[];
}

interface DirectAppDefinition {
  slug: DirectAppSlug;
  name: string;
  subtitle: string;
  description: string;
  authKind: "token" | "imap";
  iconSlug: string;
  tokenPlaceholder?: string;
  tokenHelpUrl?: string;
  tokenHelpHint?: string;
}

interface StoredDirectAppRecord {
  token: string;
  label?: string;
  accountLabel: string;
  avatarUrl?: string;
  verifiedAt: number;
}

interface DirectAppsStoreFile {
  version: 1;
  apps: Partial<Record<DirectAppSlug, StoredDirectAppRecord>>;
}

export const DIRECT_APP_CATALOG: readonly DirectAppDefinition[] = [
  {
    slug: "mail_native",
    name: "原生邮箱直连 · IMAP / SMTP + Gmail",
    subtitle: "原生直连 · 本机收发",
    description: "直连 Gmail / QQ / 163 / Outlook / iCloud 与企业邮箱，凭证仅存本机，与收件箱实时同步",
    authKind: "imap",
    iconSlug: "apple_mail",
  },
  {
    slug: "github",
    name: "GitHub",
    subtitle: "原生直连 · REST / GraphQL",
    description: "支持 Personal Access Token，或自动识别本机 gh CLI 登录态",
    authKind: "token",
    iconSlug: "github",
    tokenPlaceholder: "ghp_... 或 github_pat_...",
    tokenHelpUrl: "https://github.com/settings/tokens?type=beta",
    tokenHelpHint: "GitHub Settings → Developer settings → Personal access tokens",
  },
  {
    slug: "linear",
    name: "Linear",
    subtitle: "原生直连 · GraphQL API",
    description: "直连 Linear Issue、项目与团队状态，使用 Personal API Key",
    authKind: "token",
    iconSlug: "linear",
    tokenPlaceholder: "lin_api_...",
    tokenHelpUrl: "https://linear.app/settings/api",
    tokenHelpHint: "Linear Settings → Security & access → Personal API keys",
  },
  {
    slug: "notion",
    name: "Notion",
    subtitle: "原生直连 · Official API",
    description: "直连 Notion 页面与数据库，使用 Internal Integration Token",
    authKind: "token",
    iconSlug: "notion",
    tokenPlaceholder: "ntn_... 或 secret_...",
    tokenHelpUrl: "https://www.notion.so/profile/integrations",
    tokenHelpHint: "Notion Settings → My connections → Develop or manage integrations",
  },
  {
    slug: "cloudflare",
    name: "Cloudflare",
    subtitle: "原生直连 · API v4",
    description: "直连 Cloudflare DNS、Workers、Pages 与 R2，使用 API Token",
    authKind: "token",
    iconSlug: "cloudflare",
    tokenPlaceholder: "Cloudflare API Token",
    tokenHelpUrl: "https://dash.cloudflare.com/profile/api-tokens",
    tokenHelpHint: "Cloudflare Dashboard → My Profile → API Tokens → Create Token",
  },
  {
    slug: "vercel",
    name: "Vercel",
    subtitle: "原生直连 · REST API",
    description: "直连 Vercel 项目部署、域名与环境变量，使用 Access Token",
    authKind: "token",
    iconSlug: "vercel",
    tokenPlaceholder: "Vercel Access Token",
    tokenHelpUrl: "https://vercel.com/account/tokens",
    tokenHelpHint: "Vercel Account Settings → Tokens → Create",
  },
  {
    slug: "stripe",
    name: "Stripe",
    subtitle: "原生直连 · REST API",
    description: "直连 Stripe 账户余额、账单与订阅，推荐使用只读 Restricted Key",
    authKind: "token",
    iconSlug: "stripe",
    tokenPlaceholder: "rk_live_... 或 sk_test_...",
    tokenHelpUrl: "https://dashboard.stripe.com/apikeys",
    tokenHelpHint: "Stripe Dashboard → Developers → API keys（推荐 Restricted key）",
  },
];

const DEFINITION_BY_SLUG = new Map<string, DirectAppDefinition>(
  DIRECT_APP_CATALOG.map((d) => [d.slug, d]),
);

const VERIFY_TIMEOUT_MS = 8000;

function directAppsFilePath(dataDir: string): string {
  return path.join(dataDir, "direct-apps.json");
}

function loadStore(dataDir: string): DirectAppsStoreFile {
  const filePath = directAppsFilePath(dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<DirectAppsStoreFile>;
      if (parsed && typeof parsed === "object" && parsed.apps && typeof parsed.apps === "object") {
        return { version: 1, apps: { ...parsed.apps } };
      }
    }
  } catch {
    // Ignore unreadable or corrupt file and start clean
  }
  return { version: 1, apps: {} };
}

function saveStore(dataDir: string, store: DirectAppsStoreFile): void {
  const filePath = directAppsFilePath(dataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort chmod on platforms where chmod is restricted
  }
}

export function maskDirectToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return "••••";
  const last4 = trimmed.slice(-4);
  const underscoreIdx = trimmed.indexOf("_");
  if (underscoreIdx > 0 && underscoreIdx <= 11 && trimmed.length > underscoreIdx + 5) {
    // Handle double-prefix like github_pat_ or sk_live_ / rk_test_
    let prefixEnd = underscoreIdx + 1;
    const secondIdx = trimmed.indexOf("_", prefixEnd);
    if (secondIdx > prefixEnd && secondIdx <= 12 && trimmed.length > secondIdx + 5) {
      prefixEnd = secondIdx + 1;
    }
    return `${trimmed.slice(0, prefixEnd)}••••${last4}`;
  }
  if (trimmed.length >= 10) {
    return `${trimmed.slice(0, 4)}••••${last4}`;
  }
  if (trimmed.length >= 4) {
    return `••••${last4}`;
  }
  return "••••";
}

function readMailHubAccounts(dataDir: string): DirectAppAccountSummary[] {
  const candidates = [
    path.join(dataDir, "mail-hub", "mail-hub.json"),
    path.join(dataDir, "mail-hub-accounts.json"),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      const rawList = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { accounts?: unknown }).accounts)
          ? (parsed as { accounts: unknown[] }).accounts
          : [];
      const out: DirectAppAccountSummary[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const email = String(rec.email ?? "").trim();
        if (!email) continue;
        out.push({
          id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : undefined,
          email,
          provider: String(rec.provider ?? "imap").trim() || "imap",
          label: typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : undefined,
        });
      }
      if (out.length > 0) return out;
    } catch {
      // Ignore corrupt mail-hub file
    }
  }
  return [];
}

async function detectGhCliLogin(): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync("gh", ["auth", "status"], {
      timeout: 2500,
      maxBuffer: 256 * 1024,
    });
    const combined = `${stdout ?? ""}\n${stderr ?? ""}`;
    // Modern gh: "Logged in to github.com account <user> (keyring)"
    // Older gh:  "Logged in to github.com as <user> (...)"
    const match = combined.match(/Logged in to [^\s]+ (?:account|as) ([A-Za-z0-9-]+)/i);
    if (match?.[1]) {
      return match[1];
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = VERIFY_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("验证超时（8秒），请检查网络连接或代理设置");
    }
    throw new Error(`网络请求失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(timer);
  }
}

interface VerifyResult {
  ok: true;
  accountLabel: string;
  avatarUrl?: string;
}

interface VerifyFailure {
  ok: false;
  error: string;
}

async function verifyProviderToken(
  slug: DirectAppSlug,
  token: string,
  customLabel?: string,
): Promise<VerifyResult | VerifyFailure> {
  const cleanLabel = customLabel?.trim() || "";
  try {
    switch (slug) {
      case "github": {
        const res = await fetchWithTimeout("https://api.github.com/user", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "3pace-direct-apps",
          },
        });
        const data = (await res.json().catch(() => null)) as
          | { login?: string; name?: string; avatar_url?: string; message?: string }
          | null;
        if (!res.ok || !data?.login) {
          return {
            ok: false,
            error: data?.message
              ? `GitHub 验证失败：${data.message}`
              : `GitHub 验证失败 (HTTP ${res.status})`,
          };
        }
        return {
          ok: true,
          accountLabel: cleanLabel || `@${data.login}`,
          avatarUrl: typeof data.avatar_url === "string" ? data.avatar_url : undefined,
        };
      }

      case "cloudflare": {
        const res = await fetchWithTimeout(
          "https://api.cloudflare.com/client/v4/user/tokens/verify",
          {
            method: "GET",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
          },
        );
        const data = (await res.json().catch(() => null)) as
          | {
              success?: boolean;
              result?: { id?: string; status?: string };
              errors?: Array<{ message?: string }>;
            }
          | null;
        if (!res.ok || !data?.success) {
          const msg = data?.errors?.[0]?.message;
          return {
            ok: false,
            error: msg ? `Cloudflare 验证失败：${msg}` : `Cloudflare Token 无效 (HTTP ${res.status})`,
          };
        }
        const status = data.result?.status;
        if (status && status !== "active") {
          return { ok: false, error: `Cloudflare Token 状态异常：${status}` };
        }
        const shortId = data.result?.id ? String(data.result.id).slice(0, 8) : "";
        return {
          ok: true,
          accountLabel: cleanLabel || (shortId ? `Token ${shortId}` : "Cloudflare Active"),
        };
      }

      case "vercel": {
        const res = await fetchWithTimeout("https://api.vercel.com/v2/user", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        const data = (await res.json().catch(() => null)) as
          | {
              user?: { username?: string; name?: string; email?: string; avatar?: string };
              error?: { message?: string };
            }
          | null;
        if (!res.ok || !data?.user) {
          const msg = data?.error?.message;
          return {
            ok: false,
            error: msg ? `Vercel 验证失败：${msg}` : `Vercel Token 无效 (HTTP ${res.status})`,
          };
        }
        const label =
          cleanLabel ||
          (data.user.username ? `@${data.user.username}` : "") ||
          data.user.email ||
          data.user.name ||
          "Vercel";
        return {
          ok: true,
          accountLabel: label,
        };
      }

      case "linear": {
        const res = await fetchWithTimeout("https://api.linear.app/graphql", {
          method: "POST",
          headers: {
            Authorization: token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query: "{ viewer { id name email } }" }),
        });
        const data = (await res.json().catch(() => null)) as
          | {
              data?: { viewer?: { id?: string; name?: string; email?: string } };
              errors?: Array<{ message?: string }>;
            }
          | null;
        const viewer = data?.data?.viewer;
        if (!res.ok || !viewer?.id) {
          const msg = data?.errors?.[0]?.message;
          return {
            ok: false,
            error: msg ? `Linear 验证失败：${msg}` : `Linear API Key 无效 (HTTP ${res.status})`,
          };
        }
        return {
          ok: true,
          accountLabel: cleanLabel || viewer.email || viewer.name || "Linear",
        };
      }

      case "notion": {
        const res = await fetchWithTimeout("https://api.notion.com/v1/users/me", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Notion-Version": "2022-06-28",
          },
        });
        const data = (await res.json().catch(() => null)) as
          | {
              id?: string;
              name?: string;
              avatar_url?: string;
              bot?: { workspace_name?: string };
              message?: string;
            }
          | null;
        if (!res.ok || !data?.id) {
          return {
            ok: false,
            error: data?.message
              ? `Notion 验证失败：${data.message}`
              : `Notion Token 无效 (HTTP ${res.status})`,
          };
        }
        const label = cleanLabel || data.bot?.workspace_name || data.name || "Notion Integration";
        return {
          ok: true,
          accountLabel: label,
          avatarUrl: typeof data.avatar_url === "string" ? data.avatar_url : undefined,
        };
      }

      case "stripe": {
        const accRes = await fetchWithTimeout("https://api.stripe.com/v1/account", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        const accData = (await accRes.json().catch(() => null)) as
          | {
              id?: string;
              email?: string;
              settings?: { dashboard?: { display_name?: string } };
              business_profile?: { name?: string };
              error?: { message?: string };
            }
          | null;
        if (accRes.ok && accData?.id) {
          const label =
            cleanLabel ||
            accData.settings?.dashboard?.display_name ||
            accData.business_profile?.name ||
            accData.email ||
            accData.id;
          return { ok: true, accountLabel: label };
        }
        // Fallback to /v1/balance for restricted keys without account read permission
        if (accRes.status === 403) {
          const balRes = await fetchWithTimeout("https://api.stripe.com/v1/balance", {
            method: "GET",
            headers: {
              Authorization: `Bearer ${token}`,
            },
          });
          const balData = (await balRes.json().catch(() => null)) as
            | { livemode?: boolean; error?: { message?: string } }
            | null;
          if (balRes.ok) {
            return {
              ok: true,
              accountLabel: cleanLabel || (balData?.livemode ? "Stripe (Live)" : "Stripe (Test)"),
            };
          }
          return {
            ok: false,
            error: balData?.error?.message
              ? `Stripe 验证失败：${balData.error.message}`
              : `Stripe Key 权限不足或无效 (HTTP ${balRes.status})`,
          };
        }
        return {
          ok: false,
          error: accData?.error?.message
            ? `Stripe 验证失败：${accData.error.message}`
            : `Stripe Key 无效 (HTTP ${accRes.status})`,
        };
      }

      case "mail_native":
        return {
          ok: false,
          error: "原生邮箱请前往左侧「收件箱 (Inbox) → + 邮箱」绑定 IMAP/SMTP 账号",
        };
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "验证失败，请稍后重试",
    };
  }
}

function buildStatusItem(
  def: DirectAppDefinition,
  record: StoredDirectAppRecord | undefined,
  extras: {
    ghCliUser?: string | null;
    mailAccounts?: DirectAppAccountSummary[];
    gmailAccounts?: DirectAppAccountSummary[];
  },
): DirectAppStatusItem {
  if (def.slug === "mail_native") {
    const accounts = extras.mailAccounts ?? [];
    const gmailAccounts = extras.gmailAccounts ?? [];
    const gmailConnected = gmailAccounts.length > 0;
    const totalCount = accounts.length + gmailAccounts.length;
    const connected = totalCount > 0;
    let accountLabel: string | null = null;
    if (accounts.length > 0 && gmailConnected) {
      accountLabel = `已直连 ${accounts.length} 个邮箱 · Gmail 已活跃`;
    } else if (accounts.length > 0) {
      accountLabel = `已直连 ${accounts.length} 个邮箱`;
    } else if (gmailConnected) {
      accountLabel = `Gmail 已活跃（${gmailAccounts.length} 个账号）· 可追加 IMAP / SMTP`;
    } else {
      accountLabel = "点击配置 IMAP / SMTP";
    }
    return {
      ...def,
      connected,
      source: connected ? "imap" : null,
      accountLabel,
      tokenHint: null,
      avatarUrl: null,
      verifiedAt: null,
      canDisconnect: false,
      accounts,
      gmailConnected,
      gmailAccounts,
    };
  }

  if (record && record.token) {
    return {
      ...def,
      connected: true,
      source: "token",
      accountLabel: record.accountLabel,
      tokenHint: maskDirectToken(record.token),
      avatarUrl: record.avatarUrl ?? null,
      verifiedAt: record.verifiedAt,
      canDisconnect: true,
    };
  }

  if (def.slug === "github" && extras.ghCliUser) {
    return {
      ...def,
      connected: true,
      source: "cli",
      accountLabel: `@${extras.ghCliUser} (gh CLI)`,
      tokenHint: "本机 gh auth",
      avatarUrl: null,
      verifiedAt: null,
      canDisconnect: false,
    };
  }

  return {
    ...def,
    connected: false,
    source: null,
    accountLabel: null,
    tokenHint: null,
    avatarUrl: null,
    verifiedAt: null,
    canDisconnect: false,
  };
}

export async function listDirectApps(
  dataDir: string,
  options?: { gmailAccounts?: DirectAppAccountSummary[] },
): Promise<DirectAppStatusItem[]> {
  const store = loadStore(dataDir);
  const mailAccounts = readMailHubAccounts(dataDir);
  const gmailAccounts = options?.gmailAccounts ?? [];
  // Only run `gh auth status` when no saved GitHub PAT exists
  const ghCliUser = store.apps.github?.token ? null : await detectGhCliLogin();

  return DIRECT_APP_CATALOG.map((def) =>
    buildStatusItem(def, store.apps[def.slug], { ghCliUser, mailAccounts, gmailAccounts }),
  );
}

export async function connectDirectApp(
  dataDir: string,
  rawSlug: string,
  input: { token: string; label?: string },
): Promise<{ ok: true; app: DirectAppStatusItem } | { ok: false; error: string }> {
  const slug = rawSlug.trim().toLowerCase() as DirectAppSlug;
  const def = DEFINITION_BY_SLUG.get(slug);
  if (!def) {
    return { ok: false, error: `不支持的原生直连应用：${rawSlug}` };
  }
  if (def.authKind !== "token") {
    return {
      ok: false,
      error: "原生邮箱请前往「收件箱 (Inbox) → + 邮箱」绑定 IMAP/SMTP 账号",
    };
  }
  const token = String(input.token ?? "").trim();
  if (!token) {
    return { ok: false, error: "请输入有效的 API Token / Key" };
  }

  const verified = await verifyProviderToken(def.slug, token, input.label);
  if (!verified.ok) {
    return { ok: false, error: verified.error };
  }

  const record: StoredDirectAppRecord = {
    token,
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    accountLabel: verified.accountLabel,
    ...(verified.avatarUrl ? { avatarUrl: verified.avatarUrl } : {}),
    verifiedAt: Date.now(),
  };

  const store = loadStore(dataDir);
  store.apps[def.slug] = record;
  saveStore(dataDir, store);

  return {
    ok: true,
    app: buildStatusItem(def, record, {}),
  };
}

export async function disconnectDirectApp(
  dataDir: string,
  rawSlug: string,
): Promise<{ ok: true; app: DirectAppStatusItem } | { ok: false; error: string }> {
  const slug = rawSlug.trim().toLowerCase() as DirectAppSlug;
  const def = DEFINITION_BY_SLUG.get(slug);
  if (!def) {
    return { ok: false, error: `未知的原生直连应用：${rawSlug}` };
  }
  if (def.authKind !== "token") {
    return {
      ok: false,
      error: "原生邮箱账号请在「收件箱 (Inbox)」中管理或解绑",
    };
  }

  const store = loadStore(dataDir);
  delete store.apps[def.slug];
  saveStore(dataDir, store);

  const ghCliUser = def.slug === "github" ? await detectGhCliLogin() : null;
  return {
    ok: true,
    app: buildStatusItem(def, undefined, { ghCliUser }),
  };
}

/** Internal helper for server runtimes to read a saved direct token (never exposed via GET). */
export function getDirectAppToken(dataDir: string, slug: DirectAppSlug): string | null {
  const store = loadStore(dataDir);
  return store.apps[slug]?.token ?? null;
}
