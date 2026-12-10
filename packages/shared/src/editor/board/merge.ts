/**
 * Concurrent board writes merge per element instead of overwriting the whole array.
 *
 *  - client saves (desktop): three-way merge against the versions the client last saw (`base`), so an edit made
 *    elsewhere meanwhile (mobile annotation, AI landing, another device) survives, a delete only wins over an
 *    element nobody touched since, and a stale copy never resurrects something deleted elsewhere;
 *  - P2P inbound: no common base, so the peer snapshot time decides what a missing element means.
 * Same element on both sides: higher `version` wins, ties go to the lower `versionNonce` (Excalidraw's rule,
 * deterministic on every node). Ghost elements are server-owned and handled by the caller.
 */
import type { BoardNode } from "../../models.ts";
import { boardNodesToElements, elementsToBoardNodes } from "./legacy.ts";
import { ghostMark, type BoardElement } from "./scene.ts";

/** id → element version the client based its edit on */
export type BoardBaseVersions = Readonly<Record<string, number>>;

function merge(
  ours: readonly BoardElement[],
  theirs: readonly BoardElement[],
  keepOursOnly: (e: BoardElement) => boolean,
  keepTheirsOnly: (e: BoardElement) => boolean,
  /** both sides hold the element: which copy survives (default: the replica order, `newest`) */
  pick: (theirs: BoardElement, ours: BoardElement) => BoardElement = newest,
): BoardElement[] {
  const O = new Map(ours.filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const T = new Map(theirs.filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const out: BoardElement[] = [];
  for (const t of T.values()) {
    const o = O.get(t.id);
    if (o) out.push(pick(t, o));
    else if (keepTheirsOnly(t)) out.push(t);
  }
  for (const o of O.values()) if (!T.has(o.id) && keepOursOnly(o)) out.push(o);
  // dependencies stay in the state (a connector whose endpoint is missing right now is kept); rendering hides it
  return structuredClone(out);
}

/**
 * Client save onto the server state. `base === null` (an old client that sends no base): the client array stays
 * authoritative, as before.
 */
export function mergeClientBoardScene(server: readonly BoardElement[], client: readonly BoardElement[], base: BoardBaseVersions | null): BoardElement[] {
  if (!base) return structuredClone(client.filter((e) => !e.isDeleted));
  const known = (id: string) => Object.prototype.hasOwnProperty.call(base, id);
  return merge(
    server,
    client,
    // only on the server: new to the client → keep; the client had it and removed it → keep only if edited since
    (s) => !known(s.id) || s.version > base[s.id]!,
    // only on the client: brand new → keep; deleted on the server since the client's base → keep only if the
    // client edited it after that base (edit wins over delete)
    (c) => !known(c.id) || c.version > base[c.id]!,
    // on both sides: a copy the client did not edit since its base (every edit bumps the version) is just its stale
    // view — the server's copy stays, even when the server kept another same-version copy by nonce or content;
    // an edited copy competes under the replica order
    (c, s) => (known(c.id) && c.version <= base[c.id]! ? s : newest(c, s)),
  );
}

/** P2P inbound snapshot (taken at `peerUpdatedAt`) onto the local state. */
export function mergePeerBoardScene(local: readonly BoardElement[], peer: readonly BoardElement[], peerUpdatedAt: number): BoardElement[] {
  return merge(
    local,
    peer,
    // missing on the peer: deleted there, unless we changed it after the peer's snapshot
    (l) => (Number.isFinite(l.updated) ? l.updated : 0) > peerUpdatedAt,
    () => true,
  );
}

/**
 * Carrier form of `mergePeerBoardScene` for the P2P / cloud inbound paths (`DocItem.boardNodes`). Both sides go
 * through the shared sanitizer (via `boardNodesToElements`); local server-owned ghosts are kept, a peer's ghosts
 * are ignored (their reviews live on the peer).
 */
export function mergePeerBoardNodes(local: readonly BoardNode[] | null | undefined, peer: readonly BoardNode[], peerUpdatedAt: number): BoardNode[] {
  const L = boardNodesToElements(local);
  const P = boardNodesToElements(peer).filter((e) => !ghostMark(e));
  const merged = mergePeerBoardScene(
    L.filter((e) => !ghostMark(e)),
    P,
    peerUpdatedAt,
  );
  return elementsToBoardNodes([...merged, ...L.filter((e) => ghostMark(e))]);
}

/* ------------------------------------------------------------------ */
/* Replicas with explicit delete records (P2P / cloud convergence)     */
/* ------------------------------------------------------------------ */

/** id → element version at which it was deleted (a delete record / tombstone). */
export type BoardTombstones = Record<string, number>;
/** The synced board state of one node: carriers + delete records. */
export interface BoardReplica {
  boardNodes: BoardNode[];
  boardTombstones: BoardTombstones;
}
export const BOARD_TOMBSTONE_LIMIT = 20_000;
const TOMB_ID = /^[A-Za-z0-9_:-]{1,120}$/;

/** Untrusted delete records (peer / cloud / client) → a bounded, well-formed map. */
export function sanitizeBoardTombstones(raw: unknown): BoardTombstones {
  const out: BoardTombstones = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const entries: Array<[string, number]> = [];
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!TOMB_ID.test(id) || typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > Number.MAX_SAFE_INTEGER) continue;
    entries.push([id, v]);
  }
  return capTombstones(Object.fromEntries(entries));
}

