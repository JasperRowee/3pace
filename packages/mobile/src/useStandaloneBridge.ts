import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppBootstrapSnapshot, Bot, Message, NeedsYouItem, ThreadReadReceipt } from "@3pace/shared";
import {
  appendAuthTokenToUrl,
  getAuthHeaders,
  getNativeConfig,
  normalizeSnapshotMediaUrls,
  probeAndFailoverApiBase,
  recordAlternateApiUrls,
  type ThreePaceNativeConfig,
} from "./api.ts";
import {
  hydrateSnapshotFromLocalDb,
  persistDeltaToLocalDb,
  persistFullSnapshotToLocalDb,
} from "./localDb.ts";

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
      assistantBotId: "demo_bot_assistant",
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
        botIds: ["demo_bot_assistant", "demo_bot_clover"],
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
        id: "demo_bot_assistant",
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
        memberBotIds: ["demo_bot_assistant", "demo_bot_clover"],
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
        targetId: "demo_bot_assistant",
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
          senderBotId: "demo_bot_assistant",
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
  embeddedPreview?: boolean;
}

function deriveInitialSyncAt(cached: AppBootstrapSnapshot | null): number {
  if (!cached || !Array.isArray(cached.threads) || cached.threads.length === 0) {
    return Date.now();
  }
  let maxAt = 0;
  for (const t of cached.threads) {
    if (typeof t.lastMessageAt === "number" && t.lastMessageAt > maxAt) {
      maxAt = t.lastMessageAt;
    }
  }
  return maxAt > 0 ? maxAt : Date.now();
}

interface DeltaSyncBotPatch {
  id: string;
  busy?: boolean;
  turnPhase?: Bot["turnPhase"] | null;
  activeThreadId?: string | null;
  currentActivity?: string | null;
  activeSurface?: Bot["activeSurface"];
}

interface DeltaSyncThreadPatch {
  id: string;
  lastMessageAt?: number;
  lastMessagePreview?: string;
  unreadCount?: number;
  hidden?: boolean;
  pinned?: boolean;
  muted?: boolean;
}

interface DeltaSyncResponse {
  ok?: boolean;
  serverAt?: number;
  messagesByThread?: Record<string, Message[]>;
  bots?: DeltaSyncBotPatch[];
  threads?: DeltaSyncThreadPatch[];
  needsYou?: NeedsYouItem[];
}

function deriveMessagePreview(msg: Message): string {
  const trimmed = (msg.text ?? "").trim();
  if (trimmed) {
    return trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed;
  }
  if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
    const first = msg.attachments[0];
    return first?.name ? `[附件] ${first.name}` : "[附件]";
  }
  return "";
}

function isWorkflowCardMessage(m: Message): boolean {
  return m.id.startsWith("msg_wfcard_") || m.kind === "task_card" || Boolean(m.liveTaskCard);
}

function applyIncrementalMessage(
  prev: AppBootstrapSnapshot,
  threadId: string,
  message: Message,
): AppBootstrapSnapshot {
  const existingList = prev.messagesByThread[threadId] ?? [];
  const idx = existingList.findIndex((m) => m.id === message.id);
  const isNew = idx === -1;
  let nextList: Message[];
  if (isNew) {
    nextList = [...existingList, message];
    if (existingList.length > 0 && (existingList[existingList.length - 1]?.createdAt ?? 0) > message.createdAt) {
      nextList.sort((a, b) => a.createdAt - b.createdAt);
    }
  } else {
    type ExtendedMessage = Message & { streaming?: boolean; toolCalls?: unknown[] };
    const prevMsg = existingList[idx] as ExtendedMessage;
    const incoming = message as ExtendedMessage;
    const keepLongerStreamText =
      prevMsg.streaming === true &&
      incoming.streaming !== false &&
      (prevMsg.text ?? "").length > (incoming.text ?? "").length;
    const mergedLiveTaskCard =
      prevMsg.liveTaskCard &&
      (!incoming.liveTaskCard ||
        (prevMsg.liveTaskCard.updatedAt ?? 0) > (incoming.liveTaskCard.updatedAt ?? 0))
        ? prevMsg.liveTaskCard
        : incoming.liveTaskCard !== undefined
          ? incoming.liveTaskCard
          : prevMsg.liveTaskCard;
    const mergedMsg: ExtendedMessage = {
      ...prevMsg,
      ...incoming,
      text: keepLongerStreamText ? prevMsg.text : incoming.text,
      liveTaskCard: mergedLiveTaskCard,
      docRefs: incoming.docRefs !== undefined ? incoming.docRefs : prevMsg.docRefs,
      toolCalls: incoming.toolCalls !== undefined ? incoming.toolCalls : prevMsg.toolCalls,
      streaming: incoming.streaming !== undefined ? incoming.streaming : prevMsg.streaming,
    };
    nextList = existingList.slice();
    nextList[idx] = mergedMsg;
  }

  const preview = deriveMessagePreview(message);
  const isFromOther =
    message.role !== "user" ||
    (Boolean(message.senderUserId) && message.senderUserId !== prev.me.id);
  const msgAt = typeof message.createdAt === "number" ? message.createdAt : Date.now();

  let threadsChanged = false;
  const nextThreads = prev.threads.map((t) => {
    if (t.id !== threadId) return t;
    threadsChanged = true;
    const isLatest = msgAt >= (t.lastMessageAt ?? 0);
    return {
      ...t,
      hidden: false,
      lastMessageAt: Math.max(t.lastMessageAt ?? 0, msgAt),
      lastMessagePreview: isLatest && preview ? preview : t.lastMessagePreview,
      unreadCount: isNew && isFromOther ? (t.unreadCount ?? 0) + 1 : t.unreadCount,
    };
  });

  return {
    ...prev,
    threads: threadsChanged ? nextThreads : prev.threads,
    messagesByThread: {
      ...prev.messagesByThread,
      [threadId]: nextList,
    },
  };
}

function applyDeletedMessage(
  prev: AppBootstrapSnapshot,
  threadId: string,
  messageId: string,
): AppBootstrapSnapshot {
  const existingList = prev.messagesByThread[threadId];
  if (!existingList || !existingList.some((m) => m.id === messageId)) {
    return prev;
  }
  const nextList = existingList.filter((m) => m.id !== messageId);
  const lastMsg = nextList[nextList.length - 1];
  const nextThreads = prev.threads.map((t) => {
    if (t.id !== threadId) return t;
    return {
      ...t,
      lastMessagePreview: lastMsg ? deriveMessagePreview(lastMsg) : "",
      lastMessageAt: lastMsg ? lastMsg.createdAt : t.lastMessageAt,
    };
  });
  return {
    ...prev,
    threads: nextThreads,
    messagesByThread: {
      ...prev.messagesByThread,
      [threadId]: nextList,
    },
  };
}

