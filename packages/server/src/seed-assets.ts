import type { BoardNode, DocItem, SlidePage } from "@3pace/shared";
import { buildVaSheetTabs, serializeSheetSummary } from "./seed-sheets.ts";

export function createSeedDocs(now: number): DocItem[] {
  const vaSheets = buildVaSheetTabs(true);
  const archNodes: BoardNode[] = [
    { id: "node_iroh", kind: "pill", x: 60, y: 120, w: 200, h: 72, label: "iroh P2P 加密直连", sublabel: "Mac 主节点 <-> iPhone / 好友", connectToIds: ["node_perm"] },
    { id: "node_perm", kind: "rect", x: 320, y: 108, w: 230, h: 96, label: "三层权限引擎", sublabel: "Bot调用策略 · 项目内容策略 · 文件授权", connectToIds: ["node_tools", "node_card"] },
    { id: "node_tools", kind: "rect", x: 620, y: 60, w: 220, h: 84, label: "AI-First 统一工具注册表", sublabel: "Sheet / Doc / Board / MiniApp / Repo", connectToIds: ["node_sqlite"] },
    { id: "node_card", kind: "note", x: 620, y: 184, w: 220, h: 84, label: "ActionCard 零死锁网关", sublabel: "拒绝静默 403，聊天内一键审批或登录", connectToIds: ["node_sqlite"] },
    { id: "node_sqlite", kind: "pill", x: 900, y: 120, w: 190, h: 72, label: "本地 SQLite WAL", sublabel: "~/.3pace/3pace.db 原子存储" },
  ];

  const pitchSlides: SlidePage[] = [
    {
      id: "sl_1",
      title: "3pace：个人主权与多人协作合一的工作空间",
      subtitle: "Local-First · P2P Native · AI-First",
      bullets: ["没有复杂的组织租户后台，只有「我 · 好友 · 项目 · 我的 Bot」", "所有资产默认落盘在本地 SQLite WAL，通过 iroh P2P 按需安全协作", "单色瑞士网格视觉秩序，消除传统 SaaS 噪音"],
      notes: "开场强调个人 Mac 即主节点，数据不出本地。",
    },
    {
      id: "sl_2",
      title: "三层权限模型：连成员自己的 Bot 也受项目规范约束",
      subtitle: "零静默 403 · 所有阻断均转化为可交互 ActionCard",
      bullets: ["引擎 1（BotCallPolicy）：保护我的 Mac 与私有记忆不被群友越权调用", "引擎 2（ProjectContentPolicy）：保护项目共享资产，即使成员用自己的 Bot 也必须遵守", "引擎 3（FileAccessGrant）：Google Workspace 式细粒度读写共享"],
      notes: "重点演示 Acme Ops 运营群的结算写入确认卡片。",
    },
    {
      id: "sl_3",
      title: "AI-First 统一工具流与可回滚审阅",
      subtitle: "每一次表格、文档与代码修改都自带 ReviewDiff",
      bullets: ["聊天引用选区胶囊（如 C2:G10）即可让 Simon 居中对齐并补齐公式", "右侧边栏实时跟踪 TaskLine、子代理进度与 Diff 一键回滚", "内置受控小程序容器，默认允许读取、高危写入弹窗确认"],
    },
    {
      id: "sl_4",
      title: "跨设备配对与无感定时巡检",
      subtitle: "Mac 驻留算力 · iPhone 随时审批",
      bullets: ["支持按 Asia/Singapore 等时区运行每日午夜运营日报与净值快照", "遇到登录态失效或越权写入立即投递到「待你处理 (Needs You)」", "支持脱敏导出 Bot、Skill 与工作流配置，自动擦除密钥"],
    },
  ];

  return [
    {
      id: "doc_va_sheet",
      title: "线下VA账本",
      kind: "sheet",
      ownerId: "u_me",
      ownerName: "Demo User",
      projectId: "proj_ops",
      groupId: "grp_ops",
      visibility: "shared",
      grants: [{ id: "grant_va_ops", targetKind: "project", targetId: "proj_ops", targetName: "Acme Ops", access: "write" }],
      content: serializeSheetSummary(vaSheets),
      sheets: vaSheets,
      createdBy: "bot",
      createdByBotId: "bot_simon",
      createdAt: now - 86_400_000 * 3,
      updatedAt: now - 600_000,
    },
    {
      id: "doc_ops_guide",
      title: "Acme Ops 运营与结算手册",
      kind: "doc",
      ownerId: "u_me",
      ownerName: "Demo User",
      projectId: "proj_ops",
      groupId: "grp_ops",
      visibility: "shared",
      grants: [{ id: "grant_ops_guide", targetKind: "project", targetId: "proj_ops", targetName: "Acme Ops", access: "write" }],
      content: "# Acme Ops 运营与结算手册\n\n## 1. 清算日切与时区基准\n- 所有线下 VA 渠道统一以 **新加坡时间 (UTC+8) 00:00** 作为日切锚点。\n- 主通道 T+0 实时核销；次日 00:15 自动拉取对账单。\n\n## 2. 异常处理与后台写入红线\n- 任何针对 `Management` 后台的批量出金、月度结算写入必须经群内 **ActionCard 人工确认**。\n- 账本公式统一由 `Simon` 维护，修改后在右侧 Review Diff 留痕，支持随时一键回滚。",
      createdBy: "person",
      createdByBotId: null,
      createdAt: now - 86_400_000 * 5,
      updatedAt: now - 3_600_000 * 2,
    },
    {
      id: "doc_arch_board",
      title: "3pace P2P 与权限架构图",
      kind: "board",
      ownerId: "u_me",
      ownerName: "Demo User",
      projectId: "proj_3pace",
      groupId: "grp_3pace_dev",
      visibility: "shared",
      grants: [{ id: "grant_arch_3pace", targetKind: "project", targetId: "proj_3pace", targetName: "3pace", access: "write" }],
      content: "iroh P2P -> 三层权限引擎 -> 统一工具注册表 / ActionCard -> SQLite WAL",
      boardNodes: archNodes,
      createdBy: "person",
      createdByBotId: null,
      createdAt: now - 86_400_000 * 4,
      updatedAt: now - 7_200_000,
    },
    {
      id: "doc_pitch_slide",
      title: "3pace 产品设计简报",
      kind: "slide",
      ownerId: "u_me",
      ownerName: "Demo User",
      projectId: "proj_3pace",
      groupId: "grp_3pace_dev",
      visibility: "shared",
      grants: [{ id: "grant_slide_3pace", targetKind: "project", targetId: "proj_3pace", targetName: "3pace", access: "read" }],
      content: "3pace 产品设计简报（共 4 页）",
      slides: pitchSlides,
      createdBy: "bot",
      createdByBotId: "bot_alex",
      createdAt: now - 86_400_000 * 2,
      updatedAt: now - 1_800_000,
    },
  ];
}

