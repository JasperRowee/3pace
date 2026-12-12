import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { handleBrowserHandoffRoutes } from "../routes/browser-handoff.ts";
import { handleInternalNotifyWorkflowRoutes, type WorkflowsRouteCtx } from "../routes/workflows.ts";
import {
  BrowserHandoffManager,
  HandoffError,
  browserHandoffManager,
  classifyBrowserPrecondition,
  type PreHandoffSnapshot,
} from "../runtime/browser-handoff.ts";
import {
  MUSE_ASK_USER_REDLINES,
  evaluatePaymentRetryGuard,
} from "../runtime/browser-sensitive-guard.ts";
import {
  dispatchLiveBrowserAction,
  navigateLiveBrowser,
} from "../runtime/live-browser.ts";
import {
  OtpChallengeLedger,
  candidateMatchesBinding,
  extractOtpFromEmail,
  redeemOtpRefForBrowser,
  resolveBoundOtp,
  resolveOtp,
  type DetectedMailbox,
  type OtpChallengeKey,
  type OtpMailCandidate,
  type OtpResolverDeps,
} from "../runtime/otp-resolver.ts";
import { createWorkflowNet, startWorkflowNetRun } from "../runtime/workflow-net.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

function makeSnapshot(
  overrides: Partial<Omit<PreHandoffSnapshot, "takenAt">> = {},
): Omit<PreHandoffSnapshot, "takenAt"> {
  return {
    sessionId: "sess_1",
    roomId: "room_1",
    stepIndex: 2,
    nextAction: {
      tool: "browser_action",
      args: { action: "click", text: "Next" },
      summary: "Click Next",
    },
    successCriteria: {
      urlPattern: "^https://app\\.example\\.com/dashboard",
      selectorPresent: ["#app-root"],
      selectorAbsent: ["#captcha"],
    },
    reason: "login_required",
    ...overrides,
  };
}

function createMockReq(remoteAddress = "127.0.0.1", headers: Record<string, string> = {}): IncomingMessage {
  return {
    headers,
    socket: { remoteAddress },
  } as unknown as IncomingMessage;
}

function createMockRes(): {
  res: ServerResponse;
  getStatus: () => number;
  getJson: () => Record<string, unknown>;
} {
  let statusCode = 200;
  let body = "";
  const headerMap = new Map<string, string>();
  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    setHeader(k: string, v: string) {
      headerMap.set(k.toLowerCase(), String(v));
    },
    getHeader(k: string) {
      return headerMap.get(k.toLowerCase());
    },
    writeHead(code: number, headers?: Record<string, string>) {
      statusCode = code;
      if (headers) {
        for (const [k, v] of Object.entries(headers)) {
          headerMap.set(k.toLowerCase(), String(v));
        }
      }
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        body += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      }
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => statusCode,
    getJson: () => (body ? (JSON.parse(body) as Record<string, unknown>) : {}),
  };
}

