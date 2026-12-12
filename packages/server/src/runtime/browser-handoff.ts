import crypto from "node:crypto";
import { classifySensitiveBrowserAction, type SensitiveBrowserActionMatch } from "./browser-sensitive-guard.ts";
import { isStrictOAuthLoginUrl } from "./live-browser.ts";

export type BrowserDriver = "ai" | "human" | "idle";
export type HandoffReason =
  | "login_required"
  | "captcha_required"
  | "otp_manual"
  | "user_takeover"
  | "sensitive_confirm";
export type PreconditionState = "ok" | "session_expired" | "load_failed" | "captcha_required";

export interface HandoffNextAction {
  tool: string;
  args?: Record<string, unknown>;
  summary: string;
}

export interface HandoffSuccessCriteria {
  urlPattern?: string;
  selectorPresent?: string[];
  selectorAbsent?: string[];
  titleIncludes?: string;
}

export interface PreHandoffSnapshot {
  sessionId: string;
  roomId: string;
  stepIndex: number;
  nextAction: HandoffNextAction;
  expectedUrlPattern?: string;
  expectedSelector?: string;
  successCriteria: HandoffSuccessCriteria;
  reason: HandoffReason;
  takenAt: number;
}

export interface CurrentPageState {
  url: string;
  title?: string;
  httpStatus?: number;
  navigationError?: string;
  presentSelectors?: string[];
  inspectionFailed?: boolean;
  bodyTextSample?: string;
}

export interface PreconditionClassification {
  state: PreconditionState;
  signal: string;
  retryOriginalAction: boolean;
  enterLoginFlow: boolean;
}

export interface HandoffStatus {
  sessionId: string;
  roomId: string;
  driver: BrowserDriver;
  since: number;
  snapshot: PreHandoffSnapshot | null;
  lastHandback?: HandbackResult;
}

export type PublicHandoffStatus = Omit<HandoffStatus, "snapshot" | "lastHandback"> & {
  snapshot: (Omit<PreHandoffSnapshot, "nextAction"> & {
    nextAction: Omit<HandoffNextAction, "args">;
  }) | null;
  lastHandback?: Omit<HandbackResult, "resumeToken">;
};

/**
 * Redacts sensitive fields (`snapshot.nextAction.args` and `lastHandback.resumeToken`)
 * before returning handoff status over GET endpoints.
 */
export function redactHandoffStatus(status: HandoffStatus): PublicHandoffStatus {
  const safeSnapshot = status.snapshot
    ? {
        ...status.snapshot,
        nextAction: {
          tool: status.snapshot.nextAction.tool,
          summary: status.snapshot.nextAction.summary,
        },
      }
    : null;

  let safeLastHandback: Omit<HandbackResult, "resumeToken"> | undefined;
  if (status.lastHandback) {
    const { resumeToken: _omitted, ...rest } = status.lastHandback;
    safeLastHandback = rest;
  }

  return {
    sessionId: status.sessionId,
    roomId: status.roomId,
    driver: status.driver,
    since: status.since,
    snapshot: safeSnapshot,
    ...(safeLastHandback ? { lastHandback: safeLastHandback } : {}),
  };
}

export interface HandbackResult {
  ok: boolean;
  verificationPassed: boolean;
  actionAuthorized: boolean;
  requiresApproval: boolean;
  sensitive?: SensitiveBrowserActionMatch;
  failures: string[];
  precondition: PreconditionClassification;
  driver: BrowserDriver;
  resumeToken?: string;
}

export class HandoffError extends Error {
  constructor(
    public code: "not_found" | "wrong_driver" | "token_invalid" | "token_used",
    msg: string,
  ) {
    super(msg);
    this.name = "HandoffError";
  }
}

const CAPTCHA_SELECTOR_RE = /recaptcha|hcaptcha|turnstile|#captcha\b|\[[^\]]*captcha/i;
const CAPTCHA_BODY_RE = /captcha|验证你是人类|人机验证|滑块/i;
const LOGIN_URL_PATH_RE = /\/(login|signin|sign-in|auth|sso|oauth)\b/i;
const SESSION_EXPIRED_BODY_RE = /session (has )?expired|请重新登录|登录已过期|sign in to continue/i;

