import { proposeFileOpsReview } from "./vault/file-ops-review.ts";
import { isSlideContent } from "@3pace/canvas-core";
import { SLIDE_PROPOSAL_REQUIRED_REASON, applySlideDocOps, parseSlideApplyOpsArgs, slideDeckOf, slideDeckSummary } from "./slide-doc-ops.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SandboxMode } from "../../kernel/src/turn-policy.ts";
import {
  type ActionCardPayload,
  type AppBootstrapSnapshot,
  type Bot,
  type CellAlign,
  type CellFormat,
  type DocItem,
  type DocKind,
  type SlidePage,
  type FileAccessLevel,
  type LiveBrowserActionPayload,
  type LiveBrowserActionType,
  type LiveTaskCardPayload,
  type Message,
  type MessageDocRef,
  type MountedFolder,
  type SheetCell,
  type SheetTab,
  type BoardOp,
  BOARD_CALLER_ID_RE,
  BOARD_OPS_LIMITS,
  canFileAccessManage,
  parseA1Range,
  renderRangeSummary,
  summarizeRange,
  ghostMark,
  liveElements,
  parseBoardOps,
} from "@3pace/shared";
import { resolveAttachmentById, saveUploadedAttachment } from "./attachments.ts";
import {
  ArchiveViewerError,
  type ZipArchiveEntry,
  inferMimeTypeFromPath,
  isTextLikeArchiveEntry,
  isZipArchiveDoc,
  listZipEntriesSync,
  readZipEntryBufferSync,
  resolveDocAttachmentFilePath,
} from "./runtime/archive-viewer.ts";
import {
  generateImage,
  generateVideo,
  listAvailableMediaCapabilities,
} from "./ai/media-gen.ts";
import { dispatchBotToThread, pushMessageToP2pIfRegistered, sanitizeGroupNonMemberMentions } from "./chat-engine.ts";
import { recordDocRefsForActiveRun } from "./ai/runner.ts";
import {
  appendEmailBrandSignature,
  loadAssistantWatchlist,
  upsertAssistantWatchlistItem,
  type AssistantWatchlistCategory,
  type AssistantWatchlistStatus,
} from "./runtime/assistant-watchlist.ts";
import type { StoreHelpers, ThreePaceStore } from "./db.ts";
import { getP2pSyncCoordinator } from "./p2p/sync.ts";
import {
  type PermissionDecision,
  checkBotCallPermission,
  checkFileAccess,
  checkProjectContentPolicy,
  createActionCardAndNeedsYou,
  evaluateBotCustomGuardrails,
  getUserProjectIds,
  makeId,
  resolveGroupApprovalPolicy,
} from "./permissions.ts";
import { createAssignments, spawnWorkers } from "./runtime/assignments.ts";
import { manageAssistantHeartbeat, type ManageHeartbeatInput } from "./runtime/assistant-heartbeat.ts";
import { isImPluginId, listImPlugins, queryImPluginMessages } from "./runtime/im-plugins.ts";
import { commitDesignSpec, createInterviewCardSync } from "./runtime/interview.ts";
import {
  captureLiveBrowserScreenshot,
  dispatchLiveBrowserAction,
  getLiveBrowserRoomUrl,
  getLiveBrowserStatus,
  navigateLiveBrowser,
  validateBrowserUrl,
} from "./runtime/live-browser.ts";
import { classifySensitiveBrowserAction } from "./runtime/browser-sensitive-guard.ts";
import {
  consumeOnceGrant,
  evaluateGate,
  registerL3Card,
} from "./runtime/permission-gate.ts";
import { execRealProcessCommand } from "./runtime/process-runner.ts";
import { wrapWithSeatbelt } from "./runtime/seatbelt-sandbox.ts";
import { resolveActivePermissionProfile } from "./chat/turn-policy.ts";
import {
  getSiteCredential,
  listSiteCredentials,
  normalizeCredentialOrigin,
  redeemCredentialRef,
} from "./runtime/credential-vault.ts";
import { hasConnectedComposioEmailSync } from "./runtime/composio.ts";
import {
  createStoreOtpResolverDeps,
  otpChallengeLedger,
  resolveBoundOtp,
  resolveOtpChallengeSync,
  type OtpChallengeKey,
} from "./runtime/otp-resolver.ts";
import {
  checkFrontDeskToolCall,
  getFrontDeskTurnState,
} from "./chat/front-desk-guard.ts";
import { startThreadLoop } from "./runtime/loop-engine.ts";
import { savePersistentMemory, type SaveMemoryAction, type SaveMemoryScope } from "./runtime/memory-ops.ts";
import { notifyPairedMobiles } from "./runtime/push-notify.ts";
import { createWakeup } from "./runtime/wakeups.ts";
import {
  type DynamicLegoBlockSpec,
  deleteWorkflowNet,
  generateWorkflowNetFromPrompt,
  getWorkflowNet,
  listWorkflowNets,
  resolveOrCreateDynamicWorkflowNet,
  startWorkflowNetRunAsync,
  updateWorkflowNet,
} from "./runtime/workflow-net.ts";
import { MODULAR_LANES_ENVELOPE_KIND } from "./runtime/workflow-lanes-compiler.ts";
import { buildRealWorkflowAgentExecutorForStore } from "./routes-ext.ts";
import { resolveThreadExecutionWorkspace } from "./ai/runner.ts";
import {
  applyBoardOrSlideOp,
  applyDocEdit,
  applyDesignDocOps,
  applyDocOps,
  applyLocalRepoDiff,
  applySheetCenterAndOps,
  designSceneOf,
  designSceneSummary,
  applyMediaDocOps,
  docBlockSummaries,
  editableImageMime,
  imageDocSceneOf,
  isDesignTarget,
  parseDesignApplyOpsArgs,
  mediaEdlSummary,
  mediaProjectSummary,
  parseDocApplyOpsArgs,
  applySheetApplyOps,
  parseSheetApplyOpsArgs,
  boardLiveTopology,
  boardSceneOf,
  parseBoardApplyOpsArgs,
  proposeBoardOps,
  parseMediaApplyOpsArgs,
} from "./tool-doc-ops.ts";
import { attachmentReadPolicy, botRenderActor } from "./runtime/pdf-export-access.ts";
import { openRegularFileSync } from "./runtime/open-regular-file.ts";
import { readCachedPeaks, resolveMediaAssetPath } from "./runtime/media-director.ts";
import { parseMediaContent } from "@3pace/shared";
import { isLegacyWorkbenchPath } from "./legacy-paths.ts";
import { imageDimensionsOf, type ImageSceneSource } from "@3pace/canvas-core";

/**
 * Bitmap source of an editable image file doc (its CURRENT attachment): canonical attachment id resolution only,
 * a bounded header read (no decoding), mime must match the bytes. Null when unreadable.
 */
function imageSourceOfDoc(dataDir: string, doc: DocItem): ImageSceneSource | null {
  const mime = editableImageMime(doc);
  if (!mime || !doc.fileAttachmentId) return null;
  const hit = resolveAttachmentById(dataDir, doc.fileAttachmentId);
  if (!hit) return null;
  let fd: number | null = null;
  try {
    const opened = openRegularFileSync(hit.fullPath); // non-blocking: a FIFO in the attachment store never hangs
    if (!opened) return null;
    fd = opened.fd;
    const buf = Buffer.alloc(512 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const dims = imageDimensionsOf(new Uint8Array(buf.buffer, buf.byteOffset, n));
    if (!dims || dims.mime !== mime) return null;
    return { attachmentId: doc.fileAttachmentId, name: doc.fileName || doc.title || "image", mime: dims.mime, w: dims.w, h: dims.h };
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
import {
  type MiniAppDomCommand,
  emitMiniAppDomCommandSync,
  evaluateMiniAppDomPolicy,
  mapToolNameToMiniAppAction,
} from "./tool-miniapp-ops.ts";
import {
  execOsAppleScript,
  execOsFrontmostApp,
  execOsOpenApp,
  execOsScreenshot,
} from "./tool-os-ops.ts";
import {
  execMacosJxaRun,
  execMacosUiAction,
  execMacosUiTree,
} from "./runtime/macos-hands.ts";
import { renderPdfTemplateAndSend } from "./runtime/pdf-template-render.ts";
import { evaluateDocAccess, requestBotWriteApproval, requestDocApproval, resolveVaultActor, type VaultActor } from "./vault/doc-access.ts";

export { applySheetCenterAndOps } from "./tool-doc-ops.ts";
export {
  generateImage,
  generateVideo,
  listAvailableMediaCapabilities,
} from "./ai/media-gen.ts";
export {
  dispatchMiniAppDomCommand,
  invokeMiniAppDomToolAsync,
  resolveMiniAppDomResult,
} from "./tool-miniapp-ops.ts";

export interface ToolDescriptor {
  name: string;
  category: "docs" | "mini_app" | "project" | "automation" | "studio" | "code" | "os" | "media" | "im" | "browser";
  description: string;
  surface: "doc_write" | "sheet_write" | "mini_app_read" | "mini_app_write" | "read" | "shell" | "os_control" | "browser";
}

export const TOOL_DESCRIPTORS: ToolDescriptor[] = [
  { name: "sheet_ops", category: "docs", description: "表格单元格对齐、公式写入与数值格式修改（自动生成 ReviewDiff）", surface: "sheet_write" },
  {
    name: "sheet_apply_ops",
    category: "docs",
    description:
      "原子写入表格：set_cells（值/公式）、set_format、create_table、add_conditional_format、add_sheet、merge_cells、行列增删、sort_range 等（带 baseVersionId 防过期，自动快照并生成单元格级 ReviewDiff）",
    surface: "sheet_write",
  },
  { name: "doc_edit", category: "docs", description: "文稿 Markdown 编辑与追加（自动生成 ReviewDiff）", surface: "doc_write" },
  {
    name: "doc_apply_ops",
    category: "docs",
    description: "按 blockId 精准增删改文档块（replace / insert_after / delete，带 baseVersionId 防过期，自动快照并生成逐块 ReviewDiff）",
    surface: "doc_write",
  },
  {
    name: "design_apply_ops",
    category: "docs",
    description:
      "按节点 id 结构化读写矢量设计稿（画板 / 矩形 / 椭圆 / 路径 / 文本 / 图片 / 蒙版；create_node / set_props / move / delete_node 等，带 baseVersionId 防过期，原子校验；修改先作为逐节点待审提议，用户接受后才原子写入正式稿并自动快照）",
    surface: "doc_write",
  },
  {
    name: "slide_apply_ops",
    category: "docs",
    description:
      "结构化编辑幻灯片（基于 @3pace/canvas-core）：add_slide / duplicate_slide / delete_slide / move_slide / set_slide_meta（演讲者备注 / 切换 / 背景）/ apply_layout（标题页 / 双栏 / 图文 / 数据 / 总结）/ set_deck（16:9 / 4:3、单色主题）/ generate_outline（按大纲生成整套）/ scene（画布元素 ops）；带 baseVersionId 防过期；修改先作为逐页 / 逐元素待审提议，用户接受后才写入正式稿",
    surface: "doc_write",
  },
  {
    name: "media_apply_ops",
    category: "media",
    description:
      "按 clipId / wordId 精准剪辑媒体时间轴（裁剪 / 分割 / 移动 / 删字即剪 cut_ranges / 字幕轨 / 分镜；宏 auto_cut_silences 去气口、subtitles_from_transcript 生成字幕；带 baseVersionId 防过期，自动快照并生成逐条 ReviewDiff）",
    surface: "doc_write",
  },
  { name: "media_read_project", category: "media", description: "读取媒体工程（轨道 / 片段 / 逐字稿 / 字幕）与 headVersionId，供 media_apply_ops 使用", surface: "read" },
  { name: "board_ops", category: "docs", description: "架构白板节点新增、移动与连线修改", surface: "doc_write" },
  {
    name: "board_apply_ops",
    category: "docs",
    description:
      "白板结构化改动提案（Track 4）：add_node / update_node / move / delete / connect / disconnect / group / ungroup / auto_layout / generate（一句话生成架构图、流程图、思维导图），按 baseVersionId 乐观锁；改动先进入幽灵层由用户逐项落图或拒绝",
    surface: "doc_write",
  },
  { name: "slide_ops", category: "docs", description: "演示简报页面新增与要点编辑", surface: "doc_write" },
  { name: "file_share_grant", category: "docs", description: "Google Workspace 风格文件读写共享授权管理", surface: "doc_write" },
  { name: "mini_app_read", category: "mini_app", description: "读取受控小程序页面摘要（默认放行，未登录时发卡提醒）", surface: "mini_app_read" },
  { name: "mini_app_write_with_card", category: "mini_app", description: "向小程序执行高危写操作（强制经过 ActionCard 审批）", surface: "mini_app_write" },
  { name: "mini_app.read_page", category: "mini_app", description: "读取小程序 WebView 当前页面 DOM 文本与结构（只读默认放行，绝不返回 403）", surface: "mini_app_read" },
  { name: "mini_app.click", category: "mini_app", description: "在小程序 WebView 中点击元素（敏感操作自动弹 ActionCard 审批）", surface: "mini_app_write" },
  { name: "mini_app.type", category: "mini_app", description: "在小程序 WebView 输入框中输入文本（敏感操作自动弹 ActionCard 审批）", surface: "mini_app_write" },
  { name: "mini_app.navigate", category: "mini_app", description: "控制小程序 WebView 导航至目标 URL", surface: "mini_app_read" },
  { name: "mini_app.eval", category: "mini_app", description: "在小程序 WebView 中执行脚本（只读查询放行，变更操作自动弹 ActionCard 审批）", surface: "mini_app_read" },
  { name: "miniapp_read_page", category: "mini_app", description: "读取当前房间已打开小程序（或指定 appId）的页面文本、DOM 结构与共享状态（不抢占用户鼠标）", surface: "mini_app_read" },
  { name: "miniapp_action", category: "mini_app", description: "通过小程序 DOM 通道执行 click / type / navigate / eval 操作（绝不抢占本机键鼠）", surface: "mini_app_write" },
  { name: "project_md_read_write", category: "project", description: "读取或更新项目共享规范 sharedMarkdown", surface: "doc_write" },
  { name: "routine_manage", category: "automation", description: "创建、启停或立即执行定时巡检任务", surface: "doc_write" },
  { name: "skill_share", category: "studio", description: "将已安装的 Skill 卡片分享到群聊或私聊", surface: "read" },
  { name: "local_repo_diff", category: "code", description: "修改挂载目录代码文件并生成可回滚的 ReviewDiff", surface: "shell" },
  { name: "shell_exec", category: "code", description: "在受控工作区沙箱中执行终端命令（受 4 级风险分级与 macOS Seatbelt 约束）", surface: "shell" },
  { name: "os_frontmost_app", category: "os", description: "读取当前 macOS 前台应用名称与活动窗口标题（只读）", surface: "read" },
  { name: "os_screenshot", category: "os", description: "静默截取屏幕快照保存至 ~/.3pace/screenshots/shot-<ts>.png（只读）", surface: "read" },
  { name: "os_open_app", category: "os", description: "唤起或切换 macOS 应用程序（受 allowOsControl 与 ActionCard 保护）", surface: "os_control" },
  { name: "os_applescript", category: "os", description: "执行 macOS AppleScript 系统控制脚本（未始终允许时强制生成 ActionCard）", surface: "os_control" },
  { name: "macos_ui_tree", category: "os", description: "读取 macOS 前台或指定应用的语义无障碍树（AXUIElement）及与上次快照的增量 Diff（只读、零 Computer Use、极省 Token）", surface: "read" },
  { name: "macos_ui_action", category: "os", description: "通过 macOS 无障碍语义定位执行 click/type/press_key/menu_item 操作（受 allowOsControl 与 ActionCard 保护）", surface: "os_control" },
  { name: "macos_jxa_run", category: "os", description: "执行 macOS JXA (JavaScript for Automation) 或 AppleScript 自动化脚本控制 Finder/Mail/Calendar/Notes/Safari（受 allowOsControl 与 ActionCard 保护）", surface: "os_control" },
  { name: "generate_image", category: "media", description: "调用已绑定的多模态模型（OpenAI / Gemini / Grok / 豆包 / GLM / Qwen / 混元 / Fal 等）生成图片并保存到本地附件目录", surface: "read" },
  { name: "generate_video", category: "media", description: "调用已绑定的视频生成模型（Sora / Veo / 豆包 Seedance / MiniMax 海螺 / GLM CogVideoX / Fal 等）生成视频并保存到本地附件目录", surface: "read" },
  { name: "im_read_messages", category: "im", description: "读取已连接的外部 IM 插件消息（支持 telegram / feishu / lark / imessage），支持关键词筛选与条数限制", surface: "read" },
  { name: "schedule_wakeup", category: "automation", description: "注册零 Token 事件驱动唤醒器（支持 on_bot_complete / on_process_exit / on_file_change / after_delay），满足条件时自动唤醒目标成员", surface: "doc_write" },
  { name: "save_memory", category: "project", description: "持久化保存长期记忆（bot_general 通用记忆、bot_private 主人私密记忆、user_profile 用户画像），自动去重", surface: "doc_write" },
  { name: "start_interview_card", category: "project", description: "向用户弹出结构化交互对齐问卷卡（最多 5 个关键决策题及推荐默认值），用于在编码前快速对齐关键决策", surface: "read" },
  { name: "commit_design_spec", category: "docs", description: "将设计规格书（Spec Markdown）落盘为工作区文档并在当前会话发送规格卡片，可选自动唤醒第 2 轮进入编码实施", surface: "doc_write" },
  { name: "browser_status", category: "browser", description: "读取当前房间 Live Browser 状态（URL、标题、标签页、Profile 与分离状态）", surface: "read" },
  { name: "browser_navigate", category: "browser", description: "在房间共享 Live Browser 中导航到指定 http(s) URL（默认后台静默执行不弹窗，仅在需要用户接管或明确要求观看时传 revealScreen: true）", surface: "browser" },
  { name: "browser_screenshot", category: "browser", description: "截取当前房间 Live Browser 页面快照（默认静默，可选 revealScreen: true 展开画面）", surface: "read" },
  { name: "browser_action", category: "browser", description: "在房间共享 Live Browser 中执行交互/标签页/Profile 操作（默认后台静默，可选 revealScreen: true；涉及支付/转账/删除/发布/对外发送/关键设置时会自动暂停并弹出一次性确认卡）", surface: "browser" },
  { name: "browser_fill_credential", category: "browser", description: "使用不透明凭据引用 ID (credRefId) 在房间共享 Live Browser 当前页面中直接填入账号密码（严格校验当前页面精确 origin，绝不向 AI 返回明文密码）", surface: "browser" },
  { name: "browser_click", category: "browser", description: "在真实 Chrome Live Browser 指定坐标 (x, y) 模拟真实鼠标点击", surface: "browser" },
  { name: "browser_type", category: "browser", description: "在真实 Chrome Live Browser 当前焦点输入框中输入文本", surface: "browser" },
  { name: "create_workflow_net", category: "automation", description: "根据自然语言描述生成并保存可视化 Workflow Net 工作流网（支持常驻触发与临时编排 DAG）", surface: "doc_write" },
  { name: "update_workflow_net", category: "automation", description: "按 netId 或 netName 更新已保存 Workflow Net 的名称、描述、节点、连线或模块化阶段配置", surface: "doc_write" },
  { name: "delete_workflow_net", category: "automation", description: "按 netId 或 netName 删除已保存的自定义 Workflow Net（不可删除系统内置模板）", surface: "doc_write" },
  { name: "run_workflow_net", category: "automation", description: "通过 3pace 真实工作流引擎执行已保存或临时乐高编排的 Workflow Net（支持 netId / netName / dynamicBlocks），实时同步任务进度与审批卡", surface: "doc_write" },
  { name: "dispatch_parallel_tasks", category: "automation", description: "无需绑定工作流即可直接并行派发 2–5 个子任务给房间成员 Bot 或子代理执行并追踪任务 ID", surface: "doc_write" },
  { name: "start_blind_review", category: "automation", description: "向 2 个以上房间 Bot 发起独立盲选作答并汇总对比，避免互相干扰", surface: "doc_write" },
  { name: "start_task_loop", category: "automation", description: "在当前会话启动带验收命令与最大轮次保护的持续迭代攻坚循环（Loop）", surface: "doc_write" },
  { name: "contact_member", category: "automation", description: "向房间/工作区内的指定成员 Bot（按 botName 或 botId）发送定向交接或协作提问并记录派单", surface: "doc_write" },
  { name: "manage_heartbeat", category: "automation", description: "查看或管理个人助理主动模式（reactive/balanced/active）、沟通语气偏好、早晚简报时间、关注/忽略规则、免打扰时段、自定义巡检项或触发即时简报", surface: "read" },
  { name: "request_email_send_card", category: "im", description: "生成邮件发送确认卡 (email_send_confirm)，展示收件人、抄送、主题与正文草稿，待用户确认或编辑后再通过 Gmail 发送", surface: "read" },
  { name: "assistant_watchlist_read", category: "automation", description: "读取个人助理持久化待办与新闻/告警去重账本 (assistant-watchlist.json)", surface: "read" },
  { name: "assistant_watchlist_upsert", category: "automation", description: "新增或更新个人助理持久化待办与去重账本条目 (assistant-watchlist.json)", surface: "doc_write" },
  { name: "upsert_skill", category: "automation", description: "在 3pace 中创建或更新自定义 Skill（默认 installed=true，写入后立刻进入全局 Open Skill Toolbox、/slug 菜单并可供所有 Bot 通过 read_skill 调用；禁止覆盖系统内置 Skill）", surface: "doc_write" },
  { name: "request_login_card", category: "mini_app", description: "生成动态安全登录卡 (login_challenge)，支持本机加密记住密码、autoReuse 静默复用已保存账号以及三层邮箱 OTP 验证码解析，凭据绝不写入 SQLite/聊天记录/日志", surface: "read" },
  { name: "render_pdf_template", category: "docs", description: "从 PDF 模板文档（支持多页按 pageName/pageIndex/allPages 选择与 overrides 覆盖字段）渲染矢量 A4 PDF 并可选直接发送到当前会话", surface: "read" },
  { name: "import_local_files_to_docs", category: "docs", description: "批量导入本地文件或文件夹（支持 .pdf/.zip/.docx/.xlsx/.pptx/.md/.txt/.csv/.json，目录最多递归 3 层）到 3pace 文档库（支持自定义分类、自动去重）或挂载目录到工作区", surface: "doc_write" },
  { name: "list_docs", category: "docs", description: "列出或搜索 3pace 工作区文档与表格（支持按 projectId / category / kind / query 过滤）", surface: "read" },
  { name: "read_doc", category: "docs", description: "读取 3pace 文档、表格或 .zip 压缩包内容（支持 docId 或 docTitle 模糊匹配；表格支持按 sheetTab 与 maxRows 切片读取；.zip 文档支持列出内部文件及通过 archiveEntryPath 预览指定条目）", surface: "read" },
  { name: "create_doc", category: "docs", description: "在 3pace 文档库中创建新文档或表格（自动规范化表格行并注册分类，实时同步桌面端/移动端/P2P）", surface: "doc_write" },
  { name: "update_doc", category: "docs", description: "更新 3pace 文档或表格（支持重命名、修改分类、替换或追加正文、以及表格精细操作 upsertSheetTab / updateSheetCells / deleteSheetTab）", surface: "doc_write" },
  { name: "propose_file_ops", category: "docs", description: "提出批量重命名 / 移动方案（只生成待审阅的 file_ops Review，用户逐项接受后才写入）", surface: "read" },
];

export interface ToolInvokeInput {
  tool: string;
  botId?: string;
  callerUserId?: string;
  threadId?: string;
  projectId?: string | null;
  approvedCardId?: string;
  permissionMode?: string;
  signal?: AbortSignal;
  args?: Record<string, unknown>;
  /** Internal flag used by async wrappers to run gate checks without double-dispatching side effects */
  _skipAsyncDispatch?: boolean;
  /**
   * Server-owned (set by the HTTP route from the request origin, never from a body): the request came from an
   * unpaired network peer. Reads with an ACL (boards) are refused for such a caller.
   */
  requestUntrusted?: boolean;
}

export interface ToolInvokeResult {
  ok: boolean;
  status: "executed" | "confirmation_required" | "login_required";
  code: string;
  reason?: string;
  data?: Record<string, unknown>;
  actionCard?: unknown;
  needsYou?: unknown;
}

function resolveThread(snap: AppBootstrapSnapshot, bot: Bot, threadId?: string, projectId?: string | null): string {
  if (threadId && snap.threads.some((t) => t.id === threadId)) return threadId;
  if (projectId) {
    const grpThread = snap.threads.find((t) => t.projectId === projectId && t.kind === "group");
    if (grpThread) return grpThread.id;
  }
  return bot.dmThreadId;
}

type ConsumableActionCard = ActionCardPayload & { consumedAt?: number };

/**
 * Runs an os_control side effect after the one-time approval was already spent in the store draft.
 * A thrown error (osascript failure/timeout) is converted into a failed result instead of propagating,
 * because a throw would roll back the store.mutate draft and silently "un-spend" the approval.
 */
function dispatchAfterApprovalSpent<T extends { ok: boolean; error?: string }>(run: () => T): T | { ok: false; error: string } {
  try {
    return run();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 240) : String(err) };
  }
}

/** Tools whose approvals are bound to the exact reviewed call (caller + target + base version + args). */
const OPERATION_BOUND_TOOLS = new Set(["sheet_apply_ops"]);

/** Identity/routing keys that never change what an operation does and are excluded from its fingerprint. */
const OPERATION_FINGERPRINT_IGNORED_KEYS = new Set(["approvedCardId", "botId", "threadId", "callerUserId"]);

function canonicalizeForFingerprint(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForFingerprint);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalizeForFingerprint(v);
    }
    return out;
  }
  return value;
}

export interface ToolOperationFingerprintContext {
  callerUserId?: string | null;
  threadId?: string | null;
  botId?: string | null;
  target?: string | null;
  browserOrigin?: string | null;
}

