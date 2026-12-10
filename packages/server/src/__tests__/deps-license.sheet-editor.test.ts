import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { judgeLicence } from "../../../desktop/src/views/docs/doc/deps-license.doc-editor.test.ts";

/**
 * Track 2 licence gate: ExcelJS (MIT) and everything it reaches must be MIT / Apache-2.0 / ISC / BSD.
 * Its only non-compliant branch — unzipper → big-integer (Unlicense), graceful-fs 4.2.12 (BlueOak-1.0.0),
 * binary → chainsaw (MIT/X11 string) / buffers (no licence) — is replaced by a working 3pace MIT shim through a
 * scoped pnpm override `exceljs>unzipper` (never global).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const serverRoot = path.join(repoRoot, "packages/server");
const SHIM_SPEC = "file:packages/desktop/src/views/docs/sheet/vendor/unzipper";

function findPkgDir(from: string, name: string): string | null {
  let dir = from;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name, "package.json");
    if (fs.existsSync(candidate)) return fs.realpathSync(path.dirname(candidate));
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function licenceOf(pj: Record<string, unknown>): string {
  const raw = pj.license ?? pj.licenses;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map((l) => (typeof l === "string" ? l : (l as { type?: string }).type)).join(" OR ");
  if (raw && typeof raw === "object") return String((raw as { type?: string }).type ?? "");
  return "";
}

function walk(root: string, deps: string[]) {
  const seen = new Map<string, { name: string; version: string; licence: string; dir: string }>();
  const queue: Array<[string, string]> = deps.map((d) => [root, d]);
  while (queue.length) {
    const [from, name] = queue.shift()!;
    const dir = findPkgDir(from, name);
    if (!dir || seen.has(dir)) continue;
    const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    seen.set(dir, { name: String(pj.name), version: String(pj.version), licence: licenceOf(pj), dir });
    for (const k of Object.keys((pj.dependencies as object) ?? {})) queue.push([dir, k]);
    for (const k of Object.keys((pj.optionalDependencies as object) ?? {})) queue.push([dir, k]);
  }
  return [...seen.values()];
}

describe("sheet editor dependency licences (ExcelJS)", () => {
  it("exceljs is a declared server dependency and every reachable package passes the gate", () => {
    const pj = JSON.parse(fs.readFileSync(path.join(serverRoot, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    expect(pj.dependencies?.exceljs).toBeTruthy();
    const all = walk(serverRoot, ["exceljs"]);
    expect(all.length).toBeGreaterThan(20);
    const violations = all.map((p) => ({ p, why: judgeLicence(p) })).filter((v) => v.why).map((v) => `${v.p.name}@${v.p.version}: ${v.why}`);
    expect(violations).toEqual([]);
    for (const banned of ["big-integer", "binary", "chainsaw", "buffers", "fstream"]) {
      expect(all.some((p) => p.name === banned), banned).toBe(false);
    }
  });

  it("unzipper is overridden only under exceljs, to the 3pace MIT shim, and no registry unzipper is locked", () => {
    const workspace = fs.readFileSync(path.join(repoRoot, "pnpm-workspace.yaml"), "utf8");
    const overrides = workspace.slice(workspace.indexOf("\noverrides:"));
    expect(overrides).not.toMatch(/^ {2}unzipper:/m);
    expect([...overrides.matchAll(/^ {2}([\w@/.-]+)>unzipper: (\S+)$/gm)].map((m) => [m[1], m[2]])).toEqual([["exceljs", SHIM_SPEC]]);
    const shim = JSON.parse(fs.readFileSync(path.join(repoRoot, SHIM_SPEC.slice(5), "package.json"), "utf8")) as Record<string, unknown>;
    expect(shim).toMatchObject({ name: "unzipper", license: "MIT" });
    expect(Object.keys((shim.dependencies as object) ?? {})).toEqual([]);
    const lock = fs.readFileSync(path.join(repoRoot, "pnpm-lock.yaml"), "utf8");
    expect(lock).not.toMatch(/^ {2}unzipper@\d/m);
    expect(lock).not.toMatch(/^ {2}big-integer@\d/m);
  });

  it("the shim is a working streaming zip parser (ExcelJS stream reader contract: Parse → entries with path / type / autodrain)", async () => {
    const req = createRequire(path.join(findPkgDir(serverRoot, "exceljs")!, "package.json"));
    const unzipper = req("unzipper") as { Parse: (o?: unknown) => NodeJS.ReadWriteStream & AsyncIterable<NodeJS.ReadableStream & { path: string; type: string; autodrain(): void }> };
    const ExcelJS = req("exceljs") as typeof import("exceljs");
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("A").getCell("A1").value = "hello";
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const zip = unzipper.Parse({ forceStream: true });
    Readable.from([buf.subarray(0, 100), buf.subarray(100)]).pipe(zip as unknown as NodeJS.WritableStream);
    const seen: Record<string, string> = {};
    for await (const entry of zip) {
      if (entry.path === "xl/sharedStrings.xml" || entry.path === "xl/worksheets/sheet1.xml") {
        const chunks: Buffer[] = [];
        for await (const c of entry) chunks.push(c as Buffer);
        seen[entry.path] = Buffer.concat(chunks).toString("utf8");
      } else entry.autodrain();
      expect(entry.type).toBe(entry.path.endsWith("/") ? "Directory" : "File");
    }
    expect(seen["xl/sharedStrings.xml"]).toContain("hello");
    // and ExcelJS's own streaming reader runs on it end to end
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buf]), { sharedStrings: "cache", worksheets: "emit" });
    const values: unknown[] = [];
    for await (const ws of reader) for await (const row of ws as AsyncIterable<{ values: unknown[] }>) values.push(...row.values.filter(Boolean));
    expect(values).toEqual(["hello"]);
  });
});
