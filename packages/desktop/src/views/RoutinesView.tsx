import { BotAvatar, Button, Modal, SelectMenu, Switch } from "@3pace/ui";
import { Clock, Play, Plus } from "lucide-react";
import { useState } from "react";
import { EmptyState, PageHeader } from "../components/Page.tsx";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";

const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const CHANNEL_LABEL = { in_app: "发到群里", telegram: "发到 Telegram", webhook: "由 Webhook 触发" } as const;
const STATUS = {
  ok: { label: "上次成功", color: "var(--status-online)" },
  blocked_auth: { label: "上次卡在授权", color: "var(--status-warning)" },
  failed: { label: "上次失败", color: "var(--status-danger)" },
} as const;

function timeAgo(ts?: number | null): string {
  if (!ts) return "";
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} 小时前` : `${Math.round(h / 24)} 天前`;
}

export function RoutinesView() {
  const { snapshot, updateRoutine, refreshSnapshot, setActiveSection } = useAppState();
  const [createOpen, setCreateOpen] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [botId, setBotId] = useState("");
  const [targetGroupId, setTargetGroupId] = useState("none");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [scheduleLabel, setScheduleLabel] = useState("工作日 09:00");
  const [channel, setChannel] = useState<"in_app" | "telegram" | "webhook">("in_app");
  const [prompt, setPrompt] = useState("");

  const hasBots = snapshot.bots.length > 0;
  const canSave = Boolean(name.trim() && prompt.trim());

  const handleRunNow = async (id: string) => {
    setRunningId(id);
    await desktopApi.runRoutine(id);
    await refreshSnapshot();
    setRunningId(null);
  };

  const handleCreate = async () => {
    if (!canSave) return;
    await desktopApi.createRoutine({
      name: name.trim(),
      botId: botId || snapshot.me.assistantBotId || snapshot.bots[0]!.id,
      targetGroupId: targetGroupId === "none" ? null : targetGroupId,
      scheduleLabel,
      cronExpr,
      timezone: LOCAL_TZ,
      channel,
      prompt: prompt.trim(),
      enabled: true,
    });
    setName("");
    setPrompt("");
    setCreateOpen(false);
    await refreshSnapshot();
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <PageHeader
        title="定时任务"
        subtitle="让 Bot 按点做事：日报、巡检、提醒。"
        actions={
          hasBots && snapshot.routines.length > 0 ? (
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus size={14} /> 新建
            </Button>
          ) : null
        }
      />

      <div className="flex-1 overflow-y-auto px-8 pb-10">
        {snapshot.routines.length === 0 ? (
          <EmptyState
            icon={<Clock size={24} strokeWidth={1.6} />}
            title="还没有定时任务"
            body={hasBots ? "比如每个工作日早上九点，让助理把昨天的消息整理成一份日报发给你。" : "定时任务要交给一个 Bot 去做。先去新建一个 Bot。"}
            action={
              hasBots ? (
                <Button variant="primary" onClick={() => setCreateOpen(true)}>
                  <Plus size={14} /> 新建定时任务
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => setActiveSection("messages")}>
                  回到消息
                </Button>
              )
            }
          />
        ) : (
          <div className="flex max-w-[860px] flex-col gap-2.5">
            {snapshot.routines.map((rt) => {
              const bot = snapshot.bots.find((b) => b.id === rt.botId);
              const group = snapshot.groups.find((g) => g.id === rt.targetGroupId);
              const status = rt.lastStatus ? STATUS[rt.lastStatus] : null;
              return (
                <article
                  key={rt.id}
                  className="tp-rise flex items-start gap-4 rounded-[20px] px-5 py-4 transition-opacity"
                  style={{ background: "var(--bg-card)", opacity: rt.enabled ? 1 : 0.62 }}
                >
                  <BotAvatar bot={bot ?? { id: rt.botId, name: "Bot" }} size={38} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <h2 style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}>{rt.name}</h2>
                      <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>{rt.scheduleLabel}</span>
                    </div>
                    <div className="mt-0.5" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                      {bot?.name ?? "Bot"} 来做 · {group ? `发到「${group.name}」` : CHANNEL_LABEL[rt.channel]}
                      <span className="font-mono-code ml-2" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        {rt.cronExpr}
                      </span>
                    </div>
                    <p className="mt-2.5 line-clamp-2" style={{ fontSize: 13.5, lineHeight: 1.6, color: "var(--ink-secondary)" }}>
                      {rt.prompt}
                    </p>
                    {status ? (
                      <div className="mt-2.5 flex items-center gap-2" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: status.color }} />
                        <span className="shrink-0">
                          {status.label}
                          {rt.lastRunAt ? ` · ${timeAgo(rt.lastRunAt)}` : ""}
                        </span>
                        {rt.lastSummary ? <span className="truncate">— {rt.lastSummary}</span> : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-3 pt-0.5">
                    <Button size="sm" variant="ghost" disabled={runningId === rt.id} onClick={() => void handleRunNow(rt.id)}>
                      <Play size={13} /> {runningId === rt.id ? "运行中" : "现在跑"}
                    </Button>
                    <Switch checked={rt.enabled} onChange={(next) => void updateRoutine(rt.id, { enabled: next })} />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建定时任务"
        subtitle={`按 ${LOCAL_TZ} 时间运行。`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button variant="primary" disabled={!canSave} onClick={() => void handleCreate()}>
              保存
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <label>
            <span className="tp-label">名字</span>
            <input className="tp-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="任务名称" />
          </label>
          <label>
            <span className="tp-label">让它做什么</span>
            <textarea className="tp-textarea" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="把昨天所有群里的进展整理成五条以内的要点，发给我。" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="tp-label">谁来做</span>
              <SelectMenu
                value={botId || snapshot.me.assistantBotId || snapshot.bots[0]?.id || ""}
                onChange={setBotId}
                options={snapshot.bots.map((b) => ({ value: b.id, label: b.name }))}
                className="w-full"
              />
            </div>
            <div>
              <span className="tp-label">结果发到</span>
              <SelectMenu
                value={targetGroupId}
                onChange={setTargetGroupId}
                options={[{ value: "none", label: "它和我的私聊" }, ...snapshot.groups.map((g) => ({ value: g.id, label: g.name }))]}
                className="w-full"
              />
            </div>
          </div>
          <div className="grid grid-cols-[1fr_1fr_1fr] gap-3">
            <label>
              <span className="tp-label">什么时候</span>
              <input className="tp-input" value={scheduleLabel} onChange={(e) => setScheduleLabel(e.target.value)} />
            </label>
            <label>
              <span className="tp-label">Cron</span>
              <input className="tp-input font-mono-code" value={cronExpr} onChange={(e) => setCronExpr(e.target.value)} />
            </label>
            <div>
              <span className="tp-label">方式</span>
              <SelectMenu
                value={channel}
                onChange={setChannel}
                options={[
                  { value: "in_app", label: "3pace 里" },
                  { value: "telegram", label: "Telegram" },
                  { value: "webhook", label: "Webhook" },
                ]}
                className="w-full"
              />
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
