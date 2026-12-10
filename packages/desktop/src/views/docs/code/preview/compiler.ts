/**
 * Main-thread side of the preview compiler: one lazily created Worker running esbuild-wasm, request ids,
 * and a hard timeout — a hung compile terminates the Worker (fresh one on the next request) instead of
 * ever blocking the UI thread.
 */
import type { PreviewDiagnostic } from "./sandboxDocument.ts";
import CompileWorker from "./compile.worker.ts?worker&inline";

export interface CompileRequest {
  id: number;
  source: string;
}

export type CompileResponse = { id: number; ok: true; code: string } | { id: number; ok: false; diagnostics: PreviewDiagnostic[] };

export type CompileResult =
  | { ok: true; code: string }
  | { ok: false; diagnostics: PreviewDiagnostic[]; timedOut?: boolean };

export interface CompilerWorkerLike {
  onmessage: ((ev: { data: CompileResponse }) => void) | null;
  postMessage(req: CompileRequest): void;
  terminate(): void;
}

export interface PreviewCompiler {
  compile(source: string): Promise<CompileResult>;
  dispose(): void;
}

interface Pending {
  resolve: (r: CompileResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createPreviewCompiler(opts: { createWorker: () => CompilerWorkerLike; timeoutMs?: number }): PreviewCompiler {
  const timeoutMs = opts.timeoutMs ?? 2000;
  let worker: CompilerWorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();

  const failAll = (result: CompileResult) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      pending.delete(id);
      p.resolve(result);
    }
  };

  const ensureWorker = (): CompilerWorkerLike => {
    if (worker) return worker;
    const w = opts.createWorker();
    w.onmessage = (ev) => {
      const p = pending.get(ev.data.id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(ev.data.id);
      p.resolve(ev.data.ok ? { ok: true, code: ev.data.code } : { ok: false, diagnostics: ev.data.diagnostics });
    };
    worker = w;
    return w;
  };

  const killWorker = () => {
    worker?.terminate();
    worker = null;
  };

  return {
    compile(source) {
      const w = ensureWorker();
      const id = nextId++;
      return new Promise<CompileResult>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          // A runaway compile poisons the worker: kill it, fail everything queued on it.
          killWorker();
          resolve({ ok: false, timedOut: true, diagnostics: [{ line: 1, column: 1, text: `编译超时（>${timeoutMs}ms），已终止编译进程` }] });
          failAll({ ok: false, timedOut: true, diagnostics: [{ line: 1, column: 1, text: "编译进程已重启，请重试" }] });
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        w.postMessage({ id, source });
      });
    },
    dispose() {
      failAll({ ok: false, diagnostics: [{ line: 1, column: 1, text: "编译器已关闭" }] });
      killWorker();
    },
  };
}

/** Production worker factory: Vite inlines `compile.worker.ts` as a Blob/data Worker (safe under Electron `file://`). */
export function createBrowserCompilerWorker(): CompilerWorkerLike {
  if (typeof CompileWorker === "function") {
    return new CompileWorker() as unknown as CompilerWorkerLike;
  }
  return new Worker(new URL("./compile.worker.ts", import.meta.url), { type: "module" }) as unknown as CompilerWorkerLike;
}
