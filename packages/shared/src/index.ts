export * from "./avatar.ts";
export * from "./models.ts";
export * from "./i18n.ts";
export * from "./editor/index.ts";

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

export type MiniAppAccessPolicy = "normal" | "automation_only" | "readonly_locked";

export interface MiniAppPermissions {
  readDefaultAllow: boolean;
  writeRequiresConfirm: boolean;
  isolateSession: boolean;
  allowedBotIds?: string[];
  accessPolicy?: MiniAppAccessPolicy;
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
  | "group_removed"
  | "script_routine_alert";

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
  metadata?: Record<string, unknown>;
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

  interface Project {
    customPermissions?: import("./models.ts").TeamCustomPermission[];
    /** Project-level Poteto soft engineering rules & hard guardrails */
    guardrailRules?: import("./models.ts").BotGuardrailRule[];
  }

  interface DocItem {
    sharedByName?: string | null;
    sharedByFriendId?: string | null;
  }

  interface Group {
    removedByPeer?: boolean;
    removedAt?: number;
    muted?: boolean;
    workflowTopMode?: import("./models.ts").WorkflowTopMode;
    approvalPolicy?: import("./models.ts").ApprovalReleasePolicy;
  }

  interface Message {
    senderFriendId?: string;
    senderAvatarUrl?: string | null;
    isRemoteFriend?: boolean;
    interviewSession?: import("./models.ts").InterviewSession | null;
    docRefs?: import("./models.ts").MessageDocRef[];
  }

  interface AppBootstrapSnapshot {
    inbox?: InboxItem[];
    scriptRoutines?: import("./models.ts").ScriptRoutineConfig[];
    eventTriggers?: import("./models.ts").EventTriggerRule[];
    cloudSync?: import("./models.ts").CloudSyncConfig;
    workflowNets?: import("./models.ts").WorkflowNetDefinition[];
    workflowNetRuns?: import("./models.ts").WorkflowNetRun[];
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
    accessPolicy?: MiniAppAccessPolicy;
    automations?: MiniAppAutomation[];
    /** P2P-synced key-value state store for native team MiniApps */
    stateData?: Record<string, unknown>;
    stateUpdatedAt?: number;
    /** Explicit Google Workspace-style sharing grants */
    accessGrants?: import("./models.ts").FileAccessGrant[];
    visibility?: "private" | "shared";
    ownerName?: string | null;
    sharedByName?: string | null;
    sharedByFriendId?: string | null;
    /** Pin this MiniApp as a top-level shortcut in the left navigation rail */
    pinnedToNav?: boolean;
    /** Built-in MiniApp Store catalog slug if installed from store */
    storeSlug?: string | null;
    /** Optional emoji/glyph icon from MiniApp Store */
    icon?: string;
  }
}

export type CanonicalFileAccessLevel = "viewer" | "maintainer" | "admin";

export function normalizeFileAccessLevel(
  access?: import("./models.ts").FileAccessLevel | null,
): CanonicalFileAccessLevel {
  if (access === "admin") return "admin";
  if (access === "maintainer" || access === "write") return "maintainer";
  return "viewer";
}

export function canFileAccessWrite(access?: import("./models.ts").FileAccessLevel | null): boolean {
  const norm = normalizeFileAccessLevel(access);
  return norm === "maintainer" || norm === "admin";
}

export function canFileAccessManage(access?: import("./models.ts").FileAccessLevel | null): boolean {
  return normalizeFileAccessLevel(access) === "admin";
}

export function normalizeDesignFirstMode(input?: {
  designFirst?: import("./models.ts").RhythmDesignFirst | null;
  specSplit?: import("./models.ts").RhythmSpecSplit | null;
}): import("./models.ts").RhythmDesignFirst {
  const df = input?.designFirst;
  if (df === "auto" || df === "off" || df === "self_design" || df === "align_first") {
    return df;
  }
  if (input?.specSplit === "off") return "off";
  if (input?.specSplit === "on") return "self_design";
  return "auto";
}

export type MiniApp = MiniAppItem;

const LOCAL_IDE_HOST_RE =
  /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|::1|[^.]+\.local|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})$/i;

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

export type NativeEffortValue = NonNullable<import("./models.ts").Bot["effortLevel"]>;

export interface NativeEffortOption {
  value: NativeEffortValue;
  label: string;
}

/**
 * Returns the model-native thinking/reasoning effort options for a known engine + model.
 * Returns an empty array when the model has no configurable thinking/effort knob.
 * Workflow panels (where the model is unknown) continue using abstract tiers (auto/low/medium/high/max).
 */
