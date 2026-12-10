/**
 * "问 AI" for the current design selection: builds the EditorSelectionCapsule (frame / layers / brush mask) and
 * sends it with the instruction to the AI conversation chosen in the AI panel. The server re-checks the doc ACL and
 * the bot writes back with design_apply_ops (reviewed per node).
 */
import { toLegacyCapsule, type EditorSelectionCapsule } from "@3pace/shared";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { EditorShellPopover } from "../shell/editorShellBridge.tsx";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { buildDesignAiPrompt } from "./designCapsule.ts";
import { POPOVER_STYLE, useOutsideClose } from "./DesignToolbarParts.tsx";

export function AiAskPopover({ buildCapsule, disabled, flash }: { buildCapsule: () => EditorSelectionCapsule | null; disabled?: boolean; flash: (m: string) => void }) {
  const app = useAppState();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [cap, setCap] = useState<EditorSelectionCapsule | null>(null);
  const { anchorRef, popRef } = useOutsideClose(open, setOpen);
  const start = () => {
    const c = buildCapsule();
    if (!c) {
      flash("先选中画板、图层或用画笔圈出区域");
      return;
    }
    setCap(c);
    app.setDocsSelectionLabel(c.label);
    app.setCapsuleDetached(false);
    app.setDocsAiPanelOpen(true);
    setOpen(true);
  };
  const send = async () => {
    if (!cap) return;
    const threadId = app.docsAiThreadId || "";
    if (!threadId) {
      flash("请先在 AI 面板选择群聊或 Bot，选好后再发送");
      return;
    }
    setOpen(false);
    await app.sendMessage(threadId, buildDesignAiPrompt(text, cap), { contextCapsule: toLegacyCapsule(cap) });
    setText("");
  };
  return (
    <div ref={anchorRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : start())}
        className="tp-press flex h-7 items-center gap-1.5 rounded-[999px] px-2.5 text-[12px]"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
      >
        <Sparkles size={13} />
        问 AI
      </button>
      {open && cap ? (
        <EditorShellPopover align="right" role="dialog" popoverRef={popRef} className="w-[320px] rounded-[12px] p-2.5" style={POPOVER_STYLE}>
          <div className="mb-1.5 truncate text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
            {cap.label}
          </div>
          <textarea
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder="例如：把按钮改成胶囊圆角，标题加粗并居中"
            aria-label="给 AI 的修改要求"
            rows={3}
            className="w-full resize-none rounded-[9px] border-0 p-2 text-[12px] outline-none"
            style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
          />
          <div className="mt-1.5 flex items-center justify-between">
            <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
              ⌘↩ 发送 · 修改将逐节点审阅
            </span>
            <button type="button" onClick={() => void send()} className="tp-press h-7 rounded-[999px] border-0 px-3 text-[12px] font-medium" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>
              发送
            </button>
          </div>
        </EditorShellPopover>
      ) : null}
    </div>
  );
}
