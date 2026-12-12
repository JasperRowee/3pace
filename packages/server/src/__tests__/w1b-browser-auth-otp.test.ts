import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActionCardPayload } from "@3pace/shared";
import { ThreePaceStore } from "../db.ts";
import { handleExtendedGetRoute, handleExtendedMutationRoute, waitForLoginChallenge } from "../routes-ext.ts";
import { classifySensitiveBrowserAction } from "../runtime/browser-sensitive-guard.ts";
import {
  dispatchLiveBrowserAction,
  getLiveBrowserStatus,
  setLiveBrowserRoomUrl,
} from "../runtime/live-browser.ts";
import {
  createCredentialVault,
  getSiteCredential,
  listSiteCredentials,
  normalizeCredentialOrigin,
  redeemCredentialRef,
  removeSiteCredential,
  saveSiteCredential,
  storeCredentialAndIssueRef,
} from "../runtime/credential-vault.ts";
import {
  AUTO_OTP_PERMISSION_KV_KEY,
  createStoreOtpResolverDeps,
  extractOtpCandidatesFromComposioPayload,
  extractOtpCodeFromText,
  extractOtpFromMessages,
  resolveOtp,
} from "../runtime/otp-resolver.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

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
      // ignore cleanup failures
    }
  }
});

function testMatchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i += 1) {
    const pat = patParts[i]!;
    const val = pParts[i]!;
    if (pat.startsWith(":")) {
      params[pat.slice(1)] = val;
    } else if (pat !== val) {
      return null;
    }
  }
  return params;
}

function seedTestBotAndThread(store: ThreePaceStore): { botId: string; threadId: string } {
  const existing = store.getSnapshot();
  if (existing.bots[0]) {
    const bot = existing.bots[0];
    return { botId: bot.id, threadId: bot.dmThreadId || existing.threads[0]?.id || "thr_test" };
  }
  const botId = "bot_test_1b";
  const threadId = "thr_test_1b";
  store.mutate("seed_test_1b", (draft) => {
    draft.me.assistantBotId = botId;
    draft.bots.push({
      id: botId,
      name: "TestBot",
      ownerId: draft.me.id,
      role: "assistant",
      avatarShape: "circle",
      avatarColor: "blue",
      dmThreadId: threadId,
      engine: "claude",
      model: "claude-sonnet-4-6",
      systemPrompt: "",
      busy: false,
      memoryGeneral: [],
      memoryPrivate: [],
      callPolicy: {
        allowFriendsToCall: true,
        exposeOwnerPrivateMemoryInGroups: false,
        customGuardrails: [],
      },
      createdAt: Date.now(),
    } as never);
    draft.threads.push({
      id: threadId,
      kind: "dm",
      targetId: botId,
      title: "TestBot",
      lastMessageAt: Date.now(),
      unread: 0,
    } as never);
    draft.messagesByThread[threadId] = [];
  });
  return { botId, threadId };
}

describe("Track 1B — Credential Vault (AES-256-GCM encrypted local storage)", () => {
  it("normalizes origins strictly to exact HTTPS origin (preserving subdomain & non-default port; rejecting non-https except localhost/127.0.0.1)", () => {
    expect(normalizeCredentialOrigin("https://App.Sub.GitHub.com:8443/login?next=/foo")).toBe("https://app.sub.github.com:8443");
    expect(normalizeCredentialOrigin("https://app.github.com:443/session")).toBe("https://app.github.com");
    expect(normalizeCredentialOrigin("portal.example.com.cn:8080/signin")).toBe("https://portal.example.com.cn:8080");
    expect(normalizeCredentialOrigin("http://localhost:3000/login")).toBe("http://localhost:3000");
    expect(normalizeCredentialOrigin("http://127.0.0.1:8080/auth")).toBe("http://127.0.0.1:8080");
    // Non-https remote origins and dangerous schemes MUST be rejected
    expect(normalizeCredentialOrigin("http://login.shop.co.uk/auth")).toBe("");
    expect(normalizeCredentialOrigin("http://example.com/login")).toBe("");
    expect(normalizeCredentialOrigin("javascript:alert(1)")).toBe("");
    expect(normalizeCredentialOrigin("file:///etc/passwd")).toBe("");
    expect(normalizeCredentialOrigin("")).toBe("");
  });

  it("encrypts, decrypts by exact origin only, lists metadata without secrets, and never uses CLI argv", () => {
    const dataDir = makeTempDir("3pace-vault-");
    const vault = createCredentialVault(dataDir);

    const meta = vault.save({
      origin: "https://app.github.com:443/session",
      username: "alice@example.com",
      password: "SuperSecretPassword!99",
    });

    expect(meta.origin).toBe("https://app.github.com");
    expect(meta.username).toBe("alice@example.com");
    expect(typeof meta.savedAt).toBe("number");

    // Verify ciphertext file & meta index do NOT contain plaintext secret
    const encRaw = fs.readFileSync(path.join(dataDir, "vault", "site-creds.enc"), "utf8");
    const metaRaw = fs.readFileSync(path.join(dataDir, "vault", "site-creds.meta.json"), "utf8");
    expect(encRaw).not.toContain("SuperSecretPassword!99");
    expect(metaRaw).not.toContain("SuperSecretPassword!99");
    expect(encRaw).toContain("aes-256-gcm");

    // Verify list returns metadata only (no password property)
    const listed = vault.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toEqual({
      origin: "https://app.github.com",
      username: "alice@example.com",
      savedAt: meta.savedAt,
    });
    expect("password" in (listed[0] as unknown as Record<string, unknown>)).toBe(false);

    // P0-2: Exact origin binding — different subdomain or apex MUST NOT match
    expect(vault.get("https://gist.github.com/login")).toBeNull();
    expect(vault.get("https://github.com/login")).toBeNull();
    expect(vault.get("https://app.github.com:8443/login")).toBeNull();

    // Exact origin matches
    const fetched = vault.get("https://app.github.com/settings");
    expect(fetched?.username).toBe("alice@example.com");
    expect(fetched?.password).toBe("SuperSecretPassword!99");

    // Verify remove deletes from encrypted store and meta index
    expect(vault.remove("https://app.github.com")).toBe(true);
    expect(vault.get("https://app.github.com")).toBeNull();
    expect(vault.list()).toHaveLength(0);
    expect(vault.remove("https://app.github.com")).toBe(false);
  });
});

