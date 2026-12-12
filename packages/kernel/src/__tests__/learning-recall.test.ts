import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_AFTER_MS,
  STALE_AFTER_MS,
  LearningLoop,
  applyMemoryPatch,
  reconcileArtifactStaleness,
  shouldReflectOnTurn,
  type LearningEntry,
  type LearningProposal,
  type TurnReflectionInput,
} from '../learning-loop';
import {
  MAX_FTS_TERMS,
  SessionRecallIndex,
  buildFtsQuery,
  filterByPrivacyBoundary,
  type FtsSearchAdapter,
  type RecallDocument,
} from '../session-recall';

const T0 = 1_700_000_000_000;

const turn = (over: Partial<TurnReflectionInput> = {}): TurnReflectionInput => ({
  userText: '',
  replyText: '',
  toolSteps: 0,
  retries: 0,
  ...over,
});

const prop = (
  id: string,
  topicKey: string,
  body: string,
  over: Partial<LearningProposal> = {},
): LearningProposal => ({
  id,
  kind: 'memory_patch',
  topicKey,
  body,
  reason: 'lesson',
  ...over,
});

const entry = (over: Partial<LearningEntry> = {}): LearningEntry => ({
  id: 'e1',
  kind: 'memory_patch',
  topicKey: 'topic',
  scope: 'general',
  status: 'active',
  body: 'body',
  origin: 'self',
  createdAt: T0,
  updatedAt: T0,
  lastUsedAt: T0,
  revision: 1,
  ...over,
});

const doc = (over: Partial<RecallDocument> = {}): RecallDocument => ({
  id: 'd1',
  threadId: 't1',
  projectId: 'p1',
  scope: 'project',
  title: 'Title',
  content: 'Content',
  updatedAt: T0,
  ...over,
});

describe('shouldReflectOnTurn', () => {
  it('returns false for pass turns even when userCorrected is true', () => {
    expect(shouldReflectOnTurn(turn({ isPass: true, userCorrected: true }))).toBe(false);
  });

  it('returns true when toolSteps + retries reaches MIN_TOOL_STEPS', () => {
    expect(shouldReflectOnTurn(turn({ toolSteps: 2, retries: 1 }))).toBe(true);
  });

  it('returns false for short greeting/acknowledgement messages', () => {
    expect(shouldReflectOnTurn(turn({ userText: '好的' }))).toBe(false);
    expect(shouldReflectOnTurn(turn({ userText: 'thanks' }))).toBe(false);
  });

  it('returns true for lesson and correction cues', () => {
    expect(shouldReflectOnTurn(turn({ userText: '以后用 pnpm' }))).toBe(true);
    expect(shouldReflectOnTurn(turn({ userText: 'actually use tabs instead' }))).toBe(true);
  });

  it('returns false for plain task instructions without reflection signals', () => {
    expect(shouldReflectOnTurn(turn({ userText: 'fix the bug' }))).toBe(false);
  });
});

