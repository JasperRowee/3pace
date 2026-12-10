#!/usr/bin/env node
/**
 * Track 4 real-viewport acceptance for the board. Builds ./index.html (real EditorShell + real BoardEditor with the
 * Excalidraw kernel on a 300-node legacy board + one pending AI ghost proposal) with Vite into a temp dir, serves it
 * on a random 127.0.0.1 port and drives the local Chrome (headless, throwaway profile, mock keychain) over CDP.
 * Requests to 3pace ports 19300 / 15300 or to any non-loopback host fail the run.
 *
 *   node packages/desktop/src/views/docs/board/viewport/board-viewport.mjs
 *
 * Checks (light + dark): 44px shell bar with the board tools and no kernel toolbar / undo; kernel canvas mounted;
 * monochrome kernel colours (no blue / violet); ghost layer listed and 落图 posts a decision; 添加节点 and a drawn
 * rectangle save through the legacy-compatible projection (seed connections intact); Mermaid → board; SVG / PNG
 * export; pan frame time on the 300-node board; no font files bundled from the kernel; no external requests.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "../../../../..");
const FORBIDDEN_PORTS = [19300, 15300];
const WIDTH = Number(process.env.VIEWPORT_WIDTH || 1280);
const HEIGHT = Number(process.env.VIEWPORT_HEIGHT || 820);
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-board-viewport-out-"));
fs.mkdirSync(outDir, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-board-viewport-"));
const failures = [];
const report = [];
const cleanups = [];
const pageErrors = [];

function check(scope, name, ok, detail) {
  report.push({ scope, name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
  if (!ok) failures.push(`${scope} · ${name}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`);
}

function chromePath() {
  return [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"]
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
      alias: [
        { find: /^(?:\.\.\/)+state\/AppStateContext(?:\.tsx)?$/, replacement: path.join(here, "appStateMock.ts") },
        { find: /^(?:\.\.\/)+lib\/docVaultApi(?:\.ts)?$/, replacement: path.join(here, "docVaultApiMock.ts") },
      ],
    },
    build: { outDir: dist, emptyOutDir: true, sourcemap: false, minify: true, chunkSizeWarningLimit: 100000, rollupOptions: { input: path.join(here, "index.html") } },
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
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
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
  const proc = spawn(
    bin,
    ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: "ignore" },
  );
  cleanups.push(async () => {
    // wait for Chrome to exit before its profile directory is removed (avoids ENOTEMPTY)
    const exited = new Promise((r) => proc.once("exit", r));
    proc.kill("SIGKILL");
    await Promise.race([exited, sleep(5000)]);
  });
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 300 && !fs.existsSync(portFile); i++) await sleep(100);
  const [port] = fs.readFileSync(portFile, "utf8").split("\n");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  return Cdp.connect(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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


const btn = (label) => `[...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(${JSON.stringify(label)}))`;

async function click(cdp, label) {
  const ok = await cdp.eval(new Function(`const b = ${btn(label)}; if (!b) return false; b.click(); return true;`));
  if (!ok) {
    const labels = await cdp.eval(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent).slice(0, 60));
    throw new Error(`button not found: ${label} · buttons: ${JSON.stringify(labels)}`);
  }
}

async function mouse(cdp, type, x, y, extra = {}) {
  await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "mouse", ...extra });
}

async function waitFor(cdp, fn, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (await cdp.eval(fn)) return true;
    await sleep(100);
  }
  return false;
}

const lastSave = (cdp) => cdp.eval(() => { const s = window.__saves.at(-1); return s ? s.boardNodes : null; });

async function runScenario(cdp, baseUrl, theme) {
  const scope = `${theme} ${WIDTH}px`;
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/board/viewport/index.html?theme=${theme}` });
  const mounted = await waitFor(cdp, () => Boolean(document.querySelector(".tp-board .excalidraw canvas.interactive") || document.querySelectorAll(".tp-board .excalidraw canvas").length >= 2));
  check(scope, "Excalidraw kernel canvas mounted (lazy)", mounted);
  await sleep(600);

  // 1. shell bar + chrome
  const s = await cdp.eval(() => {
    const bar = document.querySelector("[data-editor-shell-bar]");
    const tools = bar?.querySelector("[data-editor-shell-tools]")?.textContent ?? "";
    const visible = (sel) => [...document.querySelectorAll(sel)].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none"; });
    return {
      barHeight: bar ? getComputedStyle(bar).height : null,
      addNode: tools.includes("添加节点"),
      kernelToolbar: visible(".tp-board .App-toolbar"),
      kernelUndo: visible(".tp-board .undo-redo-buttons"),
      kernelMenu: visible(".tp-board .main-menu-trigger"),
      bars: document.querySelectorAll("[data-editor-shell-bar]").length,
    };
  });
  check(scope, "one 44px shell bar with 添加节点; kernel toolbar / undo / menu hidden", s.barHeight === "44px" && s.addNode && !s.kernelToolbar && !s.kernelUndo && !s.kernelMenu && s.bars === 1, s);

  // 2. colours: kernel primary / selection follow the monochrome tokens
  const colours = await cdp.eval(() => {
    const root = document.querySelector(".tp-board .excalidraw");
    const cs = getComputedStyle(root);
    const probe = document.createElement("div");
    root.appendChild(probe);
    const out = {};
    for (const v of ["--color-primary", "--color-selection", "--color-primary-light", "--select-highlight-color", "--color-surface-primary-container"]) {
      probe.style.color = `var(${v})`;
      out[v] = getComputedStyle(probe).color;
    }
    probe.remove();
    out.raw = cs.getPropertyValue("--color-selection").trim();
    return out;
  });
  const violetOrBlue = Object.entries(colours).filter(([k, v]) => k !== "raw" && (isBlue(v) || /rgb\(\s*(105|168|91|74)\s*,\s*(101|165|87|71)\s*,\s*(219|255|209|177)/.test(v)));
  check(scope, "kernel colours are monochrome (no blue / Excalidraw violet)", violetOrBlue.length === 0, colours);

  // 3. ghost layer
  const ghost = await cdp.eval(() => document.querySelector("[data-board-ghost-layer]")?.textContent ?? "");
  check(scope, "AI ghost proposal listed with 落图 / 拒绝", ghost.includes("加一层缓存") && ghost.includes("落图") && ghost.includes("拒绝"), ghost);
  await click(cdp, "落图");
  await sleep(200);
  const decision = await cdp.eval(() => window.__decisions.at(-1));
  check(scope, "落图 posts {decision: accept, hunkIds} to the board review route", decision && /\/api\/docs\/doc_board_vp\/board\/reviews\/rev_vp$/.test(decision.url) && decision.body.decision === "accept" && decision.body.hunkIds?.length === 1, decision);

  // 4. 添加节点 → save keeps the legacy projection
  const saves0 = await cdp.eval(() => window.__saves.length);
  await click(cdp, "添加节点");
  await waitFor(cdp, new Function(`return window.__saves.length > ${saves0}`), 30);
  let nodes = await lastSave(cdp);
  const added = nodes?.find((n) => /^node_/.test(n.id));
  const seed0 = nodes?.find((n) => n.id === "n_0");
  const ghostSaved = nodes?.some((n) => n.el?.customData?.ghost);
  check(scope, "添加节点 saves a labelled node; seed node keeps label + connections; ghosts never saved", added?.label?.startsWith("新节点") && seed0?.label === "网关" && seed0?.connectToIds?.includes("n_1") && !ghostSaved, { added, seed0: seed0 && { label: seed0.label, connectToIds: seed0.connectToIds }, ghostSaved });

  // 5. draw a rectangle with the mouse
  await click(cdp, "矩形");
  const saves1 = await cdp.eval(() => window.__saves.length);
  await mouse(cdp, "mouseMoved", 700, 600, { buttons: 0 });
  await mouse(cdp, "mousePressed", 700, 600);
  for (let i = 1; i <= 8; i++) await mouse(cdp, "mouseMoved", 700 + i * 15, 600 + i * 8);
  await mouse(cdp, "mouseReleased", 820, 664);
  await waitFor(cdp, new Function(`return window.__saves.length > ${saves1}`), 30);
  nodes = await lastSave(cdp);
  const drawn = nodes?.filter((n) => n.el?.type === "rectangle" && !/^n_|^node_/.test(n.id)) ?? [];
  check(scope, "a rectangle drawn with the mouse is saved", drawn.length >= 1, drawn.map((n) => ({ id: n.id, w: n.w, h: n.h })));
  await click(cdp, "选择");

  // 6. undo from the shell bar reverts the drawn rectangle
  const saves2 = await cdp.eval(() => window.__saves.length);
  const undid = await cdp.eval(() => { const b = document.querySelector('[data-editor-shell-bar] button[aria-label^="撤销"]'); if (!b || b.disabled) return false; b.click(); return true; });
  await waitFor(cdp, new Function(`return window.__saves.length > ${saves2}`), 30);
  nodes = await lastSave(cdp);
  const after = nodes?.filter((n) => drawn.some((d) => d.id === n.id)) ?? [];
  check(scope, "shell 撤销 drives the kernel history (drawn rectangle undone)", undid && after.length === 0, { undid, left: after.length });

  // 7. Mermaid → board
  await click(cdp, "Mermaid");
  await cdp.eval(() => {
    const ta = document.querySelector('textarea[aria-label="Mermaid 源码"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, "flowchart LR\n  U[用户] --> G[网关服务]\n  G --> D[(数据库)]");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  });
  const saves3 = await cdp.eval(() => window.__saves.length);
  await click(cdp, "转为白板");
  await waitFor(cdp, new Function(`return window.__saves.length > ${saves3}`), 80);
  nodes = await lastSave(cdp);
  const mm = nodes?.filter((n) => /^mm_/.test(n.id)) ?? [];
  const mmLabels = mm.map((n) => n.label).filter(Boolean);
  check(scope, "Mermaid flowchart → board nodes and arrows (monochrome, system font)", mmLabels.includes("用户") && mmLabels.includes("网关服务") && mm.some((n) => n.el?.type === "arrow") && mm.every((n) => n.el?.strokeColor === "#0d0d0d") && mm.filter((n) => n.el?.type === "text").every((n) => n.el.fontFamily === 2), { labels: mmLabels, count: mm.length });

  // 8. export SVG + PNG
  await click(cdp, "导出");
  await click(cdp, "导出 SVG");
  await waitFor(cdp, () => window.__downloads.some((d) => d.type.includes("svg") && d.text), 50);
  await click(cdp, "导出");
  await click(cdp, "导出 PNG");
  await waitFor(cdp, () => window.__downloads.some((d) => d.type === "image/png"), 80);
  const dl = await cdp.eval(() => window.__downloads.map((d) => ({ type: d.type, size: d.size, svg: d.text ? { hasSvg: d.text.startsWith("<svg"), hasLabel: d.text.includes("网关"), ghost: d.text.includes("缓存层") } : null })));
  const svg = dl.find((d) => d.svg);
  const png = dl.find((d) => d.type === "image/png");
  check(scope, "SVG export (vector, labels, no ghosts) and 3× PNG export", svg?.svg?.hasSvg && svg.svg.hasLabel && !svg.svg.ghost && png?.size > 50_000, dl);
  await cdp.eval(() => { window.__downloads.length = 0; return true; });

  // 9. pan frame time on the 300-node board (fitted: every node on screen)
  await click(cdp, "适应画布");
  await sleep(900);
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, `board-${theme}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
  const frames = await cdp.eval(() => { window.__frames = []; let last = performance.now(); let on = true; const tick = (t) => { window.__frames.push(t - last); last = t; if (on) requestAnimationFrame(tick); }; requestAnimationFrame(tick); window.__stopFrames = () => { on = false; }; return true; });
  void frames;
  for (let i = 0; i < 60; i++) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 640, y: 420, deltaX: 18, deltaY: 12, pointerType: "mouse" });
    await sleep(16);
  }
  const ft = await cdp.eval(() => { window.__stopFrames(); const f = window.__frames.slice(5).sort((a, b) => a - b); return { n: f.length, p50: f[Math.floor(f.length * 0.5)], p95: f[Math.floor(f.length * 0.95)] }; });
  check(scope, "pan on a fitted 300-node board: frame p95 ≤ 34 ms (headless, no GPU)", ft.n > 20 && ft.p95 <= 34, ft);
  console.log(`INFO  [${scope}] pan frames n=${ft.n} p50=${ft.p50?.toFixed(1)}ms p95=${ft.p95?.toFixed(1)}ms`);

  // 10. external changes the version/nonce key cannot see must still reach the canvas (real kernel, real exports)
  const exportCanvas = async () => {
    await cdp.eval(() => { window.__downloads.length = 0; return true; });
    await click(cdp, "导出");
    await click(cdp, "导出 SVG");
    await waitFor(cdp, () => window.__downloads.some((d) => d.type.includes("svg") && d.text), 50);
    await click(cdp, "导出");
    await click(cdp, "导出 PNG");
    await waitFor(cdp, () => window.__downloads.some((d) => d.type === "image/png" && d.sha), 80);
    return cdp.eval(() => ({ svg: window.__downloads.find((d) => d.text)?.text ?? "", pngSha: window.__downloads.find((d) => d.sha)?.sha ?? "" }));
  };
  await waitFor(cdp, () => !document.body.innerText.includes("保存中"), 50);
  await sleep(900); // past the save debounce: the canvas equals its last save
  // baseline: the server doc becomes exactly that save (kernel-assigned indices, no index-less fixture ghosts), so
  // the canvas and the doc agree on every (id, version, versionNonce, index) before the conflicting push
  await cdp.eval(() => { window.__vp.push(window.__saves.at(-1).boardNodes); return true; });
  await sleep(700);
  // 10a. same id / version / versionNonce / index, only x differs: the server keeps the lower-JSON copy
  const conflict = await cdp.eval(async () => {
    const vp = window.__vp;
    const mine = window.__saves.at(-1).boardNodes;
    const els = vp.els(mine);
    const target = els.find((e) => e.id === "n_5");
    for (const dx of [-10, 10, -1, 1, -100, 100]) {
      const theirs = vp.nodes(els.map((e) => (e.id === "n_5" ? { ...e, x: e.x + dx } : e)));
      const merged = vp.merge(theirs, mine);
      const won = vp.els(merged).find((e) => e.id === "n_5");
      if (won.x !== target.x) {
        const same = won.version === target.version && won.versionNonce === target.versionNonce && won.index === target.index;
        const saves = window.__saves.length;
        const [refServer, refMine] = await Promise.all([vp.referenceExport(merged), vp.referenceExport(mine)]);
        window.__vpServer = merged;
        vp.push(merged);
        return { same, mineX: target.x, serverX: won.x, refServer, refMine, saves };
      }
    }
    return null;
  });
  await sleep(700);
  const afterConflict = await exportCanvas();
  const savesAfterConflict = await cdp.eval(() => window.__saves.length);
  check(
    scope,
    "same version + nonce + index, server content tie-break → canvas SVG / PNG export equal the server scene",
    conflict && conflict.same && conflict.refServer.svg !== conflict.refMine.svg && afterConflict.svg === conflict.refServer.svg && afterConflict.pngSha === conflict.refServer.pngSha,
    conflict && { mineX: conflict.mineX, serverX: conflict.serverX, svgEqual: afterConflict.svg === conflict.refServer.svg, pngEqual: afterConflict.pngSha === conflict.refServer.pngSha, svgWasMine: afterConflict.svg === conflict.refMine.svg },
  );
  check(scope, "the external content change does not echo a save", conflict && savesAfterConflict === conflict.saves, { before: conflict?.saves, after: savesAfterConflict });
  // 10a'. same id / version / versionNonce / index, ONLY the Rough.js seed differs (different strokes)
  const seedTie = await cdp.eval(async () => {
    const vp = window.__vp;
    const mine = window.__vpServer;
    const els = vp.els(mine);
    const target = els.find((e) => e.id === "n_7");
    for (const d of [1, 2, 3, 7, 11, 1e6, 2e9]) {
      const seed = ((target.seed + d) % 2147483646) + 1;
      const theirs = vp.nodes(els.map((e) => (e.id === "n_7" ? { ...e, seed } : e)));
      const merged = vp.merge(theirs, mine);
      const won = vp.els(merged).find((e) => e.id === "n_7");
      if (won.seed === target.seed) continue;
      const onlySeed = Object.keys({ ...won, ...target }).every((k) => k === "seed" || JSON.stringify(won[k]) === JSON.stringify(target[k]));
      const saves = window.__saves.length;
      const [refServer, refMine] = await Promise.all([vp.referenceExport(merged), vp.referenceExport(mine)]);
      window.__vpServer = merged;
      vp.push(merged);
      return { onlySeed, mineSeed: target.seed, serverSeed: won.seed, refServer, refMine, saves };
    }
    return null;
  });
  await sleep(700);
  const afterSeed = await exportCanvas();
  const savesAfterSeed = await cdp.eval(() => window.__saves.length);
  check(
    scope,
    "same version + nonce + index, only the seed differs → canvas SVG / PNG export equal the server scene",
    seedTie && seedTie.onlySeed && seedTie.refServer.svg !== seedTie.refMine.svg && afterSeed.svg === seedTie.refServer.svg && afterSeed.pngSha === seedTie.refServer.pngSha && savesAfterSeed === seedTie.saves,
    seedTie && { onlySeed: seedTie.onlySeed, svgEqual: afterSeed.svg === seedTie.refServer.svg, pngEqual: afterSeed.pngSha === seedTie.refServer.pngSha, svgWasMine: afterSeed.svg === seedTie.refMine.svg, refsDiffer: seedTie.refServer.svg !== seedTie.refMine.svg, saves: [seedTie.saves, savesAfterSeed] },
  );
  // 10c. a freedraw stroke whose copies differ ONLY in pressures (same id / version / nonce / index)
  const penBase = await cdp.eval(async () => {
    const vp = window.__vp;
    const els = vp.els(window.__vpServer);
    const anchor = els.find((e) => e.id === "n_9");
    const pen = {
      id: "pen_vp", type: "freedraw", x: anchor.x, y: anchor.y + 70, width: 120, height: 30, angle: 0,
      strokeColor: anchor.strokeColor, backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 4, strokeStyle: "solid",
      roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 4242, version: 3, versionNonce: 777,
      isDeleted: false, updated: 1, boundElements: null, link: null, locked: false,
      points: Array.from({ length: 24 }, (_, i) => [i * 5, Math.round(Math.sin(i / 3) * 12)]),
      pressures: Array.from({ length: 24 }, () => 0.5), simulatePressure: false,
    };
    const server = vp.nodes([...els, pen]);
    window.__vpServer = server;
    vp.push(server);
    return vp.els(server).some((e) => e.id === "pen_vp" && e.type === "freedraw");
  });
  await sleep(900);
  const pressureTie = await cdp.eval(async () => {
    const vp = window.__vp;
    const mine = window.__vpServer;
    const els = vp.els(mine);
    const target = els.find((e) => e.id === "pen_vp");
    if (!target) return null;
    for (const pattern of [(i) => 0.1 + (i % 6) * 0.15, (i) => 1 - (i % 5) * 0.18, (i) => (i % 2 ? 0.05 : 0.95)]) {
      const theirs = vp.nodes(els.map((e) => (e.id === "pen_vp" ? { ...e, pressures: e.pressures.map((_, i) => Math.round(pattern(i) * 100) / 100) } : e)));
      const merged = vp.merge(theirs, mine);
      const won = vp.els(merged).find((e) => e.id === "pen_vp");
      if (JSON.stringify(won.pressures) === JSON.stringify(target.pressures)) continue;
      const onlyPressure = Object.keys({ ...won, ...target }).every((k) => k === "pressures" || JSON.stringify(won[k]) === JSON.stringify(target[k]));
      const [refServer, refMine] = await Promise.all([vp.referenceExport(merged), vp.referenceExport(mine)]);
      window.__vpServer = merged;
      vp.push(merged);
      return { onlyPressure, refServer, refMine };
    }
    return null;
  });
  await sleep(700);
  const afterPressure = await exportCanvas();
  check(
    scope,
    "freedraw copies differing only in pressures: canvas SVG / PNG export equal the server scene",
    penBase && pressureTie && pressureTie.onlyPressure && pressureTie.refServer.svg !== pressureTie.refMine.svg && afterPressure.svg === pressureTie.refServer.svg && afterPressure.pngSha === pressureTie.refServer.pngSha,
    { penBase, ...(pressureTie ? { onlyPressure: pressureTie.onlyPressure, refsDiffer: pressureTie.refServer.svg !== pressureTie.refMine.svg, svgEqual: afterPressure.svg === pressureTie.refServer.svg, pngEqual: afterPressure.pngSha === pressureTie.refServer.pngSha, svgWasMine: afterPressure.svg === pressureTie.refMine.svg } : { pressureTie: null }) },
  );

  // 10d. the server keeps another copy of n_10 (content tie) the desktop has not seen yet; the desktop edits a
  // DIFFERENT element from its old view and saves: the server merge keeps its n_10, and once that result comes back
  // the canvas and its exports equal it
  const race = await cdp.eval(async () => {
    const vp = window.__vp;
    const mine = window.__vpServer;
    const els = vp.els(mine);
    const target = els.find((e) => e.id === "n_10");
    for (const dx of [-10, 10, -1, 1, -100, 100]) {
      const merged = vp.merge(vp.nodes(els.map((e) => (e.id === "n_10" ? { ...e, x: e.x + dx } : e))), mine);
      const won = vp.els(merged).find((e) => e.id === "n_10");
      if (won.x === target.x) continue;
      window.__vpServerAhead = merged; // server state the canvas has NOT received
      return { mineX: target.x, serverX: won.x, saves: window.__saves.length };
    }
    return null;
  });
  await click(cdp, "适应画布"); // the new node lands inside the content bounds (keeps the 3× PNG within canvas limits)
  await sleep(700);
  await click(cdp, "添加节点"); // an edit of another element on the stale canvas
  await waitFor(cdp, new Function(`return window.__saves.length > ${race?.saves ?? 0}`), 40);
  await sleep(300);
  const settled = await cdp.eval(async () => {
    const vp = window.__vp;
    const save = window.__saves.at(-1);
    const savedX = vp.els(save.boardNodes).find((e) => e.id === "n_10")?.x;
    const result = vp.clientSave(window.__vpServerAhead, save.boardNodes, save.boardBase ?? null);
    const resX = vp.els(result).find((e) => e.id === "n_10")?.x;
    const ahead = new Set(vp.els(window.__vpServerAhead).map((e) => e.id));
    const added = vp.els(result).some((e) => !ahead.has(e.id));
    const ref = await vp.referenceExport(result);
    window.__vpServer = result;
    vp.push(result);
    return { savedX, resX, added, hasBase: Boolean(save.boardBase), ref };
  });
  await sleep(700);
  const afterRace = await exportCanvas();
  check(
    scope,
    "a save of another element from a stale view keeps the server's copy; canvas SVG / PNG export equal the merged result",
    race && settled.hasBase && settled.savedX === race.mineX && settled.resX === race.serverX && settled.added && afterRace.svg === settled.ref.svg && afterRace.pngSha === settled.ref.pngSha,
    race && { ...race, savedX: settled.savedX, resX: settled.resX, added: settled.added, hasBase: settled.hasBase, svgEqual: afterRace.svg === settled.ref.svg, pngEqual: afterRace.pngSha === settled.ref.pngSha },
  );
  // 10b. pure layer-order change: same ids / versions / nonces, n_6 (+ label) moved below n_5
  const reorder = await cdp.eval(async () => {
    const vp = window.__vp;
    const before = window.__vpServer;
    const els = vp.layerOrder(vp.els(before));
    const idx = els.map((e) => e.index);
    const moving = els.filter((e) => e.id === "n_6" || e.id === "n_6__label");
    const rest = els.filter((e) => !moving.includes(e));
    const at = rest.findIndex((e) => e.id === "n_5");
    const order = [...rest.slice(0, at), ...moving, ...rest.slice(at)].map((e, i) => ({ ...e, index: idx[i] }));
    const server = vp.nodes(order);
    const sig = (n) => vp.els(n).map((e) => `${e.id}:${e.version}:${e.versionNonce}`).sort().join("|");
    const pureOrder = sig(server) === sig(before) && vp.els(server).map((e) => e.id).join() !== vp.layerOrder(vp.els(before)).map((e) => e.id).join();
    const [refServer, refBefore] = await Promise.all([vp.referenceExport(server), vp.referenceExport(before)]);
    const saves = window.__saves.length;
    vp.push(server);
    return { pureOrder, moved: moving.length, refServer, refBefore, saves };
  });
  await sleep(700);
  const afterReorder = await exportCanvas();
  const savesAfterReorder = await cdp.eval(() => window.__saves.length);
  check(
    scope,
    "pure layer-order change → canvas SVG / PNG export equal the server scene (order included)",
    reorder.pureOrder && reorder.moved === 2 && reorder.refServer.svg !== reorder.refBefore.svg && afterReorder.svg === reorder.refServer.svg && afterReorder.pngSha === reorder.refServer.pngSha,
    { pureOrder: reorder.pureOrder, svgEqual: afterReorder.svg === reorder.refServer.svg, pngEqual: afterReorder.pngSha === reorder.refServer.pngSha, svgWasBefore: afterReorder.svg === reorder.refBefore.svg, saves: [reorder.saves, savesAfterReorder] },
  );
  await cdp.eval(() => { window.__downloads.length = 0; return true; });
  return file;
}

async function main() {
  const bin = chromePath();
  if (!bin) {
    console.error("No Chrome/Chromium found (set CHROME_PATH).");
    return 2;
  }
  const dist = await buildFixture();
  const assets = fs.readdirSync(path.join(dist, "assets"));
  check("bundle", "no kernel font files bundled (Excalidraw @font-face stripped)", !assets.some((f) => /^(Assistant|Excalifont|Virgil|Cascadia|Nunito|Lilita|ComicShanns|Xiaolai)/i.test(f)), assets.filter((f) => /\.woff2?$/.test(f)));
  const js = assets.filter((f) => f.endsWith(".js"));
  const hits = (needle) => js.filter((f) => fs.readFileSync(path.join(dist, "assets", f), "utf8").includes(needle));
  check("bundle", "no inlined original pako (Zlib) in the board bundle", hits("incorrect header check").length === 0 && hits("invalid stored block lengths").length === 0);
  const server = await serve(dist);
  cleanups.push(() => server.close());
  const { port } = server.address();
  if (FORBIDDEN_PORTS.includes(port)) throw new Error(`refusing to use reserved port ${port}`);
  const baseUrl = `http://127.0.0.1:${port}`;
  const cdp = await launchChrome(bin);
  const forbiddenHits = [];
  const externalHits = [];
  cdp.on((msg) => {
    if (msg.method === "Runtime.exceptionThrown") pageErrors.push(msg.params.exceptionDetails?.exception?.description?.slice(0, 600) ?? msg.params.exceptionDetails?.text);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") pageErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 600));
    if (msg.method === "Network.requestWillBeSent") {
      const u = msg.params.request.url;
      if (FORBIDDEN_PORTS.some((p) => u.includes(`:${p}`))) forbiddenHits.push(u);
      if (/^https?:/.test(u) && !u.startsWith(baseUrl)) externalHits.push(u);
    }
  });
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: [...FORBIDDEN_PORTS.flatMap((p) => [`*://127.0.0.1:${p}/*`, `*://localhost:${p}/*`]), "*esm.sh*", "*unpkg.com*", "*jsdelivr*"] });
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  const shots = [await runScenario(cdp, baseUrl, "light"), await runScenario(cdp, baseUrl, "dark")];
  check("all", "no request reached 3pace ports 19300 / 15300", forbiddenHits.length === 0, forbiddenHits);
  check("all", "no external request (fonts / CDN)", externalHits.length === 0, [...new Set(externalHits)].slice(0, 10));
  for (const r of report) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.scope}] ${r.name}${r.ok ? "" : `  ${JSON.stringify(r.detail)}`}`);
  console.log(`\nfixture served at ${baseUrl} (temp, port ${port}); screenshots:\n  ${shots.join("\n  ")}`);
  console.log(`\n${report.length - failures.length}/${report.length} checks passed`);
  return failures.length === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  for (const r of report) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.scope}] ${r.name}${r.ok ? "" : `  ${JSON.stringify(r.detail)}`}`);
  console.error("page errors:", pageErrors.slice(0, 8));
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
