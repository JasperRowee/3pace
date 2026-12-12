import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  inferMiniAppKind,
  isMediaV2Content,
  normalizeMiniAppPermissions,
  type AppBootstrapSnapshot,
  type Bot,
  type CoreWorkflowRhythm,
  type Friend,
  type LiveTaskCardPayload,
  type Message,
  type MiniAppAutomation,
  type MiniAppItem,
  type ModelDomainPreferences,
  type ModuleRoutingRule,
  type Project,
  type ProjectNormDoc,
  type ServerEvent,
  type SheetTab,
  type SkillItem,
  type SubagentRun,
  type TaskLineItem,
  type ThinkingModulePreset,
  type ThreadSummary,
} from "@3pace/shared";
import { deckToLegacySlides, isSlideContent, legacyToDeck, parseDeck } from "@3pace/canvas-core";
import { buildBundledAaModels, hasLegacyFakeAaScores, sanitizeModelDomainPrefs } from "./ai/aa-sync.ts";
import { externalizeInlineAvatar } from "./attachments.ts";
import { createBuiltInMcpPresets, createInitialSeed } from "./seed.ts";
import { DocVault, inferActorKind, isVaultPlanEmpty, type ProvenanceRow, type TrashStage, type VaultPlan, type VaultWriteContext, type VersionMeta } from "./vault/doc-vault.ts";
import { migrateVault } from "./vault/schema-v1.ts";

export { externalizeInlineAvatar } from "./attachments.ts";
import {
  createBuiltInPresetSkills,
  createDefaultCoreWorkflows,
  createDefaultModuleRouting,
  createDefaultThinkingPresets,
} from "./seed-studio.ts";

const VALID_FRIEND_STATUSES = new Set<Friend["status"]>(["online", "offline", "pending_in", "pending_out"]);

const LEGACY_CATEGORY_RENAMES: Record<string, string> = {
  需求澄清: "架构规划",
  方案规划: "架构规划",
  测试驱动: "测试验收",
  系统排错: "排查调试",
  实证验收: "测试验收",
};

const LEGACY_SUPERPOWERS_PREFIX_RE = /^super\s*powers?\s*[·•:\-—]?\s*/i;
const LEGACY_SUPERPOWERS_RE = /super\s*powers?/gi;

const LEGACY_BUILTIN_PRESET_IDS = new Set<string>([
  "preset_rigorous_fullstack",
  "preset_lightweight_guard",
  "preset_superpowers_strict",
  "preset_superpowers_default",
]);

function sanitizeLegacySkillAndPresets(snap: AppBootstrapSnapshot, now: number): boolean {
  let migrated = false;
  const defaultBuiltInSkills = createBuiltInPresetSkills(now);
  const defaultBuiltInById = new Map(defaultBuiltInSkills.map((s) => [s.id, s]));

  if (Array.isArray(snap.skills)) {
    let hasBuiltInSkills = false;
    for (const sk of snap.skills) {
      if (!sk || typeof sk !== "object") continue;
      if (typeof sk.name === "string" && /super\s*powers?/i.test(sk.name)) {
        sk.name = sk.name
          .replace(LEGACY_SUPERPOWERS_PREFIX_RE, "")
          .replace(LEGACY_SUPERPOWERS_RE, "")
          .replace(/\s{2,}/g, " ")
          .trim() || "工程规范";
        if (sk.name === "模块化方案规划" || sk.name === "方案规划") sk.name = "模块化架构规划";
        migrated = true;
      }
      if (typeof sk.author === "string" && /super\s*powers?/i.test(sk.author)) {
        sk.author = "内置工程规范";
        migrated = true;
      }
      const isBuiltIn = Boolean(
        sk.isSuperpowerPreset ||
          (typeof sk.id === "string" && (sk.id.startsWith("sk_sp_") || sk.id.startsWith("sk_builtin_"))),
      );
      if (isBuiltIn) {
        hasBuiltInSkills = true;
        if (typeof sk.category === "string" && LEGACY_CATEGORY_RENAMES[sk.category]) {
          sk.category = LEGACY_CATEGORY_RENAMES[sk.category]!;
          migrated = true;
        }
        const tpl = defaultBuiltInById.get(sk.id);
        if (tpl && (!Array.isArray(sk.modelRules) || sk.modelRules.length < 4)) {
          const existingTargets = new Set((sk.modelRules ?? []).map((r) => `${r.targetType}:${r.targetValue}`));
          const nextRules = [...(sk.modelRules ?? [])];
          for (const rule of tpl.modelRules ?? []) {
            const key = `${rule.targetType}:${rule.targetValue}`;
            if (!existingTargets.has(key)) {
              nextRules.push(structuredClone(rule));
              existingTargets.add(key);
              migrated = true;
            }
          }
          sk.modelRules = nextRules;
        }
      }
    }

    if (hasBuiltInSkills) {
      for (const tpl of defaultBuiltInSkills) {
        if (!snap.skills.some((s) => s.id === tpl.id)) {
          snap.skills.push(structuredClone(tpl));
          migrated = true;
        }
      }
    }
  }

  if (Array.isArray(snap.thinkingPresets)) {
    const hasRedundantNone = snap.thinkingPresets.some((p) => p?.id === "preset_none");
    const hasLegacyBuiltIn = snap.thinkingPresets.some(
      (p) =>
        Boolean(p && typeof p === "object") &&
        (LEGACY_BUILTIN_PRESET_IDS.has(p.id) ||
          (p.isBuiltIn === true && p.id !== "preset_all_in") ||
          /super\s*powers?/i.test(String(p.name ?? "")) ||
          p.name === "全栈严谨模式" ||
          p.name === "轻量快反"),
    );

    if (hasLegacyBuiltIn || hasRedundantNone) {
      const [defaultAllIn] = createDefaultThinkingPresets(now);
      const existingAllIn = snap.thinkingPresets.find((p) => p.id === "preset_all_in");
      const customPresets = snap.thinkingPresets.filter(
        (p) =>
          p &&
          typeof p === "object" &&
          p.id !== "preset_none" &&
          p.id !== "preset_all_in" &&
          !LEGACY_BUILTIN_PRESET_IDS.has(p.id) &&
          !p.isBuiltIn &&
          !/super\s*powers?/i.test(String(p.name ?? "")) &&
          p.name !== "全栈严谨模式" &&
          p.name !== "轻量快反",
      );
      snap.thinkingPresets = [
        existingAllIn ?? defaultAllIn!,
        ...customPresets,
      ];
      migrated = true;
    }

    const allIn = snap.thinkingPresets.find((p) => p.id === "preset_all_in");
    if (allIn && allIn.isBuiltIn) {
      const [defaultAllIn] = createDefaultThinkingPresets(now);
      allIn.slotSkillMap ??= {};
      const requiredSlots: Record<string, string | null> = {
        ...defaultAllIn!.slotSkillMap,
        需求构思: "sk_sp_brainstorming",
        完成验证: "sk_sp_verification",
      };
      for (const [slot, skId] of Object.entries(requiredSlots)) {
        if (
          (!(slot in allIn.slotSkillMap) || !allIn.slotSkillMap[slot]) &&
          skId &&
          snap.skills?.some((s) => s.id === skId)
        ) {
          allIn.slotSkillMap[slot] = skId;
          migrated = true;
        }
      }
    }
  }

  if (snap.activeThinkingPresetId === "preset_none") {
    snap.activeThinkingPresetId = null;
    migrated = true;
  } else if (snap.activeThinkingPresetId && LEGACY_BUILTIN_PRESET_IDS.has(snap.activeThinkingPresetId)) {
    snap.activeThinkingPresetId = "preset_all_in";
    migrated = true;
  }
  if (Array.isArray(snap.groups)) {
    for (const grp of snap.groups) {
      if (grp?.thinkingPresetId === "preset_none") {
        grp.thinkingPresetId = null;
        migrated = true;
      } else if (grp?.thinkingPresetId && LEGACY_BUILTIN_PRESET_IDS.has(grp.thinkingPresetId)) {
        grp.thinkingPresetId = "preset_all_in";
        migrated = true;
      }
    }
  }

  return migrated;
}

export function buildDefaultProjectNormDocs(project: Project, now = Date.now()): ProjectNormDoc[] {
  return [
    {
      id: `norm_${project.id}_mem`,
      slot: "项目记忆",
      title: `${project.name} 项目记忆`,
      content: project.sharedMarkdown ?? "",
      alwaysLoad: true,
      order: 0,
      updatedAt: now,
    },
    {
      id: `norm_${project.id}_design`,
      slot: "设计规范",
      title: `${project.name} 设计规范`,
      content: "",
      alwaysLoad: true,
      order: 1,
      updatedAt: now,
    },
  ];
}

function localizeCoreWorkflowDescriptions(workflows: CoreWorkflowRhythm[]): boolean {
  let changed = false;
  for (const wf of workflows) {
    if (!wf || typeof wf.description !== "string") continue;
    const next = wf.description
      .replace(/\bTDD\b/g, "测试先行")
      .replace(/\bSDD\b/g, "规格先行");
    if (next !== wf.description) {
      wf.description = next;
      changed = true;
    }
  }
  return changed;
}

