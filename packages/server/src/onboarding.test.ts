import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

describe("first run", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  let demo: string | undefined;

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    demo = process.env.THREE_PACE_DEMO_SEED;
    delete process.env.THREE_PACE_DEMO_SEED;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-onboarding-test-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (demo !== undefined) process.env.THREE_PACE_DEMO_SEED = demo;
  });

  const post = (pathname: string, body: unknown) =>
    fetch(`${srv.baseUrl}${pathname}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const snapshot = async () => (await (await fetch(`${srv.baseUrl}/api/bootstrap`)).json()) as AppBootstrapSnapshot;

  it("starts empty and not set up", async () => {
    const snap = await snapshot();
    expect(snap.me.onboardedAt ?? null).toBeNull();
    expect(snap.bots).toHaveLength(0);
    expect(snap.threads).toHaveLength(0);
    expect(snap.friends).toHaveLength(0);
    expect(snap.needsYou).toHaveLength(0);
  });

  it("names you, creates your assistant and pins its chat", async () => {
    const res = await post("/api/onboarding", { myName: "Jasper", assistant: { name: "Celine", avatarShape: "blob", avatarColor: "pink" } });
    expect(res.status).toBe(200);
    const snap = await snapshot();
    expect(snap.me.name).toBe("Jasper");
    expect(snap.me.onboardedAt).toBeTypeOf("number");
    const assistant = snap.bots.find((b) => b.id === snap.me.assistantBotId);
    expect(assistant?.name).toBe("Celine");
    expect(assistant?.avatarShape).toBe("blob");
    const thread = snap.threads.find((t) => t.id === assistant?.dmThreadId);
    expect(thread?.pinned).toBe(true);
  });

  it("refuses a second setup and a setup without names", async () => {
    expect((await post("/api/onboarding", { myName: "", assistant: { name: "x" } })).status).toBe(400);
    await post("/api/onboarding", { myName: "Jasper", assistant: { name: "Celine" } });
    expect((await post("/api/onboarding", { myName: "Other", assistant: { name: "Y" } })).status).toBe(400);
    expect((await snapshot()).bots).toHaveLength(1);
  });

  it("draws a bot's mascot as SVG for the phone", async () => {
    const res = await fetch(`${srv.baseUrl}/api/avatar.svg?seed=celine&shape=blob&color=magenta&size=64`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    const svg = await res.text();
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('viewBox="0 0 64 64"');
  });
});
