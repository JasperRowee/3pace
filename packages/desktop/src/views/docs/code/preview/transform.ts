/**
 * TS / JSX → sandbox JS with esbuild-wasm (runs inside the compile Worker; pure so it is testable in Node).
 * JSX targets the self-contained `__tpH` runtime injected by sandboxDocument (no React download);
 * `export default` becomes `__tpDefault`; module imports are refused — the sandbox has no network.
 */
import type { transform } from "esbuild-wasm";
import type { PreviewDiagnostic } from "./sandboxDocument.ts";

export interface EsbuildLike {
  transform: typeof transform;
}

export type TransformResult = { ok: true; code: string } | { ok: false; diagnostics: PreviewDiagnostic[] };

interface EsbuildMessage {
  text: string;
  location?: { line: number; column: number } | null;
}

const IMPORT_RE = /^\s*import\s+(?:[\w*{}\s,]+from\s+)?["'][^"']+["']/m;
const EXPORT_DEFAULT_RE = /^(\s*)export\s+default\s+/m;

export async function transformPreviewSource(esbuild: EsbuildLike, source: string): Promise<TransformResult> {
  const importMatch = IMPORT_RE.exec(source);
  if (importMatch) {
    const line = source.slice(0, importMatch.index + importMatch[0].search(/\S/)).split("\n").length;
    return {
      ok: false,
      diagnostics: [{ line, column: 1, text: "沙箱预览不支持 import 外部模块（无网络 / 文件系统访问）" }],
    };
  }
  // `export default <expr>` → assignable binding; other `export` keywords are dropped by esbuild's iife format
  const prepared = source.replace(EXPORT_DEFAULT_RE, "$1var __tpDefault = ");
  try {
    const res = await esbuild.transform(prepared, {
      loader: "tsx",
      format: "esm",
      target: "es2020",
      jsx: "transform",
      jsxFactory: "__tpH",
      jsxFragment: "__tpFragment",
      sourcemap: false,
      logLevel: "silent",
    });
    const code = res.code.replace(/^export\s*\{[^}]*\};?\s*$/gm, "").replace(/^export\s+(?=(?:const|let|var|function|class|async)\b)/gm, "");
    return { ok: true, code };
  } catch (err) {
    const errors = (err as { errors?: EsbuildMessage[] }).errors;
    if (Array.isArray(errors) && errors.length) {
      return {
        ok: false,
        diagnostics: errors.map((e) => ({
          line: e.location?.line ?? 1,
          column: (e.location?.column ?? 0) + 1,
          text: e.text,
        })),
      };
    }
    return { ok: false, diagnostics: [{ line: 1, column: 1, text: err instanceof Error ? err.message : String(err) }] };
  }
}
