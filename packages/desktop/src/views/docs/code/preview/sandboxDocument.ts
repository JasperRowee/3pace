/**
 * Interactive preview document builder.
 *
 * Isolation model:
 *  - iframe `sandbox="allow-scripts"` only → opaque origin, no same-origin access to 3pace, no popups,
 *    no top navigation, no form submission;
 *  - a CSP `<meta>` injected *before any user markup* → no network at all (fetch/XHR/WebSocket/img/script src),
 *    only inline script/style and data:/blob: media;
 *  - CSP cannot stop a document from navigating *itself* (`location.href`, links, meta refresh), and Chrome
 *    does not fire Navigation API `navigate` events inside an opaque-origin sandbox. The user document therefore
 *    runs one level down, inside a script-free-of-user-code wrapper frame whose CSP is `frame-src 'none'`:
 *    every navigation of the inner frame is checked against the wrapper's policy *before* a request is issued
 *    (verified in real Chrome: navigationLock.chrome.code-ide.test.ts). The parent's load guard stays as a backstop;
 *  - console bridge posts to the parent; the parent trusts a message only if it comes from *its own*
 *    iframe window AND carries the per-document channel id.
 */

export const PREVIEW_SANDBOX = "allow-scripts";

export const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

export interface PreviewDiagnostic {
  line: number;
  column: number;
  text: string;
}

export type PreviewSource =
  | { kind: "empty" }
  | { kind: "html"; html: string }
  | { kind: "script"; js: string }
  | { kind: "error"; diagnostics: PreviewDiagnostic[] };

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;

const HTML_FRAGMENT_RE = /<\s*(div|section|main|header|footer|nav|article|canvas|svg|style|button|h[1-6]|p|ul|ol|table|form|script|span|img|link|meta|body)[\s>/]/i;

