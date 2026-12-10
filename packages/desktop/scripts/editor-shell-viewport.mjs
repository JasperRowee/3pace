#!/usr/bin/env node
/**
 * Real-viewport check for the 44px EditorShell toolbar (Track 0): builds scripts/viewport (real EditorShell +
 * real SheetEditor toolbar, long title) with Vite into a temp dir, serves it on a random 127.0.0.1 port and
 * drives the locally installed Chrome (headless, throwaway profile) over CDP. Never touches 19300 / 15300:
 * requests to those ports are blocked inside Chrome and counted as a failure.
 *
 *   pnpm --filter @3pace/desktop test:viewport            # light + dark, 760×560
 *   VIEWPORT_WIDTH=640 node packages/desktop/scripts/editor-shell-viewport.mjs
 *
 * Checks per theme (and with an editable title input):
 *   1. bar is 44px, the tool slot really overflows and scrolls horizontally (overflow-x:auto), the long title
 *      is capped at min(360px, 32vw) and truncated;
 *   2. keyboard: real Tab presses from the first tool reach the rightmost tool, which is then fully inside
 *      the slot and hit-testable;
 *   3. wheel: a real vertical mouse wheel over the bar scrolls the slot horizontally;
 *   4. click: a real mouse click on the rightmost tool (导出 / 更多) opens its menu;
 *   5. popover: the menu is rendered in the shell popover layer outside the scroll container, below the bar,
 *      fully visible and hit-testable, right-aligned to its anchor, and follows the anchor when the slot scrolls;
 *   6. colors: no element of the shell / menu (incl. the keyboard focus ring) uses a saturated blue
 *      (Google #1A73E8, Apple #007AFF / #0A84FF or any hue 195–255°).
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
const WIDTH = Number(process.env.VIEWPORT_WIDTH || 760);
const HEIGHT = Number(process.env.VIEWPORT_HEIGHT || 560);
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-viewport-out-"));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-viewport-"));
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
    // root = packages/desktop so Tailwind's source detection sees src/ (the classes the real editors use)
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
      rollupOptions: { input: path.join(here, "viewport", "index.html") },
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
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function launchChrome(bin) {
  const profileDir = path.join(tmpRoot, "profile");
  // shared harness: Chrome in its own process group with the keychain-safe flags, CDP failures carry exit code +
  // stderr tail + the in-flight method
  const chrome = await launchHeadlessChrome({ bin, profileDir });
  // awaited: Chrome (and its helpers) must be gone before the profile is removed (Track 3 group-aware removal)
  cleanups.push(async () => {
    await chrome.close();
    await stopProcessAndRemoveDir(chrome.proc, profileDir);
  });
  return chrome.cdp;
}

async function click(cdp, x, y) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
}

async function runScenario(cdp, baseUrl, scope, query) {
  const pageUrl = `${baseUrl}/scripts/viewport/index.html?${query}`;
  const nav = await cdp.send("Page.navigate", { url: pageUrl });
  if (nav?.errorText) throw new Error(`[${scope}] navigation to ${pageUrl} failed: ${nav.errorText}`);
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await cdp.eval(() => Boolean(document.querySelector("[data-editor-shell-tools] button")));
    if (!ready) await new Promise((r) => setTimeout(r, 100));
  }
  if (!ready) {
    const why = await cdp.eval(() => `${document.readyState} · ${document.title} · ${(document.body?.innerText ?? "").slice(0, 300)}`);
    throw new Error(`[${scope}] fixture did not render the EditorShell bar within 10s (${why})`);
  }
  await cdp.eval(() => document.fonts.ready.then(() => true));

  // 1. layout
  const layout = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const slot = document.querySelector("[data-editor-shell-slot]");
    const title = document.querySelector("[data-editor-shell-title]");
    const titleText = title.querySelector("input, span");
    return {
      barHeight: bar.getBoundingClientRect().height,
      overflowX: getComputedStyle(slot).overflowX,
      scrollWidth: slot.scrollWidth,
      clientWidth: slot.clientWidth,
      titleWidth: title.getBoundingClientRect().width,
      titleCap: Math.min(360, window.innerWidth * 0.32),
      titleTruncated: titleText.scrollWidth > titleText.clientWidth + 1,
      slotWidth: slot.getBoundingClientRect().width,
    };
  });
  check(scope, "bar is 44px", Math.abs(layout.barHeight - 44) < 0.5, layout.barHeight);
  check(scope, "slot scrolls horizontally", layout.overflowX === "auto", layout.overflowX);
  check(scope, "tools really overflow at this width", layout.scrollWidth > layout.clientWidth + 20, layout);
  check(scope, "long title capped (min(360px,32vw))", layout.titleWidth <= layout.titleCap + 1, layout);
  check(scope, "long title truncated", layout.titleTruncated, layout);
  check(scope, "tool slot keeps usable width next to the long title", layout.slotWidth >= 120, layout.slotWidth);

  // locate the rightmost tool (in scroll coordinates) and confirm it starts clipped
  const right = await cdp.eval(() => {
    const slot = document.querySelector("[data-editor-shell-slot]");
    slot.scrollLeft = 0;
    const s = slot.getBoundingClientRect();
    const buttons = [...slot.querySelectorAll("button")].filter((b) => !b.disabled && b.offsetParent);
    let best = null;
    let bestRight = -Infinity;
    for (const b of buttons) {
      const r = b.getBoundingClientRect().right + slot.scrollLeft;
      if (r > bestRight) {
        bestRight = r;
        best = b;
      }
    }
    best.setAttribute("data-viewport-rightmost", "1");
    buttons[0].setAttribute("data-viewport-first", "1");
    return { title: best.title || best.textContent.trim(), clippedAtStart: best.getBoundingClientRect().right > s.right + 1 };
  });
  check(scope, "rightmost tool starts clipped (needs scrolling)", right.clippedAtStart, right);

  // 2. keyboard: real Tab presses
  await cdp.eval(() => document.querySelector("[data-viewport-first]").focus());
  let reached = false;
  for (let i = 0; i < 120 && !reached; i++) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    reached = await cdp.eval(() => document.activeElement?.hasAttribute("data-viewport-rightmost") ?? false);
  }
  check(scope, "Tab reaches the rightmost tool", reached, right.title);
  const kb = await cdp.eval(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const slot = document.querySelector("[data-editor-shell-slot]");
    const el = document.querySelector("[data-viewport-rightmost]");
    const s = slot.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const cs = getComputedStyle(el);
    return {
      scrollLeft: slot.scrollLeft,
      inside: r.left >= s.left - 1 && r.right <= s.right + 1,
      hit: Boolean(hit && el.contains(hit)),
      focusRing: { style: cs.outlineStyle, color: cs.outlineColor, width: cs.outlineWidth, shadow: cs.boxShadow },
    };
  });
  check(scope, "focused rightmost tool fully visible inside the slot", kb.inside && kb.scrollLeft > 0, kb);
  check(scope, "focused rightmost tool is hit-testable", kb.hit, kb);
  console.log(`[${scope}] focus ring of the rightmost tool: ${JSON.stringify(kb.focusRing)}`);
  const focusRingColors = kb.focusRing.style !== "none" && parseFloat(kb.focusRing.width) > 0 ? [kb.focusRing.color] : [];
  // the native `auto` ring follows the OS accent colour (bluish rgb(176,198,223) on many setups): require our own ring
  check(scope, "focused rightmost tool draws an explicit (non-native) focus ring", kb.focusRing.style === "solid" && parseFloat(kb.focusRing.width) > 0, kb.focusRing);

  // 3. wheel: vertical mouse wheel over the bar scrolls the slot horizontally
  const slotCenter = await cdp.eval(() => {
    const slot = document.querySelector("[data-editor-shell-slot]");
    document.activeElement?.blur();
    slot.scrollLeft = 0;
    const s = slot.getBoundingClientRect();
    return { x: s.left + s.width / 2, y: s.top + s.height / 2 };
  });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: slotCenter.x, y: slotCenter.y, deltaX: 0, deltaY: 240 });
  await new Promise((r) => setTimeout(r, 150));
  const wheel = await cdp.eval(() => document.querySelector("[data-editor-shell-slot]").scrollLeft);
  check(scope, "vertical wheel scrolls the tool slot horizontally", wheel > 0, wheel);

  // 4. click: scroll to the end, real click on the rightmost tool
  const target = await cdp.eval(async () => {
    const slot = document.querySelector("[data-editor-shell-slot]");
    slot.scrollLeft = slot.scrollWidth;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = document.querySelector("[data-viewport-rightmost]").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await click(cdp, target.x, target.y);
  await new Promise((r) => setTimeout(r, 150));

  // 5. popover outside the scroll container
  const pop = await cdp.eval(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const slot = document.querySelector("[data-editor-shell-slot]");
    const bar = document.querySelector("[data-editor-shell-bar]");
    const layer = document.querySelector("[data-editor-shell-popover-layer]");
    const menu = document.querySelector('[data-editor-shell-popover] , [role="menu"]');
    if (!menu) return { open: false };
    const trigger = document.querySelector("[data-viewport-rightmost]");
    const anchor = trigger.parentElement;
    const m = menu.getBoundingClientRect();
    const hit = document.elementFromPoint(m.left + m.width / 2, m.top + Math.min(m.height / 2, 20));
    return {
      open: true,
      outsideSlot: !slot.contains(menu),
      inLayer: layer.contains(menu),
      belowBar: m.top >= bar.getBoundingClientRect().bottom - 1,
      inViewport: m.left >= 0 && m.right <= window.innerWidth + 0.5 && m.bottom <= window.innerHeight + 0.5,
      size: { w: m.width, h: m.height },
      hit: Boolean(hit && menu.contains(hit)),
      alignDelta: Math.abs(m.right - anchor.getBoundingClientRect().right),
    };
  });
  check(scope, "real click on the rightmost tool opens its menu", pop.open, right.title);
  if (pop.open) {
    check(scope, "menu rendered outside the scroll container (in the shell popover layer)", pop.outsideSlot && pop.inLayer, pop);
    check(scope, "menu drops below the 44px bar, unclipped and hit-testable", pop.belowBar && pop.inViewport && pop.hit && pop.size.h > 40, pop);
    check(scope, "menu right-aligned to its anchor", pop.alignDelta <= 1, pop.alignDelta);
    const follow = await cdp.eval(async () => {
      const slot = document.querySelector("[data-editor-shell-slot]");
      const anchor = document.querySelector("[data-viewport-rightmost]").parentElement;
      const menu = document.querySelector('[role="menu"]');
      const before = anchor.getBoundingClientRect().right;
      slot.scrollLeft -= 60;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const after = anchor.getBoundingClientRect().right;
      return { moved: before - after, delta: Math.abs(menu.getBoundingClientRect().right - after), stillOpen: document.contains(menu) };
    });
    check(scope, "menu follows its anchor while the slot scrolls", follow.stillOpen && Math.abs(follow.moved) > 10 && follow.delta <= 1, follow);
  }

  // 6. colors (shell + open menu + focus ring)
  const colors = await cdp.eval(() => {
    const roots = [document.querySelector("[data-editor-shell-bar]"), document.querySelector("[data-editor-shell-popover-layer]")];
    const out = [];
    for (const root of roots) {
      for (const el of [root, ...root.querySelectorAll("*")]) {
        const cs = getComputedStyle(el);
        const props = ["color", "backgroundColor", "borderTopColor", "borderBottomColor", "borderLeftColor", "borderRightColor", "fill", "stroke", "boxShadow"];
        if (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) props.push("outlineColor");
        for (const p of props) out.push({ el: `${el.tagName.toLowerCase()}${el.title ? `[title=${el.title}]` : ""}`, prop: p, value: cs[p] });
      }
    }
    return out;
  });
  colors.push(...focusRingColors.map((value) => ({ el: "focused rightmost tool", prop: "outlineColor", value })));
  const blue = colors.filter((c) => isBlue(c.value));
  check(scope, `no blue in ${colors.length} computed colors (shell, menu, focus ring)`, blue.length === 0, blue.slice(0, 8));

  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, `editor-shell-${scope.replace(/[^a-z0-9]+/gi, "-")}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
  return file;
}

function isBlue(value) {
  for (const m of String(value).matchAll(/rgba?\(([^)]+)\)|color\(srgb ([^)]+)\)/g)) {
    const parts = (m[1] ?? m[2]).split(/[\s,/]+/).filter(Boolean).map(Number);
    let [r, g, b, a = 1] = parts;
    if (m[2] !== undefined) [r, g, b] = [r * 255, g * 255, b * 255];
    if (a < 0.05) continue;
    const hex = [r, g, b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("").toUpperCase();
    if (["1A73E8", "007AFF", "0A84FF"].includes(hex)) return true;
    const [R, G, B] = [r / 255, g / 255, b / 255];
    const max = Math.max(R, G, B);
    const min = Math.min(R, G, B);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0) continue;
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
    h = (h * 60 + 360) % 360;
    if (h >= 195 && h <= 255 && s >= 0.35 && l >= 0.15 && l <= 0.9) return true;
  }
  return false;
}

async function main() {
  const bin = chromePath();
  if (!bin) {
    console.error("No Chrome/Chromium found (set CHROME_PATH).");
    process.exit(2);
  }
  const dist = await buildFixture();
  const server = await serve(dist);
  cleanups.push(() => server.close());
  const { port } = server.address();
  if (FORBIDDEN_PORTS.includes(port)) throw new Error(`refusing to use reserved port ${port}`);
  const baseUrl = `http://127.0.0.1:${port}`;

  const cdp = await launchChrome(bin);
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });

  const shots = [];
  shots.push(await runScenario(cdp, baseUrl, `light ${WIDTH}px`, "theme=light"));
  shots.push(await runScenario(cdp, baseUrl, `dark ${WIDTH}px`, "theme=dark"));
  shots.push(await runScenario(cdp, baseUrl, `light editable-title ${WIDTH}px`, "theme=light&editable=1"));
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
  console.error(`viewport check crashed:\n${formatHarnessError(err)}`);
  code = 1;
} finally {
  // a cleanup problem is only a warning: it never replaces the CDP diagnostic above nor changes the exit code
  const { warnings } = await runCleanupsAndRemove(cleanups, tmpRoot);
  for (const w of warnings) console.warn(`[viewport cleanup] ${w}`);
}
process.exit(code);
