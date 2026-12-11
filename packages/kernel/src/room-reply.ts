/**
 * Pure room reply classification, pre-tool narration folding, and silent-finish
 * summary-reask policy. Stateless, I/O-free, and clock-free.
 */

import type { A2AEnvelope, TerminalTurnState, TurnKind, TurnPolicy } from './contracts.ts';

// ── Constants ────────────────────────────────────────────────────────────────

/** Whole-message pass tokens, compared after normalisation (see isSilentPass). */
export const PASS_TOKENS = Object.freeze(['pass', 'no_reply', 'noreply', 'silent_pass'] as const);
/** Turn kinds whose silent finish may earn one summary reask. */
export const REASK_ELIGIBLE_KINDS = Object.freeze(['chat', 'plan', 'continuation'] as const satisfies readonly TurnKind[]);
/** Truncation caps used by buildSummaryReaskPrompt. */
export const REASK_LIMITS = Object.freeze({ request: 500, narration: 800, deliverables: 10 } as const);

// ── Types ────────────────────────────────────────────────────────────────────

export type ReplyClass = 'silent_pass' | 'narration' | 'terminal';

export interface ReplyContext {
  /** A tool call started after this text segment (pre-tool narration). */
  readonly followedByToolCall: boolean;
  /** The producing turn reached a terminal state, or this is its final segment. */
  readonly turnEnded: boolean;
}

export interface ReplySegment {
  readonly id: string;
  readonly rootTurnId: string;   // 1 task = 1 hot bubble scope
  readonly seq: number;          // monotonic within the room; ordering key
  readonly cls: ReplyClass;
}

export interface CollapsedReplies<S extends ReplySegment = ReplySegment> {
  readonly visible: readonly S[]; // narration + terminal, input order
  readonly folded: readonly S[];  // narration hidden under the "已完成 · 查阅 N 项" fold, input order
}

export interface TurnReplyOutcome {
  readonly kind: TurnKind;
  readonly state: TerminalTurnState;
  readonly policy: Pick<TurnPolicy, 'summaryReask'>;
  /** Final foreground text of the turn ('' if none). */
  readonly finalText: string;
  readonly narrationCount: number;
  readonly toolCallCount: number;
  readonly deliverableCount: number;
  /** A summary_reask child already exists for this turn's rootTurnId. */
  readonly reaskIssued: boolean;
}

export interface SummaryReaskInput {
  readonly userRequest: string | null;
  readonly lastNarration: string | null;
  readonly deliverableNames: readonly string[];
}

// ── Internal helpers ─────────────────────────────────────────────────────────

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const TRAILING_PUNCT_RE = /[.。!！]+$/u;
const WHITESPACE_RE = /\s+/g;
const MAX_PASS_LENGTH = 32;
const MAX_WRAPPER_LAYERS = 2;

const WRAPPER_PAIRS = Object.freeze([
  ['**', '**'], ['<', '/>'], ['`', '`'], ['"', '"'], ["'", "'"],
  ['[', ']'], ['(', ')'], ['<', '>'], ['【', '】'], ['（', '）'],
] as const);

function stripTrailingPunct(s: string): string {
  return s.trim().replace(TRAILING_PUNCT_RE, '').trim();
}

function unwrapOnce(s: string): string | null {
  for (const [open, close] of WRAPPER_PAIRS) {
    if (s.length >= open.length + close.length && s.startsWith(open) && s.endsWith(close)) {
      return s.slice(open.length, s.length - close.length);
    }
  }
  return null;
}

function normalizePassText(text: string | null | undefined): string {
  if (text == null) return '';
  const trimmed = text.replace(ZERO_WIDTH_RE, '').trim();
  if (trimmed === '' || trimmed.length > MAX_PASS_LENGTH) return trimmed;
  let cur = stripTrailingPunct(trimmed);
  for (let i = 0; i < MAX_WRAPPER_LAYERS; i += 1) {
    const inner = unwrapOnce(cur);
    if (inner === null) break;
    cur = stripTrailingPunct(inner);
  }
  const lowered = cur.toLowerCase();
  return lowered === '' ? trimmed.toLowerCase() : lowered;
}

