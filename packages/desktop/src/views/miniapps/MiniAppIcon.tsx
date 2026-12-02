import {
  inferMiniAppKind,
  type MiniAppIconPreset,
  type MiniAppItem,
} from "@3pace/shared";
import {
  BarChart3,
  Bot,
  Code2,
  Globe,
  Layers,
  Shield,
  Terminal,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { BrandLogo } from "../studio/BrandLogo.tsx";

export interface MiniAppIconPresetOption {
  id: MiniAppIconPreset;
  label: string;
  Icon: LucideIcon;
}

export const MINI_APP_ICON_PRESETS: ReadonlyArray<MiniAppIconPresetOption> = [
  { id: "globe", label: "网页", Icon: Globe },
  { id: "terminal", label: "终端", Icon: Terminal },
  { id: "code", label: "代码", Icon: Code2 },
  { id: "bot", label: "智能体", Icon: Bot },
  { id: "chart", label: "数据", Icon: BarChart3 },
  { id: "shield", label: "风控", Icon: Shield },
  { id: "zap", label: "自动化", Icon: Zap },
  { id: "layers", label: "工作台", Icon: Layers },
];

const PRESET_ICON_MAP = new Map<string, LucideIcon>(
  MINI_APP_ICON_PRESETS.map((p) => [p.id, p.Icon]),
);

const HOST_BRAND_RULES: ReadonlyArray<{ test: RegExp; slug: string }> = [
  { test: /(^|\.)mail\.google\.com$/i, slug: "gmail" },
  { test: /(^|\.)calendar\.google\.com$/i, slug: "googlecalendar" },
  { test: /(^|\.)docs\.google\.com$/i, slug: "googledocs" },
  { test: /(^|\.)sheets\.google\.com$/i, slug: "googlesheets" },
  { test: /(^|\.)slides\.google\.com$/i, slug: "googleslides" },
  { test: /(^|\.)drive\.google\.com$/i, slug: "googledrive" },
  { test: /(^|\.)meet\.google\.com$/i, slug: "googlemeet" },
  { test: /(^|\.)analytics\.google\.com$/i, slug: "googleanalytics" },
  { test: /(^|\.)youtube\.com$/i, slug: "youtube" },
  { test: /(^|\.)github\.com$/i, slug: "github" },
  { test: /(^|\.)gitlab\.com$/i, slug: "gitlab" },
  { test: /(^|\.)linear\.app$/i, slug: "linear" },
  { test: /(^|\.)figma\.com$/i, slug: "figma" },
  { test: /(^|\.)notion\.so$/i, slug: "notion" },
  { test: /(^|\.)airtable\.com$/i, slug: "airtable" },
  { test: /(^|\.)slack\.com$/i, slug: "slack" },
  { test: /(^|\.)discord\.com$/i, slug: "discord" },
  { test: /(^|\.)telegram\.org$/i, slug: "telegram" },
  { test: /(^|\.)(x\.com|twitter\.com)$/i, slug: "x" },
  { test: /(^|\.)vercel\.com$/i, slug: "vercel" },
  { test: /(^|\.)netlify\.com$/i, slug: "netlify" },
  { test: /(^|\.)cloudflare\.com$/i, slug: "cloudflare" },
  { test: /(^|\.)supabase\.com$/i, slug: "supabase" },
  { test: /(^|\.)stripe\.com$/i, slug: "stripe" },
  { test: /(^|\.)shopify\.com$/i, slug: "shopify" },
  { test: /(^|\.)hubspot\.com$/i, slug: "hubspot" },
  { test: /(^|\.)salesforce\.com$/i, slug: "salesforce" },
  { test: /(^|\.)binance\.com$/i, slug: "binance" },
  { test: /(^|\.)sentry\.io$/i, slug: "sentry" },
  { test: /(^|\.)posthog\.com$/i, slug: "posthog" },
  { test: /(^|\.)atlassian\.net$/i, slug: "jira" },
  { test: /(^|\.)(feishu\.cn|larksuite\.com)$/i, slug: "lark" },
  { test: /(^|\.)dingtalk\.com$/i, slug: "dingtalk" },
  { test: /(^|\.)work\.weixin\.qq\.com$/i, slug: "wecom" },
];

const NAME_BRAND_SLUGS: Record<string, string> = {
  gmail: "gmail",
  "google calendar": "googlecalendar",
  "google docs": "googledocs",
  "google sheets": "googlesheets",
  "google drive": "googledrive",
  github: "github",
  gitlab: "gitlab",
  linear: "linear",
  figma: "figma",
  notion: "notion",
  slack: "slack",
  discord: "discord",
  vercel: "vercel",
  cloudflare: "cloudflare",
  supabase: "supabase",
  stripe: "stripe",
  shopify: "shopify",
  binance: "binance",
  sentry: "sentry",
  posthog: "posthog",
  feishu: "lark",
  飞书: "lark",
  lark: "lark",
  钉钉: "dingtalk",
  dingtalk: "dingtalk",
  企业微信: "wecom",
};

// In-memory cache so we never spam /api/mini-apps/:id/favicon on re-renders
const fetchedFaviconCache = new Map<string, string | null>();
const inflightFaviconFetches = new Map<string, Promise<string | null>>();

export function extractHostname(rawUrl?: string): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    const stripped = rawUrl.replace(/^https?:\/\//i, "").split("/")[0] ?? "";
    return stripped.split(":")[0]?.replace(/^www\./i, "") ?? "";
  }
}

