// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMobileDownloadUrl, isTrustedApiUrl, pairAuthHeadersFor, resolveMobileFileUrl } from "./nativeShare.ts";

/**
 * Astra round 2 · #1: the pair token (query `token=` or Bearer header) may only ever be attached to the paired
 * 3pace API itself — same scheme/host/port as `apiBase` AND an `/api/` path after URL normalisation. External
 * absolute URLs, other ports, look-alike hosts, userinfo tricks and `..` escapes get no credentials.
 */
const API = "http://192.0.2.10:19300";

beforeEach(() => window.localStorage.setItem("3pace-pair-token", "pair_tok_123"));
afterEach(() => window.localStorage.removeItem("3pace-pair-token"));

describe("isTrustedApiUrl", () => {
  it("accepts only the paired API origin + /api/ path", () => {
    expect(isTrustedApiUrl(`${API}/api/attachments/att_1/a.pdf`, API)).toBe(true);
    expect(isTrustedApiUrl("/api/attachments/att_1/a.pdf", API)).toBe(true);
    expect(isTrustedApiUrl("api/attachments/att_1/a.pdf", API)).toBe(true);
  });

  it.each([
    ["external host", "https://evil.example/api/attachments/a.pdf"],
    ["same host, other port", "http://192.0.2.10:8080/api/attachments/a.pdf"],
    ["other scheme", "https://192.0.2.10:19300/api/attachments/a.pdf"],
    ["look-alike host", "http://192.0.2.10.evil.example:19300/api/a.pdf"],
    ["userinfo trick", "http://192.0.2.10:19300@evil.example/api/a.pdf"],
    ["non-api path", `${API}/apix/a.pdf`],
    ["dot-dot escape", `${API}/api/../admin/a.pdf`],
    ["protocol-relative", "//evil.example/api/a.pdf"],
    ["javascript", "javascript:alert(1)"],
  ])("rejects %s", (_name, url) => {
    expect(isTrustedApiUrl(url, API)).toBe(false);
  });
});

describe("credentials only for the trusted API", () => {
  it("resolveMobileFileUrl adds the token only to trusted API urls", () => {
    expect(resolveMobileFileUrl("/api/attachments/att_1/a.pdf", API)).toBe(`${API}/api/attachments/att_1/a.pdf?token=pair_tok_123`);
    expect(resolveMobileFileUrl("https://evil.example/a.pdf", API)).toBe("https://evil.example/a.pdf");
    expect(resolveMobileFileUrl("http://192.0.2.10:8080/api/a.pdf", API)).not.toContain("pair_tok_123");
  });

  it("buildMobileDownloadUrl never leaks the token to an external url", () => {
    expect(buildMobileDownloadUrl("https://evil.example/a.pdf", API)).not.toContain("pair_tok_123");
    expect(buildMobileDownloadUrl("/api/attachments/att_1/a.pdf", API)).toContain("token=pair_tok_123");
  });

  it("pairAuthHeadersFor returns the Bearer header only for trusted urls", () => {
    expect(pairAuthHeadersFor(`${API}/api/attachments/att_1/a.pdf`, API)).toEqual({ Authorization: "Bearer pair_tok_123" });
    expect(pairAuthHeadersFor("https://evil.example/a.pdf", API)).toEqual({});
    expect(pairAuthHeadersFor("http://192.0.2.10:8080/api/a.pdf", API)).toEqual({});
  });
});
