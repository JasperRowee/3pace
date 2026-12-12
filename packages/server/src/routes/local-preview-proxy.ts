import crypto from "node:crypto";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { requireTrustedActor, type GuardContext } from "../file-center-guards.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { readJsonBody, sendJson } from "./http.ts";

const LOCAL_PREVIEW_PREFIX = "/api/mobile/localhost-preview";
const LOCAL_PREVIEW_TICKET_PATH = `${LOCAL_PREVIEW_PREFIX}/ticket`;
const LOCAL_PREVIEW_PATH_RE = /^\/api\/mobile\/localhost-preview\/([^/]+)(\/.*)?$/;

const TARGET_HOST = "127.0.0.1";
const MIN_ALLOWED_PORT = 1024;
const MAX_ALLOWED_PORT = 65535;
const UPSTREAM_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
const PREVIEW_TICKET_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PREVIEW_TICKET_MAX_ENTRIES = 256;

interface PreviewTicketEntry {
  port: number;
  expiresAt: number;
}

const previewTickets = new Map<string, PreviewTicketEntry>();

const STATIC_BLOCKED_PORTS = new Set<number>([19300, 19310]);
const INTERNAL_PORT_ENV_KEYS = [
  "THREE_PACE_ELECTRON_BRIDGE_PORT",
  "ELECTRON_BRIDGE_PORT",
  "THREE_PACE_BRIDGE_PORT",
  "THREE_PACE_DESKTOP_BRIDGE_PORT",
  "THREE_PACE_KERNEL_PORT",
  "THREE_PACE_PORT",
  "THREE_PACE_DEV_PORT",
] as const;

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

const FORWARDED_REQ_HEADERS = [
  "accept",
  "accept-language",
  "content-type",
  "content-length",
  "range",
  "if-none-match",
  "if-modified-since",
  "user-agent",
] as const;

const SAFE_RES_HEADERS = [
  "cache-control",
  "etag",
  "last-modified",
  "content-disposition",
  "accept-ranges",
  "content-range",
  "vary",
] as const;

export interface LocalPreviewProxyRouteCtx {
  fcGuard: GuardContext;
  getPort: () => number;
  remoteAccess: RemoteAccessConfig;
}

function getBlockedInternalPorts(getPort: () => number): Set<number> {
  const blocked = new Set<number>(STATIC_BLOCKED_PORTS);
  try {
    const serverPort = getPort();
    if (Number.isInteger(serverPort) && serverPort > 0) {
      blocked.add(serverPort);
    }
  } catch {
    // ignore
  }
  for (const key of INTERNAL_PORT_ENV_KEYS) {
    const raw = process.env[key]?.trim();
    if (raw && /^\d+$/.test(raw)) {
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed > 0) {
        blocked.add(parsed);
      }
    }
  }
  const bridgeUrlRaw = process.env.THREE_PACE_ELECTRON_BRIDGE_URL?.trim();
  if (bridgeUrlRaw) {
    try {
      const parsedUrl = new URL(bridgeUrlRaw);
      const portStr =
        parsedUrl.port ||
        (parsedUrl.protocol === "https:" ? "443" : parsedUrl.protocol === "http:" ? "80" : "");
      if (portStr && /^\d+$/.test(portStr)) {
        const bridgePort = Number(portStr);
        if (Number.isInteger(bridgePort) && bridgePort > 0 && bridgePort <= MAX_ALLOWED_PORT) {
          blocked.add(bridgePort);
        }
      }
    } catch {
      // ignore malformed THREE_PACE_ELECTRON_BRIDGE_URL
    }
  }
  return blocked;
}

function prunePreviewTickets(now: number): void {
  for (const [ticket, entry] of previewTickets) {
    if (entry.expiresAt <= now) {
      previewTickets.delete(ticket);
    }
  }
  while (previewTickets.size > PREVIEW_TICKET_MAX_ENTRIES) {
    const oldestKey = previewTickets.keys().next().value;
    if (oldestKey === undefined) break;
    previewTickets.delete(oldestKey);
  }
}

function issuePreviewTicket(port: number): { ticket: string; expiresAt: number } {
  const now = Date.now();
  prunePreviewTickets(now);
  while (previewTickets.size >= PREVIEW_TICKET_MAX_ENTRIES) {
    const oldestKey = previewTickets.keys().next().value;
    if (oldestKey === undefined) break;
    previewTickets.delete(oldestKey);
  }
  const ticket = crypto.randomBytes(24).toString("hex");
  const expiresAt = now + PREVIEW_TICKET_TTL_MS;
  previewTickets.set(ticket, { port, expiresAt });
  return { ticket, expiresAt };
}

