import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AboutMeCategory,
  AboutMeMemoryItem,
  AiEngineId,
  Bot,
  MiniAppItem,
  Project,
  RoutineItem,
  SkillItem,
  ThinkingModulePreset,
  UserSettings,
  WorkerDefaultTier,
} from "@3pace/shared";
import QRCode from "qrcode";
import type { ThreePaceStore } from "../db.ts";

export type { UserSettings, WorkerDefaultTier };

const VALID_WORKER_DEFAULT_TIERS = new Set<WorkerDefaultTier>(["T1", "T2", "T3", "T4"]);

export function normalizeWorkerDefaultTier(raw: unknown): WorkerDefaultTier {
  if (typeof raw === "string") {
    const upper = raw.trim().toUpperCase() as WorkerDefaultTier;
    if (VALID_WORKER_DEFAULT_TIERS.has(upper)) return upper;
  }
  return "T3";
}

export interface StorageAndUsageStats {
  dbBytes: number;
  totalBytes: number;
  counts: {
    bots: number;
    groups: number;
    threads: number;
    messages: number;
    docs: number;
    miniApps: number;
    routines: number;
  };
  usage: {
    totalMessages: number;
    botMessages: number;
    activeBots: number;
  };
}

export interface ThreePaceBackupImportResult {
  ok: true;
  imported: {
    bots: number;
    groups: number;
    docs: number;
    miniApps: number;
    routines: number;
    friends: number;
    projects: number;
    skills: number;
    thinkingPresets: number;
    workflows: number;
  };
}

export interface MaskedVaultKey {
  id: string;
  name: string;
  hint: string;
  updatedAt: number;
}

export interface PairingInfo {
  ok: true;
  lanIp: string;
  port: number;
  mobileUrl: string;
  localUrl: string;
  qrSvg: string;
  irohNodeId: string;
  p2pOnline: boolean;
  deviceName: string;
  pairedDevices: Array<{
    id: string;
    name: string;
    platform: string;
    online: boolean;
    lastSeenAt: number;
  }>;
}

function defaultSettings(currentName: string, cadenceEnabled: boolean): UserSettings {
  return {
    profile: {
      name: currentName,
      aboutMe: "",
      launchAtLogin: false,
    },
    appearance: {
      theme: "light",
      sendKey: "enter",
      notifications: true,
      sound: true,
      chatWidth: "normal",
      fontSize: "md",
      density: "comfortable",
    },
    p2p: {
      relayFallback: true,
      remoteAccess: true,
    },
    voice: {
      ttsEnabled: true,
      ttsAutoRead: false,
      ttsRate: 1.0,
      ttsVoice: "",
      whisperPythonPath: "",
    },
    security: {
      readDefaultAllow: true,
      writeConfirmCard: true,
      shieldPrivateMem: true,
    },
    ai: {
      fallbackModel: "",
      cadencePreview: cadenceEnabled,
      groupTimeoutSec: 90,
      maxConcurrency: 6,
      turnTimeoutSec: 600,
      workerDefaultTier: "T3",
    },
    workerDefaultTier: "T3",
  };
}

function settingsPath(dataDir: string): string {
  return path.join(dataDir, "settings.json");
}

function vaultPath(dataDir: string): string {
  return path.join(dataDir, "vault.json");
}

function cadencePath(dataDir: string): string {
  return path.join(dataDir, "preview-cadence.json");
}

