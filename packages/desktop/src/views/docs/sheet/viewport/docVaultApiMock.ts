/** Viewport stand-in for lib/docVaultApi: a fixed head version, never fetches. */
export const docVaultApi = {
  listVersions: async () => ({ ok: true as const, versions: [{ id: "ver_sheet_viewport" }] }),
  decideHunk: async () => ({ ok: true as const, review: {} }),
};
