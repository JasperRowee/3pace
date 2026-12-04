import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AboutMeCategory, AboutMeMemoryItem } from "@3pace/shared";
import QRCode from "qrcode";
import type { ThreePaceStore } from "../db.ts";

export interface UserSettings {
  profile: {
    name: string;
    aboutMe: string;
    aboutMeItems?: AboutMeMemoryItem[];
    launchAtLogin: boolean;
  };
  appearance: {
    theme: "light" | "dark";
    sendKey: "enter" | "cmd_enter";
    notifications: boolean;
    sound: boolean;
    chatWidth: "normal" | "wide";
    fontSize: "sm" | "md" | "lg";
    density: "compact" | "comfortable";
  };
  p2p: {
    relayFallback: boolean;
    remoteAccess: boolean;
  };
  voice: {
    ttsEnabled: boolean;
    ttsAutoRead: boolean;
    ttsRate: number;
    ttsVoice: string;
    whisperPythonPath: string;
  };
  security: {
    readDefaultAllow: boolean;
    writeConfirmCard: boolean;
    shieldPrivateMem: boolean;
  };
  ai: {
    fallbackModel: string;
    cadencePreview: boolean;
    groupTimeoutSec: number;
    maxConcurrency: number;
    turnTimeoutSec?: number;
  };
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
    },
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
      },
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
  }>,
): UserSettings {
  const current = loadUserSettings(store);
  const incomingItems =
    patch.profile && "aboutMeItems" in patch.profile
      ? sanitizeAboutMeItems(patch.profile.aboutMeItems)
      : current.profile.aboutMeItems;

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
    ai: { ...current.ai, ...(patch.ai ?? {}) },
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
  const mobileUrl = `http://${lanIp}:${port}/?view=mobile`;
  const localUrl = `http://127.0.0.1:${port}/?view=mobile`;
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
    deviceName: snap.me.deviceName,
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
    imported.bots = mergeArrayById(snap.bots, source.bots);
    imported.friends = mergeArrayById(snap.friends, source.friends);
    imported.projects = mergeArrayById(snap.projects, source.projects);
    imported.groups = mergeArrayById(snap.groups, source.groups);
    imported.docs = mergeArrayById(snap.docs, source.docs);
    imported.miniApps = mergeArrayById(snap.miniApps, source.miniApps);
    imported.routines = mergeArrayById(snap.routines, source.routines);
    snap.skills ??= [];
    imported.skills = mergeArrayById(snap.skills, source.skills);
    snap.thinkingPresets ??= [];
    imported.thinkingPresets = mergeArrayById(snap.thinkingPresets, source.thinkingPresets);
    snap.workflows ??= [];
    imported.workflows = mergeArrayById(snap.workflows, source.workflows);
    snap.mcpServers ??= [];
    mergeArrayById(snap.mcpServers, source.mcpServers);
    if (
      (typeof source.activeThinkingPresetId === "string" || source.activeThinkingPresetId === null) &&
      !snap.activeThinkingPresetId
    ) {
      snap.activeThinkingPresetId = source.activeThinkingPresetId;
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
  });

  return { ok: true, imported };
}

export function resetLocalWorkspace(store: ThreePaceStore): { ok: true } {
  store.mutate("workspace_reset", (snap) => {
    snap.me.name = "";
    snap.me.assistantBotId = null;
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
  });
  try {
    fs.rmSync(cadencePath(store.dataDir), { force: true });
  } catch {
    /* ignore */
  }
  return { ok: true };
}