function capTombstones(t: BoardTombstones): BoardTombstones {
  const keys = Object.keys(t);
  if (keys.length <= BOARD_TOMBSTONE_LIMIT) return t;
  // keep the most recent deletes (highest version, then id for determinism)
  keys.sort((x, y) => t[y]! - t[x]! || (x < y ? -1 : x > y ? 1 : 0));
  return Object.fromEntries(keys.slice(0, BOARD_TOMBSTONE_LIMIT).map((k) => [k, t[k]!]));
}

function maxTombstones(a: BoardTombstones, b: BoardTombstones): BoardTombstones {
  const out: BoardTombstones = { ...a };
  for (const [id, v] of Object.entries(b)) out[id] = Math.max(out[id] ?? 0, v);
  return capTombstones(out);
}

/** Total order on two copies of one element (version, then nonce, then content) — identical on every node. */
function newest(a: BoardElement, b: BoardElement): BoardElement {
  if (a.version !== b.version) return a.version > b.version ? a : b;
  if (a.versionNonce !== b.versionNonce) return a.versionNonce < b.versionNonce ? a : b;
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  return ja <= jb ? a : b;
}

/**
 * Deterministic layer order of a merged replica, independent of which side was folded first: elements with a
 * fractional `index` by index (then id); elements without one (legacy / migrated) above them, by id.
 */
export function boardLayerOrder(els: readonly BoardElement[]): BoardElement[] {
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return [...els].sort((x, y) => {
    const xi = typeof x.index === "string" && x.index ? x.index : null;
    const yi = typeof y.index === "string" && y.index ? y.index : null;
    if (xi !== null && yi !== null) return cmp(xi, yi) || cmp(x.id, y.id);
    if (xi !== null) return -1;
    if (yi !== null) return 1;
    return cmp(x.id, y.id);
  });
}

/**
 * The single server-side commit point for a board: `next` becomes the board, every (non-ghost) element that
 * disappeared gets a delete record newer than its last version, and an element that is present again is made
 * strictly newer than its delete record (so the re-creation wins on every replica).
 */
export function commitBoardElements(
  prev: { boardNodes?: readonly BoardNode[] | null; boardTombstones?: unknown },
  next: readonly BoardElement[],
): BoardReplica {
  const tombs: BoardTombstones = { ...sanitizeBoardTombstones(prev.boardTombstones) };
  const before = boardNodesToElements(prev.boardNodes);
  for (const e of next) {
    if (e.isDeleted && !ghostMark(e)) tombs[e.id] = Math.max(tombs[e.id] ?? 0, e.version);
  }
  // replicated state keeps references as they are (rendering hides connectors without endpoints)
  const live = next.filter((e) => !e.isDeleted).map((e) => {
    const t = tombs[e.id];
    if (t === undefined) return e;
    delete tombs[e.id];
    return e.version > t ? e : { ...e, version: t + 1 };
  });
  const has = new Set(live.map((e) => e.id));
  for (const e of before) {
    if (e.isDeleted || ghostMark(e) || has.has(e.id)) continue;
    tombs[e.id] = Math.max(tombs[e.id] ?? 0, e.version + 1);
  }
  return { boardNodes: elementsToBoardNodes(live), boardTombstones: capTombstones(tombs) };
}

