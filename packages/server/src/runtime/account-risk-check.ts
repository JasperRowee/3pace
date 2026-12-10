import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AccountRiskCheckFactor,
  AccountRiskCheckResult,
  AccountRiskLevel,
  AccountsRiskCheckResponse,
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
} from "@3pace/shared";
import { getEngineStatuses, isAccountRateLimited } from "../ai/engines.ts";
import type { ThreePaceStore } from "../db.ts";
import { computeUsageHeatmap } from "./usage-heatmap.ts";

const execFileAsync = promisify(execFile);

const HISTORY_FILENAME = "account-risk-history.json";
const MAX_HISTORY_AGE_MS = 7 * 24 * 3600_000;
const MAX_SAMPLES_PER_ACCOUNT = 64;

const RESTRICTED_COUNTRIES_STRICT = new Set(["CN", "HK", "MO", "RU", "BY", "KP", "IR", "SY", "CU"]);
const RESTRICTED_COUNTRIES_GOOGLE = new Set(["CN", "RU", "BY", "KP", "IR", "SY", "CU"]);
const DATACENTER_ORG_HINTS = [
  "amazon",
  "aws",
  "google cloud",
  "digitalocean",
  "vultr",
  "linode",
  "akamai",
  "hetzner",
  "ovh",
  "cloudflare",
  "alibaba",
  "tencent",
  "oracle",
  "azure",
  "microsoft",
  "m247",
  "datacamp",
  "choopa",
  "leaseweb",
  "contabo",
  "bandwagon",
  "dmit",
  "racknerd",
  "zenlayer",
  "cogent",
  "mullvad",
  "nordvpn",
  "expressvpn",
  "surfshark",
  "proton",
];

interface IpSample {
  ts: number;
  ip: string;
  countryCode: string | null;
  org: string | null;
}

interface QuotaSample {
  ts: number;
  fiveHourLeft: number | null;
  sevenDayLeft: number | null;
  rateLimited: boolean;
}

interface AccountRiskHistoryEntry {
  ipSamples: IpSample[];
  quotaSamples: QuotaSample[];
  lastResult?: AccountRiskCheckResult;
}

interface RiskHistoryFile {
  version: number;
  accounts: Record<string, AccountRiskHistoryEntry>;
}

interface EgressProbeResult {
  ip: string | null;
  country: string | null;
  countryCode: string | null;
  city: string | null;
  org: string | null;
  isp: string | null;
  isHosting: boolean | null;
  isProxy: boolean | null;
  viaProxyUrl: string | null;
  probeError: string | null;
}

function loadRiskHistory(dataDir: string): RiskHistoryFile {
  const filePath = path.join(dataDir, HISTORY_FILENAME);
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as RiskHistoryFile;
    if (parsed && parsed.version === 1 && parsed.accounts && typeof parsed.accounts === "object") {
      return parsed;
    }
  } catch {
    // ignore missing/malformed file
  }
  return { version: 1, accounts: {} };
}

