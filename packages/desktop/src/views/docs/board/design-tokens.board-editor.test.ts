import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Track 4 Swiss monochrome: board UI sources use design tokens only — no hex / rgb / hsl literals (canvas ink and
 * paper colours come from the shared board constants). Licence shims under vendor/ are not UI.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const files = [
  path.resolve(here, "../BoardEditor.tsx"),
  ...fs
    .readdirSync(here)
    .filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => path.join(here, f)),
];

describe("board design tokens", () => {
  it("covers the editor, canvas, ghost layer and theme", () => {
    const names = files.map((f) => path.basename(f));
    for (const n of ["BoardEditor.tsx", "BoardCanvas.tsx", "GhostLayer.tsx", "excalidrawTheme.ts"]) expect(names).toContain(n);
  });

  it("no colour literals", () => {
    const hits: string[] = [];
    for (const f of files) {
      fs.readFileSync(f, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(line.replace(/\/\/.*$/, ""))) hits.push(`${path.basename(f)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
