/** Viewport fixture stand-in for docVaultApi: no versions, every call resolves ok without network. */
const empty = { ok: true as const, versions: [], items: [], hunks: [] };
export const docVaultApi = new Proxy({} as Record<string, unknown>, { get: () => async () => empty });
