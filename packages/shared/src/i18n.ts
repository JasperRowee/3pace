import type { BuiltinLocale, LanguagePackMeta, LanguagePackPayload } from "./models.ts";

export const ZH_CN_STRINGS: Record<string, string> = {
  // Primary navigation
  "nav.messages": "消息",
  "nav.inbox": "收件箱",
  "nav.docs": "文档",
  "nav.apps": "应用",
  "nav.routines": "日程",
  "nav.contacts": "通讯录",
  "nav.modellab": "模型实验室",
  "nav.studio": "插件",
  "nav.settings": "设置",
  "nav.me": "我的",

  // Dock buttons
  "dock.screen": "共享屏幕",
  "dock.files": "文件",
  "dock.members": "成员",
  "dock.settings": "设置",
  "dock.tasks": "任务",
  "dock.terminal": "终端",

  // Screen options
  "screen.cloud_computer": "云电脑",
  "screen.sandbox": "隔离沙箱",
  "screen.host_screen": "本机屏幕",
  "screen.miniapp": "小程序",
  "screen.browser": "浏览器",
  "screen.empty": "暂未打开共享画面",
  "screen.floating": "浮窗",
  "screen.sidebar": "侧栏",
  "screen.fullscreen": "全屏",
  "screen.close": "关闭",
  "screen.back_menu": "返回画面菜单",

  // Terminal
  "terminal.title": "终端",
  "terminal.reset": "重置会话",
  "terminal.placeholder": "输入命令并按回车执行...",
  "terminal.run": "运行",
  "terminal.send_to_terminal": "发送到终端",
  "terminal.agent_active": "Agent 正在终端执行",

  // Settings & Heartbeat
  "settings.pin_chat": "置顶聊天",
  "settings.heartbeat": "助理定时巡检",
  "settings.heartbeat_desc": "按固定频率巡检收件箱与已连接渠道，仅汇总真正需要你处理的事项",
  "settings.language": "界面语言",
  "settings.language_packs": "语言包插件",
  "settings.install_pack": "安装语言包",
  "settings.import_pack": "导入语言包",
  "settings.quiet_hours": "免打扰时段",
  "settings.interval_minutes": "巡检间隔（分钟）",
  "settings.include_rules": "优先关注规则",
  "settings.exclude_rules": "降噪过滤规则",
  "settings.general": "通用",

  // Inbox
  "inbox.title": "收件箱",
  "inbox.reminders": "提醒与审批",
  "inbox.mailbox": "消息信箱",
  "inbox.mark_all_read": "全部标为已读",
  "inbox.approvals_count": "待处理审批",
  "inbox.feedback_always": "总是提醒",
  "inbox.feedback_less": "减少此类",
  "inbox.run_scan": "立即巡检",
  "inbox.empty": "暂无待处理消息",

  // Model Lab
  "modellab.title": "模型实验室",
  "modellab.leaderboard": "榜单",
  "modellab.routing": "档位路由",
  "modellab.arena": "盲测竞技场",
  "modellab.prompt_bank": "题库",
  "modellab.add_contestant": "添加选手",
  "modellab.add_judge": "添加评委",
  "modellab.start": "开始评测",

  // Studio & IM Plugins
  "studio.apps": "应用连接",
  "studio.im_plugins": "IM 渠道插件",
  "studio.skills": "技能与规范",
  "studio.install": "安装",
  "studio.installed": "已安装",
  "studio.connect": "连接",
  "studio.connected": "已连接",
  "studio.uninstall": "卸载",
  "studio.installing": "安装中...",

  // Common actions
  "common.save": "保存",
  "common.cancel": "取消",
  "common.confirm": "确认",
  "common.delete": "删除",
  "common.edit": "编辑",
  "common.search": "搜索",
  "common.refresh": "刷新",
  "common.loading": "加载中...",
  "common.enabled": "已开启",
  "common.disabled": "已关闭",
};

