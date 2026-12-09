import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Strip the live app's bridge credentials / identity before any test module loads.
    setupFiles: ["./test/isolate-env.ts"],
  },
});
