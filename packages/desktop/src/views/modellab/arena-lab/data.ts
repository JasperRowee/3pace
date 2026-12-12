import type { BotAvatarSource } from "@3pace/ui";
import {
  getNativeEffortOptions,
  mapWorkflowEffortToNative,
  type ArenaContestantSpec,
  type ArenaJudgeSpec,
  type ArenaMediaKind,
  type ArenaV2Session,
  type NativeEffortOption,
} from "@3pace/shared";
import type {
  ArenaHubData,
  ArenaInitialSnapshot,
  ArenaSession,
  ArenaWorkflowConfig,
  EffortLevel,
  ExecutionStyle,
  LiveBot,
  ModelBenchmarkEntry,
  ModelDomainPrefs,
  PromptBankItem,
  ScoreboardDomainId,
  SkillSummary,
  SolveChallengeItem,
  SolveVerifyResult,
  TierRoutingConfig,
  VerificationMode,
  WorkflowEffortLevel,
  WorkMode,
} from "./types";

const SHAPES = ["blob", "pebble", "hex", "egg", "house", "wedge", "dome", "shield", "teardrop", "capsule", "star", "cloud"];
const COLORS = ["cyan", "magenta", "gold", "green", "coral", "lavender", "teal", "orange", "violet", "sky", "rose", "amber"];

/** Real open-source high-signal prompts curated from WebDev Arena, DesignArena, Arena-Hard-Auto & WildBench */
export const OSS_COMPREHENSIVE_PROMPTS: ReadonlyArray<PromptBankItem> = [
  {
    id: "oss_webdev_pomodoro",
    title: "WebDev Arena · 极简物理质感番茄钟（单文件可运行）",
    category: "前端审美",
    source: "WebDev Arena",
    difficulty: "intermediate",
    prompt: "用单个完整的 HTML 文件（内联 CSS 和原生 JS，无外部依赖）实现一个 Apple 极简物理质感的桌面番茄钟：支持 25/5 分钟切换、环形流畅进度条、开始/暂停/重置、任务标签输入以及温柔的 WebAudio 结束提示音。要求排版克制高级，打开即可直接点击交互。",
    isBuiltin: true,
  },
  {
    id: "oss_design_pricing",
    title: "DesignArena · 瑞士极简 SaaS 定价页（含年/月切换动效）",
    category: "前端审美",
    source: "DesignArena",
    difficulty: "intermediate",
    prompt: "用单个完整的 HTML 文件（内联 CSS 与 JS）设计一个瑞士极简风格的 AI 工具 SaaS 定价页：包含 Free / Pro / Team 三档卡片、月付/年付滑动切换（数字平滑跳变）、推荐档视觉克制高亮、以及常见问题折叠手风琴。要求在纯白背景上体现顶级留白与字重层次。",
    isBuiltin: true,
  },
  {
    id: "oss_webdev_canvas_particle",
    title: "WebDev Arena · 交互式磁力点阵画布（Canvas 可运行）",
    category: "前端审美",
    source: "WebDev Arena",
    difficulty: "advanced",
    prompt: "用单个完整 HTML 文件实现一个极简白色背景的 Canvas 交互式磁力点阵画布：鼠标移动时周围点阵产生柔和排斥波纹，点击产生涟漪脉冲，右上角提供极简悬浮控制条切换点阵密度、波纹强度与配色主题。要求 60fps 流畅无卡顿。",
    isBuiltin: true,
  },
  {
    id: "oss_arch_idempotent_pay",
    title: "Arena-Hard · 跨境多币种清结算与幂等架构设计",
    category: "后端架构",
    source: "Arena-Hard-Auto",
    difficulty: "advanced",
    prompt: "设计一套支持日均 200 万笔的跨境多币种清结算系统架构：需解决上游通道超时重试导致的重复扣款、汇率锁定窗口失效、分布式对账平账（T+0 与 T+1）、以及账务表热点行锁问题。请给出核心状态机、关键表结构、幂等策略与极端故障降级方案。",
    isBuiltin: true,
  },
  {
    id: "oss_arch_realtime_sync",
    title: "Arena-Hard · 弱网移动端离线优先同步引擎设计",
    category: "后端架构",
    source: "Arena-Hard-Auto",
    difficulty: "advanced",
    prompt: "为一个支持桌面端 + iOS 端的本地优先协作应用设计双向增量同步协议：在高铁断网编辑、多端并发修改同一文档、以及客户端时钟漂移场景下，如何保证最终一致、零静默覆盖、且断网重连后 1 秒内完成增量追平？请给出数据结构、冲突合并策略与边界测试用例。",
    isBuiltin: true,
  },
  {
    id: "oss_copy_launch",
    title: "WildBench · 开发者产品官网首屏文案（去 AI 味）",
    category: "文案写作",
    source: "WildBench",
    difficulty: "intermediate",
    prompt: "为一款「本地优先、支持多模型协同与盲测评测的 AI 工作台」撰写官网首屏（Hero）与三大核心卖点文案。要求：完全去除「赋能、重塑、一站式、革命性」等 AI 套话，像 Linear 或 Raycast 一样锋利、克制、具体，每段不超过 2 句话。",
    isBuiltin: true,
  },
  {
    id: "oss_copy_postmortem",
    title: "WildBench · 线上 45 分钟中断事故对外致歉信",
    category: "文案写作",
    source: "WildBench",
    difficulty: "intermediate",
    prompt: "我们的支付 API 因数据库连接池耗尽导致 45 分钟部分请求超时，无资金损失。请以 CTO 口吻写一封发给企业客户的公开事故复盘与致歉信：坦诚说明时间线、根因、实际影响范围与 3 条可验证的长期整改措施，避免官腔与甩锅。",
    isBuiltin: true,
  },
  {
    id: "oss_reasoning_constraints",
    title: "Arena-Hard · 多约束复杂推理：找出唯一无冲突排期",
    category: "复杂推理",
    source: "Arena-Hard-Auto",
    difficulty: "advanced",
    prompt: "有 5 个关键发布任务（A 数据库迁移、B 鉴权升级、C iOS 提审、D 计费重构、E 灰度切流）需要安排在周一至周五（每天恰好 1 个），满足：1) A 必须在 D 之前，且不能在周三；2) B 和 E 必须相邻两天执行；3) C 不能在周一或周五，且必须在 B 之后；4) D 不能紧跟在 A 的次日。请一步步推导，给出所有可行解或证明唯一解。",
    isBuiltin: true,
  },
];

