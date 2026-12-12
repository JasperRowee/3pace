import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COALESCE_WINDOW_MS,
  ResultCoalescer,
  classifyResultUrgency,
  type BackgroundResult,
} from "../chat/result-coalescer.ts";
import {
  CLAIMS_DIRNAME,
  ClaimLock,
  SHARED_RESULTS_DIRNAME,
  SharedResultCache,
  cacheKeyToFilename,
} from "../runtime/claim-lock.ts";
import {
  TASK_CHECKPOINTS_DIRNAME,
  TaskCheckpointStore,
  TaskSuspendTimeoutError,
  coerceMissingParamValue,
  type ArtifactPointer,
  type TaskCheckpoint,
} from "../runtime/task-checkpoint.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256(content: string | Buffer): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

describe("Wave 5 Track B — TaskCheckpointStore", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTempDir("3pace-w5b-cp-");
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("suspendShort then deliverReply resolves in-memory promise and writes no file", async () => {
    const store = new TaskCheckpointStore(tmpDir);
    const waitPromise = store.suspendShort("task_short_1", "thr_1", 5_000);

    const res = store.deliverReply("task_short_1", "thr_1", "approved");
    expect(res).toEqual({ ok: true, resolvedInMemory: true });
    await expect(waitPromise).resolves.toBe("approved");

    const cpDir = path.join(tmpDir, TASK_CHECKPOINTS_DIRNAME);
    expect(fs.existsSync(cpDir)).toBe(false);
  });

  it("suspendShort rejects with TaskSuspendTimeoutError after shortWaitMs", async () => {
    vi.useFakeTimers();
    const store = new TaskCheckpointStore(tmpDir);
    const waitPromise = store.suspendShort("task_timeout_1", "thr_1", 1_000);

    // Attach catch handler before advancing timers to avoid unhandled rejection warning
    const assertion = expect(waitPromise).rejects.toBeInstanceOf(TaskSuspendTimeoutError);
    await vi.advanceTimersByTimeAsync(1_001);
    await assertion;

    try {
      await waitPromise;
    } catch (err) {
      expect(err).toBeInstanceOf(TaskSuspendTimeoutError);
      expect((err as TaskSuspendTimeoutError).taskId).toBe("task_timeout_1");
    }
  });

  it("checkpointLong writes task-checkpoints/<taskId>.json and fresh store sees it via get", () => {
    const store1 = new TaskCheckpointStore(tmpDir);
    const now = 1_700_000_000_000;
    const saved = store1.checkpointLong(
      {
        taskId: "task_long_1",
        threadId: "thr_1",
        botId: "bot_1",
        completedSteps: ["step1"],
        artifactPointers: [],
        nextStep: "step2",
        missingParam: { name: "format", type: "choice", prompt: "Pick format", choices: ["pdf", "md"] },
      },
      { longTtlMs: 60_000 },
      now,
    );

    const expectedFile = path.join(tmpDir, TASK_CHECKPOINTS_DIRNAME, "task_long_1.json");
    expect(fs.existsSync(expectedFile)).toBe(true);
    expect(saved.createdAt).toBe(now);
    expect(saved.expiresAt).toBe(now + 60_000);

    const store2 = new TaskCheckpointStore(tmpDir);
    expect(store2.get("task_long_1")).toEqual(saved);
    expect(store2.listForThread("thr_1")).toEqual([saved]);
  });

  it("resume returns thread_mismatch when threadId does not match", () => {
    const store = new TaskCheckpointStore(tmpDir);
    const now = 1_700_000_000_000;
    store.checkpointLong(
      {
        taskId: "task_thr_1",
        threadId: "thr_a",
        botId: "bot_1",
        completedSteps: [],
        artifactPointers: [],
        nextStep: "step2",
        missingParam: { name: "note", type: "string", prompt: "Note?" },
      },
      undefined,
      now,
    );

    const res = store.resume("task_thr_1", "thr_b", "hello", now + 100);
    expect(res).toEqual({ ok: false, reason: "thread_mismatch" });
    expect(store.get("task_thr_1")).not.toBeNull();
  });

  it("resume returns expired past expiresAt and sweepExpired removes expired files", () => {
    const store = new TaskCheckpointStore(tmpDir);
    const now = 1_700_000_000_000;
    store.checkpointLong(
      {
        taskId: "task_exp_1",
        threadId: "thr_1",
        botId: "bot_1",
        completedSteps: [],
        artifactPointers: [],
        nextStep: "step2",
        missingParam: { name: "note", type: "string", prompt: "Note?" },
      },
      { longTtlMs: 1_000 },
      now,
    );

    const res = store.resume("task_exp_1", "thr_1", "hello", now + 1_000);
    expect(res).toEqual({ ok: false, reason: "expired" });

    const swept = store.sweepExpired(now + 1_000);
    expect(swept).toEqual(["task_exp_1"]);
    expect(store.get("task_exp_1")).toBeNull();
  });

  it("validates artifacts on resume, keeps checkpoint when missing, and deletes on success after restore", () => {
    const store = new TaskCheckpointStore(tmpDir);
    const artifactRel = "artifacts/draft.txt";
    const artifactAbs = path.join(tmpDir, artifactRel);
    fs.mkdirSync(path.dirname(artifactAbs), { recursive: true });
    fs.writeFileSync(artifactAbs, "draft content", "utf8");
    const ptr: ArtifactPointer = {
      kind: "file",
      path: artifactRel,
      sha256: sha256("draft content"),
    };

    const now = 1_700_000_000_000;
    store.checkpointLong(
      {
        taskId: "task_art_1",
        threadId: "thr_1",
        botId: "bot_1",
        completedSteps: ["draft"],
        artifactPointers: [ptr],
        nextStep: "publish",
        missingParam: { name: "confirm", type: "boolean", prompt: "Publish?" },
      },
      undefined,
      now,
    );

    // Delete artifact -> artifact_missing, checkpoint kept
    fs.unlinkSync(artifactAbs);
    const failed = store.resume("task_art_1", "thr_1", "yes", now + 10);
    expect(failed).toEqual({ ok: false, reason: "artifact_missing", missing: [ptr] });
    expect(store.get("task_art_1")).not.toBeNull();

    // Restore artifact with matching content -> ok, checkpoint deleted
    fs.writeFileSync(artifactAbs, "draft content", "utf8");
    const ok = store.resume("task_art_1", "thr_1", "yes", now + 20);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value).toBe(true);
      expect(ok.checkpoint.taskId).toBe("task_art_1");
    }
    expect(store.get("task_art_1")).toBeNull();
  });

  it("returns artifact_missing when sha256 does not match", () => {
    const store = new TaskCheckpointStore(tmpDir);
    const artifactAbs = path.join(tmpDir, "out.txt");
    fs.writeFileSync(artifactAbs, "original", "utf8");
    const ptr: ArtifactPointer = {
      kind: "file",
      path: artifactAbs,
      sha256: sha256("original"),
    };

    const now = 1_700_000_000_000;
    store.checkpointLong(
      {
        taskId: "task_sha_1",
        threadId: "thr_1",
        botId: "bot_1",
        completedSteps: [],
        artifactPointers: [ptr],
        nextStep: "finish",
        missingParam: { name: "title", type: "string", prompt: "Title?" },
      },
      undefined,
      now,
    );

    // Tamper with artifact content
    fs.writeFileSync(artifactAbs, "tampered", "utf8");
    const res = store.resume("task_sha_1", "thr_1", "My Title", now + 10);
    expect(res).toEqual({ ok: false, reason: "artifact_missing", missing: [ptr] });
    expect(store.get("task_sha_1")).not.toBeNull();
  });

  it("returns invalid_value when number param receives non-numeric input", () => {
    const store = new TaskCheckpointStore(tmpDir);
    const now = 1_700_000_000_000;
    store.checkpointLong(
      {
        taskId: "task_num_1",
        threadId: "thr_1",
        botId: "bot_1",
        completedSteps: [],
        artifactPointers: [],
        nextStep: "calc",
        missingParam: { name: "count", type: "number", prompt: "How many?" },
      },
      undefined,
      now,
    );

    expect(store.resume("task_num_1", "thr_1", "abc", now + 10)).toEqual({
      ok: false,
      reason: "invalid_value",
    });

    const ok = store.resume("task_num_1", "thr_1", "42", now + 20);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value).toBe(42);
    }
  });

  it("throws on invalid taskId to prevent path traversal", () => {
    const store = new TaskCheckpointStore(tmpDir);
    expect(() => store.get("../x")).toThrow();
    expect(() =>
      store.checkpointLong({
        taskId: "../x",
        threadId: "thr_1",
        botId: "bot_1",
        completedSteps: [],
        artifactPointers: [],
        nextStep: "s",
        missingParam: { name: "x", type: "string", prompt: "x" },
      } as Omit<TaskCheckpoint, "createdAt" | "expiresAt">),
    ).toThrow();
    expect(() => store.resume("../x", "thr_1", "val")).toThrow();
  });

  it("chooseMode and coerceMissingParamValue handle all supported types", () => {
    const store = new TaskCheckpointStore(tmpDir);
    expect(store.chooseMode(90_000)).toBe("short");
    expect(store.chooseMode(90_001)).toBe("long");
    expect(store.chooseMode(5_000, { shortWaitMs: 3_000 })).toBe("long");

    expect(coerceMissingParamValue({ name: "c", type: "choice", prompt: "p", choices: ["PDF", "HTML"] }, "pdf")).toEqual({
      ok: true,
      value: "PDF",
    });
    expect(coerceMissingParamValue({ name: "c", type: "choice", prompt: "p", choices: ["PDF", "HTML"] }, "docx")).toEqual({
      ok: false,
    });
    expect(coerceMissingParamValue({ name: "f", type: "file", prompt: "p" }, " /tmp/a.txt ")).toEqual({
      ok: true,
      value: "/tmp/a.txt",
    });
    expect(coerceMissingParamValue({ name: "s", type: "string", prompt: "p" }, "   ")).toEqual({
      ok: false,
    });
  });

  it("P0-02: rejects absolute, parent-relative (..), and symlink-escaping shared_cache pointers", () => {
    const store = new TaskCheckpointStore(tmpDir);
    const sharedDir = path.join(tmpDir, SHARED_RESULTS_DIRNAME);
    fs.mkdirSync(sharedDir, { recursive: true });

    // Create an outside victim file that must never be accepted via shared_cache pointers
    const outsideDir = makeTempDir("3pace-w5b-outside-");
    try {
      const outsideFile = path.join(outsideDir, "secret.txt");
      fs.writeFileSync(outsideFile, "top-secret", "utf8");
      const outsideHash = sha256("top-secret");

      // Symlink inside shared-results/ pointing outside
      const symlinkPath = path.join(sharedDir, "escape.txt");
      fs.symlinkSync(outsideFile, symlinkPath);

      // Valid file inside shared-results/
      const validFile = path.join(sharedDir, "valid.txt");
      fs.writeFileSync(validFile, "safe-data", "utf8");

      const now = 1_700_000_000_000;
      const badPointers: ArtifactPointer[] = [
        { kind: "shared_cache", path: `../${path.basename(outsideDir)}/secret.txt`, sha256: outsideHash },
        { kind: "shared_cache", path: outsideFile, sha256: outsideHash },
        { kind: "shared_cache", path: "escape.txt", sha256: outsideHash },
      ];

      for (let i = 0; i < badPointers.length; i += 1) {
        const ptr = badPointers[i]!;
        const taskId = `task_bad_ptr_${i}`;
        store.checkpointLong(
          {
            taskId,
            threadId: "thr_1",
            botId: "bot_1",
            completedSteps: [],
            artifactPointers: [ptr],
            nextStep: "finish",
            missingParam: { name: "ok", type: "boolean", prompt: "ok?" },
          },
          undefined,
          now,
        );
        const res = store.resume(taskId, "thr_1", "yes", now + 10);
        expect(res).toEqual({ ok: false, reason: "artifact_missing", missing: [ptr] });
      }

      // Valid relative shared_cache pointer succeeds
      store.checkpointLong(
        {
          taskId: "task_good_shared_ptr",
          threadId: "thr_1",
          botId: "bot_1",
          completedSteps: [],
          artifactPointers: [{ kind: "shared_cache", path: "valid.txt", sha256: sha256("safe-data") }],
          nextStep: "finish",
          missingParam: { name: "ok", type: "boolean", prompt: "ok?" },
        },
        undefined,
        now,
      );
      const okRes = store.resume("task_good_shared_ptr", "thr_1", "yes", now + 10);
      expect(okRes.ok).toBe(true);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("P1-07: concurrent resumes for the same taskId have strictly one winner and report already_claimed while claiming", async () => {
    const store = new TaskCheckpointStore(tmpDir);
    const now = 1_700_000_000_000;

    store.checkpointLong(
      {
        taskId: "task_race_1",
        threadId: "thr_1",
        botId: "bot_1",
        completedSteps: ["s1"],
        artifactPointers: [],
        nextStep: "s2",
        missingParam: { name: "ans", type: "string", prompt: "Answer?" },
      },
      undefined,
      now,
    );

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        Promise.resolve().then(() => store.resume("task_race_1", "thr_1", "go", now + 10)),
      ),
    );

    const winners = results.filter((r) => r.ok);
    const losers = results.filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(4);
    for (const loser of losers) {
      if (!loser.ok) {
        expect(["already_claimed", "no_checkpoint"]).toContain(loser.reason);
      }
    }

    // Simulate an in-flight atomic claim file (.claiming.<id>) and verify second consumer gets already_claimed
    const cpDir = path.join(tmpDir, TASK_CHECKPOINTS_DIRNAME);
    fs.mkdirSync(cpDir, { recursive: true });
    const inFlightClaim = path.join(cpDir, "task_inflight_1.json.claiming.99999.1.abc123");
    fs.writeFileSync(inFlightClaim, "{}", "utf8");

    const inflightRes = store.resume("task_inflight_1", "thr_1", "go", now + 10);
    expect(inflightRes).toEqual({ ok: false, reason: "already_claimed" });
  });
});

