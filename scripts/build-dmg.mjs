import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleServer } from "./server-bundle.mjs";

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

// Always build fresh @3pace/desktop Vite bundle before packaging so stale dist/ is never shipped
if (process.env.SKIP_DESKTOP_BUILD !== "1") {
  console.log("[build-dmg] Building fresh @3pace/desktop bundle...");
  execFileSync("pnpm", ["--filter", "@3pace/desktop", "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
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
plistSet("NSMicrophoneUsageDescription", "3pace 需要使用麦克风进行语音输入。");
plistSet(
  "NSSpeechRecognitionUsageDescription",
  "3pace 需要使用 Apple 语音识别将您的语音免费转为文字，无需外部 API。",
);

// 3b. Register macOS "Open With" file types (CFBundleDocumentTypes) and threepace:// URL scheme (CFBundleURLTypes)
const plistCmd = (cmd) => {
  execFileSync("/usr/libexec/PlistBuddy", ["-c", cmd, plistPath], { stdio: "ignore" });
};
try {
  plistCmd("Delete :CFBundleDocumentTypes");
} catch {
  // not present in stock Electron Info.plist
}
plistCmd("Add :CFBundleDocumentTypes array");
plistCmd("Add :CFBundleDocumentTypes:0 dict");
plistCmd("Add :CFBundleDocumentTypes:0:CFBundleTypeName string All Files");
plistCmd("Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Viewer");
plistCmd("Add :CFBundleDocumentTypes:0:LSHandlerRank string Alternate");
plistCmd("Add :CFBundleDocumentTypes:0:LSItemContentTypes array");
for (const uti of ["public.item", "public.data", "public.image", "com.adobe.pdf", "public.text"]) {
  plistCmd(`Add :CFBundleDocumentTypes:0:LSItemContentTypes: string ${uti}`);
}

try {
  plistCmd("Delete :CFBundleURLTypes");
} catch {
  // not present in stock Electron Info.plist
}
plistCmd("Add :CFBundleURLTypes array");
plistCmd("Add :CFBundleURLTypes:0 dict");
plistCmd("Add :CFBundleURLTypes:0:CFBundleURLName string io.3pace.desktop.url");
plistCmd("Add :CFBundleURLTypes:0:CFBundleURLSchemes array");
plistCmd("Add :CFBundleURLTypes:0:CFBundleURLSchemes: string threepace");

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
// so relative paths inside server (../../desktop/dist, ../../package.json, ../../../../dist-native/...) match cleanly.
// The same step emits the worker entries next to it (xlsx-import-worker.mjs: untrusted workbooks are parsed in a
// terminable worker, never on the server's main thread) and fails the build when one is missing.
const serverBundleOut = path.join(appDir, "packages/server/dist/server-bundle.mjs");
await bundleServer({ repoRoot: REPO_ROOT, outDir: path.join(appDir, "packages/server/dist"), esbuild: loadEsbuild() });

// Copy standalone stdio MCP server script into bundled server dist/mcp/
const publicMcpSrc = path.join(REPO_ROOT, "packages/server/src/mcp/public-mcp-server.mjs");
const publicMcpDest = path.join(appDir, "packages/server/dist/mcp/public-mcp-server.mjs");
if (!fs.existsSync(publicMcpSrc)) {
  throw new Error(`Required MCP server script missing: ${publicMcpSrc}`);
}
fs.mkdirSync(path.dirname(publicMcpDest), { recursive: true });
fs.copyFileSync(publicMcpSrc, publicMcpDest);

// Copy standalone collab MCP server script alongside server-bundle.mjs so COLLAB_MCP_SERVER_PATH resolves in packaged DMG
const collabMcpSrc = path.join(REPO_ROOT, "packages/server/src/ai/collab-mcp-server.mjs");
const collabMcpDest = path.join(appDir, "packages/server/dist/collab-mcp-server.mjs");
if (!fs.existsSync(collabMcpSrc)) {
  throw new Error(`Required collab MCP server script missing: ${collabMcpSrc}`);
}
fs.mkdirSync(path.dirname(collabMcpDest), { recursive: true });
fs.copyFileSync(collabMcpSrc, collabMcpDest);

const TARGET_ARCH = ARCH;

// Copy native @number0/iroh (+ platform binary) into Contents/Resources/app/node_modules/@number0
const irohDestDir = path.join(appDir, "node_modules/@number0");
const platPkgName = `iroh-darwin-${TARGET_ARCH}`;
const platPkgFullName = `@number0/${platPkgName}`;
fs.mkdirSync(irohDestDir, { recursive: true });

let irohPkgPath = null;
let irohDir = null;
try {
  const serverReq = createRequire(path.join(REPO_ROOT, "packages/server/package.json"));
  irohPkgPath = serverReq.resolve("@number0/iroh/package.json");
  irohDir = path.dirname(irohPkgPath);
} catch {
  const nativeIrohDir = path.join(REPO_ROOT, "dist-native/p2p/node_modules/@number0/iroh");
  if (fs.existsSync(path.join(nativeIrohDir, "package.json"))) {
    irohDir = nativeIrohDir;
    irohPkgPath = path.join(nativeIrohDir, "package.json");
  }
}

if (!irohDir || !fs.existsSync(irohDir)) {
  throw new Error(
    `[build-dmg] Failed to locate @number0/iroh from packages/server/package.json or dist-native/p2p/node_modules/@number0/iroh`,
  );
}
fs.cpSync(irohDir, path.join(irohDestDir, "iroh"), { recursive: true, dereference: true });

let platPkgDir = null;
// 1. Primary: resolve platform binary package from @number0/iroh/package.json (works with pnpm v9/v10/npm hoisting)
if (irohPkgPath) {
  try {
    const irohReq = createRequire(irohPkgPath);
    platPkgDir = path.dirname(irohReq.resolve(`${platPkgFullName}/package.json`));
  } catch {
    // Fall through to directory scans
  }
}
// 2. Fallback: sibling directory, pnpm store scan, and dist-native
if (!platPkgDir || !fs.existsSync(platPkgDir)) {
  const candidatePlatDirs = [
    path.join(path.dirname(irohDir), platPkgName),
    path.resolve(irohDir, "..", platPkgName),
    path.join(REPO_ROOT, "dist-native/p2p/node_modules/@number0", platPkgName),
  ];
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
      platPkgDir = cand;
      break;
    }
  }
}

if (!platPkgDir || !fs.existsSync(platPkgDir)) {
  throw new Error(
    `[build-dmg] Failed to locate native platform package ${platPkgFullName} for TARGET_ARCH=${TARGET_ARCH}`,
  );
}
fs.cpSync(platPkgDir, path.join(irohDestDir, platPkgName), { recursive: true, dereference: true });
console.log(`[build-dmg] Bundled @number0/iroh from ${irohDir}`);
console.log(`[build-dmg] Bundled ${platPkgFullName} from ${platPkgDir}`);

fs.writeFileSync(
  path.join(appDir, "package.json"),
  JSON.stringify({ name: "3pace", version: VERSION, type: "module", main: "boot.mjs" }, null, 2) +
    "\n",
);
fs.writeFileSync(
  path.join(appDir, "boot.mjs"),
  `process.env.THREE_PACE_PROD = "1";\nimport "./packages/desktop/electron/main.mjs";\n`,
);

// 5b. Bundle embedded Tailscale (tsnet) sidecar into Contents/Resources/bin/3pace-tailnet
const tailnetDir = path.join(REPO_ROOT, "packages/tailnet");
const tailnetBinSrc = path.join(tailnetDir, "bin/3pace-tailnet");
if (!fs.existsSync(tailnetBinSrc) && fs.existsSync(path.join(tailnetDir, "go.mod"))) {
  console.log(`[build-dmg] Building embedded 3pace-tailnet sidecar for darwin/${TARGET_ARCH}...`);
  fs.mkdirSync(path.dirname(tailnetBinSrc), { recursive: true });
  execFileSync(
    "go",
    ["build", "-ldflags=-s -w", "-o", tailnetBinSrc, "."],
    {
      cwd: tailnetDir,
      env: { ...process.env, GOOS: "darwin", GOARCH: TARGET_ARCH },
      stdio: "inherit",
    },
  );
}
function resolveCodesignIdentity() {
  const envIdentity =
    process.env.THREEPACE_CODESIGN_IDENTITY || process.env.THREE_PACE_CODESIGN_IDENTITY;
  if (envIdentity) {
    return envIdentity.trim();
  }
  try {
    const out = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const lines = out.split(/\r?\n/);
    const devId = lines.find((l) => l.includes("Developer ID Application:"));
    const appleDev = lines.find((l) => l.includes("Apple Development:"));
    const pick = devId || appleDev;
    if (pick) {
      const m = pick.match(/"([^"]+)"/);
      if (m?.[1]) return m[1];
    }
  } catch {
    // Fallback to ad-hoc signing when keychain lookup is unavailable
  }
  return "-";
}

