import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureAntigravityCollabMcpRegistered,
  getCliSessionSlot,
  setCliSessionSlot,
} from "../ai/runner.ts";
import {
  buildCliEngineArgs,
  buildOpenCodeHarnessEnv,
} from "../ai/stream-exec.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

describe("v0.7.0 Track 1: request_login_card MCP, Grok CLI, OpenCode MCP, AGY session invalidation", () => {
  it("1. buildCliEngineArgs('grok', ...) wires streaming-json, --always-approve, --cwd, --add-dir, --resume, and read-only lockdown", () => {
    const tmpDir = makeTempDir("3pace-grok-test-");
    const extraDir = makeTempDir("3pace-grok-extra-");
    const fakeMcp = path.join(tmpDir, "collab-test.json");
    fs.writeFileSync(fakeMcp, "{}", "utf8");

    const rwArgs = buildCliEngineArgs("grok", "hello grok", {
      model: "grok-4-7",
      cwd: tmpDir,
      addDirs: [extraDir],
      resumeSessionId: "sess_grok_123",
      claudeMcpConfigPath: fakeMcp,
      autoApprove: true,
    });
    expect(rwArgs).toContain("--output-format");
    expect(rwArgs).toContain("streaming-json");
    expect(rwArgs).toContain("--always-approve");
    expect(rwArgs).toContain("--cwd");
    expect(rwArgs).toContain(tmpDir);
    expect(rwArgs).toContain("--add-dir");
    expect(rwArgs).toContain(extraDir);
    expect(rwArgs).toContain("--resume");
    expect(rwArgs).toContain("sess_grok_123");
    expect(rwArgs).toContain("--model");
    expect(rwArgs).toContain("grok-4-7");
    // Grok CLI 1.0.92 does not accept --mcp-config
    expect(rwArgs).not.toContain("--mcp-config");

    const noAutoArgs = buildCliEngineArgs("grok", "hello grok", {
      autoApprove: false,
    });
    expect(noAutoArgs).not.toContain("--always-approve");

    const roArgs = buildCliEngineArgs("grok", "inspect code", {
      readOnly: true,
      autoApprove: true,
    });
    expect(roArgs).not.toContain("--always-approve");
    expect(roArgs).toContain("--permission-mode");
    expect(roArgs).toContain("plan");
    expect(roArgs).toContain("--disallowed-tools");
    expect(roArgs).toContain("Edit,Write,NotebookEdit,Bash");
  });

  it("2. buildOpenCodeHarnessEnv injects threepace_collab local MCP config into OPENCODE_CONFIG_CONTENT", () => {
    const env = buildOpenCodeHarnessEnv(
      "deepseek",
      {
        apiKey: "sk-test-deepseek",
        baseUrl: "https://api.deepseek.com/v1/",
        model: "deepseek-chat",
      },
      {
        THREEPACE_SERVER_URL: "http://127.0.0.1:19300",
        THREEPACE_THREAD_ID: "thr_demo",
        THREEPACE_BOT_ID: "bot_celine",
        THREEPACE_MCP_SESSION_TOKEN: "tok_signed_123",
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          mcp: { existing_srv: { type: "local", command: ["echo", "ok"] } },
        }),
      },
      {
        nodeCommand: "/opt/homebrew/bin/node",
        collabMcpServerPath: "/tmp/collab-mcp-server.mjs",
        usesElectronFallback: true,
      },
    );

    expect(env.DEEPSEEK_API_KEY).toBe("sk-test-deepseek");
    expect(env.OPENCODE_CONFIG_CONTENT).toBeDefined();
    const parsed = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as {
      mcp: Record<string, { type: string; command: string[]; environment?: Record<string, string>; enabled?: boolean }>;
    };
    expect(parsed.mcp.existing_srv).toBeDefined();
    expect(parsed.mcp.threepace_collab).toEqual({
      type: "local",
      command: ["/opt/homebrew/bin/node", "/tmp/collab-mcp-server.mjs"],
      environment: {
        THREEPACE_SERVER_URL: "http://127.0.0.1:19300",
        THREEPACE_THREAD_ID: "thr_demo",
        THREEPACE_BOT_ID: "bot_celine",
        THREEPACE_MCP_SESSION_TOKEN: "tok_signed_123",
        ELECTRON_RUN_AS_NODE: "1",
      },
      enabled: true,
    });
  });

  it("3. collab-mcp-server.mjs exposes request_login_card with expected schema in tools/list", async () => {
    const serverPath = path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs");
    expect(fs.existsSync(serverPath)).toBe(true);

    const tools = await new Promise<Array<{ name: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] } }>>((resolve, reject) => {
      const child = spawn(process.execPath, [serverPath], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Timed out waiting for tools/list. stderr=${stderr}`));
      }, 5000);

      child.stdout.on("data", (buf: Buffer) => {
        stdout += buf.toString("utf8");
        for (const line of stdout.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const msg = JSON.parse(trimmed) as { id?: number; result?: { tools?: Array<{ name: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] } }> } };
            if (msg.id === 1 && Array.isArray(msg.result?.tools)) {
              clearTimeout(timer);
              child.kill("SIGTERM");
              resolve(msg.result.tools);
              return;
            }
          } catch {
            // partial line
          }
        }
      });
      child.stderr.on("data", (buf: Buffer) => {
        stderr += buf.toString("utf8");
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    });

    const loginTool = tools.find((t) => t.name === "request_login_card");
    expect(loginTool).toBeDefined();
    const props = loginTool?.inputSchema?.properties ?? {};
    expect(props).toHaveProperty("site");
    expect(props).toHaveProperty("title");
    expect(props).toHaveProperty("reason");
    expect(props).toHaveProperty("fields");
    expect(props).toHaveProperty("roomId");
    expect(props).toHaveProperty("botName");
  });

  it("4. ensureAntigravityCollabMcpRegistered clears stale antigravity-acp sessions on new/updated config only", () => {
    const geminiRoot = makeTempDir("3pace-agy-root-");
    const agyAppDir = path.join(geminiRoot, "antigravity");
    const dataDir = makeTempDir("3pace-agy-data-");

    setCliSessionSlot(dataDir, "thr_1", "bot_1", "antigravity-acp", "stale_agy_sess_1");
    setCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", "keep_claude_sess_1");

    // First registration creates <geminiRoot>/config/mcp_config.json -> clears stale antigravity-acp session
    const cfgPath = ensureAntigravityCollabMcpRegistered(
      agyAppDir,
      { command: "/usr/bin/node", usesElectronFallback: false },
      { dataDir, currentThreadId: "thr_1" },
    );
    expect(cfgPath).toBeDefined();
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "antigravity-acp")).toBeUndefined();
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "claude")?.sessionId).toBe("keep_claude_sess_1");

    // Subsequent call with unchanged config must NOT clear newly created sessions
    setCliSessionSlot(dataDir, "thr_1", "bot_1", "antigravity-acp", "fresh_agy_sess_2");
    ensureAntigravityCollabMcpRegistered(
      agyAppDir,
      { command: "/usr/bin/node", usesElectronFallback: false },
      { dataDir, currentThreadId: "thr_1" },
    );
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "antigravity-acp")?.sessionId).toBe("fresh_agy_sess_2");
  });
});
