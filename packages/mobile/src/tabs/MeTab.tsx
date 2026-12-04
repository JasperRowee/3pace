import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppBootstrapSnapshot,
  EngineAccountStatus,
  ModelBenchmarkEntry,
} from "@3pace/shared";
import { PersonAvatar } from "@3pace/ui";
import { ArrowLeft, Bell, Camera, Check, ChevronRight, Copy, Cpu, Download, Globe, Laptop, Loader2, Monitor, Moon, Pencil, RefreshCw, Send, Server, Settings, Smartphone, Sun, Wifi, X } from "lucide-react";
import { getAuthHeaders, type MobileApiClient } from "../api.ts";
import { MobileUsageHeatmapCard } from "../components/MobileUsageHeatmapCard.tsx";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { formatShortTime } from "../format.ts";
import {
  BrandLogoIcon,
  brandDisplayName,
  engineToBrand,
  isEngineLoggedIn,
  resolveModelBrand,
  type UnifiedBrandId,
} from "../lib/brandModels.tsx";
import { useMobileI18n } from "../lib/i18n.tsx";
import { MobileRootHeader, type ConnectionState } from "../MobileHeader.tsx";
import { ProfileHomeScreen } from "../screens/ProfileHomeScreen.tsx";
import { RemoteControlSheet } from "./RemoteControlSheet.tsx";

export interface MeTabProps {
  snapshot: AppBootstrapSnapshot;
  api?: MobileApiClient;
  connectionState?: ConnectionState;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onRefresh: () => Promise<void>;
}

type UserPresence = "online" | "focus" | "busy";
type RankingSortKey = "intelligence" | "coding" | "winrate" | "speed";

interface NativePushStatus {
  permission?: string;
  authorizationStatus?: string;
  authorized?: boolean;
  synced?: boolean;
  apnsSynced?: boolean;
  registered?: boolean;
  gatewayUrl?: string;
  error?: string | null;
  lastTestMessage?: string | null;
}

interface ThreePaceBridgeWindow {
  webkit?: {
    messageHandlers?: {
      threePace?: {
        postMessage?: (message: unknown) => void;
      };
    };
  };
}

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px))";

const PUSH_GATEWAY_STORAGE_KEY = "3pace-mobile-push-gateway";

const PRESENCE_OPTIONS: Array<{ value: UserPresence; label: string; dot: string }> = [
  { value: "online", label: "在线", dot: "var(--status-online)" },
  { value: "focus", label: "专注", dot: "var(--status-warning)" },
  { value: "busy", label: "忙碌", dot: "var(--status-danger)" },
];

function EngineBrandIcon({ engine }: { engine: string }) {
  const e = engine.toLowerCase();
  // Authentic Anthropic Claude starburst
  if (e.includes("claude")) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="#D97757" aria-hidden="true">
        <path d="M17.304 3.541h-3.672l6.696 16.918H24Zm-10.608 0L0 20.459h3.744l1.369-3.553h7.005l1.369 3.553h3.744L10.536 3.541Zm-.371 10.223L8.616 7.82l2.291 5.945Z" />
      </svg>
    );
  }
  // Authentic OpenAI / Codex knot
  if (e.includes("codex") || e.includes("openai")) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
      </svg>
    );
  }
  // Authentic Google Gemini 4-point sparkle (official Gemini blue-cyan-indigo gradient)
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 1.5C12.8 7.4 16.6 11.2 22.5 12C16.6 12.8 12.8 16.6 12 22.5C11.2 16.6 7.4 12.8 1.5 12C7.4 11.2 11.2 7.4 12 1.5Z"
        fill="url(#tpGeminiGrad)"
      />
      <defs>
        <linearGradient id="tpGeminiGrad" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop stopColor="#1A73E8" />
          <stop offset="0.52" stopColor="#4285F4" />
          <stop offset="1" stopColor="#8AB4F8" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function normalizeRatePercent(rate: number): number {
  if (rate <= 1 && rate > 0) return Math.round(rate * 100);
  return Math.round(rate);
}

function resolveMediaUrl(url: string | null | undefined, baseUrl?: string): string | null {
  if (!url) return null;
  if (url.startsWith("data:") || /^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/") && baseUrl) return `${baseUrl.replace(/\/+$/, "")}${url}`;
  return url;
}

function getPresenceMeta(presence?: UserPresence) {
  return (
    PRESENCE_OPTIONS.find((opt) => opt.value === presence) ?? PRESENCE_OPTIONS[0]!
  );
}

/** Center-crop and resize an image file to a compact 256x256 JPEG Data URL for live Desktop + P2P sync. */
async function cropAvatarTo256Jpeg(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法读取所选图片"));
      el.src = objectUrl;
    });
    const targetSize = 256;
    const canvas = document.createElement("canvas");
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画布初始化失败");

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const srcSide = Math.min(w, h);
    const sx = Math.max(0, Math.floor((w - srcSide) / 2));
    const sy = Math.max(0, Math.floor((h - srcSide) / 2));

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(img, sx, sy, srcSide, srcSide, 0, 0, targetSize, targetSize);

    return canvas.toDataURL("image/jpeg", 0.84);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function dataUrlToJpegFile(dataUrl: string, filename = "avatar.jpg"): File | null {
  try {
    const parts = dataUrl.split(",");
    const b64 = parts[1];
    if (!b64) return null;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new File([bytes], filename, { type: "image/jpeg" });
  } catch {
    return null;
  }
}

function formatPermissionLabel(status: NativePushStatus | null): string {
  if (!status) return "未检测";
  if (status.authorized === true) return "已开启";
  const raw = (status.permission ?? status.authorizationStatus ?? "").toLowerCase();
  if (raw === "authorized" || raw === "provisional" || raw === "ephemeral" || raw === "granted") {
    return "已开启";
  }
  if (raw === "denied") return "已拒绝";
  if (raw === "notdetermined" || raw === "not_determined" || raw === "default") return "未请求";
  return raw || "未开启";
}

function isPushSynced(status: NativePushStatus | null): boolean {
  if (!status) return false;
  return Boolean(status.synced || status.apnsSynced || status.registered);
}

