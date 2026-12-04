import type { ProjectContentPolicy } from "@3pace/shared";
import { BotAvatar, PersonAvatar, Switch, cn } from "@3pace/ui";
import { Check, ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { QuickCreateBotModal } from "../QuickCreateBotModal.tsx";
import type { CreateFormProps } from "./CreateBotForm.tsx";

const CRISP_INPUT_CLS =
  "w-full rounded-[10px] border border-[#E5E7EB] bg-white px-3 text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none transition-colors focus:border-[#111315] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-canvas)] [.dark_&]:focus:border-[var(--ink-primary)]";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

async function postProject(payload: {
  name: string;
  description: string;
  memberFriendIds: string[];
  memberBotIds: string[];
  botIds: string[];
  sharedMarkdown?: string;
  contentPolicy: Partial<ProjectContentPolicy>;
}): Promise<boolean> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function CreateProjectForm({ formId, onClose, onValidityChange, onSubmittingChange }: CreateFormProps) {
  const { snapshot, refreshSnapshot } = useAppState();

  const localBots = useMemo(
    () => snapshot.bots.filter((b) => !b.isRemoteFriendBot),
    [snapshot.bots],
  );

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberFriendIds, setMemberFriendIds] = useState<string[]>([]);
  const [memberBotIds, setMemberBotIds] = useState<string[]>(() => (localBots[0] ? [localBots[0].id] : []));
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [sharedMarkdown, setSharedMarkdown] = useState("");
  const [allowMemberDocEdit, setAllowMemberDocEdit] = useState(true);
  const [allowMemberSheetWrite, setAllowMemberSheetWrite] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [quickCreateBotOpen, setQuickCreateBotOpen] = useState(false);

  const canSubmit = name.trim().length > 0 && !submitting;

  useEffect(() => {
    onValidityChange(canSubmit);
  }, [canSubmit, onValidityChange]);

  useEffect(() => {
    onSubmittingChange(submitting);
  }, [submitting, onSubmittingChange]);

  const toggleFriend = (id: string) => {
    setMemberFriendIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleBot = (id: string) => {
    setMemberBotIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const ok = await postProject({
        name: name.trim(),
        description: description.trim(),
        memberFriendIds,
        memberBotIds,
        botIds: memberBotIds,
        ...(sharedMarkdown.trim() ? { sharedMarkdown: sharedMarkdown.trim() } : {}),
        contentPolicy: {
          allowMemberDocEdit,
          allowMemberSheetWrite,
        },
      });
      if (ok) {
        await refreshSnapshot();
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
          项目名称
        </label>
        <input
          type="text"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：3pace 桌面端、品牌官网重构"
          className={cn(CRISP_INPUT_CLS, "h-10 text-[13.5px]")}
        />
      </div>

      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
          项目简介
        </label>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="一句话说明目标与交付范围（选填）"
          className={cn(CRISP_INPUT_CLS, "h-10 text-[13.5px]")}
        />
      </div>

      {/* Section 1: 好友 (Humans ALWAYS First) */}
      <div className="flex flex-col gap-2 border-t border-[#EBECEF] pt-3.5 [.dark_&]:border-[var(--edge-hairline)]">
        <div className="flex items-center justify-between">
          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>好友</span>
          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>已选 {memberFriendIds.length}</span>
        </div>
        {snapshot.friends.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>暂无好友，可先创建项目后再添加</div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {snapshot.friends.map((f) => {
              const selected = memberFriendIds.includes(f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => toggleFriend(f.id)}
                  className={cn(
                    "tp-press inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1.5 text-[12.5px] transition-colors cursor-pointer",
                    selected
                      ? "border-[#111315] bg-[#111315] font-medium text-white [.dark_&]:border-[var(--accent)] [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                      : "border-[#E5E7EB] bg-white text-[var(--ink-primary)] hover:border-[#C5C8CE] hover:bg-[#FAFAFB] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-transparent [.dark_&]:hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={20} />
                  <span>{f.name}</span>
                  {selected ? <Check size={12} strokeWidth={2.4} /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 2: 机器人 (AI Bots SECOND) */}
      <div className="flex flex-col gap-2 border-t border-[#EBECEF] pt-3.5 [.dark_&]:border-[var(--edge-hairline)]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>机器人</span>
            <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>已选 {memberBotIds.length}</span>
          </div>
          <button
            type="button"
            onClick={() => setQuickCreateBotOpen(true)}
            className="tp-btn tp-btn-ghost tp-btn-xs"
            style={{ color: "var(--ink-primary)" }}
          >
            <Plus size={12} />
            <span>+ 快捷新建机器人</span>
          </button>
        </div>
        {localBots.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>暂无机器人</div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {localBots.map((b) => {
              const selected = memberBotIds.includes(b.id);
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => toggleBot(b.id)}
                  className={cn(
                    "tp-press inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1.5 text-[12.5px] transition-colors cursor-pointer",
                    selected
                      ? "border-[#111315] bg-[#111315] font-medium text-white [.dark_&]:border-[var(--accent)] [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                      : "border-[#E5E7EB] bg-white text-[var(--ink-primary)] hover:border-[#C5C8CE] hover:bg-[#FAFAFB] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-transparent [.dark_&]:hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <BotAvatar bot={b} size={20} staticOnly />
                  <span>{b.name}</span>
                  {selected ? <Check size={12} strokeWidth={2.4} /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Collapsible shared markdown & policy */}
      <div className="rounded-[12px] border border-[#EBECEF] bg-white p-3 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]">
        <button
          type="button"
          onClick={() => setRulesExpanded((v) => !v)}
          className="flex w-full items-center justify-between text-left"
          style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}
        >
          <span className="inline-flex items-center gap-1.5">
            {rulesExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            共享规范 (.md) 与权限
          </span>
          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>项目群自动继承</span>
        </button>

        {rulesExpanded ? (
          <div className="mt-3 flex flex-col gap-3 border-t border-[#EBECEF] pt-3 [.dark_&]:border-[var(--edge-hairline)]">
            <textarea
              rows={4}
              value={sharedMarkdown}
              onChange={(e) => setSharedMarkdown(e.target.value)}
              placeholder="# 项目共享规范&#10;- 约定术语、代码风格与交付标准"
              className={cn(CRISP_INPUT_CLS, "font-mono-code resize-y py-2.5 text-[12px] leading-[1.55]")}
            />
            <div className="flex flex-col gap-2 border-t border-[#EBECEF] pt-2.5 [.dark_&]:border-[var(--edge-hairline)]">
              <div className="flex items-center justify-between py-1">
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>允许成员编辑共享文档</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>关闭后仅项目拥有者可写入文档</div>
                </div>
                <Switch checked={allowMemberDocEdit} onChange={setAllowMemberDocEdit} />
              </div>
              <div className="flex items-center justify-between py-1">
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>允许成员写入共享表格</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>关闭后成员及其 Bot 写入表格将触发授权确认</div>
                </div>
                <Switch checked={allowMemberSheetWrite} onChange={setAllowMemberSheetWrite} />
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <QuickCreateBotModal
        open={quickCreateBotOpen}
        onClose={() => setQuickCreateBotOpen(false)}
        subtitle="创建完成后将自动勾选为本项目成员。"
        onCreated={(newBot) => {
          setMemberBotIds((prev) => (prev.includes(newBot.id) ? prev : [...prev, newBot.id]));
        }}
      />
    </form>
  );
}
