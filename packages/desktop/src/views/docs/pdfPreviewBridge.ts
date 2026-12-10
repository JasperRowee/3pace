/**
 * PDF template custom-HTML preview isolation.
 *
 * The A4 preview renders user / AI-authored template HTML with scripts allowed, so it must run in an OPAQUE
 * origin (iframe sandbox WITHOUT `allow-same-origin`): template scripts then cannot read the app's DOM,
 * localStorage / cookies or call the app origin with its credentials. The editor therefore never touches
 * `contentDocument`; a small bridge injected into the srcdoc reports the content height and the inline-edited
 * HTML over postMessage, and receives the inline-edit toggle the same way.
 *
 * Trust model:
 *  - The bridge is the FIRST script of the document (right after the CSP meta), runs as an IIFE, keeps the nonce in
 *    its closure and removes its own <script> element, so template scripts never see the frame→parent nonce. The
 *    parent → frame direction uses a separate key (`inKey`), which only lets a template toggle inline editing on
 *    its own document.
 *  - The preview CSP allows ONLY the bridge script (`script-src 'nonce-…'`): template scripts and inline event
 *    handlers never run, so templates are static layout.
 *  - The parent accepts a message only when `event.source` is this preview's `contentWindow`, `event.origin` is the
 *    opaque "null" origin AND it carries the nonce; heights are clamped, write-back HTML is size-capped and passed through `sanitizeTemplateWriteback`
 *    (no scripts / event handlers / frames / javascript: URLs / meta refresh / base) before it is stored.
 *  - A template CSP (`default-src 'none'; connect-src 'none'; form-action 'none'` …) is injected in BOTH the preview
 *    srcdoc and the HTML handed to the PDF exporter: template scripts may lay out the page but cannot reach the
 *    network (fetch / XHR / beacons / forms / frames / external images, scripts, fonts and styles).
 */

export const PDF_BRIDGE_IDS = {
  script: "__tp-a4-bridge",
  csp: "__tp-a4-csp",
  style: "__tp-a4-edit-style",
  css: `
body[data-tp-inline-edit="1"] { cursor: text; }
body[data-tp-inline-edit="1"] *:hover { outline: 1px dashed rgba(13, 13, 13, 0.35); outline-offset: 1px; }
body[data-tp-inline-edit="1"]:focus, body[data-tp-inline-edit="1"] *:focus { outline: 1.5px solid rgba(13, 13, 13, 0.65); outline-offset: 1px; }
`,
} as const;

export type PdfBridgeIds = typeof PDF_BRIDGE_IDS;

export type PdfBridgeFromFrame =
  | { tp: string; kind: "ready" }
  | { tp: string; kind: "height"; h: number }
  | { tp: string; kind: "html"; html: string; commit: boolean };

export type PdfBridgeToFrame = { tp: string; kind: "inline"; enabled: boolean };

interface BridgeParent {
  postMessage(message: unknown, targetOrigin: string): void;
}

/**
 * Runs INSIDE the sandboxed preview. Must stay self-contained (it is stringified into the srcdoc): no references
 * to anything outside its own body. Returns a small API for tests.
 */
