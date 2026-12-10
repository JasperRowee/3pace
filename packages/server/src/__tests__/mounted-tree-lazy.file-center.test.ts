import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LocalFileNode } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

/**
 * Astra closing #5 — mounted folders are browsable at any depth: `GET /api/folders/:id/tree?path=<rel>` returns the
 * direct children of that directory (dirs unexpanded), so the client fetches level by level beyond the old 4-level
 * scan. The level route is confined to the mount (no `..`, no symlink escape, no credential directories).
 */
let dataDir: string;
let mountDir: string;
let outsideDir: string;
let srv: RunningThreePaceServer;
const DEEP = ["l1", "l2", "l3", "l4", "l5", "l6", "l7"];

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-tree-"));
  mountDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-treemount-")));
  outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-treeout-")));
  fs.mkdirSync(path.join(mountDir, ...DEEP), { recursive: true });
  fs.writeFileSync(path.join(mountDir, ...DEEP, "deep.txt"), "bottom");
  fs.writeFileSync(path.join(mountDir, "l1", "l2", "l3", "l4", "l5", "five.txt"), "5");
  fs.mkdirSync(path.join(mountDir, ".ssh"));
  fs.writeFileSync(path.join(mountDir, ".ssh", "id_rsa"), "KEY");
  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUT");
  fs.symlinkSync(outsideDir, path.join(mountDir, "escape"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.store.mutate("test_mount", (snap) => {
    snap.mountedFolders.push({ id: "mf_deep", name: "深目录", rootPath: mountDir, addedAt: Date.now() });
  });
});
afterEach(async () => {
  await srv.close();
  for (const d of [dataDir, mountDir, outsideDir]) fs.rmSync(d, { recursive: true, force: true });
});

async function level(rel: string | null) {
  const qs = rel === null ? "" : `?path=${encodeURIComponent(rel)}`;
  const res = await fetch(`${srv.baseUrl}/api/folders/mf_deep/tree${qs}`);
  return { status: res.status, body: (await res.json()) as { ok: boolean; tree?: LocalFileNode[]; code?: string } };
}

describe("mounted folder tree · level-by-level beyond 4 levels", () => {
  it("walks every level down to depth 8 through the real route", async () => {
    let rel = "";
    for (const seg of DEEP) {
      const out = await level(rel);
      expect(out.status).toBe(200);
      const dir = out.body.tree!.find((n) => n.name === seg)!;
      expect(dir).toMatchObject({ kind: "dir", relativePath: rel ? `${rel}/${seg}` : seg });
      expect(dir.children).toBeUndefined(); // unexpanded: the client asks for the next level
      rel = dir.relativePath;
    }
    const bottom = await level(rel);
    expect(bottom.body.tree!.map((n) => [n.name, n.kind, n.relativePath])).toEqual([["deep.txt", "file", `${DEEP.join("/")}/deep.txt`]]);
  });

  it("the full scan marks truncated directories as not loaded instead of empty", async () => {
    const out = await level(null);
    const find = (nodes: LocalFileNode[], rel: string): LocalFileNode | undefined => {
      for (const n of nodes) {
        if (n.relativePath === rel) return n;
        const hit = n.children ? find(n.children, rel) : undefined;
        if (hit) return hit;
      }
      return undefined;
    };
    expect(find(out.body.tree!, "l1/l2/l3/l4")!.children).toBeUndefined();
  });

  it("stays inside the mount: `..`, symlink escape and credential directories are refused", async () => {
    for (const rel of ["../", "l1/../../", "escape", ".ssh", "/etc"]) {
      const out = await level(rel);
      expect(out.body.ok, rel).toBe(false);
      expect(JSON.stringify(out.body)).not.toContain("secret.txt");
      expect(JSON.stringify(out.body)).not.toContain("id_rsa");
    }
    const missing = await level("nope");
    expect(missing.status).toBe(404);
  });
});
