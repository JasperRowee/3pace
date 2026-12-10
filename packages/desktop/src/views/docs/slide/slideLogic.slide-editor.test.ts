import { docContentFingerprint, type InlineDiffHunk, type ReviewDiffItem } from "@3pace/shared";
import { applySlideOps, emptyDeck, serializeDeck, slideEntityLineKeys, slideFrameOf, slideOrder, type SlideDeck, type SlideOp } from "@3pace/canvas-core";
import { describe, expect, it } from "vitest";
import { formatElapsed, initialPresenter, presenterKey, timerElapsed, timerPause, timerReset, timerStart, transitionStyle } from "./presenter.ts";
import { slidePatchBody } from "./slideApi.ts";
import { NotesDraft, buildSlideCapsule, railKey, railSelect, reorderOp } from "./slideModel.ts";
import { slideBatchScope, slideReviewModel } from "./slideReview.ts";
import { SlideSession, openSlideContent } from "./slideSession.ts";
import { SlideSync, mergeDecks3, type SlideSaveResult } from "./slideSync.ts";

function deckWith(ops: SlideOp[], base: SlideDeck = emptyDeck()): SlideDeck {
  const r = applySlideOps(base, ops);
  if (!r.ok) throw new Error(r.reason);
  return r.deck;
}
const BASE = deckWith([
  { op: "add_slide", id: "pg_a", title: "A", bullets: ["x"] },
  { op: "add_slide", id: "pg_b", title: "B" },
]);
const BASE_TEXT = serializeDeck(BASE);
const open = (text = BASE_TEXT) => new SlideSession(openSlideContent(text), text);

describe("SlideSession", () => {
  it("deck ops + canvas (design) ops share ONE byte-exact undo / redo stack", () => {
    const s = open();
    const f = slideFrameOf(s.deck, "pg_a")!;
    expect(s.applySlide([{ op: "move_slide", id: "pg_b", afterId: null }], { label: "排序" }).ok).toBe(true);
    const afterMove = s.content();
    const r = s.apply([{ op: "create_node", node: { id: "nd_box", type: "rect", parentId: f.id, x: 10, y: 10, w: 50, h: 50 } }], { label: "矩形" });
    expect(r.ok).toBe(true);
    expect(s.scene.nodes.has("nd_box")).toBe(true);
    const afterBox = s.content();
    expect(s.undo()).toBe(true);
    expect(s.content()).toBe(afterMove);
    expect(s.undo()).toBe(true);
    expect(s.content()).toBe(BASE_TEXT);
    expect(s.redo() && s.redo()).toBe(true);
    expect(s.content()).toBe(afterBox);
    expect(s.history()).toMatchObject({ canUndo: true, canRedo: false, size: 2 });
  });

  it("an invalid canvas gesture (deleting the slide artboard) is refused and changes nothing", () => {
    const s = open();
    const f = slideFrameOf(s.deck, "pg_a")!;
    const r = s.apply([{ op: "delete_node", id: f.id }], { label: "删除" });
    expect(r.ok).toBe(false);
    expect(s.content()).toBe(BASE_TEXT);
    expect(s.dirty()).toBe(false);
  });

  it("a legacy body opens migrated in memory and is NOT dirty until the first real edit", () => {
    const s = new SlideSession(openSlideContent("", [{ id: "s1", title: "旧", bullets: ["a"] }]), "");
    expect(s.source).toBe("slides");
    expect(s.dirty()).toBe(false);
    s.applySlide([{ op: "set_slide_meta", id: s.order()[0]!, notes: "备注" }], { label: "备注" });
    expect(s.dirty()).toBe(true);
    expect(s.content().startsWith('{"v":1,"kind":"3pace-slide"')).toBe(true);
  });
});

