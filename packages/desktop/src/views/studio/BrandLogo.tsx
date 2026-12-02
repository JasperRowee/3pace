import type { ReactNode } from "react";
import * as simpleIcons from "simple-icons";
import type { SimpleIcon } from "simple-icons";

function normalizeSlug(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isSimpleIcon(val: unknown): val is SimpleIcon {
  return (
    Boolean(val) &&
    typeof val === "object" &&
    "path" in (val as Record<string, unknown>) &&
    "hex" in (val as Record<string, unknown>) &&
    typeof (val as SimpleIcon).path === "string" &&
    typeof (val as SimpleIcon).hex === "string"
  );
}

/** Build a fast lookup index across the entire simple-icons catalog once at module load. */
const DYNAMIC_SIMPLE_ICONS: Map<string, SimpleIcon> = (() => {
  const map = new Map<string, SimpleIcon>();
  for (const [exportKey, val] of Object.entries(simpleIcons)) {
    if (!isSimpleIcon(val)) continue;
    if (val.slug) {
      map.set(normalizeSlug(val.slug), val);
    }
    if (exportKey.startsWith("si") && exportKey.length > 2) {
      map.set(normalizeSlug(exportKey.slice(2)), val);
    }
    if (val.title) {
      map.set(normalizeSlug(val.title), val);
    }
  }
  return map;
})();

const SLUG_TO_SIMPLE_ICON_KEY: Record<string, string> = {
  gmail: "gmail",
  googlecalendar: "googlecalendar",
  gcal: "googlecalendar",
  googlesheets: "googlesheets",
  gsheets: "googlesheets",
  googledocs: "googledocs",
  gdocs: "googledocs",
  googledrive: "googledrive",
  gdrive: "googledrive",
  googleslides: "googleslides",
  gslides: "googleslides",
  googlemeet: "googlemeet",
  gmeet: "googlemeet",
  googletasks: "googletasks",
  googlephotos: "googlephotos",
  googleanalytics: "googleanalytics",
  googlemaps: "googlemaps",
  bigquery: "googlebigquery",
  googlebigquery: "googlebigquery",
  youtube: "youtube",
  github: "github",
  gitlab: "gitlab",
  bitbucket: "bitbucket",
  linear: "linear",
  jira: "jira",
  figma: "figma",
  sentry: "sentry",
  posthog: "posthog",
  vercel: "vercel",
  netlify: "netlify",
  render: "render",
  railway: "railway",
  pagerduty: "pagerduty",
  datadog: "datadog",
  newrelic: "newrelic",
  circleci: "circleci",
  webflow: "webflow",
  canva: "canva",
  cloudflare: "cloudflare",
  supabase: "supabase",
  postgres: "postgresql",
  postgresql: "postgresql",
  mysql: "mysql",
  mongodb: "mongodb",
  redis: "redis",
  upstash: "upstash",
  snowflake: "snowflake",
  docker: "docker",
  kubernetes: "kubernetes",
  alibabacloud: "alibabacloud",
  aliyun: "alibabacloud",
  slack: "slack",
  discord: "discord",
  telegram: "telegram",
  whatsapp: "whatsapp",
  twitter: "x",
  x: "x",
  reddit: "reddit",
  linkedin: "linkedin",
  instagram: "instagram",
  tiktok: "tiktok",
  threads: "threads",
  zoom: "zoom",
  intercom: "intercom",
  stripe: "stripe",
  shopify: "shopify",
  hubspot: "hubspot",
  salesforce: "salesforce",
  quickbooks: "quickbooks",
  xero: "xero",
  zendesk: "zendesk",
  mailchimp: "mailchimp",
  resend: "resend",
  paypal: "paypal",
  binance: "binance",
  notion: "notion",
  obsidian: "obsidian",
  raycast: "raycast",
  airtable: "airtable",
  dropbox: "dropbox",
  box: "box",
  asana: "asana",
  trello: "trello",
  clickup: "clickup",
  todoist: "todoist",
  coda: "coda",
  confluence: "confluence",
  miro: "miro",
  calendly: "calendly",
  zapier: "zapier",
  perplexityai: "perplexity",
  perplexity: "perplexity",
  wechat: "wechat",
  apple: "apple",
  macos: "apple",
  shortcuts: "apple",
  applecalendar: "apple",
  applereminders: "apple",
  applenotes: "apple",
  applemail: "apple",
};

function resolveAuthenticHex(rawHex: string): string {
  const clean = rawHex.replace(/^#/, "").trim().toUpperCase();
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (luminance > 0.91) {
        return "#111315";
      }
    }
  }
  return `#${clean || "111315"}`;
}

