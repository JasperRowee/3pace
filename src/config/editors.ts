import type { LivingCastKey } from "../components/RealAvatars.tsx";

export type EditorPhase = "phase1" | "phase2" | "phase3";

export interface EditorSpec {
  id: string;
  num: string;
  kindTag: string;
  phase: EditorPhase;
  statusZh: string;
  statusEn: string;
  castKey: LivingCastKey;
  titleZh: string;
  titleEn: string;
  taglineZh: string;
  taglineEn: string;
  kernel: string;
  license: string;
  uiZh: string;
  uiEn: string;
  aiGranularityZh: string;
  aiGranularityEn: string;
  formatsZh: string;
  formatsEn: string;
  mobileZh: string;
  mobileEn: string;
  slicePreview: {
    fileName: string;
    metaZh: string;
    metaEn: string;
    lines: readonly {
      label: string;
      textZh: string;
      textEn: string;
      tone?: "normal" | "del" | "add" | "accent";
    }[];
  };
}

export const HOSTING_PILLARS = [
  {
    num: "01",
    titleZh: "内容寻址本地托管仓",
    titleEn: "Content-Addressed Local Vault",
    descZh:
      "元数据、目录树与 SQLite FTS5 全文索引分离存储，正文与大文件落入 ~/.3pace/objects/<sha256> 去重落盘，秒开大项目。",
    descEn:
      "Metadata, directory trees, and SQLite FTS5 live separately from deduplicated blobs under ~/.3pace/objects/<sha256> for instant project loads.",
  },
  {
    num: "02",
    titleZh: "写前自动快照与 30 天回收站",
    titleEn: "Pre-Write Snapshots & 30-Day Trash",
    descZh:
      "每次人工保存节点、每次 AI 落盘改写前自动生成不可变版本快照，任意版本可比对、可一键回滚，软删除防误删。",
    descEn:
      "Every manual checkpoint and AI mutation automatically captures an immutable snapshot with instant rollback and 30-day soft-delete safety.",
  },
  {
    num: "03",
    titleZh: "统一 44px 单色 EditorShell",
    titleEn: "Unified 44px Monochrome EditorShell",
    descZh:
      "全部 9 类编辑器共享同一套极简单行顶栏、全幅画布与右侧按需滑出的检查器/AI 协作栏，无多余嵌套与视觉噪音。",
    descEn:
      "All 9 editors share one 44px single-row header, borderless canvas, and on-demand inspector/AI split pane in crisp Swiss monochrome.",
  },
  {
    num: "04",
    titleZh: "选区胶囊 + 原位 Diff + 写前护栏",
    titleEn: "Selection Pills + Inline Diff + Guardrails",
    descZh:
      "框选段落、代码行、单元格或图层一键入 AI 上下文；变更在画布原位逐块接受或拒绝，共享写入经三层权限拍板。",
    descEn:
      "Attach exact paragraphs, code lines, cells, or layers to AI; review hunk-level inline diffs right on canvas with 3-tier pre-write sign-off.",
  },
] as const;