function resolveToolOperationTarget(args: Record<string, unknown>, targetDocId?: string | null): string {
  for (const key of ["docId", "appId", "filePath", "path", "targetPath", "relativePath", "netId", "key"] as const) {
    const raw = args[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  if (Array.isArray(args.paths) && args.paths.length > 0) {
    const first = args.paths.find((p): p is string => typeof p === "string" && p.trim().length > 0);
    if (first) return first.trim();
  }
  return targetDocId?.trim() || "";
}

/**
 * Authoritative SHA-256 fingerprint of a tool invocation used for BOTH ActionCard issuance and
 * approval verification. Binds callerUserId, threadId, botId, tool, target, canonicalized args,
 * and authoritative browserOrigin (when applicable).
 */
export function computeToolOperationFingerprint(
  tool: string,
  args: Record<string, unknown> | undefined,
  ctx?: ToolOperationFingerprintContext,
): string {
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (!OPERATION_FINGERPRINT_IGNORED_KEYS.has(k) && v !== undefined) filtered[k] = v;
  }
  if (ctx) {
    const boundCtx: Record<string, unknown> = {
      callerUserId: ctx.callerUserId?.trim() || "",
      threadId: ctx.threadId?.trim() || "",
      botId: ctx.botId?.trim() || "",
      target: ctx.target?.trim() || "",
      ...(ctx.browserOrigin !== undefined ? { browserOrigin: ctx.browserOrigin?.trim() || "" } : {}),
    };
    return createHash("sha256")
      .update(JSON.stringify([tool, boundCtx, canonicalizeForFingerprint(filtered)]))
      .digest("hex");
  }
  return createHash("sha256")
    .update(JSON.stringify([tool, canonicalizeForFingerprint(filtered)]))
    .digest("hex");
}

/** Tools that drive the local Mac and must be evaluated against a real, explicitly identified bot. */
function requiresBoundBotIdentity(tool: string, surface: ToolDescriptor["surface"]): boolean {
  return surface === "os_control" || tool.startsWith("macos_");
}

function isApprovedCardSurfaceCompatible(
  cardSurface: ActionCardPayload["surface"],
  toolSurface: ToolDescriptor["surface"],
): boolean {
  if (toolSurface === "read") return true;
  if (toolSurface === "doc_write" || toolSurface === "sheet_write") {
    return cardSurface === "file_share";
  }
  if (toolSurface === "mini_app_read" || toolSurface === "mini_app_write") {
    return cardSurface === "mini_app";
  }
  if (toolSurface === "shell") return cardSurface === "shell";
  if (toolSurface === "os_control") return cardSurface === "os_control";
  if (toolSurface === "browser") return cardSurface === "browser";
  return false;
}

function toCardResult(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  decision: PermissionDecision,
  bot: Bot,
  threadId: string,
  targetName: string,
  opts?: {
    approvalScope?: "business" | "asset_security";
    requesterUserId?: string | null;
    requesterName?: string | null;
    boundOperation?: ActionCardPayload["boundOperation"];
    sensitiveAction?: ActionCardPayload["sensitiveAction"];
  },
): { result: ToolInvokeResult; createdMessage: Message } {
  const defaultScope: "business" | "asset_security" =
    decision.surface === "os_control" ||
    decision.surface === "mini_app" ||
    decision.surface === "shell" ||
    decision.surface === "browser"
      ? "asset_security"
      : "asset_security";
  const created = createActionCardAndNeedsYou(snap, helpers, {
    threadId,
    bot,
    kind: decision.code === "LOGIN_REQUIRED" ? "login_required" : "permission_confirm",
    surface: decision.surface,
    targetName,
    actionSummary: decision.reason,
    pendingOp: decision.pendingOp,
    approvalScope: opts?.approvalScope ?? defaultScope,
    requesterUserId: opts?.requesterUserId ?? decision.pendingOp?.callerUserId ?? null,
    requesterName: opts?.requesterName ?? null,
    ...(opts?.boundOperation ? { boundOperation: opts.boundOperation } : {}),
  });
  if (opts?.sensitiveAction) {
    created.card.sensitiveAction = opts.sensitiveAction;
    if (created.message.actionCard) {
      created.message.actionCard.sensitiveAction = opts.sensitiveAction;
    }
  }
  return {
    createdMessage: created.message,
    result: {
      ok: false,
      status: decision.code === "LOGIN_REQUIRED" ? "login_required" : "confirmation_required",
      code: decision.code,
      reason: decision.reason,
      actionCard: created.card,
      needsYou: created.needsYou,
    },
  };
}

export interface CreateEmailSendCardInput {
  threadId?: string;
  botId?: string;
  to: string;
  cc?: string;
  subject?: string;
  body?: string;
  attachments?: string[];
  accountId?: string;
  /** Optional sender mailbox address (e.g. support@example.com) for email signature */
  from?: string;
  /** Internal-only AI judgement reason shown on the approval card — NEVER sent in the customer email body */
  reason?: string;
  /** Optional Gmail threadId to reply within the same thread */
  replyToThreadId?: string;
  targetName?: string;
  actionSummary?: string;
}

export function createEmailSendConfirmCard(
  store: ThreePaceStore,
  input: CreateEmailSendCardInput,
): { ok: true; card: ActionCardPayload; message: Message; needsYou: import("@3pace/shared").NeedsYouItem; threadId: string } | { ok: false; error: string } {
  const to = typeof input.to === "string" ? input.to.trim() : "";
  if (!to) {
    return { ok: false, error: "收件人 (to) 不能为空" };
  }
  const cc = typeof input.cc === "string" && input.cc.trim() ? input.cc.trim() : undefined;
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  const rawBody = typeof input.body === "string" ? input.body : "";
  const attachments = Array.isArray(input.attachments)
    ? input.attachments.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
    : undefined;
  const accountId = typeof input.accountId === "string" && input.accountId.trim() ? input.accountId.trim() : undefined;
  const fromHint = typeof input.from === "string" && input.from.trim() ? input.from.trim() : accountId;
  const body = appendEmailBrandSignature(rawBody, fromHint);
  const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason.trim() : undefined;
  const replyToThreadId =
    typeof input.replyToThreadId === "string" && input.replyToThreadId.trim()
      ? input.replyToThreadId.trim()
      : undefined;

  let createdP2p: { threadId: string; message: Message } | null = null;
  const created = store.mutate("email_send_card_created", (snap, helpers) => {
    const bot =
      (input.botId ? snap.bots.find((b) => b.id === input.botId) : null) ??
      (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
      snap.bots[0] ??
      null;
    const effectiveThreadId = bot
      ? resolveThread(snap, bot, input.threadId)
      : (input.threadId?.trim() || snap.threads[0]?.id || "thr_assistant");
    const thread = snap.threads.find((t) => t.id === effectiveThreadId) ?? snap.threads[0];
    const finalThreadId = thread?.id ?? effectiveThreadId;
    const botId = bot?.id ?? (input.botId?.trim() || "bot_assistant");
    const botName = bot?.name ?? "个人助理";
    const now = Date.now();
    const cardId = makeId("card");
    const targetName =
      (typeof input.targetName === "string" && input.targetName.trim()) ||
      `Gmail · ${to}`;
    const actionSummary =
      (typeof input.actionSummary === "string" && input.actionSummary.trim()) ||
      `请求发送邮件至 ${to}${subject ? `：${subject}` : ""}`;

    const card: ActionCardPayload = {
      id: cardId,
      kind: "email_send_confirm",
      status: "pending",
      botId,
      botName,
      surface: "mini_app",
      targetName,
      actionSummary,
      emailDraft: {
        to,
        ...(cc ? { cc } : {}),
        subject,
        body,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(accountId ? { accountId } : {}),
        ...(reason ? { reason } : {}),
        ...(replyToThreadId ? { replyToThreadId } : {}),
      },
      approvalScope: "asset_security",
      requesterUserId: snap.me.id,
      requesterName: snap.me.name || null,
    };

    if (thread) {
      thread.hidden = false;
      thread.lastMessagePreview = actionSummary.slice(0, 120);
      thread.lastMessageAt = now;
    }

    const message: Message = {
      id: makeId("msg"),
      threadId: finalThreadId,
      role: "bot",
      senderBotId: botId,
      senderName: botName,
      kind: "action_card",
      text: actionSummary,
      actionCard: card,
      createdAt: now,
    };
    (snap.messagesByThread[finalThreadId] ??= []).push(message);
    helpers.emitMessage(message);

    const needsYou: import("@3pace/shared").NeedsYouItem = {
      id: makeId("ny"),
      threadId: finalThreadId,
      threadTitle: thread?.title ?? botName,
      actionCardId: cardId,
      kind: "permission",
      botId,
      botName,
      summary: actionSummary,
      createdAt: now,
    };
    snap.needsYou.unshift(needsYou);
    createdP2p = { threadId: finalThreadId, message };
    return { card, message, needsYou, threadId: finalThreadId };
  });

  if (!created) {
    return { ok: false, error: "未找到可用 Bot 或会话" };
  }
  if (createdP2p) {
    pushMessageToP2pIfRegistered(store, (createdP2p as { threadId: string; message: Message }).threadId, (createdP2p as { threadId: string; message: Message }).message);
  }
  void notifyPairedMobiles({ kind: "approval", threadId: created.threadId }, { baseDir: store.dataDir }).catch(() => {});
  return { ok: true, ...created };
}

export type LoginChallengeField = NonNullable<ActionCardPayload["loginChallenge"]>["fields"][number];

export interface CreateLoginChallengeCardInput {
  threadId?: string;
  botId?: string;
  appId?: string;
  siteName: string;
  url: string;
  fields?: LoginChallengeField[];
  canFetchEmailOtp?: boolean;
  emailHint?: string;
  actionSummary?: string;
  rememberable?: boolean;
  otpMode?: "credentials" | "otp_permission" | "otp_manual";
  otpSourceHint?: string;
}

const ALLOWED_LOGIN_FIELD_KINDS = new Set<LoginChallengeField["kind"]>(["email", "username", "password", "otp", "text"]);

function sanitizeLoginFields(raw?: LoginChallengeField[]): LoginChallengeField[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [
      { name: "email", label: "账号 / 邮箱", kind: "email", required: true },
      { name: "password", label: "密码", kind: "password", required: true },
    ];
  }
  const out: LoginChallengeField[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const name = typeof item.name === "string" ? item.name.trim().slice(0, 64) : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const kind: LoginChallengeField["kind"] = ALLOWED_LOGIN_FIELD_KINDS.has(item.kind) ? item.kind : "text";
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 64) : name;
    out.push({
      name,
      label,
      kind,
      ...(typeof item.required === "boolean" ? { required: item.required } : {}),
      ...(typeof item.placeholder === "string" && item.placeholder.trim()
        ? { placeholder: item.placeholder.trim().slice(0, 120) }
        : {}),
    });
  }
  return out.length > 0
    ? out
    : [
        { name: "email", label: "账号 / 邮箱", kind: "email", required: true },
        { name: "password", label: "密码", kind: "password", required: true },
      ];
}

export function createLoginChallengeCard(
  store: ThreePaceStore,
  input: CreateLoginChallengeCardInput,
): { ok: true; card: ActionCardPayload; message: Message; needsYou: import("@3pace/shared").NeedsYouItem; threadId: string } | { ok: false; error: string } {
  const siteName = typeof input.siteName === "string" ? input.siteName.trim() : "";
  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (!siteName && !url) {
    return { ok: false, error: "需要提供 siteName 或 url" };
  }
  const effectiveSiteName = siteName || url;
  const fields = sanitizeLoginFields(input.fields);
  const appId = typeof input.appId === "string" && input.appId.trim() ? input.appId.trim() : undefined;
  const emailHint = typeof input.emailHint === "string" && input.emailHint.trim() ? input.emailHint.trim() : undefined;
  const canFetchEmailOtp = Boolean(input.canFetchEmailOtp);
  const rememberable = input.rememberable !== false;
  const otpMode =
    input.otpMode === "otp_permission" || input.otpMode === "otp_manual" || input.otpMode === "credentials"
      ? input.otpMode
      : undefined;
  const otpSourceHint =
    typeof input.otpSourceHint === "string" && input.otpSourceHint.trim()
      ? input.otpSourceHint.trim()
      : undefined;
  const normalizedOrigin = normalizeCredentialOrigin(url || effectiveSiteName);
  let savedCredential: { username?: string; savedAt: number } | null = null;
  if (normalizedOrigin) {
    try {
      const matched = listSiteCredentials(store.dataDir).find((c) => c.origin === normalizedOrigin);
      if (matched) {
        savedCredential = {
          ...(matched.username ? { username: matched.username } : {}),
          savedAt: matched.savedAt,
        };
      }
    } catch {
      savedCredential = null;
    }
  }

  let createdP2p: { threadId: string; message: Message } | null = null;
  const created = store.mutate("login_challenge_card_created", (snap, helpers) => {
    const bot =
      (input.botId ? snap.bots.find((b) => b.id === input.botId) : null) ??
      (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
      snap.bots[0] ??
      null;
    const effectiveThreadId = bot
      ? resolveThread(snap, bot, input.threadId)
      : (input.threadId?.trim() || snap.threads[0]?.id || "thr_assistant");
    const thread = snap.threads.find((t) => t.id === effectiveThreadId) ?? snap.threads[0];
    const finalThreadId = thread?.id ?? effectiveThreadId;
    const botId = bot?.id ?? (input.botId?.trim() || "bot_assistant");
    const botName = bot?.name ?? "个人助理";
    const now = Date.now();
    const cardId = makeId("card");
    const actionSummary =
      (typeof input.actionSummary === "string" && input.actionSummary.trim()) ||
      `需要登录「${effectiveSiteName}」以继续操作（凭据仅在内存中提交，不写入聊天记录或数据库）`;

    const card: ActionCardPayload = {
      id: cardId,
      kind: "login_challenge",
      status: "pending",
      botId,
      botName,
      surface: appId ? "mini_app" : "browser",
      targetName: effectiveSiteName,
      actionSummary,
      loginChallenge: {
        ...(appId ? { appId } : {}),
        siteName: effectiveSiteName,
        url,
        fields,
        ...(canFetchEmailOtp ? { canFetchEmailOtp: true } : {}),
        ...(emailHint ? { emailHint } : {}),
        rememberable,
        savedCredential,
        ...(otpMode ? { otpMode } : {}),
        ...(otpSourceHint ? { otpSourceHint } : {}),
      },
      approvalScope: "asset_security",
      requesterUserId: snap.me.id,
      requesterName: snap.me.name || null,
    };

    if (thread) {
      thread.hidden = false;
      thread.lastMessagePreview = actionSummary.slice(0, 120);
      thread.lastMessageAt = now;
    }

    const message: Message = {
      id: makeId("msg"),
      threadId: finalThreadId,
      role: "bot",
      senderBotId: botId,
      senderName: botName,
      kind: "action_card",
      text: actionSummary,
      actionCard: card,
      createdAt: now,
    };
    (snap.messagesByThread[finalThreadId] ??= []).push(message);
    helpers.emitMessage(message);

    const needsYou: import("@3pace/shared").NeedsYouItem = {
      id: makeId("ny"),
      threadId: finalThreadId,
      threadTitle: thread?.title ?? botName,
      actionCardId: cardId,
      kind: "login",
      botId,
      botName,
      summary: actionSummary,
      createdAt: now,
    };
    snap.needsYou.unshift(needsYou);
    createdP2p = { threadId: finalThreadId, message };
    return { card, message, needsYou, threadId: finalThreadId };
  });

  if (!created) {
    return { ok: false, error: "未找到可用 Bot 或会话" };
  }
  if (createdP2p) {
    pushMessageToP2pIfRegistered(store, (createdP2p as { threadId: string; message: Message }).threadId, (createdP2p as { threadId: string; message: Message }).message);
  }
  void notifyPairedMobiles({ kind: "approval", threadId: created.threadId }, { baseDir: store.dataDir }).catch(() => {});
  return { ok: true, ...created };
}

/**
 * Single-bubble anchor lookup: find an existing active/recent task_card or streaming/empty bot placeholder
 * from the same bot in `threadId` so workflow_progress / schedule_wakeup / worker spawns upgrade in place
 * instead of pushing a 2nd or 3rd bubble.
 */
export function findActiveBubbleAnchorMessage(
  snap: AppBootstrapSnapshot,
  threadId: string,
  botId: string | null | undefined,
  opts?: { preferredCardMessageId?: string | null; preferredTaskLineId?: string | null },
): Message | undefined {
  const msgs = snap.messagesByThread[threadId] ?? [];
  if (msgs.length === 0) return undefined;
  if (opts?.preferredCardMessageId) {
    const byId = msgs.find((m) => m.id === opts.preferredCardMessageId);
    if (byId) return byId;
  }
  if (opts?.preferredTaskLineId) {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (m?.liveTaskCard?.taskLineId === opts.preferredTaskLineId) return m;
    }
  }
  const activeTl = (snap.taskLines ?? []).find(
    (t) =>
      t.threadId === threadId &&
      (!botId || t.leadBotId === botId) &&
      (t.status === "running" || t.status === "waiting_user") &&
      Boolean(t.cardMessageId),
  );
  if (activeTl?.cardMessageId) {
    const byTlCard = msgs.find((m) => m.id === activeTl.cardMessageId);
    if (byTlCard) return byTlCard;
  }
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i] as (Message & { streaming?: boolean }) | undefined;
    if (!m || m.role !== "bot") continue;
    if (botId && m.senderBotId !== botId) continue;
    if (m.liveTaskCard?.phase === "running" || m.liveTaskCard?.phase === "dispatching") {
      return m;
    }
    if (m.streaming === true || (m.kind === "text" && !m.text?.trim())) {
      return m;
    }
  }
  return undefined;
}

const EARLY_MUTATING_TOOLS = new Set([
  "assistant_watchlist_upsert",
  "upsert_skill",
  "import_local_files_to_docs",
  "create_doc",
  "update_doc",
  "schedule_wakeup",
  "save_memory",
  "create_workflow_net",
  "update_workflow_net",
  "delete_workflow_net",
  "run_workflow_net",
  "dispatch_parallel_tasks",
  "start_blind_review",
  "start_task_loop",
  "contact_member",
  "commit_design_spec",
  "browser_fill_credential",
]);

function evaluateEarlyMutatingToolGate(
  store: ThreePaceStore,
  input: ToolInvokeInput,
): ToolInvokeResult | null {
  const descriptor = TOOL_DESCRIPTORS.find((d) => d.name === input.tool);
  if (!descriptor) return null;

  let p2pToPush: { threadId: string; message: Message } | null = null;
  const blocked = store.mutate<ToolInvokeResult | null>(`tool_early_gate:${input.tool}`, (snap, helpers) => {
    const args = input.args ?? {};
    const callerUserId = input.callerUserId || snap.me.id;
    const bot: Bot =
      snap.bots.find((b) => b.id === input.botId) ??
      snap.bots[0] ?? {
        id: input.botId || "bot_system",
        name: "系统助手",
        title: "工作区守卫",
        ownerId: snap.me.id,
        ownerName: snap.me.name || "Owner",
        ownerDeviceName: snap.me.deviceName || "Mac",
        engine: "claude",
        model: "claude-opus-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: true,
          allowOsControl: true,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        currentActivity: null,
        dmThreadId: `thr_${input.botId || "bot_system"}`,
        createdAt: Date.now(),
      };
    const docId = typeof args.docId === "string" && args.docId.trim() ? args.docId.trim() : undefined;
    const targetDoc = docId ? snap.docs.find((d) => d.id === docId) : undefined;
    const projectId =
      input.projectId ?? targetDoc?.projectId ?? (typeof args.projectId === "string" ? args.projectId : null);
    const threadId = resolveThread(snap, bot, input.threadId, projectId);
    const threadObj = snap.threads.find((t) => t.id === threadId);
    const threadGroup =
      threadObj?.kind === "group"
        ? snap.groups.find((g) => g.id === threadObj.targetId || g.threadId === threadObj.id)
        : undefined;

    const operationTarget = resolveToolOperationTarget(args, targetDoc?.id ?? null);
    const authoritativeFingerprint = computeToolOperationFingerprint(input.tool, args, {
      callerUserId,
      threadId,
      botId: bot.id,
      target: operationTarget,
    });
    const boundOperation: ActionCardPayload["boundOperation"] = {
      tool: input.tool,
      fingerprint: authoritativeFingerprint,
    };

    const isOwnerBot = callerUserId === bot.ownerId;
    const gateProfile = resolveActivePermissionProfile({
      threadId,
      botId: bot.id,
      explicitMode: input.permissionMode ?? null,
      roomDefaultMode: threadGroup?.approvalPolicy === "auto_internal" ? "auto_internal" : null,
    });
    const gateDecision = evaluateGate({
      botId: bot.id,
      callerUserId,
      threadId,
      tool: input.tool,
      args,
      surface: descriptor.surface,
      profile: gateProfile,
      isOwnerBot,
      signal: input.signal,
      target: operationTarget,
      fingerprint: authoritativeFingerprint,
    });

    if (gateDecision.verdict === "allow") {
      return null;
    }

    if (gateDecision.verdict === "deny") {
      return {
        ok: false,
        status: "confirmation_required",
        code: "PERMISSION_TIER_DENIED",
        reason: `当前权限档位（${gateProfile.preset} / ${gateProfile.sandbox}）拒绝执行 ${gateDecision.tier} 级操作「${input.tool}」。`,
        data: {
          tier: gateDecision.tier,
          fingerprint: authoritativeFingerprint,
          ...(gateDecision.enforcement ? { enforcement: gateDecision.enforcement } : {}),
        },
      };
    }

    let approvedCard: ConsumableActionCard | undefined;
    if (input.approvedCardId) {
      for (const msgs of Object.values(snap.messagesByThread)) {
        const foundMsg = msgs.find((m) => m.actionCard?.id === input.approvedCardId);
        if (!foundMsg?.actionCard) continue;
        const candidate = foundMsg.actionCard as ConsumableActionCard;
        const statusOk =
          gateDecision.tier === "L3"
            ? candidate.status === "approved_once"
            : candidate.status === "approved_once" ||
              candidate.status === "approved_session" ||
              candidate.status === "approved_always";
        const notConsumed = candidate.status !== "approved_once" || !candidate.consumedAt;
        const botMatches = !input.botId || candidate.botId === bot.id;
        const threadMatches = !input.threadId || foundMsg.threadId === threadId;
        const surfaceMatches = isApprovedCardSurfaceCompatible(candidate.surface, descriptor.surface);
        const callerMatches = !candidate.requesterUserId || candidate.requesterUserId === callerUserId;
        const operationMatches = Boolean(
          candidate.boundOperation &&
            candidate.boundOperation.tool === input.tool &&
            candidate.boundOperation.fingerprint === authoritativeFingerprint,
        );
        if (statusOk && notConsumed && botMatches && threadMatches && surfaceMatches && callerMatches && operationMatches) {
          approvedCard = candidate;
        }
        break;
      }
    }

    if (approvedCard) {
      if (approvedCard.status === "approved_once" && !approvedCard.consumedAt) {
        approvedCard.consumedAt = Date.now();
      }
      return null;
    }

    if (consumeOnceGrant(authoritativeFingerprint)) {
      return null;
    }

    const gateSurface: ActionCardPayload["surface"] =
      descriptor.surface === "shell"
        ? "shell"
        : descriptor.surface === "os_control"
          ? "os_control"
          : descriptor.surface === "browser"
            ? "browser"
            : descriptor.surface === "doc_write" || descriptor.surface === "sheet_write"
              ? "file_share"
              : "mini_app";
    const reason =
      gateDecision.tier === "L3"
        ? `高危操作（L3）「${input.tool}」需要人工逐次确认（不可自动放行）。`
        : `当前权限策略（${gateProfile.preset}）要求执行 ${gateDecision.tier} 级操作「${input.tool}」前经人工确认。`;
    const built = toCardResult(
      snap,
      helpers,
      {
        allowed: false,
        requiresConfirmation: true,
        code: "BOT_CALL_POLICY",
        surface: gateSurface,
        reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: descriptor.surface,
          summary: reason,
        },
      },
      bot,
      threadId,
      targetDoc?.title ?? bot.name,
      {
        approvalScope: gateDecision.scope,
        requesterUserId: callerUserId,
        boundOperation,
      },
    );
    if (gateDecision.tier === "L3" && built.createdMessage.actionCard?.id) {
      registerL3Card(built.createdMessage.actionCard.id);
    }
    p2pToPush = { threadId: built.createdMessage.threadId, message: structuredClone(built.createdMessage) };
    return built.result;
  });

  if (p2pToPush) {
    const msgPush = p2pToPush as { threadId: string; message: Message };
    pushMessageToP2pIfRegistered(store, msgPush.threadId, msgPush.message);
  }
  return blocked;
}