function resolveSimpleIcon(rawSlug: string): SimpleIcon | null {
  const norm = normalizeSlug(rawSlug);
  if (!norm) return null;
  const mappedKey = SLUG_TO_SIMPLE_ICON_KEY[norm];
  if (mappedKey) {
    const found = DYNAMIC_SIMPLE_ICONS.get(normalizeSlug(mappedKey));
    if (found) return found;
  }
  if (norm.startsWith("apple")) {
    const apple = DYNAMIC_SIMPLE_ICONS.get("apple");
    if (apple) return apple;
  }
  return DYNAMIC_SIMPLE_ICONS.get(norm) ?? null;
}

/** Official crisp multi-color SVGs for flagship suites & Chinese/Enterprise platforms. */
function renderOfficialMultiColorSvg(rawSlug: string): ReactNode | null {
  const norm = normalizeSlug(rawSlug);

  // Official Multi-Color Gmail
  if (norm === "gmail") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#4285F4" d="M2 6.25V18.5c0 .97.78 1.75 1.75 1.75H6V9.85L2 6.85v-.6Z" />
        <path fill="#34A853" d="M18 9.85v10.4h2.25c.97 0 1.75-.78 1.75-1.75V6.25v.6l-4 3Z" />
        <path fill="#FBBC04" d="M18 4.75v5.1l4-3v-1.6c0-1.45-1.65-2.28-2.8-1.4L18 4.75Z" />
        <path fill="#EA4335" d="M6 9.85v-5.1l6 4.5 6-4.5v5.1l-6 4.5-6-4.5Z" />
        <path fill="#C5221F" d="M2 5.25v1.6l4 3v-5.1L4.8 3.85C3.65 2.97 2 3.8 2 5.25Z" />
      </svg>
    );
  }

  // Official Multi-Color Google Drive
  if (norm === "googledrive" || norm === "gdrive") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#0066DA" d="M3.7 16.65l1.95 3.38c.38.66 1.08 1.07 1.84 1.07h3.88l-1.94-4.45H3.7Z" />
        <path fill="#00AC47" d="M12 3.4L8.15 3.4c-.76 0-1.46.41-1.84 1.07L2.12 11.73l3.82 4.92 6.06-10.5V3.4Z" />
        <path fill="#EA4335" d="M20.3 16.65h-5.73l-1.94 4.45h3.88c.76 0 1.46-.41 1.84-1.07l1.95-3.38Z" />
        <path fill="#00832D" d="M12 6.15L9.43 10.6l2.57 4.45 2.57-4.45L12 6.15Z" />
        <path fill="#2684FC" d="M9.43 16.65h5.14l3.55-3.32-3.55-2.73H9.43l-3.49 6.05h3.49Z" />
        <path fill="#FFBA00" d="M17.69 4.47c-.38-.66-1.08-1.07-1.84-1.07H12v2.75l6.06 10.5 3.82-4.92-4.19-7.26Z" />
      </svg>
    );
  }

  // Official Multi-Color Google Calendar
  if (norm === "googlecalendar" || norm === "gcal") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#4285F4" d="M18 4H6a2 2 0 0 0-2 2v12l4 2h10l2-4V6a2 2 0 0 0-2-2Z" />
        <path fill="#34A853" d="M16 20H6a2 2 0 0 1-2-2v-2h12v4Z" />
        <path fill="#FBBC04" d="M20 16h-4V6h4v10Z" />
        <path fill="#EA4335" d="M16 20l4-4h-4v4Z" />
        <rect x="7" y="7" width="10" height="10" rx="1.2" fill="#FFFFFF" />
        <text
          x="12"
          y="14.7"
          textAnchor="middle"
          fill="#1A73E8"
          fontSize="7.4"
          fontWeight="700"
          fontFamily="-apple-system, BlinkMacSystemFont, sans-serif"
        >
          31
        </text>
      </svg>
    );
  }

  // Official Google Docs
  if (norm === "googledocs" || norm === "gdocs") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#4285F4" d="M6 2.5h8.5L19.5 7.5V19.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z" />
        <path fill="#A1C2FA" d="M14.5 2.5V7.5h5L14.5 2.5Z" />
        <rect x="7.5" y="10.5" width="9" height="1.4" rx="0.7" fill="#FFFFFF" />
        <rect x="7.5" y="13.5" width="9" height="1.4" rx="0.7" fill="#FFFFFF" />
        <rect x="7.5" y="16.5" width="6" height="1.4" rx="0.7" fill="#FFFFFF" />
      </svg>
    );
  }

  // Official Google Sheets
  if (norm === "googlesheets" || norm === "gsheets") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#0F9D58" d="M6 2.5h8.5L19.5 7.5V19.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z" />
        <path fill="#87CEAC" d="M14.5 2.5V7.5h5L14.5 2.5Z" />
        <rect x="7.5" y="10.5" width="9" height="7" rx="0.8" stroke="#FFFFFF" strokeWidth="1.35" />
        <line x1="7.5" y1="14" x2="16.5" y2="14" stroke="#FFFFFF" strokeWidth="1.2" />
        <line x1="11.5" y1="10.5" x2="11.5" y2="17.5" stroke="#FFFFFF" strokeWidth="1.2" />
      </svg>
    );
  }

  // Official Google Slides
  if (norm === "googleslides" || norm === "gslides") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#F4B400" d="M6 2.5h8.5L19.5 7.5V19.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z" />
        <path fill="#FADA80" d="M14.5 2.5V7.5h5L14.5 2.5Z" />
        <rect x="7.5" y="11" width="9" height="6" rx="0.9" stroke="#FFFFFF" strokeWidth="1.5" />
      </svg>
    );
  }

  // Official Google Meet
  if (norm === "googlemeet" || norm === "gmeet") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#00832D" d="M14.2 12l2.6 2.95v-5.9L14.2 12Z" />
        <path fill="#0066DA" d="M3 15.8v2.45C3 19.22 3.78 20 4.75 20h3.05v-4.2H3Z" />
        <path fill="#E94235" d="M7.8 4L3 8.8h4.8V4Z" />
        <path fill="#2684FC" d="M7.8 8.8H3v7h4.8v-7Z" />
        <path fill="#00AC47" d="M20.15 5.95L16.8 8.7V15.3l3.35 2.75c.55.45 1.35.06 1.35-.65V6.6c0-.71-.8-1.1-1.35-.65ZM14.8 12v-3.2H7.8v7h7V12Z" />
        <path fill="#FFBA00" d="M14.8 4H7.8v4.8h7V12l2-1.65V5.75C16.8 4.78 16.02 4 15.05 4h-.25Z" />
      </svg>
    );
  }

  // Official Multi-Color Slack
  if (norm === "slack") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#E01E5A"
          d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z"
        />
        <path
          fill="#36C5F0"
          d="M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z"
        />
        <path
          fill="#2EB67D"
          d="M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z"
        />
        <path
          fill="#ECB22E"
          d="M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"
        />
      </svg>
    );
  }

  // Official 5-Color Figma
  if (norm === "figma") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#F24E1E" d="M8.5 2h3.5v7H8.5a3.5 3.5 0 1 1 0-7Z" />
        <path fill="#FF7262" d="M12 2h3.5a3.5 3.5 0 1 1 0 7H12V2Z" />
        <path fill="#A259FF" d="M8.5 9h3.5v7H8.5a3.5 3.5 0 1 1 0-7Z" />
        <path fill="#1ABCFE" d="M15.5 9a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z" />
        <path fill="#0ACF83" d="M8.5 16H12v3.5a3.5 3.5 0 1 1-3.5-3.5Z" />
      </svg>
    );
  }

  // Official Feishu / Lark (#00D6B9 / #3370FF)
  if (norm === "lark" || norm === "feishu") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#00D6B9"
          d="M3.6 4.4c4.35.15 8.52 2.28 11.12 5.77L9.35 14.4C6.12 11.98 4.02 8.38 3.6 4.4Z"
        />
        <path
          fill="#3370FF"
          d="M21.2 6.85c-2.62 5.72-7.55 10.12-13.68 11.78-1.92.52-3.52-.92-3.12-2.78l.55-2.55 6.45-4.82c3.28-2.45 6.62-2.62 9.8-1.63Z"
        />
        <path
          fill="#1456F0"
          d="M9.35 14.4l5.37-4.23c.65.87 1.18 1.82 1.56 2.84l-5.06 3.78c-.68-.72-1.31-1.52-1.87-2.39Z"
        />
      </svg>
    );
  }

  // Official DingTalk (#0089FF)
  if (norm === "dingtalk" || norm === "dingding" || norm === "aliwork") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#0089FF"
          d="M19.8 6.9c.34-.38.08-.98-.43-1.02-3.78-.31-8.98-2.02-12.52-3.42-.58-.23-1.15.32-.95.92.86 2.58 2.52 5.42 5.14 7.05l-4.24-.62c-.52-.08-.88.48-.58.91 1.48 2.13 3.65 3.63 6.28 4.24l-2.32 4.62c-.22.44.28.88.68.58l8.84-6.58c.46-.34.25-1.07-.32-1.12l-2.96-.25 3.38-5.31Z"
        />
      </svg>
    );
  }

  // Official WeCom / Enterprise WeChat (#2BAD13 / #267EF0)
  if (norm === "wecom" || norm === "wework" || norm === "wxwork" || norm === "enterprisewechat") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#267EF0"
          d="M9.6 3.5c-4.3 0-7.8 2.95-7.8 6.6 0 2.08 1.14 3.94 2.92 5.15l-.74 2.65 2.75-1.38c.91.25 1.87.38 2.87.38 4.3 0 7.8-2.95 7.8-6.6s-3.5-6.8-7.8-6.8Z"
        />
        <path
          fill="#2BAD13"
          d="M15.6 10.2c-3.42 0-6.2 2.34-6.2 5.22 0 2.88 2.78 5.22 6.2 5.22.78 0 1.54-.12 2.24-.34l2.22 1.1-.6-2.12c1.44-.98 2.34-2.46 2.34-4.08 0-2.76-2.78-5-6.2-5Z"
        />
        <circle cx="7.1" cy="9.6" r="1" fill="#FFFFFF" />
        <circle cx="11.9" cy="9.6" r="1" fill="#FFFFFF" />
        <circle cx="13.8" cy="15.1" r="0.85" fill="#FFFFFF" />
        <circle cx="17.4" cy="15.1" r="0.85" fill="#FFFFFF" />
      </svg>
    );
  }

  // Salesforce (#00A1E0)
  if (norm === "salesforce") {
    return (
      <svg width={19} height={19} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#00A1E0"
          d="M10.006 5.415a4.195 4.195 0 0 1 3.045-1.306c1.56 0 2.954.9 3.69 2.205.63-.3 1.35-.45 2.1-.45 2.85 0 5.159 2.34 5.159 5.22s-2.31 5.22-5.16 5.22c-.345 0-.69-.044-1.02-.104a3.75 3.75 0 0 1-3.3 1.995c-.6 0-1.155-.15-1.65-.375A4.314 4.314 0 0 1 8.88 20.4a4.302 4.302 0 0 1-4.05-2.82c-.27.06-.54.075-.825.075-2.22 0-4.005-1.8-4.005-4.05 0-1.5.81-2.805 2.01-3.51a4.395 4.395 0 0 1-.36-1.74c0-2.43 1.965-4.41 4.395-4.41 1.62 0 3.045.885 3.961 2.47z"
        />
      </svg>
    );
  }

  // Microsoft OneDrive (#0078D4)
  if (norm === "onedrive" || norm === "microsoftonedrive") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#0078D4"
          d="M14.6 8.3A5.5 5.5 0 0 0 4.3 10.6a4.2 4.2 0 0 0 .5 8.37h13.5a3.7 3.7 0 0 0 .52-7.36 4.5 4.5 0 0 0-4.22-3.31Z"
        />
      </svg>
    );
  }

  // Microsoft Teams (#5059C9)
  if (norm === "microsoftteams" || norm === "teams") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="15.5" cy="6.5" r="2.2" fill="#7B83EB" />
        <path fill="#7B83EB" d="M13 10.2h5.2a1.8 1.8 0 0 1 1.8 1.8v4.2a2.8 2.8 0 0 1-2.8 2.8h-1.4a2.8 2.8 0 0 1-2.8-2.8v-6Z" />
        <circle cx="10.5" cy="5.8" r="2.6" fill="#5059C9" />
        <rect x="3.5" y="9.2" width="11" height="10.3" rx="2.4" fill="#5059C9" />
        <path d="M6.8 12.2h4.4M9 12.2v4.6" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    );
  }

  // AWS (#FF9900 / #252F3E)
  if (norm === "aws" || norm === "amazonwebservices") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 14.5c4.2 2.8 9.8 2.8 14 0" stroke="#FF9900" strokeWidth="2" strokeLinecap="round" />
        <path d="M17.2 13.4l2.3.8-.7 2.3" stroke="#FF9900" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        <text
          x="12"
          y="11.5"
          textAnchor="middle"
          fill="#252F3E"
          fontSize="7.4"
          fontWeight="800"
          fontFamily="-apple-system, BlinkMacSystemFont, sans-serif"
        >
          aws
        </text>
      </svg>
    );
  }

  // monday.com (#FF3D57 / #FFCB00 / #00CA72)
  if (norm === "monday" || norm === "mondaycom") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4.6 16.8L8.2 7.6" stroke="#FF3D57" strokeWidth="3.2" strokeLinecap="round" />
        <path d="M11.2 16.8L14.8 7.6" stroke="#FFCB00" strokeWidth="3.2" strokeLinecap="round" />
        <circle cx="18.6" cy="16.8" r="1.8" fill="#00CA72" />
      </svg>
    );
  }

  // Apple Notes / Calendar / Reminders / Mail / Shortcuts
  if (norm === "applenotes" || norm === "notes") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4.5" fill="#FFFFFF" stroke="rgba(13,13,13,0.16)" strokeWidth="1" />
        <path d="M3.5 7.5C3.5 5.29 5.29 3.5 7.5 3.5H16.5C18.71 3.5 20.5 5.29 20.5 7.5V8.5H3.5V7.5Z" fill="#F5C428" />
        <line x1="6.5" y1="12" x2="17.5" y2="12" stroke="#C7C7CC" strokeWidth="1.35" strokeLinecap="round" />
        <line x1="6.5" y1="15.5" x2="15.5" y2="15.5" stroke="#C7C7CC" strokeWidth="1.35" strokeLinecap="round" />
      </svg>
    );
  }

  if (norm === "applecalendar" || norm === "ical") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4.5" fill="#FFFFFF" stroke="rgba(13,13,13,0.16)" strokeWidth="1" />
        <path d="M3.5 7.5C3.5 5.29 5.29 3.5 7.5 3.5H16.5C18.71 3.5 20.5 5.29 20.5 7.5V8.5H3.5V7.5Z" fill="#FF3B30" />
        <text
          x="12"
          y="17.2"
          textAnchor="middle"
          fill="#1D1D1F"
          fontSize="8.8"
          fontWeight="700"
          fontFamily="-apple-system, BlinkMacSystemFont, sans-serif"
        >
          18
        </text>
      </svg>
    );
  }

  if (norm === "applereminders" || norm === "reminders") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4.5" fill="#FFFFFF" stroke="rgba(13,13,13,0.16)" strokeWidth="1" />
        <circle cx="7.2" cy="8.2" r="1.5" fill="#007AFF" />
        <line x1="10.5" y1="8.2" x2="17.2" y2="8.2" stroke="#8E8E93" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="7.2" cy="12.2" r="1.5" fill="#FF9500" />
        <line x1="10.5" y1="12.2" x2="17.2" y2="12.2" stroke="#8E8E93" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="7.2" cy="16.2" r="1.5" fill="#34C759" />
        <line x1="10.5" y1="16.2" x2="15.2" y2="16.2" stroke="#8E8E93" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }

  if (norm === "applemail") {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="4" fill="#1A8CFF" />
        <path d="M5.5 7.5L12 12.6L18.5 7.5" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  return null;
}