function readCadenceEnabled(dataDir: string): boolean {
  try {
    const raw = fs.readFileSync(cadencePath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as { enabled?: boolean };
    return Boolean(parsed.enabled);
  } catch {
    return false;
  }
}

function writeCadenceEnabled(dataDir: string, enabled: boolean): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const payload = { enabled, acceptMs: 1000, thinkMs: 1000, replyMs: 1000 };
  fs.writeFileSync(cadencePath(dataDir), `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

function maskSecret(secret: string): string {
  const s = secret.trim();
  if (s.length <= 6) return "••••••";
  return `${s.slice(0, 3)}••••${s.slice(-3)}`;
}

const ABOUT_ME_CATEGORY_SET = new Set<AboutMeCategory>(["identity", "preference", "workspace", "taboo"]);

const ABOUT_ME_CATEGORY_LABELS: Record<AboutMeCategory, string> = {
  identity: "身份与职责",
  preference: "沟通与输出偏好",
  workspace: "工作流与环境",
  taboo: "禁忌与边界",
};

function sanitizeAboutMeItems(raw: unknown): AboutMeMemoryItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AboutMeMemoryItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Partial<AboutMeMemoryItem>;
    const content = String(rec.content ?? "").trim();
    if (!content && !rec.id) continue;
    const rawCat = String(rec.category ?? "preference") as AboutMeCategory;
    const category: AboutMeCategory = ABOUT_ME_CATEGORY_SET.has(rawCat) ? rawCat : "preference";
    out.push({
      id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `am_${crypto.randomBytes(4).toString("hex")}`,
      category,
      content,
      enabled: typeof rec.enabled === "boolean" ? rec.enabled : true,
    });
  }
  return out;
}

export function formatAboutMeFromItems(items: AboutMeMemoryItem[]): string {
  return items
    .filter((item) => item.enabled && item.content.trim().length > 0)
    .map((item) => `- [${ABOUT_ME_CATEGORY_LABELS[item.category] ?? item.category}] ${item.content.trim()}`)
    .join("\n");
}

export function loadUserSettings(store: ThreePaceStore): UserSettings {
  const snap = store.getSnapshot();
  const base = defaultSettings(snap.me.name ?? "", readCadenceEnabled(store.dataDir));
  try {
    const raw = fs.readFileSync(settingsPath(store.dataDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    const aboutMeItems = sanitizeAboutMeItems(parsed.profile?.aboutMeItems);
    return {
      profile: {
        ...base.profile,
        ...(parsed.profile ?? {}),
        name: snap.me.name || parsed.profile?.name || "",
        aboutMe: typeof parsed.profile?.aboutMe === "string"
          ? parsed.profile.aboutMe
          : aboutMeItems
            ? formatAboutMeFromItems(aboutMeItems)
            : "",
        ...(aboutMeItems !== undefined ? { aboutMeItems } : {}),
      },
      appearance: { ...base.appearance, ...(parsed.appearance ?? {}) },
      p2p: { ...base.p2p, ...(parsed.p2p ?? {}) },
      voice: { ...base.voice, ...(parsed.voice ?? {}) },
      security: { ...base.security, ...(parsed.security ?? {}) },
      ai: {
        ...base.ai,
        ...(parsed.ai ?? {}),
        cadencePreview: readCadenceEnabled(store.dataDir),
        workerDefaultTier: normalizeWorkerDefaultTier(
          parsed.ai?.workerDefaultTier ?? parsed.workerDefaultTier ?? base.ai.workerDefaultTier,
        ),
      },
      workerDefaultTier: normalizeWorkerDefaultTier(
        parsed.ai?.workerDefaultTier ?? parsed.workerDefaultTier ?? base.ai.workerDefaultTier,
      ),
    };
  } catch {
    return base;
  }
}

export function saveUserSettings(
  store: ThreePaceStore,
  patch: Partial<{
    profile: Partial<UserSettings["profile"]>;
    appearance: Partial<UserSettings["appearance"]>;
    p2p: Partial<UserSettings["p2p"]>;
    voice: Partial<UserSettings["voice"]>;
    security: Partial<UserSettings["security"]>;
    ai: Partial<UserSettings["ai"]>;
    workerDefaultTier: WorkerDefaultTier;
  }>,
): UserSettings {
  const current = loadUserSettings(store);
  const incomingItems =
    patch.profile && "aboutMeItems" in patch.profile
      ? sanitizeAboutMeItems(patch.profile.aboutMeItems)
      : current.profile.aboutMeItems;

  const resolvedWorkerDefaultTier = normalizeWorkerDefaultTier(
    patch.ai?.workerDefaultTier ??
      patch.workerDefaultTier ??
      current.ai.workerDefaultTier ??
      current.workerDefaultTier,
  );

  const next: UserSettings = {
    profile: {
      ...current.profile,
      ...(patch.profile ?? {}),
      ...(incomingItems !== undefined ? { aboutMeItems: incomingItems } : {}),
    },
    appearance: { ...current.appearance, ...(patch.appearance ?? {}) },
    p2p: { ...current.p2p, ...(patch.p2p ?? {}) },
    voice: { ...current.voice, ...(patch.voice ?? {}) },
    security: { ...current.security, ...(patch.security ?? {}) },
    ai: { ...current.ai, ...(patch.ai ?? {}), workerDefaultTier: resolvedWorkerDefaultTier },
    workerDefaultTier: resolvedWorkerDefaultTier,
  };

  if (patch.profile && Array.isArray(patch.profile.aboutMeItems) && incomingItems) {
    const aboutMeExplicitlyOverridden =
      typeof patch.profile.aboutMe === "string" && patch.profile.aboutMe !== current.profile.aboutMe;
    if (!aboutMeExplicitlyOverridden) {
      next.profile.aboutMe = formatAboutMeFromItems(incomingItems);
    }
  }

  // Clamp numeric settings
  next.voice.ttsRate = Math.max(0.6, Math.min(1.8, Number(next.voice.ttsRate) || 1.0));
  next.ai.groupTimeoutSec = Math.max(15, Math.min(600, Math.round(Number(next.ai.groupTimeoutSec) || 90)));
  next.ai.maxConcurrency = Math.max(1, Math.min(20, Math.round(Number(next.ai.maxConcurrency) || 6)));
  const rawTurnTimeout = next.ai.turnTimeoutSec === undefined ? 600 : Number(next.ai.turnTimeoutSec);
  if (!Number.isFinite(rawTurnTimeout)) {
    next.ai.turnTimeoutSec = 600;
  } else if (rawTurnTimeout === 0) {
    next.ai.turnTimeoutSec = 0;
  } else {
    next.ai.turnTimeoutSec = Math.max(300, Math.min(1800, Math.round(rawTurnTimeout)));
  }
  if (next.appearance.fontSize !== "sm" && next.appearance.fontSize !== "md" && next.appearance.fontSize !== "lg") {
    next.appearance.fontSize = "md";
  }
  if (next.appearance.density !== "compact" && next.appearance.density !== "comfortable") {
    next.appearance.density = "comfortable";
  }

  fs.mkdirSync(store.dataDir, { recursive: true });
  fs.writeFileSync(settingsPath(store.dataDir), `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });

  if (patch.ai && typeof patch.ai.cadencePreview === "boolean") {
    writeCadenceEnabled(store.dataDir, patch.ai.cadencePreview);
  }

  if (patch.profile && typeof patch.profile.name === "string" && patch.profile.name.trim()) {
    const trimmed = patch.profile.name.trim().slice(0, 32);
    next.profile.name = trimmed;
    store.mutate("profile_updated", (snap) => {
      snap.me.name = trimmed;
    });
  }

  return next;
}