function clip(s: string, maxLen: number): string {
  const collapsed = s.replace(WHITESPACE_RE, ' ').trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen)}…` : collapsed;
}

// ── Public functions ─────────────────────────────────────────────────────────

export function isSilentPass(text: string | null | undefined): boolean {
  const normalized = normalizePassText(text);
  return normalized === '' || (PASS_TOKENS as readonly string[]).includes(normalized);
}

export function classifyReply(text: string | null | undefined, ctx: ReplyContext): ReplyClass {
  if (isSilentPass(text)) return 'silent_pass';
  if (ctx.followedByToolCall) return 'narration';
  if (ctx.turnEnded) return 'terminal';
  return 'narration';
}

export function classifyEnvelope(env: Pick<A2AEnvelope, 'kind' | 'text' | 'terminal'>): ReplyClass {
  if (env.kind === 'pass' || isSilentPass(env.text)) return 'silent_pass';
  if (env.terminal) return 'terminal';
  return 'narration';
}

export function collapseNarration<S extends ReplySegment>(segments: readonly S[]): CollapsedReplies<S> {
  const maxTerminalByRoot = new Map<string, number>();
  for (const seg of segments) {
    if (seg.cls === 'terminal') {
      const prev = maxTerminalByRoot.get(seg.rootTurnId);
      if (prev === undefined || seg.seq > prev) maxTerminalByRoot.set(seg.rootTurnId, seg.seq);
    }
  }
  const visible: S[] = [];
  const folded: S[] = [];
  for (const seg of segments) {
    if (seg.cls === 'silent_pass') continue;
    if (seg.cls === 'terminal') {
      visible.push(seg);
      continue;
    }
    const maxTerminalSeq = maxTerminalByRoot.get(seg.rootTurnId);
    if (maxTerminalSeq !== undefined && seg.seq < maxTerminalSeq) folded.push(seg);
    else visible.push(seg);
  }
  return { visible, folded };
}

export function needsSummaryReask(o: TurnReplyOutcome): boolean {
  if (o.state !== 'completed' || o.policy.summaryReask !== true || o.reaskIssued) return false;
  if (!(REASK_ELIGIBLE_KINDS as readonly TurnKind[]).includes(o.kind)) return false;
  if (!isSilentPass(o.finalText) || normalizePassText(o.finalText) !== '') return false;
  return o.narrationCount + o.toolCallCount + o.deliverableCount > 0;
}

export function buildSummaryReaskPrompt(input: SummaryReaskInput): string {
  const lines: string[] = ['You finished your previous turn without a visible reply to the user.'];
  if (input.userRequest != null) {
    const req = clip(input.userRequest, REASK_LIMITS.request);
    if (req !== '') lines.push(`Original request: ${req}`);
  }
  if (input.lastNarration != null) {
    const note = clip(input.lastNarration, REASK_LIMITS.narration);
    if (note !== '') lines.push(`Your last note: ${note}`);
  }
  const names = (input.deliverableNames ?? []).map((d) => d.trim()).filter((d) => d.length > 0);
  if (names.length > 0) {
    const shown = names.slice(0, REASK_LIMITS.deliverables).join(', ');
    const extra = names.length - REASK_LIMITS.deliverables;
    lines.push(extra > 0 ? `Files you produced: ${shown} (+${extra} more)` : `Files you produced: ${shown}`);
  }
  lines.push(
    'Reply now with a brief summary (2–5 sentences) of what you did and the outcome. Mention produced files by name. Do not call tools or restart the work. Reply in the same language as the original request. If there is genuinely nothing to report, reply exactly PASS.',
  );
  return lines.join('\n');
}

export const RoomReplyPolicy = Object.freeze({
  PASS_TOKENS, REASK_ELIGIBLE_KINDS,
  isSilentPass, classifyReply, classifyEnvelope, collapseNarration, needsSummaryReask, buildSummaryReaskPrompt,
} as const);
export type RoomReplyPolicy = typeof RoomReplyPolicy;
