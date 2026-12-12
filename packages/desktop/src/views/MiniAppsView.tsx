import {
  inferMiniAppKind,
  isLocalMiniAppUrl,
  normalizeFileAccessLevel,
  normalizeMiniAppPermissions,
  type Bot,
  type MiniAppAutomation,
  type MiniAppIconMode,
  type MiniAppIconPreset,
  type MiniAppItem,
  type MiniAppKind,
  type Project,
  type UserProfile,
} from "@3pace/shared";
import {
  ActionCardView,
  BotAvatar,
  Button,
  IconButton,
  SelectMenu,
  SplitPane,
  Switch,
  cn,
} from "@3pace/ui";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  BookmarkCheck,
  Briefcase,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FolderKanban,
  Gift,
  Globe,
  HeartPulse,
  Languages,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Map as MapIcon,
  MessageSquareShare,
  MousePointerClick,
  PenTool,
  Pin,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ScanText,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Store,
  Terminal,
  Trash2,
  Utensils,
  Wallet,
  Webhook,
  X,
  Zap,
} from "lucide-react";
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EmptyState } from "../components/Page.tsx";
import { ShareAccessModal } from "../components/ShareAccessModal.tsx";
import type { ElectronWebviewElement } from "../env.d.ts";
import { desktopApi, isFieldOmitted, normalizeNodeId, type StoreCatalogApp } from "../lib/api.ts";
import { Markdown } from "../lib/markdown.tsx";
import { executeWebviewDomCommand } from "../lib/webviewDomBridge.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { MINI_APP_ICON_PRESETS, MiniAppIcon } from "./miniapps/MiniAppIcon.tsx";
import { EventTriggersTab } from "./plans/EventTriggersTab.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

type WallFilter = "all" | MiniAppKind;
type WallSurfaceMode = "mine" | "store";
type ModalTab = "basic" | "permissions" | "automations";

const STORE_CATEGORIES = [
  "全部",
  "个人生活",
  "学习知识",
  "职场办公",
  "内容创作",
  "商业协作",
  "开发极客",
] as const;

function normalizeStoreCategory(raw?: string): string {
  const key = (raw || "").trim().toLowerCase();
  if (!key) return "个人生活";
  if (key === "life" || key === "health" || key === "finance" || key === "个人生活") return "个人生活";
  if (key === "learning" || key === "learn" || key === "study" || key === "学习知识") return "学习知识";
  if (key === "work" || key === "office" || key === "productivity" || key === "职场办公") return "职场办公";
  if (key === "creative" || key === "content" || key === "creation" || key === "内容创作") return "内容创作";
  if (key === "business" || key === "team" || key === "collab" || key === "商业协作") return "商业协作";
  if (key === "dev" || key === "developer" || key === "geek" || key === "code" || key === "开发极客") return "开发极客";
  return raw!.trim();
}

function renderStoreAppIcon(icon?: string, name?: string) {
  const key = (icon || "").trim().toLowerCase();
  const iconProps = { size: 20, strokeWidth: 1.75 };
  switch (key) {
    case "check-circle":
    case "check-circle-2":
      return <CheckCircle2 {...iconProps} />;
    case "book-open":
      return <BookOpen {...iconProps} />;
    case "bookmark-check":
      return <BookmarkCheck {...iconProps} />;
    case "gift":
      return <Gift {...iconProps} />;
    case "heart-pulse":
      return <HeartPulse {...iconProps} />;
    case "languages":
      return <Languages {...iconProps} />;
    case "layers":
      return <Layers {...iconProps} />;
    case "map":
      return <MapIcon {...iconProps} />;
    case "utensils":
      return <Utensils {...iconProps} />;
    case "wallet":
      return <Wallet {...iconProps} />;
    case "briefcase":
      return <Briefcase {...iconProps} />;
    case "pen-tool":
      return <PenTool {...iconProps} />;
    case "code":
    case "code-2":
      return <Code2 {...iconProps} />;
    case "terminal":
      return <Terminal {...iconProps} />;
    case "sparkles":
      return <Sparkles {...iconProps} />;
    case "zap":
      return <Zap {...iconProps} />;
    case "globe":
      return <Globe {...iconProps} />;
    default: {
      // If icon is a single emoji/char (not an ASCII kebab-case slug), display it; otherwise show monogram
      if (icon?.trim() && !/^[a-z0-9-]+$/i.test(icon.trim())) {
        return <span style={{ fontSize: 21, lineHeight: 1 }}>{icon.trim()}</span>;
      }
      return <span style={{ fontSize: 16, fontWeight: 600 }}>{(name || "A").trim()[0] || "A"}</span>;
    }
  }
}

export interface CapturedScreenContext {
  title: string;
  url: string;
  text: string;
  capturedAt: number;
}

export interface PickedDomElement {
  tag: string;
  id: string;
  classes: string[];
  selector: string;
  text: string;
  outerHTML: string;
  computedStyles: {
    color: string;
    backgroundColor: string;
    fontSize: string;
    fontWeight: string;
    padding: string;
    margin: string;
    borderRadius: string;
    display: string;
  };
}

export interface MiniAppSurfaceHandle {
  reload: () => void;
  getCurrentUrl: () => string;
  readLiveScreen: () => Promise<CapturedScreenContext>;
}

interface MiniAppSurfaceProps {
  appId: string;
  appName: string;
  kind: "url" | "html";
  url: string;
  htmlContent: string;
  updatedAt?: number;
  partition: string;
  isElectron: boolean;
  designMode?: boolean;
  onPickElement?: (el: PickedDomElement) => void;
  onDesignModeError?: (msg: string) => void;
  onNavStateChange?: (state: { url: string; loading: boolean }) => void;
}

function formatDomain(rawUrl?: string): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    return parsed.host.replace(/^www\./, "");
  } catch {
    return rawUrl.replace(/^https?:\/\//i, "").split("/")[0] ?? rawUrl;
  }
}

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.cn",
  "org.cn",
  "net.cn",
  "gov.cn",
  "com.hk",
  "com.tw",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.sg",
  "com.au",
  "co.kr",
  "com.br",
  "co.in",
]);

function extractWebHostname(rawUrl?: string): string {
  if (!rawUrl) return "";
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return "";
  try {
    const host = new URL(trimmed).hostname.replace(/^www\./i, "").toLowerCase();
    if (!host || !host.includes(".")) return "";
    if (/^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.|0\.0\.0\.0)/i.test(host)) {
      return "";
    }
    return host;
  } catch {
    return "";
  }
}

function extractRegistrableDomain(hostname: string): string {
  const parts = hostname.split(".").filter(Boolean);
  if (parts.length <= 2) return hostname;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

const MONOGRAM_TINTS: ReadonlyArray<{ bg: string; fg: string; border: string }> = [
  { bg: "#EEF2FF", fg: "#3730A3", border: "rgba(55, 48, 163, 0.14)" },
  { bg: "#ECFDF5", fg: "#065F46", border: "rgba(6, 95, 70, 0.14)" },
  { bg: "#F0F9FF", fg: "#075985", border: "rgba(7, 89, 133, 0.14)" },
  { bg: "#F5F3FF", fg: "#5B21B6", border: "rgba(91, 33, 182, 0.14)" },
  { bg: "#FFFBEB", fg: "#92400E", border: "rgba(146, 64, 14, 0.14)" },
  { bg: "#FFF1F2", fg: "#9F1239", border: "rgba(159, 18, 57, 0.14)" },
];

function getMonogramTint(seed: string): { bg: string; fg: string; border: string } {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return MONOGRAM_TINTS[hash % MONOGRAM_TINTS.length]!;
}

function deriveWebAppMonogram(name?: string, fallbackDomain?: string): string {
  const trimmed = (name || "").trim();
  if (trimmed) {
    const first = trimmed[0]!;
    if (/[\u4e00-\u9fa5]/.test(first)) return first;
    const alnum = trimmed.match(/[a-zA-Z0-9]/);
    if (alnum) return alnum[0].toUpperCase();
  }
  const domainFirst = (fallbackDomain || "").replace(/^www\./i, "").match(/[a-zA-Z0-9]/);
  return (domainFirst ? domainFirst[0] : "A").toUpperCase();
}

function WebAppFavicon({
  app,
  size = 44,
}: {
  app: Pick<
    MiniAppItem,
    "id" | "name" | "kind" | "url" | "appKind" | "iconMode" | "iconPreset" | "cachedIconDataUrl"
  > & { iconUrl?: string };
  size?: number;
}) {
  const appKind = useMemo(() => inferMiniAppKind(app), [app.appKind, app.kind, app.url]);
  const hostname = useMemo(() => extractWebHostname(app.url), [app.url]);
  const rootDomain = useMemo(() => (hostname ? extractRegistrableDomain(hostname) : ""), [hostname]);

  const candidates = useMemo(() => {
    if (app.iconMode === "preset" || appKind !== "web" || !hostname) return [];
    const list: Array<{ src: string; checkSmall: boolean }> = [];
    const explicit = app.iconUrl?.trim() || app.cachedIconDataUrl?.trim();
    if (explicit) {
      list.push({ src: explicit, checkSmall: false });
    }
    const subFavicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=64`;
    if (!list.some((c) => c.src === subFavicon)) {
      list.push({ src: subFavicon, checkSmall: true });
    }
    if (rootDomain && rootDomain !== hostname) {
      const rootFavicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(rootDomain)}&sz=64`;
      if (!list.some((c) => c.src === rootFavicon)) {
        list.push({ src: rootFavicon, checkSmall: true });
      }
    }
    return list;
  }, [app.iconMode, app.iconUrl, app.cachedIconDataUrl, appKind, hostname, rootDomain]);

  const [stageIndex, setStageIndex] = useState(0);

  useEffect(() => {
    setStageIndex(0);
  }, [app.url, app.iconUrl, app.cachedIconDataUrl, app.iconMode]);

  if (app.iconMode === "preset" || appKind !== "web" || !hostname) {
    return <MiniAppIcon app={app} size={size} />;
  }

  const radius = size >= 40 ? 12 : 9;
  const active = candidates[stageIndex];

  if (active) {
    const imgSize = Math.round(size * 0.58);
    return (
      <div
        className="flex shrink-0 items-center justify-center overflow-hidden"
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
        }}
      >
        <img
          key={active.src}
          src={active.src}
          alt=""
          width={imgSize}
          height={imgSize}
          onError={() => setStageIndex((i) => i + 1)}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth === 0 || (active.checkSmall && (img.naturalWidth <= 16 || img.naturalHeight <= 16))) {
              setStageIndex((i) => i + 1);
            }
          }}
          style={{
            width: imgSize,
            height: imgSize,
            borderRadius: 5,
            objectFit: "contain",
          }}
        />
      </div>
    );
  }

  const monogram = deriveWebAppMonogram(app.name, rootDomain || hostname);
  const tint = getMonogramTint(rootDomain || hostname || app.name);

  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-xl select-none"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: tint.bg,
        color: tint.fg,
        border: `0.5px solid ${tint.border}`,
        fontSize: Math.round(size * 0.42),
        fontWeight: 600,
        letterSpacing: "-0.02em",
      }}
    >
      {monogram}
    </div>
  );
}