function cleanLegacyChorusLines(text: string): string {
  if (!text.includes(".harness3/workbench") && !text.includes(".chorus-file.json")) {
    return text;
  }
  const filtered = text
    .split(/\r?\n/)
    .filter((line) => !line.includes(".harness3/workbench") && !line.includes(".chorus-file.json"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return filtered;
}

export function stripLegacyChorusWorkspaceRefs(snap: AppBootstrapSnapshot): boolean {
  let changed = false;

  if (Array.isArray(snap.bots)) {
    for (const bot of snap.bots) {
      if (!bot || typeof bot !== "object") continue;
      if (typeof bot.memoryGeneral === "string") {
        const cleaned = cleanLegacyChorusLines(bot.memoryGeneral);
        if (cleaned !== bot.memoryGeneral) {
          bot.memoryGeneral = cleaned;
          changed = true;
        }
      }
      const botWithRules = bot as unknown as { memoryRules?: unknown };
      if (typeof botWithRules.memoryRules === "string") {
        const cleaned = cleanLegacyChorusLines(botWithRules.memoryRules);
        if (cleaned !== botWithRules.memoryRules) {
          botWithRules.memoryRules = cleaned;
          changed = true;
        }
      }
      if (typeof bot.memoryOwnerPrivate === "string") {
        const cleaned = cleanLegacyChorusLines(bot.memoryOwnerPrivate);
        if (cleaned !== bot.memoryOwnerPrivate) {
          bot.memoryOwnerPrivate = cleaned;
          changed = true;
        }
      }
    }
  }

  if (Array.isArray(snap.projects)) {
    for (const project of snap.projects) {
      if (!project || typeof project !== "object" || !Array.isArray(project.normDocs)) continue;
      for (const doc of project.normDocs) {
        if (!doc || typeof doc !== "object" || typeof doc.content !== "string") continue;
        const cleaned = cleanLegacyChorusLines(doc.content);
        if (cleaned !== doc.content) {
          doc.content = cleaned;
          changed = true;
        }
      }
    }
  }

  return changed;
}

function normalizeSnapshotEntities(snap: AppBootstrapSnapshot, dataDir: string): boolean {
  const now = Date.now();
  if (Array.isArray(snap.friends)) {
    for (const f of snap.friends) {
      if (!f || typeof f !== "object") continue;
      const valid = typeof f.status === "string" && VALID_FRIEND_STATUSES.has(f.status) ? f.status : undefined;
      f.status = valid || ((f as { online?: boolean }).online ? "online" : "offline");
    }
  }

  const migratedPresetsOrSkills = sanitizeLegacySkillAndPresets(snap, now);

  if (hasLegacyFakeAaScores(snap.models)) {
    snap.models = buildBundledAaModels(dataDir, { getSnapshot: () => snap }, snap.models ?? []);
  }

  if (!Array.isArray(snap.coreWorkflows) || snap.coreWorkflows.length === 0) {
    snap.coreWorkflows = createDefaultCoreWorkflows(now);
  }
  localizeCoreWorkflowDescriptions(snap.coreWorkflows);

  if (Array.isArray(snap.projects)) {
    for (const project of snap.projects) {
      if (!project || typeof project !== "object") continue;
      if (!Array.isArray(project.normDocs) || project.normDocs.length === 0) {
        project.normDocs = buildDefaultProjectNormDocs(project, project.updatedAt || now);
      }
    }
  }

  if (Array.isArray(snap.groups)) {
    for (const group of snap.groups) {
      if (!group || typeof group !== "object") continue;
      if (!group.recipientRouting) {
        group.recipientRouting = group.defaultResponder?.kind === "auto" ? "auto" : "by_member";
      }
    }
  }

  if (!Array.isArray(snap.moduleRouting) || snap.moduleRouting.length === 0) {
    snap.moduleRouting = createDefaultModuleRouting();
  }

  snap.mcpServers ??= [];
  for (const preset of createBuiltInMcpPresets()) {
    const exists = snap.mcpServers.some(
      (m) => m && (m.id === preset.id || m.name.toLowerCase() === preset.name.toLowerCase()),
    );
    if (!exists) {
      snap.mcpServers.push({ ...preset });
    }
  }

  snap.modelDomainPrefs = sanitizeModelDomainPrefs(snap.modelDomainPrefs, now);

  if (Array.isArray(snap.miniApps)) {
    for (const app of snap.miniApps) {
      if (!app || typeof app !== "object") continue;
      app.appKind = inferMiniAppKind(app);
      app.iconMode = app.iconMode === "preset" ? "preset" : "auto";
      const perms = normalizeMiniAppPermissions(app);
      app.permissions = perms;
      app.readDefaultAllow = perms.readDefaultAllow;
      app.writeRequiresConfirmCard = perms.writeRequiresConfirm;
      if (Array.isArray(app.automations)) {
        app.automations = app.automations
          .filter((a): a is MiniAppAutomation => Boolean(a && typeof a === "object" && typeof a.id === "string"))
          .map((a) => ({
            id: a.id,
            name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : "未命名自动化",
            trigger: a.trigger === "schedule" ? "schedule" : "manual",
            ...(typeof a.schedule === "string" && a.schedule.trim() ? { schedule: a.schedule.trim() } : {}),
            prompt: typeof a.prompt === "string" ? a.prompt : "",
            enabled: typeof a.enabled === "boolean" ? a.enabled : true,
            ...(typeof a.targetThreadId === "string" && a.targetThreadId.trim()
              ? { targetThreadId: a.targetThreadId.trim() }
              : {}),
            ...(typeof a.lastRunAt === "number" ? { lastRunAt: a.lastRunAt } : {}),
            ...(a.lastStatus === "ok" || a.lastStatus === "error" || a.lastStatus === "running"
              ? { lastStatus: a.lastStatus }
              : {}),
            ...(typeof a.lastSummary === "string" ? { lastSummary: a.lastSummary } : {}),
          }));
      } else {
        app.automations = [];
      }
    }
  }

  let cleanedDocs = false;
  if (Array.isArray(snap.docs)) {
    const myId = snap.me?.id;
    for (const doc of snap.docs) {
      if (!doc || typeof doc !== "object") continue;
      const isOwnedByMe = doc.ownerId === "me" || (Boolean(myId) && doc.ownerId === myId);
      if (isOwnedByMe && (doc.sharedByName || doc.sharedByFriendId)) {
        delete doc.sharedByName;
        delete doc.sharedByFriendId;
        cleanedDocs = true;
      }
      if (
        doc.kind === "doc" &&
        Boolean((doc as { pdfUrl?: unknown }).pdfUrl) &&
        (!doc.content || !doc.content.trim())
      ) {
        doc.kind = "pdf";
        cleanedDocs = true;
      }
    }
  }

  snap.taskLines ??= [];
  snap.inbox ??= [];
  snap.wakeups ??= [];
  snap.docCategories = Array.isArray(snap.docCategories)
    ? Array.from(
        new Set(
          snap.docCategories
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x) => x.trim()),
        ),
      )
    : [];
  return migratedPresetsOrSkills || cleanedDocs;
}

function externalizeSnapshotAvatars(snap: AppBootstrapSnapshot, dataDir: string): boolean {
  let changed = false;
  const rewrite = (raw: string | null | undefined): string | null | undefined => {
    const next = externalizeInlineAvatar(dataDir, raw);
    if (next !== raw) changed = true;
    return next;
  };

  if (snap.me && typeof snap.me === "object" && typeof snap.me.avatarUrl === "string") {
    snap.me.avatarUrl = rewrite(snap.me.avatarUrl) ?? null;
  }
  if (Array.isArray(snap.friends)) {
    for (const f of snap.friends) {
      if (f && typeof f === "object" && typeof f.avatarUrl === "string") {
        f.avatarUrl = rewrite(f.avatarUrl) ?? null;
      }
    }
  }
  if (Array.isArray(snap.bots)) {
    for (const b of snap.bots) {
      if (b && typeof b === "object" && typeof b.avatarUrl === "string") {
        b.avatarUrl = rewrite(b.avatarUrl) ?? null;
      }
    }
  }
  if (Array.isArray(snap.threads)) {
    for (const t of snap.threads) {
      const tWithAvatar = t as unknown as { avatarUrl?: string | null; readReceipts?: unknown };
      if (tWithAvatar && typeof tWithAvatar === "object") {
        if (typeof tWithAvatar.avatarUrl === "string") {
          tWithAvatar.avatarUrl = rewrite(tWithAvatar.avatarUrl) ?? null;
        }
        const rawReceipts = tWithAvatar.readReceipts;
        if (rawReceipts && typeof rawReceipts === "object") {
          const receiptList = Array.isArray(rawReceipts)
            ? rawReceipts
            : Object.values(rawReceipts as Record<string, unknown>);
          for (const r of receiptList) {
            if (!r || typeof r !== "object") continue;
            const rec = r as { avatar?: string | null; avatarUrl?: string | null };
            if (typeof rec.avatar === "string") {
              rec.avatar = rewrite(rec.avatar) ?? null;
            }
            if (typeof rec.avatarUrl === "string") {
              rec.avatarUrl = rewrite(rec.avatarUrl) ?? null;
            }
          }
        }
      }
    }
  }
  if (Array.isArray(snap.groups)) {
    for (const g of snap.groups) {
      const gWithAvatar = g as unknown as { avatarUrl?: string | null };
      if (gWithAvatar && typeof gWithAvatar === "object" && typeof gWithAvatar.avatarUrl === "string") {
        gWithAvatar.avatarUrl = rewrite(gWithAvatar.avatarUrl) ?? null;
      }
    }
  }
  if (Array.isArray(snap.inbox)) {
    for (const item of snap.inbox) {
      const iWithAvatar = item as unknown as { fromAvatarUrl?: string | null; avatarUrl?: string | null };
      if (iWithAvatar && typeof iWithAvatar === "object") {
        if (typeof iWithAvatar.fromAvatarUrl === "string") {
          iWithAvatar.fromAvatarUrl = rewrite(iWithAvatar.fromAvatarUrl) ?? null;
        }
        if (typeof iWithAvatar.avatarUrl === "string") {
          iWithAvatar.avatarUrl = rewrite(iWithAvatar.avatarUrl) ?? null;
        }
      }
    }
  }
  if (snap.messagesByThread && typeof snap.messagesByThread === "object") {
    for (const msgs of Object.values(snap.messagesByThread)) {
      if (!Array.isArray(msgs)) continue;
      for (const m of msgs) {
        if (!m || typeof m !== "object") continue;
        if (typeof m.senderAvatarUrl === "string") {
          m.senderAvatarUrl = rewrite(m.senderAvatarUrl) ?? null;
        }
        const mWithAvatar = m as unknown as { avatarUrl?: string | null };
        if (typeof mWithAvatar.avatarUrl === "string") {
          mWithAvatar.avatarUrl = rewrite(mWithAvatar.avatarUrl) ?? null;
        }
      }
    }
  }
  return changed;
}

function safeParseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function pruneOrphanedNeedsYou(snap: AppBootstrapSnapshot): boolean {
  if (!Array.isArray(snap.needsYou) || snap.needsYou.length === 0) return false;
  const threadIds = new Set((snap.threads ?? []).map((t) => t.id));
  const actionCardStatusById = new Map<string, string>();
  for (const msgs of Object.values(snap.messagesByThread ?? {})) {
    if (!Array.isArray(msgs)) continue;
    for (const m of msgs) {
      if (m?.actionCard?.id) {
        actionCardStatusById.set(m.actionCard.id, m.actionCard.status);
      }
    }
  }
  const taskLineById = new Map<string, TaskLineItem>();
  for (const tl of snap.taskLines ?? []) {
    if (tl?.id) taskLineById.set(tl.id, tl);
  }

  const prevLen = snap.needsYou.length;
  snap.needsYou = snap.needsYou.filter((item) => {
    if (!item || typeof item !== "object") return false;
    if (!item.threadId || !threadIds.has(item.threadId)) return false;
    if (item.actionCardId) {
      const cardStatus = actionCardStatusById.get(item.actionCardId);
      if (!cardStatus || cardStatus !== "pending") return false;
    }
    if (item.taskLineId) {
      const tl = taskLineById.get(item.taskLineId);
      if (!tl) return false;
      if (item.kind === "blind_pick") {
        // Keep blind_pick actionable after the taskLine finishes until a winner is selected
        if (tl.status === "failed") return false;
        if (tl.status === "done" && tl.liveTaskCard?.blindResult?.winnerWorkerId) return false;
      } else if (tl.status === "done" || tl.status === "failed") {
        return false;
      }
    }
    return true;
  });
  return snap.needsYou.length !== prevLen;
}

const ENTITY_COLLECTIONS = [
  "friends", "projects", "bots", "groups", "threads", "needsYou", "taskLines",
  "reviewDiffs", "artifacts", "processes", "docs", "mountedFolders",
  "miniApps", "routines", "skills", "thinkingPresets", "workflows", "mcpServers", "models", "inbox", "wakeups",
] as const;

/** A write reached a ThreePaceStore after close() (e.g. a late timer / stream callback). */
export class StoreClosedError extends Error {
  readonly code = "STORE_CLOSED";
  constructor(reason: string) {
    super(`store is closed (write "${reason}" after close)`);
    this.name = "StoreClosedError";
  }
}

export interface PendingCardOp {
  kind:
    | "file_share_grant"
    | "mini_app_write"
    | "project_policy_override"
    | "bot_call_override"
    | "permission_block"
    | "os_control_exec"
    | "execution_plan_resume";
  docId?: string;
  targetKind?: "friend" | "project";
  targetId?: string;
  targetName?: string;
  access?: "read" | "write";
  appId?: string;
  botId?: string;
  callerUserId?: string;
  projectId?: string | null;
  blockedCode?: "BOT_CALL_POLICY" | "PROJECT_CONTENT_POLICY" | "FILE_ACCESS_REQUIRED" | "LOGIN_REQUIRED";
  blockedSurface?:
    | "chat"
    | "read"
    | "doc_write"
    | "sheet_write"
    | "shell"
    | "mini_app_read"
    | "mini_app_write"
    | "browser"
    | "os_control";
  blockedProjectAction?: "doc_edit" | "sheet_write" | "mini_app_write" | "export" | "external_share";
  requiredAccess?: "read" | "write";
  resumeSheetCenter?: boolean;
  selectionLabel?: string;
  legacyWorkflowId?: string | null;
  legacyWorkflowStepIndex?: number;
  parentTaskLineId?: string | null;
  taskStepId?: string | null;
  handoffDepth?: number;
  senderUserId?: string;
  summary: string;
}

