/**
 * Base CodeMirror 6 extension set for the code IDE: viewport rendering, multi-cursor, folding, search
 * (⌘F / ⌘G / ⌘⌥F), per-state `history()`, bracket matching, indentation — tuned per file-size profile.
 */
import { closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import type { FileTextProfile } from "../files/fileGuards.ts";
import { swissCodeAppearance } from "./theme.ts";

export interface CodeExtensionOptions {
  profile: FileTextProfile;
  readOnly: boolean;
  language: Extension | null;
  lineWrapping?: boolean;
  /** Extra extensions placed before the defaults (higher keymap precedence) */
  extra?: Extension[];
}

export function codeExtensions(opts: CodeExtensionOptions): Extension[] {
  const rich = opts.profile.highlight;
  const readOnly = opts.readOnly || opts.profile.readOnly;
  return [
    ...(opts.extra ?? []),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history({ newGroupDelay: 400 }),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    search({ top: true }),
    highlightSelectionMatches(),
    indentUnit.of("  "),
    EditorState.tabSize.of(2),
    ...(rich ? [foldGutter(), bracketMatching(), closeBrackets(), indentOnInput()] : []),
    ...(rich && opts.language ? [opts.language] : []),
    swissCodeAppearance(rich),
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    ...(opts.lineWrapping ? [EditorView.lineWrapping] : []),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
  ];
}
