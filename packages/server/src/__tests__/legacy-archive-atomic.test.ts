import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { isSensitivePathSegment } from "../sensitive-paths.ts";
import { LEGACY_ARCHIVE_FOLDER_TITLE, archiveLegacyWorkbench } from "../vault/legacy-workbench-archive.ts";

/** Track 0 rework #6: archive reuses the route sensitive-path rules; docs + provenance commit atomically. */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const realHome = process.env.HOME;
let home = "";
let workbench = "";

function tmp(prefix: string) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(d);
  return d;
}
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  home = tmp("tp-archive-atomic-home-");
  process.env.HOME = home;
  workbench = path.join(home, ".harness3", "workbench");
  fs.mkdirSync(workbench, { recursive: true });
  fs.writeFileSync(path.join(workbench, "notes.md"), "# 旧笔记");
  fs.writeFileSync(path.join(workbench, "data.csv"), "a,b\n1,2\n");
  fs.writeFileSync(path.join(workbench, "logo.png"), Buffer.from([1, 2, 3]));
});
afterEach(() => {
  process.env.HOME = realHome;
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function setup() {
  const store = new ThreePaceStore(tmp("tp-archive-atomic-data-"));
  stores.push(store);
  return store;
}
const provenanceCount = (store: ThreePaceStore) =>
  (store.vault!["db"].prepare("SELECT COUNT(*) AS n FROM doc_provenance").get() as { n: number }).n;
const archiveDocs = (store: ThreePaceStore) => {
  const docs = store.getSnapshot().docs;
  const root = docs.find((d) => d.kind === "folder" && d.title === LEGACY_ARCHIVE_FOLDER_TITLE);
  return root ? docs.filter((d) => d.parentId === root.id) : [];
};

describe("sensitive path rules are shared with the file routes", () => {
  it("skips every segment the routes block (.kube, .docker, .npmrc, .gpg …)", () => {
    for (const seg of [".kube", ".docker", ".npmrc", ".gpg", ".ssh", ".env", ".env.local", "id_rsa"]) {
      expect(isSensitivePathSegment(seg)).toBe(true);
    }
    expect(isSensitivePathSegment("notes")).toBe(false);
    fs.mkdirSync(path.join(workbench, ".kube"));
    fs.writeFileSync(path.join(workbench, ".kube", "config"), "token");
    fs.mkdirSync(path.join(workbench, ".docker"));
    fs.writeFileSync(path.join(workbench, ".docker", "config.json"), "{}");
    fs.writeFileSync(path.join(workbench, ".npmrc"), "//registry/:_authToken=x");
    const res = archiveLegacyWorkbench(setup(), { homeDir: home, dryRun: true });
    if (!res.ok) throw new Error(res.message);
    const sensitive = res.files.filter((f) => f.reason === "sensitive").map((f) => f.path).sort();
    expect(sensitive).toEqual([".docker", ".kube", ".npmrc"]);
  });
});

describe("archive is atomic", () => {
  it("a failure mid-commit leaves no docs, no provenance and no orphan attachments; retry imports exactly once", () => {
    const store = setup();
    const vault = store.vault!;
    const realApply = vault.apply.bind(vault);
    let failOnce = true;
    vault.apply = (plan, now) => {
      if (failOnce && plan.provenance?.length) {
        failOnce = false;
        throw new Error("injected disk failure");
      }
      return realApply(plan, now);
    };
    const attDir = path.join(store.dataDir, "attachments");
    const attachmentsBefore = fs.existsSync(attDir) ? fs.readdirSync(attDir).length : 0;

    expect(() => archiveLegacyWorkbench(store, { homeDir: home, dryRun: false, confirm: true })).toThrow(/injected disk failure/);
    expect(archiveDocs(store)).toEqual([]);
    expect(store.getSnapshot().docs.some((d) => d.title === LEGACY_ARCHIVE_FOLDER_TITLE)).toBe(false);
    expect(provenanceCount(store)).toBe(0);
    expect(fs.existsSync(attDir) ? fs.readdirSync(attDir).length : 0).toBe(attachmentsBefore);

    const retry = archiveLegacyWorkbench(store, { homeDir: home, dryRun: false, confirm: true });
    expect(retry).toMatchObject({ ok: true, imported: 3 });
    expect(provenanceCount(store)).toBe(3);
    expect(archiveDocs(store).map((d) => d.title).sort()).toEqual(["data.csv", "logo.png", "notes.md"]);

    const again = archiveLegacyWorkbench(store, { homeDir: home, dryRun: false, confirm: true });
    expect(again).toMatchObject({ ok: true, imported: 0 });
    expect(archiveDocs(store)).toHaveLength(3);
  });
});
