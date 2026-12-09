import type {
  BuiltinLocale,
  LanguagePackMeta,
  LanguagePackPayload,
  LanguagePackSkillMeta,
} from "./models.ts";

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
  "settings.language_packs": "语言包",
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

export const ZH_TW_STRINGS: Record<string, string> = {
  // Primary navigation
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

  // Dock buttons
  "dock.screen": "共享螢幕",
  "dock.files": "檔案",
  "dock.members": "成員",
  "dock.settings": "設定",
  "dock.tasks": "任務",
  "dock.terminal": "終端機",

  // Screen options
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

  // Terminal
  "terminal.title": "終端機",
  "terminal.reset": "重設工作階段",
  "terminal.placeholder": "輸入指令並按 Enter 執行...",
  "terminal.run": "執行",
  "terminal.send_to_terminal": "傳送至終端機",
  "terminal.agent_active": "Agent 正在終端機執行",

  // Settings & Heartbeat
  "settings.pin_chat": "釘選聊天",
  "settings.heartbeat": "助理定時巡檢",
  "settings.heartbeat_desc": "依固定頻率巡檢收件匣與已連接管道，僅彙整真正需要你處理的事項",
  "settings.language": "介面語言",
  "settings.language_packs": "語言包",
  "settings.install_pack": "安裝語言包",
  "settings.import_pack": "匯入語言包",
  "settings.quiet_hours": "勿擾時段",
  "settings.interval_minutes": "巡檢間隔（分鐘）",
  "settings.include_rules": "優先關注規則",
  "settings.exclude_rules": "降噪過濾規則",
  "settings.general": "一般",

  // Inbox
  "inbox.title": "收件匣",
  "inbox.reminders": "提醒與審核",
  "inbox.mailbox": "訊息信箱",
  "inbox.mark_all_read": "全部標為已讀",
  "inbox.approvals_count": "待處理審核",
  "inbox.feedback_always": "總是提醒",
  "inbox.feedback_less": "減少此類",
  "inbox.run_scan": "立即巡檢",
  "inbox.empty": "暫無待處理訊息",

  // Model Lab
  "modellab.title": "模型實驗室",
  "modellab.leaderboard": "排行榜",
  "modellab.routing": "檔位路由",
  "modellab.arena": "盲測競技場",
  "modellab.prompt_bank": "題庫",
  "modellab.add_contestant": "新增選手",
  "modellab.add_judge": "新增評審",
  "modellab.start": "開始評測",

  // Studio & IM Plugins
  "studio.apps": "應用程式連接",
  "studio.im_plugins": "IM 管道外掛",
  "studio.skills": "技能與規範",
  "studio.install": "安裝",
  "studio.installed": "已安裝",
  "studio.connect": "連接",
  "studio.connected": "已連接",
  "studio.uninstall": "解除安裝",
  "studio.installing": "安裝中...",

  // Common actions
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
};

