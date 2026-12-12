#!/usr/bin/env node
/**
 * Zero-dependency 3pace Collaboration MCP Server (stdio, JSON-RPC 2.0).
 * Bridges MCP tools to the local 3pace server's /api/internal/collab/* endpoints.
 */
import readline from "node:readline";

function readEnvOrFallback(key, fallback = "") {
  const val = process.env[key];
  if (!val || val === `$${key}` || val === `\${${key}}`) return fallback;
  return val;
}

const SERVER_URL = readEnvOrFallback("THREEPACE_SERVER_URL", "http://127.0.0.1:19300").replace(/\/+$/, "");
const DEFAULT_THREAD_ID = readEnvOrFallback("THREEPACE_THREAD_ID", "");
const DEFAULT_BOT_ID = readEnvOrFallback("THREEPACE_BOT_ID", "");
const DEFAULT_BOT_NAME = readEnvOrFallback("THREEPACE_BOT_NAME", "");
const MCP_SESSION_TOKEN = readEnvOrFallback("THREEPACE_MCP_SESSION_TOKEN", "");
const DISPATCH_SCOPE = readEnvOrFallback("THREEPACE_DISPATCH_SCOPE", "");
const TURN_READ_ONLY = readEnvOrFallback("THREE_PACE_TURN_READ_ONLY", "");

const DEPRECATED_HIDDEN_TOOLS = new Set([
  "propose_execution_plan",
]);

const READ_ONLY_BLOCKED_MCP_TOOLS = new Set([
  "compile_and_dispatch_workflow",
  "spawn_workers",
  "dispatch_parallel_tasks",
  "run_ephemeral_workflow",
  "start_task_loop",
  "create_workflow_net",
  "update_workflow_net",
  "delete_workflow_net",
  "run_workflow_net",
  "propose_execution_plan",
  "doc_apply_ops",
  "sheet_apply_ops",
  "board_apply_ops",
  "slide_apply_ops",
  "design_apply_ops",
  "media_apply_ops",
  "update_doc",
  "create_doc",
]);

const REAL_MEMBERS_ONLY_BLOCKED_TOOLS = new Set([
  "spawn_workers",
  "run_ephemeral_workflow",
  "create_workflow_net",
  "update_workflow_net",
  "delete_workflow_net",
  "run_workflow_net",
  "dispatch_parallel_tasks",
  "start_task_loop",
  "propose_workflow",
  "propose_execution_plan",
  "compile_and_dispatch_workflow",
  "coordinate_bots",
  "start_blind_review",
]);

const REAL_MEMBERS_ONLY_ERROR =
  "当前个人助理已开启「仅派发真实成员」模式，后台执行线程已关闭（0），禁止拉起 AI Worker 或执行工作流，请直接通过 list_rooms / post_to_room / contact_member 派单给真实成员。";

function isRealMembersOnlyActive() {
  return (
    DISPATCH_SCOPE === "real_members_only" ||
    readEnvOrFallback("THREEPACE_DISPATCH_SCOPE", "") === "real_members_only"
  );
}

function isTurnReadOnlyActive() {
  return (
    TURN_READ_ONLY === "1" ||
    readEnvOrFallback("THREE_PACE_TURN_READ_ONLY", "") === "1"
  );
}

function adaptLegacyExecutionPlanArgs(safeArgs) {
  const rawSteps = Array.isArray(safeArgs.steps) ? safeArgs.steps : [];
  const rawDispatches = Array.isArray(safeArgs.dispatches) ? safeArgs.dispatches : [];
  const mappedSteps = [];

  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (typeof item === "string") {
      const clean = item.trim();
      if (clean) {
        mappedSteps.push({
          title: clean.slice(0, 72),
          instruction: clean,
        });
      }
    } else if (item && typeof item === "object") {
      mappedSteps.push({ ...item });
    }
  }

  if (rawDispatches.length > 0) {
    if (mappedSteps.length === 0) {
      for (let i = 0; i < rawDispatches.length; i += 1) {
        const d = rawDispatches[i];
        if (!d || typeof d !== "object") continue;
        const botName = typeof d.botName === "string" && d.botName.trim() ? d.botName.trim() : "";
        const task = typeof d.task === "string" && d.task.trim() ? d.task.trim() : `步骤 ${i + 1}`;
        mappedSteps.push({
          title: botName ? `@${botName} · ${task.slice(0, 48)}` : task.slice(0, 64),
          instruction: task,
          ...(botName ? { targetBotName: botName, role: botName } : {}),
          ...(typeof d.model === "string" && d.model.trim() ? { model: d.model.trim() } : {}),
        });
      }
    } else if (mappedSteps.length === rawDispatches.length) {
      for (let i = 0; i < mappedSteps.length; i += 1) {
        const d = rawDispatches[i];
        if (!d || typeof d !== "object") continue;
        if (!mappedSteps[i].targetBotName && typeof d.botName === "string" && d.botName.trim()) {
          mappedSteps[i].targetBotName = d.botName.trim();
        }
        if (!mappedSteps[i].model && typeof d.model === "string" && d.model.trim()) {
          mappedSteps[i].model = d.model.trim();
        }
      }
    }
  }

  const title =
    typeof safeArgs.title === "string" && safeArgs.title.trim() ? safeArgs.title.trim() : "待开工工作流";
  const summary =
    typeof safeArgs.summary === "string" && safeArgs.summary.trim() ? safeArgs.summary.trim() : undefined;

  if (mappedSteps.length === 0) {
    mappedSteps.push({
      title,
      instruction: summary || title,
    });
  }

  const inferredMode =
    typeof safeArgs.mode === "string" && safeArgs.mode.trim()
      ? safeArgs.mode.trim()
      : rawDispatches.length > 1
        ? "multi_bot"
        : "solo";

  return {
    threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
    botId: safeArgs.botId || DEFAULT_BOT_ID,
    mode: inferredMode,
    title,
    ...(summary ? { summary } : {}),
    steps: mappedSteps,
  };
}