export const SOLVE_CHALLENGE_BANK: ReadonlyArray<SolveChallengeItem> = [
  {
    id: "solve_legacy_order_fsm",
    title: "860 行遗留订单状态机：幽灵退款与重复扣款",
    category: "屎山重构",
    difficulty: "advanced",
    codebaseMeta: "6 文件 · 860 行无类型 JS · 嵌套回调",
    passCriteria: "18/18 隐藏单测通过 · 改动 < 120 行",
    verifyCommand: "pnpm test:order-fsm",
    prompt: "修复 legacy-order-engine 中的幽灵退款 Bug：当部分退款与超时关单同时触发时，状态机可能从 REFUNDING 跳回 PAID 并二次扣款。要求不破坏现有 12 个外部回调签名，且通过全部 18 个隐藏边界测试。",
  },
  {
    id: "solve_billing_reconcile",
    title: "跨境汇款对账脚本：月末 0.01 美分精度漂移",
    category: "隐蔽排错",
    difficulty: "intermediate",
    codebaseMeta: "4 文件 · 540 行 Python · 多币种浮点混用",
    passCriteria: "14/14 账单对账断言全绿 · 零误差",
    verifyCommand: "pytest tests/test_reconcile.py",
    prompt: "排查月末多币种汇款与手续费分账脚本中出现的 0.01~0.03 USD 累计误差，定位浮点舍入与汇率缓存污染的根因并修复，确保 10 万条历史流水逐笔平账。",
  },
  {
    id: "solve_ws_reconnect_storm",
    title: "WebSocket 断线重连风暴与消息乱序丢失",
    category: "并发竞态",
    difficulty: "advanced",
    codebaseMeta: "5 文件 · 720 行 TS · 手写事件总线",
    passCriteria: "12/12 混沌弱网测试通过 · 无内存泄漏",
    verifyCommand: "pnpm vitest run ws-chaos",
    prompt: "客户端在 Wi-Fi 与 5G 切换时会并发创建多个重复 Socket 连接，导致同一条消息被消费两次、ACK 序号错乱且旧监听器无法释放。请根治竞态并通过全部混沌弱网用例。",
  },
  {
    id: "solve_circular_auth_di",
    title: "循环依赖 Auth 中间件：Token 刷新死锁",
    category: "屎山重构",
    difficulty: "intermediate",
    codebaseMeta: "8 文件 · 1,140 行 TS · 相互 import 单例",
    passCriteria: "编译 0 报错 · 10/10 并发刷新测试通过",
    verifyCommand: "pnpm test:auth-refresh",
    prompt: "拆解 apiClient ↔ authStore ↔ sessionGuard 三方循环依赖，修复 Access Token 过期瞬间 5 个并发请求同时触发 refresh 导致互相踢掉登录态的死锁问题。",
  },
  {
    id: "solve_sqlite_wal_lock",
    title: "SQLite 高频写入 SQLITE_BUSY 偶发崩溃",
    category: "并发竞态",
    difficulty: "intermediate",
    codebaseMeta: "3 文件 · 410 行 Node/SQLite",
    passCriteria: "1,000 并发压测 0 失败 · P99 < 40ms",
    verifyCommand: "node scripts/stress-sqlite.mjs",
    prompt: "后台定时统计任务与实时写入共用同一个未配置 WAL 和事务重试的 SQLite 连接，高峰期频发 SQLITE_BUSY。请在保持单文件零外部依赖前提下彻底解决锁冲突。",
  },
  {
    id: "solve_react_stale_closure",
    title: "复杂表单拖拽排序：旧闭包覆盖用户输入",
    category: "隐蔽排错",
    difficulty: "beginner",
    codebaseMeta: "2 文件 · 380 行 React · 混乱 useEffect",
    passCriteria: "9/9 交互集成测试全绿",
    verifyCommand: "pnpm vitest run form-dnd",
    prompt: "快速拖拽卡片同时编辑输入框内容时，防抖自动保存会把 2 秒前的旧状态写回并清空用户刚打的字。请定位陈旧闭包与竞态来源并修复。",
  },
  {
    id: "solve_constraint_scheduler",
    title: "多约束排班与配额路由求解器（防背题）",
    category: "推理验证",
    difficulty: "advanced",
    codebaseMeta: "纯算法验证 · 20 组随机压力矩阵",
    passCriteria: "20/20 约束满足校验器 PASS",
    verifyCommand: "python3 verify_scheduler.py",
    prompt: "给定 8 个模型账号的 5h/7d 剩余配额、价格权重、并发上限与 6 条硬性降级约束，编写确定性路由求解函数，在满足所有硬约束的前提下最小化总成本，通过全部 20 组随机矩阵校验。",
  },
  {
    id: "solve_log_root_cause",
    title: "线上事故日志链推理：找出唯一真凶提交",
    category: "推理验证",
    difficulty: "intermediate",
    codebaseMeta: "3 份生产日志 + 6 个 Git Commit",
    passCriteria: "准确输出根因 Commit + 最小回滚补丁",
    verifyCommand: "node verify_rca.mjs",
    prompt: "根据提供的网关超时日志、数据库连接池监控与 6 个近期提交记录，推理出导致雪崩的唯一根因提交（排除 2 个干扰项），并生成不回滚新功能的最小修复补丁通过回放测试。",
  },
];

