import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  Friend,
  Message,
  NeedsYouItem,
  ThreadSummary,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { ArrowRight, Bot as BotIcon, Mail, Pin, Plus, Search, UserPlus, Users, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { useMobileI18n } from "../lib/i18n.tsx";
import {
  formatBotPhaseWithActivity,
  getBotTurnPhaseDotColor,
  getBotTurnPhaseLabel,
  isBotTurnActive,
} from "../lib/botTurnPhase.ts";
import { NeedsYouSheet } from "../screens/NeedsYouSheet.tsx";
import { ChatThreadRow } from "./ChatThreadRow.tsx";
import { ConnectionStatusDot, type ConnectionState } from "../MobileHeader.tsx";
import { CreateGroupOrBotSheet, type CreateSheetMode } from "./CreateGroupOrBotSheet.tsx";
import { InboxSheet, resolveMobileInboxBucket } from "./InboxSheet.tsx";

export interface ChatsTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  connectionState?: ConnectionState;
  hiddenOverrides: Record<string, boolean>;
  pinnedOverrides: Record<string, boolean>;
  mutedOverrides?: Record<string, boolean>;
  cardStatusOverrides?: Record<string, ActionCardPayload["status"]>;
  activeThreadId?: string | null;
  onToggleHiddenLocal: (threadId: string, hidden: boolean) => void;
  onTogglePinnedLocal: (threadId: string, pinned: boolean) => void;
  onOpenThread: (threadId: string) => void;
  onOpenContacts?: () => void;
  onOpenTeam?: (projectId?: string | null) => void;
  onResolveCardLocal: (cardId: string, status: Exclude<ActionCardPayload["status"], "pending">) => void;
  onOpenMe?: () => void;
  onRefresh?: () => Promise<void>;
}

