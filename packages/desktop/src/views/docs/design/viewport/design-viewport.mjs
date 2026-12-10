#!/usr/bin/env node
/**
 * Track 5 real-viewport acceptance for the design + image editors. Builds ./index.html (real UiDesignCanvas /
 * ImageEditor inside the real EditorShell over a mocked app state) with Vite into a temp dir, serves it on a
 * random 127.0.0.1 port with a local API stub (fonts, attachment bytes, image-revision sink) and drives the
 * local Chrome headless over CDP (--use-mock-keychain --password-store=basic, throwaway profile). Requests to
 * 3pace ports 19300 / 15300 are blocked and fail the run.
 *
 * Scenarios: design (light / dark) and image editor at 1280×800, legacy sandbox, 640×720 layout, drag-move with smart
 * guide snapping + transformer resize, a pending AI proposal opening Before / After by default with an atomic
 * artboard batch accept, export safety (hostile names / text), Chinese IME composition, and a rendering performance
 * report (design-perf.json next to the screenshots).
 *
 *   pnpm --filter @3pace/desktop test:design-viewport
 *   node packages/desktop/src/views/docs/design/viewport/design-viewport.mjs
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { launchChrome as launchBoundedChrome } from "../../../../../scripts/cdp-bounded.mjs";
import { decodeVp8l } from "../../../../../../server/src/runtime/vp8l.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "../../../../..");
const FORBIDDEN_PORTS = [19300, 15300];
const W = 1280;
const H = 800;
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-design-viewport-out-"));
fs.mkdirSync(outDir, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-design-viewport-"));
const failures = [];
const report = [];
const cleanups = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(scope, name, ok, detail) {
  report.push({ scope, name, ok: Boolean(ok), detail });
  if (!ok) failures.push(`${scope} · ${name}`);
}

function chromePath() {
  return [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].filter(Boolean).find((p) => fs.existsSync(p));
}

/** Solid two-tone RGBA PNG (left half dark, right half light) for the image editor. */
function makePng(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 4 + 1) + 1 + x * 4;
      const v = x < w / 2 ? 30 : 220;
      raw[o] = v;
      raw[o + 1] = v;
      raw[o + 2] = v;
      raw[o + 3] = 255;
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const IMG = makePng(320, 200);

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

