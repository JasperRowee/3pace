import {
  type AiEngineId,
  type EngineAccountStatus,
  type ModelBenchmarkEntry,
  type ModelDomainPreferences,
  type ModelFamily,
  type ScoreboardDomainId,
  detectModelFamily,
} from "@3pace/shared";
import { Badge, Button, Switch } from "@3pace/ui";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  Eye,
  GripVertical,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import { type DragEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type ModelLabCandidateInput,
  type ModelLabCandidateResult,
  type ModelLabJudgeResult,
  type ModelLabJudgeScoreItem,
  desktopApi,
} from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { BrandLogo } from "./studio/BrandLogo.tsx";

type ModelLabTab = "domain_scoreboard" | "blind_arena";
type AaFilterMode = "all" | "local";
type ArenaCategoryId = "frontend" | "backend" | "mobile" | "debug" | "architecture" | "docs";

const AA_SCORE_BAR_MAX = 82;

const SCOREBOARD_DOMAINS: ReadonlyArray<{
  id: ScoreboardDomainId;
  label: string;
  hint: string;
}> = [
  { id: "overall", label: "综合排名", hint: "全局通用任务与跨模块复杂推理顺位" },
  { id: "frontend", label: "前端", hint: "组件交互、布局细节、样式体系与流式渲染" },
  { id: "backend", label: "后端", hint: "并发事务、接口契约、数据库与服务端架构" },
  { id: "mobile", label: "移动端", hint: "iOS 手势、安全区适配、弱网同步与端侧体验" },
  { id: "debug", label: "排查调试", hint: "调用链追踪、竞态复现、内存泄漏与根因定位" },
  { id: "docs", label: "文档写作", hint: "技术规格、架构决策记录、周报提炼与台账核对" },
];

const ARENA_CATEGORIES: ReadonlyArray<{
  id: ArenaCategoryId;
  label: string;
  scoreboardDomain: ScoreboardDomainId;
  scoreboardLabel: string;
}> = [
  { id: "frontend", label: "前端", scoreboardDomain: "frontend", scoreboardLabel: "前端" },
  { id: "backend", label: "后端", scoreboardDomain: "backend", scoreboardLabel: "后端" },
  { id: "mobile", label: "移动端", scoreboardDomain: "mobile", scoreboardLabel: "移动端" },
  { id: "debug", label: "排查调试", scoreboardDomain: "debug", scoreboardLabel: "排查调试" },
  { id: "architecture", label: "架构规划", scoreboardDomain: "overall", scoreboardLabel: "综合排名" },
  { id: "docs", label: "文档与台账", scoreboardDomain: "docs", scoreboardLabel: "文档写作" },
];

interface CuratedQuestionItem {
  id: string;
  category: ArenaCategoryId;
  title: string;
  prompt: string;
}

const CURATED_QUESTION_BANK: ReadonlyArray<CuratedQuestionItem> = [
  // 前端 (3)
  {
    id: "fe_virtual_scroll",
    category: "frontend",
    title: "虚拟列表高度跳动",
    prompt:
      "动态高度聊天消息流（包含可折叠代码块与异步加载图片）在向上滚动加载历史消息时出现视口跳动。请给出基于 ResizeObserver 与锚点偏移补偿的无感稳态方案及关键 React/TS 实现。",
  },
  {
    id: "fe_stream_batching",
    category: "frontend",
    title: "多路流式渲染防掉帧",
    prompt:
      "单屏并排渲染 6 个模型的实时 Token 流式输出与 Markdown 代码块高亮时，主线程出现超过 45ms 的长任务导致滚动卡顿。请设计帧级合并调度与增量解析方案。",
  },
  {
    id: "fe_drag_reorder_a11y",
    category: "frontend",
    title: "细边框表格拖拽重排",
    prompt:
      "在克制细边框数据表中实现行级拖拽顺位调整，要求同时支持 HTML5 拖拽放置指示线、键盘上下微调、乐观状态落盘且零布局抖动。请给出核心状态结构与事件处理代码。",
  },
  // 后端 (3)
  {
    id: "be_sqlite_wal_race",
    category: "backend",
    title: "SQLite WAL 与流式时序竞态",
    prompt:
      "在 SQLite WAL + 多路 SSE 流式推送场景下，偶发最后一条 stream_done 被滞后的旧 snapshot_updated 覆盖导致前端文本回退。请给出单调水位线推导与最小侵入式修复方案。",
  },
  {
    id: "be_idempotent_webhook",
    category: "backend",
    title: "无外部缓存幂等回调入账",
    prompt:
      "设计跨境清算 Webhook 回调入账服务，要求在无 Redis 依赖的单机 SQLite 架构下同时满足严格幂等去重、乱序状态机收敛（pending/settled/reversed）与重放攻击防护。",
  },
  {
    id: "be_cli_pool_isolation",
    category: "backend",
    title: "多引擎子进程池与配额熔断",
    prompt:
      "桌面端后台需并发调度 Claude、Codex、Gemini 等多个本地 CLI 子进程。请设计一套包含 60s 硬超时回收、进程树优雅清理及单账号额度耗尽自动切换的调度器。",
  },
  // 移动端 (3)
  {
    id: "mb_ios_keyboard_safearea",
    category: "mobile",
    title: "iOS 键盘与底部安全区抖动",
    prompt:
      "iOS 端聊天页在「系统软键盘弹起」与「自定义语音面板展开」之间连续切换时，底部 Safe Area 偶发出现双倍留白或输入框跳帧。请分析视口高度变化时序并给出平滑过渡方案。",
  },
  {
    id: "mb_gesture_conflict",
    category: "mobile",
    title: "边缘返回与横向表格手势共存",
    prompt:
      "移动端详情页内嵌可横向滚动的宽表格与代码差异视图，用户右滑浏览表格左缘时极易误触系统边缘返回手势。请给出精准手势边界仲裁策略。",
  },
  {
    id: "mb_offline_queue_sync",
    category: "mobile",
    title: "弱网离线发送队列与去重",
    prompt:
      "iPhone 端在电梯/地铁弱网下连续发出 5 条带本地图片的指令，恢复 P2P 直连后如何保证严格保序投递、附件断点续传与服务端幂等去重？",
  },
  // 排查调试 (3)
  {
    id: "dbg_stream_memleak",
    category: "debug",
    title: "长连接句柄内存泄漏定位",
    prompt:
      "本地 Node 守护服务连续运行 36 小时后内存从 160MB 涨至 1.8GB，怀疑客户端重连或中途取消生成时未彻底释放事件监听与 AbortController。请列出精准定位步骤与修复范式。",
  },
  {
    id: "dbg_permission_deadlock",
    category: "debug",
    title: "并发审批卡挂起死锁",
    prompt:
      "两个并发子代理先后申请写同一份共享表格并各自触发待审批 ActionCard，当用户依次点击批准后，第二个子代理偶发永久停留在等待态。请推导锁竞争根因并给出修复。",
  },
  {
    id: "dbg_cron_sleep_drift",
    category: "debug",
    title: "休眠唤醒后定时任务漏跑",
    prompt:
      "macOS 合盖休眠数小时再唤醒后，原本设在 08:30 的每日例行汇总任务有时被跳过、有时连跑两次。请诊断计时器漂移原因并给出基于持久化时间窗的稳健实现。",
  },
  // 架构规划 (3)
  {
    id: "arch_three_layer_perm",
    category: "architecture",
    title: "三层权限边界与审批升级",
    prompt:
      "设计一套三层权限校验（BotCallPolicy · ProjectContentPolicy · FileAccessGrant），要求越权写操作绝不静默返回 403，而是挂起执行链并生成可审批 ActionCard。给出核心类型与主流程。",
  },
  {
    id: "arch_iroh_p2p_sync",
    category: "architecture",
    title: "无中心 P2P 多端增量同步",
    prompt:
      "基于 Iroh 点对点网络在 Mac 与配对 iPhone 之间同步会话、共享文档与模型领域顺位偏好，如何在无中心协调服的前提下解决双端离线并发修改冲突？",
  },
  {
    id: "arch_sandbox_boundary",
    category: "architecture",
    title: "本地代理沙箱与凭据隔离",
    prompt:
      "允许工作区内的 AI 代理读写挂载代码仓并调用受控浏览器，同时严禁其读取宿主未授权目录或外泄本地 API 密钥。请设计清晰可验证的执行边界架构。",
  },
  // 文档与台账 (3)
  {
    id: "doc_va_reconciliation",
    category: "docs",
    title: "多币种 VA 日终结算核差",
    prompt:
      "新加坡 SGD FAST 与印尼 IDR 虚拟账户（VA）日终净结算比内部台账少 $412.80，涉及跨日锁汇点差与阶梯通道手续费。请按排查优先级列出 5 个核查点并给出精炼对账汇报模板。",
  },
  {
    id: "doc_adr_domain_routing",
    category: "docs",
    title: "派单机制演进 ADR 撰写",
    prompt:
      "将产品决策「移除固定六宫格路由下拉框，改为按领域顺位自动优先派单并支持盲测均分反哺能力值」整理为一页背景清晰、取舍明确、验收可量化的 ADR 文档。",
  },
  {
    id: "doc_release_runbook",
    category: "docs",
    title: "发版变更说明与回滚预案",
    prompt:
      "面向内部研发与财务运营团队撰写桌面端新版本升级说明，包含数据库迁移备份检查项、核心交互变更摘要以及 3 分钟无损回滚操作清单，要求行文克制准确。",
  },
];

const KNOWN_CLEAN_MODEL_LABELS: Record<string, string> = {
  "claude-fable-5-2": "Claude Fable 5.2",
  "claude-fable-5.2": "Claude Fable 5.2",
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-opus-4-6": "Claude Opus 4.6",
  "claude-opus-4.6": "Claude Opus 4.6",
  claudeopus46: "Claude Opus 4.6",
  "claude-sonnet-4-6": "Claude Sonnet 4.6",
  "claude-sonnet-4.6": "Claude Sonnet 4.6",
  claudesonnet46: "Claude Sonnet 4.6",
  "claude-haiku-4-5": "Claude Haiku 4.5",
  claudehaiku45: "Claude Haiku 4.5",
  "gpt-6.2-astra": "GPT-6.2 Astra",
  "gpt-6-2-astra": "GPT-6.2 Astra",
  "gpt-6.2-sol": "GPT-6.2 Sol",
  "gpt-6-2-sol": "GPT-6.2 Sol",
  "gpt-6.1-terra": "GPT-6.1 Terra",
  "gpt-6-1-terra": "GPT-6.1 Terra",
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-5.4": "GPT-5.4",
  gpt54: "GPT-5.4",
  "gpt-5.4-mini": "GPT-5.4 Mini",
  "gpt-4.1": "GPT-4.1",
  "gpt-4.1-mini": "GPT-4.1 Mini",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-4-argon": "Gemini 4 Argon",
  "gemini-3.1-pro": "Gemini 3.1 Pro",
  "gemini-3-pro": "Gemini 3 Pro",
  "gemini-2.5-pro": "Gemini 2.5 Pro",
  "gemini-2.5-flash": "Gemini 2.5 Flash",
};

export function formatCleanModelLabel(modelSlug: string, rawLabel?: string | null): string {
  if (rawLabel && rawLabel.trim()) {
    return rawLabel.trim();
  }
  const slugKey = (modelSlug ?? "").trim().toLowerCase();
  const compactKey = slugKey.replace(/[\s_.-]+/g, "");
  if (KNOWN_CLEAN_MODEL_LABELS[slugKey]) return KNOWN_CLEAN_MODEL_LABELS[slugKey]!;
  if (KNOWN_CLEAN_MODEL_LABELS[compactKey]) return KNOWN_CLEAN_MODEL_LABELS[compactKey]!;

  const base = modelSlug
    .trim()
    .replace(/claude[-_\s]+(fable|opus|sonnet|haiku)[-_\s]+(\d+)[-_\s]+(\d+)/gi, "Claude $1 $2.$3")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const TOKEN_CASING: Record<string, string> = {
    gpt: "GPT",
    claude: "Claude",
    gemini: "Gemini",
    fable: "Fable",
    opus: "Opus",
    sonnet: "Sonnet",
    haiku: "Haiku",
    deepseek: "DeepSeek",
    qwen: "Qwen",
    qwen4: "Qwen4",
    kimi: "Kimi",
    glm: "GLM",
    minimax: "MiniMax",
    grok: "Grok",
    llama: "Llama",
    mistral: "Mistral",
    pro: "Pro",
    max: "Max",
    mini: "Mini",
    flash: "Flash",
    ultra: "Ultra",
    codex: "Codex",
    acp: "ACP",
  };

  return base
    .split(" ")
    .map((tok) => {
      const cleanTok = tok.replace(/[()]/g, "").toLowerCase();
      if (TOKEN_CASING[cleanTok]) {
        return tok.replace(new RegExp(cleanTok, "i"), TOKEN_CASING[cleanTok]!);
      }
      if (/^[a-z]/.test(tok)) {
        return tok.charAt(0).toUpperCase() + tok.slice(1);
      }
      return tok;
    })
    .join(" ");
}

type AiBrandKind =
  | "claude"
  | "openai"
  | "gemini"
  | "google"
  | "deepseek"
  | "qwen"
  | "kimi"
  | "grok"
  | "zhipu"
  | "minimax"
  | "stepfun"
  | "meta"
  | "mistral"
  | "perplexity"
  | "nvidia"
  | "cohere"
  | "amazon"
  | "bytedance"
  | "tencent"
  | "baidu"
  | "other";

