import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { boardNodesToElements, commitBoardElements, liveElements, type BoardElement, type BoardNode, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { buildIncrementalPayloadForNamespace, mergeRemoteEnvelopesIntoStore, type CloudSyncEnvelopePayload } from "../p2p/cloud-sync.ts";
import { upsertIncomingDocIntoSnapshot } from "../p2p/sync.ts";

/**
 * Astra REJECT round 2 · #4: P2P and cloud inbound board snapshots are merged per element with explicit delete
 * records BEFORE any whole-doc `updatedAt` gate, so an older snapshot carrying a still-valid edit is not dropped
 * and two nodes receiving the same updates in opposite orders converge.
 */
const SEED: BoardNode[] = [
  { id: "n_a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A", connectToIds: ["n_b"] },
  { id: "n_b", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "B" },
  { id: "n_c", kind: "rect", x: 0, y: 300, w: 160, h: 60, label: "C" },
];
const bump = (e: BoardElement, patch: Partial<BoardElement>): BoardElement => ({ ...e, ...patch, version: e.version + 1, versionNonce: e.versionNonce + 3 });

let dirs: string[] = [];
const saved = { seed: process.env.THREE_PACE_DEMO_SEED, test: process.env.THREE_PACE_TEST_MODE };
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  dirs = [];
  for (const [k, v] of [["THREE_PACE_DEMO_SEED", saved.seed], ["THREE_PACE_TEST_MODE", saved.test]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function newStore(): ThreePaceStore {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-board-sync-"));
  dirs.push(d);
  return new ThreePaceStore(d);
}

const T0 = 1_700_000_000_000;
const base = commitBoardElements({}, boardNodesToElements(SEED));
const e0 = boardNodesToElements(base.boardNodes);

/** The board doc as each node sends it (P2P doc payload / cloud envelope doc). */
function snapshot(els: BoardElement[], updatedAt: number) {
  const r = commitBoardElements(base, els);
  return { id: "doc_board_sync", title: "白板", kind: "board" as const, content: "", visibility: "shared" as const, grants: [], ...r, updatedAt };
}
// remote edits A (older snapshot); the other node edits B and deletes C later (newer snapshot)
const older = snapshot(e0.map((e) => (e.id === "n_a" ? bump(e, { x: 111 }) : e)), T0 + 10);
const newer = snapshot(
  e0.filter((e) => e.id !== "n_c" && e.containerId !== "n_c").map((e) => (e.id === "n_b" ? bump(e, { y: 222 }) : e)),
  T0 + 20,
);

function seedDoc(store: ThreePaceStore) {
  store.mutate("seed_board", (snap) => {
    snap.docs.push({
      id: "doc_board_sync",
      title: "白板",
      kind: "board",
      ownerId: snap.me.id,
      ownerName: snap.me.name,
      projectId: null,
      groupId: null,
      visibility: "shared",
      grants: [],
      content: "",
      ...structuredClone(base),
      createdBy: "person",
      createdAt: T0,
      updatedAt: T0,
    } as DocItem);
  });
}
const view = (store: ThreePaceStore) => {
  const d = store.getSnapshot().docs.find((x) => x.id === "doc_board_sync")!;
  const els = liveElements(boardNodesToElements(d.boardNodes));
  return Object.fromEntries(els.filter((e) => e.type === "rectangle").map((e) => [e.id, [e.x, e.y]]));
};
const EXPECTED = { n_a: [111, 0], n_b: [300, 222] };

describe("P2P inbound · upsertIncomingDocIntoSnapshot", () => {
  it("an older peer snapshot still contributes its element edits (no whole-board updatedAt drop)", () => {
    const store = newStore();
    seedDoc(store);
    store.mutate("in_newer", (snap) => void upsertIncomingDocIntoSnapshot(snap, structuredClone(newer), null, null, T0 + 30));
    store.mutate("in_older", (snap) => void upsertIncomingDocIntoSnapshot(snap, structuredClone(older), null, null, T0 + 31));
    expect(view(store)).toEqual(EXPECTED);
  });

  it("two nodes receiving the snapshots in opposite orders converge (incl. the delete of C)", () => {
    const x = newStore();
    const y = newStore();
    seedDoc(x);
    seedDoc(y);
    x.mutate("a", (s) => void upsertIncomingDocIntoSnapshot(s, structuredClone(older), null, null, T0 + 30));
    x.mutate("b", (s) => void upsertIncomingDocIntoSnapshot(s, structuredClone(newer), null, null, T0 + 31));
    y.mutate("a", (s) => void upsertIncomingDocIntoSnapshot(s, structuredClone(newer), null, null, T0 + 30));
    y.mutate("b", (s) => void upsertIncomingDocIntoSnapshot(s, structuredClone(older), null, null, T0 + 31));
    expect(view(x)).toEqual(EXPECTED);
    expect(view(y)).toEqual(EXPECTED);
    const tx = x.getSnapshot().docs.find((d) => d.id === "doc_board_sync")!.boardTombstones;
    const ty = y.getSnapshot().docs.find((d) => d.id === "doc_board_sync")!.boardTombstones;
    expect(tx?.n_c).toBeDefined();
    expect(tx).toEqual(ty);
    // the doc-level clock only moves forward
    expect(x.getSnapshot().docs.find((d) => d.id === "doc_board_sync")!.updatedAt).toBe(T0 + 20);
  });

  it("an older snapshot does not roll back other doc fields (title)", () => {
    const store = newStore();
    seedDoc(store);
    store.mutate("in_newer", (s) => void upsertIncomingDocIntoSnapshot(s, { ...structuredClone(newer), title: "新标题" }, null, null, T0 + 30));
    store.mutate("in_older", (s) => void upsertIncomingDocIntoSnapshot(s, { ...structuredClone(older), title: "旧标题" }, null, null, T0 + 31));
    expect(store.getSnapshot().docs.find((d) => d.id === "doc_board_sync")!.title).toBe("新标题");
  });
});

describe("cloud inbound · mergeRemoteEnvelopesIntoStore", () => {
  const env = (doc: ReturnType<typeof snapshot>): CloudSyncEnvelopePayload =>
    ({ version: 1, namespace: "owner:self", senderId: "peer", syncedAt: doc.updatedAt, messages: [], docs: [structuredClone(doc)] }) as unknown as CloudSyncEnvelopePayload;

  it("opposite arrival orders (separate pulls and one batch) converge", () => {
    const x = newStore();
    const y = newStore();
    const z = newStore();
    for (const s of [x, y, z]) seedDoc(s);
    mergeRemoteEnvelopesIntoStore(x, [env(older)], {});
    mergeRemoteEnvelopesIntoStore(x, [env(newer)], {});
    mergeRemoteEnvelopesIntoStore(y, [env(newer)], {});
    mergeRemoteEnvelopesIntoStore(y, [env(older)], {});
    mergeRemoteEnvelopesIntoStore(z, [env(newer), env(older)], {});
    expect(view(x)).toEqual(EXPECTED);
    expect(view(y)).toEqual(EXPECTED);
    expect(view(z)).toEqual(EXPECTED);
  });

  it("the outbound envelope carries the delete records", () => {
    const store = newStore();
    seedDoc(store);
    mergeRemoteEnvelopesIntoStore(store, [env(newer)], {});
    const { payload } = buildIncrementalPayloadForNamespace(store, "owner:self", Date.now(), { lastMessageCreatedAt: 0, pushedMessageIds: [], docUpdatedAtById: {}, uploadedAttachments: {} });
    const d = (payload.docs as Array<{ id: string; boardTombstones?: Record<string, number> }>).find((x) => x.id === "doc_board_sync")!;
    expect(d.boardTombstones?.n_c).toBeDefined();
  });
});
