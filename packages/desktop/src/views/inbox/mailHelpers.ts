/**
 * Pure mail normalization, self-attribution, subject grouping, and quoted-reply
 * parsing helpers for ChatMailShell.
 */

export const PERSONAL_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "qq.com",
  "foxmail.com",
  "163.com",
  "126.com",
  "yeah.net",
  "sina.com",
  "sohu.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "proton.me",
  "protonmail.com",
  "fastmail.com",
]);

export function parseSender(raw: string): { name: string; email: string } {
  const trimmed = (raw || "").trim();
  const angle = trimmed.match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
  if (angle) {
    const name = angle[1]!.replace(/^["']|["']$/g, "").trim();
    const email = angle[2]!.trim().toLowerCase();
    return { name: name || email.split("@")[0] || email, email };
  }
  const bare = trimmed.replace(/^<|>$/g, "").trim();
  if (bare.includes("@")) {
    return { name: bare.split("@")[0] || bare, email: bare.toLowerCase() };
  }
  return { name: bare || "未知发件人", email: bare.toLowerCase() };
}

/** Parse a comma-separated recipient header (e.g. `To: "Alice" <a@x.com>, b@y.com`) */
export function parseRecipientList(raw: string): Array<{ name: string; email: string }> {
  if (!raw || !raw.trim()) return [];
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"' && raw[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === "<") {
      angleDepth++;
      current += ch;
    } else if (!inQuotes && ch === ">" && angleDepth > 0) {
      angleDepth--;
      current += ch;
    } else if (!inQuotes && angleDepth === 0 && (ch === "," || ch === ";")) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts
    .map((p) => parseSender(p))
    .filter((entry) => entry.email.includes("@"));
}

export function extractEmailAddressesFromText(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.includes("@")) return [];
  const matches = raw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
  if (!matches) return [];
  return matches.map((m) => m.trim().toLowerCase());
}

