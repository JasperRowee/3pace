# 3pace Permanent Engineering Invariants

## 1. Mac ↔ iPhone Sync Invariant (NEVER Break Across Updates)
Whenever modifying `@3pace/mobile`, `@3pace/server`, or releasing `3pace.app`:
- **Preserve the `webReady` cold-boot handshake**: `packages/mobile/src/useStandaloneBridge.ts` MUST emit `{ action: "webReady" }` on mount, and never let a transient native `isConnected: false` clobber an actively open SSE stream (`sseOpenRef.current === true`).
- **Never persist ephemeral loopback proxy URLs**: `recordAlternateApiUrls()` in `packages/mobile/src/api.ts` MUST always filter/purge `127.0.0.1:<ephemeral_port>` (tsnet local proxy ports change on every app restart).
- **Always sync `MobileWeb` after `@3pace/mobile` changes**: Rebuild `packages/mobile` with `vite.standalone.config.ts` and copy `packages/mobile/dist-ios/.` into `/Users/sen/Code/3pace-mobile/ios/ThreePace/Resources/MobileWeb/` before building/installing `ThreePace.app`.
- **Pre-release smoke check**: Verify `GET /api/health` (`200 OK`), `GET /api/bootstrap?slim=1` (`200 OK`), and `GET /api/events` SSE with `Origin: threepace-app://localhost` before shipping.

## 2. Unified Hot Bubble & Workflow Attribution Invariant
- **1 Task = 1 Hot Bubble**: Consecutive messages from the same Bot in one task chain (plan, approval card, workflow `task_card`s, subtasks, continuations, final result) belong inside ONE unified Hot Bubble that stays hot (Bot color halo) while any child workflow/subtask/turn is running, and cools down once all finish.
- **Minimal front-desk hot bubble → complete cold bubble**: While a turn runs, show ONE compact front-desk status hot bubble (`real status + elapsed timer` + stop button) with no half-streamed text or heavy inline workflow cards; on finish, swap in place to ONE complete pure-white cold bubble with a collapsed-by-default footer (`工作流 · N 步` and `文件 · N`) that expands inline or focuses the right Task drawer.
- **Workflow attribution**: `leadBot`, `deliveryBot`, and `agent`/`parallel` nodes MUST prioritize `run.initiatorBotId || net.initiatorBotId` before falling back to group members, and avoid emitting redundant standalone `已全部完成` chat bubbles when a `msg_wfcard_<runId>` task card already exists.
- **「开工」button**: Only show on Bot messages where `needsStartApproval === true` AND triggered by local user `me` (regardless of local vs remote bot).

## 3. macOS Packaging & Background Safety
- Never spawn `/Applications/3pace.app/Contents/MacOS/3pace` as an MCP server or child script without `resolveNodeBinaryForChild()` (prefer system `node`; fallback MUST pass `ELECTRON_RUN_AS_NODE=1`) to prevent extra bouncing Dock icons.
- Script routines default to `notifyMode: "inbox_only"` (notify in Inbox/提醒, never spam group chats or auto-wake bots unless explicitly configured).

## 4. UI & Visual Design System (`DESIGN.md`)
- Always read `/Users/sen/Code/3pace/DESIGN.md` before making any UI, component, or CSS changes across `@3pace/ui`, `@3pace/desktop`, or `@3pace/mobile`.
- Follow the exact light/dark CSS tokens in `packages/ui/src/tokens.css` and obey every rule in the `DESIGN.md` Forbidden Anti-Patterns list.
