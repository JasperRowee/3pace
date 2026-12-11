import { docSaves } from "./docSaves";
import type { AppBootstrapSnapshot, Bot, DocItem, Group, Message, MiniAppItem, Project, RoutineItem, ServerEvent } from "@3pace/shared";
import { DOC_EVENT_WINDOW_EVENT, DocSeqTracker, routeDocEvent } from "../lib/docEventSeq.ts";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { desktopApi } from "../lib/api.ts";
import { applyTtsPrefs } from "../lib/tts.ts";
import { EMPTY_SNAPSHOT, type AppStateValue, type NavSection, type SelectedLocalFile, type ThemeMode } from "./appTypes.ts";

export type { AppStateValue, NavSection, SelectedLocalFile, ThemeMode } from "./appTypes.ts";

function playSoftChime(): void {
  try {
    if (window.localStorage.getItem("3pace-sound") === "false") return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1174, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.035, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
    window.setTimeout(() => void ctx.close(), 300);
  } catch {
    // ignore audio restriction
  }
}

function fireDesktopNotification(title: string, body: string, onClick?: () => void, threadId?: string): void {
  try {
    if (typeof window === "undefined") return;
    if (window.localStorage.getItem("3pace-notifications") === "false") return;
    const trimmedBody = body.slice(0, 140);
    const nativeShow = window.threePace?.showNotification;
    if (typeof nativeShow === "function") {
      void nativeShow({ title, body: trimmedBody, ...(threadId ? { threadId } : {}), silent: true });
      playSoftChime();
      return;
    }
    if (!("Notification" in window)) return;
    const show = () => {
      const n = new Notification(title, { body: trimmedBody, silent: true });
      if (onClick) {
        n.onclick = () => {
          window.focus();
          onClick();
        };
      }
      playSoftChime();
    };
    if (Notification.permission === "granted") {
      show();
    } else if (Notification.permission === "default") {
      void Notification.requestPermission().then((p) => {
        if (p === "granted") show();
      });
    }
  } catch {
    // ignore
  }
}

function buildThreadPreviewFromMessage(msg: Message): string {
  const clean = (msg.text ?? "").replace(/\s+/g, " ").trim();
  if (clean) return clean.slice(0, 120);
  if (msg.attachments && msg.attachments.length > 0) {
    return `[文件] ${msg.attachments[0]!.name}`.slice(0, 120);
  }
  if (msg.actionCard?.actionSummary) {
    return msg.actionCard.actionSummary.slice(0, 120);
  }
  if (msg.liveTaskCard?.title) {
    return msg.liveTaskCard.title.slice(0, 120);
  }
  return "";
}

function mergeStreamDelta(existingText: string, delta: string): string {
  if (!delta) return existingText;
  if (!existingText) return delta;
  if (delta === existingText) return existingText;
  // Full cumulative replacement from server/reconnect
  if (delta.length > existingText.length && delta.startsWith(existingText)) {
    return delta;
  }
  // Stale earlier cumulative snapshot arrived after newer deltas
  if (existingText.length >= delta.length && existingText.startsWith(delta)) {
    return existingText;
  }
  // Exact tail replay for non-trivial chunks
  if (delta.length >= 6 && existingText.endsWith(delta)) {
    return existingText;
  }
  // Suffix-prefix overlap deduplication (e.g. overlapping SSE / message_updated boundary)
  if (delta.length >= 6) {
    const maxOverlap = Math.min(existingText.length, delta.length);
    for (let k = maxOverlap; k >= 6; k--) {
      if (existingText.endsWith(delta.slice(0, k))) {
        return existingText + delta.slice(k);
      }
    }
  }
  return existingText + delta;
}

function isWorkflowCardMessage(m: Message): boolean {
  return m.id.startsWith("msg_wfcard_") || m.kind === "task_card" || Boolean(m.liveTaskCard);
}

function upsertMessageInThread(existing: Message[], incoming: Message): Message[] {
  const idx = existing.findIndex((m) => m.id === incoming.id);
  if (idx < 0) return [...existing, incoming];
  return existing.map((m, i) => {
    if (i !== idx) return m;
    const merged = { ...m, ...incoming } as Message & { streaming?: boolean };
    const incomingStreaming = (incoming as Message & { streaming?: boolean }).streaming;
    if (incomingStreaming === true) {
      // Never let a stale shorter streaming snapshot truncate already-received deltas
      if (m.text && incoming.text && m.text.length > incoming.text.length && m.text.startsWith(incoming.text)) {
        merged.text = m.text;
      }
    } else {
      merged.streaming = incomingStreaming === false ? false : undefined;
    }
    // Never let a partial or out-of-order update strip or regress a workflow card's liveTaskCard.
    // However, terminal phases ("completed" / "cancelled") ALWAYS win over "running".
    if (m.liveTaskCard) {
      const prevTerminal = m.liveTaskCard.phase === "completed" || m.liveTaskCard.phase === "cancelled";
      const incTerminal =
        incoming.liveTaskCard?.phase === "completed" || incoming.liveTaskCard?.phase === "cancelled";
      if (!incoming.liveTaskCard) {
        merged.liveTaskCard = m.liveTaskCard;
      } else if (incTerminal && !prevTerminal) {
        merged.liveTaskCard = incoming.liveTaskCard;
      } else if (prevTerminal && !incTerminal) {
        merged.liveTaskCard = m.liveTaskCard;
      } else if ((m.liveTaskCard.updatedAt ?? 0) > (incoming.liveTaskCard.updatedAt ?? 0)) {
        merged.liveTaskCard = m.liveTaskCard;
      }
    }
    return merged;
  });
}

