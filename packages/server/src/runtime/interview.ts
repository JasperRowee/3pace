import type { Bot, DocItem, InterviewQuestion, InterviewSession, Message } from "@3pace/shared";
import { getEngineStatuses } from "../ai/engines.ts";
import { runSinglePrompt } from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";

export const INTERVIEW_KV_KEY = "interview_sessions";
export const DEFAULT_INTERVIEW_PAGE_SIZE = 5;

function loadInterviewMap(store: ThreePaceStore): Record<string, InterviewSession> {
  const raw = store.getKv<Record<string, InterviewSession>>(INTERVIEW_KV_KEY);
  return raw && typeof raw === "object" ? raw : {};
}

function saveInterviewMap(store: ThreePaceStore, map: Record<string, InterviewSession>): void {
  store.setKv(INTERVIEW_KV_KEY, map);
}

function isOfflineOrTestMode(store: ThreePaceStore): boolean {
  if (process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST)) {
    return true;
  }
  try {
    const connected = getEngineStatuses(store.dataDir, store).filter((e) => e.available);
    return connected.length === 0;
  } catch {
    return true;
  }
}

function sanitizeQuestions(raw: unknown): InterviewQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: InterviewQuestion[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<InterviewQuestion>;
    const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
    if (!prompt) continue;
    let id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `q_${i + 1}`;
    while (seen.has(id)) {
      id = `${id}_${out.length + 1}`;
    }
    seen.add(id);
    const options = Array.isArray(obj.options)
      ? obj.options
          .map((o) => String(o ?? "").trim())
          .filter(Boolean)
      : [];
    const safeOptions = options.length > 0 ? options : ["是", "否", "暂不确定"];
    out.push({
      id,
      prompt,
      options: safeOptions,
      ...(typeof obj.multiSelect === "boolean" ? { multiSelect: obj.multiSelect } : {}),
      ...(typeof obj.recommended === "string" && obj.recommended.trim()
        ? { recommended: obj.recommended.trim() }
        : {}),
      ...(obj.answer !== undefined ? { answer: obj.answer } : {}),
      ...(typeof obj.customText === "string" && obj.customText.trim()
        ? { customText: obj.customText.trim() }
        : {}),
    });
  }
  return out;
}

function buildDeterministicInitialQuestions(topic: string): InterviewQuestion[] {
  const cleanTopic = topic.trim() || "当前方案";
  return [
    {
      id: "q_goal",
      prompt: `关于「${cleanTopic}」，本次最核心的首要目标是什么？`,
      options: ["快速上线 MVP 验证", "长期架构稳定与可扩展", "性能与体验全面优化", "降本增效与自动化"],
      recommended: "快速上线 MVP 验证",
    },
    {
      id: "q_audience",
      prompt: "主要面向的使用人群或团队角色是谁？",
      options: ["个人自用", "内部小团队协作", "外部付费客户", "开发者 / 技术团队"],
      multiSelect: true,
      recommended: "内部小团队协作",
    },
    {
      id: "q_platform",
      prompt: "需要覆盖哪些端或运行环境？",
      options: ["仅桌面端 / Web", "桌面 + 移动端同步", "CLI / 后台服务", "跨平台全覆盖"],
      recommended: "仅桌面端 / Web",
    },
    {
      id: "q_constraints",
      prompt: "是否有必须遵守的安全、权限或隐私边界？",
      options: ["本地优先 / 默认私有", "需要审批门禁与多签", "对接外部 API / Webhook", "无特殊限制"],
      multiSelect: true,
      recommended: "本地优先 / 默认私有",
    },
    {
      id: "q_integrations",
      prompt: "是否需要接入外部数据源或第三方工具（如邮件、IM、Git）？",
      options: ["需要接入 Git / 代码仓库", "需要接入邮件或 IM 通知", "不需要外部集成", "后续二期再接入"],
      recommended: "需要接入 Git / 代码仓库",
    },
    {
      id: "q_acceptance",
      prompt: "最终交付的验收标准偏向哪一种？",
      options: ["端到端自动化测试通过", "人工演示验收即可", "指标达标（速度/成功率）", "输出完整文档与规范"],
      recommended: "端到端自动化测试通过",
    },
  ];
}

function extractJsonBlock(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const arrMatch = text.match(/\[[\s\S]*\]/);
  if (arrMatch?.[0]) return arrMatch[0];
  const objMatch = text.match(/\{[\s\S]*\}/);
  if (objMatch?.[0]) return objMatch[0];
  return text.trim();
}

