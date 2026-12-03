import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CornerDownLeft,
  Keyboard,
  Lock,
  MousePointer2,
  Power,
  RefreshCw,
  Send,
} from "lucide-react";
import { getAuthHeaders, getNativeConfig } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";

interface RemoteControlStatus {
  ok: boolean;
  enabled: boolean;
  hostname: string;
  frontmostApp: string | null;
  caffeinateActive: boolean;
}

export interface RemoteControlSheetProps {
  apiBase: string;
  onClose: () => void;
}

export function RemoteControlSheet({ apiBase, onClose }: RemoteControlSheetProps) {
  const resolvedBase = (getNativeConfig()?.apiBase?.trim() || apiBase || "").replace(/\/+$/, "");

  const [status, setStatus] = useState<RemoteControlStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const [screenBlobUrl, setScreenBlobUrl] = useState<string | null>(null);
  const [screenError, setScreenError] = useState<string | null>(null);
  const [screenLoading, setScreenLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [clickMode, setClickMode] = useState<"left" | "double" | "right">("left");

  // Normalized virtual cursor (0..1, 0..1) controlled by direct screen tap OR bottom touchpad drag
  const [cursor, setCursor] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [clickPulse, setClickPulse] = useState(false);
  const padDragRef = useRef<{ lastX: number; lastY: number; moved: boolean } | null>(null);

  // Native keyboard input bar
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [textDraft, setTextDraft] = useState("");
  const keyboardInputRef = useRef<HTMLInputElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, ok = true) => {
    setToast({ ok, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    };
  }, []);

  const fetchStatus = useCallback(async () => {
    if (!resolvedBase) {
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`${resolvedBase}/api/remote-control/status`, {
        headers: { ...getAuthHeaders() },
      });
      if (res.status === 403) {
        setStatus({
          ok: true,
          enabled: false,
          hostname: "Mac",
          frontmostApp: null,
          caffeinateActive: false,
        });
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as RemoteControlStatus;
      setStatus(data);
    } catch {
      // keep existing status
    } finally {
      setLoading(false);
    }
  }, [resolvedBase]);

  const fetchScreen = useCallback(async () => {
    if (!resolvedBase) return;
    setScreenLoading(true);
    try {
      const res = await fetch(`${resolvedBase}/api/remote-control/screen?width=960&t=${Date.now()}`, {
        headers: { ...getAuthHeaders() },
      });
      if (!res.ok) {
        setScreenError(
          res.status === 401
            ? "配对令牌校验失败，请重新配对"
            : "截屏失败，请确认 Mac 已授予 3pace「屏幕录制」权限",
        );
        return;
      }
      const blob = await res.blob();
      const nextUrl = URL.createObjectURL(blob);
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = nextUrl;
      setScreenBlobUrl(nextUrl);
      setScreenError(null);
    } catch {
      setScreenError("无法获取 Mac 屏幕画面，请检查连接");
    } finally {
      setScreenLoading(false);
    }
  }, [resolvedBase]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (!status?.enabled) return;
    void fetchScreen();
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchScreen();
    }, 2200);
    return () => window.clearInterval(timer);
  }, [status?.enabled, autoRefresh, fetchScreen]);

  const handleToggleEnabled = async (next: boolean) => {
    if (!resolvedBase) {
      showToast("未连接到电脑宿主机", false);
      return;
    }
    setEnabling(true);
    try {
      const res = await fetch(`${resolvedBase}/api/connect/mobile/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ remoteControlEnabled: next }),
      });
      if (res.ok) {
        showToast(next ? "已开启远程控制" : "已关闭远程控制");
        await fetchStatus();
      } else {
        showToast("开启失败，请检查电脑端连接", false);
      }
    } catch {
      showToast("无法连接电脑端", false);
    } finally {
      setEnabling(false);
    }
  };

  const runAction = useCallback(
    async (payload: Record<string, unknown>, refreshAfter = false) => {
      if (!resolvedBase) return;
      try {
        const res = await fetch(`${resolvedBase}/api/remote-control/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          message?: string;
        };
        if (!res.ok || !data.ok) {
          showToast(data.message || "操作失败", false);
          return;
        }
        if (refreshAfter) {
          window.setTimeout(() => void fetchScreen(), 280);
        }
      } catch {
        showToast("网络异常，操作未送达", false);
      }
    },
    [resolvedBase, fetchScreen, showToast],
  );

  const triggerClickAt = (x: number, y: number) => {
    setClickPulse(true);
    window.setTimeout(() => setClickPulse(false), 320);
    void runAction({ action: "click", x, y, button: clickMode }, true);
  };

  const handleScreenTap = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setCursor({ x, y });
    triggerClickAt(x, y);
  };

  const openKeyboard = () => {
    setKeyboardOpen(true);
    window.setTimeout(() => keyboardInputRef.current?.focus(), 40);
  };

  const sendDraftText = () => {
    const val = textDraft;
    if (!val) return;
    setTextDraft("");
    void runAction({ action: "type_text", text: val }, true);
  };

  return (
    <SwipeBackScreen onBack={onClose}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          background: "var(--m-canvas)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Minimal Header */}
        <div
          className="tp-safe-top tp-hairline-b"
          style={{
            background: "var(--m-surface)",
            paddingLeft: 10,
            paddingRight: 14,
            paddingBottom: 6,
          }}
        >
          <div style={{ height: 46, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <button
                type="button"
                onClick={onClose}
                aria-label="返回"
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
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15.5, fontWeight: 700, color: "var(--m-ink)" }}>远程控制 Mac</div>
                {status?.hostname && (
                  <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                    {status.hostname}
                    {status.frontmostApp ? ` · ${status.frontmostApp}` : ""}
                  </div>
                )}
              </div>
            </div>

            {status?.enabled && (
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setAutoRefresh((v) => !v)}
                  className="tp-tap"
                  style={{
                    height: 28,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "none",
                    background: autoRefresh ? "rgba(22,163,74,0.12)" : "var(--m-subtle)",
                    color: autoRefresh ? "#16A34A" : "var(--m-ink-3)",
                    fontSize: 11.5,
                    fontWeight: 600,
                  }}
                >
                  {autoRefresh ? "实时" : "暂停"}
                </button>
                <button
                  type="button"
                  onClick={() => void fetchScreen()}
                  aria-label="刷新画面"
                  className="tp-tap"
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  <RefreshCw size={14} className={screenLoading ? "animate-spin" : undefined} />
                </button>
                <button
                  type="button"
                  onClick={() => void runAction({ action: "lock_screen" })}
                  aria-label="锁屏"
                  className="tp-tap"
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  <Lock size={14} />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Toast */}
        {toast && (
          <div
            style={{
              position: "fixed",
              top: "calc(max(var(--tp-safe-top, 0px), env(safe-area-inset-top, 0px), 0px) + 58px)",
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 95,
              padding: "6px 14px",
              borderRadius: 999,
              background: toast.ok ? "var(--m-capsule-bg)" : "#DC2626",
              color: toast.ok ? "var(--m-capsule-ink)" : "#FFFFFF",
              fontSize: 12,
              fontWeight: 600,
              boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
              whiteSpace: "nowrap",
            }}
          >
            {toast.text}
          </div>
        )}

        {/* Content */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            padding: "12px 14px calc(14px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))",
            gap: 12,
          }}
        >
          {loading ? (
            <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13.5, color: "var(--m-ink-3)" }}>
              正在连接 Mac…
            </div>
          ) : !status?.enabled ? (
            <div
              style={{
                marginTop: 28,
                borderRadius: 20,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                padding: "26px 20px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 12,
                textAlign: "center",
              }}
            >
              <Power size={24} style={{ color: "var(--m-ink-2)" }} />
              <div style={{ fontSize: 15.5, fontWeight: 700, color: "var(--m-ink)" }}>
                电脑端远程控制未开启
              </div>
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                开启后可直接在手机上查看 Mac 画面、触控板控光标并唤起键盘输入。
              </div>
              <button
                type="button"
                disabled={enabling}
                onClick={() => void handleToggleEnabled(true)}
                className="tp-tap"
                style={{
                  marginTop: 4,
                  height: 42,
                  padding: "0 24px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 14,
                  fontWeight: 620,
                }}
              >
                {enabling ? "正在开启…" : "一键开启"}
              </button>
            </div>
          ) : (
            <>
              {/* 1. Live Mac Screen with Virtual Cursor */}
              <div
                onClick={handleScreenTap}
                style={{
                  position: "relative",
                  width: "100%",
                  aspectRatio: "16 / 10",
                  borderRadius: 16,
                  background: "#0B0D0E",
                  border: "0.5px solid var(--m-border)",
                  overflow: "hidden",
                  flexShrink: 0,
                  cursor: "crosshair",
                }}
              >
                {screenBlobUrl ? (
                  <img
                    src={screenBlobUrl}
                    alt="Mac 屏幕"
                    draggable={false}
                    style={{ width: "100%", height: "100%", objectFit: "contain", display: "block", userSelect: "none" }}
                  />
                ) : (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 10,
                      padding: 20,
                      textAlign: "center",
                      color: "rgba(255,255,255,0.75)",
                      fontSize: 12.5,
                    }}
                  >
                    <span>{screenError || "正在加载 Mac 屏幕画面…"}</span>
                    {screenError && (
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void fetchScreen();
                        }}
                        style={{
                          padding: "6px 14px",
                          borderRadius: 999,
                          border: "1px solid rgba(255,255,255,0.28)",
                          background: "transparent",
                          color: "#fff",
                          fontSize: 12,
                        }}
                      >
                        重试
                      </button>
                    )}
                  </div>
                )}

                {/* Virtual Cursor Overlay */}
                <div
                  style={{
                    position: "absolute",
                    left: `${cursor.x * 100}%`,
                    top: `${cursor.y * 100}%`,
                    transform: `translate(-2px, -2px) scale(${clickPulse ? 1.25 : 1})`,
                    transition: "transform 120ms ease",
                    pointerEvents: "none",
                    filter: "drop-shadow(0 1px 3px rgba(0,0,0,0.65))",
                  }}
                >
                  <MousePointer2 size={18} fill="#FFFFFF" color="#111315" strokeWidth={1.8} />
                </div>
              </div>

              {/* 2. Precision Trackpad (slide to move cursor, tap to click) */}
              <div
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  if (!t) return;
                  padDragRef.current = { lastX: t.clientX, lastY: t.clientY, moved: false };
                }}
                onTouchMove={(e) => {
                  const t = e.touches[0];
                  const state = padDragRef.current;
                  if (!t || !state) return;
                  const dx = t.clientX - state.lastX;
                  const dy = t.clientY - state.lastY;
                  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) state.moved = true;
                  state.lastX = t.clientX;
                  state.lastY = t.clientY;
                  setCursor((prev) => ({
                    x: Math.max(0, Math.min(1, prev.x + dx / 260)),
                    y: Math.max(0, Math.min(1, prev.y + dy / 170)),
                  }));
                }}
                onTouchEnd={() => {
                  const state = padDragRef.current;
                  padDragRef.current = null;
                  if (state && !state.moved) {
                    triggerClickAt(cursor.x, cursor.y);
                  }
                }}
                onClick={() => triggerClickAt(cursor.x, cursor.y)}
                style={{
                  flex: 1,
                  minHeight: 140,
                  borderRadius: 20,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-card-soft)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  touchAction: "none",
                  userSelect: "none",
                }}
              >
                <MousePointer2 size={20} style={{ color: "var(--m-ink-3)", opacity: 0.6 }} />
                <span style={{ fontSize: 12.5, color: "var(--m-ink-3)", fontWeight: 500 }}>
                  滑动移动光标 · 轻点{clickMode === "left" ? "单击" : clickMode === "double" ? "双击" : "右键"}
                </span>
              </div>

              {/* 3. Minimal Bottom Bar: Click Mode + Scroll + Keyboard Trigger */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {(["left", "double", "right"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setClickMode(m)}
                      style={{
                        height: 34,
                        padding: "0 11px",
                        borderRadius: 11,
                        border: "none",
                        background: clickMode === m ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        color: clickMode === m ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {m === "left" ? "单击" : m === "double" ? "双击" : "右键"}
                    </button>
                  ))}
                </div>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    aria-label="上滚"
                    onClick={() => void runAction({ action: "scroll", dy: 300 }, true)}
                    className="tp-tap"
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 11,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                    }}
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label="下滚"
                    onClick={() => void runAction({ action: "scroll", dy: -300 }, true)}
                    className="tp-tap"
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 11,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                    }}
                  >
                    <ArrowDown size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={openKeyboard}
                    className="tp-tap"
                    style={{
                      height: 34,
                      padding: "0 13px",
                      borderRadius: 11,
                      border: "none",
                      background: keyboardOpen ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: keyboardOpen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                      fontSize: 12.5,
                      fontWeight: 620,
                      gap: 5,
                    }}
                  >
                    <Keyboard size={15} />
                    <span>键盘</span>
                  </button>
                </div>
              </div>

              {/* 4. Native Keyboard Input Row (shown when user taps 键盘) */}
              {keyboardOpen && (
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    ref={keyboardInputRef}
                    value={textDraft}
                    onChange={(e) => setTextDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (textDraft) sendDraftText();
                        else void runAction({ action: "hotkey", key: "return" }, true);
                      }
                    }}
                    placeholder="输入内容直接发送到 Mac…"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      height: 40,
                      borderRadius: 12,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      padding: "0 12px",
                      fontSize: 14,
                      outline: "none",
                    }}
                  />
                  <button
                    type="button"
                    aria-label="发送回车"
                    onClick={() => void runAction({ action: "hotkey", key: "return" }, true)}
                    className="tp-tap"
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 12,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                    }}
                  >
                    <CornerDownLeft size={15} />
                  </button>
                  <button
                    type="button"
                    disabled={!textDraft}
                    onClick={sendDraftText}
                    className="tp-tap"
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 12,
                      border: "none",
                      background: textDraft ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: textDraft ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    }}
                  >
                    <Send size={15} />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </SwipeBackScreen>
  );
}
