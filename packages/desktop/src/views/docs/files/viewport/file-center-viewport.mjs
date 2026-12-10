#!/usr/bin/env node
/**
 * Track 9 real-viewport acceptance for the file center. Builds ./index.html (the real DocsCardWall over a mocked
 * app state, 400+ rows) with Vite into a temp dir, serves it on a random 127.0.0.1 port and drives the local
 * Chrome (headless, throwaway profile) over CDP. Requests to 3pace ports 19300 / 15300 are blocked and fail the
 * run; `/api/*` requests are answered by the fixture server with a structured `{ ok: false }`.
 *
 *   node packages/desktop/src/views/docs/files/viewport/file-center-viewport.mjs
 *
 * Checks, light + dark, at 640px (VIEWPORT_WIDTHS overrides):
 *   1. default view is the dense list; virtualised (DOM rows ≪ data rows); row height 36px;
 *   2. the list scrolls horizontally: the last column (状态) can be scrolled into the viewport and stays there,
 *      the header row scrolls with the body;
 *   3. toolbar: every control is reachable (inside the viewport or reachable by the toolbar's own scroll);
 *   4. 新建 menu opens fully inside the viewport, its items are hit-testable, Esc closes it;
 *   5. batch bar: select 3 rows → 移动到文件夹 popover fully inside the viewport and hit-testable;
 *      交叉审计 sends ONE chat message whose `contextCapsules` carry all 3 targets;
 *   6. colours: no Google / Apple / saturated blue in any computed colour of the file center.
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
const WIDTHS = (process.env.VIEWPORT_WIDTHS || "640").split(",").map(Number);
const HEIGHT = 760;
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-viewport-out-"));
fs.mkdirSync(outDir, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-viewport-"));
const failures = [];
const report = [];
const cleanups = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(scope, name, ok, detail) {
  report.push({ scope, name, ok: Boolean(ok), detail });
  if (!ok) failures.push(`${scope} · ${name}`);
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
      alias: [{ find: /^(?:\.\.\/)+state\/AppStateContext(?:\.tsx)?$/, replacement: path.join(here, "appStateMock.ts") }],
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
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml" };
  const apiHits = [];
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (rel.startsWith("/api/")) {
      apiHits.push(rel);
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":false,"error":"viewport fixture"}');
      return;
    }
    const file = path.join(dir, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, apiHits })));
}

async function launchChrome(bin) {
  // shared bounded layer: headless with --use-mock-keychain / --password-store=basic (never the login keychain),
  // bounded discovery / connect / per-command waits, Chrome early-exit detection with its stderr tail
  return launchBoundedChrome({
    bin,
    profileDir: path.join(tmpRoot, "profile"),
    onProcess: (proc) => cleanups.push(() => proc.kill("SIGKILL")),
  });
}

async function click(cdp, selectorOrPoint) {
  const pt =
    typeof selectorOrPoint === "string"
      ? await cdp.eval((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          window.__bring(el);
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, selectorOrPoint)
      : selectorOrPoint;
  if (!pt) throw new Error(`nothing to click: ${selectorOrPoint}`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  }
  await sleep(120);
}

/**
 * In-page helpers. `__bring(el)` scrolls ONLY the element's own scroll containers (overflow auto / scroll, never the
 * page, never an overflow:hidden clip) — so a control the layout pushes off-screen stays unreachable.
 * `__reach(el)`: box fully inside the viewport, its centre hits the element, and it renders on one line.
 */
