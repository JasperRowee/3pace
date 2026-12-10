import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { createDefaultMediaProject, findDuplicateJsonKey, mergeStoryboardIntoMediaContent, parseMediaContent, serializeMediaProject, syncDirectorRenders, validateMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { setMediaRuntimeSeamsForTests } from "../runtime/media-director.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 8 · 6.2 Astra final review (round 7) #1: the generic PATCH only saves content that round-trips losslessly.
 * `JSON.parse` silently keeps the LAST of duplicate keys and turns an overflowing literal (`1e400`) into Infinity,
 * which serializes back as `null` — both are refused (400 MEDIA_CONTENT_INVALID) before anything is written.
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

/** canonical content of a doc whose first scene carries an extension object `ext: { a: 1, deep: { b: 2 } }` */
function extDoc(): DocItem {
  const p = createDefaultMediaProject("扩展工程");
  p.scenes = [{ id: "scene-1", title: "开场", durationSec: 3, ext: { a: 1, deep: { b: 2 } } } as never];
  return seedClipDoc({ content: serializeMediaProject(p) });
}
const once = (s: string, find: string, repl: string) => {
  expect(s.split(find).length - 1, `exactly one ${find}`).toBe(1);
  return s.replace(find, repl);
};

describe("R7 #1 · duplicate keys are refused before JSON.parse hides them", () => {
  for (const [label, edit] of [
    ["scene extension object", (c: string) => once(c, '"a":1', '"a":1,"a":2')],
    ["nested extension object", (c: string) => once(c, '"b":2', '"b":2,"b":3')],
    ["top-level key", (c: string) => once(c, '"title": "扩展工程"', '"title": "扩展工程","title": "改名"')],
    ["timeline entity", (c: string) => once(c, '"id":"trk_a1"', '"id":"trk_a1","id":"trk_x"')],
    ["key spelled with an escape", (c: string) => once(c, '"a":1', '"a":1,"\\u0061":2')],
  ] as const) {
    it(`${label} → 400 MEDIA_CONTENT_INVALID, body / versions / head unchanged`, async () => {
      const doc = extDoc();
      const content = edit(doc.content);
      await expectRefused(doc, content);
    });
  }
  it("same key in DIFFERENT objects and a key-like string value are fine", async () => {
    const doc = extDoc();
    const content = once(doc.content, '"a":1', '"a":1,"note":"\\"a\\":1,\\"a\\":2"');
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  });
});

describe("R7 #1 · non-finite numbers (overflowing literals) are refused", () => {
  // R9: also the largest finite double — exact, but far outside the safe-integer range
  for (const lit of ["1e400", "-1e400", "1.7976931348623159e308", "1.7976931348623157e308"]) {
    it(`extension value ${lit} → 400, body / versions / head unchanged`, async () => {
      const doc = extDoc();
      await expectRefused(doc, once(doc.content, '"a":1', `"a":${lit}`));
    });
  }
  it("nested: a deep extension value 1e400 → 400", async () => {
    const doc = extDoc();
    await expectRefused(doc, once(doc.content, '"b":2', '"b":1e400'));
  });
  it("control: the largest safe integer saves and reloads identically", async () => {
    const doc = extDoc();
    const content = once(doc.content, '"a":1', '"a":9007199254740991');
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((projectOf(doc.id).scenes[0] as unknown as { ext: { a: number } }).ext.a).toBe(9007199254740991);
  });
});

describe("R7 #1 · findDuplicateJsonKey lexes strings exactly", () => {
  it.each([
    ['{"a":1,"a":2}', '"a"'],
    ['{"a":"x\\"","a":1}', '"a"'],
    ['{"a":"\\\\","b":{"a":1},"a":0}', '"a"'],
    ['{"k":[{"x":1},{"x":2}],"k":0}', '"k"'],
    ['{"a\\"b":1,"a\\u0022b":2}', '"a\\"b"'],
  ])("%s → %s", (text, dup) => {
    JSON.parse(text);
    expect(findDuplicateJsonKey(text)).toBe(dup);
  });
  it.each(['{"a":1,"b":{"a":1}}', '[{"a":1},{"a":1}]', '{"a":"\\"a\\":1,\\"a\\":2"}', '{"a":[1,{"b":1},"a"],"b":"a"}', '{}', '[]', '"a"'])("%s → no duplicate", (text) => {
    JSON.parse(text);
    expect(findDuplicateJsonKey(text)).toBeNull();
  });
});
