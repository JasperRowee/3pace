import { useId, type ReactNode } from "react";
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

/** Fast lookup index across the entire simple-icons catalog built once at module load. */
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

/** Complete slug aliases mapping Composio / 3pace app slugs to canonical simple-icons keys. */
const SLUG_TO_SIMPLE_ICON_KEY: Record<string, string> = {
  // Google Workspace & Cloud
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
  googleforms: "googleforms",
  googleads: "googleads",
  googlecloud: "googlecloud",
  gcp: "googlecloud",
  googlesearchconsole: "googlesearchconsole",
  googleclassroom: "googleclassroom",
  googlegemini: "googlegemini",
  gemini: "googlegemini",
  bigquery: "googlebigquery",
  googlebigquery: "googlebigquery",
  youtube: "youtube",

  // Productivity & Collaboration
  notion: "notion",
  airtable: "airtable",
  dropbox: "dropbox",
  asana: "asana",
  trello: "trello",
  zapier: "zapier",
  clickup: "clickup",
  todoist: "todoist",
  coda: "coda",
  box: "box",
  calendly: "calendly",
  cal: "caldotcom",
  calcom: "caldotcom",
  miro: "miro",
  confluence: "confluence",
  obsidian: "obsidian",
  raycast: "raycast",
  things: "things",
  basecamp: "basecamp",
  evernote: "evernote",
  loom: "loom",
  typeform: "typeform",

  // Dev & Design
  github: "github",
  gitlab: "gitlab",
  bitbucket: "bitbucket",
  linear: "linear",
  jira: "jira",
  figma: "figma",
  framer: "framer",
  sentry: "sentry",
  posthog: "posthog",
  mixpanel: "mixpanel",
  vercel: "vercel",
  netlify: "netlify",
  render: "render",
  railway: "railway",
  pagerduty: "pagerduty",
  datadog: "datadog",
  newrelic: "newrelic",
  circleci: "circleci",
  webflow: "webflow",
  postman: "postman",
  shortcut: "shortcut",
  grafana: "grafana",
  elastic: "elastic",
  algolia: "algolia",
  metabase: "metabase",
  looker: "looker",
  anthropic: "claude",
  claude: "claude",
  deepseek: "deepseek",
  kimi: "kimi",
  moonshot: "kimi",
  qwen: "qwen",
  alibaba: "qwen",
  tongyi: "qwen",
  huggingface: "huggingface",

  // Messaging & Social
  discord: "discord",
  telegram: "telegram",
  whatsapp: "whatsapp",
  twitter: "x",
  x: "x",
  reddit: "reddit",
  instagram: "instagram",
  tiktok: "tiktok",
  threads: "threads",
  zoom: "zoom",
  intercom: "intercom",
  helpscout: "helpscout",
  wechat: "wechat",
  spotify: "spotify",
  twitch: "twitch",
  medium: "medium",
  substack: "substack",
  hackernews: "ycombinator",
  producthunt: "producthunt",
  wikipedia: "wikipedia",

  // Business & Finance
  stripe: "stripe",
  hubspot: "hubspot",
  shopify: "shopify",
  wordpress: "wordpress",
  woocommerce: "woocommerce",
  square: "square",
  gumroad: "gumroad",
  lemonsqueezy: "lemonsqueezy",
  quickbooks: "quickbooks",
  xero: "xero",
  zendesk: "zendesk",
  mailchimp: "mailchimp",
  brevo: "brevo",
  resend: "resend",
  paypal: "paypal",
  binance: "binance",

  // Data & Cloud
  supabase: "supabase",
  neon: "neon",
  planetscale: "planetscale",
  firebase: "firebase",
  digitalocean: "digitalocean",
  postgres: "postgresql",
  postgresql: "postgresql",
  mysql: "mysql",
  mongodb: "mongodb",
  redis: "redis",
  upstash: "upstash",
  snowflake: "snowflake",
  cloudflare: "cloudflare",
  docker: "docker",
  kubernetes: "kubernetes",
  alibabacloud: "alibabacloud",
  aliyun: "alibabacloud",
  perplexityai: "perplexity",
  perplexity: "perplexity",

  // Apple fallback
  apple: "apple",
  macos: "apple",
};

/** High-contrast official brand hex overrides for icons whose raw simple-icons hex is too light on white. */
const CONTRAST_HEX_OVERRIDES: Record<string, string> = {
  intercom: "#1F8DED",
  mailchimp: "#241C15",
  newrelic: "#008C99",
  googleslides: "#F4B400",
  deepseek: "#4D6BFE",
  qwen: "#615CED",
  alibaba: "#615CED",
  tongyi: "#615CED",
  kimi: "#111315",
  moonshot: "#111315",
  claude: "#D97757",
  anthropic: "#D97757",
};

