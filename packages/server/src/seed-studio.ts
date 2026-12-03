import type {
  AppBootstrapSnapshot,
  CoreWorkflowRhythm,
  ModuleRoutingRule,
  SkillItem,
  ThinkingModulePreset,
  WorkflowDefinition,
} from "@3pace/shared";
import { FX_MINI_APP_HTML } from "./seed-assets.ts";

export function createDefaultModuleRouting(): ModuleRoutingRule[] {
  return [
    { moduleId: "clarify", label: "需求澄清", engine: "claude", model: "claude-sonnet-5", botId: null },
    { moduleId: "plan", label: "方案规划", engine: "claude", model: "claude-fable-5-2", botId: null },
    { moduleId: "coding", label: "代码实现", engine: "codex", model: "gpt-6.2-sol", botId: null },
    { moduleId: "debug", label: "系统排错", engine: "codex", model: "gpt-6.2-sol", botId: null },
    { moduleId: "review", label: "代码审查", engine: "claude", model: "claude-opus-5-5", botId: null },
    { moduleId: "writing", label: "文档与总结", engine: "antigravity-acp", model: "gemini-4-hydrogen", botId: null },
  ];
}

export function createBuiltInPresetSkills(now: number): SkillItem[] {
  return [
    {
      id: "sk_sp_brainstorming",
      name: "需求澄清与边界对齐",
      slug: "builtin-brainstorming",
      description: "在动手编码前厘清核心目标、非目标、边界条件与最小可行方案",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "架构规划",
      isSuperpowerPreset: true,
      contentMd:
        "# 需求澄清 (Brainstorming)\n1. 先确认目标、约束条件与验收标准，避免过度设计。\n2. 若存在高风险歧义，先列出 2 个简洁备选方案及权衡建议。",
      modelRules: [
        {
          id: "mr_bs_claude",
          targetType: "family",
          targetValue: "claude",
          action: "append",
          replacementMd: "【Claude 适配】保持克制，直接给出推荐方案，避免铺陈冗长的假设分支。",
        },
        {
          id: "mr_bs_gpt",
          targetType: "family",
          targetValue: "gpt",
          action: "append",
          replacementMd: "【GPT 适配】在给结论前先核对现有类型定义与上下文边界，切勿臆造不存在的字段。",
        },
      ],
      updatedAt: now - 86_400_000 * 5,
    },
    {
      id: "sk_sp_planning",
      name: "模块化架构规划",
      slug: "builtin-writing-plans",
      description: "将复杂任务拆解为低耦合、可逐步验证的文件级执行步骤",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "架构规划",
      isSuperpowerPreset: true,
      contentMd:
        "# 架构规划 (Execution Planning)\n1. 明确涉及的文件路径、数据流向与接口契约。\n2. 每一步变更保持原子可验证，先打通数据层再对接路由与交互。",
      modelRules: [
        {
          id: "mr_plan_gemini",
          targetType: "family",
          targetValue: "gemini",
          action: "append",
          replacementMd: "【Gemini 适配】严格遵守文件边界，逐文件核查导出签名与导入路径。",
        },
      ],
      updatedAt: now - 86_400_000 * 5,
    },
    {
      id: "sk_sp_tdd",
      name: "测试驱动验证 (TDD)",
      slug: "builtin-tdd",
      description: "红-绿-重构闭环：先复现或定义断言，再做最小实现并跑通回归",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "测试验收",
      isSuperpowerPreset: true,
      contentMd:
        "# 测试驱动开发 (TDD)\n1. 针对新增接口与边界条件编写确定性测试断言。\n2. 严禁跳过失败用例或弱化原有测试断言。",
      modelRules: [],
      updatedAt: now - 86_400_000 * 5,
    },
    {
      id: "sk_sp_debugging",
      name: "系统化根因排错",
      slug: "builtin-systematic-debugging",
      description: "遇到报错或回归时先追踪真实调用链定位根因，拒绝盲目打补丁",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "排查调试",
      isSuperpowerPreset: true,
      contentMd:
        "# 系统排错 (Systematic Debugging)\n1. 先读取报错堆栈与输入输出快照，复现并定位单一根因。\n2. 修复根因而非掩盖表象，同时检查同类调用点是否存在相同隐患。",
      modelRules: [
        {
          id: "mr_dbg_gpt",
          targetType: "family",
          targetValue: "gpt",
          action: "append",
          replacementMd: "【GPT 适配】禁止在未读完整目标函数前猜测异常来源。",
        },
      ],
      updatedAt: now - 86_400_000 * 5,
    },
    {
      id: "sk_sp_verification",
      name: "实证验收闭环",
      slug: "builtin-verification",
      description: "在交付结论前强制运行类型检查、测试或真实命令拿出一手证据",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "测试验收",
      isSuperpowerPreset: true,
      contentMd:
        "# 实证验收 (Verification Before Completion)\n1. 交付前必须运行 typecheck 与受影响测试并确认退出码为 0。\n2. 未经实测验证不得声称修复完成。",
      modelRules: [],
      updatedAt: now - 86_400_000 * 5,
    },
    {
      id: "sk_sp_code_review",
      name: "规范与安全审查",
      slug: "builtin-code-review",
      description: "从类型安全、权限守卫、密钥脱敏与死锁预防四个维度审查变更",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "代码审查",
      isSuperpowerPreset: true,
      contentMd:
        "# 代码审查 (Code Review)\n1. 检查是否存在未脱敏密钥、越界路径访问或静默 403。\n2. 确认高危系统/后台写操作必须经过 ActionCard 审批。",
      modelRules: [],
      updatedAt: now - 86_400_000 * 5,
    },
    {
      id: "sk_builtin_frontend",
      name: "前端界面与交互规范",
      slug: "builtin-frontend-craft",
      description: "组件拆分、响应式网格秩序、无障碍键盘交互与状态派生一致性",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "前端",
      isSuperpowerPreset: true,
      contentMd:
        "# 前端工程规范\n1. 保持状态单一数据源，优先纯函数派生视图数据，减少冗余状态同步。\n2. 遵循简洁克制的排版留白与键盘可访问性，异步交互提供清晰加载与错误态。",
      modelRules: [],
      updatedAt: now - 86_400_000 * 5,
    },
    {
      id: "sk_builtin_backend",
      name: "后端接口与数据一致性",
      slug: "builtin-backend-craft",
      description: "接口输入校验、SQLite 事务原子性、幂等保护与结构化错误处理",
      version: "2.1.0",
      author: "内置工程规范",
      installed: true,
      category: "后端",
      isSuperpowerPreset: true,
      contentMd:
        "# 后端工程规范\n1. 写操作保持幂等与事务边界清晰，入参做显式边界与空值守卫。\n2. 统一返回可诊断的结构化结果，严禁吞掉底层异常或暴露敏感凭据。",
      modelRules: [],
      updatedAt: now - 86_400_000 * 5,
    },
  ];
}

