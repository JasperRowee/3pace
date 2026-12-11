import { useState } from "react";
import { ArrowRight, Check, RotateCcw, ShieldCheck, X } from "lucide-react";
import { LIVING_CAST, RealBotAvatar } from "../components/RealAvatars.tsx";
import { EDITOR_SPECS } from "../config/editors.ts";
import type { Lang } from "../i18n/useLang.ts";

interface MobileWorkspaceProps {
  lang: Lang;
}

type WorkbenchTab = "vault" | "edit" | "diff" | "guard";

interface VaultDoc {
  id: string;
  name: string;
  hash: string;
  size: string;
  aclZh: string;
  aclEn: string;
  initialZh: string;
  initialEn: string;
}

const VAULT_DOCS: readonly VaultDoc[] = [
  {
    id: "plan",
    name: "v0.5-release-plan.md",
    hash: "sha256:9f4a…c21e",
    size: "14.2 KB",
    aclZh: "团队可写 · 3 位成员",
    aclEn: "Team write · 3 peers",
    initialZh:
      "Nova Launch 发布边界：所有文档与附件统一落盘 ~/.3pace/objects，Iroh P2P 按块同步，0B 经第三方云端。",
    initialEn:
      "Nova Launch boundary: all docs and assets live in ~/.3pace/objects, synced by chunk over Iroh P2P with 0B cloud transit.",
  },
  {
    id: "sync",
    name: "token-refresh.ts",
    hash: "sha256:3b1d…77a0",
    size: "6.8 KB",
    aclZh: "Worktree #4 · 42/42 绿",
    aclEn: "Worktree #4 · 42/42 green",
    initialZh:
      "export async function refreshPeerLease(peerId: string) { return atomicLeaseSwap(peerId, { ttlMs: 30_000 }); }",
    initialEn:
      "export async function refreshPeerLease(peerId: string) { return atomicLeaseSwap(peerId, { ttlMs: 30_000 }); }",
  },
  {
    id: "budget",
    name: "q4-launch-budget.sheet",
    hash: "sha256:6e8c…11b4",
    size: "22.5 KB",
    aclZh: "18 条跨表公式 · 只读审核",
    aclEn: "18 formulas · review mode",
    initialZh:
      "Sheet1!D12 = SUMIFS(B4:C11, Status, \"Approved\") · 本季算力预算节省 61%（静态 KV 前缀复用）。",
    initialEn:
      "Sheet1!D12 = SUMIFS(B4:C11, Status, \"Approved\") · 61% token spend saved via static KV prefix reuse.",
  },
];