function hasKeychainNotaryProfile(profile) {
  try {
    execFileSync(
      "security",
      ["find-generic-password", "-l", `com.apple.gke.notary.tool.saved-creds.${profile}`],
      { stdio: "ignore" },
    );
    return true;
  } catch {
    try {
      execFileSync(
        "xcrun",
        ["notarytool", "history", "--keychain-profile", profile, "--output-format", "json"],
        { stdio: "ignore", timeout: 15_000 },
      );
      return true;
    } catch {
      return false;
    }
  }
}

function resolveNotaryArgs() {
  if (process.env.THREE_PACE_SKIP_NOTARIZE === "1") {
    return null;
  }
  const explicitProfile = process.env.THREE_PACE_NOTARY_PROFILE?.trim();
  if (explicitProfile) {
    return {
      label: `keychain profile "${explicitProfile}"`,
      args: ["--keychain-profile", explicitProfile],
    };
  }
  const {
    APPLE_ID,
    APPLE_TEAM_ID,
    APPLE_APP_SPECIFIC_PASSWORD,
    APPLE_API_KEY,
    APPLE_API_KEY_ID,
    APPLE_API_ISSUER,
  } = process.env;
  if (APPLE_API_KEY && APPLE_API_KEY_ID && APPLE_API_ISSUER) {
    return {
      label: "App Store Connect API key env vars",
      args: ["--key", APPLE_API_KEY, "--key-id", APPLE_API_KEY_ID, "--issuer", APPLE_API_ISSUER],
    };
  }
  if (APPLE_ID && APPLE_TEAM_ID && APPLE_APP_SPECIFIC_PASSWORD) {
    return {
      label: `Apple ID (${APPLE_ID})`,
      args: [
        "--apple-id",
        APPLE_ID,
        "--team-id",
        APPLE_TEAM_ID,
        "--password",
        APPLE_APP_SPECIFIC_PASSWORD,
      ],
    };
  }
  const defaultProfile = "3pace-notary";
  if (hasKeychainNotaryProfile(defaultProfile)) {
    return {
      label: `keychain profile "${defaultProfile}"`,
      args: ["--keychain-profile", defaultProfile],
    };
  }
  return null;
}

