import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { detectHeadlessChromePath } from "./pdf-template-render.ts";

const realChrome = process.env.THREE_PACE_REAL_CHROME_TEST === "1" && Boolean(detectHeadlessChromePath());

describe.skipIf(!realChrome)("pdf_template export entry · real Chrome through /api/docs/:id/export-pdf", () => {
  let dataDir: string;
  let srv: RunningThreePaceServer;
  let beacon: http.Server;
  const hits: string[] = [];

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-export-route-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    beacon = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.end("x");
    });
    await new Promise<void>((r) => beacon.listen(0, "127.0.0.1", () => r()));
  });
  afterEach(async () => {
    await srv.close();
    await new Promise<void>((r) => beacon.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("renders a vector PDF from RAW (not client-hardened) HTML; the server cleans it and the page cannot reach the network", async () => {
    const port = (beacon.address() as { port: number }).port;
    const b = `http://127.0.0.1:${port}`;
    const raw = `<!DOCTYPE html><html><head><title>合同</title><style>@page{size:A4;margin:0}</style></head><body>
<h1>采购合同 ACME</h1>
<img src="${b}/img"><div style="background:url(${b}/css)">bg</div>
<script>fetch("${b}/script")</script><img src="x" onerror="fetch('${b}/handler')">
</body></html>`;
    const html = raw; // untrusted request body: the server is the trust boundary
    const doc = srv.store.mutate("t", (snap) => {
      const d = { id: "doc_tpl_route", kind: "pdf_template", title: "合同", ownerId: snap.me.id, content: "{}", createdAt: 1, updatedAt: 1, grants: [], visibility: "private" };
      snap.docs.unshift(d as never);
      return d;
    });
    const res = await fetch(`${srv.baseUrl}/api/docs/${doc.id}/export-pdf?download=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html, filename: "合同.pdf" }),
    });
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(hits).toEqual([]);
  }, 60_000);
});
