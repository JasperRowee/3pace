/**
 * No font egress: Excalidraw falls back to a public CDN (esm.sh) for its bundled fonts. The board uses the system
 * Helvetica family only, and this guard makes any other FontFace source that would leave the app origin a no-op
 * (it resolves to a local() face instead of fetching).
 */
const URL_RE = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;

export function isAllowedFontSource(src: string, origin: string): boolean {
  if (typeof src !== "string") return true; // ArrayBuffer sources carry no URL
  for (const m of src.matchAll(URL_RE)) {
    const raw = (m[2] ?? "").trim();
    if (/^data:/i.test(raw) || /^blob:/i.test(raw)) continue;
    if (/^\/\//.test(raw)) return false;
    try {
      const u = new URL(raw, origin);
      if (u.origin !== new URL(origin).origin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

const FALLBACK_SRC = "local(Helvetica), local(Arial)";
let installed = false;

/** Wrap window.FontFace once so non-local font URLs never hit the network. */
export function installFontGuard(win: (Window & typeof globalThis) | undefined = typeof window === "undefined" ? undefined : window): void {
  if (installed || !win || typeof win.FontFace !== "function") return;
  installed = true;
  const Native = win.FontFace;
  const origin = win.location?.origin && win.location.origin !== "null" ? win.location.origin : "http://127.0.0.1";
  const Guarded = function (this: unknown, family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
    const safe = typeof source === "string" && !isAllowedFontSource(source, origin) ? FALLBACK_SRC : source;
    return new Native(family, safe, descriptors);
  } as unknown as typeof FontFace;
  Guarded.prototype = Native.prototype;
  win.FontFace = Guarded;
}