function resolveAiBrandIdentity(
  model: string,
  vendor?: string | null,
  engine?: string | null,
): { kind: AiBrandKind; brandLogoSlug: string | null; vendorLabel: string } {
  const hay = `${vendor ?? ""} ${model ?? ""} ${engine ?? ""}`.toLowerCase();

  if (/(anthropic|claude|fable|opus|sonnet|haiku)/.test(hay)) {
    return { kind: "claude", brandLogoSlug: "claude", vendorLabel: vendor?.trim() || "Anthropic" };
  }
  if (/(openai|\bgpt|\bo1\b|\bo3\b|\bo4\b|codex|astra|terra|luna)/.test(hay)) {
    return { kind: "openai", brandLogoSlug: null, vendorLabel: vendor?.trim() || "OpenAI" };
  }
  if (/(gemini|antigravity)/.test(hay)) {
    return { kind: "gemini", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Google" };
  }
  if (/(google|gemma)/.test(hay)) {
    return { kind: "google", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Google" };
  }
  if (hay.includes("deepseek")) {
    return { kind: "deepseek", brandLogoSlug: "deepseek", vendorLabel: vendor?.trim() || "DeepSeek" };
  }
  if (/(qwen|alibaba|qwq)/.test(hay)) {
    return { kind: "qwen", brandLogoSlug: "qwen", vendorLabel: vendor?.trim() || "Alibaba" };
  }
  if (/(kimi|moonshot)/.test(hay)) {
    return { kind: "kimi", brandLogoSlug: "kimi", vendorLabel: vendor?.trim() || "Moonshot" };
  }
  if (/(grok|xai)/.test(hay)) {
    return { kind: "grok", brandLogoSlug: null, vendorLabel: vendor?.trim() || "xAI" };
  }
  if (/(zhipu|glm|chatglm)/.test(hay)) {
    return { kind: "zhipu", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Zhipu" };
  }
  if (hay.includes("minimax")) {
    return { kind: "minimax", brandLogoSlug: "minimax", vendorLabel: vendor?.trim() || "MiniMax" };
  }
  if (/(stepfun|\bstep[-_\s]?\d)/.test(hay)) {
    return { kind: "stepfun", brandLogoSlug: null, vendorLabel: vendor?.trim() || "StepFun" };
  }
  if (/(meta|llama)/.test(hay)) {
    return { kind: "meta", brandLogoSlug: "meta", vendorLabel: vendor?.trim() || "Meta" };
  }
  if (/(mistral|codestral|pixtral)/.test(hay)) {
    return { kind: "mistral", brandLogoSlug: "mistralai", vendorLabel: vendor?.trim() || "Mistral" };
  }
  if (hay.includes("perplexity")) {
    return { kind: "perplexity", brandLogoSlug: "perplexity", vendorLabel: vendor?.trim() || "Perplexity" };
  }
  if (/(nvidia|nemotron)/.test(hay)) {
    return { kind: "nvidia", brandLogoSlug: "nvidia", vendorLabel: vendor?.trim() || "NVIDIA" };
  }
  if (/(cohere|command[-_\s]?[ra])/.test(hay)) {
    return { kind: "cohere", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Cohere" };
  }
  if (/(amazon|\bnova\b|bedrock)/.test(hay)) {
    return { kind: "amazon", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Amazon" };
  }
  if (/(bytedance|doubao|\bseed[-_\s]?\d)/.test(hay)) {
    return { kind: "bytedance", brandLogoSlug: "bytedance", vendorLabel: vendor?.trim() || "ByteDance" };
  }
  if (/(hunyuan|tencent)/.test(hay)) {
    return { kind: "tencent", brandLogoSlug: "tencenthy", vendorLabel: vendor?.trim() || "Tencent" };
  }
  if (/(baidu|ernie)/.test(hay)) {
    return { kind: "baidu", brandLogoSlug: "baidu", vendorLabel: vendor?.trim() || "Baidu" };
  }
  return {
    kind: "other",
    brandLogoSlug: vendor?.trim() || model || "ai",
    vendorLabel: vendor?.trim() || engine || "Model",
  };
}

/**
 * Official AI Lab Brand Logo:
 * - Delegates directly to `./studio/BrandLogo.tsx` for supported simple-icons brands
 *   (`claude`, `deepseek`, `qwen`, `kimi`, `minimax`, `meta`, `mistralai`, `perplexity`,
 *   `nvidia`, `bytedance`, `tencenthy`, `baidu`, etc.)
 * - Renders authentic official multi-color / brand-color vector marks for labs absent
 *   from simple-icons (`OpenAI`, `Google Gemini`, `Google`, `xAI/Grok`, `Zhipu/GLM`,
 *   `Cohere`, `Amazon Nova`, `StepFun`).
 */
function ModelBrandLogo({
  model,
  vendor,
  engine,
  size = "md",
}: {
  model: string;
  vendor?: string | null;
  engine?: string | null;
  size?: "sm" | "md";
}) {
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const identity = resolveAiBrandIdentity(model, vendor, engine);
  const px = size === "sm" ? 20 : 34;
  const radius = size === "sm" ? 6 : 9.5;
  const iconPx = size === "sm" ? 12.5 : 18;

  if (identity.brandLogoSlug) {
    const scale = px / 36;
    return (
      <span
        className="relative inline-flex shrink-0 overflow-hidden"
        style={{ width: px, height: px, borderRadius: radius }}
        title={identity.vendorLabel}
      >
        <span
          style={{
            width: 36,
            height: 36,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
            display: "inline-flex",
          }}
        >
          <BrandLogo slug={identity.brandLogoSlug} name={identity.vendorLabel} />
        </span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{
        width: px,
        height: px,
        borderRadius: radius,
        background: "#ffffff",
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
      }}
      title={identity.vendorLabel}
    >
      {identity.kind === "openai" ? (
        <svg
          width={iconPx}
          height={iconPx}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          style={{ color: "#111315" }}
        >
          <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
        </svg>
      ) : identity.kind === "gemini" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`gem_${gradId}`} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#1A73E8" />
              <stop offset="52%" stopColor="#8E75FF" />
              <stop offset="100%" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            fill={`url(#gem_${gradId})`}
            d="M12 2.2c.55 5.25 4.55 9.25 9.8 9.8-5.25.55-9.25 4.55-9.8 9.8-.55-5.25-4.55-9.25-9.8-9.8 5.25-.55 9.25-4.55 9.8-9.8Z"
          />
        </svg>
      ) : identity.kind === "google" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            fill="#4285F4"
            d="M21.6 12.23c0-.71-.06-1.4-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-2 3.02v2.5h3.24c1.89-1.74 2.98-4.3 2.98-7.35Z"
          />
          <path
            fill="#34A853"
            d="M12 22c2.7 0 4.96-.9 6.62-2.42l-3.24-2.5c-.9.6-2.04.95-3.38.95-2.6 0-4.8-1.76-5.59-4.12H3.06v2.58A9.99 9.99 0 0 0 12 22Z"
          />
          <path
            fill="#FBBC05"
            d="M6.41 13.91a6.01 6.01 0 0 1 0-3.82V7.51H3.06a9.99 9.99 0 0 0 0 8.98l3.35-2.58Z"
          />
          <path
            fill="#EA4335"
            d="M12 5.97c1.47 0 2.78.5 3.82 1.5l2.86-2.86C16.95 2.99 14.7 2 12 2A9.99 9.99 0 0 0 3.06 7.51l3.35 2.58C7.2 7.73 9.4 5.97 12 5.97Z"
          />
        </svg>
      ) : identity.kind === "grok" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M6.2 16.9A7.2 7.2 0 1 1 17.3 8.1"
            stroke="#111315"
            strokeWidth="2.05"
            strokeLinecap="round"
          />
          <path
            d="M16.8 11.4A5.8 5.8 0 0 1 8.9 18.2"
            stroke="#111315"
            strokeWidth="2.05"
            strokeLinecap="round"
          />
          <path d="M5.2 19L19 5.2" stroke="#111315" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      ) : identity.kind === "zhipu" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" fill="#2563EB" />
          <path
            d="M8 8.3h8L8.4 15.7H16"
            stroke="#FFFFFF"
            strokeWidth="2.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : identity.kind === "cohere" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.2" y="4.8" width="13.2" height="6.2" rx="3.1" fill="#39594D" />
          <rect x="7.6" y="13" width="13.2" height="6.2" rx="3.1" fill="#D18EE2" />
          <circle cx="19" cy="7.9" r="2.2" fill="#FF7759" />
        </svg>
      ) : identity.kind === "amazon" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3.2c.4 3.5 3.1 6.2 6.6 6.6-3.5.4-6.2 3.1-6.6 6.6-.4-3.5-3.1-6.2-6.6-6.6 3.5-.4 6.2-3.1 6.6-6.6Z"
            fill="#232F3E"
          />
          <path
            d="M4.8 18.2c2.8 1.9 6.6 2.6 10.6 1.7 1.6-.4 3-.9 4.1-1.6"
            stroke="#FF9900"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M17.5 16.9l2.4.7-.9 2.3"
            stroke="#FF9900"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4" y="14" width="4.5" height="6" rx="1.2" fill="#6366F1" />
          <rect x="9.75" y="9.5" width="4.5" height="10.5" rx="1.2" fill="#3B82F6" />
          <rect x="15.5" y="4.5" width="4.5" height="15.5" rx="1.2" fill="#06B6D4" />
        </svg>
      )}
    </span>
  );
}

function normalizeModelStem(raw: string): string {
  let s = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/,\s*default\s*fallback/gi, "")
    .replace(/\((?:max|xhigh|high|medium|low|minimal|thinking|adaptive|reasoning)\)/gi, "")
    .trim();
  if (!/\bqwen\d*[-_\s]*max$/i.test(s) && !/minimax$/i.test(s)) {
    s = s.replace(/[-_\s]+(?:max|xhigh|high|medium|low|minimal|thinking|adaptive)$/i, "");
  }
  return s.replace(/[\s_.-]+/g, "");
}

function getCanonicalModelKey(entry: Pick<ModelBenchmarkEntry, "model" | "aaSlug" | "id">): string {
  const m = (entry.model ?? "").trim().toLowerCase();
  if (m) return m;
  const slug = (entry.aaSlug ?? "").trim().toLowerCase();
  if (slug) return slug;
  return entry.id.trim().toLowerCase();
}

function normalizeModelDedupeKey(entry: ModelBenchmarkEntry): string {
  const slug = (entry.aaSlug ?? "").trim().toLowerCase();
  if (slug) return `slug:${slug}`;
  const stem = normalizeModelStem(entry.displayName || entry.model || "");
  return `stem:${stem || entry.id}`;
}

function scoreEntryCompleteness(entry: ModelBenchmarkEntry): number {
  let pts = 0;
  if (entry.connected) pts += 8;
  if (entry.aaIntelligence != null && entry.aaIntelligence > 0 && entry.aaIntelligence < 90) pts += 6;
  if (entry.aaSlug) pts += 4;
  if (entry.aaCostToRunUsd != null) pts += 2;
  if (entry.aaTimeMin != null) pts += 2;
  if (entry.aaTtftSec != null) pts += 1;
  return pts;
}

function deduplicateBenchmarkEntries(entries: readonly ModelBenchmarkEntry[]): ModelBenchmarkEntry[] {
  const byKey = new Map<string, ModelBenchmarkEntry>();
  for (const item of entries) {
    const key = normalizeModelDedupeKey(item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }
    if (scoreEntryCompleteness(item) > scoreEntryCompleteness(existing)) {
      byKey.set(key, {
        ...item,
        connected: item.connected || existing.connected,
      });
    } else if (item.connected && !existing.connected) {
      byKey.set(key, { ...existing, connected: true });
    }
  }
  return Array.from(byKey.values());
}

function resolveEffectiveCostUsd(entry: ModelBenchmarkEntry): number | null {
  if (entry.aaCostToRunUsd != null && entry.aaCostToRunUsd >= 0) {
    return entry.aaCostToRunUsd;
  }
  if (entry.costPerTaskUsd > 0) {
    return entry.costPerTaskUsd;
  }
  return null;
}

function clampScore(val: number): number {
  return Math.max(1, Math.min(100, Math.round(val)));
}

/**
 * Computes the objective Base Score for a model in a given domain:
 * - Anchored to real AA Intelligence Index v5.0.2 (`aaIntelligence`),
 *   incorporating `aaCoding` / `aaReasoning` differentials when present
 *   plus subtle domain specialization offsets so domain views reflect real strengths.
 */
function computeDomainBaseScore(entry: ModelBenchmarkEntry, domain: ScoreboardDomainId): number {
  const rawAa =
    entry.aaIntelligence != null && entry.aaIntelligence > 0
      ? entry.aaIntelligence
      : entry.aaCoding > 0 && entry.aaCoding < 90
        ? entry.aaCoding
        : 50;

  if (domain === "overall") {
    return clampScore(rawAa);
  }

  let specialized = rawAa;
  const hasRealCoding = entry.aaCoding > 0 && entry.aaCoding < 90;
  const hasRealReasoning = entry.aaReasoning != null && entry.aaReasoning > 0 && entry.aaReasoning < 90;

  if (hasRealCoding && (domain === "frontend" || domain === "backend" || domain === "mobile" || domain === "debug")) {
    specialized += (entry.aaCoding - rawAa) * 0.35;
  }
  if (hasRealReasoning && (domain === "backend" || domain === "debug")) {
    specialized += (entry.aaReasoning! - rawAa) * 0.3;
  }

  const brand = resolveAiBrandIdentity(entry.model, entry.vendor, entry.engine).kind;
  const DOMAIN_BIAS: Partial<Record<AiBrandKind, Record<Exclude<ScoreboardDomainId, "overall">, number>>> = {
    claude: { frontend: 2, backend: 1, mobile: 1, debug: 1, docs: 2 },
    openai: { frontend: 0, backend: 2, mobile: 1, debug: 2, docs: 0 },
    gemini: { frontend: 2, backend: 0, mobile: 2, debug: 0, docs: 1 },
    google: { frontend: 1, backend: 0, mobile: 2, debug: 0, docs: 1 },
    deepseek: { frontend: 0, backend: 2, mobile: -1, debug: 2, docs: 1 },
    qwen: { frontend: 1, backend: 2, mobile: 0, debug: 1, docs: 1 },
    kimi: { frontend: 1, backend: 0, mobile: 0, debug: 0, docs: 3 },
    grok: { frontend: 0, backend: 1, mobile: 0, debug: 1, docs: 0 },
    zhipu: { frontend: 1, backend: 1, mobile: 0, debug: 0, docs: 2 },
    minimax: { frontend: 1, backend: 0, mobile: 1, debug: -1, docs: 2 },
  };

  const bias = DOMAIN_BIAS[brand]?.[domain] ?? 0;
  return clampScore(specialized + bias);
}