describe("Track 1B — Sensitive Browser Action Guard", () => {
  it("classifies all 6 sensitive categories accurately", () => {
    expect(
      classifySensitiveBrowserAction(
        "browser_action",
        { action: "click", selector: 'button[data-testid="pay-now"]', text: "立即支付 ¥199" },
        "https://shop.example.com/checkout",
      )?.category,
    ).toBe("payment");

    expect(
      classifySensitiveBrowserAction(
        "browser_action",
        { action: "click", text: "确认转账" },
        "https://bank.example.com/transfer",
      )?.category,
    ).toBe("transfer");

    expect(
      classifySensitiveBrowserAction(
        "browser_action",
        { action: "click", selector: "#delete-account-btn", text: "Delete Account" },
        "https://app.example.com/settings",
      )?.category,
    ).toBe("delete");

    expect(
      classifySensitiveBrowserAction(
        "browser_action",
        { action: "click", text: "公开发布" },
        "https://blog.example.com/editor",
      )?.category,
    ).toBe("publish");

    expect(
      classifySensitiveBrowserAction(
        "browser_action",
        { action: "click", text: "Send Email" },
        "https://mail.example.com/compose",
      )?.category,
    ).toBe("external_send");

    expect(
      classifySensitiveBrowserAction(
        "browser_action",
        { action: "click", text: "Disable 2FA" },
        "https://account.example.com/security",
      )?.category,
    ).toBe("critical_settings");
  });

  it("ignores read-only and benign browser actions", () => {
    expect(classifySensitiveBrowserAction("browser_screenshot", {}, "https://shop.example.com/checkout")).toBeNull();
    expect(
      classifySensitiveBrowserAction("browser_action", { action: "scroll", deltaY: 400 }, "https://shop.example.com/checkout"),
    ).toBeNull();
    expect(
      classifySensitiveBrowserAction("browser_action", { action: "click", selector: ".nav-home", text: "首页" }, "https://example.com"),
    ).toBeNull();
    expect(
      classifySensitiveBrowserAction("browser_navigate", { url: "https://example.com/docs" }, "https://example.com/docs"),
    ).toBeNull();
  });

  it("pauses sensitive browser_action with permission_confirm card, binds authoritative page origin, rejects unbound/replayed cards, and resumes after one-time approval", () => {
    const dataDir = makeTempDir("3pace-guard-");
    const store = new ThreePaceStore(dataDir);
    const { botId, threadId } = seedTestBotAndThread(store);
    setLiveBrowserRoomUrl(threadId, "https://pay.shop.example.com/order/123");

    try {
      // 1. Sensitive action without approval -> emits permission_confirm with surface: "browser" & sensitiveAction
      const first = invokeRegisteredTool(store, {
        tool: "browser_action",
        botId,
        threadId,
        _skipAsyncDispatch: true,
        args: {
          action: "click",
          selector: "#confirm-pay",
          text: "确认支付",
          pageUrl: "https://pay.shop.example.com/order/123",
        },
      });
      expect(first.ok).toBe(false);
      expect(first.status).toBe("confirmation_required");
      const firstCard = first.actionCard as ActionCardPayload | undefined;
      expect(firstCard?.kind).toBe("permission_confirm");
      expect(firstCard?.surface).toBe("browser");
      expect(firstCard?.sensitiveAction).toEqual({
        category: "payment",
        origin: "https://pay.shop.example.com",
        tool: "browser_action",
      });
      expect(firstCard?.boundOperation?.tool).toBe("browser_action");
      expect(firstCard?.boundOperation?.fingerprint).toBeTruthy();

      const cardId = firstCard!.id;

      // Approve the card once in store
      store.mutate("approve_once_test", (draft) => {
        for (const msgs of Object.values(draft.messagesByThread)) {
          const msg = msgs.find((m) => m.actionCard?.id === cardId);
          if (msg?.actionCard) {
            msg.actionCard.status = "approved_once";
          }
        }
      });

      // 2. Modified args with the same approvedCardId MUST NOT bypass the bound fingerprint
      const tampered = invokeRegisteredTool(store, {
        tool: "browser_action",
        botId,
        threadId,
        approvedCardId: cardId,
        _skipAsyncDispatch: true,
        args: {
          action: "click",
          selector: "#confirm-pay-other",
          text: "确认支付 9999",
          pageUrl: "https://pay.shop.example.com/order/999",
        },
      });
      expect(tampered.ok).toBe(false);
      expect(tampered.status).toBe("confirmation_required");

      // 3. P1-2: Origin drift (live browser navigated to a different origin) MUST reject the old approvedCardId
      setLiveBrowserRoomUrl(threadId, "https://other.shop.example.com/order/123");
      const originDrifted = invokeRegisteredTool(store, {
        tool: "browser_action",
        botId,
        threadId,
        approvedCardId: cardId,
        _skipAsyncDispatch: true,
        args: {
          action: "click",
          selector: "#confirm-pay",
          text: "确认支付",
          pageUrl: "https://pay.shop.example.com/order/123",
        },
      });
      expect(originDrifted.ok).toBe(false);
      expect(originDrifted.status).toBe("confirmation_required");

      // 4. P1-2: Unbound browser card MUST NEVER authorize a sensitive browser action
      const unboundCardId = "card_unbound_browser_test";
      store.mutate("seed_unbound_card", (draft) => {
        draft.messagesByThread[threadId]?.push({
          id: "msg_unbound_card",
          threadId,
          senderId: botId,
          senderType: "bot",
          content: "unbound",
          createdAt: Date.now(),
          actionCard: {
            id: unboundCardId,
            kind: "permission_confirm",
            status: "approved_once",
            botId,
            botName: "TestBot",
            surface: "browser",
            targetName: "https://pay.shop.example.com",
            actionSummary: "unbound approval",
          },
        } as never);
      });
      setLiveBrowserRoomUrl(threadId, "https://pay.shop.example.com/order/123");
      const unboundAttempt = invokeRegisteredTool(store, {
        tool: "browser_action",
        botId,
        threadId,
        approvedCardId: unboundCardId,
        _skipAsyncDispatch: true,
        args: {
          action: "click",
          selector: "#confirm-pay",
          text: "确认支付",
          pageUrl: "https://pay.shop.example.com/order/123",
        },
      });
      expect(unboundAttempt.ok).toBe(false);
      expect(unboundAttempt.status).toBe("confirmation_required");

      // 5. Exact same args + matching live origin with approvedCardId succeeds once
      const approved = invokeRegisteredTool(store, {
        tool: "browser_action",
        botId,
        threadId,
        approvedCardId: cardId,
        _skipAsyncDispatch: true,
        args: {
          action: "click",
          selector: "#confirm-pay",
          text: "确认支付",
          pageUrl: "https://pay.shop.example.com/order/123",
        },
      });
      expect(approved.ok).toBe(true);
      expect(approved.status).toBe("executed");
      expect(approved.data?.revealScreen).toBe(false);

      // 6. Replaying the consumed approved_once card MUST fail
      const replayed = invokeRegisteredTool(store, {
        tool: "browser_action",
        botId,
        threadId,
        approvedCardId: cardId,
        _skipAsyncDispatch: true,
        args: {
          action: "click",
          selector: "#confirm-pay",
          text: "确认支付",
          pageUrl: "https://pay.shop.example.com/order/123",
        },
      });
      expect(replayed.ok).toBe(false);
      expect(replayed.status).toBe("confirmation_required");
    } finally {
      setLiveBrowserRoomUrl(threadId, "");
    }
  });

  it("P1-1: gates POST /api/browser/action and /api/browser/navigate through sensitive-action approval (MCP cannot bypass)", async () => {
    const dataDir = makeTempDir("3pace-mcp-gate-");
    const store = new ThreePaceStore(dataDir);
    const { botId, threadId } = seedTestBotAndThread(store);
    setLiveBrowserRoomUrl(threadId, "https://checkout.example.com/pay");

    try {
      const blockedAction = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        "/api/browser/action",
        {
          action: "click",
          selector: "#pay-now",
          text: "立即支付",
          roomId: threadId,
          botId,
        },
        testMatchPath,
      );
      expect(blockedAction.handled).toBe(true);
      expect(blockedAction.status).toBe(403);
      const actionPayload = blockedAction.payload as { ok?: boolean; requiresApproval?: boolean; cardId?: string };
      expect(actionPayload.ok).toBe(false);
      expect(actionPayload.requiresApproval).toBe(true);
      expect(actionPayload.cardId).toBeTruthy();

      const blockedNav = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        "/api/browser/navigate",
        {
          url: "https://checkout.example.com/checkout/confirm",
          roomId: threadId,
          botId,
        },
        testMatchPath,
      );
      expect(blockedNav.handled).toBe(true);
      expect(blockedNav.status).toBe(403);
      const navPayload = blockedNav.payload as { ok?: boolean; requiresApproval?: boolean; cardId?: string };
      expect(navPayload.ok).toBe(false);
      expect(navPayload.requiresApproval).toBe(true);
      expect(navPayload.cardId).toBeTruthy();
    } finally {
      setLiveBrowserRoomUrl(threadId, "");
    }
  });
});

