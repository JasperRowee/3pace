import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { IrohP2pEngine } from "../p2p/iroh.ts";

/**
 * Root cause of the intermittent v042 failure: a test that does not set THREE_PACE_TEST_MODE (whether it is
 * set depended on which files ran earlier in the same worker) let the server bind a REAL Iroh endpoint, which
 * asynchronously overwrote `me.irohNodeId` mid-test. Under vitest the engine must never touch the network.
 */
const dirs: string[] = [];
const saved = process.env.THREE_PACE_TEST_MODE;
afterEach(() => {
  if (saved === undefined) delete process.env.THREE_PACE_TEST_MODE;
  else process.env.THREE_PACE_TEST_MODE = saved;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("Iroh engine under vitest", () => {
  it("does not bind a real endpoint or rewrite the local node id, even without THREE_PACE_TEST_MODE", async () => {
    delete process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-iroh-isolation-"));
    dirs.push(dir);
    const store = new ThreePaceStore(dir);
    store.mutate("seed", (snap) => {
      snap.me.irohNodeId = "iroh://fixed-test-node";
    });
    const engine = new IrohP2pEngine(store);
    try {
      await engine.start();
      expect(store.getSnapshot().me.irohNodeId).toBe("iroh://fixed-test-node");
      expect(store.getSnapshot().me.p2pOnline).not.toBe(true);
      expect(fs.existsSync(path.join(dir, "p2p-secret.key"))).toBe(false);
    } finally {
      await engine.close();
      store.close();
    }
  });
});
