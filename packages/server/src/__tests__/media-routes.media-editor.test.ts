import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { createDefaultMediaProject, parseMediaContent, serializeMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { resolveFfmpegBinary, resolveFfprobeBinary, setMediaRuntimeSeamsForTests } from "../runtime/media-director.ts";

// lets one test take ffprobe away (the editor-measured duration fallback) without touching the machine
const probeSwitch = vi.hoisted(() => ({ hide: false }));
vi.mock("../runtime/media-director.ts", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../runtime/media-director.ts")>();
  return { ...mod, resolveFfprobeBinary: () => (probeSwitch.hide ? null : mod.resolveFfprobeBinary()) };
});

/**
 * Track 8 · media routes: the caller comes only from the request context (loopback / paired / signed bot session),
 * every doc route enforces the doc ACL (denials become ActionCards, never a silent 403), every asset read goes through
 * the attachment ACL + canonical attachment resolution (no traversal, no symlink escape), and the legacy
 * /api/media/* render routes got the same gates.
 */
const LAN_HEADER = "x-test-lan-ip";
const FFMPEG = resolveFfmpegBinary();
const hasFfmpeg = Boolean(FFMPEG && resolveFfprobeBinary());
let dataDir: string;
let outside: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-routes-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-outside-"));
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
  for (const d of [dataDir, outside]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const lan = { [LAN_HEADER]: "192.168.1.20" };

async function call(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${srv.baseUrl}${p}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* bytes */
  }
  return { status: res.status, json, text, headers: res.headers };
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
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: policy.read ?? true,
        allowDocAndSheetWrite: policy.write ?? true,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
}

