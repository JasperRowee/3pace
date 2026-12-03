import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Battery,
  BatteryCharging,
  Coffee,
  Command,
  Cpu,
  Lock,
  Monitor,
  Play,
  Power,
  RefreshCw,
  Send,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { appendAuthTokenToUrl, getAuthHeaders } from "../api.ts";

export interface RemoteControlActionLog {
  id: string;
  action: string;
  detail: string;
  at: number;
  ok: boolean;
}

export interface RemoteControlStatus {
  ok: boolean;
  enabled: boolean;
  platform: string;
  hostname: string;
  uptimeSec: number;
  cpuLoad: [number, number, number];
  memory: {
    totalBytes: number;
    usedBytes: number;
    usedPct: number;
  };
  battery: { pct: number; charging: boolean } | null;
  frontmostApp: string | null;
  caffeinateActive: boolean;
  recentActions: RemoteControlActionLog[];
}

export interface RemoteControlSheetProps {
  apiBase: string;
  onClose: () => void;
}

function formatUptime(sec: number): string {
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return `${days}天${hrs % 24}时`;
  }
  return hrs > 0 ? `${hrs}时${mins}分` : `${mins}分`;
}

export function RemoteControlSheet({ apiBase, onClose }: RemoteControlSheetProps) {
  const base = apiBase.replace(/\/+$/, "");
  const [status, setStatus] = useState<RemoteControlStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const [screenNonce, setScreenNonce] = useState(() => Date.now());
  const [screenError, setScreenError] = useState<string | null>(null);
  const [autoRefreshSec, setAutoRefreshSec] = useState<0 | 2 | 5>(0);
  const [clickMode, setClickMode] = useState<"left" | "double" | "right">("left");
  const [tapDot, setTapDot] = useState<{ x: number; y: number } | null>(null);

  const [textDraft, setTextDraft] = useState("");
  const [volume, setVolume] = useState(50);
  const [muted, setMuted] = useState(false);
  const [appDraft, setAppDraft] = useState("");

  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, ok = true) => {
    setToast({ ok, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch(`${base}/api/remote-control/status`, {
        headers: { ...getAuthHeaders() },
      });
      if (res.status === 403) {
        setStatus((prev) =>
          prev
            ? { ...prev, enabled: false }
            : {
                ok: true,
                enabled: false,
                platform: "darwin",
                hostname: "Mac",
                uptimeSec: 0,
                cpuLoad: [0, 0, 0],
                memory: { totalBytes: 0, usedBytes: 0, usedPct: 0 },
                battery: null,
                frontmostApp: null,
                caffeinateActive: false,
                recentActions: [],
              },
        );
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as RemoteControlStatus;
      setStatus(data);
    } catch {
      // ignore network error
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void fetchStatus();
    const timer = window.setInterval(() => void fetchStatus(), 6000);
    return () => window.clearInterval(timer);
  }, [fetchStatus]);

  useEffect(() => {
    if (!status?.enabled || autoRefreshSec === 0) return;
    const timer = window.setInterval(() => {
      setScreenNonce(Date.now());
    }, autoRefreshSec * 1000);
    return () => window.clearInterval(timer);
  }, [status?.enabled, autoRefreshSec]);

  const handleToggleEnabled = async (next: boolean) => {
    setEnabling(true);
    try {
      const res = await fetch(`${base}/api/connect/mobile/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ remoteControlEnabled: next }),
      });
      if (res.ok) {
        showToast(next ? "已开启远程控制" : "已关闭远程控制");
        await fetchStatus();
        if (next) setScreenNonce(Date.now());
      } else {
        showToast("操作失败，请检查电脑端连接", false);
      }
    } catch {
      showToast("无法连接电脑端", false);
    } finally {
      setEnabling(false);
    }
  };

  const runAction = async (payload: Record<string, unknown>, refreshScreenAfter = false) => {
    try {
      const res = await fetch(`${base}/api/remote-control/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        detail?: string;
        message?: string;
        caffeinateActive?: boolean;
      };
      if (res.ok && data.ok) {
        if (data.detail) showToast(data.detail, true);
        if (typeof data.caffeinateActive === "boolean") {
          setStatus((prev) => (prev ? { ...prev, caffeinateActive: data.caffeinateActive! } : prev));
        }
        if (refreshScreenAfter) {
          window.setTimeout(() => setScreenNonce(Date.now()), 320);
        }
        void fetchStatus();
      } else {
        showToast(data.message || "执行失败", false);
      }
    } catch {
      showToast("网络异常，操作未送达", false);
    }
  };

  const handleScreenTap = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setTapDot({ x, y });
    window.setTimeout(() => setTapDot(null), 500);
    void runAction({ action: "click", x, y, button: clickMode }, true);
  };

  const screenSrc = appendAuthTokenToUrl(
    `${base}/api/remote-control/screen?width=960&t=${screenNonce}`,
  );

  const quickHotkeys: Array<{ label: string; key: string; modifiers?: string[] }> = [
    { label: "回车", key: "return" },
    { label: "Esc", key: "escape" },
    { label: "空格", key: "space" },
    { label: "切应用", key: "tab", modifiers: ["cmd"] },
    { label: "复制", key: "c", modifiers: ["cmd"] },
    { label: "粘贴", key: "v", modifiers: ["cmd"] },
  ];

  const quickApps = ["Cursor", "Safari", "Terminal", "Finder"];

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 80,
        background: "var(--m-canvas)",
        display: "flex",
        flexDirection: "column",
        animation: "tpPushIn 0.2s cubic-bezier(0.22, 1, 0.36, 1)",
      }}
    >
      {/* Header */}
      <div
        className="tp-safe-top tp-hairline-b"
        style={{
          background: "var(--m-surface)",
          paddingLeft: 16,
          paddingRight: 16,
          paddingBottom: 10,
        }}
      >
        <div
          style={{
            height: 48,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <Monitor size={18} strokeWidth={2} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "var(--m-ink)" }}>
                远程控制 Mac
              </div>
              {status?.hostname && (
                <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                  {status.hostname}
                  {status.frontmostApp ? ` · ${status.frontmostApp}` : ""}
                </div>
              )}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {status?.enabled && (
              <button
                type="button"
                onClick={() => void handleToggleEnabled(false)}
                disabled={enabling}
                className="tp-tap"
                style={{
                  height: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                关闭
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭远程控制"
              className="tp-tap"
              style={{
                width: 32,
                height: 32,
                borderRadius: 999,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div
          style={{
            position: "fixed",
            top: "calc(max(var(--tp-safe-top, 0px), env(safe-area-inset-top, 0px), 0px) + 60px)",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 95,
            padding: "7px 14px",
            borderRadius: 999,
            background: toast.ok ? "var(--m-capsule-bg)" : "#DC2626",
            color: toast.ok ? "var(--m-capsule-ink)" : "#FFFFFF",
            fontSize: 12.5,
            fontWeight: 600,
            boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
            whiteSpace: "nowrap",
            maxWidth: "88vw",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {toast.text}
        </div>
      )}

      {/* Body */}
      <div
        className="tp-scroll-y"
        style={{
          flex: 1,
          minHeight: 0,
          padding: "14px 16px calc(28px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {loading ? (
            <div style={{ padding: 36, textAlign: "center", fontSize: 13.5, color: "var(--m-ink-3)" }}>
              正在读取 Mac 远程控制状态…
            </div>
          ) : !status?.enabled ? (
            <div
              style={{
                borderRadius: 18,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                padding: "24px 18px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 12,
                textAlign: "center",
              }}
            >
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 16,
                  background: "var(--m-subtle)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--m-ink)",
                }}
              >
                <Power size={22} />
              </div>
              <div style={{ fontSize: 15.5, fontWeight: 700, color: "var(--m-ink)" }}>
                电脑端远程控制未开启
              </div>
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                开启后可实时查看 Mac 屏幕、点按操作、输入文字、防休眠与系统控制。首次使用需在 Mac 授予「屏幕录制」与「辅助功能」权限。
              </div>
              <button
                type="button"
                disabled={enabling}
                onClick={() => void handleToggleEnabled(true)}
                className="tp-tap"
                style={{
                  marginTop: 4,
                  height: 44,
                  padding: "0 24px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 14,
                  fontWeight: 650,
                }}
              >
                {enabling ? "正在开启…" : "一键开启远程控制"}
              </button>
            </div>
          ) : (
            <>
              {/* 1. Mac Live Metrics Strip */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, 1fr)",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    borderRadius: 14,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    padding: "10px 12px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--m-ink-3)" }}>
                    {status.battery?.charging ? <BatteryCharging size={13} /> : <Battery size={13} />}
                    <span>电量</span>
                  </div>
                  <div className="tp-tabular" style={{ marginTop: 4, fontSize: 15, fontWeight: 700, color: "var(--m-ink)" }}>
                    {status.battery ? `${status.battery.pct}%` : "电源供电"}
                  </div>
                </div>

                <div
                  style={{
                    borderRadius: 14,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    padding: "10px 12px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--m-ink-3)" }}>
                    <Cpu size={13} />
                    <span>内存占用</span>
                  </div>
                  <div className="tp-tabular" style={{ marginTop: 4, fontSize: 15, fontWeight: 700, color: "var(--m-ink)" }}>
                    {Math.round(status.memory?.usedPct ?? 0)}%
                  </div>
                </div>

                <div
                  style={{
                    borderRadius: 14,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    padding: "10px 12px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--m-ink-3)" }}>
                    <Coffee size={13} />
                    <span>运行时间</span>
                  </div>
                  <div className="tp-tabular" style={{ marginTop: 4, fontSize: 14, fontWeight: 700, color: "var(--m-ink)" }}>
                    {formatUptime(status.uptimeSec)}
                  </div>
                </div>
              </div>

              {/* 2. Live Screen Preview + Tap-to-Click */}
              <div
                style={{
                  borderRadius: 18,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    padding: "10px 12px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    borderBottom: "0.5px solid var(--m-hairline)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    {(["left", "double", "right"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setClickMode(m)}
                        style={{
                          height: 26,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "none",
                          background: clickMode === m ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                          color: clickMode === m ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {m === "left" ? "单击" : m === "double" ? "双击" : "右键"}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => setAutoRefreshSec((prev) => (prev === 0 ? 2 : prev === 2 ? 5 : 0))}
                      style={{
                        height: 26,
                        padding: "0 9px",
                        borderRadius: 999,
                        border: "none",
                        background: autoRefreshSec > 0 ? "rgba(22,163,74,0.12)" : "var(--m-subtle)",
                        color: autoRefreshSec > 0 ? "#16A34A" : "var(--m-ink-2)",
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {autoRefreshSec > 0 ? `自动 ${autoRefreshSec}s` : "手动刷新"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setScreenError(null);
                        setScreenNonce(Date.now());
                      }}
                      aria-label="刷新屏幕"
                      className="tp-tap"
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        border: "none",
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                      }}
                    >
                      <RefreshCw size={13.5} />
                    </button>
                  </div>
                </div>

                <div
                  onClick={handleScreenTap}
                  style={{
                    position: "relative",
                    width: "100%",
                    aspectRatio: "16 / 10",
                    background: "#0B0D0E",
                    cursor: "crosshair",
                    overflow: "hidden",
                  }}
                >
                  {screenError ? (
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 8,
                        padding: 20,
                        textAlign: "center",
                        color: "rgba(255,255,255,0.75)",
                        fontSize: 12.5,
                      }}
                    >
                      <span>{screenError}</span>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setScreenError(null);
                          setScreenNonce(Date.now());
                        }}
                        style={{
                          padding: "6px 14px",
                          borderRadius: 999,
                          border: "1px solid rgba(255,255,255,0.25)",
                          background: "transparent",
                          color: "#fff",
                          fontSize: 12,
                        }}
                      >
                        重试截屏
                      </button>
                    </div>
                  ) : (
                    <img
                      src={screenSrc}
                      alt="Mac 屏幕画面"
                      draggable={false}
                      onError={() => setScreenError("截屏失败，请确认 Mac 已授予 3pace「屏幕录制」权限")}
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "contain",
                        display: "block",
                        userSelect: "none",
                      }}
                    />
                  )}
                  {tapDot && (
                    <span
                      style={{
                        position: "absolute",
                        left: `${tapDot.x * 100}%`,
                        top: `${tapDot.y * 100}%`,
                        width: 24,
                        height: 24,
                        marginLeft: -12,
                        marginTop: -12,
                        borderRadius: 999,
                        border: "2px solid #fff",
                        background: "rgba(255,255,255,0.35)",
                        pointerEvents: "none",
                      }}
                    />
                  )}
                </div>

                {/* Screen Scroll & Input Footer */}
                <div
                  style={{
                    padding: "10px 12px",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    borderTop: "0.5px solid var(--m-hairline)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void runAction({ action: "scroll", dy: 320 }, true)}
                    className="tp-tap"
                    style={{
                      height: 32,
                      padding: "0 10px",
                      borderRadius: 10,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 600,
                      gap: 4,
                    }}
                  >
                    <ArrowUp size={13.5} />
                    上滚
                  </button>
                  <button
                    type="button"
                    onClick={() => void runAction({ action: "scroll", dy: -320 }, true)}
                    className="tp-tap"
                    style={{
                      height: 32,
                      padding: "0 10px",
                      borderRadius: 10,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 600,
                      gap: 4,
                    }}
                  >
                    <ArrowDown size={13.5} />
                    下滚
                  </button>

                  <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 6 }}>
                    <input
                      value={textDraft}
                      onChange={(e) => setTextDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && textDraft.trim()) {
                          void runAction({ action: "type_text", text: textDraft }, true);
                          setTextDraft("");
                        }
                      }}
                      placeholder="输入文字发送到 Mac…"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        height: 32,
                        borderRadius: 10,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink)",
                        padding: "0 10px",
                        fontSize: 12.5,
                        outline: "none",
                      }}
                    />
                    <button
                      type="button"
                      disabled={!textDraft.trim()}
                      onClick={() => {
                        if (!textDraft.trim()) return;
                        void runAction({ action: "type_text", text: textDraft }, true);
                        setTextDraft("");
                      }}
                      className="tp-tap"
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 10,
                        border: "none",
                        background: textDraft.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        color: textDraft.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                      }}
                    >
                      <Send size={13.5} />
                    </button>
                  </div>
                </div>
              </div>

              {/* 3. Hotkeys Strip */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {quickHotkeys.map((hk) => (
                  <button
                    key={hk.label}
                    type="button"
                    onClick={() =>
                      void runAction(
                        { action: "hotkey", key: hk.key, ...(hk.modifiers ? { modifiers: hk.modifiers } : {}) },
                        true,
                      )
                    }
                    className="tp-tap"
                    style={{
                      height: 30,
                      padding: "0 11px",
                      borderRadius: 10,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 600,
                      gap: 4,
                    }}
                  >
                    {hk.modifiers?.includes("cmd") && <Command size={11} />}
                    {hk.label}
                  </button>
                ))}
              </div>

              {/* 4. Quick System Controls */}
              <div
                style={{
                  borderRadius: 18,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  padding: 14,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction({ action: "toggle_caffeinate", active: !status.caffeinateActive })
                    }
                    className="tp-tap"
                    style={{
                      flexDirection: "column",
                      gap: 5,
                      padding: "10px 6px",
                      borderRadius: 13,
                      border: "1px solid var(--m-border)",
                      background: status.caffeinateActive ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: status.caffeinateActive ? "var(--m-capsule-ink)" : "var(--m-ink)",
                      fontSize: 11.5,
                      fontWeight: 600,
                    }}
                  >
                    <Coffee size={17} />
                    <span>{status.caffeinateActive ? "防休眠中" : "防休眠"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void runAction({ action: "lock_screen" })}
                    className="tp-tap"
                    style={{
                      flexDirection: "column",
                      gap: 5,
                      padding: "10px 6px",
                      borderRadius: 13,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      fontSize: 11.5,
                      fontWeight: 600,
                    }}
                  >
                    <Lock size={17} />
                    <span>锁屏</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void runAction({ action: "media_toggle" })}
                    className="tp-tap"
                    style={{
                      flexDirection: "column",
                      gap: 5,
                      padding: "10px 6px",
                      borderRadius: 13,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      fontSize: 11.5,
                      fontWeight: 600,
                    }}
                  >
                    <Play size={17} />
                    <span>播放/暂停</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const next = !muted;
                      setMuted(next);
                      void runAction({ action: "volume_mute", muted: next });
                    }}
                    className="tp-tap"
                    style={{
                      flexDirection: "column",
                      gap: 5,
                      padding: "10px 6px",
                      borderRadius: 13,
                      border: "1px solid var(--m-border)",
                      background: muted ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: muted ? "var(--m-capsule-ink)" : "var(--m-ink)",
                      fontSize: 11.5,
                      fontWeight: 600,
                    }}
                  >
                    {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
                    <span>{muted ? "已静音" : "静音"}</span>
                  </button>
                </div>

                {/* Volume slider */}
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Volume2 size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    onMouseUp={() => void runAction({ action: "volume_set", level: volume })}
                    onTouchEnd={() => void runAction({ action: "volume_set", level: volume })}
                    style={{ flex: 1, accentColor: "var(--m-ink)" }}
                  />
                  <span className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-2)", width: 34, textAlign: "right" }}>
                    {volume}%
                  </span>
                </div>

                {/* Quick App Open */}
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {quickApps.map((app) => (
                      <button
                        key={app}
                        type="button"
                        onClick={() => void runAction({ action: "open_app", appName: app }, true)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          padding: "0 10px",
                          borderRadius: 999,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-canvas)",
                          color: "var(--m-ink-2)",
                          fontSize: 12,
                          fontWeight: 550,
                        }}
                      >
                        打开 {app}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      value={appDraft}
                      onChange={(e) => setAppDraft(e.target.value)}
                      placeholder="输入 Mac 应用名（如 WeChat）"
                      style={{
                        flex: 1,
                        height: 34,
                        borderRadius: 10,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink)",
                        padding: "0 10px",
                        fontSize: 12.5,
                        outline: "none",
                      }}
                    />
                    <button
                      type="button"
                      disabled={!appDraft.trim()}
                      onClick={() => {
                        const name = appDraft.trim();
                        if (!name) return;
                        void runAction({ action: "open_app", appName: name }, true);
                        setAppDraft("");
                      }}
                      className="tp-tap"
                      style={{
                        height: 34,
                        padding: "0 12px",
                        borderRadius: 10,
                        border: "none",
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      打开
                    </button>
                  </div>
                </div>
              </div>

              {/* 5. Recent Audit Log */}
              {status.recentActions?.length > 0 && (
                <div
                  style={{
                    borderRadius: 16,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    padding: "11px 14px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 650, color: "var(--m-ink-3)" }}>
                    最近遥控记录
                  </div>
                  {status.recentActions.slice(0, 5).map((item) => (
                    <div
                      key={item.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 12,
                        color: item.ok ? "var(--m-ink-2)" : "#DC2626",
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.detail}
                      </span>
                      <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                        {new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
