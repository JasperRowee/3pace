/**
 * Viewport fixture stand-in for AppStateContext (Track 7): the PDF reader / template editor only read
 * `snapshot` / `theme`; every action is a no-op that resolves undefined. Nothing here talks to a 3pace server.
 */
import { EMPTY_SNAPSHOT } from "../../../../state/appTypes";

const theme = new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light";
const base: Record<string, unknown> = { snapshot: EMPTY_SNAPSHOT, theme };
const state = new Proxy(base, {
  get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)),
});

export function useAppState() {
  return state;
}