function resolveAuthenticHex(normSlug: string, rawHex: string): string {
  const override = CONTRAST_HEX_OVERRIDES[normSlug];
  if (override) return override;

  const clean = rawHex.replace(/^#/, "").trim().toUpperCase();
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (luminance > 0.84) {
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
  return DYNAMIC_SIMPLE_ICONS.get(norm) ?? null;
}

/**
 * Exact official multi-color / non-simple-icons brand SVGs.
 * Includes authentic multi-color Google Workspace suite marks and official AI lab marks.
 */
function renderOfficialBrandSvg(norm: string, iconSize: number, uid: string): ReactNode | null {
  // Official Apple iMessage green rounded icon with white speech bubble
  if (norm === "imessage" || norm === "applemessages") {
    const gradId = `${uid}-imessage-bg`;
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="12" y1="2" x2="12" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#65F27B" />
            <stop offset="100%" stopColor="#14C93B" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="20" height="20" rx="5.2" fill={`url(#${gradId})`} />
        <path
          fill="#FFFFFF"
          d="M12 6.2c-3.87 0-7 2.48-7 5.55 0 1.66.91 3.15 2.36 4.17-.12.79-.52 1.62-1.1 2.15-.12.11-.04.31.12.29 1.24-.14 2.44-.63 3.24-1.22.74.22 1.54.34 2.38.34 3.87 0 7-2.48 7-5.55S15.87 6.2 12 6.2Z"
        />
      </svg>
    );
  }

  // Official 4-Color Gmail M
  if (norm === "gmail") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#4285F4"
          d="M2.5 7.45v10.05c0 .97.78 1.75 1.75 1.75H6.5V11.1L2.5 7.45Z"
        />
        <path
          fill="#34A853"
          d="M17.5 19.25h2.25c.97 0 1.75-.78 1.75-1.75V7.45L17.5 11.1v8.15Z"
        />
        <path
          fill="#FBBC04"
          d="M17.5 6.5v4.6l4-3.65V6.6c0-1.6-1.82-2.51-3.1-1.55L17.5 6.5Z"
        />
        <path
          fill="#EA4335"
          d="M6.5 11.1V6.5L12 10.65 17.5 6.5v4.6L12 15.25 6.5 11.1Z"
        />
        <path
          fill="#C5221F"
          d="M2.5 6.6v.85l4 3.65V6.5l-.9-1.45C4.32 4.09 2.5 5 2.5 6.6Z"
        />
      </svg>
    );
  }

  // Official 4-Color Google Calendar with crisp blue "31"
  if (norm === "googlecalendar" || norm === "gcal") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#FFFFFF" d="M6.5 6.5h11v11h-11z" />
        <path
          fill="#4285F4"
          d="M6.5 17.5V6.5h11V2.5H5.25A2.75 2.75 0 0 0 2.5 5.25V17.5h4Z"
        />
        <path
          fill="#1967D2"
          d="M17.5 2.5h1.25A2.75 2.75 0 0 1 21.5 5.25V6.5h-4v-4Z"
        />
        <path fill="#FBBC04" d="M17.5 6.5h4v11h-4z" />
        <path fill="#34A853" d="M6.5 17.5h11v4h-11z" />
        <path
          fill="#188038"
          d="M2.5 17.5h4v4H5.25A2.75 2.75 0 0 1 2.5 18.75V17.5Z"
        />
        <path fill="#EA4335" d="M21.5 17.5l-4 4v-4h4Z" />
        {/* Crisp blue "31" */}
        <path
          d="M8.3 9.75c.35-.45.9-.7 1.55-.7.95 0 1.65.5 1.65 1.25 0 .62-.42 1.05-1.05 1.18v.04c.74.12 1.22.62 1.22 1.32 0 .92-.82 1.56-1.92 1.56-.74 0-1.35-.28-1.72-.76"
          stroke="#4285F4"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M14.05 10.05l1.2-.85v5.15"
          stroke="#4285F4"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Official 4-Color Google Drive Ribbon Triangle
  if (norm === "googledrive" || norm === "gdrive") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#0066DA" d="M4.35 19.65L7.9 13.5H1.75c-.36 0-.62.36-.46.69l2.06 4.46c.22.46.62.82 1 1Z" />
        <path fill="#00AC47" d="M8.5 3.65L1.75 15.25c-.22.38-.22.84 0 1.22l1.85 3.18L11.7 5.5 8.5 3.65Z" />
        <path fill="#EA4335" d="M19.65 19.65c.38-.18.78-.54 1-1l2.06-4.46c.16-.33-.1-.69-.46-.69H16.1l3.55 6.15Z" />
        <path fill="#00832D" d="M12 10.65L8.5 4.55 11.7 2.7c.19-.11.41-.11.6 0l3.2 1.85-3.5 6.1Z" />
        <path fill="#2684FC" d="M16.1 13.5H7.9l-3.55 6.15c.27.14.58.22.9.22h13.5c.32 0 .63-.08.9-.22L16.1 13.5Z" />
        <path fill="#FFBA00" d="M18.9 9.5L15.5 3.65c-.22-.38-.62-.65-1.05-.65h-4.9c-.43 0-.83.27-1.05.65L15.7 16.1l6.55-2.6-3.35-4Z" />
      </svg>
    );
  }

  // Official Google Docs (#4285F4 folded page + #1967D2 fold + 3 white text lines)
  if (norm === "googledocs" || norm === "gdocs") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#4285F4"
          d="M6.25 2h8.25L20 7.5V20c0 1.1-.9 2-2 2H6.25c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2Z"
        />
        <path fill="#1967D2" d="M14.5 2L20 7.5h-4a1.5 1.5 0 0 1-1.5-1.5V2Z" />
        <path
          d="M7.75 11.5h8.5M7.75 14.5h8.5M7.75 17.5h5.5"
          stroke="#FFFFFF"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Official Google Sheets (#0F9D58 folded page + #0B8043 fold + white grid)
  if (norm === "googlesheets" || norm === "gsheets") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#0F9D58"
          d="M6.25 2h8.25L20 7.5V20c0 1.1-.9 2-2 2H6.25c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2Z"
        />
        <path fill="#0B8043" d="M14.5 2L20 7.5h-4a1.5 1.5 0 0 1-1.5-1.5V2Z" />
        <rect
          x="7.5"
          y="10.8"
          width="9"
          height="7.4"
          rx="0.9"
          stroke="#FFFFFF"
          strokeWidth="1.35"
        />
        <path
          d="M7.5 14.5h9M11.6 10.8v7.4"
          stroke="#FFFFFF"
          strokeWidth="1.3"
        />
      </svg>
    );
  }

  // Official Google Slides (#F4B400 folded page + #E37400 fold + white slide frame)
  if (norm === "googleslides" || norm === "gslides") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#F4B400"
          d="M6.25 2h8.25L20 7.5V20c0 1.1-.9 2-2 2H6.25c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2Z"
        />
        <path fill="#E37400" d="M14.5 2L20 7.5h-4a1.5 1.5 0 0 1-1.5-1.5V2Z" />
        <rect
          x="7.5"
          y="11"
          width="9"
          height="6.8"
          rx="0.9"
          stroke="#FFFFFF"
          strokeWidth="1.5"
        />
        <rect x="9.3" y="12.8" width="5.4" height="3.2" rx="0.4" fill="#FFFFFF" />
      </svg>
    );
  }

  // Official 4-Color Google Meet Camera
  if (norm === "googlemeet" || norm === "gmeet") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#00832D" d="M14 12l4.2 3.35 3.3 2.6c.42.33 1 .03 1-.5V6.55c0-.53-.58-.83-1-.5l-3.3 2.6L14 12Z" />
        <path fill="#0066DA" d="M2.5 14.5v3.25c0 .97.78 1.75 1.75 1.75H8.5v-5h-6Z" />
        <path fill="#E94235" d="M8.5 4.5H4.25c-.97 0-1.75.78-1.75 1.75V9.5h6v-5Z" />
        <path fill="#FFBA00" d="M8.5 4.5h6c.97 0 1.75.78 1.75 1.75V12H8.5V4.5Z" />
        <path fill="#00AC47" d="M8.5 12h7.75v5.75c0 .97-.78 1.75-1.75 1.75h-6V12Z" />
        <path fill="#2684FC" d="M2.5 9.5h6v5h-6v-5Z" />
      </svg>
    );
  }

  // Official 4-Petal Google Photos Pinwheel
  if (norm === "googlephotos") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#EA4335" d="M12 12H3.5a4.25 4.25 0 0 1 8.5 0Z" />
        <path fill="#FBBC04" d="M12 12V3.5a4.25 4.25 0 0 1 0 8.5Z" />
        <path fill="#34A853" d="M12 12h8.5a4.25 4.25 0 0 1-8.5 0Z" />
        <path fill="#4285F4" d="M12 12v8.5a4.25 4.25 0 0 1 0-8.5Z" />
      </svg>
    );
  }

  // Official 4-Color Google Maps Pin
  if (norm === "googlemaps") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#EA4335"
          d="M12 2.25a7.25 7.25 0 0 0-5.85 2.98l3.2 2.68a3.2 3.2 0 0 1 5.05-.35l2.8-3.33A7.22 7.22 0 0 0 12 2.25Z"
        />
        <path
          fill="#1A73E8"
          d="M17.2 4.23l-2.8 3.33a3.2 3.2 0 0 1 .4 4.17l3.35 2.55a7.24 7.24 0 0 0-.95-10.05Z"
        />
        <path
          fill="#FBBC04"
          d="M6.15 5.23a7.25 7.25 0 0 0-.2 8.92l3.4-2.85a3.2 3.2 0 0 1 0-3.39l-3.2-2.68Z"
        />
        <path
          fill="#34A853"
          d="M14.8 11.73a3.2 3.2 0 0 1-5.45-.43l-3.4 2.85c1.58 2.15 4.1 4.65 5.2 6.85.36.72 1.34.72 1.7 0 1.05-2.1 3.35-4.45 5.3-6.72l-3.35-2.55Z"
        />
        <circle cx="12" cy="9.5" r="2.35" fill="#FFFFFF" />
      </svg>
    );
  }

  // Official Google Tasks (#4285F4 check circle + #FBBC04 accent dot)
  if (norm === "googletasks") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" fill="#4285F4" />
        <path
          d="M8.1 12.3l2.65 2.65 6.9-6.9"
          stroke="#FFFFFF"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="17.8" cy="7.8" r="2" fill="#FBBC04" />
      </svg>
    );
  }

  // Official Google Analytics (#F9AB00 / #E37400 3-bar ascending mark)
  if (norm === "googleanalytics") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="16.2" y="3" width="4.3" height="18" rx="2.15" fill="#F9AB00" />
        <rect x="9.85" y="9.8" width="4.3" height="11.2" rx="2.15" fill="#E37400" />
        <circle cx="5.65" cy="18.85" r="2.15" fill="#E37400" />
      </svg>
    );
  }

  // Official YouTube (#FF0000 rounded play rectangle + crisp white triangle)
  if (norm === "youtube") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#FF0000"
          d="M22.54 6.42a2.78 2.78 0 0 0-1.94-1.96C18.88 4 12 4 12 4s-6.88 0-8.6.46a2.78 2.78 0 0 0-1.94 1.96A29 29 0 0 0 1 12a29 29 0 0 0 .46 5.58 2.78 2.78 0 0 0 1.94 1.96C5.12 20 12 20 12 20s6.88 0 8.6-.46a2.78 2.78 0 0 0 1.94-1.96A29 29 0 0 0 23 12a29 29 0 0 0-.46-5.58Z"
        />
        <path fill="#FFFFFF" d="M9.75 15.02V8.98L15.5 12l-5.75 3.02Z" />
      </svg>
    );
  }

  // Official 4-Color Slack
  if (norm === "slack") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#F24E1E" d="M8.5 2h3.5v7H8.5a3.5 3.5 0 1 1 0-7Z" />
        <path fill="#FF7262" d="M12 2h3.5a3.5 3.5 0 1 1 0 7H12V2Z" />
        <path fill="#A259FF" d="M8.5 9h3.5v7H8.5a3.5 3.5 0 1 1 0-7Z" />
        <path fill="#1ABCFE" d="M15.5 9a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z" />
        <path fill="#0ACF83" d="M8.5 16H12v3.5a3.5 3.5 0 1 1-3.5-3.5Z" />
      </svg>
    );
  }

  // Official LinkedIn (#0A66C2)
  if (norm === "linkedin") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#0A66C2"
          d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"
        />
      </svg>
    );
  }

  // Official Canva (#00C4CC)
  if (norm === "canva") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="10.5" fill="#00C4CC" />
        <path
          fill="#FFFFFF"
          d="M15.85 14.32c-.22 0-.4.12-.54.34-.65 1.02-1.73 1.79-3.01 1.79-1.76 0-2.85-1.36-2.85-3.45 0-2.74 1.68-5.14 3.85-5.14.95 0 1.54.52 1.54 1.24 0 .56-.34.96-.79 1.15-.21.09-.31.26-.25.46.07.23.29.36.57.36.96 0 1.85-.86 1.85-2.1 0-1.45-1.24-2.42-2.98-2.42-3.27 0-5.73 2.97-5.73 6.59 0 2.86 1.74 4.71 4.41 4.71 2.05 0 3.74-1.21 4.46-2.67.15-.3.01-.86-.53-.86Z"
        />
      </svg>
    );
  }

  // Official Salesforce (#00A1E0)
  if (norm === "salesforce") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#00A1E0"
          d="M10.006 5.415a4.195 4.195 0 0 1 3.045-1.306c1.56 0 2.954.9 3.69 2.205.63-.3 1.35-.45 2.1-.45 2.85 0 5.159 2.34 5.159 5.22s-2.31 5.22-5.16 5.22c-.345 0-.69-.044-1.02-.104a3.75 3.75 0 0 1-3.3 1.995c-.6 0-1.155-.15-1.65-.375A4.314 4.314 0 0 1 8.88 20.4a4.302 4.302 0 0 1-4.05-2.82c-.27.06-.54.075-.825.075-2.22 0-4.005-1.8-4.005-4.05 0-1.5.81-2.805 2.01-3.51a4.395 4.395 0 0 1-.36-1.74c0-2.43 1.965-4.41 4.395-4.41 1.62 0 3.045.885 3.961 2.47z"
        />
      </svg>
    );
  }

  // Official Microsoft OneDrive (centered cleanly in 24x24)
  if (norm === "onedrive" || norm === "microsoftonedrive") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#0364B8" d="M9.1 8.4a5.1 5.1 0 0 1 9.15 1.85l-4.05 2.35L9.1 8.4Z" />
        <path fill="#0078D4" d="M3.8 11.5a4.3 4.3 0 0 1 5.3-3.1l5.1 4.2-6.3 3.7-4.1-4.8Z" />
        <path fill="#1490DF" d="M18.25 10.25a3.7 3.7 0 0 1 .4 7.35h-5.4l-3.3-2.05 4.25-2.95 4.05-2.35Z" />
        <path fill="#28A8EA" d="M3.8 11.5a4.05 4.05 0 0 0 .85 6.1h8.6l-5.35-1.3-4.1-4.8Z" />
      </svg>
    );
  }

  // Official Microsoft Teams (#5059C9 / #7B83EB)
  if (norm === "microsoftteams" || norm === "teams") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="16.5" cy="6.8" r="2.1" fill="#7B83EB" />
        <path fill="#7B83EB" d="M14 10.2h5a1.8 1.8 0 0 1 1.8 1.8v3.8a2.8 2.8 0 0 1-2.8 2.8h-1.2a2.8 2.8 0 0 1-2.8-2.8v-5.6Z" />
        <circle cx="10.8" cy="5.8" r="2.6" fill="#5059C9" />
        <rect x="3.2" y="9.2" width="11.2" height="10.4" rx="2.2" fill="#5059C9" />
        <path d="M6.6 12.2h4.4M8.8 12.2v4.6" stroke="#FFFFFF" strokeWidth="1.75" strokeLinecap="round" />
      </svg>
    );
  }

  // Official Feishu / Lark — exact ByteDance Semi Icons geometry (#00D6B9 / #3370FF / #1456F0)
  if (norm === "lark" || norm === "feishu") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#00D6B9"
          d="M6.14 3.8a28.88 28.88 0 0 1 6.6 7.63l1.7-1.67a8.37 8.37 0 0 1 2.82-1.83 12.23 12.23 0 0 0-2.32-4.28.67.67 0 0 0-.53-.25H6.28c-.21 0-.3.27-.14.4Z"
        />
        <path
          fill="#3370FF"
          d="M1.63 9.75a.23.23 0 0 0-.4.16v7.96c0 .23.12.44.3.56a12.95 12.95 0 0 0 14.08.2c.78-.5 1.39-.92 2.04-1.55-1.05.3-2.2.33-3.37.01A28.99 28.99 0 0 1 1.63 9.75Z"
        />
        <path
          fill="#1456F0"
          d="M11.04 14.56c1.23.52 2.34.97 3.65 1.32a4.75 4.75 0 0 0 5.63-2.4l1.32-2.63c.3-.64.67-1.23 1.12-1.78a6.2 6.2 0 0 0-2.3-.44c-1.9 0-3.7.73-5.06 2.06l-2.02 2c-.72.7-1.5 1.33-2.34 1.87Z"
        />
      </svg>
    );
  }

  // Official DingTalk (#0089FF, centered cleanly in 24x24)
  if (norm === "dingtalk" || norm === "dingding" || norm === "aliwork") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <g transform="translate(-0.7 0.5)">
          <path
            fill="#0089FF"
            d="M19.8 6.9c.34-.38.08-.98-.43-1.02-3.78-.31-8.98-2.02-12.52-3.42-.58-.23-1.15.32-.95.92.86 2.58 2.52 5.42 5.14 7.05l-4.24-.62c-.52-.08-.88.48-.58.91 1.48 2.13 3.65 3.63 6.28 4.24l-2.32 4.62c-.22.44.28.88.68.58l8.84-6.58c.46-.34.25-1.07-.32-1.12l-2.96-.25 3.38-5.31Z"
          />
        </g>
      </svg>
    );
  }

  // Official WeCom / Enterprise WeChat (#2BAD13 / #267EF0)
  if (norm === "wecom" || norm === "wework" || norm === "wxwork" || norm === "enterprisewechat") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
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

  // Official monday.com (#FF3D57 / #FFCB00 / #00CA72)
  if (norm === "monday" || norm === "mondaycom") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4.6 16.8L8.2 7.6" stroke="#FF3D57" strokeWidth="3.2" strokeLinecap="round" />
        <path d="M11.2 16.8L14.8 7.6" stroke="#FFCB00" strokeWidth="3.2" strokeLinecap="round" />
        <circle cx="18.6" cy="16.8" r="1.8" fill="#00CA72" />
      </svg>
    );
  }

  // Official Twilio SendGrid (#1A82E2 3x3 geometric grid)
  if (norm === "sendgrid" || norm === "twiliosendgrid") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="15" width="6" height="6" fill="#1A82E2" />
        <rect x="9" y="15" width="6" height="6" fill="#00B3E3" />
        <rect x="3" y="9" width="6" height="6" fill="#99E1F4" />
        <rect x="9" y="9" width="6" height="6" fill="#1A82E2" />
        <rect x="15" y="9" width="6" height="6" fill="#00B3E3" />
        <rect x="9" y="3" width="6" height="6" fill="#99E1F4" />
        <rect x="15" y="3" width="6" height="6" fill="#1A82E2" />
      </svg>
    );
  }

  // Official Pipedrive (#017737)
  if (norm === "pipedrive") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="10.5" fill="#017737" />
        <path
          fill="#FFFFFF"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M12.4 7.2c-1.45 0-2.42.68-2.9 1.38V7.5H7.2v10.4h2.45v-3.55c.5.62 1.4 1.15 2.75 1.15 2.42 0 4.2-1.82 4.2-4.15 0-2.38-1.78-4.15-4.2-4.15Zm-.45 6.2c-1.35 0-2.3-.92-2.3-2.05 0-1.15.95-2.05 2.3-2.05 1.3 0 2.2.9 2.2 2.05 0 1.13-.9 2.05-2.2 2.05Z"
        />
      </svg>
    );
  }

  // Official Freshdesk (#25C16F)
  if (norm === "freshdesk" || norm === "freshworks") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#25C16F"
          d="M12 2.5C6.75 2.5 2.5 6.75 2.5 12c0 5.25 4.25 9.5 9.5 9.5h7a2.5 2.5 0 0 0 2.5-2.5v-7C21.5 6.75 17.25 2.5 12 2.5Z"
        />
        <path
          d="M8.4 13v-1a3.6 3.6 0 1 1 7.2 0v1"
          stroke="#FFFFFF"
          strokeWidth="1.65"
          strokeLinecap="round"
        />
        <rect x="7" y="12.2" width="2.2" height="3.6" rx="1.1" fill="#FFFFFF" />
        <rect x="14.8" y="12.2" width="2.2" height="3.6" rx="1.1" fill="#FFFFFF" />
      </svg>
    );
  }

  // Official AWS (#FF9900 / #252F3E)
  if (norm === "aws" || norm === "amazonwebservices") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#252F3E"
          d="M7.6 12.1H6.2l-.4-1.3H3.7l-.4 1.3H2l2.1-6.1h1.4l2.1 6.1Zm-2.1-2.3-.75-2.35-.75 2.35h1.5Zm5.5 2.3H9.7L8.3 6h1.35l.8 4.1L11.4 6h1.15l.95 4.1.8-4.1h1.3l-1.4 6.1h-1.3l-.92-3.95-.98 3.95Zm7.65.1c-1.2 0-2.15-.4-2.7-.95l.65-.95c.45.42 1.15.75 1.95.75.72 0 1.12-.28 1.12-.7 0-.42-.3-.62-1.18-.85l-.55-.15c-1.15-.3-1.8-.82-1.8-1.82 0-1.08.92-1.83 2.32-1.83 1.02 0 1.82.32 2.35.8l-.62.92c-.42-.35-1.0-.6-1.68-.6-.65 0-1.05.25-1.05.65 0 .38.28.58 1.1.78l.55.15c1.22.3 1.88.82 1.88 1.85 0 1.18-.95 1.95-2.34 1.95Z"
        />
        <path
          d="M4.2 15.6c4.6 2.9 10.6 2.9 15.2 0"
          stroke="#FF9900"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <path
          d="M17.5 14.5l2.4.8-.7 2.3"
          stroke="#FF9900"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Official Exa AI (#1F40ED)
  if (norm === "exa" || norm === "exaai") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#1F40ED" />
        <path
          d="M8 7.5h8.2M8 12h6.8M8 16.5h8.2M8 7.5v9"
          stroke="#FFFFFF"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Official Apple Shortcuts (overlapping rounded diamonds)
  if (norm === "shortcuts" || norm === "appleshortcuts") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect
          x="6.2"
          y="3.8"
          width="11.6"
          height="11.6"
          rx="3"
          transform="rotate(45 12 9.6)"
          fill="#E84C7B"
        />
        <rect
          x="6.2"
          y="8.6"
          width="11.6"
          height="11.6"
          rx="3"
          transform="rotate(45 12 14.4)"
          fill="#3C7BF6"
          fillOpacity="0.92"
        />
      </svg>
    );
  }

  // macOS Apple Notes
  if (norm === "applenotes" || norm === "notes") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4.5" fill="#FFFFFF" stroke="rgba(13,13,13,0.14)" strokeWidth="1" />
        <path d="M3.5 7.5C3.5 5.29 5.29 3.5 7.5 3.5H16.5C18.71 3.5 20.5 5.29 20.5 7.5V8.5H3.5V7.5Z" fill="#F5C428" />
        <line x1="6.5" y1="12" x2="17.5" y2="12" stroke="#C7C7CC" strokeWidth="1.35" strokeLinecap="round" />
        <line x1="6.5" y1="15.5" x2="15.5" y2="15.5" stroke="#C7C7CC" strokeWidth="1.35" strokeLinecap="round" />
      </svg>
    );
  }

  // macOS Apple Calendar
  if (norm === "applecalendar" || norm === "ical") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4.5" fill="#FFFFFF" stroke="rgba(13,13,13,0.14)" strokeWidth="1" />
        <path d="M3.5 7.5C3.5 5.29 5.29 3.5 7.5 3.5H16.5C18.71 3.5 20.5 5.29 20.5 7.5V8.5H3.5V7.5Z" fill="#FF3B30" />
        <rect x="6.5" y="11" width="3" height="2.6" rx="0.6" fill="#1D1D1F" />
        <rect x="10.5" y="11" width="3" height="2.6" rx="0.6" fill="#1D1D1F" />
        <rect x="14.5" y="11" width="3" height="2.6" rx="0.6" fill="#1D1D1F" />
        <rect x="6.5" y="15" width="3" height="2.6" rx="0.6" fill="#8E8E93" />
        <rect x="10.5" y="15" width="3" height="2.6" rx="0.6" fill="#FF3B30" />
      </svg>
    );
  }

  // macOS Apple Reminders
  if (norm === "applereminders" || norm === "reminders") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4.5" fill="#FFFFFF" stroke="rgba(13,13,13,0.14)" strokeWidth="1" />
        <circle cx="7.2" cy="8.2" r="1.5" fill="#007AFF" />
        <line x1="10.5" y1="8.2" x2="17.2" y2="8.2" stroke="#8E8E93" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="7.2" cy="12.2" r="1.5" fill="#FF9500" />
        <line x1="10.5" y1="12.2" x2="17.2" y2="12.2" stroke="#8E8E93" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="7.2" cy="16.2" r="1.5" fill="#34C759" />
        <line x1="10.5" y1="16.2" x2="15.2" y2="16.2" stroke="#8E8E93" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }

  // macOS Apple Mail
  if (norm === "applemail") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="4" fill="#1A8CFF" />
        <path d="M5.5 7.5L12 12.6L18.5 7.5" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  // Microsoft Outlook
  if (norm === "outlook" || norm === "microsoftoutlook") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="8" y="4" width="13" height="16" rx="2.2" fill="#28A8EA" />
        <path d="M8 9.2L14.5 13.4L21 9.2" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="3" y="6.5" width="10.5" height="11" rx="2" fill="#0078D4" />
        <circle cx="8.25" cy="12" r="2.6" stroke="#FFFFFF" strokeWidth="1.6" />
      </svg>
    );
  }

  // Microsoft Excel
  if (norm === "excel" || norm === "microsoftexcel") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="8.5" y="4" width="12.5" height="16" rx="2" fill="#21A366" />
        <rect x="3" y="6.5" width="10.5" height="11" rx="2" fill="#107C41" />
        <path d="M6.2 9.4l4.1 5.2M10.3 9.4l-4.1 5.2" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }

  // Microsoft Word
  if (norm === "word" || norm === "microsoftword") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="8.5" y="4" width="12.5" height="16" rx="2" fill="#41A5EE" />
        <rect x="3" y="6.5" width="10.5" height="11" rx="2" fill="#185ABD" />
        <path d="M5.4 9.5l1.3 5 1.5-3.8 1.5 3.8 1.3-5" stroke="#FFFFFF" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  // Microsoft SharePoint
  if (norm === "sharepoint" || norm === "microsoftsharepoint") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="13.5" cy="8.5" r="5" fill="#038387" />
        <circle cx="16.8" cy="14.2" r="3.8" fill="#1A9BA1" />
        <circle cx="11.5" cy="16.6" r="3" fill="#37C6D0" />
        <rect x="3" y="7" width="10" height="10" rx="2" fill="#036C70" />
        <path d="M6.5 14c.4.4 1 .6 1.7.6 1 0 1.6-.45 1.6-1.15 0-.65-.45-1-1.5-1.25-1.05-.25-1.65-.65-1.65-1.4 0-.8.7-1.35 1.7-1.35.65 0 1.2.2 1.55.5" stroke="#FFFFFF" strokeWidth="1.45" strokeLinecap="round" />
      </svg>
    );
  }

  // Microsoft Azure
  if (norm === "azure" || norm === "microsoftazure") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path fill="#0078D4" d="M10.4 4.2L4.2 18.8h4.5l4.3-10.2-2.6-4.4Z" />
        <path fill="#50E6FF" d="M13.3 4.2l-2.9 6.7 4.7 5.2-6.1 2.7h10.8L13.3 4.2Z" />
      </svg>
    );
  }

  // Google Contacts
  if (norm === "googlecontacts") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" fill="#1A73E8" />
        <circle cx="12" cy="9.2" r="2.8" fill="#FFFFFF" />
        <path d="M7.2 16.8c.75-2.2 2.6-3.4 4.8-3.4s4.05 1.2 4.8 3.4" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
      </svg>
    );
  }

  // DocuSign
  if (norm === "docusign") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#4C00FF" />
        <path d="M7.5 14.5l3-6 2.5 4.2 1.5-2.2 2 4" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M7 17.5h10" stroke="#FFB800" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }

  // Twilio
  if (norm === "twilio") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" stroke="#F22F46" strokeWidth="2.4" />
        <circle cx="9.6" cy="9.6" r="1.65" fill="#F22F46" />
        <circle cx="14.4" cy="9.6" r="1.65" fill="#F22F46" />
        <circle cx="9.6" cy="14.4" r="1.65" fill="#F22F46" />
        <circle cx="14.4" cy="14.4" r="1.65" fill="#F22F46" />
      </svg>
    );
  }

  // 1b. Google Gemini (Official 4-Color Sparkle)
  if (norm === "gemini" || norm === "googlegemini") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="tp-gemini-blue" cx="78%" cy="22%" r="72%">
            <stop offset="0%" stopColor="#4285F4" />
            <stop offset="65%" stopColor="#4285F4" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#4285F4" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="tp-gemini-red" cx="18%" cy="22%" r="68%">
            <stop offset="0%" stopColor="#EA4335" />
            <stop offset="65%" stopColor="#EA4335" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#EA4335" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="tp-gemini-yellow" cx="20%" cy="80%" r="68%">
            <stop offset="0%" stopColor="#FBBC05" />
            <stop offset="65%" stopColor="#FBBC05" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#FBBC05" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="tp-gemini-green" cx="78%" cy="80%" r="68%">
            <stop offset="0%" stopColor="#34A853" />
            <stop offset="65%" stopColor="#34A853" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path
          d="M12 1C12.3 6.8 17.2 11.7 23 12C17.2 12.3 12.3 17.2 12 23C11.7 17.2 6.8 12.3 1 12C6.8 11.7 11.7 6.8 12 1Z"
          fill="#4285F4"
        />
        <path
          d="M12 1C12.3 6.8 17.2 11.7 23 12C17.2 12.3 12.3 17.2 12 23C11.7 17.2 6.8 12.3 1 12C6.8 11.7 11.7 6.8 12 1Z"
          fill="url(#tp-gemini-red)"
        />
        <path
          d="M12 1C12.3 6.8 17.2 11.7 23 12C17.2 12.3 12.3 17.2 12 23C11.7 17.2 6.8 12.3 1 12C6.8 11.7 11.7 6.8 12 1Z"
          fill="url(#tp-gemini-yellow)"
        />
        <path
          d="M12 1C12.3 6.8 17.2 11.7 23 12C17.2 12.3 12.3 17.2 12 23C11.7 17.2 6.8 12.3 1 12C6.8 11.7 11.7 6.8 12 1Z"
          fill="url(#tp-gemini-green)"
        />
        <path
          d="M12 1C12.3 6.8 17.2 11.7 23 12C17.2 12.3 12.3 17.2 12 23C11.7 17.2 6.8 12.3 1 12C6.8 11.7 11.7 6.8 12 1Z"
          fill="url(#tp-gemini-blue)"
        />
      </svg>
    );
  }

  // 1. OpenAI / ChatGPT / Codex (Official Blossom)
  if (norm === "openai" || norm === "chatgpt" || norm === "codex") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#111315"
          fillRule="evenodd"
          d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"
        />
      </svg>
    );
  }

  // 2. Google / Gemini (Official 2025-2026 4-color Google brand sparkle: Red / Yellow / Green / Blue)
  if (
    norm === "gemini" ||
    norm === "googlegemini" ||
    norm === "google" ||
    norm === "antigravity" ||
    norm === "antigravityacp"
  ) {
    const gGreen = `gem_grn_${uid}`;
    const gYellow = `gem_ylw_${uid}`;
    const gRed = `gem_red_${uid}`;
    const gBlue = `gem_blu_${uid}`;
    const starD =
      "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z";
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id={gGreen} cx="11.5" cy="21" r="11.5" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#34A853" />
            <stop offset="58%" stopColor="#34A853" />
            <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={gYellow} cx="3.5" cy="12" r="11.5" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FBBC04" />
            <stop offset="56%" stopColor="#FBBC04" />
            <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={gRed} cx="11.5" cy="3" r="10.5" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#EA4335" />
            <stop offset="55%" stopColor="#EA4335" />
            <stop offset="82%" stopColor="#FBBC04" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={gBlue} cx="20.5" cy="12" r="11" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4285F4" />
            <stop offset="56%" stopColor="#4285F4" />
            <stop offset="100%" stopColor="#4285F4" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path d={starD} fill="#4285F4" />
        <path d={starD} fill={`url(#${gGreen})`} />
        <path d={starD} fill={`url(#${gYellow})`} />
        <path d={starD} fill={`url(#${gRed})`} />
        <path d={starD} fill={`url(#${gBlue})`} />
      </svg>
    );
  }

  // 3. Claude / Anthropic (Official sunburst #D97757)
  if (norm === "claude" || norm === "anthropic") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#D97757"
          d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
        />
      </svg>
    );
  }

  // 4. Grok (Official black-hole slash mark)
  if (norm === "grok") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#111315"
          fillRule="evenodd"
          d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"
        />
      </svg>
    );
  }

  // 5. xAI (Official geometric xAI mark)
  if (norm === "xai") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#111315"
          fillRule="evenodd"
          d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"
        />
      </svg>
    );
  }

  // 6. Zhipu AI / GLM (Official neural dot-constellation mark #3859FF from @lobehub/icons-static-svg)
  if (norm === "glm" || norm === "zhipu" || norm === "zhipuai" || norm === "chatglm") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#3859FF"
          d="M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 0011.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z"
        />
      </svg>
    );
  }

  // 7. Kimi / Moonshot (Official K mark + #1783FF blue dot)
  if (norm === "kimi" || norm === "moonshot") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#1783FF"
          d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"
        />
        <path
          fill="#111315"
          d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"
        />
      </svg>
    );
  }

  // 8. Qwen / 通义千问 (Official Qwen mark #615CED / #082DFF)
  if (norm === "qwen" || norm === "alibaba" || norm === "tongyi") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#615CED"
          d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z"
        />
      </svg>
    );
  }

  // 9. DeepSeek (Official whale mark #4D6BFE)
  if (norm === "deepseek") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#4D6BFE"
          d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z"
        />
      </svg>
    );
  }

  // 10. MiniMax (Official gradient wave mark from @lobehub/icons-static-svg)
  if (norm === "minimax" || norm === "hailuo") {
    const gId = `mmx_g_${uid}`;
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gId} x1="0%" x2="100.182%" y1="50.057%" y2="50.057%">
            <stop offset="0%" stopColor="#E2167E" />
            <stop offset="100%" stopColor="#FE603C" />
          </linearGradient>
        </defs>
        <path
          fill={`url(#${gId})`}
          fillRule="nonzero"
          d="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z"
        />
      </svg>
    );
  }

  // 11. Muse (Official gradient script M mark from @lobehub/icons-static-svg)
  if (norm === "muse" || norm === "museai") {
    const gId = `muse_g_${uid}`;
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gId} x1="31.979" x2="5.981" y1="26.171" y2="-3.014" gradientUnits="userSpaceOnUse">
            <stop offset="0.255" stopColor="#0082FB" />
            <stop offset="0.697" stopColor="#0064E0" />
            <stop offset="1" stopColor="#0040DC" />
          </linearGradient>
        </defs>
        <path
          fill={`url(#${gId})`}
          d="M5.91 3.869C6.777 3.869 7.396 4.546 7.396 5.607 7.396 6.669 7.225 7.626 6.941 9.659 6.738 11.084 6.389 13.258 6.243 14.162 6.523 13.628 7.178 12.378 7.294 12.144 8.666 9.375 10.096 6.901 10.508 6.246 11.054 5.372 11.535 5.021 12.278 5.021 12.664 5.022 13.124 5.217 13.352 5.477 13.66 5.829 13.725 6.398 13.714 7.019 13.698 7.97 13.574 9.486 13.405 11.177 13.33 11.929 13.185 13.466 13.087 14.496 13.965 12.925 15.591 10.035 16.246 9.025 16.817 8.146 17.392 7.579 18.164 7.579 18.83 7.579 19.651 8.05 19.603 9.302 19.531 11.149 19.264 15.174 19.143 16.979 19.96 15.79 21.033 14.029 21.436 13.367 21.842 12.698 22.26 12.157 22.894 12.139 23.544 12.12 23.979 12.562 23.999 13.244 24.019 13.927 23.612 14.694 23.072 15.565 22.486 16.511 21.831 17.523 21.033 18.468 20.236 19.413 19.502 20.131 18.384 20.131 17.382 20.131 16.677 19.465 16.628 18.246 16.602 17.607 16.723 16.234 16.814 15.16 16.92 13.917 17.048 12.717 17.137 11.923 16.256 13.535 14.402 16.912 13.568 18.23 12.752 19.52 12.355 19.974 11.493 19.975 10.631 19.975 10.253 19.354 10.241 18.42 10.227 17.407 10.988 11.324 11.246 9.297 10.828 10.191 9.801 12.385 9.157 13.69 8.534 14.953 7.489 17.135 6.73 18.393 6.184 19.298 5.57 19.975 4.66 19.975 3.75 19.975 3.236 19.363 3.236 18.379 3.236 17.395 3.521 15.756 3.827 13.723 3.98 12.739 4.155 11.667 4.352 10.53 4.496 9.708 4.746 8.26 4.9 7.371 4.2 8.461 2.941 10.423 2.558 11.014 2.131 11.671 1.749 12.15 1.115 12.15 0.416 12.15 0 11.605 0 10.971 0 10.337 0.322 9.848 0.846 8.988 1.518 7.883 2.726 6.377 3.388 5.586 4.168 4.654 4.947 3.869 5.91 3.869Z"
        />
      </svg>
    );
  }

  // 12. StepFun / 阶跃星辰 Step (Official gradient mark from @lobehub/icons-static-svg)
  if (norm === "step" || norm === "stepfun") {
    const gId = `step_g_${uid}`;
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gId} x1="1.646" x2="18.342" y1="1.916" y2="22.091" gradientUnits="userSpaceOnUse">
            <stop stopColor="#01A9FF" />
            <stop offset="1" stopColor="#0160FF" />
          </linearGradient>
        </defs>
        <path
          fill={`url(#${gId})`}
          fillRule="evenodd"
          d="M22.012 0h1.032v.927H24v.968h-.956V3.78h-1.032V1.896h-1.878v-.97h1.878V0zM2.6 12.371V1.87h.969v10.502h-.97zm10.423.66h10.95v.918h-6.208v9.579h-4.742V13.03zM5.629 3.333v12.356H0v4.51h10.386V8L20.859 8l-.003-4.668-15.227.001z"
        />
      </svg>
    );
  }

  // 13. Tencent Hunyuan / 腾讯混元 (Official multi-tone sphere mark from @lobehub/icons-static-svg)
  if (norm === "hunyuan" || norm === "tencent" || norm === "tencenthunyuan" || norm === "hy") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="12" fill="#0055E9" />
        <path
          fill="#A8DFF5"
          d="M12 0c.518 0 1.028.033 1.528.096A6.188 6.188 0 0112.12 12.28l-.12.001c-2.99 0-5.242 2.179-5.554 5.11-.223 2.086.353 4.412 2.242 6.146C3.672 22.1 0 17.479 0 12 0 5.373 5.373 0 12 0z"
        />
        <path
          fill="#0055E9"
          d="M5.286 5a2.438 2.438 0 01.682 3.38c-3.962 5.966-3.215 10.743 2.648 15.136C3.636 22.056 0 17.452 0 12c0-1.787.39-3.482 1.09-5.006.253-.435.525-.872.817-1.311A2.438 2.438 0 015.286 5z"
        />
        <path
          fill="#00BCFF"
          d="M12.98.04c.272.021.543.053.81.093.583.106 1.117.254 1.538.44 6.638 2.927 8.07 10.052 1.748 15.642a4.125 4.125 0 01-5.822-.358c-1.51-1.706-1.3-4.184.357-5.822.858-.848 3.108-1.223 4.045-2.441 1.257-1.634 2.122-6.009-2.523-7.506L12.98.039z"
        />
        <path
          fill="#ECECEE"
          d="M13.528.096A6.187 6.187 0 0112 12.281a5.75 5.75 0 00-1.71.255c.147-.905.595-1.784 1.321-2.501.858-.848 3.108-1.223 4.045-2.441 1.27-1.651 2.14-6.104-2.676-7.554.184.014.367.033.548.056z"
        />
      </svg>
    );
  }

  // 14. Doubao / ByteDance Volcengine (Official ribbon mark from @lobehub/icons-static-svg)
  if (norm === "doubao" || norm === "bytedance" || norm === "volcengine" || norm === "ark" || norm === "seed") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#1E37FC"
          d="M5.31 15.756c.172-3.75 1.883-5.999 2.549-6.739-3.26 2.058-5.425 5.658-6.358 8.308v1.12C1.501 21.513 4.226 24 7.59 24a6.59 6.59 0 002.2-.375c.353-.12.7-.248 1.039-.378.913-.899 1.65-1.91 2.243-2.992-4.877 2.431-7.974.072-7.763-4.5l.002.001z"
        />
        <path
          fill="#37E1BE"
          d="M22.57 10.283c-1.212-.901-4.109-2.404-7.397-2.8.295 3.792.093 8.766-2.1 12.773a12.782 12.782 0 01-2.244 2.992c3.764-1.448 6.746-3.457 8.596-5.219 2.82-2.683 3.353-5.178 3.361-6.66a2.737 2.737 0 00-.216-1.084v-.002z"
        />
        <path
          fill="#A569FF"
          d="M14.303 1.867C12.955.7 11.248 0 9.39 0 7.532 0 5.883.677 4.545 1.807 2.791 3.29 1.627 5.557 1.5 8.125v9.201c.932-2.65 3.097-6.25 6.357-8.307.5-.318 1.025-.595 1.569-.829 1.883-.801 3.878-.932 5.746-.706-.222-2.83-.718-5.002-.87-5.617h.001z"
        />
        <path
          fill="#1E37FC"
          d="M17.305 4.961a199.47 199.47 0 01-1.08-1.094c-.202-.213-.398-.419-.586-.622l-1.333-1.378c.151.615.648 2.786.869 5.617 3.288.395 6.185 1.898 7.396 2.8-1.306-1.275-3.475-3.487-5.266-5.323z"
        />
      </svg>
    );
  }

  return null;
}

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
  /** Optional container box size in px (default 32). */
  size?: number;
  /** Optional explicit inner SVG glyph size in px. */
  iconSize?: number;
  /** Render only the centered SVG glyph without the white rounded tile wrapper. */
  bare?: boolean;
}