export function invokeRegisteredTool(store: ThreePaceStore, input: ToolInvokeInput): ToolInvokeResult {
  const fdThreadId =
    (typeof input.threadId === "string" && input.threadId.trim()) ||
    (typeof input.args?.threadId === "string" && input.args.threadId.trim()) ||
    "";
  const fdBotId =
    (typeof input.botId === "string" && input.botId.trim()) ||
    (typeof input.args?.botId === "string" && input.args.botId.trim()) ||
    "";
  if (fdThreadId && fdBotId && getFrontDeskTurnState(fdThreadId, fdBotId)) {
    const fdVerdict = checkFrontDeskToolCall(fdThreadId, fdBotId, input.tool);
    if (!fdVerdict.allow) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "FRONT_DESK_HEAVY_TOOL_BLOCKED",
        reason: `Front-desk turn cannot execute tool "${input.tool}" (${fdVerdict.reason}). Reply briefly to the user and dispatch heavy work to a background worker instead.`,
      };
    }
  }

  if (EARLY_MUTATING_TOOLS.has(input.tool)) {
    const earlyBlocked = evaluateEarlyMutatingToolGate(store, input);
    if (earlyBlocked) return earlyBlocked;
  }

  if (input.tool === "request_email_send_card") {
    const args = input.args ?? {};
    const res = createEmailSendConfirmCard(store, {
      threadId: typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : input.threadId,
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
      to: typeof args.to === "string" ? args.to : "",
      cc: typeof args.cc === "string" ? args.cc : undefined,
      subject: typeof args.subject === "string" ? args.subject : "",
      body: typeof args.body === "string" ? args.body : "",
      attachments: Array.isArray(args.attachments) ? (args.attachments as string[]) : undefined,
      accountId: typeof args.accountId === "string" ? args.accountId : undefined,
      from: typeof args.from === "string" ? args.from : undefined,
      reason: typeof args.reason === "string" ? args.reason : undefined,
      replyToThreadId: typeof args.replyToThreadId === "string" ? args.replyToThreadId : undefined,
      targetName: typeof args.targetName === "string" ? args.targetName : undefined,
      actionSummary: typeof args.actionSummary === "string" ? args.actionSummary : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: res.error };
    }
    return {
      ok: true,
      status: "confirmation_required",
      code: "EMAIL_CONFIRM_REQUIRED",
      reason: res.card.actionSummary,
      actionCard: res.card,
      needsYou: res.needsYou,
      data: { cardId: res.card.id, messageId: res.message.id, threadId: res.threadId },
    };
  }

  if (input.tool === "assistant_watchlist_read") {
    const args = input.args ?? {};
    const category =
      typeof args.category === "string" &&
      ["pending_task", "news_dedupe", "email_thread", "alert", "note"].includes(args.category)
        ? (args.category as AssistantWatchlistCategory)
        : undefined;
    const status =
      typeof args.status === "string" &&
      ["open", "waiting", "done", "dismissed"].includes(args.status)
        ? (args.status as AssistantWatchlistStatus)
        : undefined;
    const items = loadAssistantWatchlist(store.dataDir, {
      category,
      status,
      includeExpired: args.includeExpired === true,
    });
    return { ok: true, status: "executed", code: "OK", data: { count: items.length, items } };
  }

  if (input.tool === "assistant_watchlist_upsert") {
    const args = input.args ?? {};
    const key = typeof args.key === "string" ? args.key.trim() : "";
    if (!key) {
      return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "key is required" };
    }
    const category =
      typeof args.category === "string" &&
      ["pending_task", "news_dedupe", "email_thread", "alert", "note"].includes(args.category)
        ? (args.category as AssistantWatchlistCategory)
        : undefined;
    const status =
      typeof args.status === "string" &&
      ["open", "waiting", "done", "dismissed"].includes(args.status)
        ? (args.status as AssistantWatchlistStatus)
        : undefined;
    const res = upsertAssistantWatchlistItem(store.dataDir, {
      id: typeof args.id === "string" ? args.id : undefined,
      key,
      title: typeof args.title === "string" && args.title.trim() ? args.title.trim() : key,
      category,
      status,
      summary: typeof args.summary === "string" ? args.summary : undefined,
      metadata:
        args.metadata && typeof args.metadata === "object" && !Array.isArray(args.metadata)
          ? (args.metadata as Record<string, unknown>)
          : undefined,
      expiresAt: typeof args.expiresAt === "number" ? args.expiresAt : undefined,
    });
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "upsert_skill") {
    const args = input.args ?? {};
    const rawId = typeof args.skillId === "string" ? args.skillId.trim() : "";
    const rawSlug = typeof args.slug === "string" ? args.slug.trim() : "";
    const rawName = typeof args.name === "string" ? args.name.trim() : "";
    const rawContentMd = typeof args.contentMd === "string" ? args.contentMd : "";
    const rawDescription = typeof args.description === "string" ? args.description.trim() : undefined;
    const rawCategory =
      args.category === undefined
        ? undefined
        : args.category === null
          ? null
          : String(args.category).trim() || null;
    const rawVersion = typeof args.version === "string" && args.version.trim() ? args.version.trim() : undefined;
    const rawInstalled = typeof args.installed === "boolean" ? args.installed : undefined;

    if (rawContentMd.length > 65536) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_ARGS",
        reason: "contentMd 长度超过 64KB 上限，请精简 Skill 正文",
      };
    }

    const isBuiltInSkill = (sk: { id?: string; isSuperpowerPreset?: boolean } | undefined): boolean =>
      Boolean(
        sk?.isSuperpowerPreset ||
          (typeof sk?.id === "string" && (sk.id.startsWith("sk_sp_") || sk.id.startsWith("sk_builtin_"))),
      );

    const snapRO = store.getSnapshotReadOnly();
    const existing = (snapRO.skills ?? []).find(
      (s) =>
        (rawId && s.id === rawId) ||
        (rawSlug && s.slug.toLowerCase() === rawSlug.toLowerCase()),
    );

    if (existing && isBuiltInSkill(existing)) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "BUILTIN_SKILL_PROTECTED",
        reason: `禁止覆盖内置系统技能 (${existing.id})，请使用新的 slug 创建自定义技能`,
      };
    }
    if (!existing && rawId && (rawId.startsWith("sk_sp_") || rawId.startsWith("sk_builtin_"))) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "BUILTIN_SKILL_PROTECTED",
        reason: "自定义技能 ID 不能使用系统内置前缀 sk_sp_ 或 sk_builtin_",
      };
    }

    if (!existing) {
      if (!rawName) {
        return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "创建新 Skill 时必须提供 name" };
      }
      if (!rawContentMd.trim()) {
        return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "创建新 Skill 时必须提供非空的 contentMd" };
      }
      const normalizedSlug =
        rawSlug ||
        rawName
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
          .replace(/^-+|-+$/g, "") ||
        `skill-${Date.now().toString(36)}`;
      const result = store.mutate("skill_created", (snap) => {
        const now = Date.now();
        const actorBot = snap.bots.find((b) => b.id === input.botId);
        const skill = {
          id: rawId || `sk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          name: rawName,
          slug: normalizedSlug,
          description: rawDescription ?? "",
          version: rawVersion ?? "1.0.0",
          author: actorBot?.name || snap.me?.name || "Local",
          installed: rawInstalled ?? true,
          contentMd: rawContentMd,
          category: rawCategory ?? "工作流",
          modelRules: [],
          updatedAt: now,
        };
        snap.skills.unshift(skill);
        return skill;
      });
      return {
        ok: true,
        status: "executed",
        code: "OK",
        data: {
          created: true,
          skill: {
            id: result.id,
            name: result.name,
            slug: result.slug,
            description: result.description,
            category: result.category,
            installed: result.installed,
            version: result.version,
            updatedAt: result.updatedAt,
          },
        },
      };
    }

    const updated = store.mutate("skill_patched", (snap) => {
      const target = snap.skills.find((s) => s.id === existing.id);
      if (!target) throw new Error(`Skill not found: ${existing.id}`);
      if (rawName) target.name = rawName;
      if (rawSlug) target.slug = rawSlug;
      if (rawDescription !== undefined) target.description = rawDescription;
      if (rawContentMd.trim()) target.contentMd = rawContentMd;
      if (rawCategory !== undefined) target.category = rawCategory;
      if (rawVersion) target.version = rawVersion;
      if (rawInstalled !== undefined) target.installed = rawInstalled;
      target.updatedAt = Date.now();
      return target;
    });
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: {
        created: false,
        skill: {
          id: updated.id,
          name: updated.name,
          slug: updated.slug,
          description: updated.description,
          category: updated.category,
          installed: updated.installed,
          version: updated.version,
          updatedAt: updated.updatedAt,
        },
      },
    };
  }

  if (input.tool === "import_local_files_to_docs") {
    const args = input.args ?? {};
    const rawPaths = Array.isArray(args.paths)
      ? args.paths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : typeof args.path === "string" && args.path.trim()
        ? [args.path.trim()]
        : [];
    if (rawPaths.length === 0) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_ARGS",
        reason: "paths (non-empty array of local file or directory paths) is required",
      };
    }
    const res = importLocalFilesToDocs(store, {
      paths: rawPaths,
      projectId: typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim() : undefined,
      category: typeof args.category === "string" && args.category.trim() ? args.category.trim() : undefined,
      parentId: typeof args.parentId === "string" ? args.parentId : args.parentId === null ? null : undefined,
      visibility: args.visibility === "shared" ? "shared" : "private",
      mode: args.mode === "mount_folder" ? "mount_folder" : "import_docs",
      createdByBotId: input.botId ?? null,
    });
    if (res.docRefs && res.docRefs.length > 0) {
      recordDocRefsForActiveRun(store, input.threadId, input.botId, res.docRefs);
    }
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: res as unknown as Record<string, unknown>,
    };
  }

  if (input.tool === "propose_file_ops") {
    const args = input.args ?? {};
    const out = proposeFileOpsReview(store, {
      ops: args.ops,
      threadId: input.threadId ?? null,
      botId: input.botId ?? null,
      summary: typeof args.summary === "string" ? args.summary : undefined,
      // the verified initiator of the bot turn (default: the local owner), keeping the bot's own read limits
      actor: { ...resolveVaultActor(store.getSnapshotReadOnly(), input.callerUserId), ...(input.botId ? { botId: input.botId } : {}) },
    });
    if (!out.ok) return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: out.message };
    return { ok: true, status: "executed", code: "OK", data: out as unknown as Record<string, unknown> };
  }

  if (input.tool === "list_docs") {
    const args = input.args ?? {};
    const hasParentId = Object.prototype.hasOwnProperty.call(args, "parentId");
    const res = listWorkspaceDocs(store, {
      projectId: typeof args.projectId === "string" ? args.projectId : undefined,
      category: typeof args.category === "string" ? args.category : undefined,
      kind: typeof args.kind === "string" ? args.kind : undefined,
      ...(hasParentId
        ? { parentId: typeof args.parentId === "string" ? args.parentId : null }
        : {}),
      query: typeof args.query === "string" ? args.query : undefined,
      limit: typeof args.limit === "number" ? args.limit : undefined,
    });
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "read_doc") {
    const args = input.args ?? {};
    // Track 4 · board read ACL BEFORE anything of the board (body, live topology, head version) is assembled: the
    // caller is the server-bound bot + server-derived user (or an unpaired request), checked per board.
    const boardDenied = boardReadDenial(store, input, {
      docId: typeof args.docId === "string" ? args.docId : undefined,
      docTitle: typeof args.docTitle === "string" ? args.docTitle : undefined,
    });
    if (boardDenied) return boardDenied;
    // ONE read gate for every read_doc of a sheet (whole doc, tab or range): the server-derived caller (never a
    // body claim: /api/tools/invoke resolves callerUserId) and the executing bot's read policy. A refusal is an
    // approval card and carries none of the cells.
    const target = findWorkspaceDocByIdOrTitle(
      store.getSnapshotReadOnly().docs ?? [],
      typeof args.docId === "string" ? args.docId : undefined,
      typeof args.docTitle === "string" ? args.docTitle : undefined,
    );
    if (target?.kind === "sheet") {
      const refused = refuseToolDocRead(store, input, target);
      if (refused) return refused;
    }
    if (typeof args.range === "string") {
      // Track 2: a sheet range read returns a server-computed summary (headers, types, formula dependencies) and is
      // authorised for the caller (never a body-claimed sender: /api/tools/invoke resolves callerUserId) and the bot
      const sel = readSheetRangeForTool(store, input, args);
      if (!sel.ok) return { ok: false, status: "confirmation_required", code: sel.code, reason: sel.reason };
      return { ok: true, status: "executed", code: "OK", data: { doc: sel.doc } };
    }
    const res = readWorkspaceDoc(store, {
      docId: typeof args.docId === "string" ? args.docId : undefined,
      docTitle: typeof args.docTitle === "string" ? args.docTitle : undefined,
      sheetTab: typeof args.sheetTab === "string" ? args.sheetTab : undefined,
      maxRows: typeof args.maxRows === "number" ? args.maxRows : undefined,
      archiveEntryPath: typeof args.archiveEntryPath === "string" ? args.archiveEntryPath : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: res.code, reason: res.error };
    }
    if (target?.kind === "sheet") {
      // sheet_apply_ops input: the optimistic-lock base
      return { ok: true, status: "executed", code: "OK", data: { ...(res as unknown as Record<string, unknown>), doc: { ...res.doc, headVersionId: store.vault?.getHead(target.id)?.versionId ?? null } } };
    }
    if (res.doc.kind === "slide") {
      // Track 6: deck summary + head version (slide_apply_ops inputs); legacy bodies are summarised as migrated
      const slideDoc = store.getSnapshotReadOnly().docs.find((d) => d.id === res.doc.id);
      const head = store.vault?.getHead(String(res.doc.id))?.versionId ?? null;
      const slide = slideDoc ? { ...slideDeckSummary(slideDeckOf(slideDoc), head), legacy: !isSlideContent(slideDoc.content) } : { headVersionId: head };
      return { ok: true, status: "executed", code: "OK", data: { ...(res as unknown as Record<string, unknown>), slide } };
    }
    if (res.doc.kind === "design") {
      // Track 5: structured scene summary + head version (design_apply_ops inputs); legacy HTML is flagged
      const designDoc = store.getSnapshotReadOnly().docs.find((d) => d.id === res.doc.id);
      const scene = designSceneOf(designDoc?.content);
      const head = store.vault?.getHead(String(res.doc.id))?.versionId ?? null;
      const design = scene ? designSceneSummary(scene, head) : { legacyHtml: true, headVersionId: head, rootIds: [] as string[], artboardIds: [] as string[] };
      return {
        ok: true,
        status: "executed",
        code: "OK",
        data: {
          ...(res as unknown as Record<string, unknown>),
          doc: {
            ...res.doc,
            headVersionId: head,
            rootIds: design.rootIds,
            artboardIds: design.artboardIds,
          },
          design,
        },
      };
    }
    const fileDoc = store.getSnapshotReadOnly().docs.find((d) => d.id === res.doc.id);
    if (fileDoc && fileDoc.kind !== "design" && isDesignTarget(fileDoc)) {
      // editable image: its edit-layer scene (design_apply_ops inputs) — dimensions only, never pixels
      const layers = imageDocSceneOf(fileDoc, imageSourceOfDoc(store.dataDir, fileDoc));
      if (layers.ok) {
        const head = store.vault?.getHead(fileDoc.id)?.versionId ?? null;
        const design = designSceneSummary(layers.scene, head);
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            ...(res as unknown as Record<string, unknown>),
            doc: {
              ...res.doc,
              headVersionId: head,
              rootIds: design.rootIds,
              artboardIds: design.artboardIds,
            },
            design,
          },
        };
      }
    }
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "create_doc") {
    const args = input.args ?? {};
    const res = createWorkspaceDoc(store, {
      title: typeof args.title === "string" ? args.title : "",
      kind: typeof args.kind === "string" ? (args.kind as DocKind) : undefined,
      category: typeof args.category === "string" ? args.category : undefined,
      projectId: typeof args.projectId === "string" ? args.projectId : undefined,
      parentId: typeof args.parentId === "string" ? args.parentId : args.parentId === null ? null : undefined,
      content: typeof args.content === "string" ? args.content : undefined,
      sheets: Array.isArray(args.sheets) ? (args.sheets as SheetTabInput[]) : undefined,
      slides: args.slides,
      visibility: args.visibility === "shared" ? "shared" : args.visibility === "private" ? "private" : undefined,
      createdByBotId: input.botId ?? null,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: res.code, reason: res.error };
    }
    if (res.payload.docRef) {
      recordDocRefsForActiveRun(store, input.threadId, input.botId, [res.payload.docRef]);
    }
    return { ok: true, status: "executed", code: "OK", data: res.payload as unknown as Record<string, unknown> };
  }

  if (input.tool === "update_doc") {
    const args = input.args ?? {};
    const hasCategory = Object.prototype.hasOwnProperty.call(args, "category");
    const hasParentId = Object.prototype.hasOwnProperty.call(args, "parentId");
    const res = updateWorkspaceDoc(store, {
      docId: typeof args.docId === "string" ? args.docId : undefined,
      docTitle: typeof args.docTitle === "string" ? args.docTitle : undefined,
      newTitle: typeof args.newTitle === "string" ? args.newTitle : undefined,
      ...(hasCategory
        ? { category: typeof args.category === "string" ? args.category : null }
        : {}),
      ...(hasParentId
        ? { parentId: typeof args.parentId === "string" ? args.parentId : null }
        : {}),
      content: typeof args.content === "string" ? args.content : undefined,
      appendContent: typeof args.appendContent === "string" ? args.appendContent : undefined,
      upsertSheetTab:
        args.upsertSheetTab && typeof args.upsertSheetTab === "object" && !Array.isArray(args.upsertSheetTab)
          ? (args.upsertSheetTab as SheetTabInput)
          : undefined,
      updateSheetCells:
        args.updateSheetCells && typeof args.updateSheetCells === "object" && !Array.isArray(args.updateSheetCells)
          ? (args.updateSheetCells as UpdateSheetCellsInput)
          : undefined,
      deleteSheetTab: typeof args.deleteSheetTab === "string" ? args.deleteSheetTab : undefined,
      sheets: Array.isArray(args.sheets) ? (args.sheets as SheetTabInput[]) : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: res.code, reason: res.error };
    }
    if (res.payload.docRef) {
      recordDocRefsForActiveRun(store, input.threadId, input.botId, [res.payload.docRef]);
    }
    return { ok: true, status: "executed", code: "OK", data: res.payload as unknown as Record<string, unknown> };
  }

  if (input.tool === "request_login_card") {
    const args = input.args ?? {};
    const rawSiteName = typeof args.siteName === "string" ? args.siteName.trim() : "";
    const explicitUrl =
      (typeof args.url === "string" && args.url.trim()) ||
      (typeof args.siteUrl === "string" && args.siteUrl.trim()) ||
      (typeof args.origin === "string" && args.origin.trim()) ||
      "";
    const rawEmailHint = typeof args.emailHint === "string" ? args.emailHint : undefined;
    const rawFields = Array.isArray(args.fields) ? (args.fields as LoginChallengeField[]) : undefined;
    const rawOtpMode =
      args.otpMode === "otp_permission" || args.otpMode === "otp_manual" || args.otpMode === "credentials"
        ? args.otpMode
        : undefined;
    const roomId =
      (typeof args.roomId === "string" && args.roomId.trim()) ||
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      "default";
    const autoReuse = args.autoReuse === true;
    const liveBrowserUrl = getLiveBrowserRoomUrl(roomId);
    const liveBrowserOrigin = normalizeCredentialOrigin(liveBrowserUrl);
    // Auto-bind exact https://origin from live browser when AI omitted siteUrl / url / origin
    const rawUrl = explicitUrl || liveBrowserOrigin || liveBrowserUrl || "";
    const targetOrigin =
      normalizeCredentialOrigin(rawUrl) ||
      normalizeCredentialOrigin(rawSiteName);

    // P1-3: 3-tier OTP resolution at challenge detection time (with 4-tuple bound OTP ledger when challenge metadata is present)
    const hasOtpField = Boolean(rawFields?.some((f) => f && f.kind === "otp"));
    const isOtpChallenge = hasOtpField || rawOtpMode === "otp_permission" || rawOtpMode === "otp_manual";
    const rawChallengeId =
      typeof args.challengeId === "string" && args.challengeId.trim() ? args.challengeId.trim() : "";
    const rawChallengeStartedAt =
      typeof args.challengeStartedAt === "number" && Number.isFinite(args.challengeStartedAt)
        ? args.challengeStartedAt
        : undefined;
    const hasChallengeMetadata = Boolean(rawChallengeId || rawChallengeStartedAt !== undefined);
    let resolvedOtpMode: "credentials" | "otp_permission" | "otp_manual" | undefined = rawOtpMode;
    let resolvedOtpSourceHint = typeof args.otpSourceHint === "string" ? args.otpSourceHint : undefined;
    let resolvedCanFetchEmailOtp = args.canFetchEmailOtp === true;
    let ambiguousOtpStatus: "ambiguous_ask_human" | undefined;

    if (isOtpChallenge) {
      const otpRes = resolveOtpChallengeSync(
        store,
        {
          emailHint: rawEmailHint,
          siteName: rawSiteName || rawUrl,
          siteDomain: targetOrigin || undefined,
          challengeStartedAt: rawChallengeStartedAt,
          allowOnce: args.allowOnce === true,
        },
        {
          hasConnectedGmail: () => hasConnectedComposioEmailSync(store),
        },
      );
      if (otpRes.status === "auto_filled") {
        const otpFieldName = rawFields?.find((f) => f.kind === "otp")?.name ?? "otp";
        let fillCode: string | null = otpRes.code;
        let boundOtpRefId: string | undefined;
        if (hasChallengeMetadata) {
          const challengeKey: OtpChallengeKey = {
            site: rawSiteName || rawUrl || targetOrigin,
            account: rawEmailHint?.trim() ?? "",
            challengeId: rawChallengeId || `chal_${roomId}_${rawChallengeStartedAt ?? Date.now()}`,
            challengeStartedAt: rawChallengeStartedAt ?? Date.now(),
          };
          otpChallengeLedger.register(challengeKey);
          boundOtpRefId = otpChallengeLedger.issueRef(challengeKey, otpRes.code, otpRes.messageId);
          fillCode = otpChallengeLedger.redeemRef(boundOtpRefId, challengeKey);
        }
        if (fillCode) {
          if (!input._skipAsyncDispatch && targetOrigin && liveBrowserOrigin && liveBrowserOrigin === targetOrigin) {
            void dispatchLiveBrowserAction(
              {
                action: "type",
                selector: `input[name="${otpFieldName}"], input[id="${otpFieldName}"], input[autocomplete="one-time-code"]`,
                text: fillCode,
                roomId,
                expectedOrigin: targetOrigin,
                revealScreen: false,
              },
              store.dataDir,
            ).catch(() => {});
          }
          return {
            ok: true,
            status: "executed",
            code: "OK",
            data: {
              otpAutoFilled: true,
              tier: 1,
              ...(boundOtpRefId ? { otpRefId: boundOtpRefId } : {}),
              sourceLabel: otpRes.sourceLabel,
              filledFields: [otpFieldName],
            },
          };
        }
        resolvedOtpMode = "otp_manual";
        resolvedCanFetchEmailOtp = false;
      } else if (otpRes.status === "permission_required") {
        resolvedOtpMode = "otp_permission";
        resolvedOtpSourceHint = otpRes.otpSourceHint;
        resolvedCanFetchEmailOtp = true;
      } else {
        resolvedOtpMode = "otp_manual";
        resolvedCanFetchEmailOtp = false;
        if (otpRes.reason === "ambiguous_codes") {
          ambiguousOtpStatus = "ambiguous_ask_human";
        }
      }
    }

    // P0-2: Before silent autoReuse, verify the room's ACTUAL live browser origin matches targetOrigin exactly
    if (autoReuse && targetOrigin && liveBrowserOrigin && liveBrowserOrigin === targetOrigin) {
      const saved = getSiteCredential(store.dataDir, targetOrigin);
      if (saved && (saved.username || saved.password)) {
        const filledFields: string[] = [];
        if (saved.username) {
          filledFields.push("email");
          if (!input._skipAsyncDispatch) {
            void dispatchLiveBrowserAction(
              {
                action: "type",
                selector: 'input[type="email"], input[name="email"], input[name="username"]',
                text: saved.username,
                roomId,
                expectedOrigin: targetOrigin,
                revealScreen: false,
              },
              store.dataDir,
            ).catch(() => {});
          }
        }
        if (saved.password) {
          filledFields.push("password");
          if (!input._skipAsyncDispatch) {
            void dispatchLiveBrowserAction(
              {
                action: "type",
                selector: 'input[type="password"], input[name="password"]',
                text: saved.password,
                roomId,
                expectedOrigin: targetOrigin,
                revealScreen: false,
              },
              store.dataDir,
            ).catch(() => {});
          }
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            autoReused: true,
            origin: targetOrigin,
            username: saved.username ?? null,
            filledFields,
          },
        };
      }
    }

    const res = createLoginChallengeCard(store, {
      threadId: typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : input.threadId,
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
      appId: typeof args.appId === "string" ? args.appId : undefined,
      siteName: rawSiteName,
      url: rawUrl,
      fields: rawFields,
      canFetchEmailOtp: resolvedCanFetchEmailOtp,
      emailHint: rawEmailHint,
      actionSummary: typeof args.actionSummary === "string" ? args.actionSummary : undefined,
      rememberable: args.rememberable !== false,
      otpMode: resolvedOtpMode,
      otpSourceHint: resolvedOtpSourceHint,
    });
    if (!res.ok) {
      return { ok: false, status: "login_required", code: "INVALID_ARGS", reason: res.error };
    }
    return {
      ok: true,
      status: "login_required",
      code: "LOGIN_CHALLENGE_REQUIRED",
      reason: res.card.actionSummary,
      actionCard: res.card,
      needsYou: res.needsYou,
      data: {
        cardId: res.card.id,
        messageId: res.message.id,
        threadId: res.threadId,
        ...(targetOrigin ? { origin: targetOrigin } : {}),
        ...(ambiguousOtpStatus ? { status: ambiguousOtpStatus, otpStatus: ambiguousOtpStatus } : {}),
      },
    };
  }

  if (input.tool === "browser_fill_credential") {
    const args = input.args ?? {};
    const credRefId = typeof args.credRefId === "string" ? args.credRefId.trim() : "";
    const roomId =
      (typeof args.roomId === "string" && args.roomId.trim()) ||
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      "default";
    const submit = args.submit === true;
    if (!credRefId) {
      return {
        ok: false,
        status: "executed",
        code: "INVALID_ARGS",
        reason: "browser_fill_credential requires credRefId",
        data: {
          ok: false,
          loggedIn: false,
          currentUrl: "",
          reason: "browser_fill_credential requires credRefId",
        },
      };
    }
    const currentUrl = getLiveBrowserRoomUrl(roomId);
    const redeemed = redeemCredentialRef(store.dataDir, credRefId, currentUrl);
    if (!redeemed.ok) {
      return {
        ok: false,
        status: "executed",
        code: redeemed.reason,
        reason: redeemed.error,
        data: {
          ok: false,
          loggedIn: false,
          currentUrl,
          reason: redeemed.error,
        },
      };
    }
    if (!input._skipAsyncDispatch) {
      const botName = typeof args.botName === "string" && args.botName.trim() ? args.botName.trim() : undefined;
      if (redeemed.username) {
        void dispatchLiveBrowserAction(
          {
            action: "type",
            selector: 'input[type="email"], input[name="email"], input[name="username"], input[autocomplete="username"]',
            text: redeemed.username,
            roomId,
            botName,
            expectedOrigin: redeemed.origin,
            revealScreen: false,
          },
          store.dataDir,
        ).catch(() => {});
      }
      if (redeemed.password) {
        void dispatchLiveBrowserAction(
          {
            action: "type",
            selector: 'input[type="password"], input[name="password"], input[autocomplete="current-password"]',
            text: redeemed.password,
            roomId,
            botName,
            expectedOrigin: redeemed.origin,
            revealScreen: false,
          },
          store.dataDir,
        ).catch(() => {});
      }
      if (submit) {
        void dispatchLiveBrowserAction(
          {
            action: "key",
            key: "Enter",
            roomId,
            botName,
            expectedOrigin: redeemed.origin,
            revealScreen: false,
          },
          store.dataDir,
        ).catch(() => {});
      }
    }
    // NEVER return plaintext password to AI!
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: {
        ok: true,
        loggedIn: true,
        currentUrl,
      },
    };
  }

  if (input.tool === "workflow_progress") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      "";
    if (!resolvedThreadId) {
      return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "workflow_progress requires threadId" };
    }
    const op = typeof args.op === "string" ? args.op.trim() : "start";
    const now = Date.now();
    const requestedBotId =
      (typeof args.botId === "string" && args.botId.trim()) || input.botId || "";
    const requestedTaskLineId =
      typeof args.taskLineId === "string" && args.taskLineId.trim() ? args.taskLineId.trim() : "";
    const requestedCardMessageId =
      typeof args.cardMessageId === "string" && args.cardMessageId.trim()
        ? args.cardMessageId.trim()
        : null;
    const normalizeStepStatus = (raw: unknown): "pending" | "running" | "done" | "blocked" => {
      const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (s === "running" || s === "in_progress") return "running";
      if (s === "done" || s === "completed" || s === "success") return "done";
      if (s === "blocked" || s === "failed" || s === "error") return "blocked";
      return "pending";
    };

    const outcome = store.mutate("workflow_progress_tool", (draft, helpers) => {
      const msgs = (draft.messagesByThread[resolvedThreadId] ??= []);
      const bot =
        (requestedBotId ? draft.bots.find((b) => b.id === requestedBotId) : null) ??
        draft.bots.find((b) => b.dmThreadId === resolvedThreadId) ??
        draft.bots.find((b) => !b.isRemoteFriendBot) ??
        null;
      const leadBotId = requestedBotId || bot?.id || "bot_system";
      const senderName = bot?.name || "Workflow";

      // Single-bubble anchor: upgrade existing active/recent task_card or bot placeholder from the same bot in place!
      const anchorMsg = findActiveBubbleAnchorMessage(draft, resolvedThreadId, leadBotId, {
        preferredCardMessageId: requestedCardMessageId,
        preferredTaskLineId: requestedTaskLineId || null,
      });

      const resolvedTaskLineId =
        requestedTaskLineId ||
        anchorMsg?.liveTaskCard?.taskLineId ||
        `wf_prog_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const title =
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim()
          : anchorMsg?.liveTaskCard?.title || "自动化工作流执行中";
      const rawSteps = Array.isArray(args.steps) ? args.steps : [];
      const steps: NonNullable<LiveTaskCardPayload["steps"]> = rawSteps.map((st, idx) => {
        const rec = st && typeof st === "object" ? (st as Record<string, unknown>) : {};
        const stepStatus = normalizeStepStatus(rec.status);
        return {
          id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `step_${idx + 1}`,
          title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : `步骤 ${idx + 1}`,
          status: stepStatus,
          ...(typeof rec.assigneeName === "string" && rec.assigneeName.trim()
            ? { prompt: rec.assigneeName.trim() }
            : {}),
          ...(stepStatus === "running" ? { startedAt: now } : {}),
          ...(stepStatus === "done" ? { completedAt: now } : {}),
        };
      });

      const phase: LiveTaskCardPayload["phase"] =
        op === "finish"
          ? args.status === "failed" || args.status === "error" || args.status === "cancelled"
            ? "cancelled"
            : "completed"
          : op === "gate"
            ? "awaiting_approval"
            : "running";

      const card: LiveTaskCardPayload = {
        taskLineId: resolvedTaskLineId,
        mode: anchorMsg?.liveTaskCard?.mode ?? "solo",
        specEnabled: anchorMsg?.liveTaskCard?.specEnabled ?? false,
        approvalRequired: anchorMsg?.liveTaskCard?.approvalRequired ?? false,
        phase,
        leadBotId,
        title,
        startedAt: anchorMsg?.liveTaskCard?.startedAt ?? now,
        updatedAt: now,
        ...(phase === "completed" || phase === "cancelled" ? { completedAt: now } : {}),
        steps: steps.length > 0 ? steps : (anchorMsg?.liveTaskCard?.steps ?? []),
      };

      if (anchorMsg) {
        anchorMsg.kind = "task_card";
        anchorMsg.text = title;
        anchorMsg.liveTaskCard = card;
        const linkedTl = (draft.taskLines ?? []).find(
          (t) => t.id === resolvedTaskLineId || t.cardMessageId === anchorMsg.id,
        );
        if (linkedTl) {
          linkedTl.cardMessageId = anchorMsg.id;
          linkedTl.liveTaskCard = structuredClone(card);
        }
        helpers.emitMessage(anchorMsg);
        return { ok: true as const, created: false, taskLineId: resolvedTaskLineId, cardMessageId: anchorMsg.id };
      }

      const msg: Message = {
        id: `msg_wf_${now}_${Math.random().toString(36).slice(2, 7)}`,
        threadId: resolvedThreadId,
        role: "bot",
        senderBotId: leadBotId,
        senderName,
        kind: "task_card",
        text: title,
        liveTaskCard: card,
        createdAt: now,
      };
      msgs.push(msg);
      helpers.emitMessage(msg);
      return { ok: true as const, created: true, taskLineId: resolvedTaskLineId, cardMessageId: msg.id };
    });

    return { ok: true, status: "executed", code: "OK", data: outcome };
  }

  if (input.tool === "schedule_wakeup") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const fallbackBotId = input.botId || snapNow.bots[0]?.id || "";
    const wakeupThreadId =
      typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : (input.threadId ?? "");
    const wakeupSubBotId =
      typeof args.subscriberBotId === "string" && args.subscriberBotId.trim()
        ? args.subscriberBotId.trim()
        : fallbackBotId;
    const explicitCardMsgId =
      typeof args.cardMessageId === "string" && args.cardMessageId.trim() ? args.cardMessageId.trim() : null;
    const resolvedCardMsgId =
      explicitCardMsgId ??
      (wakeupThreadId ? findActiveBubbleAnchorMessage(snapNow, wakeupThreadId, wakeupSubBotId)?.id ?? null : null);
    const created = createWakeup(store, {
      threadId: wakeupThreadId,
      subscriberBotId: wakeupSubBotId,
      triggerKind: args.triggerKind as Parameters<typeof createWakeup>[1]["triggerKind"],
      targetBotId: typeof args.targetBotId === "string" ? args.targetBotId : null,
      targetProcessId: typeof args.targetProcessId === "string" ? args.targetProcessId : null,
      targetFilePath: typeof args.targetFilePath === "string" ? args.targetFilePath : null,
      triggerAt: typeof args.triggerAt === "number" ? args.triggerAt : null,
      delaySeconds: typeof args.delaySeconds === "number" ? args.delaySeconds : null,
      instruction: typeof args.instruction === "string" ? args.instruction : "",
      createdBy: args.createdBy === "user" ? "user" : "bot",
      cardMessageId: resolvedCardMsgId,
    });
    if (!created.ok) {
      return { ok: false, status: "confirmation_required", code: "WAKEUP_INVALID", reason: created.error };
    }
    return { ok: true, status: "executed", code: "OK", data: { wakeup: created.wakeup } };
  }

  if (input.tool === "save_memory") {
    const args = input.args ?? {};
    const saved = savePersistentMemory(store, {
      scope: args.scope as SaveMemoryScope,
      content: typeof args.content === "string" ? args.content : "",
      action: args.action === "replace" ? ("replace" as SaveMemoryAction) : "append",
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
    });
    if (!saved.ok) {
      return { ok: false, status: "confirmation_required", code: "MEMORY_SAVE_FAILED", reason: saved.error };
    }
    return { ok: true, status: "executed", code: "OK", data: saved as unknown as Record<string, unknown> };
  }

  if (input.tool === "create_workflow_net") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      snapNow.threads[0]?.id ||
      null;
    const res = generateWorkflowNetFromPrompt(store, {
      prompt: typeof args.prompt === "string" ? args.prompt : "",
      threadId: resolvedThreadId,
      projectId:
        typeof args.projectId === "string"
          ? args.projectId
          : input.projectId !== undefined
            ? input.projectId
            : null,
      createdBy: "bot",
      initiatorBotId: input.botId ?? null,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "WORKFLOW_NET_CREATE_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "update_workflow_net") {
    const args = input.args ?? {};
    const rawNetId = typeof args.netId === "string" ? args.netId.trim() : "";
    const rawNetName = typeof args.netName === "string" ? args.netName.trim() : "";
    let targetNet = rawNetId ? getWorkflowNet(store, rawNetId) : null;
    if (!targetNet && rawNetName) {
      const lower = rawNetName.toLowerCase();
      const all = listWorkflowNets(store);
      targetNet =
        all.find((n) => n.name.trim().toLowerCase() === lower) ??
        all.find((n) => n.name.trim().toLowerCase().includes(lower)) ??
        null;
    }
    if (!targetNet) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "WORKFLOW_NET_NOT_FOUND",
        reason: `未找到目标 Workflow Net（netId=${rawNetId || "空"}, netName=${rawNetName || "空"}）`,
      };
    }
    const patchBody: Record<string, unknown> = {};
    if (typeof args.name === "string" && args.name.trim()) patchBody.name = args.name.trim();
    if ("description" in args) patchBody.description = typeof args.description === "string" ? args.description : undefined;
    if (args.kind === "standing" || args.kind === "run") patchBody.kind = args.kind;
    if (typeof args.enabled === "boolean") patchBody.enabled = args.enabled;
    if ("threadId" in args) patchBody.threadId = typeof args.threadId === "string" ? args.threadId : null;
    if ("projectId" in args) patchBody.projectId = typeof args.projectId === "string" ? args.projectId : null;
    if (args.nodes !== undefined) {
      patchBody.nodes = args.nodes;
      if (Array.isArray(args.edges)) patchBody.edges = args.edges;
    } else if (Array.isArray(args.modules)) {
      patchBody.nodes = {
        kind: MODULAR_LANES_ENVELOPE_KIND,
        spec: {
          ...(typeof args.name === "string" && args.name.trim() ? { name: args.name.trim() } : { name: targetNet.name }),
          modules: args.modules,
          ...(Array.isArray(args.lanes) ? { lanes: args.lanes } : {}),
          ...(args.nodeConfigs && typeof args.nodeConfigs === "object" ? { nodeConfigs: args.nodeConfigs } : {}),
          ...(typeof args.maxReworkRounds === "number" ? { maxReworkRounds: args.maxReworkRounds } : {}),
        },
      };
    } else if (Array.isArray(args.edges)) {
      patchBody.edges = args.edges;
    }
    const res = updateWorkflowNet(store, targetNet.id, patchBody);
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "WORKFLOW_NET_UPDATE_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "delete_workflow_net") {
    const args = input.args ?? {};
    const rawNetId = typeof args.netId === "string" ? args.netId.trim() : "";
    const rawNetName = typeof args.netName === "string" ? args.netName.trim() : "";
    let targetNet = rawNetId ? getWorkflowNet(store, rawNetId) : null;
    if (!targetNet && rawNetName) {
      const lower = rawNetName.toLowerCase();
      const all = listWorkflowNets(store);
      targetNet =
        all.find((n) => n.name.trim().toLowerCase() === lower) ??
        all.find((n) => n.name.trim().toLowerCase().includes(lower)) ??
        null;
    }
    if (!targetNet) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "WORKFLOW_NET_NOT_FOUND",
        reason: `未找到目标 Workflow Net（netId=${rawNetId || "空"}, netName=${rawNetName || "空"}）`,
      };
    }
    const res = deleteWorkflowNet(store, targetNet.id);
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "WORKFLOW_NET_DELETE_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "run_workflow_net") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      snapNow.threads[0]?.id ||
      null;
    const resolved = resolveOrCreateDynamicWorkflowNet(store, {
      threadId: resolvedThreadId,
      projectId:
        typeof args.projectId === "string"
          ? args.projectId
          : input.projectId !== undefined
            ? input.projectId
            : null,
      netId: typeof args.netId === "string" ? args.netId : null,
      netName: typeof args.netName === "string" ? args.netName : null,
      triggerInput: typeof args.triggerInput === "string" ? args.triggerInput : undefined,
      dynamicBlocks: Array.isArray(args.dynamicBlocks) ? (args.dynamicBlocks as DynamicLegoBlockSpec[]) : undefined,
      initiatorBotId: input.botId ?? null,
    });
    if (!resolved.ok || !resolved.net) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "WORKFLOW_NET_RUN_FAILED",
        reason: resolved.error || "无法定位或构建 Workflow Net",
      };
    }
    const ws = resolveThreadExecutionWorkspace(snapNow, resolvedThreadId ?? undefined);
    const executor = buildRealWorkflowAgentExecutorForStore(store, args.dryRun === true);
    const runRes = startWorkflowNetRunAsync(store, resolved.net.id, {
      threadId: resolvedThreadId,
      initiatorBotId: input.botId ?? null,
      triggerInput: typeof args.triggerInput === "string" ? args.triggerInput : undefined,
      dryRun: args.dryRun === true,
      ...(ws.cwd ? { cwd: ws.cwd } : {}),
      ...(executor ? { executeAgentNode: executor } : {}),
    });
    if (!runRes.ok || !runRes.run) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "WORKFLOW_NET_RUN_FAILED",
        reason: runRes.error || "启动 Workflow Net 失败",
      };
    }
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: {
        runId: runRes.run.id,
        netId: resolved.net.id,
        netName: resolved.net.name,
        status: runRes.run.status,
      },
    };
  }

  if (input.tool === "dispatch_parallel_tasks") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
    if (rawTasks.length < 2 || rawTasks.length > 5) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_ARGS",
        reason: "dispatch_parallel_tasks 需要 2 到 5 个并行子任务（tasks.length 必须在 2–5 之间）",
      };
    }
    const fromBot =
      snapNow.bots.find((b) => b.id === (typeof args.fromBotId === "string" ? args.fromBotId : input.botId)) ??
      snapNow.bots[0];
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      fromBot?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    if (!resolvedThreadId || !fromBot) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_CONTEXT",
        reason: "无法定位目标会话或派单 Bot",
      };
    }
    const group = snapNow.groups.find((g) => g.threadId === resolvedThreadId);
    const roomBots = group
      ? snapNow.bots.filter((b) => group.memberBotIds.includes(b.id) && b.isRemoteFriendBot !== true)
      : snapNow.bots.filter((b) => b.isRemoteFriendBot !== true);

    const workers = rawTasks.map((item, idx) => {
      const obj = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
      const taskText = typeof item === "string"
        ? item.trim()
        : String(obj?.task ?? obj?.prompt ?? obj?.instruction ?? obj?.title ?? "").trim();
      const targetRef = String(obj?.botId ?? obj?.botName ?? "").trim().toLowerCase();
      const matchedBot = targetRef
        ? snapNow.bots.find(
            (b) => b.id.toLowerCase() === targetRef || b.name.trim().toLowerCase() === targetRef,
          )
        : roomBots[idx % Math.max(1, roomBots.length)];
      const role =
        (typeof obj?.role === "string" && obj.role.trim()) ||
        (typeof obj?.title === "string" && obj.title.trim()) ||
        (matchedBot ? `${matchedBot.name} · 子任务 ${idx + 1}` : `并行子任务 ${idx + 1}`);
      return {
        role,
        engine: matchedBot?.engine ?? fromBot.engine,
        model: matchedBot?.model ?? fromBot.model,
        task: taskText || role,
      };
    });

    const existingParallelTl = (snapNow.taskLines ?? []).find(
      (t) =>
        t.threadId === resolvedThreadId &&
        t.leadBotId === fromBot.id &&
        (t.status === "running" || t.status === "waiting_user"),
    );
    const spawnRes = spawnWorkers(store, {
      parentThreadId: resolvedThreadId,
      fromBotId: fromBot.id,
      mode: "parallel",
      title:
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim()
          : `并行派单 (${workers.length} 子任务)`,
      ...(existingParallelTl ? { taskLineId: existingParallelTl.id } : {}),
      workers,
      approved: true,
      triggerAsync: process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST,
    });
    if (!spawnRes.ok) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "DISPATCH_PARALLEL_FAILED",
        reason: spawnRes.error || "并行派单失败",
      };
    }
    const taskIds = spawnRes.workers.map((w) => w.id);
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: {
        mode: "parallel",
        threadId: resolvedThreadId,
        taskLineId: spawnRes.taskLineId,
        taskIds,
        workers: spawnRes.workers,
      },
    };
  }

  if (input.tool === "start_blind_review") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_ARGS",
        reason: "start_blind_review 需要非空的 prompt",
      };
    }
    const fromBot =
      snapNow.bots.find((b) => b.id === (typeof args.fromBotId === "string" ? args.fromBotId : input.botId)) ??
      snapNow.bots[0];
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      fromBot?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    if (!resolvedThreadId || !fromBot) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_CONTEXT",
        reason: "无法定位目标会话或发起 Bot",
      };
    }

    const requestedRefs: string[] = [
      ...(Array.isArray(args.botIds) ? args.botIds : []),
      ...(Array.isArray(args.botNames) ? args.botNames : []),
    ]
      .map((x) => String(x ?? "").trim())
      .filter(Boolean);

    const group = snapNow.groups.find((g) => g.threadId === resolvedThreadId);
    const localBots = snapNow.bots.filter((b) => b.isRemoteFriendBot !== true);
    const roomBots = group
      ? localBots.filter((b) => group.memberBotIds.includes(b.id))
      : localBots;

    const selectedBots: Bot[] = [];
    const seen = new Set<string>();
    const addBot = (b?: Bot) => {
      if (b && !seen.has(b.id)) {
        seen.add(b.id);
        selectedBots.push(b);
      }
    };
    for (const ref of requestedRefs) {
      const lower = ref.toLowerCase();
      addBot(localBots.find((b) => b.id.toLowerCase() === lower || b.name.trim().toLowerCase() === lower));
    }
    if (selectedBots.length < 2) {
      for (const b of roomBots) {
        addBot(b);
        if (selectedBots.length >= 3) break;
      }
    }
    if (selectedBots.length < 2) {
      for (const b of localBots) {
        addBot(b);
        if (selectedBots.length >= 2) break;
      }
    }
    if (selectedBots.length < 2) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INSUFFICIENT_BOTS",
        reason: "start_blind_review 至少需要 2 个可用 Bot 参与盲选对比",
      };
    }

    const workers = selectedBots.slice(0, 4).map((b, idx) => ({
      role: `盲选候选 ${String.fromCharCode(65 + idx)} · ${b.name}`,
      engine: b.engine,
      model: b.model,
      task: prompt,
    }));

    const existingBlindTl = (snapNow.taskLines ?? []).find(
      (t) =>
        t.threadId === resolvedThreadId &&
        t.leadBotId === fromBot.id &&
        (t.status === "running" || t.status === "waiting_user"),
    );
    const spawnRes = spawnWorkers(store, {
      parentThreadId: resolvedThreadId,
      fromBotId: fromBot.id,
      mode: "blind",
      title:
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim()
          : `盲选对比 · ${prompt.slice(0, 32)}`,
      ...(existingBlindTl ? { taskLineId: existingBlindTl.id } : {}),
      workers,
      approved: true,
      triggerAsync: process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST,
    });
    if (!spawnRes.ok) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "BLIND_REVIEW_FAILED",
        reason: spawnRes.error || "启动盲选对比失败",
      };
    }
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: {
        mode: "blind",
        threadId: resolvedThreadId,
        taskLineId: spawnRes.taskLineId,
        participants: selectedBots.slice(0, 4).map((b) => ({ id: b.id, name: b.name, engine: b.engine, model: b.model })),
        workers: spawnRes.workers,
      },
    };
  }

  if (input.tool === "start_task_loop") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const goal = typeof args.goal === "string" ? args.goal.trim() : "";
    if (!goal) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_ARGS",
        reason: "start_task_loop 需要非空的 goal 目标描述",
      };
    }
    const bot =
      snapNow.bots.find((b) => b.id === (typeof args.botId === "string" ? args.botId : input.botId)) ??
      snapNow.bots[0];
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      bot?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    if (!resolvedThreadId || !bot) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_CONTEXT",
        reason: "无法定位目标会话或执行 Bot",
      };
    }
    const maxRounds =
      typeof args.maxRounds === "number" && Number.isFinite(args.maxRounds)
        ? Math.max(1, Math.min(50, Math.round(args.maxRounds)))
        : 5;
    const verifyCommand =
      typeof args.verifyCommand === "string" && args.verifyCommand.trim()
        ? args.verifyCommand.trim()
        : null;
    const started = startThreadLoop(store, {
      threadId: resolvedThreadId,
      botId: bot.id,
      goalPrompt: goal,
      maxRounds,
      verifyCommand,
    });
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: {
        threadId: resolvedThreadId,
        loop: started.loopState,
        taskLineId: started.taskLineId,
        cardMessageId: started.cardMessageId,
        roundPrompt: started.roundPrompt,
      },
    };
  }

  if (input.tool === "manage_heartbeat") {
    const args = (input.args ?? {}) as ManageHeartbeatInput;
    const res = manageAssistantHeartbeat(store, store.dataDir, args);
    return {
      ok: res.ok,
      status: res.ok ? "executed" : "confirmation_required",
      code: res.ok ? "OK" : "HEARTBEAT_MANAGE_FAILED",
      ...(res.error ? { reason: res.error } : {}),
      data: { ...res },
    };
  }

  if (input.tool === "contact_member") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const message = typeof args.message === "string" ? args.message.trim() : "";
    const targetRef = String(args.botId ?? args.botName ?? "").trim();
    if (!targetRef || !message) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "INVALID_ARGS",
        reason: "contact_member 需要指定目标成员 botId/botName 以及非空 message",
      };
    }
    const fromBot =
      snapNow.bots.find((b) => b.id === (typeof args.fromBotId === "string" ? args.fromBotId : input.botId)) ??
      snapNow.bots[0];
    const targetLower = targetRef.toLowerCase();
    const targetBot = snapNow.bots.find(
      (b) => b.id.toLowerCase() === targetLower || b.name.trim().toLowerCase() === targetLower,
    );
    if (!targetBot) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "MEMBER_NOT_FOUND",
        reason: `未找到目标成员 Bot: ${targetRef}`,
      };
    }
    if (fromBot && targetBot.id === fromBot.id) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "SELF_CONTACT_DISALLOWED",
        reason: "不能向自己发起 contact_member 交接",
      };
    }
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      fromBot?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    const requestedGroupRef = String(args.targetGroup ?? args.groupName ?? args.groupId ?? "").trim();
    let targetGroup = snapNow.groups.find((g) => g.threadId === resolvedThreadId);
    if (requestedGroupRef) {
      const needle = requestedGroupRef.toLowerCase();
      targetGroup =
        snapNow.groups.find(
          (g) =>
            g.id === requestedGroupRef ||
            g.threadId === requestedGroupRef ||
            g.name.trim().toLowerCase() === needle,
        ) ??
        snapNow.groups.find((g) => g.name.trim().toLowerCase().includes(needle));
      if (!targetGroup) {
        return {
          ok: false,
          status: "confirmation_required",
          code: "GROUP_NOT_FOUND",
          reason: `未找到目标群聊: ${requestedGroupRef}`,
        };
      }
    }
    const sanitizedContactMessage = targetGroup
      ? sanitizeGroupNonMemberMentions(snapNow, targetGroup, message)
      : message;
    const assignRes = createAssignments(store, {
      parentThreadId: resolvedThreadId,
      fromBotId: fromBot?.id ?? "bot_system",
      botIds: [targetBot.id],
      message: sanitizedContactMessage,
      ...(targetGroup ? { groupId: targetGroup.id } : {}),
      ...(args.triggerAsync === true ? { triggerAsync: true } : {}),
    });
    if (!assignRes.ok) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "CONTACT_MEMBER_FAILED",
        reason: assignRes.error || "联系成员失败",
      };
    }
    const receipt = assignRes.receipts[0];
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: {
        assignment: receipt,
        receipts: assignRes.receipts,
        targetBotId: targetBot.id,
        targetBotName: targetBot.name,
        targetThreadId: receipt?.targetThreadId ?? targetGroup?.threadId ?? targetBot.dmThreadId,
        ...(targetGroup ? { targetGroupId: targetGroup.id, targetGroupName: targetGroup.name } : {}),
      },
    };
  }

  if (input.tool === "start_interview_card") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    const res = createInterviewCardSync(store, {
      threadId: resolvedThreadId,
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
      topic: typeof args.topic === "string" ? args.topic : "",
      questions: Array.isArray(args.questions)
        ? (args.questions as import("@3pace/shared").InterviewQuestion[])
        : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "INTERVIEW_START_FAILED", reason: res.error };
    }
    if (res.message) {
      pushMessageToP2pIfRegistered(store, resolvedThreadId, res.message);
    }
    return { ok: true, status: "executed", code: "OK", data: res as unknown as Record<string, unknown> };
  }

  if (input.tool === "commit_design_spec") {
    const args = input.args ?? {};
    const snapNow = store.getSnapshot();
    const resolvedThreadId =
      (typeof args.threadId === "string" && args.threadId.trim()) ||
      input.threadId ||
      snapNow.bots.find((b) => b.id === input.botId)?.dmThreadId ||
      snapNow.threads[0]?.id ||
      "";
    const res = commitDesignSpec(store, {
      threadId: resolvedThreadId,
      botId: typeof args.botId === "string" && args.botId.trim() ? args.botId.trim() : input.botId,
      title: typeof args.title === "string" ? args.title : undefined,
      specMarkdown: typeof args.specMarkdown === "string" ? args.specMarkdown : "",
      projectId:
        typeof args.projectId === "string"
          ? args.projectId
          : input.projectId !== undefined
            ? input.projectId
            : undefined,
      autoWakeExecution: args.autoWakeExecution === true,
      skipAutoWake: args.skipAutoWake === true,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "DESIGN_SPEC_COMMIT_FAILED", reason: res.error };
    }
    if (res.message && res.threadId) {
      pushMessageToP2pIfRegistered(store, res.threadId, res.message);
    }
    if (res.doc && res.doc.visibility === "shared" && (store.getSnapshot().friends ?? []).length > 0) {
      void getP2pSyncCoordinator(store).pushDocUpdate(res.doc).catch(() => {});
    }
    let autoWokeExecution = false;
    if (
      res.shouldAutoWake &&
      res.botId &&
      res.threadId &&
      res.autoWakeText &&
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !process.env.VITEST
    ) {
      try {
        dispatchBotToThread(store, {
          fromBotId: res.botId,
          targetThreadId: res.threadId,
          text: res.autoWakeText,
        });
        autoWokeExecution = true;
      } catch {
        autoWokeExecution = false;
      }
    }
    return {
      ok: true,
      status: "executed",
      code: "OK",
      data: { ...res, autoWokeExecution } as unknown as Record<string, unknown>,
    };
  }

  const sideEffects: {
    p2pMessageToPush: { threadId: string; message: Message } | null;
    updatedDocToPush: DocItem | null;
    gateEnforcement?: "full" | "partial";
  } = {
    p2pMessageToPush: null,
    updatedDocToPush: null,
  };

  const result = store.mutate<ToolInvokeResult>(`tool:${input.tool}`, (snap, helpers) => {
    const args = input.args ?? {};
    const callerUserId = input.callerUserId || snap.me.id;
    const bot: Bot =
      snap.bots.find((b) => b.id === input.botId) ??
      snap.bots[0] ?? {
        id: input.botId || "bot_system",
        name: "系统助手",
        title: "工作区守卫",
        ownerId: snap.me.id,
        ownerName: snap.me.name || "Owner",
        ownerDeviceName: snap.me.deviceName || "Mac",
        engine: "claude",
        model: "claude-opus-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: true,
          allowOsControl: true,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        currentActivity: null,
        dmThreadId: `thr_${input.botId || "bot_system"}`,
        createdAt: Date.now(),
      };
    const descriptor = TOOL_DESCRIPTORS.find((d) => d.name === input.tool);
    if (!descriptor) {
      return { ok: false, status: "confirmation_required", code: "UNKNOWN_TOOL", reason: `未知工具: ${input.tool}` };
    }
    // Never evaluate macOS Hands / os_control under a fallback bot's policy: the caller must be a real bot.
    if (requiresBoundBotIdentity(input.tool, descriptor.surface) && !snap.bots.some((b) => b.id === input.botId)) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "BOT_NOT_FOUND",
        reason: `${input.tool} 需要明确且存在的调用 Bot 身份（botId: ${input.botId ?? "<missing>"}）`,
      };
    }
    const docId = typeof args.docId === "string" && args.docId.trim() ? args.docId.trim() : undefined;
    const targetDoc = docId ? snap.docs.find((d) => d.id === docId) : undefined;
    const projectId = input.projectId ?? targetDoc?.projectId ?? (typeof args.projectId === "string" ? args.projectId : null);
    const project = projectId ? snap.projects.find((p) => p.id === projectId) : undefined;
    const threadId = resolveThread(snap, bot, input.threadId, projectId);
    const threadObj = snap.threads.find((t) => t.id === threadId);
    const threadGroup =
      threadObj?.kind === "group"
        ? snap.groups.find((g) => g.id === threadObj.targetId || g.threadId === threadObj.id)
        : undefined;
    const approvalPolicy = resolveGroupApprovalPolicy(threadGroup);

    // ONE authoritative fingerprint for BOTH ActionCard issuance and approval verification, binding
    // callerUserId, threadId, botId, tool, target, canonicalized args, and authoritative live browser origin.
    const operationBound = OPERATION_BOUND_TOOLS.has(input.tool);
    const browserRoomIdForFingerprint =
      (typeof args.roomId === "string" && args.roomId.trim()) || threadId;
    const authoritativeBrowserOrigin =
      descriptor.surface === "browser"
        ? normalizeCredentialOrigin(getLiveBrowserRoomUrl(browserRoomIdForFingerprint))
        : undefined;
    const operationTarget = resolveToolOperationTarget(args, targetDoc?.id ?? null);
    const authoritativeFingerprint = computeToolOperationFingerprint(input.tool, args, {
      callerUserId,
      threadId,
      botId: bot.id,
      target: operationTarget,
      ...(authoritativeBrowserOrigin !== undefined ? { browserOrigin: authoritativeBrowserOrigin } : {}),
    });
    const boundOperation: ActionCardPayload["boundOperation"] = {
      tool: input.tool,
      fingerprint: authoritativeFingerprint,
    };

    const recordCardResult = (
      decision: PermissionDecision,
      targetName: string,
      cardOpts?: {
        approvalScope?: "business" | "asset_security";
        requesterUserId?: string | null;
        sensitiveAction?: ActionCardPayload["sensitiveAction"];
        bindOperation?: boolean;
        boundOperationOverride?: ActionCardPayload["boundOperation"];
        isL3?: boolean;
      },
    ): ToolInvokeResult => {
      const effectiveBoundOp =
        cardOpts?.boundOperationOverride ??
        (decision.surface === "os_control" ||
        decision.surface === "browser" ||
        operationBound ||
        cardOpts?.bindOperation
          ? boundOperation
          : undefined);
      const built = toCardResult(snap, helpers, decision, bot, threadId, targetName, {
        requesterUserId: cardOpts?.requesterUserId ?? callerUserId,
        ...(cardOpts?.approvalScope ? { approvalScope: cardOpts.approvalScope } : {}),
        ...(effectiveBoundOp ? { boundOperation: effectiveBoundOp } : {}),
        ...(cardOpts?.sensitiveAction ? { sensitiveAction: cardOpts.sensitiveAction } : {}),
      });
      if (cardOpts?.isL3 && built.createdMessage.actionCard?.id) {
        registerL3Card(built.createdMessage.actionCard.id);
      }
      sideEffects.p2pMessageToPush = { threadId: built.createdMessage.threadId, message: structuredClone(built.createdMessage) };
      return built.result;
    };

    let approvedCard: ConsumableActionCard | undefined;
    if (input.approvedCardId) {
      for (const msgs of Object.values(snap.messagesByThread)) {
        const foundMsg = msgs.find((m) => m.actionCard?.id === input.approvedCardId);
        if (!foundMsg?.actionCard) continue;
        const candidate = foundMsg.actionCard as ConsumableActionCard;
        const statusOk =
          candidate.status === "approved_once" ||
          candidate.status === "approved_session" ||
          candidate.status === "approved_always";
        const notConsumed = candidate.status !== "approved_once" || !candidate.consumedAt;
        const botMatches = !input.botId || candidate.botId === bot.id;
        const threadMatches = !input.threadId || foundMsg.threadId === threadId;
        const surfaceMatches = isApprovedCardSurfaceCompatible(candidate.surface, descriptor.surface);
        const callerMatches = !candidate.requesterUserId || candidate.requesterUserId === callerUserId;
        // Unified fingerprint verification: any operation-bound card (including browser, os_control once-cards,
        // sheet_apply_ops, and gate-issued cards) MUST match the exact authoritativeFingerprint.
        const operationMatches = operationBound
          ? candidate.boundOperation?.tool === input.tool &&
            candidate.boundOperation.fingerprint === authoritativeFingerprint &&
            callerMatches
          : descriptor.surface === "browser"
            ? Boolean(
                candidate.boundOperation &&
                candidate.boundOperation.tool === input.tool &&
                candidate.boundOperation.fingerprint === authoritativeFingerprint &&
                callerMatches,
              )
            : candidate.boundOperation
              ? candidate.boundOperation.tool === input.tool &&
                candidate.boundOperation.fingerprint === authoritativeFingerprint &&
                callerMatches
              : descriptor.surface !== "os_control" || candidate.status !== "approved_once";
        if (statusOk && notConsumed && botMatches && threadMatches && surfaceMatches && operationMatches) {
          approvedCard = candidate;
        }
        break;
      }
    }

    const hasValidOnceCardForOperation = Boolean(
      approvedCard &&
      approvedCard.status === "approved_once" &&
      !approvedCard.consumedAt &&
      approvedCard.boundOperation?.tool === input.tool &&
      approvedCard.boundOperation.fingerprint === authoritativeFingerprint &&
      (!approvedCard.requesterUserId || approvedCard.requesterUserId === callerUserId),
    );

    const consumeApprovedOnceIfNeeded = () => {
      if (approvedCard && approvedCard.status === "approved_once" && !approvedCard.consumedAt) {
        approvedCard.consumedAt = Date.now();
      }
    };

    const guardrailFilePath =
      typeof args.filePath === "string"
        ? args.filePath
        : typeof args.path === "string"
          ? args.path
          : typeof args.relativePath === "string"
            ? args.relativePath
            : typeof args.targetPath === "string"
              ? args.targetPath
              : "";
    const guardrailActionSummary = `${input.tool} ${guardrailFilePath} ${typeof args.summary === "string" ? args.summary : ""} ${typeof args.command === "string" ? args.command : ""} ${typeof args.script === "string" ? args.script : ""} ${targetDoc?.title ?? ""}`.trim();
    const guardrail = evaluateBotCustomGuardrails(bot, input.tool, guardrailActionSummary, {
      projectRules: project?.guardrailRules,
      filePath: guardrailFilePath || null,
    });
    const bumpGuardrailHit = () => {
      if (!guardrail.ruleId) return;
      if (guardrail.scope === "project" && project && Array.isArray(project.guardrailRules)) {
        const matched = project.guardrailRules.find((r) => r.id === guardrail.ruleId);
        if (matched) matched.hitCount = (matched.hitCount ?? 0) + 1;
      } else if (Array.isArray(bot.callPolicy?.customGuardrails)) {
        const matched = bot.callPolicy.customGuardrails.find((r) => r.id === guardrail.ruleId);
        if (matched) matched.hitCount = (matched.hitCount ?? 0) + 1;
      }
    };
    if (guardrail.policy === "deny") {
      bumpGuardrailHit();
      return {
        ok: false,
        status: "confirmation_required",
        code: "BOT_CUSTOM_GUARDRAIL_DENIED",
        reason: `硬护栏规则「${guardrail.ruleName}」已静默拦截此操作（${input.tool}）。请遵守该约束并改用合规替代方案，无需打扰用户审批。`,
        data: {
          ruleId: guardrail.ruleId,
          ruleName: guardrail.ruleName,
          scope: guardrail.scope ?? "bot",
        },
      };
    }
    if (guardrail.policy === "confirm" && !approvedCard) {
      bumpGuardrailHit();
      const reason = `Bot「${bot.name}」触发自定义护栏规则「${guardrail.ruleName}」，需人工确认后才能执行（${input.tool}）。`;
      const guardrailDecision: PermissionDecision = {
        allowed: false,
        requiresConfirmation: true,
        code: "BOT_CALL_POLICY",
        surface:
          descriptor.surface === "shell"
            ? "shell"
            : descriptor.surface === "os_control"
              ? "os_control"
              : descriptor.surface === "doc_write" || descriptor.surface === "sheet_write"
                ? "file_share"
                : "mini_app",
        reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: descriptor.surface,
          summary: reason,
        },
      };
      return recordCardResult(guardrailDecision, targetDoc?.title ?? bot.name);
    }

    const STRICT_MUTATING_TOOLS = new Set([
      "doc_edit",
      "doc_apply_ops",
      "design_apply_ops",
      "slide_apply_ops",
      "media_apply_ops",
      "sheet_ops",
      "sheet_apply_ops",
      "board_ops",
      "board_apply_ops",
      "slide_ops",
      "project_md_read_write",
      "local_repo_diff",
      "shell_exec",
      "routine_manage",
      "commit_design_spec",
    ]);
    if (approvalPolicy === "strict" && !approvedCard && STRICT_MUTATING_TOOLS.has(input.tool)) {
      const strictReason = `当前群聊处于严格审批策略（strict），执行「${input.tool}」前需由任务发起人确认。`;
      const strictDecision: PermissionDecision = {
        allowed: false,
        requiresConfirmation: true,
        code: "BOT_CALL_POLICY",
        surface: descriptor.surface === "shell" ? "shell" : "file_share",
        reason: strictReason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: descriptor.surface,
          summary: strictReason,
        },
      };
      return recordCardResult(strictDecision, targetDoc?.title ?? bot.name, {
        approvalScope: "business",
        requesterUserId: callerUserId,
      });
    }

    // Unified 2-Knob + 4-Tier Risk Gate (evaluated before checkBotCallPermission; custom guardrails & strict stay ahead)
    const isOwnerBot = callerUserId === bot.ownerId;
    const gateProfile = resolveActivePermissionProfile({
      threadId,
      botId: bot.id,
      explicitMode: input.permissionMode ?? null,
      roomDefaultMode: threadGroup?.approvalPolicy === "auto_internal" ? "auto_internal" : null,
    });
    const gateDecision = evaluateGate({
      botId: bot.id,
      callerUserId,
      threadId,
      tool: input.tool,
      args,
      surface: descriptor.surface,
      profile: gateProfile,
      isOwnerBot,
      signal: input.signal,
      target: operationTarget,
      ...(authoritativeBrowserOrigin !== undefined ? { browserOrigin: authoritativeBrowserOrigin } : {}),
      fingerprint: authoritativeFingerprint,
    });
    sideEffects.gateEnforcement = gateDecision.enforcement;

    const gateSurface: ActionCardPayload["surface"] =
      descriptor.surface === "shell"
        ? "shell"
        : descriptor.surface === "os_control"
          ? "os_control"
          : descriptor.surface === "browser"
            ? "browser"
            : descriptor.surface === "doc_write" || descriptor.surface === "sheet_write"
              ? "file_share"
              : "mini_app";

    if (gateDecision.verdict === "deny") {
      return {
        ok: false,
        status: "confirmation_required",
        code: "PERMISSION_TIER_DENIED",
        reason: `当前权限档位（${gateProfile.preset} / ${gateProfile.sandbox}）拒绝执行 ${gateDecision.tier} 级操作「${input.tool}」。`,
        data: {
          tier: gateDecision.tier,
          fingerprint: authoritativeFingerprint,
          ...(gateDecision.enforcement ? { enforcement: gateDecision.enforcement } : {}),
        },
      };
    }

    let consumedOnceGateGrant = false;
    if (gateDecision.tier === "L3") {
      // Security: ANY L3 operation (browser or non-browser) ONLY accepts an unconsumed `approved_once`
      // card matching the exact authoritativeFingerprint, or a single-use once-grant, consumed atomically.
      if (hasValidOnceCardForOperation) {
        consumeApprovedOnceIfNeeded();
        consumedOnceGateGrant = true;
      } else if (consumeOnceGrant(authoritativeFingerprint)) {
        consumedOnceGateGrant = true;
      } else if (descriptor.surface === "browser") {
        const browserRoomId =
          (typeof args.roomId === "string" && args.roomId.trim()) || threadId;
        const currentUrl =
          getLiveBrowserRoomUrl(browserRoomId) ||
          (typeof args.pageUrl === "string" && args.pageUrl.trim()) ||
          (typeof args.url === "string" && args.url.trim()) ||
          "";
        const sensitive = classifySensitiveBrowserAction(input.tool, args, currentUrl);
        if (sensitive) {
          return recordCardResult(
            { allowed: false, requiresConfirmation: true, code: "BOT_CALL_POLICY", surface: "browser", reason: sensitive.reason },
            sensitive.origin,
            {
              approvalScope: gateDecision.scope,
              bindOperation: true,
              boundOperationOverride: boundOperation,
              sensitiveAction: { category: sensitive.category, origin: sensitive.origin, tool: sensitive.tool },
              isL3: true,
            },
          );
        }
        const l3Reason = `高危操作（L3）「${input.tool}」需要人工逐次确认。`;
        return recordCardResult(
          {
            allowed: false,
            requiresConfirmation: true,
            code: "BOT_CALL_POLICY",
            surface: "browser",
            reason: l3Reason,
            pendingOp: {
              kind: "bot_call_override",
              botId: bot.id,
              callerUserId,
              projectId: projectId ?? null,
              blockedCode: "BOT_CALL_POLICY",
              blockedSurface: descriptor.surface,
              summary: l3Reason,
            },
          },
          targetDoc?.title ?? bot.name,
          {
            approvalScope: gateDecision.scope,
            requesterUserId: callerUserId,
            boundOperationOverride: boundOperation,
            isL3: true,
          },
        );
      } else {
        const l3Reason = `高危操作（L3）「${input.tool}」需要人工逐次确认（不可自动放行）。`;
        return recordCardResult(
          {
            allowed: false,
            requiresConfirmation: true,
            code: "BOT_CALL_POLICY",
            surface: gateSurface,
            reason: l3Reason,
            pendingOp: {
              kind: "bot_call_override",
              botId: bot.id,
              callerUserId,
              projectId: projectId ?? null,
              blockedCode: "BOT_CALL_POLICY",
              blockedSurface: descriptor.surface,
              summary: l3Reason,
            },
          },
          targetDoc?.title ?? bot.name,
          {
            approvalScope: gateDecision.scope,
            requesterUserId: callerUserId,
            boundOperationOverride: boundOperation,
            isL3: true,
          },
        );
      }
    } else if (gateDecision.verdict === "ask") {
      if (!approvedCard) {
        if (consumeOnceGrant(authoritativeFingerprint)) {
          consumedOnceGateGrant = true;
        } else if (descriptor.surface !== "os_control" || bot.callPolicy.allowOsControl) {
          const askReason = `当前权限策略（${gateProfile.preset}）要求执行 ${gateDecision.tier} 级操作「${input.tool}」前经人工确认。`;
          return recordCardResult(
            {
              allowed: false,
              requiresConfirmation: true,
              code: "BOT_CALL_POLICY",
              surface: gateSurface,
              reason: askReason,
              pendingOp: {
                kind: "bot_call_override",
                botId: bot.id,
                callerUserId,
                projectId: projectId ?? null,
                blockedCode: "BOT_CALL_POLICY",
                blockedSurface: descriptor.surface,
                summary: askReason,
              },
            },
            targetDoc?.title ?? bot.name,
            {
              approvalScope: gateDecision.scope,
              requesterUserId: callerUserId,
              boundOperationOverride: boundOperation,
            },
          );
        }
      }
    }

    const hasBoundBrowserOnceApproval = Boolean(
      hasValidOnceCardForOperation || (gateDecision.tier === "L3" && consumedOnceGateGrant),
    );

    const isMiniAppDomTool = input.tool.startsWith("mini_app.");
    if (!approvedCard && !consumedOnceGateGrant && input.tool !== "mini_app_write_with_card" && !isMiniAppDomTool) {
      const bp = checkBotCallPermission({
        bot,
        callerUserId,
        projectId,
        surface: descriptor.surface,
        isMultiPersonGroup: threadObj?.kind === "group",
        approvalPolicy,
        tierVerdict: gateDecision.verdict,
      });
      if (!bp.allowed) {
        const osTarget =
          descriptor.surface === "os_control"
            ? String(
                args.appName ??
                  args.app ??
                  (input.tool === "os_applescript"
                    ? "macOS AppleScript"
                    : input.tool === "macos_jxa_run"
                      ? "macOS JXA"
                      : input.tool === "macos_ui_action"
                        ? "macOS Accessibility"
                        : bot.name),
              )
            : (targetDoc?.title ?? bot.name);
        const enrichedReason =
          descriptor.surface === "os_control" && input.tool === "os_open_app" && (args.appName || args.app)
            ? `${bp.reason}（目标应用：${String(args.appName ?? args.app)}）`
            : descriptor.surface === "os_control" &&
                (input.tool === "os_applescript" || input.tool === "macos_jxa_run") &&
                typeof args.script === "string"
              ? `${bp.reason}（脚本摘要：${args.script.slice(0, 60)}）`
              : descriptor.surface === "os_control" && input.tool === "macos_ui_action"
                ? `${bp.reason}（动作：${String(args.action ?? "click")} ${String(args.name ?? args.role ?? args.key ?? "")}）`
                : bp.reason;
        return recordCardResult(
          { ...bp, reason: enrichedReason, pendingOp: bp.pendingOp ? { ...bp.pendingOp, summary: enrichedReason } : undefined },
          osTarget,
          { approvalScope: "asset_security", requesterUserId: callerUserId },
        );
      }
    }

    const userProjectIds = getUserProjectIds(snap, callerUserId);

    switch (input.tool) {
      case "sheet_ops": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定表格: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs.find((d) => d.kind === "sheet");
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "当前工作区没有可操作的表格" };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "sheet_write" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        const review = applySheetCenterAndOps(snap, helpers, {
          doc,
          bot,
          threadId,
          align: args.align === null ? undefined : ((args.align as CellAlign | undefined) ?? "center"),
          cellUpdates: Array.isArray(args.cellUpdates) ? (args.cellUpdates as Array<{ row: number; col: number; raw?: string; format?: CellFormat; bold?: boolean; align?: CellAlign }>) : undefined,
          summary: typeof args.summary === "string" ? args.summary : undefined,
        });
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: review } };
      }

      case "doc_edit": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs.find((d) => d.kind === "doc");
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "当前工作区没有可编辑的文档" };
        }
        if (isDesignTarget(doc)) {
          // design / image layers only change through reviewable pending proposals (never a raw write-first body)
          return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: `《${doc.title}》是设计稿 / 可编辑图片，请先 read_doc 获取 headVersionId，再用 design_apply_ops 提交待审修改。` };
        }
        if (doc.kind === "media") {
          // Track 8: the formal timeline only changes through reviewed proposals
          return { ok: false, status: "confirmation_required", code: "MEDIA_PROPOSAL_REQUIRED", reason: MEDIA_PROPOSAL_REQUIRED_REASON };
        }
        if (doc.kind === "slide") {
          // Track 6: the official deck only changes through reviewed slide_apply_ops proposals
          return { ok: false, status: "confirmation_required", code: "SLIDE_PROPOSAL_REQUIRED", reason: SLIDE_PROPOSAL_REQUIRED_REASON };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        const review = applyDocEdit(snap, doc, bot, threadId, args, helpers);
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: review } };
      }

      case "doc_apply_ops": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const parsedOps = parseDocApplyOpsArgs(args);
        if (!parsedOps.ok) return { ok: false, status: "confirmation_required", code: parsedOps.code, reason: parsedOps.reason };
        const doc = targetDoc;
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "doc_apply_ops 需要 docId" };
        }
        if (doc.kind === "slide") {
          return { ok: false, status: "confirmation_required", code: "SLIDE_PROPOSAL_REQUIRED", reason: SLIDE_PROPOSAL_REQUIRED_REASON };
        }
        if (doc.kind !== "doc") {
          return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: `doc_apply_ops 只适用于文档（当前为 ${doc.kind}）` };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        // head read inside this synchronous mutate: no other write can land between the check and the commit
        const currentHeadVersionId = store.vault?.getHead(doc.id)?.versionId ?? null;
        const applied = applyDocOps(snap, doc, bot, threadId, parsedOps.value, helpers, { currentHeadVersionId });
        if (!applied.ok) {
          return {
            ok: false,
            status: "confirmation_required",
            code: applied.code,
            reason: applied.reason,
            ...(applied.blocks
              ? { data: { blocks: applied.blocks, headVersionId: applied.headVersionId ?? currentHeadVersionId } }
              : {}),
          };
        }
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: applied.review, blocks: applied.blocks } };
      }

      case "sheet_apply_ops": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定表格: ${docId}` };
        }
        const parsedSheetOps = parseSheetApplyOpsArgs(args);
        if (!parsedSheetOps.ok) return { ok: false, status: "confirmation_required", code: parsedSheetOps.code, reason: parsedSheetOps.reason };
        const doc = targetDoc;
        if (!doc) return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "sheet_apply_ops 需要 docId" };
        if (doc.kind !== "sheet") {
          return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: `sheet_apply_ops 只适用于表格（当前为 ${doc.kind}）` };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "sheet_write" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        // head read inside this synchronous mutate: no other write can land between the check and the commit
        const currentHeadVersionId = store.vault?.getHead(doc.id)?.versionId ?? null;
        const appliedSheet = applySheetApplyOps(snap, doc, bot, threadId, parsedSheetOps.value, helpers, { currentHeadVersionId });
        if (!appliedSheet.ok) {
          return {
            ok: false,
            status: "confirmation_required",
            code: appliedSheet.code,
            reason: appliedSheet.reason,
            data: { headVersionId: appliedSheet.headVersionId ?? currentHeadVersionId, ...(appliedSheet.opIndex !== undefined ? { opIndex: appliedSheet.opIndex } : {}) },
          };
        }
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { doc, reviewDiff: appliedSheet.review, headVersionId: appliedSheet.review.afterVersionId ?? currentHeadVersionId },
        };
      }

      case "board_apply_ops": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const parsedBoard = parseBoardApplyOpsArgs(args);
        if (!parsedBoard.ok) return { ok: false, status: "confirmation_required", code: parsedBoard.code, reason: parsedBoard.reason };
        const doc = targetDoc;
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "board_apply_ops 需要 docId" };
        }
        if (doc.kind !== "board") {
          return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: `board_apply_ops 只适用于白板（当前为 ${doc.kind}）` };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        // head read inside this synchronous mutate: no other write can land between the check and the commit
        const currentHeadVersionId = store.vault?.getHead(doc.id)?.versionId ?? null;
        const proposed = proposeBoardOps(snap, doc, bot, threadId, parsedBoard.value, helpers, { currentHeadVersionId });
        if (!proposed.ok) {
          return {
            ok: false,
            status: "confirmation_required",
            code: proposed.code,
            reason: proposed.reason,
            ...(proposed.topology !== undefined ? { data: { topology: proposed.topology, headVersionId: proposed.headVersionId ?? currentHeadVersionId } } : {}),
          };
        }
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: proposed.review, topology: proposed.topology } };
      }

      case "board_ops": {
        // Legacy board tool (old `node` arguments kept): no longer writes the board — it becomes an AI proposal in
        // the ghost layer, exactly like board_apply_ops, and lands only when the user accepts it.
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs.find((d) => d.kind === "board");
        if (!doc || doc.kind !== "board") {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "当前工作区没有可操作的白板" };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        const legacyOps = legacyBoardNodeOps(args.node, boardLiveTopologyIds(snap, doc));
        if (!legacyOps.ok) return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: legacyOps.reason };
        const currentHeadVersionId = store.vault?.getHead(doc.id)?.versionId ?? null;
        const proposed = proposeBoardOps(
          snap,
          doc,
          bot,
          threadId,
          { docId: doc.id, baseVersionId: currentHeadVersionId, summary: legacyOps.summary, ops: legacyOps.ops },
          helpers,
          { currentHeadVersionId },
        );
        if (!proposed.ok) return { ok: false, status: "confirmation_required", code: proposed.code, reason: proposed.reason };
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: proposed.review, topology: proposed.topology, proposal: true } };
      }

      case "design_apply_ops": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定设计稿: ${docId}` };
        }
        const parsedDesign = parseDesignApplyOpsArgs(args);
        if (!parsedDesign.ok) return { ok: false, status: "confirmation_required", code: parsedDesign.code, reason: parsedDesign.reason };
        const doc = targetDoc;
        if (!doc) return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "design_apply_ops 需要 docId" };
        if (!isDesignTarget(doc)) {
          return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: `design_apply_ops 只适用于设计稿或可编辑图片（当前为 ${doc.kind}）` };
        }
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        // bitmap assets: the bot (as its owner) AND the calling user must be able to read the attachment's source;
        // an approved write card never grants reading someone else's image
        const botReads = attachmentReadPolicy(snap, { actor: botRenderActor(snap, bot), doc, threadId, dataDir: store.dataDir });
        const callerReads = attachmentReadPolicy(snap, {
          actor: { ...resolveVaultActor(snap, callerUserId), botId: bot.id },
          doc,
          threadId,
          dataDir: store.dataDir,
        });
        const checkAttachment = (attId: string): "ok" | "missing" | "forbidden" => {
          const hit = resolveAttachmentById(store.dataDir, attId);
          if (!hit || !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(hit.storedName)) return "missing";
          const name = hit.storedName.slice(attId.length + 1);
          return botReads(attId, name) && callerReads(attId, name) ? "ok" : "forbidden";
        };
        // head read inside this synchronous mutate: no other write can land between the check and the commit
        const currentHeadVersionId = store.vault?.getHead(doc.id)?.versionId ?? null;
        // image docs: the layer scene is built over the doc's CURRENT bitmap (header read only; write access checked above)
        const imageSource = doc.kind === "design" ? null : imageSourceOfDoc(store.dataDir, doc);
        const appliedDesign = applyDesignDocOps(snap, doc, bot, threadId, parsedDesign.value, helpers, { currentHeadVersionId, checkAttachment, imageSource });
        if (!appliedDesign.ok) {
          return {
            ok: false,
            status: "confirmation_required",
            code: appliedDesign.code,
            reason: appliedDesign.reason,
            ...(appliedDesign.data ? { data: appliedDesign.data } : {}),
          };
        }
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc, reviewDiff: appliedDesign.review, design: appliedDesign.design } };
      }

      case "media_apply_ops": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定媒体工程: ${docId}` };
        }
        const parsedMedia = parseMediaApplyOpsArgs(args);
        if (!parsedMedia.ok) return { ok: false, status: "confirmation_required", code: parsedMedia.code, reason: parsedMedia.reason };
        const doc = targetDoc;
        if (!doc) return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "media_apply_ops 需要 docId" };
        if (doc.kind !== "media") {
          return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: `media_apply_ops 只适用于媒体工程（当前为 ${doc.kind}）` };
        }
        const mediaProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (mediaProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: mediaProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const mfa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!mfa.allowed && !approvedCard) return recordCardResult(mfa, doc.title);
        // head read inside this synchronous mutate: no other write can land between the check and the commit
        const mediaHead = store.vault?.getHead(doc.id)?.versionId ?? null;
        const mediaApplied = applyMediaDocOps(snap, doc, bot, threadId, parsedMedia.value, helpers, { currentHeadVersionId: mediaHead }, {
          // the silence macro only uses peaks the editor already computed (never decodes inside the transaction)
          peaksFor: (asset) => {
            const file = resolveMediaAssetPath(store.dataDir, asset.src);
            return file ? readCachedPeaks(file, store.dataDir) : null;
          },
        });
        if (!mediaApplied.ok) {
          return {
            ok: false,
            status: "confirmation_required",
            code: mediaApplied.code,
            reason: mediaApplied.reason,
            ...(mediaApplied.project ? { data: { headVersionId: mediaApplied.headVersionId ?? mediaHead, project: mediaApplied.project } } : {}),
          };
        }
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { docId: doc.id, reviewDiff: mediaApplied.review, headVersionId: store.vault ? mediaApplied.review.afterVersionId ?? null : null, edl: mediaEdlSummary(mediaApplied.project) },
        };
      }

      case "media_read_project": {
        const doc = targetDoc;
        if (!doc) return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: docId ? `未找到指定媒体工程: ${docId}` : "media_read_project 需要 docId" };
        if (doc.kind !== "media") return { ok: false, status: "confirmation_required", code: "BAD_REQUEST", reason: `不是媒体工程（当前为 ${doc.kind}）` };
        const rfa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "read" });
        if (!rfa.allowed && !approvedCard) return recordCardResult(rfa, doc.title);
        const parsedProject = parseMediaContent(doc.content, doc.title);
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            docId: doc.id,
            headVersionId: store.vault?.getHead(doc.id)?.versionId ?? null,
            migrated: parsedProject.migrated,
            project: mediaProjectSummary(parsedProject.project, { maxWords: typeof args.maxWords === "number" ? Math.max(0, Math.min(20_000, args.maxWords)) : 2000 }),
            edl: mediaEdlSummary(parsedProject.project),
          },
        };
      }

      case "slide_ops":
      case "slide_apply_ops": {
        // Track 6 · every slide write is a PENDING proposal (one hunk per slide / element); the legacy slide_ops
        // ({ slide: { title, bullets, notes } }) is translated into one add_slide proposal — never a direct write.
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定幻灯片: ${docId}` };
        }
        const legacyTool = input.tool === "slide_ops";
        const doc = targetDoc ?? (legacyTool ? snap.docs.find((d) => d.kind === "slide") : undefined);
        if (!doc) return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: legacyTool ? "当前工作区没有可操作的简报" : "slide_apply_ops 需要 docId" };
        if (doc.kind !== "slide") {
          return { ok: false, status: "confirmation_required", code: "BAD_OPS", reason: `${input.tool} 只适用于幻灯片（当前为 ${doc.kind}）` };
        }
        const currentHeadVersionId = store.vault?.getHead(doc.id)?.versionId ?? null;
        let slideArgs: Record<string, unknown> = args;
        if (legacyTool) {
          const s = (args.slide && typeof args.slide === "object" ? args.slide : {}) as Record<string, unknown>;
          slideArgs = {
            docId: doc.id,
            baseVersionId: currentHeadVersionId,
            summary: "新增幻灯片",
            ops: [
              {
                op: "add_slide",
                layout: "title_content",
                title: String(s.title ?? "新增幻灯片").slice(0, 2000),
                ...(typeof s.subtitle === "string" ? { subtitle: s.subtitle.slice(0, 2000) } : {}),
                bullets: Array.isArray(s.bullets) ? s.bullets.slice(0, 50).map((b) => String(b).slice(0, 2000)) : ["核心要点"],
                ...(typeof s.notes === "string" ? { notes: s.notes.slice(0, 20_000) } : {}),
              },
            ],
          };
        }
        const parsedSlide = parseSlideApplyOpsArgs({ ...slideArgs, docId: doc.id });
        if (!parsedSlide.ok) return { ok: false, status: "confirmation_required", code: parsedSlide.code, reason: parsedSlide.reason };
        const docProj = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : project;
        if (docProj && !approvedCard) {
          const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, doc.title);
        }
        const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds, requiredAccess: "write" });
        if (!fa.allowed && !approvedCard) return recordCardResult(fa, doc.title);
        // bitmap assets: the bot (as its owner) AND the calling user must be able to read the attachment's source
        const botReads = attachmentReadPolicy(snap, { actor: botRenderActor(snap, bot), doc, threadId, dataDir: store.dataDir });
        const callerReads = attachmentReadPolicy(snap, { actor: { ...resolveVaultActor(snap, callerUserId), botId: bot.id }, doc, threadId, dataDir: store.dataDir });
        const checkAttachment = (attId: string): "ok" | "missing" | "forbidden" => {
          const hit = resolveAttachmentById(store.dataDir, attId);
          if (!hit || !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(hit.storedName)) return "missing";
          const name = hit.storedName.slice(attId.length + 1);
          return botReads(attId, name) && callerReads(attId, name) ? "ok" : "forbidden";
        };
        const appliedSlide = applySlideDocOps(snap, doc, bot, threadId, parsedSlide.value, helpers, { currentHeadVersionId, checkAttachment });
        if (!appliedSlide.ok) {
          return { ok: false, status: "confirmation_required", code: appliedSlide.code, reason: appliedSlide.reason, ...(appliedSlide.data ? { data: appliedSlide.data } : {}) };
        }
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { docId: doc.id, reviewDiff: appliedSlide.review, slide: appliedSlide.slide, proposal: true } };
      }

      case "file_share_grant": {
        if (docId && !targetDoc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: `未找到指定文档: ${docId}` };
        }
        const doc = targetDoc ?? snap.docs[0];
        if (!doc) {
          return { ok: false, status: "confirmation_required", code: "DOC_NOT_FOUND", reason: "当前工作区没有可共享的文件" };
        }
        const targetKind = (args.targetKind as "friend" | "project") ?? "friend";
        const targetId = String(args.targetId ?? "");
        const targetName = String(args.targetName ?? targetId);
        const rawAccess = args.access;
        const access: FileAccessLevel =
          rawAccess === "viewer" ||
          rawAccess === "maintainer" ||
          rawAccess === "admin" ||
          rawAccess === "read" ||
          rawAccess === "write"
            ? rawAccess
            : "viewer";
        if (doc.projectId && targetKind === "friend" && !approvedCard) {
          const docProj = snap.projects.find((p) => p.id === doc.projectId);
          if (docProj && !docProj.memberFriendIds.includes(targetId)) {
            const pp = checkProjectContentPolicy({ project: docProj, actorUserId: callerUserId, bot, action: "external_share" });
            if (!pp.allowed) return recordCardResult(pp, doc.title);
          }
        }
        const callerCanManage =
          doc.ownerId === callerUserId ||
          (doc.grants ?? []).some(
            (g) =>
              canFileAccessManage(g.access) &&
              ((g.targetKind === "friend" && g.targetId === callerUserId) ||
                (g.targetKind === "project" && userProjectIds.includes(g.targetId))),
          );
        if (!callerCanManage && !approvedCard) {
          const created = createActionCardAndNeedsYou(snap, helpers, {
            threadId, bot, kind: "permission_confirm", surface: "file_share", targetName: doc.title,
            actionSummary: `${callerUserId} 请求为 ${targetName} 开通《${doc.title}》的 ${access} 权限`,
            pendingOp: { kind: "file_share_grant", docId: doc.id, targetKind, targetId, targetName, access: access === "viewer" || access === "read" ? "read" : "write", summary: `授权 ${targetName} 访问《${doc.title}》` },
          });
          sideEffects.p2pMessageToPush = { threadId: created.message.threadId, message: structuredClone(created.message) };
          return { ok: false, status: "confirmation_required", code: "FILE_ACCESS_REQUIRED", reason: created.card.actionSummary, actionCard: created.card, needsYou: created.needsYou };
        }
        doc.grants = doc.grants.filter((g) => !(g.targetKind === targetKind && g.targetId === targetId));
        if (args.revoke !== true) doc.grants.push({ id: makeId("grant"), targetKind, targetId, targetName, access });
        const hasWorkspaceGrant = doc.grants.some(
          (g) => g.targetKind === "project" || (g.targetKind as string) === "group",
        );
        if (hasWorkspaceGrant) {
          doc.visibility = "shared";
        } else if (doc.grants.length === 0) {
          doc.visibility = "private";
        }
        doc.updatedAt = Date.now();
        consumeApprovedOnceIfNeeded();
        sideEffects.updatedDocToPush = structuredClone(doc);
        return { ok: true, status: "executed", code: "OK", data: { doc } };
      }

      case "mini_app_read": {
        const app = snap.miniApps.find((a) => a.id === args.appId || a.name === args.appName) ?? snap.miniApps[0];
        if (!app) {
          return { ok: false, status: "confirmation_required", code: "MINI_APP_NOT_FOUND", reason: "未找到可用的小程序实例" };
        }
        if (!app.sessionSignedIn) {
          return recordCardResult({ allowed: false, requiresConfirmation: true, code: "LOGIN_REQUIRED", surface: "mini_app", reason: `小程序「${app.name}」尚未登录，请先完成登录再读取数据。` }, app.name);
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { appId: app.id, name: app.name, summary: `已读取 ${app.name} 快照` } };
      }

      case "mini_app_write_with_card": {
        const app = snap.miniApps.find((a) => a.id === args.appId || a.name === args.appName) ?? snap.miniApps[0];
        if (!app) {
          return { ok: false, status: "confirmation_required", code: "MINI_APP_NOT_FOUND", reason: "未找到可用的小程序实例" };
        }
        if (!app.sessionSignedIn) {
          return recordCardResult({ allowed: false, requiresConfirmation: true, code: "LOGIN_REQUIRED", surface: "mini_app", reason: `小程序「${app.name}」未登录，无法执行写入。` }, app.name);
        }
        if (project && !approvedCard) {
          const pp = checkProjectContentPolicy({ project, actorUserId: callerUserId, bot, action: "mini_app_write" });
          if (!pp.allowed) return recordCardResult(pp, app.name);
        }
        const ownerMiniAppTierAllow = isOwnerBot && gateDecision.verdict === "allow";
        if ((app.writeRequiresConfirmCard || (!bot.callPolicy.allowMiniAppWrite && !ownerMiniAppTierAllow)) && !approvedCard && !consumedOnceGateGrant) {
          const actionSummary = String(args.actionSummary ?? `请求向小程序「${app.name}」写入数据`);
          const created = createActionCardAndNeedsYou(snap, helpers, {
            threadId,
            bot,
            kind: "permission_confirm",
            surface: "mini_app",
            targetName: app.name,
            actionSummary,
            approvalScope: "asset_security",
            requesterUserId: callerUserId,
            pendingOp: { kind: "mini_app_write", appId: app.id, summary: actionSummary },
          });
          sideEffects.p2pMessageToPush = { threadId: created.message.threadId, message: structuredClone(created.message) };
          return { ok: false, status: "confirmation_required", code: "MINI_APP_CONFIRM_REQUIRED", reason: actionSummary, actionCard: created.card, needsYou: created.needsYou };
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { appId: app.id, executedSummary: String(args.actionSummary ?? `已完成 ${app.name} 写入`) } };
      }

      case "mini_app.read_page":
      case "mini_app.click":
      case "mini_app.type":
      case "mini_app.navigate":
      case "mini_app.eval":
      case "miniapp_read_page":
      case "miniapp_action": {
        const action =
          input.tool === "miniapp_read_page"
            ? "read_page"
            : input.tool === "miniapp_action"
              ? (String(args.action ?? "").trim() as "click" | "type" | "navigate" | "eval")
              : mapToolNameToMiniAppAction(input.tool)!;
        if (!["read_page", "click", "type", "navigate", "eval"].includes(action)) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: `miniapp_action 不支持操作: ${String(args.action ?? "")}` };
        }
        const roomGroup = snap.groups.find((g) => g.threadId === threadId || g.id === threadId);
        const activeScreenAppId =
          roomGroup?.sharedScreen?.activeKind === "miniapp" && roomGroup.sharedScreen.miniAppId
            ? roomGroup.sharedScreen.miniAppId
            : roomGroup?.sharedScreen?.miniAppId || "";
        const app =
          snap.miniApps.find((a) => a.id === args.miniAppId || a.id === args.appId || a.name === args.appName) ??
          (activeScreenAppId ? snap.miniApps.find((a) => a.id === activeScreenAppId) : undefined) ??
          snap.miniApps[0];
        if (!app) {
          return { ok: false, status: "confirmation_required", code: "MINI_APP_NOT_FOUND", reason: "未找到可用的小程序实例" };
        }
        const cmd: MiniAppDomCommand = {
          action,
          selector: typeof args.selector === "string" ? args.selector : undefined,
          text: typeof args.text === "string" ? args.text : undefined,
          url: typeof args.url === "string" ? args.url : undefined,
          script: typeof args.script === "string" ? args.script : undefined,
          label: typeof args.label === "string" ? args.label : undefined,
        };
        const policy = evaluateMiniAppDomPolicy(snap, helpers, {
          app,
          bot,
          threadId,
          cmd,
          approvedCard: Boolean(approvedCard),
        });
        if (!policy.allowed) {
          const cardId = (policy.actionCard as { id?: string } | undefined)?.id;
          if (cardId) {
            const cardMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.actionCard?.id === cardId);
            if (cardMsg) {
              sideEffects.p2pMessageToPush = { threadId: cardMsg.threadId, message: structuredClone(cardMsg) };
            }
          }
          return {
            ok: false,
            status: "confirmation_required",
            code: policy.code,
            reason: policy.reason,
            actionCard: policy.actionCard,
            needsYou: policy.needsYou,
          };
        }
        consumeApprovedOnceIfNeeded();
        const emitted = emitMiniAppDomCommandSync(store, app.id, cmd);
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            appId: app.id,
            miniAppId: app.id,
            name: app.name,
            url: app.url,
            ...(action === "read_page" ? { stateData: app.stateData ?? {} } : {}),
            requestId: emitted.requestId,
            action: emitted.action,
            dispatched: true,
          },
        };
      }

      case "project_md_read_write": {
        const proj = project ?? snap.projects[0];
        if (!proj) {
          return { ok: false, status: "confirmation_required", code: "PROJECT_NOT_FOUND", reason: "当前工作区没有可操作的项目" };
        }
        const mode = String(args.mode ?? "read");
        if (mode === "read") return { ok: true, status: "executed", code: "OK", data: { projectId: proj.id, sharedMarkdown: proj.sharedMarkdown } };
        if (!approvedCard) {
          const pp = checkProjectContentPolicy({ project: proj, actorUserId: callerUserId, bot, action: "doc_edit" });
          if (!pp.allowed) return recordCardResult(pp, proj.name);
        }
        proj.sharedMarkdown = mode === "append" ? `${proj.sharedMarkdown}\n${String(args.content ?? "")}` : String(args.content ?? proj.sharedMarkdown);
        proj.updatedAt = Date.now();
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { project: proj } };
      }

      case "routine_manage": {
        const routine = snap.routines.find((r) => r.id === args.routineId) ?? snap.routines[0];
        if (!routine) {
          return { ok: false, status: "confirmation_required", code: "ROUTINE_NOT_FOUND", reason: "未找到指定的定时巡检任务" };
        }
        if (typeof args.enabled === "boolean") routine.enabled = args.enabled;
        if (args.runNow) {
          routine.lastRunAt = Date.now();
          routine.lastStatus = "ok";
          routine.lastSummary = `由 ${bot.name} 触发执行完成`;
        }
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { routine } };
      }

      case "skill_share": {
        const skill = snap.skills.find((s) => s.id === args.skillId) ?? snap.skills[0];
        if (!skill) {
          return { ok: false, status: "confirmation_required", code: "SKILL_NOT_FOUND", reason: "未找到指定技能" };
        }
        const now = Date.now();
        const msg: Message = {
          id: makeId("msg"), threadId, role: "user", senderUserId: callerUserId,
          senderName: callerUserId === snap.me.id ? snap.me.name : callerUserId,
          kind: "skill_share", text: `分享技能：${skill.name}`,
          skillShare: { skillId: skill.id, name: skill.name, slug: skill.slug, description: skill.description, version: skill.version, author: skill.author },
          createdAt: now,
        };
        (snap.messagesByThread[threadId] ??= []).push(msg);
        if (threadObj) { threadObj.hidden = false; threadObj.lastMessagePreview = msg.text; threadObj.lastMessageAt = now; }
        helpers.emitMessage(msg);
        sideEffects.p2pMessageToPush = { threadId, message: structuredClone(msg) };
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { message: msg, skill } };
      }

      case "local_repo_diff": {
        const res = applyLocalRepoDiff(snap, store.dataDir, bot, threadId, args);
        if (!res.ok) return { ok: false, status: "confirmation_required", code: "PATH_OUTSIDE_MOUNT", reason: res.reason };
        consumeApprovedOnceIfNeeded();
        return { ok: true, status: "executed", code: "OK", data: { reviewDiff: res.review } };
      }

      case "shell_exec": {
        const command = typeof args.command === "string" ? args.command.trim() : "";
        if (!command) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "shell_exec 需要指定 command" };
        }
        const ws = resolveThreadExecutionWorkspace(snap, threadId);
        const workspaceRoot = ws.cwd || snap.mountedFolders[0]?.rootPath || store.dataDir;
        consumeApprovedOnceIfNeeded();
        if (input._skipAsyncDispatch) {
          return {
            ok: true,
            status: "executed",
            code: "OK",
            data: {
              command,
              workspaceRoot,
              threadId,
              botName: bot.name,
              tier: gateDecision.tier,
              sandbox: gateProfile.sandbox,
              enforcement: gateDecision.enforcement,
            },
          };
        }
        const useZsh = fs.existsSync("/bin/zsh");
        const shellBin = useZsh ? "/bin/zsh" : "/bin/sh";
        const shellArgs = useZsh ? ["-l", "-o", "interactivecomments", "-c", command] : ["-lc", command];
        const plan = wrapWithSeatbelt([shellBin, ...shellArgs], {
          mode: gateProfile.sandbox,
          workspaceRoot,
        });
        const cwd = fs.existsSync(workspaceRoot) ? workspaceRoot : process.cwd();
        const spawned = spawnSync(plan.argv[0] ?? shellBin, plan.argv.slice(1), {
          cwd,
          env: { ...process.env, NO_COLOR: "1" },
          encoding: "utf8",
          timeout: 10_000,
        });
        const combinedOutput = [spawned.stdout ?? "", spawned.stderr ?? ""]
          .filter((s) => s.length > 0)
          .join("\n")
          .trim();
        const exitCode = typeof spawned.status === "number" ? spawned.status : -1;
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            command,
            output: combinedOutput,
            exitCode,
            workspaceRoot,
            tier: gateDecision.tier,
            sandbox: gateProfile.sandbox,
            enforcement: plan.enforcement,
          },
        };
      }

      case "os_frontmost_app": {
        const info = execOsFrontmostApp();
        return { ok: true, status: "executed", code: "OK", data: info };
      }

      case "os_screenshot": {
        const shot = execOsScreenshot(store.dataDir, args);
        return { ok: true, status: "executed", code: "OK", data: shot };
      }

      case "os_open_app": {
        // Security: spend the one-time approval BEFORE dispatch so a script that causes a side effect and
        // then throws / times out cannot replay the same approval.
        consumeApprovedOnceIfNeeded();
        const resOpen = dispatchAfterApprovalSpent(() => execOsOpenApp(args));
        if (!resOpen.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: resOpen.error };
        }
        return { ok: true, status: "executed", code: "OK", data: resOpen };
      }

      case "os_applescript": {
        // Security: spend the one-time approval BEFORE dispatch so a script that causes a side effect and
        // then throws / times out cannot replay the same approval.
        consumeApprovedOnceIfNeeded();
        const resScript = dispatchAfterApprovalSpent(() => execOsAppleScript(args));
        if (!resScript.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: resScript.error };
        }
        return { ok: true, status: "executed", code: "OK", data: resScript };
      }

      case "macos_ui_tree": {
        const treeRes = execMacosUiTree(args, { botId: bot.id, threadId });
        if (!treeRes.ok) {
          return { ok: false, status: "confirmation_required", code: "MACOS_UI_TREE_FAILED", reason: treeRes.error };
        }
        return { ok: true, status: "executed", code: "OK", data: treeRes as unknown as Record<string, unknown> };
      }

      case "macos_ui_action": {
        // Security: spend the one-time approval BEFORE dispatch so a script that causes a side effect and
        // then throws / times out cannot replay the same approval.
        consumeApprovedOnceIfNeeded();
        const actionRes = dispatchAfterApprovalSpent(() => execMacosUiAction(args));
        if (!actionRes.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: actionRes.error };
        }
        return { ok: true, status: "executed", code: "OK", data: actionRes as unknown as Record<string, unknown> };
      }

      case "macos_jxa_run": {
        // Security: spend the one-time approval BEFORE dispatch so a script that causes a side effect and
        // then throws / times out cannot replay the same approval.
        consumeApprovedOnceIfNeeded();
        const jxaRes = dispatchAfterApprovalSpent(() => execMacosJxaRun(args));
        if (!jxaRes.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: jxaRes.error };
        }
        return { ok: true, status: "executed", code: "OK", data: jxaRes as unknown as Record<string, unknown> };
      }

      case "generate_image": {
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "请提供图片生成提示词 (prompt)" };
        }
        const provider = typeof args.provider === "string" ? args.provider.trim() : undefined;
        const model = typeof args.model === "string" ? args.model.trim() : undefined;
        const size = typeof args.size === "string" ? args.size.trim() : undefined;
        const caps = listAvailableMediaCapabilities(store.dataDir);
        const targetCap = provider
          ? caps.imageModels.find((m) => m.provider === provider.toLowerCase() && m.available)
          : caps.imageModels.find((m) => m.available);
        if (!targetCap) {
          return {
            ok: false,
            status: "confirmation_required",
            code: "MEDIA_API_KEY_REQUIRED",
            reason: provider
              ? `未配置 ${provider} 的生图 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。`
              : "未配置任何支持生图的 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。",
          };
        }
        void generateImage(store.dataDir, { prompt, provider: targetCap.provider, model, size }).catch(() => {});
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            dispatched: true,
            kind: "image",
            prompt,
            provider: targetCap.provider,
            model: model || targetCap.model,
          },
        };
      }

      case "generate_video": {
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "请提供视频生成提示词 (prompt)" };
        }
        const provider = typeof args.provider === "string" ? args.provider.trim() : undefined;
        const model = typeof args.model === "string" ? args.model.trim() : undefined;
        const durationSec = typeof args.durationSec === "number" ? args.durationSec : undefined;
        const caps = listAvailableMediaCapabilities(store.dataDir);
        const targetCap = provider
          ? caps.videoModels.find((m) => m.provider === provider.toLowerCase() && m.available)
          : caps.videoModels.find((m) => m.available);
        if (!targetCap) {
          return {
            ok: false,
            status: "confirmation_required",
            code: "MEDIA_API_KEY_REQUIRED",
            reason: provider
              ? `未配置 ${provider} 的视频生成 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。`
              : "未配置任何支持视频生成的 API Key，请在「设置 → AI 引擎账号」或密钥保险箱中配置。",
          };
        }
        void generateVideo(store.dataDir, { prompt, provider: targetCap.provider, model, durationSec }).catch(() => {});
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            dispatched: true,
            kind: "video",
            prompt,
            provider: targetCap.provider,
            model: model || targetCap.model,
          },
        };
      }

      case "im_read_messages": {
        const connected = listImPlugins(store.dataDir).filter((p) => p.connected && p.enabled);
        const requested = typeof args.pluginId === "string" ? args.pluginId.trim() : "";
        const targetPlugin = requested && isImPluginId(requested)
          ? requested
          : connected[0]?.id;
        if (!targetPlugin) {
          return {
            ok: false,
            status: "confirmation_required",
            code: "IM_PLUGIN_NOT_CONNECTED",
            reason: "当前尚未连接任何外部 IM 插件（Telegram / 飞书 / Lark / iMessage），请前往「设置 → IM 插件」完成连接。",
          };
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: {
            pluginId: targetPlugin,
            query: typeof args.query === "string" ? args.query : "",
            limit: typeof args.limit === "number" ? args.limit : 20,
            connectedPlugins: connected.map((p) => ({ id: p.id, name: p.name, accountLabel: p.accountLabel })),
          },
        };
      }

      case "browser_status": {
        const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : threadId;
        const botName = typeof args.botName === "string" && args.botName.trim() ? args.botName.trim() : bot.name;
        consumeApprovedOnceIfNeeded();
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "status", roomId, botName },
        };
      }

      case "browser_navigate": {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : threadId;
        const botName = typeof args.botName === "string" && args.botName.trim() ? args.botName.trim() : bot.name;
        const revealScreen = args.revealScreen === true;
        const check = validateBrowserUrl(url);
        if (!check.ok) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: check.error };
        }
        const sensitive = classifySensitiveBrowserAction("browser_navigate", args, check.url);
        if (sensitive && !hasBoundBrowserOnceApproval) {
          return recordCardResult(
            { allowed: false, requiresConfirmation: true, code: "BOT_CALL_POLICY", surface: "browser", reason: sensitive.reason },
            sensitive.origin,
            {
              bindOperation: true,
              sensitiveAction: { category: sensitive.category, origin: sensitive.origin, tool: sensitive.tool },
            },
          );
        }
        consumeApprovedOnceIfNeeded();
        if (!input._skipAsyncDispatch) {
          void navigateLiveBrowser(check.url, store.dataDir, { roomId, botName, revealScreen }).catch(() => {});
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "navigate", url: check.url, roomId, botName, revealScreen },
        };
      }

      case "browser_screenshot": {
        const format = args.format === "png" ? "png" : "jpeg";
        const quality = typeof args.quality === "number" ? args.quality : undefined;
        const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : threadId;
        const botName = typeof args.botName === "string" && args.botName.trim() ? args.botName.trim() : bot.name;
        const revealScreen = args.revealScreen === true;
        consumeApprovedOnceIfNeeded();
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "screenshot", format, quality, roomId, botName, revealScreen },
        };
      }

      case "browser_action": {
        const action = typeof args.action === "string" ? args.action.trim() : "";
        const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : threadId;
        const botName = typeof args.botName === "string" && args.botName.trim() ? args.botName.trim() : bot.name;
        const revealScreen = args.revealScreen === true;
        if (!action) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "browser_action 需要指定 action" };
        }
        const currentUrl =
          getLiveBrowserRoomUrl(roomId) ||
          (typeof args.pageUrl === "string" && args.pageUrl.trim()) ||
          (typeof args.url === "string" && args.url.trim()) ||
          "";
        const sensitive = classifySensitiveBrowserAction("browser_action", args, currentUrl);
        if (sensitive && !hasBoundBrowserOnceApproval) {
          return recordCardResult(
            { allowed: false, requiresConfirmation: true, code: "BOT_CALL_POLICY", surface: "browser", reason: sensitive.reason },
            sensitive.origin,
            {
              bindOperation: true,
              sensitiveAction: { category: sensitive.category, origin: sensitive.origin, tool: sensitive.tool },
            },
          );
        }
        consumeApprovedOnceIfNeeded();
        const payload = {
          ...(args as unknown as LiveBrowserActionPayload),
          action: action as LiveBrowserActionType,
          roomId,
          botName,
          revealScreen,
        };
        if (!input._skipAsyncDispatch) {
          void dispatchLiveBrowserAction(payload, store.dataDir).catch(() => {});
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action, roomId, botName, revealScreen },
        };
      }

      case "browser_click": {
        const x = Number(args.x);
        const y = Number(args.y);
        const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : threadId;
        const botName = typeof args.botName === "string" && args.botName.trim() ? args.botName.trim() : bot.name;
        const revealScreen = args.revealScreen === true;
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "browser_click 需要有效的 x, y 坐标" };
        }
        const currentUrl =
          getLiveBrowserRoomUrl(roomId) ||
          (typeof args.pageUrl === "string" && args.pageUrl.trim()) ||
          "";
        const sensitive = classifySensitiveBrowserAction("browser_click", args, currentUrl);
        if (sensitive && !hasBoundBrowserOnceApproval) {
          return recordCardResult(
            { allowed: false, requiresConfirmation: true, code: "BOT_CALL_POLICY", surface: "browser", reason: sensitive.reason },
            sensitive.origin,
            {
              bindOperation: true,
              sensitiveAction: { category: sensitive.category, origin: sensitive.origin, tool: sensitive.tool },
            },
          );
        }
        consumeApprovedOnceIfNeeded();
        if (!input._skipAsyncDispatch) {
          void dispatchLiveBrowserAction({ action: "click", x, y, roomId, botName, revealScreen }, store.dataDir).catch(() => {});
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "click", x, y, roomId, botName, revealScreen },
        };
      }

      case "browser_type": {
        const text = typeof args.text === "string" ? args.text : "";
        const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : threadId;
        const botName = typeof args.botName === "string" && args.botName.trim() ? args.botName.trim() : bot.name;
        const revealScreen = args.revealScreen === true;
        if (!text) {
          return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "browser_type 需要非空 text" };
        }
        const currentUrl =
          getLiveBrowserRoomUrl(roomId) ||
          (typeof args.pageUrl === "string" && args.pageUrl.trim()) ||
          "";
        const sensitive = classifySensitiveBrowserAction("browser_type", args, currentUrl);
        if (sensitive && !hasBoundBrowserOnceApproval) {
          return recordCardResult(
            { allowed: false, requiresConfirmation: true, code: "BOT_CALL_POLICY", surface: "browser", reason: sensitive.reason },
            sensitive.origin,
            {
              bindOperation: true,
              sensitiveAction: { category: sensitive.category, origin: sensitive.origin, tool: sensitive.tool },
            },
          );
        }
        consumeApprovedOnceIfNeeded();
        if (!input._skipAsyncDispatch) {
          void dispatchLiveBrowserAction({ action: "type", text, roomId, botName, revealScreen }, store.dataDir).catch(() => {});
        }
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { dispatched: true, action: "type", textLength: text.length, roomId, botName, revealScreen },
        };
      }

      case "render_pdf_template": {
        return {
          ok: true,
          status: "executed",
          code: "OK",
          data: { ready: true },
        };
      }

      default:
        return { ok: false, status: "confirmation_required", code: "UNSUPPORTED", reason: `暂不支持工具 ${input.tool}` };
    }
  });
  if (sideEffects.p2pMessageToPush) {
    pushMessageToP2pIfRegistered(store, sideEffects.p2pMessageToPush.threadId, sideEffects.p2pMessageToPush.message);
  }
  if (sideEffects.updatedDocToPush) {
    const snapAfter = store.getSnapshot();
    if ((snapAfter.friends ?? []).length > 0) {
      void getP2pSyncCoordinator(store).pushDocUpdate(sideEffects.updatedDocToPush).catch(() => {});
    }
  }
  if (result.ok && sideEffects.gateEnforcement) {
    result.data = {
      ...(result.data ?? {}),
      enforcement: sideEffects.gateEnforcement,
    };
  }
  if (result.actionCard) {
    const targetThreadId =
      (result.needsYou as { threadId?: string } | undefined)?.threadId ?? input.threadId;
    void notifyPairedMobiles({ kind: "approval", threadId: targetThreadId }, { baseDir: store.dataDir }).catch(() => {});
  }
  return result;
}

