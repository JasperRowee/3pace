import { MobileApp } from "@3pace/mobile";
import { Check, Copy, ExternalLink, Smartphone, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";

export function MobilePreviewModal() {
  const { snapshot, refreshSnapshot, theme, toggleTheme, mobilePreviewOpen, setMobilePreviewOpen } = useAppState();
  const [pairingUrl, setPairingUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!mobilePreviewOpen) return;
    let active = true;
    const fallback =
      typeof window !== "undefined"
        ? `${window.location.origin}${window.location.pathname}?view=mobile`
        : "http://127.0.0.1:19300/?view=mobile";
    setPairingUrl(fallback);
    void desktopApi.fetchPairingInfo().then((info) => {
      if (active && info?.mobileUrl) {
        setPairingUrl(info.mobileUrl);
      }
    });
    return () => {
      active = false;
    };
  }, [mobilePreviewOpen]);

  if (!mobilePreviewOpen || typeof document === "undefined") return null;

  const openSideBySideWindow = () => {
    const url = `${window.location.origin}${window.location.pathname}?view=mobile`;
    window.open(url, "_blank", "noopener,noreferrer,width=430,height=900");
  };

  const copyPairingUrl = async () => {
    if (!pairingUrl) return;
    try {
      await navigator.clipboard.writeText(pairingUrl);
    } catch {
      // Ignore in restricted frames
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const isDark = theme === "dark";
  const screenBg = isDark ? "#0B0D0E" : "#FFFFFF";
  const statusInk = isDark ? "#F5F6F8" : "#111315";

  return createPortal(
    <div
      className="fixed inset-y-0 right-0 z-[8800] flex flex-col items-end justify-center gap-2 pr-4 py-2.5"
      style={{ pointerEvents: "none" }}
    >
      {/* Floating Control & Live Pairing Bar */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5"
        style={{
          pointerEvents: "auto",
          width: 404,
          borderRadius: 999,
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "0 10px 28px rgba(0, 0, 0, 0.14)",
          color: "var(--ink-primary)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Smartphone size={13} style={{ color: "var(--ink-secondary)", flexShrink: 0 }} />
          <span style={{ fontSize: 11.5, fontWeight: 650, whiteSpace: "nowrap" }}>iPhone 16 Pro Max</span>
          <button
            type="button"
            onClick={() => void copyPairingUrl()}
            title="点击复制局域网手机访问地址"
            className="flex items-center gap-1 min-w-0 px-2 py-0.5 rounded-full cursor-pointer"
            style={{
              border: "none",
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
              fontSize: 10.5,
              fontFamily: "var(--font-mono)",
            }}
          >
            <span className="truncate">{pairingUrl.replace(/^https?:\/\//, "")}</span>
            {copied ? <Check size={10.5} style={{ flexShrink: 0 }} /> : <Copy size={10.5} style={{ flexShrink: 0 }} />}
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={openSideBySideWindow}
            title="独立窗口打开 ?view=mobile"
            className="flex items-center gap-1 px-2 py-1 rounded-full cursor-pointer"
            style={{
              border: "0.5px solid var(--edge-hairline)",
              background: "var(--bg-canvas)",
              color: "var(--ink-primary)",
              fontSize: 11,
              fontWeight: 550,
            }}
          >
            <ExternalLink size={10.5} />
            <span>独立窗</span>
          </button>
          <button
            type="button"
            aria-label="关闭手机端预览"
            onClick={() => setMobilePreviewOpen(false)}
            className="flex items-center justify-center w-6 h-6 rounded-full cursor-pointer"
            style={{
              border: "none",
              background: "transparent",
              color: "var(--ink-secondary)",
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* iPhone 16 Pro Max Titanium Hardware Bezel */}
      <div
        className="relative flex flex-col"
        style={{
          pointerEvents: "auto",
          width: 404,
          height: "min(812px, calc(100vh - 68px))",
          borderRadius: 48,
          padding: 9,
          background: "#141618",
          border: "1.5px solid rgba(255, 255, 255, 0.14)",
          boxShadow:
            "0 30px 70px -16px rgba(0, 0, 0, 0.45), 0 6px 20px rgba(0, 0, 0, 0.16), inset 0 0 0 1px rgba(255, 255, 255, 0.06)",
        }}
      >
        {/* Subtle Titanium Side Buttons */}
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            left: -2.5,
            top: 118,
            width: 2.5,
            height: 26,
            borderRadius: "2px 0 0 2px",
            background: "#2A2D32",
          }}
        />
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            left: -2.5,
            top: 160,
            width: 2.5,
            height: 46,
            borderRadius: "2px 0 0 2px",
            background: "#2A2D32",
          }}
        />
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            left: -2.5,
            top: 216,
            width: 2.5,
            height: 46,
            borderRadius: "2px 0 0 2px",
            background: "#2A2D32",
          }}
        />
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            right: -2.5,
            top: 178,
            width: 2.5,
            height: 68,
            borderRadius: "0 2px 2px 0",
            background: "#2A2D32",
          }}
        />

        {/* Inner OLED Screen */}
        <div
          className="relative flex flex-1 flex-col overflow-hidden"
          style={{
            borderRadius: 39,
            background: screenBg,
          }}
        >
          {/* iOS Status Bar: 9:41 + Dynamic Island + Signal / Wi-Fi / Battery */}
          <div
            className="grid shrink-0 items-center select-none"
            style={{
              gridTemplateColumns: "1fr auto 1fr",
              height: 42,
              padding: "8px 22px 2px",
              background: screenBg,
              color: statusInk,
            }}
          >
            <span
              className="tabular-nums"
              style={{
                fontSize: 13.5,
                fontWeight: 650,
                letterSpacing: "-0.02em",
                paddingLeft: 4,
              }}
            >
              9:41
            </span>

            {/* Dynamic Island */}
            <div
              style={{
                width: 106,
                height: 28,
                borderRadius: 999,
                background: "#000000",
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-end",
                paddingRight: 9,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: "radial-gradient(circle at 35% 35%, #1F2937 0%, #090B0E 70%)",
                  border: "0.5px solid rgba(255,255,255,0.08)",
                }}
              />
            </div>

            {/* Signal, Wi-Fi, Battery */}
            <div className="flex items-center justify-end gap-1.5 pr-1">
              {/* Cellular Signal */}
              <svg width="15" height="11" viewBox="0 0 16 11" fill="none" aria-hidden="true">
                <rect x="0.5" y="7" width="2.5" height="3.5" rx="0.8" fill="currentColor" />
                <rect x="4.3" y="5" width="2.5" height="5.5" rx="0.8" fill="currentColor" />
                <rect x="8.1" y="2.8" width="2.5" height="7.7" rx="0.8" fill="currentColor" />
                <rect x="11.9" y="0.6" width="2.5" height="9.9" rx="0.8" fill="currentColor" />
              </svg>

              {/* Wi-Fi */}
              <svg width="14" height="11" viewBox="0 0 15 11" fill="none" aria-hidden="true">
                <path
                  d="M7.5 9.8a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Z"
                  fill="currentColor"
                />
                <path
                  d="M4.5 6.5a4.3 4.3 0 0 1 6 0"
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinecap="round"
                />
                <path
                  d="M2 4a7.8 7.8 0 0 1 11 0"
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinecap="round"
                />
              </svg>

              {/* Battery */}
              <svg width="23" height="11" viewBox="0 0 25 12" fill="none" aria-hidden="true">
                <rect
                  x="0.7"
                  y="1"
                  width="20.6"
                  height="10"
                  rx="3"
                  stroke="currentColor"
                  strokeOpacity="0.4"
                  strokeWidth="1.1"
                />
                <rect x="2.3" y="2.6" width="17.4" height="6.8" rx="1.6" fill="currentColor" />
                <path
                  d="M22.6 4.2v3.6a1.6 1.6 0 0 0 0-3.6Z"
                  fill="currentColor"
                  fillOpacity="0.45"
                />
              </svg>
            </div>
          </div>

          {/* Live @3pace/mobile App */}
          <div className="flex-1 min-h-0 overflow-hidden">
            <MobileApp
              embeddedPreview
              snapshot={snapshot}
              apiBase=""
              onRefresh={refreshSnapshot}
              theme={theme}
              onToggleTheme={toggleTheme}
            />
          </div>

          {/* iOS Home Indicator */}
          <div
            className="flex shrink-0 items-center justify-center"
            style={{ height: 14, background: screenBg }}
          >
            <span
              style={{
                width: 124,
                height: 4.5,
                borderRadius: 999,
                background: isDark ? "rgba(255, 255, 255, 0.78)" : "rgba(17, 19, 21, 0.82)",
              }}
            />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
