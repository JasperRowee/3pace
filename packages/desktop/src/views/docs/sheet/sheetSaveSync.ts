/**
 * Base-carrying workbook saves for the desktop sheet editor (6.2 收口 · #3).
 *
 *  - `base` is the last workbook the server confirmed; every save is `buildSheetSave(base, local)` — a per-cell patch
 *    naming the values it was made from (huge structural edits: full workbook + base fingerprint).
 *  - single flight: edits made while a save is in flight go out in the next save, holding only the new cells.
 *  - whatever the server answers (save echo, 409 conflict, SSE push) is the new base; pending local edits are
 *    rebased onto it (my pending cells win, every other cell keeps the server value), so another device's edits to
 *    other cells are never overwritten and appear locally.
 *  - a refused save (read-only / project policy approval card, network failure) keeps the local draft and is
 *    reported once; it is not retried in a loop.
 */
import { applySheetWorkbookPatch, buildSheetSave, diffSheetWorkbook, sameSheetWorkbook, type SheetSave, type SheetTab } from "@3pace/shared";

export interface SheetSaveResponse {
  status: number;
  data: { ok?: boolean; code?: string; status?: string; reason?: string; error?: string; message?: string; conflicts?: string[]; doc?: { sheets?: SheetTab[] } } | null;
}

export interface SheetSaveSyncOptions {
  base: SheetTab[];
  send: (save: SheetSave) => Promise<SheetSaveResponse>;
  /** the local workbook changed because server state was merged in */
  onLocal: (sheets: SheetTab[]) => void;
  onNotice: (message: string) => void;
}

const MAX_CONFLICT_RETRIES = 3;

const isEmptySave = (save: SheetSave) => "sheetPatch" in save && save.sheetPatch.cells.length === 0 && save.sheetPatch.tabs.length === 0 && !save.sheetPatch.order;

export class SheetSaveSync {
  private base: SheetTab[];
  private local: SheetTab[];
  private inflight: Promise<void> | null = null;
  /** workbooks of the last confirmed saves: a late SSE echo of one of them is ours, not a foreign change */
  private confirmed: SheetTab[][] = [];

  constructor(private readonly opts: SheetSaveSyncOptions) {
    this.base = opts.base;
    this.local = opts.base;
  }

  current(): SheetTab[] {
    return this.local;
  }

  /** has the local workbook edits the server has not confirmed yet? */
  pending(): boolean {
    return !isEmptySave(buildSheetSave(this.base, this.local));
  }

  setLocal(next: SheetTab[]): void {
    this.local = next;
    this.inflight ??= this.loop().finally(() => {
      this.inflight = null;
    });
  }

  /** resolves when no save is in flight */
  async idle(): Promise<void> {
    while (this.inflight) await this.inflight;
  }

  /**
   * New server state (save echo, conflict answer or a push). `sent` is the workbook a successful save was built
   * from: when the server holds exactly it, the base becomes that object (no re-render, structural sharing kept).
   */
  receive(server: SheetTab[], sent?: SheetTab[], authoritative = false): void {
    if (sent && sameSheetWorkbook(server, sent)) {
      // our save landed as sent: base = that object (no re-render, structural sharing kept)
      this.base = sent;
      this.confirmed = [sent, ...this.confirmed].slice(0, 4);
      return;
    }
    if (sameSheetWorkbook(server, this.local)) {
      this.base = this.local;
      return;
    }
    // a late echo (SSE) of a save of ours that the base already covers
    if (!sent && !authoritative && this.confirmed.some((c) => sameSheetWorkbook(server, c))) return;
    const mine = diffSheetWorkbook(this.base, this.local);
    const merged = applySheetWorkbookPatch(server, mine, { force: true });
    this.base = server;
    this.local = merged.ok ? merged.sheets : server;
    this.opts.onLocal(this.local);
  }

  private async loop(): Promise<void> {
    let conflicts = 0;
    for (;;) {
      const sent = this.local;
      const save = buildSheetSave(this.base, sent);
      if (isEmptySave(save)) return;
      let res: SheetSaveResponse;
      try {
        res = await this.opts.send(save);
      } catch {
        res = { status: 0, data: null };
      }
      const sheets = res.data?.doc?.sheets;
      if (res.status === 200 && res.data?.ok !== false && Array.isArray(sheets)) {
        conflicts = 0;
        this.receive(sheets, sent);
        continue;
      }
      if (res.status === 409 && Array.isArray(sheets) && conflicts < MAX_CONFLICT_RETRIES) {
        conflicts += 1;
        this.receive(sheets, undefined, true); // the server's current state, whatever it resembles
        continue;
      }
      const why = res.data?.reason ?? res.data?.message ?? res.data?.error ?? (res.status === 0 ? "连不上本机服务" : `HTTP ${res.status}`);
      this.opts.onNotice(`表格未保存：${why}`);
      return;
    }
  }
}
