import fs from "node:fs";
import path from "node:path";
import {
  type AppLocale,
  type BuiltinLocale,
  EN_US_STRINGS,
  type I18nStateSnapshot,
  type LanguagePackMeta,
  type LanguagePackPayload,
  type LanguagePackSkillMeta,
  OFFICIAL_LANGUAGE_PACKS,
} from "@3pace/shared";

export const DEFAULT_APP_LOCALE: BuiltinLocale = "en-US";

const PROTECTED_LOCALE = "en-US";
const SAFE_LOCALE_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/;

const OFFICIAL_PACK_BY_LOWER = new Map<string, LanguagePackPayload>(
  OFFICIAL_LANGUAGE_PACKS.map((p) => [p.locale.toLowerCase(), p]),
);

interface PersistedI18nConfig {
  locale: AppLocale;
  removedLocales?: string[];
  updatedAt?: number;
}

interface StoredLanguagePackFile extends LanguagePackPayload {
  updatedAt?: number;
}

export interface ActiveLanguagePack {
  locale: AppLocale;
  name: string;
  nativeName: string;
  systemPrompt?: string;
  skills: Record<string, LanguagePackSkillMeta>;
  strings: Record<string, string>;
  ttsLang?: string;
}

function getI18nConfigPath(dataDir: string): string {
  return path.join(dataDir, "i18n.json");
}

function getLanguagePacksDir(dataDir: string): string {
  return path.join(dataDir, "language-packs");
}

function assertValidLocaleTag(rawLocale: string): string {
  const trimmed = String(rawLocale ?? "").trim();
  if (!trimmed || !SAFE_LOCALE_RE.test(trimmed)) {
    throw new Error(`Invalid locale identifier: ${rawLocale}`);
  }
  return trimmed;
}

function isProtectedLocale(locale: string): boolean {
  return locale.trim().toLowerCase() === PROTECTED_LOCALE.toLowerCase();
}

function getLanguagePackFilePath(dataDir: string, locale: string): string {
  const safeLocale = assertValidLocaleTag(locale);
  const dir = path.resolve(getLanguagePacksDir(dataDir));
  const target = path.resolve(dir, `${safeLocale}.json`);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error(`Invalid language pack path for locale: ${locale}`);
  }
  return target;
}

function sanitizeStringsRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || typeof v !== "string") continue;
    const val = v.trim();
    if (val.length > 0) {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeSkillsRecord(raw: unknown): Record<string, LanguagePackSkillMeta> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, LanguagePackSkillMeta> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const obj = v as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    const description = typeof obj.description === "string" ? obj.description.trim() : "";
    const prompt = typeof obj.prompt === "string" && obj.prompt.trim() ? obj.prompt.trim() : undefined;
    if (!name && !description && !prompt) continue;
    out[key] = {
      name: name || key,
      description,
      ...(prompt ? { prompt } : {}),
    };
  }
  return out;
}

function sanitizeRemovedLocales(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || !SAFE_LOCALE_RE.test(trimmed) || isProtectedLocale(trimmed)) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    const official = OFFICIAL_PACK_BY_LOWER.get(lower);
    out.push(official ? official.locale : trimmed);
  }
  return out;
}

