// @vitest-environment happy-dom
/**
 * Track 5 · Astra rework round 3 (desktop sync):
 *  #2 the React autosave chain: a 409 conflict resolved with "take latest" while independent local edits remain
 *     saves the merged draft (second PATCH) — nothing stays silently unsaved;
 *  #3 echoes are ordered by the server's monotonic revision (`doc.docRev`, the vault doc event sequence), never by
 *     the millisecond clock: two saves and a restore inside the same millisecond still update the open canvas;
 *  #6 a pending AI proposal never touched the official body: Before = the live body, After = live + pending hunks.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { docContentFingerprint } from "@3pace/shared";
import { parseScene, serializeScene } from "@3pace/canvas-core";
import { DesignSession } from "./designSession.ts";
import { DesignSync, type DesignSaveResult } from "./designSync.ts";
import { saveDesignContent } from "./designApi.ts";
import { AUTOSAVE_MS, useDesignSync } from "./useDesignSync.tsx";
import { designReviewModel } from "./designReview.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_a","type":"rect","parentId":"nd_frame","z":"V","name":"A","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"node","id":"nd_b","type":"rect","parentId":"nd_frame","z":"k","name":"B","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"end"}',
].join("\n");
const edit = (text: string, id: string, props: Record<string, unknown>) => {
  const s = parseScene(text).scene;
  s.nodes.set(id, { ...s.nodes.get(id)!, ...props } as never);
  return serializeScene(s);
};
const nodeOf = (text: string, id: string) => parseScene(text).scene.nodes.get(id)!;

/* ------------------------------------------------------------------ */
/* #2 · the hook: 409 → take latest → second PATCH                    */
/* ------------------------------------------------------------------ */

type Api = ReturnType<typeof useDesignSync>;
function Harness({ session, onApi, serverContent, serverStamp }: { session: DesignSession; onApi: (a: Api) => void; serverContent: string; serverStamp?: number }) {
  const api = useDesignSync({ docId: "doc_d", session, serverContent, serverStamp, readOnly: false, onSceneReplaced: () => {}, flash: () => {} });
  onApi(api);
  return null;
}

describe("#2 useDesignSync · a resolved conflict saves the surviving local edits", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("409 → 采用最新版本 with an independent local edit → the merged draft is PATCHed within the debounce window", async () => {
    // server already moved: A changed remotely (conflicts with my A), nothing else
    let server = edit(SCENE, "nd_a", { x: 9 });
    let rev = 11;
    const patches: Array<{ content: string; baseFingerprint: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init!.body)) as { content: string; baseFingerprint: string };
        patches.push(body);
        if (docContentFingerprint(server) !== body.baseFingerprint) {
          return { status: 409, ok: false, text: async () => JSON.stringify({ ok: false, code: "DIFF_STALE", doc: { content: server, docRev: rev } }) };
        }
        server = body.content;
        rev += 1;
        return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, doc: { content: server, docRev: rev } }) };
      }),
    );
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    let api!: Api;
    act(() => root.render(<Harness session={session} serverContent={SCENE} serverStamp={10} onApi={(a) => (api = a)} />));
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "A" });
    session.apply([{ op: "set_props", id: "nd_b", props: { y: 44 } }], { label: "B" });
    await act(async () => {
      await api.persist();
    });
    expect(patches).toHaveLength(1);
    expect(api.conflict?.keys).toEqual(["node:nd_a"]);

    act(() => api.resolve("theirs"));
    await act(async () => {
      vi.advanceTimersByTime(AUTOSAVE_MS + 10);
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(patches).toHaveLength(2);
    expect(nodeOf(server, "nd_a").x).toBe(9); // theirs for the conflict
    expect(nodeOf(server, "nd_b").y).toBe(44); // my independent edit saved
    expect(session.dirty()).toBe(false);
  });

  it("take latest with nothing of mine left → no extra PATCH", async () => {
    const server = edit(SCENE, "nd_a", { x: 9 });
    const patches: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        patches.push(init!.body);
        return { status: 409, ok: false, text: async () => JSON.stringify({ ok: false, code: "DIFF_STALE", doc: { content: server, docRev: 20 } }) };
      }),
    );
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    let api!: Api;
    act(() => root.render(<Harness session={session} serverContent={SCENE} serverStamp={10} onApi={(a) => (api = a)} />));
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "A" });
    await act(async () => {
      await api.persist();
    });
    act(() => api.resolve("theirs"));
    await act(async () => {
      vi.advanceTimersByTime(AUTOSAVE_MS + 10);
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(patches).toHaveLength(1);
    expect(session.dirty()).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* #3 · monotonic server revision                                     */
/* ------------------------------------------------------------------ */

/** fake server whose clock never moves (every write in the same millisecond); revision = event sequence */
function sameMsServer(initial: string) {
  const srv = {
    content: initial,
    updatedAt: 5000,
    rev: 100,
    write(content: string) {
      srv.content = content;
      srv.rev += 1; // the vault doc event sequence: strictly increasing per body change
      return srv.rev;
    },
    async save(content: string, fp: string): Promise<DesignSaveResult> {
      if (docContentFingerprint(srv.content) !== fp) return { kind: "stale", serverContent: srv.content, stamp: srv.rev };
      return { kind: "saved", stamp: srv.write(content) };
    },
  };
  return srv;
}

describe("#3 same-millisecond saves and restore are ordered by the server revision", () => {
  it("save x=1, save x=2, restore x=1 (same ms): the canvas shows x=1; a late out-of-order push is ignored", async () => {
    const srv = sameMsServer(SCENE);
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    const sync = new DesignSync(session, SCENE, { save: (c, f) => srv.save(c, f) }, srv.rev);
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 1 } }], { label: "1" });
    await sync.flush();
    const v1 = srv.content;
    const r1 = srv.rev;
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 2 } }], { label: "2" });
    await sync.flush();
    const restoredRev = srv.write(v1);
    // out-of-order: the push for save #1 arrives after save #2
    expect(sync.receive(v1, r1)).toBe("ignored");
    expect(sync.receive(v1, restoredRev)).toBe("replaced");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(1);
  });

  it("saveDesignContent reads the server revision (doc.docRev), not the wall clock (doc.updatedAt)", async () => {
    const reply = (status: number, body: unknown) => ({ status, ok: status < 400, text: async () => JSON.stringify(body) });
    const fetchMock = vi.fn(async () => reply(200, { ok: true, doc: { id: "d", content: "x", updatedAt: 4242, docRev: 77 } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await saveDesignContent("d", "x", "fp")).toEqual({ kind: "saved", stamp: 77 });
    fetchMock.mockImplementation(async () => reply(409, { ok: false, code: "DIFF_STALE", doc: { content: "y", updatedAt: 4242, docRev: 78 } }));
    expect(await saveDesignContent("d", "x", "fp")).toEqual({ kind: "stale", serverContent: "y", stamp: 78 });
    // no revision → no stamp (never fall back to the clock)
    fetchMock.mockImplementation(async () => reply(200, { ok: true, doc: { id: "d", content: "x", updatedAt: 4242 } }));
    expect(await saveDesignContent("d", "x", "fp")).toEqual({ kind: "saved" });
    vi.unstubAllGlobals();
  });

  it("the design editor and the image editor feed the sync with doc.docRev", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const f of ["../UiDesignCanvas.tsx", "./ImageEditor.tsx"]) {
      const src = fs.readFileSync(path.resolve(here, f), "utf8");
      expect(src, f).toMatch(/serverStamp:\s*doc\.docRev/);
      expect(src, f).not.toMatch(/serverStamp:\s*doc\.updatedAt/);
    }
  });
});