export function MeTab({ snapshot, api, connectionState, theme, onToggleTheme, onRefresh }: MeTabProps) {
  const { locale, packs, busyLocale, t, setLocale, installPack, refreshI18n } = useMobileI18n();
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [heatmapRefreshSeq, setHeatmapRefreshSeq] = useState(0);

  // Profile editor state
  const [editSheetOpen, setEditSheetOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState(snapshot.me.name);
  const [bioDraft, setBioDraft] = useState(snapshot.me.bio ?? "");
  const [presenceDraft, setPresenceDraft] = useState<UserPresence>(
    snapshot.me.presence ?? "online",
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Model Lab read-only rankings sheet
  const [modelLabOpen, setModelLabOpen] = useState(false);
  const [rankSort, setRankSort] = useState<RankingSortKey>("intelligence");

  // Dynamic connected engines state
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(false);
  const [selectedHeatmapProvider, setSelectedHeatmapProvider] = useState<{
    key: string;
    label: string;
  } | null>(null);

  // Native iOS APNs push bridge state
  const [pushSheetOpen, setPushSheetOpen] = useState(false);
  const [pushStatus, setPushStatus] = useState<NativePushStatus | null>(null);
  const [gatewayUrl, setGatewayUrl] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    return window.localStorage.getItem(PUSH_GATEWAY_STORAGE_KEY) ?? "";
  });
  const [pushNotice, setPushNotice] = useState<string | null>(null);

  const apiBase = api?.baseUrl ?? "";

  const postNativeBridge = useCallback((payload: Record<string, unknown>) => {
    if (typeof window === "undefined") return;
    const wk = (window as unknown as ThreePaceBridgeWindow).webkit;
    wk?.messageHandlers?.threePace?.postMessage?.(payload);
  }, []);

  const hasNativeIosBridge = Boolean(
    typeof window !== "undefined" &&
      (window as unknown as ThreePaceBridgeWindow).webkit?.messageHandlers?.threePace,
  );

  // Fetch connected engines dynamically from server
  const fetchEngines = useCallback(async () => {
    if (!api) return;
    setEnginesLoading(true);
    try {
      const list = await api.fetchEngines();
      setEngines(list);
    } catch {
      // Keep last known engines list on transient error
    } finally {
      setEnginesLoading(false);
    }
  }, [api]);

  const [remoteControlOpen, setRemoteControlOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileHomeOpen, setProfileHomeOpen] = useState(false);
  const [mobileConnectInfo, setMobileConnectInfo] = useState<{
    lanUrl?: string;
    tailscaleUrl?: string | null;
    tailscaleIp?: string | null;
    tailscaleMagicDns?: string | null;
    tailscaleConnected?: boolean;
    tunnelEnabled?: boolean;
    tunnelStatus?: string;
    tunnelUrl?: string | null;
    remoteControlEnabled?: boolean;
  } | null>(null);

  const isTailscaleHost =
    typeof window !== "undefined" &&
    (/\.ts\.net$/i.test(window.location.hostname) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(window.location.hostname));
  const hasTailscaleReady = Boolean(
    isTailscaleHost ||
      mobileConnectInfo?.tailscaleConnected ||
      mobileConnectInfo?.tailscaleUrl ||
      mobileConnectInfo?.tailscaleIp,
  );
  const connectionChannelLabel = isTailscaleHost
    ? "Tailscale 组网直连中"
    : hasTailscaleReady
      ? "局域网 + Tailscale 双通道"
      : mobileConnectInfo?.tunnelUrl
        ? "局域网 + 外网通道"
        : "局域网直连";

  const fetchMobileConnectInfo = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase.replace(/\/+$/, "")}/api/connect/mobile`, {
        headers: { ...getAuthHeaders() },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        lanUrl?: string;
        tunnelEnabled?: boolean;
        tunnelStatus?: string;
        tunnelUrl?: string | null;
        remoteControlEnabled?: boolean;
      };
      setMobileConnectInfo(data);
    } catch {
      // ignore transient error
    }
  }, [apiBase]);

  useEffect(() => {
    void fetchEngines();
    void fetchMobileConnectInfo();
  }, [fetchEngines, fetchMobileConnectInfo]);

  // Native iOS APNs push bridge lifecycle
  useEffect(() => {
    if (!hasNativeIosBridge || typeof window === "undefined") return;

    const handlePushStatus = (evt: Event) => {
      const custom = evt as CustomEvent<unknown>;
      let detail = custom.detail;
      if (typeof detail === "string") {
        try {
          detail = JSON.parse(detail);
        } catch {
          return;
        }
      }
      if (!detail || typeof detail !== "object") return;
      const next = detail as NativePushStatus;
      setPushStatus(next);
      if (typeof next.gatewayUrl === "string" && next.gatewayUrl.trim()) {
        setGatewayUrl((prev) => prev.trim() || next.gatewayUrl!.trim());
      }
      if (next.lastTestMessage) {
        setPushNotice(next.lastTestMessage);
      }
    };

    window.addEventListener("3pace:push-status", handlePushStatus);
    postNativeBridge({ action: "requestPushStatus" });
    return () => {
      window.removeEventListener("3pace:push-status", handlePushStatus);
    };
  }, [hasNativeIosBridge, postNativeBridge]);

  // Clear local optimistic avatar once snapshot catches up
  useEffect(() => {
    if (avatarPreview && snapshot.me.avatarUrl === avatarPreview) {
      setAvatarPreview(null);
    }
  }, [avatarPreview, snapshot.me.avatarUrl]);

  const engineAccountRows = useMemo(() => {
    const order: UnifiedBrandId[] = [
      "claude",
      "chatgpt",
      "gemini",
      "grok",
      "deepseek",
      "kimi",
      "qwen",
      "glm",
      "minimax",
      "muse",
      "step",
      "hunyuan",
      "doubao",
    ];
    const byBrand = new Map<
      UnifiedBrandId,
      {
        key: string;
        brand: UnifiedBrandId;
        engine: string;
        accountName: string;
        connBadge: string;
        isGeminiFamily: boolean;
        quota: EngineAccountStatus["quota"];
        fallbackLabel: string;
      }
    >();

    for (const eng of engines) {
      if (!isEngineLoggedIn(eng)) continue;
      const brand = engineToBrand(eng.engine);
      if (!brand) continue;

      const isGeminiFamily = brand === "gemini";
      const accounts = (eng.accounts ?? []).filter((a) => a.authenticated !== false);
      const bestAcc = accounts.find((a) => Boolean(a.quota)) ?? accounts[0];
      const quota = bestAcc?.quota ?? eng.quota;
      const connBadge = eng.cliInstalled ? "CLI" : eng.apiKeyConfigured ? "API" : "已登录";
      const candidate = {
        key: brand,
        brand,
        engine: eng.engine,
        accountName: brandDisplayName(brand),
        connBadge,
        isGeminiFamily,
        quota,
        fallbackLabel:
          bestAcc?.defaultModel || eng.defaultModelLabel || eng.defaultModel || "已登录",
      };

      const existing = byBrand.get(brand);
      // Prefer the entry that carries live quota metrics; never duplicate a brand
      if (!existing || (!existing.quota && candidate.quota)) {
        byBrand.set(brand, candidate);
      }
    }

    return order
      .map((brand) => byBrand.get(brand))
      .filter((row): row is NonNullable<typeof row> => Boolean(row));
  }, [engines]);

  const rankedModels = useMemo(() => {
    const list = [...snapshot.models];
    list.sort((a, b) => {
      if (rankSort === "intelligence") {
        const av = a.aaIntelligence ?? -1;
        const bv = b.aaIntelligence ?? -1;
        if (bv !== av) return bv - av;
        return b.aaCoding - a.aaCoding;
      }
      if (rankSort === "coding") {
        if (b.aaCoding !== a.aaCoding) return b.aaCoding - a.aaCoding;
        return (b.aaIntelligence ?? -1) - (a.aaIntelligence ?? -1);
      }
      if (rankSort === "winrate") {
        const aw = normalizeRatePercent(a.localApprovalRate);
        const bw = normalizeRatePercent(b.localApprovalRate);
        if (bw !== aw) return bw - aw;
        return b.localTasksCount - a.localTasksCount;
      }
      // speed: fastest avgDurationSec first (0/unset last), tie-break by aaSpeedTps desc
      const ad = a.avgDurationSec > 0 ? a.avgDurationSec : Number.POSITIVE_INFINITY;
      const bd = b.avgDurationSec > 0 ? b.avgDurationSec : Number.POSITIVE_INFINITY;
      if (ad !== bd) return ad - bd;
      return (b.aaSpeedTps ?? 0) - (a.aaSpeedTps ?? 0);
    });
    return list;
  }, [snapshot.models, rankSort]);

  const patchMeProfile = async (patch: {
    name?: string;
    bio?: string;
    presence?: UserPresence;
    avatarUrl?: string | null;
  }): Promise<boolean> => {
    if (!api) return false;
    try {
      const ok = await api.updateMe(patch);
      await onRefresh();
      return ok;
    } catch {
      return false;
    }
  };

  const openProfileEditor = () => {
    setNameDraft(snapshot.me.name);
    setBioDraft(snapshot.me.bio ?? "");
    setPresenceDraft(snapshot.me.presence ?? "online");
    setProfileError(null);
    setEditSheetOpen(true);
  };

  const handleSaveProfile = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setProfileError("请输入昵称");
      return;
    }
    setSavingProfile(true);
    setProfileError(null);
    try {
      const ok = await patchMeProfile({
        name: trimmed,
        bio: bioDraft.trim(),
        presence: presenceDraft,
      });
      if (!ok) {
        setProfileError("保存失败，请检查与宿主机连接");
        return;
      }
      setEditSheetOpen(false);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !api) return;
    setSavingProfile(true);
    try {
      let nextAvatarUrl: string | null = null;
      try {
        const jpegDataUrl = await cropAvatarTo256Jpeg(file);
        // Keep compact 256x256 JPEG Data URL so avatar renders on Desktop, Mobile, AND remote P2P friends;
        // also archive via uploadAttachment best-effort when supported
        const jpegFile = dataUrlToJpegFile(jpegDataUrl, "avatar-256.jpg");
        if (jpegFile) {
          void api.uploadAttachment(jpegFile).catch(() => {});
        }
        nextAvatarUrl = jpegDataUrl;
      } catch {
        const att = await api.uploadAttachment(file);
        if (att?.url) {
          nextAvatarUrl = att.url;
        }
      }
      if (nextAvatarUrl) {
        setAvatarPreview(resolveMediaUrl(nextAvatarUrl, api.baseUrl));
        await patchMeProfile({ avatarUrl: nextAvatarUrl });
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCopyIroh = async () => {
    try {
      await navigator.clipboard.writeText(irohUri);
    } catch {
      // Ignored inside restricted frames
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const installedLanguagePacks = useMemo(
    () => packs.filter((p) => p.installed || p.builtin),
    [packs],
  );
  const installableLanguagePacks = useMemo(
    () => packs.filter((p) => !p.installed && !p.builtin),
    [packs],
  );
  const activeLanguagePack = useMemo(
    () =>
      installedLanguagePacks.find((p) => p.locale.toLowerCase() === locale.toLowerCase()) ??
      installedLanguagePacks[0],
    [installedLanguagePacks, locale],
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    setHeatmapRefreshSeq((n) => n + 1);
    try {
      await Promise.all([onRefresh(), fetchEngines(), refreshI18n()]);
      if (hasNativeIosBridge) {
        postNativeBridge({ action: "requestPushStatus" });
      }
    } finally {
      window.setTimeout(() => setRefreshing(false), 350);
    }
  };

  const handleEnablePush = () => {
    const trimmed = gatewayUrl.trim();
    if (typeof window !== "undefined") {
      window.localStorage.setItem(PUSH_GATEWAY_STORAGE_KEY, trimmed);
    }
    setPushNotice("已向系统请求推送权限并同步 APNs…");
    postNativeBridge({ action: "enablePush", gatewayUrl: trimmed });
  };

  const handleSendTestPush = () => {
    setPushNotice("已触发测试推送");
    postNativeBridge({ action: "sendTestPush" });
    window.setTimeout(() => setPushNotice(null), 2500);
  };

  const pairedMac = snapshot.me.pairedDevices.find((d) => d.platform === "mac");
  const macHostName = pairedMac?.name ?? snapshot.bots[0]?.ownerDeviceName ?? "Mac Host";
  const macOnline = pairedMac ? pairedMac.online : snapshot.me.p2pOnline;
  const irohUri = snapshot.me.irohNodeId.startsWith("iroh://")
    ? snapshot.me.irohNodeId
    : `iroh://${snapshot.me.irohNodeId}`;
  const presenceMeta = getPresenceMeta(snapshot.me.presence);
  const effectiveAvatarUrl =
    avatarPreview ?? resolveMediaUrl(snapshot.me.avatarUrl, apiBase);

  const renderPrimaryMetric = (m: ModelBenchmarkEntry) => {
    if (rankSort === "intelligence") {
      return { value: m.aaIntelligence != null ? `${m.aaIntelligence}` : "—", label: "智商" };
    }
    if (rankSort === "coding") {
      return { value: `${m.aaCoding}`, label: "编程" };
    }
    if (rankSort === "winrate") {
      return { value: `${normalizeRatePercent(m.localApprovalRate)}%`, label: "胜率" };
    }
    return {
      value: m.avgDurationSec > 0 ? `${m.avgDurationSec}s` : m.aaSpeedTps ? `${Math.round(m.aaSpeedTps)} t/s` : "—",
      label: "速度",
    };
  };

  const synced = isPushSynced(pushStatus);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        background: "var(--m-canvas)",
      }}
    >
      <MobileRootHeader
        title={t("nav.me", "我的")}
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        connectionState={connectionState}
        rightAction={
          <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => {
                void handleRefresh();
                void fetchMobileConnectInfo();
              }}
              aria-label={t("common.refresh", "同步数据")}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 34,
                minHeight: 34,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "var(--m-ink-2)",
              }}
            >
              <RefreshCw size={16.5} strokeWidth={1.9} className={refreshing ? "animate-spin" : undefined} />
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label={t("nav.settings", "设置")}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 34,
                minHeight: 34,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "var(--m-ink-2)",
              }}
            >
              <Settings size={17.5} strokeWidth={1.9} />
            </button>
          </div>
        }
      />

      <div
        className="tp-scroll-y tp-tab-content-pad tp-duo-readable-scroll"
        style={{
          background: "var(--m-canvas)",
          padding: "12px 16px 0",
          paddingBottom: TAB_SCROLL_PAD,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {/* 1. Elevated Profile Hero Card */}
        <div
          style={{
            borderRadius: 22,
            border: "0.5px solid rgba(0, 0, 0, 0.045)",
            background: "var(--m-surface)",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.03)",
            color: "var(--m-ink)",
            overflow: "hidden",
          }}
        >
          <div style={{ padding: "18px 16px 16px", display: "flex", alignItems: "center", gap: 14 }}>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => void handleAvatarUpload(e)}
            />
            <button
              type="button"
              disabled={!api || savingProfile}
              onClick={() => avatarInputRef.current?.click()}
              aria-label="更换头像"
              style={{
                position: "relative",
                border: "none",
                padding: 0,
                background: "transparent",
                cursor: api ? "pointer" : "default",
                flexShrink: 0,
              }}
            >
              <PersonAvatar
                name={snapshot.me.name}
                avatarUrl={effectiveAvatarUrl}
                size={60}
                online={snapshot.me.p2pOnline}
              />
              <span
                style={{
                  position: "absolute",
                  right: -2,
                  bottom: -2,
                  width: 22,
                  height: 22,
                  borderRadius: 999,
                  background: "var(--m-surface)",
                  border: "1px solid var(--m-border)",
                  boxShadow: "0 2px 6px rgba(0, 0, 0, 0.08)",
                  color: "var(--m-ink)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Camera size={11} />
              </span>
            </button>

            <div
              onClick={() => setProfileHomeOpen(true)}
              style={{ flex: 1, minWidth: 0, cursor: "pointer" }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: 19,
                      fontWeight: 720,
                      letterSpacing: "-0.025em",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {snapshot.me.name}
                  </span>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 11,
                      fontWeight: 600,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink-2)",
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        background: presenceMeta.dot,
                      }}
                    />
                    {presenceMeta.label}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setProfileHomeOpen(true);
                  }}
                  aria-label="打开账号主页与名片"
                  className="tp-tap"
                  style={{
                    height: 28,
                    minHeight: 28,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    gap: 3,
                    flexShrink: 0,
                  }}
                >
                  <span>主页</span>
                  <ChevronRight size={13} />
                </button>
              </div>

              <div
                style={{
                  fontSize: 13,
                  color: snapshot.me.bio ? "var(--m-ink-2)" : "var(--m-ink-3)",
                  marginTop: 4,
                  lineHeight: 1.35,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {snapshot.me.bio || "点击右上角编辑个人简介"}
              </div>

              <div
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  marginTop: 4,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {macOnline ? `已直连 ${macHostName}` : `等待连接 ${macHostName}`}
              </div>
            </div>
          </div>

          {/* Compact P2P Node Copy Strip */}
          <div
            className="tp-hairline-t"
            style={{
              padding: "10px 16px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              background: "color-mix(in srgb, var(--m-subtle) 45%, transparent)",
            }}
          >
            <div style={{ minWidth: 0, flex: 1, display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 11, fontWeight: 620, color: "var(--m-ink-3)", flexShrink: 0 }}>P2P</span>
              <span
                style={{
                  fontSize: 11.5,
                  fontFamily: "var(--font-mono)",
                  color: "var(--m-ink-2)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {irohUri}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyIroh()}
              className="tp-tap"
              style={{
                height: 26,
                minHeight: 26,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 11,
                fontWeight: 620,
                gap: 4,
                flexShrink: 0,
              }}
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>
        </div>

        {/* 2. Quick Bento Row: Model Lab + Appearance */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <button
            type="button"
            onClick={() => setModelLabOpen(true)}
            className="tp-tap"
            style={{
              padding: "14px 14px 13px",
              borderRadius: 20,
              border: "0.5px solid rgba(0, 0, 0, 0.045)",
              background: "var(--m-surface)",
              boxShadow: "0 4px 18px rgba(0, 0, 0, 0.055), 0 1px 3px rgba(0, 0, 0, 0.03)",
              color: "var(--m-ink)",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 10,
              textAlign: "left",
            }}
          >
            <div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: "var(--m-subtle)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Cpu size={16} strokeWidth={1.85} />
              </span>
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)" }} />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 500, letterSpacing: "-0.015em" }}>
                {t("nav.modellab", "模型实验室")}
              </div>
              <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                {t("modellab.leaderboard", "榜单")} · {snapshot.models.length}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="tp-tap"
            style={{
              padding: "14px 14px 13px",
              borderRadius: 20,
              border: "0.5px solid rgba(0, 0, 0, 0.045)",
              background: "var(--m-surface)",
              boxShadow: "0 4px 18px rgba(0, 0, 0, 0.055), 0 1px 3px rgba(0, 0, 0, 0.03)",
              color: "var(--m-ink)",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 10,
              textAlign: "left",
            }}
          >
            <div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: "var(--m-subtle)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {theme === "dark" ? <Moon size={16} strokeWidth={1.85} /> : <Sun size={16} strokeWidth={1.85} />}
              </span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                }}
              >
                切换
              </span>
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 660, letterSpacing: "-0.015em" }}>外观模式</div>
              <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                当前：{theme === "dark" ? "深色模式" : "浅色模式"}
              </div>
            </div>
          </button>
        </div>

        {/* 3. 已连接引擎与配额 (Dynamic Connected-Only) */}
        <div
          style={{
            borderRadius: 20,
            border: "0.5px solid rgba(0, 0, 0, 0.045)",
            background: "var(--m-surface)",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.03)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "12px 15px 10px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 650, color: "var(--m-ink)" }}>
              已连接账号与配额
            </span>
            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
              {enginesLoading && engineAccountRows.length === 0
                ? "检测中…"
                : `${engineAccountRows.length} 个账号`}
            </span>
          </div>

          {engineAccountRows.length === 0 ? (
            <div
              className="tp-hairline-t"
              style={{
                padding: "14px 15px",
                fontSize: 12.5,
                color: "var(--m-ink-3)",
              }}
            >
              {enginesLoading
                ? "正在读取宿主机已连接引擎…"
                : "宿主机暂未检测到已连接的本地 CLI 或 API 引擎"}
            </div>
          ) : (
            engineAccountRows.map((row) => {
              const quota = row.quota;
              const fiveHourAvail = Boolean(
                quota &&
                  (quota.fiveHourAvailable === true ||
                    (quota.fiveHourAvailable !== false &&
                      (typeof quota.fiveHourLeftPct === "number" || (quota.fiveHourUsedPct ?? 0) > 0))),
              );
              const sevenDayAvail = Boolean(
                quota &&
                  (quota.sevenDayAvailable === true ||
                    (quota.sevenDayAvailable !== false &&
                      (typeof quota.sevenDayLeftPct === "number" || (quota.weeklyUsedPct ?? 0) > 0))),
              );

              const fiveHourLeft =
                quota && fiveHourAvail
                  ? Math.max(
                      0,
                      Math.min(
                        100,
                        Math.round(
                          typeof quota.fiveHourLeftPct === "number"
                            ? quota.fiveHourLeftPct
                            : 100 - (quota.fiveHourUsedPct ?? 0),
                        ),
                      ),
                    )
                  : null;
              const sevenDayLeft =
                quota && sevenDayAvail
                  ? Math.max(
                      0,
                      Math.min(
                        100,
                        Math.round(
                          typeof quota.sevenDayLeftPct === "number"
                            ? quota.sevenDayLeftPct
                            : 100 - (quota.weeklyUsedPct ?? 0),
                        ),
                      ),
                    )
                  : null;

              const modelQuotas = quota?.modelQuotas ?? [];
              const modelAvgLeft =
                modelQuotas.length > 0
                  ? Math.max(
                      0,
                      Math.min(
                        100,
                        Math.round(
                          modelQuotas.reduce((sum, item) => sum + item.leftPct, 0) /
                            modelQuotas.length,
                        ),
                      ),
                    )
                  : null;

              const quotaLines: Array<{ label: string; leftPct: number; secondary?: boolean }> = [];
              if (row.isGeminiFamily) {
                const weeklyLeft = sevenDayLeft ?? modelAvgLeft ?? fiveHourLeft;
                if (weeklyLeft !== null) {
                  quotaLines.push({ label: "7d", leftPct: weeklyLeft });
                }
              } else {
                if (fiveHourLeft !== null) quotaLines.push({ label: "5h", leftPct: fiveHourLeft });
                if (sevenDayLeft !== null) quotaLines.push({ label: "7d", leftPct: sevenDayLeft, secondary: true });
                if (quotaLines.length === 0 && modelAvgLeft !== null) {
                  quotaLines.push({ label: "7d", leftPct: modelAvgLeft });
                }
              }

              const resetText = quota?.resetLabel || (quota?.turnsToday ? `今日 ${quota.turnsToday} 轮` : "");
              const isHeatmapFocused =
                Boolean(selectedHeatmapProvider) &&
                (selectedHeatmapProvider?.key === row.engine ||
                  engineToBrand(selectedHeatmapProvider?.key ?? "") === row.brand);

              return (
                <div
                  key={row.key}
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    setSelectedHeatmapProvider((prev) =>
                      prev &&
                      (prev.key === row.engine || engineToBrand(prev.key) === row.brand)
                        ? null
                        : { key: row.engine, label: row.accountName },
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedHeatmapProvider((prev) =>
                        prev &&
                        (prev.key === row.engine || engineToBrand(prev.key) === row.brand)
                          ? null
                          : { key: row.engine, label: row.accountName },
                      );
                    }
                  }}
                  className="tp-hairline-t"
                  style={{
                    padding: "10px 15px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    cursor: "pointer",
                    background: isHeatmapFocused ? "var(--m-card-soft)" : "transparent",
                    transition: "background-color 140ms ease",
                  }}
                >
                  {/* Left: Authentic Brand Logo + Account Name + CLI/API Tag + Reset Time */}
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 9,
                        background: "var(--m-subtle)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "var(--m-ink)",
                        flexShrink: 0,
                      }}
                    >
                      <BrandLogoIcon brand={row.brand} size={17} />
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 620,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {row.accountName}
                        </span>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 620,
                            padding: "1px 5px",
                            borderRadius: 5,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-3)",
                            flexShrink: 0,
                          }}
                        >
                          {row.connBadge}
                        </span>
                      </div>
                      {resetText && (
                        <div
                          className="tp-tabular"
                          style={{
                            fontSize: 10.5,
                            color: "var(--m-ink-3)",
                            marginTop: 2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {resetText}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right: Compact 1-Line (Gemini) or 2-Line (5h + 7d) Progress Bars */}
                  {quotaLines.length > 0 ? (
                    <div
                      style={{
                        width: 148,
                        flexShrink: 0,
                        display: "flex",
                        flexDirection: "column",
                        gap: 5,
                      }}
                    >
                      {quotaLines.map((line) => {
                        const lineColor =
                          quota?.status === "rerouted"
                            ? "var(--status-danger)"
                            : line.leftPct <= 20 || quota?.status === "warning"
                              ? "var(--status-warning)"
                              : line.secondary
                                ? "var(--m-ink-2)"
                                : "var(--m-ink)";
                        return (
                          <div
                            key={line.label}
                            style={{ display: "flex", alignItems: "center", gap: 5 }}
                          >
                            <span
                              className="tp-tabular"
                              style={{
                                width: 22,
                                fontSize: 10,
                                fontWeight: 580,
                                color: "var(--m-ink-3)",
                                textAlign: "right",
                                flexShrink: 0,
                              }}
                            >
                              {line.label}
                            </span>
                            <div
                              style={{
                                flex: 1,
                                height: 3.5,
                                borderRadius: 999,
                                background: "var(--m-subtle)",
                                overflow: "hidden",
                              }}
                            >
                              <div
                                style={{
                                  width: `${line.leftPct}%`,
                                  height: "100%",
                                  borderRadius: 999,
                                  background: lineColor,
                                }}
                              />
                            </div>
                            <span
                              className="tp-tabular"
                              style={{
                                width: 28,
                                fontSize: 10.5,
                                fontWeight: 600,
                                color: "var(--m-ink-2)",
                                textAlign: "right",
                                flexShrink: 0,
                              }}
                            >
                              {line.leftPct}%
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", whiteSpace: "nowrap", flexShrink: 0 }}>
                      {row.fallbackLabel}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* 3.5 Codex-Style Daily Token Usage Heatmap (supports single-provider drilldown) */}
        <MobileUsageHeatmapCard
          api={api}
          refreshSignal={heatmapRefreshSeq}
          provider={selectedHeatmapProvider?.key ?? null}
          providerLabel={selectedHeatmapProvider?.label ?? null}
          onSelectProvider={(prov) => setSelectedHeatmapProvider(prov)}
          onClearProvider={() => setSelectedHeatmapProvider(null)}
        />

        {/* 4. 远程能力与连接（远程控制 Mac + 宿主机连接） */}
        <div
          style={{
            borderRadius: 20,
            border: "0.5px solid rgba(0, 0, 0, 0.045)",
            background: "var(--m-surface)",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.03)",
            overflow: "hidden",
          }}
        >
          <button
            type="button"
            onClick={() => setRemoteControlOpen(true)}
            className="tp-tap"
            style={{
              width: "100%",
              minHeight: 54,
              padding: "12px 16px",
              border: "none",
              background: "transparent",
              color: "var(--m-ink)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: "var(--m-subtle)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  color: "var(--m-ink)",
                }}
              >
                <Monitor size={16} strokeWidth={1.9} />
              </span>
              <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1 }}>
                <span style={{ fontSize: 14, fontWeight: 620 }}>远程控制 Mac</span>
                <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                  屏幕画面 · 点击输入 · 防休眠与系统控制
                </span>
              </span>
            </span>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12,
                fontWeight: 600,
                color: mobileConnectInfo?.remoteControlEnabled ? "var(--status-online)" : "var(--m-ink-3)",
                flexShrink: 0,
              }}
            >
              <span>{mobileConnectInfo?.remoteControlEnabled ? "已开启" : "去开启"}</span>
              <ChevronRight size={15} style={{ color: "var(--m-ink-3)" }} />
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (hasNativeIosBridge) {
                postNativeBridge({ action: "openHostSetup" });
              } else {
                setSettingsOpen(true);
              }
            }}
            className="tp-hairline-t tp-tap"
            style={{
              width: "100%",
              minHeight: 52,
              padding: "12px 16px",
              borderLeft: "none",
              borderRight: "none",
              borderBottom: "none",
              background: "transparent",
              color: "var(--m-ink)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: "var(--m-subtle)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  color: "var(--m-ink-2)",
                }}
              >
                <Wifi size={15.5} strokeWidth={1.9} />
              </span>
              <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1 }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>远程连接与 Tailscale</span>
                <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                  {macHostName} · {connectionChannelLabel}
                </span>
              </span>
            </span>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12,
                fontWeight: 600,
                color: macOnline ? "var(--status-online)" : "var(--m-ink-3)",
                flexShrink: 0,
              }}
            >
              <span>{macOnline ? "在线" : "未连接"}</span>
              <ChevronRight size={15} style={{ color: "var(--m-ink-3)" }} />
            </span>
          </button>
        </div>

        {/* 5. 设置入口 */}
        <div
          style={{
            borderRadius: 20,
            border: "0.5px solid rgba(0, 0, 0, 0.045)",
            background: "var(--m-surface)",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.03)",
            overflow: "hidden",
          }}
        >
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="tp-tap"
            style={{
              width: "100%",
              minHeight: 52,
              padding: "12px 16px",
              border: "none",
              background: "transparent",
              color: "var(--m-ink)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontSize: 14, fontWeight: 500 }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: "var(--m-subtle)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--m-ink-2)",
                }}
              >
                <Settings size={15.5} strokeWidth={1.9} />
              </span>
              <span>{t("nav.settings", "设置")}</span>
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--m-ink-3)" }}>
              <span>{activeLanguagePack?.nativeName ?? "简体中文"} · {theme === "dark" ? "Dark" : "Light"}</span>
              <ChevronRight size={15} />
            </span>
          </button>
        </div>

        {/* 5c. 版本 footer */}
        <div
          className="tp-tabular"
          style={{
            padding: "4px 0 8px",
            textAlign: "center",
            fontSize: 11.5,
            color: "var(--m-ink-3)",
          }}
        >
          3pace Mobile · v0.1.7 · 本地优先
        </div>
        </div>
      </div>

      {/* My Account Homepage & Card (SwipeBackScreen) */}
      {profileHomeOpen && (
        <ProfileHomeScreen
          mode="me"
          snapshot={snapshot}
          api={api}
          onRefresh={onRefresh}
          onBack={() => setProfileHomeOpen(false)}
        />
      )}

      {/* Mac Remote Control Full-Screen Sheet */}
      {remoteControlOpen && (
        <RemoteControlSheet
          apiBase={apiBase}
          api={api}
          friends={snapshot.friends}
          onClose={() => {
            setRemoteControlOpen(false);
            void fetchMobileConnectInfo();
          }}
        />
      )}

      {/* Unified Settings Full-Screen Sheet (with left-edge swipe back) */}
      {settingsOpen && (
        <SwipeBackScreen onBack={() => setSettingsOpen(false)} disabled={pushSheetOpen}>
        <div
          style={{
            flex: 1,
            minHeight: 0,
            background: "var(--m-card-soft)",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div
            className="tp-safe-top tp-hairline-b"
            style={{
              background: "var(--m-surface)",
              paddingLeft: 12,
              paddingRight: 16,
              paddingBottom: 8,
            }}
          >
            <div style={{ height: 48, display: "flex", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="返回我的"
                className="tp-tap"
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                }}
              >
                <ArrowLeft size={19} strokeWidth={2.1} />
              </button>
              <span style={{ fontSize: 16, fontWeight: 500, color: "var(--m-ink)" }}>
                {t("nav.settings", "设置")}
              </span>
            </div>
          </div>

          <div
            className="tp-scroll-y"
            style={{
              flex: 1,
              minHeight: 0,
              padding: "14px 16px calc(28px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Group 1: Notifications & Appearance */}
              <div
                style={{
                  borderRadius: 20,
                  border: "0.5px solid var(--m-hairline)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                {hasNativeIosBridge && (
                  <button
                    type="button"
                    onClick={() => setPushSheetOpen(true)}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      minHeight: 50,
                      padding: "12px 16px",
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontSize: 14, fontWeight: 580 }}>
                      <Bell size={16} strokeWidth={1.85} style={{ color: "var(--m-ink-2)" }} />
                      <span>消息推送通知</span>
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: synced ? "var(--status-online)" : "var(--m-ink-3)" }}>
                      <span>{synced ? "已同步" : formatPermissionLabel(pushStatus)}</span>
                      <ChevronRight size={15} style={{ color: "var(--m-ink-3)" }} />
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onToggleTheme}
                  className={hasNativeIosBridge ? "tp-hairline-t tp-tap" : "tp-tap"}
                  style={{
                    width: "100%",
                    minHeight: 50,
                    padding: "12px 16px",
                    borderLeft: "none",
                    borderRight: "none",
                    borderBottom: "none",
                    borderTop: hasNativeIosBridge ? undefined : "none",
                    background: "transparent",
                    color: "var(--m-ink)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontSize: 14, fontWeight: 580 }}>
                    {theme === "dark" ? (
                      <Moon size={16} strokeWidth={1.85} style={{ color: "var(--m-ink-2)" }} />
                    ) : (
                      <Sun size={16} strokeWidth={1.85} style={{ color: "var(--m-ink-2)" }} />
                    )}
                    <span>外观主题</span>
                  </span>
                  <span style={{ fontSize: 12.5, color: "var(--m-ink-3)" }}>
                    {theme === "dark" ? "深色" : "浅色"}
                  </span>
                </button>
              </div>

              {/* Group 1b: Language & Foreign Language Packs */}
              <div
                style={{
                  borderRadius: 20,
                  border: "0.5px solid var(--m-hairline)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    padding: "12px 16px 10px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 7,
                      fontSize: 12,
                      fontWeight: 500,
                      color: "var(--m-ink-3)",
                    }}
                  >
                    <Globe size={13.5} strokeWidth={1.8} />
                    <span>{t("settings.language", "界面语言")}</span>
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--m-ink-3)" }}>
                    {activeLanguagePack?.nativeName ?? locale}
                  </span>
                </div>

                {/* Installed Languages Switcher */}
                <div
                  className="tp-hairline-t"
                  style={{
                    padding: "10px 14px 12px",
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 7,
                  }}
                >
                  {installedLanguagePacks.map((pack) => {
                    const isActive = pack.locale.toLowerCase() === locale.toLowerCase();
                    const isBusy = busyLocale === pack.locale;
                    return (
                      <button
                        key={pack.locale}
                        type="button"
                        disabled={Boolean(busyLocale)}
                        onClick={() => void setLocale(pack.locale)}
                        className="tp-tap"
                        style={{
                          height: 34,
                          minHeight: 34,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: isActive ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                          background: isActive ? "var(--m-capsule-bg)" : "var(--m-surface)",
                          color: isActive ? "var(--m-capsule-ink)" : "var(--m-ink)",
                          fontSize: 12.5,
                          fontWeight: isActive ? 500 : 400,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          opacity: busyLocale && !isBusy ? 0.55 : 1,
                        }}
                      >
                        {isBusy ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : isActive ? (
                          <Check size={12} strokeWidth={2.2} />
                        ) : null}
                        <span>{pack.nativeName}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Starter Foreign Language Packs 1-Click Install */}
                {installableLanguagePacks.length > 0 && (
                  <div className="tp-hairline-t" style={{ padding: "10px 16px 12px" }}>
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 400,
                        color: "var(--m-ink-3)",
                        marginBottom: 8,
                      }}
                    >
                      {t("settings.language_packs", "语言包插件")}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {installableLanguagePacks.map((pack) => {
                        const isBusy = busyLocale === pack.locale;
                        return (
                          <div
                            key={pack.locale}
                            style={{
                              padding: "8px 10px",
                              borderRadius: 12,
                              border: "1px solid var(--m-border)",
                              background: "var(--m-card-soft)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--m-ink)" }}>
                                {pack.nativeName}
                              </div>
                              <div style={{ fontSize: 11, fontWeight: 400, color: "var(--m-ink-3)" }}>
                                {pack.name} · {pack.locale}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={Boolean(busyLocale)}
                              onClick={() => void installPack(pack.locale)}
                              className="tp-tap"
                              style={{
                                height: 28,
                                minHeight: 28,
                                padding: "0 11px",
                                borderRadius: 999,
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 11.5,
                                fontWeight: 500,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                flexShrink: 0,
                                opacity: busyLocale && !isBusy ? 0.55 : 1,
                              }}
                            >
                              {isBusy ? (
                                <Loader2 size={11.5} className="animate-spin" />
                              ) : (
                                <Download size={11.5} strokeWidth={1.8} />
                              )}
                              <span>
                                {isBusy
                                  ? t("studio.installing", "安装中...")
                                  : t("studio.install", "安装")}
                              </span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Group 2: Host Connection & Pairing */}
              <div
                style={{
                  borderRadius: 20,
                  border: "0.5px solid var(--m-hairline)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                <div style={{ padding: "12px 16px 8px", fontSize: 12, fontWeight: 650, color: "var(--m-ink-3)" }}>
                  宿主机连接与配对
                </div>

                {hasNativeIosBridge && (
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(false);
                      postNativeBridge({ action: "openHostSetup" });
                    }}
                    className="tp-hairline-t tp-tap"
                    style={{
                      width: "100%",
                      minHeight: 50,
                      padding: "12px 16px",
                      borderLeft: "none",
                      borderRight: "none",
                      borderBottom: "none",
                      background: "transparent",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontSize: 14, fontWeight: 580 }}>
                      <Server size={16} strokeWidth={1.85} style={{ color: "var(--m-ink-2)" }} />
                      <span>扫码重新配对 / 切换宿主机</span>
                    </span>
                    <ChevronRight size={15} style={{ color: "var(--m-ink-3)" }} />
                  </button>
                )}

                <div
                  className="tp-hairline-t"
                  style={{
                    padding: "11px 16px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: "var(--m-ink-2)" }}>当前通道</span>
                  <span style={{ color: "var(--m-ink-3)", fontSize: 12 }}>
                    {connectionChannelLabel}
                  </span>
                </div>
                {(mobileConnectInfo?.tailscaleUrl || mobileConnectInfo?.tailscaleIp) && (
                  <div
                    className="tp-hairline-t"
                    style={{
                      padding: "11px 16px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: 13,
                    }}
                  >
                    <span style={{ color: "var(--m-ink-2)" }}>Tailscale 地址</span>
                    <span className="tp-tabular" style={{ color: "var(--m-ink-3)", fontSize: 12 }}>
                      {mobileConnectInfo.tailscaleMagicDns || mobileConnectInfo.tailscaleIp || mobileConnectInfo.tailscaleUrl}
                    </span>
                  </div>
                )}
              </div>

              {/* Group 3: Paired Devices */}
              <div
                style={{
                  borderRadius: 20,
                  border: "0.5px solid var(--m-hairline)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                <div style={{ padding: "12px 16px 10px", fontSize: 12, fontWeight: 650, color: "var(--m-ink-3)" }}>
                  已配对设备
                </div>
                {snapshot.me.pairedDevices.length === 0 ? (
                  <div className="tp-hairline-t" style={{ padding: "12px 16px", fontSize: 12.5, color: "var(--m-ink-3)" }}>
                    暂无其他已配对设备
                  </div>
                ) : (
                  snapshot.me.pairedDevices.map((dev) => (
                    <div
                      key={dev.id}
                      className="tp-hairline-t"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "10px 16px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <span
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 9,
                            background: "var(--m-subtle)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {dev.platform === "mac" ? <Laptop size={14} /> : <Smartphone size={14} />}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {dev.name}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                            最近活跃 · {formatShortTime(dev.lastSeenAt)}
                          </div>
                        </div>
                      </div>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: dev.online ? "var(--status-online)" : "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        <span
                          style={{
                            width: 5.5,
                            height: 5.5,
                            borderRadius: 999,
                            background: dev.online ? "var(--status-online)" : "var(--m-ink-muted)",
                          }}
                        />
                        {dev.online ? "直连中" : "休眠"}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <div style={{ textAlign: "center", fontSize: 11.5, color: "var(--m-ink-3)", paddingTop: 4 }}>
                3pace Mobile · v0.1.7
              </div>
            </div>
          </div>
        </div>
        </SwipeBackScreen>
      )}

      {/* Push Notification Settings Sheet */}
      {pushSheetOpen && (
        <div className="tp-sheet-backdrop" style={{ zIndex: 90 }} onClick={() => setPushSheetOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px 12px" }}
            >
              <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>消息推送通知</span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setPushSheetOpen(false)}
                style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  padding: "11px 13px",
                  borderRadius: 13,
                  background: "var(--m-card-soft)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontSize: 13,
                }}
              >
                <span style={{ color: "var(--m-ink-3)" }}>系统通知权限</span>
                <span style={{ fontWeight: 620, color: "var(--m-ink)" }}>
                  {formatPermissionLabel(pushStatus)} · {synced ? "已同步" : "未同步"}
                </span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)" }}>
                  APNs Push Gateway URL
                </label>
                <input
                  value={gatewayUrl}
                  onChange={(e) => setGatewayUrl(e.target.value)}
                  placeholder="https://push.3pace.app"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  style={{
                    height: 42,
                    borderRadius: 12,
                    padding: "0 13px",
                    border: "1px solid var(--m-border)",
                    background: "var(--m-card-soft)",
                    color: "var(--m-ink)",
                    fontFamily: "var(--font-mono)",
                    fontSize: 12.5,
                    outline: "none",
                  }}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 2 }}>
                <button
                  type="button"
                  onClick={handleEnablePush}
                  className="tp-tap"
                  style={{
                    height: 42,
                    borderRadius: 12,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 13.5,
                    fontWeight: 650,
                    gap: 6,
                  }}
                >
                  <Bell size={14} />
                  <span>开启推送</span>
                </button>
                <button
                  type="button"
                  onClick={handleSendTestPush}
                  className="tp-tap"
                  style={{
                    height: 42,
                    borderRadius: 12,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 13.5,
                    fontWeight: 650,
                    gap: 6,
                  }}
                >
                  <Send size={13.5} />
                  <span>发送测试</span>
                </button>
              </div>

              {(pushNotice || pushStatus?.error) && (
                <div style={{ fontSize: 12, color: pushStatus?.error ? "var(--status-danger)" : "var(--m-ink-3)" }}>
                  {pushStatus?.error ?? pushNotice}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Inline Profile Edit Sheet (name, bio, presence) */}
      {editSheetOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setEditSheetOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
              }}
            >
              <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
                编辑个人资料
              </span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setEditSheetOpen(false)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div
              className="tp-scroll-y"
              style={{ padding: "16px 16px 20px", display: "flex", flexDirection: "column", gap: 14 }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>
                  昵称
                </label>
                <input
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="输入你的昵称"
                  style={{
                    height: 42,
                    borderRadius: 12,
                    padding: "0 12px",
                    border: "1px solid var(--m-border)",
                    background: "var(--m-canvas)",
                    color: "var(--m-ink)",
                    fontSize: 14.5,
                    outline: "none",
                  }}
                />
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>
                  个人简介
                </label>
                <textarea
                  value={bioDraft}
                  onChange={(e) => setBioDraft(e.target.value)}
                  rows={3}
                  placeholder="一句话介绍你自己（将同步展示给 P2P 好友）"
                  style={{
                    borderRadius: 12,
                    padding: "10px 12px",
                    border: "1px solid var(--m-border)",
                    background: "var(--m-canvas)",
                    color: "var(--m-ink)",
                    fontSize: 13.5,
                    lineHeight: 1.5,
                    outline: "none",
                  }}
                />
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>
                  在线状态
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                  {PRESENCE_OPTIONS.map((opt) => {
                    const active = presenceDraft === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setPresenceDraft(opt.value)}
                        className="tp-tap"
                        style={{
                          height: 38,
                          minHeight: 38,
                          borderRadius: 10,
                          border: active
                            ? "1px solid var(--m-capsule-bg)"
                            : "1px solid var(--m-border)",
                          background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                          color: active ? "var(--m-capsule-ink)" : "var(--m-ink)",
                          fontSize: 13,
                          fontWeight: active ? 650 : 500,
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            width: 6.5,
                            height: 6.5,
                            borderRadius: 999,
                            background: opt.dot,
                          }}
                        />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {profileError && (
                <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{profileError}</div>
              )}

              <button
                type="button"
                disabled={savingProfile || !nameDraft.trim()}
                onClick={() => void handleSaveProfile()}
                className="tp-tap"
                style={{
                  height: 44,
                  borderRadius: 12,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 14.5,
                  fontWeight: 650,
                  opacity: savingProfile || !nameDraft.trim() ? 0.5 : 1,
                }}
              >
                {savingProfile ? "保存中…" : "保存并同步"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Model Lab Sheet: Rankings Only */}
      {modelLabOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setModelLabOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" style={{ maxHeight: "88vh" }} onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
              }}
            >
              <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
                模型实验室
              </span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setModelLabOpen(false)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Segmented Sort Control: 综合智商 / 编程能力 / 本地胜率 / 响应速度 */}
            <div className="tp-hairline-b" style={{ padding: "10px 16px" }}>
              <div
                className="tp-capsule-strip"
                style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}
              >
                {(
                  [
                    { id: "intelligence", label: "综合智商" },
                    { id: "coding", label: "编程能力" },
                    { id: "winrate", label: "本地胜率" },
                    { id: "speed", label: "响应速度" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRankSort(opt.id)}
                    className={`tp-capsule-pill ${rankSort === opt.id ? "is-active" : ""}`}
                    style={{ justifyContent: "center", padding: "0 4px", fontSize: 11.5 }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="tp-scroll-y">
              {rankedModels.length === 0 ? (
                <div
                  style={{
                    padding: "40px 20px",
                    textAlign: "center",
                    fontSize: 13.5,
                    color: "var(--m-ink-3)",
                  }}
                >
                  暂无模型评测数据
                </div>
              ) : (
                rankedModels.map((m, idx) => {
                  const winPct = normalizeRatePercent(m.localApprovalRate);
                  const primary = renderPrimaryMetric(m);
                  const modelBrand = resolveModelBrand(m.model, m.engine, m.vendor);
                  return (
                    <div
                      key={m.id}
                      className="tp-hairline-b"
                      style={{
                        padding: "11px 16px",
                        background: "var(--m-canvas)",
                        display: "flex",
                        alignItems: "center",
                        gap: 11,
                      }}
                    >
                      <span
                        className="tp-tabular"
                        style={{
                          width: 26,
                          fontSize: 12.5,
                          fontWeight: idx < 3 ? 500 : 400,
                          color: idx < 3 ? "var(--m-ink)" : "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        #{idx + 1}
                      </span>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          {modelBrand && <BrandLogoIcon brand={modelBrand} size={13.5} />}
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 500,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {m.displayName}
                          </span>
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: "1px 6px",
                              borderRadius: 6,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-3)",
                              flexShrink: 0,
                            }}
                          >
                            {m.engine}
                          </span>
                        </div>
                        <div
                          className="tp-tabular"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            fontSize: 11,
                            color: "var(--m-ink-3)",
                            marginTop: 3,
                            flexWrap: "wrap",
                          }}
                        >
                          <span>智商 {m.aaIntelligence ?? "—"}</span>
                          <span>·</span>
                          <span>编程 {m.aaCoding}</span>
                          <span>·</span>
                          <span>胜率 {winPct}%</span>
                          <span>·</span>
                          <span>{m.avgDurationSec > 0 ? `${m.avgDurationSec}s` : "—"}</span>
                        </div>
                      </div>

                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div
                          className="tp-tabular"
                          style={{ fontSize: 14, fontWeight: 700, color: "var(--m-ink)" }}
                        >
                          {primary.value}
                        </div>
                        <div style={{ fontSize: 10, color: "var(--m-ink-3)" }}>{primary.label}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
