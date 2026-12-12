import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addEngineAccount,
  deleteEngineAccount,
  extractAccountEmail,
  getEngineStatuses,
  updateEngineAccount,
} from "../ai/engines.ts";
import {
  clearLiveQuotaCache,
  computeClaudeKeychainServiceName,
  fetchAntigravityGeminiLiveQuota,
  hasDistinctAgyAuthState,
  resolveClaudeAccessToken,
  setCachedLiveQuota,
} from "../ai/quota-live.ts";
import { ThreePaceStore } from "../db.ts";
import { handleExtendedMutationRoute, waitForLoginChallenge } from "../routes-ext.ts";
import { runAssistantHeartbeatOnce } from "../runtime/assistant-heartbeat.ts";
import { writeComposioConfig } from "../runtime/composio.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";
import { gmailQueryAware } from "./gmail-mock-query.ts";

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature_placeholder`;
}

function simpleMatchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i += 1) {
    const pp = patParts[i]!;
    const actual = pathParts[i]!;
    if (pp.startsWith(":")) {
      params[pp.slice(1)] = actual;
    } else if (pp !== actual) {
      return null;
    }
  }
  return params;
}

describe("v0.5.0 Server Accounts, Email Heartbeat & Email/Login Cards", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let prevTestMode: string | undefined;
  let prevComposioApi: string | undefined;
  let prevComposioKey: string | undefined;

  beforeEach(() => {
    prevTestMode = process.env.THREE_PACE_TEST_MODE;
    prevComposioApi = process.env.THREE_PACE_COMPOSIO_API;
    prevComposioKey = process.env.COMPOSIO_API_KEY;
    process.env.THREE_PACE_TEST_MODE = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v050-"));
    store = new ThreePaceStore(tmpDir);
    clearLiveQuotaCache();
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    if (prevComposioApi === undefined) delete process.env.THREE_PACE_COMPOSIO_API;
    else process.env.THREE_PACE_COMPOSIO_API = prevComposioApi;
    if (prevComposioKey === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = prevComposioKey;
    clearLiveQuotaCache();
  });

  // ── 1. Claude Multi-Account Keychain Hash + Clean Deletion ─────────────────
  it("computes isolated Claude Keychain service name and deletes non-default Claude profile cleanly", async () => {
    const profileDir = path.join(tmpDir, "engine-profiles", "acc_claude_test1");
    const expectedHash = crypto
      .createHash("sha256")
      .update(path.resolve(profileDir))
      .digest("hex")
      .slice(0, 8);

    expect(computeClaudeKeychainServiceName(profileDir, false)).toBe(
      `Claude Code-credentials-${expectedHash}`,
    );
    expect(computeClaudeKeychainServiceName(os.homedir(), true)).toBe(
      "Claude Code-credentials",
    );

    // Non-default profile without credentials returns null (never falls back to default)
    fs.mkdirSync(profileDir, { recursive: true });
    expect(await resolveClaudeAccessToken(profileDir, false)).toBeNull();

    // Non-default profile with isolated .credentials.json resolves its own token
    fs.writeFileSync(
      path.join(profileDir, ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-isolated-token" } }),
      "utf8",
    );
    expect(await resolveClaudeAccessToken(profileDir, false)).toBe("sk-ant-oat01-isolated-token");

    // Add & delete non-default Claude account cleans up profileDir
    const added = addEngineAccount(tmpDir, {
      engine: "claude",
      label: "Claude Work",
    });
    expect(fs.existsSync(added.account.profileDir)).toBe(true);
    const del = deleteEngineAccount(tmpDir, added.account.id);
    expect(del.ok).toBe(true);
    expect(del.deletedId).toBe(added.account.id);
    expect(fs.existsSync(added.account.profileDir)).toBe(false);
  });

  // ── 2. Antigravity / Gemini Multi-Account Quota Isolation ──────────────────
  it("returns null for unauthenticated non-default Antigravity/Gemini profile instead of duplicating default quota", async () => {
    // Seed default Gemini cached quota (e.g. 5h 94% / 7d 91%)
    setCachedLiveQuota("gemini", os.homedir(), {
      fiveHourAvailable: true,
      fiveHourUsedPct: 6,
      fiveHourLeftPct: 94,
      fiveHourResetsAt: "2026-12-07T20:00:00.000Z",
      sevenDayAvailable: true,
      weeklyUsedPct: 9,
      sevenDayLeftPct: 91,
      sevenDayResetsAt: "2026-12-14T00:00:00.000Z",
      planLabel: "Antigravity · Gemini",
      liveCheckedAt: new Date().toISOString(),
    });

    const emptyProfileDir = path.join(tmpDir, "engine-profiles", "acc_gemini_empty");
    fs.mkdirSync(emptyProfileDir, { recursive: true });

    expect(hasDistinctAgyAuthState(emptyProfileDir)).toBe(false);
    const nonDefaultQuota = await fetchAntigravityGeminiLiveQuota(emptyProfileDir, false);
    expect(nonDefaultQuota).toBeNull();

    // When the isolated profile has its own oauth_creds.json, hasDistinctAgyAuthState becomes true
    fs.mkdirSync(path.join(emptyProfileDir, ".gemini"), { recursive: true });
    fs.writeFileSync(
      path.join(emptyProfileDir, ".gemini", "oauth_creds.json"),
      JSON.stringify({ access_token: "ya29.isolated-token", email: "second@example.com" }),
      "utf8",
    );
    expect(hasDistinctAgyAuthState(emptyProfileDir)).toBe(true);
  });

  // ── 3. Extract & Expose Account Email + Currency Persistence ───────────────
  it("extracts account email for Codex, Claude, Gemini and persists currency on updateEngineAccount", () => {
    // Codex (JWT payload with email + profile.email)
    const codexAcc = addEngineAccount(tmpDir, { engine: "codex", label: "Codex Biz" });
    fs.writeFileSync(
      path.join(codexAcc.account.profileDir, "auth.json"),
      JSON.stringify({
        tokens: {
          id_token: makeFakeJwt({
            email: "codex.user@company.com",
            "https://api.openai.com/profile": { email: "codex.user@company.com" },
          }),
        },
      }),
      "utf8",
    );
    expect(extractAccountEmail("codex", codexAcc.account.profileDir, false)).toBe(
      "codex.user@company.com",
    );

    // Claude (.claude.json oauthAccount.emailAddress)
    const claudeAcc = addEngineAccount(tmpDir, { engine: "claude", label: "Claude Pro" });
    fs.writeFileSync(
      path.join(claudeAcc.account.profileDir, ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "claude.dev@anthropic-user.io" } }),
      "utf8",
    );
    expect(extractAccountEmail("claude", claudeAcc.account.profileDir, false)).toBe(
      "claude.dev@anthropic-user.io",
    );

    // Gemini (google_accounts.json + oauth_creds.json)
    const geminiAcc = addEngineAccount(tmpDir, { engine: "gemini", label: "Gemini Work" });
    fs.mkdirSync(path.join(geminiAcc.account.profileDir, ".gemini"), { recursive: true });
    fs.writeFileSync(
      path.join(geminiAcc.account.profileDir, ".gemini", "google_accounts.json"),
      JSON.stringify({ active: "gemini.team@gmail.com" }),
      "utf8",
    );
    expect(extractAccountEmail("gemini", geminiAcc.account.profileDir, false)).toBe(
      "gemini.team@gmail.com",
    );

    // Currency persistence across supported currencies
    const updated = updateEngineAccount(tmpDir, claudeAcc.account.id, {
      monthlyCostUsd: 140,
      currency: "CNY",
      billingCycle: "monthly",
    });
    expect(updated.account?.currency).toBe("CNY");
    expect(updated.account?.email).toBe("claude.dev@anthropic-user.io");

    // Verify getEngineStatuses exposes both email and persisted currency
    const statuses = getEngineStatuses(tmpDir, store);
    const codexProfile = statuses
      .find((s) => s.engine === "codex")
      ?.accounts?.find((a) => a.id === codexAcc.account.id);
    const claudeProfile = statuses
      .find((s) => s.engine === "claude")
      ?.accounts?.find((a) => a.id === claudeAcc.account.id);
    const geminiProfile = statuses
      .find((s) => s.engine === "gemini")
      ?.accounts?.find((a) => a.id === geminiAcc.account.id);

    expect(codexProfile?.email).toBe("codex.user@company.com");
    expect(claudeProfile?.email).toBe("claude.dev@anthropic-user.io");
    expect(claudeProfile?.currency).toBe("CNY");
    expect(geminiProfile?.email).toBe("gemini.team@gmail.com");

    // Update currency to HKD / JPY / SGD
    for (const curr of ["HKD", "EUR", "GBP", "JPY", "SGD", "USD"]) {
      const res = updateEngineAccount(tmpDir, codexAcc.account.id, { currency: curr });
      expect(res.account?.currency).toBe(curr);
    }
  });

  // ── 4 & 5. Composio Gmail Heartbeat Polling + Email Send Card + Login Card ─
  describe("with mock Composio Gmail server", () => {
    let mockServer: http.Server;
    let mockOrigin = "";
    let sentEmails: Array<Record<string, unknown>> = [];
    let fetchEmailsMode: "normal" | "otp" | "error" = "normal";

    beforeEach(async () => {
      sentEmails = [];
      fetchEmailsMode = "normal";

      mockServer = http.createServer(gmailQueryAware(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const body = rawBody.trim() ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = url.pathname;

        const send = (status: number, payload: unknown) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(payload));
        };

        if (req.method === "POST" && pathname === "/api/v3.1/tool_router/session") {
          return send(200, {
            session_id: "trs_v050_mock",
            mcp: { url: `${mockOrigin}/mcp/trs_v050_mock` },
          });
        }
        if (req.method === "GET" && pathname === "/api/v3.1/tool_router/session/trs_v050_mock") {
          return send(200, {
            session_id: "trs_v050_mock",
            mcp: { url: `${mockOrigin}/mcp/trs_v050_mock` },
          });
        }
        if (req.method === "GET" && pathname === "/api/v3.1/tool_router/session/trs_v050_mock/toolkits") {
          return send(200, {
            items: [{ slug: "gmail", name: "Gmail", is_connected: true }],
          });
        }
        if (req.method === "GET" && (pathname === "/api/v3.1/connected_accounts" || pathname === "/api/v3/connected_accounts")) {
          return send(200, {
            items: [
              {
                id: "ca_gmail_1",
                status: "ACTIVE",
                toolkit: { slug: "gmail" },
                user_id: "3pace_test_user",
              },
            ],
          });
        }
        if (req.method === "GET" && pathname === "/api/v3/toolkits") {
          return send(200, { items: [] });
        }
        if (req.method === "POST" && pathname === "/api/v3/tools/execute/GMAIL_FETCH_EMAILS") {
          if (fetchEmailsMode === "error") {
            return send(500, { error: "Simulated upstream failure" });
          }
          if (fetchEmailsMode === "otp") {
            return send(200, {
              successful: true,
              data: {
                messages: [
                  {
                    messageId: "msg_otp_1",
                    sender: "no-reply@acme-cloud.io",
                    subject: "Acme Cloud Verification Code",
                    messageText: "Your one-time login verification code is 482917. Expires in 10 minutes.",
                    messageTimestamp: new Date().toISOString(),
                  },
                ],
              },
            });
          }
          return send(200, {
            successful: true,
            data: {
              messages: [
                {
                  messageId: "msg_urgent_1",
                  sender: "finance@acme.com",
                  subject: "Urgent: Q4 Invoice Approval Required",
                  messageText: "Please approve invoice #INV-9921 before Friday deadline.",
                  messageTimestamp: new Date().toISOString(),
                },
                {
                  messageId: "msg_spam_1",
                  sender: "promo@shop.example",
                  subject: "限时抢购 满减优惠券",
                  messageText: "点击退订 unsubscribe 广告促销",
                  messageTimestamp: new Date().toISOString(),
                },
              ],
            },
          });
        }
        if (req.method === "POST" && pathname === "/api/v3/tools/execute/GMAIL_SEND_EMAIL") {
          sentEmails.push(body);
          return send(200, {
            successful: true,
            data: { id: "sent_gmail_msg_1", status: "SENT" },
          });
        }
        if (req.method === "POST" && pathname === "/mcp/trs_v050_mock") {
          return send(500, { error: { message: "MCP fallback not expected unless REST fails" } });
        }

        return send(404, { error: `Unhandled ${req.method} ${pathname}` });
      }));

      await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
      const addr = mockServer.address() as AddressInfo;
      mockOrigin = `http://127.0.0.1:${addr.port}`;
      process.env.THREE_PACE_COMPOSIO_API = `${mockOrigin}/api/v3.1`;
      writeComposioConfig(tmpDir, {
        apiKey: "ak_test_v050_key",
        userId: "3pace_test_user",
        accountSlots: [
          {
            id: "slot_gmail_v050",
            appSlug: "gmail",
            label: "Gmail",
            userId: "3pace_test_user",
            status: "connected",
          },
        ],
      });
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it("polls real unread Composio Gmail messages during Celine heartbeat and filters spam", async () => {
      const res = await runAssistantHeartbeatOnce(store, tmpDir, { force: true });
      expect(res.ok).toBe(true);
      expect(res.createdCount).toBeGreaterThanOrEqual(1);

      const inbox = store.getSnapshot().inbox ?? [];
      const mailboxItems = inbox.filter((i) => i.bucket === "mailbox");
      expect(mailboxItems.some((i) => i.id === "hb_mail_gmail_msg_urgent_1")).toBe(true);
      expect(mailboxItems.some((i) => i.id === "hb_mail_gmail_msg_spam_1")).toBe(false);
      const urgent = mailboxItems.find((i) => i.id === "hb_mail_gmail_msg_urgent_1");
      expect(urgent?.sourceChannel).toBe("gmail");
      expect(urgent?.title).toContain("Q4 Invoice Approval");
    });

    it("handles Composio Gmail polling errors gracefully without breaking heartbeat", async () => {
      fetchEmailsMode = "error";
      const res = await runAssistantHeartbeatOnce(store, tmpDir, { force: true });
      expect(res.ok).toBe(true);
    });

    it("supports email_send_confirm card creation, user-edited approval sending via Composio, and denial", async () => {
      // Registered in TOOL_DESCRIPTORS
      expect(TOOL_DESCRIPTORS.some((t) => t.name === "request_email_send_card")).toBe(true);
      expect(TOOL_DESCRIPTORS.some((t) => t.name === "request_login_card")).toBe(true);

      // Create via tool-registry
      const toolRes = invokeRegisteredTool(store, {
        tool: "request_email_send_card",
        args: {
          to: "alice@example.com",
          subject: "Draft Subject",
          body: "Draft Body",
        },
      });
      expect(toolRes.ok).toBe(true);
      expect(toolRes.code).toBe("EMAIL_CONFIRM_REQUIRED");
      const cardId1 = String(toolRes.data?.cardId ?? "");
      expect(cardId1).toMatch(/^card_/);

      // Approve with user edits via POST /api/cards/:cardId/resolve-email
      const resolveRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${cardId1}/resolve-email`,
        {
          decision: "approve",
          to: "alice.updated@example.com",
          cc: "bob@example.com",
          subject: "Final Subject",
          body: "Final Approved Body",
        },
        simpleMatchPath,
      );
      expect(resolveRes.handled).toBe(true);
      expect(resolveRes.status).toBe(200);
      const payload = resolveRes.payload as { ok: boolean; sent: boolean; status: string };
      expect(payload.ok).toBe(true);
      expect(payload.sent).toBe(true);
      expect(payload.status).toBe("approved_once");

      // Verify Composio GMAIL_SEND_EMAIL was called with the edited values
      expect(sentEmails.length).toBe(1);
      const sentArgs = sentEmails[0]?.arguments as Record<string, unknown>;
      expect(sentArgs.recipient_email).toBe("alice.updated@example.com");
      expect(sentArgs.cc).toBe("bob@example.com");
      expect(sentArgs.subject).toBe("Final Subject");
      expect(sentArgs.body).toBe("Final Approved Body");

      // Create another via HTTP POST /api/cards/email-send and deny it
      const createHttp = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        "/api/cards/email-send",
        {
          to: "charlie@example.com",
          subject: "Cancel Me",
          body: "Should not be sent",
        },
        simpleMatchPath,
      );
      expect(createHttp.status).toBe(200);
      const cardId2 = ((createHttp.payload as { card: { id: string } }).card).id;

      const denyRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${cardId2}/resolve-email`,
        { decision: "deny" },
        simpleMatchPath,
      );
      expect(denyRes.status).toBe(200);
      expect((denyRes.payload as { status: string; sent: boolean }).status).toBe("denied");
      expect((denyRes.payload as { sent: boolean }).sent).toBe(false);
      expect(sentEmails.length).toBe(1);
    });

    it("supports login_challenge card with in-memory credentials + Gmail OTP fetch without persisting secrets", async () => {
      fetchEmailsMode = "otp";
      const secretPassword = "SuperSecret!Password#9988";

      const createRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        "/api/cards/login-challenge",
        {
          siteName: "Acme Cloud",
          url: "https://acme-cloud.io/login",
          fields: [
            { name: "email", label: "Email", kind: "email", required: true },
            { name: "password", label: "Password", kind: "password", required: true },
            { name: "otp", label: "6-Digit Code", kind: "otp", required: true },
          ],
          canFetchEmailOtp: true,
          emailHint: "no-reply@acme-cloud.io",
        },
        simpleMatchPath,
      );
      expect(createRes.handled).toBe(true);
      expect(createRes.status).toBe(200);
      const cardId = (createRes.payload as { card: { id: string } }).card.id;

      // Register in-memory waiter before submitting
      const waiterPromise = waitForLoginChallenge(cardId, 5_000);

      const submitRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${cardId}/submit-login`,
        {
          values: {
            email: "user@acme-cloud.io",
            password: secretPassword,
          },
          fetchEmailOtp: true,
        },
        simpleMatchPath,
      );
      expect(submitRes.handled).toBe(true);
      expect(submitRes.status).toBe(200);
      const submitPayload = submitRes.payload as {
        ok: boolean;
        status: string;
        otpFetched: boolean;
        filledFields: string[];
      };
      expect(submitPayload.ok).toBe(true);
      expect(submitPayload.status).toBe("signed_in");
      expect(submitPayload.otpFetched).toBe(true);
      expect(submitPayload.filledFields).toContain("otp");
      // Response must NEVER echo secret password
      expect(JSON.stringify(submitPayload)).not.toContain(secretPassword);
      expect(JSON.stringify(submitPayload)).not.toContain("482917");

      // Waiter receives credentials strictly in memory
      const delivered = await waiterPromise;
      expect(delivered?.ok).toBe(true);
      expect(delivered?.otpFetched).toBe(true);
      expect(delivered?.values.password).toBe(secretPassword);
      expect(delivered?.values.otp).toBe("482917");

      // Snapshot and SQLite DB on disk must NEVER contain the password or OTP
      const snapshotJson = JSON.stringify(store.getSnapshot());
      expect(snapshotJson).not.toContain(secretPassword);
      expect(snapshotJson).not.toContain("482917");

      const dbFiles = fs
        .readdirSync(tmpDir)
        .filter((f) => f.endsWith(".db") || f.endsWith(".sqlite") || f.endsWith(".db-wal"));
      for (const dbFile of dbFiles) {
        const rawBytes = fs.readFileSync(path.join(tmpDir, dbFile));
        expect(rawBytes.includes(Buffer.from(secretPassword))).toBe(false);
        expect(rawBytes.includes(Buffer.from("482917"))).toBe(false);
      }
    });
  });
});
