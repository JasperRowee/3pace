import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  inferMiniAppKind,
  normalizeMiniAppPermissions,
  type AppBootstrapSnapshot,
  type CoreWorkflowRhythm,
  type Friend,
  type Message,
  type MiniAppAutomation,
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
} from "@3pace/shared";
import { buildBundledAaModels, hasLegacyFakeAaScores, sanitizeModelDomainPrefs } from "./ai/aa-sync.ts";
import { createInitialSeed } from "./seed.ts";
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
    } else {
      const allIn = snap.thinkingPresets.find((p) => p.id === "preset_all_in");
      if (allIn && allIn.isBuiltIn) {
        const [defaultAllIn] = createDefaultThinkingPresets(now);
        allIn.slotSkillMap ??= {};
        for (const [slot, skId] of Object.entries(defaultAllIn!.slotSkillMap)) {
          if (!(slot in allIn.slotSkillMap) && skId && snap.skills?.some((s) => s.id === skId)) {
            allIn.slotSkillMap[slot] = skId;
            migrated = true;
          }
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

  snap.taskLines ??= [];
  snap.inbox ??= [];
  snap.wakeups ??= [];
  return migratedPresetsOrSkills;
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
}

export function resolveDataDir(explicitDir?: string): string {
  return explicitDir || process.env.THREE_PACE_HOME || path.join(os.homedir(), ".3pace");
}

export class ThreePaceStore {
  public readonly dataDir: string;
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private snapshot: AppBootstrapSnapshot;
  private readonly listeners = new Set<(event: ServerEvent) => void>();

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
    if (!seededRow) {
      const initial = createInitialSeed(this.dataDir);
      normalizeSnapshotEntities(initial.snapshot, this.dataDir);
      this.snapshot = initial.snapshot;
      this.persistFullSnapshot(initial.snapshot, initial.reviewSheetSnapshots);
    } else {
      this.snapshot = this.loadFromSqlite();
    }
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
    const now = Date.now();
    this.db
      .prepare("INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)")
      .run(key, JSON.stringify(value), now);
  }

  public getSnapshot(): AppBootstrapSnapshot {
    return structuredClone(this.snapshot);
  }

  public subscribe(listener: (event: ServerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  public broadcast(event: ServerEvent): void {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* ignore broken SSE listener */ }
    }
  }

  public mutate<T>(reason: string, fn: (snap: AppBootstrapSnapshot, helpers: StoreHelpers) => T): T {
    const draft = structuredClone(this.snapshot);
    const createdMessages: Message[] = [];
    const stagedReviewSheets = new Map<string, SheetTab[]>();
    const stagedCardOps = new Map<string, PendingCardOp>();
    const poppedCardIds = new Set<string>();

    const helpers: StoreHelpers = {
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
    normalizeSnapshotEntities(draft, this.dataDir);
    this.persistFullSnapshot(draft, Object.fromEntries(stagedReviewSheets), stagedCardOps, poppedCardIds);
    this.snapshot = draft;

    const now = Date.now();
    for (const message of createdMessages) {
      this.broadcast({ type: "message_created", threadId: message.threadId, message, at: now });
    }
    this.broadcast({ type: "snapshot_updated", reason, at: now });
    return result;
  }

  private persistFullSnapshot(
    snap: AppBootstrapSnapshot,
    reviewSheets: Record<string, SheetTab[]> = {},
    cardOps: Map<string, PendingCardOp> = new Map(),
    poppedCardIds: Set<string> = new Set(),
  ): void {
    const now = Date.now();
    const upsertKv = this.db.prepare("INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)");
    const deleteCol = this.db.prepare("DELETE FROM entities WHERE collection = ?");
    const insertEntity = this.db.prepare("INSERT OR REPLACE INTO entities (collection, id, position, data_json, updated_at) VALUES (?, ?, ?, ?, ?)");
    const clearMessages = this.db.prepare("DELETE FROM messages");
    const insertMessage = this.db.prepare("INSERT OR REPLACE INTO messages (id, thread_id, position, created_at, data_json) VALUES (?, ?, ?, ?, ?)");
    const upsertReviewSnap = this.db.prepare("INSERT OR REPLACE INTO review_snapshots (review_id, before_sheets_json, created_at) VALUES (?, ?, ?)");
    const upsertCardOp = this.db.prepare("INSERT OR REPLACE INTO card_pending_ops (card_id, op_json, created_at) VALUES (?, ?, ?)");
    const deleteCardOp = this.db.prepare("DELETE FROM card_pending_ops WHERE card_id = ?");

    this.db.exec("BEGIN IMMEDIATE");
    try {
      upsertKv.run("me", JSON.stringify(snap.me), now);
      upsertKv.run("activeThinkingPresetId", JSON.stringify(snap.activeThinkingPresetId ?? null), now);
      upsertKv.run("customThinkingCategories", JSON.stringify(snap.customThinkingCategories ?? []), now);
      upsertKv.run("coreWorkflows", JSON.stringify(snap.coreWorkflows ?? createDefaultCoreWorkflows(now)), now);
      upsertKv.run("moduleRouting", JSON.stringify(snap.moduleRouting ?? createDefaultModuleRouting()), now);
      upsertKv.run(
        "modelDomainPrefs",
        JSON.stringify(snap.modelDomainPrefs ?? { customOrder: {}, scoreDeltas: {}, updatedAt: now }),
        now,
      );
      upsertKv.run("studio_v2_initialized", JSON.stringify({ at: now }), now);
      upsertKv.run("seeded_v1", JSON.stringify({ at: now }), now);
      for (const col of ENTITY_COLLECTIONS) {
        deleteCol.run(col);
        ((snap[col] ?? []) as Array<{ id: string }>).forEach((item, idx) =>
          insertEntity.run(col, item.id, idx, JSON.stringify(item), now),
        );
      }
      clearMessages.run();
      for (const [threadId, msgs] of Object.entries(snap.messagesByThread)) {
        msgs.forEach((msg, idx) => insertMessage.run(msg.id, threadId, idx, msg.createdAt, JSON.stringify(msg)));
      }
      for (const [revId, sheets] of Object.entries(reviewSheets)) upsertReviewSnap.run(revId, JSON.stringify(sheets), now);
      for (const [cardId, op] of cardOps.entries()) upsertCardOp.run(cardId, JSON.stringify(op), now);
      for (const cardId of poppedCardIds) deleteCardOp.run(cardId);
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        const dbWithTx = this.db as unknown as { isTransaction?: boolean };
        if (dbWithTx.isTransaction !== false) {
          this.db.exec("ROLLBACK");
        }
      } catch {
        // ignore rollback error if transaction already ended
      }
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
      ...(coreWorkflows ? { coreWorkflows } : {}),
      moduleRouting: moduleRouting ?? createDefaultModuleRouting(),
      ...(modelDomainPrefs ? { modelDomainPrefs } : {}),
      messagesByThread: {},
    };
    const selectCol = this.db.prepare("SELECT data_json FROM entities WHERE collection = ? ORDER BY position ASC");
    for (const col of ENTITY_COLLECTIONS) {
      const parsedItems: unknown[] = [];
      for (const row of selectCol.all(col) as Array<{ data_json: string }>) {
        const item = safeParseJson<unknown>(row.data_json);
        if (item && typeof item === "object") {
          parsedItems.push(item);
        }
      }
      partial[col] = parsedItems;
    }
    const messagesByThread: Record<string, Message[]> = {};
    for (const t of partial.threads as Array<{ id: string }>) {
      if (t && typeof t.id === "string") messagesByThread[t.id] = [];
    }
    const msgRows = this.db.prepare("SELECT thread_id, data_json FROM messages ORDER BY thread_id ASC, position ASC").all() as Array<{ thread_id: string; data_json: string }>;
    for (const row of msgRows) {
      const parsedMsg = safeParseJson<Message>(row.data_json);
      if (parsedMsg && typeof parsedMsg === "object" && typeof parsedMsg.id === "string") {
        (messagesByThread[row.thread_id] ??= []).push(parsedMsg);
      }
    }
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
      prunedNeedsYou
    ) {
      this.persistFullSnapshot(loaded);
    }
    return loaded;
  }

  public close(): void {
    this.db.close();
  }
}
