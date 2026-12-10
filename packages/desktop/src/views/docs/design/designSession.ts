/**
 * One open design doc: the scene (single source of truth for the canvas, layer tree and inspector), the command
 * stack (every gesture is ops + inverse ops) and the canonical body that is autosaved. Pure — no React, no DOM.
 */
import {
  CommandStack,
  applyDesignOps,
  diffScenes,
  emptyDesignScene,
  isDesignContent,
  isUntouchedStarterHtml,
  parseScene,
  serializeScene,
  type ApplyResult,
  type DesignOp,
  type DesignScene,
  type ParseReport,
} from "@3pace/canvas-core";

export type OpenedDesign =
  | { kind: "scene"; scene: DesignScene; converted: boolean; report: ParseReport | null }
  | { kind: "legacy"; html: string };

/**
 * Body → scene. Empty bodies and the untouched starter HTML become a fresh vector design (written on first edit);
 * any other HTML is legacy user work and is never rewritten here.
 */
export function openDesignContent(content: string | null | undefined): OpenedDesign {
  const text = content ?? "";
  if (isDesignContent(text)) {
    const { scene, report } = parseScene(text);
    return { kind: "scene", scene, converted: false, report };
  }
  if (!text.trim() || isUntouchedStarterHtml(text)) return { kind: "scene", scene: emptyDesignScene(), converted: true, report: null };
  return { kind: "legacy", html: text };
}

export interface ApplyMeta {
  label: string;
  /** same key while a gesture is open (drag / slider scrub) → one undo step */
  mergeKey?: string;
}

export class DesignSession {
  scene: DesignScene;
  private readonly stack = new CommandStack(200);
  private saved: string;
  private cache: { scene: DesignScene; text: string } | null = null;

  constructor(scene: DesignScene, savedContent?: string) {
    this.scene = scene;
    this.saved = savedContent ?? this.content();
  }

  apply(ops: DesignOp[], meta: ApplyMeta): ApplyResult {
    if (ops.length === 0) return { ok: true, scene: this.scene, touched: [] };
    const before = this.scene;
    const res = applyDesignOps(before, ops, { skipSizeCheck: true });
    if (!res.ok) return res;
    this.stack.push({ ops, inverse: diffScenes(res.scene, before), label: meta.label, ...(meta.mergeKey ? { mergeKey: meta.mergeKey } : {}) });
    this.scene = res.scene;
    return res;
  }

  sealGesture(): void {
    this.stack.sealGesture();
  }

  undo(): boolean {
    const e = this.stack.undo();
    if (!e) return false;
    const r = applyDesignOps(this.scene, e.inverse, { force: true, skipSizeCheck: true });
    if (r.ok) this.scene = r.scene;
    return r.ok;
  }

  redo(): boolean {
    const e = this.stack.redo();
    if (!e) return false;
    const r = applyDesignOps(this.scene, e.ops, { force: true, skipSizeCheck: true });
    if (r.ok) this.scene = r.scene;
    return r.ok;
  }

  history(): { canUndo: boolean; canRedo: boolean; size: number } {
    return { canUndo: this.stack.canUndo, canRedo: this.stack.canRedo, size: this.stack.size };
  }

  content(): string {
    if (this.cache?.scene !== this.scene) this.cache = { scene: this.scene, text: serializeScene(this.scene) };
    return this.cache.text;
  }

  dirty(): boolean {
    return this.content() !== this.saved;
  }

  markSaved(content: string): void {
    this.saved = content;
  }

  /**
   * Adopts a merged scene (local draft + a remote body): `serverContent` becomes the saved baseline, so the draft
   * stays dirty and is saved on top of it. The undo history is cleared (its inverses were computed on the old scene).
   */
  adoptMerged(scene: DesignScene, serverContent: string): void {
    this.scene = scene;
    this.saved = serverContent;
    this.stack.clear();
  }

  /** Drops the local draft for a server body (conflict resolved as "take theirs"). */
  replaceWith(content: string): boolean {
    const opened = openDesignContent(content);
    if (opened.kind !== "scene") return false;
    this.scene = opened.scene;
    this.saved = this.content();
    this.stack.clear();
    return true;
  }

  /** A body that arrived from elsewhere (AI write, version restore, another device). True when it replaced the scene. */
  receiveExternal(content: string): boolean {
    if (content === this.saved || content === this.content()) return false;
    const opened = openDesignContent(content);
    if (opened.kind !== "scene") return false;
    this.scene = opened.scene;
    this.saved = content;
    this.stack.clear();
    return true;
  }
}
