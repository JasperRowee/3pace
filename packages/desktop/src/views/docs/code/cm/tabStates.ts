/**
 * Per-tab CodeMirror EditorStates: each open file keeps its own document, selection and `history()` undo
 * stack. LRU-bounded; tabs with unsaved edits are never evicted (losing them would lose user work).
 */
import type { EditorState } from "@codemirror/state";

interface Entry {
  state: EditorState;
  savedText: string;
}

export class TabStateStore {
  private readonly entries = new Map<string, Entry>();
  private readonly max: number;

  constructor(opts: { max?: number } = {}) {
    this.max = Math.max(1, opts.max ?? 24);
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): EditorState | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    this.touch(key, e);
    return e.state;
  }

  savedText(key: string): string | undefined {
    return this.entries.get(key)?.savedText;
  }

  /** Stores the latest state; `savedText` defaults to the previous saved baseline (or the doc itself for a new tab). */
  set(key: string, state: EditorState, savedText?: string): void {
    const prev = this.entries.get(key);
    const entry: Entry = { state, savedText: savedText ?? prev?.savedText ?? state.doc.toString() };
    this.touch(key, entry);
    this.evict();
  }

  markSaved(key: string, text: string): void {
    const e = this.entries.get(key);
    if (e) e.savedText = text;
  }

  isDirty(key: string): boolean {
    const e = this.entries.get(key);
    return e ? e.state.doc.toString() !== e.savedText : false;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  rename(from: string, to: string): void {
    const e = this.entries.get(from);
    if (!e) return;
    this.entries.delete(from);
    this.entries.set(to, e);
  }

  private touch(key: string, entry: Entry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  private evict(): void {
    if (this.entries.size <= this.max) return;
    for (const [key, e] of this.entries) {
      if (this.entries.size <= this.max) break;
      if (e.state.doc.toString() !== e.savedText) continue;
      this.entries.delete(key);
    }
  }
}
