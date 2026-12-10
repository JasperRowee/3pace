/**
 * Per-asset loads for the preview (audio decodes, WebCodecs probes) that are NOT tied to a React effect run:
 * a load keeps going across timeline edits, its result is accepted only by the request that started it (a token),
 * and anything no longer needed is aborted and forgotten so a later need starts a fresh load. No asset can be left
 * in a "loading" state that nothing will ever finish.
 */
export type PreloadEntry<T> = { status: "loading"; token: number; ctrl: AbortController } | { status: "ready"; value: T } | { status: "fallback" };

export class PreloadRegistry<T> {
  private readonly entries = new Map<string, PreloadEntry<T>>();
  private seq = 0;

  get(id: string): PreloadEntry<T> | undefined {
    return this.entries.get(id);
  }

  ready(id: string): T | null {
    const e = this.entries.get(id);
    return e?.status === "ready" ? e.value : null;
  }

  setFallback(id: string): void {
    const e = this.entries.get(id);
    if (e?.status === "loading") e.ctrl.abort();
    this.entries.set(id, { status: "fallback" });
  }

  /**
   * Starts loading `id` unless it is loading / loaded already. `run` resolves to the value, or null for "use the
   * fallback"; a throw is a fallback too. `onSettled` fires only for the request that is still current.
   */
  begin(id: string, run: (signal: AbortSignal) => Promise<T | null>, onSettled: (id: string, value: T | null) => void, dispose?: (value: T) => void): void {
    if (this.entries.has(id)) return;
    const token = ++this.seq;
    const ctrl = new AbortController();
    this.entries.set(id, { status: "loading", token, ctrl });
    const current = () => {
      const e = this.entries.get(id);
      return e?.status === "loading" && e.token === token && !ctrl.signal.aborted;
    };
    void run(ctrl.signal).then(
      (value) => {
        if (!current()) {
          if (value !== null) dispose?.(value); // outdated request: release what it produced
          return;
        }
        this.entries.set(id, value === null ? { status: "fallback" } : { status: "ready", value });
        onSettled(id, value);
      },
      () => {
        if (!current()) return;
        this.entries.set(id, { status: "fallback" });
        onSettled(id, null);
      },
    );
  }

  /** Aborts and forgets in-flight loads of assets that are no longer needed (they may be requested again later). */
  retain(needed: ReadonlySet<string>): void {
    for (const [id, e] of this.entries) {
      if (e.status === "loading" && !needed.has(id)) {
        e.ctrl.abort();
        this.entries.delete(id);
      }
    }
  }

  /** Aborts everything (unmount); returns the ready values so the caller can release them. */
  clear(): T[] {
    const out: T[] = [];
    for (const e of this.entries.values()) {
      if (e.status === "loading") e.ctrl.abort();
      if (e.status === "ready") out.push(e.value);
    }
    this.entries.clear();
    return out;
  }
}
