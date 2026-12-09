/**
 * Global test isolation (loaded before every test file).
 * Test runs started from inside a 3pace bot session inherit the live app's bridge credentials and session
 * identity. Without this, tests that drive the browser / OS bridge would talk to the REAL running app.
 */
const LIVE_APP_ENV = [
  "THREE_PACE_ELECTRON_BRIDGE_URL",
  "THREE_PACE_ELECTRON_BRIDGE_TOKEN",
  "THREE_PACE_PROD",
  "THREE_PACE_DATA_DIR",
  "THREEPACE_SERVER_URL",
  "THREEPACE_THREAD_ID",
  "THREEPACE_BOT_ID",
  "THREEPACE_MCP_SESSION_TOKEN",
  "THREEPACE_MCP_CONFIG_PATH",
];
for (const key of LIVE_APP_ENV) delete process.env[key];
