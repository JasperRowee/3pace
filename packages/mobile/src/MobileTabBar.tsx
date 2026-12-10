import React from "react";
import type { MiniAppDuoRailItem, MiniAppItem } from "@3pace/shared";
import {
  AppWindow,
  ArrowLeft,
  BarChart2,
  Bell,
  CalendarCheck2,
  FolderOpen,
  Home,
  LayoutGrid,
  List,
  Mail,
  MessageSquare,
  Pin,
  Plus,
  Search,
  Settings,
  Star,
  User,
} from "lucide-react";
import { useMobileI18n } from "./lib/i18n.tsx";

export type MobileTabId = "chats" | "mail" | "plans" | "workspace" | "me";

export type MobileTabOrientation = "bottom" | "right" | "left";

export interface MobileTabBarProps {
  activeTab: MobileTabId;
  totalUnread: number;
  mailUnread?: number;
  needsYouCount?: number;
  hidden?: boolean;
  orientation?: MobileTabOrientation;
  onSelectTab: (tab: MobileTabId) => void;
  customRailItems?: MiniAppDuoRailItem[] | null;
  customRailActiveId?: string | null;
  onSelectCustomRailItem?: (itemId: string) => void;
  onExitCustomRail?: () => void;
  pinnedMiniApps?: MiniAppItem[];
  onOpenPinnedMiniApp?: (appId: string) => void;
}

const CUSTOM_RAIL_ICON_MAP = {
  home: Home,
  list: List,
  search: Search,
  chart: BarChart2,
  settings: Settings,
  plus: Plus,
  user: User,
  bell: Bell,
  star: Star,
  grid: LayoutGrid,
} as const;

