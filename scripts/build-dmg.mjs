import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
const VERSION = String(rootPkg.version || "1.0.0").trim();
const ARCH = process.env.TARGET_ARCH || process.arch;

if (ARCH !== "arm64" && ARCH !== "x64") {
  throw new Error(`Unsupported macOS architecture: ${ARCH}. Expected "arm64" or "x64".`);
}

const electronAppSrc = path.join(
  REPO_ROOT,
  "packages/desktop/node_modules/electron/dist/Electron.app",
);

if (!fs.existsSync(electronAppSrc)) {
  throw new Error(`Electron.app not found at ${electronAppSrc}. Run pnpm install first.`);
}

const icnsSrc = path.join(REPO_ROOT, "packages/desktop/assets/AppIcon.icns");
if (!fs.existsSync(icnsSrc)) {
  throw new Error(`AppIcon.icns not found at ${icnsSrc}.`);
}

const DIST_DIR = path.join(REPO_ROOT, "dist-release");
const DMG_ROOT = path.join(DIST_DIR, "dmg-root");
const APP_DEST = path.join(DMG_ROOT, "3pace.app");
const DMG_NAME = `3pace-v${VERSION}-mac-${ARCH}.dmg`;
const DMG_PATH = path.join(DIST_DIR, DMG_NAME);
const CHECKSUM_PATH = path.join(DIST_DIR, "SHA256SUMS.txt");

// 1. Prepare clean staging directory and copy Electron.app -> dmg-root/3pace.app
fs.mkdirSync(DIST_DIR, { recursive: true });
fs.rmSync(DMG_ROOT, { recursive: true, force: true });
fs.mkdirSync(DMG_ROOT, { recursive: true });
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
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${val}`, plistPath], {
      stdio: "ignore",
    });
  } catch {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Add :${key} string ${val}`, plistPath]);
  }
};
plistSet("CFBundleDisplayName", "3pace");
plistSet("CFBundleName", "3pace");
plistSet("CFBundleExecutable", "3pace");
plistSet("CFBundleIdentifier", "io.3pace.desktop");
plistSet("CFBundleShortVersionString", VERSION);
plistSet("CFBundleVersion", VERSION);
plistSet("CFBundleIconFile", "AppIcon");

// 4. Copy official 3pace AppIcon.icns into Contents/Resources/AppIcon.icns
const icnsDest = path.join(APP_DEST, "Contents/Resources/AppIcon.icns");
fs.copyFileSync(icnsSrc, icnsDest);
fs.rmSync(path.join(APP_DEST, "Contents/Resources/electron.icns"), { force: true });

// 5. Write thin production bootstrap app inside Contents/Resources/app/
const appDir = path.join(APP_DEST, "Contents/Resources/app");
fs.rmSync(path.join(APP_DEST, "Contents/Resources/default_app.asar"), { force: true });
fs.mkdirSync(appDir, { recursive: true });
fs.writeFileSync(
  path.join(appDir, "package.json"),
  JSON.stringify({ name: "3pace", version: VERSION, type: "module", main: "boot.mjs" }, null, 2) +
    "\n",
);
fs.writeFileSync(
  path.join(appDir, "boot.mjs"),
  `process.env.THREE_PACE_PROD = "1";\nimport ${JSON.stringify(
    path.join(REPO_ROOT, "packages/desktop/electron/main.mjs"),
  )};\n`,
);

// 6. Ad-hoc sign the app bundle
execFileSync("codesign", ["--force", "--deep", "--sign", "-", APP_DEST], { stdio: "inherit" });

// 7. Create /Applications symlink inside dmg-root for drag-and-drop installation
const appsLink = path.join(DMG_ROOT, "Applications");
fs.rmSync(appsLink, { force: true });
fs.symlinkSync("/Applications", appsLink);

// 8. Package compressed UDZO .dmg via hdiutil, then clean staging directory (avoids dangling /Applications symlink)
fs.rmSync(DMG_PATH, { force: true });
try {
  execFileSync(
    "hdiutil",
    [
      "create",
      "-volname",
      "3pace",
      "-srcfolder",
      DMG_ROOT,
      "-ov",
      "-format",
      "UDZO",
      DMG_PATH,
    ],
    { stdio: "inherit" },
  );
} finally {
  fs.rmSync(DMG_ROOT, { recursive: true, force: true });
}

// 9. Compute SHA-256 checksum and write dist-release/SHA256SUMS.txt
const sha256 = await new Promise((resolve, reject) => {
  const hash = crypto.createHash("sha256");
  const stream = fs.createReadStream(DMG_PATH);
  stream.on("data", (chunk) => hash.update(chunk));
  stream.on("end", () => resolve(hash.digest("hex")));
  stream.on("error", reject);
});

const entry = `${sha256}  ${DMG_NAME}\n`;
fs.writeFileSync(CHECKSUM_PATH, entry, "utf8");

console.log(`[build-dmg] Built ${DMG_PATH}`);
console.log(`[build-dmg] SHA-256: ${sha256}`);
console.log(`[build-dmg] Wrote checksums to ${CHECKSUM_PATH}`);
