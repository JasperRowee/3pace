import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, WorkflowNetNode } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import {
  MODULAR_LANES_ENVELOPE_KIND,
  ModularLanesCompileError,
  compileModularLanesWorkflow,
  type ModularLaneBranch,
  type ModularLanesEnvelope,
  type ModularLanesWorkflowSpec,
  type ModularNodeConfig,
} from "../runtime/workflow-lanes-compiler.ts";
import {
  createWorkflowNet,
  generateWorkflowNetFromPrompt,
  listWorkflowNets,
  resolveOrCreateDynamicWorkflowNet,
  startEphemeralWorkflowNetRun,
  updateWorkflowNet,
  type WorkflowNetAgentExecContext,
} from "../runtime/workflow-net.ts";
import {
  modularValueFromNet,
} from "../../../desktop/src/views/messages/ModularWorkflowComposer.tsx";
import { invokeRegisteredTool } from "../tool-registry.ts";

function makeBot(id: string, name: string): Bot {
  const now = Date.now();
  return {
    id,
    name,
    title: `${name} Engineer`,
    ownerId: "me",
    ownerName: "Tester",
    ownerDeviceName: "Mac",
    dmThreadId: `thr_dm_${id}`,
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: `Test bot ${name}`,
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: true,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    createdAt: now,
  };
}

function seedWorkspace(store: ThreePaceStore, workspaceDir: string) {
  const now = Date.now();
  const botLead = makeBot("bot_w5e_lead", "Lead");
  const botCodex = makeBot("bot_w5e_codex", "CodexBot");
  const projectId = "proj_w5e";
  const groupId = "grp_w5e";
  const threadId = "thr_grp_w5e";

  store.mutate("seed_w5e", (snap) => {
    snap.bots.push(botLead, botCodex);
    snap.projects.push({
      id: projectId,
      name: "W5E Project",
      description: "Modular lanes test project",
      sharedMarkdown: "",
      memberFriendIds: [],
      botIds: [botLead.id, botCodex.id],
      memberBotIds: [botLead.id, botCodex.id],
      contentPolicy: {
        allowMemberDocEdit: true,
        allowMemberSheetWrite: true,
        allowMemberMiniAppWrite: true,
        allowMemberExport: true,
        allowExternalShare: true,
      },
      createdAt: now,
      updatedAt: now,
    });
    snap.mountedFolders.push({
      id: "mf_w5e",
      name: "w5e-repo",
      rootPath: workspaceDir,
      projectId,
      addedAt: now,
    });
    snap.groups.push({
      id: groupId,
      name: "W5E Group",
      threadId,
      projectId,
      memberFriendIds: [],
      memberBotIds: [botLead.id, botCodex.id],
      defaultResponder: { kind: "auto" },
      recipientRouting: "auto",
      createdAt: now,
      updatedAt: now,
    });
    snap.threads.push({
      id: threadId,
      kind: "group",
      title: "W5E Group",
      targetId: groupId,
      projectId,
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: now,
    });
    snap.messagesByThread[threadId] = [];
  });

  return { botLead, botCodex, projectId, groupId, threadId };
}