export function pdfPreviewBridgeMain(win: Window, parent: BridgeParent, nonce: string, ids: PdfBridgeIds, inKey?: string) {
  const doc = win.document;
  const key = inKey || nonce;
  let editing = false;
  let pending = false;
  const post = (msg: Record<string, unknown>) => {
    msg.tp = nonce;
    parent.postMessage(msg, "*");
  };
  const reportHeight = () => {
    const h = Math.max(doc.documentElement ? doc.documentElement.scrollHeight : 0, doc.body ? doc.body.scrollHeight : 0);
    post({ kind: "height", h });
  };
  const serialize = () => {
    const root = doc.documentElement;
    if (!root) return "";
    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("#" + ids.style + ", #" + ids.script + ", #" + ids.csp).forEach((el) => el.remove());
    const strip = (el: Element) => {
      el.removeAttribute("contenteditable");
      el.removeAttribute("data-tp-inline-edit");
    };
    strip(clone);
    clone.querySelectorAll("[contenteditable], [data-tp-inline-edit]").forEach(strip);
    return "<!DOCTYPE html>\n" + clone.outerHTML;
  };
  const sendHtml = (commit: boolean) => {
    if (!editing) return;
    post({ kind: "html", html: serialize(), commit });
    reportHeight();
  };
  const setInline = (enabled: boolean) => {
    editing = enabled;
    const body = doc.body;
    if (!body) return;
    const existing = doc.getElementById(ids.style);
    if (enabled) {
      body.setAttribute("contenteditable", "true");
      body.setAttribute("data-tp-inline-edit", "1");
      if (!existing) {
        const st = doc.createElement("style");
        st.id = ids.style;
        st.textContent = ids.css;
        (doc.head || doc.documentElement).appendChild(st);
      }
    } else {
      body.removeAttribute("contenteditable");
      body.removeAttribute("data-tp-inline-edit");
      if (existing) existing.remove();
    }
  };
  const onMessage = (data: unknown) => {
    const m = data as { tp?: unknown; kind?: unknown; enabled?: unknown } | null;
    if (!m || m.tp !== key) return;
    if (m.kind === "inline") setInline(m.enabled === true);
  };
  win.addEventListener("message", (ev: MessageEvent) => {
    if (ev.source && ev.source !== (parent as unknown)) return;
    onMessage(ev.data);
  });
  doc.addEventListener(
    "input",
    () => {
      if (!editing || pending) return;
      pending = true;
      win.setTimeout(() => {
        pending = false;
        sendHtml(false);
      }, 0);
    },
    true,
  );
  doc.addEventListener("focusout", () => sendHtml(true), true);
  win.addEventListener("load", reportHeight);
  const start = () => {
    const RO = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (RO && doc.documentElement) new RO(reportHeight).observe(doc.documentElement);
    post({ kind: "ready" });
    reportHeight();
  };
  // injected first (before <body> exists): wait for the DOM, but never re-run
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
  return { setInline, onMessage, serialize };
}

const BRIDGE_SCRIPT_RE = /<script id="__tp-a4-bridge"(?: nonce="[^"]*")?>[\s\S]*?<\/script>/g;
const CSP_META_RE = /<meta id="__tp-a4-csp"[^>]*>/g;
const DOCTYPE_RE = /^\s*<!doctype[^>]*>/i;

function insertAtStart(html: string, chunk: string): string {
  const m = DOCTYPE_RE.exec(html);
  const at = m ? m[0].length : 0;
  return html.slice(0, at) + chunk + html.slice(at);
}

/**
 * CSP for template HTML (preview + export). No template script runs (export: `script-src 'none'`; preview: only the
 * bridge, by nonce); styles may only be inline; nothing may be fetched except images from `data:` / `blob:` and the
 * given trusted origins (the local 3pace API for attachments).
 */