function formatSpotlightPreview(raw?: string | null): string {
  let text = (raw ?? "").trim();
  if (!text) return "";
  if (/^\[digest\]/i.test(text)) {
    const nl = text.indexOf("\n");
    if (nl >= 0) {
      text = text.slice(nl + 1).trim();
      if (!text) return "使用了工具";
    } else {
      return "使用了工具";
    }
  }
  return text.replace(/\*\*/g, "").replace(/`/g, "");
}

function extractMessageSnippet(m: Message): string {
  let text = (m.text ?? "").trim();
  if (/^\[digest\]/i.test(text)) {
    const nl = text.indexOf("\n");
    if (nl >= 0) {
      text = text.slice(nl + 1).trim();
    } else {
      text = "";
    }
  }
  const cleaned = text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/^[-*•]\s+/gm, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned) return cleaned;
  if (m.attachments && m.attachments.length > 0) {
    const first = m.attachments[0]!;
    return first.kind === "image" ? "[图片]" : `[文件] ${first.name}`;
  }
  if (m.actionCard) return `[审批] ${m.actionCard.actionSummary || m.actionCard.targetName}`;
  if (m.liveTaskCard) return `[任务] ${m.liveTaskCard.title}`;
  if (m.skillShare) return `[技能] ${m.skillShare.name}`;
  if (m.contextCapsule) return `[引用] ${m.contextCapsule.title}`;
  return "";
}

export function ChatsTab({
  snapshot,
  api,
  connectionState,
  hiddenOverrides,
  pinnedOverrides,
  mutedOverrides = {},
  cardStatusOverrides = {},
  activeThreadId,
  onToggleHiddenLocal,
  onTogglePinnedLocal,
  onOpenThread,
  onOpenContacts,
  onOpenTeam,
  onResolveCardLocal,
  onRefresh,
}: ChatsTabProps) {
  const { t } = useMobileI18n();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [kindFilter, setKindFilter] = useState<"all" | "group" | "friend_dm" | "bot_dm">("all");
  const [openActionRowId, setOpenActionRowId] = useState<string | null>(null);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [createSheetMode, setCreateSheetMode] = useState<CreateSheetMode | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 60);
    }
  }, [searchOpen]);

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
  const friendMap = useMemo(
    () => new Map<string, Friend>(snapshot.friends.map((f) => [f.id, f])),
    [snapshot.friends],
  );
  const groupMap = useMemo(() => new Map(snapshot.groups.map((g) => [g.id, g])), [snapshot.groups]);

  const pendingApprovals = useMemo(
    () => snapshot.needsYou.filter((n) => !n.actionCardId || !cardStatusOverrides[n.actionCardId]),
    [snapshot.needsYou, cardStatusOverrides],
  );

  const inboxUnreadCount = useMemo(() => {
    const activeCardIds = new Set(
      pendingApprovals.map((n) => n.actionCardId).filter((x): x is string => Boolean(x)),
    );
    const inboxOnly = (snapshot.inbox ?? []).filter((i) => {
      if (resolveMobileInboxBucket(i) === null) return false;
      if (i.id.startsWith("hb_rem_card_") && activeCardIds.has(i.id.slice("hb_rem_card_".length))) {
        return false;
      }
      return !i.read || i.status === "pending";
    }).length;
    return pendingApprovals.length + inboxOnly;
  }, [snapshot.inbox, pendingApprovals]);

  const normalizedThreads = useMemo(() => {
    const localIds = new Set([snapshot.me.id, snapshot.me.irohNodeId].filter((v): v is string => Boolean(v)));
    return snapshot.threads
      .map((t) => {
        const threadMsgs = snapshot.messagesByThread[t.id] ?? [];
        let computedPreview = "";
        let computedAt = t.lastMessageAt;
        for (let i = threadMsgs.length - 1; i >= 0; i--) {
          const m = threadMsgs[i];
          if (!m || m.role === "system") continue;
          const snippet = extractMessageSnippet(m);
          if (!snippet) continue;
          if (t.kind === "group") {
            let senderPrefix = "";
            if (m.role === "bot") {
              senderPrefix =
                (m.senderBotId ? botMap.get(m.senderBotId)?.name : undefined) ||
                m.senderName ||
                "AI";
            } else if (m.role === "user") {
              const isMe = !m.senderUserId || localIds.has(m.senderUserId);
              senderPrefix = isMe
                ? "我"
                : friendMap.get(m.senderUserId!)?.name || m.senderName || "好友";
            }
            computedPreview = senderPrefix ? `${senderPrefix}: ${snippet}` : snippet;
          } else {
            computedPreview = snippet;
          }
          computedAt = Math.max(t.lastMessageAt, m.createdAt);
          break;
        }
        return {
          ...t,
          lastMessagePreview: computedPreview || t.lastMessagePreview || "还没有消息",
          lastMessageAt: computedAt,
          hidden: hiddenOverrides[t.id] ?? t.hidden,
          pinned: pinnedOverrides[t.id] ?? t.pinned,
        };
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.lastMessageAt - a.lastMessageAt;
      });
  }, [snapshot.threads, snapshot.messagesByThread, snapshot.me.id, snapshot.me.irohNodeId, botMap, friendMap, hiddenOverrides, pinnedOverrides]);

  const assistantBot = useMemo(() => {
    if (snapshot.me.assistantBotId) {
      const explicit = snapshot.bots.find((b) => b.id === snapshot.me.assistantBotId);
      if (explicit) return explicit;
    }
    return snapshot.bots[0];
  }, [snapshot.bots, snapshot.me.assistantBotId]);

  const assistantThread = useMemo(() => {
    if (!assistantBot) return undefined;
    return normalizedThreads.find(
      (t) => t.id === assistantBot.dmThreadId || (t.kind === "bot_dm" && t.targetId === assistantBot.id),
    );
  }, [assistantBot, normalizedThreads]);

  const isSearching = query.trim().length > 0;
  const showSpotlight = !isSearching && Boolean(assistantBot);

  const visibleThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return normalizedThreads.filter((t) => {
      if (!isSearching && t.hidden) return false;
      // Avoid duplicating the centered assistant spotlight when not searching
      if (showSpotlight && assistantThread && t.id === assistantThread.id) return false;
      if (kindFilter !== "all" && t.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.projectName ?? "").toLowerCase().includes(q) ||
        t.lastMessagePreview.toLowerCase().includes(q)
      );
    });
  }, [normalizedThreads, isSearching, showSpotlight, assistantThread, kindFilter, query]);

  const handleHide = async (t: ThreadSummary, nextHidden: boolean) => {
    onToggleHiddenLocal(t.id, nextHidden);
    setOpenActionRowId(null);
    await api.updateThreadFlags(t.id, { hidden: nextHidden });
  };

  const handlePin = async (t: ThreadSummary, nextPinned: boolean) => {
    onTogglePinnedLocal(t.id, nextPinned);
    setOpenActionRowId(null);
    await api.updateThreadFlags(t.id, { pinned: nextPinned });
  };

  const handleQuickResolveNeedsYou = async (
    item: NeedsYouItem,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => {
    if (item.actionCardId) {
      onResolveCardLocal(item.actionCardId, decision);
      await api.resolveActionCard(item.actionCardId, decision);
    } else if (item.routineId) {
      await api.runRoutine(item.routineId);
    }
  };

  const openThreadAndMarkRead = (threadId: string) => {
    void api.updateThreadFlags(threadId, { markRead: true });
    onOpenThread(threadId);
  };

  const kindOptions = [
    { value: "all", label: "全部" },
    { value: "group", label: "群聊" },
    { value: "friend_dm", label: "好友" },
    { value: "bot_dm", label: "AI" },
  ] as const;

  const assistantActive = isBotTurnActive(assistantBot);

  const assistantPreview = useMemo(() => {
    if (!assistantBot) return "";
    if (isBotTurnActive(assistantBot)) {
      return formatBotPhaseWithActivity(assistantBot);
    }
    const clean = formatSpotlightPreview(assistantThread?.lastMessagePreview);
    return clean || assistantBot.title || "个人专属助理 · 点击开始对话";
  }, [assistantBot, assistantThread?.lastMessagePreview]);

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "var(--m-canvas)" }}>
      {/* Pinned Single-Line 52px Header */}
      <div className="tp-safe-top" style={{ background: "var(--m-canvas)", position: "relative", zIndex: 25 }}>
        <div
          className="tp-mobile-topbar"
          style={{
            height: 52,
            minHeight: 52,
            padding: "0 12px 0 16px",
          }}
        >
          {/* Left: 3pace SVG logo + live P2P dot */}
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <h1 className="tp-mobile-title" aria-label="3pace" style={{ display: "inline-flex", alignItems: "center" }}>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="192.5 169 95 22"
                width={82}
                height={19}
                fill="currentColor"
                aria-hidden="true"
                style={{ display: "block" }}
              >
                <path d="M252.05937,180.11035c-0.05801,-4.13102 2.65199,-6.93422 6.18051,-6.93422c2.72017,0 6.48314,0 8.60318,0c0.97007,0 1.62171,0.21105 1.60382,1.62158c-0.0107,0.84439 -0.68019,1.4755 -1.6038,1.47635c-2.40809,0.00223 -6.82256,0.00651 -7.93873,0.00894c-2.13625,0.00466 -3.69045,1.35639 -3.66248,3.49246c0.02813,2.1479 1.47963,3.62114 3.62764,3.60348c2.06826,-0.01701 7.47609,-0.0364 8.32753,-0.04341c0.82493,-0.00678 1.37357,0.61901 1.35338,1.44372c-0.0371,1.51547 -0.66258,1.66236 -1.66142,1.66236c-1.7267,0 -7.3933,0 -8.87524,0c-2.54889,0 -5.89002,-1.74737 -5.95439,-6.33126z" />
                <path d="M224.94856,186.42909c-1.48193,0 -4.09725,0 -5.82396,0c-0.99884,0 -1.69254,-0.66399 -1.66142,-1.66236c0.02571,-1.32704 0.52844,-1.4505 1.35338,-1.44372c0.85144,0.007 3.20799,0.0264 5.27625,0.04341c2.14802,0.01767 3.5995,-1.45557 3.62763,-3.60348c0.02798,-2.13607 -1.52623,-3.4878 -3.66248,-3.49246c-1.55643,-0.00339 -3.33292,-0.00727 -4.76197,-0.01038c-1.83549,-0.004 -2.87459,1.35838 -2.88818,3.19383c-0.01303,1.76008 -0.02906,8.20631 -0.04162,9.90084c-0.0058,0.7828 -0.50145,1.35682 -1.28427,1.35682c-0.61669,0 -2.11752,0 -2.11752,0c0,0 0,-9.022 0,-11.2921c0,-3.64723 2.38254,-6.25588 6.02976,-6.25588c2.15241,0 4.37678,0 5.72828,0c3.52852,0 6.23852,2.80321 6.18051,6.93422c-0.06437,4.58389 -3.4055,6.33125 -5.95439,6.33125z" />
                <path d="M269.31593,179.98125c-0.05801,-4.13102 2.65199,-6.93422 6.18051,-6.93422c0.75654,0 4.33979,0 7.34801,0c2.56783,0 4.39406,1.66032 4.42235,4.228c0.02557,2.32135 -1.83342,3.75072 -4.15489,3.76291c-2.66419,0.01399 -10.23876,0.05376 -10.23876,0.05376c0,0 0.01784,2.24596 2.6366,2.33147c3.1555,0.10303 8.21102,-0.11802 9.8513,-0.11347c0.81309,0.00226 1.28974,0.53935 1.29307,1.35244c0.06678,1.59834 -0.4348,1.81096 -1.40505,1.81096c-2.80349,0 -8.89877,0 -10.03228,0c-2.54889,0 -5.83649,-1.90795 -5.90086,-6.49184zM283.21918,178.20351c0.67943,0 1.07805,-0.30493 1.03636,-1.03637c-0.04182,-0.73373 -0.464,-1.19696 -1.03636,-1.19696c-0.20663,0 -4.36438,0.01698 -7.43853,-0.01278c-2.81141,-0.02722 -3.07287,2.44096 -3.07287,2.44096c0,0 9.93903,-0.19485 10.5114,-0.19485z" />
                <path d="M231.94221,180.17415c-0.05767,-4.10572 2.63584,-6.89891 6.14288,-6.90808c1.34327,-0.00351 3.55409,-0.00929 5.6934,-0.01489c3.62503,-0.00948 5.69791,2.57661 6.34253,6.14387c0.40772,2.25627 1.80562,7.08341 1.80562,7.08341c0,0 -2.17643,-0.03332 -2.78424,-0.04262c-0.49143,-0.00753 -0.74032,-0.34118 -0.8542,-0.8193c-0.29001,-1.21767 -0.83884,-3.55815 -1.1819,-5.24638c-0.48142,-2.36907 -1.80347,-4.0493 -3.62779,-4.04055c-1.42035,0.00681 -3.18603,0.01528 -4.73298,0.0227c-2.12324,0.01018 -3.66798,1.35772 -3.64018,3.48072c0.02796,2.13475 1.47062,3.59526 3.60556,3.57211c2.05567,-0.02228 4.57261,-0.04768 5.41887,-0.05685c0.81991,-0.00888 1.72731,0.02947 1.63637,1.4314c0.03094,0.9922 -0.94978,1.65396 -1.94254,1.65656c-1.71619,0.00449 -4.49032,0.01129 -5.96323,0.01514c-2.53337,0.00663 -5.85416,-1.7214 -5.91814,-6.27723z" />
                <path d="M192.86019,184.99025c0.24604,-0.82552 0.53802,-1.64183 1.51439,-1.6559c1.55617,-0.02244 8.39001,-0.10252 11.51554,-0.14758c1.28877,-0.01858 2.1954,-0.80245 2.22794,-2.09094c0.0346,-1.37003 -1.10708,-2.17713 -2.47755,-2.17926c-1.43069,-0.00223 -6.3797,-0.00804 -8.44463,-0.01126c-1.65479,-0.00128 -1.56975,-0.51732 -1.4093,-1.32728c0.23821,-1.20248 0.66684,-1.88092 1.72385,-1.87749c1.14154,0.00369 5.62532,0.01426 7.8797,0.02156c1.2363,0.004 2.29009,-0.61193 2.28028,-1.84819c-0.00628,-0.79104 -0.42237,-1.44504 -1.21344,-1.44503c-1.49624,0.00001 -8.09216,0.00004 -10.98197,0.00005c-0.88854,0.00001 -1.05521,-0.2546 -1.50744,-1.44462c-0.40885,-1.07586 0.30626,-1.69587 1.45719,-1.69587c2.83467,0 8.83794,0 10.96941,0c2.48221,0 4.41836,1.91468 4.44727,4.21032c0.02555,2.02869 -1.43239,3.5153 -1.43239,3.5153c0,0 1.88429,1.15225 1.9471,3.89423c0.07247,3.16365 -1.92313,5.52728 -5.08761,5.52728c-2.37838,0 -9.19052,0 -11.95553,0c-1.67465,0 -1.73173,-0.50953 -1.45282,-1.44532z" />
              </svg>
            </h1>
            <ConnectionStatusDot
              state={connectionState ?? (snapshot.me.p2pOnline ? "connected" : "offline")}
            />
          </div>

          {/* Right: Contacts + Inbox + Search Toggle + Plus Menu */}
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button
              type="button"
              aria-label={t("nav.contacts", "通讯录")}
              title={t("nav.contacts", "通讯录")}
              onClick={() => {
                setPlusMenuOpen(false);
                onOpenContacts?.();
              }}
              className="tp-tap"
              style={{
                width: 36,
                minWidth: 36,
                height: 36,
                minHeight: 36,
                borderRadius: 11,
                border: "none",
                background: "transparent",
                color: "var(--m-ink)",
              }}
            >
              <Users size={18} strokeWidth={1.85} />
            </button>

            <button
              type="button"
              aria-label={t("inbox.title", "收件箱")}
              onClick={() => {
                setPlusMenuOpen(false);
                setInboxOpen(true);
              }}
              className="tp-tap"
              style={{
                position: "relative",
                width: 36,
                minWidth: 36,
                height: 36,
                minHeight: 36,
                borderRadius: 11,
                border: "none",
                background: "transparent",
                color: "var(--m-ink)",
              }}
            >
              <Mail size={18} strokeWidth={1.85} />
              {inboxUnreadCount > 0 && (
                <span
                  className="tp-tabular"
                  style={{
                    position: "absolute",
                    top: 3,
                    right: 2,
                    minWidth: 16,
                    height: 16,
                    padding: "0 4px",
                    borderRadius: 999,
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    border: "1.5px solid var(--m-canvas)",
                    fontSize: 9.5,
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    lineHeight: 1,
                  }}
                >
                  {inboxUnreadCount > 9 ? "9+" : inboxUnreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              aria-label={searchOpen ? "收起搜索" : "搜索会话"}
              onClick={() => {
                setPlusMenuOpen(false);
                if (searchOpen) {
                  setSearchOpen(false);
                  setQuery("");
                } else {
                  setSearchOpen(true);
                }
              }}
              className="tp-tap"
              style={{
                width: 36,
                minWidth: 36,
                height: 36,
                minHeight: 36,
                borderRadius: 11,
                border: "none",
                background: searchOpen ? "var(--m-subtle)" : "transparent",
                color: "var(--m-ink)",
              }}
            >
              <Search size={18} strokeWidth={1.85} />
            </button>

            <div style={{ position: "relative" }}>
              <button
                type="button"
                aria-label="新建或添加"
                onClick={() => setPlusMenuOpen((v) => !v)}
                className="tp-tap"
                style={{
                  width: 36,
                  minWidth: 36,
                  height: 36,
                  minHeight: 36,
                  borderRadius: 11,
                  border: "none",
                  background: plusMenuOpen ? "var(--m-subtle)" : "transparent",
                  color: "var(--m-ink)",
                }}
              >
                <Plus size={19} strokeWidth={2} />
              </button>

              {plusMenuOpen && (
                <>
                  <div
                    onClick={() => setPlusMenuOpen(false)}
                    style={{ position: "fixed", inset: 0, zIndex: 35 }}
                  />
                  <div
                    style={{
                      position: "absolute",
                      right: 0,
                      top: "calc(100% + 6px)",
                      zIndex: 40,
                      width: 164,
                      background: "var(--m-surface)",
                      border: "1px solid var(--m-border)",
                      borderRadius: 15,
                      boxShadow: "0 12px 32px rgba(0, 0, 0, 0.12)",
                      padding: 5,
                      display: "flex",
                      flexDirection: "column",
                      gap: 2,
                    }}
                  >
                    {(
                      [
                        { mode: "group", label: "新建群聊", Icon: Users },
                        { mode: "bot", label: "新建机器人", Icon: BotIcon },
                        { mode: "friend", label: "添加好友", Icon: UserPlus },
                      ] as const
                    ).map(({ mode, label, Icon }) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => {
                          setPlusMenuOpen(false);
                          setCreateSheetMode(mode);
                        }}
                        style={{
                          width: "100%",
                          padding: "9px 11px",
                          borderRadius: 10,
                          border: "none",
                          background: "transparent",
                          color: "var(--m-ink)",
                          fontSize: 13.5,
                          fontWeight: 550,
                          display: "flex",
                          alignItems: "center",
                          gap: 9,
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        <Icon size={15} strokeWidth={1.85} style={{ color: "var(--m-ink-2)" }} />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Sleek Collapsible Inline Search Strip */}
        {searchOpen && (
          <div style={{ padding: "2px 16px 10px", background: "var(--m-canvas)" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                background: "var(--m-surface)",
                border: "1px solid var(--m-border)",
                borderRadius: 12,
                padding: "0 11px",
                height: 36,
              }}
            >
              <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索对话、群聊、好友或 AI 成员…"
                style={{
                  flex: 1,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  fontSize: 13.5,
                }}
              />
              <button
                type="button"
                aria-label="关闭搜索"
                onClick={() => {
                  if (query) {
                    setQuery("");
                  } else {
                    setSearchOpen(false);
                  }
                }}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  padding: 0,
                  display: "inline-flex",
                  cursor: "pointer",
                }}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Main Scrollable Content */}
      <div className="tp-scroll-y tp-tab-content-pad">
        {/* Centered Personal Assistant Spotlight */}
        {showSpotlight && assistantBot && (
          <div className="tp-hairline-b" style={{ padding: "10px 16px 14px", background: "var(--m-canvas)" }}>
            <button
              type="button"
              onClick={() => {
                if (assistantThread) openThreadAndMarkRead(assistantThread.id);
              }}
              className="tp-tap"
              style={{
                width: "100%",
                border:
                  assistantThread && activeThreadId === assistantThread.id
                    ? "1px solid var(--m-border-strong)"
                    : "0.5px solid var(--edge-hairline)",
                borderRadius: 22,
                background:
                  assistantThread && activeThreadId === assistantThread.id
                    ? "var(--m-subtle)"
                    : "var(--bg-elevated)",
                boxShadow: "0 2px 10px rgba(0, 0, 0, 0.04)",
                padding: "16px 18px 14px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                textAlign: "center",
              }}
            >
              <div style={{ position: "relative", display: "inline-flex" }}>
                <BotAvatar bot={assistantBot} size={52} showBusyDot />
                {assistantThread && assistantThread.unreadCount > 0 && (
                  <span
                    className="tp-tabular"
                    style={{
                      position: "absolute",
                      top: -2,
                      right: -4,
                      minWidth: 18,
                      height: 18,
                      padding: "0 5px",
                      borderRadius: 999,
                      background: "var(--m-capsule-bg)",
                      color: "var(--m-capsule-ink)",
                      border: "2px solid var(--bg-elevated)",
                      fontSize: 10.5,
                      fontWeight: 500,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {assistantThread.unreadCount}
                  </span>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                <span
                  style={{
                    fontSize: 15.5,
                    fontWeight: 500,
                    letterSpacing: "-0.015em",
                    color: "var(--m-ink)",
                  }}
                >
                  {assistantBot.name}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 500,
                    padding: "1.5px 7px",
                    borderRadius: 999,
                    background: assistantActive
                      ? assistantBot.turnPhase === "waiting_approval"
                        ? "rgba(217, 119, 6, 0.14)"
                        : "rgba(22, 163, 74, 0.12)"
                      : "var(--m-surface)",
                    color: assistantActive ? getBotTurnPhaseDotColor(assistantBot) : "var(--m-ink-3)",
                    border: "0.5px solid var(--m-hairline)",
                  }}
                >
                  {assistantActive ? getBotTurnPhaseLabel(assistantBot) : "主助理"}
                </span>
                {assistantThread?.pinned && (
                  <Pin
                    size={11.5}
                    strokeWidth={1.85}
                    aria-label={t("settings.pin_chat", "置顶聊天")}
                    style={{ color: "var(--m-ink-3)", flexShrink: 0 }}
                  />
                )}
              </div>

              <div
                style={{
                  maxWidth: "90%",
                  fontSize: 12.5,
                  color: assistantActive ? "var(--m-ink-2)" : "var(--m-ink-3)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  lineHeight: 1.35,
                }}
              >
                {assistantPreview}
              </div>
            </button>
          </div>
        )}

        {/* Compact Slim Pending Approval Strip (ONLY when pendingApprovals.length > 0) */}
        {pendingApprovals.length > 0 && (
          <div className="tp-hairline-b" style={{ padding: "9px 16px", background: "var(--m-canvas)" }}>
            <button
              type="button"
              onClick={() => setInboxOpen(true)}
              style={{
                width: "100%",
                border: "1px solid var(--m-border)",
                borderRadius: 13,
                background: "var(--m-surface)",
                padding: "8px 10px 8px 12px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    background: "var(--m-ink)",
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: "var(--m-ink)",
                    flexShrink: 0,
                  }}
                >
                  {t("inbox.approvals_count", "待处理审批")} · {pendingApprovals.length}
                </span>
                <span
                  style={{
                    fontSize: 12.5,
                    color: "var(--m-ink-3)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {pendingApprovals[0]?.botName ? `${pendingApprovals[0].botName}：` : ""}
                  {pendingApprovals[0]?.summary}
                </span>
              </div>

              <span
                style={{
                  height: 26,
                  padding: "0 10px",
                  borderRadius: 999,
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 11.5,
                  fontWeight: 500,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  flexShrink: 0,
                }}
              >
                <span>处理</span>
                <ArrowRight size={11} />
              </span>
            </button>
          </div>
        )}

        {/* Subtle Filter Chips */}
        <div
          className="tp-no-scrollbar tp-hairline-b"
          style={{
            padding: "9px 16px",
            display: "flex",
            alignItems: "center",
            gap: 6,
            overflowX: "auto",
            background: "var(--m-canvas)",
          }}
        >
          {kindOptions.map((opt) => {
            const active = kindFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setKindFilter(opt.value)}
                style={{
                  height: 27,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                  background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                  color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  fontSize: 12,
                  fontWeight: active ? 500 : 400,
                  whiteSpace: "nowrap",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Conversation List */}
        {visibleThreads.length === 0 ? (
          <div style={{ padding: "44px 24px", textAlign: "center", color: "var(--m-ink-3)", fontSize: 13.5 }}>
            {isSearching ? "暂无匹配的对话" : "暂无更多对话，点击右上角 + 发起群聊或添加好友"}
          </div>
        ) : (
          visibleThreads.map((t) => {
            const grp = t.kind === "group" ? groupMap.get(t.targetId) : undefined;
            const groupBots = grp
              ? grp.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
              : [];
            const tExt = t as ThreadSummary & { muted?: boolean; notifyMode?: string };
            const gExt = grp as (typeof grp & { muted?: boolean; notifyMode?: string }) | undefined;
            const isMuted =
              mutedOverrides[t.id] ??
              (typeof gExt?.muted === "boolean"
                ? gExt.muted
                : gExt?.notifyMode === "muted"
                  ? true
                  : typeof tExt.muted === "boolean"
                    ? tExt.muted
                    : tExt.notifyMode === "muted");
            return (
              <ChatThreadRow
                key={t.id}
                thread={t}
                apiBase={api.baseUrl}
                bot={t.kind === "bot_dm" ? botMap.get(t.targetId) : undefined}
                groupBots={groupBots}
                friend={t.kind === "friend_dm" ? friendMap.get(t.targetId) : undefined}
                muted={isMuted}
                isSelected={activeThreadId === t.id}
                isActionsOpen={openActionRowId === t.id}
                onToggleActions={() => setOpenActionRowId(openActionRowId === t.id ? null : t.id)}
                onOpen={() => openThreadAndMarkRead(t.id)}
                onPin={(next) => void handlePin(t, next)}
                onHide={() => void handleHide(t, !t.hidden)}
              />
            );
          })
        )}
      </div>

      {/* Sheets */}
      {needsYouOpen && (
        <NeedsYouSheet
          items={snapshot.needsYou}
          snapshot={snapshot}
          onClose={() => setNeedsYouOpen(false)}
          onResolve={(item, dec) => void handleQuickResolveNeedsYou(item, dec)}
          onOpenThread={onOpenThread}
        />
      )}

      {inboxOpen && (
        <InboxSheet
          snapshot={snapshot}
          api={api}
          cardStatusOverrides={cardStatusOverrides}
          onResolveCardLocal={onResolveCardLocal}
          onOpenThread={openThreadAndMarkRead}
          onOpenTeam={onOpenTeam}
          onClose={() => setInboxOpen(false)}
          onRefresh={onRefresh}
        />
      )}

      {createSheetMode && (
        <CreateGroupOrBotSheet
          initialMode={createSheetMode}
          snapshot={snapshot}
          api={api}
          onOpenThread={openThreadAndMarkRead}
          onClose={() => setCreateSheetMode(null)}
          onRefresh={onRefresh}
        />
      )}
    </div>
  );
}
