import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ServerEvent } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";

const servers: RunningThreePaceServer[] = [];
const tempDirs: string[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  for (const srv of servers.splice(0)) await srv.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function readSse(url: string, until: (events: ServerEvent[]) => boolean, act: () => Promise<void>): Promise<ServerEvent[]> {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "text/event-stream" } });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: ServerEvent[] = [];
  let buf = "";
  let acted = false;
  const deadline = Date.now() + 5000;
  try {
    while (Date.now() < deadline) {
      if (!acted) {
        acted = true;
        await act();
      }
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          try {
            events.push(JSON.parse(line.slice(5).trim()) as ServerEvent);
          } catch {
            // ignore non-JSON frames
          }
        }
      }
      if (until(events)) break;
    }
  } finally {
    ctrl.abort();
  }
  return events;
}

describe("Incremental doc SSE events", () => {
  it("emits doc_changed / doc_trashed / doc_restored after snapshot_updated with strictly increasing docSeq", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-sse-"));
    tempDirs.push(dataDir);
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
    servers.push(srv);
    const base = `http://127.0.0.1:${srv.port}`;
    const created = await (
      await fetch(`${base}/api/docs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "SSE", kind: "doc", content: "v1" }),
      })
    ).json();
    const docId = created.doc.id as string;

    const events = await readSse(
      `${base}/api/events`,
      (evts) => evts.some((e) => e.type === "doc_restored"),
      async () => {
        await fetch(`${base}/api/docs/${docId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "v2 secret body" }),
        });
        await fetch(`${base}/api/docs/${docId}`, { method: "DELETE" });
        await fetch(`${base}/api/trash/${docId}/restore`, { method: "POST" });
      },
    );

    const changedIdx = events.findIndex((e) => e.type === "doc_changed" && e.docId === docId);
    expect(changedIdx).toBeGreaterThan(0);
    const snapIdx = events.findIndex((e) => e.type === "snapshot_updated" && e.reason === "doc_patched");
    expect(snapIdx).toBeGreaterThanOrEqual(0);
    expect(snapIdx).toBeLessThan(changedIdx);
    const changed = events[changedIdx] as Extract<ServerEvent, { type: "doc_changed" }>;
    expect(changed.changed).toContain("body");
    expect(JSON.stringify(changed)).not.toContain("secret body");
    expect(events.find((e) => e.type === "doc_trashed")).toMatchObject({ docIds: [docId] });
    expect(events.find((e) => e.type === "doc_restored")).toMatchObject({ docIds: [docId] });

    const seqs = events
      .filter((e): e is Extract<ServerEvent, { docSeq: number }> => "docSeq" in e)
      .map((e) => e.docSeq);
    expect(seqs.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < seqs.length; i += 1) expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
  });
});