export function MobileWorkspace({ lang }: MobileWorkspaceProps) {
  const zh = lang === "zh";
  const [tab, setTab] = useState<WorkbenchTab>("diff");
  const [selectedDocId, setSelectedDocId] = useState<string>("plan");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [hunkState, setHunkState] = useState<Record<string, "pending" | "accepted" | "rejected">>({
    h1: "pending",
    h2: "pending",
  });
  const [manualSaved, setManualSaved] = useState(false);
  const [guardCleared, setGuardCleared] = useState(false);
  const [sentinelPoke, setSentinelPoke] = useState(0);

  const selectedDoc = VAULT_DOCS.find((d) => d.id === selectedDocId) ?? VAULT_DOCS[0]!;
  const currentDraft =
    drafts[selectedDoc.id] ?? (zh ? selectedDoc.initialZh : selectedDoc.initialEn);

  const acceptedCount = Object.values(hunkState).filter((v) => v === "accepted").length;
  const isV13 = acceptedCount > 0 || manualSaved;

  const tabs: readonly { id: WorkbenchTab; zh: string; en: string }[] = [
    { id: "vault", zh: "文件仓", en: "Vault" },
    { id: "edit", zh: "亲手改", en: "Edit" },
    { id: "diff", zh: "原位 Diff", en: "Diff" },
    { id: "guard", zh: "护栏", en: "Guard" },
  ];

  const handleRollback = () => {
    setHunkState({ h1: "pending", h2: "pending" });
    setManualSaved(false);
  };

  return (
    <section id="workspace" className="mb-section">
      <div className="mb-act-head">
        <div className="mb-act-meta">
          <span className="mb-act-dot" aria-hidden="true" />
          <span>02 · {zh ? "原生多模态工作台" : "INTEGRATED WORKSPACE"}</span>
        </div>
        <h2 className="mb-act-title">
          {zh ? "你亲手改，" : "Edit by hand."}
          <span className="mb-act-title-dim">
            {zh ? "AI 原位交 Diff。" : " AI proposes inline."}
          </span>
        </h2>
        <p className="mb-act-lead">
          {zh
            ? "文件始终落在你的硬盘。四步单手体验本地托管、直接编辑、逐块 Diff 与写前护栏。"
            : "Every file stays on your disk. Try local vault, direct editing, hunk diffs, and guardrails with one thumb."}
        </p>
      </div>

      <div className="mb-pad">
        {/* 4-Slot Rounded Thumb Segmented Bar (>= 44px height) */}
        <div className="mb-seg-bar" role="tablist" aria-label={zh ? "工作台四步体验" : "Workbench modes"}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`mb-seg-btn mb-tap ${tab === t.id ? "is-active" : ""}`}
            >
              {zh ? t.zh : t.en}
            </button>
          ))}
        </div>

        {/* Single-Focus Interactive Stage */}
        <div className="mb-wb-stage" role="tabpanel">
          <div className="mb-wb-bar">
            <span className="mb-wb-file">{selectedDoc.name}</span>
            <span className={`mb-wb-snap mb-tabular ${isV13 ? "is-fresh" : ""}`}>
              {isV13 ? "v12 → v13" : "Snapshot v12"}
            </span>
          </div>

          {tab === "vault" && (
            <div>
              <div className="mb-vault-list">
                {VAULT_DOCS.map((doc) => {
                  const selected = doc.id === selectedDoc.id;
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => {
                        setSelectedDocId(doc.id);
                      }}
                      aria-pressed={selected}
                      className={`mb-vault-item mb-tap ${selected ? "is-selected" : ""}`}
                    >
                      <div>
                        <div className="mb-vault-name">{doc.name}</div>
                        <div className="mb-vault-meta mb-tabular">
                          {doc.hash} · {doc.size} · {zh ? doc.aclZh : doc.aclEn}
                        </div>
                      </div>
                      <span className="mb-mono" style={{ fontSize: 12, opacity: 0.78 }}>
                        {selected ? (zh ? "已选中" : "Active") : "→"}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="mb-vault-foot">
                <span
                  className="mb-mono"
                  style={{
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  ~/.3pace/objects/&lt;sha256&gt;
                </span>
                <button
                  type="button"
                  onClick={() => setTab("edit")}
                  className="mb-mini-btn is-solid mb-tap"
                  style={{ minHeight: 44, flexShrink: 0 }}
                >
                  {zh ? "去亲手改 →" : "Edit file →"}
                </button>
              </div>
            </div>
          )}

          {tab === "edit" && (
            <div>
              <textarea
                value={currentDraft}
                onChange={(e) => {
                  setDrafts((prev) => ({ ...prev, [selectedDoc.id]: e.target.value }));
                  setManualSaved(false);
                }}
                aria-label={zh ? "直接编辑本地文档" : "Edit local document"}
                className="mb-editor-area"
              />
              <div className="mb-editor-foot">
                <span style={{ fontSize: 13, color: "#6b7180" }} className="mb-tabular">
                  {currentDraft.length} {zh ? "字符 · 实时本地落盘" : "chars · local disk"}
                </span>
                <button
                  type="button"
                  onClick={() => setManualSaved(true)}
                  className={`mb-mini-btn mb-tap ${manualSaved ? "is-green" : "is-solid"}`}
                >
                  <Check size={15} />
                  <span>{manualSaved ? (zh ? "已存快照 v13" : "Saved v13") : zh ? "拍下快照" : "Snapshot"}</span>
                </button>
              </div>
            </div>
          )}

          {tab === "diff" && (
            <div>
              {/* Hunk 1 by Architect */}
              <div className="mb-hunk">
                <div className="mb-hunk-head">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <RealBotAvatar
                      bot={LIVING_CAST.architect}
                      size={24}
                      playing={false}
                      followPointer={false}
                      interactive={false}
                    />
                    <span>Architect · Hunk 1/2</span>
                  </span>
                  <span style={{ color: hunkState.h1 === "accepted" ? "#15803d" : "#7c828f" }}>
                    {hunkState.h1 === "accepted"
                      ? zh
                        ? "已合入 v13"
                        : "Merged v13"
                      : hunkState.h1 === "rejected"
                        ? zh
                          ? "已跳过"
                          : "Skipped"
                        : zh
                          ? "待确认"
                          : "Pending"}
                  </span>
                </div>

                {hunkState.h1 !== "accepted" && (
                  <div className="mb-hunk-del">
                    {zh
                      ? "− 全量打包项目 JSON 并广播到云端中继。"
                      : "− Bundle full project JSON and push via cloud relay."}
                  </div>
                )}
                {hunkState.h1 !== "rejected" && (
                  <div className="mb-hunk-add">
                    {zh
                      ? "+ 内容寻址落盘 ~/.3pace/objects，Iroh P2P 按块增量同步。"
                      : "+ Content-addressed in ~/.3pace/objects; chunk deltas via Iroh P2P."}
                  </div>
                )}

                <div className="mb-hunk-actions">
                  <button
                    type="button"
                    onClick={() => setHunkState((p) => ({ ...p, h1: "accepted" }))}
                    className={`mb-mini-btn mb-tap ${hunkState.h1 === "accepted" ? "is-green" : "is-solid"}`}
                  >
                    <Check size={15} />
                    <span>{zh ? "接受" : "Accept"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setHunkState((p) => ({ ...p, h1: "rejected" }))}
                    className="mb-mini-btn mb-tap"
                  >
                    <X size={15} />
                    <span>{zh ? "拒绝" : "Reject"}</span>
                  </button>
                </div>
              </div>

              {/* Hunk 2 by Reviewer */}
              <div className="mb-hunk">
                <div className="mb-hunk-head">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <RealBotAvatar
                      bot={LIVING_CAST.reviewer}
                      size={24}
                      playing={false}
                      followPointer={false}
                      interactive={false}
                    />
                    <span>Reviewer · Hunk 2/2</span>
                  </span>
                  <span style={{ color: hunkState.h2 === "accepted" ? "#15803d" : "#7c828f" }}>
                    {hunkState.h2 === "accepted"
                      ? zh
                        ? "已合入 v13"
                        : "Merged v13"
                      : hunkState.h2 === "rejected"
                        ? zh
                          ? "已跳过"
                          : "Skipped"
                        : zh
                          ? "待确认"
                          : "Pending"}
                  </span>
                </div>

                {hunkState.h2 !== "accepted" && (
                  <div className="mb-hunk-del">
                    {zh
                      ? "− AI 改写直接覆盖原文件，无历史版本留痕。"
                      : "− Overwrite local file in place without version trail."}
                  </div>
                )}
                {hunkState.h2 !== "rejected" && (
                  <div className="mb-hunk-add">
                    {zh
                      ? "+ 每次写前自动生成不可变快照，随时一键回滚至 v12。"
                      : "+ Auto-capture immutable pre-write snapshot; rollback to v12 anytime."}
                  </div>
                )}

                <div className="mb-hunk-actions">
                  <button
                    type="button"
                    onClick={() => setHunkState((p) => ({ ...p, h2: "accepted" }))}
                    className={`mb-mini-btn mb-tap ${hunkState.h2 === "accepted" ? "is-green" : "is-solid"}`}
                  >
                    <Check size={15} />
                    <span>{zh ? "接受" : "Accept"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setHunkState((p) => ({ ...p, h2: "rejected" }))}
                    className="mb-mini-btn mb-tap"
                  >
                    <X size={15} />
                    <span>{zh ? "拒绝" : "Reject"}</span>
                  </button>
                </div>
              </div>

              {isV13 && (
                <div style={{ marginTop: 10, display: "flex", justifyContent: "flex-end" }}>
                  <button type="button" onClick={handleRollback} className="mb-mini-btn mb-tap">
                    <RotateCcw size={14} />
                    <span>{zh ? "一键回滚 v12" : "Rollback to v12"}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === "guard" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <RealBotAvatar
                  bot={LIVING_CAST.sentinel}
                  size={48}
                  state={guardCleared ? "celebrate" : "approval"}
                  playing={tab === "guard"}
                  pokeKey={sentinelPoke}
                  pokeKind="bounce"
                  followPointer={false}
                  interactive={false}
                />
                <div>
                  <div style={{ fontSize: 15.5, fontWeight: 700, color: "#0B0C0F" }}>
                    {guardCleared
                      ? zh
                        ? "Sentinel · 已完成单次写前放行"
                        : "Sentinel · Single Write Cleared"
                      : zh
                        ? "Sentinel · 拦截共享项目写入"
                        : "Sentinel · Shared Write Paused"}
                  </div>
                  <div style={{ fontSize: 13.5, color: "#5b6170", marginTop: 2 }}>
                    {zh
                      ? `目标：${selectedDoc.name} · 仅同步 3 位队友 · 0B 经云端`
                      : `Target: ${selectedDoc.name} · 3 peers only · 0B cloud`}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setGuardCleared((v) => !v);
                  setSentinelPoke((n) => n + 1);
                }}
                className={`mb-mini-btn mb-tap ${guardCleared ? "is-green" : "is-solid"}`}
                style={{ width: "100%", minHeight: 48 }}
              >
                <ShieldCheck size={16} />
                <span>
                  {guardCleared
                    ? zh
                      ? "已放行本次落盘（点此恢复拦截）"
                      : "Write authorized (tap to reset)"
                    : zh
                      ? "单次放行写入并留快照"
                      : "Authorize single write + snapshot"}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Full-Bleed 9-Editor Horizontal Swipe Gallery */}
      <div className="mb-ed-gallery-head">
        <h3 className="mb-ed-gallery-title">
          {zh ? "内置 9 大原生编辑器" : "9 Native Editors Built-In"}
        </h3>
        <span className="mb-ed-gallery-hint mb-tabular">
          {zh ? "横滑浏览 01–09 →" : "Swipe 01–09 →"}
        </span>
      </div>

      <div className="mb-deck" aria-label={zh ? "9 大编辑器画廊" : "9 editors gallery"}>
        {EDITOR_SPECS.map((ed) => {
          const cast = LIVING_CAST[ed.castKey];
          const previewLines = ed.slicePreview.lines.slice(0, 2);

          return (
            <article key={ed.id} className="mb-ed-card">
              <div>
                <div className="mb-ed-top">
                  <span className="mb-ed-num">
                    {ed.num} · {ed.kindTag.toUpperCase()}
                  </span>
                  <RealBotAvatar
                    bot={cast}
                    size={36}
                    playing={false}
                    followPointer={false}
                    interactive={false}
                  />
                </div>

                <h4 className="mb-ed-name">{zh ? ed.titleZh : ed.titleEn}</h4>
                <div className="mb-ed-kernel">{ed.kernel}</div>
              </div>

              <div className="mb-ed-slice">
                <div className="mb-ed-slice-file">{ed.slicePreview.fileName}</div>
                {previewLines.map((line, i) => (
                  <div
                    key={i}
                    className={`mb-ed-slice-line ${
                      line.tone === "del"
                        ? "is-del"
                        : line.tone === "add"
                          ? "is-add"
                          : line.tone === "accent"
                            ? "is-accent"
                            : ""
                    }`}
                  >
                    <span className="mb-ed-slice-lbl">{line.label}</span>
                    <span>{zh ? line.textZh : line.textEn}</span>
                  </div>
                ))}
              </div>
            </article>
          );
        })}
      </div>

      <div className="mb-pad">
        <a href="./editors.html" className="mb-ed-all-link mb-tap">
          <span>
            {zh ? "查看全部 9 大编辑器深度技术架构" : "Explore all 9 native editors in depth"}
          </span>
          <ArrowRight size={17} />
        </a>
      </div>
    </section>
  );
}
