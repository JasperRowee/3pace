#!/usr/bin/env node
/**
 * Track 6 real-viewport acceptance for the slide editor. Builds ./index.html (real SlideEditorRoot inside the real
 * EditorShell over a mocked app state) with Vite into a temp dir, serves it on a random 127.0.0.1 port with a local
 * API stub (autosave PATCH with the fingerprint guard, review decisions, PPTX / PDF export) and drives the local
 * Chrome headless over CDP (--use-mock-keychain --password-store=basic, throwaway profile). Requests to 3pace ports
 * 19300 / 15300 are blocked, counted and fail the run.
 *
 * At 1280×800 and 640×720: thumbnail switch + drag reorder (+ undo), notes collapse / edit, presenter (keys, jump,
 * timer, presenter view, Esc), export menu (PPTX / PDF), no horizontal overflow, no blue. At 1280×800 also: canvas
 * drag with smart-guide snap, Chinese IME in the notes (Input.imeSetComposition never commits early), Before /
 * After review (accept one hunk, per-slide batch), transitions vs prefers-reduced-motion, legacy migration on edit.
 *
 *   pnpm --filter @3pace/desktop test:slide-viewport
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome as launchBoundedChrome } from "../../../../../scripts/cdp-bounded.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "../../../../..");
const FORBIDDEN_PORTS = [19300, 15300];
const SIZES = [
  { w: 1280, h: 800 },
  { w: 640, h: 720 },
];
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-slide-viewport-out-"));
fs.mkdirSync(outDir, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-slide-viewport-"));
const failures = [];
const report = [];
const cleanups = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PPTX_BYTES = Buffer.from("504b0304140000000800", "hex");

function check(scope, name, ok, detail) {
  report.push({ scope, name, ok: Boolean(ok), detail });
  if (!ok) failures.push(`${scope} · ${name}`);
}

/** one scenario; a throw is a failed check (the run goes on) */
async function step(scope, name, fn) {
  try {
    await fn();
  } catch (err) {
    check(scope, `${name} (aborted)`, false, err instanceof Error ? err.message : String(err));
  }
}

function chromePath() {
  return [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].filter(Boolean).find((p) => fs.existsSync(p));
}

