/**
 * Secure pdf_template preview sandbox.
 *
 * The preview iframe runs with `sandbox="allow-scripts"` only (NO allow-same-origin): its origin is opaque
 * ("null"), so template HTML cannot touch the host DOM, storage, cookies or the local API. The host never
 * reads `iframe.contentDocument`; instead a nonce-locked bootstrap inside the frame reports metrics, block
 * measurements and inline FIELD edits over postMessage, and the host validates source + origin + nonce + shape.
 *
 * Inline editing never ships HTML back: only `[data-tp-field]` spans are editable (plain text) and the frame posts
 * `{t:"field", key, value}` — a known `{{field}}` key and ≤ 10,000 chars of plain text, which the host stores as a
 * template variable. The template source itself is never rewritten from the frame.
 */

export const PREVIEW_SANDBOX = "allow-scripts";
export const BRIDGE_NS = "tp-pdf-sandbox";
/** Max plain-text length of one inline field value. */
export const BRIDGE_MAX_FIELD_VALUE = 10_000;
const FIELD_KEY_RE = /^[\p{L}\p{N}_.-]{1,64}$/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const MAX_BLOCKS = 5000;
const MAX_ROWS = 20000;
const MAX_HEIGHT = 1123 * 500;
const MAX_PAGES = 500;

export function createBridgeNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Remove everything that can execute or reach out: <script>, inline on* handlers, javascript: urls,
 * embedding / navigation elements (<iframe>, <object>, <embed>, <base>, <link>, meta refresh / CSP).
 */
export function stripActiveContent(html: string): string {
  if (!html) return "";
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<(iframe|object|embed|frame|frameset|applet|portal)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(iframe|object|embed|frame|frameset|applet|portal|base|link)\b[^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:refresh|content-security-policy)["']?[^>]*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src|action|formaction|xlink:href)\s*=\s*(["']?)\s*javascript:[^"'>\s]*\2/gi, '$1="#"')
    .replace(/javascript:/gi, "");
}

function previewCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

const EDIT_STYLE = `[data-tp-field]{cursor:text;outline:1px dashed rgba(13,13,13,.35);outline-offset:1px}
[data-tp-field]:focus{outline:1.5px solid rgba(13,13,13,.65)}`;

/** Runs inside the opaque-origin frame. Must not contain `</script>`. */
function bootstrapSource(nonce: string, editable: boolean, landscape: boolean): string {
  const cfg = JSON.stringify({ ns: BRIDGE_NS, nonce, editable, pageH: landscape ? 794 : 1123 });
  return `(function(){var C=${cfg};
function post(m){m.ns=C.ns;m.nonce=C.nonce;parent.postMessage(m,"*");}
function metrics(){var d=document.documentElement,b=document.body;var h=Math.max(C.pageH,d?d.scrollHeight:0,b?b.scrollHeight:0);return{height:h,pages:Math.max(1,Math.ceil((h-4)/C.pageH))};}
var last=0;function report(t){var m=metrics();if(t!=="ready"&&m.height===last)return;last=m.height;post({t:t,height:m.height,pages:m.pages});}
var timer=0,cur=null;function pushField(){clearTimeout(timer);timer=0;if(!cur)return;var k=cur.getAttribute("data-tp-field");var v=String(cur.innerText||"").slice(0,10000);post({t:"field",key:k,value:v});report("metrics");}
function init(){if(C.editable){var fs=document.querySelectorAll("[data-tp-field]");for(var i=0;i<fs.length;i++){try{fs[i].contentEditable="plaintext-only";}catch(e){fs[i].contentEditable="true";}if(fs[i].contentEditable!=="plaintext-only")fs[i].contentEditable="true";}
document.addEventListener("input",function(e){var el=e.target&&e.target.closest?e.target.closest("[data-tp-field]"):null;if(!el)return;if(cur&&cur!==el&&timer)pushField();cur=el;clearTimeout(timer);timer=setTimeout(pushField,300);},true);
document.addEventListener("focusout",function(){if(timer)pushField();},true);}
report("ready");if(typeof ResizeObserver!=="undefined"&&document.body){new ResizeObserver(function(){report("metrics");}).observe(document.body);}
window.addEventListener("load",function(){report("metrics");});}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();})();`;
}

