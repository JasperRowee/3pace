import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** pdf_template form / inline input → preview + persistence debounce. */
export const TEMPLATE_INPUT_DEBOUNCE_MS = 300;

export interface DebouncedCommit<T> {
  /** Queue `value`; commits the latest queued value after `delay` ms of quiet. */
  push: (value: T) => void;
  /** Commit the pending value now (no-op when nothing is pending). */
  flush: () => void;
  /** Drop the pending value. */
  cancel: () => void;
}

/**
 * Trailing-edge debounce that always commits the LATEST value through the LATEST callback, and flushes on
 * unmount so the last keystroke is never lost.
 */
export function useDebouncedCommit<T>(commit: (value: T) => void, delay: number = TEMPLATE_INPUT_DEBOUNCE_MS): DebouncedCommit<T> {
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{ value: T } | null>(null);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    commitRef.current(pending.value);
  }, []);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingRef.current = null;
  }, []);

  const push = useCallback(
    (value: T) => {
      pendingRef.current = { value };
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, delay);
    },
    [delay, flush],
  );

  useEffect(() => flush, [flush]);

  return useMemo(() => ({ push, flush, cancel }), [push, flush, cancel]);
}

/** `value`, but only after it has been stable for `delay` ms (first value is immediate). */
export function useDebouncedValue<T>(value: T, delay: number = TEMPLATE_INPUT_DEBOUNCE_MS): T {
  const [settled, setSettled] = useState(value);
  const d = useDebouncedCommit<T>(setSettled, delay);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    d.push(value);
  }, [value, d]);
  return settled;
}
