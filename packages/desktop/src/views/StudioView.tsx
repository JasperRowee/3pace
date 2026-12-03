import type { SkillItem } from "@3pace/shared";
import { Button, Modal } from "@3pace/ui";
import { ArrowUpRight, Check, Loader2, Search, Share2, User, Users, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ConnectAppsPanel } from "./studio/ConnectAppsPanel.tsx";
import { SelectiveExportPanel } from "./studio/SelectiveExportPanel.tsx";
import { SkillEditorModal } from "./studio/SkillEditorModal.tsx";
import { ThinkingModulesPanel } from "./studio/ThinkingModulesPanel.tsx";
import {
  deriveThinkingCategories,
  formatSkillDescription,
  formatSkillDisplayName,
  normalizeThinkingCategory,
} from "./studio/thinkingConstants.ts";

type StudioTab = "apps" | "thinking" | "export";

interface ShareConfirmationState {
  threadId: string;
  threadTitle: string;
  skillName: string;
}

export function StudioView() {
  const { snapshot, refreshSnapshot, openThread } = useAppState();
  const [tab, setTab] = useState<StudioTab>("apps");

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<SkillItem | null>(null);
  const [initialCategory, setInitialCategory] = useState<string | null>(null);

  const [shareSkill, setShareSkill] = useState<SkillItem | null>(null);
  const [shareThreadId, setShareThreadId] = useState<string>("");
  const [shareQuery, setShareQuery] = useState<string>("");
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareConfirmed, setShareConfirmed] = useState<ShareConfirmationState | null>(null);
  const [inlineNotice, setInlineNotice] = useState<ShareConfirmationState | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const existingCategories = useMemo(
    () =>
      deriveThinkingCategories(
        snapshot.skills ?? [],
        snapshot.thinkingPresets ?? [],
        snapshot.customThinkingCategories ?? [],
      ),
    [snapshot.skills, snapshot.thinkingPresets, snapshot.customThinkingCategories],
  );

  const shareTargets = useMemo(() => {
    return snapshot.threads
      .filter((t) => t.kind === "friend_dm" || t.kind === "group")
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
      });
  }, [snapshot.threads]);

  const filteredShareTargets = useMemo(() => {
    const q = shareQuery.trim().toLowerCase();
    if (!q) return shareTargets;
    return shareTargets.filter((t) => {
      const kindText = t.kind === "group" ? "群聊 group" : "好友 私聊 dm";
      return (
        t.title.toLowerCase().includes(q) ||
        (t.subtitle ?? "").toLowerCase().includes(q) ||
        (t.projectName ?? "").toLowerCase().includes(q) ||
        kindText.includes(q)
      );
    });
  }, [shareTargets, shareQuery]);

  const effectiveShareThreadId = useMemo(() => {
    if (shareThreadId && shareTargets.some((t) => t.id === shareThreadId)) {
      return shareThreadId;
    }
    return filteredShareTargets[0]?.id ?? shareTargets[0]?.id ?? "";
  }, [shareThreadId, shareTargets, filteredShareTargets]);

  const openShareModal = (skill: SkillItem) => {
    setShareSkill(skill);
    setShareQuery("");
    setShareError(null);
    setShareConfirmed(null);
    setShareThreadId(shareTargets[0]?.id ?? "");
  };

  const closeShareModal = () => {
    if (sharing) return;
    setShareSkill(null);
    setShareError(null);
    setShareConfirmed(null);
  };

  const handleConfirmShare = async () => {
    const tid = effectiveShareThreadId;
    if (!shareSkill || !tid || sharing) return;
    const targetThread = shareTargets.find((t) => t.id === tid);
    const targetTitle = targetThread?.title || "目标会话";
    const cleanSkillName = formatSkillDisplayName(shareSkill.name);

    setSharing(true);
    setShareError(null);
    try {
      const res = await desktopApi.shareSkillToThread(shareSkill.id, tid);
      if (!res.ok) {
        setShareError(res.error || "发送技能卡片失败，请稍后重试");
        return;
      }
      await refreshSnapshot();
      const confirmed: ShareConfirmationState = {
        threadId: tid,
        threadTitle: targetTitle,
        skillName: cleanSkillName,
      };
      setShareConfirmed(confirmed);
      setInlineNotice(confirmed);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      noticeTimerRef.current = window.setTimeout(() => {
        setInlineNotice(null);
      }, 6500);
    } finally {
      setSharing(false);
    }
  };

  const handleOpenCreateSkill = (category: string | null = null) => {
    setEditingSkill(null);
    setInitialCategory(category ? normalizeThinkingCategory(category) || null : null);
    setEditorOpen(true);
  };

  const handleOpenEditSkill = (skill: SkillItem) => {
    setEditingSkill({
      ...skill,
      name: formatSkillDisplayName(skill.name),
      description: formatSkillDescription(skill.description),
      category: normalizeThinkingCategory(skill.category) || null,
    });
    setInitialCategory(null);
    setEditorOpen(true);
  };

  const shareSkillDisplayName = shareSkill ? formatSkillDisplayName(shareSkill.name) : "";
  const shareSkillDisplayDesc = shareSkill ? formatSkillDescription(shareSkill.description) : "";
  const shareSkillCategory = shareSkill ? normalizeThinkingCategory(shareSkill.category) : "";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <header className="app-drag-region shrink-0 px-8 pt-7 pb-3">
        <div className="mx-auto flex w-full max-w-[880px] flex-col">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="tp-title" style={{ fontSize: 22, fontWeight: 500, lineHeight: 1.2 }}>
                连接应用与技能
              </h1>
              <p className="mt-1.5" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                连接常用外部应用与本地服务，一页配置思考模块方案与自适应技能。
              </p>
            </div>

            {inlineNotice ? (
              <div
                className="app-no-drag inline-flex items-center gap-2 rounded-full px-3 py-1.5"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  fontWeight: 400,
                  color: "var(--ink-primary)",
                }}
              >
                <Check size={13} style={{ color: "var(--status-online)" }} className="shrink-0" />
                <span>已发送到 {inlineNotice.threadTitle}，好友可直接一键安装</span>
                <button
                  type="button"
                  onClick={() => {
                    const targetId = inlineNotice.threadId;
                    setInlineNotice(null);
                    openThread(targetId);
                  }}
                  className="tp-press inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span>查看会话</span>
                  <ArrowUpRight size={11} />
                </button>
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={() => setInlineNotice(null)}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-muted)" }}
                >
                  <X size={11} />
                </button>
              </div>
            ) : null}
          </div>

          <div
            className="app-no-drag mt-5 flex items-center gap-6"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["apps", "连接应用"],
                ["thinking", `思考与技能 (${snapshot.skills.length})`],
                ["export", "导出配置"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setTab(val)}
                className={`tp-tab${tab === val ? " tp-is-active" : ""}`}
                style={{ fontWeight: tab === val ? 500 : 400 }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="w-full flex-1 overflow-y-auto px-8 pb-12">
        <div className="mx-auto w-full max-w-[880px]">
          {tab === "apps" ? <ConnectAppsPanel /> : null}

          {tab === "thinking" ? (
            <ThinkingModulesPanel
              onEditSkill={handleOpenEditSkill}
              onOpenAdvancedCreate={(category) => handleOpenCreateSkill(category ?? null)}
              canShare
              onShareSkill={openShareModal}
            />
          ) : null}

          {tab === "export" ? <SelectiveExportPanel /> : null}
        </div>
      </div>

      <SkillEditorModal
        open={editorOpen}
        skill={editingSkill}
        initialCategory={initialCategory}
        existingCategories={existingCategories}
        onClose={() => setEditorOpen(false)}
        onSaved={refreshSnapshot}
      />

      <Modal
        open={Boolean(shareSkill)}
        onClose={closeShareModal}
        title={`分享技能「${shareSkillDisplayName}」`}
        subtitle="发送到好友私聊或群聊，对方点卡片即可一键安装。"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            {shareConfirmed ? (
              <Button
                variant="ghost"
                onClick={() => {
                  const tid = shareConfirmed.threadId;
                  setShareSkill(null);
                  setShareConfirmed(null);
                  openThread(tid);
                }}
              >
                <span>前往会话</span>
                <ArrowUpRight size={13} />
              </Button>
            ) : (
              <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                共 {shareTargets.length} 个好友与群聊会话
              </span>
            )}

            <div className="flex items-center gap-2">
              <Button variant="ghost" disabled={sharing} onClick={closeShareModal}>
                {shareConfirmed ? "完成" : "取消"}
              </Button>
              <Button
                variant="primary"
                disabled={sharing || !effectiveShareThreadId}
                onClick={() => void handleConfirmShare()}
              >
                {sharing ? <Loader2 size={13} className="animate-spin" /> : <Share2 size={13} />}
                <span>{sharing ? "发送中…" : "发送技能卡片"}</span>
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-3.5">
          {/* Compact Skill Preview Card */}
          {shareSkill ? (
            <div
              className="flex flex-col gap-1 rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                  {shareSkillDisplayName}
                </span>
                <span
                  className="font-mono-code rounded-full px-1.5 py-0.5"
                  style={{
                    fontSize: 10,
                    fontWeight: 400,
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-muted)",
                  }}
                >
                  v{shareSkill.version || "1.0.0"}
                </span>
                {shareSkillCategory ? (
                  <span
                    className="rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 400,
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {shareSkillCategory}
                  </span>
                ) : null}
              </div>
              {shareSkillDisplayDesc ? (
                <p
                  className="m-0 line-clamp-2"
                  style={{ fontSize: 12, fontWeight: 400, lineHeight: 1.45, color: "var(--ink-tertiary)" }}
                >
                  {shareSkillDisplayDesc}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Search Input */}
          <div className="relative flex items-center">
            <Search
              size={13}
              className="pointer-events-none absolute left-3"
              style={{ color: "var(--ink-muted)" }}
            />
            <input
              type="text"
              autoFocus
              value={shareQuery}
              onChange={(e) => setShareQuery(e.target.value)}
              placeholder="搜索好友或群聊…"
              className="tp-input w-full"
              style={{ height: 32, paddingLeft: 30, paddingRight: shareQuery ? 28 : 10, fontSize: 12.5 }}
            />
            {shareQuery ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setShareQuery("")}
                className="absolute right-2.5 inline-flex h-4 w-4 items-center justify-center rounded-full"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          {/* DM Friends & Groups Thread Picker */}
          <div
            className="flex max-h-[248px] flex-col divide-y overflow-y-auto rounded-[12px]"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {filteredShareTargets.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-1 py-8 text-center"
                style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
              >
                <span>
                  {shareTargets.length === 0
                    ? "暂无可分享的好友私聊或群聊，可先添加好友或创建群聊"
                    : "没有匹配的好友或群聊"}
                </span>
              </div>
            ) : (
              filteredShareTargets.map((thread) => {
                const selected = effectiveShareThreadId === thread.id;
                const isGroup = thread.kind === "group";
                return (
                  <button
                    key={thread.id}
                    type="button"
                    onClick={() => {
                      setShareThreadId(thread.id);
                      setShareError(null);
                    }}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: selected ? "var(--bg-subtle)" : "transparent",
                      borderColor: "var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                        style={{
                          background: selected ? "var(--ink-primary)" : "var(--bg-elevated)",
                          color: selected ? "var(--bg-canvas)" : "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {isGroup ? <Users size={13.5} /> : <User size={13.5} />}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {thread.title}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10,
                              fontWeight: 400,
                              lineHeight: 1.1,
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            {isGroup ? "群聊" : "好友"}
                          </span>
                        </div>
                        {thread.projectName || thread.subtitle ? (
                          <div
                            className="mt-0.5 truncate"
                            style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                          >
                            {[thread.projectName, thread.subtitle].filter(Boolean).join(" · ")}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <span
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                      style={{
                        background: selected ? "var(--ink-primary)" : "transparent",
                        color: selected ? "var(--bg-canvas)" : "transparent",
                        border: selected
                          ? "0.5px solid var(--ink-primary)"
                          : "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Check size={11} strokeWidth={2.4} />
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Inline Error */}
          {shareError ? (
            <div
              className="rounded-[10px] px-3 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--status-danger)",
              }}
            >
              {shareError}
            </div>
          ) : null}

          {/* Inline Confirmation */}
          {shareConfirmed ? (
            <div
              className="flex items-center gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-online) 30%, transparent)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--ink-primary)",
              }}
            >
              <Check size={13} style={{ color: "var(--status-online)" }} className="shrink-0" />
              <span>已发送到 {shareConfirmed.threadTitle}，好友可直接一键安装</span>
            </div>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
