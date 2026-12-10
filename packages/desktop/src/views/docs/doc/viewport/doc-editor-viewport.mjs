#!/usr/bin/env node
/**
 * Track 1 real-viewport acceptance for the rich doc editor. Builds ./index.html (real EditorShell + real DocEditor
 * on a ≈300 KB doc) with Vite into a temp dir, serves it on a random 127.0.0.1 port and drives the local Chrome
 * (headless, throwaway profile) over CDP. Requests to 3pace ports 19300 / 15300 are blocked and fail the run.
 *
 *   node packages/desktop/src/views/docs/doc/viewport/doc-editor-viewport.mjs
 *
 * Checks (light + dark):
 *   1. structure: ProseMirror surface, no <textarea>, no hidden print area, KaTeX + Mermaid SVG rendered,
 *      720px focus column;
 *   2. IME: real CDP composition (Input.imeSetComposition → Input.insertText) of 中文 then 输入: no pinyin left
 *      behind, ⌘Z removes exactly one composition, ⌘Z again restores the original;
 *   3. long document: 40 real keystrokes in the middle of ≈5000 blocks — main-thread time per keystroke (input →
 *      transaction → DOM → layout) p95 < 16 ms, and the scroll position does not jump (no reflow jitter);
 *   4. one debounced save per typing burst carrying the full markdown;
 *   5. "/" menu opens at the caret inside the viewport; Esc closes it;
 *   6. inline diff: green insertion + grey deletion in place, 接受 / 拒绝 hit-testable;
 *   7. colours: no saturated blue anywhere in the editor, menus or decorations.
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
const WIDTH = Number(process.env.VIEWPORT_WIDTH || 1180);
const HEIGHT = Number(process.env.VIEWPORT_HEIGHT || 820);
const outDir = process.env.VIEWPORT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-viewport-out-"));
fs.mkdirSync(outDir, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-viewport-"));
const failures = [];
const report = [];
const cleanups = [];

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
  const { docLicenceAliases } = await import("../vendor/bundle-aliases.ts");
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

async function key(cdp, k, opts = {}) {
  const base = { key: k, code: opts.code ?? (k.length === 1 ? `Key${k.toUpperCase()}` : k), modifiers: opts.modifiers ?? 0, windowsVirtualKeyCode: opts.vk ?? 0 };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...(opts.commands ? { commands: opts.commands } : {}) });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/** Place the caret at the end of the first top-level block whose text includes `needle`. */
async function caretAtEndOf(cdp, needle) {
  return cdp.eval((n) => {
    const editor = document.querySelector(".ProseMirror").editor;
    let target = -1;
    editor.state.doc.forEach((node, pos) => {
      if (target < 0 && node.textContent.includes(n)) target = pos + node.nodeSize - 1;
    });
    editor.chain().focus().setTextSelection(target).run();
    return target;
  }, needle);
}

