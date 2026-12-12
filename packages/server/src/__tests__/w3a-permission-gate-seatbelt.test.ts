import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  decideTier,
  normalizeAutonomyMode,
  normalizePermissionPreset,
  presetToProfile,
  type PermissionPreset,
  type RiskTier,
  type TierVerdict,
} from "../../../kernel/src/turn-policy.ts";
import { ThreePaceStore } from "../db.ts";
import {
  clearActiveTurnPermission,
  registerActiveTurnPermission,
  resolveActivePermissionProfile,
} from "../chat/turn-policy.ts";
import {
  classifyToolRisk,
  computeApprovalFingerprint,
  consumeOnceGrant,
  evaluateGate,
  getApprovalAudit,
  isAllowedOutcome,
  recordOnceGrant,
  recordSessionGrant,
  requestApproval,
} from "../runtime/permission-gate.ts";
import {
  buildSeatbeltProfile,
  isSeatbeltAvailable,
  wrapWithSeatbelt,
} from "../runtime/seatbelt-sandbox.ts";
import {
  controlRealProcess,
  execRealProcessCommand,
  getTrackedProcessSandbox,
} from "../runtime/process-runner.ts";
import { resolveActionCard } from "../chat/review-actions.ts";
import {
  computeToolOperationFingerprint,
  invokeRegisteredTool,
  invokeShellExecAsync,
} from "../tool-registry.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

function createRestrictedOwnerStore(): {
  store: ThreePaceStore;
  botId: string;
  threadId: string;
  docId: string;
  appId: string;
} {
  const dir = makeTempDir("w3a-store-");
  const store = new ThreePaceStore(dir);
  let botId = "";
  let threadId = "";
  let docId = "";
  let appId = "";

  store.mutate("w3a_seed", (draft) => {
    let bot = draft.bots[0];
    if (!bot) {
      botId = "bot_w3a_1";
      threadId = "thr_w3a_1";
      bot = {
        id: botId,
        name: "W3A Bot",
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
      };
      draft.bots.push(bot);
      draft.threads.push({
        id: threadId,
        kind: "dm",
        targetId: botId,
        title: "W3A Bot",
        lastMessageAt: Date.now(),
        unread: 0,
      } as never);
      draft.messagesByThread[threadId] = [];
    } else {
      botId = bot.id;
      threadId = bot.dmThreadId || draft.threads[0]?.id || "thr_w3a_1";
      // Explicitly lock down callPolicy flags to verify owner + general L1 bypasses them
      bot.ownerId = draft.me.id;
      bot.callPolicy.allowShellExecution = false;
      bot.callPolicy.allowMiniAppWrite = false;
      bot.callPolicy.allowBrowserControl = false;
      bot.callPolicy.allowOsControl = false;
    }

    const existingDoc = draft.docs.find((d) => d.kind === "doc");
    if (existingDoc) {
      existingDoc.ownerId = draft.me.id;
      existingDoc.projectId = null;
      docId = existingDoc.id;
    } else {
      docId = "doc_w3a_1";
      draft.docs.push({
        id: docId,
        title: "W3A Test Doc",
        kind: "doc",
        content: "# Initial\n",
        ownerId: draft.me.id,
        projectId: null,
        visibility: "private",
        grants: [],
        updatedAt: Date.now(),
      } as never);
    }

    const existingApp = draft.miniApps[0];
    if (existingApp) {
      existingApp.sessionSignedIn = true;
      existingApp.writeRequiresConfirmCard = false;
      appId = existingApp.id;
    } else {
      appId = "app_w3a_1";
      draft.miniApps.push({
        id: appId,
        name: "W3A App",
        url: "https://app.example.com",
        sessionSignedIn: true,
        writeRequiresConfirmCard: false,
      } as never);
    }
  });

  return { store, botId, threadId, docId, appId };
}