export async function invokeMediaToolAsync(
  store: ThreePaceStore,
  input: Pick<ToolInvokeInput, "tool" | "args">,
): Promise<ToolInvokeResult> {
  const args = input.args ?? {};
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!prompt) {
    return { ok: false, status: "confirmation_required", code: "INVALID_ARGS", reason: "请提供生成提示词 (prompt)" };
  }
  if (input.tool === "generate_image") {
    const res = await generateImage(store.dataDir, {
      prompt,
      provider: typeof args.provider === "string" ? args.provider : undefined,
      model: typeof args.model === "string" ? args.model : undefined,
      size: typeof args.size === "string" ? args.size : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "MEDIA_GEN_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: { ...res } };
  }
  if (input.tool === "generate_video") {
    const res = await generateVideo(store.dataDir, {
      prompt,
      provider: typeof args.provider === "string" ? args.provider : undefined,
      model: typeof args.model === "string" ? args.model : undefined,
      durationSec: typeof args.durationSec === "number" ? args.durationSec : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: "confirmation_required", code: "MEDIA_GEN_FAILED", reason: res.error };
    }
    return { ok: true, status: "executed", code: "OK", data: { ...res } };
  }
  return { ok: false, status: "confirmation_required", code: "UNSUPPORTED", reason: `暂不支持媒体工具 ${input.tool}` };
}

export async function invokeImReadMessagesAsync(
  store: ThreePaceStore,
  args?: { pluginId?: string; query?: string; limit?: number },
): Promise<ToolInvokeResult> {
  const connected = listImPlugins(store.dataDir).filter((p) => p.connected && p.enabled);
  const requested = typeof args?.pluginId === "string" ? args.pluginId.trim() : "";
  const targetPlugin =
    requested && isImPluginId(requested) ? requested : connected[0]?.id;
  if (!targetPlugin) {
    return {
      ok: false,
      status: "confirmation_required",
      code: "IM_PLUGIN_NOT_CONNECTED",
      reason: "当前尚未连接任何外部 IM 插件（Telegram / 飞书 / Lark / iMessage）。",
    };
  }
  const res = await queryImPluginMessages(store.dataDir, targetPlugin, {
    query: typeof args?.query === "string" ? args.query : "",
    limit: typeof args?.limit === "number" ? args.limit : undefined,
  });
  return {
    ok: res.ok,
    status: "executed",
    code: res.ok ? "OK" : "IM_READ_FAILED",
    ...(res.error ? { reason: res.error } : res.hint ? { reason: res.hint } : {}),
    data: { ...res },
  };
}

export async function invokeShellExecAsync(
  store: ThreePaceStore,
  input: ToolInvokeInput,
): Promise<ToolInvokeResult> {
  // Run unified permission/guardrail gate synchronously first without double-executing
  const gate = invokeRegisteredTool(store, { ...input, _skipAsyncDispatch: true });
  if (!gate.ok) {
    return gate;
  }
  const gateData = (gate.data ?? {}) as Record<string, unknown>;
  const command = typeof gateData.command === "string" ? gateData.command : "";
  const workspaceRoot =
    typeof gateData.workspaceRoot === "string" && gateData.workspaceRoot.trim()
      ? gateData.workspaceRoot.trim()
      : store.dataDir;
  const sandboxMode = (
    gateData.sandbox === "read_only" ||
    gateData.sandbox === "workspace_write" ||
    gateData.sandbox === "danger_full_access"
      ? gateData.sandbox
      : "workspace_write"
  ) as SandboxMode;
  const threadId = typeof gateData.threadId === "string" ? gateData.threadId : input.threadId ?? null;
  const botName = typeof gateData.botName === "string" ? gateData.botName : undefined;

  const procRes = await execRealProcessCommand(store, {
    command,
    cwd: workspaceRoot,
    threadId,
    actor: "agent",
    actorName: botName,
    sandbox: { mode: sandboxMode, workspaceRoot },
  });

  return {
    ok: true,
    status: "executed",
    code: "OK",
    data: {
      command,
      output: procRes.output,
      exitCode: procRes.exitCode,
      processId: procRes.process.id,
      workspaceRoot,
      tier: gateData.tier,
      sandbox: sandboxMode,
      enforcement: procRes.enforcement ?? gateData.enforcement,
    },
  };
}

export async function invokeBrowserToolAsync(
  store: ThreePaceStore,
  input: ToolInvokeInput,
): Promise<ToolInvokeResult> {
  // Run permission/guardrail gate synchronously first without double-dispatching
  const gate = invokeRegisteredTool(store, { ...input, _skipAsyncDispatch: true });
  if (!gate.ok) {
    return gate;
  }
  const args = input.args ?? {};
  const snapNow = store.getSnapshot();
  const botObj = snapNow.bots.find((b) => b.id === input.botId) ?? snapNow.bots[0];
  const roomId =
    (typeof args.roomId === "string" && args.roomId.trim()) ||
    input.threadId ||
    botObj?.dmThreadId ||
    undefined;
  const botName =
    (typeof args.botName === "string" && args.botName.trim()) ||
    botObj?.name ||
    undefined;
  switch (input.tool) {
    case "browser_status": {
      const res = await getLiveBrowserStatus(store.dataDir, { roomId });
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_navigate": {
      const tabId = typeof args.tabId === "string" && args.tabId.trim() ? args.tabId.trim() : undefined;
      const revealScreen = args.revealScreen === true;
      const res = await navigateLiveBrowser(String(args.url ?? ""), store.dataDir, {
        roomId,
        ...(tabId ? { tabId } : {}),
        botName,
        revealScreen,
      });
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_screenshot": {
      const format = args.format === "png" ? "png" : "jpeg";
      const quality = typeof args.quality === "number" ? args.quality : undefined;
      const revealScreen = args.revealScreen === true;
      const res = await captureLiveBrowserScreenshot({ format, quality, roomId, botName, revealScreen });
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_action": {
      const revealScreen = args.revealScreen === true;
      const res = await dispatchLiveBrowserAction(
        {
          ...(args as unknown as LiveBrowserActionPayload),
          action: String(args.action ?? "") as LiveBrowserActionType,
          roomId,
          botName,
          revealScreen,
        },
        store.dataDir,
      );
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_fill_credential": {
      const credRefId = typeof args.credRefId === "string" ? args.credRefId.trim() : "";
      const submit = args.submit === true;
      let currentUrl = getLiveBrowserRoomUrl(roomId);
      if (!currentUrl) {
        try {
          const st = await getLiveBrowserStatus(store.dataDir, { roomId });
          if (st.url) currentUrl = st.url;
        } catch {
          // keep empty currentUrl
        }
      }
      const redeemed = redeemCredentialRef(store.dataDir, credRefId, currentUrl);
      if (!redeemed.ok) {
        return {
          ok: false,
          status: "executed",
          code: redeemed.reason,
          reason: redeemed.error,
          data: {
            ok: false,
            loggedIn: false,
            currentUrl,
            reason: redeemed.error,
          },
        };
      }
      let filledCount = 0;
      let lastError = "";
      let postUrl = currentUrl;
      if (redeemed.username) {
        const uRes = await dispatchLiveBrowserAction(
          {
            action: "type",
            selector: 'input[type="email"], input[name="email"], input[name="username"], input[autocomplete="username"]',
            text: redeemed.username,
            roomId,
            botName,
            expectedOrigin: redeemed.origin,
            revealScreen: false,
          },
          store.dataDir,
        );
        if (uRes.ok) {
          filledCount += 1;
          if (uRes.url) postUrl = uRes.url;
        } else if (uRes.error) {
          lastError = uRes.error;
        }
      }
      if (redeemed.password) {
        const pRes = await dispatchLiveBrowserAction(
          {
            action: "type",
            selector: 'input[type="password"], input[name="password"], input[autocomplete="current-password"]',
            text: redeemed.password,
            roomId,
            botName,
            expectedOrigin: redeemed.origin,
            revealScreen: false,
          },
          store.dataDir,
        );
        if (pRes.ok) {
          filledCount += 1;
          if (pRes.url) postUrl = pRes.url;
        } else if (pRes.error) {
          lastError = pRes.error;
        }
      }
      if (submit && filledCount > 0) {
        const sRes = await dispatchLiveBrowserAction(
          {
            action: "key",
            key: "Enter",
            roomId,
            botName,
            expectedOrigin: redeemed.origin,
            revealScreen: false,
          },
          store.dataDir,
        );
        if (sRes.url) postUrl = sRes.url;
        if (!sRes.ok && sRes.error) {
          lastError = sRes.error;
        }
      }
      const ok = filledCount > 0;
      return {
        ok,
        status: "executed",
        code: ok ? "OK" : "BROWSER_FILL_FAILED",
        ...(!ok && lastError ? { reason: lastError } : {}),
        data: {
          ok,
          loggedIn: ok,
          currentUrl: getLiveBrowserRoomUrl(roomId) || postUrl,
          ...(!ok && lastError ? { reason: lastError } : {}),
        },
      };
    }
    case "browser_click": {
      const revealScreen = args.revealScreen === true;
      const res = await dispatchLiveBrowserAction(
        { action: "click", x: Number(args.x), y: Number(args.y), roomId, botName, revealScreen },
        store.dataDir,
      );
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    case "browser_type": {
      const revealScreen = args.revealScreen === true;
      const res = await dispatchLiveBrowserAction(
        { action: "type", text: String(args.text ?? ""), roomId, botName, revealScreen },
        store.dataDir,
      );
      return {
        ok: res.ok,
        status: "executed",
        code: res.ok ? "OK" : "BROWSER_ERROR",
        ...(res.error ? { reason: res.error } : {}),
        data: { ...res },
      };
    }
    default:
      return gate;
  }
}

export async function invokeRequestLoginCardAsync(
  store: ThreePaceStore,
  input: ToolInvokeInput,
): Promise<ToolInvokeResult> {
  const args = input.args ?? {};
  const fdThreadId =
    (typeof input.threadId === "string" && input.threadId.trim()) ||
    (typeof args.threadId === "string" && args.threadId.trim()) ||
    "";
  const fdBotId =
    (typeof input.botId === "string" && input.botId.trim()) ||
    (typeof args.botId === "string" && args.botId.trim()) ||
    "";
  if (fdThreadId && fdBotId && getFrontDeskTurnState(fdThreadId, fdBotId)) {
    const fdVerdict = checkFrontDeskToolCall(fdThreadId, fdBotId, input.tool);
    if (!fdVerdict.allow) {
      return {
        ok: false,
        status: "confirmation_required",
        code: "FRONT_DESK_HEAVY_TOOL_BLOCKED",
        reason: `Front-desk turn cannot execute tool "${input.tool}" (${fdVerdict.reason}). Reply briefly to the user and dispatch heavy work to a background worker instead.`,
      };
    }
  }

  const rawSiteName = typeof args.siteName === "string" ? args.siteName : "";
  const rawUrl = typeof args.url === "string" ? args.url : "";
  const rawEmailHint = typeof args.emailHint === "string" ? args.emailHint : undefined;
  const rawFields = Array.isArray(args.fields) ? (args.fields as LoginChallengeField[]) : undefined;
  const rawOtpMode =
    args.otpMode === "otp_permission" || args.otpMode === "otp_manual" || args.otpMode === "credentials"
      ? args.otpMode
      : undefined;
  const hasOtpField = Boolean(rawFields?.some((f) => f && f.kind === "otp"));
  const isOtpChallenge = hasOtpField || rawOtpMode === "otp_permission" || rawOtpMode === "otp_manual";
  const rawChallengeId =
    typeof args.challengeId === "string" && args.challengeId.trim() ? args.challengeId.trim() : "";
  const rawChallengeStartedAt =
    typeof args.challengeStartedAt === "number" && Number.isFinite(args.challengeStartedAt)
      ? args.challengeStartedAt
      : undefined;
  const hasChallengeMetadata = Boolean(rawChallengeId || rawChallengeStartedAt !== undefined);

  if (input.tool !== "request_login_card" || !isOtpChallenge || !hasChallengeMetadata) {
    return invokeRegisteredTool(store, input);
  }

  const roomId = fdThreadId || "default";
  const targetOrigin = normalizeCredentialOrigin(rawUrl || rawSiteName);
  const liveBrowserOrigin = normalizeCredentialOrigin(getLiveBrowserRoomUrl(roomId));
  const challengeKey: OtpChallengeKey = {
    site: rawSiteName || rawUrl || targetOrigin,
    account: rawEmailHint?.trim() ?? "",
    challengeId: rawChallengeId || `chal_${roomId}_${rawChallengeStartedAt ?? Date.now()}`,
    challengeStartedAt: rawChallengeStartedAt ?? Date.now(),
  };

  const deps = createStoreOtpResolverDeps(store, {
    hasConnectedGmail: () => hasConnectedComposioEmailSync(store),
    fetchGmailMessages: async () => ({ ok: false }),
  });
  const boundRes = await resolveBoundOtp(
    challengeKey,
    { allowOnce: args.allowOnce === true },
    deps,
    otpChallengeLedger,
  );

  if (boundRes.status === "resolved") {
    const otpFieldName = rawFields?.find((f) => f.kind === "otp")?.name ?? "otp";
    const redeemedCode = otpChallengeLedger.redeemRef(boundRes.otpRefId, challengeKey);
    if (redeemedCode) {
      if (!input._skipAsyncDispatch && targetOrigin && liveBrowserOrigin && liveBrowserOrigin === targetOrigin) {
        await dispatchLiveBrowserAction(
          {
            action: "type",
            selector: `input[name="${otpFieldName}"], input[id="${otpFieldName}"], input[autocomplete="one-time-code"]`,
            text: redeemedCode,
            roomId,
            expectedOrigin: targetOrigin,
            revealScreen: false,
          },
          store.dataDir,
        ).catch(() => {});
      }
      return {
        ok: true,
        status: "executed",
        code: "OK",
        data: {
          otpAutoFilled: true,
          tier: 1,
          otpRefId: boundRes.otpRefId,
          sourceLabel: boundRes.sourceLabel,
          filledFields: [otpFieldName],
        },
      };
    }
  }

  let resolvedOtpMode: "credentials" | "otp_permission" | "otp_manual" | undefined = rawOtpMode;
  let resolvedOtpSourceHint = typeof args.otpSourceHint === "string" ? args.otpSourceHint : undefined;
  let resolvedCanFetchEmailOtp = args.canFetchEmailOtp === true;
  if (boundRes.status === "permission_required") {
    resolvedOtpMode = "otp_permission";
    resolvedOtpSourceHint = boundRes.otpSourceHint;
    resolvedCanFetchEmailOtp = true;
  } else {
    resolvedOtpMode = "otp_manual";
    resolvedCanFetchEmailOtp = false;
  }

  const cardRes = createLoginChallengeCard(store, {
    threadId: fdThreadId || input.threadId,
    botId: fdBotId || input.botId,
    appId: typeof args.appId === "string" ? args.appId : undefined,
    siteName: rawSiteName,
    url: rawUrl,
    fields: rawFields,
    canFetchEmailOtp: resolvedCanFetchEmailOtp,
    emailHint: rawEmailHint,
    actionSummary: typeof args.actionSummary === "string" ? args.actionSummary : undefined,
    rememberable: args.rememberable !== false,
    otpMode: resolvedOtpMode,
    otpSourceHint: resolvedOtpSourceHint,
  });
  if (!cardRes.ok) {
    return {
      ok: false,
      status: "login_required",
      code: boundRes.status === "ambiguous_ask_human" ? "AMBIGUOUS_OTP_ASK_HUMAN" : "INVALID_ARGS",
      reason: cardRes.error,
      ...(boundRes.status === "ambiguous_ask_human"
        ? { data: { status: "ambiguous_ask_human", candidateCount: boundRes.candidateCount } }
        : {}),
    };
  }
  return {
    ok: true,
    status: "login_required",
    code: boundRes.status === "ambiguous_ask_human" ? "AMBIGUOUS_OTP_ASK_HUMAN" : "LOGIN_CHALLENGE_REQUIRED",
    reason: cardRes.card.actionSummary,
    actionCard: cardRes.card,
    needsYou: cardRes.needsYou,
    data: {
      cardId: cardRes.card.id,
      messageId: cardRes.message.id,
      threadId: cardRes.threadId,
      ...(boundRes.status === "ambiguous_ask_human"
        ? {
            status: "ambiguous_ask_human",
            otpStatus: "ambiguous_ask_human",
            candidateCount: boundRes.candidateCount,
          }
        : {}),
    },
  };
}

function botBelongsToThread(snap: AppBootstrapSnapshot, botId: string | undefined, threadId: string): boolean {
  if (!botId) return false;
  const bot = snap.bots.find((b) => b.id === botId);
  if (!bot) return false;
  if (bot.dmThreadId === threadId) return true;
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread || thread.kind !== "group") return false;
  const group = snap.groups.find((g) => g.id === thread.targetId || (g as { threadId?: string }).threadId === threadId);
  return Boolean(group && (group as { memberBotIds?: string[] }).memberBotIds?.includes(botId));
}

export async function invokeRenderPdfTemplateAsync(
  store: ThreePaceStore,
  input: ToolInvokeInput,
): Promise<ToolInvokeResult> {
  const gate = invokeRegisteredTool(store, { ...input, _skipAsyncDispatch: true });
  if (!gate.ok) {
    return gate;
  }
  const args = input.args ?? {};
  // The receiving thread is part of the authorization: the session-bound thread wins and cannot be overridden by
  // `args.threadId`; without a bound thread only a thread the bot belongs to may be named.
  const argThread = typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : null;
  const boundThread = typeof input.threadId === "string" && input.threadId.trim() ? input.threadId.trim() : null;
  if (argThread && boundThread && argThread !== boundThread) {
    return { ok: false, status: "executed", code: "CALLER_IDENTITY_MISMATCH", reason: "threadId 与 MCP 会话绑定的会话不一致" };
  }
  if (argThread && !boundThread && !botBelongsToThread(store.getSnapshotReadOnly(), input.botId, argThread)) {
    return { ok: false, status: "executed", code: "CALLER_IDENTITY_MISMATCH", reason: "Bot 不在指定的会话中" };
  }
  const res = await renderPdfTemplateAndSend(store, {
    docId: typeof args.docId === "string" ? args.docId : undefined,
    docTitle: typeof args.docTitle === "string" ? args.docTitle : undefined,
    pageName: typeof args.pageName === "string" ? args.pageName : undefined,
    pageIndex: typeof args.pageIndex === "number" ? args.pageIndex : undefined,
    allPages: typeof args.allPages === "boolean" ? args.allPages : undefined,
    overrides:
      args.overrides && typeof args.overrides === "object" && !Array.isArray(args.overrides)
        ? (args.overrides as Record<string, unknown>)
        : undefined,
    customHtml: typeof args.customHtml === "string" ? args.customHtml : undefined,
    filename: typeof args.filename === "string" ? args.filename : undefined,
    sendToThread: typeof args.sendToThread === "boolean" ? args.sendToThread : undefined,
    messageText: typeof args.messageText === "string" ? args.messageText : undefined,
    botId: input.botId,
    threadId: boundThread ?? argThread ?? undefined,
    projectId: input.projectId,
  });
  if (!res.ok && res.approval) {
    // ACL denial: surface the approval card (never a silent failure); nothing was read, rendered or written
    return {
      ok: false,
      status: "confirmation_required",
      code: res.code ?? "FORBIDDEN_NEEDS_APPROVAL",
      reason: res.error ?? "需要授权",
      actionCard: res.approval.actionCard,
      needsYou: res.approval.needsYou,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: "executed",
      code: res.code ?? "PDF_RENDER_FAILED",
      reason: res.error ?? "PDF 模板渲染失败",
      data: { ...res },
    };
  }
  return {
    ok: true,
    status: "executed",
    code: "OK",
    data: { ...res },
  };
}

const SUPPORTED_IMPORT_EXTENSIONS = new Set([".pdf", ".md", ".txt", ".csv", ".json", ".zip", ".docx", ".xlsx", ".pptx"]);
const BINARY_FILE_DOC_EXTENSIONS = new Set([".zip", ".docx", ".xlsx", ".pptx"]);
const SKIPPED_IMPORT_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "__pycache__"]);
const MAX_IMPORT_DIR_DEPTH = 3;
const MAX_IMPORT_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_TEXT_PREVIEW_BYTES = 64 * 1024;

function resolveUserLocalPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
  return path.resolve(trimmed);
}

interface CollectedLocalFile {
  filePath: string;
  /** Relative subdirectory segments under the imported root directory (empty for direct files or top-level files). */
  subDirSegments: string[];
}

function collectSupportedLocalFilesWithHierarchy(inputPaths: string[]): CollectedLocalFile[] {
  const collected: CollectedLocalFile[] = [];
  const seen = new Set<string>();

  const walk = (targetPath: string, depth: number, subDirSegments: string[]) => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(targetPath);
    } catch {
      return;
    }
    if (stat.isFile()) {
      const ext = path.extname(targetPath).toLowerCase();
      if (SUPPORTED_IMPORT_EXTENSIONS.has(ext) && !seen.has(targetPath)) {
        seen.add(targetPath);
        collected.push({ filePath: targetPath, subDirSegments });
      }
      return;
    }
    if (stat.isDirectory() && depth < MAX_IMPORT_DIR_DEPTH) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(targetPath, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || SKIPPED_IMPORT_DIRS.has(entry.name)) continue;
        const nextPath = path.join(targetPath, entry.name);
        const nextSegments = entry.isDirectory() ? [...subDirSegments, entry.name] : subDirSegments;
        walk(nextPath, depth + 1, nextSegments);
      }
    }
  };

  for (const rawPath of inputPaths) {
    walk(resolveUserLocalPath(rawPath), 0, []);
  }
  return collected;
}

