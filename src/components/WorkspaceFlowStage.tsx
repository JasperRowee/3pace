import "../styles/workspace-stage.css";
import { useState } from "react";
import { ArrowRight, ArrowUpRight, Check, RotateCcw, ShieldCheck, X } from "lucide-react";
import { EDITOR_SPECS } from "../config/editors.ts";
import { useFlagshipModels } from "../config/models.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { RealBotAvatar, V4_BOT_ROSTER } from "./RealAvatars.tsx";

type FlowStep = "vault" | "edit" | "diff" | "guard";
type HunkDecision = "pending" | "accepted" | "rejected";

interface HostedFile {
  id: string;
  kind: string;
  name: string;
  descZh: string;
  descEn: string;
  version: string;
  hash: string;
  syncZh: string;
  syncEn: string;
}

const PROJECT_FILES: readonly HostedFile[] = [
  {
    id: "release-plan",
    kind: "DOC",
    name: "v0.5-release-plan.md",
    descZh: "发布计划主稿 · 含块级大纲与原位 Diff 记录",
    descEn: "Release master spec · block outline & inline diff trail",
    version: "v12",
    hash: "sha256:9a4f…c82e",
    syncZh: "仅同步项目 3 位成员 · 0B 经云端",
    syncEn: "Synced to 3 project members · 0B cloud transit",
  },
  {
    id: "blob-store",
    kind: "CODE",
    name: "src/sync/blob-store.ts",
    descZh: "本地内容寻址存储与 Iroh 按块同步模块",
    descEn: "Local content-addressed vault & Iroh chunk sync",
    version: "Worktree #4",
    hash: "sha256:31b0…7f11",
    syncZh: "挂载本地代码仓 · Git 隔离分支审阅",
    syncEn: "Mounted local repo · isolated Git worktree",
  },
  {
    id: "budget",
    kind: "SHEET",
    name: "q4-launch-budget.sheet",
    descZh: "渠道成本与多 Sheet 预算核算（Phase 2 验收中）",
    descEn: "Launch budget & cross-sheet formulas (Phase 2 QA)",
    version: "v7",
    hash: "sha256:7d12…4e90",
    syncZh: "项目共享只读 · 写入需成员本人拍板",
    syncEn: "Project read-only · writes require sign-off",
  },
  {
    id: "deck",
    kind: "SLIDE",
    name: "v0.5-launch-deck.slide",
    descZh: "12 页 16:9 矢量发布演示稿（Phase 2 验收中）",
    descEn: "12-slide 16:9 vector launch deck (Phase 2 QA)",
    version: "v4",
    hash: "sha256:c08e…19aa",
    syncZh: "复用 2D 矢量内核 · 导出标准 .pptx",
    syncEn: "Shared 2D vector engine · exports .pptx",
  },
];

const DEFAULT_MANUAL_ZH =
  "本次 v0.5 更新把文件托管与首批编辑器（文档、代码、PDF、文件中心）统一落盘到本地内容寻址仓。";
const DEFAULT_MANUAL_EN =
  "v0.5 unifies local file hosting and first-wave editors (Docs, Code, PDF, File Vault) on a content-addressed local store.";

const ALT_MANUAL_ZH =
  "本次 v0.5 正式版率先开放本地内容寻址托管仓与首批编辑器，每次 AI 修改前强制自动拍照留底。";
const ALT_MANUAL_EN =
  "v0.5 ships our local content-addressed vault and first-wave editors with mandatory pre-write snapshots before any AI edit.";

