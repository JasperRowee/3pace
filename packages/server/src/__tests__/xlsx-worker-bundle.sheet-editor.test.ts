import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { activeXlsxImportTasks, importWorkbookXlsx, setXlsxImportWorkerResolverForTests } from "../runtime/sheet/xlsx-exceljs.ts";

/**
 * Astra REJECT round 3 · #1: the production server ships the XLSX import worker and never falls back to parsing
 * untrusted workbooks on the server's main thread.
 *  - a missing worker entry, or a worker that cannot start, is a structured WORKER_UNAVAILABLE failure (no parse);
 *  - the DMG server bundle step emits `xlsx-import-worker.mjs` next to `server-bundle.mjs`;
 *  - with the BUILT artifacts (plain node, no tsx), a timeout terminates the worker thread: no CPU keeps burning.
 */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const tmp: string[] = [];
afterAll(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
afterEach(() => setXlsxImportWorkerResolverForTests(null));

async function smallXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("表").addRow(["a", 1]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("no in-process fallback", () => {
  it("no worker entry → WORKER_UNAVAILABLE, nothing parsed", async () => {
    setXlsxImportWorkerResolverForTests(() => null);
    const out = await importWorkbookXlsx(await smallXlsx());
    expect(out).toMatchObject({ ok: false, code: "WORKER_UNAVAILABLE" });
    expect(activeXlsxImportTasks()).toBe(0);
  });

  it("a worker that fails to start → WORKER_UNAVAILABLE (not a silent main-thread parse)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-xlsx-broken-"));
    tmp.push(dir);
    const broken = path.join(dir, "xlsx-import-worker.mjs");
    fs.writeFileSync(broken, 'import "./does-not-exist.mjs";\n');
    setXlsxImportWorkerResolverForTests(() => ({ url: pathToFileURL(broken) }));
    const out = await importWorkbookXlsx(await smallXlsx());
    expect(out).toMatchObject({ ok: false, code: "WORKER_UNAVAILABLE" });
    expect(activeXlsxImportTasks()).toBe(0);
  });

  it("the source keeps no in-process import path in importWorkbookXlsx", () => {
    const src = fs.readFileSync(path.join(REPO, "packages/server/src/runtime/sheet/xlsx-exceljs.ts"), "utf8");
    const body = src.slice(src.indexOf("export async function importWorkbookXlsx("));
    expect(body.slice(0, body.indexOf("\n}\n"))).not.toMatch(/importWorkbookXlsxInProcess\(/);
  });
});

