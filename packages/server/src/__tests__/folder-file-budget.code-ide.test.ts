import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

/** ⇧⌘F search budget: the server refuses over-budget / binary files BEFORE reading or sending their content. */
describe("code-ide GET /api/folders/:id/file maxBytes budget", () => {
  let dataDir: string;
  let workDir: string;
  let srv: RunningThreePaceServer;
  let folderId: string;
  const prevTestMode = process.env.THREE_PACE_TEST_MODE;
  const prevDisableAutoResume = process.env.THREE_PACE_DISABLE_AUTO_RESUME;

  async function get(route: string): Promise<{ status: number; body: Record<string, unknown>; bytes: number }> {
    const res = await fetch(`${srv.baseUrl}${route}`);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, bytes: Buffer.byteLength(text) };
  }
  const fileUrl = (rel: string, extra = "") => `/api/folders/${folderId}/file?path=${encodeURIComponent(rel)}${extra}`;

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-budget-data-"));
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-budget-work-"));
    fs.writeFileSync(path.join(workDir, "small.ts"), "const foo = 1;\n");
    fs.writeFileSync(path.join(workDir, "big.txt"), `foo${"x".repeat(200_000)}`);
    fs.writeFileSync(path.join(workDir, "blob.dat"), Buffer.concat([Buffer.from("foo"), Buffer.alloc(4, 0), Buffer.alloc(100_000, 65)]));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    const res = await fetch(`${srv.baseUrl}/api/folders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "BudgetWork", rootPath: workDir }),
    });
    folderId = ((await res.json()) as { folder: { id: string } }).folder.id;
  });

  afterAll(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
    if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    if (prevDisableAutoResume === undefined) delete process.env.THREE_PACE_DISABLE_AUTO_RESUME;
    else process.env.THREE_PACE_DISABLE_AUTO_RESUME = prevDisableAutoResume;
  });

  it("returns content plus byte size for an in-budget file", async () => {
    const r = await get(fileUrl("small.ts", "&maxBytes=1024"));
    expect(r.status).toBe(200);
    expect(r.body.content).toBe("const foo = 1;\n");
    expect(r.body.size).toBe(15);
  });

  it("refuses an over-budget file with 413 and never sends its content", async () => {
    const r = await get(fileUrl("big.txt", "&maxBytes=1024"));
    expect(r.status).toBe(413);
    expect(r.body.skipped).toBe("tooLarge");
    expect(r.body.size).toBe(200_003);
    expect(r.body.content).toBeUndefined();
    expect(r.bytes).toBeLessThan(1024);
  });

  it("refuses a binary file with 415 and never sends its content", async () => {
    const r = await get(fileUrl("blob.dat", "&maxBytes=1000000"));
    expect(r.status).toBe(415);
    expect(r.body.skipped).toBe("binary");
    expect(r.body.content).toBeUndefined();
    expect(r.bytes).toBeLessThan(1024);
  });

  it("round 2: an extensionless file whose NUL sits after the first 8 KiB is still 415, content never sent", async () => {
    fs.writeFileSync(path.join(workDir, "LATEBIN"), Buffer.concat([Buffer.alloc(9_000, 0x61), Buffer.from([0]), Buffer.alloc(50, 0x62)]));
    const r = await get(fileUrl("LATEBIN", "&maxBytes=50000"));
    expect(r.status).toBe(415);
    expect(r.body.content).toBeUndefined();
    expect(r.bytes).toBeLessThan(1024);
  });

  it("rejects a malformed maxBytes", async () => {
    expect((await get(fileUrl("small.ts", "&maxBytes=abc"))).status).toBe(400);
  });

  it("keeps the legacy (no maxBytes) behaviour unchanged", async () => {
    const r = await get(fileUrl("big.txt"));
    expect(r.status).toBe(200);
    expect((r.body.content as string).length).toBe(200_003);
  });

  it("exposes file byte size in the tree so the client can skip without a request", async () => {
    const r = await get(`/api/folders/${folderId}/tree`);
    const tree = r.body.tree as Array<{ relativePath: string; size?: number }>;
    expect(tree.find((n) => n.relativePath === "big.txt")?.size).toBe(200_003);
    expect(tree.find((n) => n.relativePath === "small.ts")?.size).toBe(15);
  });
});