describe("SlideSync", () => {
  it("saves ONLY {content, baseFingerprint} of the base it was edited from", async () => {
    expect(Object.keys(slidePatchBody("c", "f"))).toEqual(["content", "baseFingerprint"]);
    const s = open();
    const saves: Array<[string, string]> = [];
    const sync = new SlideSync(s, BASE_TEXT, { save: async (c, f) => (saves.push([c, f]), { kind: "saved" }) });
    expect(await sync.flush()).toBe("clean");
    s.applySlide([{ op: "set_slide_meta", id: "pg_a", notes: "n" }], { label: "n" });
    expect(await sync.flush()).toBe("saved");
    expect(saves).toEqual([[s.content(), docContentFingerprint(BASE_TEXT)]]);
    expect(s.dirty()).toBe(false);
  });

  it("a stale save merges independent remote edits (3-way) and retries on the server body", async () => {
    const s = open();
    s.applySlide([{ op: "set_slide_meta", id: "pg_a", notes: "mine" }], { label: "n" });
    const remote = serializeDeck(deckWith([{ op: "set_slide_meta", id: "pg_b", transition: { kind: "fade", ms: 300 } }], BASE));
    const calls: string[] = [];
    const save = async (c: string, f: string): Promise<SlideSaveResult> => {
      calls.push(f);
      return calls.length === 1 ? { kind: "stale", serverContent: remote } : { kind: "saved" };
    };
    const sync = new SlideSync(s, BASE_TEXT, { save });
    expect(await sync.flush()).toBe("saved");
    expect(calls).toEqual([docContentFingerprint(BASE_TEXT), docContentFingerprint(remote)]);
    expect(s.deck.slides.get("pg_a")?.notes).toBe("mine");
    expect(s.deck.slides.get("pg_b")?.transition.kind).toBe("fade");
  });

  it("the same slide changed on both sides is a conflict: draft kept, resolve('theirs') takes the server", () => {
    const s = open();
    s.applySlide([{ op: "set_slide_meta", id: "pg_a", notes: "mine" }], { label: "n" });
    const remote = serializeDeck(deckWith([{ op: "set_slide_meta", id: "pg_a", notes: "theirs" }], BASE));
    const sync = new SlideSync(s, BASE_TEXT, { save: async () => ({ kind: "saved" }) });
    expect(sync.receive(remote)).toBe("conflict");
    expect(sync.conflict?.keys).toContain("slide:pg_a");
    expect(s.deck.slides.get("pg_a")?.notes).toBe("mine");
    sync.resolve("theirs");
    expect(s.deck.slides.get("pg_a")?.notes).toBe("theirs");
  });

  it("a clean draft is replaced by a remote deck; legacy remote bodies are ignored", () => {
    const s = open();
    const sync = new SlideSync(s, BASE_TEXT, { save: async () => ({ kind: "saved" }) });
    const remote = serializeDeck(deckWith([{ op: "delete_slide", id: "pg_b" }], BASE));
    expect(sync.receive(remote)).toBe("replaced");
    expect(s.order()).not.toContain("pg_b");
    expect(sync.receive("<section>old</section>")).toBe("ignored");
  });

  it("mergeDecks3: remote added slide + local edit merge without conflicts", () => {
    const local = deckWith([{ op: "set_slide_meta", id: "pg_a", notes: "L" }], BASE);
    const remote = deckWith([{ op: "add_slide", id: "pg_r", title: "R" }], BASE);
    const m = mergeDecks3(BASE, local, remote);
    expect(m.conflicts).toEqual([]);
    expect(slideOrder(m.deck)).toContain("pg_r");
    expect(m.deck.slides.get("pg_a")?.notes).toBe("L");
  });
});

describe("thumbnail rail + notes", () => {
  it("reorderOp turns a drag from → to into move_slide with afterId", () => {
    const order = ["pg_1", "pg_2", "pg_3"];
    expect(reorderOp(order, 2, 0)).toEqual({ op: "move_slide", id: "pg_3", afterId: null });
    expect(reorderOp(order, 0, 2)).toEqual({ op: "move_slide", id: "pg_1", afterId: "pg_3" });
    expect(reorderOp(order, 0, 1)).toEqual({ op: "move_slide", id: "pg_1", afterId: "pg_2" });
    expect(reorderOp(order, 1, 1)).toBeNull();
    const d = deckWith([reorderOp(slideOrder(BASE), 2, 0)!], BASE);
    expect(slideOrder(d)[0]).toBe("pg_b");
  });

  it("rail keys: ↑↓ select, ⌘D duplicate, Delete only when more than one slide", () => {
    expect(railKey({ key: "ArrowDown" }, 0, 3)).toEqual({ kind: "select", index: 1 });
    expect(railKey({ key: "ArrowUp" }, 0, 3)).toEqual({ kind: "select", index: 0 });
    expect(railKey({ key: "d", metaKey: true }, 0, 3)).toEqual({ kind: "duplicate" });
    expect(railKey({ key: "Delete" }, 0, 1)).toBeNull();
    expect(railKey({ key: "Backspace" }, 0, 2)).toEqual({ kind: "delete" });
  });

  it("notes: nothing is committed during an IME composition, the composed text is", () => {
    const commits: string[] = [];
    const d = new NotesDraft("", (v) => commits.push(v));
    d.compositionStart();
    expect(d.input("ni", true)).toBe(false);
    expect(d.input("nihao", false)).toBe(false);
    expect(d.flush()).toBe(false);
    expect(commits).toEqual([]);
    d.compositionEnd("你好");
    expect(d.input("你好", false)).toBe(true);
    expect(d.flush()).toBe(true);
    expect(commits).toEqual(["你好"]);
  });
});