export const EN_US_STRINGS: Record<string, string> = {
  // Primary navigation
  "nav.messages": "Messages",
  "nav.inbox": "Inbox",
  "nav.docs": "Docs",
  "nav.apps": "Apps",
  "nav.routines": "Routines",
  "nav.contacts": "Contacts",
  "nav.modellab": "Model Lab",
  "nav.studio": "Plugins",
  "nav.settings": "Settings",
  "nav.me": "Me",

  // Dock buttons
  "dock.screen": "Screen",
  "dock.files": "Files",
  "dock.members": "Members",
  "dock.settings": "Settings",
  "dock.tasks": "Tasks",
  "dock.terminal": "Terminal",

  // Screen options
  "screen.cloud_computer": "Cloud Computer",
  "screen.sandbox": "Sandbox",
  "screen.host_screen": "Host Screen",
  "screen.miniapp": "Mini App",
  "screen.browser": "Browser",
  "screen.empty": "No active shared screen",
  "screen.floating": "Floating",
  "screen.sidebar": "Sidebar",
  "screen.fullscreen": "Fullscreen",
  "screen.close": "Close",
  "screen.back_menu": "Back to Menu",

  // Terminal
  "terminal.title": "Terminal",
  "terminal.reset": "Reset Session",
  "terminal.placeholder": "Type a command and press Enter...",
  "terminal.run": "Run",
  "terminal.send_to_terminal": "Send to Terminal",
  "terminal.agent_active": "Agent active in terminal",

  // Settings & Heartbeat
  "settings.pin_chat": "Pin Chat",
  "settings.heartbeat": "Assistant Heartbeat",
  "settings.heartbeat_desc": "Periodically scan your inbox and connected channels, surfacing only what needs your attention",
  "settings.language": "Language",
  "settings.language_packs": "Language Packs",
  "settings.install_pack": "Install Pack",
  "settings.import_pack": "Import Pack",
  "settings.quiet_hours": "Quiet Hours",
  "settings.interval_minutes": "Interval (min)",
  "settings.include_rules": "Always Surface",
  "settings.exclude_rules": "Mute / Show Less",
  "settings.general": "General",

  // Inbox
  "inbox.title": "Inbox",
  "inbox.reminders": "Reminders",
  "inbox.mailbox": "Mailbox",
  "inbox.mark_all_read": "Mark All Read",
  "inbox.approvals_count": "Pending Approvals",
  "inbox.feedback_always": "Always Notify",
  "inbox.feedback_less": "Show Less",
  "inbox.run_scan": "Scan Now",
  "inbox.empty": "All caught up",

  // Model Lab
  "modellab.title": "Model Lab",
  "modellab.leaderboard": "Leaderboard",
  "modellab.routing": "Tier Routing",
  "modellab.arena": "Blind Arena",
  "modellab.prompt_bank": "Prompt Bank",
  "modellab.add_contestant": "Add Contestant",
  "modellab.add_judge": "Add Judge",
  "modellab.start": "Start Run",

  // Studio & IM Plugins
  "studio.apps": "Connected Apps",
  "studio.im_plugins": "IM Plugins",
  "studio.skills": "Skills",
  "studio.install": "Install",
  "studio.installed": "Installed",
  "studio.connect": "Connect",
  "studio.connected": "Connected",
  "studio.uninstall": "Uninstall",
  "studio.installing": "Installing...",

  // Common actions
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.confirm": "Confirm",
  "common.delete": "Delete",
  "common.edit": "Edit",
  "common.search": "Search",
  "common.refresh": "Refresh",
  "common.loading": "Loading...",
  "common.enabled": "Enabled",
  "common.disabled": "Disabled",
};

export interface BuiltinSkillI18nEntry {
  zhName: string;
  enName: string;
  zhDesc: string;
  enDesc: string;
}

