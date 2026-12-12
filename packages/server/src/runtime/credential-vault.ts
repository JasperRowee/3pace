import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SavedSiteCredentialMeta {
  origin: string;
  username?: string;
  savedAt: number;
}

export interface SavedSiteCredentialSecret extends SavedSiteCredentialMeta {
  password?: string;
  extra?: Record<string, string>;
}

export interface SaveSiteCredentialInput {
  origin: string;
  username?: string;
  password?: string;
  extra?: Record<string, string>;
}

export interface CredentialVaultOptions {
  /** Override platform for testing (defaults to process.platform). */
  platform?: NodeJS.Platform;
  /** Force encrypted file fallback instead of macOS Keychain (useful in tests/headless CI). */
  forceFileFallback?: boolean;
}

/**
 * Normalizes any URL or host strictly to its exact origin (`protocol + "//" + host`),
 * preserving exact subdomain, scheme, and non-default port.
 * Rejects non-https schemes unless hostname is `localhost` or `127.0.0.1`.
 * Returns empty string if input cannot be normalized to a valid allowed origin.
 */
export function normalizeCredentialOrigin(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "";

  const hasExplicitScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  if (!hasExplicitScheme && /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:\/|$|\?|#))/.test(trimmed)) {
    return "";
  }
  const candidate = hasExplicitScheme ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (!parsed.hostname || !parsed.origin || parsed.origin === "null") {
      return "";
    }
    const hostname = parsed.hostname.toLowerCase();
    if (parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (parsed.protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1")) {
      return parsed.origin;
    }
    return "";
  } catch {
    return "";
  }
}

function vaultDir(dataDir: string): string {
  return path.join(dataDir, "vault");
}

function encryptedVaultPath(dataDir: string): string {
  return path.join(vaultDir(dataDir), "site-creds.enc");
}

function metaIndexPath(dataDir: string): string {
  return path.join(vaultDir(dataDir), "site-creds.meta.json");
}

function masterKeyPath(dataDir: string): string {
  return path.join(vaultDir(dataDir), ".site-creds.key");
}

function ensureVaultDir(dataDir: string): void {
  const dir = vaultDir(dataDir);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function loadOrCreateMasterKey(dataDir: string): Buffer {
  ensureVaultDir(dataDir);

  const keyFile = masterKeyPath(dataDir);
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, "utf8").trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, "hex");
    }
  }

  const key = crypto.randomBytes(32);
  const hex = key.toString("hex");
  fs.writeFileSync(keyFile, hex, { mode: 0o600, encoding: "utf8" });
  try {
    fs.chmodSync(keyFile, 0o600);
  } catch {
    // ignore chmod failures on restricted filesystems
  }
  return key;
}

interface EncryptedEnvelope {
  v: 1;
  alg: "aes-256-gcm";
  iv: string;
  tag: string;
  ct: string;
}

type VaultRecordMap = Record<string, SavedSiteCredentialSecret>;

function readEncryptedVaultMap(dataDir: string): VaultRecordMap {
  const filePath = encryptedVaultPath(dataDir);
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const env = JSON.parse(raw) as Partial<EncryptedEnvelope>;
    if (env.v !== 1 || env.alg !== "aes-256-gcm" || !env.iv || !env.tag || !env.ct) {
      return {};
    }
    const key = loadOrCreateMasterKey(dataDir);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
    decipher.setAuthTag(Buffer.from(env.tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(env.ct, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const parsed = JSON.parse(plaintext) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as VaultRecordMap;
  } catch {
    return {};
  }
}

function writeEncryptedVaultMap(
  dataDir: string,
  map: VaultRecordMap,
): void {
  ensureVaultDir(dataDir);
  const key = loadOrCreateMasterKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(map), "utf8");
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope: EncryptedEnvelope = {
    v: 1,
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ct: ct.toString("base64"),
  };
  const filePath = encryptedVaultPath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(envelope), { mode: 0o600, encoding: "utf8" });
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore chmod errors
  }
}

function readMetaIndex(dataDir: string): Record<string, SavedSiteCredentialMeta> {
  const filePath = metaIndexPath(dataDir);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, SavedSiteCredentialMeta> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const item = v as Partial<SavedSiteCredentialMeta>;
      if (typeof item.origin !== "string" || typeof item.savedAt !== "number") continue;
      out[k] = {
        origin: item.origin,
        ...(typeof item.username === "string" && item.username ? { username: item.username } : {}),
        savedAt: item.savedAt,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeMetaIndex(dataDir: string, index: Record<string, SavedSiteCredentialMeta>): void {
  ensureVaultDir(dataDir);
  const sanitized: Record<string, SavedSiteCredentialMeta> = {};
  for (const [k, v] of Object.entries(index)) {
    sanitized[k] = {
      origin: v.origin,
      ...(typeof v.username === "string" && v.username ? { username: v.username } : {}),
      savedAt: v.savedAt,
    };
  }
  const filePath = metaIndexPath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2), { mode: 0o600, encoding: "utf8" });
  fs.renameSync(tmpPath, filePath);
}