function stripHtmlPlainText(html?: string): string {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .split(/\r?\n/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function buildThreePaceAppSdkCode(appId: string, apiOrigin: string): string {
  const safeAppId = JSON.stringify(appId || "").replace(/<\//g, "<\\/");
  const safeOrigin = JSON.stringify((apiOrigin || "").replace(/\/+$/, "")).replace(/<\//g, "<\\/");
  return `(function(global){
  if (global.threePaceApp) return;
  var APP_ID = ${safeAppId} || global.__THREEPACE_APP_ID__ || "";
  var API_BASE = ${safeOrigin};
  function getToken() {
    if (typeof global.__THREEPACE_TOKEN__ === "string" && global.__THREEPACE_TOKEN__) return global.__THREEPACE_TOKEN__;
    try {
      var m = /[?&]token=([^&]+)/.exec(global.location && global.location.search || "");
      return m ? decodeURIComponent(m[1]) : "";
    } catch (_e) { return ""; }
  }
  function apiUrl(path) {
    return (API_BASE || "") + path;
  }
  function requestJson(path, opts) {
    var cfg = Object.assign({ credentials: "same-origin" }, opts || {});
    cfg.headers = Object.assign({ Accept: "application/json" }, cfg.headers || {});
    var tok = getToken();
    if (tok && !cfg.headers.Authorization && !cfg.headers.authorization) {
      cfg.headers.Authorization = "Bearer " + tok;
    }
    if (cfg.body !== undefined && typeof cfg.body !== "string") {
      cfg.headers["Content-Type"] = "application/json";
      cfg.body = JSON.stringify(cfg.body);
    }
    return fetch(apiUrl(path), cfg).then(function(res) {
      return res.json().catch(function() { return {}; }).then(function(data) {
        if (!res.ok) {
          var err = new Error((data && (data.error || data.message)) || ("HTTP " + res.status));
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }
  function resolveId(overrideId) {
    var id = overrideId || APP_ID || global.__THREEPACE_APP_ID__ || "";
    if (!id) throw new Error("threePaceApp: missing appId");
    return encodeURIComponent(id);
  }
  var sdk = {
    appId: APP_ID,
    getUser: function(overrideId) {
      return requestJson("/api/mini-apps/" + resolveId(overrideId) + "/sdk-context", { method: "GET" })
        .then(function(res) { return (res && res.user) ? res.user : res; });
    },
    getContext: function(overrideId) {
      return requestJson("/api/mini-apps/" + resolveId(overrideId) + "/sdk-context", { method: "GET" });
    },
    shared: {
      get: function(key, overrideId) {
        return requestJson("/api/mini-apps/" + resolveId(overrideId) + "/state", { method: "GET" })
          .then(function(res) {
            var stateData = (res && (res.stateData || res.state || res.data)) || {};
            return key === undefined ? stateData : stateData[key];
          });
      },
      set: function(keyOrPatch, value, overrideId) {
        var isObj = keyOrPatch && typeof keyOrPatch === "object" && !Array.isArray(keyOrPatch);
        var patch = isObj ? keyOrPatch : (function() { var p = {}; p[keyOrPatch] = value; return p; })();
        var targetId = isObj ? value : overrideId;
        return requestJson("/api/mini-apps/" + resolveId(targetId) + "/state", {
          method: "PATCH",
          body: { patch: patch },
        });
      },
      delete: function(key, overrideId) {
        return requestJson("/api/mini-apps/" + resolveId(overrideId) + "/state", {
          method: "PATCH",
          body: { deleteKeys: Array.isArray(key) ? key : [key] },
        });
      },
      subscribe: function(cbOrKey, maybeCb, overrideId) {
        var keyFilter = typeof cbOrKey === "string" ? cbOrKey : null;
        var cb = typeof cbOrKey === "function" ? cbOrKey : maybeCb;
        var id = (typeof cbOrKey === "string" ? overrideId : maybeCb && typeof maybeCb === "string" ? maybeCb : "") || APP_ID || global.__THREEPACE_APP_ID__ || "";
        if (typeof cb !== "function") return function() {};
        var tok = getToken();
        var evUrl = apiUrl(tok ? "/api/events?token=" + encodeURIComponent(tok) : "/api/events");
        var es = new EventSource(evUrl);
        es.onmessage = function(evt) {
          try {
            var data = JSON.parse(evt.data);
            if (data && (data.type === "miniapp_state_updated" || data.type === "mini_app_state_updated") && (!id || data.appId === id)) {
              var stateData = data.stateData || data.state || {};
              if (keyFilter !== null) cb(stateData[keyFilter], stateData, data);
              else cb(stateData, data);
            }
          } catch (_e) {}
        };
        return function unsubscribe() {
          try { es.close(); } catch (_e) {}
        };
      },
    },
    settings: {
      get: function(key, overrideId) {
        return requestJson("/api/mini-apps/" + resolveId(overrideId) + "/user-settings", { method: "GET" })
          .then(function(res) {
            var settings = (res && (res.settings || res.userSettings || res.data)) || (res && typeof res === "object" && !("ok" in res) ? res : {});
            return key === undefined ? settings : settings[key];
          });
      },
      set: function(keyOrPatch, value, overrideId) {
        var isObj = keyOrPatch && typeof keyOrPatch === "object" && !Array.isArray(keyOrPatch);
        var patch = isObj ? keyOrPatch : (function() { var p = {}; p[keyOrPatch] = value; return p; })();
        var targetId = isObj ? value : overrideId;
        return requestJson("/api/mini-apps/" + resolveId(targetId) + "/user-settings", {
          method: "PATCH",
          body: { patch: patch },
        });
      },
    },
  };
  global.threePaceApp = sdk;
  try { global.dispatchEvent(new CustomEvent("threepace:sdk-ready", { detail: sdk })); } catch (_e) {}
})(typeof window !== "undefined" ? window : globalThis);`;
}

function injectThreePaceAppSdk(html: string, appId: string, apiOrigin: string): string {
  const source = html || "";
  if (source.includes("data-threepace-app-sdk")) return source;
  const scriptTag = `<script data-threepace-app-sdk="1">${buildThreePaceAppSdkCode(appId, apiOrigin)}</script>`;
  if (/<head(?:\s[^>]*)?>/i.test(source)) {
    return source.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}${scriptTag}`);
  }
  if (/<\/head>/i.test(source)) {
    return source.replace(/<\/head>/i, `${scriptTag}</head>`);
  }
  if (/<html(?:\s[^>]*)?>/i.test(source)) {
    return source.replace(/<html(?:\s[^>]*)?>/i, (m) => `${m}<head>${scriptTag}</head>`);
  }
  return `${scriptTag}${source}`;
}

function buildMiniAppSdkPrompt(appName?: string): string {
  const label = appName?.trim() ? `「${appName.trim()}」` : "当前";
  return [
    `请帮我将${label} MiniApp 适配为 3pace 团队协同小程序，直接调用全局注入的 \`window.threePaceApp\` SDK：`,
    "",
    "1. 当前用户身份：`const user = await window.threePaceApp.getUser()`（返回 id / name / role 等，替代本地写死用户）。",
    "2. 团队共享数据迁移：将原存在 `IndexedDB` / `localStorage` 的业务共享数据（列表、记录、单据、协同状态）迁移到 `threePaceApp.shared`：",
    "   - 读取：`const val = await window.threePaceApp.shared.get('key')`（省略 key 返回全部对象）",
    "   - 写入：`await window.threePaceApp.shared.set('key', value)`",
    "   - 实时订阅：`const unsub = window.threePaceApp.shared.subscribe((state) => render(state))`",
    "3. 个人偏好迁移：将主题、筛选、列宽、草稿等个人私有配置迁移到 `threePaceApp.settings`：",
    "   - 读取：`const pref = await window.threePaceApp.settings.get('prefKey')`",
    "   - 写入：`await window.threePaceApp.settings.set('prefKey', value)`",
    "4. 优雅降级：若 `window.threePaceApp` 不存在（脱离 3pace 独立运行时），回退到本地 `localStorage`。",
    "",
    "```js",
    "const sdk = window.threePaceApp;",
    "if (sdk) {",
    "  const me = await sdk.getUser();",
    "  const records = (await sdk.shared.get('records')) || [];",
    "  sdk.shared.subscribe((state) => render(state.records || []));",
    "  const pref = await sdk.settings.get('viewPref');",
    "}",
    "```",
  ].join("\n");
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const SingleMiniAppSurface = memo(
  forwardRef<MiniAppSurfaceHandle, MiniAppSurfaceProps>(function SingleMiniAppSurface(
    {
      appId,
      appName,
      kind,
      url,
      htmlContent,
      updatedAt,
      partition,
      isElectron,
      designMode = false,
      onPickElement,
      onDesignModeError,
      onNavStateChange,
    },
    ref,
  ) {
    const webviewRef = useRef<ElectronWebviewElement | null>(null);
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const latestUrlRef = useRef(url);
    const navCbRef = useRef(onNavStateChange);
    navCbRef.current = onNavStateChange;
    const pickCbRef = useRef(onPickElement);
    pickCbRef.current = onPickElement;
    const designErrCbRef = useRef(onDesignModeError);
    designErrCbRef.current = onDesignModeError;

    const [iframeNonce, setIframeNonce] = useState(0);

    useEffect(() => {
      latestUrlRef.current = url;
      navCbRef.current?.({ url, loading: false });
    }, [appId, url]);

    useImperativeHandle(
      ref,
      () => ({
        reload: () => {
          if (kind === "url" && isElectron && webviewRef.current) {
            try {
              webviewRef.current.reload();
              return;
            } catch {
              // fallback
            }
          }
          setIframeNonce((n) => n + 1);
        },
        getCurrentUrl: () => latestUrlRef.current || url,
        readLiveScreen: async () => {
          const now = Date.now();
          if (kind === "url" && isElectron && webviewRef.current && typeof webviewRef.current.executeJavaScript === "function") {
            try {
              const rawText = await webviewRef.current.executeJavaScript(
                "(document.body ? document.body.innerText : '').slice(0, 4000)",
              );
              let liveTitle = appName;
              try {
                const t = await webviewRef.current.executeJavaScript("document.title || ''");
                if (typeof t === "string" && t.trim()) liveTitle = t.trim();
              } catch {
                // ignore title read failure
              }
              return {
                title: liveTitle,
                url: latestUrlRef.current || url,
                text: typeof rawText === "string" ? rawText.trim() : "",
                capturedAt: now,
              };
            } catch {
              // fallback below
            }
          }

          if (iframeRef.current) {
            try {
              const doc = iframeRef.current.contentDocument;
              if (doc?.body) {
                return {
                  title: doc.title?.trim() || appName,
                  url: kind === "url" ? latestUrlRef.current || url : "local://html-widget",
                  text: (doc.body.innerText || "").slice(0, 4000).trim(),
                  capturedAt: now,
                };
              }
            } catch {
              // cross-origin iframe fallback
            }
          }

          const fallbackText =
            kind === "html"
              ? stripHtmlPlainText(htmlContent).slice(0, 4000)
              : `当前小程序地址：${latestUrlRef.current || url}`;

          return {
            title: appName,
            url: latestUrlRef.current || url || "local://html-widget",
            text: fallbackText,
            capturedAt: now,
          };
        },
      }),
      [appName, htmlContent, isElectron, kind, url],
    );

    useEffect(() => {
      if (kind !== "url" || !isElectron) return;
      const el = webviewRef.current;
      if (!el) return;

      const syncNav = (loading: boolean) => {
        try {
          const cur = el.getURL() || url || "";
          latestUrlRef.current = cur;
          navCbRef.current?.({ url: cur, loading });
        } catch {
          navCbRef.current?.({ url, loading });
        }
      };

      const onNavigate = () => syncNav(false);
      const onStart = () => syncNav(true);
      const onStop = () => syncNav(false);

      el.addEventListener("did-navigate", onNavigate);
      el.addEventListener("did-navigate-in-page", onNavigate);
      el.addEventListener("did-start-loading", onStart);
      el.addEventListener("did-stop-loading", onStop);
      return () => {
        el.removeEventListener("did-navigate", onNavigate);
        el.removeEventListener("did-navigate-in-page", onNavigate);
        el.removeEventListener("did-start-loading", onStart);
        el.removeEventListener("did-stop-loading", onStop);
      };
    }, [appId, kind, url, partition, isElectron]);

    useEffect(() => {
      if (kind !== "url" || !isElectron) return;
      const unsubscribe = desktopApi.subscribeEvents((ev) => {
        if (ev.type !== "mini_app_dom_cmd" || ev.miniAppId !== appId) return;
        const el = webviewRef.current;
        if (!el) {
          void desktopApi.postMiniAppDomResult(appId, {
            requestId: ev.requestId,
            ok: false,
            error: "Mini-app WebView is not currently mounted",
          });
          return;
        }
        void executeWebviewDomCommand(el, ev).then((outcome) => {
          void desktopApi.postMiniAppDomResult(appId, {
            requestId: ev.requestId,
            ok: outcome.ok,
            result: outcome.result,
            error: outcome.error,
          });
        });
      });
      return unsubscribe;
    }, [appId, kind, isElectron]);

    // Orca Design Mode: inject lightweight element-picker overlay into same-origin/proxied MiniApp iframes
    useEffect(() => {
      if (!designMode) return;
      const iframe = iframeRef.current;
      if (!iframe) return;

      let cleanupDoc: (() => void) | null = null;

      const buildCssSelector = (el: Element): string => {
        if (el.id) return `#${el.id}`;
        const parts: string[] = [];
        let cur: Element | null = el;
        let depth = 0;
        while (cur && cur.nodeType === 1 && cur.tagName.toLowerCase() !== "html" && depth < 5) {
          let part = cur.tagName.toLowerCase();
          if (cur.id) {
            parts.unshift(`#${cur.id}`);
            break;
          }
          const cls = typeof cur.className === "string"
            ? cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
            : [];
          if (cls.length > 0) {
            part += `.${cls.join(".")}`;
          } else if (cur.parentElement) {
            const siblings = Array.from(cur.parentElement.children).filter(
              (s) => s.tagName === cur!.tagName,
            );
            if (siblings.length > 1) {
              part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
            }
          }
          parts.unshift(part);
          cur = cur.parentElement;
          depth += 1;
        }
        return parts.join(" > ");
      };

      const attachOverlay = () => {
        cleanupDoc?.();
        cleanupDoc = null;
        try {
          const doc = iframe.contentDocument;
          const win = iframe.contentWindow;
          if (!doc || !doc.body || !win) return;

          const overlay = doc.createElement("div");
          overlay.id = "__tp-orca-picker-overlay";
          overlay.style.cssText =
            "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #0D0D0D;background:rgba(13,13,13,0.08);border-radius:4px;display:none;box-sizing:border-box;transition:all 40ms ease;";

          const tagLabel = doc.createElement("div");
          tagLabel.style.cssText =
            "position:absolute;top:-22px;left:-2px;background:#0D0D0D;color:#fff;font-family:-apple-system,BlinkMacSystemFont,ui-monospace,monospace;font-size:10px;font-weight:600;padding:2px 6px;border-radius:4px;white-space:nowrap;line-height:1.3;box-shadow:0 2px 6px rgba(0,0,0,0.2);";
          overlay.appendChild(tagLabel);
          doc.body.appendChild(overlay);

          const isOverlayNode = (n: EventTarget | null) =>
            n === overlay || n === tagLabel || (n instanceof Node && overlay.contains(n));

          const onMouseMove = (e: MouseEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target || isOverlayNode(target) || target === doc.documentElement) {
              overlay.style.display = "none";
              return;
            }
            const rect = target.getBoundingClientRect();
            overlay.style.display = "block";
            overlay.style.left = `${rect.left}px`;
            overlay.style.top = `${rect.top}px`;
            overlay.style.width = `${rect.width}px`;
            overlay.style.height = `${rect.height}px`;
            const cls =
              typeof target.className === "string" && target.className.trim()
                ? `.${target.className.trim().split(/\s+/)[0]}`
                : "";
            tagLabel.textContent = `<${target.tagName.toLowerCase()}>${target.id ? `#${target.id}` : cls}`;
            if (rect.top < 24) {
              tagLabel.style.top = `${rect.height + 2}px`;
            } else {
              tagLabel.style.top = "-22px";
            }
          };

          const onMouseLeave = () => {
            overlay.style.display = "none";
          };

          const onClick = (e: MouseEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target || isOverlayNode(target) || target === doc.documentElement) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            const cs = win.getComputedStyle(target);
            const classes =
              typeof target.className === "string"
                ? target.className.trim().split(/\s+/).filter(Boolean)
                : [];
            const rawHtml = (target.outerHTML || "").replace(/\s+/g, " ").trim();
            const picked: PickedDomElement = {
              tag: target.tagName.toLowerCase(),
              id: target.id || "",
              classes,
              selector: buildCssSelector(target),
              text: (target.innerText || target.textContent || "").trim().slice(0, 400),
              outerHTML: rawHtml.length > 1500 ? `${rawHtml.slice(0, 1500)}…` : rawHtml,
              computedStyles: {
                color: cs.color || "",
                backgroundColor: cs.backgroundColor || "",
                fontSize: cs.fontSize || "",
                fontWeight: cs.fontWeight || "",
                padding: cs.padding || "",
                margin: cs.margin || "",
                borderRadius: cs.borderRadius || "",
                display: cs.display || "",
              },
            };
            pickCbRef.current?.(picked);
          };

          doc.addEventListener("mousemove", onMouseMove, true);
          doc.addEventListener("mouseleave", onMouseLeave, true);
          doc.addEventListener("click", onClick, true);
          const prevCursor = doc.body.style.cursor;
          doc.body.style.cursor = "crosshair";

          cleanupDoc = () => {
            try {
              doc.removeEventListener("mousemove", onMouseMove, true);
              doc.removeEventListener("mouseleave", onMouseLeave, true);
              doc.removeEventListener("click", onClick, true);
              doc.body.style.cursor = prevCursor;
              overlay.remove();
            } catch {
              // ignore cleanup errors if iframe navigated
            }
          };
        } catch {
          designErrCbRef.current?.(
            "当前小程序页面为跨域外部站点，浏览器安全策略阻止直接注入元素点选（本地 HTML / 同源代理小程序可直接点选）。",
          );
        }
      };

      attachOverlay();
      iframe.addEventListener("load", attachOverlay);
      return () => {
        iframe.removeEventListener("load", attachOverlay);
        cleanupDoc?.();
      };
    }, [designMode, appId, iframeNonce, updatedAt]);

    // Ensure window.threePaceApp SDK shim is injected into same-origin local HTML iframes
    useEffect(() => {
      if (kind !== "html") return;
      const iframe = iframeRef.current;
      if (!iframe) return;

      const ensureSdkInjected = () => {
        try {
          const win = iframe.contentWindow as (Window & { threePaceApp?: unknown }) | null;
          const doc = iframe.contentDocument;
          if (!win || !doc || win.threePaceApp) return;
          const script = doc.createElement("script");
          script.setAttribute("data-threepace-app-sdk", "1");
          script.textContent = buildThreePaceAppSdkCode(appId, API_ORIGIN);
          const parent = doc.head || doc.documentElement || doc.body;
          if (parent) {
            parent.insertBefore(script, parent.firstChild);
          }
        } catch {
          // ignore cross-origin or detached iframe errors
        }
      };

      ensureSdkInjected();
      iframe.addEventListener("load", ensureSdkInjected);
      return () => {
        iframe.removeEventListener("load", ensureSdkInjected);
      };
    }, [kind, appId, iframeNonce, updatedAt]);

    if (kind === "url" && isElectron && url) {
      return (
        <webview
          key={`${appId}:${partition}`}
          ref={webviewRef}
          src={url}
          partition={partition}
          allowpopups={true}
          className="h-full w-full flex-1"
          style={{ background: "#ffffff" }}
        />
      );
    }

    if (kind === "html") {
      if (appId) {
        const renderUrl = `${API_ORIGIN}/api/mini-apps/${encodeURIComponent(appId)}/render?v=${encodeURIComponent(String(updatedAt || 0))}`;
        return (
          <iframe
            key={`${appId}:html:${iframeNonce}:${updatedAt || 0}`}
            ref={iframeRef}
            title={appName}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            src={renderUrl}
            className="h-full w-full flex-1 border-0"
            style={{ background: "#ffffff" }}
          />
        );
      }
      return (
        <iframe
          key={`${appId}:html:${iframeNonce}`}
          ref={iframeRef}
          title={appName}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          srcDoc={injectThreePaceAppSdk(htmlContent, appId, API_ORIGIN)}
          className="h-full w-full flex-1 border-0"
          style={{ background: "#ffffff" }}
        />
      );
    }

    if (url) {
      return (
        <iframe
          key={`${appId}:url:${iframeNonce}`}
          ref={iframeRef}
          title={appName}
          src={url}
          className="h-full w-full flex-1 border-0 bg-white"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
        />
      );
    }

    return null;
  }),
  (prev, next) =>
    prev.appId === next.appId &&
    prev.url === next.url &&
    prev.htmlContent === next.htmlContent &&
    prev.updatedAt === next.updatedAt &&
    prev.partition === next.partition &&
    prev.kind === next.kind &&
    prev.isElectron === next.isElectron &&
    prev.designMode === next.designMode,
);

interface LiveStreamChunk {
  messageId: string;
  botId: string;
  text: string;
}

/** Dedicated, sleek 360px MiniApp AI Side Panel with 1-click live screen capture. */
function MiniAppAiSidePanel({
  activeApp,
  onReadScreen,
  preferredThreadId,
}: {
  activeApp: MiniAppItem;
  onReadScreen: () => Promise<CapturedScreenContext | null>;
  preferredThreadId?: string;
}) {
  const { snapshot, sendMessage, resolveActionCard, refreshSnapshot } = useAppState();

  const assistantBot = useMemo(
    () => snapshot.bots.find((b) => b.id === snapshot.me.assistantBotId) ?? snapshot.bots[0] ?? null,
    [snapshot.bots, snapshot.me.assistantBotId],
  );

  const switcherOptions = useMemo(() => {
    const botOpts = snapshot.bots.map((b) => ({
      value: b.dmThreadId,
      label: `${b.name} · ${b.model}`,
      description: b.title || "专属 AI 成员",
    }));
    const groupOpts = snapshot.groups.map((g) => ({
      value: g.threadId,
      label: `群聊 · ${g.name}`,
      description: `${(g.memberBotIds ?? []).length} 个 Bot 协同`,
    }));
    return [...botOpts, ...groupOpts];
  }, [snapshot.bots, snapshot.groups]);

  const [selectedThreadId, setSelectedThreadId] = useState<string>(
    () => preferredThreadId || assistantBot?.dmThreadId || switcherOptions[0]?.value || "",
  );

  useEffect(() => {
    if (preferredThreadId && switcherOptions.some((o) => o.value === preferredThreadId)) {
      setSelectedThreadId(preferredThreadId);
    }
  }, [preferredThreadId, switcherOptions]);
  const [draft, setDraft] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [capturedCtx, setCapturedCtx] = useState<CapturedScreenContext | null>(null);
  const [stopping, setStopping] = useState(false);
  const [streamsByMsgId, setStreamsByMsgId] = useState<Record<string, LiveStreamChunk>>({});

  const endRef = useRef<HTMLDivElement | null>(null);

  const activeThreadId =
    selectedThreadId && switcherOptions.some((o) => o.value === selectedThreadId)
      ? selectedThreadId
      : switcherOptions[0]?.value || "";

  const messages = useMemo(
    () => (activeThreadId ? snapshot.messagesByThread[activeThreadId] ?? [] : []),
    [snapshot.messagesByThread, activeThreadId],
  );

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  useEffect(() => {
    setCapturedCtx(null);
  }, [activeApp.id]);

  useEffect(() => {
    setStreamsByMsgId({});
    if (!activeThreadId) return;
    return desktopApi.subscribeEvents((ev) => {
      if (ev.type === "stream_delta" && ev.threadId === activeThreadId) {
        setStreamsByMsgId((prev) => {
          const prevChunk = prev[ev.messageId];
          return {
            ...prev,
            [ev.messageId]: {
              messageId: ev.messageId,
              botId: ev.botId,
              text: `${prevChunk?.text ?? ""}${ev.delta}`,
            },
          };
        });
      } else if (ev.type === "stream_done" && ev.threadId === activeThreadId) {
        setStreamsByMsgId((prev) => {
          if (!(ev.messageId in prev)) return prev;
          const copy = { ...prev };
          delete copy[ev.messageId];
          return copy;
        });
        void refreshSnapshot();
      }
    });
  }, [activeThreadId, refreshSnapshot]);

  const activeStreams = useMemo(() => Object.values(streamsByMsgId), [streamsByMsgId]);
  const orphanStreams = useMemo(() => {
    const known = new Set(messages.map((m) => m.id));
    return activeStreams.filter((s) => !known.has(s.messageId));
  }, [activeStreams, messages]);

  const busyBots = useMemo(() => {
    if (!activeThreadId) return [];
    const grp = snapshot.groups.find((g) => g.threadId === activeThreadId);
    if (grp) {
      return snapshot.bots.filter((b) => (grp.memberBotIds ?? []).includes(b.id) && b.busy);
    }
    const dmBot = snapshot.bots.find((b) => b.dmThreadId === activeThreadId);
    return dmBot?.busy ? [dmBot] : [];
  }, [activeThreadId, snapshot.groups, snapshot.bots]);

  const isBusy = busyBots.length > 0 || activeStreams.length > 0;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, activeStreams.length, activeThreadId]);

  const handleCaptureScreen = async () => {
    setCapturing(true);
    try {
      const snap = await onReadScreen();
      if (snap) {
        setCapturedCtx(snap);
      }
    } finally {
      setCapturing(false);
    }
  };

  const handleStop = async () => {
    if (!activeThreadId || stopping) return;
    setStopping(true);
    try {
      await desktopApi.stopThread(activeThreadId);
      setStreamsByMsgId({});
      await refreshSnapshot();
    } finally {
      setStopping(false);
    }
  };

  const handleSend = async () => {
    const userText = draft.trim();
    if (!userText || !activeThreadId) return;
    setDraft("");

    let fullPrompt = userText;
    if (capturedCtx) {
      const snippet = capturedCtx.text.trim() || "（当前画面无可见文本）";
      fullPrompt = `【小程序画面：${capturedCtx.title || activeApp.name}】\n${
        capturedCtx.url ? `地址：${capturedCtx.url}\n` : ""
      }画面内容摘要：\n\`\`\`text\n${snippet}\n\`\`\`\n\n${userText}`;
      setCapturedCtx(null);
    }

    await sendMessage(activeThreadId, fullPrompt);
  };

  return (
    <aside
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-panel)", borderLeft: "0.5px solid var(--edge-hairline)" }}
    >
      {/* Clean Header: Bot / Model Switcher */}
      <div
        className="flex flex-col gap-2 px-3.5 py-3"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-primary)" }}>
            小程序 AI 助手
          </span>
          <span className="truncate" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
            {activeApp.name}
          </span>
        </div>

        <SelectMenu
          value={activeThreadId}
          onChange={setSelectedThreadId}
          options={switcherOptions}
          placeholder="选择 AI 成员或群聊…"
          className="w-full"
        />
      </div>

      {/* Smooth Conversation Stream */}
      <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
        {messages.length === 0 && orphanStreams.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <div style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-secondary)" }}>
              边看「{activeApp.name}」边问 AI
            </div>
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", lineHeight: 1.5, maxWidth: 240 }}>
              点击下方「读取当前小程序画面」，即可一键提取页面实时文字与表格数据交给 Bot 分析。
            </div>
          </div>
        ) : null}

        {messages.map((msg) => {
          if (msg.role === "system") {
            return (
              <div key={msg.id} className="text-center" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                {msg.text}
              </div>
            );
          }

          if (msg.role === "user") {
            return (
              <div key={msg.id} className="flex w-full justify-end">
                <div
                  className="max-w-[86%] rounded-[15px] px-3 py-2 whitespace-pre-wrap break-words"
                  style={{
                    background: "var(--bubble-user)",
                    color: "var(--bubble-user-ink)",
                    fontSize: 12.5,
                    lineHeight: 1.55,
                  }}
                >
                  {msg.text.length > 320 && msg.text.startsWith("【小程序画面：")
                    ? `${msg.text.split("```\n\n").pop() ?? msg.text.slice(-240)}（已附小程序画面）`
                    : msg.text}
                </div>
              </div>
            );
          }

          const bot = msg.senderBotId ? botMap.get(msg.senderBotId) : undefined;
          const liveStream = streamsByMsgId[msg.id];
          const displayText =
            liveStream && liveStream.text.length >= (msg.text?.length ?? 0) ? liveStream.text : msg.text;

          return (
            <div key={msg.id} className="flex items-start gap-2">
              <BotAvatar
                bot={bot ?? { id: msg.senderBotId ?? msg.id, name: msg.senderName ?? "AI" }}
                size={24}
                showBusyDot
              />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <div className="flex items-center gap-1.5">
                  <span style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-secondary)" }}>
                    {msg.senderName ?? bot?.name ?? "AI"}
                  </span>
                  {liveStream ? (
                    <span style={{ fontSize: 10, color: "var(--ink-muted)" }}>输出中…</span>
                  ) : null}
                </div>
                {displayText ? (
                  <div
                    className="max-w-[94%] rounded-[15px] px-3 py-2 break-words"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 12.5,
                      lineHeight: 1.58,
                    }}
                  >
                    <Markdown text={displayText} />
                    {liveStream ? (
                      <span className="ml-0.5 inline-block animate-pulse" style={{ color: "var(--ink-tertiary)" }}>
                        ▍
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {msg.actionCard ? (
                  <ActionCardView
                    card={msg.actionCard}
                    onResolve={(d) => void resolveActionCard(msg.actionCard!.id, d)}
                  />
                ) : null}
              </div>
            </div>
          );
        })}

        {orphanStreams.map((stream) => {
          const bot = botMap.get(stream.botId);
          return (
            <div key={`stream-${stream.messageId}`} className="flex items-start gap-2">
              <BotAvatar bot={bot ?? { id: stream.botId, name: "AI", busy: true }} size={24} showBusyDot />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <span style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  {bot?.name ?? "AI"}
                </span>
                <div
                  className="max-w-[94%] rounded-[15px] px-3 py-2 whitespace-pre-wrap break-words"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 12.5,
                    lineHeight: 1.52,
                  }}
                >
                  {stream.text || "正在思考…"}
                  <span className="ml-0.5 inline-block animate-pulse" style={{ color: "var(--ink-tertiary)" }}>
                    ▍
                  </span>
                </div>
              </div>
            </div>
          );
        })}

        <div ref={endRef} />
      </div>

      {/* Bottom Action Chip + Sleek Composer */}
      <div className="shrink-0 p-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
          {capturedCtx ? (
            <div
              className="inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1"
              style={{
                background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                color: "var(--status-online)",
                fontSize: 11,
                fontWeight: 550,
              }}
            >
              <Check size={11} strokeWidth={2.5} />
              <span className="truncate">
                已读取「{capturedCtx.title || activeApp.name}」({capturedCtx.text.length} 字)
              </span>
              <button
                type="button"
                aria-label="移除画面上下文"
                onClick={() => setCapturedCtx(null)}
                className="ml-0.5 rounded-full p-0.5 hover:bg-[var(--bg-hover)]"
              >
                <X size={10.5} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={capturing}
              onClick={() => void handleCaptureScreen()}
              className="tp-chip"
              style={{ height: 26, fontSize: 11.5 }}
            >
              {capturing ? <Loader2 size={11.5} className="animate-spin" /> : <ScanText size={11.5} />}
              <span>读取当前小程序画面</span>
            </button>
          )}

          {isBusy ? (
            <button
              type="button"
              disabled={stopping}
              onClick={() => void handleStop()}
              className="tp-chip"
              style={{ height: 26, fontSize: 11 }}
            >
              <Square size={10} /> 停止
            </button>
          ) : null}
        </div>

        <div
          className="flex items-end gap-1.5 rounded-[12px] p-2"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <textarea
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              capturedCtx
                ? "基于刚读取的小程序画面提问，如：核对异常数据…"
                : "输入问题，或点上方读取当前画面…"
            }
            className="flex-1 resize-none border-0 bg-transparent outline-none"
            style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
          />
          <Button size="xs" variant="primary" onClick={() => void handleSend()} disabled={!draft.trim()}>
            <Send size={11.5} />
          </Button>
        </div>
      </div>
    </aside>
  );
}