function mergeBootstrapPreservingStreams(
  prev: AppBootstrapSnapshot,
  next: AppBootstrapSnapshot,
): AppBootstrapSnapshot {
  const prevByThread = prev.messagesByThread;
  if (!prevByThread) return next;
  let anyChanged = false;
  const snapshotNow = Date.now();
  const mergedByThread: Record<string, Message[]> = { ...next.messagesByThread };
  for (const [tid, prevList] of Object.entries(prevByThread)) {
    if (!prevList || prevList.length === 0) continue;
    const nextList = next.messagesByThread[tid];
    if (!nextList) continue;
    const streamingPrevById = new Map<string, Message & { streaming?: boolean }>();
    const wfCardPrevById = new Map<string, Message>();
    for (const pm of prevList) {
      if ((pm as Message & { streaming?: boolean }).streaming === true) {
        streamingPrevById.set(pm.id, pm as Message & { streaming?: boolean });
      }
      if (isWorkflowCardMessage(pm)) {
        wfCardPrevById.set(pm.id, pm);
      }
    }
    if (streamingPrevById.size === 0 && wfCardPrevById.size === 0) continue;
    let threadChanged = false;
    const seenNextIds = new Set<string>();
    const mergedList = nextList.map((nm) => {
      seenNextIds.add(nm.id);
      let cur = nm;
      const pmStream = streamingPrevById.get(nm.id);
      if (pmStream && (pmStream.text ?? "").length > (cur.text ?? "").length) {
        threadChanged = true;
        cur = { ...cur, text: pmStream.text, streaming: true } as Message;
      }
      const pmWf = wfCardPrevById.get(nm.id);
      if (pmWf?.liveTaskCard) {
        if (
          !cur.liveTaskCard ||
          (pmWf.liveTaskCard.updatedAt ?? 0) > (cur.liveTaskCard.updatedAt ?? 0)
        ) {
          threadChanged = true;
          cur = { ...cur, liveTaskCard: pmWf.liveTaskCard };
        }
      }
      return cur;
    });
    // Re-attach any active or recently created msg_wfcard_* missing from a stale concurrent bootstrap snapshot
    const missingWfCards: Message[] = [];
    for (const [wfId, pmWf] of wfCardPrevById.entries()) {
      if (seenNextIds.has(wfId)) continue;
      const phase = pmWf.liveTaskCard?.phase;
      const isTerminal = phase === "completed" || phase === "cancelled";
      const lastTouch = pmWf.liveTaskCard?.updatedAt ?? pmWf.createdAt ?? 0;
      if (!isTerminal || snapshotNow - lastTouch < 15_000) {
        missingWfCards.push(pmWf);
      }
    }
    if (missingWfCards.length > 0) {
      threadChanged = true;
      mergedList.push(...missingWfCards);
      mergedList.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    }
    if (threadChanged) {
      mergedByThread[tid] = mergedList;
      anyChanged = true;
    }
  }
  return anyChanged ? { ...next, messagesByThread: mergedByThread } : next;
}

function applyStreamDeltas(
  prev: AppBootstrapSnapshot,
  chunks: Array<{ threadId: string; messageId: string; delta: string }>,
): AppBootstrapSnapshot {
  if (chunks.length === 0) return prev;
  let nextMessagesByThread: Record<string, Message[]> | null = null;
  let nextThreads = prev.threads;
  let threadsChanged = false;

  for (const { threadId, messageId, delta } of chunks) {
    if (!threadId || !messageId || !delta) continue;
    const sourceByThread = nextMessagesByThread ?? prev.messagesByThread;
    const existingList = sourceByThread[threadId] ?? [];
    const idx = existingList.findIndex((m) => m.id === messageId);
    let updatedMsg: Message;
    let nextList: Message[];
    if (idx === -1) {
      updatedMsg = {
        id: messageId,
        threadId,
        role: "bot",
        senderName: "AI",
        kind: "text",
        text: delta,
        createdAt: Date.now(),
        streaming: true,
      } as Message;
      nextList = [...existingList, updatedMsg];
    } else {
      const prevMsg = existingList[idx]!;
      updatedMsg = {
        ...prevMsg,
        text: `${prevMsg.text ?? ""}${delta}`,
        streaming: true,
      } as Message;
      nextList = existingList.slice();
      nextList[idx] = updatedMsg;
    }
    if (!nextMessagesByThread) {
      nextMessagesByThread = { ...prev.messagesByThread };
    }
    nextMessagesByThread[threadId] = nextList;

    const isLast = idx === -1 || idx === nextList.length - 1;
    if (isLast) {
      const preview = deriveMessagePreview(updatedMsg);
      if (preview) {
        nextThreads = nextThreads.map((t) => {
          if (t.id !== threadId) return t;
          threadsChanged = true;
          return {
            ...t,
            lastMessagePreview: preview,
            lastMessageAt: Math.max(t.lastMessageAt ?? 0, updatedMsg.createdAt ?? Date.now()),
          };
        });
      }
    }
  }

  if (!nextMessagesByThread) return prev;
  return {
    ...prev,
    threads: threadsChanged ? nextThreads : prev.threads,
    messagesByThread: nextMessagesByThread,
  };
}

function applyDeltaSync(
  prev: AppBootstrapSnapshot,
  delta: DeltaSyncResponse,
): AppBootstrapSnapshot {
  let next = prev;

  if (delta.messagesByThread && typeof delta.messagesByThread === "object") {
    for (const [tid, msgs] of Object.entries(delta.messagesByThread)) {
      if (!Array.isArray(msgs) || msgs.length === 0) continue;
      for (const msg of msgs) {
        if (msg && typeof msg === "object" && msg.id) {
          next = applyIncrementalMessage(next, tid, msg);
        }
      }
    }
  }

  if (Array.isArray(delta.bots) && delta.bots.length > 0) {
    const botPatchById = new Map<string, DeltaSyncBotPatch>();
    for (const bp of delta.bots) {
      if (bp && typeof bp.id === "string" && bp.id) {
        botPatchById.set(bp.id, bp);
      }
    }
    if (botPatchById.size > 0) {
      let botsChanged = false;
      const nextBots = next.bots.map((b) => {
        const patch = botPatchById.get(b.id);
        if (!patch) return b;
        botsChanged = true;
        return {
          ...b,
          ...(patch.busy !== undefined ? { busy: patch.busy } : {}),
          ...(patch.turnPhase !== undefined ? { turnPhase: patch.turnPhase ?? undefined } : {}),
          ...(patch.activeThreadId !== undefined ? { activeThreadId: patch.activeThreadId } : {}),
          ...(patch.currentActivity !== undefined ? { currentActivity: patch.currentActivity } : {}),
          ...(patch.activeSurface !== undefined ? { activeSurface: patch.activeSurface } : {}),
        };
      });
      if (botsChanged) {
        next = { ...next, bots: nextBots };
      }
    }
  }

  if (Array.isArray(delta.threads) && delta.threads.length > 0) {
    const threadPatchById = new Map<string, DeltaSyncThreadPatch>();
    for (const tp of delta.threads) {
      if (tp && typeof tp.id === "string" && tp.id) {
        threadPatchById.set(tp.id, tp);
      }
    }
    if (threadPatchById.size > 0) {
      let threadsChanged = false;
      const nextThreads = next.threads.map((t) => {
        const patch = threadPatchById.get(t.id);
        if (!patch) return t;
        threadsChanged = true;
        return {
          ...t,
          ...(patch.lastMessageAt !== undefined ? { lastMessageAt: patch.lastMessageAt } : {}),
          ...(patch.lastMessagePreview !== undefined ? { lastMessagePreview: patch.lastMessagePreview } : {}),
          ...(patch.unreadCount !== undefined ? { unreadCount: patch.unreadCount } : {}),
          ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
          ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
          ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
        };
      });
      if (threadsChanged) {
        next = { ...next, threads: nextThreads };
      }
    }
  }

  if (Array.isArray(delta.needsYou)) {
    next = { ...next, needsYou: delta.needsYou };
  }

  return next;
}