export function classifyPreviewSource(code: string): "empty" | "html" | "script" {
  const trimmed = code.trim();
  if (!trimmed) return "empty";
  if (/<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) return "html";
  // JSX components start with code (import/export/function/const…), HTML fragments start with a tag
  if (trimmed.startsWith("<") && HTML_FRAGMENT_RE.test(trimmed)) return "html";
  return "script";
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function consoleBridge(channelId: string): string {
  return `<script>
(function () {
  var cid = ${JSON.stringify(channelId)};
  function ser(v) {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.stack || v.message || String(v);
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }
  function emit(level, args) {
    try {
      window.parent.postMessage({ __tpDemoConsole: true, channelId: cid, level: level,
        text: Array.prototype.slice.call(args).map(ser).join(" ") }, "*");
    } catch (e) {}
  }
  ["log", "info", "warn", "error"].forEach(function (lv) {
    var orig = console[lv];
    console[lv] = function () { emit(lv, arguments); if (typeof orig === "function") { try { orig.apply(console, arguments); } catch (e) {} } };
  });
  window.addEventListener("error", function (ev) { emit("error", [ev.message || "Runtime Error", ev.lineno ? "(line " + ev.lineno + ")" : ""]); });
  window.addEventListener("unhandledrejection", function (ev) { emit("error", ["Unhandled Promise Rejection:", ev.reason]); });
  document.addEventListener("securitypolicyviolation", function (ev) { emit("warn", ["已拦截沙箱外部请求:", ev.blockedURI || ev.violatedDirective]); });
})();
</script>`;
}

/** Minimal JSX runtime so compiled TSX runs without React or any network fetch. */
const JSX_RUNTIME = `<script>
var __tpFragment = "__tpFragment";
function __tpH(type, props) {
  var children = Array.prototype.slice.call(arguments, 2);
  if (typeof type === "function") return type(Object.assign({}, props || {}, { children: children }));
  var el = type === __tpFragment ? document.createDocumentFragment() : document.createElement(type);
  if (props && type !== __tpFragment) {
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (k === "children" || v == null || v === false) return;
      if (k === "style" && typeof v === "object") { Object.assign(el.style, v); return; }
      if (k === "className") { el.setAttribute("class", v); return; }
      if (/^on[A-Z]/.test(k) && typeof v === "function") { el.addEventListener(k.slice(2).toLowerCase(), v); return; }
      el.setAttribute(k, v === true ? "" : String(v));
    });
  }
  (function append(list) {
    list.forEach(function (c) {
      if (c == null || c === false || c === true) return;
      if (Array.isArray(c)) return append(c);
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    });
  })(children);
  return el;
}
</script>`;

const BASE_STYLE = `<style>*{box-sizing:border-box}body{margin:0;padding:20px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;font-size:13.5px;line-height:1.6}pre{white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}</style>`;

function shell(channelId: string, head: string, body: string): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head>${CSP_META}<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${consoleBridge(channelId)}${head}</head><body>${body}</body></html>`;
}

function stripRefresh(html: string): string {
  return html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");
}

/** Puts the CSP first: right after the doctype, before any user `<head>`/`<script>` can run. */
function injectIntoHtml(html: string, channelId: string): string {
  const safe = stripRefresh(html);
  const prelude = `${CSP_META}${consoleBridge(channelId)}`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(safe);
  if (doctype) return `${doctype[0].trim()}${prelude}${safe.slice(doctype.index + doctype[0].length)}`;
  return `${prelude}${safe}`;
}

export function buildPreviewSrcDoc(src: PreviewSource, channelId: string): string {
  switch (src.kind) {
    case "empty":
      return shell(channelId, BASE_STYLE, "<p>输入 HTML / CSS / JS / TS / JSX 代码或选择一个起步模板</p>");
    case "error":
      return shell(
        channelId,
        BASE_STYLE,
        `<p><strong>编译失败</strong></p>${src.diagnostics
          .map((d) => `<pre>${d.line}:${d.column}  ${escapeHtml(d.text)}</pre>`)
          .join("")}`,
      );
    case "script":
      return shell(
        channelId,
        `${BASE_STYLE}${JSX_RUNTIME}`,
        `<div id="root"></div><script>
try {
${src.js.replace(/<\/script/gi, "<\\/script")}
  if (typeof __tpDefault === "function") {
    var __out = __tpDefault({});
    if (__out instanceof Node) document.getElementById("root").appendChild(__out);
    else if (__out !== undefined) document.getElementById("root").textContent = String(__out);
  }
} catch (err) { console.error(err); }
</script>`,
      );
    case "html":
      return injectIntoHtml(src.html, channelId);
  }
}

export interface ConsoleMessageData {
  __tpDemoConsole: true;
  channelId: string;
  level?: "log" | "info" | "warn" | "error";
  text?: string;
}

export function isTrustedConsoleMessage(
  event: { source: unknown; data: unknown },
  frameWindow: Window | null | undefined,
  channelId: string,
): event is { source: Window; data: ConsoleMessageData } {
  if (!frameWindow || event.source !== frameWindow) return false;
  const data = event.data as Partial<ConsoleMessageData> | null;
  return Boolean(data && typeof data === "object" && data.__tpDemoConsole === true && data.channelId === channelId);
}

/** Policy of the wrapper document. `frame-src 'none'` is what blocks the inner frame's navigations. */
export const PREVIEW_WRAPPER_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "frame-src 'none'",
  "child-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

export const PREVIEW_INNER_FRAME_ID = "tp-preview-inner";

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * Wraps a preview document (from `buildPreviewSrcDoc`) in the navigation-blocking wrapper. The wrapper carries
 * no user code: the inner document lives in an attribute-escaped `srcdoc`, and the wrapper only relays console
 * messages from *its own* inner frame to the parent and reports blocked navigations.
 */
export function wrapPreviewDocument(innerSrcDoc: string, channelId: string): string {
  const relay = `<script>
(function () {
  var cid = ${JSON.stringify(channelId).replace(/</g, "\\u003c")};
  window.addEventListener("message", function (e) {
    var f = document.getElementById(${JSON.stringify(PREVIEW_INNER_FRAME_ID)});
    if (!f || e.source !== f.contentWindow) return;
    try { window.parent.postMessage(e.data, "*"); } catch (err) {}
  });
  document.addEventListener("securitypolicyviolation", function (ev) {
    try { window.parent.postMessage({ __tpDemoConsole: true, channelId: cid, level: "warn", text: "已拦截预览页面跳转: " + (ev.blockedURI || ev.violatedDirective) }, "*"); } catch (err) {}
  });
})();
</script>`;
  return `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${PREVIEW_WRAPPER_CSP}"><meta charset="UTF-8">${relay}<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe id="${PREVIEW_INNER_FRAME_ID}" sandbox="${PREVIEW_SANDBOX}" srcdoc="${escapeAttr(innerSrcDoc)}"></iframe></body></html>`;
}