function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml" };
  /** docs: server state per doc (seeded from the page on open); patches: every autosave PATCH as received */
  const api = { hits: [], revisions: [], docs: new Map(), patches: [], decisions: [] };
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (rel.startsWith("/api/")) {
      api.hits.push(`${req.method} ${rel}`);
      const json = (o) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (req.method === "GET" && rel.startsWith("/api/attachments/att_img/")) return res.writeHead(200, { "content-type": "image/png" }).end(IMG);
      if (req.method === "GET" && rel === "/api/system/fonts") return json({ ok: true, families: ["Geist", "PingFang SC", "Avenir Next"] });
      if (req.method === "GET" && /^\/api\/docs\/[^/]+\/versions$/.test(rel)) return json({ ok: true, versions: [{ id: "v_head" }] });
      const patchMatch = req.method === "PATCH" && /^\/api\/docs\/([^/]+)$/.exec(rel);
      if (patchMatch) {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const b = JSON.parse(body || "{}");
          const cur = api.docs.get(patchMatch[1]);
          const base = typeof b.baseFingerprint === "string" ? b.baseFingerprint : null;
          const stale = !cur || base !== fingerprint(cur.content);
          api.patches.push({ docId: patchMatch[1], content: b.content, baseFingerprint: base, expected: cur ? fingerprint(cur.content) : null, status: stale ? 409 : 200 });
          if (stale) {
            return res.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, code: "DIFF_STALE", error: "stale", doc: cur ? { id: patchMatch[1], ...cur } : undefined }));
          }
          cur.content = b.content;
          cur.updatedAt += 1;
          json({ ok: true, doc: { id: patchMatch[1], ...cur } });
        });
        return;
      }
      const decideMatch = req.method === "POST" && /^\/api\/reviews\/([^/]+)\/(hunks-batch|hunks\/[^/]+|resolve)$/.exec(rel);
      if (decideMatch) {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          api.decisions.push({ reviewId: decideMatch[1], kind: decideMatch[2] === "hunks-batch" ? "batch" : decideMatch[2] === "resolve" ? "resolve" : "hunk", body: JSON.parse(body || "{}") });
          json({ ok: true, review: {} });
        });
        return;
      }
      if (req.method === "POST" && rel === "/api/docs/doc_img/image-revision") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const b = JSON.parse(body);
          const buf = Buffer.from(b.dataBase64, "base64");
          api.revisions.push({ mime: b.mime, baseVersionId: b.baseVersionId, png: buf.subarray(0, 8).equals(IMG.subarray(0, 8)), w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), bytes: buf.length });
          json({ ok: true, attachmentId: "att_img", url: "/api/attachments/att_img/photo.png", width: 200, height: 320, doc: {} });
        });
        return;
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
async function centerOf(cdp, sel) {
  return cdp.eval((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
}
async function click(cdp, sel) {
  const pt = await centerOf(cdp, sel);
  if (!pt) throw new Error(`nothing to click: ${sel}`);
  await clickAt(cdp, pt);
}
async function drag(cdp, a, b) {
  await mouse(cdp, "mouseMoved", a.x, a.y, { buttons: 0 });
  await mouse(cdp, "mousePressed", a.x, a.y);
  for (let i = 1; i <= 8; i++) await mouse(cdp, "mouseMoved", a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
  await mouse(cdp, "mouseReleased", b.x, b.y);
  await sleep(200);
}
async function waitFor(cdp, fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await cdp.eval(fn);
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(100);
  }
}
async function open(cdp, baseUrl, api, mode, theme) {
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/design/viewport/index.html?mode=${mode}&theme=${theme}` });
  const ready = await waitFor(cdp, () => Boolean(window.__fixtureReady), 15000);
  if (!ready) throw new Error(`fixture page never became ready (${mode} / ${theme})`);
  const seed = await cdp.eval(() => window.__docSeed);
  if (seed) api.docs.set(seed.id, { content: seed.content, updatedAt: seed.updatedAt });
  await cdp.eval(() => document.fonts.ready.then(() => true));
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
    for (const el of document.querySelectorAll("[data-fixture-root] *")) {
      const cs = getComputedStyle(el);
      for (const p of ["color", "backgroundColor", "borderTopColor", "fill", "stroke", "boxShadow", "outlineColor"]) out.push({ el: el.tagName.toLowerCase(), p, v: cs[p] });
    }
    return out;
  });
  return colors.filter((c) => isBlue(c.v));
}
/** Content canvas pixel at a page point (konva layers are stacked canvases; the first is content). */
async function pixel(cdp, x, y) {
  return cdp.eval(
    (px, py) => {
      const c = document.querySelector('[aria-label="设计画布"] canvas, [aria-label="图片画布"] canvas');
      if (!c) return null;
      const r = c.getBoundingClientRect();
      const s = c.width / r.width;
      return [...c.getContext("2d").getImageData(Math.round((px - r.left) * s), Math.round((py - r.top) * s), 1, 1).data];
    },
    x,
    y,
  );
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

/** 640×720: the 44px shell bar, no horizontal page overflow, tools reachable, a usable canvas */
async function narrowScenario(cdp, baseUrl, api, shots) {
  const scope = "design 640×720";
  await setViewport(cdp, 640, 720);
  await open(cdp, baseUrl, api, "design", "light");
  const ready = await waitFor(cdp, () => document.querySelectorAll('[aria-label="设计画布"] canvas').length > 0);
  check(scope, "stage mounted at 640×720", ready);
  await sleep(400);
  const m = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const tools = document.querySelector('[role="toolbar"][aria-label="设计工具"]');
    const canvas = document.querySelector('[aria-label="设计画布"]');
    const tr = tools?.getBoundingClientRect();
    const scrollable = tools ? tools.scrollWidth <= tools.clientWidth || ["auto", "scroll"].includes(getComputedStyle(tools).overflowX) : false;
    return {
      barH: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      toolsRight: tr ? Math.round(tr.right) : null,
      toolsReachable: Boolean(tools) && (tr.right <= window.innerWidth + 1 || scrollable),
      canvasW: canvas ? Math.round(canvas.getBoundingClientRect().width) : 0,
      canvasH: canvas ? Math.round(canvas.getBoundingClientRect().height) : 0,
    };
  });
  check(scope, "single 44px bar, no horizontal page overflow, tools reachable", m.barH === 44 && m.pageOverflow <= 0 && m.toolsReachable, m);
  check(scope, "canvas keeps a usable area (≥ 240 × 300)", m.canvasW >= 240 && m.canvasH >= 300, m);
  shots.push(await shot(cdp, "design-640x720"));
  await setViewport(cdp, W, H);
}

/** Card geometry on screen from the content canvas (light theme: the card is the only solid dark block). */
async function cardOnScreen(cdp) {
  return cdp.eval(() => {
    const c = document.querySelector('[aria-label="设计画布"] canvas');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    const s = c.width / r.width;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let best = { len: 0 };
    const rows = [];
    for (let y = 0; y < c.height; y++) {
      let run = 0;
      let start = 0;
      let rowBest = { len: 0, start: 0 };
      for (let x = 0; x < c.width; x++) {
        const o = (y * c.width + x) * 4;
        if (d[o] < 40 && d[o + 3] > 200) {
          if (!run) start = x;
          run++;
          if (run > rowBest.len) rowBest = { len: run, start };
        } else run = 0;
      }
      rows.push(rowBest);
      if (rowBest.len > best.len) best = { ...rowBest, y };
    }
    const top = rows.findIndex((row) => row.len >= best.len * 0.9);
    return { left: r.left + best.start / s, top: r.top + top / s, widthPx: best.len / s };
  });
}
const inspectorNum = (cdp, label) => cdp.eval((l) => Number(document.querySelector(`aside[aria-label="检查器"] input[aria-label="${l}"]`)?.value ?? NaN), label);

/** drag-move with smart-guide snapping, a free move, and a transformer resize — read back from the inspector */
async function dragScenario(cdp, baseUrl, api, shots) {
  const scope = "design drag / snap / transform";
  await open(cdp, baseUrl, api, "design", "light");
  await waitFor(cdp, () => document.querySelector('[role="tree"]')?.textContent.includes("Card"));
  await sleep(500);
  const card = await cardOnScreen(cdp);
  const zoom = card ? card.widthPx / 300 : 0;
  check(scope, "card located on the canvas", card && zoom > 0.2, { card, zoom });
  if (!card || !zoom) return;
  const center = { x: card.left + 150 * zoom, y: card.top + 100 * zoom };
  await clickAt(cdp, center);
  check(scope, "clicking the card selects it (inspector X = 40)", (await inspectorNum(cdp, "X")) === 40);
  // +3 scene px horizontally is inside the 5px snap band of the Title's left edge (x = 40): snaps back
  await drag(cdp, center, { x: center.x + 3 * zoom, y: center.y + 40 });
  const snapped = { x: await inspectorNum(cdp, "X"), y: await inspectorNum(cdp, "Y") };
  check(scope, "a near-aligned drag snaps to the sibling edge (x stays 40) while y moves", snapped.x === 40 && snapped.y > 125, snapped);
  const c2 = await cardOnScreen(cdp);
  const from = { x: c2.left + 150 * zoom, y: c2.top + 100 * zoom };
  await drag(cdp, from, { x: from.x + 60, y: from.y });
  const free = await inspectorNum(cdp, "X");
  check(scope, "a far drag moves freely (no snap)", free > 40 + 40 / zoom, { x: free, zoom });
  const w0 = await inspectorNum(cdp, "宽");
  const h0 = await inspectorNum(cdp, "高");
  const c3 = await cardOnScreen(cdp);
  const corner = { x: c3.left + w0 * zoom, y: c3.top + h0 * zoom };
  await drag(cdp, corner, { x: corner.x + 40, y: corner.y + 30 });
  const w1 = await inspectorNum(cdp, "宽");
  const h1 = await inspectorNum(cdp, "高");
  check(scope, "dragging the transformer corner resizes the node", w1 > w0 + 20 && h1 > h0 + 15, { w0, h0, w1, h1 });
  for (let i = 0; i < 40 && !api.patches.some((p) => p.docId === "doc_design" && p.status === 200 && String(p.content).includes('"name":"Card"') && !String(p.content).includes('"x":40,"y":120')); i++) await sleep(100);
  check(scope, "the transformed card is autosaved", api.patches.some((p) => p.docId === "doc_design" && p.status === 200 && !String(p.content).includes('"x":40,"y":120,"w":300')));
  shots.push(await shot(cdp, "design-drag"));
}

/** a new pending AI proposal opens Before / After by default; 「全部接受」 is ONE atomic batch with its dependencies */
async function reviewScenario(cdp, baseUrl, api, shots) {
  const scope = "design review (Before / After)";
  await open(cdp, baseUrl, api, "review", "light");
  const layer = await waitFor(cdp, () => {
    const sec = document.querySelector('section[aria-label="AI 修改审阅"]');
    return sec ? { captions: [...sec.querySelectorAll("figcaption")].map((f) => f.textContent), canvases: sec.querySelectorAll("canvas").length } : null;
  });
  check(scope, "the new proposal opens Before / After by default (two read-only stages)", layer && layer.captions.join("|") === "Before|After" && layer.canvases >= 2, layer);
  await sleep(500);
  shots.push(await shot(cdp, "design-review"));
  const reviewObj = await cdp.eval(() => window.__review);
  const ids = (reviewObj?.hunks ?? []).map((h) => h.id);
  const before = api.decisions.length;
  const accept = await cdp.eval(() => {
    const b = [...document.querySelectorAll('section[aria-label="AI 修改审阅"] button')].find((x) => x.textContent.trim() === "全部接受");
    if (!b) return false;
    b.click();
    return true;
  });
  for (let i = 0; i < 30 && api.decisions.length === before; i++) await sleep(100);
  await sleep(300);
  const mine = api.decisions.slice(before);
  const batch = mine[0];
  check(
    scope,
    "全部接受 sends ONE batch for the artboard incl. its asset dependency (no per-hunk loop)",
    accept && mine.length === 1 && batch.kind === "batch" && batch.body.decision === "accept" && [...batch.body.hunkIds].sort().join() === [...ids].sort().join(),
    { mine, ids },
  );
  await click(cdp, '[aria-label="关闭审阅"]');
  const closed = await waitFor(cdp, () => !document.querySelector('section[aria-label="AI 修改审阅"]'));
  check(scope, "closing the review sticks for this proposal", closed);
}

/** exported files never carry markup / scripts / paths from hostile names and texts; raster exports are lossless */
async function exportScenario(cdp, baseUrl, api, shots) {
  const scope = "design export safety";
  await open(cdp, baseUrl, api, "export", "light");
  await waitFor(cdp, () => document.querySelectorAll('[aria-label="设计画布"] canvas').length > 0);
  await sleep(500);
  await cdp.eval(() => {
    window.__downloads = [];
    const blobs = new Map();
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => {
      const u = orig(b);
      blobs.set(u, b);
      return u;
    };
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) window.__downloads.push({ name: this.download, blob: blobs.get(this.href) });
    };
    return true;
  });
  for (const label of ["SVG · 矢量", "PNG · 无损", "WebP · 无损"]) {
    await click(cdp, '[aria-label="导出"]');
    await cdp.eval((l) => [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === l)?.click() ?? false, label);
    await sleep(600);
  }
  const files = await cdp.eval(async () => {
    const out = [];
    for (const d of window.__downloads) {
      const bytes = new Uint8Array(await d.blob.arrayBuffer());
      const item = { name: d.name, size: bytes.length, head: [...bytes.subarray(0, 40)], chunks: null, svg: null };
      if (d.name.endsWith(".webp")) {
        const ascii = (i, n) => String.fromCharCode(...bytes.subarray(i, i + n));
        const u32 = (i) => (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0;
        const chunks = [];
        let complete = ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP" && u32(4) === bytes.length - 8;
        for (let off = 12; complete && off < bytes.length; ) {
          if (off + 8 > bytes.length) complete = false;
          else {
            const len = u32(off + 4);
            chunks.push(ascii(off, 4));
            off += 8 + len + (len & 1);
            if (off > bytes.length) complete = false;
          }
        }
        item.chunks = { complete, list: chunks };
        let bin = "";
        for (const b of bytes) bin += String.fromCharCode(b);
        item.b64 = btoa(bin);
      }
      if (d.name.endsWith(".svg")) {
        // structural inspection (a regex over the text would also match the ESCAPED hostile title)
        const text = new TextDecoder().decode(bytes);
        const dom = new DOMParser().parseFromString(text, "image/svg+xml");
        const all = [...dom.querySelectorAll("*")];
        item.svg = {
          parseError: Boolean(dom.querySelector("parsererror")),
          scripts: all.filter((e) => /^(script|foreignObject|iframe|object|embed|img)$/i.test(e.localName)).map((e) => e.localName),
          handlers: all.flatMap((e) => [...e.attributes].filter((a) => /^on/i.test(a.name)).map((a) => `${e.localName}@${a.name}`)),
          externalRefs: all.flatMap((e) => [...e.attributes].filter((a) => /href$/i.test(a.name) && !/^(#|data:image\/)/i.test(a.value.trim())).map((a) => a.value.slice(0, 40))),
          hostileTextKept: text.includes("&lt;script") || text.includes("&lt;img"),
        };
      }
      out.push(item);
    }
    return out;
  });
  const svg = files.find((f) => f.name.endsWith(".svg"));
  const pngs = files.filter((f) => f.name.endsWith(".png"));
  const png = pngs[0];
  const webp = files.find((f) => f.name.endsWith(".webp"));
  check(scope, "SVG / PNG / WebP (or its lossless PNG fallback) downloaded", Boolean(svg && png && (webp || pngs.length === 2)), files.map((f) => f.name));
  check(scope, "file names are sanitised (no path separators, no markup, no dot-segments)", files.length === 3 && files.every((f) => !/[\\/<>"]|\.\.|^\./.test(f.name)), files.map((f) => f.name));
  const sv = svg?.svg;
  check(scope, "SVG is inert: no script / foreignObject / handlers / external refs; hostile text kept only as escaped text", Boolean(sv && !sv.parseError && !sv.scripts.length && !sv.handlers.length && !sv.externalRefs.length && sv.hostileTextKept), sv);
  const pngW = png ? ((png.head[16] << 24) | (png.head[17] << 16) | (png.head[18] << 8) | png.head[19]) : 0;
  const pngOk = png && png.head.slice(0, 8).join() === "137,80,78,71,13,10,26,10" && pngW === 1600;
  check(scope, "PNG export is a real PNG of the 800-wide artboard at 2× (1600 px)", pngOk, { width: pngW });
  const ch = webp?.chunks;
  const webpLossless = ch ? ch.complete && ch.list.includes("VP8L") && !ch.list.some((t) => t === "VP8 " || t === "ALPH" || t === "ANMF") : null;
  check(scope, "「WebP · 无损」 delivers a complete lossless VP8L WebP (or falls back to lossless PNG)", webp ? webpLossless === true : pngs.length === 2, ch ?? { fallback: pngs.map((f) => f.name) });
  if (webp?.b64) {
    // the real Chrome encoder output must pass the server's FULL lossless decode (the image-revision gate)
    const buf = Buffer.from(webp.b64, "base64");
    let vp8l = null;
    for (let off = 12; off + 8 <= buf.length; ) {
      const len = buf.readUInt32LE(off + 4);
      if (buf.toString("latin1", off, off + 4) === "VP8L") vp8l = buf.subarray(off + 8, off + 8 + len);
      off += 8 + len + (len & 1);
    }
    const decoded = vp8l ? decodeVp8l(vp8l, { maxSide: 16384, maxPixels: 48_000_000 }) : { ok: false, error: "no VP8L chunk" };
    check(scope, "the exported WebP passes the server's full VP8L decode (revision gate)", decoded.ok === true, decoded);
  }
  check(scope, "hostile content never executed", (await cdp.eval(() => window.__pwned ?? null)) === null);
  shots.push(await shot(cdp, "design-export"));
}

/** Chinese IME: Cmd+Enter during an active composition never commits; after the composition the text lands */
async function imeScenario(cdp, baseUrl, api, shots) {
  const scope = "design 中文 IME";
  await open(cdp, baseUrl, api, "design", "light");
  await waitFor(cdp, () => document.querySelectorAll('[aria-label="设计画布"] canvas').length > 0);
  await sleep(400);
  const box = await cdp.eval(() => {
    const r = document.querySelector('[aria-label="设计画布"]').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  const patches0 = api.patches.length;
  await click(cdp, '[aria-label="文字"]');
  await clickAt(cdp, { x: box.x + box.w * 0.6, y: box.y + box.h * 0.35 });
  const ta = await waitFor(cdp, () => {
    const el = document.querySelector('textarea[aria-label="编辑文字"]');
    if (!el) return false;
    el.focus();
    el.select();
    return document.activeElement === el;
  });
  check(scope, "text tool opens the inline editor", ta);
  const cmdEnter = async () => {
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 4 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 4 });
    await sleep(150);
  };
  await cdp.send("Input.imeSetComposition", { text: "nihao", selectionStart: 5, selectionEnd: 5 });
  await sleep(100);
  const composing = await cdp.eval(() => document.querySelector('textarea[aria-label="编辑文字"]')?.value ?? null);
  await cmdEnter();
  const stillOpen = await cdp.eval(() => Boolean(document.querySelector('textarea[aria-label="编辑文字"]')));
  check(scope, "Cmd+Enter during composition does not commit the half-typed pinyin", composing !== null && stillOpen, { composing, stillOpen });
  await cdp.send("Input.insertText", { text: "你好设计" });
  await sleep(100);
  await cmdEnter();
  const closed = await waitFor(cdp, () => !document.querySelector('textarea[aria-label="编辑文字"]'));
  for (let i = 0; i < 40 && !api.patches.slice(patches0).some((p) => p.status === 200 && String(p.content).includes("你好设计")); i++) await sleep(100);
  const saved = api.patches.slice(patches0).find((p) => p.status === 200 && String(p.content).includes("你好设计"));
  check(scope, "after the composition, Cmd+Enter commits the Chinese text and it is autosaved (no pinyin left)", closed && saved && !String(saved.content).includes("nihao"), { closed, saved: Boolean(saved) });
  shots.push(await shot(cdp, "design-ime"));
}

/** rendering performance report: open, pan frame times, parse + serialize in the renderer */
async function perfScenario(cdp, baseUrl, api, perf) {
  const scope = "design performance (2000 nodes)";
  const t0 = Date.now();
  await open(cdp, baseUrl, api, "perf", "light");
  const ready = await waitFor(cdp, () => document.querySelectorAll('[aria-label="设计画布"] canvas').length > 0 && (document.querySelector('[role="tree"]')?.textContent ?? "").includes("Board 9"), 20000);
  perf.openMs = Date.now() - t0;
  check(scope, "2000-node design opens (stage + layer tree) within 5 s", ready && perf.openMs < 5000, { openMs: perf.openMs });
  await sleep(500);
  const box = await cdp.eval(() => {
    const r = document.querySelector('[aria-label="设计画布"]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await cdp.eval(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (t) => {
      window.__frames.push(t - last);
      last = t;
      if (window.__frames.length < 400) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  });
  for (let i = 0; i < 40; i++) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 12, deltaY: 8 });
    await sleep(16);
  }
  await sleep(200);
  const frames = await cdp.eval(() => window.__frames.slice(2));
  const sorted = [...frames].sort((a, b) => a - b);
  perf.panFrames = frames.length;
  perf.panMedianMs = Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10;
  perf.panP95Ms = Math.round(sorted[Math.floor(sorted.length * 0.95)] * 10) / 10;
  check(scope, "panning stays smooth (median frame ≤ 34 ms, p95 ≤ 100 ms)", frames.length > 10 && perf.panMedianMs <= 34 && perf.panP95Ms <= 100, perf);
  perf.parseSerializeMs = Math.round((await cdp.eval(() => window.__perfParse())) * 10) / 10;
  check(scope, "parse + serialize of the open body in the renderer < 50 ms", perf.parseSerializeMs < 50, { ms: perf.parseSerializeMs });
}

async function designScenario(cdp, baseUrl, api, theme, shots) {
  const scope = `design ${theme}`;
  await open(cdp, baseUrl, api, "design", theme);
  const seeded = api.docs.get("doc_design")?.content ?? "";
  const patchesBefore = api.patches.length;
  const ready = await waitFor(cdp, () => document.querySelectorAll('[aria-label="设计画布"] canvas').length > 0 && document.querySelector('[role="tree"]')?.textContent.includes("Card"));
  check(scope, "konva stage mounted + layer tree rendered", ready);
  await sleep(400);
  const layout = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const tools = document.querySelector('[role="toolbar"][aria-label="设计工具"]');
    const insp = document.querySelector('aside[aria-label="检查器"]');
    return { barH: bar ? Math.round(bar.getBoundingClientRect().height) : 0, toolsInBar: Boolean(bar && tools && bar.contains(tools)), inspectorW: insp ? Math.round(insp.getBoundingClientRect().width) : 0, rows: document.querySelectorAll('[role="toolbar"]').length };
  });
  check(scope, "tools portal into the single 44px shell bar; inspector 260px", layout.barH === 44 && layout.toolsInBar && layout.inspectorW === 260, layout);

  await click(cdp, '[role="tree"] [role="treeitem"] [role="treeitem"]:nth-child(2) > div'); // children reversed: Title, Card
  const selected = await cdp.eval(() => [...document.querySelectorAll('[role="treeitem"][aria-selected="true"]')].map((e) => e.textContent));
  check(scope, "clicking a layer selects it", selected.some((t) => t.includes("Card")), selected);
  const radiusInputs = await cdp.eval(() => ["左上", "右上", "右下", "左下"].map((k) => document.querySelector(`[aria-label="圆角 ${k}"]`)?.value ?? null));
  check(scope, "inspector shows 4 independent corner radii", JSON.stringify(radiusInputs) === JSON.stringify(["0", "8", "16", "24"]), radiusInputs);

  const canvasBox = await cdp.eval(() => {
    const r = document.querySelector('[aria-label="设计画布"]').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  // draw a rectangle with the rect tool
  await click(cdp, '[aria-label="矩形"]');
  const a = { x: canvasBox.x + canvasBox.w * 0.78, y: canvasBox.y + canvasBox.h * 0.7 };
  const b = { x: a.x + 80, y: a.y + 60 };
  await drag(cdp, a, b);
  const created = await waitFor(cdp, () => document.querySelectorAll('[role="tree"] [role="treeitem"]').length >= 4);
  check(scope, "rect tool creates a layer", created);
  const px = await pixel(cdp, a.x + 40, a.y + 30);
  check(scope, "new rectangle is painted on the canvas", px && px[3] > 0, px);
  // autosave = PATCH /api/docs/:id { content, baseFingerprint } against the body the edit started from
  for (let i = 0; i < 40 && !api.patches.slice(patchesBefore).some((p) => p.status === 200); i++) await sleep(100);
  const mine = api.patches.slice(patchesBefore);
  const firstOk = mine.find((p) => p.status === 200);
  const nodes = firstOk ? firstOk.content.split("\n").filter((l) => l.includes('"t":"node"')).length : 0;
  check(
    scope,
    "autosave PATCHes canonical JSONL with the new node and the baseFingerprint of the opened body",
    firstOk && nodes === 4 && firstOk.baseFingerprint === fingerprint(seeded) && mine.every((p) => p.status === 200),
    mine.map((p) => ({ status: p.status, base: p.baseFingerprint, expected: p.expected, nodes: String(p.content).split("\n").filter((l) => l.includes('"t":"node"')).length })),
  );
  check(scope, "no save goes through the old updateDocOptimistic path", (await cdp.eval(() => window.__saves.filter((s) => "content" in s.patch).length)) === 0);
  const undoOk = await cdp.eval(() => !document.querySelector('[aria-label="撤销 (⌘Z)"]')?.disabled);
  check(scope, "shell undo enabled after an edit", undoOk);
  await click(cdp, '[aria-label="撤销 (⌘Z)"]');
  const undone = await waitFor(cdp, () => document.querySelectorAll('[role="tree"] [role="treeitem"]').length === 3);
  check(scope, "shell undo removes the rectangle", undone);

  // AI ask with the Card selected
  await click(cdp, '[role="tree"] [role="treeitem"] [role="treeitem"]:nth-child(2) > div');
  await click(cdp, '[aria-haspopup="dialog"]');
  const dlg = await waitFor(cdp, () => Boolean(document.querySelector('textarea[aria-label="给 AI 的修改要求"]')));
  check(scope, "问 AI popover opens", dlg);
  if (dlg) {
    await cdp.eval(() => document.querySelector('textarea[aria-label="给 AI 的修改要求"]').focus());
    await cdp.send("Input.insertText", { text: "改成胶囊圆角" });
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 4 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 4 });
    const sent = await waitFor(cdp, () => window.__sends.length === 1 && window.__sends[0]);
    const cap = sent?.opts?.contextCapsule;
    check(scope, "AI ask sends one message with a design capsule for the selected node", sent && sent.threadId === "th_ai" && cap?.editor?.editorKind === "design" && cap.editor.anchor?.nodeIds?.includes("nd_card") && cap.editor.baseVersionId === "v_head" && sent.text.includes("改成胶囊圆角"), { threadId: sent?.threadId, text: sent?.text });
  }
  const blue = await blues(cdp);
  check(scope, "no blue in computed colours", blue.length === 0, blue.slice(0, 6));
  shots.push(await shot(cdp, `design-${theme}`));
}

async function imageScenario(cdp, baseUrl, api, shots) {
  const scope = "image light";
  await open(cdp, baseUrl, api, "image", "light");
  const loaded = await waitFor(cdp, () => [...document.querySelectorAll("span.tp-tabular")].map((s) => s.textContent).find((t) => /×/.test(t)), 10000);
  check(scope, "image loads and the artboard matches the bitmap (320 × 200)", loaded === "320 × 200", loaded);
  await sleep(500);
  const tools = await cdp.eval(() => ["裁剪", "画笔标注", "箭头", "矩形", "文字", "马赛克", "画笔选区（给 AI）", "顺时针旋转 90°", "调整尺寸"].filter((l) => !document.querySelector(`[aria-label="${l}"]`)));
  check(scope, "crop / annotate / mosaic / mask / rotate / resize tools present", tools.length === 0, tools);
  const box = await cdp.eval(() => {
    const r = document.querySelector('[aria-label="图片画布"]').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  const dark = await pixel(cdp, box.x + box.w / 2 - 30, box.y + box.h / 2);
  const light = await pixel(cdp, box.x + box.w / 2 + 30, box.y + box.h / 2);
  check(scope, "bitmap is painted (dark left half, light right half)", dark && light && dark[0] < 80 && light[0] > 180, { dark, light });
  await click(cdp, '[aria-label="顺时针旋转 90°"]');
  const rotated = await waitFor(cdp, () => [...document.querySelectorAll("span.tp-tabular")].some((s) => s.textContent === "200 × 320"));
  check(scope, "rotate 90° swaps the artboard (200 × 320)", rotated);
  // mosaic over the middle
  await click(cdp, '[aria-label="马赛克"]');
  await drag(cdp, { x: box.x + box.w / 2 - 20, y: box.y + box.h / 2 - 20 }, { x: box.x + box.w / 2 + 20, y: box.y + box.h / 2 + 20 });
  await click(cdp, '[data-action="save-image"]');
  for (let i = 0; i < 60 && api.revisions.length === 0; i++) await sleep(100);
  const rev = api.revisions[0];
  check(scope, "保存 posts a lossless PNG revision of the rotated artboard with baseVersionId", rev && rev.mime === "image/png" && rev.png && rev.w === 200 && rev.h === 320 && rev.baseVersionId === "v_head", rev);
  const blue = await blues(cdp);
  check(scope, "no blue in computed colours", blue.length === 0, blue.slice(0, 6));
  shots.push(await shot(cdp, "image-light"));
}

async function legacyScenario(cdp, baseUrl, api, shots) {
  const scope = "legacy";
  await open(cdp, baseUrl, api, "legacy", "light");
  const st = await waitFor(cdp, () => {
    const f = document.querySelector("iframe");
    return f ? { sandbox: f.getAttribute("sandbox"), pwned: window.__pwned ?? null, copy: Boolean([...document.querySelectorAll("button")].find((b) => b.textContent.includes("新建矢量副本"))) } : null;
  });
  await sleep(300);
  const pwned = await cdp.eval(() => window.__pwned ?? null);
  check(scope, "legacy HTML is shown in a script-less sandbox (its script cannot reach the app)", st && st.sandbox === "" && pwned === null && st.copy, { ...st, pwned });
  shots.push(await shot(cdp, "legacy"));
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 2, mobile: false });
  const shots = [];
  for (const theme of ["light", "dark"]) await designScenario(cdp, baseUrl, api, theme, shots);
  await imageScenario(cdp, baseUrl, api, shots);
  await legacyScenario(cdp, baseUrl, api, shots);
  await narrowScenario(cdp, baseUrl, api, shots);
  await dragScenario(cdp, baseUrl, api, shots);
  await reviewScenario(cdp, baseUrl, api, shots);
  await exportScenario(cdp, baseUrl, api, shots);
  await imeScenario(cdp, baseUrl, api, shots);
  const perf = {};
  await perfScenario(cdp, baseUrl, api, perf);
  check("all", "no leave-page dialog left open by a navigation", dialogs.length === 0, dialogs);
  check("all", "no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 5));
  check("all", "no request reached 3pace ports 19300 / 15300", forbiddenHits.length === 0, forbiddenHits);
  for (const r of report) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.scope}] ${r.name}${r.ok ? "" : `  ${JSON.stringify(r.detail)}`}`);
  console.log(`\nfixture API: ${[...new Set(api.hits)].join(", ")}`);
  console.log(`screenshots:\n  ${shots.join("\n  ")}`);
  const perfReport = { viewport: `${W}×${H}`, ...perf };
  fs.writeFileSync(path.join(outDir, "design-perf.json"), JSON.stringify(perfReport, null, 2));
  console.log(`performance: ${JSON.stringify(perfReport)} → ${path.join(outDir, "design-perf.json")}`);
  console.log(`\n${report.length - failures.length}/${report.length} checks passed`);
  return failures.length === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`design viewport check aborted: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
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