async function generateInitialQuestionsViaLlm(
  store: ThreePaceStore,
  bot: Bot,
  topic: string,
): Promise<InterviewQuestion[]> {
  if (isOfflineOrTestMode(store)) {
    return buildDeterministicInitialQuestions(topic);
  }
  const lowEffortBot: Bot = { ...bot, effortLevel: "low" };
  const prompt = [
    "You are generating a concise, structured requirements interview questionnaire.",
    `Topic: ${topic}`,
    "Output ONLY a valid JSON array of 6 to 8 question objects with fields:",
    '[{"id":"q_1","prompt":"...","options":["opt1","opt2","opt3"],"multiSelect":false,"recommended":"opt1"}]',
    "Keep prompts crisp, specific, and non-overlapping. Use the same language as the topic.",
  ].join("\n");

  try {
    const out = await runSinglePrompt(store, {
      bot: lowEffortBot,
      systemContext: "",
      userPrompt: prompt,
      rawPromptMode: true,
      disableCollabMcp: true,
      readOnly: true,
    });
    const parsed = JSON.parse(extractJsonBlock(out)) as unknown;
    const sanitized = sanitizeQuestions(parsed);
    return sanitized.length > 0 ? sanitized : buildDeterministicInitialQuestions(topic);
  } catch {
    return buildDeterministicInitialQuestions(topic);
  }
}

const OPT_OUT_RE = /(不需要|无需|不用|跳过|暂不|不做|关闭|无特殊|none|skip|not\s+needed|no\s+thanks|^no$|^无$)/i;

const PRUNE_TOPIC_GROUPS: Array<{ tag: string; re: RegExp }> = [
  { tag: "mobile", re: /(移动|手机|ios|android|mobile|app)/i },
  { tag: "integrations", re: /(外部|第三方|集成|webhook|邮件|email|im|slack|telegram|integration)/i },
  { tag: "auth", re: /(登录|鉴权|认证|oauth|sso|auth|权限)/i },
  { tag: "database", re: /(数据库|sql|postgres|mysql|mongo|database|db)/i },
  { tag: "deploy", re: /(部署|云端|docker|k8s|ci\/cd|deploy|cloud)/i },
  { tag: "payment", re: /(支付|计费|账单|stripe|payment|billing)/i },
];

function deterministicPruneRemaining(
  answeredQuestions: InterviewQuestion[],
  remainingQuestions: InterviewQuestion[],
): { dropIds: string[]; appendQuestions: InterviewQuestion[] } {
  const dropIds = new Set<string>();
  const optedOutTags = new Set<string>();
  const explicitSkipIds = new Set<string>();

  for (const aq of answeredQuestions) {
    const answerText = [
      Array.isArray(aq.answer) ? aq.answer.join(" ") : String(aq.answer ?? ""),
      aq.customText ?? "",
    ]
      .join(" ")
      .trim();
    if (!answerText) continue;

    // Explicit skip directive e.g. "skip:q_6"
    const skipMatches = answerText.matchAll(/skip:([a-zA-Z0-9_-]+)/gi);
    for (const m of skipMatches) {
      if (m[1]) explicitSkipIds.add(m[1]);
    }

    if (OPT_OUT_RE.test(answerText)) {
      const combined = `${aq.prompt} ${answerText}`;
      for (const grp of PRUNE_TOPIC_GROUPS) {
        if (grp.re.test(combined)) {
          optedOutTags.add(grp.tag);
        }
      }
      // Also match direct opt-out on "仅桌面端 / Web" -> opt out mobile
      if (/(仅桌面|desktop\s*only|web\s*only)/i.test(answerText)) {
        optedOutTags.add("mobile");
      }
    } else if (/(仅桌面|desktop\s*only|web\s*only)/i.test(answerText)) {
      optedOutTags.add("mobile");
    }
  }

  for (const rq of remainingQuestions) {
    if (explicitSkipIds.has(rq.id)) {
      dropIds.add(rq.id);
      continue;
    }
    const rText = `${rq.id} ${rq.prompt} ${rq.options.join(" ")}`;
    for (const tag of optedOutTags) {
      const grp = PRUNE_TOPIC_GROUPS.find((g) => g.tag === tag);
      if (grp && grp.re.test(rText)) {
        dropIds.add(rq.id);
        break;
      }
    }
  }

  return { dropIds: Array.from(dropIds), appendQuestions: [] };
}

