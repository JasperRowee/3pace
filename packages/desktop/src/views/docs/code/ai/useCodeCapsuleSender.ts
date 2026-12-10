/**
 * Shared send path for code AI entry points (⌘K instruction, selection, terminal error):
 * Track 0 `EditorSelectionCapsule` → legacy `FileContextCapsule` + fenced prompt into the docs AI thread.
 */
import { useCallback } from "react";
import { toLegacyCapsule, type EditorSelectionCapsule } from "@3pace/shared";
import { useAppState } from "../../../../state/AppStateContext.tsx";
import { capsulePrompt } from "./selectionCapsule.ts";

export type CodeCapsuleSendResult = { ok: true } | { ok: false; error: string };

export const CODE_AI_QUICK_PROMPTS = ["解释这段代码", "检查潜在 Bug", "重构并简化逻辑", "补充单元测试"];

export function useCodeCapsuleSender() {
  const { snapshot, setDocsSelectionLabel, setDocsAiPanelOpen, setCapsuleDetached, docsAiThreadId, sendMessage } = useAppState();
  return useCallback(
    async (capsule: EditorSelectionCapsule, instruction: string, fence: string): Promise<CodeCapsuleSendResult> => {
      const prompt = capsulePrompt(capsule, instruction, fence);
      const legacy = toLegacyCapsule(capsule);
      setDocsSelectionLabel(legacy.selectionLabel ?? capsule.title);
      setCapsuleDetached(false);
      setDocsAiPanelOpen(true);
      const threadId =
        docsAiThreadId || snapshot?.groups?.[0]?.threadId || snapshot?.bots?.[0]?.dmThreadId || snapshot?.threads?.[0]?.id || "";
      if (!threadId) return { ok: false, error: "未找到活跃 AI 对话，请先打开侧边 AI 面板" };
      await sendMessage(threadId, prompt, { contextCapsule: legacy });
      return { ok: true };
    },
    [docsAiThreadId, sendMessage, setCapsuleDetached, setDocsAiPanelOpen, setDocsSelectionLabel, snapshot?.bots, snapshot?.groups, snapshot?.threads],
  );
}