const CODESIGN_IDENTITY = resolveCodesignIdentity();
const IS_DEVELOPER_ID = CODESIGN_IDENTITY.includes("Developer ID Application");
const RUNTIME_SIGN_FLAGS = IS_DEVELOPER_ID ? ["--options", "runtime", "--timestamp"] : [];
console.log(
  `[build-dmg] Using codesign identity: ${CODESIGN_IDENTITY}${IS_DEVELOPER_ID ? " (Hardened Runtime)" : ""}`,
);

if (fs.existsSync(tailnetBinSrc)) {
  const tailnetBinDest = path.join(APP_DEST, "Contents/Resources/bin/3pace-tailnet");
  fs.mkdirSync(path.dirname(tailnetBinDest), { recursive: true });
  fs.copyFileSync(tailnetBinSrc, tailnetBinDest);
  fs.chmodSync(tailnetBinDest, 0o755);
  execFileSync(
    "codesign",
    ["--force", ...RUNTIME_SIGN_FLAGS, "--sign", CODESIGN_IDENTITY, tailnetBinDest],
    { stdio: "inherit" },
  );
  console.log(`[build-dmg] Bundled & signed embedded sidecar at ${tailnetBinDest}`);
} else {
  console.warn(`[build-dmg] Warning: embedded sidecar not found at ${tailnetBinSrc}; skipping bundle`);
}