describe("Wave 5 Track C — Browser Handoff Manager", () => {
  it("takeover locks driver to human, rejects double takeover, and blocks assertAiMayDrive", () => {
    const mgr = new BrowserHandoffManager({ now: () => 1_700_000_000_000 });
    const status = mgr.takeover(makeSnapshot());
    expect(status.driver).toBe("human");
    expect(mgr.getStatus("sess_1")?.driver).toBe("human");

    expect(() => mgr.takeover(makeSnapshot())).toThrowError(HandoffError);
    try {
      mgr.takeover(makeSnapshot());
    } catch (err) {
      expect(err).toBeInstanceOf(HandoffError);
      expect((err as HandoffError).code).toBe("wrong_driver");
    }

    expect(() => mgr.assertAiMayDrive("sess_1")).toThrowError(HandoffError);
    try {
      mgr.assertAiMayDrive("sess_1");
    } catch (err) {
      expect((err as HandoffError).code).toBe("wrong_driver");
    }
  });

  it("never auto-resumes after 10 minutes of inactivity", () => {
    vi.useFakeTimers();
    const mgr = new BrowserHandoffManager();
    mgr.takeover(makeSnapshot());
    expect(mgr.getStatus("sess_1")?.driver).toBe("human");

    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(mgr.getStatus("sess_1")?.driver).toBe("human");
  });

  it("rejects handback when URL does not match urlPattern and keeps human in control", () => {
    const mgr = new BrowserHandoffManager();
    mgr.takeover(makeSnapshot());

    const res = mgr.handBackToAi("sess_1", {
      url: "https://app.example.com/settings",
      title: "Settings",
      presentSelectors: ["#app-root"],
      bodyTextSample: "Account settings page",
    });

    expect(res.ok).toBe(false);
    expect(res.verificationPassed).toBe(false);
    expect(res.actionAuthorized).toBe(false);
    expect(res.failures).toContain("urlPattern");
    expect(res.driver).toBe("human");
    expect(mgr.getStatus("sess_1")?.driver).toBe("human");
  });

  it("verifies and authorizes safe nextAction with a single-use resumeToken", () => {
    const mgr = new BrowserHandoffManager();
    mgr.takeover(
      makeSnapshot({
        nextAction: {
          tool: "browser_action",
          args: { action: "click", text: "Next" },
          summary: "Click Next",
        },
      }),
    );

    const res = mgr.handBackToAi("sess_1", {
      url: "https://app.example.com/dashboard",
      title: "Dashboard",
      presentSelectors: ["#app-root"],
      bodyTextSample: "Welcome back to your dashboard",
    });

    expect(res.ok).toBe(true);
    expect(res.verificationPassed).toBe(true);
    expect(res.actionAuthorized).toBe(true);
    expect(res.requiresApproval).toBe(false);
    expect(typeof res.resumeToken).toBe("string");
    expect(res.resumeToken!.length).toBeGreaterThan(0);
    expect(res.driver).toBe("ai");
    expect(mgr.getStatus("sess_1")?.driver).toBe("ai");

    const action = mgr.consumeResumeToken("sess_1", res.resumeToken!);
    expect(action.summary).toBe("Click Next");

    expect(() => mgr.consumeResumeToken("sess_1", res.resumeToken!)).toThrowError(HandoffError);
    try {
      mgr.consumeResumeToken("sess_1", res.resumeToken!);
    } catch (err) {
      expect((err as HandoffError).code).toBe("token_used");
    }
  });

  it("keeps verificationPassed distinct from actionAuthorized for sensitive nextAction (payment)", () => {
    const mgr = new BrowserHandoffManager();
    mgr.takeover(
      makeSnapshot({
        nextAction: {
          tool: "browser_action",
          args: { action: "click", text: "Pay now" },
          summary: "Click Pay now",
        },
        successCriteria: {
          urlPattern: "^https://shop\\.example\\.com/checkout",
          selectorPresent: ["#checkout-form"],
        },
      }),
    );

    const res = mgr.handBackToAi("sess_1", {
      url: "https://shop.example.com/checkout",
      title: "Checkout",
      presentSelectors: ["#checkout-form"],
      bodyTextSample: "Order summary $49.00",
    });

    expect(res.ok).toBe(true);
    expect(res.verificationPassed).toBe(true);
    expect(res.actionAuthorized).toBe(false);
    expect(res.requiresApproval).toBe(true);
    expect(res.resumeToken).toBeUndefined();
    expect(res.sensitive?.category).toBe("payment");
    expect(res.driver).toBe("ai");
  });

  it("P1-11: rejects handback with dom_inspection_unavailable when inspectionFailed=true or presentSelectors is omitted on selectorAbsent criteria", () => {
    const mgr = new BrowserHandoffManager();
    mgr.takeover(
      makeSnapshot({
        successCriteria: {
          urlPattern: "^https://app\\.example\\.com/dashboard",
          selectorAbsent: ["#captcha"],
        },
      }),
    );

    const resFailed = mgr.handBackToAi("sess_1", {
      url: "https://app.example.com/dashboard",
      title: "Dashboard",
      inspectionFailed: true,
      bodyTextSample: "Dashboard content",
    });
    expect(resFailed.ok).toBe(false);
    expect(resFailed.verificationPassed).toBe(false);
    expect(resFailed.failures).toEqual(["dom_inspection_unavailable"]);
    expect(resFailed.driver).toBe("human");
    expect(mgr.getStatus("sess_1")?.driver).toBe("human");

    const resOmitted = mgr.handBackToAi("sess_1", {
      url: "https://app.example.com/dashboard",
      title: "Dashboard",
      bodyTextSample: "Dashboard content",
    });
    expect(resOmitted.ok).toBe(false);
    expect(resOmitted.failures).toEqual(["dom_inspection_unavailable"]);
    expect(resOmitted.driver).toBe("human");
    expect(mgr.getStatus("sess_1")?.driver).toBe("human");
  });
});

describe("Wave 5 Track C — 3-State Browser Precondition Classifier", () => {
  it("classifies /login?next= as session_expired with no retry and login flow enabled", () => {
    const c = classifyBrowserPrecondition({
      url: "https://app.example.com/login?next=/dashboard",
      bodyTextSample: "Sign in to your account",
    });
    expect(c.state).toBe("session_expired");
    expect(c.retryOriginalAction).toBe(false);
    expect(c.enterLoginFlow).toBe(true);
  });

  it("classifies navigationError net::ERR_TIMED_OUT as load_failed with retryOriginalAction=true", () => {
    const c = classifyBrowserPrecondition({
      url: "https://app.example.com/dashboard",
      navigationError: "net::ERR_TIMED_OUT",
    });
    expect(c.state).toBe("load_failed");
    expect(c.retryOriginalAction).toBe(true);
    expect(c.enterLoginFlow).toBe(false);
  });

  it("classifies recaptcha iframe as captcha_required", () => {
    const c = classifyBrowserPrecondition({
      url: "https://app.example.com/dashboard",
      presentSelectors: ['iframe[src*="recaptcha"]'],
    });
    expect(c.state).toBe("captcha_required");
    expect(c.retryOriginalAction).toBe(false);
    expect(c.enterLoginFlow).toBe(false);
  });

  it("prioritizes captcha_required over session_expired when both are present", () => {
    const c = classifyBrowserPrecondition({
      url: "https://app.example.com/login?next=/dashboard",
      presentSelectors: ['iframe[src*="recaptcha"]'],
    });
    expect(c.state).toBe("captcha_required");
  });

  it("returns ok for a login URL when snapshot.expectedUrlPattern explicitly matches /login", () => {
    const snapshot: PreHandoffSnapshot = {
      ...makeSnapshot({ expectedUrlPattern: "/login" }),
      takenAt: 1_000,
    };
    const c = classifyBrowserPrecondition(
      {
        url: "https://app.example.com/login?step=2",
        bodyTextSample: "Enter your workspace",
      },
      snapshot,
    );
    expect(c.state).toBe("ok");
  });

  it("refuses handback on session_expired and rejects consumeResumeToken with any token", () => {
    const mgr = new BrowserHandoffManager();
    mgr.takeover(makeSnapshot());

    const res = mgr.handBackToAi("sess_1", {
      url: "https://app.example.com/login?next=/dashboard",
      bodyTextSample: "Please sign in",
    });
    expect(res.ok).toBe(false);
    expect(res.precondition.state).toBe("session_expired");
    expect(res.driver).toBe("human");

    expect(() => mgr.consumeResumeToken("sess_1", "any_token")).toThrowError(HandoffError);
    try {
      mgr.consumeResumeToken("sess_1", "any_token");
    } catch (err) {
      expect((err as HandoffError).code).toBe("token_invalid");
    }
  });
});

