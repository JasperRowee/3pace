/**
 * Autosave ⇄ server sync for one open slide doc (pure; same contract as the design editor's DesignSync). Every save
 * is `PATCH {content, baseFingerprint}` — never `slides` (server-derived) or any other field. A body that arrives
 * while edits are pending is merged per entity (3-way: canvas-core `mergeScenes3` for the slide canvases + slide
 * metadata / deck settings by key); a stale save merges with the returned server body and retries; edits to the same
 * entity on both sides are a conflict (the draft is kept, autosave pauses until `resolve`).
 */
import { docContentFingerprint } from "@3pace/shared";
import { deckStructureProblem, entityJson, isSlideContent, mergeScenes3, parseDeck, type SlideDeck, type SlideMeta } from "@3pace/canvas-core";
import type { SlideSession } from "./slideSession.ts";

export type SlideSaveResult = { kind: "saved"; stamp?: number } | { kind: "stale"; serverContent: string; stamp?: number } | { kind: "error"; error: string; code?: string };

export interface SlideSyncDeps {
  save: (content: string, baseFingerprint: string) => Promise<SlideSaveResult>;
}

export interface SlideSyncConflict {
  keys: string[];
  serverContent: string;
  stamp?: number;
}

export type FlushOutcome = "clean" | "saved" | "conflict" | "error";
export type ReceiveOutcome = "ignored" | "replaced" | "merged" | "conflict";

export interface DeckMerge3 {
  deck: SlideDeck;
  conflicts: string[];
}

/** Entity-level 3-way merge of two decks against their base; `local` wins conflicts (reported). */
export function mergeDecks3(base: SlideDeck, local: SlideDeck, remote: SlideDeck): DeckMerge3 {
  const m = mergeScenes3(base.scene, local.scene, remote.scene);
  const conflicts = [...m.conflicts];
  const slides = new Map<string, SlideMeta>();
  for (const id of new Set([...base.slides.keys(), ...local.slides.keys(), ...remote.slides.keys()])) {
    const [b, l, r] = [entityJson(base.slides.get(id)), entityJson(local.slides.get(id)), entityJson(remote.slides.get(id))];
    let pick: SlideMeta | undefined;
    if (l === r || r === b) pick = local.slides.get(id);
    else if (l === b) pick = remote.slides.get(id);
    else {
      conflicts.push(`slide:${id}`);
      pick = local.slides.get(id);
    }
    // metadata follows its page: a page dropped by the scene merge takes its metadata with it
    if (pick && m.scene.pages.has(id)) slides.set(id, pick);
  }
  for (const id of m.scene.pages.keys()) {
    if (!slides.has(id)) {
      const fallback = local.slides.get(id) ?? remote.slides.get(id);
      if (fallback) slides.set(id, fallback);
    }
  }
  const settingsChanged = (d: SlideDeck) => d.deck.aspect !== base.deck.aspect || d.deck.theme !== base.deck.theme;
  if (settingsChanged(local) && settingsChanged(remote) && entityJson(local.deck) !== entityJson(remote.deck)) conflicts.push("deck:main");
  const deck: SlideDeck = { v: 1, deck: { ...(settingsChanged(local) || !settingsChanged(remote) ? local.deck : remote.deck) }, slides, scene: m.scene };
  const problem = deckStructureProblem(deck);
  if (problem && !conflicts.length) conflicts.push("deck:structure");
  return { deck, conflicts };
}

const OWN_ECHOES = 8;
const deckOf = (text: string): SlideDeck => parseDeck(text).deck;

export class SlideSync {
  private base: string;
  private readonly ownSaves: string[] = [];
  private stamp: number | undefined;
  conflict: SlideSyncConflict | null = null;
  lastError: string | null = null;

  constructor(
    private readonly session: SlideSession,
    serverContent: string,
    private readonly deps: SlideSyncDeps,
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
        if (this.session.content() === text) this.session.markSaved(text);
        return "saved";
      }
      if (r.kind === "error") {
        this.lastError = r.error;
        return "error";
      }
      const merged = this.receive(r.serverContent, r.stamp);
      if (merged === "conflict") return "conflict";
      // a legacy server body (not a deck) is the base the migration is written over
      if (merged === "ignored" && !isSlideContent(r.serverContent)) this.base = r.serverContent;
    }
    return "error";
  }

  receive(remote: string, serverStamp?: number): ReceiveOutcome {
    const stamp = validStamp(serverStamp);
    if (stamp !== undefined && this.stamp !== undefined) {
      if (stamp < this.stamp) return "ignored";
      if (stamp === this.stamp && remote !== this.base && this.ownSaves.includes(remote)) return "ignored";
    } else if (stamp === undefined && this.ownSaves.includes(remote) && remote !== this.base) {
      return "ignored";
    }
    this.observe(stamp);
    if (remote === this.base || remote === this.session.content()) {
      if (remote === this.session.content()) {
        this.base = remote;
        this.session.markSaved(remote);
      }
      return "ignored";
    }
    if (!isSlideContent(remote)) return "ignored";
    if (!this.session.dirty()) {
      this.session.replaceWith(remote);
      this.base = remote;
      return "replaced";
    }
    const baseDeck = isSlideContent(this.base) ? deckOf(this.base) : this.session.deck;
    const m = mergeDecks3(baseDeck, this.session.deck, deckOf(remote));
    if (m.conflicts.length) {
      this.conflict = { keys: m.conflicts, serverContent: remote, ...(stamp !== undefined ? { stamp } : {}) };
      return "conflict";
    }
    this.session.adoptMerged(m.deck, remote);
    this.base = remote;
    return "merged";
  }

  /** "mine" = my version of every conflicting entity on top of the server body; "theirs" = the server's. */
  resolve(choice: "mine" | "theirs"): void {
    const c = this.conflict;
    if (!c) return;
    this.conflict = null;
    const base = isSlideContent(this.base) ? deckOf(this.base) : this.session.deck;
    const remote = deckOf(c.serverContent);
    const merged = choice === "mine" ? mergeDecks3(base, this.session.deck, remote) : mergeDecks3(base, remote, this.session.deck);
    this.base = c.serverContent;
    if (deckStructureProblem(merged.deck)) {
      this.session.replaceWith(c.serverContent);
      return;
    }
    this.session.adoptMerged(merged.deck, c.serverContent);
    if (this.session.content() === c.serverContent) this.session.replaceWith(c.serverContent);
  }

  private observe(stamp: number | undefined): void {
    if (stamp !== undefined && (this.stamp === undefined || stamp > this.stamp)) this.stamp = stamp;
  }
}

function validStamp(v: number | undefined): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