/** Full srcdoc for the sandboxed preview: stripped template + CSP (first in <head>) + nonce bootstrap. */
export function buildSandboxSrcDoc(html: string, opts: { nonce: string; editable: boolean; landscape: boolean }): string {
  const safeNonce = opts.nonce.replace(/[^A-Za-z0-9_-]/g, "");
  let doc = wrapDocument(html);
  const csp = `<meta id="tp-sandbox-csp" http-equiv="Content-Security-Policy" content="${previewCsp(safeNonce)}">`;
  const editStyle = opts.editable ? `<style id="tp-sandbox-edit-style">${EDIT_STYLE}</style>` : "";
  doc = doc.replace(/<head([^>]*)>/i, `<head$1>${csp}${editStyle}`);
  const bootTag = `<script nonce="${safeNonce}">${bootstrapSource(safeNonce, opts.editable, opts.landscape)}</script>`;
  if (/<\/body>/i.test(doc)) return doc.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${bootTag}</body>`);
  return `${doc}${bootTag}`;
}

function wrapDocument(html: string): string {
  let doc = stripActiveContent(html);
  if (!/<html[\s>]/i.test(doc)) doc = `<!DOCTYPE html><html><head></head><body>${doc}</body></html>`;
  if (!/<head[\s>]/i.test(doc)) doc = doc.replace(/<html([^>]*)>/i, "<html$1><head></head>");
  if (!/^\s*<!DOCTYPE/i.test(doc)) doc = `<!DOCTYPE html>\n${doc}`;
  return doc;
}

/**
 * Runs inside the measuring frame. Reports top-level block heights (+ table head / row heights); containers taller
 * than a page that stack their children vertically (block / flow-root / non-wrapping flex column, no direct text)
 * are descended into, so wrapper templates fragment instead of clipping. Must not contain `</script>`.
 */
function measureSource(nonce: string, limit: number): string {
  const cfg = JSON.stringify({ ns: BRIDGE_NS, nonce, limit });
  return `(function(){var C=${cfg};var SKIP={SCRIPT:1,STYLE:1,META:1,LINK:1,TITLE:1,TEMPLATE:1,BASE:1,NOSCRIPT:1};
function kids(el,tag){var o=[];for(var i=0;i<el.children.length;i++)if(el.children[i].tagName===tag)o.push(el.children[i]);return o;}
function noText(el){for(var n=el.firstChild;n;n=n.nextSibling)if(n.nodeType===3&&n.textContent.trim())return false;return true;}
function num(v){return parseFloat(v)||0;}
function vpad(cs){return num(cs.paddingTop)+num(cs.paddingBottom)+num(cs.borderTopWidth)+num(cs.borderBottomWidth);}
function stacks(cs){return cs.display==="block"||cs.display==="flow-root"||(cs.display==="flex"&&cs.flexDirection==="column"&&cs.flexWrap==="nowrap");}
function collect(parent,path,over,out,depth){for(var i=0;i<parent.children.length;i++){var el=parent.children[i];if(SKIP[el.tagName])continue;var cs=getComputedStyle(el);
var flow=cs.display!=="none"&&cs.position!=="absolute"&&cs.position!=="fixed";var p=path.concat(i);
if(flow&&depth<31&&el.tagName!=="TABLE"&&el.children.length&&noText(el)&&stacks(cs)&&el.getBoundingClientRect().height>C.limit){collect(el,p,over+vpad(cs),out,depth+1);continue;}
out.push({el:el,path:p,over:over,flow:flow});}}
var tries=0;function measure(){var b=document.body;if(!b)return;var items=[];collect(b,[],0,items,0);
var base=b.getBoundingClientRect().top,end=b.getBoundingClientRect().bottom,flows=[];for(var i=0;i<items.length;i++)if(items[i].flow)flows.push(i);
var out=[];for(var j=0;j<items.length;j++){var it=items[j],m={h:0,path:it.path};if(it.over)m.over=it.over;
if(it.flow){var k=flows.indexOf(j);var top=k===0?base:it.el.getBoundingClientRect().top;var next=k+1<flows.length?items[flows[k+1]].el.getBoundingClientRect().top:end;m.h=Math.max(0,next-top);}
if(it.el.tagName==="TABLE"){var hd=kids(it.el,"THEAD")[0];m.headH=hd?hd.getBoundingClientRect().height:0;var rows=[];var tb=kids(it.el,"TBODY");for(var t=0;t<tb.length;t++){var tr=kids(tb[t],"TR");for(var q=0;q<tr.length;q++)rows.push(tr[q].getBoundingClientRect().height);}m.rows=rows;}
out.push(m);}
var zero=out.length>0;for(var z=0;z<out.length;z++)if(out[z].h>0){zero=false;break;}
if(zero&&tries++<20){setTimeout(measure,50);return;}
parent.postMessage({ns:C.ns,nonce:C.nonce,t:"measure",blocks:out},"*");}
function go(){var f=document.fonts&&document.fonts.ready;if(f&&f.then)f.then(measure,measure);else measure();}
if(document.readyState==="complete")go();else window.addEventListener("load",go);})();`;
}

/**
 * Hidden measuring document: the normalised template body laid out at the page's content width (same CSP and
 * stripping as the preview). Its bootstrap reports `{t:"measure", blocks}` once fonts and images are loaded.
 */
export function buildMeasureSrcDoc(html: string, opts: { nonce: string; contentWidth: number; contentHeight?: number; extraCss?: string }): string {
  const safeNonce = opts.nonce.replace(/[^A-Za-z0-9_-]/g, "");
  const width = Math.max(1, Math.round(opts.contentWidth * 1000) / 1000);
  const css = `<style id="tp-measure-style">html,body{margin:0!important;padding:0!important}body{width:${width}px;display:flow-root}${(opts.extraCss ?? "").replace(/<\/?style/gi, "")}</style>`;
  const csp = `<meta id="tp-sandbox-csp" http-equiv="Content-Security-Policy" content="${previewCsp(safeNonce)}">`;
  let doc = wrapDocument(html).replace(/<head([^>]*)>/i, `<head$1>${csp}`);
  doc = /<\/head>/i.test(doc) ? doc.replace(/<\/head>/i, `${css}</head>`) : doc;
  const bootTag = `<script nonce="${safeNonce}">${measureSource(safeNonce, Math.max(1, Math.round((opts.contentHeight ?? 1123) * 1000) / 1000))}</script>`;
  if (/<\/body>/i.test(doc)) return doc.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${bootTag}</body>`);
  return `${doc}${bootTag}`;
}

