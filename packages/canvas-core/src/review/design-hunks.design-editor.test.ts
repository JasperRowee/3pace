import { describe, expect, it } from "vitest";
import { sampleScene } from "../testing/fixtures.ts";
import { serializeScene } from "../serialize/canonical.ts";
import { designEntityLineKeys, hunkNodeIds, topFramesOfHunks } from "./design-hunks.ts";

describe("design review hunk helpers", () => {
  it("every canonical line has an entity key except header / end", () => {
    const keys = designEntityLineKeys(serializeScene(sampleScene()));
    expect(keys[0]).toBeNull();
    expect(keys.at(-1)).toBeNull();
    expect(keys.filter(Boolean)).toHaveLength(6);
  });

  it("hunkNodeIds reads node ids from both sides of a hunk", () => {
    const s = serializeScene(sampleScene()).split("\n");
    const rectLine = s.find((l) => l.includes('"id":"nd_rect"'))!;
    const textLine = s.find((l) => l.includes('"id":"nd_text"'))!;
    expect(hunkNodeIds({ before: rectLine, after: rectLine.replace('"x":40', '"x":41') })).toEqual(["nd_rect"]);
    expect(hunkNodeIds({ before: "", after: `${textLine}\n{"t":"page","id":"pg_1","name":"x","z":"V"}` })).toEqual(["nd_text"]);
    expect(hunkNodeIds({ before: "garbage", after: "" })).toEqual([]);
  });

  it("topFramesOfHunks groups changed nodes by their top-level artboard (before or after scene)", () => {
    const scene = sampleScene();
    const s = serializeScene(scene).split("\n");
    const ell = s.find((l) => l.includes('"id":"nd_ell"'))!;
    const groups = topFramesOfHunks([{ id: "r:0", before: ell, after: ell.replace('"w":80', '"w":90') }], scene, scene);
    expect(groups).toEqual([{ frameId: "nd_frame", hunkIds: ["r:0"], nodeIds: ["nd_ell"] }]);
  });
});
