/**
 * @3pace/kernel turn-runner — single-bot room-locked turn execution, stale-session self-heal,
 * epoch-gated streaming sink, error classification, and cross-room queue draining.
 */

import { ERROR_HINT_CODES } from './contracts.ts';
import type { A2AEnvelope, DeliverableItem, ErrorHint, ErrorHintAction, ErrorHintCode, QueueNotice, TurnRun } from './contracts.ts';
import { filterDeliverables } from './deliverables.ts';
import type { KernelEventBus } from './event-bus.ts';
import type { LiveTurns, TurnEpoch } from './live-turns.ts';
import type { RoomMemberLock } from './room-lock.ts';
import type { RoomQueue } from './room-queue.ts';
import { isTerminalState } from './turn-store.ts';
import type { TurnRunStore } from './turn-store.ts';

export interface TurnRequest {
  readonly turnId: string;
  readonly prompt: string;
  readonly envelope: A2AEnvelope | null;
  readonly context: Readonly<Record<string, unknown>> | null;
}
export interface TurnExecSpec {
  readonly turn: TurnRun;
  readonly request: TurnRequest;
  readonly sessionId: string | null;
  readonly signal: AbortSignal;
}
/** Each method returns false when the event was dropped (the epoch is dead). */
export interface TurnExecSink {
  pid(pid: number): boolean;
  session(sessionId: string): boolean;
  text(chunk: string): boolean;
  deliverables(items: readonly DeliverableItem[]): boolean;
}
export type TurnExecResult =
  | { readonly outcome: 'completed' | 'needs_approval'; readonly sessionId: string | null; readonly replyMessageId: string | null }
  | { readonly outcome: 'failed'; readonly error: unknown };
export interface TurnKillTarget { readonly turnId: string | null; readonly pid: number | null; }
export interface TurnExecutor {
  run(spec: TurnExecSpec, sink: TurnExecSink): Promise<TurnExecResult>;
  kill(target: TurnKillTarget): void | Promise<void>;
}
export type TurnStartResult =
  | { readonly status: 'started'; readonly turn: TurnRun; readonly done: Promise<TurnRun | null> }
  | { readonly status: 'queued'; readonly notice: QueueNotice }
  | { readonly status: 'rejected'; readonly reason: 'not_found' | 'not_startable' | 'store_error' };
export interface TurnRunnerOptions {
  readonly store: TurnRunStore;
  readonly liveTurns: LiveTurns;
  readonly bus: KernelEventBus;
  readonly lock: RoomMemberLock;
  readonly queue: RoomQueue;
  readonly executor: TurnExecutor;
  readonly onSettled?: (turn: TurnRun) => void;
  readonly onError?: (error: unknown, turnId: string | null) => void;
}

