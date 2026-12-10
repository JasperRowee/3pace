import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chromeKeychainArgs } from "../runtime/live-browser.ts";

/**
 * Root cause of `v033-upgrade` CDP navigate 400 under an isolated HOME: without a login keychain, Chrome blocks its
 * first http(s) navigation on "Chrome Safe Storage" and Page.navigate never answers. The mock keychain is used ONLY
 * when the real one is absent (a real profile's cookies stay encrypted with the real keychain).
 */
describe("chromeKeychainArgs", () => {
  it("isolated HOME without a login keychain → mock keychain + basic password store (macOS)", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kc-home-"));
    expect(chromeKeychainArgs({ home, platform: "darwin" })).toEqual(["--use-mock-keychain", "--password-store=basic"]);
  });

  it("real HOME with a login keychain → untouched", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kc-home-"));
    fs.mkdirSync(path.join(home, "Library", "Keychains"), { recursive: true });
    fs.writeFileSync(path.join(home, "Library", "Keychains", "login.keychain-db"), "");
    expect(chromeKeychainArgs({ home, platform: "darwin" })).toEqual([]);
  });

  it("non-macOS → untouched", () => {
    expect(chromeKeychainArgs({ home: "/nonexistent", platform: "linux" })).toEqual([]);
  });
});