const AppStateContext = createContext<AppStateValue | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<AppBootstrapSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(true);
  const [serverConnected, setServerConnected] = useState(true);
  const [theme, setThemeState] = useState<ThemeMode>(() =>
    typeof window !== "undefined" && window.localStorage.getItem("3pace-theme") === "dark" ? "dark" : "light",
  );
  const [activeSection, setActiveSection] = useState<NavSection>("messages");
  const [activeThreadId, setActiveThreadId] = useState("");
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [activeLocalFile, setActiveLocalFile] = useState<SelectedLocalFile | null>(null);
  const [docsAiPanelOpen, setDocsAiPanelOpen] = useState(false);
  const [docsAiThreadId, setDocsAiThreadId] = useState("");
  const [docsSelectionLabel, setDocsSelectionLabel] = useState("A1:H8");
  const [capsuleDetached, setCapsuleDetached] = useState(false);
  const [openMiniAppIds, setOpenMiniAppIds] = useState<string[]>([]);
  const [activeMiniAppId, setActiveMiniAppId] = useState("");
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next);
    window.localStorage.setItem("3pace-theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
  }, []);

  const toggleTheme = useCallback(() => setTheme(theme === "light" ? "dark" : "light"), [theme, setTheme]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  // Preload persisted user settings on mount so appearance, notifications, sound, sendKey, and TTS take effect immediately
  useEffect(() => {
    let cancelled = false;
    void desktopApi.fetchSettings().then((res) => {
      if (cancelled || !res?.settings) return;
      const { appearance, voice } = res.settings;
      if (appearance) {
        if (typeof document !== "undefined") {
          if (appearance.fontSize) document.documentElement.dataset.fontSize = appearance.fontSize;
          if (appearance.density) document.documentElement.dataset.density = appearance.density;
          if (appearance.chatWidth) document.documentElement.dataset.chatWidth = appearance.chatWidth;
        }
        try {
          if (appearance.sendKey) window.localStorage.setItem("3pace-send-key", appearance.sendKey);
          if (typeof appearance.notifications === "boolean") {
            window.localStorage.setItem("3pace-notifications", String(appearance.notifications));
          }
          if (typeof appearance.sound === "boolean") {
            window.localStorage.setItem("3pace-sound", String(appearance.sound));
          }
        } catch {
          // ignore storage errors
        }
      }
      if (voice) {
        applyTtsPrefs({ rate: voice.ttsRate, voiceName: voice.ttsVoice });
        try {
          if (typeof voice.ttsEnabled === "boolean") {
            window.localStorage.setItem("3pace-tts-enabled", String(voice.ttsEnabled));
          }
          if (typeof voice.ttsAutoRead === "boolean") {
            window.localStorage.setItem("3pace-tts-autoread", String(voice.ttsAutoRead));
          }
        } catch {
          // ignore storage errors
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeSectionRef = useRef(activeSection);
  activeSectionRef.current = activeSection;
  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const notifiedMsgIdsRef = useRef<Set<string>>(new Set());
  const lastThreadNotifyAtRef = useRef<Map<string, number>>(new Map());
  const pendingOptimisticMsgsRef = useRef<
    Map<
      string,
      {
        threadId: string;
        msg: Message & { sendFailed?: boolean; sendError?: string };
        sentAt: number;
        opts?: Parameters<AppStateValue["sendMessage"]>[2];
      }
    >
  >(new Map());
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshPendingRef = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const THREAD_NOTIFY_THROTTLE_MS = 6_000;
  const SHORT_ACK_RE =
    /^(?:收到|好的|明白|了解|好嘞|没问题|开始|正在|已收到|已派发|已安排|已转交|马上|我来|先帮你|让我|got it|on it|sure|ok|okay|working on|starting|dispatching|routing)/i;

  const isViewingThreadNow = (threadId: string): boolean => {
    if (typeof document === "undefined") return false;
    if (document.hidden || !document.hasFocus()) return false;
    return activeSectionRef.current === "messages" && activeThreadIdRef.current === threadId;
  };

  const markNotifiedOnce = (msgId: string): boolean => {
    if (!msgId) return true;
    const set = notifiedMsgIdsRef.current;
    if (set.has(msgId)) return false;
    set.add(msgId);
    if (set.size > 200) {
      const first = set.values().next().value;
      if (first) set.delete(first);
    }
    return true;
  };

  const canNotifyThread = (threadId: string, opts?: { isApproval?: boolean }): boolean => {
    if (opts?.isApproval || !threadId) return true;
    const last = lastThreadNotifyAtRef.current.get(threadId) ?? 0;
    return Date.now() - last >= THREAD_NOTIFY_THROTTLE_MS;
  };

  const recordThreadNotified = (threadId: string): void => {
    if (!threadId) return;
    const map = lastThreadNotifyAtRef.current;
    map.set(threadId, Date.now());
    if (map.size > 200) {
      const first = map.keys().next().value;
      if (first) map.delete(first);
    }
  };

  const isRemoteFriendBot = (botId: string | undefined | null): boolean => {
    if (!botId) return false;
    const bot = snapshotRef.current.bots.find((b) => b.id === botId) as
      | (Bot & { isRemoteFriendBot?: boolean; isRemote?: boolean; ownerNodeId?: string | null })
      | undefined;
    if (!bot) return false;
    if (bot.isRemoteFriendBot || bot.isRemote) return true;
    const myNodeId = (snapshotRef.current.me as { irohNodeId?: string | null } | undefined)?.irohNodeId;
    if (bot.ownerNodeId && myNodeId && bot.ownerNodeId !== myNodeId) return true;
    return false;
  };

  const hasActiveTaskInThread = (threadId: string): boolean => {
    const snap = snapshotRef.current;
    if (
      snap.taskLines?.some((tl) => {
        if (tl.threadId !== threadId) return false;
        if (tl.status === "running") return true;
        const phase = String(tl.liveTaskCard?.phase ?? "");
        return (
          phase === "running" ||
          phase === "planning" ||
          phase === "dispatching" ||
          phase === "summarizing"
        );
      })
    ) {
      return true;
    }
    const msgs = snap.messagesByThread[threadId] ?? [];
    for (let i = msgs.length - 1; i >= Math.max(0, msgs.length - 8); i--) {
      const phase = String(msgs[i]?.liveTaskCard?.phase ?? "");
      if (
        phase === "running" ||
        phase === "planning" ||
        phase === "dispatching" ||
        phase === "summarizing"
      ) {
        return true;
      }
    }
    return false;
  };

  const isShortAckOrRoutingMessage = (
    threadId: string,
    text: string,
    msg?: Message | { deliveryKind?: string } | null,
  ): boolean => {
    const deliveryKind = (msg as (Message & { deliveryKind?: string }) | null | undefined)?.deliveryKind;
    if (deliveryKind === "ack") return true;
    if (deliveryKind) return false;
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return true;
    if (hasActiveTaskInThread(threadId) && clean.length <= 120) return true;
    if (clean.length <= 45 && SHORT_ACK_RE.test(clean)) return true;
    return false;
  };

  // Sync macOS Dock red badge count with live unread threads + unread inbox
  useEffect(() => {
    const threadUnread = snapshot.threads
      .filter((t) => !t.hidden)
      .reduce((acc, t) => acc + (t.unreadCount || 0), 0);
    const inboxUnread = (snapshot.inbox ?? []).filter((i) => !i.read).length;
    const total = threadUnread + inboxUnread;
    const bridge = (window as unknown as { threePace?: { setDockBadge?: (n: number) => void } }).threePace;
    bridge?.setDockBadge?.(total);
  }, [snapshot.threads, snapshot.inbox]);

  const executeSnapshotFetch = useCallback(async () => {
    const data = await desktopApi.fetchBootstrap();
    if (data) {
      setSnapshot((prev) => {
        // 1. Preserve in-flight streaming text and concurrent workflow cards (msg_wfcard_*)
        //    so mid-stream bootstrap refreshes from Bot B never wipe Bot A's live deltas or workflow card
        let mergedMessagesByThread: typeof data.messagesByThread | null = null;
        const snapshotNow = Date.now();
        for (const [tid, prevList] of Object.entries(prev.messagesByThread)) {
          if (!prevList || prevList.length === 0) continue;
          const streamingPrev = new Map<string, Message & { streaming?: boolean }>();
          const wfCardPrev = new Map<string, Message>();
          for (const pm of prevList) {
            const pmExt = pm as Message & { streaming?: boolean };
            if (pmExt.streaming === true && (pmExt.text ?? "").length > 0) {
              streamingPrev.set(pm.id, pmExt);
            }
            if (isWorkflowCardMessage(pm)) {
              wfCardPrev.set(pm.id, pm);
            }
          }
          if (streamingPrev.size === 0 && wfCardPrev.size === 0) continue;
          const nextList = data.messagesByThread[tid];
          if (!nextList) continue;
          let changed = false;
          const seenNextIds = new Set<string>();
          const patched = nextList.map((nm) => {
            seenNextIds.add(nm.id);
            let cur = nm;
            const pmStream = streamingPrev.get(nm.id);
            const curStreaming = (cur as Message & { streaming?: boolean }).streaming;
            if (pmStream && curStreaming !== false && pmStream.text.length > (cur.text ?? "").length) {
              changed = true;
              cur = { ...cur, text: pmStream.text, streaming: true } as Message & { streaming?: boolean };
            }
            const pmWf = wfCardPrev.get(nm.id);
            if (pmWf?.liveTaskCard) {
              const prevTerminal = pmWf.liveTaskCard.phase === "completed" || pmWf.liveTaskCard.phase === "cancelled";
              const curTerminal = cur.liveTaskCard?.phase === "completed" || cur.liveTaskCard?.phase === "cancelled";
              if (
                !cur.liveTaskCard ||
                (prevTerminal && !curTerminal) ||
                (!curTerminal &&
                  !prevTerminal &&
                  (pmWf.liveTaskCard.updatedAt ?? 0) > (cur.liveTaskCard.updatedAt ?? 0))
              ) {
                changed = true;
                cur = { ...cur, liveTaskCard: pmWf.liveTaskCard };
              }
            }
            return cur;
          });
          // Re-attach any active or recently created msg_wfcard_* missing from a stale concurrent bootstrap snapshot
          const missingWfCards: Message[] = [];
          for (const [wfId, pmWf] of wfCardPrev.entries()) {
            if (seenNextIds.has(wfId)) continue;
            const phase = pmWf.liveTaskCard?.phase;
            const isTerminal = phase === "completed" || phase === "cancelled";
            const lastTouch = pmWf.liveTaskCard?.updatedAt ?? pmWf.createdAt ?? 0;
            if (!isTerminal || snapshotNow - lastTouch < 15_000) {
              missingWfCards.push(pmWf);
            }
          }
          if (missingWfCards.length > 0) {
            changed = true;
            patched.push(...missingWfCards);
            patched.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
          }
          if (changed) {
            if (!mergedMessagesByThread) mergedMessagesByThread = { ...data.messagesByThread };
            mergedMessagesByThread[tid] = patched;
          }
        }

        // 2. Preserve local optimistic user messages (both H2H and H2A, in-flight or failed)
        //    until the server snapshot explicitly confirms the message ID is persisted.
        for (const [msgId, entry] of pendingOptimisticMsgsRef.current.entries()) {
          const targetList = (mergedMessagesByThread ?? data.messagesByThread)[entry.threadId] ?? [];
          const alreadyInServer = targetList.some((m) => m.id === msgId);
          if (alreadyInServer) {
            pendingOptimisticMsgsRef.current.delete(msgId);
            continue;
          }
          if (!mergedMessagesByThread) mergedMessagesByThread = { ...data.messagesByThread };
          const nextList = [...targetList, entry.msg].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
          mergedMessagesByThread[entry.threadId] = nextList;
        }

        return mergedMessagesByThread ? { ...data, messagesByThread: mergedMessagesByThread } : data;
      });
      const assistantThread = data.bots.find((b) => b.id === data.me.assistantBotId)?.dmThreadId;
      setActiveThreadId((p) => (p && data.threads.some((t) => t.id === p) ? p : assistantThread || data.threads[0]?.id || ""));
      setDocsAiThreadId((p) => p || data.groups[0]?.threadId || data.bots[0]?.dmThreadId || data.threads[0]?.id || "");
      // Keep activeDocId null until the user explicitly opens a file so clicking 「文件」 lands on FilesHubShell.
      setActiveDocId((p) => (p && data.docs.some((d) => d.id === p) ? p : null));
      setServerConnected(true);
    }
    setLoading(false);
  }, []);

  const refreshSnapshot = useCallback(async () => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    if (refreshInFlightRef.current) {
      refreshPendingRef.current = true;
      await refreshInFlightRef.current;
      return;
    }
    const run = (async () => {
      try {
        await executeSnapshotFetch();
      } finally {
        refreshInFlightRef.current = null;
        if (refreshPendingRef.current) {
          refreshPendingRef.current = false;
          if (!refreshTimerRef.current) {
            refreshTimerRef.current = setTimeout(() => {
              refreshTimerRef.current = null;
              void refreshSnapshot();
            }, 350);
          }
        }
      }
    })();
    refreshInFlightRef.current = run;
    await run;
  }, [executeSnapshotFetch]);

  const scheduleDebouncedRefresh = useCallback(() => {
    if (refreshInFlightRef.current) {
      refreshPendingRef.current = true;
      return;
    }
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      void refreshSnapshot();
    }, 350);
  }, [refreshSnapshot]);

  useEffect(() => {
    void refreshSnapshot();
    const docSeq = new DocSeqTracker();
    let sawDisconnect = false;
    const unsub = desktopApi.subscribeEvents(
      (ev) => {
        if (ev.type === "ready") return;

        // Track 0 incremental doc events: a docSeq gap means we missed events → full refresh.
        if (
          routeDocEvent(ev, docSeq, {
            refresh: () => scheduleDebouncedRefresh(),
            forward: (docEv) => window.dispatchEvent(new CustomEvent(DOC_EVENT_WINDOW_EVENT, { detail: docEv })),
          })
        ) {
          return;
        }

        if (ev.type === "updater_status") {
          window.dispatchEvent(new CustomEvent("3pace:updater-status", { detail: ev }));
          return;
        }

        if (ev.type === "engine_account_authenticated") {
          window.dispatchEvent(new CustomEvent("3pace:engine-account-authenticated", { detail: ev }));
          window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
          return;
        }

        if (ev.type === "stream_delta") {
          setSnapshot((prev) => {
            const existing = prev.messagesByThread[ev.threadId] ?? [];
            const bot = prev.bots.find((b) => b.id === ev.botId);
            const idx = existing.findIndex((m) => m.id === ev.messageId);
            const nextMsgs =
              idx >= 0
                ? existing.map((m, i) =>
                    i === idx
                      ? ({
                          ...m,
                          text: mergeStreamDelta(m.text ?? "", ev.delta ?? ""),
                          streaming: true,
                        } as Message & { streaming?: boolean })
                      : m,
                  )
                : [
                    ...existing,
                    {
                      id: ev.messageId,
                      threadId: ev.threadId,
                      role: "bot" as const,
                      senderBotId: ev.botId,
                      senderName: bot?.name ?? "AI",
                      kind: "text" as const,
                      text: ev.delta,
                      createdAt: ev.at,
                      streaming: true,
                    } as Message & { streaming?: boolean },
                  ];
            const nextBots = prev.bots.map((b) =>
              b.id === ev.botId && (!b.busy || b.activeThreadId !== ev.threadId)
                ? { ...b, busy: true, activeThreadId: ev.threadId }
                : b,
            );
            return {
              ...prev,
              bots: nextBots,
              messagesByThread: { ...prev.messagesByThread, [ev.threadId]: nextMsgs },
            };
          });
          return;
        }

        if (ev.type === "stream_done") {
          setSnapshot((prev) => {
            const existing = prev.messagesByThread[ev.threadId] ?? [];
            const bot = prev.bots.find((b) => b.id === ev.botId);
            const idx = existing.findIndex((m) => m.id === ev.messageId);
            const nextMsgs =
              idx >= 0
                ? existing.map((m, i) =>
                    i === idx
                      ? ({
                          ...m,
                          text: ev.text,
                          streaming: false,
                          ...(m.liveTaskCard && m.liveTaskCard.phase === "running" && ev.text.trim()
                            ? {
                                liveTaskCard: {
                                  ...m.liveTaskCard,
                                  phase: "completed" as const,
                                  updatedAt: ev.at ?? Date.now(),
                                },
                              }
                            : {}),
                        } as Message & { streaming?: boolean })
                      : m,
                  )
                : [
                    ...existing,
                    {
                      id: ev.messageId,
                      threadId: ev.threadId,
                      role: "bot" as const,
                      senderBotId: ev.botId,
                      senderName: bot?.name ?? "AI",
                      kind: "text" as const,
                      text: ev.text,
                      createdAt: ev.at,
                    },
                  ];
            const cleanDonePreview = ev.text.replace(/\s+/g, " ").trim().slice(0, 120);
            const isLatestDone = nextMsgs.length > 0 && nextMsgs[nextMsgs.length - 1]!.id === ev.messageId;
            const viewingNow = isViewingThreadNow(ev.threadId);
            const nextThreads =
              isLatestDone && cleanDonePreview
                ? prev.threads.map((t) =>
                    t.id === ev.threadId
                      ? {
                          ...t,
                          lastMessagePreview: cleanDonePreview,
                          lastMessageAt: Math.max(t.lastMessageAt ?? 0, ev.at ?? Date.now()),
                          unreadCount: viewingNow ? 0 : (t.unreadCount || 0) + 1,
                        }
                      : t,
                  )
                : prev.threads;
            const nextBots = prev.bots.map((b) =>
              b.id === ev.botId
                ? { ...b, busy: false, turnPhase: "idle" as const, activeThreadId: null }
                : b,
            );
            return {
              ...prev,
              bots: nextBots,
              threads: nextThreads,
              messagesByThread: { ...prev.messagesByThread, [ev.threadId]: nextMsgs },
            };
          });
          const viewingDoneNow = isViewingThreadNow(ev.threadId);
          const cleanDoneText = ev.text.replace(/\s+/g, " ").trim();
          const doneMsgMeta =
            (ev as { deliveryKind?: string }).deliveryKind
              ? (ev as { deliveryKind?: string })
              : (snapshotRef.current.messagesByThread[ev.threadId] ?? []).find((m) => m.id === ev.messageId);
          if (
            !viewingDoneNow &&
            cleanDoneText &&
            !isShortAckOrRoutingMessage(ev.threadId, cleanDoneText, doneMsgMeta) &&
            canNotifyThread(ev.threadId) &&
            markNotifiedOnce(`msg:${ev.messageId}`)
          ) {
            recordThreadNotified(ev.threadId);
            const th = snapshotRef.current.threads.find((t) => t.id === ev.threadId);
            const bot = snapshotRef.current.bots.find((b) => b.id === ev.botId);
            const senderName = bot?.name ?? "3pace AI";
            const title = th?.kind === "group" && th.title ? th.title : senderName;
            const body = th?.kind === "group" ? `${senderName}：${cleanDoneText}` : cleanDoneText;
            fireDesktopNotification(
              title,
              body,
              () => {
                setActiveSection("messages");
                setActiveThreadId(ev.threadId);
              },
              ev.threadId,
            );
          }
          scheduleDebouncedRefresh();
          return;
        }

        if (ev.type === "process_log") {
          let found = false;
          setSnapshot((prev) => {
            const nextProcesses = prev.processes.map((proc) => {
              if (proc.id !== ev.processId) return proc;
              found = true;
              const nextLogs = ev.line ? [...proc.logs, ev.line].slice(-200) : proc.logs;
              return { ...proc, logs: nextLogs, status: ev.status };
            });
            if (!found) return prev;
            return { ...prev, processes: nextProcesses };
          });
          if (!found) {
            scheduleDebouncedRefresh();
          }
          return;
        }

        if (ev.type === "thread_read_receipt") {
          setSnapshot((prev) => ({
            ...prev,
            threads: prev.threads.map((t) =>
              t.id === ev.threadId
                ? {
                    ...t,
                    readReceipts: {
                      ...(t.readReceipts ?? {}),
                      [ev.receipt.userId]: ev.receipt,
                    },
                  }
                : t,
            ),
          }));
          return;
        }

        const rawMsgEv = ev as
          | ServerEvent
          | { type: "message" | "message_updated"; threadId?: string; message?: Message; at?: number };
        if (
          rawMsgEv.type === "message_created" ||
          rawMsgEv.type === "message_updated" ||
          rawMsgEv.type === "message"
        ) {
          const incoming = rawMsgEv.message;
          const evThreadId = rawMsgEv.threadId || incoming?.threadId;
          if (incoming && evThreadId) {
            if (pendingOptimisticMsgsRef.current.has(incoming.id)) {
              pendingOptimisticMsgsRef.current.delete(incoming.id);
            }
            if (incoming.kind === "action_card" && incoming.actionCard?.status === "pending") {
              if (
                !isViewingThreadNow(evThreadId) &&
                !isRemoteFriendBot(incoming.actionCard.botId) &&
                markNotifiedOnce(`action:${incoming.id}`)
              ) {
                recordThreadNotified(evThreadId);
                fireDesktopNotification(
                  `待你确认 · ${incoming.actionCard.botName}`,
                  incoming.actionCard.actionSummary,
                  () => {
                    setActiveSection("messages");
                    setActiveThreadId(evThreadId);
                  },
                  evThreadId,
                );
              }
            } else if (incoming.kind === "task_card" || incoming.liveTaskCard) {
              const phase = String(incoming.liveTaskCard?.phase ?? "");
              const isApprovalPhase = phase === "awaiting_approval";
              const isTerminalNotifyPhase = phase === "failed" || phase === "completed";
              if (
                (isApprovalPhase || isTerminalNotifyPhase) &&
                !isViewingThreadNow(evThreadId) &&
                !(isApprovalPhase && isRemoteFriendBot(incoming.liveTaskCard?.leadBotId))
              ) {
                const dedupeKey = isApprovalPhase
                  ? `action:${incoming.id}:awaiting_approval`
                  : phase === "failed"
                    ? `msg:${incoming.id}:failed`
                    : `msg:${incoming.id}`;
                if (canNotifyThread(evThreadId, { isApproval: isApprovalPhase }) && markNotifiedOnce(dedupeKey)) {
                  recordThreadNotified(evThreadId);
                  const th = snapshotRef.current.threads.find((t) => t.id === evThreadId);
                  const leadBot = incoming.liveTaskCard?.leadBotId
                    ? snapshotRef.current.bots.find((b) => b.id === incoming.liveTaskCard?.leadBotId)
                    : undefined;
                  const senderName =
                    leadBot?.name?.trim() ||
                    incoming.senderName?.trim() ||
                    th?.title ||
                    "3pace";
                  const title =
                    isApprovalPhase
                      ? `待你审批 · ${senderName}`
                      : phase === "failed"
                        ? `任务执行失败 · ${senderName}`
                        : th?.kind === "group" && th.title
                          ? th.title
                          : senderName;
                  const cleanCompletedText = (incoming.text ?? "").replace(/\s+/g, " ").trim();
                  const body =
                    isApprovalPhase
                      ? `${senderName} 提交了执行计划，待你审批`
                      : phase === "failed"
                        ? incoming.liveTaskCard?.title || "任务执行失败"
                        : th?.kind === "group"
                          ? `${senderName}：${cleanCompletedText || incoming.liveTaskCard?.title || "任务已完成"}`
                          : cleanCompletedText || incoming.liveTaskCard?.title || "任务已完成";
                  fireDesktopNotification(
                    title,
                    body,
                    () => {
                      setActiveSection("messages");
                      setActiveThreadId(evThreadId);
                    },
                    evThreadId,
                  );
                }
              }
            } else if (
              incoming.role !== "user" &&
              incoming.role !== "system" &&
              incoming.senderUserId !== snapshotRef.current.me.id &&
              !(incoming as Message & { streaming?: boolean }).streaming &&
              !isViewingThreadNow(evThreadId)
            ) {
              const rawText = (incoming.text ?? "").replace(/\s+/g, " ").trim();
              const attText =
                incoming.attachments && incoming.attachments.length > 0
                  ? `[文件] ${incoming.attachments[0]!.name}`
                  : "";
              const preview = rawText || attText;
              const suppressAck = !attText && isShortAckOrRoutingMessage(evThreadId, rawText, incoming);
              if (preview && !suppressAck && canNotifyThread(evThreadId) && markNotifiedOnce(`msg:${incoming.id}`)) {
                recordThreadNotified(evThreadId);
                const th = snapshotRef.current.threads.find((t) => t.id === evThreadId);
                const senderName = incoming.senderName?.trim() || th?.title || "3pace";
                const title = th?.kind === "group" && th.title ? th.title : senderName;
                const body = th?.kind === "group" ? `${senderName}：${preview}` : preview;
                fireDesktopNotification(
                  title,
                  body,
                  () => {
                    setActiveSection("messages");
                    setActiveThreadId(evThreadId);
                  },
                  evThreadId,
                );
              }
            }
            setSnapshot((prev) => {
              const existing = prev.messagesByThread[evThreadId] ?? [];
              const prevMsg = existing.find((m) => m.id === incoming.id);
              const prevWasStreaming = Boolean((prevMsg as (Message & { streaming?: boolean }) | undefined)?.streaming);
              const incomingStreaming = Boolean((incoming as Message & { streaming?: boolean }).streaming);
              const prevPhase = String(prevMsg?.liveTaskCard?.phase ?? "");
              const incomingPhase = String(incoming.liveTaskCard?.phase ?? "");
              const justFinishedDraft =
                incoming.role !== "user" &&
                incoming.role !== "system" &&
                incoming.senderUserId !== prev.me.id &&
                ((prevWasStreaming && !incomingStreaming) ||
                  (prevPhase !== "completed" && incomingPhase === "completed") ||
                  (!prevMsg && !incomingStreaming));
              const shouldBumpUnread = justFinishedDraft && !isViewingThreadNow(evThreadId);
              const nextMsgs = upsertMessageInThread(existing, incoming);
              const preview = buildThreadPreviewFromMessage(incoming);
              const isLatest = nextMsgs.length > 0 && nextMsgs[nextMsgs.length - 1]!.id === incoming.id;
              const nextThreads =
                (isLatest && preview) || shouldBumpUnread
                  ? prev.threads.map((t) =>
                      t.id === evThreadId
                        ? {
                            ...t,
                            ...(isLatest && preview
                              ? {
                                  lastMessagePreview: preview,
                                  lastMessageAt: Math.max(t.lastMessageAt ?? 0, incoming.createdAt ?? Date.now()),
                                }
                              : {}),
                            ...(shouldBumpUnread ? { unreadCount: Math.max(1, (t.unreadCount || 0) + 1) } : {}),
                          }
                        : t,
                    )
                  : prev.threads;
              return {
                ...prev,
                threads: nextThreads,
                messagesByThread: { ...prev.messagesByThread, [evThreadId]: nextMsgs },
              };
            });
          }
          return;
        }

        scheduleDebouncedRefresh();
      },
      (connected) => {
        // Reconnect: the snapshot refresh covers whatever was missed, restart seq tracking.
        if (connected) {
          docSeq.reset();
          if (sawDisconnect) void refreshSnapshot();
          sawDisconnect = false;
        } else {
          sawDisconnect = true;
        }
        setServerConnected(connected);
      },
    );
    return () => {
      unsub();
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [refreshSnapshot, scheduleDebouncedRefresh]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openThread = useCallback((threadId: string) => {
    setActiveSection("messages");
    setActiveThreadId(threadId);
    setSnapshot((prev) => ({
      ...prev,
      threads: prev.threads.map((t) => (t.id === threadId ? { ...t, unreadCount: 0, hidden: false } : t)),
    }));
    void desktopApi.patchThread(threadId, { unreadCount: 0, hidden: false, markRead: true });
  }, []);

  // Automatically clear unread count when new messages arrive in the currently visible active thread
  const lastAutoReadRef = useRef<{ threadId: string; at: number } | null>(null);
  useEffect(() => {
    if (activeSection !== "messages" || !activeThreadId) return;
    const clearIfVisible = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const current = snapshot.threads.find((t) => t.id === activeThreadId);
      if (!current || (current.unreadCount ?? 0) <= 0) return;
      const now = Date.now();
      const prev = lastAutoReadRef.current;
      if (prev && prev.threadId === activeThreadId && now - prev.at < 400) return;
      lastAutoReadRef.current = { threadId: activeThreadId, at: now };
      setSnapshot((s) => ({
        ...s,
        threads: s.threads.map((t) => (t.id === activeThreadId ? { ...t, unreadCount: 0 } : t)),
      }));
      void desktopApi.patchThread(activeThreadId, { unreadCount: 0, markRead: true });
    };
    clearIfVisible();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", clearIfVisible);
      return () => document.removeEventListener("visibilitychange", clearIfVisible);
    }
    return undefined;
  }, [activeSection, activeThreadId, snapshot.threads]);

  const openDocInWorkspace = useCallback((docId: string, opts?: { summonThreadId?: string }) => {
    setActiveSection("docs");
    setActiveLocalFile(null);
    setActiveDocId(docId);
    setCapsuleDetached(false);
    if (opts?.summonThreadId) {
      setDocsAiThreadId(opts.summonThreadId);
      setDocsAiPanelOpen(true);
    }
  }, []);

  const closeDocInWorkspace = useCallback(() => {
    setActiveDocId(null);
    setActiveLocalFile(null);
  }, []);

  const openLocalFileInWorkspace = useCallback((sel: SelectedLocalFile) => {
    setActiveSection("docs");
    setActiveDocId(null);
    setActiveLocalFile(sel);
    setDocsSelectionLabel("L1-40");
    setCapsuleDetached(false);
  }, []);

  const openMiniApp = useCallback((appId: string) => {
    setActiveSection("apps");
    setOpenMiniAppIds((prev) => (prev.includes(appId) ? prev : [...prev, appId]));
    setActiveMiniAppId(appId);
  }, []);

  const closeMiniAppTab = useCallback((appId: string) => {
    setOpenMiniAppIds((prev) => {
      const next = prev.filter((id) => id !== appId);
      setActiveMiniAppId((curr) => (curr === appId ? next[0] ?? "" : curr));
      return next;
    });
  }, []);

  const sendMessage: AppStateValue["sendMessage"] = async (threadId, text, opts) => {
    const clientMsgId =
      opts?.clientMsgId && /^msg_[a-zA-Z0-9_-]{6,32}$/.test(opts.clientMsgId)
        ? opts.clientMsgId
        : `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const prevPending = pendingOptimisticMsgsRef.current.get(clientMsgId);
    const mergedOpts = prevPending?.opts ? { ...prevPending.opts, ...opts, clientMsgId } : opts;
    const skillPayload = mergedOpts?.skillShare
      ? {
          skillId: mergedOpts.skillShare.id,
          name: mergedOpts.skillShare.name,
          slug: mergedOpts.skillShare.slug,
          description: mergedOpts.skillShare.description,
          version: mergedOpts.skillShare.version,
          author: mergedOpts.skillShare.author,
        }
      : prevPending?.msg.skillShare ?? null;
    const sentAt = prevPending?.sentAt ?? Date.now();
    const optimistic: Message & { sendFailed?: boolean; sendError?: string } = {
      id: clientMsgId,
      threadId,
      role: "user",
      senderUserId: snapshot.me.id,
      senderName: snapshot.me.name,
      kind: skillPayload ? "skill_share" : "text",
      text,
      replyToId: mergedOpts?.replyToId ?? null,
      attachments: mergedOpts?.attachments,
      contextCapsule: mergedOpts?.contextCapsule ?? null,
      ...(mergedOpts?.contextCapsules?.length ? { contextCapsules: mergedOpts.contextCapsules } : {}),
      skillShare: skillPayload,
      createdAt: sentAt,
      sendFailed: false,
      sendError: undefined,
    };
    pendingOptimisticMsgsRef.current.set(clientMsgId, {
      threadId,
      msg: optimistic,
      sentAt,
      opts: mergedOpts,
    });
    const optimisticPreview = buildThreadPreviewFromMessage(optimistic);
    setSnapshot((prev) => {
      const existingList = prev.messagesByThread[threadId] ?? [];
      const existingIdx = existingList.findIndex((m) => m.id === clientMsgId);
      const nextList =
        existingIdx >= 0
          ? existingList.map((m, i) => (i === existingIdx ? optimistic : m))
          : [...existingList, optimistic];
      return {
        ...prev,
        threads: optimisticPreview
          ? prev.threads.map((t) =>
              t.id === threadId
                ? {
                    ...t,
                    lastMessagePreview: optimisticPreview,
                    lastMessageAt: Math.max(t.lastMessageAt ?? 0, sentAt),
                  }
                : t,
            )
          : prev.threads,
        messagesByThread: { ...prev.messagesByThread, [threadId]: nextList },
      };
    });
    try {
      const ok = await desktopApi.sendMessage({
        clientMsgId,
        threadId,
        text,
        replyToId: mergedOpts?.replyToId ?? null,
        attachments: mergedOpts?.attachments,
        contextCapsule: mergedOpts?.contextCapsule ?? null,
        ...(mergedOpts?.contextCapsules?.length ? { contextCapsules: mergedOpts.contextCapsules } : {}),
        kind: optimistic.kind === "skill_share" ? "skill_share" : "text",
        skillShare: skillPayload,
        workflowMode: mergedOpts?.workflowMode,
        workflowTopMode: mergedOpts?.workflowTopMode,
        targetBotId: mergedOpts?.targetBotId,
        recipientRouting: mergedOpts?.recipientRouting,
        discussion: mergedOpts?.discussion,
        permissionMode: mergedOpts?.permissionMode,
        rhythmId: mergedOpts?.rhythmId,
        loopEnabled: mergedOpts?.loopEnabled,
        loopMaxRounds: mergedOpts?.loopMaxRounds,
      });
      if (!ok) {
        throw new Error("发送消息失败");
      }
    } catch (err) {
      const sendError = err instanceof Error && err.message ? err.message : "发送消息失败";
      const failedOptimistic: Message & { sendFailed: boolean; sendError: string } = {
        ...optimistic,
        sendFailed: true,
        sendError,
      };
      pendingOptimisticMsgsRef.current.set(clientMsgId, {
        threadId,
        msg: failedOptimistic,
        sentAt,
        opts: mergedOpts,
      });
      setSnapshot((prev) => {
        const existingList = prev.messagesByThread[threadId] ?? [];
        const hasMsg = existingList.some((m) => m.id === clientMsgId);
        const nextList = hasMsg
          ? existingList.map((m) => (m.id === clientMsgId ? failedOptimistic : m))
          : [...existingList, failedOptimistic];
        return {
          ...prev,
          messagesByThread: {
            ...prev.messagesByThread,
            [threadId]: nextList,
          },
        };
      });
      throw err instanceof Error ? err : new Error(sendError);
    }
  };

  const updateThreadFlags: AppStateValue["updateThreadFlags"] = async (threadId, patch) => {
    setSnapshot((prev) => ({
      ...prev,
      threads: prev.threads.map((t) =>
        t.id === threadId
          ? { ...t, pinned: patch.pinned ?? t.pinned, hidden: patch.hidden ?? t.hidden, unreadCount: patch.markRead ? 0 : t.unreadCount }
          : t,
      ),
    }));
    await desktopApi.patchThread(threadId, { ...patch, unreadCount: patch.markRead ? 0 : undefined });
    await refreshSnapshot();
  };

  const togglePinMessage = async (threadId: string, messageId: string, pinned: boolean) => {
    setSnapshot((prev) => ({
      ...prev,
      messagesByThread: {
        ...prev.messagesByThread,
        [threadId]: (prev.messagesByThread[threadId] ?? []).map((m) => (m.id === messageId ? { ...m, pinned } : m)),
      },
    }));
    await desktopApi.patchMessage(threadId, messageId, { pinned });
    await refreshSnapshot();
  };

  const resolveActionCard: AppStateValue["resolveActionCard"] = async (cardId, decision) => {
    setSnapshot((prev) => ({
      ...prev,
      needsYou: prev.needsYou.filter((n) => n.actionCardId !== cardId),
      messagesByThread: Object.fromEntries(
        Object.entries(prev.messagesByThread).map(([tid, msgs]) => [
          tid,
          msgs.map((m) => (m.actionCard?.id === cardId ? { ...m, actionCard: { ...m.actionCard, status: decision } } : m)),
        ]),
      ),
    }));
    await desktopApi.resolveActionCard(cardId, decision);
    await refreshSnapshot();
  };

  const resolveLocalReview = async (reviewId: string, rejectHunkIds: string[], expectedSha256?: string) => {
    const res = await desktopApi.resolveLocalReview(reviewId, rejectHunkIds, expectedSha256);
    await refreshSnapshot();
    return res;
  };

  const resolveReview = async (reviewId: string, decision: "accepted" | "reverted") => {
    setSnapshot((prev) => ({ ...prev, reviewDiffs: prev.reviewDiffs.map((r) => (r.id === reviewId ? { ...r, status: decision } : r)) }));
    await desktopApi.resolveReview(reviewId, decision);
    await refreshSnapshot();
  };

  const updateGroup = async (groupId: string, patch: Partial<Group>) => {
    setSnapshot((prev) => ({ ...prev, groups: prev.groups.map((g) => (g.id === groupId ? { ...g, ...patch } : g)) }));
    await desktopApi.patchGroup(groupId, patch);
    await refreshSnapshot();
  };

  const updateProject = async (projectId: string, patch: Partial<Project>) => {
    setSnapshot((prev) => ({ ...prev, projects: prev.projects.map((p) => (p.id === projectId ? { ...p, ...patch } : p)) }));
    await desktopApi.patchProject(projectId, patch);
    await refreshSnapshot();
  };

  const updateBot = async (botId: string, patch: Partial<Bot>) => {
    setSnapshot((prev) => {
      let nextBot: Bot | undefined;
      const nextBots = prev.bots.map((b) => {
        if (b.id !== botId) return b;
        nextBot = { ...b, ...patch };
        return nextBot;
      });
      if (!nextBot) return prev;
      const shouldUpdateThread =
        patch.name !== undefined || patch.title !== undefined || patch.model !== undefined;
      const targetDmThreadId = nextBot.dmThreadId;
      const nextTitle = nextBot.name;
      const nextSubtitle = `${nextBot.title} · ${nextBot.model}`;
      const nextThreads = shouldUpdateThread
        ? prev.threads.map((t) =>
            t.id === targetDmThreadId || (t.kind === "bot_dm" && t.targetId === botId)
              ? { ...t, title: nextTitle, subtitle: nextSubtitle }
              : t,
          )
        : prev.threads;
      return { ...prev, bots: nextBots, threads: nextThreads };
    });
    try {
      const res = await desktopApi.patchBot(botId, patch);
      if (!res.ok) {
        throw new Error(res.error || "更新机器人失败");
      }
      if (res.bot) {
        const mergedBot = res.bot;
        setSnapshot((prev) => ({
          ...prev,
          bots: prev.bots.map((b) => (b.id === botId ? { ...b, ...mergedBot } : b)),
          threads: prev.threads.map((t) =>
            t.id === mergedBot.dmThreadId || (t.kind === "bot_dm" && t.targetId === botId)
              ? { ...t, title: mergedBot.name, subtitle: `${mergedBot.title} · ${mergedBot.model}` }
              : t,
          ),
        }));
      }
    } catch {
      await refreshSnapshot();
    }
  };

  const updateDocOptimistic = useCallback(async (docId: string, patch: Partial<DocItem>) => {
    setSnapshot((prev) => ({ ...prev, docs: prev.docs.map((d) => (d.id === docId ? { ...d, ...patch, updatedAt: Date.now() } : d)) }));
    if (patch.content !== undefined || patch.slides || patch.boardNodes || patch.sheets) {
      await docSaves.write(docId, patch, desktopApi.patchDoc);
    } else {
      await desktopApi.patchDoc(docId, patch);
    }
  }, []);

  const createNewDoc = async (kind: DocItem["kind"], title: string, projectId?: string | null) => {
    const { getDefaultDocCreatePayload } = await import("../views/docs/docTemplates.ts");
    const payload = getDefaultDocCreatePayload(kind, title, projectId ?? null);
    const created = await desktopApi.createDoc(payload);
    await refreshSnapshot();
    if (created?.id) {
      setActiveLocalFile(null);
      setActiveDocId(created.id);
    }
  };

  const updateMiniApp = async (appId: string, patch: Partial<MiniAppItem>) => {
    setSnapshot((prev) => ({ ...prev, miniApps: prev.miniApps.map((m) => (m.id === appId ? { ...m, ...patch } : m)) }));
    await desktopApi.patchMiniApp(appId, patch);
    await refreshSnapshot();
  };

  const updateRoutine = async (routineId: string, patch: Partial<RoutineItem>) => {
    setSnapshot((prev) => ({ ...prev, routines: prev.routines.map((r) => (r.id === routineId ? { ...r, ...patch } : r)) }));
    await desktopApi.patchRoutine(routineId, patch);
    await refreshSnapshot();
  };

  return (
    <AppStateContext.Provider
      value={{
        snapshot, loading, serverConnected, theme, setTheme, toggleTheme, activeSection, setActiveSection,
        activeThreadId, setActiveThreadId, activeDocId, activeLocalFile, docsAiPanelOpen, setDocsAiPanelOpen,
        docsAiThreadId, setDocsAiThreadId, docsSelectionLabel, setDocsSelectionLabel, capsuleDetached, setCapsuleDetached,
        openMiniAppIds, activeMiniAppId, mobilePreviewOpen, setMobilePreviewOpen, settingsOpen, setSettingsOpen, sidebarCollapsed, setSidebarCollapsed,
        commandPaletteOpen, setCommandPaletteOpen, refreshSnapshot, openThread, openDocInWorkspace, closeDocInWorkspace,
        openLocalFileInWorkspace, openMiniApp, closeMiniAppTab, sendMessage, updateThreadFlags, togglePinMessage,
        resolveActionCard, resolveReview, resolveLocalReview, updateGroup, updateProject, updateBot, updateDocOptimistic, createNewDoc,
        updateMiniApp, updateRoutine,
      }}
    >
      {children}
    </AppStateContext.Provider>
  );
}

export function useAppState(): AppStateValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error("useAppState must be used inside AppStateProvider");
  return ctx;
}
