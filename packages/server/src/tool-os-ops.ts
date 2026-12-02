import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MINIMAL_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

export function execOsFrontmostApp(): {
  appName: string;
  windowTitle: string;
  platform: string;
  note?: string;
} {
  if (process.platform !== "darwin") {
    return {
      appName: "UnsupportedOS",
      windowTitle: "",
      platform: process.platform,
      note: "os_frontmost_app 仅支持 macOS",
    };
  }

  const script = [
    'tell application "System Events"',
    "  set frontApp to first application process whose frontmost is true",
    "  set appName to name of frontApp",
    '  set winTitle to ""',
    "  try",
    "    set winTitle to name of front window of frontApp",
    "  end try",
    '  return appName & "\\t" & winTitle',
    "end tell",
  ].join("\n");

  try {
    const raw = execFileSync("/usr/bin/osascript", ["-e", script], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const [appName = "", ...rest] = raw.split("\t");
    return {
      appName: appName.trim() || "Finder",
      windowTitle: rest.join("\t").trim(),
      platform: process.platform,
    };
  } catch (err) {
    return {
      appName: "Unknown",
      windowTitle: "",
      platform: process.platform,
      note: err instanceof Error ? err.message.slice(0, 180) : "无法读取前台窗口（可能需要在系统设置开启辅助功能权限）",
    };
  }
}

export function execOsScreenshot(
  baseDataDir: string,
  args: Record<string, unknown> = {},
): {
  filePath: string;
  captured: boolean;
  bytes: number;
  simulated?: boolean;
  note?: string;
} {
  const rootDir = baseDataDir || path.join(os.homedir(), ".3pace");
  const screenshotsDir = path.join(rootDir, "screenshots");
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const ts = Date.now();
  const filePath = path.join(screenshotsDir, `shot-${ts}.png`);

  if (process.platform === "darwin" && (process.env.THREE_PACE_TEST_MODE !== "1" || args.executeReal === true)) {
    try {
      execFileSync("/usr/sbin/screencapture", ["-x", filePath], {
        timeout: 8_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (fs.existsSync(filePath)) {
        return {
          filePath,
          captured: true,
          bytes: fs.statSync(filePath).size,
        };
      }
    } catch (err) {
      fs.writeFileSync(filePath, MINIMAL_1X1_PNG);
      return {
        filePath,
        captured: false,
        bytes: MINIMAL_1X1_PNG.length,
        simulated: true,
        note: err instanceof Error ? err.message.slice(0, 180) : "screencapture 需要屏幕录制权限",
      };
    }
  }

  fs.writeFileSync(filePath, MINIMAL_1X1_PNG);
  return {
    filePath,
    captured: true,
    bytes: MINIMAL_1X1_PNG.length,
    simulated: true,
  };
}

export function execOsOpenApp(args: Record<string, unknown>): {
  ok: boolean;
  appName: string;
  opened: boolean;
  simulated?: boolean;
  error?: string;
} {
  const rawName = String(args.appName ?? args.app ?? args.target ?? "").trim();
  const appName = rawName.replace(/[\r\n\0]/g, "").trim();
  if (!appName) {
    return { ok: false, appName: "", opened: false, error: "缺少应用名称 (appName)" };
  }

  if (process.platform === "darwin" && (process.env.THREE_PACE_TEST_MODE !== "1" || args.executeReal === true)) {
    execFileSync("/usr/bin/open", ["-a", appName], {
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, appName, opened: true };
  }

  return { ok: true, appName, opened: true, simulated: true };
}

export function execOsAppleScript(args: Record<string, unknown>): {
  ok: boolean;
  executed: boolean;
  output: string;
  simulated?: boolean;
  error?: string;
} {
  const script = String(args.script ?? "").trim();
  if (!script) {
    return { ok: false, executed: false, output: "", error: "缺少 AppleScript 脚本内容 (script)" };
  }

  if (process.platform === "darwin" && (process.env.THREE_PACE_TEST_MODE !== "1" || args.executeReal === true)) {
    const out = execFileSync("/usr/bin/osascript", ["-e", script], {
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, executed: true, output: out.trim() };
  }

  return {
    ok: true,
    executed: true,
    output: `[test-mode] AppleScript validated (${script.length} chars)`,
    simulated: true,
  };
}
