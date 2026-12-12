import { docSaves } from "./docSaves";
import { isTerminalState, type KernelEvent, type TurnRun } from "@3pace/kernel";
import type { AppBootstrapSnapshot, Bot, DocItem, Group, InboxItem, Message, MiniAppItem, Project, RoutineItem, ServerEvent } from "@3pace/shared";
import { DOC_EVENT_WINDOW_EVENT, DocSeqTracker, routeDocEvent } from "../lib/docEventSeq.ts";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { desktopApi, type LiteBootstrapSnapshot } from "../lib/api.ts";
import { applyTtsPrefs } from "../lib/tts.ts";
import { EMPTY_SNAPSHOT, type AppStateValue, type NavSection, type SelectedLocalFile, type ThemeMode } from "./appTypes.ts";

export type { AppStateValue, NavSection, SelectedLocalFile, ThemeMode } from "./appTypes.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";
const ACTIVE_THREAD_PAGE_LIMIT = 60;
const LEGACY_SSE_EVENT_NAMES = [
  "ready",
  "snapshot_updated",
  "message_created",
  "message_updated",
  "message",
  "stream_delta",
  "stream_done",
  "process_log",
  "mini_app_dom_cmd",
  "thread_read_receipt",
] as const;

function subscribeAppEvents(
  onEvent: (ev: ServerEvent) => void,
  onKernelEvent: (ev: KernelEvent, lastEventId?: string) => void,
  onStatus?: (connected: boolean) => void,
): () => void {
  if (typeof EventSource === "undefined") {
    return desktopApi.subscribeEvents(onEvent, onStatus);
  }
  const es = new EventSource(`${API_ORIGIN}/api/events`);
  es.onopen = () => onStatus?.(true);
  es.onerror = () => onStatus?.(false);
  const handleLegacyRaw = (raw: string) => {
    try {
      const parsed = JSON.parse(raw) as ServerEvent;
      if (parsed && typeof parsed === "object" && "type" in parsed) onEvent(parsed);
    } catch {
      // heartbeat
    }
  };
  es.onmessage = (e) => handleLegacyRaw(e.data);
  for (const evtName of LEGACY_SSE_EVENT_NAMES) {
    es.addEventListener(evtName, (e) => handleLegacyRaw((e as MessageEvent<string>).data));
  }
  es.addEventListener("kernel", (e) => {
    const msgEv = e as MessageEvent<string>;
    try {
      const parsed = JSON.parse(msgEv.data) as KernelEvent;
      if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
        onKernelEvent(parsed, msgEv.lastEventId || undefined);
      }
    } catch {
      // ignore malformed kernel frame
    }
  });
  return () => es.close();
}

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