describe('applyMemoryPatch', () => {
  it('supersedes conflicting topic entries after normalizing topicKey', () => {
    const oldCreatedAt = T0 - 10_000;
    const oldEntry = entry({
      id: 'old',
      topicKey: 'ui-button-style',
      body: 'Use sharp corners',
      createdAt: oldCreatedAt,
      updatedAt: oldCreatedAt,
      lastUsedAt: oldCreatedAt,
    });
    const input = [oldEntry];
    const now = T0 + 5_000;

    const res = applyMemoryPatch(input, prop('new', 'UI Button Style!', 'Use rounded corners'), now);

    expect(res.entries[0]).toEqual(res.applied);
    expect(res.applied.id).toBe('new');
    expect(res.applied.revision).toBe(2);
    expect(res.applied.supersedes).toEqual(['old']);
    expect(res.applied.createdAt).toBe(oldCreatedAt);
    expect(res.replaced).toEqual(['old']);

    const archivedOld = res.entries.find((e) => e.id === 'old');
    expect(archivedOld?.status).toBe('archived');
    expect(oldEntry.status).toBe('active');
    expect(input).toHaveLength(1);
  });

  it('refreshes existing active entry in place when body is unchanged', () => {
    const oldEntry = entry({
      id: 'old',
      topicKey: 'ui-button-style',
      body: 'Use rounded corners',
      createdAt: T0 - 10_000,
      updatedAt: T0 - 5_000,
      lastUsedAt: T0 - 5_000,
    });
    const now = T0 + 1_000;

    const res = applyMemoryPatch([oldEntry], prop('new', 'ui-button-style', 'Use rounded corners'), now);

    expect(res.entries).toHaveLength(1);
    expect(res.applied.id).toBe('old');
    expect(res.applied.updatedAt).toBe(now);
    expect(res.applied.lastUsedAt).toBe(now);
    expect(res.replaced).toEqual([]);
  });

  it('does not conflict across different artifact kinds on the same topic', () => {
    const existing = [entry({ id: 'old', kind: 'memory_patch', topicKey: 'deploy-flow' })];
    const res = applyMemoryPatch(
      existing,
      prop('note-1', 'deploy-flow', 'Document deploy steps', { kind: 'wiki_note' }),
      T0 + 1_000,
    );

    expect(res.replaced).toEqual([]);
    expect(res.entries).toHaveLength(2);
    expect(res.entries.find((e) => e.id === 'old')?.status).toBe('active');
  });

  it('throws on empty topicKey and on duplicate id', () => {
    const existing = [entry({ id: 'old', topicKey: 'valid-topic' })];

    expect(() => applyMemoryPatch(existing, prop('p1', '  !! ', 'some body'), T0)).toThrow();
    expect(() => applyMemoryPatch(existing, prop('old', 'other-topic', 'some body'), T0)).toThrow();
  });
});

describe('reconcileArtifactStaleness and governance', () => {
  it('returns unchanged with the same entries reference just before STALE_AFTER_MS', () => {
    const list = [entry({ id: 'e1', lastUsedAt: T0 })];
    const report = reconcileArtifactStaleness(list, T0 + STALE_AFTER_MS - 1);

    expect(report.changed).toBe(false);
    expect(report.entries).toBe(list);
  });

  it('marks active self entry stale at STALE_AFTER_MS', () => {
    const list = [entry({ id: 'e1', lastUsedAt: T0 })];
    const report = reconcileArtifactStaleness(list, T0 + STALE_AFTER_MS);

    expect(report.changed).toBe(true);
    expect(report.staled).toEqual(['e1']);
    expect(report.entries[0]?.status).toBe('stale');
  });

  it('archives active and stale self entries at ARCHIVE_AFTER_MS', () => {
    const list = [
      entry({ id: 'e-active', status: 'active', lastUsedAt: T0 }),
      entry({ id: 'e-stale', status: 'stale', lastUsedAt: T0 }),
    ];
    const report = reconcileArtifactStaleness(list, T0 + ARCHIVE_AFTER_MS);

    expect(report.changed).toBe(true);
    expect(report.archived).toEqual(['e-active', 'e-stale']);
    expect(report.entries.every((e) => e.status === 'archived')).toBe(true);
  });

  it('never touches user-origin or already-archived entries', () => {
    const list = [
      entry({ id: 'u1', origin: 'user', status: 'active', lastUsedAt: T0 }),
      entry({ id: 'a1', origin: 'self', status: 'archived', lastUsedAt: T0 }),
    ];
    const report = reconcileArtifactStaleness(list, T0 + ARCHIVE_AFTER_MS * 2);

    expect(report.changed).toBe(false);
    expect(report.entries).toBe(list);
  });

  it('touch() reactivates a stale entry so a subsequent sweep sees no change', () => {
    let clock = T0 + STALE_AFTER_MS + 1_000;
    const loop = new LearningLoop({
      entries: [entry({ id: 'e1', status: 'stale', lastUsedAt: T0 })],
      now: () => clock,
    });

    const updated = loop.touch(['e1']);
    expect(updated[0]?.status).toBe('active');
    expect(updated[0]?.lastUsedAt).toBe(clock);

    clock += 1_000;
    const report = loop.sweep();
    expect(report.changed).toBe(false);
  });
});

