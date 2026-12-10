import { toLegacyCapsule, type Bot, type DocItem, type EditorSelectionCapsule, type FileContextCapsule, type ServerEvent } from "@3pace/shared";
import { ActionCardView, Badge, BotAvatar, Button, ContextCapsuleChip, SelectMenu } from "@3pace/ui";
import { Paperclip, Send, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState, type SelectedLocalFile } from "../../state/AppStateContext.tsx";
import { useDocSelection } from "./doc/selectionStore";
import { useSheetSelection } from "./sheet/sheetSelection";
import { useBoardSelection } from "./board/boardSelectionStore";
import { useSlideSelection } from "./slide/slideSelectionStore.ts";

interface LiveStreamEntry {
  messageId: string;
  botId: string;
  text: string;
}

export interface DocsAiSidePanelProps {
  activeDoc?: DocItem;
  activeLocalFile?: SelectedLocalFile | null;
}

export function DocsAiSidePanel({ activeDoc, activeLocalFile }: DocsAiSidePanelProps) {
  const {
    snapshot,
    docsAiThreadId,
    setDocsAiThreadId,
    docsSelectionLabel,
    capsuleDetached,
    setCapsuleDetached,
    sendMessage,
    resolveActionCard,
    refreshSnapshot,
  } = useAppState();

  const [draft, setDraft] = useState("");
  const [stopping, setStopping] = useState(false);
  const [streamsByMsgId, setStreamsByMsgId] = useState<Record<string, LiveStreamEntry>>({});
  const endRef = useRef<HTMLDivElement | null>(null);

  const switcherOptions = useMemo(() => {
    const groupOpts = snapshot.groups.map((g) => {
      const proj = snapshot.projects.find((p) => p.id === g.projectId);
      return {
        value: g.threadId,
        label: `群聊 · ${g.name}`,
        description: proj ? `项目: ${proj.name}` : "多人 / 多 Bot 协作群",
      };
    });
    const botOpts = snapshot.bots.map((b) => ({
      value: b.dmThreadId,
      label: `AI 成员 · ${b.name}`,
      description: `${b.title} (${b.engine})`,
    }));
    return [...groupOpts, ...botOpts];
  }, [snapshot.groups, snapshot.bots, snapshot.projects]);

  // Only an explicitly chosen conversation receives editor context (never an implicit first group / bot).
  const activeThreadId = docsAiThreadId && switcherOptions.some((o) => o.value === docsAiThreadId) ? docsAiThreadId : "";
  const messages = useMemo(
    () => (activeThreadId ? snapshot.messagesByThread[activeThreadId] ?? [] : []),
    [snapshot.messagesByThread, activeThreadId],
  );
  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  useEffect(() => {
    setStreamsByMsgId({});
    if (!activeThreadId || typeof EventSource === "undefined") return;

    const unsubscribe = desktopApi.subscribeEvents((ev: ServerEvent) => {
      if (ev.type === "stream_delta" && ev.threadId === activeThreadId) {
        setStreamsByMsgId((prev) => {
          const existing = prev[ev.messageId];
          return {
            ...prev,
            [ev.messageId]: {
              messageId: ev.messageId,
              botId: ev.botId,
              text: `${existing?.text ?? ""}${ev.delta}`,
            },
          };
        });
      } else if (ev.type === "stream_done" && ev.threadId === activeThreadId) {
        setStreamsByMsgId((prev) => {
          if (!(ev.messageId in prev)) return prev;
          const next = { ...prev };
          delete next[ev.messageId];
          return next;
        });
        void refreshSnapshot();
      }
    });
    return unsubscribe;
  }, [activeThreadId, refreshSnapshot]);

  const activeStreams = useMemo(() => Object.values(streamsByMsgId), [streamsByMsgId]);
  const orphanStreams = useMemo(() => {
    const knownIds = new Set(messages.map((m) => m.id));
    return activeStreams.filter((s) => !knownIds.has(s.messageId));
  }, [activeStreams, messages]);

  const busyBots = useMemo(() => {
    if (!activeThreadId) return [];
    const activeGroup = snapshot.groups.find((g) => g.threadId === activeThreadId);
    if (activeGroup) {
      return snapshot.bots.filter((b) => activeGroup.memberBotIds.includes(b.id) && b.busy);
    }
    const dmBot = snapshot.bots.find((b) => b.dmThreadId === activeThreadId);
    return dmBot?.busy ? [dmBot] : [];
  }, [activeThreadId, snapshot.groups, snapshot.bots]);

  const isBusy = busyBots.length > 0 || activeStreams.length > 0;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, activeStreams, activeThreadId]);

  const handleStop = async () => {
    if (!activeThreadId || stopping) return;
    setStopping(true);
    try {
      await desktopApi.stopThread(activeThreadId);
      setStreamsByMsgId({});
      await refreshSnapshot();
    } catch {
      // Ignore network errors on stop
    } finally {
      setStopping(false);
    }
  };

  const docSelection = useDocSelection(activeDoc?.kind === "doc" && !activeLocalFile ? activeDoc.id : null);
  const sheetSelection = useSheetSelection(activeDoc?.kind === "sheet" && !activeLocalFile ? activeDoc.id : null);
  const boardSelection = useBoardSelection(activeDoc?.kind === "board" && !activeLocalFile ? activeDoc.id : null);
  const slideSelection = useSlideSelection(activeDoc?.kind === "slide" && !activeLocalFile ? activeDoc.id : null);
  // the structured selection the editor published (Track 0 capsule); sent as `contextCapsules` next to the chip
  const structuredSelection = useMemo<EditorSelectionCapsule | null>(() => {
    if (capsuleDetached || activeLocalFile) return null;
    if (activeDoc?.kind === "doc") return docSelection;
    if (activeDoc?.kind === "sheet") return sheetSelection;
    // board: only a real marquee (node ids) travels as structured context; no selection → whole board chip only
    if (activeDoc?.kind === "board") return boardSelection && boardSelection.anchor.kind === "nodes" && boardSelection.anchor.nodeIds.length ? boardSelection : null;
    // slide: the current / selected slides (editorKind "slide", `slides` anchor)
    if (activeDoc?.kind === "slide") return slideSelection && slideSelection.anchor.kind === "slides" && slideSelection.anchor.slideIds.length ? slideSelection : null;
    return null;
  }, [capsuleDetached, activeLocalFile, activeDoc?.kind, docSelection, sheetSelection, boardSelection, slideSelection]);
  const liveCapsule = useMemo<FileContextCapsule | null>(() => {
    if (capsuleDetached) return null;
    if (activeLocalFile) {
      return {
        targetKind: "local_file",
        targetId: activeLocalFile.node.absolutePath,
        title: activeLocalFile.node.name,
        selectionLabel: docsSelectionLabel || "L1-40",
      };
    }
    if (activeDoc?.kind === "doc") {
      // the rich doc editor publishes its Track 0 capsule (block anchor + base version); no selection → whole doc
      return docSelection
        ? toLegacyCapsule(docSelection)
        : { targetKind: "doc", targetId: activeDoc.id, title: activeDoc.title, selectionLabel: "全文" };
    }
    if (activeDoc?.kind === "sheet" && sheetSelection) {
      // the sheet editor publishes its cells capsule (sheet id + A1 range + base version)
      return toLegacyCapsule(sheetSelection);
    }
    if (activeDoc?.kind === "board") {
      // the board publishes its marquee capsule (node anchor + base version); no selection → whole board
      return boardSelection && boardSelection.anchor.kind === "nodes" && boardSelection.anchor.nodeIds.length
        ? toLegacyCapsule(boardSelection)
        : { targetKind: "doc", targetId: activeDoc.id, title: activeDoc.title, selectionLabel: "整个白板" };
    }
    if (activeDoc?.kind === "slide") {
      // the slide editor publishes the current slide (+ selected elements); no editor → whole deck
      return slideSelection ? toLegacyCapsule(slideSelection) : { targetKind: "doc", targetId: activeDoc.id, title: activeDoc.title, selectionLabel: "整个演示文稿" };
    }
    if (activeDoc) {
      return {
        targetKind: activeDoc.kind === "sheet" ? "sheet" : "doc",
        targetId: activeDoc.id,
        title: activeDoc.title,
        selectionLabel: docsSelectionLabel,
      };
    }
    return null;
  }, [capsuleDetached, activeLocalFile, activeDoc, docsSelectionLabel, docSelection, sheetSelection, boardSelection, slideSelection]);

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || !activeThreadId) return;
    setDraft("");
    // the structured capsule (block ids + base version) travels as contextCapsule.editor; the server renders it
    await sendMessage(activeThreadId, text, {
      contextCapsule: liveCapsule,
      ...(liveCapsule && structuredSelection ? { contextCapsules: [structuredSelection] } : {}),
    });
  };

  return (
    <aside className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-panel)" }}>
      {/* Summon Any Group or Bot DM Switcher */}
      <div
        className="flex flex-col gap-1.5 px-3 py-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}
      >
        <div className="flex items-center justify-between">
          <span style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-tertiary)" }}>召唤群聊或 AI 成员协同</span>
          <Badge>实时双向同步</Badge>
        </div>
        <SelectMenu
          value={activeThreadId}
          onChange={setDocsAiThreadId}
          options={switcherOptions}
          placeholder="选择群聊或 Bot…"
          className="w-full"
        />
      </div>

      {/* Exact Live Chat Stream of Selected Group or Bot DM */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {!activeThreadId ? (
          <div data-ai-thread-required className="py-6 text-center" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            先在上方选择要协同的群聊或 Bot；选好之前不会发送任何文档内容。
          </div>
        ) : null}
        {messages.map((msg) => {
          if (msg.role === "system") {
            return (
              <div key={msg.id} className="text-center" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                {msg.text}
              </div>
            );
          }
          if (msg.role === "user") {
            return (
              <div key={msg.id} className="flex w-full flex-col items-end justify-end">
                {msg.contextCapsule ? (
                  <div className="mb-1 flex w-full justify-end">
                    <ContextCapsuleChip capsule={msg.contextCapsule} />
                  </div>
                ) : null}
                <div
                  className="ml-auto max-w-[82%] rounded-[16px] px-3 py-2 text-left whitespace-pre-wrap break-words"
                  style={{ background: "var(--bubble-user)", color: "var(--bubble-user-ink)", fontSize: 13, lineHeight: 1.55 }}
                >
                  {msg.text}
                </div>
              </div>
            );
          }

          const bot = msg.senderBotId ? botMap.get(msg.senderBotId) : undefined;
          const liveStream = streamsByMsgId[msg.id];
          const displayText =
            liveStream && liveStream.text.length >= (msg.text?.length ?? 0) ? liveStream.text : msg.text;
          return (
            <div key={msg.id} className="flex items-start gap-2">
              <BotAvatar bot={bot ?? { id: msg.senderBotId ?? msg.id, name: msg.senderName ?? "AI" }} size={24} showBusyDot />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <div className="flex items-center gap-1.5">
                  <span style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-secondary)" }}>
                    {msg.senderName ?? bot?.name ?? "AI"}
                  </span>
                  {liveStream ? (
                    <span style={{ fontSize: 10, color: "var(--ink-muted)" }}>输出中…</span>
                  ) : null}
                </div>
                {displayText ? (
                  <div
                    className="tp-card max-w-[92%] px-3 py-1.5 break-words"
                    style={{ borderRadius: 16, fontSize: 13, lineHeight: 1.6 }}
                  >
                    <Markdown text={displayText} />
                    {liveStream ? (
                      <span
                        className="ml-0.5 inline-block animate-pulse"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        ▍
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {msg.actionCard ? (
                  <ActionCardView card={msg.actionCard} onResolve={(d) => void resolveActionCard(msg.actionCard!.id, d)} />
                ) : null}
              </div>
            </div>
          );
        })}

        {orphanStreams.map((stream) => {
          const bot = botMap.get(stream.botId);
          return (
            <div key={`stream-${stream.messageId}`} className="flex items-start gap-2">
              <BotAvatar bot={bot ?? { id: stream.botId, name: "AI", busy: true }} size={24} showBusyDot />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <div className="flex items-center gap-1.5">
                  <span style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-secondary)" }}>
                    {bot?.name ?? "AI"}
                  </span>
                  <span style={{ fontSize: 10, color: "var(--ink-muted)" }}>实时输出…</span>
                </div>
                <div
                  className="max-w-[92%] rounded-2xl rounded-tl-sm px-3 py-2 whitespace-pre-wrap break-words"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 12.5,
                    lineHeight: 1.48,
                  }}
                >
                  {stream.text || "正在思考…"}
                  <span className="ml-0.5 inline-block animate-pulse" style={{ color: "var(--ink-tertiary)" }}>
                    ▍
                  </span>
                </div>
              </div>
            </div>
          );
        })}

        {isBusy && orphanStreams.length === 0 && activeStreams.length === 0 ? (
          <div className="flex items-center gap-2 px-1 py-1" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            <span
              className="inline-block h-2 w-2 rounded-full animate-pulse"
              style={{ background: "var(--ink-primary)" }}
            />
            <span>
              {busyBots[0]?.name ?? "AI"} {busyBots[0]?.currentActivity ? `· ${busyBots[0].currentActivity}` : "正在思考与生成…"}
            </span>
          </div>
        ) : null}

        <div ref={endRef} />
      </div>

      {/* Automatic ContextCapsuleChip + Composer */}
      <div className="shrink-0 p-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
        {isBusy ? (
          <div
            className="mb-2 flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate" style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
              <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full animate-pulse" style={{ background: "var(--ink-primary)" }} />
              <span className="truncate">
                {busyBots[0]?.name ?? "Bot"} 正在响应…
              </span>
            </span>
            <Button
              size="xs"
              variant="secondary"
              disabled={stopping}
              onClick={() => void handleStop()}
              className="shrink-0 whitespace-nowrap"
            >
              <Square size={10.5} />
              {stopping ? "停止中…" : "停止"}
            </Button>
          </div>
        ) : null}

        <div className="mb-2 flex items-center justify-between gap-2">
          {liveCapsule ? (
            <ContextCapsuleChip capsule={liveCapsule} onRemove={() => setCapsuleDetached(true)} />
          ) : (
            <button
              type="button"
              onClick={() => setCapsuleDetached(false)}
              className="tp-btn tp-btn-ghost tp-btn-xs"
            >
              <Paperclip size={11} /> 重新附加当前文档选区上下文
            </button>
          )}
        </div>

        <div
          className="flex items-end gap-1.5 rounded-lg p-2"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
        >
          <textarea
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={liveCapsule ? "例如：把表格全部居中 / 检查公式异常…" : "脱离文档上下文，在群内自由发言…"}
            className="flex-1 resize-none border-0 bg-transparent outline-none"
            style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
          />
          {isBusy && !draft.trim() ? (
            <Button size="xs" variant="secondary" disabled={stopping} onClick={() => void handleStop()}>
              <Square size={11} />
            </Button>
          ) : (
            <Button size="xs" variant="primary" onClick={() => void handleSend()} disabled={!draft.trim() || !activeThreadId}>
              <Send size={11.5} />
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
