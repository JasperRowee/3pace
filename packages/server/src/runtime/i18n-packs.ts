import fs from "node:fs";
import path from "node:path";
import {
  type AppLocale,
  BUILTIN_INSTALLABLE_PACKS,
  BUILTIN_LANGUAGE_PACKS,
  BUILTIN_LOCALE_DICTIONARIES,
  type BuiltinLocale,
  EN_US_STRINGS,
  type I18nStateSnapshot,
  type LanguagePackMeta,
  type LanguagePackPayload,
  ZH_CN_STRINGS,
} from "@3pace/shared";

export const DEFAULT_APP_LOCALE: BuiltinLocale = "zh-CN";

const BUILTIN_LOCALE_SET = new Set<string>(BUILTIN_LANGUAGE_PACKS.map((p) => p.locale));
const SAFE_LOCALE_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/;

interface PersistedI18nConfig {
  locale: AppLocale;
  updatedAt?: number;
}

interface StoredLanguagePackFile extends LanguagePackPayload {
  updatedAt?: number;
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

function readInstalledPackFiles(dataDir: string): Map<string, StoredLanguagePackFile> {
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
      const rawLocale = typeof parsed.locale === "string" && parsed.locale.trim()
        ? parsed.locale.trim()
        : entry.slice(0, -5);
      if (!SAFE_LOCALE_RE.test(rawLocale) || BUILTIN_LOCALE_SET.has(rawLocale)) continue;
      const strings = sanitizeStringsRecord(parsed.strings);
      const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : rawLocale;
      const nativeName =
        typeof parsed.nativeName === "string" && parsed.nativeName.trim() ? parsed.nativeName.trim() : name;
      map.set(rawLocale, {
        locale: rawLocale,
        name,
        nativeName,
        author: typeof parsed.author === "string" && parsed.author.trim() ? parsed.author.trim() : "Custom",
        version: typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : "1.0.0",
        ...(typeof parsed.ttsLang === "string" && parsed.ttsLang.trim() ? { ttsLang: parsed.ttsLang.trim() } : {}),
        strings,
        updatedAt: typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : Math.round(stat.mtimeMs),
      });
    } catch {
      // Ignore malformed pack JSON
    }
  }
  return map;
}

function readPersistedLocale(dataDir: string): AppLocale {
  const filePath = getI18nConfigPath(dataDir);
  if (!fs.existsSync(filePath)) return DEFAULT_APP_LOCALE;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedI18nConfig>;
    if (typeof raw.locale === "string" && SAFE_LOCALE_RE.test(raw.locale.trim())) {
      return raw.locale.trim();
    }
  } catch {
    // ignore corrupt config
  }
  return DEFAULT_APP_LOCALE;
}

