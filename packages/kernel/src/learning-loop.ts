/** @3pace/kernel learning loop: reflection gating, memory patching, staleness lifecycle, and approval queue. */

export type LearningMode = 'auto' | 'approve' | 'off';
export type LearningArtifactKind = 'memory_patch' | 'wiki_note' | 'skill_draft';
export type LearningStatus = 'active' | 'stale' | 'archived' | 'pending_approval';
export type LearningScope = 'ui' | 'backend' | 'ops' | 'general';

export const STALE_AFTER_MS = 14 * 86_400_000;
export const ARCHIVE_AFTER_MS = 30 * 86_400_000;
export const MIN_TOOL_STEPS = 3;

export interface LearningEntry {
  readonly id: string;
  readonly kind: LearningArtifactKind;
  readonly topicKey: string;
  readonly scope: LearningScope;
  readonly status: LearningStatus;
  readonly body: string;
  readonly origin: 'self' | 'user';
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastUsedAt?: number;
  readonly supersedes?: readonly string[];
  readonly revision: number;
}

export interface TurnReflectionInput {
  readonly userText: string;
  readonly replyText: string;
  readonly toolSteps: number;
  readonly retries: number;
  readonly userCorrected?: boolean;
  readonly isPass?: boolean;
}

export interface LearningProposal {
  readonly id: string;
  readonly kind: LearningArtifactKind;
  readonly topicKey: string;
  readonly scope?: LearningScope;
  readonly body: string;
  readonly origin?: 'self' | 'user';
  readonly reason: 'correction' | 'complex' | 'lesson';
}

export interface SkillLifecycleReport {
  readonly entries: readonly LearningEntry[]; readonly staled: readonly string[]; readonly archived: readonly string[]; readonly changed: boolean;
}
export interface MemoryPatchResult {
  readonly entries: readonly LearningEntry[]; readonly applied: LearningEntry; readonly replaced: readonly string[];
}
export interface LearningLoopOptions {
  readonly mode?: LearningMode; readonly entries?: readonly LearningEntry[]; readonly now?: () => number; readonly maxPending?: number;
}
export interface ProposeResult { readonly outcome: 'skipped' | 'applied' | 'queued'; readonly entry?: LearningEntry; }
export interface LearningLoopSnapshot {
  readonly mode: LearningMode; readonly entries: readonly LearningEntry[]; readonly pending: readonly LearningProposal[];
}

const DEFAULT_MAX_PENDING = 50;
const EMPTY_IDS: readonly string[] = Object.freeze([]);
const UI_SCOPE_RE = /\b(?:css|ui|layout|button)\b|界面|样式/i;
const BACKEND_SCOPE_RE = /\b(?:api|server|db|sql)\b|接口/i;
const OPS_SCOPE_RE = /\b(?:deploy|build|release|ci)\b|打包|发布/i;
const GREETING_ACK_RE = /\b(?:hi|hello|thanks|ok)\b|好的|谢谢|收到|嗯/i;
const CORRECTION_RE = /不对|错了|不是这样|别再|\b(?:wrong|actually|instead)\b/i;
const LESSON_RE = /以后|下次|记住|\b(?:always|never|prefer|from now on|remember)\b/i;

function normalizeMode(raw: unknown): LearningMode {
  return raw === 'auto' || raw === 'approve' || raw === 'off' ? raw : 'approve';
}

function newestOf(list: readonly LearningEntry[]): LearningEntry | undefined {
  let best: LearningEntry | undefined;
  for (const item of list) {
    if (!best || item.updatedAt > best.updatedAt || (item.updatedAt === best.updatedAt && item.revision > best.revision)) best = item;
  }
  return best;
}

export function normalizeTopicKey(s: string): string {
  return s.trim().toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 64);
}

export function inferScope(text: string): LearningScope {
  if (UI_SCOPE_RE.test(text)) return 'ui';
  if (BACKEND_SCOPE_RE.test(text)) return 'backend';
  if (OPS_SCOPE_RE.test(text)) return 'ops';
  return 'general';
}

