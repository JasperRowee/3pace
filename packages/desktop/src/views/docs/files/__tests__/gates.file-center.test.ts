import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DocItem } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { docToRow, sortRows } from "../vfs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../../../../..");
const PERMISSIVE = /^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|0BSD|CC0-1\.0|BlueOak-1\.0\.0|\(MIT OR Apache-2\.0\)|MIT OR Apache-2\.0)$/;

function licenseOf(pkgDir: string, dep: string): string {
  const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, "node_modules", dep, "package.json"), "utf8")) as { license?: unknown };
  return typeof pj.license === "string" ? pj.license : JSON.stringify(pj.license ?? null);
}

describe("Track 9 gates", () => {
  it("every runtime dependency of desktop and mobile is permissively licensed (no GPL/AGPL/commercial)", () => {
    for (const pkg of ["packages/desktop", "packages/mobile"]) {
      const dir = path.join(repo, pkg);
      const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
      for (const [dep, spec] of Object.entries(pj.dependencies ?? {})) {
        if (spec.startsWith("workspace:")) continue;
        const license = licenseOf(dir, dep);
        // Pre-existing font packages ship under SIL OFL-1.1 (font-only, commercial use allowed, not copyleft for apps).
        if (dep.startsWith("@fontsource") && license === "OFL-1.1") continue;
        expect(license, `${pkg} → ${dep}`).toMatch(PERMISSIVE);
      }
    }
  });

  it("Track 9 surfaces carry no hardcoded blue and no pure-black surfaces (Swiss monochrome)", () => {
    const BLUE = /#(?:1a73e8|007aff|0a84ff|0071e3|2563eb|3b82f6|1d4ed8|60a5fa|4285f4|1967d2)\b|\b(?:text|bg|border)-(?:blue|sky)-\d/i;
    const files = [
      ...fs.readdirSync(path.join(here, "..")).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(here, "..", f)),
      ...fs.readdirSync(path.join(here, "../preview")).map((f) => path.join(here, "../preview", f)),
      path.join(repo, "packages/desktop/src/views/docs/ArchiveFileViewer.tsx"),
      path.join(repo, "packages/desktop/src/views/docs/DocsCardWall.tsx"),
      path.join(repo, "packages/desktop/src/views/docs/DocsLeftTree.tsx"),
      path.join(repo, "packages/mobile/src/tabs/DocsTab.tsx"),
      path.join(repo, "packages/mobile/src/screens/MobileFilePreviewSheet.tsx"),
    ];
    const hits: string[] = [];
    for (const f of files) {
      fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (BLUE.test(line) || /background:\s*["']#000(?:000)?["']/i.test(line)) hits.push(`${path.basename(f)}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it("preview iframes never grant scripts or same-origin", () => {
    for (const f of ["packages/desktop/src/views/docs/ArchiveFileViewer.tsx", "packages/mobile/src/screens/MobileFilePreviewSheet.tsx"]) {
      expect(fs.readFileSync(path.join(repo, f), "utf8")).not.toMatch(/sandbox="[^"]*allow-(?:same-origin|scripts)/);
    }
  });

  it("perf: mapping + sorting 20k rows stays interactive (best-of-3 process CPU time < 250ms)", () => {
    const docs = Array.from({ length: 20_000 }, (_, i) =>
      ({ id: `d${i}`, title: `文件 ${(i * 7919) % 20_000}`, kind: i % 10 === 0 ? "folder" : "doc", content: "x".repeat(i % 50), createdBy: "me", createdAt: 1, updatedAt: (i * 104729) % 1_000_000, visibility: "private", grants: [] }) as unknown as DocItem);
    let best = Infinity;
    for (let r = 0; r < 3; r += 1) {
      // CPU time, not wall time: other processes on a loaded machine must not make this gate flaky.
      const c0 = process.cpuUsage();
      const rows = docs.map(docToRow);
      sortRows(rows, { key: "name", dir: "asc" });
      sortRows(rows, { key: "updatedAt", dir: "desc" });
      const c = process.cpuUsage(c0);
      best = Math.min(best, (c.user + c.system) / 1000);
    }
    expect(best).toBeLessThan(250);
  });
});