describe("Wave 5 Track B — ClaimLock & SharedResultCache", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTempDir("3pace-w5b-claim-");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("tryClaim acquires for A, blocks B, and reaps stale claim at now + ttl + 1", () => {
    const lock = new ClaimLock(tmpDir);
    const now = 1_700_000_000_000;

    const a = lock.tryClaim("k", "A", 1_000, now);
    expect(a.acquired).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, CLAIMS_DIRNAME))).toBe(true);

    const b1 = lock.tryClaim("k", "B", 1_000, now + 500);
    expect(b1.acquired).toBe(false);
    if (!b1.acquired) {
      expect(b1.heldBy.ownerId).toBe("A");
    }

    // Non-owner or wrong leaseToken cannot release or renew
    expect(lock.release("k", "B", a.acquired ? a.claim.leaseToken : "")).toBe(false);
    expect(lock.renew("k", "B", a.acquired ? a.claim.leaseToken : "", now + 600)).toBe(false);
    expect(lock.release("k", "A", "wrong-token")).toBe(false);
    expect(lock.renew("k", "A", "wrong-token", now + 600)).toBe(false);

    // At now + 1001, claim is stale and B acquires
    const b2 = lock.tryClaim("k", "B", 1_000, now + 1_001);
    expect(b2.acquired).toBe(true);
    if (b2.acquired) {
      expect(b2.claim.ownerId).toBe("B");
    }

    expect(lock.peek("k", now + 1_500)?.ownerId).toBe("B");
    expect(lock.release("k", "B", b2.acquired ? b2.claim.leaseToken : "")).toBe(true);
    expect(lock.peek("k", now + 1_500)).toBeNull();
  });

  it("P1-05: leaseToken protects replacement claim from stale owner renew/release", () => {
    const lock = new ClaimLock(tmpDir);
    const now = 1_700_000_000_000;

    const first = lock.tryClaim("lease-key", "worker-A", 1_000, now);
    expect(first.acquired).toBe(true);
    if (!first.acquired) throw new Error("expected acquire");
    const firstToken = first.claim.leaseToken;
    expect(firstToken.length).toBeGreaterThan(0);

    // Same owner re-acquires after expiry -> receives a distinct leaseToken
    const replacement = lock.tryClaim("lease-key", "worker-A", 1_000, now + 1_500);
    expect(replacement.acquired).toBe(true);
    if (!replacement.acquired) throw new Error("expected replacement acquire");
    expect(replacement.claim.leaseToken).not.toBe(firstToken);

    // Stale token from first acquisition MUST NOT renew or release the replacement claim
    expect(lock.renew("lease-key", "worker-A", firstToken, now + 1_600)).toBe(false);
    expect(lock.release("lease-key", "worker-A", firstToken)).toBe(false);
    expect(lock.peek("lease-key", now + 1_700)?.leaseToken).toBe(replacement.claim.leaseToken);

    // Matching replacement token succeeds for renew and release
    expect(lock.renew("lease-key", "worker-A", replacement.claim.leaseToken, now + 1_800)).toBe(true);
    expect(lock.peek("lease-key", now + 2_700)?.leaseToken).toBe(replacement.claim.leaseToken);
    expect(lock.release("lease-key", "worker-A", replacement.claim.leaseToken)).toBe(true);
    expect(lock.peek("lease-key", now + 2_700)).toBeNull();
  });

  it("Promise.all of 10 concurrent withClaim calls executes fn exactly once", async () => {
    const lock = new ClaimLock(tmpDir);
    let counter = 0;

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        lock.withClaim("shared-job", `worker-${idx}`, 5_000, async () => {
          counter += 1;
          await new Promise((r) => setTimeout(r, 25));
          return `done-${idx}`;
        }),
      ),
    );

    expect(counter).toBe(1);
    const ranResults = results.filter((r) => r.ran);
    const blockedResults = results.filter((r) => !r.ran);
    expect(ranResults).toHaveLength(1);
    expect(blockedResults).toHaveLength(9);
  });

  it("SharedResultCache handles volatile, stable write-through, short_ttl expiry, and missing artifact eviction", () => {
    const cache = new SharedResultCache(tmpDir, { shortTtlMs: 1_000 });
    const now = 1_700_000_000_000;

    // volatile returns null and writes nothing
    expect(cache.put("v-key", "volatile", "secret", ".txt", now)).toBeNull();
    expect(fs.existsSync(path.join(tmpDir, SHARED_RESULTS_DIRNAME))).toBe(false);

    // stable writes through to disk
    const ptr = cache.put("s-key", "stable", "x", ".txt", now);
    expect(ptr).not.toBeNull();
    expect(ptr!.sha256).toBe(sha256("x"));
    expect(fs.existsSync(ptr!.path)).toBe(true);
    expect(path.basename(ptr!.path)).toBe(`${cacheKeyToFilename("s-key")}.txt`);

    // Fresh instance reads from disk index
    const freshCache = new SharedResultCache(tmpDir, { shortTtlMs: 1_000 });
    const loaded = freshCache.get("s-key", now + 999_999);
    expect(loaded).not.toBeNull();
    expect(loaded!.sha256).toBe(ptr!.sha256);

    // short_ttl expires after ttl
    const shortPtr = cache.put("t-key", "short_ttl", "temp", ".txt", now);
    expect(shortPtr).not.toBeNull();
    expect(cache.get("t-key", now + 500)).not.toBeNull();
    expect(cache.get("t-key", now + 1_001)).toBeNull();

    // Deleting artifact file makes get return null
    fs.unlinkSync(ptr!.path);
    expect(freshCache.get("s-key", now + 10)).toBeNull();
  });

  it("SharedResultCache.getOrCompute dedupes concurrent computations", async () => {
    const cache = new SharedResultCache(tmpDir);
    let computeCount = 0;

    const compute = async () => {
      computeCount += 1;
      await new Promise((r) => setTimeout(r, 30));
      return "computed-payload";
    };

    const [r1, r2] = await Promise.all([
      cache.getOrCompute("job-key", "stable", "owner-A", compute, { ext: ".txt" }),
      cache.getOrCompute("job-key", "stable", "owner-B", compute, { ext: ".txt" }),
    ]);

    expect(computeCount).toBe(1);
    expect(r1.skippedDuplicate || r1.fromCache || r2.skippedDuplicate || r2.fromCache).toBe(true);

    // Subsequent call hits cache without computing
    const r3 = await cache.getOrCompute("job-key", "stable", "owner-C", compute, { ext: ".txt" });
    expect(computeCount).toBe(1);
    expect(r3.fromCache).toBe(true);
    expect(r3.pointer?.sha256).toBe(sha256("computed-payload"));
  });

  it("P0-02: SharedResultCache never reads or unlinks malicious paths or symlinks from tampered index.json", () => {
    const outsideDir = makeTempDir("3pace-w5b-victim-");
    try {
      const victimFile = path.join(outsideDir, "victim.txt");
      fs.writeFileSync(victimFile, "do-not-delete", "utf8");

      const resultsDir = path.join(tmpDir, SHARED_RESULTS_DIRNAME);
      fs.mkdirSync(resultsDir, { recursive: true });

      const symlinkName = `${cacheKeyToFilename("sym-key")}.txt`;
      const symlinkPath = path.join(resultsDir, symlinkName);
      fs.symlinkSync(victimFile, symlinkPath);

      const now = 1_700_000_000_000;
      const tamperedIndex = {
        version: 1,
        entries: {
          "abs-key": {
            key: "abs-key",
            tier: "short_ttl",
            path: victimFile,
            sha256: sha256("do-not-delete"),
            writtenAt: now,
            updatedAt: now,
            generation: 1,
            expiresAt: now - 1, // already expired to test eviction path too
          },
          "rel-escape-key": {
            key: "rel-escape-key",
            tier: "short_ttl",
            path: `../../${path.basename(outsideDir)}/victim.txt`,
            sha256: sha256("do-not-delete"),
            writtenAt: now,
            updatedAt: now,
            generation: 1,
            expiresAt: now - 1,
          },
          "sym-key": {
            key: "sym-key",
            tier: "short_ttl",
            path: symlinkPath,
            sha256: sha256("do-not-delete"),
            writtenAt: now,
            updatedAt: now,
            generation: 1,
            expiresAt: now - 1,
          },
        },
      };
      fs.writeFileSync(path.join(resultsDir, "index.json"), JSON.stringify(tamperedIndex, null, 2), "utf8");

      const cache = new SharedResultCache(tmpDir, { shortTtlMs: 1_000 });
      expect(cache.get("abs-key", now)).toBeNull();
      expect(cache.get("rel-escape-key", now)).toBeNull();
      expect(cache.get("sym-key", now)).toBeNull();

      cache.invalidate("abs-key");
      cache.invalidate("rel-escape-key");
      cache.invalidate("sym-key");

      // Outside victim file MUST remain untouched
      expect(fs.existsSync(victimFile)).toBe(true);
      expect(fs.readFileSync(victimFile, "utf8")).toBe("do-not-delete");
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("P1-06: generation-safe eviction prevents stale instance A from deleting instance B's refreshed artifact", () => {
    const cacheA = new SharedResultCache(tmpDir, { shortTtlMs: 1_000 });
    const cacheB = new SharedResultCache(tmpDir, { shortTtlMs: 1_000 });
    const t0 = 1_700_000_000_000;

    // Instance A writes generation 1 (expires at t0 + 1000)
    const p1 = cacheA.put("shared-k", "short_ttl", "v1", ".txt", t0);
    expect(p1).not.toBeNull();
    expect(p1!.generation).toBe(1);
    expect(p1!.updatedAt).toBe(t0);

    // Instance B refreshes the key at t0 + 1200 -> generation 2 (expires at t0 + 2200)
    const p2 = cacheB.put("shared-k", "short_ttl", "v2-fresh", ".txt", t0 + 1_200);
    expect(p2).not.toBeNull();
    expect(p2!.generation).toBe(2);
    expect(p2!.updatedAt).toBe(t0 + 1_200);

    // Instance A still has expired gen 1 in memory; calling get() at t0 + 1500
    // MUST revalidate against disk, NOT unlink gen 2's artifact, and return gen 2!
    const fromA = cacheA.get("shared-k", t0 + 1_500);
    expect(fromA).not.toBeNull();
    expect(fromA!.generation).toBe(2);
    expect(fromA!.sha256).toBe(sha256("v2-fresh"));
    expect(fs.existsSync(p2!.path)).toBe(true);
    expect(fs.readFileSync(p2!.path, "utf8")).toBe("v2-fresh");

    // Fresh instance C also sees gen 2 intact
    const cacheC = new SharedResultCache(tmpDir, { shortTtlMs: 1_000 });
    expect(cacheC.get("shared-k", t0 + 1_500)?.generation).toBe(2);
  });
});

describe("Wave 5 Track B — ResultCoalescer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function makeResult(overrides: Partial<BackgroundResult> = {}): BackgroundResult {
    return {
      id: overrides.id ?? "res_1",
      threadId: overrides.threadId ?? "thr_1",
      botId: overrides.botId ?? "bot_1",
      dedupeKey: overrides.dedupeKey ?? "task_1",
      urgency: overrides.urgency ?? "normal",
      urgentReason: overrides.urgentReason,
      summary: overrides.summary ?? "Task finished",
      createdAt: overrides.createdAt ?? 1_000,
    };
  }

  it("buffers normal results and flushes once at 60_000 ms with window_flush", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const coalescer = new ResultCoalescer({
      isUserActivelyWatching: () => false,
      emit,
    });

    expect(COALESCE_WINDOW_MS).toBe(60_000);
    expect(coalescer.submit(makeResult({ id: "r1", dedupeKey: "k1", createdAt: 200 }))).toBe("buffered");
    expect(emit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(59_999);
    expect(emit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      "thr_1",
      [expect.objectContaining({ id: "r1" })],
      { reason: "window_flush" },
    );

    coalescer.dispose();
  });

  it("emits failed, stuck, and approval_required urgent results immediately even while buffered results exist", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const coalescer = new ResultCoalescer({
      isUserActivelyWatching: () => false,
      emit,
    });

    coalescer.submit(makeResult({ id: "norm_1", dedupeKey: "k_norm" }));
    expect(emit).not.toHaveBeenCalled();

    for (const urgentReason of ["failed", "stuck", "approval_required"] as const) {
      const status = coalescer.submit(
        makeResult({
          id: `urg_${urgentReason}`,
          dedupeKey: `k_${urgentReason}`,
          urgency: "urgent",
          urgentReason,
        }),
      );
      expect(status).toBe("emitted_now");
    }

    expect(emit).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 3; i += 1) {
      expect(emit.mock.calls[i]?.[2]).toEqual({ reason: "urgent" });
    }
    expect(coalescer.pending("thr_1")).toHaveLength(1);

    coalescer.dispose();
  });

  it("emits normal result immediately with reason watching when user is actively watching", () => {
    const emit = vi.fn();
    const coalescer = new ResultCoalescer({
      isUserActivelyWatching: () => true,
      emit,
    });

    const status = coalescer.submit(makeResult({ id: "r_watch" }));
    expect(status).toBe("emitted_now");
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      "thr_1",
      [expect.objectContaining({ id: "r_watch" })],
      { reason: "watching" },
    );

    coalescer.dispose();
  });

  it("applies latest-wins dedupe on same dedupeKey and calls onDrop(first, superseded)", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const onDrop = vi.fn();
    const coalescer = new ResultCoalescer({
      isUserActivelyWatching: () => false,
      emit,
      onDrop,
    });

    const first = makeResult({ id: "r1", dedupeKey: "same", summary: "v1", createdAt: 100 });
    const second = makeResult({ id: "r2", dedupeKey: "same", summary: "v2", createdAt: 200 });

    expect(coalescer.submit(first)).toBe("buffered");
    expect(coalescer.submit(second)).toBe("buffered");
    expect(onDrop).toHaveBeenCalledWith(first, "superseded");

    vi.advanceTimersByTime(COALESCE_WINDOW_MS);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("thr_1", [second], { reason: "window_flush" });

    coalescer.dispose();
  });

  it("drops obsolete results at submit time and excludes results that become obsolete before flush", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const onDrop = vi.fn();
    const obsoleteIds = new Set<string>(["obs_submit"]);

    const coalescer = new ResultCoalescer({
      isUserActivelyWatching: () => false,
      isObsolete: (r) => obsoleteIds.has(r.id),
      emit,
      onDrop,
    });

    const rObsSubmit = makeResult({ id: "obs_submit", dedupeKey: "k1" });
    expect(coalescer.submit(rObsSubmit)).toBe("dropped_obsolete");
    expect(onDrop).toHaveBeenCalledWith(rObsSubmit, "obsolete");

    const rObsFlush = makeResult({ id: "obs_flush", dedupeKey: "k2", createdAt: 100 });
    const rKeep = makeResult({ id: "keep_me", dedupeKey: "k3", createdAt: 200 });
    expect(coalescer.submit(rObsFlush)).toBe("buffered");
    expect(coalescer.submit(rKeep)).toBe("buffered");

    // Mark rObsFlush obsolete before window flushes
    obsoleteIds.add("obs_flush");

    vi.advanceTimersByTime(COALESCE_WINDOW_MS);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("thr_1", [rKeep], { reason: "window_flush" });
    expect(onDrop).toHaveBeenCalledWith(rObsFlush, "obsolete");

    coalescer.dispose();
  });

  it("classifyResultUrgency classifies failed, stuck, approval_required, and normal correctly", () => {
    expect(classifyResultUrgency({ phase: "failed" })).toEqual({
      urgency: "urgent",
      urgentReason: "failed",
    });
    expect(classifyResultUrgency({ phase: "error" })).toEqual({
      urgency: "urgent",
      urgentReason: "failed",
    });
    expect(classifyResultUrgency({ stuckMs: 300_000 })).toEqual({
      urgency: "urgent",
      urgentReason: "stuck",
    });
    expect(classifyResultUrgency({ stuckMs: 299_999 })).toEqual({
      urgency: "normal",
    });
    expect(classifyResultUrgency({ needsApproval: true })).toEqual({
      urgency: "urgent",
      urgentReason: "approval_required",
    });
    expect(classifyResultUrgency({ phase: "completed" })).toEqual({
      urgency: "normal",
    });
  });

  it("dispose clears all timers and internal maps safely so advancing time emits nothing", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const coalescer = new ResultCoalescer({
      isUserActivelyWatching: () => false,
      emit,
    });

    coalescer.submit(makeResult({ id: "r1", threadId: "thr_1" }));
    coalescer.submit(makeResult({ id: "r2", threadId: "thr_2" }));
    expect(coalescer.pending("thr_1")).toHaveLength(1);
    expect(coalescer.pending("thr_2")).toHaveLength(1);

    coalescer.dispose();
    // Idempotent second dispose call
    coalescer.dispose();

    expect(coalescer.pending("thr_1")).toEqual([]);
    expect(coalescer.pending("thr_2")).toEqual([]);

    vi.advanceTimersByTime(COALESCE_WINDOW_MS * 2);
    expect(emit).not.toHaveBeenCalled();
  });
});
