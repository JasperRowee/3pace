import { useCallback, useEffect, useState } from "react";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import { appendAuthTokenToUrl, getAuthHeaders, getNativeConfig, type ThreePaceNativeConfig } from "./api.ts";

function isDemoModeUrl(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("demo") === "1";
}

function buildDemoSnapshot(): AppBootstrapSnapshot {
  const now = Date.now();
  return {
    me: {
      id: "demo_user",
      name: "Alex",
      bio: "Local-first AI workspace",
      presence: "online",
      irohNodeId: "iroh-demo-local-workspace-node",
      deviceName: "MacBook Pro",
      p2pOnline: true,
      assistantBotId: "demo_bot_celine",
      onboardedAt: now - 86400_000,
      pairedDevices: [
        { id: "dev_mac", name: "Alex's MacBook Pro", platform: "mac", online: true, lastSeenAt: now },
        { id: "dev_ios", name: "Alex's iPhone", platform: "ios", online: true, lastSeenAt: now },
      ],
    },
    friends: [
      {
        id: "demo_friend_1",
        name: "Maya",
        irohNodeId: "iroh-demo-maya",
        status: "online",
        dmThreadId: "demo_thread_maya",
        addedAt: now - 3600_000,
      },
    ],
    projects: [
      {
        id: "demo_proj_1",
        name: "3pace Launch",
        description: "Multi-agent product release workspace",
        sharedMarkdown: "# 3pace Launch\nLocal-first multi-agent workspace.",
        memberFriendIds: ["demo_friend_1"],
        botIds: ["demo_bot_celine", "demo_bot_clover"],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: false,
          allowMemberExport: true,
          allowExternalShare: false,
        },
        createdAt: now - 86400_000,
        updatedAt: now - 1200_000,
      },
    ],
    bots: [
      {
        id: "demo_bot_celine",
        name: "Celine",
        title: "个人主助理",
        ownerId: "demo_user",
        ownerName: "Alex",
        ownerDeviceName: "Alex's MacBook Pro",
        avatarShape: "blob",
        avatarColor: "magenta",
        engine: "claude",
        model: "claude-sonnet-4-5",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        dmThreadId: "demo_thread_celine",
        createdAt: now - 86400_000,
      },
      {
        id: "demo_bot_clover",
        name: "Clover",
        title: "架构与代码工程师",
        ownerId: "demo_user",
        ownerName: "Alex",
        ownerDeviceName: "Alex's MacBook Pro",
        avatarShape: "hex",
        avatarColor: "green",
        engine: "codex",
        model: "gpt-5.4",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        dmThreadId: "demo_thread_clover",
        createdAt: now - 86400_000,
      },
    ],
    groups: [
      {
        id: "demo_group_1",
        name: "产品发布群",
        projectId: "demo_proj_1",
        memberFriendIds: ["demo_friend_1"],
        memberBotIds: ["demo_bot_celine", "demo_bot_clover"],
        defaultResponder: { kind: "auto" },
        recipientRouting: "auto",
        workflowMode: "chat",
        threadId: "demo_thread_group_1",
        createdAt: now - 7200_000,
      },
    ],
    threads: [
      {
        id: "demo_thread_celine",
        kind: "bot_dm",
        targetId: "demo_bot_celine",
        title: "Celine",
        pinned: true,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "演示模式已就绪，连接电脑即可同步你的真实工作台。",
        lastMessageAt: now - 60_000,
      },
      {
        id: "demo_thread_group_1",
        kind: "group",
        targetId: "demo_group_1",
        title: "产品发布群",
        projectId: "demo_proj_1",
        projectName: "3pace Launch",
        pinned: false,
        hidden: false,
        unreadCount: 1,
        lastMessagePreview: "Clover 已完成发布清单检查，等待你拍板确认。",
        lastMessageAt: now - 180_000,
      },
      {
        id: "demo_thread_maya",
        kind: "friend_dm",
        targetId: "demo_friend_1",
        title: "Maya",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "新版本的手机端界面看着很清爽！",
        lastMessageAt: now - 900_000,
      },
    ],
    messagesByThread: {
      demo_thread_celine: [
        {
          id: "demo_m1",
          threadId: "demo_thread_celine",
          role: "bot",
          senderBotId: "demo_bot_celine",
          senderName: "Celine",
          kind: "text",
          text: "欢迎体验 3pace 移动工作台！当前为本地演示模式，你可以在「我的 → 切换电脑宿主机地址」中扫码连接你的 Mac。",
          createdAt: now - 60_000,
        },
      ],
      demo_thread_group_1: [
        {
          id: "demo_m2",
          threadId: "demo_thread_group_1",
          role: "bot",
          senderBotId: "demo_bot_clover",
          senderName: "Clover",
          kind: "text",
          text: "已完成 Release 构建检查，所有单元测试通过。准备好后点击下方确认卡即可继续。",
          actionCard: {
            id: "demo_card_1",
            kind: "permission_confirm",
            status: "pending",
            botId: "demo_bot_clover",
            botName: "Clover",
            surface: "shell",
            targetName: "执行构建脚本",
            actionSummary: "运行 pnpm build 生成发布产物",
          },
          createdAt: now - 180_000,
        },
      ],
      demo_thread_maya: [
        {
          id: "demo_m3",
          threadId: "demo_thread_maya",
          role: "user",
          senderName: "Maya",
          kind: "text",
          text: "新版本的手机端界面看着很清爽！",
          createdAt: now - 900_000,
        },
      ],
    },
    needsYou: [
      {
        id: "demo_ny_1",
        threadId: "demo_thread_group_1",
        threadTitle: "产品发布群",
        actionCardId: "demo_card_1",
        kind: "permission",
        botId: "demo_bot_clover",
        botName: "Clover",
        summary: "运行 pnpm build 生成发布产物",
        createdAt: now - 180_000,
      },
    ],
    taskLines: [],
    reviewDiffs: [],
    artifacts: [],
    processes: [],
    docs: [
      {
        id: "demo_doc_1",
        title: "发布检查清单",
        kind: "doc",
        ownerId: "demo_user",
        ownerName: "Alex",
        projectId: "demo_proj_1",
        visibility: "shared",
        grants: [],
        content: "# 发布检查清单\n\n- 完成桌面与移动端联合测试\n- 校验 SHA-256 与签名\n- 开启远程隧道配对",
        createdBy: "person",
        updatedAt: now - 600_000,
        createdAt: now - 7200_000,
      },
    ],
    mountedFolders: [],
    miniApps: [],
    routines: [],
    skills: [],
    mcpServers: [],
    models: [],
  };
}

