import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bot, SheetTab } from "@3pace/shared";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 2 · ghost diff batch decisions over HTTP (accept / revert a whole column or region).
 * Identity comes from the trusted request context only; a body `actorUserId` is ignored. A caller without write access
 * gets an ActionCard + needsYou (never a silent 403) and nothing changes.
 */
const BOT = "bot_sheet_batch";
const FRIEND = "friend_outsider";
const FRIEND_NODE = "friendnode0000000000000000000000000000000000000000000000000000beef";
const tempDirs: string[] = [];
const servers: RunningThreePaceServer[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({
  id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))),
});

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-batch-"));
  tempDirs.push(dir);
  const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: dir });
  servers.push(srv);
  const store = srv.store;
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT, name: "表格 Bot", ownerId: snap.me.id, dmThreadId: `th_dm_${BOT}`, busy: false, skillIds: [],
      callPolicy: {
        allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false,
        allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
  const doc = handleAssetAndStudioMutations(store).createDoc({
    title: "经营表", kind: "sheet", sheets: [tab("sh_sales", "销售", [["地区", "金额"], ["华东", "100"], ["华南", "200"]])],
  }).doc;
  const res = invokeRegisteredTool(store, {
    tool: "sheet_apply_ops", botId: BOT,
    args: {
      docId: doc.id, baseVersionId: store.vault!.getHead(doc.id)!.versionId,
      ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "B2:C3", values: [["110", "x"], ["210", "y"]] }],
    },
  });
  expect(res.ok, JSON.stringify(res)).toBe(true);
  const review = (res.data as { reviewDiff: { id: string; hunks: Array<{ id: string; anchor: { range: string } }> } }).reviewDiff;
  const hunk = (a1: string) => review.hunks.find((h) => h.anchor.range === a1)!.id;
  const base = `http://127.0.0.1:${srv.port}`;
  const post = async (p: string, body: unknown) => {
    const r = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const rawAt = (r: number, c: number) => store.getSnapshot().docs.find((d) => d.id === doc.id)!.sheets![0]!.rows[r]?.[c]?.raw ?? "";
  return { srv, store, doc, review, hunk, post, rawAt };
}

describe("POST /api/reviews/:reviewId/hunks-batch", () => {
  it("reverts a whole column in one call and leaves the other column applied", async () => {
    const { store, doc, review, hunk, post, rawAt } = await boot();
    const versions = store.vault!.listVersions(doc.id).length;
    const out = await post(`/api/reviews/${review.id}/hunks-batch`, { hunkIds: [hunk("C2"), hunk("C3")], decision: "reject" });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ ok: true });
    expect((out.body.review as { status: string }).status).toBe("partial");
    expect([rawAt(1, 2), rawAt(2, 2)]).toEqual(["", ""]);
    expect([rawAt(1, 1), rawAt(2, 1)]).toEqual(["110", "210"]);
    expect(store.vault!.listVersions(doc.id).length).toBe(versions + 1);
  });

  it("validates the request: bad decision / empty hunk list → 400; unknown review → 404", async () => {
    const { review, hunk, post } = await boot();
    expect((await post(`/api/reviews/${review.id}/hunks-batch`, { hunkIds: [hunk("B2")], decision: "maybe" })).status).toBe(400);
    expect((await post(`/api/reviews/${review.id}/hunks-batch`, { hunkIds: [], decision: "accept" })).status).toBe(400);
    expect((await post(`/api/reviews/${review.id}/hunks-batch`, { hunkIds: "B2", decision: "accept" })).status).toBe(400);
    expect((await post(`/api/reviews/rev_nope/hunks-batch`, { hunkIds: ["x"], decision: "accept" })).status).toBe(404);
  });

  it("a caller without write access gets an ActionCard (not a 403) and nothing changes; body actorUserId is ignored", async () => {
    const { store, doc, review, hunk, post, rawAt } = await boot();
    store.mutate("p2p_doc_sync", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.ownerId = FRIEND;
      d.ownerName = "Friend";
      d.ownerNodeId = FRIEND_NODE;
      d.visibility = "shared";
      d.grants = [{ id: "g_me", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "read" }];
    });
    const out = await post(`/api/reviews/${review.id}/hunks-batch`, { hunkIds: [hunk("C2")], decision: "reject", actorUserId: FRIEND });
    expect(out.status).not.toBe(403);
    expect(out.body).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(out.body.actionCard).toBeTruthy();
    expect(out.body.needsYou).toBeTruthy();
    expect(rawAt(1, 2)).toBe("x");
  });
});
