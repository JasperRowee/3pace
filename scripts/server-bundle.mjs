/**
 * Server bundling shared by the DMG build and its tests. The server is ONE self-contained ESM file plus the worker
 * entries it starts at runtime, emitted next to it:
 *   server-bundle.mjs        — packages/server/src/cli.ts
 *   xlsx-import-worker.mjs   — the terminable XLSX import task (untrusted workbooks never parse on the main thread)
 * Every artifact uses the same esbuild options, so a worker resolves exactly as it does in the packaged app.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export function loadEsbuild(repoRoot) {
  const rootReq = createRequire(path.join(repoRoot, "package.json"));
  try {
    return rootReq("esbuild");
  } catch {
    const tsxReq = createRequire(rootReq.resolve("tsx/package.json"));
    return tsxReq("esbuild");
  }
}

const SERVER_BUNDLE_OPTIONS = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  external: ["node:*", "@number0/iroh", "@number0/iroh-*"],
  banner: {
    js: 'import { createRequire as __bundleCreateRequire } from "node:module"; const require = __bundleCreateRequire(import.meta.url);',
  },
  logLevel: "silent",
};

/** Worker entries the server starts by file name next to its own bundle. */
export const SERVER_WORKERS = [{ name: "xlsx-import-worker.mjs", source: "packages/server/src/runtime/sheet/xlsx-import-worker.ts" }];

/** One module with the server bundle options (used for every artifact, and by tests for probes). */
export async function bundleServerModule({ repoRoot, entry, outfile, esbuild = loadEsbuild(repoRoot) }) {
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  await esbuild.build({ ...SERVER_BUNDLE_OPTIONS, entryPoints: [entry], outfile });
}

/** server-bundle.mjs + every worker entry into `outDir`; throws when an artifact is missing afterwards. */
export async function bundleServer({ repoRoot, outDir, esbuild = loadEsbuild(repoRoot) }) {
  const server = path.join(outDir, "server-bundle.mjs");
  await bundleServerModule({ repoRoot, esbuild, entry: path.join(repoRoot, "packages/server/src/cli.ts"), outfile: server });
  const out = { server };
  for (const w of SERVER_WORKERS) {
    const file = path.join(outDir, w.name);
    await bundleServerModule({ repoRoot, esbuild, entry: path.join(repoRoot, w.source), outfile: file });
    if (!fs.existsSync(file)) throw new Error(`Required server worker missing after bundling: ${file}`);
    out[w.name === "xlsx-import-worker.mjs" ? "xlsxWorker" : w.name] = file;
  }
  const challengesSrc = path.join(repoRoot, "packages/server/assets/arena-challenges");
  if (fs.existsSync(challengesSrc)) {
    fs.cpSync(challengesSrc, path.join(outDir, "arena-challenges"), { recursive: true });
  }
  return out;
}