const EMPTY_SNAPSHOT: AppBootstrapSnapshot = {
  me: {
    id: "user_local",
    name: "我",
    irohNodeId: "iroh-local-node",
    deviceName: "3pace Mobile",
    p2pOnline: true,
    pairedDevices: [],
  },
  friends: [],
  projects: [],
  bots: [],
  groups: [],
  threads: [],
  messagesByThread: {},
  needsYou: [],
  taskLines: [],
  reviewDiffs: [],
  artifacts: [],
  processes: [],
  docs: [],
  mountedFolders: [],
  miniApps: [],
  routines: [],
  skills: [],
  mcpServers: [],
  models: [],
};

export interface StandaloneBridgeInput {
  snapshot?: AppBootstrapSnapshot;
  apiBase: string;
  onRefresh?: () => Promise<void>;
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
}

const CACHED_SNAPSHOT_KEY = "3pace-mobile-cached-snapshot-v1";
const LEGACY_CACHED_SNAPSHOT_KEY = "3pace_cached_snapshot_v1";

function loadCachedSnapshot(): AppBootstrapSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw =
      window.localStorage.getItem(CACHED_SNAPSHOT_KEY) ??
      window.localStorage.getItem(LEGACY_CACHED_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AppBootstrapSnapshot;
    if (parsed && typeof parsed === "object" && parsed.me && Array.isArray(parsed.threads)) {
      return parsed;
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function saveCachedSnapshot(data: AppBootstrapSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CACHED_SNAPSHOT_KEY, JSON.stringify(data));
  } catch {
    // ignore quota errors
  }
}