function fireDesktopNotification(
  title: string,
  body: string,
  onClick?: () => void,
  threadId?: string,
  dedupeKey?: string,
): void {
  try {
    if (typeof window === "undefined") return;
    if (window.localStorage.getItem("3pace-notifications") === "false") return;
    const trimmedBody = body.slice(0, 140);
    const nativeShow = window.threePace?.showNotification;
    if (typeof nativeShow === "function") {
      void nativeShow({
        title,
        body: trimmedBody,
        ...(threadId ? { threadId } : {}),
        ...(dedupeKey ? { dedupeKey } : {}),
        silent: true,
      }).then((res: { ok?: boolean; deduplicated?: boolean } | undefined) => {
        if (!res?.deduplicated) playSoftChime();
      }).catch(() => {});
      return;
    }
    // Avoid duplicate notifications with host IDE/browser icon when viewing localhost in an external browser/webview
    if (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost") {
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

function mergeServerMessageWithPrev(prevMsg: Message, incomingMsg: Message, touchedAfterFetch: boolean): Message {
  const prevExt = prevMsg as Message & { streaming?: boolean };
  const incExt = incomingMsg as Message & { streaming?: boolean };
  let cur: Message & { streaming?: boolean } = touchedAfterFetch
    ? { ...incomingMsg, ...prevMsg }
    : { ...incomingMsg };

  if (prevExt.streaming === true && (prevExt.text ?? "").length > 0) {
    if ((touchedAfterFetch || incExt.streaming !== false) && prevExt.text.length > (cur.text ?? "").length) {
      cur = { ...cur, text: prevExt.text, streaming: true };
    }
  }

  if (prevMsg.liveTaskCard) {
    const prevTerminal = prevMsg.liveTaskCard.phase === "completed" || prevMsg.liveTaskCard.phase === "cancelled";
    const curTerminal = cur.liveTaskCard?.phase === "completed" || cur.liveTaskCard?.phase === "cancelled";
    if (
      !cur.liveTaskCard ||
      (prevTerminal && !curTerminal) ||
      (!curTerminal &&
        !prevTerminal &&
        (prevMsg.liveTaskCard.updatedAt ?? 0) > (cur.liveTaskCard.updatedAt ?? 0))
    ) {
      cur = { ...cur, liveTaskCard: prevMsg.liveTaskCard };
    }
  }
  return cur;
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
  const docsAiPanelOpenRef = useRef(docsAiPanelOpen);
  docsAiPanelOpenRef.current = docsAiPanelOpen;
  const docsAiThreadIdRef = useRef(docsAiThreadId);
  docsAiThreadIdRef.current = docsAiThreadId;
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
  const sseMutationSeqRef = useRef(0);
  const msgTouchSeqRef = useRef<Map<string, Map<string, number>>>(new Map());
  const threadTouchSeqRef = useRef<Map<string, number>>(new Map());
  const kernelCursorRef = useRef<string | null>(null);
  const kernelTurnsRef = useRef<Map<string, TurnRun>>(new Map());
  const kernelTurnTouchSeqRef = useRef<Map<string, number>>(new Map());
  const kernelDeltaOffsetsRef = useRef<Map<string, number>>(new Map());
  const threadPageInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const threadPagePendingRef = useRef<Set<string>>(new Set());
  const lastThreadPageFetchedAtRef = useRef<Map<string, number>>(new Map());
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshPendingRef = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const recordMsgTouch = useCallback((threadId: string, msgId: string): number => {
    const seq = ++sseMutationSeqRef.current;
    if (threadId) {
      threadTouchSeqRef.current.set(threadId, seq);
      if (msgId) {
        let perThread = msgTouchSeqRef.current.get(threadId);
        if (!perThread) {
          perThread = new Map();
          msgTouchSeqRef.current.set(threadId, perThread);
        }
        perThread.delete(msgId);
        perThread.set(msgId, seq);
        if (perThread.size > 500) {
          const oldestKey = perThread.keys().next().value;
          if (oldestKey) perThread.delete(oldestKey);
        }
      }
    }
    return seq;
  }, []);

  const getMsgTouchSeq = useCallback((threadId: string, msgId: string): number => {
    return msgTouchSeqRef.current.get(threadId)?.get(msgId) ?? 0;
  }, []);

  const mergeServerThreadMessages = useCallback(
    (
      prevList: Message[],
      incomingList: Message[],
      opts: { threadId: string; fetchStartSeq: number; hasMore: boolean; snapshotNow: number },
    ): Message[] => {
      const { threadId, fetchStartSeq, hasMore, snapshotNow } = opts;
      const prevById = new Map<string, Message>();
      for (const pm of prevList) {
        prevById.set(pm.id, pm);
      }

      const incomingIds = new Set<string>();
      const merged: Message[] = incomingList.map((nm) => {
        incomingIds.add(nm.id);
        const pm = prevById.get(nm.id);
        if (!pm) return nm;
        const touchedAfterFetch = getMsgTouchSeq(threadId, nm.id) > fetchStartSeq;
        return mergeServerMessageWithPrev(pm, nm, touchedAfterFetch);
      });

      let oldestIncomingCreatedAt: number | null = null;
      if (incomingList.length > 0) {
        let minTs = Infinity;
        for (const nm of incomingList) {
          const ts = nm.createdAt ?? Infinity;
          if (ts < minTs) minTs = ts;
        }
        if (Number.isFinite(minTs)) oldestIncomingCreatedAt = minTs;
      }

      const extraKept: Message[] = [];
      const extraKeptIds = new Set<string>();
      for (const pm of prevList) {
        if (incomingIds.has(pm.id)) continue;
        const pmExt = pm as Message & { streaming?: boolean };
        const touchedAfterFetch = getMsgTouchSeq(threadId, pm.id) > fetchStartSeq;
        const isActiveStream = pmExt.streaming === true && (pmExt.text ?? "").length > 0;
        let isRecentOrActiveWfCard = false;
        if (isWorkflowCardMessage(pm)) {
          const phase = pm.liveTaskCard?.phase;
          const isTerminal = phase === "completed" || phase === "cancelled";
          const lastTouch = pm.liveTaskCard?.updatedAt ?? pm.createdAt ?? 0;
          if (!isTerminal || snapshotNow - lastTouch < 15_000) {
            isRecentOrActiveWfCard = true;
          }
        }
        const isPendingOptimistic = pendingOptimisticMsgsRef.current.has(pm.id);
        const isOlderCachedPageMsg =
          hasMore && oldestIncomingCreatedAt !== null && (pm.createdAt ?? 0) <= oldestIncomingCreatedAt;

        if (
          touchedAfterFetch ||
          isActiveStream ||
          isRecentOrActiveWfCard ||
          isPendingOptimistic ||
          isOlderCachedPageMsg
        ) {
          extraKept.push(pm);
          extraKeptIds.add(pm.id);
        }
      }

      for (const [msgId, entry] of pendingOptimisticMsgsRef.current.entries()) {
        if (entry.threadId !== threadId) continue;
        if (incomingIds.has(msgId)) {
          pendingOptimisticMsgsRef.current.delete(msgId);
          continue;
        }
        if (!extraKeptIds.has(msgId)) {
          extraKept.push(entry.msg);
          extraKeptIds.add(msgId);
        }
      }

      if (extraKept.length > 0) {
        merged.push(...extraKept);
        merged.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
      }
      return merged;
    },
    [getMsgTouchSeq],
  );

  const loadThreadMessagesPage = useCallback(
    async (threadId: string, opts?: { force?: boolean }): Promise<void> => {
      if (!threadId) return;
      const inFlight = threadPageInFlightRef.current.get(threadId);
      if (inFlight) {
        if (opts?.force) {
          threadPagePendingRef.current.add(threadId);
        }
        await inFlight;
        return;
      }
      if (!opts?.force) {
        const lastFetchedAt = lastThreadPageFetchedAtRef.current.get(threadId) ?? 0;
        if (Date.now() - lastFetchedAt < 300) return;
      }
      const run = (async () => {
        try {
          const fetchStartSeq = sseMutationSeqRef.current;
          const page = await desktopApi.fetchThreadMessagesPage(threadId, { limit: ACTIVE_THREAD_PAGE_LIMIT });
          if (!page) return;
          lastThreadPageFetchedAtRef.current.set(threadId, Date.now());
          const snapshotNow = Date.now();
          setSnapshot((prev) => {
            const prevList = prev.messagesByThread[threadId] ?? [];
            const merged = mergeServerThreadMessages(prevList, page.messages, {
              threadId,
              fetchStartSeq,
              hasMore: page.hasMore,
              snapshotNow,
            });
            const latestMsg = merged[merged.length - 1];
            const latestPreview = latestMsg ? buildThreadPreviewFromMessage(latestMsg) : "";
            const nextThreads =
              latestMsg && latestPreview
                ? prev.threads.map((t) =>
                    t.id === threadId && (latestMsg.createdAt ?? 0) > (t.lastMessageAt ?? 0)
                      ? {
                          ...t,
                          lastMessagePreview: latestPreview,
                          lastMessageAt: latestMsg.createdAt ?? t.lastMessageAt,
                        }
                      : t,
                  )
                : prev.threads;
            return {
              ...prev,
              threads: nextThreads,
              messagesByThread: {
                ...prev.messagesByThread,
                [threadId]: merged,
              },
            };
          });
        } finally {
          threadPageInFlightRef.current.delete(threadId);
          if (threadPagePendingRef.current.has(threadId)) {
            threadPagePendingRef.current.delete(threadId);
            void loadThreadMessagesPage(threadId, { force: true });
          }
        }
      })();
      threadPageInFlightRef.current.set(threadId, run);
      await run;
    },
    [mergeServerThreadMessages],
  );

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
    const fetchStartSeq = sseMutationSeqRef.current;
    const liteData: LiteBootstrapSnapshot | null = await desktopApi.fetchLiteSnapshot();
    const isLite = Boolean(liteData && liteData.lite);
    const data: AppBootstrapSnapshot | null = liteData
      ? ({
          ...liteData,
          inbox: [...liteData.inbox] as InboxItem[],
          messagesByThread: {},
        } as unknown as AppBootstrapSnapshot)
      : await desktopApi.fetchBootstrap();

    if (data) {
      if (liteData?.kernel) {
        if (liteData.kernel.cursor) {
          kernelCursorRef.current = liteData.kernel.cursor;
        }
        const serverActiveIds = new Set<string>();
        for (const turn of liteData.kernel.activeTurns) {
          serverActiveIds.add(turn.id);
          const existing = kernelTurnsRef.current.get(turn.id);
          if (!existing || turn.revision >= existing.revision) {
            kernelTurnsRef.current.set(turn.id, turn);
          }
        }
        for (const [turnId, existing] of kernelTurnsRef.current.entries()) {
          if (serverActiveIds.has(turnId) || isTerminalState(existing.state)) continue;
          const touchedAt = kernelTurnTouchSeqRef.current.get(turnId) ?? 0;
          if (touchedAt <= fetchStartSeq) {
            kernelTurnsRef.current.delete(turnId);
            kernelDeltaOffsetsRef.current.delete(turnId);
          }
        }
      }

      const snapshotNow = Date.now();
      setSnapshot((prev) => {
        // 1. Merge messagesByThread safely:
        //    - Lite snapshots carry `messagesByThread: {}`, so preserve all cached thread histories.
        //    - Full fallback snapshots merge per-thread so SSE messages received while the refresh
        //      was in flight, active streams, workflow cards, and optimistic sends are never erased.
        let mergedMessagesByThread: Record<string, Message[]>;
        if (isLite) {
          mergedMessagesByThread = { ...prev.messagesByThread };
          for (const [msgId, entry] of pendingOptimisticMsgsRef.current.entries()) {
            const targetList = mergedMessagesByThread[entry.threadId] ?? [];
            if (!targetList.some((m) => m.id === msgId)) {
              mergedMessagesByThread[entry.threadId] = [...targetList, entry.msg].sort(
                (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
              );
            }
          }
        } else {
          mergedMessagesByThread = {};
          const allThreadIds = new Set<string>([
            ...Object.keys(prev.messagesByThread),
            ...Object.keys(data.messagesByThread),
          ]);
          for (const tid of allThreadIds) {
            const prevList = prev.messagesByThread[tid] ?? [];
            const incomingList = data.messagesByThread[tid] ?? [];
            const merged = mergeServerThreadMessages(prevList, incomingList, {
              threadId: tid,
              fetchStartSeq,
              hasMore: false,
              snapshotNow,
            });
            if (merged.length > 0 || Object.prototype.hasOwnProperty.call(data.messagesByThread, tid)) {
              mergedMessagesByThread[tid] = merged;
            }
          }
        }

        // 2. Preserve already-fetched heavy fields stripped by lite snapshot (`omitted` + inbox `body`).
        const preserveOmittedFields = <T extends { id: string }>(
          prevList: readonly T[] | undefined,
          nextList: readonly T[] | undefined,
          opts?: { requireMatchingUpdatedAt?: boolean },
        ): T[] | undefined => {
          if (!nextList || !prevList || prevList.length === 0) return nextList as T[] | undefined;
          const prevById = new Map<string, T>();
          for (const item of prevList) prevById.set(item.id, item);
          return nextList.map((item) => {
            const omitted = (item as { omitted?: readonly string[] }).omitted;
            if (!Array.isArray(omitted) || omitted.length === 0) return item;
            const prevItem = prevById.get(item.id);
            if (!prevItem) return item;
            const prevRec = prevItem as unknown as Record<string, unknown>;
            const nextRec: Record<string, unknown> = { ...(item as unknown as Record<string, unknown>) };
            if (opts?.requireMatchingUpdatedAt) {
              if (prevRec.updatedAt === undefined || prevRec.updatedAt !== nextRec.updatedAt) {
                return item;
              }
            }
            const remainingOmitted: string[] = [];
            for (const field of omitted) {
              const prevVal = prevRec[field];
              const hasCached =
                (typeof prevVal === "string" && prevVal.length > 0) ||
                (prevVal !== undefined && prevVal !== null && typeof prevVal !== "string");
              if (hasCached) {
                nextRec[field] = prevVal;
              } else {
                remainingOmitted.push(field);
              }
            }
            if (remainingOmitted.length > 0) {
              nextRec.omitted = remainingOmitted;
            } else {
              delete nextRec.omitted;
            }
            return nextRec as unknown as T;
          });
        };

        let mergedInbox = isLite ? preserveOmittedFields(prev.inbox, data.inbox) : data.inbox;
        if (isLite && mergedInbox && prev.inbox && prev.inbox.length > 0) {
          const prevBodies = new Map<string, string>();
          for (const item of prev.inbox) {
            if (item.body && item.body.trim()) {
              prevBodies.set(item.id, item.body);
            }
          }
          if (prevBodies.size > 0) {
            mergedInbox = mergedInbox.map((item) => {
              if (item.body && item.body.trim()) return item;
              const cachedBody = prevBodies.get(item.id);
              return cachedBody ? { ...item, body: cachedBody } : item;
            });
          }
        }
        const mergedMiniApps = isLite
          ? (preserveOmittedFields(prev.miniApps, data.miniApps, { requireMatchingUpdatedAt: true }) ?? data.miniApps)
          : data.miniApps;
        const mergedSkills = isLite
          ? (preserveOmittedFields(prev.skills, data.skills, { requireMatchingUpdatedAt: true }) ?? data.skills)
          : data.skills;

        // 3. Reconcile bot live status from kernel live snapshot and fresher SSE turn updates.
        // Bots have no `updatedAt`, so never retain omitted memory fields across lite refreshes.
        let mergedBots = data.bots;
        if (liteData?.kernel || kernelTurnsRef.current.size > 0) {
          const sseTerminalTurnIds = new Set<string>();
          const sseRunningByBot = new Map<string, string>();
          const sseEndedBots = new Set<string>();
          for (const [turnId, turn] of kernelTurnsRef.current.entries()) {
            const touchSeq = kernelTurnTouchSeqRef.current.get(turnId) ?? 0;
            if (turn.state === "running") {
              if (touchSeq > fetchStartSeq) sseRunningByBot.set(turn.botId, turn.threadId);
            } else if (isTerminalState(turn.state) && touchSeq > fetchStartSeq) {
              sseTerminalTurnIds.add(turnId);
              sseEndedBots.add(turn.botId);
            }
          }
          const liveTurnByBot = new Map<string, string>();
          for (const entry of liteData?.kernel.live.turns ?? []) {
            if (entry.phase === "running" && !sseTerminalTurnIds.has(entry.turnId)) {
              liveTurnByBot.set(entry.botId, entry.threadId);
            }
          }
          const busySet = new Set(
            (liteData?.kernel.live.busyBotIds ?? []).filter((botId) => !sseEndedBots.has(botId) || liveTurnByBot.has(botId)),
          );
          mergedBots = mergedBots.map((b) => {
            const sseThread = sseRunningByBot.get(b.id);
            if (sseThread) {
              return { ...b, busy: true, activeThreadId: sseThread };
            }
            if (sseEndedBots.has(b.id) && !liveTurnByBot.has(b.id)) {
              return { ...b, busy: false, turnPhase: "idle" as const, activeThreadId: null };
            }
            if (busySet.has(b.id) || liveTurnByBot.has(b.id)) {
              const liveThread = liveTurnByBot.get(b.id);
              return !b.busy || (liveThread && b.activeThreadId !== liveThread)
                ? { ...b, busy: true, activeThreadId: liveThread ?? b.activeThreadId }
                : b;
            }
            return b;
          });
        }

        // 4. Prevent stale refreshes from regressing thread previews updated by SSE while in flight.
        const prevThreadsById = new Map(prev.threads.map((t) => [t.id, t] as const));
        const mergedThreads = data.threads.map((nt) => {
          const pt = prevThreadsById.get(nt.id);
          if (!pt) return nt;
          const touchedAfterFetch = (threadTouchSeqRef.current.get(nt.id) ?? 0) > fetchStartSeq;
          if (touchedAfterFetch && (pt.lastMessageAt ?? 0) > (nt.lastMessageAt ?? 0)) {
            return {
              ...nt,
              lastMessageAt: pt.lastMessageAt,
              lastMessagePreview: pt.lastMessagePreview || nt.lastMessagePreview,
            };
          }
          return nt;
        });

        return {
          ...data,
          bots: mergedBots,
          miniApps: mergedMiniApps,
          skills: mergedSkills,
          threads: mergedThreads,
          ...(mergedInbox !== undefined ? { inbox: mergedInbox } : {}),
          messagesByThread: mergedMessagesByThread,
        };
      });

      const assistantThread = data.bots.find((b) => b.id === data.me.assistantBotId)?.dmThreadId;
      const resolvedActiveThreadId =
        activeThreadIdRef.current && data.threads.some((t) => t.id === activeThreadIdRef.current)
          ? activeThreadIdRef.current
          : assistantThread || data.threads[0]?.id || "";
      const resolvedDocsAiThreadId =
        docsAiThreadIdRef.current && data.threads.some((t) => t.id === docsAiThreadIdRef.current)
          ? docsAiThreadIdRef.current
          : docsAiThreadIdRef.current || data.groups[0]?.threadId || data.bots[0]?.dmThreadId || data.threads[0]?.id || "";
      setActiveThreadId((p) => (p && data.threads.some((t) => t.id === p) ? p : assistantThread || data.threads[0]?.id || ""));
      setDocsAiThreadId((p) => p || data.groups[0]?.threadId || data.bots[0]?.dmThreadId || data.threads[0]?.id || "");
      // Keep activeDocId null until the user explicitly opens a file so clicking 「文件」 lands on FilesHubShell.
      setActiveDocId((p) => (p && data.docs.some((d) => d.id === p) ? p : null));
      setServerConnected(true);

      if (isLite && resolvedActiveThreadId) {
        await loadThreadMessagesPage(resolvedActiveThreadId, { force: true });
      }
      if (isLite && docsAiPanelOpenRef.current && resolvedDocsAiThreadId && resolvedDocsAiThreadId !== resolvedActiveThreadId) {
        void loadThreadMessagesPage(resolvedDocsAiThreadId, { force: true });
      }
    }
    setLoading(false);
  }, [loadThreadMessagesPage, mergeServerThreadMessages]);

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
    const unsub = subscribeAppEvents(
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
          recordMsgTouch(ev.threadId, ev.messageId);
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
          recordMsgTouch(ev.threadId, ev.messageId);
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
              `msg:${ev.messageId}`,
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
            recordMsgTouch(evThreadId, incoming.id);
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
                  `action:${incoming.id}`,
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
                    `msg:${incoming.id}`,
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
                  `msg:${incoming.id}`,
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
      (kernelEv, lastEventId) => {
        if (lastEventId) {
          kernelCursorRef.current = lastEventId;
        }

        if (kernelEv.type === "resync") {
          void refreshSnapshot();
          return;
        }

        if (kernelEv.type === "turn.updated") {
          const turn = kernelEv.turn;
          const prevTurn = kernelTurnsRef.current.get(turn.id);
          if (prevTurn && prevTurn.revision > turn.revision) {
            return;
          }
          const touchSeq = ++sseMutationSeqRef.current;
          kernelTurnsRef.current.set(turn.id, turn);
          kernelTurnTouchSeqRef.current.set(turn.id, touchSeq);
          if (kernelTurnsRef.current.size > 300) {
            for (const [tid, rec] of kernelTurnsRef.current.entries()) {
              if (kernelTurnsRef.current.size <= 256) break;
              if (tid !== turn.id && isTerminalState(rec.state)) {
                kernelTurnsRef.current.delete(tid);
                kernelTurnTouchSeqRef.current.delete(tid);
              }
            }
          }

          const terminal = isTerminalState(turn.state);
          if (terminal) {
            kernelDeltaOffsetsRef.current.delete(turn.id);
          }

          let otherRunningForBot: TurnRun | null = null;
          let otherWaitingForBot: TurnRun | null = null;
          let otherQueuedForBot: TurnRun | null = null;
          for (const rec of kernelTurnsRef.current.values()) {
            if (rec.botId !== turn.botId || rec.id === turn.id) continue;
            if (rec.state === "running") {
              otherRunningForBot = rec;
              break;
            }
            if (rec.state === "waiting_approval" && !otherWaitingForBot) otherWaitingForBot = rec;
            if (rec.state === "queued" && !otherQueuedForBot) otherQueuedForBot = rec;
          }

          if (terminal && (turn.replyMessageId || turn.id)) {
            recordMsgTouch(turn.threadId, turn.replyMessageId || turn.id);
          }

          setSnapshot((prev) => {
            const nextBots = prev.bots.map((b) => {
              if (b.id !== turn.botId) return b;
              if (turn.state === "running") {
                return {
                  ...b,
                  busy: true,
                  activeThreadId: turn.threadId,
                  turnPhase: b.turnPhase && b.turnPhase !== "idle" ? b.turnPhase : ("thinking" as const),
                };
              }
              if (otherRunningForBot) {
                return { ...b, busy: true, activeThreadId: otherRunningForBot.threadId };
              }
              if (turn.state === "waiting_approval") {
                return {
                  ...b,
                  busy: false,
                  turnPhase: "waiting_approval" as const,
                  activeThreadId: turn.threadId,
                };
              }
              if (turn.state === "queued") {
                return {
                  ...b,
                  busy: false,
                  turnPhase: "queued" as const,
                  activeThreadId: turn.threadId,
                };
              }
              if (otherWaitingForBot) {
                return {
                  ...b,
                  busy: false,
                  turnPhase: "waiting_approval" as const,
                  activeThreadId: otherWaitingForBot.threadId,
                };
              }
              if (otherQueuedForBot) {
                return {
                  ...b,
                  busy: false,
                  turnPhase: "queued" as const,
                  activeThreadId: otherQueuedForBot.threadId,
                };
              }
              return { ...b, busy: false, turnPhase: "idle" as const, activeThreadId: null };
            });

            let nextMessagesByThread = prev.messagesByThread;
            const existingMsgs = prev.messagesByThread[turn.threadId];
            if (existingMsgs && existingMsgs.length > 0) {
              const replyId = turn.replyMessageId;
              const hasPlaceholder = existingMsgs.some((m) => m.id === turn.id);
              const hasReplyMsg = Boolean(replyId && existingMsgs.some((m) => m.id === replyId));
              let msgsChanged = false;
              let updatedMsgs = existingMsgs;

              if (replyId && replyId !== turn.id && hasPlaceholder) {
                msgsChanged = true;
                if (hasReplyMsg) {
                  updatedMsgs = updatedMsgs.filter((m) => m.id !== turn.id);
                } else {
                  updatedMsgs = updatedMsgs.map((m) =>
                    m.id === turn.id
                      ? ({ ...m, id: replyId, ...(terminal ? { streaming: false } : {}) } as Message & {
                          streaming?: boolean;
                        })
                      : m,
                  );
                }
              } else if (terminal) {
                const targetId = replyId || turn.id;
                updatedMsgs = updatedMsgs.map((m) => {
                  const mExt = m as Message & { streaming?: boolean };
                  if (m.id === targetId && mExt.streaming === true) {
                    msgsChanged = true;
                    return { ...m, streaming: false } as Message & { streaming?: boolean };
                  }
                  return m;
                });
              }

              if (msgsChanged) {
                nextMessagesByThread = { ...prev.messagesByThread, [turn.threadId]: updatedMsgs };
              }
            }

            return {
              ...prev,
              bots: nextBots,
              messagesByThread: nextMessagesByThread,
            };
          });

          if (terminal) {
            scheduleDebouncedRefresh();
          }
          return;
        }

        if (kernelEv.type === "turn.delta") {
          const turn = kernelTurnsRef.current.get(kernelEv.turnId);
          if (turn && isTerminalState(turn.state)) {
            return;
          }
          const text = kernelEv.text ?? "";
          if (!text) return;
          const knownLen = kernelDeltaOffsetsRef.current.get(kernelEv.turnId) ?? 0;
          const endOffset = kernelEv.offset + text.length;
          if (endOffset <= knownLen) {
            return;
          }
          const deltaSlice = kernelEv.offset < knownLen ? text.slice(knownLen - kernelEv.offset) : text;
          if (!deltaSlice) return;
          kernelDeltaOffsetsRef.current.set(kernelEv.turnId, endOffset);

          const targetMsgId = turn?.replyMessageId || kernelEv.turnId;
          recordMsgTouch(kernelEv.threadId, targetMsgId);
          setSnapshot((prev) => {
            const existing = prev.messagesByThread[kernelEv.threadId] ?? [];
            const botId = turn?.botId;
            const bot = botId ? prev.bots.find((b) => b.id === botId) : undefined;
            const idx = existing.findIndex((m) => m.id === targetMsgId);
            const nextMsgs =
              idx >= 0
                ? existing.map((m, i) =>
                    i === idx
                      ? ({
                          ...m,
                          text: mergeStreamDelta(m.text ?? "", deltaSlice),
                          streaming: true,
                        } as Message & { streaming?: boolean })
                      : m,
                  )
                : [
                    ...existing,
                    {
                      id: targetMsgId,
                      threadId: kernelEv.threadId,
                      role: "bot" as const,
                      ...(botId ? { senderBotId: botId } : {}),
                      senderName: bot?.name ?? "AI",
                      kind: "text" as const,
                      text: deltaSlice,
                      createdAt: kernelEv.at,
                      streaming: true,
                    } as Message & { streaming?: boolean },
                  ];
            const nextBots = botId
              ? prev.bots.map((b) =>
                  b.id === botId && (!b.busy || b.activeThreadId !== kernelEv.threadId)
                    ? { ...b, busy: true, activeThreadId: kernelEv.threadId }
                    : b,
                )
              : prev.bots;
            return {
              ...prev,
              bots: nextBots,
              messagesByThread: { ...prev.messagesByThread, [kernelEv.threadId]: nextMsgs },
            };
          });
          return;
        }

        if (kernelEv.type === "turn.queued") {
          const { botId, roomId } = kernelEv.notice;
          setSnapshot((prev) => ({
            ...prev,
            bots: prev.bots.map((b) =>
              b.id === botId && !b.busy
                ? { ...b, turnPhase: "queued" as const, activeThreadId: b.activeThreadId ?? roomId }
                : b,
            ),
          }));
          return;
        }

        if (kernelEv.type === "message.appended") {
          if (kernelEv.threadId === activeThreadIdRef.current) {
            const existing = snapshotRef.current.messagesByThread[kernelEv.threadId] ?? [];
            if (!existing.some((m) => m.id === kernelEv.messageId)) {
              void loadThreadMessagesPage(kernelEv.threadId, { force: true });
            }
          }
          return;
        }

        if (kernelEv.type === "deliverables.updated" || kernelEv.type === "workflow.node") {
          scheduleDebouncedRefresh();
        }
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
  }, [loadThreadMessagesPage, recordMsgTouch, refreshSnapshot, scheduleDebouncedRefresh]);

  useEffect(() => {
    if (!activeThreadId) return;
    void loadThreadMessagesPage(activeThreadId);
  }, [activeThreadId, loadThreadMessagesPage]);

  useEffect(() => {
    if (!docsAiPanelOpen || !docsAiThreadId) return;
    void loadThreadMessagesPage(docsAiThreadId);
  }, [docsAiPanelOpen, docsAiThreadId, loadThreadMessagesPage]);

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

  const openThread = useCallback(
    (threadId: string) => {
      setActiveSection("messages");
      setActiveThreadId(threadId);
      setSnapshot((prev) => ({
        ...prev,
        threads: prev.threads.map((t) => (t.id === threadId ? { ...t, unreadCount: 0, hidden: false } : t)),
      }));
      void desktopApi.patchThread(threadId, { unreadCount: 0, hidden: false, markRead: true });
      void loadThreadMessagesPage(threadId);
    },
    [loadThreadMessagesPage],
  );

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
    recordMsgTouch(threadId, clientMsgId);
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
    let previousBot: Bot | undefined = snapshot.bots.find((b) => b.id === botId);
    setSnapshot((prev) => {
      let nextBot: Bot | undefined;
      const nextBots = prev.bots.map((b) => {
        if (b.id !== botId) return b;
        previousBot = b;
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
          bots: prev.bots.map((b) => {
            if (b.id !== botId) return b;
            const next = { ...b, ...mergedBot };
            delete (next as { omitted?: unknown }).omitted;
            return next;
          }),
          threads: prev.threads.map((t) =>
            t.id === mergedBot.dmThreadId || (t.kind === "bot_dm" && t.targetId === botId)
              ? { ...t, title: mergedBot.name, subtitle: `${mergedBot.title} · ${mergedBot.model}` }
              : t,
          ),
        }));
      }
    } catch {
      if (previousBot) {
        const restored = previousBot;
        setSnapshot((prev) => ({
          ...prev,
          bots: prev.bots.map((b) => (b.id === botId ? restored : b)),
          threads: prev.threads.map((t) =>
            t.id === restored.dmThreadId || (t.kind === "bot_dm" && t.targetId === botId)
              ? { ...t, title: restored.name, subtitle: `${restored.title} · ${restored.model}` }
              : t,
          ),
        }));
      }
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