export interface BridgeBlock {
  h: number;
  headH?: number;
  rows?: number[];
  path?: number[];
  over?: number;
}

export type BridgeMessage =
  | { t: "ready"; height: number; pages: number }
  | { t: "metrics"; height: number; pages: number }
  | { t: "field"; key: string; value: string }
  | { t: "measure"; blocks: BridgeBlock[] };

const isCount = (n: unknown, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;

function readBlocks(raw: unknown): BridgeBlock[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_BLOCKS) return null;
  const out: BridgeBlock[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const r = item as Record<string, unknown>;
    if (!isCount(r.h, MAX_HEIGHT)) return null;
    const b: BridgeBlock = { h: r.h };
    if (r.headH !== undefined) {
      if (!isCount(r.headH, MAX_HEIGHT)) return null;
      b.headH = r.headH;
    }
    if (r.rows !== undefined) {
      if (!Array.isArray(r.rows) || r.rows.length > MAX_ROWS || !r.rows.every((x) => isCount(x, MAX_HEIGHT))) return null;
      b.rows = r.rows as number[];
    }
    if (r.path !== undefined) {
      const path = r.path;
      if (!Array.isArray(path) || path.length < 1 || path.length > 32 || !path.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_BLOCKS * 4)) return null;
      b.path = path as number[];
    }
    if (r.over !== undefined) {
      if (!isCount(r.over, MAX_HEIGHT)) return null;
      b.over = r.over;
    }
    out.push(b);
  }
  return out;
}

/** Validates a MessageEvent-like object coming from a preview / measuring frame; null = drop it. */
export function validateBridgeMessage(
  ev: { source: unknown; origin: string; data: unknown },
  expected: { expectedSource: unknown; nonce: string; fields?: readonly string[] },
): BridgeMessage | null {
  if (!ev || ev.source == null || ev.source !== expected.expectedSource) return null;
  // A srcdoc frame without allow-same-origin always has the opaque origin "null".
  if (ev.origin !== "null") return null;
  const d = ev.data as Record<string, unknown> | null;
  if (!d || typeof d !== "object" || d.ns !== BRIDGE_NS || d.nonce !== expected.nonce) return null;
  switch (d.t) {
    case "ready":
    case "metrics":
      if (!isCount(d.height, MAX_HEIGHT) || !isCount(d.pages, MAX_PAGES)) return null;
      return { t: d.t, height: d.height, pages: d.pages };
    case "field": {
      if (typeof d.key !== "string" || !FIELD_KEY_RE.test(d.key) || !expected.fields?.includes(d.key)) return null;
      if (typeof d.value !== "string" || d.value.length > BRIDGE_MAX_FIELD_VALUE) return null;
      return { t: "field", key: d.key, value: d.value.replace(CONTROL_RE, "") };
    }
    case "measure": {
      const blocks = readBlocks(d.blocks);
      return blocks ? { t: "measure", blocks } : null;
    }
    default:
      return null;
  }
}

/** CSP for HTML handed to Electron printToPDF / the server renderer: no scripts, no network, no file://. */
export const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

/** Printable export HTML: active content stripped + strict CSP pinned first in <head>. */
export function hardenForPrint(html: string): string {
  let doc = stripActiveContent(html || "").replace(/file:\/\//gi, "");
  if (!/<html[\s>]/i.test(doc)) doc = `<!DOCTYPE html><html><head></head><body>${doc}</body></html>`;
  if (!/<head[\s>]/i.test(doc)) doc = doc.replace(/<html([^>]*)>/i, "<html$1><head></head>");
  if (!/^\s*<!DOCTYPE/i.test(doc)) doc = `<!DOCTYPE html>\n${doc}`;
  return doc.replace(/<head([^>]*)>/i, `<head$1><meta http-equiv="Content-Security-Policy" content="${PRINT_CSP}">`);
}