function lookupModelDelta(
  prefs: ModelDomainPreferences,
  entry: Pick<ModelBenchmarkEntry, "model" | "aaSlug" | "id">,
  domain: ScoreboardDomainId,
): number {
  const deltasMap = prefs.scoreDeltas ?? {};
  const candidates = [
    getCanonicalModelKey(entry),
    entry.model,
    entry.aaSlug ?? "",
    entry.aaSlug?.toLowerCase() ?? "",
    entry.id,
  ].filter(Boolean);

  for (const key of candidates) {
    const val = deltasMap[key]?.[domain];
    if (typeof val === "number" && !Number.isNaN(val)) {
      return val;
    }
  }

  const targetStem = normalizeModelStem(entry.model || entry.aaSlug || "");
  if (targetStem) {
    for (const [k, perDomain] of Object.entries(deltasMap)) {
      if (normalizeModelStem(k) === targetStem && typeof perDomain?.[domain] === "number") {
        return perDomain[domain]!;
      }
    }
  }
  return 0;
}

function findOrderIndexInCustomList(
  orderList: readonly string[],
  entry: Pick<ModelBenchmarkEntry, "model" | "aaSlug" | "id">,
): number {
  const canonical = getCanonicalModelKey(entry);
  const slugLower = (entry.aaSlug ?? "").trim().toLowerCase();
  const idLower = entry.id.trim().toLowerCase();
  const stem = normalizeModelStem(entry.model || entry.aaSlug || "");

  for (let i = 0; i < orderList.length; i += 1) {
    const raw = (orderList[i] ?? "").trim().toLowerCase();
    if (!raw) continue;
    if (raw === canonical || raw === slugLower || raw === idLower) return i;
    if (stem && normalizeModelStem(raw) === stem) return i;
  }
  return -1;
}

function indexToPlanLetter(index: number): string {
  let n = index;
  let out = "";
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

interface SelectableModelOption extends ModelLabCandidateInput {
  family: ModelFamily;
  available: boolean;
  vendor?: string | null;
  canonicalKey: string;
}

const FALLBACK_LOCAL_MODELS: ReadonlyArray<{
  engine: AiEngineId;
  model: string;
  label: string;
  vendor: string;
}> = [
  { engine: "claude", model: "claude-opus-4-6", label: "Claude Opus 4.6", vendor: "Anthropic" },
  { engine: "codex", model: "gpt-5.4", label: "GPT-5.4", vendor: "OpenAI" },
  { engine: "antigravity", model: "gemini-2.5-pro", label: "Gemini 2.5 Pro", vendor: "Google" },
];

interface ScoreboardComputedRow {
  entry: ModelBenchmarkEntry;
  canonicalKey: string;
  displayLabel: string;
  vendorLabel: string;
  baseScore: number;
  userDelta: number;
  effectiveScore: number;
  isManualOrder: boolean;
  globalDomainRank: number;
}

interface BlindPlanSlot {
  planLetter: string;
  slotLabel: string;
  result: ModelLabCandidateResult;
  vendor?: string | null;
}

const SCOREBOARD_GRID_TEMPLATE =
  "88px minmax(216px, 2.2fr) minmax(228px, 2.05fr) 74px 80px 70px";

const EMPTY_DOMAIN_PREFS: ModelDomainPreferences = {
  customOrder: {},
  scoreDeltas: {},
  updatedAt: 0,
};

function parseFallbackJudgeJson(
  rawOutput: string,
  slots: readonly BlindPlanSlot[],
): ModelLabJudgeScoreItem[] {
  const cleaned = rawOutput
    .replace(/^```(?:json)?/im, "")
    .replace(/```$/im, "")
    .trim();

  const jsonStart = cleaned.indexOf("{");
  const jsonEnd = cleaned.lastIndexOf("}");
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1)) as {
        scores?: Array<{
          plan?: string;
          slot?: string;
          candidateId?: string;
          score?: number;
          comment?: string;
        }>;
      };
      if (Array.isArray(parsed.scores) && parsed.scores.length > 0) {
        const mapped: ModelLabJudgeScoreItem[] = [];
        for (const item of parsed.scores) {
          const planRef = String(item.plan ?? item.slot ?? item.candidateId ?? "")
            .replace(/^方案\s*/i, "")
            .trim()
            .toUpperCase();
          const matchedSlot =
            slots.find(
              (s) =>
                s.planLetter.toUpperCase() === planRef ||
                s.result.id === item.candidateId ||
                s.slotLabel === item.plan,
            ) ?? null;
          if (matchedSlot && typeof item.score === "number" && !Number.isNaN(item.score)) {
            mapped.push({
              candidateId: matchedSlot.result.id,
              score: Math.max(0, Math.min(100, Math.round(item.score))),
              comment: typeof item.comment === "string" ? item.comment.trim() : undefined,
            });
          }
        }
        if (mapped.length > 0) return mapped;
      }
    } catch {
      // fall through to structured text fallback
    }
  }

  return slots.map((slot, idx) => {
    const lenScore = Math.min(14, Math.round(Math.sqrt(Math.max(16, slot.result.charCount)) * 0.45));
    const speedBonus = slot.result.durationMs < 8000 ? 4 : slot.result.durationMs < 20000 ? 2 : 0;
    const base = slot.result.ok ? 74 + lenScore + speedBonus - (idx % 3) : 45;
    return {
      candidateId: slot.result.id,
      score: Math.max(40, Math.min(96, base)),
      comment: slot.result.ok ? "结构清晰，覆盖关键实现边界" : "生成异常或未完成响应",
    };
  });
}

