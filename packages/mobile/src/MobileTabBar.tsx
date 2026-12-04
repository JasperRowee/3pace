import React from "react";
import { AppWindow, CalendarCheck2, MessageSquare, User, Users } from "lucide-react";
import { useMobileI18n } from "./lib/i18n.tsx";

export type MobileTabId = "chats" | "plans" | "hub" | "contacts" | "me";

export type MobileTabOrientation = "bottom" | "right" | "left";

export interface MobileTabBarProps {
  activeTab: MobileTabId;
  totalUnread: number;
  needsYouCount?: number;
  hidden?: boolean;
  orientation?: MobileTabOrientation;
  onSelectTab: (tab: MobileTabId) => void;
}

function triggerLightHaptic(): void {
  try {
    (
      window as unknown as {
        webkit?: {
          messageHandlers?: {
            threePace?: { postMessage?: (message: unknown) => void };
          };
        };
      }
    ).webkit?.messageHandlers?.threePace?.postMessage?.({
      action: "haptic",
      style: "light",
    });
  } catch {
    // Ignore outside iOS WKWebView
  }
}

export function MobileTabBar({
  activeTab,
  totalUnread,
  needsYouCount = 0,
  hidden = false,
  orientation = "bottom",
  onSelectTab,
}: MobileTabBarProps) {
  const { t } = useMobileI18n();
  const items = [
    { id: "chats", label: t("nav.messages", "消息"), Icon: MessageSquare, badge: totalUnread },
    { id: "plans", label: t("nav.routines", "计划"), Icon: CalendarCheck2, badge: 0 },
    { id: "hub", label: t("nav.studio", "工作台"), Icon: AppWindow, badge: needsYouCount },
    { id: "contacts", label: t("nav.contacts", "通讯录"), Icon: Users, badge: 0 },
    { id: "me", label: t("nav.me", "我的"), Icon: User, badge: 0 },
  ] as const;

  if (orientation === "right" || orientation === "left") {
    const isLeft = orientation === "left";
    const edgeOffset = isLeft
      ? { left: "max(16px, var(--tp-safe-left, 0px), env(safe-area-inset-left, 0px))" }
      : { right: "max(16px, var(--tp-safe-right, 0px), env(safe-area-inset-right, 0px))" };
    const hiddenTransform = isLeft
      ? "translate3d(-24px, 0, 0) scale(0.96)"
      : "translate3d(24px, 0, 0) scale(0.96)";

    return (
      <nav
        aria-label="侧边导航"
        aria-hidden={hidden || undefined}
        className="tp-floating-rail"
        style={{
          position: "fixed",
          top: "max(calc(max(var(--tp-safe-top, 0px), env(safe-area-inset-top, 0px)) + 56px), calc(50% - 144px))",
          ...edgeOffset,
          width: 66,
          maxHeight: "calc(100dvh - max(var(--tp-safe-top, 0px), env(safe-area-inset-top, 0px)) - max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) - 96px)",
          overflowY: "auto",
          zIndex: 25,
          borderRadius: 22,
          padding: "5px 4px",
          display: "flex",
          flexDirection: "column",
          alignItems: "stretch",
          gap: 3,
          background: "var(--m-floating-tab-bg)",
          backdropFilter: "blur(26px) saturate(180%)",
          WebkitBackdropFilter: "blur(26px) saturate(180%)",
          border: "1px solid var(--m-floating-tab-border)",
          boxShadow: "var(--m-floating-tab-shadow)",
          opacity: hidden ? 0 : 1,
          transform: hidden ? hiddenTransform : "translate3d(0, 0, 0) scale(1)",
          pointerEvents: hidden ? "none" : "auto",
          transition: "opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        {items.map(({ id, label, Icon, badge }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              tabIndex={hidden ? -1 : undefined}
              onClick={() => {
                triggerLightHaptic();
                onSelectTab(id);
              }}
              aria-current={active ? "page" : undefined}
              className="tp-tap"
              style={{
                width: "100%",
                minHeight: 54,
                height: 54,
                minWidth: 0,
                display: "inline-flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 3,
                border: "none",
                borderRadius: 15,
                padding: "5px 3px",
                background: active ? "var(--m-subtle-hover)" : "transparent",
                color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                boxShadow: active ? "inset 0 0.5px 0 rgba(255,255,255,0.45)" : "none",
                cursor: "pointer",
                position: "relative",
                WebkitTapHighlightColor: "transparent",
                transition:
                  "background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              <span
                style={{
                  position: "relative",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon size={19} strokeWidth={active ? 2.2 : 1.7} />
                {badge > 0 && (
                  <span
                    className="tp-tabular"
                    style={{
                      position: "absolute",
                      top: -5,
                      right: -11,
                      minWidth: 16,
                      height: 16,
                      padding: "0 4px",
                      borderRadius: 999,
                      background: "#EF4444",
                      color: "#FFFFFF",
                      fontSize: 9.5,
                      fontWeight: 700,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      lineHeight: 1,
                    }}
                  >
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: active ? 500 : 400,
                  lineHeight: 1.15,
                  letterSpacing: "-0.01em",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: "100%",
                }}
              >
                {label}
              </span>
            </button>
          );
        })}
      </nav>
    );
  }

  return (
    <>
      {/* Soft bottom fade scrim so scrolling list rows never awkwardly peek beneath the floating pill */}
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: "calc(96px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))",
          zIndex: 20,
          pointerEvents: "none",
          background:
            "linear-gradient(to top, var(--m-canvas) 0%, var(--m-canvas) 44%, color-mix(in srgb, var(--m-canvas) 80%, transparent) 72%, transparent 100%)",
          opacity: hidden ? 0 : 1,
          transition: "opacity 180ms ease",
        }}
      />
      <nav
        aria-label="底部导航"
      aria-hidden={hidden || undefined}
      className="tp-floating-tabbar"
      style={{
        position: "absolute",
        left: 12,
        right: 12,
        maxWidth: 412,
        margin: "0 auto",
        bottom: "calc(max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px) + 6px)",
        zIndex: 25,
        borderRadius: 20,
        padding: "5px 6px",
        display: "grid",
        gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
        alignItems: "center",
        gap: 3,
        background: "var(--m-floating-tab-bg)",
        backdropFilter: "blur(32px) saturate(190%)",
        WebkitBackdropFilter: "blur(32px) saturate(190%)",
        border: "0.5px solid var(--m-floating-tab-border)",
        boxShadow:
          "0 10px 30px rgba(0, 0, 0, 0.08), 0 1px 3px rgba(0, 0, 0, 0.04), inset 0 0.5px 0 rgba(255, 255, 255, 0.65)",
        opacity: hidden ? 0 : 1,
        transform: hidden ? "translate3d(0, 22px, 0) scale(0.96)" : "translate3d(0, 0, 0) scale(1)",
        pointerEvents: hidden ? "none" : "auto",
        transition: "opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
    >
      {items.map(({ id, label, Icon, badge }) => {
        const active = activeTab === id;
        return (
          <button
            key={id}
            type="button"
            tabIndex={hidden ? -1 : undefined}
            onClick={() => {
              triggerLightHaptic();
              onSelectTab(id);
            }}
            aria-current={active ? "page" : undefined}
            className="tp-tap"
            style={{
              width: "100%",
              height: 52,
              minHeight: 52,
              minWidth: 0,
              display: "inline-flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 3,
              border: "none",
              borderRadius: 15,
              padding: "5px 2px",
              background: active ? "var(--m-subtle-hover)" : "transparent",
              color: active ? "var(--m-ink)" : "var(--m-ink-3)",
              boxShadow: active ? "inset 0 0.5px 0 rgba(255, 255, 255, 0.5)" : "none",
              cursor: "pointer",
              position: "relative",
              WebkitTapHighlightColor: "transparent",
              transition:
                "background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            <span style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <Icon size={18.5} strokeWidth={active ? 2.2 : 1.7} />
              {badge > 0 && (
                <span
                  className="tp-tabular"
                  style={{
                    position: "absolute",
                    top: -5,
                    right: -11,
                    minWidth: 15,
                    height: 15,
                    padding: "0 4px",
                    borderRadius: 999,
                    background: "#EF4444",
                    color: "#FFFFFF",
                    fontSize: 9.5,
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    lineHeight: 1,
                  }}
                >
                  {badge > 99 ? "99+" : badge}
                </span>
              )}
            </span>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: active ? 500 : 400,
                lineHeight: 1.15,
                letterSpacing: "-0.01em",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                maxWidth: "100%",
              }}
            >
              {label}
            </span>
          </button>
        );
      })}
      </nav>
    </>
  );
}
