#!/usr/bin/env node
/**
 * Track 7 real-browser checks. Builds ./index.html (real EditorShell + PdfFileViewer / PdfTemplateEditor) with Vite
 * into a temp dir, serves it on a random 127.0.0.1 port and drives the locally installed Chrome (headless,
 * throwaway profile, mock keychain) over CDP. Never touches 19300 / 15300: any request to them is a failure.
 *
 *   node packages/desktop/src/views/docs/pdf/viewport/pdf-viewport.mjs
 *
 * reader @ 640×720 (light + dark):
 *   1. 44px bar, no page-level horizontal overflow, the PDF tool slot scrolls horizontally (overflow-x:auto);
 *   2. the search box is reachable, fully visible and hit-testable; real typing + Enter finds text on page 6;
 *   3. real Tab presses reach the rightmost PDF tool, which ends fully inside the slot and hit-testable;
 *   4. the floating page pill jumps to page 5 (real typing + Enter) and page 5 is at the top of the scroller;
 *   5. no saturated blue (Google #1A73E8 / Apple blues / hue 195–255°) in the bar or the page pill.
 * template @ 1280×900:
 *   6. the sandboxed preview is paginated (measured plan) into N > 1 sheets, and stays so (no zero-height
 *      measurement from a render-throttled frame);
 *   7. "导出当前页 PDF" posts HTML with exactly N explicit pages, every page carrying header / footer "n / N";
 *   8. Chrome prints that HTML (preferCSSPageSize) to a PDF with exactly N pages — preview == export.
 * Screenshots go to $VIEWPORT_OUT (default: a temp dir). Exit code 0 = all passed.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatHarnessError, launchHeadlessChrome, runCleanupsAndRemove } from "../../../../../scripts/cdp-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "../../../../..");
const srcDir = path.join(desktopDir, "src");
const FORBIDDEN_PORTS = ["19300", "15300"];
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-viewport-out-"));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-viewport-"));
const failures = [];
const report = [];
const cleanups = [];
const forbiddenHits = [];
let captured = null;

function check(scope, name, ok, detail) {
  report.push({ scope, name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
  if (!ok) failures.push(`${scope} · ${name}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`);
}

function chromePath() {
  return (
    [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"]
      .filter(Boolean)
      .find((p) => fs.existsSync(p)) ?? null
  );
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
    resolve: {
      alias: [
        { find: /^(?:\.\.\/)+state\/AppStateContext(?:\.tsx)?$/, replacement: path.join(here, "appStateMock.ts") },
        { find: /^(?:\.\.\/)+lib\/docVaultApi(?:\.ts)?$/, replacement: path.join(here, "vaultMock.ts") },
      ],
    },
    build: {
      outDir: dist,
      emptyOutDir: true,
      sourcemap: false,
      minify: false,
      chunkSizeWarningLimit: 100000,
      rollupOptions: { input: path.join(here, "index.html") },
    },
  });
  return dist;
}

function serve(dir, extra) {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".pdf": "application/pdf" };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (await extra(req, res, url)) return;
    const rel = decodeURIComponent(url.pathname);
    const file = path.join(dir, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { "content-type": "application/json" }).end('{"ok":false}');
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function launchChrome(bin) {
  const chrome = await launchHeadlessChrome({ bin, profileDir: path.join(tmpRoot, "profile") });
  cleanups.push(() => chrome.close()); // awaited: Chrome (and its helpers) must be gone before the profile is removed
  const cdp = chrome.cdp;
  await cdp.send("Network.enable");
  cdp.on((m) => {
    if (m.method !== "Network.requestWillBeSent") return;
    try {
      const u = new URL(m.params.request.url);
      if (FORBIDDEN_PORTS.includes(u.port)) forbiddenHits.push(m.params.request.url);
    } catch {}
  });
  return cdp;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cdp, fn, timeoutMs = 15000, ...args) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    // a page-side exception / navigation race is transient (poll again); a terminal CDP failure (Chrome exited,
    // socket closed) is rethrown AS IS, so the diagnosis keeps the method that was in flight, the exit code and
    // the stderr tail — instead of being blamed on whatever command the script sends next
    const v = await cdp.eval(fn, ...args).catch((err) => {
      if (cdp.closed || cdp.closing) throw err;
      return null;
    });
    if (v) return v;
    await sleep(100);
  }
  return null;
}

async function key(cdp, k, code = k, vk = 0, modifiers = 0) {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(k === "Enter" ? { text: "\r" } : {}) });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
}
async function click(cdp, x, y) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}
async function screenshot(cdp, name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, "base64"));
}

/** A real multi-page PDF (Chrome's own printer): page n carries "PAGE-n" for search / jump checks. */
async function makeFixturePdf(cdp, baseUrl) {
  await cdp.send("Page.navigate", { url: `${baseUrl}/__gen.html` });
  await waitFor(cdp, () => document.readyState === "complete" && document.querySelectorAll("section").length === 8);
  const { data } = await cdp.send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
  return Buffer.from(data, "base64");
}
const GEN_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:0}body{margin:0;font:28px/1.6 -apple-system,"PingFang SC",sans-serif}
section{height:297mm;box-sizing:border-box;padding:30mm;break-after:page}section:last-child{break-after:auto}</style></head><body>
${Array.from({ length: 8 }, (_, i) => `<section><h1>第 ${i + 1} 页</h1><p>PAGE-${i + 1} 年度审计报告正文段落。</p></section>`).join("")}</body></html>`;

const pdfPageCount = (buf) => (buf.toString("latin1").match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;

function isSaturatedBlue(color) {
  const m = /rgba?\(([^)]+)\)/.exec(color || "");
  if (!m) return false;
  const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  if (a === 0) return false;
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const d = max - min;
  if (d < 0.25 || max === 0) return false;
  let h;
  if (max === r / 255) h = ((g - b) / 255 / d) % 6;
  else if (max === g / 255) h = (b - r) / 255 / d + 2;
  else h = (r - g) / 255 / d + 4;
  h = (h * 60 + 360) % 360;
  return h >= 195 && h <= 255 && d / max > 0.45;
}

async function readerScenario(cdp, baseUrl, theme) {
  const scope = `reader·640·${theme}`;
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 640, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/pdf/viewport/index.html?view=reader&theme=${theme}` });
  const pages = await waitFor(cdp, () => {
    const n = document.querySelectorAll("[data-pdf-page]").length;
    const painted = [...document.querySelectorAll("[data-pdf-page] canvas")].some((c) => c.width > 0);
    return n >= 8 && painted ? n : null;
  }, 30000);
  check(scope, "multi-page PDF rendered by pdf.js (8 pages, canvas painted)", pages === 8, pages);
  if (!pages) return;
  await cdp.eval(() => document.fonts.ready.then(() => true));

  const layout = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const slot = document.querySelector("[data-editor-shell-slot]");
    return {
      barHeight: bar?.getBoundingClientRect().height,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      overflowX: slot ? getComputedStyle(slot).overflowX : null,
      slotWidth: slot?.getBoundingClientRect().width,
      barRight: bar?.getBoundingClientRect().right,
    };
  });
  check(scope, "bar is 44px", Math.abs((layout.barHeight ?? 0) - 44) < 0.5, layout);
  check(scope, "no page-level horizontal overflow at 640px", layout.docOverflow <= 0 && layout.bodyOverflow <= 0, layout);
  check(scope, "PDF tool slot scrolls horizontally", layout.overflowX === "auto", layout);
  check(scope, "PDF tool slot keeps usable width", (layout.slotWidth ?? 0) >= 120, layout);

  // 2. search box: focus via ⌘F-free path (click after scrolling it into the slot), type, Enter
  const search = await cdp.eval(() => {
    const input = document.querySelector("[data-pdf-search-input]");
    const slot = document.querySelector("[data-editor-shell-slot]");
    if (!input || !slot) return null;
    const r0 = input.getBoundingClientRect();
    const s0 = slot.getBoundingClientRect();
    if (r0.left < s0.left || r0.right > s0.right) slot.scrollLeft += r0.left < s0.left ? r0.left - s0.left - 8 : r0.right - s0.right + 8;
    const r = input.getBoundingClientRect();
    const s = slot.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, inside: r.left >= s.left - 1 && r.right <= s.right + 1, hit: Boolean(hit && (hit === input || input.closest("label")?.contains(hit))) };
  });
  check(scope, "search box fully visible and hit-testable", search && search.inside && search.hit && search.width >= 80, search);
  if (search) {
    await click(cdp, search.x, search.y);
    await cdp.send("Input.insertText", { text: "PAGE-6" });
    await key(cdp, "Enter", "Enter", 13);
    const found = await waitFor(cdp, () => {
      const count = document.querySelector("[data-pdf-search-count]")?.textContent ?? "";
      const scroller = document.querySelector("[data-pdf-scroller]");
      const p6 = document.querySelector('[data-pdf-page="6"]');
      if (!/1/.test(count) || !scroller || !p6) return null;
      const s = scroller.getBoundingClientRect();
      const r = p6.getBoundingClientRect();
      return r.bottom > s.top && r.top < s.bottom ? { count, visible: true } : null;
    }, 10000);
    check(scope, "real typing + Enter finds PAGE-6 and scrolls page 6 into view", Boolean(found), found);
    await key(cdp, "Escape", "Escape", 27);
  }

  // 3. Tab to the rightmost tool
  const right = await cdp.eval(() => {
    const slot = document.querySelector("[data-editor-shell-slot]");
    slot.scrollLeft = 0;
    const buttons = [...slot.querySelectorAll("button, input")].filter((b) => !b.disabled && b.offsetParent && b.tabIndex >= 0);
    let best = null;
    let bestRight = -Infinity;
    for (const b of buttons) {
      const r = b.getBoundingClientRect().right + slot.scrollLeft;
      if (r > bestRight) {
        bestRight = r;
        best = b;
      }
    }
    for (const b of document.querySelectorAll("[data-viewport-rightmost],[data-viewport-first]")) b.removeAttribute(b.hasAttribute("data-viewport-first") ? "data-viewport-first" : "data-viewport-rightmost");
    best.setAttribute("data-viewport-rightmost", "1");
    buttons[0].setAttribute("data-viewport-first", "1");
    return { label: best.getAttribute("aria-label") || best.title || best.textContent.trim(), clipped: best.getBoundingClientRect().right > slot.getBoundingClientRect().right + 1 };
  });
  await cdp.eval(() => document.querySelector("[data-viewport-first]").focus());
  let reached = false;
  for (let i = 0; i < 80 && !reached; i++) {
    await key(cdp, "Tab", "Tab", 9);
    reached = await cdp.eval(() => document.activeElement?.hasAttribute("data-viewport-rightmost") ?? false);
  }
  const kb = await cdp.eval(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const slot = document.querySelector("[data-editor-shell-slot]");
    const el = document.querySelector("[data-viewport-rightmost]");
    const s = slot.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { inside: r.left >= s.left - 1 && r.right <= s.right + 1, hit: Boolean(hit && el.contains(hit)), scrollLeft: slot.scrollLeft };
  });
  check(scope, "Tab reaches the rightmost PDF tool", reached, right);
  check(scope, "focused rightmost PDF tool fully visible and hit-testable", kb.inside && kb.hit, { ...kb, ...right });

  // 4. page pill jump
  const pill = await cdp.eval(() => {
    const i = document.querySelector("[data-pdf-page-input]");
    const r = i.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, hit: hit === i, inView: r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth };
  });
  check(scope, "page pill visible and hit-testable at 640px", pill.hit && pill.inView, pill);
  await click(cdp, pill.x, pill.y);
  await cdp.send("Input.insertText", { text: "5" });
  await key(cdp, "Enter", "Enter", 13);
  const jumped = await waitFor(cdp, () => {
    const s = document.querySelector("[data-pdf-scroller]").getBoundingClientRect();
    const r = document.querySelector('[data-pdf-page="5"]').getBoundingClientRect();
    const ind = document.querySelector("[data-pdf-page-indicator]")?.textContent ?? "";
    return Math.abs(r.top - s.top) < 40 && /^5 \//.test(ind.trim()) ? { top: r.top - s.top, ind } : null;
  }, 8000);
  check(scope, "page pill jump: page 5 lands at the top of the scroller", Boolean(jumped), jumped);

  // 5. colors
  const blues = await cdp.eval(() => {
    const els = [...document.querySelectorAll("[data-editor-shell-bar], [data-editor-shell-bar] *"), document.querySelector("[data-pdf-page-input]")?.parentElement, ...(document.querySelector("[data-pdf-page-input]")?.parentElement?.querySelectorAll("*") ?? [])].filter(Boolean);
    const out = [];
    for (const el of els) {
      const cs = getComputedStyle(el);
      const tag = `${el.tagName.toLowerCase()}${el.getAttribute("aria-label") ? `[${el.getAttribute("aria-label")}]` : ""}${el === document.activeElement ? ":focus" : ""}`;
      for (const prop of ["color", "backgroundColor", "borderTopColor"]) out.push({ tag, prop, value: cs[prop] });
      // the outline colour only paints when an outline is actually drawn
      if (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) out.push({ tag, prop: "outline", value: cs.outlineColor });
    }
    return out;
  });
  const bad = blues.filter((c) => isSaturatedBlue(c.value));
  check(scope, "no saturated blue in the PDF toolbar / page pill", bad.length === 0, bad);
  await screenshot(cdp, `reader-640-${theme}`);
}

