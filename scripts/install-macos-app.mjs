import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const APP_DEST = "/Applications/3pace.app";

const electronAppSrc = path.join(
  REPO_ROOT,
  "packages/desktop/node_modules/electron/dist/Electron.app",
);

if (!fs.existsSync(electronAppSrc)) {
  throw new Error(`Electron.app not found at ${electronAppSrc}. Run pnpm install first.`);
}

// 1. Copy Electron.app -> /Applications/3pace.app
fs.rmSync(APP_DEST, { recursive: true, force: true });
execFileSync("cp", ["-R", electronAppSrc, APP_DEST], { stdio: "inherit" });

// 2. Rename binary Electron -> 3pace
const macosDir = path.join(APP_DEST, "Contents/MacOS");
const oldBin = path.join(macosDir, "Electron");
const newBin = path.join(macosDir, "3pace");
if (fs.existsSync(oldBin)) fs.renameSync(oldBin, newBin);

// 3. Patch Info.plist
const plistPath = path.join(APP_DEST, "Contents/Info.plist");
const plistSet = (key, val) => {
  try {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${val}`, plistPath], { stdio: "ignore" });
  } catch {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Add :${key} string ${val}`, plistPath]);
  }
};
plistSet("CFBundleDisplayName", "3pace");
plistSet("CFBundleName", "3pace");
plistSet("CFBundleExecutable", "3pace");
plistSet("CFBundleIdentifier", "io.3pace.desktop");
plistSet("CFBundleShortVersionString", "0.1.0");
plistSet("CFBundleVersion", "1");
plistSet("CFBundleIconFile", "AppIcon");

// 4. Copy official 3pace AppIcon.icns into Contents/Resources/AppIcon.icns
const icnsSrc = path.join(REPO_ROOT, "packages/desktop/assets/AppIcon.icns");
const icnsDest = path.join(APP_DEST, "Contents/Resources/AppIcon.icns");
if (!fs.existsSync(icnsSrc)) {
  throw new Error(`AppIcon.icns not found at ${icnsSrc}.`);
}
fs.copyFileSync(icnsSrc, icnsDest);
fs.rmSync(path.join(APP_DEST, "Contents/Resources/electron.icns"), { force: true });

// 5. Write thin production bootstrap app inside Contents/Resources/app/
const appDir = path.join(APP_DEST, "Contents/Resources/app");
fs.rmSync(path.join(APP_DEST, "Contents/Resources/default_app.asar"), { force: true });
fs.mkdirSync(appDir, { recursive: true });
fs.writeFileSync(
  path.join(appDir, "package.json"),
  JSON.stringify({ name: "3pace", version: "0.1.0", type: "module", main: "boot.mjs" }, null, 2) + "\n",
);
fs.writeFileSync(
  path.join(appDir, "boot.mjs"),
  `process.env.THREE_PACE_PROD = "1";\nimport ${JSON.stringify(path.join(REPO_ROOT, "packages/desktop/electron/main.mjs"))};\n`,
);

// 6. Ad-hoc sign and touch bundle so macOS Finder/Dock refreshes the icon cleanly
execFileSync("codesign", ["--force", "--deep", "--sign", "-", APP_DEST], { stdio: "inherit" });
execFileSync("touch", [APP_DEST], { stdio: "inherit" });
console.log(`[install-macos-app] Installed ${APP_DEST} cleanly.`);
