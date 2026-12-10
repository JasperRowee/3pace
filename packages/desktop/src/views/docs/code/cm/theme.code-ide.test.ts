import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SWISS_HIGHLIGHT_SPECS } from "./theme.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const codeRoot = path.resolve(here, "..");

function sources(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) sources(full, out);
    else if (/\.(tsx?|css)$/.test(ent.name) && !/\.test\.tsx?$/.test(ent.name)) out.push(full);
  }
  return out;
}

describe("code-ide Swiss monochrome theme", () => {
  it("has no hex / rgb color literals anywhere under views/docs/code (tokens only)", () => {
    const hits: string[] = [];
    for (const file of sources(codeRoot)) {
      fs.readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/#[0-9a-f]{3,8}\b(?![\w-])/i.test(line.replace(/&#\d+;/g, "")) || /\brgba?\(/i.test(line)) {
            hits.push(`${path.relative(codeRoot, file)}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(hits).toEqual([]);
  });

  it("highlights only with ink tokens, weight and style", () => {
    expect(SWISS_HIGHLIGHT_SPECS.length).toBeGreaterThan(5);
    for (const spec of SWISS_HIGHLIGHT_SPECS) {
      if (spec.color !== undefined) expect(spec.color).toMatch(/^var\(--ink-(primary|secondary|tertiary|muted)\)$/);
    }
    const kw = SWISS_HIGHLIGHT_SPECS.find((s) => s.role === "keyword");
    expect(kw?.fontWeight).toBe("600");
    const comment = SWISS_HIGHLIGHT_SPECS.find((s) => s.role === "comment");
    expect(comment?.fontStyle).toBe("italic");
    expect(comment?.color).toBe("var(--ink-muted)");
  });
});
