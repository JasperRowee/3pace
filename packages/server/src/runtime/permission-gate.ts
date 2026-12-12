import crypto from "node:crypto";
import path from "node:path";
import {
  decideTier,
  type PermissionProfile,
  type RiskTier,
  type TierVerdict,
} from "../../../kernel/src/turn-policy.ts";
import { classifySensitiveBrowserAction } from "./browser-sensitive-guard.ts";
import { isSeatbeltAvailable } from "./seatbelt-sandbox.ts";

export type ApprovalOutcome =
  | "allowed_once"
  | "allowed_session"
  | "rejected"
  | "cancelled"
  | "unavailable";

export type ApprovalScope = "business" | "asset_security";

export interface GateRequest {
  botId: string;
  callerUserId: string;
  threadId?: string;
  tool: string;
  args: Record<string, unknown>;
  surface: string;
  profile: PermissionProfile;
  isOwnerBot: boolean;
  signal?: AbortSignal;
  target?: string;
  browserOrigin?: string;
  /** Optional pre-computed authoritative fingerprint (e.g. from computeToolOperationFingerprint). */
  fingerprint?: string;
}

export interface GateDecision {
  tier: RiskTier;
  verdict: TierVerdict;
  scope: ApprovalScope;
  fingerprint: string;
  sessionGrantHit: boolean;
  outcome?: ApprovalOutcome;
  enforcement?: "full" | "partial";
}

export interface ApprovalAuditEntry {
  id: string;
  event: "approval/asked" | "approval/decided";
  at: number;
  botId: string;
  callerUserId: string;
  threadId?: string;
  tool: string;
  surface: string;
  tier: RiskTier;
  scope: ApprovalScope;
  fingerprint: string;
  outcome?: ApprovalOutcome;
  reason?: string;
}

const VALID_OUTCOMES: ReadonlySet<ApprovalOutcome> = new Set<ApprovalOutcome>([
  "allowed_once",
  "allowed_session",
  "rejected",
  "cancelled",
  "unavailable",
]);

const MAX_AUDIT_ENTRIES = 500;
const auditRing: ApprovalAuditEntry[] = [];

// Session grants: key = `${threadId}::${botId}`, value = Set of `${tier}::${toolKey}`
const sessionGrants = new Map<string, Set<string>>();

// Single-use fingerprint grants (never mutate bot.callPolicy, thread mode, or profile)
const onceGrants = new Set<string>();

// Server-side registry of ActionCard IDs issued for L3 operations (only approved_once is valid)
const l3CardIds = new Set<string>();

export function registerL3Card(cardId: string): void {
  const id = cardId.trim();
  if (id) l3CardIds.add(id);
}

export function isL3Card(cardId: string | null | undefined): boolean {
  const id = cardId?.trim() ?? "";
  return Boolean(id && l3CardIds.has(id));
}

const FINGERPRINT_IGNORED_KEYS = new Set([
  "approvedCardId",
  "botId",
  "threadId",
  "callerUserId",
  "permissionMode",
  "signal",
]);

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export function computeApprovalFingerprint(
  tool: string,
  args: Record<string, unknown>,
): string {
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (!FINGERPRINT_IGNORED_KEYS.has(k) && v !== undefined) {
      filtered[k] = v;
    }
  }
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([tool, canonicalize(filtered)]))
    .digest("hex");
}

