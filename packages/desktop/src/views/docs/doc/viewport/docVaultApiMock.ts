/** Viewport stand-in for lib/docVaultApi: records hunk decisions, never fetches. */
const w = window as unknown as { __decisions: unknown[] };
w.__decisions = [];
export const docVaultApi = {
  listVersions: async () => ({ ok: true as const, versions: [{ id: "ver_viewport" }] }),
  decideHunk: async (...args: unknown[]) => {
    w.__decisions.push(args);
    return { ok: true as const, review: {} };
  },
};