export function shouldReflectOnTurn(i: TurnReflectionInput): boolean {
  if (i.isPass) return false;
  if (i.userCorrected || i.toolSteps + i.retries >= MIN_TOOL_STEPS) return true;
  const trimmed = i.userText.trim();
  const hasSignal = CORRECTION_RE.test(trimmed) || LESSON_RE.test(trimmed);
  if (trimmed.length <= 12 && GREETING_ACK_RE.test(trimmed) && !hasSignal) return false;
  return hasSignal;
}

export function applyMemoryPatch(existing: readonly LearningEntry[], p: LearningProposal, now: number): MemoryPatchResult {
  const key = normalizeTopicKey(p.topicKey);
  if (key.length === 0) throw new Error('learning: empty topicKey');
  if (existing.some((e) => e.id === p.id)) throw new Error(`learning: duplicate id "${p.id}"`);

  const body = p.body.trim();
  const conflicts = existing.filter(
    (e) => e.kind === p.kind && normalizeTopicKey(e.topicKey) === key && (e.status === 'active' || e.status === 'stale'),
  );
  const newestActive = newestOf(conflicts.filter((c) => c.status === 'active'));
  if (newestActive && newestActive.body.trim() === body) {
    const others = conflicts.filter((c) => c !== newestActive);
    const otherSet = new Set(others);
    const replaced = others.length > 0 ? Object.freeze(others.map((c) => c.id)) : EMPTY_IDS;
    const supersedes = replaced.length > 0 ? Object.freeze([...(newestActive.supersedes ?? []), ...replaced]) : newestActive.supersedes;
    const origin: 'self' | 'user' = newestActive.origin === 'user' || p.origin === 'user' ? 'user' : newestActive.origin;
    const refreshed: LearningEntry = Object.freeze({ ...newestActive, origin, updatedAt: now, lastUsedAt: now, ...(supersedes ? { supersedes } : {}) });
    const next = existing
      .map((e) => (e === newestActive ? refreshed : otherSet.has(e) ? Object.freeze({ ...e, status: 'archived' as const, updatedAt: now }) : e))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return Object.freeze({ entries: Object.freeze(next), applied: refreshed, replaced });
  }

  const conflictSet = new Set(conflicts);
  const conflictIds = Object.freeze(conflicts.map((c) => c.id));
  const newestConflict = newestOf(conflicts);
  const maxRevision = conflicts.reduce((max, c) => (c.revision > max ? c.revision : max), 0);
  const applied: LearningEntry = Object.freeze({
    id: p.id, kind: p.kind, topicKey: key,
    scope: p.scope ?? inferScope(body), status: 'active', body, origin: p.origin ?? 'self',
    createdAt: newestConflict ? newestConflict.createdAt : now, updatedAt: now, lastUsedAt: now,
    ...(conflictIds.length > 0 ? { supersedes: conflictIds } : {}),
    revision: maxRevision + 1,
  });
  const next = [
    applied,
    ...existing.map((e) => (conflictSet.has(e) ? Object.freeze({ ...e, status: 'archived' as const, updatedAt: now }) : e)),
  ].sort((a, b) => b.updatedAt - a.updatedAt);
  return Object.freeze({ entries: Object.freeze(next), applied, replaced: conflictIds });
}

export function reconcileArtifactStaleness(entries: readonly LearningEntry[], now: number): SkillLifecycleReport {
  const staled: string[] = [];
  const archived: string[] = [];
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.origin !== 'self' || (entry.status !== 'active' && entry.status !== 'stale')) return entry;
    const idle = Math.max(0, now - (entry.lastUsedAt ?? entry.updatedAt));
    if (idle >= ARCHIVE_AFTER_MS) { changed = true; archived.push(entry.id); return Object.freeze({ ...entry, status: 'archived' as const }); }
    if (idle >= STALE_AFTER_MS && entry.status === 'active') { changed = true; staled.push(entry.id); return Object.freeze({ ...entry, status: 'stale' as const }); }
    return entry;
  });
  if (!changed) return Object.freeze({ entries, staled: EMPTY_IDS, archived: EMPTY_IDS, changed: false });
  return Object.freeze({ entries: Object.freeze(next), staled: Object.freeze(staled), archived: Object.freeze(archived), changed: true });
}