const APP_KIND_META: Record<MiniAppKind, { shortLabel: string; label: string }> = {
  web: { shortLabel: "网页", label: "网页应用" },
  ide: { shortLabel: "IDE 程序", label: "本地 IDE 程序" },
  automation: { shortLabel: "自动化", label: "自动化程序" },
};

function makeLocalAutoId(): string {
  return `auto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const DEFAULT_HTML_MINIAPP_TEMPLATE = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>3pace 小程序</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 24px; color: #111; background: #fff; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { font-size: 13px; color: #666; margin: 0; }
  </style>
</head>
<body>
  <h1>内置小程序</h1>
  <p>可直接在此编写 HTML / CSS / JS，或召唤右侧 AI 共同修改。</p>
</body>
</html>`;

interface MiniAppOwnershipInfo {
  isOwner: boolean;
  ownerName: string;
  sharedByName?: string;
  metaText: string;
  roleLabel?: "管理员" | "维护者" | "仅查看";
}

function resolveMiniAppOwnership(app: MiniAppItem, me: UserProfile): MiniAppOwnershipInfo {
  const meName = (me.name || "").trim();
  const rawOwner = (app.ownerName || "").trim();
  const rawSharer = (app.sharedByName || "").trim();
  const isSharedFromPeer = Boolean(
    app.sharedByFriendId ||
      rawSharer ||
      (rawOwner && rawOwner !== "我" && (!meName || rawOwner.toLowerCase() !== meName.toLowerCase())),
  );

  if (!isSharedFromPeer) {
    const sharedCount = app.visibility === "shared" ? (app.accessGrants?.length ?? 0) : 0;
    return {
      isOwner: true,
      ownerName: rawOwner || meName || "我",
      metaText: sharedCount > 0 ? `主人：我 · 已共享给 ${sharedCount} 人` : "我的",
    };
  }

  const myIds = new Set(
    [me.id, me.irohNodeId, me.name]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .flatMap((v) => {
        const trimmed = v.trim().toLowerCase();
        const normNode = normalizeNodeId(v);
        return normNode && normNode !== trimmed ? [trimmed, normNode] : [trimmed];
      }),
  );
  const grants = Array.isArray(app.accessGrants) ? app.accessGrants : [];
  const selfGrant = grants.find((g) => {
    if (g.targetKind !== "friend") return false;
    const rawTarget = (g.targetId ?? "").trim().toLowerCase();
    const normTarget = normalizeNodeId(g.targetId);
    const normName = (g.targetName ?? "").trim().toLowerCase();
    return (
      rawTarget === "me" ||
      (rawTarget.length > 0 && myIds.has(rawTarget)) ||
      (normTarget.length > 0 && myIds.has(normTarget)) ||
      (normName.length > 0 && myIds.has(normName))
    );
  });
  const projectGrant =
    !selfGrant && app.projectId
      ? grants.find((g) => g.targetKind === "project" && g.targetId === app.projectId)
      : undefined;
  const level = normalizeFileAccessLevel((selfGrant ?? projectGrant)?.access);
  const roleLabel: "管理员" | "维护者" | "仅查看" =
    level === "admin" ? "管理员" : level === "maintainer" ? "维护者" : "仅查看";
  const sharer = rawSharer || rawOwner || "好友";

  return {
    isOwner: false,
    ownerName: rawOwner || sharer,
    sharedByName: sharer,
    metaText: `由 ${sharer} 共享`,
    roleLabel,
  };
}

function MiniAppWallCard({
  app,
  projectName,
  ownership,
  isRunning,
  onOpen,
  onTogglePin,
  onEdit,
  onDelete,
}: {
  app: MiniAppItem;
  projectName?: string | null;
  ownership: MiniAppOwnershipInfo;
  isRunning?: boolean;
  onOpen: () => void;
  onTogglePin: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const appKind = inferMiniAppKind(app);
  const kindMeta = APP_KIND_META[appKind];
  const domain = formatDomain(app.url);
  const autoCount = (app.automations ?? []).length;

  const subtitle =
    app.kind === "html"
      ? app.description || "内置 HTML / JS 代码程序"
      : appKind === "ide"
        ? domain || app.localPath || app.startCommand || app.description || "本地 IDE 程序"
        : appKind === "automation"
          ? app.description || domain || app.startCommand || "专属自动化程序"
          : domain || app.description || "网页应用";

  const secondaryHint =
    app.kind === "url" && appKind === "web" && domain && app.description
      ? app.description
      : app.kind === "url" && appKind === "ide" && (app.localPath || app.startCommand) && domain
        ? app.startCommand || app.localPath
        : null;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className="tp-press group flex items-center justify-between gap-3.5 rounded-[14px] px-4 py-3.5 text-left transition-all hover:shadow-[var(--shadow-float)]"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
        cursor: "pointer",
      }}
    >
      {/* Left: 44x44 Crisp App Icon */}
      <WebAppFavicon app={app} size={44} />

      {/* Middle: App Name + Type Badge + Project Tag + Automation Count + Owner/Sharer */}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="truncate"
            style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)", lineHeight: 1.25 }}
          >
            {app.name}
          </span>

          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              fontSize: 10.5,
              fontWeight: 500,
              color: isRunning ? "var(--status-online)" : "var(--ink-tertiary)",
            }}
          >
            {isRunning ? (
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--status-online)" }} />
            ) : null}
            {isRunning ? "运行中" : app.kind === "html" ? "内置代码" : kindMeta.shortLabel}
          </span>

          {projectName ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 10.5,
                fontWeight: 500,
                color: "var(--ink-tertiary)",
              }}
            >
              <FolderKanban size={10} />
              <span className="max-w-[96px] truncate">{projectName}</span>
            </span>
          ) : null}

          {autoCount > 0 ? (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5"
              title={`已绑定 ${autoCount} 个专属自动化`}
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 10.5,
                fontWeight: 500,
                color: "var(--ink-secondary)",
              }}
            >
              <Zap size={9.5} strokeWidth={2} />
              <span>{autoCount}</span>
            </span>
          ) : null}
        </div>

        <div
          className="mt-1 truncate"
          style={{
            fontSize: 12,
            color: domain ? "var(--ink-secondary)" : "var(--ink-tertiary)",
          }}
        >
          {subtitle}
        </div>

        {secondaryHint ? (
          <div className="mt-0.5 truncate" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            {secondaryHint}
          </div>
        ) : null}

        <div className="mt-1 flex flex-wrap items-center gap-1.5" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
          <span className="truncate">{ownership.metaText}</span>
          {ownership.roleLabel ? (
            <span
              className="inline-flex shrink-0 items-center rounded-full px-1.5 py-[1px]"
              style={{
                fontSize: 10,
                fontWeight: 500,
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
              }}
            >
              {ownership.roleLabel}
            </span>
          ) : null}
        </div>
      </div>

      {/* Right: Clean Hover Actions (固定 / 打开 / 设置) */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
          onKeyDown={(e) => e.stopPropagation()}
          className="tp-chip opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
          style={{ height: 26, fontSize: 11.5, padding: "0 9px" }}
        >
          打开
          <ArrowUpRight size={11.5} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          aria-label={app.pinnedToNav ? `取消固定 ${app.name}` : `固定到一级导航 ${app.name}`}
          title={app.pinnedToNav ? "取消固定" : "固定到一级导航"}
          onClick={(e) => {
            e.stopPropagation();
            onTogglePin();
          }}
          onKeyDown={(e) => e.stopPropagation()}
          className={cn(
            "tp-icon-btn tp-icon-btn-sm transition-opacity",
            app.pinnedToNav
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 focus:opacity-100",
          )}
          style={{
            color: app.pinnedToNav ? "var(--ink-primary)" : "var(--ink-muted)",
            background: app.pinnedToNav ? "var(--bg-subtle)" : undefined,
          }}
        >
          <Pin size={13.5} className={app.pinnedToNav ? "fill-current" : ""} />
        </button>
        <button
          type="button"
          aria-label={`设置小程序 ${app.name}`}
          title="小程序设置"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          onKeyDown={(e) => e.stopPropagation()}
          className="tp-icon-btn tp-icon-btn-sm opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
          style={{ color: "var(--ink-muted)" }}
        >
          <Settings2 size={13.5} />
        </button>
        <button
          type="button"
          aria-label={`删除小程序 ${app.name}`}
          title="删除小程序"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          onKeyDown={(e) => e.stopPropagation()}
          className="tp-icon-btn tp-icon-btn-sm opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
          style={{ color: "var(--ink-muted)" }}
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}