/* ------------------------------------------------------------------ */
/* #6 · pending proposal: Before = official live body                 */
/* ------------------------------------------------------------------ */

describe("#6 Before / After of a pending design proposal", () => {
  const canon = serializeScene(parseScene(SCENE).scene);
  const proposed = edit(canon, "nd_a", { x: 70 });
  const lineOf = (t: string, id: string) => t.split("\n").find((l) => l.includes(`"id":"${id}"`))!;
  const review = (hunks: Array<{ id: string; before: string; after: string; status: string }>) => ({
    id: "rev_p",
    docId: "doc_d",
    status: "pending",
    pendingApply: true,
    beforeText: canon,
    afterText: proposed,
    hunks: hunks.map((h, i) => ({ ...h, index: i, anchor: { kind: "text", from: 0, to: 0, lineStart: 1, lineEnd: 1 }, op: "replace", oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 })),
  });

  it("Before is the official body (with the user's own later edits), After is live + the pending hunks", () => {
    const live = edit(canon, "nd_b", { y: 5 }); // the user kept editing B while the proposal waits
    const m = designReviewModel([review([{ id: "h_a", before: lineOf(canon, "nd_a"), after: lineOf(proposed, "nd_a"), status: "pending" }]) as never], "doc_d", live)!;
    expect(m.before.nodes.get("nd_a")!.x).toBe(0);
    expect(m.before.nodes.get("nd_b")!.y).toBe(5);
    expect(m.after.nodes.get("nd_a")!.x).toBe(70);
    expect(m.after.nodes.get("nd_b")!.y).toBe(5);
    expect(m.changedNodeIds).toEqual(["nd_a"]);
  });

  it("an image doc whose layers are not materialised yet shows the proposal's base scene as Before", () => {
    const m = designReviewModel([review([{ id: "h_a", before: lineOf(canon, "nd_a"), after: lineOf(proposed, "nd_a"), status: "pending" }]) as never], "doc_d", "")!;
    expect(m.before.nodes.get("nd_a")!.x).toBe(0);
    expect(m.after.nodes.get("nd_a")!.x).toBe(70);
  });

  it("the review layer no longer claims the AI wrote first", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.resolve(here, "DesignReviewLayer.tsx"), "utf8");
    expect(src).not.toMatch(/AI wrote first/);
    // the generic text gutter never offers a second, line-based review of a pending design proposal
    const ws = fs.readFileSync(path.resolve(here, "../../DocsWorkspaceView.tsx"), "utf8");
    expect(ws).toMatch(/!r\.pendingApply/);
  });
});