function saveRiskHistory(dataDir: string, history: RiskHistoryFile): void {
  const filePath = path.join(dataDir, HISTORY_FILENAME);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(history, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

function looksLikeDatacenter(org?: string | null, isp?: string | null): boolean {
  const hay = `${org ?? ""} ${isp ?? ""}`.toLowerCase();
  if (!hay.trim()) return false;
  return DATACENTER_ORG_HINTS.some((kw) => hay.includes(kw));
}

async function curlJson(url: string, proxyUrl?: string | null): Promise<Record<string, unknown> | null> {
  const args = ["-sS", "--max-time", "5", "-L", "-H", "Accept: application/json"];
  if (proxyUrl && proxyUrl.trim()) {
    args.push("-x", proxyUrl.trim());
  }
  args.push(url);
  try {
    const { stdout } = await execFileAsync("curl", args, {
      timeout: 6500,
      maxBuffer: 256 * 1024,
    });
    if (!stdout || !stdout.trim()) return null;
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function probeEgressIp(proxyUrl?: string | null): Promise<EgressProbeResult> {
  const cleanProxy = proxyUrl?.trim() || null;

  // Primary: ip-api.com (provides hosting & proxy flags directly)
  const ipApi = await curlJson(
    "http://ip-api.com/json/?fields=status,message,country,countryCode,city,isp,org,as,hosting,proxy,query",
    cleanProxy,
  );
  if (ipApi && ipApi.status === "success" && typeof ipApi.query === "string") {
    const org = typeof ipApi.org === "string" && ipApi.org ? ipApi.org : typeof ipApi.as === "string" ? ipApi.as : null;
    const isp = typeof ipApi.isp === "string" && ipApi.isp ? ipApi.isp : null;
    const hostingFlag = typeof ipApi.hosting === "boolean" ? ipApi.hosting : looksLikeDatacenter(org, isp);
    const proxyFlag = typeof ipApi.proxy === "boolean" ? ipApi.proxy : false;
    return {
      ip: ipApi.query,
      country: typeof ipApi.country === "string" ? ipApi.country : null,
      countryCode: typeof ipApi.countryCode === "string" ? ipApi.countryCode.toUpperCase() : null,
      city: typeof ipApi.city === "string" ? ipApi.city : null,
      org,
      isp,
      isHosting: hostingFlag || looksLikeDatacenter(org, isp),
      isProxy: proxyFlag,
      viaProxyUrl: cleanProxy,
      probeError: null,
    };
  }

  // Fallback: ipinfo.io
  const ipInfo = await curlJson("https://ipinfo.io/json", cleanProxy);
  if (ipInfo && typeof ipInfo.ip === "string") {
    const org = typeof ipInfo.org === "string" ? ipInfo.org : null;
    return {
      ip: ipInfo.ip,
      country: typeof ipInfo.country === "string" ? ipInfo.country : null,
      countryCode: typeof ipInfo.country === "string" ? ipInfo.country.toUpperCase() : null,
      city: typeof ipInfo.city === "string" ? ipInfo.city : null,
      org,
      isp: org,
      isHosting: looksLikeDatacenter(org, org),
      isProxy: null,
      viaProxyUrl: cleanProxy,
      probeError: null,
    };
  }

  return {
    ip: null,
    country: null,
    countryCode: null,
    city: null,
    org: null,
    isp: null,
    isHosting: null,
    isProxy: null,
    viaProxyUrl: cleanProxy,
    probeError: cleanProxy ? `代理 ${cleanProxy} 无法连通出口检测服务` : "无法连通出口 IP 检测服务（请检查网络）",
  };
}

function isEngineStrictSubscription(engine: AiEngineId): "claude" | "codex" | "google" | "other" {
  if (engine === "claude") return "claude";
  if (engine === "codex") return "codex";
  if (engine === "antigravity" || engine === "antigravity-acp" || engine === "gemini") return "google";
  return "other";
}

function estimateMonthlyCostUsd(account: EngineAccountProfile): number {
  const raw = typeof account.monthlyCostUsd === "number" && Number.isFinite(account.monthlyCostUsd) && account.monthlyCostUsd > 0
    ? account.monthlyCostUsd
    : null;
  if (!raw) return 20;
  const cur = (account.currency || "USD").toUpperCase();
  if (cur === "CNY") return raw / 7.2;
  if (cur === "HKD") return raw / 7.8;
  if (cur === "JPY") return raw / 155;
  if (cur === "EUR") return raw * 1.08;
  if (cur === "GBP") return raw * 1.27;
  return raw;
}

export function getCachedAccountsRiskCheck(dataDir: string): AccountsRiskCheckResponse | null {
  const history = loadRiskHistory(dataDir);
  const results: AccountRiskCheckResult[] = [];
  let latestTs = 0;
  for (const entry of Object.values(history.accounts)) {
    if (entry.lastResult) {
      results.push(entry.lastResult);
      if (entry.lastResult.checkedAt > latestTs) latestTs = entry.lastResult.checkedAt;
    }
  }
  if (results.length === 0) return null;

  let highRiskCount = 0;
  let mediumRiskCount = 0;
  let lowRiskCount = 0;
  for (const r of results) {
    if (r.level === "high") highRiskCount += 1;
    else if (r.level === "medium") mediumRiskCount += 1;
    else lowRiskCount += 1;
  }
  const overallLevel: AccountRiskLevel =
    highRiskCount > 0 ? "high" : mediumRiskCount > 0 ? "medium" : "low";

  return {
    ok: true,
    checkedAt: latestTs,
    overallLevel,
    highRiskCount,
    mediumRiskCount,
    lowRiskCount,
    results,
  };
}

export async function runAccountsRiskCheck(
  store: ThreePaceStore,
  opts?: { accountId?: string | null; engine?: AiEngineId | null },
): Promise<AccountsRiskCheckResponse> {
  const dataDir = store.dataDir;
  const now = Date.now();
  const engines: EngineAccountStatus[] = getEngineStatuses(dataDir, store);
  const history = loadRiskHistory(dataDir);

  // Gather all target accounts (default to connected or explicitly requested)
  const allAccounts: Array<{ engineStatus: EngineAccountStatus; account: EngineAccountProfile }> = [];
  for (const eng of engines) {
    for (const acc of eng.accounts ?? []) {
      if (opts?.accountId && acc.id !== opts.accountId) continue;
      if (opts?.engine && eng.engine !== opts.engine) continue;
      // When doing a global scan, focus on authenticated accounts (or accounts with API keys)
      if (!opts?.accountId && !acc.authenticated && !acc.apiKeyConfigured) continue;
      allAccounts.push({ engineStatus: eng, account: acc });
    }
  }

  // Group all accounts per engine (from full engine list, not just filtered) for accurate multi-account count
  const engineAllConnectedAccounts = new Map<AiEngineId, EngineAccountProfile[]>();
  for (const eng of engines) {
    const activeList = (eng.accounts ?? []).filter((a) => a.authenticated || a.apiKeyConfigured);
    engineAllConnectedAccounts.set(eng.engine, activeList);
  }

  // Deduplicated egress IP probes by proxyUrl
  const uniqueProxies = new Set<string>();
  for (const { account } of allAccounts) {
    uniqueProxies.add(account.proxyUrl?.trim() || "__default__");
  }
  // Also probe sibling accounts' proxies for same-engine IP collision check
  for (const { engineStatus } of allAccounts) {
    for (const sib of engineAllConnectedAccounts.get(engineStatus.engine) ?? []) {
      uniqueProxies.add(sib.proxyUrl?.trim() || "__default__");
    }
  }

  const probeCache = new Map<string, EgressProbeResult>();
  await Promise.all(
    Array.from(uniqueProxies).map(async (key) => {
      const res = await probeEgressIp(key === "__default__" ? null : key);
      probeCache.set(key, res);
    }),
  );

  // Fetch per-provider 30d 3pace usage heatmaps once per involved engine
  const heatmapCache = new Map<string, Awaited<ReturnType<typeof computeUsageHeatmap>>>();
  const involvedEngines = Array.from(new Set(allAccounts.map((x) => x.engineStatus.engine)));
  await Promise.all(
    involvedEngines.map(async (eng) => {
      try {
        const hm = await computeUsageHeatmap(store, { scope: "3pace", days: 30, provider: eng });
        heatmapCache.set(eng, hm);
      } catch {
        // non-fatal
      }
    }),
  );

  const results: AccountRiskCheckResult[] = [];

  for (const { engineStatus, account } of allAccounts) {
    const eng = engineStatus.engine;
    const vendor = isEngineStrictSubscription(eng);
    const isApiKeyMode = Boolean(account.apiKeyConfigured) || account.billingCycle === "payg";
    const proxyKey = account.proxyUrl?.trim() || "__default__";
    const egress = probeCache.get(proxyKey) ?? {
      ip: null,
      country: null,
      countryCode: null,
      city: null,
      org: null,
      isp: null,
      isHosting: null,
      isProxy: null,
      viaProxyUrl: account.proxyUrl?.trim() || null,
      probeError: "未获取到出口信息",
    };

    const entry: AccountRiskHistoryEntry = history.accounts[account.id] ?? {
      ipSamples: [],
      quotaSamples: [],
    };
    const cutoff = now - MAX_HISTORY_AGE_MS;
    entry.ipSamples = (entry.ipSamples ?? []).filter((s) => s.ts >= cutoff);
    entry.quotaSamples = (entry.quotaSamples ?? []).filter((s) => s.ts >= cutoff);

    // Append IP sample if IP changed or last sample > 30 min ago
    if (egress.ip) {
      const lastIp = entry.ipSamples[entry.ipSamples.length - 1];
      if (!lastIp || lastIp.ip !== egress.ip || now - lastIp.ts > 30 * 60_000) {
        entry.ipSamples.push({
          ts: now,
          ip: egress.ip,
          countryCode: egress.countryCode,
          org: egress.org,
        });
        if (entry.ipSamples.length > MAX_SAMPLES_PER_ACCOUNT) {
          entry.ipSamples = entry.ipSamples.slice(-MAX_SAMPLES_PER_ACCOUNT);
        }
      }
    }

    const quota = account.quota ?? engineStatus.quota;
    const fiveHourLeft = typeof quota?.fiveHourLeftPct === "number" ? quota.fiveHourLeftPct : null;
    const sevenDayLeft = typeof quota?.sevenDayLeftPct === "number" ? quota.sevenDayLeftPct : null;
    const rateLimitedNow = isAccountRateLimited(eng, account.id).limited;

    const lastQ = entry.quotaSamples[entry.quotaSamples.length - 1];
    if (
      (fiveHourLeft !== null || sevenDayLeft !== null || rateLimitedNow) &&
      (!lastQ ||
        lastQ.fiveHourLeft !== fiveHourLeft ||
        lastQ.sevenDayLeft !== sevenDayLeft ||
        lastQ.rateLimited !== rateLimitedNow ||
        now - lastQ.ts > 30 * 60_000)
    ) {
      entry.quotaSamples.push({
        ts: now,
        fiveHourLeft,
        sevenDayLeft,
        rateLimited: rateLimitedNow,
      });
      if (entry.quotaSamples.length > MAX_SAMPLES_PER_ACCOUNT) {
        entry.quotaSamples = entry.quotaSamples.slice(-MAX_SAMPLES_PER_ACCOUNT);
      }
    }

    const factors: AccountRiskCheckFactor[] = [];
    let score = 0;

    // 1. Network IP & Region Compliance
    {
      let level: AccountRiskLevel = "low";
      let summary = "";
      let detail = "";
      let recommendation: string | undefined;

      if (!egress.ip) {
        level = "medium";
        score += 12;
        summary = "未能探测出口 IP";
        detail = egress.probeError || "请检查网络连接或独立代理配置";
        recommendation = "确认当前代理可用后重试检测";
      } else {
        const cc = egress.countryCode || "";
        const locLabel = [egress.countryCode || egress.country, egress.city].filter(Boolean).join(" · ") || "未知地区";
        const orgLabel = egress.org || egress.isp || "未知运营商";

        const isRestricted =
          vendor === "google"
            ? RESTRICTED_COUNTRIES_GOOGLE.has(cc)
            : vendor === "claude" || vendor === "codex"
              ? RESTRICTED_COUNTRIES_STRICT.has(cc)
              : false;

        if (isRestricted && !isApiKeyMode) {
          level = "high";
          score += vendor === "claude" ? 42 : 35;
          summary = `受限地区出口 (${locLabel})`;
          detail = `当前出口 ${egress.ip}（${orgLabel}）位于 ${cc}，属于该平台严格限制区域，触发封号风险极高。`;
          recommendation = "立即切换至美/日/新/欧等支持地区的稳定节点，切勿裸连或用香港/大陆出口。";
        } else if (vendor === "google" && cc === "HK" && !isApiKeyMode) {
          level = "medium";
          score += 16;
          summary = `香港出口 (${egress.ip})`;
          detail = `Google 部分 AI 服务对香港出口不稳定或受限（${orgLabel}）。`;
          recommendation = "建议固定使用美/日/新节点。";
        } else if ((egress.isHosting || egress.isProxy) && !isApiKeyMode) {
          level = vendor === "claude" ? "medium" : "medium";
          score += vendor === "claude" ? 22 : vendor === "codex" ? 18 : 10;
          summary = `机房 / 共享代理 IP (${locLabel})`;
          detail = `出口 ${egress.ip} 归属 ${orgLabel}，被识别为数据中心/公共代理段，存在“坏邻居”连坐风险。`;
          recommendation =
            vendor === "claude" || vendor === "codex"
              ? "重度订阅账号建议换用独享静态住宅 / 原生 ISP IP，避免公共机场节点。"
              : "尽量固定单一干净节点，避免频繁换线。";
        } else {
          level = "low";
          score += 2;
          summary = `正常出口 (${locLabel})`;
          detail = `出口 ${egress.ip}（${orgLabel}）地区合规${egress.isHosting === false ? "，非机房段" : ""}。`;
        }
      }

      factors.push({
        id: "network_ip",
        label: "出口 IP 与地区",
        level,
        summary,
        detail,
        recommendation,
      });
    }

    // 2. IP Drift History (24h / 7d)
    {
      const last24h = entry.ipSamples.filter((s) => s.ts >= now - 24 * 3600_000);
      const distinctIps24h = new Set(last24h.map((s) => s.ip));
      const distinctCountries24h = new Set(last24h.map((s) => s.countryCode).filter(Boolean));
      const distinctCountries7d = new Set(entry.ipSamples.map((s) => s.countryCode).filter(Boolean));

      let level: AccountRiskLevel = "low";
      let summary = "";
      let detail = "";
      let recommendation: string | undefined;

      if (distinctCountries24h.size >= 2 && !isApiKeyMode) {
        level = "high";
        score += vendor === "claude" || vendor === "codex" ? 26 : 15;
        summary = `24h 内跨国跳变 (${Array.from(distinctCountries24h).join(" → ")})`;
        detail = `近 24 小时记录到 ${distinctIps24h.size} 个不同出口 IP，跨越 ${distinctCountries24h.size} 个国家/地区，极易触发异地风控。`;
        recommendation = "在代理客户端锁定固定节点（关闭自动测速切换），并为该账号配置固定独立代理。";
      } else if (distinctIps24h.size >= 3 && !isApiKeyMode) {
        level = "medium";
        score += 14;
        summary = `24h 内更换 ${distinctIps24h.size} 个出口 IP`;
        detail = `出口节点频繁变动，建议固定单一线路。`;
        recommendation = "关闭代理自动负载均衡，固定单一出口节点。";
      } else if (distinctCountries7d.size >= 3 && !isApiKeyMode) {
        level = "medium";
        score += 10;
        summary = `近 7 天跨越 ${distinctCountries7d.size} 个地区`;
        detail = `历史地区记录：${Array.from(distinctCountries7d).join(" / ")}。`;
        recommendation = "尽量保持长期固定在同一国家/城市出口。";
      } else {
        level = "low";
        summary = entry.ipSamples.length <= 1 ? "首次采样，持续记录中" : `出口稳定（近 7 天 ${new Set(entry.ipSamples.map((s) => s.ip)).size} 个 IP）`;
        detail = entry.ipSamples.length <= 1 ? "后续检测将自动比对 IP 跳变与跨国漂移。" : "未检测到异常跨区跳变。";
      }

      factors.push({
        id: "ip_drift",
        label: "IP 漂移稳定性",
        level,
        summary,
        detail,
        recommendation,
      });
    }

    // 3. Multi-Account & Shared Egress Isolation
    {
      const siblings = engineAllConnectedAccounts.get(eng) ?? [account];
      const sameEngineCount = siblings.length;
      const sameEgressSiblings = siblings.filter((sib) => {
        if (sib.id === account.id) return false;
        const sibProbe = probeCache.get(sib.proxyUrl?.trim() || "__default__");
        if (egress.ip && sibProbe?.ip) return sibProbe.ip === egress.ip;
        return (sib.proxyUrl?.trim() || "__default__") === proxyKey;
      });

      let level: AccountRiskLevel = "low";
      let summary = "";
      let detail = "";
      let recommendation: string | undefined;

      if (isApiKeyMode || sameEngineCount <= 1) {
        level = "low";
        summary = isApiKeyMode ? `API 模式（共 ${sameEngineCount} 个账号）` : "单账号运行，无连坐风险";
        detail = isApiKeyMode ? "按量 API Key 不受消费者多号限制。" : "当前引擎仅绑定 1 个账号。";
      } else if (sameEgressSiblings.length >= 2) {
        level = "high";
        score += vendor === "codex" ? 30 : vendor === "claude" ? 28 : 20;
        summary = `${sameEngineCount} 个同引擎账号共用同一出口 IP`;
        detail = `检测到 ${sameEgressSiblings.length + 1} 个 ${eng} 账号走相同出口${egress.ip ? `（${egress.ip}）` : ""}，虽有串行保护，仍存在多号堆叠连坐风险。`;
        recommendation = "为每个同引擎账号配置不同的独立代理 URL（不同出口 IP），或减少同引擎订阅账号数量。";
      } else if (sameEgressSiblings.length === 1) {
        level = "medium";
        score += vendor === "codex" || vendor === "claude" ? 18 : 12;
        summary = `2 个同引擎账号共用出口 IP（已自动串行）`;
        detail = `与「${sameEgressSiblings[0]!.label}」共用出口${egress.ip ? `（${egress.ip}）` : ""}，3pace 已启用串行防并发，但仍建议物理隔离出口。`;
        recommendation = "建议在下方「独立代理 URL」中为副号配置独立出口代理。";
      } else {
        level = "low";
        score += 5;
        summary = `${sameEngineCount} 个同引擎账号已代理隔离`;
        detail = "各账号出口 IP 互不相同，降低了同 IP 连坐风险；仍注意避免短时间高频轮切。";
      }

      factors.push({
        id: "multi_account",
        label: "多账号与出口隔离",
        level,
        summary,
        detail,
        recommendation,
      });
    }

    // 4. Auth Mode & Official Channel Compliance
    {
      let level: AccountRiskLevel = "low";
      let summary = "";
      let detail = "";
      let recommendation: string | undefined;

      const customBase = account.baseUrl?.trim() || "";
      const isOfficialDefaultBase =
        !customBase ||
        customBase.includes("anthropic.com") ||
        customBase.includes("openai.com") ||
        customBase.includes("googleapis.com") ||
        customBase.includes("x.ai");

      if (isApiKeyMode) {
        level = "low";
        summary = "官方 API Key 按量计费";
        detail = "按量计费通道不触发消费者订阅风控，最适合重度自动化与并发任务。";
      } else if (!isOfficialDefaultBase) {
        level = "high";
        score += 25;
        summary = "检测到自定义中转 Base URL";
        detail = `当前指向 ${customBase}，非官方直连域名。`;
        recommendation = "消费者订阅账号切勿配合第三方反代或中转网关使用。";
      } else {
        level = "low";
        summary =
          vendor === "google"
            ? "官方 CLI 直连（合规）"
            : "官方 CLI 直连 · 消费者订阅";
        detail =
          vendor === "google"
            ? "通过官方原生 CLI 调用，无第三方 OAuth 抓包反代（Google 允许官方 CLI，但严打套壳与二次违规）。"
            : "通过官方原生 CLI 调用，无 OAuth 抓包反代；但消费者订阅对 IP 与暴烧较敏感。";
      }

      factors.push({
        id: "channel_auth",
        label: "认证方式与通道合规",
        level,
        summary,
        detail,
        recommendation,
      });
    }

    // 5. Quota Exhaustion & Burn Multiple ("一直薅满")
    const hm = heatmapCache.get(eng);
    const pattern = hm?.activityPattern;
    let suggestGuard = false;
    let suggestReason = "";

    {
      let level: AccountRiskLevel = "low";
      let summary = "";
      let detail = "";
      let recommendation: string | undefined;

      if (isApiKeyMode) {
        level = "low";
        summary = pattern && pattern.last7dEstimatedUsd > 0 ? `近 7 日预估 $${pattern.last7dEstimatedUsd.toFixed(2)}` : "按量计费无窗口薅满风险";
        detail = "API Key 按实际用量结算，不存在订阅窗口顶格封号问题。";
      } else {
        const monthlyCost = estimateMonthlyCostUsd(account);
        const last7dUsd = pattern?.last7dEstimatedUsd ?? 0;
        const last30dUsd = pattern?.last30dEstimatedUsd ?? 0;
        const monthlyPaceUsd = Math.max(last30dUsd, last7dUsd * 4.2);
        const burnMultiple = monthlyCost > 0 ? monthlyPaceUsd / monthlyCost : 0;

        const lowHits7d = entry.quotaSamples.filter(
          (s) =>
            s.rateLimited ||
            (s.fiveHourLeft !== null && s.fiveHourLeft <= 15) ||
            (s.sevenDayLeft !== null && s.sevenDayLeft <= 15),
        ).length;

        const nearEmptyNow =
          rateLimitedNow ||
          (fiveHourLeft !== null && fiveHourLeft <= 10) ||
          (sevenDayLeft !== null && sevenDayLeft <= 15);

        if (nearEmptyNow || lowHits7d >= 3 || burnMultiple >= 8) {
          level = "high";
          score += 24;
          suggestGuard = true;
          const parts: string[] = [];
          if (rateLimitedNow) parts.push("当前触发限流");
          if (sevenDayLeft !== null && sevenDayLeft <= 15) parts.push(`7 天窗口仅剩 ${sevenDayLeft}%`);
          if (fiveHourLeft !== null && fiveHourLeft <= 10) parts.push(`5h 窗口仅剩 ${fiveHourLeft}%`);
          if (burnMultiple >= 8) parts.push(`月化消耗约为订阅价的 ${burnMultiple.toFixed(1)}×`);
          if (lowHits7d >= 3) parts.push(`近 7 天 ${lowHits7d} 次触底`);
          summary = parts.join(" · ") || "持续顶格消耗额度";
          detail = `近 7 天折算 API 价值 $${last7dUsd.toFixed(1)}（月化约 $${monthlyPaceUsd.toFixed(0)} vs 订阅 $${monthlyCost.toFixed(0)}）。长期反复薅满订阅窗口易触发人工复核或限流。`;
          recommendation = "建议开启「额度保护」（5h 上限 75%、7 天上限 85%），重度批量任务改走按量 API。";
          suggestReason = "检测到高强度消耗或窗口触底，建议设 5h 75% / 7天 85% 保护线";
        } else if (
          (sevenDayLeft !== null && sevenDayLeft <= 30) ||
          (fiveHourLeft !== null && fiveHourLeft <= 25) ||
          burnMultiple >= 4 ||
          lowHits7d >= 1
        ) {
          level = "medium";
          score += 12;
          suggestGuard = true;
          const parts: string[] = [];
          if (sevenDayLeft !== null) parts.push(`7 天余 ${sevenDayLeft}%`);
          if (fiveHourLeft !== null) parts.push(`5h 余 ${fiveHourLeft}%`);
          if (burnMultiple >= 4) parts.push(`月化约 ${burnMultiple.toFixed(1)}× 订阅价`);
          summary = `额度消耗偏高（${parts.join(" · ")}）`;
          detail = `近 7 天折算 API 价值 $${last7dUsd.toFixed(1)}，存在较高强度使用特征。`;
          recommendation = "建议配置额度保护上限，避免连续打空窗口。";
          suggestReason = "消耗节奏偏快，建议开启额度保护防止反复打空窗口";
        } else {
          level = "low";
          const parts: string[] = [];
          if (sevenDayLeft !== null) parts.push(`7 天余 ${sevenDayLeft}%`);
          if (fiveHourLeft !== null) parts.push(`5h 余 ${fiveHourLeft}%`);
          if (burnMultiple > 0.1) parts.push(`约 ${burnMultiple.toFixed(1)}× 订阅价`);
          summary = parts.length > 0 ? `消耗平稳（${parts.join(" · ")}）` : "未检测到顶格暴烧";
          detail =
            last7dUsd > 0
              ? `近 7 天折算 API 价值 $${last7dUsd.toFixed(2)}，处于正常使用区间。`
              : "近期额度余量健康，无反复触底记录。";
        }
      }

      factors.push({
        id: "quota_exhaustion",
        label: "额度薅满与暴烧",
        level,
        summary,
        detail,
        recommendation,
      });
    }

    // 6. Continuous Unattended Load / Active Hours Pattern
    {
      let level: AccountRiskLevel = "low";
      let summary = "";
      let detail = "";
      let recommendation: string | undefined;

      const avgHrs = pattern?.last7dAvgActiveHoursPerDay ?? 0;
      const maxHrs = pattern?.last7dMaxActiveHoursInDay ?? 0;
      const overnightDays = pattern?.last7dOvernightActiveDays ?? 0;

      if (isApiKeyMode) {
        level = "low";
        summary = maxHrs > 0 ? `单日最高活跃 ${maxHrs}h（API 模式无限制）` : "API 模式支持全天候运行";
        detail = "按量 API 支持无人值守自动化脚本。";
      } else if (maxHrs >= 18 || overnightDays >= 3) {
        level = "high";
        score += 18;
        suggestGuard = true;
        summary = `连轴转特征明显（单日最高 ${maxHrs}h · 凌晨活跃 ${overnightDays} 天）`;
        detail = `近 7 天日均活跃 ${avgHrs} 小时，包含多日凌晨 0–6 点持续调用，接近 24h 自动化脚本画像。`;
        recommendation = "消费者订阅建议降低夜间无人值守并行度，或配置额度保护上限。";
        if (!suggestReason) suggestReason = "检测到多日凌晨连轴转，建议开启额度保护";
      } else if (maxHrs >= 13 || overnightDays >= 1) {
        level = "medium";
        score += 8;
        summary = `高时长运行（单日最高 ${maxHrs}h · 凌晨 ${overnightDays} 天）`;
        detail = `近 7 天日均活跃 ${avgHrs} 小时，偶发夜间长任务，整体可控。`;
        recommendation = "避免连续多晚高并发满载跑订阅账号。";
      } else {
        level = "low";
        summary = maxHrs > 0 ? `作息正常（日均 ${avgHrs}h · 最高 ${maxHrs}h）` : "无异常连轴转记录";
        detail = "调用时段接近正常人类开发节奏。";
      }

      factors.push({
        id: "continuous_load",
        label: "连轴转与作息特征",
        level,
        summary,
        detail,
        recommendation,
      });
    }

    score = Math.max(0, Math.min(100, Math.round(score)));
    // Hard red flags (restricted region, IP cross-country jump, multi-account IP collision, unofficial proxy, or severe quota burn)
    // immediately elevate overall risk to "high"; standalone continuous_load with clean network & healthy quota stays "medium".
    const hasHardHighFactor = factors.some((f) => f.level === "high" && f.id !== "continuous_load");
    const hasAnyElevatedFactor = factors.some((f) => f.level === "high" || f.level === "medium");
    const level: AccountRiskLevel =
      score >= 45 || hasHardHighFactor
        ? "high"
        : score >= 18 || hasAnyElevatedFactor
          ? "medium"
          : "low";

    const highlightParts: string[] = [];
    if (egress.countryCode) {
      highlightParts.push(`${egress.countryCode} ${egress.isHosting ? "机房" : "正常"} IP`);
    }
    const sibCount = (engineAllConnectedAccounts.get(eng) ?? []).length;
    highlightParts.push(`${sibCount} 个账号`);
    const topIssue = factors.find((f) => f.level === "high") ?? factors.find((f) => f.level === "medium");
    if (topIssue) {
      highlightParts.push(topIssue.summary);
    } else {
      highlightParts.push(isApiKeyMode ? "API 按量" : "官方 CLI 直连");
    }

    const hasStrictGuard =
      Boolean(account.quotaGuard?.maxDailyPct && account.quotaGuard.maxDailyPct <= 80) &&
      Boolean(account.quotaGuard?.maxWeeklyPct && account.quotaGuard.maxWeeklyPct <= 90);

    const result: AccountRiskCheckResult = {
      accountId: account.id,
      engine: eng,
      label: account.label,
      email: account.email ?? null,
      level,
      score,
      checkedAt: now,
      headline: highlightParts.slice(0, 3).join(" · "),
      egress,
      factors,
      suggestedQuotaGuard:
        !isApiKeyMode && suggestGuard && !hasStrictGuard
          ? {
              maxDailyPct: 75,
              maxWeeklyPct: 85,
              onLimitAction: "fallback",
              reason: suggestReason || "建议开启额度保护降低持续满载封号风险",
            }
          : null,
    };

    entry.lastResult = result;
    history.accounts[account.id] = entry;
    results.push(result);
  }

  saveRiskHistory(dataDir, history);

  let highRiskCount = 0;
  let mediumRiskCount = 0;
  let lowRiskCount = 0;
  for (const r of results) {
    if (r.level === "high") highRiskCount += 1;
    else if (r.level === "medium") mediumRiskCount += 1;
    else lowRiskCount += 1;
  }
  const overallLevel: AccountRiskLevel =
    highRiskCount > 0 ? "high" : mediumRiskCount > 0 ? "medium" : "low";

  return {
    ok: true,
    checkedAt: now,
    overallLevel,
    highRiskCount,
    mediumRiskCount,
    lowRiskCount,
    results,
  };
}