describe("presenter", () => {
  it("keyboard navigation, digit jump, Esc", () => {
    let s = initialPresenter(5);
    const k = (key: string) => (s = presenterKey(s, { key }).state);
    k("ArrowRight");
    k(" ");
    k("PageDown");
    expect(s.index).toBe(3);
    k("ArrowLeft");
    expect(s.index).toBe(2);
    k("End");
    expect(s.index).toBe(4);
    k("ArrowDown");
    expect(s.index).toBe(4);
    k("Home");
    k("4");
    expect(s.typed).toBe("4");
    k("Enter");
    expect(s.index).toBe(3);
    k("9");
    k("Enter");
    expect(s.index).toBe(4);
    expect(presenterKey(s, { key: "c", metaKey: true }).handled).toBe(false);
    k("Escape");
    expect(s.exited).toBe(true);
  });

  it("timer start / pause / reset", () => {
    let t = timerReset();
    t = timerStart(t, 1000);
    expect(timerElapsed(t, 4000)).toBe(3000);
    t = timerPause(t, 5000);
    expect(timerElapsed(t, 99_000)).toBe(4000);
    t = timerStart(t, 100_000);
    expect(timerElapsed(t, 101_000)).toBe(5000);
    expect(formatElapsed(65_000)).toBe("01:05");
    expect(formatElapsed(3_725_000)).toBe("1:02:05");
    expect(timerElapsed(timerReset(), 5)).toBe(0);
  });

  it("transitions are off under prefers-reduced-motion", () => {
    expect(transitionStyle("fade", 300, true)).toEqual({});
    expect(transitionStyle("fade", 300, false).animation).toContain("300ms");
    expect(transitionStyle("none", 300, false)).toEqual({});
  });
});

describe("selection capsule + review grouping", () => {
  it("capsule: editorKind slide, slides anchor, page label, base version", () => {
    const f = slideFrameOf(BASE, "pg_a")!;
    const title = [...BASE.scene.nodes.values()].find((n) => n.parentId === f.id && n.name === "ph:title")!;
    const c = buildSlideCapsule({ doc: { id: "doc_s", title: "简报" }, deck: BASE, slideIds: ["pg_a"], nodeIds: [title.id], headVersionId: "v_1" })!;
    expect(c).toMatchObject({ editorKind: "slide", targetId: "doc_s", baseVersionId: "v_1", anchor: { kind: "slides", slideIds: ["pg_a"] } });
    expect(c.label).toBe("第 2 页 · ph:title");
    expect(c.excerpt).toContain('"text":"A"');
    expect(buildSlideCapsule({ doc: { id: "d", title: "t" }, deck: BASE, slideIds: ["pg_nope"], nodeIds: [], headVersionId: null })).toBeNull();
  });

  it("pending proposal: Before = live, After = live + hunks, grouped per slide with dependency-closed batch scope", () => {
    const after = serializeDeck(deckWith([{ op: "set_slide_meta", id: "pg_a", notes: "AI" }, { op: "add_slide", id: "pg_n", title: "新页" }], BASE));
    const bk = slideEntityLineKeys(BASE_TEXT);
    const bl = new Map(BASE_TEXT.split("\n").map((l, i) => [bk[i], l]));
    const ak = slideEntityLineKeys(after);
    const al = new Map(after.split("\n").map((l, i) => [ak[i], l]));
    const hunks: InlineDiffHunk[] = [];
    for (const k of new Set([...bl.keys(), ...al.keys()])) {
      if (!k || bl.get(k) === al.get(k)) continue;
      hunks.push({ id: `h${hunks.length}`, before: bl.get(k) ?? "", after: al.get(k) ?? "", status: "pending" } as unknown as InlineDiffHunk);
    }
    const review = { id: "rev", docId: "doc_s", status: "pending", pendingApply: true, beforeText: BASE_TEXT, afterText: after, hunks } as unknown as ReviewDiffItem;
    const m = slideReviewModel([review], "doc_s", BASE_TEXT)!;
    expect(serializeDeck(m.after)).toBe(after);
    expect(serializeDeck(m.before)).toBe(BASE_TEXT);
    const ids = m.groups.map((g) => g.slideId);
    expect(ids).toContain("pg_a");
    expect(ids).toContain("pg_n");
    const newGroup = m.groups.find((g) => g.slideId === "pg_n")!;
    const scope = slideBatchScope(m, newGroup);
    // the new slide's metadata, page, artboard and placeholders travel together
    const keys = scope.map((id) => hunks.find((h) => h.id === id)!).flatMap((h) => slideEntityLineKeys(h.after));
    expect(keys).toContain("slide:pg_n");
    expect(keys).toContain("page:pg_n");
    expect(scope.length).toBeGreaterThanOrEqual(3);
    expect(slideReviewModel([], "doc_s", BASE_TEXT)).toBeNull();
  });
});

