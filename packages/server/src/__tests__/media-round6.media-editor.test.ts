import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { createDefaultMediaProject, mergeStoryboardIntoMediaContent, parseMediaContent, serializeMediaProject, syncDirectorRenders, validateMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { setMediaRuntimeSeamsForTests } from "../runtime/media-director.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 8 · 6.2 Astra final review (round 6):
 *  #1 the PATCH contract compares scalars with Object.is: `-0` (stored as is, loaded as 0) is a rewrite → refused;
 *  #2 the 12 h project cap covers every clip END (startMs + duration), so a director render appended to a full
 *     director track (or any clip running past 12 h) is refused by the shared project validation — zero writes.
 */
const LAN_HEADER = "x-test-lan-ip";
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-r6-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.server.prependListener("request", (req: IncomingMessage) => {
    const ip = req.headers[LAN_HEADER];
    delete (req.socket as unknown as Record<string, unknown>).remoteAddress;
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
});

afterEach(async () => {
  setMediaRuntimeSeamsForTests({});
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

function seedLockedProject() {
  srv.store.mutate("seed_project", (snap) => {
    snap.projects.push({
      id: "prj_locked",
      name: "锁定项目",
      memberFriendIds: [],
      createdAt: Date.now(),
      contentPolicy: { allowMemberDocEdit: false, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowMemberExport: false, allowExternalShare: false },
    } as never);
  });
}

function seedClipDoc(opts: { owner?: "me" | "friend"; grant?: "read" | "write"; projectId?: string; content?: string } = {}): DocItem {
  const p = createDefaultMediaProject("短片");
  p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true });
  p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 10_000, gainDb: 0 });
  return srv.store.mutate("seed_media", (snap) => {
    const d = {
      id: "doc_media_c",
      title: "短片",
      kind: "media",
      content: opts.content ?? serializeMediaProject(p),
      ownerId: opts.owner === "friend" ? "u_friend" : snap.me.id,
      ownerName: "x",
      visibility: opts.projectId ? "shared" : "private",
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      grants: opts.grant ? [{ id: "gr_me", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: opts.grant }] : [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as DocItem;
    snap.docs.push(d);
    return structuredClone(d);
  });
}

const docOf = (docId: string) => srv.store.getSnapshot().docs.find((d) => d.id === docId);
const contentOf = (docId: string) => docOf(docId)!.content;
const projectOf = (docId: string) => parseMediaContent(contentOf(docId)).project;
const headOf = (docId: string) => srv.store.vault?.getHead(docId)?.versionId ?? null;
const bot = (id: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(id) });
const LAN = { [LAN_HEADER]: "192.168.1.41" };
const tick = () => new Promise((r) => setTimeout(r, 30));
type Json = Record<string, unknown>;
const H12_MS = 12 * 60 * 60 * 1000;

async function expectRefused(doc: DocItem, content: string) {
  await tick();
  const head0 = headOf(doc.id);
  const r = await call("PATCH", `/api/docs/${doc.id}`, { content });
  expect(r.status, JSON.stringify(r.json)).toBe(400);
  expect(r.json).toMatchObject({ ok: false, code: "MEDIA_CONTENT_INVALID" });
  expect(contentOf(doc.id)).toBe(doc.content);
  await tick();
  expect(headOf(doc.id)).toBe(head0);
}