const SAFE_COLLAB_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const TOOLS = [
  {
    name: "list_bots",
    description:
      "List all fixed 3pace teammates (id, name, role, engine, model, busy, turnPhase, dmThreadId). Call this before delegating tasks so you pick real teammates.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "list_rooms",
    description:
      "List all 3pace group rooms (id, name, threadId, memberBotIds, memberNames).",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "coordinate_bots",
    description:
      "Delegate work to one or more real fixed teammates asynchronously. Returns assignment receipts immediately; finish your turn after calling this and results will automatically resume you.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        botIds: {
          type: "array",
          items: { type: "string" },
          description: "Target teammate bot IDs or names (self-assignment is automatically skipped).",
        },
        message: {
          type: "string",
          description: "Clear, actionable task instructions for the target teammate(s).",
        },
        groupId: {
          type: "string",
          description: "Optional target group/room ID or name to post the handoff into.",
        },
        parentThreadId: {
          type: "string",
          description: "Optional parent thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        fromBotId: {
          type: "string",
          description: "Optional delegating bot ID (defaults to THREEPACE_BOT_ID).",
        },
        target: {
          type: "string",
          enum: ["front", "worker"],
          description:
            "Optional agent-to-agent routing target: 'front' for fast read-only consultation without blocking the target bot's worker; 'worker' for background execution respecting their single-thread queue.",
        },
      },
      required: ["botIds", "message"],
    },
  },
  {
    name: "assignment_status",
    description: "Check the status and result summary of delegated assignments.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        parentThreadId: {
          type: "string",
          description: "Filter by parent thread ID.",
        },
        id: {
          type: "string",
          description: "Filter by specific assignment ID.",
        },
      },
    },
  },
  {
    name: "post_to_room",
    description: "Post a message into a target 3pace room by group ID or room name.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        roomIdOrName: {
          type: "string",
          description: "Target room groupId, threadId, or display name.",
        },
        message: {
          type: "string",
          description: "Message text to post into the room.",
        },
        fromBotId: {
          type: "string",
          description: "Optional sender bot ID (defaults to THREEPACE_BOT_ID).",
        },
        target: {
          type: "string",
          enum: ["front", "worker"],
          description:
            "Optional agent-to-agent routing target: 'front' for fast read-only consult without blocking worker; 'worker' for background execution.",
        },
      },
      required: ["roomIdOrName", "message"],
    },
  },
  {
    name: "propose_execution_plan",
    description:
      "Propose a structured execution plan to the user as an approval ActionCard (「确认开工」) ONLY before real mutating work (editing files, running mutating shell commands, creating docs/slides, or dispatching teammates). NEVER call this for pure conversation, brainstorming, discussing concepts, Q&A, or outlining text in chat — just reply directly in plain text.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short title of the execution plan.",
        },
        summary: {
          type: "string",
          description: "Concise summary of the approach and expected outcome.",
        },
        steps: {
          type: "array",
          items: { type: "string" },
          description: "Ordered list of concrete execution steps.",
        },
        dispatches: {
          type: "array",
          items: {
            type: "object",
            properties: {
              botName: { type: "string" },
              model: { type: "string" },
              task: { type: "string" },
            },
            required: ["botName", "task"],
          },
          description: "Optional planned teammate dispatches.",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botId: {
          type: "string",
          description: "Optional proposing bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["title", "summary", "steps"],
    },
  },
  {
    name: "spawn_workers",
    description:
      "Spawn one or more ephemeral subagent workers to execute heavy coding, research, parallel, self-claim pool, or blind-race tasks concurrently without adding them to contacts/groups. Workers automatically receive distilled Project Memory and return their outputs to resume you. Pass `resumeSessionId` to continue a worker's exact CLI session for rework.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["parallel", "self_claim", "blind"],
          description: "Execution mode: 'parallel' (default), 'self_claim' (atomic task pool), or 'blind' (multi-model blind race).",
        },
        title: {
          type: "string",
          description: "Optional concise title for the Live Task Card.",
        },
        workers: {
          type: "array",
          items: {
            type: "object",
            properties: {
              role: {
                type: "string",
                description: "Short specialist role label (e.g. 'Backend Coder', 'Test Reviewer').",
              },
              engine: {
                type: "string",
                description: "Optional engine override ('claude' | 'codex' | 'gemini' | 'openai' | 'antigravity-acp').",
              },
              model: {
                type: "string",
                description: "Optional model override for this worker.",
              },
              effortLevel: {
                type: "string",
                enum: ["low", "medium", "high", "max"],
                description: "Optional thinking effort level for this worker.",
              },
              task: {
                type: "string",
                description: "Exact, self-contained task instruction for this worker (optional when mode='self_claim' and claimTasks is provided).",
              },
              resumeSessionId: {
                type: "string",
                description: "Optional previous workerSessionId to resume the exact same CLI session for rework.",
              },
            },
            required: ["role"],
          },
          description: "List of ephemeral workers to run concurrently.",
        },
        claimTasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Short task title." },
              prompt: { type: "string", description: "Detailed prompt for any worker that claims this task." },
            },
            required: ["title", "prompt"],
          },
          description: "Optional atomic task queue for mode='self_claim'.",
        },
        parentThreadId: {
          type: "string",
          description: "Optional parent thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        fromBotId: {
          type: "string",
          description: "Optional delegating bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["workers"],
    },
  },
  {
    name: "im_read_messages",
    description:
      "Read recent or searched messages from connected external IM plugins (telegram, feishu, lark, imessage).",
    inputSchema: {
      type: "object",
      properties: {
        pluginId: {
          type: "string",
          enum: ["telegram", "feishu", "lark", "imessage"],
          description: "Optional IM plugin ID. Omit to automatically use the first connected IM plugin.",
        },
        query: {
          type: "string",
          description: "Optional keyword filter to search message text, sender, or chat name.",
        },
        limit: {
          type: "integer",
          description: "Optional max number of messages to return (1-100, default 20).",
        },
      },
    },
  },
  {
    name: "schedule_wakeup",
    description:
      "Schedule a zero-token passive wakeup trigger (on_bot_complete, on_process_exit, on_file_change, or after_delay) that automatically wakes a subscriber bot with an instruction when the event occurs.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        triggerKind: {
          type: "string",
          enum: ["on_bot_complete", "on_process_exit", "on_file_change", "after_delay"],
          description: "Event type that fires the wakeup.",
        },
        instruction: {
          type: "string",
          description: "Actionable instruction delivered to the subscriber bot when triggered.",
        },
        subscriberBotId: {
          type: "string",
          description: "Bot ID or name to wake up (defaults to THREEPACE_BOT_ID).",
        },
        targetBotId: {
          type: "string",
          description: "Required for on_bot_complete: bot ID or name to wait on.",
        },
        targetProcessId: {
          type: "string",
          description: "Required for on_process_exit: background process ID to wait on.",
        },
        targetFilePath: {
          type: "string",
          description: "Required for on_file_change: absolute or workspace file path to watch.",
        },
        delaySeconds: {
          type: "number",
          description: "For after_delay: seconds to wait before firing.",
        },
        triggerAt: {
          type: "number",
          description: "For after_delay: target Unix epoch timestamp in ms.",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
      },
      required: ["triggerKind", "instruction"],
    },
  },
  {
    name: "save_memory",
    description:
      "Persist durable memory to SQLite/settings with automatic deduplication. Call this whenever the user asks you to remember a preference, rule, fact, or personal context.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["bot_general", "bot_private", "user_profile"],
          description: "bot_general (general skills/rules), bot_private (owner-only private context), or user_profile (user About Me).",
        },
        content: {
          type: "string",
          description: "Concise memory content to persist.",
        },
        action: {
          type: "string",
          enum: ["append", "replace"],
          description: "Whether to append (deduplicated, default) or replace existing memory.",
        },
        botId: {
          type: "string",
          description: "Optional target bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["scope", "content"],
    },
  },
  {
    name: "start_interview_card",
    description:
      "Pop a structured interactive alignment questionnaire card (<=5 critical human decision questions with options and recommended defaults) into the current thread before coding.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: "Short topic title for the design alignment interview.",
        },
        questions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              prompt: { type: "string" },
              options: { type: "array", items: { type: "string" } },
              multiSelect: { type: "boolean" },
              recommended: { type: "string" },
            },
            required: ["prompt", "options"],
          },
          description: "Up to 5 critical human decision questions with recommended defaults.",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botId: {
          type: "string",
          description: "Optional bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["topic"],
    },
  },
  {
    name: "commit_design_spec",
    description:
      "Persist a finalized Design Spec markdown document into 3pace Docs, post a concise spec card into the thread, and optionally auto-wake Turn 2 for execution.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Title of the Design Spec document.",
        },
        specMarkdown: {
          type: "string",
          description: "Full Markdown content of the Design Spec.",
        },
        projectId: {
          type: "string",
          description: "Optional project ID to attach the Spec document to.",
        },
        autoWakeExecution: {
          type: "boolean",
          description: "When true, automatically wakes Turn 2 execution referencing the committed Spec doc.",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botId: {
          type: "string",
          description: "Optional bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["specMarkdown"],
    },
  },
  {
    name: "create_workflow_net",
    description:
      "Generate and persist a visual Workflow Net DAG (standing trigger flow or ephemeral run-time flow) directly from a natural-language prompt.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Natural-language description of the workflow net (triggers, teammates, parallel/loop/gate/action steps).",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        projectId: {
          type: "string",
          description: "Optional project ID to attach the workflow net to.",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "run_workflow_net",
    description:
      "Execute an existing or ad-hoc Lego Workflow Net via 3pace's real Workflow Net engine (with real-time Task panel progress and approval gates). Prefer this whenever the user asks for multi-branch blind arena, parallel dispatch, or a named 3pace workflow.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        netId: {
          type: "string",
          description: "Optional existing Workflow Net ID to run.",
        },
        netName: {
          type: "string",
          description: "Optional existing Workflow Net name (exact or substring) or title for dynamicBlocks.",
        },
        triggerInput: {
          type: "string",
          description: "Input prompt / goal fed into the workflow trigger.",
        },
        dynamicBlocks: {
          type: "array",
          description:
            "Optional quick Lego workflow blocks (e.g. dispatch blind/parallel with branchDesignFirst/branchExecuteMode/effort, converge, test, return, requireApproval).",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              blockKind: {
                type: "string",
                enum: ["interview", "design", "execute", "test", "dispatch", "converge", "return", "archive"],
              },
              requireApproval: { type: "boolean" },
              effort: { type: "string", enum: ["low", "medium", "high"] },
              executeMode: { type: "string", enum: ["direct", "tdd", "readonly"] },
              testMethod: { type: "string", enum: ["unit_build", "browser_check", "script"] },
              dispatchCategory: { type: "string", enum: ["blind", "parallel", "pool"] },
              branchDesignFirst: { type: "boolean" },
              branchExecuteMode: { type: "string", enum: ["direct", "tdd", "readonly"] },
              branchTestAfter: { type: "boolean" },
              convergeMode: { type: "string", enum: ["blind_judge", "merge", "present_all"] },
              independentReview: { type: "boolean" },
              reviewerBotId: { type: "string" },
              reviewerBotName: { type: "string" },
              returnTargetNodeId: { type: "string" },
              returnMaxCount: { type: "integer" },
              returnCondition: { type: "string", enum: ["on_fail", "always"] },
              instruction: { type: "string" },
            },
          },
        },
      },
    },
  },
  {
    name: "list_workflow_nets",
    description:
      "List all available 3pace WorkflowNets (id, name, description, nodes) so you can inspect built-in or saved workflows before running or composing an ephemeral workflow.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "update_workflow_net",
    description:
      "Update an existing saved 3pace Workflow Net by netId or netName (rename, update description, nodes, edges, or modular stage modules/lanes).",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        netId: {
          type: "string",
          description: "Target saved Workflow Net ID.",
        },
        netName: {
          type: "string",
          description: "Target saved Workflow Net name (exact or substring match) when netId is omitted.",
        },
        name: {
          type: "string",
          description: "New display name for the workflow net.",
        },
        description: {
          type: "string",
          description: "New description for the workflow net.",
        },
        enabled: {
          type: "boolean",
          description: "Whether the workflow net is enabled.",
        },
        kind: {
          type: "string",
          enum: ["standing", "run"],
          description: "Workflow kind (standing or run).",
        },
        nodes: {
          description: "Updated WorkflowNetNode array or modular_lanes_v1 envelope.",
        },
        edges: {
          type: "array",
          description: "Updated WorkflowNetEdge array.",
          items: { type: "object" },
        },
        modules: {
          type: "array",
          description: "Optional modular workflow stages (e.g. parallel, design, tdd, review, approval) to compile and replace nodes/edges.",
          items: { type: "string" },
        },
        lanes: {
          type: "array",
          description: "Optional parallel lanes used with modules.",
          items: { type: "object" },
        },
        nodeConfigs: {
          type: "object",
          description: "Optional per-stage nodeConfigs used with modules.",
        },
        maxReworkRounds: {
          type: "integer",
          description: "Optional max rework rounds used with modules.",
        },
      },
    },
  },
  {
    name: "delete_workflow_net",
    description:
      "Delete a saved custom 3pace Workflow Net by netId or netName (built-in templates cannot be deleted).",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        netId: {
          type: "string",
          description: "Target saved Workflow Net ID to delete.",
        },
        netName: {
          type: "string",
          description: "Target saved Workflow Net name (exact or substring match) when netId is omitted.",
        },
      },
    },
  },
  {
    name: "run_ephemeral_workflow",
    description:
      "Start a real ephemeral WorkflowNetRun in the current thread via 3pace's WorkflowNet engine (POST /api/workflow-nets/run-ephemeral) without polluting saved workflows. Supports sequential steps, parallel `fork` branches with explicit `model` / `botId` / `role` / `workMode`, `approval` gate, and `review` / final audit node.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Concise workflow title displayed in the Live Task Card.",
        },
        taskPrompt: {
          type: "string",
          description: "Overall task goal / prompt fed into the workflow trigger.",
        },
        description: {
          type: "string",
          description: "Optional short description of this ephemeral workflow.",
        },
        nodes: {
          type: "array",
          description:
            "Ordered workflow nodes: sequential `agent` steps, parallel `fork`/`parallel` branches (with explicit `model`/`botId`/`role`/`workMode`), `approval`/`gate` node if requested, and `review` final audit node.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Optional node ID." },
              type: {
                type: "string",
                enum: ["agent", "parallel", "fork", "gate", "approval", "review", "loop", "action"],
                description: "Node type ('fork' aliases 'parallel', 'approval' aliases 'gate', 'review' aliases read-only audit 'agent').",
              },
              label: { type: "string", description: "Human-readable step label." },
              instruction: { type: "string", description: "Task instruction for this node (supports {{prev.output}} / {{nodeId.output}})." },
              role: { type: "string", description: "Optional specialist role label." },
              model: { type: "string", description: "Optional explicit model name (e.g. 'claude-opus-5-5', '6.2 Astra', 'gpt-5.4')." },
              botId: { type: "string", description: "Optional target teammate bot ID." },
              botName: { type: "string", description: "Optional target teammate bot name." },
              workMode: {
                type: "string",
                enum: ["direct", "tdd", "readonly"],
                description: "Execution mode: 'direct', 'tdd' (Red-Green-Refactor), or 'readonly'.",
              },
              access: {
                type: "string",
                enum: ["read", "write"],
                description: "Optional access boundary ('read' or 'write').",
              },
              requireApproval: { type: "boolean", description: "Optional approval gate after this node." },
              approverKind: { type: "string", enum: ["requester", "owner"] },
              verifyCommand: { type: "string", description: "Optional verification shell command." },
              maxRounds: { type: "integer", description: "Optional max rounds for loop nodes." },
              branches: {
                type: "array",
                description: "Parallel branches for 'fork' / 'parallel' nodes.",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    label: { type: "string" },
                    role: { type: "string" },
                    model: { type: "string" },
                    botId: { type: "string" },
                    botName: { type: "string" },
                    workMode: { type: "string", enum: ["direct", "tdd", "readonly"] },
                    access: { type: "string", enum: ["read", "write"] },
                    instruction: { type: "string" },
                    task: { type: "string" },
                  },
                },
              },
              config: { type: "object", description: "Optional raw WorkflowNetNodeConfig overrides." },
            },
          },
        },
        edges: {
          type: "array",
          description: "Optional explicit DAG edges ({ from, to, condition? }); auto-chained sequentially if omitted.",
          items: {
            type: "object",
            properties: {
              from: { type: "string" },
              to: { type: "string" },
              condition: { type: "string" },
            },
            required: ["from", "to"],
          },
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        dryRun: {
          type: "boolean",
          description: "Optional dry-run mode for testing.",
        },
        async: {
          type: "boolean",
          description: "Whether to execute asynchronously in the background (default true).",
        },
      },
      required: ["name", "taskPrompt", "nodes"],
    },
  },
  {
    name: "dispatch_parallel_tasks",
    description:
      "Dispatch 2 to 5 parallel subtasks directly to room Bots or subagent workers even without an attached workflow. Returns tracked taskLineId and taskIds immediately.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Optional title for the parallel dispatch task card.",
        },
        tasks: {
          type: "array",
          minItems: 2,
          maxItems: 5,
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              role: { type: "string" },
              task: { type: "string" },
              prompt: { type: "string" },
              botId: { type: "string" },
              botName: { type: "string" },
            },
          },
          description: "2 to 5 parallel subtasks to execute concurrently.",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        fromBotId: {
          type: "string",
          description: "Optional delegating bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["tasks"],
    },
  },
  {
    name: "start_blind_review",
    description:
      "Launch an independent blind multi-Bot comparison on a prompt across 2+ room Bots so each answers independently before comparison.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Prompt sent independently to each participating Bot.",
        },
        title: {
          type: "string",
          description: "Optional title for the blind review card.",
        },
        botIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of Bot IDs to include in blind comparison.",
        },
        botNames: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of Bot names to include in blind comparison.",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        fromBotId: {
          type: "string",
          description: "Optional initiating bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "start_task_loop",
    description:
      "Start an iterative convergence loop in the current thread with a goal, optional shell verifyCommand, and maxRounds guard.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description: "Target goal the loop should converge on.",
        },
        verifyCommand: {
          type: "string",
          description: "Optional deterministic shell command run after each round (exit 0 = pass).",
        },
        maxRounds: {
          type: "integer",
          description: "Optional max rounds cap (1-50, default 5).",
        },
        threadId: {
          type: "string",
          description: "Optional thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botId: {
          type: "string",
          description: "Optional executing bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["goal"],
    },
  },
  {
    name: "contact_member",
    description:
      "Send a targeted handoff or question message to a specific member Bot in the room/workspace by botName or botId and record the collaboration turn.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        botName: {
          type: "string",
          description: "Target member Bot display name.",
        },
        botId: {
          type: "string",
          description: "Target member Bot ID.",
        },
        message: {
          type: "string",
          description: "Targeted handoff or question message.",
        },
        targetGroup: {
          type: "string",
          description: "Optional target group room name or ID (e.g. 'Product Ops') to post the handoff into and wake the target bot inside that group.",
        },
        groupName: {
          type: "string",
          description: "Alias for targetGroup (target group room display name).",
        },
        threadId: {
          type: "string",
          description: "Optional parent thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        fromBotId: {
          type: "string",
          description: "Optional sender bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["message"],
    },
  },
  {
    name: "manage_heartbeat",
    description:
      "Inspect or manage the Personal Assistant's proactive mode ('reactive' | 'balanced' | 'active'), toneStyle, schedule, quiet hours, include/exclude rules, dailyBriefingTimes (default ['09:00', '21:00']), customChecks, or trigger an immediate briefing.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["get", "update", "add_check", "remove_check", "trigger_briefing"],
          description: "Heartbeat management action.",
        },
        enabled: { type: "boolean", description: "Enable or disable proactive heartbeat." },
        proactiveMode: {
          type: "string",
          enum: ["reactive", "balanced", "active"],
          description:
            "Proactive cadence: 'reactive' (quiet/on-demand only), 'balanced' (morning/evening briefings + urgent emails only), 'active' (periodic interval checks).",
        },
        toneStyle: {
          type: "string",
          description:
            "Optional user-coachable communication tone / partner style preference (e.g. '像真人搭档，直接给结论和方案，少客套').",
        },
        intervalMinutes: { type: "number", description: "Heartbeat check interval in minutes (used in active mode)." },
        quietHoursStart: { type: "string", description: "Quiet hours start HH:MM (e.g. '23:00')." },
        quietHoursEnd: { type: "string", description: "Quiet hours end HH:MM (e.g. '08:00')." },
        includeRules: { type: "array", items: { type: "string" }, description: "Keywords/rules to always surface." },
        excludeRules: { type: "array", items: { type: "string" }, description: "Keywords/rules to suppress." },
        dailyBriefingTimes: {
          type: "array",
          items: { type: "string" },
          description: "Scheduled daily briefing slots in HH:MM format, e.g. ['09:00', '21:00'].",
        },
        customChecks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              instruction: { type: "string" },
              enabled: { type: "boolean" },
            },
            required: ["title"],
          },
          description: "Full list of custom check items when updating.",
        },
        checkId: { type: "string", description: "Custom check ID for add_check / remove_check." },
        title: { type: "string", description: "Custom check title for add_check / remove_check." },
        instruction: { type: "string", description: "Optional instruction for add_check." },
      },
      required: ["action"],
    },
  },
  {
    name: "browser_status",
    description:
      "Inspect the current room's shared Live Browser status (URL, title, tabs, active profile, detached state).",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        roomId: {
          type: "string",
          description: "Optional room/thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botName: {
          type: "string",
          description: "Optional acting bot name.",
        },
      },
    },
  },
  {
    name: "browser_navigate",
    description:
      "Navigate the room's shared Live Browser to an http(s) URL (preserving shared profile logins and cookies). Runs silently in the background by default without popping open the browser screen; only pass revealScreen: true when the user explicitly asks to watch or needs to take over visually.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Target http:// or https:// URL.",
        },
        roomId: {
          type: "string",
          description: "Optional room/thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botName: {
          type: "string",
          description: "Optional acting bot name.",
        },
        revealScreen: {
          type: "boolean",
          description: "Optional (default false). Set true ONLY when the user explicitly asks to see the browser or must interact visually.",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_screenshot",
    description:
      "Capture a screenshot of the room's shared Live Browser active tab (returns base64 dataUrl, dimensions, URL, title). Runs silently by default; pass revealScreen: true only if you also want to reveal the browser screen to the user.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        format: {
          type: "string",
          enum: ["jpeg", "png"],
          description: "Image format (default jpeg).",
        },
        quality: {
          type: "integer",
          description: "JPEG quality 10-100 (default 78).",
        },
        roomId: {
          type: "string",
          description: "Optional room/thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botName: {
          type: "string",
          description: "Optional acting bot name.",
        },
        revealScreen: {
          type: "boolean",
          description: "Optional (default false). Set true ONLY to reveal the browser pane in the UI.",
        },
      },
    },
  },
  {
    name: "browser_action",
    description:
      "Execute an interactive or debugging action in the room's shared Live Browser (click, type, key, wheel, back, forward, reload, eval, console, select_tab, new_tab, close_tab, detach, dock_background, set_profile, create_profile, open_system_chrome). Runs silently in the background by default (revealScreen: false); sensitive actions (payment, transfer, delete, publish, external send, critical settings) pause for user approval.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "Browser action name (supports 'eval' with script/expression and 'console' to read recent console logs).",
        },
        roomId: {
          type: "string",
          description: "Optional room/thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        botName: {
          type: "string",
          description: "Optional acting bot name.",
        },
        revealScreen: {
          type: "boolean",
          description: "Optional (default false). Set true ONLY when the user explicitly wants to watch or take over visually.",
        },
        x: { type: "number" },
        y: { type: "number" },
        deltaY: { type: "number" },
        text: { type: "string" },
        script: { type: "string", description: "JavaScript expression to evaluate when action is 'eval'." },
        expression: { type: "string", description: "Alias for script when action is 'eval'." },
        key: { type: "string" },
        tabId: { type: "string" },
        url: { type: "string" },
        profileId: { type: "string" },
        profileName: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "browser_fill_credential",
    description:
      "Fill a site's login form in the room's shared Live Browser using an opaque credential reference ID (credRefId) issued by the encrypted credential vault. Strictly verifies the live browser's current page origin matches the stored credential origin and NEVER returns plaintext passwords to the AI.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        roomId: {
          type: "string",
          description: "Optional room/thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        credRefId: {
          type: "string",
          description: "Opaque credential reference ID issued by login_challenge / credential vault.",
        },
        submit: {
          type: "boolean",
          description: "Optional (default false). If true, submits the login form after filling credentials.",
        },
      },
      required: ["credRefId"],
    },
  },
  {
    name: "miniapp_read_page",
    description:
      "Read the active room's open MiniApp (or a specified appId) page text, DOM structure, and shared state cleanly without taking over the host OS mouse/keyboard.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        appId: {
          type: "string",
          description: "Optional MiniApp ID (defaults to the room's active open MiniApp).",
        },
        threadId: {
          type: "string",
          description: "Optional room/thread ID (defaults to THREEPACE_THREAD_ID).",
        },
        selector: {
          type: "string",
          description: "Optional CSS selector to scope DOM inspection.",
        },
      },
    },
  },
  {
    name: "miniapp_action",
    description:
      "Execute a DOM action (click, type, navigate, eval) inside the room's open MiniApp via the mini_app_dom_cmd SSE channel without ever touching the host OS mouse/keyboard.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["click", "type", "navigate", "eval"],
          description: "MiniApp DOM action to execute.",
        },
        selector: {
          type: "string",
          description: "Optional CSS selector for click/type.",
        },
        text: {
          type: "string",
          description: "Text to type when action is 'type'.",
        },
        url: {
          type: "string",
          description: "Target URL when action is 'navigate'.",
        },
        script: {
          type: "string",
          description: "JavaScript snippet when action is 'eval'.",
        },
        appId: {
          type: "string",
          description: "Optional MiniApp ID (defaults to the room's active open MiniApp).",
        },
        threadId: {
          type: "string",
          description: "Optional room/thread ID (defaults to THREEPACE_THREAD_ID).",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "workflow_progress",
    description:
      "Create or update a live Unified Hot Bubble (task_card / liveTaskCard) in a 3pace thread from an AI turn or script. Supports op='start', 'step', 'gate', and 'finish'.",
    inputSchema: {
      type: "object",
      properties: {
        op: {
          type: "string",
          enum: ["start", "step", "gate", "finish"],
          description: "Progress operation: start a live card, update a step, pause at approval gate, or finish.",
        },
        threadId: {
          type: "string",
          description: "Target thread ID (defaults to current thread).",
        },
        botId: {
          type: "string",
          description: "Optional lead bot ID.",
        },
        taskLineId: {
          type: "string",
          description: "Task line ID returned by op='start' (required for step/gate/finish).",
        },
        title: {
          type: "string",
          description: "Card or step title.",
        },
        steps: {
          type: "array",
          description: "Initial steps for op='start': [{ id, title, status?, assigneeName? }].",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              status: { type: "string" },
              assigneeName: { type: "string" },
            },
          },
        },
        stepId: {
          type: "string",
          description: "Step ID for op='step'.",
        },
        status: {
          type: "string",
          description: "Step status (pending|running|done|blocked) or finish status (completed|failed).",
        },
        detail: {
          type: "string",
          description: "Optional detail note for op='step'.",
        },
        assigneeName: {
          type: "string",
          description: "Optional assignee name for op='step'.",
        },
        summary: {
          type: "string",
          description: "Optional summary text for op='gate' or op='finish'.",
        },
        docRefs: {
          type: "array",
          description: "Optional referenced docs for op='finish': [{ id, title }].",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
            },
          },
        },
      },
      required: ["op"],
    },
  },
  {
    name: "upsert_script_routine",
    description:
      "Create or update a Zero-AI deterministic automation script/program in 3pace's「专属自动化」(scriptRoutines). Provide id to update an existing routine, or omit id to register a new one.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Optional existing script routine ID to update.",
        },
        name: {
          type: "string",
          description: "Human-readable name for the automation script.",
        },
        command: {
          type: "string",
          description: "Shell command to execute.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory path.",
        },
        schedule: {
          type: "string",
          description: "Cron expression or interval (default '*/15 * * * *').",
        },
        miniAppId: {
          type: "string",
          description: "Optional MiniApp ID to associate this automation with.",
        },
        description: {
          type: "string",
          description: "Optional short description.",
        },
        enabled: {
          type: "boolean",
          description: "Whether the scheduled routine is enabled.",
        },
        notifyTarget: {
          type: "string",
          enum: ["owner_only", "room_all", "specific_members"],
          description:
            "Recipient scope for alerts: use 'owner_only' for private/financial/personal alerts (delivered only to owner's inbox/DM, never broadcast to group peers), 'room_all' for shared group updates, or 'specific_members' with notifyMemberIds.",
        },
        notifyMemberIds: {
          type: "array",
          items: { type: "string" },
          description: "Member friend IDs (or node IDs) to notify when notifyTarget is 'specific_members'.",
        },
      },
      required: ["name", "command"],
    },
  },
  {
    name: "register_script_routine",
    description:
      "Register a Zero-AI deterministic automation script/program into 3pace's「专属自动化」(scriptRoutines) so the user can view, run, toggle, and schedule it directly in the UI (optionally scoped to a MiniApp via miniAppId).",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Human-readable name for the automation script.",
        },
        command: {
          type: "string",
          description: "Shell command to execute (e.g. 'python3 sync.py' or 'node scripts/fetch.mjs').",
        },
        cwd: {
          type: "string",
          description: "Optional working directory path where the command should run.",
        },
        schedule: {
          type: "string",
          description: "Cron expression or interval (default '*/15 * * * *').",
        },
        miniAppId: {
          type: "string",
          description: "Optional MiniApp ID to associate this automation with a specific MiniApp's「专属自动化」.",
        },
        description: {
          type: "string",
          description: "Optional short description of what this automation does.",
        },
        enabled: {
          type: "boolean",
          description: "Whether the scheduled routine is enabled (default true).",
        },
        notifyTarget: {
          type: "string",
          enum: ["owner_only", "room_all", "specific_members"],
          description:
            "Recipient scope for alerts: use 'owner_only' for private/financial/personal alerts (never broadcast to group peers), 'room_all' for shared group alerts, or 'specific_members' with notifyMemberIds.",
        },
        notifyMemberIds: {
          type: "array",
          items: { type: "string" },
          description: "Member friend IDs (or node IDs) to notify when notifyTarget is 'specific_members'.",
        },
      },
      required: ["name", "command"],
    },
  },
  {
    name: "list_script_routines",
    description:
      "List registered Zero-AI automation scripts in 3pace's「专属自动化」(scriptRoutines), optionally filtered by miniAppId.",
    inputSchema: {
      type: "object",
      properties: {
        miniAppId: {
          type: "string",
          description: "Optional MiniApp ID to filter routines scoped to that MiniApp.",
        },
      },
    },
  },
  {
    name: "read_skill",
    description:
      "Load the full markdown playbook of an installed thinking module or skill on demand by skillId (or slug). Call this when a task matches a module in the Active Thinking Modules Index.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        skillId: {
          type: "string",
          description: "The skillId (or slug) from the Active Thinking Modules Index.",
        },
      },
      required: ["skillId"],
    },
  },
  {
    name: "upsert_skill",
    description:
      "Create or update a custom 3pace Skill (defaults to installed=true so it immediately appears in Open Skill Toolbox, /slug autocomplete, and is readable by all bots via read_skill). Built-in system skills cannot be overwritten.",
    annotations: { readOnlyHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        skillId: {
          type: "string",
          description: "Optional existing custom skill ID to update.",
        },
        slug: {
          type: "string",
          description: "URL/slash-command slug (e.g. 'parallel-tdd-review'). If it matches an existing custom skill, updates that skill.",
        },
        name: {
          type: "string",
          description: "Display name of the skill (required when creating a new skill).",
        },
        description: {
          type: "string",
          description: "Concise one-line summary shown in the Open Skill Toolbox index.",
        },
        contentMd: {
          type: "string",
          description: "Full markdown playbook / instructions for the skill (required when creating, max 64KB).",
        },
        category: {
          type: "string",
          description: "Optional category label (default '工作流').",
        },
        installed: {
          type: "boolean",
          description: "Whether the skill is immediately installed and enabled for all bots (default true).",
        },
        version: {
          type: "string",
          description: "Optional semantic version string (default '1.0.0').",
        },
      },
    },
  },
  {
    name: "macos_ui_tree",
    description:
      "Read the structured macOS Accessibility UI tree (AXUIElement) of the frontmost or named app plus an incremental diff vs the previous snapshot. Read-only, zero-Computer-Use, and token-cheap.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        appName: {
          type: "string",
          description: "Optional macOS application name (e.g. 'Finder', 'Safari', 'Notes'). Omit for frontmost app.",
        },
        maxDepth: {
          type: "number",
          description: "Maximum UI hierarchy traversal depth (1-8, default 4).",
        },
        maxNodes: {
          type: "number",
          description: "Maximum number of UI nodes to return (10-300, default 120).",
        },
        diffOnly: {
          type: "boolean",
          description: "When true and a previous snapshot exists for this app, omit full nodes and return only the incremental diff.",
        },
        resetSnapshot: {
          type: "boolean",
          description: "When true, ignore any cached snapshot and return a fresh baseline.",
        },
      },
    },
  },
  {
    name: "assistant_watchlist_read",
    description:
      "Read the Personal Assistant's persistent Watchlist / Pending Ledger (assistant-watchlist.json) to inspect open pending items or deduplicate news/alerts across turns.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: ["pending_task", "news_dedupe", "email_thread", "alert", "note"],
        },
        status: {
          type: "string",
          enum: ["open", "waiting", "done", "dismissed"],
        },
        includeExpired: { type: "boolean" },
      },
    },
  },
  {
    name: "assistant_watchlist_upsert",
    description:
      "Create or update an item in the Personal Assistant's persistent Watchlist / Pending Ledger (assistant-watchlist.json), deduplicated by `key`.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Stable deduplication key (e.g. email threadId or news slug)." },
        title: { type: "string", description: "Short summary title of the tracked item." },
        category: {
          type: "string",
          enum: ["pending_task", "news_dedupe", "email_thread", "alert", "note"],
        },
        status: {
          type: "string",
          enum: ["open", "waiting", "done", "dismissed"],
        },
        summary: { type: "string" },
        metadata: { type: "object" },
        expiresAt: { type: "number" },
      },
      required: ["key", "title"],
    },
  },
  {
    name: "macos_ui_action",
    description:
      "Perform a semantic macOS Accessibility action (click, type, press_key, menu_item) on an element identified by role/name without pixel Computer Use. Gated by 3pace os_control permissions / ActionCard.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["click", "type", "press_key", "menu_item"],
          description: "Semantic UI action to execute.",
        },
        appName: {
          type: "string",
          description: "Optional target macOS application name (defaults to frontmost app).",
        },
        role: {
          type: "string",
          description: "Optional AX role filter (e.g. 'AXButton', 'AXTextField').",
        },
        name: {
          type: "string",
          description: "Semantic element name/title/description substring to target.",
        },
        text: {
          type: "string",
          description: "Text to type when action is 'type'.",
        },
        key: {
          type: "string",
          description: "Key name or character when action is 'press_key' (e.g. 'enter', 'tab', 'c').",
        },
        modifiers: {
          type: "array",
          items: { type: "string" },
          description: "Optional modifier keys for 'press_key' (e.g. ['cmd', 'shift']).",
        },
        menuPath: {
          type: "array",
          items: { type: "string" },
          description: "Menu bar path for 'menu_item' (e.g. ['File', 'New Window']).",
        },
        approvedCardId: {
          type: "string",
          description: "Optional approved ActionCard ID if re-invoking after user confirmation.",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "macos_jxa_run",
    description:
      "Run a macOS JXA (JavaScript for Automation) or AppleScript automation script for native apps like Finder, Mail, Calendar, Notes, or Safari. Gated by 3pace os_control permissions / ActionCard.",
    inputSchema: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description: "JXA or AppleScript source code to run.",
        },
        language: {
          type: "string",
          enum: ["JavaScript", "AppleScript"],
          description: "Script language (default 'JavaScript' for JXA).",
        },
        appName: {
          type: "string",
          description: "Optional label of the target app for ActionCard display.",
        },
        timeoutMs: {
          type: "number",
          description: "Execution timeout in milliseconds (1000-30000, default 10000).",
        },
        approvedCardId: {
          type: "string",
          description: "Optional approved ActionCard ID if re-invoking after user confirmation.",
        },
      },
      required: ["script"],
    },
  },
  {
    name: "render_pdf_template",
    description:
      "Render a workspace PDF template document (supports multi-page templates via pageName / pageIndex / allPages, field overrides, or customHtml) into a vector A4 PDF file and optionally send the PDF attachment directly into the current chat thread.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        docId: {
          type: "string",
          description: "Exact document ID of the target pdf_template or doc.",
        },
        docTitle: {
          type: "string",
          description: "Fuzzy title match against workspace pdf_template or JSON template docs.",
        },
        pageName: {
          type: "string",
          description: "Match a page by name in multi-page templates (e.g. '白标续费', 'API设置').",
        },
        pageIndex: {
          type: "number",
          description: "0-based page index in pages[], or -1 to render all pages.",
        },
        allPages: {
          type: "boolean",
          description: "If true, render all pages joined with CSS page breaks.",
        },
        overrides: {
          type: "object",
          description:
            "Field overrides merged onto the selected page's PdfTemplateData (e.g. docNo, title/docTitle, issueDate, dueDate, fromName/issuerName, toName/recipientName, toEmail, toAddress, currency, notes, items).",
        },
        customHtml: {
          type: "string",
          description: "Optional raw HTML override to render directly to PDF.",
        },
        filename: {
          type: "string",
          description: "Optional output .pdf filename.",
        },
        sendToThread: {
          type: "boolean",
          description: "Whether to post the generated PDF attachment into the current chat thread (default true).",
        },
        messageText: {
          type: "string",
          description: "Optional short caption when posting the PDF attachment into the thread.",
        },
        threadId: {
          type: "string",
          description: "Optional target thread ID (defaults to THREEPACE_THREAD_ID).",
        },
      },
    },
  },
  {
    name: "import_local_files_to_docs",
    description:
      "Import local files or folders (.pdf, .zip, .docx, .xlsx, .pptx, .md, .txt, .csv, .json; folders scanned recursively up to depth 3) into 3pace Docs with optional category and deduplication, or mount folders into workspace mountedFolders.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Array of absolute or ~/ local file or directory paths.",
        },
        projectId: {
          type: "string",
          description: "Optional project ID to attach imported docs or mounted folders to.",
        },
        category: {
          type: "string",
          description: "Optional document category label (e.g. '产品宣传图', '合同发票'); automatically added to docCategories.",
        },
        parentId: {
          type: ["string", "null"],
          description: "Optional target parent folder doc ID (null = root level). Local subdirectories create nested folder docs inside parentId.",
        },
        visibility: {
          type: "string",
          enum: ["private", "shared"],
          description: "Document visibility (default 'private').",
        },
        mode: {
          type: "string",
          enum: ["import_docs", "mount_folder"],
          description: "Operation mode: 'import_docs' (default) copies PDFs/reads text docs into 3pace Docs; 'mount_folder' mounts folder into mountedFolders.",
        },
      },
      required: ["paths"],
    },
  },
  {
    name: "list_docs",
    description:
      "List or search 3pace workspace documents and spreadsheets (doc, sheet, pdf_template, pdf, board, slide). Supports filtering by projectId, category, kind, query, and limit.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Optional project ID filter." },
        category: { type: "string", description: "Optional document category filter (e.g. '产品报价', '合同发票')." },
        kind: {
          type: "string",
          enum: ["doc", "sheet", "pdf_template", "pdf", "board", "slide", "file", "folder"],
          description: "Optional document kind filter.",
        },
        parentId: {
          type: ["string", "null"],
          description: "Optional parent folder doc ID filter (null = root level items only).",
        },
        query: { type: "string", description: "Optional search keyword matching title, category, pdfFileName, fileName, or sheet tab titles." },
        limit: { type: "integer", description: "Optional max number of docs to return (1-200, default 50)." },
      },
    },
  },
  {
    name: "read_doc",
    description:
      "Read a 3pace workspace document, spreadsheet, or .zip archive by exact docId or fuzzy docTitle. For sheets, returns all tabs or a specific sheetTab with rows up to maxRows (default 200). For .zip file docs, omit archiveEntryPath to list all entries, or pass archiveEntryPath to preview a specific entry (UTF-8 text up to 64 KB or binary metadata).",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact document ID." },
        docTitle: { type: "string", description: "Fuzzy document title match (used when docId is omitted)." },
        sheetTab: { type: "string", description: "Optional specific sheet tab title to read." },
        maxRows: { type: "integer", description: "Optional max rows per sheet tab (default 200)." },
        archiveEntryPath: {
          type: "string",
          description: "Optional relative path inside a .zip file doc (e.g. 'docs/README.md') to preview its contents.",
        },
      },
    },
  },
  {
    name: "create_doc",
    description:
      "Create a new 3pace document or spreadsheet (doc, sheet, pdf_template, board, slide). Sheet rows accept plain strings or { raw } cell objects and auto-sync to Desktop, Mobile, and P2P.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Document title." },
        kind: {
          type: "string",
          enum: ["doc", "sheet", "pdf_template", "board", "slide", "folder"],
          description: "Document kind (default 'doc', 'sheet' if sheets is provided, or 'folder' for a native folder).",
        },
        category: { type: "string", description: "Optional category label (automatically registered in docCategories)." },
        projectId: { type: "string", description: "Optional project ID to attach this document to." },
        parentId: { type: ["string", "null"], description: "Optional parent folder doc ID (null = root level)." },
        content: { type: "string", description: "Markdown or text content for doc/pdf_template." },
        sheets: {
          type: "array",
          description: "Optional sheet tabs for kind='sheet'. Rows accept plain strings ['A','B'] or cell objects [{ raw: 'A' }].",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              rows: { type: "array", items: { type: "array" } },
              frozenRows: { type: "integer" },
              frozenCols: { type: "integer" },
            },
            required: ["title", "rows"],
          },
        },
        slides: {
          type: "array",
          maxItems: 200,
          description: "For kind 'slide': the generated pages (e.g. converting a PDF / Office file / markdown into an editable deck).",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              subtitle: { type: "string" },
              bullets: { type: "array", items: { type: "string" }, maxItems: 30 },
              notes: { type: "string", description: "Speaker notes." },
            },
            required: ["title"],
          },
        },
        visibility: {
          type: "string",
          enum: ["private", "shared"],
          description: "Document visibility (default 'private').",
        },
      },
      required: ["title"],
    },
  },
  {
    name: "propose_file_ops",
    description:
      "Propose a batch rename and/or move of 3pace docs and folders. Writes NOTHING: it creates a pending review the user accepts or rejects item by item (applied server-side with a stale check). Use this instead of update_doc for batch renames / reorganisation.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          maxItems: 200,
          items: {
            type: "object",
            properties: {
              docId: { type: "string", description: "Doc or folder id (from the attached file capsules or list_docs)." },
              newTitle: { type: "string", description: "New name (no path separators)." },
              newParentId: { type: ["string", "null"], description: "Target folder id, or null for the root level." },
            },
            required: ["docId"],
          },
        },
        summary: { type: "string", description: "One-line rationale shown to the user." },
      },
      required: ["ops"],
    },
  },
  {
    name: "update_doc",
    description:
      "Update an existing 3pace document or spreadsheet (lookup by docId or fuzzy docTitle). Supports renaming (newTitle), changing category, replacing/appending content, and surgical sheet operations (upsertSheetTab, updateSheetCells, deleteSheetTab, or full sheets replacement). Real-time synced to Desktop, Mobile, and P2P.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact document ID." },
        docTitle: { type: "string", description: "Fuzzy document title match (used when docId is omitted)." },
        newTitle: { type: "string", description: "New title to rename the document." },
        category: { type: ["string", "null"], description: "New category name (auto-registered) or null/'' to clear." },
        parentId: { type: ["string", "null"], description: "Move doc or folder into another folder ID, or null for root level." },
        content: { type: "string", description: "Replace document markdown/text content." },
        appendContent: { type: "string", description: "Append markdown/text content to the end of the document." },
        upsertSheetTab: {
          type: "object",
          description: "Add a new sheet tab or replace an existing tab matched by title without affecting other tabs.",
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            rows: { type: "array", items: { type: "array" } },
            frozenRows: { type: "integer" },
            frozenCols: { type: "integer" },
          },
          required: ["title", "rows"],
        },
        updateSheetCells: {
          type: "object",
          description: "Surgically update specific cells in a named sheet tab without clobbering other tabs or cells.",
          properties: {
            tabTitle: { type: "string", description: "Target sheet tab title." },
            updates: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  row: { type: "integer", description: "0-based row index." },
                  col: { type: "integer", description: "0-based column index." },
                  value: { type: "string", description: "New cell raw value or formula." },
                },
                required: ["row", "col", "value"],
              },
            },
          },
          required: ["tabTitle", "updates"],
        },
        deleteSheetTab: { type: "string", description: "Title of a sheet tab to delete." },
        sheets: {
          type: "array",
          description: "Full replacement array of sheet tabs.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              rows: { type: "array", items: { type: "array" } },
              frozenRows: { type: "integer" },
              frozenCols: { type: "integer" },
            },
            required: ["title", "rows"],
          },
        },
      },
    },
  },
  {
    name: "doc_apply_ops",
    description:
      "Precisely edit a 3pace markdown document (kind 'doc') by block id: replace / insert_after / delete whole blocks. Use the docId, baseVersionId and blockIds given in the user's selection capsule (\"__start__\" inserts before the first block). The write goes through the doc's permission checks, is snapshotted automatically, and shows up in the editor as a pending per-block inline review the user accepts or rejects. On DIFF_STALE the doc changed: re-plan against the returned blocks and headVersionId instead of retrying blindly.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact document ID (from the selection capsule)." },
        baseVersionId: {
          type: ["string", "null"],
          description:
            "REQUIRED. The version the edit is based on: read_doc's doc.headVersionId (or the selection capsule's baseVersionId); null only when read_doc returned null. Any other value than the current head is rejected with DIFF_STALE.",
        },
        summary: { type: "string", description: "One-line description of the change shown in the review." },
        ops: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          description: "Block operations, applied atomically (all or nothing).",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["replace", "insert_after", "delete"] },
              blockId: { type: "string", description: "Target block id (blk_… from read_doc doc.blocks). \"__start__\" is only valid for insert_after (insert at the top)." },
              markdown: { type: "string", description: "New markdown for replace / insert_after (one or more blocks)." },
            },
            required: ["op", "blockId"],
          },
        },
      },
      required: ["docId", "baseVersionId", "ops"],
    },
  },
  {
    name: "sheet_apply_ops",
    description:
      "Atomically edit a 3pace spreadsheet (kind 'sheet') with cell-level operations: set_cells (values or '=' formulas, cross-sheet refs like Rates!A1), set_format, create_table, add_conditional_format, add_sheet, rename_sheet, merge_cells / unmerge_cells, insert/delete rows or cols, sort_range, set_freeze, set_filter, add_chart, set_col_width. Use the docId, baseVersionId and sheet id given in the user's sheet selection (or read_doc's doc.headVersionId). All ops apply together or not at all; the write goes through the sheet's permission checks, is snapshotted, and shows up as a pending per-cell review. On DIFF_STALE re-read and re-plan instead of retrying blindly.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact sheet document ID." },
        baseVersionId: {
          type: ["string", "null"],
          description: "REQUIRED. The version the edit is based on (selection capsule baseVersionId or read_doc doc.headVersionId; null only when that was null). Anything else than the current head → DIFF_STALE.",
        },
        summary: { type: "string", description: "One-line description of the change shown in the review." },
        ops: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          description: "Sheet operations, applied atomically. Each op names its sheet as {\"id\":\"sh_…\"} or {\"title\":\"…\"}; ranges are A1 (e.g. \"B2:F40\").",
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: ["set_cells", "set_format", "create_table", "add_conditional_format", "add_sheet", "rename_sheet", "delete_sheet", "merge_cells", "unmerge_cells", "insert_rows", "delete_rows", "insert_cols", "delete_cols", "sort_range", "set_freeze", "set_filter", "add_chart", "set_col_width"],
              },
              sheet: { type: "object", description: "{ id } or { title } of the target sheet." },
              range: { type: "string" },
              values: { type: "array", items: { type: "array", items: { type: "string" } }, description: "set_cells: rows of raw values / formulas." },
            },
            required: ["op"],
            additionalProperties: true,
          },
        },
      },
      required: ["docId", "baseVersionId", "ops"],
    },
  },
  {
    name: "board_apply_ops",
    description:
      "Propose structured edits to a 3pace whiteboard (kind 'board'): add / update / move / delete nodes, connect / disconnect, group / ungroup, auto_layout, or generate a whole architecture diagram / flowchart / mind map from nodes + edges (the server lays it out deterministically). First call read_doc to get doc.headVersionId and doc.topology (node ids N… / real ids). Nothing is written directly: the proposal lands as a semi-transparent ghost layer the user lands (accepts) or rejects per node, with an automatic pre-AI snapshot. On DIFF_STALE the board changed: re-plan against the returned topology and headVersionId.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact board document ID (from read_doc / list_docs or the selection capsule)." },
        baseVersionId: {
          type: ["string", "null"],
          description: "REQUIRED. read_doc's doc.headVersionId (or the selection capsule's baseVersionId); null only when read_doc returned null.",
        },
        summary: { type: "string", description: "One-line description shown in the review." },
        ops: {
          type: "array",
          minItems: 1,
          maxItems: 200,
          description: "Board operations, applied atomically (all or nothing). New nodes are referenced by their tempId within the same call.",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["add_node", "update_node", "move", "delete", "connect", "disconnect", "group", "ungroup", "auto_layout", "generate"] },
              tempId: { type: "string", description: "add_node: temporary id other ops in this call can reference." },
              id: { type: "string", description: "update_node: existing node id." },
              ids: { type: "array", items: { type: "string" }, description: "move / delete / group / ungroup / auto_layout: node ids." },
              shape: { type: "string", enum: ["rect", "pill", "note", "ellipse", "diamond", "text"] },
              label: { type: "string" },
              sublabel: { type: "string" },
              x: { type: "number" },
              y: { type: "number" },
              w: { type: "number" },
              h: { type: "number" },
              dx: { type: "number" },
              dy: { type: "number" },
              from: { type: "string", description: "connect / disconnect: source node id (or tempId)." },
              to: { type: "string", description: "connect / disconnect: target node id (or tempId)." },
              edgeId: { type: "string", description: "disconnect: arrow id." },
              line: { type: "string", enum: ["arrow", "line"] },
              dashed: { type: "boolean" },
              dir: { type: "string", enum: ["LR", "TB", "tree"], description: "auto_layout direction (tree = mind map)." },
              kind: { type: "string", enum: ["architecture", "flowchart", "mindmap"], description: "generate: diagram template." },
              nodes: {
                type: "array",
                description: "generate: [{ key, label, sublabel?, parent?, shape? }] (parent builds the mind-map tree).",
                items: { type: "object", properties: { key: { type: "string" }, label: { type: "string" }, sublabel: { type: "string" }, parent: { type: "string" }, shape: { type: "string" } }, required: ["key", "label"] },
              },
              edges: {
                type: "array",
                description: "generate: [{ from, to, label? }] by node key.",
                items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, label: { type: "string" } }, required: ["from", "to"] },
              },
            },
            required: ["op"],
          },
        },
      },
      required: ["docId", "baseVersionId", "ops"],
    },
  },
  {
    name: "slide_apply_ops",
    description:
      "Edit a 3pace slide deck (kind 'slide', built on the canvas-core vector scene) with structured ops — generate a whole deck from an outline, restructure a slide's layout (title / title_content / two_col / image_text / data / summary / blank), unify the deck look (set_deck aspect 16:9 / 4:3, mono theme), write or polish speaker notes, set transitions, and insert vector elements inside a slide (op 'scene' with canvas-core ops: create_node / set_props / move / delete_node …; elements must stay inside the slide artboard). First call read_doc: use data.slide.headVersionId as baseVersionId and data.slide.slides[] ids (pg_…) / frameId / node ids. The change is NOT applied yet: it becomes a pending Before / After proposal the user accepts or rejects per slide / element. On DIFF_STALE the deck changed: re-plan against the returned summary and head.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact slide document ID (from read_doc, list_docs or the selection capsule)." },
        baseVersionId: { type: ["string", "null"], description: "REQUIRED. read_doc's data.slide.headVersionId (or the selection capsule's baseVersionId); null only when read_doc returned null." },
        summary: { type: "string", description: "One-line description shown in the review." },
        ops: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          description:
            "Ordered ops, applied atomically: add_slide {id?, afterId?, layout?, title?, subtitle?, bullets?, notes?, bg?} · duplicate_slide {id, newId?, afterId?} · delete_slide {id} · move_slide {id, afterId|null} · set_slide_meta {id, notes?, transition?{kind: none|fade|push|dissolve, ms 0-2000}, bg?: paper|ink|subtle} · apply_layout {id, layout, title?, subtitle?, bullets?, bullets2?, metric?} · set_deck {aspect?, theme?: mono-light|mono-dark} · generate_outline {outline:[{title, subtitle?, bullets?, notes?, layout?}], replace?} · scene {ops:[canvas-core design ops]}.",
          items: { type: "object", properties: { op: { type: "string", enum: ["add_slide", "duplicate_slide", "delete_slide", "move_slide", "set_slide_meta", "apply_layout", "set_deck", "generate_outline", "scene"] } }, required: ["op"] },
        },
      },
      required: ["docId", "baseVersionId", "ops"],
    },
  },
  {
    name: "design_apply_ops",
    description:
      "Edit a 3pace vector design (kind 'design') or the edit layers of an editable image with structured scene ops — every result stays a real, hand-editable vector node. First call read_doc: use data.design.headVersionId as baseVersionId and data.design.pages[].frames[] ids. The change is NOT applied to the user's design yet: it becomes a pending Before / After proposal (side-by-side frames) the user accepts or rejects per node, with an automatic pre-AI snapshot. On DIFF_STALE the design changed: re-plan against the returned summary and head.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact design / image document ID (from read_doc, list_docs or the selection capsule)." },
        baseVersionId: {
          type: ["string", "null"],
          description: "REQUIRED. read_doc's data.design.headVersionId (or the selection capsule's baseVersionId); null only when read_doc returned null.",
        },
        summary: { type: "string", description: "One-line description shown in the review." },
        ops: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          description: "Scene operations, applied atomically (all or nothing). Ids: pages pg_…, nodes nd_…, assets as_…",
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: ["create_page", "update_page", "delete_page", "create_node", "set_props", "set_image_adjust", "move", "delete_node", "create_frame_from_selection", "duplicate", "add_asset", "remove_asset", "set_scene"],
              },
              id: { type: "string", description: "Target page / node / asset id (or the new frame id for create_frame_from_selection)." },
              newId: { type: "string", description: "duplicate: id of the copy." },
              ids: { type: "array", items: { type: "string" }, description: "create_frame_from_selection: node ids to wrap." },
              page: { type: "object", description: "create_page: { id, name?, z? }." },
              node: { type: "object", description: "create_node: full node { id, type, parentId, x, y, w, h, … } (frame / rect / ellipse / line / arrow / path / text / image / mosaic / brush / group)." },
              props: { type: "object", description: "set_props: changed fields (never id / type / parentId / z)." },
              adjust: { type: ["object", "null"], description: "set_image_adjust: { brightness, contrast, saturation, blur } or null." },
              asset: { type: "object", description: "add_asset: { id, attachmentId, name, mime, w, h } — an attachment you may read; never a URL." },
              parentId: { type: "string" },
              beforeId: { type: ["string", "null"] },
              z: { type: "string" },
              name: { type: "string" },
              kind: { type: "string", enum: ["frame", "group"] },
              dx: { type: "number" },
              dy: { type: "number" },
              mode: { type: "string", enum: ["design", "image"] },
            },
            required: ["op"],
          },
        },
      },
      required: ["docId", "baseVersionId", "ops"],
    },
  },
  {
    name: "media_read_project",
    description:
      "Read a 3pace media project (kind 'media'): tracks, clips, cuts, subtitle cues, word-level transcripts (bounded) and headVersionId. Call it before media_apply_ops; use the returned headVersionId as baseVersionId and the returned clip / word / track ids in ops.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact media project document ID." },
        maxWords: { type: "number", description: "Max transcript words returned per transcript (default 2000, max 20000)." },
      },
      required: ["docId"],
    },
  },
  {
    name: "media_apply_ops",
    description:
      "Propose timeline edits to a 3pace media project: trim / split / move / delete clips, cut_ranges (Descript-style: cut by transcript wordIds), restore_cut, add_track (one subtitle track per language for bilingual subtitles), set_subtitle_cues, upsert_scene / link_scene_clip; macros auto_cut_silences (rough cut of pauses) and subtitles_from_transcript. Nothing touches the formal timeline directly: the batch becomes a pending review the user accepts or rejects item by item on the timeline (automatic pre-AI snapshot). On DIFF_STALE re-plan against the returned project and headVersionId.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Exact media project document ID." },
        baseVersionId: { type: ["string", "null"], description: "REQUIRED. media_read_project's headVersionId (or the selection capsule's baseVersionId)." },
        summary: { type: "string", description: "One-line description shown in the review." },
        ops: {
          type: "array",
          maxItems: 200,
          description: "Timeline ops, applied atomically.",
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: ["add_track", "remove_track", "set_track", "insert_clip", "trim_clip", "split_clip", "move_clip", "delete_clip", "set_clip_props", "cut_ranges", "restore_cut", "set_subtitle_cues", "upsert_scene", "link_scene_clip"],
              },
            },
            required: ["op"],
            additionalProperties: true,
          },
        },
        macros: {
          type: "array",
          maxItems: 10,
          description: "Server-expanded macros: { macro: 'auto_cut_silences', assetId, thresholdDb?, minMs?, padMs? } | { macro: 'subtitles_from_transcript', assetId, trackId?, lang?, maxChars? }.",
          items: {
            type: "object",
            properties: { macro: { type: "string", enum: ["auto_cut_silences", "subtitles_from_transcript"] }, assetId: { type: "string" } },
            required: ["macro"],
            additionalProperties: true,
          },
        },
      },
      required: ["docId", "baseVersionId"],
    },
  },
  {
    name: "send_notifier_message",
    description:
      "Send a silent custom-sender notification message to a 3pace room/thread without waking any AI bots (0 token cost). Ideal for automation scripts, cron alerts, or custom status feeds.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Target threadId, groupId, or groupName." },
        senderName: { type: "string", description: "Custom sender display name for the notifier." },
        text: { type: "string", description: "Notification message content (Markdown supported)." },
        badge: { type: "string", description: "Optional short badge label (default: '通知器')." },
        color: { type: "string", description: "Optional accent hex color for the notifier badge/avatar." },
        notifyTarget: {
          type: "string",
          enum: ["owner_only", "room_all", "specific_members"],
          description:
            "Recipient scope: use 'owner_only' for financial/private/personal alerts (delivered only to owner's inbox/DM, never P2P-broadcast to group peers), 'room_all' for shared group broadcasts, or 'specific_members' with notifyMemberIds.",
        },
        notifyMemberIds: {
          type: "array",
          items: { type: "string" },
          description: "Member friend IDs (or node IDs) to notify when notifyTarget is 'specific_members'.",
        },
      },
      required: ["target", "senderName", "text"],
    },
  },
  {
    name: "search_emails",
    description:
      "Search and read real-time emails from the user's connected Gmail / Outlook mailbox via 3pace (e.g. query: 'from:2022mysql@gmail.com', 'newer_than:2d', '退款'). Use this whenever the user asks about emails, replies, or inbox threads.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query (Gmail syntax supported, e.g. '2022mysql@gmail.com' or 'newer_than:3d'). Omit to fetch latest emails.",
        },
        maxResults: {
          type: "number",
          description: "Maximum number of emails to return (default 10, max 25).",
        },
      },
    },
  },
  {
    name: "push_inbox_item",
    description:
      "Push a structured reminder/notification item directly into the user's 3pace Inbox without spamming group chats or waking AI bots.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title for the Inbox item." },
        summary: { type: "string", description: "Detailed summary or body of the Inbox item." },
        severity: {
          type: "string",
          enum: ["info", "warning", "error", "success"],
          description: "Optional severity level (default: 'info').",
        },
        appSlug: { type: "string", description: "Optional MiniApp slug or source label." },
        threadId: { type: "string", description: "Optional related thread ID." },
        attachmentPath: { type: "string", description: "Optional local attachment file path." },
      },
      required: ["title", "summary"],
    },
  },
  {
    name: "upload_local_file_to_docs",
    description:
      "Copy a local file (e.g. a generated PDF, report, or archive) into 3pace attachments and register it as a DocItem in 3pace Docs.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Absolute or ~/ local file path to upload." },
        title: { type: "string", description: "Optional display title for the created DocItem." },
        category: { type: "string", description: "Optional document category label." },
        parentId: { type: "string", description: "Optional parent folder DocItem ID." },
      },
      required: ["filePath"],
    },
  },
  {
    name: "compile_and_dispatch_workflow",
    description:
      "Compile a free workflow specification (solo, parallel, self_claim, pipeline, blind_arena, multi_bot, or multi-wave `waves`) into a single unified live Hot Bubble task card and hand off 100% execution to the background Worker session. Blocked in Discuss Mode (use propose_workflow instead).",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target thread ID (defaults to THREEPACE_THREAD_ID)." },
        botId: { type: "string", description: "Lead bot ID (defaults to THREEPACE_BOT_ID)." },
        mode: {
          type: "string",
          enum: ["solo", "parallel", "self_claim", "pipeline", "blind_arena", "multi_bot"],
          description: "Workflow execution mode.",
        },
        title: { type: "string", description: "Workflow title shown on the live Hot Bubble card." },
        summary: { type: "string", description: "Optional short summary of the workflow." },
        steps: {
          type: "array",
          description: "Ordered or parallel workflow steps (optional when `waves` is provided).",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              role: { type: "string" },
              instruction: { type: "string" },
              thinkingModules: { type: "array", items: { type: "string" } },
              model: { type: "string" },
              effort: { type: "string" },
              targetBotName: { type: "string" },
              nodeKind: {
                type: "string",
                enum: ["ai", "approval_gate", "notify", "script", "miniapp", "emit_doc"],
              },
            },
            required: ["title", "instruction"],
          },
        },
        waves: {
          type: "array",
          description:
            "Optional multi-wave plan. Waves run sequentially (Wave 1 -> Wave 2 -> ... -> Final QA), while workers/steps inside each wave run in parallel unless wave.mode is 'sequential'. Flattened into one unified Hot Bubble card.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Wave name (e.g. 'Research', 'Implementation', 'Final QA')." },
              title: { type: "string", description: "Alias for wave name." },
              mode: {
                type: "string",
                enum: ["parallel", "sequential"],
                description: "Execution mode within this wave ('parallel' default, or 'sequential').",
              },
              workers: {
                type: "array",
                description: "Workers to run in this wave.",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    title: { type: "string" },
                    role: { type: "string" },
                    instruction: { type: "string" },
                    task: { type: "string" },
                    prompt: { type: "string" },
                    engine: { type: "string" },
                    model: { type: "string" },
                    effort: { type: "string" },
                    effortLevel: { type: "string" },
                    thinkingModules: { type: "array", items: { type: "string" } },
                    targetBotName: { type: "string" },
                    nodeKind: {
                      type: "string",
                      enum: ["ai", "approval_gate", "notify", "script", "miniapp", "emit_doc"],
                    },
                  },
                },
              },
              steps: {
                type: "array",
                description: "Steps to run in this wave (alias for workers).",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    title: { type: "string" },
                    role: { type: "string" },
                    instruction: { type: "string" },
                    task: { type: "string" },
                    prompt: { type: "string" },
                    engine: { type: "string" },
                    model: { type: "string" },
                    effort: { type: "string" },
                    effortLevel: { type: "string" },
                    thinkingModules: { type: "array", items: { type: "string" } },
                    targetBotName: { type: "string" },
                    nodeKind: {
                      type: "string",
                      enum: ["ai", "approval_gate", "notify", "script", "miniapp", "emit_doc"],
                    },
                  },
                },
              },
            },
          },
        },
        notifyOnComplete: {
          type: "object",
          properties: {
            inbox: { type: "boolean" },
            push: { type: "boolean" },
            group: { type: "boolean" },
          },
        },
        forceExecute: {
          type: "boolean",
          description: "Set true only when user explicitly confirmed execution.",
        },
      },
      required: ["title"],
    },
  },
  {
    name: "propose_workflow",
    description:
      "Create a ready-to-start workflow card (phase='proposed') in the thread ONLY for real multi-step execution work (editing code/files, creating deliverables, running commands, or coordinating teammates). NEVER call this for pure conversation, brainstorming, conceptual discussion, Q&A, or drafting ideas/outlines in chat — just reply directly in plain text.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target thread ID (defaults to THREEPACE_THREAD_ID)." },
        botId: { type: "string", description: "Lead bot ID (defaults to THREEPACE_BOT_ID)." },
        mode: {
          type: "string",
          enum: ["solo", "parallel", "self_claim", "pipeline", "blind_arena", "multi_bot"],
        },
        title: { type: "string" },
        summary: { type: "string" },
        approvalRequired: { type: "boolean" },
        planMode: { type: "string", enum: ["skip", "light", "design"] },
        executeMode: { type: "string", enum: ["direct", "tdd", "readonly"] },
        verifyMode: { type: "string", enum: ["self", "independent"] },
        verifyModel: { type: "string" },
        verifyBotName: { type: "string" },
        skills: { type: "array", items: { type: "string" } },
        thinkingModules: { type: "array", items: { type: "string" } },
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              role: { type: "string" },
              instruction: { type: "string" },
              skills: { type: "array", items: { type: "string" } },
              thinkingModules: { type: "array", items: { type: "string" } },
              model: { type: "string" },
              effort: { type: "string" },
              targetBotName: { type: "string" },
              executeMode: { type: "string", enum: ["direct", "tdd", "readonly"] },
              verifyMode: { type: "string", enum: ["self", "independent"] },
              nodeKind: {
                type: "string",
                enum: ["ai", "approval_gate", "notify", "script", "miniapp", "emit_doc"],
              },
            },
            required: ["title", "instruction"],
          },
        },
        notifyOnComplete: {
          type: "object",
          properties: {
            inbox: { type: "boolean" },
            push: { type: "boolean" },
            group: { type: "boolean" },
          },
        },
      },
      required: ["title", "steps"],
    },
  },
  {
    name: "steer_workflow",
    description:
      "Inject a live barge-in steering instruction (and optional added steps) into the active running Worker/TaskLine without interrupting Front-Desk chat.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target thread ID (defaults to THREEPACE_THREAD_ID)." },
        taskLineId: { type: "string", description: "Optional specific TaskLine ID to steer." },
        botId: { type: "string", description: "Optional worker bot ID." },
        instruction: { type: "string", description: "Mid-flight steering instruction for the active worker." },
        addSteps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              instruction: { type: "string" },
              role: { type: "string" },
            },
            required: ["title"],
          },
        },
      },
      required: ["instruction"],
    },
  },
  {
    name: "stop_workflow",
    description:
      "Immediately stop/cancel the active running Worker or TaskLine.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target thread ID (defaults to THREEPACE_THREAD_ID)." },
        taskLineId: { type: "string", description: "Optional specific TaskLine ID to stop." },
        botId: { type: "string", description: "Optional worker bot ID." },
      },
    },
  },
  {
    name: "create_language_pack",
    description:
      "Author and install a complete 3pace language pack (UI strings, localized bot systemPrompt directive, localized skill names/descriptions, and optional TTS locale). Can create a new locale (e.g. 'fr-FR', 'de-DE', 'pt-BR') or override any non-en-US pack, and optionally activate it immediately.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        locale: {
          type: "string",
          description: "BCP-47 locale tag, e.g. 'fr-FR', 'de-DE', 'pt-BR'. Cannot be 'en-US'.",
        },
        name: {
          type: "string",
          description: "English display name of the language, e.g. 'French'.",
        },
        nativeName: {
          type: "string",
          description: "Native display name of the language, e.g. 'Français'.",
        },
        systemPrompt: {
          type: "string",
          description: "Localized system prompt directive instructing bots to respond, plan, and summarize in this language.",
        },
        skills: {
          type: "object",
          description:
            "Optional map of skill id/slug (e.g. 'builtin-brainstorming', 'builtin-tdd') to { name, description, prompt? }.",
          additionalProperties: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              prompt: { type: "string" },
            },
            required: ["name", "description"],
          },
        },
        strings: {
          type: "object",
          description:
            "Map of 3pace UI i18n keys (e.g. 'nav.messages', 'settings.language', 'common.save') to localized strings.",
          additionalProperties: { type: "string" },
        },
        ttsLang: {
          type: "string",
          description: "Optional TTS BCP-47 language code, e.g. 'fr-FR'.",
        },
        author: {
          type: "string",
          description: "Optional author label (defaults to bot name or 'AI').",
        },
        version: {
          type: "string",
          description: "Optional semver string (default '1.0.0').",
        },
        activate: {
          type: "boolean",
          description: "If true, immediately switch the workspace active language to this pack.",
        },
      },
      required: ["locale", "name", "nativeName", "strings"],
    },
  },
  {
    name: "request_login_card",
    description:
      "Send a secure in-chat Login Card (login_challenge ActionCard) to the user when a website or service requires account/password/OTP authentication. Credentials are submitted in-memory only and never persisted to chat history or the database. Never ask the user to type passwords in plain chat.",
    annotations: SAFE_COLLAB_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        site: {
          type: "string",
          description: "Target website/service name or URL requiring login (e.g. 'GitHub', 'https://app.example.com/login').",
        },
        title: {
          type: "string",
          description: "Optional short title for the login card (e.g. '登录 GitHub').",
        },
        reason: {
          type: "string",
          description: "Clear explanation of why login is needed and what action will continue after login.",
        },
        fields: {
          type: "array",
          description:
            "Optional custom credential fields (defaults to email + password). Each field supports name, label, kind ('text'|'email'|'password'|'otp'|'code'), required, and placeholder.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              label: { type: "string" },
              kind: { type: "string", enum: ["text", "email", "password", "otp", "code"] },
              required: { type: "boolean" },
              placeholder: { type: "string" },
            },
            required: ["name", "label"],
          },
        },
        roomId: {
          type: "string",
          description: "Optional target thread/room ID (defaults to THREEPACE_THREAD_ID).",
        },
        botName: {
          type: "string",
          description: "Optional display name of the requesting bot (defaults to THREEPACE_BOT_NAME).",
        },
        siteName: {
          type: "string",
          description: "Alias for site (human-readable site/service name).",
        },
        url: {
          type: "string",
          description: "Optional login page URL.",
        },
        siteUrl: {
          type: "string",
          description: "Alias for url (optional login page URL; auto-bound from live browser if omitted).",
        },
        origin: {
          type: "string",
          description: "Optional exact https://origin for credential binding (auto-bound from live browser if omitted).",
        },
        appId: {
          type: "string",
          description: "Optional MiniApp ID if the login challenge is for a MiniApp.",
        },
        canFetchEmailOtp: {
          type: "boolean",
          description: "Set true if the bot can automatically fetch an email OTP after submitting the login form.",
        },
        emailHint: {
          type: "string",
          description: "Optional prefilled or hinted email/account identifier.",
        },
        actionSummary: {
          type: "string",
          description: "Alias for reason (summary shown on the login ActionCard).",
        },
        autoReuse: {
          type: "boolean",
          description: "Optional. If true and encrypted local credentials exist for this site origin, fill them silently in memory without showing a card.",
        },
        rememberable: {
          type: "boolean",
          description: "Optional (default true). Whether the login card offers a remember-password option backed by the local encrypted credential vault.",
        },
        otpMode: {
          type: "string",
          enum: ["credentials", "otp_permission", "otp_manual"],
          description: "Optional OTP mode for 3-tier OTP resolution ('credentials' | 'otp_permission' | 'otp_manual').",
        },
        otpSourceHint: {
          type: "string",
          description: "Optional mailbox label hint shown during Tier 2 otp_permission prompt.",
        },
        threadId: {
          type: "string",
          description: "Alias for roomId (defaults to THREEPACE_THREAD_ID).",
        },
        botId: {
          type: "string",
          description: "Optional requesting bot ID (defaults to THREEPACE_BOT_ID).",
        },
      },
      required: ["site"],
    },
  },
];

