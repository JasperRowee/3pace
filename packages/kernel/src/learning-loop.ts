/** @3pace/kernel learning loop: reflection gating, memory patching, staleness lifecycle, and approval queue. */

export type LearningMode = 'auto' | 'approve' | 'off';
export type LearningArtifactKind = 'memory_patch' | 'wiki_note' | 'skill_draft';
export type LearningStatus = 'active' | 'stale' | 'archived' | 'pending_approval';
export type LearningScope = 'ui' | 'backend' | 'ops' | 'general';

export const STALE_AFTER_MS = 14 * 86_400_000;
export const ARCHIVE_AFTER_MS = 30 * 86_400_000;
export const MIN_TOOL_STEPS = 3;
export const DEFAULT_CONFIDENCE_THRESHOLD = 0.7;
export const MIN_SKILL_RECURRENCES = 3;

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
  readonly confidence?: number;
  readonly occurrences?: number;
}

export interface TurnReflectionInput {
  readonly userText: string;
  readonly replyText: string;
  readonly toolSteps: number;
  readonly retries: number;
  readonly userCorrected?: boolean;
  readonly isPass?: boolean;
}

export interface ObserveTurnInput extends TurnReflectionInput {
  readonly topicKey?: string;
  readonly body?: string;
  readonly scope?: LearningScope;
  readonly confidence?: number;
  readonly targetOrigin?: 'self' | 'user';
  readonly idPrefix?: string;
}

export interface ObserveTurnResult {
  readonly outcome: 'skipped' | 'applied' | 'queued';
  readonly entry?: LearningEntry;
  readonly recurrenceCount: number;
  readonly skillDraft?: {
    readonly outcome: 'applied' | 'pending_approval';
    readonly entry?: LearningEntry;
    readonly proposal?: LearningProposal;
  } | null;
}

export interface LearningProposal {
  readonly id: string;
  readonly kind: LearningArtifactKind;
  readonly topicKey: string;
  readonly scope?: LearningScope;
  readonly body: string;
  readonly origin?: 'self' | 'user';
  readonly reason: 'correction' | 'complex' | 'lesson';
  readonly confidence?: number;
  readonly occurrences?: number;
}

export interface SkillLifecycleReport {
  readonly entries: readonly LearningEntry[]; readonly staled: readonly string[]; readonly archived: readonly string[]; readonly changed: boolean;
}
export interface MemoryPatchResult {
  readonly entries: readonly LearningEntry[]; readonly applied: LearningEntry; readonly replaced: readonly string[];
}
export interface LearningLoopOptions {
  readonly mode?: LearningMode;
  readonly entries?: readonly LearningEntry[];
  readonly pending?: readonly LearningProposal[];
  readonly recurrences?: Readonly<Record<string, number>>;
  readonly confidenceThreshold?: number;
  readonly minSkillOccurrences?: number;
  readonly now?: () => number;
  readonly maxPending?: number;
}
export interface ProposeResult { readonly outcome: 'skipped' | 'applied' | 'queued'; readonly entry?: LearningEntry; }
export interface LearningLoopSnapshot {
  readonly mode: LearningMode;
  readonly entries: readonly LearningEntry[];
  readonly pending: readonly LearningProposal[];
  readonly recurrences?: Readonly<Record<string, number>>;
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
    const refreshed: LearningEntry = Object.freeze({
      ...newestActive,
      origin,
      updatedAt: now,
      lastUsedAt: now,
      ...(supersedes ? { supersedes } : {}),
      ...(p.confidence !== undefined ? { confidence: p.confidence } : {}),
      ...(p.occurrences !== undefined ? { occurrences: p.occurrences } : {}),
    });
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
    ...(p.confidence !== undefined ? { confidence: p.confidence } : {}),
    ...(p.occurrences !== undefined ? { occurrences: p.occurrences } : {}),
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

function inferConfidence(input: TurnReflectionInput): number {
  const trimmed = input.userText.trim();
  if (input.userCorrected || CORRECTION_RE.test(trimmed)) return 0.85;
  if (LESSON_RE.test(trimmed)) return 0.8;
  if (input.toolSteps + input.retries >= MIN_TOOL_STEPS) return 0.75;
  return 0.5;
}

function inferReason(input: TurnReflectionInput): 'correction' | 'complex' | 'lesson' {
  const trimmed = input.userText.trim();
  if (input.userCorrected || CORRECTION_RE.test(trimmed)) return 'correction';
  if (LESSON_RE.test(trimmed)) return 'lesson';
  return 'complex';
}

export class LearningLoop {
  #mode: LearningMode;
  #entries: readonly LearningEntry[];
  #pending: LearningProposal[] = [];
  #recurrences = new Map<string, number>();
  readonly #confidenceThreshold: number;
  readonly #minSkillOccurrences: number;
  readonly #now: () => number;
  readonly #maxPending: number;
  #seq = 0;

