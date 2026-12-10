import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { docContentFingerprint } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

/**
 * Astra closing #2 (server half): an explicit save carries the fingerprint of the server text it was edited from.
 * A save whose base is no longer the stored text is refused (409 DIFF_STALE) and writes nothing, so a client that
 * has not merged a remote update can never overwrite it.
 */
let dir: string;
let srv: RunningThreePaceServer;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-base-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dir });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const patch = (id: string, body: Record<string, unknown>) =>
  fetch(`${srv.baseUrl}/api/docs/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("PATCH /api/docs/:id · base fingerprint guard", () => {
  it("fingerprint is stable and content-sensitive", () => {
    expect(docContentFingerprint("abc")).toBe(docContentFingerprint("abc"));
    expect(docContentFingerprint("abc")).not.toBe(docContentFingerprint("abd"));
    expect(docContentFingerprint("")).toMatch(/^[0-9a-f]+:0$/);
  });

  it("matching base → saved; stale base → 409 DIFF_STALE and the remote text survives", async () => {
    const doc = handleAssetAndStudioMutations(srv.store).createDoc({ title: "t", kind: "doc", content: "v1" }).doc;
    const ok = await patch(doc.id, { content: "v2-mobile", baseFingerprint: docContentFingerprint("v1") });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as { ok: boolean; doc: { content: string; updatedAt: number } };
    expect(okBody.ok).toBe(true);
    expect(okBody.doc.content).toBe("v2-mobile");

    // a remote update lands
    await patch(doc.id, { content: "v3-remote" });
    // the phone saves again from its old base v2-mobile → refused
    const stale = await patch(doc.id, { content: "v4-mobile", baseFingerprint: docContentFingerprint("v2-mobile") });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(srv.store.getSnapshotReadOnly().docs.find((d) => d.id === doc.id)!.content).toBe("v3-remote");
  });
});