function isValidPreviewTicket(ticket: string | null, port: number): boolean {
  if (!ticket || !/^[a-f0-9]{16,128}$/i.test(ticket)) return false;
  const now = Date.now();
  const entry = previewTickets.get(ticket);
  if (!entry) return false;
  if (entry.expiresAt <= now) {
    previewTickets.delete(ticket);
    return false;
  }
  return entry.port === port;
}

function parseContentLength(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function validatePreviewPort(
  rawPort: unknown,
  getPort: () => number,
):
  | { ok: true; port: number }
  | { ok: false; status: number; code: string; error: string } {
  let port: number;
  if (typeof rawPort === "number") {
    port = rawPort;
  } else if (typeof rawPort === "string" && /^\d{1,5}$/.test(rawPort.trim())) {
    port = Number(rawPort.trim());
  } else {
    return { ok: false, status: 400, code: "INVALID_PORT", error: `Invalid preview port: ${String(rawPort ?? "")}` };
  }
  if (!Number.isInteger(port) || port < MIN_ALLOWED_PORT || port > MAX_ALLOWED_PORT) {
    return {
      ok: false,
      status: 400,
      code: "PORT_OUT_OF_RANGE",
      error: `Port must be an integer between ${MIN_ALLOWED_PORT} and ${MAX_ALLOWED_PORT}`,
    };
  }
  const blockedPorts = getBlockedInternalPorts(getPort);
  if (blockedPorts.has(port)) {
    return {
      ok: false,
      status: 403,
      code: "PORT_BLOCKED",
      error: `Port ${port} is reserved for 3pace internal services and cannot be proxied`,
    };
  }
  return { ok: true, port };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function appendTicketParam(rawUrl: string, ticket: string | null): string {
  if (!ticket) return rawUrl;
  const hashIdx = rawUrl.indexOf("#");
  const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  if (/[?&]pt=/.test(base)) return rawUrl;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}pt=${encodeURIComponent(ticket)}${hash}`;
}

function rewriteRootRelativePath(rawPath: string, proxyBase: string, ticket: string | null): string {
  if (!rawPath.startsWith("/") || rawPath.startsWith("//")) return rawPath;
  if (rawPath === proxyBase || rawPath.startsWith(`${proxyBase}/`) || rawPath.startsWith(`${proxyBase}?`)) {
    return appendTicketParam(rawPath, ticket);
  }
  return appendTicketParam(`${proxyBase}${rawPath}`, ticket);
}

function rewriteHtmlForProxy(html: string, port: number, proxyBase: string, ticket: string | null): string {
  const originRe = new RegExp(`http://(?:127\\.0\\.0\\.1|localhost):${port}(?=/|["'\\s>)]|$)`, "gi");
  let out = html.replace(originRe, proxyBase);

  // Rewrite root-relative attributes: href="/...", src="/...", action="/...", poster="/...", data-src="/..."
  out = out.replace(
    /\b(href|src|action|poster|data-src)=(["'])(\/(?!\/)[^"']*)\2/gi,
    (_full, attr: string, quote: string, pathVal: string) =>
      `${attr}=${quote}${rewriteRootRelativePath(pathVal, proxyBase, ticket)}${quote}`,
  );

  // Rewrite root-relative CSS url(/...) inside inline styles
  out = out.replace(
    /url\(\s*(["']?)(\/(?!\/)[^)"']*)\1\s*\)/gi,
    (_full, quote: string, pathVal: string) =>
      `url(${quote}${rewriteRootRelativePath(pathVal, proxyBase, ticket)}${quote})`,
  );

  return out;
}

function rewriteCssForProxy(css: string, port: number, proxyBase: string, ticket: string | null): string {
  const originRe = new RegExp(`http://(?:127\\.0\\.0\\.1|localhost):${port}(?=/|["'\\s)]|$)`, "gi");
  let out = css.replace(originRe, proxyBase);
  out = out.replace(
    /url\(\s*(["']?)(\/(?!\/)[^)"']*)\1\s*\)/gi,
    (_full, quote: string, pathVal: string) =>
      `url(${quote}${rewriteRootRelativePath(pathVal, proxyBase, ticket)}${quote})`,
  );
  return out;
}

function rewriteRedirectLocation(location: string, port: number, proxyBase: string, ticket: string | null): string | null {
  const trimmed = location.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return rewriteRootRelativePath(trimmed, proxyBase, ticket);
  }
  try {
    const parsed = new URL(trimmed);
    const isTargetLocal =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
      String(parsed.port || "80") === String(port);
    if (!isTargetLocal) return null;
    const rel = `${parsed.pathname || "/"}${parsed.search}${parsed.hash}`;
    return rewriteRootRelativePath(rel, proxyBase, ticket);
  } catch {
    return null;
  }
}

function sendProxyError(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  if (res.headersSent || res.writableEnded) return;
  const accept = String(req.headers.accept ?? "").toLowerCase();
  const wantsHtml = accept.includes("text/html") && !accept.includes("application/json");
  if (wantsHtml) {
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    });
    res.end(
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${status} 预览不可用</title></head>` +
        `<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;background:#f7f7f7;color:#0d0d0d">` +
        `<div style="max-width:360px;width:100%;background:#fff;border:1px solid rgba(13,13,13,0.08);border-radius:14px;padding:18px 16px;text-align:center">` +
        `<div style="font-size:15px;font-weight:600;margin-bottom:6px">无法加载本地预览 (${status})</div>` +
        `<div style="font-size:13px;color:#6b6b6b;line-height:1.5">${escapeHtml(message)}</div>` +
        `</div></body></html>`,
    );
    return;
  }
  sendJson(res, status, { ok: false, code, error: message });
}

export async function handleLocalPreviewProxyRoutes(
  ctx: LocalPreviewProxyRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (pathname !== LOCAL_PREVIEW_PREFIX && !pathname.startsWith(`${LOCAL_PREVIEW_PREFIX}/`)) {
    return false;
  }

  // 0. Issue short-lived, port-scoped preview ticket: POST /api/mobile/localhost-preview/ticket
  if (pathname === LOCAL_PREVIEW_TICKET_PATH) {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", error: `Method ${method} is not allowed` });
      return true;
    }
    const gate = requireTrustedActor(ctx.fcGuard);
    if (!gate.ok) {
      sendJson(res, gate.status, gate.payload);
      return true;
    }
    if (!gate.actor.isLocal || gate.actor.botId) {
      sendJson(res, 403, {
        ok: false,
        code: "FORBIDDEN",
        error: "Only local or paired mobile devices are authorized to issue localhost preview tickets",
      });
      return true;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: "Invalid JSON body" });
      return true;
    }

    const validated = validatePreviewPort(body.port, ctx.getPort);
    if (!validated.ok) {
      sendJson(res, validated.status, { ok: false, code: validated.code, error: validated.error });
      return true;
    }

    const { ticket, expiresAt } = issuePreviewTicket(validated.port);
    sendJson(res, 200, {
      ok: true,
      port: validated.port,
      ticket,
      expiresAt,
      ttlMs: PREVIEW_TICKET_TTL_MS,
      previewUrl: `${LOCAL_PREVIEW_PREFIX}/${validated.port}/?pt=${ticket}`,
    });
    return true;
  }

  if (!ALLOWED_METHODS.has(method)) {
    sendJson(res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", error: `Method ${method} is not allowed` });
    return true;
  }

  // 1. Parse path & authenticate (GET may authenticate via port-scoped ?pt=<ticket>; otherwise requireTrustedActor)
  const match = pathname.match(LOCAL_PREVIEW_PATH_RE);
  const rawPort = match?.[1] ?? "";
  const parsedPortCandidate = /^\d{4,5}$/.test(rawPort) ? Number(rawPort) : null;
  const rawTicket = url.searchParams.get("pt")?.trim() || null;

  let validPreviewTicket: string | null = null;
  if (method === "GET" && rawTicket) {
    if (parsedPortCandidate !== null && isValidPreviewTicket(rawTicket, parsedPortCandidate)) {
      validPreviewTicket = rawTicket;
    } else {
      sendJson(res, 403, {
        ok: false,
        code: "INVALID_PREVIEW_TICKET",
        error: "Preview ticket is invalid, expired, or does not match the requested port",
      });
      return true;
    }
  }

  if (!validPreviewTicket) {
    const gate = requireTrustedActor(ctx.fcGuard);
    if (!gate.ok) {
      sendJson(res, gate.status, gate.payload);
      return true;
    }
    if (!gate.actor.isLocal || gate.actor.botId) {
      sendJson(res, 403, {
        ok: false,
        code: "FORBIDDEN",
        error: "Only local or paired mobile devices are authorized to access localhost preview",
      });
      return true;
    }
  }

  // 2. STRICT PORT VALIDATION + SSRF LOOP BLOCK
  if (!match) {
    sendJson(res, 400, { ok: false, code: "INVALID_PORT", error: "Port is required in /api/mobile/localhost-preview/:port" });
    return true;
  }

  if (!/^\d{4,5}$/.test(rawPort)) {
    sendJson(res, 400, { ok: false, code: "INVALID_PORT", error: `Invalid preview port: ${rawPort}` });
    return true;
  }
  const validatedPort = validatePreviewPort(rawPort, ctx.getPort);
  if (!validatedPort.ok) {
    sendJson(res, validatedPort.status, { ok: false, code: validatedPort.code, error: validatedPort.error });
    return true;
  }
  const port = validatedPort.port;

  // 3. Build upstream path (HARDCODED host: 127.0.0.1; strip auth token & preview ticket before forwarding)
  const subPath = match[2] && match[2].length > 0 ? match[2] : "/";
  const forwardParams = new URLSearchParams(url.searchParams);
  forwardParams.delete("token");
  forwardParams.delete("pt");
  const forwardQuery = forwardParams.toString();
  const upstreamPath = `${subPath}${forwardQuery ? `?${forwardQuery}` : ""}`;
  const proxyBase = `${LOCAL_PREVIEW_PREFIX}/${port}`;

  // Prepare sanitized request headers (never forward 3pace credentials/cookies)
  const upstreamHeaders: Record<string, string> = {
    host: `${TARGET_HOST}:${port}`,
    "accept-encoding": "identity",
  };
  for (const name of FORWARDED_REQ_HEADERS) {
    const val = req.headers[name];
    if (typeof val === "string" && val.trim()) {
      upstreamHeaders[name] = val;
    } else if (Array.isArray(val) && val.length > 0) {
      upstreamHeaders[name] = val.join(", ");
    }
  }

  // Read optional request body for non-GET/HEAD with 2MB cap
  let reqBodyBuf: Buffer | null = null;
  if (method !== "GET" && method !== "HEAD") {
    try {
      reqBodyBuf = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        req.on("data", (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > MAX_REQUEST_BODY_BYTES) {
            reject(new Error("REQUEST_BODY_TOO_LARGE"));
            req.destroy();
            return;
          }
          chunks.push(buf);
        });
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "REQUEST_BODY_TOO_LARGE") {
        sendJson(res, 413, { ok: false, code: "PAYLOAD_TOO_LARGE", error: "Request body exceeds 2 MB limit" });
      } else {
        sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: "Failed to read request body" });
      }
      return true;
    }
    upstreamHeaders["content-length"] = String(reqBodyBuf.length);
  }

  // 4. Proxy to 127.0.0.1:<port> with 15s end-to-end deadline and 10MB response cap
  await new Promise<void>((resolve) => {
    let settled = false;
    let activeProxyRes: http.IncomingMessage | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (opts?: { destroyUpstream?: boolean; upstreamErr?: Error }) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      req.off("aborted", onClientClose);
      res.off("close", onClientClose);
      if (opts?.destroyUpstream) {
        if (activeProxyRes && !activeProxyRes.destroyed) {
          activeProxyRes.destroy(opts.upstreamErr);
        }
        if (!proxyReq.destroyed) {
          proxyReq.destroy(opts.upstreamErr);
        }
      }
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    const onClientClose = () => {
      if (!res.writableEnded) {
        cleanup({ destroyUpstream: true });
      }
    };

    const proxyReq = http.request(
      {
        hostname: TARGET_HOST,
        port,
        path: upstreamPath,
        method,
        headers: upstreamHeaders,
      },
      (proxyRes) => {
        activeProxyRes = proxyRes;
        if (settled) {
          proxyRes.destroy();
          return;
        }
        const statusCode = proxyRes.statusCode ?? 502;
        const rawContentType = typeof proxyRes.headers["content-type"] === "string"
          ? proxyRes.headers["content-type"]
          : "application/octet-stream";
        const contentTypeLower = rawContentType.toLowerCase();

        const declaredLength = parseContentLength(proxyRes.headers["content-length"]);
        if (declaredLength !== undefined && declaredLength > MAX_RESPONSE_BYTES) {
          sendProxyError(req, res, 413, "RESPONSE_TOO_LARGE", "响应体超过 10 MB 预览上限");
          cleanup({ destroyUpstream: true });
          return;
        }

        const outHeaders: Record<string, string> = {
          "Content-Type": rawContentType,
          "X-Robots-Tag": "noindex, nofollow",
        };
        for (const h of SAFE_RES_HEADERS) {
          const v = proxyRes.headers[h];
          if (typeof v === "string" && v.trim()) {
            outHeaders[h] = v;
          } else if (Array.isArray(v) && v.length > 0) {
            outHeaders[h] = v.join(", ");
          }
        }
        if (typeof proxyRes.headers.location === "string") {
          const rewrittenLoc = rewriteRedirectLocation(proxyRes.headers.location, port, proxyBase, validPreviewTicket);
          if (rewrittenLoc) {
            outHeaders.Location = rewrittenLoc;
          }
        }

        const isHtml = contentTypeLower.includes("text/html") || contentTypeLower.includes("application/xhtml+xml");
        const isCss = contentTypeLower.includes("text/css");

        if ((isHtml || isCss) && method !== "HEAD") {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let overflowed = false;

          proxyRes.on("data", (chunk: Buffer | string) => {
            if (overflowed || settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              overflowed = true;
              sendProxyError(req, res, 413, "RESPONSE_TOO_LARGE", "响应体超过 10 MB 预览上限");
              cleanup({ destroyUpstream: true });
              return;
            }
            chunks.push(buf);
          });

          proxyRes.on("end", () => {
            if (overflowed || settled) return;
            const rawText = Buffer.concat(chunks).toString("utf8");
            const rewritten = isHtml
              ? rewriteHtmlForProxy(rawText, port, proxyBase, validPreviewTicket)
              : rewriteCssForProxy(rawText, port, proxyBase, validPreviewTicket);
            const finalBuf = Buffer.from(rewritten, "utf8");
            outHeaders["Content-Length"] = String(finalBuf.length);
            res.writeHead(statusCode, outHeaders);
            res.end(finalBuf);
            cleanup();
          });

          proxyRes.on("error", () => {
            if (settled) return;
            sendProxyError(req, res, 502, "UPSTREAM_ERROR", `读取本地服务 127.0.0.1:${port} 响应失败`);
            cleanup({ destroyUpstream: true });
          });
          return;
        }

        // Stream non-HTML/CSS directly with strict 10MB byte cap; only forward explicit valid Content-Length
        if (declaredLength !== undefined) {
          outHeaders["Content-Length"] = String(declaredLength);
        }
        res.writeHead(statusCode, outHeaders);
        if (method === "HEAD") {
          proxyRes.resume();
          res.end();
          cleanup();
          return;
        }

        let streamedBytes = 0;
        proxyRes.on("data", (chunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          streamedBytes += buf.length;
          if (streamedBytes > MAX_RESPONSE_BYTES) {
            if (!res.writableEnded) res.end();
            cleanup({ destroyUpstream: true });
            return;
          }
          if (!res.writableEnded && !res.destroyed) {
            res.write(buf);
          }
        });
        proxyRes.on("end", () => {
          if (settled) return;
          if (!res.writableEnded) res.end();
          cleanup();
        });
        proxyRes.on("error", () => {
          if (settled) return;
          if (!res.writableEnded) res.end();
          cleanup({ destroyUpstream: true });
        });
      },
    );

    timer = setTimeout(() => {
      if (settled) return;
      const timeoutErr = new Error("UPSTREAM_TIMEOUT");
      if (!res.headersSent && !res.writableEnded) {
        sendProxyError(req, res, 504, "UPSTREAM_TIMEOUT", `连接本地服务 127.0.0.1:${port} 超时（15s）`);
      } else if (!res.writableEnded) {
        res.end();
      }
      cleanup({ destroyUpstream: true, upstreamErr: timeoutErr });
    }, UPSTREAM_TIMEOUT_MS);
    timer.unref?.();

    proxyReq.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      if (err.message === "UPSTREAM_TIMEOUT") {
        sendProxyError(req, res, 504, "UPSTREAM_TIMEOUT", `连接本地服务 127.0.0.1:${port} 超时（15s）`);
      } else if (err.code === "ECONNREFUSED") {
        sendProxyError(req, res, 502, "UPSTREAM_REFUSED", `本地服务 127.0.0.1:${port} 未启动或已停止`);
      } else {
        sendProxyError(req, res, 502, "UPSTREAM_ERROR", `无法连接本地服务 127.0.0.1:${port}`);
      }
      cleanup({ destroyUpstream: true });
    });

    req.on("aborted", onClientClose);
    res.on("close", onClientClose);

    if (reqBodyBuf && reqBodyBuf.length > 0) {
      proxyReq.write(reqBodyBuf);
    }
    proxyReq.end();
  });

  return true;
}