export function WorkspaceFlowStage({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const models = useFlagshipModels();
  const headReveal = useReveal(0.12);
  const matrixReveal = useReveal(0.12);

  const [step, setStep] = useState<FlowStep>("vault");
  const [selectedFileId, setSelectedFileId] = useState<string>("release-plan");
  const [editTab, setEditTab] = useState<"doc" | "code">("doc");
  const [manualTextZh, setManualTextZh] = useState<string>(DEFAULT_MANUAL_ZH);
  const [manualTextEn, setManualTextEn] = useState<string>(DEFAULT_MANUAL_EN);
  const [hasManualEdit, setHasManualEdit] = useState<boolean>(false);

  const [hunk1, setHunk1] = useState<HunkDecision>("pending");
  const [hunk2, setHunk2] = useState<HunkDecision>("pending");
  const [approved, setApproved] = useState<boolean>(false);
  const [pokeTick, setPokeTick] = useState<number>(0);

  const [activeEditorId, setActiveEditorId] = useState<string>("doc");

  const selectedFile = PROJECT_FILES.find((f) => f.id === selectedFileId) ?? PROJECT_FILES[0]!;
  const activeEditor = EDITOR_SPECS.find((e) => e.id === activeEditorId) ?? EDITOR_SPECS[0]!;

  const acceptedCount = (hunk1 === "accepted" ? 1 : 0) + (hunk2 === "accepted" ? 1 : 0);
  const currentSnapshot = acceptedCount > 0 ? "v13" : "v12";

  const handleQuickManualEdit = () => {
    setManualTextZh((prev) => (prev === DEFAULT_MANUAL_ZH ? ALT_MANUAL_ZH : DEFAULT_MANUAL_ZH));
    setManualTextEn((prev) => (prev === DEFAULT_MANUAL_EN ? ALT_MANUAL_EN : DEFAULT_MANUAL_EN));
    setHasManualEdit(true);
    setPokeTick((n) => n + 1);
  };

  const handleResetDiffs = () => {
    setHunk1("pending");
    setHunk2("pending");
    setPokeTick((n) => n + 1);
  };

  const handleToggleApprove = () => {
    setApproved((prev) => !prev);
    setPokeTick((n) => n + 1);
  };

  const steps: readonly {
    id: FlowStep;
    num: string;
    labelZh: string;
    labelEn: string;
    mobileZh: string;
    mobileEn: string;
    subZh: string;
    subEn: string;
  }[] = [
    {
      id: "vault",
      num: "01",
      labelZh: "本地托管文件",
      labelEn: "Local File Vault",
      mobileZh: "文件",
      mobileEn: "Files",
      subZh: "SHA-256 落盘与自动快照",
      subEn: "SHA-256 blobs & snapshots",
    },
    {
      id: "edit",
      num: "02",
      labelZh: "先手动编辑",
      labelEn: "Edit Directly",
      mobileZh: "手动改",
      mobileEn: "Edit",
      subZh: "专业内核零延迟输入",
      subEn: "Pro editor basic craft",
    },
    {
      id: "diff",
      num: "03",
      labelZh: "AI 原位 Diff",
      labelEn: "Inline AI Diff",
      mobileZh: "原位 Diff",
      mobileEn: "Diff",
      subZh: "多模型接力，逐块确认",
      subEn: "Accept or reject per hunk",
    },
    {
      id: "guard",
      num: "04",
      labelZh: "权限与同步",
      labelEn: "Guard & Sync",
      mobileZh: "权限",
      mobileEn: "Guard",
      subZh: "写前拍板，Iroh E2EE",
      subEn: "Sign-off & Iroh P2P",
    },
  ];

  const asideByStep: Record<
    FlowStep,
    {
      bots: readonly ("mochi" | "rocket" | "birdie" | "crown" | "clover")[];
      headingZh: string;
      headingEn: string;
      copyZh: string;
      copyEn: string;
      pointsZh: readonly [string, string][];
      pointsEn: readonly [string, string][];
    }
  > = {
    vault: {
      bots: ["clover", "mochi"],
      headingZh: "文件托管在你电脑里，不是黑盒云盘。",
      headingEn: "Hosted on your Mac, not a black-box cloud.",
      copyZh:
        "项目目录、文档、代码和附件统一由本地内容寻址仓托管，SQLite FTS5 毫秒检索；发给队友只经 Iroh 端到端加密直连。",
      copyEn:
        "Specs, code, and binary assets live in a local content-addressed vault with SQLite FTS5 search—synced to teammates strictly over Iroh E2EE.",
      pointsZh: [
        ["物理路径", "所有正文落盘 ~/.3pace/objects/<sha256>，自动去重。"],
        ["安全兜底", "每次保存与 AI 写入前自动拍不可变快照 + 30 天回收站。"],
        ["零云端上传", "未授权的文件永远留在你本机，不经过任何第三方服务器。"],
      ],
      pointsEn: [
        ["Storage", "Blobs live under ~/.3pace/objects/<sha256> with deduplication."],
        ["Safety net", "Immutable snapshots before every AI write plus a 30-day trash."],
        ["Zero cloud", "Unshared files never leave your disk or touch third-party clouds."],
      ],
    },
    edit: {
      bots: ["mochi", "rocket"],
      headingZh: "先是一套真正好用的编辑器，再谈 AI。",
      headingEn: "Pro-grade editors first. AI second.",
      copyZh:
        "不把你锁死在聊天框里“生成一次性结果”。直接上手改段落、写代码或切大纲，编辑体验、中文输入法和撤销栈都按行业内核打磨。",
      copyEn:
        "Never trapped in a chat box generating throwaway outputs. Edit prose or code directly with real transactions, clean CJK IME, and per-tab undo.",
      pointsZh: [
        ["真实可改", "左侧段落现在就能直接输入，或一键体验手动修订。"],
        ["统一外壳", "44px 单行极简顶栏，无多余嵌套卡片与视觉噪音。"],
        ["手机可读", "移动端不再压缩整套桌面窗，按大字局部阅读与轻改。"],
      ],
      pointsEn: [
        ["Live craft", "Type right inside the slice on the left—zero lag, zero chrome."],
        ["EditorShell", "One clean 44px monochrome bar shared across every modality."],
        ["Mobile native", "Readable 16px+ focused slices instead of shrunken desktop frames."],
      ],
    },
    diff: {
      bots: ["rocket", "birdie"],
      headingZh: "首屏的 AI 成员接力进场，改动落回原位。",
      headingEn: "Your AI team steps in with hunk-level inline diffs.",
      copyZh:
        "把刚改的段落框选成上下文胶囊，不同模型的成员在原位标出增删建议；你逐块点「接受」或「拒绝」，绝不整篇悄悄覆盖。",
      copyEn:
        "Attach your edited block as a context pill. Multiple models propose inline hunks right on canvas—accept or reject piece by piece, never overwritten blindly.",
      pointsZh: [
        ["精准上下文", "只把你选中的块或代码行喂给 AI，节省 Token 且不跑偏。"],
        ["逐块拍板", "灰删绿增原位审阅，接受后自动生成新快照 v13。"],
        ["随时反悔", "对结果不满意，一键撤销回写前快照 v12。"],
      ],
      pointsEn: [
        ["Scoped context", "Send exact blocks or lines to AI instead of dumping entire files."],
        ["Hunk control", "Review deletions and additions inline; accepting mints snapshot v13."],
        ["Instant undo", "Roll back cleanly to pre-write snapshot v12 in one click."],
      ],
    },
    guard: {
      bots: ["crown", "clover"],
      headingZh: "权限与同步边界，就在操作旁边说清楚。",
      headingEn: "Permissions and sync scope live right beside the action.",
      copyZh:
        "涉及多人共享项目写入或高危命令时，写前护栏直接停在动作前：清楚写明改哪里、存在哪、同步给谁，本人放行后立即留痕。",
      copyEn:
        "Shared writes and risky commands pause inline before mutating anything—showing exact scope, local path, and sync audience until you sign off.",
      pointsZh: [
        ["三层零死锁", "只读默认放行，受限写入弹 ActionCard，绝不静默报错。"],
        ["端到端范围", "清晰区分「仅本机可见」与「同步给项目成员」。"],
        ["审计留痕", "放行记录写入本机 SQLite WAL，随时可追溯回查。"],
      ],
      pointsEn: [
        ["Zero deadlocks", "Reads flow freely; restricted writes pop an interactive ActionCard."],
        ["Exact audience", "Always clear what stays local vs. what syncs over Iroh P2P."],
        ["Local audit", "Every sign-off is logged locally in SQLite WAL."],
      ],
    },
  };

  const activeAside = asideByStep[step];

  return (
    <section
      id="workspace"
      className="ws-section"
      aria-label={zh ? "文件托管与人机协作闭环" : "Local file hosting and human-AI collaboration"}
    >
      <div className="container">
        {/* ── Act 2 · Single Project End-to-End Flow ── */}
        <div ref={headReveal.ref} className={`ws-header choreo-group ${headReveal.visible ? "is-in" : ""}`}>
          <p className="ws-eyebrow st-1">
            <span className="ws-eyebrow-num">01</span>
            <span aria-hidden="true">·</span>
            <span>{zh ? "文件托管与协同编辑" : "LOCAL FILE VAULT & COLLABORATION"}</span>
          </p>

          <h2 className="ws-title st-2">
            {isMobile ? (
              zh ? (
                <>
                  文件在本地，自己改，
                  <br />
                  AI 给 Diff，你拍板。
                </>
              ) : (
                <>
                  Local files. Edit first.
                  <br />
                  Review AI diffs inline.
                </>
              )
            ) : zh ? (
              <>
                打开一个本地项目，先自己改，
                <br />
                再让 AI 团队接力给出原位 Diff。
              </>
            ) : (
              <>
                Open a local project. Edit it yourself,
                <br />
                then review your AI team’s inline diffs.
              </>
            )}
          </h2>

          <p className="ws-lead st-3">
            {zh
              ? "用一个真实的「v0.5 发布计划」项目走完四步：从本地文件仓打开、亲手编辑、框选交给多模型原位审阅，到写前权限放行——每一步都只看最关键的真实操作切片。"
              : "Follow one real project—the v0.5 Release Plan—across four crisp product slices: local vault, hands-on edit, multi-model inline diff, and contextual pre-write sign-off."}
          </p>
        </div>

        {/* 4-Step Hairline Switcher */}
        <div className="ws-steps-bar" role="tablist" aria-label={zh ? "四步协作流程" : "Four-step workspace flow"}>
          {steps.map((s) => {
            const active = step === s.id;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ws-step-btn ${active ? "is-active" : ""}`}
                onClick={() => {
                  setStep(s.id);
                  setPokeTick((n) => n + 1);
                }}
              >
                <span className="ws-step-num tabular">{s.num}</span>
                <span className="ws-step-name">
                  {isMobile ? (zh ? s.mobileZh : s.mobileEn) : zh ? s.labelZh : s.labelEn}
                </span>
                <span className="ws-step-sub">{zh ? s.subZh : s.subEn}</span>
              </button>
            );
          })}
        </div>

        {/* Focused Slice + Companion Aside */}
        <div className="ws-stage">
          <div className="ws-slice-main" role="tabpanel">
            {step === "vault" && (
              <div>
                <div className="ws-slice-head">
                  <span className="ws-file-crumb">
                    <span className="ws-file-dot" aria-hidden="true" />
                    <span>~/.3pace/projects/launch-v05</span>
                  </span>
                  <span className="ws-slice-meta tabular">
                    {selectedFile.hash} · {selectedFile.version}
                  </span>
                </div>

                <div className="ws-file-list" role="listbox" aria-label={zh ? "项目托管文件" : "Project hosted files"}>
                  {PROJECT_FILES.map((file) => {
                    const isSel = file.id === selectedFile.id;
                    return (
                      <button
                        key={file.id}
                        type="button"
                        role="option"
                        aria-selected={isSel}
                        className={`ws-file-row ${isSel ? "is-selected" : ""}`}
                        onClick={() => {
                          setSelectedFileId(file.id);
                          setPokeTick((n) => n + 1);
                        }}
                      >
                        <span className="ws-kind-pill">{file.kind}</span>
                        <span style={{ minWidth: 0 }}>
                          <span className="ws-file-name">{file.name}</span>
                          <span className="ws-file-desc">{zh ? file.descZh : file.descEn}</span>
                        </span>
                        <span className="ws-file-ver tabular">{file.version}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="ws-slice-foot">
                  <span className="ws-slice-meta">{zh ? selectedFile.syncZh : selectedFile.syncEn}</span>
                  <button
                    type="button"
                    className="ws-inline-btn is-primary"
                    onClick={() => {
                      setEditTab(selectedFile.id === "blob-store" ? "code" : "doc");
                      setStep("edit");
                      setPokeTick((n) => n + 1);
                    }}
                  >
                    <span>
                      {zh ? `打开 ${selectedFile.name} 手动编辑` : `Open ${selectedFile.name} to edit`}
                    </span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {step === "edit" && (
              <div>
                <div className="ws-editor-toolbar">
                  <div className="ws-mini-tabs" role="tablist" aria-label={zh ? "切换编辑器切片" : "Switch editor slice"}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editTab === "doc"}
                      className={`ws-mini-tab ${editTab === "doc" ? "is-active" : ""}`}
                      onClick={() => setEditTab("doc")}
                    >
                      v0.5-release-plan.md
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editTab === "code"}
                      className={`ws-mini-tab ${editTab === "code" ? "is-active" : ""}`}
                      onClick={() => setEditTab("code")}
                    >
                      blob-store.ts
                    </button>
                  </div>

                  <span className="ws-slice-meta tabular">
                    {hasManualEdit
                      ? zh
                        ? "已手动修订 · 自动草稿快照"
                        : "Edited manually · auto-saved locally"
                      : zh
                        ? "TipTap / CM6 · 本地零延迟"
                        : "TipTap / CM6 · 0ms local"}
                  </span>
                </div>

                {editTab === "doc" ? (
                  <div className="ws-editor-doc">
                    <h3 className="ws-doc-h">
                      {zh ? "1. 发布目标与本地托管基线" : "1. Release Goal & Local Hosting Baseline"}
                    </h3>
                    <p className="ws-doc-p">
                      {zh
                        ? "所有项目文档、代码与附件均以本机为单一事实源，脱离聊天框也能像独立专业软件一样顺手编辑。"
                        : "Every document, repo, and attachment treats your local disk as the source of truth—crafted to edit cleanly on its own."}
                    </p>

                    <div className="ws-live-edit-box">
                      <div className="ws-live-edit-label">
                        <span>{zh ? "可直接输入体验手动编辑 · Block #2" : "Live editable block · Block #2"}</span>
                        <button
                          type="button"
                          onClick={handleQuickManualEdit}
                          style={{
                            border: 0,
                            background: "transparent",
                            color: "var(--ink)",
                            fontSize: 11.5,
                            fontWeight: 650,
                            cursor: "pointer",
                            padding: 0,
                          }}
                        >
                          {zh ? "↻ 模拟手动修订" : "↻ Simulate manual edit"}
                        </button>
                      </div>
                      <textarea
                        className="ws-live-textarea"
                        aria-label={zh ? "手动编辑发布计划段落" : "Edit release plan paragraph"}
                        value={zh ? manualTextZh : manualTextEn}
                        onChange={(e) => {
                          if (zh) setManualTextZh(e.target.value);
                          else setManualTextEn(e.target.value);
                          setHasManualEdit(true);
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="ws-code-slice" role="region" aria-label="blob-store.ts">
                    <div className="ws-code-line">
                      <span className="ws-code-ln tabular">39</span>
                      <span className="ws-code-txt">export async function saveHostedBlob(bytes: Uint8Array) {"{"}</span>
                    </div>
                    <div className="ws-code-line is-focus">
                      <span className="ws-code-ln tabular">40</span>
                      <span className="ws-code-txt">  const sha = await digestSha256(bytes);</span>
                    </div>
                    <div className="ws-code-line is-focus">
                      <span className="ws-code-ln tabular">41</span>
                      <span className="ws-code-txt">  await writeAtomic(`objects/${"${sha}"}`, bytes);</span>
                    </div>
                    <div className="ws-code-line">
                      <span className="ws-code-ln tabular">42</span>
                      <span className="ws-code-txt">  return recordSnapshot(sha, {"{ origin: 'manual' }"});</span>
                    </div>
                    <div className="ws-code-line">
                      <span className="ws-code-ln tabular">43</span>
                      <span className="ws-code-txt">{"}"}</span>
                    </div>
                  </div>
                )}

                <div className="ws-slice-foot">
                  <span className="ws-slice-meta">
                    {zh ? "框选这段内容，让首屏的 AI 成员原位审校" : "Select this block to ask your AI team for inline diffs"}
                  </span>
                  <button
                    type="button"
                    className="ws-inline-btn is-primary"
                    onClick={() => {
                      setStep("diff");
                      setPokeTick((n) => n + 1);
                    }}
                  >
                    <span>{zh ? "框选交给 AI 团队" : "Send selection to AI"}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {step === "diff" && (
              <div>
                <div className="ws-slice-head">
                  <span className="ws-file-crumb">
                    <span className="ws-file-dot" aria-hidden="true" />
                    <span>v0.5-release-plan.md</span>
                  </span>
                  <span className="ws-slice-meta tabular">
                    {zh ? `快照 ${currentSnapshot} · 已采纳 ${acceptedCount}/2 块` : `Snapshot ${currentSnapshot} · ${acceptedCount}/2 accepted`}
                  </span>
                </div>

                <div className="ws-context-pill">
                  <span>{zh ? "上下文胶囊" : "Context Pill"}</span>
                  <span aria-hidden="true">·</span>
                  <span>v0.5-release-plan.md #Block 2–3</span>
                </div>

                <div className="ws-hunk-list">
                  {/* Hunk 1 by Architect (Claude) */}
                  <div className="ws-hunk">
                    <div className="ws-hunk-head">
                      <span className="ws-hunk-author">
                        <RealBotAvatar
                          bot={V4_BOT_ROSTER.rocket}
                          size={28}
                          state={hunk1 === "accepted" ? "celebrate" : "writing"}
                          pokeKey={pokeTick}
                          pokeKind="bounce"
                          interactive={false}
                        />
                        <span>Architect</span>
                        <span className="ws-hunk-model">
                          <ClaudeLogo size={12} />
                          <span>{models.claude}</span>
                        </span>
                      </span>

                      <div className="ws-hunk-actions">
                        <button
                          type="button"
                          className={`ws-hunk-btn is-accept ${hunk1 === "accepted" ? "is-chosen" : ""}`}
                          aria-pressed={hunk1 === "accepted"}
                          onClick={() => {
                            setHunk1("accepted");
                            setPokeTick((n) => n + 1);
                          }}
                        >
                          <Check size={13} />
                          <span>{zh ? "接受" : "Accept"}</span>
                        </button>
                        <button
                          type="button"
                          className={`ws-hunk-btn is-reject ${hunk1 === "rejected" ? "is-chosen" : ""}`}
                          aria-pressed={hunk1 === "rejected"}
                          onClick={() => {
                            setHunk1("rejected");
                            setPokeTick((n) => n + 1);
                          }}
                        >
                          <X size={13} />
                          <span>{zh ? "拒绝" : "Reject"}</span>
                        </button>
                      </div>
                    </div>

                    <div className="ws-diff-del">
                      <span className="ws-diff-sign" aria-hidden="true">
                        −
                      </span>
                      <span>{zh ? manualTextZh : manualTextEn}</span>
                    </div>
                    <div className={`ws-diff-add ${hunk1 === "rejected" ? "is-rejected" : ""}`}>
                      <span className="ws-diff-sign" aria-hidden="true">
                        +
                      </span>
                      <span>
                        {zh
                          ? "本次 v0.5 将全部项目文件落盘 ~/.3pace/objects/<sha256>，首批开放文档、代码、PDF 与文件中心，写前自动拍不可变快照。"
                          : "v0.5 stores all project files under ~/.3pace/objects/<sha256>, shipping Docs, Code, PDF, and File Vault first with automatic pre-write snapshots."}
                      </span>
                    </div>
                  </div>

                  {/* Hunk 2 by Reviewer (GPT) */}
                  <div className="ws-hunk">
                    <div className="ws-hunk-head">
                      <span className="ws-hunk-author">
                        <RealBotAvatar
                          bot={V4_BOT_ROSTER.birdie}
                          size={28}
                          state={hunk2 === "accepted" ? "celebrate" : "happy"}
                          pokeKey={pokeTick}
                          pokeKind="nod"
                          interactive={false}
                        />
                        <span>Reviewer</span>
                        <span className="ws-hunk-model">
                          <OpenAiLogo size={12} />
                          <span>{models.openai}</span>
                        </span>
                      </span>

                      <div className="ws-hunk-actions">
                        <button
                          type="button"
                          className={`ws-hunk-btn is-accept ${hunk2 === "accepted" ? "is-chosen" : ""}`}
                          aria-pressed={hunk2 === "accepted"}
                          onClick={() => {
                            setHunk2("accepted");
                            setPokeTick((n) => n + 1);
                          }}
                        >
                          <Check size={13} />
                          <span>{zh ? "接受" : "Accept"}</span>
                        </button>
                        <button
                          type="button"
                          className={`ws-hunk-btn is-reject ${hunk2 === "rejected" ? "is-chosen" : ""}`}
                          aria-pressed={hunk2 === "rejected"}
                          onClick={() => {
                            setHunk2("rejected");
                            setPokeTick((n) => n + 1);
                          }}
                        >
                          <X size={13} />
                          <span>{zh ? "拒绝" : "Reject"}</span>
                        </button>
                      </div>
                    </div>

                    <div className="ws-diff-del">
                      <span className="ws-diff-sign" aria-hidden="true">
                        −
                      </span>
                      <span>
                        {zh
                          ? "表格、矢量设计与媒体编辑器随首页一次性同步上线。"
                          : "Sheets, Vector Design, and Media Studio ship together on day one."}
                      </span>
                    </div>
                    <div className={`ws-diff-add ${hunk2 === "rejected" ? "is-rejected" : ""}`}>
                      <span className="ws-diff-sign" aria-hidden="true">
                        +
                      </span>
                      <span>
                        {zh
                          ? "表格、白板、矢量设计/PPT 与媒体剪辑按 Phase 2–3 独立验收通过后逐项点亮，确保所见即所得。"
                          : "Sheets, Board, Vector Design/Slides, and Media unlock progressively as each Phase 2–3 editor passes QA."}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="ws-slice-foot">
                  <button type="button" className="ws-inline-btn" onClick={handleResetDiffs}>
                    <RotateCcw size={13} />
                    <span>{zh ? "一键回滚至 v12" : "Revert to v12"}</span>
                  </button>

                  <button
                    type="button"
                    className="ws-inline-btn is-primary"
                    onClick={() => {
                      setStep("guard");
                      setPokeTick((n) => n + 1);
                    }}
                  >
                    <span>{zh ? "查看写前权限与 P2P 同步" : "Review guardrails & sync"}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {step === "guard" && (
              <div className="ws-guard-strip">
                <div className="ws-slice-head">
                  <span className="ws-file-crumb">
                    <ShieldCheck size={15} />
                    <span>{zh ? "写前权限 ActionCard" : "Pre-Write Permission ActionCard"}</span>
                  </span>
                  <span className="ws-slice-meta tabular">
                    {approved ? (zh ? "已放行 · 审计已落盘" : "Approved · Logged") : zh ? "等待本人拍板" : "Awaiting Sign-Off"}
                  </span>
                </div>

                <div className="ws-guard-facts">
                  <div>
                    <span className="ws-guard-fact-k">{zh ? "改动范围" : "SCOPE"}</span>
                    <span className="ws-guard-fact-v">v0.5-release-plan.md · Block #2–#3</span>
                  </div>
                  <div>
                    <span className="ws-guard-fact-k">{zh ? "本地存放" : "STORED AT"}</span>
                    <span className="ws-guard-fact-v">~/.3pace/objects + 快照 v12 留底</span>
                  </div>
                  <div>
                    <span className="ws-guard-fact-k">{zh ? "谁会同步" : "P2P SYNC"}</span>
                    <span className="ws-guard-fact-v">
                      {zh ? "仅 3 位项目成员（Iroh E2EE，0B 经云端）" : "3 project peers only (Iroh E2EE, 0B cloud)"}
                    </span>
                  </div>
                  <div>
                    <span className="ws-guard-fact-k">{zh ? "确认规则" : "APPROVAL"}</span>
                    <span className="ws-guard-fact-v">
                      {zh ? "共享项目写入 · 需成员本人单次或永久授权" : "Shared project write · human approval required"}
                    </span>
                  </div>
                </div>

                <div className="ws-guard-bar">
                  <div className={`ws-guard-status ${approved ? "is-approved" : ""}`}>
                    <RealBotAvatar
                      bot={V4_BOT_ROSTER.crown}
                      size={38}
                      state={approved ? "celebrate" : "approval"}
                      pokeKey={pokeTick}
                      pokeKind="spin"
                      interactive={false}
                    />
                    <span>
                      {approved
                        ? zh
                          ? "已放行并经 Iroh P2P 加密同步至项目队友"
                          : "Signed off and synced to teammates via Iroh P2P"
                        : zh
                          ? "Sentinel 已暂停写入，确认后立即落盘并同步"
                          : "Sentinel paused write—sign off to commit and sync"}
                    </span>
                  </div>

                  <button
                    type="button"
                    className={`ws-inline-btn ${approved ? "is-approved" : "is-primary"}`}
                    aria-pressed={approved}
                    onClick={handleToggleApprove}
                  >
                    {approved ? (zh ? "✓ 已放行并留痕" : "✓ Approved & Logged") : zh ? "单次放行" : "Approve Once"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right Companion Narrative Column */}
          <aside className="ws-aside">
            <div className="ws-aside-actors">
              {activeAside.bots.map((shapeKey) => (
                <button
                  key={shapeKey}
                  type="button"
                  className="ws-bot-btn"
                  onClick={() => setPokeTick((n) => n + 1)}
                  aria-label={zh ? `与 ${V4_BOT_ROSTER[shapeKey].labelZh} 互动` : `Poke ${V4_BOT_ROSTER[shapeKey].labelEn}`}
                >
                  <RealBotAvatar
                    bot={V4_BOT_ROSTER[shapeKey]}
                    size={isMobile ? 38 : 44}
                    state={step === "guard" && approved ? "celebrate" : "idle"}
                    pokeKey={pokeTick}
                    pokeKind="bounce"
                  />
                </button>
              ))}
            </div>

            <h3 className="ws-aside-heading">{zh ? activeAside.headingZh : activeAside.headingEn}</h3>
            <p className="ws-aside-copy">{zh ? activeAside.copyZh : activeAside.copyEn}</p>

            <ul className="ws-trust-list">
              {(zh ? activeAside.pointsZh : activeAside.pointsEn).map(([label, desc]) => (
                <li key={label} className="ws-trust-item">
                  <span className="ws-trust-dot" aria-hidden="true" />
                  <span>
                    <strong>{label}：</strong>
                    {desc}
                  </span>
                </li>
              ))}
            </ul>
          </aside>
        </div>

        {/* ── Act 3 · Compact Frameless Editor Matrix Band (#editors) ── */}
        <div
          id="editors"
          ref={matrixReveal.ref}
          className={`em-band choreo-group ${matrixReveal.visible ? "is-in" : ""}`}
        >
          <div className="em-head">
            <div className="em-head-copy">
              <p className="ws-eyebrow st-1">
                <span className="ws-eyebrow-num">02</span>
                <span aria-hidden="true">·</span>
                <span>{zh ? "全模态编辑器矩阵" : "UNIFIED EDITOR MATRIX"}</span>
              </p>
              <h2 className="ws-title st-2">
                {zh ? "9 类托管文件与编辑器，一套单色内核。" : "Nine editors. One monochrome shell."}
              </h2>
              <p className="ws-lead st-3">
                {zh
                  ? "首页先讲透文档与代码的核心闭环；其余表格、白板、矢量设计、PPT、PDF 与媒体剪辑均以 MIT / Apache-2.0 行业内核重建，按真实 QA 验收进度滚动点亮。"
                  : "Every modality—from Docs and Code to Sheets, Vector Design, Slides, PDF, and Media—runs on open MIT/Apache-2.0 cores and unlocks honestly as each passes QA."}
              </p>
            </div>

            <a href="./editors.html" className="em-all-link st-3">
              <span>{zh ? "进入独立「编辑器」深度页" : "Open full Editors page"}</span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>

          <div className="em-pills st-3" role="tablist" aria-label={zh ? "选择编辑器类型" : "Choose editor modality"}>
            {EDITOR_SPECS.map((ed) => {
              const active = ed.id === activeEditor.id;
              return (
                <button
                  key={ed.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`em-pill ${active ? "is-active" : ""}`}
                  onClick={() => setActiveEditorId(ed.id)}
                >
                  <span className="em-pill-num tabular">{ed.num}</span>
                  <span>{zh ? ed.titleZh : ed.titleEn}</span>
                </button>
              );
            })}
          </div>

          <div className="em-detail st-4" role="tabpanel">
            <div>
              <div className="em-detail-top">
                <RealBotAvatar
                  bot={V4_BOT_ROSTER[activeEditor.botShape]}
                  size={44}
                  state="idle"
                  pokeKey={activeEditor.id.length}
                  pokeKind="nod"
                />
                <div>
                  <h3 className="em-detail-title">
                    {zh ? activeEditor.titleZh : activeEditor.titleEn}
                  </h3>
                  <span
                    className={`em-phase-badge ${activeEditor.phase === "phase1" ? "is-phase1" : ""}`}
                  >
                    {zh ? activeEditor.statusZh : activeEditor.statusEn} · {activeEditor.license}
                  </span>
                </div>
              </div>

              <p className="em-detail-tagline">
                {zh ? activeEditor.taglineZh : activeEditor.taglineEn}
              </p>

              <div className="em-spec-rows">
                <div className="em-spec-row">
                  <span className="em-spec-k">{zh ? "行业内核" : "KERNEL"}</span>
                  <span className="em-spec-v">{activeEditor.kernel}</span>
                </div>
                <div className="em-spec-row">
                  <span className="em-spec-k">{zh ? "AI 粒度" : "AI OPS"}</span>
                  <span className="em-spec-v">
                    {zh ? activeEditor.aiGranularityZh : activeEditor.aiGranularityEn}
                  </span>
                </div>
                <div className="em-spec-row">
                  <span className="em-spec-k">{zh ? "移动端" : "MOBILE"}</span>
                  <span className="em-spec-v">
                    {zh ? activeEditor.mobileZh : activeEditor.mobileEn}
                  </span>
                </div>
              </div>
            </div>

            <div className="em-preview-box">
              <div className="ws-slice-head">
                <span className="ws-file-crumb">
                  <span className="ws-file-dot" aria-hidden="true" />
                  <span>{activeEditor.slicePreview.fileName}</span>
                </span>
                <span className="ws-slice-meta">
                  {zh ? activeEditor.slicePreview.metaZh : activeEditor.slicePreview.metaEn}
                </span>
              </div>

              <div className="em-preview-lines">
                {activeEditor.slicePreview.lines.map((line, i) => (
                  <div
                    key={`${activeEditor.id}-${i}`}
                    className={`em-preview-line ${
                      line.tone === "del"
                        ? "is-del"
                        : line.tone === "add"
                          ? "is-add"
                          : line.tone === "accent"
                            ? "is-accent"
                            : ""
                    }`}
                  >
                    <span className="em-preview-lbl">{line.label}</span>
                    <span>{zh ? line.textZh : line.textEn}</span>
                  </div>
                ))}
              </div>

              <div className="ws-slice-foot">
                <span className="ws-slice-meta">
                  {zh ? activeEditor.formatsZh : activeEditor.formatsEn}
                </span>
                <a href={`./editors.html#${activeEditor.id}`} className="ws-inline-btn">
                  <span>{zh ? "查看完整规格" : "Full spec"}</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
