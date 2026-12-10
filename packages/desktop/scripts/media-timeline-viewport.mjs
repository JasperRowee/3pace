#!/usr/bin/env node
/**
 * Real-viewport check for the media cut workspace (Track 8): builds scripts/viewport/media.html (real EditorShell +
 * real MediaEditorRoot on a 10-minute project) with Vite into a temp dir, serves it on a random 127.0.0.1 port and
 * drives the locally installed Chrome (headless, throwaway profile, --use-mock-keychain --password-store=basic via
 * the shared cdp-harness) over CDP. Never touches 19300 / 15300: requests to those ports are blocked inside Chrome
 * and counted as a failure.
 *
 *   pnpm --filter @3pace/desktop test:media-viewport      # 1280×800 and 1024×700, light + dark
 *   MEDIA_VIEWPORTS=1440x900 node packages/desktop/scripts/media-timeline-viewport.mjs
 *
 * Checks per viewport × theme:
 *   1. shell bar is 44px; the media tools are inside it; the page itself never scrolls horizontally;
 *   2. zoom in with REAL ⌘= key presses on the timeline up to ≥ 1 px/ms (the long project is ≥ 600 000 px wide);
 *   3. scroll to 8:20 and to the end (real mouse wheel + scrollLeft): ruler labels, subtitle cues and the clip are
 *      present INSIDE the visible scroller rect there (no tick cap stopping at 80 s), the mounted DOM stays bounded
 *      (virtual rendering), the cut region at 8:20 is drawn, the ruler runs past 10:00 and the last cue is reachable;
 *   4. a real click on the ruler at 8:20 moves the playhead there (frame-snapped timecode);
 *   5. a 12-hour project (?project=12h): real ⌘= ×20 stops at the effective max zoom (canvas ≤ 16M px, laid out in
 *      full, + disabled); the tail is scrollable, labelled 11:59:5x/12:00:0x, shows the last cue and clip, and a real
 *      ruler click at 11:59:57 seeks to 11:59:5x; ⌘− steps down at once.
 * Screenshots go to $VIEWPORT_OUT (default: a temp dir, printed at the end). Exit code 0 = all passed.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stopProcessAndRemoveDir } from "./viewport-cleanup.mjs";
import { formatHarnessError, launchHeadlessChrome, runCleanupsAndRemove } from "./cdp-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "..");
const FORBIDDEN_PORTS = [19300, 15300];
const VIEWPORTS = (process.env.MEDIA_VIEWPORTS || "1280x800,1024x700").split(",").map((v) => v.split("x").map(Number));
const TEN_MIN = 600_000;
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-viewport-out-"));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-viewport-"));
const failures = [];
const report = [];
const cleanups = [];

function check(scope, name, ok, detail) {
  report.push({ scope, name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
  if (!ok) failures.push(`${scope} · ${name}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`);
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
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
      alias: [{ find: /^(?:\.\.\/)+state\/AppStateContext(?:\.tsx)?$/, replacement: path.join(here, "viewport", "appStateMock.ts") }],
    },
    build: {
      outDir: dist,
      emptyOutDir: true,
      sourcemap: false,
      minify: false,
      chunkSizeWarningLimit: 100000,
      rollupOptions: { input: path.join(here, "viewport", "media.html") },
    },
  });
  return dist;
}

function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = path.join(dir, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "fixture: no server" }));
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const frames = () => new Promise((r) => setTimeout(r, 120));

async function key(cdp, k, code, vk, modifiers = 0) {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
}

async function click(cdp, x, y) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
}

/** What the visible part of the timeline scroller shows right now. */
const inspectVisible = () => {
  const sc = document.querySelector("[data-testid='media-timeline-scroll']");
  const s = sc.getBoundingClientRect();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.right > s.left && r.left < s.right && r.width > 0;
  };
  const labels = [...document.querySelectorAll("[data-testid='media-ruler'] span")].filter(visible).map((e) => e.textContent);
  const cues = [...document.querySelectorAll("[data-cue-id]")].filter(visible).map((e) => e.getAttribute("data-cue-id"));
  const clips = [...document.querySelectorAll("[data-clip-id]")].filter(visible).map((e) => e.getAttribute("data-clip-id"));
  const cuts = [...document.querySelectorAll("[data-cut-id]")].filter(visible).map((e) => e.getAttribute("data-cut-id"));
  return {
    scrollLeft: sc.scrollLeft,
    scrollWidth: sc.scrollWidth,
    clientWidth: sc.clientWidth,
    labels,
    cues,
    clips,
    cuts,
    mountedTicks: document.querySelectorAll("[data-testid='media-ruler'] > div").length,
    mountedCues: document.querySelectorAll("[data-cue-id]").length,
  };
};