function HairlineSegment<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
}) {
  return (
    <div
      role="tablist"
      className="inline-flex shrink-0 items-center"
      style={{
        padding: 2,
        gap: 2,
        borderRadius: 8,
        border: "0.5px solid var(--edge-hairline)",
        background: "transparent",
      }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className="tp-focus-ring cursor-pointer border-0 transition-colors"
            style={{
              height: 24,
              padding: "0 10px",
              borderRadius: 6,
              background: active ? "var(--bg-subtle)" : "transparent",
              color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
              fontSize: 12,
              fontWeight: active ? 500 : 450,
              whiteSpace: "nowrap",
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface MiniAppEditorModalProps {
  open: boolean;
  editingApp: MiniAppItem | null;
  projects: Project[];
  bots: Bot[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onDelete?: (app: MiniAppItem) => Promise<void>;
}

function MiniAppEditorModal({
  open,
  editingApp,
  projects,
  bots,
  onClose,
  onSaved,
  onDelete,
}: MiniAppEditorModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>("basic");

  // Tab 1: 基础与启动
  const [sourceKind, setSourceKind] = useState<"url" | "html">("url");
  const [appKind, setAppKind] = useState<MiniAppKind>("web");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState<string>("");
  const [url, setUrl] = useState("https://");
  const [htmlContent, setHtmlContent] = useState("");
  const [htmlHydrationState, setHtmlHydrationState] = useState<"ready" | "loading" | "error">("ready");
  const [htmlLoadError, setHtmlLoadError] = useState<string | null>(null);
  const [htmlDirty, setHtmlDirty] = useState(false);
  const [htmlRetryNonce, setHtmlRetryNonce] = useState(0);
  const [localPath, setLocalPath] = useState("");
  const [startCommand, setStartCommand] = useState("");
  const [iconMode, setIconMode] = useState<MiniAppIconMode>("auto");
  const [iconPreset, setIconPreset] = useState<MiniAppIconPreset>("globe");
  const [cachedIconDataUrl, setCachedIconDataUrl] = useState<string | undefined>(undefined);
  const [fetchingFavicon, setFetchingFavicon] = useState(false);
  const [faviconHint, setFaviconHint] = useState<string | null>(null);
  const [modalSdkCopied, setModalSdkCopied] = useState(false);

  // Tab 2: 权限设置
  const [readDefaultAllow, setReadDefaultAllow] = useState(true);
  const [writeRequiresConfirm, setWriteRequiresConfirm] = useState(true);
  const [isolateSession, setIsolateSession] = useState(true);
  const [botAccessScope, setBotAccessScope] = useState<"all" | "selected">("all");
  const [allowedBotIds, setAllowedBotIds] = useState<string[]>([]);

  // Tab 3: 专属自动化
  const [automations, setAutomations] = useState<MiniAppAutomation[]>([]);
  const [addingAuto, setAddingAuto] = useState(false);
  const [draftAutoName, setDraftAutoName] = useState("");
  const [draftAutoTrigger, setDraftAutoTrigger] = useState<"manual" | "schedule">("manual");
  const [draftAutoSchedule, setDraftAutoSchedule] = useState("每天 09:00");
  const [draftAutoPrompt, setDraftAutoPrompt] = useState("");
  const [runningAutoId, setRunningAutoId] = useState<string | null>(null);
  const [autoFeedback, setAutoFeedback] = useState<Record<string, string>>({});

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const editingAppRef = useRef(editingApp);
  editingAppRef.current = editingApp;
  const editingAppIdKey = editingApp?.id ?? null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const current = editingAppRef.current;
    setActiveTab("basic");
    setFaviconHint(null);
    setSaveError(null);
    setAddingAuto(false);
    setDraftAutoName("");
    setDraftAutoTrigger("manual");
    setDraftAutoSchedule("每天 09:00");
    setDraftAutoPrompt("");
    setAutoFeedback({});

    if (current) {
      const inferredKind = inferMiniAppKind(current);
      const perms = normalizeMiniAppPermissions(current);
      setSourceKind(current.kind === "html" ? "html" : "url");
      setAppKind(inferredKind);
      setName(current.name);
      setDescription(current.description ?? "");
      setProjectId(current.projectId ?? "");
      setUrl(current.url ?? (inferredKind === "web" ? "https://" : ""));
      setHtmlDirty(false);
      setHtmlLoadError(null);
      if (current.kind === "html" && (isFieldOmitted(current, "htmlContent") || !current.htmlContent)) {
        setHtmlContent("");
        setHtmlHydrationState("loading");
        void desktopApi
          .fetchMiniAppById(current.id)
          .then((full) => {
            if (cancelled) return;
            if (!full || isFieldOmitted(full, "htmlContent") || typeof full.htmlContent !== "string") {
              setHtmlHydrationState("error");
              setHtmlLoadError("加载 HTML 源码失败，已锁定源码编辑以防覆盖。可点击重试，或仅保存基本信息。");
              return;
            }
            setHtmlContent(full.htmlContent);
            setHtmlHydrationState("ready");
            setHtmlLoadError(null);
          })
          .catch(() => {
            if (cancelled) return;
            setHtmlHydrationState("error");
            setHtmlLoadError("加载 HTML 源码失败，已锁定源码编辑以防覆盖。可点击重试，或仅保存基本信息。");
          });
      } else {
        setHtmlContent(current.htmlContent ?? "");
        setHtmlHydrationState("ready");
      }
      setLocalPath(current.localPath ?? "");
      setStartCommand(current.startCommand ?? "");
      setIconMode(current.iconMode === "preset" ? "preset" : "auto");
      setIconPreset(
        (current.iconPreset as MiniAppIconPreset | undefined) ||
          (current.kind === "html"
            ? "code"
            : inferredKind === "ide"
              ? "terminal"
              : inferredKind === "automation"
                ? "zap"
                : "globe"),
      );
      setCachedIconDataUrl(current.cachedIconDataUrl);

      setReadDefaultAllow(perms.readDefaultAllow);
      setWriteRequiresConfirm(perms.writeRequiresConfirm);
      setIsolateSession(perms.isolateSession);
      const rawAllowed = current.permissions?.allowedBotIds;
      if (Array.isArray(rawAllowed)) {
        setBotAccessScope("selected");
        setAllowedBotIds(rawAllowed);
      } else {
        setBotAccessScope("all");
        setAllowedBotIds([]);
      }
      setAutomations(current.automations ? [...current.automations] : []);
    } else {
      setSourceKind("url");
      setAppKind("web");
      setName("");
      setDescription("");
      setProjectId("");
      setUrl("https://");
      setHtmlContent("");
      setHtmlHydrationState("ready");
      setHtmlLoadError(null);
      setHtmlDirty(false);
      setLocalPath("");
      setStartCommand("");
      setIconMode("auto");
      setIconPreset("globe");
      setCachedIconDataUrl(undefined);
      setReadDefaultAllow(true);
      setWriteRequiresConfirm(true);
      setIsolateSession(true);
      setBotAccessScope("all");
      setAllowedBotIds([]);
      setAutomations([]);
    }
    return () => {
      cancelled = true;
    };
  }, [open, editingAppIdKey]);

  const handleRetryHtmlLoad = useCallback(() => {
    const current = editingAppRef.current;
    if (!current || current.kind !== "html") return;
    setHtmlRetryNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!open || htmlRetryNonce === 0) return;
    const current = editingAppRef.current;
    if (!current || current.kind !== "html") return;
    let cancelled = false;
    setHtmlHydrationState("loading");
    setHtmlLoadError(null);
    void desktopApi
      .fetchMiniAppById(current.id)
      .then((full) => {
        if (cancelled) return;
        if (!full || isFieldOmitted(full, "htmlContent") || typeof full.htmlContent !== "string") {
          setHtmlHydrationState("error");
          setHtmlLoadError("加载 HTML 源码失败，已锁定源码编辑以防覆盖。可点击重试，或仅保存基本信息。");
          return;
        }
        setHtmlContent(full.htmlContent);
        setHtmlDirty(false);
        setHtmlHydrationState("ready");
        setHtmlLoadError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setHtmlHydrationState("error");
        setHtmlLoadError("加载 HTML 源码失败，已锁定源码编辑以防覆盖。可点击重试，或仅保存基本信息。");
      });
    return () => {
      cancelled = true;
    };
  }, [open, htmlRetryNonce]);

  const projectOptions = useMemo(
    () => [
      { value: "", label: "不绑定项目" },
      ...projects.map((p) => ({ value: p.id, label: p.name })),
    ],
    [projects],
  );

  const handleSourceKindChange = (nextSource: "url" | "html") => {
    setSourceKind(nextSource);
    if (nextSource === "html") {
      const isExistingHtml = editingApp?.kind === "html";
      if (!isExistingHtml && !htmlContent.trim()) {
        setHtmlContent(DEFAULT_HTML_MINIAPP_TEMPLATE);
        setHtmlDirty(true);
      }
      if (appKind === "web") setAppKind("ide");
      if (iconMode === "preset") setIconPreset("code");
    } else {
      if (!url.trim()) setUrl("https://");
      if (iconMode === "preset") {
        setIconPreset(appKind === "ide" ? "terminal" : appKind === "automation" ? "zap" : "globe");
      }
    }
  };

  const handleKindChange = (nextKind: MiniAppKind) => {
    setAppKind(nextKind);
    if (!editingApp && nextKind === "ide" && url === "https://") {
      setUrl("http://127.0.0.1:");
    } else if (!editingApp && nextKind === "web" && (url === "" || url === "http://127.0.0.1:")) {
      setUrl("https://");
    } else if (!editingApp && nextKind === "automation" && url === "https://") {
      setUrl("");
    }
    if (iconMode === "preset") {
      setIconPreset(nextKind === "ide" ? "terminal" : nextKind === "automation" ? "zap" : "globe");
    }
  };

  const handleFetchFavicon = async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl || !/^https?:\/\//i.test(trimmedUrl)) {
      setFaviconHint("请先填写有效的 http(s) 网页地址");
      return;
    }
    setFetchingFavicon(true);
    setFaviconHint(null);
    try {
      const res = await desktopApi.resolveMiniAppFavicon(trimmedUrl, editingApp?.id);
      if (res.ok && res.dataUrl) {
        setCachedIconDataUrl(res.dataUrl);
        setIconMode("auto");
        setFaviconHint("已获取站点真实图标");
      } else {
        setFaviconHint("未检测到站点图标，已使用默认清晰图标");
      }
    } finally {
      setFetchingFavicon(false);
    }
  };

  const toggleAllowedBot = (botId: string) => {
    setAllowedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  };

  const handleAddAutomation = () => {
    const trimmedName = draftAutoName.trim();
    const trimmedPrompt = draftAutoPrompt.trim();
    if (!trimmedName || !trimmedPrompt) return;
    const item: MiniAppAutomation = {
      id: makeLocalAutoId(),
      name: trimmedName,
      trigger: draftAutoTrigger,
      ...(draftAutoTrigger === "schedule" && draftAutoSchedule.trim()
        ? { schedule: draftAutoSchedule.trim() }
        : {}),
      prompt: trimmedPrompt,
      enabled: true,
    };
    setAutomations((prev) => [...prev, item]);
    setDraftAutoName("");
    setDraftAutoTrigger("manual");
    setDraftAutoSchedule("每天 09:00");
    setDraftAutoPrompt("");
    setAddingAuto(false);
  };

  const handleToggleAutomation = (autoId: string, enabled: boolean) => {
    setAutomations((prev) => prev.map((a) => (a.id === autoId ? { ...a, enabled } : a)));
  };

  const handleDeleteAutomation = (autoId: string) => {
    setAutomations((prev) => prev.filter((a) => a.id !== autoId));
  };

  const handleRunAutomationNow = async (auto: MiniAppAutomation) => {
    if (!editingApp) {
      setAutoFeedback((prev) => ({ ...prev, [auto.id]: "请先点击右下角「新建小程序」保存后再运行" }));
      return;
    }
    setRunningAutoId(auto.id);
    try {
      // Ensure newly added automations exist on server before running
      const existsOnServer = (editingApp.automations ?? []).some((a) => a.id === auto.id);
      if (!existsOnServer) {
        await desktopApi.patchMiniApp(editingApp.id, { automations });
      }
      const res = await desktopApi.runMiniAppAutomation(editingApp.id, auto.id);
      if (res.ok) {
        const now = Date.now();
        const summary = res.summary || "已触发执行";
        setAutomations((prev) =>
          prev.map((a) =>
            a.id === auto.id ? { ...a, lastRunAt: now, lastStatus: "ok", lastSummary: summary } : a,
          ),
        );
        setAutoFeedback((prev) => ({ ...prev, [auto.id]: summary }));
        await onSaved();
      } else {
        setAutoFeedback((prev) => ({ ...prev, [auto.id]: res.error || "执行失败" }));
      }
    } finally {
      setRunningAutoId(null);
    }
  };

  const handleSave = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const cleanUrl = url.trim() === "https://" || url.trim() === "http://127.0.0.1:" ? "" : url.trim();
      const permissions = {
        readDefaultAllow,
        writeRequiresConfirm,
        isolateSession,
        ...(botAccessScope === "selected" ? { allowedBotIds } : { allowedBotIds: undefined }),
      };
      const isExistingHtml = editingApp?.kind === "html";
      const htmlPatch =
        sourceKind === "html"
          ? isExistingHtml
            ? htmlHydrationState === "ready" && htmlDirty
              ? { htmlContent, html: htmlContent }
              : {}
            : {
                htmlContent: htmlContent || DEFAULT_HTML_MINIAPP_TEMPLATE,
                html: htmlContent || DEFAULT_HTML_MINIAPP_TEMPLATE,
              }
          : {};
      const payload: Partial<MiniAppItem> & { html?: string } = {
        name: name.trim(),
        description: description.trim(),
        kind: sourceKind,
        appKind: sourceKind === "html" ? (appKind === "automation" ? "automation" : "ide") : appKind,
        projectId: projectId || null,
        url: sourceKind === "url" ? cleanUrl || undefined : cleanUrl || undefined,
        ...htmlPatch,
        localPath: localPath.trim() || undefined,
        startCommand: startCommand.trim() || undefined,
        iconMode,
        iconPreset,
        cachedIconDataUrl: iconMode === "auto" ? cachedIconDataUrl : undefined,
        permissions,
        automations,
        readDefaultAllow,
        writeRequiresConfirmCard: writeRequiresConfirm,
        sessionSignedIn: editingApp?.sessionSignedIn ?? true,
      };

      const ok = editingApp
        ? await desktopApi.patchMiniApp(editingApp.id, payload)
        : await desktopApi.createMiniApp({
            ...payload,
            name: name.trim(),
            kind: sourceKind,
          });
      if (!ok) {
        setSaveError("保存小程序失败，请检查本机服务连接后重试");
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const previewApp = useMemo(
    () => ({
      id: editingApp?.id ?? "__draft__",
      name: name.trim() || "小程序",
      kind: sourceKind,
      url: url.trim(),
      appKind,
      iconMode,
      iconPreset,
      cachedIconDataUrl,
    }),
    [editingApp?.id, sourceKind, name, url, appKind, iconMode, iconPreset, cachedIconDataUrl],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const modalSubtitle = useMemo(() => {
    if (!editingApp) {
      return "配置小程序的启动方式、AI 访问权限与专属脚本";
    }
    if (sourceKind === "html") {
      return "内置代码小程序 · 独立沙箱运行";
    }
    const modeLabel =
      appKind === "ide" ? "本地 IDE 程序" : appKind === "automation" ? "自动化程序" : "网页应用";
    const trimmedUrl = url.trim();
    if (trimmedUrl) {
      try {
        const parsed = new URL(trimmedUrl.includes("://") ? trimmedUrl : `https://${trimmedUrl}`);
        return `${modeLabel} · ${parsed.host}${parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : ""}`;
      } catch {
        return `${modeLabel} · ${trimmedUrl}`;
      }
    }
    return "管理当前小程序的启动方式、AI 访问权限与专属脚本";
  }, [editingApp, sourceKind, appKind, url]);

  if (!open || typeof document === "undefined") return null;

  const modalTitle = editingApp ? `设置 · ${editingApp.name}` : "新建小程序";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="tp-modal-backdrop"
    >
      <div
        className="tp-modal-panel"
        style={{
          width: "100%",
          maxWidth: 540,
          background: "var(--bg-elevated)",
        }}
      >
        {/* Clean macOS Header */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
            padding: "20px 24px 12px",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div
              className="truncate"
              style={{
                fontSize: 16,
                fontWeight: 600,
                letterSpacing: "-0.015em",
                color: "var(--ink-primary)",
                lineHeight: 1.3,
              }}
            >
              {modalTitle}
            </div>
            <div
              className="truncate"
              style={{
                marginTop: 3,
                fontSize: 12,
                fontWeight: 400,
                color: "var(--ink-tertiary)",
                lineHeight: 1.45,
              }}
            >
              {modalSubtitle}
            </div>
          </div>
          <IconButton label="关闭" size="sm" onClick={onClose}>
            <X size={14} />
          </IconButton>
        </div>

        {/* Minimal Apple Underline Tab Bar */}
        <div
          role="tablist"
          className="flex shrink-0 items-center gap-6 px-6"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          {(
            [
              { value: "basic" as const, label: "基础与启动" },
              { value: "permissions" as const, label: "权限设置" },
              {
                value: "automations" as const,
                label: automations.length > 0 ? `专属自动化 (${automations.length})` : "专属自动化",
              },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.value)}
                className="relative cursor-pointer border-0 bg-transparent px-0 py-2.5 transition-colors"
                style={{
                  fontSize: 13,
                  fontWeight: active ? 500 : 450,
                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                <span>{tab.label}</span>
                {active ? (
                  <span
                    className="pointer-events-none absolute right-0 left-0"
                    style={{
                      bottom: -0.5,
                      height: 1.5,
                      background: "var(--ink-primary)",
                      borderRadius: 1,
                    }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Scrollable Flat Content */}
        <div style={{ padding: "14px 24px 20px", overflowY: "auto", flex: "1 1 auto" }}>
          <div className="flex flex-col gap-4">
            {saveError ? (
              <div
                className="rounded-[8px] px-3 py-2"
                style={{
                  background: "transparent",
                  border: "0.5px solid var(--status-danger)",
                  fontSize: 12,
                  color: "var(--status-danger)",
                }}
              >
                {saveError}
              </div>
            ) : null}

            {/* TAB 1: 基础与启动 */}
            {activeTab === "basic" ? (
              <div className="flex flex-col">
                {/* Mode & Kind Rows */}
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>运行模式</div>
                    <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 1 }}>
                      选择加载外部网页地址或运行内置沙箱源码
                    </div>
                  </div>
                  <HairlineSegment
                    value={sourceKind}
                    onChange={handleSourceKindChange}
                    options={[
                      { value: "url", label: "网页 URL" },
                      { value: "html", label: "内置代码" },
                    ]}
                  />
                </div>

                {sourceKind === "url" ? (
                  <div
                    className="flex items-center justify-between gap-4 py-2.5"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>应用分类</div>
                      <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 1 }}>
                        决定列表分组与默认启动配置项
                      </div>
                    </div>
                    <HairlineSegment
                      value={appKind}
                      onChange={handleKindChange}
                      options={[
                        { value: "web", label: "网页" },
                        { value: "ide", label: "本地 IDE" },
                        { value: "automation", label: "自动化" },
                      ]}
                    />
                  </div>
                ) : null}

                <div
                  className="flex flex-col gap-3 py-3.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1">
                      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>名称</span>
                      <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={
                          sourceKind === "html"
                            ? "如：团队看板 / 计算器"
                            : appKind === "ide"
                              ? "如：Mask Lab"
                              : appKind === "automation"
                                ? "如：日报巡检"
                                : "如：管理后台"
                        }
                        className="tp-input w-full"
                      />
                    </label>

                    <div className="flex flex-col gap-1">
                      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        归属项目（选填）
                      </span>
                      <SelectMenu
                        value={projectId}
                        onChange={setProjectId}
                        options={projectOptions}
                        placeholder="不绑定项目"
                        className="w-full"
                      />
                    </div>
                  </div>

                  <label className="flex flex-col gap-1">
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      一句话说明（选填）
                    </span>
                    <input
                      type="text"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="简要描述这个程序的用途…"
                      className="tp-input w-full"
                    />
                  </label>

                  {/* Dynamic target fields by sourceKind & appKind */}
                  {sourceKind === "html" ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                          内置 HTML / CSS / JS 源码
                        </span>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              void copyTextToClipboard(buildMiniAppSdkPrompt(name)).then((ok) => {
                                if (!ok) return;
                                setModalSdkCopied(true);
                                window.setTimeout(() => setModalSdkCopied(false), 1800);
                              });
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] hover:underline"
                            style={{ color: modalSdkCopied ? "var(--status-online)" : "var(--ink-secondary)" }}
                          >
                            {modalSdkCopied ? <Check size={11.5} /> : <Copy size={11.5} />}
                            <span>{modalSdkCopied ? "已复制" : "复制 SDK 提示词"}</span>
                          </button>
                          <button
                            type="button"
                            disabled={editingApp?.kind === "html" && htmlHydrationState !== "ready"}
                            onClick={() => {
                              setHtmlContent(DEFAULT_HTML_MINIAPP_TEMPLATE);
                              setHtmlDirty(true);
                            }}
                            className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] hover:underline disabled:cursor-not-allowed disabled:opacity-45"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            填入示例模板
                          </button>
                        </div>
                      </div>
                      {editingApp?.kind === "html" && htmlHydrationState === "loading" ? (
                        <div
                          className="rounded-[8px] px-3 py-2 text-[11.5px]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            color: "var(--ink-tertiary)",
                          }}
                        >
                          正在加载完整 HTML 源码…（加载完成前已锁定源码编辑，基本信息可照常保存）
                        </div>
                      ) : null}
                      {editingApp?.kind === "html" && htmlHydrationState === "error" ? (
                        <div
                          className="flex items-center justify-between gap-2 rounded-[8px] px-3 py-2 text-[11.5px]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            color: "var(--status-danger)",
                          }}
                        >
                          <span>{htmlLoadError || "加载 HTML 源码失败"}</span>
                          <Button size="xs" variant="secondary" onClick={handleRetryHtmlLoad}>
                            重试加载
                          </Button>
                        </div>
                      ) : null}
                      <textarea
                        rows={8}
                        disabled={editingApp?.kind === "html" && htmlHydrationState !== "ready"}
                        value={htmlContent}
                        onChange={(e) => {
                          setHtmlContent(e.target.value);
                          setHtmlDirty(true);
                        }}
                        placeholder={
                          editingApp?.kind === "html" && htmlHydrationState === "loading"
                            ? "正在加载完整 HTML 源码…"
                            : editingApp?.kind === "html" && htmlHydrationState === "error"
                              ? "源码加载失败，点击上方「重试加载」后再编辑源码"
                              : "<!doctype html><html>...</html>"
                        }
                        className="tp-textarea font-mono-code w-full disabled:cursor-not-allowed disabled:opacity-60"
                        style={{ fontSize: 11.5, lineHeight: 1.5 }}
                      />
                      <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                        保存后将在独立沙箱中即时渲染，支持通过右侧 AI 直接迭代界面与 P2P 共享。
                      </span>
                    </div>
                  ) : appKind === "web" ? (
                    <label className="flex flex-col gap-1">
                      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        网页地址 (URL)
                      </span>
                      <input
                        type="text"
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder="https://example.com"
                        className="tp-input font-mono-code w-full"
                      />
                    </label>
                  ) : appKind === "ide" ? (
                    <div className="flex flex-col gap-2.5">
                      <label className="flex flex-col gap-1">
                        <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                          本地访问地址（如 http://127.0.0.1:18766）
                        </span>
                        <input
                          type="text"
                          value={url}
                          onChange={(e) => setUrl(e.target.value)}
                          placeholder="http://127.0.0.1:18766"
                          className="tp-input font-mono-code w-full"
                        />
                      </label>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <label className="flex flex-col gap-1">
                          <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                            项目目录（选填）
                          </span>
                          <input
                            type="text"
                            value={localPath}
                            onChange={(e) => setLocalPath(e.target.value)}
                            placeholder="/Users/you/Code/app"
                            className="tp-input font-mono-code w-full"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                            启动命令（选填）
                          </span>
                          <input
                            type="text"
                            value={startCommand}
                            onChange={(e) => setStartCommand(e.target.value)}
                            placeholder="npm run dev"
                            className="tp-input font-mono-code w-full"
                          />
                        </label>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      <label className="flex flex-col gap-1">
                        <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                          关联目标地址或程序（选填）
                        </span>
                        <input
                          type="text"
                          value={url}
                          onChange={(e) => setUrl(e.target.value)}
                          placeholder="https://... 或本地服务地址"
                          className="tp-input font-mono-code w-full"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                          默认执行说明
                        </span>
                        <input
                          type="text"
                          value={startCommand}
                          onChange={(e) => setStartCommand(e.target.value)}
                          placeholder="例如：每日抓取报表并汇总异常指标"
                          className="tp-input w-full"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* Icon Settings — Flat macOS Settings Row */}
                <div
                  className="flex flex-col gap-3 pt-3.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <WebAppFavicon app={previewApp} size={34} />
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>图标设置</div>
                        <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 1 }}>
                          {iconMode === "auto" ? "自动使用真实站点图标或默认图标" : "使用系统矢量图标"}
                        </div>
                      </div>
                    </div>

                    <HairlineSegment
                      value={iconMode}
                      onChange={setIconMode}
                      options={[
                        { value: "auto", label: "自动图标" },
                        { value: "preset", label: "系统图标" },
                      ]}
                    />
                  </div>

                  {iconMode === "auto" && sourceKind === "url" && appKind === "web" ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={fetchingFavicon}
                        onClick={() => void handleFetchFavicon()}
                        className="inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 11.5,
                          fontWeight: 450,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {fetchingFavicon ? (
                          <Loader2 size={11.5} className="animate-spin" />
                        ) : (
                          <RefreshCw size={11.5} />
                        )}
                        <span>重新获取站点图标</span>
                      </button>
                      {faviconHint ? (
                        <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>{faviconHint}</span>
                      ) : null}
                    </div>
                  ) : null}

                  {iconMode === "preset" ? (
                    <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
                      {MINI_APP_ICON_PRESETS.map((preset) => {
                        const active = iconPreset === preset.id;
                        const IconComp = preset.Icon;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setIconPreset(preset.id)}
                            title={preset.label}
                            className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-[8px] py-2 transition-colors"
                            style={{
                              background: active ? "var(--bg-subtle)" : "transparent",
                              border: active
                                ? "1px solid var(--ink-primary)"
                                : "0.5px solid var(--edge-hairline)",
                              color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                            }}
                          >
                            <IconComp size={15} strokeWidth={1.65} />
                            <span style={{ fontSize: 10, fontWeight: active ? 500 : 400 }}>{preset.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* TAB 2: 权限设置 — Crisp Apple Hairline Rows */}
            {activeTab === "permissions" ? (
              <div className="flex flex-col">
                <div className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      允许 AI 只读查看页面
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2, lineHeight: 1.45 }}>
                      Bot 可读取当前页面文本与表格信息，无需每次确认
                    </div>
                  </div>
                  <Switch checked={readDefaultAllow} onChange={setReadDefaultAllow} />
                </div>

                <div
                  className="flex items-center justify-between gap-4 py-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      写操作前需审批确认
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2, lineHeight: 1.45 }}>
                      Bot 执行点击、填表或提交动作前，先弹出确认卡等待你批准
                    </div>
                  </div>
                  <Switch checked={writeRequiresConfirm} onChange={setWriteRequiresConfirm} />
                </div>

                <div
                  className="flex items-center justify-between gap-4 py-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      独立 Cookie 与登录态
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2, lineHeight: 1.45 }}>
                      为当前小程序分配独立会话分区，与其他站点登录态互不干扰
                    </div>
                  </div>
                  <Switch checked={isolateSession} onChange={setIsolateSession} />
                </div>

                {/* Authorized Bots Selector — Flat Hairline Row */}
                <div
                  className="flex flex-col gap-2.5 pt-3.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                        可用机器人范围
                      </div>
                      <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2, lineHeight: 1.45 }}>
                        控制哪些 AI 成员可以访问与操作此小程序
                      </div>
                    </div>
                    <HairlineSegment
                      value={botAccessScope}
                      onChange={(v) => {
                        setBotAccessScope(v);
                        if (v === "all") setAllowedBotIds([]);
                      }}
                      options={[
                        { value: "all", label: "全部机器人" },
                        { value: "selected", label: "指定机器人" },
                      ]}
                    />
                  </div>

                  {botAccessScope === "selected" ? (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {bots.map((bot) => {
                        const selected = allowedBotIds.includes(bot.id);
                        return (
                          <button
                            key={bot.id}
                            type="button"
                            onClick={() => toggleAllowedBot(bot.id)}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors"
                            style={{
                              background: selected ? "var(--bg-subtle)" : "transparent",
                              border: selected
                                ? "1px solid var(--ink-primary)"
                                : "0.5px solid var(--edge-hairline)",
                              fontSize: 12,
                              fontWeight: selected ? 500 : 400,
                              color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
                            }}
                          >
                            <BotAvatar bot={bot} size={18} />
                            <span>{bot.name}</span>
                            {selected ? <Check size={11.5} strokeWidth={2.2} /> : null}
                          </button>
                        );
                      })}
                      {bots.length === 0 ? (
                        <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>暂无可用机器人</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* TAB 3: 专属自动化 — Flat Hairline List */}
            {activeTab === "automations" ? (
              <div className="flex flex-col gap-2">
                {automations.length === 0 && !addingAuto ? (
                  <div className="flex flex-col items-center justify-center gap-1.5 py-7 text-center">
                    <Zap size={18} strokeWidth={1.5} style={{ color: "var(--ink-tertiary)" }} />
                    <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      还没有专属自动化
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ink-tertiary)", maxWidth: 320, lineHeight: 1.45 }}>
                      为当前小程序绑定常用一键任务或定时巡检，随时快速触发。
                    </div>
                  </div>
                ) : null}

                {automations.length > 0 ? (
                  <div className="flex flex-col">
                    {automations.map((auto, idx) => {
                      const isRunning = runningAutoId === auto.id;
                      const feedback = autoFeedback[auto.id] || auto.lastSummary;
                      return (
                        <div
                          key={auto.id}
                          className="flex flex-col gap-1.5 py-3"
                          style={idx > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className="truncate"
                                style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                              >
                                {auto.name}
                              </span>
                              <span
                                className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                  fontSize: 10.5,
                                  fontWeight: 450,
                                  color: "var(--ink-tertiary)",
                                }}
                              >
                                {auto.trigger === "schedule" ? (
                                  <>
                                    <Clock size={10} />
                                    <span>{auto.schedule || "定时执行"}</span>
                                  </>
                                ) : (
                                  <>
                                    <Zap size={10} />
                                    <span>手动一键</span>
                                  </>
                                )}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              <Switch
                                checked={auto.enabled}
                                onChange={(v) => handleToggleAutomation(auto.id, v)}
                              />
                              <button
                                type="button"
                                disabled={isRunning}
                                onClick={() => void handleRunAutomationNow(auto)}
                                className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
                                style={{
                                  border: "0.5px solid var(--edge-hairline)",
                                  fontSize: 11.5,
                                  fontWeight: 450,
                                  color: "var(--ink-secondary)",
                                }}
                              >
                                {isRunning ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Play size={10.5} />
                                )}
                                <span>立即运行</span>
                              </button>
                              <button
                                type="button"
                                aria-label={`删除自动化 ${auto.name}`}
                                onClick={() => handleDeleteAutomation(auto.id)}
                                className="tp-icon-btn tp-icon-btn-sm"
                                style={{ color: "var(--ink-muted)" }}
                              >
                                <Trash2 size={12.5} />
                              </button>
                            </div>
                          </div>

                          {auto.prompt ? (
                            <div
                              className="line-clamp-2"
                              style={{ fontSize: 12, color: "var(--ink-tertiary)", lineHeight: 1.45 }}
                            >
                              {auto.prompt}
                            </div>
                          ) : null}

                          {feedback ? (
                            <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                              最近运行：{feedback}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                {/* Inline Compact Add Automation Form */}
                {addingAuto ? (
                  <div
                    className="flex flex-col gap-2.5 pt-3.5"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    <div className="flex items-center justify-between">
                      <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                        添加专属自动化
                      </span>
                      <button
                        type="button"
                        onClick={() => setAddingAuto(false)}
                        className="tp-icon-btn tp-icon-btn-sm"
                        style={{ color: "var(--ink-muted)" }}
                      >
                        <X size={13} />
                      </button>
                    </div>

                    <input
                      type="text"
                      value={draftAutoName}
                      onChange={(e) => setDraftAutoName(e.target.value)}
                      placeholder="自动化名称，如：每日数据巡检"
                      className="tp-input w-full"
                    />

                    <div className="flex flex-wrap items-center gap-2">
                      <HairlineSegment
                        value={draftAutoTrigger}
                        onChange={setDraftAutoTrigger}
                        options={[
                          { value: "manual", label: "手动一键" },
                          { value: "schedule", label: "定时执行" },
                        ]}
                      />
                      {draftAutoTrigger === "schedule" ? (
                        <input
                          type="text"
                          value={draftAutoSchedule}
                          onChange={(e) => setDraftAutoSchedule(e.target.value)}
                          placeholder="频率，如：每天 09:00"
                          className="tp-input min-w-[140px] flex-1"
                        />
                      ) : null}
                    </div>

                    <textarea
                      rows={2}
                      value={draftAutoPrompt}
                      onChange={(e) => setDraftAutoPrompt(e.target.value)}
                      placeholder="执行指令：告诉 Bot 每次触发时要检查或执行什么…"
                      className="tp-textarea w-full"
                    />

                    <div className="flex justify-end gap-2">
                      <Button size="xs" variant="ghost" onClick={() => setAddingAuto(false)}>
                        取消
                      </Button>
                      <Button
                        size="xs"
                        variant="primary"
                        disabled={!draftAutoName.trim() || !draftAutoPrompt.trim()}
                        onClick={handleAddAutomation}
                      >
                        添加到列表
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div
                    className="pt-2"
                    style={automations.length > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
                  >
                    <button
                      type="button"
                      onClick={() => setAddingAuto(true)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 py-1.5 transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <Plus size={13.5} />
                      <span>添加专属自动化</span>
                    </button>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>

        {/* Crisp Hairline Footer */}
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-6 py-3.5"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div>
            {editingApp && onDelete ? (
              <button
                type="button"
                disabled={saving || deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await onDelete(editingApp);
                  } finally {
                    setDeleting(false);
                  }
                }}
                className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 transition-colors hover:bg-[rgba(239,68,68,0.07)] disabled:opacity-50"
                style={{
                  fontSize: 12.5,
                  fontWeight: 500,
                  color: "var(--status-danger)",
                }}
              >
                <Trash2 size={13} strokeWidth={1.65} />
                <span>{deleting ? "删除中…" : "删除小程序"}</span>
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={saving || deleting}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!name.trim() || saving || deleting}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : editingApp ? "保存设置" : "新建小程序"}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function MiniAppsView() {
  const {
    snapshot,
    openMiniAppIds,
    activeMiniAppId,
    openMiniApp,
    closeMiniAppTab,
    updateMiniApp,
    sendMessage,
    refreshSnapshot,
    setActiveSection,
  } = useAppState();

  const [openedId, setOpenedId] = useState<string>(activeMiniAppId || "");
  const [surfaceMode, setSurfaceMode] = useState<WallSurfaceMode>("mine");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<WallFilter>("all");
  const [storeApps, setStoreApps] = useState<StoreCatalogApp[]>([]);
  const [storeLoading, setStoreLoading] = useState(false);
  const [storeQuery, setStoreQuery] = useState("");
  const [storeCategory, setStoreCategory] = useState<(typeof STORE_CATEGORIES)[number]>("全部");
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);
  const [pinningStoreSlug, setPinningStoreSlug] = useState<string | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
  const [automationSubTab, setAutomationSubTab] = useState<"triggers" | "apps">("triggers");
  const [triggerCreateSignal, setTriggerCreateSignal] = useState(0);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiWidth, setAiWidth] = useState(360);
  const [aiPreferredThreadId, setAiPreferredThreadId] = useState<string | undefined>(undefined);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [navState, setNavState] = useState<{ url: string; loading: boolean }>({ url: "", loading: false });

  // Orca Feature #2: Design Mode Element Picker -> AI
  const [designMode, setDesignMode] = useState(false);
  const [pickedElement, setPickedElement] = useState<PickedDomElement | null>(null);
  const [designInstruction, setDesignInstruction] = useState("");
  const [designSending, setDesignSending] = useState(false);
  const [designError, setDesignError] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingAppId, setEditingAppId] = useState<string | null>(null);
  const [launchingAppId, setLaunchingAppId] = useState<string | null>(null);
  const [stoppingAppId, setStoppingAppId] = useState<string | null>(null);
  const [launchFeedback, setLaunchFeedback] = useState<{ appId: string; tone: "ok" | "err"; text: string } | null>(null);
  const [detectedUrls, setDetectedUrls] = useState<Record<string, string>>({});
  const [runningAutoId, setRunningAutoId] = useState<string | null>(null);
  const [autoRunFeedback, setAutoRunFeedback] = useState<Record<string, string>>({});
  const [shareOpen, setShareOpen] = useState(false);
  const [hydratedHtmlById, setHydratedHtmlById] = useState<Record<string, string>>({});
  const [loadingHtmlAppId, setLoadingHtmlAppId] = useState<string | null>(null);
  const [sdkPromptCopied, setSdkPromptCopied] = useState(false);
  const sdkCopyTimerRef = useRef<number | null>(null);

  const handleCopySdkPrompt = useCallback((appName?: string) => {
    void copyTextToClipboard(buildMiniAppSdkPrompt(appName)).then((ok) => {
      if (!ok) return;
      setSdkPromptCopied(true);
      if (sdkCopyTimerRef.current !== null) {
        window.clearTimeout(sdkCopyTimerRef.current);
      }
      sdkCopyTimerRef.current = window.setTimeout(() => {
        setSdkPromptCopied(false);
        sdkCopyTimerRef.current = null;
      }, 1800);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (sdkCopyTimerRef.current !== null) {
        window.clearTimeout(sdkCopyTimerRef.current);
      }
    };
  }, []);

  const surfaceRef = useRef<MiniAppSurfaceHandle | null>(null);
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);

  const fetchStoreCatalog = useCallback(async () => {
    setStoreLoading(true);
    setStoreError(null);
    try {
      const res = await desktopApi.listStoreCatalog();
      if (res.ok) {
        setStoreApps(res.apps);
      } else {
        setStoreError("加载小程序商城目录失败，请确认本机服务正常运行。");
      }
    } catch {
      setStoreError("无法连接本机服务，暂时无法加载小程序商城。");
    } finally {
      setStoreLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStoreCatalog();
  }, [fetchStoreCatalog]);

  useEffect(() => {
    if (surfaceMode === "store") {
      void fetchStoreCatalog();
    }
  }, [surfaceMode, fetchStoreCatalog]);

  useEffect(() => {
    setOpenedId(activeMiniAppId || "");
    setPolicyOpen(false);
    setDesignMode(false);
    setPickedElement(null);
    setDesignInstruction("");
    setDesignError(null);
  }, [activeMiniAppId]);

  const activeApp = openedId ? snapshot.miniApps.find((a) => a.id === openedId) ?? null : null;
  const editingApp = editingAppId ? snapshot.miniApps.find((a) => a.id === editingAppId) ?? null : null;

  useEffect(() => {
    if (!activeApp || activeApp.kind !== "html") return;
    const cacheKey = `${activeApp.id}:${activeApp.updatedAt ?? ""}`;
    const needsFetch = isFieldOmitted(activeApp, "htmlContent") || !activeApp.htmlContent;
    if (!needsFetch || hydratedHtmlById[cacheKey]) return;
    let cancelled = false;
    setLoadingHtmlAppId(activeApp.id);
    void desktopApi
      .fetchMiniAppById(activeApp.id)
      .then((full) => {
        if (cancelled || !full?.htmlContent) return;
        const resolvedKey = `${activeApp.id}:${full.updatedAt ?? activeApp.updatedAt ?? ""}`;
        setHydratedHtmlById((prev) => ({
          ...prev,
          [cacheKey]: full.htmlContent!,
          [resolvedKey]: full.htmlContent!,
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingHtmlAppId((prev) => (prev === activeApp.id ? null : prev));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeApp?.id, activeApp?.kind, activeApp?.htmlContent, activeApp?.updatedAt, hydratedHtmlById]);

  const handleOpenCreate = () => {
    setEditingAppId(null);
    setEditorOpen(true);
  };

  const handleOpenEdit = (app: MiniAppItem) => {
    setEditingAppId(app.id);
    setEditorOpen(true);
  };

  const handleDeleteApp = async (app: MiniAppItem) => {
    if (!window.confirm(`确定删除小程序「${app.name}」吗？此操作无法撤销。`)) return;
    const ok = await desktopApi.deleteMiniApp(app.id);
    if (!ok) {
      window.alert("删除小程序失败，请检查本机服务连接后重试");
      return;
    }
    if (editingAppId === app.id) {
      setEditorOpen(false);
      setEditingAppId(null);
    }
    if (openedId === app.id || openMiniAppIds.includes(app.id)) {
      closeMiniAppTab(app.id);
      if (openedId === app.id) setOpenedId("");
    }
    await refreshSnapshot();
  };

  const handleLaunchIdeService = async (app: MiniAppItem) => {
    if (launchingAppId) return;
    setLaunchingAppId(app.id);
    setLaunchFeedback(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/mini-apps/${encodeURIComponent(app.id)}/launch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        url?: string | null;
        alreadyRunning?: boolean;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setLaunchFeedback({
          appId: app.id,
          tone: "err",
          text: data?.error ?? `启动服务失败 (HTTP ${res.status})`,
        });
        return;
      }
      if (data.url) {
        setDetectedUrls((prev) => ({ ...prev, [app.id]: data.url! }));
      }
      setLaunchFeedback({
        appId: app.id,
        tone: "ok",
        text: data.alreadyRunning ? "本地服务已在运行，正在刷新页面…" : "已启动本地服务，正在等待端口就绪并自动刷新…",
      });
      await refreshSnapshot();
      // Auto-reload embedded view once local dev server port comes up
      window.setTimeout(() => surfaceRef.current?.reload(), 1200);
      window.setTimeout(() => surfaceRef.current?.reload(), 3200);
      window.setTimeout(() => surfaceRef.current?.reload(), 6000);
    } catch {
      setLaunchFeedback({ appId: app.id, tone: "err", text: "无法连接本机服务，启动失败" });
    } finally {
      setLaunchingAppId(null);
    }
  };

  const handleStopIdeService = async (app: MiniAppItem) => {
    if (stoppingAppId) return;
    setStoppingAppId(app.id);
    setLaunchFeedback(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/mini-apps/${encodeURIComponent(app.id)}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        setLaunchFeedback({
          appId: app.id,
          tone: "err",
          text: data?.error ?? `停止服务失败 (HTTP ${res.status})`,
        });
        return;
      }
      setLaunchFeedback({ appId: app.id, tone: "ok", text: "已停止本地服务进程" });
      await refreshSnapshot();
    } catch {
      setLaunchFeedback({ appId: app.id, tone: "err", text: "无法连接本机服务，停止失败" });
    } finally {
      setStoppingAppId(null);
    }
  };

  const handleRunPanelAutomation = async (app: MiniAppItem, auto: MiniAppAutomation) => {
    if (runningAutoId) return;
    setRunningAutoId(auto.id);
    try {
      const res = await desktopApi.runMiniAppAutomation(app.id, auto.id);
      if (res.ok) {
        setAutoRunFeedback((prev) => ({ ...prev, [auto.id]: res.summary || "已触发执行" }));
        await refreshSnapshot();
      } else {
        setAutoRunFeedback((prev) => ({ ...prev, [auto.id]: res.error || "执行失败" }));
      }
    } finally {
      setRunningAutoId(null);
    }
  };

  const handleTogglePin = useCallback(
    async (app: MiniAppItem) => {
      await updateMiniApp(app.id, { pinnedToNav: !app.pinnedToNav });
    },
    [updateMiniApp],
  );

  const findInstalledStoreApp = useCallback(
    (storeApp: StoreCatalogApp): MiniAppItem | null => {
      if (storeApp.installedAppId) {
        const byId = snapshot.miniApps.find((a) => a.id === storeApp.installedAppId);
        if (byId) return byId;
      }
      const bySlug = snapshot.miniApps.find((a) => a.storeSlug === storeApp.slug);
      if (bySlug) return bySlug;
      return snapshot.miniApps.find((a) => a.name === storeApp.name) ?? null;
    },
    [snapshot.miniApps],
  );

  const handleInstallAndOpenStoreApp = async (storeApp: StoreCatalogApp) => {
    const existing = findInstalledStoreApp(storeApp);
    if (existing) {
      handleOpenCard(existing.id);
      return;
    }
    if (installingSlug) return;
    setInstallingSlug(storeApp.slug);
    setStoreError(null);
    try {
      const res = await desktopApi.installStoreApp(storeApp.slug, false);
      if (!res.ok || !res.app) {
        setStoreError(res.error || `安装「${storeApp.name}」失败`);
        return;
      }
      await refreshSnapshot();
      await fetchStoreCatalog();
      handleOpenCard(res.app.id);
    } finally {
      setInstallingSlug(null);
    }
  };

  const handlePinStoreApp = async (storeApp: StoreCatalogApp) => {
    const existing = findInstalledStoreApp(storeApp);
    if (existing) {
      await updateMiniApp(existing.id, { pinnedToNav: !existing.pinnedToNav });
      return;
    }
    if (pinningStoreSlug) return;
    setPinningStoreSlug(storeApp.slug);
    setStoreError(null);
    try {
      const res = await desktopApi.installStoreApp(storeApp.slug, true);
      if (!res.ok) {
        setStoreError(res.error || `安装并固定「${storeApp.name}」失败`);
        return;
      }
      await refreshSnapshot();
      await fetchStoreCatalog();
    } finally {
      setPinningStoreSlug(null);
    }
  };

  const handleOpenCard = (appId: string) => {
    for (const prevId of openMiniAppIds) {
      if (prevId !== appId) closeMiniAppTab(prevId);
    }
    openMiniApp(appId);
    setOpenedId(appId);
    setPolicyOpen(false);
  };

  const handleBackToWall = () => {
    setPolicyOpen(false);
    const targetIds = new Set<string>(openMiniAppIds);
    if (activeApp?.id) targetIds.add(activeApp.id);
    if (openedId) targetIds.add(openedId);
    for (const id of targetIds) {
      closeMiniAppTab(id);
    }
    setOpenedId("");
  };

  const handleNavStateChange = useCallback((next: { url: string; loading: boolean }) => {
    setNavState(next);
  }, []);

  const handlePickElement = useCallback((el: PickedDomElement) => {
    setDesignError(null);
    setPickedElement(el);
    setDesignInstruction("");
  }, []);

  const handleDesignModeError = useCallback((msg: string) => {
    setDesignError(msg);
  }, []);

  const handleSendPickedElementToAi = async (overrideInstruction?: string) => {
    const instruction = (overrideInstruction ?? designInstruction).trim();
    if (!pickedElement || !activeApp || !instruction || designSending) return;

    const linkedGroup = activeApp.projectId
      ? snapshot.groups.find((g) => g.projectId === activeApp.projectId)
      : undefined;
    const assistantBot =
      snapshot.bots.find((b) => b.id === snapshot.me.assistantBotId) ?? snapshot.bots[0];
    const targetThreadId =
      linkedGroup?.threadId ||
      assistantBot?.dmThreadId ||
      snapshot.groups[0]?.threadId ||
      snapshot.threads[0]?.id ||
      "";
    if (!targetThreadId) return;

    setDesignSending(true);
    try {
      const styleLines = Object.entries(pickedElement.computedStyles)
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `  ${k}: ${v}`)
        .join("\n");
      const prompt = [
        `【Design Mode 元素修改请求 · 小程序「${activeApp.name}」】`,
        `修改指令：${instruction}`,
        "",
        `元素信息：`,
        `- Tag: \`<${pickedElement.tag}>\``,
        pickedElement.id ? `- ID: \`#${pickedElement.id}\`` : null,
        pickedElement.classes.length > 0 ? `- Classes: \`${pickedElement.classes.join(" ")}\`` : null,
        `- Selector: \`${pickedElement.selector}\``,
        pickedElement.text ? `- 文本内容: ${pickedElement.text}` : null,
        `- Computed Styles:\n\`\`\`css\n${styleLines}\n\`\`\``,
        `- HTML 片段:\n\`\`\`html\n${pickedElement.outerHTML}\n\`\`\``,
      ]
        .filter((line) => line !== null)
        .join("\n");

      setAiPreferredThreadId(targetThreadId);
      setAiDrawerOpen(true);
      await sendMessage(targetThreadId, prompt);
      setPickedElement(null);
      setDesignInstruction("");
      setDesignMode(false);
    } finally {
      setDesignSending(false);
    }
  };

  const handleReadScreen = useCallback(async () => {
    if (!surfaceRef.current) return null;
    return surfaceRef.current.readLiveScreen();
  }, []);

  const resolveAppProjectName = (app: MiniAppItem): string | null => {
    if (app.projectId) {
      const found = snapshot.projects.find((p) => p.id === app.projectId);
      if (found) return found.name;
    }
    const matched = snapshot.projects.find(
      (p) =>
        (p.sharedMarkdown ?? "").toLowerCase().includes(app.name.toLowerCase()) ||
        (app.description ?? "").toLowerCase().includes(p.name.toLowerCase()),
    );
    return matched ? matched.name : null;
  };

  const counts = useMemo(() => {
    let web = 0;
    let ide = 0;
    let automation = 0;
    for (const app of snapshot.miniApps) {
      const k = inferMiniAppKind(app);
      if (k === "web") web += 1;
      else if (k === "ide") ide += 1;
      else automation += 1;
    }
    return { all: snapshot.miniApps.length, web, ide, automation };
  }, [snapshot.miniApps]);

  const q = query.trim().toLowerCase();
  const filteredApps = snapshot.miniApps.filter((app) => {
    const k = inferMiniAppKind(app);
    if (filter !== "all" && k !== filter) return false;
    if (!q) return true;
    return (
      app.name.toLowerCase().includes(q) ||
      (app.description ?? "").toLowerCase().includes(q) ||
      (app.url ?? "").toLowerCase().includes(q) ||
      (app.localPath ?? "").toLowerCase().includes(q) ||
      (app.startCommand ?? "").toLowerCase().includes(q)
    );
  });

  const filteredStoreApps = useMemo(() => {
    const sq = storeQuery.trim().toLowerCase();
    return storeApps.filter((app) => {
      const normCat = normalizeStoreCategory(app.category);
      if (storeCategory !== "全部" && normCat !== storeCategory) return false;
      if (!sq) return true;
      return (
        app.name.toLowerCase().includes(sq) ||
        (app.shortDesc ?? "").toLowerCase().includes(sq) ||
        (app.description ?? "").toLowerCase().includes(sq) ||
        normCat.toLowerCase().includes(sq) ||
        (app.category ?? "").toLowerCase().includes(sq) ||
        (app.tags ?? []).some((tag) => tag.toLowerCase().includes(sq))
      );
    });
  }, [storeApps, storeCategory, storeQuery]);

  const modal = (
    <MiniAppEditorModal
      open={editorOpen}
      editingApp={editingApp}
      projects={snapshot.projects}
      bots={snapshot.bots}
      onClose={() => {
        setEditorOpen(false);
        setEditingAppId(null);
      }}
      onSaved={async () => {
        if (editingAppId) {
          setHydratedHtmlById((prev) => {
            const prefix = `${editingAppId}:`;
            const next: Record<string, string> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (!k.startsWith(prefix)) next[k] = v;
            }
            return next;
          });
        }
        await refreshSnapshot();
      }}
      onDelete={handleDeleteApp}
    />
  );

  // Calm Centered Wall Mode
  if (!activeApp) {
    return (
      <div className="flex h-full w-full flex-col overflow-hidden bg-white text-[#18181B]">
        <header className="app-drag-region shrink-0 px-11 pt-9 pb-3 select-none">
          <div className="flex w-full flex-col">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="app-no-drag flex items-baseline gap-2.5">
                <h1
                  onClick={surfaceMode === "store" ? () => setSurfaceMode("mine") : undefined}
                  className={cn(
                    "m-0 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em] text-[#18181B]",
                    surfaceMode === "store" && "cursor-pointer",
                  )}
                >
                  小程序
                </h1>
                {surfaceMode === "store" ? (
                  <span className="text-[13px] font-normal text-[#71717A]">· 商城</span>
                ) : null}
              </div>
              <div className="app-no-drag flex items-center gap-2">
                {surfaceMode === "mine" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setSurfaceMode("store")}
                      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12px] font-normal text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
                    >
                      <Store size={13} strokeWidth={1.6} className="text-[#A1A1AA]" />
                      <span>商城</span>
                    </button>
                    {filter === "automation" && automationSubTab === "triggers" ? (
                      <button
                        type="button"
                        onClick={() => setTriggerCreateSignal((n) => n + 1)}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-3.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
                      >
                        <Plus size={13.5} strokeWidth={2.2} />
                        <span>新建触发器</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleOpenCreate}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-3.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
                      >
                        <Plus size={13.5} strokeWidth={2.2} />
                        <span>新建小程序</span>
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSurfaceMode("mine")}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12px] font-medium text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
                  >
                    <ArrowLeft size={13} />
                    <span>返回我的小程序</span>
                  </button>
                )}
              </div>
            </div>
            <p className="mt-1.5 m-0 text-[13px] text-[#71717A]">
              统一管理网页应用、本地 IDE 程序与专属自动化，独立保持会话并随时唤起 AI 协同。
            </p>

            {surfaceMode === "mine" ? (
              <div
                className="app-no-drag mt-5 flex flex-wrap items-center justify-between gap-4"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center gap-5">
                  {(
                    [
                      ["all", `全部 (${counts.all})`],
                      ["web", `网页应用 (${counts.web})`],
                      ["ide", `本地 IDE 程序 (${counts.ide})`],
                      [
                        "automation",
                        `自动化 (${(snapshot.eventTriggers ?? []).length + counts.automation})`,
                      ],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setFilter(val)}
                      className={cn("tp-tab", filter === val && "tp-is-active")}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {filter !== "automation" ? (
                  <div
                    className="mb-1.5 flex h-[30px] w-[224px] items-center gap-2 rounded-full px-3"
                    style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <Search size={13} style={{ color: "var(--ink-tertiary)" }} />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索小程序…"
                      className="min-w-0 flex-1 bg-transparent outline-none"
                      style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              <div
                className="app-no-drag mt-5 flex flex-col gap-3 pb-3"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {STORE_CATEGORIES.map((cat) => {
                      const active = storeCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setStoreCategory(cat)}
                          className={cn(
                            "tp-press cursor-pointer rounded-full px-3 py-1 text-[12px] transition-all",
                            active ? "font-medium shadow-[var(--shadow-xs)]" : "font-normal hover:bg-[var(--bg-hover)]",
                          )}
                          style={{
                            background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                            color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                            border: active ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {cat}
                        </button>
                      );
                    })}
                  </div>
                  <div
                    className="flex h-[30px] w-[224px] items-center gap-2 rounded-full px-3"
                    style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <Search size={13} style={{ color: "var(--ink-tertiary)" }} />
                    <input
                      value={storeQuery}
                      onChange={(e) => setStoreQuery(e.target.value)}
                      placeholder="搜索商城小程序…"
                      className="min-w-0 flex-1 bg-transparent outline-none"
                      style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                    />
                    {storeQuery ? (
                      <button
                        type="button"
                        aria-label="清空搜索"
                        onClick={() => setStoreQuery("")}
                        className="cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      >
                        <X size={12} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            )}
          </div>
        </header>

        <div className="flex-1 overflow-y-auto px-11 pt-4 pb-12">
          <div className="w-full max-w-[1040px]">
            {surfaceMode === "store" ? (
              <div className="flex flex-col gap-3">
                {storeError ? (
                  <div
                    className="flex items-center justify-between gap-3 rounded-[11px] px-3.5 py-2.5 text-[12.5px]"
                    style={{
                      background: "rgba(239, 68, 68, 0.08)",
                      border: "0.5px solid rgba(239, 68, 68, 0.25)",
                      color: "var(--status-danger)",
                    }}
                  >
                    <span>{storeError}</span>
                    <button
                      type="button"
                      onClick={() => void fetchStoreCatalog()}
                      className="cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[12px] font-medium underline"
                      style={{ color: "var(--status-danger)" }}
                    >
                      重试
                    </button>
                  </div>
                ) : null}

                {storeLoading && storeApps.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--ink-tertiary)]">
                    <Loader2 size={15} className="animate-spin" />
                    <span>正在加载小程序商城…</span>
                  </div>
                ) : filteredStoreApps.length === 0 ? (
                  <EmptyState
                    icon={<Store size={22} strokeWidth={1.6} />}
                    title={storeApps.length === 0 ? "商城目录暂未就绪" : "没有匹配的商城小程序"}
                    body={
                      storeApps.length === 0
                        ? "请稍后刷新重试，或先在「我的小程序」中自行创建。"
                        : "试试切换分类或更换搜索关键词。"
                    }
                    action={
                      storeApps.length === 0 ? (
                        <Button size="sm" variant="secondary" onClick={() => void fetchStoreCatalog()}>
                          <RefreshCw size={13} /> 重新加载
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {filteredStoreApps.map((storeApp) => {
                      const installedApp = findInstalledStoreApp(storeApp);
                      const isInstalled = Boolean(installedApp);
                      const isPinned = Boolean(installedApp?.pinnedToNav);
                      const isInstalling = installingSlug === storeApp.slug;
                      const isPinning = pinningStoreSlug === storeApp.slug;
                      const categoryLabel = normalizeStoreCategory(storeApp.category);

                      return (
                        <div
                          key={storeApp.slug}
                          className="flex flex-col justify-between gap-3 rounded-[14px] px-4 py-3.5 transition-all hover:shadow-[var(--shadow-float)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex items-start gap-3">
                            <div
                              className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-[12px] select-none"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-primary)",
                              }}
                            >
                              {renderStoreAppIcon(storeApp.icon, storeApp.name)}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="truncate"
                                  style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)", lineHeight: 1.25 }}
                                >
                                  {storeApp.name}
                                </span>
                                <span
                                  className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                    fontSize: 10.5,
                                    fontWeight: 500,
                                    color: "var(--ink-tertiary)",
                                  }}
                                >
                                  {categoryLabel}
                                </span>
                                {isInstalled ? (
                                  <span
                                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5"
                                    style={{
                                      background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                                      fontSize: 10,
                                      fontWeight: 500,
                                      color: "var(--status-online)",
                                    }}
                                  >
                                    <Check size={9.5} strokeWidth={2.4} /> 已安装
                                  </span>
                                ) : null}
                              </div>
                              <p
                                className="mt-1 line-clamp-2"
                                style={{ fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.45 }}
                              >
                                {storeApp.shortDesc || storeApp.description || "开箱即用的内置 3pace 小程序"}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center justify-end gap-2 pt-0.5">
                            <button
                              type="button"
                              disabled={isInstalling || isPinning}
                              onClick={() => void handlePinStoreApp(storeApp)}
                              className={cn(
                                "tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-all disabled:opacity-55",
                                isPinned ? "font-medium" : "font-normal hover:bg-[var(--bg-hover)]",
                              )}
                              style={{
                                background: isPinned ? "var(--bg-subtle)" : "transparent",
                                border: "0.5px solid var(--edge-hairline)",
                                color: isPinned ? "var(--ink-primary)" : "var(--ink-secondary)",
                              }}
                              title={isPinned ? "取消固定到左侧一级导航栏" : "固定到左侧一级导航栏"}
                            >
                              {isPinning ? (
                                <Loader2 size={11.5} className="animate-spin" />
                              ) : (
                                <Pin size={11.5} className={isPinned ? "fill-current" : ""} />
                              )}
                              <span>{isPinned ? "已固定一级栏" : "固定到一级栏"}</span>
                            </button>

                            <Button
                              size="xs"
                              variant={isInstalled ? "secondary" : "primary"}
                              disabled={isInstalling || isPinning}
                              onClick={() => void handleInstallAndOpenStoreApp(storeApp)}
                            >
                              {isInstalling ? (
                                <Loader2 size={11.5} className="animate-spin" />
                              ) : isInstalled ? (
                                <ArrowUpRight size={12} />
                              ) : (
                                <Download size={11.5} />
                              )}
                              <span>{isInstalling ? "安装中…" : isInstalled ? "打开" : "安装并打开"}</span>
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : filter === "automation" ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="tablist"
                    aria-label="自动化分类"
                    className="inline-flex w-fit items-center gap-0.5 rounded-[10px] p-0.5"
                    style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                  >
                    {(
                      [
                        {
                          id: "triggers" as const,
                          label: "事件触发",
                          count: (snapshot.eventTriggers ?? []).length,
                          Icon: Webhook,
                        },
                        ...(counts.automation > 0
                          ? [
                              {
                                id: "apps" as const,
                                label: "自动化小程序",
                                count: counts.automation,
                                Icon: Zap,
                              },
                            ]
                          : []),
                      ] as const
                    ).map(({ id, label, count, Icon }) => {
                      const selected = automationSubTab === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          onClick={() => setAutomationSubTab(id)}
                          className={cn(
                            "flex cursor-pointer items-center gap-1.5 rounded-[8px] border-0 px-3 py-1.5 text-[12.5px] outline-none transition-all",
                            selected
                              ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                              : "bg-transparent font-normal text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                          )}
                        >
                          <Icon size={13} strokeWidth={selected ? 1.8 : 1.5} />
                          <span>{label}</span>
                          {count > 0 ? (
                            <span className="tp-tabular text-[11px] text-[var(--ink-muted)]">
                              {count}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      try {
                        window.sessionStorage.setItem("3pace:routines-initial-tab", "routines");
                      } catch {
                        // ignore storage error
                      }
                      window.dispatchEvent(new CustomEvent("3pace:open-routines-tab", { detail: { tab: "routines" } }));
                      setActiveSection("routines");
                    }}
                    className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Terminal size={12.5} />
                    <span>
                      定时脚本{(snapshot.scriptRoutines ?? []).length > 0 ? ` (${(snapshot.scriptRoutines ?? []).length})` : ""} 已归入「定时任务」→
                    </span>
                  </button>
                </div>

                {automationSubTab === "triggers" ? (
                  <EventTriggersTab
                    initialItems={snapshot.eventTriggers ?? []}
                    bots={snapshot.bots}
                    groups={snapshot.groups}
                    threads={snapshot.threads}
                    skills={snapshot.skills}
                    onRefreshSnapshot={refreshSnapshot}
                    externalCreateSignal={triggerCreateSignal}
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {filteredApps.map((app) => {
                      const proc = snapshot.processes.find((p) => p.id === `proc_miniapp_${app.id}`);
                      return (
                        <MiniAppWallCard
                          key={app.id}
                          app={app}
                          projectName={resolveAppProjectName(app)}
                          ownership={resolveMiniAppOwnership(app, snapshot.me)}
                          isRunning={proc?.status === "running"}
                          onOpen={() => handleOpenCard(app.id)}
                          onTogglePin={() => void handleTogglePin(app)}
                          onEdit={() => handleOpenEdit(app)}
                          onDelete={() => void handleDeleteApp(app)}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            ) : snapshot.miniApps.length === 0 ? (
              <EmptyState
                icon={<LayoutGrid size={24} strokeWidth={1.6} />}
                title="还没有小程序"
                body="接入一个常用的网页后台、本地 IDE 程序或专属自动化，随时一键打开。"
                action={
                  <Button variant="primary" onClick={handleOpenCreate}>
                    <Plus size={14} /> 新建小程序
                  </Button>
                }
              />
            ) : filteredApps.length === 0 ? (
              <EmptyState
                icon={<Search size={22} strokeWidth={1.6} />}
                title="没有匹配的小程序"
                body="试试切换分类或关键词，或者直接新建一个小程序。"
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {filteredApps.map((app) => {
                  const proc = snapshot.processes.find((p) => p.id === `proc_miniapp_${app.id}`);
                  return (
                    <MiniAppWallCard
                      key={app.id}
                      app={app}
                      projectName={resolveAppProjectName(app)}
                      ownership={resolveMiniAppOwnership(app, snapshot.me)}
                      isRunning={proc?.status === "running"}
                      onOpen={() => handleOpenCard(app.id)}
                      onTogglePin={() => void handleTogglePin(app)}
                      onEdit={() => handleOpenEdit(app)}
                      onDelete={() => void handleDeleteApp(app)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {modal}
      </div>
    );
  }

  // Opened Single Mini-App Mode
  const activeOwnership = resolveMiniAppOwnership(activeApp, snapshot.me);
  const activePerms = normalizeMiniAppPermissions(activeApp);
  const activeKind = inferMiniAppKind(activeApp);
  const partition =
    (activeApp as MiniAppItem & { partition?: string }).partition ||
    (activePerms.isolateSession ? `persist:3pace-app-${activeApp.id}` : "persist:3pace-shared");
  const rawAppUrl = activeApp.url || detectedUrls[activeApp.id] || "";
  const isRemoteLocalMiniApp = Boolean(
    activeApp.kind === "url" &&
      rawAppUrl &&
      isLocalMiniAppUrl(rawAppUrl) &&
      !activeApp.localPath?.trim() &&
      !activeApp.startCommand?.trim(),
  );
  const proxyOrigin =
    API_ORIGIN || (typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:19300");
  const effectiveAppUrl = isRemoteLocalMiniApp
    ? `${proxyOrigin}/api/mini-apps/${encodeURIComponent(activeApp.id)}/proxy/`
    : rawAppUrl;
  const liveUrl = navState.url || effectiveAppUrl;
  const domainLabel =
    activeApp.kind === "url"
      ? formatDomain(isRemoteLocalMiniApp ? rawAppUrl : liveUrl)
      : "HTML 小程序";
  const isHostOwnedIde = Boolean(activeApp.localPath?.trim() && activeApp.startCommand?.trim());
  const ideProcess = snapshot.processes.find((p) => p.id === `proc_miniapp_${activeApp.id}`) ?? null;
  const ideRunning = ideProcess?.status === "running";
  const activeFeedback = launchFeedback?.appId === activeApp.id ? launchFeedback : null;
  const activeHtmlCacheKey = `${activeApp.id}:${activeApp.updatedAt ?? ""}`;
  const activeHtmlContent = activeApp.htmlContent || hydratedHtmlById[activeHtmlCacheKey] || "";
  const isHydratingActiveHtml =
    activeApp.kind === "html" && !activeHtmlContent && loadingHtmlAppId === activeApp.id;
  const hasVisualSurface = Boolean((activeApp.kind === "html" && activeHtmlContent) || effectiveAppUrl);

  const openExternal = () => {
    const target = surfaceRef.current?.getCurrentUrl() || liveUrl;
    if (!target || activeApp.kind !== "url") return;
    if (window.threePace?.openExternal) {
      void window.threePace.openExternal(target);
    } else {
      window.open(target, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div className="flex h-full w-full overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {/* Clean minimal header */}
        <header
          className="app-drag-region flex h-[48px] shrink-0 items-center justify-between gap-3 px-4"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)", background: "var(--bg-canvas)" }}
        >
          <div className="app-no-drag flex min-w-0 items-center gap-2.5">
            <Button size="xs" variant="secondary" onClick={handleBackToWall}>
              <ArrowLeft size={13} /> 返回小程序
            </Button>

            <span className="h-3.5 w-[0.5px] shrink-0" style={{ background: "var(--edge-strong)" }} />

            <div className="flex min-w-0 items-center gap-2">
              {activeKind === "ide" ? (
                <Terminal size={14} strokeWidth={1.65} style={{ color: "var(--ink-secondary)", flexShrink: 0 }} />
              ) : activeKind === "automation" ? (
                <Zap size={14} strokeWidth={1.65} style={{ color: "var(--ink-secondary)", flexShrink: 0 }} />
              ) : activeApp.kind === "url" ? (
                <Globe size={14} strokeWidth={1.65} style={{ color: "var(--ink-secondary)", flexShrink: 0 }} />
              ) : (
                <Code2 size={14} strokeWidth={1.65} style={{ color: "var(--ink-secondary)", flexShrink: 0 }} />
              )}
              <span className="truncate" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                {activeApp.name}
              </span>
              {domainLabel ? (
                <span
                  className="font-mono-code hidden truncate rounded-full px-2.5 py-0.5 sm:inline-block"
                  style={{ background: "var(--bg-subtle)", fontSize: 11.5, color: "var(--ink-tertiary)", maxWidth: 220 }}
                >
                  {domainLabel}
                </span>
              ) : null}
              <span
                className="hidden shrink-0 items-center gap-1 md:inline-flex"
                style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
              >
                <span>{activeOwnership.metaText}</span>
                {activeOwnership.roleLabel ? (
                  <span
                    className="rounded-full px-1.5 py-[1px]"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 500,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {activeOwnership.roleLabel}
                  </span>
                ) : null}
                {(() => {
                  const ap = (
                    activeApp as MiniAppItem & {
                      accessPolicy?: "normal" | "automation_only" | "readonly_locked";
                    }
                  ).accessPolicy;
                  if (ap !== "automation_only" && ap !== "readonly_locked") return null;
                  return (
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-1.5 py-[1px]"
                      title={
                        ap === "readonly_locked"
                          ? "全局只读锁：禁止手动与自动化写操作"
                          : "仅允许自动化：手动打开为受限提醒模式"
                      }
                      style={{
                        fontSize: 10.5,
                        fontWeight: 500,
                        background:
                          ap === "readonly_locked"
                            ? "rgba(239, 68, 68, 0.12)"
                            : "rgba(245, 158, 11, 0.14)",
                        color:
                          ap === "readonly_locked"
                            ? "var(--status-danger)"
                            : "var(--status-warning, #B45309)",
                      }}
                    >
                      <Lock size={9.5} strokeWidth={2.2} />
                      <span>{ap === "readonly_locked" ? "全局只读锁" : "仅允许自动化"}</span>
                    </span>
                  );
                })()}
              </span>
            </div>
          </div>

          <div className="app-no-drag relative flex shrink-0 items-center gap-1.5">
            {isHostOwnedIde ? (
              ideRunning ? (
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={stoppingAppId === activeApp.id}
                  onClick={() => void handleStopIdeService(activeApp)}
                >
                  {stoppingAppId === activeApp.id ? (
                    <Loader2 size={11.5} className="animate-spin" />
                  ) : (
                    <Square size={10.5} />
                  )}
                  <span>{stoppingAppId === activeApp.id ? "停止中…" : "停止服务"}</span>
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="primary"
                  disabled={launchingAppId === activeApp.id}
                  onClick={() => void handleLaunchIdeService(activeApp)}
                >
                  {launchingAppId === activeApp.id ? (
                    <Loader2 size={11.5} className="animate-spin" />
                  ) : (
                    <Play size={11} />
                  )}
                  <span>{launchingAppId === activeApp.id ? "启动中…" : "启动服务"}</span>
                </Button>
              )
            ) : null}

            {hasVisualSurface ? (
              <IconButton label="刷新小程序" size="sm" onClick={() => surfaceRef.current?.reload()}>
                <RotateCw size={13.5} className={navState.loading ? "animate-spin" : ""} />
              </IconButton>
            ) : null}

            {activeApp.kind === "url" && effectiveAppUrl ? (
              <IconButton label="在系统浏览器打开" size="sm" onClick={openExternal}>
                <ExternalLink size={13.5} />
              </IconButton>
            ) : null}

            <button
              type="button"
              className={cn("tp-chip", activeApp.pinnedToNav && "tp-is-active")}
              title={activeApp.pinnedToNav ? "取消固定到左侧一级导航栏" : "固定到左侧一级导航栏"}
              onClick={() => void handleTogglePin(activeApp)}
            >
              <Pin size={13} strokeWidth={1.8} className={activeApp.pinnedToNav ? "fill-current" : ""} />
              <span>{activeApp.pinnedToNav ? "取消固定" : "固定到一级导航"}</span>
            </button>

            <IconButton label="小程序设置" size="sm" onClick={() => handleOpenEdit(activeApp)}>
              <Settings2 size={13.5} />
            </IconButton>

            <IconButton label="删除小程序" size="sm" onClick={() => void handleDeleteApp(activeApp)}>
              <Trash2 size={13.5} />
            </IconButton>

            <button
              type="button"
              className={cn("tp-chip", shareOpen && "tp-is-active")}
              onClick={() => setShareOpen(true)}
            >
              {activeApp.visibility === "shared" ? (
                <Globe size={13.5} strokeWidth={1.7} />
              ) : (
                <Lock size={13.5} strokeWidth={1.7} />
              )}
              <span>
                {activeApp.visibility === "shared" && (activeApp.accessGrants?.length ?? 0) > 0
                  ? `分享 / 权限 · ${activeApp.accessGrants?.length}`
                  : "分享 / 权限"}
              </span>
            </button>

            <button
              type="button"
              className={cn("tp-chip", policyOpen && "tp-is-active")}
              aria-expanded={policyOpen}
              onClick={() => setPolicyOpen((v) => !v)}
            >
              <ShieldCheck size={14} strokeWidth={1.7} /> AI 权限
            </button>

            {policyOpen ? (
              <div className="tp-popover absolute top-9 right-16 z-30 flex w-[288px] flex-col gap-3 p-4">
                <div className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    访问锁策略
                  </span>
                  <div
                    className="grid grid-cols-3 gap-0.5 rounded-[9px] p-0.5"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {(
                      [
                        { value: "normal", label: "正常" },
                        { value: "automation_only", label: "仅允许自动化" },
                        { value: "readonly_locked", label: "全局只读锁" },
                      ] as const
                    ).map((opt) => {
                      const currentPolicy =
                        (
                          activeApp as MiniAppItem & {
                            accessPolicy?: "normal" | "automation_only" | "readonly_locked";
                          }
                        ).accessPolicy ?? "normal";
                      const active = currentPolicy === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() =>
                            void updateMiniApp(
                              activeApp.id,
                              { accessPolicy: opt.value } as Partial<MiniAppItem>,
                            )
                          }
                          className={cn(
                            "rounded-[7px] border-0 px-1.5 py-1 text-[11px] cursor-pointer transition-all",
                            active && "shadow-[var(--shadow-xs)]",
                          )}
                          style={{
                            background: active ? "var(--bg-elevated)" : "transparent",
                            color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                            fontWeight: active ? 500 : 400,
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div
                  className="flex items-center justify-between gap-3 pt-2"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <span style={{ fontSize: 12.5 }}>AI 读屏与只读查询放行</span>
                  <Switch
                    checked={activePerms.readDefaultAllow}
                    onChange={(v) =>
                      void updateMiniApp(activeApp.id, {
                        readDefaultAllow: v,
                        permissions: { ...activePerms, readDefaultAllow: v },
                      })
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span style={{ fontSize: 12.5 }}>写操作需「拍板确认卡」</span>
                  <Switch
                    checked={activePerms.writeRequiresConfirm}
                    onChange={(v) =>
                      void updateMiniApp(activeApp.id, {
                        writeRequiresConfirmCard: v,
                        permissions: { ...activePerms, writeRequiresConfirm: v },
                      })
                    }
                  />
                </div>
                {activeApp.kind === "url" ? (
                  <p className="tp-hint">
                    {activePerms.isolateSession
                      ? "会话数据独立保存在当前小程序隔离分区中。"
                      : "当前与其他小程序共享会话分区。"}
                  </p>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              title="复制 3pace MiniApp SDK 适配提示词（发给 Bot 自动迁移共享状态与个人设置）"
              className={cn("tp-chip", sdkPromptCopied && "tp-is-active")}
              onClick={() => handleCopySdkPrompt(activeApp.name)}
            >
              {sdkPromptCopied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.7} />}
              <span>{sdkPromptCopied ? "已复制" : "复制 SDK 提示词"}</span>
            </button>

            {hasVisualSurface ? (
              <button
                type="button"
                title="Design Mode：开启后可在页面中点选任意 DOM 元素并直接发给 AI 修改"
                className={cn("tp-chip", designMode && "tp-is-active")}
                onClick={() => {
                  setDesignMode((v) => {
                    const next = !v;
                    if (!next) {
                      setPickedElement(null);
                      setDesignError(null);
                    }
                    return next;
                  });
                }}
              >
                <MousePointerClick size={13.5} strokeWidth={1.75} />
                <span>点选元素发给 AI</span>
              </button>
            ) : null}

            <button
              type="button"
              className={cn("tp-chip", aiDrawerOpen && "tp-is-active")}
              onClick={() => setAiDrawerOpen((v) => !v)}
            >
              <MessageSquareShare size={14} strokeWidth={1.7} /> 问 AI
            </button>
          </div>
        </header>

        {/* Access Lock Notice Banner when automation_only or readonly_locked */}
        {(() => {
          const ap = (
            activeApp as MiniAppItem & {
              accessPolicy?: "normal" | "automation_only" | "readonly_locked";
            }
          ).accessPolicy;
          if (ap !== "automation_only" && ap !== "readonly_locked") return null;
          return (
            <div
              className="flex items-center justify-between gap-3 px-4 py-1.5"
              style={{
                background:
                  ap === "readonly_locked"
                    ? "rgba(239, 68, 68, 0.08)"
                    : "rgba(245, 158, 11, 0.09)",
                borderBottom: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                color: "var(--ink-secondary)",
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Lock
                  size={12.5}
                  className="shrink-0"
                  style={{
                    color:
                      ap === "readonly_locked"
                        ? "var(--status-danger)"
                        : "var(--status-warning, #B45309)",
                  }}
                />
                <span className="truncate">
                  {ap === "readonly_locked"
                    ? "当前小程序已开启「全局只读锁」，已拦截所有 AI 与自动化写入操作。"
                    : "当前小程序已设为「仅允许自动化」模式——手动访问仅作查看提醒，可在右上角「AI 权限」中调整。"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPolicyOpen(true)}
                className="shrink-0 border-0 bg-transparent p-0 text-[11.5px] font-medium cursor-pointer hover:underline"
                style={{ color: "var(--ink-primary)" }}
              >
                调整权限
              </button>
            </div>
          );
        })()}

        {/* Host-Owned IDE Live Service Status Bar */}
        {isHostOwnedIde && (!ideRunning || activeFeedback) ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
            style={{
              background: "var(--bg-subtle)",
              borderBottom: "0.5px solid var(--edge-hairline)",
              fontSize: 12,
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{
                  background: ideRunning
                    ? "var(--status-online)"
                    : activeFeedback?.tone === "err"
                      ? "var(--status-danger)"
                      : "var(--edge-strong)",
                }}
              />
              <span
                className="truncate"
                style={{
                  color: activeFeedback?.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
                }}
              >
                {activeFeedback
                  ? activeFeedback.text
                  : `本地服务尚未启动（${activeApp.startCommand}）· 启动后页面将自动加载`}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {!ideRunning ? (
                <Button
                  size="xs"
                  variant="primary"
                  disabled={launchingAppId === activeApp.id}
                  onClick={() => void handleLaunchIdeService(activeApp)}
                >
                  {launchingAppId === activeApp.id ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
                  <span>一键启动服务</span>
                </Button>
              ) : (
                <Button size="xs" variant="secondary" onClick={() => surfaceRef.current?.reload()}>
                  <RotateCw size={11} /> 刷新画面
                </Button>
              )}
            </div>
          </div>
        ) : null}

        {/* Design Mode Active Hint Strip */}
        {designMode && hasVisualSurface ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-[12px]"
            style={{
              background: designError ? "rgba(220,38,38,0.10)" : "var(--selection-bg)",
              borderBottom: "0.5px solid var(--edge-hairline)",
              color: designError ? "var(--status-danger)" : "var(--ink-primary)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <MousePointerClick size={13} className="shrink-0" />
              <span className="truncate font-medium">
                {designError
                  ? designError
                  : "Design Mode 已开启 · 悬停高亮页面元素，点击任意元素即可向 AI 下达精准修改指令"}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setDesignMode(false);
                setPickedElement(null);
                setDesignError(null);
              }}
              className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer border-0 bg-transparent hover:bg-black/5"
              style={{ color: "inherit" }}
            >
              退出点选
            </button>
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {isHydratingActiveHtml ? (
            <div
              className="flex flex-1 items-center justify-center text-[13px]"
              style={{ background: "var(--bg-canvas)", color: "var(--ink-muted)" }}
            >
              正在加载小程序内容…
            </div>
          ) : hasVisualSurface ? (
            <SingleMiniAppSurface
              ref={surfaceRef}
              appId={activeApp.id}
              appName={activeApp.name}
              kind={activeApp.kind}
              url={effectiveAppUrl}
              htmlContent={activeHtmlContent}
              updatedAt={activeApp.updatedAt}
              partition={partition}
              isElectron={isElectron}
              designMode={designMode}
              onPickElement={handlePickElement}
              onDesignModeError={handleDesignModeError}
              onNavStateChange={handleNavStateChange}
            />
          ) : (
            <div className="flex flex-1 flex-col overflow-y-auto px-8 py-8" style={{ background: "var(--bg-canvas)" }}>
              <div className="mx-auto flex w-full max-w-[720px] flex-col">
                <div
                  className="flex flex-wrap items-center justify-between gap-4 pb-5"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <WebAppFavicon app={activeApp} size={46} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="m-0 truncate" style={{ fontSize: 16, fontWeight: 600, color: "var(--ink-primary)" }}>
                          {activeApp.name}
                        </h2>
                        <span
                          className="rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {APP_KIND_META[activeKind].label}
                        </span>
                      </div>
                      <p className="mt-1 mb-0" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                        {activeApp.description || activeApp.startCommand || "纯自动化小程序，点击下方任务即可立即触发执行。"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {isHostOwnedIde ? (
                      ideRunning ? (
                        <Button size="xs" variant="secondary" disabled={stoppingAppId === activeApp.id} onClick={() => void handleStopIdeService(activeApp)}>
                          <Square size={11} /> 停止服务
                        </Button>
                      ) : (
                        <Button size="xs" variant="primary" disabled={launchingAppId === activeApp.id} onClick={() => void handleLaunchIdeService(activeApp)}>
                          <Play size={11} /> 启动服务
                        </Button>
                      )
                    ) : null}
                    <Button size="xs" variant="secondary" onClick={() => handleOpenEdit(activeApp)}>
                      <Settings2 size={12} /> 管理自动化
                    </Button>
                  </div>
                </div>

                {(activeApp.automations ?? []).length === 0 ? (
                  <EmptyState
                    icon={<Zap size={22} strokeWidth={1.6} />}
                    title="尚未配置专属自动化任务"
                    body="在小程序设置中新增自动化任务、填写网页地址或切换内置代码程序后，即可在此使用。"
                    action={
                      <Button size="sm" variant="primary" onClick={() => handleOpenEdit(activeApp)}>
                        <Plus size={13} /> 添加自动化任务
                      </Button>
                    }
                  />
                ) : (
                  <div className="flex flex-col pt-5">
                    <div className="pb-2" style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-tertiary)" }}>
                      专属自动化任务（{(activeApp.automations ?? []).length}）
                    </div>
                    {(activeApp.automations ?? []).map((auto, idx) => {
                      const isRunningThis = runningAutoId === auto.id;
                      const feedbackText = autoRunFeedback[auto.id] || auto.lastSummary;
                      return (
                        <div
                          key={auto.id}
                          className="flex flex-col gap-1.5 py-3.5"
                          style={idx > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate" style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                                {auto.name}
                              </span>
                              <span
                                className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 10.5,
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-tertiary)",
                                }}
                              >
                                {auto.trigger === "schedule" ? (
                                  <>
                                    <Clock size={10} />
                                    <span>{auto.schedule || "定时执行"}</span>
                                  </>
                                ) : (
                                  <>
                                    <Zap size={10} />
                                    <span>手动一键</span>
                                  </>
                                )}
                              </span>
                            </div>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={Boolean(runningAutoId)}
                              onClick={() => void handleRunPanelAutomation(activeApp, auto)}
                            >
                              {isRunningThis ? <Loader2 size={11.5} className="animate-spin" /> : <Play size={11} />}
                              <span>{isRunningThis ? "运行中…" : "立即运行"}</span>
                            </Button>
                          </div>
                          {auto.prompt ? (
                            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.55 }}>
                              {auto.prompt}
                            </div>
                          ) : null}
                          {feedbackText ? (
                            <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                              最近运行：{feedbackText}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Sleek Inline Element Modification Popover ("想怎么改这个元素？") */}
          {pickedElement ? (
            <div
              className="absolute right-4 bottom-4 left-4 z-30 mx-auto max-w-[560px] rounded-[14px] p-3.5 shadow-2xl"
              style={{
                background: "var(--bg-elevated)",
                border: "1px solid var(--ink-primary)",
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="font-mono-code rounded px-1.5 py-0.5 text-[11px] font-semibold"
                      style={{ background: "var(--bg-raised)", color: "var(--ink-primary)" }}
                    >
                      &lt;{pickedElement.tag}&gt;
                    </span>
                    <span
                      className="font-mono-code truncate text-[11px]"
                      style={{ color: "var(--ink-secondary)", maxWidth: 340 }}
                      title={pickedElement.selector}
                    >
                      {pickedElement.selector}
                    </span>
                  </div>
                  {pickedElement.text ? (
                    <div
                      className="mt-1 truncate text-[11.5px]"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      “{pickedElement.text}”
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label="关闭元素修改浮窗"
                  onClick={() => setPickedElement(null)}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-0 bg-transparent hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <X size={13} />
                </button>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <input
                  autoFocus
                  type="text"
                  value={designInstruction}
                  onChange={(e) => setDesignInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleSendPickedElementToAi();
                    } else if (e.key === "Escape") {
                      setPickedElement(null);
                    }
                  }}
                  placeholder="想怎么改这个元素？例如：改成圆角蓝色主按钮、增大字号和间距…"
                  className="tp-input h-8 min-w-0 flex-1 px-2.5 text-[12.5px]"
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!designInstruction.trim() || designSending}
                  onClick={() => void handleSendPickedElementToAi()}
                >
                  {designSending ? <Loader2 size={12.5} className="animate-spin" /> : <Send size={12.5} />}
                  <span>{designSending ? "发送中…" : "发给 AI"}</span>
                </Button>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {["优化配色与对比度", "增大内边距与圆角", "优化文案与排版", "改成响应式布局"].map((quick) => (
                  <button
                    key={quick}
                    type="button"
                    onClick={() => void handleSendPickedElementToAi(quick)}
                    className="rounded-full px-2.5 py-0.5 text-[11px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {quick}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {aiDrawerOpen ? (
        <SplitPane side="right" width={aiWidth} minWidth={300} maxWidth={480} onWidthChange={setAiWidth}>
          <MiniAppAiSidePanel
            activeApp={activeApp}
            onReadScreen={handleReadScreen}
            preferredThreadId={aiPreferredThreadId}
          />
        </SplitPane>
      ) : null}

      {modal}

      <ShareAccessModal
        open={shareOpen}
        resourceKind="mini_app"
        resourceId={activeApp.id}
        resourceTitle={activeApp.name}
        visibility={activeApp.visibility ?? "private"}
        accessGrants={activeApp.accessGrants ?? []}
        friends={snapshot.friends}
        projects={snapshot.projects}
        ownerName={activeOwnership.ownerName}
        sharedByName={activeOwnership.sharedByName}
        isOwner={activeOwnership.isOwner}
        onClose={() => setShareOpen(false)}
        onSaved={async () => {
          await refreshSnapshot();
        }}
      />
    </div>
  );
}
