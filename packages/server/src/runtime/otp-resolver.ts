import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const OTP_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes

export interface OtpMailCandidate {
  id?: string;
  subject?: string;
  body?: string;
  snippet?: string;
  from?: string;
  timestampMs?: number;
  source?: string;
}

export interface DetectedMailbox {
  kind: "native" | "composio_gmail";
  label: string;
  email?: string;
  accountId?: string;
}

export interface OtpResolverDeps {
  /** Whether the user has permanently enabled auto-OTP reading. */
  isAutoOtpEnabled: () => boolean;
  /** Detect a matching native (mail-hub / store.inbox) or Composio Gmail mailbox. */
  findMatchingMailbox: (hint?: { emailHint?: string; siteName?: string }) => Promise<DetectedMailbox | null>;
  /** Fetch recent email candidates from the detected mailbox (typically last 10 minutes). */
  fetchRecentMessages: (
    mailbox: DetectedMailbox,
    hint?: { emailHint?: string; siteName?: string },
  ) => Promise<OtpMailCandidate[]>;
  /** Optional clock override for deterministic unit testing. */
  now?: () => number;
}

export interface ResolveOtpInput {
  emailHint?: string;
  siteName?: string;
  siteDomain?: string;
  challengeId?: string;
  challengeStartedAt?: number;
  /** One-time approval granted via Tier 2 permission card (does not grant permanent permission). */
  allowOnce?: boolean;
  /** When true, require non-empty full email body text and reject subject/snippet-only matches. */
  requireBody?: boolean;
}

export type OtpResolutionResult =
  | {
      tier: 1;
      status: "auto_filled";
      code: string;
      sourceLabel: string;
      mailbox: DetectedMailbox;
      messageId?: string;
    }
  | {
      tier: 2;
      status: "permission_required";
      otpMode: "otp_permission";
      otpSourceHint: string;
      mailbox: DetectedMailbox;
    }
  | {
      tier: 3;
      status: "manual_required";
      otpMode: "otp_manual";
      reason: "no_mailbox" | "no_code_found" | "ambiguous_codes";
      mailbox?: DetectedMailbox | null;
    };

const OTP_KEYWORD_PATTERN =
  /(verification\s*code|verify\s*code|security\s*code|one[-\s]*time\s*(?:pass)?code|passcode|login\s*code|auth(?:entication)?\s*code|confirm(?:ation)?\s*code|\botp\b|\b2fa\b|\bpin\b|code\s*(?:is|:|：)|验证码|校验码|动态码|安全码|登录码|确认码|一次性密码)/i;

const OTP_DIGIT_GLOBAL = /\b(\d{4,8})\b/g;

function normalizeEmailBodyText(raw: string): string {
  if (!raw || typeof raw !== "string") return "";
  // Strip HTML tags/styles/scripts when an email body is HTML so full-body extraction sees clean text
  const stripped = /<[a-z!/][^>]*>/i.test(raw)
    ? raw
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    : raw;
  return stripped.replace(/\s+/g, " ").trim();
}

export interface ExtractOtpFromEmailOptions {
  /** When true, full email `body` must be present and non-empty; subject/snippet-only matches are rejected. */
  requireBody?: boolean;
}

/**
 * Extracts an OTP code from an email candidate, ALWAYS inspecting full email `body` text first
 * (never relying solely on subject/snippet when full body is present).
 * When `opts.requireBody` is true, rejects candidates whose full `body` is missing or empty,
 * and never returns a code that does not appear in the full body.
 */
export function extractOtpFromEmail(
  msg: OtpMailCandidate,
  opts?: ExtractOtpFromEmailOptions,
): string | null {
  if (!msg || typeof msg !== "object") return null;
  const fullBody = typeof msg.body === "string" ? normalizeEmailBodyText(msg.body) : "";
  const requireBody = opts?.requireBody === true;

  if (requireBody) {
    if (!fullBody) return null;
    const fromBodyDirect = extractOtpCodeFromText(fullBody);
    if (fromBodyDirect) return fromBodyDirect;
    // If verification keyword is in subject/snippet and the code itself is in the full body
    const headerContext = [msg.subject, msg.snippet].filter(Boolean).join(" ");
    if (headerContext && OTP_KEYWORD_PATTERN.test(headerContext)) {
      let m: RegExpExecArray | null;
      OTP_DIGIT_GLOBAL.lastIndex = 0;
      while ((m = OTP_DIGIT_GLOBAL.exec(fullBody)) !== null) {
        const candidate = m[1];
        if (!candidate || /^(19|20)\d{2}$/.test(candidate)) continue;
        return candidate;
      }
    }
    return null;
  }

  // Always inspect full email body first so a full-body code is never missed or shadowed by snippet/subject
  if (fullBody) {
    const fromBody = extractOtpCodeFromText(fullBody);
    if (fromBody) return fromBody;
  }

  const combined = [fullBody, msg.snippet, msg.subject].filter(Boolean).join(" \n ");
  return extractOtpCodeFromText(combined);
}

/**
 * Extracts a 4-8 digit OTP code near verification keywords from a single text block.
 * Avoids false positives (e.g. years like 2026) by requiring proximity to verification keywords.
 */