describe("Track 1B — 3-Tier OTP Resolver", () => {
  it("extracts 4-8 digit OTP near verification keywords and ignores stale or non-OTP numbers", () => {
    const now = Date.now();
    expect(extractOtpCodeFromText("您的登录验证码为 482910，10分钟内有效")).toBe("482910");
    expect(extractOtpCodeFromText("Your GitHub verification code is 73910428.")).toBe("73910428");
    expect(extractOtpCodeFromText("Welcome to 2026 newsletter! Order #123456 shipped.")).toBeNull();

    const extracted = extractOtpFromMessages(
      [
        // Stale (15 min ago) — must be ignored
        { id: "old", subject: "验证码 111111", timestampMs: now - 15 * 60 * 1000 },
        // Recent (2 min ago)
        { id: "older_valid", subject: "Your verification code: 222222", timestampMs: now - 2 * 60 * 1000 },
        // Most recent (30 sec ago) — must win
        { id: "newest_valid", subject: "Security code: 884422", timestampMs: now - 30 * 1000 },
      ],
      now,
    );
    expect(extracted?.code).toBe("884422");
    expect(extracted?.messageId).toBe("newest_valid");
  });

  it("Tier 1 (auto-fetch): auto-fills from native mail-hub when auto-OTP permission is enabled", async () => {
    const dataDir = makeTempDir("3pace-otp-native-");
    const store = new ThreePaceStore(dataDir);
    store.setKv(AUTO_OTP_PERMISSION_KV_KEY, { enabled: true, updatedAt: Date.now() });

    const now = Date.now();
    fs.mkdirSync(path.join(dataDir, "mail-hub"), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "mail-hub", "mail-hub.json"),
      JSON.stringify({
        accounts: [{ id: "acc_1", email: "user@company.com", label: "公司邮箱", provider: "custom" }],
        imapMessages: [
          {
            id: "imap_1",
            accountId: "acc_1",
            accountEmail: "user@company.com",
            from: "no-reply@github.com",
            subject: "GitHub 验证码",
            plainBody: "您的验证码是 593821，请勿泄露。",
            timestampMs: now - 60_000,
          },
        ],
      }),
      "utf8",
    );

    const deps = createStoreOtpResolverDeps(store);
    const res = await resolveOtp({ emailHint: "user@company.com", siteName: "GitHub" }, deps);
    expect(res.tier).toBe(1);
    expect(res.status).toBe("auto_filled");
    if (res.status === "auto_filled") {
      expect(res.code).toBe("593821");
      expect(res.mailbox.kind).toBe("native");
    }
  });

  it("Tier 1 (auto-fetch): auto-fills from connected Composio Gmail payload", async () => {
    const dataDir = makeTempDir("3pace-otp-gmail-");
    const store = new ThreePaceStore(dataDir);
    store.setKv(AUTO_OTP_PERMISSION_KV_KEY, { enabled: true, updatedAt: Date.now() });

    const now = Date.now();
    const deps = createStoreOtpResolverDeps(store, {
      hasConnectedGmail: () => true,
      fetchGmailMessages: async () => ({
        ok: true,
        data: {
          messages: [
            {
              messageId: "gm_1",
              subject: "Your login verification code",
              snippet: "Use OTP 741852 to finish signing in.",
              internalDate: String(now - 45_000),
            },
          ],
        },
      }),
    });

    const candidates = extractOtpCandidatesFromComposioPayload({
      messages: [{ id: "gm_1", subject: "OTP", snippet: "code: 741852", internalDate: String(now) }],
    });
    expect(candidates).toHaveLength(1);

    const res = await resolveOtp({ siteName: "Linear" }, deps);
    expect(res.tier).toBe(1);
    expect(res.status).toBe("auto_filled");
    if (res.status === "auto_filled") {
      expect(res.code).toBe("741852");
      expect(res.mailbox.kind).toBe("composio_gmail");
    }
  });

  it("Tier 2 (permission request): prompts otp_permission when mailbox exists but permission is off, and allowOnce does not persist permission", async () => {
    const now = Date.now();
    const deps = {
      isAutoOtpEnabled: () => false,
      findMatchingMailbox: async () => ({ kind: "composio_gmail" as const, label: "Gmail (me@gmail.com)", email: "me@gmail.com" }),
      fetchRecentMessages: async () => [{ id: "m1", subject: "Verify", body: "Your OTP code is 902104", timestampMs: now - 10_000 }],
      now: () => now,
    };

    // Without allowOnce -> Tier 2 permission prompt
    const tier2 = await resolveOtp({ siteName: "Stripe" }, deps);
    expect(tier2.tier).toBe(2);
    expect(tier2.status).toBe("permission_required");
    if (tier2.status === "permission_required") {
      expect(tier2.otpMode).toBe("otp_permission");
      expect(tier2.otpSourceHint).toBe("Gmail (me@gmail.com)");
    }

    // With allowOnce -> retries Tier 1 for this request only
    const retry = await resolveOtp({ siteName: "Stripe", allowOnce: true }, deps);
    expect(retry.tier).toBe(1);
    expect(retry.status).toBe("auto_filled");
    if (retry.status === "auto_filled") {
      expect(retry.code).toBe("902104");
    }

    // Subsequent request without allowOnce still asks for permission
    const nextReq = await resolveOtp({ siteName: "Stripe" }, deps);
    expect(nextReq.tier).toBe(2);
  });

  it("Tier 3 (manual input): returns otp_manual when no mailbox exists or no code is found", async () => {
    const noMailbox = await resolveOtp(
      { siteName: "Unknown" },
      {
        isAutoOtpEnabled: () => true,
        findMatchingMailbox: async () => null,
        fetchRecentMessages: async () => [],
      },
    );
    expect(noMailbox.tier).toBe(3);
    expect(noMailbox.status).toBe("manual_required");
    if (noMailbox.status === "manual_required") {
      expect(noMailbox.otpMode).toBe("otp_manual");
      expect(noMailbox.reason).toBe("no_mailbox");
    }

    const noCode = await resolveOtp(
      { siteName: "Unknown" },
      {
        isAutoOtpEnabled: () => true,
        findMatchingMailbox: async () => ({ kind: "native", label: "收件箱" }),
        fetchRecentMessages: async () => [{ id: "m1", subject: "Hello", body: "No code here", timestampMs: Date.now() }],
      },
    );
    expect(noCode.tier).toBe(3);
    expect(noCode.status).toBe("manual_required");
    if (noCode.status === "manual_required") {
      expect(noCode.otpMode).toBe("otp_manual");
      expect(noCode.reason).toBe("no_code_found");
    }
  });
});