export const JA_JP_STRINGS: Record<string, string> = {
  // Primary navigation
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

  // Dock buttons
  "dock.screen": "共有画面",
  "dock.files": "ファイル",
  "dock.members": "メンバー",
  "dock.settings": "設定",
  "dock.tasks": "タスク",
  "dock.terminal": "ターミナル",

  // Screen options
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

  // Terminal
  "terminal.title": "ターミナル",
  "terminal.reset": "セッションをリセット",
  "terminal.placeholder": "コマンドを入力して Enter で実行...",
  "terminal.run": "実行",
  "terminal.send_to_terminal": "ターミナルへ送信",
  "terminal.agent_active": "エージェントがターミナルで実行中",

  // Settings & Heartbeat
  "settings.pin_chat": "チャットを固定",
  "settings.heartbeat": "アシスタント定期巡回",
  "settings.heartbeat_desc": "受信トレイと連携チャネルを定期的に確認し、対応が必要な項目だけを要約します",
  "settings.language": "表示言語",
  "settings.language_packs": "言語パック",
  "settings.install_pack": "言語パックをインストール",
  "settings.import_pack": "言語パックを読み込む",
  "settings.quiet_hours": "おやすみ時間帯",
  "settings.interval_minutes": "巡回間隔（分）",
  "settings.include_rules": "優先表示ルール",
  "settings.exclude_rules": "ミュート・削減ルール",
  "settings.general": "一般",

  // Inbox
  "inbox.title": "受信トレイ",
  "inbox.reminders": "リマインダーと承認",
  "inbox.mailbox": "メールボックス",
  "inbox.mark_all_read": "すべて既読にする",
  "inbox.approvals_count": "承認待ち",
  "inbox.feedback_always": "常に通知",
  "inbox.feedback_less": "表示を減らす",
  "inbox.run_scan": "今すぐ巡回",
  "inbox.empty": "未処理のメッセージはありません",

  // Model Lab
  "modellab.title": "モデルラボ",
  "modellab.leaderboard": "ランキング",
  "modellab.routing": "ティアルーティング",
  "modellab.arena": "ブラインドアリーナ",
  "modellab.prompt_bank": "プロンプト集",
  "modellab.add_contestant": "出場モデルを追加",
  "modellab.add_judge": "審査員を追加",
  "modellab.start": "評価を開始",

  // Studio & IM Plugins
  "studio.apps": "連携アプリ",
  "studio.im_plugins": "IM プラグイン",
  "studio.skills": "スキル",
  "studio.install": "インストール",
  "studio.installed": "インストール済み",
  "studio.connect": "接続",
  "studio.connected": "接続済み",
  "studio.uninstall": "アンインストール",
  "studio.installing": "インストール中...",

  // Common actions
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
};

export const KO_KR_STRINGS: Record<string, string> = {
  // Primary navigation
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

  // Dock buttons
  "dock.screen": "공유 화면",
  "dock.files": "파일",
  "dock.members": "멤버",
  "dock.settings": "설정",
  "dock.tasks": "작업",
  "dock.terminal": "터미널",

  // Screen options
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

  // Terminal
  "terminal.title": "터미널",
  "terminal.reset": "세션 초기화",
  "terminal.placeholder": "명령을 입력하고 Enter를 눌러 실행...",
  "terminal.run": "실행",
  "terminal.send_to_terminal": "터미널로 보내기",
  "terminal.agent_active": "에이전트가 터미널에서 실행 중",

  // Settings & Heartbeat
  "settings.pin_chat": "채팅 고정",
  "settings.heartbeat": "어시스턴트 정기 점검",
  "settings.heartbeat_desc": "받은편지함과 연결된 채널을 주기적으로 점검해 꼭 확인이 필요한 항목만 요약합니다",
  "settings.language": "표시 언어",
  "settings.language_packs": "언어 팩",
  "settings.install_pack": "언어 팩 설치",
  "settings.import_pack": "언어 팩 가져오기",
  "settings.quiet_hours": "방해 금지 시간",
  "settings.interval_minutes": "점검 간격(분)",
  "settings.include_rules": "우선 알림 규칙",
  "settings.exclude_rules": "알림 줄이기 규칙",
  "settings.general": "일반",

  // Inbox
  "inbox.title": "받은편지함",
  "inbox.reminders": "알림 및 승인",
  "inbox.mailbox": "메일함",
  "inbox.mark_all_read": "모두 읽음으로 표시",
  "inbox.approvals_count": "승인 대기",
  "inbox.feedback_always": "항상 알림",
  "inbox.feedback_less": "덜 보기",
  "inbox.run_scan": "지금 점검",
  "inbox.empty": "처리할 메시지가 없습니다",

  // Model Lab
  "modellab.title": "모델 랩",
  "modellab.leaderboard": "리더보드",
  "modellab.routing": "티어 라우팅",
  "modellab.arena": "블라인드 아레나",
  "modellab.prompt_bank": "프롬프트 뱅크",
  "modellab.add_contestant": "참가 모델 추가",
  "modellab.add_judge": "심사위원 추가",
  "modellab.start": "평가 시작",

  // Studio & IM Plugins
  "studio.apps": "연결된 앱",
  "studio.im_plugins": "IM 플러그인",
  "studio.skills": "스킬",
  "studio.install": "설치",
  "studio.installed": "설치됨",
  "studio.connect": "연결",
  "studio.connected": "연결됨",
  "studio.uninstall": "제거",
  "studio.installing": "설치 중...",

  // Common actions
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
};

