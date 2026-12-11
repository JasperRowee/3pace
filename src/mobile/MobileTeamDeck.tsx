import { useRef, useState } from "react";
import { CheckCircle2, GitBranch, Lock, ShieldAlert, Sparkles } from "lucide-react";
import {
  LIVING_CAST,
  RealBotAvatar,
  RealGroupAvatar,
  RealPersonAvatar,
} from "../components/RealAvatars.tsx";
import type { Lang } from "../i18n/useLang.ts";

interface MobileTeamDeckProps {
  lang: Lang;
}

type WorkflowMode = "fork" | "design" | "blind" | "claim";

export function MobileTeamDeck({ lang }: MobileTeamDeckProps) {
  const zh = lang === "zh";
  const deckRef = useRef<HTMLDivElement | null>(null);
  const [activeCard, setActiveCard] = useState(0);
  const [wfMode, setWfMode] = useState<WorkflowMode>("fork");
  const [planApproved, setPlanApproved] = useState(false);
  const [shellApproved, setShellApproved] = useState(false);
  const [sentinelPoke, setSentinelPoke] = useState(0);

  const handleScroll = () => {
    const el = deckRef.current;
    if (!el) return;
    const firstCard = el.firstElementChild as HTMLElement | null;
    const step = (firstCard?.offsetWidth ?? 320) + 12;
    const idx = Math.max(0, Math.min(2, Math.round(el.scrollLeft / step)));
    setActiveCard(idx);
  };

  const scrollToCard = (idx: number) => {
    const el = deckRef.current;
    if (!el) return;
    const card = el.children[idx] as HTMLElement | undefined;
    if (!card) return;
    el.scrollTo({ left: card.offsetLeft - 20, behavior: "smooth" });
    setActiveCard(idx);
  };

  const wfPills: readonly { id: WorkflowMode; zh: string; en: string }[] = [
    { id: "fork", zh: "并行 Fork", en: "Parallel Fork" },
    { id: "design", zh: "Design First", en: "Design First" },
    { id: "blind", zh: "盲选竞标", en: "Blind Pick" },
    { id: "claim", zh: "Agent 自领", en: "Self-Claim" },
  ];

  const wfNodes = [
    {
      id: "spec",
      bot: LIVING_CAST.docs,
      titleZh: "需求收敛与设计稿",
      titleEn: "Spec & Design Gate",
      subZh: wfMode === "design" ? "先通过 Mia 审阅，再放行写代码" : "已锚定 Nova Launch 规范文档",
      subEn: wfMode === "design" ? "Requires Mia sign-off before coding" : "Anchored to Nova Launch spec",
      hot: wfMode === "design",
      badgeZh: wfMode === "design" ? "阻塞审阅" : "就绪",
      badgeEn: wfMode === "design" ? "Gate" : "Ready",
    },
    {
      id: "build",
      bot: LIVING_CAST.architect,
      titleZh: wfMode === "blind" ? "3 模型匿名并行作答" : "Architect + Reviewer 协作",
      titleEn: wfMode === "blind" ? "3 Models Blind Race" : "Architect + Reviewer Split",
      subZh:
        wfMode === "fork"
          ? "3 路隔离 Worktree 同时跑测试"
          : wfMode === "claim"
            ? "空闲 Agent 自动认领高优子任务"
            : wfMode === "blind"
              ? "隐藏身份，只看 diff 与单测选优"
              : "等待设计稿签核后自动触发",
      subEn:
        wfMode === "fork"
          ? "3 isolated worktrees testing in parallel"
          : wfMode === "claim"
            ? "Idle agents claim queued tasks automatically"
            : wfMode === "blind"
              ? "Models masked—pick purely by diff & tests"
              : "Auto-triggers once design gate clears",
      hot: wfMode === "fork" || wfMode === "blind" || wfMode === "claim",
      badgeZh: wfMode === "fork" ? "3× 并行" : wfMode === "blind" ? "盲选" : wfMode === "claim" ? "自领中" : "排队",
      badgeEn: wfMode === "fork" ? "3× Fork" : wfMode === "blind" ? "Blind" : wfMode === "claim" ? "Claimed" : "Queued",
    },
    {
      id: "ship",
      bot: LIVING_CAST.sentinel,
      titleZh: "Sentinel 写前拍板合并",
      titleEn: "Sentinel Pre-Write Sign-Off",
      subZh: "零死锁三层护栏，自动留快照",
      subEn: "Zero-deadlock 3-tier gate + snapshot",
      hot: false,
      badgeZh: "护栏",
      badgeEn: "Guard",
    },
  ];

  const eitherApproved = planApproved || shellApproved;

  const toggleApproval = (kind: "plan" | "shell") => {
    if (kind === "plan") setPlanApproved((v) => !v);
    else setShellApproved((v) => !v);
    setSentinelPoke((n) => n + 1);
  };

  return (
    <section id="team-flow" className="mb-section">
      <div className="mb-act-head">
        <div className="mb-act-meta">
          <span className="mb-act-dot" aria-hidden="true" />
          <span>01 · {zh ? "人机协作故事卡" : "TEAM & WORKFLOW"}</span>
        </div>
        <h2 className="mb-act-title">
          {zh ? "在一个房间里，" : "One room."}
          <br />
          <span className="mb-act-title-dim">
            {zh ? "聊清、派单、拍板。" : "Chat, route, approve."}
          </span>
        </h2>
        <p className="mb-act-lead">
          {zh
            ? "向右轻滑，用三张实况卡片看懂多人与多 Agent 如何默契配合。"
            : "Swipe across three live cards to see humans and agents move in lockstep."}
        </p>
      </div>

      {/* Full-Bleed Swipeable Story Deck */}
      <div ref={deckRef} onScroll={handleScroll} className="mb-deck">
        {/* Card 1 · Human + AI Room */}
        <article className="mb-story-card">
          <div className="mb-story-top">
            <span className="mb-story-tag">
              <Sparkles size={13} />
              {zh ? "人机同房实时协同" : "Human + AI Room"}
            </span>
            <span className="mb-story-num">01 / 03</span>
          </div>

          <h3 className="mb-story-h3">
            {zh ? "队友与各自的 Agent 同屏对话" : "Teammates & their agents, live"}
          </h3>

          <div className="mb-chat-room-bar">
            <div className="mb-chat-room-left">
              <RealGroupAvatar
                members={[LIVING_CAST.architect, LIVING_CAST.reviewer, LIVING_CAST.sentinel]}
                size={34}
              />
              <div>
                <div className="mb-chat-room-name"># Nova Launch</div>
                <div className="mb-chat-room-sub">
                  {zh ? "Alex · Mia · 3 Agents 在线" : "Alex · Mia · 3 Agents online"}
                </div>
              </div>
            </div>
          </div>

          <div className="mb-chat-feed">
            <div className="mb-chat-msg">
              <RealPersonAvatar initials="AX" bg="#0B0C0F" color="#FFFFFF" size={30} online />
              <div className="mb-chat-bubble is-human">
                <div className="mb-chat-who">Alex · {zh ? "刚刚" : "Now"}</div>
                {zh
                  ? "@Architect 拆分 Iroh 分块同步，@Reviewer 帮看边缘断网重试。"
                  : "@Architect split Iroh chunk sync; @Reviewer audit offline retries."}
              </div>
            </div>

            <div className="mb-chat-msg">
              <RealBotAvatar
                bot={LIVING_CAST.architect}
                size={32}
                playing={activeCard === 0}
                busy
                followPointer={false}
                interactive={false}
              />
              <div className="mb-chat-bubble">
                <div className="mb-chat-who">Architect · Claude</div>
                {zh
                  ? "已在 Worktree #4 写完原子落盘，42/42 单测全绿。"
                  : "Atomic blob store ready in Worktree #4. 42/42 tests green."}
              </div>
            </div>

            <div className="mb-chat-msg">
              <RealBotAvatar
                bot={LIVING_CAST.reviewer}
                size={32}
                playing={false}
                followPointer={false}
                interactive={false}
              />
              <div className="mb-chat-bubble">
                <div className="mb-chat-who">Reviewer · GPT</div>
                {zh
                  ? "标出 2 处原位 Diff，Sentinel 已把写入范围发到审批卡。"
                  : "Flagged 2 inline diffs; Sentinel queued the write scope."}
              </div>
            </div>
          </div>
        </article>

        {/* Card 2 · Custom Workflow Net */}
        <article className="mb-story-card is-warm">
          <div className="mb-story-top">
            <span className="mb-story-tag">
              <GitBranch size={13} />
              {zh ? "自定义 Workflow Net 派单" : "Custom Workflow Net"}
            </span>
            <span className="mb-story-num">02 / 03</span>
          </div>

          <h3 className="mb-story-h3">
            {zh ? "轻点切换执行节奏" : "Tap to steer execution flow"}
          </h3>

          <div className="mb-wf-pills" role="group" aria-label={zh ? "派单节奏模式" : "Workflow rhythm"}>
            {wfPills.map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setWfMode(pill.id)}
                aria-pressed={wfMode === pill.id}
                className={`mb-wf-pill mb-tap ${wfMode === pill.id ? "is-active" : ""}`}
              >
                {zh ? pill.zh : pill.en}
              </button>
            ))}
          </div>

          <div className="mb-wf-nodes">
            {wfNodes.map((node) => (
              <div key={node.id} className={`mb-wf-node ${node.hot ? "is-hot" : ""}`}>
                <RealBotAvatar
                  bot={node.bot}
                  size={34}
                  state={node.hot ? "working" : "idle"}
                  playing={activeCard === 1 && node.hot}
                  followPointer={false}
                  interactive={false}
                />
                <div className="mb-wf-node-body">
                  <div className="mb-wf-node-title">{zh ? node.titleZh : node.titleEn}</div>
                  <div className="mb-wf-node-sub">{zh ? node.subZh : node.subEn}</div>
                </div>
                <span className="mb-wf-badge">{zh ? node.badgeZh : node.badgeEn}</span>
              </div>
            ))}
          </div>
        </article>

        {/* Card 3 · ActionCard Approvals */}
        <article className="mb-story-card">
          <div className="mb-story-top">
            <span className="mb-story-tag">
              <ShieldAlert size={13} />
              {zh ? "执行审批聊清楚" : "Clear Approval Boundaries"}
            </span>
            <span className="mb-story-num">03 / 03</span>
          </div>

          <h3 className="mb-story-h3">
            {zh ? "谁能批什么，点一下亲自体验" : "Tap to test both approval tiers"}
          </h3>

          <div className="mb-gate-list">
            <button
              type="button"
              onClick={() => toggleApproval("plan")}
              aria-pressed={planApproved}
              className={`mb-gate-btn mb-tap ${planApproved ? "is-approved" : ""}`}
            >
              <div className="mb-gate-top">
                <span className="mb-gate-label">
                  {planApproved ? <CheckCircle2 size={14} /> : <Sparkles size={14} />}
                  {zh ? "计划卡 · P2P 跨机协作" : "Plan Card · Team P2P"}
                </span>
                <span className="mb-gate-action">
                  {planApproved ? (zh ? "已批准" : "Approved") : zh ? "点此批准" : "Approve"}
                </span>
              </div>
              <div className="mb-gate-title">
                {zh ? "群内队友可跨机批准执行计划" : "Any room peer can approve plans over P2P"}
              </div>
              <div className="mb-gate-sub">
                {planApproved
                  ? zh
                    ? "Mia 已通过 Iroh 签名确认 · 已自动继续"
                    : "Signed by Mia via Iroh · resumed automatically"
                  : zh
                    ? "Nova Launch 发布方案 · 需 1 位队友确认"
                    : "Nova Launch rollout plan · 1 peer sign-off"}
              </div>
            </button>

            <button
              type="button"
              onClick={() => toggleApproval("shell")}
              aria-pressed={shellApproved}
              className={`mb-gate-btn mb-tap ${shellApproved ? "is-approved" : ""}`}
            >
              <div className="mb-gate-top">
                <span className="mb-gate-label">
                  {shellApproved ? <CheckCircle2 size={14} /> : <Lock size={14} />}
                  {zh ? "本机 OS / Shell · 严锁边界" : "Local OS / Shell · Owner Only"}
                </span>
                <span className="mb-gate-action">
                  {shellApproved ? (zh ? "本人已放行" : "Cleared") : zh ? "机主放行" : "Owner OK"}
                </span>
              </div>
              <div className="mb-gate-title">
                {zh ? "本机命令与文件写入仅机主本人放行" : "Local shell & OS actions require host owner"}
              </div>
              <div className="mb-gate-sub">
                {shellApproved
                  ? zh
                    ? "Alex Face ID 验签通过 · 单次命令执行中"
                    : "Owner biometric verified · single-run active"
                  : zh
                    ? "队友绝无权代批你的 Mac 本机权限"
                    : "Teammates can never approve your Mac's local OS"}
              </div>
            </button>
          </div>

          <div className="mb-gate-sentinel">
            <RealBotAvatar
              bot={LIVING_CAST.sentinel}
              size={38}
              state={eitherApproved ? "celebrate" : "approval"}
              playing={activeCard === 2 || eitherApproved}
              pokeKey={sentinelPoke}
              pokeKind="bounce"
              followPointer={false}
              interactive={false}
            />
            <span>
              {eitherApproved
                ? zh
                  ? "Sentinel：边界清晰，审批签名已写入本地审计日志！"
                  : "Sentinel: Boundary verified & signed to local audit log!"
                : zh
                  ? "Sentinel：轻点上方任意审批块查看放行反馈。"
                  : "Sentinel: Tap either card above to test approval."}
            </span>
          </div>
        </article>
      </div>

      {/* Interactive Pager Pills */}
      <div className="mb-pager" role="tablist" aria-label={zh ? "故事卡片导航" : "Story deck pages"}>
        {[
          { zh: "同房协同", en: "Room" },
          { zh: "派单流", en: "DAG" },
          { zh: "双轨审批", en: "Gates" },
        ].map((item, idx) => (
          <button
            key={item.en}
            type="button"
            role="tab"
            aria-selected={activeCard === idx}
            onClick={() => scrollToCard(idx)}
            className={`mb-pager-btn mb-tap ${activeCard === idx ? "is-active" : ""}`}
          >
            <span className="mb-pager-pill" aria-hidden="true" />
            <span>{zh ? item.zh : item.en}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