async function runScenario(cdp, baseUrl, scope, query) {
  const pageUrl = `${baseUrl}/scripts/viewport/media.html?${query}`;
  const nav = await cdp.send("Page.navigate", { url: pageUrl });
  if (nav?.errorText) throw new Error(`[${scope}] navigation to ${pageUrl} failed: ${nav.errorText}`);
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await cdp.eval(() => Boolean(document.querySelector("[data-testid='media-timeline-scroll'] [data-clip-id]")));
    if (!ready) await new Promise((r) => setTimeout(r, 100));
  }
  if (!ready) {
    const why = await cdp.eval(() => `${document.readyState} · ${(document.body?.innerText ?? "").slice(0, 300)}`);
    throw new Error(`[${scope}] fixture did not render the media timeline within 10s (${why})`);
  }
  await cdp.eval(() => document.fonts.ready.then(() => true));
  await frames();

  // 1. layout
  const layout = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const tools = [...document.querySelectorAll("[data-editor-shell-tools]")];
    const exportBtn = document.querySelector("[data-testid='media-export']");
    const sc = document.querySelector("[data-testid='media-timeline-scroll']").getBoundingClientRect();
    return {
      barHeight: bar?.getBoundingClientRect().height ?? 0,
      toolsInBar: tools.length > 0 && tools.every((t) => bar.contains(t)),
      exportInBar: Boolean(exportBtn && bar.contains(exportBtn)),
      pageScrollsX: document.scrollingElement.scrollWidth > window.innerWidth + 1,
      timeline: { top: sc.top, bottom: sc.bottom, width: sc.width, height: sc.height },
      vh: window.innerHeight,
    };
  });
  check(scope, "shell bar is 44px", Math.abs(layout.barHeight - 44) < 0.5, layout.barHeight);
  check(scope, "media tools (incl. 导出) live in the 44px bar", layout.toolsInBar && layout.exportInBar, layout);
  check(scope, "page never scrolls horizontally", !layout.pageScrollsX, layout);
  check(scope, "timeline scroller visible inside the viewport", layout.timeline.height >= 80 && layout.timeline.bottom <= layout.vh + 1 && layout.timeline.width > 300, layout.timeline);

  // 2. zoom in with real ⌘= presses on the focused timeline
  await cdp.eval(() => document.querySelector("[aria-label^='多轨时间轴']").focus());
  for (let i = 0; i < 8; i++) await key(cdp, "=", "Equal", 187, 4 /* meta */);
  await frames();
  const zoomed = await cdp.eval(inspectVisible);
  check(scope, "real ⌘= zooms the 10-minute timeline to ≥ 1 px/ms", zoomed.scrollWidth >= TEN_MIN, zoomed.scrollWidth);

  // 3a. 8:20 via scrollLeft, then a real horizontal wheel nudges it
  const pxPerMs = await cdp.eval(() => {
    const canvas = document.querySelector("[data-testid='media-timeline-canvas']");
    return parseFloat(canvas.style.width);
  });
  const ratio = pxPerMs / (TEN_MIN + 5000);
  await cdp.eval((x) => {
    document.querySelector("[data-testid='media-timeline-scroll']").scrollLeft = x;
  }, Math.round(500_000 * ratio) - 200);
  await frames();
  const sc = await cdp.eval(() => {
    const r = document.querySelector("[data-testid='media-timeline-scroll']").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: sc.x, y: sc.y, deltaX: 120, deltaY: 0 });
  await frames();
  const mid = await cdp.eval(inspectVisible);
  check(scope, "real horizontal wheel scrolls the timeline", mid.scrollLeft > Math.round(500_000 * ratio) - 200, mid.scrollLeft);
  check(scope, "at 8:20 the visible ruler is labelled (08:2x)", mid.labels.some((l) => /^08:2\d/.test(l ?? "")), mid.labels);
  check(scope, "at 8:20 subtitle cues are on screen", mid.cues.some((c) => /^cue_50\d$/.test(c ?? "")), mid.cues);
  check(scope, "at 8:20 the clip is on screen and the cut is drawn", mid.clips.includes("clp_b") && mid.cuts.includes("cut_mid"), { clips: mid.clips, cuts: mid.cuts });
  check(scope, "mounted DOM stays bounded (virtual rendering)", mid.mountedTicks < 800 && mid.mountedCues < 40, { ticks: mid.mountedTicks, cues: mid.mountedCues });

  // 4. real click on the ruler at the centre → playhead + timecode there
  const rulerPt = await cdp.eval(() => {
    const r = document.querySelector("[data-testid='media-ruler']").getBoundingClientRect();
    const s = document.querySelector("[data-testid='media-timeline-scroll']").getBoundingClientRect();
    return { x: s.left + s.width / 2, y: r.top + r.height / 2 };
  });
  await click(cdp, rulerPt.x, rulerPt.y);
  await frames();
  const tc = await cdp.eval(() => document.querySelector("[data-testid='media-timecode']").textContent);
  check(scope, "real click on the ruler at ~8:20 seeks there", /^00:08:2\d:\d\d/.test(tc ?? ""), tc);
  const shotMid = await cdp.send("Page.captureScreenshot", { format: "png" });
  const fileMid = path.join(outDir, `media-${scope.replace(/[^a-z0-9]+/gi, "-")}-0820.png`);
  fs.writeFileSync(fileMid, Buffer.from(shotMid.data, "base64"));

  // 3b. the very end: the ruler runs past 10:00, and 10:00 centred shows the last cue
  await cdp.eval(() => {
    const el = document.querySelector("[data-testid='media-timeline-scroll']");
    el.scrollLeft = el.scrollWidth;
  });
  await frames();
  const tail = await cdp.eval(inspectVisible);
  check(scope, "at max scroll the ruler is labelled past 10:00", tail.labels.length > 0 && tail.labels.every((l) => /^10:0\d/.test(l ?? "")), tail.labels.slice(-4));
  await cdp.eval((x) => {
    const el = document.querySelector("[data-testid='media-timeline-scroll']");
    el.scrollLeft = x - el.clientWidth / 2;
  }, Math.round(TEN_MIN * ratio));
  await frames();
  const end = await cdp.eval(inspectVisible);
  check(scope, "10:00 centred: ruler labels 10:00.0 and the last cue (cue_599) is on screen", end.labels.includes("10:00.0") && end.cues.includes("cue_599"), { labels: end.labels.slice(0, 6), cues: end.cues });
  const shotEnd = await cdp.send("Page.captureScreenshot", { format: "png" });
  const fileEnd = path.join(outDir, `media-${scope.replace(/[^a-z0-9]+/gi, "-")}-end.png`);
  fs.writeFileSync(fileEnd, Buffer.from(shotEnd.data, "base64"));
  return [fileMid, fileEnd];
}