function safeRegexTest(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern, "i").test(value);
  } catch {
    return false;
  }
}

/**
 * 3-state (plus ok) browser precondition classifier.
 * Priority (first match wins):
 *   1. captcha_required
 *   2. session_expired (unless snapshot.expectedUrlPattern matches page.url)
 *   3. load_failed
 *   4. ok
 */
export function classifyBrowserPrecondition(
  page: CurrentPageState,
  snapshot?: PreHandoffSnapshot | null,
): PreconditionClassification {
  const url = typeof page.url === "string" ? page.url.trim() : "";
  const presentSelectors = Array.isArray(page.presentSelectors) ? page.presentSelectors : [];
  const bodySample = typeof page.bodyTextSample === "string" ? page.bodyTextSample.slice(0, 2048) : undefined;

  // 1. captcha_required
  const captchaSel = presentSelectors.find((s) => typeof s === "string" && CAPTCHA_SELECTOR_RE.test(s));
  if (captchaSel) {
    return {
      state: "captcha_required",
      signal: `selector:${captchaSel}`,
      retryOriginalAction: false,
      enterLoginFlow: false,
    };
  }
  if (bodySample && CAPTCHA_BODY_RE.test(bodySample)) {
    return {
      state: "captcha_required",
      signal: "body:captcha",
      retryOriginalAction: false,
      enterLoginFlow: false,
    };
  }

  // 2. session_expired (suppressed when snapshot explicitly expects this URL pattern)
  const expectedUrlMatches = Boolean(
    snapshot?.expectedUrlPattern && url && safeRegexTest(snapshot.expectedUrlPattern, url),
  );
  if (!expectedUrlMatches) {
    if (url && (LOGIN_URL_PATH_RE.test(url) || isStrictOAuthLoginUrl(url))) {
      return {
        state: "session_expired",
        signal: "url:login",
        retryOriginalAction: false,
        enterLoginFlow: true,
      };
    }
    if (page.httpStatus === 401 || page.httpStatus === 419) {
      return {
        state: "session_expired",
        signal: `http:${page.httpStatus}`,
        retryOriginalAction: false,
        enterLoginFlow: true,
      };
    }
    if (bodySample && SESSION_EXPIRED_BODY_RE.test(bodySample)) {
      return {
        state: "session_expired",
        signal: "body:session_expired",
        retryOriginalAction: false,
        enterLoginFlow: true,
      };
    }
  }

  // 3. load_failed
  if (typeof page.navigationError === "string" && page.navigationError.trim().length > 0) {
    return {
      state: "load_failed",
      signal: `navigationError:${page.navigationError.trim()}`,
      retryOriginalAction: true,
      enterLoginFlow: false,
    };
  }
  if (typeof page.httpStatus === "number" && (page.httpStatus >= 500 || page.httpStatus === 0)) {
    return {
      state: "load_failed",
      signal: `http:${page.httpStatus}`,
      retryOriginalAction: true,
      enterLoginFlow: false,
    };
  }
  if (bodySample !== undefined && bodySample.trim().length === 0) {
    return {
      state: "load_failed",
      signal: "body:empty",
      retryOriginalAction: true,
      enterLoginFlow: false,
    };
  }

  // 4. ok
  return {
    state: "ok",
    signal: "ok",
    retryOriginalAction: false,
    enterLoginFlow: false,
  };
}

interface SessionRecord {
  status: HandoffStatus;
  lastPrecondition: PreconditionClassification | null;
  tokens: Map<string, { action: HandoffNextAction; used: boolean }>;
}

export class BrowserHandoffManager {
  private readonly now: () => number;
  private readonly tokenFactory: () => string;
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(opts?: { now?: () => number; tokenFactory?: () => string }) {
    this.now = opts?.now ?? (() => Date.now());
    this.tokenFactory = opts?.tokenFactory ?? (() => `hbtok_${crypto.randomBytes(16).toString("hex")}`);
  }

  getStatus(sessionId: string): HandoffStatus | null {
    const rec = this.sessions.get(sessionId);
    if (!rec) return null;
    return { ...rec.status };
  }