function reachableInPage() {
  const scrollsX = (el) => ["auto", "scroll"].includes(getComputedStyle(el).overflowX);
  const scrollsY = (el) => ["auto", "scroll"].includes(getComputedStyle(el).overflowY);
  window.__bring = (el) => {
    if (!el) return;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const er = el.getBoundingClientRect();
      const ar = a.getBoundingClientRect();
      if (scrollsX(a) && a.scrollWidth > a.clientWidth) {
        if (er.right > Math.min(ar.right, innerWidth)) a.scrollLeft += er.right - Math.min(ar.right, innerWidth) + 4;
        if (er.left < Math.max(ar.left, 0)) a.scrollLeft -= Math.max(ar.left, 0) - er.left + 4;
      }
      if (scrollsY(a) && a.scrollHeight > a.clientHeight) {
        if (er.bottom > Math.min(ar.bottom, innerHeight)) a.scrollTop += er.bottom - Math.min(ar.bottom, innerHeight) + 4;
        if (er.top < Math.max(ar.top, 0)) a.scrollTop -= Math.max(ar.top, 0) - er.top + 4;
      }
    }
  };
  window.__reach = (el) => {
    if (!el) return { ok: false, why: "missing" };
    const r = el.getBoundingClientRect();
    const inside = r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && r.width > 0 && r.height > 0;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.4;
    const oneLine = el.tagName !== "BUTTON" || [...el.querySelectorAll("span")].every((s) => s.getClientRects().length <= 1 && s.getBoundingClientRect().height <= lh * 1.6);
    return { ok: inside && oneLine && Boolean(hit && (hit === el || el.contains(hit))), inside, oneLine, rect: [r.left, r.top, r.right, r.bottom].map(Math.round), vw: innerWidth, vh: innerHeight };
  };
  window.__pageOverflow = () => {
    const se = document.scrollingElement;
    const clipped = [...document.querySelectorAll("[data-fixture-root] *")]
      // intentional ellipsis truncation is not clipping
      .filter((el) => getComputedStyle(el).overflowX === "hidden" && getComputedStyle(el).textOverflow !== "ellipsis")
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.getBoundingClientRect().height > 0)
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 3).join(".")} ${el.scrollWidth}>${el.clientWidth}`);
    return { pageScrollWidth: se.scrollWidth, vw: innerWidth, pageScrolls: se.scrollWidth > innerWidth + 1, clipped };
  };
  return true;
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

function collectColors(cdp) {
  return cdp.eval(() => {
    const root = document.querySelector("[data-fixture-root]");
    const props = ["color", "backgroundColor", "borderTopColor", "borderBottomColor", "borderLeftColor", "borderRightColor", "fill", "stroke", "boxShadow", "outlineColor"];
    const out = [];
    for (const el of [root, ...root.querySelectorAll("*")].slice(0, 6000)) {
      const cs = getComputedStyle(el);
      const tag = el.tagName.toLowerCase() + (typeof el.className === "string" && el.className ? `.${el.className.split(" ")[0]}` : "");
      for (const p of props) out.push({ el: tag, prop: p, value: cs[p] });
    }
    return out;
  });
}

async function runScenario(cdp, baseUrl, theme, width) {
  const scope = `${theme} ${width}px`;
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/files/viewport/index.html?theme=${theme}` });
  for (let i = 0; i < 150; i++) {
    if (await cdp.eval(() => Boolean(document.querySelector('[role="grid"][aria-label="文件列表"] [data-file-row]')))) break;
    await sleep(100);
  }
  await cdp.eval(() => document.fonts.ready.then(() => true));
  await cdp.eval(reachableInPage);
  const colors = [];

  const ov = await cdp.eval(() => window.__pageOverflow());
  check(scope, "no page-level horizontal overflow and no clipped (overflow:hidden) content", !ov.pageScrolls && ov.clipped.length === 0, ov);

  // 1. default list view, virtualised
  const list = await cdp.eval(() => {
    const grid = document.querySelector('[role="grid"][aria-label="文件列表"]');
    const rows = grid ? grid.querySelectorAll("[data-file-row]") : [];
    return {
      grid: Boolean(grid),
      domRows: rows.length,
      rowCount: Number(grid?.getAttribute("aria-rowcount") ?? 0),
      rowHeight: rows[0] ? Math.round(rows[0].getBoundingClientRect().height) : 0,
      listPressed: document.querySelector('[data-view-mode="list"]')?.getAttribute("aria-pressed"),
    };
  });
  check(scope, "default view is the dense list", list.grid && list.listPressed === "true", list);
  check(scope, `virtualised: ${list.domRows} DOM rows for ${list.rowCount} files, row height ${list.rowHeight}px`, list.rowCount > 400 && list.domRows < 80 && list.rowHeight === 36, list);

  // 2. horizontal scroll of the list (header + body together)
  const h = await cdp.eval(() => {
    const grid = document.querySelector('[role="grid"][aria-label="文件列表"]');
    const scroller = grid.parentElement;
    const before = { sw: scroller.scrollWidth, cw: scroller.clientWidth };
    scroller.scrollLeft = scroller.scrollWidth;
    const header = scroller.querySelector('[role="row"]');
    const status = [...header.querySelectorAll('[role="columnheader"]')].pop();
    const cell = grid.querySelector("[data-file-row] [role=gridcell]:last-child");
    const sr = status.getBoundingClientRect();
    const cr = cell.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    return {
      ...before,
      scrollLeft: scroller.scrollLeft,
      statusLabel: status.textContent,
      statusVisible: sr.left >= box.left - 0.5 && sr.right <= box.right + 0.5 && sr.right <= innerWidth + 0.5,
      cellVisible: cr.left >= box.left - 0.5 && cr.right <= Math.min(box.right, innerWidth) + 0.5,
      aligned: Math.abs(sr.left - cr.left) < 13,
    };
  });
  check(scope, "list scrolls horizontally; last column reachable; header scrolls with the body", (h.sw <= h.cw || h.scrollLeft > 0) && h.statusVisible && h.cellVisible && h.aligned, h);
  await cdp.eval(() => {
    document.querySelector('[role="grid"][aria-label="文件列表"]').parentElement.scrollLeft = 0;
    return true;
  });

  // 3. toolbar controls reachable
  const tb = await cdp.eval(() => {
    const labels = ["上传文件", "挂载代码", "新建", "多选"];
    const buttons = [...document.querySelectorAll("button")];
    const out = {};
    for (const l of labels) {
      const b = buttons.find((x) => x.textContent.trim().startsWith(l));
      if (b) window.__bring(b);
      out[l] = window.__reach(b);
    }
    const search = document.querySelector('input[placeholder^="搜索"]');
    window.__bring(search);
    out.search = window.__reach(search);
    out.list = window.__reach(document.querySelector('[data-view-mode="list"]'));
    out.grid = window.__reach(document.querySelector('[data-view-mode="grid"]'));
    return out;
  });
  const unreachable = Object.entries(tb).filter(([, v]) => !v.ok);
  check(scope, "toolbar: search, view toggle, 多选, 上传, 挂载, 新建 all reachable", unreachable.length === 0, unreachable);

  // 4. 新建 menu
  await click(cdp, await cdp.eval(() => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim().startsWith("新建"));
    window.__bring(b);
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }));
  const menu = await cdp.eval(() => {
    const pop = [...document.querySelectorAll(".tp-popover")].find((p) => p.getBoundingClientRect().width > 0);
    const items = pop ? [...pop.querySelectorAll("button")] : [];
    return { menu: window.__reach(pop), items: items.length, itemsReachable: items.filter((i) => window.__reach(i).ok).length };
  });
  check(scope, `新建 menu fully inside the viewport, ${menu.itemsReachable}/${menu.items} items hit-testable`, menu.menu.ok && menu.items > 0 && menu.itemsReachable === menu.items, menu);
  colors.push(...(await collectColors(cdp)));
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(120);
  check(scope, "Esc closes the 新建 menu", await cdp.eval(() => ![...document.querySelectorAll(".tp-popover")].some((p) => p.getBoundingClientRect().width > 0)));

  // 5. batch bar: select 3 docs, move-to-folder popover, cross-file audit
  await click(cdp, await cdp.eval(() => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim().startsWith("多选"));
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }));
  for (const id of ["doc:doc_3", "doc:doc_6", "doc:doc_7"]) {
    const pt = await cdp.eval((rid) => {
      const row = document.querySelector(`[data-file-row="${rid}"]`);
      const r = row.querySelector("[role=gridcell]").getBoundingClientRect();
      return { x: r.left + 40, y: r.top + r.height / 2 };
    }, id);
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Meta", code: "MetaLeft", modifiers: 4 });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x: pt.x, y: pt.y, button: "left", clickCount: 1, modifiers: 4 });
    }
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Meta", code: "MetaLeft" });
    await sleep(100);
  }
  const selected = await cdp.eval(() => /已选\s*(\d+)/.exec(document.body.textContent)?.[1] ?? "0");
  const ovBatch = await cdp.eval(() => window.__pageOverflow());
  check(scope, "batch bar open: still no page-level horizontal overflow / clipping", !ovBatch.pageScrolls && ovBatch.clipped.length === 0, ovBatch);
  const batchButtons = await cdp.eval(() => {
    const bar = document.querySelector("[data-batch-bar]");
    const out = [];
    for (const b of bar ? bar.querySelectorAll(":scope > button, :scope > div > button, :scope > * button[data-ai-action]") : []) {
      window.__bring(b);
      const r = window.__reach(b);
      if (!r.ok) out.push({ label: b.textContent.trim(), ...r });
    }
    return out;
  });
  check(scope, "every batch-bar action is single-line and reachable", batchButtons.length === 0, batchButtons);
  check(scope, "multi-select shows the batch bar", selected === "3", selected);
  const moveBtn = await cdp.eval(() => {
    const b = [...document.querySelectorAll("[data-batch-folder-popover] > button")][0];
    if (!b) return null;
    window.__bring(b);
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, reach: window.__reach(b) };
  });
  check(scope, "batch 移动到文件夹 button reachable", moveBtn?.reach.ok, moveBtn);
  if (moveBtn) {
    await click(cdp, moveBtn);
    const pop = await cdp.eval(() => {
      const p = document.querySelector("[data-batch-folder-popover] .tp-popover");
      const items = p ? [...p.querySelectorAll("button")] : [];
      return { pop: window.__reach(p), items: items.length, itemsReachable: items.filter((i) => window.__reach(i).ok).length };
    });
    check(scope, `batch folder popover inside the viewport, ${pop.itemsReachable}/${pop.items} items hit-testable`, pop.pop.ok && pop.items > 0 && pop.itemsReachable === pop.items, pop);
    colors.push(...(await collectColors(cdp)));
    await click(cdp, moveBtn);
  }
  const audit = await cdp.eval(() => {
    const b = document.querySelector('[data-ai-action="audit"]');
    window.__bring(b);
    const r = b?.getBoundingClientRect();
    return b ? { x: r.left + r.width / 2, y: r.top + r.height / 2, reach: window.__reach(b) } : null;
  });
  check(scope, "交叉审计 reachable in the batch bar", audit?.reach.ok, audit);
  if (audit) {
    await click(cdp, audit);
    await sleep(300);
    const sent = await cdp.eval(() => window.__sends.at(-1) ?? null);
    const caps = sent?.opts?.contextCapsules ?? [];
    check(
      scope,
      "交叉审计 → one message carrying all 3 structured capsules",
      sent?.threadId === "th_ai" && caps.map((c) => c.targetId).sort().join() === "doc_3,doc_6,doc_7" && caps.every((c) => c.v === 1 && c.editorKind === "file"),
      { threadId: sent?.threadId, targets: caps.map((c) => [c.targetId, c.baseVersionId]) },
    );
  }

  // 6. colours
  colors.push(...(await collectColors(cdp)));
  const blue = colors.filter((c) => isBlue(c.value));
  check(scope, `no blue in ${colors.length} computed colours`, blue.length === 0, blue.slice(0, 8));

  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, `file-center-${theme}-${width}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
  return file;
}

async function main() {
  const bin = chromePath();
  if (!bin) {
    console.error("No Chrome/Chromium found (set CHROME_PATH).");
    return 2;
  }
  const dist = await buildFixture();
  const { server, apiHits } = await serve(dist);
  cleanups.push(() => server.close());
  const { port } = server.address();
  if (FORBIDDEN_PORTS.includes(port)) throw new Error(`refusing reserved port ${port}`);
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
  const shots = [];
  for (const width of WIDTHS) for (const theme of ["light", "dark"]) shots.push(await runScenario(cdp, baseUrl, theme, width));
  check("all", "no request reached 3pace ports 19300 / 15300", forbiddenHits.length === 0, forbiddenHits);
  for (const r of report) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.scope}] ${r.name}${r.ok ? "" : `  ${JSON.stringify(r.detail)}`}`);
  console.log(`\nfixture API stubs hit: ${[...new Set(apiHits)].length} distinct paths (all answered locally)`);
  console.log(`screenshots:\n  ${shots.join("\n  ")}`);
  console.log(`\n${report.length - failures.length}/${report.length} checks passed`);
  return failures.length === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`file-center viewport check aborted: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  code = 1;
} finally {
  for (const c of cleanups.reverse()) {
    try {
      c();
    } catch {
      /* ignore */
    }
  }
  await sleep(300); // let Chrome release its profile
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(code);
