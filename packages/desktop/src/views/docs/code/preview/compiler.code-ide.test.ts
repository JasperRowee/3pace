import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPreviewCompiler, type CompileRequest, type CompileResponse, type CompilerWorkerLike } from "./compiler.ts";

class FakeWorker implements CompilerWorkerLike {
  onmessage: ((ev: { data: CompileResponse }) => void) | null = null;
  terminated = false;
  requests: CompileRequest[] = [];
  constructor(private readonly behavior: "echo" | "hang" | "error") {}
  postMessage(req: CompileRequest) {
    this.requests.push(req);
    if (this.behavior === "hang") return;
    setTimeout(() => {
      if (this.behavior === "error") {
        this.onmessage?.({ data: { id: req.id, ok: false, diagnostics: [{ line: 1, column: 5, text: "Unexpected token" }] } });
      } else {
        this.onmessage?.({ data: { id: req.id, ok: true, code: `/*compiled*/${req.source}` } });
      }
    }, 5);
  }
  terminate() {
    this.terminated = true;
  }
}

describe("code-ide preview compiler (worker, timeout)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("compiles through the worker and reuses one worker", async () => {
    const workers: FakeWorker[] = [];
    const c = createPreviewCompiler({ createWorker: () => (workers.push(new FakeWorker("echo")), workers.at(-1)!), timeoutMs: 2000 });
    const p1 = c.compile("a");
    const p2 = c.compile("b");
    await vi.advanceTimersByTimeAsync(10);
    expect(await p1).toEqual({ ok: true, code: "/*compiled*/a" });
    expect(await p2).toEqual({ ok: true, code: "/*compiled*/b" });
    expect(workers).toHaveLength(1);
    c.dispose();
    expect(workers[0]!.terminated).toBe(true);
  });

  it("returns line/column diagnostics on syntax errors", async () => {
    const c = createPreviewCompiler({ createWorker: () => new FakeWorker("error"), timeoutMs: 2000 });
    const p = c.compile("let =");
    await vi.advanceTimersByTimeAsync(10);
    expect(await p).toEqual({ ok: false, diagnostics: [{ line: 1, column: 5, text: "Unexpected token" }] });
    c.dispose();
  });

  it("terminates a hung worker after the timeout and spawns a fresh one next time", async () => {
    const workers: FakeWorker[] = [];
    const c = createPreviewCompiler({
      createWorker: () => (workers.push(new FakeWorker(workers.length === 0 ? "hang" : "echo")), workers.at(-1)!),
      timeoutMs: 2000,
    });
    const p = c.compile("while(true){}");
    await vi.advanceTimersByTimeAsync(2000);
    const res = await p;
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.timedOut).toBe(true);
    expect(workers[0]!.terminated).toBe(true);
    const p2 = c.compile("ok");
    await vi.advanceTimersByTimeAsync(10);
    expect(await p2).toEqual({ ok: true, code: "/*compiled*/ok" });
    expect(workers).toHaveLength(2);
    c.dispose();
  });
});
