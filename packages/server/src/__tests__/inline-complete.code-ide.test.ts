import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { describe, expect, it, vi } from "vitest";
// static: module-graph transform happens at collection, not inside the 5s test budget (flaked under full-suite load)
import { startThreePaceServer } from "../index.ts";
import {
  INLINE_COMPLETE_PREFIX_MAX,
  INLINE_COMPLETE_SUFFIX_MAX,
  buildInlineCompletionPrompt,
  cleanInlineCompletion,
  runInlineCompletion,
} from "../runtime/inline-complete.ts";

/**
 * Track 3 closeout #3: Tab ghost completion needs a real, cancellable single-shot completion. The server bounds the
 * context, asks a local bot read-only (no MCP / tools), aborts the model run when the client goes away and returns
 * plain insertable text only.
 */
const BOT = { id: "b1", name: "Coder", model: "m", isRemoteFriendBot: false } as unknown as Bot;

describe("inline completion · prompt and output hygiene", () => {
  it("bounds the context: tail of the prefix, head of the suffix, with the file path / language", () => {
    const p = buildInlineCompletionPrompt({ prefix: "x".repeat(INLINE_COMPLETE_PREFIX_MAX + 500) + "const a = ", suffix: "\n" + "y".repeat(INLINE_COMPLETE_SUFFIX_MAX + 500), path: "src/a.ts", language: "typescript" });
    expect(p).toContain("src/a.ts");
    expect(p).toContain("typescript");
    expect(p).toContain("const a = ");
    expect(p.length).toBeLessThan(INLINE_COMPLETE_PREFIX_MAX + INLINE_COMPLETE_SUFFIX_MAX + 1200);
  });

  it("cleans model output to insertable text: no fences, no echo of the prefix line, bounded, not a repeat of the suffix", () => {
    expect(cleanInlineCompletion("```ts\n1;\n```", { prefix: "const a = ", suffix: "" })).toBe("1;");
    expect(cleanInlineCompletion("const a = 1;", { prefix: "const a = ", suffix: "" })).toBe("1;");
    expect(cleanInlineCompletion("x\n".repeat(50), { prefix: "", suffix: "" })!.split("\n").length).toBeLessThanOrEqual(8);
    expect(cleanInlineCompletion("}", { prefix: "if (a) {", suffix: "}\n" })).toBeNull();
    expect(cleanInlineCompletion("   ", { prefix: "", suffix: "" })).toBeNull();
  });
});

describe("runInlineCompletion · cancellable model call", () => {
  it("runs read-only without MCP and returns cleaned text", async () => {
    const run = vi.fn(async (_opts: Record<string, unknown>) => "```\nreturn 1;\n```");
    const out = await runInlineCompletion({ bot: BOT, prefix: "function f() {\n  ", suffix: "\n}", signal: new AbortController().signal, runPrompt: run });
    expect(out).toEqual({ ok: true, text: "return 1;" });
    expect(run.mock.calls[0]![0]).toMatchObject({ readOnly: true, disableCollabMcp: true });
  });

  it("client abort aborts the model run and yields no text", async () => {
    const ac = new AbortController();
    let runSignal: AbortSignal | undefined;
    const run = vi.fn((opts: { run?: { controller: AbortController } }) => {
      runSignal = opts.run?.controller.signal;
      return new Promise<string>((resolve) => opts.run!.controller.signal.addEventListener("abort", () => resolve("late text")));
    });
    const pending = runInlineCompletion({ bot: BOT, prefix: "a", suffix: "", signal: ac.signal, runPrompt: run as never });
    ac.abort();
    expect(await pending).toEqual({ ok: false, error: "aborted" });
    expect(runSignal?.aborted).toBe(true);
  });

  it("an already-aborted request never calls the model; a remote friend's bot is never run", async () => {
    const run = vi.fn(async () => "x");
    const ac = new AbortController();
    ac.abort();
    expect(await runInlineCompletion({ bot: BOT, prefix: "a", suffix: "", signal: ac.signal, runPrompt: run })).toEqual({ ok: false, error: "aborted" });
    expect(await runInlineCompletion({ bot: { ...BOT, isRemoteFriendBot: true } as Bot, prefix: "a", suffix: "", signal: new AbortController().signal, runPrompt: run })).toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("POST /api/code/inline-complete", () => {
  it("validates input and refuses without a local bot (never runs a model in tests)", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-inline-"));
    const srv = await startThreePaceServer({ port: 0, dataDir: dir });
    try {
      srv.store.mutate("no_bots", (snap) => {
        snap.bots = [];
      });
      const post = (b: object) => fetch(`${srv.baseUrl}/api/code/inline-complete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
      expect((await post({ suffix: "" })).status).toBe(400);
      expect((await post({ prefix: "a", suffix: "" })).status).toBe(404);
    } finally {
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
