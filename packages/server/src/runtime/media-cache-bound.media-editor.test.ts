import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mediaCacheDir, readCachedPeaks, setPeaksCacheRaceHookForTests, writeCachedPeaks } from "./media-director.ts";

/**
 * Track 8 · 6.2 Astra REJECT round 3 · #3: validating the waveform cache root is not enough when the file operations
 * then go through its PATH again. Every read, temp write and atomic rename is bound to the validated directory
 * OBJECT: a cache root swapped for a link (or moved away) after validation can neither feed a planted entry nor
 * receive a write outside the real data dir.
 */
let root: string;
let dataDir: string;
let outside: string;
let input: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-bound-")));
  dataDir = path.join(root, "data");
  outside = path.join(root, "outside");
  fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
  fs.mkdirSync(outside);
  input = path.join(dataDir, "attachments", "att_a-a.wav");
  fs.writeFileSync(input, "x");
});
afterEach(() => {
  setPeaksCacheRaceHookForTests(null);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function cacheName(pps: number): string {
  const real = fs.realpathSync(input);
  const st = fs.statSync(real);
  return `${crypto.createHash("sha256").update(`${real}\0${st.size}\0${st.mtimeMs}\0${pps}`).digest("hex").slice(0, 32)}.peaks.json`;
}
const GENUINE = { peaksPerSecond: 100, values: [0.1, 0.2] };
const FORGED = { peaksPerSecond: 100, values: [0.999, 0.999, 0.999] };

/** swap the validated cache dir for a link to `outside` (the original dir object moves to cache.moved) */
const swapToOutside = () => {
  const cache = path.join(dataDir, "media-cache");
  fs.renameSync(cache, path.join(dataDir, "media-cache.moved"));
  fs.symlinkSync(outside, cache);
};

describe("R3 #3 · waveform cache bound to the validated directory object", () => {
  for (const stage of ["validated", "bound"] as const) {
    it(`read: root swapped for a link after ${stage} → the planted outside entry is never returned`, () => {
      const cache = mediaCacheDir(dataDir, { create: true })!;
      fs.writeFileSync(path.join(cache, cacheName(100)), JSON.stringify(GENUINE));
      fs.writeFileSync(path.join(outside, cacheName(100)), JSON.stringify(FORGED));
      setPeaksCacheRaceHookForTests((s) => {
        if (s === stage) swapToOutside();
      });
      const hit = readCachedPeaks(input, dataDir, 100);
      expect(hit?.values).not.toEqual(FORGED.values);
      // bound after the swap window → the read still came from the validated (moved) dir object
      if (stage === "bound") expect(hit?.values).toEqual(GENUINE.values);
    });

    it(`write: root swapped for a link after ${stage} → nothing is created or replaced outside`, () => {
      mediaCacheDir(dataDir, { create: true });
      fs.writeFileSync(path.join(outside, cacheName(100)), "ORIGINAL");
      setPeaksCacheRaceHookForTests((s) => {
        if (s === stage) swapToOutside();
      });
      writeCachedPeaks(input, dataDir, 100, GENUINE);
      expect(fs.readdirSync(outside).sort()).toEqual([cacheName(100)]);
      expect(fs.readFileSync(path.join(outside, cacheName(100)), "utf8")).toBe("ORIGINAL");
      // published (atomically, no temp left) into the validated dir object, or not at all
      const moved = path.join(dataDir, "media-cache.moved");
      const left = fs.readdirSync(moved);
      expect(left.filter((n) => n.endsWith(".tmp"))).toEqual([]);
      if (stage === "bound") expect(JSON.parse(fs.readFileSync(path.join(moved, cacheName(100)), "utf8"))).toEqual(GENUINE);
    });
  }

  it("write: a planted symlink entry is replaced, its target untouched; the cwd is restored", () => {
    const cache = mediaCacheDir(dataDir, { create: true })!;
    const victim = path.join(outside, "victim.json");
    fs.writeFileSync(victim, "ORIGINAL");
    fs.symlinkSync(victim, path.join(cache, cacheName(100)));
    const cwd = process.cwd();
    writeCachedPeaks(input, dataDir, 100, GENUINE);
    expect(process.cwd()).toBe(cwd);
    expect(fs.readFileSync(victim, "utf8")).toBe("ORIGINAL");
    expect(fs.lstatSync(path.join(cache, cacheName(100))).isSymbolicLink()).toBe(false);
    expect(readCachedPeaks(input, dataDir, 100)?.values).toEqual(GENUINE.values);
  });

  it("a symlinked data-cache root never becomes a cache (read or write)", () => {
    fs.symlinkSync(outside, path.join(dataDir, "media-cache"));
    writeCachedPeaks(input, dataDir, 100, GENUINE);
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.writeFileSync(path.join(outside, cacheName(100)), JSON.stringify(FORGED));
    expect(readCachedPeaks(input, dataDir, 100)).toBeNull();
  });
});