describe("W5E: Modular lanes workflow compiler", () => {
  it("compiles basic shape with stage-barrier fan-out and linear convergence", () => {
    const spec: ModularLanesWorkflowSpec = {
      modules: ["parallel", "design", "tdd", "review", "approval"],
      lanes: [
        { id: "a", title: "A", prompt: "Build lane A" },
        { id: "b", title: "B", prompt: "Build lane B" },
        { id: "c", title: "C", prompt: "Build lane C" },
      ],
    };

    const compiled = compileModularLanesWorkflow(spec);

    expect(compiled.nodes.map((n) => n.type)).toEqual([
      "trigger",
      "parallel",
      "parallel",
      "agent",
      "gate",
    ]);

    const designNode = compiled.nodes[1]!;
    const tddNode = compiled.nodes[2]!;
    const reviewNode = compiled.nodes[3]!;
    const designBranches = (designNode.config.branches ?? []) as ModularLaneBranch[];
    const tddBranches = (tddNode.config.branches ?? []) as ModularLaneBranch[];

    expect(designBranches).toHaveLength(3);
    expect(tddBranches).toHaveLength(3);
    expect(designBranches.map((b) => b.id)).toEqual(["lane_a", "lane_b", "lane_c"]);
    expect(tddBranches.map((b) => b.id)).toEqual(["lane_a", "lane_b", "lane_c"]);

    expect(compiled.edges).toHaveLength(4);
    expect(compiled.edges.map((e) => [e.from, e.to])).toEqual([
      [compiled.nodes[0]!.id, designNode.id],
      [designNode.id, tddNode.id],
      [tddNode.id, reviewNode.id],
      [reviewNode.id, compiled.nodes[4]!.id],
    ]);

    const inDegree = new Map<string, number>();
    for (const e of compiled.edges) {
      inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    }
    for (const n of compiled.nodes.slice(1)) {
      expect(inDegree.get(n.id)).toBe(1);
    }
    const reviewIncoming = compiled.edges.filter((e) => e.to === reviewNode.id);
    expect(reviewIncoming).toHaveLength(1);
    expect(reviewIncoming[0]!.from).toBe(tddNode.id);
  });

  it("supports dynamic lane counts 1, 5, 8 and rejects 0 and 9 lanes", () => {
    for (const count of [1, 5, 8]) {
      const lanes = Array.from({ length: count }, (_, i) => ({
        title: `Lane ${i + 1}`,
        prompt: `Do work ${i + 1}`,
      }));
      const compiled = compileModularLanesWorkflow({
        modules: ["parallel", "implement", "review"],
        lanes,
      });
      const parallelNode = compiled.nodes[1]!;
      expect(parallelNode.config.branches).toHaveLength(count);
    }

    for (const badCount of [0, 9]) {
      const lanes = Array.from({ length: badCount }, (_, i) => ({
        title: `Lane ${i + 1}`,
        prompt: `Do work ${i + 1}`,
      }));
      try {
        compileModularLanesWorkflow({
          modules: ["parallel", "implement"],
          lanes,
        });
        expect.unreachable(`Expected lane_count error for ${badCount} lanes`);
      } catch (err) {
        expect(err).toBeInstanceOf(ModularLanesCompileError);
        expect((err as ModularLanesCompileError).code).toBe("lane_count");
      }
    }
  });

  it("enforces read/write access and workMode per stage", () => {
    const compiled = compileModularLanesWorkflow({
      modules: ["parallel", "design", "tdd", "implement", "review"],
      lanes: [
        { id: "a", title: "A", prompt: "Work A" },
        { id: "b", title: "B", prompt: "Work B" },
      ],
    });

    const designCfg = compiled.nodes[1]!.config as ModularNodeConfig;
    expect(designCfg.readOnly).toBe(true);
    expect(designCfg.permissionMode).toBe("read_only");
    for (const br of (designCfg.branches ?? []) as ModularLaneBranch[]) {
      expect(br.access).toBe("read");
      expect(br.workMode).toBe("readonly");
    }

    const tddCfg = compiled.nodes[2]!.config as ModularNodeConfig;
    expect(tddCfg.readOnly).toBe(false);
    expect(tddCfg.permissionMode).toBe("general");
    for (const br of (tddCfg.branches ?? []) as ModularLaneBranch[]) {
      expect(br.access).toBe("write");
      expect(br.workMode).toBe("tdd");
    }

    const implCfg = compiled.nodes[3]!.config as ModularNodeConfig;
    expect(implCfg.readOnly).toBe(false);
    expect(implCfg.permissionMode).toBe("general");
    for (const br of (implCfg.branches ?? []) as ModularLaneBranch[]) {
      expect(br.access).toBe("write");
      expect(br.workMode).toBe("direct");
    }

    const reviewCfg = compiled.nodes[4]!.config as ModularNodeConfig;
    expect(reviewCfg.readOnly).toBe(true);
    expect(reviewCfg.permissionMode).toBe("read_only");
  });

  it("applies per-stage models only to the targeted stage", () => {
    const compiled = compileModularLanesWorkflow({
      modules: ["parallel", "design", "tdd"],
      lanes: [
        { id: "a", title: "A", prompt: "Task A" },
        { id: "b", title: "B", prompt: "Task B" },
      ],
      stageModels: {
        tdd: {
          botId: "bot_x",
          engine: "codex",
          model: "gpt-5",
          reasoningEffort: "high",
        },
      },
    });

    const designBranches = (compiled.nodes[1]!.config.branches ?? []) as ModularLaneBranch[];
    const tddBranches = (compiled.nodes[2]!.config.branches ?? []) as ModularLaneBranch[];

    for (const br of tddBranches) {
      expect(br.botId).toBe("bot_x");
      expect(br.engine).toBe("codex");
      expect(br.model).toBe("gpt-5");
      expect(br.reasoningEffort).toBe("high");
    }
    for (const br of designBranches) {
      expect(br.botId).toBeUndefined();
      expect(br.engine).toBeUndefined();
      expect(br.model).toBeUndefined();
      expect(br.reasoningEffort).toBeUndefined();
    }
  });

  it("includes write-stage allowedFiles/acceptanceCriteria and lists every laneId in review", () => {
    const compiled = compileModularLanesWorkflow({
      modules: ["parallel", "design", "tdd", "review"],
      lanes: [
        {
          id: "alpha",
          title: "Alpha",
          prompt: "Implement alpha",
          allowedFiles: ["src/alpha.ts"],
          acceptanceCriteria: ["alpha unit tests pass"],
        },
        {
          id: "beta",
          title: "Beta",
          prompt: "Implement beta",
          allowedFiles: ["src/beta.ts"],
          acceptanceCriteria: ["beta unit tests pass"],
        },
      ],
    });

    const tddBranches = (compiled.nodes[2]!.config.branches ?? []) as ModularLaneBranch[];
    expect(tddBranches[0]!.allowedFiles).toEqual(["src/alpha.ts"]);
    expect(tddBranches[0]!.acceptanceCriteria).toEqual(["alpha unit tests pass"]);
    expect(tddBranches[0]!.instruction).toContain("src/alpha.ts");
    expect(tddBranches[0]!.instruction).toContain("alpha unit tests pass");

    const reviewInstruction = compiled.nodes[3]!.config.instruction ?? "";
    expect(reviewInstruction).toContain("alpha");
    expect(reviewInstruction).toContain("beta");
    expect(reviewInstruction).toContain("alpha unit tests pass");
    expect(reviewInstruction).toContain("beta unit tests pass");
  });

  it("chains lane outputs via {{lane:<id>.prev}} starting on the second lane stage", () => {
    const compiled = compileModularLanesWorkflow({
      modules: ["parallel", "design", "tdd"],
      lanes: [
        { id: "a", title: "A", prompt: "Build A" },
        { id: "b", title: "B", prompt: "Build B" },
      ],
    });

    const stage1Branches = (compiled.nodes[1]!.config.branches ?? []) as ModularLaneBranch[];
    const stage2Branches = (compiled.nodes[2]!.config.branches ?? []) as ModularLaneBranch[];

    expect(stage1Branches[0]!.instruction).not.toContain("{{lane:a.prev}}");
    expect(stage2Branches[0]!.instruction).toContain("{{lane:a.prev}}");
    expect(stage2Branches[1]!.instruction).toContain("{{lane:b.prev}}");
  });

  it("produces only agent nodes when parallel is omitted", () => {
    const compiled = compileModularLanesWorkflow({
      modules: ["design", "implement", "review"],
      lanes: [{ id: "main", title: "Main", prompt: "Ship feature" }],
    });

    expect(compiled.nodes.map((n) => n.type)).toEqual(["trigger", "agent", "agent", "agent"]);
  });

  it("throws validation errors for parallel_without_inner and bad_module", () => {
    try {
      compileModularLanesWorkflow({
        modules: ["parallel", "review"],
        lanes: [{ title: "A", prompt: "Task A" }],
      });
      expect.unreachable("Expected parallel_without_inner error");
    } catch (err) {
      expect(err).toBeInstanceOf(ModularLanesCompileError);
      expect((err as ModularLanesCompileError).code).toBe("parallel_without_inner");
    }

    try {
      compileModularLanesWorkflow({
        modules: ["unknown_stage" as unknown as "design"],
        lanes: [{ title: "A", prompt: "Task A" }],
      });
      expect.unreachable("Expected bad_module error");
    } catch (err) {
      expect(err).toBeInstanceOf(ModularLanesCompileError);
      expect((err as ModularLanesCompileError).code).toBe("bad_module");
    }
  });

  it("is strictly deterministic across repeated compilations", () => {
    const spec: ModularLanesWorkflowSpec = {
      name: "Deterministic Flow",
      goal: "Verify determinism",
      modules: ["parallel", "design", "tdd", "review", "approval"],
      lanes: [
        {
          id: "a",
          title: "Lane A",
          prompt: "Do A",
          allowedFiles: ["a.ts"],
          acceptanceCriteria: ["A passes"],
        },
        {
          id: "b",
          title: "Lane B",
          prompt: "Do B",
          allowedFiles: ["b.ts"],
          acceptanceCriteria: ["B passes"],
        },
      ],
      stageModels: {
        design: { engine: "claude", model: "claude-sonnet-4-6", reasoningEffort: "medium" },
        tdd: { engine: "codex", model: "gpt-5", reasoningEffort: "high" },
      },
    };

    const first = compileModularLanesWorkflow(spec);
    const second = compileModularLanesWorkflow(spec);
    expect(first).toEqual(second);
  });

  it("supports mixed fluid parallel + fixed design/tdd/review expanding 3 runtime lanes into 7 execution units converging into Astra 6.3 review", () => {
    const spec: ModularLanesWorkflowSpec = {
      name: "Mixed Fluid+Fixed Pipeline",
      goal: "Ship three independent modules with fixed per-stage models",
      parallelNodeMode: "fluid",
      modules: ["parallel", "design", "tdd", "review"],
      lanes: [
        {
          id: "auth",
          title: "Auth",
          prompt: "Implement OAuth flow",
          allowedFiles: ["src/auth.ts"],
          acceptanceCriteria: ["auth tests green"],
        },
        {
          id: "billing",
          title: "Billing",
          prompt: "Implement billing webhook",
          allowedFiles: ["src/billing.ts"],
          acceptanceCriteria: ["billing tests green"],
        },
        {
          id: "sync",
          title: "Sync",
          prompt: "Implement offline sync",
          allowedFiles: ["src/sync.ts"],
          acceptanceCriteria: ["sync tests green"],
        },
      ],
      stageModels: {
        design: {
          nodeMode: "fixed",
          engine: "claude",
          model: "claude-opus-5-5",
          reasoningEffort: "medium",
        },
        tdd: {
          nodeMode: "fixed",
          engine: "gemini",
          model: "gemini-4-neon",
          reasoningEffort: "medium",
        },
        review: {
          nodeMode: "fixed",
          engine: "codex",
          model: "gpt-6.3-astra",
          reasoningEffort: "high",
        },
      },
      stageStrategy: {
        design: "arch",
        tdd: "tdd",
        review: "independent",
      },
    };

    const compiled = compileModularLanesWorkflow(spec);

    expect(compiled.parallelNodeMode).toBe("fluid");
    expect(compiled.laneIds).toEqual(["auth", "billing", "sync"]);
    expect(compiled.nodes.map((n) => n.type)).toEqual(["trigger", "parallel", "parallel", "agent"]);

    const designNode = compiled.nodes[1]!;
    const tddNode = compiled.nodes[2]!;
    const reviewNode = compiled.nodes[3]!;
    const designCfg = designNode.config as ModularNodeConfig;
    const tddCfg = tddNode.config as ModularNodeConfig;
    const reviewCfg = reviewNode.config as ModularNodeConfig;

    const designBranches = (designCfg.branches ?? []) as ModularLaneBranch[];
    const tddBranches = (tddCfg.branches ?? []) as ModularLaneBranch[];

    // 3 design branches + 3 tdd branches + 1 review node = 7 logical execution nodes
    expect(designBranches).toHaveLength(3);
    expect(tddBranches).toHaveLength(3);
    const totalLogicalNodes = designBranches.length + tddBranches.length + 1;
    expect(totalLogicalNodes).toBe(7);

    // Fixed design stage preserves Opus 5.5 (medium) across all 3 fluidly expanded lanes
    expect(designCfg.parallelNodeMode).toBe("fluid");
    expect(designCfg.nodeMode).toBe("fixed");
    expect(designCfg.dynamicByAi).toBeUndefined();
    expect(designCfg.stageStrategy).toBe("arch");
    for (const br of designBranches) {
      expect(br.nodeMode).toBe("fixed");
      expect(br.dynamicByAi).toBeUndefined();
      expect(br.engine).toBe("claude");
      expect(br.model).toBe("claude-opus-5-5");
      expect(br.reasoningEffort).toBe("medium");
    }

    // Fixed tdd stage preserves Neon (medium) and chains each lane from design
    expect(tddCfg.parallelNodeMode).toBe("fluid");
    expect(tddCfg.nodeMode).toBe("fixed");
    expect(tddCfg.dynamicByAi).toBeUndefined();
    expect(tddCfg.stageStrategy).toBe("tdd");
    for (const br of tddBranches) {
      expect(br.nodeMode).toBe("fixed");
      expect(br.dynamicByAi).toBeUndefined();
      expect(br.engine).toBe("gemini");
      expect(br.model).toBe("gemini-4-neon");
      expect(br.reasoningEffort).toBe("medium");
      expect(br.instruction).toContain(`{{lane:${br.laneId}.prev}}`);
    }

    // All 3 lanes converge into the single fixed Astra 6.3 (high) review node
    expect(compiled.edges.map((e) => [e.from, e.to])).toEqual([
      [compiled.nodes[0]!.id, designNode.id],
      [designNode.id, tddNode.id],
      [tddNode.id, reviewNode.id],
    ]);
    expect(reviewCfg.nodeMode).toBe("fixed");
    expect(reviewCfg.dynamicByAi).toBeUndefined();
    expect(reviewCfg.engine).toBe("codex");
    expect(reviewCfg.model).toBe("gpt-6.3-astra");
    expect(reviewCfg.reasoningEffort).toBe("high");
    expect(reviewCfg.instruction).toContain("auth");
    expect(reviewCfg.instruction).toContain("billing");
    expect(reviewCfg.instruction).toContain("sync");
  });

  it("marks fluid inner stages as dynamicByAi while preserving fixed sibling stages and fixed parallel per-lane overrides", () => {
    // 1. workflowKind: "fluid" with one fixed inner stage + one fluid inner stage
    const fluidCompiled = compileModularLanesWorkflow({
      workflowKind: "fluid",
      modules: ["parallel", "design", "tdd", "review"],
      lanes: [
        { id: "a", title: "Lane A", prompt: "Do A", model: "should-not-override-fluid-template" },
        { id: "b", title: "Lane B", prompt: "Do B" },
      ],
      stageModels: {
        design: { nodeMode: "fixed", model: "claude-opus-5-5", reasoningEffort: "medium" },
        tdd: { nodeMode: "fluid" },
        review: { nodeMode: "fluid" },
      },
    });

    const fluidDesignCfg = fluidCompiled.nodes[1]!.config as ModularNodeConfig;
    const fluidTddCfg = fluidCompiled.nodes[2]!.config as ModularNodeConfig;
    const fluidReviewCfg = fluidCompiled.nodes[3]!.config as ModularNodeConfig;

    expect(fluidDesignCfg.nodeMode).toBe("fixed");
    expect(fluidDesignCfg.dynamicByAi).toBeUndefined();
    for (const br of (fluidDesignCfg.branches ?? []) as ModularLaneBranch[]) {
      expect(br.model).toBe("claude-opus-5-5");
      expect(br.nodeMode).toBe("fixed");
      expect(br.dynamicByAi).toBeUndefined();
    }

    expect(fluidTddCfg.nodeMode).toBe("fluid");
    expect(fluidTddCfg.dynamicByAi).toBe(true);
    for (const br of (fluidTddCfg.branches ?? []) as ModularLaneBranch[]) {
      expect(br.nodeMode).toBe("fluid");
      expect(br.dynamicByAi).toBe(true);
      expect(br.model).toBeUndefined();
    }

    expect(fluidReviewCfg.nodeMode).toBe("fluid");
    expect(fluidReviewCfg.dynamicByAi).toBe(true);

    // 2. Fixed parallel preserves explicit per-lane model/bot overrides (3-model blind selection)
    const fixedBlind = compileModularLanesWorkflow({
      parallelNodeMode: "fixed",
      fixedLaneCount: 3,
      modules: ["parallel", "design", "review"],
      lanes: [
        {
          id: "m1",
          title: "Candidate Opus",
          prompt: "Design architecture",
          botId: "bot_opus",
          engine: "claude",
          model: "claude-opus-5-5",
          reasoningEffort: "high",
        },
        {
          id: "m2",
          title: "Candidate Neon",
          prompt: "Design architecture",
          botId: "bot_neon",
          engine: "gemini",
          model: "gemini-4-neon",
          reasoningEffort: "medium",
        },
        {
          id: "m3",
          title: "Candidate Astra",
          prompt: "Design architecture",
          botId: "bot_astra",
          engine: "codex",
          model: "gpt-6.3-astra",
          reasoningEffort: "high",
        },
      ],
      stageStrategy: {
        fork: "blind",
        review: "ai_blind",
      },
    });

    const blindCfg = fixedBlind.nodes[1]!.config as ModularNodeConfig;
    const blindBranches = (blindCfg.branches ?? []) as ModularLaneBranch[];
    expect(blindCfg.parallelNodeMode).toBe("fixed");
    expect(blindCfg.dispatchCategory).toBe("blind");
    expect(blindBranches.map((b) => ({ botId: b.botId, engine: b.engine, model: b.model, reasoningEffort: b.reasoningEffort }))).toEqual([
      { botId: "bot_opus", engine: "claude", model: "claude-opus-5-5", reasoningEffort: "high" },
      { botId: "bot_neon", engine: "gemini", model: "gemini-4-neon", reasoningEffort: "medium" },
      { botId: "bot_astra", engine: "codex", model: "gpt-6.3-astra", reasoningEffort: "high" },
    ]);
  });
});

