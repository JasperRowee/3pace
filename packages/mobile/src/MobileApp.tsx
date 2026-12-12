import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDocContentCache } from "./lib/docContentCache.ts";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  BotCallPolicy,
  ChatAttachment,
  EngineAccountStatus,
  Friend,
  Message,
  MiniAppDuoRailItem,
  ProjectContentPolicy,
  ReviewDiffItem,
  SheetTab,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Clock, Loader2, MessageCircle } from "lucide-react";
import { createMobileApi, getNativeConfig, type ThreePaceNativeConfig } from "./api.ts";
import { MobileI18nProvider } from "./lib/i18n.tsx";
import {
  clearPendingOfflineShares,
  listPendingOfflineShares,
  removePendingOfflineShare,
  type PendingOfflineShare,
} from "./lib/offlineShareOutbox.ts";
import { MobileTabBar, type MobileTabId } from "./MobileTabBar.tsx";
import { ChatDetailScreen } from "./screens/ChatDetailScreen.tsx";
import { DocAndCodeViewer } from "./screens/DocAndCodeViewer.tsx";
import { MiniAppViewerScreen } from "./screens/MiniAppViewerScreen.tsx";
import {
  base64ToFile,
  buildComposedShareText,
  MobileIncomingShareSheet,
  type IncomingShareFile,
  type IncomingSharePayload,
} from "./screens/MobileIncomingShareSheet.tsx";
import { SheetMobileViewer } from "./screens/SheetMobileViewer.tsx";
import { ChatsTab } from "./tabs/ChatsTab.tsx";
import { ContactsTab } from "./tabs/ContactsTab.tsx";
import { InboxSheet } from "./tabs/InboxSheet.tsx";
import { MeTab } from "./tabs/MeTab.tsx";
import { PlansTab } from "./tabs/PlansTab.tsx";
import { WorkspaceTab } from "./tabs/WorkspaceTab.tsx";
import { useDuoLayout } from "./useDuoLayout.ts";
import { useStandaloneBridge } from "./useStandaloneBridge.ts";

export interface MobileAppProps {
  snapshot?: AppBootstrapSnapshot;
  apiBase?: string;
  onRefresh?: () => Promise<void>;
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
  embeddedPreview?: boolean;
}

type StackScreenState =
  | { kind: "thread"; threadId: string }
  | { kind: "doc"; docId: string }
  | { kind: "local_file"; filePath: string; title: string; folderId?: string }
  | { kind: "mini_app"; appId: string }
  | {
      kind: "contacts";
      section?: "friends" | "bots" | "groups" | "projects";
      projectId?: string | null;
      nonce?: number;
    };

const CACHED_ENGINES_STORAGE_KEY = "3pace-mobile-cached-engines-v1";

function loadCachedEngines(): EngineAccountStatus[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CACHED_ENGINES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as EngineAccountStatus[]) : [];
  } catch {
    return [];
  }
}

