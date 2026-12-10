import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReviewDiffItem } from "@3pace/shared";
import { diffLines } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveLocalCodeReview, resolveReviewDiff, setLocalReviewRaceHookForTests } from "../chat-engine.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";

/**
 * Track 3 closeout #1: an AI review of a LOCAL file is resolved on the server in ONE atomic step — boundary check,
 * read the disk and compare it with the review's afterText (+ the client's expected hash), merge the per-hunk
 * decisions, write (temp + rename), update the review. If the disk moved on (another editor / git / bot wrote it),
 * nothing is written and the review stays pending.
 */
const BEFORE = "a\nb\nc\nd\ne\n";
const AFTER = "a\nB\nc\nd\nE\n";
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

const dirs: string[] = [];
const stores: ThreePaceStore[] = [];
const servers: RunningThreePaceServer[] = [];
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  setLocalReviewRaceHookForTests(null);
  for (const s of servers.splice(0)) await s.close();
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(d);
  return d;
}

function seed(store: ThreePaceStore, file: string, over: Partial<ReviewDiffItem> = {}): ReviewDiffItem {
  const review = {
    id: `rv_${Math.random().toString(36).slice(2)}`, threadId: "t", docId: null, localFilePath: file, targetTitle: path.basename(file),
    kind: "code", botId: "b", botName: "Bot", summary: "改两处", additions: 2, deletions: 2, beforeText: BEFORE, afterText: AFTER,
    status: "pending", hunks: diffLines(BEFORE, AFTER, "h"), createdAt: Date.now(), existedBefore: true, ...over,
  } as ReviewDiffItem;
  store.mutate("seed_review", (snap) => {
    snap.reviewDiffs.unshift(review);
  });
  return review;
}

function setup() {
  const data = tmp("tp-lr-data-");
  const repo = tmp("tp-lr-repo-");
  const file = path.join(repo, "x.ts");
  fs.writeFileSync(file, AFTER);
  const store = new ThreePaceStore(data);
  stores.push(store);
  store.mutate("mount", (snap) => {
    snap.mountedFolders = [...(snap.mountedFolders ?? []), { id: "mf1", name: "repo", rootPath: repo, addedAt: 0 } as never];
  });
  return { store, repo, file };
}
const statusOf = (store: ThreePaceStore, id: string) => store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === id)!.status;