function extractCommandText(args: Record<string, unknown>): string {
  for (const key of ["command", "cmd", "script"] as const) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function isWriteOutsideWorkspace(args: Record<string, unknown>, cmd: string): boolean {
  if (args.outsideWorkspace === true) return true;

  const workspaceRoot =
    typeof args.workspaceRoot === "string" && args.workspaceRoot.trim()
      ? path.resolve(args.workspaceRoot.trim())
      : null;

  for (const key of ["filePath", "path", "targetPath", "relativePath"] as const) {
    const raw = args[key];
    if (typeof raw !== "string" || !raw.trim()) continue;
    const val = raw.trim();
    if (val.startsWith("~/") || val === "~") return true;
    if (/(?:^|\/)\.\.(?:\/|$)/.test(val)) return true;
    if (path.isAbsolute(val)) {
      if (workspaceRoot) {
        const rel = path.relative(workspaceRoot, path.resolve(val));
        if (rel.startsWith("..") || path.isAbsolute(rel)) return true;
      } else if (/^\/(?:etc|usr|System|Library|var\/root|root)\b/.test(val)) {
        return true;
      }
    }
  }

  if (cmd && /(?:>|>>|\btouch\s+|\bcp\s+|\bmv\s+|\btee\s+)[^\n]*(?:~\/|\/etc\/|\/usr\/|\/System\/|\.\.\/)/.test(cmd)) {
    return true;
  }

  return false;
}

// L3 patterns (checked FIRST)
const L3_COMMAND_PATTERNS: readonly RegExp[] = [
  /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force|--force\s+--recursive|-r\s+-f|-f\s+-r)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|-f\b)/i,
  /\bgit\s+clean\b[^\n]*(?:-[a-zA-Z]*f[a-zA-Z]*d|-[a-zA-Z]*d[a-zA-Z]*f|-f\s+-d|-d\s+-f)/i,
  /(?:^|[\s;&|])sudo\b/i,
  /\b(?:npm|pnpm|yarn)\s+publish\b/i,
];

const L3_TOOL_RE =
  /(?:^|_)(?:pay|payment|transfer|wire|withdraw|payout|trade|wallet|publish|release|credential_vault|get_site_credential|vault_read|secret_read)(?:$|_)/i;

// L2 patterns (checked SECOND)
const L2_COMMAND_PATTERNS: readonly RegExp[] = [
  /\bgit\s+push\b/i,
  /\b(?:npm|pnpm|yarn)\s+(?:i|install|add)\b[^\n]*(?:-g\b|--global\b)/i,
  /\bbrew\s+install\b/i,
];

const L2_TOOL_RE =
  /^(?:request_email_send_card|gmail_send|email_send|send_email|mail_send|external_share|os_open_app|os_applescript|macos_ui_action|macos_jxa_run)$|mail.*send|send.*mail|external_share/i;