function writePersistedLocale(dataDir: string, locale: AppLocale): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = getI18nConfigPath(dataDir);
  const payload: PersistedI18nConfig = {
    locale,
    updatedAt: Date.now(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function resolveCanonicalInstalledLocale(
  requested: string,
  installedPacks: Map<string, StoredLanguagePackFile>,
): string | null {
  const lower = requested.trim().toLowerCase();
  for (const builtin of BUILTIN_LANGUAGE_PACKS) {
    if (builtin.locale.toLowerCase() === lower) return builtin.locale;
  }
  for (const locale of installedPacks.keys()) {
    if (locale.toLowerCase() === lower) return locale;
  }
  return null;
}

export function getActiveLocale(dataDir: string): AppLocale {
  const persisted = readPersistedLocale(dataDir);
  if (BUILTIN_LOCALE_SET.has(persisted)) {
    return persisted;
  }
  const installedPacks = readInstalledPackFiles(dataDir);
  const matched = resolveCanonicalInstalledLocale(persisted, installedPacks);
  return matched ?? DEFAULT_APP_LOCALE;
}

export function getI18nState(dataDir: string): I18nStateSnapshot {
  const installedPacks = readInstalledPackFiles(dataDir);
  const persistedLocale = readPersistedLocale(dataDir);
  const activeLocale = resolveCanonicalInstalledLocale(persistedLocale, installedPacks) ?? DEFAULT_APP_LOCALE;

  const packs: LanguagePackMeta[] = [];
  const includedLocales = new Set<string>();

  // 1. Built-in packs (always installed)
  for (const builtin of BUILTIN_LANGUAGE_PACKS) {
    packs.push({ ...builtin, builtin: true, installed: true });
    includedLocales.add(builtin.locale);
  }

  // 2. Starter installable packs (ja-JP, ko-KR, zh-TW) marked installed/uninstalled
  for (const starter of BUILTIN_INSTALLABLE_PACKS) {
    const installed = installedPacks.get(starter.locale);
    includedLocales.add(starter.locale);
    if (installed) {
      packs.push({
        locale: installed.locale,
        name: installed.name,
        nativeName: installed.nativeName,
        builtin: false,
        installed: true,
        author: installed.author ?? starter.author,
        version: installed.version ?? starter.version,
        entryCount: Object.keys(installed.strings).length,
        ttsLang: installed.ttsLang ?? starter.ttsLang,
        updatedAt: installed.updatedAt,
      });
    } else {
      packs.push({
        locale: starter.locale,
        name: starter.name,
        nativeName: starter.nativeName,
        builtin: false,
        installed: false,
        author: starter.author,
        version: starter.version,
        entryCount: Object.keys(starter.strings).length,
        ttsLang: starter.ttsLang,
      });
    }
  }

  // 3. Any additional custom packs on disk
  for (const custom of installedPacks.values()) {
    if (includedLocales.has(custom.locale)) continue;
    includedLocales.add(custom.locale);
    packs.push({
      locale: custom.locale,
      name: custom.name,
      nativeName: custom.nativeName,
      builtin: false,
      installed: true,
      author: custom.author,
      version: custom.version,
      entryCount: Object.keys(custom.strings).length,
      ttsLang: custom.ttsLang,
      updatedAt: custom.updatedAt,
    });
  }

  let activeStrings: Record<string, string>;
  if (activeLocale === "zh-CN") {
    activeStrings = { ...ZH_CN_STRINGS };
  } else if (activeLocale === "en-US") {
    activeStrings = { ...EN_US_STRINGS };
  } else {
    const installed = installedPacks.get(activeLocale);
    activeStrings = installed
      ? { ...installed.strings }
      : { ...(BUILTIN_LOCALE_DICTIONARIES[DEFAULT_APP_LOCALE] ?? ZH_CN_STRINGS) };
  }

  return {
    locale: activeLocale,
    packs,
    activeStrings,
  };
}

export function setActiveLocale(dataDir: string, locale: string): I18nStateSnapshot {
  const safeLocale = assertValidLocaleTag(locale);
  const installedPacks = readInstalledPackFiles(dataDir);
  const canonical = resolveCanonicalInstalledLocale(safeLocale, installedPacks);
  if (!canonical) {
    throw new Error(`Language pack is not installed: ${safeLocale}`);
  }
  writePersistedLocale(dataDir, canonical);
  return getI18nState(dataDir);
}

export function installStarterLanguagePack(dataDir: string, locale: string): I18nStateSnapshot {
  const safeLocale = assertValidLocaleTag(locale);
  const starter = BUILTIN_INSTALLABLE_PACKS.find(
    (p) => p.locale.toLowerCase() === safeLocale.toLowerCase(),
  );
  if (!starter) {
    throw new Error(`Starter language pack not found: ${safeLocale}`);
  }
  const dir = getLanguagePacksDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = getLanguagePackFilePath(dataDir, starter.locale);
  const stored: StoredLanguagePackFile = {
    locale: starter.locale,
    name: starter.name,
    nativeName: starter.nativeName,
    author: starter.author ?? "3pace",
    version: starter.version ?? "1.0.0",
    ...(starter.ttsLang ? { ttsLang: starter.ttsLang } : {}),
    strings: { ...starter.strings },
    updatedAt: Date.now(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  return getI18nState(dataDir);
}

export function importLanguagePack(
  dataDir: string,
  payload: LanguagePackPayload,
): I18nStateSnapshot {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid language pack payload");
  }
  const safeLocale = assertValidLocaleTag(payload.locale);
  if (BUILTIN_LOCALE_SET.has(safeLocale)) {
    throw new Error(`Cannot overwrite built-in language pack: ${safeLocale}`);
  }
  const name = typeof payload.name === "string" ? payload.name.trim() : "";
  if (!name) {
    throw new Error("Language pack requires a non-empty name");
  }
  const nativeName =
    typeof payload.nativeName === "string" && payload.nativeName.trim()
      ? payload.nativeName.trim()
      : name;
  const strings = sanitizeStringsRecord(payload.strings);
  if (Object.keys(strings).length === 0) {
    throw new Error("Language pack must include at least one translation entry in strings");
  }

  const dir = getLanguagePacksDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = getLanguagePackFilePath(dataDir, safeLocale);
  const stored: StoredLanguagePackFile = {
    locale: safeLocale,
    name,
    nativeName,
    author: typeof payload.author === "string" && payload.author.trim() ? payload.author.trim() : "Community",
    version: typeof payload.version === "string" && payload.version.trim() ? payload.version.trim() : "1.0.0",
    ...(typeof payload.ttsLang === "string" && payload.ttsLang.trim() ? { ttsLang: payload.ttsLang.trim() } : {}),
    strings,
    updatedAt: Date.now(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  return getI18nState(dataDir);
}

export function deleteLanguagePack(dataDir: string, locale: string): I18nStateSnapshot {
  const safeLocale = assertValidLocaleTag(locale);
  if (BUILTIN_LOCALE_SET.has(safeLocale)) {
    throw new Error(`Cannot delete built-in language pack: ${safeLocale}`);
  }
  const installedPacks = readInstalledPackFiles(dataDir);
  const matchedLocale =
    Array.from(installedPacks.keys()).find((k) => k.toLowerCase() === safeLocale.toLowerCase()) ?? safeLocale;
  const filePath = getLanguagePackFilePath(dataDir, matchedLocale);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  const currentLocale = readPersistedLocale(dataDir);
  if (currentLocale.toLowerCase() === matchedLocale.toLowerCase()) {
    writePersistedLocale(dataDir, DEFAULT_APP_LOCALE);
  }
  return getI18nState(dataDir);
}