export const MASKED_CONTESTANTS = [
  { shape: "squircle:diagonal:shades", color: "blue", codename: "选手 A", badge: "#A", accent: "#0EA5E9" },
  { shape: "hex:stripes:shades", color: "orange", codename: "选手 B", badge: "#B", accent: "#F97316" },
  { shape: "scallop:rings:shades", color: "violet", codename: "选手 C", badge: "#C", accent: "#8B5CF6" },
  { shape: "arch:prism:shades", color: "teal", codename: "选手 D", badge: "#D", accent: "#10B981" },
  { shape: "star:dots:shades", color: "rose", codename: "选手 E", badge: "#E", accent: "#F43F5E" },
  { shape: "pebble:split:shades", color: "amber", codename: "选手 F", badge: "#F", accent: "#F59E0B" },
] as const;

export const SCOREBOARD_DOMAINS: ReadonlyArray<{ id: ScoreboardDomainId; label: string; hint: string }> = [
  { id: "overall", label: "综合排名", hint: "全局通用任务与跨模块复杂推理基准" },
  { id: "frontend", label: "前端", hint: "组件交互、布局还原、样式体系与流式渲染" },
  { id: "backend", label: "后端", hint: "并发事务、接口契约、数据库与服务端架构" },
  { id: "mobile", label: "移动端", hint: "端侧交互、安全区适配、弱网同步与性能表现" },
  { id: "debug", label: "排查调试", hint: "调用链追踪、竞态复现与根因定位" },
  { id: "docs", label: "文档写作", hint: "技术规格、架构决策记录与结构化表达" },
];

export function hashStr(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function avatarSourceForModel(modelId: string, name: string, engine?: string): BotAvatarSource {
  const h = hashStr(`${engine ?? ""}:${modelId}:${name}`);
  return {
    id: `model_${modelId}`,
    name,
    avatarShape: SHAPES[h % SHAPES.length],
    avatarColor: COLORS[(h >> 4) % COLORS.length],
  };
}

export const WORKFLOW_EFFORT_OPTIONS: ReadonlyArray<{ value: WorkflowEffortLevel; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "极高" },
];

