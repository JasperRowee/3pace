/**
 * Track 3 file-size profile. `GET /api/folders/:id/file` has no server-side cap, so the client degrades:
 * > 2MB no grammar / folding, > 8MB read-only, NUL bytes → binary placeholder (never loaded into the editor).
 * Sizes are UTF-16 code units of the decoded text (what CodeMirror actually holds in memory).
 */
export const LARGE_FILE_CHARS = 2 * 1024 * 1024;
export const HUGE_FILE_CHARS = 8 * 1024 * 1024;
const BINARY_SNIFF_CHARS = 8000;

export interface FileTextProfile {
  kind: "normal" | "large" | "huge" | "binary";
  readOnly: boolean;
  highlight: boolean;
}

export function isProbablyBinary(text: string): boolean {
  return text.slice(0, BINARY_SNIFF_CHARS).includes("\u0000");
}

export function classifyFileText(text: string): FileTextProfile {
  if (isProbablyBinary(text)) return { kind: "binary", readOnly: true, highlight: false };
  if (text.length > HUGE_FILE_CHARS) return { kind: "huge", readOnly: true, highlight: false };
  if (text.length > LARGE_FILE_CHARS) return { kind: "large", readOnly: false, highlight: false };
  return { kind: "normal", readOnly: false, highlight: true };
}
