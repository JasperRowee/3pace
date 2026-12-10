/**
 * Lightweight code highlighting: lowlight (MIT) + a highlight.js (BSD-3-Clause) language subset. Colours come
 * from the monochrome `.hljs-*` rules in doc-editor.css (tokens only — no vendor theme, no hex colours).
 */
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { createLowlight } from "lowlight";

export const docLowlight = createLowlight({
  bash,
  c,
  cpp,
  css,
  diff,
  go,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  python,
  ruby,
  rust,
  sql,
  swift,
  typescript,
  xml,
  yaml,
});
docLowlight.registerAlias({ bash: ["sh", "shell", "zsh"], javascript: ["js", "jsx"], typescript: ["ts", "tsx"], xml: ["html", "svg"], yaml: ["yml"], python: ["py"], markdown: ["md"] });

export interface HlSegment {
  text: string;
  /** hljs class names, e.g. ["hljs-keyword"] */
  cls: string[];
}

/** Flattened highlight segments for a renderer (no HTML strings, no innerHTML). */
export function highlightSegments(code: string, language: string | null | undefined): HlSegment[] {
  const lang = (language ?? "").toLowerCase();
  if (!lang || !docLowlight.registered(lang)) return [{ text: code, cls: [] }];
  const tree = docLowlight.highlight(lang, code);
  const out: HlSegment[] = [];
  type HNode = { type: string; value?: string; children?: HNode[]; properties?: { className?: unknown } };
  const walk = (n: HNode, cls: string[]) => {
    if (n.type === "text") {
      out.push({ text: n.value ?? "", cls });
      return;
    }
    const own = Array.isArray(n.properties?.className) ? (n.properties!.className as string[]) : [];
    for (const ch of n.children ?? []) walk(ch, own.length ? [...cls, ...own] : cls);
  };
  walk(tree as unknown as HNode, []);
  return out;
}
