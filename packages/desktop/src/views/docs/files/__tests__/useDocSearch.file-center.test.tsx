// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "../fileCenterApi";
import { useDocSearch, type DocSearchState } from "../useDocSearch";
import { mount, type Mounted } from "./harness";

let m: Mounted | null = null;
let latest: DocSearchState | null = null;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  m?.unmount();
  m = null;
  vi.useRealTimers();
});

function Probe({ q, search }: { q: string; search: (q: string, o: { signal?: AbortSignal }) => Promise<SearchResult> }) {
  latest = useDocSearch(q, { search });
  return null;
}

describe("useDocSearch", () => {
  it("stays idle under 2 chars and never calls the server", () => {
    const search = vi.fn();
    m = mount(<Probe q="a" search={search} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(search).not.toHaveBeenCalled();
    expect(latest!.status).toBe("idle");
  });

  it("debounces 150ms, aborts the in-flight request and keeps only the latest result", async () => {
    const signals: AbortSignal[] = [];
    const search = vi.fn((q: string, o: { signal?: AbortSignal }) => {
      signals.push(o.signal!);
      return new Promise<SearchResult>((resolve) => setTimeout(() => resolve({ ok: true, engine: "fts5", hits: [{ docId: q, title: q, kind: "doc", snippet: "", score: 1 }] }), 100));
    });
    m = mount(<Probe q="合同" search={search} />);
    act(() => void vi.advanceTimersByTime(100));
    m.render(<Probe q="合同条款" search={search} />);
    act(() => void vi.advanceTimersByTime(149));
    expect(search).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(search).toHaveBeenCalledTimes(1);
    expect(latest!.status).toBe("loading");
    m.render(<Probe q="合同条款二" search={search} />);
    act(() => void vi.advanceTimersByTime(150));
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(200)));
    expect(latest!.status).toBe("ready");
    expect(latest!.hits.map((h) => h.docId)).toEqual(["合同条款二"]);
  });

  it("reports server errors", async () => {
    const search = vi.fn(async () => ({ ok: false as const, status: 401, code: "PAIRING_REQUIRED", error: "需要配对" }));
    m = mount(<Probe q="报表" search={search} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(200)));
    expect(latest).toMatchObject({ status: "error", error: "需要配对" });
  });
});
