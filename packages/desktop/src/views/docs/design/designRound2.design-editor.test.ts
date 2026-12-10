/**
 * Track 5 · Astra rework round 2 (desktop sync):
 *  #2 resolving a conflict applies the user's choice ONLY to the conflicting entities — independent edits made on
 *     either side survive ("keep mine" keeps the remote's other changes, "take latest" keeps my other changes);
 *  #3 echoes are ordered by the server stamp (`doc.updatedAt`), not by remembered content: restoring a version
 *     whose body equals one of my earlier saves is a NEW server state and updates the open canvas.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { docContentFingerprint } from "@3pace/shared";
import { parseScene, serializeScene } from "@3pace/canvas-core";
import { DesignSession } from "./designSession.ts";
import { DesignSync, type DesignSaveResult } from "./designSync.ts";
import { saveDesignContent } from "./designApi.ts";

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_a","type":"rect","parentId":"nd_frame","z":"V","name":"A","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"node","id":"nd_b","type":"rect","parentId":"nd_frame","z":"k","name":"B","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"node","id":"nd_c","type":"rect","parentId":"nd_frame","z":"s","name":"C","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"end"}',
].join("\n");

const edit = (text: string, id: string, props: Record<string, unknown>) => {
  const s = parseScene(text).scene;
  s.nodes.set(id, { ...s.nodes.get(id)!, ...props } as never);
  return serializeScene(s);
};

/** fake server: crud PATCH fingerprint guard + a strictly increasing `updatedAt` stamp */
function fakeServer(initial: string) {
  const srv = {
    content: initial,
    stamp: 1000,
    write(content: string) {
      srv.content = content;
      srv.stamp += 1;
      return srv.stamp;
    },
    async save(content: string, baseFingerprint: string): Promise<DesignSaveResult> {
      if (docContentFingerprint(srv.content) !== baseFingerprint) return { kind: "stale", serverContent: srv.content, stamp: srv.stamp };
      return { kind: "saved", stamp: srv.write(content) };
    },
  };
  return srv;
}

const open = (srv: ReturnType<typeof fakeServer>) => {
  const session = new DesignSession(parseScene(srv.content).scene, srv.content);
  const sync = new DesignSync(session, srv.content, { save: (c, f) => srv.save(c, f) }, srv.stamp);
  return { session, sync };
};
const node = (text: string, id: string) => parseScene(text).scene.nodes.get(id)!;

describe("#2 conflict resolution keeps both sides' independent edits", () => {
  it("keep mine: my version of the conflicting entity, the remote's other changes survive", async () => {
    const srv = fakeServer(SCENE);
    const { session, sync } = open(srv);
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "local A" });
    const remote = edit(edit(SCENE, "nd_a", { x: 9 }), "nd_b", { y: 70 }); // remote: A (conflict) + B (independent)
    const stamp = srv.write(remote);
    expect(sync.receive(remote, stamp)).toBe("conflict");
    expect(sync.conflict?.keys).toEqual(["node:nd_a"]);
    sync.resolve("mine");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(5);
    expect(session.scene.nodes.get("nd_b")!.y).toBe(70);
    expect(await sync.flush()).toBe("saved");
    expect([node(srv.content, "nd_a").x, node(srv.content, "nd_b").y]).toEqual([5, 70]);
  });

  it("take latest: the remote version of the conflicting entity, my other changes survive and are saved", async () => {
    const srv = fakeServer(SCENE);
    const { session, sync } = open(srv);
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "local A" });
    session.apply([{ op: "set_props", id: "nd_c", props: { w: 33 } }], { label: "local C" });
    const remote = edit(edit(SCENE, "nd_a", { x: 9 }), "nd_b", { y: 70 });
    const stamp = srv.write(remote);
    expect(sync.receive(remote, stamp)).toBe("conflict");
    sync.resolve("theirs");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(9);
    expect(session.scene.nodes.get("nd_b")!.y).toBe(70);
    expect(session.scene.nodes.get("nd_c")!.w).toBe(33);
    expect(session.dirty()).toBe(true);
    expect(await sync.flush()).toBe("saved");
    expect([node(srv.content, "nd_a").x, node(srv.content, "nd_b").y, node(srv.content, "nd_c").w]).toEqual([9, 70, 33]);
  });

  it("take latest with no independent local edits leaves a clean draft (nothing to save)", async () => {
    const srv = fakeServer(SCENE);
    const { session, sync } = open(srv);
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "local A" });
    const remote = edit(SCENE, "nd_a", { x: 9 });
    expect(sync.receive(remote, srv.write(remote))).toBe("conflict");
    sync.resolve("theirs");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(9);
    expect(session.dirty()).toBe(false);
    expect(await sync.flush()).toBe("clean");
  });
});