// 5c. Compile & bundle native macOS CoreGraphics input helper (fast, reliable remote click/scroll/key)
const inputHelperSrc = path.join(REPO_ROOT, "scripts/3pace-input-helper.swift");
if (fs.existsSync(inputHelperSrc)) {
  const inputHelperDest = path.join(APP_DEST, "Contents/Resources/bin/3pace-input-helper");
  fs.mkdirSync(path.dirname(inputHelperDest), { recursive: true });
  const swiftTarget = TARGET_ARCH === "x64" ? "x86_64-apple-macos13.0" : "arm64-apple-macos13.0";
  execFileSync(
    "xcrun",
    [
      "swiftc",
      "-O",
      "-target",
      swiftTarget,
      "-framework",
      "AppKit",
      "-framework",
      "CoreGraphics",
      "-framework",
      "Foundation",
      "-framework",
      "ApplicationServices",
      inputHelperSrc,
      "-o",
      inputHelperDest,
    ],
    { stdio: "inherit" },
  );
  fs.chmodSync(inputHelperDest, 0o755);
  execFileSync(
    "codesign",
    ["--force", ...RUNTIME_SIGN_FLAGS, "--sign", CODESIGN_IDENTITY, inputHelperDest],
    { stdio: "inherit" },
  );
  console.log(`[build-dmg] Compiled & signed native input helper at ${inputHelperDest}`);
}

