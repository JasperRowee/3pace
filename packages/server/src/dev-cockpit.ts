import type { Bot, Group, Project, ThreadSummary } from "@3pace/shared";
import type { ThreePaceStore } from "./db.ts";

export const DEV_COCKPIT_PROJECT_ID = "proj_dev_cockpit";
export const DEV_COCKPIT_GROUP_ID = "grp_dev_cockpit";
export const DEV_COCKPIT_THREAD_ID = "thr_grp_dev_cockpit";

const RANDOM_BOT_NAMES = [
  "Orion",
  "Vega",
  "Koda",
  "Nova",
  "Sora",
  "Taro",
  "Milo",
  "Nyx",
  "Zara",
  "Riven",
  "Echo",
  "Lumen",
  "Kael",
  "Nori",
  "Vex",
  "Bram",
  "Clio",
  "Sable",
  "Wren",
  "Lyra",
  "Cyrus",
  "Kira",
  "Onyx",
  "Aven",
  "Rory",
  "Zeke",
  "Tessa",
  "Soren",
  "Iris",
  "Flinn",
] as const;

const RANDOM_AVATAR_SHAPES = [
  "blob",
  "cat",
  "ghost",
  "cloud",
  "squircle",
  "star",
  "orb",
  "bear",
] as const;

const RANDOM_AVATAR_COLORS = [
  "#2563EB",
  "#7C3AED",
  "#059669",
  "#D97706",
  "#E11D48",
  "#0891B2",
  "#4F46E5",
  "#EA580C",
] as const;

