import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVICE_NAME = "3pace-cloud-sync";
const SERVICE_VERSION = "0.3.0";
const VALID_SCOPES = new Set(["owner", "friend", "group", "project"]);
const NAMESPACE_RE = /^(owner|friend|group|project):[A-Za-z0-9._-]{1,128}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function constantTimeEquals(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function atomicWriteFileSync(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, filePath);
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function sendJson(res, statusCode, payload, extraHeaders = undefined, onFinish = undefined) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Namespace",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    ...(extraHeaders ?? {}),
  });
  if (typeof onFinish === "function") {
    res.end(body, onFinish);
  } else {
    res.end(body);
  }
}

function sendPayloadTooLarge(req, res, maxBytes) {
  sendJson(
    res,
    413,
    { ok: false, error: "blob_too_large", maxBytes },
    { Connection: "close" },
    () => {
      try {
        req.destroy();
      } catch {
        // ignore socket destroy error
      }
    },
  );
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes) {
    super(`Payload exceeds limit of ${maxBytes} bytes`);
    this.code = "PAYLOAD_TOO_LARGE";
    this.maxBytes = maxBytes;
  }
}

async function readRequestBuffer(req, maxBytes) {
  const contentLengthHeader = req.headers["content-length"];
  if (contentLengthHeader !== undefined) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      // Stop reading immediately without draining an unbounded payload
      req.pause();
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  return await new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };

    const onData = (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        cleanup();
        req.pause();
        reject(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, total));
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

