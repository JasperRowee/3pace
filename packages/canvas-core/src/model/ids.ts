export const NODE_ID_RE = /^nd_[A-Za-z0-9_-]{1,40}$/;
export const PAGE_ID_RE = /^pg_[A-Za-z0-9_-]{1,40}$/;
export const ASSET_ID_RE = /^as_[A-Za-z0-9_-]{1,40}$/;
/** Attachment ids only: no scheme, no slash, no colon → never a URL or a path. */
export const ATTACHMENT_ID_RE = /^[A-Za-z0-9_.-]{1,200}$/;

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function randomPart(len: number): string {
  const bytes = new Uint8Array(len);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export function newId(prefix: "nd" | "pg" | "as"): string {
  return `${prefix}_${Date.now().toString(36)}${randomPart(6)}`;
}