async function templateScenario(cdp, baseUrl) {
  const scope = "template·1280";
  captured = null;
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/pdf/viewport/index.html?view=template` });
  const preview = await waitFor(cdp, () => {
    const p = document.querySelector('[data-tp-a4-preview][data-tp-a4-paginated="1"]');
    return p ? { pages: Number(p.getAttribute("data-tp-a4-pages")), sheets: document.querySelectorAll("[data-tp-a4-sheet]").length } : null;
  }, 20000);
  await sleep(2500);
  const settled = await cdp.eval(() => {
    const p = document.querySelector("[data-tp-a4-preview]");
    const f = p?.querySelector("iframe");
    return { pages: Number(p?.getAttribute("data-tp-a4-pages")), sheets: document.querySelectorAll("[data-tp-a4-sheet]").length, paginated: p?.getAttribute("data-tp-a4-paginated"), measuring: document.querySelectorAll("iframe[data-tp-measure-frame]").length, srcPages: (f?.getAttribute("srcdoc")?.match(/data-tp-page="\d+"/g) ?? []).length };
  });
  check(scope, "preview paginated by the measured plan into several A4 sheets", preview && preview.pages > 1 && preview.sheets === preview.pages, preview);
  check(scope, "pagination is stable (same plan 2.5s later, rendered into the frame)", settled.pages === preview.pages && settled.srcPages === preview.pages && settled.measuring === 0, settled);
  if (!preview) return;
  await screenshot(cdp, "template-preview");
  const btn = await cdp.eval(() => {
    const b = [...document.querySelectorAll("button")].find((x) => x.getAttribute("aria-label") === "导出当前页 PDF" || x.textContent.trim() === "导出当前页 PDF");
    if (!b) return null;
    b.scrollIntoView({ block: "center", inline: "center" });
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  check(scope, "export button present", Boolean(btn));
  if (!btn) return;
  await click(cdp, btn.x, btn.y);
  for (let i = 0; i < 100 && !captured; i++) await sleep(100);
  check(scope, "export posted HTML to the server route", Boolean(captured));
  if (!captured) return;
  const exportPages = (captured.match(/data-tp-page="\d+"/g) ?? []).length;
  check(scope, "export HTML has the same explicit pages as the preview", exportPages === preview.pages, { exportPages, preview: preview.pages });
  const footers = [...captured.matchAll(/data-tp-page-footer[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
  check(scope, "every exported page carries header + footer n / N", footers.length === exportPages && footers.every((f, i) => f.includes(`${i + 1} / ${exportPages}`)) && (captured.match(/ACME 采购合同/g) ?? []).length >= exportPages, footers);
  await cdp.send("Page.navigate", { url: `${baseUrl}/__captured.html` });
  await waitFor(cdp, () => document.readyState === "complete");
  const { data } = await cdp.send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
  const pdf = Buffer.from(data, "base64");
  fs.writeFileSync(path.join(outDir, "template-export.pdf"), pdf);
  const printed = pdfPageCount(pdf);
  check(scope, "Chrome prints exactly the previewed number of pages", printed === preview.pages, { printed, preview: preview.pages });
}

async function main() {
  const bin = chromePath();
  if (!bin) {
    console.log("SKIP: no local Chrome / Chromium found (set CHROME_PATH)");
    return;
  }
  // PDF_VIEWPORT_DIST: reuse an already built fixture (diagnostic tests); otherwise build it now
  const dist = process.env.PDF_VIEWPORT_DIST || (await buildFixture());
  let fixturePdf = null;
  const server = await serve(dist, async (req, res, url) => {
    if (url.pathname === "/__gen.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(GEN_HTML);
      return true;
    }
    if (url.pathname === "/fixture.pdf" && fixturePdf) {
      res.writeHead(200, { "content-type": "application/pdf", "content-length": fixturePdf.length }).end(fixturePdf);
      return true;
    }
    if (url.pathname === "/__captured.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(captured ?? "");
      return true;
    }
    if (req.method === "POST" && /^\/api\/docs\/[^/]+\/export-pdf$/.test(url.pathname)) {
      let body = "";
      for await (const c of req) body += c;
      captured = JSON.parse(body).html;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, url: "/__captured.html", engine: "chrome_pdf", filename: "x.pdf" }));
      return true;
    }
    return false;
  });
  cleanups.push(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const cdp = await launchChrome(bin);
  await cdp.send("Page.enable");
  fixturePdf = await makeFixturePdf(cdp, baseUrl);
  check("fixture", "8-page PDF generated", pdfPageCount(fixturePdf) === 8, pdfPageCount(fixturePdf));
  for (const theme of ["light", "dark"]) await readerScenario(cdp, baseUrl, theme);
  await templateScenario(cdp, baseUrl);
  check("network", "no request to 19300 / 15300", forbiddenHits.length === 0, forbiddenHits);
}

try {
  await main();
} catch (err) {
  failures.push(`crash: ${formatHarnessError(err)}`);
} finally {
  // a cleanup problem is only a warning: it never replaces the CDP diagnostic nor changes the exit code
  const { warnings } = await runCleanupsAndRemove(cleanups, tmpRoot);
  for (const w of warnings) console.warn(`[viewport cleanup] ${w}`);
}
for (const r of report) console.log(`${r.ok ? "✓" : "✗"} [${r.scope}] ${r.name}${r.ok || r.detail === undefined ? "" : ` → ${JSON.stringify(r.detail)}`}`);
console.log(`\n${report.filter((r) => r.ok).length}/${report.length} passed · screenshots: ${outDir}`);
if (failures.length) {
  console.error(`\nFAILED:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