export const FX_MINI_APP_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" /><title>汇率换算小工具</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; margin: 0; padding: 20px; background: #fafafa; color: #111; }
    .card { max-width: 360px; background: #fff; border: 1px solid #e5e5e5; border-radius: 10px; padding: 16px; }
    h3 { margin: 0 0 12px; font-size: 14px; }
    label { display: block; font-size: 12px; color: #555; margin-bottom: 4px; }
    input, select { width: 100%; box-sizing: border-box; padding: 8px 10px; border: 1px solid #d4d4d4; border-radius: 6px; font-size: 13px; margin-bottom: 12px; }
    .out { padding: 10px; background: #f4f4f5; border-radius: 6px; font-family: ui-monospace, monospace; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <h3>VA 清算实时折算 (Monochrome)</h3>
    <label>金额</label><input id="amt" type="number" value="10000" />
    <label>币种对</label>
    <select id="pair">
      <option value="0.7456">SGD -> USD (0.7456)</option>
      <option value="1.3412">USD -> SGD (1.3412)</option>
      <option value="0.000063">IDR -> USD (0.000063)</option>
      <option value="0.1285">HKD -> USD (0.1285)</option>
    </select>
    <div class="out" id="res">折算结果: $7,456.00</div>
  </div>
  <script>
    const amt = document.getElementById('amt'), pair = document.getElementById('pair'), res = document.getElementById('res');
    const calc = () => { res.textContent = '折算结果: ' + (Number(amt.value || 0) * Number(pair.value)).toFixed(2); };
    amt.addEventListener('input', calc); pair.addEventListener('change', calc);
  </script>
</body>
</html>`;