import { addedSlideId as _added, fitSlidePanels as _fit, neighbourAfterDelete as _nb } from "./slideModel.ts";
describe("panel fit + structural helpers", () => {
  it("narrow windows: compact rail, inspector yields; wide: both", () => {
    expect(_fit(1280, { rail: true, inspector: true }, "rail", 260)).toEqual({ rail: true, inspector: true, railWidth: 200 });
    expect(_fit(640, { rail: true, inspector: true }, "rail", 260)).toEqual({ rail: true, inspector: false, railWidth: 120 });
    expect(_fit(640, { rail: true, inspector: true }, "inspector", 260)).toEqual({ rail: false, inspector: true, railWidth: 120 });
    expect(_fit(0, { rail: true, inspector: true }, "rail", 260).inspector).toBe(true);
  });
  it("added id and delete neighbour", () => {
    expect(_added(["a", "b"], ["a", "c", "b"])).toBe("c");
    expect(_nb(["a", "b", "c"], "b")).toBe("c");
    expect(_nb(["a", "b", "c"], "c")).toBe("b");
  });
});

describe("rail multi-selection (Astra 6.2 round 2)", () => {
  const order = ["pg_a", "pg_b", "pg_c", "pg_d"];
  it("click resets, ⌘/Ctrl toggles, Shift selects the range from the anchor — always in deck order", () => {
    let s = railSelect({ selected: ["pg_a"], anchor: "pg_a" }, order, "pg_c", {});
    expect(s).toEqual({ selected: ["pg_c"], anchor: "pg_c", current: "pg_c" });
    s = railSelect(s, order, "pg_a", { meta: true });
    expect(s).toEqual({ selected: ["pg_a", "pg_c"], anchor: "pg_a", current: "pg_a" });
    s = railSelect(s, order, "pg_d", { ctrl: true });
    expect(s.selected).toEqual(["pg_a", "pg_c", "pg_d"]);
    // ⌘ on a selected slide removes it, the current slide moves to a remaining one
    s = railSelect(s, order, "pg_d", { meta: true });
    expect(s.selected).toEqual(["pg_a", "pg_c"]);
    expect(s.selected).toContain(s.current);
    // the last selected slide cannot be toggled off
    expect(railSelect({ selected: ["pg_b"], anchor: "pg_b" }, order, "pg_b", { meta: true }).selected).toEqual(["pg_b"]);
    s = railSelect({ selected: ["pg_b"], anchor: "pg_b" }, order, "pg_d", { shift: true });
    expect(s).toEqual({ selected: ["pg_b", "pg_c", "pg_d"], anchor: "pg_b", current: "pg_d" });
    s = railSelect(s, order, "pg_a", { shift: true });
    expect(s.selected).toEqual(["pg_a", "pg_b"]);
  });

  it("the capsule carries every selected slide id (deck order) and the selected element ids", () => {
    const deck = deckWith([{ op: "add_slide", id: "pg_b", title: "B" }, { op: "add_slide", id: "pg_c", title: "C" }]);
    const c = buildSlideCapsule({ doc: { id: "d", title: "t" }, deck, slideIds: ["pg_c", "pg_s1"], nodeIds: [], headVersionId: "v" })!;
    expect(c.anchor).toEqual({ kind: "slides", slideIds: ["pg_s1", "pg_c"] });
    expect(c.label).toBe("第 1、3 页");
    expect(c.excerpt).toContain('"id":"pg_c"');
    expect(c.excerpt).toContain('"id":"pg_s1"');
  });
});
