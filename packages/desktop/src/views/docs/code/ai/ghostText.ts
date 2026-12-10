/**
 * Tab ghost-text completion (Cursor-style inline suggestion).
 *
 * - Debounced (default 350ms) after *typing* with an empty selection; any later edit or cursor move aborts
 *   the in-flight request (AbortSignal) and clears the suggestion.
 * - Suggestion renders as a plain-text widget (`textContent`, never HTML).
 * - Tab accepts, Escape dismisses. Without a provider the extension is empty (feature off). The code IDE uses
 *   `createInlineCompletionProvider` (server `POST /api/code/inline-complete`).
 */
import { Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";

export interface GhostTextContext {
  prefix: string;
  suffix: string;
  pos: number;
  signal: AbortSignal;
}

export type GhostTextProvider = (ctx: GhostTextContext) => Promise<string | null>;

interface Suggestion {
  pos: number;
  text: string;
}

const setGhost = StateEffect.define<Suggestion | null>();

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: GhostWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-tp-ghost";
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.text;
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

const ghostField = StateField.define<Suggestion | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (tr.docChanged || tr.selection) return null;
    return value;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (s) =>
      s ? Decoration.set([Decoration.widget({ widget: new GhostWidget(s.text), side: 1 }).range(s.pos)]) : Decoration.none,
    ),
});

export function ghostSuggestion(state: EditorState): Suggestion | null {
  return state.field(ghostField, false) ?? null;
}

export function acceptGhostText(view: EditorView): boolean {
  const s = ghostSuggestion(view.state);
  if (!s || s.pos !== view.state.selection.main.head) return false;
  view.dispatch({
    changes: { from: s.pos, insert: s.text },
    selection: { anchor: s.pos + s.text.length },
    effects: setGhost.of(null),
    userEvent: "input.complete",
  });
  return true;
}

export function dismissGhostText(view: EditorView): boolean {
  if (!ghostSuggestion(view.state)) return false;
  view.dispatch({ effects: setGhost.of(null) });
  return true;
}

export function ghostText(opts: { provider: GhostTextProvider | null; debounceMs?: number }): Extension {
  const provider = opts.provider;
  if (!provider) return [];
  const debounceMs = opts.debounceMs ?? 350;

  const plugin = ViewPlugin.fromClass(
    class {
      private timer: ReturnType<typeof setTimeout> | null = null;
      private abort: AbortController | null = null;

      constructor(private readonly view: EditorView) {}

      update(u: ViewUpdate) {
        if (u.docChanged) {
          this.cancel();
          const typed = u.transactions.some((tr) => tr.isUserEvent("input.type") || tr.isUserEvent("delete"));
          if (typed && u.state.selection.main.empty) this.schedule();
        } else if (u.selectionSet) {
          this.cancel();
        }
      }

      private schedule() {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.request();
        }, debounceMs);
      }

      private async request() {
        const state = this.view.state;
        const pos = state.selection.main.head;
        const ac = new AbortController();
        this.abort = ac;
        let text: string | null = null;
        try {
          text = await provider!({ prefix: state.doc.sliceString(0, pos), suffix: state.doc.sliceString(pos), pos, signal: ac.signal });
        } catch {
          text = null;
        }
        if (ac.signal.aborted || this.abort !== ac) return;
        this.abort = null;
        if (!text || this.view.state.doc !== state.doc || this.view.state.selection.main.head !== pos) return;
        this.view.dispatch({ effects: setGhost.of({ pos, text }) });
      }

      private cancel() {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.abort?.abort();
        this.abort = null;
      }

      destroy() {
        this.cancel();
      }
    },
  );

  return [
    ghostField,
    plugin,
    Prec.highest(
      keymap.of([
        { key: "Tab", run: acceptGhostText },
        { key: "Escape", run: dismissGhostText },
      ]),
    ),
  ];
}
