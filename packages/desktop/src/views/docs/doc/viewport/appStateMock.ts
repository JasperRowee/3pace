/**
 * Viewport stand-in for AppStateContext (aliased by doc-editor-viewport.mjs). Records saves / AI sends on window;
 * nothing talks to a 3pace server.
 */
import { EMPTY_SNAPSHOT } from "../../../../state/appTypes";
import { REVIEW } from "./fixtureData";

const theme = new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light";
const w = window as unknown as { __saves: Array<{ at: number; length: number }>; __sends: unknown[] };
w.__saves = [];
w.__sends = [];
const base: Record<string, unknown> = {
  snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [REVIEW] },
  theme,
  docsAiThreadId: "th_viewport",
  updateDocOptimistic: async (_id: string, patch: { content: string }) => {
    w.__saves.push({ at: performance.now(), length: patch.content.length });
  },
  sendMessage: async (...args: unknown[]) => {
    w.__sends.push(args);
  },
};
const state = new Proxy(base, {
  get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)),
});

export function useAppState() {
  return state;
}
