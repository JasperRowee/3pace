import { describe, expect, it } from "vitest";
import { detectCodeLanguage, languageLabel, loadLanguageSupport } from "./languages.ts";

describe("code-ide languages", () => {
  it("maps file extensions to language ids", () => {
    expect(detectCodeLanguage("a.ts")).toBe("typescript");
    expect(detectCodeLanguage("a.mts")).toBe("typescript");
    expect(detectCodeLanguage("App.tsx")).toBe("tsx");
    expect(detectCodeLanguage("a.js")).toBe("javascript");
    expect(detectCodeLanguage("a.jsx")).toBe("jsx");
    expect(detectCodeLanguage("main.py")).toBe("python");
    expect(detectCodeLanguage("package.json")).toBe("json");
    expect(detectCodeLanguage("README.md")).toBe("markdown");
    expect(detectCodeLanguage("style.css")).toBe("css");
    expect(detectCodeLanguage("index.html")).toBe("html");
    expect(detectCodeLanguage("ci.yml")).toBe("yaml");
    expect(detectCodeLanguage("run.sh")).toBe("shell");
    expect(detectCodeLanguage("LICENSE")).toBe("plain");
    expect(detectCodeLanguage("weird.xyz")).toBe("plain");
  });

  it("labels languages for the status bar", () => {
    expect(languageLabel("typescript")).toBe("TypeScript");
    expect(languageLabel("tsx")).toBe("TypeScript JSX");
    expect(languageLabel("plain")).toBe("Plain Text");
  });

  it("lazy-loads a CodeMirror language support only for parsable languages", async () => {
    expect(await loadLanguageSupport("typescript")).toBeTruthy();
    expect(await loadLanguageSupport("python")).toBeTruthy();
    expect(await loadLanguageSupport("json")).toBeTruthy();
    expect(await loadLanguageSupport("plain")).toBeNull();
    expect(await loadLanguageSupport("shell")).toBeNull();
  });
});