export interface StoreHelpers {
  emitMessage: (message: Message) => void;
  saveReviewSheets: (reviewId: string, sheets: SheetTab[]) => void;
  getReviewSheets: (reviewId: string) => SheetTab[] | null;
  saveCardOp: (cardId: string, op: PendingCardOp) => void;
  popCardOp: (cardId: string) => PendingCardOp | null;
  /** Track 0: attaches actor/force/review metadata to the version written for `docId` (or all docs when omitted). */
  setVersionMeta: (meta: VersionMeta, docId?: string) => void;
  /** Track 0: pre-allocates the id of the version that will be written for `docId` in this mutate (forces a version). */
  allocateVersionId: (docId: string, meta?: Omit<VersionMeta, "versionId">) => string;
  /** Track 0: stages docs (already removed from snap.docs by the caller) into the 30-day trash in the same transaction. */
  trashDocs: (entries: TrashStage[]) => void;
  /** Track 0: stages trash rows to delete (docs restored into snap.docs by the caller). */
  untrashDocs: (docIds: string[]) => void;
  /** Track 0: stages legacy-archive provenance rows; written in the same transaction as the docs. */
  recordProvenance: (rows: ProvenanceRow[]) => void;
  /** kv_state write committed in the SAME transaction as this mutate (unlike store.setKv). */
  setKv: (key: string, value: unknown) => void;
  /** Track 0: true when the vault (versions/trash) is available. */
  vaultEnabled: boolean;
  /**
   * Track 0: writes a version for the doc's last COMMITTED body (i.e. before this mutate's edits) if it is not
   * versioned yet, and returns that version id (null when the vault is unavailable or the doc is new).
   */
  checkpointDoc: (docId: string, reason?: string) => string | null;
}

export function resolveDataDir(explicitDir?: string): string {
  return explicitDir || process.env.THREE_PACE_HOME || path.join(os.homedir(), ".3pace");
}

export interface StorePersistenceStats {
  lastEntitiesWritten: number;
  lastEntitiesDeleted: number;
  lastMessagesWritten: number;
  lastMessagesDeleted: number;
  lastKvWritten: number;
  totalDifferentialCommits: number;
  totalFullCommits: number;
}

function isSameBotMessage(a: Message, b: Message): boolean {
  if (a.senderBotId && b.senderBotId) {
    return (
      a.senderBotId === b.senderBotId ||
      a.senderBotId.endsWith(`:${b.senderBotId}`) ||
      b.senderBotId.endsWith(`:${a.senderBotId}`)
    );
  }
  const nameA = (a.senderName || "").trim().toLowerCase();
  const nameB = (b.senderName || "").trim().toLowerCase();
  return Boolean(nameA && nameB && nameA === nameB);
}

function sweepRunningToolCallsOnMessage(msg: Message, now: number): boolean {
  const m = msg as Message & { toolCalls?: Array<{ status?: string; finishedAt?: number }> };
  if (!Array.isArray(m.toolCalls) || m.toolCalls.length === 0) return false;
  let changed = false;
  for (const tc of m.toolCalls) {
    if (tc && tc.status === "running") {
      tc.status = "done";
      if (tc.finishedAt === undefined) tc.finishedAt = now;
      changed = true;
    }
  }
  return changed;
}

export interface InterruptedWorkflowResumeItem {
  threadId: string;
  messageId: string;
  botId: string;
  title: string;
  completedSteps: string[];
  pendingSteps: string[];
}

const INTERRUPTED_WORKFLOW_RESUME_WINDOW_MS = 30 * 60_000;

/**
 * Detect active local-bot workflows interrupted within the last 30 minutes before boot cleanup
 * settles their `liveTaskCard.phase` from `"running"` to `"cancelled"`.
 * Deduplicated per `(threadId, botId)`, keeping the latest message per bot/thread.
 */
export function collectRecentlyInterruptedWorkflowsOnBoot(
  snap: AppBootstrapSnapshot,
  now = Date.now(),
): InterruptedWorkflowResumeItem[] {
  const byThread = snap.messagesByThread;
  if (!byThread || typeof byThread !== "object") return [];

  const botsById = new Map<string, Bot>();
  for (const bot of snap.bots ?? []) {
    if (bot && typeof bot.id === "string") {
      botsById.set(bot.id, bot);
    }
  }

  const latestByThreadBot = new Map<string, { ts: number; item: InterruptedWorkflowResumeItem }>();

  for (const threadId of Object.keys(byThread)) {
    const list = byThread[threadId];
    if (!Array.isArray(list) || list.length === 0) continue;

    for (const msg of list) {
      if (!msg || typeof msg.id !== "string") continue;
      const card = msg.liveTaskCard;
      if (!card || card.phase !== "running") continue;

      // Workflow-net runs and persisted loops have their own dedicated startup resumers.
      if (typeof card.taskLineId === "string" && card.taskLineId.startsWith("tl_wf_")) continue;
      if (
        card.loopState &&
        (card.loopState.status === "running" || card.loopState.interruptedByRestart === true)
      ) {
        continue;
      }

      const lastActiveAt = card.updatedAt || msg.createdAt || 0;
      if (lastActiveAt <= 0 || now - lastActiveAt > INTERRUPTED_WORKFLOW_RESUME_WINDOW_MS) {
        continue;
      }

      const trimmedText = (msg.text ?? "").trim();
      if (trimmedText.includes("已手动停止")) continue;

      const steps = Array.isArray(card.steps) ? card.steps : [];
      const hasUnfinishedSteps = steps.length > 0 && steps.some((s) => s.status !== "done");
      const lacksRealOutput = !trimmedText || trimmedText === (card.title ?? "").trim();
      if (!hasUnfinishedSteps && !lacksRealOutput) continue;

      const botId = (msg.senderBotId || card.leadBotId || "").trim();
      if (!botId) continue;
      const bot = botsById.get(botId);
      if (!bot || bot.isRemoteFriendBot === true) continue;

      const completedSteps = steps
        .filter((s) => s.status === "done")
        .map((s) => (s.title || s.id || "").trim())
        .filter(Boolean);
      const pendingSteps = steps
        .filter((s) => s.status !== "done")
        .map((s) => (s.title || s.id || "").trim())
        .filter(Boolean);
      const title = (card.title || "").trim() || "未命名工作流";

      const key = `${threadId}::${botId}`;
      const prev = latestByThreadBot.get(key);
      if (!prev || lastActiveAt >= prev.ts) {
        latestByThreadBot.set(key, {
          ts: lastActiveAt,
          item: {
            threadId,
            messageId: msg.id,
            botId,
            title,
            completedSteps,
            pendingSteps,
          },
        });
      }
    }
  }

  return Array.from(latestByThreadBot.values()).map((entry) => entry.item);
}

/**
 * Settle a stale `liveTaskCard` whose `phase === "running"` on boot or idle sweep.
 *
 * - Never stamp an interrupted/unfinished task (any step !== "done") or a card lacking real
 *   final output text (`!text.trim()` or `text.trim() === card.title.trim()`) as `"completed"`.
 * - Instead mark it `"cancelled"`, preserve its original `updatedAt`, and revert any `"running"`
 *   step to `"pending"` (or `"failed"` when explicitly marked `"已手动停止"`), leaving `"done"`
 *   steps intact.
 * - Only mark `"completed"` when ALL steps are already `"done"` AND real final output exists.
 */
export function settleStaleRunningLiveTaskCard(
  msg: Message,
  now: number,
): LiveTaskCardPayload | null {
  const card = msg.liveTaskCard;
  if (!card || card.phase !== "running") return null;
  const trimmedText = (msg.text ?? "").trim();
  const isStopped = trimmedText.includes("已手动停止");
  const hasUnfinishedSteps =
    Array.isArray(card.steps) &&
    card.steps.length > 0 &&
    card.steps.some((s) => s.status !== "done");
  const lacksRealOutput = !trimmedText || trimmedText === (card.title ?? "").trim();

  if (isStopped || hasUnfinishedSteps || lacksRealOutput) {
    const nextUpdatedAt = card.updatedAt ?? msg.createdAt ?? now;
    const runningStepNextStatus = isStopped ? ("failed" as const) : ("pending" as const);
    return {
      ...card,
      phase: "cancelled",
      updatedAt: nextUpdatedAt,
      steps: (card.steps ?? []).map((s) =>
        s.status === "running"
          ? {
              ...s,
              status: runningStepNextStatus,
              ...(isStopped ? { completedAt: s.completedAt ?? nextUpdatedAt } : {}),
            }
          : s,
      ),
    };
  }

  return {
    ...card,
    phase: "completed",
    updatedAt: now,
    steps: card.steps ?? [],
  };
}

/**
 * Boot cleanup for stale empty `p2p_live_*` streaming placeholders and duplicate `p2p_live_*`
 * messages sitting right before a real bot reply from the same bot within 60 seconds.
 */
export function cleanupStaleP2pLiveMessages(snap: AppBootstrapSnapshot): boolean {
  let changed = false;
  const byThread = snap.messagesByThread;
  if (!byThread || typeof byThread !== "object") return false;
  const now = Date.now();

  for (const threadId of Object.keys(byThread)) {
    const list = byThread[threadId];
    if (!Array.isArray(list) || list.length === 0) continue;

    const toRemove = new Set<string>();
    for (let i = 0; i < list.length; i += 1) {
      const m = list[i] as Message & { streaming?: boolean };
      if (!m || typeof m.id !== "string" || !m.id.startsWith("p2p_live_")) continue;

      const isEmpty = !(m.text || "").trim();
      const isStreaming = m.streaming === true;

      if (isEmpty && (isStreaming || (!m.attachments?.length && !m.actionCard))) {
        toRemove.add(m.id);
        continue;
      }

      // Check if a real bot reply from the same bot exists within 60 seconds (before or after)
      const hasNearbyRealReply = list.some((other, j) => {
        if (j === i || !other || typeof other.id !== "string") return false;
        if (other.id.startsWith("p2p_live_")) return false;
        if (other.role !== "bot" || other.isRemoteFriend === true) return false;
        if (!isSameBotMessage(m, other)) return false;
        const deltaMs = Math.abs((other.createdAt ?? 0) - (m.createdAt ?? 0));
        return deltaMs <= 60_000;
      });
      if (hasNearbyRealReply) {
        toRemove.add(m.id);
        continue;
      }

      if (isStreaming || m.liveTaskCard?.phase === "running") {
        m.streaming = false;
        const settledCard = settleStaleRunningLiveTaskCard(m, now);
        if (settledCard) {
          m.liveTaskCard = settledCard;
        }
        changed = true;
      }
      if (sweepRunningToolCallsOnMessage(m, now)) {
        changed = true;
      }
    }

    if (toRemove.size > 0) {
      byThread[threadId] = list.filter((m) => !toRemove.has(m.id));
      changed = true;
    }
  }

  return changed;
}

const EPHEMERAL_THREAD_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Boot cleanup for leftover ephemeral read-only threads older than 12 hours.
 */
export function cleanupStaleEphemeralThreadsOnBoot(snap: AppBootstrapSnapshot, now = Date.now()): boolean {
  if (!Array.isArray(snap.threads) || snap.threads.length === 0) return false;
  const staleIds = new Set<string>();
  for (const t of snap.threads) {
    if (!t || t.ephemeral !== true) continue;
    const lastAt = typeof t.lastMessageAt === "number" && Number.isFinite(t.lastMessageAt) ? t.lastMessageAt : 0;
    if (now - lastAt > EPHEMERAL_THREAD_TTL_MS) {
      staleIds.add(t.id);
    }
  }
  if (staleIds.size === 0) return false;
  snap.threads = snap.threads.filter((t) => !staleIds.has(t.id));
  if (snap.messagesByThread && typeof snap.messagesByThread === "object") {
    for (const id of staleIds) {
      delete snap.messagesByThread[id];
    }
  }
  return true;
}

