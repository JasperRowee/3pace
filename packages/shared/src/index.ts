export * from "./avatar.ts";
export * from "./models.ts";
export * from "./i18n.ts";

import type { MiniAppItem } from "./models.ts";

export type MiniAppKind = "web" | "ide" | "automation";

export type MiniAppIconMode = "auto" | "preset";

export type MiniAppIconPreset =
  | "globe"
  | "terminal"
  | "code"
  | "bot"
  | "chart"
  | "shield"
  | "zap"
  | "layers";

export interface MiniAppPermissions {
  readDefaultAllow: boolean;
  writeRequiresConfirm: boolean;
  isolateSession: boolean;
  allowedBotIds?: string[];
}

export interface MiniAppAutomation {
  id: string;
  name: string;
  trigger: "manual" | "schedule";
  schedule?: string;
  prompt: string;
  enabled: boolean;
  targetThreadId?: string;
  lastRunAt?: number;
  lastStatus?: "ok" | "error" | "running";
  lastSummary?: string;
}

export type InboxItemKind =
  | "friend_request"
  | "group_invite"
  | "resource_shared"
  | "friend_removed"
  | "group_removed";

export type InboxItemStatus = "pending" | "accepted" | "ignored" | "info";

export interface InboxItem {
  id: string;
  kind: InboxItemKind;
  title: string;
  body: string;
  fromNodeId: string;
  fromName: string;
  fromAvatarUrl?: string | null;
  greeting?: string;
  groupId?: string | null;
  projectId?: string | null;
  docId?: string | null;
  miniAppId?: string | null;
  syncedSummary?: string;
  status: InboxItemStatus;
  read: boolean;
  createdAt: number;
  bucket?: "reminders" | "mailbox";
  sourceChannel?: "internal" | "gmail" | "feishu" | "lark" | "wechat" | "whatsapp" | "telegram" | "imessage" | "slack" | "discord";
  feedback?: "always" | "less" | null;
  summary?: string | null;
}

declare module "./models.ts" {
  interface UserProfile {
    bio?: string;
    presence?: "online" | "focus" | "busy";
    publicBotIds?: string[];
  }

  interface Friend {
    bio?: string;
    removedByPeer?: boolean;
    removedAt?: number;
  }

  interface Group {
    removedByPeer?: boolean;
    removedAt?: number;
  }

  interface Message {
    senderFriendId?: string;
    senderAvatarUrl?: string | null;
    isRemoteFriend?: boolean;
  }

  interface AppBootstrapSnapshot {
    inbox?: InboxItem[];
  }

  interface MiniAppItem {
    projectId?: string | null;
    appKind?: MiniAppKind;
    localPath?: string;
    startCommand?: string;
    iconMode?: MiniAppIconMode;
    iconPreset?: MiniAppIconPreset | string;
    cachedIconDataUrl?: string;
    permissions?: MiniAppPermissions;
    automations?: MiniAppAutomation[];
  }
}

export type MiniApp = MiniAppItem;

const LOCAL_IDE_HOST_RE = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|::1|[^.]+\.local)$/i;

export function isLocalMiniAppUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return LOCAL_IDE_HOST_RE.test(parsed.hostname);
  } catch {
    const host = trimmed.replace(/^https?:\/\//i, "").split("/")[0]?.split(":")[0] ?? "";
    return LOCAL_IDE_HOST_RE.test(host);
  }
}

export function inferMiniAppKind(
  app: Pick<MiniAppItem, "appKind" | "kind" | "url">,
): MiniAppKind {
  if (app.appKind === "web" || app.appKind === "ide" || app.appKind === "automation") {
    return app.appKind;
  }
  if (app.kind === "html") return "ide";
  if (isLocalMiniAppUrl(app.url)) return "ide";
  return "web";
}

export function normalizeMiniAppPermissions(
  app: Partial<Pick<MiniAppItem, "permissions" | "readDefaultAllow" | "writeRequiresConfirmCard">>,
): MiniAppPermissions {
  const raw = app.permissions;
  const readDefaultAllow =
    typeof raw?.readDefaultAllow === "boolean"
      ? raw.readDefaultAllow
      : typeof app.readDefaultAllow === "boolean"
        ? app.readDefaultAllow
        : true;
  const writeRequiresConfirm =
    typeof raw?.writeRequiresConfirm === "boolean"
      ? raw.writeRequiresConfirm
      : typeof app.writeRequiresConfirmCard === "boolean"
        ? app.writeRequiresConfirmCard
        : true;
  const isolateSession = typeof raw?.isolateSession === "boolean" ? raw.isolateSession : true;
  const allowedBotIds = Array.isArray(raw?.allowedBotIds)
    ? raw.allowedBotIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : undefined;
  return {
    readDefaultAllow,
    writeRequiresConfirm,
    isolateSession,
    ...(allowedBotIds && allowedBotIds.length > 0 ? { allowedBotIds } : {}),
  };
}
