import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  ChatAttachment,
  FileContextCapsule,
  Message,
  ReviewDiffItem,
  ServerEvent,
  ThreadSummary,
} from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar } from "@3pace/ui";
import { AlertCircle, ArrowLeft, AtSign, Plus, SlidersHorizontal } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { speakMessage, stopSpeaking, subscribeTts } from "../lib/tts.ts";
import {
  ChatComposerBar,
  type ExternalMentionInsert,
  type MobileComposerWorkMode,
} from "./ChatComposerBar.tsx";
import { ChatInspectorSheet } from "./ChatInspectorSheet.tsx";
import { ChatMessageItem } from "./ChatMessageItem.tsx";

interface LiveMobileStream {
  messageId: string;
  botId: string;
  text: string;
  startedAt: number;
}

export interface ChatDetailScreenProps {
  thread: ThreadSummary;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  localMessages: Message[];
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  installedSkillOverrides: Record<string, boolean>;
  diffStatusOverrides: Record<string, ReviewDiffItem["status"]>;
  onAppendLocalMessage: (msg: Message) => void;
  onResolveCardLocal: (cardId: string, status: Exclude<ActionCardPayload["status"], "pending">) => void;
  onInstallSkillLocal: (skillId: string) => void;
  onUpdateDiffLocal: (diffId: string, status: ReviewDiffItem["status"]) => void;
  onOpenDoc: (docId: string) => void;
  onOpenLocalFile: (filePath: string, title: string) => void;
  onBack: () => void;
}

