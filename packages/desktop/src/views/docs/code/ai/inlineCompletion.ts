/**
 * Tab ghost completion provider backed by the server's single-shot endpoint `POST /api/code/inline-complete`.
 * Cancellable: the ghost-text plugin aborts the signal on the next keystroke / caret move, which aborts the fetch
 * (and, server-side, the model run). Any failure or abort yields no suggestion.
 */
import type { GhostTextProvider } from "./ghostText.ts";

export interface InlineCompletionTarget {
  path: string;
  language?: string;
}

export function createInlineCompletionProvider(opts: {
  origin: () => string;
  /** the file being edited right now, or null when completion must not run (binary / read-only / no tab) */
  target: () => InlineCompletionTarget | null;
  fetchImpl?: typeof fetch;
}): GhostTextProvider {
  return async ({ prefix, suffix, signal }) => {
    const target = opts.target();
    if (!target || signal.aborted) return null;
    const doFetch = opts.fetchImpl ?? fetch;
    try {
      const res = await doFetch(`${opts.origin()}/api/code/inline-complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix, suffix, path: target.path, ...(target.language ? { language: target.language } : {}) }),
        signal,
      });
      if (!res.ok || signal.aborted) return null;
      const data = (await res.json()) as { ok?: boolean; text?: unknown };
      return data.ok && typeof data.text === "string" && data.text ? data.text : null;
    } catch {
      return null;
    }
  };
}
