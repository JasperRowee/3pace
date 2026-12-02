import React from "react";
import { BookUser, LayoutGrid, MessageSquare, User } from "lucide-react";

export type MobileTabId = "chats" | "contacts" | "hub" | "me";

export interface MobileTabBarProps {
  activeTab: MobileTabId;
  totalUnread: number;
  onSelectTab: (tab: MobileTabId) => void;
}

export function MobileTabBar({ activeTab, totalUnread, onSelectTab }: MobileTabBarProps) {
  const items = [
    { id: "chats", label: "消息", Icon: MessageSquare, badge: totalUnread },
    { id: "hub", label: "工作台", Icon: LayoutGrid, badge: 0 },
    { id: "contacts", label: "通讯录", Icon: BookUser, badge: 0 },
    { id: "me", label: "我的", Icon: User, badge: 0 },
  ] as const;

  return (
    <nav
      aria-label="底部导航"
      className="tp-hairline-t tp-safe-bottom"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(4, 1fr)",
        alignItems: "center",
        justifyItems: "center",
        background: "var(--m-tabbar-bg)",
        backdropFilter: "blur(20px)",
        WebkitBackdropFilter: "blur(20px)",
        paddingTop: 6,
        paddingLeft: 8,
        paddingRight: 8,
      }}
    >
      {items.map(({ id, label, Icon, badge }) => {
        const active = activeTab === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelectTab(id)}
            aria-current={active ? "page" : undefined}
            style={{
              display: "inline-flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 2.5,
              border: "none",
              borderRadius: 16,
              padding: active ? "7px 18px" : "6px 12px",
              minWidth: active ? 74 : 60,
              background: active ? "var(--m-capsule-bg)" : "transparent",
              color: active ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
              cursor: "pointer",
              position: "relative",
              WebkitTapHighlightColor: "transparent",
              transition: "background-color 170ms cubic-bezier(0.22, 1, 0.36, 1), color 170ms ease, transform 140ms ease",
            }}
          >
            <span style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <Icon size={18} strokeWidth={active ? 2.05 : 1.7} />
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
                    background: active ? "var(--m-capsule-ink)" : "var(--m-capsule-bg)",
                    color: active ? "var(--m-capsule-bg)" : "var(--m-capsule-ink)",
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
                fontSize: active ? 11.5 : 11,
                fontWeight: active ? 550 : 450,
                lineHeight: 1.15,
                letterSpacing: "-0.01em",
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