export function ChatDetailScreen({
  thread,
  snapshot,
  api,
  localMessages,
  cardStatusOverrides,
  installedSkillOverrides,
  diffStatusOverrides,
  onAppendLocalMessage,
  onResolveCardLocal,
  onInstallSkillLocal,
  onUpdateDiffLocal,
  onOpenDoc,
  onOpenLocalFile,
  onBack,
}: ChatDetailScreenProps) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [composerPickerOpen, setComposerPickerOpen] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [pinnedMessageIds, setPinnedMessageIds] = useState<Record<string, boolean>>({});
  const [streamsByMsgId, setStreamsByMsgId] = useState<Record<string, LiveMobileStream>>({});
  const [stopping, setStopping] = useState(false);
  const [selectedHeaderBotId, setSelectedHeaderBotId] = useState<string | null>(null);
  const [externalMentionInsert, setExternalMentionInsert] = useState<ExternalMentionInsert | null>(null);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [workMode, setWorkMode] = useState<MobileComposerWorkMode>("chat");
  const [clearedAfterTs, setClearedAfterTs] = useState<number>(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
  const targetBot = thread.kind === "bot_dm" ? botMap.get(thread.targetId) : undefined;
  const targetFriend = useMemo(
    () => (thread.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined),
    [snapshot.friends, thread.kind, thread.targetId],
  );
  const targetGroup = useMemo(
    () =>
      thread.kind === "group"
        ? snapshot.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id)
        : undefined,
    [snapshot.groups, thread.id, thread.kind, thread.targetId],
  );
  const groupBots = useMemo(
    () => (targetGroup ? targetGroup.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b)) : []),
    [targetGroup, botMap],
  );

  const headerBots = useMemo(() => {
    if (targetGroup) return groupBots;
    if (targetBot) return [targetBot];
    return [];
  }, [targetGroup, groupBots, targetBot]);

  const selectedHeaderBot = useMemo(
    () => (selectedHeaderBotId ? botMap.get(selectedHeaderBotId) ?? null : null),
    [selectedHeaderBotId, botMap],
  );

  const isRemovedGroup = Boolean(targetGroup?.removedByPeer);
  const isRemovedFriend = Boolean(targetFriend?.removedByPeer);
  const isRemovedByPeer = isRemovedGroup || isRemovedFriend;

  useEffect(() => {
    setSelectedHeaderBotId(null);
    setReplyingTo(null);
    setClearedAfterTs(0);
  }, [thread.id]);

  useEffect(() => {
    const unsub = subscribeTts(setSpeakingMessageId);
    return () => {
      unsub();
      stopSpeaking();
    };
  }, [thread.id]);

  useEffect(() => {
    setStreamsByMsgId({});
    if (typeof EventSource === "undefined") return;
    const eventsUrl = `${api.baseUrl.replace(/\/+$/, "")}/api/events`;
    const es = new EventSource(eventsUrl);
    const handleRaw = (raw: string) => {
      try {
        const ev = JSON.parse(raw) as ServerEvent;
        if (!ev || typeof ev !== "object" || !("type" in ev)) return;
        if (ev.type === "stream_delta" && ev.threadId === thread.id) {
          setStreamsByMsgId((prev) => {
            const existing = prev[ev.messageId];
            return {
              ...prev,
              [ev.messageId]: {
                messageId: ev.messageId,
                botId: ev.botId,
                text: `${existing?.text ?? ""}${ev.delta}`,
                startedAt: existing?.startedAt ?? ev.at,
              },
            };
          });
        } else if (ev.type === "stream_done" && ev.threadId === thread.id) {
          setStreamsByMsgId((prev) => {
            if (!(ev.messageId in prev)) return prev;
            const next = { ...prev };
            delete next[ev.messageId];
            return next;
          });
        }
      } catch {
        // Ignore heartbeat frames
      }
    };
    es.onmessage = (e) => handleRaw(e.data);
    for (const evtName of ["stream_delta", "stream_done"]) {
      es.addEventListener(evtName, (e) => handleRaw((e as MessageEvent<string>).data));
    }
    return () => es.close();
  }, [api.baseUrl, thread.id]);

  const activeStreams = useMemo(() => Object.values(streamsByMsgId), [streamsByMsgId]);
  const streamingBotIds = useMemo(() => new Set(activeStreams.map((s) => s.botId)), [activeStreams]);

  const busyBots = useMemo(() => {
    if (targetBot) return targetBot.busy ? [targetBot] : [];
    if (targetGroup) {
      return snapshot.bots.filter((b) => targetGroup.memberBotIds.includes(b.id) && b.busy);
    }
    return [];
  }, [snapshot.bots, targetBot, targetGroup]);

  const isBotBusy = busyBots.length > 0 || activeStreams.length > 0;

  const messages = useMemo(() => {
    const serverMsgs = snapshot.messagesByThread[thread.id] ?? [];
    const seen = new Set(serverMsgs.map((m) => m.id));
    const extras = localMessages.filter((m) => !seen.has(m.id) && m.createdAt > clearedAfterTs);
    const merged = [...serverMsgs, ...extras].map((m) => {
      const live = streamsByMsgId[m.id];
      if (live && live.text.length >= m.text.length) {
        return { ...m, text: live.text };
      }
      return m;
    });
    const mergedIds = new Set(merged.map((m) => m.id));
    const streamOrphans: Message[] = activeStreams
      .filter((s) => !mergedIds.has(s.messageId))
      .map((s) => {
        const bot = botMap.get(s.botId);
        return {
          id: s.messageId,
          threadId: thread.id,
          role: "bot",
          senderBotId: s.botId,
          senderName: bot?.name ?? "AI",
          kind: "text",
          text: s.text || "正在思考…",
          createdAt: s.startedAt,
        };
      });
    return [...merged, ...streamOrphans].sort((a, b) => a.createdAt - b.createdAt);
  }, [snapshot.messagesByThread, thread.id, localMessages, clearedAfterTs, streamsByMsgId, activeStreams, botMap]);

  const messageById = useMemo(() => new Map<string, Message>(messages.map((m) => [m.id, m])), [messages]);

  useEffect(() => {
    if (activeStreams.length > 0) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
    }
  }, [activeStreams]);

  const handleStopGeneration = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await api.stopThread(thread.id);
      setStreamsByMsgId({});
    } catch {
      // Ignore network errors
    } finally {
      setStopping(false);
    }
  };

  const pendingDiffCount = snapshot.reviewDiffs.filter(
    (d) => d.threadId === thread.id && (diffStatusOverrides[d.id] ?? d.status) === "pending",
  ).length;
  const activeTaskCount = snapshot.taskLines.filter(
    (t) => t.threadId === thread.id && (t.status === "running" || t.status === "waiting_user"),
  ).length;
  const inspectorBadge = pendingDiffCount + activeTaskCount;

  const handleSend = async (
    text: string,
    capsule: FileContextCapsule | null,
    attachments?: ChatAttachment[],
    opts?: { replyToId?: string | null; workMode?: MobileComposerWorkMode },
  ) => {
    if (isRemovedByPeer) return;
    const replyToId = opts?.replyToId ?? replyingTo?.id ?? null;
    const effectiveMode = opts?.workMode ?? workMode;

    const optimistic: Message = {
      id: `local-${Date.now()}`,
      threadId: thread.id,
      role: "user",
      senderUserId: snapshot.me.id,
      senderName: snapshot.me.name,
      kind: "text",
      text,
      replyToId,
      contextCapsule: capsule,
      attachments,
      createdAt: Date.now(),
    };
    onAppendLocalMessage(optimistic);
    setReplyingTo(null);
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    });

    await api.sendMessage(thread.id, text, capsule, attachments, {
      ...(replyToId ? { replyToId } : {}),
      workMode: effectiveMode,
    });
  };

  const handlePickBot = async (messageId: string, botId: string) => {
    await api.pickBotForMessage(thread.id, messageId, botId);
  };

  const handleTogglePin = (msg: Message) => {
    const currentlyPinned = pinnedMessageIds[msg.id] ?? Boolean(msg.pinned);
    const nextPinned = !currentlyPinned;
    setPinnedMessageIds((p) => ({ ...p, [msg.id]: nextPinned }));
    if (!msg.id.startsWith("local-")) {
      void api.togglePinMessage(thread.id, msg.id, nextPinned);
    }
  };

  const mentionCandidates = useMemo(() => {
    const bots = (targetGroup ? groupBots : targetBot ? [targetBot] : []).map((b) => ({
      id: `bot-${b.id}`,
      name: b.name,
      subtitle: b.model || "AI",
    }));
    const friends = (targetGroup
      ? snapshot.friends.filter((f) => targetGroup.memberFriendIds.includes(f.id))
      : targetFriend
        ? [targetFriend]
        : []
    ).map((f) => ({
      id: `friend-${f.id}`,
      name: f.name,
      subtitle: "好友",
    }));
    return [...bots, ...friends];
  }, [targetGroup, groupBots, targetBot, snapshot.friends, targetFriend]);

  const handleResolveCard = async (
    cardId: string,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => {
    onResolveCardLocal(cardId, decision);
    await api.resolveActionCard(cardId, decision);
  };

  const handleInstallSkill = async (skillId: string) => {
    onInstallSkillLocal(skillId);
    await api.installSkill(skillId);
  };

  const openCapsule = (cap: FileContextCapsule) => {
    if (cap.targetKind === "local_file" && cap.targetId.includes("/")) {
      onOpenLocalFile(cap.targetId, cap.title);
    } else {
      onOpenDoc(cap.targetId);
    }
  };

  const contextHint = isBotBusy
    ? `${busyBots[0]?.name ?? "AI"} · ${busyBots[0]?.currentActivity ?? "实时输出中…"}`
    : thread.projectName
      ? thread.projectName
      : "";

  const isSelectedBotBusy = Boolean(
    selectedHeaderBot && (selectedHeaderBot.busy || streamingBotIds.has(selectedHeaderBot.id)),
  );

  return (
    <SwipeBackScreen onBack={onBack} disabled={inspectorOpen || Boolean(selectedHeaderBotId)}>
      {/* Compact Single-Line Chat Header with Desktop-Style Top Bot Avatar Navigation Strip */}
      <div
        className="tp-safe-top tp-hairline-b"
        style={{ background: "var(--m-canvas)", position: "relative", zIndex: 25 }}
      >
        <div
          style={{
            height: 52,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 10px 0 6px",
            gap: 6,
          }}
        >
          <button
            type="button"
            onClick={onBack}
            aria-label="返回会话列表"
            className="tp-tap"
            style={{
              width: 34,
              minWidth: 34,
              height: 34,
              minHeight: 34,
              borderRadius: 10,
              border: "none",
              background: "transparent",
              color: "var(--m-ink)",
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={19} strokeWidth={2} />
          </button>

          {/* Center Pill: Bot Avatar Strip + Room Title */}
          <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
            {headerBots.length > 0 ? (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  maxWidth: "100%",
                  height: 36,
                  padding: "0 10px 0 5px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  boxShadow: "0 1px 4px rgba(0, 0, 0, 0.04)",
                }}
              >
                <div
                  className="tp-no-scrollbar"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    overflowX: "auto",
                    flexShrink: 1,
                    minWidth: 0,
                    padding: "2px 1px",
                  }}
                >
                  {headerBots.map((bot) => {
                    const botBusy = Boolean(bot.busy || streamingBotIds.has(bot.id));
                    const isSelected = selectedHeaderBotId === bot.id;
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        aria-label={`${bot.name}${botBusy ? "（执行中）" : ""}`}
                        onClick={() => setSelectedHeaderBotId((prev) => (prev === bot.id ? null : bot.id))}
                        style={{
                          position: "relative",
                          width: 28,
                          height: 28,
                          borderRadius: 999,
                          padding: 0,
                          border: isSelected
                            ? "1.5px solid var(--m-ink)"
                            : botBusy
                              ? "1.5px solid #16A34A"
                              : "1px solid transparent",
                          background: "transparent",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          cursor: "pointer",
                        }}
                      >
                        <BotAvatar bot={bot} size={26} showBusyDot />
                      </button>
                    );
                  })}
                </div>

                <span
                  aria-hidden="true"
                  style={{ width: 1, height: 15, background: "var(--m-hairline)", flexShrink: 0 }}
                />

                <button
                  type="button"
                  onClick={() => {
                    setSelectedHeaderBotId(null);
                    setInspectorOpen(true);
                  }}
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: 0,
                    minWidth: 0,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                  }}
                >
                  <span
                    style={{
                      fontSize: 13.5,
                      fontWeight: 650,
                      letterSpacing: "-0.015em",
                      color: "var(--m-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      maxWidth: 132,
                    }}
                  >
                    {thread.title}
                  </span>
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, maxWidth: "100%" }}>
                <div style={{ flexShrink: 0, display: "inline-flex" }}>
                  {thread.kind === "group" ? (
                    <GroupAvatar members={groupBots} size={28} label={thread.title} />
                  ) : (
                    <PersonAvatar
                      name={targetFriend?.name ?? thread.title}
                      avatarUrl={targetFriend?.avatarUrl}
                      size={28}
                      online={targetFriend?.status === "online"}
                    />
                  )}
                </div>
                <span
                  style={{
                    fontSize: 15,
                    fontWeight: 700,
                    letterSpacing: "-0.015em",
                    color: "var(--m-ink)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {thread.title}
                </span>
              </div>
            )}
          </div>

          {/* Right Header Controls */}
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              aria-label="附加文档上下文"
              disabled={isRemovedByPeer}
              onClick={() => setComposerPickerOpen((v) => !v)}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 34,
                minHeight: 34,
                borderRadius: 10,
                border: "none",
                background: composerPickerOpen ? "var(--m-subtle)" : "transparent",
                color: "var(--m-ink-2)",
                opacity: isRemovedByPeer ? 0.35 : 1,
              }}
            >
              <Plus size={18} strokeWidth={1.85} />
            </button>

            <button
              type="button"
              aria-label="会话详情与设置"
              onClick={() => {
                setSelectedHeaderBotId(null);
                setInspectorOpen(true);
              }}
              className="tp-tap"
              style={{
                height: 34,
                minHeight: 34,
                minWidth: 34,
                padding: inspectorBadge > 0 ? "0 9px" : 0,
                borderRadius: 10,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
                gap: 5,
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              <SlidersHorizontal size={15} strokeWidth={1.85} />
              {inspectorBadge > 0 && (
                <span
                  className="tp-tabular"
                  style={{
                    minWidth: 16,
                    height: 16,
                    padding: "0 4px",
                    borderRadius: 999,
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 10.5,
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {inspectorBadge}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Crisp Floating White Popover for Tapped Header Bot Avatar */}
        {selectedHeaderBot && (
          <>
            <div
              onClick={() => setSelectedHeaderBotId(null)}
              style={{ position: "fixed", inset: 0, zIndex: 42 }}
            />
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: "50%",
                transform: "translateX(-50%)",
                width: 248,
                maxWidth: "calc(100% - 28px)",
                zIndex: 45,
                background: "var(--m-surface)",
                border: "1px solid var(--m-border)",
                borderRadius: 16,
                boxShadow: "0 12px 32px rgba(0, 0, 0, 0.12)",
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 9,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <BotAvatar bot={selectedHeaderBot} size={32} showBusyDot />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 680,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {selectedHeaderBot.name}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 550,
                        color: "var(--m-ink-2)",
                        border: "1px solid var(--m-border)",
                        borderRadius: 999,
                        padding: "1px 7px",
                        flexShrink: 0,
                        maxWidth: 110,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {selectedHeaderBot.model || selectedHeaderBot.engine}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 3 }}>
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        background: isSelectedBotBusy ? "#16A34A" : "var(--m-ink-3)",
                        opacity: isSelectedBotBusy ? 1 : 0.45,
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 12,
                        color: isSelectedBotBusy ? "var(--m-ink)" : "var(--m-ink-3)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {isSelectedBotBusy
                        ? (selectedHeaderBot.currentActivity || "正在思考…")
                        : "待命"}
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={isRemovedByPeer}
                onClick={() => {
                  setExternalMentionInsert({ id: Date.now(), name: selectedHeaderBot.name });
                  setSelectedHeaderBotId(null);
                }}
                className="tp-tap"
                style={{
                  width: "100%",
                  height: 34,
                  minHeight: 34,
                  borderRadius: 10,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  gap: 5,
                  opacity: isRemovedByPeer ? 0.4 : 1,
                }}
              >
                <AtSign size={12} />
                <span>提及 Ta</span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Pure Airy Message Stream */}
      <div
        ref={scrollRef}
        className="tp-scroll-y"
        style={{ padding: "16px 16px 14px", display: "flex", flexDirection: "column", gap: 18 }}
      >
        {messages.map((msg) => (
          <ChatMessageItem
            key={msg.id}
            msg={msg}
            quotedMsg={msg.replyToId ? messageById.get(msg.replyToId) : undefined}
            apiBase={api.baseUrl}
            botMap={botMap}
            friends={snapshot.friends}
            groupBots={targetGroup ? groupBots : []}
            fallbackBot={targetBot}
            skills={snapshot.skills}
            cardStatusOverrides={cardStatusOverrides}
            installedSkillOverrides={installedSkillOverrides}
            isSpeaking={speakingMessageId === msg.id}
            isStreaming={Boolean(streamsByMsgId[msg.id])}
            isPinned={pinnedMessageIds[msg.id]}
            onReply={isRemovedByPeer ? undefined : (m) => setReplyingTo(m)}
            onPickBot={
              isRemovedByPeer || !targetGroup
                ? undefined
                : (messageId, botId) => void handlePickBot(messageId, botId)
            }
            onToggleSpeak={(m) => speakMessage(m.id, m.text)}
            onTogglePin={() => handleTogglePin(msg)}
            onResolveCard={(id, dec) => void handleResolveCard(id, dec)}
            onInstallSkill={(id) => void handleInstallSkill(id)}
            onOpenCapsule={openCapsule}
          />
        ))}
      </div>

      {/* Read-Only Banner when Removed by Peer */}
      {isRemovedByPeer && (
        <div
          className="tp-hairline-t"
          style={{
            padding: "9px 16px",
            background: "var(--m-card-soft)",
            color: "var(--m-ink-2)",
            fontSize: 12.5,
            display: "flex",
            alignItems: "center",
            gap: 7,
          }}
        >
          <AlertCircle size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
          <span>
            {isRemovedGroup
              ? "你已被移出该群聊，当前仅可查看历史记录。"
              : "对方已解除好友关系，当前仅可查看历史记录。"}
          </span>
        </div>
      )}

      {/* Keyboard-Tight Floating Composer */}
      <ChatComposerBar
        threadTitle={thread.title}
        contextHint={contextHint}
        docs={snapshot.docs}
        mentionCandidates={mentionCandidates}
        isBotBusy={isBotBusy}
        stopping={stopping}
        disabled={isRemovedByPeer}
        disabledHint={isRemovedGroup ? "你已被移出该群聊" : "对方已解除好友关系"}
        pickerOpenExternal={composerPickerOpen}
        onPickerOpenChange={setComposerPickerOpen}
        externalMentionInsert={externalMentionInsert}
        onConsumeExternalMention={() => setExternalMentionInsert(null)}
        replyingTo={replyingTo}
        onCancelReply={() => setReplyingTo(null)}
        workMode={workMode}
        onWorkModeChange={setWorkMode}
        onUploadAttachment={(file) => api.uploadAttachment(file)}
        onStop={() => void handleStopGeneration()}
        onSend={(text, cap, atts, opts) => void handleSend(text, cap, atts, opts)}
      />

      {inspectorOpen && (
        <ChatInspectorSheet
          thread={thread}
          snapshot={snapshot}
          api={api}
          diffStatusOverrides={diffStatusOverrides}
          onUpdateDiffLocal={onUpdateDiffLocal}
          onThreadCleared={() => {
            setClearedAfterTs(Date.now());
            setStreamsByMsgId({});
          }}
          onGroupDeleted={() => {
            setInspectorOpen(false);
            onBack();
          }}
          onClose={() => setInspectorOpen(false)}
        />
      )}
    </SwipeBackScreen>
  );
}