function saveCachedEngines(list: EngineAccountStatus[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CACHED_ENGINES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
}

function sanitizeMessagesByThread(raw?: Record<string, Message[]>): Record<string, Message[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, Message[]> = {};
  for (const [threadId, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) {
      out[threadId] = [];
      continue;
    }
    out[threadId] = list
      .filter((m): m is Message => Boolean(m && typeof m === "object"))
      .map((m) =>
        typeof m.text === "string" && typeof m.senderName === "string"
          ? m
          : {
              ...m,
              text: typeof m.text === "string" ? m.text : "",
              senderName: typeof m.senderName === "string" ? m.senderName : "",
            },
      );
  }
  return out;
}

export function MobileApp({
  snapshot: propSnapshot,
  apiBase = "http://127.0.0.1:19300",
  onRefresh: propOnRefresh,
  theme: propTheme,
  onToggleTheme: propOnToggleTheme,
  embeddedPreview = false,
}: MobileAppProps) {
  const { snapshot: rawSnapshot, theme, isOffline, connectionState, effectiveApiBase, onToggleTheme, onRefresh } = useStandaloneBridge({
    snapshot: propSnapshot,
    apiBase,
    onRefresh: propOnRefresh,
    theme: propTheme,
    onToggleTheme: propOnToggleTheme,
    embeddedPreview,
  });

  const snapshot = useMemo<AppBootstrapSnapshot>(
    () => ({
      ...rawSnapshot,
      messagesByThread: sanitizeMessagesByThread(rawSnapshot.messagesByThread),
    }),
    [rawSnapshot],
  );

  const { isDuoWide, isSplitWide, railEdge } = useDuoLayout({ embeddedPreview });

  const [isDevCockpit, setIsDevCockpit] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    if (getNativeConfig()?.devCockpit) return true;
    try {
      return new URLSearchParams(window.location.search).get("devCockpit") === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onNativeConfig = (e: Event) => {
      const detail = (e as CustomEvent<ThreePaceNativeConfig | undefined>).detail;
      if (detail?.devCockpit || getNativeConfig()?.devCockpit) {
        setIsDevCockpit(true);
      }
    };
    window.addEventListener("3pace:native-config", onNativeConfig);
    return () => window.removeEventListener("3pace:native-config", onNativeConfig);
  }, []);

  const devCockpitThread = useMemo(() => {
    if (!isDevCockpit) return null;
    const threads = snapshot.threads ?? [];
    return (
      threads.find((t) => t.id === "thr_grp_dev_cockpit") ??
      threads.find((t) => t.kind === "group") ??
      threads[0] ??
      null
    );
  }, [isDevCockpit, snapshot.threads]);

  const openNativeHostSetup = useCallback(() => {
    if (typeof window === "undefined") return;
    const wk = (window as unknown as {
      webkit?: { messageHandlers?: { threePace?: { postMessage?: (payload: unknown) => void } } };
    }).webkit;
    wk?.messageHandlers?.threePace?.postMessage?.({ action: "openHostSetup" });
  }, []);

  const [activeTab, setActiveTab] = useState<MobileTabId>("chats");
  const [stack, setStack] = useState<StackScreenState[]>([]);
  const [selectedSplitThreadId, setSelectedSplitThreadId] = useState<string | null>(null);

  const [hiddenOverrides, setHiddenOverrides] = useState<Record<string, boolean>>({});
  const [pinnedOverrides, setPinnedOverrides] = useState<Record<string, boolean>>({});
  const [mutedOverrides, setMutedOverrides] = useState<Record<string, boolean>>({});
  const [localMessagesByThread, setLocalMessagesByThread] = useState<Record<string, Message[]>>({});
  const [cardStatusOverrides, setCardStatusOverrides] = useState<Record<string, ActionCardPayload["status"]>>({});
  const [installedSkillOverrides, setInstalledSkillOverrides] = useState<Record<string, boolean>>({});
  const [diffStatusOverrides, setDiffStatusOverrides] = useState<Record<string, ReviewDiffItem["status"]>>({});
  const [projectPolicyOverrides, setProjectPolicyOverrides] = useState<Record<string, ProjectContentPolicy>>({});
  const [projectMdOverrides, setProjectMdOverrides] = useState<Record<string, string>>({});
  const [botPolicyOverrides, setBotPolicyOverrides] = useState<Record<string, BotCallPolicy>>({});
  const [localFriends, setLocalFriends] = useState<Friend[]>([]);
  const [sheetOverrides, setSheetOverrides] = useState<Record<string, SheetTab[]>>({});
  const docBodies = useDocContentCache();
  const [routineEnabledOverrides, setRoutineEnabledOverrides] = useState<Record<string, boolean>>({});
  const [routineLastRunOverrides, setRoutineLastRunOverrides] = useState<Record<string, number>>({});
  const [miniAppSignedInOverrides, setMiniAppSignedInOverrides] = useState<Record<string, boolean>>({});
  const [miniAppDuoRail, setMiniAppDuoRail] = useState<{
    items: MiniAppDuoRailItem[];
    activeId: string | null;
  } | null>(null);
  const [duoRailSelectEvent, setDuoRailSelectEvent] = useState<{
    seq: number;
    itemId: string;
  } | null>(null);
  const [engines, setEngines] = useState<EngineAccountStatus[]>(loadCachedEngines);
  const [enginesLoading, setEnginesLoading] = useState(false);
  const [incomingShare, setIncomingShare] = useState<IncomingSharePayload | null>(null);
  const [pendingComposerShare, setPendingComposerShare] = useState<{
    threadId: string;
    text: string;
    attachments: ChatAttachment[];
    seq: number;
  } | null>(null);
  const composerShareSeqRef = useRef(0);
  const [pendingOfflineShares, setPendingOfflineShares] = useState<PendingOfflineShare[]>([]);
  const [flushingOfflineShares, setFlushingOfflineShares] = useState(false);
  const [offlineShareToast, setOfflineShareToast] = useState<string | null>(null);
  const flushOfflineInFlightRef = useRef(false);
  const offlineToastTimerRef = useRef<number | null>(null);

  const mountedFoldersRef = useRef(snapshot.mountedFolders);
  mountedFoldersRef.current = snapshot.mountedFolders;

  const api = useMemo(
    () => createMobileApi(effectiveApiBase, onRefresh, () => mountedFoldersRef.current),
    [effectiveApiBase, onRefresh],
  );

  const enginesInFlightRef = useRef(false);
  const refreshEngines = useCallback(async () => {
    if (enginesInFlightRef.current) return;
    enginesInFlightRef.current = true;
    setEnginesLoading(true);
    try {
      const list = await api.fetchEngines();
      if (list.length > 0) {
        setEngines(list);
        saveCachedEngines(list);
      }
    } catch {
      // Preserve last known cached engines on transient error
    } finally {
      enginesInFlightRef.current = false;
      setEnginesLoading(false);
    }
  }, [api]);

  const prevConnectionStateRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevConnectionStateRef.current;
    prevConnectionStateRef.current = connectionState;
    // Fetch once on mount, or when transitioning back to connected
    if (prev === null || (prev !== "connected" && connectionState === "connected")) {
      void refreshEngines();
    }
  }, [connectionState, refreshEngines]);

  const showOfflineShareToast = useCallback((message: string) => {
    setOfflineShareToast(message);
    if (typeof window !== "undefined") {
      if (offlineToastTimerRef.current !== null) {
        window.clearTimeout(offlineToastTimerRef.current);
      }
      offlineToastTimerRef.current = window.setTimeout(() => {
        offlineToastTimerRef.current = null;
        setOfflineShareToast(null);
      }, 2800);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined" && offlineToastTimerRef.current !== null) {
        window.clearTimeout(offlineToastTimerRef.current);
      }
    };
  }, []);

  // Hydrate pending offline shares from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    void listPendingOfflineShares().then((rows) => {
      if (!cancelled) {
        setPendingOfflineShares(rows);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const flushPendingOfflineShares = useCallback(
    async (manual = false) => {
      if (flushOfflineInFlightRef.current) return;
      flushOfflineInFlightRef.current = true;
      setFlushingOfflineShares(true);
      let sentCount = 0;
      let hadFailure = false;
      try {
        const queued = await listPendingOfflineShares();
        if (queued.length === 0) {
          setPendingOfflineShares([]);
          return;
        }
        const remaining: PendingOfflineShare[] = [];
        for (let i = 0; i < queued.length; i += 1) {
          const item = queued[i];
          if (!item) continue;
          try {
            const uploadedAttachments: ChatAttachment[] = [];
            let uploadFailed = false;
            for (const incomingFile of item.payload.files ?? []) {
              const file = base64ToFile(incomingFile);
              const uploaded = await api.uploadAttachment(file);
              if (!uploaded) {
                uploadFailed = true;
                break;
              }
              uploadedAttachments.push(uploaded);
            }
            if (uploadFailed) {
              hadFailure = true;
              remaining.push(...queued.slice(i));
              break;
            }
            const composedText = buildComposedShareText(item.payload, item.note);
            const ok = await api.sendMessage(
              item.threadId,
              composedText,
              null,
              uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
            );
            if (!ok) {
              hadFailure = true;
              remaining.push(...queued.slice(i));
              break;
            }
            await removePendingOfflineShare(item.id);
            sentCount += 1;
          } catch {
            hadFailure = true;
            remaining.push(...queued.slice(i));
            break;
          }
        }
        setPendingOfflineShares(remaining);
        if (sentCount > 0) {
          showOfflineShareToast(`已自动发送 ${sentCount} 项离线转发`);
          void onRefresh();
        } else if (manual && hadFailure) {
          showOfflineShareToast("暂未连上电脑，上线后将自动发送");
        }
      } finally {
        flushOfflineInFlightRef.current = false;
        setFlushingOfflineShares(false);
      }
    },
    [api, onRefresh, showOfflineShareToast],
  );

  // Auto-flush queued offline shares the instant host Mac becomes reachable
  const isHostOnline = !isOffline && connectionState === "connected";
  useEffect(() => {
    if (isHostOnline && pendingOfflineShares.length > 0) {
      void flushPendingOfflineShares(false);
    }
  }, [isHostOnline, pendingOfflineShares.length, flushPendingOfflineShares]);

  // Periodic reachability / flush check while offline shares are queued
  useEffect(() => {
    if (typeof window === "undefined" || pendingOfflineShares.length === 0) return;
    const timer = window.setInterval(() => {
      if (isHostOnline) {
        void flushPendingOfflineShares(false);
      } else {
        void onRefresh();
      }
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [pendingOfflineShares.length, isHostOnline, flushPendingOfflineShares, onRefresh]);
  const topScreen = stack[stack.length - 1] ?? null;

  useEffect(() => {
    if (topScreen?.kind !== "mini_app") {
      setMiniAppDuoRail(null);
      setDuoRailSelectEvent(null);
    }
  }, [topScreen?.kind]);

  const pushScreen = (next: StackScreenState) => setStack((prev) => [...prev, next]);
  const popScreen = () => setStack((prev) => prev.slice(0, -1));
  const openThread = (threadId: string) => {
    if (isSplitWide) {
      setActiveTab("chats");
      setSelectedSplitThreadId(threadId);
      setStack([]);
      return;
    }
    pushScreen({ kind: "thread", threadId });
  };
  const openMeTab = () => {
    setStack([]);
    setActiveTab("me");
  };
  const openContacts = () => {
    pushScreen({ kind: "contacts", section: "bots", nonce: Date.now() });
  };
  const openTeam = (projectId?: string | null) => {
    pushScreen({
      kind: "contacts",
      section: "projects",
      projectId: projectId ?? null,
      nonce: Date.now(),
    });
  };

  // Seamlessly promote a pushed chat screen into inline split view when unfolding on iPhone Duo
  useEffect(() => {
    if (!isSplitWide) return;
    const top = stack[stack.length - 1];
    if (top?.kind === "thread") {
      setActiveTab("chats");
      setSelectedSplitThreadId(top.threadId);
      setStack((prev) => prev.filter((s) => s.kind !== "thread"));
    }
  }, [isSplitWide, stack]);

  useEffect(() => {
    if (embeddedPreview || typeof window === "undefined" || typeof document === "undefined") return;
    const docEl = document.documentElement;
    const isNativeKbManaged = () =>
      (getComputedStyle(docEl).getPropertyValue("--tp-native-kb-managed") ?? "").trim() === "1";
    const getNativeKbHeight = () => {
      const raw = (getComputedStyle(docEl).getPropertyValue("--tp-kb-height") ?? "").trim();
      const parsed = parseFloat(raw);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    let scrollResetTimer: number | null = null;
    const resetScroll = () => {
      window.scrollTo(0, 0);
      docEl.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    };

    const onFocusIn = () => {
      resetScroll();
      requestAnimationFrame(resetScroll);
      if (scrollResetTimer !== null) window.clearTimeout(scrollResetTimer);
      scrollResetTimer = window.setTimeout(resetScroll, 60);
    };

    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("resize", resetScroll);

    const vv = window.visualViewport;
    let managedByWeb = false;
    let fallbackApplied = false;
    let syncViewport: (() => void) | null = null;

    if (vv) {
      let lastWidth = window.innerWidth;
      let baselineHeight = Math.max(window.innerHeight, Math.round(vv.height));

      syncViewport = () => {
        const curHeight = Math.round(vv.height);
        if (isNativeKbManaged()) {
          const nativeKb = getNativeKbHeight();
          if (nativeKb > 40) {
            // Native shell is actively managing keyboard height; never fight it.
            fallbackApplied = false;
            resetScroll();
            return;
          }
          // Safety fallback: native reports 0px (or unset) while visualViewport shrank for keyboard.
          if (curHeight < window.innerHeight - 100) {
            docEl.style.setProperty("--tp-viewport-height", `${curHeight}px`);
            docEl.dataset.keyboardOpen = "1";
            fallbackApplied = true;
          } else if (fallbackApplied) {
            docEl.style.setProperty("--tp-viewport-height", `${Math.round(window.innerHeight)}px`);
            delete docEl.dataset.keyboardOpen;
            fallbackApplied = false;
          }
          resetScroll();
          return;
        }

        managedByWeb = true;
        fallbackApplied = false;
        const curWidth = window.innerWidth;
        if (Math.abs(curWidth - lastWidth) > 40) {
          lastWidth = curWidth;
          baselineHeight = Math.max(window.innerHeight, curHeight);
        } else if (curHeight > baselineHeight) {
          baselineHeight = curHeight;
        }
        docEl.style.setProperty("--tp-viewport-height", `${curHeight}px`);
        const kbDelta = Math.max(window.innerHeight, baselineHeight) - curHeight;
        if (kbDelta > 120) {
          docEl.dataset.keyboardOpen = "1";
        } else {
          delete docEl.dataset.keyboardOpen;
          baselineHeight = Math.max(window.innerHeight, curHeight);
        }
        resetScroll();
      };

      syncViewport();
      vv.addEventListener("resize", syncViewport);
      vv.addEventListener("scroll", syncViewport);
      window.addEventListener("orientationchange", syncViewport);
    }

    return () => {
      if (scrollResetTimer !== null) window.clearTimeout(scrollResetTimer);
      window.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("resize", resetScroll);
      if (vv && syncViewport) {
        vv.removeEventListener("resize", syncViewport);
        vv.removeEventListener("scroll", syncViewport);
        window.removeEventListener("orientationchange", syncViewport);
      }
      if (managedByWeb && !isNativeKbManaged()) {
        docEl.style.removeProperty("--tp-viewport-height");
        delete docEl.dataset.keyboardOpen;
      } else if (fallbackApplied && getNativeKbHeight() <= 40) {
        docEl.style.setProperty("--tp-viewport-height", `${Math.round(window.innerHeight)}px`);
        delete docEl.dataset.keyboardOpen;
      }
    };
  }, [embeddedPreview]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenNotification = (e: Event) => {
      const detail = (e as CustomEvent<{ kind?: string; threadId?: string } | undefined>).detail;
      if (!detail) return;
      void onRefresh();
      if (typeof detail.threadId === "string" && detail.threadId.trim()) {
        setActiveTab("chats");
        setStack([{ kind: "thread", threadId: detail.threadId.trim() }]);
        return;
      }
      if (detail.kind === "approval") {
        setActiveTab("workspace");
        setStack([]);
        return;
      }
      if (detail.kind === "inbox") {
        setActiveTab("chats");
        setStack([]);
      }
    };
    window.addEventListener("3pace:open-notification", onOpenNotification);
    return () => window.removeEventListener("3pace:open-notification", onOpenNotification);
  }, [onRefresh]);

  // External Share Target (?share_text=...&share_url=...&share_title=..., window.__threePacePendingShare, or "3pace:incoming-share")
  useEffect(() => {
    if (typeof window === "undefined") return;

    const normalizeIncomingShare = (raw: unknown): IncomingSharePayload | null => {
      if (!raw || typeof raw !== "object") return null;
      const detail = raw as {
        title?: unknown;
        text?: unknown;
        url?: unknown;
        share_title?: unknown;
        share_text?: unknown;
        share_url?: unknown;
        files?: unknown;
      };
      const title =
        typeof detail.title === "string"
          ? detail.title.trim()
          : typeof detail.share_title === "string"
            ? detail.share_title.trim()
            : "";
      const text =
        typeof detail.text === "string"
          ? detail.text.trim()
          : typeof detail.share_text === "string"
            ? detail.share_text.trim()
            : "";
      const url =
        typeof detail.url === "string"
          ? detail.url.trim()
          : typeof detail.share_url === "string"
            ? detail.share_url.trim()
            : "";
      const files: IncomingShareFile[] = [];
      if (Array.isArray(detail.files)) {
        for (const item of detail.files) {
          if (!item || typeof item !== "object") continue;
          const rec = item as { name?: unknown; mimeType?: unknown; dataBase64?: unknown };
          const name = typeof rec.name === "string" ? rec.name.trim() : "";
          const dataBase64 = typeof rec.dataBase64 === "string" ? rec.dataBase64.trim() : "";
          const mimeType = typeof rec.mimeType === "string" ? rec.mimeType.trim() : undefined;
          if (name && dataBase64) {
            files.push({ name, ...(mimeType ? { mimeType } : {}), dataBase64 });
          }
        }
      }
      if (!title && !text && !url && files.length === 0) return null;
      return {
        ...(title ? { title } : {}),
        ...(text ? { text } : {}),
        ...(url ? { url } : {}),
        ...(files.length > 0 ? { files } : {}),
      };
    };

    try {
      const url = new URL(window.location.href);
      const shareTitle = url.searchParams.get("share_title")?.trim() || "";
      const shareText = url.searchParams.get("share_text")?.trim() || "";
      const shareUrl = url.searchParams.get("share_url")?.trim() || "";
      if (shareTitle || shareText || shareUrl) {
        setIncomingShare({
          ...(shareTitle ? { title: shareTitle } : {}),
          ...(shareText ? { text: shareText } : {}),
          ...(shareUrl ? { url: shareUrl } : {}),
        });
        url.searchParams.delete("share_title");
        url.searchParams.delete("share_text");
        url.searchParams.delete("share_url");
        const cleaned = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(null, "", cleaned);
      }
    } catch {
      // Ignore invalid URL environments
    }

    const winWithPending = window as unknown as { __threePacePendingShare?: unknown };
    if (winWithPending.__threePacePendingShare) {
      const pending = normalizeIncomingShare(winWithPending.__threePacePendingShare);
      delete winWithPending.__threePacePendingShare;
      if (pending) {
        setIncomingShare(pending);
      }
    }

    const onIncomingShare = (e: Event) => {
      const detail = (e as CustomEvent<unknown>).detail;
      const normalized = normalizeIncomingShare(detail);
      if (!normalized) return;
      delete winWithPending.__threePacePendingShare;
      setIncomingShare(normalized);
    };
    window.addEventListener("3pace:incoming-share", onIncomingShare);
    return () => window.removeEventListener("3pace:incoming-share", onIncomingShare);
  }, []);

  const needsYouCount = useMemo(
    () => snapshot.needsYou.filter((n) => !n.actionCardId || !cardStatusOverrides[n.actionCardId]).length,
    [snapshot.needsYou, cardStatusOverrides],
  );

  const unreadInboxCount = useMemo(
    () => (snapshot.inbox ?? []).filter((i) => !i.read).length,
    [snapshot.inbox],
  );

  const totalUnread = useMemo(() => {
    const unread = snapshot.threads
      .filter((t) => !(hiddenOverrides[t.id] ?? t.hidden))
      .reduce((acc, t) => acc + t.unreadCount, 0);
    return unread + unreadInboxCount;
  }, [snapshot.threads, hiddenOverrides, unreadInboxCount]);

  // Fire native iOS local notifications when new unread messages arrive for non-focused threads
  const prevThreadActivityRef = useRef<Map<string, { unread: number; lastAt: number }> | null>(null);
  useEffect(() => {
    const map = new Map<string, { unread: number; lastAt: number }>();
    for (const t of snapshot.threads) {
      map.set(t.id, { unread: t.unreadCount, lastAt: t.lastMessageAt });
    }
    const prev = prevThreadActivityRef.current;
    prevThreadActivityRef.current = map;
    if (!prev) return;
    const bridge = (
      window as unknown as {
        webkit?: { messageHandlers?: { threePace?: { postMessage?: (msg: unknown) => void } } };
      }
    ).webkit?.messageHandlers?.threePace;
    if (!bridge?.postMessage) return;

    const topScreen = stack[stack.length - 1];
    const currentOpenId =
      topScreen?.kind === "thread"
        ? topScreen.threadId
        : isSplitWide && activeTab === "chats"
          ? selectedSplitThreadId
          : null;
    for (const t of snapshot.threads) {
      if (hiddenOverrides[t.id] ?? t.hidden) continue;
      const old = prev.get(t.id);
      const isNewUnread =
        t.unreadCount > 0 &&
        (!old || t.unreadCount > old.unread || t.lastMessageAt > old.lastAt);
      if (!isNewUnread) continue;
      const isViewingNow =
        typeof document !== "undefined" &&
        !document.hidden &&
        currentOpenId === t.id;
      if (isViewingNow) continue;
      bridge.postMessage({
        type: "postLocalNotification",
        title: t.title || "3pace",
        body: (typeof t.lastMessagePreview === "string" ? t.lastMessagePreview.trim() : "") || "收到一条新消息",
        threadId: t.id,
        badge: totalUnread,
      });
    }
  }, [snapshot.threads, hiddenOverrides, stack, isSplitWide, activeTab, selectedSplitThreadId, totalUnread]);

  const defaultSplitThreadId = useMemo(() => {
    const visible = snapshot.threads
      .filter((t) => !(hiddenOverrides[t.id] ?? t.hidden))
      .sort((a, b) => {
        const aPinned = pinnedOverrides[a.id] ?? a.pinned;
        const bPinned = pinnedOverrides[b.id] ?? b.pinned;
        if (aPinned !== bPinned) return aPinned ? -1 : 1;
        return b.lastMessageAt - a.lastMessageAt;
      });
    return visible[0]?.id ?? snapshot.threads[0]?.id ?? null;
  }, [snapshot.threads, hiddenOverrides, pinnedOverrides]);

  const effectiveSplitThreadId = useMemo(() => {
    if (selectedSplitThreadId && snapshot.threads.some((t) => t.id === selectedSplitThreadId)) {
      return selectedSplitThreadId;
    }
    return defaultSplitThreadId;
  }, [selectedSplitThreadId, snapshot.threads, defaultSplitThreadId]);

  const splitActiveThread = useMemo(
    () => (effectiveSplitThreadId ? snapshot.threads.find((t) => t.id === effectiveSplitThreadId) : undefined),
    [effectiveSplitThreadId, snapshot.threads],
  );

  const activeThread =
    topScreen?.kind === "thread" ? snapshot.threads.find((t) => t.id === topScreen.threadId) : undefined;
  const activeDoc =
    topScreen?.kind === "doc" ? snapshot.docs.find((d) => d.id === topScreen.docId) : undefined;
  const activeDocPolicy = activeDoc?.projectId
    ? (projectPolicyOverrides[activeDoc.projectId] ??
      snapshot.projects.find((p) => p.id === activeDoc.projectId)?.contentPolicy)
    : undefined;
  const activeMiniApp =
    topScreen?.kind === "mini_app" ? snapshot.miniApps.find((a) => a.id === topScreen.appId) : undefined;

  return (
    <MobileI18nProvider api={api} snapshot={snapshot}>
      <div
        data-theme={theme}
        className={cn(
          "tp-mobile-root",
          embeddedPreview && "tp-embedded",
          isDuoWide && "tp-duo-wide",
          railEdge === "right" && "tp-duo-rail-right",
          railEdge === "left" && "tp-duo-rail-left",
        )}
      >
        <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, minWidth: 0 }}>
          {pendingOfflineShares.length > 0 && (
            <div
              className="tp-hairline-b"
              style={{
                paddingTop: "calc(var(--tp-safe-top, env(safe-area-inset-top, 0px)) + 6px)",
                paddingBottom: 7,
                paddingLeft: 14,
                paddingRight: 12,
                background: "var(--m-surface)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexShrink: 0,
                zIndex: 20,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                  flex: 1,
                  fontSize: 12,
                  color: "var(--m-ink-2)",
                }}
              >
                {flushingOfflineShares ? (
                  <Loader2 size={12.5} className="animate-spin" style={{ flexShrink: 0, color: "var(--m-ink-3)" }} />
                ) : (
                  <Clock size={12.5} style={{ flexShrink: 0, color: "var(--m-ink-3)" }} />
                )}
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {flushingOfflineShares
                    ? `正在发送 ${pendingOfflineShares.length} 项离线转发…`
                    : `有 ${pendingOfflineShares.length} 项离线转发待发送 · 电脑上线自动发送`}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  disabled={flushingOfflineShares}
                  onClick={() => void flushPendingOfflineShares(true)}
                  className="tp-tap"
                  style={{
                    height: 24,
                    minHeight: 24,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    opacity: flushingOfflineShares ? 0.55 : 1,
                  }}
                >
                  立即重试
                </button>
                <button
                  type="button"
                  disabled={flushingOfflineShares}
                  onClick={() => {
                    void clearPendingOfflineShares().then(() => {
                      setPendingOfflineShares([]);
                      showOfflineShareToast("已清空待发送队列");
                    });
                  }}
                  className="tp-tap"
                  style={{
                    height: 24,
                    minHeight: 24,
                    padding: "0 8px",
                    borderRadius: 999,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink-3)",
                    fontSize: 11.5,
                    fontWeight: 500,
                    opacity: flushingOfflineShares ? 0.55 : 1,
                  }}
                >
                  清空
                </button>
              </div>
            </div>
          )}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              ...(pendingOfflineShares.length > 0 ? { ["--tp-safe-top" as string]: "0px" } : {}),
            }}
          >
          {isDevCockpit ? (
            devCockpitThread ? (
              <ChatDetailScreen
                key={devCockpitThread.id}
                inline
                thread={devCockpitThread}
                snapshot={snapshot}
                api={api}
                cachedEngines={engines}
                isOffline={isOffline}
                localMessages={localMessagesByThread[devCockpitThread.id] ?? []}
                cardStatusOverrides={cardStatusOverrides}
                installedSkillOverrides={installedSkillOverrides}
                diffStatusOverrides={diffStatusOverrides}
                pinnedOverride={pinnedOverrides[devCockpitThread.id]}
                mutedOverride={mutedOverrides[devCockpitThread.id]}
                onTogglePinnedLocal={(id, pin) => setPinnedOverrides((p) => ({ ...p, [id]: pin }))}
                onToggleMutedLocal={(id, m) => setMutedOverrides((p) => ({ ...p, [id]: m }))}
                onOpenThread={openThread}
                onAppendLocalMessage={(msg) =>
                  setLocalMessagesByThread((p) => ({
                    ...p,
                    [devCockpitThread.id]: [...(p[devCockpitThread.id] ?? []), msg],
                  }))
                }
                onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
                onInstallSkillLocal={(skillId) => setInstalledSkillOverrides((p) => ({ ...p, [skillId]: true }))}
                onUpdateDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
                onOpenDoc={(docId) => pushScreen({ kind: "doc", docId })}
                onOpenLocalFile={(filePath, title) => pushScreen({ kind: "local_file", filePath, title })}
                pendingComposerShare={pendingComposerShare}
                onConsumeComposerShare={(seq) =>
                  setPendingComposerShare((prev) => (prev && prev.seq === seq ? null : prev))
                }
                onBack={() => {}}
                headerLeftAccessory={
                  <button
                    type="button"
                    onClick={openNativeHostSetup}
                    aria-label="连接与 Tailscale 设置"
                    title="连接与 Tailscale 设置"
                    className="tp-tap"
                    style={{
                      width: 32,
                      minWidth: 32,
                      height: 32,
                      minHeight: 32,
                      borderRadius: 10,
                      border: "0.5px solid var(--m-hairline)",
                      background: "var(--m-elevated, var(--m-canvas))",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 999,
                        background:
                          connectionState === "connected"
                            ? "#10B981"
                            : connectionState === "reconnecting"
                              ? "#F59E0B"
                              : "#EF4444",
                      }}
                    />
                  </button>
                }
              />
            ) : (
              <div
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 12,
                  padding: 24,
                  color: "var(--m-ink-3)",
                }}
              >
                <Loader2 size={22} className="animate-spin" />
                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink-2)" }}>
                  正在同步 3pace Dev 群聊…
                </span>
                <button
                  type="button"
                  onClick={openNativeHostSetup}
                  className="tp-tap"
                  style={{
                    height: 34,
                    padding: "0 14px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-hairline)",
                    background: "var(--m-elevated, var(--m-canvas))",
                    color: "var(--m-ink)",
                    fontSize: 12.5,
                    fontWeight: 500,
                  }}
                >
                  连接与 Tailscale 设置
                </button>
              </div>
            )
          ) : (
            <>
          {activeTab === "chats" &&
            (isSplitWide ? (
              <div className="tp-duo-split-shell">
                <div className="tp-duo-split-list">
                  <ChatsTab
                    snapshot={snapshot}
                    api={api}
                    connectionState={connectionState}
                    hiddenOverrides={hiddenOverrides}
                    pinnedOverrides={pinnedOverrides}
                    mutedOverrides={mutedOverrides}
                    cardStatusOverrides={cardStatusOverrides}
                    activeThreadId={effectiveSplitThreadId}
                    onToggleHiddenLocal={(id, h) => setHiddenOverrides((p) => ({ ...p, [id]: h }))}
                    onTogglePinnedLocal={(id, pin) => setPinnedOverrides((p) => ({ ...p, [id]: pin }))}
                    onOpenThread={openThread}
                    onOpenContacts={openContacts}
                    onOpenTeam={openTeam}
                    onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
                    onOpenMe={openMeTab}
                    onRefresh={onRefresh}
                  />
                </div>
                <div className="tp-duo-split-detail">
                  {splitActiveThread ? (
                    <ChatDetailScreen
                      key={splitActiveThread.id}
                      inline
                      thread={splitActiveThread}
                      snapshot={snapshot}
                      api={api}
                      cachedEngines={engines}
                      isOffline={isOffline}
                      localMessages={localMessagesByThread[splitActiveThread.id] ?? []}
                      cardStatusOverrides={cardStatusOverrides}
                      installedSkillOverrides={installedSkillOverrides}
                      diffStatusOverrides={diffStatusOverrides}
                      pinnedOverride={pinnedOverrides[splitActiveThread.id]}
                      mutedOverride={mutedOverrides[splitActiveThread.id]}
                      onTogglePinnedLocal={(id, pin) => setPinnedOverrides((p) => ({ ...p, [id]: pin }))}
                      onToggleMutedLocal={(id, m) => setMutedOverrides((p) => ({ ...p, [id]: m }))}
                      onOpenThread={openThread}
                      onAppendLocalMessage={(msg) =>
                        setLocalMessagesByThread((p) => ({
                          ...p,
                          [splitActiveThread.id]: [...(p[splitActiveThread.id] ?? []), msg],
                        }))
                      }
                      onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
                      onInstallSkillLocal={(skillId) => setInstalledSkillOverrides((p) => ({ ...p, [skillId]: true }))}
                      onUpdateDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
                      onOpenDoc={(docId) => pushScreen({ kind: "doc", docId })}
                      onOpenLocalFile={(filePath, title) => pushScreen({ kind: "local_file", filePath, title })}
                      pendingComposerShare={pendingComposerShare}
                      onConsumeComposerShare={(seq) =>
                        setPendingComposerShare((prev) => (prev && prev.seq === seq ? null : prev))
                      }
                      onBack={() => setSelectedSplitThreadId(null)}
                    />
                  ) : (
                    <div
                      style={{
                        flex: 1,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 10,
                        padding: 24,
                        color: "var(--m-ink-3)",
                      }}
                    >
                      <span
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 14,
                          background: "var(--m-subtle)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          color: "var(--m-ink-2)",
                        }}
                      >
                        <MessageCircle size={20} strokeWidth={1.75} />
                      </span>
                      <span style={{ fontSize: 14, fontWeight: 500, color: "var(--m-ink-2)" }}>
                        选择一个会话开始聊天
                      </span>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <ChatsTab
                snapshot={snapshot}
                api={api}
                connectionState={connectionState}
                hiddenOverrides={hiddenOverrides}
                pinnedOverrides={pinnedOverrides}
                mutedOverrides={mutedOverrides}
                cardStatusOverrides={cardStatusOverrides}
                onToggleHiddenLocal={(id, h) => setHiddenOverrides((p) => ({ ...p, [id]: h }))}
                onTogglePinnedLocal={(id, pin) => setPinnedOverrides((p) => ({ ...p, [id]: pin }))}
                onOpenThread={openThread}
                onOpenContacts={openContacts}
                onOpenTeam={openTeam}
                onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
                onOpenMe={openMeTab}
                onRefresh={onRefresh}
              />
            ))}
        {activeTab === "mail" && (
          <InboxSheet
            embeddedTab
            snapshot={snapshot}
            api={api}
            connectionState={connectionState}
            cardStatusOverrides={cardStatusOverrides}
            onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
            onOpenThread={openThread}
            onOpenMe={openMeTab}
            onClose={() => setActiveTab("chats")}
            onRefresh={onRefresh}
          />
        )}
        {activeTab === "plans" && (
          <PlansTab
            snapshot={snapshot}
            api={api}
            connectionState={connectionState}
            routineEnabledOverrides={routineEnabledOverrides}
            routineLastRunOverrides={routineLastRunOverrides}
            onToggleRoutineLocal={(id, en) => setRoutineEnabledOverrides((p) => ({ ...p, [id]: en }))}
            onMarkRoutineRanLocal={(id) => setRoutineLastRunOverrides((p) => ({ ...p, [id]: Date.now() }))}
            onOpenThread={openThread}
            onOpenMe={openMeTab}
          />
        )}
        {activeTab === "workspace" && (
          <WorkspaceTab
            snapshot={snapshot}
            api={api}
            apiBase={apiBase}
            connectionState={connectionState}
            routineEnabledOverrides={routineEnabledOverrides}
            routineLastRunOverrides={routineLastRunOverrides}
            miniAppSignedInOverrides={miniAppSignedInOverrides}
            cardStatusOverrides={cardStatusOverrides}
            onToggleRoutineLocal={(id, en) => setRoutineEnabledOverrides((p) => ({ ...p, [id]: en }))}
            onMarkRoutineRanLocal={(id) => setRoutineLastRunOverrides((p) => ({ ...p, [id]: Date.now() }))}
            onToggleMiniAppSignedInLocal={(id, s) => setMiniAppSignedInOverrides((p) => ({ ...p, [id]: s }))}
            onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
            onOpenDoc={(docId) => pushScreen({ kind: "doc", docId })}
            onOpenLocalFile={(filePath, title, folderId) =>
              pushScreen({ kind: "local_file", filePath, title, folderId })
            }
            onOpenMiniApp={(appId) => pushScreen({ kind: "mini_app", appId })}
            onOpenThread={openThread}
            onOpenMe={openMeTab}
          />
        )}
        {activeTab === "me" && (
          <MeTab
            snapshot={snapshot}
            api={api}
            engines={engines}
            enginesLoading={enginesLoading}
            onRefreshEngines={refreshEngines}
            connectionState={connectionState}
            theme={theme}
            onToggleTheme={onToggleTheme}
            onRefresh={onRefresh}
          />
        )}
            </>
          )}
          </div>
        </div>

      {!isDevCockpit && (
      <MobileTabBar
        activeTab={activeTab}
        totalUnread={totalUnread}
        needsYouCount={needsYouCount}
        orientation={isDuoWide ? (railEdge ?? "right") : "bottom"}
        hidden={isDuoWide ? false : stack.length > 0}
        onSelectTab={(tab) => {
          setStack([]);
          setActiveTab(tab);
        }}
        customRailItems={topScreen?.kind === "mini_app" ? (miniAppDuoRail?.items ?? null) : null}
        customRailActiveId={topScreen?.kind === "mini_app" ? (miniAppDuoRail?.activeId ?? null) : null}
        onSelectCustomRailItem={(itemId) => {
          setMiniAppDuoRail((prev) => (prev ? { ...prev, activeId: itemId } : prev));
          setDuoRailSelectEvent((prev) => ({ seq: (prev?.seq ?? 0) + 1, itemId }));
        }}
        onExitCustomRail={popScreen}
        pinnedMiniApps={snapshot.miniApps.filter((a) => Boolean(a.pinnedToNav))}
        onOpenPinnedMiniApp={(appId) => pushScreen({ kind: "mini_app", appId })}
      />
      )}

      {topScreen?.kind === "thread" && activeThread && (
        <ChatDetailScreen
          thread={activeThread}
          snapshot={snapshot}
          api={api}
          cachedEngines={engines}
          isOffline={isOffline}
          localMessages={localMessagesByThread[activeThread.id] ?? []}
          cardStatusOverrides={cardStatusOverrides}
          installedSkillOverrides={installedSkillOverrides}
          diffStatusOverrides={diffStatusOverrides}
          pinnedOverride={pinnedOverrides[activeThread.id]}
          mutedOverride={mutedOverrides[activeThread.id]}
          onTogglePinnedLocal={(id, pin) => setPinnedOverrides((p) => ({ ...p, [id]: pin }))}
          onToggleMutedLocal={(id, m) => setMutedOverrides((p) => ({ ...p, [id]: m }))}
          onOpenThread={(nextId) => {
            setStack([{ kind: "thread", threadId: nextId }]);
          }}
          onAppendLocalMessage={(msg) =>
            setLocalMessagesByThread((p) => ({ ...p, [activeThread.id]: [...(p[activeThread.id] ?? []), msg] }))
          }
          onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
          onInstallSkillLocal={(skillId) => setInstalledSkillOverrides((p) => ({ ...p, [skillId]: true }))}
          onUpdateDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
          onOpenDoc={(docId) => pushScreen({ kind: "doc", docId })}
          onOpenLocalFile={(filePath, title) => pushScreen({ kind: "local_file", filePath, title })}
          pendingComposerShare={pendingComposerShare}
          onConsumeComposerShare={(seq) =>
            setPendingComposerShare((prev) => (prev && prev.seq === seq ? null : prev))
          }
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "doc" && activeDoc && activeDoc.kind === "sheet" && (
        <SheetMobileViewer
          doc={activeDoc}
          projectPolicy={activeDocPolicy}
          currentUserId={snapshot.me.id}
          currentNodeId={snapshot.me.irohNodeId}
          userProjectIds={snapshot.projects.map((p) => p.id)}
          friends={snapshot.friends}
          projects={snapshot.projects}
          api={api}
          sheetOverrides={sheetOverrides[activeDoc.id]}
          onSaveSheetsLocal={(docId, sheets) => setSheetOverrides((p) => ({ ...p, [docId]: sheets }))}
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "doc" && activeDoc && activeDoc.kind !== "sheet" && (
        <DocAndCodeViewer
          doc={activeDoc}
          projectPolicy={activeDocPolicy}
          currentUserId={snapshot.me.id}
          currentNodeId={snapshot.me.irohNodeId}
          userProjectIds={snapshot.projects.map((p) => p.id)}
          friends={snapshot.friends}
          projects={snapshot.projects}
          matchingDiff={snapshot.reviewDiffs
            .map((d) => ({ ...d, status: diffStatusOverrides[d.id] ?? d.status }))
            .find((d) => d.docId === activeDoc.id)}
          api={api}
          docContentCache={docBodies.cacheFor(activeDoc.id)}
          onSaveDocLocal={docBodies.remember}
          onRevertDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "local_file" && (
        <DocAndCodeViewer
          localFile={{ filePath: topScreen.filePath, title: topScreen.title, folderId: topScreen.folderId }}
          matchingDiff={snapshot.reviewDiffs
            .map((d) => ({ ...d, status: diffStatusOverrides[d.id] ?? d.status }))
            .find((d) => d.localFilePath === topScreen.filePath)}
          api={api}
          onSaveDocLocal={() => {}}
          onRevertDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "contacts" && (
        <div className="tp-stack-screen">
          <ContactsTab
            snapshot={snapshot}
            api={api}
            connectionState={connectionState}
            initialSection={topScreen.section}
            initialProjectId={topScreen.projectId}
            initialTargetNonce={topScreen.nonce}
            projectPolicyOverrides={projectPolicyOverrides}
            projectMdOverrides={projectMdOverrides}
            botPolicyOverrides={botPolicyOverrides}
            localFriends={localFriends}
            onUpdateProjectPolicyLocal={(id, pol) => setProjectPolicyOverrides((p) => ({ ...p, [id]: pol }))}
            onUpdateProjectMdLocal={(id, md) => setProjectMdOverrides((p) => ({ ...p, [id]: md }))}
            onUpdateBotPolicyLocal={(id, pol) => setBotPolicyOverrides((p) => ({ ...p, [id]: pol }))}
            onAddLocalFriend={(f) => setLocalFriends((p) => [...p, f])}
            onOpenThread={openThread}
            onOpenMe={openMeTab}
            onBack={popScreen}
          />
        </div>
      )}

      {topScreen?.kind === "mini_app" && activeMiniApp && (
        <MiniAppViewerScreen
          app={activeMiniApp}
          bots={snapshot.bots}
          friends={snapshot.friends}
          projects={snapshot.projects}
          signedInOverride={miniAppSignedInOverrides[activeMiniApp.id]}
          isOffline={!isHostOnline}
          api={api}
          onRefresh={onRefresh}
          onToggleSignedInLocal={(id, s) => setMiniAppSignedInOverrides((p) => ({ ...p, [id]: s }))}
          onDuoRailItemsChange={(items, activeId) => {
            if (!items || items.length === 0) {
              setMiniAppDuoRail(null);
            } else {
              setMiniAppDuoRail({ items, activeId: activeId ?? null });
            }
          }}
          duoRailSelectEvent={duoRailSelectEvent}
          onBack={popScreen}
        />
      )}

      {incomingShare && (
        <MobileIncomingShareSheet
          payload={incomingShare}
          snapshot={snapshot}
          api={api}
          isOnline={isHostOnline}
          defaultThreadId={
            topScreen?.kind === "thread"
              ? topScreen.threadId
              : isSplitWide && activeTab === "chats"
                ? effectiveSplitThreadId
                : null
          }
          onStageToComposer={(targetThreadId, staged) => {
            setIncomingShare(null);
            composerShareSeqRef.current += 1;
            setPendingComposerShare({
              threadId: targetThreadId,
              text: staged.text,
              attachments: staged.attachments,
              seq: composerShareSeqRef.current,
            });
            setActiveTab("chats");
            if (isSplitWide) {
              setSelectedSplitThreadId(targetThreadId);
              setStack([]);
            } else {
              setStack([{ kind: "thread", threadId: targetThreadId }]);
            }
          }}
          onQueuedOffline={(saved) => {
            setIncomingShare(null);
            setPendingOfflineShares((prev) => [...prev, saved]);
            showOfflineShareToast(`已离线暂存至「${saved.threadTitle}」，上线后自动发送`);
          }}
          onClose={() => setIncomingShare(null)}
        />
      )}

      {offlineShareToast && (
        <div
          style={{
            position: "fixed",
            left: "50%",
            bottom: "calc(var(--tp-safe-bottom, env(safe-area-inset-bottom, 0px)) + 74px)",
            transform: "translateX(-50%)",
            zIndex: 140,
            padding: "8px 14px",
            borderRadius: 999,
            background: "var(--m-capsule-bg)",
            color: "var(--m-capsule-ink)",
            fontSize: 12.5,
            fontWeight: 500,
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.16)",
            maxWidth: "calc(100vw - 32px)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          {offlineShareToast}
        </div>
      )}
      </div>
    </MobileI18nProvider>
  );
}