describe("Track 3A — Unified Permission Layer (2-Knob + 4-Tier Risk + Gate + Seatbelt)", () => {
  describe("1. 4 tiers x 4 presets matrix (owner & non-owner, interactive & headless)", () => {
    const tiers: RiskTier[] = ["L0", "L1", "L2", "L3"];
    const presets: PermissionPreset[] = ["read_only", "approval", "general", "full_auto"];

    const expectedOwner: Record<RiskTier, Record<PermissionPreset, TierVerdict>> = {
      L0: { read_only: "allow", approval: "allow", general: "allow", full_auto: "allow" },
      L1: { read_only: "deny", approval: "ask", general: "allow", full_auto: "allow" },
      L2: { read_only: "deny", approval: "ask", general: "ask", full_auto: "allow" },
      L3: { read_only: "deny", approval: "ask", general: "ask", full_auto: "ask" },
    };

    const expectedNonOwner: Record<RiskTier, Record<PermissionPreset, TierVerdict>> = {
      L0: { read_only: "allow", approval: "allow", general: "allow", full_auto: "allow" },
      L1: { read_only: "deny", approval: "ask", general: "ask", full_auto: "ask" },
      L2: { read_only: "deny", approval: "ask", general: "ask", full_auto: "allow" },
      L3: { read_only: "deny", approval: "ask", general: "ask", full_auto: "ask" },
    };

    it("matches every cell of the 4x4 matrix for owner and non-owner", () => {
      for (const tier of tiers) {
        for (const preset of presets) {
          const profile = presetToProfile(preset, false);
          expect(decideTier(profile, tier, { isOwnerBot: true })).toBe(expectedOwner[tier][preset]);
          expect(decideTier(profile, tier, { isOwnerBot: false })).toBe(expectedNonOwner[tier][preset]);
        }
      }
    });

    it("turns every ask into deny when headless=true (approval='never')", () => {
      for (const tier of tiers) {
        for (const preset of presets) {
          const interactive = presetToProfile(preset, false);
          const headless = presetToProfile(preset, true);
          expect(headless.approval).toBe("never");
          for (const isOwnerBot of [true, false]) {
            const vInteractive = decideTier(interactive, tier, { isOwnerBot });
            const vHeadless = decideTier(headless, tier, { isOwnerBot });
            expect(vHeadless).toBe(vInteractive === "ask" ? "deny" : vInteractive);
          }
        }
      }
    });
  });

  describe("2. Owner on general: L0/L1 auto-allowed through invokeRegisteredTool with no ActionCard", () => {
    it("auto-executes git status (L0), pnpm test (L1), doc_edit (L1), and mini_app_write (L1)", () => {
      const { store, botId, threadId, docId, appId } = createRestrictedOwnerStore();

      const gitStatus = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "general",
        args: { command: "git status" },
      });
      expect(gitStatus.ok).toBe(true);
      expect(gitStatus.status).toBe("executed");
      expect(gitStatus.actionCard).toBeUndefined();
      expect(gitStatus.data?.tier).toBe("L0");
      expect(gitStatus.data?.enforcement).toBeDefined();

      const pnpmTest = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "general",
        args: { command: "pnpm test" },
      });
      expect(pnpmTest.ok).toBe(true);
      expect(pnpmTest.status).toBe("executed");
      expect(pnpmTest.actionCard).toBeUndefined();
      expect(pnpmTest.data?.tier).toBe("L1");

      const docEdit = invokeRegisteredTool(store, {
        tool: "doc_edit",
        botId,
        threadId,
        permissionMode: "general",
        args: { docId, mode: "append", content: "\nAdded by W3A" },
      });
      expect(docEdit.ok).toBe(true);
      expect(docEdit.status).toBe("executed");
      expect(docEdit.actionCard).toBeUndefined();

      const miniAppWrite = invokeRegisteredTool(store, {
        tool: "mini_app_write_with_card",
        botId,
        threadId,
        permissionMode: "general",
        args: { appId, actionSummary: "Update draft item" },
      });
      expect(miniAppWrite.ok).toBe(true);
      expect(miniAppWrite.status).toBe("executed");
      expect(miniAppWrite.actionCard).toBeUndefined();
    });

    it("resolves active turn permission mode registered from handoff and clears it afterward", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      registerActiveTurnPermission(threadId, botId, "discuss");
      try {
        const profile = resolveActivePermissionProfile({ threadId, botId });
        expect(profile.preset).toBe("read_only");
        expect(profile.sandbox).toBe("read_only");

        const denied = invokeRegisteredTool(store, {
          tool: "shell_exec",
          botId,
          threadId,
          args: { command: "pnpm test" },
        });
        expect(denied.ok).toBe(false);
        expect(denied.code).toBe("PERMISSION_TIER_DENIED");
      } finally {
        clearActiveTurnPermission(threadId, botId);
      }

      const afterClear = resolveActivePermissionProfile({ threadId, botId });
      expect(afterClear.preset).toBe("general");
    });
  });

  describe("3. L3 always asks even under full_auto; headless never rejects; once-grant is single-use", () => {
    it("asks for rm -rf ./x and git reset --hard even under full_auto", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();

      const rmRes = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        args: { command: "rm -rf ./x" },
      });
      expect(rmRes.ok).toBe(false);
      expect(rmRes.status).toBe("confirmation_required");
      expect(rmRes.actionCard).toBeDefined();

      const resetRes = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        args: { command: "git reset --hard" },
      });
      expect(resetRes.ok).toBe(false);
      expect(resetRes.status).toBe("confirmation_required");
      expect(resetRes.actionCard).toBeDefined();
    });

    it("rejects deterministically in headless (approval='never') mode without calling ask", async () => {
      let asked = false;
      const outcome = await requestApproval(
        {
          botId: "bot_1",
          callerUserId: "me",
          threadId: "thr_1",
          tool: "shell_exec",
          args: { command: "rm -rf ./x" },
          surface: "shell",
          profile: presetToProfile("full_auto", true),
          isOwnerBot: true,
        },
        async () => {
          asked = true;
          return "allowed_once";
        },
      );
      expect(outcome).toBe("rejected");
      expect(asked).toBe(false);
      expect(isAllowedOutcome(outcome)).toBe(false);
    });

    it("consumes a one-time grant exactly once and asks again on the second call", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      const args = { command: "rm -rf ./x" };
      const callerUserId = store.getSnapshot().me.id;
      const fp = computeToolOperationFingerprint("shell_exec", args, {
        callerUserId,
        threadId,
        botId,
        target: "",
      });

      recordOnceGrant(fp);
      const first = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        args,
      });
      expect(first.ok).toBe(true);
      expect(first.status).toBe("executed");

      const second = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        args,
      });
      expect(second.ok).toBe(false);
      expect(second.status).toBe("confirmation_required");
      expect(second.actionCard).toBeDefined();
      expect(consumeOnceGrant(fp)).toBe(false);
    });

    it("disqualifies piped/chained/subshell commands from L0 and never allows L3 session grants", () => {
      expect(classifyToolRisk("shell_exec", { command: "git status" }, "shell")).toBe("L0");
      expect(classifyToolRisk("shell_exec", { command: "git status | cat" }, "shell")).toBe("L1");
      expect(classifyToolRisk("shell_exec", { command: "ls; echo hi" }, "shell")).toBe("L1");
      expect(classifyToolRisk("shell_exec", { command: "pwd && echo hi" }, "shell")).toBe("L1");
      expect(classifyToolRisk("shell_exec", { command: "cat $(echo foo)" }, "shell")).toBe("L1");

      // Attempting to record an L3 session grant is ignored
      recordSessionGrant("thr_s", "bot_s", "L3" as unknown as "L2", "shell_exec");
      const decision = evaluateGate({
        botId: "bot_s",
        callerUserId: "me",
        threadId: "thr_s",
        tool: "shell_exec",
        args: { command: "git reset --hard" },
        surface: "shell",
        profile: presetToProfile("full_auto", false),
        isOwnerBot: true,
      });
      expect(decision.tier).toBe("L3");
      expect(decision.verdict).toBe("ask");
      expect(decision.sessionGrantHit).toBe(false);
    });
  });

  describe("4. Fail-closed isAllowedOutcome, abort cancellation, thrown ask, and paired audit", () => {
    it("isAllowedOutcome is strictly fail-closed", () => {
      expect(isAllowedOutcome("allowed_once")).toBe(true);
      expect(isAllowedOutcome("allowed_session")).toBe(true);
      expect(isAllowedOutcome(undefined)).toBe(false);
      expect(isAllowedOutcome(null)).toBe(false);
      expect(isAllowedOutcome("yes")).toBe(false);
      expect(isAllowedOutcome("approved")).toBe(false);
      expect(isAllowedOutcome("rejected")).toBe(false);
      expect(isAllowedOutcome("cancelled")).toBe(false);
      expect(isAllowedOutcome("unavailable")).toBe(false);
    });

    it("returns cancelled on aborted signal and writes paired audit entries with matching id", async () => {
      const controller = new AbortController();
      const beforeLen = getApprovalAudit().length;

      const promise = requestApproval(
        {
          botId: "bot_abort",
          callerUserId: "me",
          threadId: "thr_abort",
          tool: "shell_exec",
          args: { command: "git push origin main" },
          surface: "shell",
          profile: presetToProfile("general", false),
          isOwnerBot: true,
          signal: controller.signal,
        },
        () =>
          new Promise(() => {
            // never resolves; aborted by signal
          }),
      );

      controller.abort();
      const outcome = await promise;
      expect(outcome).toBe("cancelled");

      const entries = getApprovalAudit().slice(beforeLen);
      expect(entries.length).toBe(2);
      expect(entries[0]!.event).toBe("approval/asked");
      expect(entries[1]!.event).toBe("approval/decided");
      expect(entries[1]!.id).toBe(entries[0]!.id);
      expect(entries[1]!.outcome).toBe("cancelled");
    });

    it("returns unavailable when ask throws and writes paired audit entries", async () => {
      const beforeLen = getApprovalAudit().length;
      const outcome = await requestApproval(
        {
          botId: "bot_err",
          callerUserId: "me",
          threadId: "thr_err",
          tool: "shell_exec",
          args: { command: "git push origin main" },
          surface: "shell",
          profile: presetToProfile("general", false),
          isOwnerBot: true,
        },
        async () => {
          throw new Error("approval transport down");
        },
      );
      expect(outcome).toBe("unavailable");

      const entries = getApprovalAudit().slice(beforeLen);
      expect(entries.length).toBe(2);
      expect(entries[0]!.event).toBe("approval/asked");
      expect(entries[1]!.event).toBe("approval/decided");
      expect(entries[1]!.id).toBe(entries[0]!.id);
      expect(entries[1]!.outcome).toBe("unavailable");
    });
  });

  describe("5. One-time grant does not mutate bot.callPolicy or profile", () => {
    it("leaves bot.callPolicy and profile untouched after one-time grant execution", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      const beforePolicy = structuredClone(
        store.getSnapshot().bots.find((b) => b.id === botId)!.callPolicy,
      );
      const profileBefore = resolveActivePermissionProfile({ threadId, botId });

      const args = { command: "rm -rf ./tmp-one-shot" };
      const callerUserId = store.getSnapshot().me.id;
      recordOnceGrant(
        computeToolOperationFingerprint("shell_exec", args, {
          callerUserId,
          threadId,
          botId,
          target: "",
        }),
      );
      const res = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "general",
        args,
      });
      expect(res.ok).toBe(true);

      const afterPolicy = store.getSnapshot().bots.find((b) => b.id === botId)!.callPolicy;
      const profileAfter = resolveActivePermissionProfile({ threadId, botId });
      expect(afterPolicy).toEqual(beforePolicy);
      expect(profileAfter).toEqual(profileBefore);
    });
  });

  describe("6. Alias mapping and kernel MODE_ALIASES preservation", () => {
    it("maps preset aliases accurately and fails closed on unknown values", () => {
      expect(normalizePermissionPreset("default")).toBe("general");
      expect(normalizePermissionPreset("auto_internal")).toBe("general");
      expect(normalizePermissionPreset("general")).toBe("general");
      expect(normalizePermissionPreset("")).toBe("general");
      expect(normalizePermissionPreset(null)).toBe("general");
      expect(normalizePermissionPreset("discuss")).toBe("read_only");
      expect(normalizePermissionPreset("read_only")).toBe("read_only");
      expect(normalizePermissionPreset("approval")).toBe("approval");
      expect(normalizePermissionPreset("review_each")).toBe("approval");
      expect(normalizePermissionPreset("full_auto")).toBe("full_auto");
      // Fail-closed for unknown or prototype-pollution strings
      expect(normalizePermissionPreset("unknown_mode")).toBe("approval");
      expect(normalizePermissionPreset("constructor")).toBe("approval");
      expect(normalizePermissionPreset("__proto__")).toBe("approval");

      // Preserve existing kernel MODE_ALIASES (`default -> full_auto`)
      expect(normalizeAutonomyMode("default")).toBe("full_auto");
    });
  });

  describe("7. macOS Seatbelt sandbox profile & real sandbox-exec enforcement", () => {
    it("builds parameterized SBPL profiles without string-interpolating paths", () => {
      const roProfile = buildSeatbeltProfile("read_only", []);
      expect(roProfile).toBe(
        [
          "(version 1)",
          "(allow default)",
          "(deny file-write*)",
          '(allow file-write* (literal "/dev/null") (subpath "/dev/fd"))',
        ].join("\n"),
      );

      const wsProfile = buildSeatbeltProfile("workspace_write", [
        "/tmp/with \"quotes\" and (parens)",
        "/private/tmp",
      ]);
      expect(wsProfile).toContain('(subpath (param "ROOT"))');
      expect(wsProfile).toContain('(subpath (param "ROOT_1"))');
      expect(wsProfile).not.toContain('with "quotes"');
    });

    it("returns unchanged argv with enforcement='partial' on non-darwin", () => {
      const cmd = ["/bin/sh", "-c", "echo hi"];
      const plan = wrapWithSeatbelt(cmd, {
        mode: "workspace_write",
        workspaceRoot: "/tmp/ws",
        platform: "linux",
      });
      expect(plan.argv).toEqual(cmd);
      expect(plan.enforcement).toBe("partial");
      expect(plan.reason).toBeTruthy();

      const fullAccess = wrapWithSeatbelt(cmd, {
        mode: "danger_full_access",
        workspaceRoot: "/tmp/ws",
        platform: "linux",
      });
      expect(fullAccess.argv).toEqual(cmd);
      expect(fullAccess.enforcement).toBe("full");
    });

    it.runIf(process.platform === "darwin" && isSeatbeltAvailable())(
      "enforces workspace_write and read_only with real /usr/bin/sandbox-exec",
      () => {
        const wsRoot = makeTempDir("w3a-sb-root-");
        const okFile = path.join(wsRoot, "ok");
        const denyFile = path.join(os.homedir(), `w3a-deny-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

        try {
          // Under workspace_write: touch $ROOT/ok succeeds
          const planOk = wrapWithSeatbelt(["/bin/sh", "-c", `touch "${okFile}"`], {
            mode: "workspace_write",
            workspaceRoot: wsRoot,
          });
          expect(planOk.enforcement).toBe("full");
          const resOk = spawnSync(planOk.argv[0]!, planOk.argv.slice(1), { encoding: "utf8" });
          expect(resOk.status).toBe(0);
          expect(fs.existsSync(okFile)).toBe(true);

          // Under workspace_write: touch ~/w3a-deny-<rand> fails
          const planDenyHome = wrapWithSeatbelt(["/bin/sh", "-c", `touch "${denyFile}"`], {
            mode: "workspace_write",
            workspaceRoot: wsRoot,
          });
          const resDenyHome = spawnSync(planDenyHome.argv[0]!, planDenyHome.argv.slice(1), { encoding: "utf8" });
          expect(resDenyHome.status).not.toBe(0);
          expect(fs.existsSync(denyFile)).toBe(false);

          // Under read_only: both fail
          const roOkFile = path.join(wsRoot, "ro-fail");
          const planRoWs = wrapWithSeatbelt(["/bin/sh", "-c", `touch "${roOkFile}"`], {
            mode: "read_only",
            workspaceRoot: wsRoot,
          });
          const resRoWs = spawnSync(planRoWs.argv[0]!, planRoWs.argv.slice(1), { encoding: "utf8" });
          expect(resRoWs.status).not.toBe(0);
          expect(fs.existsSync(roOkFile)).toBe(false);

          const planRoHome = wrapWithSeatbelt(["/bin/sh", "-c", `touch "${denyFile}"`], {
            mode: "read_only",
            workspaceRoot: wsRoot,
          });
          const resRoHome = spawnSync(planRoHome.argv[0]!, planRoHome.argv.slice(1), { encoding: "utf8" });
          expect(resRoHome.status).not.toBe(0);
          expect(fs.existsSync(denyFile)).toBe(false);
        } finally {
          try {
            if (fs.existsSync(denyFile)) fs.unlinkSync(denyFile);
          } catch {
            // ignore
          }
        }
      },
    );
  });

  describe("8. P1 Security Fixes (Astra Track A Review)", () => {
    it("P1-1: shell_exec executes real commands via Seatbelt and process restarts retain sandbox", async () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      const wsRoot = makeTempDir("w3a-shell-ws-");
      store.mutate("mount_ws", (draft) => {
        draft.mountedFolders = [
          {
            id: "mf_w3a",
            name: "W3A Workspace",
            rootPath: wsRoot,
            createdAt: Date.now(),
          } as never,
        ];
      });

      const execRes = await invokeShellExecAsync(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "general",
        args: { command: "echo hello-seatbelt" },
      });
      expect(execRes.ok).toBe(true);
      expect(execRes.status).toBe("executed");
      expect(execRes.data?.exitCode).toBe(0);
      expect(String(execRes.data?.output ?? "")).toContain("hello-seatbelt");
      expect(execRes.data?.sandbox).toBe("workspace_write");
      expect(["full", "partial"]).toContain(execRes.data?.enforcement);
      expect(typeof execRes.data?.processId).toBe("string");

      // Process record retains Seatbelt sandbox across restarts
      const tracked = await execRealProcessCommand(store, {
        command: "echo restart-check",
        cwd: wsRoot,
        threadId,
        sandbox: { mode: "read_only", workspaceRoot: wsRoot },
      });
      expect(getTrackedProcessSandbox(tracked.process.id)).toEqual({
        mode: "read_only",
        workspaceRoot: wsRoot,
      });
      expect((tracked.process as { sandbox?: unknown }).sandbox).toEqual({
        mode: "read_only",
        workspaceRoot: wsRoot,
      });

      const restarted = await controlRealProcess(store, tracked.process.id, "restart");
      expect(restarted.ok).toBe(true);
      expect(getTrackedProcessSandbox(tracked.process.id)).toEqual({
        mode: "read_only",
        workspaceRoot: wsRoot,
      });
      expect(["full", "partial"]).toContain(restarted.enforcement);
    });

    it("P1-2: server-side active turn permission cannot be escalated by caller permissionMode", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      registerActiveTurnPermission(threadId, botId, "discuss");
      try {
        // Even when caller passes explicitMode="full_auto", server active turn ("discuss" -> read_only) wins
        const profile = resolveActivePermissionProfile({
          threadId,
          botId,
          explicitMode: "full_auto",
        });
        expect(profile.preset).toBe("read_only");
        expect(profile.sandbox).toBe("read_only");

        const denied = invokeRegisteredTool(store, {
          tool: "shell_exec",
          botId,
          threadId,
          permissionMode: "full_auto",
          args: { command: "echo should-not-run" },
        });
        expect(denied.ok).toBe(false);
        expect(denied.code).toBe("PERMISSION_TIER_DENIED");
      } finally {
        clearActiveTurnPermission(threadId, botId);
      }
    });

    it("P1-3: unused command arg cannot classify non-shell mutating tools as L0", () => {
      // Actual shell tools allowlist simple read-only commands as L0
      expect(classifyToolRisk("shell_exec", { command: "git status" }, "shell")).toBe("L0");
      expect(classifyToolRisk("run_command", { command: "ls" }, "shell")).toBe("L0");
      expect(classifyToolRisk("bash", { command: "pwd" }, "shell")).toBe("L0");

      // Non-shell mutating tools MUST NOT be downgraded to L0 even if they carry command="git status"
      expect(classifyToolRisk("local_repo_diff", { command: "git status", filePath: "src/a.ts" }, "shell")).toBe("L1");
      expect(classifyToolRisk("doc_edit", { command: "ls", docId: "doc_1" }, "doc_write")).toBe("L1");
      expect(classifyToolRisk("create_doc", { command: "git status", title: "x" }, "doc_write")).toBe("L1");
      expect(classifyToolRisk("assistant_watchlist_upsert", { command: "pwd", key: "k1" }, "doc_write")).toBe("L1");
    });

    it("P1-4: early mutating tools are gated BEFORE dispatch under read_only and approval modes", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      registerActiveTurnPermission(threadId, botId, "discuss");
      try {
        const wlDenied = invokeRegisteredTool(store, {
          tool: "assistant_watchlist_upsert",
          botId,
          threadId,
          args: { key: "k_blocked", title: "Should not persist" },
        });
        expect(wlDenied.ok).toBe(false);
        expect(wlDenied.code).toBe("PERMISSION_TIER_DENIED");

        const importDenied = invokeRegisteredTool(store, {
          tool: "import_local_files_to_docs",
          botId,
          threadId,
          args: { paths: ["/tmp/fake.md"] },
        });
        expect(importDenied.ok).toBe(false);
        expect(importDenied.code).toBe("PERMISSION_TIER_DENIED");

        const wfDenied = invokeRegisteredTool(store, {
          tool: "run_workflow_net",
          botId,
          threadId,
          args: { netName: "test-net" },
        });
        expect(wfDenied.ok).toBe(false);
        expect(wfDenied.code).toBe("PERMISSION_TIER_DENIED");

        const createDocDenied = invokeRegisteredTool(store, {
          tool: "create_doc",
          botId,
          threadId,
          args: { title: "Blocked Doc" },
        });
        expect(createDocDenied.ok).toBe(false);
        expect(createDocDenied.code).toBe("PERMISSION_TIER_DENIED");
      } finally {
        clearActiveTurnPermission(threadId, botId);
      }

      // Under approval mode, early mutating tools require confirmation card before dispatch
      const wlAsk = invokeRegisteredTool(store, {
        tool: "assistant_watchlist_upsert",
        botId,
        threadId,
        permissionMode: "approval",
        args: { key: "k_ask", title: "Needs approval" },
      });
      expect(wlAsk.ok).toBe(false);
      expect(wlAsk.status).toBe("confirmation_required");
      expect(wlAsk.actionCard).toBeDefined();
    });

    it("P1-5: L3 operations reject session/always resolutions and consume approved_once atomically", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      const args = { command: "rm -rf ./l3-target" };

      // 1. First invocation produces an L3 ActionCard
      const firstAsk = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        args,
      });
      expect(firstAsk.ok).toBe(false);
      expect(firstAsk.status).toBe("confirmation_required");
      const card = firstAsk.actionCard as { id: string; boundOperation?: { tool: string; fingerprint: string } };
      expect(card?.id).toBeTruthy();

      // 2. Server-side review-actions rejects approved_session and approved_always for L3 cards
      expect(() => resolveActionCard(store, card.id, "approved_session")).toThrow(/L3|单次/);
      expect(() => resolveActionCard(store, card.id, "approved_always")).toThrow(/L3|单次/);

      // Bot policy must remain untouched
      expect(store.getSnapshot().bots.find((b) => b.id === botId)?.callPolicy.allowShellExecution).toBe(false);

      // 3. Approving with approved_once succeeds and unlocks EXACTLY ONCE
      const resolved = resolveActionCard(store, card.id, "approved_once");
      expect(resolved.ok).toBe(true);
      expect(resolved.actionCard.status).toBe("approved_once");

      const execOnce = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        approvedCardId: card.id,
        args,
      });
      expect(execOnce.ok).toBe(true);
      expect(execOnce.status).toBe("executed");

      // 4. Replaying the same approvedCardId is rejected and asks again
      const replay = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        approvedCardId: card.id,
        args,
      });
      expect(replay.ok).toBe(false);
      expect(replay.status).toBe("confirmation_required");
    });

    it("P1-6: unified fingerprint binds caller, thread, bot, tool, target, args, and browserOrigin", () => {
      const { store, botId, threadId } = createRestrictedOwnerStore();
      const callerUserId = store.getSnapshot().me.id;
      const args = { command: "git reset --hard" };

      const expectedFp = computeToolOperationFingerprint("shell_exec", args, {
        callerUserId,
        threadId,
        botId,
        target: "",
      });
      // Different caller / thread / bot / target / browserOrigin / args all produce distinct fingerprints
      expect(
        computeToolOperationFingerprint("shell_exec", args, {
          callerUserId: "other_user",
          threadId,
          botId,
          target: "",
        }),
      ).not.toBe(expectedFp);
      expect(
        computeToolOperationFingerprint("shell_exec", args, {
          callerUserId,
          threadId: "other_thread",
          botId,
          target: "",
        }),
      ).not.toBe(expectedFp);
      expect(
        computeToolOperationFingerprint("shell_exec", args, {
          callerUserId,
          threadId,
          botId: "other_bot",
          target: "",
        }),
      ).not.toBe(expectedFp);
      expect(
        computeToolOperationFingerprint("browser_action", { action: "click" }, {
          callerUserId,
          threadId,
          botId,
          target: "",
          browserOrigin: "https://bank-a.example.com",
        }),
      ).not.toBe(
        computeToolOperationFingerprint("browser_action", { action: "click" }, {
          callerUserId,
          threadId,
          botId,
          target: "",
          browserOrigin: "https://bank-b.example.com",
        }),
      );

      // Card issuance writes the exact authoritative fingerprint
      const ask = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        args,
      });
      const card = ask.actionCard as { id: string; boundOperation?: { tool: string; fingerprint: string } };
      expect(card.boundOperation).toEqual({ tool: "shell_exec", fingerprint: expectedFp });

      resolveActionCard(store, card.id, "approved_once");

      // Modified args MUST NOT be authorized by the card
      const tampered = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        approvedCardId: card.id,
        args: { command: "git reset --hard HEAD~5" },
      });
      expect(tampered.ok).toBe(false);
      expect(tampered.status).toBe("confirmation_required");

      // Original un-tampered call IS authorized by the unconsumed card
      const valid = invokeRegisteredTool(store, {
        tool: "shell_exec",
        botId,
        threadId,
        permissionMode: "full_auto",
        approvedCardId: card.id,
        args,
      });
      expect(valid.ok).toBe(true);
      expect(valid.status).toBe("executed");
    });
  });
});
