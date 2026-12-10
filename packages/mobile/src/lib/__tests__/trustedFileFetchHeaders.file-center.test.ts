// @vitest-environment node
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { trustedFileFetch } from "../trustedFileUrl.ts";

/**
 * Review blocker A · caller-supplied Authorization headers are dropped in ANY letter case before the credential
 * gate decides whether to add the pair Bearer: an untrusted URL never receives an Authorization header, a trusted
 * one receives exactly one, the pair token.
 */
const TOKEN = "tok_secret_pair";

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

describe("trustedFileFetch · Authorization header sanitising (real HTTP)", () => {
  it.each([
    ["AUTHORIZATION", { AUTHORIZATION: "Bearer caller_supplied" }],
    ["authorization", { authorization: "Bearer caller_supplied" }],
    ["aUtHoRiZaTiOn", { aUtHoRiZaTiOn: "Bearer caller_supplied" }],
    ["Headers instance", new Headers({ Authorization: "Bearer caller_supplied" })],
    ["tuple list", [["AuThOrIzAtIoN", "Bearer caller_supplied"]] as Array<[string, string]>],
  ])("strips a caller %s header for an untrusted URL and replaces it for a trusted one", async (_label, headers) => {
    const seen: Array<{ who: string; auth?: string; x?: string }> = [];
    const api = await serve((req, res) => {
      seen.push({ who: "api", auth: req.headers.authorization, x: req.headers["x-keep"] as string | undefined });
      res.end("ok");
    });
    const other = await serve((req, res) => {
      seen.push({ who: "other", auth: req.headers.authorization });
      res.end("x");
    });
    const withKeep = headers instanceof Headers ? new Headers(headers) : Array.isArray(headers) ? [...headers, ["X-Keep", "1"] as [string, string]] : { ...headers, "X-Keep": "1" };
    // test-only: the public type is narrower than what JS callers may pass
    await trustedFileFetch(`${other}/api/files/raw?path=a`, { apiBase: api, token: TOKEN, headers: withKeep as never });
    await trustedFileFetch(`${api}/api/files/raw?path=a`, { apiBase: api, token: TOKEN, headers: withKeep as never });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual({ who: "other", auth: undefined });
    expect(seen[1]!.who).toBe("api");
    expect(seen[1]!.auth).toBe(`Bearer ${TOKEN}`);
    if (!(headers instanceof Headers)) expect(seen[1]!.x).toBe("1");
  });
});
