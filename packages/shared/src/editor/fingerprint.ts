/**
 * Track 1 · save base fingerprint. A client save carries the fingerprint of the server text it was edited from;
 * the server refuses the save (DIFF_STALE) when the stored text no longer matches. Pure JS (53-bit cyrb53 over
 * UTF-16 code units + length) so it works in non-secure WebViews where `crypto.subtle` is unavailable.
 */
export function docContentFingerprint(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `${n.toString(16)}:${text.length}`;
}