export interface VaultKeyRecord {
  id: string;
  name: string;
  value: string;
  updatedAt: number;
}

export function loadVaultKeys(dataDir: string): VaultKeyRecord[] {
  try {
    const raw = fs.readFileSync(vaultPath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as VaultKeyRecord[]) : [];
  } catch {
    return [];
  }
}

function writeStoredVault(dataDir: string, keys: VaultKeyRecord[]): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(vaultPath(dataDir), `${JSON.stringify(keys, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function listVaultKeys(dataDir: string): MaskedVaultKey[] {
  return loadVaultKeys(dataDir).map((k) => ({
    id: k.id,
    name: k.name,
    hint: maskSecret(k.value),
    updatedAt: k.updatedAt,
  }));
}

export function upsertVaultKey(dataDir: string, input: { name: string; value: string }): MaskedVaultKey[] {
  const name = input.name.trim().slice(0, 64);
  const value = input.value.trim();
  if (!name || !value) {
    throw new Error("密钥名称和内容不能为空");
  }
  const existing = loadVaultKeys(dataDir);
  const now = Date.now();
  const idx = existing.findIndex((k) => k.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    existing[idx] = { ...existing[idx]!, name, value, updatedAt: now };
  } else {
    existing.unshift({ id: `vk_${crypto.randomBytes(5).toString("hex")}`, name, value, updatedAt: now });
  }
  writeStoredVault(dataDir, existing);
  return listVaultKeys(dataDir);
}

export function deleteVaultKey(dataDir: string, id: string): MaskedVaultKey[] {
  const next = loadVaultKeys(dataDir).filter((k) => k.id !== id);
  writeStoredVault(dataDir, next);
  return listVaultKeys(dataDir);
}

function detectLanIp(): string {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ name: string; address: string; priority: number }> = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      let priority = 3;
      if (name === "en0" || name === "en1") priority = 0;
      else if (info.address.startsWith("192.168.")) priority = 1;
      else if (info.address.startsWith("10.")) priority = 2;
      candidates.push({ name, address: info.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? "127.0.0.1";
}

export async function getPairingInfo(store: ThreePaceStore, port: number): Promise<PairingInfo> {
  const snap = store.getSnapshot();
  const lanIp = detectLanIp();
  const isDevCockpit = (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev";
  const mobileQuery = isDevCockpit ? "?view=mobile&devCockpit=1" : "?view=mobile";
  const mobileUrl = `http://${lanIp}:${port}/${mobileQuery}`;
  const localUrl = `http://127.0.0.1:${port}/${mobileQuery}`;
  const qrSvg = await QRCode.toString(mobileUrl, {
    type: "svg",
    margin: 1,
    width: 184,
    color: { dark: "#111111", light: "#ffffff" },
  });
  return {
    ok: true,
    lanIp,
    port,
    mobileUrl,
    localUrl,
    qrSvg,
    irohNodeId: snap.me.irohNodeId,
    p2pOnline: snap.me.p2pOnline,
    deviceName: isDevCockpit ? "3pace Dev" : snap.me.deviceName,
    pairedDevices: snap.me.pairedDevices ?? [],
  };
}

