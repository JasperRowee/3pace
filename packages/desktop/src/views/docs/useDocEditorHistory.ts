import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

export type DocSaveStatus = "idle" | "saving" | "saved";

export interface UseDocEditorHistoryOptions<T> {
  maxSteps?: number;
  debounceMs?: number;
  readOnly?: boolean;
  onCommit?: (val: T) => void | Promise<void>;
}

export interface SetHistoryValueOptions {
  recordHistory?: boolean;
  commit?: boolean;
}

export interface UseDocEditorHistoryResult<T> {
  value: T;
  setValue: (next: T | ((prev: T) => T), opts?: SetHistoryValueOptions) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  saveStatus: DocSaveStatus;
  reset: (nextValue: T, nextStatus?: DocSaveStatus) => void;
  flush: () => void;
  handleKeyDown: (e: KeyboardEvent | ReactKeyboardEvent) => boolean;
}

export function useDocEditorHistory<T>(
  initialValue: T,
  options: UseDocEditorHistoryOptions<T> = {},
): UseDocEditorHistoryResult<T> {
  const { maxSteps = 50, debounceMs = 220, readOnly = false, onCommit } = options;

  const [value, setValueState] = useState<T>(initialValue);
  const [past, setPast] = useState<T[]>([]);
  const [future, setFuture] = useState<T[]>([]);
  const [saveStatus, setSaveStatus] = useState<DocSaveStatus>("idle");

  const valueRef = useRef<T>(value);
  valueRef.current = value;
  const pastRef = useRef<T[]>(past);
  pastRef.current = past;
  const futureRef = useRef<T[]>(future);
  futureRef.current = future;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const timerRef = useRef<number | null>(null);
  const pendingValueRef = useRef<T | null>(null);
  const inFlightRef = useRef(0);
  const mountedRef = useRef(true);

  const runCommit = useCallback((val: T) => {
    const commitFn = onCommitRef.current;
    if (!commitFn || readOnlyRef.current) return;
    inFlightRef.current += 1;
    try {
      const res = commitFn(val);
      if (res && typeof (res as Promise<void>).then === "function") {
        void (res as Promise<void>).finally(() => {
          inFlightRef.current = Math.max(0, inFlightRef.current - 1);
          if (mountedRef.current && inFlightRef.current === 0 && timerRef.current === null) {
            setSaveStatus("saved");
          }
        });
      } else {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
        if (mountedRef.current && inFlightRef.current === 0 && timerRef.current === null) {
          setSaveStatus("saved");
        }
      }
    } catch {
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
    }
  }, []);

  const scheduleCommit = useCallback(
    (val: T) => {
      if (!onCommitRef.current || readOnlyRef.current) return;
      pendingValueRef.current = val;
      setSaveStatus("saving");
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      if (debounceMs <= 0) {
        timerRef.current = null;
        const toCommit = pendingValueRef.current;
        pendingValueRef.current = null;
        if (toCommit !== null) runCommit(toCommit);
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const toCommit = pendingValueRef.current;
        pendingValueRef.current = null;
        if (toCommit !== null) runCommit(toCommit);
      }, debounceMs);
    },
    [debounceMs, runCommit],
  );

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const toCommit = pendingValueRef.current;
    pendingValueRef.current = null;
    if (toCommit !== null && !readOnlyRef.current) {
      runCommit(toCommit);
    }
  }, [runCommit]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const toCommit = pendingValueRef.current;
      pendingValueRef.current = null;
      if (toCommit !== null && !readOnlyRef.current && onCommitRef.current) {
        void onCommitRef.current(toCommit);
      }
    };
  }, []);

  const setValue = useCallback(
    (next: T | ((prev: T) => T), opts?: SetHistoryValueOptions) => {
      if (readOnlyRef.current) return;
      const recordHistory = opts?.recordHistory !== false;
      const shouldCommit = opts?.commit !== false;
      const prev = valueRef.current;
      const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      if (Object.is(resolved, prev)) return;

      if (recordHistory) {
        const nextPast = [...pastRef.current.slice(-(Math.max(1, maxSteps) - 1)), prev];
        pastRef.current = nextPast;
        futureRef.current = [];
        setPast(nextPast);
        setFuture([]);
      }
      valueRef.current = resolved;
      setValueState(resolved);
      if (shouldCommit) {
        scheduleCommit(resolved);
      }
    },
    [maxSteps, scheduleCommit],
  );

  const undo = useCallback(() => {
    if (readOnlyRef.current) return;
    const prevPast = pastRef.current;
    if (prevPast.length === 0) return;
    const previous = prevPast[prevPast.length - 1]!;
    const current = valueRef.current;
    const nextPast = prevPast.slice(0, -1);
    const nextFuture = [current, ...futureRef.current.slice(0, Math.max(1, maxSteps) - 1)];
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    valueRef.current = previous;
    setPast(nextPast);
    setFuture(nextFuture);
    setValueState(previous);
    scheduleCommit(previous);
  }, [maxSteps, scheduleCommit]);

  const redo = useCallback(() => {
    if (readOnlyRef.current) return;
    const prevFuture = futureRef.current;
    if (prevFuture.length === 0) return;
    const next = prevFuture[0]!;
    const current = valueRef.current;
    const nextPast = [...pastRef.current.slice(-(Math.max(1, maxSteps) - 1)), current];
    const nextFuture = prevFuture.slice(1);
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    valueRef.current = next;
    setPast(nextPast);
    setFuture(nextFuture);
    setValueState(next);
    scheduleCommit(next);
  }, [maxSteps, scheduleCommit]);

  const reset = useCallback((nextValue: T, nextStatus: DocSaveStatus = "saved") => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingValueRef.current = null;
    pastRef.current = [];
    futureRef.current = [];
    valueRef.current = nextValue;
    setPast([]);
    setFuture([]);
    setValueState(nextValue);
    setSaveStatus(nextStatus);
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent | ReactKeyboardEvent): boolean => {
      if (readOnlyRef.current) return false;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return false;
      const key = e.key.toLowerCase();
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return true;
      }
      if (key === "y") {
        e.preventDefault();
        redo();
        return true;
      }
      return false;
    },
    [redo, undo],
  );

  return {
    value,
    setValue,
    undo,
    redo,
    canUndo: past.length > 0 && !readOnly,
    canRedo: future.length > 0 && !readOnly,
    saveStatus,
    reset,
    flush,
    handleKeyDown,
  };
}
