import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  BUILTIN_INSTALLABLE_PACKS,
  BUILTIN_LANGUAGE_PACKS,
  translate,
  type AppBootstrapSnapshot,
  type AppLocale,
  type LanguagePackMeta,
} from "@3pace/shared";
import type { MobileApiClient } from "../api.ts";

export interface MobileI18nContextValue {
  locale: AppLocale;
  packs: LanguagePackMeta[];
  activeStrings: Record<string, string>;
  busyLocale: string | null;
  t: (key: string, fallback?: string) => string;
  setLocale: (locale: string) => Promise<boolean>;
  installPack: (locale: string) => Promise<boolean>;
  refreshI18n: () => Promise<void>;
}

function buildFallbackPacks(): LanguagePackMeta[] {
  const out: LanguagePackMeta[] = BUILTIN_LANGUAGE_PACKS.map((p) => ({
    ...p,
    builtin: true,
    installed: true,
  }));
  for (const starter of BUILTIN_INSTALLABLE_PACKS) {
    out.push({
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
  return out;
}

function resolveStarterStrings(locale: string): Record<string, string> | undefined {
  const lower = locale.trim().toLowerCase();
  const starter = BUILTIN_INSTALLABLE_PACKS.find((p) => p.locale.toLowerCase() === lower);
  return starter?.strings;
}

const DEFAULT_FALLBACK_PACKS = buildFallbackPacks();

const MobileI18nContext = createContext<MobileI18nContextValue>({
  locale: "zh-CN",
  packs: DEFAULT_FALLBACK_PACKS,
  activeStrings: {},
  busyLocale: null,
  t: (key, fallback) => translate("zh-CN", key, undefined, fallback),
  setLocale: async () => false,
  installPack: async () => false,
  refreshI18n: async () => {},
});

export interface MobileI18nProviderProps {
  api: MobileApiClient;
  snapshot: AppBootstrapSnapshot;
  children: React.ReactNode;
}

export function MobileI18nProvider({ api, snapshot, children }: MobileI18nProviderProps) {
  const [locale, setLocaleState] = useState<AppLocale>(() => snapshot.locale || "zh-CN");
  const [packs, setPacks] = useState<LanguagePackMeta[]>(() =>
    snapshot.languagePacks && snapshot.languagePacks.length > 0
      ? snapshot.languagePacks
      : DEFAULT_FALLBACK_PACKS,
  );
  const [activeStrings, setActiveStrings] = useState<Record<string, string>>(() =>
    resolveStarterStrings(snapshot.locale || "zh-CN") ?? {},
  );
  const [busyLocale, setBusyLocale] = useState<string | null>(null);

  const refreshI18n = useCallback(async () => {
    const state = await api.fetchI18nState();
    if (!state) return;
    setLocaleState(state.locale || "zh-CN");
    if (state.packs.length > 0) {
      setPacks(state.packs);
    }
    setActiveStrings(state.activeStrings ?? {});
  }, [api]);

  // Keep in sync with bootstrap snapshot updates (SSE / polling)
  useEffect(() => {
    if (snapshot.locale && snapshot.locale !== locale) {
      setLocaleState(snapshot.locale);
      const starter = resolveStarterStrings(snapshot.locale);
      if (starter) setActiveStrings(starter);
    }
    if (snapshot.languagePacks && snapshot.languagePacks.length > 0) {
      setPacks(snapshot.languagePacks);
    }
  }, [snapshot.locale, snapshot.languagePacks]);

  // Load full /api/i18n/state (including activeStrings for installed foreign/custom packs)
  useEffect(() => {
    void refreshI18n();
  }, [refreshI18n, snapshot.locale, snapshot.languagePacks?.length]);

  const setLocale = useCallback(
    async (nextLocale: string): Promise<boolean> => {
      const trimmed = nextLocale.trim();
      if (!trimmed) return false;
      setBusyLocale(trimmed);
      try {
        const nextState = await api.setLocale(trimmed);
        if (!nextState) return false;
        setLocaleState(nextState.locale);
        if (nextState.packs.length > 0) {
          setPacks(nextState.packs);
        }
        setActiveStrings(nextState.activeStrings ?? {});
        return true;
      } finally {
        setBusyLocale(null);
      }
    },
    [api],
  );

  const installPack = useCallback(
    async (packLocale: string): Promise<boolean> => {
      const trimmed = packLocale.trim();
      if (!trimmed) return false;
      setBusyLocale(trimmed);
      try {
        const nextState = await api.installLanguagePack(trimmed);
        if (!nextState) return false;
        setLocaleState(nextState.locale);
        if (nextState.packs.length > 0) {
          setPacks(nextState.packs);
        }
        setActiveStrings(nextState.activeStrings ?? {});
        return true;
      } finally {
        setBusyLocale(null);
      }
    },
    [api],
  );

  const effectiveStrings = useMemo(() => {
    if (Object.keys(activeStrings).length > 0) return activeStrings;
    return resolveStarterStrings(locale);
  }, [activeStrings, locale]);

  const t = useCallback(
    (key: string, fallback?: string) => translate(locale, key, effectiveStrings, fallback),
    [locale, effectiveStrings],
  );

  const value = useMemo<MobileI18nContextValue>(
    () => ({
      locale,
      packs,
      activeStrings,
      busyLocale,
      t,
      setLocale,
      installPack,
      refreshI18n,
    }),
    [locale, packs, activeStrings, busyLocale, t, setLocale, installPack, refreshI18n],
  );

  return <MobileI18nContext.Provider value={value}>{children}</MobileI18nContext.Provider>;
}

export function useMobileI18n(): MobileI18nContextValue {
  return useContext(MobileI18nContext);
}