/**
 * Final micro-fix #3: a 12-hour project at max zoom. 2 px/ms would need 86.4M px (> Chrome's ~33.5M layout limit);
 * the effective zoom is clamped so the canvas stays ≤ TIMELINE_MAX_PX and the tail is scrollable, drawn and seekable.
 */
const TWELVE_H = 12 * 3_600_000;
const TIMELINE_MAX_PX = 16_000_000;
async function run12h(cdp, baseUrl, scope, query) {
  const pageUrl = `${baseUrl}/scripts/viewport/media.html?project=12h&${query}`;
  const nav = await cdp.send("Page.navigate", { url: pageUrl });
  if (nav?.errorText) throw new Error(`[${scope}] navigation to ${pageUrl} failed: ${nav.errorText}`);
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await cdp.eval(() => Boolean(document.querySelector("[data-testid='media-timeline-scroll'] [data-clip-id]")));
    if (!ready) await new Promise((r) => setTimeout(r, 100));
  }
  if (!ready) throw new Error(`[${scope}] 12h fixture did not render the media timeline within 10s`);
  await cdp.eval(() => document.fonts.ready.then(() => true));
  await frames();

  // real ⌘= presses far past the max: zoom stops at the effective max, the + button disables
  await cdp.eval(() => document.querySelector("[aria-label^='多轨时间轴']").focus());
  for (let i = 0; i < 20; i++) await key(cdp, "=", "Equal", 187, 4 /* meta */);
  await frames();
  const geo = await cdp.eval(() => {
    const canvas = document.querySelector("[data-testid='media-timeline-canvas']");
    const sc = document.querySelector("[data-testid='media-timeline-scroll']");
    return {
      styleWidth: parseFloat(canvas.style.width),
      laidOutWidth: canvas.getBoundingClientRect().width,
      scrollWidth: sc.scrollWidth,
      zoomInDisabled: document.querySelector("[data-testid='media-zoom-in']")?.disabled ?? null,
    };
  });
  const span = TWELVE_H + 5000;
  check(scope, "12h · ⌘= ×20 clamps the canvas at ≤ 16M px (no 86.4M px canvas)", geo.styleWidth <= TIMELINE_MAX_PX && geo.styleWidth > TIMELINE_MAX_PX * 0.99, geo);
  check(scope, "12h · Chrome lays the canvas out at its full width (not silently clamped)", Math.abs(geo.laidOutWidth - geo.styleWidth) < 2 && geo.scrollWidth >= geo.styleWidth - 2, geo);
  check(scope, "12h · zoom-in button disabled at the effective max", geo.zoomInDisabled === true, geo.zoomInDisabled);
  const z = geo.styleWidth / span;

  // scroll to the very end
  await cdp.eval(() => {
    const el = document.querySelector("[data-testid='media-timeline-scroll']");
    el.scrollLeft = el.scrollWidth;
  });
  await frames();
  const tail = await cdp.eval(() => {
    const sc = document.querySelector("[data-testid='media-timeline-scroll']");
    const canvas = document.querySelector("[data-testid='media-timeline-canvas']");
    const s = sc.getBoundingClientRect();
    const labels = [...document.querySelectorAll("[data-testid='media-ruler'] span")]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.right > s.left && r.left < s.right; })
      .map((e) => e.textContent);
    return { scrollLeft: sc.scrollLeft, clientWidth: sc.clientWidth, scrollWidth: sc.scrollWidth, canvasRight: canvas.getBoundingClientRect().right, scRight: s.right, labels };
  });
  check(scope, "12h · the scroller really reaches the canvas end (12:00:05)", tail.scrollLeft > TIMELINE_MAX_PX * 0.99 && Math.abs(tail.canvasRight - tail.scRight) < 2, tail);
  check(scope, "12h · at max scroll the ruler is labelled 12:00:0x", tail.labels.length > 0 && tail.labels.every((l) => /^12:00:0\d/.test(l ?? "")), tail.labels);

  // 11:59:58 centred (max zoom shows ~3 s): the tail clip, the last cue and 11:59:5x labels are on screen
  await cdp.eval((x) => {
    const el = document.querySelector("[data-testid='media-timeline-scroll']");
    el.scrollLeft = x - el.clientWidth / 2;
  }, Math.round((TWELVE_H - 2000) * z));
  await frames();
  const end = await cdp.eval(inspectVisible);
  check(scope, "12h · 11:59:58 centred: ruler 11:59:5x, last cue (cue_t59) and the tail clip on screen", end.labels.some((l) => /^11:59:5\d/.test(l ?? "")) && end.cues.includes("cue_t59") && end.clips.includes("clp_tail"), { labels: end.labels.slice(0, 6), cues: end.cues.slice(-3), clips: end.clips });
  check(scope, "12h · mounted DOM stays bounded at the tail", end.mountedTicks < 800 && end.mountedCues < 40, { ticks: end.mountedTicks, cues: end.mountedCues });

  // a real click on the ruler where 11:59:55 sits → the timecode lands there and the playhead is drawn on screen
  const pt = await cdp.eval((ms) => {
    const canvas = document.querySelector("[data-testid='media-timeline-canvas']").getBoundingClientRect();
    const r = document.querySelector("[data-testid='media-ruler']").getBoundingClientRect();
    return { x: canvas.left + ms, y: r.top + r.height / 2 };
  }, (TWELVE_H - 3000) * z);
  await click(cdp, pt.x, pt.y);
  await frames();
  const seek = await cdp.eval(() => {
    const sc = document.querySelector("[data-testid='media-timeline-scroll']").getBoundingClientRect();
    const ph = document.querySelector("[data-testid='media-playhead']").getBoundingClientRect();
    return { tc: document.querySelector("[data-testid='media-timecode']").textContent, phX: ph.left, scLeft: sc.left, scRight: sc.right };
  });
  check(scope, "12h · real ruler click at the tail seeks to 11:59:5x", /^11:59:5\d:\d\d/.test(seek.tc ?? ""), { ...seek, clickX: pt.x });
  check(scope, "12h · the playhead is drawn inside the visible tail at the click", seek.phX > seek.scLeft && seek.phX < seek.scRight && Math.abs(seek.phX - pt.x) < 2, { ...seek, clickX: pt.x });

  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, `media-${scope.replace(/[^a-z0-9]+/gi, "-")}-12h-tail.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));

  // ⌘− still steps down from the effective max (no dead presses above it)
  await cdp.eval(() => document.querySelector("[aria-label^='多轨时间轴']").focus());
  await key(cdp, "-", "Minus", 189, 4);
  await frames();
  const outW = await cdp.eval(() => parseFloat(document.querySelector("[data-testid='media-timeline-canvas']").style.width));
  check(scope, "12h · one ⌘− press zooms out immediately (÷1.5)", Math.abs(outW / (geo.styleWidth / 1.5) - 1) < 1e-4, { before: geo.styleWidth, after: outW });

  return [file];
}

async function main() {
  const bin = chromePath();
  if (!bin) {
    console.error("No Chrome/Chromium found (set CHROME_PATH).");
    return 2;
  }
  const dist = await buildFixture();
  const server = await serve(dist);
  cleanups.push(() => server.close());
  const { port } = server.address();
  if (FORBIDDEN_PORTS.includes(port)) throw new Error(`refusing to use reserved port ${port}`);
  const baseUrl = `http://127.0.0.1:${port}`;

  const profileDir = path.join(tmpRoot, "profile");
  const chrome = await launchHeadlessChrome({ bin, profileDir });
  cleanups.push(async () => {
    await chrome.close();
    await stopProcessAndRemoveDir(chrome.proc, profileDir);
  });
  const cdp = chrome.cdp;
  const forbiddenHits = [];
  cdp.on((msg) => {
    if (msg.method === "Network.requestWillBeSent") {
      const u = msg.params.request.url;
      if (FORBIDDEN_PORTS.some((p) => u.includes(`:${p}`))) forbiddenHits.push(u);
    }
  });
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: FORBIDDEN_PORTS.flatMap((p) => [`*://127.0.0.1:${p}/*`, `*://localhost:${p}/*`]) });
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  const shots = [];
  for (const [w, h] of VIEWPORTS) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    for (const theme of ["light", "dark"]) shots.push(...(await runScenario(cdp, baseUrl, `${theme} ${w}×${h}`, `theme=${theme}`)));
    shots.push(...(await run12h(cdp, baseUrl, `light ${w}×${h}`, "theme=light")));
  }
  check("all", "no request reached 3pace ports 19300 / 15300", forbiddenHits.length === 0, forbiddenHits);

  for (const r of report) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.scope}] ${r.name}${r.ok ? "" : `  ${JSON.stringify(r.detail)}`}`);
  console.log(`\nfixture served at ${baseUrl} (temp, port ${port}); screenshots:\n  ${shots.join("\n  ")}`);
  console.log(`\n${report.length - failures.length}/${report.length} checks passed`);
  return failures.length === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`media viewport check crashed:\n${formatHarnessError(err)}`);
  code = 1;
} finally {
  const { warnings } = await runCleanupsAndRemove(cleanups, tmpRoot);
  for (const w of warnings) console.warn(`[viewport cleanup] ${w}`);
}
process.exit(code);