export function extractOtpCodeFromText(text: string): string | null {
  if (!text || typeof text !== "string") return null;
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return null;

  // Direct keyword-adjacent match first: e.g. "验证码：482910" or "code is 123456"
  const directPatterns = [
    /(?:verification\s*code|verify\s*code|security\s*code|one[-\s]*time\s*(?:pass)?code|passcode|login\s*code|auth(?:entication)?\s*code|confirm(?:ation)?\s*code|\botp\b|\b2fa\b|\bpin\b|验证码|校验码|动态码|安全码|登录码|确认码)[^0-9]{0,24}\b(\d{4,8})\b/i,
    /\b(\d{4,8})\b[^0-9]{0,24}(?:is\s+your\s+(?:verification|security|login|one[-\s]*time|otp)|为您的(?:验证码|校验码|动态码|安全码|登录码)|验证码|校验码)/i,
  ];
  for (const re of directPatterns) {
    const m = normalized.match(re);
    if (m?.[1]) return m[1];
  }

  // Fallback: if the text clearly mentions OTP/verification keywords, pick the digit token closest to the keyword
  const kwMatch = OTP_KEYWORD_PATTERN.exec(normalized);
  if (!kwMatch) return null;
  const kwIndex = kwMatch.index;

  let bestCode: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  let m: RegExpExecArray | null;
  OTP_DIGIT_GLOBAL.lastIndex = 0;
  while ((m = OTP_DIGIT_GLOBAL.exec(normalized)) !== null) {
    const candidate = m[1];
    if (!candidate) continue;
    // Skip obvious calendar years when not directly after a colon
    if (/^(19|20)\d{2}$/.test(candidate)) continue;
    const dist = Math.abs(m.index - kwIndex);
    if (dist <= 120 && dist < bestDist) {
      bestDist = dist;
      bestCode = candidate;
    }
  }
  return bestCode;
}

/**
 * Extracts the most recent valid OTP from a list of email candidates received within the last 10 minutes.
 */
export function extractOtpFromMessages(
  messages: readonly OtpMailCandidate[],
  nowMs: number = Date.now(),
  opts?: ExtractOtpFromEmailOptions,
): { code: string; messageId?: string; source?: string } | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const eligible = messages
    .filter((msg) => {
      if (!msg || typeof msg !== "object") return false;
      if (typeof msg.timestampMs === "number" && Number.isFinite(msg.timestampMs)) {
        const age = nowMs - msg.timestampMs;
        if (age > OTP_MAX_AGE_MS) return false;
        // Allow small clock skew up to 2 minutes in the future
        if (age < -2 * 60 * 1000) return false;
      }
      return true;
    })
    .sort((a, b) => (b.timestampMs ?? 0) - (a.timestampMs ?? 0));

  for (const msg of eligible) {
    const code = extractOtpFromEmail(msg, opts);
    if (code) {
      return {
        code,
        ...(msg.id ? { messageId: msg.id } : {}),
        ...(msg.source ? { source: msg.source } : {}),
      };
    }
  }
  return null;
}

function parseTimestampMs(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const num = Number(raw.trim());
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? num * 1000 : num;
    }
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Normalizes arbitrary Composio Gmail tool payloads into structured OtpMailCandidate items.
 * Replaces the legacy `extractSixDigitOtpFromComposioPayload`.
 */
export function extractOtpCandidatesFromComposioPayload(payload: unknown): OtpMailCandidate[] {
  const out: OtpMailCandidate[] = [];

  const visit = (node: unknown, depth = 0): void => {
    if (depth > 6 || node === null || node === undefined) return;
    if (typeof node === "string") {
      const trimmed = node.trim();
      if (!trimmed) return;
      if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && depth < 4) {
        try {
          visit(JSON.parse(trimmed), depth + 1);
          return;
        } catch {
          // treat as plain text snippet
        }
      }
      out.push({ snippet: trimmed, source: "composio_gmail" });
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 15)) {
        visit(item, depth + 1);
      }
      return;
    }
    if (typeof node === "object") {
      const obj = node as Record<string, unknown>;
      // Check if this object looks like an email message
      const subject = typeof obj.subject === "string" ? obj.subject : undefined;
      const snippet = typeof obj.snippet === "string"
        ? obj.snippet
        : typeof obj.preview === "string"
          ? obj.preview
          : undefined;
      const body =
        typeof obj.messageText === "string"
          ? obj.messageText
          : typeof obj.body === "string"
            ? obj.body
            : typeof obj.bodyText === "string"
              ? obj.bodyText
              : typeof obj.plainBody === "string"
                ? obj.plainBody
                : typeof obj.htmlBody === "string"
                  ? obj.htmlBody
                  : typeof obj.text === "string"
                    ? obj.text
                    : undefined;
      if (subject || snippet || body) {
        const ts =
          parseTimestampMs(obj.timestampMs) ??
          parseTimestampMs(obj.internalDate) ??
          parseTimestampMs(obj.messageTimestamp) ??
          parseTimestampMs(obj.date);
        const id =
          typeof obj.messageId === "string"
            ? obj.messageId
            : typeof obj.id === "string"
              ? obj.id
              : undefined;
        const from =
          typeof obj.sender === "string"
            ? obj.sender
            : typeof obj.from === "string"
              ? obj.from
              : undefined;
        out.push({
          ...(id ? { id } : {}),
          ...(subject ? { subject } : {}),
          ...(snippet ? { snippet } : {}),
          ...(body ? { body } : {}),
          ...(from ? { from } : {}),
          ...(ts !== undefined ? { timestampMs: ts } : {}),
          source: "composio_gmail",
        });
        return;
      }
      for (const key of ["messages", "emails", "items", "data", "result", "content"]) {
        if (key in obj) {
          visit(obj[key], depth + 1);
        }
      }
    }
  };

  visit(payload);
  return out;
}

/**
 * @deprecated prefer resolveBoundOtp
 * 3-Tier OTP Resolution State Machine (delegates through `resolveBoundOtp` + 4-tuple ledger):
 * - Step 0: Detect a matching mailbox (native mail-hub / inbox OR connected Composio Gmail).
 * - Tier 1: Auto-fill if permission is on (or one-time `allowOnce`) and mailbox exists -> fetch bound mail, extract OTP.
 * - Tier 2: Permission request if mailbox exists but permission is off -> emit `otp_permission`.
 * - Tier 3: Manual input if no mailbox exists, ambiguous codes exist, or no code was found -> emit `otp_manual`.
 */