export function deriveMiniAppMonogram(name: string): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "A";
  const first = trimmed[0]!;
  if (/[\u4e00-\u9fa5]/.test(first)) {
    return first;
  }
  const parts = trimmed.split(/[\s/_·\-—]+/).filter(Boolean);
  if (parts.length >= 2 && /^[a-zA-Z0-9]/.test(parts[0]!) && /^[a-zA-Z0-9]/.test(parts[1]!)) {
    return `${parts[0]![0]!}${parts[1]![0]!}`.toUpperCase();
  }
  const alnum = trimmed.match(/[a-zA-Z0-9]/);
  return (alnum ? alnum[0] : first).toUpperCase();
}

function resolveKnownBrandSlug(app: Pick<MiniAppItem, "name" | "kind" | "url">): string | null {
  const hostname = extractHostname(app.url);
  if (hostname) {
    for (const rule of HOST_BRAND_RULES) {
      if (rule.test.test(hostname)) return rule.slug;
    }
    if (hostname.includes("docs.google.com") && (app.url ?? "").includes("/spreadsheets")) {
      return "googlesheets";
    }
    if (hostname.includes("docs.google.com") && (app.url ?? "").includes("/presentation")) {
      return "googleslides";
    }
  }
  const lowerName = (app.name || "").trim().toLowerCase();
  if (NAME_BRAND_SLUGS[lowerName]) {
    return NAME_BRAND_SLUGS[lowerName]!;
  }
  return null;
}

function isExternalWebUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  const host = extractHostname(trimmed);
  if (!host || !host.includes(".")) return false;
  return !/^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.|0\.0\.0\.0)/i.test(host);
}

function getKindTileStyle(appKind: "web" | "ide" | "automation", isPreset: boolean): { bg: string; fg: string } {
  if (isPreset) {
    return {
      bg: "var(--bg-elevated)",
      fg: "var(--ink-primary)",
    };
  }
  if (appKind === "ide") {
    return {
      bg: "color-mix(in srgb, var(--ink-primary) 6%, var(--bg-elevated))",
      fg: "var(--ink-primary)",
    };
  }
  if (appKind === "automation") {
    return {
      bg: "color-mix(in srgb, var(--ink-primary) 5%, var(--bg-elevated))",
      fg: "var(--ink-primary)",
    };
  }
  return {
    bg: "var(--bg-elevated)",
    fg: "var(--ink-secondary)",
  };
}