export function BrandLogo({ slug, name, size = 32, iconSize, bare = false }: BrandLogoProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const norm = normalizeSlug(slug);
  const resolvedIconSize = iconSize ?? Math.max(12, Math.round(size * 0.5625));
  const officialBrandSvg = renderOfficialBrandSvg(norm, resolvedIconSize, uid);
  const simpleIcon = officialBrandSvg ? null : resolveSimpleIcon(slug);

  const glyph = officialBrandSvg ? (
    officialBrandSvg
  ) : simpleIcon ? (
    <svg
      width={resolvedIconSize}
      height={resolvedIconSize}
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{
        fill: resolveAuthenticHex(norm, simpleIcon.hex),
      }}
    >
      <path d={simpleIcon.path} />
    </svg>
  ) : (
    <span
      className="font-mono-code"
      style={{
        fontSize: Math.max(9.5, Math.round(size * 0.34)),
        fontWeight: 500,
        letterSpacing: "-0.02em",
        color: "#111315",
      }}
    >
      {buildMonogram(slug, name)}
    </span>
  );

  if (bare) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center"
        style={{ width: resolvedIconSize, height: resolvedIconSize }}
        title={name ?? slug}
      >
        {glyph}
      </span>
    );
  }

  const radius = Math.max(6, Math.round(size * 0.28));

  return (
    <div
      className="flex shrink-0 items-center justify-center"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: "#ffffff",
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
      }}
      title={name ?? slug}
    >
      {glyph}
    </div>
  );
}