describe("production bundle", () => {
  let outDir: string;
  let bigPath: string;
  beforeAll(async () => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-server-bundle-"));
    tmp.push(outDir);
    const { bundleServer, bundleServerModule } = (await import(pathToFileURL(path.join(REPO, "scripts/server-bundle.mjs")).href)) as {
      bundleServer: (o: { repoRoot: string; outDir: string }) => Promise<{ server: string; xlsxWorker: string }>;
      bundleServerModule: (o: { repoRoot: string; entry: string; outfile: string }) => Promise<void>;
    };
    const built = await bundleServer({ repoRoot: REPO, outDir });
    expect(built.server).toBe(path.join(outDir, "server-bundle.mjs"));
    expect(built.xlsxWorker).toBe(path.join(outDir, "xlsx-import-worker.mjs"));
    // a probe built with the SAME options, placed where the server bundle lives (same worker resolution)
    await bundleServerModule({ repoRoot: REPO, entry: path.join(REPO, "packages/server/src/runtime/sheet/xlsx-exceljs.ts"), outfile: path.join(outDir, "xlsx-probe.mjs") });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("大表");
    for (let r = 0; r < 60_000; r++) ws.addRow([`行${r}`, r, r * 2, `=B${r + 1}+C${r + 1}`, "备注文本"]);
    bigPath = path.join(outDir, "big.xlsx");
    fs.writeFileSync(bigPath, Buffer.from(await wb.xlsx.writeBuffer()));
  }, 180_000);

  it("emits a standalone xlsx-import-worker.mjs next to server-bundle.mjs (no .ts imports)", () => {
    const worker = fs.readFileSync(path.join(outDir, "xlsx-import-worker.mjs"), "utf8");
    expect(worker).not.toMatch(/from\s+["'][^"']+\.ts["']/);
    expect(worker).toContain("worker_threads");
    expect(fs.readFileSync(path.join(outDir, "server-bundle.mjs"), "utf8")).toContain("xlsx-import-worker.mjs");
  });

  function runProbe(script: string): Record<string, unknown> {
    const probe = path.join(outDir, `run-${Math.random().toString(36).slice(2)}.mjs`);
    fs.writeFileSync(probe, script);
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: outDir, TMPDIR: outDir };
    const out = execFileSync(process.execPath, [probe], { cwd: outDir, env, encoding: "utf8", timeout: 90_000 });
    return JSON.parse(out.trim().split("\n").pop()!);
  }

  it("built artifacts, plain node: a timeout terminates the worker thread (TIMEOUT, no CPU keeps burning)", () => {
    const r = runProbe(`
import fs from "node:fs";
import { importWorkbookXlsx, activeXlsxImportTasks } from "./xlsx-probe.mjs";
const buf = fs.readFileSync(${JSON.stringify(bigPath)});
const t0 = Date.now();
const out = await importWorkbookXlsx(buf, { timeoutMs: 80 });
const elapsed = Date.now() - t0;
const c0 = process.cpuUsage();
await new Promise((r) => setTimeout(r, 600));
const c = process.cpuUsage(c0);
console.log(JSON.stringify({ code: out.code, ok: out.ok, elapsed, active: activeXlsxImportTasks(), cpuMs: (c.user + c.system) / 1000 }));
`);
    expect(r).toMatchObject({ ok: false, code: "TIMEOUT", active: 0 });
    expect(r.elapsed as number).toBeLessThan(5_000);
    // a still-running parser would burn ~600 ms of CPU in this window
    expect(r.cpuMs as number).toBeLessThan(200);
  }, 120_000);

  it("built artifacts, plain node: the import runs off the main thread and succeeds", () => {
    const r = runProbe(`
import fs from "node:fs";
import { importWorkbookXlsx } from "./xlsx-probe.mjs";
const buf = fs.readFileSync(${JSON.stringify(bigPath)});
let maxGap = 0, last = Date.now();
const iv = setInterval(() => { const n = Date.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 10);
const out = await importWorkbookXlsx(buf, { timeoutMs: 60000 });
clearInterval(iv);
console.log(JSON.stringify({ ok: out.ok, rows: out.ok ? out.sheets[0].rows.length : 0, code: out.code ?? null, maxGap }));
`);
    expect(r).toMatchObject({ ok: true, rows: 60_000 });
    expect(r.maxGap as number).toBeLessThan(400);
  }, 120_000);

  it("built artifacts without the worker file → WORKER_UNAVAILABLE (never a main-thread parse)", () => {
    const lonely = fs.mkdtempSync(path.join(os.tmpdir(), "tp-server-noworker-"));
    tmp.push(lonely);
    fs.copyFileSync(path.join(outDir, "xlsx-probe.mjs"), path.join(lonely, "xlsx-probe.mjs"));
    const probe = path.join(lonely, "run.mjs");
    fs.writeFileSync(probe, `
import fs from "node:fs";
import { importWorkbookXlsx } from "./xlsx-probe.mjs";
const out = await importWorkbookXlsx(fs.readFileSync(${JSON.stringify(bigPath)}), { timeoutMs: 60000 });
console.log(JSON.stringify({ ok: out.ok, code: out.code ?? null }));
`);
    const out = execFileSync(process.execPath, [probe], { cwd: lonely, env: { PATH: process.env.PATH ?? "", HOME: lonely, TMPDIR: lonely }, encoding: "utf8", timeout: 60_000 });
    expect(JSON.parse(out.trim().split("\n").pop()!)).toEqual({ ok: false, code: "WORKER_UNAVAILABLE" });
  }, 120_000);

  it("build-dmg bundles the server through the shared step (worker shipped with the DMG)", () => {
    const src = fs.readFileSync(path.join(REPO, "scripts/build-dmg.mjs"), "utf8");
    expect(src).toMatch(/bundleServer\(/);
    expect(src).not.toMatch(/entryPoints:\s*\[path\.join\(REPO_ROOT, "packages\/server\/src\/cli\.ts"\)\]/);
  });
});