export interface ImportLocalFilesToDocsInput {
  paths: string[];
  projectId?: string;
  category?: string;
  parentId?: string | null;
  visibility?: "private" | "shared";
  mode?: "import_docs" | "mount_folder";
  createdByBotId?: string | null;
}

export interface ImportLocalFilesToDocsResult {
  ok: true;
  importedCount: number;
  skippedCount: number;
  docs: Array<{ id: string; title: string; kind: DocItem["kind"]; category?: string; parentId?: string | null }>;
  docRefs?: MessageDocRef[];
  mountedFolders?: MountedFolder[];
}

export function importLocalFilesToDocs(
  store: ThreePaceStore,
  input: ImportLocalFilesToDocsInput,
): ImportLocalFilesToDocsResult {
  const projectId = input.projectId?.trim() || null;
  const category = input.category?.trim() || undefined;
  const visibility: "private" | "shared" = input.visibility === "shared" ? "shared" : "private";
  const mode = input.mode === "mount_folder" ? "mount_folder" : "import_docs";

  if (mode === "mount_folder") {
    let importedCount = 0;
    let skippedCount = 0;
    const mounted: MountedFolder[] = [];
    store.mutate("local_folders_mounted", (snap) => {
      const now = Date.now();
      for (const rawPath of input.paths) {
        const resolved = resolveUserLocalPath(rawPath);
        if (isLegacyWorkbenchPath(resolved)) {
          // Track 0 G7: ~/.harness3 can only be imported via the explicit archive flow.
          skippedCount += 1;
          continue;
        }
        let targetDir = resolved;
        try {
          const st = fs.statSync(resolved);
          if (st.isFile()) targetDir = path.dirname(resolved);
          else if (!st.isDirectory()) {
            skippedCount += 1;
            continue;
          }
        } catch {
          skippedCount += 1;
          continue;
        }
        const alreadyMounted = (snap.mountedFolders ?? []).some(
          (f) => path.resolve(f.rootPath) === targetDir && (f.projectId ?? null) === projectId,
        );
        if (alreadyMounted) {
          skippedCount += 1;
          continue;
        }
        const folder: MountedFolder = {
          id: makeId("fld"),
          name: path.basename(targetDir) || targetDir,
          rootPath: targetDir,
          projectId,
          addedAt: now,
        };
        snap.mountedFolders.push(folder);
        mounted.push(folder);
        importedCount += 1;
      }
    });
    return {
      ok: true,
      importedCount,
      skippedCount,
      docs: [],
      mountedFolders: mounted,
    };
  }

  const collectedFiles = collectSupportedLocalFilesWithHierarchy(input.paths);
  let importedCount = 0;
  let skippedCount = 0;
  const createdSummaries: Array<{ id: string; title: string; kind: DocItem["kind"]; category?: string; parentId?: string | null }> = [];
  const createdDocRefs: MessageDocRef[] = [];

  // Pre-check existing docs for deduplication before copying files into dataDir/attachments
  const existingDocs = store.getSnapshotReadOnly().docs ?? [];
  const requestedParentId =
    typeof input.parentId === "string" && input.parentId.trim() ? input.parentId.trim() : null;
  const validatedRootParent = requestedParentId
    ? existingDocs.find((d) => d.id === requestedParentId && d.kind === "folder")?.id ?? null
    : null;

  const existingPdfKeys = new Set(
    existingDocs
      .filter((d) => d.kind === "pdf" && typeof d.pdfFileName === "string" && d.pdfFileName.trim().length > 0)
      .map((d) => `${(d.projectId ?? "")}::${d.parentId ?? ""}::${d.pdfFileName!.trim().toLowerCase()}`),
  );
  const existingFileKeys = new Set(
    existingDocs
      .filter((d) => d.kind === "file" && typeof d.fileName === "string" && d.fileName.trim().length > 0)
      .map((d) => `${(d.projectId ?? "")}::${d.parentId ?? ""}::${d.fileName!.trim().toLowerCase()}`),
  );
  const existingTextDocKeys = new Set(
    existingDocs
      .filter((d) => d.kind === "doc")
      .map((d) => `${(d.projectId ?? "")}::${d.parentId ?? ""}::${(d.title ?? "").trim().toLowerCase()}`),
  );

  // Track existing & newly staged folders by `${parentId ?? ""}::${title.toLowerCase()}`
  const folderIdByKey = new Map<string, string>();
  for (const d of existingDocs) {
    if (d.kind === "folder" && (d.projectId ?? null) === projectId) {
      folderIdByKey.set(`${d.parentId ?? ""}::${(d.title ?? "").trim().toLowerCase()}`, d.id);
    }
  }

  const stagedDocs: Array<Omit<DocItem, "ownerId" | "ownerName" | "ownerNodeId">> = [];
  const now = Date.now();

  const ensureFolderChain = (segments: string[]): string | null => {
    let currentParentId: string | null = validatedRootParent;
    for (const seg of segments) {
      const folderTitle = seg.trim();
      if (!folderTitle) continue;
      const key = `${currentParentId ?? ""}::${folderTitle.toLowerCase()}`;
      const existingFolderId = folderIdByKey.get(key);
      if (existingFolderId) {
        currentParentId = existingFolderId;
        continue;
      }
      const newFolderId = makeId("doc");
      folderIdByKey.set(key, newFolderId);
      stagedDocs.push({
        id: newFolderId,
        title: folderTitle,
        kind: "folder",
        projectId,
        groupId: null,
        parentId: currentParentId,
        ...(category ? { category } : {}),
        visibility,
        grants: [],
        content: "",
        createdBy: input.createdByBotId ? "bot" : "person",
        createdByBotId: input.createdByBotId ?? null,
        createdAt: now,
        updatedAt: now,
      });
      currentParentId = newFolderId;
    }
    return currentParentId;
  };

  for (const { filePath, subDirSegments } of collectedFiles) {
    if (isLegacyWorkbenchPath(filePath)) {
      skippedCount += 1;
      continue;
    }
    const ext = path.extname(filePath).toLowerCase();
    const baseName = path.basename(filePath);
    const stemTitle = baseName.slice(0, baseName.length - ext.length).trim() || baseName;
    const targetParentId = ensureFolderChain(subDirSegments);

    if (ext === ".pdf") {
      const dedupeKey = `${projectId ?? ""}::${targetParentId ?? ""}::${baseName.toLowerCase()}`;
      if (existingPdfKeys.has(dedupeKey)) {
        skippedCount += 1;
        continue;
      }
      try {
        const uploaded = saveUploadedAttachment(store, {
          name: baseName,
          mimeType: "application/pdf",
          sourcePath: filePath,
        });
        existingPdfKeys.add(dedupeKey);
        stagedDocs.push({
          id: makeId("doc"),
          title: stemTitle,
          kind: "pdf",
          projectId,
          groupId: null,
          parentId: targetParentId,
          ...(category ? { category } : {}),
          visibility,
          grants: [],
          content: "",
          pdfUrl: uploaded.attachment.url,
          pdfAttachmentId: uploaded.attachment.id,
          pdfFileName: uploaded.attachment.name,
          pdfSizeBytes: uploaded.attachment.sizeBytes,
          createdBy: input.createdByBotId ? "bot" : "person",
          createdByBotId: input.createdByBotId ?? null,
          createdAt: now,
          updatedAt: now,
        });
      } catch {
        skippedCount += 1;
      }
    } else if (BINARY_FILE_DOC_EXTENSIONS.has(ext)) {
      const dedupeKey = `${projectId ?? ""}::${targetParentId ?? ""}::${baseName.toLowerCase()}`;
      if (existingFileKeys.has(dedupeKey)) {
        skippedCount += 1;
        continue;
      }
      try {
        const mimeType = inferMimeTypeFromPath(baseName);
        const uploaded = saveUploadedAttachment(store, {
          name: baseName,
          mimeType,
          sourcePath: filePath,
        });
        existingFileKeys.add(dedupeKey);
        stagedDocs.push({
          id: makeId("doc"),
          title: stemTitle,
          kind: "file",
          projectId,
          groupId: null,
          parentId: targetParentId,
          ...(category ? { category } : {}),
          visibility,
          grants: [],
          content: "",
          fileUrl: uploaded.attachment.url,
          fileAttachmentId: uploaded.attachment.id,
          fileName: uploaded.attachment.name,
          fileSizeBytes: uploaded.attachment.sizeBytes,
          fileMime: uploaded.attachment.mimeType,
          createdBy: input.createdByBotId ? "bot" : "person",
          createdByBotId: input.createdByBotId ?? null,
          createdAt: now,
          updatedAt: now,
        });
      } catch {
        skippedCount += 1;
      }
    } else {
      const dedupeKey = `${projectId ?? ""}::${targetParentId ?? ""}::${stemTitle.toLowerCase()}`;
      if (existingTextDocKeys.has(dedupeKey)) {
        skippedCount += 1;
        continue;
      }
      try {
        const st = fs.statSync(filePath);
        if (st.size > MAX_IMPORT_TEXT_BYTES) {
          skippedCount += 1;
          continue;
        }
        const content = fs.readFileSync(filePath, "utf8");
        existingTextDocKeys.add(dedupeKey);
        stagedDocs.push({
          id: makeId("doc"),
          title: stemTitle,
          kind: "doc",
          projectId,
          groupId: null,
          parentId: targetParentId,
          ...(category ? { category } : {}),
          visibility,
          grants: [],
          content,
          createdBy: input.createdByBotId ? "bot" : "person",
          createdByBotId: input.createdByBotId ?? null,
          createdAt: now,
          updatedAt: now,
        });
      } catch {
        skippedCount += 1;
      }
    }
  }

  if (stagedDocs.length > 0 || category) {
    store.mutate("local_files_imported_to_docs", (snap) => {
      if (category) {
        const cats = (snap.docCategories ??= []);
        if (!cats.includes(category)) {
          cats.push(category);
        }
      }
      for (const staged of stagedDocs) {
        const doc: DocItem = {
          ...staged,
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          ...(snap.me.irohNodeId ? { ownerNodeId: snap.me.irohNodeId } : {}),
        };
        snap.docs.unshift(doc);
        if (doc.kind !== "folder") {
          importedCount += 1;
        }
        createdSummaries.push({
          id: doc.id,
          title: doc.title,
          kind: doc.kind,
          ...(doc.category ? { category: doc.category } : {}),
          parentId: doc.parentId ?? null,
        });
        if (createdDocRefs.length < 20) {
          createdDocRefs.push({
            docId: doc.id,
            title: doc.title,
            kind: doc.kind,
            action: "imported",
          });
        }
      }
    });
  }

  return {
    ok: true,
    importedCount,
    skippedCount,
    docs: createdSummaries,
    ...(createdDocRefs.length > 0 ? { docRefs: createdDocRefs } : {}),
  };
}