export function extractRootDomain(email: string): string | null {
  const host = (email.split("@")[1] || "").trim().toLowerCase();
  if (!host || !host.includes(".")) return null;
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  const last2 = parts.slice(-2).join(".");
  if (/^(co|com|org|net|edu|gov)\.(uk|jp|cn|au|hk|sg|tw|kr|in)$/.test(last2) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return last2;
}

export function resolveBrandSlugFromEmail(email: string): string | null {
  const host = (email.split("@")[1] || "").toLowerCase();
  if (!host) return null;
  if (host.includes("github")) return "github";
  if (host.includes("stripe")) return "stripe";
  if (host.includes("apple")) return "apple";
  if (host.includes("linear")) return "linear";
  if (host.includes("openai")) return "chatgpt";
  if (host.includes("anthropic")) return "claude";
  if (host.includes("notion")) return "notion";
  if (host.includes("figma")) return "figma";
  if (host.includes("vercel")) return "vercel";
  if (host.includes("cloudflare")) return "cloudflare";
  if (host.includes("slack")) return "slack";
  if (host.includes("discord")) return "discord";
  if (host.includes("supabase")) return "supabase";
  if (host.includes("dribbble")) return "dribbble";
  if (host.includes("godaddy")) return "godaddy";
  if (host.includes("zoom.us") || host.includes("zoom.com")) return "zoom";
  if (host.includes("pinterest")) return "pinterest";
  if (host.includes("binance")) return "binance";
  if (host.includes("paypal")) return "paypal";
  if (host.includes("wise.com")) return "wise";
  if (host.includes("shopify")) return "shopify";
  if (host.includes("amazon") || host.includes("aws")) return "amazon";
  if (host.includes("linkedin")) return "linkedin";
  if (host.includes("reddit")) return "reddit";
  if (host.includes("medium.com")) return "medium";
  if (host.includes("substack")) return "substack";
  if (host.includes("dropbox")) return "dropbox";
  if (host.includes("gitlab")) return "gitlab";
  if (host.includes("netlify")) return "netlify";
  if (host.includes("postman")) return "postman";
  if (host.includes("mongodb")) return "mongodb";
  if (host.includes("docker")) return "docker";
  if (host.includes("sentry")) return "sentry";
  if (host.includes("cursor")) return "cursor";
  if (host.includes("resend")) return "resend";
  if (host.includes("twilio") || host.includes("sendgrid")) return "twilio";
  if (host.includes("youtube")) return "youtube";
  if (host.includes("spotify")) return "spotify";
  if (host.includes("netflix")) return "netflix";
  if (host.includes("airbnb")) return "airbnb";
  if (host.includes("uber")) return "uber";
  if (host.includes("telegram")) return "telegram";
  if (host.includes("whatsapp")) return "whatsapp";
  if (host.includes("x.com") || host.includes("twitter")) return "x";
  if (host.includes("google") && !host.includes("gmail")) return "google";
  return null;
}

const BRAND_DISPLAY_NAMES: Record<string, string> = {
  github: "GitHub",
  stripe: "Stripe",
  apple: "Apple",
  linear: "Linear",
  chatgpt: "OpenAI",
  claude: "Anthropic",
  notion: "Notion",
  figma: "Figma",
  vercel: "Vercel",
  cloudflare: "Cloudflare",
  slack: "Slack",
  discord: "Discord",
  supabase: "Supabase",
  dribbble: "Dribbble",
  godaddy: "GoDaddy",
  zoom: "Zoom",
  pinterest: "Pinterest",
  binance: "Binance",
  paypal: "PayPal",
  wise: "Wise",
  shopify: "Shopify",
  amazon: "Amazon",
  linkedin: "LinkedIn",
  reddit: "Reddit",
  medium: "Medium",
  substack: "Substack",
  dropbox: "Dropbox",
  gitlab: "GitLab",
  netlify: "Netlify",
  postman: "Postman",
  mongodb: "MongoDB",
  docker: "Docker",
  sentry: "Sentry",
  cursor: "Cursor",
  resend: "Resend",
  twilio: "Twilio",
  youtube: "YouTube",
  spotify: "Spotify",
  netflix: "Netflix",
  airbnb: "Airbnb",
  uber: "Uber",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  x: "X",
  google: "Google",
};

const PLATFORM_NOTIFICATION_LOCAL_RE =
  /^(?:notifications?|notify|no[-_.]?reply|do[-_.]?not[-_.]?reply|automated|mailer[-_.]?daemon|alerts?|ci|builds?|bot)(?:[-+.].*)?$/i;

const AUTOMATED_TOKEN_LOCAL_RE =
  /^(no-?reply|donotreply|do-not-reply|bounce|notifications?)[-+][a-z0-9_.-]{6,}$/i;

/**
 * Precision conversation key normalizer for email senders/recipients:
 * - NEVER merges personal/public mail domains (gmail.com, outlook.com, icloud.com, qq.com, etc.).
 * - NEVER merges distinct functional prefixes (service@, business@, support@, billing@, security@, team@).
 * - ONLY strips dynamic one-time random tokens embedded in automated local parts
 *   (e.g. `no-reply-19vBU7kBMzZ1bjAIZD2WOw@mail.anthropic.com` -> `no-reply@mail.anthropic.com`,
 *   `noreply+abc123def@foo.com` -> `no-reply@foo.com`).
 */
export function normalizeConversationEmailKey(email: string): string {
  const trimmed = (email || "").trim().toLowerCase();
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return trimmed;

  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const rootDomain = extractRootDomain(trimmed);

  // Never merge personal/public mail domains
  if (PERSONAL_MAIL_DOMAINS.has(domain) || (rootDomain && PERSONAL_MAIL_DOMAINS.has(rootDomain))) {
    return trimmed;
  }

  const tokenMatch = local.match(AUTOMATED_TOKEN_LOCAL_RE);
  if (!tokenMatch) {
    return trimmed;
  }

  const rawPrefix = tokenMatch[1]!.toLowerCase();
  const normalizedPrefix =
    rawPrefix === "noreply" || rawPrefix === "no-reply"
      ? "no-reply"
      : rawPrefix === "donotreply" || rawPrefix === "do-not-reply"
        ? "do-not-reply"
        : rawPrefix;

  return `${normalizedPrefix}@${domain}`;
}

export function isPlatformNotificationAddress(email: string): boolean {
  const local = (email.split("@")[0] || "").trim();
  return Boolean(local && PLATFORM_NOTIFICATION_LOCAL_RE.test(local));
}

/**
 * When `fromEmail` is a platform notification address (e.g. `notifications@github.com`
 * with `From: "Jasper Rowe" <notifications@github.com>`), normalize the display name
 * to the brand name (e.g. `GitHub`) instead of the user's own name.
 */
export function normalizePlatformSenderName(fromEmail: string, rawName: string): string {
  const email = (fromEmail || "").trim().toLowerCase();
  const fallback = (rawName || "").trim() || email.split("@")[0] || email || "未知发件人";
  if (!email.includes("@")) return fallback;

  if (isPlatformNotificationAddress(email)) {
    const slug = resolveBrandSlugFromEmail(email);
    if (slug) {
      if (slug === "amazon" && email.includes("aws")) return "AWS";
      const brandName = BRAND_DISPLAY_NAMES[slug];
      if (brandName) return brandName;
    }
    const host = (email.split("@")[1] || "").toLowerCase();
    if (host.includes("google.com") || host.includes("accounts.google.com")) return "Google";
  }

  return fallback;
}

/**
 * Normalize an email subject for conversation grouping:
 * strips `Re:`, `Fwd:`, `Fw:`, `回复:`, `转发:` prefixes and `[ thread::... ]` tags.
 */
export function normalizeSubjectForGrouping(subject: string): string {
  if (!subject) return "";
  let s = subject.replace(/\[\s*thread::[^\]]*\]/gi, " ");
  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s.replace(/^\s*(?:re|fwd|fw|回复|转发)\s*[:：]\s*/i, "");
  }
  s = s.replace(/\s+/g, " ").trim().toLowerCase();
  if (!s || s === "(无主题)" || s === "(no subject)") return "";
  return s;
}

