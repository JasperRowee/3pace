#!/usr/bin/env node
/**
 * Track 2 real-viewport acceptance for the sheet editor. Builds ./index.html (real EditorShell + real SheetEditor
 * on a 100,000-row workbook) with Vite into a temp dir, serves it on a random 127.0.0.1 port and drives the local
 * Chrome (headless, throwaway profile, --use-mock-keychain --password-store=basic) over CDP. Requests to 3pace
 * ports 19300 / 15300 are blocked and fail the run.
 *
 *   pnpm --filter @3pace/desktop test:sheet-viewport
 *
 * Checks (light + dark):
 *   1. structure: 44px shell bar, single-line formula bar, Canvas grid, IME input sink present;
 *   2. Chinese IME: real CDP composition (Input.imeSetComposition "n" → "ni" → "nǐ hǎo", then Input.insertText
 *      "你好") into an empty cell: the cell holds exactly "你好" (no literal pinyin letter ever saved), and ONE ⌘Z
 *      restores the empty cell (one undo step for the whole edit);
 *   3. 100,000 rows: scrolled top → bottom over 180 animation frames. Frame INTERVAL and grid PAINT time are measured
 *      separately: the interval against the display's own refresh period (measured idle first — a 60 Hz display
 *      cannot beat 16.7 ms, so "≤ 16 ms" means "no dropped frame": p95 ≤ max(16, 1.05 × vsync)), the paint
 *      (CanvasGrid `sheet-grid-paint` measures) against SHEET_PAINT_P95_MS (8 ms), plus per-frame main-thread work;
 *   4. colours: no saturated blue in the shell / grid DOM, and none in the painted canvas pixels (selection);
 *   5. frozen panes: after scrolling far down and right, a click in the frozen row / column still hits row 1 / col A;
 *   6. merged cells: B3:C4 is painted as ONE cell (no interior grid line), the lines outside it are painted;
 *   7. format inspector opens from the toolbar and Esc closes it;
 *   8. ghost diff: hovering an AI-changed cell shows the old value (old formula evaluated in its own cell) → new
 *      value, and "还原整列" posts ONE batch decision for exactly that column's hunks;
 *   9. read-only: typing / IME / ⌘Z never save, the formula bar is read-only, ghost decisions are disabled;
 * Sizes: 1280×820 and 900×700 (VIEWPORT_SIZES="1280x820,900x700"), each in light + dark.
 * and once: no request reached 19300 / 15300; Chrome closed through CDP exits on its own and no process of its
 * throwaway profile is left behind.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "../../../../..");
const FORBIDDEN_PORTS = [19300, 15300];
const SIZES = (process.env.VIEWPORT_SIZES || "1280x820,900x700").split(",").map((x) => x.split("x").map(Number));
let WIDTH = SIZES[0][0];
let HEIGHT = SIZES[0][1];
/** design baseline: a frame every 16 ms — on a vsync-locked display that means no dropped frame (see header) */
const FRAME_BASELINE_MS = Number(process.env.SHEET_FRAME_P95_MS || 16);
const PAINT_P95_BUDGET_MS = Number(process.env.SHEET_PAINT_P95_MS || 8);
const WORK_P95_BUDGET_MS = Number(process.env.SHEET_WORK_P95_MS || 12);
const HEAD_W = 48;
const HEAD_H = 26;
const ROW_H = 28;
const COL_A = 104;
const COL_WIDE = 360;
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-viewport-out-"));
fs.mkdirSync(outDir, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-viewport-"));
const failures = [];
const report = [];
const cleanups = [];
let chromeProc = null;
let chromeProfile = "";

function check(scope, name, ok, detail) {
  report.push({ scope, name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
  if (!ok) failures.push(`${scope} · ${name}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`);
}

function chromePath() {
  return [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ]
    .filter(Boolean)
    .find((p) => fs.existsSync(p));
}

async function buildFixture() {
  const { build } = await import("vite");
  const { docLicenceAliases } = await import("../../doc/vendor/bundle-aliases.ts");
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
        { find: /^(?:\.\.\/)+lib\/docVaultApi(?:\.ts)?$/, replacement: path.join(here, "docVaultApiMock.ts") },
        // same licence-shim aliases as packages/desktop/vite.config.ts
        ...docLicenceAliases(desktopDir),
      ],
    },
    build: {
      outDir: dist,
      emptyOutDir: true,
      sourcemap: false,
      minify: true,
      chunkSizeWarningLimit: 100000,
      rollupOptions: { input: path.join(here, "index.html") },
    },
  });
  return dist;
}