export const ES_ES_STRINGS: Record<string, string> = {
  // Primary navigation
  "nav.messages": "Mensajes",
  "nav.inbox": "Bandeja de entrada",
  "nav.docs": "Documentos",
  "nav.apps": "Aplicaciones",
  "nav.routines": "Rutinas",
  "nav.contacts": "Contactos",
  "nav.modellab": "Laboratorio de modelos",
  "nav.studio": "Complementos",
  "nav.settings": "Ajustes",
  "nav.me": "Yo",

  // Dock buttons
  "dock.screen": "Pantalla",
  "dock.files": "Archivos",
  "dock.members": "Miembros",
  "dock.settings": "Ajustes",
  "dock.tasks": "Tareas",
  "dock.terminal": "Terminal",

  // Screen options
  "screen.cloud_computer": "PC en la nube",
  "screen.sandbox": "Entorno aislado",
  "screen.host_screen": "Pantalla local",
  "screen.miniapp": "Miniaplicación",
  "screen.browser": "Navegador",
  "screen.empty": "No hay pantalla compartida activa",
  "screen.floating": "Flotante",
  "screen.sidebar": "Barra lateral",
  "screen.fullscreen": "Pantalla completa",
  "screen.close": "Cerrar",
  "screen.back_menu": "Volver al menú",

  // Terminal
  "terminal.title": "Terminal",
  "terminal.reset": "Reiniciar sesión",
  "terminal.placeholder": "Escribe un comando y pulsa Intro...",
  "terminal.run": "Ejecutar",
  "terminal.send_to_terminal": "Enviar a la terminal",
  "terminal.agent_active": "Agente activo en la terminal",

  // Settings & Heartbeat
  "settings.pin_chat": "Fijar chat",
  "settings.heartbeat": "Revisión periódica del asistente",
  "settings.heartbeat_desc": "Revisa periódicamente tu bandeja de entrada y canales conectados, mostrando solo lo que requiere tu atención",
  "settings.language": "Idioma",
  "settings.language_packs": "Paquetes de idioma",
  "settings.install_pack": "Instalar paquete",
  "settings.import_pack": "Importar paquete",
  "settings.quiet_hours": "Horas de silencio",
  "settings.interval_minutes": "Intervalo (min)",
  "settings.include_rules": "Mostrar siempre",
  "settings.exclude_rules": "Silenciar / Mostrar menos",
  "settings.general": "General",

  // Inbox
  "inbox.title": "Bandeja de entrada",
  "inbox.reminders": "Recordatorios y aprobaciones",
  "inbox.mailbox": "Buzón",
  "inbox.mark_all_read": "Marcar todo como leído",
  "inbox.approvals_count": "Aprobaciones pendientes",
  "inbox.feedback_always": "Notificar siempre",
  "inbox.feedback_less": "Mostrar menos",
  "inbox.run_scan": "Revisar ahora",
  "inbox.empty": "Todo al día",

  // Model Lab
  "modellab.title": "Laboratorio de modelos",
  "modellab.leaderboard": "Clasificación",
  "modellab.routing": "Enrutamiento por niveles",
  "modellab.arena": "Arena ciega",
  "modellab.prompt_bank": "Banco de prompts",
  "modellab.add_contestant": "Añadir participante",
  "modellab.add_judge": "Añadir juez",
  "modellab.start": "Iniciar evaluación",

  // Studio & IM Plugins
  "studio.apps": "Aplicaciones conectadas",
  "studio.im_plugins": "Complementos de mensajería",
  "studio.skills": "Habilidades",
  "studio.install": "Instalar",
  "studio.installed": "Instalado",
  "studio.connect": "Conectar",
  "studio.connected": "Conectado",
  "studio.uninstall": "Desinstalar",
  "studio.installing": "Instalando...",

  // Common actions
  "common.save": "Guardar",
  "common.cancel": "Cancelar",
  "common.confirm": "Confirmar",
  "common.delete": "Eliminar",
  "common.edit": "Editar",
  "common.search": "Buscar",
  "common.refresh": "Actualizar",
  "common.loading": "Cargando...",
  "common.enabled": "Activado",
  "common.disabled": "Desactivado",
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

export const BUILTIN_SYSTEM_PROMPTS: Record<BuiltinLocale, string> = {
  "en-US":
    "[Workspace Language: English (en-US) — Respond, plan, and summarize in clear, concise English unless the user explicitly writes in another language.]",
  "zh-CN":
    "[工作区语言：简体中文 (zh-CN) — 除非用户明确使用其他语言，否则请使用清晰、简洁的简体中文回复、规划与总结。]",
  "zh-TW":
    "[工作區語言：繁體中文 (zh-TW) — 除非使用者明確使用其他語言，否則請使用清晰、簡潔的繁體中文回覆、規劃與總結。]",
  "ja-JP":
    "[ワークスペース言語：日本語 (ja-JP) — ユーザーが明示的に別の言語で入力した場合を除き、自然で簡潔な日本語で回答・計画・要約を行ってください。]",
  "ko-KR":
    "[워크스페이스 언어: 한국어 (ko-KR) — 사용자가 명시적으로 다른 언어로 작성하지 않는 한, 명확하고 간결한 한국어로 답변, 계획 및 요약을 작성해 주세요.]",
  "es-ES":
    "[Idioma del espacio de trabajo: Español (es-ES) — Responde, planifica y resume en un español claro y conciso, salvo que el usuario escriba explícitamente en otro idioma.]",
};

export const BUILTIN_SKILL_LOCALIZATIONS: Record<
  BuiltinLocale,
  Record<string, LanguagePackSkillMeta>
> = {
  "en-US": Object.fromEntries(
    Object.entries(BUILTIN_SKILL_I18N).map(([id, entry]) => [
      id,
      { name: entry.enName, description: entry.enDesc },
    ]),
  ),
  "zh-CN": Object.fromEntries(
    Object.entries(BUILTIN_SKILL_I18N).map(([id, entry]) => [
      id,
      { name: entry.zhName, description: entry.zhDesc },
    ]),
  ),
  "zh-TW": {
    "builtin-brainstorming": {
      name: "需求釐清與邊界對齊",
      description: "在動手編碼前釐清核心目標、非目標、邊界條件與最小可行方案",
    },
    "builtin-writing-plans": {
      name: "模組化架構規劃",
      description: "將複雜任務拆解為低耦合、可逐步驗證的檔案級執行步驟與邊界契約",
    },
    "builtin-tdd": {
      name: "測試驅動與實證驗收",
      description: "紅-綠-重構閉環：先定邊界斷言，最小實作轉綠，交付前實測拿出真實退出碼證據",
    },
    "builtin-systematic-debugging": {
      name: "系統化根因排錯",
      description: "追蹤真實呼叫鏈與狀態快照定位單一根因，從源頭修復並排查同類隱患",
    },
    "builtin-verification": {
      name: "實證驗收閉環",
      description: "在交付結論前強制執行型別檢查、測試或真實指令拿出一手證據",
    },
    "builtin-code-review": {
      name: "規範與安全審查",
      description: "從型別安全、權限守衛、金鑰脫敏、並發競態與回歸風險五個維度深度審查變更",
    },
    "builtin-frontend-craft": {
      name: "前端介面與互動規範",
      description: "單一資料來源派生檢視、元件解耦、響應式網格秩序、串流效能與無障礙互動",
    },
    "builtin-backend-craft": {
      name: "後端介面與資料一致性",
      description: "入參邊界校驗、SQLite WAL 交易原子性、冪等保護、鑑權守衛與結構化診斷",
    },
    "builtin-mobile-craft": {
      name: "行動端原生體驗與多端適配",
      description: "安全區與觸控熱區、手勢仲裁、弱網/斷線重連、鍵盤避讓與低功耗即時同步",
    },
    "builtin-ui-design-swiss": {
      name: "Swiss 極簡介面與排版規範",
      description: "瑞士單色網格秩序、清晰排版層級、克制色彩系統與高資訊密度下的呼吸留白",
    },
    "builtin-docs-spec": {
      name: "技術文件與結構化規格寫作",
      description: "結論先行、精準術語、架構決策記錄（ADR）、介面契約與可落地驗收清單寫作",
    },
    "builtin-research-ops": {
      name: "深度技術調研與營運分析",
      description: "一手信源交叉核驗、多維方案對比矩陣、量化成本效益分析與營運流程自動化",
    },
    "va-reconciliation": {
      name: "線下 VA 對帳與公式稽核",
      description: "自動對齊跨境 VA 流水表、注入淨利公式並產生差異摘要",
    },
    "iroh-permission-audit": {
      name: "三層權限與 P2P 稽核",
      description: "校驗 BotCallPolicy、ProjectContentPolicy 與檔案共享授權邊界",
    },
    "swiss-slide-composer": {
      name: "瑞士極簡簡報產生器",
      description: "將專案週報或架構文件一鍵排版為單色高對比度 Slide",
    },
    "visual-media": {
      name: "視覺媒體與 Blender 3D 創作",
      description: "Playwright 截圖、影片剪輯、Blender 3D 建模與算圖全流程視覺工作流",
    },
  },
  "ja-JP": {
    "builtin-brainstorming": {
      name: "要件整理とスコープ合意",
      description: "実装前に目的・非対象・境界条件・最小構成を明確化する",
    },
    "builtin-writing-plans": {
      name: "モジュラー設計と実装計画",
      description: "複雑なタスクを疎結合で段階的に検証可能なファイル単位の計画へ分解する",
    },
    "builtin-tdd": {
      name: "テスト駆動開発（TDD）",
      description: "Red-Green-Refactor の循環で失敗テストから始め、実測の終了コードで検証する",
    },
    "builtin-systematic-debugging": {
      name: "体系的ルートコーズ調査",
      description: "呼び出し経路と状態スナップショットから単一の根本原因を特定し再発を防ぐ",
    },
    "builtin-verification": {
      name: "実証ベースの完了検証",
      description: "完了報告前に型チェック・テスト・実コマンドを実行して一次証拠を確認する",
    },
    "builtin-code-review": {
      name: "規約とセキュリティレビュー",
      description: "型安全性・権限ガード・機密マスク・競合状態・回帰リスクの5軸で変更を監査する",
    },
    "builtin-frontend-craft": {
      name: "フロントエンド設計と操作性",
      description: "単一情報源からの派生状態、疎結合コンポーネント、応答グリッド、アクセシビリティを徹底する",
    },
    "builtin-backend-craft": {
      name: "バックエンド API とデータ整合性",
      description: "厳密な入力検証、SQLite WAL 原子トランザクション、冪等性、認可ガードと構造化診断を担保する",
    },
    "builtin-mobile-craft": {
      name: "モバイル最適化とネイティブ体験",
      description: "セーフエリア、タップ領域、ジェスチャー調停、オフライン耐性、低消費電力同期を整える",
    },
    "builtin-ui-design-swiss": {
      name: "スイス流ミニマル UI とタイポグラフィ",
      description: "単色グリッド秩序、明快な文字階層、抑制された配色と余白設計を実現する",
    },
    "builtin-docs-spec": {
      name: "技術ドキュメントと仕様書作成",
      description: "結論ファーストの仕様書、ADR、厳密なインターフェース契約、実行可能な受入基準を作成する",
    },
    "builtin-research-ops": {
      name: "技術調査と運用分析",
      description: "一次情報のクロスチェック、多軸比較マトリクス、費用対効果分析と運用自動化を行う",
    },
    "va-reconciliation": {
      name: "VA 取引照合と数式監査",
      description: "クロスボーダー VA 明細を自動突合し、純利益数式の注入と差異サマリーを生成する",
    },
    "iroh-permission-audit": {
      name: "三層権限と P2P 監査",
      description: "BotCallPolicy・ProjectContentPolicy・ファイル共有権限の境界を検証する",
    },
    "swiss-slide-composer": {
      name: "スイス流ミニマルスライド生成",
      description: "週報や設計資料をモノクロ高コントラストのプレゼン資料へ整形する",
    },
    "visual-media": {
      name: "ビジュアル制作と Blender 3D",
      description: "Playwright キャプチャ、FFmpeg 動画編集、Blender 3D モデリング・レンダリングを一貫実行する",
    },
  },
  "ko-KR": {
    "builtin-brainstorming": {
      name: "요구사항 정리 및 범위 정렬",
      description: "코딩 전 핵심 목표, 제외 범위, 경계 조건 및 최소 실행 설계를 명확히 정의합니다",
    },
    "builtin-writing-plans": {
      name: "모듈식 아키텍처 설계",
      description: "복잡한 작업을 낮은 결합도의 단계별 파일 계획과 명확한 계약으로 분해합니다",
    },
    "builtin-tdd": {
      name: "테스트 주도 개발 (TDD)",
      description: "Red-Green-Refactor 사이클로 실패 테스트부터 작성하고 실제 테스트 실행으로 검증합니다",
    },
    "builtin-systematic-debugging": {
      name: "체계적 근본 원인 디버깅",
      description: "호출 경로와 상태 스냅샷을 추적해 단일 근본 원인을 분리하고 유사 결함을 예방합니다",
    },
    "builtin-verification": {
      name: "실증 기반 완료 검증",
      description: "완료 보고 전 타입 검사, 테스트, 실제 명령 실행으로 1차 증거를 확보합니다",
    },
    "builtin-code-review": {
      name: "표준 및 보안 코드 리뷰",
      description: "타입 안전성, 권한 가드, 시크릿 마스킹, 동시성 경쟁, 회귀 위험 5개 축으로 변경을 검토합니다",
    },
    "builtin-frontend-craft": {
      name: "프론트엔드 UI 및 인터랙션 표준",
      description: "단일 소스 파생 상태, 컴포넌트 분리, 반응형 그리드, 스트리밍 성능 및 접근성을 준수합니다",
    },
    "builtin-backend-craft": {
      name: "백엔드 API 및 데이터 무결성",
      description: "엄격한 입력 검증, SQLite WAL 원자 트랜잭션, 멱등성, 인증 가드 및 구조화 진단을 보장합니다",
    },
    "builtin-mobile-craft": {
      name: "모바일 네이티브 UX 및 적응형 설계",
      description: "세이프 에어리어, 터치 영역, 제스처 중재, 오프라인 복원력, 키보드 회피 및 저전력 동기화를 구현합니다",
    },
    "builtin-ui-design-swiss": {
      name: "스위스 미니멀 UI 및 타이포그래피",
      description: "단색 그리드 질서, 명확한 타이포그래피 위계, 절제된 색상 시스템과 여백 균형을 적용합니다",
    },
    "builtin-docs-spec": {
      name: "기술 문서 및 구조화 명세 작성",
      description: "결론 우선 명세서, ADR, 정확한 인터페이스 계약 및 실행 가능한 인수 체크리스트를 작성합니다",
    },
    "builtin-research-ops": {
      name: "심층 기술 리서치 및 운영 분석",
      description: "1차 출처 교차 검증, 다차원 비교 매트릭스, 비용 편익 분석 및 운영 자동화를 수행합니다",
    },
    "va-reconciliation": {
      name: "VA 원장 대사 및 수식 감사",
      description: "크로스보더 VA 거래 내역을 자동 대조하고 순이익 수식 주입 및 차이 요약을 생성합니다",
    },
    "iroh-permission-audit": {
      name: "3계층 권한 및 P2P 감사",
      description: "BotCallPolicy, ProjectContentPolicy 및 파일 공유 권한 경계를 검증합니다",
    },
    "swiss-slide-composer": {
      name: "스위스 미니멀 슬라이드 생성기",
      description: "주간 보고서나 아키텍처 문서를 고대비 모노크롬 프레젠테이션으로 자동 조판합니다",
    },
    "visual-media": {
      name: "비주얼 미디어 및 Blender 3D 제작",
      description: "Playwright 캡처, FFmpeg 영상 편집, Blender 3D 모델링 및 렌더링 워크플로를 통합 실행합니다",
    },
  },
  "es-ES": {
    "builtin-brainstorming": {
      name: "Alineación de requisitos y alcance",
      description: "Aclara objetivos, exclusiones, casos límite y el diseño mínimo viable antes de escribir código",
    },
    "builtin-writing-plans": {
      name: "Planificación de arquitectura modular",
      description: "Divide tareas complejas en pasos desacoplados por archivo con contratos claros y verificables",
    },
    "builtin-tdd": {
      name: "Desarrollo guiado por pruebas (TDD)",
      description: "Ciclo Rojo-Verde-Refactor: escribe primero aserciones que fallen, implementa lo mínimo y verifica con pruebas reales",
    },
    "builtin-systematic-debugging": {
      name: "Depuración sistemática de causa raíz",
      description: "Rastrea rutas de ejecución y estados reales para aislar la causa raíz y prevenir defectos similares",
    },
    "builtin-verification": {
      name: "Verificación empírica",
      description: "Ejecuta comprobación de tipos, pruebas y comandos reales para obtener evidencia directa antes de dar una tarea por terminada",
    },
    "builtin-code-review": {
      name: "Revisión de estándares y seguridad",
      description: "Audita cambios en seguridad de tipos, control de permisos, protección de secretos, concurrencia y regresiones",
    },
    "builtin-frontend-craft": {
      name: "Artesanía frontend e interacción",
      description: "Estado derivado de una sola fuente, componentes desacoplados, cuadrículas responsivas, fluidez y accesibilidad",
    },
    "builtin-backend-craft": {
      name: "API backend e integridad de datos",
      description: "Validación estricta de entradas, transacciones atómicas SQLite WAL, idempotencia, control de acceso y diagnóstico estructurado",
    },
    "builtin-mobile-craft": {
      name: "Experiencia móvil nativa",
      description: "Áreas seguras, objetivos táctiles, arbitraje de gestos, resiliencia sin conexión y sincronización de bajo consumo",
    },
    "builtin-ui-design-swiss": {
      name: "Diseño UI minimalista suizo y tipografía",
      description: "Orden en cuadrícula monocromática, jerarquía tipográfica clara, acentos contenidos y claridad con alta densidad",
    },
    "builtin-docs-spec": {
      name: "Documentación técnica y especificaciones",
      description: "Especificaciones orientadas a conclusiones, ADR, contratos de interfaz precisos y listas de aceptación accionables",
    },
    "builtin-research-ops": {
      name: "Investigación técnica y análisis operativo",
      description: "Verificación cruzada con fuentes primarias, matrices comparativas, análisis coste-beneficio y automatización operativa",
    },
    "va-reconciliation": {
      name: "Conciliación VA y auditoría de fórmulas",
      description: "Concilia libros VA transfronterizos, inyecta fórmulas de beneficio neto y resume discrepancias",
    },
    "iroh-permission-audit": {
      name: "Auditoría de permisos en tres capas y P2P",
      description: "Verifica BotCallPolicy, ProjectContentPolicy y permisos de archivos compartidos para mantener límites seguros",
    },
    "swiss-slide-composer": {
      name: "Compositor de presentaciones estilo suizo",
      description: "Convierte informes semanales o documentos de arquitectura en presentaciones monocromáticas de alto contraste",
    },
    "visual-media": {
      name: "Medios visuales y estudio Blender 3D",
      description: "Flujo visual completo con capturas Playwright, edición de vídeo FFmpeg y modelado/renderizado 3D en Blender vía MCP",
    },
  },
};

export const BUILTIN_LOCALE_DICTIONARIES: Record<BuiltinLocale, Record<string, string>> = {
  "en-US": EN_US_STRINGS,
  "zh-CN": ZH_CN_STRINGS,
  "zh-TW": ZH_TW_STRINGS,
  "ja-JP": JA_JP_STRINGS,
  "ko-KR": KO_KR_STRINGS,
  "es-ES": ES_ES_STRINGS,
};

export const OFFICIAL_LANGUAGE_PACKS: LanguagePackPayload[] = [
  {
    locale: "en-US",
    name: "English (US)",
    nativeName: "English",
    author: "3pace",
    version: "2.0.0",
    ttsLang: "en-US",
    systemPrompt: BUILTIN_SYSTEM_PROMPTS["en-US"],
    skills: BUILTIN_SKILL_LOCALIZATIONS["en-US"],
    strings: EN_US_STRINGS,
  },
  {
    locale: "zh-CN",
    name: "Simplified Chinese",
    nativeName: "简体中文",
    author: "3pace",
    version: "2.0.0",
    ttsLang: "zh-CN",
    systemPrompt: BUILTIN_SYSTEM_PROMPTS["zh-CN"],
    skills: BUILTIN_SKILL_LOCALIZATIONS["zh-CN"],
    strings: ZH_CN_STRINGS,
  },
  {
    locale: "zh-TW",
    name: "Traditional Chinese",
    nativeName: "繁體中文",
    author: "3pace",
    version: "2.0.0",
    ttsLang: "zh-TW",
    systemPrompt: BUILTIN_SYSTEM_PROMPTS["zh-TW"],
    skills: BUILTIN_SKILL_LOCALIZATIONS["zh-TW"],
    strings: ZH_TW_STRINGS,
  },
  {
    locale: "ja-JP",
    name: "Japanese",
    nativeName: "日本語",
    author: "3pace",
    version: "2.0.0",
    ttsLang: "ja-JP",
    systemPrompt: BUILTIN_SYSTEM_PROMPTS["ja-JP"],
    skills: BUILTIN_SKILL_LOCALIZATIONS["ja-JP"],
    strings: JA_JP_STRINGS,
  },
  {
    locale: "ko-KR",
    name: "Korean",
    nativeName: "한국어",
    author: "3pace",
    version: "2.0.0",
    ttsLang: "ko-KR",
    systemPrompt: BUILTIN_SYSTEM_PROMPTS["ko-KR"],
    skills: BUILTIN_SKILL_LOCALIZATIONS["ko-KR"],
    strings: KO_KR_STRINGS,
  },
  {
    locale: "es-ES",
    name: "Spanish",
    nativeName: "Español",
    author: "3pace",
    version: "2.0.0",
    ttsLang: "es-ES",
    systemPrompt: BUILTIN_SYSTEM_PROMPTS["es-ES"],
    skills: BUILTIN_SKILL_LOCALIZATIONS["es-ES"],
    strings: ES_ES_STRINGS,
  },
];

export const BUILTIN_LANGUAGE_PACKS: LanguagePackMeta[] = OFFICIAL_LANGUAGE_PACKS.map((pack) => ({
  locale: pack.locale,
  name: pack.name,
  nativeName: pack.nativeName,
  builtin: true,
  installed: true,
  author: pack.author,
  version: pack.version,
  entryCount: Object.keys(pack.strings).length,
  ttsLang: pack.ttsLang,
  hasSystemPrompt: Boolean(pack.systemPrompt),
  skillCount: pack.skills ? Object.keys(pack.skills).length : 0,
}));

/**
 * Kept for backward compatibility. All 6 official packs are now bundled and ready by default;
 * non-en-US official packs can be deleted and restored via installStarterLanguagePack.
 */
export const BUILTIN_INSTALLABLE_PACKS: LanguagePackPayload[] = OFFICIAL_LANGUAGE_PACKS.filter(
  (pack) => pack.locale !== "en-US",
);

function resolveBuiltinDict(locale: string): Record<string, string> | undefined {
  const normalized = (locale || "").trim().toLowerCase();
  if (normalized === "en-us" || normalized === "en" || normalized.startsWith("en-")) {
    return EN_US_STRINGS;
  }
  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized === "zh-hant" ||
    normalized.startsWith("zh-hant-")
  ) {
    return ZH_TW_STRINGS;
  }
  if (normalized === "zh-cn" || normalized === "zh-hans" || normalized === "zh" || normalized.startsWith("zh-")) {
    return ZH_CN_STRINGS;
  }
  if (normalized === "ja-jp" || normalized === "ja" || normalized.startsWith("ja-")) {
    return JA_JP_STRINGS;
  }
  if (normalized === "ko-kr" || normalized === "ko" || normalized.startsWith("ko-")) {
    return KO_KR_STRINGS;
  }
  if (normalized === "es-es" || normalized === "es" || normalized.startsWith("es-")) {
    return ES_ES_STRINGS;
  }
  return undefined;
}

/**
 * Resolves a localized UI string with fallback chain:
 * customStrings[key] -> builtinDict(locale)[key] -> EN_US_STRINGS[key] -> ZH_CN_STRINGS[key] -> fallback ?? key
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
  const enVal = EN_US_STRINGS[key];
  if (typeof enVal === "string" && enVal.length > 0) {
    return enVal;
  }
  const zhVal = ZH_CN_STRINGS[key];
  if (typeof zhVal === "string" && zhVal.length > 0) {
    return zhVal;
  }
  return fallback ?? key;
}