export async function resolveOtp(
  input: ResolveOtpInput,
  deps: OtpResolverDeps,
  ledger?: OtpChallengeLedger,
): Promise<OtpResolutionResult> {
  const nowMs = deps.now ? deps.now() : Date.now();
  const key = buildBoundKeyFromInput(input, nowMs);
  const effectiveLedger =
    ledger ??
    (input.challengeId?.trim()
      ? otpChallengeLedger
      : new OtpChallengeLedger(deps.now ? { now: deps.now } : undefined));

  const bound = await resolveBoundOtp(
    key,
    {
      allowOnce: input.allowOnce,
      siteDomain: input.siteDomain,
      challengeId: key.challengeId,
      challengeStartedAt: key.challengeStartedAt,
      ...(input.requireBody !== undefined ? { requireBody: input.requireBody } : {}),
    },
    deps,
    effectiveLedger,
  );
  return mapBoundOtpResultToResolution(bound, key, effectiveLedger);
}

export const AUTO_OTP_PERMISSION_KV_KEY = "auto_otp_permission_v1";

interface NativeMailHubState {
  accounts?: Array<{ id?: string; email?: string; label?: string; provider?: string }>;
  imapMessages?: Array<{
    id?: string;
    accountId?: string;
    accountEmail?: string;
    from?: string;
    subject?: string;
    plainBody?: string;
    htmlBody?: string;
    timestampMs?: number;
  }>;
}

function readNativeMailHubState(dataDir: string): NativeMailHubState {
  const filePath = path.join(dataDir, "mail-hub", "mail-hub.json");
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as NativeMailHubState;
  } catch {
    return {};
  }
}

export interface StoreLikeForOtp {
  dataDir: string;
  getKv?: <T = unknown>(key: string) => T | null;
  getSnapshot: () => {
    inbox?: Array<{
      id?: string;
      title?: string | null;
      summary?: string | null;
      body?: string | null;
      createdAt?: number;
      source?: string | null;
    }>;
  };
}

export interface ComposioOtpAdapter {
  hasConnectedGmail: () => boolean;
  fetchGmailMessages: (query: string) => Promise<{ ok: boolean; data?: unknown }>;
}

/**
 * Creates production OtpResolverDeps wired to local native mail-hub / store.inbox and Composio Gmail.
 */
export function createStoreOtpResolverDeps(
  store: StoreLikeForOtp,
  composio?: ComposioOtpAdapter,
): OtpResolverDeps {
  return {
    isAutoOtpEnabled: () => {
      try {
        const val = store.getKv?.<{ enabled?: boolean }>(AUTO_OTP_PERMISSION_KV_KEY);
        return val?.enabled === true;
      } catch {
        return false;
      }
    },
    findMatchingMailbox: async (hint) => {
      const emailHintLower = hint?.emailHint?.trim().toLowerCase() ?? "";
      const hub = readNativeMailHubState(store.dataDir);
      const nativeAccounts = Array.isArray(hub.accounts) ? hub.accounts : [];

      // Prefer exact emailHint match in native mail-hub
      if (emailHintLower) {
        const exact = nativeAccounts.find(
          (a) => typeof a.email === "string" && a.email.trim().toLowerCase() === emailHintLower,
        );
        if (exact?.email) {
          return {
            kind: "native",
            label: exact.label ? `${exact.label} (${exact.email})` : exact.email,
            email: exact.email,
            ...(exact.id ? { accountId: exact.id } : {}),
          };
        }
      }

      // Any configured native mail-hub account
      const firstNative = nativeAccounts.find((a) => typeof a.email === "string" && a.email.trim());
      if (firstNative?.email) {
        return {
          kind: "native",
          label: firstNative.label ? `${firstNative.label} (${firstNative.email})` : firstNative.email,
          email: firstNative.email,
          ...(firstNative.id ? { accountId: firstNative.id } : {}),
        };
      }

      // Connected Composio Gmail account
      if (composio?.hasConnectedGmail()) {
        return {
          kind: "composio_gmail",
          label: emailHintLower ? `Gmail (${emailHintLower})` : "Gmail (Composio)",
          ...(emailHintLower ? { email: emailHintLower } : {}),
        };
      }

      // Fallback: check if store.inbox has email-like items
      const snap = store.getSnapshot();
      const hasInboxEmail = Array.isArray(snap.inbox) && snap.inbox.some((item) => item.source === "email" || item.source === "mail");
      if (hasInboxEmail) {
        return {
          kind: "native",
          label: "收件箱",
        };
      }

      return null;
    },
    fetchRecentMessages: async (mailbox, hint) => {
      const candidates: OtpMailCandidate[] = [];

      if (mailbox.kind === "native") {
        const hub = readNativeMailHubState(store.dataDir);
        const imapMsgs = Array.isArray(hub.imapMessages) ? hub.imapMessages : [];
        for (const msg of imapMsgs) {
          if (mailbox.accountId && msg.accountId && msg.accountId !== mailbox.accountId) continue;
          candidates.push({
            id: msg.id,
            subject: msg.subject,
            body: msg.plainBody || msg.htmlBody,
            from: msg.from,
            timestampMs: msg.timestampMs,
            source: "native_mail_hub",
          });
        }
        const snap = store.getSnapshot();
        if (Array.isArray(snap.inbox)) {
          for (const item of snap.inbox) {
            if (item.source && item.source !== "email" && item.source !== "mail") continue;
            candidates.push({
              id: item.id,
              ...(typeof item.title === "string" ? { subject: item.title } : {}),
              ...(typeof item.summary === "string" ? { snippet: item.summary } : {}),
              ...(typeof item.body === "string" ? { body: item.body } : {}),
              timestampMs: item.createdAt,
              source: "store_inbox",
            });
          }
        }
        return candidates;
      }

      if (mailbox.kind === "composio_gmail" && composio) {
        const parts: string[] = [];
        if (hint?.emailHint?.trim()) parts.push(hint.emailHint.trim());
        if (hint?.siteName?.trim()) parts.push(hint.siteName.trim());
        const query = `${parts.join(" ")} newer_than:1d`.trim();
        const res = await composio.fetchGmailMessages(query);
        if (res.ok && res.data !== undefined) {
          return extractOtpCandidatesFromComposioPayload(res.data);
        }
      }

      return candidates;
    },
  };
}

