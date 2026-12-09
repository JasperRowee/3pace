import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { LEGACY_ARCHIVE_FOLDER_TITLE, archiveLegacyWorkbench } from "../vault/legacy-workbench-archive.ts";

const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const servers: RunningThreePaceServer[] = [];
const realHome = process.env.HOME;
let fakeHome = "";
let workbench = "";

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function snapshotTree(root: string): Record<string, { content: string; mtimeMs: number }> {
  const out: Record<string, { content: string; mtimeMs: number }> = {};
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) out[path.relative(root, full)] = { content: fs.readFileSync(full, "base64"), mtimeMs: fs.statSync(full).mtimeMs };
    }
  };
  walk(root);
  return out;
}

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  fakeHome = makeTempDir("tp-archive-home-");
  process.env.HOME = fakeHome;
  workbench = path.join(fakeHome, ".harness3", "workbench");
  fs.mkdirSync(path.join(workbench, "项目", "账本"), { recursive: true });
  fs.writeFileSync(path.join(workbench, "notes.md"), "# 旧笔记\n内容");
  fs.writeFileSync(path.join(workbench, "项目", "账本", "流水.csv"), "日期,金额\n2026-12-01,100\n");
  fs.writeFileSync(path.join(workbench, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  fs.writeFileSync(path.join(workbench, ".env"), "SECRET=1");
  const outside = makeTempDir("tp-archive-outside-");
  fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(workbench, "escape.txt"));
});

afterEach(async () => {
  process.env.HOME = realHome;
  for (const srv of servers.splice(0)) await srv.close();
  for (const s of stores.splice(0)) s.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const store = new ThreePaceStore(makeTempDir("tp-archive-data-"));
  stores.push(store);
  return store;
}

describe("Legacy .harness3/workbench archive", () => {
  it("dry-runs by default without touching the store or the source", () => {
    const store = setup();
    const before = snapshotTree(workbench);
    const docCount = store.getSnapshot().docs.length;
    const res = archiveLegacyWorkbench(store, { homeDir: fakeHome });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dryRun).toBe(true);
    const byPath = Object.fromEntries(res.files.map((f) => [f.path, f]));
    expect(byPath["notes.md"]).toMatchObject({ action: "import", kind: "doc" });
    expect(byPath[path.join("项目", "账本", "流水.csv")]).toMatchObject({ action: "import", kind: "sheet" });
    expect(byPath["logo.png"]).toMatchObject({ action: "import", kind: "file" });
    expect(byPath[".env"]).toMatchObject({ action: "skip", reason: "sensitive" });
    expect(byPath["escape.txt"]).toMatchObject({ action: "skip", reason: "symlink_outside" });
    expect(store.getSnapshot().docs.length).toBe(docCount);
    expect(snapshotTree(workbench)).toEqual(before);
  });

  it("imports into the archive folder (mirroring directories), idempotently, never modifying the source", () => {
    const store = setup();
    const before = snapshotTree(workbench);
    const res = archiveLegacyWorkbench(store, { homeDir: fakeHome, dryRun: false, confirm: true });
    expect(res).toMatchObject({ ok: true, dryRun: false, imported: 3 });
    const docs = store.getSnapshot().docs;
    const root = docs.find((d) => d.kind === "folder" && d.title === LEGACY_ARCHIVE_FOLDER_TITLE)!;
    expect(root).toBeTruthy();
    const md = docs.find((d) => d.title === "notes.md")!;
    expect(md).toMatchObject({ kind: "doc", content: "# 旧笔记\n内容", parentId: root.id });
    const csv = docs.find((d) => d.title === "流水.csv")!;
    expect(csv.kind).toBe("sheet");
    expect(csv.sheets![0]!.rows[1]![1]!.raw).toBe("100");
    const ledger = docs.find((d) => d.id === csv.parentId)!;
    expect(ledger).toMatchObject({ kind: "folder", title: "账本" });
    expect(docs.find((d) => d.id === ledger.parentId)).toMatchObject({ kind: "folder", title: "项目", parentId: root.id });
    const png = docs.find((d) => d.title === "logo.png")!;
    expect(png.kind).toBe("file");
    expect(png.fileAttachmentId).toBeTruthy();
    expect(docs.some((d) => d.title === ".env" || d.title === "escape.txt")).toBe(false);

    const again = archiveLegacyWorkbench(store, { homeDir: fakeHome, dryRun: false, confirm: true });
    expect(again).toMatchObject({ ok: true, imported: 0 });
    expect(store.getSnapshot().docs.filter((d) => d.title === LEGACY_ARCHIVE_FOLDER_TITLE)).toHaveLength(1);
    expect(snapshotTree(workbench)).toEqual(before);
    expect(store.getKv("legacy_workbench_archive_v1")).toMatchObject({ imported: 0 });
  });

  it("requires confirm:true for a real run and reports a missing source cleanly", () => {
    const store = setup();
    expect(archiveLegacyWorkbench(store, { homeDir: fakeHome, dryRun: false })).toMatchObject({ ok: false, code: "BAD_REQUEST" });
    fs.rmSync(path.join(fakeHome, ".harness3"), { recursive: true, force: true });
    expect(archiveLegacyWorkbench(store, { homeDir: fakeHome })).toMatchObject({ ok: true, files: [] });
  });

  it("serves POST /api/legacy/workbench/archive (dry run default)", async () => {
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: makeTempDir("tp-archive-srv-") });
    servers.push(srv);
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/legacy/workbench/archive`, { method: "POST" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, dryRun: true });
    expect(json.files.length).toBeGreaterThanOrEqual(3);
  });
});