export const BUILTIN_SKILL_I18N: Record<string, BuiltinSkillI18nEntry> = {
  "builtin-brainstorming": {
    zhName: "需求澄清与边界对齐",
    enName: "Requirements & Scope Alignment",
    zhDesc: "在动手编码前厘清核心目标、非目标、边界条件与最小可行方案",
    enDesc: "Clarify goals, non-goals, edge cases, and the minimal viable design before writing code",
  },
  "builtin-writing-plans": {
    zhName: "模块化架构规划",
    enName: "Modular Architecture Planning",
    zhDesc: "将复杂任务拆解为低耦合、可逐步验证的文件级执行步骤与边界契约",
    enDesc: "Break complex work into decoupled, step-by-step file plans with clear module contracts",
  },
  "builtin-tdd": {
    zhName: "测试驱动与实证验收",
    enName: "Test-Driven Development",
    zhDesc: "红-绿-重构闭环：先定边界断言，最小实现转绿，交付前实测拿出真实退出码证据",
    enDesc: "Red-Green-Refactor loop: write failing assertions first, implement minimally, and prove with real test runs",
  },
  "builtin-systematic-debugging": {
    zhName: "系统化根因排错",
    enName: "Systematic Root-Cause Debugging",
    zhDesc: "追踪真实调用链与状态快照定位单一根因，从源头修复并排查同类隐患",
    enDesc: "Trace call paths and live state snapshots to isolate the root cause and prevent sibling defects",
  },
  "builtin-verification": {
    zhName: "实证验收闭环",
    enName: "Empirical Verification",
    zhDesc: "在交付结论前强制运行类型检查、测试或真实命令拿出一手证据",
    enDesc: "Run typecheck, tests, and real commands for firsthand exit-code proof before claiming completion",
  },
  "builtin-code-review": {
    zhName: "规范与安全审查",
    enName: "Standards & Security Code Review",
    zhDesc: "从类型安全、权限守卫、密钥脱敏、并发竞态与回归风险五个维度深度审查变更",
    enDesc: "Audit changes across type safety, permission guards, secret redaction, concurrency, and regressions",
  },
  "builtin-frontend-craft": {
    zhName: "前端界面与交互规范",
    enName: "Frontend Craft & Interaction",
    zhDesc: "单一数据源派生视图、组件解耦、响应式网格秩序、流式性能与无障碍交互",
    enDesc: "Single-source derived state, decoupled components, responsive grids, smooth streaming, and accessibility",
  },
  "builtin-backend-craft": {
    zhName: "后端接口与数据一致性",
    enName: "Backend API & Data Integrity",
    zhDesc: "入参边界校验、SQLite WAL 事务原子性、幂等保护、鉴权守卫与结构化诊断",
    enDesc: "Strict input validation, atomic SQLite WAL transactions, idempotency, auth guards, and structured diagnostics",
  },
  "builtin-mobile-craft": {
    zhName: "移动端原生体验与多端适配",
    enName: "Mobile Native Craft",
    zhDesc: "安全区与触控热区、手势仲裁、弱网/断线重连、键盘避让与低功耗实时同步",
    enDesc: "Safe areas, touch targets, gesture arbitration, offline resilience, keyboard avoidance, and low-power sync",
  },
  "builtin-ui-design-swiss": {
    zhName: "Swiss 极简界面与排版规范",
    enName: "Swiss Minimalist UI & Typography",
    zhDesc: "瑞士单色网格秩序、清晰排版层级、克制色彩系统与高信息密度下的呼吸留白",
    enDesc: "Monochrome Swiss grid hierarchy, restrained accent color, crisp typography, and high-density clarity",
  },
  "builtin-docs-spec": {
    zhName: "技术文档与结构化规格写作",
    enName: "Technical Docs & Spec Writing",
    zhDesc: "结论先行、精准术语、架构决策记录（ADR）、接口契约与可落地验收清单写作",
    enDesc: "Conclusion-first specs, ADRs, precise interface contracts, and actionable acceptance checklists",
  },
  "builtin-research-ops": {
    zhName: "深度技术调研与运营分析",
    enName: "Deep Research & Operations Analysis",
    zhDesc: "一手信源交叉核验、多维方案对比矩阵、量化成本效益分析与运营流程自动化",
    enDesc: "Primary-source cross-checking, multi-axis comparison matrices, cost-benefit modeling, and ops automation",
  },
  "va-reconciliation": {
    zhName: "线下VA对账与公式审计",
    enName: "VA Ledger Reconciliation & Formula Audit",
    zhDesc: "自动对齐跨境 VA 流水表、注入净利公式并生成差异摘要",
    enDesc: "Reconcile cross-border VA ledgers, inject net-profit formulas, and summarize discrepancies",
  },
  "iroh-permission-audit": {
    zhName: "三层权限与 P2P 审计",
    enName: "Three-Layer Permission & P2P Audit",
    zhDesc: "校验 BotCallPolicy、ProjectContentPolicy 与文件共享授权边界",
    enDesc: "Verify BotCallPolicy, ProjectContentPolicy, and file-sharing grants so blocks emit ActionCards",
  },
  "swiss-slide-composer": {
    zhName: "瑞士极简简报生成器",
    enName: "Swiss Minimalist Slide Composer",
    zhDesc: "将项目周报或架构文档一键排版为单色高对比度 Slide",
    enDesc: "Turn weekly reports or architecture docs into high-contrast monochrome Swiss presentation decks",
  },
  "visual-media": {
    zhName: "视觉媒体与 Blender 3D 创作",
    enName: "Visual Media & Blender 3D Studio",
    zhDesc: "Playwright 截图、视频剪辑、Blender 3D 建模与渲染全流程视觉工作流",
    enDesc: "End-to-end Playwright captures, FFmpeg video editing, and Blender 3D modeling & rendering via MCP",
  },
};

