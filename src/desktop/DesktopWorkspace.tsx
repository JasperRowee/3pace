import { useState } from "react";
import {
  ArrowUpRight,
  Check,
  Code2,
  FileText,
  FolderLock,
  History,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { ClaudeLogo, OpenAiLogo } from "../components/BrandIcons.tsx";
import { LIVING_CAST, RealBotAvatar } from "../components/RealAvatars.tsx";
import { EDITOR_SPECS, type EditorSpec } from "../config/editors.ts";
import { useFlagshipModels } from "../config/models.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

type RailStepId = "vault" | "edit" | "diff" | "guard";
type HostedFileId = "plan" | "code";
type HunkStatus = "pending" | "accepted" | "rejected";

const INITIAL_DOC_ZH = `# Nova Launch · v0.5 发布计划

## 1. 本地托管与寻址
所有文档与二进制资产落盘至 ~/.3pace/objects/<sha256>，
元数据与 SQLite FTS5 索引分离存储，断网秒开项目。

## 2. 团队协作边界
仅与当前房间 3 位成员通过 Iroh QUIC 端到端加密同步，
云端中继不接触任何明文正文。`;

const INITIAL_DOC_EN = `# Nova Launch · v0.5 Release Plan

## 1. Local Hosting & Addressing
All docs and binary assets live in ~/.3pace/objects/<sha256>,
separated from SQLite FTS5 metadata for instant offline loads.

## 2. Team Sync Boundaries
Encrypted Iroh QUIC deltas sync exclusively with 3 room peers;
relays never see a single byte of plaintext.`;

const CODE_SLICE_LINES = [
  { num: "38", text: "import { sha256 } from '@3pace/crypto';" },
  { num: "39", text: "import { atomicWriteObject, captureSnapshot } from './vault';" },
  { num: "40", text: "" },
  { num: "41", text: "export async function putHostedBlob(projectId: string, buf: Uint8Array) {" },
  { num: "42", text: "  const hash = sha256(buf);" },
  { num: "43", text: "  await atomicWriteObject(`~/.3pace/objects/${hash}`, buf);" },
  { num: "44", text: "  return captureSnapshot(projectId, { hash, bytes: buf.byteLength });" },
  { num: "45", text: "}" },
] as const;

const FEATURED_EDITOR_IDS = new Set(["doc", "code", "design", "media"]);

export function DesktopWorkspace({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const flagships = useFlagshipModels();
  const wbReveal = useReveal(0.12);
  const edReveal = useReveal(0.14);

  const [railStep, setRailStep] = useState<RailStepId>("diff");
  const [activeFile, setActiveFile] = useState<HostedFileId>("plan");
  const [docContentZh, setDocContentZh] = useState(INITIAL_DOC_ZH);
  const [docContentEn, setDocContentEn] = useState(INITIAL_DOC_EN);
  const [hunk1, setHunk1] = useState<HunkStatus>("pending");
  const [hunk2, setHunk2] = useState<HunkStatus>("pending");
  const [manualSaved, setManualSaved] = useState(false);
  const [guardGranted, setGuardGranted] = useState(false);
  const [sentinelPoke, setSentinelPoke] = useState(0);

  const [activeEditorId, setActiveEditorId] = useState<string>("doc");

  const acceptedCount = (hunk1 === "accepted" ? 1 : 0) + (hunk2 === "accepted" ? 1 : 0);
  const snapshotVer = acceptedCount > 0 || manualSaved ? "v13" : "v12";
  const canRollback = snapshotVer === "v13" || hunk1 !== "pending" || hunk2 !== "pending";

  const activeEditor: EditorSpec =
    EDITOR_SPECS.find((e) => e.id === activeEditorId) ?? EDITOR_SPECS[0]!;
  const activeEditorBot = LIVING_CAST[activeEditor.castKey];

  const handleRollback = () => {
    setHunk1("pending");
    setHunk2("pending");
    setManualSaved(false);
    setDocContentZh(INITIAL_DOC_ZH);
    setDocContentEn(INITIAL_DOC_EN);
  };

  const handleGrantOnce = () => {
    setGuardGranted(true);
    setSentinelPoke((n) => n + 1);
  };

  const railSteps: readonly { id: RailStepId; num: string; labelZh: string; labelEn: string }[] = [
    { id: "vault", num: "01", labelZh: "本地托管仓", labelEn: "Local Vault" },
    { id: "edit", num: "02", labelZh: "亲手编辑", labelEn: "Direct Edit" },
    { id: "diff", num: "03", labelZh: "AI 原位 Diff", labelEn: "Inline Diff" },
    { id: "guard", num: "04", labelZh: "写前护栏", labelEn: "Write Guard" },
  ];

  const activeFileName = activeFile === "plan" ? "v0.5-release-plan.md" : "src/sync/blob-store.ts";

  return (
    <section id="workspace" className="dk-band dk-workspace-band">
      <div className="dk-shell">
        {/* Centered Wide Editorial Overline — distinct from Act 01's split header */}
        <div
          ref={wbReveal.ref}
          className={`dk-ws-intro dk-reveal ${wbReveal.visible ? "is-in" : ""}`}
        >
          <span className="dk-act-index tabular">ACT 02 / INTEGRATED WORKBENCH</span>
          <h2 className="dk-ws-title">
            {zh ? (
              <>
                你亲手改，AI 原位提 Diff，
                <br />
                版本永远可回退。
              </>
            ) : (
              <>
                Edit by hand. Review AI inline.
                <br />
                Roll back anytime.
              </>
            )}
          </h2>
          <p className="dk-ws-sub">
            {zh
              ? "不必把文件上传到任何云端 SaaS——9 类原生编辑器共享一套 44px 单色工作台、内容寻址本地仓与写前护栏。"
              : "No cloud uploads needed. Nine native editors share one 44px monochrome shell, a content-addressed vault, and pre-write sign-off."}
          </p>
        </div>

        {/* Floating Tactile macOS Workbench on Warm Paper */}
        <div className="dk-paper-plinth">
          <div className="dk-mac-workbench">
            {/* Left 210px Vertical Chapter Rail */}
            <aside className="dk-ws-rail">
              <div className="dk-ws-traffic" aria-hidden="true">
                <span style={{ background: "#FF5F56" }} />
                <span style={{ background: "#FFBD2E" }} />
                <span style={{ background: "#27C93F" }} />
              </div>

              <div className="dk-ws-rail-group">
                <div className="dk-ws-rail-kicker">
                  {zh ? "工作流步骤" : "WORKBENCH FLOW"}
                </div>
                <nav className="dk-ws-rail-nav" aria-label={zh ? "工作台章节" : "Workbench chapters"}>
                  {railSteps.map((step) => (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => setRailStep(step.id)}
                      className={`dk-rail-item ${railStep === step.id ? "is-active" : ""}`}
                    >
                      <span className="dk-rail-num tabular">{step.num}</span>
                      <span>{zh ? step.labelZh : step.labelEn}</span>
                    </button>
                  ))}
                </nav>
              </div>

              <div className="dk-ws-rail-divider" />

              <div className="dk-ws-rail-group">
                <div className="dk-ws-rail-kicker">
                  {zh ? "本地托管文件" : "HOSTED FILES"}
                </div>
                <div className="dk-rail-files">
                  <button
                    type="button"
                    onClick={() => setActiveFile("plan")}
                    className={`dk-rail-file ${activeFile === "plan" ? "is-active" : ""}`}
                  >
                    <FileText size={13.5} />
                    <span>v0.5-release-plan.md</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveFile("code")}
                    className={`dk-rail-file ${activeFile === "code" ? "is-active" : ""}`}
                  >
                    <Code2 size={13.5} />
                    <span>blob-store.ts</span>
                  </button>
                </div>
              </div>

              <div className="dk-rail-foot tabular">
                <FolderLock size={13} />
                <span>~/.3pace/objects</span>
              </div>
            </aside>

            {/* Right Spacious Unified 44px EditorShell Canvas */}
            <div className="dk-ws-main">
              <div className="dk-ws-shellbar">
                <div className="dk-ws-file-crumb">
                  <span className="dk-live-dot" aria-hidden="true" />
                  <code className="dk-ws-filename">{activeFileName}</code>
                  <span className="dk-ws-kind-pill">
                    {activeFile === "plan" ? "ProseMirror" : "CodeMirror 6"}
                  </span>
                </div>

                <div className="dk-ws-shell-actions tabular">
                  <span className={`dk-snap-badge ${snapshotVer === "v13" ? "is-bumped" : ""}`}>
                    <History size={12.5} />
                    <span>
                      {snapshotVer === "v13"
                        ? zh
                          ? "快照 v12 → v13"
                          : "Snapshot v12 → v13"
                        : zh
                          ? "当前快照 v12"
                          : "Snapshot v12"}
                    </span>
                  </span>

                  <button
                    type="button"
                    onClick={handleRollback}
                    disabled={!canRollback}
                    className="dk-rollback-btn"
                  >
                    <RotateCcw size={12.5} />
                    <span>{zh ? "一键回滚" : "Rollback"}</span>
                  </button>
                </div>
              </div>

              {/* Dynamic Canvas Area */}
              <div className="dk-ws-canvas">
                {railStep === "vault" && (
                  <div className="dk-ws-vault">
                    <div className="dk-ws-vault-top">
                      <div>
                        <h3 className="dk-ws-panel-h">
                          {zh ? "内容寻址本地托管仓 · ~/.3pace/objects" : "Content-Addressed Local Vault"}
                        </h3>
                        <p className="dk-ws-panel-p">
                          {zh
                            ? "正文与大文件按 SHA-256 去重落盘，元数据与 SQLite FTS5 全文检索毫秒响应，无需联网也能秒开整个项目。"
                            : "Blobs deduplicate by SHA-256 while SQLite FTS5 powers millisecond offline search across every hosted asset."}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRailStep("edit")}
                        className="dk-mini-solid"
                      >
                        {zh ? "打开亲手编辑" : "Open Editor"}
                      </button>
                    </div>

                    <div className="dk-vault-rows tabular">
                      {[
                        {
                          file: "v0.5-release-plan.md",
                          sha: "sha256:9a4f…c82e",
                          ver: snapshotVer,
                          aclZh: "3 位成员 E2EE",
                          aclEn: "3 Peers E2EE",
                          id: "plan" as HostedFileId,
                        },
                        {
                          file: "src/sync/blob-store.ts",
                          sha: "sha256:3c71…d019",
                          ver: "Worktree #4",
                          aclZh: "本机 Git 挂载",
                          aclEn: "Mounted Repo",
                          id: "code" as HostedFileId,
                        },
                        {
                          file: "q4-launch-budget.sheet",
                          sha: "sha256:e51b…77a4",
                          ver: "v09",
                          aclZh: "公式依赖已索引",
                          aclEn: "Formulas Indexed",
                          id: "plan" as HostedFileId,
                        },
                      ].map((row) => (
                        <button
                          key={row.file}
                          type="button"
                          onClick={() => {
                            setActiveFile(row.id);
                            setRailStep("edit");
                          }}
                          className="dk-vault-row"
                        >
                          <span className="dk-vault-fname">{row.file}</span>
                          <code className="dk-vault-sha">{row.sha}</code>
                          <span className="dk-vault-ver">{row.ver}</span>
                          <span className="dk-vault-acl">{zh ? row.aclZh : row.aclEn}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {railStep === "edit" && (
                  <div className="dk-ws-edit">
                    <div className="dk-ws-edit-bar">
                      <span className="dk-ws-edit-hint">
                        {activeFile === "plan"
                          ? zh
                            ? "直接键入修改本地文档，AI 不会锁死你的光标"
                            : "Type directly—AI never locks or hijacks your cursor"
                          : zh
                            ? "CodeMirror 6 增量代码切片 · 支持一键切回文档手改"
                            : "CodeMirror 6 code slice — switch back to Markdown anytime"}
                      </span>
                      <div className="dk-ws-edit-btns">
                        <button
                          type="button"
                          onClick={() => setActiveFile(activeFile === "plan" ? "code" : "plan")}
                          className="dk-mini-ghost"
                        >
                          {activeFile === "plan"
                            ? zh
                              ? "切到 blob-store.ts"
                              : "Switch to blob-store.ts"
                            : zh
                              ? "切回文档手改"
                              : "Back to Doc"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setManualSaved(true)}
                          className="dk-mini-solid"
                        >
                          {manualSaved
                            ? zh
                              ? "已拍下快照 v13"
                              : "Saved Snapshot v13"
                            : zh
                              ? "保存快照"
                              : "Save Snapshot"}
                        </button>
                      </div>
                    </div>

                    {activeFile === "plan" ? (
                      <textarea
                        className="dk-live-textarea"
                        value={zh ? docContentZh : docContentEn}
                        onChange={(e) =>
                          zh ? setDocContentZh(e.target.value) : setDocContentEn(e.target.value)
                        }
                        rows={9}
                        spellCheck={false}
                        aria-label={zh ? "本地文档实时编辑区" : "Local document live editor"}
                      />
                    ) : (
                      <div className="dk-code-slice tabular">
                        {CODE_SLICE_LINES.map((ln) => (
                          <div key={ln.num} className="dk-code-line">
                            <span className="dk-code-ln">{ln.num}</span>
                            <code>{ln.text || " "}</code>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {railStep === "diff" && (
                  <div className="dk-ws-diff">
                    <div className="dk-diff-banner">
                      <div className="dk-diff-agents">
                        <span className="dk-agent-chip">
                          <ClaudeLogo size={13} />
                          <span>Architect · {flagships.claude}</span>
                        </span>
                        <span className="dk-agent-chip">
                          <OpenAiLogo size={13} />
                          <span>Reviewer · {flagships.openai}</span>
                        </span>
                      </div>
                      <span className="dk-diff-counter tabular">
                        {zh
                          ? `已采纳 ${acceptedCount} / 2 处 Hunk`
                          : `Accepted ${acceptedCount} / 2 Hunks`}
                      </span>
                    </div>

                    {/* Hunk 1 — Architect */}
                    <div className={`dk-hunk-card is-${hunk1}`}>
                      <div className="dk-hunk-head">
                        <div className="dk-hunk-author">
                          <RealBotAvatar bot={LIVING_CAST.architect} size={26} state="working" followPointer={false} />
                          <strong>Hunk #1 · Architect</strong>
                          <span className="dk-hunk-loc tabular">
                            {activeFile === "plan" ? "§2.1 · L14–16" : "blob-store.ts · L42–44"}
                          </span>
                        </div>
                        <div className="dk-hunk-actions">
                          <button
                            type="button"
                            onClick={() => setHunk1("accepted")}
                            className={`dk-hunk-btn is-accept ${hunk1 === "accepted" ? "is-picked" : ""}`}
                          >
                            <Check size={12.5} />
                            <span>{zh ? "接受" : "Accept"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setHunk1("rejected")}
                            className={`dk-hunk-btn is-reject ${hunk1 === "rejected" ? "is-picked" : ""}`}
                          >
                            <X size={12.5} />
                            <span>{zh ? "拒绝" : "Reject"}</span>
                          </button>
                        </div>
                      </div>
                      <div className="dk-hunk-lines tabular">
                        <div className="dk-diff-del">
                          <span>−</span>
                          <code>
                            {activeFile === "plan"
                              ? zh
                                ? "项目文件打包进单个 JSON 并全量广播给所有在线端。"
                                : "Bundle all project files into one JSON blob and broadcast on join."
                              : "await db.writeFullSnapshot(JSON.stringify(buf));"}
                          </code>
                        </div>
                        <div className="dk-diff-add">
                          <span>+</span>
                          <code>
                            {activeFile === "plan"
                              ? zh
                                ? "正文落盘 ~/.3pace/objects/<sha256>，Iroh P2P 按块增量同步，0B 经云端。"
                                : "Store blobs in ~/.3pace/objects/<sha256>; sync Iroh P2P deltas with 0B cloud transit."
                              : "const hash = sha256(buf); return atomicWriteObject(hash, buf);"}
                          </code>
                        </div>
                      </div>
                    </div>

                    {/* Hunk 2 — Reviewer */}
                    <div className={`dk-hunk-card is-${hunk2}`}>
                      <div className="dk-hunk-head">
                        <div className="dk-hunk-author">
                          <RealBotAvatar bot={LIVING_CAST.reviewer} size={26} state="working" followPointer={false} />
                          <strong>Hunk #2 · Reviewer</strong>
                          <span className="dk-hunk-loc tabular">
                            {activeFile === "plan" ? "§2.4 · L28–30" : "blob-store.ts · L51–53"}
                          </span>
                        </div>
                        <div className="dk-hunk-actions">
                          <button
                            type="button"
                            onClick={() => setHunk2("accepted")}
                            className={`dk-hunk-btn is-accept ${hunk2 === "accepted" ? "is-picked" : ""}`}
                          >
                            <Check size={12.5} />
                            <span>{zh ? "接受" : "Accept"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setHunk2("rejected")}
                            className={`dk-hunk-btn is-reject ${hunk2 === "rejected" ? "is-picked" : ""}`}
                          >
                            <X size={12.5} />
                            <span>{zh ? "拒绝" : "Reject"}</span>
                          </button>
                        </div>
                      </div>
                      <div className="dk-hunk-lines tabular">
                        <div className="dk-diff-del">
                          <span>−</span>
                          <code>
                            {activeFile === "plan"
                              ? zh
                                ? "AI 改写共享项目文件后自动静默保存。"
                                : "Silently overwrite shared project files after agent completion."
                              : "return fs.writeFile(targetPath, nextBytes);"}
                          </code>
                        </div>
                        <div className="dk-diff-add">
                          <span>+</span>
                          <code>
                            {activeFile === "plan"
                              ? zh
                                ? "每次落盘前强制生成不可变快照 v13，并经 Sentinel 写前权限卡确认。"
                                : "Capture immutable snapshot v13 before write and require Sentinel ActionCard approval."
                              : "await captureSnapshot(id); return guardWrite(targetPath, nextBytes);"}
                          </code>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {railStep === "guard" && (
                  <div className="dk-ws-guard">
                    <div className="dk-guard-card">
                      <div className="dk-guard-left">
                        <RealBotAvatar
                          bot={LIVING_CAST.sentinel}
                          size={62}
                          state={guardGranted ? "celebrate" : "approval"}
                          pokeKey={sentinelPoke}
                          pokeKind="bounce"
                          followPointer
                        />
                      </div>

                      <div className="dk-guard-body">
                        <div className="dk-guard-kicker">
                          {guardGranted ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}
                          <span>
                            {guardGranted
                              ? zh
                                ? "写前权限已单次放行 · 快照已归档"
                                : "Single-Use Write Granted · Snapshot Archived"
                              : zh
                                ? "Sentinel 写前护栏 · 等待单次授权"
                                : "Sentinel Pre-Write Guard · Awaiting Sign-Off"}
                          </span>
                        </div>

                        <h4 className="dk-guard-title">
                          {zh
                            ? `Architect 请求将 ${activeFileName} 的 2 处 Diff 写入本地仓`
                            : `Architect requests writing 2 hunks into ${activeFileName}`}
                        </h4>

                        <div className="dk-guard-specs tabular">
                          <span>{zh ? "影响范围：仅当前文件" : "Scope: Single file only"}</span>
                          <span>·</span>
                          <span>{zh ? "P2P 对象：Alex, Mia" : "P2P Peers: Alex, Mia"}</span>
                          <span>·</span>
                          <span>{zh ? "自动快照：v12 → v13" : "Auto Snapshot: v12 → v13"}</span>
                        </div>

                        <div className="dk-guard-actions">
                          <button
                            type="button"
                            onClick={handleGrantOnce}
                            className={`dk-guard-cta ${guardGranted ? "is-granted" : ""}`}
                          >
                            {guardGranted ? (
                              <>
                                <Check size={14} />
                                <span>{zh ? "已单次放行落盘" : "Approved Once"}</span>
                              </>
                            ) : (
                              <span>{zh ? "单次放行落盘" : "Approve Once"}</span>
                            )}
                          </button>

                          {guardGranted && (
                            <button
                              type="button"
                              onClick={() => setGuardGranted(false)}
                              className="dk-mini-ghost"
                            >
                              {zh ? "重置演示" : "Reset"}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 9 Shipped Editors Asymmetric Editorial Magazine Showcase */}
        <div
          ref={edReveal.ref}
          className={`dk-editors-spread dk-reveal ${edReveal.visible ? "is-in" : ""}`}
        >
          <div className="dk-editors-wall-col">
            <div className="dk-editors-wall-head">
              <div>
                <span className="dk-act-index tabular">09 SHIPPED EDITORS</span>
                <h3 className="dk-editors-h3">
                  {zh ? "9 大专业编辑器，全部已交付本地可用。" : "Nine real editors, all shipped locally."}
                </h3>
              </div>
              <a href="./editors.html" className="dk-editors-all-pill">
                <span>{zh ? "查看全部 9 类详情" : "All 9 Editor Specs"}</span>
                <ArrowUpRight size={14} />
              </a>
            </div>

            {/* Irregular-scale freeform editorial tag wall */}
            <div className="dk-editor-wall" role="tablist" aria-label={zh ? "9 大已交付编辑器" : "9 Shipped Editors"}>
              {EDITOR_SPECS.map((spec) => {
                const isActive = spec.id === activeEditor.id;
                const isFeatured = FEATURED_EDITOR_IDS.has(spec.id);
                return (
                  <button
                    key={spec.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onMouseEnter={() => setActiveEditorId(spec.id)}
                    onClick={() => setActiveEditorId(spec.id)}
                    className={`dk-ed-tag ${isFeatured ? "is-featured" : ""} ${isActive ? "is-active" : ""}`}
                  >
                    <span className="dk-ed-tag-num tabular">{spec.num}</span>
                    <span className="dk-ed-tag-title">{zh ? spec.titleZh : spec.titleEn}</span>
                    <span className="dk-ed-tag-kind">{spec.kindTag}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Live Slice Preview Specimen Board */}
          <div className="dk-editor-specimen" role="tabpanel">
            <div className="dk-specimen-head">
              <div className="dk-specimen-ident">
                <RealBotAvatar
                  bot={activeEditorBot}
                  size={54}
                  state="excited"
                  followPointer
                />
                <div>
                  <div className="dk-specimen-kicker tabular">
                    <span>{activeEditor.num}</span>
                    <span>·</span>
                    <span>{zh ? activeEditor.statusZh : activeEditor.statusEn}</span>
                  </div>
                  <h4 className="dk-specimen-title">
                    {zh ? activeEditor.titleZh : activeEditor.titleEn}
                  </h4>
                </div>
              </div>

              <span className="dk-specimen-license tabular">{activeEditor.license}</span>
            </div>

            <p className="dk-specimen-tagline">
              {zh ? activeEditor.taglineZh : activeEditor.taglineEn}
            </p>

            {/* Live slicePreview */}
            <div className="dk-slice-box">
              <div className="dk-slice-bar tabular">
                <code>{activeEditor.slicePreview.fileName}</code>
                <span>{zh ? activeEditor.slicePreview.metaZh : activeEditor.slicePreview.metaEn}</span>
              </div>
              <div className="dk-slice-lines">
                {activeEditor.slicePreview.lines.map((line, idx) => (
                  <div
                    key={`${activeEditor.id}-${idx}`}
                    className={`dk-slice-row ${line.tone ? `is-${line.tone}` : ""}`}
                  >
                    <span className="dk-slice-lbl tabular">{line.label}</span>
                    <span className="dk-slice-txt">{zh ? line.textZh : line.textEn}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="dk-specimen-foot">
              <div className="dk-specimen-kernel">
                <Sparkles size={13} />
                <span>{activeEditor.kernel}</span>
              </div>
              <p className="dk-specimen-ai">
                {zh ? activeEditor.aiGranularityZh : activeEditor.aiGranularityEn}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