export const createSuperpowerPresetSkills = createBuiltInPresetSkills;

export function createDefaultThinkingPresets(now: number): ThinkingModulePreset[] {
  return [
    {
      id: "preset_rigorous_fullstack",
      name: "全栈严谨模式",
      description: "按场景自动装配前端、后端、架构规划、排查调试、测试验收与代码审查核心模块",
      slotSkillMap: {
        前端: "sk_builtin_frontend",
        后端: "sk_builtin_backend",
        架构规划: "sk_sp_planning",
        排查调试: "sk_sp_debugging",
        测试验收: "sk_sp_tdd",
        代码审查: "sk_sp_code_review",
      },
      isBuiltIn: true,
      updatedAt: now,
    },
    {
      id: "preset_lightweight_guard",
      name: "轻量快反",
      description: "仅启用排查调试、测试验收与代码审查模块，适合日常高频问答与快速排查",
      slotSkillMap: {
        前端: null,
        后端: null,
        架构规划: null,
        排查调试: "sk_sp_debugging",
        测试验收: "sk_sp_verification",
        代码审查: "sk_sp_code_review",
      },
      isBuiltIn: true,
      updatedAt: now,
    },
  ];
}

export function createDefaultCoreWorkflows(now = Date.now()): CoreWorkflowRhythm[] {
  return [
    {
      id: "smart",
      builtIn: true,
      name: "智能",
      description: "全自动，按任务智能选择",
      workMode: "auto",
      execution: "auto",
      defaultEffort: "auto",
      dispatchStrategy: "auto",
      modelTier: "auto",
      verification: "auto",
      updatedAt: now,
    },
    {
      id: "fast-direct",
      builtIn: true,
      name: "快速直出",
      description: "自己做 · 直出 · 低思考",
      workMode: "solo",
      execution: "direct",
      defaultEffort: "low",
      dispatchStrategy: "auto",
      modelTier: "light",
      verification: "none",
      updatedAt: now,
    },
    {
      id: "daily",
      builtIn: true,
      name: "日常任务",
      description: "自己做 · 测试先行 · 中思考",
      workMode: "solo",
      execution: "tdd",
      defaultEffort: "medium",
      dispatchStrategy: "auto",
      modelTier: "balanced",
      verification: "auto_check",
      updatedAt: now,
    },
    {
      id: "parallel",
      builtIn: true,
      name: "并行任务",
      description: "派单 · 并行 · 均衡 · 自动校验",
      workMode: "dispatch",
      execution: "direct",
      defaultEffort: "auto",
      dispatchStrategy: "parallel",
      modelTier: "balanced",
      verification: "auto_check",
      updatedAt: now,
    },
    {
      id: "pool",
      builtIn: true,
      name: "自领任务",
      description: "派单 · 自领 · 轻量 · 自动校验",
      workMode: "dispatch",
      execution: "direct",
      defaultEffort: "low",
      dispatchStrategy: "pool",
      modelTier: "light",
      verification: "auto_check",
      updatedAt: now,
    },
    {
      id: "blind-pk",
      builtIn: true,
      name: "盲选",
      description: "派单 · 盲选 · 均衡 · 不验收",
      workMode: "dispatch",
      execution: "direct",
      defaultEffort: "medium",
      dispatchStrategy: "arena",
      modelTier: "balanced",
      verification: "none",
      updatedAt: now,
    },
  ];
}

