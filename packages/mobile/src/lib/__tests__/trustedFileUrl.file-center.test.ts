// @vitest-environment node
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { credentialedFileUrl, isTrustedApiUrl, publicFileUrl, trustedFileFetch } from "../trustedFileUrl.ts";

/**
 * Astra closing #2 — preview / download / archive / Range requests share ONE canonical-origin + trusted-API-path
 * check: the pair token (query or Bearer) is only ever attached to the paired server's own file routes, never to a
 * third-party origin, another port, or a non-file path, and a credentialed request never follows a redirect.
 */
const BASE = "http://100.64.0.7:19300";
const TOKEN = "tok_secret_pair";

describe("isTrustedApiUrl · canonical origin + trusted API path", () => {
  it.each([
    ["/api/files/raw?path=%2Fa.txt", true],
    [`${BASE}/api/attachments/att_1.png`, true],
    [`${BASE}/api/artifacts/a1/content`, true],
    ["https://evil.example/api/files/raw?path=x", false], // third-party origin
    ["http://100.64.0.7:9999/api/files/raw", false], // same host, other port
    ["https://100.64.0.7:19300/api/files/raw", false], // other scheme
    [`${BASE}/leak`, false], // same origin, not a file route
    [`${BASE}/api/files/../pair`, false], // normalised path leaves the file routes
    ["//evil.example/api/files/raw", false], // protocol-relative
    ["javascript:alert(1)", false],
  ])("%s → %s", (url, trusted) => {
    expect(isTrustedApiUrl(url, BASE)).toBe(trusted);
  });
});

describe("credentialedFileUrl / publicFileUrl", () => {
  it("adds the token only for trusted file URLs and strips a token from anything else", () => {
    expect(credentialedFileUrl("/api/files/raw?path=a", BASE, TOKEN)).toBe(`${BASE}/api/files/raw?path=a&token=${TOKEN}`);
    expect(credentialedFileUrl("https://evil.example/x.png", BASE, TOKEN)).toBe("https://evil.example/x.png");
    expect(credentialedFileUrl(`https://evil.example/x.png?token=${TOKEN}`, BASE, TOKEN)).not.toContain(TOKEN);
    expect(credentialedFileUrl("http://100.64.0.7:9999/api/files/raw", BASE, TOKEN)).not.toContain(TOKEN);
    expect(credentialedFileUrl("data:text/plain,hi", BASE, TOKEN)).toBe("data:text/plain,hi");
  });
  it("a URL handed to another app (share text / clipboard) never carries the token", () => {
    expect(publicFileUrl(`${BASE}/api/files/raw?path=a&token=${TOKEN}`, BASE)).toBe(`${BASE}/api/files/raw?path=a`);
  });
});

describe("trustedFileFetch · real HTTP", () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  });
  async function serve(handler: http.RequestListener): Promise<string> {
    const s = http.createServer(handler);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  }

  it("sends Bearer only to the paired origin; a third-party / cross-port URL gets no credentials", async () => {
    const seen: Array<{ who: string; auth?: string; url?: string }> = [];
    const api = await serve((req, res) => {
      seen.push({ who: "api", auth: req.headers.authorization, url: req.url });
      res.writeHead(206, { "content-range": "bytes 0-1/2" }).end("ok");
    });
    const other = await serve((req, res) => {
      seen.push({ who: "other", auth: req.headers.authorization, url: req.url });
      res.end("x");
    });
    await trustedFileFetch(`${api}/api/files/raw?path=a`, { apiBase: api, token: TOKEN, headers: { Range: "bytes=0-1" } });
    await trustedFileFetch(`${other}/api/files/raw?path=a&token=${TOKEN}`, { apiBase: api, token: TOKEN });
    expect(seen[0]).toMatchObject({ who: "api", auth: `Bearer ${TOKEN}` });
    expect(seen[1]!.who).toBe("other");
    expect(seen[1]!.auth).toBeUndefined();
    expect(seen[1]!.url).not.toContain(TOKEN);
  });

  it("a credentialed request never follows a redirect to an external address", async () => {
    const leaked: Array<{ auth?: string; url?: string }> = [];
    const external = await serve((req, res) => {
      leaked.push({ auth: req.headers.authorization, url: req.url });
      res.end("stolen");
    });
    const api = await serve((_req, res) => {
      res.writeHead(302, { location: `${external}/collect` }).end();
    });
    await expect(trustedFileFetch(`${api}/api/files/raw?path=a`, { apiBase: api, token: TOKEN })).rejects.toThrow();
    expect(leaked).toHaveLength(0);
  });
});
