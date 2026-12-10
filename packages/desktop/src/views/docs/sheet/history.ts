/**
 * Op-based undo / redo. Every user action is ONE entry holding the exact inverse returned by `applySheetOps`, so undo
 * never depends on stale React closures or whole-workbook snapshots (the old stack lost entries between renders).
 */
import { applySheetOps, type SheetOp, type SheetTab } from "@3pace/shared";

interface Entry {
  label: string;
  /** ops that re-create the "after" state from the "before" state */
  redo: SheetOp[];
  /** ops that restore the "before" state from the "after" state */
  undo: SheetOp[];
}

export class SheetHistory {
  private past: Entry[] = [];
  private future: Entry[] = [];
  constructor(private readonly limit = 200) {}

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get undoLabel(): string | null {
    return this.past[this.past.length - 1]?.label ?? null;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }

  /** Applies a user action; null (and no stack change) when the ops are rejected. */
  apply(sheets: SheetTab[], ops: SheetOp[], label: string): SheetTab[] | null {
    const res = applySheetOps(sheets, ops);
    if (!res.ok) return null;
    this.past.push({ label, redo: ops, undo: res.inverse });
    if (this.past.length > this.limit) this.past.splice(0, this.past.length - this.limit);
    this.future = [];
    return res.sheets;
  }

  undo(sheets: SheetTab[]): SheetTab[] | null {
    const e = this.past.pop();
    if (!e) return null;
    const res = applySheetOps(sheets, e.undo);
    if (!res.ok) {
      // the workbook changed underneath (remote edit removed a sheet): drop the history rather than corrupt it
      this.clear();
      return null;
    }
    // the inverse of the undo is the most precise redo (it restores exactly what undo replaced)
    this.future.push({ label: e.label, redo: res.inverse, undo: e.undo });
    return res.sheets;
  }

  redo(sheets: SheetTab[]): SheetTab[] | null {
    const e = this.future.pop();
    if (!e) return null;
    const res = applySheetOps(sheets, e.redo);
    if (!res.ok) {
      this.clear();
      return null;
    }
    this.past.push({ label: e.label, redo: e.redo, undo: res.inverse });
    return res.sheets;
  }
}