export class LearningLoop {
  #mode: LearningMode;
  #entries: readonly LearningEntry[];
  #pending: LearningProposal[] = [];
  readonly #now: () => number;
  readonly #maxPending: number;

  constructor(opts: LearningLoopOptions = {}) {
    this.#mode = opts.mode !== undefined ? normalizeMode(opts.mode) : 'approve';
    this.#entries = Object.freeze((opts.entries ?? []).map((e) => Object.freeze({ ...e })));
    this.#now = opts.now ?? Date.now;
    this.#maxPending = typeof opts.maxPending === 'number' && Number.isFinite(opts.maxPending) && opts.maxPending > 0 ? Math.floor(opts.maxPending) : DEFAULT_MAX_PENDING;
  }

  get mode(): LearningMode { return this.#mode; }
  get entries(): readonly LearningEntry[] { return Object.freeze([...this.#entries]); }
  get pending(): readonly LearningProposal[] { return Object.freeze([...this.#pending]); }
  setMode(m: LearningMode | string): void { this.#mode = normalizeMode(m); }

  propose(input: TurnReflectionInput, p: LearningProposal): ProposeResult {
    if (this.#mode === 'off' || !shouldReflectOnTurn(input)) return Object.freeze({ outcome: 'skipped' });
    const key = normalizeTopicKey(p.topicKey);
    if (key.length === 0) throw new Error('learning: empty topicKey');
    if (this.#entries.some((e) => e.id === p.id)) throw new Error(`learning: duplicate id "${p.id}"`);
    if (this.#mode === 'auto') {
      const res = applyMemoryPatch(this.#entries, p, this.#now());
      this.#entries = res.entries;
      this.#pending = this.#pending.filter((q) => q.id !== p.id && !(q.kind === p.kind && normalizeTopicKey(q.topicKey) === key));
      return Object.freeze({ outcome: 'applied', entry: res.applied });
    }
    this.#pending = this.#pending.filter((q) => q.id !== p.id && !(q.kind === p.kind && normalizeTopicKey(q.topicKey) === key));
    this.#pending.push(Object.freeze({ ...p }));
    while (this.#pending.length > this.#maxPending) this.#pending.shift();
    return Object.freeze({ outcome: 'queued' });
  }

  approve(id: string): LearningEntry | null {
    const idx = this.#pending.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const res = applyMemoryPatch(this.#entries, this.#pending[idx]!, this.#now());
    this.#pending.splice(idx, 1);
    this.#entries = res.entries;
    return res.applied;
  }

  reject(id: string): boolean {
    const idx = this.#pending.findIndex((p) => p.id === id);
    if (idx === -1) return false;
    this.#pending.splice(idx, 1);
    return true;
  }

  touch(ids: readonly string[]): readonly LearningEntry[] {
    if (ids.length === 0) return this.entries;
    const idSet = new Set(ids);
    const now = this.#now();
    let changed = false;
    const next = this.#entries.map((entry) => {
      if (!idSet.has(entry.id)) return entry;
      changed = true;
      return Object.freeze({ ...entry, lastUsedAt: now, status: entry.status === 'stale' ? ('active' as const) : entry.status });
    });
    if (changed) this.#entries = Object.freeze(next);
    return this.entries;
  }

  sweep(): SkillLifecycleReport {
    const report = reconcileArtifactStaleness(this.#entries, this.#now());
    if (report.changed) this.#entries = report.entries;
    return report;
  }

  toJSON(): LearningLoopSnapshot { return Object.freeze({ mode: this.#mode, entries: this.entries, pending: this.pending }); }
}