const HINT_CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_HINT_CODES);
const HINT_ACTION_SET: ReadonlySet<string> = new Set<ErrorHintAction>(['retry', 'reauth', 'open_settings', 'install_cli', 'none']);
const SECRET_RE = /(sk-[\w-]{8,}|(api[_-]?key|token)["'=:\s]+[\w-]{8,})/gi;
const HOME_RE = /\/(Users|home)\/[^/\s'"():,;]+/g;
const MAX_DETAIL_CHARS = 2048;
const MAX_TIMEOUT_MS = 0x7fffffff;
const EMPTY_DELIVERABLES: readonly DeliverableItem[] = Object.freeze([]);

const RULES: readonly (readonly [ErrorHintCode, RegExp])[] = [
  ['session_stale', /(session|conversation)[^\n]{0,40}(not found|expired|invalid|does not exist)|no conversation found/i],
  ['cli_missing', /ENOENT|command not found|not installed/i],
  ['auth_required', /\b401\b|unauthori[sz]ed|not logged in|log ?in required|invalid api key|authenticat/i],
  ['quota_exhausted', /quota|insufficient.?credit|billing|usage limit/i],
  ['rate_limited', /\b429\b|rate.?limit|too many requests|overloaded/i],
  ['context_overflow', /context (length|window)|prompt is too long|maximum context|too many tokens/i],
  ['model_unavailable', /model[^\n]{0,40}(not found|unavailable|not supported|does not exist)/i],
  ['permission_denied', /EACCES|EPERM|permission denied/i],
  ['timeout', /ETIMEDOUT|timed? ?out/i],
  ['network', /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network/i],
  ['process_crashed', /exit(ed)? (with )?code|SIG(SEGV|KILL|ABRT)|crash/i],
];

const HINTS: Readonly<Record<ErrorHintCode, readonly [message: string, action: ErrorHintAction, retryable: boolean]>> = {
  cli_missing: ['未找到 CLI，请先安装', 'install_cli', false],
  auth_required: ['登录已失效，请重新认证', 'reauth', false],
  rate_limited: ['请求过于频繁，请稍后重试', 'retry', true],
  quota_exhausted: ['额度已用尽，请检查账单或配额', 'open_settings', false],
  network: ['网络连接失败，请检查网络后重试', 'retry', true],
  timeout: ['执行超时，可稍后重试', 'retry', true],
  context_overflow: ['上下文超出模型上限，请开启新会话', 'none', false],
  session_stale: ['会话已过期，已重新开始', 'retry', true],
  process_crashed: ['进程异常退出，可重试', 'retry', true],
  interrupted_by_restart: ['应用重启时任务中断，可继续', 'retry', true],
  permission_denied: ['权限不足，请检查目录或系统权限', 'open_settings', false],
  model_unavailable: ['所选模型当前不可用，请切换模型', 'open_settings', false],
  cancelled: ['任务已取消', 'none', false],
  unknown: ['执行出错，请稍后重试', 'retry', true],
};

function safeStr(v: unknown): string {
  try { return String(v); } catch { return ''; }
}
function sanitizeDetail(raw: string): string | null {
  const cleaned = raw.replace(SECRET_RE, '[redacted]').replace(HOME_RE, '~').trim();
  return cleaned.length === 0 ? null : cleaned.slice(0, MAX_DETAIL_CHARS);
}
function hintFor(code: ErrorHintCode, detail: string | null = null): ErrorHint {
  const [message, action, retryable] = HINTS[code];
  return Object.freeze({ code, message, action, retryable, detail });
}

export function toErrorHint(error: unknown): ErrorHint {
  try {
    if (error !== null && typeof error === 'object') {
      const o = error as Record<string, unknown>;
      if (!(error instanceof Error) && typeof o.code === 'string' && HINT_CODE_SET.has(o.code) && typeof o.message === 'string') {
        const code = o.code as ErrorHintCode;
        const [defMsg, defAct, defRet] = HINTS[code];
        const validFull = typeof o.action === 'string' && HINT_ACTION_SET.has(o.action)
          && typeof o.retryable === 'boolean' && (o.detail === null || typeof o.detail === 'string');
        if (validFull && Object.isFrozen(error)) return error as unknown as ErrorHint;
        const firstLine = (o.message.split('\n')[0] ?? '').trim();
        return Object.freeze({
          code,
          message: firstLine || defMsg,
          action: typeof o.action === 'string' && HINT_ACTION_SET.has(o.action) ? (o.action as ErrorHintAction) : defAct,
          retryable: typeof o.retryable === 'boolean' ? o.retryable : defRet,
          detail: typeof o.detail === 'string' ? sanitizeDetail(o.detail) : null,
        });
      }
      const parts: string[] = [];
      const c = o.code != null ? safeStr(o.code) : '';
      if (c) parts.push(c);
      if (typeof o.message === 'string' && o.message) parts.push(o.message);
      if (typeof o.stderr === 'string' && o.stderr) parts.push(o.stderr);
      const text = parts.join('\n');
      for (const [code, re] of RULES) if (re.test(text)) return hintFor(code, sanitizeDetail(text));
      return hintFor('unknown', sanitizeDetail(text));
    }
    const text = error == null ? '' : safeStr(error);
    for (const [code, re] of RULES) if (re.test(text)) return hintFor(code, sanitizeDetail(text));
    return hintFor('unknown', sanitizeDetail(text));
  } catch {
    return hintFor('unknown');
  }
}

interface ActiveRun {
  readonly turnId: string; readonly threadId: string; readonly botId: string; readonly epoch: TurnEpoch;
  readonly request: TurnRequest; readonly ctrl: AbortController; timer: ReturnType<typeof setTimeout> | undefined;
  pid: number | null; attempt: number; offset: number; settled: boolean;
  readonly files: Map<string, DeliverableItem>; readonly resolve: (t: TurnRun | null) => void;
}
type Settle =
  | { readonly outcome: 'completed' | 'needs_approval'; readonly sessionId: string | null; readonly replyMessageId: string | null }
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'failed'; readonly hint: ErrorHint };

function synthEnvelope(turn: TurnRun): A2AEnvelope {
  return Object.freeze({
    id: `q_${turn.id}`, roomId: turn.threadId, turnId: turn.id, rootTurnId: turn.rootTurnId,
    fromBotId: turn.initiatorBotId ?? turn.botId, toBotIds: Object.freeze([turn.botId]),
    kind: 'request', text: '', terminal: false, hop: 0, replyTo: null,
    deliverables: EMPTY_DELIVERABLES, createdAt: turn.queuedAt,
  });
}

export class TurnRunner {
  readonly #store: TurnRunStore; readonly #live: LiveTurns; readonly #bus: KernelEventBus;
  readonly #lock: RoomMemberLock; readonly #queue: RoomQueue; readonly #executor: TurnExecutor;
  readonly #onSettled: ((turn: TurnRun) => void) | undefined;
  readonly #onError: ((error: unknown, turnId: string | null) => void) | undefined;
  readonly #runs = new Map<string, ActiveRun>();
  readonly #queued = new Map<string, { readonly request: TurnRequest; readonly envelopeId: string; readonly roomId: string }>();

  constructor(o: TurnRunnerOptions) {
    this.#store = o.store; this.#live = o.liveTurns; this.#bus = o.bus;
    this.#lock = o.lock; this.#queue = o.queue; this.#executor = o.executor;
    this.#onSettled = o.onSettled; this.#onError = o.onError;
  }

  start(req: TurnRequest): TurnStartResult {
    const id = req?.turnId;
    if (typeof id !== 'string' || id.length === 0) return Object.freeze({ status: 'rejected', reason: 'not_found' });
    const turn = this.#safe(() => this.#store.get(id), id);
    if (!turn) return Object.freeze({ status: 'rejected', reason: 'not_found' });
    if (turn.state !== 'queued' && turn.state !== 'waiting_approval') {
      return Object.freeze({ status: 'rejected', reason: 'not_startable' });
    }
    const prevQueued = this.#queued.get(id);
    if (prevQueued) {
      const existing = this.#queue.noticeFor(prevQueued.envelopeId);
      if (existing) return Object.freeze({ status: 'queued', notice: existing });
      this.#queued.delete(id);
    }
    const roomId = turn.threadId;
    const hasQueuedForBot = this.#queue.list(roomId).some((n) => n.botId === turn.botId);
    if (hasQueuedForBot || !this.#lock.tryClaim(turn.botId, roomId, id).ok) {
      const envelope = req.envelope ?? synthEnvelope(turn);
      const notice = this.#safe(() => this.#queue.enqueue({ envelope, botId: turn.botId, turnId: id, enqueuedAt: turn.queuedAt }), id);
      if (!notice) return Object.freeze({ status: 'rejected', reason: 'store_error' });
      this.#queued.set(id, { request: req, envelopeId: envelope.id, roomId });
      this.#bus.publish({ type: 'turn.queued', notice });
      return Object.freeze({ status: 'queued', notice });
    }
    return this.#begin(turn, req);
  }

  cancel(turnId: string): boolean {
    if (typeof turnId !== 'string' || turnId.length === 0) return false;
    const active = this.#runs.get(turnId);
    if (active) { this.#abort(active, { outcome: 'cancelled' }); return true; }
    let removedFromQueue = false;
    const queued = this.#queued.get(turnId);
    if (queued) {
      this.#queued.delete(turnId);
      const removed = this.#queue.cancel(queued.envelopeId);
      removedFromQueue = removed !== null;
      for (const notice of this.#queue.list(removed?.roomId ?? queued.roomId)) this.#bus.publish({ type: 'turn.queued', notice });
    }
    const t = this.#safe(() => this.#store.get(turnId), turnId);
    if (!t || isTerminalState(t.state)) return removedFromQueue;
    this.#safe(() => this.#store.transition(turnId, 'cancelled'), turnId);
    const freed = this.#lock.releaseTurn(turnId);
    this.#drainFor(t.threadId, freed);
    return true;
  }

  drain(roomId: string): number {
    if (typeof roomId !== 'string' || roomId.length === 0) return 0;
    let started = 0;
    while (true) {
      const item = this.#queue.takeNextRunnable(roomId, (b) => this.#lock.holderOf(b) === null);
      if (!item) break;
      const q = this.#queued.get(item.turnId);
      this.#queued.delete(item.turnId);
      if (!q) continue;
      const turn = this.#safe(() => this.#store.get(item.turnId), item.turnId);
      if (!turn || (turn.state !== 'queued' && turn.state !== 'waiting_approval')) continue;
      if (!this.#lock.tryClaim(item.botId, roomId, item.turnId).ok) continue;
      if (this.#begin(turn, q.request).status === 'started') started += 1;
    }
    if (started > 0) for (const notice of this.#queue.list(roomId)) this.#bus.publish({ type: 'turn.queued', notice });
    return started;
  }

  reapOrphans(pids: readonly number[]): void {
    for (const pid of pids) this.#kill({ turnId: null, pid });
  }

  #begin(turn: TurnRun, req: TurnRequest): TurnStartResult {
    const id = turn.id;
    let running: TurnRun;
    try { running = this.#store.transition(id, 'running', undefined, turn.state); }
    catch (e) { this.#lock.release(turn.botId, id); this.#report(e, id); return Object.freeze({ status: 'rejected', reason: 'store_error' }); }
    const entry = this.#live.get(id);
    if (!entry || entry.phase !== 'running') {
      this.#lock.release(turn.botId, id);
      this.#report(new Error(`turn-runner: missing running epoch for ${id}`), id);
      return Object.freeze({ status: 'rejected', reason: 'store_error' });
    }
    let resolve!: (t: TurnRun | null) => void;
    const done = new Promise<TurnRun | null>((r) => { resolve = r; });
    const run: ActiveRun = {
      turnId: id, threadId: running.threadId, botId: running.botId, epoch: entry.epoch,
      request: req, ctrl: new AbortController(), timer: undefined, pid: null, attempt: 0,
      offset: 0, settled: false, files: new Map(), resolve,
    };
    this.#runs.set(id, run);
    const ms = running.policy.timeoutMs;
    if (Number.isFinite(ms) && ms <= MAX_TIMEOUT_MS) {
      run.timer = setTimeout(() => this.#abort(run, { outcome: 'failed', hint: hintFor('timeout') }), Math.max(0, ms));
    }
    void Promise.resolve().then(() => this.#execute(run)).catch((e: unknown) => this.#settle(run, { outcome: 'failed', hint: toErrorHint(e) }));
    return Object.freeze({ status: 'started', turn: running, done });
  }

  async #execute(run: ActiveRun): Promise<void> {
    const id = run.turnId;
    let sessionId = this.#safe(() => this.#store.get(id), id)?.sessionId ?? null;
    let healed = false;
    while (!run.settled) {
      const snap = this.#safe(() => this.#store.get(id), id);
      if (!snap || snap.state !== 'running') { this.#settle(run, { outcome: 'cancelled' }); return; }
      const n = ++run.attempt;
      let r: TurnExecResult;
      try { r = await this.#executor.run(Object.freeze({ turn: snap, request: run.request, sessionId, signal: run.ctrl.signal }), this.#sink(run, n)); }
      catch (error) { r = { outcome: 'failed', error }; }
      if (run.settled) return;
      if (r.outcome === 'failed' && !healed && sessionId !== null && toErrorHint(r.error).code === 'session_stale') {
        healed = true; sessionId = null; run.pid = null;
        this.#safe(() => this.#store.annotate(id, { sessionId: null }), id);
        continue;
      }
      this.#settle(run, r.outcome === 'failed' ? { outcome: 'failed', hint: toErrorHint(r.error) } : r);
      return;
    }
  }

  #sink(run: ActiveRun, n: number): TurnExecSink {
    const ok = (): boolean => !run.settled && !run.ctrl.signal.aborted && run.attempt === n && this.#live.accept(run.turnId, run.epoch);
    return {
      pid: (p: number): boolean => {
        if (!ok()) { this.#kill({ turnId: run.turnId, pid: p }); return false; }
        run.pid = p; this.#safe(() => this.#store.attachPid(run.turnId, p), run.turnId); return true;
      },
      session: (s: string): boolean => {
        if (!ok()) return false;
        this.#safe(() => this.#store.annotate(run.turnId, { sessionId: s }), run.turnId); return true;
      },
      text: (c: string): boolean => {
        if (!ok()) return false;
        if (c.length > 0) {
          const offset = run.offset; run.offset += c.length;
          this.#bus.publish({ type: 'turn.delta', turnId: run.turnId, threadId: run.threadId, offset, text: c });
        }
        return true;
      },
      deliverables: (items: readonly DeliverableItem[]): boolean => {
        if (!ok()) return false;
        for (const item of items) run.files.set(item.id || item.path, item);
        const filtered = Object.freeze(filterDeliverables([...run.files.values()]));
        this.#bus.publish({ type: 'deliverables.updated', threadId: run.threadId, turnId: run.turnId, items: filtered });
        return true;
      },
    };
  }

  #abort(run: ActiveRun, s: Settle): void {
    if (run.settled || run.ctrl.signal.aborted) return;
    try { run.ctrl.abort(); } catch (e) { this.#report(e, run.turnId); }
    this.#kill({ turnId: run.turnId, pid: run.pid });
    this.#settle(run, s);
  }

  #settle(run: ActiveRun, s: Settle): void {
    if (run.settled) return;
    run.settled = true;
    if (run.timer !== undefined) { clearTimeout(run.timer); run.timer = undefined; }
    const id = run.turnId;
    this.#runs.delete(id);
    let final = this.#safe(() => this.#store.get(id), id);
    if (final?.state === 'running') {
      try {
        if (s.outcome === 'cancelled') final = this.#store.transition(id, 'cancelled', undefined, 'running');
        else if (s.outcome === 'failed') final = this.#store.transition(id, 'failed', { error: s.hint }, 'running');
        else {
          const patch: { sessionId?: string; replyMessageId?: string } = {};
          if (s.sessionId !== null) patch.sessionId = s.sessionId;
          if (s.replyMessageId !== null) patch.replyMessageId = s.replyMessageId;
          final = this.#store.transition(id, s.outcome === 'completed' ? 'completed' : 'waiting_approval', patch, 'running');
        }
      } catch (e) { this.#report(e, id); this.#live.end(id, run.epoch); final = this.#safe(() => this.#store.get(id), id); }
    } else if (this.#live.accept(id, run.epoch)) this.#live.end(id, run.epoch);
    const freed = this.#lock.releaseTurn(id);
    run.resolve(final);
    if (final !== null) this.#safe(() => this.#onSettled?.(final), id);
    this.#drainFor(run.threadId, freed);
  }

  #drainFor(roomId: string, freed: readonly string[]): void {
    const seen = new Set<string>([roomId]);
    this.drain(roomId);
    if (freed.length === 0) return;
    const freedSet = new Set<string>(freed);
    for (const notice of this.#queue.list()) {
      if (freedSet.has(notice.botId) && !seen.has(notice.roomId)) { seen.add(notice.roomId); this.drain(notice.roomId); }
    }
  }

  #kill(target: TurnKillTarget): void {
    const t = Object.freeze({ turnId: target.turnId, pid: target.pid });
    try { void Promise.resolve(this.#executor.kill(t)).catch((e: unknown) => this.#report(e, t.turnId)); }
    catch (e) { this.#report(e, t.turnId); }
  }
  #report(error: unknown, turnId: string | null): void { try { this.#onError?.(error, turnId); } catch { /* ignore */ } }
  #safe<T>(fn: () => T, turnId: string | null): T | null { try { return fn(); } catch (e) { this.#report(e, turnId); return null; } }
}
