import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

const serversToClose: RunningThreePaceServer[] = [];
const httpServersToClose: http.Server[] = [];
const dirsToClean: string[] = [];

afterEach(async () => {
  while (httpServersToClose.length > 0) {
    const srv = httpServersToClose.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await srv.close();
  }
  while (dirsToClean.length > 0) {
    const dir = dirsToClean.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v027-mobile-miniapp-"));
  dirsToClean.push(dir);
  return dir;
}

async function startUpstreamServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string; port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  httpServersToClose.push(server);
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}`, port: addr.port };
}

async function allocateClosedPort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("v0.2.7 mobile MiniApp render, SDK auth & reverse proxy", () => {
  it("authenticates /render and /sdk.js with ?token=, injects __THREEPACE_TOKEN__, and rejects unauthenticated remote requests", async () => {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    const cfgRes = await fetch(`${srv.baseUrl}/api/connect/mobile`);
    const { pairToken } = (await cfgRes.json()) as { pairToken: string };

    // Create a local HTML MiniApp
    const createRes = await fetch(`${srv.baseUrl}/api/mini-apps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Mobile Demo App",
        kind: "html",
        htmlContent: "<!doctype html><html><head><title>Demo</title></head><body><h1>Hello</h1></body></html>",
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { ok: boolean; miniApp: { id: string } };
    const appId = created.miniApp.id;

    // 1. Unauthenticated remote requests -> 401
    const unauthRender = await fetch(`${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/render`, {
      headers: { "cf-connecting-ip": "203.0.113.42" },
    });
    expect(unauthRender.status).toBe(401);

    const unauthSdk = await fetch(`${srv.baseUrl}/api/mini-apps/sdk.js`, {
      headers: { "cf-connecting-ip": "203.0.113.42" },
    });
    expect(unauthSdk.status).toBe(401);

    const badTokenRender = await fetch(
      `${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/render?token=wrong_token`,
      { headers: { "cf-connecting-ip": "203.0.113.42" } },
    );
    expect(badTokenRender.status).toBe(401);

    // 2. Token-authenticated remote /render -> 200 with injected __THREEPACE_TOKEN__ & tokenized sdk.js
    const authedRender = await fetch(
      `${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/render?token=${encodeURIComponent(pairToken)}`,
      { headers: { "cf-connecting-ip": "203.0.113.42" } },
    );
    expect(authedRender.status).toBe(200);
    const html = await authedRender.text();
    expect(html).toContain(`window.__THREEPACE_APP_ID__=${JSON.stringify(appId)};`);
    expect(html).toContain(`window.__THREEPACE_TOKEN__=${JSON.stringify(pairToken)};`);
    expect(html).toContain(`src="/api/mini-apps/sdk.js?token=${encodeURIComponent(pairToken)}"`);

    // 3. Local loopback /render without ?token= does not inject __THREEPACE_TOKEN__
    const localRender = await fetch(`${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/render`);
    expect(localRender.status).toBe(200);
    const localHtml = await localRender.text();
    expect(localHtml).toContain(`window.__THREEPACE_APP_ID__=${JSON.stringify(appId)};`);
    expect(localHtml).not.toContain("__THREEPACE_TOKEN__");
    expect(localHtml).toContain(`src="/api/mini-apps/sdk.js"`);

    // 4. Token-authenticated remote /sdk.js -> 200 with Bearer header & EventSource ?token= support
    const authedSdk = await fetch(`${srv.baseUrl}/api/mini-apps/sdk.js?token=${encodeURIComponent(pairToken)}`, {
      headers: { "cf-connecting-ip": "203.0.113.42" },
    });
    expect(authedSdk.status).toBe(200);
    const sdkJs = await authedSdk.text();
    expect(sdkJs).toContain("__THREEPACE_TOKEN__");
    expect(sdkJs).toContain('"Bearer " + token');
    expect(sdkJs).toContain("/api/events?token=");
  });

  it("proxies a local HTTP MiniApp cleanly, strips X-Frame-Options/frame-ancestors, sets scoped cookie, rewrites redirects, and enforces auth", async () => {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    const cfgRes = await fetch(`${srv.baseUrl}/api/connect/mobile`);
    const { pairToken } = (await cfgRes.json()) as { pairToken: string };

    const receivedRequests: Array<{ method: string; url: string; cookie?: string; host?: string; body?: string }> = [];
    const upstream = await startUpstreamServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on("end", () => {
        const bodyStr = Buffer.concat(chunks).toString("utf8");
        receivedRequests.push({
          method: req.method ?? "GET",
          url: req.url ?? "/",
          cookie: req.headers.cookie,
          host: req.headers.host,
          body: bodyStr || undefined,
        });

        if (req.url === "/redirect-me") {
          res.writeHead(302, { Location: "/dashboard?tab=1" });
          res.end();
          return;
        }
        if (req.url === "/assets/app.js") {
          res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
          res.end("console.log('proxied asset ok');");
          return;
        }
        if (req.method === "POST" && req.url === "/api/echo") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ echoed: JSON.parse(bodyStr || "{}") }));
          return;
        }

        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "X-Frame-Options": "DENY",
          "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; img-src *",
        });
        res.end('<!doctype html><html><head><link rel="stylesheet" href="./style.css?v=1"><script src="/app.js"></script></head><body><h1>Local Dev Server</h1></body></html>');
      });
    });

    const createRes = await fetch(`${srv.baseUrl}/api/mini-apps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Local Vite App",
        kind: "code",
        url: upstream.baseUrl,
      }),
    });
    expect(createRes.status).toBe(200);
    const { miniApp } = (await createRes.json()) as { miniApp: { id: string } };
    const appId = miniApp.id;

    // 1. Unauthenticated remote proxy request -> 401
    const unauthProxy = await fetch(`${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/proxy/`, {
      headers: { "cf-connecting-ip": "203.0.113.42" },
    });
    expect(unauthProxy.status).toBe(401);

    // 2. Authenticated remote proxy request with ?token= -> 200, strips X-Frame-Options & frame-ancestors, sets scoped cookie
    const proxyRes = await fetch(
      `${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/proxy/?token=${encodeURIComponent(pairToken)}&hello=world`,
      { headers: { "cf-connecting-ip": "203.0.113.42" } },
    );
    expect(proxyRes.status).toBe(200);
    const proxyHtml = await proxyRes.text();
    expect(proxyHtml).toContain("Local Dev Server");
    const encodedToken = encodeURIComponent(pairToken);
    expect(proxyHtml).toContain(
      `src="/api/mini-apps/${encodeURIComponent(appId)}/proxy/app.js?token=${encodedToken}"`,
    );
    expect(proxyHtml).toContain(
      `href="/api/mini-apps/${encodeURIComponent(appId)}/proxy/style.css?v=1&token=${encodedToken}"`,
    );
    expect(proxyHtml).toContain(`var T=${JSON.stringify(pairToken)};`);
    expect(proxyRes.headers.get("x-frame-options")).toBeNull();
    const csp = proxyRes.headers.get("content-security-policy") ?? "";
    expect(csp).not.toContain("frame-ancestors");
    expect(csp).toContain("default-src 'self'");

    const setCookie = proxyRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`3pace_ma_token=${encodeURIComponent(pairToken)}`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain(`Path=/api/mini-apps/${encodeURIComponent(appId)}/proxy`);

    // Upstream received query without `token`, and host rewritten to upstream host
    expect(receivedRequests[0]?.url).toBe("/?hello=world");
    expect(receivedRequests[0]?.host).toBe(`127.0.0.1:${upstream.port}`);

    // 3. Subsequent sub-resource request using ONLY the scoped cookie succeeds without ?token= or Authorization
    const assetRes = await fetch(
      `${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/proxy/assets/app.js`,
      {
        headers: {
          "cf-connecting-ip": "203.0.113.42",
          Cookie: `3pace_ma_token=${encodeURIComponent(pairToken)}; session=abc`,
        },
      },
    );
    expect(assetRes.status).toBe(200);
    expect(await assetRes.text()).toContain("proxied asset ok");
    // 3pace_ma_token is stripped before forwarding upstream, while upstream's own cookie is preserved
    expect(receivedRequests[1]?.cookie).toBe("session=abc");

    // 4. POST body forwarding works via Bearer auth
    const postRes = await fetch(
      `${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/proxy/api/echo`,
      {
        method: "POST",
        headers: {
          "cf-connecting-ip": "203.0.113.42",
          Authorization: `Bearer ${pairToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ping: "pong" }),
      },
    );
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ echoed: { ping: "pong" } });

    // 5. Root-relative redirect Location header is rewritten to proxy base path
    const redirRes = await fetch(
      `${srv.baseUrl}/api/mini-apps/${encodeURIComponent(appId)}/proxy/redirect-me`,
      {
        redirect: "manual",
        headers: {
          "cf-connecting-ip": "203.0.113.42",
          Authorization: `Bearer ${pairToken}`,
        },
      },
    );
    expect(redirRes.status).toBe(302);
    expect(redirRes.headers.get("location")).toBe(
      `/api/mini-apps/${encodeURIComponent(appId)}/proxy/dashboard?tab=1`,
    );
  });

  it("returns a helpful mobile-friendly 502 HTML page with one-tap launch button when local target port is down", async () => {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    const cfgRes = await fetch(`${srv.baseUrl}/api/connect/mobile`);
    const { pairToken } = (await cfgRes.json()) as { pairToken: string };

    const deadPort = await allocateClosedPort();
    const deadUrl = `http://127.0.0.1:${deadPort}`;

    const createRes = await fetch(`${srv.baseUrl}/api/mini-apps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Offline Code App",
        kind: "code",
        url: deadUrl,
        localPath: dataDir,
        startCommand: "echo started",
      }),
    });
    expect(createRes.status).toBe(200);
    const { miniApp } = (await createRes.json()) as { miniApp: { id: string } };

    const res = await fetch(
      `${srv.baseUrl}/api/mini-apps/${encodeURIComponent(miniApp.id)}/proxy/?token=${encodeURIComponent(pairToken)}`,
      { headers: { "cf-connecting-ip": "203.0.113.42" } },
    );
    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Offline Code App");
    expect(html).toContain(deadUrl);
    expect(html).toContain("/launch");
    expect(html).toContain("launch-btn");
  });
});