export function getStorageAndUsageStats(store: ThreePaceStore): StorageAndUsageStats {
  const snap = store.getSnapshot();
  let dbBytes = 0;
  try {
    dbBytes = fs.statSync(store.dbPath).size;
  } catch {
    dbBytes = 0;
  }

  let totalBytes = 0;
  try {
    const entries = fs.readdirSync(store.dataDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(store.dataDir, entry.name);
      try {
        if (entry.isFile()) {
          totalBytes += fs.statSync(fullPath).size;
        } else if (entry.isDirectory()) {
          const subEntries = fs.readdirSync(fullPath, { withFileTypes: true });
          for (const sub of subEntries) {
            if (!sub.isFile()) continue;
            try {
              totalBytes += fs.statSync(path.join(fullPath, sub.name)).size;
            } catch {
              /* ignore */
            }
          }
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    totalBytes = dbBytes;
  }

  let totalMessages = 0;
  let botMessages = 0;
  for (const list of Object.values(snap.messagesByThread)) {
    if (!Array.isArray(list)) continue;
    totalMessages += list.length;
    for (const msg of list) {
      if (msg.role === "bot") botMessages += 1;
    }
  }

  return {
    dbBytes,
    totalBytes: Math.max(totalBytes, dbBytes),
    counts: {
      bots: snap.bots.length,
      groups: snap.groups.length,
      threads: snap.threads.length,
      messages: totalMessages,
      docs: snap.docs.length,
      miniApps: snap.miniApps.length,
      routines: snap.routines.length,
    },
    usage: {
      totalMessages,
      botMessages,
      activeBots: snap.bots.length,
    },
  };
}

function makeBackupId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
}

function mergeArrayById<T extends { id: string }>(target: T[], incoming: unknown): number {
  if (!Array.isArray(incoming)) return 0;
  const seen = new Set(target.map((item) => item.id));
  let added = 0;
  for (const raw of incoming) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<T>;
    if (typeof item.id !== "string" || !item.id.trim() || seen.has(item.id)) continue;
    target.push(item as T);
    seen.add(item.id);
    added += 1;
  }
  return added;
}

export function importThreePaceBackup(
  store: ThreePaceStore,
  payload: Record<string, unknown>,
): ThreePaceBackupImportResult {
  if (!payload || typeof payload !== "object") {
    throw new Error("无效的 3pace 备份文件格式");
  }
  const source =
    payload.bundle && typeof payload.bundle === "object" && !Array.isArray(payload.bundle)
      ? (payload.bundle as Record<string, unknown>)
      : payload;

  const imported = {
    bots: 0,
    groups: 0,
    docs: 0,
    miniApps: 0,
    routines: 0,
    friends: 0,
    projects: 0,
    skills: 0,
    thinkingPresets: 0,
    workflows: 0,
  };

  store.mutate("backup_imported", (snap) => {
    const now = Date.now();
    imported.bots = mergeArrayById(snap.bots, source.bots);
    if (Array.isArray(source.botTemplates)) {
      const existingIds = new Set(snap.bots.map((b) => b.id));
      const existingNames = new Set(snap.bots.map((b) => b.name.trim().toLowerCase()));
      for (const raw of source.botTemplates) {
        if (!raw || typeof raw !== "object") continue;
        const tpl = raw as Partial<Bot>;
        const name = String(tpl.name ?? "").trim();
        if (!name) continue;
        const explicitId = typeof tpl.id === "string" && tpl.id.trim() ? tpl.id.trim() : "";
        if ((explicitId && existingIds.has(explicitId)) || (!explicitId && existingNames.has(name.toLowerCase()))) {
          continue;
        }
        const id = explicitId || makeBackupId("bot");
        const dmThreadId = typeof tpl.dmThreadId === "string" && tpl.dmThreadId.trim() ? tpl.dmThreadId.trim() : `thr_${id}`;
        const bot: Bot = {
          id,
          name,
          title: typeof tpl.title === "string" && tpl.title.trim() ? tpl.title.trim() : "通用智能助手",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          ownerDeviceName: snap.me.deviceName,
          avatarShape: tpl.avatarShape ?? "squircle",
          avatarColor: tpl.avatarColor ?? "teal",
          avatarCrop: tpl.avatarCrop ?? "mascot",
          avatarUrl: tpl.avatarUrl ?? null,
          mascotExpression: tpl.mascotExpression ?? "idle",
          engine: (tpl.engine ?? "codex") as AiEngineId,
          model: typeof tpl.model === "string" ? tpl.model : "",
          memoryGeneral: typeof tpl.memoryGeneral === "string" ? tpl.memoryGeneral : "",
          memoryOwnerPrivate: "",
          systemPrompt: typeof tpl.systemPrompt === "string" ? tpl.systemPrompt : `你是 ${name}。`,
          callPolicy: {
            allowedCallers: ["*"],
            allowChatAndRead: true,
            allowDocAndSheetWrite: true,
            allowShellExecution: true,
            allowMiniAppWrite: true,
            allowBrowserControl: true,
            allowOsControl: true,
            exposeOwnerPrivateMemoryInGroups: false,
            ...(tpl.callPolicy ?? {}),
          },
          skillIds: Array.isArray(tpl.skillIds) ? [...new Set(tpl.skillIds)] : [],
          busy: false,
          currentActivity: null,
          dmThreadId,
          createdAt: typeof tpl.createdAt === "number" ? tpl.createdAt : now,
        };
        snap.bots.push(bot);
        existingIds.add(id);
        existingNames.add(name.toLowerCase());
        imported.bots += 1;
      }
    }

    imported.friends = mergeArrayById(snap.friends, source.friends);
    imported.projects = mergeArrayById(snap.projects, source.projects);
    if (Array.isArray(source.projectSpecs)) {
      const existingIds = new Set(snap.projects.map((p) => p.id));
      const existingNames = new Set(snap.projects.map((p) => p.name.trim().toLowerCase()));
      for (const raw of source.projectSpecs) {
        if (!raw || typeof raw !== "object") continue;
        const spec = raw as Partial<Project>;
        const name = String(spec.name ?? "").trim();
        if (!name) continue;
        const explicitId = typeof spec.id === "string" && spec.id.trim() ? spec.id.trim() : "";
        if ((explicitId && existingIds.has(explicitId)) || (!explicitId && existingNames.has(name.toLowerCase()))) {
          continue;
        }
        const id = explicitId || makeBackupId("proj");
        const project: Project = {
          id,
          name,
          description: typeof spec.description === "string" ? spec.description : "",
          sharedMarkdown: typeof spec.sharedMarkdown === "string" ? spec.sharedMarkdown : `# ${name}\n`,
          ...(Array.isArray(spec.normDocs) ? { normDocs: spec.normDocs } : {}),
          memberFriendIds: Array.isArray(spec.memberFriendIds) ? [...new Set(spec.memberFriendIds)] : [],
          botIds: Array.isArray(spec.botIds) ? [...new Set(spec.botIds)] : [],
          memberBotIds: Array.isArray(spec.memberBotIds) ? [...new Set(spec.memberBotIds)] : [],
          contentPolicy: {
            allowMemberDocEdit: true,
            allowMemberSheetWrite: true,
            allowMemberMiniAppWrite: false,
            allowMemberExport: false,
            allowExternalShare: false,
            ...(spec.contentPolicy ?? {}),
          },
          ownerNodeId: spec.ownerNodeId ?? (snap.me.irohNodeId || null),
          createdAt: typeof spec.createdAt === "number" ? spec.createdAt : now,
          updatedAt: typeof spec.updatedAt === "number" ? spec.updatedAt : now,
        };
        snap.projects.push(project);
        existingIds.add(id);
        existingNames.add(name.toLowerCase());
        imported.projects += 1;
      }
    }

    imported.groups = mergeArrayById(snap.groups, source.groups);
    imported.docs = mergeArrayById(snap.docs, source.docs);

    if (Array.isArray(source.miniApps)) {
      const existingIds = new Set(snap.miniApps.map((a) => a.id));
      const existingNames = new Set(snap.miniApps.map((a) => a.name.trim().toLowerCase()));
      for (const raw of source.miniApps) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Partial<MiniAppItem>;
        const explicitId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
        const name = String(item.name ?? "").trim();
        if (!explicitId && !name) continue;
        if ((explicitId && existingIds.has(explicitId)) || (!explicitId && existingNames.has(name.toLowerCase()))) {
          continue;
        }
        const id = explicitId || makeBackupId("app");
        const miniApp: MiniAppItem = {
          ...(item as MiniAppItem),
          id,
          name: name || id,
          description: typeof item.description === "string" ? item.description : "",
          kind: item.kind === "html" ? "html" : "url",
          readDefaultAllow: typeof item.readDefaultAllow === "boolean" ? item.readDefaultAllow : true,
          writeRequiresConfirmCard:
            typeof item.writeRequiresConfirmCard === "boolean" ? item.writeRequiresConfirmCard : true,
          sessionSignedIn: typeof item.sessionSignedIn === "boolean" ? item.sessionSignedIn : false,
          updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : now,
        };
        snap.miniApps.push(miniApp);
        existingIds.add(id);
        existingNames.add(miniApp.name.toLowerCase());
        imported.miniApps += 1;
      }
    }

    if (Array.isArray(source.routines)) {
      const existingIds = new Set(snap.routines.map((r) => r.id));
      const existingNames = new Set(snap.routines.map((r) => r.name.trim().toLowerCase()));
      for (const raw of source.routines) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Partial<RoutineItem>;
        const explicitId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
        const name = String(item.name ?? "").trim();
        if (!explicitId && !name) continue;
        if ((explicitId && existingIds.has(explicitId)) || (!explicitId && existingNames.has(name.toLowerCase()))) {
          continue;
        }
        const id = explicitId || makeBackupId("rtn");
        const routine: RoutineItem = {
          id,
          name: name || id,
          botId: typeof item.botId === "string" && item.botId.trim() ? item.botId.trim() : (snap.bots[0]?.id ?? snap.me.assistantBotId ?? "bot_system"),
          projectId: item.projectId ?? null,
          targetGroupId: item.targetGroupId ?? null,
          scheduleLabel: typeof item.scheduleLabel === "string" && item.scheduleLabel.trim() ? item.scheduleLabel.trim() : "每日 09:00",
          cronExpr: typeof item.cronExpr === "string" && item.cronExpr.trim() ? item.cronExpr.trim() : "0 9 * * *",
          timezone: typeof item.timezone === "string" && item.timezone.trim() ? item.timezone.trim() : "Asia/Singapore",
          channel: item.channel === "telegram" || item.channel === "webhook" ? item.channel : "in_app",
          prompt: typeof item.prompt === "string" ? item.prompt : "",
          enabled: typeof item.enabled === "boolean" ? item.enabled : true,
          lastRunAt: item.lastRunAt ?? null,
          lastStatus: item.lastStatus ?? null,
          lastSummary: item.lastSummary ?? null,
        };
        snap.routines.push(routine);
        existingIds.add(id);
        existingNames.add(routine.name.toLowerCase());
        imported.routines += 1;
      }
    }

    snap.skills ??= [];
    if (Array.isArray(source.skills)) {
      const existingIds = new Set(snap.skills.map((s) => s.id));
      const existingSlugs = new Set(snap.skills.map((s) => (s.slug || "").trim().toLowerCase()).filter(Boolean));
      for (const raw of source.skills) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Partial<SkillItem>;
        const explicitId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
        const name = String(item.name ?? "").trim();
        const slug = typeof item.slug === "string" && item.slug.trim() ? item.slug.trim() : "";
        if (!explicitId && !name && !slug) continue;
        if (
          (explicitId && existingIds.has(explicitId)) ||
          (!explicitId && slug && existingSlugs.has(slug.toLowerCase()))
        ) {
          continue;
        }
        const id = explicitId || makeBackupId("sk");
        const resolvedSlug = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || id;
        const skill: SkillItem = {
          id,
          name: name || resolvedSlug,
          slug: resolvedSlug,
          description: typeof item.description === "string" ? item.description : "",
          version: typeof item.version === "string" && item.version.trim() ? item.version.trim() : "1.0.0",
          author: typeof item.author === "string" && item.author.trim() ? item.author.trim() : (snap.me.name || "Imported"),
          installed: typeof item.installed === "boolean" ? item.installed : true,
          contentMd: typeof item.contentMd === "string" ? item.contentMd : "",
          category: item.category ?? null,
          ...(Array.isArray(item.modelRules) ? { modelRules: item.modelRules } : {}),
          ...(typeof item.isSuperpowerPreset === "boolean" ? { isSuperpowerPreset: item.isSuperpowerPreset } : {}),
          updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : now,
        };
        snap.skills.push(skill);
        existingIds.add(id);
        existingSlugs.add(resolvedSlug.toLowerCase());
        imported.skills += 1;
      }
    }

    snap.thinkingPresets ??= [];
    const rawThinkingPresets = source.thinkingPresets;
    let wrappedActivePresetId: string | null | undefined;
    let presetCandidates: unknown = rawThinkingPresets;
    if (rawThinkingPresets && typeof rawThinkingPresets === "object" && !Array.isArray(rawThinkingPresets)) {
      const wrapped = rawThinkingPresets as { presets?: unknown; activeThinkingPresetId?: unknown };
      presetCandidates = wrapped.presets;
      if (typeof wrapped.activeThinkingPresetId === "string" || wrapped.activeThinkingPresetId === null) {
        wrappedActivePresetId = wrapped.activeThinkingPresetId;
      }
    }
    if (Array.isArray(presetCandidates)) {
      const normalizedPresets = presetCandidates
        .filter((p): p is Partial<ThinkingModulePreset> => Boolean(p && typeof p === "object"))
        .map((p) => ({
          id: typeof p.id === "string" && p.id.trim() ? p.id.trim() : makeBackupId("preset"),
          name: typeof p.name === "string" && p.name.trim() ? p.name.trim() : "导入思维预设",
          ...(typeof p.description === "string" ? { description: p.description } : {}),
          slotSkillMap: p.slotSkillMap && typeof p.slotSkillMap === "object" ? p.slotSkillMap : {},
          ...(typeof p.isBuiltIn === "boolean" ? { isBuiltIn: p.isBuiltIn } : {}),
          updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : now,
        }));
      imported.thinkingPresets = mergeArrayById(snap.thinkingPresets, normalizedPresets);
    }

    snap.workflows ??= [];
    imported.workflows = mergeArrayById(snap.workflows, source.workflows);
    snap.mcpServers ??= [];
    mergeArrayById(snap.mcpServers, source.mcpServers);
    const incomingActivePresetId =
      typeof source.activeThinkingPresetId === "string" || source.activeThinkingPresetId === null
        ? source.activeThinkingPresetId
        : wrappedActivePresetId;
    if (
      (typeof incomingActivePresetId === "string" || incomingActivePresetId === null) &&
      !snap.activeThinkingPresetId
    ) {
      snap.activeThinkingPresetId = incomingActivePresetId;
    }
    mergeArrayById(snap.threads, source.threads);

    if (source.messagesByThread && typeof source.messagesByThread === "object" && !Array.isArray(source.messagesByThread)) {
      for (const [threadId, list] of Object.entries(source.messagesByThread as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        if (!Array.isArray(snap.messagesByThread[threadId])) {
          snap.messagesByThread[threadId] = [];
        }
        mergeArrayById(snap.messagesByThread[threadId]!, list);
      }
    }

    // Auto-create missing bot_dm / group / friend_dm threads for imported entities
    for (const bot of snap.bots) {
      const tid = bot.dmThreadId?.trim() || `thr_${bot.id}`;
      bot.dmThreadId = tid;
      if (!snap.threads.some((t) => t.id === tid || (t.kind === "bot_dm" && t.targetId === bot.id))) {
        snap.threads.push({
          id: tid,
          kind: "bot_dm",
          targetId: bot.id,
          title: bot.name,
          subtitle: bot.model ? `${bot.title} · ${bot.model}` : bot.title,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "从备份导入",
          lastMessageAt: now,
        });
      }
      snap.messagesByThread[tid] ??= [];
    }
    for (const group of snap.groups) {
      const tid = group.threadId?.trim() || `thr_${group.id}`;
      group.threadId = tid;
      if (!snap.threads.some((t) => t.id === tid || (t.kind === "group" && t.targetId === group.id))) {
        const projName = group.projectId ? (snap.projects.find((p) => p.id === group.projectId)?.name ?? null) : null;
        snap.threads.push({
          id: tid,
          kind: "group",
          targetId: group.id,
          title: group.name,
          projectId: group.projectId ?? null,
          projectName: projName,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "从备份导入",
          lastMessageAt: now,
        });
      }
      snap.messagesByThread[tid] ??= [];
    }
    for (const friend of snap.friends) {
      const tid = friend.dmThreadId?.trim() || `thr_dm_${friend.id}`;
      friend.dmThreadId = tid;
      if (!snap.threads.some((t) => t.id === tid || (t.kind === "friend_dm" && t.targetId === friend.id))) {
        snap.threads.push({
          id: tid,
          kind: "friend_dm",
          targetId: friend.id,
          title: friend.name,
          subtitle: friend.note ?? "",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "从备份导入",
          lastMessageAt: now,
        });
      }
      snap.messagesByThread[tid] ??= [];
    }
  });

  return { ok: true, imported };
}

export function resetLocalWorkspace(store: ThreePaceStore): { ok: true } {
  store.mutate("workspace_reset", (snap) => {
    snap.me.name = "";
    snap.me.assistantBotId = null;
    snap.me.onboardedAt = null;
    snap.friends = [];
    snap.projects = [];
    snap.bots = [];
    snap.groups = [];
    snap.threads = [];
    snap.messagesByThread = {};
    snap.needsYou = [];
    snap.taskLines = [];
    snap.reviewDiffs = [];
    snap.artifacts = [];
    snap.processes = [];
    snap.docs = [];
    snap.mountedFolders = [];
    snap.miniApps = [];
    snap.routines = [];
    snap.activeThinkingPresetId = null;
    snap.workflows = [];
    snap.inbox = [];
  });
  try {
    fs.rmSync(cadencePath(store.dataDir), { force: true });
  } catch {
    /* ignore */
  }
  return { ok: true };
}