describe("Wave 5 Track C — 4-Tuple Bound OTP Ledger & Resolution", () => {
  const NOW = 1_000_000_000_000;
  const MAILBOX: DetectedMailbox = {
    kind: "native",
    label: "Work Mail (alice@example.com)",
    email: "alice@example.com",
  };

  function makeKey(overrides: Partial<OtpChallengeKey> = {}): OtpChallengeKey {
    return {
      site: "github.com",
      account: "alice@example.com",
      challengeId: "ch_github_1",
      challengeStartedAt: NOW - 10_000,
      ...overrides,
    };
  }

  function makeDeps(messages: OtpMailCandidate[], autoEnabled = true): OtpResolverDeps {
    return {
      isAutoOtpEnabled: () => autoEnabled,
      findMatchingMailbox: async () => MAILBOX,
      fetchRecentMessages: async () => messages,
      now: () => NOW,
    };
  }

  it("rejects stale email sent at challengeStartedAt - 60_000 -> no_code_found", async () => {
    const key = makeKey();
    const ledger = new OtpChallengeLedger({ now: () => NOW });
    const res = await resolveBoundOtp(
      key,
      {},
      makeDeps([
        {
          id: "m_stale",
          from: "noreply@github.com",
          subject: "GitHub verification code",
          body: "Your verification code is 482910",
          timestampMs: key.challengeStartedAt - 60_000,
        },
      ]),
      ledger,
    );
    expect(res.status).toBe("no_code_found");
    if (res.status === "no_code_found") {
      expect(res.resendAllowed).toBe(true);
    }
  });

  it("returns ambiguous_ask_human with candidateCount=2 when two distinct codes exist after start", async () => {
    const key = makeKey();
    const ledger = new OtpChallengeLedger({ now: () => NOW });
    const res = await resolveBoundOtp(
      key,
      {},
      makeDeps([
        {
          id: "m_1",
          from: "noreply@github.com",
          subject: "GitHub verification code",
          body: "Your verification code is 111222",
          timestampMs: key.challengeStartedAt + 1_000,
        },
        {
          id: "m_2",
          from: "noreply@github.com",
          subject: "GitHub verification code",
          body: "Your verification code is 333444",
          timestampMs: key.challengeStartedAt + 5_000,
        },
      ]),
      ledger,
    );
    expect(res.status).toBe("ambiguous_ask_human");
    if (res.status === "ambiguous_ask_human") {
      expect(res.candidateCount).toBe(2);
    }
  });

  it("resolves one valid code to an opaque otpref_, redeems once, and marks consumed on re-resolve", async () => {
    const key = makeKey();
    const ledger = new OtpChallengeLedger({ now: () => NOW });
    const messages: OtpMailCandidate[] = [
      {
        id: "m_valid",
        from: "noreply@github.com",
        subject: "GitHub verification code",
        body: "Hi alice@example.com, your verification code is 482910",
        timestampMs: key.challengeStartedAt + 2_000,
      },
    ];

    const res = await resolveBoundOtp(key, {}, makeDeps(messages), ledger);
    expect(res.status).toBe("resolved");
    expect(JSON.stringify(res)).not.toContain("482910");

    if (res.status === "resolved") {
      expect(res.otpRefId).toMatch(/^otpref_/);
      expect(ledger.redeemRef(res.otpRefId, key)).toBe("482910");
      expect(ledger.redeemRef(res.otpRefId, key)).toBeNull();
    }

    // Re-resolving with the same email returns no_code_found because it was consumed
    const second = await resolveBoundOtp(key, {}, makeDeps(messages), ledger);
    expect(second.status).toBe("no_code_found");
  });

  it("filters out candidates with wrong site or mismatched account", () => {
    const key = makeKey();

    const wrongSite: OtpMailCandidate = {
      id: "m_wrong_site",
      from: "noreply@gitlab.com",
      subject: "GitLab verification code",
      body: "Your verification code is 482910",
      timestampMs: key.challengeStartedAt + 1_000,
    };
    expect(candidateMatchesBinding(wrongSite, key, NOW)).toBe(false);

    const wrongAccount: OtpMailCandidate = {
      id: "m_wrong_account",
      from: "noreply@github.com",
      subject: "GitHub verification code",
      body: "To: bob@example.com\nYour verification code is 482910",
      timestampMs: key.challengeStartedAt + 1_000,
    };
    expect(candidateMatchesBinding(wrongAccount, key, NOW)).toBe(false);

    const rightBinding: OtpMailCandidate = {
      id: "m_ok",
      from: "noreply@github.com",
      subject: "GitHub verification code",
      body: "To: alice@example.com\nYour verification code is 482910",
      timestampMs: key.challengeStartedAt + 1_000,
    };
    expect(candidateMatchesBinding(rightBinding, key, NOW)).toBe(true);
  });

  it("enforces resend cap (max 1 resend per challenge)", () => {
    const ledger = new OtpChallengeLedger({ now: () => NOW });
    expect(ledger.requestResend("ch_1")).toEqual({ allowed: true, count: 1 });
    expect(ledger.requestResend("ch_1")).toEqual({ allowed: false, count: 1 });
  });

  it("keeps console logs free of plaintext OTP codes during resolveBoundOtp", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const key = makeKey();
    const ledger = new OtpChallengeLedger({ now: () => NOW });
    const res = await resolveBoundOtp(
      key,
      {},
      makeDeps([
        {
          id: "m_log_check",
          from: "noreply@github.com",
          subject: "GitHub verification code",
          body: "Your verification code is 482910",
          timestampMs: key.challengeStartedAt + 2_000,
        },
      ]),
      ledger,
    );
    expect(res.status).toBe("resolved");

    for (const call of [...logSpy.mock.calls, ...warnSpy.mock.calls]) {
      expect(call.map(String).join(" ")).not.toContain("482910");
    }
  });

  it("P1-10: concurrent resolveBoundOtp calls share one reserved ref and reject double redemption with already_consumed", async () => {
    const key = makeKey();
    const ledger = new OtpChallengeLedger({ now: () => NOW });
    const messages: OtpMailCandidate[] = [
      {
        id: "m_concurrent",
        from: "noreply@github.com",
        subject: "GitHub verification code",
        body: "Hi alice@example.com, your verification code is 654321",
        timestampMs: key.challengeStartedAt + 3_000,
      },
    ];

    const deps: OtpResolverDeps = {
      isAutoOtpEnabled: () => true,
      findMatchingMailbox: async () => MAILBOX,
      fetchRecentMessages: async () => {
        await Promise.resolve();
        return messages;
      },
      now: () => NOW,
    };

    const [r1, r2] = await Promise.all([
      resolveBoundOtp(key, {}, deps, ledger),
      resolveBoundOtp(key, {}, deps, ledger),
    ]);

    expect(r1.status).toBe("resolved");
    expect(r2.status).toBe("resolved");
    if (r1.status === "resolved" && r2.status === "resolved") {
      expect(r1.otpRefId).toBe(r2.otpRefId);
      const first = ledger.redeemRefWithStatus(r1.otpRefId, key);
      expect(first).toEqual({ ok: true, code: "654321" });
      const second = ledger.redeemRefWithStatus(r2.otpRefId, key);
      expect(second).toEqual({ ok: false, reason: "already_consumed" });
      expect(ledger.redeemRef(r2.otpRefId, key)).toBeNull();
    }

    // Cross-challenge equivalent refs are also atomically invalidated on first redemption
    const keyA = makeKey({ challengeId: "ch_cross_a" });
    const keyB = makeKey({ challengeId: "ch_cross_b" });
    const refA = ledger.issueRef(keyA, "778899", "m_cross");
    const refB = ledger.issueRef(keyB, "778899", "m_cross");
    expect(ledger.redeemRefWithStatus(refA, keyA)).toEqual({ ok: true, code: "778899" });
    expect(ledger.redeemRefWithStatus(refB, keyB)).toEqual({ ok: false, reason: "already_consumed" });
  });

  it("P0-04: legacy resolveOtp enforces challengeStartedAt/site/account filtering and rejects ambiguous multi-code matches", async () => {
    const startTs = NOW - 5_000;
    const deps = makeDeps([
      {
        id: "m_old",
        from: "noreply@github.com",
        subject: "GitHub verification code",
        body: "To: alice@example.com\nYour verification code is 111111",
        timestampMs: startTs - 60_000,
      },
      {
        id: "m_wrong_site",
        from: "noreply@gitlab.com",
        subject: "GitLab verification code",
        body: "To: alice@example.com\nYour verification code is 222222",
        timestampMs: startTs + 1_000,
      },
      {
        id: "m_wrong_acct",
        from: "noreply@github.com",
        subject: "GitHub verification code",
        body: "To: bob@example.com\nYour verification code is 333333",
        timestampMs: startTs + 1_500,
      },
      {
        id: "m_good_1",
        from: "noreply@github.com",
        subject: "GitHub verification code",
        body: "To: alice@example.com\nYour verification code is 444444",
        timestampMs: startTs + 2_000,
      },
    ]);

    const single = await resolveOtp(
      {
        emailHint: "alice@example.com",
        siteDomain: "github.com",
        challengeStartedAt: startTs,
      },
      deps,
    );
    expect(single.status).toBe("auto_filled");
    if (single.status === "auto_filled") {
      expect(single.code).toBe("444444");
    }

    // Two distinct matching codes -> rejected as ambiguous_codes
    const ambiguous = await resolveOtp(
      {
        emailHint: "alice@example.com",
        siteDomain: "github.com",
        challengeStartedAt: startTs,
      },
      makeDeps([
        {
          id: "m_a",
          from: "noreply@github.com",
          subject: "GitHub verification code",
          body: "To: alice@example.com\nYour verification code is 444444",
          timestampMs: startTs + 2_000,
        },
        {
          id: "m_b",
          from: "noreply@github.com",
          subject: "GitHub verification code",
          body: "To: alice@example.com\nYour verification code is 555555",
          timestampMs: startTs + 3_000,
        },
      ]),
    );
    expect(ambiguous.status).toBe("manual_required");
    if (ambiguous.status === "manual_required") {
      expect(ambiguous.reason).toBe("ambiguous_codes");
    }
  });
});