// L0 command disqualification & allowlist (checked THIRD, ONLY for actual shell tools)
const SHELL_COMPOUND_RE = /[|;]|&&|\$\(/;
const L0_COMMAND_RE = /^(?:git\s+(?:status|log|diff|show)|ls|cat|rg|grep|pwd|head|tail|wc)\b/;
const SHELL_EXEC_TOOLS: ReadonlySet<string> = new Set([
  "shell_exec",
  "run_command",
  "bash",
  "shell",
]);

function isActualShellTool(normTool: string, normSurface: string): boolean {
  if (SHELL_EXEC_TOOLS.has(normTool)) return true;
  // Never let non-shell mutating tools (e.g. local_repo_diff) masquerade as shell tools for L0 allowlisting
  return normSurface === "shell" && normTool !== "local_repo_diff";
}

const L0_READ_TOOLS: ReadonlySet<string> = new Set([
  "browser_status",
  "browser_screenshot",
  "os_screenshot",
  "os_frontmost_app",
  "macos_ui_tree",
  "list_docs",
  "read_doc",
  "media_read_project",
  "im_read_messages",
  "assistant_watchlist_read",
  "mini_app_read",
  "mini_app.read_page",
  "miniapp_read_page",
]);

/**
 * Classifies a tool invocation into RiskTier L0..L3.
 * Evaluation order (first match wins): L3 -> L2 -> L0 -> L1.
 */
export function classifyToolRisk(
  tool: string,
  args: Record<string, unknown>,
  surface: string,
): RiskTier {
  const normTool = (tool ?? "").trim();
  const normSurface = (surface ?? "").trim().toLowerCase();
  const safeArgs = args && typeof args === "object" ? args : {};
  const cmd = extractCommandText(safeArgs);

  // 1. L3: destructive shell, sudo, payment/transfer, publish/release, credential-vault reads, sensitive browser submit
  if (cmd && L3_COMMAND_PATTERNS.some((re) => re.test(cmd))) {
    return "L3";
  }
  if (L3_TOOL_RE.test(normTool)) {
    return "L3";
  }
  if (normSurface === "browser" || normTool.startsWith("browser_")) {
    const pageUrl =
      (typeof safeArgs.pageUrl === "string" && safeArgs.pageUrl) ||
      (typeof safeArgs.url === "string" && safeArgs.url) ||
      undefined;
    if (classifySensitiveBrowserAction(normTool, safeArgs, pageUrl)) {
      return "L3";
    }
  }

  // 2. L2: outside workspace writes, git push, global installs, mail send, os_control, external_share, cross-share in group
  if (normSurface === "os_control" || L2_TOOL_RE.test(normTool)) {
    return "L2";
  }
  if (cmd && L2_COMMAND_PATTERNS.some((re) => re.test(cmd))) {
    return "L2";
  }
  if (isWriteOutsideWorkspace(safeArgs, cmd)) {
    return "L2";
  }
  if (safeArgs.action === "external_share" || safeArgs.externalShare === true) {
    return "L2";
  }
  if (
    safeArgs.isMultiPersonGroup === true &&
    (normTool === "file_share_grant" || normTool === "skill_share" || safeArgs.crossShare === true)
  ) {
    return "L2";
  }

  // 3. L0: read-only tools, allowlisted simple shell commands (ONLY for actual shell tools, without | ; && $()), web/memory reads, screenshots
  if (cmd && isActualShellTool(normTool, normSurface)) {
    if (!SHELL_COMPOUND_RE.test(cmd) && L0_COMMAND_RE.test(cmd)) {
      return "L0";
    }
    return "L1";
  }

  if (L0_READ_TOOLS.has(normTool)) {
    return "L0";
  }
  if (normTool === "project_md_read_write" && (safeArgs.mode === undefined || safeArgs.mode === "read")) {
    return "L0";
  }
  if (normSurface === "read" || normSurface === "mini_app_read") {
    return "L0";
  }
  if (/^(?:read_|list_|get_|search_|web_search|memory_read)/i.test(normTool)) {
    return "L0";
  }

  // 4. Everything else is L1
  return "L1";
}

const BUSINESS_SCOPE_TOOLS: ReadonlySet<string> = new Set([
  "propose_workflow",
  "compile_and_dispatch_workflow",
  "run_workflow_net",
  "create_workflow_net",
  "propose_execution_plan",
  "execution_plan",
]);

function resolveScope(tool: string, args: Record<string, unknown>): ApprovalScope {
  if (args.approvalScope === "business") return "business";
  if (BUSINESS_SCOPE_TOOLS.has(tool)) return "business";
  return "asset_security";
}

function sessionKey(threadId: string, botId: string): string {
  return `${threadId}::${botId}`;
}

export function recordSessionGrant(
  threadId: string,
  botId: string,
  tier: "L1" | "L2",
  toolKey: string,
): void {
  // Never allow L3 session grants even if bypassed via unsafe cast
  if ((tier as string) !== "L1" && (tier as string) !== "L2") return;
  const tid = threadId.trim();
  const bid = botId.trim();
  const key = toolKey.trim();
  if (!tid || !bid || !key) return;
  const sk = sessionKey(tid, bid);
  let bucket = sessionGrants.get(sk);
  if (!bucket) {
    bucket = new Set<string>();
    sessionGrants.set(sk, bucket);
  }
  bucket.add(`${tier}::${key}`);
}

function hasSessionGrant(
  threadId: string | undefined,
  botId: string,
  tier: RiskTier,
  toolKey: string,
): boolean {
  if (tier !== "L1" && tier !== "L2") return false;
  if (!threadId?.trim()) return false;
  const bucket = sessionGrants.get(sessionKey(threadId.trim(), botId.trim()));
  if (!bucket) return false;
  return bucket.has(`${tier}::${toolKey}`) || bucket.has(`${tier}::*`);
}

export function recordOnceGrant(fingerprint: string): void {
  const fp = fingerprint.trim();
  if (fp) onceGrants.add(fp);
}

export function consumeOnceGrant(fingerprint: string): boolean {
  const fp = fingerprint.trim();
  if (!fp || !onceGrants.has(fp)) return false;
  onceGrants.delete(fp);
  return true;
}

export function isAllowedOutcome(o: unknown): o is "allowed_once" | "allowed_session" {
  return o === "allowed_once" || o === "allowed_session";
}

function pushAudit(entry: ApprovalAuditEntry): void {
  auditRing.push(entry);
  if (auditRing.length > MAX_AUDIT_ENTRIES) {
    auditRing.splice(0, auditRing.length - MAX_AUDIT_ENTRIES);
  }
}

export function getApprovalAudit(limit?: number): ApprovalAuditEntry[] {
  const count =
    typeof limit === "number" && Number.isFinite(limit) && limit >= 0
      ? Math.min(Math.trunc(limit), auditRing.length)
      : auditRing.length;
  if (count === 0) return [];
  return auditRing.slice(-count).map((e) => ({ ...e }));
}

export function evaluateGate(req: GateRequest): GateDecision {
  const tier = classifyToolRisk(req.tool, req.args, req.surface);
  const fingerprint = req.fingerprint?.trim() || computeApprovalFingerprint(req.tool, req.args);
  const scope = resolveScope(req.tool, req.args);
  let verdict = decideTier(req.profile, tier, { isOwnerBot: req.isOwnerBot });

  let sessionGrantHit = false;
  if (verdict === "ask" && hasSessionGrant(req.threadId, req.botId, tier, req.tool)) {
    sessionGrantHit = true;
    verdict = "allow";
  }

  const enforcement: "full" | "partial" =
    req.profile.sandbox === "danger_full_access"
      ? "full"
      : req.surface === "shell"
        ? isSeatbeltAvailable()
          ? "full"
          : "partial"
        : "full";

  return {
    tier,
    verdict,
    scope,
    fingerprint,
    sessionGrantHit,
    enforcement,
  };
}

export async function requestApproval(
  req: GateRequest,
  ask: (d: GateDecision) => Promise<ApprovalOutcome>,
): Promise<ApprovalOutcome> {
  const decision = evaluateGate(req);

  if (decision.verdict === "allow") {
    return decision.sessionGrantHit ? "allowed_session" : "allowed_once";
  }

  const id = crypto.randomUUID();
  const baseAudit = {
    id,
    botId: req.botId,
    callerUserId: req.callerUserId,
    ...(req.threadId ? { threadId: req.threadId } : {}),
    tool: req.tool,
    surface: req.surface,
    tier: decision.tier,
    scope: decision.scope,
    fingerprint: decision.fingerprint,
  };

  pushAudit({
    ...baseAudit,
    event: "approval/asked",
    at: Date.now(),
  });

  if (decision.verdict === "deny") {
    const outcome: ApprovalOutcome = "rejected";
    pushAudit({
      ...baseAudit,
      event: "approval/decided",
      at: Date.now(),
      outcome,
      reason: req.profile.approval === "never" ? "headless_never" : "tier_denied",
    });
    return outcome;
  }

  if (req.signal?.aborted) {
    pushAudit({
      ...baseAudit,
      event: "approval/decided",
      at: Date.now(),
      outcome: "cancelled",
      reason: "signal_aborted",
    });
    return "cancelled";
  }

  let abortListener: (() => void) | null = null;
  try {
    const rawOutcome = await new Promise<ApprovalOutcome>((resolve, reject) => {
      if (req.signal) {
        abortListener = () => resolve("cancelled");
        req.signal.addEventListener("abort", abortListener, { once: true });
      }
      Promise.resolve()
        .then(() => ask(decision))
        .then(resolve, reject);
    });

    const outcome: ApprovalOutcome = VALID_OUTCOMES.has(rawOutcome) ? rawOutcome : "rejected";

    if (outcome === "allowed_session" && (decision.tier === "L1" || decision.tier === "L2") && req.threadId) {
      recordSessionGrant(req.threadId, req.botId, decision.tier, req.tool);
    } else if (outcome === "allowed_once") {
      recordOnceGrant(decision.fingerprint);
    }

    pushAudit({
      ...baseAudit,
      event: "approval/decided",
      at: Date.now(),
      outcome,
    });
    return outcome;
  } catch (err) {
    pushAudit({
      ...baseAudit,
      event: "approval/decided",
      at: Date.now(),
      outcome: "unavailable",
      reason: err instanceof Error ? err.message : String(err),
    });
    return "unavailable";
  } finally {
    if (req.signal && abortListener) {
      req.signal.removeEventListener("abort", abortListener);
    }
  }
}
