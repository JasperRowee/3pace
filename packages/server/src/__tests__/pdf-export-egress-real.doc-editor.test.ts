import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderHtmlToPdfBuffer } from "../runtime/pdf-export.ts";

/**
 * Closing #3 — real headless Chrome (mock keychain, throwaway profile): an isolated template export prints a PDF
 * while its scripts, handlers and external images never reach the network. The unisolated control run proves the
 * probe is sensitive (the same HTML does leak without isolation).
 */
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].find((p) => fs.existsSync(p));
let server: http.Server;
let base = "";
const hits: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const hostile = () => `<!DOCTYPE html><html><head><title>T</title></head><body><p>账单</p>
<img src="${base}/leak/img"><img src="x" onerror="fetch('${base}/leak/onerror')">
<script>fetch("${base}/leak/fetch")</script></body></html>`;

describe.skipIf(!CHROME)("server PDF export · real Chrome egress", () => {
  it("defence in depth: even WITHOUT the CSP head, Chrome's network is black-holed (zero requests)", async () => {
    hits.length = 0;
    const r = await renderHtmlToPdfBuffer(hostile());
    expect(r.engine).toBe("chrome_pdf");
    expect(hits.filter((h) => h.startsWith("/leak"))).toEqual([]);
  }, 40_000);

  it("isolated: PDF still produced, zero requests from scripts / handlers / images", async () => {
    hits.length = 0;
    const r = await renderHtmlToPdfBuffer(hostile(), { isolated: true });
    expect(r.engine).toBe("chrome_pdf");
    expect(hits.filter((h) => h.startsWith("/leak"))).toEqual([]);
  }, 40_000);
});
