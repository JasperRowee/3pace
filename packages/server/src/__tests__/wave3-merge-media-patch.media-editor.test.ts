import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultMediaProject, serializeMediaProject, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

/**
 * Wave 3 merge · 6.2 Astra REJECT: the generic PATCH strips other tracks' transport fields (`docRev` — design,
 * `boardTombstones` / `boardBase` — board) for every doc. On a media project that stripping must never happen BEFORE
 * the media field whitelist sees the request: each of them is a forbidden field there, and the whole PATCH (the title
 * sent with it included) is refused — 400 MEDIA_PATCH_FIELD_FORBIDDEN, nothing written.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-w3-media-patch-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});

afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function patch(id: string, body: unknown) {
  const res = await fetch(`${srv.baseUrl}/api/docs/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function seedMedia(): DocItem {
  return srv.store.mutate("seed_media", (snap) => {
    const d = {
      id: "doc_media_w3",
      title: "短片",
      kind: "media",
      content: serializeMediaProject(createDefaultMediaProject("短片")),
      ownerId: snap.me.id,
      ownerName: snap.me.name,
      visibility: "private",
      grants: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as DocItem;
    snap.docs.push(d);
    return structuredClone(d);
  });
}

const docOf = (id: string) => srv.store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (id: string) => srv.store.vault?.getHead(id)?.versionId ?? null;

describe("Wave 3 merge · media PATCH whitelist sees the raw body (before other tracks' field stripping)", () => {
  const CROSS_TRACK_FIELDS: Array<[string, unknown]> = [
    ["docRev", 7],
    ["boardTombstones", { el_1: 3 }],
    ["boardBase", { el_1: 2 }],
  ];
  for (const [field, value] of CROSS_TRACK_FIELDS) {
    it(`${field} + title → 400 MEDIA_PATCH_FIELD_FORBIDDEN; title, content and head unchanged`, async () => {
      const doc = seedMedia();
      const before = { title: docOf(doc.id).title, content: docOf(doc.id).content, head: headOf(doc.id) };
      const out = await patch(doc.id, { title: "被偷改的标题", [field]: value });
      expect(out.status, JSON.stringify(out.json)).toBe(400);
      expect(out.json.code).toBe("MEDIA_PATCH_FIELD_FORBIDDEN");
      expect(out.json.fields).toEqual([field]);
      expect({ title: docOf(doc.id).title, content: docOf(doc.id).content, head: headOf(doc.id) }).toEqual(before);
    });
  }

  it("control: a plain title PATCH on the media project still saves", async () => {
    const doc = seedMedia();
    const out = await patch(doc.id, { title: "新标题" });
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    expect(docOf(doc.id).title).toBe("新标题");
  });
});