export function getModelEffortOptions(model: { engine?: string | null; model?: string | null }): NativeEffortOption[] {
  return getNativeEffortOptions(model.engine, model.model);
}

export function resolveDefaultModelEffort(
  model: { engine?: string | null; model?: string | null },
  preferred: EffortLevel = "medium",
): EffortLevel | undefined {
  const mapped = mapWorkflowEffortToNative(preferred, model.engine, model.model);
  if (mapped) return mapped as EffortLevel;
  const opts = getNativeEffortOptions(model.engine, model.model);
  if (opts.length === 0) return undefined;
  return opts[Math.floor((opts.length - 1) / 2)]!.value as EffortLevel;
}

export function formatEffortShortLabel(
  effort: EffortLevel | undefined,
  model?: { engine?: string | null; model?: string | null },
): string {
  if (!effort) return "默认";
  if (model) {
    const found = getNativeEffortOptions(model.engine, model.model).find((o) => o.value === effort);
    if (found) return found.label;
  }
  switch (effort) {
    case "off":
      return "关闭";
    case "minimal":
      return "极低";
    case "low":
      return "低";
    case "medium":
      return "中";
    case "high":
      return "高";
    case "xhigh":
      return "超高";
    case "max":
      return "极高";
    default:
      return effort;
  }
}

export const WORK_MODE_OPTIONS: ReadonlyArray<{ value: WorkMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "solo", label: "自己做" },
  { value: "parallel", label: "并行" },
  { value: "self_claim", label: "自领" },
  { value: "blind", label: "盲选" },
];

export const EXECUTION_STYLE_OPTIONS: ReadonlyArray<{ value: ExecutionStyle; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "直出" },
  { value: "tdd", label: "测试先行" },
  { value: "verify_as_you_go", label: "边改边验" },
];

export const VERIFICATION_MODE_OPTIONS: ReadonlyArray<{ value: VerificationMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "关闭" },
  { value: "basic", label: "基础校验" },
  { value: "full", label: "全量测试" },
];

export function defaultWorkflowConfig(): ArenaWorkflowConfig {
  return {
    workMode: "auto",
    specEnabled: false,
    approvalRequired: false,
    executionStyle: "auto",
    verificationMode: "basic",
    dispatchEffort: "medium",
    skillIds: [],
  };
}

