import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { createDefaultMediaProject, parseMediaContent, serializeMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";

/**
 * Track 8 · Astra REJECT round 2 · #1: the generic doc entry points (GET doc, doc list, full + slim bootstrap,
 * PATCH) apply the media resource ACL from the request identity: transcripts / storyboard / timeline and the AI
 * review texts never reach an unpaired device or a bot without read access; writes are authorized and stamped by
 * the server (forged body identities are ignored).
 */
const LAN_HEADER = "x-test-lan-ip";
let dataDir: string;
let outside: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-acl-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-acl-out-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.server.prependListener("request", (req: IncomingMessage) => {
    const ip = req.headers[LAN_HEADER];
    delete (req.socket as unknown as Record<string, unknown>).remoteAddress;
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
});

afterEach(async () => {
  await srv.close();
  for (const d of [dataDir, outside]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function call(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${srv.baseUrl}${p}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* bytes */
  }
  return { status: res.status, json };
}

function seedBot(id: string, policy: { read?: boolean; write?: boolean } = {}) {
  srv.store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id,
      name: `Bot ${id}`,
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${id}`,
      busy: false,
      skillIds: [],
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: policy.read ?? true, allowDocAndSheetWrite: policy.write ?? true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
}

function seedMediaDoc(opts: { owner?: "me" | "friend"; id?: string; scenes?: Array<Record<string, unknown>> } = {}): DocItem {
  const p = createDefaultMediaProject("短片");
  if (opts.scenes) p.scenes = opts.scenes as typeof p.scenes;
  return srv.store.mutate("seed_media", (snap) => {
    const d = { id: opts.id ?? "doc_media_r", title: "短片", kind: "media", content: serializeMediaProject(p), ownerId: opts.owner === "friend" ? "u_friend" : snap.me.id, ownerName: "x", visibility: "private", grants: [], createdAt: Date.now(), updatedAt: Date.now() } as unknown as DocItem;
    snap.docs.push(d);
    return structuredClone(d);
  });
}

const contentOf = (docId: string) => srv.store.getSnapshot().docs.find((d) => d.id === docId)!.content;
const bot = (id: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(id) });
const _png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005000201e5273fdb0000000049454e44ae426082", "hex");

const SECRET = "机密台词甲乙丙";
function seedSecretDoc(opts: { owner?: "me" | "friend"; grant?: "read" | "write" } = {}): DocItem {
  const doc = seedMediaDoc({ owner: opts.owner });
  srv.store.mutate("seed_secret", (snap) => {
    const d = snap.docs.find((x) => x.id === doc.id)!;
    const p = parseMediaContent(d.content).project;
    p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true });
    p.timeline.transcripts.push({ assetId: "ast_v", lang: "zh", engine: "t", precision: "word", words: [{ id: "w_1", text: SECRET, startMs: 0, endMs: 400 }] });
    d.content = serializeMediaProject(p);
    if (opts.grant) d.grants = [{ id: "gr_me", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: opts.grant }] as DocItem["grants"];
    // an AI review whose texts quote the transcript
    snap.reviewDiffs.unshift({
      id: "rev_secret", threadId: "th_x", docId: d.id, targetTitle: d.title, kind: "doc", botId: "bot_x", botName: "x", summary: "s",
      additions: 1, deletions: 0, beforeText: d.content, afterText: `${d.content}\n${SECRET}`, status: "pending", createdAt: Date.now(),
      hunks: [{ id: "rev_secret:0", index: 0, anchor: { kind: "media", startMs: 0, endMs: 400 }, op: "insert", before: "", after: SECRET, oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" }],
    } as never);
  });
  return srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!;
}
const LAN = { [LAN_HEADER]: "192.168.1.40" };
const leaks = (json: unknown) => JSON.stringify(json).includes(SECRET);
const READ_ROUTES = (id: string) => [`/api/docs/${id}`, "/api/docs", "/api/bootstrap", "/api/snapshot", "/api/bootstrap?slim=1"];

describe("generic doc routes · media read ACL", () => {
  it("the local owner still gets everything (no regression)", async () => {
    const doc = seedSecretDoc();
    for (const p of READ_ROUTES(doc.id)) {
      const r = await call("GET", p);
      expect(r.status, p).toBe(200);
      if (!p.includes("slim")) expect(leaks(r.json), p).toBe(true);
    }
  });

  it("an unpaired LAN device gets no media body and no media review text on any read route", async () => {
    const doc = seedSecretDoc();
    const one = await call("GET", `/api/docs/${doc.id}`, undefined, LAN);
    expect(one.status).toBe(401);
    expect(one.json.code).toBe("PAIRING_REQUIRED");
    for (const p of READ_ROUTES(doc.id)) {
      const r = await call("GET", p, undefined, LAN);
      expect(leaks(r.json), p).toBe(false);
    }
  });

  it("a signed bot session without read permission: approval card for the doc, redacted lists and snapshots", async () => {
    const doc = seedSecretDoc();
    seedBot("bot_blind", { read: false, write: false });
    const one = await call("GET", `/api/docs/${doc.id}`, undefined, bot("bot_blind"));
    expect(one.status).toBe(200);
    expect(one.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    for (const p of READ_ROUTES(doc.id)) {
      const r = await call("GET", p, undefined, bot("bot_blind"));
      expect(leaks(r.json), p).toBe(false);
    }
    // a bot that may read still sees it
    seedBot("bot_reader", { read: true, write: false });
    expect(leaks((await call("GET", `/api/docs/${doc.id}`, undefined, bot("bot_reader"))).json)).toBe(true);
  });
});

describe("generic doc routes · media write ACL", () => {
  const edited = (doc: DocItem) => {
    const p = parseMediaContent(doc.content).project;
    p.timeline.cuts.push({ id: "cut_x", assetId: "ast_v", startMs: 0, endMs: 100, reason: "manual" });
    return serializeMediaProject(p);
  };

  it("unpaired LAN PATCH → 401, nothing written", async () => {
    const doc = seedSecretDoc();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: edited(doc), actorUserId: srv.store.getSnapshot().me.id }, LAN);
    expect(r.status).toBe(401);
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("a bot without doc-write gets an approval card; a forged actorUserId changes nothing", async () => {
    const doc = seedSecretDoc();
    seedBot("bot_ro", { read: true, write: false });
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: edited(doc), actorUserId: "u_owner_forged", botId: "bot_other" }, bot("bot_ro"));
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("a read-only member (friend's project shared read-only) cannot overwrite the timeline", async () => {
    const doc = seedSecretDoc({ owner: "friend", grant: "read" });
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: edited(doc) });
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("the owner's PATCH works and the version is attributed by the server, not the body", async () => {
    const doc = seedSecretDoc();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: edited(doc), actorUserId: "u_forged", botId: "bot_forged" });
    expect(r.status).toBe(200);
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true });
    expect(parseMediaContent(contentOf(doc.id)).project.timeline.cuts.map((c) => c.id)).toEqual(["cut_x"]);
    await new Promise((res) => setTimeout(res, 30));
    const head = srv.store.vault!.listVersions(doc.id)[0]!;
    expect(JSON.stringify(head)).not.toContain("u_forged");
    expect(JSON.stringify(head)).not.toContain("bot_forged");
  });
});