const FALLBACK_BRAND_COLORS: Record<string, string> = {
  pipedrive: "#017737",
  freshdesk: "#00A886",
  sendgrid: "#1A82E2",
  things: "#2A7EF0",
  exa: "#2563EB",
  attio: "#111315",
};

function buildMonogram(slug: string, name?: string): string {
  const source = (name ?? slug).trim();
  if (!source) return "?";
  const firstChar = source[0] ?? "?";
  if (/[\u4e00-\u9fa5]/.test(firstChar)) {
    return firstChar;
  }
  const words = source.split(/[\s/_-]+/).filter(Boolean);
  if (words.length >= 2 && /^[a-zA-Z0-9]/.test(words[0]!) && /^[a-zA-Z0-9]/.test(words[1]!)) {
    return `${words[0]![0]!}${words[1]![0]!}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export interface BrandLogoProps {
  slug: string;
  name?: string;
}

export function BrandLogo({ slug, name }: BrandLogoProps) {
  const norm = normalizeSlug(slug);
  const multiColorSvg = renderOfficialMultiColorSvg(slug);
  const simpleIcon = multiColorSvg ? null : resolveSimpleIcon(slug);
  const fallbackAccent = FALLBACK_BRAND_COLORS[norm] ?? "#111315";

  return (
    <div
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
      style={{
        background: "#ffffff",
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
      }}
      title={name ?? slug}
    >
      {multiColorSvg ? (
        multiColorSvg
      ) : simpleIcon ? (
        <svg
          width={18}
          height={18}
          viewBox="0 0 24 24"
          aria-hidden="true"
          style={{
            fill: resolveAuthenticHex(simpleIcon.hex),
          }}
        >
          <path d={simpleIcon.path} />
        </svg>
      ) : (
        <span
          className="font-mono-code"
          style={{
            fontSize: 11.5,
            fontWeight: 700,
            letterSpacing: "-0.02em",
            color: fallbackAccent,
          }}
        >
          {buildMonogram(slug, name)}
        </span>
      )}
    </div>
  );
}
