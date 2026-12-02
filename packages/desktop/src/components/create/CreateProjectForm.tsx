import type { ProjectContentPolicy } from "@3pace/shared";
import { BotAvatar, PersonAvatar, Switch } from "@3pace/ui";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import type { CreateFormProps } from "./CreateBotForm.tsx";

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

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberFriendIds, setMemberFriendIds] = useState<string[]>([]);
  const [memberBotIds, setMemberBotIds] = useState<string[]>(() => (snapshot.bots[0] ? [snapshot.bots[0].id] : []));
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [sharedMarkdown, setSharedMarkdown] = useState("");
  const [allowMemberDocEdit, setAllowMemberDocEdit] = useState(true);
  const [allowMemberSheetWrite, setAllowMemberSheetWrite] = useState(true);
  const [submitting, setSubmitting] = useState(false);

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
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>
          项目名称
        </label>
        <input
          type="text"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：3pace 桌面端、品牌官网重构"
          className="tp-input w-full"
        />
      </div>

      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>
          项目简介
        </label>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="一句话说明目标与交付范围（选填）"
          className="tp-input w-full"
        />
      </div>

      {/* Initial friends */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>初始成员（拉好友）</span>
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
                  className="tp-press inline-flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1.5 transition-colors"
                  style={{
                    background: selected ? "var(--accent)" : "var(--bg-canvas)",
                    color: selected ? "var(--accent-ink)" : "var(--ink-primary)",
                    border: selected ? "0.5px solid var(--accent)" : "0.5px solid var(--edge-strong)",
                    fontSize: 12.5,
                  }}
                >
                  <PersonAvatar name={f.name} size={20} />
                  <span>{f.name}</span>
                  {selected ? <Check size={12} strokeWidth={2.4} /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Project bots */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>项目机器人（拉 Bot）</span>
          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>已选 {memberBotIds.length}</span>
        </div>
        {snapshot.bots.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>暂无机器人</div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {snapshot.bots.map((b) => {
              const selected = memberBotIds.includes(b.id);
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => toggleBot(b.id)}
                  className="tp-press inline-flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1.5 transition-colors"
                  style={{
                    background: selected ? "var(--accent)" : "var(--bg-canvas)",
                    color: selected ? "var(--accent-ink)" : "var(--ink-primary)",
                    border: selected ? "0.5px solid var(--accent)" : "0.5px solid var(--edge-strong)",
                    fontSize: 12.5,
                  }}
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
      <div
        className="rounded-[14px] p-3"
        style={{ background: "var(--bg-canvas)", border: "0.5px solid var(--edge-hairline)" }}
      >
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
          <div className="mt-3 flex flex-col gap-3">
            <textarea
              rows={4}
              value={sharedMarkdown}
              onChange={(e) => setSharedMarkdown(e.target.value)}
              placeholder="# 项目共享规范&#10;- 约定术语、代码风格与交付标准"
              className="tp-textarea font-mono-code w-full"
              style={{ fontSize: 12, lineHeight: 1.55 }}
            />
            <div className="flex flex-col gap-2 pt-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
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
    </form>
  );
}
