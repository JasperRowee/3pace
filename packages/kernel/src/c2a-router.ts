/**
 * @3pace/kernel C2A (client-to-agent) deterministic routing, mention parsing, and owner grouping.
 * Pure, dependency-free, and deep-frozen so composer previews and server dispatch never drift.
 */

import type { C2AControls, C2AMode, C2ARouteDecision, OwnerModelGroup } from './contracts.ts';
import { LOCAL_USER_ID } from './turn-policy.ts';

export type C2AThreadKind = 'dm' | 'group';
export type C2AMemberKind = 'human' | 'bot';

export interface C2AMember {
  readonly id: string;
  readonly kind: C2AMemberKind;
  /** Display name; matched case-insensitively after '@'. Blank → not mentionable by name. */
  readonly name: string;
  /** Optional ASCII handle (e.g. 'writer'); null if none. */
  readonly handle: string | null;
  /** Bot: owning human id ('me' = local user). Human: null. */
  readonly ownerId: string | null;
}

export interface C2ARouteContext {
  readonly threadKind: C2AThreadKind;
  /** Human sender: 'me' or a remote user id. */
  readonly senderId: string;
  /** Room members in display order (sender may or may not be included). */
  readonly members: readonly C2AMember[];
  readonly text: string;
  /** Room default bot; ignored unless it is a bot member (and, in multi_group, owned by sender). */
  readonly defaultBotId: string | null;
  /** Composer bot-or-auto override for solo_group; null = use default. */
  readonly selection: 'default_bot' | 'auto' | null;
}

export interface C2AControlFlags {
  readonly showModel: boolean;
  readonly showRouting: boolean;
  readonly showPermission: boolean;
}

export const C2A_ROUTE_REASONS = Object.freeze([
  'bot_dm', 'human_dm', 'mention', 'default_bot', 'auto_owned', 'auto_first', 'no_bots',
  'owner_default', 'owner_first', 'mention_required',
] as const);
export type C2ARouteReason = (typeof C2A_ROUTE_REASONS)[number];

export const C2A_CONTROL_FLAGS: Readonly<Record<C2AControls, C2AControlFlags>> = Object.freeze({
  model_only:   Object.freeze({ showModel: true,  showRouting: false, showPermission: false }),
  none:         Object.freeze({ showModel: false, showRouting: false, showPermission: false }),
  bot_or_auto:  Object.freeze({ showModel: false, showRouting: true,  showPermission: true  }),
  owner_models: Object.freeze({ showModel: true,  showRouting: true,  showPermission: true  }),
  hidden:       Object.freeze({ showModel: false, showRouting: false, showPermission: false }),
});

export type C2ARoute = C2ARouteDecision & {
  readonly flags: C2AControlFlags;
  /** === ownerGroups for multi_group (same frozen ref); [] otherwise. */
  readonly modelGroups: readonly OwnerModelGroup[];
  readonly reason: C2ARouteReason;
};

interface MentionNeedle {
  readonly needle: string;
  readonly memberIndex: number;
  readonly memberId: string;
  readonly asciiWordEnd: boolean;
}