  constructor(opts: LearningLoopOptions = {}) {
    this.#mode = opts.mode !== undefined ? normalizeMode(opts.mode) : 'approve';
    this.#entries = Object.freeze((opts.entries ?? []).map((e) => Object.freeze({ ...e })));
    this.#now = opts.now ?? Date.now;
    this.#maxPending = typeof opts.maxPending === 'number' && Number.isFinite(opts.maxPending) && opts.maxPending > 0 ? Math.floor(opts.maxPending) : DEFAULT_MAX_PENDING;
    this.#confidenceThreshold =
      typeof opts.confidenceThreshold === 'number' && Number.isFinite(opts.confidenceThreshold)
        ? Math.max(0, Math.min(1, opts.confidenceThreshold))
        : DEFAULT_CONFIDENCE_THRESHOLD;
    this.#minSkillOccurrences =
      typeof opts.minSkillOccurrences === 'number' && Number.isFinite(opts.minSkillOccurrences) && opts.minSkillOccurrences >= 1
        ? Math.floor(opts.minSkillOccurrences)
        : MIN_SKILL_RECURRENCES;
    if (Array.isArray(opts.pending)) {
      for (const p of opts.pending.slice(-this.#maxPending)) {
        if (p && typeof p.id === 'string' && typeof p.topicKey === 'string' && typeof p.body === 'string') {
          this.#pending.push(Object.freeze({ ...p }));
        }
      }
    }
    if (opts.recurrences && typeof opts.recurrences === 'object') {
      for (const [k, v] of Object.entries(opts.recurrences)) {
        const norm = normalizeTopicKey(k);
        if (norm && typeof v === 'number' && Number.isFinite(v) && v > 0) {
          this.#recurrences.set(norm, Math.floor(v));
        }
      }
    }
  }

  get mode(): LearningMode { return this.#mode; }
  get entries(): readonly LearningEntry[] { return Object.freeze([...this.#entries]); }
  get pending(): readonly LearningProposal[] { return Object.freeze([...this.#pending]); }
  setMode(m: LearningMode | string): void { this.#mode = normalizeMode(m); }

  private nextProposalId(prefix: string): string {
    this.#seq += 1;
    let candidate = `${prefix}_${this.#now()}_${this.#seq}`;
    while (this.#entries.some((e) => e.id === candidate) || this.#pending.some((p) => p.id === candidate)) {
      this.#seq += 1;
      candidate = `${prefix}_${this.#now()}_${this.#seq}`;
    }
    return candidate;
  }

  private hasUserOriginEntry(kind: LearningArtifactKind, key: string): boolean {
    return this.#entries.some(
      (e) =>
        e.kind === kind &&
        normalizeTopicKey(e.topicKey) === key &&
        e.origin === 'user' &&
        (e.status === 'active' || e.status === 'stale'),
    );
  }

  observeTurn(input: ObserveTurnInput): ObserveTurnResult {
    if (this.#mode === 'off' || !shouldReflectOnTurn(input)) {
      return Object.freeze({ outcome: 'skipped', recurrenceCount: 0, skillDraft: null });
    }
    const rawBody = (input.body ?? input.userText ?? '').trim();
    if (!rawBody) {
      return Object.freeze({ outcome: 'skipped', recurrenceCount: 0, skillDraft: null });
    }
    const body = rawBody.slice(0, 240);
    const key = normalizeTopicKey(input.topicKey ?? body.slice(0, 48));
    if (!key) {
      return Object.freeze({ outcome: 'skipped', recurrenceCount: 0, skillDraft: null });
    }

    const confidence =
      typeof input.confidence === 'number' && Number.isFinite(input.confidence)
        ? Math.max(0, Math.min(1, input.confidence))
        : inferConfidence(input);
    const recurrenceCount = (this.#recurrences.get(key) ?? 0) + 1;
    this.#recurrences.set(key, recurrenceCount);

    const reason = inferReason(input);
    const scope = input.scope ?? inferScope(`${input.userText}\n${body}`);
    const prefix = input.idPrefix?.trim() || 'learn';

    const memProposal: LearningProposal = {
      id: this.nextProposalId(`${prefix}_mem`),
      kind: 'memory_patch',
      topicKey: key,
      scope,
      body,
      origin: 'self',
      reason,
      confidence,
      occurrences: recurrenceCount,
    };
    const memRes = this.propose(input, memProposal);

    let skillDraft: ObserveTurnResult['skillDraft'] = null;
    if (confidence >= this.#confidenceThreshold && recurrenceCount >= this.#minSkillOccurrences) {
      const targetIsUserOrigin =
        input.targetOrigin === 'user' || this.hasUserOriginEntry('skill_draft', key);
      const skillProposal: LearningProposal = {
        id: this.nextProposalId(`${prefix}_skill`),
        kind: 'skill_draft',
        topicKey: key,
        scope,
        body,
        origin: 'self',
        reason,
        confidence,
        occurrences: recurrenceCount,
      };

      if (targetIsUserOrigin) {
        const now = this.#now();
        const pendingEntry: LearningEntry = Object.freeze({
          id: skillProposal.id,
          kind: 'skill_draft',
          topicKey: key,
          scope,
          status: 'pending_approval',
          body,
          origin: 'self',
          createdAt: now,
          updatedAt: now,
          lastUsedAt: now,
          confidence,
          occurrences: recurrenceCount,
          revision: 1,
        });
        this.#entries = Object.freeze([pendingEntry, ...this.#entries]);
        this.#pending = this.#pending.filter(
          (q) => q.id !== skillProposal.id && !(q.kind === 'skill_draft' && normalizeTopicKey(q.topicKey) === key),
        );
        this.#pending.push(Object.freeze({ ...skillProposal }));
        while (this.#pending.length > this.#maxPending) this.#pending.shift();
        skillDraft = Object.freeze({ outcome: 'pending_approval', entry: pendingEntry, proposal: skillProposal });
      } else if (this.#mode === 'auto') {
        const skillRes = this.propose(input, skillProposal);
        if (skillRes.outcome === 'applied' && skillRes.entry) {
          skillDraft = Object.freeze({ outcome: 'applied', entry: skillRes.entry, proposal: skillProposal });
        }
      } else {
        this.propose(input, skillProposal);
        skillDraft = Object.freeze({ outcome: 'pending_approval', proposal: skillProposal });
      }
    }

    return Object.freeze({
      outcome: memRes.outcome,
      ...(memRes.entry ? { entry: memRes.entry } : {}),
      recurrenceCount,
      skillDraft,
    });
  }

  getActiveRules(maxRules = 5, maxChars = 600): readonly LearningEntry[] {
    const active = this.#entries
      .filter((e) => e.status === 'active')
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const out: LearningEntry[] = [];
    let chars = 0;
    for (const item of active) {
      if (out.length >= maxRules) break;
      const lineLen = item.body.length + item.scope.length + 6;
      if (out.length > 0 && chars + lineLen > maxChars) break;
      out.push(item);
      chars += lineLen;
    }
    return Object.freeze(out);
  }

  propose(input: TurnReflectionInput, p: LearningProposal): ProposeResult {
    if (this.#mode === 'off' || !shouldReflectOnTurn(input)) return Object.freeze({ outcome: 'skipped' });
    const key = normalizeTopicKey(p.topicKey);
    if (key.length === 0) throw new Error('learning: empty topicKey');
    if (this.#entries.some((e) => e.id === p.id)) throw new Error(`learning: duplicate id "${p.id}"`);
    if (this.#mode === 'auto' && !(p.kind === 'skill_draft' && this.hasUserOriginEntry('skill_draft', key))) {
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
    const proposal = this.#pending[idx]!;
    const filteredExisting = this.#entries.filter((e) => !(e.id === proposal.id && e.status === 'pending_approval'));
    const res = applyMemoryPatch(filteredExisting, proposal, this.#now());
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

  toJSON(): LearningLoopSnapshot {
    const recurrences: Record<string, number> = {};
    for (const [k, v] of this.#recurrences.entries()) recurrences[k] = v;
    return Object.freeze({
      mode: this.#mode,
      entries: this.entries,
      pending: this.pending,
      recurrences: Object.freeze(recurrences),
    });
  }
}