function seedMediaDoc(opts: { owner?: "me" | "friend"; id?: string } = {}): DocItem {
  const p = createDefaultMediaProject("访谈");
  return srv.store.mutate("seed_media", (snap) => {
    const d = {
      id: opts.id ?? "doc_media_1",
      title: "访谈",
      kind: "media",
      content: serializeMediaProject(p),
      ownerId: opts.owner === "friend" ? "u_friend" : snap.me.id,
      ownerName: opts.owner === "friend" ? "Friend" : "Me",
      visibility: "private",
      grants: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as DocItem;
    snap.docs.push(d);
    return structuredClone(d);
  });
}

function attach(name: string, bytes: Buffer | string = "x"): string {
  const dir = path.join(dataDir, "attachments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), bytes);
  return name;
}

const projectOf = (docId: string) => parseMediaContent(srv.store.getSnapshot().docs.find((d) => d.id === docId)!.content).project;

describe("media routes · identity and ACL", () => {
  it("unpaired LAN callers get PAIRING_REQUIRED on every media route, legacy ones included", async () => {
    const doc = seedMediaDoc();
    const routes: Array<[string, string, unknown?]> = [
      ["POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_a/x.mp4" }],
      ["GET", `/api/docs/${doc.id}/media/assets/ast_x/peaks`],
      ["POST", `/api/docs/${doc.id}/media/transcribe`, { assetId: "ast_x" }],
      ["POST", `/api/docs/${doc.id}/media/render`, { format: "mp4" }],
      ["POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: null, macros: [] }],
      ["POST", `/api/docs/${doc.id}/media/tts`, { text: "你好" }],
      ["POST", "/api/media/render-video", { scenes: [{ durationSec: 1 }] }],
      ["POST", "/api/media/generate-frame", { prompt: "x" }],
    ];
    for (const [m, p, b] of routes) {
      const r = await call(m, p, b, lan);
      expect(r.status, `${m} ${p}`).toBe(401);
      expect(r.json.code).toBe("PAIRING_REQUIRED");
    }
  });

  it("a forged body actorUserId / senderUserId never grants access: a friend's private project needs approval", async () => {
    const doc = seedMediaDoc({ owner: "friend" });
    attach("att_a1-clip.mp4");
    const r = await call("POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_a1/clip.mp4", actorUserId: "u_friend", senderUserId: "u_friend" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(r.json.actionCard).toBeTruthy();
    expect(projectOf(doc.id).timeline.assets).toEqual([]);
  });

  it("a signed bot session whose policy forbids reading gets an approval card, never peaks", async () => {
    seedBot("bot_noread", { read: false });
    const doc = seedMediaDoc();
    srv.store.mutate("seed_asset", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      const p = parseMediaContent(d.content).project;
      p.timeline.assets.push({ id: "ast_a", kind: "audio", src: "/api/attachments/att_a2/a.wav", name: "a.wav", durationMs: 1000, hasAudio: true, hasVideo: false });
      d.content = serializeMediaProject(p);
    });
    attach("att_a2-a.wav");
    const r = await call("GET", `/api/docs/${doc.id}/media/assets/ast_a/peaks`, undefined, { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_noread") });
    expect(r.json.ok).toBe(false);
    expect(r.json.values).toBeUndefined();
    expect(r.json.actionCard ?? r.json.needsYou).toBeTruthy();
  });

  it("asset sources: traversal, non-attachment URLs and symlinks out of attachments/ are refused", async () => {
    const doc = seedMediaDoc();
    for (const src of ["/api/attachments/../../etc/passwd", "file:///etc/passwd", "https://evil.example/x.mp4", "/api/attachments/att_x/..%2F..%2Fsecret"]) {
      const r = await call("POST", `/api/docs/${doc.id}/media/assets`, { src });
      expect(r.status, src).toBe(400);
      expect(r.json.code).toBe("BAD_SRC");
    }
    const secret = path.join(outside, "secret.mp4");
    fs.writeFileSync(secret, "secret");
    fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
    fs.symlinkSync(secret, path.join(dataDir, "attachments", "att_ln-x.mp4"));
    const r = await call("POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_ln/x.mp4" });
    expect(r.status).toBe(404);
    expect(r.json.code).toBe("ASSET_NOT_FOUND");
    expect(projectOf(doc.id).timeline.assets).toEqual([]);
  });

  it("import checks extension AND container magic: a playlist / concat list renamed to .mp4 is refused before ffprobe", async () => {
    const doc = seedMediaDoc();
    attach("att_hls-x.mp4", "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://evil.example/x.ts\n#EXT-X-ENDLIST\n");
    attach("att_cc-x.mov", "ffconcat version 1.0\nfile '/etc/hosts'\n");
    attach("att_ex-x.m3u8", "#EXTM3U\n");
    for (const src of ["/api/attachments/att_hls/x.mp4", "/api/attachments/att_cc/x.mov", "/api/attachments/att_ex/x.m3u8"]) {
      const r = await call("POST", `/api/docs/${doc.id}/media/assets`, { src, durationMs: 1000 });
      expect(r.status, src).toBe(400);
      expect(r.json.code, src).toBe("UNSUPPORTED_MEDIA");
    }
    expect(projectOf(doc.id).timeline.assets).toEqual([]);
    // without ffprobe the editor-measured duration is trusted for real media only — never for a disguised file
    probeSwitch.hide = true;
    try {
      const r = await call("POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_hls/x.mp4", durationMs: 1000, hasAudio: true });
      expect(r.status).toBe(400);
      expect(r.json.code).toBe("UNSUPPORTED_MEDIA");
      expect(projectOf(doc.id).timeline.assets).toEqual([]);
      // regression: a genuine container still imports through the same fallback
      attach("att_ok-x.mp4", Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]));
      const ok = await call("POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_ok/x.mp4", durationMs: 1000, hasAudio: true });
      expect(ok.json.ok).toBe(true);
    } finally {
      probeSwitch.hide = false;
    }
  });

  it("legacy render-video: a bot may only use attachments it can read (provenance ACL), never by basename guess", async () => {
    seedBot("bot_r", { read: true });
    attach("att_priv-frame.png", Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
    const headers = { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_r") };
    // bound to a doc that names the attachment, but others can edit that doc: naming is not a read grant
    const doc = seedMediaDoc({ id: "doc_shared_sb" });
    srv.store.mutate("share_doc", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      const p = parseMediaContent(d.content).project;
      p.scenes = [{ id: "s1", durationSec: 1, assetUrl: "/api/attachments/att_priv/frame.png" }];
      d.content = serializeMediaProject(p);
      d.visibility = "shared";
      d.grants = [{ targetKind: "friend", targetId: "fr_remote", access: "write" }] as never;
    });
    const r = await call("POST", "/api/media/render-video", { docId: doc.id, scenes: [{ id: "s1", durationSec: 1, imageUrl: "/api/attachments/att_priv/frame.png" }] }, headers);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("ATTACHMENT_FORBIDDEN");
    const unbound = await call("POST", "/api/media/render-video", { scenes: [{ durationSec: 1, imageUrl: "/api/attachments/att_priv/frame.png" }] }, headers);
    expect(unbound.json.code).toBe("DOC_REQUIRED");
  });
});

