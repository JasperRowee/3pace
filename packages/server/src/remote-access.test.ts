import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { classifyMessagePushKind, mentionsLocalUser } from "./runtime/push-notify.ts";
import {
  RemoteAccessManager,
  buildPairUri,
  checkApiBearerAuth,
  loadRemoteAccessConfig,
  normalizeCustomDomain,
  parseEmbeddedTailnetEvent,
  parseTailscaleStatusJson,
} from "./runtime/remote-access.ts";

const serversToClose: RunningThreePaceServer[] = [];
const dirsToClean: string[] = [];

afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await srv.close();
  }
  while (dirsToClean.length > 0) {
    const dir = dirsToClean.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-remote-access-"));
  dirsToClean.push(dir);
  return dir;
}

describe("remote-access & dual-link pairing + Bearer auth guard", () => {
  it("persists remote-access.json, serves /api/connect/mobile, updates customDomain & rotates token", async () => {
    const prevMode = process.env.THREE_PACE_MODE;
    delete process.env.THREE_PACE_MODE;
    try {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    const res1 = await fetch(`${srv.baseUrl}/api/connect/mobile`);
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      ok: boolean;
      lanUrl: string;
      tunnelEnabled: boolean;
      tunnelStatus: string;
      tunnelUrl: string | null;
      customDomain: string;
      pairToken: string;
      pairUri: string;
      pairQrSvg: string;
      tailscaleInstalled: boolean;
      tailscaleState: string;
      tailscaleIp: string | null;
      tailscaleDnsName: string | null;
      tailscaleAuthUrl: string | null;
    };

    expect(body1.ok).toBe(true);
    expect(body1.lanUrl).toMatch(/^http:\/\/.+:\d+$/);
    expect(body1.tunnelEnabled).toBe(false);
    expect(body1.tunnelStatus).toBe("disabled");
    expect(body1.tunnelUrl).toBeNull();
    expect(body1.pairToken).toMatch(/^[a-f0-9]{64}$/);
    expect(body1.pairUri).toContain("threepace://pair?lan=");
    expect(body1.pairUri).not.toContain("&remote=");
    expect(body1.pairUri).toContain(`token=${body1.pairToken}`);
    expect(body1.pairQrSvg).toContain("<svg");
    expect(typeof body1.tailscaleInstalled).toBe("boolean");
    expect(["running", "stopped", "needs_login", "missing"]).toContain(body1.tailscaleState);
    expect(body1.tailscaleIp === null || typeof body1.tailscaleIp === "string").toBe(true);
    expect(body1.tailscaleDnsName === null || typeof body1.tailscaleDnsName === "string").toBe(true);
    expect(body1.tailscaleAuthUrl === null || typeof body1.tailscaleAuthUrl === "string").toBe(true);

    // Enable tunnel with custom domain
    const res2 = await fetch(`${srv.baseUrl}/api/connect/mobile/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tunnelEnabled: true,
        customDomain: "3pace.example.com/",
      }),
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as typeof body1;
    expect(body2.tunnelEnabled).toBe(true);
    expect(body2.tunnelStatus).toBe("custom_domain");
    expect(body2.tunnelUrl).toBe("https://3pace.example.com");
    expect(body2.pairUri).toContain(`remote=${encodeURIComponent("https://3pace.example.com")}`);

    // Rotate token
    const res3 = await fetch(`${srv.baseUrl}/api/connect/mobile/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rotateToken: true }),
    });
    expect(res3.status).toBe(200);
    const body3 = (await res3.json()) as typeof body1;
    expect(body3.pairToken).toMatch(/^[a-f0-9]{64}$/);
    expect(body3.pairToken).not.toBe(body1.pairToken);

    // Persisted on disk
    const persisted = loadRemoteAccessConfig(dataDir);
    expect(persisted.pairToken).toBe(body3.pairToken);
    expect(persisted.tunnelEnabled).toBe(true);
    expect(persisted.customDomain).toBe("3pace.example.com/");
    } finally {
      if (prevMode === undefined) delete process.env.THREE_PACE_MODE;
      else process.env.THREE_PACE_MODE = prevMode;
    }
  });

  it("enforces Bearer token guard on proxied/external requests while keeping localhost and /api/health open", async () => {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    const cfgRes = await fetch(`${srv.baseUrl}/api/connect/mobile`);
    const { pairToken } = (await cfgRes.json()) as { pairToken: string };

    // 1. Direct localhost without proxy headers -> allowed
    const localBootstrap = await fetch(`${srv.baseUrl}/api/bootstrap`);
    expect(localBootstrap.status).toBe(200);

    // 2. /api/health with cf-connecting-ip -> always allowed without token
    const proxiedHealth = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { "cf-connecting-ip": "203.0.113.42" },
    });
    expect(proxiedHealth.status).toBe(200);

    // 3. Proxied request without token -> 401
    const proxiedNoAuth = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: { "cf-connecting-ip": "203.0.113.42" },
    });
    expect(proxiedNoAuth.status).toBe(401);
    const errPayload = (await proxiedNoAuth.json()) as { error: string; message: string };
    expect(errPayload).toEqual({ error: "unauthorized", message: "需要手机配对令牌" });

    // 4. Proxied request with wrong token -> 401
    const proxiedBadAuth = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: {
        "x-forwarded-for": "203.0.113.42",
        Authorization: "Bearer wrong_token_value",
      },
    });
    expect(proxiedBadAuth.status).toBe(401);

    // 5. Proxied request with valid Authorization: Bearer <token> -> 200
    const proxiedBearer = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: {
        "cf-connecting-ip": "203.0.113.42",
        Authorization: `Bearer ${pairToken}`,
      },
    });
    expect(proxiedBearer.status).toBe(200);

    // 6. Proxied request with valid ?token=<token> query param (SSE/EventSource support) -> 200
    const proxiedQuery = await fetch(`${srv.baseUrl}/api/bootstrap?token=${encodeURIComponent(pairToken)}`, {
      headers: { "x-real-ip": "203.0.113.42" },
    });
    expect(proxiedQuery.status).toBe(200);
  });

  it("handles LAN backwards-compatibility and requireLanAuth toggle cleanly", () => {
    const fakeReq = (remoteAddress: string, headers: Record<string, string> = {}): IncomingMessage =>
      ({
        socket: { remoteAddress },
        headers,
      }) as unknown as IncomingMessage;

    const baseCfg = {
      tunnelEnabled: false,
      customDomain: "",
      pairToken: "a".repeat(64),
      requireLanAuth: false,
      remoteControlEnabled: false,
    };
    const apiUrl = new URL("http://127.0.0.1:19300/api/bootstrap");

    // Private LAN without proxy headers when requireLanAuth=false -> allowed
    expect(checkApiBearerAuth(fakeReq("192.168.1.42"), apiUrl, baseCfg).allowed).toBe(true);
    expect(checkApiBearerAuth(fakeReq("::ffff:10.0.0.5"), apiUrl, baseCfg).allowed).toBe(true);

    // Private LAN when requireLanAuth=true -> requires Bearer token
    const strictCfg = { ...baseCfg, requireLanAuth: true };
    expect(checkApiBearerAuth(fakeReq("192.168.1.42"), apiUrl, strictCfg).allowed).toBe(false);
    expect(
      checkApiBearerAuth(
        fakeReq("192.168.1.42", { authorization: `Bearer ${strictCfg.pairToken}` }),
        apiUrl,
        strictCfg,
      ).allowed,
    ).toBe(true);

    // Public non-private IP -> always requires Bearer token
    expect(checkApiBearerAuth(fakeReq("8.8.8.8"), apiUrl, baseCfg).allowed).toBe(false);
    expect(
      checkApiBearerAuth(
        fakeReq("8.8.8.8", { authorization: `Bearer ${baseCfg.pairToken}` }),
        apiUrl,
        baseCfg,
      ).allowed,
    ).toBe(true);

    // Tailscale CGNAT (100.64.0.0/10) & Tailscale IPv6 ULA -> treated as external, requires Bearer token
    expect(checkApiBearerAuth(fakeReq("100.78.165.89"), apiUrl, baseCfg).allowed).toBe(false);
    expect(checkApiBearerAuth(fakeReq("::ffff:100.78.165.89"), apiUrl, baseCfg).allowed).toBe(false);
    expect(checkApiBearerAuth(fakeReq("fd7a:115c:a1e0::1"), apiUrl, baseCfg).allowed).toBe(false);
    expect(
      checkApiBearerAuth(
        fakeReq("100.78.165.89", { authorization: `Bearer ${baseCfg.pairToken}` }),
        apiUrl,
        baseCfg,
      ).allowed,
    ).toBe(true);
    expect(
      checkApiBearerAuth(
        fakeReq("100.78.165.89"),
        new URL(`http://100.78.165.89:19300/api/bootstrap?token=${baseCfg.pairToken}`),
        baseCfg,
      ).allowed,
    ).toBe(true);
  });

  it("parses tailscale status --json for running, needs_login, and stopped states", () => {
    const running = parseTailscaleStatusJson(
      JSON.stringify({
        BackendState: "Running",
        Self: {
          TailscaleIPs: ["fd7a:115c:a1e0::1", "100.78.165.89"],
          DNSName: "jasper.tailbb651c.ts.net.",
        },
      }),
    );
    expect(running).toEqual({
      tailscaleInstalled: true,
      tailscaleState: "running",
      tailscaleIp: "100.78.165.89",
      tailscaleDnsName: "jasper.tailbb651c.ts.net",
      tailscaleAuthUrl: null,
    });

    const needsLogin = parseTailscaleStatusJson(
      JSON.stringify({
        BackendState: "NeedsLogin",
        AuthURL: "https://login.tailscale.com/a/abc123",
        Self: { TailscaleIPs: [], DNSName: "" },
      }),
    );
    expect(needsLogin).toEqual({
      tailscaleInstalled: true,
      tailscaleState: "needs_login",
      tailscaleIp: null,
      tailscaleDnsName: null,
      tailscaleAuthUrl: "https://login.tailscale.com/a/abc123",
    });

    const stopped = parseTailscaleStatusJson(
      JSON.stringify({
        BackendState: "Stopped",
        Self: { TailscaleIPs: ["100.78.165.89"], DNSName: "jasper.tailbb651c.ts.net." },
      }),
    );
    expect(stopped?.tailscaleState).toBe("stopped");
    expect(stopped?.tailscaleAuthUrl).toBeNull();
  });

  it("manages embedded 3pace-tailnet sidecar lifecycle and live JSON status events", async () => {
    expect(parseEmbeddedTailnetEvent('{"event":"starting"}')).toEqual({ event: "starting" });
    expect(
      parseEmbeddedTailnetEvent(
        '{"event":"needs_login","authUrl":"https://login.tailscale.com/a/test123"}',
      ),
    ).toEqual({
      event: "needs_login",
      authUrl: "https://login.tailscale.com/a/test123",
    });
    expect(
      parseEmbeddedTailnetEvent(
        '{"event":"connected","tailscaleIp":"100.88.1.9","dnsName":"3pace.tailabc.ts.net.","url":"http://100.88.1.9:19300"}',
      ),
    ).toEqual({
      event: "connected",
      tailscaleIp: "100.88.1.9",
      dnsName: "3pace.tailabc.ts.net",
      url: "http://100.88.1.9:19300",
    });
    expect(parseEmbeddedTailnetEvent("not json")).toBeNull();

    const dir = makeTempDir();
    const mockSidecar = path.join(dir, "mock-3pace-tailnet.sh");
    fs.writeFileSync(
      mockSidecar,
      [
        "#!/bin/sh",
        'echo \'{"event":"starting"}\'',
        'echo \'{"event":"needs_login","authUrl":"https://login.tailscale.com/a/mock"}\'',
        "sleep 0.15",
        'echo \'{"event":"connected","tailscaleIp":"100.99.2.3","dnsName":"3pace.tailmock.ts.net","url":"http://100.99.2.3:19300"}\'',
        "trap 'exit 0' TERM INT",
        "while true; do sleep 1; done",
      ].join("\n") + "\n",
      { mode: 0o755 },
    );

    const prevEnv = process.env.THREEPACE_TAILNET_BIN;
    process.env.THREEPACE_TAILNET_BIN = mockSidecar;
    const manager = new RemoteAccessManager(dir, () => 19300, { autoStart: false });
    try {
      manager.updateConfig({ tunnelEnabled: true, customDomain: "" });

      // Wait for needs_login / connected events to stream in. Condition-driven with a generous deadline: the
      // mock sidecar is a spawned shell script, which can take well over 1s to start on a loaded machine.
      let connectedStatus = await manager.getMobileConnectStatus("Sen Mac");
      const deadline = Date.now() + 8_000;
      while (connectedStatus.tunnelStatus !== "connected" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
        connectedStatus = await manager.getMobileConnectStatus("Sen Mac");
      }

      expect(connectedStatus.tailscaleInstalled).toBe(true);
      expect(connectedStatus.tailscaleConnected).toBe(true);
      expect(connectedStatus.tailscaleState).toBe("running");
      expect(connectedStatus.tunnelStatus).toBe("connected");
      expect(connectedStatus.tailscaleIp).toBe("100.99.2.3");
      expect(connectedStatus.tailscaleMagicDns).toBe("3pace.tailmock.ts.net");
      expect(connectedStatus.tailscaleUrl).toBe("http://100.99.2.3:19300");
      expect(connectedStatus.tunnelUrl).toBe("http://100.99.2.3:19300");
      expect(connectedStatus.pairUri).toContain(
        `tailscale=${encodeURIComponent("http://100.99.2.3:19300")}`,
      );
      expect(connectedStatus.pairUri).toContain(
        `magicdns=${encodeURIComponent("http://3pace.tailmock.ts.net:19300")}`,
      );

      // Disabling tunnel gracefully stops sidecar
      manager.updateConfig({ tunnelEnabled: false });
      const disabledStatus = await manager.getMobileConnectStatus("Sen Mac");
      expect(disabledStatus.tunnelStatus).toBe("disabled");
      expect(disabledStatus.tailscaleConnected).toBe(false);
    } finally {
      manager.stop();
      if (prevEnv === undefined) {
        delete process.env.THREEPACE_TAILNET_BIN;
      } else {
        process.env.THREEPACE_TAILNET_BIN = prevEnv;
      }
    }
  }, 20_000);

  it("normalizes custom domains, builds dual-link pairUri, and classifies @me mentions", () => {
    expect(normalizeCustomDomain("http://my.host.dev///")).toBe("https://my.host.dev");
    expect(normalizeCustomDomain("my.host.dev")).toBe("https://my.host.dev");
    expect(normalizeCustomDomain("  ")).toBe("");

    const uriNoRemote = buildPairUri({
      lanUrl: "http://192.168.1.10:19300",
      pairToken: "tok123",
      deviceName: "Sen MacBook",
    });
    expect(uriNoRemote).toBe(
      "threepace://pair?lan=http%3A%2F%2F192.168.1.10%3A19300&token=tok123&name=Sen%20MacBook",
    );

    expect(mentionsLocalUser("请 @me 确认一下部署计划", "Sen")).toBe(true);
    expect(mentionsLocalUser("hi @Sen, review needed", "Sen")).toBe(true);
    expect(mentionsLocalUser("email me@example.com", "Sen")).toBe(false);
    expect(classifyMessagePushKind("请 @me 看一下", "Sen")).toBe("mention");
    expect(classifyMessagePushKind("任务已完成", "Sen")).toBe("message");
  });

  it("gates /api/remote-control/* with 403 when disabled, persists toggle, validates actions, and manages caffeinate lifecycle", async () => {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    // 1. Default remoteControlEnabled is false
    const connectRes = await fetch(`${srv.baseUrl}/api/connect/mobile`);
    expect(connectRes.status).toBe(200);
    const connectBody = (await connectRes.json()) as {
      pairToken: string;
      remoteControlEnabled: boolean;
    };
    expect(connectBody.remoteControlEnabled).toBe(false);
    expect(loadRemoteAccessConfig(dataDir).remoteControlEnabled).toBe(false);

    // 2. External/proxied request without Bearer token is still rejected with 401 first
    const extNoAuth = await fetch(`${srv.baseUrl}/api/remote-control/status`, {
      headers: { "cf-connecting-ip": "203.0.113.10" },
    });
    expect(extNoAuth.status).toBe(401);

    // 3. When disabled, all /api/remote-control/* endpoints return 403 remote_control_disabled
    const expectedDisabledPayload = {
      error: "remote_control_disabled",
      message: "请先在电脑端「设置 → 连接手机 App」开启远程控制开关",
    };

    const statusDisabled = await fetch(`${srv.baseUrl}/api/remote-control/status`);
    expect(statusDisabled.status).toBe(403);
    expect(await statusDisabled.json()).toEqual(expectedDisabledPayload);

    const screenDisabled = await fetch(`${srv.baseUrl}/api/remote-control/screen`);
    expect(screenDisabled.status).toBe(403);
    expect(await screenDisabled.json()).toEqual(expectedDisabledPayload);

    const actionDisabled = await fetch(`${srv.baseUrl}/api/remote-control/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle_caffeinate" }),
    });
    expect(actionDisabled.status).toBe(403);
    expect(await actionDisabled.json()).toEqual(expectedDisabledPayload);

    // 4. Enable remoteControlEnabled via config endpoint & verify persistence
    const enableRes = await fetch(`${srv.baseUrl}/api/connect/mobile/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ remoteControlEnabled: true }),
    });
    expect(enableRes.status).toBe(200);
    const enableBody = (await enableRes.json()) as { remoteControlEnabled: boolean };
    expect(enableBody.remoteControlEnabled).toBe(true);
    expect(loadRemoteAccessConfig(dataDir).remoteControlEnabled).toBe(true);

    // 5. GET /api/remote-control/status succeeds over tsnet / mobile proxy headers with Bearer token & CORS
    const statusRes = await fetch(`${srv.baseUrl}/api/remote-control/status`, {
      headers: {
        Origin: "capacitor://localhost",
        "X-Forwarded-For": "100.88.12.34",
        "Tailscale-User-Login": "user@example.com",
        Authorization: `Bearer ${connectBody.pairToken}`,
      },
    });
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
    const statusBody = (await statusRes.json()) as {
      ok: boolean;
      enabled: boolean;
      platform: string;
      hostname: string;
      uptimeSec: number;
      cpuLoad: [number, number, number];
      memory: { totalBytes: number; usedBytes: number; usedPct: number };
      battery: { pct: number; charging: boolean } | null;
      frontmostApp: string | null;
      caffeinateActive: boolean;
      recentActions: Array<{ id: string; action: string; detail: string; at: number; ok: boolean }>;
    };
    expect(statusBody.ok).toBe(true);
    expect(statusBody.enabled).toBe(true);
    expect(statusBody.platform).toBe(process.platform);
    expect(typeof statusBody.hostname).toBe("string");
    expect(statusBody.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(statusBody.cpuLoad).toHaveLength(3);
    expect(statusBody.memory.totalBytes).toBeGreaterThan(0);
    expect(statusBody.caffeinateActive).toBe(false);
    expect(Array.isArray(statusBody.recentActions)).toBe(true);

    // 5b. Invalid JSON body on /api/remote-control/action returns 400 (never 500)
    const badJsonAction = await fetch(`${srv.baseUrl}/api/remote-control/action`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "100.88.12.34",
        Authorization: `Bearer ${connectBody.pairToken}`,
      },
      body: "{not-valid-json",
    });
    expect(badJsonAction.status).toBe(400);

    // 6. Action payload validation returns 400 cleanly
    const unknownAction = await fetch(`${srv.baseUrl}/api/remote-control/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "self_destruct" }),
    });
    expect(unknownAction.status).toBe(400);

    const badVolume = await fetch(`${srv.baseUrl}/api/remote-control/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "volume_set", level: 150 }),
    });
    expect(badVolume.status).toBe(400);

    const badClick = await fetch(`${srv.baseUrl}/api/remote-control/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "click", x: 1.5, y: 0.5 }),
    });
    expect(badClick.status).toBe(400);

    const badHotkey = await fetch(`${srv.baseUrl}/api/remote-control/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "hotkey", keys: "" }),
    });
    expect(badHotkey.status).toBe(400);

    // 7. toggle_caffeinate works on darwin and is recorded in recentActions
    if (process.platform === "darwin") {
      const caffOn = await fetch(`${srv.baseUrl}/api/remote-control/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle_caffeinate", active: true }),
      });
      expect(caffOn.status).toBe(200);
      const caffOnBody = (await caffOn.json()) as { ok: boolean; caffeinateActive: boolean };
      expect(caffOnBody.ok).toBe(true);
      expect(caffOnBody.caffeinateActive).toBe(true);

      const statusAfterOn = (await (await fetch(`${srv.baseUrl}/api/remote-control/status`)).json()) as typeof statusBody;
      expect(statusAfterOn.caffeinateActive).toBe(true);
      expect(statusAfterOn.recentActions.length).toBeGreaterThanOrEqual(1);
      expect(statusAfterOn.recentActions[0]?.action).toBe("toggle_caffeinate");

      // Turning off remoteControlEnabled automatically stops caffeinate and re-engages 403 gate
      const disableRes = await fetch(`${srv.baseUrl}/api/connect/mobile/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remoteControlEnabled: false }),
      });
      expect(disableRes.status).toBe(200);
      expect((await fetch(`${srv.baseUrl}/api/remote-control/status`)).status).toBe(403);

      // Re-enable and verify caffeinate was stopped
      await fetch(`${srv.baseUrl}/api/connect/mobile/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remoteControlEnabled: true }),
      });
      const statusAfterReenable = (await (await fetch(`${srv.baseUrl}/api/remote-control/status`)).json()) as typeof statusBody;
      expect(statusAfterReenable.caffeinateActive).toBe(false);
    }
  });

  it("generates threepacedev:// pairing URI in Dev Cockpit mode and gates prod Tailscale inheritance on forwardedPorts", async () => {
    const prevMode = process.env.THREE_PACE_MODE;
    process.env.THREE_PACE_MODE = "dev";
    try {
      const dataDir = makeTempDir();
      const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
      serversToClose.push(srv);

      const connectRes = await fetch(`${srv.baseUrl}/api/connect/mobile`);
      expect(connectRes.status).toBe(200);
      const connect = (await connectRes.json()) as {
        ok: boolean;
        devCockpit: boolean;
        pairUri: string;
        deviceName: string;
        pairTokenCreatedAt: number;
        pairTokenRotatedAt: number | null;
        pairedDevices: unknown[];
      };
      expect(connect.ok).toBe(true);
      expect(connect.devCockpit).toBe(true);
      expect(connect.deviceName).toBe("3pace Dev");
      expect(connect.pairUri).toMatch(/^threepacedev:\/\/pair\?lan=/);
      expect(connect.pairUri).toContain("name=3pace%20Dev");
      expect(connect.pairTokenCreatedAt).toBeGreaterThan(0);
      expect(connect.pairTokenRotatedAt).toBeNull();
      expect(Array.isArray(connect.pairedDevices)).toBe(true);

      const pairingRes = await fetch(`${srv.baseUrl}/api/pairing/info`);
      expect(pairingRes.status).toBe(200);
      const pairing = (await pairingRes.json()) as { mobileUrl: string; deviceName: string };
      expect(pairing.mobileUrl).toContain("?view=mobile&devCockpit=1");
      expect(pairing.deviceName).toBe("3pace Dev");

      // Parse forwardedPorts from embedded tailnet JSON event
      const ev = parseEmbeddedTailnetEvent(
        JSON.stringify({
          event: "connected",
          tailscaleIp: "100.93.99.95",
          dnsName: "3pace.tailbb651c.ts.net.",
          url: "http://100.93.99.95:19300",
          forwardedPorts: [19300, 19310],
        }),
      );
      expect(ev?.forwardedPorts).toEqual([19300, 19310]);

      // Prod Tailscale running WITHOUT :19310 forwarded must NOT falsely report Dev connected
      const mgrNoForward = new RemoteAccessManager(makeTempDir(), () => 19310, {
        autoStart: false,
        probeProdFn: async () => ({
          tailscaleConnected: true,
          tailscaleIp: "100.93.99.95",
          tailscaleDnsName: "3pace.tailbb651c.ts.net",
          forwardedPorts: [19300],
        }),
      });
      const stNoForward = await mgrNoForward.getMobileConnectStatus("Mac");
      expect(stNoForward.tailscaleConnected).toBe(false);
      expect(stNoForward.tailscaleInheritedFromProd).toBe(false);
      expect(stNoForward.tailscaleDevForwardReady).toBe(false);
      expect(stNoForward.prodTailscaleIp).toBe("100.93.99.95");
      expect(stNoForward.pairUri).not.toContain("tailscale=");

      // Prod Tailscale running WITH :19310 forwarded cleanly inherits :19310 into threepacedev://pair
      const mgrWithForward = new RemoteAccessManager(makeTempDir(), () => 19310, {
        autoStart: false,
        probeProdFn: async () => ({
          tailscaleConnected: true,
          tailscaleIp: "100.93.99.95",
          tailscaleDnsName: "3pace.tailbb651c.ts.net",
          forwardedPorts: [19300, 19310],
        }),
      });
      const stWithForward = await mgrWithForward.getMobileConnectStatus("Mac");
      expect(stWithForward.tailscaleConnected).toBe(true);
      expect(stWithForward.tailscaleInheritedFromProd).toBe(true);
      expect(stWithForward.tailscaleDevForwardReady).toBe(true);
      expect(stWithForward.tailscaleUrl).toBe("http://100.93.99.95:19310");
      expect(stWithForward.pairUri).toContain(
        `tailscale=${encodeURIComponent("http://100.93.99.95:19310")}`,
      );
    } finally {
      if (prevMode === undefined) delete process.env.THREE_PACE_MODE;
      else process.env.THREE_PACE_MODE = prevMode;
    }
  });

  it("issues per-device pairing tokens, supports single-device revocation without affecting siblings, and allows re-pairing", async () => {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    const cfgRes = await fetch(`${srv.baseUrl}/api/connect/mobile`);
    const { pairToken } = (await cfgRes.json()) as { pairToken: string };

    // Pair two independent iOS devices using the master pairToken
    const pairA = await fetch(`${srv.baseUrl}/api/connect/mobile/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "100.93.99.10",
        Authorization: `Bearer ${pairToken}`,
      },
      body: JSON.stringify({
        deviceId: "ios-dev-iphone-a",
        deviceName: "iPhone 16 Pro Max",
        platform: "ios",
        channel: "lan",
      }),
    });
    expect(pairA.status).toBe(200);
    const bodyA = (await pairA.json()) as { ok: boolean; deviceId: string; deviceToken: string };
    expect(bodyA.ok).toBe(true);
    expect(bodyA.deviceId).toBe("ios-dev-iphone-a");
    expect(bodyA.deviceToken).toMatch(/^[a-f0-9]{64}$/);
    expect(bodyA.deviceToken).not.toBe(pairToken);

    const pairB = await fetch(`${srv.baseUrl}/api/connect/mobile/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "100.93.99.11",
        Authorization: `Bearer ${pairToken}`,
      },
      body: JSON.stringify({
        deviceId: "ios-dev-yaki",
        deviceName: "yaki",
        platform: "ios",
        channel: "tailscale",
      }),
    });
    expect(pairB.status).toBe(200);
    const bodyB = (await pairB.json()) as { ok: boolean; deviceId: string; deviceToken: string };
    expect(bodyB.deviceToken).not.toBe(bodyA.deviceToken);

    // Both device tokens authenticate external/proxied requests
    const authA1 = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: {
        "cf-connecting-ip": "100.93.99.10",
        Authorization: `Bearer ${bodyA.deviceToken}`,
        "X-ThreePace-Device-Id": "ios-dev-iphone-a",
      },
    });
    expect(authA1.status).toBe(200);

    const authB1 = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: {
        "cf-connecting-ip": "100.93.99.11",
        Authorization: `Bearer ${bodyB.deviceToken}`,
        "X-ThreePace-Device-Id": "ios-dev-yaki",
      },
    });
    expect(authB1.status).toBe(200);

    // Revoke ONLY device A
    const revokeRes = await fetch(`${srv.baseUrl}/api/connect/mobile/devices/ios-dev-iphone-a`, {
      method: "DELETE",
    });
    expect(revokeRes.status).toBe(200);
    const revokeBody = (await revokeRes.json()) as {
      ok: boolean;
      revoked: boolean;
      remainingCount: number;
      status: { pairedDevices: Array<{ id: string }> };
    };
    expect(revokeBody.ok).toBe(true);
    expect(revokeBody.revoked).toBe(true);
    expect(revokeBody.remainingCount).toBe(1);
    expect(revokeBody.status.pairedDevices.map((d) => d.id)).toEqual(["ios-dev-yaki"]);

    // Device A is now immediately blocked (401 device_revoked) while Device B still works (200)
    const authA2 = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: {
        "cf-connecting-ip": "100.93.99.10",
        Authorization: `Bearer ${bodyA.deviceToken}`,
        "X-ThreePace-Device-Id": "ios-dev-iphone-a",
      },
    });
    expect(authA2.status).toBe(401);
    const errA2 = (await authA2.json()) as { error: string };
    expect(errA2.error).toBe("device_revoked");

    // Even on private LAN (with requireLanAuth=false), a revoked X-ThreePace-Device-Id is blocked
    const fakeLanReq = {
      method: "GET",
      headers: { "x-threepace-device-id": "ios-dev-iphone-a" },
      socket: { remoteAddress: "192.168.1.42" },
    } as unknown as IncomingMessage;
    const diskCfg = loadRemoteAccessConfig(dataDir);
    const lanCheck = checkApiBearerAuth(fakeLanReq, new URL("http://192.168.1.10:19310/api/bootstrap"), diskCfg);
    expect(lanCheck.allowed).toBe(false);
    expect(lanCheck.error).toBe("device_revoked");

    const authB2 = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: {
        "cf-connecting-ip": "100.93.99.11",
        Authorization: `Bearer ${bodyB.deviceToken}`,
        "X-ThreePace-Device-Id": "ios-dev-yaki",
      },
    });
    expect(authB2.status).toBe(200);

    // Re-pairing device A with the master pairToken re-authorizes it with a fresh token
    const rePairA = await fetch(`${srv.baseUrl}/api/connect/mobile/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "100.93.99.10",
        Authorization: `Bearer ${pairToken}`,
        "X-ThreePace-Device-Id": "ios-dev-iphone-a",
      },
      body: JSON.stringify({
        deviceId: "ios-dev-iphone-a",
        deviceName: "iPhone 16 Pro Max",
        platform: "ios",
      }),
    });
    expect(rePairA.status).toBe(200);
    const rePairBodyA = (await rePairA.json()) as { deviceToken: string };
    expect(rePairBodyA.deviceToken).not.toBe(bodyA.deviceToken);

    const authA3 = await fetch(`${srv.baseUrl}/api/bootstrap`, {
      headers: {
        "cf-connecting-ip": "100.93.99.10",
        Authorization: `Bearer ${rePairBodyA.deviceToken}`,
        "X-ThreePace-Device-Id": "ios-dev-iphone-a",
      },
    });
    expect(authA3.status).toBe(200);
  });
});
