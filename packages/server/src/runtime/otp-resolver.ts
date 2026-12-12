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
  /** One-time approval granted via Tier 2 permission card (does not grant permanent permission). */
  allowOnce?: boolean;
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
      reason: "no_mailbox" | "no_code_found";
      mailbox?: DetectedMailbox | null;
    };

const OTP_KEYWORD_PATTERN =
  /(verification\s*code|verify\s*code|security\s*code|one[-\s]*time\s*(?:pass)?code|passcode|login\s*code|auth(?:entication)?\s*code|confirm(?:ation)?\s*code|\botp\b|\b2fa\b|\bpin\b|code\s*(?:is|:|：)|验证码|校验码|动态码|安全码|登录码|确认码|一次性密码)/i;

const OTP_DIGIT_GLOBAL = /\b(\d{4,8})\b/g;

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
    const combined = [msg.subject, msg.snippet, msg.body].filter(Boolean).join(" \n ");
    const code = extractOtpCodeFromText(combined);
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
 * 3-Tier OTP Resolution State Machine:
 * - Step 0: Detect a matching mailbox (native mail-hub / inbox OR connected Composio Gmail).
 * - Tier 1: Auto-fill if permission is on (or one-time `allowOnce`) and mailbox exists -> fetch last 10m mail, extract OTP.
 * - Tier 2: Permission request if mailbox exists but permission is off -> emit `otp_permission`.
 * - Tier 3: Manual input if no mailbox exists or no code was found -> emit `otp_manual`.
 */
export async function resolveOtp(
  input: ResolveOtpInput,
  deps: OtpResolverDeps,
): Promise<OtpResolutionResult> {
  const hint = {
    ...(input.emailHint?.trim() ? { emailHint: input.emailHint.trim() } : {}),
    ...(input.siteName?.trim() ? { siteName: input.siteName.trim() } : {}),
  };

  // Step 0: find matching mailbox
  const mailbox = await deps.findMatchingMailbox(hint);
  if (!mailbox) {
    return {
      tier: 3,
      status: "manual_required",
      otpMode: "otp_manual",
      reason: "no_mailbox",
      mailbox: null,
    };
  }

  const permitted = Boolean(input.allowOnce || deps.isAutoOtpEnabled());

  // Tier 2: mailbox exists but permission is off
  if (!permitted) {
    return {
      tier: 2,
      status: "permission_required",
      otpMode: "otp_permission",
      otpSourceHint: mailbox.label,
      mailbox,
    };
  }

  // Tier 1: auto-fill from last 10 minutes of mail
  const nowMs = deps.now ? deps.now() : Date.now();
  const candidates = await deps.fetchRecentMessages(mailbox, hint);
  const extracted = extractOtpFromMessages(candidates, nowMs);
  if (extracted) {
    return {
      tier: 1,
      status: "auto_filled",
      code: extracted.code,
      sourceLabel: mailbox.label,
      mailbox,
      ...(extracted.messageId ? { messageId: extracted.messageId } : {}),
    };
  }

  // Fallback to Tier 3 when no code is found in recent messages
  return {
    tier: 3,
    status: "manual_required",
    otpMode: "otp_manual",
    reason: "no_code_found",
    mailbox,
  };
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
 * Synchronous 3-tier OTP resolution at challenge detection time (for synchronous tool dispatch).
 * Supports native mail-hub / store.inbox for Tier 1 auto-fill, and detects connected Composio Gmail for Tier 2.
 */
export function resolveOtpChallengeSync(
  store: StoreLikeForOtp,
  input: ResolveOtpInput,
  opts?: { hasConnectedGmail?: () => boolean; now?: () => number },
): OtpResolutionResult {
  const emailHintLower = input.emailHint?.trim().toLowerCase() ?? "";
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
    return {
      tier: 3,
      status: "manual_required",
      otpMode: "otp_manual",
      reason: "no_mailbox",
      mailbox: null,
    };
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
    return {
      tier: 2,
      status: "permission_required",
      otpMode: "otp_permission",
      otpSourceHint: mailbox.label,
      mailbox,
    };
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
    const nowMs = opts?.now ? opts.now() : Date.now();
    const extracted = extractOtpFromMessages(candidates, nowMs);
    if (extracted) {
      return {
        tier: 1,
        status: "auto_filled",
        code: extracted.code,
        sourceLabel: mailbox.label,
        mailbox,
        ...(extracted.messageId ? { messageId: extracted.messageId } : {}),
      };
    }
  }

  return {
    tier: 3,
    status: "manual_required",
    otpMode: "otp_manual",
    reason: "no_code_found",
    mailbox,
  };
}

/**
 * Async 3-tier OTP resolution at challenge detection time (supports both native mail-hub and Composio Gmail).
 */
export async function resolveOtpChallenge(
  store: StoreLikeForOtp,
  input: ResolveOtpInput,
  composio?: ComposioOtpAdapter,
): Promise<OtpResolutionResult> {
  const deps = createStoreOtpResolverDeps(store, composio);
  return resolveOtp(input, deps);
}