describe("Wave 5 Track C — Browser Handoff HTTP Routes", () => {
  it("supports takeover (200 / 409), handback with bad page (200 ok:false), status?roomId=, unknown session (404), and blocks remote peers (403)", async () => {
    const dataDir = makeTempDir("3pace-w5c-routes-");
    const store = new ThreePaceStore(dataDir);
    const manager = new BrowserHandoffManager({ now: () => 1_700_000_000_000 });
    const ctx = { store, manager };

    // 1. POST takeover -> 200
    const r1 = createMockRes();
    const handled1 = await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      r1.res,
      "POST",
      "/api/browser/handoff/takeover",
      new URL("http://127.0.0.1:19300/api/browser/handoff/takeover"),
      makeSnapshot({ sessionId: "sess_http", roomId: "room_http" }) as unknown as Record<string, unknown>,
    );
    expect(handled1).toBe(true);
    expect(r1.getStatus()).toBe(200);
    expect((r1.getJson().status as { driver: string }).driver).toBe("human");

    // 2. POST takeover again -> 409
    const r2 = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      r2.res,
      "POST",
      "/api/browser/handoff/takeover",
      new URL("http://127.0.0.1:19300/api/browser/handoff/takeover"),
      makeSnapshot({ sessionId: "sess_http", roomId: "room_http" }) as unknown as Record<string, unknown>,
    );
    expect(r2.getStatus()).toBe(409);

    // 3. POST handback with a bad page -> 200 with result.ok === false
    const r3 = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      r3.res,
      "POST",
      "/api/browser/handoff/handback",
      new URL("http://127.0.0.1:19300/api/browser/handoff/handback"),
      {
        sessionId: "sess_http",
        currentPageState: {
          url: "https://app.example.com/login?next=/dashboard",
          bodyTextSample: "Please sign in",
        },
      },
    );
    expect(r3.getStatus()).toBe(200);
    expect((r3.getJson().result as { ok: boolean }).ok).toBe(false);

    // 4. GET status?roomId= -> driver: "human"
    const r4 = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      r4.res,
      "GET",
      "/api/browser/handoff/status",
      new URL("http://127.0.0.1:19300/api/browser/handoff/status?roomId=room_http"),
      {},
    );
    expect(r4.getStatus()).toBe(200);
    expect((r4.getJson().status as { driver: string }).driver).toBe("human");

    // 5. Unknown sessionId on handback -> 404
    const r5 = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      r5.res,
      "POST",
      "/api/browser/handoff/handback",
      new URL("http://127.0.0.1:19300/api/browser/handoff/handback"),
      {
        sessionId: "sess_unknown",
        currentPageState: { url: "https://app.example.com/dashboard" },
      },
    );
    expect(r5.getStatus()).toBe(404);

    // 6. Remote untrusted peer on POST -> 403
    const r6 = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("203.0.113.50"),
      r6.res,
      "POST",
      "/api/browser/handoff/takeover",
      new URL("http://127.0.0.1:19300/api/browser/handoff/takeover"),
      makeSnapshot({ sessionId: "sess_remote", roomId: "room_http" }) as unknown as Record<string, unknown>,
    );
    expect(r6.getStatus()).toBe(403);
  });

  it("P0-03 & P1-11: guards GET status for remote peers (403), redacts nextAction.args and lastHandback.resumeToken, and forwards inspectionFailed", async () => {
    const dataDir = makeTempDir("3pace-w5c-p003-");
    const store = new ThreePaceStore(dataDir);
    const manager = new BrowserHandoffManager({ now: () => 1_700_000_000_000 });
    const ctx = { store, manager };

    // Takeover with sensitive nextAction.args
    const rTakeover = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      rTakeover.res,
      "POST",
      "/api/browser/handoff/takeover",
      new URL("http://127.0.0.1:19300/api/browser/handoff/takeover"),
      makeSnapshot({
        sessionId: "sess_redact",
        roomId: "room_redact",
        nextAction: {
          tool: "browser_action",
          args: { action: "type", text: "secret-arg-value" },
          summary: "Type secret",
        },
        successCriteria: {
          urlPattern: "^https://app\\.example\\.com/dashboard",
          selectorAbsent: ["#captcha"],
        },
      }) as unknown as Record<string, unknown>,
    );
    expect(rTakeover.getStatus()).toBe(200);

    // Remote untrusted peer on GET status -> 403
    const rRemoteGet = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("203.0.113.50"),
      rRemoteGet.res,
      "GET",
      "/api/browser/handoff/status",
      new URL("http://127.0.0.1:19300/api/browser/handoff/status?sessionId=sess_redact"),
      {},
    );
    expect(rRemoteGet.getStatus()).toBe(403);

    // P1-11 over HTTP: inspectionFailed=true rejects handback
    const rInspectFail = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      rInspectFail.res,
      "POST",
      "/api/browser/handoff/handback",
      new URL("http://127.0.0.1:19300/api/browser/handoff/handback"),
      {
        sessionId: "sess_redact",
        currentPageState: {
          url: "https://app.example.com/dashboard",
          title: "Dashboard",
          inspectionFailed: true,
        },
      },
    );
    expect(rInspectFail.getStatus()).toBe(200);
    const inspectFailResult = rInspectFail.getJson().result as { ok: boolean; failures: string[]; driver: string };
    expect(inspectFailResult.ok).toBe(false);
    expect(inspectFailResult.failures).toEqual(["dom_inspection_unavailable"]);
    expect(inspectFailResult.driver).toBe("human");

    // Successful handback issues a resumeToken
    const rHandbackOk = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      rHandbackOk.res,
      "POST",
      "/api/browser/handoff/handback",
      new URL("http://127.0.0.1:19300/api/browser/handoff/handback"),
      {
        sessionId: "sess_redact",
        currentPageState: {
          url: "https://app.example.com/dashboard",
          title: "Dashboard",
          presentSelectors: ["#app-root"],
          bodyTextSample: "Welcome",
        },
      },
    );
    expect(rHandbackOk.getStatus()).toBe(200);
    const okResult = rHandbackOk.getJson().result as { ok: boolean; resumeToken?: string };
    expect(okResult.ok).toBe(true);
    expect(typeof okResult.resumeToken).toBe("string");

    // GET status?sessionId= MUST redact snapshot.nextAction.args and lastHandback.resumeToken
    const rGetBySession = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      rGetBySession.res,
      "GET",
      "/api/browser/handoff/status",
      new URL("http://127.0.0.1:19300/api/browser/handoff/status?sessionId=sess_redact"),
      {},
    );
    expect(rGetBySession.getStatus()).toBe(200);
    const sessionBody = rGetBySession.getJson();
    expect(JSON.stringify(sessionBody)).not.toContain("secret-arg-value");
    expect(JSON.stringify(sessionBody)).not.toContain(okResult.resumeToken!);
    const sessionStatus = sessionBody.status as {
      snapshot: { nextAction: Record<string, unknown> };
      lastHandback: Record<string, unknown>;
    };
    expect("args" in sessionStatus.snapshot.nextAction).toBe(false);
    expect("resumeToken" in sessionStatus.lastHandback).toBe(false);

    // GET status?roomId= MUST also redact both status and statuses[]
    const rGetByRoom = createMockRes();
    await handleBrowserHandoffRoutes(
      ctx,
      createMockReq("127.0.0.1"),
      rGetByRoom.res,
      "GET",
      "/api/browser/handoff/status",
      new URL("http://127.0.0.1:19300/api/browser/handoff/status?roomId=room_redact"),
      {},
    );
    expect(rGetByRoom.getStatus()).toBe(200);
    expect(JSON.stringify(rGetByRoom.getJson())).not.toContain("secret-arg-value");
    expect(JSON.stringify(rGetByRoom.getJson())).not.toContain(okResult.resumeToken!);
  });

  it("blocks AI live-browser actions via assertAiMayDrive when driver === 'human' and allows after handBackToAi succeeds", async () => {
    const sessionId = "sess_live_browser_block";
    const roomId = "room_live_browser_block";
    const assertSpy = vi.spyOn(browserHandoffManager, "assertAiMayDrive");

    try {
      browserHandoffManager.takeover(
        makeSnapshot({
          sessionId,
          roomId,
          successCriteria: {
            urlPattern: "^https://app\\.example\\.com/dashboard",
            selectorPresent: ["#app-root"],
            selectorAbsent: ["#captcha"],
          },
        }),
      );

      const blockedClick = await dispatchLiveBrowserAction({
        action: "click",
        x: 100,
        y: 120,
        roomId,
        botName: "TestBot",
      });
      expect(blockedClick.ok).toBe(false);
      expect(blockedClick.code).toBe("HUMAN_DRIVING_BROWSER");
      expect(blockedClick.error).toBe(
        "当前由人工接管浏览器，请等待用户点击「交还给 AI」后再继续操作",
      );
      expect(assertSpy).toHaveBeenCalledWith(sessionId);

      const blockedNav = await navigateLiveBrowser("https://app.example.com/dashboard", undefined, {
        roomId,
        botName: "TestBot",
      });
      expect(blockedNav.ok).toBe(false);
      expect(blockedNav.code).toBe("HUMAN_DRIVING_BROWSER");
      expect(blockedNav.error).toBe(
        "当前由人工接管浏览器，请等待用户点击「交还给 AI」后再继续操作",
      );

      const handback = browserHandoffManager.handBackToAi(sessionId, {
        url: "https://app.example.com/dashboard",
        title: "Dashboard",
        presentSelectors: ["#app-root"],
        bodyTextSample: "Welcome back to your dashboard",
      });
      expect(handback.ok).toBe(true);
      expect(handback.driver).toBe("ai");

      const afterClick = await dispatchLiveBrowserAction({
        action: "click",
        x: 100,
        y: 120,
        roomId,
        sessionId,
        botName: "TestBot",
      });
      expect(afterClick.code).not.toBe("HUMAN_DRIVING_BROWSER");

      const afterNav = await navigateLiveBrowser("https://app.example.com/dashboard", undefined, {
        roomId,
        sessionId,
        botName: "TestBot",
      });
      expect(afterNav.code).not.toBe("HUMAN_DRIVING_BROWSER");
    } finally {
      browserHandoffManager.release(sessionId);
    }
  });
});

