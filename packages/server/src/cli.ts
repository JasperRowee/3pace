import { SERVER_PORT } from "@3pace/shared";
import { startThreePaceServer } from "./index.ts";

async function main(): Promise<void> {
  const port = Number(process.env.PORT || SERVER_PORT);
  const host = process.env.HOST || "0.0.0.0";
  const dataDir = process.env.THREE_PACE_DATA_DIR?.trim() || undefined;
  const running = await startThreePaceServer({ port, host, ...(dataDir ? { dataDir } : {}) });
  console.log(`[@3pace/server] listening on ${running.baseUrl} (SQLite WAL: ${running.store.dbPath})`);

  // Open SSE streams and the P2P endpoint can keep close() waiting forever, which left the server running after
  // the app quit. Give it a moment, then go regardless.
  const shutdown = async () => {
    setTimeout(() => process.exit(0), 1500).unref();
    await running.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
