/** Viewport stand-in for lib/docVaultApi (head version for the AI capsule); never fetches. */
export const docVaultApi = {
  listVersions: async () => ({ ok: true as const, versions: [{ id: "ver_board_vp" }] }),
};
