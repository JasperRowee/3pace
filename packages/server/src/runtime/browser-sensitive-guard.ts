import { normalizeCredentialOrigin } from "./credential-vault.ts";

export type SensitiveBrowserActionCategory =
  | "payment"
  | "transfer"
  | "delete"
  | "publish"
  | "external_send"
  | "critical_settings";

export interface SensitiveBrowserActionMatch {
  category: SensitiveBrowserActionCategory;
  origin: string;
  tool: string;
  reason: string;
  matchedSignal: string;
}

const READ_ONLY_BROWSER_TOOLS = new Set(["browser_status", "browser_screenshot"]);

const READ_ONLY_BROWSER_ACTIONS = new Set([
  "console",
  "read_dom",
  "scroll",
  "wheel",
  "back",
  "forward",
  "reload",
  "select_tab",
  "new_tab",
  "close_tab",
  "dock_background",
  "detach",
  "set_profile",
  "create_profile",
  "open_system_chrome",
]);

interface CategoryRule {
  category: SensitiveBrowserActionCategory;
  labelZh: string;
  patterns: RegExp[];
}

const CATEGORY_RULES: readonly CategoryRule[] = [
  {
    category: "payment",
    labelZh: "支付 / 下单付款",
    patterns: [
      /\b(pay(\s*now)?|payment|checkout|purchase|place[\s_-]?order|confirm[\s_-]?order|buy[\s_-]?now|charge|billing[\s_-]?pay|subscribe[\s_-]?pay)\b/i,
      /(立即支付|确认支付|去支付|付款|结账|提交订单|确认下单|立即购买|扣款|充值)/,
      /(data-testid|id|name|class)\s*[*^$~]?=\s*["']?[^"']*(pay|checkout|purchase|order-submit|billing)[^"']*/i,
    ],
  },
  {
    category: "transfer",
    labelZh: "转账 / 汇款 / 提现",
    patterns: [
      /\b(transfer|wire[\s_-]?transfer|withdraw(al)?|remit|send[\s_-]?money|payout)\b/i,
      /(转账|汇款|提现|打款|资金划转|确认转出)/,
    ],
  },
  {
    category: "delete",
    labelZh: "删除 / 注销 / 清空",
    patterns: [
      /\b(delete|destroy|purge|wipe|terminate|drop[\s_-]?table|remove[\s_-]?account|delete[\s_-]?account|delete[\s_-]?repo|delete[\s_-]?project|permanently[\s_-]?delete)\b/i,
      /(永久删除|确认删除|删除账号|注销账号|清空数据|销毁|移除成员|删除项目|删除仓库)/,
    ],
  },
  {
    category: "publish",
    labelZh: "公开发布 / 上线部署",
    patterns: [
      /\b(publish|deploy(\s+to\s+prod)?|release|go[\s_-]?live|post[\s_-]?publicly|submit[\s_-]?article)\b/i,
      /(确认发布|立即发布|公开发布|发布上线|推送生产|正式发布|发帖|投稿发布)/,
    ],
  },
  {
    category: "external_send",
    labelZh: "对外发送消息 / 邮件",
    patterns: [
      /\b(send[\s_-]?email|send[\s_-]?message|send[\s_-]?reply|send[\s_-]?invite|broadcast|submit[\s_-]?application|submit[\s_-]?form)\b/i,
      /(发送邮件|确认发送|群发|对外发送|发送消息|发送邀请|提交申请)/,
    ],
  },
  {
    category: "critical_settings",
    labelZh: "关键安全与权限设置",
    patterns: [
      /\b(change[\s_-]?password|reset[\s_-]?password|revoke[\s_-]?token|api[\s_-]?key|disable[\s_-]?2fa|disable[\s_-]?mfa|transfer[\s_-]?ownership|danger[\s_-]?zone|grant[\s_-]?admin)\b/i,
      /(修改密码|重置密码|撤销密钥|关闭二次验证|关闭两步验证|转让所有权|危险操作|授予管理员|权限变更)/,
    ],
  },
];

function collectInspectableText(
  tool: string,
  args: Record<string, unknown> | undefined,
  pageUrl?: string,
): { actionText: string; urlText: string } {
  const parts: string[] = [];
  if (args && typeof args === "object") {
    const keys = [
      "selector",
      "text",
      "script",
      "expression",
      "label",
      "summary",
      "target",
      "buttonText",
      "ariaLabel",
      "intent",
      "description",
    ];
    for (const k of keys) {
      const v = args[k];
      if (typeof v === "string" && v.trim()) {
        parts.push(v.trim());
      }
    }
    if (tool === "browser_navigate" && typeof args.url === "string" && args.url.trim()) {
      parts.push(args.url.trim());
    }
  }
  const urlText = typeof pageUrl === "string" ? pageUrl.trim() : "";
  return {
    actionText: parts.join(" "),
    urlText,
  };
}

/**
 * Classifies whether a browser tool invocation represents a sensitive operation
 * (payment, transfer, delete, publish, external_send, critical_settings) that
 * requires explicit one-time user confirmation before executing.
 */
export function classifySensitiveBrowserAction(
  tool: string,
  args: Record<string, unknown> | undefined,
  pageUrl?: string,
): SensitiveBrowserActionMatch | null {
  const normTool = typeof tool === "string" ? tool.trim() : "";
  if (!normTool || READ_ONLY_BROWSER_TOOLS.has(normTool)) {
    return null;
  }

  if (normTool === "browser_action") {
    const action = typeof args?.action === "string" ? args.action.trim().toLowerCase() : "";
    if (!action || READ_ONLY_BROWSER_ACTIONS.has(action)) {
      return null;
    }
  }

  const effectiveUrl =
    (typeof pageUrl === "string" && pageUrl.trim()) ||
    (typeof args?.url === "string" && args.url.trim()) ||
    "";
  const origin = normalizeCredentialOrigin(effectiveUrl) || "browser";

  const { actionText, urlText } = collectInspectableText(normTool, args, effectiveUrl);

  // For browser_navigate, only flag when the destination URL path itself explicitly indicates a sensitive action
  const targetCorpus =
    normTool === "browser_navigate"
      ? actionText
      : [actionText, urlText].filter(Boolean).join(" ");

  if (!targetCorpus) return null;

  // Avoid flagging benign navigation to generic billing/settings pages unless it's a destructive/payment action
  if (normTool === "browser_navigate") {
    const pathSensitive = /\/(pay|checkout\/confirm|transfer\/confirm|delete|destroy|publish|revoke)/i;
    if (!pathSensitive.test(targetCorpus)) {
      return null;
    }
  }

  for (const rule of CATEGORY_RULES) {
    for (const pattern of rule.patterns) {
      const m = targetCorpus.match(pattern);
      if (m) {
        return {
          category: rule.category,
          origin,
          tool: normTool,
          matchedSignal: m[0],
          reason: `浏览器即将执行敏感操作（${rule.labelZh}）：${m[0]}${origin !== "browser" ? ` · ${origin}` : ""}，请确认后继续`,
        };
      }
    }
  }

  return null;
}