describe("resolveLocalCodeReview · atomic compare-and-write", () => {
  it("mixed decisions write the merged text and settle the review", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    const second = r.hunks![1]!.id;
    const res = resolveLocalCodeReview(store, r.id, { rejectHunkIds: [second], expectedSha256: sha(AFTER) });
    expect(res).toMatchObject({ ok: true, decision: "accepted", text: "a\nB\nc\nd\ne\n" });
    expect(fs.readFileSync(file, "utf8")).toBe("a\nB\nc\nd\ne\n");
    expect(statusOf(store, r.id)).toBe("accepted");
  });

  it("disk changed after the AI edit → 409-style stale: disk untouched, review still pending", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    fs.writeFileSync(file, `${AFTER}// someone else\n`);
    const res = resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id] });
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.readFileSync(file, "utf8")).toBe(`${AFTER}// someone else\n`);
    expect(statusOf(store, r.id)).toBe("pending");
  });

  it("the client's expected hash must match the disk too (client saw an older disk)", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    const res = resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id], expectedSha256: sha(BEFORE) });
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.readFileSync(file, "utf8")).toBe(AFTER);
    expect(statusOf(store, r.id)).toBe("pending");
  });

  it("reject everything = revert to beforeText (guarded the same way); accept everything never writes but is guarded too", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: r.hunks!.map((h) => h.id) })).toMatchObject({ ok: true, decision: "reverted" });
    expect(fs.readFileSync(file, "utf8")).toBe(BEFORE);
    expect(statusOf(store, r.id)).toBe("reverted");

    const r2 = seed(store, file, { beforeText: "x\n", afterText: BEFORE, hunks: diffLines("x\n", BEFORE, "h2") });
    fs.writeFileSync(file, BEFORE);
    expect(resolveLocalCodeReview(store, r2.id, { rejectHunkIds: [], expectedSha256: sha(BEFORE) })).toMatchObject({ ok: true, decision: "accepted" });
    expect(fs.readFileSync(file, "utf8")).toBe(BEFORE);
    expect(statusOf(store, r2.id)).toBe("accepted");
  });

  it("round 3: accept-all (empty rejectHunkIds) checks the disk: modified / deleted / hash mismatch → stale, pending, disk as-is", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    fs.writeFileSync(file, `${AFTER}// later edit\n`);
    expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [], expectedSha256: sha(AFTER) })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.readFileSync(file, "utf8")).toBe(`${AFTER}// later edit\n`);
    expect(statusOf(store, r.id)).toBe("pending");

    fs.writeFileSync(file, AFTER);
    expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [], expectedSha256: sha(BEFORE) })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.readFileSync(file, "utf8")).toBe(AFTER);
    expect(statusOf(store, r.id)).toBe("pending");

    fs.rmSync(file);
    expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [] })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.existsSync(file)).toBe(false);
    expect(statusOf(store, r.id)).toBe("pending");
  });

  it("round 3: a write through the old fd after the candidate is published, while another editor saves anew → stale, the new save survives", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    const fd = fs.openSync(file, "r+"); // editor holding the original inode open
    setLocalReviewRaceHookForTests(() => {
      fs.writeSync(fd, "LATE-FD-WRITE\n", 0); // lands on the inode now held aside
      const tmpSave = `${file}.editor-save`;
      fs.writeFileSync(tmpSave, "NEW-EDITOR-SAVE\n");
      fs.renameSync(tmpSave, file); // another editor's atomic save replaces our published candidate
    }, "after_link");
    try {
      const res = resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id], expectedSha256: sha(AFTER) });
      expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    } finally {
      fs.closeSync(fd);
    }
    expect(fs.readFileSync(file, "utf8")).toBe("NEW-EDITOR-SAVE\n");
    expect(statusOf(store, r.id)).toBe("pending");
    // the late fd write is not lost either: it is kept next to the target
    const kept = fs.readdirSync(path.dirname(file)).filter((f) => f !== path.basename(file));
    expect(kept.some((f) => fs.readFileSync(path.join(path.dirname(file), f), "utf8").includes("LATE-FD-WRITE"))).toBe(true);
  });

  it("round 3: a late fd write after publish with no other save → stale, the late content is restored at the target", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    const fd = fs.openSync(file, "r+");
    setLocalReviewRaceHookForTests(() => {
      fs.writeSync(fd, "Z", 0);
    }, "after_link");
    try {
      expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id] })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    } finally {
      fs.closeSync(fd);
    }
    expect(fs.readFileSync(file, "utf8")).toBe(`Z${AFTER.slice(1)}`);
    expect(statusOf(store, r.id)).toBe("pending");
  });

  it("round 3 · HTTP: accept-all on a drifted disk returns 409 and keeps the review pending", async () => {
    const data = tmp("tp-lr-srv3-");
    const repo = tmp("tp-lr-srv3-repo-");
    const file = path.join(repo, "x.ts");
    fs.writeFileSync(file, AFTER);
    const srv = await startThreePaceServer({ port: 0, dataDir: data });
    servers.push(srv);
    srv.store.mutate("mount", (snap) => {
      snap.mountedFolders = [...(snap.mountedFolders ?? []), { id: "mf1", name: "repo", rootPath: repo, addedAt: 0 } as never];
    });
    const r = seed(srv.store, file);
    fs.writeFileSync(file, "drift\n");
    const res = await fetch(`${srv.baseUrl}/api/reviews/${r.id}/resolve-local`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rejectHunkIds: [], expectedSha256: sha(AFTER) }) });
    expect(res.status).toBe(409);
    expect(fs.readFileSync(file, "utf8")).toBe("drift\n");
    expect(statusOf(srv.store, r.id)).toBe("pending");
  });

  it("whole-review revert through the legacy path is guarded: a drifted disk is not overwritten (nor unlinked)", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    fs.writeFileSync(file, "user rewrote everything\n");
    expect(() => resolveReviewDiff(store, r.id, "revert")).toThrow(/DIFF_STALE|已被修改/);
    expect(fs.readFileSync(file, "utf8")).toBe("user rewrote everything\n");
    expect(statusOf(store, r.id)).toBe("pending");

    const created = seed(store, file, { existedBefore: false, beforeText: "" });
    expect(() => resolveReviewDiff(store, created.id, "revert")).toThrow(/DIFF_STALE|已被修改/);
    expect(fs.existsSync(file)).toBe(true);
  });

  it("round 2: a file deleted before commit → stale (409), NOT recreated, review pending — even with the original hash", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    fs.rmSync(file);
    const partial = resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id], expectedSha256: sha(AFTER) });
    expect(partial).toMatchObject({ ok: false, code: "DIFF_STALE" });
    const all = resolveLocalCodeReview(store, r.id, { rejectHunkIds: r.hunks!.map((h) => h.id), expectedSha256: sha(AFTER) });
    expect(all).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.existsSync(file)).toBe(false);
    expect(statusOf(store, r.id)).toBe("pending");
    expect(() => resolveReviewDiff(store, r.id, "revert")).toThrow(/DIFF_STALE/);
    expect(fs.existsSync(file)).toBe(false);
    expect(statusOf(store, r.id)).toBe("pending");
  });

  it("round 2: another process writes between the version check and the rename → stale, its content survives, review pending", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    setLocalReviewRaceHookForTests(() => fs.writeFileSync(file, "external write\n"));
    const res = resolveLocalCodeReview(store, r.id, { rejectHunkIds: r.hunks!.map((h) => h.id), expectedSha256: sha(AFTER) });
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.readFileSync(file, "utf8")).toBe("external write\n");
    expect(statusOf(store, r.id)).toBe("pending");
    // in-place append on the SAME inode (editor keeping the fd open) is caught too
    fs.writeFileSync(file, AFTER);
    setLocalReviewRaceHookForTests(() => fs.appendFileSync(file, "// appended\n"));
    expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id] })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.readFileSync(file, "utf8")).toBe(`${AFTER}// appended\n`);
    expect(statusOf(store, r.id)).toBe("pending");
    // legacy whole-review revert path, and the delete-a-created-file revert path
    fs.writeFileSync(file, AFTER);
    setLocalReviewRaceHookForTests(() => fs.writeFileSync(file, "late\n"));
    expect(() => resolveReviewDiff(store, r.id, "revert")).toThrow(/DIFF_STALE/);
    expect(fs.readFileSync(file, "utf8")).toBe("late\n");
    fs.writeFileSync(file, AFTER);
    const created = seed(store, file, { existedBefore: false, beforeText: "", hunks: diffLines("", AFTER, "c") });
    setLocalReviewRaceHookForTests(() => fs.writeFileSync(file, "late2\n"));
    expect(resolveLocalCodeReview(store, created.id, { rejectHunkIds: created.hunks!.map((h) => h.id) })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.readFileSync(file, "utf8")).toBe("late2\n");
    expect(statusOf(store, created.id)).toBe("pending");
  });

  it("round 2: a file deleted mid-commit (between check and swap) is not recreated", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    setLocalReviewRaceHookForTests(() => fs.rmSync(file));
    expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: r.hunks!.map((h) => h.id) })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(fs.existsSync(file)).toBe(false);
    expect(statusOf(store, r.id)).toBe("pending");
    expect(fs.readdirSync(path.dirname(file))).toEqual([]);
  });

  it("paths outside every allowed root are refused without touching them", () => {
    const { store } = setup();
    const outside = path.join(tmp("tp-lr-out-"), "y.ts");
    fs.writeFileSync(outside, AFTER);
    const r = seed(store, outside);
    expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id] })).toMatchObject({ ok: false, code: "FORBIDDEN_PATH" });
    expect(fs.readFileSync(outside, "utf8")).toBe(AFTER);
  });

  it("HTTP: POST /api/reviews/:id/resolve-local returns 409 on a stale disk and 200 when clean", async () => {
    const data = tmp("tp-lr-srv-");
    const repo = tmp("tp-lr-srv-repo-");
    const file = path.join(repo, "x.ts");
    fs.writeFileSync(file, AFTER);
    const srv = await startThreePaceServer({ port: 0, dataDir: data });
    servers.push(srv);
    srv.store.mutate("mount", (snap) => {
      snap.mountedFolders = [...(snap.mountedFolders ?? []), { id: "mf1", name: "repo", rootPath: repo, addedAt: 0 } as never];
    });
    const r = seed(srv.store, file);
    const post = (body: object) =>
      fetch(`${srv.baseUrl}/api/reviews/${r.id}/resolve-local`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    fs.writeFileSync(file, "drift\n");
    const stale = await post({ rejectHunkIds: [r.hunks![0]!.id] });
    expect(stale.status).toBe(409);
    expect(fs.readFileSync(file, "utf8")).toBe("drift\n");
    fs.writeFileSync(file, AFTER);
    const ok = await post({ rejectHunkIds: [r.hunks![0]!.id], expectedSha256: sha(AFTER) });
    expect(ok.status).toBe(200);
    expect(fs.readFileSync(file, "utf8")).toBe("a\nb\nc\nd\nE\n");
  });

  it("round 4: late old-fd write + another editor saving IN PLACE into the published candidate → stale, the in-place save survives", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    const fd = fs.openSync(file, "r+"); // editor still holding the original inode
    setLocalReviewRaceHookForTests(() => {
      fs.writeSync(fd, "LATE-FD-WRITE\n", 0); // lands on the inode held aside
      fs.writeFileSync(file, "IN-PLACE-EDITOR-SAVE\n"); // truncate + write on the candidate inode itself
    }, "after_link");
    try {
      expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id], expectedSha256: sha(AFTER) })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    } finally {
      fs.closeSync(fd);
    }
    expect(fs.readFileSync(file, "utf8")).toBe("IN-PLACE-EDITOR-SAVE\n");
    expect(statusOf(store, r.id)).toBe("pending");
    const kept = fs.readdirSync(path.dirname(file)).filter((f) => f !== path.basename(file));
    expect(kept.some((f) => fs.readFileSync(path.join(path.dirname(file), f), "utf8").includes("LATE-FD-WRITE"))).toBe(true);
  });

  it("round 4 · HTTP legacy /resolve (message card): accept on a modified or deleted disk → 409 DIFF_STALE, pending, disk as-is; clean → 200", async () => {
    const data = tmp("tp-lr-srv4-");
    const repo = tmp("tp-lr-srv4-repo-");
    const file = path.join(repo, "x.ts");
    fs.writeFileSync(file, AFTER);
    const srv = await startThreePaceServer({ port: 0, dataDir: data });
    servers.push(srv);
    srv.store.mutate("mount", (snap) => {
      snap.mountedFolders = [...(snap.mountedFolders ?? []), { id: "mf1", name: "repo", rootPath: repo, addedAt: 0 } as never];
    });
    const post = (id: string) =>
      fetch(`${srv.baseUrl}/api/reviews/${id}/resolve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "accept" }) });

    const r = seed(srv.store, file);
    fs.writeFileSync(file, "drift\n");
    const drift = await post(r.id);
    expect(drift.status).toBe(409);
    expect(((await drift.json()) as { code: string }).code).toBe("DIFF_STALE");
    expect(fs.readFileSync(file, "utf8")).toBe("drift\n");
    expect(statusOf(srv.store, r.id)).toBe("pending");

    fs.rmSync(file);
    const gone = await post(r.id);
    expect(gone.status).toBe(409);
    expect(fs.existsSync(file)).toBe(false);
    expect(statusOf(srv.store, r.id)).toBe("pending");

    fs.writeFileSync(file, AFTER);
    const ok = await post(r.id);
    expect(ok.status).toBe(200);
    expect(statusOf(srv.store, r.id)).toBe("accepted");
    expect(fs.readFileSync(file, "utf8")).toBe(AFTER);
  });

  it("final (a): editor rewrites the published candidate in place with ONLY line endings changed (LF → CRLF) → its bytes survive", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    const candidate = "a\nb\nc\nd\nE\n"; // AFTER with hunk 0 rejected
    const crlf = candidate.replace(/\n/g, "\r\n");
    const fd = fs.openSync(file, "r+");
    setLocalReviewRaceHookForTests(() => {
      fs.writeSync(fd, "LATE-FD-WRITE\n", 0);
      fs.writeFileSync(file, crlf); // same inode, same text modulo EOL
    }, "after_link");
    try {
      expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id], expectedSha256: sha(AFTER) })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    } finally {
      fs.closeSync(fd);
    }
    expect(fs.readFileSync(file).equals(Buffer.from(crlf, "utf8"))).toBe(true);
    expect(statusOf(store, r.id)).toBe("pending");
    const kept = fs.readdirSync(path.dirname(file)).filter((f) => f !== path.basename(file));
    expect(kept.some((f) => fs.readFileSync(path.join(path.dirname(file), f), "utf8").includes("LATE-FD-WRITE"))).toBe(true);
  });

  it("final (b): editor deletes the target after the candidate is published → path stays missing, late write kept aside, pending", () => {
    const { store, file } = setup();
    const r = seed(store, file);
    const fd = fs.openSync(file, "r+");
    setLocalReviewRaceHookForTests(() => {
      fs.writeSync(fd, "LATE-FD-WRITE\n", 0);
      fs.rmSync(file);
    }, "after_link");
    try {
      expect(resolveLocalCodeReview(store, r.id, { rejectHunkIds: [r.hunks![0]!.id], expectedSha256: sha(AFTER) })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    } finally {
      fs.closeSync(fd);
    }
    expect(fs.existsSync(file)).toBe(false);
    expect(statusOf(store, r.id)).toBe("pending");
    const kept = fs.readdirSync(path.dirname(file));
    expect(kept.some((f) => fs.readFileSync(path.join(path.dirname(file), f), "utf8").includes("LATE-FD-WRITE"))).toBe(true);
  });
});
