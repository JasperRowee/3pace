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
import { ArrowLeft, Plus, SlidersHorizontal } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { speakMessage, stopSpeaking, subscribeTts } from "../lib/tts.ts";
import { ChatComposerBar } from "./ChatComposerBar.tsx";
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
    const extras = localMessages.filter((m) => !seen.has(m.id));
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
  }, [snapshot.messagesByThread, thread.id, localMessages, streamsByMsgId, activeStreams, botMap]);

  useEffect(() => {
    if (activeStreams.length > 0) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
    }
  }, [activeStreams]);

  const handleStopGeneration = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/threads/${encodeURIComponent(thread.id)}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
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

  const handleSend = async (text: string, capsule: FileContextCapsule | null, attachments?: ChatAttachment[]) => {
    const optimistic: Message = {
      id: `local-${Date.now()}`,
      threadId: thread.id,
      role: "user",
      senderUserId: snapshot.me.id,
      senderName: snapshot.me.name,
      kind: "text",
      text,
      contextCapsule: capsule,
      attachments,
      createdAt: Date.now(),
    };
    onAppendLocalMessage(optimistic);
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    });
    await api.sendMessage(thread.id, text, capsule, attachments);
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
    ? `${busyBots[0]?.name ?? "AI"} · ${busyBots[0]?.currentActivity ?? "正在实时输出…"}`
    : thread.projectName
      ? `项目规范已生效 · ${thread.projectName}`
      : targetBot
        ? `正在连接 · ${targetBot.ownerDeviceName}`
        : "本地端到端加密";

  return (
    <div className="tp-stack-screen">
      {/* Compact Single-Line Chat Header (height: 52px, pure #FFFFFF) */}
      <div className="tp-safe-top tp-hairline-b" style={{ background: "var(--m-canvas)" }}>
        <div
          style={{
            height: 52,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 12px 0 8px",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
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

            <div style={{ flexShrink: 0, display: "inline-flex" }}>
              {thread.kind === "bot_dm" ? (
                <BotAvatar bot={targetBot} size={28} showBusyDot />
              ) : thread.kind === "group" ? (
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

            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 15.5,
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
              <span
                className={isBotBusy ? "tp-dot tp-dot-busy" : "tp-dot tp-dot-online"}
                title={isBotBusy ? "执行中" : "在线"}
              />
              {thread.projectName && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 550,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {thread.projectName}
                </span>
              )}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              aria-label="附加文档上下文"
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
              }}
            >
              <Plus size={18} strokeWidth={1.85} />
            </button>

            <button
              type="button"
              aria-label="会话详情与规则"
              onClick={() => setInspectorOpen(true)}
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
      </div>

      {/* Pure #FFFFFF Airy Message Stream */}
      <div
        ref={scrollRef}
        className="tp-scroll-y"
        style={{ padding: "16px 16px 14px", display: "flex", flexDirection: "column", gap: 18 }}
      >
        {messages.map((msg) => (
          <ChatMessageItem
            key={msg.id}
            msg={msg}
            apiBase={api.baseUrl}
            botMap={botMap}
            fallbackBot={targetBot}
            skills={snapshot.skills}
            cardStatusOverrides={cardStatusOverrides}
            installedSkillOverrides={installedSkillOverrides}
            isSpeaking={speakingMessageId === msg.id}
            isStreaming={Boolean(streamsByMsgId[msg.id])}
            isPinned={pinnedMessageIds[msg.id]}
            onToggleSpeak={(m) => speakMessage(m.id, m.text)}
            onTogglePin={(id) => setPinnedMessageIds((p) => ({ ...p, [id]: !p[id] }))}
            onResolveCard={(id, dec) => void handleResolveCard(id, dec)}
            onInstallSkill={(id) => void handleInstallSkill(id)}
            onOpenCapsule={openCapsule}
          />
        ))}
      </div>

      {/* Floating Rounded Composer Card */}
      <ChatComposerBar
        threadTitle={thread.title}
        contextHint={contextHint}
        docs={snapshot.docs}
        mentionCandidates={mentionCandidates}
        isBotBusy={isBotBusy}
        stopping={stopping}
        pickerOpenExternal={composerPickerOpen}
        onPickerOpenChange={setComposerPickerOpen}
        onUploadAttachment={(file) => api.uploadAttachment(file)}
        onStop={() => void handleStopGeneration()}
        onSend={(text, cap, atts) => void handleSend(text, cap, atts)}
      />

      {inspectorOpen && (
        <ChatInspectorSheet
          thread={thread}
          snapshot={snapshot}
          api={api}
          diffStatusOverrides={diffStatusOverrides}
          onUpdateDiffLocal={onUpdateDiffLocal}
          onClose={() => setInspectorOpen(false)}
        />
      )}
    </div>
  );
}
