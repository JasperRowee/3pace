/**
 * One open slide doc: the deck (single source of truth for thumbnails, canvas, notes and inspector), the canvas-core
 * CommandStack (every gesture = concrete forward / inverse `patch_deck` ops from `applySlideOpsUndoable`, so undo /
 * redo are byte-exact) and the canonical deck body that is autosaved. Pure — no React, no DOM.
 *
 * It also speaks the design workspace's session contract (`scene` + `apply(DesignOp[])` …), so the shared konva
 * workspace (stage, smart guides, IME-safe text overlay, shortcuts) edits the current slide without a second canvas:
 * canvas gestures are wrapped into one `scene` slide op.
 */
import {
  CommandStack,
  applySlideOps,
  applySlideOpsUndoable,
  isSlideContent,
  legacyToDeck,
  serializeDeck,
  slideOrder,
  type ApplyResult,
  type DesignOp,
  type DesignScene,
  type LegacySlidePage,
  type LegacySource,
  type SlideDeck,
  type SlideOp,
} from "@3pace/canvas-core";

export interface OpenedSlides {
  deck: SlideDeck;
  /** where the deck came from: an existing deck body, or an in-memory migration of a legacy body (not written yet) */
  source: LegacySource;
  /** what a legacy body would lose in the deck model — non-empty = read-only preview, never written */
  losses: string[];
}

/** Body (+ legacy `doc.slides`) → deck. Legacy bodies are migrated in memory only; the first real edit writes the deck. */
export function openSlideContent(content: string | null | undefined, slides?: readonly LegacySlidePage[] | null): OpenedSlides {
  return legacyToDeck({ content: content ?? "", slides: slides ?? null });
}

export interface SlideApplyMeta {
  label: string;
  /** same key while a gesture is open (drag / slider scrub) → one undo step */
  mergeKey?: string;
}

export type SlideApplyOutcome = { ok: true } | { ok: false; code: string; reason: string };

export class SlideSession {
  deck: SlideDeck;
  readonly source: LegacySource;
  readonly losses: readonly string[];
  private readonly stack = new CommandStack(200);
  private saved: string;
  /** a migrated legacy deck is not "dirty" until the user really edits it (opening never writes) */
  private edited: boolean;
  private cache: { deck: SlideDeck; text: string } | null = null;

  constructor(opened: OpenedSlides, savedContent?: string) {
    this.deck = opened.deck;
    this.source = opened.source;
    this.losses = opened.losses ?? [];
    this.saved = savedContent ?? this.content();
    this.edited = opened.source === "deck";
  }

  /** Deck-level ops (thumbnails, inspector, notes, layouts …). */
  applySlide(ops: SlideOp[], meta: SlideApplyMeta): SlideApplyOutcome {
    if (this.losses.length) return { ok: false, code: "LOSSY_LEGACY", reason: "旧稿无法无损升级，当前为只读" };
    if (ops.length === 0) {
      this.stack.sealGesture();
      return { ok: true };
    }
    const r = applySlideOpsUndoable(this.deck, ops);
    if (!r.ok) return { ok: false, code: String(r.code), reason: r.reason };
    if (r.forward.length) {
      this.stack.push({ ops: r.forward as unknown as DesignOp[], inverse: r.inverse as unknown as DesignOp[], label: meta.label, ...(meta.mergeKey ? { mergeKey: meta.mergeKey } : {}) });
    }
    this.deck = r.deck;
    this.edited = true;
    return { ok: true };
  }

  /* ---------- design-workspace session contract (the konva canvas edits the current slide) ---------- */

  get scene(): DesignScene {
    return this.deck.scene;
  }

  apply(ops: DesignOp[], meta: SlideApplyMeta): ApplyResult {
    const r = this.applySlide([{ op: "scene", ops }], meta);
    if (!r.ok) return { ok: false, code: r.code as never, reason: r.reason, index: 0 };
    return { ok: true, scene: this.deck.scene, touched: [] };
  }

  sealGesture(): void {
    this.stack.sealGesture();
  }

  undo(): boolean {
    const e = this.stack.undo();
    if (!e) return false;
    return this.replay(e.inverse as unknown as SlideOp[]);
  }

  redo(): boolean {
    const e = this.stack.redo();
    if (!e) return false;
    return this.replay(e.ops as unknown as SlideOp[]);
  }

  private replay(ops: SlideOp[]): boolean {
    const r = applySlideOps(this.deck, ops, { internal: true, force: true });
    if (!r.ok) return false;
    this.deck = r.deck;
    this.edited = true;
    return true;
  }

  history(): { canUndo: boolean; canRedo: boolean; size: number } {
    return { canUndo: this.stack.canUndo, canRedo: this.stack.canRedo, size: this.stack.size };
  }

  /* ---------- persistence ---------- */

  content(): string {
    if (this.cache?.deck !== this.deck) this.cache = { deck: this.deck, text: serializeDeck(this.deck) };
    return this.cache.text;
  }

  dirty(): boolean {
    return this.losses.length === 0 && this.edited && this.content() !== this.saved;
  }

  markSaved(content: string): void {
    this.saved = content;
  }

  order(): string[] {
    return slideOrder(this.deck);
  }

  /** Adopts a merged deck (local draft + remote body): `serverContent` becomes the baseline; history is cleared. */
  adoptMerged(deck: SlideDeck, serverContent: string): void {
    this.deck = deck;
    this.saved = serverContent;
    this.edited = true;
    this.stack.clear();
  }

  /** Drops the local draft for a server deck body. */
  replaceWith(content: string): boolean {
    if (!isSlideContent(content)) return false;
    this.deck = openSlideContent(content).deck;
    this.saved = this.content();
    this.stack.clear();
    return true;
  }
}
