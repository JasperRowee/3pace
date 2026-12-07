import type { DocItem } from "@3pace/shared";

type Patch = Partial<DocItem>;
type Draft = { status: "saving" | "failed"; patch: Patch };
type Send = (id: string, patch: Patch) => Promise<boolean>;
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function settleDocSave(current: Draft | undefined, submitted: Draft, ok: boolean): Draft | undefined {
  if (current !== submitted) return current;
  return ok ? undefined : { status: "failed", patch: submitted.patch };
}

export class DocSaves {
  private drafts = new Map<string, Draft>();
  private restored = new Set<string>();
  private pending = new Map<string, Promise<boolean>>();
  private listeners = new Set<() => void>();

  constructor(private storage?: DraftStorage) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  get(id: string) {
    if (!this.restored.has(id)) {
      this.restored.add(id);
      try {
        const raw = this.storage?.getItem("3pace:doc-draft:" + id);
        if (raw) this.drafts.set(id, { status: "failed", patch: JSON.parse(raw) });
      } catch { /* The in-memory draft remains usable when storage is unavailable. */ }
    }
    return this.drafts.get(id);
  }

  private publish(id: string, draft?: Draft) {
    if (draft) this.drafts.set(id, draft);
    else this.drafts.delete(id);
    try {
      const key = "3pace:doc-draft:" + id;
      if (draft) this.storage?.setItem(key, JSON.stringify(draft.patch));
      else this.storage?.removeItem(key);
    } catch { /* Storage quotas must not interrupt the save. */ }
    this.listeners.forEach(listener => listener());
  }

  write(id: string, patch: Patch, send: Send): Promise<boolean> {
    const draft: Draft = { status: "saving", patch: { ...this.get(id)?.patch, ...patch } };
    this.publish(id, draft);
    const previous = this.pending.get(id);
    const request = (async () => {
      if (previous) await previous;
      if (this.get(id) !== draft) return false;
      let ok = false;
      try { ok = await send(id, draft.patch); } catch { /* Retain the draft for retry. */ }
      const current = this.get(id);
      const next = settleDocSave(current, draft, ok);
      if (next !== current) {
        this.publish(id, next);
        this.pending.delete(id);
      }
      return ok;
    })();
    this.pending.set(id, request);
    return request;
  }
}

export const docSaves = new DocSaves(typeof window === "undefined" ? undefined : window.sessionStorage);