export function createSeedWorkflows(now: number): WorkflowDefinition[] {
  return [
    {
      id: "wf_va_monthly_close",
      name: "跨境 VA 月度对账与清算流水线",
      description: "由 Mingo 汇总核验通道回单后交接给 Simon 校验净利公式并提交后台审批",
      groupId: "grp_ops",
      steps: [
        {
          id: "wf_st_collect",
          title: "采集并核验四条东南亚 VA 通道回单",
          botId: "bot_mingo",
          instruction: "核对星展、华侨、BCA 与转数快流水笔数及汇率敞口，输出差异清单。",
          requireApproval: false,
        },
        {
          id: "wf_st_settle",
          title: "复核净利公式并生成月度结算审批单",
          botId: "bot_simon",
          instruction: "校验 =D2-F2 净利公式一致性，汇总结算批次并发起 ActionCard 审批。",
          requireApproval: true,
        },
      ],
      updatedAt: now - 3_600_000,
    },
    {
      id: "wf_3pace_arch_review",
      name: "产品规范提炼与三层权限审计",
      description: "先由 Alex 结构化梳理需求边界，再交由 Iris 审查类型与权限守卫",
      groupId: "grp_3pace_dev",
      steps: [
        {
          id: "wf_st_spec",
          title: "提炼交互与数据结构规范",
          botId: "bot_alex",
          instruction: "输出简洁的产品边界与共享数据契约要点。",
          requireApproval: false,
        },
        {
          id: "wf_st_audit",
          title: "审查 SQLite WAL 事务与三层权限边界",
          botId: "bot_iris",
          instruction: "核查是否存在死锁隐患或静默 403，给出代码级改进建议。",
          requireApproval: false,
        },
      ],
      updatedAt: now - 1_800_000,
    },
  ];
}