describe("#3 stale echoes are recognised by the server stamp, not by content", () => {
  it("two saves, then the server restores the first version: the open canvas shows the restored body", async () => {
    const srv = fakeServer(SCENE);
    const { session, sync } = open(srv);
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 1 } }], { label: "1" });
    expect(await sync.flush()).toBe("saved");
    const v1 = srv.content;
    const v1Stamp = srv.stamp;
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 2 } }], { label: "2" });
    expect(await sync.flush()).toBe("saved");
    // the late echo of save #1 (older stamp) is ignored
    expect(sync.receive(v1, v1Stamp)).toBe("ignored");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(2);
    // version restore: the server body becomes v1 again, under a NEW stamp
    const restored = srv.write(v1);
    expect(sync.receive(v1, restored)).toBe("replaced");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(1);
    expect(session.dirty()).toBe(false);
    // and the next edit is saved against the restored body (not rejected as stale, not reverting it)
    session.apply([{ op: "set_props", id: "nd_b", props: { y: 3 } }], { label: "3" });
    expect(await sync.flush()).toBe("saved");
    expect([node(srv.content, "nd_a").x, node(srv.content, "nd_b").y]).toEqual([1, 3]);
  });

  it("the echo of my latest save (same stamp) is ignored; an older stamp never replaces newer state", async () => {
    const srv = fakeServer(SCENE);
    const { session, sync } = open(srv);
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 4 } }], { label: "4" });
    await sync.flush();
    expect(sync.receive(srv.content, srv.stamp)).toBe("ignored");
    expect(sync.receive(SCENE, 1000)).toBe("ignored");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(4);
  });
});

describe("saveDesignContent returns the server stamp", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("saved and stale results carry the server revision (round 3: doc.docRev, not doc.updatedAt)", async () => {
    const reply = (status: number, body: unknown) => ({ status, ok: status < 400, text: async () => JSON.stringify(body) });
    const fetchMock = vi.fn(async () => reply(200, { ok: true, doc: { id: "d", content: "x", updatedAt: 1, docRev: 4242 } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await saveDesignContent("d", "x", "fp")).toEqual({ kind: "saved", stamp: 4242 });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ content: "x", baseFingerprint: "fp" });
    fetchMock.mockImplementation(async () => reply(409, { ok: false, code: "DIFF_STALE", doc: { content: "y", updatedAt: 1, docRev: 4343 } }));
    expect(await saveDesignContent("d", "x", "fp")).toEqual({ kind: "stale", serverContent: "y", stamp: 4343 });
  });
});

describe("#4 image editor: a successful 保存 clears the leave-page guard", () => {
  it("edits count as unsaved only until they are burned into a revision; later edits count again", async () => {
    const { imageHasUnsavedEdits } = await import("./imageModel.ts");
    expect(imageHasUnsavedEdits("P", "P", null)).toBe(false);
    expect(imageHasUnsavedEdits("E1", "P", null)).toBe(true);
    expect(imageHasUnsavedEdits("E1", "P", "E1")).toBe(false); // burned in by 保存
    expect(imageHasUnsavedEdits("E2", "P", "E1")).toBe(true);
  });
});
