/** Undo / redo of design ops. One user gesture (same `mergeKey`, not sealed) is one step. */
import type { DesignOp } from "../ops/schema.ts";

export interface CommandEntry {
  ops: DesignOp[];
  inverse: DesignOp[];
  label: string;
  mergeKey?: string;
}

export class CommandStack {
  private past: CommandEntry[] = [];
  private future: CommandEntry[] = [];
  private openKey: string | null = null;

  constructor(private readonly limit = 200) {}

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get size(): number {
    return this.past.length;
  }

  push(entry: CommandEntry): void {
    this.future = [];
    const top = this.past[this.past.length - 1];
    if (entry.mergeKey && top && this.openKey === entry.mergeKey && top.mergeKey === entry.mergeKey) {
      top.ops = [...top.ops, ...entry.ops];
      top.inverse = [...entry.inverse, ...top.inverse];
      return;
    }
    this.past.push({ ...entry, ops: [...entry.ops], inverse: [...entry.inverse] });
    this.openKey = entry.mergeKey ?? null;
    if (this.past.length > this.limit) this.past.splice(0, this.past.length - this.limit);
  }

  /** Ends the current gesture: the next push with the same mergeKey starts a new step. */
  sealGesture(): void {
    this.openKey = null;
  }

  undo(): CommandEntry | null {
    const e = this.past.pop();
    if (!e) return null;
    this.future.push(e);
    this.openKey = null;
    return e;
  }

  redo(): CommandEntry | null {
    const e = this.future.pop();
    if (!e) return null;
    this.past.push(e);
    this.openKey = null;
    return e;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.openKey = null;
  }
}