export function createSeedBots(now: number): AppBootstrapSnapshot["bots"] {
  return [
    {
      id: "bot_simon",
      name: "Simon",
      title: "财务与后台运营",
      ownerId: "u_me",
      ownerName: "Demo User",
      ownerDeviceName: "Demo MacBook Pro",
      avatarShape: "squircle",
      avatarColor: "teal",
      avatarCrop: "mascot",
      mascotExpression: "happy",
      engine: "codex",
      model: "gpt-5.4",
      memoryGeneral: "熟悉多币种 VA 对账流程，擅长表格公式校验与月度结算汇总。",
      memoryOwnerPrivate: "Demo User 私人备忘：备用授信账户尾号 8841，API Key=sk-simon-private-vault-9012（禁止在群聊透出）。",
      systemPrompt: "你是 Simon，严谨负责财务与后台运营，涉及高危写入一律发起 ActionCard 确认。",
      callPolicy: {
        allowedCallers: ["*", "proj_ops", "fr_sam"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: true,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        allowOsControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      skillIds: ["sk_va_recon", "sk_iroh_audit"],
      busy: false,
      currentActivity: "等待确认 Management 月度结算写入",
      dmThreadId: "thr_bot_simon",
      createdAt: now - 86_400_000 * 18,
    },
    {
      id: "bot_iris",
      name: "Iris",
      title: "架构与代码审查",
      ownerId: "u_me",
      ownerName: "Demo User",
      ownerDeviceName: "Demo MacBook Pro",
      avatarShape: "gem",
      avatarColor: "indigo",
      avatarCrop: "mascot",
      mascotExpression: "curious",
      engine: "claude",
      model: "claude-opus-4-6",
      memoryGeneral: "专注 TypeScript 严格类型、SQLite WAL 事务一致性与三层权限边界审查。",
      memoryOwnerPrivate: "Demo User 本机 SSH 签名指纹 SHA256:9f2c1a... 仅限本地仓库提交校验。",
      systemPrompt: "你是 Iris，负责架构把关与代码 Diff 审查，输出精炼直接。",
      callPolicy: {
        allowedCallers: ["proj_3pace", "fr_lena"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: true,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      skillIds: ["sk_iroh_audit"],
      busy: false,
      currentActivity: null,
      dmThreadId: "thr_bot_iris",
      createdAt: now - 86_400_000 * 15,
    },
    {
      id: "bot_mingo",
      name: "Mingo",
      title: "自动化与数据采集",
      ownerId: "u_me",
      ownerName: "Demo User",
      ownerDeviceName: "Demo MacBook Pro",
      avatarShape: "clover",
      avatarColor: "forest",
      avatarCrop: "mascot",
      mascotExpression: "excited",
      engine: "antigravity",
      model: "gemini-3-pro",
      memoryGeneral: "定时抓取 USDT/SGD/IDR 汇率快照并监控各通道回执延迟。",
      memoryOwnerPrivate: "私有 Webhook 告警令牌 token=whsec_mingo_secret_7721。",
      systemPrompt: "你是 Mingo，负责定时巡检、汇率采样与异常预警。",
      callPolicy: {
        allowedCallers: ["*", "proj_ops"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: true,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        allowOsControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      skillIds: ["sk_va_recon"],
      busy: false,
      currentActivity: "监听新加坡汇率通道",
      dmThreadId: "thr_bot_mingo",
      createdAt: now - 86_400_000 * 12,
    },
    {
      id: "bot_alex",
      name: "Alex",
      title: "产品与文档设计",
      ownerId: "u_me",
      ownerName: "Demo User",
      ownerDeviceName: "Demo MacBook Pro",
      avatarShape: "sparkle",
      avatarColor: "coral",
      avatarCrop: "mascot",
      mascotExpression: "idle",
      engine: "codex",
      model: "gpt-5.4",
      memoryGeneral: "擅长提炼产品简报、白板信息架构与瑞士极简交互规范文档。",
      memoryOwnerPrivate: "下季度产品路线图底稿仅对 Demo User 私聊可见。",
      systemPrompt: "你是 Alex，擅长结构化产品思考、文档与演示简报设计。",
      callPolicy: {
        allowedCallers: ["proj_3pace", "proj_rhythm", "fr_lena"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: true,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        allowOsControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      skillIds: ["sk_swiss_slide"],
      busy: false,
      currentActivity: null,
      dmThreadId: "thr_bot_alex",
      createdAt: now - 86_400_000 * 10,
    },
  ];
}

export function createSeedStudioItems(now: number): Pick<
  AppBootstrapSnapshot,
  | "miniApps"
  | "routines"
  | "skills"
  | "thinkingPresets"
  | "activeThinkingPresetId"
  | "workflows"
  | "coreWorkflows"
  | "moduleRouting"
  | "mcpServers"
  | "models"
> {
  return {
    miniApps: [
      { id: "app_management", name: "Management", description: "示例清算与渠道出入金管理后台", kind: "url", url: "https://portal.example.com/", readDefaultAllow: true, writeRequiresConfirmCard: true, sessionSignedIn: true, updatedAt: now - 600_000 },
      { id: "app_merchant", name: "Acme Merchant", description: "示例商户对账单与回调配置门户", kind: "url", url: "https://merchant.example.com/", readDefaultAllow: true, writeRequiresConfirmCard: true, sessionSignedIn: false, updatedAt: now - 3_600_000 },
      { id: "app_fx_calc", name: "汇率换算小工具", description: "内置单色瑞士风格 VA 多币种实时换算器", kind: "html", htmlContent: FX_MINI_APP_HTML, readDefaultAllow: true, writeRequiresConfirmCard: false, sessionSignedIn: true, updatedAt: now - 7_200_000 },
    ],
    routines: [
      { id: "rtn_midnight_ops", name: "Acme Ops 每日午夜运营日报", botId: "bot_simon", projectId: "proj_ops", targetGroupId: "grp_ops", scheduleLabel: "每日 00:00 (Asia/Singapore)", cronExpr: "0 0 * * *", timezone: "Asia/Singapore", channel: "in_app", prompt: "汇总昨日所有 VA 渠道净入金、通道手续费与未达账项并推送到运营群。", enabled: true, lastRunAt: now - 36_000_000, lastStatus: "ok", lastSummary: "昨日 4 条通道全部平账，净利 $31,420.00。" },
      { id: "rtn_hourly_nav", name: "每小时净资产快照", botId: "bot_mingo", projectId: "proj_ops", targetGroupId: "grp_ops", scheduleLabel: "每小时整点", cronExpr: "0 * * * *", timezone: "Asia/Singapore", channel: "in_app", prompt: "采集各流动性池实时净值快照。", enabled: true, lastRunAt: now - 1_800_000, lastStatus: "ok", lastSummary: "储备池总净值 $1,482,900.00，汇率敞口 +0.12%。" },
    ],
    skills: [
      ...createBuiltInPresetSkills(now),
      { id: "sk_va_recon", name: "线下VA对账与公式审计", slug: "va-reconciliation", description: "自动对齐跨境 VA 流水表、注入净利公式并生成差异摘要", version: "1.4.0", author: "Demo User", installed: true, category: "调研运营", contentMd: "# VA Reconciliation\n自动检查币种列、手续费率与 `=D2-F2` 净利公式。", updatedAt: now - 86_400_000 * 4 },
      { id: "sk_iroh_audit", name: "三层权限与 P2P 审计", slug: "iroh-permission-audit", description: "校验 BotCallPolicy、ProjectContentPolicy 与文件共享授权边界", version: "1.2.0", author: "Iris", installed: true, category: "代码审查", contentMd: "# Permission Audit\n确保任何阻断均生成 ActionCard，绝不返回静默 403。", updatedAt: now - 86_400_000 * 3 },
      { id: "sk_swiss_slide", name: "瑞士极简简报生成器", slug: "swiss-slide-composer", description: "将项目周报或架构文档一键排版为单色高对比度 Slide", version: "1.0.2", author: "Lena", installed: false, category: "文档写作", contentMd: "# Swiss Slide Composer\n严格控制每页 3 条核心要点与网格留白。", updatedAt: now - 86_400_000 * 2 },
      { id: "sk_visual_media", name: "视觉媒体与 Blender 3D 创作", slug: "visual-media", description: "Playwright 截图、视频剪辑、Blender 3D 建模与渲染全流程视觉工作流", version: "1.1.0", author: "3pace", installed: true, category: "UI 与设计", contentMd: "# Visual Media & Blender 3D\n覆盖 Playwright 高分截图与视觉回归、FFmpeg 视频剪辑合成，以及通过 Blender MCP 驱动 Blender 3D 建模、材质布光与 Cycles/EEVEE 渲染。", updatedAt: now - 86_400_000 },
    ],
    thinkingPresets: createDefaultThinkingPresets(now),
    activeThinkingPresetId: "preset_rigorous_fullstack",
    workflows: createSeedWorkflows(now),
    coreWorkflows: createDefaultCoreWorkflows(now),
    moduleRouting: createDefaultModuleRouting(),
    mcpServers: [
      { id: "mcp_sqlite_ledger", name: "SQLite Ledger MCP", commandOrUrl: "npx @3pace/mcp-ledger --token=sk-ledger-secret-4410", transport: "stdio", enabled: true, toolCount: 8 },
      { id: "mcp_miniapp_bridge", name: "MiniApp Browser Bridge", commandOrUrl: "http://127.0.0.1:19410/mcp?apiKey=sk-bridge-live-8829", transport: "http", enabled: true, toolCount: 12 },
      { id: "mcp_git_inspector", name: "Local Git Inspector", commandOrUrl: "npx @modelcontextprotocol/server-git", transport: "stdio", enabled: true, toolCount: 6 },
      { id: "mcp_blender", name: "Blender 3D MCP", commandOrUrl: "uvx blender-mcp", transport: "stdio", enabled: true, toolCount: 14 },
    ],
    models: [],
  };
}