describe.skipIf(!hasFfmpeg)("media routes · real ffmpeg flow (import → peaks → AI silence cut review → render → download)", () => {
  it("works end to end for the local owner", async () => {
    const doc = seedMediaDoc();
    seedBot("bot_cut");
    fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
    const clip = path.join(dataDir, "attachments", "att_src-talk.mp4");
    // 1 s tone, 1 s silence, 1 s tone
    execFileSync(FFMPEG!, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=24:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-filter_complex", "[2:a]atrim=0:1[s];[1:a][s][3:a]concat=n=3:v=0:a=1[a]",
      "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip,
    ]);
    const added = await call("POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_src/talk.mp4" });
    expect(added.json, JSON.stringify(added.json)).toMatchObject({ ok: true });
    const assetId = added.json.assetId as string;
    let p = projectOf(doc.id);
    const asset = p.timeline.assets.find((a) => a.id === assetId)!;
    expect(asset).toMatchObject({ kind: "video", hasAudio: true, hasVideo: true });
    expect(Math.abs(asset.durationMs - 3000)).toBeLessThan(150);
    expect(p.timeline.clips.find((c) => c.assetId === assetId)).toMatchObject({ trackId: "trk_v1", startMs: 0, inMs: 0 });

    const peaks = await call("GET", `/api/docs/${doc.id}/media/assets/${assetId}/peaks?pps=50`);
    expect(peaks.json.ok).toBe(true);
    expect((peaks.json.values as number[]).length).toBeGreaterThan(100);

    const head = srv.store.vault?.getHead(doc.id)?.versionId ?? null;
    const stale = await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: "v_old", botId: "bot_cut", macros: [{ macro: "auto_cut_silences", assetId }] });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("DIFF_STALE");
    const cut = await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: head, botId: "bot_cut", summary: "一键去气口", macros: [{ macro: "auto_cut_silences", assetId, minMs: 400 }] });
    expect(cut.json, JSON.stringify(cut.json)).toMatchObject({ ok: true });
    const review = srv.store.getSnapshot().reviewDiffs.find((r) => r.docId === doc.id)!;
    expect(review).toMatchObject({ status: "pending", botId: "bot_cut" });
    expect(review.hunks!.length).toBeGreaterThan(0);
    // undecided proposal: the formal project and therefore the export are unchanged
    expect(projectOf(doc.id).timeline.cuts).toHaveLength(0);
    const untouched = await call("POST", `/api/docs/${doc.id}/media/render`, { format: "mp4" });
    expect(untouched.json, JSON.stringify(untouched.json)).toMatchObject({ ok: true });
    expect(Math.abs((untouched.json.durationMs as number) - 3000)).toBeLessThan(150);

    expect((await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" })).status).toBe(200);
    p = projectOf(doc.id);
    expect(p.timeline.cuts).toHaveLength(1);
    expect(p.timeline.cuts[0]!.reason).toBe("silence");

    const rendered = await call("POST", `/api/docs/${doc.id}/media/render`, { format: "mp4" });
    expect(rendered.json, JSON.stringify(rendered.json)).toMatchObject({ ok: true });
    expect(rendered.json.durationMs as number).toBeLessThan(2900);
    const dl = await fetch(`${srv.baseUrl}${rendered.json.url as string}`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toMatch(/video\/mp4/);
  }, 60_000);

  it("transcribe stores a word transcript; TTS proposes an aligned tts clip that lands on accept (engines injected)", async () => {
    const doc = seedMediaDoc();
    fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
    const clip = path.join(dataDir, "attachments", "att_t-voice.m4a");
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=2", "-c:a", "aac", clip]);
    const added = await call("POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_t/voice.m4a" });
    const assetId = added.json.assetId as string;
    expect(projectOf(doc.id).timeline.clips.find((c) => c.assetId === assetId)?.trackId).toBe("trk_a1");
    const tone = path.join(outside, "tts.m4a");
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=500:duration=1", "-c:a", "aac", tone]);
    setMediaRuntimeSeamsForTests({
      transcribe: async (wav) => {
        expect(fs.existsSync(wav)).toBe(true);
        return { engine: "fake-whisper", precision: "word", words: [{ id: "w_a", text: "你好", startMs: 100, endMs: 600 }] };
      },
      synthesize: async (text) => {
        expect(text).toBe("欢迎来到 3pace");
        return { audioBuffer: fs.readFileSync(tone), mimeType: "audio/mp4", ext: ".m4a" };
      },
    });
    const tr = await call("POST", `/api/docs/${doc.id}/media/transcribe`, { assetId, language: "zh" });
    expect(tr.json, JSON.stringify(tr.json)).toMatchObject({ ok: true, engine: "fake-whisper", precision: "word" });
    expect(projectOf(doc.id).timeline.transcripts[0]!.words.map((w) => w.text)).toEqual(["你好"]);

    const tts = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "欢迎来到 3pace", startMs: 2500 });
    expect(tts.json, JSON.stringify(tts.json)).toMatchObject({ ok: true });
    // a dub is a pending proposal: nothing on the formal timeline until accepted
    expect(projectOf(doc.id).timeline.assets.some((a) => a.kind === "tts")).toBe(false);
    const reviewId = (tts.json.reviewDiff as { id: string }).id;
    expect((await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "accept" })).status).toBe(200);
    const p = projectOf(doc.id);
    const ttsAsset = p.timeline.assets.find((a) => a.kind === "tts")!;
    expect(ttsAsset.src).toMatch(/^\/api\/attachments\/att_[0-9a-f]+\//);
    const ttsClip = p.timeline.clips.find((c) => c.assetId === ttsAsset.id)!;
    expect(ttsClip.startMs).toBe(2500);
    expect(p.timeline.tracks.find((t) => t.id === ttsClip.trackId)!.kind).toBe("audio");
    // the TTS attachment is recorded as belonging to this doc (bots reading it later go through provenance)
    const sources = JSON.parse(fs.readFileSync(path.join(dataDir, "attachment-sources.json"), "utf8")) as Record<string, { docId: string }>;
    expect(Object.values(sources).some((s) => s.docId === doc.id)).toBe(true);
  }, 60_000);
});
