/**
 * Track 5 · Astra round 3 (#6): an AI design change is a PENDING proposal; accepting a hunk applies exactly that
 * hunk's entities onto the CURRENT official body — only if each entity is still what the AI saw (else STALE) — and
 * the result must be a complete scene (else refused, nothing applied).
 */
import { describe, expect, it } from "vitest";
import { applyDesignHunks } from "./pending-apply.ts";
import { parseScene, serializeScene } from "../serialize/canonical.ts";

const H = '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}';
const PAGE = '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}';
const frame = (extra = "") => `{"t":"node","id":"nd_f","type":"frame","parentId":"pg_1","z":"V","name":"F","x":0,"y":0,"w":100,"h":100,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"clip":true,"radius":[0,0,0,0],"preset":"free"${extra}}`;
const rect = (id: string, x: number, parent = "nd_f", z = "V") =>
  `{"t":"node","id":"${id}","type":"rect","parentId":"${parent}","z":"${z}","name":"${id}","x":${x},"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}`;
const body = (...lines: string[]) => serializeScene(parseScene([H, PAGE, ...lines, '{"t":"end"}'].join("\n")).scene);
const line = (text: string, id: string) => text.split("\n").find((l) => l.includes(`"id":"${id}"`))!;

describe("applyDesignHunks", () => {
  const base = body(frame(), rect("nd_a", 1), rect("nd_b", 2, "nd_f", "k"));

  it("set / create / delete entities from hunks onto the current body (canonical output)", () => {
    const after = body(frame(), rect("nd_a", 50), rect("nd_c", 3, "nd_f", "z"));
    const hunks = [
      { before: line(base, "nd_a"), after: line(after, "nd_a") },
      { before: line(base, "nd_b"), after: "" },
      { before: "", after: line(after, "nd_c") },
    ];
    const r = applyDesignHunks(base, hunks);
    expect(r).toEqual({ ok: true, text: after });
  });

  it("only the chosen hunk lands; an unrelated concurrent edit on the official body survives", () => {
    const after = body(frame(), rect("nd_a", 50), rect("nd_b", 2, "nd_f", "k"));
    const concurrent = body(frame(), rect("nd_a", 1), rect("nd_b", 77, "nd_f", "k"));
    const r = applyDesignHunks(concurrent, [{ before: line(base, "nd_a"), after: line(after, "nd_a") }]);
    expect(r.ok).toBe(true);
    const s = parseScene((r as { text: string }).text).scene;
    expect(s.nodes.get("nd_a")!.x).toBe(50);
    expect(s.nodes.get("nd_b")!.x).toBe(77);
  });

  it("STALE when an entity the hunk changes moved on, or a created id already exists", () => {
    const after = body(frame(), rect("nd_a", 50), rect("nd_b", 2, "nd_f", "k"));
    const moved = body(frame(), rect("nd_a", 9), rect("nd_b", 2, "nd_f", "k"));
    expect(applyDesignHunks(moved, [{ before: line(base, "nd_a"), after: line(after, "nd_a") }])).toMatchObject({ ok: false, code: "STALE" });
    const withC = body(frame(), rect("nd_a", 1), rect("nd_b", 2, "nd_f", "k"), rect("nd_c", 0, "nd_f", "z"));
    expect(applyDesignHunks(withC, [{ before: "", after: rect("nd_c", 3, "nd_f", "z") }])).toMatchObject({ ok: false, code: "STALE" });
  });

  it("a hunk whose result would leave a dangling reference is refused (DANGLING_REF)", () => {
    // child of a frame that is only created by another (not accepted) hunk
    const r = applyDesignHunks(base, [{ before: "", after: rect("nd_kid", 0, "nd_new") }]);
    expect(r).toMatchObject({ ok: false, code: "DANGLING_REF" });
    // deleting a parent whose child stays
    expect(applyDesignHunks(base, [{ before: line(base, "nd_f"), after: "" }])).toMatchObject({ ok: false, code: "DANGLING_REF" });
  });

  it("several hunks apply atomically in one call; a non-design body is refused", () => {
    const after = body(frame(), rect("nd_a", 50), rect("nd_b", 60, "nd_f", "k"));
    const r = applyDesignHunks(base, [
      { before: line(base, "nd_a"), after: line(after, "nd_a") },
      { before: line(base, "nd_b"), after: line(after, "nd_b") },
    ]);
    expect(r).toEqual({ ok: true, text: after });
    expect(applyDesignHunks("hello", [])).toMatchObject({ ok: false, code: "BAD_LINE" });
  });
});