export function cleanModelDisplayName(name: string): string {
  return name
    .replace(/\s*\((?:x?high|max|medium|low|adaptive|thinking|reasoning|effort)\)\s*/gi, " ")
    .replace(/\s+(?:x?high|max|medium|low)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function resolveBrandSlug(model: string, engine?: string | null, vendor?: string | null): string {
  const hay = `${vendor ?? ""} ${model} ${engine ?? ""}`.toLowerCase();
  if (hay.includes("claude") || hay.includes("anthropic")) return "claude";
  if (hay.includes("gemini") || hay.includes("google")) return "gemini";
  if (hay.includes("gpt") || hay.includes("openai") || hay.includes("codex") || hay.includes("o1") || hay.includes("o3") || hay.includes("o4")) return "chatgpt";
  if (hay.includes("grok") || hay.includes("xai")) return "grok";
  if (hay.includes("deepseek")) return "deepseek";
  if (hay.includes("kimi") || hay.includes("moonshot")) return "kimi";
  if (hay.includes("qwen") || hay.includes("alibaba") || hay.includes("tongyi")) return "qwen";
  if (hay.includes("glm") || hay.includes("zhipu") || hay.includes("quasar")) return "glm";
  if (hay.includes("minimax")) return "minimax";
  return "chatgpt";
}

export interface VendorOrbMeta {
  id: string;
  label: string;
  slug: string;
  accent: string;
}

export function resolveVendorOrbMeta(model: string, engine?: string | null, vendor?: string | null): VendorOrbMeta {
  const slug = resolveBrandSlug(model, engine, vendor);
  switch (slug) {
    case "claude":
      return { id: "claude", label: "Claude", slug: "claude", accent: "#D97757" };
    case "chatgpt":
      return { id: "openai", label: "OpenAI", slug: "chatgpt", accent: "#10A37F" };
    case "gemini":
      return { id: "gemini", label: "Gemini", slug: "gemini", accent: "#4285F4" };
    case "grok":
      return { id: "grok", label: "Grok", slug: "grok", accent: "#18181B" };
    case "deepseek":
      return { id: "deepseek", label: "DeepSeek", slug: "deepseek", accent: "#4D6BFE" };
    case "kimi":
      return { id: "kimi", label: "Kimi", slug: "kimi", accent: "#18181B" };
    case "qwen":
      return { id: "qwen", label: "Qwen", slug: "qwen", accent: "#615CED" };
    case "glm":
      return { id: "glm", label: "GLM", slug: "glm", accent: "#3B82F6" };
    case "minimax":
      return { id: "minimax", label: "MiniMax", slug: "minimax", accent: "#F43F5E" };
    default:
      return { id: "other", label: vendor || "AI", slug: "chatgpt", accent: "#71717A" };
  }
}

export function vendorBadgeMeta(vendorOrEngine?: string | null): { label: string; color: string; bg: string } {
  const key = (vendorOrEngine ?? "").toLowerCase();
  if (key.includes("claude") || key.includes("anthropic")) {
    return { label: "Anthropic", color: "#C2410C", bg: "#FFEDD5" };
  }
  if (key.includes("gemini") || key.includes("google")) {
    return { label: "Google", color: "#0369A1", bg: "#E0F2FE" };
  }
  if (key.includes("codex") || key.includes("openai") || key.includes("gpt")) {
    return { label: "OpenAI", color: "#047857", bg: "#D1FAE5" };
  }
  if (key.includes("grok") || key.includes("xai")) {
    return { label: "xAI", color: "#18181B", bg: "#E4E4E7" };
  }
  return { label: vendorOrEngine || "AI", color: "#6D28D9", bg: "#EDE9FE" };
}

export function tierBadgeMeta(priceTier?: string | null): { code: string; label: string; color: string; bg: string } {
  switch (priceTier) {
    case "flagship":
      return { code: "T1", label: "旗舰", color: "#B45309", bg: "#FEF3C7" };
    case "sub_flagship":
      return { code: "T2", label: "次旗舰", color: "#0369A1", bg: "#E0F2FE" };
    case "mainstream":
      return { code: "T3", label: "主力", color: "#047857", bg: "#D1FAE5" };
    default:
      return { code: "T4", label: "性价比", color: "#6D28D9", bg: "#EDE9FE" };
  }
}

export interface LocalArenaModelStat {
  matches: number;
  wins: number;
  avgScore: number | null;
}

/**
 * Compute per-model local Arena stats from revealed sessions,
 * strictly excluding any match with `excludeFromRanking === true`.
 */
export function computeArenaModelStats(sessions: ArenaSession[]): Map<string, LocalArenaModelStat> {
  const acc = new Map<string, { matches: number; wins: number; scoreSum: number; scoreCount: number }>();
  for (const session of sessions) {
    if (session.excludeFromRanking === true) continue;
    if (session.phase !== "revealed") continue;
    if (!Array.isArray(session.contestants) || session.contestants.length === 0) continue;

    const scoreMap = new Map<string, number[]>();
    for (const sc of session.scores ?? []) {
      if (typeof sc.score !== "number" || !Number.isFinite(sc.score)) continue;
      const list = scoreMap.get(sc.contestantId) ?? [];
      list.push(sc.score);
      scoreMap.set(sc.contestantId, list);
    }

    let topAvg = -1;
    const contestantAvgs = session.contestants.map((c) => {
      const list = scoreMap.get(c.id);
      const avg = list && list.length > 0 ? list.reduce((a, b) => a + b, 0) / list.length : null;
      if (avg !== null && avg > topAvg) topAvg = avg;
      return { contestant: c, avg };
    });

    for (const { contestant, avg } of contestantAvgs) {
      const key = contestant.model.toLowerCase();
      const cur = acc.get(key) ?? { matches: 0, wins: 0, scoreSum: 0, scoreCount: 0 };
      cur.matches += 1;
      if (avg !== null) {
        cur.scoreSum += avg;
        cur.scoreCount += 1;
        if (session.contestants.length > 1 && topAvg > 0 && Math.abs(avg - topAvg) < 0.001) {
          cur.wins += 1;
        }
      }
      acc.set(key, cur);
    }
  }

  const out = new Map<string, LocalArenaModelStat>();
  for (const [key, val] of acc.entries()) {
    out.set(key, {
      matches: val.matches,
      wins: val.wins,
      avgScore: val.scoreCount > 0 ? Number((val.scoreSum / val.scoreCount).toFixed(1)) : null,
    });
  }
  return out;
}

export function sortModelsForDomain(
  models: ModelBenchmarkEntry[],
  domain: ScoreboardDomainId,
  prefs: ModelDomainPrefs,
): ModelBenchmarkEntry[] {
  const custom = prefs.customOrder?.[domain];
  const orderMap = new Map<string, number>();
  if (Array.isArray(custom)) {
    custom.forEach((slug, idx) => orderMap.set(slug.toLowerCase(), idx));
  }
  return [...models].sort((a, b) => {
    const aOrder = orderMap.get(a.model.toLowerCase());
    const bOrder = orderMap.get(b.model.toLowerCase());
    if (aOrder !== undefined && bOrder !== undefined) return aOrder - bOrder;
    if (aOrder !== undefined) return -1;
    if (bOrder !== undefined) return 1;
    const aScore = a.aaIntelligence ?? a.aaCoding ?? 0;
    const bScore = b.aaIntelligence ?? b.aaCoding ?? 0;
    if (bScore !== aScore) return bScore - aScore;
    return (b.connected ? 1 : 0) - (a.connected ? 1 : 0);
  });
}

const FALLBACK_MODELS: ModelBenchmarkEntry[] = [
  { id: "fb_1", engine: "claude", model: "claude-fable-5-2", displayName: "Claude Fable 5.2 (Max)", aaIntelligence: 65, aaCoding: 65, pricePer1MUsd: 25, priceTier: "flagship", contextWindow: "1M", vendor: "Anthropic", connected: true },
  { id: "fb_2", engine: "codex", model: "gpt-6.3-astra", displayName: "GPT-6.3 Astra (Max)", aaIntelligence: 64, aaCoding: 64, pricePer1MUsd: 15, priceTier: "flagship", contextWindow: "1M", vendor: "OpenAI", connected: true },
  { id: "fb_3", engine: "gemini", model: "gemini-4-neon", displayName: "Gemini 4 Neon", aaIntelligence: 61, aaCoding: 60, pricePer1MUsd: 10, priceTier: "flagship", contextWindow: "2M", vendor: "Google", connected: true },
  { id: "fb_4", engine: "claude", model: "claude-opus-5-5", displayName: "Claude Opus 5.5", aaIntelligence: 59, aaCoding: 60, pricePer1MUsd: 15, priceTier: "sub_flagship", contextWindow: "1M", vendor: "Anthropic", connected: true },
];

const FALLBACK_ROUTING: TierRoutingConfig = {
  defaultThresholds: { fiveHourMinPct: 15, sevenDayMinPct: 10 },
  domains: {
    default: {
      flagship: [{ id: "fb_s1", engine: "claude", model: "claude-fable-5-2", label: "Claude Fable 5.2" }],
      sub_flagship: [{ id: "fb_s2", engine: "gemini", model: "gemini-4-neon", label: "Gemini 4 Neon" }],
      mainstream: [{ id: "fb_s3", engine: "codex", model: "gpt-6.3-astra", label: "GPT-6.3 Astra" }],
      value: [{ id: "fb_s4", engine: "gemini", model: "gemini-4-flash", label: "Gemini 4 Flash" }],
    },
  },
};

const FALLBACK_BOTS: LiveBot[] = [
  { id: "fb_assistant", name: "Nova", avatarShape: "blob", avatarColor: "magenta" },
  { id: "fb_lumi", name: "Lumi", avatarShape: "pebble", avatarColor: "cyan" },
  { id: "fb_juno", name: "Juno", avatarShape: "pebble", avatarColor: "teal" },
  { id: "fb_luna", name: "Luna", avatarShape: "hex", avatarColor: "violet" },
];

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

function apiUrl(p: string): string {
  return p.startsWith("http://") || p.startsWith("https://") ? p : `${API_ORIGIN}${p}`;
}

async function fetchJsonSafe<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(apiUrl(path), { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function saveDomainPrefs(prefs: ModelDomainPrefs): Promise<boolean> {
  try {
    const res = await fetch(apiUrl("/api/model-lab/domain-prefs"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelDomainPrefs: prefs }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function saveTierRoutingConfig(
  config: TierRoutingConfig,
): Promise<{ ok: boolean; config: TierRoutingConfig | null }> {
  try {
    const res = await fetch(apiUrl("/api/model-lab/tier-routing"), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    if (!res.ok) return { ok: false, config: null };
    const raw = (await res.json()) as { ok?: boolean; config?: TierRoutingConfig };
    return { ok: Boolean(raw.ok ?? true), config: raw.config ?? config };
  } catch {
    return { ok: false, config: null };
  }
}

export async function resetTierRoutingConfig(): Promise<{ ok: boolean; config: TierRoutingConfig | null }> {
  try {
    const res = await fetch(apiUrl("/api/model-lab/tier-routing/reset"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) return { ok: false, config: null };
    const raw = (await res.json()) as { ok?: boolean; config?: TierRoutingConfig };
    return { ok: Boolean(raw.ok ?? true), config: raw.config ?? null };
  } catch {
    return { ok: false, config: null };
  }
}

export async function savePromptToBank(payload: {
  title: string;
  category: string;
  difficulty: "beginner" | "intermediate" | "advanced";
  prompt: string;
}): Promise<PromptBankItem | null> {
  try {
    const res = await fetch(apiUrl("/api/arena/prompt-bank"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as { item?: PromptBankItem };
    return raw.item ?? null;
  } catch {
    return null;
  }
}

export async function createArenaSession(payload: {
  prompt: string;
  mediaKind?: ArenaMediaKind | "auto";
  contestants: ArenaContestantSpec[];
  judges: ArenaJudgeSpec[];
}): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
  try {
    const res = await fetch(apiUrl("/api/arena/sessions"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const raw = (await res.json()) as { ok?: boolean; session?: ArenaV2Session; error?: string };
    return { ok: res.ok && raw.ok !== false && Boolean(raw.session), session: raw.session, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function fetchArenaSession(sessionId: string): Promise<ArenaV2Session | null> {
  const raw = await fetchJsonSafe<{ ok?: boolean; session?: ArenaV2Session }>(
    `/api/arena/sessions/${encodeURIComponent(sessionId)}`,
  );
  return raw?.session ?? null;
}

export async function approveArenaContestant(
  sessionId: string,
  contestantId: string,
): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
  try {
    const res = await fetch(
      apiUrl(`/api/arena/sessions/${encodeURIComponent(sessionId)}/contestants/${encodeURIComponent(contestantId)}/approve`),
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    const raw = (await res.json()) as { ok?: boolean; session?: ArenaV2Session; error?: string };
    return { ok: res.ok && raw.ok !== false, session: raw.session, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function stopArenaContestant(
  sessionId: string,
  contestantId: string,
): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
  try {
    const res = await fetch(
      apiUrl(`/api/arena/sessions/${encodeURIComponent(sessionId)}/contestants/${encodeURIComponent(contestantId)}/stop`),
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    const raw = (await res.json()) as { ok?: boolean; session?: ArenaV2Session; error?: string };
    return { ok: res.ok && raw.ok !== false, session: raw.session, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function submitArenaHumanScores(
  sessionId: string,
  scores: Array<{ contestantId: string; score: number; comment?: string }>,
  opts?: { revealNow?: boolean; excludeFromRanking?: boolean },
): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
  try {
    const res = await fetch(apiUrl(`/api/arena/sessions/${encodeURIComponent(sessionId)}/human-scores`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scores,
        revealNow: opts?.revealNow === true,
        ...(typeof opts?.excludeFromRanking === "boolean" ? { excludeFromRanking: opts.excludeFromRanking } : {}),
      }),
    });
    const raw = (await res.json()) as { ok?: boolean; session?: ArenaV2Session; error?: string };
    return { ok: res.ok && raw.ok !== false, session: raw.session, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function revealArenaSession(
  sessionId: string,
  opts?: { excludeFromRanking?: boolean },
): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
  try {
    const res = await fetch(apiUrl(`/api/arena/sessions/${encodeURIComponent(sessionId)}/reveal`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        typeof opts?.excludeFromRanking === "boolean" ? { excludeFromRanking: opts.excludeFromRanking } : {},
      ),
    });
    const raw = (await res.json()) as { ok?: boolean; session?: ArenaV2Session; error?: string };
    return { ok: res.ok && raw.ok !== false, session: raw.session, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function setArenaSessionRankingExclusion(
  sessionId: string,
  excludeFromRanking: boolean,
): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
  try {
    const res = await fetch(apiUrl(`/api/arena/sessions/${encodeURIComponent(sessionId)}/ranking-exclusion`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ excludeFromRanking }),
    });
    const raw = (await res.json()) as { ok?: boolean; session?: ArenaV2Session; error?: string };
    return { ok: res.ok && raw.ok !== false, session: raw.session, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function deleteArenaSession(sessionId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(apiUrl(`/api/arena/sessions/${encodeURIComponent(sessionId)}`), {
      method: "DELETE",
    });
    const raw = (await res.json()) as { ok?: boolean; error?: string };
    return { ok: res.ok && raw.ok !== false, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function abandonArenaSession(sessionId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(apiUrl(`/api/arena/sessions/${encodeURIComponent(sessionId)}/abandon`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const raw = (await res.json()) as { ok?: boolean; error?: string };
    return { ok: res.ok && raw.ok !== false, error: raw.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function verifySolveCode(payload: {
  challengeId?: string;
  codeOutput?: string;
  repoPath?: string;
  verifyCommand?: string;
}): Promise<SolveVerifyResult> {
  try {
    const res = await fetch(apiUrl("/_arena-solve/verify"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const raw = (await res.json()) as SolveVerifyResult;
    return raw;
  } catch (err) {
    return {
      ok: false,
      passed: false,
      exitCode: 1,
      passCount: 0,
      failCount: 1,
      durationMs: 0,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

export function buildInitialArenaHubData(initialSnapshot?: ArenaInitialSnapshot): ArenaHubData {
  const hasLiveBots = Array.isArray(initialSnapshot?.bots) && initialSnapshot.bots.length > 0;
  const hasLiveModels = Array.isArray(initialSnapshot?.models) && initialSnapshot.models.length > 0;
  return {
    connected: hasLiveBots || hasLiveModels,
    bots: hasLiveBots ? initialSnapshot!.bots! : FALLBACK_BOTS,
    models: hasLiveModels ? initialSnapshot!.models! : FALLBACK_MODELS,
    domainPrefs: initialSnapshot?.modelDomainPrefs ?? {},
    tierRouting: FALLBACK_ROUTING,
    sessions: [],
    promptBank: [...OSS_COMPREHENSIVE_PROMPTS],
    solveChallenges: [...SOLVE_CHALLENGE_BANK],
    skills: Array.isArray(initialSnapshot?.skills) ? initialSnapshot.skills : [],
  };
}

export async function loadArenaHubData(initialSnapshot?: ArenaInitialSnapshot): Promise<ArenaHubData> {
  const hasBootstrap =
    Boolean(initialSnapshot) &&
    Array.isArray(initialSnapshot?.bots) &&
    initialSnapshot.bots.length > 0 &&
    Array.isArray(initialSnapshot?.models) &&
    initialSnapshot.models.length > 0;

  const [trRes, sessRes, bsRes, pbRes, solveRes] = await Promise.all([
    fetchJsonSafe<{ ok?: boolean; config?: TierRoutingConfig }>("/api/model-lab/tier-routing"),
    fetchJsonSafe<{ ok?: boolean; sessions?: ArenaHubData["sessions"] }>("/api/arena/sessions"),
    hasBootstrap
      ? Promise.resolve(null)
      : fetchJsonSafe<{
          bots?: LiveBot[];
          models?: ModelBenchmarkEntry[];
          modelDomainPrefs?: ModelDomainPrefs;
          skills?: SkillSummary[];
        }>("/api/bootstrap"),
    fetchJsonSafe<{ ok?: boolean; items?: PromptBankItem[] }>("/api/arena/prompt-bank"),
    fetchJsonSafe<{ ok?: boolean; items?: SolveChallengeItem[] }>("/_arena-solve/challenges"),
  ]);

  const connected = Boolean(hasBootstrap || trRes || sessRes || bsRes);
  const rawBots =
    hasBootstrap && initialSnapshot?.bots && initialSnapshot.bots.length > 0
      ? initialSnapshot.bots
      : Array.isArray(bsRes?.bots) && bsRes.bots.length > 0
        ? bsRes.bots
        : FALLBACK_BOTS;
  const rawModels =
    hasBootstrap && initialSnapshot?.models && initialSnapshot.models.length > 0
      ? initialSnapshot.models
      : Array.isArray(bsRes?.models) && bsRes.models.length > 0
        ? bsRes.models
        : FALLBACK_MODELS;
  const rawSkills = hasBootstrap
    ? Array.isArray(initialSnapshot?.skills)
      ? initialSnapshot.skills
      : []
    : Array.isArray(bsRes?.skills)
      ? bsRes.skills
      : [];
  const rawDomainPrefs = hasBootstrap
    ? (initialSnapshot?.modelDomainPrefs ?? {})
    : (bsRes?.modelDomainPrefs ?? {});
  const serverPrompts = Array.isArray(pbRes?.items) ? pbRes.items : [];
  const mergedPromptBank: PromptBankItem[] = [...OSS_COMPREHENSIVE_PROMPTS, ...serverPrompts];
  const liveSolveChallenges =
    Array.isArray(solveRes?.items) && solveRes.items.length > 0 ? solveRes.items : [...SOLVE_CHALLENGE_BANK];

  return {
    connected,
    bots: rawBots,
    models: rawModels,
    domainPrefs: rawDomainPrefs,
    tierRouting: trRes?.config?.domains ? trRes.config : FALLBACK_ROUTING,
    sessions: Array.isArray(sessRes?.sessions) ? sessRes.sessions : [],
    promptBank: mergedPromptBank,
    solveChallenges: liveSolveChallenges,
    skills: rawSkills,
  };
}