function readPersistedConfig(dataDir: string): PersistedI18nConfig {
  const filePath = getI18nConfigPath(dataDir);
  if (!fs.existsSync(filePath)) {
    return { locale: DEFAULT_APP_LOCALE, removedLocales: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedI18nConfig>;
    const locale =
      typeof raw.locale === "string" && SAFE_LOCALE_RE.test(raw.locale.trim())
        ? raw.locale.trim()
        : DEFAULT_APP_LOCALE;
    const removedLocales = sanitizeRemovedLocales(raw.removedLocales);
    return {
      locale,
      removedLocales,
      ...(typeof raw.updatedAt === "number" ? { updatedAt: raw.updatedAt } : {}),
    };
  } catch {
    return { locale: DEFAULT_APP_LOCALE, removedLocales: [] };
  }
}

function writePersistedConfig(
  dataDir: string,
  config: { locale: AppLocale; removedLocales: string[] },
): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getI18nConfigPath(dataDir);
  const removedLocales = sanitizeRemovedLocales(config.removedLocales);
  const payload: PersistedI18nConfig = {
    locale: config.locale,
    ...(removedLocales.length > 0 ? { removedLocales } : {}),
    updatedAt: Date.now(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function readDiskPackFiles(dataDir: string): Map<string, StoredLanguagePackFile> {
  const map = new Map<string, StoredLanguagePackFile>();
  const dir = getLanguagePacksDir(dataDir);
  if (!fs.existsSync(dir)) return map;
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return map;
  }
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    const fullPath = path.join(dir, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as Partial<StoredLanguagePackFile>;
      const rawLocale =
        typeof parsed.locale === "string" && parsed.locale.trim()
          ? parsed.locale.trim()
          : entry.slice(0, -5);
      if (!SAFE_LOCALE_RE.test(rawLocale) || isProtectedLocale(rawLocale)) continue;
      const official = OFFICIAL_PACK_BY_LOWER.get(rawLocale.toLowerCase());
      const canonicalLocale = official ? official.locale : rawLocale;
      const strings = sanitizeStringsRecord(parsed.strings);
      const skills = sanitizeSkillsRecord(parsed.skills);
      const systemPrompt =
        typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()
          ? parsed.systemPrompt.trim()
          : undefined;
      const name =
        typeof parsed.name === "string" && parsed.name.trim()
          ? parsed.name.trim()
          : official?.name ?? canonicalLocale;
      const nativeName =
        typeof parsed.nativeName === "string" && parsed.nativeName.trim()
          ? parsed.nativeName.trim()
          : official?.nativeName ?? name;
      map.set(canonicalLocale, {
        locale: canonicalLocale,
        name,
        nativeName,
        author:
          typeof parsed.author === "string" && parsed.author.trim()
            ? parsed.author.trim()
            : official?.author ?? "Custom",
        version:
          typeof parsed.version === "string" && parsed.version.trim()
            ? parsed.version.trim()
            : official?.version ?? "1.0.0",
        ...(typeof parsed.ttsLang === "string" && parsed.ttsLang.trim()
          ? { ttsLang: parsed.ttsLang.trim() }
          : official?.ttsLang
            ? { ttsLang: official.ttsLang }
            : {}),
        ...(systemPrompt ? { systemPrompt } : {}),
        ...(Object.keys(skills).length > 0 ? { skills } : {}),
        strings,
        updatedAt:
          typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
            ? parsed.updatedAt
            : Math.round(stat.mtimeMs),
      });
    } catch {
      // Ignore malformed pack JSON
    }
  }
  return map;
}

interface ResolvedPackRecord {
  meta: LanguagePackMeta;
  payload: ActiveLanguagePack;
}

function buildAvailablePacks(
  dataDir: string,
): {
  config: PersistedI18nConfig;
  diskPacks: Map<string, StoredLanguagePackFile>;
  available: Map<string, ResolvedPackRecord>;
  orderedMeta: LanguagePackMeta[];
} {
  const config = readPersistedConfig(dataDir);
  const removedLower = new Set((config.removedLocales ?? []).map((l) => l.toLowerCase()));
  const diskPacks = readDiskPackFiles(dataDir);
  const available = new Map<string, ResolvedPackRecord>();
  const orderedMeta: LanguagePackMeta[] = [];

  // 1. All 6 official bundled packs (unless deleted via removedLocales and not overridden on disk)
  for (const official of OFFICIAL_LANGUAGE_PACKS) {
    const lower = official.locale.toLowerCase();
    const diskOverride = diskPacks.get(official.locale);
    if (!isProtectedLocale(official.locale) && removedLower.has(lower) && !diskOverride) {
      continue;
    }

    const mergedStrings = diskOverride
      ? { ...official.strings, ...diskOverride.strings }
      : { ...official.strings };
    const mergedSkills = diskOverride
      ? { ...(official.skills ?? {}), ...(diskOverride.skills ?? {}) }
      : { ...(official.skills ?? {}) };
    const systemPrompt = diskOverride?.systemPrompt ?? official.systemPrompt;
    const name = diskOverride?.name ?? official.name;
    const nativeName = diskOverride?.nativeName ?? official.nativeName;
    const ttsLang = diskOverride?.ttsLang ?? official.ttsLang;
    const author = diskOverride?.author ?? official.author;
    const version = diskOverride?.version ?? official.version;

    const meta: LanguagePackMeta = {
      locale: official.locale,
      name,
      nativeName,
      builtin: true,
      installed: true,
      author,
      version,
      entryCount: Object.keys(mergedStrings).length,
      ttsLang,
      hasSystemPrompt: Boolean(systemPrompt),
      skillCount: Object.keys(mergedSkills).length,
      ...(diskOverride?.updatedAt ? { updatedAt: diskOverride.updatedAt } : {}),
    };
    const payload: ActiveLanguagePack = {
      locale: official.locale,
      name,
      nativeName,
      ...(systemPrompt ? { systemPrompt } : {}),
      skills: mergedSkills,
      strings: mergedStrings,
      ...(ttsLang ? { ttsLang } : {}),
    };

    available.set(lower, { meta, payload });
    orderedMeta.push(meta);
  }

  // 2. Additional custom packs on disk (e.g. fr-FR, de-DE, AI-authored packs)
  for (const custom of diskPacks.values()) {
    const lower = custom.locale.toLowerCase();
    if (available.has(lower)) continue;

    const skills = custom.skills ? { ...custom.skills } : {};
    const strings = { ...custom.strings };
    const meta: LanguagePackMeta = {
      locale: custom.locale,
      name: custom.name,
      nativeName: custom.nativeName,
      builtin: false,
      installed: true,
      author: custom.author,
      version: custom.version,
      entryCount: Object.keys(strings).length,
      ttsLang: custom.ttsLang,
      hasSystemPrompt: Boolean(custom.systemPrompt),
      skillCount: Object.keys(skills).length,
      updatedAt: custom.updatedAt,
    };
    const payload: ActiveLanguagePack = {
      locale: custom.locale,
      name: custom.name,
      nativeName: custom.nativeName,
      ...(custom.systemPrompt ? { systemPrompt: custom.systemPrompt } : {}),
      skills,
      strings,
      ...(custom.ttsLang ? { ttsLang: custom.ttsLang } : {}),
    };

    available.set(lower, { meta, payload });
    orderedMeta.push(meta);
  }

  return { config, diskPacks, available, orderedMeta };
}

export function getActiveLocale(dataDir: string): AppLocale {
  const { config, available } = buildAvailablePacks(dataDir);
  const matched = available.get(config.locale.trim().toLowerCase());
  return matched ? matched.payload.locale : DEFAULT_APP_LOCALE;
}

export function getActiveLanguagePack(dataDir: string): ActiveLanguagePack {
  const { config, available } = buildAvailablePacks(dataDir);
  const matched =
    available.get(config.locale.trim().toLowerCase()) ??
    available.get(DEFAULT_APP_LOCALE.toLowerCase());
  if (matched) {
    return {
      ...matched.payload,
      strings: { ...matched.payload.strings },
      skills: { ...matched.payload.skills },
    };
  }
  return {
    locale: DEFAULT_APP_LOCALE,
    name: "English (US)",
    nativeName: "English",
    strings: { ...EN_US_STRINGS },
    skills: {},
    ttsLang: "en-US",
  };
}

export function getI18nState(dataDir: string): I18nStateSnapshot {
  const { config, available, orderedMeta } = buildAvailablePacks(dataDir);
  const matched =
    available.get(config.locale.trim().toLowerCase()) ??
    available.get(DEFAULT_APP_LOCALE.toLowerCase());
  const active = matched?.payload;

  return {
    locale: active?.locale ?? DEFAULT_APP_LOCALE,
    packs: orderedMeta,
    activeStrings: active ? { ...active.strings } : { ...EN_US_STRINGS },
    ...(active?.systemPrompt ? { activeSystemPrompt: active.systemPrompt } : {}),
    activeSkills: active ? { ...active.skills } : {},
  };
}

export function setActiveLocale(dataDir: string, locale: string): I18nStateSnapshot {
  const safeLocale = assertValidLocaleTag(locale);
  const { config, available } = buildAvailablePacks(dataDir);
  const matched = available.get(safeLocale.toLowerCase());
  if (!matched) {
    throw new Error(`Language pack is not installed: ${safeLocale}`);
  }
  writePersistedConfig(dataDir, {
    locale: matched.payload.locale,
    removedLocales: config.removedLocales ?? [],
  });
  return getI18nState(dataDir);
}

/**
 * Kept for backward compatibility. Restores a removed bundled official language pack.
 */
export function installStarterLanguagePack(dataDir: string, locale: string): I18nStateSnapshot {
  const safeLocale = assertValidLocaleTag(locale);
  const official = OFFICIAL_PACK_BY_LOWER.get(safeLocale.toLowerCase());
  if (!official) {
    throw new Error(`Starter language pack not found: ${safeLocale}`);
  }
  const config = readPersistedConfig(dataDir);
  const nextRemoved = (config.removedLocales ?? []).filter(
    (l) => l.toLowerCase() !== official.locale.toLowerCase(),
  );
  if (nextRemoved.length !== (config.removedLocales ?? []).length) {
    writePersistedConfig(dataDir, {
      locale: config.locale,
      removedLocales: nextRemoved,
    });
  }
  return getI18nState(dataDir);
}

export function importLanguagePack(
  dataDir: string,
  payload: LanguagePackPayload,
  options?: { activate?: boolean },
): I18nStateSnapshot {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid language pack payload");
  }
  const safeLocale = assertValidLocaleTag(payload.locale);
  if (isProtectedLocale(safeLocale)) {
    throw new Error(`Cannot overwrite default language pack: ${PROTECTED_LOCALE}`);
  }
  const official = OFFICIAL_PACK_BY_LOWER.get(safeLocale.toLowerCase());
  const canonicalLocale = official ? official.locale : safeLocale;

  const name =
    typeof payload.name === "string" && payload.name.trim()
      ? payload.name.trim()
      : official?.name ?? "";
  if (!name) {
    throw new Error("Language pack requires a non-empty name");
  }
  const nativeName =
    typeof payload.nativeName === "string" && payload.nativeName.trim()
      ? payload.nativeName.trim()
      : official?.nativeName ?? name;
  const strings = sanitizeStringsRecord(payload.strings);
  const skills = sanitizeSkillsRecord(payload.skills);
  const systemPrompt =
    typeof payload.systemPrompt === "string" && payload.systemPrompt.trim()
      ? payload.systemPrompt.trim()
      : undefined;

  if (
    Object.keys(strings).length === 0 &&
    !systemPrompt &&
    Object.keys(skills).length === 0
  ) {
    throw new Error("Language pack must include at least one translation entry in strings");
  }

  const dir = getLanguagePacksDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = getLanguagePackFilePath(dataDir, canonicalLocale);
  const stored: StoredLanguagePackFile = {
    locale: canonicalLocale,
    name,
    nativeName,
    author:
      typeof payload.author === "string" && payload.author.trim()
        ? payload.author.trim()
        : official?.author ?? "Community",
    version:
      typeof payload.version === "string" && payload.version.trim()
        ? payload.version.trim()
        : "1.0.0",
    ...(typeof payload.ttsLang === "string" && payload.ttsLang.trim()
      ? { ttsLang: payload.ttsLang.trim() }
      : official?.ttsLang
        ? { ttsLang: official.ttsLang }
        : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(Object.keys(skills).length > 0 ? { skills } : {}),
    strings,
    updatedAt: Date.now(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(stored, null, 2)}\n`, "utf8");

  // Remove from removedLocales if previously deleted, and optionally activate immediately
  const config = readPersistedConfig(dataDir);
  const nextRemoved = (config.removedLocales ?? []).filter(
    (l) => l.toLowerCase() !== canonicalLocale.toLowerCase(),
  );
  const nextLocale = options?.activate ? canonicalLocale : config.locale;
  if (
    options?.activate ||
    nextRemoved.length !== (config.removedLocales ?? []).length
  ) {
    writePersistedConfig(dataDir, {
      locale: nextLocale,
      removedLocales: nextRemoved,
    });
  }

  return getI18nState(dataDir);
}

export function deleteLanguagePack(dataDir: string, locale: string): I18nStateSnapshot {
  const safeLocale = assertValidLocaleTag(locale);
  if (isProtectedLocale(safeLocale)) {
    throw new Error(`Cannot delete default language pack: ${PROTECTED_LOCALE}`);
  }

  const diskPacks = readDiskPackFiles(dataDir);
  const official = OFFICIAL_PACK_BY_LOWER.get(safeLocale.toLowerCase());
  const matchedDiskLocale = Array.from(diskPacks.keys()).find(
    (k) => k.toLowerCase() === safeLocale.toLowerCase(),
  );
  const canonicalLocale = official?.locale ?? matchedDiskLocale ?? safeLocale;

  // Unlink disk file if present (custom pack or disk override of an official pack)
  const filePath = getLanguagePackFilePath(dataDir, canonicalLocale);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }

  const config = readPersistedConfig(dataDir);
  const nextRemoved = new Set(config.removedLocales ?? []);
  if (official) {
    nextRemoved.add(official.locale);
  }
  const nextLocale =
    config.locale.toLowerCase() === canonicalLocale.toLowerCase()
      ? DEFAULT_APP_LOCALE
      : config.locale;

  writePersistedConfig(dataDir, {
    locale: nextLocale,
    removedLocales: Array.from(nextRemoved),
  });

  return getI18nState(dataDir);
}
