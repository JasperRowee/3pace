import React, { useMemo, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  Friend,
  NeedsYouItem,
  ThreadSummary,
} from "@3pace/shared";
import { ArrowRight, Search, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { MobileRootHeader, type CapsuleOption } from "../MobileHeader.tsx";
import { NeedsYouSheet } from "../screens/NeedsYouSheet.tsx";
import { ChatThreadRow } from "./ChatThreadRow.tsx";

export interface ChatsTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  hiddenOverrides: Record<string, boolean>;
  pinnedOverrides: Record<string, boolean>;
  onToggleHiddenLocal: (threadId: string, hidden: boolean) => void;
  onTogglePinnedLocal: (threadId: string, pinned: boolean) => void;
  onOpenThread: (threadId: string) => void;
  onResolveCardLocal: (cardId: string, status: Exclude<ActionCardPayload["status"], "pending">) => void;
  onOpenMe?: () => void;
}

export function ChatsTab({
  snapshot,
  api,
  hiddenOverrides,
  pinnedOverrides,
  onToggleHiddenLocal,
  onTogglePinnedLocal,
  onOpenThread,
  onResolveCardLocal,
  onOpenMe,
}: ChatsTabProps) {
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "group" | "bot_dm" | "friend_dm">("all");
  const [projectScope, setProjectScope] = useState<string>("all");
  const [openActionRowId, setOpenActionRowId] = useState<string | null>(null);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
  const friendMap = useMemo(
    () => new Map<string, Friend>(snapshot.friends.map((f) => [f.id, f])),
    [snapshot.friends],
  );
  const groupMap = useMemo(
    () => new Map(snapshot.groups.map((g) => [g.id, g])),
    [snapshot.groups],
  );

  const normalizedThreads = useMemo(() => {
    return snapshot.threads
      .map((t) => ({
        ...t,
        hidden: hiddenOverrides[t.id] ?? t.hidden,
        pinned: pinnedOverrides[t.id] ?? t.pinned,
      }))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.lastMessageAt - a.lastMessageAt;
      });
  }, [snapshot.threads, hiddenOverrides, pinnedOverrides]);

  const hiddenThreads = normalizedThreads.filter((t) => t.hidden);

  const capsuleOptions = useMemo<CapsuleOption[]>(() => {
    const opts: CapsuleOption[] = [
      { value: "all", label: "全部对话", sublabel: `${normalizedThreads.filter((t) => !t.hidden).length}` },
      ...snapshot.projects.map((p) => ({
        value: `proj:${p.id}`,
        label: p.name,
      })),
    ];
    if (hiddenThreads.length > 0) {
      opts.push({ value: "hidden", label: "已隐藏对话", sublabel: `${hiddenThreads.length}` });
    }
    return opts;
  }, [normalizedThreads, snapshot.projects, hiddenThreads.length]);

  const activeCapsuleLabel = useMemo(() => {
    return capsuleOptions.find((o) => o.value === projectScope)?.label ?? "全部对话";
  }, [capsuleOptions, projectScope]);

  const matchesSearch = (t: ThreadSummary) => {
    if (projectScope.startsWith("proj:")) {
      const pid = projectScope.slice(5);
      if (t.projectId !== pid) return false;
    }
    if (kindFilter !== "all" && t.kind !== kindFilter) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return (
      t.title.toLowerCase().includes(q) ||
      (t.projectName ?? "").toLowerCase().includes(q) ||
      t.lastMessagePreview.toLowerCase().includes(q)
    );
  };

  const visibleThreads =
    projectScope === "hidden"
      ? hiddenThreads.filter(matchesSearch)
      : normalizedThreads.filter((t) => (!t.hidden || query.trim() !== "") && matchesSearch(t));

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

  const kindOptions = [
    { value: "all", label: "全部" },
    { value: "bot_dm", label: "AI 成员" },
    { value: "group", label: "群聊" },
    { value: "friend_dm", label: "好友" },
  ] as const;

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "var(--m-canvas)" }}>
      <MobileRootHeader
        title="3pace"
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        capsuleLabel={activeCapsuleLabel}
        capsuleOptions={capsuleOptions}
        capsuleValue={projectScope}
        onSelectCapsule={setProjectScope}
        onPressAvatar={onOpenMe}
      />

      {/* Search & Capsule Filter Strip */}
      <div className="tp-hairline-b" style={{ padding: "2px 16px 11px", background: "var(--m-canvas)" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: "var(--m-subtle)",
            borderRadius: 12,
            padding: "0 12px",
            height: 36,
          }}
        >
          <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索对话、项目、AI 成员或好友…"
            style={{
              flex: 1,
              border: "none",
              outline: "none",
              background: "transparent",
              color: "var(--m-ink)",
              fontSize: 13.5,
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", padding: 0, cursor: "pointer" }}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="tp-no-scrollbar" style={{ marginTop: 9, overflowX: "auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div className="tp-capsule-strip">
            {kindOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setKindFilter(opt.value)}
                className={`tp-capsule-pill ${kindFilter === opt.value ? "is-active" : ""}`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {projectScope === "hidden" && (
            <button
              type="button"
              onClick={() => setProjectScope("all")}
              style={{
                border: "none",
                background: "transparent",
                fontSize: 12,
                color: "var(--m-ink-2)",
                fontWeight: 550,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              返回全部
            </button>
          )}
        </div>
      </div>

      <div className="tp-scroll-y">
        {/* Crisp #FAFAFA Needs-You Action Card Banner */}
        {snapshot.needsYou.length > 0 && projectScope !== "hidden" && (
          <div style={{ padding: "12px 16px 6px" }}>
            <button
              type="button"
              onClick={() => setNeedsYouOpen(true)}
              className="tp-action-card"
              style={{
                textAlign: "left",
                cursor: "pointer",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ width: 6, height: 6, borderRadius: 999, background: "var(--m-ink)" }} />
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--m-ink)" }}>
                    待拍板 · {snapshot.needsYou.length} 项需你确认
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 13,
                    color: "var(--m-ink-2)",
                    marginTop: 4,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {snapshot.needsYou[0]?.botName ? `${snapshot.needsYou[0].botName}：` : ""}
                  {snapshot.needsYou[0]?.summary}
                </div>
              </div>

              <span
                style={{
                  height: 30,
                  padding: "0 12px",
                  borderRadius: 999,
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  flexShrink: 0,
                }}
              >
                <span>处理</span>
                <ArrowRight size={12} />
              </span>
            </button>
          </div>
        )}

        {visibleThreads.length === 0 ? (
          <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--m-ink-3)", fontSize: 13.5 }}>
            暂无匹配的对话
          </div>
        ) : (
          visibleThreads.map((t) => {
            const grp = t.kind === "group" ? groupMap.get(t.targetId) : undefined;
            const groupBots = grp
              ? grp.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
              : [];
            return (
              <ChatThreadRow
                key={t.id}
                thread={t}
                bot={t.kind === "bot_dm" ? botMap.get(t.targetId) : undefined}
                groupBots={groupBots}
                friend={t.kind === "friend_dm" ? friendMap.get(t.targetId) : undefined}
                isActionsOpen={openActionRowId === t.id}
                onToggleActions={() => setOpenActionRowId(openActionRowId === t.id ? null : t.id)}
                onOpen={() => {
                  void api.updateThreadFlags(t.id, { markRead: true });
                  onOpenThread(t.id);
                }}
                onPin={(next) => void handlePin(t, next)}
                onHide={() => void handleHide(t, !t.hidden)}
              />
            );
          })
        )}
      </div>

      {needsYouOpen && (
        <NeedsYouSheet
          items={snapshot.needsYou}
          onClose={() => setNeedsYouOpen(false)}
          onResolve={(item, dec) => void handleQuickResolveNeedsYou(item, dec)}
          onOpenThread={onOpenThread}
        />
      )}
    </div>
  );
}