describe("Track 1B — Remember-Password Login Card, autoReuse, SSE Safety, Auth & Challenge-Time OTP", () => {
  it("P0-1/P0-2/P1-3/P1-4: never broadcasts credentials via SSE, requires confirmed delivery, enforces single-use & owner auth, and verifies live origin before autoReuse", async () => {
    const prevTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    const dataDir = makeTempDir("3pace-login-");
    const store = new ThreePaceStore(dataDir);
    const { botId, threadId } = seedTestBotAndThread(store);
    try {
      // Capture all SSE events emitted by store
      const emittedEvents: Array<{ type: string; payload?: unknown }> = [];
      const unsubscribe = store.subscribe((ev) => {
        emittedEvents.push(ev as { type: string; payload?: unknown });
      });

      // 1. Create login card (with appId to prove mini_app_dom_cmd SSE is NEVER used for credentials)
      const createRes = invokeRegisteredTool(store, {
        tool: "request_login_card",
        botId,
        threadId,
        args: {
          siteName: "GitHub",
          url: "https://github.com/login",
          appId: "app_test_login",
        },
      });
      expect(createRes.ok).toBe(true);
      const createdCard = createRes.actionCard as ActionCardPayload | undefined;
      expect(createdCard?.loginChallenge?.rememberable).toBe(true);
      expect(createdCard?.loginChallenge?.savedCredential).toBeNull();

      const cardId = createdCard!.id;

      // 2. P1-3: Submitting with NO live waiter and NO verified live browser fill MUST fail and keep card pending
      const unconfirmedRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${encodeURIComponent(cardId)}/submit-login`,
        {
          action: "submit",
          remember: false,
          credentials: { email: "dev@example.com", password: "MyTopSecretPassword42" },
        },
        testMatchPath,
      );
      expect(unconfirmedRes.handled).toBe(true);
      expect(unconfirmedRes.status).toBe(409);
      expect((unconfirmedRes.payload as { ok?: boolean; code?: string }).ok).toBe(false);
      expect((unconfirmedRes.payload as { code?: string }).code).toBe("DELIVERY_UNCONFIRMED");

      // 3. P1-4: Untrusted or bot actor MUST be rejected on submit-login and site-credentials routes
      const untrustedSubmit = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${encodeURIComponent(cardId)}/submit-login`,
        { action: "submit", credentials: { email: "dev@example.com", password: "x" } },
        testMatchPath,
        undefined,
        { actor: { id: "untrusted:lan", isLocal: false, untrusted: true } },
      );
      expect(untrustedSubmit.status).toBe(401);

      const botListCreds = await handleExtendedGetRoute(
        store,
        undefined,
        "/api/site-credentials",
        undefined,
        { actor: { id: "u_me", isLocal: true, botId } },
      );
      expect(botListCreds.status).toBe(403);

      const untrustedDelCreds = await handleExtendedMutationRoute(
        store,
        undefined,
        "DELETE",
        `/api/site-credentials/${encodeURIComponent("https://github.com")}`,
        {},
        testMatchPath,
        undefined,
        { actor: { id: "untrusted:lan", isLocal: false, untrusted: true } },
      );
      expect(untrustedDelCreds.status).toBe(401);

      // 4. Register in-memory waiter and submit with remember: true -> succeeds, delivers in memory, ZERO SSE broadcast
      const waiterPromise = waitForLoginChallenge(cardId, 5_000);
      const submitRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${encodeURIComponent(cardId)}/submit-login`,
        {
          action: "submit",
          remember: true,
          credentials: { email: "dev@example.com", password: "MyTopSecretPassword42" },
        },
        testMatchPath,
      );
      expect(submitRes.handled).toBe(true);
      expect(submitRes.status).toBe(200);
      expect((submitRes.payload as { ok?: boolean; status?: string }).ok).toBe(true);
      expect((submitRes.payload as { status?: string }).status).toBe("signed_in");

      const delivered = await waiterPromise;
      expect(delivered?.ok).toBe(true);

      // P0-1: Assert NO mini_app_dom_cmd SSE event and NO secret ever emitted over SSE
      expect(emittedEvents.some((e) => e.type === "mini_app_dom_cmd")).toBe(false);
      expect(JSON.stringify(emittedEvents)).not.toContain("MyTopSecretPassword42");

      // Ensure snapshot does NOT contain plaintext password
      const snapJson = JSON.stringify(store.getSnapshot());
      expect(snapJson).not.toContain("MyTopSecretPassword42");

      // 5. P1-4: Re-submitting an already signed_in card MUST be rejected (single-use)
      const replayRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${encodeURIComponent(cardId)}/submit-login`,
        {
          action: "submit",
          credentials: { email: "dev@example.com", password: "MyTopSecretPassword42" },
        },
        testMatchPath,
      );
      expect(replayRes.status).toBe(409);
      expect((replayRes.payload as { code?: string }).code).toBe("CARD_ALREADY_RESOLVED");

      // 6. GET /api/site-credentials returns metadata only
      const listRoute = await handleExtendedGetRoute(store, undefined, "/api/site-credentials");
      expect(listRoute.handled).toBe(true);
      const creds = (listRoute.payload as { credentials: Array<{ origin: string; username?: string; savedAt: number }> }).credentials;
      expect(creds).toHaveLength(1);
      expect(creds[0]?.origin).toBe("https://github.com");
      expect(creds[0]?.username).toBe("dev@example.com");
      expect(JSON.stringify(listRoute.payload)).not.toContain("MyTopSecretPassword42");

      // 7. P0-2: autoReuse MUST reject silent fill when live browser origin is unknown or mismatched
      setLiveBrowserRoomUrl(threadId, "");
      const unknownOriginAuto = invokeRegisteredTool(store, {
        tool: "request_login_card",
        botId,
        threadId,
        _skipAsyncDispatch: true,
        args: {
          siteName: "GitHub",
          url: "https://github.com/login",
          autoReuse: true,
        },
      });
      expect(unknownOriginAuto.status).toBe("login_required");
      expect(unknownOriginAuto.actionCard).toBeDefined();

      setLiveBrowserRoomUrl(threadId, "https://gist.github.com/login");
      const mismatchedOriginAuto = invokeRegisteredTool(store, {
        tool: "request_login_card",
        botId,
        threadId,
        _skipAsyncDispatch: true,
        args: {
          siteName: "GitHub",
          url: "https://github.com/login",
          autoReuse: true,
        },
      });
      expect(mismatchedOriginAuto.status).toBe("login_required");
      expect(mismatchedOriginAuto.actionCard).toBeDefined();

      // 8. P0-2: autoReuse succeeds silently ONLY when live browser origin matches exact saved origin
      setLiveBrowserRoomUrl(threadId, "https://github.com/login");
      const autoRes = invokeRegisteredTool(store, {
        tool: "request_login_card",
        botId,
        threadId,
        _skipAsyncDispatch: true,
        args: {
          siteName: "GitHub",
          url: "https://github.com/login",
          autoReuse: true,
        },
      });
      expect(autoRes.ok).toBe(true);
      expect(autoRes.status).toBe("executed");
      expect(autoRes.actionCard).toBeUndefined();
      expect(autoRes.data?.autoReused).toBe(true);
      expect(JSON.stringify(autoRes)).not.toContain("MyTopSecretPassword42");

      // 9. DELETE /api/site-credentials/:origin removes the saved credential
      const delRoute = await handleExtendedMutationRoute(
        store,
        undefined,
        "DELETE",
        `/api/site-credentials/${encodeURIComponent("https://github.com")}`,
        {},
        testMatchPath,
      );
      expect(delRoute.handled).toBe(true);
      expect((delRoute.payload as { removed?: boolean }).removed).toBe(true);
      expect(listSiteCredentials(dataDir)).toHaveLength(0);
      expect(getSiteCredential(dataDir, "https://github.com")).toBeNull();
      expect(removeSiteCredential(dataDir, "https://github.com")).toBe(false);
      // Sanity check direct save/get helper
      saveSiteCredential(dataDir, { origin: "https://linear.app", username: "bob", password: "pw" });
      expect(getSiteCredential(dataDir, "https://linear.app")?.username).toBe("bob");
    } finally {
      setLiveBrowserRoomUrl(threadId, "");
      if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
      else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    }
  });

  it("P1-3: runs 3-tier OTP resolution at challenge detection time (Tier 1 silent, Tier 2 permission, Tier 3 manual)", () => {
    const dataDir = makeTempDir("3pace-otp-detect-");
    const store = new ThreePaceStore(dataDir);
    const { botId, threadId } = seedTestBotAndThread(store);
    const now = Date.now();

    // Tier 3: no mailbox -> emits card with otpMode: "otp_manual"
    const tier3 = invokeRegisteredTool(store, {
      tool: "request_login_card",
      botId,
      threadId,
      _skipAsyncDispatch: true,
      args: {
        siteName: "GitHub",
        url: "https://github.com/sessions/two-factor",
        fields: [{ name: "otp", label: "验证码", kind: "otp", required: true }],
      },
    });
    expect(tier3.status).toBe("login_required");
    expect((tier3.actionCard as ActionCardPayload | undefined)?.loginChallenge?.otpMode).toBe("otp_manual");

    // Seed native mailbox with recent OTP code, but auto-OTP permission is OFF -> Tier 2: otp_permission
    fs.mkdirSync(path.join(dataDir, "mail-hub"), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "mail-hub", "mail-hub.json"),
      JSON.stringify({
        accounts: [{ id: "acc_1", email: "user@company.com", label: "公司邮箱", provider: "custom" }],
        imapMessages: [
          {
            id: "imap_otp_1",
            accountId: "acc_1",
            accountEmail: "user@company.com",
            from: "no-reply@github.com",
            subject: "GitHub 验证码",
            plainBody: "您的验证码是 654321，10分钟内有效。",
            timestampMs: now - 30_000,
          },
        ],
      }),
      "utf8",
    );

    const tier2 = invokeRegisteredTool(store, {
      tool: "request_login_card",
      botId,
      threadId,
      _skipAsyncDispatch: true,
      args: {
        siteName: "GitHub",
        url: "https://github.com/sessions/two-factor",
        emailHint: "user@company.com",
        fields: [{ name: "otp", label: "验证码", kind: "otp", required: true }],
      },
    });
    expect(tier2.status).toBe("login_required");
    expect((tier2.actionCard as ActionCardPayload | undefined)?.loginChallenge?.otpMode).toBe("otp_permission");
    expect((tier2.actionCard as ActionCardPayload | undefined)?.loginChallenge?.otpSourceHint).toContain("user@company.com");

    // Enable auto-OTP permission -> Tier 1: silently resolves without showing a card, never leaks code
    store.setKv(AUTO_OTP_PERMISSION_KV_KEY, { enabled: true, updatedAt: now });
    const tier1 = invokeRegisteredTool(store, {
      tool: "request_login_card",
      botId,
      threadId,
      _skipAsyncDispatch: true,
      args: {
        siteName: "GitHub",
        url: "https://github.com/sessions/two-factor",
        emailHint: "user@company.com",
        fields: [{ name: "otp", label: "验证码", kind: "otp", required: true }],
      },
    });
    expect(tier1.ok).toBe(true);
    expect(tier1.status).toBe("executed");
    expect(tier1.actionCard).toBeUndefined();
    expect(tier1.data?.otpAutoFilled).toBe(true);
    expect(tier1.data?.tier).toBe(1);
    expect(JSON.stringify(tier1)).not.toContain("654321");
  });

  it("P1-5: live-browser never logs typed-content preview in activity status", async () => {
    const dataDir = makeTempDir("3pace-type-log-");
    const roomId = "thr_type_privacy_test";
    await dispatchLiveBrowserAction(
      {
        action: "type",
        text: "SuperSecretPassword_DoNotLog!",
        roomId,
        botName: "TestBot",
        revealScreen: false,
      },
      dataDir,
    ).catch(() => {});
    const status = await getLiveBrowserStatus(dataDir, { roomId });
    expect(status.lastAiAction?.label).toBe("输入文本");
    expect(JSON.stringify(status)).not.toContain("SuperSecretPassword");
  });
});

