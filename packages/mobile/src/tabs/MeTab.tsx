import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppBootstrapSnapshot,
  EngineAccountStatus,
  ModelBenchmarkEntry,
} from "@3pace/shared";
import { PersonAvatar } from "@3pace/ui";
import {
  Bell,
  Camera,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  Laptop,
  Moon,
  Pencil,
  RefreshCw,
  Send,
  Server,
  Smartphone,
  Sun,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { MobileRootHeader } from "../MobileHeader.tsx";

export interface MeTabProps {
  snapshot: AppBootstrapSnapshot;
  api?: MobileApiClient;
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
  "calc(88px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))";

const PUSH_GATEWAY_STORAGE_KEY = "3pace-mobile-push-gateway";

const PRESENCE_OPTIONS: Array<{ value: UserPresence; label: string; dot: string }> = [
  { value: "online", label: "在线", dot: "var(--status-online)" },
  { value: "focus", label: "专注", dot: "var(--status-warning)" },
  { value: "busy", label: "忙碌", dot: "var(--status-danger)" },
];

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

export function MeTab({ snapshot, api, theme, onToggleTheme, onRefresh }: MeTabProps) {
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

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

  // Native iOS APNs push bridge state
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

  useEffect(() => {
    void fetchEngines();
  }, [fetchEngines]);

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

  const connectedEngines = useMemo(
    () =>
      engines.filter((e) => Boolean(e.available || e.cliInstalled || e.apiKeyConfigured)),
    [engines],
  );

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

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([onRefresh(), fetchEngines()]);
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
        title="我的"
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        rightAction={
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="tp-filter-capsule"
          >
            <RefreshCw size={12.5} />
            <span>{refreshing ? "同步中…" : "同步"}</span>
          </button>
        }
      />

      <div
        className="tp-scroll-y tp-tab-content-pad"
        style={{
          padding: "8px 16px 0",
          paddingBottom: TAB_SCROLL_PAD,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {/* 1. 个人主页 Card (Clean pure-white / dark-surface card with 1px hairline border) */}
        <div
          style={{
            borderRadius: 16,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            overflow: "hidden",
          }}
        >
          <div style={{ padding: "15px 15px 13px", display: "flex", alignItems: "flex-start", gap: 13 }}>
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
                size={56}
                online={snapshot.me.p2pOnline}
              />
              <span
                style={{
                  position: "absolute",
                  right: -2,
                  bottom: -2,
                  width: 20,
                  height: 20,
                  borderRadius: 999,
                  background: "var(--m-surface)",
                  border: "1px solid var(--m-border-strong)",
                  color: "var(--m-ink)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Camera size={10.5} />
              </span>
            </button>

            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: 18,
                      fontWeight: 700,
                      letterSpacing: "-0.02em",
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
                      padding: "2px 7px",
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

                {api && (
                  <button
                    type="button"
                    onClick={openProfileEditor}
                    className="tp-tap"
                    style={{
                      height: 28,
                      minHeight: 28,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-canvas)",
                      color: "var(--m-ink-2)",
                      fontSize: 11.5,
                      fontWeight: 600,
                      gap: 4,
                      flexShrink: 0,
                    }}
                  >
                    <Pencil size={11} />
                    <span>编辑</span>
                  </button>
                )}
              </div>

              <div
                style={{
                  fontSize: 12.5,
                  color: snapshot.me.bio ? "var(--m-ink-2)" : "var(--m-ink-3)",
                  marginTop: 4,
                  lineHeight: 1.4,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {snapshot.me.bio || "未填写个人简介"}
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
                {snapshot.me.deviceName} · {macOnline ? `已直连 ${macHostName}` : `等待连接 ${macHostName}`}
              </div>
            </div>
          </div>

          {/* Permanent Iroh P2P Node Card copy row directly inside card via hairline */}
          <div
            className="tp-hairline-t"
            style={{
              padding: "10px 15px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: "var(--m-ink-3)" }}>
                Iroh P2P 节点名片
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  fontFamily: "var(--font-mono)",
                  color: "var(--m-ink)",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {irohUri}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyIroh()}
              className="tp-tap"
              style={{
                height: 28,
                minHeight: 28,
                padding: "0 11px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-canvas)",
                color: "var(--m-ink)",
                fontSize: 11.5,
                fontWeight: 600,
                gap: 4,
                flexShrink: 0,
              }}
            >
              {copied ? <Check size={11.5} /> : <Copy size={11.5} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>
        </div>

        {/* 2. 模型实验室 Entry Row (READ-ONLY RANKINGS ONLY) */}
        <button
          type="button"
          onClick={() => setModelLabOpen(true)}
          className="tp-tap"
          style={{
            width: "100%",
            minHeight: 52,
            padding: "12px 15px",
            borderRadius: 16,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            textAlign: "left",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <Cpu size={16} strokeWidth={1.8} style={{ color: "var(--m-ink)", flexShrink: 0 }} />
            <span style={{ fontSize: 14, fontWeight: 650 }}>模型实验室</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <span className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
              能力榜单 · 共 {snapshot.models.length} 个模型
            </span>
            <ChevronRight size={15} style={{ color: "var(--m-ink-3)" }} />
          </div>
        </button>

        {/* 3. 已连接引擎与配额 (Dynamic Connected-Only) */}
        <div
          style={{
            borderRadius: 16,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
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
              已连接引擎与配额
            </span>
            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
              {enginesLoading && connectedEngines.length === 0
                ? "检测中…"
                : `${connectedEngines.length} 个已连接`}
            </span>
          </div>

          {connectedEngines.length === 0 ? (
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
            connectedEngines.map((eng) => {
              const quota = eng.quota;
              const activeModel = eng.defaultModelLabel || eng.defaultModel;
              const connBadge = eng.cliInstalled ? "CLI" : eng.apiKeyConfigured ? "API" : "已连接";

              let quotaBarPct: number | null = null;
              let quotaPrimaryLabel = "";
              if (quota) {
                if (typeof quota.fiveHourLeftPct === "number") {
                  quotaBarPct = Math.max(0, Math.min(100, 100 - quota.fiveHourLeftPct));
                  quotaPrimaryLabel = `5h 剩余 ${Math.round(quota.fiveHourLeftPct)}%`;
                } else if (typeof quota.fiveHourUsedPct === "number") {
                  quotaBarPct = Math.max(0, Math.min(100, quota.fiveHourUsedPct));
                  quotaPrimaryLabel = `5h 已用 ${Math.round(quota.fiveHourUsedPct)}%`;
                }
              }

              const barColor =
                quota?.status === "rerouted"
                  ? "var(--status-danger)"
                  : quota?.status === "warning"
                    ? "var(--status-warning)"
                    : "var(--m-ink)";

              return (
                <div
                  key={eng.engine}
                  className="tp-hairline-t"
                  style={{
                    padding: "11px 15px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 999,
                          background: "var(--status-online)",
                          flexShrink: 0,
                        }}
                      />
                      <span
                        style={{
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {eng.label}
                      </span>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          padding: "1px 6px",
                          borderRadius: 6,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        {connBadge}
                      </span>
                    </div>
                    <span
                      style={{
                        fontSize: 11.5,
                        color: "var(--m-ink-2)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        maxWidth: "46%",
                        textAlign: "right",
                      }}
                    >
                      {activeModel}
                    </span>
                  </div>

                  {quota && quotaBarPct !== null && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div
                        style={{
                          width: "100%",
                          height: 4,
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            width: `${quotaBarPct}%`,
                            height: "100%",
                            borderRadius: 999,
                            background: barColor,
                          }}
                        />
                      </div>
                      <div
                        className="tp-tabular"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 11,
                          color: "var(--m-ink-3)",
                        }}
                      >
                        <span>
                          {quotaPrimaryLabel}
                          {typeof quota.sevenDayLeftPct === "number"
                            ? ` · 7d 剩余 ${Math.round(quota.sevenDayLeftPct)}%`
                            : quota.weeklyUsedPct > 0
                              ? ` · 7d 已用 ${Math.round(quota.weeklyUsedPct)}%`
                              : ""}
                        </span>
                        <span>
                          {quota.resetLabel
                            ? quota.resetLabel
                            : quota.turnsToday > 0
                              ? `今日 ${quota.turnsToday} 轮`
                              : quota.planLabel ?? ""}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* 4. 推送通知 (APNs) & 宿主机连接 (Native iOS Bridge ONLY) */}
        {hasNativeIosBridge && (
          <div
            style={{
              borderRadius: 16,
              border: "1px solid var(--m-border)",
              background: "var(--m-surface)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                padding: "12px 15px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Bell size={15.5} strokeWidth={1.8} />
                <span style={{ fontSize: 13.5, fontWeight: 650 }}>消息推送通知</span>
              </div>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: synced ? "var(--status-online)" : "var(--m-ink-3)",
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    background: synced ? "var(--status-online)" : "var(--m-ink-muted)",
                  }}
                />
                {synced ? "已同步" : "未同步"}
              </span>
            </div>

            <div
              className="tp-hairline-t"
              style={{
                padding: "10px 15px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: 12.5,
              }}
            >
              <span style={{ color: "var(--m-ink-3)" }}>通知权限</span>
              <span style={{ fontWeight: 600, color: "var(--m-ink)" }}>
                {formatPermissionLabel(pushStatus)}
              </span>
            </div>

            <div
              className="tp-hairline-t"
              style={{
                padding: "11px 15px 13px",
                display: "flex",
                flexDirection: "column",
                gap: 9,
              }}
            >
              <label style={{ fontSize: 11.5, fontWeight: 600, color: "var(--m-ink-3)" }}>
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
                  height: 38,
                  borderRadius: 10,
                  padding: "0 11px",
                  border: "1px solid var(--m-border)",
                  background: "var(--m-canvas)",
                  color: "var(--m-ink)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 12,
                  outline: "none",
                }}
              />

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <button
                  type="button"
                  onClick={handleEnablePush}
                  className="tp-tap"
                  style={{
                    height: 36,
                    minHeight: 36,
                    borderRadius: 10,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    gap: 5,
                  }}
                >
                  <Bell size={13} />
                  <span>开启推送通知</span>
                </button>
                <button
                  type="button"
                  onClick={handleSendTestPush}
                  className="tp-tap"
                  style={{
                    height: 36,
                    minHeight: 36,
                    borderRadius: 10,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-canvas)",
                    color: "var(--m-ink)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    gap: 5,
                  }}
                >
                  <Send size={12.5} />
                  <span>发送测试推送</span>
                </button>
              </div>

              {(pushNotice || pushStatus?.error) && (
                <div
                  style={{
                    fontSize: 11.5,
                    color: pushStatus?.error ? "var(--status-danger)" : "var(--m-ink-3)",
                  }}
                >
                  {pushStatus?.error ?? pushNotice}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => postNativeBridge({ action: "openHostSetup" })}
              className="tp-hairline-t tp-tap"
              style={{
                width: "100%",
                minHeight: 44,
                padding: "10px 15px",
                borderLeft: "none",
                borderRight: "none",
                borderBottom: "none",
                background: "transparent",
                color: "var(--m-ink)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                <Server size={14} />
                <span>切换电脑宿主机地址</span>
              </span>
              <ChevronRight size={15} style={{ color: "var(--m-ink-3)" }} />
            </button>
          </div>
        )}

        {/* 5a. 外观模式 (浅色 / 深色) */}
        <div
          style={{
            borderRadius: 16,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
            padding: "12px 15px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            {theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
            <span style={{ fontSize: 14, fontWeight: 650 }}>外观模式</span>
          </div>

          <div className="tp-capsule-strip">
            <button
              type="button"
              onClick={() => {
                if (theme !== "light") onToggleTheme();
              }}
              className={`tp-capsule-pill ${theme === "light" ? "is-active" : ""}`}
            >
              浅色
            </button>
            <button
              type="button"
              onClick={() => {
                if (theme !== "dark") onToggleTheme();
              }}
              className={`tp-capsule-pill ${theme === "dark" ? "is-active" : ""}`}
            >
              深色
            </button>
          </div>
        </div>

        {/* 5b. 已配对设备 */}
        <div
          style={{
            borderRadius: 16,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
            overflow: "hidden",
          }}
        >
          <div style={{ padding: "12px 15px 10px", fontSize: 13, fontWeight: 650, color: "var(--m-ink)" }}>
            已配对设备
          </div>
          {snapshot.me.pairedDevices.map((dev) => (
            <div
              key={dev.id}
              className="tp-hairline-t"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "10px 15px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    background: "var(--m-subtle)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {dev.platform === "mac" ? <Laptop size={15} /> : <Smartphone size={15} />}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13.5,
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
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
          ))}
        </div>

        {/* 5c. 版本 footer */}
        <div
          className="tp-tabular"
          style={{
            padding: "6px 0 8px",
            textAlign: "center",
            fontSize: 11.5,
            color: "var(--m-ink-3)",
          }}
        >
          3pace Mobile · v0.1.7
        </div>
      </div>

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

      {/* Read-Only Model Lab Rankings Sheet */}
      {modelLabOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setModelLabOpen(false)}>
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
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
                  模型实验室 · 能力榜单
                </span>
              </div>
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
                          fontWeight: idx < 3 ? 750 : 600,
                          color: idx < 3 ? "var(--m-ink)" : "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        #{idx + 1}
                      </span>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 650,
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