export function getNativeEffortOptions(
  engine?: string | null,
  model?: string | null,
): NativeEffortOption[] {
  const e = (engine ?? "").trim().toLowerCase();
  const m = (model ?? "").trim().toLowerCase();

  // Codex / OpenAI reasoning models (gpt-5*, gpt-6*, astra, o1/o3/o4-mini, codex)
  if (
    e === "codex" ||
    m.includes("codex") ||
    m.includes("astra") ||
    m.startsWith("gpt-5") ||
    m.includes("/gpt-5") ||
    m.startsWith("gpt-6") ||
    m.includes("/gpt-6") ||
    /^o[134](-|$)/.test(m) ||
    m.includes("/o1") ||
    m.includes("/o3") ||
    m.includes("/o4")
  ) {
    if (
      m.includes("gpt-6") ||
      m.includes("astra") ||
      m.includes("gpt-5.4") ||
      m.includes("gpt-5.3") ||
      m.includes("gpt-5.2") ||
      m.includes("codex")
    ) {
      return [
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
        { value: "xhigh", label: "xhigh" },
      ];
    }
    if (m.startsWith("gpt-5") || m.includes("/gpt-5")) {
      return [
        { value: "minimal", label: "minimal" },
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
      ];
    }
    return [
      { value: "low", label: "low" },
      { value: "medium", label: "medium" },
      { value: "high", label: "high" },
    ];
  }

  // Claude (claude-fable-5-2, claude-opus-5-5, claude-sonnet-5-5, claude-opus-4-6, etc.)
  if (e === "claude" || m.includes("claude") || m.includes("fable")) {
    if (m.includes("haiku-3") || m.includes("claude-3-haiku") || m.includes("claude-3-5-haiku")) {
      return [];
    }
    if (
      m.includes("fable") ||
      m.includes("opus-5") ||
      m.includes("sonnet-5") ||
      m.includes("opus-4-6") ||
      m.includes("opus-4.6") ||
      m.includes("sonnet-4-6") ||
      m.includes("sonnet-4.6")
    ) {
      return [
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
        { value: "max", label: "max" },
      ];
    }
    return [
      { value: "low", label: "low" },
      { value: "medium", label: "medium" },
      { value: "high", label: "high" },
    ];
  }

  // Gemini / AGY / Antigravity models (including gemini-4-neon)
  if (
    e === "gemini" ||
    e === "agy" ||
    e === "antigravity" ||
    e === "antigravity-acp" ||
    m.includes("gemini") ||
    m.includes("neon")
  ) {
    if (m.includes("gemini-4") || m.includes("neon")) {
      return [
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
        { value: "xhigh", label: "xhigh" },
      ];
    }
    if (m.includes("gemini-3") && m.includes("flash")) {
      return [
        { value: "minimal", label: "minimal" },
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
      ];
    }
    if (m.includes("gemini-3")) {
      return [
        { value: "low", label: "low" },
        { value: "high", label: "high" },
      ];
    }
    if (m.includes("gemini-2.5-flash")) {
      return [
        { value: "off", label: "off" },
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
      ];
    }
    return [
      { value: "low", label: "low" },
      { value: "medium", label: "medium" },
      { value: "high", label: "high" },
    ];
  }

  // DeepSeek R1 / Qwen3 / Grok thinking models
  if (m.includes("deepseek-r1") || m.includes("qwen3") || m.includes("grok-3-mini") || m.includes("grok-4")) {
    return [
      { value: "low", label: "low" },
      { value: "medium", label: "medium" },
      { value: "high", label: "high" },
    ];
  }

  // Non-thinking or unknown models: no fake effort knob
  return [];
}

/**
 * Maps an abstract workflow effort tier ("low" | "medium" | "high" | "max") or a saved effort value
 * onto the closest supported native effort value for the given engine + model.
 */
export function mapWorkflowEffortToNative(
  effort: string | undefined | null,
  engine?: string | null,
  model?: string | null,
): NativeEffortValue | undefined {
  if (!effort || effort === "auto") return undefined;
  const options = getNativeEffortOptions(engine, model);
  if (options.length === 0) return undefined;
  const values = options.map((o) => o.value);
  if (values.includes(effort as NativeEffortValue)) {
    return effort as NativeEffortValue;
  }
  if (effort === "max" || effort === "xhigh") {
    return values[values.length - 1];
  }
  if (effort === "high") {
    return values.includes("high") ? "high" : values[values.length - 1];
  }
  if (effort === "medium") {
    if (values.includes("medium")) return "medium";
    return values[Math.floor((values.length - 1) / 2)];
  }
  if (effort === "low" || effort === "minimal" || effort === "off") {
    if (values.includes("low")) return "low";
    return values[0];
  }
  return values[Math.floor((values.length - 1) / 2)];
}
