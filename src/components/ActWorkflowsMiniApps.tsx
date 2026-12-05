import { useEffect, useState } from "react";
import {
  AppWindow,
  BellRing,
  CalendarClock,
  Check,
  Clock,
  GitBranch,
  Play,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";

/**
 * Act 4 — Custom Workflows × MiniApps & Automation × Plans & Reminders.
 * Swiss clockwork pipeline where a luminous pulse steps through 4 stages,
 * dynamically refreshing a live generated MiniApp widget and scheduled routines.
 */
export function ActWorkflowsMiniApps({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal();
  const [activeNode, setActiveNode] = useState(0);
  const [routines, setRoutines] = useState([true, true, true]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setActiveNode((n) => (n + 1) % 4);
    }, 1850);
    return () => window.clearInterval(id);
  }, []);

  const pipelineNodes = [
    {
      step: "01",
      title: zh ? "定时触发" : "Cron Trigger",
      sub: zh ? "工作日 09:00 自动唤醒" : "Weekdays 09:00 AM",
      model: zh ? "计划引擎" : "Scheduler",
      icon: Clock,
      bot: null,
      brand: null,
    },
    {
      step: "02",
      title: zh ? "拉取与调研" : "Gather & Digest",
      sub: zh ? "汇总 PR、Issue 与变更日志" : "Collect PRs, issues & diffs",
      model: "Gemini 2.5 Pro",
      icon: null,
      bot: DEMO_BOTS.researcher,
      brand: "gemini" as const,
    },
    {
      step: "03",
      title: zh ? "交叉评审" : "Cross-Review",
      sub: zh ? "双模型并行核查风险项" : "Dual-model risk verification",
      model: "Claude + o3",
      icon: null,
      bot: DEMO_BOTS.architect,
      brand: "claude" as const,
    },
    {
      step: "04",
      title: zh ? "输出小程序" : "Emit MiniApp",
      sub: zh ? "生成交互看板并推送提醒" : "Publish live widget & notify",
      model: "MiniApp SDK",
      icon: AppWindow,
      bot: DEMO_BOTS.planner,
      brand: "chatgpt" as const,
    },
  ];

  const scheduleRows = [
    {
      title: zh ? "每日 PR 与构建健康巡检" : "Daily PR & Build Health Check",
      cron: zh ? "每天 09:00" : "Daily 09:00",
      badge: zh ? "已运行 24 次" : "24 runs",
    },
    {
      title: zh ? "依赖漏洞与许可证审计" : "Dependency & License Audit",
      cron: zh ? "每周一 10:30" : "Mon 10:30",
      badge: zh ? "下次：明天" : "Next: Tue",
    },
    {
      title: zh ? "周五研发周报自动生成" : "Weekly Engineering Digest",
      cron: zh ? "每周五 18:00" : "Fri 18:00",
      badge: zh ? "同步至群聊" : "Posts to Room",
    },
  ];

  const sparkBars =
    activeNode === 3
      ? [44, 62, 56, 78, 74, 92, 96]
      : activeNode === 2
        ? [38, 52, 60, 68, 72, 82, 85]
        : [34, 48, 54, 62, 66, 74, 79];

  return (
    <section id="workflows" className="chapter">
      <div ref={reveal.ref} className={`container reveal-block ${reveal.visible ? "is-visible" : ""}`}>
        <div className="chapter-head-split">
          <div>
            <div className="chapter-tag">
              <GitBranch size={13} />
              <span>{zh ? "03 · 自定义工作流 × 小程序 × 计划与提醒" : "03 · WORKFLOWS × MINIAPPS × ROUTINES"}</span>
            </div>
            <h2 className="chapter-title">
              {zh ? (
                <>
                  不止于一问一答，
                  <br />
                  把协作沉淀为自动生产线。
                </>
              ) : (
                <>
                  Beyond chat prompts.
                  <br />
                  Turn teamwork into living pipelines & MiniApps.
                </>
              )}
            </h2>
          </div>

          <p className="chapter-lead">
            {zh
              ? "把高频的多模型协作编排成自定义工作流，绑定定时计划与提醒；Agent 还能在对话里直接生成可交互的小程序看板，让你打开工作台就能点着用。"
              : "Compose repeatable multi-model workflows, attach recurring plans and reminders, and let agents generate interactive MiniApps right inside your workspace."}
          </p>
        </div>

        <div className="theater-frame" style={{ marginTop: 36 }}>
          {/* Top: Clockwork Horizontal Pipeline */}
          <div className="wf-pipeline-wrap">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18, flexWrap: "wrap", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="live-dot-sm" />
                <span style={{ fontSize: 13.5, fontWeight: 720 }}>
                  {zh ? "工作流：每日发版就绪巡检" : "Workflow: Daily Release Readiness"}
                </span>
              </div>
              <span className="tabular" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                {zh ? `当前执行节点 ${activeNode + 1} / 4` : `Executing Node ${activeNode + 1} / 4`}
              </span>
            </div>

            <div className="wf-nodes-row">
              {pipelineNodes.map((node, idx) => {
                const isRunning = idx === activeNode;
                const isDone = idx < activeNode;
                const IconComp = node.icon;
                return (
                  <div key={node.step} className="wf-node-col">
                    {idx > 0 && (
                      <div className={`wf-connector ${isDone || isRunning ? "is-lit" : ""}`} aria-hidden="true">
                        <span className="wf-connector-pulse" />
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveNode(idx)}
                      className={`wf-node-card ${isRunning ? "is-running" : isDone ? "is-done" : ""}`}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                        <span className="tabular" style={{ fontSize: 10.5, fontWeight: 720, color: "var(--ink-3)" }}>
                          STEP {node.step}
                        </span>
                        <span
                          className={`wf-status-pill ${isRunning ? "is-running" : isDone ? "is-done" : ""}`}
                        >
                          {isRunning ? (
                            <>
                              <Play size={9} fill="currentColor" />
                              <span>{zh ? "运行中" : "Live"}</span>
                            </>
                          ) : isDone ? (
                            <>
                              <Check size={10} />
                              <span>{zh ? "完成" : "Done"}</span>
                            </>
                          ) : (
                            <span>{zh ? "就绪" : "Queued"}</span>
                          )}
                        </span>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12 }}>
                        {node.bot ? (
                          <RealBotAvatar
                            bot={node.bot}
                            size={32}
                            state={isRunning ? "working" : isDone ? "happy" : "idle"}
                            busy={isRunning}
                          />
                        ) : (
                          IconComp && (
                            <span className="wf-icon-box">
                              <IconComp size={16} />
                            </span>
                          )
                        )}
                        <div style={{ textAlign: "left", minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 720, color: "var(--ink)" }}>{node.title}</div>
                          <div style={{ fontSize: 11.5, color: "var(--ink-3)", marginTop: 2 }}>{node.sub}</div>
                        </div>
                      </div>

                      <div className="wf-node-foot">
                        {node.brand === "gemini" && <GeminiLogo size={11} />}
                        {node.brand === "claude" && <ClaudeLogo size={11} />}
                        {node.brand === "chatgpt" && <OpenAiLogo size={11} />}
                        <span>{node.model}</span>
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Bottom Split: Live Generated MiniApp + Scheduled Plans & Reminders */}
          <div className="wf-bottom-split">
            {/* Left: Live Generated MiniApp */}
            <div className={`wf-panel-card ${activeNode === 3 ? "is-highlighted" : ""}`}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="wf-badge-icon">
                    <AppWindow size={15} />
                  </span>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 720 }}>
                      {zh ? "自动生成的 MiniApp · 发版健康看板" : "Generated MiniApp · Release Health"}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                      {zh ? "对话内即时渲染 · 可直接点击运行脚本" : "Rendered inline from chat · Interactive"}
                    </div>
                  </div>
                </div>
                <span className="miniapp-live-tag">
                  <Sparkles size={11} />
                  MiniApp
                </span>
              </div>

              <div className="miniapp-kpi-row tabular">
                <div className="miniapp-kpi">
                  <span>{zh ? "测试通过率" : "Tests"}</span>
                  <strong>99.4%</strong>
                </div>
                <div className="miniapp-kpi">
                  <span>{zh ? "待审 PR" : "Open PRs"}</span>
                  <strong>3</strong>
                </div>
                <div className="miniapp-kpi">
                  <span>{zh ? "构建耗时" : "Build"}</span>
                  <strong style={{ color: "#16A34A" }}>1.8s</strong>
                </div>
              </div>

              <div className="miniapp-chart" aria-hidden="true">
                {sparkBars.map((val, i) => (
                  <div key={i} className="miniapp-bar-col">
                    <div
                      className="miniapp-bar"
                      style={{
                        height: `${val}%`,
                        background: i === sparkBars.length - 1 ? "#0B0C0F" : "rgba(11,12,15,0.16)",
                      }}
                    />
                  </div>
                ))}
                <div className="miniapp-trend-tag tabular">
                  <TrendingUp size={12} />
                  <span>+18%</span>
                </div>
              </div>
            </div>

            {/* Right: Plans, Routines & Reminders */}
            <div className="wf-panel-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="wf-badge-icon">
                    <CalendarClock size={15} />
                  </span>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 720 }}>
                      {zh ? "计划与主动提醒" : "Plans & Smart Reminders"}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                      {zh ? "按日程自动执行并推送结果至桌面与 iPhone" : "Runs on schedule & pushes summaries to Mac & iPhone"}
                    </div>
                  </div>
                </div>
                <BellRing size={15} style={{ color: "var(--ink-3)" }} />
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 14 }}>
                {scheduleRows.map((row, idx) => (
                  <div key={row.title} className="routine-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 660, color: "var(--ink)" }}>{row.title}</div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 2, fontSize: 11.5, color: "var(--ink-3)" }}>
                        <span>{row.cron}</span>
                        <span>·</span>
                        <span>{row.badge}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={row.title}
                      onClick={() =>
                        setRoutines((prev) => prev.map((v, i) => (i === idx ? !v : v)))
                      }
                      className={`mini-switch ${routines[idx] ? "is-on" : ""}`}
                    >
                      <span className="mini-switch-thumb" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