/**
 * @deprecated prefer resolveBoundOtp
 * Synchronous 3-tier OTP resolution at challenge detection time (for synchronous tool dispatch).
 * Delegates through the exact same 4-tuple bound filtering, ambiguity rejection, and ledger as `resolveBoundOtp`.
 */
export function resolveOtpChallengeSync(
  store: StoreLikeForOtp,
  input: ResolveOtpInput,
  opts?: { hasConnectedGmail?: () => boolean; now?: () => number; ledger?: OtpChallengeLedger },
): OtpResolutionResult {
  const nowMs = opts?.now ? opts.now() : Date.now();
  const key = buildBoundKeyFromInput(input, nowMs);
  const effectiveLedger =
    opts?.ledger ??
    (input.challengeId?.trim()
      ? otpChallengeLedger
      : new OtpChallengeLedger(opts?.now ? { now: opts.now } : undefined));
  effectiveLedger.register(key);

  const emailHintLower = key.account.trim().toLowerCase();
  const hub = readNativeMailHubState(store.dataDir);
  const nativeAccounts = Array.isArray(hub.accounts) ? hub.accounts : [];

  let mailbox: DetectedMailbox | null = null;
  if (emailHintLower) {
    const exact = nativeAccounts.find(
      (a) => typeof a.email === "string" && a.email.trim().toLowerCase() === emailHintLower,
    );
    if (exact?.email) {
      mailbox = {
        kind: "native",
        label: exact.label ? `${exact.label} (${exact.email})` : exact.email,
        email: exact.email,
        ...(exact.id ? { accountId: exact.id } : {}),
      };
    }
  }
  if (!mailbox) {
    const firstNative = nativeAccounts.find((a) => typeof a.email === "string" && a.email.trim());
    if (firstNative?.email) {
      mailbox = {
        kind: "native",
        label: firstNative.label ? `${firstNative.label} (${firstNative.email})` : firstNative.email,
        email: firstNative.email,
        ...(firstNative.id ? { accountId: firstNative.id } : {}),
      };
    }
  }
  if (!mailbox && opts?.hasConnectedGmail?.()) {
    mailbox = {
      kind: "composio_gmail",
      label: emailHintLower ? `Gmail (${emailHintLower})` : "Gmail (Composio)",
      ...(emailHintLower ? { email: emailHintLower } : {}),
    };
  }
  if (!mailbox) {
    const snap = store.getSnapshot();
    const hasInboxEmail =
      Array.isArray(snap.inbox) && snap.inbox.some((item) => item.source === "email" || item.source === "mail");
    if (hasInboxEmail) {
      mailbox = { kind: "native", label: "收件箱" };
    }
  }

  if (!mailbox) {
    return mapBoundOtpResultToResolution({ status: "no_mailbox" }, key, effectiveLedger);
  }

  let autoOtpEnabled = false;
  try {
    const val = store.getKv?.<{ enabled?: boolean }>(AUTO_OTP_PERMISSION_KV_KEY);
    autoOtpEnabled = val?.enabled === true;
  } catch {
    autoOtpEnabled = false;
  }
  const permitted = Boolean(input.allowOnce || autoOtpEnabled);

  if (!permitted) {
    return mapBoundOtpResultToResolution(
      {
        status: "permission_required",
        otpSourceHint: mailbox.label,
        mailbox,
      },
      key,
      effectiveLedger,
    );
  }

  if (mailbox.kind === "native") {
    const candidates: OtpMailCandidate[] = [];
    const imapMsgs = Array.isArray(hub.imapMessages) ? hub.imapMessages : [];
    for (const msg of imapMsgs) {
      if (mailbox.accountId && msg.accountId && msg.accountId !== mailbox.accountId) continue;
      candidates.push({
        id: msg.id,
        subject: msg.subject,
        body: msg.plainBody || msg.htmlBody,
        from: msg.from,
        timestampMs: msg.timestampMs,
        source: "native_mail_hub",
      });
    }
    const snap = store.getSnapshot();
    if (Array.isArray(snap.inbox)) {
      for (const item of snap.inbox) {
        if (item.source && item.source !== "email" && item.source !== "mail") continue;
        candidates.push({
          id: item.id,
          ...(typeof item.title === "string" ? { subject: item.title } : {}),
          ...(typeof item.summary === "string" ? { snippet: item.summary } : {}),
          ...(typeof item.body === "string" ? { body: item.body } : {}),
          timestampMs: item.createdAt,
          source: "store_inbox",
        });
      }
    }
    const bound = resolveBoundOtpFromCandidates(key, mailbox, candidates, effectiveLedger, nowMs, {
      requireBody: input.requireBody,
    });
    return mapBoundOtpResultToResolution(bound, key, effectiveLedger);
  }

  const resendAllowed = effectiveLedger.getResendCount(key.challengeId) < OTP_MAX_RESENDS_PER_CHALLENGE;
  return mapBoundOtpResultToResolution(
    {
      status: "no_code_found",
      mailbox,
      resendAllowed,
    },
    key,
    effectiveLedger,
  );
}

/**
 * Async 3-tier OTP resolution at challenge detection time (supports both native mail-hub and Composio Gmail).
 */
export async function resolveOtpChallenge(
  store: StoreLikeForOtp,
  input: ResolveOtpInput,
  composio?: ComposioOtpAdapter,
  ledger?: OtpChallengeLedger,
): Promise<OtpResolutionResult> {
  const deps = createStoreOtpResolverDeps(store, composio);
  return resolveOtp(input, deps, ledger);
}

