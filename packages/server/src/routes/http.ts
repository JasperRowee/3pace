import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { gzip as gzipCallback, gzipSync } from "node:zlib";
import type { DocItem } from "@3pace/shared";

export const gzipAsync = promisify(gzipCallback);

export const ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:15300",
  "http://localhost:15300",
  "threepace-app://local",
  "capacitor://localhost",
  "ionic://localhost",
]);

export function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  customDomain?: string | null,
): void {
  const origin = req.headers.origin;
  let customOrigin: string | null = null;
  if (customDomain && customDomain.trim()) {
    try {
      const normalized = /^https?:\/\//i.test(customDomain.trim())
        ? customDomain.trim()
        : `https://${customDomain.trim()}`;
      customOrigin = new URL(normalized).origin;
    } catch {
      customOrigin = null;
    }
  }
  if (
    origin &&
    (ALLOWED_ORIGINS.has(origin) ||
      (customOrigin && origin === customOrigin) ||
      /^threepace(?:-app)?:\/\//.test(origin) ||
      /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) ||
      /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)(:\d+)?$/.test(
        origin,
      ) ||
      /^https?:\/\/[a-z0-9.-]+\.ts\.net(:\d+)?$/i.test(origin))
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:15300");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Accept, If-None-Match, X-ThreePace-Device-Id",
  );
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  res.setHeader("Access-Control-Allow-Credentials", "true");
}

export const GZIP_MIN_BYTES = 4096;
export const resAcceptsGzipMap = new WeakMap<ServerResponse, boolean>();

/**
 * Track 5 · the server revision of a serialized doc: the vault's monotonic doc event sequence, read BEFORE the doc
 * is read (a lower bound of the state served), so bodies can be ordered independently of the wall clock.
 */
export function withDocRev<T extends DocItem | Record<string, unknown>>(doc: T, rev: number | undefined): T {
  return rev === undefined ? doc : ({ ...doc, docRev: rev } as T);
}

export function appendVaryHeader(res: ServerResponse, token: string): void {
  const existing = res.getHeader("Vary");
  if (!existing) {
    res.setHeader("Vary", token);
    return;
  }
  const existingStr = Array.isArray(existing) ? existing.join(", ") : String(existing);
  const parts = existingStr
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
    parts.push(token);
    res.setHeader("Vary", parts.join(", "));
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  req?: IncomingMessage,
  forceGzip?: boolean,
): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!res.getHeader("Cache-Control")) {
    res.setHeader("Cache-Control", "no-store");
  }
  const json = JSON.stringify(payload);
  const acceptEncoding = req?.headers["accept-encoding"];
  const acceptsGzip =
    (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
    resAcceptsGzipMap.get(res) === true;
  const buf = Buffer.from(json, "utf8");
  if (acceptsGzip && (forceGzip || buf.byteLength > GZIP_MIN_BYTES)) {
    const compressed = gzipSync(buf, { level: 6 });
    res.setHeader("Content-Encoding", "gzip");
    appendVaryHeader(res, "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.byteLength));
    res.end(compressed);
    return;
  }
  res.end(buf);
}

export async function sendJsonAsync(
  res: ServerResponse,
  status: number,
  payload: unknown,
  req?: IncomingMessage,
  forceGzip?: boolean,
  gzipLevel = 6,
): Promise<void> {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!res.getHeader("Cache-Control")) {
    res.setHeader("Cache-Control", "no-store");
  }
  const json = JSON.stringify(payload);
  const acceptEncoding = req?.headers["accept-encoding"];
  const acceptsGzip =
    (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
    resAcceptsGzipMap.get(res) === true;
  const buf = Buffer.from(json, "utf8");
  if (acceptsGzip && (forceGzip || buf.byteLength > GZIP_MIN_BYTES)) {
    const compressed = await gzipAsync(buf, { level: gzipLevel });
    res.setHeader("Content-Encoding", "gzip");
    appendVaryHeader(res, "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.byteLength));
    res.end(compressed);
    return;
  }
  res.setHeader("Content-Length", String(buf.byteLength));
  res.end(buf);
}

export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

export function matchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i++) {
    const pat = patParts[i]!;
    const seg = pathParts[i]!;
    if (pat.startsWith(":")) {
      params[pat.slice(1)] = decodeURIComponent(seg);
    } else if (pat !== seg) {
      return null;
    }
  }
  return params;
}