export function MiniAppIcon({
  app,
  size = 44,
}: {
  app: Pick<
    MiniAppItem,
    "id" | "name" | "kind" | "url" | "appKind" | "iconMode" | "iconPreset" | "cachedIconDataUrl"
  >;
  size?: number;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const appKind = useMemo(() => inferMiniAppKind(app), [app.appKind, app.kind, app.url]);
  const iconMode = app.iconMode === "preset" ? "preset" : "auto";
  const cacheKey = `${app.id}::${app.url ?? ""}`;

  const [resolvedDataUrl, setResolvedDataUrl] = useState<string | null>(() => {
    if (app.cachedIconDataUrl) return app.cachedIconDataUrl;
    return fetchedFaviconCache.get(cacheKey) ?? null;
  });

  useEffect(() => {
    setImgFailed(false);
    if (app.cachedIconDataUrl) {
      fetchedFaviconCache.set(cacheKey, app.cachedIconDataUrl);
      setResolvedDataUrl(app.cachedIconDataUrl);
    } else {
      setResolvedDataUrl(fetchedFaviconCache.get(cacheKey) ?? null);
    }
  }, [app.cachedIconDataUrl, cacheKey]);

  const brandSlug = useMemo(
    () => (iconMode === "auto" ? resolveKnownBrandSlug(app) : null),
    [iconMode, app.name, app.kind, app.url],
  );

  const shouldAutoFetchFavicon =
    iconMode === "auto" &&
    appKind === "web" &&
    !brandSlug &&
    !app.cachedIconDataUrl &&
    Boolean(app.id) &&
    app.id !== "__draft__" &&
    isExternalWebUrl(app.url);

  useEffect(() => {
    if (!shouldAutoFetchFavicon) return;
    if (fetchedFaviconCache.has(cacheKey)) {
      setResolvedDataUrl(fetchedFaviconCache.get(cacheKey) ?? null);
      return;
    }

    let cancelled = false;
    let promise = inflightFaviconFetches.get(cacheKey);
    if (!promise) {
      promise = desktopApi
        .fetchMiniAppFavicon(app.id)
        .then((res) => {
          const val = res.ok && res.dataUrl ? res.dataUrl : null;
          fetchedFaviconCache.set(cacheKey, val);
          return val;
        })
        .catch(() => {
          fetchedFaviconCache.set(cacheKey, null);
          return null;
        })
        .finally(() => {
          inflightFaviconFetches.delete(cacheKey);
        });
      inflightFaviconFetches.set(cacheKey, promise);
    }

    void promise.then((val) => {
      if (!cancelled && val) {
        setResolvedDataUrl(val);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [shouldAutoFetchFavicon, app.id, cacheKey]);

  const radius = size >= 40 ? 12 : 9;
  const activeDataUrl = iconMode !== "preset" ? app.cachedIconDataUrl || resolvedDataUrl : null;

  // 1. Server-fetched real favicon data URL
  if (activeDataUrl && !imgFailed) {
    const imgSize = Math.round(size * 0.56);
    return (
      <div
        className="flex shrink-0 items-center justify-center overflow-hidden"
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
        }}
      >
        <img
          src={activeDataUrl}
          alt=""
          width={imgSize}
          height={imgSize}
          onError={() => setImgFailed(true)}
          style={{
            width: imgSize,
            height: imgSize,
            borderRadius: 5,
            objectFit: "contain",
          }}
        />
      </div>
    );
  }

  // 2. Known crisp local brand vector
  if (brandSlug && iconMode !== "preset") {
    return (
      <div
        className="shrink-0 [&>div]:!h-full [&>div]:!w-full [&>div]:!rounded-[inherit]"
        style={{ width: size, height: size, borderRadius: radius }}
      >
        <BrandLogo slug={brandSlug} name={app.name} />
      </div>
    );
  }

  // 3. Crisp macOS/Swiss-inspired rounded vector icon tile (zero Google globes, zero emojis)
  const DefaultKindIcon: LucideIcon =
    appKind === "ide" ? Terminal : appKind === "automation" ? Zap : Globe;
  const ChosenIcon: LucideIcon =
    iconMode === "preset" && app.iconPreset
      ? PRESET_ICON_MAP.get(app.iconPreset) ?? DefaultKindIcon
      : DefaultKindIcon;

  const tileStyle = getKindTileStyle(appKind, iconMode === "preset");
  const glyphSize = Math.round(size * 0.45);

  return (
    <div
      className="flex shrink-0 items-center justify-center select-none"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: tileStyle.bg,
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "0 1px 2px rgba(13, 13, 13, 0.03)",
        color: tileStyle.fg,
      }}
    >
      <ChosenIcon size={glyphSize} strokeWidth={1.75} />
    </div>
  );
}
