import { describe, expect, it } from "vitest";

describe("test environment isolation", () => {
  it("never exposes the live app's bridge / session credentials to tests", () => {
    for (const key of ["THREE_PACE_ELECTRON_BRIDGE_URL", "THREE_PACE_ELECTRON_BRIDGE_TOKEN", "THREE_PACE_PROD", "THREEPACE_MCP_SESSION_TOKEN"]) {
      expect(process.env[key]).toBeUndefined();
    }
  });
});