describe('LearningLoop modes', () => {
  const signalTurn = turn({ userText: '以后用 pnpm' });
  const dullTurn = turn({ userText: 'fix the bug' });

  it('defaults to approve mode, queues proposals, and supports approve/reject/dedupe', () => {
    const clock = T0 + 100;
    const loop = new LearningLoop({ now: () => clock });
    expect(loop.mode).toBe('approve');

    const first = loop.propose(signalTurn, prop('p1', 'pkg-mgr', 'use pnpm'));
    expect(first).toEqual({ outcome: 'queued' });
    expect(loop.entries).toHaveLength(0);
    expect(loop.pending).toHaveLength(1);

    // Queuing the same topic twice keeps only the latest pending proposal.
    const second = loop.propose(signalTurn, prop('p2', 'Pkg Mgr!', 'always use pnpm'));
    expect(second).toEqual({ outcome: 'queued' });
    expect(loop.pending).toHaveLength(1);
    expect(loop.pending[0]?.id).toBe('p2');

    const applied = loop.approve('p2');
    expect(applied?.id).toBe('p2');
    expect(loop.entries).toHaveLength(1);
    expect(loop.approve('p2')).toBeNull();
    expect(loop.reject('unknown-id')).toBe(false);
  });

  it('applies immediately in auto mode and skips in off mode', () => {
    const autoLoop = new LearningLoop({ mode: 'auto', now: () => T0 });
    const res = autoLoop.propose(signalTurn, prop('p1', 'pkg-mgr', 'use pnpm'));
    expect(res.outcome).toBe('applied');
    expect(autoLoop.entries).toHaveLength(1);

    const offLoop = new LearningLoop({ mode: 'off', now: () => T0 });
    expect(offLoop.propose(signalTurn, prop('p2', 'pkg-mgr', 'use pnpm'))).toEqual({ outcome: 'skipped' });
    expect(offLoop.entries).toHaveLength(0);
  });

  it('skips turns that fail the reflection gate in every mode', () => {
    for (const mode of ['approve', 'auto', 'off'] as const) {
      const loop = new LearningLoop({ mode, now: () => T0 });
      expect(loop.propose(dullTurn, prop('p1', 'topic', 'body'))).toEqual({ outcome: 'skipped' });
    }
  });

  it('falls back to approve mode when setMode receives an unknown value', () => {
    const loop = new LearningLoop({ mode: 'auto', now: () => T0 });
    loop.setMode('bogus');
    expect(loop.mode).toBe('approve');
  });
});

describe('buildFtsQuery', () => {
  it('sanitizes operators, drops 1-char non-CJK terms, and emits CJK bigrams', () => {
    const q = buildFtsQuery('Deploy* NEAR "x" (部署脚本) col:val^');
    expect(q).toBe('"deploy" OR "near" OR "部署" OR "署脚" OR "脚本" OR "col" OR "val"');
    expect(q).not.toMatch(/[*():^]/);
  });

  it('returns empty string for operator-only or single non-CJK char input', () => {
    expect(buildFtsQuery('*** () -')).toBe('');
    expect(buildFtsQuery('a')).toBe('');
  });

  it('caps query length at MAX_FTS_TERMS and deduplicates repeated terms', () => {
    const twentyWords = Array.from({ length: 20 }, (_, i) => `word${i + 1}`).join(' ');
    expect(buildFtsQuery(twentyWords).split(' OR ')).toHaveLength(MAX_FTS_TERMS);
    expect(buildFtsQuery('alpha beta alpha BETA')).toBe('"alpha" OR "beta"');
  });
});