/**
 * Boot cleanup for historical stuck `liveTaskCard.phase === "running"` (when not streaming)
 * and completely empty ghost bot messages.
 */
export function cleanupHistoricalMessagesOnBoot(snap: AppBootstrapSnapshot): boolean {
  let changed = false;
  const byThread = snap.messagesByThread;
  if (!byThread || typeof byThread !== "object") return false;
  const now = Date.now();

  for (const threadId of Object.keys(byThread)) {
    const list = byThread[threadId];
    if (!Array.isArray(list) || list.length === 0) continue;

    const toRemove = new Set<string>();
    for (const raw of list) {
      const m = raw as Message & { streaming?: boolean };
      if (!m || typeof m.id !== "string") continue;

      if (m.streaming !== true && m.liveTaskCard?.phase === "running") {
        const settledCard = settleStaleRunningLiveTaskCard(m, now);
        if (settledCard) {
          m.liveTaskCard = settledCard;
          changed = true;
        }
      }
      if (m.streaming !== true && sweepRunningToolCallsOnMessage(m, now)) {
        changed = true;
      }

      if (
        m.role === "bot" &&
        !(m.text || "").trim() &&
        !m.actionCard &&
        !(m.attachments && m.attachments.length > 0) &&
        !m.liveTaskCard
      ) {
        toRemove.add(m.id);
      }
    }

    if (toRemove.size > 0) {
      byThread[threadId] = list.filter((m) => !toRemove.has(m.id));
      changed = true;
    }
  }

  return changed;
}

/** A first v1→v2 media write while the original v1 body cannot be checkpointed (version store unavailable). */
export class MediaCheckpointUnavailableError extends Error {
  readonly status = 503;
  readonly statusCode = 503;
  readonly code = "MEDIA_CHECKPOINT_UNAVAILABLE";
  constructor(title: string) {
    super(`版本库不可用，无法为《${title}》保存原始 v1 分镜检查点，已拒绝转换为 v2（原内容未改动）`);
    this.name = "MediaCheckpointUnavailableError";
  }
}

/** A first legacy → deck slide write while the original cannot be checkpointed (version store unavailable). */
export class SlideCheckpointUnavailableError extends Error {
  readonly status = 503;
  readonly statusCode = 503;
  readonly code = "SLIDE_CHECKPOINT_UNAVAILABLE";
  constructor(title: string) {
    super(`版本库不可用，无法为《${title}》保存旧版幻灯片检查点，已拒绝升级（原内容未改动）`);
    this.name = "SlideCheckpointUnavailableError";
  }
}

/** A legacy slide doc the deck model cannot hold losslessly: every legacy → deck write is refused (original kept). */
export class SlideMigrationLossyError extends Error {
  readonly status = 409;
  readonly statusCode = 409;
  readonly code = "SLIDE_MIGRATION_LOSSY";
  constructor(
    title: string,
    readonly losses: string[],
  ) {
    super(`旧版幻灯片《${title}》无法无损升级（${losses.join("；")}），已保留原稿并拒绝写入新格式`);
    this.name = "SlideMigrationLossyError";
  }
}

export class ThreePaceStore {
  public readonly dataDir: string;
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private snapshot: AppBootstrapSnapshot;
  private readonly listeners = new Set<(event: ServerEvent) => void>();
  private lastEntityJsonByKey = new Map<string, string>();
  private lastMessageJsonById = new Map<string, string>();
  private lastKvJsonByKey = new Map<string, string>();
  private lastMiniAppStateCache = new Map<
    string,
    {
      stateDataRef: unknown;
      stateUpdatedAt: number | undefined;
      metaSig: string;
      fullSig: string;
    }
  >();
  private persistCacheValid = false;
  private closed = false;
  private readonly closeListeners = new Set<() => void>();
  /** Track 0 doc vault (null when the v1 migration was aborted, e.g. backup failed). */
  public readonly vault: DocVault | null = null;
  private schemaVersion = 0;
  private vaultTimers: Array<ReturnType<typeof setTimeout>> = [];
  private snapshotBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSnapshotEvent: ServerEvent | null = null;
  private static readonly SNAPSHOT_COALESCE_MS = 250;
  private pendingVaultEvents: ServerEvent[] = [];
  private interruptedWorkflowsToResume: Array<{
    threadId: string;
    messageId: string;
    botId: string;
    title: string;
    completedSteps: string[];
    pendingSteps: string[];
  }> = [];
  private persistenceStats: StorePersistenceStats = {
    lastEntitiesWritten: 0,
    lastEntitiesDeleted: 0,
    lastMessagesWritten: 0,
    lastMessagesDeleted: 0,
    lastKvWritten: 0,
    totalDifferentialCommits: 0,
    totalFullCommits: 0,
  };