describe("W5E: Modular lanes workflow integration", () => {
  let tmpDir: string;
  let workspaceDir: string;
  let store: ThreePaceStore;
  let prevTestMode: string | undefined;

  beforeEach(() => {
    prevTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w5e-"));
    workspaceDir = path.join(tmpDir, "repo");
    fs.mkdirSync(workspaceDir, { recursive: true });
    store = new ThreePaceStore(path.join(tmpDir, "data"));
  });

  afterEach(() => {
    if (prevTestMode === undefined) {
      delete process.env.THREE_PACE_TEST_MODE;
    } else {
      process.env.THREE_PACE_TEST_MODE = prevTestMode;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("createWorkflowNet & updateWorkflowNet expand envelope and preserve sanitized modular metadata", () => {
    const { projectId } = seedWorkspace(store, workspaceDir);
    const envelope: ModularLanesEnvelope = {
      kind: MODULAR_LANES_ENVELOPE_KIND,
      spec: {
        name: "W5E Persisted Modular Net",
        modules: ["parallel", "design", "tdd", "review"],
        lanes: [
          {
            id: "a",
            title: "Lane A",
            prompt: "Build A",
            allowedFiles: ["packages/a.ts"],
            acceptanceCriteria: ["a passes"],
          },
          {
            id: "b",
            title: "Lane B",
            prompt: "Build B",
            allowedFiles: ["packages/b.ts"],
            acceptanceCriteria: ["b passes"],
          },
        ],
        stageModels: {
          tdd: {
            botId: "bot_w5e_codex",
            engine: "codex",
            model: "gpt-5",
            reasoningEffort: "high",
          },
        },
      },
    };

    const created = createWorkflowNet(store, {
      name: "W5E Persisted Modular Net",
      projectId,
      nodes: envelope as unknown as WorkflowNetNode[],
      edges: [],
    });

    expect(created.ok).toBe(true);
    expect(created.net).toBeDefined();
    const net = created.net!;
    const designCfg = net.nodes[1]!.config as Record<string, unknown>;
    const tddCfg = net.nodes[2]!.config as Record<string, unknown>;
    const tddBranches = (tddCfg.branches ?? []) as Array<Record<string, unknown>>;

    expect(designCfg.readOnly).toBe(true);
    expect(designCfg.permissionMode).toBe("read_only");
    expect(tddCfg.readOnly).toBe(false);
    expect(tddCfg.permissionMode).toBe("general");
    expect(tddBranches[0]!.laneId).toBe("a");
    expect(tddBranches[0]!.engine).toBe("codex");
    expect(tddBranches[0]!.reasoningEffort).toBe("high");
    expect(tddBranches[0]!.allowedFiles).toEqual(["packages/a.ts"]);

    // Also verify updateWorkflowNet expands an envelope cleanly
    const updated = updateWorkflowNet(store, net.id, {
      nodes: envelope as unknown as WorkflowNetNode[],
      edges: [],
    });
    expect(updated.ok).toBe(true);
    expect(updated.net!.nodes).toHaveLength(net.nodes.length);
  });

  it("startEphemeralWorkflowNetRun executes stages, chains lane outputs, passes engine/access, and stops at approval gate", async () => {
    const { threadId, projectId, botCodex } = seedWorkspace(store, workspaceDir);
    const envelope: ModularLanesEnvelope = {
      kind: MODULAR_LANES_ENVELOPE_KIND,
      spec: {
        name: "W5E Ephemeral Run",
        goal: "Deliver modular lanes feature",
        modules: ["parallel", "design", "tdd", "review", "approval"],
        lanes: [
          {
            id: "a",
            title: "Lane A",
            prompt: "Work on module A",
            allowedFiles: ["src/a.ts"],
            acceptanceCriteria: ["A green"],
          },
          {
            id: "b",
            title: "Lane B",
            prompt: "Work on module B",
            allowedFiles: ["src/b.ts"],
            acceptanceCriteria: ["B green"],
          },
        ],
        stageModels: {
          tdd: {
            botId: botCodex.id,
            engine: "codex",
            model: "gpt-5",
            reasoningEffort: "high",
          },
        },
      },
    };

    const calls: Array<{
      order: number;
      nodeId: string;
      stage: string;
      branchId?: string;
      readOnly: boolean;
      permissionMode: "general" | "read_only";
      engine?: string | null;
      reasoningEffort?: "low" | "medium" | "high" | null;
      allowedFiles?: string[];
      prompt: string;
    }> = [];

    const res = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "W5E Ephemeral Run",
        threadId,
        projectId,
        nodes: envelope as unknown as WorkflowNetNode[],
        edges: [],
      },
      {
        threadId,
        executeAgentNode: async (ctx: WorkflowNetAgentExecContext) => {
          const cfg = ctx.node.config as Record<string, unknown>;
          const stage = String(cfg.modularStage ?? ctx.node.type);
          const branchId = ctx.branch?.id;
          calls.push({
            order: calls.length,
            nodeId: ctx.node.id,
            stage,
            branchId,
            readOnly: ctx.readOnly,
            permissionMode: ctx.permissionMode,
            engine: ctx.engine,
            reasoningEffort: ctx.reasoningEffort,
            allowedFiles: ctx.allowedFiles,
            prompt: ctx.prompt,
          });
          if (stage === "design" && branchId === "lane_a") {
            return { output: "DESIGN_OUTPUT_UNIQUE_LANE_A" };
          }
          if (stage === "design" && branchId === "lane_b") {
            return { output: "DESIGN_OUTPUT_UNIQUE_LANE_B" };
          }
          if (stage === "review") {
            return { output: "终审通过：所有分路验收标准均已满足。" };
          }
          return { output: `DONE_${stage}_${branchId ?? "global"}` };
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.run).toBeDefined();

    // 2 lanes * 2 lane stages + 1 global review = 5 calls
    expect(calls).toHaveLength(5);

    const designCalls = calls.filter((c) => c.stage === "design");
    const tddCalls = calls.filter((c) => c.stage === "tdd");
    const reviewCalls = calls.filter((c) => c.stage === "review");

    expect(designCalls).toHaveLength(2);
    expect(tddCalls).toHaveLength(2);
    expect(reviewCalls).toHaveLength(1);

    for (const c of designCalls) {
      expect(c.readOnly).toBe(true);
      expect(c.permissionMode).toBe("read_only");
    }

    for (const c of tddCalls) {
      expect(c.readOnly).toBe(false);
      expect(c.permissionMode).toBe("general");
      expect(c.engine).toBe("codex");
      expect(c.reasoningEffort).toBe("high");
    }

    const reviewCall = reviewCalls[0]!;
    const maxLaneOrder = Math.max(...[...designCalls, ...tddCalls].map((c) => c.order));
    expect(reviewCall.order).toBeGreaterThan(maxLaneOrder);

    const tddLaneA = tddCalls.find((c) => c.branchId === "lane_a")!;
    expect(tddLaneA.prompt).toContain("DESIGN_OUTPUT_UNIQUE_LANE_A");
    expect(tddLaneA.prompt).not.toContain("DESIGN_OUTPUT_UNIQUE_LANE_B");
    expect(tddLaneA.allowedFiles).toEqual(["src/a.ts"]);

    expect(res.run!.status).toBe("waiting_gate");
  });

  it("returns 400 for malformed modular_lanes_v1 envelopes", async () => {
    const { threadId } = seedWorkspace(store, workspaceDir);
    const badEnvelope = {
      kind: MODULAR_LANES_ENVELOPE_KIND,
      spec: {
        modules: ["parallel", "review"],
        lanes: [{ title: "Only", prompt: "Missing inner stage" }],
      },
    };

    const createRes = createWorkflowNet(store, {
      name: "Bad Net",
      nodes: badEnvelope as unknown as WorkflowNetNode[],
      edges: [],
    });
    expect(createRes.ok).toBe(false);
    expect(createRes.status).toBe(400);

    const ephRes = await startEphemeralWorkflowNetRun(store, {
      name: "Bad Ephemeral",
      threadId,
      nodes: badEnvelope as unknown as WorkflowNetNode[],
      edges: [],
    });
    expect(ephRes.ok).toBe(false);
    expect(ephRes.status).toBe(400);
  });

  it("resolveOrCreateDynamicWorkflowNet supports modularLanes with precedence over dynamicBlocks", () => {
    const { threadId, projectId } = seedWorkspace(store, workspaceDir);
    const res = resolveOrCreateDynamicWorkflowNet(store, {
      threadId,
      projectId,
      modularLanes: {
        name: "Dynamic Modular Flow",
        modules: ["parallel", "design", "implement", "review"],
        lanes: [
          { id: "ui", title: "UI", prompt: "Build UI" },
          { id: "api", title: "API", prompt: "Build API" },
        ],
      },
      dynamicBlocks: [{ blockKind: "execute", label: "Should be ignored" }],
    });

    expect(res.ok).toBe(true);
    expect(res.net).toBeDefined();
    expect(res.net!.name).toBe("Dynamic Modular Flow");
    expect(res.net!.nodes.map((n) => n.type)).toEqual([
      "trigger",
      "parallel",
      "parallel",
      "agent",
    ]);
  });

  it("P1-15: sanitizes non-ASCII (设计) and dotted (api.v2) lane IDs with deterministic suffixing and clean {{lane:*.prev}} interpolation", async () => {
    const { threadId, projectId } = seedWorkspace(store, workspaceDir);
    const spec: ModularLanesWorkflowSpec = {
      name: "P1-15 Non-ASCII & Dotted Lanes",
      modules: ["parallel", "design", "tdd", "review"],
      lanes: [
        { id: "设计", title: "前端设计", prompt: "完成前端设计" },
        { id: "api.v2", title: "API v2", prompt: "实现 API v2" },
        { id: "api/v2", title: "API v2 补充", prompt: "实现 API v2 补充" },
      ],
    };

    const compiled = compileModularLanesWorkflow(spec);
    expect(compiled.laneIds).toEqual(["lane_1", "api_v2", "api_v2_2"]);
    for (const laneId of compiled.laneIds) {
      expect(laneId).toMatch(/^[a-zA-Z0-9_-]+$/);
    }

    const tddPromptsByBranch: Record<string, string> = {};
    const envelope: ModularLanesEnvelope = {
      kind: MODULAR_LANES_ENVELOPE_KIND,
      spec,
    };

    const res = await startEphemeralWorkflowNetRun(
      store,
      {
        name: spec.name,
        threadId,
        projectId,
        nodes: envelope as unknown as WorkflowNetNode[],
        edges: [],
      },
      {
        threadId,
        executeAgentNode: async (ctx: WorkflowNetAgentExecContext) => {
          const stage = String((ctx.node.config as Record<string, unknown>).modularStage ?? ctx.node.type);
          const branchId = ctx.branch?.id ?? "global";
          if (stage === "design") {
            return { output: `DESIGN_OUT_${branchId}` };
          }
          if (stage === "tdd") {
            tddPromptsByBranch[branchId] = ctx.prompt;
            return { output: `TDD_OUT_${branchId}` };
          }
          return { output: "REVIEW_OK" };
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(tddPromptsByBranch["lane_lane_1"]).toContain("DESIGN_OUT_lane_lane_1");
    expect(tddPromptsByBranch["lane_api_v2"]).toContain("DESIGN_OUT_lane_api_v2");
    expect(tddPromptsByBranch["lane_api_v2_2"]).toContain("DESIGN_OUT_lane_api_v2_2");
    for (const prompt of Object.values(tddPromptsByBranch)) {
      expect(prompt).not.toMatch(/\{\{lane:[^}]+\}\}/);
    }
  });

  it("P1-16 & P1-18: preserves engine, reasoningEffort, allowedFiles (injected into prompt) and hydrates non-parallel multi-lane modularSourceSpec", async () => {
    const { threadId, projectId, botCodex } = seedWorkspace(store, workspaceDir);
    const envelope: ModularLanesEnvelope = {
      kind: MODULAR_LANES_ENVELOPE_KIND,
      spec: {
        name: "P1-16 Non-Parallel Multi-Lane",
        goal: "Ship scoped changes safely",
        modules: ["design", "implement", "review"],
        lanes: [
          {
            id: "core",
            title: "Core",
            prompt: "Update core runtime",
            allowedFiles: ["packages/server/src/runtime/workflow-net.ts"],
            acceptanceCriteria: ["unit tests green"],
          },
          {
            id: "ui",
            title: "UI",
            prompt: "Update composer UI",
            allowedFiles: ["packages/desktop/src/views/messages/ModularWorkflowComposer.tsx"],
            acceptanceCriteria: ["typecheck clean"],
          },
        ],
        stageModels: {
          implement: {
            botId: botCodex.id,
            engine: "codex",
            model: "gpt-5",
            reasoningEffort: "high",
          },
        },
      },
    };

    const created = createWorkflowNet(store, {
      name: "P1-16 Non-Parallel Multi-Lane",
      projectId,
      nodes: envelope as unknown as WorkflowNetNode[],
      edges: [],
    });
    expect(created.ok).toBe(true);
    const persisted = created.net!;

    // P1-18: Reopening non-parallel multi-lane workflow must hydrate BOTH lanes and their allowedFiles/acceptanceCriteria
    const hydrated = modularValueFromNet(persisted);
    expect(hydrated).not.toBeNull();
    expect(hydrated!.modules).toEqual(["design", "implement", "review"]);
    expect(hydrated!.lanes).toHaveLength(2);
    expect(hydrated!.lanes[0]!.allowedFiles).toEqual(["packages/server/src/runtime/workflow-net.ts"]);
    expect(hydrated!.lanes[1]!.allowedFiles).toEqual([
      "packages/desktop/src/views/messages/ModularWorkflowComposer.tsx",
    ]);
    expect(hydrated!.lanes[0]!.acceptanceCriteria).toEqual(["unit tests green"]);
    expect(hydrated!.lanes[1]!.acceptanceCriteria).toEqual(["typecheck clean"]);

    // P1-16: Running the non-parallel workflow preserves engine, reasoningEffort, allowedFiles and injects scope into prompt
    const implCalls: WorkflowNetAgentExecContext[] = [];
    const runRes = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "P1-16 Run",
        threadId,
        projectId,
        nodes: envelope as unknown as WorkflowNetNode[],
        edges: [],
      },
      {
        threadId,
        executeAgentNode: async (ctx: WorkflowNetAgentExecContext) => {
          const stage = String((ctx.node.config as Record<string, unknown>).modularStage ?? ctx.node.type);
          if (stage === "implement") {
            implCalls.push(ctx);
          }
          return { output: `OK_${stage}` };
        },
      },
    );

    expect(runRes.ok).toBe(true);
    expect(implCalls).toHaveLength(1);
    const implCtx = implCalls[0]!;
    expect(implCtx.engine).toBe("codex");
    expect(implCtx.reasoningEffort).toBe("high");
    expect(implCtx.allowedFiles).toEqual([
      "packages/server/src/runtime/workflow-net.ts",
      "packages/desktop/src/views/messages/ModularWorkflowComposer.tsx",
    ]);
    expect(implCtx.prompt).toContain("[允许修改的文件范围 / Allowed Files Scope]");
    expect(implCtx.prompt).toContain("packages/server/src/runtime/workflow-net.ts");
    expect(implCtx.prompt).toContain("packages/desktop/src/views/messages/ModularWorkflowComposer.tsx");
  });

  it("P0-05 & P1-17: 1-sentence read-only + approval graph is NOT overwritten by default modular template and can stay transient", () => {
    const { threadId, projectId } = seedWorkspace(store, workspaceDir);
    const beforeCount = listWorkflowNets(store).length;

    const generated = generateWorkflowNetFromPrompt(store, {
      prompt: "只读分析并交给我审批",
      threadId,
      projectId,
      persist: false,
    });
    expect(generated.ok).toBe(true);
    expect(generated.net).toBeDefined();
    // P1-17: transient draft generation does NOT immediately persist a permanent workflow record
    expect(listWorkflowNets(store)).toHaveLength(beforeCount);

    const genNet = generated.net!;
    expect(genNet.nodes.map((n) => n.type)).toEqual(["trigger", "agent", "gate"]);
    const agentCfg = genNet.nodes[1]!.config as Record<string, unknown>;
    expect(agentCfg.access).toBe("read");
    expect(agentCfg.readOnly).toBe(true);
    const gateCfg = genNet.nodes[2]!.config as Record<string, unknown>;
    expect(gateCfg.approverKind).toBe("requester");
    expect(gateCfg.requireApproval).toBe(true);
    expect(genNet.edges.map((e) => [e.from, e.to])).toEqual([
      [genNet.nodes[0]!.id, genNet.nodes[1]!.id],
      [genNet.nodes[1]!.id, genNet.nodes[2]!.id],
    ]);

    // P0-05: modularValueFromNet MUST return null so WorkflowBlockStudioModal switches to block/graph mode
    // instead of substituting the default parallel -> design -> tdd -> review template.
    expect(modularValueFromNet(genNet)).toBeNull();
  });

  it("BUG 1: parallel workflow branches NEVER dispatch to remote peer bots and reject remote-dispatch placeholder output", async () => {
    const { botLead, groupId, threadId, projectId } = seedWorkspace(store, workspaceDir);
    const remoteLuna: Bot = {
      ...makeBot("bot_remote_luna", "Luna"),
      ownerId: "friend_peer_luna",
      ownerName: "PeerUser",
      isRemoteFriendBot: true,
    };
    const remotePeerByOwnerOnly: Bot = {
      ...makeBot("bot_remote_peer", "PeerBot"),
      ownerId: "friend_peer_other",
      ownerName: "OtherPeer",
    };

    store.mutate("seed_remote_bots", (snap) => {
      // Put remoteLuna FIRST in snap.bots and group.memberBotIds to catch blind [0] fallbacks
      snap.bots.unshift(remoteLuna, remotePeerByOwnerOnly);
      const grp = snap.groups.find((g) => g.id === groupId);
      if (grp) {
        grp.memberBotIds = [remoteLuna.id, remotePeerByOwnerOnly.id, botLead.id];
      }
    });

    const dispatchedCalls: WorkflowNetAgentExecContext[] = [];
    const runRes = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "No Remote Dispatch Parallel Test",
        threadId,
        projectId,
        initiatorBotId: botLead.id,
        nodes: [
          { id: "n_trigger", type: "trigger", label: "Trigger", x: 0, y: 0, config: { triggerKind: "manual" } },
          {
            id: "n_parallel",
            type: "parallel",
            label: "Parallel Lanes",
            x: 200,
            y: 0,
            config: {
              branches: [
                {
                  id: "br_1",
                  label: "Branch 1 (points to remote Luna)",
                  botId: remoteLuna.id,
                  botName: remoteLuna.name,
                  instruction: "Implement feature 1",
                  model: "gpt-5.3-codex",
                  reasoningEffort: "high",
                } as unknown as { id: string; label: string; botId?: string; botName?: string; instruction?: string },
                {
                  id: "br_2",
                  label: "Branch 2 (points to peer owner bot)",
                  botId: remotePeerByOwnerOnly.id,
                  botName: remotePeerByOwnerOnly.name,
                  instruction: "Implement feature 2",
                  model: "claude-opus-4-6",
                } as unknown as { id: string; label: string; botId?: string; botName?: string; instruction?: string },
                {
                  id: "br_3",
                  label: "Branch 3 (unassigned local ephemeral)",
                  instruction: "Implement feature 3",
                },
              ],
            },
          },
        ],
        edges: [{ id: "e_1", from: "n_trigger", to: "n_parallel" }],
      },
      {
        threadId,
        initiatorBotId: botLead.id,
        executeAgentNode: async (ctx: WorkflowNetAgentExecContext) => {
          dispatchedCalls.push(ctx);
          return { output: `LOCAL_OK_${ctx.branch?.id}`, botName: ctx.botName ?? botLead.name };
        },
      },
    );

    expect(runRes.ok).toBe(true);
    expect(runRes.run?.status).toBe("completed");
    expect(dispatchedCalls).toHaveLength(3);
    for (const call of dispatchedCalls) {
      expect(call.botId).toBe(botLead.id);
      expect(call.botId).not.toBe(remoteLuna.id);
      expect(call.botId).not.toBe(remotePeerByOwnerOnly.id);
      expect(call.botName).toBe(botLead.name);
    }
    expect(dispatchedCalls.find((c) => c.branch?.id === "br_1")?.model).toBe("gpt-5.3-codex");
    expect(dispatchedCalls.find((c) => c.branch?.id === "br_1")?.reasoningEffort).toBe("high");
    expect(dispatchedCalls.find((c) => c.branch?.id === "br_2")?.model).toBe("claude-opus-4-6");

    // Verify remote dispatch placeholder text is NEVER accepted as a completed branch output
    const placeholderRes = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "Reject Placeholder Output Test",
        threadId,
        projectId,
        initiatorBotId: botLead.id,
        nodes: [
          { id: "n_trigger", type: "trigger", label: "Trigger", x: 0, y: 0, config: { triggerKind: "manual" } },
          {
            id: "n_parallel",
            type: "parallel",
            label: "Parallel Placeholder",
            x: 200,
            y: 0,
            config: {
              branches: [
                { id: "br_p1", label: "Branch P1", instruction: "Task 1" },
              ],
            },
          },
        ],
        edges: [{ id: "e_1", from: "n_trigger", to: "n_parallel" }],
      },
      {
        threadId,
        initiatorBotId: botLead.id,
        executeAgentNode: async () => ({
          output: "已派单给 @Luna，等待对方接单执行",
        }),
      },
    );

    expect(placeholderRes.run?.status).toBe("failed");
    expect(placeholderRes.run?.outputs?.["__branchStatus:n_parallel:br_p1"]).toBe("failed");
    expect(placeholderRes.run?.nodeStates?.n_parallel?.status).toBe("failed");
  });

  it("BUG 2: approval_gate action_card sender strictly uses run.initiatorBotId, never memberBotIds[0]", async () => {
    const { botLead, botCodex, groupId, threadId, projectId } = seedWorkspace(store, workspaceDir);
    const remoteLuna: Bot = {
      ...makeBot("bot_gate_luna", "Luna"),
      ownerId: "friend_luna",
      ownerName: "LunaOwner",
      isRemoteFriendBot: true,
    };

    store.mutate("seed_gate_group_order", (snap) => {
      snap.bots.unshift(remoteLuna);
      const grp = snap.groups.find((g) => g.id === groupId);
      if (grp) {
        // Put Luna first, botLead second, botCodex (Juno) third
        grp.memberBotIds = [remoteLuna.id, botLead.id, botCodex.id];
      }
    });

    const gateRunRes = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "Approval Sender Attribution Test",
        threadId,
        projectId,
        initiatorBotId: botCodex.id,
        nodes: [
          { id: "n_trigger", type: "trigger", label: "Trigger", x: 0, y: 0, config: { triggerKind: "manual" } },
          { id: "n_gate", type: "gate", label: "人工审批", x: 200, y: 0, config: { approverKind: "requester", requireApproval: true } },
        ],
        edges: [{ id: "e_1", from: "n_trigger", to: "n_gate" }],
      },
      {
        threadId,
        initiatorBotId: botCodex.id,
      },
    );

    expect(gateRunRes.ok).toBe(true);
    expect(gateRunRes.run?.status).toBe("waiting_gate");
    const cardId = gateRunRes.run?.pendingGateCardId;
    expect(cardId).toBeTruthy();

    const snap = store.getSnapshot();
    const cardMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.actionCard?.id === cardId);
    expect(cardMsg).toBeDefined();
    expect(cardMsg?.kind).toBe("action_card");
    expect(cardMsg?.senderBotId).toBe(botCodex.id);
    expect(cardMsg?.senderName).toBe(botCodex.name);
    expect(cardMsg?.actionCard?.botId).toBe(botCodex.id);
    expect(cardMsg?.actionCard?.botName).toBe(botCodex.name);
    expect(cardMsg?.senderBotId).not.toBe(remoteLuna.id);
    expect(cardMsg?.senderBotId).not.toBe(botLead.id);
  });

  it("MCP tools: update_workflow_net and delete_workflow_net work via invokeRegisteredTool by netId and netName", () => {
    const { botLead, threadId, projectId } = seedWorkspace(store, workspaceDir);
    const created = createWorkflowNet(store, {
      name: "Saved Net Alpha",
      description: "Initial description",
      threadId,
      projectId,
      nodes: [
        { id: "n_trigger", type: "trigger", label: "Trigger", x: 0, y: 0, config: { triggerKind: "manual" } },
        { id: "n_agent", type: "agent", label: "Step 1", x: 200, y: 0, config: { instruction: "Do step 1" } },
      ],
      edges: [{ id: "e_1", from: "n_trigger", to: "n_agent" }],
    });
    expect(created.ok).toBe(true);
    const netId = created.net!.id;

    // 1. Update by netId (name, description, and modular stages via modules)
    const updateByIdRes = invokeRegisteredTool(store, {
      tool: "update_workflow_net",
      botId: botLead.id,
      callerUserId: botLead.ownerId,
      threadId,
      projectId,
      args: {
        netId,
        name: "Saved Net Beta",
        description: "Updated via MCP tool",
        modules: ["parallel", "design", "review", "approval"],
        lanes: [
          { id: "a", title: "Lane A", prompt: "Build A" },
          { id: "b", title: "Lane B", prompt: "Build B" },
        ],
      },
    });
    expect(updateByIdRes.ok).toBe(true);
    expect(updateByIdRes.status).toBe("executed");
    const updatedNet = (updateByIdRes.data as { net?: { id: string; name: string; description?: string; nodes: WorkflowNetNode[] } })?.net;
    expect(updatedNet?.id).toBe(netId);
    expect(updatedNet?.name).toBe("Saved Net Beta");
    expect(updatedNet?.description).toBe("Updated via MCP tool");
    expect(updatedNet?.nodes.map((n) => n.type)).toEqual(["trigger", "parallel", "agent", "gate"]);

    // 2. Update by netName
    const updateByNameRes = invokeRegisteredTool(store, {
      tool: "update_workflow_net",
      botId: botLead.id,
      callerUserId: botLead.ownerId,
      threadId,
      projectId,
      args: {
        netName: "Saved Net Beta",
        description: "Updated by name",
      },
    });
    expect(updateByNameRes.ok).toBe(true);
    expect((updateByNameRes.data as { net?: { description?: string } })?.net?.description).toBe("Updated by name");

    // 3. Delete by netName
    const deleteByNameRes = invokeRegisteredTool(store, {
      tool: "delete_workflow_net",
      botId: botLead.id,
      callerUserId: botLead.ownerId,
      threadId,
      projectId,
      args: {
        netName: "Saved Net Beta",
      },
    });
    expect(deleteByNameRes.ok).toBe(true);
    expect(deleteByNameRes.status).toBe("executed");
    expect((deleteByNameRes.data as { deletedId?: string })?.deletedId).toBe(netId);
    expect(listWorkflowNets(store).some((n) => n.id === netId)).toBe(false);
  });
});
