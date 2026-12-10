/**
 * Autosave ⇄ server sync for one open design / image-layer doc (pure, no React / DOM). Every save names the server
 * body the draft was built on (`baseFingerprint`, the crud PATCH guard), so an AI write or another device's update
 * is never overwritten:
 *  - a body that arrives while the draft is clean replaces the scene;
 *  - one that arrives while edits are pending (inside the debounce window) is merged per entity (3-way, base = the
 *    last synced server body) and the merge is saved on top of it;
 *  - a stale save (the server moved before we heard about it) merges with the returned server body and retries once;
 *  - edits to the same entity on both sides are a conflict: the draft is kept, autosave pauses until `resolve`,
 *    which applies the user's choice to the conflicting entities ONLY (independent edits of both sides are kept);
 *  - echoes are ordered by the server revision (`doc.docRev`, monotonic): a body with an older stamp than the newest state we
 *    know is stale and ignored, while a newer stamp is a real change even if its body equals an earlier own save
 *    (version restore). Remembered own saves only break ties on an equal stamp (or when no stamp is known).
 */
import { docContentFingerprint } from "@3pace/shared";
import { isDesignContent, mergeScenes3, openSceneOrEmpty } from "./designSyncScene.ts";
import type { DesignSession } from "./designSession.ts";

/** `stamp` = the server revision (`doc.docRev`) after the request (absent when the server did not return the doc). */
export type DesignSaveResult = { kind: "saved"; stamp?: number } | { kind: "stale"; serverContent: string; stamp?: number } | { kind: "error"; error: string };

export interface DesignSyncDeps {
  save: (content: string, baseFingerprint: string) => Promise<DesignSaveResult>;
}

export interface DesignSyncConflict {
  keys: string[];
  serverContent: string;
  /** server stamp of `serverContent` */
  stamp?: number;
}

export type FlushOutcome = "clean" | "saved" | "conflict" | "error";
export type ReceiveOutcome = "ignored" | "replaced" | "merged" | "conflict";

const OWN_ECHOES = 8;

export class DesignSync {
  /** last server body the draft is based on (merge base + save fingerprint) */
  private base: string;
  private readonly ownSaves: string[] = [];
  /** newest server stamp seen (own saves included) */
  private stamp: number | undefined;
  conflict: DesignSyncConflict | null = null;
  lastError: string | null = null;

  constructor(
    private readonly session: DesignSession,
    serverContent: string,
    private readonly deps: DesignSyncDeps,
    serverStamp?: number,
  ) {
    this.base = serverContent;
    this.stamp = validStamp(serverStamp);
  }

  async flush(): Promise<FlushOutcome> {
    if (this.conflict) return "conflict";
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!this.session.dirty()) return "clean";
      const text = this.session.content();
      const r = await this.deps.save(text, docContentFingerprint(this.base));
      if (r.kind === "saved") {
        this.lastError = null;
        this.base = text;
        this.observe(r.stamp);
        this.ownSaves.push(text);
        if (this.ownSaves.length > OWN_ECHOES) this.ownSaves.shift();
        // edits made while the request was in flight stay dirty (the session kept changing)
        if (this.session.content() === text) this.session.markSaved(text);
        return "saved";
      }
      if (r.kind === "error") {
        this.lastError = r.error;
        return "error";
      }
      const merged = this.receive(r.serverContent, r.stamp);
      if (merged === "conflict") return "conflict";
    }
    return "error";
  }

  /** `serverStamp`: the server revision (`doc.docRev`) for `remote` (orders echoes; see the header). */
  receive(remote: string, serverStamp?: number): ReceiveOutcome {
    const stamp = validStamp(serverStamp);
    if (stamp !== undefined && this.stamp !== undefined) {
      if (stamp < this.stamp) return "ignored"; // stale echo of an older server state
      if (stamp === this.stamp && remote !== this.base && this.ownSaves.includes(remote)) return "ignored";
    } else if (stamp === undefined && this.ownSaves.includes(remote) && remote !== this.base) {
      return "ignored"; // no ordering available: best effort
    }
    this.observe(stamp);
    if (remote === this.base || remote === this.session.content()) {
      if (remote === this.session.content()) {
        this.base = remote;
        this.session.markSaved(remote);
      }
      return "ignored";
    }
    if (!isDesignContent(remote)) return "ignored";
    if (!this.session.dirty()) {
      this.session.replaceWith(remote);
      this.base = remote;
      return "replaced";
    }
    const m = mergeScenes3(openSceneOrEmpty(this.base), this.session.scene, openSceneOrEmpty(remote));
    if (m.conflicts.length) {
      this.conflict = { keys: m.conflicts, serverContent: remote, ...(stamp !== undefined ? { stamp } : {}) };
      return "conflict";
    }
    this.session.adoptMerged(m.scene, remote);
    this.base = remote;
    return "merged";
  }

  /**
   * Applies the user's choice to the conflicting entities only, on top of the server body: both sides' independent
   * edits are kept. "mine" = my version of every conflicting entity; "theirs" = the server's version.
   */
  resolve(choice: "mine" | "theirs"): void {
    const c = this.conflict;
    if (!c) return;
    this.conflict = null;
    const base = openSceneOrEmpty(this.base);
    const remote = openSceneOrEmpty(c.serverContent);
    // mergeScenes3 lets its 2nd argument win on conflicts; the 3rd side's independent edits are always merged in
    const merged = choice === "mine" ? mergeScenes3(base, this.session.scene, remote) : mergeScenes3(base, remote, this.session.scene);
    this.base = c.serverContent;
    this.session.adoptMerged(merged.scene, c.serverContent);
    // nothing of mine left beyond the server body: the draft is clean
    if (this.session.content() === c.serverContent) this.session.replaceWith(c.serverContent);
  }

  private observe(stamp: number | undefined): void {
    if (stamp !== undefined && (this.stamp === undefined || stamp > this.stamp)) this.stamp = stamp;
  }
}

function validStamp(v: number | undefined): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
