import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { createDefaultMediaProject, findDuplicateJsonKey, mergeStoryboardIntoMediaContent, parseMediaContent, serializeMediaProject, syncDirectorRenders, validateMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { setMediaRuntimeSeamsForTests } from "../runtime/media-director.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 8 · 6.2 Astra final review (round 8):
 *  #1 every number literal of the submitted text must survive JSON.parse → serialize exactly (decimal value): a
 *     literal that changes precision (2^53 + 1, 0.1000000000000000000001), overflows or underflows is refused
 *     BEFORE parsing loses it — 400 MEDIA_CONTENT_INVALID, body and head unchanged;
 *  #2 extreme nesting (10 000 levels of objects / arrays) is stopped by a non-recursive pre-scan: a structured 400
 *     MEDIA_CONTENT_INVALID, never an uncaught RangeError.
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

const ext = (docId: string) => (projectOf(docId).scenes[0] as unknown as { ext: { a: unknown } }).ext.a;

describe("R8 #1 · number literals that change precision on parse are refused", () => {
  for (const lit of [
    "9007199254740993",
    "-9007199254740993",
    "0.1000000000000000000001",
    "123456789012345678901234567890",
    "1.00000000000000011",
    "1e-400",
    "-1e-400",
    "1e400",
    "-0",
    "-0.0",
    "-0e5",
    // R9: integers outside the safe range (exactly representable, still refused)
    "9007199254740992",
    "-9007199254740992",
    "9.007199254740992e15",
    "-9.007199254740992e15",
    "1e21",
    "1.7976931348623157e308",
  ]) {
    it(`${lit} → 400 MEDIA_CONTENT_INVALID, body / versions / head unchanged`, async () => {
      const doc = extDoc();
      await expectRefused(doc, once(doc.content, '"a":1', `"a":${lit}`));
    });
  }
  it("a precision-losing literal in timeline settings is refused too", async () => {
    const doc = extDoc();
    await expectRefused(doc, once(doc.content, '"sampleRate":48000', '"sampleRate":48000.0000000000001'));
  });

  for (const lit of ["0", "0.0", "1.0", "1e3", "1E+3", "0.1", "9007199254740991", "-9007199254740991", "9.007199254740991e15", "5e-324", "0.30000000000000004", "-1.5e-7", "100.000"]) {
    it(`${lit} round-trips exactly → saved (200) and reloads as ${Number(lit)}`, async () => {
      const doc = extDoc();
      const r = await call("PATCH", `/api/docs/${doc.id}`, { content: once(doc.content, '"a":1', `"a":${lit}`) });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect(Object.is(ext(doc.id), Number(lit))).toBe(true);
    });
  }
});

describe("R8 #2 · extreme nesting → structured 400, never a stack overflow", () => {
  const deep = (open: string, close: string, n: number) => `${open.repeat(n)}${close.repeat(n)}`;
  for (const [label, value] of [
    ["10 000 nested objects", `${'{"k":'.repeat(10_000)}1${"}".repeat(10_000)}`],
    ["10 000 nested arrays", deep("[", "]", 10_000)],
    ["100 000 nested arrays", deep("[", "]", 100_000)],
    ["40 nested arrays (past the loader depth)", deep("[", "]", 40)],
  ] as const) {
    it(`${label} in a scene extension → 400 MEDIA_CONTENT_INVALID, body / versions / head unchanged`, async () => {
      const doc = extDoc();
      await expectRefused(doc, once(doc.content, '"a":1', `"a":${value}`));
    });
  }
  it("a whole document that is just 10 000 nested arrays → 400 MEDIA_CONTENT_INVALID", async () => {
    const doc = extDoc();
    await expectRefused(doc, deep("[", "]", 10_000));
  });
  it("control: moderate nesting inside the loader depth still saves", async () => {
    const doc = extDoc();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: once(doc.content, '"a":1', `"a":${deep("[", "]", 5)}`) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  });
});

describe("R9 #2 · the route scans the raw text BEFORE any JSON.parse of it", () => {
  const deep = (open: string, close: string, n: number) => `${open.repeat(n)}${close.repeat(n)}`;
  for (const [label, content] of [
    ["10 000 nested arrays (whole document)", deep("[", "]", 10_000)],
    ["10 000 nested objects (whole document)", `${'{"k":'.repeat(10_000)}1${"}".repeat(10_000)}`],
  ] as const) {
    it(`${label}: 400 MEDIA_CONTENT_INVALID and the raw content never reaches JSON.parse`, async () => {
      const doc = extDoc();
      const seen: unknown[] = [];
      const real = JSON.parse;
      const spy = vi.spyOn(JSON, "parse").mockImplementation(((text: string, reviver?: never) => {
        seen.push(text);
        return real(text, reviver);
      }) as typeof JSON.parse);
      try {
        await expectRefused(doc, content);
      } finally {
        spy.mockRestore();
      }
      expect(seen.some((t) => t === content)).toBe(false);
      expect(seen.length).toBeGreaterThan(0); // the request body itself was parsed: the spy was live
    });
  }
});
