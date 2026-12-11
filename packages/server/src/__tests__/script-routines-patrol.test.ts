import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { matchesScriptSchedule } from "../runtime/scheduler.ts";
import {
  createScriptRoutine,
  listScriptRoutines,
  patchScriptRoutine,
  runScriptRoutine,
} from "../runtime/script-routines.ts";

it("preserves concurrent script results and edits made while a script runs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-script-results-"));
  try {
    const store = new ThreePaceStore(dir);
    createScriptRoutine(store, {
      id: "snapshot", name: "Snapshot", cwd: dir,
      command: 'while [ ! -f release ]; do sleep 0.05; done; echo snapshot',
      timeoutMs: 4000,
    });
    createScriptRoutine(store, { id: "monitor", name: "Monitor", command: "echo monitor" });
    const snapshot = runScriptRoutine(store, "snapshot");
    try {
      await runScriptRoutine(store, "monitor");
      patchScriptRoutine(store, "snapshot", { schedule: "0 18 * * *" });
    } finally {
      fs.writeFileSync(path.join(dir, "release"), "");
      await snapshot;
    }

    expect(listScriptRoutines(store)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "snapshot", schedule: "0 18 * * *", lastExitCode: 0, lastOutputSnippet: "snapshot" }),
      expect.objectContaining({ id: "monitor", lastExitCode: 0, lastOutputSnippet: "monitor" }),
    ]));
    await runScriptRoutine(store, "monitor");
    expect(store.getKv("script_routine_runs")).toEqual(expect.arrayContaining([
      expect.objectContaining({ routineId: "snapshot", exitCode: 0 }),
      expect.objectContaining({ routineId: "monitor", exitCode: 0 }),
    ]));
    expect(store.getKv<unknown[]>("script_routine_runs")).toHaveLength(3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it.each([
  ["2026-12-08T02:00:59Z", [true, false, false, false]],
  ["2026-12-08T10:00:00Z", [false, true, false, false]],
  ["2026-12-08T16:00:00Z", [false, false, false, false]],
  ["2026-12-08T16:01:00Z", [false, false, true, false]],
  ["2026-12-08T16:15:00Z", [false, false, false, true]],
])("matches the Singapore cron configuration at %s", (date, expected) => {
  const configs = ["0 10 * * *", "0 18 * * *", "1 0 * * *", "15,45 * * * *"];
  expect(configs.map(cron => matchesScriptSchedule(cron, new Date(date), "Asia/Singapore").matched)).toEqual(expected);
});
