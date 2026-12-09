import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Track 0 Swiss monochrome guard: no hardcoded Google blue (#1A73E8) / Apple blue / Tailwind blue
 * in @3pace/desktop and @3pace/ui. Color is reserved for status, Bot identity and brand marks.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const desktopSrc = path.resolve(here, "..");
const uiSrc = path.resolve(here, "../../../ui/src");

const BLUE_PATTERNS: RegExp[] = [
  /#(?:1a73e8|007aff|0a84ff|0071e3|2563eb|3b82f6|1d4ed8|60a5fa|93c5fd|e8f0fe|edf2fa|eff6ff|dbeafe|bfdbfe)\b/i,
  // Google Material light-blue family (Docs / Sheets selection, chips, banners)
  /#(?:d3e3fd|041e49|c2e7ff|0b57d0|d2e3fc|aecbfa|8ab4f8|4285f4|1967d2|174ea6|185abc)\b/i,
  /rgba?\(\s*(?:37\s*,\s*99\s*,\s*235|26\s*,\s*115\s*,\s*232|0\s*,\s*122\s*,\s*255|10\s*,\s*132\s*,\s*255|0\s*,\s*113\s*,\s*227|59\s*,\s*130\s*,\s*246|96\s*,\s*165\s*,\s*250)\b/i,
  /\b(?:text|bg|border|ring|accent|from|to|via|fill|stroke|outline|decoration)-(?:blue|sky)-\d/,
];

/**
 * Line-level escape hatch for content colors (ANSI palette, language marks, user-pickable palettes,
 * character identity). Must carry a reason: `tp-allow-color: <why>`.
 */
const ALLOW_MARKER = /tp-allow-color:\s*\S/;

/** Brand / identity marks where the real brand color is the point. */
const ALLOWLIST = new Set<string>([
  "desktop/views/studio/BrandLogo.tsx",
  "desktop/components/ProjectLogo.tsx",
]);

/**
 * Every line-level exemption that is approved, by file → reason keyword. Content colors only:
 * ANSI terminal output, code syntax highlighting, third-party brand marks and chart data series.
 * A new `tp-allow-color` marker anywhere else fails the suite.
 */
const APPROVED_EXEMPTIONS: Record<string, RegExp> = {
  "desktop/views/messages/LivePtyTerminalPanel.tsx": /ANSI terminal palette/,
  "desktop/views/docs/CodeIdeEditor.tsx": /ANSI (?:bright )?blue|syntax highlight palette/,
  "desktop/views/ModelLabView.tsx": /Artificial Analysis brand mark/,
  "ui/InteractiveUiCard.tsx": /categorical chart series/,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === "dist") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (/\.(tsx?|css)$/.test(ent.name) && !/\.test\.tsx?$/.test(ent.name)) out.push(full);
  }
  return out;
}

const exemptions: Array<{ rel: string; line: string }> = [];

function scan(): string[] {
  const hits: string[] = [];
  exemptions.length = 0;
  for (const [label, root] of [
    ["desktop", desktopSrc],
    ["ui", uiSrc],
  ] as const) {
    for (const file of walk(root)) {
      const rel = `${label}/${path.relative(root, file).split(path.sep).join("/")}`;
      if (ALLOWLIST.has(rel)) continue;
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (ALLOW_MARKER.test(line)) {
          exemptions.push({ rel, line: line.trim() });
          return;
        }
        if (BLUE_PATTERNS.some((re) => re.test(line))) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
  }
  return hits;
}

describe("Swiss monochrome: no hardcoded blue", () => {
  it("desktop + ui sources contain zero blue literals outside the brand allowlist", () => {
    expect(scan()).toEqual([]);
  });

  it("only approved content-color exemptions exist (no new tp-allow-color escapes)", () => {
    scan();
    const unapproved = exemptions.filter((e) => !APPROVED_EXEMPTIONS[e.rel]?.test(e.line));
    expect(unapproved).toEqual([]);
    // the Google blue the red line names is never exempt
    expect(exemptions.filter((e) => /#1a73e8|#007aff|#0a84ff/i.test(e.line))).toEqual([]);
  });

  it("the patterns catch the colors they are meant to catch", () => {
    for (const sample of ["#1A73E8", "#2563eb", "#007AFF", "rgba(37, 99, 235, 0.1)", "text-blue-600", "accent-sky-400", "bg-[#D3E3FD]", "rgba(96,165,250,0.25)"]) {
      expect(BLUE_PATTERNS.some((re) => re.test(sample))).toBe(true);
    }
    expect(BLUE_PATTERNS.some((re) => re.test("var(--ink-primary) #0d0d0d"))).toBe(false);
    expect(ALLOW_MARKER.test("// tp-allow-color: ANSI blue")).toBe(true);
    expect(ALLOW_MARKER.test("// tp-allow-color:")).toBe(false);
  });
});