async function pruneOrAppendRemainingViaLlm(
  store: ThreePaceStore,
  bot: Bot,
  session: InterviewSession,
  newlyAnswered: InterviewQuestion[],
  remaining: InterviewQuestion[],
): Promise<{ dropIds: string[]; appendQuestions: InterviewQuestion[] }> {
  const deterministic = deterministicPruneRemaining(newlyAnswered, remaining);
  if (isOfflineOrTestMode(store)) {
    return deterministic;
  }

  const lowEffortBot: Bot = { ...bot, effortLevel: "low" };
  const answeredSummary = session.questions
    .filter((q) => session.answeredIds.includes(q.id))
    .map((q) => ({
      id: q.id,
      prompt: q.prompt,
      answer: q.answer ?? null,
      customText: q.customText ?? "",
    }));
  const remainingSummary = remaining.map((q) => ({ id: q.id, prompt: q.prompt, options: q.options }));

  const prompt = [
    "You are pruning and refining a structured interview queue after a user submitted a page of answers.",
    `Topic: ${session.topic}`,
    `Answered so far: ${JSON.stringify(answeredSummary)}`,
    `Remaining unanswered questions: ${JSON.stringify(remainingSummary)}`,
    'Return ONLY valid JSON: {"dropIds": ["..."], "appendQuestions": [{"id":"q_fu_1","prompt":"...","options":["..."]}]}',
    "Drop any remaining question that is now obsolete or already answered. Only append at most 2 targeted follow-ups if genuinely critical; otherwise return empty appendQuestions.",
  ].join("\n");

  try {
    const out = await runSinglePrompt(store, {
      bot: lowEffortBot,
      systemContext: "",
      userPrompt: prompt,
      rawPromptMode: true,
      disableCollabMcp: true,
      readOnly: true,
    });
    const parsed = JSON.parse(extractJsonBlock(out)) as {
      dropIds?: unknown;
      appendQuestions?: unknown;
    };
    const remainingIds = new Set(remaining.map((q) => q.id));
    const llmDropIds = Array.isArray(parsed.dropIds)
      ? parsed.dropIds
          .map((x) => String(x ?? "").trim())
          .filter((id) => remainingIds.has(id))
      : [];
    const existingIds = new Set(session.questions.map((q) => q.id));
    const llmAppended = sanitizeQuestions(parsed.appendQuestions)
      .slice(0, 2)
      .map((q, idx) => ({
        ...q,
        id: existingIds.has(q.id) ? `${q.id}_${Date.now()}_${idx}` : q.id,
      }));
    return {
      dropIds: Array.from(new Set([...deterministic.dropIds, ...llmDropIds])),
      appendQuestions: llmAppended,
    };
  } catch {
    return deterministic;
  }
}

export function getCurrentPageQuestions(session: InterviewSession): InterviewQuestion[] {
  const answered = new Set(session.answeredIds);
  const pageSize = Math.max(1, Math.min(5, session.pageSize || DEFAULT_INTERVIEW_PAGE_SIZE));
  return session.questions.filter((q) => !answered.has(q.id)).slice(0, pageSize);
}

export function buildInterviewSummaryMarkdown(session: InterviewSession): string {
  const answeredSet = new Set(session.answeredIds);
  const answered = session.questions.filter((q) => answeredSet.has(q.id));
  const lines: string[] = [
    `## 访谈对齐总结 · ${session.topic}`,
    "",
    `已完成 **${answered.length}** 项关键决策确认：`,
    "",
  ];
  for (let i = 0; i < answered.length; i++) {
    const q = answered[i]!;
    const ansStr = Array.isArray(q.answer) ? q.answer.join("、") : String(q.answer ?? "未填写");
    const customPart = q.customText?.trim() ? `（补充：${q.customText.trim()}）` : "";
    lines.push(`${i + 1}. **${q.prompt}**`);
    lines.push(`   - 选择：${ansStr}${customPart}`);
  }
  lines.push("");
  lines.push("> 访谈已收敛完成，可直接基于以上结论进入方案设计或执行阶段。");
  return lines.join("\n");
}