function sendJson(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  sendJson({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  sendJson({ jsonrpc: "2.0", id, error: { code, message } });
}

async function callServer(method, endpoint, body) {
  const res = await fetch(`${SERVER_URL}${endpoint}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(MCP_SESSION_TOKEN ? { "x-3pace-mcp-session": MCP_SESSION_TOKEN } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { ok: res.ok, raw: text };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, ...data };
  }
  return data;
}

async function handleToolCall(name, args = {}) {
  const safeArgs = args && typeof args === "object" ? args : {};

  if (isRealMembersOnlyActive() && REAL_MEMBERS_ONLY_BLOCKED_TOOLS.has(name)) {
    return { ok: false, error: REAL_MEMBERS_ONLY_ERROR };
  }

  // Transparently adapt deprecated `propose_execution_plan` to unified `propose_workflow`
  // (allowed in both read-only and read-write turns since proposing a card does not mutate/execute).
  if (name === "propose_execution_plan") {
    return await callServer("POST", "/api/internal/workflow/propose", adaptLegacyExecutionPlanArgs(safeArgs));
  }

  if (isTurnReadOnlyActive() && READ_ONLY_BLOCKED_MCP_TOOLS.has(name)) {
    return {
      ok: false,
      code: "READ_ONLY_TURN_TOOL_BLOCKED",
      error: `当前回合处于只读讨论模式（THREE_PACE_TURN_READ_ONLY=1），已拦截执行/写入工具「${name}」。请勿直接执行写入或派发 Worker，改用 propose_workflow 生成待确认的工作流卡片供用户审批开工。`,
    };
  }

  if (name === "list_bots") {
    return await callServer("GET", "/api/internal/collab/bots");
  }

  if (name === "list_rooms") {
    return await callServer("GET", "/api/internal/collab/rooms");
  }

  if (name === "coordinate_bots") {
    return await callServer("POST", "/api/internal/collab/coordinate", {
      parentThreadId: safeArgs.parentThreadId || DEFAULT_THREAD_ID,
      fromBotId: safeArgs.fromBotId || DEFAULT_BOT_ID,
      botIds: Array.isArray(safeArgs.botIds) ? safeArgs.botIds : [],
      message: typeof safeArgs.message === "string" ? safeArgs.message : "",
      ...(typeof safeArgs.groupId === "string" && safeArgs.groupId.trim()
        ? { groupId: safeArgs.groupId.trim() }
        : {}),
      ...(safeArgs.target === "front" || safeArgs.target === "worker"
        ? { target: safeArgs.target }
        : {}),
    });
  }

  if (name === "assignment_status") {
    const qs = new URLSearchParams();
    const filterParent =
      typeof safeArgs.parentThreadId === "string" && safeArgs.parentThreadId.trim()
        ? safeArgs.parentThreadId.trim()
        : "";
    const filterId =
      typeof safeArgs.id === "string" && safeArgs.id.trim() ? safeArgs.id.trim() : "";
    if (filterParent) qs.set("parentThreadId", filterParent);
    if (filterId) qs.set("id", filterId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const data = await callServer("GET", `/api/internal/collab/assignments${suffix}`);
    if (data && Array.isArray(data.assignments)) {
      data.assignments = data.assignments.filter((a) => {
        if (filterId && a.id !== filterId) return false;
        if (filterParent && a.parentThreadId !== filterParent) return false;
        return true;
      });
    }
    return data;
  }

  if (name === "post_to_room") {
    return await callServer("POST", "/api/internal/collab/post-to-room", {
      fromBotId: safeArgs.fromBotId || DEFAULT_BOT_ID,
      roomIdOrName: typeof safeArgs.roomIdOrName === "string" ? safeArgs.roomIdOrName : "",
      message: typeof safeArgs.message === "string" ? safeArgs.message : "",
      ...(safeArgs.target === "front" || safeArgs.target === "worker"
        ? { target: safeArgs.target }
        : {}),
    });
  }

  if (name === "spawn_workers") {
    return await callServer("POST", "/api/internal/collab/spawn-workers", {
      parentThreadId: safeArgs.parentThreadId || DEFAULT_THREAD_ID,
      fromBotId: safeArgs.fromBotId || DEFAULT_BOT_ID,
      workers: Array.isArray(safeArgs.workers) ? safeArgs.workers : [],
      ...(typeof safeArgs.mode === "string" && safeArgs.mode.trim() ? { mode: safeArgs.mode.trim() } : {}),
      ...(typeof safeArgs.title === "string" && safeArgs.title.trim() ? { title: safeArgs.title.trim() } : {}),
      ...(Array.isArray(safeArgs.claimTasks) ? { claimTasks: safeArgs.claimTasks } : {}),
    });
  }

  if (name === "im_read_messages") {
    const qs = new URLSearchParams();
    if (typeof safeArgs.pluginId === "string" && safeArgs.pluginId.trim()) {
      qs.set("pluginId", safeArgs.pluginId.trim());
    }
    if (typeof safeArgs.query === "string" && safeArgs.query.trim()) {
      qs.set("query", safeArgs.query.trim());
    }
    if (typeof safeArgs.limit === "number" && Number.isFinite(safeArgs.limit)) {
      qs.set("limit", String(Math.max(1, Math.min(100, Math.round(safeArgs.limit)))));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return await callServer("GET", `/api/internal/im/messages${suffix}`);
  }

  if (name === "schedule_wakeup") {
    return await callServer("POST", "/api/internal/wakeups", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      subscriberBotId: safeArgs.subscriberBotId || DEFAULT_BOT_ID,
      triggerKind: safeArgs.triggerKind,
      ...(typeof safeArgs.targetBotId === "string" ? { targetBotId: safeArgs.targetBotId } : {}),
      ...(typeof safeArgs.targetProcessId === "string" ? { targetProcessId: safeArgs.targetProcessId } : {}),
      ...(typeof safeArgs.targetFilePath === "string" ? { targetFilePath: safeArgs.targetFilePath } : {}),
      ...(typeof safeArgs.delaySeconds === "number" ? { delaySeconds: safeArgs.delaySeconds } : {}),
      ...(typeof safeArgs.triggerAt === "number" ? { triggerAt: safeArgs.triggerAt } : {}),
      instruction: typeof safeArgs.instruction === "string" ? safeArgs.instruction : "",
      createdBy: "bot",
    });
  }

  if (name === "save_memory") {
    return await callServer("POST", "/api/internal/memory/save", {
      scope: safeArgs.scope,
      content: typeof safeArgs.content === "string" ? safeArgs.content : "",
      action: safeArgs.action === "replace" ? "replace" : "append",
      botId: safeArgs.botId || DEFAULT_BOT_ID,
    });
  }

  if (name === "start_interview_card") {
    return await callServer("POST", "/api/interview/start", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      botId: safeArgs.botId || DEFAULT_BOT_ID,
      topic: typeof safeArgs.topic === "string" ? safeArgs.topic : "",
      ...(Array.isArray(safeArgs.questions) ? { questions: safeArgs.questions } : {}),
    });
  }

  if (name === "commit_design_spec") {
    return await callServer("POST", "/api/design-spec/commit", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      botId: safeArgs.botId || DEFAULT_BOT_ID,
      ...(typeof safeArgs.title === "string" ? { title: safeArgs.title } : {}),
      specMarkdown: typeof safeArgs.specMarkdown === "string" ? safeArgs.specMarkdown : "",
      ...(typeof safeArgs.projectId === "string" ? { projectId: safeArgs.projectId } : {}),
      ...(typeof safeArgs.autoWakeExecution === "boolean"
        ? { autoWakeExecution: safeArgs.autoWakeExecution }
        : {}),
    });
  }

  if (name === "create_workflow_net") {
    return await callServer("POST", "/api/workflow-nets/generate", {
      prompt: typeof safeArgs.prompt === "string" ? safeArgs.prompt : "",
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID || null,
      ...(typeof safeArgs.projectId === "string" ? { projectId: safeArgs.projectId } : {}),
      createdBy: "bot",
      ...(DEFAULT_BOT_ID ? { initiatorBotId: DEFAULT_BOT_ID } : {}),
    });
  }

  if (name === "run_workflow_net") {
    return await callServer("POST", "/api/internal/collab/run-workflow-net", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID || null,
      ...(DEFAULT_BOT_ID ? { initiatorBotId: DEFAULT_BOT_ID } : {}),
      ...(typeof safeArgs.netId === "string" && safeArgs.netId.trim() ? { netId: safeArgs.netId.trim() } : {}),
      ...(typeof safeArgs.netName === "string" && safeArgs.netName.trim() ? { netName: safeArgs.netName.trim() } : {}),
      ...(typeof safeArgs.triggerInput === "string" ? { triggerInput: safeArgs.triggerInput } : {}),
      ...(Array.isArray(safeArgs.dynamicBlocks) ? { dynamicBlocks: safeArgs.dynamicBlocks } : {}),
    });
  }

  if (name === "list_workflow_nets") {
    const res = await callServer("GET", "/api/workflow-nets");
    if (res && Array.isArray(res.nets)) {
      return {
        ok: true,
        nets: res.nets.map((net) => ({
          id: net.id,
          name: net.name,
          description: net.description || "",
          kind: net.kind,
          enabled: net.enabled,
          nodes: Array.isArray(net.nodes)
            ? net.nodes.map((n) => ({
                id: n.id,
                type: n.type,
                label: n.label,
                ...(n.config?.blockKind ? { blockKind: n.config.blockKind } : {}),
              }))
            : [],
        })),
      };
    }
    return res;
  }

  if (name === "update_workflow_net") {
    let targetNetId = typeof safeArgs.netId === "string" ? safeArgs.netId.trim() : "";
    let existingNetName = "";
    if (!targetNetId && typeof safeArgs.netName === "string" && safeArgs.netName.trim()) {
      const lower = safeArgs.netName.trim().toLowerCase();
      const listed = await callServer("GET", "/api/workflow-nets");
      const nets = Array.isArray(listed?.nets) ? listed.nets : [];
      const found =
        nets.find((n) => String(n?.name || "").trim().toLowerCase() === lower) ??
        nets.find((n) => String(n?.name || "").trim().toLowerCase().includes(lower));
      if (found?.id) {
        targetNetId = String(found.id);
        existingNetName = String(found.name || "");
      }
    }
    if (!targetNetId) {
      return { ok: false, error: "Workflow Net not found (provide a valid netId or netName)." };
    }
    const patchBody = {};
    if (typeof safeArgs.name === "string" && safeArgs.name.trim()) patchBody.name = safeArgs.name.trim();
    if ("description" in safeArgs) patchBody.description = typeof safeArgs.description === "string" ? safeArgs.description : "";
    if (safeArgs.kind === "standing" || safeArgs.kind === "run") patchBody.kind = safeArgs.kind;
    if (typeof safeArgs.enabled === "boolean") patchBody.enabled = safeArgs.enabled;
    if (safeArgs.nodes !== undefined) {
      patchBody.nodes = safeArgs.nodes;
      if (Array.isArray(safeArgs.edges)) patchBody.edges = safeArgs.edges;
    } else if (Array.isArray(safeArgs.modules)) {
      patchBody.nodes = {
        kind: "modular_lanes_v1",
        spec: {
          ...(typeof safeArgs.name === "string" && safeArgs.name.trim()
            ? { name: safeArgs.name.trim() }
            : existingNetName
              ? { name: existingNetName }
              : {}),
          modules: safeArgs.modules,
          ...(Array.isArray(safeArgs.lanes) ? { lanes: safeArgs.lanes } : {}),
          ...(safeArgs.nodeConfigs && typeof safeArgs.nodeConfigs === "object"
            ? { nodeConfigs: safeArgs.nodeConfigs }
            : {}),
          ...(typeof safeArgs.maxReworkRounds === "number" ? { maxReworkRounds: safeArgs.maxReworkRounds } : {}),
        },
      };
    } else if (Array.isArray(safeArgs.edges)) {
      patchBody.edges = safeArgs.edges;
    }
    return await callServer("PATCH", `/api/workflow-nets/${encodeURIComponent(targetNetId)}`, patchBody);
  }

  if (name === "delete_workflow_net") {
    let targetNetId = typeof safeArgs.netId === "string" ? safeArgs.netId.trim() : "";
    if (!targetNetId && typeof safeArgs.netName === "string" && safeArgs.netName.trim()) {
      const lower = safeArgs.netName.trim().toLowerCase();
      const listed = await callServer("GET", "/api/workflow-nets");
      const nets = Array.isArray(listed?.nets) ? listed.nets : [];
      const found =
        nets.find((n) => String(n?.name || "").trim().toLowerCase() === lower) ??
        nets.find((n) => String(n?.name || "").trim().toLowerCase().includes(lower));
      if (found?.id) {
        targetNetId = String(found.id);
      }
    }
    if (!targetNetId) {
      return { ok: false, error: "Workflow Net not found (provide a valid netId or netName)." };
    }
    return await callServer("DELETE", `/api/workflow-nets/${encodeURIComponent(targetNetId)}`);
  }

  if (name === "run_ephemeral_workflow") {
    const taskPrompt =
      typeof safeArgs.taskPrompt === "string"
        ? safeArgs.taskPrompt
        : typeof safeArgs.triggerInput === "string"
          ? safeArgs.triggerInput
          : "";
    return await callServer("POST", "/api/workflow-nets/run-ephemeral", {
      name: typeof safeArgs.name === "string" && safeArgs.name.trim() ? safeArgs.name.trim() : "临时工作流",
      ...(typeof safeArgs.description === "string" && safeArgs.description.trim()
        ? { description: safeArgs.description.trim() }
        : {}),
      taskPrompt,
      triggerInput: taskPrompt,
      nodes: Array.isArray(safeArgs.nodes) ? safeArgs.nodes : [],
      ...(Array.isArray(safeArgs.edges) ? { edges: safeArgs.edges } : {}),
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID || null,
      createdBy: "bot",
      ...(DEFAULT_BOT_ID ? { initiatorBotId: DEFAULT_BOT_ID } : {}),
      ...(typeof safeArgs.dryRun === "boolean" ? { dryRun: safeArgs.dryRun } : {}),
      ...(typeof safeArgs.async === "boolean" ? { async: safeArgs.async } : {}),
    });
  }

  if (name === "dispatch_parallel_tasks") {
    return await callServer("POST", "/api/internal/collab/dispatch-parallel", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      fromBotId: safeArgs.fromBotId || DEFAULT_BOT_ID,
      tasks: Array.isArray(safeArgs.tasks) ? safeArgs.tasks : [],
      ...(typeof safeArgs.title === "string" && safeArgs.title.trim() ? { title: safeArgs.title.trim() } : {}),
    });
  }

  if (name === "start_blind_review") {
    return await callServer("POST", "/api/internal/collab/blind-review", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      fromBotId: safeArgs.fromBotId || DEFAULT_BOT_ID,
      prompt: typeof safeArgs.prompt === "string" ? safeArgs.prompt : "",
      ...(typeof safeArgs.title === "string" && safeArgs.title.trim() ? { title: safeArgs.title.trim() } : {}),
      ...(Array.isArray(safeArgs.botIds) ? { botIds: safeArgs.botIds } : {}),
      ...(Array.isArray(safeArgs.botNames) ? { botNames: safeArgs.botNames } : {}),
    });
  }

  if (name === "start_task_loop") {
    return await callServer("POST", "/api/internal/collab/start-loop", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      botId: safeArgs.botId || DEFAULT_BOT_ID,
      goal: typeof safeArgs.goal === "string" ? safeArgs.goal : "",
      ...(typeof safeArgs.verifyCommand === "string" && safeArgs.verifyCommand.trim()
        ? { verifyCommand: safeArgs.verifyCommand.trim() }
        : {}),
      ...(typeof safeArgs.maxRounds === "number" && Number.isFinite(safeArgs.maxRounds)
        ? { maxRounds: safeArgs.maxRounds }
        : {}),
    });
  }

  if (name === "contact_member") {
    return await callServer("POST", "/api/internal/collab/contact-member", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      fromBotId: safeArgs.fromBotId || DEFAULT_BOT_ID,
      ...(typeof safeArgs.botId === "string" && safeArgs.botId.trim() ? { botId: safeArgs.botId.trim() } : {}),
      ...(typeof safeArgs.botName === "string" && safeArgs.botName.trim()
        ? { botName: safeArgs.botName.trim() }
        : {}),
      ...(typeof safeArgs.targetGroup === "string" && safeArgs.targetGroup.trim()
        ? { targetGroup: safeArgs.targetGroup.trim() }
        : {}),
      ...(typeof safeArgs.groupName === "string" && safeArgs.groupName.trim()
        ? { groupName: safeArgs.groupName.trim() }
        : {}),
      message: typeof safeArgs.message === "string" ? safeArgs.message : "",
    });
  }

  if (name === "manage_heartbeat") {
    return await callServer("POST", "/api/internal/collab/manage-heartbeat", safeArgs);
  }

  if (name === "browser_status") {
    const roomId = (typeof safeArgs.roomId === "string" && safeArgs.roomId.trim()) || DEFAULT_THREAD_ID;
    const qs = roomId ? `?roomId=${encodeURIComponent(roomId)}` : "";
    return await callServer("GET", `/api/browser/status${qs}`);
  }

  if (name === "browser_navigate") {
    const roomId = (typeof safeArgs.roomId === "string" && safeArgs.roomId.trim()) || DEFAULT_THREAD_ID;
    const botName = (typeof safeArgs.botName === "string" && safeArgs.botName.trim()) || DEFAULT_BOT_NAME;
    const botId = (typeof safeArgs.botId === "string" && safeArgs.botId.trim()) || DEFAULT_BOT_ID;
    const approvedCardId =
      typeof safeArgs.approvedCardId === "string" && safeArgs.approvedCardId.trim()
        ? safeArgs.approvedCardId.trim()
        : undefined;
    return await callServer("POST", "/api/browser/navigate", {
      url: typeof safeArgs.url === "string" ? safeArgs.url : "",
      ...(roomId ? { roomId } : {}),
      ...(botId ? { botId } : {}),
      ...(botName ? { botName } : {}),
      ...(approvedCardId ? { approvedCardId } : {}),
      ...(safeArgs.revealScreen === true ? { revealScreen: true } : {}),
    });
  }

  if (name === "browser_screenshot") {
    const qs = new URLSearchParams();
    const roomId = (typeof safeArgs.roomId === "string" && safeArgs.roomId.trim()) || DEFAULT_THREAD_ID;
    if (roomId) qs.set("roomId", roomId);
    if (safeArgs.format === "png" || safeArgs.format === "jpeg") qs.set("format", safeArgs.format);
    if (typeof safeArgs.quality === "number" && Number.isFinite(safeArgs.quality)) {
      qs.set("quality", String(Math.round(safeArgs.quality)));
    }
    if (safeArgs.revealScreen === true) {
      qs.set("revealScreen", "true");
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return await callServer("GET", `/api/browser/screenshot${suffix}`);
  }

  if (name === "browser_action") {
    const roomId = (typeof safeArgs.roomId === "string" && safeArgs.roomId.trim()) || DEFAULT_THREAD_ID;
    const botName = (typeof safeArgs.botName === "string" && safeArgs.botName.trim()) || DEFAULT_BOT_NAME;
    const botId = (typeof safeArgs.botId === "string" && safeArgs.botId.trim()) || DEFAULT_BOT_ID;
    const approvedCardId =
      typeof safeArgs.approvedCardId === "string" && safeArgs.approvedCardId.trim()
        ? safeArgs.approvedCardId.trim()
        : undefined;
    return await callServer("POST", "/api/browser/action", {
      ...safeArgs,
      ...(roomId ? { roomId } : {}),
      ...(botId ? { botId } : {}),
      ...(botName ? { botName } : {}),
      ...(approvedCardId ? { approvedCardId } : {}),
      ...(safeArgs.revealScreen === true ? { revealScreen: true } : { revealScreen: false }),
    });
  }

  if (name === "browser_fill_credential") {
    const roomId =
      (typeof safeArgs.roomId === "string" && safeArgs.roomId.trim()) ||
      (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) ||
      DEFAULT_THREAD_ID;
    const botId =
      (typeof safeArgs.botId === "string" && safeArgs.botId.trim()) ||
      DEFAULT_BOT_ID ||
      "bot_assistant";
    const botName =
      (typeof safeArgs.botName === "string" && safeArgs.botName.trim()) ||
      DEFAULT_BOT_NAME;
    return await callServer("POST", "/api/tools/invoke", {
      tool: "browser_fill_credential",
      botId,
      ...(roomId ? { threadId: roomId } : {}),
      args: {
        ...(roomId ? { roomId } : {}),
        ...(botName ? { botName } : {}),
        credRefId: typeof safeArgs.credRefId === "string" ? safeArgs.credRefId.trim() : "",
        ...(typeof safeArgs.submit === "boolean" ? { submit: safeArgs.submit } : {}),
      },
    });
  }

  if (name === "miniapp_read_page") {
    const threadId = (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) || DEFAULT_THREAD_ID;
    return await callServer("POST", "/api/internal/collab/miniapp-dom", {
      action: "read_page",
      ...(typeof safeArgs.appId === "string" && safeArgs.appId.trim() ? { appId: safeArgs.appId.trim() } : {}),
      ...(typeof safeArgs.selector === "string" && safeArgs.selector.trim() ? { selector: safeArgs.selector.trim() } : {}),
      ...(threadId ? { threadId } : {}),
    });
  }

  if (name === "miniapp_action") {
    const threadId = (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) || DEFAULT_THREAD_ID;
    return await callServer("POST", "/api/internal/collab/miniapp-dom", {
      action: typeof safeArgs.action === "string" ? safeArgs.action.trim() : "",
      ...(typeof safeArgs.selector === "string" ? { selector: safeArgs.selector } : {}),
      ...(typeof safeArgs.text === "string" ? { text: safeArgs.text } : {}),
      ...(typeof safeArgs.url === "string" ? { url: safeArgs.url } : {}),
      ...(typeof safeArgs.script === "string" ? { script: safeArgs.script } : {}),
      ...(typeof safeArgs.appId === "string" && safeArgs.appId.trim() ? { appId: safeArgs.appId.trim() } : {}),
      ...(threadId ? { threadId } : {}),
    });
  }

  if (name === "workflow_progress") {
    const threadId = (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) || DEFAULT_THREAD_ID;
    const botId = (typeof safeArgs.botId === "string" && safeArgs.botId.trim()) || DEFAULT_BOT_ID;
    return await callServer("POST", "/api/internal/workflow-progress", {
      ...safeArgs,
      ...(threadId ? { threadId } : {}),
      ...(botId ? { botId } : {}),
    });
  }

  if (name === "upsert_script_routine" || name === "register_script_routine") {
    const routineId = typeof safeArgs.id === "string" && safeArgs.id.trim() ? safeArgs.id.trim() : "";
    const payload = {
      name: typeof safeArgs.name === "string" ? safeArgs.name.trim() : "",
      command: typeof safeArgs.command === "string" ? safeArgs.command.trim() : "",
      ...(typeof safeArgs.cwd === "string" && safeArgs.cwd.trim() ? { cwd: safeArgs.cwd.trim() } : {}),
      ...(typeof safeArgs.schedule === "string" && safeArgs.schedule.trim()
        ? { schedule: safeArgs.schedule.trim() }
        : {}),
      ...(typeof safeArgs.miniAppId === "string" && safeArgs.miniAppId.trim()
        ? { miniAppId: safeArgs.miniAppId.trim() }
        : {}),
      ...(typeof safeArgs.description === "string" && safeArgs.description.trim()
        ? { description: safeArgs.description.trim() }
        : {}),
      ...(typeof safeArgs.enabled === "boolean" ? { enabled: safeArgs.enabled } : {}),
      ...(safeArgs.notifyTarget === "owner_only" ||
      safeArgs.notifyTarget === "room_all" ||
      safeArgs.notifyTarget === "specific_members"
        ? { notifyTarget: safeArgs.notifyTarget }
        : {}),
      ...(Array.isArray(safeArgs.notifyMemberIds)
        ? {
            notifyMemberIds: safeArgs.notifyMemberIds
              .map((id) => (typeof id === "string" ? id.trim() : ""))
              .filter(Boolean),
          }
        : {}),
    };
    if (routineId) {
      return await callServer("PATCH", `/api/script-routines/${encodeURIComponent(routineId)}`, payload);
    }
    return await callServer("POST", "/api/script-routines", payload);
  }

  if (name === "list_script_routines") {
    const miniAppId = typeof safeArgs.miniAppId === "string" && safeArgs.miniAppId.trim() ? safeArgs.miniAppId.trim() : "";
    const qs = miniAppId ? `?miniAppId=${encodeURIComponent(miniAppId)}` : "";
    return await callServer("GET", `/api/script-routines${qs}`);
  }

  if (name === "read_skill") {
    const skillId = typeof safeArgs.skillId === "string" ? safeArgs.skillId.trim() : "";
    if (!skillId) {
      return { ok: false, error: "skillId is required" };
    }
    return await callServer("GET", `/api/internal/skills/${encodeURIComponent(skillId)}`);
  }

  if (name === "upsert_skill") {
    const threadId = (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) || DEFAULT_THREAD_ID;
    return await callServer("POST", "/api/tools/invoke", {
      tool: "upsert_skill",
      botId: DEFAULT_BOT_ID || "bot_assistant",
      ...(threadId ? { threadId } : {}),
      args: safeArgs,
    });
  }

  if (name === "assistant_watchlist_read" || name === "assistant_watchlist_upsert") {
    return await callServer("POST", "/api/tools/invoke", {
      tool: name,
      botId: DEFAULT_BOT_ID || "bot_assistant",
      ...(DEFAULT_THREAD_ID ? { threadId: DEFAULT_THREAD_ID } : {}),
      args: safeArgs,
    });
  }

  if (name === "render_pdf_template") {
    const threadId = (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) || DEFAULT_THREAD_ID;
    return await callServer("POST", "/api/tools/invoke", {
      tool: "render_pdf_template",
      botId: DEFAULT_BOT_ID || "bot_assistant",
      ...(threadId ? { threadId } : {}),
      args: safeArgs,
    });
  }

  if (name === "import_local_files_to_docs") {
    const threadId = (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) || DEFAULT_THREAD_ID;
    return await callServer("POST", "/api/tools/invoke", {
      tool: "import_local_files_to_docs",
      botId: DEFAULT_BOT_ID || "bot_assistant",
      ...(threadId ? { threadId } : {}),
      args: safeArgs,
    });
  }

  if (name === "list_docs" || name === "read_doc" || name === "create_doc" || name === "update_doc" || name === "doc_apply_ops" || name === "sheet_apply_ops" || name === "board_apply_ops" || name === "design_apply_ops" || name === "slide_apply_ops" || name === "media_read_project" || name === "media_apply_ops" || name === "propose_file_ops") {
    const threadId = (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) || DEFAULT_THREAD_ID;
    return await callServer("POST", "/api/tools/invoke", {
      tool: name,
      botId: DEFAULT_BOT_ID || "bot_assistant",
      ...(threadId ? { threadId } : {}),
      args: safeArgs,
    });
  }

  if (name === "send_notifier_message") {
    const target = typeof safeArgs.target === "string" ? safeArgs.target.trim() : "";
    return await callServer("POST", "/api/internal/notify", {
      ...(target ? { target } : DEFAULT_THREAD_ID ? { threadId: DEFAULT_THREAD_ID } : {}),
      senderName: safeArgs.senderName,
      text: safeArgs.text,
      ...(typeof safeArgs.badge === "string" ? { badge: safeArgs.badge } : {}),
      ...(typeof safeArgs.color === "string" ? { color: safeArgs.color } : {}),
      ...(safeArgs.notifyTarget === "owner_only" ||
      safeArgs.notifyTarget === "room_all" ||
      safeArgs.notifyTarget === "specific_members"
        ? { notifyTarget: safeArgs.notifyTarget }
        : {}),
      ...(Array.isArray(safeArgs.notifyMemberIds)
        ? {
            notifyMemberIds: safeArgs.notifyMemberIds
              .map((id) => (typeof id === "string" ? id.trim() : ""))
              .filter(Boolean),
          }
        : {}),
    });
  }

  if (name === "search_emails") {
    return await callServer("POST", "/api/emails/search", {
      ...(typeof safeArgs.query === "string" ? { query: safeArgs.query } : {}),
      ...(typeof safeArgs.maxResults === "number" ? { maxResults: safeArgs.maxResults } : {}),
    });
  }

  if (name === "push_inbox_item") {
    return await callServer("POST", "/api/inbox/push", {
      title: safeArgs.title,
      summary: safeArgs.summary,
      ...(typeof safeArgs.severity === "string" ? { severity: safeArgs.severity } : {}),
      ...(typeof safeArgs.appSlug === "string" ? { appSlug: safeArgs.appSlug } : {}),
      ...(typeof safeArgs.threadId === "string" ? { threadId: safeArgs.threadId } : DEFAULT_THREAD_ID ? { threadId: DEFAULT_THREAD_ID } : {}),
      ...(typeof safeArgs.attachmentPath === "string" ? { attachmentPath: safeArgs.attachmentPath } : {}),
    });
  }

  if (name === "upload_local_file_to_docs") {
    return await callServer("POST", "/api/docs/upload-local", {
      filePath: safeArgs.filePath,
      ...(typeof safeArgs.title === "string" ? { title: safeArgs.title } : {}),
      ...(typeof safeArgs.category === "string" ? { category: safeArgs.category } : {}),
      ...(typeof safeArgs.parentId === "string" ? { parentId: safeArgs.parentId } : {}),
    });
  }

  if (name === "macos_ui_tree" || name === "macos_ui_action" || name === "macos_jxa_run") {
    // Security: the bot/thread identity whose os_control policy is evaluated is bound to this MCP
    // session (THREEPACE_BOT_ID / THREEPACE_THREAD_ID). Caller-supplied botId/threadId are ignored so
    // a restricted bot cannot borrow another bot's allowOsControl policy.
    if (!DEFAULT_BOT_ID) {
      return { ok: false, error: `${name} requires a session-bound bot identity (THREEPACE_BOT_ID)` };
    }
    const {
      botId: _ignoredBotId,
      threadId: _ignoredThreadId,
      approvedCardId: rawApprovedCardId,
      callerUserId: _ignoredCallerUserId,
      ...toolArgs
    } = safeArgs;
    return await callServer("POST", "/api/tools/invoke", {
      tool: name,
      botId: DEFAULT_BOT_ID,
      ...(DEFAULT_THREAD_ID ? { threadId: DEFAULT_THREAD_ID } : {}),
      ...(typeof rawApprovedCardId === "string" && rawApprovedCardId.trim()
        ? { approvedCardId: rawApprovedCardId.trim() }
        : {}),
      args: toolArgs,
    });
  }

  if (name === "compile_and_dispatch_workflow") {
    return await callServer("POST", "/api/internal/workflow/compile-and-dispatch", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      botId: safeArgs.botId || DEFAULT_BOT_ID,
      ...(typeof safeArgs.mode === "string" ? { mode: safeArgs.mode } : {}),
      title: typeof safeArgs.title === "string" ? safeArgs.title : "未命名工作流",
      ...(typeof safeArgs.summary === "string" ? { summary: safeArgs.summary } : {}),
      ...(Array.isArray(safeArgs.steps) ? { steps: safeArgs.steps } : {}),
      ...(Array.isArray(safeArgs.waves) ? { waves: safeArgs.waves } : {}),
      ...(safeArgs.notifyOnComplete && typeof safeArgs.notifyOnComplete === "object"
        ? { notifyOnComplete: safeArgs.notifyOnComplete }
        : {}),
      ...(typeof safeArgs.forceExecute === "boolean" ? { forceExecute: safeArgs.forceExecute } : {}),
    });
  }

  if (name === "propose_workflow") {
    return await callServer("POST", "/api/internal/workflow/propose", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      botId: safeArgs.botId || DEFAULT_BOT_ID,
      ...(typeof safeArgs.mode === "string" ? { mode: safeArgs.mode } : {}),
      title: typeof safeArgs.title === "string" ? safeArgs.title : "待开工工作流",
      ...(typeof safeArgs.summary === "string" ? { summary: safeArgs.summary } : {}),
      ...(typeof safeArgs.approvalRequired === "boolean" ? { approvalRequired: safeArgs.approvalRequired } : {}),
      ...(typeof safeArgs.planMode === "string" ? { planMode: safeArgs.planMode } : {}),
      ...(typeof safeArgs.executeMode === "string" ? { executeMode: safeArgs.executeMode } : {}),
      ...(typeof safeArgs.verifyMode === "string" ? { verifyMode: safeArgs.verifyMode } : {}),
      ...(typeof safeArgs.verifyModel === "string" ? { verifyModel: safeArgs.verifyModel } : {}),
      ...(typeof safeArgs.verifyBotName === "string" ? { verifyBotName: safeArgs.verifyBotName } : {}),
      ...(Array.isArray(safeArgs.skills) ? { skills: safeArgs.skills } : {}),
      ...(Array.isArray(safeArgs.thinkingModules) ? { thinkingModules: safeArgs.thinkingModules } : {}),
      ...(Array.isArray(safeArgs.steps) ? { steps: safeArgs.steps } : {}),
      ...(Array.isArray(safeArgs.waves) ? { waves: safeArgs.waves } : {}),
      ...(safeArgs.notifyOnComplete && typeof safeArgs.notifyOnComplete === "object"
        ? { notifyOnComplete: safeArgs.notifyOnComplete }
        : {}),
    });
  }

  if (name === "steer_workflow") {
    return await callServer("POST", "/api/internal/workflow/steer", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      ...(typeof safeArgs.taskLineId === "string" && safeArgs.taskLineId.trim()
        ? { taskLineId: safeArgs.taskLineId.trim() }
        : {}),
      ...(typeof safeArgs.botId === "string" && safeArgs.botId.trim()
        ? { botId: safeArgs.botId.trim() }
        : {}),
      instruction: typeof safeArgs.instruction === "string" ? safeArgs.instruction : "",
      ...(Array.isArray(safeArgs.addSteps) ? { addSteps: safeArgs.addSteps } : {}),
    });
  }

  if (name === "stop_workflow") {
    return await callServer("POST", "/api/internal/workflow/stop", {
      threadId: safeArgs.threadId || DEFAULT_THREAD_ID,
      ...(typeof safeArgs.taskLineId === "string" && safeArgs.taskLineId.trim()
        ? { taskLineId: safeArgs.taskLineId.trim() }
        : {}),
      ...(typeof safeArgs.botId === "string" && safeArgs.botId.trim()
        ? { botId: safeArgs.botId.trim() }
        : {}),
    });
  }

  if (name === "create_language_pack") {
    return await callServer("POST", "/api/i18n/packs/import", {
      locale: typeof safeArgs.locale === "string" ? safeArgs.locale.trim() : "",
      name: typeof safeArgs.name === "string" ? safeArgs.name.trim() : "",
      nativeName: typeof safeArgs.nativeName === "string" ? safeArgs.nativeName.trim() : "",
      ...(typeof safeArgs.systemPrompt === "string" && safeArgs.systemPrompt.trim()
        ? { systemPrompt: safeArgs.systemPrompt.trim() }
        : {}),
      ...(safeArgs.skills && typeof safeArgs.skills === "object" && !Array.isArray(safeArgs.skills)
        ? { skills: safeArgs.skills }
        : {}),
      strings:
        safeArgs.strings && typeof safeArgs.strings === "object" && !Array.isArray(safeArgs.strings)
          ? safeArgs.strings
          : {},
      ...(typeof safeArgs.ttsLang === "string" && safeArgs.ttsLang.trim()
        ? { ttsLang: safeArgs.ttsLang.trim() }
        : {}),
      author:
        typeof safeArgs.author === "string" && safeArgs.author.trim()
          ? safeArgs.author.trim()
          : DEFAULT_BOT_NAME || "AI",
      ...(typeof safeArgs.version === "string" && safeArgs.version.trim()
        ? { version: safeArgs.version.trim() }
        : {}),
      ...(safeArgs.activate === true ? { activate: true } : {}),
    });
  }

  if (name === "request_login_card") {
    const threadId =
      (typeof safeArgs.roomId === "string" && safeArgs.roomId.trim()) ||
      (typeof safeArgs.threadId === "string" && safeArgs.threadId.trim()) ||
      DEFAULT_THREAD_ID;
    const botId =
      (typeof safeArgs.botId === "string" && safeArgs.botId.trim()) ||
      DEFAULT_BOT_ID ||
      "bot_assistant";
    const botName =
      (typeof safeArgs.botName === "string" && safeArgs.botName.trim()) ||
      DEFAULT_BOT_NAME;
    const rawSite = typeof safeArgs.site === "string" ? safeArgs.site.trim() : "";
    const rawSiteName = typeof safeArgs.siteName === "string" ? safeArgs.siteName.trim() : "";
    const rawUrl =
      (typeof safeArgs.url === "string" && safeArgs.url.trim()) ||
      (typeof safeArgs.siteUrl === "string" && safeArgs.siteUrl.trim()) ||
      (typeof safeArgs.origin === "string" && safeArgs.origin.trim()) ||
      "";
    const rawTitle = typeof safeArgs.title === "string" ? safeArgs.title.trim() : "";
    const rawReason = typeof safeArgs.reason === "string" ? safeArgs.reason.trim() : "";
    const rawActionSummary = typeof safeArgs.actionSummary === "string" ? safeArgs.actionSummary.trim() : "";
    const looksLikeUrl = /^https?:\/\//i.test(rawSite);
    const siteName = rawSiteName || rawTitle || rawSite || rawUrl;
    const url = rawUrl || (looksLikeUrl ? rawSite : "");
    const actionSummary =
      rawActionSummary ||
      (rawTitle && rawReason && rawTitle !== rawReason ? `${rawTitle}：${rawReason}` : rawReason || rawTitle || undefined);
    return await callServer("POST", "/api/tools/invoke", {
      tool: "request_login_card",
      botId,
      ...(threadId ? { threadId } : {}),
      args: {
        ...(threadId ? { threadId } : {}),
        ...(botId ? { botId } : {}),
        ...(botName ? { botName } : {}),
        ...(typeof safeArgs.appId === "string" && safeArgs.appId.trim() ? { appId: safeArgs.appId.trim() } : {}),
        siteName,
        url,
        ...(Array.isArray(safeArgs.fields) ? { fields: safeArgs.fields } : {}),
        ...(safeArgs.canFetchEmailOtp === true ? { canFetchEmailOtp: true } : {}),
        ...(typeof safeArgs.emailHint === "string" && safeArgs.emailHint.trim()
          ? { emailHint: safeArgs.emailHint.trim() }
          : {}),
        ...(actionSummary ? { actionSummary } : {}),
        ...(safeArgs.autoReuse === true ? { autoReuse: true } : {}),
        ...(typeof safeArgs.rememberable === "boolean" ? { rememberable: safeArgs.rememberable } : {}),
        ...(typeof safeArgs.otpMode === "string" && safeArgs.otpMode.trim()
          ? { otpMode: safeArgs.otpMode.trim() }
          : {}),
        ...(typeof safeArgs.otpSourceHint === "string" && safeArgs.otpSourceHint.trim()
          ? { otpSourceHint: safeArgs.otpSourceHint.trim() }
          : {}),
      },
    });
  }

  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;
  // Notifications (no id) require no response
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === "initialize") {
      sendResult(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "threepace-collab", version: "1.0.0" },
      });
      return;
    }

    if (method === "ping") {
      sendResult(id, {});
      return;
    }

    if (method === "tools/list") {
      const readOnlyTurn = isTurnReadOnlyActive();
      const realMembersOnly = isRealMembersOnlyActive();
      const exposedTools = TOOLS.filter((t) => {
        if (DEPRECATED_HIDDEN_TOOLS.has(t.name)) return false;
        if (realMembersOnly && REAL_MEMBERS_ONLY_BLOCKED_TOOLS.has(t.name)) return false;
        if (readOnlyTurn && READ_ONLY_BLOCKED_MCP_TOOLS.has(t.name)) return false;
        return true;
      });
      sendResult(id, { tools: exposedTools });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      const output = await handleToolCall(toolName, toolArgs);
      const isError = output && output.ok === false;
      if (toolName === "browser_screenshot" && !isError && output && typeof output === "object") {
        const rawImage =
          typeof output.dataUrl === "string" && output.dataUrl.trim()
            ? output.dataUrl.trim()
            : typeof output.base64 === "string" && output.base64.trim()
              ? output.base64.trim()
              : typeof output.image === "string" && output.image.trim()
                ? output.image.trim()
                : "";
        if (rawImage) {
          let pureBase64 = "";
          let detectedMimeType =
            typeof output.mimeType === "string" && output.mimeType.startsWith("image/")
              ? output.mimeType
              : "image/jpeg";
          const dataUrlMatch = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(rawImage);
          if (dataUrlMatch) {
            detectedMimeType = dataUrlMatch[1];
            pureBase64 = dataUrlMatch[2].replace(/\s+/g, "");
          } else {
            pureBase64 = rawImage.replace(/\s+/g, "");
            if (typeof output.mimeType !== "string" || !output.mimeType.startsWith("image/")) {
              if (pureBase64.startsWith("iVBOR")) {
                detectedMimeType = "image/png";
              } else if (pureBase64.startsWith("UklGR")) {
                detectedMimeType = "image/webp";
              }
            }
          }
          if (pureBase64) {
            const { dataUrl: _d, base64: _b, image: _i, ...metadataWithoutBase64 } = output;
            sendResult(id, {
              content: [
                { type: "image", data: pureBase64, mimeType: detectedMimeType },
                { type: "text", text: JSON.stringify(metadataWithoutBase64) },
              ],
            });
            return;
          }
        }
      }
      sendResult(id, {
        content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        ...(isError ? { isError: true } : {}),
      });
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
});
