import crypto from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

/**
 * Server-signed MCP session tokens.
 *
 * When the server spawns a bot runtime it issues an HMAC token that binds the bot/thread identity
 * (THREEPACE_BOT_ID / THREEPACE_THREAD_ID). collab-mcp-server forwards it as `x-3pace-mcp-session`
 * and POST /api/tools/invoke verifies it, so a caller with local bridge access cannot select another
 * bot's os_control policy by rewriting `botId` in the request body.
 */

export const MCP_SESSION_HEADER = "x-3pace-mcp-session";
const TOKEN_VERSION = "v1";

let processSecret: Buffer | null = null;

function getSecret(): Buffer {
  // Always keep the HMAC signing key strictly process-internal so no child process
  // inheriting process.env can ever read it or mint tokens for another bot.
  if (!processSecret) processSecret = crypto.randomBytes(32);
  return processSecret;
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", getSecret()).update(`${TOKEN_VERSION}.${payload}`).digest("base64url");
}

export interface McpSessionClaims {
  botId: string;
  threadId: string;
}

export function issueMcpSessionToken(botId: string, threadId?: string | null): string {
  const payload = Buffer.from(JSON.stringify({ b: botId, t: threadId || "" }), "utf8").toString("base64url");
  return `${TOKEN_VERSION}.${payload}.${sign(payload)}`;
}

export function verifyMcpSessionToken(token: unknown): McpSessionClaims | null {
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;
  const [, payload, mac] = parts as [string, string, string];
  const expected = Buffer.from(sign(payload), "utf8");
  const actual = Buffer.from(mac, "utf8");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { b?: unknown; t?: unknown };
    if (typeof parsed.b !== "string" || !parsed.b) return null;
    return { botId: parsed.b, threadId: typeof parsed.t === "string" ? parsed.t : "" };
  } catch {
    return null;
  }
}

const SESSION_BOUND_OS_CONTROL_TOOLS = new Set(["os_open_app", "os_applescript"]);
/**
 * Bot-scoped tools whose authorization depends on the calling bot / thread (render_pdf_template reads docs and
 * attachments under the bot's policy and posts into the bound thread): only under a verified MCP session.
 */
const SESSION_BOUND_BOT_TOOLS = new Set(["render_pdf_template"]);

/** Tools whose policy is bot-scoped and must only be invoked under a verified MCP session identity over HTTP. */
export function isSessionBoundHandsTool(tool: unknown): boolean {
  if (typeof tool !== "string") return false;
  return tool.startsWith("macos_") || SESSION_BOUND_OS_CONTROL_TOOLS.has(tool) || SESSION_BOUND_BOT_TOOLS.has(tool);
}

export type ToolInvokeCallerResolution<T> =
  | { ok: true; input: T }
  | { ok: false; status: number; code: string; error: string };

/**
 * Binds the caller identity of POST /api/tools/invoke.
 * - With an MCP session header: the token must verify, and botId/threadId are forced to the signed
 *   identity (an explicit conflicting botId is rejected as spoofing).
 * - Without it: session-bound Hands tools (macos_*) are refused; other tools keep the legacy direct
 *   localhost desktop/test behaviour.
 */
export function resolveToolInvokeCaller<T extends { tool?: unknown; botId?: unknown; threadId?: unknown }>(
  headers: IncomingHttpHeaders,
  input: T,
): ToolInvokeCallerResolution<T> {
  const raw = headers[MCP_SESSION_HEADER];
  const headerValue = Array.isArray(raw) ? raw[0] : raw;
  if (headerValue !== undefined) {
    const claims = verifyMcpSessionToken(headerValue);
    if (!claims) {
      return { ok: false, status: 401, code: "MCP_SESSION_INVALID", error: "Invalid MCP session token" };
    }
    if (typeof input.botId === "string" && input.botId && input.botId !== claims.botId) {
      return {
        ok: false,
        status: 403,
        code: "CALLER_IDENTITY_MISMATCH",
        error: "botId does not match the MCP session identity",
      };
    }
    if (
      claims.threadId &&
      typeof input.threadId === "string" &&
      input.threadId &&
      input.threadId !== claims.threadId
    ) {
      return {
        ok: false,
        status: 403,
        code: "CALLER_IDENTITY_MISMATCH",
        error: "threadId does not match the MCP session identity",
      };
    }
    const bound = { ...input, botId: claims.botId } as T;
    if (claims.threadId) (bound as { threadId?: unknown }).threadId = claims.threadId;
    return { ok: true, input: bound };
  }
  if (isSessionBoundHandsTool(input.tool)) {
    return {
      ok: false,
      status: 401,
      code: "MCP_SESSION_REQUIRED",
      error: `${String(input.tool)} must be invoked through a session-bound MCP bridge`,
    };
  }
  return { ok: true, input };
}