function syncInterviewMessageInStore(
  store: ThreePaceStore,
  session: InterviewSession,
  reason: string,
  createIfMissing = false,
): Message | null {
  return store.mutate(reason, (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === session.threadId);
    if (!thread) return null;
    const list = (snap.messagesByThread[session.threadId] ??= []);
    const existing = list.find((m) => m.interviewSession?.id === session.id);
    const bot = snap.bots.find((b) => b.id === session.botId) ?? snap.bots[0];
    const botName = bot?.name ?? "AI";

    const statusText =
      session.status === "completed"
        ? session.summaryMarkdown || `访谈「${session.topic}」已完成。`
        : session.status === "cancelled"
          ? `访谈「${session.topic}」已取消。`
          : `正在进行访谈对齐：**${session.topic}**（已答 ${session.answeredIds.length}/${session.questions.length}）`;

    if (existing) {
      existing.text = statusText;
      existing.interviewSession = structuredClone(session);
      thread.lastMessagePreview = statusText.slice(0, 120);
      thread.lastMessageAt = session.updatedAt;
      return structuredClone(existing);
    }

    if (!createIfMissing) return null;

    const msg: Message = {
      id: makeId("msg"),
      threadId: session.threadId,
      role: "bot",
      senderBotId: bot?.id ?? session.botId,
      senderName: botName,
      kind: "text",
      text: statusText,
      interviewSession: structuredClone(session),
      createdAt: session.createdAt,
    };
    list.push(msg);
    thread.hidden = false;
    thread.lastMessagePreview = statusText.slice(0, 120);
    thread.lastMessageAt = session.createdAt;
    helpers.emitMessage(msg);
    return structuredClone(msg);
  });
}

export async function startInterviewSession(
  store: ThreePaceStore,
  input: {
    threadId: string;
    botId?: string;
    topic: string;
    questions?: InterviewQuestion[];
  },
): Promise<{
  ok: boolean;
  error?: string;
  status?: number;
  session?: InterviewSession;
  message?: Message | null;
  currentPage?: InterviewQuestion[];
  remainingCount?: number;
}> {
  const threadId = String(input.threadId ?? "").trim();
  const topic = String(input.topic ?? "").trim();
  if (!threadId) return { ok: false, status: 400, error: "threadId is required" };
  if (!topic) return { ok: false, status: 400, error: "topic is required" };

  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return { ok: false, status: 404, error: `Thread not found: ${threadId}` };

  const bot =
    (input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined) ??
    snap.bots[0];
  if (!bot) return { ok: false, status: 400, error: "No bot available for interview" };

  const supplied = sanitizeQuestions(input.questions);
  const questions =
    supplied.length > 0 ? supplied : await generateInitialQuestionsViaLlm(store, bot, topic);

  const now = Date.now();
  const session: InterviewSession = {
    id: makeId("intv"),
    threadId,
    botId: bot.id,
    topic,
    status: "active",
    pageSize: DEFAULT_INTERVIEW_PAGE_SIZE,
    questions,
    answeredIds: [],
    summaryMarkdown: null,
    createdAt: now,
    updatedAt: now,
  };

  const map = loadInterviewMap(store);
  map[session.id] = session;
  saveInterviewMap(store, map);

  const message = syncInterviewMessageInStore(store, session, "interview_started", true);
  const currentPage = getCurrentPageQuestions(session);
  const remainingCount = session.questions.length - session.answeredIds.length;

  return {
    ok: true,
    session,
    message,
    currentPage,
    remainingCount,
  };
}

