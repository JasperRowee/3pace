import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, UploadQueue } from "../uploadQueue";

function deferred() {
  let resolve!: (v: boolean) => void;
  const promise = new Promise<boolean>((r) => (resolve = r));
  return { promise, resolve };
}

describe("UploadQueue", () => {
  it("runs at most 2 uploads at once and tracks per-file state", async () => {
    const pending = new Map<string, ReturnType<typeof deferred>>();
    let active = 0;
    let peak = 0;
    const q = new UploadQueue(async (f) => {
      active += 1;
      peak = Math.max(peak, active);
      const d = deferred();
      pending.set(f.name, d);
      const ok = await d.promise;
      active -= 1;
      if (!ok) throw new Error("boom");
    });
    const files = ["a", "b", "c", "d"].map((n) => ({ name: n, size: 10 }));
    const done = q.addAll(files);
    await Promise.resolve();
    expect(q.items.filter((i) => i.status === "uploading").map((i) => i.name)).toEqual(["a", "b"]);
    pending.get("a")!.resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    pending.get("b")!.resolve(false);
    await new Promise((r) => setTimeout(r, 0));
    pending.get("c")!.resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    pending.get("d")!.resolve(true);
    await done;
    expect(peak).toBe(2);
    expect(q.items.map((i) => [i.name, i.status])).toEqual([["a", "done"], ["b", "error"], ["c", "done"], ["d", "done"]]);
    expect(q.items[1]!.error).toBe("boom");

    const retry = q.retry(q.items[1]!.id);
    await Promise.resolve();
    pending.get("b")!.resolve(true);
    await retry;
    expect(q.items[1]!.status).toBe("done");
  });

  it("rejects oversize files up front without calling the uploader", async () => {
    let calls = 0;
    const q = new UploadQueue(async () => void (calls += 1));
    await q.addAll([{ name: "huge.mov", size: MAX_UPLOAD_BYTES + 1 }]);
    expect(calls).toBe(0);
    expect(q.items[0]).toMatchObject({ status: "rejected" });
    expect(q.items[0]!.error).toMatch(/64 MB/);
  });
});
