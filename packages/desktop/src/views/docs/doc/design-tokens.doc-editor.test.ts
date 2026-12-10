import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Track 1 · Swiss monochrome: the doc editor (DocEditor.tsx + views/docs/doc/**) and the shared renderer use
 * design tokens only — no hex / rgb / hsl literals, so no Google / Apple blue can slip in.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
/** the shared engine / renderer lives in @3pace/ui/doc (used by desktop and mobile) */
const shared = path.resolve(here, "../../../../../ui/src/doc");
const sourcesIn = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f) && !f.startsWith("viewport") && !f.startsWith("vendor"))
    .map((f) => path.join(dir, f));
const files = [path.join(here, "..", "DocEditor.tsx"), ...sourcesIn(here), ...sourcesIn(shared)];

describe("doc editor colours", () => {
  it("scans the editor sources", () => {
    expect(files.length).toBeGreaterThan(15);
  });
  for (const file of files) {
    it(`${path.relative(path.resolve(here, "../../../../.."), file)} has no literal colours`, () => {
      const src = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      expect(src.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])|#[0-9a-fA-F]{8}\b/g) ?? []).toEqual([]);
      expect(src.match(/\b(?:rgba?|hsla?)\(\s*\d/g) ?? []).toEqual([]);
      expect(src).not.toMatch(/1a73e8|007aff|0a84ff/i);
    });
  }
});