export const BUILTIN_LOCALE_DICTIONARIES: Record<BuiltinLocale, Record<string, string>> = {
  "zh-CN": ZH_CN_STRINGS,
  "en-US": EN_US_STRINGS,
};

export const BUILTIN_LANGUAGE_PACKS: LanguagePackMeta[] = [
  {
    locale: "zh-CN",
    name: "Simplified Chinese",
    nativeName: "简体中文",
    builtin: true,
    installed: true,
    author: "3pace",
    version: "1.0.0",
    entryCount: Object.keys(ZH_CN_STRINGS).length,
    ttsLang: "zh-CN",
  },
  {
    locale: "en-US",
    name: "English (US)",
    nativeName: "English",
    builtin: true,
    installed: true,
    author: "3pace",
    version: "1.0.0",
    entryCount: Object.keys(EN_US_STRINGS).length,
    ttsLang: "en-US",
  },
];

export const BUILTIN_INSTALLABLE_PACKS: LanguagePackPayload[] = [
  {
    locale: "ja-JP",
    name: "Japanese",
    nativeName: "日本語",
    author: "3pace",
    version: "1.0.0",
    ttsLang: "ja-JP",
    strings: {
      "nav.messages": "メッセージ",
      "nav.inbox": "受信トレイ",
      "nav.docs": "ドキュメント",
      "nav.apps": "アプリ",
      "nav.routines": "ルーティン",
      "nav.contacts": "連絡先",
      "nav.modellab": "モデルラボ",
      "nav.studio": "プラグイン",
      "nav.settings": "設定",
      "nav.me": "マイページ",

      "dock.screen": "共有画面",
      "dock.files": "ファイル",
      "dock.members": "メンバー",
      "dock.settings": "設定",
      "dock.tasks": "タスク",
      "dock.terminal": "ターミナル",

      "screen.cloud_computer": "クラウドPC",
      "screen.sandbox": "サンドボックス",
      "screen.host_screen": "ホスト画面",
      "screen.miniapp": "ミニアプリ",
      "screen.browser": "ブラウザ",
      "screen.empty": "共有画面はまだ開かれていません",
      "screen.floating": "フローティング",
      "screen.sidebar": "サイドバー",
      "screen.fullscreen": "全画面",
      "screen.close": "閉じる",
      "screen.back_menu": "メニューに戻る",

      "terminal.title": "ターミナル",
      "terminal.reset": "セッションをリセット",
      "terminal.placeholder": "コマンドを入力して Enter で実行...",
      "terminal.run": "実行",
      "terminal.send_to_terminal": "ターミナルへ送信",
      "terminal.agent_active": "エージェントがターミナルで実行中",

      "settings.pin_chat": "チャットを固定",
      "settings.heartbeat": "アシスタント定期巡回",
      "settings.heartbeat_desc": "受信トレイと連携チャネルを定期的に確認し、対応が必要な項目だけを要約します",
      "settings.language": "表示言語",
      "settings.language_packs": "言語パックプラグイン",
      "settings.install_pack": "言語パックをインストール",
      "settings.import_pack": "言語パックを読み込む",
      "settings.quiet_hours": "おやすみ時間帯",
      "settings.interval_minutes": "巡回間隔（分）",
      "settings.include_rules": "優先表示ルール",
      "settings.exclude_rules": "ミュート・削減ルール",
      "settings.general": "一般",

      "inbox.title": "受信トレイ",
      "inbox.reminders": "リマインダーと承認",
      "inbox.mailbox": "メールボックス",
      "inbox.mark_all_read": "すべて既読にする",
      "inbox.approvals_count": "承認待ち",
      "inbox.feedback_always": "常に通知",
      "inbox.feedback_less": "表示を減らす",
      "inbox.run_scan": "今すぐ巡回",
      "inbox.empty": "未処理のメッセージはありません",

      "modellab.title": "モデルラボ",
      "modellab.leaderboard": "ランキング",
      "modellab.routing": "ティアルーティング",
      "modellab.arena": "ブラインドアリーナ",
      "modellab.prompt_bank": "プロンプト集",
      "modellab.add_contestant": "出場モデルを追加",
      "modellab.add_judge": "審査員を追加",
      "modellab.start": "評価を開始",

      "studio.apps": "連携アプリ",
      "studio.im_plugins": "IM プラグイン",
      "studio.skills": "スキル",
      "studio.install": "インストール",
      "studio.installed": "インストール済み",
      "studio.connect": "接続",
      "studio.connected": "接続済み",
      "studio.uninstall": "アンインストール",
      "studio.installing": "インストール中...",

      "common.save": "保存",
      "common.cancel": "キャンセル",
      "common.confirm": "確認",
      "common.delete": "削除",
      "common.edit": "編集",
      "common.search": "検索",
      "common.refresh": "更新",
      "common.loading": "読み込み中...",
      "common.enabled": "有効",
      "common.disabled": "無効",
    },
  },
  {
    locale: "ko-KR",
    name: "Korean",
    nativeName: "한국어",
    author: "3pace",
    version: "1.0.0",
    ttsLang: "ko-KR",
    strings: {
      "nav.messages": "메시지",
      "nav.inbox": "받은편지함",
      "nav.docs": "문서",
      "nav.apps": "앱",
      "nav.routines": "루틴",
      "nav.contacts": "연락처",
      "nav.modellab": "모델 랩",
      "nav.studio": "플러그인",
      "nav.settings": "설정",
      "nav.me": "나",

      "dock.screen": "공유 화면",
      "dock.files": "파일",
      "dock.members": "멤버",
      "dock.settings": "설정",
      "dock.tasks": "작업",
      "dock.terminal": "터미널",

      "screen.cloud_computer": "클라우드 PC",
      "screen.sandbox": "샌드박스",
      "screen.host_screen": "호스트 화면",
      "screen.miniapp": "미니 앱",
      "screen.browser": "브라우저",
      "screen.empty": "열린 공유 화면이 없습니다",
      "screen.floating": "플로팅",
      "screen.sidebar": "사이드바",
      "screen.fullscreen": "전체 화면",
      "screen.close": "닫기",
      "screen.back_menu": "메뉴로 돌아가기",

      "terminal.title": "터미널",
      "terminal.reset": "세션 초기화",
      "terminal.placeholder": "명령을 입력하고 Enter를 눌러 실행...",
      "terminal.run": "실행",
      "terminal.send_to_terminal": "터미널로 보내기",
      "terminal.agent_active": "에이전트가 터미널에서 실행 중",

      "settings.pin_chat": "채팅 고정",
      "settings.heartbeat": "어시스턴트 정기 점검",
      "settings.heartbeat_desc": "받은편지함과 연결된 채널을 주기적으로 점검해 꼭 확인이 필요한 항목만 요약합니다",
      "settings.language": "표시 언어",
      "settings.language_packs": "언어 팩 플러그인",
      "settings.install_pack": "언어 팩 설치",
      "settings.import_pack": "언어 팩 가져오기",
      "settings.quiet_hours": "방해 금지 시간",
      "settings.interval_minutes": "점검 간격(분)",
      "settings.include_rules": "우선 알림 규칙",
      "settings.exclude_rules": "알림 줄이기 규칙",
      "settings.general": "일반",

      "inbox.title": "받은편지함",
      "inbox.reminders": "알림 및 승인",
      "inbox.mailbox": "메일함",
      "inbox.mark_all_read": "모두 읽음으로 표시",
      "inbox.approvals_count": "승인 대기",
      "inbox.feedback_always": "항상 알림",
      "inbox.feedback_less": "덜 보기",
      "inbox.run_scan": "지금 점검",
      "inbox.empty": "처리할 메시지가 없습니다",

      "modellab.title": "모델 랩",
      "modellab.leaderboard": "리더보드",
      "modellab.routing": "티어 라우팅",
      "modellab.arena": "블라인드 아레나",
      "modellab.prompt_bank": "프롬프트 뱅크",
      "modellab.add_contestant": "참가 모델 추가",
      "modellab.add_judge": "심사위원 추가",
      "modellab.start": "평가 시작",

      "studio.apps": "연결된 앱",
      "studio.im_plugins": "IM 플러그인",
      "studio.skills": "스킬",
      "studio.install": "설치",
      "studio.installed": "설치됨",
      "studio.connect": "연결",
      "studio.connected": "연결됨",
      "studio.uninstall": "제거",
      "studio.installing": "설치 중...",

      "common.save": "저장",
      "common.cancel": "취소",
      "common.confirm": "확인",
      "common.delete": "삭제",
      "common.edit": "편집",
      "common.search": "검색",
      "common.refresh": "새로고침",
      "common.loading": "불러오는 중...",
      "common.enabled": "사용 중",
      "common.disabled": "사용 안 함",
    },
  },
  {
    locale: "zh-TW",
    name: "Traditional Chinese",
    nativeName: "繁體中文",
    author: "3pace",
    version: "1.0.0",
    ttsLang: "zh-TW",
    strings: {
      "nav.messages": "訊息",
      "nav.inbox": "收件匣",
      "nav.docs": "文件",
      "nav.apps": "應用程式",
      "nav.routines": "排程",
      "nav.contacts": "聯絡人",
      "nav.modellab": "模型實驗室",
      "nav.studio": "插件",
      "nav.settings": "設定",
      "nav.me": "我的",

      "dock.screen": "共享螢幕",
      "dock.files": "檔案",
      "dock.members": "成員",
      "dock.settings": "設定",
      "dock.tasks": "任務",
      "dock.terminal": "終端機",

      "screen.cloud_computer": "雲端電腦",
      "screen.sandbox": "隔離沙箱",
      "screen.host_screen": "本機螢幕",
      "screen.miniapp": "小程式",
      "screen.browser": "瀏覽器",
      "screen.empty": "尚未開啟共享畫面",
      "screen.floating": "浮動視窗",
      "screen.sidebar": "側欄",
      "screen.fullscreen": "全螢幕",
      "screen.close": "關閉",
      "screen.back_menu": "返回畫面選單",

      "terminal.title": "終端機",
      "terminal.reset": "重設工作階段",
      "terminal.placeholder": "輸入指令並按 Enter 執行...",
      "terminal.run": "執行",
      "terminal.send_to_terminal": "傳送至終端機",
      "terminal.agent_active": "Agent 正在終端機執行",

      "settings.pin_chat": "釘選聊天",
      "settings.heartbeat": "助理定時巡檢",
      "settings.heartbeat_desc": "依固定頻率巡檢收件匣與已連接管道，僅彙整真正需要你處理的事項",
      "settings.language": "介面語言",
      "settings.language_packs": "語言包外掛",
      "settings.install_pack": "安裝語言包",
      "settings.import_pack": "匯入語言包",
      "settings.quiet_hours": "勿擾時段",
      "settings.interval_minutes": "巡檢間隔（分鐘）",
      "settings.include_rules": "優先關注規則",
      "settings.exclude_rules": "降噪過濾規則",
      "settings.general": "一般",

      "inbox.title": "收件匣",
      "inbox.reminders": "提醒與審核",
      "inbox.mailbox": "訊息信箱",
      "inbox.mark_all_read": "全部標為已讀",
      "inbox.approvals_count": "待處理審核",
      "inbox.feedback_always": "總是提醒",
      "inbox.feedback_less": "減少此類",
      "inbox.run_scan": "立即巡檢",
      "inbox.empty": "暫無待處理訊息",

      "modellab.title": "模型實驗室",
      "modellab.leaderboard": "排行榜",
      "modellab.routing": "檔位路由",
      "modellab.arena": "盲測競技場",
      "modellab.prompt_bank": "題庫",
      "modellab.add_contestant": "新增選手",
      "modellab.add_judge": "新增評審",
      "modellab.start": "開始評測",

      "studio.apps": "應用程式連接",
      "studio.im_plugins": "IM 管道外掛",
      "studio.skills": "技能與規範",
      "studio.install": "安裝",
      "studio.installed": "已安裝",
      "studio.connect": "連接",
      "studio.connected": "已連接",
      "studio.uninstall": "解除安裝",
      "studio.installing": "安裝中...",

      "common.save": "儲存",
      "common.cancel": "取消",
      "common.confirm": "確認",
      "common.delete": "刪除",
      "common.edit": "編輯",
      "common.search": "搜尋",
      "common.refresh": "重新整理",
      "common.loading": "載入中...",
      "common.enabled": "已開啟",
      "common.disabled": "已關閉",
    },
  },
];

function resolveBuiltinDict(locale: string): Record<string, string> | undefined {
  const normalized = (locale || "").trim().toLowerCase();
  if (normalized === "zh-cn" || normalized === "zh-hans" || normalized === "zh") {
    return ZH_CN_STRINGS;
  }
  if (normalized === "en-us" || normalized === "en" || normalized.startsWith("en-")) {
    return EN_US_STRINGS;
  }
  return undefined;
}

/**
 * Resolves a localized UI string with fallback chain:
 * customStrings[key] -> builtin locale dictionary -> zh-CN -> fallback ?? key
 */
export function translate(
  locale: string,
  key: string,
  customStrings?: Record<string, string>,
  fallback?: string,
): string {
  const customVal = customStrings?.[key];
  if (typeof customVal === "string" && customVal.length > 0) {
    return customVal;
  }
  const builtinDict = resolveBuiltinDict(locale);
  const builtinVal = builtinDict?.[key];
  if (typeof builtinVal === "string" && builtinVal.length > 0) {
    return builtinVal;
  }
  const zhVal = ZH_CN_STRINGS[key];
  if (typeof zhVal === "string" && zhVal.length > 0) {
    return zhVal;
  }
  return fallback ?? key;
}
