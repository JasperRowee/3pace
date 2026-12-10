/** Track 9 upload queue: bounded concurrency, per-file status, retry, and an up-front size gate. */
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
export const UPLOAD_CONCURRENCY = 2;

export type UploadStatus = "queued" | "uploading" | "done" | "error" | "rejected";

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  status: UploadStatus;
  error?: string;
}

interface Entry<F> {
  item: UploadItem;
  file: F;
  settle: () => void;
}

let seq = 0;

export class UploadQueue<F extends { name: string; size: number }> {
  private readonly entries: Entry<F>[] = [];
  private active = 0;

  constructor(
    private readonly uploader: (file: F, item: UploadItem) => Promise<void>,
    private readonly opts: { concurrency?: number; maxBytes?: number; onChange?: (items: UploadItem[]) => void } = {},
  ) {}

  get items(): UploadItem[] {
    return this.entries.map((e) => e.item);
  }

  private notify(): void {
    this.opts.onChange?.(this.items.map((i) => ({ ...i })));
  }

  addAll(files: readonly F[]): Promise<void> {
    const maxBytes = this.opts.maxBytes ?? MAX_UPLOAD_BYTES;
    const waits: Promise<void>[] = [];
    for (const file of files) {
      const item: UploadItem = { id: `up_${++seq}`, name: file.name, size: file.size, status: "queued" };
      if (file.size > maxBytes) {
        item.status = "rejected";
        item.error = `超过 ${Math.round(maxBytes / 1048576)} MB 上限，请改用挂载目录或分卷`;
        this.entries.push({ item, file, settle: () => {} });
        continue;
      }
      waits.push(new Promise<void>((settle) => this.entries.push({ item, file, settle })));
    }
    this.pump();
    this.notify();
    return Promise.all(waits).then(() => undefined);
  }

  retry(id: string): Promise<void> {
    const entry = this.entries.find((e) => e.item.id === id);
    if (!entry || entry.item.status !== "error") return Promise.resolve();
    const wait = new Promise<void>((settle) => (entry.settle = settle));
    entry.item.status = "queued";
    entry.item.error = undefined;
    this.pump();
    this.notify();
    return wait;
  }

  private pump(): void {
    const limit = this.opts.concurrency ?? UPLOAD_CONCURRENCY;
    for (const entry of this.entries) {
      if (this.active >= limit) break;
      if (entry.item.status !== "queued") continue;
      this.active += 1;
      entry.item.status = "uploading";
      this.uploader(entry.file, entry.item)
        .then(
          () => {
            entry.item.status = "done";
          },
          (err: unknown) => {
            entry.item.status = "error";
            entry.item.error = err instanceof Error ? err.message : String(err);
          },
        )
        .finally(() => {
          this.active -= 1;
          entry.settle();
          this.pump();
          this.notify();
        });
    }
  }
}
