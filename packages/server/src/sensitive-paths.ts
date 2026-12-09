/**
 * Single source of truth for credential-like path segments that 3pace never reads, serves or imports
 * (file routes in routes.ts and the legacy ~/.harness3 archive both use this).
 */
export const BLOCKED_SENSITIVE_SEGMENTS: ReadonlySet<string> = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".gpg",
  ".kube",
  ".docker",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  ".pgpass",
  ".env",
  "keychains",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

/** True for a blocked segment (case-insensitive) or any `.env.*` variant. */
export function isSensitivePathSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  return BLOCKED_SENSITIVE_SEGMENTS.has(lower) || lower.startsWith(".env.");
}
