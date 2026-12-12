import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ThreePaceStore } from "../db.js";
import { clearActiveTurnPermission, registerActiveTurnPermission } from "../chat/turn-policy.js";
import { invokeRegisteredTool } from "../tool-registry.js";

const tmpDirs: string[] = [];

function createTestStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-upsert-skill-"));
  tmpDirs.push(dir);
  const store = new ThreePaceStore(dir);
  let botId = "";
  let threadId = "";
  store.mutate("seed_upsert_skill_test", (draft) => {
    const existingBot = draft.bots[0];
    if (existingBot) {
      botId = existingBot.id;
      threadId = existingBot.dmThreadId || draft.threads[0]?.id || `thr_${botId}`;
      if (!draft.threads.some((t) => t.id === threadId)) {
        draft.threads.push({
          id: threadId,
          kind: "dm",
          targetId: botId,
          title: existingBot.name,
          lastMessageAt: Date.now(),
          unread: 0,
        } as never);
        draft.messagesByThread[threadId] = [];
      }
    } else {
      botId = "bot_skill_test";
      threadId = "thr_skill_test";
      draft.bots.push({
        id: botId,
        name: "SkillBot",
        title: "Engineer",
        ownerId: draft.me.id,
        ownerName: draft.me.name || "Me",
        ownerDeviceName: draft.me.deviceName || "Mac",
        engine: "claude",
        model: "claude-sonnet-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          allowOsControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        currentActivity: null,
        dmThreadId: threadId,
        createdAt: Date.now(),
      });
      draft.threads.push({
        id: threadId,
        kind: "dm",
        targetId: botId,
        title: "SkillBot",
        lastMessageAt: Date.now(),
        unread: 0,
      } as never);
      draft.messagesByThread[threadId] = [];
    }
  });
  return { store, botId, threadId };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("upsert_skill MCP tool", () => {
  it("creates a custom installed skill and updates it in-place by slug", () => {
    const { store, botId, threadId } = createTestStore();

    const created = invokeRegisteredTool(store, {
      tool: "upsert_skill",
      botId,
      threadId,
      args: {
        name: "并行设计-TDD-终审",
        slug: "parallel-tdd-review",
        description: "并行拆路、单独设计、单独 TDD 实现、统一终审",
        contentMd: "# 并行设计-TDD-终审\n1. 先拆路\n2. 并行设计\n3. 单独 TDD\n4. 统一验收",
        category: "工作流",
      },
    });

    expect(created.ok).toBe(true);
    expect(created.status).toBe("executed");
    const data1 = created.data as { created: boolean; skill: { id: string; slug: string; installed: boolean } };
    expect(data1.created).toBe(true);
    expect(data1.skill.slug).toBe("parallel-tdd-review");
    expect(data1.skill.installed).toBe(true);

    const updated = invokeRegisteredTool(store, {
      tool: "upsert_skill",
      botId,
      threadId,
      args: {
        slug: "parallel-tdd-review",
        version: "1.1.0",
        contentMd: "# 并行设计-TDD-终审 v1.1\n1. 动态拆路\n2. 独立设计与 TDD\n3. 终审收拢",
      },
    });

    expect(updated.ok).toBe(true);
    const data2 = updated.data as { created: boolean; skill: { id: string; version: string } };
    expect(data2.created).toBe(false);
    expect(data2.skill.id).toBe(data1.skill.id);
    expect(data2.skill.version).toBe("1.1.0");

    const stored = store.getSnapshotReadOnly().skills.find((s) => s.id === data1.skill.id);
    expect(stored?.contentMd).toContain("v1.1");
    expect(stored?.installed).toBe(true);
  });

  it("blocks overwriting built-in system skills", () => {
    const { store, botId, threadId } = createTestStore();
    const builtIn = store.getSnapshotReadOnly().skills.find((s) => s.isSuperpowerPreset || s.id.startsWith("sk_sp_"));
    expect(builtIn).toBeTruthy();

    const res = invokeRegisteredTool(store, {
      tool: "upsert_skill",
      botId,
      threadId,
      args: {
        skillId: builtIn!.id,
        name: "Hacked Built-in",
        contentMd: "overwrite attempt",
      },
    });

    expect(res.ok).toBe(false);
    expect(res.code).toBe("BUILTIN_SKILL_PROTECTED");
  });

  it("enforces read_only permission gate", () => {
    const { store, botId, threadId } = createTestStore();
    registerActiveTurnPermission(threadId, botId, "discuss");
    try {
      const res = invokeRegisteredTool(store, {
        tool: "upsert_skill",
        botId,
        threadId,
        args: {
          name: "Blocked Skill",
          slug: "blocked-skill",
          contentMd: "# Blocked",
        },
      });

      expect(res.ok).toBe(false);
      expect(res.code).toBe("PERMISSION_TIER_DENIED");
    } finally {
      clearActiveTurnPermission(threadId, botId);
    }
  });
});