  constructor(explicitDataDir?: string) {
    this.dataDir = resolveDataDir(explicitDataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.dbPath = path.join(this.dataDir, "3pace.db");
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS kv_state (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS entities (collection TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (collection, id));
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL, data_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, position, created_at);
      CREATE TABLE IF NOT EXISTS review_snapshots (review_id TEXT PRIMARY KEY, before_sheets_json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS card_pending_ops (card_id TEXT PRIMARY KEY, op_json TEXT NOT NULL, created_at INTEGER NOT NULL);
    `);

    const seededRow = this.db.prepare("SELECT value_json FROM kv_state WHERE key = 'seeded_v1'").get() as { value_json: string } | undefined;

    // Track 0: additive schema v1 (versions / trash / objects / FTS). Existing user DBs are backed up first.
    const migration = migrateVault(this.db, this.dataDir, { backupExisting: Boolean(seededRow) });
    this.schemaVersion = migration.version;
    if (migration.version >= 1) {
      this.vault = new DocVault(this.db, this.dataDir, {
        ftsAvailable: migration.ftsAvailable,
        getDocs: () => this.snapshot?.docs ?? [],
      });
      if (!migration.ftsAvailable) {
        try {
          this.setKv("vault_fts_unavailable", { at: Date.now() });
        } catch {
          // non-fatal
        }
      }
    }
    if (!seededRow) {
      const initial = createInitialSeed(this.dataDir);
      normalizeSnapshotEntities(initial.snapshot, this.dataDir);
      externalizeSnapshotAvatars(initial.snapshot, this.dataDir);
      this.snapshot = initial.snapshot;
      this.persistFullSnapshot(initial.snapshot, initial.reviewSheetSnapshots);
      this.bindSeedReviewBaselines(initial.reviewSheetSnapshots);
    } else {
      this.snapshot = this.loadFromSqlite();
      // Boot migration: clear stale legacy solo+requirePlanApproval on groups with no workflow configured
      let clearedStaleGroupApproval = false;
      for (const grp of this.snapshot.groups ?? []) {
        const grpAny = grp as unknown as { activeWorkflowNetId?: string | null };
        if (
          (!grp.workflowTopMode || grp.workflowTopMode === "none") &&
          !grp.activeWorkflowId &&
          !grpAny.activeWorkflowNetId &&
          grp.workflowMode === "solo" &&
          grp.requirePlanApproval === true
        ) {
          grp.requirePlanApproval = false;
          grp.workflowMode = "chat";
          grp.workflowTopMode = "none";
          clearedStaleGroupApproval = true;
        }
      }
      const cleanedP2pLive = cleanupStaleP2pLiveMessages(this.snapshot);
      this.interruptedWorkflowsToResume = collectRecentlyInterruptedWorkflowsOnBoot(this.snapshot);
      const cleanedHistorical = cleanupHistoricalMessagesOnBoot(this.snapshot);
      const cleanedEphemeral = cleanupStaleEphemeralThreadsOnBoot(this.snapshot);
      // Boot recovery: no local AI runner is alive right after loading from disk, so clear any
      // leftover busy / accepted ghost state on local bots (preserve waiting_approval).
      let clearedGhostBusyBots = false;
      for (const bot of this.snapshot.bots ?? []) {
        if (bot.isRemoteFriendBot) continue;
        if (bot.turnPhase === "waiting_approval") continue;
        if (
          bot.busy === true ||
          bot.turnPhase === "accepted" ||
          bot.turnPhase === "starting" ||
          bot.turnPhase === "thinking" ||
          bot.turnPhase === "queued"
        ) {
          bot.busy = false;
          bot.turnPhase = "idle";
          bot.activeThreadId = null;
          bot.currentActivity = null;
          clearedGhostBusyBots = true;
        }
      }
      if (clearedStaleGroupApproval || cleanedP2pLive || cleanedHistorical || cleanedEphemeral || clearedGhostBusyBots) {
        this.persistFullSnapshot(this.snapshot);
      }
    }

    this.vault?.primeSignatures(this.snapshot.docs ?? []);
    this.pendingVaultEvents = [];
    this.scheduleVaultMaintenance();

    // Boot maintenance: truncate WAL and asynchronously VACUUM if DB file is bloated (> 16 MB)
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // ignore checkpoint error on boot
    }
    try {
      const dbSize = fs.statSync(this.dbPath).size;
      if (dbSize > 16 * 1024 * 1024) {
        setImmediate(() => {
          if (this.closed) return;
          try {
            this.db.exec("VACUUM;");
            this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
          } catch {
            // ignore vacuum error if db is busy or closed
          }
        });
      }
    } catch {
      // ignore stat error
    }
  }

  public getSchemaVersion(): number {
    return this.schemaVersion;
  }

  public peekInterruptedWorkflowsToResume(): readonly InterruptedWorkflowResumeItem[] {
    return this.interruptedWorkflowsToResume;
  }

  public consumeInterruptedWorkflowsToResume(): InterruptedWorkflowResumeItem[] {
    const items = this.interruptedWorkflowsToResume;
    this.interruptedWorkflowsToResume = [];
    return items;
  }

  /** Baseline backfill (batched, async) + periodic trash purge / object GC. Timers never keep the process alive. */
  private scheduleVaultMaintenance(): void {
    const vault = this.vault;
    if (!vault) return;
    const backfillBatch = () => {
      if (this.closed) return;
      try {
        const written = vault.runBaselineBackfill(50);
        if (written > 0) {
          const t = setTimeout(backfillBatch, 0);
          t.unref?.();
          this.vaultTimers.push(t);
          return;
        }
      } catch (err) {
        console.error("[vault] baseline backfill failed:", err);
        return;
      }
      try {
        this.reconcileVault();
      } catch (err) {
        console.error("[vault] reconcile failed:", err);
      }
    };
    const first = setTimeout(backfillBatch, 0);
    first.unref?.();
    this.vaultTimers.push(first);
    const maintain = () => {
      if (this.closed) return;
      try {
        this.purgeExpiredTrash(Date.now());
      } catch (err) {
        console.error("[vault] trash purge failed:", err);
      }
    };
    const boot = setTimeout(maintain, 30_000);
    boot.unref?.();
    const interval = setInterval(maintain, 6 * 60 * 60 * 1000);
    interval.unref?.();
    this.vaultTimers.push(boot, interval);
  }

  /** Versions bodies changed outside the vault and rebuilds stale / missing FTS rows (see DocVault.reconcile). */
  public reconcileVault(): { versioned: string[]; reindexed: string[]; removed: string[] } {
    if (!this.vault) return { versioned: [], reindexed: [], removed: [] };
    const out = this.vault.reconcile(this.snapshot.docs ?? []);
    for (const event of out.events) this.broadcast(event);
    return { versioned: out.versioned, reindexed: out.reindexed, removed: out.removed };
  }

  /** Permanently purges expired trash rows, unreferenced cold objects and attachment files nothing uses any more. */
  public purgeExpiredTrash(now = Date.now()): { purged: string[]; objectsRemoved: number; attachmentsRemoved: string[] } {
    if (!this.vault) return { purged: [], objectsRemoved: 0, attachmentsRemoved: [] };
    const live = new Set((this.snapshot.docs ?? []).map((d) => d.id));
    return this.vault.purgeExpired(now, live, (candidates) => this.reclaimAttachments(candidates));
  }

  /** Owner-confirmed immediate purge of one trash group (attachments reclaimed by reference). */
  public purgeTrashGroup(docId: string): { purged: string[]; attachmentsRemoved: string[] } {
    if (!this.vault) return { purged: [], attachmentsRemoved: [] };
    const group = this.vault.getTrashGroup(docId);
    if (group.length === 0) return { purged: [], attachmentsRemoved: [] };
    const live = new Set((this.snapshot.docs ?? []).map((d) => d.id));
    const out = this.vault.purgeDocs(
      group.map((g) => g.doc.id),
      live,
    );
    return { purged: out.purged, attachmentsRemoved: this.reclaimAttachments(out.candidates) };
  }

  private reclaimAttachments(candidates: { ids: Set<string>; files: Set<string> }): string[] {
    if (!this.vault) return [];
    return this.vault.reclaimAttachments(candidates, JSON.stringify(this.snapshot), path.join(this.dataDir, "attachments"));
  }

  public getPersistenceStats(): StorePersistenceStats {
    return { ...this.persistenceStats };
  }

  public getJournalMode(): string {
    const row = this.db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string } | undefined;
    return String(row?.journal_mode ?? "").toLowerCase();
  }

  public getKv<T = unknown>(key: string): T | null {
    const row = this.db.prepare("SELECT value_json FROM kv_state WHERE key = ?").get(key) as
      | { value_json: string }
      | undefined;
    if (!row) return null;
    return safeParseJson<T>(row.value_json);
  }

  public setKv(key: string, value: unknown): void {
    if (this.closed) throw new StoreClosedError(`setKv:${key}`);
    const now = Date.now();
    const json = JSON.stringify(value);
    this.db
      .prepare("INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)")
      .run(key, json, now);
    if (this.lastKvJsonByKey.has(key)) {
      this.lastKvJsonByKey.set(key, json);
    }
  }

  private cloneSnapshot(
    snap: AppBootstrapSnapshot,
    opts: {
      deepCloneStateData?: boolean;
      deepCloneInbox?: boolean;
      deepCloneSkills?: boolean;
      deepCloneDocs?: boolean;
    } = {},
  ): AppBootstrapSnapshot {
    const {
      deepCloneStateData = false,
      deepCloneInbox = false,
      deepCloneSkills = false,
      deepCloneDocs = false,
    } = opts;

    const detachedStateData: Array<{ idx: number; stateData: Record<string, unknown> }> = [];
    if (!deepCloneStateData && Array.isArray(snap.miniApps) && snap.miniApps.length > 0) {
      for (let i = 0; i < snap.miniApps.length; i += 1) {
        const app = snap.miniApps[i];
        if (app && typeof app === "object" && app.stateData !== undefined) {
          detachedStateData.push({ idx: i, stateData: app.stateData });
          app.stateData = undefined;
        }
      }
    }

    const savedInbox = !deepCloneInbox && Array.isArray(snap.inbox) && snap.inbox.length > 0 ? snap.inbox : null;
    const savedSkills = !deepCloneSkills && Array.isArray(snap.skills) && snap.skills.length > 0 ? snap.skills : null;
    const savedDocs = !deepCloneDocs && Array.isArray(snap.docs) && snap.docs.length > 0 ? snap.docs : null;

    if (savedInbox) snap.inbox = [];
    if (savedSkills) snap.skills = [];
    if (savedDocs) snap.docs = [];

    let cloned: AppBootstrapSnapshot;
    try {
      cloned = structuredClone(snap);
    } finally {
      for (const entry of detachedStateData) {
        snap.miniApps[entry.idx]!.stateData = entry.stateData;
      }
      if (savedInbox) snap.inbox = savedInbox;
      if (savedSkills) snap.skills = savedSkills;
      if (savedDocs) snap.docs = savedDocs;
    }

    for (const entry of detachedStateData) {
      const clonedApp = cloned.miniApps[entry.idx];
      if (clonedApp) {
        clonedApp.stateData = entry.stateData;
      }
    }
    if (savedInbox) cloned.inbox = savedInbox;
    if (savedSkills) cloned.skills = savedSkills;
    if (savedDocs) cloned.docs = savedDocs;

    return cloned;
  }

  public getSnapshot(): AppBootstrapSnapshot {
    return this.cloneSnapshot(this.snapshot, {
      deepCloneStateData: false,
      deepCloneInbox: false,
      deepCloneSkills: false,
      deepCloneDocs: false,
    });
  }

  /**
   * Zero-copy read-only view of the current snapshot for background timers and pre-checks.
   * Callers MUST NOT mutate the returned object or any of its nested fields.
   */
  public getSnapshotReadOnly(): Readonly<AppBootstrapSnapshot> {
    return this.snapshot;
  }

  public subscribe(listener: (event: ServerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emitEventNow(
    event: ServerEvent | { type: "message_deleted"; threadId: string; messageId: string; at: number },
  ): void {
    for (const listener of this.listeners) {
      try { listener(event as ServerEvent); } catch { /* ignore broken SSE listener */ }
    }
  }

  public broadcast(
    event: ServerEvent | { type: "message_deleted"; threadId: string; messageId: string; at: number },
  ): void {
    if (event.type === "snapshot_updated") {
      if (this.closed) return;
      this.pendingSnapshotEvent = event as ServerEvent;
      if (this.snapshotBroadcastTimer) return;
      this.snapshotBroadcastTimer = setTimeout(() => {
        this.snapshotBroadcastTimer = null;
        const pending = this.pendingSnapshotEvent;
        this.pendingSnapshotEvent = null;
        if (!pending || this.closed) return;
        this.emitEventNow(pending);
      }, ThreePaceStore.SNAPSHOT_COALESCE_MS);
      this.snapshotBroadcastTimer.unref?.();
      return;
    }
    this.emitEventNow(event);
  }

  public mutate<T>(reason: string, fn: (snap: AppBootstrapSnapshot, helpers: StoreHelpers) => T): T {
    if (this.closed) throw new StoreClosedError(reason);
    const lowerReason = reason.toLowerCase();
    const isFullMutation =
      lowerReason.includes("seed") ||
      lowerReason.includes("reset") ||
      lowerReason.includes("import") ||
      lowerReason.includes("restore") ||
      lowerReason.includes("backup") ||
      lowerReason.includes("migrate") ||
      lowerReason.includes("startup") ||
      lowerReason.includes("cleanup") ||
      lowerReason.includes("p2p") ||
      lowerReason.includes("sync");
    const shouldDeepCloneStateData =
      isFullMutation ||
      lowerReason.includes("miniapp") ||
      lowerReason.includes("mini_app") ||
      lowerReason.includes("state");
    const shouldDeepCloneInbox =
      isFullMutation ||
      lowerReason.includes("inbox") ||
      lowerReason.includes("mail") ||
      lowerReason.includes("email") ||
      lowerReason.includes("alert");
    const shouldDeepCloneSkills =
      isFullMutation ||
      lowerReason.includes("skill");
    const isHotNonDocMutation =
      !isFullMutation &&
      (lowerReason.includes("heartbeat") ||
        lowerReason.includes("status") ||
        lowerReason.includes("phase") ||
        lowerReason.includes("stream") ||
        lowerReason.includes("chunk") ||
        lowerReason.includes("typing") ||
        lowerReason.includes("presence") ||
        lowerReason.includes("telemetry") ||
        lowerReason.includes("unread") ||
        lowerReason.includes("read_receipt") ||
        lowerReason.startsWith("chat_") ||
        lowerReason.startsWith("ai_run_") ||
        lowerReason.startsWith("ai_turn_") ||
        lowerReason.startsWith("bot_turn_") ||
        lowerReason.startsWith("bot_status_") ||
        lowerReason.startsWith("message_") ||
        lowerReason.startsWith("thread_")) &&
      !lowerReason.includes("doc") &&
      !lowerReason.includes("sheet") &&
      !lowerReason.includes("slide") &&
      !lowerReason.includes("board") &&
      !lowerReason.includes("design") &&
      !lowerReason.includes("media") &&
      !lowerReason.includes("pdf") &&
      !lowerReason.includes("file") &&
      !lowerReason.includes("project") &&
      !lowerReason.includes("norm") &&
      !lowerReason.includes("review") &&
      !lowerReason.includes("trash") &&
      !lowerReason.includes("vault");
    const shouldDeepCloneDocs = !isHotNonDocMutation;
    const draft = this.cloneSnapshot(this.snapshot, {
      deepCloneStateData: shouldDeepCloneStateData,
      deepCloneInbox: shouldDeepCloneInbox,
      deepCloneSkills: shouldDeepCloneSkills,
      deepCloneDocs: shouldDeepCloneDocs,
    });
    const createdMessages: Message[] = [];
    const stagedReviewSheets = new Map<string, SheetTab[]>();
    const stagedCardOps = new Map<string, PendingCardOp>();
    const poppedCardIds = new Set<string>();
    const stagedKv = new Map<string, string>();
    const vaultCtx: VaultWriteContext = { reason, metaByDoc: new Map(), trash: [], untrash: [] };
    const vaultEnabled = this.vault !== null;
    const checkpointEvents: ServerEvent[] = [];

    const helpers: StoreHelpers = {
      vaultEnabled,
      setVersionMeta: (meta, docId) => {
        if (docId) {
          const prev = vaultCtx.metaByDoc.get(docId);
          vaultCtx.metaByDoc.set(docId, { ...meta, versionId: meta.versionId ?? prev?.versionId });
        } else {
          vaultCtx.defaultMeta = { ...meta };
        }
      },
      allocateVersionId: (docId, meta) => {
        const prev = vaultCtx.metaByDoc.get(docId);
        const versionId = prev?.versionId ?? `dv_${Date.now().toString(36)}${Math.random().toString(16).slice(2, 14)}`;
        const base = meta ?? prev ?? vaultCtx.defaultMeta ?? { actorKind: "person" as const };
        vaultCtx.metaByDoc.set(docId, { ...base, force: true, forceNew: true, versionId });
        return versionId;
      },
      trashDocs: (entries) => {
        if (!vaultEnabled) return;
        for (const e of entries) vaultCtx.trash.push(structuredClone(e));
      },
      recordProvenance: (rows) => {
        (vaultCtx.provenance ??= []).push(...rows.map((r) => ({ ...r })));
      },
      setKv: (key, value) => {
        stagedKv.set(key, JSON.stringify(value));
      },
      untrashDocs: (docIds) => {
        if (!vaultEnabled) return;
        vaultCtx.untrash.push(...docIds);
      },
      checkpointDoc: (docId, checkpointReason = "pre_ai_checkpoint") => {
        if (!this.vault) return null;
        const committed = (this.snapshot.docs ?? []).find((d) => d.id === docId);
        if (!committed) return null;
        const out = this.vault.checkpoint(structuredClone(committed), checkpointReason, { kind: "system", id: null });
        if (out.event) checkpointEvents.push(out.event);
        return out.versionId || null;
      },
      emitMessage: (msg) => createdMessages.push(structuredClone(msg)),
      saveReviewSheets: (reviewId, sheets) => stagedReviewSheets.set(reviewId, structuredClone(sheets)),
      getReviewSheets: (reviewId) => {
        if (stagedReviewSheets.has(reviewId)) return structuredClone(stagedReviewSheets.get(reviewId)!);
        const row = this.db.prepare("SELECT before_sheets_json FROM review_snapshots WHERE review_id = ?").get(reviewId) as { before_sheets_json: string } | undefined;
        return row ? safeParseJson<SheetTab[]>(row.before_sheets_json) : null;
      },
      saveCardOp: (cardId, op) => {
        poppedCardIds.delete(cardId);
        stagedCardOps.set(cardId, structuredClone(op));
      },
      popCardOp: (cardId) => {
        if (poppedCardIds.has(cardId)) return null;
        if (stagedCardOps.has(cardId)) {
          const val = stagedCardOps.get(cardId)!;
          stagedCardOps.delete(cardId);
          poppedCardIds.add(cardId);
          return structuredClone(val);
        }
        const row = this.db.prepare("SELECT op_json FROM card_pending_ops WHERE card_id = ?").get(cardId) as { op_json: string } | undefined;
        if (!row) return null;
        poppedCardIds.add(cardId);
        return safeParseJson<PendingCardOp>(row.op_json);
      },
    };

    const result = fn(draft, helpers);
    this.checkpointMediaMigrations(draft, vaultCtx, checkpointEvents);
    this.checkpointSlideMigrations(draft, vaultCtx, checkpointEvents);
    normalizeSnapshotEntities(draft, this.dataDir);
    const didPersistChanges = this.persistFullSnapshot(
      draft,
      Object.fromEntries(stagedReviewSheets),
      stagedCardOps,
      poppedCardIds,
      vaultCtx,
      stagedKv,
    );
    this.snapshot = draft;
    const vaultEvents = this.pendingVaultEvents;
    this.pendingVaultEvents = [];

    const now = Date.now();
    for (const message of createdMessages) {
      this.broadcast({ type: "message_created", threadId: message.threadId, message, at: now });
    }
    if (didPersistChanges || createdMessages.length > 0 || !reason.startsWith("p2p_reconcile")) {
      this.broadcast({ type: "snapshot_updated", reason, at: now });
    }
    for (const event of [...checkpointEvents, ...vaultEvents]) {
      this.broadcast(event);
    }
    return result;
  }

  /**
   * Fast O(1) incremental bot patch (<10ms): mutates the single bot (and its DM thread if changed)
   * in-place, writes ONLY the 1-2 affected rows directly to SQLite `entities`, and emits lightweight
   * SSE events — zero full-snapshot cloning.
   */
  public patchBotEntityFast<T>(
    botId: string,
    updater: (bot: Bot, dmThread: ThreadSummary | undefined, snap: Readonly<AppBootstrapSnapshot>) => T,
    opts?: { reason?: string },
  ): T {
    if (this.closed) throw new StoreClosedError("patchBotEntityFast");
    const botIdx = this.snapshot.bots.findIndex((b) => b.id === botId);
    if (botIdx < 0) throw new Error(`Bot not found: ${botId}`);
    const bot = this.snapshot.bots[botIdx]!;
    const dmThreadIdx = bot.dmThreadId
      ? this.snapshot.threads.findIndex((t) => t.id === bot.dmThreadId)
      : -1;
    const dmThread = dmThreadIdx >= 0 ? this.snapshot.threads[dmThreadIdx] : undefined;

    // Tiny rollback backup (only 1-2 objects, ~2KB instead of 35MB)
    const botBackup = structuredClone(bot);
    const dmThreadBackup = dmThread ? structuredClone(dmThread) : undefined;
    const dmThreadBeforeJson = dmThread ? JSON.stringify(dmThread) : null;

    let result: T;
    try {
      result = updater(bot, dmThread, this.snapshot);
      if (typeof bot.avatarUrl === "string" && bot.avatarUrl.startsWith("data:")) {
        bot.avatarUrl = externalizeInlineAvatar(this.dataDir, bot.avatarUrl);
      }

      const now = Date.now();
      const botJson = JSON.stringify(bot);
      const botSig = `${botIdx}|${botJson}`;
      const botKey = `bots::${bot.id}`;

      const dmThreadAfterJson = dmThread ? JSON.stringify(dmThread) : null;
      const dmThreadChanged = Boolean(dmThread && dmThreadAfterJson !== dmThreadBeforeJson);
      const dmThreadSig = dmThread && dmThreadAfterJson !== null ? `${dmThreadIdx}|${dmThreadAfterJson}` : null;
      const dmThreadKey = dmThread ? `threads::${dmThread.id}` : null;

      const insertEntity = this.db.prepare(
        "INSERT OR REPLACE INTO entities (collection, id, position, data_json, updated_at) VALUES (?, ?, ?, ?, ?)",
      );
      this.db.exec("BEGIN IMMEDIATE");
      try {
        insertEntity.run("bots", bot.id, botIdx, botJson, now);
        if (dmThread && dmThreadChanged && dmThreadAfterJson !== null) {
          insertEntity.run("threads", dmThread.id, dmThreadIdx, dmThreadAfterJson, now);
        }
        this.db.exec("COMMIT");
      } catch (dbErr) {
        try {
          const dbWithTx = this.db as unknown as { isTransaction?: boolean };
          if (dbWithTx.isTransaction !== false) {
            this.db.exec("ROLLBACK");
          }
        } catch {
          // ignore rollback error
        }
        throw dbErr;
      }

      if (this.persistCacheValid) {
        this.lastEntityJsonByKey.set(botKey, botSig);
        if (dmThreadChanged && dmThreadKey && dmThreadSig) {
          this.lastEntityJsonByKey.set(dmThreadKey, dmThreadSig);
        }
      }

      this.broadcast({ type: "bot_updated", bot: structuredClone(bot), at: now });
      this.broadcast({ type: "snapshot_updated", reason: opts?.reason ?? "bot_patched", at: now });
      return result;
    } catch (err) {
      // Restore in-memory state cleanly on validation error or DB error
      this.snapshot.bots[botIdx] = botBackup;
      if (dmThreadIdx >= 0 && dmThreadBackup) {
        this.snapshot.threads[dmThreadIdx] = dmThreadBackup;
      }
      throw err;
    }
  }

  /**
   * Fast permanent deletion of an ephemeral thread and all of its messages from memory + SQLite.
   */
  public deleteEphemeralThreadFast(threadId: string): { ok: true; deleted: boolean; deletedMessages: number } {
    if (this.closed) throw new StoreClosedError("deleteEphemeralThreadFast");
    const idx = this.snapshot.threads.findIndex((t) => t.id === threadId);
    const existing = idx >= 0 ? this.snapshot.threads[idx] : undefined;
    if (existing && existing.ephemeral !== true) {
      const err = new Error("Only ephemeral threads can be deleted via this endpoint") as Error & { status?: number };
      err.status = 403;
      throw err;
    }
    const existingMsgs = this.snapshot.messagesByThread[threadId] ?? [];
    const deletedMsgIds = existingMsgs.map((m) => m.id);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM entities WHERE collection = 'threads' AND id = ?").run(threadId);
      this.db.prepare("DELETE FROM messages WHERE thread_id = ?").run(threadId);
      this.db.exec("COMMIT");
    } catch (dbErr) {
      try {
        const dbWithTx = this.db as unknown as { isTransaction?: boolean };
        if (dbWithTx.isTransaction !== false) {
          this.db.exec("ROLLBACK");
        }
      } catch {
        // ignore rollback error
      }
      throw dbErr;
    }

    if (idx >= 0) {
      this.snapshot.threads.splice(idx, 1);
    }
    delete this.snapshot.messagesByThread[threadId];

    if (this.persistCacheValid) {
      this.lastEntityJsonByKey.delete(`threads::${threadId}`);
      for (const msgId of deletedMsgIds) {
        this.lastMessageJsonById.delete(msgId);
      }
    }

    if (idx >= 0 || deletedMsgIds.length > 0) {
      this.broadcast({ type: "snapshot_updated", reason: "ephemeral_thread_deleted", at: Date.now() });
    }
    return { ok: true, deleted: idx >= 0, deletedMessages: deletedMsgIds.length };
  }

  /**
   * Seeded sheet reviews describe a workbook that IS the AI result: link each to the version the seed just wrote, so
   * a whole revert checks the full workbook (values, formats, structure) like any sheet_apply_ops review instead of
   * having no trusted baseline at all.
   */
  private bindSeedReviewBaselines(reviewSheets: Record<string, SheetTab[]>): void {
    if (!this.vault) return;
    let bound = false;
    for (const review of this.snapshot.reviewDiffs ?? []) {
      if (review.kind !== "sheet" || review.afterVersionId || !review.docId || !reviewSheets[review.id]) continue;
      const head = this.vault.getHead(review.docId);
      if (!head) continue;
      review.afterVersionId = head.versionId;
      bound = true;
    }
    if (bound) this.persistFullSnapshot(this.snapshot);
  }

  /**
   * Track 8 · the ONE write boundary for media projects: whatever entry point turns a stored v1 storyboard (or other
   * non-v2 body) into v2 content — generic PATCH, cut / director routes, AI proposal normalization, tools, P2P —
   * the committed original body is checkpointed first (`media_migrate_v2`), so it can always be restored.
   */
  private checkpointMediaMigrations(draft: AppBootstrapSnapshot, vaultCtx: VaultWriteContext, events: ServerEvent[]): void {
    const committed = new Map<string, AppBootstrapSnapshot["docs"][number]>();
    for (const d of this.snapshot.docs ?? []) if (d.kind === "media") committed.set(d.id, d);
    if (committed.size === 0) return;
    for (const next of draft.docs ?? []) {
      const prev = committed.get(next.id);
      // cheap checks first: only a changed media body is parsed (never every media doc on every mutate)
      if (!prev || next.kind !== "media" || next.content === prev.content || !prev.content?.trim()) continue;
      if (isMediaV2Content(prev.content) || !isMediaV2Content(next.content)) continue;
      // no version store (schema degraded / unavailable): the original cannot be kept, so the conversion is refused
      // and the whole mutate is discarded — never a v2 body without its restorable v1 original
      if (!this.vault) throw new MediaCheckpointUnavailableError(next.title);
      const meta = vaultCtx.metaByDoc.get(next.id) ?? vaultCtx.defaultMeta ?? { actorKind: inferActorKind(vaultCtx.reason) };
      // the original body (a no-op when it already is the head version) …
      const out = this.vault.checkpoint(structuredClone(prev), "media_migrate_v2", { kind: meta.actorKind, id: meta.actorId ?? null });
      if (out.event) events.push(out.event);
      // … and the first v2 body always gets its own version (never coalesced into the v1 head)
      vaultCtx.metaByDoc.set(next.id, { ...meta, force: true });
    }
  }

  /**
   * Track 6 · the ONE write boundary for slide decks (PATCH, slide_apply_ops accept, P2P / cloud sync, tools):
   *   - a slide doc whose committed body is a legacy format (doc.slides / `<section>` HTML / JSON / Markdown / raw) and
   *     whose new body is a canonical deck gets its original checkpointed first (`slide_migrate_v1`, content + slides),
   *     and the first deck body always becomes its own version;
   *   - `doc.slides` of a deck body is always DERIVED from the deck (never a client's copy), so search, P2P peers,
   *     old clients and text exports stay in sync.
   * Without a version store the conversion is refused and the whole mutate is discarded (original untouched).
   */
  private checkpointSlideMigrations(draft: AppBootstrapSnapshot, vaultCtx: VaultWriteContext, events: ServerEvent[]): void {
    const committed = new Map<string, AppBootstrapSnapshot["docs"][number]>();
    for (const d of this.snapshot.docs ?? []) if (d.kind === "slide") committed.set(d.id, d);
    for (const next of draft.docs ?? []) {
      if (next.kind !== "slide" || !isSlideContent(next.content)) continue;
      const prev = committed.get(next.id);
      if (prev && prev.content === next.content && prev.slides === next.slides) continue;
      next.slides = deckToLegacySlides(parseDeck(next.content).deck);
      if (!prev || prev.content === next.content || isSlideContent(prev.content)) continue;
      const hadLegacy = Boolean(prev.content?.trim()) || (prev.slides?.length ?? 0) > 0;
      if (!hadLegacy) continue;
      // never replace a legacy body the deck cannot carry in full (too many slides, over-long notes, lost text)
      const losses = legacyToDeck({ content: prev.content, slides: prev.slides }).losses;
      if (losses.length) throw new SlideMigrationLossyError(next.title, losses);
      if (!this.vault) throw new SlideCheckpointUnavailableError(next.title);
      const meta = vaultCtx.metaByDoc.get(next.id) ?? vaultCtx.defaultMeta ?? { actorKind: inferActorKind(vaultCtx.reason) };
      const out = this.vault.checkpoint(structuredClone(prev), "slide_migrate_v1", { kind: meta.actorKind, id: meta.actorId ?? null });
      if (out.event) events.push(out.event);
      vaultCtx.metaByDoc.set(next.id, { ...meta, force: true });
    }
  }

  private persistFullSnapshot(
    snap: AppBootstrapSnapshot,
    reviewSheets: Record<string, SheetTab[]> = {},
    cardOps: Map<string, PendingCardOp> = new Map(),
    poppedCardIds: Set<string> = new Set(),
    vaultCtx: VaultWriteContext = { reason: "seed", metaByDoc: new Map(), trash: [], untrash: [] },
    stagedKv: Map<string, string> = new Map(),
  ): boolean {
    const now = Date.now();
    const useDifferential = this.persistCacheValid;
    this.pendingVaultEvents = [];

    const nextKvMap = new Map<string, string>([
      ["me", JSON.stringify(snap.me)],
      ["activeThinkingPresetId", JSON.stringify(snap.activeThinkingPresetId ?? null)],
      ["customThinkingCategories", JSON.stringify(snap.customThinkingCategories ?? [])],
      ["docCategories", JSON.stringify(snap.docCategories ?? [])],
      ["coreWorkflows", JSON.stringify(snap.coreWorkflows ?? createDefaultCoreWorkflows(now))],
      ["moduleRouting", JSON.stringify(snap.moduleRouting ?? createDefaultModuleRouting())],
      [
        "modelDomainPrefs",
        JSON.stringify(snap.modelDomainPrefs ?? { customOrder: {}, scoreDeltas: {}, updatedAt: now }),
      ],
      [
        "studio_v2_initialized",
        this.lastKvJsonByKey.get("studio_v2_initialized") ?? JSON.stringify({ at: now }),
      ],
      [
        "seeded_v1",
        this.lastKvJsonByKey.get("seeded_v1") ?? JSON.stringify({ at: now }),
      ],
    ]);

    const kvToUpsert: Array<{ key: string; json: string }> = [];
    for (const [key, json] of nextKvMap.entries()) {
      if (!useDifferential || this.lastKvJsonByKey.get(key) !== json) {
        kvToUpsert.push({ key, json });
      }
    }

    const nextEntityMap = new Map<string, string>();
    const nextMiniAppStateCache = new Map<
      string,
      {
        stateDataRef: unknown;
        stateUpdatedAt: number | undefined;
        metaSig: string;
        fullSig: string;
      }
    >();
    const entitiesToUpsert: Array<{ col: string; id: string; idx: number; json: string }> = [];
    for (const col of ENTITY_COLLECTIONS) {
      const items = (snap[col] ?? []) as Array<{ id: string }>;
      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx]!;
        const key = `${col}::${item.id}`;
        if (col === "miniApps") {
          const app = item as unknown as MiniAppItem;
          const savedStateData = app.stateData;
          let metaJson: string;
          if (savedStateData !== undefined) {
            app.stateData = undefined;
            try {
              metaJson = JSON.stringify(app);
            } finally {
              app.stateData = savedStateData;
            }
          } else {
            metaJson = JSON.stringify(app);
          }
          const metaSig = `${idx}|${metaJson}`;
          const cached = useDifferential ? this.lastMiniAppStateCache.get(item.id) : undefined;
          if (
            cached &&
            cached.stateDataRef === savedStateData &&
            cached.stateUpdatedAt === app.stateUpdatedAt &&
            cached.metaSig === metaSig &&
            this.lastEntityJsonByKey.get(key) === cached.fullSig
          ) {
            nextEntityMap.set(key, cached.fullSig);
            nextMiniAppStateCache.set(item.id, cached);
            continue;
          }
          const json = savedStateData !== undefined ? JSON.stringify(app) : metaJson;
          const sig = `${idx}|${json}`;
          nextEntityMap.set(key, sig);
          nextMiniAppStateCache.set(item.id, {
            stateDataRef: savedStateData,
            stateUpdatedAt: app.stateUpdatedAt,
            metaSig,
            fullSig: sig,
          });
          if (!useDifferential || this.lastEntityJsonByKey.get(key) !== sig) {
            entitiesToUpsert.push({ col, id: item.id, idx, json });
          }
          continue;
        }
        const json = JSON.stringify(item);
        const sig = `${idx}|${json}`;
        nextEntityMap.set(key, sig);
        if (!useDifferential || this.lastEntityJsonByKey.get(key) !== sig) {
          entitiesToUpsert.push({ col, id: item.id, idx, json });
        }
      }
    }

    const nextMessageMap = new Map<string, string>();
    const messagesToUpsert: Array<{ id: string; threadId: string; idx: number; createdAt: number; json: string }> = [];
    for (const [threadId, msgs] of Object.entries(snap.messagesByThread)) {
      for (let idx = 0; idx < msgs.length; idx += 1) {
        const msg = msgs[idx]!;
        const json = JSON.stringify(msg);
        const sig = `${threadId}|${idx}|${msg.createdAt}|${json}`;
        nextMessageMap.set(msg.id, sig);
        if (!useDifferential || this.lastMessageJsonById.get(msg.id) !== sig) {
          messagesToUpsert.push({ id: msg.id, threadId, idx, createdAt: msg.createdAt, json });
        }
      }
    }

    const entitiesToDelete: Array<{ col: string; id: string }> = [];
    const messagesToDelete: string[] = [];
    if (useDifferential) {
      for (const key of this.lastEntityJsonByKey.keys()) {
        if (!nextEntityMap.has(key)) {
          const sep = key.indexOf("::");
          if (sep > 0) {
            entitiesToDelete.push({ col: key.slice(0, sep), id: key.slice(sep + 2) });
          }
        }
      }
      for (const msgId of this.lastMessageJsonById.keys()) {
        if (!nextMessageMap.has(msgId)) {
          messagesToDelete.push(msgId);
        }
      }
    }

    // Track 0: plan vault writes (cold objects are written here, before the transaction; idempotent).
    let vaultPlan: VaultPlan | null = null;
    if (this.vault) {
      const upsertedDocIds = useDifferential
        ? new Set(entitiesToUpsert.filter((e) => e.col === "docs").map((e) => e.id))
        : null;
      try {
        vaultPlan = this.vault.plan(snap.docs ?? [], upsertedDocIds, vaultCtx, now);
      } catch (err) {
        // Hot body, version rows, FTS and doc events are one unit: a failed cold write aborts the whole save
        // (the in-memory snapshot is only adopted after persist succeeds), so nothing can drift apart.
        console.error("[vault] plan failed; save aborted:", err);
        throw err;
      }
    }

    const hasAnyDbChange =
      !useDifferential ||
      (vaultPlan !== null && !isVaultPlanEmpty(vaultPlan)) ||
      kvToUpsert.length > 0 ||
      entitiesToUpsert.length > 0 ||
      entitiesToDelete.length > 0 ||
      messagesToUpsert.length > 0 ||
      messagesToDelete.length > 0 ||
      Object.keys(reviewSheets).length > 0 ||
      cardOps.size > 0 ||
      poppedCardIds.size > 0 ||
      stagedKv.size > 0;

    if (!hasAnyDbChange) {
      this.persistenceStats = {
        lastEntitiesWritten: 0,
        lastEntitiesDeleted: 0,
        lastMessagesWritten: 0,
        lastMessagesDeleted: 0,
        lastKvWritten: 0,
        totalDifferentialCommits: this.persistenceStats.totalDifferentialCommits,
        totalFullCommits: this.persistenceStats.totalFullCommits,
      };
      return false;
    }

    const upsertKv = this.db.prepare("INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)");
    const deleteCol = this.db.prepare("DELETE FROM entities WHERE collection = ?");
    const deleteEntity = this.db.prepare("DELETE FROM entities WHERE collection = ? AND id = ?");
    const insertEntity = this.db.prepare("INSERT OR REPLACE INTO entities (collection, id, position, data_json, updated_at) VALUES (?, ?, ?, ?, ?)");
    const clearMessages = this.db.prepare("DELETE FROM messages");
    const deleteMessage = this.db.prepare("DELETE FROM messages WHERE id = ?");
    const insertMessage = this.db.prepare("INSERT OR REPLACE INTO messages (id, thread_id, position, created_at, data_json) VALUES (?, ?, ?, ?, ?)");
    const upsertReviewSnap = this.db.prepare("INSERT OR REPLACE INTO review_snapshots (review_id, before_sheets_json, created_at) VALUES (?, ?, ?)");
    const upsertCardOp = this.db.prepare("INSERT OR REPLACE INTO card_pending_ops (card_id, op_json, created_at) VALUES (?, ?, ?)");
    const deleteCardOp = this.db.prepare("DELETE FROM card_pending_ops WHERE card_id = ?");

    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const entry of kvToUpsert) {
        upsertKv.run(entry.key, entry.json, now);
      }

      if (!useDifferential) {
        for (const col of ENTITY_COLLECTIONS) {
          deleteCol.run(col);
        }
        for (const ent of entitiesToUpsert) {
          insertEntity.run(ent.col, ent.id, ent.idx, ent.json, now);
        }
        clearMessages.run();
        for (const msg of messagesToUpsert) {
          insertMessage.run(msg.id, msg.threadId, msg.idx, msg.createdAt, msg.json);
        }
      } else {
        for (const ent of entitiesToDelete) {
          deleteEntity.run(ent.col, ent.id);
        }
        for (const ent of entitiesToUpsert) {
          insertEntity.run(ent.col, ent.id, ent.idx, ent.json, now);
        }
        for (const msgId of messagesToDelete) {
          deleteMessage.run(msgId);
        }
        for (const msg of messagesToUpsert) {
          insertMessage.run(msg.id, msg.threadId, msg.idx, msg.createdAt, msg.json);
        }
      }

      for (const [revId, sheets] of Object.entries(reviewSheets)) upsertReviewSnap.run(revId, JSON.stringify(sheets), now);
      for (const [cardId, op] of cardOps.entries()) upsertCardOp.run(cardId, JSON.stringify(op), now);
      for (const cardId of poppedCardIds) deleteCardOp.run(cardId);
      for (const [key, json] of stagedKv) upsertKv.run(key, json, now);
      if (vaultPlan && this.vault) this.vault.apply(vaultPlan, now);
      this.db.exec("COMMIT");
      if (vaultPlan && this.vault) this.pendingVaultEvents = this.vault.commit(vaultPlan);

      // Update caches ONLY AFTER COMMIT succeeds
      this.lastKvJsonByKey = nextKvMap;
      for (const [key, json] of stagedKv) if (this.lastKvJsonByKey.has(key)) this.lastKvJsonByKey.set(key, json);
      this.lastEntityJsonByKey = nextEntityMap;
      this.lastMessageJsonById = nextMessageMap;
      this.lastMiniAppStateCache = nextMiniAppStateCache;
      this.persistCacheValid = true;
      this.persistenceStats = {
        lastEntitiesWritten: entitiesToUpsert.length,
        lastEntitiesDeleted: entitiesToDelete.length,
        lastMessagesWritten: messagesToUpsert.length,
        lastMessagesDeleted: messagesToDelete.length,
        lastKvWritten: kvToUpsert.length,
        totalDifferentialCommits: this.persistenceStats.totalDifferentialCommits + (useDifferential ? 1 : 0),
        totalFullCommits: this.persistenceStats.totalFullCommits + (useDifferential ? 0 : 1),
      };
      return true;
    } catch (err) {
      try {
        const dbWithTx = this.db as unknown as { isTransaction?: boolean };
        if (dbWithTx.isTransaction !== false) {
          this.db.exec("ROLLBACK");
        }
      } catch {
        // ignore rollback error if transaction already ended
      }
      // Invalidate caches on rollback so the next write self-heals
      this.lastKvJsonByKey.clear();
      this.lastEntityJsonByKey.clear();
      this.lastMessageJsonById.clear();
      this.lastMiniAppStateCache.clear();
      this.persistCacheValid = false;
      throw err;
    }
  }

  private loadFromSqlite(): AppBootstrapSnapshot {
    const meRow = this.db.prepare("SELECT value_json FROM kv_state WHERE key = 'me'").get() as { value_json: string } | undefined;
    if (!meRow) {
      const initial = createInitialSeed(this.dataDir);
      normalizeSnapshotEntities(initial.snapshot, this.dataDir);
      this.persistFullSnapshot(initial.snapshot, initial.reviewSheetSnapshots);
      return initial.snapshot;
    }
    const activePresetRow = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'activeThinkingPresetId'")
      .get() as { value_json: string } | undefined;
    const customCatsRow = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'customThinkingCategories'")
      .get() as { value_json: string } | undefined;
    const docCatsRow = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'docCategories'")
      .get() as { value_json: string } | undefined;
    const coreWorkflowsRow = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'coreWorkflows'")
      .get() as { value_json: string } | undefined;
    const moduleRoutingRow = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'moduleRouting'")
      .get() as { value_json: string } | undefined;
    const modelDomainPrefsRow = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'modelDomainPrefs'")
      .get() as { value_json: string } | undefined;
    const studioV2Row = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'studio_v2_initialized'")
      .get() as { value_json: string } | undefined;
    const seededV1Row = this.db
      .prepare("SELECT value_json FROM kv_state WHERE key = 'seeded_v1'")
      .get() as { value_json: string } | undefined;

    this.lastKvJsonByKey.clear();
    this.lastEntityJsonByKey.clear();
    this.lastMessageJsonById.clear();
    this.lastMiniAppStateCache.clear();
    this.lastKvJsonByKey.set("me", meRow.value_json);
    if (activePresetRow) this.lastKvJsonByKey.set("activeThinkingPresetId", activePresetRow.value_json);
    if (customCatsRow) this.lastKvJsonByKey.set("customThinkingCategories", customCatsRow.value_json);
    if (docCatsRow) this.lastKvJsonByKey.set("docCategories", docCatsRow.value_json);
    if (coreWorkflowsRow) this.lastKvJsonByKey.set("coreWorkflows", coreWorkflowsRow.value_json);
    if (moduleRoutingRow) this.lastKvJsonByKey.set("moduleRouting", moduleRoutingRow.value_json);
    if (modelDomainPrefsRow) this.lastKvJsonByKey.set("modelDomainPrefs", modelDomainPrefsRow.value_json);
    if (studioV2Row) this.lastKvJsonByKey.set("studio_v2_initialized", studioV2Row.value_json);
    if (seededV1Row) this.lastKvJsonByKey.set("seeded_v1", seededV1Row.value_json);

    let activeThinkingPresetId: string | null = null;
    if (activePresetRow) {
      try {
        const parsed = JSON.parse(activePresetRow.value_json) as unknown;
        activeThinkingPresetId = typeof parsed === "string" ? parsed : null;
      } catch {
        activeThinkingPresetId = null;
      }
    }

    let customThinkingCategories: string[] = [];
    if (customCatsRow) {
      try {
        const parsed = JSON.parse(customCatsRow.value_json) as unknown;
        if (Array.isArray(parsed)) {
          customThinkingCategories = parsed
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x) => x.trim());
        }
      } catch {
        customThinkingCategories = [];
      }
    }

    let docCategories: string[] = [];
    if (docCatsRow) {
      try {
        const parsed = JSON.parse(docCatsRow.value_json) as unknown;
        if (Array.isArray(parsed)) {
          docCategories = Array.from(
            new Set(
              parsed
                .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
                .map((x) => x.trim()),
            ),
          );
        }
      } catch {
        docCategories = [];
      }
    }

    let coreWorkflows: CoreWorkflowRhythm[] | undefined;
    if (coreWorkflowsRow) {
      try {
        const parsed = JSON.parse(coreWorkflowsRow.value_json) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          coreWorkflows = parsed as CoreWorkflowRhythm[];
        }
      } catch {
        coreWorkflows = undefined;
      }
    }

    let moduleRouting: ModuleRoutingRule[] | undefined;
    if (moduleRoutingRow) {
      try {
        const parsed = JSON.parse(moduleRoutingRow.value_json) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          moduleRouting = parsed as ModuleRoutingRule[];
        }
      } catch {
        moduleRouting = undefined;
      }
    }

    let modelDomainPrefs: ModelDomainPreferences | undefined;
    if (modelDomainPrefsRow) {
      try {
        modelDomainPrefs = sanitizeModelDomainPrefs(JSON.parse(modelDomainPrefsRow.value_json));
      } catch {
        modelDomainPrefs = undefined;
      }
    }

    const parsedMe = safeParseJson<AppBootstrapSnapshot["me"]>(meRow.value_json);
    const safeMe = parsedMe && typeof parsedMe === "object"
      ? parsedMe
      : createInitialSeed(this.dataDir).snapshot.me;

    const partial: Record<string, unknown> = {
      me: safeMe,
      activeThinkingPresetId,
      customThinkingCategories,
      docCategories,
      ...(coreWorkflows ? { coreWorkflows } : {}),
      moduleRouting: moduleRouting ?? createDefaultModuleRouting(),
      ...(modelDomainPrefs ? { modelDomainPrefs } : {}),
      messagesByThread: {},
    };
    const selectCol = this.db.prepare("SELECT id, position, data_json FROM entities WHERE collection = ? ORDER BY position ASC");
    for (const col of ENTITY_COLLECTIONS) {
      const parsedItems: unknown[] = [];
      for (const row of selectCol.all(col) as Array<{ id: string; position: number; data_json: string }>) {
        const fullSig = `${row.position}|${row.data_json}`;
        this.lastEntityJsonByKey.set(`${col}::${row.id}`, fullSig);
        const item = safeParseJson<unknown>(row.data_json);
        if (item && typeof item === "object") {
          if (col === "miniApps") {
            const app = item as MiniAppItem;
            const savedStateData = app.stateData;
            let metaJson: string;
            if (savedStateData !== undefined) {
              app.stateData = undefined;
              try {
                metaJson = JSON.stringify(app);
              } finally {
                app.stateData = savedStateData;
              }
            } else {
              metaJson = row.data_json;
            }
            this.lastMiniAppStateCache.set(row.id, {
              stateDataRef: savedStateData,
              stateUpdatedAt: app.stateUpdatedAt,
              metaSig: `${row.position}|${metaJson}`,
              fullSig,
            });
          }
          parsedItems.push(item);
        }
      }
      partial[col] = parsedItems;
    }
    const messagesByThread: Record<string, Message[]> = {};
    for (const t of partial.threads as Array<{ id: string }>) {
      if (t && typeof t.id === "string") messagesByThread[t.id] = [];
    }
    const msgRows = this.db
      .prepare("SELECT id, thread_id, position, created_at, data_json FROM messages ORDER BY thread_id ASC, position ASC")
      .all() as Array<{ id: string; thread_id: string; position: number; created_at: number; data_json: string }>;
    const scrubbedBotMessages: Array<{ id: string; data_json: string }> = [];
    for (const row of msgRows) {
      const parsedMsg = safeParseJson<Message>(row.data_json);
      if (parsedMsg && typeof parsedMsg === "object" && typeof parsedMsg.id === "string") {
        if (parsedMsg.role === "bot" && parsedMsg.isRemoteFriend === true) {
          parsedMsg.isRemoteFriend = false;
          const cleanedJson = JSON.stringify(parsedMsg);
          scrubbedBotMessages.push({ id: row.id, data_json: cleanedJson });
          this.lastMessageJsonById.set(row.id, `${row.thread_id}|${row.position}|${row.created_at}|${cleanedJson}`);
        } else {
          this.lastMessageJsonById.set(row.id, `${row.thread_id}|${row.position}|${row.created_at}|${row.data_json}`);
        }
        (messagesByThread[row.thread_id] ??= []).push(parsedMsg);
      } else {
        this.lastMessageJsonById.set(row.id, `${row.thread_id}|${row.position}|${row.created_at}|${row.data_json}`);
      }
    }
    if (scrubbedBotMessages.length > 0) {
      const updateMsg = this.db.prepare("UPDATE messages SET data_json = ? WHERE id = ?");
      this.db.exec("BEGIN");
      try {
        for (const item of scrubbedBotMessages) {
          updateMsg.run(item.data_json, item.id);
        }
        this.db.exec("COMMIT");
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    }
    this.persistCacheValid = true;
    partial.messagesByThread = messagesByThread;

    const now = Date.now();
    const skills = (partial.skills as SkillItem[] | undefined) ?? [];
    const presets = (partial.thinkingPresets as ThinkingModulePreset[] | undefined) ?? [];
    if (!studioV2Row) {
      const builtInSkills = createBuiltInPresetSkills(now);
      const existingSkillIds = new Set(skills.map((s) => s.id));
      for (const sp of builtInSkills) {
        if (!existingSkillIds.has(sp.id)) {
          skills.unshift(sp);
          existingSkillIds.add(sp.id);
        }
      }
      partial.skills = skills;
      if (presets.length === 0) {
        partial.thinkingPresets = createDefaultThinkingPresets(now);
      }
    }
    partial.thinkingPresets ??= createDefaultThinkingPresets(now);
    partial.activeThinkingPresetId ??= null;
    partial.workflows ??= [];

    const loaded = partial as unknown as AppBootstrapSnapshot;
    const hadFakeAa = hasLegacyFakeAaScores(loaded.models);
    const lackedCoreWf = !coreWorkflowsRow;
    const hadEnglishWfDesc = (loaded.coreWorkflows ?? []).some(
      (wf) => typeof wf.description === "string" && /\b(TDD|SDD)\b/.test(wf.description),
    );
    const lackedNorms = (loaded.projects ?? []).some((p) => !Array.isArray(p.normDocs) || p.normDocs.length === 0);
    const hadNoHistoryTasks = (loaded.taskLines ?? []).filter((t) => t.source === "history").length === 0;
    const migratedPresetsOrSkills = normalizeSnapshotEntities(loaded, this.dataDir);
    const prunedNeedsYou = pruneOrphanedNeedsYou(loaded);
    const externalizedAvatars = externalizeSnapshotAvatars(loaded, this.dataDir);
    const strippedLegacyChorusRefs = stripLegacyChorusWorkspaceRefs(loaded);
    const importedHistoryNow =
      hadNoHistoryTasks && (loaded.taskLines ?? []).some((t) => t.source === "history");
    if (
      hadFakeAa ||
      lackedCoreWf ||
      hadEnglishWfDesc ||
      lackedNorms ||
      !modelDomainPrefsRow ||
      importedHistoryNow ||
      migratedPresetsOrSkills ||
      prunedNeedsYou ||
      externalizedAvatars ||
      strippedLegacyChorusRefs
    ) {
      this.persistFullSnapshot(loaded);
    }
    return loaded;
  }

  /** True once close() ran; every later write throws StoreClosedError. */
  public get isClosed(): boolean {
    return this.closed;
  }

  /**
   * Registers a hook run synchronously at the start of close(), BEFORE the database closes — owners of
   * timers / streams / AI runs bound to this store cancel them here. Returns an unsubscribe function.
   */
  public onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of [...this.closeListeners]) {
      try {
        listener();
      } catch {
        // a failing hook must not keep the database open
      }
    }
    this.closeListeners.clear();
    if (this.snapshotBroadcastTimer) {
      clearTimeout(this.snapshotBroadcastTimer);
      this.snapshotBroadcastTimer = null;
    }
    this.pendingSnapshotEvent = null;
    for (const t of this.vaultTimers) clearTimeout(t);
    this.vaultTimers = [];
    this.db.close();
  }
}
