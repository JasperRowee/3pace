#!/usr/bin/env node
/**
 * Build and install standalone `/Applications/3pace Dev.app` (Dev Cockpit mode):
 * - Separate Bundle ID (`com.threepace.dev`) & window name (`3pace Dev`)
 * - Separate server port (`19310`) & dataDir (`~/.3pace-dev`) via `Resources/dev-mode.flag`
 * - Runs completely side-by-side with `/Applications/3pace.app` (port `19300`, `~/.3pace`)
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE_APP = path.join(REPO_ROOT, "dist-release", "dmg-root", "3pace.app");
const TARGET_APP = "/Applications/3pace Dev.app";

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: "inherit", cwd: REPO_ROOT, ...opts });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function detectSigningIdentity() {
  if (process.env.THREE_PACE_CODESIGN_IDENTITY) {
    return process.env.THREE_PACE_CODESIGN_IDENTITY.trim();
  }
  try {
    const out = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
    });
    const match = out.match(/"(Developer ID Application: [^"]+)"/);
    if (match?.[1]) return match[1];
  } catch {
    // fallback to ad-hoc
  }
  return "-";
}

async function main() {
  if (process.env.THREE_PACE_DEV_SKIP_BUILD !== "1") {
    console.log("[build-dev-app] Building fresh 3pace bundle...");
    run("node", ["scripts/build-dmg.mjs"], {
      env: { ...process.env, THREE_PACE_SKIP_NOTARIZE: "1" },
    });
  }

  if (!fs.existsSync(SOURCE_APP)) {
    throw new Error(`Built source app not found at ${SOURCE_APP}`);
  }

  console.log("[build-dev-app] Stopping any running 3pace Dev instance...");
  spawnSync("osascript", ["-e", 'tell application "3pace Dev" to quit'], { stdio: "ignore" });
  spawnSync("pkill", ["-f", "/Applications/3pace Dev.app"], { stdio: "ignore" });

  console.log(`[build-dev-app] Installing ${TARGET_APP}...`);
  fs.rmSync(TARGET_APP, { recursive: true, force: true });
  run("ditto", [SOURCE_APP, TARGET_APP]);

  // Patch Info.plist for independent Bundle ID & App Name
  const plistPath = path.join(TARGET_APP, "Contents", "Info.plist");
  run("plutil", ["-replace", "CFBundleName", "-string", "3pace Dev", plistPath]);
  run("plutil", ["-replace", "CFBundleDisplayName", "-string", "3pace Dev", plistPath]);
  run("plutil", ["-replace", "CFBundleIdentifier", "-string", "com.threepace.dev", plistPath]);

  // Drop dev-mode.flag so electron/main.mjs activates Dev Cockpit mode (port 19310, ~/.3pace-dev)
  const flagPath = path.join(TARGET_APP, "Contents", "Resources", "dev-mode.flag");
  fs.writeFileSync(flagPath, "1\n", "utf8");

  // Re-sign outer app bundle after Info.plist & Resources modification
  const identity = detectSigningIdentity();
  const entitlements = path.join(REPO_ROOT, "scripts", "entitlements.mac.plist");
  const signArgs = ["--force", "--sign", identity];
  if (identity !== "-" && fs.existsSync(entitlements)) {
    signArgs.push("--options", "runtime", "--entitlements", entitlements);
  }
  signArgs.push(TARGET_APP);
  console.log(`[build-dev-app] Signing ${TARGET_APP} with ${identity}...`);
  run("codesign", signArgs);

  spawnSync("xattr", ["-dr", "com.apple.quarantine", TARGET_APP], { stdio: "ignore" });
  spawnSync(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    ["-f", TARGET_APP],
    { stdio: "ignore" },
  );
  run("touch", [TARGET_APP]);

  console.log(`[build-dev-app] Installed ${TARGET_APP} successfully.`);
}

main().catch((err) => {
  console.error("[build-dev-app] FAILED:", err);
  process.exit(1);
});
