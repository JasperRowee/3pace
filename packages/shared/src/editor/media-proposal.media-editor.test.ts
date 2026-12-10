import { describe, expect, it } from "vitest";
import { applyMediaOps } from "./media-ops.ts";
import { buildMediaProposal, computeEdl, createDefaultMediaProject, decideMediaProposal, validateMediaProject, type MediaProjectV2 } from "./index.ts";

/**
 * Track 8 · Astra REJECT round 2 · #6: an AI media edit is a PROPOSAL next to the untouched formal project. One hunk
 * per timeline entity, anchored by time on its track; accepting applies exactly that entity onto the CURRENT formal
 * project (stale if the user changed it since), rejecting / not deciding never changes the formal project.
 */
function base(): MediaProjectV2 {
  const p = createDefaultMediaProject("访谈");
  p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true });
  p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 10_000, gainDb: 0 });
  return p;
}
function proposed(p: MediaProjectV2) {
  const r = applyMediaOps(p, [
    { op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 450, endMs: 800 }], reason: "silence", cutIds: ["cut_a"] },
    { op: "add_track", track: { id: "trk_en", kind: "subtitle", name: "English", lang: "en" } },
    { op: "set_subtitle_cues", trackId: "trk_en", mode: "replace", cues: [{ id: "cue_en1", startMs: 0, endMs: 2400, text: "Hello." }] },
  ]);
  if (!r.ok) throw new Error(r.reason);
  return r.project;
}
const hunkFor = (hunks: ReturnType<typeof buildMediaProposal>["hunks"], entity: string) => hunks.find((h) => h.before.includes(`"${entity}"`) || h.after.includes(`"${entity}"`))!;

describe("buildMediaProposal", () => {
  it("one hunk per changed entity, anchored on the timeline (media anchor with track + ms range)", () => {
    const b = base();
    const { hunks, refs } = buildMediaProposal(b, proposed(b), "rev_1");
    expect(hunks).toHaveLength(3);
    expect(new Set(hunks.map((h) => h.id)).size).toBe(3);
    for (const h of hunks) {
      expect(h.status).toBe("pending");
      expect(h.anchor.kind).toBe("media");
      expect(refs[h.id]).toBeTruthy();
    }
    const cut = hunkFor(hunks, "cut_a");
    expect(cut.anchor).toEqual({ kind: "media", trackId: "trk_v1", startMs: 450, endMs: 800 });
    expect(cut.op).toBe("insert");
    const cue = hunkFor(hunks, "cue_en1");
    expect(cue.anchor).toEqual({ kind: "media", trackId: "trk_en", startMs: 0, endMs: 2400 });
  });

  it("no change → no hunks", () => {
    const b = base();
    expect(buildMediaProposal(b, structuredClone(b), "rev_x").hunks).toEqual([]);
  });
});

describe("decideMediaProposal", () => {
  it("undecided / rejected hunks never change the formal project (EDL for playback and export unchanged)", () => {
    const b = base();
    const prop = buildMediaProposal(b, proposed(b), "rev_1");
    const edl0 = computeEdl(b);
    const rejected = decideMediaProposal(b, prop, prop.hunks.map((h) => h.id), "reject");
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    expect(rejected.project).toEqual(b);
    expect(computeEdl(rejected.project)).toEqual(edl0);
  });

  it("accepting one hunk applies exactly that entity onto the current project", () => {
    const b = base();
    const prop = buildMediaProposal(b, proposed(b), "rev_1");
    const out = decideMediaProposal(b, prop, [hunkFor(prop.hunks, "cut_a").id], "accept");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.project.timeline.cuts.map((c) => c.id)).toEqual(["cut_a"]);
    expect(out.project.timeline.tracks.some((t) => t.id === "trk_en")).toBe(false);
    expect(computeEdl(out.project).durationMs).toBe(10_000 - 350);
    expect(validateMediaProject(out.project).ok).toBe(true);
  });

  it("accepting keeps the user's unrelated edits made after the proposal", () => {
    const b = base();
    const prop = buildMediaProposal(b, proposed(b), "rev_1");
    const user = structuredClone(b);
    user.timeline.clips[0]!.gainDb = -6; // user edit after the AI proposal
    const out = decideMediaProposal(user, prop, [hunkFor(prop.hunks, "cut_a").id], "accept");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.project.timeline.clips[0]!.gainDb).toBe(-6);
    expect(out.project.timeline.cuts).toHaveLength(1);
  });

  it("accepting a hunk whose entity the user changed since → DIFF_STALE for that hunk, nothing applied", () => {
    const b = base();
    const r = applyMediaOps(b, [{ op: "trim_clip", clipId: "clp_1", outMs: 8000 }]);
    if (!r.ok) throw new Error(r.reason);
    const prop = buildMediaProposal(b, r.project, "rev_2");
    const user = structuredClone(b);
    user.timeline.clips[0]!.startMs = 500;
    const out = decideMediaProposal(user, prop, [prop.hunks[0]!.id], "accept");
    expect(out).toMatchObject({ ok: false, code: "DIFF_STALE", hunkId: prop.hunks[0]!.id });
  });

  it("accepting cues before their new track is refused (dangling reference); with the track it works", () => {
    const b = base();
    const prop = buildMediaProposal(b, proposed(b), "rev_1");
    const cue = hunkFor(prop.hunks, "cue_en1").id;
    const track = hunkFor(prop.hunks, "trk_en").id;
    const lone = decideMediaProposal(b, prop, [cue], "accept");
    expect(lone).toMatchObject({ ok: false, code: "DIFF_STALE" });
    const both = decideMediaProposal(b, prop, [track, cue], "accept");
    expect(both.ok).toBe(true);
    if (both.ok) expect(both.project.timeline.cues.map((c) => c.id)).toEqual(["cue_en1"]);
  });

  it("delete hunks remove the entity; deciding an unknown hunk id is refused", () => {
    const b = base();
    const r = applyMediaOps(b, [{ op: "delete_clip", clipId: "clp_1" }]);
    if (!r.ok) throw new Error(r.reason);
    const prop = buildMediaProposal(b, r.project, "rev_3");
    const out = decideMediaProposal(b, prop, prop.hunks.map((h) => h.id), "accept");
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.project.timeline.clips).toHaveLength(0);
    expect(decideMediaProposal(b, prop, ["rev_3:99"], "accept")).toMatchObject({ ok: false, code: "HUNK_NOT_FOUND" });
  });
});
