import {
  BUILTIN_INSTALLABLE_PACKS,
  BUILTIN_LANGUAGE_PACKS,
  translate,
  type AppLocale,
  type I18nStateSnapshot,
  type LanguagePackMeta,
  type LanguagePackPayload,
} from "@3pace/shared";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { desktopApi } from "../lib/api.ts";

const LOCALE_STORAGE_KEY = "3pace-locale";

function buildFallbackPacks(): LanguagePackMeta[] {
  const starterMetas: LanguagePackMeta[] = BUILTIN_INSTALLABLE_PACKS.map((pack) => ({
    locale: pack.locale,
    name: pack.name,
    nativeName: pack.nativeName,
    builtin: false,
    installed: false,
    author: pack.author,
    version: pack.version,
    entryCount: Object.keys(pack.strings).length,
    ttsLang: pack.ttsLang,
  }));
  return [...BUILTIN_LANGUAGE_PACKS, ...starterMetas];
}

function readCachedLocale(): AppLocale {
  if (typeof window === "undefined") return "zh-CN";
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored && stored.trim().length > 0) return stored.trim();
  } catch {
    // ignore storage errors
  }
  return "zh-CN";
}

function persistLocaleToBrowser(locale: AppLocale): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore storage errors
    }
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

export interface I18nContextValue {
  locale: AppLocale;
  packs: LanguagePackMeta[];
  activeStrings: Record<string, string>;
  loading: boolean;
  t: (key: string, fallback?: string) => string;
  switchLocale: (locale: AppLocale) => Promise<boolean>;
  installPack: (locale: string) => Promise<boolean>;
  importPack: (payload: LanguagePackPayload) => Promise<{ ok: boolean; error?: string }>;
  deletePack: (locale: string) => Promise<boolean>;
  refreshI18n: () => Promise<void>;
}

const DEFAULT_FALLBACK_PACKS = buildFallbackPacks();

const DEFAULT_I18N_CONTEXT: I18nContextValue = {
  locale: "zh-CN",
  packs: DEFAULT_FALLBACK_PACKS,
  activeStrings: {},
  loading: false,
  t: (key, fallback) => translate("zh-CN", key, undefined, fallback),
  switchLocale: async () => false,
  installPack: async () => false,
  importPack: async () => ({ ok: false, error: "I18nProvider not mounted" }),
  deletePack: async () => false,
  refreshI18n: async () => {},
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_I18N_CONTEXT);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<AppLocale>(() => readCachedLocale());
  const [packs, setPacks] = useState<LanguagePackMeta[]>(() => buildFallbackPacks());
  const [activeStrings, setActiveStrings] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  const applySnapshot = useCallback((state: I18nStateSnapshot | null) => {
    if (!state) return;
    setLocale(state.locale);
    setPacks(state.packs.length > 0 ? state.packs : buildFallbackPacks());
    setActiveStrings(state.activeStrings ?? {});
    persistLocaleToBrowser(state.locale);
  }, []);

  const refreshI18n = useCallback(async () => {
    setLoading(true);
    try {
      const state = await desktopApi.fetchI18nState();
      if (state) {
        applySnapshot(state);
      }
    } finally {
      setLoading(false);
    }
  }, [applySnapshot]);

  useEffect(() => {
    persistLocaleToBrowser(locale);
  }, [locale]);

  useEffect(() => {
    void refreshI18n();
  }, [refreshI18n]);

  const switchLocale = useCallback(
    async (nextLocale: AppLocale): Promise<boolean> => {
      const res = await desktopApi.setAppLocale(nextLocale);
      if (!res) return false;
      applySnapshot(res);
      return true;
    },
    [applySnapshot],
  );

  const installPack = useCallback(
    async (packLocale: string): Promise<boolean> => {
      const res = await desktopApi.installLanguagePack(packLocale);
      if (!res) return false;
      applySnapshot(res);
      return true;
    },
    [applySnapshot],
  );

  const importPack = useCallback(
    async (payload: LanguagePackPayload): Promise<{ ok: boolean; error?: string }> => {
      const res = await desktopApi.importLanguagePack(payload);
      if (res.ok && res.state) {
        applySnapshot(res.state);
      }
      return { ok: res.ok, error: res.error };
    },
    [applySnapshot],
  );

  const deletePack = useCallback(
    async (packLocale: string): Promise<boolean> => {
      const res = await desktopApi.deleteLanguagePack(packLocale);
      if (!res) return false;
      applySnapshot(res);
      return true;
    },
    [applySnapshot],
  );

  const t = useCallback(
    (key: string, fallback?: string) => translate(locale, key, activeStrings, fallback),
    [locale, activeStrings],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      packs,
      activeStrings,
      loading,
      t,
      switchLocale,
      installPack,
      importPack,
      deletePack,
      refreshI18n,
    }),
    [locale, packs, activeStrings, loading, t, switchLocale, installPack, importPack, deletePack, refreshI18n],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
