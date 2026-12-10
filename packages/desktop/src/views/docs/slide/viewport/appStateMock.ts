/**
 * Viewport stand-in for AppStateContext (aliased by slide-viewport.mjs). Records doc saves (`window.__saves`)
 * and AI deliveries (`window.__sends`); nothing here talks to a 3pace server.
 */
import type { DocItem } from "@3pace/shared";
import { EMPTY_SNAPSHOT } from "../../../../state/appTypes";

type W = Window & { __saves: Array<{ docId: string; patch: Partial<DocItem> }>; __sends: Array<{ threadId: string; text: string; opts: unknown }>; __state: Record<string, unknown> };
const w = window as unknown as W;
w.__saves = [];
w.__sends = [];

const state: Record<string, unknown> = {
  // review mode: main.tsx publishes a pending AI proposal before the editor mounts (read lazily below)
  snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [] },
  theme: new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light",
  docsAiThreadId: "th_ai",
  updateDocOptimistic: async (docId: string, patch: Partial<DocItem>) => {
    w.__saves.push({ docId, patch });
  },
  sendMessage: async (threadId: string, text: string, opts: unknown) => {
    w.__sends.push({ threadId, text, opts });
    return true;
  },
  setDocsSelectionLabel: () => {},
  setCapsuleDetached: () => {},
  docsAiPanelOpen: false,
  setDocsAiPanelOpen: (open: boolean) => {
    state.docsAiPanelOpen = open;
  },
  refreshSnapshot: async () => {},
  openDocInWorkspace: () => {},
};
w.__state = state;

export function useAppState() {
  const pending = (window as unknown as { __review?: unknown }).__review;
  const snap = state.snapshot as { reviewDiffs: unknown[] };
  if (pending && snap.reviewDiffs.length === 0) state.snapshot = { ...snap, reviewDiffs: [pending] };
  return state as never;
}

export function AppStateProvider({ children }: { children: unknown }) {
  return children;
}
