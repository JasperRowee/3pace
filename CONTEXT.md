# 3pace Domain Glossary (Chat & Workflow Runtime)

Canonical terms for the chat runtime, workflow orchestration, and hot-bubble lifecycle.

- **TurnPolicy**: The orthogonal policy snapshot resolved once per incoming message before any AI turn starts. Comprises three independent axes:
  - `collaborationMode`: `"discuss"` (read-only collaboration; proposes workflows instead of mutating) vs `"execute"` (executes or dispatches workflows directly).
  - `sandboxMode`: `"read_only"` vs `"workspace_write"` (physical tool and filesystem confinement).
  - `approvalPolicy`: `"ask"` vs `"auto"` (whether high-impact gates pause for human approval).
- **FrontSession**: A bot's lightweight, read-only conversational session (`sessionRole: "front"`). Answers questions, performs fast read-only lookups, or proposes/dispatches a `WorkflowRun` without mutating workspace files.
- **WorkerSession**: A bot's background execution session (`sessionRole: "worker"`, default concurrency 3) or an ephemeral temp-worker subagent that executes steps of a `WorkflowRun`.
- **WorkflowRun**: The single canonical execution record (`TaskLineItem` + `LiveTaskCardPayload`) compiled from a `ProposedWorkflowSpec`. Evolves in-place under a stable `taskLineId` across `proposed -> running -> awaiting_approval -> completed | cancelled`.
- **HotBubble**: The single unified bot message bubble in a thread that embeds optional natural-language prose plus the live `LiveTaskCardPayload` for a `WorkflowRun`. Never duplicates or vanishes once tool or workflow activity begins.
- **ReviewGate**: Optional downstream verification stage of a `WorkflowRun` (`none` | `self` | `independent` reviewer bot/model + automatic rework retry cap).
- **ApprovalGate**: Optional human sign-off checkpoint after execution/review before final delivery or release (`waiting` -> `approved` | `rework_requested`).
