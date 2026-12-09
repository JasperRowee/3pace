import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { isLegacyWorkbenchPath } from "../legacy-paths.ts";
import { applyLocalRepoDiff, isPathInsideAnyRoot } from "../tool-doc-ops.ts";

const servers: RunningThreePaceServer[] = [];
const tempDirs: string[] = [];
const realHome = process.env.HOME;
let fakeHome = "";
let workbench = "";

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  fakeHome = makeTempDir("tp-fakehome-");
  process.env.HOME = fakeHome;
  workbench = path.join(fakeHome, ".harness3", "workbench");
  fs.mkdirSync(workbench, { recursive: true });
  fs.writeFileSync(path.join(workbench, "a.md"), "# legacy");
});

afterEach(async () => {
  process.env.HOME = realHome;
  for (const srv of servers.splice(0)) await srv.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("isLegacyWorkbenchPath", () => {
  it("matches .harness3 and all descendants, including non-existing paths", () => {
    expect(isLegacyWorkbenchPath(path.join(fakeHome, ".harness3"), fakeHome)).toBe(true);
    expect(isLegacyWorkbenchPath(path.join(workbench, "a.md"), fakeHome)).toBe(true);
    expect(isLegacyWorkbenchPath(path.join(workbench, "new", "x.md"), fakeHome)).toBe(true);
    expect(isLegacyWorkbenchPath(path.join(fakeHome, ".harness3x", "a.md"), fakeHome)).toBe(false);
    expect(isLegacyWorkbenchPath(path.join(fakeHome, "Documents"), fakeHome)).toBe(false);
  });

  it("resolves symlinks that point into .harness3", () => {
    const link = path.join(fakeHome, "innocent-link");
    fs.symlinkSync(workbench, link);
    expect(isLegacyWorkbenchPath(path.join(link, "a.md"), fakeHome)).toBe(true);
  });

  it.runIf(process.platform === "darwin")("is case-insensitive on darwin", () => {
    expect(isLegacyWorkbenchPath(path.join(fakeHome, ".Harness3", "workbench", "a.md"), fakeHome)).toBe(true);
  });

  it("defaults to os.homedir()", () => {
    expect(isLegacyWorkbenchPath(path.join(workbench, "a.md"))).toBe(true);
  });
});

describe("Legacy workbench guards", () => {
  it("G4: isPathInsideAnyRoot never admits .harness3 even when it is listed as a root", () => {
    expect(isPathInsideAnyRoot(path.join(workbench, "a.md"), [workbench])).toBe(false);
    expect(isPathInsideAnyRoot(path.join(fakeHome, "ok", "a.md"), [fakeHome])).toBe(true);
  });

  it("G5: applyLocalRepoDiff refuses to write and leaves the file untouched", async () => {
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: makeTempDir("tp-guard-data-") });
    servers.push(srv);
    const snap = srv.store.getSnapshot();
    snap.mountedFolders.push({ id: "fld_x", name: "wb", rootPath: workbench, addedAt: Date.now() });
    const res = applyLocalRepoDiff(snap, srv.store.dataDir, { id: "b", name: "B" } as Bot, "t", {
      filePath: path.join(workbench, "a.md"),
      afterText: "overwritten",
    });
    expect(res).toMatchObject({ ok: false, code: "LEGACY_WORKBENCH_BLOCKED" });
    expect(fs.readFileSync(path.join(workbench, "a.md"), "utf8")).toBe("# legacy");
  });

  it("G1/G2/G3: HTTP file routes and folder mounts reject .harness3", async () => {
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: makeTempDir("tp-guard-data-") });
    servers.push(srv);
    const base = `http://127.0.0.1:${srv.port}`;
    const target = path.join(workbench, "a.md");

    const raw = await fetch(`${base}/api/files/raw?path=${encodeURIComponent(target)}`);
    expect(raw.status).toBeGreaterThanOrEqual(400);

    const rename = await fetch(`${base}/api/files/rename`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: target, newName: "b.md" }),
    });
    expect(rename.status).toBeGreaterThanOrEqual(400);
    expect(fs.existsSync(target)).toBe(true);

    const mount = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "wb", rootPath: path.join(fakeHome, ".harness3") }),
    });
    expect(mount.status).toBe(422);
    expect(await mount.json()).toMatchObject({ ok: false, code: "LEGACY_WORKBENCH_BLOCKED" });
    expect(srv.store.getSnapshot().mountedFolders.some((f) => f.rootPath.includes(".harness3"))).toBe(false);

    // A mount that predates the guard is ignored as an allowed root.
    srv.store.mutate("test_legacy_mount", (snap) => {
      snap.mountedFolders.push({ id: "fld_old", name: "old", rootPath: workbench, addedAt: Date.now() });
    });
    const raw2 = await fetch(`${base}/api/files/raw?path=${encodeURIComponent(target)}`);
    expect(raw2.status).toBeGreaterThanOrEqual(400);

    const upload = await fetch(`${base}/api/docs/upload-local`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filePath: target }),
    });
    expect(upload.status).toBe(422);
    expect(await upload.json()).toMatchObject({ code: "LEGACY_WORKBENCH_BLOCKED" });
  });

  it("G3: crud.createFolder throws a 422 LEGACY_WORKBENCH_BLOCKED error", async () => {
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: makeTempDir("tp-guard-data-") });
    servers.push(srv);
    const crud = handleAssetAndStudioMutations(srv.store);
    expect(() => crud.createFolder({ name: "x", rootPath: workbench })).toThrow(/harness3/);
  });
});
