import { cn } from "@3pace/ui";
import {
  AlertCircle,
  CornerDownLeft,
  Keyboard,
  Loader2,
  Monitor,
  MousePointerClick,
  Pause,
  Play,
  RefreshCw,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../lib/api.ts";

export type RemoteScreenControlTarget =
  | { mode: "local"; title?: string }
  | { mode: "peer"; friendId: string; friendName: string };

export interface RemoteScreenControlModalProps {
  target: RemoteScreenControlTarget | null;
  onClose: () => void;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

type ClickMode = "left" | "double" | "right";
type PeerSessionPhase = "connecting" | "pending" | "active" | "denied" | "ended" | "error";

const QUICK_HOTKEYS: ReadonlyArray<{ label: string; keys: string }> = [
  { label: "Esc", keys: "escape" },
  { label: "⌘C", keys: "cmd+c" },
  { label: "⌘V", keys: "cmd+v" },
  { label: "⌘Z", keys: "cmd+z" },
  { label: "⌘Tab", keys: "cmd+tab" },
  { label: "Enter", keys: "enter" },
];

export function RemoteScreenControlModal({ target, onClose }: RemoteScreenControlModalProps) {
  const [phase, setPhase] = useState<PeerSessionPhase>("connecting");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [screenDataUrl, setScreenDataUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [clickMode, setClickMode] = useState<ClickMode>("left");
  const [textDraft, setTextDraft] = useState("");
  const [sendingAction, setSendingAction] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [cursorPulse, setCursorPulse] = useState<{ x: number; y: number } | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const activeSessionRef = useRef<{ friendId: string; sessionId: string } | null>(null);
  const wheelAccumRef = useRef<{
    dx: number;
    dy: number;
    x: number;
    y: number;
    timer: number | null;
  }>({ dx: 0, dy: 0, x: 0.5, y: 0.5, timer: null });
  const sendActionRef = useRef<(payload: { action: string; [key: string]: unknown }) => Promise<void>>(
    async () => {},
  );

  const isPeer = target?.mode === "peer";
  const peerFriendId = target?.mode === "peer" ? target.friendId : null;
  const headerTitle = target
    ? target.mode === "peer"
      ? `远程控制 · ${target.friendName} 的电脑`
      : target.title || "远程控制 · 我的电脑"
    : "";

  const endPeerSessionIfAny = useCallback(() => {
    const active = activeSessionRef.current;
    if (!active) return;
    activeSessionRef.current = null;
    void desktopApi.endPeerRemoteControl(active.friendId, active.sessionId);
  }, []);

  const handleClose = useCallback(() => {
    endPeerSessionIfAny();
    onClose();
  }, [endPeerSessionIfAny, onClose]);

  // Initialize session when target opens
  useEffect(() => {
    if (!target) return;
    let cancelled = false;

    setScreenDataUrl(null);
    setErrorMsg(null);
    setSessionId(null);
    setAutoRefresh(true);
    setClickMode("left");
    setTextDraft("");
    setLastUpdatedAt(null);

    if (target.mode === "local") {
      setPhase("active");
      return () => {
        cancelled = true;
      };
    }

    setPhase("connecting");
    void desktopApi.requestPeerRemoteControl(target.friendId).then((res) => {
      if (cancelled) return;
      if (!res.ok || !res.sessionId) {
        setPhase("error");
        setErrorMsg(res.error || "无法发起远程控制请求，请确认对方在线且允许连接");
        return;
      }
      setSessionId(res.sessionId);
      activeSessionRef.current = { friendId: target.friendId, sessionId: res.sessionId };
      if (res.status === "active") {
        setPhase("active");
      } else if (res.status === "denied") {
        setPhase("denied");
        setErrorMsg("对方已拒绝本次远程控制请求");
      } else {
        setPhase("pending");
      }
    });

    return () => {
      cancelled = true;
      if (wheelAccumRef.current.timer !== null) {
        window.clearTimeout(wheelAccumRef.current.timer);
        wheelAccumRef.current.timer = null;
      }
      wheelAccumRef.current.dx = 0;
      wheelAccumRef.current.dy = 0;
      endPeerSessionIfAny();
    };
  }, [target, endPeerSessionIfAny]);

  // Poll peer approval status while pending
  useEffect(() => {
    if (!isPeer || !peerFriendId || !sessionId || phase !== "pending") return;
    let cancelled = false;
    const poll = async () => {
      const res = await desktopApi.fetchPeerRemoteControlStatus(peerFriendId, sessionId);
      if (cancelled) return;
      if (!res.ok) {
        setPhase("error");
        setErrorMsg(res.error || "检查对方授权状态失败");
        return;
      }
      if (res.status === "active") {
        setPhase("active");
        setErrorMsg(null);
      } else if (res.status === "denied") {
        setPhase("denied");
        setErrorMsg("对方已拒绝你的远程控制请求");
      } else if (res.status === "ended") {
        setPhase("ended");
        setErrorMsg("远程控制会话已结束");
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isPeer, peerFriendId, sessionId, phase]);

  const fetchFrame = useCallback(async () => {
    if (!target || phase !== "active") return;
    try {
      if (target.mode === "local") {
        const res = await fetch(
          `${API_ORIGIN}/api/remote-control/screen?width=1200&format=json&t=${Date.now()}`,
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          dataUrl?: string;
          error?: string;
          message?: string;
        } | null;
        if (!res.ok || !data?.ok || !data.dataUrl) {
          setErrorMsg(data?.message || data?.error || "获取本机屏幕失败，请检查屏幕录制权限");
          return;
        }
        setScreenDataUrl(data.dataUrl);
        setErrorMsg(null);
        setLastUpdatedAt(Date.now());
      } else if (sessionId) {
        const res = await desktopApi.fetchPeerRemoteControlScreen(target.friendId, sessionId, 1120);
        if (!res.ok || !res.base64) {
          if (res.error === "session_ended" || res.error === "session_not_found") {
            setPhase("ended");
            setErrorMsg("对方已断开远程控制会话");
            activeSessionRef.current = null;
          } else {
            setErrorMsg(res.error || "获取对方屏幕画面失败");
          }
          return;
        }
        const mime = res.mimeType || "image/jpeg";
        setScreenDataUrl(`data:${mime};base64,${res.base64}`);
        setErrorMsg(null);
        setLastUpdatedAt(Date.now());
      }
    } catch {
      setErrorMsg("拉取屏幕画面时发生网络异常");
    }
  }, [target, phase, sessionId]);

  // Auto-refresh screen frames while active
  useEffect(() => {
    if (!target || phase !== "active") return;
    void fetchFrame();
    if (!autoRefresh) return;
    const intervalMs = target.mode === "peer" ? 1300 : 1000;
    const timer = window.setInterval(() => {
      void fetchFrame();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [target, phase, autoRefresh, fetchFrame]);

  // Escape closes modal
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const tag = (document.activeElement?.tagName ?? "").toLowerCase();
        if (tag === "input" || tag === "textarea") return;
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, handleClose]);

  const sendAction = useCallback(
    async (payload: { action: string; [key: string]: unknown }) => {
      if (!target || phase !== "active") return;
      setSendingAction(true);
      try {
        if (target.mode === "local") {
          const res = await fetch(`${API_ORIGIN}/api/remote-control/action`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            error?: string;
            message?: string;
          } | null;
          if (!res.ok || data?.ok === false) {
            setErrorMsg(data?.message || data?.error || "操作未能执行");
          }
        } else if (sessionId) {
          const res = await desktopApi.sendPeerRemoteControlAction(target.friendId, {
            sessionId,
            ...payload,
          });
          if (!res.ok) {
            if (res.error === "session_ended" || res.error === "session_not_found") {
              setPhase("ended");
              setErrorMsg("对方已断开远程控制会话");
              activeSessionRef.current = null;
            } else {
              setErrorMsg(res.error || "远程操作未能执行");
            }
          }
        }
        window.setTimeout(() => {
          void fetchFrame();
        }, 260);
      } finally {
        setSendingAction(false);
      }
    },
    [target, phase, sessionId, fetchFrame],
  );

  sendActionRef.current = sendAction;

  const computeNormalizedCoords = (e: ReactMouseEvent<HTMLElement> | ReactWheelEvent<HTMLElement>) => {
    const imgEl = imgRef.current;
    if (!imgEl) return null;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handleScreenClick = (e: ReactMouseEvent<HTMLImageElement>) => {
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    setCursorPulse(coords);
    window.setTimeout(() => setCursorPulse(null), 320);
    void sendAction({ action: "click", x: coords.x, y: coords.y, button: clickMode });
  };

  const handleScreenDoubleClick = (e: ReactMouseEvent<HTMLImageElement>) => {
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    setCursorPulse(coords);
    window.setTimeout(() => setCursorPulse(null), 320);
    void sendAction({ action: "click", x: coords.x, y: coords.y, button: "double" });
  };

  const handleScreenContextMenu = (e: ReactMouseEvent<HTMLImageElement>) => {
    e.preventDefault();
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    setCursorPulse(coords);
    window.setTimeout(() => setCursorPulse(null), 320);
    void sendAction({ action: "click", x: coords.x, y: coords.y, button: "right" });
  };

  const handleScreenWheel = (e: ReactWheelEvent<HTMLImageElement>) => {
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    const acc = wheelAccumRef.current;
    acc.dx += -e.deltaX;
    acc.dy += -e.deltaY;
    acc.x = Math.max(0, Math.min(1, coords.x));
    acc.y = Math.max(0, Math.min(1, coords.y));

    if (acc.timer === null) {
      acc.timer = window.setTimeout(() => {
        const current = wheelAccumRef.current;
        current.timer = null;
        const rawDx = current.dx;
        const rawDy = current.dy;
        const x = current.x;
        const y = current.y;
        current.dx = 0;
        current.dy = 0;

        const dx =
          Math.abs(rawDx) >= 2 ? Math.max(-480, Math.min(480, Math.round(rawDx))) : 0;
        const dy =
          Math.abs(rawDy) >= 2 ? Math.max(-480, Math.min(480, Math.round(rawDy))) : 0;
        if (dx === 0 && dy === 0) return;
        void sendActionRef.current({ action: "scroll", dx, dy, x, y });
      }, 55);
    }
  };

  const handleSendText = () => {
    const val = textDraft;
    if (!val) return;
    setTextDraft("");
    void sendAction({ action: "type_text", text: val });
  };

  if (!target || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="tp-modal-backdrop fixed inset-0 z-[9700] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.48)", backdropFilter: "blur(4px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={headerTitle}
        className="flex h-[min(90vh,860px)] w-[min(94vw,1180px)] flex-col overflow-hidden rounded-[16px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
          color: "var(--ink-primary)",
        }}
      >
        {/* Top Toolbar */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Monitor size={15} strokeWidth={1.75} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
              {headerTitle}
            </span>
            <span
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px]"
              style={{
                background: "var(--bg-subtle)",
                color:
                  phase === "active"
                    ? "var(--status-online)"
                    : phase === "pending" || phase === "connecting"
                      ? "var(--status-warning)"
                      : "var(--ink-tertiary)",
              }}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  (phase === "active" || phase === "pending") && "animate-pulse",
                )}
                style={{
                  background:
                    phase === "active"
                      ? "var(--status-online)"
                      : phase === "pending" || phase === "connecting"
                        ? "var(--status-warning)"
                        : "var(--ink-muted)",
                }}
              />
              <span>
                {phase === "active"
                  ? "已连接"
                  : phase === "pending"
                    ? "等待对方同意"
                    : phase === "connecting"
                      ? "连接中"
                      : phase === "denied"
                        ? "已拒绝"
                        : phase === "ended"
                          ? "已断开"
                          : "连接失败"}
              </span>
            </span>
            {lastUpdatedAt && phase === "active" ? (
              <span className="tp-tabular hidden text-[11px] text-[var(--ink-muted)] sm:inline">
                实时画面
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {phase === "active" ? (
              <>
                {/* Click Mode Segmented Pill */}
                <div
                  className="flex items-center rounded-full p-[2px]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {(
                    [
                      { id: "left" as const, label: "左键" },
                      { id: "double" as const, label: "双击" },
                      { id: "right" as const, label: "右键" },
                    ]
                  ).map((m) => {
                    const active = clickMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setClickMode(m.id)}
                        className={cn(
                          "h-[22px] rounded-full border-0 px-2 text-[11px] cursor-pointer transition-colors",
                          active
                            ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                            : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                        )}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setAutoRefresh((v) => !v)}
                  className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {autoRefresh ? <Pause size={11} /> : <Play size={11} />}
                  <span>{autoRefresh ? "暂停刷新" : "恢复刷新"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void fetchFrame()}
                  className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <RefreshCw size={11} />
                  <span>刷新</span>
                </button>
              </>
            ) : null}

            <button
              type="button"
              onClick={handleClose}
              className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium cursor-pointer"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                color: "var(--status-danger)",
              }}
            >
              <X size={12} />
              <span>{isPeer && phase === "active" ? "断开控制" : "关闭"}</span>
            </button>
          </div>
        </div>

        {/* Screen Canvas Stage */}
        <div
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4"
          style={{ background: "var(--bg-canvas)" }}
        >
          {phase === "connecting" || phase === "pending" ? (
            <div className="flex flex-col items-center gap-3 text-center">
              <Loader2 size={22} className="animate-spin text-[var(--ink-secondary)]" />
              <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                {phase === "pending" ? "等待对方同意…" : "正在建立端到端控制通道…"}
              </div>
              <div className="max-w-[360px] text-[12px] text-[var(--ink-tertiary)]">
                {phase === "pending"
                  ? `已向 ${target.mode === "peer" ? target.friendName : "对方"} 发送远程控制请求，对方点击同意后将立即展示实时屏幕。`
                  : "通过 Iroh P2P 加密直连通道握手，无需中转服务器。"}
              </div>
            </div>
          ) : phase === "denied" || phase === "ended" || phase === "error" ? (
            <div className="flex flex-col items-center gap-2.5 px-6 text-center">
              <AlertCircle size={22} className="text-[var(--ink-muted)]" />
              <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                {phase === "denied"
                  ? "对方拒绝了远程控制"
                  : phase === "ended"
                    ? "远程控制已断开"
                    : "无法连接远程屏幕"}
              </div>
              {errorMsg ? (
                <div className="max-w-[400px] text-[12px] text-[var(--ink-tertiary)]">
                  {errorMsg}
                </div>
              ) : null}
            </div>
          ) : screenDataUrl ? (
            <div className="relative flex max-h-full max-w-full items-center justify-center">
              <img
                ref={imgRef}
                src={screenDataUrl}
                alt={headerTitle}
                draggable={false}
                onClick={handleScreenClick}
                onDoubleClick={handleScreenDoubleClick}
                onContextMenu={handleScreenContextMenu}
                onWheel={handleScreenWheel}
                className="block max-h-[calc(90vh-170px)] max-w-full select-none rounded-[10px] object-contain cursor-crosshair"
                style={{
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-float)",
                }}
              />
              {cursorPulse ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--ink-primary)] opacity-80 animate-ping"
                  style={{
                    left: `${cursorPulse.x * 100}%`,
                    top: `${cursorPulse.y * 100}%`,
                  }}
                />
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2.5 text-[12.5px] text-[var(--ink-tertiary)]">
              <Loader2 size={18} className="animate-spin text-[var(--ink-muted)]" />
              <span>正在加载屏幕画面…</span>
              {errorMsg ? (
                <span className="max-w-[420px] text-center text-[11.5px] text-[var(--status-danger)]">
                  {errorMsg}
                </span>
              ) : null}
            </div>
          )}

          {errorMsg && phase === "active" && screenDataUrl ? (
            <div
              className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-[11.5px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                color: "var(--status-danger)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              {errorMsg}
            </div>
          ) : null}
        </div>

        {/* Bottom Input & Hotkey Bar */}
        {phase === "active" ? (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2.5"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex min-w-[220px] flex-1 items-center gap-2">
              <Keyboard size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
              <input
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSendText();
                  }
                }}
                placeholder="输入文字并按 Enter 发送到目标电脑…"
                className="h-[30px] min-w-0 flex-1 rounded-[8px] px-2.5 text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              />
              <button
                type="button"
                disabled={!textDraft || sendingAction}
                onClick={handleSendText}
                className="tp-press inline-flex h-[30px] items-center gap-1 rounded-[8px] border-0 px-3 text-[12px] font-medium cursor-pointer disabled:opacity-45"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                }}
              >
                <CornerDownLeft size={11.5} />
                <span>发送文本</span>
              </button>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1">
              <span className="mr-1 inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                <MousePointerClick size={11} />
                <span>快捷键</span>
              </span>
              {QUICK_HOTKEYS.map((hk) => (
                <button
                  key={hk.keys}
                  type="button"
                  disabled={sendingAction}
                  onClick={() => void sendAction({ action: "hotkey", keys: hk.keys })}
                  className="tp-press h-[26px] rounded-[7px] px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {hk.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