// ── Track C (Wave 5): 4-tuple bound OTP ledger & server-side opaque ref resolution ──

export interface OtpChallengeKey {
  site: string;
  account: string;
  challengeId: string;
  challengeStartedAt: number;
}

export const OTP_CLOCK_SKEW_MS = 30_000;
export const OTP_MAX_RESENDS_PER_CHALLENGE = 1;

export type BoundOtpResult =
  | { status: "resolved"; otpRefId: string; sourceLabel: string; messageId?: string; mailbox: DetectedMailbox }
  | { status: "ambiguous_ask_human"; candidateCount: number; mailbox: DetectedMailbox }
  | { status: "no_code_found"; mailbox: DetectedMailbox | null; resendAllowed: boolean }
  | { status: "permission_required"; otpSourceHint: string; mailbox: DetectedMailbox }
  | { status: "no_mailbox" };

export interface OtpLedgerDeps {
  now?: () => number;
  idFactory?: () => string;
}

const COMMON_SECOND_LEVEL_TLDS = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);
const SENDER_LOCAL_PART_RE = /^(no[-_.]?reply|donotreply|support|security|notifications?|mailer|info|help|team|service|account|accounts|auth|verify|verification|admin|postmaster|bounce)$/i;
const EMAIL_TOKEN_RE = /\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/gi;
const TO_HEADER_RE = /(?:^|\n)\s*to\s*:\s*([^\n]+)/gi;

function normalizeOtpSite(rawSite: string): { host: string; label: string } {
  const trimmed = (rawSite || "").trim().toLowerCase();
  if (!trimmed) return { host: "", label: "" };
  let host = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      host = new URL(trimmed).hostname.toLowerCase();
    } catch {
      host = trimmed.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    }
  } else {
    host = trimmed.replace(/\/.*$/, "").replace(/:\d+$/, "");
  }
  const parts = host.split(".").filter(Boolean);
  let label = host;
  if (parts.length >= 3 && COMMON_SECOND_LEVEL_TLDS.has(parts[parts.length - 2]!)) {
    label = parts[parts.length - 3]!;
  } else if (parts.length >= 2) {
    label = parts[parts.length - 2]!;
  } else if (parts.length === 1) {
    label = parts[0]!;
  }
  return { host, label };
}

function normalizeOtpAccount(rawAccount: string): string {
  return (rawAccount || "").trim().toLowerCase();
}

function extractEmailsFromString(text: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  EMAIL_TOKEN_RE.lastIndex = 0;
  while ((m = EMAIL_TOKEN_RE.exec(text)) !== null) {
    if (m[1]) out.push(m[1].toLowerCase());
  }
  return out;
}

function extractAccountHints(msg: OtpMailCandidate): string[] {
  const hints = new Set<string>();
  const msgWithTo = msg as OtpMailCandidate & { to?: string };
  if (typeof msgWithTo.to === "string" && msgWithTo.to.trim()) {
    const toEmails = extractEmailsFromString(msgWithTo.to);
    if (toEmails.length > 0) {
      for (const e of toEmails) hints.add(e);
    } else {
      hints.add(msgWithTo.to.trim().toLowerCase());
    }
  }

  const textBody = [msg.snippet, msg.body].filter((v): v is string => typeof v === "string" && v.length > 0).join("\n");
  if (textBody) {
    // Explicit "To:" lines
    let toMatch: RegExpExecArray | null;
    TO_HEADER_RE.lastIndex = 0;
    while ((toMatch = TO_HEADER_RE.exec(textBody)) !== null) {
      const line = toMatch[1] ?? "";
      for (const e of extractEmailsFromString(line)) {
        hints.add(e);
      }
    }

    // Recipient email addresses mentioned in the body (excluding sender address and generic system addresses)
    const fromEmails = new Set(typeof msg.from === "string" ? extractEmailsFromString(msg.from) : []);
    for (const email of extractEmailsFromString(textBody)) {
      if (fromEmails.has(email)) continue;
      const localPart = email.split("@")[0] ?? "";
      if (SENDER_LOCAL_PART_RE.test(localPart)) continue;
      hints.add(email);
    }
  }

  return Array.from(hints);
}

/**
 * Checks whether an email candidate matches the 4-tuple OTP challenge binding:
 * - Requires a finite `timestampMs`
 * - `timestampMs >= challengeStartedAt - OTP_CLOCK_SKEW_MS` and within `OTP_MAX_AGE_MS` of `nowMs`
 * - Site host or primary host label appears in `from`, `subject`, `snippet`, or `body`
 * - If the candidate contains an account hint (`to`, `To:` header, or recipient email in body), it must match `key.account`
 */
export function candidateMatchesBinding(
  msg: OtpMailCandidate,
  key: OtpChallengeKey,
  nowMs: number = Date.now(),
): boolean {
  if (!msg || typeof msg !== "object") return false;
  if (typeof msg.timestampMs !== "number" || !Number.isFinite(msg.timestampMs)) {
    return false;
  }

  // Must be at or after challengeStartedAt (with clock skew tolerance)
  if (msg.timestampMs < key.challengeStartedAt - OTP_CLOCK_SKEW_MS) {
    return false;
  }

  // Must not be older than OTP_MAX_AGE_MS relative to nowMs, nor far in the future
  const age = nowMs - msg.timestampMs;
  if (age > OTP_MAX_AGE_MS || age < -2 * 60 * 1000) {
    return false;
  }

  // Site match in from / subject / snippet / body (strict whenever site is a domain/URL or candidate has a sender)
  const rawSite = (key.site || "").trim();
  const { host, label } = normalizeOtpSite(rawSite);
  if (!host || !label) return false;
  const isDomainOrUrl = /:\/\/|\./.test(rawSite);
  if (isDomainOrUrl || Boolean(msg.from?.trim())) {
    const siteCorpus = [msg.from, msg.subject, msg.snippet, msg.body]
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .join(" ")
      .toLowerCase();
    if (!siteCorpus.includes(host) && !siteCorpus.includes(label)) {
      return false;
    }
  }

  // Account hint match (when present)
  const expectedAccount = normalizeOtpAccount(key.account);
  if (expectedAccount) {
    const hints = extractAccountHints(msg);
    if (hints.length > 0 && !hints.includes(expectedAccount)) {
      return false;
    }
  }

  return true;
}