function renderCustomRailIcon(icon: string | undefined, active: boolean) {
  const key = (icon ?? "").trim().toLowerCase();
  const MatchedIcon = CUSTOM_RAIL_ICON_MAP[key as keyof typeof CUSTOM_RAIL_ICON_MAP];
  if (MatchedIcon) {
    return <MatchedIcon size={19} strokeWidth={active ? 2.2 : 1.7} />;
  }
  if (icon && icon.trim()) {
    return (
      <span style={{ fontSize: 17, lineHeight: 1, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
        {icon.trim()}
      </span>
    );
  }
  return <LayoutGrid size={19} strokeWidth={active ? 2.2 : 1.7} />;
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
  mailUnread = 0,
  needsYouCount = 0,
  hidden = false,
  orientation = "bottom",
  onSelectTab,
  customRailItems,
  customRailActiveId,
  onSelectCustomRailItem,
  onExitCustomRail,
  pinnedMiniApps = [],
  onOpenPinnedMiniApp,
}: MobileTabBarProps) {
  const { t } = useMobileI18n();
  const items = [
    { id: "chats", label: t("nav.messages", "消息"), Icon: MessageSquare, badge: totalUnread },
    { id: "mail", label: "邮件", Icon: Mail, badge: mailUnread },
    { id: "plans", label: "日程", Icon: CalendarCheck2, badge: 0 },
    { id: "workspace", label: "工作台", Icon: LayoutGrid, badge: needsYouCount },
    { id: "me", label: t("nav.me", "我的"), Icon: User, badge: 0 },
  ] as const;

  if (orientation === "right" || orientation === "left") {
    const isLeft = orientation === "left";
    const edgeOffset = isLeft ? { left: 12 } : { right: 12 };
    const hiddenTransform = isLeft
      ? "translate3d(-24px, 0, 0) scale(0.96)"
      : "translate3d(24px, 0, 0) scale(0.96)";
    const hasCustomRail = Boolean(customRailItems && customRailItems.length > 0);

    return (
      <nav
        aria-label={hasCustomRail ? "小应用侧边导航" : "侧边导航"}
        aria-hidden={hidden || undefined}
        className="tp-floating-rail"
        style={{
          position: "fixed",
          top: "max(176px, calc(50% - 144px))",
          ...edgeOffset,
          width: 66,
          maxHeight: "calc(100dvh - 196px)",
          overflowY: "auto",
          zIndex: 35,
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
        {hasCustomRail ? (
          <>
            {(customRailItems ?? []).map((item) => {
              const active =
                customRailActiveId != null ? item.id === customRailActiveId : Boolean(item.active);
              const badgeText =
                typeof item.badge === "number"
                  ? item.badge > 0
                    ? item.badge > 99
                      ? "99+"
                      : String(item.badge)
                    : null
                  : typeof item.badge === "string" && item.badge.trim()
                    ? item.badge.trim()
                    : null;
              return (
                <button
                  key={item.id}
                  type="button"
                  tabIndex={hidden ? -1 : undefined}
                  onClick={() => {
                    triggerLightHaptic();
                    onSelectCustomRailItem?.(item.id);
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
                    {renderCustomRailIcon(item.icon, active)}
                    {badgeText && (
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
                        {badgeText}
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
                    {item.label}
                  </span>
                </button>
              );
            })}
            <div
              aria-hidden="true"
              style={{
                height: 1,
                margin: "2px 10px",
                background: "var(--m-hairline)",
                flexShrink: 0,
              }}
            />
            <button
              type="button"
              tabIndex={hidden ? -1 : undefined}
              onClick={() => {
                triggerLightHaptic();
                onExitCustomRail?.();
              }}
              className="tp-tap"
              style={{
                width: "100%",
                minHeight: 48,
                height: 48,
                minWidth: 0,
                display: "inline-flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 3,
                border: "none",
                borderRadius: 15,
                padding: "4px 3px",
                background: "transparent",
                color: "var(--m-ink-2)",
                cursor: "pointer",
                WebkitTapHighlightColor: "transparent",
                transition:
                  "background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              <ArrowLeft size={18} strokeWidth={1.9} />
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  lineHeight: 1.15,
                  letterSpacing: "-0.01em",
                  whiteSpace: "nowrap",
                }}
              >
                返回
              </span>
            </button>
          </>
        ) : (
          <>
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
          {pinnedMiniApps.length > 0 && onOpenPinnedMiniApp && (
            <>
              <div
                aria-hidden="true"
                style={{
                  height: 1,
                  margin: "2px 10px",
                  background: "var(--m-hairline)",
                  flexShrink: 0,
                }}
              />
              {pinnedMiniApps.slice(0, 4).map((app) => (
                <button
                  key={`rail-pin-${app.id}`}
                  type="button"
                  tabIndex={hidden ? -1 : undefined}
                  onClick={() => {
                    triggerLightHaptic();
                    onOpenPinnedMiniApp(app.id);
                  }}
                  title={app.name}
                  className="tp-tap"
                  style={{
                    width: "100%",
                    minHeight: 48,
                    height: 48,
                    minWidth: 0,
                    display: "inline-flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 2,
                    border: "none",
                    borderRadius: 14,
                    padding: "4px 3px",
                    background: "transparent",
                    color: "var(--m-ink-2)",
                    cursor: "pointer",
                  }}
                >
                  {app.cachedIconDataUrl ? (
                    <img
                      src={app.cachedIconDataUrl}
                      alt={app.name}
                      style={{ width: 18, height: 18, borderRadius: 5, objectFit: "cover" }}
                    />
                  ) : (
                    <span
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 6,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                        fontSize: 10.5,
                        fontWeight: 700,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {app.name.trim().slice(0, 1).toUpperCase() || "A"}
                    </span>
                  )}
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 500,
                      lineHeight: 1.1,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      maxWidth: "100%",
                    }}
                  >
                    {app.name}
                  </span>
                </button>
              ))}
            </>
          )}
          </>
        )}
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
      {pinnedMiniApps.length > 0 && onOpenPinnedMiniApp && !hidden && (
        <div
          aria-label="置顶小程序快捷栏"
          className="tp-scroll-x"
          style={{
            position: "absolute",
            left: 14,
            right: 14,
            maxWidth: 412,
            margin: "0 auto",
            bottom: "calc(max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px) + 74px)",
            zIndex: 24,
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "2px 0",
          }}
        >
          {pinnedMiniApps.map((app) => (
            <button
              key={`bottom-pin-${app.id}`}
              type="button"
              onClick={() => {
                triggerLightHaptic();
                onOpenPinnedMiniApp(app.id);
              }}
              className="tp-tap"
              style={{
                height: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-floating-tab-border)",
                background: "var(--m-floating-tab-bg)",
                backdropFilter: "blur(24px) saturate(180%)",
                WebkitBackdropFilter: "blur(24px) saturate(180%)",
                boxShadow: "0 4px 14px rgba(0, 0, 0, 0.08)",
                color: "var(--m-ink)",
                fontSize: 11.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {app.cachedIconDataUrl ? (
                <img
                  src={app.cachedIconDataUrl}
                  alt={app.name}
                  style={{ width: 14, height: 14, borderRadius: 4, objectFit: "cover" }}
                />
              ) : (
                <Pin size={11} style={{ color: "var(--m-ink-3)" }} />
              )}
              <span>{app.name}</span>
            </button>
          ))}
        </div>
      )}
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
