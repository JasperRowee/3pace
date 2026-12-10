/**
 * Legacy design bodies: before Track 5 a design doc stored a whole HTML page. They are shown read-only (sandboxed
 * preview + source) and are never converted silently — the user explicitly creates a vector copy.
 */
const HEADER = '{"v":1,"kind":"3pace-design"';

export function isLegacyHtmlDesign(content: string | null | undefined): boolean {
  if (typeof content !== "string") return false;
  const t = content.trimStart();
  if (!t || t.startsWith(HEADER)) return false;
  return /<[a-z!][\s\S]*>/i.test(t);
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export function htmlFingerprint(content: string): string {
  return `${content.replace(/\s+/g, " ").trim().length}:${fnv1a(content.replace(/\s+/g, " ").trim())}`;
}

/**
 * Fingerprints of the untouched HTML starter pages the app used to put into a NEW design doc (desktop
 * `getDefaultDocCreatePayload("design")`). Such a body holds no user work, so it opens as an empty vector design.
 * A desktop test pins this list against the real template.
 */
export const STARTER_HTML_FINGERPRINTS: readonly string[] = ["1157:19brn17"];

export function isUntouchedStarterHtml(content: string | null | undefined): boolean {
  return typeof content === "string" && STARTER_HTML_FINGERPRINTS.includes(htmlFingerprint(content));
}