function buildBoundKeyFromInput(input: ResolveOtpInput, nowMs: number): OtpChallengeKey {
  const site = (input.siteDomain || input.siteName || "").trim();
  const account = (input.emailHint || "").trim();
  const hasChallengeStart =
    typeof input.challengeStartedAt === "number" && Number.isFinite(input.challengeStartedAt);
  const challengeStartedAt = hasChallengeStart
    ? input.challengeStartedAt!
    : nowMs - OTP_MAX_AGE_MS + OTP_CLOCK_SKEW_MS;
  const challengeId =
    input.challengeId?.trim() ||
    `otp_${normalizeOtpSite(site).host || "site"}_${normalizeOtpAccount(account) || "anon"}_${challengeStartedAt}`;
  return {
    site,
    account,
    challengeId,
    challengeStartedAt,
  };
}

function resolveBoundOtpFromCandidates(
  key: OtpChallengeKey,
  mailbox: DetectedMailbox,
  rawCandidates: readonly OtpMailCandidate[],
  ledger: OtpChallengeLedger,
  nowMs?: number,
  opts?: ExtractOtpFromEmailOptions,
): BoundOtpResult {
  const eligible = ledger.filterCandidates(key, rawCandidates, nowMs, opts).filter((item) => {
    if (ledger === otpChallengeLedger) return true;
    if (item.messageId && otpChallengeLedger.isConsumed(key, item.messageId)) return false;
    if (otpChallengeLedger.isConsumed(key, item.code)) return false;
    return true;
  });

  // De-duplicate distinct codes
  const byCode = new Map<string, (typeof eligible)[number]>();
  for (const item of eligible) {
    if (!byCode.has(item.code)) {
      byCode.set(item.code, item);
    }
  }

  if (byCode.size === 0) {
    const resendAllowed = ledger.getResendCount(key.challengeId) < OTP_MAX_RESENDS_PER_CHALLENGE;
    return {
      status: "no_code_found",
      mailbox,
      resendAllowed,
    };
  }

  if (byCode.size > 1) {
    return {
      status: "ambiguous_ask_human",
      candidateCount: byCode.size,
      mailbox,
    };
  }

  const [code, matched] = Array.from(byCode.entries())[0]!;
  const otpRefId = ledger.issueRef(key, code, matched.messageId);
  return {
    status: "resolved",
    otpRefId,
    sourceLabel: mailbox.label,
    ...(matched.messageId ? { messageId: matched.messageId } : {}),
    mailbox,
  };
}

function mapBoundOtpResultToResolution(
  bound: BoundOtpResult,
  key: OtpChallengeKey,
  ledger: OtpChallengeLedger,
): OtpResolutionResult {
  if (bound.status === "no_mailbox") {
    return {
      tier: 3,
      status: "manual_required",
      otpMode: "otp_manual",
      reason: "no_mailbox",
      mailbox: null,
    };
  }
  if (bound.status === "permission_required") {
    return {
      tier: 2,
      status: "permission_required",
      otpMode: "otp_permission",
      otpSourceHint: bound.otpSourceHint,
      mailbox: bound.mailbox,
    };
  }
  if (bound.status === "ambiguous_ask_human") {
    return {
      tier: 3,
      status: "manual_required",
      otpMode: "otp_manual",
      reason: "ambiguous_codes",
      mailbox: bound.mailbox,
    };
  }
  if (bound.status === "resolved") {
    const code = ledger.redeemRef(bound.otpRefId, key);
    if (code) {
      return {
        tier: 1,
        status: "auto_filled",
        code,
        sourceLabel: bound.sourceLabel,
        mailbox: bound.mailbox,
        ...(bound.messageId ? { messageId: bound.messageId } : {}),
      };
    }
    return {
      tier: 3,
      status: "manual_required",
      otpMode: "otp_manual",
      reason: "no_code_found",
      mailbox: bound.mailbox,
    };
  }
  return {
    tier: 3,
    status: "manual_required",
    otpMode: "otp_manual",
    reason: "no_code_found",
    mailbox: bound.mailbox,
  };
}

export type OtpRedeemResult =
  | { ok: true; code: string }
  | { ok: false; reason: "already_consumed" | "not_found" | "expired" | "binding_mismatch" };

export type BrowserOtpRedeemResult =
  | { ok: true; code: string; site: string; challengeId: string }
  | {
      ok: false;
      reason: "invalid_url" | "already_consumed" | "not_found" | "expired" | "domain_mismatch";
    };

function extractExactPageHost(currentPageUrl: string): string | null {
  if (typeof currentPageUrl !== "string") return null;
  const trimmed = currentPageUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return host || null;
  } catch {
    return null;
  }
}

interface StoredOtpRef {
  code: string;
  codeHash: string;
  messageHash?: string;
  site: string;
  account: string;
  challengeId: string;
  messageId?: string;
  issuedAt: number;
}

function hashConsumedKey(site: string, account: string, value: string): string {
  return crypto
    .createHash("sha256")
    .update(`${normalizeOtpSite(site).host}|${normalizeOtpAccount(account)}|${value}`)
    .digest("hex");
}