  listStatuses(roomId?: string): HandoffStatus[] {
    const out: HandoffStatus[] = [];
    for (const rec of this.sessions.values()) {
      if (roomId && rec.status.roomId !== roomId) continue;
      out.push({ ...rec.status });
    }
    return out;
  }

  /** AI -> human. Requires driver in {ai, idle}. Stores the snapshot. Never touches the page. */
  takeover(snapshot: Omit<PreHandoffSnapshot, "takenAt">): HandoffStatus {
    const existing = this.sessions.get(snapshot.sessionId);
    if (existing && existing.status.driver === "human") {
      throw new HandoffError("wrong_driver", `Session ${snapshot.sessionId} is already driven by human`);
    }
    const nowMs = this.now();
    const fullSnapshot: PreHandoffSnapshot = {
      ...snapshot,
      takenAt: nowMs,
    };
    const status: HandoffStatus = {
      sessionId: snapshot.sessionId,
      roomId: snapshot.roomId,
      driver: "human",
      since: nowMs,
      snapshot: fullSnapshot,
    };
    const tokens = existing?.tokens ?? new Map<string, { action: HandoffNextAction; used: boolean }>();
    tokens.clear();
    this.sessions.set(snapshot.sessionId, {
      status,
      lastPrecondition: null,
      tokens,
    });
    return { ...status };
  }

  /** Marks the AI as the driver (AI tool calls go through assertAiMayDrive). */
  claimForAi(sessionId: string, roomId: string): HandoffStatus {
    const existing = this.sessions.get(sessionId);
    if (existing && existing.status.driver === "human") {
      throw new HandoffError("wrong_driver", `Session ${sessionId} is currently driven by human`);
    }
    const nowMs = this.now();
    const status: HandoffStatus = {
      sessionId,
      roomId,
      driver: "ai",
      since: nowMs,
      snapshot: existing?.status.snapshot ?? null,
      ...(existing?.status.lastHandback ? { lastHandback: existing.status.lastHandback } : {}),
    };
    this.sessions.set(sessionId, {
      status,
      lastPrecondition: existing?.lastPrecondition ?? null,
      tokens: existing?.tokens ?? new Map(),
    });
    return { ...status };
  }

  /** human -> ai. The ONLY way out of "human". Verifies BEFORE resuming. */
  handBackToAi(sessionId: string, currentPageState: CurrentPageState): HandbackResult {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      throw new HandoffError("not_found", `Handoff session ${sessionId} not found`);
    }
    if (rec.status.driver !== "human") {
      throw new HandoffError("wrong_driver", `Session ${sessionId} is not currently driven by human`);
    }

    const snapshot = rec.status.snapshot;

    // 1. Precondition classification
    const precondition = classifyBrowserPrecondition(currentPageState, snapshot);
    rec.lastPrecondition = precondition;

    // 2. Non-ok precondition keeps driver at "human"
    if (precondition.state !== "ok") {
      const result: HandbackResult = {
        ok: false,
        verificationPassed: false,
        actionAuthorized: false,
        requiresApproval: false,
        failures: [`precondition:${precondition.state}`],
        precondition,
        driver: "human",
      };
      rec.status.lastHandback = result;
      return result;
    }

    // 3. Evaluate successCriteria + expectedUrlPattern / expectedSelector
    const failures: string[] = [];
    const criteria = snapshot?.successCriteria;
    const hasSelectorCriteria =
      (Array.isArray(criteria?.selectorPresent) && criteria.selectorPresent.length > 0) ||
      (Array.isArray(criteria?.selectorAbsent) && criteria.selectorAbsent.length > 0) ||
      Boolean(snapshot?.expectedSelector);

    if (
      hasSelectorCriteria &&
      (currentPageState.inspectionFailed === true || currentPageState.presentSelectors === undefined)
    ) {
      const result: HandbackResult = {
        ok: false,
        verificationPassed: false,
        actionAuthorized: false,
        requiresApproval: false,
        failures: ["dom_inspection_unavailable"],
        precondition,
        driver: "human",
      };
      rec.status.lastHandback = result;
      return result;
    }

    const url = typeof currentPageState.url === "string" ? currentPageState.url : "";
    const title = typeof currentPageState.title === "string" ? currentPageState.title : "";
    const presentSet = new Set(Array.isArray(currentPageState.presentSelectors) ? currentPageState.presentSelectors : []);

