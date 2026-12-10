// @vitest-environment node
/**
 * Real-browser proof that the preview wrapper (CSP frame-src 'none') stops self-navigation *before* any request leaves the
 * sandbox. Opt-in (THREE_PACE_REAL_CHROME_TEST=1) because it spawns headless Chrome.
 * A control frame without the wrapper must leak, proving the probe can actually observe a navigation.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPreviewSrcDoc, PREVIEW_SANDBOX, wrapPreviewDocument } from "./sandboxDocument.ts";

const CHROME_CANDIDATES = [
  process.env.THREE_PACE_CHROME_PATH ?? "",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
const chrome = process.env.THREE_PACE_REAL_CHROME_TEST === "1" ? CHROME_CANDIDATES.find((p) => p && fs.existsSync(p)) : undefined;


describe("code-ide preview navigation lock in real Chrome", () => {
  it.skipIf(!chrome)("no navigation request reaches the network; the unlocked control frame does", async () => {
    const hits: string[] = [];
    let page = "";
    const server = http.createServer((req, res) => {
      const url = req.url ?? "";
      if (url === "/page") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(page);
        return;
      }
      if (url !== "/favicon.ico") hits.push(url);
      res.end("leaked");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "code-ide-navlock-"));
    try {
      const w = (doc: string) => wrapPreviewDocument(doc, "c");
      const frames = {
        js: w(buildPreviewSrcDoc({ kind: "script", js: `setTimeout(function(){ location.href = "${base}/leak-js"; }, 50);` }, "c")),
        link: w(
          buildPreviewSrcDoc(
            { kind: "html", html: `<a id="a" href="${base}/leak-link">go</a><script>setTimeout(function(){ document.getElementById("a").click(); }, 50);</script>` },
            "c",
          ),
        ),
        meta: w(
          buildPreviewSrcDoc(
            {
              kind: "script",
              js: `var m = document.createElement("meta"); m.httpEquiv = "refresh"; m.content = "0;url=${base}/leak-meta"; document.head.appendChild(m);`,
            },
            "c",
          ),
        ),
        assign: w(buildPreviewSrcDoc({ kind: "script", js: `setTimeout(function(){ location.assign("${base}/leak-assign"); }, 80);` }, "c")),
        staticMeta: w(buildPreviewSrcDoc({ kind: "html", html: `<p>x</p><script>document.write('<meta http-equiv="refresh" content="0;url=${base}/leak-write">')</script>` }, "c")),
        // control: same navigation, no wrapper → must reach the server
        control: buildPreviewSrcDoc({ kind: "script", js: `setTimeout(function(){ location.href = "${base}/control"; }, 50);` }, "c"),
      };
      page = `<!DOCTYPE html><html><body><script>
var frames = ${JSON.stringify(frames).replace(/</g, "\\u003c")};
Object.keys(frames).forEach(function (k) {
  var f = document.createElement("iframe");
  f.setAttribute("sandbox", ${JSON.stringify(PREVIEW_SANDBOX)});
  f.srcdoc = frames[k];
  document.body.appendChild(f);
});
</script></body></html>`;
      await new Promise<void>((resolve) => {
        const child = spawn(
          chrome!,
          ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic", `--user-data-dir=${path.join(tmp, "profile")}`, "--virtual-time-budget=5000", "--dump-dom", `${base}/page`],
          { stdio: "ignore" },
        );
        const kill = setTimeout(() => child.kill("SIGKILL"), 30_000);
        child.on("exit", () => {
          clearTimeout(kill);
          resolve();
        });
      });
      // control proves navigations are observable in this setup
      expect(hits).toContain("/control");
      expect(hits.filter((h) => h.startsWith("/leak"))).toEqual([]);
    } finally {
      server.close();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 60_000);
});
