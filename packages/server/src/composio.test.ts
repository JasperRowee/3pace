import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "./db.ts";
import { handleComposioGetRoute, handleComposioMutationRoute } from "./routes-composio.ts";
import {
  COMPOSIO_MCP_SERVER_ID,
  CURATED_APPS,
  authorizeComposioApp,
  disconnectComposioApp,
  getComposioStatus,
  loadComposioConfig,
  saveComposioConfig,
} from "./runtime/composio.ts";
import { upsertVaultKey } from "./runtime/settings-store.ts";

function matchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i++) {
    const pat = patParts[i]!;
    const seg = pathParts[i]!;
    if (pat.startsWith(":")) {
      params[pat.slice(1)] = decodeURIComponent(seg);
    } else if (pat !== seg) {
      return null;
    }
  }
  return params;
}

describe("Composio API v3.1 Integration & 28-App Catalog", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let mockServer: http.Server;
  let mockOrigin: string;

  const prevApiEnv = process.env.THREE_PACE_COMPOSIO_API;
  const prevKeyEnv = process.env.COMPOSIO_API_KEY;

  let activeAccounts: Array<{ id: string; user_id?: string; toolkit: { slug: string }; status: string; alias?: string }>;
  let projectWideV3Accounts: Array<{ id: string; user_id?: string; toolkit: { slug: string }; status: string; alias?: string }>;
  let rejectToolRouterSession: boolean;
  let sessionCreateCount: number;
  let deletedAccountIds: string[];
  let lastLinkPayload: Record<string, unknown> | null;
  let lastSessionCreatePayload: Record<string, unknown> | null;
  let receivedApiKeys: string[];

  beforeEach(async () => {
    delete process.env.COMPOSIO_API_KEY;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-composio-test-"));

    activeAccounts = [
      { id: "ca_gmail_001", toolkit: { slug: "gmail" }, status: "ACTIVE", alias: "work@example.com" },
    ];
    projectWideV3Accounts = [];
    rejectToolRouterSession = false;
    sessionCreateCount = 0;
    deletedAccountIds = [];
    lastLinkPayload = null;
    lastSessionCreatePayload = null;
    receivedApiKeys = [];

    mockServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      const apiKey = String(req.headers["x-api-key"] ?? "");
      receivedApiKeys.push(apiKey);

      const url = new URL(req.url || "/", mockOrigin);
      const { pathname } = url;

      const send = (status: number, payload: unknown) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
      };

      if (!apiKey || apiKey === "ak_invalid") {
        return send(401, { error: { message: "Invalid API key" } });
      }

      if (req.method === "POST" && pathname === "/api/v3.1/tool_router/session") {
        if (rejectToolRouterSession) {
          return send(501, { error: { message: "Tool router v3.1 unavailable for legacy project key" } });
        }
        const multiAcc = body.multi_account as { enable?: boolean; require_explicit_selection?: boolean } | undefined;
        if (multiAcc?.enable === true && multiAcc.require_explicit_selection !== true) {
          return send(400, {
            error: { message: "require_explicit_selection must be true when multi_account.enable is true" },
          });
        }
        lastSessionCreatePayload = body;
        sessionCreateCount += 1;
        return send(200, {
          session_id: `trs_mock_${sessionCreateCount}`,
          user_id: body.user_id,
          mcp: {
            url: `${mockOrigin}/mcp/trs_mock_${sessionCreateCount}`,
          },
        });
      }

      const sessionGetMatch = matchPath(pathname, "/api/v3.1/tool_router/session/:sid");
      if (req.method === "GET" && sessionGetMatch?.sid) {
        return send(200, {
          session_id: sessionGetMatch.sid,
          mcp: {
            url: `${mockOrigin}/mcp/${sessionGetMatch.sid}`,
          },
        });
      }

      const sessionTkMatch = matchPath(pathname, "/api/v3.1/tool_router/session/:sid/toolkits");
      if (req.method === "GET" && sessionTkMatch?.sid) {
        return send(200, {
          items: [
            {
              slug: "gmail",
              connection: {
                is_active: activeAccounts.some((a) => a.toolkit.slug === "gmail" && a.status === "ACTIVE"),
              },
            },
            {
              slug: "github",
              connection: { is_active: false },
            },
          ],
        });
      }

      if (req.method === "GET" && pathname === "/api/v3.1/connected_accounts") {
        const requestedUser = url.searchParams.get("user_ids");
        if (requestedUser && activeAccounts.some((a) => a.user_id)) {
          return send(200, { items: activeAccounts.filter((a) => a.user_id === requestedUser) });
        }
        return send(200, { items: activeAccounts });
      }

      if (req.method === "GET" && pathname === "/api/v3/connected_accounts") {
        return send(200, { items: projectWideV3Accounts });
      }

      if (req.method === "GET" && pathname === "/api/v3/toolkits") {
        return send(200, {
          items: [
            { slug: "gmail", name: "Gmail" },
            { slug: "perplexityai", name: "Perplexity AI", description: "AI 联网深度搜索与引用问答", categories: ["data", "search"] },
            { slug: "attio", name: "Attio CRM", description: "新一代关系型客户与交易管道管理", categories: ["crm", "sales"] },
          ],
        });
      }

      const linkMatch = matchPath(pathname, "/api/v3.1/tool_router/session/:sid/link");
      if (req.method === "POST" && linkMatch?.sid) {
        lastLinkPayload = body;
        const slug = String(body.toolkit ?? "");
        return send(200, {
          connected_account_id: `ca_${slug}_${linkMatch.sid}_pending`,
          redirect_url: `${mockOrigin}/oauth/authorize?toolkit=${encodeURIComponent(slug)}`,
        });
      }

      const delMatch = matchPath(pathname, "/api/v3.1/connected_accounts/:accountId");
      if (req.method === "DELETE" && delMatch?.accountId) {
        expect(url.searchParams.get("revoke_on_delete")).toBe("true");
        deletedAccountIds.push(delMatch.accountId);
        activeAccounts = activeAccounts.filter((a) => a.id !== delMatch.accountId);
        return send(200, { status: "success", id: delMatch.accountId });
      }

      if (req.method === "POST" && pathname === "/mcp/trs_mock_1") {
        return send(200, {
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: {
            tools: [{ name: "GMAIL_SEND_EMAIL", description: "Send an email via Gmail" }],
          },
        });
      }

      return send(404, { error: `Unhandled mock route: ${req.method} ${pathname}` });
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = mockServer.address() as AddressInfo;
    mockOrigin = `http://127.0.0.1:${addr.port}`;
    process.env.THREE_PACE_COMPOSIO_API = `${mockOrigin}/api/v3.1`;

    store = new ThreePaceStore(tmpDir);
  });

  afterEach(async () => {
    store.close();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });

    if (prevApiEnv === undefined) delete process.env.THREE_PACE_COMPOSIO_API;
    else process.env.THREE_PACE_COMPOSIO_API = prevApiEnv;

    if (prevKeyEnv === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = prevKeyEnv;
  });

  it("returns unconfigured 85+ curated app catalog across all 7 categories without failing when no API key is set", async () => {
    expect(CURATED_APPS.length).toBeGreaterThanOrEqual(85);
    const categories = new Set(CURATED_APPS.map((a) => a.category));
    expect(categories).toEqual(
      new Set(["谷歌套件", "办公协作", "研发设计", "社交消息", "商业财务", "苹果与本地", "数据与云"]),
    );

    const getRes = await handleComposioGetRoute(store, "/api/composio/status");
    expect(getRes.handled).toBe(true);
    expect(getRes.status).toBe(200);

    const status = getRes.payload as Awaited<ReturnType<typeof getComposioStatus>>;
    expect(status.ok).toBe(true);
    expect(status.configured).toBe(false);
    expect(status.keyHint).toBeNull();
    expect(status.mcpUrl).toBeNull();
    expect(status.apps).toHaveLength(CURATED_APPS.length);
    expect(sessionCreateCount).toBe(0);
  });

  it("saves API key with 0600 permissions, masks keyHint, creates Tool Router session, merges dynamic v3 toolkits, and auto-registers mcp_composio_router", async () => {
    const rawSecret = "ak_live_super_secret_1234";
    const mutRes = await handleComposioMutationRoute(
      store,
      "POST",
      "/api/composio/config",
      { apiKey: rawSecret },
      matchPath,
    );
    expect(mutRes.handled).toBe(true);
    expect(mutRes.status).toBe(200);

    const status = mutRes.payload as Awaited<ReturnType<typeof getComposioStatus>>;
    expect(status.ok).toBe(true);
    expect(status.configured).toBe(true);
    expect(status.keyHint).toBe("ak_••••1234");
    expect(JSON.stringify(status)).not.toContain(rawSecret);
    expect(status.mcpUrl).toBe(`${mockOrigin}/mcp/trs_mock_1`);
    expect(sessionCreateCount).toBe(1);

    // Check 0600 file permissions on composio.json
    const configFilePath = path.join(tmpDir, "composio.json");
    expect(fs.existsSync(configFilePath)).toBe(true);
    const mode = fs.statSync(configFilePath).mode & 0o777;
    expect(mode).toBe(0o600);

    // Check auto-registered MCP server in ThreePaceStore
    const mcpEntry = store.getSnapshot().mcpServers.find((m) => m.id === COMPOSIO_MCP_SERVER_ID);
    expect(mcpEntry).toBeDefined();
    expect(mcpEntry?.name).toBe("Composio Connected Apps");
    expect(mcpEntry?.transport).toBe("http");
    expect(mcpEntry?.commandOrUrl).toBe(`${mockOrigin}/mcp/trs_mock_1`);
    expect(mcpEntry?.enabled).toBe(true);

    // Verify 88 curated + 2 dynamic v3 toolkits merge: gmail ACTIVE, github DISCONNECTED, perplexityai & attio dynamically merged
    expect(status.apps).toHaveLength(CURATED_APPS.length + 2);
    const gmail = status.apps.find((a) => a.slug === "gmail");
    const github = status.apps.find((a) => a.slug === "github");
    const perplexity = status.apps.find((a) => a.slug === "perplexityai");
    const attio = status.apps.find((a) => a.slug === "attio");
    expect(gmail?.connected).toBe(true);
    expect(gmail?.status).toBe("ACTIVE");
    expect(gmail?.accounts).toMatchObject([
      {
        id: "ca_gmail_001",
        appSlug: "gmail",
        label: "work@example.com",
        alias: "work@example.com",
        status: "connected",
      },
    ]);
    expect(github?.connected).toBe(false);
    expect(github?.status).toBe("DISCONNECTED");
    expect(perplexity?.category).toBe("数据与云");
    expect(attio?.category).toBe("商业财务");

    // Reuses existing session on subsequent status calls
    const statusAgain = await getComposioStatus(store);
    expect(statusAgain.configured).toBe(true);
    expect(sessionCreateCount).toBe(1);
  });

  it("generates OAuth redirectUrl, canonicalizes x -> twitter, relays MCP JSON-RPC, and disconnects accounts", async () => {
    await saveComposioConfig(store, { apiKey: "ak_live_oauth_9876" });

    // Authorize X -> canonicalized to twitter
    const authRes = await authorizeComposioApp(store, "x", "brand-account");
    expect(authRes.ok).toBe(true);
    expect(authRes.slug).toBe("twitter");
    expect(authRes.redirectUrl).toBe(`${mockOrigin}/oauth/authorize?toolkit=twitter`);
    expect(lastLinkPayload).toEqual({ toolkit: "twitter", alias: "brand-account" });

    // Relay MCP JSON-RPC request via routes-composio
    const mcpRes = await handleComposioMutationRoute(
      store,
      "POST",
      "/api/composio/mcp",
      { jsonrpc: "2.0", id: 42, method: "tools/list", params: {} },
      matchPath,
    );
    expect(mcpRes.handled).toBe(true);
    expect(mcpRes.status).toBe(200);
    expect((mcpRes.payload as { id: number }).id).toBe(42);

    // Disconnect gmail via DELETE /api/composio/connections/:slug
    const delRouteRes = await handleComposioMutationRoute(
      store,
      "DELETE",
      "/api/composio/connections/gmail",
      {},
      matchPath,
    );
    expect(delRouteRes.handled).toBe(true);
    expect(delRouteRes.status).toBe(200);
    expect(deletedAccountIds).toEqual(["ca_gmail_001"]);

    // Verify gmail is now disconnected
    const afterDisconnect = await disconnectComposioApp(store, "gmail");
    expect(afterDisconnect.disconnectedIds).toEqual([]);
    const updatedStatus = await getComposioStatus(store);
    expect(updatedStatus.apps.find((a) => a.slug === "gmail")?.connected).toBe(false);
  });

  it("enforces require_explicit_selection: true, picks up Vault COMPOSIO_API_KEY, and falls back to v3 connected_accounts", async () => {
    // 1) Vault COMPOSIO_API_KEY pickup + require_explicit_selection: true
    upsertVaultKey(store.dataDir, { name: "COMPOSIO_API_KEY", value: "ak_vault_key_7788" });
    activeAccounts = [
      {
        id: "ca_notion_001",
        user_id: "3pace_u_me",
        toolkit: { slug: "notion" },
        status: "ACTIVE",
        alias: "Workspace Docs",
      },
    ];

    const statusFromVault = await getComposioStatus(store);
    expect(statusFromVault.configured).toBe(true);
    expect(statusFromVault.keyHint).toBe("ak_••••7788");
    expect(statusFromVault.apps.find((a) => a.slug === "notion")?.connected).toBe(true);
    expect(statusFromVault.apps.find((a) => a.slug === "lark")).toBeUndefined();

    // 2) Fresh key save triggers POST /tool_router/session with require_explicit_selection: true
    const saved = await saveComposioConfig(store, { apiKey: "ak_manual_fresh_9900" });
    expect(saved.ok).toBe(true);
    expect(
      (lastSessionCreatePayload?.multi_account as { require_explicit_selection?: boolean } | undefined)
        ?.require_explicit_selection,
    ).toBe(true);

    // 3) Project-wide v3 connected_accounts auto-adoption when current user_id has 0 items
    activeAccounts = [];
    projectWideV3Accounts = [
      {
        id: "ca_github_proj_1",
        user_id: "3pace_project_owner_99",
        toolkit: { slug: "github" },
        status: "ACTIVE",
        alias: "demo-github",
      },
    ];
    const adoptedStatus = await getComposioStatus(store);
    expect(adoptedStatus.apps.find((a) => a.slug === "github")?.connected).toBe(true);
    expect(loadComposioConfig(store).userId).toBe("3pace_project_owner_99");

    // 4) Legacy key fallback when tool_router/session fails completely
    rejectToolRouterSession = true;
    fs.writeFileSync(
      path.join(tmpDir, "composio.json"),
      JSON.stringify({ apiKey: "ak_legacy_v3_key_1122", userId: "3pace_temp" }),
      "utf8",
    );
    const fallbackStatus = await getComposioStatus(store);
    expect(fallbackStatus.configured).toBe(true);
    expect(fallbackStatus.error).toBeUndefined();
    expect(fallbackStatus.apps.find((a) => a.slug === "github")?.connected).toBe(true);
    expect(loadComposioConfig(store).userId).toBe("3pace_project_owner_99");
  });

  it("supports multi-account slots via POST /api/composio/connect, syncs status across scoped userIds, renames via PATCH, and deletes a single slot via DELETE", async () => {
    await saveComposioConfig(store, { apiKey: "ak_multi_account_5566" });
    const baseUserId = loadComposioConfig(store).userId;

    // Seed primary connected account for gmail under baseUserId
    activeAccounts = [
      {
        id: "ca_gmail_primary",
        user_id: baseUserId,
        toolkit: { slug: "gmail" },
        status: "ACTIVE",
        alias: "工作主号",
      },
    ];

    // 1. Connect a second Gmail account with custom label via POST /api/composio/connect
    const connect2Res = await handleComposioMutationRoute(
      store,
      "POST",
      "/api/composio/connect",
      { appSlug: "gmail", label: "个人邮箱", createNewAccount: true },
      matchPath,
    );
    expect(connect2Res.handled).toBe(true);
    expect(connect2Res.status).toBe(200);
    const connect2Payload = connect2Res.payload as {
      ok: boolean;
      slug: string;
      redirectUrl: string;
      slot: { id: string; appSlug: string; label: string; userId: string; status: string };
    };
    expect(connect2Payload.ok).toBe(true);
    expect(connect2Payload.slug).toBe("gmail");
    expect(connect2Payload.slot.id).toMatch(/^cacc_/);
    expect(connect2Payload.slot.userId).toBe(`${baseUserId}__${connect2Payload.slot.id}`);
    expect(connect2Payload.slot.label).toBe("个人邮箱");
    expect(connect2Payload.slot.status).toBe("pending");

    // Verify slot persisted in composio.json
    const persistedAfterConnect = loadComposioConfig(store);
    expect(persistedAfterConnect.accountSlots).toHaveLength(1);
    expect(persistedAfterConnect.accountSlots?.[0]?.id).toBe(connect2Payload.slot.id);

    // 2. Simulate OAuth completion for the scoped userId -> GET /api/composio/status checks ALL slot userIds and flips slot to "connected"
    activeAccounts.push({
      id: "ca_gmail_personal_active",
      user_id: connect2Payload.slot.userId,
      toolkit: { slug: "gmail" },
      status: "ACTIVE",
      alias: "personal@gmail.com",
    });

    const statusRes = await handleComposioGetRoute(store, "/api/composio/status");
    expect(statusRes.status).toBe(200);
    const statusPayload = statusRes.payload as Awaited<ReturnType<typeof getComposioStatus>>;
    const gmailApp = statusPayload.apps.find((a) => a.slug === "gmail");
    expect(gmailApp?.connected).toBe(true);
    expect(gmailApp?.accounts).toHaveLength(2);
    const personalSlot = gmailApp?.accounts.find((a) => a.id === connect2Payload.slot.id);
    expect(personalSlot).toMatchObject({
      id: connect2Payload.slot.id,
      appSlug: "gmail",
      label: "个人邮箱",
      userId: connect2Payload.slot.userId,
      connectedAccountId: "ca_gmail_personal_active",
      status: "connected",
    });
    expect(typeof personalSlot?.connectedAt).toBe("number");

    // 3. Connect a 3rd account without explicit label -> auto-names "账号 3" (even when createNewAccount omitted because app already has accounts)
    const connect3Res = await handleComposioMutationRoute(
      store,
      "POST",
      "/api/composio/connect",
      { appSlug: "gmail" },
      matchPath,
    );
    expect(connect3Res.status).toBe(200);
    const connect3Payload = connect3Res.payload as {
      ok: boolean;
      slot: { id: string; label: string; userId: string };
    };
    expect(connect3Payload.slot.userId).toBe(`${baseUserId}__${connect3Payload.slot.id}`);
    expect(connect3Payload.slot.label).toBe("账号 3"); // primary + personal slot = 2 -> n+1 = 3

    // 4. Rename slot label via PATCH /api/composio/accounts/:slotId
    const patchRes = await handleComposioMutationRoute(
      store,
      "PATCH",
      `/api/composio/accounts/${encodeURIComponent(connect2Payload.slot.id)}`,
      { label: "副号 · 个人" },
      matchPath,
    );
    expect(patchRes.handled).toBe(true);
    expect(patchRes.status).toBe(200);
    expect((patchRes.payload as { slot: { label: string } }).slot.label).toBe("副号 · 个人");
    expect(
      loadComposioConfig(store).accountSlots?.find((s) => s.id === connect2Payload.slot.id)?.label,
    ).toBe("副号 · 个人");

    // 5. Delete specific slot via DELETE /api/composio/accounts/:slotId -> revokes remote account & removes only that slot
    const delRes = await handleComposioMutationRoute(
      store,
      "DELETE",
      `/api/composio/accounts/${encodeURIComponent(connect2Payload.slot.id)}`,
      {},
      matchPath,
    );
    expect(delRes.handled).toBe(true);
    expect(delRes.status).toBe(200);
    expect(deletedAccountIds).toContain("ca_gmail_personal_active");
    expect(
      loadComposioConfig(store).accountSlots?.some((s) => s.id === connect2Payload.slot.id),
    ).toBe(false);
    // Primary account remains connected
    const statusAfterDel = await getComposioStatus(store);
    const gmailAfterDel = statusAfterDel.apps.find((a) => a.slug === "gmail");
    expect(gmailAfterDel?.connected).toBe(true);
    expect(gmailAfterDel?.accounts.some((a) => a.id === "ca_gmail_primary")).toBe(true);
  });
});