async function readJsonBody(req, maxBytes) {
  const buf = await readRequestBuffer(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    const parsed = JSON.parse(buf.toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return null;
  }
}

function encodeNamespaceFilename(namespace) {
  return `${encodeURIComponent(namespace)}.json`;
}

/**
 * Create a standalone, zero-dependency 3pace Cloud Sync server instance.
 *
 * @param {object} [options]
 * @param {string} [options.dataDir]
 * @param {string} [options.adminSecret]
 * @param {number} [options.maxBlobBytes]
 * @param {number} [options.maxTotalStorageBytes]
 * @param {number} [options.rateLimitPerMinute]
 * @param {number} [options.blobTtlDays]
 * @param {number} [options.sweepIntervalMs]
 * @param {string} [options.host]
 * @param {number} [options.port]
 */
export function createCloudSyncServer(options = {}) {
  const startedAt = Date.now();
  const dataDir = path.resolve(options.dataDir ?? process.env.DATA_DIR ?? path.resolve(process.cwd(), "data"));
  const envelopesDir = path.join(dataDir, "envelopes");
  const blobsDir = path.join(dataDir, "blobs");
  const tokensFile = path.join(dataDir, "tokens.json");
  const blobsMetaFile = path.join(dataDir, "blobs-meta.json");

  const maxBlobBytes = parsePositiveInt(options.maxBlobBytes ?? process.env.MAX_BLOB_BYTES, 20 * 1024 * 1024);
  const maxTotalStorageBytes = parsePositiveInt(
    options.maxTotalStorageBytes ?? process.env.MAX_TOTAL_STORAGE_BYTES,
    2 * 1024 * 1024 * 1024,
  );
  const rateLimitPerMinute = parsePositiveInt(options.rateLimitPerMinute ?? process.env.RATE_LIMIT_PER_MINUTE, 120);
  const blobTtlDays = parsePositiveInt(options.blobTtlDays ?? process.env.BLOB_TTL_DAYS, 30);
  const sweepIntervalMs = parsePositiveInt(options.sweepIntervalMs, 60 * 60 * 1000);
  const defaultHost = options.host ?? process.env.HOST ?? "0.0.0.0";
  const defaultPort = options.port !== undefined ? Number(options.port) : parsePositiveInt(process.env.PORT, 8080);

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(envelopesDir, { recursive: true });
  fs.mkdirSync(blobsDir, { recursive: true });

  let adminSecret = String(options.adminSecret ?? process.env.CLOUD_ADMIN_SECRET ?? "").trim();
  let generatedSecret = false;
  if (!adminSecret) {
    const persistedSecretPath = path.join(dataDir, "admin-secret.txt");
    if (fs.existsSync(persistedSecretPath)) {
      adminSecret = fs.readFileSync(persistedSecretPath, "utf8").trim();
    } else {
      adminSecret = `tpadmin_${crypto.randomBytes(24).toString("base64url")}`;
      atomicWriteFileSync(persistedSecretPath, `${adminSecret}\n`);
      generatedSecret = true;
    }
  }

  // Load persisted token registry
  const rawTokens = safeReadJson(tokensFile, { tokens: [] });
  /** @type {Array<{ tokenId: string; tokenHash: string; scope: string; scopeId: string; label?: string; createdAt: number; revoked: boolean; revokedAt?: number }>} */
  const tokenRecords = Array.isArray(rawTokens?.tokens) ? rawTokens.tokens : [];
  const tokenByHash = new Map();
  const tokenById = new Map();
  for (const rec of tokenRecords) {
    if (rec && typeof rec.tokenHash === "string" && typeof rec.tokenId === "string") {
      tokenByHash.set(rec.tokenHash, rec);
      tokenById.set(rec.tokenId, rec);
    }
  }

  function persistTokens() {
    atomicWriteFileSync(tokensFile, JSON.stringify({ tokens: tokenRecords }, null, 2));
  }

  // Load persisted blob metadata
  const rawBlobsMeta = safeReadJson(blobsMetaFile, { blobs: {} });
  /** @type {Record<string, { sizeBytes: number; namespaces: string[]; createdAt: number; updatedAt: number }>} */
  const blobsMeta = rawBlobsMeta && typeof rawBlobsMeta.blobs === "object" && rawBlobsMeta.blobs ? rawBlobsMeta.blobs : {};

  function persistBlobsMeta() {
    atomicWriteFileSync(blobsMetaFile, JSON.stringify({ blobs: blobsMeta }, null, 2));
  }

  // Sliding window rate limiter (60s window)
  /** @type {Map<string, number[]>} */
  const rateBuckets = new Map();

  function checkRateLimit(bucketKey) {
    const now = Date.now();
    const cutoff = now - 60_000;
    let stamps = rateBuckets.get(bucketKey);
    if (!stamps) {
      stamps = [];
      rateBuckets.set(bucketKey, stamps);
    }
    while (stamps.length > 0 && stamps[0] <= cutoff) {
      stamps.shift();
    }
    if (stamps.length >= rateLimitPerMinute) {
      return false;
    }
    stamps.push(now);
    return true;
  }

  function getEnvelopeFilePath(namespace) {
    return path.join(envelopesDir, encodeNamespaceFilename(namespace));
  }

  function loadNamespaceEnvelopes(namespace) {
    const filePath = getEnvelopeFilePath(namespace);
    const data = safeReadJson(filePath, null);
    if (!data || typeof data !== "object") {
      return { namespace, latestSeq: 0, envelopes: [] };
    }
    return {
      namespace: typeof data.namespace === "string" ? data.namespace : namespace,
      latestSeq: typeof data.latestSeq === "number" ? data.latestSeq : 0,
      envelopes: Array.isArray(data.envelopes) ? data.envelopes : [],
    };
  }

  function computeStorageUsage() {
    let usedBytes = 0;
    let blobCount = 0;
    let envelopeCount = 0;

    try {
      for (const entry of fs.readdirSync(blobsDir)) {
        if (!SHA256_HEX_RE.test(entry)) continue;
        const full = path.join(blobsDir, entry);
        try {
          const st = fs.statSync(full);
          if (st.isFile()) {
            usedBytes += st.size;
            blobCount += 1;
          }
        } catch {
          // ignore concurrent unlink
        }
      }
    } catch {
      // ignore
    }

    try {
      for (const entry of fs.readdirSync(envelopesDir)) {
        if (!entry.endsWith(".json")) continue;
        const full = path.join(envelopesDir, entry);
        try {
          const st = fs.statSync(full);
          if (st.isFile()) {
            usedBytes += st.size;
            const parsed = safeReadJson(full, null);
            if (parsed && Array.isArray(parsed.envelopes)) {
              envelopeCount += parsed.envelopes.length;
            }
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }

    return { usedBytes, blobCount, envelopeCount };
  }

  function sweepExpired(now = Date.now()) {
    const ttlMs = blobTtlDays * 24 * 60 * 60 * 1000;
    const cutoff = now - ttlMs;
    let removedBlobs = 0;
    let removedEnvelopes = 0;
    let metaChanged = false;

    try {
      for (const entry of fs.readdirSync(blobsDir)) {
        if (!SHA256_HEX_RE.test(entry)) continue;
        const full = path.join(blobsDir, entry);
        const meta = blobsMeta[entry];
        let ts = meta?.updatedAt ?? meta?.createdAt ?? 0;
        if (!ts) {
          try {
            ts = fs.statSync(full).mtimeMs;
          } catch {
            continue;
          }
        }
        if (ts < cutoff) {
          try {
            fs.unlinkSync(full);
            removedBlobs += 1;
          } catch {
            // ignore
          }
          if (blobsMeta[entry]) {
            delete blobsMeta[entry];
            metaChanged = true;
          }
        }
      }
    } catch {
      // ignore
    }

    for (const hash of Object.keys(blobsMeta)) {
      if (!fs.existsSync(path.join(blobsDir, hash))) {
        delete blobsMeta[hash];
        metaChanged = true;
      }
    }
    if (metaChanged) persistBlobsMeta();

    try {
      for (const entry of fs.readdirSync(envelopesDir)) {
        if (!entry.endsWith(".json")) continue;
        const full = path.join(envelopesDir, entry);
        const data = safeReadJson(full, null);
        if (!data || !Array.isArray(data.envelopes)) continue;
        const before = data.envelopes.length;
        const kept = data.envelopes.filter((env) => typeof env?.createdAt !== "number" || env.createdAt >= cutoff);
        if (kept.length !== before) {
          removedEnvelopes += before - kept.length;
          data.envelopes = kept;
          atomicWriteFileSync(full, JSON.stringify(data));
        }
      }
    } catch {
      // ignore
    }

    return { removedBlobs, removedEnvelopes };
  }

  function getStats() {
    const { usedBytes, blobCount, envelopeCount } = computeStorageUsage();
    const activeTokens = tokenRecords.filter((t) => !t.revoked).length;
    return {
      ok: true,
      usedBytes,
      maxTotalStorageBytes,
      maxBlobBytes,
      rateLimitPerMinute,
      blobTtlDays,
      activeTokens,
      envelopeCount,
      blobCount,
    };
  }

  function extractBearerToken(req) {
    const raw = req.headers.authorization;
    if (typeof raw !== "string") return "";
    const match = raw.match(/^Bearer\s+(.+)$/i);
    return match?.[1]?.trim() ?? "";
  }

  function authenticate(req) {
    const token = extractBearerToken(req);
    if (!token) {
      return { ok: false, status: 401, error: "unauthorized" };
    }
    if (adminSecret && constantTimeEquals(token, adminSecret)) {
      return {
        ok: true,
        isAdmin: true,
        scope: "owner",
        scopeId: "self",
        tokenId: "admin",
        rateKey: "tok:admin",
      };
    }
    const hash = sha256Hex(token);
    const rec = tokenByHash.get(hash);
    if (!rec) {
      return { ok: false, status: 401, error: "unauthorized" };
    }
    if (rec.revoked) {
      return { ok: false, status: 401, error: "token_revoked" };
    }
    return {
      ok: true,
      isAdmin: false,
      scope: rec.scope,
      scopeId: rec.scopeId,
      tokenId: rec.tokenId,
      rateKey: `tok:${rec.tokenId}`,
    };
  }

  function canAccessNamespace(auth, namespace) {
    if (auth.isAdmin || auth.scope === "owner") return true;
    return namespace === `${auth.scope}:${auth.scopeId}`;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "GET").toUpperCase();
      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Namespace",
          "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        });
        res.end();
        return;
      }

      const url = new URL(req.url || "/", "http://localhost");
      const pathname = url.pathname;

      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, {
          ok: true,
          service: SERVICE_NAME,
          version: SERVICE_VERSION,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        });
        return;
      }

      // Authenticate and apply per-token or per-IP rate limit on all /v1/* endpoints
      const auth = authenticate(req);
      const remoteIp = req.socket?.remoteAddress || "unknown";
      const rateKey = auth.ok ? auth.rateKey : `ip:${remoteIp}`;
      if (!checkRateLimit(rateKey)) {
        sendJson(res, 429, { ok: false, error: "rate_limit_exceeded", limit: rateLimitPerMinute });
        return;
      }

      if (!auth.ok) {
        sendJson(res, auth.status, { ok: false, error: auth.error });
        return;
      }

      // Admin endpoints
      if (method === "GET" && pathname === "/v1/stats") {
        if (!auth.isAdmin) {
          sendJson(res, 403, { ok: false, error: "admin_required" });
          return;
        }
        sendJson(res, 200, getStats());
        return;
      }

      if (method === "POST" && pathname === "/v1/admin/sweep") {
        if (!auth.isAdmin) {
          sendJson(res, 403, { ok: false, error: "admin_required" });
          return;
        }
        const result = sweepExpired(Date.now());
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === "POST" && pathname === "/v1/tokens/issue") {
        if (!auth.isAdmin) {
          sendJson(res, 403, { ok: false, error: "admin_required" });
          return;
        }
        const body = await readJsonBody(req, 64 * 1024);
        if (!body) {
          sendJson(res, 400, { ok: false, error: "invalid_json" });
          return;
        }
        const scope = String(body.scope ?? "").trim();
        const scopeId = String(body.scopeId ?? "").trim();
        const label = typeof body.label === "string" ? body.label.trim() : undefined;
        if (!VALID_SCOPES.has(scope) || !scopeId || !NAMESPACE_RE.test(`${scope}:${scopeId}`)) {
          sendJson(res, 400, { ok: false, error: "invalid_scope_or_scopeId" });
          return;
        }

        const tokenId = `tok_${crypto.randomBytes(8).toString("hex")}`;
        const token = `tpsync_${crypto.randomBytes(24).toString("base64url")}`;
        const record = {
          tokenId,
          tokenHash: sha256Hex(token),
          scope,
          scopeId,
          ...(label ? { label } : {}),
          createdAt: Date.now(),
          revoked: false,
        };
        tokenRecords.push(record);
        tokenByHash.set(record.tokenHash, record);
        tokenById.set(record.tokenId, record);
        persistTokens();

        sendJson(res, 200, {
          ok: true,
          tokenId,
          token,
          scope,
          scopeId,
          ...(label ? { label } : {}),
          createdAt: record.createdAt,
        });
        return;
      }

      if (method === "POST" && pathname === "/v1/tokens/revoke") {
        if (!auth.isAdmin) {
          sendJson(res, 403, { ok: false, error: "admin_required" });
          return;
        }
        const body = await readJsonBody(req, 64 * 1024);
        if (!body) {
          sendJson(res, 400, { ok: false, error: "invalid_json" });
          return;
        }
        const targetId = typeof body.tokenId === "string" ? body.tokenId.trim() : "";
        const targetToken = typeof body.token === "string" ? body.token.trim() : "";
        let rec = targetId ? tokenById.get(targetId) : undefined;
        if (!rec && targetToken) {
          rec = tokenByHash.get(sha256Hex(targetToken));
        }
        if (!rec) {
          sendJson(res, 404, { ok: false, error: "token_not_found" });
          return;
        }
        rec.revoked = true;
        rec.revokedAt = Date.now();
        persistTokens();

        sendJson(res, 200, {
          ok: true,
          revoked: true,
          tokenId: rec.tokenId,
        });
        return;
      }

      // Sync endpoints: Envelopes
      if (method === "POST" && pathname === "/v1/envelopes") {
        let body;
        try {
          body = await readJsonBody(req, Math.max(maxBlobBytes, 1024 * 1024));
        } catch (err) {
          if (err && err.code === "PAYLOAD_TOO_LARGE") {
            sendPayloadTooLarge(req, res, maxBlobBytes);
            return;
          }
          throw err;
        }
        if (!body) {
          sendJson(res, 400, { ok: false, error: "invalid_json" });
          return;
        }
        const namespace = String(body.namespace ?? "").trim();
        if (!NAMESPACE_RE.test(namespace)) {
          sendJson(res, 400, { ok: false, error: "invalid_namespace" });
          return;
        }
        if (!canAccessNamespace(auth, namespace)) {
          sendJson(res, 403, {
            ok: false,
            error: "namespace_forbidden",
            allowedNamespace: `${auth.scope}:${auth.scopeId}`,
            requestedNamespace: namespace,
          });
          return;
        }
        const ciphertext = typeof body.ciphertext === "string" ? body.ciphertext : "";
        if (!ciphertext) {
          sendJson(res, 400, { ok: false, error: "missing_ciphertext" });
          return;
        }

        const nsStore = loadNamespaceEnvelopes(namespace);
        const seq = nsStore.latestSeq + 1;
        const envelope = {
          id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : `env_${crypto.randomBytes(8).toString("hex")}`,
          seq,
          namespace,
          senderId: typeof body.senderId === "string" ? body.senderId : "unknown",
          kind: typeof body.kind === "string" ? body.kind : "sync_batch",
          ciphertext,
          iv: typeof body.iv === "string" ? body.iv : "",
          tag: typeof body.tag === "string" ? body.tag : "",
          encrypted: body.encrypted !== false,
          createdAt: Date.now(),
        };

        const nextData = {
          namespace,
          latestSeq: seq,
          envelopes: [...nsStore.envelopes, envelope],
        };
        const serialized = JSON.stringify(nextData);
        const newFileBytes = Buffer.byteLength(serialized, "utf8");
        const existingFilePath = getEnvelopeFilePath(namespace);
        const existingFileBytes = fs.existsSync(existingFilePath) ? fs.statSync(existingFilePath).size : 0;
        const deltaBytes = Math.max(0, newFileBytes - existingFileBytes);
        const { usedBytes } = computeStorageUsage();

        if (usedBytes + deltaBytes > maxTotalStorageBytes) {
          sendJson(res, 507, {
            ok: false,
            error: "storage_quota_exceeded",
            usedBytes,
            maxBytes: maxTotalStorageBytes,
          });
          return;
        }

        atomicWriteFileSync(existingFilePath, serialized);
        sendJson(res, 200, {
          ok: true,
          seq: envelope.seq,
          id: envelope.id,
          namespace,
          createdAt: envelope.createdAt,
        });
        return;
      }

      if (method === "GET" && pathname === "/v1/envelopes") {
        const namespace = String(url.searchParams.get("namespace") ?? "").trim();
        if (!NAMESPACE_RE.test(namespace)) {
          sendJson(res, 400, { ok: false, error: "invalid_namespace" });
          return;
        }
        if (!canAccessNamespace(auth, namespace)) {
          sendJson(res, 403, {
            ok: false,
            error: "namespace_forbidden",
            allowedNamespace: `${auth.scope}:${auth.scopeId}`,
            requestedNamespace: namespace,
          });
          return;
        }
        const sinceSeqRaw = Number(url.searchParams.get("sinceSeq") ?? "0");
        const sinceSeq = Number.isFinite(sinceSeqRaw) && sinceSeqRaw >= 0 ? Math.floor(sinceSeqRaw) : 0;
        const limitRaw = Number(url.searchParams.get("limit") ?? "200");
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(1000, Math.floor(limitRaw)) : 200;

        const nsStore = loadNamespaceEnvelopes(namespace);
        const ttlCutoff = Date.now() - blobTtlDays * 24 * 60 * 60 * 1000;
        const envelopes = nsStore.envelopes
          .filter((env) => env.seq > sinceSeq && (typeof env.createdAt !== "number" || env.createdAt >= ttlCutoff))
          .slice(0, limit);

        sendJson(res, 200, {
          ok: true,
          namespace,
          envelopes,
          latestSeq: nsStore.latestSeq,
        });
        return;
      }

      // Sync endpoints: Content-addressed encrypted blobs
      const blobMatch = pathname.match(/^\/v1\/blobs\/([^/]+)$/);
      if (blobMatch?.[1]) {
        let hash;
        try {
          hash = decodeURIComponent(blobMatch[1]).toLowerCase();
        } catch {
          sendJson(res, 400, { ok: false, error: "invalid_encoding" });
          return;
        }
        if (!SHA256_HEX_RE.test(hash)) {
          sendJson(res, 400, { ok: false, error: "invalid_blob_hash" });
          return;
        }
        const rawNs =
          (typeof req.headers["x-namespace"] === "string" ? req.headers["x-namespace"] : "") ||
          url.searchParams.get("namespace") ||
          (auth.isAdmin || auth.scope === "owner" ? "owner:self" : `${auth.scope}:${auth.scopeId}`);
        const namespace = rawNs.trim();
        if (!NAMESPACE_RE.test(namespace)) {
          sendJson(res, 400, { ok: false, error: "invalid_namespace" });
          return;
        }
        if (!canAccessNamespace(auth, namespace)) {
          sendJson(res, 403, {
            ok: false,
            error: "namespace_forbidden",
            allowedNamespace: `${auth.scope}:${auth.scopeId}`,
            requestedNamespace: namespace,
          });
          return;
        }

        const blobPath = path.join(blobsDir, hash);

        if (method === "PUT") {
          const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
          let blobBuf;
          try {
            if (contentType.includes("application/json")) {
              // Base64 expands by ~4/3 plus JSON wrapper overhead
              const maxJsonWireBytes = Math.ceil(maxBlobBytes * 1.4) + 16 * 1024;
              const body = await readJsonBody(req, maxJsonWireBytes);
              if (!body) {
                sendJson(res, 400, { ok: false, error: "invalid_json" });
                return;
              }
              const b64 = typeof body.dataBase64 === "string"
                ? body.dataBase64
                : typeof body.base64 === "string"
                  ? body.base64
                  : typeof body.data === "string"
                    ? body.data
                    : "";
              blobBuf = Buffer.from(b64, "base64");
              if (blobBuf.length > maxBlobBytes) {
                sendJson(res, 413, { ok: false, error: "blob_too_large", maxBytes: maxBlobBytes });
                return;
              }
            } else {
              blobBuf = await readRequestBuffer(req, maxBlobBytes);
            }
          } catch (err) {
            if (err && err.code === "PAYLOAD_TOO_LARGE") {
              sendPayloadTooLarge(req, res, maxBlobBytes);
              return;
            }
            throw err;
          }

          const actualHash = sha256Hex(blobBuf);
          if (actualHash !== hash) {
            sendJson(res, 400, { ok: false, error: "hash_mismatch" });
            return;
          }

          const blobExists = fs.existsSync(blobPath);
          const { usedBytes } = computeStorageUsage();
          let deltaBytes = 0;

          if (!blobExists) {
            deltaBytes = blobBuf.length;
            if (usedBytes + deltaBytes > maxTotalStorageBytes) {
              sendJson(res, 507, {
                ok: false,
                error: "storage_quota_exceeded",
                usedBytes,
                maxBytes: maxTotalStorageBytes,
              });
              return;
            }
            atomicWriteFileSync(blobPath, blobBuf);
          }

          const now = Date.now();
          const prevMeta = blobsMeta[hash];
          const namespaces = new Set(Array.isArray(prevMeta?.namespaces) ? prevMeta.namespaces : []);
          namespaces.add(namespace);
          blobsMeta[hash] = {
            sizeBytes: blobBuf.length,
            namespaces: [...namespaces],
            createdAt: prevMeta?.createdAt ?? now,
            updatedAt: now,
          };
          persistBlobsMeta();

          sendJson(res, 200, {
            ok: true,
            hash,
            sizeBytes: blobBuf.length,
            namespace,
            usedBytes: usedBytes + deltaBytes,
          });
          return;
        }

        if (method === "GET") {
          if (!fs.existsSync(blobPath)) {
            sendJson(res, 404, { ok: false, error: "blob_not_found" });
            return;
          }
          const meta = blobsMeta[hash];
          const ttlCutoff = Date.now() - blobTtlDays * 24 * 60 * 60 * 1000;
          if (meta && meta.updatedAt < ttlCutoff) {
            try { fs.unlinkSync(blobPath); } catch {}
            delete blobsMeta[hash];
            persistBlobsMeta();
            sendJson(res, 404, { ok: false, error: "blob_expired" });
            return;
          }
          if (!auth.isAdmin && auth.scope !== "owner" && (!meta || !Array.isArray(meta.namespaces) || !meta.namespaces.includes(namespace))) {
            sendJson(res, 403, { ok: false, error: "namespace_forbidden" });
            return;
          }
          const st = fs.statSync(blobPath);
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Length": st.size,
            "Cache-Control": "private, max-age=3600",
            "Access-Control-Allow-Origin": "*",
          });
          fs.createReadStream(blobPath).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: "not_found" });
    } catch (err) {
      if (err && err.code === "PAYLOAD_TOO_LARGE") {
        sendPayloadTooLarge(req, res, err.maxBytes ?? maxBlobBytes);
        return;
      }
      sendJson(res, 500, {
        ok: false,
        error: "internal_error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const sweepTimer = setInterval(() => {
    try {
      sweepExpired(Date.now());
    } catch {
      // ignore background sweep error
    }
  }, sweepIntervalMs);
  sweepTimer.unref?.();

  let boundAddress = null;

  async function start(port = defaultPort, host = defaultHost) {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        const addr = server.address();
        if (addr && typeof addr === "object") {
          boundAddress = addr;
        }
        resolve();
      });
    });
    const actualPort = boundAddress?.port ?? port;
    const actualHost = host === "0.0.0.0" ? "127.0.0.1" : host;
    return {
      host: actualHost,
      port: actualPort,
      baseUrl: `http://${actualHost}:${actualPort}`,
    };
  }

  async function close() {
    clearInterval(sweepTimer);
    if (!server.listening) return;
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
  }

  return {
    server,
    start,
    close,
    sweepExpired,
    getStats,
    dataDir,
    adminSecret,
    generatedSecret,
    config: {
      maxBlobBytes,
      maxTotalStorageBytes,
      rateLimitPerMinute,
      blobTtlDays,
    },
  };
}

const isMainModule =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const instance = createCloudSyncServer();
  instance
    .start()
    .then(({ host, port }) => {
      console.log(
        `[${SERVICE_NAME} v${SERVICE_VERSION}] listening on http://${host}:${port} (dataDir=${instance.dataDir})`,
      );
      console.log(
        `[guardrails] maxBlobBytes=${instance.config.maxBlobBytes} maxTotalStorageBytes=${instance.config.maxTotalStorageBytes} rateLimitPerMinute=${instance.config.rateLimitPerMinute} blobTtlDays=${instance.config.blobTtlDays}`,
      );
      if (instance.generatedSecret) {
        console.log(`[auth] Generated CLOUD_ADMIN_SECRET (saved in ${path.join(instance.dataDir, "admin-secret.txt")}): ${instance.adminSecret}`);
      }
    })
    .catch((err) => {
      console.error(`[${SERVICE_NAME}] failed to start:`, err);
      process.exit(1);
    });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      void instance.close().finally(() => process.exit(0));
    });
  }
}