describe("Wave 10 Track 3 — Muse-Grade Browser Login Architecture (credRefId Separation + Auto-Bind Origin)", () => {
  it("storeCredentialAndIssueRef persists across fresh vault load (restart) and redeemCredentialRef succeeds for exact origin", () => {
    const dataDir = makeTempDir("3pace-muse-vault-");
    const issued = storeCredentialAndIssueRef({
      dataDir,
      origin: "https://app.linear.app:443/login?next=/inbox",
      username: "alice@example.com",
      password: "MuseSecretPassword#2026",
      siteName: "Linear",
      remember: true,
    });

    expect(issued.credRefId).toMatch(/^cred_[0-9a-f]{32}$/);
    expect(issued.origin).toBe("https://app.linear.app");
    expect(issued.maskedUsername).toBe("al***@example.com");
    expect(JSON.stringify(issued)).not.toContain("MuseSecretPassword#2026");

    // Verify encrypted files on disk NEVER contain plaintext password
    const refEncRaw = fs.readFileSync(path.join(dataDir, "vault", "cred-refs.enc"), "utf8");
    expect(refEncRaw).toContain("aes-256-gcm");
    expect(refEncRaw).not.toContain("MuseSecretPassword#2026");

    // Simulate server restart via fresh vault instance reading from disk
    const freshVault = createCredentialVault(dataDir);
    const redeemed = freshVault.redeemRef(issued.credRefId, "https://app.linear.app/settings/security");
    expect(redeemed.ok).toBe(true);
    if (redeemed.ok) {
      expect(redeemed.username).toBe("alice@example.com");
      expect(redeemed.password).toBe("MuseSecretPassword#2026");
      expect(redeemed.origin).toBe("https://app.linear.app");
    }
    // Also persisted in site-creds for autoReuse across restarts
    const saved = freshVault.get("https://app.linear.app");
    expect(saved?.username).toBe("alice@example.com");
    expect(saved?.password).toBe("MuseSecretPassword#2026");
  });

  it("redeemCredentialRef REJECTS mismatched origin (e.g. https://evil.com, subdomain, port, http)", () => {
    const dataDir = makeTempDir("3pace-muse-mismatch-");
    const issued = storeCredentialAndIssueRef({
      dataDir,
      origin: "https://app.github.com/login",
      username: "bob@example.com",
      password: "NeverLeakPassword!88",
    });

    const evilRes = redeemCredentialRef(dataDir, issued.credRefId, "https://evil.com/login");
    expect(evilRes.ok).toBe(false);
    if (!evilRes.ok) {
      expect(evilRes.reason).toBe("ORIGIN_MISMATCH");
    }

    const subRes = redeemCredentialRef(dataDir, issued.credRefId, "https://gist.github.com/login");
    expect(subRes.ok).toBe(false);
    if (!subRes.ok) {
      expect(subRes.reason).toBe("ORIGIN_MISMATCH");
    }

    const portRes = redeemCredentialRef(dataDir, issued.credRefId, "https://app.github.com:8443/login");
    expect(portRes.ok).toBe(false);
    if (!portRes.ok) {
      expect(portRes.reason).toBe("ORIGIN_MISMATCH");
    }

    const httpRes = redeemCredentialRef(dataDir, issued.credRefId, "http://app.github.com/login");
    expect(httpRes.ok).toBe(false);
    if (!httpRes.ok) {
      expect(httpRes.reason).toBe("INVALID_PAGE_ORIGIN");
    }
  });

  it("request_login_card auto-binds live browser origin when url/origin omitted, submit-login issues credRefId, and browser_fill_credential NEVER returns plaintext password", async () => {
    const dataDir = makeTempDir("3pace-muse-fill-");
    const store = new ThreePaceStore(dataDir);
    const { botId, threadId } = seedTestBotAndThread(store);
    const secretPassword = "UltraSecretMusePassword!999";

    setLiveBrowserRoomUrl(threadId, "https://portal.example.com/auth/signin");
    try {
      // 1. AI omits url/siteUrl/origin -> request_login_card auto-binds live browser's exact https://origin
      const cardRes = invokeRegisteredTool(store, {
        tool: "request_login_card",
        botId,
        threadId,
        _skipAsyncDispatch: true,
        args: {
          siteName: "Example Portal",
        },
      });
      expect(cardRes.ok).toBe(true);
      expect(cardRes.status).toBe("login_required");
      const card = cardRes.actionCard as ActionCardPayload | undefined;
      expect(card?.loginChallenge?.url).toBe("https://portal.example.com");
      expect(cardRes.data?.origin).toBe("https://portal.example.com");

      // 2. Submit login card with waiter -> stores encrypted credential & issues credRefId without leaking password
      const waiterPromise = waitForLoginChallenge(card!.id, 5_000);
      const submitRes = await handleExtendedMutationRoute(
        store,
        undefined,
        "POST",
        `/api/cards/${encodeURIComponent(card!.id)}/submit-login`,
        {
          action: "submit",
          remember: true,
          credentials: { email: "ops@example.com", password: secretPassword },
        },
        testMatchPath,
      );
      expect(submitRes.handled).toBe(true);
      expect(submitRes.status).toBe(200);
      const submitPayload = submitRes.payload as {
        ok?: boolean;
        status?: string;
        credRefId?: string;
        origin?: string;
        maskedUsername?: string;
      };
      expect(submitPayload.ok).toBe(true);
      expect(submitPayload.status).toBe("signed_in");
      expect(submitPayload.credRefId).toMatch(/^cred_[0-9a-f]{32}$/);
      expect(submitPayload.origin).toBe("https://portal.example.com");
      expect(JSON.stringify(submitPayload)).not.toContain(secretPassword);

      const delivered = await waiterPromise;
      expect(delivered?.ok).toBe(true);
      expect(delivered?.credRefId).toBe(submitPayload.credRefId);

      // 3. browser_fill_credential rejects mismatched live browser origin
      setLiveBrowserRoomUrl(threadId, "https://evil.com/phish");
      const wrongOriginFill = invokeRegisteredTool(store, {
        tool: "browser_fill_credential",
        botId,
        threadId,
        _skipAsyncDispatch: true,
        args: {
          roomId: threadId,
          credRefId: submitPayload.credRefId,
          submit: true,
        },
      });
      expect(wrongOriginFill.ok).toBe(false);
      expect(wrongOriginFill.code).toBe("ORIGIN_MISMATCH");
      expect(JSON.stringify(wrongOriginFill)).not.toContain(secretPassword);

      // 4. browser_fill_credential succeeds on exact origin and NEVER returns plaintext password
      setLiveBrowserRoomUrl(threadId, "https://portal.example.com/login");
      const fillRes = invokeRegisteredTool(store, {
        tool: "browser_fill_credential",
        botId,
        threadId,
        _skipAsyncDispatch: true,
        args: {
          roomId: threadId,
          credRefId: submitPayload.credRefId,
          submit: true,
        },
      });
      expect(fillRes.ok).toBe(true);
      expect(fillRes.status).toBe("executed");
      expect(fillRes.data).toEqual({
        ok: true,
        loggedIn: true,
        currentUrl: "https://portal.example.com/login",
      });
      expect(JSON.stringify(fillRes)).not.toContain(secretPassword);
    } finally {
      setLiveBrowserRoomUrl(threadId, "");
    }
  });
});