    if (criteria?.urlPattern && !safeRegexTest(criteria.urlPattern, url)) {
      failures.push("urlPattern");
    }
    if (snapshot?.expectedUrlPattern && !safeRegexTest(snapshot.expectedUrlPattern, url)) {
      failures.push("expectedUrlPattern");
    }
    if (Array.isArray(criteria?.selectorPresent)) {
      for (const sel of criteria.selectorPresent) {
        if (!presentSet.has(sel)) {
          failures.push(`selectorPresent:${sel}`);
        }
      }
    }
    if (snapshot?.expectedSelector && !presentSet.has(snapshot.expectedSelector)) {
      failures.push(`expectedSelector:${snapshot.expectedSelector}`);
    }
    if (Array.isArray(criteria?.selectorAbsent)) {
      for (const sel of criteria.selectorAbsent) {
        if (presentSet.has(sel)) {
          failures.push(`selectorAbsent:${sel}`);
        }
      }
    }
    if (criteria?.titleIncludes && !title.includes(criteria.titleIncludes)) {
      failures.push("titleIncludes");
    }

    if (failures.length > 0) {
      const result: HandbackResult = {
        ok: false,
        verificationPassed: false,
        actionAuthorized: false,
        requiresApproval: false,
        failures,
        precondition,
        driver: "human",
      };
      rec.status.lastHandback = result;
      return result;
    }

    // 4. Verification passed -> transition driver to "ai"
    const verificationPassed = true;
    rec.status.driver = "ai";
    rec.status.since = this.now();

    // 5. Compute actionAuthorized on its own independent path (never derived from verificationPassed alone)
    const nextAction = snapshot?.nextAction;
    const inspectArgs: Record<string, unknown> | undefined = nextAction
      ? { summary: nextAction.summary, ...(nextAction.args ?? {}) }
      : undefined;
    const sensitive = nextAction
      ? classifySensitiveBrowserAction(nextAction.tool, inspectArgs, url)
      : null;

    if (sensitive) {
      const result: HandbackResult = {
        ok: true,
        verificationPassed,
        actionAuthorized: false,
        requiresApproval: true,
        sensitive,
        failures: [],
        precondition,
        driver: "ai",
      };
      rec.status.lastHandback = result;
      return result;
    }

    const resumeToken = this.tokenFactory();
    rec.tokens.set(resumeToken, {
      action: nextAction ?? { tool: "", summary: "" },
      used: false,
    });

    const result: HandbackResult = {
      ok: true,
      verificationPassed,
      actionAuthorized: true,
      requiresApproval: false,
      failures: [],
      precondition,
      driver: "ai",
      resumeToken,
    };
    rec.status.lastHandback = result;
    return result;
  }

  /** Exchanges the single-use resumeToken. Throws token_invalid / token_used. */
  consumeResumeToken(sessionId: string, token: string): HandoffNextAction {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      throw new HandoffError("not_found", `Handoff session ${sessionId} not found`);
    }
    if (!rec.lastPrecondition || rec.lastPrecondition.state !== "ok") {
      throw new HandoffError("token_invalid", "Cannot consume resume token when precondition is not ok");
    }
    const entry = rec.tokens.get(token);
    if (!entry) {
      throw new HandoffError("token_invalid", "Invalid resume token");
    }
    if (entry.used) {
      throw new HandoffError("token_used", "Resume token already used");
    }
    entry.used = true;
    return entry.action;
  }

  /** Throws wrong_driver while driver === "human". Called by browser tool dispatch. */
  assertAiMayDrive(sessionId: string): void {
    const rec = this.sessions.get(sessionId);
    if (rec && rec.status.driver === "human") {
      throw new HandoffError("wrong_driver", `Human is currently driving browser session ${sessionId}`);
    }
  }

  release(sessionId: string): void {
    const rec = this.sessions.get(sessionId);
    if (!rec) return;
    rec.status.driver = "idle";
    rec.status.since = this.now();
    rec.status.snapshot = null;
    rec.tokens.clear();
  }
}

export const browserHandoffManager = new BrowserHandoffManager();
