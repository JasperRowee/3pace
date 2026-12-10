/**
 * Element previews (img / video / audio / pdf iframe) and downloads never hand a token-bearing URL to the browser:
 * the browser would follow a redirect with it. Bytes of the paired server's file routes are fetched through
 * `trustedFileFetch` (Bearer, `redirect: "error"`) and exposed as a `blob:` object URL that is revoked on change /
 * unmount. Third-party URLs get no credentials at all (token stripped, no Authorization).
 */
import { useEffect, useState } from "react";
import { isTrustedApiUrl, publicFileUrl, trustedFileFetch } from "./trustedFileUrl.ts";

const isInline = (url: string) => url.startsWith("data:") || url.startsWith("blob:");

export interface TrustedFileSrc {
  /** URL safe to put into an element: blob:/data:, or a token-free third-party URL. "" while loading / on error. */
  src: string;
  loading: boolean;
  error: string | null;
}

interface LoadedSrc {
  key: string;
  src: string;
  error: string | null;
}

export function useTrustedFileSrc(rawUrl: string, apiBase: string, enabled = true): TrustedFileSrc {
  const url = enabled && rawUrl ? publicFileUrl(rawUrl, apiBase) : "";
  const viaFetch = !!url && !isInline(url) && isTrustedApiUrl(url, apiBase);
  const [loaded, setLoaded] = useState<LoadedSrc | null>(null);

  useEffect(() => {
    if (!viaFetch) return;
    const ctrl = new AbortController();
    let alive = true;
    let objectUrl = "";
    trustedFileFetch(url, { apiBase, signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ key: url, src: objectUrl, error: null });
      })
      .catch(() => {
        if (alive) setLoaded({ key: url, src: "", error: "文件加载失败" });
      });
    return () => {
      alive = false;
      ctrl.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [viaFetch, url, apiBase]);

  if (!url) return { src: "", loading: false, error: null };
  if (!viaFetch) return { src: url, loading: false, error: null };
  if (!loaded || loaded.key !== url) return { src: "", loading: true, error: null };
  return { src: loaded.src, loading: false, error: loaded.error };
}

/**
 * Saves a file: trusted API bytes via the no-redirect Bearer fetch, then an `<a download>` on a blob: object URL.
 * A third-party URL is fetched without credentials; if that is refused (CORS) it is opened token-free instead.
 */
export async function downloadTrustedFile(rawUrl: string, opts: { apiBase: string; fileName?: string }): Promise<void> {
  const { apiBase, fileName } = opts;
  const url = publicFileUrl(rawUrl, apiBase);
  if (!url) throw new Error("无效的文件地址");
  let href = url;
  let objectUrl = "";
  if (!isInline(url)) {
    const trusted = isTrustedApiUrl(url, apiBase);
    try {
      const res = await trustedFileFetch(url, { apiBase });
      if (!res.ok) throw new Error(`下载失败 (${res.status})`);
      objectUrl = URL.createObjectURL(await res.blob());
      href = objectUrl;
    } catch (err) {
      if (trusted) throw err;
    }
  }
  const a = document.createElement("a");
  a.href = href;
  a.download = (fileName || "").trim() || "file";
  a.rel = "noopener noreferrer";
  a.style.display = "none";
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
}