export class OtpChallengeLedger {
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private readonly challenges = new Map<string, OtpChallengeKey>();
  private readonly consumed = new Set<string>();
  private readonly consumedRefIds = new Set<string>();
  private readonly refs = new Map<string, StoredOtpRef>();
  private readonly activeByIdentity = new Map<string, string>();
  private readonly resendCounts = new Map<string, number>();

  constructor(deps?: OtpLedgerDeps) {
    this.now = deps?.now ?? (() => Date.now());
    this.idFactory = deps?.idFactory ?? (() => `otpref_${crypto.randomBytes(12).toString("hex")}`);
  }

  private reservationKeysFor(challengeId: string, codeHash: string, messageHash?: string): string[] {
    const keys = [`${challengeId}|code|${codeHash}`];
    if (messageHash) keys.push(`${challengeId}|msg|${messageHash}`);
    return keys;
  }

  private clearReservations(refId: string, entry: StoredOtpRef): void {
    for (const rk of this.reservationKeysFor(entry.challengeId, entry.codeHash, entry.messageHash)) {
      if (this.activeByIdentity.get(rk) === refId) {
        this.activeByIdentity.delete(rk);
      }
    }
  }

  private pruneExpiredRefs(nowMs: number = this.now()): void {
    for (const [refId, entry] of this.refs.entries()) {
      if (nowMs - entry.issuedAt > OTP_MAX_AGE_MS) {
        this.refs.delete(refId);
        this.clearReservations(refId, entry);
      }
    }
  }

  register(key: OtpChallengeKey): void {
    if (!this.challenges.has(key.challengeId)) {
      this.challenges.set(key.challengeId, {
        site: normalizeOtpSite(key.site).host || key.site.trim().toLowerCase(),
        account: normalizeOtpAccount(key.account),
        challengeId: key.challengeId,
        challengeStartedAt: key.challengeStartedAt,
      });
    }
  }

  filterCandidates(
    key: OtpChallengeKey,
    msgs: readonly OtpMailCandidate[],
    nowMs?: number,
    opts?: ExtractOtpFromEmailOptions,
  ): Array<{ code: string; messageId?: string; source?: string; timestampMs?: number }> {
    if (!Array.isArray(msgs) || msgs.length === 0) return [];
    const effectiveNow = nowMs ?? this.now();
    const out: Array<{ code: string; messageId?: string; source?: string; timestampMs?: number }> = [];

    for (const msg of msgs) {
      if (!candidateMatchesBinding(msg, key, effectiveNow)) continue;
      const code = extractOtpFromEmail(msg, opts);
      if (!code) continue;
      if (msg.id && this.isConsumed(key, msg.id)) continue;
      if (this.isConsumed(key, code)) continue;
      out.push({
        code,
        ...(msg.id ? { messageId: msg.id } : {}),
        ...(msg.source ? { source: msg.source } : {}),
        ...(typeof msg.timestampMs === "number" ? { timestampMs: msg.timestampMs } : {}),
      });
    }

    return out;
  }

  isConsumed(key: OtpChallengeKey, messageIdOrCode: string): boolean {
    if (!messageIdOrCode) return false;
    return this.consumed.has(hashConsumedKey(key.site, key.account, messageIdOrCode));
  }

  issueRef(key: OtpChallengeKey, code: string, messageId?: string): string {
    const nowMs = this.now();
    this.pruneExpiredRefs(nowMs);
    const normSite = normalizeOtpSite(key.site).host || key.site.trim().toLowerCase();
    const normAccount = normalizeOtpAccount(key.account);
    const codeHash = hashConsumedKey(normSite, normAccount, code);
    const messageHash = messageId ? hashConsumedKey(normSite, normAccount, messageId) : undefined;

    // If underlying code or messageId was already consumed, never issue a redeemable ref.
    if (this.consumed.has(codeHash) || (messageHash && this.consumed.has(messageHash))) {
      const rawId = this.idFactory();
      const exhaustedRefId = rawId.startsWith("otpref_") ? rawId : `otpref_${rawId}`;
      this.consumedRefIds.add(exhaustedRefId);
      return exhaustedRefId;
    }

    // Atomically reserve (challengeId, codeHash/messageHash) so concurrent resolutions share one single-use ref.
    const reservationKeys = this.reservationKeysFor(key.challengeId, codeHash, messageHash);
    for (const rk of reservationKeys) {
      const existingRefId = this.activeByIdentity.get(rk);
      if (existingRefId && this.refs.has(existingRefId)) {
        for (const k of reservationKeys) {
          this.activeByIdentity.set(k, existingRefId);
        }
        return existingRefId;
      }
    }

    const rawId = this.idFactory();
    const otpRefId = rawId.startsWith("otpref_") ? rawId : `otpref_${rawId}`;
    const entry: StoredOtpRef = {
      code,
      codeHash,
      ...(messageHash ? { messageHash } : {}),
      site: normSite,
      account: normAccount,
      challengeId: key.challengeId,
      ...(messageId ? { messageId } : {}),
      issuedAt: nowMs,
    };
    this.refs.set(otpRefId, entry);
    for (const rk of reservationKeys) {
      this.activeByIdentity.set(rk, otpRefId);
    }
    return otpRefId;
  }

