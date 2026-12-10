import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySlideOps, emptyScene, parseDeck, serializeDeck, serializeScene } from "@3pace/canvas-core";
import { docContentFingerprint, type DocItem } from "@3pace/shared";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";
import { estimateCostUsd } from "../ai/model-lab-arena.ts";

describe("Track A fixes: MIME/download, read_doc + sheet index ref, slide autosave, pricing", () => {
  let srv: RunningThreePaceServer;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-track-a-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  });

  afterAll(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("attachment ?download=1 sets Content-Disposition attachment with RFC 5987 UTF-8 filename", async () => {
    const uploadRes = await fetch(`${srv.baseUrl}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "季度报告.pdf",
        mimeType: "application/pdf",
        dataBase64: Buffer.from("%PDF-1.4\n%test\n").toString("base64"),
      }),
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as { ok: boolean; attachment: { url: string } };
    expect(uploaded.ok).toBe(true);

    const inlineRes = await fetch(`${srv.baseUrl}${uploaded.attachment.url}`);
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get("content-disposition")).toBeNull();

    const dlRes = await fetch(`${srv.baseUrl}${uploaded.attachment.url}?download=1`);
    expect(dlRes.status).toBe(200);
    const cd = dlRes.headers.get("content-disposition") ?? "";
    expect(cd).toContain("attachment;");
    expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent("季度报告.pdf")}`);
  });

  it("read_doc returns headVersionId for all kinds, design rootIds/artboardIds, and sheet index/name + sheet_apply_ops { index }", async () => {
    const botId = "bot_track_a";
    const threadId = "th_track_a";
    srv.store.mutate("seed_track_a_bot", (snap) => {
      if (!snap.bots.some((b) => b.id === botId)) {
        snap.bots.push({
          id: botId,
          name: "TrackA Bot",
          role: "assistant",
          ownerId: snap.me.id,
          engine: "claude",
          model: "claude-opus-5",
          dmThreadId: threadId,
          callPolicy: {
            allowChatAndRead: true,
            allowDocAndSheetWrite: true,
            allowDocWrite: true,
            allowFileRead: true,
            allowFileWrite: true,
            allowShell: false,
            allowWeb: false,
          },
        } as never);
      }
      if (!snap.threads.some((t) => t.id === threadId)) {
        snap.threads.push({
          id: threadId,
          kind: "dm",
          title: "TrackA DM",
          botId,
          participantIds: [snap.me.id, botId],
          unreadCount: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        } as never);
      }
    });

    // Create docs of every kind
    const designScene = emptyScene("design");
    const kinds: Array<{ kind: DocItem["kind"]; title: string; content?: string }> = [
      { kind: "doc", title: "TrackA Doc", content: "# Hello\nWorld" },
      { kind: "sheet", title: "TrackA Sheet" },
      { kind: "slide", title: "TrackA Slide" },
      { kind: "board", title: "TrackA Board" },
      { kind: "design", title: "TrackA Design", content: serializeScene(designScene) },
      { kind: "media", title: "TrackA Media", content: "" },
      { kind: "pdf", title: "TrackA PDF", content: "" },
    ];

    const createdDocs = new Map<string, DocItem>();
    for (const spec of kinds) {
      const r = await fetch(`${srv.baseUrl}/api/docs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec),
      });
      const json = (await r.json()) as { ok: boolean; doc: DocItem };
      expect(json.ok).toBe(true);
      createdDocs.set(spec.kind, json.doc);
    }

    for (const [kind, doc] of createdDocs) {
      const res = invokeRegisteredTool(srv.store, {
        tool: "read_doc",
        botId,
        threadId,
        args: { docId: doc.id },
      });
      expect(res.ok, `read_doc failed for ${kind}: ${JSON.stringify(res)}`).toBe(true);
      const data = res.data as {
        doc: Record<string, unknown>;
        design?: { rootIds?: string[]; artboardIds?: string[] };
      };
      expect("headVersionId" in data.doc, `headVersionId missing on doc for kind=${kind}`).toBe(true);

      if (kind === "design") {
        expect(Array.isArray(data.doc.rootIds)).toBe(true);
        expect((data.doc.rootIds as string[]).length).toBeGreaterThan(0);
        expect(Array.isArray(data.doc.artboardIds)).toBe(true);
        expect(data.design?.rootIds).toEqual(data.doc.rootIds);
        expect(data.design?.artboardIds).toEqual(data.doc.artboardIds);
      }

      if (kind === "sheet") {
        const sheets = data.doc.sheets as Array<{ id: string; name: string; index: number }>;
        expect(Array.isArray(sheets)).toBe(true);
        expect(sheets[0]).toMatchObject({ id: expect.any(String), name: "Sheet1", index: 0 });

        // sheet_apply_ops using { index: 0 }
        const opRes = invokeRegisteredTool(srv.store, {
          tool: "sheet_apply_ops",
          botId,
          threadId,
          args: {
            docId: doc.id,
            baseVersionId: data.doc.headVersionId,
            ops: [{ op: "set_cells", sheet: { index: 0 }, range: "A2:B2", values: [["Q1", "100"]] }],
          },
        });
        expect(opRes.ok, `sheet_apply_ops with { index: 0 } failed: ${JSON.stringify(opRes)}`).toBe(true);

        // Read again and test { name: "Sheet1" }
        const read2 = invokeRegisteredTool(srv.store, { tool: "read_doc", botId, threadId, args: { docId: doc.id } });
        const head2 = (read2.data as { doc: { headVersionId: string | null } }).doc.headVersionId;
        const opRes2 = invokeRegisteredTool(srv.store, {
          tool: "sheet_apply_ops",
          botId,
          threadId,
          args: {
            docId: doc.id,
            baseVersionId: head2,
            ops: [{ op: "set_cells", sheet: { name: "Sheet1" }, range: "A3:B3", values: [["Q2", "200"]] }],
          },
        });
        expect(opRes2.ok, `sheet_apply_ops with { name } failed: ${JSON.stringify(opRes2)}`).toBe(true);
      }
    }
  });

  it("newly created Slide autosaves without false 409 Conflict after creation/slide-add", async () => {
    const createRes = await fetch(`${srv.baseUrl}/api/docs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "新建演示文稿", kind: "slide" }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { ok: boolean; doc: DocItem & { docRev?: number } };
    expect(created.ok).toBe(true);
    expect(created.doc.content.length).toBeGreaterThan(0);

    // Add a slide and autosave with matching baseFingerprint
    const deck0 = parseDeck(created.doc.content).deck;
    const added = applySlideOps(deck0, [{ op: "add_slide", title: "第二页" }]);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const deck1Text = serializeDeck(added.deck);

    // Simulate client that mounted from slim doc (baseFingerprint of "") -> must NOT 409
    const slimAutosave = await fetch(`${srv.baseUrl}/api/docs/${created.doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: deck1Text, baseFingerprint: docContentFingerprint("") }),
    });
    expect(slimAutosave.status).toBe(200);

    // Subsequent edit with matching baseFingerprint -> 200
    const added2 = applySlideOps(added.deck, [{ op: "add_slide", title: "第三页" }]);
    expect(added2.ok).toBe(true);
    if (!added2.ok) return;
    const deck2Text = serializeDeck(added2.deck);
    const normalAutosave = await fetch(`${srv.baseUrl}/api/docs/${created.doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: deck2Text, baseFingerprint: docContentFingerprint(deck1Text) }),
    });
    expect(normalAutosave.status).toBe(200);

    // Genuine stale non-empty baseFingerprint still returns 409 DIFF_STALE
    const staleRes = await fetch(`${srv.baseUrl}/api/docs/${created.doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: deck1Text, baseFingerprint: "fp_stale_other_device" }),
    });
    expect(staleRes.status).toBe(409);
  });

  it("model reference pricing is calibrated for fable, opus-5/4-5, older opus, gpt-6/astra, and gemini-4 family", () => {
    // 100k in + 20k out
    expect(estimateCostUsd("claude-fable", 100_000, 20_000)).toBeCloseTo(3.0, 6);
    expect(estimateCostUsd("claude-opus-5", 100_000, 20_000)).toBeCloseTo(0.8, 6);
    expect(estimateCostUsd("claude-opus-5-5", 100_000, 20_000)).toBeCloseTo(0.8, 6);
    expect(estimateCostUsd("claude-opus-4-5", 100_000, 20_000)).toBeCloseTo(0.8, 6);
    expect(estimateCostUsd("claude-opus-4", 100_000, 20_000)).toBeCloseTo(3.0, 6);
    expect(estimateCostUsd("gpt-6", 100_000, 20_000)).toBeCloseTo(2.0, 6);
    expect(estimateCostUsd("astra-1", 100_000, 20_000)).toBeCloseTo(2.0, 6);
    expect(estimateCostUsd("gemini-4-carbon", 100_000, 20_000)).toBeCloseTo(0.55, 6);
    expect(estimateCostUsd("gemini-4-argon", 100_000, 20_000)).toBeCloseTo(0.44, 6);
    expect(estimateCostUsd("gemini-4-neon", 100_000, 20_000)).toBeCloseTo(0.325, 6);
  });
});
