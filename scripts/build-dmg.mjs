import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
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

const desktopDistSrc = path.join(REPO_ROOT, "packages/desktop/dist");
if (!fs.existsSync(path.join(desktopDistSrc, "index.html"))) {
  throw new Error(`Desktop build not found at ${desktopDistSrc}. Run pnpm build first.`);
}

const icnsSrc = path.join(REPO_ROOT, "packages/desktop/assets/AppIcon.icns");
if (!fs.existsSync(icnsSrc)) {
  throw new Error(`AppIcon.icns not found at ${icnsSrc}.`);
}

function loadEsbuild() {
  const rootReq = createRequire(path.join(REPO_ROOT, "package.json"));
  try {
    return rootReq("esbuild");
  } catch {
    const tsxPkgPath = rootReq.resolve("tsx/package.json");
    const tsxReq = createRequire(tsxPkgPath);
    return tsxReq("esbuild");
  }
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

// 5. Assemble self-contained production app inside Contents/Resources/app/
const appDir = path.join(APP_DEST, "Contents/Resources/app");
fs.rmSync(path.join(APP_DEST, "Contents/Resources/default_app.asar"), { force: true });
fs.mkdirSync(appDir, { recursive: true });

// Copy desktop frontend build, electron main/preload scripts, and package metadata
const copyIntoApp = (relPath) => {
  const src = path.join(REPO_ROOT, relPath);
  const dest = path.join(appDir, relPath);
  if (!fs.existsSync(src)) {
    throw new Error(`Required build asset missing: ${src}`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, dereference: true });
};

copyIntoApp("packages/desktop/dist");
copyIntoApp("packages/desktop/electron");
copyIntoApp("packages/desktop/package.json");
copyIntoApp("packages/server/package.json");
copyIntoApp("packages/shared/package.json");

// Provide package version at Contents/Resources/app/packages/package.json for server updater version lookup
fs.writeFileSync(
  path.join(appDir, "packages/package.json"),
  JSON.stringify({ name: "3pace-packages", version: VERSION, type: "module" }, null, 2) + "\n",
);

// Bundle @3pace/server CLI into a single self-contained ESM file at packages/server/dist/server-bundle.mjs
// so relative paths inside server (../../desktop/dist, ../../package.json, ../../../../dist-native/...) match cleanly
const serverBundleOut = path.join(appDir, "packages/server/dist/server-bundle.mjs");
fs.mkdirSync(path.dirname(serverBundleOut), { recursive: true });
const esbuild = loadEsbuild();
await esbuild.build({
  entryPoints: [path.join(REPO_ROOT, "packages/server/src/cli.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: serverBundleOut,
  external: ["node:*", "@number0/iroh", "@number0/iroh-*"],
  banner: {
    js: 'import { createRequire as __bundleCreateRequire } from "node:module"; const require = __bundleCreateRequire(import.meta.url);',
  },
});

// Copy native @number0/iroh (+ platform binary) into Contents/Resources/app/node_modules/@number0
const irohDestDir = path.join(appDir, "node_modules/@number0");
let copiedIroh = false;
try {
  const serverReq = createRequire(path.join(REPO_ROOT, "packages/server/package.json"));
  const irohPkgPath = serverReq.resolve("@number0/iroh/package.json");
  const irohDir = path.dirname(irohPkgPath);
  const irohScopeDir = path.dirname(irohDir); // .../@number0
  fs.mkdirSync(irohDestDir, { recursive: true });
  fs.cpSync(irohDir, path.join(irohDestDir, "iroh"), { recursive: true, dereference: true });
  // Copy matching platform binary (e.g. @number0/iroh-darwin-arm64 or @number0/iroh-darwin-x64)
  const platPkgName = `iroh-darwin-${TARGET_ARCH}`;
  const candidatePlatDirs = [
    path.join(irohScopeDir, platPkgName),
    path.resolve(irohDir, "..", platPkgName),
    path.resolve(irohDir, "../../..", `@number0+${platPkgName}*`, "node_modules/@number0", platPkgName),
  ];
  // Also search node_modules/.pnpm for the exact platform binary
  const pnpmDir = path.join(REPO_ROOT, "node_modules/.pnpm");
  if (fs.existsSync(pnpmDir)) {
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (entry.startsWith(`@number0+${platPkgName}@`)) {
        candidatePlatDirs.unshift(path.join(pnpmDir, entry, "node_modules/@number0", platPkgName));
      }
    }
  }
  for (const cand of candidatePlatDirs) {
    if (fs.existsSync(cand)) {
      fs.cpSync(cand, path.join(irohDestDir, platPkgName), { recursive: true, dereference: true });
      break;
    }
  }
  copiedIroh = true;
} catch {
  // Fallback to dist-native if present
}
if (!copiedIroh) {
  const nativeIrohSrc = path.join(REPO_ROOT, "dist-native/p2p/node_modules/@number0");
  if (fs.existsSync(nativeIrohSrc)) {
    fs.mkdirSync(irohDestDir, { recursive: true });
    fs.cpSync(nativeIrohSrc, irohDestDir, { recursive: true, dereference: true });
  }
}

fs.writeFileSync(
  path.join(appDir, "package.json"),
  JSON.stringify({ name: "3pace", version: VERSION, type: "module", main: "boot.mjs" }, null, 2) +
    "\n",
);
fs.writeFileSync(
  path.join(appDir, "boot.mjs"),
  `process.env.THREE_PACE_PROD = "1";\nimport "./packages/desktop/electron/main.mjs";\n`,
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