describe("Wave 10 Track 4 — Full-Body OTP, Payment Guard & In-Chat Approval Gate", () => {
  const NOW = 1_700_000_000_000;
  const MAILBOX: DetectedMailbox = {
    kind: "native",
    label: "Work Mail (alice@example.com)",
    email: "alice@example.com",
  };

  function makeKey(overrides: Partial<OtpChallengeKey> = {}): OtpChallengeKey {
    return {
      site: "github.com",
      account: "alice@example.com",
      challengeId: "ch_w10_1",
      challengeStartedAt: NOW - 10_000,
      ...overrides,
    };
  }

  function makeDeps(messages: OtpMailCandidate[]): OtpResolverDeps {
    return {
      isAutoOtpEnabled: () => true,
      findMatchingMailbox: async () => MAILBOX,
      fetchRecentMessages: async () => messages,
      now: () => NOW,
    };
  }

  it("extracts OTP from full HTML/plain email body and rejects subject-only matches when requireBody=true", async () => {
    const subjectOnlyMsg: OtpMailCandidate = {
      id: "m_subj_only",
      from: "noreply@github.com",
      subject: "GitHub verification code: 123456",
      snippet: "Your code is 123456",
      timestampMs: NOW - 2_000,
    };

    expect(extractOtpFromEmail(subjectOnlyMsg, { requireBody: true })).toBeNull();
    expect(extractOtpFromEmail({ ...subjectOnlyMsg, body: "   " }, { requireBody: true })).toBeNull();

    const fullHtmlBodyMsg: OtpMailCandidate = {
      id: "m_full_body",
      from: "noreply@github.com",
      subject: "GitHub sign-in verification",
      snippet: "Please use the code inside this email to finish signing in...",
      body: "<div><p>Hello alice@example.com,</p><p>Your verification code is <strong>739204</strong>.</p></div>",
      timestampMs: NOW - 1_000,
    };
    expect(extractOtpFromEmail(fullHtmlBodyMsg, { requireBody: true })).toBe("739204");

    const key = makeKey();
    const ledger = new OtpChallengeLedger({ now: () => NOW });

    // With requireBody: true, subject-only candidate is rejected
    const noBodyRes = await resolveBoundOtp(key, { requireBody: true }, makeDeps([subjectOnlyMsg]), ledger);
    expect(noBodyRes.status).toBe("no_code_found");

    // With full body present, resolveBoundOtp resolves cleanly
    const resolvedRes = await resolveBoundOtp(
      key,
      { requireBody: true },
      makeDeps([subjectOnlyMsg, fullHtmlBodyMsg]),
      ledger,
    );
    expect(resolvedRes.status).toBe("resolved");
    if (resolvedRes.status === "resolved") {
      expect(redeemOtpRefForBrowser(resolvedRes.otpRefId, "https://github.com/sessions/two-factor", ledger)).toEqual({
        ok: true,
        code: "739204",
        site: "github.com",
        challengeId: key.challengeId,
      });
    }
  });

  it("redeemOtpRefForBrowser enforces exact site domain match and single-use consumption", async () => {
    const key = makeKey({ challengeId: "ch_w10_domain" });
    const ledger = new OtpChallengeLedger({ now: () => NOW });
    const res = await resolveBoundOtp(
      key,
      { requireBody: true },
      makeDeps([
        {
          id: "m_domain_check",
          from: "noreply@github.com",
          subject: "GitHub security verification",
          body: "Hi alice@example.com, your one-time passcode is 842619.",
          timestampMs: NOW - 1_500,
        },
      ]),
      ledger,
    );
    expect(res.status).toBe("resolved");
    if (res.status !== "resolved") return;

    // Invalid URLs and non-exact domains are rejected without consuming the ref
    expect(redeemOtpRefForBrowser(res.otpRefId, "javascript:alert(1)", ledger)).toEqual({
      ok: false,
      reason: "invalid_url",
    });
    expect(redeemOtpRefForBrowser(res.otpRefId, "https://evil-github.com/login", ledger)).toEqual({
      ok: false,
      reason: "domain_mismatch",
    });
    expect(redeemOtpRefForBrowser(res.otpRefId, "https://github.com.evil.com/login", ledger)).toEqual({
      ok: false,
      reason: "domain_mismatch",
    });
    expect(redeemOtpRefForBrowser(res.otpRefId, "https://sub.github.com/login", ledger)).toEqual({
      ok: false,
      reason: "domain_mismatch",
    });

    // Exact site domain matches and consumes the ref
    const redeemed = redeemOtpRefForBrowser(res.otpRefId, "https://github.com/sessions/verified-device", ledger);
    expect(redeemed).toEqual({
      ok: true,
      code: "842619",
      site: "github.com",
      challengeId: key.challengeId,
    });

    // Second redemption fails with already_consumed
    expect(redeemOtpRefForBrowser(res.otpRefId, "https://github.com/sessions/verified-device", ledger)).toEqual({
      ok: false,
      reason: "already_consumed",
    });
  });

  it("evaluatePaymentRetryGuard blocks blind retry on uncertain payment outcome and exports 4 MUSE_ASK_USER_REDLINES", () => {
    const blocked = evaluatePaymentRetryGuard({
      orderId: "ord_9001",
      previousSubmitUncertain: true,
    });
    expect(blocked).toEqual({
      allowRetry: false,
      requireOrderCheck: true,
      reason: "支付状态不明，必须先核查商家订单确认页/邮件确认证据，严禁重复扣款",
    });

    const alreadyConfirmed = evaluatePaymentRetryGuard({
      orderId: "ord_9001",
      confirmationEvidence: "receipt_email_#9001",
      previousSubmitUncertain: false,
    });
    expect(alreadyConfirmed.allowRetry).toBe(false);
    expect(alreadyConfirmed.requireOrderCheck).toBe(false);

    const confirmedFailed = evaluatePaymentRetryGuard({
      orderId: "ord_9001",
      previousSubmitUncertain: true,
      confirmedFailureEvidence: "Card declined: insufficient funds",
    });
    expect(confirmedFailed.allowRetry).toBe(true);
    expect(confirmedFailed.requireOrderCheck).toBe(false);

    const cleanAttempt = evaluatePaymentRetryGuard({ previousSubmitUncertain: false });
    expect(cleanAttempt.allowRetry).toBe(true);

    expect(MUSE_ASK_USER_REDLINES).toHaveLength(4);
    expect(MUSE_ASK_USER_REDLINES.map((r) => r.id)).toEqual([
      "missing_secret",
      "unspecified_variant",
      "money_payment",
      "automation_exhausted",
    ]);
  });

  it("resolves in-chat workflow approval_gate action cards (approved -> resumes run, denied -> cancels run, unknown runId -> 404)", async () => {
    const dataDir = makeTempDir("3pace-w10-wf-gate-");
    const store = new ThreePaceStore(dataDir);
    const threadId = "th_w10_gate";
    store.mutate("seed_w10_thread", (draft) => {
      draft.threads.push({
        id: threadId,
        kind: "bot_dm",
        targetId: "bot_w10",
        title: "Wave 10 Gate DM",
        unreadCount: 0,
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        lastMessageAt: Date.now(),
      });
      draft.messagesByThread[threadId] = [];
    });

    const netRes = createWorkflowNet(store, {
      name: "Wave 10 Approval Gate Net",
      nodes: [
        { id: "n_trigger", type: "trigger", label: "开始", x: 0, y: 0, config: { triggerKind: "manual" } },
        { id: "n_gate", type: "gate", label: "人工确认", x: 100, y: 0, config: { approverKind: "requester" } },
        { id: "n_done", type: "action", label: "完成通知", x: 200, y: 0, config: { actionKind: "post_message", messageTemplate: "ok" } },
      ],
      edges: [
        { id: "e1", from: "n_trigger", to: "n_gate" },
        { id: "e2", from: "n_gate", to: "n_done" },
      ],
    });
    expect(netRes.ok).toBe(true);
    const netId = netRes.net!.id;

    const wfCtx = {
      store,
      crud: {} as WorkflowsRouteCtx["crud"],
      p2pMiniApp: {} as WorkflowsRouteCtx["p2pMiniApp"],
      remoteAccessCfg: {} as WorkflowsRouteCtx["remoteAccessCfg"],
    } satisfies WorkflowsRouteCtx;

    // 1. Approve flow: action_card resolved with "approved" resumes the workflow run to completed
    const runApprove = await startWorkflowNetRun(store, netId, { threadId, dryRun: true });
    expect(runApprove.ok).toBe(true);
    expect(runApprove.run?.status).toBe("waiting_gate");
    const approveCardId = runApprove.run!.pendingGateCardId!;
    expect(approveCardId).toBeTruthy();

    const rApprove = createMockRes();
    const handledApprove = await handleInternalNotifyWorkflowRoutes(
      wfCtx,
      createMockReq("127.0.0.1"),
      rApprove.res,
      "POST",
      `/api/action-cards/${encodeURIComponent(approveCardId)}/resolve`,
      new URL(`http://127.0.0.1:19300/api/action-cards/${encodeURIComponent(approveCardId)}/resolve`),
      { resolution: "approved", dryRun: true },
    );
    expect(handledApprove).toBe(true);
    expect(rApprove.getStatus()).toBe(200);
    const approveJson = rApprove.getJson();
    expect(approveJson.ok).toBe(true);
    expect(approveJson.workflowRunId).toBe(runApprove.run!.id);
    expect((approveJson.workflowNetRun as { status: string }).status).toBe("completed");

    // 2. Deny flow: action_card resolved with "denied" cancels the workflow run
    const runDeny = await startWorkflowNetRun(store, netId, { threadId, dryRun: true });
    expect(runDeny.ok).toBe(true);
    expect(runDeny.run?.status).toBe("waiting_gate");
    const denyCardId = runDeny.run!.pendingGateCardId!;

    const rDeny = createMockRes();
    const handledDeny = await handleInternalNotifyWorkflowRoutes(
      wfCtx,
      createMockReq("127.0.0.1"),
      rDeny.res,
      "POST",
      `/api/action-cards/${encodeURIComponent(denyCardId)}/resolve`,
      new URL(`http://127.0.0.1:19300/api/action-cards/${encodeURIComponent(denyCardId)}/resolve`),
      { resolution: "denied", dryRun: true },
    );
    expect(handledDeny).toBe(true);
    expect(rDeny.getStatus()).toBe(200);
    const denyJson = rDeny.getJson();
    expect(denyJson.ok).toBe(true);
    expect((denyJson.workflowNetRun as { status: string }).status).toBe("cancelled");

    // 3. Explicit unknown workflowRunId returns 404 instead of silently no-oping
    const rMissing = createMockRes();
    const handledMissing = await handleInternalNotifyWorkflowRoutes(
      wfCtx,
      createMockReq("127.0.0.1"),
      rMissing.res,
      "POST",
      "/api/action-cards/card_missing_wf/resolve",
      new URL("http://127.0.0.1:19300/api/action-cards/card_missing_wf/resolve"),
      { resolution: "approved_once", workflowRunId: "wfrun_does_not_exist" },
    );
    expect(handledMissing).toBe(true);
    expect(rMissing.getStatus()).toBe(404);
    expect(rMissing.getJson().ok).toBe(false);
  });
});