function isChatOrAiSnapshotReason(reason: string): boolean {
  if (!reason) return false;
  if (
    reason === "p2p_remote_bot_status" ||
    reason === "workflow_net_taskline_sync" ||
    reason === "live_task_card_remote_synced" ||
    reason === "message_posted" ||
    reason === "bot_updated"
  ) {
    return true;
  }
  const lower = reason.toLowerCase();
  return (
    lower.includes("chat") ||
    lower.includes("ai_") ||
    lower.includes("_ai") ||
    lower.includes("bot_") ||
    lower.includes("_bot") ||
    lower.includes("message") ||
    lower.includes("turn") ||
    lower.includes("stream") ||
    lower.includes("needs_you") ||
    lower.includes("thread") ||
    lower.includes("task_card") ||
    lower.includes("taskline")
  );
}

function applyStreamDone(
  prev: AppBootstrapSnapshot,
  threadId: string,
  messageId: string,
  text: string,
  at: number,
): AppBootstrapSnapshot {
  const existingList = prev.messagesByThread[threadId];
  if (!existingList) return prev;
  const idx = existingList.findIndex((m) => m.id === messageId);
  if (idx === -1) return prev;
  const updatedMsg: Message = { ...existingList[idx]!, text, streaming: false } as Message;
  const nextList = existingList.slice();
  nextList[idx] = updatedMsg;
  const isLast = idx === nextList.length - 1;
  const preview = deriveMessagePreview(updatedMsg);
  const nextThreads = isLast
    ? prev.threads.map((t) =>
        t.id === threadId
          ? {
              ...t,
              lastMessagePreview: preview || t.lastMessagePreview,
              lastMessageAt: Math.max(t.lastMessageAt ?? 0, updatedMsg.createdAt ?? at),
            }
          : t,
      )
    : prev.threads;
  return {
    ...prev,
    threads: nextThreads,
    messagesByThread: {
      ...prev.messagesByThread,
      [threadId]: nextList,
    },
  };
}

function applyThreadReadReceipt(
  prev: AppBootstrapSnapshot,
  threadId: string,
  receipt: ThreadReadReceipt,
): AppBootstrapSnapshot {
  const key = receipt.userId || receipt.userName;
  if (!key) return prev;
  let changed = false;
  const nextThreads = prev.threads.map((t) => {
    if (t.id !== threadId) return t;
    changed = true;
    return {
      ...t,
      readReceipts: {
        ...(t.readReceipts ?? {}),
        [key]: receipt,
      },
    };
  });
  return changed ? { ...prev, threads: nextThreads } : prev;
}

export type ConnectionState = "connected" | "reconnecting" | "offline";