function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".svg": "image/svg+xml" };
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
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

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) for (const l of this.listeners) l(msg);
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return new Cdp(ws);
  }
  send(method, params = {}, timeoutMs = 30_000) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(t), resolve(v)),
        reject: (e) => (clearTimeout(t), reject(e)),
      });
    });
  }
  on(fn) {
    this.listeners.push(fn);
  }
  async eval(fn, ...args) {
    const r = await this.send("Runtime.evaluate", {
      expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
}

async function launchChrome(bin) {
  const profile = path.join(tmpRoot, "profile");
  chromeProfile = profile;
  const proc = spawn(
    bin,
    ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: "ignore" },
  );
  chromeProc = proc;
  cleanups.push(async () => {
    // wait for Chrome to exit before its profile directory is removed (avoids ENOTEMPTY)
    const exited = new Promise((r) => proc.once("exit", r));
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    await Promise.race([exited, sleep(5000)]);
    try {
      execFileSync("pkill", ["-KILL", "-f", profile]);
    } catch {
      /* nothing left */
    }
  });
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 300 && !fs.existsSync(portFile); i++) await sleep(100);
  const [port] = fs.readFileSync(portFile, "utf8").split("\n");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  return Cdp.connect(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function key(cdp, k, opts = {}) {
  const base = { key: k, code: opts.code ?? (k.length === 1 ? `Key${k.toUpperCase()}` : k), modifiers: opts.modifiers ?? 0, windowsVirtualKeyCode: opts.vk ?? 0 };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...(opts.commands ? { commands: opts.commands } : {}) });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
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


async function gridPoint(cdp, dx, dy) {
  return cdp.eval((dx, dy) => {
    const r = document.querySelector("[data-sheet-grid]").getBoundingClientRect();
    return { x: r.left + dx, y: r.top + dy };
  }, dx, dy);
}
async function click(cdp, x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}
const sinkLabel = (cdp) => cdp.eval(() => document.querySelector("[data-sheet-input-sink]")?.getAttribute("aria-label") ?? null);
/** scroll the ghost marker of `a1` into view, move the real mouse onto it, return the hover card text */
async function hoverGhost(cdp, a1) {
  await cdp.eval((a1) => {
    const g = document.querySelector("[data-sheet-grid]");
    {
      // the marker sits at the cell's right edge, which may be past the viewport even when the cell starts inside;
      // column D starts at A(104) + B(360) + C(360); A is frozen → scroll by B + C to bring D next to it
      g.scrollLeft = 720;
      g.dispatchEvent(new Event("scroll"));
    }
  }, a1);
  await sleep(200);
  const at = await cdp.eval((a1) => {
    const m = document.querySelector(`[data-ghost-cell="${a1}"]`);
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, a1);
  if (!at) return { card: false, text: "", marker: false };
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x - 30, y: at.y + 10 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await sleep(250);
  return cdp.eval(() => {
    const c = document.querySelector("[data-ghost-card]");
    return { card: Boolean(c), text: c?.textContent ?? "", disabled: c ? [...c.querySelectorAll("button")].map((b) => b.disabled) : [] };
  });
}

const META = 4;
const SHIFT = 8;
const E2 = { r: 1, c: 4 };
const savedE2 = (cdp) => cdp.eval((r, c) => {
  const s = window.__sheetSaves;
  return { count: s.length, last: s.length ? (s[s.length - 1][0].rows[r]?.[c]?.raw ?? "") : null, all: s.map((x) => x[0].rows[r]?.[c]?.raw ?? "") };
}, E2.r, E2.c);

async function waitFor(cdp, fn, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (await cdp.eval(fn)) return true;
    await sleep(100);
  }
  return false;
}

async function runScenario(cdp, baseUrl, theme) {
  const scope = `${theme} ${WIDTH}px`;
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/sheet/viewport/index.html?theme=${theme}` }, 60_000);
  const ready = await waitFor(cdp, () => Boolean(document.querySelector("[data-sheet-grid] canvas") && document.querySelector("[data-sheet-input-sink]")), 300);
  check(scope, "fixture mounted (Canvas grid + input sink)", ready);
  if (!ready) return null;
  await cdp.eval(() => document.fonts.ready.then(() => true));
  await sleep(300);

  // 1. structure
  const s = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const fb = document.querySelector("[data-sheet-formula-bar]");
    const grid = document.querySelector("[data-sheet-grid]");
    return {
      bar: bar ? Math.round(bar.getBoundingClientRect().height) : null,
      barWraps: bar ? bar.scrollHeight > bar.clientHeight + 1 : null,
      formula: fb ? Math.round(fb.getBoundingClientRect().height) : null,
      formulaWraps: fb ? fb.scrollHeight > fb.clientHeight + 1 : null,
      scrollH: grid ? grid.scrollHeight : 0,
      tableEls: document.querySelectorAll("[data-sheet-grid] table, [data-sheet-grid] td").length,
    };
  });
  check(scope, "44px shell bar, single line", s.bar === 44 && s.barWraps === false, s);
  check(scope, "formula bar is one line (≤ 44px, no wrap)", s.formula !== null && s.formula <= 44 && s.formulaWraps === false, s);
  check(scope, "Canvas grid (no DOM table) with a 100k-row scroll extent", s.tableEls === 0 && s.scrollH > 100_000 * 18, s);

  // 6. merged B3:C4 painted as one cell (scroll at 0): no grid line inside, lines outside
  await sleep(150);
  const xBC = HEAD_W + COL_A + COL_WIDE; // B|C boundary
  const yR34 = HEAD_H + ROW_H * 3; // row 3|4 boundary (rows index 2|3)
  const merge = await cdp.eval((xBC, yR34, rowH) => {
    const c = document.querySelector("[data-sheet-grid] canvas");
    const k = c.width / c.getBoundingClientRect().width;
    const ctx = c.getContext("2d");
    const px = (x, y) => [...ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data];
    const diff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    // a line crosses the window when some pixel differs from the cell background next to it
    const lineV = (x, y, bg) => [-2, -1, 0, 1, 2].some((d) => diff(px(x + d, y), bg) > 4);
    const lineH = (x, y, bg) => [-2, -1, 0, 1, 2].some((d) => diff(px(x, y + d), bg) > 4);
    const insideV = lineV(xBC, yR34 - rowH / 2 - 6, px(xBC + 40, yR34 - rowH / 2 - 6)); // between B3 | C3
    const outsideV = lineV(xBC, yR34 + rowH * 2 + 14, px(xBC + 40, yR34 + rowH * 2 + 14)); // between B6 | C6
    const insideH = lineH(xBC + 120, yR34, px(xBC + 120, yR34 + 8)); // between C3 / C4
    const outsideH = lineH(xBC + 120, yR34 + rowH * 2, px(xBC + 120, yR34 + rowH * 2 + 8)); // between C5 / C6
    return { insideV, outsideV, insideH, outsideH };
  }, xBC, yR34, ROW_H);
  check(scope, "merged B3:C4 painted once: no interior grid lines", !merge.insideV && !merge.insideH, merge);
  check(scope, "grid lines outside the merge are painted (control)", merge.outsideV && merge.outsideH, merge);

  // 7. format inspector: open from the toolbar, Esc closes it
  await cdp.eval(() => [...document.querySelectorAll("button")].find((b) => (b.title || "").startsWith("格式面板"))?.click());
  await sleep(200);
  const inspectorOpen = await cdp.eval(() => Boolean(document.querySelector('[aria-label="格式面板"]')));
  await cdp.eval(() => document.querySelector("[data-sheet-input-sink]").focus());
  await key(cdp, "Escape", { vk: 27, code: "Escape" });
  await sleep(200);
  const inspectorAfterEsc = await cdp.eval(() => Boolean(document.querySelector('[aria-label="格式面板"]')));
  check(scope, "format inspector opens from the toolbar", inspectorOpen);
  check(scope, "Esc closes the format inspector", inspectorOpen && !inspectorAfterEsc);

  // 8. ghost diff: hover D2 → old value (=C2*0.2 in D2 → 7.4) → new (3.7); 还原整列 → one batch of D2:D4
  const ghost = await hoverGhost(cdp, "D2");
  check(scope, "ghost hover card shows old → new value (old formula evaluated in its own cell)", ghost.card && /7\.4/.test(ghost.text) && /3\.7/.test(ghost.text), ghost);
  const calls0 = await cdp.eval(() => window.__reviewCalls.length);
  await cdp.eval(() => [...document.querySelectorAll("[data-ghost-card] button")].find((b) => b.textContent.includes("还原整列"))?.click());
  await sleep(300);
  const calls = await cdp.eval(() => window.__reviewCalls);
  const batch = calls.slice(calls0);
  check(
    scope,
    "还原整列 posts one batch decision for exactly column D's hunks",
    batch.length === 1 && /\/api\/reviews\/rv_vp\/hunks-batch$/.test(batch[0].url) && batch[0].body.decision === "reject" && JSON.stringify([...batch[0].body.hunkIds].sort()) === JSON.stringify(["rv_vp:D2", "rv_vp:D3", "rv_vp:D4"]),
    batch,
  );
  await cdp.eval(() => {
    const g = document.querySelector("[data-sheet-grid]");
    g.scrollLeft = 0;
    g.dispatchEvent(new Event("scroll"));
  });
  await sleep(150);

  // 2. Chinese IME into the empty cell E2, then one ⌘Z
  await cdp.eval(() => document.querySelector("[data-sheet-input-sink]").focus());
  await key(cdp, "ArrowDown", { vk: 40 });
  for (let i = 0; i < 4; i++) await key(cdp, "ArrowRight", { vk: 39 });
  const label = await cdp.eval(() => document.querySelector("[data-sheet-input-sink]").getAttribute("aria-label"));
  check(scope, "keyboard navigation reaches E2", label === "单元格 E2", label);
  const before = await savedE2(cdp);
  for (const t of ["n", "ni", "nǐ", "nǐ h", "nǐ hǎo"]) {
    await cdp.send("Input.imeSetComposition", { text: t, selectionStart: t.length, selectionEnd: t.length });
    await sleep(30);
  }
  await cdp.send("Input.insertText", { text: "你好" });
  await sleep(80);
  await key(cdp, "Enter", { vk: 13, code: "Enter" });
  await sleep(250);
  const afterIme = await savedE2(cdp);
  const newSaves = afterIme.all.slice(before.count);
  check(scope, "IME composition commits exactly 你好 into E2", afterIme.last === "你好", afterIme.last);
  check(scope, "no literal pinyin letter ever saved into E2", newSaves.every((v) => !/[a-zǐǎ]/i.test(v)), newSaves);
  check(scope, "the whole IME edit is one save", newSaves.length === 1, newSaves);
  await cdp.eval(() => document.querySelector("[data-sheet-input-sink]").focus());
  await key(cdp, "z", { vk: 90, code: "KeyZ", modifiers: META });
  await sleep(250);
  const afterUndo = await savedE2(cdp);
  check(scope, "one ⌘Z restores the empty cell", afterUndo.last === "" && afterUndo.count === afterIme.count + 1, { last: afterUndo.last, saves: afterUndo.count - afterIme.count });
  await key(cdp, "z", { vk: 90, code: "KeyZ", modifiers: META | SHIFT });
  await sleep(250);
  const afterRedo = await savedE2(cdp);
  check(scope, "⇧⌘Z redoes it", afterRedo.last === "你好", afterRedo.last);

  // 3. 100k rows: top → bottom over 180 frames, measured in the page (interval / paint / work separately)
  const perf = await cdp.eval(
    () =>
      new Promise((resolve) => {
        const grid = document.querySelector("[data-sheet-grid]");
        grid.scrollTop = 0;
        const max = grid.scrollHeight - grid.clientHeight;
        const FRAMES = 180;
        const q = (arr, p) => {
          const a = [...arr].sort((x, y) => x - y);
          return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0;
        };
        // the display's own refresh period, measured idle
        const idle = [];
        let lastIdle = 0;
        const paints = [];
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (e.name === "sheet-grid-paint") paints.push(e.duration);
        });
        const measureIdle = (ts) => {
          if (lastIdle) idle.push(ts - lastIdle);
          lastIdle = ts;
          if (idle.length < 60) return requestAnimationFrame(measureIdle);
          obs.observe({ entryTypes: ["measure"] });
          requestAnimationFrame(step);
        };
        const intervals = [];
        const work = [];
        let i = 0;
        let last = 0;
        const step = (ts) => {
          if (last) intervals.push(ts - last);
          last = ts;
          if (i > FRAMES) {
            obs.disconnect();
            const vsync = q(idle, 0.5);
            resolve({
              frames: intervals.length,
              vsync,
              p50: q(intervals, 0.5),
              p95: q(intervals, 0.95),
              dropped: intervals.filter((x) => x > vsync * 1.5).length,
              paints: paints.length,
              paintP50: q(paints, 0.5),
              paintP95: q(paints, 0.95),
              workP95: q(work, 0.95),
              reachedBottom: grid.scrollTop >= max - 2,
              scrollTop: grid.scrollTop,
              max,
            });
            return;
          }
          const t0 = performance.now();
          grid.scrollTop = Math.round((max * i) / FRAMES);
          grid.dispatchEvent(new Event("scroll"));
          // force the frame's layout so the measured work includes React + canvas repaint scheduling
          void grid.getBoundingClientRect();
          work.push(performance.now() - t0);
          i += 1;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(measureIdle);
      }),
  );
  const frameBudget = Math.max(FRAME_BASELINE_MS, perf.vsync * 1.05);
  check(scope, `100k-row scroll reaches the last row`, perf.reachedBottom, perf);
  check(scope, `100k-row scroll frame interval p95 ≤ ${FRAME_BASELINE_MS} ms baseline (vsync ${perf.vsync.toFixed(2)} ms → budget ${frameBudget.toFixed(2)} ms: no dropped frame)`, perf.p95 <= frameBudget, perf);
  check(scope, `100k-row scroll grid paint p95 ≤ ${PAINT_P95_BUDGET_MS} ms (measured per paint, separate from the interval)`, perf.paints >= 60 && perf.paintP95 <= PAINT_P95_BUDGET_MS, perf);
  check(scope, `100k-row scroll main-thread work p95 ≤ ${WORK_P95_BUDGET_MS} ms`, perf.workP95 <= WORK_P95_BUDGET_MS, perf);
  console.log(`[${scope}] scroll: frames=${perf.frames} vsync=${perf.vsync.toFixed(2)}ms interval p50=${perf.p50.toFixed(1)}ms p95=${perf.p95.toFixed(1)}ms dropped=${perf.dropped} paint p50=${perf.paintP50.toFixed(2)}ms p95=${perf.paintP95.toFixed(2)}ms (${perf.paints}) work p95=${perf.workP95.toFixed(2)}ms`);

  // 5. frozen panes: scrolled far down and right, the frozen row / column are still where they are clicked
  await cdp.eval(() => {
    const g = document.querySelector("[data-sheet-grid]");
    g.scrollTop = 28 * 50_000;
    g.scrollLeft = g.scrollWidth;
    g.dispatchEvent(new Event("scroll"));
  });
  await sleep(250);
  const frozen = [];
  for (const [dx, dy] of [[HEAD_W + 10, HEAD_H + 10], [HEAD_W + COL_A + 30, HEAD_H + 10], [HEAD_W + 10, HEAD_H + ROW_H + 40]]) {
    const at = await gridPoint(cdp, dx, dy);
    await click(cdp, at.x, at.y);
    await sleep(120);
    frozen.push(await sinkLabel(cdp));
  }
  check(scope, "frozen corner: a click at the top-left body cell hits A1 after scrolling far", frozen[0] === "单元格 A1", frozen);
  check(scope, "frozen row: a click in row 1 hits row 1 of a scrolled-in column (not B1)", /^单元格 [C-Z]1$/.test(frozen[1] ?? ""), frozen);
  check(scope, "frozen column: a click in column A hits column A of a scrolled-in row", /^单元格 A(\d+)$/.test(frozen[2] ?? "") && Number((frozen[2] ?? "").replace(/\D/g, "")) > 1000, frozen);
  await cdp.eval(() => {
    const g = document.querySelector("[data-sheet-grid]");
    g.scrollTop = 0;
    g.scrollLeft = 0;
    g.dispatchEvent(new Event("scroll"));
  });
  await sleep(250);
  await cdp.eval(() => {
    const g = document.querySelector("[data-sheet-grid]");
    g.scrollTop = 0;
    g.dispatchEvent(new Event("scroll"));
  });
  await sleep(200);

  // 4. colours: DOM + canvas pixels
  const styles = await cdp.eval(() => {
    const roots = [document.querySelector("[data-editor-shell-bar]"), document.querySelector("[data-sheet-formula-bar]"), document.querySelector("[data-sheet-grid]")].filter(Boolean);
    const out = [];
    const props = ["color", "backgroundColor", "borderTopColor", "borderBottomColor", "borderLeftColor", "borderRightColor", "fill", "stroke", "boxShadow", "outlineColor"];
    for (const root of roots) {
      for (const el of [root, ...root.querySelectorAll("*")].slice(0, 3000)) {
        const cs = getComputedStyle(el);
        // only colours that are actually painted: an outline / border with style none or width 0 never shows
        const painted = (p) => {
          if (p === "outlineColor") return cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
          const side = /^border(Top|Bottom|Left|Right)Color$/.exec(p)?.[1];
          if (side) return cs[`border${side}Style`] !== "none" && parseFloat(cs[`border${side}Width`]) > 0;
          return true;
        };
        for (const p of props) if (painted(p)) out.push({ el: el.tagName.toLowerCase(), prop: p, value: cs[p] });
      }
    }
    return out;
  });
  const blue = styles.filter((x) => isBlue(x.value));
  check(scope, "no saturated blue in the shell / formula bar / grid DOM", blue.length === 0, blue.slice(0, 5));
  const pixels = await cdp.eval(() => {
    const c = document.querySelector("[data-sheet-grid] canvas");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    const blues = [];
    for (let i = 0; i < d.length; i += 16) {
      const [r, g, b, a] = [d[i], d[i + 1], d[i + 2], d[i + 3]];
      if (a > 20 && b > 120 && b - Math.max(r, g) > 60) blues.push(`rgb(${r}, ${g}, ${b})`);
      if (blues.length > 5) break;
    }
    return { size: [c.width, c.height], blues };
  });
  check(scope, "no saturated blue painted on the canvas", pixels.blues.length === 0, pixels);

  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, `sheet-${theme}-${WIDTH}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
  return file;
}

async function runReadOnlyScenario(cdp, baseUrl, theme) {
  const scope = `${theme} ${WIDTH}px read-only`;
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/sheet/viewport/index.html?theme=${theme}&readonly=1` }, 60_000);
  const ready = await waitFor(cdp, () => Boolean(document.querySelector("[data-sheet-grid] canvas") && document.querySelector("[data-sheet-input-sink]")), 300);
  check(scope, "read-only fixture mounted", ready);
  if (!ready) return;
  await sleep(300);
  await cdp.eval(() => document.querySelector("[data-sheet-input-sink]").focus());
  await key(cdp, "ArrowDown", { vk: 40 });
  await cdp.send("Input.insertText", { text: "x" });
  await key(cdp, "Enter", { vk: 13, code: "Enter" });
  for (const t of ["n", "ni"]) await cdp.send("Input.imeSetComposition", { text: t, selectionStart: t.length, selectionEnd: t.length });
  await cdp.send("Input.insertText", { text: "你" });
  await key(cdp, "Enter", { vk: 13, code: "Enter" });
  await key(cdp, "z", { vk: 90, code: "KeyZ", modifiers: META });
  await sleep(250);
  const saves = await cdp.eval(() => window.__sheetSaves.length);
  check(scope, "typing, IME, Enter and ⌘Z never save", saves === 0, saves);
  const formula = await cdp.eval(() => {
    const el = document.querySelector('[aria-label="编辑栏"]');
    return el ? { readOnly: el.readOnly || el.disabled } : null;
  });
  check(scope, "formula bar is read-only", formula?.readOnly === true, formula);
  const ghost = await hoverGhost(cdp, "D2");
  check(scope, "ghost card is informative only: every decision button disabled", ghost.card && ghost.disabled.length > 0 && ghost.disabled.every(Boolean), ghost);
  await cdp.eval(() => [...document.querySelectorAll("[data-ghost-card] button")].forEach((b) => b.click()));
  await sleep(200);
  const calls = await cdp.eval(() => window.__reviewCalls.length);
  check(scope, "no review decision is sent from a read-only sheet", calls === 0, calls);
}

const profileProcesses = () => {
  try {
    return execFileSync("pgrep", ["-f", chromeProfile], { encoding: "utf8" }).trim();
  } catch {
    return ""; // pgrep exits 1 when nothing matches
  }
};

/**
 * Chrome closed through CDP must exit on its own — the whole process tree (browser + helpers) of the throwaway
 * profile, not just the main process. Anything still alive after the grace period is reported as a failure and then
 * cleaned up precisely (only processes of THIS profile), so a run never leaves Chrome behind.
 */
async function closeChromeAndVerify(cdp) {
  const exited = new Promise((r) => chromeProc.once("exit", () => r(true)));
  try {
    await cdp.send("Browser.close", {}, 10_000);
  } catch {
    /* the socket may close before the reply */
  }
  const mainExited = await Promise.race([exited, sleep(30_000).then(() => false)]);
  // helpers (GPU / network / renderer) tear down after the browser process: on a heavily loaded machine that has
  // been measured past 10 s, so they get 30 s to exit ON THEIR OWN (a real leak never exits; anything still alive
  // after the window fails the check and is then killed below). The time they actually took is reported.
  const t0 = Date.now();
  let left = profileProcesses();
  for (let i = 0; i < 300 && left; i++) {
    await sleep(100);
    left = profileProcesses();
  }
  const tookMs = Date.now() - t0;
  console.log(`[chrome] throwaway-profile processes ${left ? "still alive" : "all exited on their own"} after ${tookMs} ms`);
  check("chrome", "Chrome exits on its own after Browser.close", mainExited);
  check("chrome", "no process of the throwaway profile left behind", left === "", left ? `${left} still alive after ${tookMs} ms` : `all gone after ${tookMs} ms`);
  if (!mainExited) chromeProc.kill("SIGKILL");
  if (left) {
    try {
      execFileSync("pkill", ["-KILL", "-f", chromeProfile]);
    } catch {
      /* already gone */
    }
  }
  chromeProc = null;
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
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.send("Runtime.enable");
  const shots = [];
  for (const [w, h] of SIZES) {
    WIDTH = w;
    HEIGHT = h;
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    for (const theme of ["light", "dark"]) {
      shots.push(await runScenario(cdp, baseUrl, theme));
      await runReadOnlyScenario(cdp, baseUrl, theme);
    }
  }
  shots.splice(0, shots.length, ...shots.filter(Boolean));
  check("all", "no request reached 3pace ports 19300 / 15300", forbiddenHits.length === 0, forbiddenHits);
  await closeChromeAndVerify(cdp);
  for (const r of report) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.scope}] ${r.name}${r.ok ? "" : `  ${JSON.stringify(r.detail)}`}`);
  console.log(`\nfixture served at ${baseUrl} (temp, port ${port}); screenshots:\n  ${shots.join("\n  ")}`);
  console.log(`\n${report.length - failures.length}/${report.length} checks passed`);
  return failures.length === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(err);
  code = 1;
} finally {
  for (const c of cleanups.reverse()) {
    try {
      await c();
    } catch {
      /* ignore */
    }
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(code);