export const EDITOR_SPECS: readonly EditorSpec[] = [
  {
    id: "doc",
    num: "01",
    kindTag: "doc",
    phase: "phase1",
    statusZh: "Phase 1 · 首批验收",
    statusEn: "Phase 1 · First Wave",
    castKey: "docs",
    titleZh: "协作文档",
    titleEn: "Rich Docs",
    taglineZh: "居中阅读流、块级大纲与画布原位 Inline Diff",
    taglineEn: "Centered editorial flow, block outline, and canvas inline diffs",
    kernel: "ProseMirror + TipTap v3 Core · Shiki · KaTeX · Mermaid",
    license: "MIT",
    uiZh: "720px 专注列 / 宽幅一键切换，/ 块命令、悬浮单色格式条与可折叠目录大纲。",
    uiEn: "720px focus column or wide mode, slash commands, floating monochrome bar, and collapsible outline.",
    aiGranularityZh: "按 blockId 精准增删改，原位灰删绿增 Decoration Diff，逐块 ✓ 接受 / × 拒绝。",
    aiGranularityEn: "Block-level ops by blockId with native ProseMirror inline diffs—accept or reject per hunk.",
    formatsZh: "Markdown 无损双向互转、.docx 导入导出（mammoth + docx）、矢量 PDF。",
    formatsEn: "Lossless Markdown round-trip, .docx import/export (mammoth + docx), vector PDF.",
    mobileZh: "iOS 端共用同一渲染器阅读、轻改与审阅 AI 变更，不再直出源码。",
    mobileEn: "Shared iOS renderer for crisp reading, light edits, and inline diff sign-off.",
    slicePreview: {
      fileName: "v0.5-release-plan.md",
      metaZh: "块级原位 Diff · 快照 v12 → v13",
      metaEn: "Block Inline Diff · Snapshot v12 → v13",
      lines: [
        { label: "H2", textZh: "2. 同步与本地托管边界", textEn: "2. Sync & Local Hosting Boundaries" },
        {
          label: "−",
          textZh: "项目文件统一打包进单个 JSON 并全量推送给所有端。",
          textEn: "Bundle all project files into one JSON blob and broadcast on bootstrap.",
          tone: "del",
        },
        {
          label: "+",
          textZh: "正文落盘 ~/.3pace/objects/<sha256>，Iroh P2P 按块增量同步，0B 经云端。",
          textEn: "Store blobs in ~/.3pace/objects/<sha256>; sync deltas over Iroh P2P with 0B cloud transit.",
          tone: "add",
        },
      ],
    },
  },
  {
    id: "code",
    num: "02",
    kindTag: "code",
    phase: "phase1",
    statusZh: "Phase 1 · 首批验收",
    statusEn: "Phase 1 · First Wave",
    castKey: "architect",
    titleZh: "代码 IDE 与沙盒",
    titleEn: "Code IDE & Sandbox",
    taglineZh: "轻量高帧编辑、真交互终端与多 Agent Worktree 审阅",
    taglineEn: "Fast incremental editing, real PTY terminal, and multi-agent worktree review",
    kernel: "CodeMirror 6 · xterm.js + node-pty · Local LSP · esbuild-wasm",
    license: "MIT",
    uiZh: "本地挂载目录树 + Git 状态徽标、多 Tab 独立撤销栈、克制单色语法高亮与底部真终端。",
    uiEn: "Mounted repo tree with Git status, per-tab undo stacks, restrained monochrome syntax, and collapsible PTY.",
    aiGranularityZh: "选中函数或报错一键入上下文，@codemirror/merge 逐 Hunk 接受/拒绝，多 Bot 隔离 Worktree 合并。",
    aiGranularityEn: "Attach symbols or terminal errors; hunk-level @codemirror/merge diffs and isolated Git worktree arenas.",
    formatsZh: "全主流语言源码、TS/JSX 实时沙盒预览、Git Diff 与补丁导出。",
    formatsEn: "Full source repositories, live TS/JSX esbuild-wasm preview, and standard Git diffs.",
    mobileZh: "手机端复用 CM6 流畅阅读代码、查看 Hunk Diff 并一键放行合并。",
    mobileEn: "Mobile CM6 code reading, hunk diff inspection, and one-tap merge approval.",
    slicePreview: {
      fileName: "src/sync/blob-store.ts",
      metaZh: "Hunk 1/2 · 42/42 单测通过",
      metaEn: "Hunk 1/2 · 42/42 tests green",
      lines: [
        { label: "41", textZh: "export async function putObject(buf: Uint8Array) {", textEn: "export async function putObject(buf: Uint8Array) {" },
        { label: "−", textZh: "  await db.writeFullSnapshot(JSON.stringify(buf));", textEn: "  await db.writeFullSnapshot(JSON.stringify(buf));", tone: "del" },
        { label: "+", textZh: "  const hash = sha256(buf); return atomicWriteObject(hash, buf);", textEn: "  const hash = sha256(buf); return atomicWriteObject(hash, buf);", tone: "add" },
      ],
    },
  },
  {
    id: "files",
    num: "03",
    kindTag: "file / folder",
    phase: "phase1",
    statusZh: "Phase 1 · 首批验收",
    statusEn: "Phase 1 · First Wave",
    castKey: "vault",
    titleZh: "统一文件托管中心",
    titleEn: "Unified File Vault",
    taglineZh: "托管文件仓与本机目录合一，FTS5 毫秒检索与精细权限",
    taglineEn: "Hosted vault & mounted folders unified with FTS5 search and granular ACLs",
    kernel: "SQLite FTS5 + ~/.3pace/objects + Iroh P2P Chunk Sync",
    license: "MIT",
    uiZh: "默认瑞士高密度列表视图（可选网格），拖拽上传、行内权限标签、版本抽屉与 30 天回收站。",
    uiEn: "High-density Swiss list view by default, drag-and-drop upload, inline ACL badges, version drawer, and trash.",
    aiGranularityZh: "任意文件/文件夹一键加入项目上下文、跨多文件交叉核对、一键转换为可编辑 doc/sheet/slide。",
    aiGranularityEn: "Pin files or folders to project context, cross-audit across files, or convert external files into editable docs.",
    formatsZh: "ZIP/TAR 按需树浏览、Office 预览与转换、超大 CSV/JSON/Log 虚拟流式查看。",
    formatsEn: "On-demand ZIP/TAR tree browsing, Office preview/conversion, streaming large CSV/JSON/Logs.",
    mobileZh: "秒拉元数据与轻量预览，按需流式加载原文件，不撑爆手机存储。",
    mobileEn: "Instant metadata sync and lightweight previews with on-demand P2P chunk streaming.",
    slicePreview: {
      fileName: "~/.3pace/projects/launch-v05/",
      metaZh: "6 个托管文件 · SHA-256 去重 · E2EE",
      metaEn: "6 hosted files · SHA-256 dedup · E2EE",
      lines: [
        { label: "DOC", textZh: "v0.5-release-plan.md · v13 · 团队可写", textEn: "v0.5-release-plan.md · v13 · Team write" },
        { label: "CODE", textZh: "token-refresh.ts · Git Worktree #4", textEn: "token-refresh.ts · Git Worktree #4" },
        { label: "ACL", textZh: "仅同步 3 位项目成员 · 0B 经第三方云端", textEn: "Synced to 3 project peers · 0B cloud transit", tone: "accent" },
      ],
    },
  },
  {
    id: "pdf",
    num: "04",
    kindTag: "pdf / template",
    phase: "phase1",
    statusZh: "Phase 1/3 · 滚动验收",
    statusEn: "Phase 1/3 · Rolling",
    castKey: "pdf",
    titleZh: "PDF 批注与合同排版",
    titleEn: "PDF Annotation & Templates",
    taglineZh: "真实文本层多页虚拟渲染 + 独立批注层 + 变量模板出片",
    taglineEn: "Virtual multi-page rendering with selectable text, annotations, and contract templates",
    kernel: "PDF.js (Apache-2.0) · Sandboxed Template Engine · printToPDF",
    license: "Apache-2.0 / MIT",
    uiZh: "极简悬浮页码/目录/批注条；合同模板左表单填数、右真实 A4 分页纸张实时预览。",
    uiEn: "Minimal floating page/outline/annotation bar; split field form + live A4 paginated paper preview for templates.",
    aiGranularityZh: "框选段落或页码范围带页码引用问答、抽表格转可编辑 sheet、丢旧合同自动反推变量模板。",
    aiGranularityEn: "Page-cited Q&A on selections, extract financial tables into editable sheets, or reverse-engineer PDF templates.",
    formatsZh: "标准多页 PDF 阅读批注（高亮/签名/公章 JSON 层）、矢量 A4 PDF 导出。",
    formatsEn: "Multi-page PDF reading & JSON annotations (highlight/signature/stamp), vector A4 PDF output.",
    mobileZh: "iOS 端同步虚拟分页与完整文本选择，彻底解决多页 PDF 只看首屏。",
    mobileEn: "Full multi-page virtual pagination and text selection on iOS.",
    slicePreview: {
      fileName: "enterprise-msa-2026.pdf",
      metaZh: "第 4/18 页 · 文本层 + 批注层",
      metaEn: "Page 4/18 · Text + Annotation layer",
      lines: [
        { label: "P.4", textZh: "已提取条款 4.2 数据驻留要求 → 引用定位第 4 页", textEn: "Cited Clause 4.2 Data Residency → anchored to p.4" },
        { label: "TBL", textZh: "识别 1 张报价明细表 → 一键转为 pricing.sheet", textEn: "Detected 1 pricing table → convert to pricing.sheet", tone: "add" },
      ],
    },
  },
  {
    id: "sheet",
    num: "05",
    kindTag: "sheet",
    phase: "phase2",
    statusZh: "Phase 2 · 验收后点亮",
    statusEn: "Phase 2 · Unlock on QA",
    castKey: "sheet",
    titleZh: "专业电子表格",
    titleEn: "Spreadsheets",
    taglineZh: "Canvas 虚拟网格、完整 Excel 公式与单元格级幽灵 Diff",
    taglineEn: "Canvas virtual grid, full Excel formulas, and cell-level ghost diffs",
    kernel: "Univer Core (Apache-2.0) + ExcelJS (MIT)",
    license: "Apache-2.0 / MIT",
    uiZh: "44px 单行公式栏 + 按需展开右侧格式检查器 + 底部原生多 Sheet 标签，完美适配中文 IME 直打。",
    uiEn: "44px single-row formula bar, collapsible format inspector, native sheet tabs, and seamless CJK IME entry.",
    aiGranularityZh: "框选区域（如 Sheet1!B2:F40）提取表头与公式依赖；单元格角标悬停比对旧公式 → 新公式，按列接受/回滚。",
    aiGranularityEn: "Select ranges (Sheet1!B2:F40) with schema & formula deps; hover cells for old → new formula ghost diffs.",
    formatsZh: "多 Sheet .xlsx 高保真读写（ExcelJS）、CSV/TSV 互转、冻结行列与条件格式。",
    formatsEn: "High-fidelity multi-sheet .xlsx via ExcelJS, CSV/TSV, frozen panes, and conditional formatting.",
    mobileZh: "复用统一公式引擎与触控虚拟滚动，支持关键区域审阅与一键确认改动。",
    mobileEn: "Unified formula engine and touch virtual scroll for focused range review.",
    slicePreview: {
      fileName: "q4-launch-budget.sheet",
      metaZh: "Sheet1!D4:D12 · 单元格幽灵 Diff",
      metaEn: "Sheet1!D4:D12 · Cell Ghost Diff",
      lines: [
        { label: "fx", textZh: "− =SUM(B4:C4)  →  + =SUMIFS(B4:C4, Status, \"Approved\")", textEn: "− =SUM(B4:C4)  →  + =SUMIFS(B4:C4, Status, \"Approved\")", tone: "add" },
        { label: "D12", textZh: "2 处公式引用修正 · 按列接受或一键回退", textEn: "2 formula references fixed · accept column or revert" },
      ],
    },
  },
  {
    id: "board",
    num: "06",
    kindTag: "board",
    phase: "phase2",
    statusZh: "Phase 2 · 验收后点亮",
    statusEn: "Phase 2 · Unlock on QA",
    castKey: "board",
    titleZh: "自由无限白板",
    titleEn: "Infinite Board",
    taglineZh: "60fps 无界画布、群聊收敛成图与 AI 虚线幽灵层落图",
    taglineEn: "60fps infinite canvas, thread-to-diagram synthesis, and AI ghost layer commits",
    kernel: "Excalidraw (MIT) Monochrome Integration",
    license: "MIT",
    uiZh: "顶部极简单条工具胶囊 + 3pace 单色变量定制，彻底清零杂乱浮层。",
    uiEn: "Single top tool capsule with 3pace monochrome tokens—zero cluttered floating palettes.",
    aiGranularityZh: "框选节点群序列化拓扑给 AI；AI 新元素先落半透明虚线幽灵层，确认「落图」后合并画布。",
    aiGranularityEn: "Select node clusters as topology context; AI sketches on a dashed ghost layer until you commit.",
    formatsZh: "原生 JSON 画布、Mermaid 双向转图、高清 SVG / PNG 导出。",
    formatsEn: "Native JSON canvas, Mermaid-to-board conversion, crisp SVG & PNG export.",
    mobileZh: "流畅双指缩放浏览架构图与轻标注。",
    mobileEn: "Smooth pinch-zoom diagram inspection and light touch annotations.",
    slicePreview: {
      fileName: "iroh-sync-architecture.board",
      metaZh: "AI 幽灵层待落图 · +4 节点 / +5 连线",
      metaEn: "Ghost layer pending · +4 nodes / +5 edges",
      lines: [
        { label: "LAY", textZh: "虚线幽灵层：补充断网重连指数退避与本地队列节点", textEn: "Ghost layer: added reconnect backoff + local queue nodes", tone: "add" },
        { label: "ACT", textZh: "点击「落图」合并进正式白板，或仅采纳选中分支", textEn: "Commit to merge into canvas, or keep selected branch only" },
      ],
    },
  },
  {
    id: "design",
    num: "07",
    kindTag: "design / image",
    phase: "phase2",
    statusZh: "Phase 2 · 验收后点亮",
    statusEn: "Phase 2 · Unlock on QA",
    castKey: "designer",
    titleZh: "UI 矢量画布与图片精修",
    titleEn: "Vector Design & Image",
    taglineZh: "真实 2D 矢量场景图 + 本机字体 + 涂抹蒙版图片编辑",
    taglineEn: "Real 2D vector scene graph, local macOS fonts, and masked image retouching",
    kernel: "@3pace/canvas-core (Konva MIT)",
    license: "MIT",
    uiZh: "左图层树 + 中无限画板与对齐参考线 + 右 260px 属性检查器；打开任意托管图片自动进入精修模式。",
    uiEn: "Left layer tree, infinite artboard with smart guides, right 260px inspector; opens any image for retouching.",
    aiGranularityZh: "读写标准结构化矢量 JSON（可 100% 手动微调），支持涂抹蒙版局部重绘与右侧 Before/After 画板对比。",
    aiGranularityEn: "Edits structured vector JSON (100% hand-editable), masked inpainting, and side-by-side Before/After frames.",
    formatsZh: "结构化矢量 JSON、无损 PNG / WebP / SVG 导出，读取 macOS 本机字体。",
    formatsEn: "Structured vector JSON, lossless PNG/WebP/SVG export, and native macOS system fonts.",
    mobileZh: "手机端高帧浏览画板对比、批注与确认设计稿。",
    mobileEn: "Crisp mobile artboard preview, Before/After review, and sign-off.",
    slicePreview: {
      fileName: "home-mobile-v5.design",
      metaZh: "Frame 对比 · 矢量 JSON 可手调",
      metaEn: "Side-by-side Frame · Editable Vector JSON",
      lines: [
        { label: "FRM", textZh: "已生成 375px 手机适配画板（保留 16px 正文与 0 卡片留白）", textEn: "Generated 375px mobile frame (16px body, cardless layout)", tone: "add" },
        { label: "LYR", textZh: "所有文字/圆角/参考线仍为真实矢量图层，直接拖改", textEn: "Every text, radius & guide remains live editable vector" },
      ],
    },
  },
  {
    id: "slide",
    num: "08",
    kindTag: "slide",
    phase: "phase2",
    statusZh: "Phase 2 · 验收后点亮",
    statusEn: "Phase 2 · Unlock on QA",
    castKey: "designer",
    titleZh: "矢量幻灯片 PPT",
    titleEn: "Vector Slides",
    taglineZh: "复用统一 2D 矢量内核，支持逐页缩略图 Diff 与标准 .pptx 导出",
    taglineEn: "Shared 2D vector engine with per-slide thumbnail diffs and real .pptx export",
    kernel: "@3pace/canvas-core (16:9 Artboards) + pptxgenjs (MIT)",
    license: "MIT",
    uiZh: "左 16:9 缩略图胶片轨（拖拽排序 + 独立撤销）+ 中所见即所得画布 + 独立全屏放映与演讲备注。",
    uiEn: "16:9 filmstrip rail with drag reorder, WYSIWYG artboard canvas, and presenter notes view.",
    aiGranularityZh: "从托管 doc/pdf 一键成稿；定向精修单页或单元素；逐页缩略图对比 Diff，只勾选采纳满意页。",
    aiGranularityEn: "Draft decks from hosted docs/PDFs, refine single slides, and accept changes slide-by-slide.",
    formatsZh: "标准可编辑 .pptx（pptxgenjs）、Electron 原生高清矢量 PDF。",
    formatsEn: "Standard editable .pptx (pptxgenjs) and native vector PDF export.",
    mobileZh: "手机端横竖屏流畅翻阅幻灯片、审阅单页改动与演讲备注。",
    mobileEn: "Mobile deck playback, per-slide diff review, and speaker notes.",
    slicePreview: {
      fileName: "v0.5-launch-deck.slide",
      metaZh: "12 页 · 勾选采纳第 3、7 页改动",
      metaEn: "12 slides · Cherry-pick Slides 3 & 7",
      lines: [
        { label: "P.3", textZh: "精简 40% 文案并嵌入 q4-launch-budget.sheet 实时图表", textEn: "Cut 40% copy and linked live chart from q4-launch-budget.sheet", tone: "add" },
        { label: "EXP", textZh: "导出标准可编辑 .pptx / 矢量 PDF", textEn: "Export editable .pptx or vector PDF" },
      ],
    },
  },
  {
    id: "media",
    num: "09",
    kindTag: "media",
    phase: "phase3",
    statusZh: "Phase 3 · 专业出片",
    statusEn: "Phase 3 · Pro Studio",
    castKey: "media",
    titleZh: "音视频剪辑与 AI 导演台",
    titleEn: "Media & AI Director",
    taglineZh: "真音轨波形多轨剪辑 + 逐字稿删字即剪 + 脚本化 AI 导演双模式",
    taglineEn: "Real multi-track audio waveforms, text-based cutting, and scripted AI director",
    kernel: "WebCodecs + Web Audio API + Local FFmpeg + Whisper",
    license: "MIT / Local Binary",
    uiZh: "深色单色影院工作区：素材库、监视器、属性与 AI 栏 + 底部多轨视频/音频/字幕磁吸时间轴。",
    uiEn: "Dark monochrome cinema layout: media bin, monitor, inspector/AI pane, and magnetic multi-track timeline.",
    aiGranularityZh: "Whisper 逐字稿删字即剪视频、一键去气口、自动生成双语字幕与配音轨并对齐画面节点。",
    aiGranularityEn: "Edit video by deleting transcript text, auto-trim pauses, and align bilingual subtitles & TTS tracks.",
    formatsZh: "本地 FFmpeg 无损裁剪、多轨混音、字幕烧录与 MP4 / MOV 导出。",
    formatsEn: "Local FFmpeg lossless trim, multi-track mix, subtitle burn-in, and MP4/MOV export.",
    mobileZh: "手机端流式回看样片、按时间点打审片批注并确认成片。",
    mobileEn: "Stream rough cuts on iPhone with timecoded review notes.",
    slicePreview: {
      fileName: "3pace-launch-teaser.media",
      metaZh: "双模式时间轴 · 音画同步 + 逐字稿",
      metaEn: "Dual-mode timeline · Audio sync + Transcript",
      lines: [
        { label: "CUT", textZh: "Whisper 逐字稿已自动裁掉 6 处停顿气口（-11.4s）", textEn: "Whisper transcript auto-trimmed 6 dead pauses (-11.4s)", tone: "add" },
        { label: "OUT", textZh: "本机 FFmpeg 导出 1080p60 MP4 + 中英双语字幕轨", textEn: "Local FFmpeg export 1080p60 MP4 + bilingual captions" },
      ],
    },
  },
];
