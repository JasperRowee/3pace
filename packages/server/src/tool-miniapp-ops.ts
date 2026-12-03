import type { AppBootstrapSnapshot, Bot, MiniAppItem } from "@3pace/shared";
import type { StoreHelpers, ThreePaceStore } from "./db.ts";
import { createActionCardAndNeedsYou, makeId } from "./permissions.ts";
import { notifyPairedMobiles } from "./runtime/push-notify.ts";

export type MiniAppDomAction = "read_page" | "click" | "type" | "navigate" | "eval";

export interface MiniAppDomCommand {
  action: MiniAppDomAction;
  selector?: string;
  text?: string;
  url?: string;
  script?: string;
  label?: string;
}

export interface MiniAppDomResultPayload {
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface MiniAppDomDispatchResponse {
  ok: boolean;
  requestId: string;
  miniAppId: string;
  action: MiniAppDomAction;
  result?: unknown;
  error?: string;
  timedOut?: boolean;
}

export interface MiniAppPolicyCheckInput {
  app: MiniAppItem;
  bot: Bot;
  threadId: string;
  cmd: MiniAppDomCommand;
  approvedCard?: boolean;
}

export interface MiniAppPolicyCheckResult {
  allowed: boolean;
  readOnly: boolean;
  requiresConfirmation: boolean;
  code: "OK" | "MINI_APP_CONFIRM_REQUIRED" | "INVALID_URL";
  reason: string;
  actionCard?: unknown;
  needsYou?: unknown;
}

interface PendingDomRequest {
  requestId: string;
  miniAppId: string;
  action: MiniAppDomAction;
  createdAt: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (res: MiniAppDomDispatchResponse) => void;
}

const pendingDomRequests = new Map<string, PendingDomRequest>();

const SENSITIVE_ACTION_PATTERN =
  /\b(pay|payment|checkout|purchase|buy|order|transfer|wire|send\s*money|delete|remove|destroy|drop|revoke|submit|confirm|approve|publish|post|send|logout|sign\s*out|unsubscribe|cancel\s*subscription)\b|支付|付款|结算|下单|转账|汇款|删除|清空|注销|提交|发布|确认付款|发送|撤回|授权/i;

const MUTATING_EVAL_PATTERNS: RegExp[] = [
  /\.click\s*\(/i,
  /\.submit\s*\(/i,
  /\.remove\s*\(/i,
  /\.removeChild\s*\(/i,
  /\.appendChild\s*\(/i,
  /\.insertBefore\s*\(/i,
  /\.replaceChild\s*\(/i,
  /\.replaceWith\s*\(/i,
  /\.append\s*\(/i,
  /\.prepend\s*\(/i,
  /\.setAttribute\s*\(/i,
  /\.removeAttribute\s*\(/i,
  /\.dispatchEvent\s*\(/i,
  /\.(innerHTML|outerHTML|textContent|innerText|value|checked|selected|src|href|action)\s*=(?!=)/i,
  /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource)\b/i,
  /\b(localStorage|sessionStorage)\.(setItem|removeItem|clear)\s*\(/i,
  /document\.cookie\s*=/i,
  /\b(window\.)?location(\.href)?\s*=(?!=)/i,
  /\blocation\.(assign|replace|reload)\s*\(/i,
  /document\.write(ln)?\s*\(/i,
  /form\s*\.\s*requestSubmit\s*\(/i,
];

/**
 * Returns true if the JavaScript snippet is strictly read-only DOM inspection
 * (does not mutate DOM, submit forms, click, delete, pay, or trigger network writes).
 */
export function isReadOnlyEvalScript(script?: string): boolean {
  const src = (script ?? "").trim();
  if (!src) return true;
  if (SENSITIVE_ACTION_PATTERN.test(src) && /\b(click|submit|fetch|post|delete|pay)\b/i.test(src)) {
    return false;
  }
  return !MUTATING_EVAL_PATTERNS.some((re) => re.test(src));
}

export function isSensitiveMiniAppCommand(cmd: MiniAppDomCommand): { sensitive: boolean; reason: string } {
  if (cmd.action === "read_page") {
    return { sensitive: false, reason: "Read-only DOM inspection" };
  }
  if (cmd.action === "eval") {
    if (isReadOnlyEvalScript(cmd.script)) {
      return { sensitive: false, reason: "Read-only eval script" };
    }
    return {
      sensitive: true,
      reason: "执行可能修改页面状态或提交数据的脚本 (mini_app.eval)",
    };
  }
  if (cmd.action === "click") {
    const targetDesc = [cmd.selector, cmd.label, cmd.text].filter(Boolean).join(" ");
    if (SENSITIVE_ACTION_PATTERN.test(targetDesc)) {
      return {
        sensitive: true,
        reason: `点击敏感操作元素 (${targetDesc.slice(0, 80)})`,
      };
    }
    return { sensitive: false, reason: "Standard click" };
  }
  if (cmd.action === "type") {
    const targetDesc = [cmd.selector, cmd.label].filter(Boolean).join(" ");
    if (SENSITIVE_ACTION_PATTERN.test(targetDesc)) {
      return {
        sensitive: true,
        reason: `向敏感表单字段输入内容 (${targetDesc.slice(0, 80)})`,
      };
    }
    return { sensitive: false, reason: "Standard input" };
  }
  if (cmd.action === "navigate") {
    const url = (cmd.url ?? "").trim();
    if (SENSITIVE_ACTION_PATTERN.test(url)) {
      return {
        sensitive: true,
        reason: `导航至敏感操作地址 (${url.slice(0, 100)})`,
      };
    }
    return { sensitive: false, reason: "Standard navigation" };
  }
  return { sensitive: true, reason: `未知小程序操作: ${String(cmd.action)}` };
}

/**
 * Policy evaluator matching H3:
 * - Read-only DOM inspection (`mini_app.read_page` and read-only `mini_app.eval`) is NEVER blocked (never 403).
 * - Sensitive mutations emit an interactive ActionCard + NeedsYouItem instead of silent 403.
 */
export function evaluateMiniAppDomPolicy(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  input: MiniAppPolicyCheckInput,
): MiniAppPolicyCheckResult {
  const { app, bot, threadId, cmd, approvedCard } = input;

  // 1. Read-only DOM inspection is ALWAYS allowed and NEVER returns 403
  if (cmd.action === "read_page") {
    return { allowed: true, readOnly: true, requiresConfirmation: false, code: "OK", reason: "Allowed read-only DOM inspection" };
  }
  if (cmd.action === "eval" && isReadOnlyEvalScript(cmd.script)) {
    return { allowed: true, readOnly: true, requiresConfirmation: false, code: "OK", reason: "Allowed read-only eval inspection" };
  }

  // 2. Validate navigate URL scheme safely
  if (cmd.action === "navigate") {
    const url = (cmd.url ?? "").trim();
    if (!/^https?:\/\//i.test(url)) {
      return {
        allowed: false,
        readOnly: false,
        requiresConfirmation: false,
        code: "INVALID_URL",
        reason: `仅允许导航至 http:// 或 https:// 网页地址，收到: ${url || "(空)"}`,
      };
    }
  }

  // 3. Previously approved ActionCard bypasses confirmation
  if (approvedCard) {
    return { allowed: true, readOnly: false, requiresConfirmation: false, code: "OK", reason: "Approved via ActionCard" };
  }

  // 4. Sensitive mutations or guarded write actions -> emit ActionCard + NeedsYouItem (NEVER silent 403)
  const sensitivity = isSensitiveMiniAppCommand(cmd);
  const isMutatingAction = cmd.action === "click" || cmd.action === "type" || cmd.action === "eval";
  const requiresConfirm =
    sensitivity.sensitive || (isMutatingAction && app.writeRequiresConfirmCard && !bot.callPolicy.allowMiniAppWrite);

  if (requiresConfirm) {
    const actionSummary = `请求在小程序「${app.name}」执行 ${sensitivity.sensitive ? sensitivity.reason : `mini_app.${cmd.action}`}`;
    const created = createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "mini_app",
      targetName: app.name,
      actionSummary,
      pendingOp: {
        kind: "mini_app_write",
        appId: app.id,
        summary: actionSummary,
      },
    });
    return {
      allowed: false,
      readOnly: false,
      requiresConfirmation: true,
      code: "MINI_APP_CONFIRM_REQUIRED",
      reason: actionSummary,
      actionCard: created.card,
      needsYou: created.needsYou,
    };
  }

  return { allowed: true, readOnly: false, requiresConfirmation: false, code: "OK", reason: "Allowed" };
}

/**
 * Broadcasts an SSE `mini_app_dom_cmd` event and returns a Promise that resolves when
 * the mounted Electron `<webview>` posts back to `POST /api/mini-apps/:id/dom-result`
 * or times out cleanly.
 */
export function dispatchMiniAppDomCommand(
  store: ThreePaceStore,
  miniAppId: string,
  cmd: MiniAppDomCommand,
  timeoutMs = 15_000,
): Promise<MiniAppDomDispatchResponse> {
  const requestId = makeId("dom");
  const effectiveTimeout = Math.max(500, Math.min(60_000, timeoutMs));

  return new Promise<MiniAppDomDispatchResponse>((resolve) => {
    const timer = setTimeout(() => {
      pendingDomRequests.delete(requestId);
      resolve({
        ok: false,
        requestId,
        miniAppId,
        action: cmd.action,
        timedOut: true,
        error: `Mini-app WebView DOM command (${cmd.action}) timed out after ${effectiveTimeout}ms`,
      });
    }, effectiveTimeout);
    timer.unref?.();

    pendingDomRequests.set(requestId, {
      requestId,
      miniAppId,
      action: cmd.action,
      createdAt: Date.now(),
      timer,
      resolve,
    });

    store.broadcast({
      type: "mini_app_dom_cmd",
      requestId,
      miniAppId,
      action: cmd.action,
      selector: cmd.selector,
      text: cmd.text,
      url: cmd.url,
      script: cmd.script,
      at: Date.now(),
    });
  });
}

/**
 * Fire-and-forget broadcast variant used by synchronous `invokeRegisteredTool`
 * so `POST /api/tools/invoke` remains synchronous while still emitting the SSE command.
 */
export function emitMiniAppDomCommandSync(
  store: ThreePaceStore,
  miniAppId: string,
  cmd: MiniAppDomCommand,
): { requestId: string; miniAppId: string; action: MiniAppDomAction } {
  const requestId = makeId("dom");
  store.broadcast({
    type: "mini_app_dom_cmd",
    requestId,
    miniAppId,
    action: cmd.action,
    selector: cmd.selector,
    text: cmd.text,
    url: cmd.url,
    script: cmd.script,
    at: Date.now(),
  });
  return { requestId, miniAppId, action: cmd.action };
}

/**
 * Resolves a pending WebView DOM command when the desktop renderer posts back to
 * `POST /api/mini-apps/:id/dom-result`.
 */
export function resolveMiniAppDomResult(
  miniAppId: string,
  payload: MiniAppDomResultPayload,
): { ok: boolean; matched: boolean; requestId: string } {
  const pending = pendingDomRequests.get(payload.requestId);
  if (!pending) {
    return { ok: true, matched: false, requestId: payload.requestId };
  }
  clearTimeout(pending.timer);
  pendingDomRequests.delete(payload.requestId);
  pending.resolve({
    ok: Boolean(payload.ok),
    requestId: payload.requestId,
    miniAppId: miniAppId || pending.miniAppId,
    action: pending.action,
    result: payload.result,
    error: payload.error,
  });
  return { ok: true, matched: true, requestId: payload.requestId };
}

export function getPendingMiniAppDomCount(): number {
  return pendingDomRequests.size;
}

export function mapToolNameToMiniAppAction(toolName: string): MiniAppDomAction | null {
  switch (toolName) {
    case "mini_app.read_page":
      return "read_page";
    case "mini_app.click":
      return "click";
    case "mini_app.type":
      return "type";
    case "mini_app.navigate":
      return "navigate";
    case "mini_app.eval":
      return "eval";
    default:
      return null;
  }
}

export interface AsyncMiniAppToolInvokeInput {
  miniAppId?: string;
  appName?: string;
  action: MiniAppDomAction;
  selector?: string;
  text?: string;
  url?: string;
  script?: string;
  label?: string;
  botId?: string;
  threadId?: string;
  approvedCardId?: string;
  timeoutMs?: number;
}

export async function invokeMiniAppDomToolAsync(
  store: ThreePaceStore,
  input: AsyncMiniAppToolInvokeInput,
): Promise<{
  ok: boolean;
  status: "executed" | "confirmation_required" | "error";
  code: string;
  reason?: string;
  data?: Record<string, unknown>;
  actionCard?: unknown;
  needsYou?: unknown;
}> {
  const cmd: MiniAppDomCommand = {
    action: input.action,
    selector: input.selector,
    text: input.text,
    url: input.url,
    script: input.script,
    label: input.label,
  };

  const policyCheck = store.mutate(`mini_app_policy:${input.action}`, (snap, helpers) => {
    const app =
      snap.miniApps.find((a) => (input.miniAppId && a.id === input.miniAppId) || (input.appName && a.name === input.appName)) ??
      snap.miniApps[0];
    if (!app) {
      return { app: null, policy: null };
    }
    const bot = snap.bots.find((b) => b.id === input.botId) ?? snap.bots[0]!;
    const threadId = input.threadId && snap.threads.some((t) => t.id === input.threadId) ? input.threadId : bot.dmThreadId;
    const approvedCard = Boolean(
      input.approvedCardId &&
        Object.values(snap.messagesByThread)
          .flat()
          .some((m) => {
            const card = m.actionCard;
            return Boolean(
              card && card.id === input.approvedCardId && (card.status === "approved_once" || card.status === "approved_always"),
            );
          }),
    );
    const policy = evaluateMiniAppDomPolicy(snap, helpers, {
      app,
      bot,
      threadId,
      cmd,
      approvedCard,
    });
    return { app, policy };
  });

  if (!policyCheck.app || !policyCheck.policy) {
    return { ok: false, status: "error", code: "MINI_APP_NOT_FOUND", reason: `未找到小程序: ${input.miniAppId || input.appName || ""}` };
  }

  if (!policyCheck.policy.allowed) {
    if (policyCheck.policy.actionCard) {
      const targetThreadId =
        (policyCheck.policy.needsYou as { threadId?: string } | undefined)?.threadId ?? input.threadId;
      void notifyPairedMobiles({ kind: "approval", threadId: targetThreadId }, { baseDir: store.dataDir }).catch(() => {});
    }
    return {
      ok: false,
      status: policyCheck.policy.requiresConfirmation ? "confirmation_required" : "error",
      code: policyCheck.policy.code,
      reason: policyCheck.policy.reason,
      actionCard: policyCheck.policy.actionCard,
      needsYou: policyCheck.policy.needsYou,
    };
  }

  const domResult = await dispatchMiniAppDomCommand(store, policyCheck.app.id, cmd, input.timeoutMs);
  return {
    ok: domResult.ok,
    status: "executed",
    code: domResult.ok ? "OK" : domResult.timedOut ? "TIMEOUT" : "DOM_ERROR",
    reason: domResult.error,
    data: {
      requestId: domResult.requestId,
      miniAppId: domResult.miniAppId,
      action: domResult.action,
      result: domResult.result,
      error: domResult.error,
      timedOut: domResult.timedOut ?? false,
    },
  };
}
