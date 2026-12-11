import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  C2A_CONTROL_FLAGS,
  C2A_MODES,
  DEFAULT_TURN_POLICY,
  KernelEventBus,
  LiveTurns,
  PREVIEW_MAX_CHARS,
  RoomMemberLock,
  RoomQueue,
  RoomReplyPolicy,
  TURN_KINDS,
  TurnRunStore,
  TurnStoreError,
  WorkflowEngine,
  buildSummaryReaskPrompt,
  canAutoContinue,
  classifyDeliverable,
  createKernel,
  createMemoryTurnPersistence,
  filterDeliverables,
  isCompanionPreviewImage,
  needsStartApproval,
  pageMessages,
  readyNodes,
  requiresPlanApproval,
  resolveC2ARoute,
  resolveTurnPolicy,
  toLiteSnapshot,
  toRouteDecision,
  validateNet,
  wfCardMessageId,
  type A2AEnvelope,
  type C2AMember,
  type DeliverableLike,
  type KernelEvent,
  type ReplySegment,
  type TurnExecSink,
  type TurnRun,
  type WorkflowCard,
  type WorkflowNet,
} from '../index.ts';

function makeEnvelope(overrides: Partial<A2AEnvelope> & Pick<A2AEnvelope, 'id' | 'roomId' | 'toBotIds'>): A2AEnvelope {
  return Object.freeze({
    turnId: 'turn_sender',
    rootTurnId: 'turn_root',
    fromBotId: 'bot_lead',
    kind: 'request',
    text: 'run task',
    terminal: false,
    hop: 1,
    replyTo: null,
    deliverables: Object.freeze([]),
    createdAt: 1_000,
    ...overrides,
  });
}

function makeSeedTurn(overrides: Partial<TurnRun> & Pick<TurnRun, 'id' | 'state'>): TurnRun {
  return Object.freeze({
    threadId: 'thr_1',
    botId: 'bot_1',
    kind: 'chat',
    policy: DEFAULT_TURN_POLICY,
    rootTurnId: overrides.id,
    parentTurnId: null,
    initiatorId: 'me',
    initiatorBotId: 'bot_1',
    triggerMessageId: 'msg_u1',
    replyMessageId: null,
    workflow: null,
    workerTier: null,
    revision: 1,
    attempt: 1,
    pid: null,
    sessionId: null,
    queuedAt: 1_000,
    startedAt: null,
    endedAt: null,
    error: null,
    ...overrides,
  });
}

