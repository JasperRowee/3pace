import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, McpServerItem, Message, SheetTab, ThreadSummary } from "@3pace/shared";
import { createSeedDocs } from "./seed-assets.ts";
import { buildVaSheetTabs, ensureSeedCodeSandboxFile, serializeSheetSummary } from "./seed-sheets.ts";
import {
  createBuiltInPresetSkills,
  createDefaultCoreWorkflows,
  createDefaultModuleRouting,
  createDefaultThinkingPresets,
  createSeedBots,
  createSeedStudioItems,
} from "./seed-studio.ts";

export const CHROME_DEVTOOLS_MCP_PRESET_ID = "mcp_chrome_devtools";

export function createBuiltInMcpPresets(): McpServerItem[] {
  return [
    {
      id: CHROME_DEVTOOLS_MCP_PRESET_ID,
      name: "chrome-devtools",
      commandOrUrl: "npx -y chrome-devtools-mcp@latest",
      transport: "stdio",
      enabled: false,
      toolCount: 26,
      description: "Google 官方 Chrome DevTools MCP：前端调试、网络抓包、性能/内存与 Cookie 排查（研发/后台 Worker 标配）",
      builtInPreset: true,
    },
  ];
}

export interface InitialSeedBundle {
  snapshot: AppBootstrapSnapshot;
  reviewSheetSnapshots: Record<string, SheetTab[]>;
}

/** What a fresh install starts with: nothing but you. The first-run setup fills in your name and your assistant.
 * The demo workspace is only for tests and screenshots (THREE_PACE_DEMO_SEED=1). */
export function createInitialSeed(dataDir: string): InitialSeedBundle {
  if (process.env.THREE_PACE_DEMO_SEED === "1") return createDemoSeed(dataDir);
  const now = Date.now();
  const snapshot: AppBootstrapSnapshot = {
    me: {
      id: "u_me",
      name: "",
      avatarUrl: null,
      irohNodeId: "",
      deviceName: os.hostname().replace(/\.local$/, ""),
      p2pOnline: false,
      pairedDevices: [],
      assistantBotId: null,
      onboardedAt: null,
    },
    friends: [],
    projects: [],
    bots: [],
    groups: [],
    threads: [],
    messagesByThread: {},
    needsYou: [],
    taskLines: [],
    reviewDiffs: [],
    artifacts: [],
    processes: [],
    docs: [],
    mountedFolders: [],
    miniApps: [],
    routines: [],
    skills: createBuiltInPresetSkills(now),
    thinkingPresets: createDefaultThinkingPresets(now),
    activeThinkingPresetId: null,
    workflows: [],
    coreWorkflows: createDefaultCoreWorkflows(now),
    moduleRouting: createDefaultModuleRouting(),
    mcpServers: createBuiltInMcpPresets(),
    models: [],
  };
  return { snapshot, reviewSheetSnapshots: {} };
}

