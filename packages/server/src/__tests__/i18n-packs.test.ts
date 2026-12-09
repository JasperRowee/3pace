import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILTIN_SKILL_I18N,
  EN_US_STRINGS,
  OFFICIAL_LANGUAGE_PACKS,
  ZH_CN_STRINGS,
  translate,
} from "@3pace/shared";
import {
  DEFAULT_APP_LOCALE,
  deleteLanguagePack,
  getActiveLanguagePack,
  getActiveLocale,
  getI18nState,
  importLanguagePack,
  installStarterLanguagePack,
  setActiveLocale,
} from "../runtime/i18n-packs.ts";
import { handlePluginsI18nMutationRoute } from "../routes-plugins-i18n.ts";
import type { ThreePaceStore } from "../db.ts";

const tempDirs: string[] = [];

function createTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-i18n-v2-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("Language Packs v2", () => {
  it("bundles all 6 official language packs with complete strings, systemPrompt, and skills", () => {
    const expectedLocales = ["en-US", "zh-CN", "zh-TW", "ja-JP", "ko-KR", "es-ES"];
    expect(OFFICIAL_LANGUAGE_PACKS.map((p) => p.locale)).toEqual(expectedLocales);

    const enKeys = Object.keys(EN_US_STRINGS).sort();
    const zhKeys = Object.keys(ZH_CN_STRINGS).sort();
    expect(enKeys).toEqual(zhKeys);

    const skillIds = Object.keys(BUILTIN_SKILL_I18N).sort();

    for (const pack of OFFICIAL_LANGUAGE_PACKS) {
      expect(Object.keys(pack.strings).sort()).toEqual(enKeys);
      expect(typeof pack.systemPrompt).toBe("string");
      expect((pack.systemPrompt ?? "").length).toBeGreaterThan(20);
      expect(pack.skills).toBeDefined();
      expect(Object.keys(pack.skills ?? {}).sort()).toEqual(skillIds);
      for (const skillId of skillIds) {
        expect(pack.skills?.[skillId]?.name.length).toBeGreaterThan(0);
        expect(pack.skills?.[skillId]?.description.length).toBeGreaterThan(0);
      }
    }
  });

  it("defaults to en-US on fresh install with all 6 official packs ready immediately", () => {
    const dataDir = createTempDataDir();
    expect(DEFAULT_APP_LOCALE).toBe("en-US");
    expect(getActiveLocale(dataDir)).toBe("en-US");

    const state = getI18nState(dataDir);
    expect(state.locale).toBe("en-US");
    expect(state.packs.map((p) => p.locale)).toEqual([
      "en-US",
      "zh-CN",
      "zh-TW",
      "ja-JP",
      "ko-KR",
      "es-ES",
    ]);
    expect(state.packs.every((p) => p.installed)).toBe(true);
    expect(state.activeStrings["nav.messages"]).toBe("Messages");
    expect(state.activeSystemPrompt).toContain("English (en-US)");
    expect(state.activeSkills?.["builtin-tdd"]?.name).toBe("Test-Driven Development");
  });

  it("switches to Spanish (es-ES) and exposes localized strings, systemPrompt, and skills", () => {
    const dataDir = createTempDataDir();
    const state = setActiveLocale(dataDir, "es-ES");
    expect(state.locale).toBe("es-ES");
    expect(state.activeStrings["nav.messages"]).toBe("Mensajes");
    expect(state.activeStrings["settings.language"]).toBe("Idioma");
    expect(state.activeSystemPrompt).toContain("Español (es-ES)");
    expect(state.activeSkills?.["builtin-tdd"]?.name).toContain("TDD");

    const activePack = getActiveLanguagePack(dataDir);
    expect(activePack.locale).toBe("es-ES");
    expect(activePack.nativeName).toBe("Español");
    expect(activePack.ttsLang).toBe("es-ES");
    expect(activePack.systemPrompt).toContain("Español (es-ES)");
    expect(activePack.skills["builtin-brainstorming"]?.name).toBeTruthy();
  });

  it("deletes any bundled pack except en-US, falls back to en-US if active, and supports restore", () => {
    const dataDir = createTempDataDir();
    expect(() => deleteLanguagePack(dataDir, "en-US")).toThrow(/en-US/i);

    // Activate es-ES then delete it -> must fall back to en-US and disappear from packs
    setActiveLocale(dataDir, "es-ES");
    const afterDelete = deleteLanguagePack(dataDir, "es-ES");
    expect(afterDelete.locale).toBe("en-US");
    expect(afterDelete.packs.some((p) => p.locale === "es-ES")).toBe(false);
    expect(afterDelete.packs).toHaveLength(5);

    // Setting a removed locale fails
    expect(() => setActiveLocale(dataDir, "es-ES")).toThrow(/not installed/i);

    // Restoring via installStarterLanguagePack brings it back
    const afterRestore = installStarterLanguagePack(dataDir, "es-ES");
    expect(afterRestore.packs.some((p) => p.locale === "es-ES")).toBe(true);
    expect(afterRestore.packs).toHaveLength(6);
  });

  it("supports AI authoring a new language pack with systemPrompt, skills, and immediate activation via POST /api/i18n/packs/import", async () => {
    const dataDir = createTempDataDir();
    let mutatedEvent = "";
    const fakeStore = {
      dataDir,
      mutate: (event: string, fn: () => unknown) => {
        mutatedEvent = event;
        return fn();
      },
    } as unknown as ThreePaceStore;

    const res = await handlePluginsI18nMutationRoute(
      fakeStore,
      "POST",
      "/api/i18n/packs/import",
      {
        locale: "fr-FR",
        name: "French",
        nativeName: "Français",
        author: "AI Bot",
        version: "1.0.0",
        ttsLang: "fr-FR",
        systemPrompt: "[Langue de l'espace de travail : Français (fr-FR)]",
        skills: {
          "builtin-tdd": {
            name: "Développement piloté par les tests",
            description: "Boucle Rouge-Vert-Refactor avec preuves de test réelles",
          },
        },
        strings: {
          "nav.messages": "Messages",
          "settings.language": "Langue",
          "common.save": "Enregistrer",
        },
        activate: true,
      },
      () => null,
    );

    expect(res.handled).toBe(true);
    if (!res.handled) return;
    expect(res.status).toBe(200);
    expect(mutatedEvent).toBe("i18n_pack_imported");

    const active = getActiveLanguagePack(dataDir);
    expect(active.locale).toBe("fr-FR");
    expect(active.nativeName).toBe("Français");
    expect(active.systemPrompt).toContain("Français (fr-FR)");
    expect(active.skills["builtin-tdd"]?.name).toBe("Développement piloté par les tests");
    expect(active.strings["common.save"]).toBe("Enregistrer");

    // Deleting the custom pack removes its .json file and falls back to en-US
    const afterDelete = deleteLanguagePack(dataDir, "fr-FR");
    expect(afterDelete.locale).toBe("en-US");
    expect(afterDelete.packs.some((p) => p.locale === "fr-FR")).toBe(false);
    expect(fs.existsSync(path.join(dataDir, "language-packs", "fr-FR.json"))).toBe(false);
  });

  it("allows overriding a non-en-US bundled pack and rejects overwriting en-US", () => {
    const dataDir = createTempDataDir();
    expect(() =>
      importLanguagePack(dataDir, {
        locale: "en-US",
        name: "English",
        nativeName: "English",
        strings: { "common.save": "Save!" },
      }),
    ).toThrow(/en-US/i);

    // Delete ja-JP first, then re-import with custom override -> restores & applies override
    deleteLanguagePack(dataDir, "ja-JP");
    const state = importLanguagePack(
      dataDir,
      {
        locale: "ja-JP",
        name: "Japanese",
        nativeName: "日本語",
        systemPrompt: "[Custom Japanese Prompt]",
        strings: { "common.save": "保存する" },
      },
      { activate: true },
    );
    expect(state.locale).toBe("ja-JP");
    expect(state.activeSystemPrompt).toBe("[Custom Japanese Prompt]");
    expect(state.activeStrings["common.save"]).toBe("保存する");
    // Unoverridden keys from official ja-JP remain intact
    expect(state.activeStrings["nav.messages"]).toBe("メッセージ");
  });

  it("resolves translate() with fallback chain custom -> builtin(locale) -> EN_US -> ZH_CN -> fallback ?? key", () => {
    expect(translate("es-ES", "nav.messages")).toBe("Mensajes");
    expect(translate("es-ES", "nav.messages", { "nav.messages": "Custom" })).toBe("Custom");
    expect(translate("fr-FR", "nav.messages", { "common.save": "Enregistrer" })).toBe("Messages");
    expect(translate("fr-FR", "unknown.key", {}, "Fallback Text")).toBe("Fallback Text");
    expect(translate("fr-FR", "unknown.key")).toBe("unknown.key");
  });
});
