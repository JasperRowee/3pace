import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const CLAIMS_DIRNAME = "claims";
export const SHARED_RESULTS_DIRNAME = "shared-results";

const DEFAULT_SHORT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MEMORY_MAX = 256;
const DEFAULT_COMPUTE_CLAIM_TTL_MS = 60_000;
const INDEX_FILENAME = "index.json";

export interface Claim {
  claimId: string;
  ownerId: string;
  leaseToken: string;
  claimedAt: number;
  ttlMs: number;
}

export type ClaimResult =
  | { acquired: true; claim: Claim }
  | { acquired: false; heldBy: Claim };

export type CacheTier = "stable" | "short_ttl" | "volatile";

export interface CachedResultPointer {
  key: string;
  tier: Exclude<CacheTier, "volatile">;
  path: string;
  sha256: string;
  writtenAt: number;
  updatedAt: number;
  generation: number;
  expiresAt: number | null;
}

export interface SharedResultCacheOptions {
  shortTtlMs?: number;
  memoryMax?: number;
}

export function cacheKeyToFilename(key: string): string {
  return crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32);
}

function writeFileAtomic(filePath: string, data: string | Buffer): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    if (typeof data === "string") {
      fs.writeFileSync(tmpPath, data, "utf8");
    } else {
      fs.writeFileSync(tmpPath, data);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function readClaimFile(filePath: string): Claim | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Claim;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.claimId === "string" &&
      typeof parsed.ownerId === "string" &&
      typeof parsed.leaseToken === "string" &&
      parsed.leaseToken.length > 0 &&
      typeof parsed.claimedAt === "number" &&
      typeof parsed.ttlMs === "number"
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function isErrno(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && (err as NodeJS.ErrnoException).code === code;
}

const TRANSITION_LOCK_STALE_MS = 5_000;
const TRANSITION_LOCK_TIMEOUT_MS = 2_000;

export class ClaimLock {
  private readonly claimsDir: string;

  constructor(dataDir: string) {
    this.claimsDir = path.join(path.resolve(dataDir), CLAIMS_DIRNAME);
  }

  private claimPath(claimId: string): string {
    return path.join(this.claimsDir, `${cacheKeyToFilename(claimId)}.claim.json`);
  }

  /**
   * Publish claim file atomically: write complete payload to a temp file in the
   * same directory, then linkSync into place so no second process ever observes
   * a 0-byte or partially written claim file.
   */
  private tryCreateExclusive(filePath: string, claim: Claim): boolean {
    fs.mkdirSync(this.claimsDir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(claim), { encoding: "utf8", flag: "wx" });
      fs.linkSync(tmpPath, filePath);
      return true;
    } catch (err) {
      if (isErrno(err, "EEXIST")) {
        return false;
      }
      throw err;
    } finally {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }

  /**
   * Serializes per-key state transitions (stale reap, renew, release) across
   * concurrent callers/processes so a stale reaper can never delete a
   * replacement claim.
   */
  private withTransitionLock<T>(filePath: string, fn: () => T): T {
    fs.mkdirSync(this.claimsDir, { recursive: true });
    const lockPath = `${filePath}.lock`;
    const deadline = Date.now() + TRANSITION_LOCK_TIMEOUT_MS;

    while (true) {
      let fd: number | null = null;
      try {
        fd = fs.openSync(lockPath, "wx");
        fs.writeFileSync(fd, `${process.pid}:${Date.now()}`, "utf8");
        fs.closeSync(fd);
        fd = null;
        break;
      } catch (err) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
        }
        if (!isErrno(err, "EEXIST")) {
          throw err;
        }
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > TRANSITION_LOCK_STALE_MS) {
            try {
              fs.unlinkSync(lockPath);
            } catch {
              // another process may have unlinked it
            }
            continue;
          }
        } catch {
          // lock disappeared; retry immediately
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out acquiring claim transition lock for ${path.basename(filePath)}`);
        }
      }
    }

    try {
      return fn();
    } finally {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore cleanup error
      }
    }
  }

  /**
   * Atomic: temp-file + linkSync publication. A stale claim (claimedAt + ttlMs <= now)
   * is reaped under a per-key transition lock after revalidating staleness.
   */
  tryClaim(
    claimId: string,
    ownerId: string,
    ttlMs: number,
    now: number = Date.now(),
  ): ClaimResult {
    const filePath = this.claimPath(claimId);
    const claim: Claim = {
      claimId,
      ownerId,
      leaseToken: crypto.randomUUID(),
      claimedAt: now,
      ttlMs,
    };

    if (this.tryCreateExclusive(filePath, claim)) {
      return { acquired: true, claim };
    }

    const existingFast = readClaimFile(filePath);
    if (existingFast && existingFast.claimedAt + existingFast.ttlMs > now) {
      return { acquired: false, heldBy: existingFast };
    }

    return this.withTransitionLock(filePath, () => {
      if (this.tryCreateExclusive(filePath, claim)) {
        return { acquired: true, claim };
      }

      const existing = readClaimFile(filePath);
      if (existing && existing.claimedAt + existing.ttlMs > now) {
        return { acquired: false, heldBy: existing };
      }

      // Stale or corrupt claim verified under transition lock: atomically replace.
      writeFileAtomic(filePath, JSON.stringify(claim));
      return { acquired: true, claim };
    });
  }

  /** Only the owner holding the matching leaseToken can renew. */
  renew(
    claimId: string,
    ownerId: string,
    leaseToken: string,
    now: number = Date.now(),
  ): boolean {
    if (!leaseToken || typeof leaseToken !== "string") {
      return false;
    }
    const filePath = this.claimPath(claimId);
    return this.withTransitionLock(filePath, () => {
      const existing = readClaimFile(filePath);
      if (!existing || existing.ownerId !== ownerId || existing.leaseToken !== leaseToken) {
        return false;
      }
      const updated: Claim = { ...existing, claimedAt: now };
      writeFileAtomic(filePath, JSON.stringify(updated));
      return true;
    });
  }

  /** Only the owner holding the matching leaseToken can release. */
  release(claimId: string, ownerId: string, leaseToken: string): boolean {
    if (!leaseToken || typeof leaseToken !== "string") {
      return false;
    }
    const filePath = this.claimPath(claimId);
    return this.withTransitionLock(filePath, () => {
      const existing = readClaimFile(filePath);
      if (!existing || existing.ownerId !== ownerId || existing.leaseToken !== leaseToken) {
        return false;
      }
      try {
        fs.unlinkSync(filePath);
        return true;
      } catch (err) {
        if (isErrno(err, "ENOENT")) return false;
        throw err;
      }
    });
  }

  /** Returns null if absent or stale. */
  peek(claimId: string, now: number = Date.now()): Claim | null {
    const filePath = this.claimPath(claimId);
    const existing = readClaimFile(filePath);
    if (!existing) return null;
    if (existing.claimedAt + existing.ttlMs <= now) return null;
    return existing;
  }

  /** Acquire -> fn -> release in finally. Returns { ran: false, heldBy } without running fn if held. */
  async withClaim<T>(
    claimId: string,
    ownerId: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<{ ran: true; value: T } | { ran: false; heldBy: Claim }> {
    const res = this.tryClaim(claimId, ownerId, ttlMs);
    if (!res.acquired) {
      return { ran: false, heldBy: res.heldBy };
    }
    try {
      const value = await fn();
      return { ran: true, value };
    } finally {
      this.release(claimId, ownerId, res.claim.leaseToken);
    }
  }
}

interface DiskCacheIndex {
  version: 1;
  entries: Record<string, CachedResultPointer>;
}

function normalizeExt(ext?: string): string {
  if (!ext) return ".bin";
  const cleaned = ext.startsWith(".") ? ext : `.${ext}`;
  if (!/^\.[A-Za-z0-9_-]{1,16}$/.test(cleaned)) {
    return ".bin";
  }
  return cleaned;
}

type SafePathResult =
  | { ok: true; resolvedPath: string }
  | { ok: false; reason: "missing" | "invalid" };

/**
 * Strictly validates that candidatePath resolves to a regular (non-symlink) file
 * inside resultsDir (both lexically via path.resolve and canonically via fs.realpathSync).
 * Rejects `..` segments, null bytes, index.json, symlinks, and escapes outside resultsDir.
 */
function resolveSafeArtifactPath(
  resultsDir: string,
  candidatePath: string,
  expectedKey?: string,
): SafePathResult {
  if (typeof candidatePath !== "string" || candidatePath.length === 0 || candidatePath.includes("\0")) {
    return { ok: false, reason: "invalid" };
  }
  if (candidatePath.split(/[\\/]/).includes("..")) {
    return { ok: false, reason: "invalid" };
  }

  const resolvedRoot = path.resolve(resultsDir);
  const resolvedCandidate = path.resolve(resolvedRoot, candidatePath);
  const lexicalRel = path.relative(resolvedRoot, resolvedCandidate);
  if (
    !lexicalRel ||
    lexicalRel.startsWith("..") ||
    path.isAbsolute(lexicalRel) ||
    lexicalRel === INDEX_FILENAME ||
    lexicalRel.includes(path.sep)
  ) {
    return { ok: false, reason: "invalid" };
  }

  if (expectedKey !== undefined) {
    const expectedPrefix = `${cacheKeyToFilename(expectedKey)}.`;
    if (!path.basename(resolvedCandidate).startsWith(expectedPrefix)) {
      return { ok: false, reason: "invalid" };
    }
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch (err) {
    if (isErrno(err, "ENOENT")) {
      return { ok: false, reason: "missing" };
    }
    return { ok: false, reason: "invalid" };
  }

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(resolvedCandidate);
  } catch (err) {
    if (isErrno(err, "ENOENT")) {
      return { ok: false, reason: "missing" };
    }
    return { ok: false, reason: "invalid" };
  }

  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    return { ok: false, reason: "invalid" };
  }

  let realCandidate: string;
  try {
    realCandidate = fs.realpathSync(resolvedCandidate);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  const realRel = path.relative(realRoot, realCandidate);
  if (
    !realRel ||
    realRel.startsWith("..") ||
    path.isAbsolute(realRel) ||
    realRel === INDEX_FILENAME ||
    realRel.includes(path.sep)
  ) {
    return { ok: false, reason: "invalid" };
  }

  return { ok: true, resolvedPath: realCandidate };
}

function normalizePointer(raw: CachedResultPointer): CachedResultPointer {
  const writtenAt = typeof raw.writtenAt === "number" ? raw.writtenAt : 0;
  const updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : writtenAt;
  const generation = typeof raw.generation === "number" && Number.isFinite(raw.generation) ? raw.generation : 0;
  return {
    ...raw,
    writtenAt,
    updatedAt,
    generation,
  };
}

function sameGeneration(a: CachedResultPointer, b: CachedResultPointer): boolean {
  return a.generation === b.generation && a.updatedAt === b.updatedAt;
}

export class SharedResultCache {
  private readonly resultsDir: string;
  private readonly indexPath: string;
  private readonly shortTtlMs: number;
  private readonly memoryMax: number;
  private readonly memory = new Map<string, CachedResultPointer>();
  private readonly claimLock: ClaimLock;

  constructor(dataDir: string, opts?: SharedResultCacheOptions) {
    const resolvedDir = path.resolve(dataDir);
    this.resultsDir = path.join(resolvedDir, SHARED_RESULTS_DIRNAME);
    this.indexPath = path.join(this.resultsDir, INDEX_FILENAME);
    this.shortTtlMs = opts?.shortTtlMs ?? DEFAULT_SHORT_TTL_MS;
    this.memoryMax = Math.max(1, opts?.memoryMax ?? DEFAULT_MEMORY_MAX);
    this.claimLock = new ClaimLock(resolvedDir);
  }

  private readDiskIndex(): DiskCacheIndex {
    if (!fs.existsSync(this.indexPath)) {
      return { version: 1, entries: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexPath, "utf8")) as DiskCacheIndex;
      if (parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object") {
        const entries: Record<string, CachedResultPointer> = {};
        for (const [k, v] of Object.entries(parsed.entries)) {
          if (v && typeof v === "object") {
            entries[k] = normalizePointer(v);
          }
        }
        return { version: 1, entries };
      }
      return { version: 1, entries: {} };
    } catch {
      return { version: 1, entries: {} };
    }
  }

  private writeDiskIndex(index: DiskCacheIndex): void {
    writeFileAtomic(this.indexPath, JSON.stringify(index, null, 2));
  }

  private setMemoryLru(key: string, pointer: CachedResultPointer): void {
    if (this.memory.has(key)) {
      this.memory.delete(key);
    }
    this.memory.set(key, pointer);
    while (this.memory.size > this.memoryMax) {
      const oldestKey = this.memory.keys().next().value;
      if (oldestKey === undefined) break;
      this.memory.delete(oldestKey);
    }
  }

  private evictEntry(
    key: string,
    unlinkArtifact: boolean,
    expectedPointer?: CachedResultPointer,
  ): void {
    const memPtr = this.memory.get(key);
    if (!expectedPointer || (memPtr && sameGeneration(memPtr, expectedPointer))) {
      this.memory.delete(key);
    }

    if (!fs.existsSync(this.indexPath)) {
      if (unlinkArtifact && !expectedPointer && memPtr) {
        const safe = resolveSafeArtifactPath(this.resultsDir, memPtr.path, key);
        if (safe.ok) {
          try {
            fs.unlinkSync(safe.resolvedPath);
          } catch {
            // ignore unlink error
          }
        }
      }
      return;
    }

    const index = this.readDiskIndex();
    const diskPtr = index.entries[key];

    if (expectedPointer) {
      // Revalidate on-disk generation/updatedAt before deleting artifact or index entry.
      if (!diskPtr || !sameGeneration(diskPtr, expectedPointer)) {
        return;
      }
    }

    const targetPath = diskPtr?.path ?? (!expectedPointer ? memPtr?.path : undefined);
    if (unlinkArtifact && targetPath) {
      const safe = resolveSafeArtifactPath(this.resultsDir, targetPath, key);
      if (safe.ok) {
        try {
          fs.unlinkSync(safe.resolvedPath);
        } catch {
          // ignore unlink error
        }
      }
    }

    if (key in index.entries) {
      delete index.entries[key];
      this.writeDiskIndex(index);
    }
  }

  /**
   * Write-through: artifact file in shared-results/, index.json, and memory LRU.
   * volatile returns null and writes nothing.
   */
  put(
    key: string,
    tier: CacheTier,
    content: string | Buffer,
    ext?: string,
    now: number = Date.now(),
  ): CachedResultPointer | null {
    if (tier === "volatile") {
      return null;
    }

    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const artifactPath = path.join(this.resultsDir, `${cacheKeyToFilename(key)}${normalizeExt(ext)}`);

    writeFileAtomic(artifactPath, buf);

    const index = this.readDiskIndex();
    const prevDisk = index.entries[key];
    const prevMem = this.memory.get(key);
    const prevGen = Math.max(prevDisk?.generation ?? 0, prevMem?.generation ?? 0);

    const pointer: CachedResultPointer = {
      key,
      tier,
      path: artifactPath,
      sha256,
      writtenAt: now,
      updatedAt: now,
      generation: prevGen + 1,
      expiresAt: tier === "short_ttl" ? now + this.shortTtlMs : null,
    };

    this.setMemoryLru(key, pointer);
    index.entries[key] = pointer;
    this.writeDiskIndex(index);

    return pointer;
  }

  /**
   * Memory, then disk index. Expired short_ttl entries and entries whose artifact file
   * is gone are evicted (after generation revalidation) and return null.
   * Untrusted paths outside shared-results/ or via symlinks are rejected without read/unlink.
   */
  get(key: string, now: number = Date.now()): CachedResultPointer | null {
    let pointer = this.memory.get(key) ?? null;

    if (pointer && pointer.expiresAt !== null && pointer.expiresAt <= now) {
      // Revalidate against disk in case another instance refreshed this key.
      const diskPtr = this.readDiskIndex().entries[key] ?? null;
      if (diskPtr && !sameGeneration(diskPtr, pointer)) {
        pointer = diskPtr;
      } else {
        this.evictEntry(key, true, pointer);
        return null;
      }
    }

    if (!pointer) {
      const index = this.readDiskIndex();
      pointer = index.entries[key] ?? null;
    }
    if (!pointer) return null;

    const safe = resolveSafeArtifactPath(this.resultsDir, pointer.path, key);
    if (!safe.ok) {
      if (safe.reason === "invalid") {
        this.memory.delete(key);
        return null;
      }
      // File is missing on disk.
      this.evictEntry(key, false, pointer);
      return null;
    }

    if (pointer.expiresAt !== null && pointer.expiresAt <= now) {
      this.evictEntry(key, true, pointer);
      return null;
    }

    this.setMemoryLru(key, pointer);
    return pointer;
  }

  /**
   * Dedupes background work: check cache, claim, double-check cache, compute, put, release.
   */
  async getOrCompute(
    key: string,
    tier: CacheTier,
    ownerId: string,
    compute: () => Promise<string | Buffer>,
    opts?: { ttlMs?: number; ext?: string },
  ): Promise<{
    pointer: CachedResultPointer | null;
    fromCache: boolean;
    skippedDuplicate: boolean;
  }> {
    const existing = this.get(key);
    if (existing) {
      return { pointer: existing, fromCache: true, skippedDuplicate: false };
    }

    const claimId = `shared-cache:${cacheKeyToFilename(key)}`;
    const claimTtlMs = opts?.ttlMs ?? DEFAULT_COMPUTE_CLAIM_TTL_MS;
    const claimRes = this.claimLock.tryClaim(claimId, ownerId, claimTtlMs);
    if (!claimRes.acquired) {
      return { pointer: this.get(key), fromCache: false, skippedDuplicate: true };
    }

    try {
      const afterClaim = this.get(key);
      if (afterClaim) {
        return { pointer: afterClaim, fromCache: true, skippedDuplicate: false };
      }
      const content = await compute();
      const pointer = this.put(key, tier, content, opts?.ext);
      return { pointer, fromCache: false, skippedDuplicate: false };
    } finally {
      this.claimLock.release(claimId, ownerId, claimRes.claim.leaseToken);
    }
  }

  invalidate(key: string): void {
    this.evictEntry(key, true);
  }
}
