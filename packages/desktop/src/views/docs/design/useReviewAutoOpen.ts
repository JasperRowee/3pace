/**
 * Before / After review visibility: a NEW pending AI proposal (a review id not seen yet) opens the comparison by
 * default; closing it sticks for that proposal (deciding hunks re-renders the same id); a newer proposal opens again;
 * no proposal → closed.
 */
import { useCallback, useState } from "react";

export function useReviewAutoOpen(reviewId: string | null): [boolean, (open: boolean | ((prev: boolean) => boolean)) => void] {
  const [state, setState] = useState<{ id: string | null; open: boolean }>({ id: null, open: false });
  // derived during render (no effect flash): a changed id resets visibility — open for a proposal, closed for none
  let current = state;
  if (state.id !== reviewId) {
    current = { id: reviewId, open: reviewId !== null };
    setState(current);
  }
  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) =>
      setState((s) => ({ id: s.id, open: s.id !== null && (typeof next === "function" ? next(s.open) : next) })),
    [],
  );
  return [current.open, setOpen];
}