/**
 * Save site credentials for a normalized origin.
 * Never writes secrets to SQLite, snapshot, logs, or message text.
 */
export function saveSiteCredential(
  dataDir: string,
  input: SaveSiteCredentialInput,
  opts?: CredentialVaultOptions,
): SavedSiteCredentialMeta {
  const origin = normalizeCredentialOrigin(input.origin);
  if (!origin) {
    throw new Error("Invalid site origin for credential vault");
  }
  const username = typeof input.username === "string" ? input.username.trim() : undefined;
  const password = typeof input.password === "string" ? input.password : undefined;
  const extra =
    input.extra && typeof input.extra === "object" && Object.keys(input.extra).length > 0
      ? { ...input.extra }
      : undefined;
  const savedAt = Date.now();
  const record: SavedSiteCredentialSecret = {
    origin,
    ...(username ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(extra ? { extra } : {}),
    savedAt,
  };

  // Always store in local AES-256-GCM encrypted vault file (never pass secrets via CLI argv).
  const map = readEncryptedVaultMap(dataDir);
  map[origin] = record;
  writeEncryptedVaultMap(dataDir, map);

  const meta: SavedSiteCredentialMeta = {
    origin,
    ...(username ? { username } : {}),
    savedAt,
  };
  const index = readMetaIndex(dataDir);
  index[origin] = meta;
  writeMetaIndex(dataDir, index);
  return meta;
}

/**
 * Retrieve saved site credentials in memory for a normalized origin.
 */
export function getSiteCredential(
  dataDir: string,
  rawOrigin: string,
  _opts?: CredentialVaultOptions,
): SavedSiteCredentialSecret | null {
  const origin = normalizeCredentialOrigin(rawOrigin);
  if (!origin) return null;

  const map = readEncryptedVaultMap(dataDir);
  const found = map[origin];
  if (!found) return null;
  return {
    origin: found.origin,
    ...(typeof found.username === "string" ? { username: found.username } : {}),
    ...(typeof found.password === "string" ? { password: found.password } : {}),
    ...(found.extra && typeof found.extra === "object" ? { extra: { ...found.extra } } : {}),
    savedAt: found.savedAt,
  };
}

/**
 * List saved site credentials metadata ONLY (origin, username, savedAt). Never returns secrets.
 */
export function listSiteCredentials(
  dataDir: string,
  opts?: CredentialVaultOptions,
): SavedSiteCredentialMeta[] {
  const index = readMetaIndex(dataDir);
  const merged = new Map<string, SavedSiteCredentialMeta>();
  for (const meta of Object.values(index)) {
    merged.set(meta.origin, {
      origin: meta.origin,
      ...(meta.username ? { username: meta.username } : {}),
      savedAt: meta.savedAt,
    });
  }
  // Also include any entries from the encrypted file in case meta index was missing
  if (fs.existsSync(encryptedVaultPath(dataDir))) {
    const map = readEncryptedVaultMap(dataDir);
    for (const [origin, rec] of Object.entries(map)) {
      if (!merged.has(origin)) {
        merged.set(origin, {
          origin,
          ...(rec.username ? { username: rec.username } : {}),
          savedAt: rec.savedAt,
        });
      }
    }
  }
  return Array.from(merged.values()).sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * Remove saved site credentials for a normalized origin from both Keychain and encrypted file.
 */
export function removeSiteCredential(
  dataDir: string,
  rawOrigin: string,
  _opts?: CredentialVaultOptions,
): boolean {
  const origin = normalizeCredentialOrigin(rawOrigin);
  if (!origin) return false;

  let removed = false;
  if (fs.existsSync(encryptedVaultPath(dataDir))) {
    const map = readEncryptedVaultMap(dataDir);
    if (origin in map) {
      delete map[origin];
      writeEncryptedVaultMap(dataDir, map);
      removed = true;
    }
  }

  const index = readMetaIndex(dataDir);
  if (origin in index) {
    delete index[origin];
    writeMetaIndex(dataDir, index);
    removed = true;
  }

  return removed;
}

export function createCredentialVault(dataDir: string, opts?: CredentialVaultOptions) {
  return {
    save: (input: SaveSiteCredentialInput) => saveSiteCredential(dataDir, input, opts),
    get: (origin: string) => getSiteCredential(dataDir, origin, opts),
    list: () => listSiteCredentials(dataDir, opts),
    remove: (origin: string) => removeSiteCredential(dataDir, origin, opts),
  };
}
