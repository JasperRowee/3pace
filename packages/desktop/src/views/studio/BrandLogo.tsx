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
 * Google Workspace & single-color brands use authentic `simple-icons` vector paths directly.
 */
function renderOfficialBrandSvg(norm: string, iconSize: number, uid: string): ReactNode | null {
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

  // Official Feishu / Lark — upright centered two-wing silhouette (#00D6B9 / #3370FF / #1456F0)
  if (norm === "lark" || norm === "feishu") {
    const clipId = `lark_wing_${uid}`;
    const upperWingD =
      "M3.65 4.65c-.04-.5.4-.88.9-.78 4.4.85 8.15 3.35 10.15 7.15l-4.75 4.35c-3.75-2.35-6.15-6.25-6.3-10.72Z";
    const lowerWingD =
      "M19.95 7.85c.42.1.62.58.42.98-2.25 6.05-7.1 10.35-13.25 11.2-1.78.24-3.08-1.28-2.58-2.98 1.38-4.68 5.55-8.35 10.9-9.22 1.55-.25 3.12-.24 4.51.02Z";
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <clipPath id={clipId}>
            <path d={lowerWingD} />
          </clipPath>
        </defs>
        <path fill="#00D6B9" d={upperWingD} />
        <path fill="#3370FF" d={lowerWingD} />
        <path fill="#1456F0" d={upperWingD} clipPath={`url(#${clipId})`} />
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

  // 1. OpenAI / ChatGPT / Codex (Official Blossom)
  if (norm === "openai" || norm === "chatgpt" || norm === "codex") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#111315"
          d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"
        />
      </svg>
    );
  }

  // 2. Google / Gemini (Official 4-point sparkle with authentic multi-stop gradient)
  if (
    norm === "gemini" ||
    norm === "googlegemini" ||
    norm === "google" ||
    norm === "antigravity" ||
    norm === "antigravityacp"
  ) {
    const gradId = `gem_grad_${uid}`;
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1A73E8" />
            <stop offset="52%" stopColor="#8E75FF" />
            <stop offset="100%" stopColor="#D96570" />
          </linearGradient>
        </defs>
        <path
          fill={`url(#${gradId})`}
          d="M12 2.2c.55 5.25 4.55 9.25 9.8 9.8-5.25.55-9.25 4.55-9.8 9.8-.55-5.25-4.55-9.25-9.8-9.8 5.25-.55 9.25-4.55 9.8-9.8Z"
        />
      </svg>
    );
  }

  // 3. Grok / xAI (Official clean geometric slash/X mark)
  if (norm === "grok" || norm === "xai") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          fill="#111315"
          d="M4.3 4.2h3.55l4.4 6.25-1.78 2.52L4.3 4.2Zm15.4 0h-2.95L5.2 19.8h2.95L19.7 4.2Zm-5.12 9.45 1.78-2.52 3.34 8.67h-3.45l-1.67-6.15Z"
        />
      </svg>
    );
  }

  // 4. Zhipu GLM (Official geometric Z mark #3859FF)
  if (norm === "glm" || norm === "zhipu" || norm === "zhipuai") {
    return (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="5.2" fill="#3859FF" />
        <path
          d="M7.6 8.1h8.8L7.9 15.9h8.5"
          stroke="#FFFFFF"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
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