export function buildTemplateCsp(imageOrigins: readonly string[], opts: { scriptNonce?: string } = {}): string {
  const origins = imageOrigins.filter((o) => /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?$/.test(o));
  const nonce = (opts.scriptNonce ?? "").replace(/[^A-Za-z0-9-]/g, "");
  return [
    "default-src 'none'",
    // template scripts and inline handlers NEVER run; the preview allows only the bridge (nonce-bearing tag)
    nonce ? `script-src 'nonce-${nonce}'` : "script-src 'none'",
    "style-src 'unsafe-inline'",
    ["img-src data: blob:", ...origins].join(" "),
    "font-src data:",
    "media-src data: blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** Origins template images may load from: the local 3pace API (and the app's own http origin in dev). */
export function templateImageOrigins(): string[] {
  const out = ["http://127.0.0.1:19300"];
  const own = typeof window !== "undefined" ? window.location?.origin : "";
  if (own && /^https?:\/\//.test(own) && !out.includes(own)) out.push(own);
  return out;
}

/** Puts the template CSP first in the document (idempotent). */
export function injectTemplateCsp(
  html: string,
  imageOrigins: readonly string[] = templateImageOrigins(),
  opts: { scriptNonce?: string } = {},
): string {
  const csp = buildTemplateCsp(imageOrigins, opts);
  const meta = `<meta id="${PDF_BRIDGE_IDS.csp}" http-equiv="Content-Security-Policy" content="${csp}">`;
  return insertAtStart(html.replace(CSP_META_RE, ""), meta);
}

/**
 * srcdoc for the preview: CSP meta, then the bridge as the very first script (before any template script), then the
 * template HTML untouched. `inKey` (parent → frame) defaults to the nonce; pass a different key in production.
 */
export function injectPdfPreviewBridge(html: string, nonce: string, inKey?: string, imageOrigins?: readonly string[]): string {
  const clean = (v: string) => v.replace(/[^A-Za-z0-9-]/g, "");
  const out = clean(nonce);
  const key = clean(inKey ?? nonce);
  const script =
    `<script id="${PDF_BRIDGE_IDS.script}" nonce="${key}">(function () {` +
    `var s = document.currentScript; if (s && s.parentNode) s.parentNode.removeChild(s);` +
    `(${pdfPreviewBridgeMain.toString()})(window, parent, "${out}", ${JSON.stringify(PDF_BRIDGE_IDS)}, "${key}");` +
    `})();</script>`;
  const withBridge = insertAtStart(html.replace(CSP_META_RE, ""), script);
  return injectTemplateCsp(withBridge, imageOrigins, { scriptNonce: key });
}

/** Removes every bridge script and CSP meta (defence in depth for HTML coming back from the preview). */
export function stripPdfPreviewBridge(html: string): string {
  return html.replace(BRIDGE_SCRIPT_RE, "").replace(CSP_META_RE, "");
}

/** Largest template HTML a preview write-back may persist (≈2 MB of text). */
export const PDF_WRITEBACK_MAX_CHARS = 2_000_000;

const ACTIVE_ELEMENTS = "script, iframe, frame, frameset, object, embed, applet, base, link, portal, noscript, meta[http-equiv]";
const URL_ATTRS = ["href", "src", "xlink:href", "action", "formaction", "background", "poster", "data", "srcset"];
const DANGEROUS_URL = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i;

/**
 * HTML reported back by the sandboxed preview → HTML that may be persisted. Keeps text, layout, inline styles and
 * <style>; removes scripts, frames, plugins, <base>, <link>, meta refresh, event handlers, srcdoc, form targets and
 * javascript:/vbscript:/data:text/html URLs. Returns null when the input exceeds PDF_WRITEBACK_MAX_CHARS.
 */
export function sanitizeTemplateWriteback(html: string): string | null {
  if (typeof html !== "string" || html.length > PDF_WRITEBACK_MAX_CHARS) return null;
  const parsed = new DOMParser().parseFromString(stripPdfPreviewBridge(html), "text/html");
  parsed.querySelectorAll(ACTIVE_ELEMENTS).forEach((el) => el.remove());
  parsed.querySelectorAll("*").forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "action" || name === "formaction" || name === "contenteditable" || name === "data-tp-inline-edit") {
        el.removeAttribute(attr.name);
      } else if (URL_ATTRS.includes(name) && DANGEROUS_URL.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  });
  const hasDoctype = DOCTYPE_RE.test(html);
  const root = parsed.documentElement;
  return (hasDoctype ? "<!DOCTYPE html>" : "") + root.outerHTML;
}

/** Upper bound for a reported preview height (200 A4 pages). */
export const PDF_PREVIEW_MAX_HEIGHT = 1123 * 200;