describe("R6 #1 · negative zero is a rewrite (stored -0, loaded 0): refused, body and head unchanged", () => {
  const cases: Array<[string, (s: string) => string]> = [
    ["timeline.clips[0].startMs: -0", (s) => s.replace('"startMs":0', '"startMs":-0')],
    ["timeline.clips[0].inMs: -0", (s) => s.replace('"inMs":0', '"inMs":-0')],
    ["timeline.clips[0].gainDb: -0", (s) => s.replace('"gainDb":0', '"gainDb":-0')],
    ["timeline.clips[0].startMs: -0.0", (s) => s.replace('"startMs":0', '"startMs":-0.0')],
  ];
  for (const [name, edit] of cases) {
    it(name, async () => {
      const doc = seedClipDoc();
      const content = edit(doc.content);
      expect(content).not.toBe(doc.content);
      expect(Object.is((JSON.parse(content) as { timeline: { clips: Json[] } }).timeline.clips[0]![name.split(".")[2]!.split(":")[0]!], -0)).toBe(true);
      await expectRefused(doc, content);
    });
  }
  it("the canonical content (plain 0) still saves", async () => {
    const doc = seedClipDoc();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: doc.content.replace('"title": "短片"', '"title": "短片2"') });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  });
});

/** A doc whose director track is filled with one 12 h render. */
function fullDirectorDoc(): DocItem {
  const p = createDefaultMediaProject("满长工程");
  p.timeline.tracks.push({ id: "trk_director", kind: "video", name: "导演出片", muted: false, locked: false });
  p.timeline.assets.push({ id: "ast_full", kind: "render", src: "/api/attachments/att_full/full.mp4", name: "full.mp4", durationMs: H12_MS, hasAudio: false, hasVideo: true });
  p.timeline.clips.push({ id: "clp_full", trackId: "trk_director", assetId: "ast_full", startMs: 0, inMs: 0, outMs: H12_MS, gainDb: 0 });
  p.renderedVideo = { url: "/api/attachments/att_full/full.mp4", filename: "full.mp4", durationSec: H12_MS / 1000 } as never;
  return seedClipDoc({ content: serializeMediaProject(p) });
}

describe("R6 #2 · the 12 h cap applies to every clip end — a full director track cannot take another render", () => {
  it("precondition: the director track name matches the merge path's track", () => {
    const doc = fullDirectorDoc();
    const p = projectOf(doc.id);
    p.renderedVideo = { url: "/api/attachments/att_more/more.mp4", filename: "more.mp4", durationSec: 5 } as never;
    syncDirectorRenders(p);
    expect(p.timeline.clips.filter((c) => c.trackId === "trk_director")).toHaveLength(2);
  });

  it("director merge of a 5 s render onto a full 12 h track → PATCH 400, body and head unchanged", async () => {
    const doc = fullDirectorDoc();
    const merged = mergeStoryboardIntoMediaContent(doc.content, { title: "满长工程", scenes: [], renderedVideo: { url: "/api/attachments/att_more/more.mp4", filename: "more.mp4", durationSec: 5 } });
    await expectRefused(doc, merged);
  });

  it("a clip starting at 12 h - 1 s with 5 s duration (generic PATCH) → 400, zero writes", async () => {
    const doc = seedClipDoc();
    const j = JSON.parse(doc.content) as { timeline: { clips: Json[] } };
    j.timeline.clips[0] = { ...j.timeline.clips[0], startMs: H12_MS - 1000, outMs: 5000 };
    await expectRefused(doc, JSON.stringify(j));
  });

  it("a clip ending exactly at 12 h is accepted", async () => {
    const doc = seedClipDoc();
    const j = JSON.parse(doc.content) as { timeline: { clips: Json[] } };
    j.timeline.clips[0] = { ...j.timeline.clips[0], startMs: H12_MS - 5000, outMs: 5000 };
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(j) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const c = projectOf(doc.id).timeline.clips[0]!;
    expect(c.startMs + c.outMs - c.inMs).toBe(H12_MS);
  });

  it("shared validation: validateMediaProject refuses a clip ending past 12 h (proposal / ops entries use it too)", () => {
    const p = parseMediaContent(seedClipDoc().content).project;
    p.timeline.clips[0] = { ...p.timeline.clips[0]!, startMs: H12_MS - 1, outMs: 10_000 };
    expect(validateMediaProject(p)).toMatchObject({ ok: false, code: "LIMIT" });
  });
});