describe('@3pace/kernel core invariants', () => {
  describe('LiveTurns', () => {
    it('drops late events after terminal state without ever marking the bot busy again', async () => {
      let now = 1_000;
      const live = new LiveTurns({ now: () => (now += 10) });
      const ident = { id: 'turn_1', threadId: 'thr_1', botId: 'bot_a', rootTurnId: 'turn_1' };

      const epoch = live.begin(ident);
      expect(live.isBotBusy('bot_a')).toBe(true);
      expect(live.isThreadHot('thr_1', 'turn_1')).toBe(true);
      expect(live.accept('turn_1', epoch)).toBe(true);

      const ended = live.end('turn_1', epoch);
      expect(ended?.turnId).toBe('turn_1');
      expect(live.isBotBusy('bot_a')).toBe(false);
      expect(live.isThreadHot('thr_1')).toBe(false);

      // Late callbacks carrying the ended epoch are rejected and read-only
      expect(live.accept('turn_1', epoch)).toBe(false);
      expect(live.park('turn_1', epoch)).toBe(false);
      expect(live.end('turn_1', epoch)).toBeNull();
      expect(() => live.begin(ident)).toThrow(/already ended/);
      expect(live.isBotBusy('bot_a')).toBe(false);
      expect(live.snapshot()).toEqual({ turns: [], busyBotIds: [], hotThreadIds: [] });

      // End-to-end check: late TurnRunner sink writes after settle are dropped
      let capturedSink: TurnExecSink | null = null;
      const kernel = createKernel({
        persistence: createMemoryTurnPersistence(),
        executor: {
          async run(_spec, sink) {
            capturedSink = sink;
            sink.text('live chunk');
            return { outcome: 'completed', sessionId: 'sess_1', replyMessageId: 'msg_r1' };
          },
          kill() {},
        },
        dispatch() {},
        upsertCard() {},
      });
      await kernel.turnStore.reconcileOnStartup(() => false);
      const turn = kernel.turnStore.create({
        id: 'turn_live_e2e',
        threadId: 'thr_1',
        botId: 'bot_a',
        kind: 'chat',
        policy: DEFAULT_TURN_POLICY,
        initiatorId: 'me',
      });
      const started = kernel.runner.start({ turnId: turn.id, prompt: 'hi', envelope: null, context: null });
      expect(started.status).toBe('started');
      if (started.status === 'started') await started.done;

      expect(kernel.liveTurns.isBotBusy('bot_a')).toBe(false);
      expect(capturedSink!.text('late ghost chunk')).toBe(false);
      expect(capturedSink!.session('late_sess')).toBe(false);
      expect(kernel.liveTurns.isBotBusy('bot_a')).toBe(false);
      kernel.roomLock.reset();
    });

    it('issues strictly increasing epochs so a new epoch supersedes an old turn arm', () => {
      let now = 5_000;
      const live = new LiveTurns({ now: () => (now += 50) });
      const ident = { id: 'turn_rearm', threadId: 'thr_1', botId: 'bot_a', rootTurnId: 'turn_rearm' };

      const epoch1 = live.begin(ident);
      const firstStartedAt = live.get('turn_rearm')?.startedAt;
      expect(live.park('turn_rearm', epoch1)).toBe(true);
      expect(live.isBotBusy('bot_a')).toBe(false);
      expect(live.accept('turn_rearm', epoch1)).toBe(false);

      const epoch2 = live.begin(ident);
      expect(epoch2).toBeGreaterThan(epoch1);
      expect(live.get('turn_rearm')?.startedAt).toBe(firstStartedAt);
      expect(live.accept('turn_rearm', epoch1)).toBe(false);
      expect(live.end('turn_rearm', epoch1)).toBeNull();
      expect(live.isBotBusy('bot_a')).toBe(true);
      expect(live.accept('turn_rearm', epoch2)).toBe(true);

      expect(live.end('turn_rearm', epoch2)?.epoch).toBe(epoch2);
      expect(live.isBotBusy('bot_a')).toBe(false);
    });
  });

  describe('RoomMemberLock', () => {
    const lockA = new RoomMemberLock();
    const lockB = new RoomMemberLock();

    beforeEach(() => lockA.reset());
    afterEach(() => lockA.reset());

    it('synchronously blocks a second room from claiming an already-held bot until release', () => {
      expect(lockA.tryClaim('bot_shared', 'room_alpha', 'turn_1')).toEqual({ ok: true });
      // Idempotent re-claim by the same (roomId, turnId)
      expect(lockA.tryClaim('bot_shared', 'room_alpha', 'turn_1')).toEqual({ ok: true });

      const conflict = lockB.tryClaim('bot_shared', 'room_beta', 'turn_2');
      expect(conflict).toEqual({
        ok: false,
        heldBy: { turnId: 'turn_1', roomId: 'room_alpha', botId: 'bot_shared' },
      });
      expect(lockB.holderOf('bot_shared')).toEqual({
        turnId: 'turn_1',
        roomId: 'room_alpha',
        botId: 'bot_shared',
      });

      // Another turn cannot release the active holder's lock
      expect(lockB.release('bot_shared', 'turn_2')).toBe(false);
      expect(lockA.releaseTurn('turn_1')).toEqual(['bot_shared']);
      expect(lockA.holderOf('bot_shared')).toBeNull();

      expect(lockB.tryClaim('bot_shared', 'room_beta', 'turn_2')).toEqual({ ok: true });
      expect(lockB.release('bot_shared', 'turn_2')).toBe(true);
    });
  });

  describe('RoomQueue', () => {
    const lock = new RoomMemberLock();
    beforeEach(() => lock.reset());
    afterEach(() => lock.reset());

    it('orders by enqueuedAt, populates position/size/waitingFor, and regenerates sequential notices', () => {
      lock.tryClaim('bot_1', 'room_other', 'turn_active_other');
      const queue = new RoomQueue({ holderOf: (botId) => lock.holderOf(botId), now: () => 2_000 });

      const nLate = queue.enqueue({
        envelope: makeEnvelope({ id: 'env_late', roomId: 'room_1', toBotIds: ['bot_1'] }),
        botId: 'bot_1',
        turnId: 'turn_q2',
        enqueuedAt: 2_000,
      });
      expect(nLate.position).toBe(1);
      expect(nLate.waitingFor).toEqual({ turnId: 'turn_active_other', roomId: 'room_other', botId: 'bot_1' });

      // Earlier timestamp inserts ahead of env_late
      const nEarly = queue.enqueue({
        envelope: makeEnvelope({ id: 'env_early', roomId: 'room_1', toBotIds: ['bot_1'] }),
        botId: 'bot_1',
        turnId: 'turn_q1',
        enqueuedAt: 1_500,
      });
      expect(nEarly.position).toBe(1);

      const nFree = queue.enqueue({
        envelope: makeEnvelope({ id: 'env_free', roomId: 'room_1', toBotIds: ['bot_2'] }),
        botId: 'bot_2',
        turnId: 'turn_q3',
        enqueuedAt: 2_500,
      });
      expect(nFree.position).toBe(3);
      expect(nFree.waitingFor).toBeNull();
      expect(queue.size('room_1')).toBe(3);

      expect(queue.list('room_1').map((n) => ({ turnId: n.turnId, pos: n.position, of: queue.size('room_1') }))).toEqual([
        { turnId: 'turn_q1', pos: 1, of: 3 },
        { turnId: 'turn_q2', pos: 2, of: 3 },
        { turnId: 'turn_q3', pos: 3, of: 3 },
      ]);

      // Skips locked bot_1 and takes runnable bot_2
      const taken = queue.takeNextRunnable('room_1', (b) => lock.holderOf(b) === null);
      expect(taken?.turnId).toBe('turn_q3');
      expect(queue.size('room_1')).toBe(2);

      // Freeing bot_1 updates waitingFor -> null and cancelarion re-numbers sequentially
      lock.release('bot_1', 'turn_active_other');
      expect(queue.cancel('env_early')?.turnId).toBe('turn_q1');
      expect(queue.size('room_1')).toBe(1);
      expect(queue.list('room_1')).toEqual([
        {
          turnId: 'turn_q2',
          roomId: 'room_1',
          botId: 'bot_1',
          position: 1,
          waitingFor: null,
          enqueuedAt: 2_000,
        },
      ]);
    });
  });

  describe('RoomReplyPolicy', () => {
    it('detects silent pass tokens, folds pre-terminal narration per rootTurnId, and triggers summary reask', () => {
      for (const token of ['', '   ', '\u200B', 'PASS', '**no_reply**!', '`noreply`', '<silent_pass/>', '【PASS】']) {
        expect(RoomReplyPolicy.isSilentPass(token)).toBe(true);
      }
      expect(RoomReplyPolicy.isSilentPass('All 12 tests pass.')).toBe(false);
      expect(RoomReplyPolicy.classifyReply('Checking files…', { followedByToolCall: true, turnEnded: false })).toBe('narration');
      expect(RoomReplyPolicy.classifyReply('Done!', { followedByToolCall: false, turnEnded: true })).toBe('terminal');

      const segments: readonly ReplySegment[] = [
        { id: 's1', rootTurnId: 'root_a', seq: 1, cls: 'narration' },
        { id: 's2', rootTurnId: 'root_a', seq: 2, cls: 'narration' },
        { id: 's3', rootTurnId: 'root_a', seq: 3, cls: 'silent_pass' },
        { id: 's4', rootTurnId: 'root_a', seq: 4, cls: 'terminal' },
        { id: 's5', rootTurnId: 'root_b', seq: 5, cls: 'narration' },
      ];
      const collapsed = RoomReplyPolicy.collapseNarration(segments);
      expect(collapsed.folded.map((s) => s.id)).toEqual(['s1', 's2']);
      expect(collapsed.visible.map((s) => s.id)).toEqual(['s4', 's5']);

      // Empty foreground output after doing real work triggers summary reask
      expect(
        RoomReplyPolicy.needsSummaryReask({
          kind: 'chat',
          state: 'completed',
          policy: { summaryReask: true },
          finalText: '   ',
          narrationCount: 1,
          toolCallCount: 2,
          deliverableCount: 1,
          reaskIssued: false,
        }),
      ).toBe(true);

      // Explicit PASS token, duplicate reask, or zero-work turn does NOT reask
      expect(
        RoomReplyPolicy.needsSummaryReask({
          kind: 'chat',
          state: 'completed',
          policy: { summaryReask: true },
          finalText: 'PASS',
          narrationCount: 1,
          toolCallCount: 2,
          deliverableCount: 0,
          reaskIssued: false,
        }),
      ).toBe(false);
      expect(
        RoomReplyPolicy.needsSummaryReask({
          kind: 'chat',
          state: 'completed',
          policy: { summaryReask: true },
          finalText: '',
          narrationCount: 0,
          toolCallCount: 0,
          deliverableCount: 0,
          reaskIssued: false,
        }),
      ).toBe(false);

      const prompt = buildSummaryReaskPrompt({
        userRequest: 'Generate Q4 report',
        lastNarration: 'Exporting PDF',
        deliverableNames: ['q4-report.pdf'],
      });
      expect(prompt).toContain('Original request: Generate Q4 report');
      expect(prompt).toContain('Files you produced: q4-report.pdf');
    });
  });

  describe('resolveTurnPolicy', () => {
    it('guarantees full_auto NEVER requires plan approval and read_only stays locked & immutable', () => {
      for (const mode of ['full_auto', 'default', '', null] as const) {
        for (const kind of TURN_KINDS) {
          for (const parentTurnId of [null, 'turn_root'] as const) {
            for (const initiatorIsBot of [false, true] as const) {
              const p = resolveTurnPolicy({
                mode,
                kind,
                initiatorId: initiatorIsBot ? 'bot_1' : 'me',
                initiatorIsBot,
                parentTurnId,
                limits: null,
              });
              expect(p.autonomy).toBe('full_auto');
              expect(p.requiresPlanApproval).toBe(false);
              expect(requiresPlanApproval(p)).toBe(false);
              expect(needsStartApproval(p, 'me')).toBe(false);
            }
          }
        }
      }

      // confirm_plan gates only root human chat/plan turns; local user 'me' alone sees start approval
      const gated = resolveTurnPolicy({
        mode: 'confirm_plan',
        kind: 'plan',
        initiatorId: 'me',
        initiatorIsBot: false,
        parentTurnId: null,
        limits: null,
      });
      expect(gated).toMatchObject({ autonomy: 'confirm_plan', requiresPlanApproval: true });
      expect(needsStartApproval(gated, 'me')).toBe(true);
      expect(needsStartApproval(gated, 'fr_remote')).toBe(false);
      expect(canAutoContinue(gated, 0)).toBe(false);

      // read_only never escalates to full_auto or unlocks write approval on any root/child/subtask turn, and is frozen
      for (const kind of TURN_KINDS) {
        for (const parentTurnId of [null, 'turn_root'] as const) {
          const ro = resolveTurnPolicy({
            mode: '  READ_ONLY ',
            kind,
            initiatorId: 'me',
            initiatorIsBot: false,
            parentTurnId,
            limits: null,
          });
          expect(ro.autonomy).toBe('read_only');
          expect(ro.requiresPlanApproval).toBe(false);
          expect(needsStartApproval(ro, 'me')).toBe(false);
          expect(Object.isFrozen(ro)).toBe(true);
          expect(() => {
            (ro as { autonomy: string }).autonomy = 'full_auto';
          }).toThrow(TypeError);
        }
      }
    });
  });

  describe('filterDeliverables', () => {
    it('drops companion preview images matching PDF/Office anchors, dedupes, and keeps standalone PNGs', () => {
      const items: readonly DeliverableLike[] = [
        { id: 'd1', name: 'Quarterly-Report.pdf', path: '/out/Quarterly-Report.pdf' },
        { id: 'd1', name: 'Quarterly-Report.pdf', path: '/out/Quarterly-Report.pdf' }, // duplicate id
        { id: 'd2', name: 'Quarterly-Report.png', path: '/out/Quarterly-Report.png' }, // exact stem companion
        { id: 'd3', name: 'quarterly-report-page-1.png', path: '/out/quarterly-report-page-1.png' }, // page preview
        { id: 'd4', name: 'Pitch.pptx', path: '/out/Pitch.pptx' },
        { id: 'd5', name: 'Pitch.pptx.png', path: '/out/Pitch.pptx.png' }, // anchor.ext.png preview
        { id: 'd6', name: 'pitch_slide_02.png', path: '/out/pitch_slide_02.png' }, // slide preview
        { id: 'd7', name: 'Budget.xlsx', path: '/out/Budget.xlsx' },
        { id: 'd8', name: 'budget-sheet1.png', path: '/out/budget-sheet1.png' }, // sheet preview
        { id: 'd9', name: 'system-architecture.png', path: '/out/system-architecture.png' }, // standalone PNG
      ];

      expect(isCompanionPreviewImage(items[2]!, items)).toBe(true);
      expect(isCompanionPreviewImage(items[9]!, items)).toBe(false);
      expect(classifyDeliverable('Quarterly-Report.pdf')).toBe('pdf');
      expect(classifyDeliverable('system-architecture.png')).toBe('image');

      const kept = filterDeliverables(items);
      expect(kept.map((x) => x.name)).toEqual([
        'Quarterly-Report.pdf',
        'Pitch.pptx',
        'Budget.xlsx',
        'system-architecture.png',
      ]);
    });
  });

  describe('resolveC2ARoute', () => {
    const me: C2AMember = { id: 'me', kind: 'human', name: 'Sen', handle: 'sen', ownerId: null };
    const peer: C2AMember = { id: 'fr_1', kind: 'human', name: 'Alex', handle: 'alex', ownerId: null };
    const myBot: C2AMember = { id: 'bot_mine', kind: 'bot', name: 'Simon', handle: 'simon', ownerId: 'me' };
    const peerBot: C2AMember = { id: 'bot_peer', kind: 'bot', name: 'Iris', handle: 'iris', ownerId: 'fr_1' };

    it('resolves all 5 C2A modes deterministically', () => {
      const seenModes = new Set<string>();

      const botDm = resolveC2ARoute({
        threadKind: 'dm',
        senderId: 'me',
        members: [me, myBot],
        text: '@Simon hello in DM stays bot_dm',
        defaultBotId: null,
        selection: null,
      });
      seenModes.add(botDm.mode);
      expect(botDm).toMatchObject({
        mode: 'bot_dm',
        controls: 'model_only',
        targetBotIds: ['bot_mine'],
        flags: C2A_CONTROL_FLAGS.model_only,
        reason: 'bot_dm',
      });

      const humanDm = resolveC2ARoute({
        threadKind: 'dm',
        senderId: 'me',
        members: [me, peer],
        text: 'hey Alex',
        defaultBotId: null,
        selection: null,
      });
      seenModes.add(humanDm.mode);
      expect(humanDm).toMatchObject({ mode: 'human_dm', controls: 'none', targetBotIds: [], reason: 'human_dm' });

      const soloGroup = resolveC2ARoute({
        threadKind: 'group',
        senderId: 'me',
        members: [me, peerBot, myBot],
        text: 'draft summary',
        defaultBotId: 'bot_peer',
        selection: 'default_bot',
      });
      seenModes.add(soloGroup.mode);
      expect(soloGroup).toMatchObject({
        mode: 'solo_group',
        controls: 'bot_or_auto',
        selection: 'default_bot',
        targetBotIds: ['bot_peer'],
        reason: 'default_bot',
      });

      const multiGroup = resolveC2ARoute({
        threadKind: 'group',
        senderId: 'me',
        members: [me, peer, peerBot, myBot],
        text: 'sync status',
        defaultBotId: null,
        selection: null,
      });
      seenModes.add(multiGroup.mode);
      expect(multiGroup).toMatchObject({
        mode: 'multi_group',
        controls: 'owner_models',
        targetBotIds: ['bot_mine'],
        ownerGroups: [
          { ownerId: 'me', botIds: ['bot_mine'] },
          { ownerId: 'fr_1', botIds: ['bot_peer'] },
        ],
        reason: 'owner_first',
      });

      const mention = resolveC2ARoute({
        threadKind: 'group',
        senderId: 'me',
        members: [me, peer, myBot, peerBot],
        text: 'ignore `@Simon` in code, route to @iris please',
        defaultBotId: 'bot_mine',
        selection: null,
      });
      seenModes.add(mention.mode);
      expect(mention).toMatchObject({
        mode: 'explicit_mention',
        controls: 'hidden',
        targetBotIds: ['bot_peer'],
        reason: 'mention',
      });
      expect(toRouteDecision(mention)).toEqual({
        mode: 'explicit_mention',
        controls: 'hidden',
        targetBotIds: ['bot_peer'],
      });

      expect([...seenModes].sort()).toEqual([...C2A_MODES].sort());
    });
  });

  describe('pageMessages & toLiteSnapshot', () => {
    it('pages with non-overlapping cursors, links hasMore <-> nextBefore, and strips heavy snapshot bodies', () => {
      const messages = Array.from({ length: 25 }, (_, i) => ({
        id: `msg_${i + 1}`,
        createdAt: 1_000 + i * 100,
        text: `Message body #${i + 1}`,
      }));

      const p1 = pageMessages(messages, { limit: 10 });
      expect(p1.items.map((m) => m.id)).toEqual(messages.slice(15, 25).map((m) => m.id));
      expect(p1.hasMore).toBe(true);
      expect(p1.nextBefore).toBe('msg_16');

      const p2 = pageMessages(messages, { limit: 10, before: p1.nextBefore });
      expect(p2.items.map((m) => m.id)).toEqual(messages.slice(5, 15).map((m) => m.id));
      expect(p2.hasMore).toBe(true);
      expect(p2.nextBefore).toBe('msg_6');

      const p3 = pageMessages(messages, { limit: 10, before: p2.nextBefore });
      expect(p3.items.map((m) => m.id)).toEqual(messages.slice(0, 5).map((m) => m.id));
      expect(p3.hasMore).toBe(false);
      expect(p3.nextBefore).toBeNull();

      for (const page of [p1, p2, p3]) {
        expect(page.nextBefore !== null).toBe(page.hasMore);
      }
      expect([...p3.items, ...p2.items, ...p1.items].map((m) => m.id)).toEqual(messages.map((m) => m.id));
      expect(pageMessages(messages, { limit: 10, before: 'msg_unknown' })).toEqual({
        items: [],
        hasMore: false,
        nextBefore: null,
        limit: 10,
      });

      const heavyHtml = `<style>.x{color:red}</style><p>Hello&nbsp;<b>World</b> ${'x'.repeat(500)}</p>`;
      const source = {
        threads: [{ id: 'thr_1' }],
        messagesByThread: { thr_1: messages },
        inbox: [{ id: 'inb_1', title: 'Alert', body: heavyHtml }],
      };
      const lite = toLiteSnapshot(source);
      expect(lite.lite).toBe(true);
      expect(lite.messagesByThread).toEqual({});
      expect(lite.threadStats.thr_1).toEqual({
        messageCount: 25,
        lastMessageId: 'msg_25',
        lastMessageAt: 3_400,
        lastMessagePreview: 'Message body #25',
      });
      expect(lite.inbox[0]?.body).toBe('');
      expect(lite.inbox[0]?.bodyOmitted).toBe(true);
      expect(lite.inbox[0]?.preview.startsWith('Hello World ')).toBe(true);
      expect([...(lite.inbox[0]?.preview ?? '')].length).toBeLessThanOrEqual(PREVIEW_MAX_CHARS);
      expect(source.inbox[0]?.body).toBe(heavyHtml);
    });
  });

  describe('KernelEventBus', () => {
    it('supports exact seq replaySince and emits overflow/restart/gap resync verdicts', () => {
      let now = 100;
      const bus = new KernelEventBus({ capacity: 3, instanceId: 'bus_test', now: () => (now += 10) });
      const seen: number[] = [];
      bus.subscribe((evt) => seen.push(evt.seq));

      for (let i = 1; i <= 3; i++) {
        bus.publish({ type: 'message.appended', threadId: 'thr_1', messageId: `m_${i}` });
      }
      expect(seen).toEqual([1, 2, 3]);
      expect(bus.replaySince(1)).toEqual({
        ok: true,
        events: expect.arrayContaining([expect.objectContaining({ seq: 2 }), expect.objectContaining({ seq: 3 })]),
      });
      expect(bus.replaySince(3)).toEqual({ ok: true, events: [] });
      expect(bus.replaySince(10)).toEqual({ ok: false, reason: 'restart' });
      expect(bus.replaySince(-1)).toEqual({ ok: false, reason: 'gap' });

      // Push seq 4 & 5 into capacity-3 ring -> oldestSeq becomes 3
      bus.publish({ type: 'message.appended', threadId: 'thr_1', messageId: 'm_4' });
      bus.publish({ type: 'message.appended', threadId: 'thr_1', messageId: 'm_5' });
      expect(bus.oldestSeq).toBe(3);

      const boundary = bus.replaySince(2);
      expect(boundary.ok).toBe(true);
      if (boundary.ok) expect(boundary.events.map((e) => e.seq)).toEqual([3, 4, 5]);
      expect(bus.replaySince(1)).toEqual({ ok: false, reason: 'overflow' });
    });
  });

  describe('TurnRunStore', () => {
    it('marks interrupted running/queued turns on startup without resurrecting terminal turns', async () => {
      const failedHint = Object.freeze({
        code: 'timeout' as const,
        message: 'Timed out',
        action: 'retry' as const,
        retryable: true,
        detail: null,
      });
      const seed: readonly TurnRun[] = [
        makeSeedTurn({ id: 't_run', state: 'running', pid: 9001, sessionId: 'sess_keep', startedAt: 1_100, revision: 3 }),
        makeSeedTurn({ id: 't_queued', state: 'queued', queuedAt: 1_200, revision: 1 }),
        makeSeedTurn({ id: 't_wait', state: 'waiting_approval', queuedAt: 1_300, revision: 2 }),
        makeSeedTurn({ id: 't_done', state: 'completed', endedAt: 1_400, replyMessageId: 'msg_ok', revision: 4 }),
        makeSeedTurn({ id: 't_fail', state: 'failed', endedAt: 1_500, error: failedHint, revision: 2 }),
        makeSeedTurn({ id: 't_cancel', state: 'cancelled', endedAt: 1_600, revision: 2 }),
        makeSeedTurn({ id: 't_prev_int', state: 'interrupted', endedAt: 1_700, error: failedHint, revision: 5 }),
      ];

      const persistence = createMemoryTurnPersistence(seed);
      const bus = new KernelEventBus();
      const liveTurns = new LiveTurns();
      const store = new TurnRunStore({ persistence, bus, liveTurns, now: () => 9_999 });

      // Mutations before reconcileOnStartup throw lifecycle error
      expect(() =>
        store.create({ threadId: 'thr_1', botId: 'bot_1', kind: 'chat', policy: DEFAULT_TURN_POLICY, initiatorId: 'me' }),
      ).toThrow(TurnStoreError);

      const events: KernelEvent[] = [];
      bus.subscribe((e) => events.push(e));

      const report = await store.reconcileOnStartup((pid) => pid === 9001);
      expect(report.interrupted.map((t) => t.id)).toEqual(['t_run', 't_queued']);
      expect(report.resumable.map((t) => t.id)).toEqual(['t_run']);
      expect(report.orphanPids).toEqual([9001]);
      expect(report.waitingApproval.map((t) => t.id)).toEqual(['t_wait']);

      expect(store.get('t_run')).toMatchObject({
        state: 'interrupted',
        pid: null,
        endedAt: 9_999,
        revision: 4,
        error: { code: 'interrupted_by_restart', retryable: true },
      });
      expect(store.get('t_queued')).toMatchObject({
        state: 'interrupted',
        endedAt: 9_999,
        revision: 2,
        error: { code: 'interrupted_by_restart', retryable: false },
      });

      // Terminal turns are never resurrected, re-interrupted, or added to active/live sets
      expect(store.get('t_done')).toMatchObject({ state: 'completed', revision: 4, endedAt: 1_400 });
      expect(store.get('t_fail')).toMatchObject({ state: 'failed', revision: 2, endedAt: 1_500 });
      expect(store.get('t_cancel')).toMatchObject({ state: 'cancelled', revision: 2, endedAt: 1_600 });
      expect(store.get('t_prev_int')).toMatchObject({ state: 'interrupted', revision: 5, endedAt: 1_700 });
      expect(store.listActive().map((t) => t.id)).toEqual(['t_wait']);
      expect(liveTurns.snapshot().busyBotIds).toEqual([]);
      expect(events.at(-1)).toMatchObject({ type: 'resync', reason: 'restart' });
    });
  });

  describe('WorkflowEngine', () => {
    it('validates DAG topologies and executes readyNodes in topological order', () => {
      expect(validateNet({ id: 'n0', roomId: 'r1', initiatorBotId: 'b1', nodes: [], timeoutMs: null })).toEqual([
        expect.objectContaining({ code: 'empty_net' }),
      ]);
      const cyclic: WorkflowNet = {
        id: 'n_bad',
        roomId: 'r1',
        initiatorBotId: 'b1',
        timeoutMs: null,
        nodes: [
          { id: 'a', kind: 'agent', dependsOn: ['b', 'missing', 'a'], prompt: 'A', botIds: [] },
          { id: 'b', kind: 'parallel', dependsOn: ['a'], prompt: 'B', botIds: [] },
          { id: 'a', kind: 'agent', dependsOn: [], prompt: 'dup', botIds: [] },
        ],
      };
      const codes = validateNet(cyclic).map((i) => i.code);
      expect(codes).toEqual(
        expect.arrayContaining(['self_dependency', 'missing_dependency', 'invalid_node', 'duplicate_node', 'cycle']),
      );

      const dag: WorkflowNet = {
        id: 'net_diamond',
        roomId: 'room_wf',
        initiatorBotId: 'bot_net_fallback',
        timeoutMs: 60_000,
        nodes: [
          { id: 'plan', kind: 'agent', dependsOn: [], prompt: 'Plan task', botIds: [] },
          { id: 'impl', kind: 'parallel', dependsOn: ['plan'], prompt: 'Implement slice', botIds: ['bot_w1', 'bot_w2'] },
          { id: 'docs', kind: 'agent', dependsOn: ['plan'], prompt: 'Write docs', botIds: [] },
          { id: 'verify', kind: 'agent', dependsOn: ['impl', 'docs'], prompt: 'Verify all', botIds: ['bot_qa'] },
        ],
      };
      expect(validateNet(dag)).toEqual([]);

      let seq = 0;
      const dispatched: A2AEnvelope[] = [];
      const cards: WorkflowCard[] = [];
      const engine = new WorkflowEngine({
        dispatch: (env) => dispatched.push(env),
        upsertCard: (card) => cards.push(card),
        now: () => 5_000,
        newId: () => `id_${++seq}`,
      });

      const started = engine.start(dag, {
        runId: 'run_1',
        rootTurnId: 'root_1',
        initiatorBotId: 'bot_lead',
        members: ['bot_member'],
        policy: { requiresPlanApproval: false },
      });
      expect(started.ok).toBe(true);
      if (!started.ok) return;

      // run.initiatorBotId takes precedence over net.initiatorBotId and room members
      expect(started.run.leadBotId).toBe('bot_lead');
      expect(cards.at(-1)?.messageId).toBe(wfCardMessageId('run_1'));
      expect(cards.at(-1)?.botId).toBe('bot_lead');

      // Wave 1: only 'plan' is running; readyNodes is empty until 'plan' completes
      expect(started.run.nodes.plan?.state).toBe('running');
      expect(started.run.nodes.impl?.state).toBe('pending');
      expect(readyNodes(started.run)).toEqual([]);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.toBotIds).toEqual(['bot_lead']);

      // Settle 'plan' -> Wave 2 dispatches parallel 'impl' (2 branches) + 'docs' (1 branch); 'verify' waits
      const planTurnId = started.run.nodes.plan!.branches[0]!.turnId;
      expect(engine.onNodeSettled({ runId: 'run_1', nodeId: 'plan', turnId: planTurnId, state: 'completed' })).toBe(true);
      const afterPlan = engine.get('run_1')!;
      expect(afterPlan.nodes.impl?.state).toBe('running');
      expect(afterPlan.nodes.impl?.branches.map((b) => b.botId)).toEqual(['bot_w1', 'bot_w2']);
      expect(afterPlan.nodes.docs?.state).toBe('running');
      expect(afterPlan.nodes.verify?.state).toBe('pending');

      // Settle 'docs' + first 'impl' branch -> 'verify' still blocked on second 'impl' branch
      const [implB1, implB2] = afterPlan.nodes.impl!.branches;
      const docsB = afterPlan.nodes.docs!.branches[0]!;
      engine.onNodeSettled({ runId: 'run_1', nodeId: 'docs', turnId: docsB.turnId, state: 'completed' });
      engine.onNodeSettled({ runId: 'run_1', nodeId: 'impl', turnId: implB1!.turnId, state: 'completed' });
      expect(engine.get('run_1')?.nodes.verify?.state).toBe('pending');

      // Settle second 'impl' branch -> Wave 3 unlocks and dispatches 'verify'
      engine.onNodeSettled({ runId: 'run_1', nodeId: 'impl', turnId: implB2!.turnId, state: 'completed' });
      const afterImpl = engine.get('run_1')!;
      expect(afterImpl.nodes.impl?.state).toBe('completed');
      expect(afterImpl.nodes.verify?.state).toBe('running');

      // Settle 'verify' -> whole workflow completes
      const verifyB = afterImpl.nodes.verify!.branches[0]!;
      engine.onNodeSettled({ runId: 'run_1', nodeId: 'verify', turnId: verifyB.turnId, state: 'completed' });
      const finished = engine.get('run_1')!;
      expect(finished.state).toBe('completed');
      expect(finished.endedAt).toBe(5_000);
      expect(cards.at(-1)?.state).toBe('completed');
    });
  });
});