export function isDevCockpitMode(): boolean {
  return (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev";
}

function pickUniqueRandom<T>(pool: readonly T[], count: number): T[] {
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy.slice(0, count);
}

/**
 * Idempotently initialize the minimal 3pace Dev cockpit workspace:
 * - Marks onboarding complete so user lands straight in the group chat.
 * - Creates 1 Project + 1 Group ("3pace Dev") with full_auto execution permissions.
 * - Creates 3 random-name, random-avatar full-access dev bots bound to the group.
 */
export function ensureDevCockpitSeed(store: ThreePaceStore): void {
  if (!isDevCockpitMode()) return;

  const snap = store.getSnapshotReadOnly();
  const alreadySeeded =
    Boolean(snap.groups.find((g) => g.id === DEV_COCKPIT_GROUP_ID)) &&
    Boolean(snap.threads.find((t) => t.id === DEV_COCKPIT_THREAD_ID));
  if (alreadySeeded) return;

  const now = Date.now();
  const names = pickUniqueRandom(RANDOM_BOT_NAMES, 3);
  const shapes = pickUniqueRandom(RANDOM_AVATAR_SHAPES, 3);
  const colors = pickUniqueRandom(RANDOM_AVATAR_COLORS, 3);
  const workspacePath = (process.env.THREE_PACE_DEV_WORKSPACE ?? "").trim();

  store.mutate("startup_dev_cockpit_seed", (draft) => {
    if (!draft.me.onboardedAt) {
      draft.me.onboardedAt = now;
    }
    if (!draft.me.name || !draft.me.name.trim()) {
      draft.me.name = "Dev";
    }

    // Remove starter clutter so only the pure Dev group and its bots exist
    draft.groups = draft.groups.filter((g) => g.id === DEV_COCKPIT_GROUP_ID);
    draft.projects = draft.projects.filter((p) => p.id === DEV_COCKPIT_PROJECT_ID);
    draft.threads = draft.threads.filter((t) => t.id === DEV_COCKPIT_THREAD_ID);
    draft.bots = draft.bots.filter((b) => b.exclusiveProjectId === DEV_COCKPIT_PROJECT_ID);

    // Choose the best ready CLI model available on this machine
    const preferredModel =
      draft.models.find((m) => m.engine === "antigravity") ??
      draft.models[0];
    const defaultEngine = preferredModel?.engine ?? "antigravity";
    const defaultModel = preferredModel?.id ?? "gemini-2.5-pro";

    const roles = [
      {
        title: "主控与架构工程",
        systemPrompt:
          "你是 3pace Dev 开发群的主控工程师。负责架构设计、复杂问题定位、并行派单与代码审查，默认直接基于真实代码推进，无需等待审批。",
      },
      {
        title: "前端与交互工程",
        systemPrompt:
          "你是 3pace Dev 开发群的前端工程师。专注 React / Tailwind / Electron UI 实现、交互细节与视觉验收，修改后直接编译验证。",
      },
      {
        title: "后端与测试工程",
        systemPrompt:
          "你是 3pace Dev 开发群的后端与质量工程师。专注 Node / SQLite / 运行时性能、自动化单测与回归验证，定位问题直接给根因与修复。",
      },
    ];

    const createdBots: Bot[] = names.map((botName, idx) => {
      const botId = `bot_dev_${idx + 1}`;
      const dmThreadId = `thr_${botId}`;
      const role = roles[idx]!;
      return {
        id: botId,
        name: botName,
        title: role.title,
        ownerId: draft.me.id,
        ownerName: draft.me.name,
        ownerDeviceName: draft.me.deviceName || "Local Mac",
        exclusiveProjectId: DEV_COCKPIT_PROJECT_ID,
        avatarShape: shapes[idx] ?? "blob",
        avatarColor: colors[idx] ?? "#2563EB",
        engine: defaultEngine,
        model: defaultModel,
        memoryGeneral: workspacePath ? `默认开发仓库路径：${workspacePath}` : "",
        memoryOwnerPrivate: "",
        systemPrompt: role.systemPrompt,
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: true,
          allowOsControl: true,
          exposeOwnerPrivateMemoryInGroups: true,
        },
        skillIds: [],
        busy: false,
        turnPhase: "idle",
        maxConcurrency: 3,
        currentActivity: null,
        dmThreadId,
        createdAt: now + idx,
      };
    });

    const botIds = createdBots.map((b) => b.id);
    draft.bots.push(...createdBots);

    const project: Project = {
      id: DEV_COCKPIT_PROJECT_ID,
      name: "3pace Dev",
      description: workspacePath ? `Dev Cockpit · ${workspacePath}` : "3pace Dev Cockpit",
      sharedMarkdown: workspacePath ? `# 3pace Dev Workspace\n\n- 代码仓库：\`${workspacePath}\`\n` : "",
      normDocs: [
        {
          id: `norm_${DEV_COCKPIT_PROJECT_ID}_mem`,
          slot: "项目记忆",
          title: "项目记忆",
          content: workspacePath ? `# 3pace Dev Workspace\n\n- 代码仓库：\`${workspacePath}\`\n` : "",
          alwaysLoad: true,
          order: 0,
          updatedAt: now,
        },
        {
          id: `norm_${DEV_COCKPIT_PROJECT_ID}_design`,
          slot: "设计规范",
          title: "设计规范",
          content: "",
          alwaysLoad: true,
          order: 1,
          updatedAt: now,
        },
      ],
      memberFriendIds: [],
      botIds,
      memberBotIds: botIds,
      contentPolicy: {
        allowMemberDocEdit: true,
        allowMemberSheetWrite: true,
        allowMemberMiniAppWrite: true,
        allowMemberExport: true,
        allowExternalShare: true,
      },
      createdAt: now,
      updatedAt: now,
    };
    draft.projects.push(project);

    const group: Group = {
      id: DEV_COCKPIT_GROUP_ID,
      name: "3pace Dev",
      projectId: DEV_COCKPIT_PROJECT_ID,
      memberFriendIds: [],
      memberBotIds: botIds,
      defaultResponder: { kind: "bot", botId: botIds[0]! },
      recipientRouting: "auto",
      workflowMode: "chat",
      requirePlanApproval: false,
      threadId: DEV_COCKPIT_THREAD_ID,
      createdAt: now,
    };
    draft.groups.push(group);

    const thread: ThreadSummary = {
      id: DEV_COCKPIT_THREAD_ID,
      kind: "group",
      targetId: DEV_COCKPIT_GROUP_ID,
      title: "3pace Dev",
      subtitle: `${names.join(" · ")}`,
      pinned: true,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "Dev Cockpit 就绪，所有执行 Bot 已开启完全放行权限。",
      lastMessageAt: now,
      permissionMode: "full_auto",
    };
    draft.threads.push(thread);
    draft.messagesByThread[DEV_COCKPIT_THREAD_ID] = [];
  });
}