export async function submitInterviewAnswers(
  store: ThreePaceStore,
  sessionId: string,
  answers: Array<{ questionId: string; answer: string | string[]; customText?: string }>,
): Promise<{
  ok: boolean;
  error?: string;
  status?: number;
  session?: InterviewSession;
  message?: Message | null;
  currentPage?: InterviewQuestion[];
  remainingCount?: number;
  prunedIds?: string[];
  appendedIds?: string[];
}> {
  const map = loadInterviewMap(store);
  const session = map[sessionId];
  if (!session) return { ok: false, status: 404, error: `Interview session not found: ${sessionId}` };
  if (session.status !== "active") {
    return { ok: false, status: 400, error: `Interview session is already ${session.status}` };
  }
  if (!Array.isArray(answers) || answers.length === 0) {
    return { ok: false, status: 400, error: "answers must be a non-empty array" };
  }

  const answeredSet = new Set(session.answeredIds);
  const newlyAnswered: InterviewQuestion[] = [];

  for (const item of answers) {
    if (!item || typeof item.questionId !== "string") continue;
    const q = session.questions.find((cand) => cand.id === item.questionId);
    if (!q) continue;
    q.answer = Array.isArray(item.answer)
      ? item.answer.map((x) => String(x))
      : String(item.answer ?? "");
    if (typeof item.customText === "string" && item.customText.trim()) {
      q.customText = item.customText.trim();
    }
    if (!answeredSet.has(q.id)) {
      answeredSet.add(q.id);
      session.answeredIds.push(q.id);
    }
    newlyAnswered.push(q);
  }

  let remaining = session.questions.filter((q) => !answeredSet.has(q.id));
  let prunedIds: string[] = [];
  let appendedIds: string[] = [];

  if (remaining.length > 0 && newlyAnswered.length > 0) {
    const snap = store.getSnapshot();
    const bot = snap.bots.find((b) => b.id === session.botId) ?? snap.bots[0];
    const refined = bot
      ? await pruneOrAppendRemainingViaLlm(store, bot, session, newlyAnswered, remaining)
      : deterministicPruneRemaining(newlyAnswered, remaining);

    if (refined.dropIds.length > 0) {
      const dropSet = new Set(refined.dropIds);
      prunedIds = refined.dropIds;
      session.questions = session.questions.filter((q) => answeredSet.has(q.id) || !dropSet.has(q.id));
    }
    if (refined.appendQuestions.length > 0) {
      for (const fq of refined.appendQuestions) {
        session.questions.push(fq);
        appendedIds.push(fq.id);
      }
    }
    remaining = session.questions.filter((q) => !answeredSet.has(q.id));
  }

  session.updatedAt = Date.now();
  if (remaining.length === 0) {
    session.status = "completed";
    session.summaryMarkdown = buildInterviewSummaryMarkdown(session);
  }

  map[session.id] = session;
  saveInterviewMap(store, map);

  const message = syncInterviewMessageInStore(store, session, "interview_updated", false);
  const currentPage = getCurrentPageQuestions(session);

  return {
    ok: true,
    session,
    message,
    currentPage,
    remainingCount: remaining.length,
    prunedIds,
    appendedIds,
  };
}

export function cancelInterviewSession(
  store: ThreePaceStore,
  sessionId: string,
): { ok: boolean; error?: string; status?: number; session?: InterviewSession } {
  const map = loadInterviewMap(store);
  const session = map[sessionId];
  if (!session) return { ok: false, status: 404, error: `Interview session not found: ${sessionId}` };

  session.status = "cancelled";
  session.updatedAt = Date.now();
  map[session.id] = session;
  saveInterviewMap(store, map);

  syncInterviewMessageInStore(store, session, "interview_cancelled", false);
  return { ok: true, session };
}

export function getInterviewSession(
  store: ThreePaceStore,
  sessionId: string,
): {
  ok: boolean;
  error?: string;
  status?: number;
  session?: InterviewSession;
  currentPage?: InterviewQuestion[];
  remainingCount?: number;
} {
  const map = loadInterviewMap(store);
  const session = map[sessionId];
  if (!session) return { ok: false, status: 404, error: `Interview session not found: ${sessionId}` };
  const currentPage = getCurrentPageQuestions(session);
  const answeredSet = new Set(session.answeredIds);
  const remainingCount = session.questions.filter((q) => !answeredSet.has(q.id)).length;
  return { ok: true, session, currentPage, remainingCount };
}

/**
 * Synchronous interview card creation for Bot self-invocation (`start_interview_card`).
 */
export function createInterviewCardSync(
  store: ThreePaceStore,
  input: {
    threadId: string;
    botId?: string;
    topic: string;
    questions?: InterviewQuestion[];
  },
): {
  ok: boolean;
  error?: string;
  status?: number;
  session?: InterviewSession;
  message?: Message | null;
  currentPage?: InterviewQuestion[];
  remainingCount?: number;
} {
  const threadId = String(input.threadId ?? "").trim();
  const topic = String(input.topic ?? "").trim();
  if (!threadId) return { ok: false, status: 400, error: "threadId is required" };
  if (!topic) return { ok: false, status: 400, error: "topic is required" };

  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return { ok: false, status: 404, error: `Thread not found: ${threadId}` };

  const bot =
    (input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined) ??
    snap.bots[0];
  if (!bot) return { ok: false, status: 400, error: "No bot available for interview" };

  const supplied = sanitizeQuestions(input.questions);
  const questions =
    supplied.length > 0 ? supplied.slice(0, 12) : buildDeterministicInitialQuestions(topic).slice(0, 5);

  const now = Date.now();
  const session: InterviewSession = {
    id: makeId("intv"),
    threadId,
    botId: bot.id,
    topic,
    status: "active",
    pageSize: DEFAULT_INTERVIEW_PAGE_SIZE,
    questions,
    answeredIds: [],
    summaryMarkdown: null,
    createdAt: now,
    updatedAt: now,
  };

  const map = loadInterviewMap(store);
  map[session.id] = session;
  saveInterviewMap(store, map);

  const message = syncInterviewMessageInStore(store, session, "interview_started", true);
  const currentPage = getCurrentPageQuestions(session);
  const remainingCount = session.questions.length - session.answeredIds.length;
  return { ok: true, session, message, currentPage, remainingCount };
}