describe('SessionRecallIndex privacy boundary', () => {
  const docs: RecallDocument[] = [
    doc({ id: 'private@t1', threadId: 't1', projectId: 'p1', scope: 'private', content: 'secret token' }),
    doc({ id: 'private@t2', threadId: 't2', projectId: 'p1', scope: 'private', content: 'other secret' }),
    doc({ id: 'project@p1', threadId: 't1', projectId: 'p1', scope: 'project', content: 'shared guide' }),
    doc({ id: 'project@p2', threadId: 't2', projectId: 'p2', scope: 'project', content: 'deploy deploy deploy' }),
    doc({ id: 'group@t1', threadId: 't1', projectId: 'p1', scope: 'group', content: 'deploy note' }),
    doc({ id: 'group@t2', threadId: 't2', projectId: 'p2', scope: 'group', content: 'group two' }),
  ];

  it('filters strictly by threadId, projectId, and allowPrivate', () => {
    const withoutPrivate = filterByPrivacyBoundary(docs, { threadId: 't1', projectId: 'p1', allowPrivate: false });
    expect(withoutPrivate.map((d) => d.id)).toEqual(['project@p1', 'group@t1']);

    const withPrivate = filterByPrivacyBoundary(docs, { threadId: 't1', projectId: 'p1', allowPrivate: true });
    expect(withPrivate.map((d) => d.id)).toEqual(['private@t1', 'project@p1', 'group@t1']);
    expect(withPrivate.some((d) => d.id === 'private@t2')).toBe(false);

    const closed = filterByPrivacyBoundary(docs, { projectId: '', allowPrivate: false });
    expect(closed).toEqual([]);
  });

  it('never returns a p2 document even when it is the strongest text match', async () => {
    const index = new SessionRecallIndex();
    for (const d of docs) index.upsert(d);

    const hits = await index.search({
      query: 'deploy',
      threadId: 't1',
      projectId: 'p1',
      allowPrivate: false,
    });

    expect(hits.map((h) => h.doc.id)).toEqual(['group@t1']);
    expect(hits.some((h) => h.doc.projectId === 'p2')).toBe(false);
  });
});

describe('SessionRecallIndex ranked hits (built-in BM25)', () => {
  it('ranks title+content matches above content-only matches, respects limit, builds snippets, and handles empty queries', async () => {
    const index = new SessionRecallIndex();
    index.upsert(doc({ id: 'both', title: 'Caching strategy', content: 'Details on caching layers' }));
    index.upsert(doc({ id: 'body-only', title: 'Overview', content: 'Notes about caching behavior' }));
    index.upsert(doc({ id: 'unrelated', title: 'Routing', content: 'Handles HTTP paths' }));

    const hits = await index.search({ query: 'caching', threadId: 't1', projectId: 'p1', allowPrivate: false });
    expect(hits.map((h) => h.doc.id)).toEqual(['both', 'body-only']);
    expect(hits[0]?.snippet.toLowerCase()).toContain('caching');

    const limited = await index.search({
      query: 'caching',
      threadId: 't1',
      projectId: 'p1',
      allowPrivate: false,
      limit: 1,
    });
    expect(limited).toHaveLength(1);
    expect(limited[0]?.doc.id).toBe('both');

    const empty = await index.search({ query: '   ', threadId: 't1', projectId: 'p1', allowPrivate: false });
    expect(empty).toEqual([]);
  });
});

describe('SessionRecallIndex adapter path', () => {
  it('normalizes negative scores, drops foreign and zero-score candidates, and passes filtered allowedIds', async () => {
    let seenAllowedIds: ReadonlySet<string> | undefined;
    const adapter: FtsSearchAdapter = {
      async search(_match, _limit, allowedIds) {
        seenAllowedIds = allowedIds;
        return [
          { id: 'a', score: -3 },
          { id: 'b', score: 5 },
          { id: 'foreign', score: 9 },
          { id: 'z', score: 0 },
        ];
      },
    };

    const index = new SessionRecallIndex({ adapter });
    index.upsert(doc({ id: 'a', projectId: 'p1', content: 'alpha' }));
    index.upsert(doc({ id: 'b', projectId: 'p1', content: 'beta' }));
    index.upsert(doc({ id: 'z', projectId: 'p1', content: 'zero' }));
    index.upsert(doc({ id: 'foreign', projectId: 'p2', threadId: 't2', content: 'secret' }));

    const hits = await index.search({ query: 'alpha beta', threadId: 't1', projectId: 'p1', allowPrivate: false });

    expect(hits.map((h) => h.doc.id)).toEqual(['b', 'a']);
    expect(hits[1]?.score).toBe(3);
    expect(seenAllowedIds?.has('a')).toBe(true);
    expect(seenAllowedIds?.has('b')).toBe(true);
    expect(seenAllowedIds?.has('z')).toBe(true);
    expect(seenAllowedIds?.has('foreign')).toBe(false);
  });
});
