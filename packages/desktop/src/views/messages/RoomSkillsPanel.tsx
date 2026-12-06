import type { Bot, SkillItem } from "@3pace/shared";
import { Switch, cn } from "@3pace/ui";
import { ArrowUpRight, Search, Sparkles, Terminal, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

export interface RoomSkillsPanelProps {
  threadId: string;
  memberBots: Bot[];
  onInsertText?: (text: string) => void;
}

const BUILTIN_SLASH_COMMANDS: ReadonlyArray<{
  slug: string;
  name: string;
  description: string;
}> = [
  { slug: "plan", name: "制定方案", description: "先只读拆解步骤与风险，确认后再执行" },
  { slug: "review", name: "代码审阅", description: "检查近期改动、潜在缺陷与边界条件" },
  { slug: "compact", name: "压缩上下文", description: "总结当前对话上下文，释放缓存空间" },
];

export function RoomSkillsPanel({
  threadId,
  memberBots,
  onInsertText,
}: RoomSkillsPanelProps) {
  const { snapshot, updateBot } = useAppState();
  const [query, setQuery] = useState("");
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [insertedSlug, setInsertedSlug] = useState<string | null>(null);

  void threadId;

  const editableBots = useMemo(
    () => memberBots.filter((b) => !b.isRemoteFriendBot),
    [memberBots],
  );
  const primaryBot = editableBots[0] ?? memberBots[0];

  const allSkills = useMemo<SkillItem[]>(() => {
    const list = snapshot.skills ?? [];
    return [...list].sort((a, b) => {
      if (a.installed !== b.installed) return a.installed ? -1 : 1;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
  }, [snapshot.skills]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredSkills = useMemo(() => {
    if (!normalizedQuery) return allSkills;
    return allSkills.filter(
      (s) =>
        s.name.toLowerCase().includes(normalizedQuery) ||
        s.slug.toLowerCase().includes(normalizedQuery) ||
        (s.description ?? "").toLowerCase().includes(normalizedQuery) ||
        (s.category ?? "").toLowerCase().includes(normalizedQuery),
    );
  }, [allSkills, normalizedQuery]);

  const roomBotCommands = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ slug: string; name: string; description: string; botName?: string }> = [];
    for (const bot of memberBots) {
      for (const cmd of bot.slashCommands ?? []) {
        const clean = cmd.command.trim().replace(/^\/+/, "");
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        list.push({
          slug: clean,
          name: bot.name,
          description: cmd.description || "",
          botName: bot.name,
        });
      }
    }
    for (const builtin of BUILTIN_SLASH_COMMANDS) {
      if (seen.has(builtin.slug)) continue;
      seen.add(builtin.slug);
      list.push(builtin);
    }
    return list;
  }, [memberBots]);

  const filteredCommands = useMemo(() => {
    if (!normalizedQuery) return roomBotCommands;
    return roomBotCommands.filter(
      (c) =>
        c.slug.toLowerCase().includes(normalizedQuery) ||
        c.name.toLowerCase().includes(normalizedQuery) ||
        c.description.toLowerCase().includes(normalizedQuery),
    );
  }, [roomBotCommands, normalizedQuery]);

  const isSkillEnabledForRoom = (skillId: string): boolean => {
    if (editableBots.length === 0) return false;
    return editableBots.some((b) => (b.skillIds ?? []).includes(skillId));
  };

  const handleToggleSkill = async (skill: SkillItem) => {
    if (editableBots.length === 0 || togglingId) return;
    setTogglingId(skill.id);
    const currentlyEnabled = isSkillEnabledForRoom(skill.id);
    try {
      await Promise.all(
        editableBots.map((bot) => {
          const prev = bot.skillIds ?? [];
          const next = currentlyEnabled
            ? prev.filter((id) => id !== skill.id)
            : prev.includes(skill.id)
              ? prev
              : [...prev, skill.id];
          return updateBot(bot.id, { skillIds: next });
        }),
      );
    } finally {
      setTogglingId(null);
    }
  };

  const handleInsertSlug = (slug: string) => {
    const clean = slug.trim().replace(/^\/+/, "");
    if (!clean || !onInsertText) return;
    onInsertText(`/${clean} `);
    setInsertedSlug(clean);
    window.setTimeout(() => {
      setInsertedSlug((prev) => (prev === clean ? null : prev));
    }, 1100);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Flat Hairline Search Header */}
      <div
        className="flex shrink-0 items-center gap-1.5 px-2.5 py-2"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <Search size={12.5} strokeWidth={1.8} className="shrink-0 text-[var(--ink-muted)]" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索技能或 /斜杠命令…"
          className="min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
        />
        {query ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => setQuery("")}
            className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X size={11} />
          </button>
        ) : null}
      </div>

      {/* Flat Scrollable List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {/* Section 1: Installed / Available Skills */}
        <div className="flex items-center justify-between pb-1.5">
          <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
            可用技能{primaryBot ? ` · ${editableBots.length > 1 ? `本群 ${editableBots.length} 位 Bot` : primaryBot.name}` : ""}
          </span>
          <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
            {filteredSkills.length}
          </span>
        </div>

        {filteredSkills.length === 0 ? (
          <div className="py-5 text-center text-[11.5px] text-[var(--ink-muted)]">
            {query ? "未找到匹配的技能" : "暂未安装技能，可在工坊添加"}
          </div>
        ) : (
          <div className="flex flex-col">
            {filteredSkills.map((skill, idx) => {
              const enabled = isSkillEnabledForRoom(skill.id);
              const isInserted = insertedSlug === skill.slug;
              return (
                <div
                  key={skill.id}
                  className="group flex items-center justify-between gap-2 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Sparkles
                        size={11.5}
                        strokeWidth={1.8}
                        className={cn(
                          "shrink-0",
                          enabled ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]",
                        )}
                      />
                      <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                        {skill.name}
                      </span>
                      <span className="font-mono-code shrink-0 text-[10px] text-[var(--ink-muted)]">
                        /{skill.slug}
                      </span>
                    </div>
                    {skill.description ? (
                      <span className="line-clamp-1 text-[11px] leading-[1.4] text-[var(--ink-tertiary)]">
                        {skill.description}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {onInsertText ? (
                      <button
                        type="button"
                        onClick={() => handleInsertSlug(skill.slug)}
                        title={`插入 /${skill.slug} 到输入框`}
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-0.5 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                      >
                        <span>{isInserted ? "已插入" : "插入对话"}</span>
                        {!isInserted ? <ArrowUpRight size={10} /> : null}
                      </button>
                    ) : null}
                    {editableBots.length > 0 ? (
                      <Switch
                        checked={enabled}
                        disabled={togglingId === skill.id}
                        onChange={() => void handleToggleSkill(skill)}
                        label={`启用或停用技能 ${skill.name}`}
                      />
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Section 2: Quick Slash Commands */}
        {filteredCommands.length > 0 ? (
          <div
            className="mt-2 pt-2.5"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex items-center justify-between pb-1.5">
              <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                常用斜杠指令
              </span>
            </div>
            <div className="flex flex-col">
              {filteredCommands.map((cmd, idx) => {
                const isInserted = insertedSlug === cmd.slug;
                return (
                  <div
                    key={cmd.slug}
                    className="flex items-center justify-between gap-2 py-1.5"
                    style={{
                      borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                    }}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex items-center gap-1.5">
                        <Terminal size={11} className="shrink-0 text-[var(--ink-muted)]" />
                        <span className="font-mono-code text-[11.5px] font-medium text-[var(--ink-primary)]">
                          /{cmd.slug}
                        </span>
                        <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                          {cmd.name}
                        </span>
                      </div>
                      <span className="line-clamp-1 text-[10.5px] text-[var(--ink-muted)]">
                        {cmd.description}
                      </span>
                    </div>
                    {onInsertText ? (
                      <button
                        type="button"
                        onClick={() => handleInsertSlug(cmd.slug)}
                        className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-0.5 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                      >
                        <span>{isInserted ? "已插入" : "插入对话"}</span>
                        {!isInserted ? <ArrowUpRight size={10} /> : null}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