export interface CommitDesignSpecInput {
  threadId: string;
  botId?: string;
  title?: string;
  specMarkdown: string;
  projectId?: string | null;
  autoWakeExecution?: boolean;
  skipAutoWake?: boolean;
}

export interface CommitDesignSpecResult {
  ok: boolean;
  status?: number;
  error?: string;
  doc?: DocItem;
  message?: Message;
  botId?: string;
  threadId?: string;
  shouldAutoWake?: boolean;
  autoWakeText?: string;
}

export function commitDesignSpec(
  store: ThreePaceStore,
  input: CommitDesignSpecInput,
): CommitDesignSpecResult {
  const threadId = String(input.threadId ?? "").trim();
  const specMarkdown = String(input.specMarkdown ?? "").trim();
  if (!threadId) return { ok: false, status: 400, error: "threadId is required" };
  if (!specMarkdown) return { ok: false, status: 400, error: "specMarkdown is required" };

  const title =
    typeof input.title === "string" && input.title.trim()
      ? input.title.trim()
      : "设计规格书";

  const committed = store.mutate<CommitDesignSpecResult>("design_spec_committed", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) return { ok: false, status: 404, error: `Thread not found: ${threadId}` };

    const group = snap.groups.find(
      (g) => g.threadId === threadId || (thread.kind === "group" && g.id === thread.targetId),
    );
    const bot =
      (input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined) ??
      (thread.kind === "bot_dm" ? snap.bots.find((b) => b.id === thread.targetId) : undefined) ??
      (group?.memberBotIds?.[0] ? snap.bots.find((b) => b.id === group.memberBotIds[0]) : undefined) ??
      snap.bots[0];

    const resolvedProjectId =
      input.projectId !== undefined
        ? input.projectId
        : (group?.projectId ?? thread.projectId ?? null);

    const now = Date.now();
    const isGroupShared = Boolean(group && (group.memberFriendIds ?? []).length > 0);
    const doc: DocItem = {
      id: makeId("doc"),
      kind: "doc",
      title,
      projectId: resolvedProjectId,
      groupId: group?.id ?? null,
      ownerId: snap.me.id,
      ownerName: snap.me.name || "我",
      ...(snap.me.irohNodeId ? { ownerNodeId: snap.me.irohNodeId } : {}),
      visibility: isGroupShared ? "shared" : "private",
      grants: [],
      content: specMarkdown,
      createdBy: bot ? "bot" : "person",
      createdByBotId: bot?.id ?? null,
      createdAt: now,
      updatedAt: now,
    };
    snap.docs.unshift(doc);

    const previewLines = specMarkdown
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 6)
      .join("\n");
    const summaryBlock = previewLines.length > 360 ? `${previewLines.slice(0, 360)}…` : previewLines;

    const msg: Message = {
      id: makeId("msg"),
      threadId,
      role: bot ? "bot" : "system",
      ...(bot ? { senderBotId: bot.id } : {}),
      senderName: bot ? bot.name : "3pace",
      kind: "text",
      text: `📐 已提交设计规格书《${doc.title}》（Doc ID: \`${doc.id}\`）\n\n${summaryBlock}`,
      createdAt: now,
    };
    const list = snap.messagesByThread[threadId] ?? [];
    list.push(msg);
    snap.messagesByThread[threadId] = list;
    thread.lastMessagePreview = `📐 设计规格书：${doc.title}`.slice(0, 80);
    thread.lastMessageAt = now;
    helpers.emitMessage(msg);

    const shouldAutoWake = Boolean(input.autoWakeExecution === true && !input.skipAutoWake && bot);
    const autoWakeText = `[Design Spec Committed · Turn 2 Execution] 设计规格书《${doc.title}》(docId: ${doc.id}) 已落盘。请严格按此规格书进入第 2 轮编码实施并完成自检验证。`;

    return {
      ok: true,
      status: 200,
      doc: structuredClone(doc),
      message: structuredClone(msg),
      botId: bot?.id,
      threadId,
      shouldAutoWake,
      autoWakeText,
    };
  });

  return committed;
}
