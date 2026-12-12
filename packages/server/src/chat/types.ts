import type {
  AppBootstrapSnapshot,
  Bot,
  CoreWorkflowRhythm,
  FileContextCapsule,
  Message,
  RhythmDesignFirst,
} from "@3pace/shared";
import type { TurnPolicy as KernelTurnPolicy } from "@3pace/kernel";
import type { TurnPermissionMode, TurnWorkflowSnapshot } from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import type { postThreadMessage } from "../chat-engine.ts";

export interface PostThreadExecOptions {
  /**
   * Server-derived principals that must all be allowed to read the message's context capsule (HTTP route: the
   * authenticated request identity + the claimed sender). Absent = internal caller: an existing server stamp on the
   * capsule is kept, else the sender / local owner.
   */
  capsuleReaders?: string[];
  customRunner?: (ctx: {
    bot: Bot;
    threadId: string;
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    userPrompt: string;
    systemContext: string;
    dynamicContext?: string;
    readOnly?: boolean;
    autoApprove?: boolean;
    permissionMode?: TurnPermissionMode;
    sessionRole?: "worker" | "front";
    onSpawnPid?: (pid: number | null) => void;
  }) => Promise<string>;
}

export interface HandoffChainContext {
  handoffDepth: number;
  visitedBotIds: Set<string>;
  senderUserId: string;
  contextCapsule?: FileContextCapsule | null;
  isDispatchMode: boolean;
  isWorkflowOrchestrated?: boolean;
  legacyWorkflowId?: string | null;
  legacyWorkflowStepIndex?: number;
  dispatchStrategy: CoreWorkflowRhythm["dispatchStrategy"];
  leadBotId: string;
  parentTaskLineId?: string | null;
  customRunner?: PostThreadExecOptions["customRunner"];
}

export type PostThreadMessageFn = typeof postThreadMessage;

let postThreadImpl: PostThreadMessageFn | null = null;

export function setPostThreadImpl(fn: PostThreadMessageFn): void {
  postThreadImpl = fn;
}

export function getPostThreadImpl(): PostThreadMessageFn {
  if (!postThreadImpl) {
    throw new Error("postThreadMessage implementation has not been registered");
  }
  return postThreadImpl;
}

export type PickMessageForBotFn = (
  store: ThreePaceStore,
  threadId: string,
  messageId: string,
  botId: string,
) => unknown;

let pickMessageForBotImpl: PickMessageForBotFn | null = null;

export function setPickMessageForBotImpl(fn: PickMessageForBotFn): void {
  pickMessageForBotImpl = fn;
}

export function getPickMessageForBotImpl(): PickMessageForBotFn {
  if (!pickMessageForBotImpl) {
    throw new Error("pickMessageForBot implementation has not been registered");
  }
  return pickMessageForBotImpl;
}

export interface P2pDispatchHooks {
  buildCoreRhythmDirective: (
    rhythm: CoreWorkflowRhythm,
    designFirstOverride?: RhythmDesignFirst,
    kernelPolicy?: KernelTurnPolicy,
  ) => string;
  buildThinkingDisciplineDirective: (
    snap: AppBootstrapSnapshot,
    threadId: string,
    workflowSnapshot?: TurnWorkflowSnapshot,
  ) => string;
  isBotAtConcurrencyCapacity: (
    store: ThreePaceStore,
    botId: string,
    options?: { bypassStoreBusyCheck?: boolean; queueKey?: string },
  ) => boolean;
  scheduleBotTurnWithHandoff: (
    store: ThreePaceStore,
    threadId: string,
    bot: Bot,
    userMsg: Message,
    runOpts: {
      isGroup: boolean;
      allowConcurrentInThread: boolean;
      taskLineId?: string | null;
      taskStepId?: string | null;
      trackTaskLine?: boolean;
      promptText?: string;
      workflowSnapshot?: TurnWorkflowSnapshot;
      readOnly?: boolean;
      permissionMode?: TurnPermissionMode;
      autoApprove?: boolean;
      sessionRole?: "worker" | "front";
      needsStartApproval?: boolean;
      triggeredByUserId?: string;
      relockGreenlightAfterTurn?: boolean;
      reuseMessageId?: string | null;
      resumeMode?: "foreground" | "background";
    },
    chain: HandoffChainContext,
  ) => Message | null;
}

let p2pDispatchHooks: P2pDispatchHooks | null = null;

export function setP2pDispatchHooks(hooks: P2pDispatchHooks): void {
  p2pDispatchHooks = hooks;
}

export function getP2pDispatchHooks(): P2pDispatchHooks {
  if (!p2pDispatchHooks) {
    throw new Error("P2P dispatch hooks have not been registered");
  }
  return p2pDispatchHooks;
}