/**
 * Split plain-text email body into main reply content and folded quoted history.
 * Detects `On ... wrote:`, `... 写道：`, `-----Original Message-----`,
 * `From: ... Sent:/Date: ...`, and consecutive `>` quoted lines.
 */
export function splitQuotedReplyPlainText(cleanedPlain: string): {
  mainText: string;
  quotedText: string;
} {
  if (!cleanedPlain) return { mainText: "", quotedText: "" };

  const patterns: RegExp[] = [
    // English "On Tue, Dec 10, 2026 at 3:14 PM Foo <bar@baz.com> wrote:" (optionally wrapped across 2 lines)
    /(?:^|\n)[ \t]*On\s+[^\n]{6,140}(?:\n[^\n]{1,100})?\s+wrote[:：][ \t]*(?:\n|$)/i,
    // Chinese or generic "<author/date> 写道：" / "wrote:"
    /(?:^|\n)[ \t]*[^\n]{2,120}(?:写道[:：]|wrote[:：])[ \t]*(?:\n|$)/i,
    // Original / Forwarded message separators
    /(?:^|\n)[ \t]*-{2,}\s*(?:Original Message|Forwarded message|原始邮件|转发邮件)\s*-{2,}/i,
    // Outlook / Apple Mail header blocks ("From: ... \n Sent:/Date: ...")
    /(?:^|\n)[ \t]*(?:From|发件人)[:：][^\n]+\n[ \t]*(?:Sent|Date|发送时间|日期)[:：][^\n]+/i,
    // Consecutive ">" quoted lines (2+ lines)
    /(?:^|\n)[ \t]*>[ \t]?[^\n]*(?:\n[ \t]*>[ \t]?[^\n]*)+/,
    // Single ">" quoted line separated by a blank line
    /(?:^|\n)\n[ \t]*>[ \t]?[^\n]*/,
  ];

  let earliestIndex = -1;
  for (const re of patterns) {
    const match = re.exec(cleanedPlain);
    if (match && match.index !== undefined) {
      const candidateIndex = match.index;
      const before = cleanedPlain.slice(0, candidateIndex).trim();
      if (before.length > 0 && (earliestIndex === -1 || candidateIndex < earliestIndex)) {
        earliestIndex = candidateIndex;
      }
    }
  }

  if (earliestIndex > 0) {
    return {
      mainText: cleanedPlain.slice(0, earliestIndex).trim(),
      quotedText: cleanedPlain.slice(earliestIndex).trim(),
    };
  }

  return { mainText: cleanedPlain, quotedText: "" };
}
