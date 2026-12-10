/**
 * Track 9 · one credential gate for every mobile file request (preview, download, archive listing, Range paging,
 * share / clipboard fetch).
 *
 * A URL is "trusted" only when it resolves to the paired server's canonical origin (scheme + host + port of the API
 * base) AND to one of its file API routes. Only trusted URLs get the pair token (query `token=` for element URLs,
 * `Authorization: Bearer` for fetch); everything else is fetched without credentials and has any `token` stripped.
 * Credentialed fetches use `redirect: "error"` so the token is never replayed to a redirect target.
 */
import { getStoredPairToken } from "../api.ts";

const TRUSTED_FILE_PATHS = ["/api/files/", "/api/attachments/", "/api/artifacts/", "/api/docs/"];

function fallbackOrigin(): string {
  return typeof window !== "undefined" && /^https?:$/.test(window.location?.protocol ?? "") ? window.location.origin : "http://127.0.0.1:19300";
}

/** Canonical origin of the paired API (scheme + host + port). */
export function canonicalApiOrigin(apiBase: string): string {
  try {
    return new URL(apiBase.trim() || fallbackOrigin()).origin;
  } catch {
    return new URL(fallbackOrigin()).origin;
  }
}

function parse(rawUrl: string, apiBase: string): URL | null {
  const raw = rawUrl.trim();
  if (!raw) return null;
  try {
    // relative paths resolve against the API base; protocol-relative "//host" keeps its own host (untrusted)
    return new URL(raw, `${canonicalApiOrigin(apiBase)}/`);
  } catch {
    return null;
  }
}

export function isTrustedApiUrl(rawUrl: string, apiBase: string): boolean {
  const u = parse(rawUrl, apiBase);
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return false;
  if (u.origin !== canonicalApiOrigin(apiBase)) return false;
  return TRUSTED_FILE_PATHS.some((p) => u.pathname.startsWith(p));
}

const isInline = (url: string) => url.startsWith("data:") || url.startsWith("blob:");

/** Absolute URL without the pair token (safe to hand to other apps, share sheets or the clipboard). */
export function publicFileUrl(rawUrl: string, apiBase: string): string {
  if (!rawUrl || isInline(rawUrl)) return rawUrl;
  const u = parse(rawUrl, apiBase);
  if (!u) return "";
  u.searchParams.delete("token");
  return u.toString();
}

/** Element / navigation URL: token appended only for trusted file routes, stripped from everything else. */
export function credentialedFileUrl(rawUrl: string, apiBase: string, token: string = getStoredPairToken()): string {
  if (!rawUrl || isInline(rawUrl)) return rawUrl;
  const u = parse(rawUrl, apiBase);
  if (!u) return "";
  u.searchParams.delete("token");
  if (token && isTrustedApiUrl(u.toString(), apiBase)) u.searchParams.set("token", token);
  return u.toString();
}

export interface TrustedFetchInit extends Omit<RequestInit, "headers" | "credentials" | "redirect"> {
  apiBase: string;
  headers?: HeadersInit;
  /** Defaults to the stored pair token. */
  token?: string;
}

/**
 * fetch() for file bytes: Bearer + no redirects for trusted URLs; no credentials at all for anything else.
 * Any caller-supplied `Authorization` header (in any letter case / HeadersInit shape) is dropped first.
 */
export function trustedFileFetch(rawUrl: string, init: TrustedFetchInit): Promise<Response> {
  const { apiBase, headers, token = getStoredPairToken(), ...rest } = init;
  const clean = new Headers(headers);
  clean.delete("authorization");
  if (isInline(rawUrl)) return fetch(rawUrl, { ...rest, headers: clean });
  const url = publicFileUrl(rawUrl, apiBase);
  if (!url) return Promise.reject(new Error("无效的文件地址"));
  if (token && isTrustedApiUrl(url, apiBase)) clean.set("Authorization", `Bearer ${token}`);
  return fetch(url, { ...rest, headers: clean, credentials: "omit", redirect: "error" });
}

export const CREDENTIAL_REDIRECT_ERROR = "文件地址发生重定向，已阻止携带凭据的系统预览 / 分享";

/**
 * Pre-check before handing a trusted file URL to a NATIVE bridge (QuickLook / share): one credentialed HEAD with
 * `redirect: "error"` (via trustedFileFetch). Any redirect — e.g. a 302 to another port — refuses the bridge call,
 * so the native side is never asked to fetch a URL that would forward the pair credential elsewhere.
 */
export async function preflightTrustedFile(rawUrl: string, apiBase: string, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error: string }> {
  let res: Response;
  try {
    res = await trustedFileFetch(rawUrl, { apiBase, method: "HEAD", signal });
  } catch {
    return { ok: false, error: CREDENTIAL_REDIRECT_ERROR };
  }
  if (res.status >= 300 && res.status < 400) return { ok: false, error: CREDENTIAL_REDIRECT_ERROR };
  if (!res.ok && res.status !== 405) return { ok: false, error: `文件不可用 (${res.status})` };
  return { ok: true };
}