// ---------------------------------------------------------------------------
// Native 3pace Doc / Sheet MCP tools (list_docs, read_doc, create_doc, update_doc)
// ---------------------------------------------------------------------------

export type SheetCellInput = string | number | boolean | Partial<SheetCell>;

export interface SheetTabInput {
  id?: string;
  title: string;
  rows: Array<Array<SheetCellInput>>;
  frozenRows?: number;
  frozenCols?: number;
  colWidths?: Record<number, number>;
}

export interface UpdateSheetCellsInput {
  tabTitle: string;
  updates: Array<{ row: number; col: number; value: string }>;
}

const ALLOWED_CREATE_DOC_KINDS = new Set<DocKind>(["doc", "sheet", "pdf_template", "board", "slide", "pdf", "file", "folder"]);

function wouldCreateWorkspaceFolderCycle(docs: DocItem[], docId: string, candidateParentId: string | null): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === docId) return true;
  const byId = new Map(docs.map((d) => [d.id, d]));
  const visited = new Set<string>([docId]);
  let curr: string | null | undefined = candidateParentId;
  while (curr) {
    if (visited.has(curr)) return true;
    visited.add(curr);
    curr = byId.get(curr)?.parentId ?? null;
  }
  return false;
}

function normalizeSheetCellInput(cell: unknown): SheetCell {
  if (typeof cell === "string") return { raw: cell };
  if (typeof cell === "number" || typeof cell === "boolean") return { raw: String(cell) };
  if (cell && typeof cell === "object" && !Array.isArray(cell)) {
    const obj = cell as Record<string, unknown>;
    const rawVal =
      typeof obj.raw === "string"
        ? obj.raw
        : obj.raw !== undefined && obj.raw !== null
          ? String(obj.raw)
          : typeof obj.value === "string"
            ? obj.value
            : obj.value !== undefined && obj.value !== null
              ? String(obj.value)
              : "";
    const out: SheetCell = { raw: rawVal };
    if (obj.align === "left" || obj.align === "center" || obj.align === "right") out.align = obj.align;
    if (typeof obj.bold === "boolean") out.bold = obj.bold;
    if (obj.format === "plain" || obj.format === "number" || obj.format === "currency_usd" || obj.format === "percent") {
      out.format = obj.format;
    }
    if (obj.tone === "default" || obj.tone === "muted" || obj.tone === "subtle") out.tone = obj.tone;
    return out;
  }
  return { raw: "" };
}

function normalizeSheetTabInput(raw: SheetTabInput, fallbackIndex = 0, existing?: SheetTab): SheetTab {
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : existing?.id ?? makeId("tab");
  const title =
    typeof raw.title === "string" && raw.title.trim()
      ? raw.title.trim()
      : existing?.title ?? `Sheet${fallbackIndex + 1}`;
  const frozenRows =
    typeof raw.frozenRows === "number" && Number.isFinite(raw.frozenRows)
      ? Math.max(0, Math.floor(raw.frozenRows))
      : existing?.frozenRows ?? 1;
  const frozenCols =
    typeof raw.frozenCols === "number" && Number.isFinite(raw.frozenCols)
      ? Math.max(0, Math.floor(raw.frozenCols))
      : existing?.frozenCols ?? 0;
  const colWidths =
    raw.colWidths && typeof raw.colWidths === "object" && !Array.isArray(raw.colWidths)
      ? { ...raw.colWidths }
      : existing?.colWidths
        ? { ...existing.colWidths }
        : {};
  const rows: SheetCell[][] = Array.isArray(raw.rows)
    ? raw.rows.map((r) => (Array.isArray(r) ? r.map(normalizeSheetCellInput) : []))
    : existing?.rows
      ? structuredClone(existing.rows)
      : [];
  return { id, title, frozenRows, frozenCols, colWidths, rows };
}

