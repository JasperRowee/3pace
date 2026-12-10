/**
 * Track 3: file extension → CodeMirror 6 language. Language packs are lazy `import()`s so they split into
 * their own chunks and never weigh on first paint.
 */
import type { Extension } from "@codemirror/state";

export type CodeLanguageId =
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "python"
  | "json"
  | "markdown"
  | "css"
  | "html"
  | "yaml"
  | "shell"
  | "plain";

const EXT_MAP: Record<string, CodeLanguageId> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  py: "python",
  pyi: "python",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  vue: "html",
  svelte: "html",
  yml: "yaml",
  yaml: "yaml",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
};

const LABELS: Record<CodeLanguageId, string> = {
  typescript: "TypeScript",
  tsx: "TypeScript JSX",
  javascript: "JavaScript",
  jsx: "JavaScript JSX",
  python: "Python",
  json: "JSON",
  markdown: "Markdown",
  css: "CSS",
  html: "HTML",
  yaml: "YAML",
  shell: "Shell",
  plain: "Plain Text",
};

export function fileExtension(name: string): string {
  const base = name.split("/").pop() ?? name;
  const idx = base.lastIndexOf(".");
  return idx > 0 ? base.slice(idx + 1).toLowerCase() : "";
}

export function detectCodeLanguage(fileName: string): CodeLanguageId {
  return EXT_MAP[fileExtension(fileName)] ?? "plain";
}

export function languageLabel(id: CodeLanguageId): string {
  return LABELS[id];
}

/** Fence tag for prompts / capsules. */
export function fenceTag(fileName: string): string {
  return fileExtension(fileName);
}

/** Resolves the CodeMirror language support, or null for plain text / unsupported grammars. */
export async function loadLanguageSupport(id: CodeLanguageId): Promise<Extension | null> {
  switch (id) {
    case "typescript":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
    case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true });
    case "javascript":
      return (await import("@codemirror/lang-javascript")).javascript();
    case "jsx":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
    case "python":
      return (await import("@codemirror/lang-python")).python();
    case "json":
      return (await import("@codemirror/lang-json")).json();
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown();
    case "css":
      return (await import("@codemirror/lang-css")).css();
    case "html":
      return (await import("@codemirror/lang-html")).html();
    default:
      return null;
  }
}
