import type { SkillItem } from "@3pace/shared";
import { Badge, Button, Switch } from "@3pace/ui";
import { Layers, Pencil, Plus, Puzzle, Search, Share2, Sparkles, X } from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

type SkillLibraryFilter = "all" | "categorized" | "manual" | "superpowers";

export interface SkillsLibraryPanelProps {
  onEditSkill: (skill: SkillItem) => void;
  onCreateSkill: () => void;
  onShareSkill: (skill: SkillItem) => void;
  canShare: boolean;
}

export function SkillsLibraryPanel({
  onEditSkill,
  onCreateSkill,
  onShareSkill,
  canShare,
}: SkillsLibraryPanelProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [filter, setFilter] = useState<SkillLibraryFilter>("all");
  const [query, setQuery] = useState("");

  const skills = snapshot.skills ?? [];

  const categorizedSkills = useMemo(
    () => skills.filter((s) => Boolean(s.category && s.category.trim())),
    [skills],
  );
  const uncategorizedSkills = useMemo(
    () => skills.filter((s) => !s.category || !s.category.trim()),
    [skills],
  );
  const superpowerSkills = useMemo(
    () => skills.filter((s) => Boolean(s.isSuperpowerPreset)),
    [skills],
  );

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      const hasCat = Boolean(s.category && s.category.trim());
      if (filter === "categorized" && !hasCat) return false;
      if (filter === "manual" && hasCat) return false;
      if (filter === "superpowers" && !s.isSuperpowerPreset) return false;

      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        (s.category ?? "").toLowerCase().includes(q) ||
        s.author.toLowerCase().includes(q)
      );
    });
  }, [skills, filter, query]);

  if (skills.length === 0) {
    return (
      <EmptyState
        icon={<Puzzle size={24} strokeWidth={1.6} />}
        title="还没有技能"
        body="技能是写给 Bot 的一份做事方法论。既可设为手动调用，也可归入「思考模块」按场景自动激活，并针对不同模型做差异化编译。"
        action={
          <Button variant="primary" onClick={onCreateSkill}>
            <Plus size={14} /> 新建第一个技能
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex w-full flex-col gap-5 pt-2">
      {/* Top Filter Pills + Search + Create Button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ["all", `全部 (${skills.length})`],
              ["categorized", `已入思考模块 (${categorizedSkills.length})`],
              ["manual", `纯手动调用 (${uncategorizedSkills.length})`],
              [
                "superpowers",
                superpowerSkills.length > 0
                  ? `Superpowers 预设 (${superpowerSkills.length})`
                  : "Superpowers 预设",
              ],
            ] as const
          ).map(([key, label]) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`tp-chip${active ? " tp-is-active" : ""}`}
                style={{ fontWeight: active ? 550 : 400 }}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="flex h-[32px] w-[256px] items-center gap-2 rounded-full px-3"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Search size={13} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索技能名称、分类、描述…"
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                className="flex items-center justify-center rounded-full p-0.5"
                style={{ color: "var(--ink-muted)", background: "transparent", border: 0, cursor: "pointer" }}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          <Button size="sm" variant="primary" onClick={onCreateSkill}>
            <Plus size={13.5} /> 新建技能
          </Button>
        </div>
      </div>

      {/* Full-Width 2-3 Column Card Grid */}
      {filteredSkills.length === 0 ? (
        <div
          className="flex w-full flex-col items-center justify-center gap-2 rounded-[14px] py-12"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-secondary)" }}>
            没有匹配的技能
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
            可切换筛选条件，或直接点击右上角「+ 新建技能」
          </div>
        </div>
      ) : (
        <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-2 xl:grid-cols-3">
          {filteredSkills.map((sk) => {
            const cat = (sk.category ?? "").trim();
            const ruleCount = sk.modelRules?.length ?? 0;

            return (
              <article
                key={sk.id}
                className="flex flex-col justify-between gap-3.5 rounded-[15px] p-4 transition-colors hover:border-[var(--edge-strong)]"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3
                          className="truncate"
                          style={{ fontSize: 14.5, fontWeight: 600, color: "var(--ink-primary)" }}
                        >
                          {sk.name}
                        </h3>
                        <span
                          className="font-mono-code shrink-0"
                          style={{ fontSize: 11, color: "var(--ink-muted)" }}
                        >
                          v{sk.version}
                        </span>
                      </div>
                      <div className="mt-0.5" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        作者 {sk.author || "本机"} · <span className="font-mono-code">{sk.slug}</span>
                      </div>
                    </div>

                    <Switch
                      checked={sk.installed}
                      label={`启用 ${sk.name}`}
                      onChange={async (next) => {
                        await desktopApi.toggleSkill(sk.id, next);
                        await refreshSnapshot();
                      }}
                    />
                  </div>

                  {/* Badges Row */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {cat ? (
                      <Badge tone="online">
                        <Layers size={11} /> 思考模块 · {cat}
                      </Badge>
                    ) : (
                      <Badge tone="neutral">手动调用</Badge>
                    )}

                    {ruleCount > 0 ? (
                      <Badge tone="neutral">
                        <Sparkles size={11} /> 适配 {ruleCount} 条模型规则
                      </Badge>
                    ) : null}

                    {sk.isSuperpowerPreset ? <Badge tone="neutral">Superpowers</Badge> : null}
                  </div>

                  <p
                    className="line-clamp-2"
                    title={sk.description}
                    style={{ fontSize: 13, lineHeight: 1.55, color: "var(--ink-secondary)", margin: 0 }}
                  >
                    {sk.description || "暂无技能说明"}
                  </p>
                </div>

                <div
                  className="flex items-center justify-between pt-2.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <span style={{ fontSize: 11.5, color: sk.installed ? "var(--ink-secondary)" : "var(--ink-muted)" }}>
                    {sk.installed ? "已安装就绪" : "已停用"}
                  </span>

                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canShare}
                      onClick={() => onShareSkill(sk)}
                    >
                      <Share2 size={12} /> 分享
                    </Button>
                    <Button size="xs" variant="secondary" onClick={() => onEditSkill(sk)}>
                      <Pencil size={12} /> 编辑
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
