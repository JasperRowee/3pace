/// <reference lib="webworker" />
/**
 * esbuild-wasm compile worker: receives source text only (no filesystem, no network access is used),
 * returns sandbox-ready JS or line/column diagnostics. Initialized once per worker lifetime.
 */
import * as esbuild from "esbuild-wasm";
import wasmURL from "esbuild-wasm/esbuild.wasm?url";
import type { CompileRequest, CompileResponse } from "./compiler.ts";
import { transformPreviewSource } from "./transform.ts";

let ready: Promise<void> | null = null;

function init(): Promise<void> {
  ready ??= esbuild.initialize({ wasmURL, worker: false });
  return ready;
}

const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<CompileRequest>) => void) | null;
  postMessage(msg: CompileResponse): void;
};

scope.onmessage = (ev) => {
  const { id, source } = ev.data;
  void (async () => {
    try {
      await init();
      const res = await transformPreviewSource(esbuild, source);
      scope.postMessage(res.ok ? { id, ok: true, code: res.code } : { id, ok: false, diagnostics: res.diagnostics });
    } catch (err) {
      scope.postMessage({ id, ok: false, diagnostics: [{ line: 1, column: 1, text: err instanceof Error ? err.message : String(err) }] });
    }
  })();
};