function findWorkspaceDocByIdOrTitle(docs: DocItem[], docId?: string, docTitle?: string): DocItem | undefined {
  const id = docId?.trim();
  if (id) {
    return docs.find((d) => d.id === id);
  }
  const title = docTitle?.trim();
  if (!title) return undefined;
  const q = title.toLowerCase();

  // 1. Exact case-insensitive match
  const exact = docs.find((d) => (d.title ?? "").trim().toLowerCase() === q);
  if (exact) return exact;

  // 2. Substring match (prefer smallest title length diff, then most recently updated)
  const substrMatches = docs.filter((d) => {
    const t = (d.title ?? "").trim().toLowerCase();
    return Boolean(t) && (t.includes(q) || q.includes(t));
  });
  if (substrMatches.length > 0) {
    substrMatches.sort((a, b) => {
      const diffA = Math.abs((a.title ?? "").length - title.length);
      const diffB = Math.abs((b.title ?? "").length - title.length);
      if (diffA !== diffB) return diffA - diffB;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
    return substrMatches[0];
  }

  // 3. Token overlap fuzzy match
  const tokens = q.split(/[\s\-_/·,.，。]+/).filter((tok) => tok.length >= 2);
  if (tokens.length > 0) {
    let best: DocItem | undefined;
    let bestScore = 0;
    for (const d of docs) {
      const t = (d.title ?? "").toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (t.includes(tok)) score += tok.length;
      }
      if (score > bestScore || (score > 0 && score === bestScore && (d.updatedAt ?? 0) > (best?.updatedAt ?? 0))) {
        best = d;
        bestScore = score;
      }
    }
    if (best) return best;
  }

  return undefined;
}

export function listWorkspaceDocs(
  store: ThreePaceStore,
  input: { projectId?: string; category?: string; kind?: string; parentId?: string | null; query?: string; limit?: number },
) {
  const snap = store.getSnapshotReadOnly();
  const projectId = input.projectId?.trim() || "";
  const category = input.category?.trim().toLowerCase() || "";
  const kind = input.kind?.trim() || "";
  const hasParentIdFilter = Object.prototype.hasOwnProperty.call(input, "parentId") && input.parentId !== undefined;
  const parentIdFilter =
    typeof input.parentId === "string" && input.parentId.trim() ? input.parentId.trim() : null;
  const query = input.query?.trim().toLowerCase() || "";
  const limit =
    typeof input.limit === "number" && Number.isFinite(input.limit)
      ? Math.max(1, Math.min(200, Math.round(input.limit)))
      : 50;

  const filtered = (snap.docs ?? [])
    .filter((d) => {
      if (projectId && (d.projectId ?? "") !== projectId) return false;
      if (category && (d.category ?? "").trim().toLowerCase() !== category) return false;
      if (kind && d.kind !== kind) return false;
      if (hasParentIdFilter && (d.parentId ?? null) !== parentIdFilter) return false;
      if (query) {
        const hay = [
          d.title ?? "",
          d.category ?? "",
          d.pdfFileName ?? "",
          d.fileName ?? "",
          ...(d.sheets ?? []).map((s) => s.title ?? ""),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    })
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

  const docs = filtered.slice(0, limit).map((d) => ({
    id: d.id,
    title: d.title,
    kind: d.kind,
    ...(d.category ? { category: d.category } : {}),
    projectId: d.projectId ?? null,
    parentId: d.parentId ?? null,
    visibility: d.visibility,
    updatedAt: d.updatedAt,
    ...(d.sheets && d.sheets.length > 0 ? { sheetTabs: d.sheets.map((s) => s.title) } : {}),
    ...(d.pdfFileName ? { pdfFileName: d.pdfFileName } : {}),
    ...(d.fileName ? { fileName: d.fileName } : {}),
    ...(d.fileMime ? { fileMime: d.fileMime } : {}),
    ...(typeof d.fileSizeBytes === "number" ? { fileSizeBytes: d.fileSizeBytes } : {}),
  }));

  return { ok: true as const, total: filtered.length, docs };
}

/** Read authorisation of a tool doc read; null when allowed, else an approval-card result (never a silent refusal). */
function refuseToolDocRead(store: ThreePaceStore, input: ToolInvokeInput, doc: DocItem): ToolInvokeResult | null {
  const snap = store.getSnapshotReadOnly();
  const actor = { ...resolveVaultActor(snap, input.callerUserId), ...(input.botId ? { botId: input.botId } : {}) };
  const decision = evaluateDocAccess(snap, doc, actor, "read");
  if (decision.allowed) return null;
  const bot = input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined;
  const approval =
    actor.botId && bot?.callPolicy?.allowChatAndRead === false
      ? requestBotWriteApproval(store, actor as typeof actor & { botId: string }, doc.title, decision.reason, "file_read")
      : requestDocApproval(store, doc, actor, "read", decision.reason);
  const card = approval as { actionCard?: unknown; needsYou?: unknown };
  return { ok: false, status: "confirmation_required", code: "FILE_ACCESS_REQUIRED", reason: decision.reason, actionCard: card.actionCard, needsYou: card.needsYou };
}

function readSheetRangeForTool(
  store: ThreePaceStore,
  input: ToolInvokeInput,
  args: Record<string, unknown>,
): { ok: true; doc: Record<string, unknown> } | { ok: false; code: string; reason: string } {
  const snap = store.getSnapshotReadOnly();
  const doc = findWorkspaceDocByIdOrTitle(snap.docs ?? [], typeof args.docId === "string" ? args.docId : undefined, typeof args.docTitle === "string" ? args.docTitle : undefined);
  if (!doc) return { ok: false, code: "NOT_FOUND", reason: "Document not found" };
  const range = String(args.range);
  // a syntax check reveals nothing about the document: reject malformed ranges before the ACL
  const parsed = parseA1Range(range);
  if (!parsed) return { ok: false, code: "BAD_RANGE", reason: `无效的区域：${range.slice(0, 80)}` };
  const callerUserId = input.callerUserId || snap.me.id;
  const fa = checkFileAccess({ doc, userId: callerUserId, userProjectIds: getUserProjectIds(snap, callerUserId), requiredAccess: "read" });
  if (!fa.allowed) return { ok: false, code: "FILE_ACCESS_REQUIRED", reason: "无权读取该表格" };
  const bot = input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined;
  if (bot && bot.callPolicy?.allowChatAndRead === false) return { ok: false, code: "BOT_NO_READ", reason: `${bot.name} 未被授权读取文件` };
  if (doc.kind !== "sheet" || !doc.sheets?.length) return { ok: false, code: "BAD_RANGE", reason: "range 只适用于表格" };
  const tab = parsed.sheet
    ? doc.sheets.find((t) => t.title.toLowerCase() === parsed.sheet!.toLowerCase())
    : typeof args.sheetTab === "string"
      ? doc.sheets.find((t) => t.title.toLowerCase() === String(args.sheetTab).toLowerCase())
      : doc.sheets[0];
  if (!tab) return { ok: false, code: "SHEET_TAB_NOT_FOUND", reason: `Sheet tab not found. Available tabs: ${doc.sheets.map((t) => t.title).join(", ")}` };
  const summary = summarizeRange(doc.sheets, tab.id, range);
  if (!summary) return { ok: false, code: "BAD_RANGE", reason: `无效的区域：${range.slice(0, 80)}` };
  return {
    ok: true,
    doc: {
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      sheetTabs: doc.sheets.map((t, index) => ({ id: t.id, name: t.title, title: t.title, index })),
      sheets: doc.sheets.map((t, index) => ({ id: t.id, name: t.title, title: t.title, index })),
      headVersionId: store.vault?.getHead(doc.id)?.versionId ?? null,
      selection: { ...summary, text: renderRangeSummary(summary) },
    },
  };
}

const LEGACY_SHAPES = new Set(["rect", "pill", "note", "ellipse", "diamond", "text"]);
const clampNum = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/** ids of the live (non-ghost) elements of a board — the legal targets of a legacy connect */
function boardLiveTopologyIds(snap: AppBootstrapSnapshot, doc: DocItem): Set<string> {
  return new Set(liveElements(boardSceneOf(snap, doc)).filter((e) => !ghostMark(e)).map((e) => e.id));
}

/**
 * Legacy `board_ops { node }` → structured ops: one add_node (+ connect to existing nodes). Unknown connect
 * targets are skipped (old callers sent ids freely); no node = nothing to propose.
 */
function legacyBoardNodeOps(raw: unknown, liveIds: Set<string>): { ok: true; ops: BoardOp[]; summary: string } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "board_ops 需要 node（或改用 board_apply_ops）" };
  const n = raw as Record<string, unknown>;
  const tempId = "legacy_node";
  const label = String(n.label ?? "新节点").slice(0, BOARD_OPS_LIMITS.maxLabel);
  const ops: unknown[] = [
    {
      op: "add_node",
      tempId,
      // keep the caller's own node id (later legacy calls connect to it); a taken / malformed id falls back to a
      // generated one inside applyBoardOps
      ...(typeof n.id === "string" && BOARD_CALLER_ID_RE.test(n.id) ? { id: n.id } : {}),
      shape: typeof n.kind === "string" && LEGACY_SHAPES.has(n.kind) ? n.kind : "rect",
      label,
      ...(typeof n.sublabel === "string" ? { sublabel: n.sublabel.slice(0, BOARD_OPS_LIMITS.maxLabel) } : {}),
      x: clampNum(n.x, -1e6, 1e6, 120),
      y: clampNum(n.y, -1e6, 1e6, 120),
      w: clampNum(n.w, 8, 4000, 200),
      h: clampNum(n.h, 8, 4000, 80),
    },
  ];
  const targets = Array.isArray(n.connectToIds) ? n.connectToIds.filter((t): t is string => typeof t === "string" && liveIds.has(t)) : [];
  for (const to of [...new Set(targets)].slice(0, 50)) ops.push({ op: "connect", from: tempId, to });
  const parsed = parseBoardOps(ops);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  return { ok: true, ops: parsed.ops, summary: `AI 白板提案：新增节点「${label}」` };
}

/** Read gate of `read_doc` for boards: null = allowed (or not a board); otherwise a refusal without board data. */
function boardReadDenial(store: ThreePaceStore, input: ToolInvokeInput, target: { docId?: string; docTitle?: string }): ToolInvokeResult | null {
  if (!target.docId?.trim() && !target.docTitle?.trim()) return null;
  const snap = store.getSnapshotReadOnly();
  const doc = findWorkspaceDocByIdOrTitle(snap.docs ?? [], target.docId, target.docTitle);
  if (!doc || doc.kind !== "board") return null;
  if (input.requestUntrusted) {
    return { ok: false, status: "confirmation_required", code: "PAIRING_REQUIRED", reason: "需要配对令牌才能读取白板" };
  }
  const actor: VaultActor = { ...resolveVaultActor(snap, input.callerUserId), ...(input.botId ? { botId: input.botId } : {}) };
  const access = evaluateDocAccess(snap, doc, actor, "read");
  if (access.allowed) return null;
  const card = requestDocApproval(store, doc, actor, "read", access.reason);
  return { ok: false, status: "confirmation_required", code: "FILE_ACCESS_REQUIRED", reason: access.reason, actionCard: card.actionCard, needsYou: card.needsYou };
}

export function readWorkspaceDoc(
  store: ThreePaceStore,
  input: { docId?: string; docTitle?: string; sheetTab?: string; maxRows?: number; archiveEntryPath?: string },
):
  | {
      ok: true;
      doc: Record<string, unknown>;
      archiveEntries?: ZipArchiveEntry[];
      archiveEntry?: {
        path: string;
        name: string;
        mime: string;
        size: number;
        binary: boolean;
        truncated?: boolean;
        content?: string;
      };
    }
  | { ok: false; code: string; error: string } {
  if (!input.docId?.trim() && !input.docTitle?.trim()) {
    return { ok: false, code: "INVALID_ARGS", error: "docId or docTitle is required" };
  }
  const snap = store.getSnapshotReadOnly();
  const doc = findWorkspaceDocByIdOrTitle(snap.docs ?? [], input.docId, input.docTitle);
  if (!doc) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: `Document not found (${input.docId ? `docId=${input.docId}` : `docTitle=${input.docTitle}`})`,
    };
  }

  const maxRows =
    typeof input.maxRows === "number" && Number.isFinite(input.maxRows)
      ? Math.max(1, Math.min(2000, Math.round(input.maxRows)))
      : 200;

  let formattedSheets:
    | Array<{
        id: string;
        name: string;
        title: string;
        index: number;
        frozenRows: number;
        frozenCols: number;
        totalRows: number;
        rows: SheetCell[][];
      }>
    | undefined;

  if (doc.sheets && doc.sheets.length > 0) {
    const requestedTab = input.sheetTab?.trim();
    if (requestedTab) {
      const q = requestedTab.toLowerCase();
      const tabIndex =
        doc.sheets.findIndex((s) => s.title.trim().toLowerCase() === q) >= 0
          ? doc.sheets.findIndex((s) => s.title.trim().toLowerCase() === q)
          : doc.sheets.findIndex((s) => s.title.trim().toLowerCase().includes(q));
      const tab = tabIndex >= 0 ? doc.sheets[tabIndex] : undefined;
      if (!tab) {
        return {
          ok: false,
          code: "SHEET_TAB_NOT_FOUND",
          error: `Sheet tab "${requestedTab}" not found. Available tabs: ${doc.sheets.map((s) => s.title).join(", ")}`,
        };
      }
      formattedSheets = [
        {
          id: tab.id,
          name: tab.title,
          title: tab.title,
          index: tabIndex,
          frozenRows: tab.frozenRows,
          frozenCols: tab.frozenCols,
          totalRows: tab.rows.length,
          rows: tab.rows.slice(0, maxRows),
        },
      ];
    } else {
      formattedSheets = doc.sheets.map((tab, index) => ({
        id: tab.id,
        name: tab.title,
        title: tab.title,
        index,
        frozenRows: tab.frozenRows,
        frozenCols: tab.frozenCols,
        totalRows: tab.rows.length,
        rows: tab.rows.slice(0, maxRows),
      }));
    }
  }

  const headVersionId = store.vault?.getHead(doc.id)?.versionId ?? null;
  const docPayload: Record<string, unknown> = {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    headVersionId,
    ...(doc.category ? { category: doc.category } : {}),
    projectId: doc.projectId ?? null,
    content: doc.content ?? "",
    ...(formattedSheets ? { sheets: formattedSheets } : {}),
    ...(doc.pdfUrl ? { pdfUrl: doc.pdfUrl } : {}),
    ...(doc.pdfFileName ? { pdfFileName: doc.pdfFileName } : {}),
    ...(doc.fileUrl ? { fileUrl: doc.fileUrl } : {}),
    ...(doc.fileAttachmentId ? { fileAttachmentId: doc.fileAttachmentId } : {}),
    ...(doc.fileName ? { fileName: doc.fileName } : {}),
    ...(typeof doc.fileSizeBytes === "number" ? { fileSizeBytes: doc.fileSizeBytes } : {}),
    ...(doc.fileMime ? { fileMime: doc.fileMime } : {}),
    updatedAt: doc.updatedAt,
    // doc_apply_ops inputs: the addressable block ids
    ...(doc.kind === "doc"
      ? { blocks: docBlockSummaries(doc.content ?? "") }
      : {}),
    // board_apply_ops inputs: the live topology (node ids to address)
    ...(doc.kind === "board"
      ? { topology: boardLiveTopology(store.getSnapshotReadOnly(), doc, { max: 12_000 }) }
      : {}),
  };

  if (doc.kind === "file" && isZipArchiveDoc(doc)) {
    const zipPath = resolveDocAttachmentFilePath(store.dataDir, doc);
    if (!zipPath) {
      return {
        ok: false,
        code: "ARCHIVE_NOT_FOUND",
        error: `Zip archive attachment file not found for doc "${doc.title}" (${doc.id})`,
      };
    }
    const requestedEntry = typeof input.archiveEntryPath === "string" ? input.archiveEntryPath.trim() : "";
    try {
      if (!requestedEntry) {
        const archiveEntries = listZipEntriesSync(zipPath);
        return {
          ok: true,
          doc: docPayload,
          archiveEntries,
        };
      }
      const entryRes = readZipEntryBufferSync(zipPath, requestedEntry);
      if (isTextLikeArchiveEntry(entryRes.entryPath, entryRes.mime)) {
        const truncated = entryRes.buffer.length > MAX_ARCHIVE_TEXT_PREVIEW_BYTES;
        const slice = truncated ? entryRes.buffer.subarray(0, MAX_ARCHIVE_TEXT_PREVIEW_BYTES) : entryRes.buffer;
        return {
          ok: true,
          doc: docPayload,
          archiveEntry: {
            path: entryRes.entryPath,
            name: entryRes.fileName,
            mime: entryRes.mime,
            size: entryRes.size,
            binary: false,
            truncated,
            content: slice.toString("utf8"),
          },
        };
      }
      return {
        ok: true,
        doc: docPayload,
        archiveEntry: {
          path: entryRes.entryPath,
          name: entryRes.fileName,
          mime: entryRes.mime,
          size: entryRes.size,
          binary: true,
        },
      };
    } catch (err) {
      if (err instanceof ArchiveViewerError) {
        return { ok: false, code: err.code, error: err.message };
      }
      return {
        ok: false,
        code: "ARCHIVE_READ_FAILED",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: true,
    doc: docPayload,
  };
}

export const SLIDES_MAX = 200;
const SLIDE_BULLETS_MAX = 30;
const SLIDE_TITLE_MAX = 200;
const SLIDE_TEXT_MAX = 1000;
const SLIDE_NOTES_MAX = 4000;

/** Untrusted slide pages → bounded SlidePage[]; pages without a title are dropped. null when nothing usable. */
export function normalizeSlidesInput(raw: unknown): SlidePage[] | null {
  if (!Array.isArray(raw)) return null;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const out: SlidePage[] = [];
  for (const item of raw) {
    if (out.length >= SLIDES_MAX) break;
    if (!item || typeof item !== "object") continue;
    const page = item as Record<string, unknown>;
    const title = text(page.title, SLIDE_TITLE_MAX);
    if (!title) continue;
    const bullets = (Array.isArray(page.bullets) ? page.bullets : [])
      .map((b) => text(b, SLIDE_TEXT_MAX))
      .filter(Boolean)
      .slice(0, SLIDE_BULLETS_MAX);
    const subtitle = text(page.subtitle, SLIDE_TEXT_MAX);
    const notes = typeof page.notes === "string" ? page.notes.trim().slice(0, SLIDE_NOTES_MAX) : "";
    out.push({ id: makeId("sl"), title, bullets, ...(subtitle ? { subtitle } : {}), ...(notes ? { notes } : {}) });
  }
  return out.length ? out : null;
}

export function createWorkspaceDoc(
  store: ThreePaceStore,
  input: {
    title: string;
    kind?: DocKind;
    category?: string;
    projectId?: string;
    parentId?: string | null;
    content?: string;
    sheets?: SheetTabInput[];
    /** kind "slide": generated pages (AI conversion); normalized and bounded by `normalizeSlidesInput`. */
    slides?: unknown;
    visibility?: "private" | "shared";
    createdByBotId?: string | null;
  },
):
  | {
      ok: true;
      fullDoc: DocItem;
      payload: {
        ok: true;
        doc: { id: string; title: string; kind: DocKind; category?: string; parentId?: string | null; sheetTabs?: string[] };
        docRef: MessageDocRef;
      };
    }
  | { ok: false; code: string; error: string } {
  const title = input.title?.trim() ?? "";
  if (!title) {
    return { ok: false, code: "INVALID_ARGS", error: "title is required" };
  }
  const normalizedKind: DocKind =
    input.kind && ALLOWED_CREATE_DOC_KINDS.has(input.kind)
      ? input.kind
      : Array.isArray(input.sheets) && input.sheets.length > 0
        ? "sheet"
        : "doc";
  const category = input.category?.trim() || undefined;
  const projectId = input.projectId?.trim() || null;
  const requestedParentId =
    typeof input.parentId === "string" && input.parentId.trim() ? input.parentId.trim() : null;
  if (requestedParentId) {
    const parentDoc = (store.getSnapshotReadOnly().docs ?? []).find((d) => d.id === requestedParentId);
    if (!parentDoc) {
      return { ok: false, code: "NOT_FOUND", error: `Parent folder not found: ${requestedParentId}` };
    }
    if (parentDoc.kind !== "folder") {
      return { ok: false, code: "INVALID_ARGS", error: `Parent doc is not a folder: ${requestedParentId}` };
    }
  }
  const visibility: "private" | "shared" = input.visibility === "shared" ? "shared" : "private";
  const normalizedSheets: SheetTab[] | undefined =
    Array.isArray(input.sheets) && input.sheets.length > 0
      ? input.sheets.map((tab, idx) => normalizeSheetTabInput(tab, idx))
      : normalizedKind === "sheet"
        ? [
            {
              id: makeId("tab"),
              title: "Sheet1",
              frozenRows: 1,
              frozenCols: 0,
              colWidths: {},
              rows: [[{ raw: "A1" }, { raw: "B1" }], [{ raw: "" }, { raw: "" }]],
            },
          ]
        : undefined;

  const created = store.mutate("doc_created", (snap) => {
    const now = Date.now();
    const doc: DocItem = {
      id: makeId("doc"),
      title,
      kind: normalizedKind,
      ownerId: snap.me.id,
      ownerName: snap.me.name,
      ...(snap.me.irohNodeId ? { ownerNodeId: snap.me.irohNodeId } : {}),
      projectId,
      groupId: null,
      parentId: requestedParentId,
      ...(category ? { category } : {}),
      visibility,
      grants: [],
      content: input.content ?? "",
      ...(normalizedSheets ? { sheets: normalizedSheets } : {}),
      ...(normalizedKind === "board" ? { boardNodes: [] } : {}),
      ...(normalizedKind === "slide" ? { slides: normalizeSlidesInput(input.slides) ?? [{ id: makeId("sl"), title, bullets: ["核心议题"] }] } : {}),
      createdBy: input.createdByBotId ? "bot" : "person",
      createdByBotId: input.createdByBotId ?? null,
      createdAt: now,
      updatedAt: now,
    };
    snap.docs.unshift(doc);
    if (category) {
      const cats = (snap.docCategories ??= []);
      if (!cats.includes(category)) {
        cats.push(category);
      }
    }
    return structuredClone(doc);
  });

  void getP2pSyncCoordinator(store).pushDocUpdate(created).catch(() => {});

  const docRef: MessageDocRef = {
    docId: created.id,
    title: created.title,
    kind: created.kind,
    action: "created",
  };

  return {
    ok: true,
    fullDoc: created,
    payload: {
      ok: true,
      doc: {
        id: created.id,
        title: created.title,
        kind: created.kind,
        ...(created.category ? { category: created.category } : {}),
        parentId: created.parentId ?? null,
        ...(created.sheets && created.sheets.length > 0 ? { sheetTabs: created.sheets.map((s) => s.title) } : {}),
      },
      docRef,
    },
  };
}

const MEDIA_PROPOSAL_REQUIRED_REASON = "媒体工程的正式时间轴只能通过 media_apply_ops 提交待审提案修改（通用 doc_edit / update_doc 不可写入媒体正文）";

export function updateWorkspaceDoc(
  store: ThreePaceStore,
  input: {
    docId?: string;
    docTitle?: string;
    newTitle?: string;
    category?: string | null;
    parentId?: string | null;
    content?: string;
    appendContent?: string;
    upsertSheetTab?: SheetTabInput;
    updateSheetCells?: UpdateSheetCellsInput;
    deleteSheetTab?: string;
    sheets?: SheetTabInput[];
  },
):
  | {
      ok: true;
      fullDoc: DocItem;
      payload: {
        ok: true;
        doc: { id: string; title: string; kind: DocKind; category?: string; parentId?: string | null; sheetTabs?: string[] };
        docRef: MessageDocRef;
      };
    }
  | { ok: false; code: string; error: string } {
  if (!input.docId?.trim() && !input.docTitle?.trim()) {
    return { ok: false, code: "INVALID_ARGS", error: "docId or docTitle is required" };
  }

  let mutationError: { code: string; error: string } | null = null;
  let updatedDoc: DocItem | null = null;
  const abortMutation = (code: string, error: string): never => {
    mutationError = { code, error };
    throw new Error(`__ABORT_DOC_UPDATE__:${code}`);
  };

  try {
    store.mutate("doc_patched", (snap) => {
      const doc = findWorkspaceDocByIdOrTitle(snap.docs ?? [], input.docId, input.docTitle);
      if (!doc) {
        return abortMutation(
          "NOT_FOUND",
          `Document not found (${input.docId ? `docId=${input.docId}` : `docTitle=${input.docTitle}`})`,
        );
      }

      if (
        doc.kind === "media" &&
        (typeof input.content === "string" || typeof input.appendContent === "string" || input.sheets || input.upsertSheetTab || input.updateSheetCells || input.deleteSheetTab)
      ) {
        return abortMutation("MEDIA_PROPOSAL_REQUIRED", MEDIA_PROPOSAL_REQUIRED_REASON);
      }
      if (doc.kind === "slide" && (typeof input.content === "string" || typeof input.appendContent === "string")) {
        return abortMutation("SLIDE_PROPOSAL_REQUIRED", SLIDE_PROPOSAL_REQUIRED_REASON);
      }

      if (typeof input.newTitle === "string" && input.newTitle.trim()) {
        doc.title = input.newTitle.trim();
      }

      if (Object.prototype.hasOwnProperty.call(input, "category")) {
        const trimmedCat = typeof input.category === "string" ? input.category.trim() : "";
        if (trimmedCat) {
          doc.category = trimmedCat;
          const cats = (snap.docCategories ??= []);
          if (!cats.includes(trimmedCat)) {
            cats.push(trimmedCat);
          }
        } else {
          delete doc.category;
        }
      }

      if (Object.prototype.hasOwnProperty.call(input, "parentId")) {
        const nextParentId =
          typeof input.parentId === "string" && input.parentId.trim() ? input.parentId.trim() : null;
        if (nextParentId) {
          const parentDoc = (snap.docs ?? []).find((d) => d.id === nextParentId);
          if (!parentDoc) {
            return abortMutation("NOT_FOUND", `Parent folder not found: ${nextParentId}`);
          }
          if (parentDoc.kind !== "folder") {
            return abortMutation("INVALID_ARGS", `Parent doc is not a folder: ${nextParentId}`);
          }
          if (wouldCreateWorkspaceFolderCycle(snap.docs ?? [], doc.id, nextParentId)) {
            return abortMutation("INVALID_ARGS", "Cannot move a folder into itself or one of its descendants");
          }
        }
        doc.parentId = nextParentId;
      }

      if (typeof input.content === "string") {
        doc.content = input.content;
      }

      if (typeof input.appendContent === "string" && input.appendContent.length > 0) {
        const existing = doc.content ?? "";
        doc.content = existing.trim() ? `${existing.trimEnd()}\n\n${input.appendContent}` : input.appendContent;
      }

      if (Array.isArray(input.sheets)) {
        doc.sheets = input.sheets.map((tab, idx) => normalizeSheetTabInput(tab, idx));
      }

      if (input.upsertSheetTab && typeof input.upsertSheetTab === "object") {
        const rawTab = input.upsertSheetTab;
        const tabTitle = typeof rawTab.title === "string" ? rawTab.title.trim() : "";
        if (!tabTitle) {
          abortMutation("INVALID_ARGS", "upsertSheetTab.title is required");
        }
        doc.sheets ??= [];
        const existingIdx = doc.sheets.findIndex(
          (s) =>
            (rawTab.id && s.id === rawTab.id) ||
            s.title.trim().toLowerCase() === tabTitle.toLowerCase(),
        );
        if (existingIdx >= 0) {
          doc.sheets[existingIdx] = normalizeSheetTabInput(rawTab, existingIdx, doc.sheets[existingIdx]);
        } else {
          doc.sheets.push(normalizeSheetTabInput(rawTab, doc.sheets.length));
        }
      }

      if (input.updateSheetCells && typeof input.updateSheetCells === "object") {
        const { tabTitle, updates } = input.updateSheetCells;
        const q = typeof tabTitle === "string" ? tabTitle.trim().toLowerCase() : "";
        if (!q) {
          abortMutation("INVALID_ARGS", "updateSheetCells.tabTitle is required");
        }
        const tabs = doc.sheets ?? [];
        const tab =
          tabs.find((s) => s.title.trim().toLowerCase() === q) ??
          tabs.find((s) => s.title.trim().toLowerCase().includes(q));
        if (!tab) {
          return abortMutation(
            "SHEET_TAB_NOT_FOUND",
            `Sheet tab "${tabTitle}" not found. Available tabs: ${tabs.map((s) => s.title).join(", ")}`,
          );
        }
        if (Array.isArray(updates)) {
          for (const u of updates) {
            if (!u || typeof u !== "object") continue;
            const rowIdx = typeof u.row === "number" && Number.isFinite(u.row) ? Math.floor(u.row) : -1;
            const colIdx = typeof u.col === "number" && Number.isFinite(u.col) ? Math.floor(u.col) : -1;
            if (rowIdx < 0 || colIdx < 0) continue;
            while (tab.rows.length <= rowIdx) {
              tab.rows.push([]);
            }
            const targetRow = tab.rows[rowIdx]!;
            while (targetRow.length <= colIdx) {
              targetRow.push({ raw: "" });
            }
            const prevCell = targetRow[colIdx] ?? { raw: "" };
            targetRow[colIdx] = {
              ...prevCell,
              raw: u.value !== undefined && u.value !== null ? String(u.value) : "",
            };
          }
        }
      }

      if (typeof input.deleteSheetTab === "string" && input.deleteSheetTab.trim()) {
        const q = input.deleteSheetTab.trim().toLowerCase();
        doc.sheets = (doc.sheets ?? []).filter((s) => s.title.trim().toLowerCase() !== q);
      }

      doc.updatedAt = Date.now();
      updatedDoc = structuredClone(doc);
    });
  } catch (err) {
    if (mutationError !== null) {
      return { ok: false, ...(mutationError as { code: string; error: string }) };
    }
    throw err;
  }

  if (mutationError !== null) {
    return { ok: false, ...(mutationError as { code: string; error: string }) };
  }
  if (!updatedDoc) {
    return { ok: false, code: "NOT_FOUND", error: "Document not found" };
  }

  const finalDoc = updatedDoc as DocItem;
  void getP2pSyncCoordinator(store).pushDocUpdate(finalDoc).catch(() => {});

  const docRef: MessageDocRef = {
    docId: finalDoc.id,
    title: finalDoc.title,
    kind: finalDoc.kind,
    action: "updated",
  };

  return {
    ok: true,
    fullDoc: finalDoc,
    payload: {
      ok: true,
      doc: {
        id: finalDoc.id,
        title: finalDoc.title,
        kind: finalDoc.kind,
        ...(finalDoc.category ? { category: finalDoc.category } : {}),
        parentId: finalDoc.parentId ?? null,
        ...(finalDoc.sheets && finalDoc.sheets.length > 0 ? { sheetTabs: finalDoc.sheets.map((s) => s.title) } : {}),
      },
      docRef,
    },
  };
}