/**
 * State-based merge of two replicas (commutative, associative, idempotent): per element the newest copy wins,
 * a delete record wins over any copy that is not newer than it, and an element missing on one side without a
 * delete record there is kept (that side simply never saw it). `local`'s server-owned ghosts are kept, the
 * other side's ghosts are ignored (their reviews live on that node).
 */
export function mergeBoardReplicas(
  local: { boardNodes?: readonly BoardNode[] | null; boardTombstones?: unknown },
  remote: { boardNodes?: readonly BoardNode[] | null; boardTombstones?: unknown },
): BoardReplica {
  const L = boardNodesToElements(local.boardNodes);
  const R = boardNodesToElements(remote.boardNodes).filter((e) => !ghostMark(e));
  const tombs = maxTombstones(sanitizeBoardTombstones(local.boardTombstones), sanitizeBoardTombstones(remote.boardTombstones));
  const byId = new Map<string, BoardElement>();
  for (const e of [...L.filter((x) => !ghostMark(x)), ...R]) {
    if (e.isDeleted) {
      tombs[e.id] = Math.max(tombs[e.id] ?? 0, e.version);
      continue;
    }
    const cur = byId.get(e.id);
    byId.set(e.id, cur ? newest(cur, e) : e);
  }
  const live = [...byId.values()].filter((e) => !(tombs[e.id] !== undefined && tombs[e.id]! >= e.version));
  for (const e of live) delete tombs[e.id];
  const merged = structuredClone([...boardLayerOrder(live), ...L.filter((e) => ghostMark(e))]);
  return { boardNodes: elementsToBoardNodes(merged), boardTombstones: capTombstones(tombs) };
}

/**
 * P2P / cloud inbound board snapshot onto the local replica. A tombstone-aware sender (`boardTombstones` present)
 * goes through the order-independent replica merge whatever its doc-level `updatedAt`; a legacy sender (no delete
 * records) keeps the snapshot-time heuristic, and only when its snapshot is not older than ours.
 * Returns null when nothing should change.
 */
export function mergeIncomingBoard(
  local: { boardNodes?: readonly BoardNode[] | null; boardTombstones?: unknown; updatedAt?: number },
  incoming: { boardNodes?: unknown; boardTombstones?: unknown; updatedAt?: number },
): BoardReplica | null {
  if (!Array.isArray(incoming.boardNodes)) return null;
  const peerNodes = incoming.boardNodes as BoardNode[];
  const aware = Boolean(incoming.boardTombstones) && typeof incoming.boardTombstones === "object" && !Array.isArray(incoming.boardTombstones);
  if (aware) return mergeBoardReplicas(local, { boardNodes: peerNodes, boardTombstones: incoming.boardTombstones });
  const at = typeof incoming.updatedAt === "number" && Number.isFinite(incoming.updatedAt) ? incoming.updatedAt : 0;
  if (typeof local.updatedAt === "number" && at < local.updatedAt) return null;
  return commitBoardElements(local, boardNodesToElements(mergePeerBoardNodes(local.boardNodes, peerNodes, at)));
}

/**
 * Version restore: the restored elements replace the board and are made strictly newer than the current copies
 * and delete records, so peers holding the pre-restore state do not undo it (and what the restore removes gets a
 * delete record through the commit).
 */
export function restoreBoardElements(
  prev: { boardNodes?: readonly BoardNode[] | null; boardTombstones?: unknown },
  restored: readonly BoardElement[],
): BoardReplica {
  const cur = new Map(boardNodesToElements(prev.boardNodes).map((e) => [e.id, e]));
  const tombs = sanitizeBoardTombstones(prev.boardTombstones);
  const next = restored
    .filter((e) => !e.isDeleted)
    .map((e) => {
      const c = cur.get(e.id);
      if (c && JSON.stringify(c) === JSON.stringify(e)) return e;
      const floor = Math.max(c?.version ?? 0, tombs[e.id] ?? 0, e.version);
      return { ...e, version: floor + 1 };
    });
  return commitBoardElements(prev, next);
}