// 5c-2. Compile & bundle native macOS Apple Speech.framework helper (zero-API-key dictation)
const speechHelperSrc = path.join(REPO_ROOT, "scripts/3pace-speech-helper.swift");
if (fs.existsSync(speechHelperSrc)) {
  const speechHelperDest = path.join(APP_DEST, "Contents/Resources/bin/3pace-speech-helper");
  fs.mkdirSync(path.dirname(speechHelperDest), { recursive: true });
  const swiftTarget = TARGET_ARCH === "x64" ? "x86_64-apple-macos13.0" : "arm64-apple-macos13.0";
  const speechHelperPlist = path.join(DIST_DIR, "speech-helper-info.plist");
  fs.writeFileSync(
    speechHelperPlist,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>io.3pace.speech-helper</string>
  <key>CFBundleName</key>
  <string>3pace-speech-helper</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>3pace 需要使用 Apple 语音识别将您的语音免费转为文字，无需外部 API。</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>3pace 需要使用麦克风进行语音输入。</string>
</dict>
</plist>
`,
    "utf8",
  );
  try {
    execFileSync(
      "xcrun",
      [
        "swiftc",
        "-O",
        "-target",
        swiftTarget,
        "-framework",
        "Speech",
        "-framework",
        "Foundation",
        "-Xlinker",
        "-sectcreate",
        "-Xlinker",
        "__TEXT",
        "-Xlinker",
        "__info_plist",
        "-Xlinker",
        speechHelperPlist,
        speechHelperSrc,
        "-o",
        speechHelperDest,
      ],
      { stdio: "inherit" },
    );
  } finally {
    fs.rmSync(speechHelperPlist, { force: true });
  }
  fs.chmodSync(speechHelperDest, 0o755);
  execFileSync(
    "codesign",
    ["--force", ...RUNTIME_SIGN_FLAGS, "--sign", CODESIGN_IDENTITY, speechHelperDest],
    { stdio: "inherit" },
  );
  console.log(`[build-dmg] Compiled & signed native speech helper at ${speechHelperDest}`);
}

// 5c-3. Bundle built-in MiniApp Store templates into Contents/Resources/builtin-miniapps
const builtinMiniAppsSrc = path.join(REPO_ROOT, "packages/server/builtin-miniapps");
if (fs.existsSync(builtinMiniAppsSrc)) {
  const builtinMiniAppsDest = path.join(APP_DEST, "Contents/Resources/builtin-miniapps");
  fs.rmSync(builtinMiniAppsDest, { recursive: true, force: true });
  fs.cpSync(builtinMiniAppsSrc, builtinMiniAppsDest, { recursive: true, dereference: true });
  console.log(`[build-dmg] Bundled builtin-miniapps into ${builtinMiniAppsDest}`);
}

// 5d. Compile & bundle native macOS Share Extension (Contents/PlugIns/ThreePaceShare.appex)
const shareExtSrc = path.join(REPO_ROOT, "scripts/ThreePaceShareExtension.swift");
const shareExtEntitlements = path.join(REPO_ROOT, "scripts/share-extension.entitlements.plist");
let shareExtAppexDir = null;
if (fs.existsSync(shareExtSrc)) {
  shareExtAppexDir = path.join(APP_DEST, "Contents/PlugIns/ThreePaceShare.appex");
  const shareExtMacosDir = path.join(shareExtAppexDir, "Contents/MacOS");
  const shareExtResourcesDir = path.join(shareExtAppexDir, "Contents/Resources");
  const shareExtBin = path.join(shareExtMacosDir, "ThreePaceShare");
  fs.mkdirSync(shareExtMacosDir, { recursive: true });
  fs.mkdirSync(shareExtResourcesDir, { recursive: true });

  const shareSwiftTarget = TARGET_ARCH === "x64" ? "x86_64-apple-macos14.0" : "arm64-apple-macos14.0";
  execFileSync(
    "xcrun",
    [
      "swiftc",
      "-O",
      "-target",
      shareSwiftTarget,
      "-parse-as-library",
      "-application-extension",
      "-Xlinker",
      "-e",
      "-Xlinker",
      "_NSExtensionMain",
      "-framework",
      "Cocoa",
      "-framework",
      "Foundation",
      "-framework",
      "UniformTypeIdentifiers",
      shareExtSrc,
      "-o",
      shareExtBin,
    ],
    { stdio: "inherit" },
  );
  fs.chmodSync(shareExtBin, 0o755);

  fs.copyFileSync(icnsSrc, path.join(shareExtResourcesDir, "icon.icns"));

  const shareInfoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>3pace</string>
  <key>CFBundleExecutable</key>
  <string>ThreePaceShare</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>io.3pace.desktop.share</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>3pace</string>
  <key>CFBundlePackageType</key>
  <string>XPC!</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionAttributes</key>
    <dict>
      <key>NSExtensionActivationRule</key>
      <dict>
        <key>NSExtensionActivationSupportsAttachmentsWithMaxCount</key>
        <integer>20</integer>
        <key>NSExtensionActivationSupportsFileWithMaxCount</key>
        <integer>20</integer>
        <key>NSExtensionActivationSupportsImageWithMaxCount</key>
        <integer>20</integer>
        <key>NSExtensionActivationSupportsText</key>
        <true/>
        <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
        <integer>5</integer>
      </dict>
    </dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.share-services</string>
    <key>NSExtensionPrincipalClass</key>
    <string>ShareViewController</string>
  </dict>
</dict>
</plist>
`;
  fs.writeFileSync(path.join(shareExtAppexDir, "Contents/Info.plist"), shareInfoPlist, "utf8");

  const shareSignArgs = [
    "--force",
    ...RUNTIME_SIGN_FLAGS,
    ...(fs.existsSync(shareExtEntitlements) ? ["--entitlements", shareExtEntitlements] : []),
    "--sign",
    CODESIGN_IDENTITY,
    shareExtAppexDir,
  ];
  execFileSync("codesign", shareSignArgs, { stdio: "inherit" });
  console.log(`[build-dmg] Compiled & signed native Share Extension at ${shareExtAppexDir}`);
}

// 6. Sign the app bundle (prefers Developer ID Application w/ Hardened Runtime inside-out signing, falls back to Apple Development or ad-hoc)
const ENTITLEMENTS_PATH = path.join(REPO_ROOT, "scripts/entitlements.mac.plist");
const ENTITLEMENT_FLAGS =
  IS_DEVELOPER_ID && fs.existsSync(ENTITLEMENTS_PATH)
    ? ["--entitlements", ENTITLEMENTS_PATH]
    : [];

if (IS_DEVELOPER_ID) {
  const signFile = (targetPath, withEntitlements = false) => {
    execFileSync(
      "codesign",
      [
        "--force",
        ...RUNTIME_SIGN_FLAGS,
        ...(withEntitlements ? ENTITLEMENT_FLAGS : []),
        "--sign",
        CODESIGN_IDENTITY,
        targetPath,
      ],
      { stdio: "pipe" },
    );
  };

  // Walk Contents/Frameworks and Contents/Resources to sign nested libraries/addons inside-out
  const collectByExt = (dir, exts, out = []) => {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        collectByExt(full, exts, out);
      } else if (exts.some((ext) => entry.name.endsWith(ext))) {
        out.push(full);
      }
    }
    return out;
  };

  const frameworksDir = path.join(APP_DEST, "Contents/Frameworks");
  const resourcesDir = path.join(APP_DEST, "Contents/Resources");

  // 6a. Sign all .dylib / .so / .node binaries first
  const nestedLibs = [
    ...collectByExt(frameworksDir, [".dylib", ".so", ".node"]),
    ...collectByExt(resourcesDir, [".dylib", ".so", ".node"]),
  ];
  for (const lib of nestedLibs) {
    signFile(lib, false);
  }
  console.log(`[build-dmg] Signed ${nestedLibs.length} nested libraries/addons`);

  // 6b. Sign nested helper executables inside frameworks (e.g. chrome_crashpad_handler, app_shim_loader, ShipIt)
  const extraExecs = [
    path.join(frameworksDir, "Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler"),
    path.join(frameworksDir, "Electron Framework.framework/Versions/A/Helpers/app_shim_loader"),
    path.join(frameworksDir, "Squirrel.framework/Versions/A/Resources/ShipIt"),
  ];
  const electronHelpersDir = path.join(frameworksDir, "Electron Framework.framework/Versions/A/Helpers");
  if (fs.existsSync(electronHelpersDir)) {
    for (const entry of fs.readdirSync(electronHelpersDir)) {
      const full = path.join(electronHelpersDir, entry);
      if (fs.statSync(full).isFile() && !extraExecs.includes(full)) {
        extraExecs.push(full);
      }
    }
  }
  for (const bin of extraExecs) {
    if (fs.existsSync(bin)) signFile(bin, false);
  }

  // 6c. Rewrite Electron Helper CFBundleIdentifiers to io.3pace.desktop.helper* and sign with entitlements
  if (fs.existsSync(frameworksDir)) {
    const helperBundleIds = {
      "Electron Helper.app": "io.3pace.desktop.helper",
      "Electron Helper (Renderer).app": "io.3pace.desktop.helper.renderer",
      "Electron Helper (GPU).app": "io.3pace.desktop.helper.gpu",
      "Electron Helper (Plugin).app": "io.3pace.desktop.helper.plugin",
    };
    for (const entry of fs.readdirSync(frameworksDir)) {
      const full = path.join(frameworksDir, entry);
      if (entry.endsWith(".app")) {
        const helperPlist = path.join(full, "Contents/Info.plist");
        const nextBundleId = helperBundleIds[entry];
        if (nextBundleId && fs.existsSync(helperPlist)) {
          try {
            execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :CFBundleIdentifier ${nextBundleId}`, helperPlist], {
              stdio: "ignore",
            });
          } catch {
            // ignore if plist key structure differs
          }
        }
        signFile(full, true);
      }
    }
    // 6d. Sign .framework bundles
    for (const entry of fs.readdirSync(frameworksDir)) {
      const full = path.join(frameworksDir, entry);
      if (entry.endsWith(".framework")) {
        signFile(full, false);
      }
    }
  }

  // 6e. Finally sign the top-level .app bundle with entitlements
  execFileSync(
    "codesign",
    ["--force", ...RUNTIME_SIGN_FLAGS, ...ENTITLEMENT_FLAGS, "--sign", CODESIGN_IDENTITY, APP_DEST],
    { stdio: "inherit" },
  );
} else {
  execFileSync(
    "codesign",
    ["--force", "--deep", ...RUNTIME_SIGN_FLAGS, "--sign", CODESIGN_IDENTITY, APP_DEST],
    { stdio: "inherit" },
  );
  if (shareExtAppexDir && fs.existsSync(shareExtAppexDir) && fs.existsSync(shareExtEntitlements)) {
    execFileSync(
      "codesign",
      ["--force", ...RUNTIME_SIGN_FLAGS, "--entitlements", shareExtEntitlements, "--sign", CODESIGN_IDENTITY, shareExtAppexDir],
      { stdio: "inherit" },
    );
    execFileSync(
      "codesign",
      ["--force", ...RUNTIME_SIGN_FLAGS, "--sign", CODESIGN_IDENTITY, APP_DEST],
      { stdio: "inherit" },
    );
  }
}

// 6b. Mandatory pre-DMG verification of bundled @number0/iroh native addon
const bundledPlatDir = path.join(irohDestDir, platPkgName);
const bundledNodeFiles = fs.existsSync(bundledPlatDir)
  ? fs.readdirSync(bundledPlatDir).filter((f) => f.endsWith(".node"))
  : [];
if (bundledNodeFiles.length === 0) {
  throw new Error(
    `[build-dmg] Verification failed: no .node native binary found in ${bundledPlatDir}`,
  );
}
console.log(
  `[build-dmg] Verified native binary in ${bundledPlatDir}: ${bundledNodeFiles.join(", ")}`,
);

if (TARGET_ARCH === process.arch) {
  try {
    execFileSync(
      newBin,
      [
        "-e",
        `const { createRequire } = require("node:module"); const req = createRequire(${JSON.stringify(serverBundleOut)}); const iroh = req("@number0/iroh"); if (!iroh || !iroh.Endpoint) throw new Error("@number0/iroh loaded without Endpoint export"); console.log("[build-dmg] Electron runtime require(\\"@number0/iroh\\") verified OK");`,
      ],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: "inherit",
      },
    );
  } catch (err) {
    throw new Error(
      `[build-dmg] Verification failed: Electron binary could not load @number0/iroh from ${serverBundleOut}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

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

// 8b. Sign & notarize DMG when signed with Developer ID Application and credentials are configured
if (IS_DEVELOPER_ID) {
  execFileSync("codesign", ["--force", "--timestamp", "--sign", CODESIGN_IDENTITY, DMG_PATH], {
    stdio: "inherit",
  });
  const notary = resolveNotaryArgs();
  if (notary) {
    console.log(`[build-dmg] Submitting ${DMG_NAME} for Apple notarization (${notary.label})...`);
    execFileSync("xcrun", ["notarytool", "submit", DMG_PATH, ...notary.args, "--wait"], {
      stdio: "inherit",
    });
    console.log(`[build-dmg] Stapling notarization ticket to ${DMG_NAME}...`);
    execFileSync("xcrun", ["stapler", "staple", DMG_PATH], { stdio: "inherit" });
    console.log(`[build-dmg] Notarized & stapled ${DMG_NAME}`);
  } else {
    console.log(
      `[build-dmg] Skipping notarization (set THREE_PACE_NOTARY_PROFILE, store keychain profile "3pace-notary", or set Apple notarization env vars to enable).`,
    );
  }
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