  /**
   * Server-side only, called by the browser fill tool.
   * Atomically redeems a single-use ref, marks the underlying code & messageId consumed,
   * and invalidates all equivalent active refs so any second redemption fails with `already_consumed`.
   */
  redeemRefWithStatus(
    otpRefId: string,
    key: Pick<OtpChallengeKey, "site" | "account" | "challengeId">,
  ): OtpRedeemResult {
    const nowMs = this.now();
    if (this.consumedRefIds.has(otpRefId)) {
      return { ok: false, reason: "already_consumed" };
    }

    const entry = this.refs.get(otpRefId);
    if (!entry) {
      return { ok: false, reason: "not_found" };
    }

    if (nowMs - entry.issuedAt > OTP_MAX_AGE_MS) {
      this.refs.delete(otpRefId);
      this.clearReservations(otpRefId, entry);
      return { ok: false, reason: "expired" };
    }

    const reqSite = normalizeOtpSite(key.site).host || key.site.trim().toLowerCase();
    const reqAccount = normalizeOtpAccount(key.account);
    if (
      entry.site !== reqSite ||
      entry.account !== reqAccount ||
      entry.challengeId !== key.challengeId
    ) {
      return { ok: false, reason: "binding_mismatch" };
    }

    // Guard against already-consumed underlying code/messageId
    if (this.consumed.has(entry.codeHash) || (entry.messageHash && this.consumed.has(entry.messageHash))) {
      this.refs.delete(otpRefId);
      this.clearReservations(otpRefId, entry);
      this.consumedRefIds.add(otpRefId);
      return { ok: false, reason: "already_consumed" };
    }

    // Single use: atomically mark consumed and invalidate this ref + all equivalent refs
    this.consumed.add(entry.codeHash);
    if (entry.messageHash) {
      this.consumed.add(entry.messageHash);
    }
    this.refs.delete(otpRefId);
    this.clearReservations(otpRefId, entry);
    this.consumedRefIds.add(otpRefId);

    for (const [otherRefId, otherEntry] of Array.from(this.refs.entries())) {
      if (
        otherEntry.codeHash === entry.codeHash ||
        (entry.messageHash && otherEntry.messageHash === entry.messageHash)
      ) {
        this.refs.delete(otherRefId);
        this.clearReservations(otherRefId, otherEntry);
        this.consumedRefIds.add(otherRefId);
      }
    }

    return { ok: true, code: entry.code };
  }

  /** Server-side only, called by the browser fill tool. Single use: deletes the plaintext and marks it consumed. */
  redeemRef(
    otpRefId: string,
    key: Pick<OtpChallengeKey, "site" | "account" | "challengeId">,
  ): string | null {
    const res = this.redeemRefWithStatus(otpRefId, key);
    return res.ok ? res.code : null;
  }

  /**
   * Server-side browser-fill redemption: verifies exact site domain match against `currentPageUrl`
   * before atomically consuming the single-use OTP ref and returning `{ ok: true, code }`.
   */
  redeemRefForBrowser(otpRefId: string, currentPageUrl: string): BrowserOtpRedeemResult {
    const pageHost = extractExactPageHost(currentPageUrl);
    if (!pageHost) {
      return { ok: false, reason: "invalid_url" };
    }
    const nowMs = this.now();
    if (this.consumedRefIds.has(otpRefId)) {
      return { ok: false, reason: "already_consumed" };
    }
    const entry = this.refs.get(otpRefId);
    if (!entry) {
      return { ok: false, reason: "not_found" };
    }
    if (nowMs - entry.issuedAt > OTP_MAX_AGE_MS) {
      this.refs.delete(otpRefId);
      this.clearReservations(otpRefId, entry);
      return { ok: false, reason: "expired" };
    }
    const boundHost = entry.site.trim().toLowerCase().replace(/\.+$/, "");
    if (!boundHost || pageHost !== boundHost) {
      return { ok: false, reason: "domain_mismatch" };
    }

    const redeemed = this.redeemRefWithStatus(otpRefId, {
      site: entry.site,
      account: entry.account,
      challengeId: entry.challengeId,
    });
    if (!redeemed.ok) {
      return {
        ok: false,
        reason: redeemed.reason === "binding_mismatch" ? "domain_mismatch" : redeemed.reason,
      };
    }
    return {
      ok: true,
      code: redeemed.code,
      site: boundHost,
      challengeId: entry.challengeId,
    };
  }

  requestResend(challengeId: string): { allowed: boolean; count: number } {
    const current = this.resendCounts.get(challengeId) ?? 0;
    if (current >= OTP_MAX_RESENDS_PER_CHALLENGE) {
      return { allowed: false, count: current };
    }
    const next = current + 1;
    this.resendCounts.set(challengeId, next);
    return { allowed: true, count: next };
  }

  getResendCount(challengeId: string): number {
    return this.resendCounts.get(challengeId) ?? 0;
  }
}

export const otpChallengeLedger = new OtpChallengeLedger();

/**
 * Server-side browser-fill helper: verifies exact site domain match against `currentPageUrl`
 * before returning `{ ok: true, code }` strictly to the browser fill layer.
 */
export function redeemOtpRefForBrowser(
  otpRefId: string,
  currentPageUrl: string,
  ledger: OtpChallengeLedger = otpChallengeLedger,
): BrowserOtpRedeemResult {
  return ledger.redeemRefForBrowser(otpRefId, currentPageUrl);
}

export async function resolveBoundOtp(
  key: OtpChallengeKey,
  input: Omit<ResolveOtpInput, "siteName" | "emailHint">,
  deps: OtpResolverDeps,
  ledger: OtpChallengeLedger = otpChallengeLedger,
): Promise<BoundOtpResult> {
  ledger.register(key);

  const hint = {
    ...(key.account.trim() ? { emailHint: key.account.trim() } : {}),
    ...(key.site.trim() ? { siteName: key.site.trim() } : {}),
  };

  const mailbox = await deps.findMatchingMailbox(hint);
  if (!mailbox) {
    return { status: "no_mailbox" };
  }

  const permitted = Boolean(input.allowOnce || deps.isAutoOtpEnabled());
  if (!permitted) {
    return {
      status: "permission_required",
      otpSourceHint: mailbox.label,
      mailbox,
    };
  }

  const nowMs = deps.now ? deps.now() : undefined;
  const rawCandidates = await deps.fetchRecentMessages(mailbox, hint);
  return resolveBoundOtpFromCandidates(key, mailbox, rawCandidates, ledger, nowMs, {
    requireBody: input.requireBody,
  });
}