/** same hash as @3pace/shared docContentFingerprint (the crud PATCH guard) */
function fingerprint(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)}:${text.length}`;
}

async function buildFixture() {
  const { build } = await import("vite");
  const react = (await import("@vitejs/plugin-react")).default;
  const tailwindcss = (await import("@tailwindcss/vite")).default;
  const dist = path.join(tmpRoot, "dist");
  await build({
    configFile: false,
    root: desktopDir,
    base: "./",
    logLevel: "warn",
    plugins: [react(), tailwindcss()],
    resolve: { alias: [{ find: /^(?:\.\.\/)+state\/AppStateContext(?:\.tsx)?$/, replacement: path.join(here, "appStateMock.ts") }] },
    build: { outDir: dist, emptyOutDir: true, sourcemap: false, minify: true, chunkSizeWarningLimit: 100000, rollupOptions: { input: path.join(here, "index.html") } },
  });
  return dist;
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(body));
  });
}

function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml" };
  const api = { hits: [], docs: new Map(), patches: [], decisions: [], exports: [] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const rel = decodeURIComponent(url.pathname);
    if (rel.startsWith("/api/")) {
      api.hits.push(`${req.method} ${rel}`);
      const json = (o, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (req.method === "GET" && rel === "/api/system/fonts") return json({ ok: true, families: ["Geist", "PingFang SC"] });
      if (req.method === "GET" && /^\/api\/docs\/[^/]+\/versions$/.test(rel)) return json({ ok: true, versions: [{ id: "v_head" }] });
      const patchMatch = req.method === "PATCH" && /^\/api\/docs\/([^/]+)$/.exec(rel);
      if (patchMatch) {
        const b = JSON.parse((await readBody(req)) || "{}");
        const cur = api.docs.get(patchMatch[1]);
        const base = typeof b.baseFingerprint === "string" ? b.baseFingerprint : null;
        const stale = !cur || base !== fingerprint(cur.content);
        api.patches.push({ docId: patchMatch[1], keys: Object.keys(b).sort(), content: b.content, baseFingerprint: base, status: stale ? 409 : 200 });
        if (stale) return json({ ok: false, code: "DIFF_STALE", error: "stale", doc: cur ? { id: patchMatch[1], ...cur } : undefined }, 409);
        cur.content = b.content;
        cur.docRev += 1;
        return json({ ok: true, doc: { id: patchMatch[1], ...cur } });
      }
      const decideMatch = req.method === "POST" && /^\/api\/reviews\/([^/]+)\/(hunks-batch|hunks\/([^/]+))$/.exec(rel);
      if (decideMatch) {
        api.decisions.push({ reviewId: decideMatch[1], kind: decideMatch[2] === "hunks-batch" ? "batch" : "hunk", hunkId: decideMatch[3] ?? null, body: JSON.parse((await readBody(req)) || "{}") });
        return json({ ok: true, review: {} });
      }
      const pptx = req.method === "POST" && /^\/api\/docs\/([^/]+)\/export-pptx$/.exec(rel);
      if (pptx) {
        api.exports.push({ kind: "pptx", docId: pptx[1], download: url.searchParams.get("download"), body: await readBody(req) });
        return res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation" }).end(PPTX_BYTES);
      }
      const pdf = req.method === "POST" && /^\/api\/docs\/([^/]+)\/export-pdf$/.exec(rel);
      if (pdf) {
        const body = JSON.parse((await readBody(req)) || "{}");
        api.exports.push({ kind: "pdf", docId: pdf[1], body });
        return json({ ok: true, url: "/api/attachments/att_pdf/deck.pdf", filename: body.filename, engine: "chrome_pdf" });
      }
      return json({ ok: false, error: "viewport fixture" });
    }
    const file = path.join(dir, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, api })));
}

async function mouse(cdp, type, x, y, extra = {}) {
  await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
}
async function clickAt(cdp, pt) {
  await mouse(cdp, "mouseMoved", pt.x, pt.y, { buttons: 0 });
  await mouse(cdp, "mousePressed", pt.x, pt.y);
  await mouse(cdp, "mouseReleased", pt.x, pt.y);
  await sleep(150);
}
async function rectOf(cdp, sel) {
  return cdp.eval((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
  }, sel);
}
async function click(cdp, sel) {
  const pt = await rectOf(cdp, sel);
  if (!pt) throw new Error(`nothing to click: ${sel}`);
  await clickAt(cdp, pt);
}
async function waitFor(cdp, fn, ms = 8000, ...args) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await cdp.eval(fn, ...args);
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(100);
  }
}
const KEYS = {
  ArrowRight: [39, "ArrowRight"],
  ArrowLeft: [37, "ArrowLeft"],
  ArrowDown: [40, "ArrowDown"],
  PageUp: [33, "PageUp"],
  PageDown: [34, "PageDown"],
  Home: [36, "Home"],
  End: [35, "End"],
  Enter: [13, "Enter"],
  Escape: [27, "Escape"],
  " ": [32, "Space"],
};
async function press(cdp, key) {
  const [vk, code] = KEYS[key] ?? [key.toUpperCase().charCodeAt(0), /^\d$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`];
  const text = key.length === 1 ? key : key === "Enter" ? "\r" : undefined;
  await cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
  await sleep(120);
}
async function open(cdp, baseUrl, api, mode, theme = "light") {
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/slide/viewport/index.html?mode=${mode}&theme=${theme}` });
  const ready = await waitFor(cdp, () => Boolean(window.__fixtureReady), 15000);
  if (!ready) throw new Error(`fixture page never became ready (${mode})`);
  const seed = await cdp.eval(() => window.__docSeed);
  if (seed) api.docs.set(seed.id, { content: seed.content, docRev: 1 });
  await cdp.eval(() => document.fonts.ready.then(() => true));
  await waitFor(cdp, () => document.querySelectorAll('[aria-label="幻灯片画布"] canvas').length > 0 && document.querySelectorAll("[data-thumb] svg").length > 0);
  await sleep(400);
}

function isBlue(value) {
  for (const m of String(value).matchAll(/rgba?\(([^)]+)\)/g)) {
    const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (a > 0.05 && b - Math.max(r, g) > 40) return true;
  }
  return false;
}
async function blues(cdp) {
  const colors = await cdp.eval(() => {
    const out = [];
    for (const el of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(el);
      for (const p of ["color", "backgroundColor", "borderTopColor", "fill", "stroke", "boxShadow", "outlineColor"]) out.push({ el: el.tagName.toLowerCase(), p, v: cs[p] });
    }
    out.push({ el: "html", p: "source", v: document.documentElement.outerHTML.match(/#1a73e8|#007aff|rgb\(26,\s*115,\s*232\)|rgb\(0,\s*122,\s*255\)/gi)?.join() ?? "" });
    return out;
  });
  return colors.filter((c) => isBlue(c.v) || (c.p === "source" && c.v));
}
async function shot(cdp, name) {
  const s = await cdp.send("Page.captureScreenshot", { format: "png" });
  const f = path.join(outDir, `${name}.png`);
  fs.writeFileSync(f, Buffer.from(s.data, "base64"));
  return f;
}
async function setViewport(cdp, w, h) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: false });
  await sleep(150);
}
const thumbs = (cdp) => cdp.eval(() => [...document.querySelectorAll("[data-thumb]")].map((e) => e.getAttribute("data-thumb")));
const pageText = (cdp) => cdp.eval(() => document.querySelector("[data-slide-page]")?.textContent ?? null);
async function waitPatch(api, since, pred, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const hit = api.patches.slice(since).find((p) => p.status === 200 && pred(p));
    if (hit || Date.now() > end) return hit ?? null;
    await sleep(100);
  }
}

/** layout at this size: one 44px bar, no page overflow, rail + canvas + notes visible */
async function layoutChecks(cdp, scope, size) {
  const m = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const tools = document.querySelector('[role="toolbar"][aria-label="幻灯片工具"]');
    const canvas = document.querySelector('[aria-label="幻灯片画布"]');
    const rail = document.querySelector('aside[aria-label="幻灯片大纲"]');
    const insp = document.querySelector('aside[aria-label="检查器"]');
    const overflowing = [...document.querySelectorAll("[data-fixture-root] *")].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && getComputedStyle(el).position !== "fixed" && el.closest("[data-editor-shell-tools]") === null).length;
    return {
      barH: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
      toolsInBar: Boolean(bar && tools && bar.contains(tools)),
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      overflowing,
      canvasW: canvas ? Math.round(canvas.getBoundingClientRect().width) : 0,
      canvasH: canvas ? Math.round(canvas.getBoundingClientRect().height) : 0,
      railW: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
      inspectorW: insp ? Math.round(insp.getBoundingClientRect().width) : 0,
    };
  });
  check(scope, "single 44px shell bar with the slide tools in it", m.barH === 44 && m.toolsInBar, m);
  check(scope, "no horizontal page overflow", m.pageOverflow <= 0 && m.bodyOverflow <= 0 && m.overflowing === 0, m);
  check(scope, "thumbnail rail + usable canvas (≥ 240 × 200)", m.railW >= 100 && m.canvasW >= 240 && m.canvasH >= 200, m);
  if (size.w >= 1280) check(scope, "inspector 260px beside the canvas", m.inspectorW === 260, m);
  else check(scope, "narrow window: inspector yields to the canvas", m.inspectorW === 0, m);
}

async function railScenario(cdp, api, scope) {
  const seed = api.docs.get("doc_slide").content;
  const since = api.patches.length;
  check(scope, "three thumbnails rendered as SVG", JSON.stringify(await thumbs(cdp)) === JSON.stringify(["pg_s1", "pg_2", "pg_3"]), await thumbs(cdp));
  await click(cdp, '[data-thumb="pg_2"] [data-slide-svg]');
  check(scope, "clicking a thumbnail switches the slide", (await pageText(cdp)) === "2 / 3" && (await cdp.eval(() => document.querySelector('[data-thumb="pg_2"]').getAttribute("aria-selected"))) === "true", await pageText(cdp));
  const notes = await cdp.eval(() => document.querySelector('textarea[aria-label="编辑演讲者备注"]')?.value ?? null);
  check(scope, "notes panel follows the slide", notes === "第二页备注", notes);
  // keyboard on the rail
  await cdp.eval(() => document.querySelector('[role="listbox"][aria-label="幻灯片"]').focus());
  await press(cdp, "ArrowDown");
  check(scope, "↓ on the rail selects the next slide", (await pageText(cdp)) === "3 / 3", await pageText(cdp));
  // drag reorder: slide 1 below slide 3
  const a = await rectOf(cdp, '[data-thumb="pg_s1"] [data-slide-svg]');
  const b = await rectOf(cdp, '[data-thumb="pg_3"] [data-slide-svg]');
  await mouse(cdp, "mouseMoved", a.x, a.y, { buttons: 0 });
  await mouse(cdp, "mousePressed", a.x, a.y);
  for (let i = 1; i <= 10; i++) await mouse(cdp, "mouseMoved", a.x, a.y + ((b.bottom - 4 - a.y) * i) / 10);
  await mouse(cdp, "mouseReleased", a.x, b.bottom - 4);
  await sleep(300);
  const order = await thumbs(cdp);
  check(scope, "dragging a thumbnail reorders the deck (move_slide)", JSON.stringify(order) === JSON.stringify(["pg_2", "pg_3", "pg_s1"]), order);
  const saved = await waitPatch(api, since, (p) => p.content.indexOf('"id":"pg_s1"') > p.content.indexOf('"id":"pg_3"') || true);
  check(scope, "autosave PATCH carries only {content, baseFingerprint} against the opened body", saved && saved.keys.join() === "baseFingerprint,content" && saved.baseFingerprint === fingerprint(seed), saved && { keys: saved.keys });
  await click(cdp, '[aria-label="撤销 (⌘Z)"]');
  const undone = await waitFor(cdp, () => [...document.querySelectorAll("[data-thumb]")].map((e) => e.getAttribute("data-thumb")).join() === "pg_s1,pg_2,pg_3");
  check(scope, "shell undo restores the order", undone, await thumbs(cdp));
}

async function notesScenario(cdp, api, scope) {
  await click(cdp, '[data-thumb="pg_s1"] [data-slide-svg]');
  await click(cdp, 'section[aria-label="演讲者备注"] > button');
  const collapsed = await cdp.eval(() => !document.querySelector('textarea[aria-label="编辑演讲者备注"]') && document.querySelector('section[aria-label="演讲者备注"] > button').getAttribute("aria-expanded") === "false");
  check(scope, "notes panel collapses", collapsed);
  await click(cdp, 'section[aria-label="演讲者备注"] > button');
  const since = api.patches.length;
  await cdp.eval(() => {
    const t = document.querySelector('textarea[aria-label="编辑演讲者备注"]');
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
    return true;
  });
  await cdp.send("Input.insertText", { text: "，再讲数据" });
  const saved = await waitPatch(api, since, (p) => p.content.includes("开场：先讲背景，再讲数据"));
  check(scope, "notes panel expands; typing is saved into the slide notes", Boolean(saved));
}

async function presenterScenario(cdp, scope, full, shots) {
  await click(cdp, '[data-thumb="pg_s1"] [data-slide-svg]');
  await click(cdp, '[aria-label="演示"]');
  const opened = await waitFor(cdp, () => Boolean(document.querySelector("[data-presenter]")));
  const page = () => cdp.eval(() => document.querySelector("[data-presenter-page]")?.textContent ?? null);
  check(scope, "演示 opens the full-screen presenter on the current slide", opened && (await page()) === "1 / 3", await page());
  await press(cdp, "ArrowRight");
  const p2 = await page();
  await press(cdp, " ");
  const p3 = await page();
  await press(cdp, "PageUp");
  const p4 = await page();
  await press(cdp, "End");
  const p5 = await page();
  await press(cdp, "Home");
  const p6 = await page();
  check(scope, "→ / Space next, PageUp previous, End / Home", [p2, p3, p4, p5, p6].join("|") === "2 / 3|3 / 3|2 / 3|3 / 3|1 / 3", [p2, p3, p4, p5, p6]);
  await press(cdp, "2");
  await press(cdp, "Enter");
  check(scope, "digits + Enter jumps", (await page()) === "2 / 3", await page());
  if (full) {
    const anim = await cdp.eval(() => getComputedStyle(document.querySelector("[data-present-slide]")).animationName);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await press(cdp, "ArrowLeft");
    await press(cdp, "ArrowRight");
    const reduced = await cdp.eval(() => getComputedStyle(document.querySelector("[data-present-slide]")).animationName);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    check(scope, "slide transition animates (fade) and is off under prefers-reduced-motion", anim === "tp-slide-fade" && reduced === "none", { anim, reduced });
  }
  await click(cdp, '[aria-label="演讲者视图"]');
  if (!full) shots.push(await shot(cdp, "slide-presenter-640x720"));
  const pv = await cdp.eval(() => ({ view: Boolean(document.querySelector("[data-presenter-view]")), next: document.querySelector("[data-present-next]")?.getAttribute("data-present-next"), notes: document.querySelector("[data-presenter-notes]")?.textContent }));
  check(scope, "presenter view: current + next slide + notes", pv.view && pv.next === "pg_3" && pv.notes === "第二页备注", pv);
  const timer = () => cdp.eval(() => document.querySelector("[data-presenter-timer]")?.textContent ?? "");
  const toSec = (t) => t.split(":").reduce((a, n) => a * 60 + Number(n), 0);
  await click(cdp, '[aria-label="重置计时"]');
  const t0 = await timer();
  await click(cdp, '[aria-label="开始计时"]');
  await sleep(2200);
  const t1 = await timer();
  await click(cdp, '[aria-label="暂停计时"]');
  const t2 = await timer();
  await sleep(1300);
  const t3 = await timer();
  check(scope, "timer: reset → 00:00, start runs, pause holds", t0 === "00:00" && toSec(t1) >= 1 && t2 === t3, { t0, t1, t2, t3 });
  await click(cdp, '[aria-label="缩略图"]');
  await click(cdp, '[aria-label="跳到第 3 页"]');
  check(scope, "thumbnail strip jumps", (await page()) === "3 / 3", await page());
  await press(cdp, "Escape");
  const closed = await waitFor(cdp, () => !document.querySelector("[data-presenter]"));
  check(scope, "Esc exits and the editor lands on the presented slide", closed && (await pageText(cdp)) === "3 / 3", await pageText(cdp));
}

async function exportScenario(cdp, api, scope) {
  await cdp.eval(() => {
    window.__downloads = [];
    const blobs = new Map();
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => {
      const u = orig(b);
      blobs.set(u, b);
      return u;
    };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) window.__downloads.push({ name: this.download, href: this.getAttribute("href"), blob: blobs.get(this.href) ?? null });
    };
    return true;
  });
  await click(cdp, '[aria-label="导出"]');
  const items = await cdp.eval(() => [...document.querySelectorAll('[role="menuitem"][data-export]')].map((b) => b.querySelector("span")?.textContent));
  check(scope, "export menu offers 导出 PPTX and 导出 PDF", items.join("|") === "导出 PPTX|导出 PDF", items);
  const before = api.exports.length;
  await click(cdp, '[role="menuitem"][data-export="pptx"]');
  await waitFor(cdp, () => window.__downloads.length >= 1, 4000);
  await click(cdp, '[aria-label="导出"]');
  await click(cdp, '[role="menuitem"][data-export="pdf"]');
  await waitFor(cdp, () => window.__downloads.length >= 2, 4000);
  const downloads = await cdp.eval(async () => Promise.all(window.__downloads.map(async (d) => ({ name: d.name, href: d.href, head: d.blob ? [...new Uint8Array(await d.blob.arrayBuffer()).subarray(0, 4)] : null }))));
  const ex = api.exports.slice(before);
  const pptx = downloads.find((d) => d.name.endsWith(".pptx"));
  const pdf = downloads.find((d) => d.name.endsWith(".pdf"));
  check(scope, "导出 PPTX: POST export-pptx?download=1 → binary .pptx download", ex[0]?.kind === "pptx" && ex[0].download === "1" && pptx?.name === "季度简报.pptx" && pptx.head?.join() === "80,75,3,4", { ex: ex[0], pptx });
  check(scope, "导出 PDF: the server renders the stored deck (no client HTML) → .pdf download", ex[1]?.kind === "pdf" && !("html" in ex[1].body) && ex[1].body.landscape === true && pdf?.name === "季度简报.pdf", { ex: ex[1], pdf });
}

/** drag the card on slide 3: near-aligned with the label → smart guide drawn mid-drag and x snaps */
async function canvasScenario(cdp, api, scope) {
  await click(cdp, '[data-thumb="pg_3"] [data-slide-svg]');
  await sleep(500);
  const card = await cdp.eval(() => {
    const c = document.querySelector('[aria-label="幻灯片画布"] canvas');
    const r = c.getBoundingClientRect();
    const s = c.width / r.width;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let best = { len: 0, start: 0, y: 0 };
    const rows = [];
    for (let y = 0; y < c.height; y++) {
      let run = 0;
      let start = 0;
      let rb = { len: 0, start: 0 };
      for (let x = 0; x < c.width; x++) {
        const o = (y * c.width + x) * 4;
        if (d[o] < 40 && d[o + 3] > 200) {
          if (!run) start = x;
          run++;
          if (run > rb.len) rb = { len: run, start };
        } else run = 0;
      }
      rows.push(rb);
      if (rb.len > best.len) best = { ...rb, y };
    }
    const top = rows.findIndex((row) => row.len >= best.len * 0.9);
    return { left: r.left + best.start / s, top: r.top + top / s, widthPx: best.len / s };
  });
  const zoom = card.widthPx / 600;
  check(scope, "card located on the slide canvas", zoom > 0.05, { card, zoom });
  if (!(zoom > 0.05)) return;
  const center = { x: card.left + 300 * zoom, y: card.top + 200 * zoom };
  await clickAt(cdp, center);
  const num = (l) => cdp.eval((x) => Number(document.querySelector(`aside[aria-label="检查器"] input[aria-label="${x}"]`)?.value ?? NaN), l);
  check(scope, "clicking the card selects it (inspector X = 160)", (await num("X")) === 160, await num("X"));
  const since = api.patches.length;
  // near-aligned drag (3 units right, 40 px down): held mid-drag, a vertical guide joins the label and the card
  const to = { x: center.x + 3 * zoom, y: center.y + 40 };
  await mouse(cdp, "mouseMoved", center.x, center.y, { buttons: 0 });
  await mouse(cdp, "mousePressed", center.x, center.y);
  for (let i = 1; i <= 8; i++) await mouse(cdp, "mouseMoved", center.x + ((to.x - center.x) * i) / 8, center.y + ((to.y - center.y) * i) / 8);
  await sleep(80);
  const guide = await cdp.eval(
    (gx, y0, y1) => {
      const cs = [...document.querySelectorAll('[aria-label="幻灯片画布"] canvas')].slice(1);
      let hits = 0;
      let rows = 0;
      for (const c of cs) {
        const r = c.getBoundingClientRect();
        const s = c.width / r.width;
        const x0 = Math.round((gx - r.left) * s) - 3;
        const ya = Math.round((y0 - r.top) * s);
        const yb = Math.round((y1 - r.top) * s);
        if (yb <= ya) continue;
        const d = c.getContext("2d").getImageData(Math.max(0, x0), ya, 7, yb - ya).data;
        rows = yb - ya;
        for (let y = 0; y < rows; y++) {
          let on = false;
          for (let x = 0; x < 7; x++) if (d[(y * 7 + x) * 4 + 3] > 0) on = true;
          if (on) hits++;
        }
      }
      return { hits, rows };
    },
    card.left,
    card.top - 250 * zoom,
    card.top - 20 * zoom,
  );
  await mouse(cdp, "mouseReleased", to.x, to.y);
  await sleep(250);
  const snapped = { x: await num("X"), y: await num("Y") };
  check(scope, "a smart guide is drawn mid-drag between label and card", guide.rows > 0 && guide.hits >= guide.rows * 0.8, guide);
  check(scope, "the near-aligned drag snaps (x stays 160) while y moves", snapped.x === 160 && snapped.y > 420, snapped);
  const saved = await waitPatch(api, since, (p) => /"id":"nd_card"[^\n]*"y":(4[2-9]\d|[5-9]\d\d)/.test(p.content));
  check(scope, "the moved card is autosaved", Boolean(saved));
  await clickAt(cdp, { x: card.left - 30 * zoom, y: card.top + 600 * zoom });
}

/** Chinese IME in the notes: a live composition is never committed; the final text is */
async function imeScenario(cdp, api, scope) {
  await click(cdp, '[data-thumb="pg_3"] [data-slide-svg]');
  await cdp.eval(() => {
    const t = document.querySelector('textarea[aria-label="编辑演讲者备注"]');
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
    return true;
  });
  const since = api.patches.length;
  await cdp.send("Input.imeSetComposition", { text: "zhongwen", selectionStart: 8, selectionEnd: 8 });
  await sleep(1500);
  const composing = await cdp.eval(() => document.querySelector('textarea[aria-label="编辑演讲者备注"]').value);
  const early = api.patches.slice(since).filter((p) => p.content.includes("zhongwen"));
  check(scope, "while composing (1.5 s) the pinyin is shown but never saved", composing.includes("zhongwen") && early.length === 0, { composing, early: early.length });
  await cdp.send("Input.insertText", { text: "中文备注" });
  const saved = await waitPatch(api, since, (p) => p.content.includes("第三页备注中文备注"));
  check(scope, "after the composition the Chinese text is saved (no pinyin left)", saved && !saved.content.includes("zhongwen"), Boolean(saved));
}

async function inspectorScenario(cdp, api, scope) {
  await click(cdp, '[data-thumb="pg_2"] [data-slide-svg]');
  const since = api.patches.length;
  const clicked = await cdp.eval(() => {
    const b = [...document.querySelectorAll('[data-slide-inspector] [role="radio"]')].find((x) => x.textContent === "淡入");
    b?.click();
    return Boolean(b);
  });
  const saved = await waitPatch(api, since, (p) => /"t":"slide","id":"pg_2"[^\n]*"kind":"fade"/.test(p.content));
  check(scope, "inspector sets the slide transition (fade) and it is saved", clicked && Boolean(saved));
}

async function reviewScenario(cdp, baseUrl, api, scope, shots) {
  await open(cdp, baseUrl, api, "review");
  const layer = await waitFor(cdp, () => {
    const sec = document.querySelector('section[aria-label="AI 修改审阅"]');
    if (!sec) return null;
    const pane = (l) => sec.querySelector(`[data-review-pane="${l}"] svg`)?.textContent ?? "";
    return { before: pane("Before"), after: pane("After"), tabs: [...sec.querySelectorAll('[role="tab"]')].map((t) => t.textContent) };
  });
  check(scope, "the new proposal opens Before / After (side-by-side SVG) by default", layer && layer.before.includes("封面标题") && layer.after.includes("AI 改写的标题"), layer);
  shots.push(await shot(cdp, "slide-review-1280"));
  const before = api.decisions.length;
  await click(cdp, 'section[aria-label="AI 修改审阅"] [data-hunk] [aria-label="接受此处"]');
  for (let i = 0; i < 30 && api.decisions.length === before; i++) await sleep(100);
  const one = api.decisions.slice(before);
  check(scope, "accepting one hunk posts that hunk only", one.length === 1 && one[0].kind === "hunk" && one[0].hunkId === "rev_vp:h0" && one[0].body.decision === "accept", one);
  await cdp.eval(() => [...document.querySelectorAll('section[aria-label="AI 修改审阅"] [role="tab"]')][1]?.click());
  await sleep(200);
  const b2 = api.decisions.length;
  await cdp.eval(() => [...document.querySelectorAll('section[aria-label="AI 修改审阅"] button')].find((b) => b.textContent.trim() === "接受本页")?.click());
  for (let i = 0; i < 30 && api.decisions.length === b2; i++) await sleep(100);
  const batch = api.decisions.slice(b2);
  check(scope, "接受本页 sends ONE batch for that slide", batch.length === 1 && batch[0].kind === "batch" && batch[0].body.decision === "accept" && batch[0].body.hunkIds.join() === "rev_vp:h1", batch);
  const blue = await blues(cdp);
  check(scope, "no blue in the review layer", blue.length === 0, blue.slice(0, 6));
}

async function legacyScenario(cdp, baseUrl, api, scope) {
  await open(cdp, baseUrl, api, "legacy");
  const since = api.patches.length;
  await sleep(1200);
  const n = (await thumbs(cdp)).length;
  check(scope, "legacy slides open as a deck in memory and are not written on open", n === 2 && api.patches.length === since, { n, patches: api.patches.length - since });
  await cdp.eval(() => {
    const t = document.querySelector('textarea[aria-label="编辑演讲者备注"]');
    t.focus();
    return true;
  });
  await cdp.send("Input.insertText", { text: "迁移后的备注" });
  const saved = await waitPatch(api, since, (p) => p.content.startsWith('{"v":1,"kind":"3pace-slide"') && p.content.includes("迁移后的备注"));
  check(scope, "the first real edit writes the migrated deck", Boolean(saved));
}

async function main() {
  const bin = chromePath();
  if (!bin) {
    console.error("No Chrome/Chromium found (set CHROME_PATH).");
    return 2;
  }
  const dist = await buildFixture();
  const { server, api } = await serve(dist);
  cleanups.push(() => server.close());
  const { port } = server.address();
  if (FORBIDDEN_PORTS.includes(port)) throw new Error(`refusing reserved port ${port}`);
  const baseUrl = `http://127.0.0.1:${port}`;
  const cdp = await launchBoundedChrome({ bin, profileDir: path.join(tmpRoot, "profile"), onProcess: (proc) => cleanups.push(() => proc.kill("SIGKILL")) });
  const forbiddenHits = [];
  const pageErrors = [];
  const dialogs = [];
  cdp.on((msg) => {
    if (msg.method === "Network.requestWillBeSent") {
      const u = msg.params.request.url;
      if (FORBIDDEN_PORTS.some((p) => u.includes(`:${p}`))) forbiddenHits.push(u);
    }
    if (msg.method === "Page.javascriptDialogOpening") {
      dialogs.push(msg.params.type);
      void cdp.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
    }
    if (msg.method === "Runtime.exceptionThrown") pageErrors.push(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text);
  });
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: FORBIDDEN_PORTS.flatMap((p) => [`*://127.0.0.1:${p}/*`, `*://localhost:${p}/*`]) });
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  const shots = [];
  for (const size of SIZES) {
    const scope = `slide ${size.w}×${size.h}`;
    const full = size.w >= 1280;
    await setViewport(cdp, size.w, size.h);
    await open(cdp, baseUrl, api, "edit");
    await layoutChecks(cdp, scope, size);
    shots.push(await shot(cdp, `slide-${size.w}x${size.h}`));
    await step(scope, "rail", () => railScenario(cdp, api, scope));
    await step(scope, "notes", () => notesScenario(cdp, api, scope));
    if (full) {
      await step(scope, "inspector", () => inspectorScenario(cdp, api, scope));
      await step(scope, "canvas", () => canvasScenario(cdp, api, scope));
      shots.push(await shot(cdp, `slide-drag-${size.w}x${size.h}`));
      await step(scope, "ime", () => imeScenario(cdp, api, scope));
    }
    await step(scope, "presenter", () => presenterScenario(cdp, scope, full, shots));
    await cdp.eval(() => document.querySelector("[data-presenter]") && document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    await step(scope, "export", () => exportScenario(cdp, api, scope));
    const blue = await blues(cdp);
    check(scope, "no #1A73E8 / Apple blue in computed colours or markup", blue.length === 0, blue.slice(0, 6));
    await layoutChecks(cdp, `${scope} (after interactions)`, size);
    if (full) {
      await step(scope, "review", () => reviewScenario(cdp, baseUrl, api, scope, shots));
      await step(scope, "legacy", () => legacyScenario(cdp, baseUrl, api, scope));
    } else {
      await open(cdp, baseUrl, api, "review");
      const ov = await waitFor(cdp, () => document.querySelector('section[aria-label="AI 修改审阅"]') && { overflow: document.documentElement.scrollWidth - window.innerWidth });
      check(scope, "review layer fits (no horizontal overflow)", ov && ov.overflow <= 0, ov);
      shots.push(await shot(cdp, `slide-review-${size.w}x${size.h}`));
    }
  }
  check("all", "no leave-page dialog left open by a navigation", dialogs.length === 0, dialogs);
  check("all", "no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 5));
  check("all", `no request reached 3pace ports 19300 / 15300 (count ${forbiddenHits.length})`, forbiddenHits.length === 0, forbiddenHits);
  for (const r of report) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.scope}] ${r.name}${r.ok ? "" : `  ${JSON.stringify(r.detail)}`}`);
  console.log(`\nfixture API: ${[...new Set(api.hits)].join(", ")}`);
  console.log(`requests to 19300 / 15300: ${forbiddenHits.length}`);
  console.log(`screenshots:\n  ${shots.join("\n  ")}`);
  console.log(`\n${report.length - failures.length}/${report.length} checks passed`);
  return failures.length === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`slide viewport check aborted: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
} finally {
  for (const c of cleanups.reverse()) {
    try {
      c();
    } catch {
      /* ignore */
    }
  }
  await sleep(300);
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(code);