const EMPTY: readonly [] = Object.freeze([]);
const FENCED_CODE_RE = /(`{3,})[\s\S]*?\1`*/g;
const INLINE_CODE_RE = /(?<!`)(`{1,2})(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
const PRE_AT_RE = /[\p{L}\p{N}_.]$/u;
const ASCII_WORD_LAST_RE = /[a-z0-9_]$/;
const ASCII_TRAIL_RE = /^[A-Za-z0-9_\-]/;
const maskSpaces = (m: string): string => ' '.repeat(m.length);

function ownerKey(ownerId: string | null): string {
  return ownerId === null || ownerId.trim().length === 0 ? '' : ownerId;
}

function isValidMember(m: unknown): m is C2AMember {
  if (m === null || typeof m !== 'object') return false;
  const c = m as Record<string, unknown>;
  return (
    typeof c.id === 'string' && c.id.trim().length > 0 &&
    (c.kind === 'human' || c.kind === 'bot') && typeof c.name === 'string' &&
    (c.handle === null || typeof c.handle === 'string') &&
    (c.ownerId === null || typeof c.ownerId === 'string')
  );
}

function normalizeMembers(members: readonly C2AMember[]): C2AMember[] {
  if (!Array.isArray(members)) throw new TypeError('C2ARouter: members must be an array');
  const seen = new Set<string>();
  const out: C2AMember[] = [];
  for (const m of members) {
    if (!isValidMember(m) || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

function buildNeedles(members: readonly C2AMember[]): MentionNeedle[] {
  const seen = new Set<string>();
  const list: MentionNeedle[] = [];
  for (let idx = 0; idx < members.length; idx += 1) {
    const m = members[idx]!;
    for (const raw of [m.name, m.handle]) {
      if (typeof raw !== 'string') continue;
      const needle = raw.trim().toLowerCase();
      if (needle.length === 0 || seen.has(needle)) continue;
      seen.add(needle);
      list.push({ needle, memberIndex: idx, memberId: m.id, asciiWordEnd: ASCII_WORD_LAST_RE.test(needle) });
    }
  }
  return list.sort((a, b) => b.needle.length - a.needle.length || a.memberIndex - b.memberIndex);
}

function parseMentionsNormalized(text: string, members: readonly C2AMember[]): readonly string[] {
  if (!text.includes('@') || members.length === 0) return EMPTY;
  const needles = buildNeedles(members);
  if (needles.length === 0) return EMPTY;
  const masked = text.replace(FENCED_CODE_RE, maskSpaces).replace(INLINE_CODE_RE, maskSpaces);
  const found: string[] = [];
  const seenIds = new Set<string>();
  let i = 0;
  while (i < masked.length) {
    if (masked[i] !== '@' || (i > 0 && PRE_AT_RE.test(masked.slice(Math.max(0, i - 2), i)))) {
      i += 1;
      continue;
    }
    let matchedLen = 0;
    for (const entry of needles) {
      const end = i + 1 + entry.needle.length;
      if (end > masked.length || masked.slice(i + 1, end).toLowerCase() !== entry.needle) continue;
      if (entry.asciiWordEnd && end < masked.length && ASCII_TRAIL_RE.test(masked[end]!)) continue;
      if (!seenIds.has(entry.memberId)) {
        seenIds.add(entry.memberId);
        found.push(entry.memberId);
      }
      matchedLen = entry.needle.length;
      break;
    }
    i += matchedLen > 0 ? matchedLen + 1 : 1;
  }
  return found.length === 0 ? EMPTY : Object.freeze(found);
}

export function parseMentions(text: string, members: readonly C2AMember[]): readonly string[] {
  if (typeof text !== 'string') throw new TypeError('C2ARouter: text must be a string');
  return parseMentionsNormalized(text, normalizeMembers(members));
}

function groupBotsFromNormalized(bots: readonly C2AMember[]): readonly OwnerModelGroup[] {
  if (bots.length === 0) return EMPTY;
  const buckets = new Map<string, string[]>();
  for (const bot of bots) {
    const key = ownerKey(bot.ownerId);
    const list = buckets.get(key);
    if (list !== undefined) list.push(bot.id);
    else buckets.set(key, [bot.id]);
  }
  const keys: string[] = [];
  if (buckets.has(LOCAL_USER_ID)) keys.push(LOCAL_USER_ID);
  for (const k of buckets.keys()) {
    if (k !== LOCAL_USER_ID && k !== '') keys.push(k);
  }
  if (buckets.has('')) keys.push('');
  return Object.freeze(keys.map((id) => Object.freeze({ ownerId: id, botIds: Object.freeze(buckets.get(id)!) })));
}

export function groupBotsByOwnerModel(members: readonly C2AMember[]): readonly OwnerModelGroup[] {
  return groupBotsFromNormalized(normalizeMembers(members).filter((m) => m.kind === 'bot'));
}

export function resolveC2ARoute(ctx: C2ARouteContext): C2ARoute {
  if (ctx === null || typeof ctx !== 'object') throw new TypeError('C2ARouter: context must be an object');
  if (typeof ctx.senderId !== 'string' || ctx.senderId.trim().length === 0) {
    throw new TypeError('C2ARouter: senderId must be a non-empty string');
  }
  if (!Array.isArray(ctx.members)) throw new TypeError('C2ARouter: members must be an array');
  if (typeof ctx.text !== 'string') throw new TypeError('C2ARouter: text must be a string');
  if (ctx.threadKind !== 'dm' && ctx.threadKind !== 'group') {
    throw new TypeError('C2ARouter: threadKind must be "dm" or "group"');
  }

  const members = normalizeMembers(ctx.members);
  const bots: C2AMember[] = [];
  const botById = new Map<string, C2AMember>();
  const humans = new Set<string>([ctx.senderId]);
  for (const m of members) {
    if (m.kind === 'bot') {
      bots.push(m);
      botById.set(m.id, m);
    } else {
      humans.add(m.id);
    }
  }

  const counterpart = ctx.threadKind === 'dm' ? members.find((m) => m.id !== ctx.senderId) : undefined;
  const dmBot = counterpart?.kind === 'bot' ? counterpart : undefined;
  const mentioned = parseMentionsNormalized(ctx.text, members).filter((id) => botById.has(id));

  if (mentioned.length > 0 && !(dmBot !== undefined && mentioned.length === 1 && mentioned[0] === dmBot.id)) {
    return Object.freeze({
      mode: 'explicit_mention', controls: 'hidden', targetBotIds: Object.freeze(mentioned),
      flags: C2A_CONTROL_FLAGS.hidden, modelGroups: EMPTY, reason: 'mention',
    });
  }
  if (ctx.threadKind === 'dm') {
    if (dmBot !== undefined) {
      return Object.freeze({
        mode: 'bot_dm', controls: 'model_only', targetBotIds: Object.freeze<[string]>([dmBot.id]),
        flags: C2A_CONTROL_FLAGS.model_only, modelGroups: EMPTY, reason: 'bot_dm',
      });
    }
    return Object.freeze({
      mode: 'human_dm', controls: 'none', targetBotIds: EMPTY,
      flags: C2A_CONTROL_FLAGS.none, modelGroups: EMPTY, reason: 'human_dm',
    });
  }

  const defaultBot = typeof ctx.defaultBotId === 'string' ? botById.get(ctx.defaultBotId) : undefined;
  if (humans.size <= 1) {
    if (bots.length === 0) {
      return Object.freeze({
        mode: 'solo_group', controls: 'bot_or_auto', selection: 'auto', targetBotIds: EMPTY,
        flags: C2A_CONTROL_FLAGS.bot_or_auto, modelGroups: EMPTY, reason: 'no_bots',
      });
    }
    if (ctx.selection !== 'auto' && defaultBot !== undefined) {
      return Object.freeze({
        mode: 'solo_group', controls: 'bot_or_auto', selection: 'default_bot',
        targetBotIds: Object.freeze([defaultBot.id]), flags: C2A_CONTROL_FLAGS.bot_or_auto,
        modelGroups: EMPTY, reason: 'default_bot',
      });
    }
    const owned = bots.find((b) => ownerKey(b.ownerId) === ctx.senderId);
    const picked = owned ?? bots[0]!;
    return Object.freeze({
      mode: 'solo_group', controls: 'bot_or_auto', selection: 'auto',
      targetBotIds: Object.freeze([picked.id]), flags: C2A_CONTROL_FLAGS.bot_or_auto,
      modelGroups: EMPTY, reason: owned !== undefined ? 'auto_owned' : 'auto_first',
    });
  }

  const ownerGroups = groupBotsFromNormalized(bots);
  const ownedDefault = defaultBot !== undefined && ownerKey(defaultBot.ownerId) === ctx.senderId ? defaultBot : undefined;
  const firstOwned = ownedDefault ?? bots.find((b) => ownerKey(b.ownerId) === ctx.senderId);
  const targetBotIds = firstOwned !== undefined ? Object.freeze([firstOwned.id]) : EMPTY;
  const reason: C2ARouteReason = ownedDefault !== undefined ? 'owner_default' : firstOwned !== undefined ? 'owner_first' : 'mention_required';
  return Object.freeze({
    mode: 'multi_group', controls: 'owner_models', ownerGroups, targetBotIds,
    flags: C2A_CONTROL_FLAGS.owner_models, modelGroups: ownerGroups, reason,
  });
}

function freezeIds(ids: readonly string[]): readonly string[] {
  return ids.length === 0 ? EMPTY : Object.isFrozen(ids) ? ids : Object.freeze([...ids]);
}

export function toRouteDecision(route: C2ARoute): C2ARouteDecision {
  if (route === null || typeof route !== 'object') throw new TypeError('C2ARouter: route must be an object');
  switch (route.mode) {
    case 'bot_dm':
      return Object.freeze({
        mode: 'bot_dm', controls: 'model_only',
        targetBotIds: Object.isFrozen(route.targetBotIds) ? route.targetBotIds : Object.freeze<[string]>([route.targetBotIds[0]]),
      });
    case 'human_dm':
      return Object.freeze({ mode: 'human_dm', controls: 'none', targetBotIds: EMPTY });
    case 'solo_group':
      return Object.freeze({
        mode: 'solo_group', controls: 'bot_or_auto', selection: route.selection,
        targetBotIds: freezeIds(route.targetBotIds),
      });
    case 'multi_group': {
      const ownerGroups = Object.isFrozen(route.ownerGroups)
        ? route.ownerGroups
        : Object.freeze(route.ownerGroups.map((g) => Object.freeze({ ownerId: g.ownerId, botIds: freezeIds(g.botIds) })));
      return Object.freeze({
        mode: 'multi_group', controls: 'owner_models', ownerGroups,
        targetBotIds: freezeIds(route.targetBotIds),
      });
    }
    case 'explicit_mention':
      return Object.freeze({
        mode: 'explicit_mention', controls: 'hidden', targetBotIds: freezeIds(route.targetBotIds),
      });
    default: {
      const unknown = (route as { readonly mode?: C2AMode }).mode;
      throw new TypeError(`C2ARouter: unknown route mode "${String(unknown)}"`);
    }
  }
}