export type ConnectionState = "connected" | "reconnecting" | "offline";

export function useStandaloneBridge({
  snapshot: propSnapshot,
  apiBase,
  onRefresh: propOnRefresh,
  theme: propTheme,
  onToggleTheme: propOnToggleTheme,
}: StandaloneBridgeInput) {
  const demoMode = isDemoModeUrl();
  const [nativeConfig, setNativeConfig] = useState<ThreePaceNativeConfig>(() => getNativeConfig() ?? {});
  const [autoSnapshot, setAutoSnapshot] = useState<AppBootstrapSnapshot>(() =>
    demoMode ? buildDemoSnapshot() : (loadCachedSnapshot() ?? EMPTY_SNAPSHOT),
  );
  const [isOffline, setIsOffline] = useState<boolean>(() => nativeConfig.isConnected === false);
  const [connectionState, setConnectionState] = useState<ConnectionState>(() => {
    if (propSnapshot || demoMode) return "connected";
    if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
    return nativeConfig.isConnected === false ? "reconnecting" : "connected";
  });
  const [autoTheme, setAutoTheme] = useState<"light" | "dark">(() => {
    if (typeof document !== "undefined" && document.documentElement.dataset.theme === "dark") {
      return "dark";
    }
    if (typeof window !== "undefined" && window.localStorage.getItem("3pace-theme") === "dark") {
      return "dark";
    }
    return "light";
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleNativeConfig = (e: Event) => {
      const detail = (e as CustomEvent<ThreePaceNativeConfig | undefined>).detail;
      const latestGlobal = getNativeConfig();
      const merged: ThreePaceNativeConfig = {
        ...(latestGlobal ?? {}),
        ...(detail && typeof detail === "object" ? detail : {}),
      };
      (
        window as unknown as { __THREEPACE_NATIVE_CONFIG__?: ThreePaceNativeConfig }
      ).__THREEPACE_NATIVE_CONFIG__ = merged;
      setNativeConfig(merged);
      if (typeof merged.isConnected === "boolean") {
        setIsOffline(!merged.isConnected);
        if (!merged.isConnected) {
          setConnectionState(merged.apiBase ? "reconnecting" : "offline");
        }
      }
    };
    window.addEventListener("3pace:native-config", handleNativeConfig);
    return () => window.removeEventListener("3pace:native-config", handleNativeConfig);
  }, []);

  const effectiveApiBase = (nativeConfig.apiBase?.trim() || apiBase || "").replace(/\/+$/, "");
  const activePairToken = nativeConfig.pairToken?.trim() || "";
  const canUseRelativeOrigin =
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:");

  const fetchAutoBootstrap = useCallback(async () => {
    if (demoMode) return;
    if (!effectiveApiBase && !canUseRelativeOrigin) {
      setIsOffline(true);
      setConnectionState("offline");
      return;
    }
    const headers = getAuthHeaders();
    try {
      let res = effectiveApiBase
        ? await fetch(`${effectiveApiBase}/api/bootstrap`, { headers })
        : await fetch("/api/bootstrap", { headers });
      if (!res.ok && effectiveApiBase && canUseRelativeOrigin) {
        res = await fetch("/api/bootstrap", { headers });
      }
      if (res.ok) {
        const data = (await res.json()) as AppBootstrapSnapshot;
        setAutoSnapshot(data);
        saveCachedSnapshot(data);
        setIsOffline(false);
        setConnectionState("connected");
        return;
      }
      setIsOffline(true);
      setConnectionState(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "reconnecting");
    } catch {
      if (effectiveApiBase && canUseRelativeOrigin) {
        try {
          const fallback = await fetch("/api/bootstrap", { headers });
          if (fallback.ok) {
            const data = (await fallback.json()) as AppBootstrapSnapshot;
            setAutoSnapshot(data);
            saveCachedSnapshot(data);
            setIsOffline(false);
            setConnectionState("connected");
            return;
          }
        } catch {
          // Keep last cached snapshot when offline
        }
      }
      setIsOffline(true);
      setConnectionState(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "reconnecting");
    }
  }, [effectiveApiBase, canUseRelativeOrigin, demoMode, activePairToken]);

  useEffect(() => {
    if (propSnapshot || demoMode) return;
    if (nativeConfig.isConnected === false && !effectiveApiBase) {
      setIsOffline(true);
      return;
    }
    void fetchAutoBootstrap();
    if (typeof EventSource === "undefined") return;
    if (!effectiveApiBase && !canUseRelativeOrigin) return;

    const eventsUrl = appendAuthTokenToUrl(
      effectiveApiBase ? `${effectiveApiBase}/api/events` : "/api/events",
    );
    let disposed = false;
    let es: EventSource | null = null;

    const connectSSE = () => {
      if (disposed) return;
      if (es) {
        try {
          es.close();
        } catch {
          // ignore
        }
        es = null;
      }
      const nextEs = new EventSource(eventsUrl);
      nextEs.onopen = () => {
        setIsOffline(false);
        setConnectionState("connected");
      };
      nextEs.onmessage = () => {
        setIsOffline(false);
        setConnectionState("connected");
        void fetchAutoBootstrap();
      };
      nextEs.onerror = () => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          setIsOffline(true);
          setConnectionState("offline");
        } else if (nextEs.readyState === EventSource.CLOSED) {
          setIsOffline(true);
          setConnectionState("offline");
        } else {
          setConnectionState("reconnecting");
        }
      };
      es = nextEs;
    };

    connectSSE();

    const onResume = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void fetchAutoBootstrap();
      if (!es || es.readyState === EventSource.CLOSED) {
        connectSSE();
      }
    };
    const onBrowserOffline = () => {
      setIsOffline(true);
      setConnectionState("offline");
    };
    window.addEventListener("visibilitychange", onResume);
    window.addEventListener("online", onResume);
    window.addEventListener("offline", onBrowserOffline);
    window.addEventListener("focus", onResume);
    return () => {
      disposed = true;
      if (es) {
        try {
          es.close();
        } catch {
          // ignore
        }
      }
      window.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("online", onResume);
      window.removeEventListener("offline", onBrowserOffline);
      window.removeEventListener("focus", onResume);
    };
  }, [propSnapshot, demoMode, effectiveApiBase, activePairToken, nativeConfig.isConnected, canUseRelativeOrigin, fetchAutoBootstrap]);

  useEffect(() => {
    if (propTheme || typeof document === "undefined") return;
    const sync = () => {
      const next = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      setAutoTheme(next);
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    return () => observer.disconnect();
  }, [propTheme]);

  const effectiveToggleTheme = useCallback(() => {
    if (propOnToggleTheme) {
      propOnToggleTheme();
      return;
    }
    setAutoTheme((prev) => {
      const next = prev === "light" ? "dark" : "light";
      if (typeof window !== "undefined") window.localStorage.setItem("3pace-theme", next);
      if (typeof document !== "undefined") {
        document.documentElement.dataset.theme = next;
        document.documentElement.classList.toggle("dark", next === "dark");
      }
      return next;
    });
  }, [propOnToggleTheme]);

  const effectiveRefresh = useCallback(async () => {
    if (propOnRefresh) {
      await propOnRefresh();
    } else {
      await fetchAutoBootstrap();
    }
  }, [propOnRefresh, fetchAutoBootstrap]);

  return {
    snapshot: propSnapshot ?? autoSnapshot,
    theme: propTheme ?? autoTheme,
    isOffline: propSnapshot ? false : isOffline,
    connectionState: propSnapshot || demoMode ? ("connected" as ConnectionState) : connectionState,
    effectiveApiBase: effectiveApiBase || apiBase,
    onToggleTheme: effectiveToggleTheme,
    onRefresh: effectiveRefresh,
  };
}