export function createDemoSeed(dataDir: string): InitialSeedBundle {
  const now = Date.now();
  const docs = createSeedDocs(now);
  const beforeVaTabs = buildVaSheetTabs(false);
  const afterVaTabs = buildVaSheetTabs(true);
  const codeSandbox = ensureSeedCodeSandboxFile(dataDir);
  const studio = createSeedStudioItems(now);

  const me: AppBootstrapSnapshot["me"] = {
    id: "u_me",
    name: "Demo User",
    avatarUrl: null,
    irohNodeId: "iroh://7f92c1e8a4b093d25e18c4a6b7d8e9f0123456789abcdef0",
    deviceName: "Demo MacBook Pro",
    p2pOnline: true,
    pairedDevices: [{ id: "dev_iphone", name: "Demo iPhone", platform: "ios", online: true, lastSeenAt: now - 30_000 }],
    assistantBotId: null,
    onboardedAt: now,
  };

  const friends: AppBootstrapSnapshot["friends"] = [
    { id: "fr_sam", name: "Sam", note: "Acme Ops 运营清算负责人", irohNodeId: "iroh://a19c8e7120b4f2d89c1130fe7a6b5c4d", status: "online", dmThreadId: "thr_dm_sam", addedAt: now - 86_400_000 * 14 },
    { id: "fr_lena", name: "Lena", note: "3pace 桌面端与设计系统", irohNodeId: "iroh://b28d9f8231c5e3a90d2241ef8b7c6d5e", status: "online", dmThreadId: "thr_dm_lena", addedAt: now - 86_400_000 * 10 },
    { id: "fr_marco", name: "Marco", note: "Rhythm 音频低延迟顾问", irohNodeId: "iroh://c37e0a9342d6f4b01e3352fa9c8d7e6f", status: "offline", dmThreadId: "thr_dm_marco", addedAt: now - 86_400_000 * 7 },
  ];

  const projects: AppBootstrapSnapshot["projects"] = [
    {
      id: "proj_ops",
      name: "Acme Ops",
      description: "跨境 VA 清算与商户结算演示项目",
      sharedMarkdown: "# Acme Ops 项目共享规范\n- 结算口径按新加坡时间 (UTC+8) 00:00 日切核销。\n- 所有写入 Management 后台的操作必须触发 ActionCard 人工审批，禁止任何成员 Bot 直接落库。\n- 账本金额统一折算为 USD 并保留净利与净利率公式。",
      memberFriendIds: ["fr_sam"],
      botIds: ["bot_simon", "bot_mingo"],
      contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: false, allowMemberExport: false, allowExternalShare: false },
      createdAt: now - 86_400_000 * 20,
      updatedAt: now - 3_600_000,
    },
    {
      id: "proj_3pace",
      name: "3pace",
      description: "Local-First · P2P · AI-First 个人与协作工作台",
      sharedMarkdown: "# 3pace 架构与 UI 规范\n- 视觉遵循瑞士单色网格秩序，仅在 Bot 头像保留个性色彩。\n- 所有本地状态存储于 `~/.3pace/3pace.db` (WAL 模式)。\n- 三层权限引擎决不返回静默 403，必须生成可交互 ActionCard 与 NeedsYou 提醒。",
      memberFriendIds: ["fr_lena"],
      botIds: ["bot_iris", "bot_alex"],
      contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowMemberExport: true, allowExternalShare: false },
      createdAt: now - 86_400_000 * 15,
      updatedAt: now - 1_800_000,
    },
    {
      id: "proj_rhythm",
      name: "Rhythm",
      description: "实时节奏合成与硬件时钟同步实验",
      sharedMarkdown: "# Rhythm 项目规范\n- DSP 线程严禁动态内存分配，音频回调控制在 1.5ms 内。\n- 共享表格与外部导出默认锁定只读。",
      memberFriendIds: ["fr_marco"],
      botIds: ["bot_alex"],
      contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowMemberExport: false, allowExternalShare: false },
      createdAt: now - 86_400_000 * 9,
      updatedAt: now - 86_400_000,
    },
  ];

  const groups: AppBootstrapSnapshot["groups"] = [
    { id: "grp_ops", name: "Acme Ops 运营群", projectId: "proj_ops", memberFriendIds: ["fr_sam"], memberBotIds: ["bot_simon", "bot_mingo"], defaultResponder: { kind: "bot", botId: "bot_simon" }, workflowMode: "orchestrated", threadId: "thr_grp_ops", createdAt: now - 86_400_000 * 14 },
    { id: "grp_3pace_dev", name: "3pace 研发群", projectId: "proj_3pace", memberFriendIds: ["fr_lena"], memberBotIds: ["bot_iris", "bot_alex"], defaultResponder: { kind: "bot", botId: "bot_iris" }, workflowMode: "chat", threadId: "thr_grp_3pace_dev", createdAt: now - 86_400_000 * 10 },
    { id: "grp_archive", name: "历史归档讨论", projectId: "proj_ops", memberFriendIds: ["fr_sam"], memberBotIds: ["bot_simon"], defaultResponder: { kind: "mention_only" }, workflowMode: "chat", threadId: "thr_grp_archive", createdAt: now - 86_400_000 * 30 },
  ];

  const messagesByThread: Record<string, Message[]> = {
    thr_grp_ops: [
      { id: "msg_ops_1", threadId: "thr_grp_ops", role: "user", senderUserId: "fr_sam", senderName: "Sam", kind: "text", text: "早，11 月四条 VA 通道流水都已齐备，@Simon 请把《线下VA账本》居中对齐、补齐净利公式并准备推送到 Management 后台。", contextCapsule: { targetKind: "sheet", targetId: "doc_va_sheet", title: "线下VA账本", selectionLabel: "A2:H6" }, createdAt: now - 900_000 },
      { id: "msg_ops_2", threadId: "thr_grp_ops", role: "bot", senderBotId: "bot_simon", senderName: "Simon", kind: "text", text: "已完成《线下VA账本》全列居中对齐与净利公式（`=D2-F2`）写入，变更已附在右侧 Review Diff。接下来向 `Management` 写入月度结算批次属于高危写操作，请确认：", contextCapsule: { targetKind: "sheet", targetId: "doc_va_sheet", title: "线下VA账本", selectionLabel: "A2:H6" }, createdAt: now - 600_000 },
      {
        id: "msg_ops_card",
        threadId: "thr_grp_ops",
        role: "bot",
        senderBotId: "bot_simon",
        senderName: "Simon",
        kind: "action_card",
        text: "请求在 Management 小程序执行月度结算写入并导出回执",
        actionCard: { id: "card_mgmt_settle", kind: "permission_confirm", status: "pending", botId: "bot_simon", botName: "Simon", surface: "mini_app", targetName: "Management", actionSummary: "向 Management 后台写入 11 月 VA 清算结算单（4 条通道，净利合计 $127,227.80）并导出 PDF 回执" },
        createdAt: now - 540_000,
      },
    ],
    thr_grp_3pace_dev: [
      { id: "msg_3p_1", threadId: "thr_grp_3pace_dev", role: "user", senderUserId: "fr_lena", senderName: "Lena", kind: "text", text: "右侧边栏的 Review Diff 与任务流样式已经对齐瑞士单色网格了，@Iris 帮看下三层权限网关的边界测试？", createdAt: now - 1_200_000 },
      { id: "msg_3p_2", threadId: "thr_grp_3pace_dev", role: "bot", senderBotId: "bot_iris", senderName: "Iris", kind: "text", text: "已核查 `settlement-guard.ts`：项目共享策略会在成员调用自己的 Bot 时同样生效，且拦截后统一降级为 ActionCard，零静默 403。", createdAt: now - 1_100_000 },
    ],
    thr_grp_archive: [{ id: "msg_arch_1", threadId: "thr_grp_archive", role: "system", senderName: "System", kind: "text", text: "10 月份旧版清算讨论已归档，收到新消息时将自动重新显示在会话列表。", createdAt: now - 86_400_000 * 25 }],
    thr_bot_simon: [{ id: "msg_dm_simon", threadId: "thr_bot_simon", role: "bot", senderBotId: "bot_simon", senderName: "Simon", kind: "text", text: "你好，私聊环境下我可访问你的专属财务备忘与本地账本工具。", createdAt: now - 7_200_000 }],
    thr_bot_iris: [{ id: "msg_dm_iris", threadId: "thr_bot_iris", role: "bot", senderBotId: "bot_iris", senderName: "Iris", kind: "text", text: "随时可以发我本地代码片段或架构白板进行审查。", createdAt: now - 7_200_000 }],
    thr_bot_mingo: [{ id: "msg_dm_mingo", threadId: "thr_bot_mingo", role: "bot", senderBotId: "bot_mingo", senderName: "Mingo", kind: "text", text: "汇率采样器运行正常，延迟 42ms。", createdAt: now - 7_200_000 }],
    thr_bot_alex: [{ id: "msg_dm_alex", threadId: "thr_bot_alex", role: "bot", senderBotId: "bot_alex", senderName: "Alex", kind: "text", text: "《3pace 产品设计简报》4 页幻灯片已就绪。", createdAt: now - 7_200_000 }],
    thr_dm_sam: [{ id: "msg_dm_sam", threadId: "thr_dm_sam", role: "user", senderUserId: "fr_sam", senderName: "Sam", kind: "text", text: "下午和银行客户经理对一下 12 月费率阶梯。", createdAt: now - 3_600_000 }],
    thr_dm_lena: [{ id: "msg_dm_lena", threadId: "thr_dm_lena", role: "user", senderUserId: "fr_lena", senderName: "Lena", kind: "text", text: "新版 Bot 几何头像裁切参数我已经同步到 shared 包啦。", createdAt: now - 5_400_000 }],
    thr_dm_marco: [{ id: "msg_dm_marco", threadId: "thr_dm_marco", role: "user", senderUserId: "fr_marco", senderName: "Marco", kind: "text", text: "CoreAudio 采样率切换补丁周末发你。", createdAt: now - 86_400_000 * 2 }],
  };

  const threads: ThreadSummary[] = [
    { id: "thr_grp_ops", kind: "group", targetId: "grp_ops", title: "Acme Ops 运营群", subtitle: "Sam · Simon, Mingo", projectId: "proj_ops", projectName: "Acme Ops", pinned: true, hidden: false, unreadCount: 1, lastMessagePreview: "请求在 Management 小程序执行月度结算写入并导出回执", lastMessageAt: now - 540_000 },
    { id: "thr_grp_3pace_dev", kind: "group", targetId: "grp_3pace_dev", title: "3pace 研发群", subtitle: "Lena · Iris, Alex", projectId: "proj_3pace", projectName: "3pace", pinned: true, hidden: false, unreadCount: 0, lastMessagePreview: "已核查 settlement-guard.ts：项目共享策略会在成员调用自己的 Bot 时同样生效...", lastMessageAt: now - 1_100_000 },
    { id: "thr_grp_archive", kind: "group", targetId: "grp_archive", title: "历史归档讨论", subtitle: "Sam · Simon", projectId: "proj_ops", projectName: "Acme Ops", pinned: false, hidden: true, unreadCount: 0, lastMessagePreview: "10 月份旧版清算讨论已归档，收到新消息时将自动重新显示在会话列表。", lastMessageAt: now - 86_400_000 * 25 },
    { id: "thr_bot_simon", kind: "bot_dm", targetId: "bot_simon", title: "Simon", subtitle: "财务与后台运营 · gpt-5.4", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "你好，私聊环境下我可访问你的专属财务备忘与本地账本工具。", lastMessageAt: now - 7_200_000 },
    { id: "thr_bot_iris", kind: "bot_dm", targetId: "bot_iris", title: "Iris", subtitle: "架构与代码审查 · claude-opus-4-6", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "随时可以发我本地代码片段或架构白板进行审查。", lastMessageAt: now - 7_200_000 },
    { id: "thr_bot_mingo", kind: "bot_dm", targetId: "bot_mingo", title: "Mingo", subtitle: "自动化与数据采集 · gemini-3-pro", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "汇率采样器运行正常，延迟 42ms。", lastMessageAt: now - 7_200_000 },
    { id: "thr_bot_alex", kind: "bot_dm", targetId: "bot_alex", title: "Alex", subtitle: "产品与文档设计 · gpt-5.4", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "《3pace 产品设计简报》4 页幻灯片已就绪。", lastMessageAt: now - 7_200_000 },
    { id: "thr_dm_sam", kind: "friend_dm", targetId: "fr_sam", title: "Sam", subtitle: "Acme Ops 运营清算负责人", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "下午和银行客户经理对一下 12 月费率阶梯。", lastMessageAt: now - 3_600_000 },
    { id: "thr_dm_lena", kind: "friend_dm", targetId: "fr_lena", title: "Lena", subtitle: "3pace 桌面端与设计系统", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "新版 Bot 几何头像裁切参数我已经同步到 shared 包啦。", lastMessageAt: now - 5_400_000 },
    { id: "thr_dm_marco", kind: "friend_dm", targetId: "fr_marco", title: "Marco", subtitle: "Rhythm 音频低延迟顾问", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "CoreAudio 采样率切换补丁周末发你。", lastMessageAt: now - 86_400_000 * 2 },
  ];

  const demoWorkspacePath = path.join(os.homedir(), "workspace", "3pace");

  const snapshot: AppBootstrapSnapshot = {
    me,
    friends,
    projects,
    bots: createSeedBots(now),
    groups,
    threads,
    messagesByThread,
    needsYou: [{ id: "ny_mgmt_settle", threadId: "thr_grp_ops", threadTitle: "Acme Ops 运营群", actionCardId: "card_mgmt_settle", kind: "permission", botId: "bot_simon", botName: "Simon", summary: "Simon 请求在 Management 小程序写入 11 月 VA 清算结算单（$127,227.80）", createdAt: now - 540_000 }],
    taskLines: [{
      id: "tl_va_nov",
      threadId: "thr_grp_ops",
      title: "11月线下VA账本核对与后台清算",
      status: "waiting_user",
      leadBotId: "bot_simon",
      steps: [
        { id: "st_1", title: "汇总四条 VA 通道原始回单", status: "done", assigneeName: "Mingo" },
        { id: "st_2", title: "全表居中对齐并写入净利与净利率公式", status: "done", assigneeName: "Simon" },
        { id: "st_3", title: "向 Management 后台写入月度结算批次", status: "blocked", assigneeName: "Simon" },
        { id: "st_4", title: "归档 PDF 回执并生成运营周报", status: "pending", assigneeName: "Simon" },
      ],
      subagents: [
        { id: "sub_data_check", role: "数据核对子代理", botId: "bot_mingo", status: "done", summary: "已核对 501 笔流水，各通道金额零误差", startedAt: now - 800_000 },
        { id: "sub_formula_check", role: "公式校验子代理", botId: "bot_simon", status: "running", summary: "正在持续监听 G2:H6 净利与汇总行公式一致性", startedAt: now - 620_000 },
      ],
      updatedAt: now - 540_000,
    }],
    reviewDiffs: [
      { id: "rev_va_sheet", threadId: "thr_grp_ops", docId: "doc_va_sheet", localFilePath: null, targetTitle: "线下VA账本", kind: "sheet", botId: "bot_simon", botName: "Simon", summary: "将数据列统一居中对齐 (align: center)，并将静态净利替换为 =D2-F2 等动态公式", additions: 12, deletions: 12, beforeText: serializeSheetSummary(beforeVaTabs), afterText: serializeSheetSummary(afterVaTabs), status: "pending", createdAt: now - 600_000 },
      { id: "rev_code_guard", threadId: "thr_grp_3pace_dev", docId: null, localFilePath: codeSandbox.filePath, targetTitle: "settlement-guard.ts", kind: "code", botId: "bot_iris", botName: "Iris", summary: "强制要求结算写入附带 ActionCard 授权凭证并限制单批上限 $250,000", additions: 3, deletions: 1, beforeText: codeSandbox.beforeText, afterText: codeSandbox.afterText, status: "pending", createdAt: now - 1_100_000 },
    ],
    artifacts: [
      { id: "art_va_sheet", threadId: "thr_grp_ops", docId: "doc_va_sheet", title: "线下VA账本", kind: "sheet", createdByBotId: "bot_simon", createdByName: "Simon", pinnedAt: now - 600_000 },
      { id: "art_ops_guide", threadId: "thr_grp_ops", docId: "doc_ops_guide", title: "Acme Ops 运营与结算手册", kind: "doc", createdByBotId: null, createdByName: "Demo User", pinnedAt: now - 3_600_000 },
      { id: "art_pitch_slide", threadId: "thr_grp_3pace_dev", docId: "doc_pitch_slide", title: "3pace 产品设计简报", kind: "slide", createdByBotId: "bot_alex", createdByName: "Alex", pinnedAt: now - 1_800_000 },
    ],
    processes: [
      { id: "proc_dev_server", threadId: "thr_grp_3pace_dev", title: "3pace Dev Server :15300", command: "pnpm --filter @3pace/desktop dev", cwd: demoWorkspacePath, pid: 48210, port: 15300, status: "running", logs: ["[VITE] ready in 184 ms -> http://127.0.0.1:15300/", "[SSE] connected to @3pace/server :19300"], startedAt: now - 3_600_000 },
      { id: "proc_fx_watcher", threadId: "thr_grp_ops", title: "Acme Ops 汇率监听脚本", command: "node scripts/fx-usdt-sgd-watch.mjs", cwd: demoWorkspacePath, pid: 48305, port: null, status: "running", logs: ["[UTC+8] SGD/USD=0.7456 spread=4bps", "[UTC+8] IDR/USD=0.0000631 healthy"], startedAt: now - 2_400_000 },
    ],
    docs,
    mountedFolders: [{ id: "fld_3pace", name: "3pace", rootPath: demoWorkspacePath, projectId: "proj_3pace", addedAt: now - 86_400_000 * 5 }],
    ...studio,
  };

  return { snapshot, reviewSheetSnapshots: { rev_va_sheet: beforeVaTabs } };
}