export function useStandaloneBridge({
  snapshot: propSnapshot,
  apiBase,
  onRefresh: propOnRefresh,
  theme: propTheme,
  onToggleTheme: propOnToggleTheme,
  embeddedPreview = false,
}: StandaloneBridgeInput) {
  const demoMode = isDemoModeUrl();
  const [nativeConfig, setNativeConfig] = useState<ThreePaceNativeConfig>(() => getNativeConfig() ?? {});
  const [failoverApiBase, setFailoverApiBase] = useState<string | null>(null);
  const probingRef = useRef(false);
  const bootstrapPromiseRef = useRef<Promise<boolean> | null>(null);
  const bootstrapInFlightRef = useRef(false);
  const bootstrapPendingRef = useRef(false);
  const bootstrapThrottleTimerRef = useRef<number | null>(null);
  const lastSlimEtagRef = useRef<string | null>(null);
  const lastSyncAtRef = useRef<number>(deriveInitialSyncAt(null));
  const deltaPromiseRef = useRef<Promise<boolean> | null>(null);
  const deltaInFlightRef = useRef(false);
  const deltaPendingRef = useRef(false);
  const deltaThrottleTimerRef = useRef<number | null>(null);
  const streamDeltaBufferRef = useRef<
    Map<string, { threadId: string; messageId: string; delta: string }>
  >(new Map());
  const streamFlushTimerRef = useRef<number | null>(null);
  const nativeConnectedRef = useRef<boolean | undefined>(nativeConfig.isConnected);
  const pendingNativeReconnectRef = useRef(false);
  const sseOpenRef = useRef(false);
  nativeConnectedRef.current = nativeConfig.isConnected;
  const onNativeReconnectRef = useRef<(() => void) | null>(null);
  const [autoSnapshot, setAutoSnapshot] = useState<AppBootstrapSnapshot>(() =>
    demoMode ? buildDemoSnapshot() : EMPTY_SNAPSHOT,
  );
  const threadsCountRef = useRef<number>(autoSnapshot.threads.length);
  threadsCountRef.current = autoSnapshot.threads.length;
  const latestSnapshotRef = useRef<AppBootstrapSnapshot>(autoSnapshot);
  latestSnapshotRef.current = autoSnapshot;
  const hasReceivedServerDataRef = useRef(false);
  const cacheDirtyRef = useRef(false);
  const pendingFullPersistRef = useRef(false);
  const dirtyThreadIdsRef = useRef<Set<string>>(new Set());
  const cacheSaveTimerRef = useRef<number | null>(null);
  const hasMountedSnapshotEffectRef = useRef(false);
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
      if (merged.apiBase?.trim()) {
        recordAlternateApiUrls({ customUrl: merged.apiBase.trim(), activeUrl: merged.apiBase.trim() });
        setFailoverApiBase(null);
      }
      if (typeof merged.isConnected === "boolean") {
        const wasOffline = nativeConnectedRef.current === false;
        nativeConnectedRef.current = merged.isConnected;
        if (!merged.isConnected) {
          // Do not clobber an actively open SSE stream with a transient native probe state
          if (!sseOpenRef.current) {
            setIsOffline(true);
            setConnectionState(merged.apiBase ? "reconnecting" : "offline");
          }
        } else {
          setIsOffline(false);
          if (sseOpenRef.current) {
            setConnectionState("connected");
          }
          if (wasOffline || !sseOpenRef.current) {
            if (onNativeReconnectRef.current) {
              onNativeReconnectRef.current();
            } else {
              pendingNativeReconnectRef.current = true;
            }
          }
        }
      }
    };
    const nativeReconnectHook = () => {
      onNativeReconnectRef.current?.();
    };
    (
      window as unknown as { __THREE_PACE_ON_NATIVE_RECONNECT__?: () => void }
    ).__THREE_PACE_ON_NATIVE_RECONNECT__ = nativeReconnectHook;
    window.addEventListener("3pace:native-config", handleNativeConfig);
    // Tell native iOS shell that React listeners are mounted so it immediately pushes the latest
    // apiBase + isConnected state (eliminating cold-boot race where pushNativeConfig fires before React mounts).
    try {
      (
        window as unknown as {
          webkit?: {
            messageHandlers?: {
              threePace?: { postMessage: (payload: unknown) => void };
            };
          };
        }
      ).webkit?.messageHandlers?.threePace?.postMessage({ action: "webReady" });
    } catch {
      // ignore outside native shell
    }
    return () => {
      window.removeEventListener("3pace:native-config", handleNativeConfig);
      const win = window as unknown as { __THREE_PACE_ON_NATIVE_RECONNECT__?: () => void };
      if (win.__THREE_PACE_ON_NATIVE_RECONNECT__ === nativeReconnectHook) {
        delete win.__THREE_PACE_ON_NATIVE_RECONNECT__;
      }
    };
  }, []);

  const effectiveApiBase = embeddedPreview
    ? (apiBase || "").replace(/\/+$/, "")
    : (failoverApiBase?.trim() || nativeConfig.apiBase?.trim() || apiBase || "").replace(/\/+$/, "");
  const activePairToken = nativeConfig.pairToken?.trim() || "";
  const canUseRelativeOrigin =
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:");

  // Passively record alternate LAN / Tailnet / tunnel URLs from the host whenever connected
  const syncAlternateUrls = useCallback(async (base: string) => {
    if (demoMode || embeddedPreview) return;
    const headers = getAuthHeaders();
    try {
      const target = base ? `${base}/api/connect/mobile` : "/api/connect/mobile";
      const res = await fetch(target, { headers, cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        lanUrl?: string | null;
        tailscaleUrl?: string | null;
        tunnelUrl?: string | null;
      };
      recordAlternateApiUrls({
        lanUrl: data.lanUrl,
        tailscaleUrl: data.tailscaleUrl,
        tunnelUrl: data.tunnelUrl,
        activeUrl: base || undefined,
      });
    } catch {
      // Ignore transient discovery errors
    }
  }, [demoMode]);

  // Fast parallel IndexedDB cold-boot hydration (~5ms, non-blocking, with localStorage fallback)
  useEffect(() => {
    if (demoMode || propSnapshot) return;
    let cancelled = false;
    void hydrateSnapshotFromLocalDb().then((hydrated) => {
      if (cancelled || !hydrated || hasReceivedServerDataRef.current) return;
      lastSyncAtRef.current = hydrated.lastSyncTs;
      threadsCountRef.current = hydrated.snapshot.threads.length;
      setAutoSnapshot(hydrated.snapshot);
    });
    return () => {
      cancelled = true;
    };
  }, [demoMode, propSnapshot]);

  const persistPendingToLocalDb = useCallback((immediate: boolean) => {
    if (demoMode || propSnapshot) return;
    const snap = latestSnapshotRef.current;
    if (snap === EMPTY_SNAPSHOT) return;
    const syncTs = lastSyncAtRef.current;
    if (pendingFullPersistRef.current) {
      pendingFullPersistRef.current = false;
      dirtyThreadIdsRef.current.clear();
      void persistFullSnapshotToLocalDb(snap, syncTs, immediate);
      return;
    }
    const changedThreadIds = Array.from(dirtyThreadIdsRef.current);
    dirtyThreadIdsRef.current.clear();
    void persistDeltaToLocalDb(changedThreadIds, snap, syncTs);
  }, [demoMode, propSnapshot]);

  const flushCachedSnapshotNow = useCallback(() => {
    if (demoMode || propSnapshot || !cacheDirtyRef.current) return;
    if (typeof window !== "undefined" && cacheSaveTimerRef.current !== null) {
      window.clearTimeout(cacheSaveTimerRef.current);
      cacheSaveTimerRef.current = null;
    }
    cacheDirtyRef.current = false;
    persistPendingToLocalDb(true);
  }, [demoMode, propSnapshot, persistPendingToLocalDb]);

  const scheduleDebouncedCacheSave = useCallback(() => {
    if (demoMode || propSnapshot || typeof window === "undefined") return;
    cacheDirtyRef.current = true;
    if (cacheSaveTimerRef.current !== null) return;
    cacheSaveTimerRef.current = window.setTimeout(() => {
      cacheSaveTimerRef.current = null;
      if (!cacheDirtyRef.current) return;
      cacheDirtyRef.current = false;
      persistPendingToLocalDb(false);
    }, 1_500);
  }, [demoMode, propSnapshot, persistPendingToLocalDb]);

  // Debounce localStorage cache writes to at most once per 10s, and flush on app backgrounding
  useEffect(() => {
    if (demoMode || propSnapshot) return;
    if (!hasMountedSnapshotEffectRef.current) {
      hasMountedSnapshotEffectRef.current = true;
      return;
    }
    if (autoSnapshot === EMPTY_SNAPSHOT) return;
    scheduleDebouncedCacheSave();
  }, [autoSnapshot, demoMode, propSnapshot, scheduleDebouncedCacheSave]);

  useEffect(() => {
    if (demoMode || propSnapshot || typeof document === "undefined") return;
    const onVis = () => {
      if (document.visibilityState === "hidden") {
        flushCachedSnapshotNow();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      if (typeof window !== "undefined" && cacheSaveTimerRef.current !== null) {
        window.clearTimeout(cacheSaveTimerRef.current);
        cacheSaveTimerRef.current = null;
      }
    };
  }, [demoMode, propSnapshot, flushCachedSnapshotNow]);

  const fetchAutoBootstrap = useCallback(async (explicitBase?: string) => {
    if (demoMode) return false;
    // Single in-flight guard: coalesce concurrent callers onto the active /api/bootstrap download
    if (!explicitBase && bootstrapPromiseRef.current) {
      return bootstrapPromiseRef.current;
    }
    const targetBase = (explicitBase ?? effectiveApiBase).replace(/\/+$/, "");
    if (!targetBase && !canUseRelativeOrigin) {
      setIsOffline(true);
      setConnectionState("offline");
      return false;
    }
    const baseHeaders = getAuthHeaders();
    const headers: Record<string, string> =
      lastSlimEtagRef.current && hasReceivedServerDataRef.current
        ? { ...baseHeaders, "If-None-Match": lastSlimEtagRef.current }
        : baseHeaders;
    const run = (async (): Promise<boolean> => {
      bootstrapInFlightRef.current = true;
      try {
        let res = targetBase
          ? await fetch(`${targetBase}/api/bootstrap?slim=1`, { headers, cache: "no-store" })
          : await fetch("/api/bootstrap?slim=1", { headers, cache: "no-store" });
        if (res.status === 304) {
          lastSyncAtRef.current = Date.now();
          setIsOffline(false);
          setConnectionState("connected");
          return true;
        }
        if (!res.ok && targetBase && canUseRelativeOrigin) {
          res = await fetch("/api/bootstrap?slim=1", { headers, cache: "no-store" });
          if (res.status === 304) {
            lastSyncAtRef.current = Date.now();
            setIsOffline(false);
            setConnectionState("connected");
            return true;
          }
        }
        if (res.ok) {
          const etag = res.headers.get("etag");
          if (etag) lastSlimEtagRef.current = etag;
          const data = (await res.json()) as AppBootstrapSnapshot;
          hasReceivedServerDataRef.current = true;
          lastSyncAtRef.current = Date.now();
          pendingFullPersistRef.current = true;
          setAutoSnapshot((prev) => mergeBootstrapPreservingStreams(prev, data));
          scheduleDebouncedCacheSave();
          setIsOffline(false);
          setConnectionState("connected");
          return true;
        }
        setIsOffline(true);
        setConnectionState(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "reconnecting");
        return false;
      } catch {
        if (targetBase && canUseRelativeOrigin) {
          try {
            const fallback = await fetch("/api/bootstrap?slim=1", { headers, cache: "no-store" });
            if (fallback.status === 304) {
              lastSyncAtRef.current = Date.now();
              setIsOffline(false);
              setConnectionState("connected");
              return true;
            }
            if (fallback.ok) {
              const etag = fallback.headers.get("etag");
              if (etag) lastSlimEtagRef.current = etag;
              const data = (await fallback.json()) as AppBootstrapSnapshot;
              hasReceivedServerDataRef.current = true;
              lastSyncAtRef.current = Date.now();
              pendingFullPersistRef.current = true;
              setAutoSnapshot((prev) => mergeBootstrapPreservingStreams(prev, data));
              scheduleDebouncedCacheSave();
              setIsOffline(false);
              setConnectionState("connected");
              return true;
            }
          } catch {
            // Keep last cached snapshot when offline
          }
        }
        setIsOffline(true);
        setConnectionState(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "reconnecting");
        return false;
      } finally {
        bootstrapInFlightRef.current = false;
        if (!explicitBase) {
          bootstrapPromiseRef.current = null;
        }
      }
    })();
    if (!explicitBase) {
      bootstrapPromiseRef.current = run;
    }
    return run;
  }, [effectiveApiBase, canUseRelativeOrigin, demoMode, activePairToken, scheduleDebouncedCacheSave]);

  const fetchDeltaSync = useCallback(async (explicitBase?: string) => {
    if (demoMode) return false;
    // Cold start without any cached threads still needs an initial bootstrap
    if (threadsCountRef.current === 0) {
      return fetchAutoBootstrap(explicitBase);
    }
    if (!explicitBase && deltaPromiseRef.current) {
      return deltaPromiseRef.current;
    }
    const targetBase = (explicitBase ?? effectiveApiBase).replace(/\/+$/, "");
    if (!targetBase && !canUseRelativeOrigin) {
      setIsOffline(true);
      setConnectionState("offline");
      return false;
    }
    const headers = getAuthHeaders();
    const sinceParam = encodeURIComponent(String(lastSyncAtRef.current));
    const deltaPath = `/api/sync/delta?since=${sinceParam}`;
    const run = (async (): Promise<boolean> => {
      deltaInFlightRef.current = true;
      try {
        let res = targetBase
          ? await fetch(`${targetBase}${deltaPath}`, { headers, cache: "no-store" })
          : await fetch(deltaPath, { headers, cache: "no-store" });
        if (!res.ok && res.status !== 404 && targetBase && canUseRelativeOrigin) {
          res = await fetch(deltaPath, { headers, cache: "no-store" });
        }
        if (res.status === 404) {
          // Graceful fallback if connected to an older server without /api/sync/delta
          return fetchAutoBootstrap(explicitBase);
        }
        if (res.ok) {
          const delta = (await res.json()) as DeltaSyncResponse;
          if (delta && delta.ok) {
            hasReceivedServerDataRef.current = true;
            if (delta.messagesByThread && typeof delta.messagesByThread === "object") {
              for (const tid of Object.keys(delta.messagesByThread)) {
                if (tid) dirtyThreadIdsRef.current.add(tid);
              }
            }
            setAutoSnapshot((prev) => applyDeltaSync(prev, delta));
            lastSyncAtRef.current =
              typeof delta.serverAt === "number" && delta.serverAt > 0
                ? delta.serverAt
                : Date.now();
            scheduleDebouncedCacheSave();
            setIsOffline(false);
            setConnectionState("connected");
            return true;
          }
          return false;
        }
        setIsOffline(true);
        setConnectionState(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "reconnecting");
        return false;
      } catch {
        if (targetBase && canUseRelativeOrigin) {
          try {
            const fallback = await fetch(deltaPath, { headers, cache: "no-store" });
            if (fallback.status === 404) {
              return fetchAutoBootstrap(explicitBase);
            }
            if (fallback.ok) {
              const delta = (await fallback.json()) as DeltaSyncResponse;
              if (delta && delta.ok) {
                hasReceivedServerDataRef.current = true;
                if (delta.messagesByThread && typeof delta.messagesByThread === "object") {
                  for (const tid of Object.keys(delta.messagesByThread)) {
                    if (tid) dirtyThreadIdsRef.current.add(tid);
                  }
                }
                setAutoSnapshot((prev) => applyDeltaSync(prev, delta));
                lastSyncAtRef.current =
                  typeof delta.serverAt === "number" && delta.serverAt > 0
                    ? delta.serverAt
                    : Date.now();
                scheduleDebouncedCacheSave();
                setIsOffline(false);
                setConnectionState("connected");
                return true;
              }
            }
          } catch {
            // Keep last cached snapshot when offline
          }
        }
        setIsOffline(true);
        setConnectionState(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "reconnecting");
        return false;
      } finally {
        deltaInFlightRef.current = false;
        if (!explicitBase) {
          deltaPromiseRef.current = null;
        }
      }
    })();
    if (!explicitBase) {
      deltaPromiseRef.current = run;
    }
    return run;
  }, [effectiveApiBase, canUseRelativeOrigin, demoMode, activePairToken, fetchAutoBootstrap, scheduleDebouncedCacheSave]);

  useEffect(() => {
    if (propSnapshot || demoMode) return;
    if (nativeConnectedRef.current === false && !effectiveApiBase) {
      setIsOffline(true);
      return;
    }

    if (effectiveApiBase) {
      recordAlternateApiUrls({ activeUrl: effectiveApiBase });
    }
    const initialSyncPromise =
      threadsCountRef.current === 0 ? fetchAutoBootstrap() : fetchDeltaSync();
    void initialSyncPromise.then((ok) => {
      if (ok) void syncAlternateUrls(effectiveApiBase);
    });

    if (typeof EventSource === "undefined") return;
    if (!effectiveApiBase && !canUseRelativeOrigin) return;

    const eventsUrl = appendAuthTokenToUrl(
      effectiveApiBase ? `${effectiveApiBase}/api/events` : "/api/events",
    );
    const BACKOFF_MS = [1000, 2000, 4000, 8000, 10000];
    let disposed = false;
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let retryAttempt = 0;
    let consecutiveProbeFailures = 0;
    let lastSseActivityAt = Date.now();
    let lastIncrementalMsgAt = 0;
    let hiddenSinceAt: number | null = null;
    let hasConnectedOnce = false;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const closeEventSource = () => {
      sseOpenRef.current = false;
      if (es) {
        try {
          es.close();
        } catch {
          // ignore
        }
        es = null;
      }
    };

    // Inside the iOS native WKWebView shell, `navigator.onLine` is unreliable across
    // No Service -> 5G transitions (often stays false or misses the `online` event).
    // Native NWPathMonitor drives `isConnected` instead; only trust `navigator.onLine` in plain web browsers.
    const isNativeShell = Boolean(getNativeConfig());
    const isBrowserDefinitelyOffline = () =>
      !isNativeShell && typeof navigator !== "undefined" && navigator.onLine === false;

    const probeAndRecover = async (forceReconnect: boolean) => {
      if (disposed || probingRef.current) return;
      if (embeddedPreview) {
        setIsOffline(false);
        setConnectionState("connected");
        if (forceReconnect) {
          void (threadsCountRef.current === 0 ? fetchAutoBootstrap(effectiveApiBase) : fetchDeltaSync(effectiveApiBase));
        }
        return;
      }
      probingRef.current = true;
      const guardController = typeof AbortController !== "undefined" ? new AbortController() : null;
      let guardTimer: number | null = null;
      try {
        const probePromise = probeAndFailoverApiBase(effectiveApiBase, 3000, guardController?.signal);
        const timeoutPromise = new Promise<{ ok: boolean; baseUrl: string; switched: boolean }>((resolve) => {
          guardTimer = window.setTimeout(() => {
            guardController?.abort();
            resolve({ ok: false, baseUrl: effectiveApiBase, switched: false });
          }, 5000);
        });
        const result = await Promise.race([probePromise, timeoutPromise]);
        if (disposed) return;
        if (result.ok && result.switched && result.baseUrl && result.baseUrl !== effectiveApiBase) {
          // Seamlessly switch to the healthy alternate URL (LAN <-> Tailnet / custom domain)
          consecutiveProbeFailures = 0;
          setFailoverApiBase(result.baseUrl);
          setIsOffline(false);
          setConnectionState("connected");
          void (threadsCountRef.current === 0
            ? fetchAutoBootstrap(result.baseUrl)
            : fetchDeltaSync(result.baseUrl));
          return;
        }
        if (result.ok) {
          consecutiveProbeFailures = 0;
          setIsOffline(false);
          setConnectionState("connected");
          void (threadsCountRef.current === 0 ? fetchAutoBootstrap() : fetchDeltaSync());
          if (forceReconnect || !es || es.readyState !== EventSource.OPEN) {
            retryAttempt = 0;
            connectSSE();
          }
          return;
        }
        // Still unreachable; keep reconnecting with exponential backoff
        if (isBrowserDefinitelyOffline()) {
          consecutiveProbeFailures = 0;
          setIsOffline(true);
          setConnectionState("offline");
        } else {
          consecutiveProbeFailures += 1;
          if (consecutiveProbeFailures >= 2) {
            consecutiveProbeFailures = 0;
            (
              window as unknown as {
                webkit?: {
                  messageHandlers?: {
                    threePaceReconnect?: { postMessage: (payload: unknown) => void };
                  };
                };
              }
            ).webkit?.messageHandlers?.threePaceReconnect?.postMessage({
              reason: "consecutive_probe_failure",
            });
          }
          setConnectionState("reconnecting");
          scheduleReconnect();
        }
      } finally {
        if (guardTimer !== null) window.clearTimeout(guardTimer);
        probingRef.current = false;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || retryTimer !== null) return;
      if (isBrowserDefinitelyOffline()) {
        setIsOffline(true);
        setConnectionState("offline");
        return;
      }
      const delay = BACKOFF_MS[Math.min(retryAttempt, BACKOFF_MS.length - 1)] ?? 10000;
      retryAttempt = Math.min(retryAttempt + 1, BACKOFF_MS.length - 1);
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        if (disposed) return;
        void probeAndRecover(true);
      }, delay);
    };

    const clearThrottleTimer = () => {
      if (bootstrapThrottleTimerRef.current !== null) {
        window.clearTimeout(bootstrapThrottleTimerRef.current);
        bootstrapThrottleTimerRef.current = null;
      }
      if (deltaThrottleTimerRef.current !== null) {
        window.clearTimeout(deltaThrottleTimerRef.current);
        deltaThrottleTimerRef.current = null;
      }
    };

    const clearStreamFlushTimer = () => {
      if (streamFlushTimerRef.current !== null) {
        window.clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
      streamDeltaBufferRef.current.clear();
    };

    const flushStreamDeltas = () => {
      streamFlushTimerRef.current = null;
      if (disposed || streamDeltaBufferRef.current.size === 0) return;
      const entries = Array.from(streamDeltaBufferRef.current.values());
      streamDeltaBufferRef.current.clear();
      for (const entry of entries) {
        if (entry.threadId) dirtyThreadIdsRef.current.add(entry.threadId);
      }
      setAutoSnapshot((prev) => applyStreamDeltas(prev, entries));
    };

    const enqueueStreamDelta = (threadId: string, messageId: string, delta: string) => {
      if (disposed || !threadId || !messageId || !delta) return;
      const key = `${threadId}::${messageId}`;
      const existing = streamDeltaBufferRef.current.get(key);
      if (existing) {
        existing.delta += delta;
      } else {
        streamDeltaBufferRef.current.set(key, { threadId, messageId, delta });
      }
      if (streamFlushTimerRef.current === null) {
        streamFlushTimerRef.current = window.setTimeout(flushStreamDeltas, 80);
      }
    };

    const scheduleThrottledDelta = (delayMs = 120) => {
      if (disposed) return;
      if (deltaInFlightRef.current) {
        deltaPendingRef.current = true;
        return;
      }
      if (deltaThrottleTimerRef.current !== null) {
        window.clearTimeout(deltaThrottleTimerRef.current);
        deltaThrottleTimerRef.current = null;
      }
      deltaThrottleTimerRef.current = window.setTimeout(() => {
        deltaThrottleTimerRef.current = null;
        if (disposed) return;
        deltaPendingRef.current = false;
        void fetchDeltaSync().finally(() => {
          if (!disposed && deltaPendingRef.current) {
            deltaPendingRef.current = false;
            scheduleThrottledDelta(120);
          }
        });
      }, delayMs);
    };

    const scheduleThrottledBootstrap = (delayMs = 200) => {
      if (disposed) return;
      if (bootstrapInFlightRef.current) {
        bootstrapPendingRef.current = true;
        return;
      }
      // Fast trailing debounce so structural bursts coalesce cleanly
      if (bootstrapThrottleTimerRef.current !== null) {
        window.clearTimeout(bootstrapThrottleTimerRef.current);
        bootstrapThrottleTimerRef.current = null;
      }
      bootstrapThrottleTimerRef.current = window.setTimeout(() => {
        bootstrapThrottleTimerRef.current = null;
        if (disposed) return;
        bootstrapPendingRef.current = false;
        void fetchAutoBootstrap().finally(() => {
          if (!disposed && bootstrapPendingRef.current) {
            bootstrapPendingRef.current = false;
            scheduleThrottledBootstrap(200);
          }
        });
      }, delayMs);
    };

    const connectSSE = () => {
      if (disposed) return;
      clearRetryTimer();
      closeEventSource();
      lastSseActivityAt = Date.now();
      const nextEs = new EventSource(eventsUrl);
      nextEs.onopen = () => {
        sseOpenRef.current = true;
        lastSseActivityAt = Date.now();
        retryAttempt = 0;
        consecutiveProbeFailures = 0;
        clearRetryTimer();
        setIsOffline(false);
        setConnectionState("connected");
        if (hasConnectedOnce) {
          void (threadsCountRef.current === 0 ? fetchAutoBootstrap() : fetchDeltaSync());
        } else {
          hasConnectedOnce = true;
        }
      };
      nextEs.onmessage = (event) => {
        sseOpenRef.current = true;
        lastSseActivityAt = Date.now();
        retryAttempt = 0;
        consecutiveProbeFailures = 0;
        setIsOffline(false);
        setConnectionState("connected");

        let payload: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(String(event.data ?? "")) as unknown;
          if (parsed && typeof parsed === "object") {
            payload = parsed as Record<string, unknown>;
          }
        } catch {
          // Non-JSON heartbeat frame; ignore without triggering sync
          return;
        }
        if (!payload) return;

        const evtType = typeof payload.type === "string" ? payload.type : "";
        if (
          evtType === "ready" ||
          evtType === "ping" ||
          evtType === "process_log" ||
          evtType === "terminal_activity" ||
          evtType === "mini_app_dom_cmd" ||
          evtType === "plan_reminder" ||
          evtType === "updater_status"
        ) {
          return;
        }

        if (evtType === "stream_delta") {
          const tid = typeof payload.threadId === "string" ? payload.threadId : "";
          const mid = typeof payload.messageId === "string" ? payload.messageId : "";
          const delta =
            typeof payload.delta === "string"
              ? payload.delta
              : typeof payload.chunk === "string"
                ? payload.chunk
                : typeof payload.text === "string"
                  ? payload.text
                  : "";
          if (tid && mid && delta) {
            enqueueStreamDelta(tid, mid, delta);
          }
          return;
        }

        if (
          evtType === "message_created" ||
          evtType === "message" ||
          evtType === "message_posted" ||
          evtType === "message_updated"
        ) {
          const msg = payload.message as Message | undefined;
          const tid =
            (typeof payload.threadId === "string" && payload.threadId) ||
            (msg && typeof msg.threadId === "string" ? msg.threadId : "");
          if (msg && typeof msg === "object" && tid) {
            hasReceivedServerDataRef.current = true;
            lastIncrementalMsgAt = Date.now();
            dirtyThreadIdsRef.current.add(tid);
            setAutoSnapshot((prev) => applyIncrementalMessage(prev, tid, msg));
            return;
          }
        }

        if (evtType === "message_deleted") {
          const tid = typeof payload.threadId === "string" ? payload.threadId : "";
          const mid = typeof payload.messageId === "string" ? payload.messageId : "";
          if (tid && mid) {
            dirtyThreadIdsRef.current.add(tid);
            setAutoSnapshot((prev) => applyDeletedMessage(prev, tid, mid));
            return;
          }
        }

        if (evtType === "stream_done") {
          const tid = typeof payload.threadId === "string" ? payload.threadId : "";
          const mid = typeof payload.messageId === "string" ? payload.messageId : "";
          const text = typeof payload.text === "string" ? payload.text : null;
          if (tid && mid && text !== null) {
            streamDeltaBufferRef.current.delete(`${tid}::${mid}`);
            dirtyThreadIdsRef.current.add(tid);
            const at = typeof payload.at === "number" ? payload.at : Date.now();
            setAutoSnapshot((prev) => applyStreamDone(prev, tid, mid, text, at));
            return;
          }
        }

        if (evtType === "thread_read_receipt") {
          const tid = typeof payload.threadId === "string" ? payload.threadId : "";
          const receipt = payload.receipt as ThreadReadReceipt | undefined;
          if (tid && receipt && typeof receipt === "object") {
            setAutoSnapshot((prev) => applyThreadReadReceipt(prev, tid, receipt));
            return;
          }
        }

        if (
          evtType === "bot_updated" ||
          evtType === "p2p_remote_bot_status" ||
          evtType === "workflow_net_taskline_sync" ||
          evtType === "live_task_card_remote_synced"
        ) {
          scheduleThrottledDelta(120);
          return;
        }

        if (evtType === "snapshot_updated") {
          const reason = typeof payload.reason === "string" ? payload.reason : "";
          // db.ts broadcasts `message_created` immediately followed by `snapshot_updated(reason: "message_posted")`.
          // Skip redundant sync when we just applied the message incrementally.
          if (reason === "message_posted" && Date.now() - lastIncrementalMsgAt < 1000) {
            return;
          }
          if (isChatOrAiSnapshotReason(reason)) {
            scheduleThrottledDelta(120);
            return;
          }
        }

        // Structural event (group_updated, friend_updated, doc_updated, mini_app_updated, etc.)
        scheduleThrottledBootstrap();
      };
      nextEs.addEventListener("ping", () => {
        sseOpenRef.current = true;
        lastSseActivityAt = Date.now();
        retryAttempt = 0;
        consecutiveProbeFailures = 0;
        setIsOffline(false);
        setConnectionState("connected");
      });
      nextEs.onerror = () => {
        if (disposed) return;
        closeEventSource();
        if (isBrowserDefinitelyOffline()) {
          setIsOffline(true);
          setConnectionState("offline");
        } else {
          setConnectionState("reconnecting");
          scheduleReconnect();
        }
      };
      es = nextEs;
    };

    connectSSE();

    const watchdogTimer = window.setInterval(() => {
      if (disposed) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (isBrowserDefinitelyOffline()) return;
      if (Date.now() - lastSseActivityAt > 35_000) {
        closeEventSource();
        void probeAndRecover(true);
      }
    }, 8_000);

    let lastResumeAt = 0;
    const handleForegroundRecovery = () => {
      if (disposed) return;
      const now = Date.now();
      if (now - lastResumeAt < 350) return;
      lastResumeAt = now;
      const wasHiddenMs = hiddenSinceAt ? now - hiddenSinceAt : 0;
      hiddenSinceAt = null;
      retryAttempt = 0;
      clearRetryTimer();
      const needsForceReconnect =
        wasHiddenMs > 3000 ||
        now - lastSseActivityAt > 18_000 ||
        !es ||
        es.readyState !== EventSource.OPEN;
      if (needsForceReconnect) {
        closeEventSource();
        void probeAndRecover(true);
      } else {
        void probeAndRecover(false);
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        hiddenSinceAt = Date.now();
        return;
      }
      handleForegroundRecovery();
    };

    const onResume = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      handleForegroundRecovery();
    };

    onNativeReconnectRef.current = () => {
      if (disposed) return;
      const now = Date.now();
      const wasHiddenMs = hiddenSinceAt ? now - hiddenSinceAt : 0;
      hiddenSinceAt = null;
      retryAttempt = 0;
      clearRetryTimer();
      const needsForceReconnect =
        wasHiddenMs > 3000 ||
        now - lastSseActivityAt > 18_000 ||
        !es ||
        es.readyState !== EventSource.OPEN;
      if (needsForceReconnect) {
        closeEventSource();
        void probeAndRecover(true);
      } else {
        setIsOffline(false);
        setConnectionState("connected");
        scheduleThrottledDelta(250);
      }
    };
    if (pendingNativeReconnectRef.current) {
      pendingNativeReconnectRef.current = false;
      onNativeReconnectRef.current();
    }

    const onBrowserOffline = () => {
      if (isNativeShell) {
        // Inside iOS WKWebView, don't permanently halt timers — let native NWPathMonitor & backoff recover
        closeEventSource();
        setConnectionState("reconnecting");
        scheduleReconnect();
        return;
      }
      clearRetryTimer();
      closeEventSource();
      setIsOffline(true);
      setConnectionState("offline");
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    window.addEventListener("pageshow", onResume);
    window.addEventListener("online", onResume);
    window.addEventListener("offline", onBrowserOffline);
    window.addEventListener("focus", onResume);
    window.addEventListener("3pace:native-foreground", onResume);
    return () => {
      disposed = true;
      onNativeReconnectRef.current = null;
      window.clearInterval(watchdogTimer);
      clearRetryTimer();
      clearThrottleTimer();
      clearStreamFlushTimer();
      closeEventSource();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      window.removeEventListener("pageshow", onResume);
      window.removeEventListener("online", onResume);
      window.removeEventListener("offline", onBrowserOffline);
      window.removeEventListener("focus", onResume);
      window.removeEventListener("3pace:native-foreground", onResume);
    };
  }, [
    propSnapshot,
    demoMode,
    effectiveApiBase,
    activePairToken,
    canUseRelativeOrigin,
    fetchAutoBootstrap,
    fetchDeltaSync,
    syncAlternateUrls,
  ]);

  useEffect(() => {
    if (!demoMode || typeof window === "undefined") return;
    const onDemoSend = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string; text?: string; clientMsgId?: string }>).detail;
      const threadId = detail?.threadId;
      const text = detail?.text?.trim();
      if (!threadId || !text) return;
      const now = Date.now();
      const userMsgId = detail?.clientMsgId || `demo_usr_${now}`;
      setAutoSnapshot((prev) => {
        const list = prev.messagesByThread[threadId] ?? [];
        const nextUserMsg = {
          id: userMsgId,
          threadId,
          role: "user" as const,
          kind: "text" as const,
          authorType: "user" as const,
          authorId: prev.me.id,
          authorName: prev.me.name,
          text,
          createdAt: now,
          status: "sent" as const,
        };
        return {
          ...prev,
          threads: prev.threads.map((t) =>
            t.id === threadId ? { ...t, lastMessagePreview: text, lastMessageAt: now } : t,
          ),
          messagesByThread: {
            ...prev.messagesByThread,
            [threadId]: [...list, nextUserMsg],
          },
        };
      });

      window.setTimeout(() => {
        const replyAt = Date.now();
        setAutoSnapshot((prev) => {
          const thread = prev.threads.find((t) => t.id === threadId);
          const replyBot =
            prev.bots.find((b) => b.dmThreadId === threadId) ??
            prev.bots.find((b) => b.id === prev.me.assistantBotId) ??
            prev.bots[0];
          const replyText =
            `收到你的消息：「${text}」\n\n` +
            `当前处于离线演示空间，你可以自由浏览 3pace 的消息、协作文档、通讯录与名片。` +
            `前往底部「我 → 连接你的电脑工作台」扫码配对后，即可由本机 AI 实时执行任务。`;
          const replyMsg = {
            id: `demo_bot_${replyAt}`,
            threadId,
            role: "bot" as const,
            kind: "text" as const,
            authorType: "bot" as const,
            authorId: replyBot?.id ?? "bot_demo",
            authorName: replyBot?.name ?? thread?.title ?? "3pace 助理",
            text: replyText,
            createdAt: replyAt,
            status: "done" as const,
          };
          const list = prev.messagesByThread[threadId] ?? [];
          return {
            ...prev,
            threads: prev.threads.map((t) =>
              t.id === threadId ? { ...t, lastMessagePreview: replyText, lastMessageAt: replyAt } : t,
            ),
            messagesByThread: {
              ...prev.messagesByThread,
              [threadId]: [...list, replyMsg],
            },
          };
        });
      }, 450);
    };
    window.addEventListener("3pace:demo-send-message", onDemoSend);
    return () => window.removeEventListener("3pace:demo-send-message", onDemoSend);
  }, [demoMode]);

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

  const rawSnapshot = propSnapshot ?? autoSnapshot;
  const resolvedApiBase = effectiveApiBase || apiBase;
  const normalizedSnapshot = useMemo(
    () => normalizeSnapshotMediaUrls(rawSnapshot, resolvedApiBase),
    // Include activePairToken so token updates re-resolve authed avatar URLs
    [rawSnapshot, resolvedApiBase, activePairToken],
  );

  return {
    snapshot: normalizedSnapshot,
    theme: propTheme ?? autoTheme,
    isOffline: propSnapshot ? false : isOffline,
    connectionState: propSnapshot || demoMode ? ("connected" as ConnectionState) : connectionState,
    effectiveApiBase: resolvedApiBase,
    onToggleTheme: effectiveToggleTheme,
    onRefresh: effectiveRefresh,
  };
}