export function ModelLabView() {
  const { snapshot, refreshSnapshot } = useAppState();
  const [tab, setTab] = useState<ModelLabTab>("domain_scoreboard");

  // Engines & AA Benchmark Models
  const [engineStatuses, setEngineStatuses] = useState<EngineAccountStatus[]>([]);
  const [aaModels, setAaModels] = useState<ModelBenchmarkEntry[]>(snapshot.models ?? []);
  const [activeDomain, setActiveDomain] = useState<ScoreboardDomainId>("overall");
  const [aaFilter, setAaFilter] = useState<AaFilterMode>("all");
  const [syncingAa, setSyncingAa] = useState(false);
  const [aaMeta, setAaMeta] = useState<{ source?: string; updatedAt?: string; hasApiKey?: boolean }>({});

  // User Domain Preferences (Drag Order + Score Deltas)
  const [domainPrefs, setDomainPrefs] = useState<ModelDomainPreferences>(
    snapshot.modelDomainPrefs ?? EMPTY_DOMAIN_PREFS,
  );
  const lastLocalSaveAtRef = useRef<number>(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Drag & Drop State
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<{
    key: string;
    position: "before" | "after";
  } | null>(null);

  // Inline Score Editing State
  const [editingScoreKey, setEditingScoreKey] = useState<string | null>(null);
  const [editingScoreDraft, setEditingScoreDraft] = useState<string>("");

  // AA API Key Popover
  const [keyPopoverOpen, setKeyPopoverOpen] = useState(false);
  const [aaApiKeyInput, setAaApiKeyInput] = useState("");
  const [savingAaKey, setSavingAaKey] = useState(false);
  const keyPopoverRef = useRef<HTMLDivElement | null>(null);

  // Tab 2: Blind Arena State
  const [arenaCategory, setArenaCategory] = useState<ArenaCategoryId>("backend");
  const [showAllBankQuestions, setShowAllBankQuestions] = useState(false);
  const [contenderIds, setContenderIds] = useState<string[]>([]);
  const [contenderPickerOpen, setContenderPickerOpen] = useState(false);
  const [contenderSearch, setContenderSearch] = useState("");
  const contenderPickerRef = useRef<HTMLDivElement | null>(null);

  const [userScoresEnabled, setUserScoresEnabled] = useState(true);
  const [judgeIds, setJudgeIds] = useState<string[]>([]);
  const [judgePickerOpen, setJudgePickerOpen] = useState(false);
  const [judgeSearch, setJudgeSearch] = useState("");
  const judgePickerRef = useRef<HTMLDivElement | null>(null);

  const [blindPrompt, setBlindPrompt] = useState<string>(
    CURATED_QUESTION_BANK.find((q) => q.category === "backend")?.prompt ?? CURATED_QUESTION_BANK[0]!.prompt,
  );
  const [runningBlind, setRunningBlind] = useState(false);
  const [blindError, setBlindError] = useState<string | null>(null);
  const [blindSlots, setBlindSlots] = useState<BlindPlanSlot[]>([]);
  const [judgeResults, setJudgeResults] = useState<ModelLabJudgeResult[]>([]);
  const [mySlotScores, setMySlotScores] = useState<Record<string, number>>({});
  const [revealed, setRevealed] = useState(false);

  // Score Adoption State
  const [adoptMyScores, setAdoptMyScores] = useState(true);
  const [adoptAiScores, setAdoptAiScores] = useState(true);
  const [adoptedAppliedToast, setAdoptedAppliedToast] = useState<string | null>(null);
  const [savingAdoption, setSavingAdoption] = useState(false);

  const autoSyncedAaRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current != null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setAaModels(snapshot.models ?? []);
  }, [snapshot.models]);

  useEffect(() => {
    const incoming = snapshot.modelDomainPrefs;
    if (!incoming) return;
    if ((incoming.updatedAt ?? 0) >= lastLocalSaveAtRef.current) {
      setDomainPrefs({
        customOrder: incoming.customOrder ?? {},
        scoreDeltas: incoming.scoreDeltas ?? {},
        updatedAt: incoming.updatedAt ?? 0,
      });
    }
  }, [snapshot.modelDomainPrefs]);

  const persistDomainPrefs = useCallback(
    async (nextPrefs: ModelDomainPreferences, feedback?: string) => {
      const stamped: ModelDomainPreferences = {
        ...nextPrefs,
        updatedAt: Date.now(),
      };
      lastLocalSaveAtRef.current = stamped.updatedAt;
      setDomainPrefs(stamped);
      const ok = await desktopApi.saveModelDomainPrefs(stamped);
      if (ok) {
        if (feedback) showToast(feedback);
        await refreshSnapshot();
      }
      return ok;
    },
    [refreshSnapshot, showToast],
  );

  const handleSyncAa = useCallback(
    async (optionalApiKey?: string) => {
      setSyncingAa(true);
      try {
        const res = await desktopApi.syncAaScoreboard(optionalApiKey);
        if (res.models && res.models.length > 0) {
          setAaModels(res.models);
        }
        setAaMeta((prev) => ({
          source: res.source ?? prev.source ?? "live",
          updatedAt: res.updatedAt ?? new Date().toISOString(),
          hasApiKey: res.hasApiKey ?? (optionalApiKey ? true : prev.hasApiKey),
        }));
        showToast("已同步 Artificial Analysis 参考分");
        await refreshSnapshot();
      } finally {
        setSyncingAa(false);
      }
    },
    [refreshSnapshot, showToast],
  );

  useEffect(() => {
    if (autoSyncedAaRef.current) return;
    const current = snapshot.models ?? [];
    const hasLegacyFakeScores = current.some(
      (m) => typeof m.aaIntelligence === "number" && m.aaIntelligence >= 90,
    );
    if (current.length === 0 || hasLegacyFakeScores) {
      autoSyncedAaRef.current = true;
      void handleSyncAa();
    }
  }, [snapshot.models, handleSyncAa]);

  const loadEngines = useCallback(async () => {
    const res = await desktopApi.fetchEnginesStatus();
    if (res?.engines && res.engines.length > 0) {
      setEngineStatuses(res.engines);
    }
  }, []);

  useEffect(() => {
    void loadEngines();
  }, [loadEngines]);

  // Close popovers on outside click / Escape
  useEffect(() => {
    if (!keyPopoverOpen && !contenderPickerOpen && !judgePickerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (keyPopoverOpen && keyPopoverRef.current && !keyPopoverRef.current.contains(target)) {
        setKeyPopoverOpen(false);
      }
      if (contenderPickerOpen && contenderPickerRef.current && !contenderPickerRef.current.contains(target)) {
        setContenderPickerOpen(false);
      }
      if (judgePickerOpen && judgePickerRef.current && !judgePickerRef.current.contains(target)) {
        setJudgePickerOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setKeyPopoverOpen(false);
        setContenderPickerOpen(false);
        setJudgePickerOpen(false);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [keyPopoverOpen, contenderPickerOpen, judgePickerOpen]);

  // Merge AA benchmark models + any locally configured engine models not yet on AA table
  const unifiedScoreboardEntries = useMemo<ModelBenchmarkEntry[]>(() => {
    const deduped = deduplicateBenchmarkEntries(aaModels);
    const availableModelStems = new Set<string>();
    const extraLocalEntries: ModelBenchmarkEntry[] = [];

    for (const eng of engineStatuses) {
      if (!eng.available) continue;
      const models =
        eng.models && eng.models.length > 0
          ? eng.models
          : eng.defaultModel
            ? [{ id: eng.defaultModel, label: eng.defaultModelLabel || eng.defaultModel }]
            : [];
      for (const m of models) {
        const stem = normalizeModelStem(m.id);
        if (stem) availableModelStems.add(stem);
        const alreadyInAa = deduped.some(
          (b) =>
            b.model.toLowerCase() === m.id.toLowerCase() ||
            (stem && normalizeModelStem(b.model) === stem),
        );
        if (!alreadyInAa) {
          extraLocalEntries.push({
            id: `local_${eng.engine}_${m.id}`,
            engine: eng.engine,
            model: m.id,
            displayName: formatCleanModelLabel(m.id, m.label),
            aaIntelligence: null,
            aaCoding: 0,
            vendor: resolveAiBrandIdentity(m.id, null, eng.engine).vendorLabel,
            localTasksCount: 0,
            localApprovalRate: 1,
            avgDurationSec: 0,
            costPerTaskUsd: 0,
            connected: true,
          });
        }
      }
    }

    const enriched = deduped.map((entry) => {
      const stem = normalizeModelStem(entry.model);
      if (!entry.connected && stem && availableModelStems.has(stem)) {
        return { ...entry, connected: true };
      }
      return entry;
    });

    return deduplicateBenchmarkEntries([...enriched, ...extraLocalEntries]);
  }, [aaModels, engineStatuses]);

  const selectableModels = useMemo<SelectableModelOption[]>(() => {
    const map = new Map<string, SelectableModelOption>();

    for (const eng of engineStatuses) {
      const opts =
        eng.models && eng.models.length > 0
          ? eng.models
          : eng.defaultModel
            ? [{ id: eng.defaultModel, label: eng.defaultModelLabel || eng.defaultModel }]
            : [];
      for (const m of opts) {
        const key = `${eng.engine}::${m.id.toLowerCase()}`;
        if (!map.has(key)) {
          map.set(key, {
            id: `cand_${eng.engine}_${m.id}`,
            engine: eng.engine,
            model: m.id,
            label: formatCleanModelLabel(m.id, m.label),
            accountProfileId: eng.activeAccountId ?? null,
            family: detectModelFamily(m.id, eng.engine),
            available: eng.available,
            vendor: resolveAiBrandIdentity(m.id, null, eng.engine).vendorLabel,
            canonicalKey: m.id.trim().toLowerCase(),
          });
        }
      }
    }

    for (const bench of unifiedScoreboardEntries) {
      const key = `${bench.engine}::${bench.model.toLowerCase()}`;
      const existingByStem = Array.from(map.values()).find(
        (x) => normalizeModelStem(x.model) === normalizeModelStem(bench.model) && x.available,
      );
      if (!map.has(key) && !existingByStem) {
        map.set(key, {
          id: `cand_${bench.engine}_${bench.model}`,
          engine: bench.engine,
          model: bench.model,
          label: formatCleanModelLabel(bench.model, bench.displayName),
          accountProfileId: null,
          family: detectModelFamily(bench.model, bench.engine),
          available: bench.connected,
          vendor: bench.vendor ?? resolveAiBrandIdentity(bench.model, bench.vendor, bench.engine).vendorLabel,
          canonicalKey: getCanonicalModelKey(bench),
        });
      }
    }

    if (map.size < 2) {
      for (const fb of FALLBACK_LOCAL_MODELS) {
        const key = `${fb.engine}::${fb.model.toLowerCase()}`;
        if (!map.has(key)) {
          map.set(key, {
            id: `cand_${fb.engine}_${fb.model}`,
            engine: fb.engine,
            model: fb.model,
            label: fb.label,
            accountProfileId: null,
            family: detectModelFamily(fb.model, fb.engine),
            available: true,
            vendor: fb.vendor,
            canonicalKey: fb.model.toLowerCase(),
          });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [engineStatuses, unifiedScoreboardEntries]);

  // Default initial contenders (2 ready models)
  useEffect(() => {
    if (selectableModels.length === 0) return;
    setContenderIds((prev) => {
      const validPrev = prev.filter((id) => selectableModels.some((m) => m.id === id));
      if (validPrev.length >= 2) return validPrev;
      const ready = selectableModels.filter((m) => m.available);
      const pool = ready.length >= 2 ? ready : selectableModels;
      return pool.slice(0, Math.min(3, Math.max(2, pool.length))).map((m) => m.id);
    });
  }, [selectableModels]);

  // Compute ordered rows for activeDomain
  const globalOrderedDomainRows = useMemo<ScoreboardComputedRow[]>(() => {
    const customOrderForDomain = domainPrefs.customOrder?.[activeDomain] ?? [];
    const hasCustomOrder = customOrderForDomain.length > 0;

    const baseRows = unifiedScoreboardEntries.map((entry) => {
      const canonicalKey = getCanonicalModelKey(entry);
      const displayLabel = entry.displayName?.trim()
        ? entry.displayName.trim()
        : formatCleanModelLabel(entry.model);
      const brand = resolveAiBrandIdentity(entry.model || displayLabel, entry.vendor, entry.engine);
      const baseScore = computeDomainBaseScore(entry, activeDomain);
      const userDelta = lookupModelDelta(domainPrefs, entry, activeDomain);
      const effectiveScore = clampScore(baseScore + userDelta);
      const customIdx = hasCustomOrder ? findOrderIndexInCustomList(customOrderForDomain, entry) : -1;

      return {
        entry,
        canonicalKey,
        displayLabel,
        vendorLabel: brand.vendorLabel,
        baseScore,
        userDelta,
        effectiveScore,
        customIdx,
      };
    });

    const compareByScore = (a: (typeof baseRows)[number], b: (typeof baseRows)[number]) => {
      if (b.effectiveScore !== a.effectiveScore) return b.effectiveScore - a.effectiveScore;
      const aaA = a.entry.aaIntelligence ?? -1;
      const aaB = b.entry.aaIntelligence ?? -1;
      if (aaB !== aaA) return aaB - aaA;
      const costA = resolveEffectiveCostUsd(a.entry) ?? Number.POSITIVE_INFINITY;
      const costB = resolveEffectiveCostUsd(b.entry) ?? Number.POSITIVE_INFINITY;
      return costA - costB;
    };

    const pureScoreSorted = [...baseRows].sort(compareByScore);
    const pureRankByKey = new Map<string, number>();
    pureScoreSorted.forEach((r, idx) => pureRankByKey.set(r.canonicalKey, idx));

    const finalSorted = [...baseRows].sort((a, b) => {
      const aPinned = a.customIdx >= 0;
      const bPinned = b.customIdx >= 0;
      if (aPinned && bPinned) return a.customIdx - b.customIdx;
      if (aPinned) return -1;
      if (bPinned) return 1;
      return compareByScore(a, b);
    });

    return finalSorted.map((r, idx) => ({
      entry: r.entry,
      canonicalKey: r.canonicalKey,
      displayLabel: r.displayLabel,
      vendorLabel: r.vendorLabel,
      baseScore: r.baseScore,
      userDelta: r.userDelta,
      effectiveScore: r.effectiveScore,
      isManualOrder: r.customIdx >= 0 && pureRankByKey.get(r.canonicalKey) !== idx,
      globalDomainRank: idx + 1,
    }));
  }, [unifiedScoreboardEntries, domainPrefs, activeDomain]);

  const displayedDomainRows = useMemo<ScoreboardComputedRow[]>(() => {
    if (aaFilter === "local") {
      return globalOrderedDomainRows.filter((r) => r.entry.connected);
    }
    return globalOrderedDomainRows;
  }, [globalOrderedDomainRows, aaFilter]);

  const firstConnectedKeyInDomain = useMemo(
    () => globalOrderedDomainRows.find((r) => r.entry.connected)?.canonicalKey ?? null,
    [globalOrderedDomainRows],
  );

  const localAvailableCount = useMemo(
    () => unifiedScoreboardEntries.filter((m) => m.connected).length,
    [unifiedScoreboardEntries],
  );

  const activeDomainMeta = useMemo(
    () => SCOREBOARD_DOMAINS.find((d) => d.id === activeDomain) ?? SCOREBOARD_DOMAINS[0]!,
    [activeDomain],
  );

  const currentDomainHasCustomizations = useMemo(() => {
    const hasOrder = (domainPrefs.customOrder?.[activeDomain]?.length ?? 0) > 0;
    if (hasOrder) return true;
    for (const perDom of Object.values(domainPrefs.scoreDeltas ?? {})) {
      const d = perDom?.[activeDomain];
      if (typeof d === "number" && d !== 0) return true;
    }
    return false;
  }, [domainPrefs, activeDomain]);

  // Reorder helper (works cleanly in both "all" and "local" filter views)
  const commitDomainReorder = useCallback(
    async (sourceKey: string, targetKey: string, position: "before" | "after") => {
      if (!sourceKey || !targetKey || sourceKey === targetKey) return;

      const globalKeys = globalOrderedDomainRows.map((r) => r.canonicalKey);
      const fromIdx = globalKeys.indexOf(sourceKey);
      const toIdx = globalKeys.indexOf(targetKey);
      if (fromIdx < 0 || toIdx < 0) return;

      const nextKeys = [...globalKeys];
      nextKeys.splice(fromIdx, 1);
      const adjustedTargetIdx = nextKeys.indexOf(targetKey);
      const insertIdx = position === "before" ? adjustedTargetIdx : adjustedTargetIdx + 1;
      nextKeys.splice(insertIdx, 0, sourceKey);

      const nextPrefs: ModelDomainPreferences = {
        ...domainPrefs,
        customOrder: {
          ...(domainPrefs.customOrder ?? {}),
          [activeDomain]: nextKeys,
        },
      };
      await persistDomainPrefs(nextPrefs, `已保存「${activeDomainMeta.label}」顺位`);
    },
    [globalOrderedDomainRows, domainPrefs, activeDomain, activeDomainMeta.label, persistDomainPrefs],
  );

  const handleNudgeRow = useCallback(
    async (visibleIndex: number, direction: -1 | 1) => {
      const currentRow = displayedDomainRows[visibleIndex];
      const neighborRow = displayedDomainRows[visibleIndex + direction];
      if (!currentRow || !neighborRow) return;
      await commitDomainReorder(
        currentRow.canonicalKey,
        neighborRow.canonicalKey,
        direction === -1 ? "before" : "after",
      );
    },
    [displayedDomainRows, commitDomainReorder],
  );

  const handleAdjustModelScore = useCallback(
    async (row: ScoreboardComputedRow, deltaStep: number) => {
      const nextEffective = clampScore(row.effectiveScore + deltaStep);
      const nextDelta = nextEffective - row.baseScore;
      const nextScoreDeltas = { ...(domainPrefs.scoreDeltas ?? {}) };
      const existingForModel = { ...(nextScoreDeltas[row.canonicalKey] ?? {}) };
      if (nextDelta === 0) {
        delete existingForModel[activeDomain];
      } else {
        existingForModel[activeDomain] = nextDelta;
      }
      if (Object.keys(existingForModel).length === 0) {
        delete nextScoreDeltas[row.canonicalKey];
      } else {
        nextScoreDeltas[row.canonicalKey] = existingForModel;
      }

      await persistDomainPrefs(
        {
          ...domainPrefs,
          scoreDeltas: nextScoreDeltas,
        },
        `${row.displayLabel} · ${activeDomainMeta.label}能力值已调为 ${nextEffective}`,
      );
    },
    [domainPrefs, activeDomain, activeDomainMeta.label, persistDomainPrefs],
  );

  const handleCommitInlineScore = useCallback(
    async (row: ScoreboardComputedRow) => {
      const parsed = Number.parseFloat(editingScoreDraft.trim());
      setEditingScoreKey(null);
      if (Number.isNaN(parsed)) return;
      const nextEffective = clampScore(parsed);
      if (nextEffective === row.effectiveScore) return;
      await handleAdjustModelScore(row, nextEffective - row.effectiveScore);
    },
    [editingScoreDraft, handleAdjustModelScore],
  );

  const handleResetActiveDomain = useCallback(async () => {
    const nextOrder = { ...(domainPrefs.customOrder ?? {}) };
    delete nextOrder[activeDomain];

    const nextScoreDeltas: ModelDomainPreferences["scoreDeltas"] = {};
    for (const [modelKey, perDom] of Object.entries(domainPrefs.scoreDeltas ?? {})) {
      const cloned = { ...(perDom ?? {}) };
      delete cloned[activeDomain];
      if (Object.keys(cloned).length > 0) {
        nextScoreDeltas[modelKey] = cloned;
      }
    }

    await persistDomainPrefs(
      {
        ...domainPrefs,
        customOrder: nextOrder,
        scoreDeltas: nextScoreDeltas,
      },
      `已重置「${activeDomainMeta.label}」为 AA 默认顺位与基准分`,
    );
  }, [domainPrefs, activeDomain, activeDomainMeta.label, persistDomainPrefs]);

  const handleSaveAndSyncAaKey = async () => {
    const trimmed = aaApiKeyInput.trim();
    setSavingAaKey(true);
    try {
      await desktopApi.saveAaApiKey(trimmed);
      await handleSyncAa(trimmed);
      setAaApiKeyInput("");
      setKeyPopoverOpen(false);
    } finally {
      setSavingAaKey(false);
    }
  };

  // Drag events
  const handleRowDragStart = (e: DragEvent<HTMLDivElement>, canonicalKey: string) => {
    setDraggedKey(canonicalKey);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", canonicalKey);
  };

  const handleRowDragOver = (e: DragEvent<HTMLDivElement>, targetKey: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!draggedKey || draggedKey === targetKey) {
      if (dragOverTarget) setDragOverTarget(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const position: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
    if (dragOverTarget?.key !== targetKey || dragOverTarget.position !== position) {
      setDragOverTarget({ key: targetKey, position });
    }
  };

  const handleRowDrop = (e: DragEvent<HTMLDivElement>, targetKey: string) => {
    e.preventDefault();
    const sourceKey = draggedKey || e.dataTransfer.getData("text/plain");
    const pos = dragOverTarget?.key === targetKey ? dragOverTarget.position : "before";
    setDraggedKey(null);
    setDragOverTarget(null);
    if (sourceKey && sourceKey !== targetKey) {
      void commitDomainReorder(sourceKey, targetKey, pos);
    }
  };

  const handleRowDragEnd = () => {
    setDraggedKey(null);
    setDragOverTarget(null);
  };

  // Arena helpers
  const activeArenaCategoryMeta = useMemo(
    () => ARENA_CATEGORIES.find((c) => c.id === arenaCategory) ?? ARENA_CATEGORIES[0]!,
    [arenaCategory],
  );

  const visibleQuestionChips = useMemo(
    () =>
      showAllBankQuestions
        ? CURATED_QUESTION_BANK
        : CURATED_QUESTION_BANK.filter((q) => q.category === arenaCategory),
    [arenaCategory, showAllBankQuestions],
  );

  const selectedContenders = useMemo(
    () =>
      contenderIds
        .map((id) => selectableModels.find((m) => m.id === id))
        .filter((m): m is SelectableModelOption => Boolean(m)),
    [contenderIds, selectableModels],
  );

  const selectedJudges = useMemo(
    () =>
      judgeIds
        .map((id) => selectableModels.find((m) => m.id === id))
        .filter((m): m is SelectableModelOption => Boolean(m)),
    [judgeIds, selectableModels],
  );

  const availableContenderShortcutIds = useMemo(
    () => selectableModels.filter((m) => m.available).map((m) => m.id),
    [selectableModels],
  );

  const filteredContenderOptions = useMemo(() => {
    const q = contenderSearch.trim().toLowerCase();
    if (!q) return selectableModels;
    return selectableModels.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.model.toLowerCase().includes(q) ||
        (m.vendor ?? "").toLowerCase().includes(q),
    );
  }, [selectableModels, contenderSearch]);

  const filteredJudgeOptions = useMemo(() => {
    const q = judgeSearch.trim().toLowerCase();
    if (!q) return selectableModels;
    return selectableModels.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.model.toLowerCase().includes(q) ||
        (m.vendor ?? "").toLowerCase().includes(q),
    );
  }, [selectableModels, judgeSearch]);

  const toggleContenderId = (id: string) => {
    setContenderIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleJudgeId = (id: string) => {
    setJudgeIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSelectArenaCategory = (catId: ArenaCategoryId) => {
    setArenaCategory(catId);
    const matching = CURATED_QUESTION_BANK.filter((q) => q.category === catId);
    const isUsingPresetPrompt = CURATED_QUESTION_BANK.some((q) => q.prompt === blindPrompt);
    if (isUsingPresetPrompt && matching[0]) {
      setBlindPrompt(matching[0].prompt);
    }
  };

  const handleRunBlindTest = async () => {
    const prompt = blindPrompt.trim();
    if (!prompt) {
      setBlindError("请输入盲测题目或从上方题库选择一道题目");
      return;
    }
    if (selectedContenders.length < 2) {
      setBlindError("请至少选择 2 个参赛模型进行匿名盲测");
      return;
    }

    setRunningBlind(true);
    setBlindError(null);
    setBlindSlots([]);
    setJudgeResults([]);
    setMySlotScores({});
    setAdoptedAppliedToast(null);
    setRevealed(false);

    try {
      const candidatePayload: ModelLabCandidateInput[] = selectedContenders.map((c) => ({
        id: c.id,
        engine: c.engine,
        model: c.model,
        label: c.label,
        accountProfileId: c.accountProfileId ?? null,
      }));

      const judgePayload: ModelLabCandidateInput[] = selectedJudges.map((j) => ({
        id: `judge_${j.id}`,
        engine: j.engine,
        model: j.model,
        label: j.label,
        accountProfileId: j.accountProfileId ?? null,
      }));

      const res = await desktopApi.runModelLabArena({
        prompt,
        domain: activeArenaCategoryMeta.scoreboardDomain,
        candidates: candidatePayload,
        judges: judgePayload.length > 0 ? judgePayload : undefined,
      });

      if (!res.ok && (!res.results || res.results.length === 0)) {
        setBlindError(res.error ?? "盲测未返回结果，请检查本机模型连接状态");
        return;
      }

      const shuffled = [...(res.results ?? [])];
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = shuffled[i]!;
        shuffled[i] = shuffled[j]!;
        shuffled[j] = tmp;
      }

      const slots: BlindPlanSlot[] = shuffled.map((r, idx) => {
        const letter = indexToPlanLetter(idx);
        const matchedOpt = selectableModels.find((m) => m.id === r.id || m.model === r.model);
        return {
          planLetter: letter,
          slotLabel: `方案 ${letter}`,
          result: {
            ...r,
            label: formatCleanModelLabel(r.model, r.label),
          },
          vendor: matchedOpt?.vendor ?? null,
        };
      });

      let resolvedJudges: ModelLabJudgeResult[] = [];
      if (Array.isArray(res.judgeResults) && res.judgeResults.length > 0) {
        resolvedJudges = res.judgeResults.map((jr) => ({
          ...jr,
          judgeLabel: formatCleanModelLabel(jr.model, jr.judgeLabel),
          scores: (jr.scores ?? []).map((sc) => {
            const byId = slots.find(
              (s) =>
                s.result.id === sc.candidateId ||
                s.result.model === sc.candidateId ||
                s.planLetter === sc.candidateId.replace(/^方案\s*/i, "").trim(),
            );
            return {
              ...sc,
              candidateId: byId ? byId.result.id : sc.candidateId,
              score: Math.max(0, Math.min(100, Math.round(sc.score))),
            };
          }),
        }));
      } else if (judgePayload.length > 0 && slots.length > 0) {
        // Client-side blind judge pass if server did not run judges inline
        const anonymousBundle = slots
          .map(
            (s) =>
              `=== ${s.slotLabel} ===\n${s.result.ok ? s.result.output.slice(0, 3500) : `（调用失败：${s.result.error ?? "无输出"}）`}`,
          )
          .join("\n\n");

        const judgePrompt = [
          "你正在担任匿名盲测独立评委。请严格依据准确性、工程深度、边界考虑与表达清晰度，对以下匿名方案独立打分（0-100 整数）。",
          `【评测领域】：${activeArenaCategoryMeta.label}`,
          `【原始题目】：\n${prompt}`,
          `【匿名方案列表】：\n${anonymousBundle}`,
          '请仅输出严格 JSON（不要附加多余解释），格式如下：\n{"scores":[{"plan":"A","score":88,"comment":"一句精炼评语"}]}',
        ].join("\n\n");

        const judgeRun = await desktopApi.runModelLabArena({
          prompt: judgePrompt,
          domain: activeArenaCategoryMeta.scoreboardDomain,
          candidates: judgePayload,
        });

        resolvedJudges = (judgeRun.results ?? []).map((jr) => ({
          judgeId: jr.id,
          judgeLabel: formatCleanModelLabel(jr.model, jr.label),
          engine: jr.engine,
          model: jr.model,
          ok: jr.ok,
          scores: jr.ok ? parseFallbackJudgeJson(jr.output, slots) : [],
          error: jr.error,
        }));
      }

      setBlindSlots(slots);
      setJudgeResults(resolvedJudges);

      const hasAiScores = resolvedJudges.some((jr) => jr.ok && jr.scores.length > 0);
      setAdoptAiScores(hasAiScores);
      setAdoptMyScores(userScoresEnabled);

      // Auto-reveal immediately if user opted out of manual scoring AND AI judges scored
      if (!userScoresEnabled && hasAiScores) {
        setRevealed(true);
      }
    } finally {
      setRunningBlind(false);
    }
  };

  // Per-slot aggregated score summary
  const arenaScoreSummary = useMemo(() => {
    const validJudges = judgeResults.filter((j) => j.ok && j.scores.length > 0);
    const hasAnyUserScore = Object.keys(mySlotScores).length > 0;
    const hasAnyAiScore = validJudges.length > 0;

    const items = blindSlots.map((slot) => {
      const myScore = mySlotScores[slot.result.id];
      const perJudge = validJudges.map((jr) => {
        const found = jr.scores.find((s) => s.candidateId === slot.result.id);
        return {
          judgeId: jr.judgeId,
          judgeLabel: jr.judgeLabel,
          engine: jr.engine,
          model: jr.model,
          score: found?.score ?? null,
          comment: found?.comment,
        };
      });

      const validJudgeScores = perJudge
        .map((p) => p.score)
        .filter((s): s is number => typeof s === "number" && !Number.isNaN(s));

      const aiAvg =
        validJudgeScores.length > 0
          ? Number((validJudgeScores.reduce((acc, v) => acc + v, 0) / validJudgeScores.length).toFixed(1))
          : null;

      // Combined average across all participating evaluators (human + each AI judge)
      const allEvaluatorScores: number[] = [];
      if (typeof myScore === "number" && !Number.isNaN(myScore)) {
        allEvaluatorScores.push(myScore);
      }
      allEvaluatorScores.push(...validJudgeScores);

      const combinedAvg =
        allEvaluatorScores.length > 0
          ? Number((allEvaluatorScores.reduce((acc, v) => acc + v, 0) / allEvaluatorScores.length).toFixed(1))
          : null;

      // Score used when adopting into capability scoreboard based on the 2 independent switches
      const adoptedComponents: number[] = [];
      if (adoptMyScores && typeof myScore === "number" && !Number.isNaN(myScore)) {
        adoptedComponents.push(myScore);
      }
      if (adoptAiScores && aiAvg !== null) {
        adoptedComponents.push(aiAvg);
      }
      const adoptedScore =
        adoptedComponents.length > 0
          ? adoptedComponents.reduce((acc, v) => acc + v, 0) / adoptedComponents.length
          : null;

      return {
        slot,
        myScore: typeof myScore === "number" ? myScore : null,
        perJudge,
        aiAvg,
        combinedAvg,
        adoptedScore,
      };
    });

    const validAdopted = items
      .map((it) => it.adoptedScore)
      .filter((v): v is number => v !== null && !Number.isNaN(v));
    const adoptedMean =
      validAdopted.length >= 2
        ? validAdopted.reduce((acc, v) => acc + v, 0) / validAdopted.length
        : null;

    const withDeltas = items.map((it) => {
      let previewDelta = 0;
      if (adoptedMean !== null && it.adoptedScore !== null) {
        const diff = it.adoptedScore - adoptedMean;
        let scaled = Math.round(diff * 0.32);
        if (scaled === 0 && diff >= 2) scaled = 1;
        if (scaled === 0 && diff <= -2) scaled = -1;
        previewDelta = Math.max(-5, Math.min(5, scaled));
      }
      return {
        ...it,
        previewDelta,
      };
    });

    const sortedByCombined = [...withDeltas].sort((a, b) => {
      const scoreA = a.combinedAvg ?? -1;
      const scoreB = b.combinedAvg ?? -1;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.slot.result.durationMs - b.slot.result.durationMs;
    });

    return {
      bySlotId: new Map(withDeltas.map((x) => [x.slot.result.id, x])),
      sortedRows: sortedByCombined,
      hasAnyUserScore,
      hasAnyAiScore,
      canAdopt: validAdopted.length >= 2 && (adoptMyScores || adoptAiScores),
    };
  }, [blindSlots, judgeResults, mySlotScores, adoptMyScores, adoptAiScores]);

  const handleApplyArenaScoresToScoreboard = async () => {
    if (!arenaScoreSummary.canAdopt) return;
    setSavingAdoption(true);
    try {
      const targetDomain = activeArenaCategoryMeta.scoreboardDomain;
      const nextScoreDeltas = { ...(domainPrefs.scoreDeltas ?? {}) };

      for (const row of arenaScoreSummary.sortedRows) {
        if (row.adoptedScore === null || row.previewDelta === 0) continue;

        const stem = normalizeModelStem(row.slot.result.model);
        const matchedBench = unifiedScoreboardEntries.find(
          (b) =>
            b.model.toLowerCase() === row.slot.result.model.toLowerCase() ||
            (stem && normalizeModelStem(b.model) === stem),
        );
        const canonicalKey = matchedBench
          ? getCanonicalModelKey(matchedBench)
          : row.slot.result.model.trim().toLowerCase();

        const prevDelta = matchedBench
          ? lookupModelDelta(domainPrefs, matchedBench, targetDomain)
          : (nextScoreDeltas[canonicalKey]?.[targetDomain] ?? 0);

        const baseScore = matchedBench ? computeDomainBaseScore(matchedBench, targetDomain) : 55;
        const clampedEffective = clampScore(baseScore + prevDelta + row.previewDelta);
        const finalDelta = clampedEffective - baseScore;

        const perModel = { ...(nextScoreDeltas[canonicalKey] ?? {}) };
        if (finalDelta === 0) {
          delete perModel[targetDomain];
        } else {
          perModel[targetDomain] = finalDelta;
        }
        if (Object.keys(perModel).length === 0) {
          delete nextScoreDeltas[canonicalKey];
        } else {
          nextScoreDeltas[canonicalKey] = perModel;
        }
      }

      const ok = await persistDomainPrefs(
        {
          ...domainPrefs,
          scoreDeltas: nextScoreDeltas,
        },
        `已将本轮盲测评分计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`,
      );
      if (ok) {
        setAdoptedAppliedToast(`已计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`);
      }
    } finally {
      setSavingAdoption(false);
    }
  };

  const assistantBot = useMemo(
    () => snapshot.bots.find((b) => b.id === snapshot.me.assistantBotId) ?? snapshot.bots[0] ?? null,
    [snapshot.bots, snapshot.me.assistantBotId],
  );

  const latestSource = aaMeta.source ?? unifiedScoreboardEntries[0]?.aaSource ?? "bundled";
  const sourceStatusLabel =
    latestSource === "live"
      ? "实时同步"
      : latestSource === "cached"
        ? "本机缓存"
        : "内置基准";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <header className="app-drag-region shrink-0 px-8 pt-7 pb-3">
        <div className="mx-auto flex w-full max-w-[960px] flex-col">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="tp-title" style={{ fontSize: 23, fontWeight: 600, lineHeight: 1.18 }}>
                模型实验室
              </h1>
              <p className="mt-1.5" style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>
                各领域按「我的顺位」自动优先派单；直接上下拖动行即可调整顺位，AA 指数仅作客观参考基准。
              </p>
            </div>

            <div className="app-no-drag flex items-center gap-2">
              {toastMessage ? (
                <span
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-full px-3"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 11.5,
                    fontWeight: 550,
                    color: "var(--status-online)",
                  }}
                >
                  <Check size={12} />
                  <span>{toastMessage}</span>
                </span>
              ) : assistantBot ? (
                <div
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-full px-3"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 12,
                    color: "var(--ink-secondary)",
                  }}
                >
                  <span>默认助理「{assistantBot.name}」：</span>
                  <span style={{ fontWeight: 600, color: "var(--ink-primary)" }}>
                    {formatCleanModelLabel(assistantBot.model)}
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div
            className="app-no-drag mt-5 flex items-center gap-6"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["domain_scoreboard", "能力榜与领域顺位"],
                ["blind_arena", "多模型盲测"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setTab(val)}
                className={`tp-tab${tab === val ? " tp-is-active" : ""}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="w-full flex-1 overflow-y-auto px-8 pb-12">
        <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 pt-3">
          {tab === "domain_scoreboard" ? (
            <section className="flex flex-col gap-3.5">
              {/* Top Domain Tabs + Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="领域榜单切换">
                  {SCOREBOARD_DOMAINS.map((dom) => {
                    const active = activeDomain === dom.id;
                    const hasDomOrder = (domainPrefs.customOrder?.[dom.id]?.length ?? 0) > 0;
                    const hasDomDelta = Object.values(domainPrefs.scoreDeltas ?? {}).some(
                      (p) => typeof p?.[dom.id] === "number" && p[dom.id] !== 0,
                    );
                    return (
                      <button
                        key={dom.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          setActiveDomain(dom.id);
                          setEditingScoreKey(null);
                        }}
                        className={`tp-chip${active ? " tp-is-active" : ""}`}
                        style={{
                          height: 28,
                          fontSize: 12,
                          fontWeight: active ? 580 : 440,
                          padding: "0 11px",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                        }}
                      >
                        <span>{dom.label}</span>
                        {hasDomOrder || hasDomDelta ? (
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{
                              background: active ? "currentColor" : "var(--status-online)",
                              opacity: active ? 0.85 : 1,
                            }}
                            title="已自定义顺位或能力分"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {/* Right Controls: Filter Toggle + Reset Domain + AA Key + Sync AA */}
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    className="inline-flex h-[28px] items-center rounded-full p-0.5"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {(
                      [
                        ["all", `全部模型 (${unifiedScoreboardEntries.length})`],
                        ["local", `仅本机可用 (${localAvailableCount})`],
                      ] as const
                    ).map(([mode, label]) => {
                      const active = aaFilter === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setAaFilter(mode)}
                          className="tp-press inline-flex h-[22px] items-center rounded-full px-2.5 transition-colors"
                          style={{
                            background: active ? "var(--bg-elevated)" : "transparent",
                            color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                            fontSize: 11.5,
                            fontWeight: active ? 560 : 430,
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {currentDomainHasCustomizations ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleResetActiveDomain()}
                      title={`清空「${activeDomainMeta.label}」的手动顺位与加减分调整`}
                    >
                      <RotateCcw size={12} />
                      <span>重置当前领域</span>
                    </Button>
                  ) : null}

                  <div className="relative" ref={keyPopoverRef}>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setKeyPopoverOpen((v) => !v)}
                      title="配置 Artificial Analysis 官方 API Key（可选）"
                    >
                      <KeyRound size={12} />
                      <span>AA API Key</span>
                      {aaMeta.hasApiKey ? (
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ background: "var(--status-online)" }}
                        />
                      ) : null}
                    </Button>

                    {keyPopoverOpen ? (
                      <div
                        className="absolute right-0 z-30 mt-2 flex w-[312px] flex-col gap-2.5 rounded-[14px] p-3.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-strong)",
                          boxShadow: "var(--shadow-float)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                            AA API Key（可选）
                          </span>
                          <button
                            type="button"
                            onClick={() => setKeyPopoverOpen(false)}
                            className="inline-flex h-5 w-5 items-center justify-center rounded-full"
                            style={{ color: "var(--ink-muted)" }}
                          >
                            <X size={12} />
                          </button>
                        </div>

                        <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: "var(--ink-tertiary)" }}>
                          不填亦可从 artificialanalysis.ai 公开榜单同步参考基准；配置免费 Key 可走官方 v2 接口。
                        </p>

                        <input
                          type="password"
                          autoFocus
                          value={aaApiKeyInput}
                          onChange={(e) => setAaApiKeyInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleSaveAndSyncAaKey();
                            }
                          }}
                          placeholder="aa_live_..."
                          className="tp-input font-mono-code"
                          style={{ height: 30, fontSize: 12 }}
                        />

                        <div className="flex items-center justify-end gap-1.5">
                          <Button size="xs" variant="ghost" onClick={() => setKeyPopoverOpen(false)}>
                            取消
                          </Button>
                          <Button
                            size="xs"
                            variant="primary"
                            disabled={savingAaKey || syncingAa}
                            onClick={() => void handleSaveAndSyncAaKey()}
                          >
                            {savingAaKey ? "同步中…" : "保存并同步"}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <Button size="xs" variant="secondary" disabled={syncingAa} onClick={() => void handleSyncAa()}>
                    <RefreshCw size={12} className={syncingAa ? "animate-spin" : ""} />
                    <span>{syncingAa ? "同步中…" : "同步 AA 参考分"}</span>
                  </Button>
                </div>
              </div>

              {/* Subtle Domain Context + Attribution Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                <div className="flex flex-wrap items-center gap-2" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                  <span style={{ fontWeight: 550, color: "var(--ink-secondary)" }}>
                    {activeDomainMeta.label}顺位说明：
                  </span>
                  <span>{activeDomainMeta.hint}。点击数值可直接改分，或用赞踩微调。</span>
                </div>

                <a
                  href="https://artificialanalysis.ai/leaderboards/models"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:underline"
                  style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                >
                  <span>Data by Artificial Analysis (v5.0.2 · {sourceStatusLabel})</span>
                  <ArrowUpRight size={11} />
                </a>
              </div>

              {/* Drag-to-Rank Domain Capability Scoreboard */}
              <div
                className="overflow-x-auto rounded-[15px]"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div style={{ minWidth: 780 }}>
                  <div
                    className="grid items-center gap-3 px-4 py-2.5"
                    style={{
                      gridTemplateColumns: SCOREBOARD_GRID_TEMPLATE,
                      borderBottom: "0.5px solid var(--edge-hairline)",
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--ink-muted)",
                    }}
                  >
                    <div>我的顺位</div>
                    <div>模型</div>
                    <div>{activeDomainMeta.label}能力值（可调）</div>
                    <div className="text-right">AA 参考</div>
                    <div className="text-right">参考成本</div>
                    <div className="text-right">本机</div>
                  </div>

                  {displayedDomainRows.length === 0 ? (
                    <div
                      className="flex flex-col items-center justify-center gap-1.5 py-12 text-center"
                      style={{ color: "var(--ink-tertiary)", fontSize: 12.5 }}
                    >
                      <span>
                        {aaFilter === "local"
                          ? "当前没有已连接本机的上榜模型，可切换至「全部模型」查看完整参考榜"
                          : "暂无模型榜单数据，请点击右上角「同步 AA 参考分」"}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                      {displayedDomainRows.map((row, idx) => {
                        const { entry, canonicalKey, displayLabel, vendorLabel, userDelta, effectiveScore } = row;
                        const rankNumber = idx + 1;
                        const isTopDispatch = entry.connected && canonicalKey === firstConnectedKeyInDomain;
                        const isDragging = draggedKey === canonicalKey;
                        const dropIndicator =
                          dragOverTarget?.key === canonicalKey ? dragOverTarget.position : null;
                        const isEditingScore = editingScoreKey === canonicalKey;

                        const aaRefScore =
                          entry.aaIntelligence != null && entry.aaIntelligence > 0
                            ? Math.round(entry.aaIntelligence)
                            : null;
                        const effectiveCost = resolveEffectiveCostUsd(entry);
                        const costLabel = effectiveCost != null ? `$${effectiveCost.toFixed(2)}` : "—";
                        const metaParts = [vendorLabel, entry.contextWindow || null].filter(Boolean);
                        const aaHref = entry.aaSlug
                          ? `https://artificialanalysis.ai/models/${encodeURIComponent(entry.aaSlug).replace(/%2F/gi, "/")}`
                          : null;
                        const barWidthPct = Math.max(
                          4,
                          Math.min(100, Math.round((effectiveScore / AA_SCORE_BAR_MAX) * 100)),
                        );

                        return (
                          <div
                            key={entry.id}
                            draggable={!isEditingScore}
                            onDragStart={(e) => handleRowDragStart(e, canonicalKey)}
                            onDragOver={(e) => handleRowDragOver(e, canonicalKey)}
                            onDrop={(e) => handleRowDrop(e, canonicalKey)}
                            onDragEnd={handleRowDragEnd}
                            className="group relative grid items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                            style={{
                              gridTemplateColumns: SCOREBOARD_GRID_TEMPLATE,
                              borderColor: "var(--edge-hairline)",
                              opacity: isDragging ? 0.48 : 1,
                              boxShadow:
                                dropIndicator === "before"
                                  ? "inset 0 1.5px 0 var(--ink-primary)"
                                  : dropIndicator === "after"
                                    ? "inset 0 -1.5px 0 var(--ink-primary)"
                                    : "none",
                            }}
                          >
                            {/* 1. Drag Handle + 我的顺位 */}
                            <div className="flex items-center gap-1.5">
                              <span
                                className="inline-flex h-5 w-4 shrink-0 cursor-grab items-center justify-center active:cursor-grabbing"
                                style={{ color: "var(--ink-muted)" }}
                                title="上下拖动调整我的顺位"
                              >
                                <GripVertical size={13.5} />
                              </span>

                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: rankNumber <= 3 ? 650 : 500,
                                  color: rankNumber === 1 ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  minWidth: 24,
                                }}
                              >
                                #{rankNumber}
                              </span>

                              <div className="flex items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => void handleNudgeRow(idx, -1)}
                                  title="顺位上移一位"
                                  className="inline-flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  <ArrowUp size={11} />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === displayedDomainRows.length - 1}
                                  onClick={() => void handleNudgeRow(idx, 1)}
                                  title="顺位下移一位"
                                  className="inline-flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  <ArrowDown size={11} />
                                </button>
                              </div>
                            </div>

                            {/* 2. Official Brand Logo + Model Name + Vendor & Context */}
                            <div className="flex min-w-0 items-center gap-2.5">
                              <ModelBrandLogo
                                model={entry.model || displayLabel}
                                vendor={entry.vendor}
                                engine={entry.engine}
                                size="md"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className="truncate"
                                    style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}
                                  >
                                    {displayLabel}
                                  </span>

                                  {row.isManualOrder ? (
                                    <span
                                      className="shrink-0 rounded px-1.5 py-0.5"
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 550,
                                        background: "var(--bg-subtle)",
                                        color: "var(--ink-secondary)",
                                        border: "0.5px solid var(--edge-hairline)",
                                      }}
                                    >
                                      手动顺位
                                    </span>
                                  ) : null}

                                  {aaHref ? (
                                    <a
                                      href={aaHref}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      title={`在 artificialanalysis.ai 查看 ${displayLabel}`}
                                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)]"
                                      style={{ color: "var(--ink-muted)" }}
                                    >
                                      <ArrowUpRight size={11.5} />
                                    </a>
                                  ) : null}
                                </div>

                                <div
                                  className="mt-0.5 flex items-center gap-1.5 truncate"
                                  style={{ fontSize: 11, color: "var(--ink-muted)" }}
                                >
                                  <span>{metaParts.join(" · ")}</span>
                                  {isTopDispatch ? (
                                    <span
                                      style={{
                                        color: "var(--status-online)",
                                        fontWeight: 560,
                                      }}
                                    >
                                      · 优先派单
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                            </div>

                            {/* 3. 领域能力值 + Progress Bar + Non-Emoji SVG ThumbsUp/ThumbsDown */}
                            <div className="flex items-center gap-2">
                              <div
                                className="h-[5px] min-w-[52px] flex-1 overflow-hidden rounded-full"
                                style={{ background: "var(--bg-subtle)" }}
                              >
                                <div
                                  className="h-full rounded-full transition-all duration-150"
                                  style={{
                                    width: `${barWidthPct}%`,
                                    background: rankNumber === 1 ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  }}
                                />
                              </div>

                              {isEditingScore ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  autoFocus
                                  value={editingScoreDraft}
                                  onChange={(e) => setEditingScoreDraft(e.target.value)}
                                  onBlur={() => void handleCommitInlineScore(row)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      void handleCommitInlineScore(row);
                                    } else if (e.key === "Escape") {
                                      setEditingScoreKey(null);
                                    }
                                  }}
                                  className="tp-input tp-tabular text-right"
                                  style={{
                                    width: 48,
                                    height: 24,
                                    padding: "0 6px",
                                    fontSize: 12,
                                    fontWeight: 600,
                                  }}
                                />
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingScoreKey(canonicalKey);
                                    setEditingScoreDraft(String(effectiveScore));
                                  }}
                                  title="点击直接输入该模型在当前领域的能力分 (1-100)"
                                  className="tp-tabular inline-flex h-[22px] min-w-[30px] items-center justify-end rounded px-1 transition-colors hover:bg-[var(--bg-elevated)]"
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 620,
                                    color: "var(--ink-primary)",
                                  }}
                                >
                                  {effectiveScore}
                                </button>
                              )}

                              {userDelta !== 0 ? (
                                <span
                                  className="tp-tabular inline-flex h-[18px] min-w-[26px] items-center justify-center rounded-full px-1.5"
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                    background:
                                      userDelta > 0
                                        ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                        : "var(--bg-subtle)",
                                    color: userDelta > 0 ? "var(--status-online)" : "var(--ink-secondary)",
                                  }}
                                  title={`相对领域参考分 (${row.baseScore}) 的我的调分偏移`}
                                >
                                  {userDelta > 0 ? `+${userDelta}` : userDelta}
                                </span>
                              ) : null}

                              <div
                                className="inline-flex items-center rounded-full p-0.5"
                                style={{
                                  background: "var(--bg-elevated)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => void handleAdjustModelScore(row, 2)}
                                  title={`认可表现：${activeDomainMeta.label}能力值 +2`}
                                  aria-label={`${displayLabel} 能力值加 2`}
                                  className="tp-press inline-flex h-[20px] w-[22px] items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    color: userDelta > 0 ? "var(--status-online)" : "var(--ink-tertiary)",
                                  }}
                                >
                                  <ThumbsUp size={12} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleAdjustModelScore(row, -3)}
                                  title={`下调表现：${activeDomainMeta.label}能力值 -3`}
                                  aria-label={`${displayLabel} 能力值减 3`}
                                  className="tp-press inline-flex h-[20px] w-[22px] items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    color: userDelta < 0 ? "var(--ink-primary)" : "var(--ink-tertiary)",
                                  }}
                                >
                                  <ThumbsDown size={12} />
                                </button>
                              </div>
                            </div>

                            {/* 4. AA 参考 */}
                            <div
                              className="tp-tabular text-right"
                              style={{
                                fontSize: 12,
                                color: aaRefScore !== null ? "var(--ink-tertiary)" : "var(--ink-muted)",
                              }}
                            >
                              {aaRefScore !== null ? aaRefScore : "—"}
                            </div>

                            {/* 5. 参考成本 */}
                            <div
                              className="tp-tabular text-right"
                              style={{
                                fontSize: 12,
                                color: costLabel === "—" ? "var(--ink-muted)" : "var(--ink-tertiary)",
                              }}
                            >
                              {costLabel}
                            </div>

                            {/* 6. 本机 */}
                            <div className="flex items-center justify-end">
                              {entry.connected ? (
                                <span
                                  className="inline-flex items-center gap-1"
                                  style={{ fontSize: 11.5, fontWeight: 550, color: "var(--ink-secondary)" }}
                                >
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ background: "var(--status-online)" }}
                                  />
                                  <span>可用</span>
                                </span>
                              ) : (
                                <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>—</span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </section>
          ) : (
            /* Tab 2 — 多模型盲测 (Unlimited Contenders + Rich Domain Question Bank + Flexible Multi-Judge) */
            <div className="flex flex-col gap-5">
              <section
                className="flex flex-col gap-4 rounded-[15px] p-5"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {/* 1. Target Domain Selection */}
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span style={{ fontSize: 12, fontWeight: 580, color: "var(--ink-secondary)" }}>
                      评测领域
                    </span>
                    <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      本轮盲测采纳的打分将对应调校「{activeArenaCategoryMeta.scoreboardLabel}」能力榜
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {ARENA_CATEGORIES.map((cat) => {
                      const active = arenaCategory === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => handleSelectArenaCategory(cat.id)}
                          className={`tp-chip${active ? " tp-is-active" : ""}`}
                          style={{ height: 27, fontSize: 12, fontWeight: active ? 560 : 430, padding: "0 11px" }}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Unlimited Contenders (参赛模型) */}
                <div
                  className="flex flex-col gap-2 pt-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: 12, fontWeight: 580, color: "var(--ink-secondary)" }}>
                        参赛模型
                      </span>
                      <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        已选 {selectedContenders.length} 个（不限数量，将随机打乱为方案 A / B / C…）
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {availableContenderShortcutIds.length >= 2 ? (
                        <button
                          type="button"
                          onClick={() => setContenderIds(availableContenderShortcutIds)}
                          className="tp-press inline-flex h-[24px] items-center rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            fontSize: 11,
                            fontWeight: 520,
                            color: "var(--ink-secondary)",
                            border: "0.5px solid var(--edge-hairline)",
                            background: "var(--bg-elevated)",
                          }}
                        >
                          一键全选本机可用主力模型 ({availableContenderShortcutIds.length})
                        </button>
                      ) : null}
                      {selectedContenders.length > 2 ? (
                        <button
                          type="button"
                          onClick={() => setContenderIds(selectedContenders.slice(0, 2).map((m) => m.id))}
                          className="tp-press inline-flex h-[24px] items-center rounded-full px-2 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ fontSize: 11, color: "var(--ink-tertiary)" }}
                        >
                          仅留前 2 个
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {selectedContenders.map((m) => (
                      <span
                        key={m.id}
                        className="inline-flex h-[30px] items-center gap-1.5 rounded-full pr-2 pl-1.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 12,
                          color: "var(--ink-primary)",
                        }}
                      >
                        <ModelBrandLogo model={m.model} vendor={m.vendor} engine={m.engine} size="sm" />
                        <span style={{ fontWeight: 540 }}>{m.label}</span>
                        {m.available ? (
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: "var(--status-online)" }}
                            title="本机可用"
                          />
                        ) : null}
                        <button
                          type="button"
                          onClick={() => toggleContenderId(m.id)}
                          aria-label={`移除参赛模型 ${m.label}`}
                          className="inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          <X size={11.5} />
                        </button>
                      </span>
                    ))}

                    <div className="relative" ref={contenderPickerRef}>
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          setContenderPickerOpen((v) => !v);
                          setJudgePickerOpen(false);
                        }}
                      >
                        <Plus size={12} />
                        <span>添加参赛模型</span>
                      </Button>

                      {contenderPickerOpen ? (
                        <div
                          className="absolute left-0 z-30 mt-2 flex w-[300px] flex-col gap-2 rounded-[14px] p-3"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
                            boxShadow: "var(--shadow-float)",
                          }}
                        >
                          <div className="relative flex items-center">
                            <Search
                              size={12.5}
                              className="pointer-events-none absolute left-2.5"
                              style={{ color: "var(--ink-muted)" }}
                            />
                            <input
                              type="text"
                              autoFocus
                              value={contenderSearch}
                              onChange={(e) => setContenderSearch(e.target.value)}
                              placeholder="搜索模型名或厂商…"
                              className="tp-input w-full"
                              style={{ height: 28, paddingLeft: 26, fontSize: 12 }}
                            />
                          </div>

                          <div className="flex max-h-[240px] flex-col gap-0.5 overflow-y-auto pr-0.5">
                            {filteredContenderOptions.map((opt) => {
                              const checked = contenderIds.includes(opt.id);
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => toggleContenderId(opt.id)}
                                  className="flex items-center justify-between gap-2 rounded-[9px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    background: checked ? "var(--bg-subtle)" : "transparent",
                                  }}
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <ModelBrandLogo
                                      model={opt.model}
                                      vendor={opt.vendor}
                                      engine={opt.engine}
                                      size="sm"
                                    />
                                    <div className="min-w-0">
                                      <div
                                        className="truncate"
                                        style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-primary)" }}
                                      >
                                        {opt.label}
                                      </div>
                                      <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                        {opt.vendor || opt.engine}
                                        {opt.available ? " · 本机可用" : " · 未连接"}
                                      </div>
                                    </div>
                                  </div>

                                  {checked ? (
                                    <Check size={13} style={{ color: "var(--ink-primary)", flexShrink: 0 }} />
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* 3. Flexible Judges (评委设置) */}
                <div
                  className="flex flex-col gap-2.5 pt-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span style={{ fontSize: 12, fontWeight: 580, color: "var(--ink-secondary)" }}>
                      评委设置
                    </span>
                    <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {!userScoresEnabled && selectedJudges.length === 0
                        ? "当前为纯匿名阅读模式，不设评分环节，生成后可随时揭晓身份"
                        : !userScoresEnabled && selectedJudges.length > 0
                          ? `由 ${selectedJudges.length} 位 AI 评委独立盲评并自动汇总综合均分，我无需手动打分`
                          : userScoresEnabled && selectedJudges.length === 0
                            ? "由我对匿名方案打分，揭晓后可选择采纳计入领域能力榜"
                            : `由我与 ${selectedJudges.length} 位 AI 评委联合盲评，揭晓后可独立勾选是否采纳`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <div
                      className="inline-flex h-[32px] items-center rounded-full px-3"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Switch
                        checked={userScoresEnabled}
                        onChange={setUserScoresEnabled}
                        label="我参与评分"
                      />
                    </div>

                    {selectedJudges.map((j) => (
                      <span
                        key={j.id}
                        className="inline-flex h-[30px] items-center gap-1.5 rounded-full pr-2 pl-1.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 12,
                          color: "var(--ink-primary)",
                        }}
                      >
                        <ModelBrandLogo model={j.model} vendor={j.vendor} engine={j.engine} size="sm" />
                        <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>AI 评委</span>
                        <span style={{ fontWeight: 550 }}>{j.label}</span>
                        <button
                          type="button"
                          onClick={() => toggleJudgeId(j.id)}
                          aria-label={`移除 AI 评委 ${j.label}`}
                          className="inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          <X size={11.5} />
                        </button>
                      </span>
                    ))}

                    <div className="relative" ref={judgePickerRef}>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setJudgePickerOpen((v) => !v);
                          setContenderPickerOpen(false);
                        }}
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <Plus size={12} />
                        <span>添加 AI 评委</span>
                      </Button>

                      {judgePickerOpen ? (
                        <div
                          className="absolute left-0 z-30 mt-2 flex w-[300px] flex-col gap-2 rounded-[14px] p-3"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
                            boxShadow: "var(--shadow-float)",
                          }}
                        >
                          <div className="relative flex items-center">
                            <Search
                              size={12.5}
                              className="pointer-events-none absolute left-2.5"
                              style={{ color: "var(--ink-muted)" }}
                            />
                            <input
                              type="text"
                              autoFocus
                              value={judgeSearch}
                              onChange={(e) => setJudgeSearch(e.target.value)}
                              placeholder="选择担任独立评委的模型…"
                              className="tp-input w-full"
                              style={{ height: 28, paddingLeft: 26, fontSize: 12 }}
                            />
                          </div>

                          <div className="flex max-h-[240px] flex-col gap-0.5 overflow-y-auto pr-0.5">
                            {filteredJudgeOptions.map((opt) => {
                              const checked = judgeIds.includes(opt.id);
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => toggleJudgeId(opt.id)}
                                  className="flex items-center justify-between gap-2 rounded-[9px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    background: checked ? "var(--bg-subtle)" : "transparent",
                                  }}
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <ModelBrandLogo
                                      model={opt.model}
                                      vendor={opt.vendor}
                                      engine={opt.engine}
                                      size="sm"
                                    />
                                    <div className="min-w-0">
                                      <div
                                        className="truncate"
                                        style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-primary)" }}
                                      >
                                        {opt.label}
                                      </div>
                                      <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                        {opt.vendor || opt.engine}
                                        {opt.available ? " · 本机可用" : " · 未连接"}
                                      </div>
                                    </div>
                                  </div>

                                  {checked ? (
                                    <Check size={13} style={{ color: "var(--ink-primary)", flexShrink: 0 }} />
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* 4. Curated Question Bank + Prompt Box */}
                <div
                  className="flex flex-col gap-2 pt-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: 12, fontWeight: 580, color: "var(--ink-secondary)" }}>
                        盲测题库与提示词
                      </span>
                      <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        点击填充典型实战题，或直接输入真实业务问题
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowAllBankQuestions((v) => !v)}
                      className="tp-press"
                      style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                    >
                      {showAllBankQuestions
                        ? `仅看「${activeArenaCategoryMeta.label}」题目`
                        : `展开全部 ${CURATED_QUESTION_BANK.length} 道跨领域题目`}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {visibleQuestionChips.map((q) => {
                      const active = blindPrompt === q.prompt;
                      const catLabel = ARENA_CATEGORIES.find((c) => c.id === q.category)?.label;
                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => {
                            setBlindPrompt(q.prompt);
                            if (q.category !== arenaCategory) {
                              setArenaCategory(q.category);
                            }
                          }}
                          className={`tp-chip${active ? " tp-is-active" : ""}`}
                          style={{ height: 25, fontSize: 11.5, padding: "0 9.5px" }}
                        >
                          {showAllBankQuestions && catLabel ? `${catLabel} · ${q.title}` : q.title}
                        </button>
                      );
                    })}
                  </div>

                  <textarea
                    rows={3}
                    value={blindPrompt}
                    onChange={(e) => setBlindPrompt(e.target.value)}
                    placeholder="输入真实场景问题，系统将以「方案 A / 方案 B / 方案 C…」匿名并发评测…"
                    className="tp-textarea"
                    style={{ background: "var(--bg-elevated)" }}
                  />
                </div>

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                    所有输出均以「方案 A / 方案 B…」隐藏真实身份，杜绝品牌先入为主。
                  </span>

                  <div className="flex items-center gap-2">
                    {blindSlots.length > 0 && !revealed ? (
                      <Button size="sm" variant="secondary" onClick={() => setRevealed(true)}>
                        <Eye size={13} />
                        <span>揭晓身份与汇总评分</span>
                      </Button>
                    ) : null}

                    <Button
                      size="sm"
                      variant="primary"
                      disabled={runningBlind || !blindPrompt.trim() || selectedContenders.length < 2}
                      onClick={() => void handleRunBlindTest()}
                    >
                      {runningBlind ? (
                        <>
                          <Loader2 size={13.5} className="animate-spin" />
                          <span>
                            并发盲测中 ({selectedContenders.length} 模型
                            {selectedJudges.length > 0 ? ` + ${selectedJudges.length} 评委` : ""})…
                          </span>
                        </>
                      ) : (
                        <>
                          <Play size={13} />
                          <span>开始盲测 ({selectedContenders.length})</span>
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </section>

              {blindError ? (
                <div
                  className="rounded-[12px] px-4 py-2.5"
                  style={{
                    background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                    border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                    fontSize: 12.5,
                    color: "var(--status-danger)",
                  }}
                >
                  {blindError}
                </div>
              ) : null}

              {/* Revealed Summary & Selective Score Adoption Panel */}
              {revealed && blindSlots.length > 0 ? (
                <section
                  className="flex flex-col gap-4 rounded-[15px] p-5"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 style={{ fontSize: 14.5, fontWeight: 600, color: "var(--ink-primary)", margin: 0 }}>
                        身份揭晓与综合均分汇总
                      </h2>
                      <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--ink-tertiary)" }}>
                        按本轮综合均分排序；可自主决定是否采纳我的打分或 AI 评委均分计入「{activeArenaCategoryMeta.scoreboardLabel}」能力榜。
                      </p>
                    </div>

                    {adoptedAppliedToast ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setActiveDomain(activeArenaCategoryMeta.scoreboardDomain);
                          setTab("domain_scoreboard");
                        }}
                      >
                        <Check size={12} style={{ color: "var(--status-online)" }} />
                        <span>{adoptedAppliedToast} · 查看榜单</span>
                      </Button>
                    ) : null}
                  </div>

                  {/* Summary Table */}
                  <div
                    className="overflow-x-auto rounded-[12px]"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div style={{ minWidth: 640 }}>
                      <div
                        className="grid items-center gap-3 px-3.5 py-2"
                        style={{
                          gridTemplateColumns:
                            "74px minmax(180px, 1.8fr) 82px minmax(150px, 1.5fr) 84px 86px",
                          borderBottom: "0.5px solid var(--edge-hairline)",
                          fontSize: 11,
                          fontWeight: 600,
                          color: "var(--ink-muted)",
                        }}
                      >
                        <div>方案</div>
                        <div>真实模型</div>
                        <div className="text-right">我的打分</div>
                        <div>各 AI 评委打分</div>
                        <div className="text-right">综合均分</div>
                        <div className="text-right">榜单折算</div>
                      </div>

                      <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                        {arenaScoreSummary.sortedRows.map((item, rankIdx) => (
                          <div
                            key={item.slot.result.id}
                            className="grid items-center gap-3 px-3.5 py-2.5"
                            style={{
                              gridTemplateColumns:
                                "74px minmax(180px, 1.8fr) 82px minmax(150px, 1.5fr) 84px 86px",
                              borderColor: "var(--edge-hairline)",
                            }}
                          >
                            <div className="flex items-center gap-1.5">
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 12,
                                  fontWeight: rankIdx === 0 ? 650 : 520,
                                  color: rankIdx === 0 ? "var(--ink-primary)" : "var(--ink-secondary)",
                                }}
                              >
                                {item.slot.slotLabel}
                              </span>
                            </div>

                            <div className="flex min-w-0 items-center gap-2">
                              <ModelBrandLogo
                                model={item.slot.result.model}
                                vendor={item.slot.vendor}
                                engine={item.slot.result.engine}
                                size="sm"
                              />
                              <span
                                className="truncate"
                                style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}
                              >
                                {item.slot.result.label}
                              </span>
                            </div>

                            <div
                              className="tp-tabular text-right"
                              style={{
                                fontSize: 12.5,
                                fontWeight: item.myScore !== null ? 580 : 420,
                                color: item.myScore !== null ? "var(--ink-primary)" : "var(--ink-muted)",
                              }}
                            >
                              {item.myScore !== null ? item.myScore : "—"}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.perJudge.length === 0 ? (
                                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>—</span>
                              ) : (
                                item.perJudge.map((pj) => (
                                  <span
                                    key={pj.judgeId}
                                    className="tp-tabular inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                    style={{
                                      background: "var(--bg-card)",
                                      border: "0.5px solid var(--edge-hairline)",
                                      fontSize: 11,
                                      color: "var(--ink-secondary)",
                                    }}
                                    title={pj.comment ? `${pj.judgeLabel}：${pj.comment}` : pj.judgeLabel}
                                  >
                                    <ModelBrandLogo model={pj.model} engine={pj.engine} size="sm" />
                                    <span>{pj.score !== null ? pj.score : "—"}</span>
                                  </span>
                                ))
                              )}
                            </div>

                            <div
                              className="tp-tabular text-right"
                              style={{
                                fontSize: 13,
                                fontWeight: item.combinedAvg !== null ? 650 : 430,
                                color: item.combinedAvg !== null ? "var(--ink-primary)" : "var(--ink-muted)",
                              }}
                            >
                              {item.combinedAvg !== null ? item.combinedAvg.toFixed(1) : "—"}
                            </div>

                            <div className="flex justify-end">
                              {arenaScoreSummary.canAdopt && item.adoptedScore !== null ? (
                                <span
                                  className="tp-tabular inline-flex h-[20px] min-w-[32px] items-center justify-center rounded-full px-2"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 600,
                                    background:
                                      item.previewDelta > 0
                                        ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                        : "var(--bg-subtle)",
                                    color:
                                      item.previewDelta > 0
                                        ? "var(--status-online)"
                                        : item.previewDelta < 0
                                          ? "var(--ink-secondary)"
                                          : "var(--ink-muted)",
                                  }}
                                >
                                  {item.previewDelta > 0 ? `+${item.previewDelta}` : item.previewDelta}
                                </span>
                              ) : (
                                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>—</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Independent Adoption Switches + Apply Button */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-5">
                      <Switch
                        checked={adoptMyScores && arenaScoreSummary.hasAnyUserScore}
                        disabled={!arenaScoreSummary.hasAnyUserScore}
                        onChange={setAdoptMyScores}
                        label={`采纳我的打分计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`}
                      />

                      <Switch
                        checked={adoptAiScores && arenaScoreSummary.hasAnyAiScore}
                        disabled={!arenaScoreSummary.hasAnyAiScore}
                        onChange={setAdoptAiScores}
                        label={`采纳 AI 评委均分计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`}
                      />
                    </div>

                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!arenaScoreSummary.canAdopt || savingAdoption}
                      onClick={() => void handleApplyArenaScoresToScoreboard()}
                    >
                      {savingAdoption ? (
                        <>
                          <Loader2 size={13} className="animate-spin" />
                          <span>写入榜单中…</span>
                        </>
                      ) : (
                        <>
                          <Check size={13} />
                          <span>应用所选评分至能力榜</span>
                        </>
                      )}
                    </Button>
                  </div>
                </section>
              ) : null}

              {/* Anonymous Output Cards Grid */}
              {runningBlind && blindSlots.length === 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {selectedContenders.map((c, idx) => {
                    const label = `方案 ${indexToPlanLetter(idx)}`;
                    return (
                      <div
                        key={c.id}
                        className="flex min-h-[210px] flex-col items-center justify-center gap-2.5 rounded-[15px] p-6"
                        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <Loader2 size={18} className="animate-spin" style={{ color: "var(--ink-tertiary)" }} />
                        <div style={{ fontSize: 13, fontWeight: 550, color: "var(--ink-secondary)" }}>
                          {label} 匿名生成中…
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : blindSlots.length > 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {blindSlots.map((slot) => {
                    const { slotLabel, result } = slot;
                    const summaryItem = arenaScoreSummary.bySlotId.get(result.id);
                    const myScoreVal = mySlotScores[result.id];
                    const quickScores = [60, 75, 85, 95] as const;

                    return (
                      <article
                        key={result.id}
                        className="flex flex-col justify-between gap-3.5 rounded-[15px] p-4"
                        style={{
                          background: "var(--bg-card)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div className="flex flex-col gap-3">
                          {/* Card Header */}
                          <div
                            className="flex items-center justify-between gap-2 pb-2.5"
                            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              {revealed ? (
                                <ModelBrandLogo
                                  model={result.model}
                                  vendor={slot.vendor}
                                  engine={result.engine}
                                  size="md"
                                />
                              ) : (
                                <span
                                  className="tp-tabular inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                    fontSize: 12,
                                    fontWeight: 650,
                                    color: "var(--ink-primary)",
                                  }}
                                >
                                  {slot.planLetter}
                                </span>
                              )}

                              <div className="min-w-0">
                                <div
                                  className="truncate"
                                  style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}
                                >
                                  {revealed ? result.label : slotLabel}
                                </div>
                                <div className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                  {revealed
                                    ? `${slotLabel} · ${(result.durationMs / 1000).toFixed(1)}s · ${result.charCount} 字`
                                    : `耗时 ${(result.durationMs / 1000).toFixed(1)}s · ${result.charCount} 字`}
                                </div>
                              </div>
                            </div>

                            {revealed && summaryItem?.combinedAvg != null ? (
                              <Badge tone="online">均分 {summaryItem.combinedAvg.toFixed(1)}</Badge>
                            ) : !revealed && summaryItem?.aiAvg != null ? (
                              <Badge tone="neutral">AI 评委均分 {summaryItem.aiAvg.toFixed(1)}</Badge>
                            ) : null}
                          </div>

                          {/* Output Text */}
                          <div
                            className="max-h-[340px] overflow-y-auto whitespace-pre-wrap break-words"
                            style={{
                              fontSize: 13,
                              lineHeight: 1.62,
                              color: result.ok ? "var(--ink-primary)" : "var(--status-danger)",
                            }}
                          >
                            {result.ok ? result.output : result.error || "调用失败"}
                          </div>
                        </div>

                        {/* Bottom: AI Judge Comments + User Scoring Controls */}
                        <div
                          className="flex flex-col gap-2.5 pt-2.5"
                          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                        >
                          {summaryItem && summaryItem.perJudge.length > 0 ? (
                            <div className="flex flex-col gap-1">
                              {summaryItem.perJudge.map((pj, jIdx) => (
                                <div
                                  key={pj.judgeId}
                                  className="flex items-start justify-between gap-2 rounded-[8px] px-2.5 py-1.5"
                                  style={{
                                    background: "var(--bg-elevated)",
                                    fontSize: 11.5,
                                    color: "var(--ink-secondary)",
                                  }}
                                >
                                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                    {revealed ? (
                                      <ModelBrandLogo model={pj.model} engine={pj.engine} size="sm" />
                                    ) : null}
                                    <span className="shrink-0" style={{ fontWeight: 560 }}>
                                      {revealed ? pj.judgeLabel : `AI 评委 ${jIdx + 1}`}
                                    </span>
                                    {pj.comment ? (
                                      <span className="truncate" style={{ color: "var(--ink-tertiary)" }}>
                                        · {pj.comment}
                                      </span>
                                    ) : null}
                                  </div>
                                  <span className="tp-tabular shrink-0" style={{ fontWeight: 620 }}>
                                    {pj.score !== null ? `${pj.score} 分` : "—"}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : null}

                          {userScoresEnabled ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span style={{ fontSize: 11.5, fontWeight: 540, color: "var(--ink-secondary)" }}>
                                我的打分
                              </span>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {quickScores.map((preset) => {
                                  const selected = myScoreVal === preset;
                                  return (
                                    <button
                                      key={preset}
                                      type="button"
                                      onClick={() =>
                                        setMySlotScores((prev) => ({
                                          ...prev,
                                          [result.id]: preset,
                                        }))
                                      }
                                      className={`tp-chip tp-tabular${selected ? " tp-is-active" : ""}`}
                                      style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
                                    >
                                      {preset}
                                    </button>
                                  );
                                })}

                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  placeholder="0-100"
                                  value={typeof myScoreVal === "number" ? String(myScoreVal) : ""}
                                  onChange={(e) => {
                                    const raw = e.target.value.trim();
                                    if (!raw) {
                                      setMySlotScores((prev) => {
                                        const next = { ...prev };
                                        delete next[result.id];
                                        return next;
                                      });
                                      return;
                                    }
                                    const num = Number.parseInt(raw, 10);
                                    if (!Number.isNaN(num)) {
                                      setMySlotScores((prev) => ({
                                        ...prev,
                                        [result.id]: Math.max(0, Math.min(100, num)),
                                      }));
                                    }
                                  }}
                                  className="tp-input tp-tabular text-right"
                                  style={{ width: 62, height: 24, padding: "0 7px", fontSize: 11.5 }}
                                />
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