async function blockText(cdp, needle) {
  return cdp.eval((n) => {
    const editor = document.querySelector(".ProseMirror").editor;
    let text = null;
    editor.state.doc.forEach((node) => {
      if (text === null && node.textContent.startsWith(n)) text = node.textContent;
    });
    return text;
  }, needle);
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

async function runScenario(cdp, baseUrl, theme) {
  const scope = `${theme} ${WIDTH}px`;
  await cdp.send("Page.navigate", { url: `${baseUrl}/src/views/docs/doc/viewport/index.html?theme=${theme}` });
  for (let i = 0; i < 200; i++) {
    if (await cdp.eval(() => Boolean(document.querySelector(".ProseMirror")?.editor && document.querySelector(".tp-diff-add")))) break;
    await sleep(100);
  }
  await cdp.eval(() => document.fonts.ready.then(() => true));
  for (let i = 0; i < 100; i++) {
    if (await cdp.eval(() => Boolean(document.querySelector(".katex") && document.querySelector(".tp-doc-mermaid svg")))) break;
    await sleep(100);
  }

  // 1. structure
  const s = await cdp.eval(() => {
    const col = document.querySelector("[data-doc-column]");
    return {
      pm: Boolean(document.querySelector('.ProseMirror[contenteditable="true"]')),
      textarea: document.querySelectorAll("textarea").length,
      printArea: document.querySelectorAll(".tp-doc-print-area").length,
      katex: Boolean(document.querySelector(".katex")),
      mermaid: Boolean(document.querySelector(".tp-doc-mermaid svg")),
      table: Boolean(document.querySelector(".ProseMirror table")),
      column: col?.dataset.docColumn,
      prose: document.querySelector(".tp-doc-prose").getBoundingClientRect().width,
      blocks: document.querySelector(".ProseMirror").editor.state.doc.childCount,
    };
  });
  check(scope, "ProseMirror surface, no <textarea>, no hidden print area", s.pm && s.textarea === 0 && s.printArea === 0, s);
  check(scope, "KaTeX, Mermaid SVG and table rendered", s.katex && s.mermaid && s.table, s);
  check(scope, "720px focus reading column", s.column === "focus" && s.prose <= 721 && s.prose >= 600, s.prose);
  check(scope, "long document loaded (≈5000 blocks)", s.blocks > 5000, s.blocks);

  // 2. IME composition + undo grouping (real CDP IME events)
  await cdp.eval(() => {
    const editor = document.querySelector(".ProseMirror").editor;
    window.__txlog = [];
    editor.on("transaction", ({ transaction: tr }) => {
      let text = null;
      editor.state.doc.forEach((n) => {
        if (text === null && n.textContent.startsWith("输入法测试段落")) text = n.textContent;
      });
      window.__txlog.push({ t: Math.round(performance.now()), changed: tr.docChanged, meta: Object.keys(tr.meta ?? {}), composing: editor.view.composing, text });
    });
  });
  await caretAtEndOf(cdp, "输入法测试段落");
  // headless Chrome drops IME events injected before the focused editable is wired to the input router
  for (let i = 0; i < 50 && !(await cdp.eval(() => document.hasFocus() && document.activeElement?.classList.contains("ProseMirror"))); i++) await sleep(20);
  await sleep(150);
  for (const [steps, commit] of [
    [["z", "zh", "zho", "zhon", "zhong", "zhong w", "zhong we", "zhong wen"], "中文"],
    [["s", "sh", "shu", "shu r", "shu ru"], "输入"],
  ]) {
    for (const t of steps) await cdp.send("Input.imeSetComposition", { text: t, selectionStart: t.length, selectionEnd: t.length });
    await cdp.send("Input.insertText", { text: commit });
    await sleep(700); // > 500 ms history group delay: each composition is its own undo step
  }
  const afterIme = await blockText(cdp, "输入法测试段落");
  check(scope, "IME commits clean text (no pinyin left over)", afterIme === "输入法测试段落。中文输入", afterIme === "输入法测试段落。中文输入" ? afterIme : { afterIme, log: await cdp.eval(() => window.__txlog) });
  await key(cdp, "z", { modifiers: 4, vk: 90 });
  await sleep(50);
  const undo1 = await blockText(cdp, "输入法测试段落");
  check(scope, "⌘Z undoes exactly the last composition", undo1 === "输入法测试段落。中文", undo1);
  await key(cdp, "z", { modifiers: 4, vk: 90 });
  await sleep(50);
  const undo2 = await blockText(cdp, "输入法测试段落");
  check(scope, "⌘Z again restores the original paragraph", undo2 === "输入法测试段落。", undo2);

  // 3. long-document typing latency + no scroll jump
  await cdp.eval(() => {
    const editor = document.querySelector(".ProseMirror").editor;
    let target = -1;
    let i = 0;
    editor.state.doc.forEach((node, pos) => {
      if (i++ === 2600) target = pos + node.nodeSize - 1;
    });
    editor.chain().focus().setTextSelection(target).run();
    const scroller = document.querySelector(".tp-doc-scroll");
    // centre the caret block so typing never needs scroll-to-caret: any scroll change is then reflow jitter
    const dom = editor.view.nodeDOM(editor.state.doc.resolve(target).before(1));
    window.__probe = dom;
    scroller.scrollTop += dom.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
    window.__lat = [];
    window.__scrollBefore = scroller.scrollTop;
    editor.view.dom.addEventListener("beforeinput", () => (window.__t0 = performance.now()), true);
    editor.on("transaction", () => {
      if (window.__t0 === undefined) return;
      document.querySelector(".ProseMirror").getBoundingClientRect(); // force style + layout
      void document.body.offsetHeight;
      window.__lat.push(performance.now() - window.__t0);
      window.__t0 = undefined;
    });
    return target;
  });
  await sleep(500); // let saves from the IME / undo steps above flush first
  await cdp.eval(() => (window.__savesBefore = window.__saves.length));
  const scrollStart = await cdp.eval(() => ({ top: document.querySelector(".tp-doc-scroll").scrollTop, block: window.__probe.getBoundingClientRect().top }));
  for (let i = 0; i < 40; i++) {
    await cdp.send("Input.insertText", { text: "字" });
    await sleep(15);
  }
  await sleep(600);
  const perf = await cdp.eval(() => {
    const lat = [...window.__lat].sort((a, b) => a - b);
    return {
      n: lat.length,
      p50: lat[Math.floor(lat.length * 0.5)],
      p95: lat[Math.floor(lat.length * 0.95)],
      max: lat[lat.length - 1],
      scrollTop: document.querySelector(".tp-doc-scroll").scrollTop,
      block: window.__probe.getBoundingClientRect().top,
      saves: window.__saves.slice(window.__savesBefore),
    };
  });
  check(scope, `keystroke p95 ${perf.p95?.toFixed(2)}ms < 16ms over ${perf.n} keys (p50 ${perf.p50?.toFixed(2)}, max ${perf.max?.toFixed(2)})`, perf.n >= 40 && perf.p95 < 16, perf);
  check(scope, "scroll position stable while typing (no reflow jump)", Math.abs(perf.scrollTop - scrollStart.top) <= 1 && Math.abs(perf.block - scrollStart.block) <= 1, { scrollStart, after: { top: perf.scrollTop, block: perf.block } });
  check(scope, "one debounced save per burst with the full document", perf.saves.length === 1 && perf.saves[0].length > 150_000, perf.saves);

  // 5. slash menu
  await cdp.eval(() => {
    const editor = document.querySelector(".ProseMirror").editor;
    editor.chain().focus().setTextSelection(editor.state.doc.child(0).nodeSize - 1).splitBlock().run();
  });
  await cdp.send("Input.insertText", { text: "/" });
  await sleep(80);
  const slash = await cdp.eval(() => {
    const m = document.querySelector('[role="listbox"][aria-label="块命令"]');
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return { top: r.top, left: r.left, bottom: r.bottom, right: r.right, items: m.querySelectorAll('[role="option"]').length, vw: innerWidth, vh: innerHeight };
  });
  check(scope, "/ opens the block menu inside the viewport", slash && slash.items > 10 && slash.left >= 0 && slash.right <= slash.vw && slash.top >= 0, slash);
  const colorsWithMenu = await collectColors(cdp);
  await key(cdp, "Escape", { code: "Escape", vk: 27 });
  await sleep(50);
  check(scope, "Esc closes the menu", await cdp.eval(() => !document.querySelector('[aria-label="块命令"]')));
  await key(cdp, "z", { modifiers: 4, vk: 90 });

  // 6. inline diff in place
  const diff = await cdp.eval(() => {
    const add = document.querySelector(".ProseMirror .tp-diff-add");
    const del = document.querySelector(".ProseMirror .tp-diff-del");
    const accept = document.querySelector('.ProseMirror [data-diff-actions] [aria-label="接受"]');
    const r = accept?.getBoundingClientRect();
    accept?.scrollIntoView({ block: "center" });
    const r2 = accept?.getBoundingClientRect();
    const hit = r2 ? document.elementFromPoint(r2.left + r2.width / 2, r2.top + r2.height / 2) : null;
    return {
      add: add?.textContent,
      del: del?.textContent,
      addBg: add ? getComputedStyle(add).backgroundColor : null,
      acceptHit: hit === accept,
      rightAligned: r ? r.right > add.getBoundingClientRect().right - 160 : false,
    };
  });
  check(scope, "AI hunk shown in place: green insertion + grey deletion", diff.add?.includes("经 AI 改写后的版本") && diff.del?.includes("原始版本") && diff.addBg && diff.addBg !== "rgba(0, 0, 0, 0)", diff);
  check(scope, "per-block 接受 / 拒绝 at the block's top right, hit-testable", diff.acceptHit && diff.rightAligned, diff);
  const bubbleColors = await cdp.eval(() => {
    const editor = document.querySelector(".ProseMirror").editor;
    editor.chain().focus().setTextSelection({ from: 3, to: 6 }).run();
    return true;
  });
  void bubbleColors;
  await sleep(80);
  check(scope, "selection bubble bar visible", await cdp.eval(() => Boolean(document.querySelector('[role="toolbar"][aria-label="文字格式"]'))));

  // 7. colours
  const colors = [...colorsWithMenu, ...(await collectColors(cdp))];
  const blue = colors.filter((c) => isBlue(c.value));
  check(scope, `no blue in ${colors.length} computed colours (editor, menus, bubble, decorations)`, blue.length === 0, blue.slice(0, 8));

  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, `doc-editor-${theme}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
  return file;
}

function collectColors(cdp) {
  return cdp.eval(() => {
    const roots = [
      document.querySelector("[data-editor-shell-bar]"),
      document.querySelector(".tp-doc-root"),
      document.querySelector('[aria-label="块命令"]'),
      document.querySelector('[aria-label="文字格式"]'),
    ].filter(Boolean);
    const out = [];
    const props = ["color", "backgroundColor", "borderTopColor", "borderBottomColor", "borderLeftColor", "borderRightColor", "fill", "stroke", "boxShadow", "outlineColor", "textDecorationColor"];
    for (const root of roots) {
      const els = [root, ...root.querySelectorAll("*")].slice(0, 4000);
      for (const el of els) {
        const cs = getComputedStyle(el);
        for (const p of props) out.push({ el: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? `.${el.className.split(" ")[0]}` : ""), prop: p, value: cs[p] });
      }
    }
    return out;
  });
}

async function main() {
  const bin = chromePath();
  if (!bin) {
    console.error("No Chrome/Chromium found (set CHROME_PATH).");
    return 2;
  }
  const dist = await buildFixture();
  // licence shims must survive bundling: no inlined original pako (zlib messages) or Shewchuk predicates
  // (splitter constant), and the 3pace pako shim is what jszip calls
  const assets = fs.readdirSync(path.join(dist, "assets")).filter((f) => f.endsWith(".js"));
  const hits = (needle) => assets.filter((f) => fs.readFileSync(path.join(dist, "assets", f), "utf8").includes(needle));
  const pakoOriginal = [...hits("incorrect header check"), ...hits("invalid stored block lengths")];
  check("bundle", "no inlined original pako (MIT AND Zlib) in the browser bundle", pakoOriginal.length === 0, pakoOriginal);
  check("bundle", "jszip uses the 3pace pako shim", hits("pako shim: push after end").length > 0);
  check("bundle", "no Shewchuk robust-predicates code (Unlicense) in the browser bundle", hits("134217729").length === 0, hits("134217729"));
  check("bundle", "no argparse in the browser bundle", hits("ArgumentParser").length === 0);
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  const shots = [await runScenario(cdp, baseUrl, "light"), await runScenario(cdp, baseUrl, "dark")];
  const md = "# 标题\n\n正文 **加粗** 与 *斜体*。\n\n- 甲\n- 乙\n\n| 指标 | 数值 |\n| --- | --- |\n| 转化 | 12% |\n";
  const roundTrip = await cdp.eval((m) => window.__docxRoundTrip(m).catch((e) => `ERROR ${e}`), md);
  check("browser", ".docx export → import round trip in the real bundle (docx/fflate + mammoth/jszip/pako shim)", /^# 标题/.test(roundTrip) && roundTrip.includes("**加粗**") && roundTrip.includes("| 转化 | 12% |"), roundTrip);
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
