// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEMPLATE_INPUT_DEBOUNCE_MS, useDebouncedCommit } from "./useDebouncedCommit.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let api: ReturnType<typeof useDebouncedCommit<string>> | null = null;

function Probe({ commit, delay }: { commit: (v: string) => void; delay?: number }) {
  const d = useDebouncedCommit(commit, delay);
  useEffect(() => {
    api = d;
  });
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  api = null;
});

describe("useDebouncedCommit", () => {
  it("defaults to 300ms", () => {
    expect(TEMPLATE_INPUT_DEBOUNCE_MS).toBe(300);
  });

  it("coalesces a burst of input into one commit of the latest value after 300ms", () => {
    const commit = vi.fn();
    act(() => root.render(<Probe commit={commit} />));
    for (const v of ["a", "ab", "abc"]) {
      act(() => api!.push(v));
      act(() => vi.advanceTimersByTime(100));
    }
    // last push at t=200, now t=300: commit due at t=500
    expect(commit).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(199));
    expect(commit).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("abc");
  });

  it("flush commits immediately once; cancel drops the pending value", () => {
    const commit = vi.fn();
    act(() => root.render(<Probe commit={commit} />));
    act(() => api!.push("x"));
    act(() => api!.flush());
    act(() => api!.flush());
    expect(commit).toHaveBeenCalledTimes(1);
    act(() => api!.push("y"));
    act(() => api!.cancel());
    act(() => vi.advanceTimersByTime(1000));
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("flushes the last pending value on unmount (no lost keystrokes)", () => {
    const commit = vi.fn();
    act(() => root.render(<Probe commit={commit} />));
    act(() => api!.push("last"));
    act(() => root.unmount());
    expect(commit).toHaveBeenCalledWith("last");
    root = createRoot(host);
  });

  it("uses the latest commit callback", () => {
    const first = vi.fn();
    const second = vi.fn();
    act(() => root.render(<Probe commit={first} />));
    act(() => api!.push("v"));
    act(() => root.render(<Probe commit={second} />));
    act(() => vi.advanceTimersByTime(300));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("v");
  });
});
